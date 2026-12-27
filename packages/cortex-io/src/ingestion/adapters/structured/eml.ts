/**
 * EML adapter: an RFC 5322 message becomes one header-block chunk and one block per text part.
 *
 * ## What is decoded
 *
 * The header block (folded lines included) is one chunk labelled `role: headers`, so From, To,
 * Subject and Date are evidence a later stage can read without the decoder interpreting them. The
 * body is then one chunk per part whose media type is `text/plain` or `text/html`, labelled
 * `role: body` with its `contentType` (and `part` for multipart messages); the chunk text is the
 * raw slice, so an HTML part flows into `visibleText` the same way an `.html` upload does.
 *
 * ## What is refused rather than approximated
 *
 * Two limits are stated as named refusals instead of being decoded halfway:
 *
 *  - **Transfer encodings.** Only the identity encodings (`7bit`, `8bit`, `binary`, or absent) are
 *    decoded. `quoted-printable` and `base64` change the bytes, and a chunk whose span addresses
 *    the encoded text while claiming the decoded words would break the package's one invariant, so
 *    a message that uses either is refused with the header value named.
 *  - **Non-text parts.** A part whose media type is not `text/plain` or `text/html` (an attachment,
 *    a nested `multipart/*`) is refused by content type and part number rather than dropped
 *    silently; `multipart/*` is read one level deep, and the boundary an inner multipart would need
 *    is not guessed from the outer one.
 *
 * The boundary parameter is read as the RFC 2046 `boundary` parameter (quoted or bare); the format
 * forbids `;` in a boundary, which is why splitting the content type on `;` is exact for values
 * that conform. Header field names are limited to letters, digits and hyphens — the RFC's field
 * grammar is wider, and a line outside this subset is refused with its line number.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import type { Line } from '../../text/codepoints.js';
import { sliceCodePoints, splitLines, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'eml';
const VERSION = '1';
const EXTENSIONS = ['.eml'];
const FIELD = /^([A-Za-z][A-Za-z0-9-]*):(.*)$/;
const IDENTITY_ENCODINGS = new Set(['7bit', '8bit', 'binary']);
const KNOWN_HEADERS = new Set([
  'from',
  'to',
  'cc',
  'bcc',
  'subject',
  'date',
  'message-id',
  'mime-version',
  'content-type',
  'content-transfer-encoding',
  'reply-to',
  'in-reply-to',
  'references',
]);

/** Content sniff: a header block naming at least two well-known RFC 5322 fields. */
function sniffEmail(text: string): boolean {
  const lines = splitLines(text);
  const known = new Set<string>();
  for (const line of lines) {
    const value = line.text;
    if (value.trim() === '') break;
    const match = FIELD.exec(value);
    if (match !== null) {
      const name = (match[1] as string).toLowerCase();
      if (KNOWN_HEADERS.has(name)) known.add(name);
      continue;
    }
    if (value.startsWith(' ') || value.startsWith('\t')) continue;
    return false;
  }
  return known.size >= 2;
}

const detector: FormatDetector = {
  id: 'eml-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (sniffEmail(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.78);
    return mismatch(FORMAT_ID);
  },
};

type ParsedHeaders =
  | {
      readonly ok: true;
      readonly fields: ReadonlyMap<string, string>;
      readonly lastLine: number;
    }
  | { readonly ok: false; readonly detail: string };

/** Parse header lines `from`..`to` (exclusive), unfolding continuations and merging repeats. */
function parseHeaders(lines: readonly Line[], from: number, to: number): ParsedHeaders {
  const fields = new Map<string, string>();
  let current: string | undefined;
  let lastLine = from - 1;
  for (let index = from; index < to; index += 1) {
    const line = lines[index] as Line;
    const value = line.text;
    if (value.startsWith(' ') || value.startsWith('\t')) {
      if (current === undefined) {
        return {
          ok: false,
          detail: `line ${line.index + 1}: continuation line before any header field`,
        };
      }
      fields.set(current, `${fields.get(current) as string} ${value.trim()}`);
      lastLine = line.index;
      continue;
    }
    const match = FIELD.exec(value);
    if (match === null) return { ok: false, detail: `line ${line.index + 1}: not a header field` };
    current = (match[1] as string).toLowerCase();
    const folded = (match[2] as string).trim();
    const existing = fields.get(current);
    fields.set(current, existing === undefined ? folded : `${existing}, ${folded}`);
    lastLine = line.index;
  }
  return { ok: true, fields, lastLine };
}

type ContentType = { readonly type: string; readonly boundary?: string };

/** Read a media type and its `boundary` parameter, defaulting an absent header to `text/plain`. */
function parseContentType(value: string | undefined): ContentType {
  if (value === undefined) return { type: 'text/plain' };
  const segments = value.split(';');
  const head = (segments[0] as string).trim().toLowerCase();
  const type = head === '' ? 'text/plain' : head;
  let boundary: string | undefined;
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf('=');
    if (eq === -1) continue;
    if (segment.slice(0, eq).trim().toLowerCase() !== 'boundary') continue;
    const raw = segment.slice(eq + 1).trim();
    const quoted = /^"(.*)"$/.exec(raw);
    boundary = quoted === null ? raw : (quoted[1] as string);
  }
  return boundary === undefined ? { type } : { type, boundary };
}

type SplitResult =
  | { readonly ok: true; readonly parts: readonly (readonly Line[])[] }
  | { readonly ok: false; readonly detail: string };

