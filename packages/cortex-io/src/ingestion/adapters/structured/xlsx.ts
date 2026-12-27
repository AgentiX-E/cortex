/**
 * XLSX adapter: the first worksheet of an OOXML spreadsheet, row by row.
 *
 * ## What is read and what is not
 *
 * An XLSX workbook is a zip package; this decoder reads `xl/worksheets/sheet1.xml` and, when it
 * exists, `xl/sharedStrings.xml`, and nothing else. Each `<row>` that carries at least one
 * non-empty cell becomes one `row` chunk: its cells are keyed by their column letters (`A`, `B`,
 * …, sorted by column number, not by string), and the chunk text is those values joined by a tab —
 * so the decoded text projection is the row lines joined by LF and every span addresses it. A
 * shared string is the concatenation of the `<t>` runs inside its `<si>`; an inline string is read
 * the same way from `<is>`; a boolean cell (`t="b"`) prints as `true` or `false`; a cell of any
 * other type contributes the text of its cached `<v>`. Formula text (`<f>`) is not evaluated, the
 * cached value is what the sheet shows, and dates stay their serial numbers — turning a serial
 * into a date needs the workbook's number formats, which this slice does not read.
 *
 * Other worksheets, styles, merged cells, comments, charts and the workbook's relationship map are
 * not read: the first worksheet is the one a single-table export writes, and a workbook whose
 * table lives on another sheet is the refusal case that names the missing part instead of
 * returning an empty bundle for a file that has data.
 *
 * ## Security boundary
 *
 * The archive is read through the bounded zip reader (1,024 entries, stored or deflate, no
 * encryption, no ZIP64), each part is inflated under a 16 MiB ceiling, and XML is scanned with the
 * same tag-end rule as the other markup decoders: a `<` inside a quoted attribute value does not
 * end a tag. Malformed archives, missing parts, unterminated elements, bad shared-string indices
 * and cell references that are not A1-style are named `decode-failed` refusals; a sheet whose rows
 * carry no value is `empty`.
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

const FORMAT_ID = 'xlsx';
const VERSION = '1';
const EXTENSIONS = ['.xlsx'];
const SHARED_STRINGS_PART = 'xl/sharedStrings.xml';
const WORKSHEET_PART = 'xl/worksheets/sheet1.xml';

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

/** Raised internally when the sheet or string XML is structurally broken; turned into a refusal. */
class SheetFailure extends Error {}

const OPEN = (name: string): RegExp => new RegExp(`<${name}(?=[\\s/>])`, 'g');
const SI_OPEN = OPEN('si');
const T_OPEN = OPEN('t');
const ROW_OPEN = OPEN('row');
const CELL_OPEN = OPEN('c');
const V_OPEN = OPEN('v');
const IS_OPEN = OPEN('is');

/** Read one attribute from the text of an open tag; `undefined` when the tag does not carry it. */
function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match === null ? undefined : (match[1] as string);
}

/** Collect the `<t>` runs inside one `<si>` or `<is>` region, concatenated without a separator. */
function runText(region: string, element: string): string {
  let text = '';
  T_OPEN.lastIndex = 0;
  let match = T_OPEN.exec(region);
  while (match !== null) {
    const end = findTagEnd(region, match.index);
    if (end === -1) throw new SheetFailure(`unterminated t in ${element}`);
    if (region[end - 1] === '/') {
      T_OPEN.lastIndex = end + 1;
    } else {
      const close = region.indexOf('</t>', end + 1);
      if (close === -1) throw new SheetFailure(`unterminated t in ${element}`);
      text += unescapeXml(region.slice(end + 1, close));
      T_OPEN.lastIndex = close + '</t>'.length;
    }
    match = T_OPEN.exec(region);
  }
  return text;
}

