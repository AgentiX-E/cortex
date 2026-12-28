/**
 * RDF/XML adapter: one `symbol` chunk per triple, anchored to the markup that stated it and
 * labelled with the resolved subject, predicate and object.
 *
 * ## What an RDF/XML document carries as knowledge
 *
 * An `.rdf` file is a serialisation of an RDF graph in XML: node elements (`rdf:Description` or a
 * typed class element) carry property elements and property attributes, `rdf:about` / `rdf:ID` /
 * `rdf:nodeID` name the subject, `rdf:resource` / nested node elements / `rdf:nodeID` name a
 * resource object, and text content names a literal with an optional `rdf:datatype` or inherited
 * `xml:lang`. The knowledge unit is the triple: each one becomes a `symbol` chunk whose `labels`
 * carry the resolved subject, predicate and object and whose `span` is the source slice that
 * stated it — the property element for a property triple, the attribute for a property attribute,
 * the opening tag for a typed node's `rdf:type`.
 *
 * ## What the subset covers
 *
 * A hand-written XML tree reader (comments, processing instructions, CDATA, declarations and
 * entity references; namespaces resolved per element; `xml:base` and `xml:lang` inherited) feeds
 * an evaluator that handles the core RDF/XML grammar: `rdf:RDF` or a bare node element as the
 * root, typed node elements (including the `rdf:` container names), `rdf:about`, `rdf:ID` with
 * duplicate detection, `rdf:nodeID` sharing, property elements with `rdf:resource`, `rdf:nodeID`,
 * `rdf:datatype`, nested node elements, `rdf:parseType` Resource / Collection / Literal,
 * `rdf:li` expanded to `rdf:_n`, property attributes, and `rdf:ID` reification statements.
 *
 * ## What is refused by name instead of guessed
 *
 * Syntax terms in the wrong place (`rdf:aboutEach`, `rdf:bagID`, `rdf:parseType` as an element
 * name, `rdf:Description` as a property element), two subject attributes on one node, unbound
 * prefixes, unqualified attributes, duplicate `rdf:ID`, a non-NCName identifier, mixed content
 * where the grammar allows only text or only elements, an unknown `rdf:parseType`, malformed XML
 * and unknown entities are `decode-failed` refusals named `rdfxml: …`. RDF semantics — blank node
 * identity across documents, language-tag normalisation, datatype validity — are left to
 * `cortex-core`.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { isAbsoluteIri, resolveIriReference } from '../../text/iri.js';
import { codePointIndex } from '../../text/markup.js';
import { dtdEntities, isXmlText, parseXml } from '../../text/xml.js';
import type { XmlAttr, XmlElement, XmlFailure } from '../../text/xml.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';
import type { ParsedTriple } from '../../rdf/turtle.js';

const FORMAT_ID = 'rdfxml';
const VERSION = '1';
const EXTENSIONS = ['.rdf', '.owl', '.rdfxml'];
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_TYPE = `${RDF_NS}type`;
const RDF_FIRST = `${RDF_NS}first`;
const RDF_REST = `${RDF_NS}rest`;
const RDF_NIL = `${RDF_NS}nil`;
const RDF_STATEMENT = `${RDF_NS}Statement`;
const RDF_SUBJECT = `${RDF_NS}subject`;
const RDF_PREDICATE = `${RDF_NS}predicate`;
const RDF_OBJECT = `${RDF_NS}object`;
const RDF_XMLLITERAL = `${RDF_NS}XMLLiteral`;

// XML NCName: no colon, letter or underscore first, then letters, digits, `.`, `-`, `_`,
// combining characters and extender marks. Non-ASCII letters are kept as written (the suite has
// an `rdf:ID` of `Dürst`). Ranges are held in a flat table because the combining-mark block
// cannot be written inside a regular-expression character class without a lint warning.
const NC_START_RANGES: readonly number[] = [
  0x41, 0x5a, 0x61, 0x7a, 0x5f, 0x5f, 0xc0, 0xd6, 0xd8, 0xf6, 0xf8, 0x2ff, 0x370, 0x37d, 0x37f,
  0x1fff, 0x200c, 0x200d, 0x2070, 0x218f, 0x2c00, 0x2fef, 0x3001, 0xd7ff, 0xf900, 0xfdcf, 0xfdf0,
  0xfffd, 0x10000, 0xeffff,
];
const NC_EXTRA_RANGES: readonly number[] = [
  0x2d, 0x2e, 0x30, 0x39, 0xb7, 0xb7, 0x300, 0x36f, 0x203f, 0x2040,
];

function withinRanges(code: number, ranges: readonly number[]): boolean {
  for (let i = 0; i < ranges.length; i += 2) {
    if (code >= ranges[i]! && code <= ranges[i + 1]!) return true;
  }
  return false;
}

function isNCName(value: string): boolean {
  let first = true;
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (!withinRanges(code, NC_START_RANGES) && (first || !withinRanges(code, NC_EXTRA_RANGES))) {
      return false;
    }
    first = false;
  }
  return !first;
}

/** Core RDF/XML syntax terms that cannot name a node element. */
const FORBIDDEN_NODE_NAMES = new Set([
  'RDF',
  'ID',
  'about',
  'bagID',
  'parseType',
  'resource',
  'nodeID',
  'datatype',
  'li',
  'aboutEach',
  'aboutEachPrefix',
]);
/** Core syntax terms and `Description` that cannot name a property element. */
const FORBIDDEN_PROPERTY_NAMES = new Set([
  'Description',
  'RDF',
  'ID',
  'about',
  'bagID',
  'parseType',
  'resource',
  'nodeID',
  'datatype',
  'aboutEach',
  'aboutEachPrefix',
]);
/** RDF namespace names that cannot be property attributes. */
const FORBIDDEN_ATTRIBUTE_NAMES = new Set([
  'RDF',
  'ID',
  'about',
  'bagID',
  'parseType',
  'resource',
  'nodeID',
  'datatype',
  'Description',
  'li',
  'aboutEach',
  'aboutEachPrefix',
]);
/** Attributes that shape a property element instead of naming a property. */
const PROPERTY_SYNTAX_ATTRS = new Set(['parseType', 'resource', 'nodeID', 'datatype', 'ID']);

