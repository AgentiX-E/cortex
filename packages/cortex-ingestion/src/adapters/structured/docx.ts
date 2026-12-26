/**
 * DOCX adapter: the paragraphs of `word/document.xml` inside an OOXML zip, as one block each.
 *
 * ## Why paragraphs and why the computed text is a projection
 *
 * A DOCX has no flat text to point a span into: its text lives in XML inside a deflated zip entry.
 * The unit a Word document carries meaning in is the paragraph (`w:p`), so each paragraph that has
 * text becomes one block chunk, and the decoder defines a normalised text projection -- the
 * emitted paragraphs joined by one LF -- whose code-point offsets are the spans. The span rule
 * (`span.end - span.start` equals the text's code-point length) holds against that projection.
 *
 * ## What is read and what is not
 *
 * Runs (`w:t`) are concatenated in document order and XML character entities are decoded;
 * `w:tab` becomes a tab and `w:br` / `w:cr` a newline. The text of a paragraph is read as written:
 * tracked deletions (`w:delText`) are not runs, headers, footers, comments and footnotes are not
 * read, and no styling, numbering or table structure is interpreted. Tables contribute their body
 * paragraphs because those are `w:p` elements too.
 *
 * ## Security boundary
 *
 * The archive is read through the bounded zip reader (1,024 entries, stored or deflate, no
 * encryption, no ZIP64), each part is inflated under a 16 MiB ceiling, and the only XML read is
 * `word/document.xml`. A malformed archive, a missing part, an inflated-size mismatch or an
 * unterminated run is a named `decode-failed` refusal; an archive with a document but no text is an
 * `empty` refusal.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { findTagEnd } from '../../text/markup.js';
import { codePointLength, utf8Text } from '../../text/codepoints.js';
import { readZip, readZipEntry } from '../../archive/zip.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'docx';
const VERSION = '1';
const EXTENSIONS = ['.docx'];
const DOCUMENT_PART = 'word/document.xml';

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** The predefined entities and numeric character references; anything else is left as written. */
function unescapeXml(text: string): string {
  return text.replace(/&(#[xX]?[0-9A-Fa-f]+|[A-Za-z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const codePoint = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return whole;
      return String.fromCodePoint(codePoint);
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/** Raised internally when the document XML is structurally broken; caught and turned into a refusal. */
class ParagraphFailure extends Error {}

const PARAGRAPH_OPEN = /<w:p(?=[\s/>])/g;
const RUN_TAG = /<w:(t|tab|br|cr)(?=[\s/>])/g;
const PARAGRAPH_CLOSE = '</w:p>';
const TEXT_CLOSE = '</w:t>';

/** Read one paragraph region into its text. */
function paragraphText(region: string): string {
  let text = '';
  RUN_TAG.lastIndex = 0;
  let match = RUN_TAG.exec(region);
  while (match !== null) {
    const tag = match[1] as string;
    const end = findTagEnd(region, match.index);
    if (end === -1) throw new ParagraphFailure(`unterminated w:${tag} in ${DOCUMENT_PART}`);
    const selfClosing = region[end - 1] === '/';
    if (tag === 't') {
      if (selfClosing) {
        RUN_TAG.lastIndex = end + 1;
      } else {
        const closing = region.indexOf(TEXT_CLOSE, end + 1);
        if (closing === -1) throw new ParagraphFailure(`unterminated w:t run in ${DOCUMENT_PART}`);
        text += unescapeXml(region.slice(end + 1, closing));
        RUN_TAG.lastIndex = closing + TEXT_CLOSE.length;
      }
    } else {
      text += tag === 'tab' ? '\t' : '\n';
      RUN_TAG.lastIndex = end + 1;
    }
    match = RUN_TAG.exec(region);
  }
  return text;
}

/** Split `word/document.xml` into paragraph texts, in document order. */
function paragraphTexts(xml: string): string[] {
  const texts: string[] = [];
  PARAGRAPH_OPEN.lastIndex = 0;
  let match = PARAGRAPH_OPEN.exec(xml);
  while (match !== null) {
    const openEnd = findTagEnd(xml, match.index);
    if (openEnd === -1) throw new ParagraphFailure(`unterminated w:p in ${DOCUMENT_PART}`);
    if (xml[openEnd - 1] === '/') {
      PARAGRAPH_OPEN.lastIndex = openEnd + 1;
    } else {
      const close = xml.indexOf(PARAGRAPH_CLOSE, openEnd + 1);
      if (close === -1) throw new ParagraphFailure(`unterminated w:p in ${DOCUMENT_PART}`);
      texts.push(paragraphText(xml.slice(openEnd + 1, close)));
      PARAGRAPH_OPEN.lastIndex = close + PARAGRAPH_CLOSE.length;
    }
    match = PARAGRAPH_OPEN.exec(xml);
  }
  return texts;
}

function looksLikeZip(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

const detector: FormatDetector = {
  id: 'docx-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeZip(bytes)) {
      const archive = readZip(bytes);
      if (archive.ok && archive.entries.some((entry) => entry.name === DOCUMENT_PART)) {
        return accept(FORMAT_ID, VERSION, 0.8);
      }
    }
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob, _ctx): DecodeOutcome {
    const failed = (detail: string): DecodeOutcome => ({
      chunks: [],
      refusals: [refuse('decode-failed', detail)],
    });
    const archive = readZip(blob.bytes);
    if (!archive.ok) return failed(`docx: ${archive.detail}`);
    const entry = archive.entries.find((one) => one.name === DOCUMENT_PART);
    if (entry === undefined) return failed(`docx has no ${DOCUMENT_PART} part`);
    const part = readZipEntry(blob.bytes, entry);
    if (!part.ok) return failed(`docx: ${part.detail}`);
    let texts: string[];
    try {
      texts = paragraphTexts(utf8Text(part.bytes));
    } catch (error) {
      return failed(`docx: ${(error as Error).message}`);
    }
    const chunks: NormalisedChunk[] = [];
    let offset = 0;
    for (const text of texts) {
      if (text.trim() === '') continue;
      const length = codePointLength(text);
      chunks.push({
        id: `p-${chunks.length + 1}`,
        kind: 'block',
        span: { start: offset, end: offset + length },
        text,
        labels: { role: 'paragraph' },
      });
      offset += length + 1;
    }
    if (chunks.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'docx source has no paragraph text')] };
    }
    const refusals: Refusal[] = [];
    return { chunks, refusals };
  },
};

/** The DOCX adapter, registered as `docx` in the built-in registry. */
export const docxAdapter: AdapterEntry = { detector, decoder };
