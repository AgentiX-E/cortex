/**
 * OBO Flat File 1.4 adapter: one `symbol` chunk per `[Term]`/`[Typedef]`/`[Instance]` frame and one
 * `block` chunk for the file header, each anchored to the exact lines that stated it.
 *
 * ## What an OBO document carries as knowledge
 *
 * The OBO Flat File is the line-oriented distribution form of biomedical ontologies: a header of
 * `tag: value` lines (`format-version`, `data-version`, `ontology`), then blank-line-separated
 * stanzas introduced by `[Term]`, `[Typedef]` or `[Instance]`. Inside a stanza, tags name the
 * term's identity and edges: `id`, `name`, `namespace`, `def "text" [refs]`, `synonym "text" SCOPE`,
 * `is_a: ID`, `relationship: type ID`, `is_obsolete: true`. The knowledge unit a reader looks for is
 * the stanza — a term is one definition, not one chunk per line — so each stanza becomes one chunk
 * whose `labels` carry the identity and its graph edges (`isA`, `relationships`, `synonyms`,
 * `obsolete`) and whose `cells` keep every tag's raw value.
 *
 * ## Why a line scanner and not an OBO library
 *
 * The package ships zero runtime dependencies and every decoder is held to 100% statement, branch,
 * function and line coverage. OBO 1.4's stanza/tag-value shape is small: `!` comments outside
 * quotes, quoted values with `\"`/`\\` escapes, and tag lines split on the first colon. A scanner
 * over code-point lines keeps each span exact and refuses malformed input by name instead of
 * guessing: an unknown stanza, a missing or duplicate `id`, an unterminated quoted value, a
 * non-quoted `def`/`synonym`, a `relationship` without a target, and a line without a colon are
 * `decode-failed` refusals named `obo: … at line N`.
 *
 * ## What is deliberately not interpreted
 *
 * `property_value`, `xref`, `subset`, `alt_id`, `replaced_by` and `consider` are preserved in
 * `cells` but not given semantics; no OWL mapping is attempted; `[Instance]` is read with the same
 * generic tag table as the other stanzas rather than its nested frame syntax.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, splitLines, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'obo';
const VERSION = '1';
const EXTENSIONS = ['.obo'];

const STANZA_KIND: Readonly<Record<string, Frame['kind']>> = {
  Term: 'term',
  Typedef: 'typedef',
  Instance: 'instance',
};

/** Raised for one stanza or line; caught and turned into a named `decode-failed` refusal. */
class OboFailure extends Error {}

type Frame = {
  readonly kind: 'term' | 'typedef' | 'instance';
  readonly line: number;
  readonly startCp: number;
  endCp: number;
  readonly entries: { readonly tag: string; readonly value: string; readonly line: number }[];
};

type TagEntry = { readonly tag: string; readonly value: string; readonly line: number };

/** Strip a `!` comment outside double quotes; a backslash escape inside quotes skips one character. */
function stripComment(raw: string): string {
  let inQuote = false;
  let out = '';
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index] as string;
    if (inQuote && ch === '\\') {
      out += ch;
      const next = raw[index + 1];
      if (next !== undefined) {
        out += next;
        index += 1;
      }
      continue;
    }
    if (ch === '"') {
      inQuote = !inQuote;
      out += ch;
      continue;
    }
    if (ch === '!' && !inQuote) break;
    out += ch;
  }
  return out.trimEnd();
}

type QuotedRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'not-quoted' | 'unterminated' };

/** Read the quoted string at the start of `raw`, with `\"` and `\\` escapes; trailing text is ignored. */
function readQuoted(raw: string): QuotedRead {
  if (!raw.startsWith('"')) return { ok: false, reason: 'not-quoted' };
  let text = '';
  for (let index = 1; index < raw.length; index += 1) {
    const ch = raw[index] as string;
    if (ch === '\\') {
      const next = raw[index + 1];
      if (next === undefined) return { ok: false, reason: 'unterminated' };
      text += next;
      index += 1;
      continue;
    }
    if (ch === '"') return { ok: true, text };
    text += ch;
  }
  return { ok: false, reason: 'unterminated' };
}

