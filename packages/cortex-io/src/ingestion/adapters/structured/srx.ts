/**
 * SPARQL Results XML (`srx`) adapter: one row chunk per `<result>`, anchored to that element.
 *
 * ## What the document carries
 *
 * A SPARQL Results XML document has a `<sparql>` root in the
 * `http://www.w3.org/2005/sparql-results#` namespace, a `<head>` listing `<variable name="…"/>`
 * names (and optional `<link>` elements), and either `<results>` with one `<result>` per solution
 * or a single `<boolean>` for an ASK query. Inside a `<result>`, each `<binding name="…">` holds
 * one term element: `<uri>`, `<bnode>`, `<literal>` (with optional `xml:lang`, `datatype` and, in
 * the RDF 1.2 draft, `its:dir`) or a recursive `<triple>` term with `<subject>`/`<predicate>`/
 * `<object>` wrappers.
 *
 * ## Why the rows are the chunks
 *
 * The knowledge unit of a result document is a solution row, not an XML element: a `<binding>` is
 * half a cell and a `<literal>` is half a term. Each `<result>` therefore becomes one `row` chunk
 * whose `cells` map variables to their plain values and whose `labels` carry the term kind and
 * metadata; the `<head>` becomes the `block` header chunk. The same rows come out of the JSON,
 * CSV and TSV syntaxes, so a table consumer never branches on the syntax.
 *
 * ## What is refused by name
 *
 * Malformed XML, a root that is not `<sparql>`, a missing or duplicated `<head>`, `<results>` and
 * `<boolean>` together or neither, a variable or binding without a name, a duplicate binding, a
 * binding with zero or several term elements, an unknown element or an unknown boolean word are
 * `decode-failed` refusals named `srx: …`.
 */

import type { AdapterEntry, DecodeOutcome, Decoder, FormatDetector } from '../../spi/contracts.js';
import { utf8Text } from '../../text/codepoints.js';
import { codePointIndex } from '../../text/markup.js';
import { isXmlText, parseXml } from '../../text/xml.js';
import type { XmlElement, XmlFailure } from '../../text/xml.js';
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

const FORMAT_ID = 'srx';
const VERSION = '1';
const EXTENSIONS = ['.srx'];

class SrxFailure extends Error {}

function fail(message: string): never {
  throw new SrxFailure(message);
}