/** Every shared string in document order. */
function sharedStrings(xml: string): string[] {
  const values: string[] = [];
  SI_OPEN.lastIndex = 0;
  let match = SI_OPEN.exec(xml);
  while (match !== null) {
    const end = findTagEnd(xml, match.index);
    if (end === -1) throw new SheetFailure(`unterminated si in ${SHARED_STRINGS_PART}`);
    if (xml[end - 1] === '/') {
      values.push('');
      SI_OPEN.lastIndex = end + 1;
    } else {
      const close = xml.indexOf('</si>', end + 1);
      if (close === -1) throw new SheetFailure(`unterminated si in ${SHARED_STRINGS_PART}`);
      values.push(runText(xml.slice(end + 1, close), SHARED_STRINGS_PART));
      SI_OPEN.lastIndex = close + '</si>'.length;
    }
    match = SI_OPEN.exec(xml);
  }
  return values;
}

/** One cell of a row: its column letters and its displayed text. */
type SheetCell = { readonly letters: string; readonly text: string };

/** One row of the sheet: its 1-based number and its non-empty cells. */
type SheetRow = { readonly number: number; readonly cells: readonly SheetCell[] };

/** The column number of a run of capital letters (`A` is 1, `Z` is 26, `AA` is 27). */
function columnNumber(letters: string): number {
  let number = 0;
  for (const character of letters) number = number * 26 + (character.charCodeAt(0) - 64);
  return number;
}

/** Resolve the displayed text of one cell region. */
function cellText(tag: string, region: string, shared: readonly string[]): string {
  const type = attribute(tag, 't') ?? 'n';
  if (type === 'inlineStr') {
    IS_OPEN.lastIndex = 0;
    const match = IS_OPEN.exec(region);
    if (match === null) return '';
    const end = findTagEnd(region, match.index);
    if (end === -1) throw new SheetFailure(`unterminated is in ${WORKSHEET_PART}`);
    if (region[end - 1] === '/') return '';
    const close = region.indexOf('</is>', end + 1);
    if (close === -1) throw new SheetFailure(`unterminated is in ${WORKSHEET_PART}`);
    return runText(region.slice(end + 1, close), WORKSHEET_PART);
  }
  V_OPEN.lastIndex = 0;
  const valueMatch = V_OPEN.exec(region);
  if (valueMatch === null) return '';
  const valueEnd = findTagEnd(region, valueMatch.index);
  if (valueEnd === -1) throw new SheetFailure(`unterminated v in ${WORKSHEET_PART}`);
  if (region[valueEnd - 1] === '/') return '';
  const valueClose = region.indexOf('</v>', valueEnd + 1);
  if (valueClose === -1) throw new SheetFailure(`unterminated v in ${WORKSHEET_PART}`);
  const raw = unescapeXml(region.slice(valueEnd + 1, valueClose));
  if (type === 's') {
    const index = Number(raw);
    if (!Number.isInteger(index) || index < 0 || index >= shared.length) {
      throw new SheetFailure(`shared string index "${raw}" is out of range`);
    }
    return shared[index] as string;
  }
  if (type === 'b') return raw === '1' ? 'true' : raw === '0' ? 'false' : raw;
  return raw;
}

/** Parse the cells of one row region into their column letters and texts. */
function rowCells(region: string, shared: readonly string[]): SheetCell[] {
  const cells: SheetCell[] = [];
  CELL_OPEN.lastIndex = 0;
  let match = CELL_OPEN.exec(region);
  while (match !== null) {
    const openEnd = findTagEnd(region, match.index);
    if (openEnd === -1) throw new SheetFailure(`unterminated c in ${WORKSHEET_PART}`);
    const tag = region.slice(match.index, openEnd + 1);
    let text = '';
    if (region[openEnd - 1] === '/') {
      CELL_OPEN.lastIndex = openEnd + 1;
    } else {
      const close = region.indexOf('</c>', openEnd + 1);
      if (close === -1) throw new SheetFailure(`unterminated c in ${WORKSHEET_PART}`);
      text = cellText(tag, region.slice(openEnd + 1, close), shared);
      CELL_OPEN.lastIndex = close + '</c>'.length;
    }
    const reference = attribute(tag, 'r');
    if (reference === undefined) throw new SheetFailure('a cell is missing its r attribute');
    const shape = /^([A-Z]+)[0-9]+$/.exec(reference);
    if (shape === null) throw new SheetFailure(`cell reference "${reference}" is not A1-style`);
    if (text !== '') cells.push({ letters: shape[1] as string, text });
    match = CELL_OPEN.exec(region);
  }
  return cells;
}

