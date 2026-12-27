/**
 * SPARQL Results TSV (`sparql-tsv`) adapter: a `?var` header and one row chunk per tab-separated line.
 *
 * ## Why TSV is lossless where CSV is not
 *
 * The W3C TSV result format writes every cell as an RDF term in Turtle-like syntax: `<iri>`,
 * `_:label`, a quoted literal with optional `@lang` (and RDF 1.2 `--ltr`/`--rtl` direction) or
 * `^^<datatype>`, and the numeric and boolean shorthand (`4`, `5.5`, `1.0e6`, `true`) that maps to
 * `xsd:integer`, `xsd:decimal`, `xsd:double` and `xsd:boolean`. This decoder parses those terms
 * back into the shared term model, so a TSV result row carries the same kind/datatype/language
 * labels as an XML or JSON result row, and an empty cell means an unbound variable.
 *
 * ## What is refused by name
 *
 * A header field that is not `?name`/`$name`, an empty or repeated variable name, a row whose
 * field count differs from the header, an unterminated IRI or literal, an illegal character or
 * unknown escape, a malformed language tag, datatype or number, and any other cell text are
 * `decode-failed` refusals named `sparql-tsv: …` with the line and column.
 */

import type { AdapterEntry, DecodeOutcome, Decoder, FormatDetector } from '../../spi/contracts.js';
import { splitLines, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, mismatch, refuse } from '../shared.js';
import {
  chunksOf,
  rowFromTerms,
  type DecodedResults,
  type RowDraft,
  type SparqlTerm,
} from './sparql-results.js';

const FORMAT_ID = 'sparql-tsv';
const VERSION = '1';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const INTEGER = /^[+-]?[0-9]+$/;
const DECIMAL = /^[+-]?(?:[0-9]*\.[0-9]+|[0-9]+\.[0-9]*)$/;
const DOUBLE =
  /^[+-]?(?:[0-9]+\.[0-9]*[eE][+-]?[0-9]+|\.[0-9]+[eE][+-]?[0-9]+|[0-9]+[eE][+-]?[0-9]+)$/;
const LANGUAGE = /^@([A-Za-z]+(?:-[A-Za-z0-9]+)*)(?:--(ltr|rtl))?$/;
const LABEL = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const IRI_FORBIDDEN = new Set(['<', '>', '"', '{', '}', '|', '^', '`']);
const STRING_ESCAPES: Readonly<Record<string, string>> = {
  t: '\t',
  b: '\b',
  n: '\n',
  r: '\r',
  f: '\f',
  '"': '"',
  "'": "'",
  '\\': '\\',
};

class TsvFailure extends Error {}

function fail(message: string): never {
  throw new TsvFailure(message);
}

function hexEscape(token: string, at: number, digits: number): string {
  const hex = token.slice(at, at + digits);
  if (hex.length !== digits) fail('invalid unicode escape');
  for (const character of hex) {
    if (!/[0-9A-Fa-f]/.test(character)) fail('invalid unicode escape');
  }
  const code = Number.parseInt(hex, 16);
  if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('invalid unicode escape');
  return String.fromCodePoint(code);
}

function iriAt(token: string, start: number): { value: string; next: number } {
  let value = '';
  let index = start + 1;
  while (index < token.length) {
    const character = token.charAt(index);
    if (character === '>') return { value, next: index + 1 };
    if (character === '\\') {
      const marker = token.charAt(index + 1);
      if (marker === 'u') {
        value += hexEscape(token, index + 2, 4);
        index += 6;
        continue;
      }
      if (marker === 'U') {
        value += hexEscape(token, index + 2, 8);
        index += 10;
        continue;
      }
      fail('only unicode escapes are allowed in an IRI');
    }
    const code = character.codePointAt(0) as number;
    if (code <= 0x20 || code === 0x7f || IRI_FORBIDDEN.has(character)) {
      fail(`character "${character}" is not allowed in an IRI`);
    }
    value += character;
    index += 1;
  }
  return fail('unterminated IRI');
}

function stringAt(token: string): { value: string; next: number } {
  let value = '';
  let index = 1;
  while (index < token.length) {
    const character = token.charAt(index);
    if (character === '"') return { value, next: index + 1 };
    if (character === '\\') {
      const marker = token.charAt(index + 1);
      if (marker === 'u') {
        value += hexEscape(token, index + 2, 4);
        index += 6;
        continue;
      }
      if (marker === 'U') {
        value += hexEscape(token, index + 2, 8);
        index += 10;
        continue;
      }
      const mapped = STRING_ESCAPES[marker];
      if (mapped === undefined) fail(`unknown string escape "\\${marker}"`);
      value += mapped;
      index += 2;
      continue;
    }
    if (character === '\n' || character === '\r') fail('newline inside a literal');
    value += character;
    index += 1;
  }
  return fail('unterminated string literal');
}