class RdfFailure extends Error {}

function rdfFail(message: string): never {
  throw new RdfFailure(message);
}

type Term = {
  readonly kind: 'iri' | 'blank' | 'literal';
  readonly text: string;
  readonly datatype?: string;
  readonly language?: string;
};

type RawTriple = {
  readonly start: number;
  readonly end: number;
  readonly subject: Term;
  readonly predicate: Term;
  readonly object: Term;
};

type Scope = {
  readonly base: string | undefined;
  readonly language: string | undefined;
  readonly ns: ReadonlyMap<string, string>;
};

type Env = {
  readonly text: string;
  readonly triples: RawTriple[];
  readonly usedLabels: Set<string>;
  readonly nodeIds: Map<string, Term>;
  readonly seenIds: Set<string>;
  counter: number;
};

function iriTerm(text: string): Term {
  return { kind: 'iri', text };
}

function literalTerm(value: string, language: string | undefined): Term {
  return language === undefined
    ? { kind: 'literal', text: value }
    : { kind: 'literal', text: value, language };
}

function freshBlank(env: Env): Term {
  let label: string;
  do {
    env.counter += 1;
    label = `genid${env.counter}`;
  } while (env.usedLabels.has(label));
  env.usedLabels.add(label);
  return { kind: 'blank', text: `_:${label}` };
}

function splitQName(name: string): { readonly prefix: string; readonly local: string } {
  const colon = name.indexOf(':');
  return colon === -1
    ? { prefix: '', local: name }
    : { prefix: name.slice(0, colon), local: name.slice(colon + 1) };
}

function resolveRef(value: string, base: string | undefined, what: string): string {
  if (base === undefined) {
    if (isAbsoluteIri(value)) return value;
    rdfFail(`${what} "${value}" has no base IRI`);
  }
  return resolveIriReference(base, value);
}