/** Parse a header or stanza `tag: value` line, or return the failure message. */
function readTagLine(
  line: string,
  lineNumber: number,
): { readonly tag: string; readonly value: string } | { readonly failure: string } {
  const colon = line.indexOf(':');
  if (colon === -1) return { failure: `expected "tag: value" at line ${lineNumber}` };
  const tag = line.slice(0, colon).trim();
  const value = line.slice(colon + 1).trim();
  if (tag === '' || /\s/.test(tag)) {
    return { failure: `"${tag}" is not a tag name at line ${lineNumber}` };
  }
  if (value === '') return { failure: `tag "${tag}" has no value at line ${lineNumber}` };
  return { tag, value };
}

type ParsedStanza = {
  readonly role: Frame['kind'];
  readonly id: string;
  readonly labels: Record<string, string>;
  readonly cells: Record<string, string>;
};

function firstValue(entries: readonly TagEntry[], tag: string): string | undefined {
  return entries.find((entry) => entry.tag === tag)?.value;
}

function allValues(entries: readonly TagEntry[], tag: string): readonly string[] {
  return entries.filter((entry) => entry.tag === tag).map((entry) => entry.value);
}

function readDef(entries: readonly TagEntry[]): string | undefined {
  const entry = entries.find((one) => one.tag === 'def');
  if (entry === undefined) return undefined;
  const read = readQuoted(entry.value);
  if (!read.ok) {
    const why =
      read.reason === 'not-quoted' ? 'is not a quoted string' : 'has an unterminated quote';
    throw new OboFailure(`the value of "def" ${why} at line ${entry.line}`);
  }
  return read.text;
}

function readSynonyms(entries: readonly TagEntry[]): readonly string[] {
  const synonyms: string[] = [];
  for (const entry of entries) {
    if (entry.tag !== 'synonym') continue;
    const read = readQuoted(entry.value);
    if (!read.ok) {
      const why =
        read.reason === 'not-quoted' ? 'is not a quoted string' : 'has an unterminated quote';
      throw new OboFailure(`the value of "synonym" ${why} at line ${entry.line}`);
    }
    synonyms.push(read.text);
  }
  return synonyms;
}

function readRelationships(entries: readonly TagEntry[]): readonly string[] {
  const relationships: string[] = [];
  for (const entry of entries) {
    if (entry.tag !== 'relationship') continue;
    const parts = entry.value.split(/\s+/).filter((part) => part !== '');
    if (parts.length < 2) {
      throw new OboFailure(
        `"relationship" needs a type and a target at line ${entry.line}: "${entry.value}"`,
      );
    }
    relationships.push(`${parts[0] as string} ${parts[1] as string}`);
  }
  return relationships;
}

function parseStanza(frame: Frame): ParsedStanza {
  const id = firstValue(frame.entries, 'id');
  if (id === undefined || id.trim() === '') {
    throw new OboFailure(`stanza has no id at line ${frame.line}`);
  }
  const name = firstValue(frame.entries, 'name');
  const namespace = firstValue(frame.entries, 'namespace');
  const definition = readDef(frame.entries);
  const synonyms = readSynonyms(frame.entries);
  const isA = allValues(frame.entries, 'is_a').map((value) => value.split(/\s+/)[0] as string);
  const relationships = readRelationships(frame.entries);
  const obsolete = allValues(frame.entries, 'is_obsolete').includes('true');
  const labels: Record<string, string> = { role: frame.kind, id };
  if (name !== undefined) labels['name'] = name;
  if (namespace !== undefined) labels['namespace'] = namespace;
  if (definition !== undefined) labels['definition'] = definition;
  if (synonyms.length > 0) labels['synonyms'] = synonyms.join(' ; ');
  if (isA.length > 0) labels['isA'] = isA.join(', ');
  if (relationships.length > 0) labels['relationships'] = relationships.join(', ');
  if (obsolete) labels['obsolete'] = 'true';
  const cells: Record<string, string> = {};
  for (const entry of frame.entries) {
    const prior = cells[entry.tag];
    cells[entry.tag] = prior === undefined ? entry.value : `${prior} ; ${entry.value}`;
  }
  return { role: frame.kind, id, labels, cells };
}