function localName(name: string): string {
  const colon = name.lastIndexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function childElements(node: XmlElement): XmlElement[] {
  return node.children.filter((child): child is XmlElement => !isXmlText(child));
}

function textOf(node: XmlElement): string {
  let out = '';
  for (const child of node.children) if (isXmlText(child)) out += child.value;
  return out;
}

function attrOf(node: XmlElement, name: string): string | undefined {
  for (const attr of node.attrs) if (attr.name === name) return attr.value;
  return undefined;
}

function literalOf(element: XmlElement): SparqlTerm {
  const language = attrOf(element, 'xml:lang');
  const datatype = attrOf(element, 'datatype');
  const direction = attrOf(element, 'its:dir');
  const term: {
    kind: 'literal';
    value: string;
    language?: string;
    datatype?: string;
    direction?: string;
  } = { kind: 'literal', value: textOf(element) };
  if (language !== undefined) term.language = language;
  if (datatype !== undefined) term.datatype = datatype;
  if (direction !== undefined) term.direction = direction;
  return term;
}

/** The single term element a `<subject>`/`<predicate>`/`<object>` wrapper carries. */
function wrappedTerm(wrapper: XmlElement, part: string): SparqlTerm {
  const children = childElements(wrapper);
  if (children.length !== 1) {
    fail(`<${part}> inside <triple> must carry exactly one term element`);
  }
  return termOfElement(children[0] as XmlElement);
}

function termOfElement(element: XmlElement): SparqlTerm {
  const name = localName(element.name);
  if (name === 'uri') return { kind: 'uri', value: textOf(element).trim() };
  if (name === 'bnode') return { kind: 'bnode', label: textOf(element).trim() };
  if (name === 'literal') return literalOf(element);
  if (name === 'triple') {
    const parts = new Map<string, XmlElement>();
    for (const child of childElements(element)) {
      const part = localName(child.name);
      if (part !== 'subject' && part !== 'predicate' && part !== 'object') {
        fail(`unexpected <${part}> inside <triple>`);
      }
      if (parts.has(part)) fail(`duplicate <${part}> inside <triple>`);
      parts.set(part, child);
    }
    const subject = parts.get('subject');
    const predicate = parts.get('predicate');
    const object = parts.get('object');
    if (subject === undefined || predicate === undefined || object === undefined) {
      fail('triple term needs <subject>, <predicate> and <object>');
    }
    return {
      kind: 'triple',
      subject: wrappedTerm(subject, 'subject'),
      predicate: wrappedTerm(predicate, 'predicate'),
      object: wrappedTerm(object, 'object'),
    };
  }
  return fail(`unexpected <${name}> where a term element is expected`);
}

function parseHead(head: XmlElement): string[] {
  const vars: string[] = [];
  for (const child of childElements(head)) {
    const name = localName(child.name);
    if (name === 'variable') {
      const variable = attrOf(child, 'name');
      if (variable === undefined || variable === '') fail('variable element needs a name');
      vars.push(variable);
    } else if (name !== 'link') {
      fail(`unexpected <${name}> in <head>`);
    }
  }
  return vars;
}

function parseRows(
  results: XmlElement,
  vars: readonly string[],
  cpOf: (node: XmlElement) => SourceSpan,
): RowDraft[] {
  const rows: RowDraft[] = [];
  for (const result of childElements(results)) {
    const name = localName(result.name);
    if (name !== 'result') fail(`unexpected <${name}> in <results>`);
    const terms = new Map<string, SparqlTerm>();
    for (const binding of childElements(result)) {
      const bindingName = localName(binding.name);
      if (bindingName !== 'binding') fail(`unexpected <${bindingName}> in <result>`);
      const variable = attrOf(binding, 'name');
      if (variable === undefined || variable === '') fail('binding element needs a name');
      if (terms.has(variable)) fail(`duplicate binding for "${variable}"`);
      const termChildren = childElements(binding);
      if (termChildren.length !== 1) {
        fail(`binding for "${variable}" must carry exactly one term element`);
      }
      terms.set(variable, termOfElement(termChildren[0] as XmlElement));
    }
    rows.push(rowFromTerms(cpOf(result), vars, terms));
  }
  return rows;
}

function parseDocument(text: string): DecodedResults {
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (error) {
    return fail((error as XmlFailure).message);
  }
  const rootName = localName(root.name);
  if (rootName !== 'sparql') fail(`root element is <${rootName}>, expected <sparql>`);
  const cpAt = codePointIndex(text);
  const spanOf = (node: XmlElement): SourceSpan => ({
    start: cpAt[node.start] as number,
    end: cpAt[node.end] as number,
  });
  let head: XmlElement | undefined;
  let results: XmlElement | undefined;
  let booleanElement: XmlElement | undefined;
  for (const child of childElements(root)) {
    const name = localName(child.name);
    if (name === 'head') {
      if (head !== undefined) fail('duplicate <head>');
      head = child;
    } else if (name === 'results') {
      if (results !== undefined) fail('duplicate <results>');
      results = child;
    } else if (name === 'boolean') {
      if (booleanElement !== undefined) fail('duplicate <boolean>');
      booleanElement = child;
    } else {
      fail(`unexpected <${name}> in <sparql>`);
    }
  }
  if (head === undefined) fail('missing <head>');
  if (results !== undefined && booleanElement !== undefined) {
    fail('result carries both <results> and <boolean>');
  }
  if (results === undefined && booleanElement === undefined) {
    fail('result carries neither <results> nor <boolean>');
  }
  const headElement = head as XmlElement;
  const vars = parseHead(headElement);
  if (booleanElement !== undefined) {
    const word = textOf(booleanElement).trim();
    if (word !== 'true' && word !== 'false') fail(`boolean value "${word}" is not true or false`);
    return {
      head: spanOf(headElement),
      vars,
      rows: [booleanRow(spanOf(booleanElement), word === 'true')],
    };
  }
  return {
    head: spanOf(headElement),
    vars,
    rows: parseRows(results as XmlElement, vars, spanOf),
  };
}

/**
 * Index of the character after the XML declaration and any leading comments, or -1 when one of
 * them is left unclosed.
 *
 * This walks the prolog once instead of matching it with `(?:<!--[\s\S]*?-->\s*)*`: the repeated
 * lazy group was reported by code scanning as polynomial ReDoS, because every `<!--` can start
 * another attempt when no `<sparql` follows.
 */
function prologEnd(text: string): number {
  const isSpace = (ch: string): boolean => /\s/.test(ch);
  let i = 0;
  while (isSpace(text.charAt(i))) i += 1;
  if (text.startsWith('<?xml', i)) {
    const end = text.indexOf('?>', i + 5);
    if (end === -1) return -1;
    i = end + 2;
    while (isSpace(text.charAt(i))) i += 1;
  }
  for (;;) {
    if (!text.startsWith('<!--', i)) return i;
    const end = text.indexOf('-->', i + 4);
    if (end === -1) return -1;
    i = end + 3;
    while (isSpace(text.charAt(i))) i += 1;
  }
}

function looksLikeSrx(text: string): boolean {
  if (!text.includes('sparql-results#')) return false;
  const start = prologEnd(text);
  if (start === -1 || !text.startsWith('<sparql', start)) return false;
  const next = text.charAt(start + '<sparql'.length);
  return next === '' || !/[A-Za-z0-9_]/.test(next);
}

const detector: FormatDetector = {
  id: 'srx-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeSrx(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

function decodeSrx(blob: { bytes: Uint8Array }): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  if (text.trim() === '') {
    return { chunks: [], refusals: [refuse('empty', 'srx source has no content')] };
  }
  try {
    return { chunks: chunksOf(text, parseDocument(text)), refusals: [] };
  } catch (error) {
    return {
      chunks: [],
      refusals: [refuse('decode-failed', `srx: ${(error as SrxFailure).message}`)],
    };
  }
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'stable-row-id'],
  decode(blob) {
    return decodeSrx(blob);
  },
};

/** The srx adapter's entry, as registered in the built-in table. */
export const srxAdapter: AdapterEntry = { detector, decoder };
