/**
 * Shared machinery for the tabular text formats: one line of fields into cells, and a content sniff.
 *
 * ## Why csv and tsv are one implementation with one difference
 *
 * The two formats share the row loop: a row is one line, a field count that disagrees with the
 * header is refused the same way, and the chunk they emit carries the same cells. They differ in
 * how a field is spelled. Csv quotes a field per RFC 4180 (`"a,b"`). Tsv has no quoting at all — a
 * double quote is data — and escapes the tab, line feed, carriage return and backslash with a
 * backslash (`\t`, `\n`, `\r`, `\\`), the convention the tsv exporter writes. Treating quotes as
 * delimiters in tsv was a defect: a cell containing `"hi"` decoded back as `hi`, and an exported
 * `\t` decoded as two characters, so an exported table did not round-trip. `quoting` in the format
 * declaration selects the field reader; everything else stays one loop.
 *
 * ## Why a quoted csv field cannot span lines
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

const VERSION = '1';

/** What distinguishes one delimited format from another. */
export type DelimitedFormat = {
  readonly formatId: string;
  readonly delimiter: string;
  readonly extensions: readonly string[];
  /** `true` for RFC 4180 quoting (csv); `false` for tab fields with backslash escapes (tsv). */
  readonly quoting: boolean;
};

/** Split one delimited line into fields, returning undefined when a quote is left open. */
export function parseDelimitedLine(line: string, delimiter: string): string[] | undefined {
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
    } else if (character === delimiter) {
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

/** Decode one escaped tsv field: `\t`, `\n`, `\r` and `\\`; any other backslash stays literal. */
function unescapeTsvField(field: string): string {
  let out = '';
  for (let index = 0; index < field.length; index += 1) {
    const character = field.charAt(index);
    if (character !== '\\' || index + 1 >= field.length) {
      out += character;
      continue;
    }
    const next = field.charAt(index + 1);
    const mapped =
      next === 't'
        ? '\t'
        : next === 'n'
          ? '\n'
          : next === 'r'
            ? '\r'
            : next === '\\'
              ? '\\'
              : undefined;
    if (mapped === undefined) {
      out += character;
      continue;
    }
    out += mapped;
    index += 1;
  }
  return out;
}

/** Read one line's fields in the format's own spelling. */
function parseFields(line: string, format: DelimitedFormat): string[] | undefined {
  if (format.quoting) return parseDelimitedLine(line, format.delimiter);
  return line.split(format.delimiter).map(unescapeTsvField);
}

/** Content sniff: a header of at least two fields, and the first rows agreeing on that width. */
export function sniffDelimited(text: string, format: DelimitedFormat): boolean {
  const lines = splitLines(text).filter((line) => line.text.trim() !== '');
  const [head] = lines;
  if (head === undefined) return false;
  const header = parseFields(head.text, format);
  if (header === undefined || header.length < 2) return false;
  return lines.slice(0, 3).every((line) => {
    const fields = parseFields(line.text, format);
    return fields !== undefined && fields.length === header.length;
  });
}

/**
 * Build the adapter entry for one delimited format.
 *
 * A row whose field count differs from the header is refused rather than padded or truncated: a
 * padded row parses and is wrong, and every downstream number is then wrong with no record of where
 * it came from. A key column that is missing a name is named `column-<n>` so two anonymous columns
 * cannot overwrite each other's cell.
 */
export function createDelimitedAdapter(format: DelimitedFormat): AdapterEntry {
  const { formatId, extensions } = format;
  const detector: FormatDetector = {
    id: `${formatId}-detector`,
    version: VERSION,
    probe(bytes, hint) {
      if (bytes.length === 0) return emptyProbe();
      if (hintSays(hint, formatId, extensions)) return accept(formatId, VERSION, 0.95);
      if (sniffDelimited(utf8Text(bytes), format)) return accept(formatId, VERSION, 0.7);
      return mismatch(formatId);
    },
  };
  const decoder: Decoder = {
    formatId,
    version: VERSION,
    capabilities: ['span-addressable', 'stable-row-id', 'bitemporal-columns'],
    decode(blob, _ctx): DecodeOutcome {
      const text = utf8Text(blob.bytes);
      const chunks: NormalisedChunk[] = [];
      const refusals: Refusal[] = [];
      const rows = splitLines(text).filter((line) => line.text.trim() !== '');
      const [headerLine, ...dataLines] = rows;
      if (headerLine === undefined) {
        return { chunks, refusals: [refuse('empty', `${formatId} source has no rows`)] };
      }
      const header = parseFields(headerLine.text, format);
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
        const fields = parseFields(line.text, format);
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
  return { detector, decoder };
}
