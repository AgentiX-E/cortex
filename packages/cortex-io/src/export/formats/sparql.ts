/**
 * SPARQL 1.1 Query Results in the four W3C serialisations: JSON, XML, CSV and TSV.
 *
 * SELECT results are a table of rows by variable; ASK results are one boolean and only JSON and XML
 * carry them — CSV and TSV are defined by the SPARQL 1.1 report for `SELECT` tables, so an `ask`
 * input handed to `sparql-csv` or `sparql-tsv` is refused by kind, not written as a one-cell table.
 *
 * The four differ in what they preserve, and the difference is written out rather than smoothed:
 *
 * - JSON and XML carry every term with its kind: IRI (`uri`), blank node (`bnode`), or literal with
 *   `xml:lang` / `datatype`.
 * - TSV carries the same terms in Turtle syntax, with numeric and boolean shorthand and single-quote
 *   literals (the long triple-quoted form is forbidden because it would carry raw tabs/newlines).
 * - CSV is lossy by specification: a field is the SPARQL string form of the term, no kind marker,
 *   an unbound variable and an empty string literal both an empty field. CSV uses CRLF, TSV LF.
 */

import { XSD, type Term } from '@agentix-e/cortex-core/ontology';
import type { AskInput, Exporter, SelectInput } from '../model.js';
import { asResultsInput, asSelect } from '../guards.js';
import { blankTerm, flatTerm, sparqlCsvTerm, tsvTerm } from '../terms.js';
import { xmlEscape } from '../xml.js';

const XSD_STRING = `${XSD}string`;
const SPARQL_RESULTS_NS = 'http://www.w3.org/2005/sparql-results#';

/** One JSON binding term object, shaped as SPARQL 1.1 Results JSON prescribes. */
function jsonTerm(term: Term): Record<string, string> {
  const flat = flatTerm(term, 'sparql-json');
  switch (flat.kind) {
    case 'iri':
      return { type: 'uri', value: flat.value };
    case 'blank':
      return { type: 'bnode', value: blankTerm(flat).slice(2) };
    case 'literal':
      return {
        type: 'literal',
        value: flat.value,
        ...(flat.language !== undefined
          ? { 'xml:lang': flat.language }
          : flat.datatype === XSD_STRING
            ? {}
            : { datatype: flat.datatype }),
      };
  }
}

/** The SPARQL JSON document for a SELECT or ASK input. */
export function sparqlJsonDocument(input: SelectInput | AskInput): string {
  if (input.kind === 'ask') {
    return `${JSON.stringify({ head: {}, boolean: input.boolean }, null, 2)}\n`;
  }
  const bindings = input.rows.map((row) => {
    const out: Record<string, Record<string, string>> = {};
    for (const variable of input.variables) {
      const term = row[variable];
      if (term !== undefined) out[variable] = jsonTerm(term);
    }
    return out;
  });
  const document = {
    head: { vars: [...input.variables] },
    results: { bindings },
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

function xmlTerm(term: Term): { name: string; attributes: string; text: string } {
  const flat = flatTerm(term, 'sparql-xml');
  switch (flat.kind) {
    case 'iri':
      return { name: 'uri', attributes: '', text: xmlEscape(flat.value) };
    case 'blank':
      return { name: 'bnode', attributes: '', text: xmlEscape(blankTerm(flat).slice(2)) };
    case 'literal': {
      if (flat.language !== undefined) {
        return {
          name: 'literal',
          attributes: ` xml:lang="${xmlEscape(flat.language)}"`,
          text: xmlEscape(flat.value),
        };
      }
      if (flat.datatype !== XSD_STRING) {
        return {
          name: 'literal',
          attributes: ` datatype="${xmlEscape(flat.datatype)}"`,
          text: xmlEscape(flat.value),
        };
      }
      return { name: 'literal', attributes: '', text: xmlEscape(flat.value) };
    }
  }
}

/** The SPARQL Query Results XML document for a SELECT or ASK input. */
export function sparqlXmlDocument(input: SelectInput | AskInput): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="utf-8"?>');
  lines.push(`<sparql xmlns="${SPARQL_RESULTS_NS}">`);
  if (input.kind === 'ask') {
    lines.push('  <head/>');
    lines.push(`  <boolean>${input.boolean ? 'true' : 'false'}</boolean>`);
  } else {
    lines.push('  <head>');
    for (const variable of input.variables)
      lines.push(`    <variable name="${xmlEscape(variable)}"/>`);
    lines.push('  </head>');
    lines.push('  <results>');
    for (const row of input.rows) {
      lines.push('    <result>');
      for (const variable of input.variables) {
        const term = row[variable];
        if (term === undefined) continue;
        const rendered = xmlTerm(term);
        lines.push(`      <binding name="${xmlEscape(variable)}">`);
        lines.push(
          `        <${rendered.name}${rendered.attributes}>${rendered.text}</${rendered.name}>`,
        );
        lines.push('      </binding>');
      }
      lines.push('    </result>');
    }
    lines.push('  </results>');
  }
  lines.push('</sparql>');
  return `${lines.join('\n')}\n`;
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** The SPARQL Results CSV document: header without `?`, CRLF rows, lossy string fields. */
export function sparqlCsvDocument(input: SelectInput): string {
  const lines: string[] = [input.variables.map((variable) => csvField(variable)).join(',')];
  for (const row of input.rows) {
    const cells = input.variables.map((variable) => {
      const term = row[variable];
      return term === undefined ? '' : csvField(sparqlCsvTerm(term));
    });
    lines.push(cells.join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** The SPARQL Results TSV document: header with `?`, Turtle terms, LF rows. */
export function sparqlTsvDocument(input: SelectInput): string {
  const lines: string[] = [input.variables.map((variable) => `?${variable}`).join('\t')];
  for (const row of input.rows) {
    const cells = input.variables.map((variable) => {
      const term = row[variable];
      return term === undefined ? '' : tsvTerm(term);
    });
    lines.push(cells.join('\t'));
  }
  return `${lines.join('\n')}\n`;
}

export const sparqlJsonExporter: Exporter = {
  format: 'sparql-json',
  render(input) {
    const text = sparqlJsonDocument(asResultsInput(input, 'sparql-json'));
    return { files: { 'output.srj': text }, entry: 'output.srj', text };
  },
};

export const sparqlXmlExporter: Exporter = {
  format: 'sparql-xml',
  render(input) {
    const text = sparqlXmlDocument(asResultsInput(input, 'sparql-xml'));
    return { files: { 'output.srx': text }, entry: 'output.srx', text };
  },
};

export const sparqlCsvExporter: Exporter = {
  format: 'sparql-csv',
  render(input) {
    const text = sparqlCsvDocument(asSelect(input, 'sparql-csv'));
    return { files: { 'output.csv': text }, entry: 'output.csv', text };
  },
};

export const sparqlTsvExporter: Exporter = {
  format: 'sparql-tsv',
  render(input) {
    const text = sparqlTsvDocument(asSelect(input, 'sparql-tsv'));
    return { files: { 'output.tsv': text }, entry: 'output.tsv', text };
  },
};