function termOf(token: string): SparqlTerm {
  if (token.startsWith('<')) {
    const iri = iriAt(token, 0);
    if (iri.next !== token.length) fail('trailing content after an IRI');
    return { kind: 'uri', value: iri.value };
  }
  if (token.startsWith('_:')) {
    const label = token.slice(2);
    if (!LABEL.test(label) || label.endsWith('.')) fail(`invalid blank node label "${token}"`);
    return { kind: 'bnode', label };
  }
  if (token.startsWith('"')) {
    const literal = stringAt(token);
    const rest = token.slice(literal.next);
    if (rest === '') return { kind: 'literal', value: literal.value };
    if (rest.startsWith('@')) {
      const match = LANGUAGE.exec(rest);
      if (match === null) fail(`invalid language tag "${rest}"`);
      const term: { kind: 'literal'; value: string; language: string; direction?: string } = {
        kind: 'literal',
        value: literal.value,
        language: match[1] as string,
      };
      if (match[2] !== undefined) term.direction = match[2];
      return term;
    }
    if (rest.startsWith('^^')) {
      if (!rest.startsWith('^^<')) fail('datatype must be an IRI in angle brackets');
      const datatype = iriAt(rest, 2);
      if (datatype.next !== rest.length) fail('trailing content after a datatype');
      return { kind: 'literal', value: literal.value, datatype: datatype.value };
    }
    return fail(`unexpected suffix "${rest}" after a literal`);
  }
  if (token === 'true' || token === 'false') {
    return { kind: 'literal', value: token, datatype: `${XSD}boolean` };
  }
  if (DOUBLE.test(token)) return { kind: 'literal', value: token, datatype: `${XSD}double` };
  if (DECIMAL.test(token)) return { kind: 'literal', value: token, datatype: `${XSD}decimal` };
  if (INTEGER.test(token)) return { kind: 'literal', value: token, datatype: `${XSD}integer` };
  return fail(`invalid term "${token}"`);
}

function parseDocument(text: string): DecodedResults | undefined {
  const lines = splitLines(text).filter((line) => line.text.trim() !== '');
  const [headerLine, ...dataLines] = lines;
  if (headerLine === undefined) return undefined;
  const vars: string[] = [];
  for (const field of headerLine.text.split('\t')) {
    const match = /^[?$]([^\s?$]+)$/.exec(field);
    if (match === null) return fail(`header field "${field}" is not a ?variable`);
    const name = match[1] as string;
    if (vars.includes(name)) return fail(`header repeats variable "${name}"`);
    vars.push(name);
  }
  const rows: RowDraft[] = [];
  for (const line of dataLines) {
    const fields = line.text.split('\t');
    if (fields.length !== vars.length) {
      return fail(`line ${line.index + 1}: expected ${vars.length} fields, found ${fields.length}`);
    }
    const terms = new Map<string, SparqlTerm>();
    for (const [index, field] of fields.entries()) {
      if (field === '') continue;
      try {
        terms.set(vars[index] as string, termOf(field));
      } catch (error) {
        return fail(`line ${line.index + 1} column ${index + 1}: ${(error as TsvFailure).message}`);
      }
    }
    rows.push(rowFromTerms({ start: line.startCp, end: line.endCp }, vars, terms));
  }
  return { head: { start: headerLine.startCp, end: headerLine.endCp }, vars, rows };
}

function looksLikeSparqlTsv(text: string): boolean {
  const lines = splitLines(text).filter((line) => line.text.trim() !== '');
  const header = lines[0];
  if (header === undefined || !header.text.includes('\t')) return false;
  return header.text.split('\t').every((field) => /^[?$][^\s?$]+$/.test(field));
}

const detector: FormatDetector = {
  id: 'sparql-tsv-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hint.formatHint?.toLowerCase() === FORMAT_ID) {
      return accept(FORMAT_ID, VERSION, 0.99);
    }
    if (looksLikeSparqlTsv(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.8);
    return mismatch(FORMAT_ID);
  },
};

function decodeSparqlTsv(blob: { bytes: Uint8Array }): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  try {
    const decoded = parseDocument(text);
    if (decoded === undefined) {
      return { chunks: [], refusals: [refuse('empty', 'sparql-tsv source has no content')] };
    }
    return { chunks: chunksOf(text, decoded), refusals: [] };
  } catch (error) {
    return {
      chunks: [],
      refusals: [refuse('decode-failed', `sparql-tsv: ${(error as TsvFailure).message}`)],
    };
  }
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id'],
  decode(blob) {
    return decodeSparqlTsv(blob);
  },
};

/** The sparql-tsv adapter's entry, as registered in the built-in table. */
export const sparqlTsvAdapter: AdapterEntry = { detector, decoder };