function checkNCName(value: string, what: string): void {
  if (!isNCName(value)) rdfFail(`${what} "${value}" is not an NCName`);
}

/** The IRI of an `rdf:ID` on a node element or a property element; the IRI must be unique. */
function nodeById(env: Env, id: string, base: string | undefined): Term {
  checkNCName(id, 'rdf:ID');
  const iri = resolveRef(`#${id}`, base, 'rdf:ID');
  if (env.seenIds.has(iri)) rdfFail(`duplicate rdf:ID "${id}"`);
  env.seenIds.add(iri);
  return iriTerm(iri);
}

/** The blank node an `rdf:nodeID` names; the same identifier refers to the same node. */
function nodeIdTerm(env: Env, id: string): Term {
  checkNCName(id, 'rdf:nodeID');
  const existing = env.nodeIds.get(id);
  if (existing !== undefined) return existing;
  env.usedLabels.add(id);
  const term: Term = { kind: 'blank', text: `_:${id}` };
  env.nodeIds.set(id, term);
  return term;
}

function scopeOf(node: XmlElement, parent: Scope): Scope {
  let ns = parent.ns;
  let base = parent.base;
  let language = parent.language;
  for (const attr of node.attrs) {
    if (attr.name === 'xmlns') {
      const next = new Map(ns);
      next.set('', attr.value);
      ns = next;
    } else if (attr.name.startsWith('xmlns:')) {
      const next = new Map(ns);
      next.set(attr.name.slice(6), attr.value);
      ns = next;
    } else if (attr.name === 'xml:base') {
      base = resolveRef(attr.value, base, 'xml:base');
    } else if (attr.name === 'xml:lang') {
      language = attr.value === '' ? undefined : attr.value;
    }
  }
  return { base, language, ns };
}

function elementIri(node: XmlElement, scope: Scope): string {
  const { prefix, local } = splitQName(node.name);
  if (prefix === '') {
    const bound = scope.ns.get('');
    if (bound === undefined) rdfFail(`element <${node.name}> has no default namespace`);
    return bound + local;
  }
  const bound = scope.ns.get(prefix);
  if (bound === undefined) rdfFail(`unbound prefix "${prefix}" on element <${node.name}>`);
  return bound + local;
}

type Classified = {
  readonly rdf: Map<string, XmlAttr>;
  readonly props: { readonly iri: string; readonly attr: XmlAttr }[];
};

function classifyAttrs(node: XmlElement, scope: Scope): Classified {
  const rdf = new Map<string, XmlAttr>();
  const props: { iri: string; attr: XmlAttr }[] = [];
  for (const attr of node.attrs) {
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
    const { prefix, local } = splitQName(attr.name);
    if (prefix === '') {
      // Names beginning with `xml` are reserved by XML itself and ignored, like attributes in
      // the XML namespace; other unqualified attributes are refused rather than misread.
      if (attr.name.toLowerCase().startsWith('xml')) continue;
      rdfFail(`unqualified attribute "${attr.name}" on <${node.name}>`);
    }
    if (prefix === 'xml') continue;
    const bound = scope.ns.get(prefix);
    if (bound === undefined) rdfFail(`unbound prefix "${prefix}" on attribute ${attr.name}`);
    if (bound === RDF_NS) rdf.set(local, attr);
    else props.push({ iri: bound + local, attr });
  }
  return { rdf, props };
}

function emit(
  env: Env,
  start: number,
  end: number,
  subject: Term,
  predicate: Term,
  object: Term,
): void {
  env.triples.push({ start, end, subject, predicate, object });
}

function buildCollection(env: Env, items: readonly Term[], start: number, end: number): Term {
  if (items.length === 0) return iriTerm(RDF_NIL);
  const nodes = items.map(() => freshBlank(env));
  for (let index = 0; index < items.length; index += 1) {
    const node = nodes[index] as Term;
    const next = index + 1 < items.length ? (nodes[index + 1] as Term) : iriTerm(RDF_NIL);
    emit(env, start, end, node, iriTerm(RDF_FIRST), items[index] as Term);
    emit(env, start, end, node, iriTerm(RDF_REST), next);
  }
  return nodes[0] as Term;
}

