/**
 * SPARQL Results CSV (`sparql-csv`) adapter: a header row of variables and one row chunk per line.
 *
 * ## Why this format is a table and nothing more
 *
 * The W3C SPARQL CSV result format is deliberately lossy: an IRI is written as its full text, a
 * literal as its lexical form, and neither the datatype nor the language tag survives. The
 * decoder therefore keeps each cell exactly as the line wrote it — no term kind is invented from a
 * shape — so a literal that happens to begin with `http://` is not silently promoted to an IRI.
 * A row that is structurally wrong (an unclosed quote, a field count different from the header)
 * is refused by line; the rest of the table still decodes, as in the generic `csv` decoder.
 *
 * ## Why it does not steal generic csv files
 *
 * Every SPARQL CSV table is a CSV table too, so content alone cannot tell them apart. The detector
 * accepts a content sniff only at 0.65 — below the generic `csv` detector's 0.7 — and only when a
 * cell carries a SPARQL term shape (`scheme://…` or `_:label`); an explicit `formatHint` of
 * `sparql-csv` selects it at 0.99. A file that reaches the `csv` decoder is still read correctly as
 * a table; the dedicated format only adds the SPARQL result reading when a caller asks for it.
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
import { accept, emptyProbe, mismatch, refuse } from '../shared.js';
import { parseDelimitedLine } from './delimited.js';
import { chunksOf, type RowDraft } from './sparql-results.js';

const FORMAT_ID = 'sparql-csv';
const VERSION = '1';
const DELIMITER = ',';

function sniffSparqlCsv(text: string): boolean {
  const lines = splitLines(text).filter((line) => line.text.trim() !== '');
  if (lines.length < 2) return false;
  const [headerLine, ...rest] = lines;
  const header = parseDelimitedLine((headerLine as (typeof lines)[number]).text, DELIMITER);
  if (header === undefined || header.length === 0) return false;
  if (!header.every((name) => /^[A-Za-z0-9_]+$/.test(name.trim()))) return false;
  let termShaped = false;
  for (const line of rest) {
    const fields = parseDelimitedLine(line.text, DELIMITER);
    if (fields === undefined || fields.length !== header.length) return false;
    for (const field of fields) {
      if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(field) || field.startsWith('_:')) termShaped = true;
    }
  }
  return termShaped;
}

const detector: FormatDetector = {
  id: 'sparql-csv-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hint.formatHint?.toLowerCase() === FORMAT_ID) {
      return accept(FORMAT_ID, VERSION, 0.99);
    }
    if (sniffSparqlCsv(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.65);
    return mismatch(FORMAT_ID);
  },
};

function decodeSparqlCsv(blob: { bytes: Uint8Array }): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  const lines = splitLines(text).filter((line) => line.text.trim() !== '');
  const chunks: NormalisedChunk[] = [];
  const refusals: Refusal[] = [];
  const [headerLine, ...dataLines] = lines;
  if (headerLine === undefined) {
    return { chunks, refusals: [refuse('empty', 'sparql-csv source has no rows')] };
  }
  const header = parseDelimitedLine(headerLine.text, DELIMITER);
  if (header === undefined) {
    return {
      chunks,
      refusals: [
        refuse(
          'decode-failed',
          `sparql-csv: line ${headerLine.index + 1}: unclosed quote in header`,
        ),
      ],
    };
  }
  const vars = header.map((name) => name.trim());
  if (vars.some((name) => name === '')) {
    return {
      chunks,
      refusals: [refuse('decode-failed', 'sparql-csv: header has an empty variable name')],
    };
  }
  if (new Set(vars).size !== vars.length) {
    return {
      chunks,
      refusals: [refuse('decode-failed', 'sparql-csv: header repeats a variable name')],
    };
  }
  const rows: RowDraft[] = [];
  for (const line of dataLines) {
    const fields = parseDelimitedLine(line.text, DELIMITER);
    if (fields === undefined) {
      refusals.push(refuse('decode-failed', `sparql-csv: line ${line.index + 1}: unclosed quote`));
      continue;
    }
    if (fields.length !== vars.length) {
      refusals.push(
        refuse(
          'decode-failed',
          `sparql-csv: line ${line.index + 1}: expected ${vars.length} fields, found ${fields.length}`,
        ),
      );
      continue;
    }
    const cells: Record<string, string> = {};
    for (const [index, variable] of vars.entries()) cells[variable] = fields[index] as string;
    rows.push({ span: { start: line.startCp, end: line.endCp }, cells, labels: {} });
  }
  chunks.push(
    ...chunksOf(text, { head: { start: headerLine.startCp, end: headerLine.endCp }, vars, rows }),
  );
  return { chunks, refusals };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id'],
  decode(blob) {
    return decodeSparqlCsv(blob);
  },
};

/** The sparql-csv adapter's entry, as registered in the built-in table. */
export const sparqlCsvAdapter: AdapterEntry = { detector, decoder };