/** Split body lines at `--boundary` / `--boundary--` delimiter lines, dropping preamble/epilogue. */
function splitParts(bodyLines: readonly Line[], boundary: string): SplitResult {
  const open = `--${boundary}`;
  const close = `--${boundary}--`;
  const parts: Line[][] = [];
  let current: Line[] | undefined;
  let sawOpen = false;
  let closed = false;
  for (const line of bodyLines) {
    const text = line.text.trimEnd();
    if (text === open) {
      sawOpen = true;
      if (current !== undefined) parts.push(current);
      current = [];
      continue;
    }
    if (text === close) {
      if (current !== undefined) parts.push(current);
      current = undefined;
      closed = true;
      break;
    }
    if (current !== undefined) current.push(line);
  }
  if (!sawOpen)
    return { ok: false, detail: `multipart body has no --${boundary} opening boundary` };
  if (closed) return { ok: true, parts };
  return { ok: false, detail: `multipart body has no closing --${boundary}-- boundary` };
}

type PartPlan = {
  readonly index: number;
  readonly headers: ReadonlyMap<string, string>;
  readonly content: readonly Line[];
  readonly multipart: boolean;
};

/** Decode one text part into a chunk, or name why it is not decoded. */
function decodePart(
  part: PartPlan,
  text: string,
  chunks: NormalisedChunk[],
  refusals: Refusal[],
): void {
  const where = part.multipart ? `part ${part.index}` : 'message body';
  const encoding = (part.headers.get('content-transfer-encoding') ?? '').trim().toLowerCase();
  if (encoding !== '' && !IDENTITY_ENCODINGS.has(encoding)) {
    refusals.push(
      refuse('decode-failed', `${where}: content-transfer-encoding ${encoding} is not decoded`),
    );
    return;
  }
  const mediaType = parseContentType(part.headers.get('content-type')).type;
  if (mediaType !== 'text/plain' && mediaType !== 'text/html') {
    refusals.push(refuse('decode-failed', `${where}: content-type ${mediaType} is not decoded`));
    return;
  }
  let lastIndex = part.content.length - 1;
  while (lastIndex >= 0 && (part.content[lastIndex] as Line).text.trim() === '') lastIndex -= 1;
  if (lastIndex < 0) return;
  const first = part.content[0] as Line;
  const last = part.content[lastIndex] as Line;
  const start = first.startCp;
  const end = last.endCp;
  const labels: Record<string, string> = { role: 'body', contentType: mediaType };
  if (part.multipart) labels['part'] = String(part.index);
  chunks.push({
    id: `body-${String(part.index)}`,
    kind: 'block',
    span: { start, end },
    text: sliceCodePoints(text, start, end),
    labels,
  });
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable'],
  decode(blob, _ctx): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    if (text.trim() === '') {
      return { chunks, refusals: [refuse('empty', 'eml source has no content')] };
    }
    const lines = splitLines(text);
    const blank = lines.findIndex((line) => line.text.trim() === '');
    const headerEnd = blank === -1 ? lines.length : blank;
    const top = parseHeaders(lines, 0, headerEnd);
    if (!top.ok) return { chunks, refusals: [refuse('decode-failed', top.detail)] };
    if (top.fields.size === 0) {
      return { chunks, refusals: [refuse('decode-failed', 'eml message has no header fields')] };
    }
    const headerStart = (lines[0] as Line).startCp;
    const headerEndCp = (lines[top.lastLine] as Line).endCp;
    chunks.push({
      id: 'headers',
      kind: 'block',
      span: { start: headerStart, end: headerEndCp },
      text: sliceCodePoints(text, headerStart, headerEndCp),
      labels: { role: 'headers' },
    });

    const bodyFrom = blank === -1 ? lines.length : blank + 1;
    const bodyLines = lines.slice(bodyFrom);
    const contentType = parseContentType(top.fields.get('content-type'));
    if (!contentType.type.startsWith('multipart/')) {
      decodePart(
        { index: 1, headers: top.fields, content: bodyLines, multipart: false },
        text,
        chunks,
        refusals,
      );
      return { chunks, refusals };
    }
    if (contentType.boundary === undefined || contentType.boundary === '') {
      refusals.push(refuse('decode-failed', 'multipart content-type has no boundary parameter'));
      return { chunks, refusals };
    }
    const split = splitParts(bodyLines, contentType.boundary);
    if (!split.ok) {
      refusals.push(refuse('decode-failed', split.detail));
      return { chunks, refusals };
    }
    for (let index = 0; index < split.parts.length; index += 1) {
      const partLines = split.parts[index] as readonly Line[];
      const partBlank = partLines.findIndex((line) => line.text.trim() === '');
      const partHeaderEnd = partBlank === -1 ? partLines.length : partBlank;
      const parsed = parseHeaders(partLines, 0, partHeaderEnd);
      if (!parsed.ok) {
        refusals.push(refuse('decode-failed', `part ${String(index + 1)}: ${parsed.detail}`));
        continue;
      }
      const content = partBlank === -1 ? [] : partLines.slice(partBlank + 1);
      decodePart(
        { index: index + 1, headers: parsed.fields, content, multipart: true },
        text,
        chunks,
        refusals,
      );
    }
    return { chunks, refusals };
  },
};

/** The eml adapter's entry, as registered in the built-in table. */
export const emlAdapter: AdapterEntry = { detector, decoder };