/** Every row of the worksheet, in document order. */
function sheetRows(xml: string, shared: readonly string[]): SheetRow[] {
  const rows: SheetRow[] = [];
  ROW_OPEN.lastIndex = 0;
  let match = ROW_OPEN.exec(xml);
  while (match !== null) {
    const openEnd = findTagEnd(xml, match.index);
    if (openEnd === -1) throw new SheetFailure(`unterminated row in ${WORKSHEET_PART}`);
    const tag = xml.slice(match.index, openEnd + 1);
    let region = '';
    if (xml[openEnd - 1] === '/') {
      ROW_OPEN.lastIndex = openEnd + 1;
    } else {
      const close = xml.indexOf('</row>', openEnd + 1);
      if (close === -1) throw new SheetFailure(`unterminated row in ${WORKSHEET_PART}`);
      region = xml.slice(openEnd + 1, close);
      ROW_OPEN.lastIndex = close + '</row>'.length;
    }
    const declared = attribute(tag, 'r');
    const number = declared === undefined ? rows.length + 1 : Number(declared);
    rows.push({ number, cells: rowCells(region, shared) });
    match = ROW_OPEN.exec(xml);
  }
  return rows;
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
  id: 'xlsx-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeZip(bytes)) {
      const archive = readZip(bytes);
      if (archive.ok && archive.entries.some((entry) => entry.name === WORKSHEET_PART)) {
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
    if (!archive.ok) return failed(`xlsx: ${archive.detail}`);
    const sheetEntry = archive.entries.find((one) => one.name === WORKSHEET_PART);
    if (sheetEntry === undefined) return failed(`xlsx has no ${WORKSHEET_PART} part`);
    const sheetPart = readZipEntry(blob.bytes, sheetEntry);
    if (!sheetPart.ok) return failed(`xlsx: ${sheetPart.detail}`);
    let shared: string[] = [];
    const sharedEntry = archive.entries.find((one) => one.name === SHARED_STRINGS_PART);
    if (sharedEntry !== undefined) {
      const sharedPart = readZipEntry(blob.bytes, sharedEntry);
      if (!sharedPart.ok) return failed(`xlsx: ${sharedPart.detail}`);
      try {
        shared = sharedStrings(utf8Text(sharedPart.bytes));
      } catch (error) {
        return failed(`xlsx: ${(error as Error).message}`);
      }
    }
    let rows: SheetRow[];
    try {
      rows = sheetRows(utf8Text(sheetPart.bytes), shared);
    } catch (error) {
      return failed(`xlsx: ${(error as Error).message}`);
    }
    const chunks: NormalisedChunk[] = [];
    let offset = 0;
    for (const row of rows) {
      if (row.cells.length === 0) continue;
      const ordered = [...row.cells].sort(
        (left, right) => columnNumber(left.letters) - columnNumber(right.letters),
      );
      const cells: Record<string, string> = {};
      for (const cell of ordered) cells[cell.letters] = cell.text;
      const text = ordered.map((cell) => cell.text).join('\t');
      const length = codePointLength(text);
      chunks.push({
        id: `row-${row.number}`,
        kind: 'row',
        span: { start: offset, end: offset + length },
        text,
        cells,
        labels: { role: 'row', sheet: 'sheet1' },
      });
      offset += length + 1;
    }
    if (chunks.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'xlsx sheet has no cell values')] };
    }
    const refusals: Refusal[] = [];
    return { chunks, refusals };
  },
};

/** The XLSX adapter, registered as `xlsx` in the built-in registry. */
export const xlsxAdapter: AdapterEntry = { detector, decoder };