const detector: FormatDetector = {
  id: 'obo-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    const trimmed = utf8Text(bytes).trimStart();
    if (
      /^(?:format-version:|data-version:|ontology:|\[(?:Term|Typedef|Instance)\]|!)/.test(trimmed)
    ) {
      return accept(FORMAT_ID, VERSION, 0.85);
    }
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'obo source has no content')] };
    }
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    const headerEntries: TagEntry[] = [];
    let headerStart: number | undefined;
    let headerEnd: number | undefined;
    const seenIds = new Map<string, number>();
    let frame: Frame | undefined;
    let skipStanza = false;

    const flushFrame = (): void => {
      if (frame === undefined) return;
      const closing = frame;
      frame = undefined;
      try {
        const parsed = parseStanza(closing);
        const seen = seenIds.get(parsed.id);
        if (seen !== undefined) {
          throw new OboFailure(
            `duplicate id "${parsed.id}" at line ${closing.line} (first at line ${seen})`,
          );
        }
        seenIds.set(parsed.id, closing.line);
        chunks.push({
          id: `${parsed.role}-${parsed.id}`,
          kind: 'symbol',
          span: { start: closing.startCp, end: closing.endCp },
          text: sliceCodePoints(text, closing.startCp, closing.endCp),
          labels: parsed.labels,
          cells: parsed.cells,
        });
      } catch (error) {
        refusals.push(refuse('decode-failed', `obo: ${(error as OboFailure).message}`));
      }
    };

    for (const line of splitLines(text)) {
      const lineNumber = line.index + 1;
      const content = stripComment(line.text);
      const trimmed = content.trim();
      if (trimmed === '') {
        flushFrame();
        skipStanza = false;
        continue;
      }
      if (trimmed.startsWith('[')) {
        const match = /^\[([A-Za-z]+)\]$/.exec(trimmed);
        const stanzaKind = match === null ? undefined : STANZA_KIND[match[1] as string];
        if (stanzaKind === undefined) {
          flushFrame();
          skipStanza = true;
          refusals.push(
            refuse('decode-failed', `obo: unsupported stanza "${trimmed}" at line ${lineNumber}`),
          );
          continue;
        }
        flushFrame();
        skipStanza = false;
        frame = {
          kind: stanzaKind,
          line: lineNumber,
          startCp: line.startCp,
          endCp: line.endCp,
          entries: [],
        };
        continue;
      }
      if (skipStanza) continue;
      const read = readTagLine(trimmed, lineNumber);
      if ('failure' in read) {
        refusals.push(refuse('decode-failed', `obo: ${read.failure}`));
        continue;
      }
      const entry: TagEntry = { tag: read.tag, value: read.value, line: lineNumber };
      if (frame === undefined) {
        headerEntries.push(entry);
        if (headerStart === undefined) headerStart = line.startCp;
        headerEnd = line.endCp;
      } else {
        frame.entries.push(entry);
        frame.endCp = line.endCp;
      }
    }
    flushFrame();

    if (headerEntries.length > 0 && headerStart !== undefined && headerEnd !== undefined) {
      const labels: Record<string, string> = {};
      const formatVersion = firstValue(headerEntries, 'format-version');
      const dataVersion = firstValue(headerEntries, 'data-version');
      const ontology = firstValue(headerEntries, 'ontology');
      if (ontology !== undefined) labels['ontology'] = ontology;
      if (formatVersion !== undefined) labels['formatVersion'] = formatVersion;
      if (dataVersion !== undefined) labels['dataVersion'] = dataVersion;
      chunks.unshift({
        id: 'header',
        kind: 'block',
        span: { start: headerStart, end: headerEnd },
        text: sliceCodePoints(text, headerStart, headerEnd),
        labels,
      });
    }
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'obo source has no stanzas'));
    }
    return { chunks, refusals };
  },
};

/** The OBO Flat File adapter's entry, as registered in the built-in table. */
export const oboAdapter: AdapterEntry = { detector, decoder };
