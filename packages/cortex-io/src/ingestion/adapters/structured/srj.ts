/**
 * SPARQL Results JSON (`srj`) adapter: one row chunk per binding object, anchored to that object.
 *
 * ## What the document carries
 *
 * A SPARQL Results JSON document is one object: `head` with `vars` (variable names) and optional
 * `links`, then either `results` with `bindings` — an array of objects mapping each variable to a
 * term object — or a `boolean` for an ASK query. A term object names `type` (`uri`, `bnode`,
 * `literal`; RDF 1.2 adds `triple` with a nested `value` object) and `value`; a literal may also
 * carry `xml:lang`, `datatype` or the RDF 1.2 draft's `its:dir` base direction.
 *
 * ## Why the positioned JSON reader is reused
 *
 * `parseJsonDocument` keeps the UTF-16 span of every value, so the binding object a row came from
 * and the `head` object the header came from are slices of the source rather than reconstructed
 * text. The same reader refuses duplicate keys and out-of-range numbers, which a result document
 * should never contain silently: a duplicated `value` key would otherwise let the later copy
 * decide a binding's meaning.
 *
 * ## What is refused by name
 *
 * Invalid JSON, a root that is not an object, a missing `head`, a `vars` that is not an array of
 * non-empty strings, `results` and `boolean` together or neither, a non-boolean `boolean`, a
 * `bindings` that is not an array, a term with an unknown `type` or non-string `value`, and an
 * invalid `its:dir` are `decode-failed` refusals named `srj: …`.
 */

import type { AdapterEntry, DecodeOutcome, Decoder, FormatDetector } from '../../spi/contracts.js';
import { utf8Text } from '../../text/codepoints.js';
import { codePointIndex } from '../../text/markup.js';
import { parseJsonDocument, type JsonNode, type JsonSyntaxError } from '../../text/json.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';
import {
  booleanRow,
  chunksOf,
  rowFromTerms,
  type DecodedResults,
  type RowDraft,
  type SourceSpan,
  type SparqlTerm,
} from './sparql-results.js';

const FORMAT_ID = 'srj';
const VERSION = '1';
const EXTENSIONS = ['.srj'];

class SrjFailure extends Error {}

function fail(message: string): never {
  throw new SrjFailure(message);
}

type ObjectNode = Extract<JsonNode, { kind: 'object' }>;

function asObject(node: JsonNode | undefined, what: string): ObjectNode {
  if (node === undefined) return fail(`missing ${what}`);
  if (node.kind !== 'object') return fail(`${what} must be an object`);
  return node;
}

function member(node: ObjectNode, key: string): JsonNode | undefined {
  for (const entry of node.members) if (entry.key === key) return entry.value;
  return undefined;
}

function stringMember(node: ObjectNode, key: string, what: string): string | undefined {
  const value = member(node, key);
  if (value === undefined) return undefined;
  if (value.kind !== 'string') return fail(`${what}.${key} must be a string`);
  return value.value;
}

function termOf(node: JsonNode | undefined, what: string): SparqlTerm {
  const object = asObject(node, what);
  const type = stringMember(object, 'type', what);
  if (type === undefined) fail(`${what}.type is required`);
  if (type === 'uri') {
    const value = stringMember(object, 'value', what);
    if (value === undefined) fail(`${what}.value is required`);
    return { kind: 'uri', value };
  }
  if (type === 'bnode') {
    const value = stringMember(object, 'value', what);
    if (value === undefined) fail(`${what}.value is required`);
    return { kind: 'bnode', label: value };
  }
  if (type === 'literal') {
    const value = stringMember(object, 'value', what);
    if (value === undefined) fail(`${what}.value is required`);
    const language = stringMember(object, 'xml:lang', what);
    const datatype = stringMember(object, 'datatype', what);
    const direction = stringMember(object, 'its:dir', what);
    if (direction !== undefined && direction !== 'ltr' && direction !== 'rtl') {
      fail(`${what}.its:dir must be ltr or rtl`);
    }
    const term: {
      kind: 'literal';
      value: string;
      language?: string;
      datatype?: string;
      direction?: string;
    } = { kind: 'literal', value };
    if (language !== undefined) term.language = language;
    if (datatype !== undefined) term.datatype = datatype;
    if (direction !== undefined) term.direction = direction;
    return term;
  }
  if (type === 'triple') {
    const value = asObject(member(object, 'value'), `${what}.value`);
    return {
      kind: 'triple',
      subject: termOf(member(value, 'subject'), `${what}.subject`),
      predicate: termOf(member(value, 'predicate'), `${what}.predicate`),
      object: termOf(member(value, 'object'), `${what}.object`),
    };
  }
  return fail(`${what}.type "${type}" is not a SPARQL result term type`);
}

function parseDocument(text: string): DecodedResults {
  let root: JsonNode;
  try {
    root = parseJsonDocument(text);
  } catch (error) {
    return fail((error as JsonSyntaxError).message);
  }
  const cpAt = codePointIndex(text);
  const spanOf = (node: JsonNode): SourceSpan => ({
    start: cpAt[node.start] as number,
    end: cpAt[node.end] as number,
  });
  const document = asObject(root, 'result document');
  const head = asObject(member(document, 'head'), 'head');
  const headVars = member(head, 'vars');
  const vars: string[] = [];
  if (headVars !== undefined) {
    if (headVars.kind !== 'array') fail('head.vars must be an array');
    for (const item of headVars.items) {
      if (item.kind !== 'string' || item.value === '') {
        fail('head.vars entries must be non-empty strings');
      }
      vars.push(item.value);
    }
  }
  const booleanNode = member(document, 'boolean');
  const resultsNode = member(document, 'results');
  if (booleanNode !== undefined && resultsNode !== undefined) {
    fail('result carries both results and boolean');
  }
  if (booleanNode === undefined && resultsNode === undefined) {
    fail('result carries neither results nor boolean');
  }
  if (booleanNode !== undefined) {
    if (booleanNode.kind !== 'boolean') fail('boolean must be true or false');
    return {
      head: spanOf(head),
      vars,
      rows: [booleanRow(spanOf(booleanNode), booleanNode.value)],
    };
  }
  const results = asObject(resultsNode, 'results');
  const bindings = member(results, 'bindings');
  if (bindings === undefined || bindings.kind !== 'array') {
    fail('results.bindings must be an array');
  }
  const rows: RowDraft[] = [];
  for (const binding of bindings.items) {
    const object = asObject(binding, 'binding');
    const terms = new Map<string, SparqlTerm>();
    for (const entry of object.members) {
      terms.set(entry.key, termOf(entry.value, `binding "${entry.key}"`));
    }
    rows.push(rowFromTerms(spanOf(binding), vars, terms));
  }
  return { head: spanOf(head), vars, rows };
}

function looksLikeSrj(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{')) return false;
  return /"head"\s*:/.test(trimmed) && /"(?:results|boolean)"\s*:/.test(trimmed);
}

const detector: FormatDetector = {
  id: 'srj-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeSrj(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

function decodeSrj(blob: { bytes: Uint8Array }): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  if (text.trim() === '') {
    return { chunks: [], refusals: [refuse('empty', 'srj source has no content')] };
  }
  try {
    return { chunks: chunksOf(text, parseDocument(text)), refusals: [] };
  } catch (error) {
    return {
      chunks: [],
      refusals: [refuse('decode-failed', `srj: ${(error as SrjFailure).message}`)],
    };
  }
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id'],
  decode(blob) {
    return decodeSrj(blob);
  },
};

/** The srj adapter's entry, as registered in the built-in table. */
export const srjAdapter: AdapterEntry = { detector, decoder };