function emitReification(
  env: Env,
  reifyId: string,
  base: string | undefined,
  subject: Term,
  predicate: Term,
  object: Term,
  start: number,
  end: number,
): void {
  const statement = nodeById(env, reifyId, base);
  emit(env, start, end, statement, iriTerm(RDF_TYPE), iriTerm(RDF_STATEMENT));
  emit(env, start, end, statement, iriTerm(RDF_SUBJECT), subject);
  emit(env, start, end, statement, iriTerm(RDF_PREDICATE), predicate);
  emit(env, start, end, statement, iriTerm(RDF_OBJECT), object);
}

function textOf(node: XmlElement): string {
  let out = '';
  for (const child of node.children) {
    if (isXmlText(child)) out += child.value;
  }
  return out;
}

function elementChildrenOf(node: XmlElement): XmlElement[] {
  return node.children.filter((child): child is XmlElement => !isXmlText(child));
}

/** Evaluate one node element, emitting its triples and returning its subject term. */
function processNode(env: Env, node: XmlElement, outer: Scope): Term {
  const scope = scopeOf(node, outer);
  const resolved = elementIri(node, scope);
  const local = splitQName(node.name).local;
  if (resolved.startsWith(RDF_NS) && FORBIDDEN_NODE_NAMES.has(local)) {
    rdfFail(`rdf:${local} is not allowed as a node element`);
  }
  const { rdf, props } = classifyAttrs(node, scope);
  const about = rdf.get('about');
  const idAttr = rdf.get('ID');
  const nodeIdAttr = rdf.get('nodeID');
  const named =
    (about === undefined ? 0 : 1) +
    (idAttr === undefined ? 0 : 1) +
    (nodeIdAttr === undefined ? 0 : 1);
  if (named > 1) {
    rdfFail('a node element carries more than one of rdf:about, rdf:ID and rdf:nodeID');
  }
  let subject: Term;
  if (about !== undefined) {
    subject = iriTerm(resolveRef(about.value, scope.base, 'rdf:about'));
  } else if (idAttr !== undefined) {
    subject = nodeById(env, idAttr.value, scope.base);
  } else if (nodeIdAttr !== undefined) {
    subject = nodeIdTerm(env, nodeIdAttr.value);
  } else {
    subject = freshBlank(env);
  }
  if (resolved !== `${RDF_NS}Description`) {
    emit(env, node.start, node.openEnd, subject, iriTerm(RDF_TYPE), iriTerm(resolved));
  }
  for (const [name, attr] of rdf) {
    if (name === 'about' || name === 'ID' || name === 'nodeID') continue;
    if (name === 'type') {
      const typeIri = resolveRef(attr.value, scope.base, 'rdf:type');
      emit(env, attr.start, attr.end, subject, iriTerm(RDF_TYPE), iriTerm(typeIri));
    } else if (FORBIDDEN_ATTRIBUTE_NAMES.has(name)) {
      rdfFail(`rdf:${name} is not allowed as an attribute on a node element`);
    } else {
      emit(
        env,
        attr.start,
        attr.end,
        subject,
        iriTerm(RDF_NS + name),
        literalTerm(attr.value, scope.language),
      );
    }
  }
  for (const prop of props) {
    emit(
      env,
      prop.attr.start,
      prop.attr.end,
      subject,
      iriTerm(prop.iri),
      literalTerm(prop.attr.value, scope.language),
    );
  }
  const li = { next: 0 };
  for (const child of node.children) {
    if (isXmlText(child)) {
      if (child.raw.trim() !== '') {
        rdfFail(`unexpected text inside <${node.name}> at offset ${child.start}`);
      }
      continue;
    }
    processProperty(env, child, subject, scope, li);
  }
  return subject;
}

