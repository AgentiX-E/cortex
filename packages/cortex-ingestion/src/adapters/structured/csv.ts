/**
 * CSV adapter: a header chunk plus one chunk per data row, each row carrying its cells.
 *
 * ## Why a row is refused rather than padded
 *
 * A row whose field count differs from the header is either a broken quote or a delimiter collision
 * hiding inside an unquoted field. Padding it or truncating it produces a table that parses and is
 * wrong, and every downstream number is then wrong with no record of where it came from. The decoder
 * emits a `decode-failed` refusal naming the line and both counts, and the row is not in the bundle.
 *
 * ## Why a quoted field cannot span lines
 *
 * A multi-line quoted field would make a "row" a range of lines, and the cell-to-source mapping
 * would need a position inside a quoted value — none of which this decoder claims. A quote left
 * open at the end of a line is refused as `decode-failed` instead of being guessed at on the next
 * line, so a truncated file cannot silently reflow into a different table.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { splitLines, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'csv';
const VERSION = '1';
const EXTENSIONS = ['.csv'];

/** Split one CSV line into fields, returning undefined when a quote is left open. */
function parseCsvLine(line: string): string[] | undefined {
  const fields: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line.charAt(index);
    if (inQuotes) {
      if (character === '"') {
        if (line.charAt(index + 1) === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += character;
      }
    } else if (character === '"') {
      inQuotes = true;
    } else if (character === ',') {
      fields.push(field);
      field = '';
    } else {
      field += character;
    }
  }
  if (inQuotes) return undefined;
  fields.push(field);
  return fields;
}

/** Content sniff: a header of at least two fields, and the first rows agreeing on that width. */
function sniffCsv(text: string): boolean {
  const lines = splitLines(text).filter((line) => line.text.trim() !== '');
  const [head] = lines;
  if (head === undefined) return false;
  const header = parseCsvLine(head.text);
  if (header === undefined || header.length < 2) return false;
  return lines.slice(0, 3).every((line) => {
    const fields = parseCsvLine(line.text);
    return fields !== undefined && fields.length === header.length;
  });
}

const detector: FormatDetector = {
  id: 'csv-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (sniffCsv(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.7);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id', 'bitemporal-columns'],
  decode(blob, _ctx): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const chunks: NormalisedChunk[] = [];
    const refusals: Refusal[] = [];
    const rows = splitLines(text).filter((line) => line.text.trim() !== '');
    const [headerLine, ...dataLines] = rows;
    if (headerLine === undefined) {
      return { chunks, refusals: [refuse('empty', 'csv source has no rows')] };
    }
    const header = parseCsvLine(headerLine.text);
    if (header === undefined) {
      return {
        chunks,
        refusals: [
          refuse('decode-failed', `line ${headerLine.index + 1}: unclosed quote in header`),
        ],
      };
    }
    chunks.push({
      id: 'header',
      kind: 'block',
      span: { start: headerLine.startCp, end: headerLine.endCp },
      text: headerLine.text,
      labels: { role: 'header' },
    });
    const columns = header.map((name, index) =>
      name.trim() === '' ? `column-${index + 1}` : name.trim(),
    );
    for (const line of dataLines) {
      const fields = parseCsvLine(line.text);
      if (fields === undefined) {
        refusals.push(refuse('decode-failed', `line ${line.index + 1}: unclosed quote`));
        continue;
      }
      if (fields.length !== columns.length) {
        refusals.push(
          refuse(
            'decode-failed',
            `line ${line.index + 1}: expected ${columns.length} fields, found ${fields.length}`,
          ),
        );
        continue;
      }
      const cells: Record<string, string> = {};
      for (const [index, name] of columns.entries()) cells[name] = fields[index] as string;
      chunks.push({
        id: `row-${line.index + 1}`,
        kind: 'row',
        span: { start: line.startCp, end: line.endCp },
        text: line.text,
        cells,
      });
    }
    return { chunks, refusals };
  },
};

/** The csv adapter's entry, as registered in the built-in table. */
export const csvAdapter: AdapterEntry = { detector, decoder };
