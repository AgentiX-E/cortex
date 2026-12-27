/**
 * Tabular CSV and TSV.
 *
 * These are the two table serialisations a portal offers next to the SPARQL result formats. CSV
 * follows RFC 4180: comma separated, CRLF records, a field quoted only when it carries a quote,
 * comma or line break. TSV is tab separated with LF records and the three control characters plus
 * the backslash written as backslash escapes, so a cell always stays on one line and a reader can
 * split on the tab before unescaping.
 *
 * A row whose length disagrees with the header is refused by index: writing it would shift every
 * later cell one column left and a reader would never see that the alignment was invented. An
 * empty table is its header and nothing else.
 */

import { ExportError, type Exporter, type TableInput } from '../model.js';
import { asTable } from '../guards.js';

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function tsvField(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\t', '\\t')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r');
}

/** Every row must have exactly one cell per column; the refusal names the row. */
export function checkTable(input: TableInput, exporter: string): void {
  for (let index = 0; index < input.rows.length; index += 1) {
    const row = input.rows[index] as readonly string[];
    if (row.length !== input.columns.length) {
      throw new ExportError(
        'invalid-input',
        `the ${exporter} exporter cannot write row ${index + 1}: ${row.length} cells for ${input.columns.length} columns`,
      );
    }
  }
}

/** The RFC 4180 CSV document for a table. */
export function csvDocument(input: TableInput): string {
  checkTable(input, 'csv');
  const lines = [input.columns.map(csvField).join(',')];
  for (const row of input.rows) lines.push(row.map(csvField).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** The escaped TSV document for a table. */
export function tsvDocument(input: TableInput): string {
  checkTable(input, 'tsv');
  const lines = [input.columns.map(tsvField).join('\t')];
  for (const row of input.rows) lines.push(row.map(tsvField).join('\t'));
  return `${lines.join('\n')}\n`;
}

export const csvExporter: Exporter = {
  format: 'csv',
  render(input) {
    const text = csvDocument(asTable(input, 'csv'));
    return { files: { 'output.csv': text }, entry: 'output.csv', text };
  },
};

export const tsvExporter: Exporter = {
  format: 'tsv',
  render(input) {
    const text = tsvDocument(asTable(input, 'tsv'));
    return { files: { 'output.tsv': text }, entry: 'output.tsv', text };
  },
};