/** Evaluate one property element under `subject`. */
function processProperty(
  env: Env,
  node: XmlElement,
  subject: Term,
  outer: Scope,
  li: { next: number },
): void {
  const scope = scopeOf(node, outer);
  const resolved = elementIri(node, scope);
  const local = splitQName(node.name).local;
  let predicateIri = resolved;
  if (resolved.startsWith(RDF_NS)) {
    if (FORBIDDEN_PROPERTY_NAMES.has(local)) {
      rdfFail(`rdf:${local} is not allowed as a property element`);
    }
    if (local === 'li') {
      li.next += 1;
      predicateIri = `${RDF_NS}_${li.next}`;
    }
  }
  const predicate = iriTerm(predicateIri);
  const { rdf, props } = classifyAttrs(node, scope);
  for (const name of rdf.keys()) {
    if (!PROPERTY_SYNTAX_ATTRS.has(name)) {
      rdfFail(`rdf:${name} is not allowed on a property element`);
    }
  }
  const parseType = rdf.get('parseType');
  const resource = rdf.get('resource');
  const nodeId = rdf.get('nodeID');
  const datatype = rdf.get('datatype');
  const reifyId = rdf.get('ID');
  if (resource !== undefined && nodeId !== undefined) {
    rdfFail('a property element carries both rdf:resource and rdf:nodeID');
  }
  if (
    parseType !== undefined &&
    (resource !== undefined || nodeId !== undefined || datatype !== undefined)
  ) {
    rdfFail('rdf:parseType cannot be combined with rdf:resource, rdf:nodeID or rdf:datatype');
  }
  const children = elementChildrenOf(node);
  const content = textOf(node);
  const start = node.start;
  const end = node.end;
  const link = (term: Term): void => {
    emit(env, start, end, subject, predicate, term);
    if (reifyId !== undefined) {
      emitReification(env, reifyId.value, scope.base, subject, predicate, term, start, end);
    }
  };
  if (parseType !== undefined) {
    if (props.length > 0)
      rdfFail('property attributes are not allowed on a parseType property element');
    if (parseType.value === 'Resource') {
      if (content.trim() !== '')
        rdfFail('a parseType="Resource" property element cannot hold text');
      const object = freshBlank(env);
      link(object);
      const innerLi = { next: 0 };
      for (const child of children) processProperty(env, child, object, scope, innerLi);
    } else if (parseType.value === 'Collection') {
      if (content.trim() !== '')
        rdfFail('a parseType="Collection" property element cannot hold text');
      const items = children.map((child) => processNode(env, child, scope));
      link(buildCollection(env, items, start, end));
    } else if (parseType.value === 'Literal') {
      const literal: Term = {
        kind: 'literal',
        text: rawInner(node, env.text),
        datatype: RDF_XMLLITERAL,
      };
      link(literal);
    } else {
      rdfFail(`unsupported rdf:parseType "${parseType.value}"`);
    }
    return;
  }
  if (children.length > 0) {
    if (
      children.length > 1 ||
      resource !== undefined ||
      nodeId !== undefined ||
      datatype !== undefined ||
      props.length > 0 ||
      content.trim() !== ''
    ) {
      rdfFail('a property element with nested node elements cannot carry other content');
    }
    link(processNode(env, children[0] as XmlElement, scope));
    return;
  }
  if (datatype !== undefined) {
    if (resource !== undefined || nodeId !== undefined || props.length > 0) {
      rdfFail(
        'rdf:datatype cannot be combined with rdf:resource, rdf:nodeID or property attributes',
      );
    }
    const literal: Term = {
      kind: 'literal',
      text: content,
      datatype: resolveRef(datatype.value, scope.base, 'rdf:datatype'),
    };
    link(literal);
    return;
  }
  if (resource !== undefined || nodeId !== undefined || props.length > 0) {
    if (content.trim() !== '') rdfFail('a property element with attributes cannot carry text');
    const object =
      resource !== undefined
        ? iriTerm(resolveRef(resource.value, scope.base, 'rdf:resource'))
        : nodeId !== undefined
          ? nodeIdTerm(env, nodeId.value)
          : freshBlank(env);
    link(object);
    for (const prop of props) {
      emit(
        env,
        prop.attr.start,
        prop.attr.end,
        object,
        iriTerm(prop.iri),
        literalTerm(prop.attr.value, scope.language),
      );
    }
    return;
  }
  link(literalTerm(content, scope.language));
}

/** The raw inner markup of an XML literal, using the source text as the lexical form. */
function rawInner(node: XmlElement, text: string): string {
  return text.slice(node.innerStart, node.innerEnd);
}

/** Walk the document: `rdf:RDF` holds node elements; any other root is one node element. */
function evaluate(text: string, root: XmlElement, initialBase: string | undefined): RawTriple[] {
  const env: Env = {
    text,
    triples: [],
    usedLabels: new Set(),
    nodeIds: new Map(),
    seenIds: new Set(),
    counter: 0,
  };
  const scope: Scope = { base: initialBase, language: undefined, ns: new Map() };
  const rootScope = scopeOf(root, scope);
  if (elementIri(root, rootScope) === `${RDF_NS}RDF`) {
    for (const child of root.children) {
      if (isXmlText(child)) {
        if (child.raw.trim() !== '') {
          rdfFail(`unexpected text inside <rdf:RDF> at offset ${child.start}`);
        }
        continue;
      }
      processNode(env, child, rootScope);
    }
  } else {
    processNode(env, root, scope);
  }
  return env.triples;
}

function labelsOf(triple: RawTriple): Record<string, string> {
  return {
    subject: triple.subject.text,
    predicate: triple.predicate.text,
    object: triple.object.text,
    objectKind: triple.object.kind,
    ...(triple.object.datatype === undefined ? {} : { objectDatatype: triple.object.datatype }),
    ...(triple.object.language === undefined ? {} : { objectLanguage: triple.object.language }),
  };
}

function looksLikeRdfXml(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<')) return false;
  return trimmed.includes('rdf-syntax-ns#') || /<rdf:RDF[\s>]/.test(trimmed);
}

const detector: FormatDetector = {
  id: 'rdfxml-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeRdfXml(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'rdfxml source has no content')] };
    }
    let root: XmlElement;
    try {
      root = parseXml(text, dtdEntities(text));
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `rdfxml: ${(error as XmlFailure).message}`)],
      };
    }
    let triples: RawTriple[];
    try {
      const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
      triples = evaluate(text, root, base);
    } catch (error) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `rdfxml: ${(error as RdfFailure).message}`)],
      };
    }
    if (triples.length === 0) {
      return { chunks: [], refusals: [refuse('empty', 'rdfxml source has no triples')] };
    }
    const cpAt = codePointIndex(text);
    const chunks: NormalisedChunk[] = triples.map((triple, index) => {
      const start = cpAt[triple.start] as number;
      const end = cpAt[triple.end] as number;
      return {
        id: `triple-${index + 1}`,
        kind: 'symbol',
        span: { start, end },
        text: sliceCodePoints(text, start, end),
        labels: labelsOf(triple),
      };
    });
    return { chunks, refusals: [] };
  },
};

/**
 * Read an RDF/XML document into the triple shape the Turtle reader returns, without the chunk
 * projection: the graph projection a rule reader (SWRL) or a host that wants triples rather than
 * chunks can run on. Throws `XmlFailure` on malformed XML and `RdfFailure` on RDF/XML grammar
 * violations, with the same messages the decoder reports.
 */
export function readRdfXmlTriples(text: string, base?: string): ParsedTriple[] {
  const root = parseXml(text, dtdEntities(text));
  return evaluate(text, root, base).map((triple) => ({
    spanStart: triple.start,
    spanEnd: triple.end,
    subject: triple.subject,
    predicate: triple.predicate,
    object: triple.object,
  }));
}

/** The rdfxml adapter's entry, as registered in the built-in table. */
export const rdfxmlAdapter: AdapterEntry = { detector, decoder };
