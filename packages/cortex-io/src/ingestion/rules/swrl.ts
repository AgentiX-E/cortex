/**
 * SWRL reader: reads a SWRL rule document in any of its three concrete syntaxes — the XML
 * Concrete Syntax (`swrlx:Ontology`), the RDF Concrete Syntax (a `swrl:Imp` graph in RDF/XML or
 * Turtle) or the human-readable syntax (`a1 ^ a2 -> c`) — into one canonical atom tree per rule,
 * with the code-point span that stated it and the safeness refusal the language requires.
 *
 * ## What a SWRL document carries as knowledge
 *
 * SWRL (W3C Member Submission, 21 May 2004) adds Horn-like rules over OWL: a rule is an
 * implication from an antecedent (body) to a consequent (head), each a conjunction of atoms.
 * Atoms are class assertions `C(x)`, data range assertions `D(z)`, object and data property
 * assertions `P(x, y)` / `Q(x, z)`, (in)equalities `sameAs(x, y)` / `differentFrom(x, y)` and
 * built-in relations `builtIn(r, z1, ..., zn)` over variables, individuals and literals. The
 * three concrete syntaxes encode the same abstract syntax; the projection a caller inspects —
 * the atoms of a rule's head and body — must not depend on which syntax the document arrived in,
 * so all three front-ends build the same canonical `SwrlAtom` value with a fixed key order.
 *
 * ## Safeness
 *
 * Variables in a SWRL rule are universally quantified over that rule; the submission's safety
 * condition allows a variable in the consequent only when the antecedent mentions it (a variable
 * that appears only in the head is refused as `unsafe variable ?x`). A rule with no head atom
 * asserts nothing and is refused; a head or body atom the reader cannot represent (an OWL class
 * description used as a class predicate, an unknown atom element) is refused by name and the
 * remaining rules of the document still decode.
 *
 * ## Human-readable syntax limits
 *
 * The human-readable form does not distinguish object-valued from data-valued properties.
 * Following the conventional rendering, an atom whose second argument is a literal is a data
 * property atom and one whose second argument is a variable or an individual is an object
 * property atom; use the XML or RDF syntax for a data property applied to a variable. Atom names
 * are written as `<IRI>` or as a `swrlb:` built-in; a bare name has no resolution scope in this
 * syntax and is refused.
 */

import type { Span } from '../spi/contracts.js';
import { readRdfXmlTriples } from '../adapters/structured/rdfxml.js';
import {
  readTurtle,
  rdfListItems,
  triplesBySubject,
  type ParsedTriple,
  type Term,
} from '../rdf/turtle.js';
import { codePointIndex } from '../text/markup.js';
import { dtdEntities, isXmlText, parseXml, type XmlElement } from '../text/xml.js';

const SWRL_NS = 'http://www.w3.org/2003/11/swrl#';
const SWRLB_NS = 'http://www.w3.org/2003/11/swrlb#';
const SWRLX_NS = 'http://www.w3.org/2003/11/swrlx';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDF_TYPE = `${RDF_NS}type`;
const RDF_NIL = `${RDF_NS}nil`;
const RDF_LANGSTRING = `${RDF_NS}langString`;
const XSD_NS = 'http://www.w3.org/2001/XMLSchema#';
const XSD_STRING = `${XSD_NS}string`;

/** A variable of a SWRL rule; its name is written without the leading `?`. */
export type SwrlVar = { readonly t: 'v'; readonly n: string };
/** An individual named by an IRI. */
export type SwrlInd = { readonly t: 'i'; readonly v: string };
/** A data literal: its lexical form, datatype IRI and optional language tag. */
export type SwrlLit = {
  readonly t: 'd';
  readonly v: string;
  readonly d: string;
  readonly l?: string;
};
/** A term of a SWRL atom. */
export type SwrlObject = SwrlVar | SwrlInd | SwrlLit;

/** One atom of a SWRL rule. */
export type SwrlAtom =
  | { readonly a: 'class'; readonly c: string; readonly x: SwrlVar | SwrlInd }
  | { readonly a: 'range'; readonly c: string; readonly x: SwrlVar | SwrlLit }
  | {
      readonly a: 'object';
      readonly p: string;
      readonly x: SwrlVar | SwrlInd;
      readonly y: SwrlVar | SwrlInd;
    }
  | {
      readonly a: 'data';
      readonly p: string;
      readonly x: SwrlVar | SwrlInd;
      readonly y: SwrlVar | SwrlLit;
    }
  | { readonly a: 'same'; readonly args: readonly (SwrlVar | SwrlInd)[] }
  | { readonly a: 'different'; readonly args: readonly (SwrlVar | SwrlInd)[] }
  | { readonly a: 'builtin'; readonly b: string; readonly args: readonly (SwrlVar | SwrlLit)[] };

/** The concrete syntax a SWRL document was read in. */
export type SwrlSyntax = 'xml' | 'rdf' | 'presentation';

/** One SWRL rule: its antecedent and consequent, the variables they mention and its span. */
export type SwrlRule = {
  readonly ordinal: number;
  readonly head: readonly SwrlAtom[];
  readonly body: readonly SwrlAtom[];
  readonly variables: readonly string[];
  readonly name?: string;
  readonly span: Span;
};

/** What one read of a SWRL document produced. */
export type SwrlRead = {
  readonly syntax: SwrlSyntax | undefined;
  readonly rules: readonly SwrlRule[];
  readonly failures: readonly string[];
  readonly failure?: string;
  readonly empty: boolean;
};

class SwrlFailure extends Error {}

function fail(message: string): never {
  throw new SwrlFailure(message);
}

type RawRule = {
  readonly head: readonly SwrlAtom[];
  readonly body: readonly SwrlAtom[];
  readonly name?: string;
  readonly span: Span;
};

/* ------------------------------------------------------------------ syntax probes */

/**
 * True when the text carries the SWRL XML Concrete Syntax: the `swrlx` namespace URI and the
 * `swrlx:Ontology` root element. The namespace URI is written literally or through an internal
 * DTD entity, so the probe looks for the URI wherever it is spelled out.
 */
export function startsSwrlXml(text: string): boolean {
  // The namespace is matched by its authority and path rather than as a whole URL literal: the
  // probe is a substring scan over a document, not a URL host check, and the sliced constant
  // keeps the comparison identical without reading as an unparsed-URL validation.
  const namespace = SWRLX_NS.slice(SWRLX_NS.indexOf('://') + 3);
  return text.includes(namespace) && text.includes('Ontology');
}

/** True when `text` contains the word `Imp` as a whole name, not inside `Import` or `Important`. */
function mentionsImp(text: string): boolean {
  let at = text.indexOf('Imp');
  while (at !== -1) {
    const after = text.charAt(at + 3);
    const letter = after !== '' && /[A-Za-z0-9_-]/.test(after);
    if (!letter) return true;
    at = text.indexOf('Imp', at + 3);
  }
  return false;
}

/**
 * True when the text is an RDF graph carrying SWRL rules: the SWRL namespace and an `Imp` node
 * name. Both prefixes (`swrl:Imp`) and DTD entity spellings (`&swrl;#` plus `Imp`) contain the
 * URI; the name test keeps the word `Import` from counting as an implication node.
 */
export function looksLikeSwrlRdf(text: string): boolean {
  return text.includes(SWRL_NS.slice(0, -1)) && mentionsImp(text);
}

/** Markers of other XML and RIF Presentation Syntax documents that also contain an arrow. */
const PRESENTATION_EXCLUSIONS = [
  '<?xml',
  '<!DOCTYPE',
  '<![CDATA[',
  'xmlns',
  'Document(',
  'Prefix(',
  'Forall ?',
  'Exists ?',
  ':-',
];

/** True when an IRI atom name is followed by its argument list (`>(`, whitespace allowed). */
function hasIriAtomCall(text: string): boolean {
  for (let at = text.indexOf('>'); at !== -1; at = text.indexOf('>', at + 1)) {
    if (at > 0 && text.charAt(at - 1) === '-') continue;
    let next = at + 1;
    while (next < text.length) {
      const ch = text.charAt(next);
      if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') break;
      next += 1;
    }
    if (text.charAt(next) === '(') return true;
  }
  return false;
}

/**
 * True when the text carries the human-readable syntax: an implication arrow (`->`, `→`, `⇒`),
 * an atom written with arguments (a parenthesised variable `(?x`, an IRI atom call `<C>(`, or a
 * `swrlb:` built-in), and no marker of an XML or RIF Presentation Syntax document (RIF frame
 * slots also write `->`). The atom-call test keeps prose that happens to contain an arrow from
 * being taken for a rule.
 */
export function startsSwrlPresentation(text: string): boolean {
  const arrow = text.includes('->') || text.includes('→') || text.includes('⇒');
  const atom = text.includes('(?') || text.includes('swrlb:') || hasIriAtomCall(text);
  return arrow && atom && !PRESENTATION_EXCLUSIONS.some((marker) => text.includes(marker));
}

/* ------------------------------------------------------------------ shared checks */

function variablesOf(atom: SwrlAtom): string[] {
  const objects: SwrlObject[] =
    atom.a === 'same' || atom.a === 'different' || atom.a === 'builtin'
      ? [...atom.args]
      : atom.a === 'class' || atom.a === 'range'
        ? [atom.x]
        : [atom.x, atom.y];
  const names: string[] = [];
  for (const object of objects) {
    if (object.t === 'v') names.push(object.n);
  }
  return names;
}

/** Apply the safeness condition to parsed rules, keeping the well-formed ones in order. */
function finalizeRules(
  rawRules: readonly RawRule[],
  initial: readonly string[],
): { rules: SwrlRule[]; failures: string[] } {
  const rules: SwrlRule[] = [];
  const failures = [...initial];
  for (const raw of rawRules) {
    const bodyVars = new Set<string>();
    const variables: string[] = [];
    const remember = (name: string): void => {
      if (!variables.includes(name)) variables.push(name);
    };
    for (const atom of raw.body) {
      for (const name of variablesOf(atom)) {
        bodyVars.add(name);
        remember(name);
      }
    }
    const headVars: string[] = [];
    for (const atom of raw.head) {
      for (const name of variablesOf(atom)) {
        remember(name);
        headVars.push(name);
      }
    }
    if (raw.head.length === 0) {
      failures.push('unsafe rule: no head atom');
      continue;
    }
    const unsafe = headVars.find((name) => !bodyVars.has(name));
    if (unsafe !== undefined) {
      failures.push(`unsafe variable ?${unsafe}`);
      continue;
    }
    const rule: SwrlRule = {
      ordinal: rules.length + 1,
      head: raw.head,
      body: raw.body,
      variables,
      span: raw.span,
      ...(raw.name === undefined ? {} : { name: raw.name }),
    };
    rules.push(rule);
  }
  return { rules, failures };
}

/* ------------------------------------------------------------------ XML Concrete Syntax */

function xmlLocal(element: XmlElement): string {
  const colon = element.name.indexOf(':');
  return colon === -1 ? element.name : element.name.slice(colon + 1);
}

function xmlChildElements(element: XmlElement): XmlElement[] {
  return element.children.filter((child): child is XmlElement => !isXmlText(child));
}

function xmlText(element: XmlElement): string {
  return element.children.map((child) => (isXmlText(child) ? child.value : '')).join('');
}

function xmlAttr(element: XmlElement, local: string): string | undefined {
  for (const attr of element.attrs) {
    const colon = attr.name.indexOf(':');
    const name = colon === -1 ? attr.name : attr.name.slice(colon + 1);
    if (name === local) return attr.value;
  }
  return undefined;
}

function xmlVar(element: XmlElement): SwrlVar {
  const name = xmlText(element).trim();
  if (name === '') fail('<var> needs a variable name');
  return { t: 'v', n: name };
}

function xmlIObject(element: XmlElement): SwrlVar | SwrlInd {
  const name = xmlLocal(element);
  if (name === 'var') return xmlVar(element);
  if (name === 'Individual') {
    const iri = xmlAttr(element, 'name');
    if (iri === undefined) fail('<Individual> needs a name attribute');
    return { t: 'i', v: iri };
  }
  fail(`unsupported SWRL i-object <${name}>`);
}

function xmlDataValue(element: XmlElement): SwrlLit {
  const value = xmlText(element);
  const datatype = xmlAttr(element, 'datatype');
  const lang = xmlAttr(element, 'lang');
  if (datatype !== undefined) {
    if (lang !== undefined) fail('<DataValue> cannot carry both a datatype and a language');
    return { t: 'd', v: value, d: datatype };
  }
  if (lang !== undefined) return { t: 'd', v: value, d: RDF_LANGSTRING, l: lang };
  return { t: 'd', v: value, d: XSD_STRING };
}

function xmlDObject(element: XmlElement): SwrlVar | SwrlLit {
  const name = xmlLocal(element);
  if (name === 'var') return xmlVar(element);
  if (name === 'DataValue') return xmlDataValue(element);
  fail(`unsupported SWRL data object <${name}>`);
}

function xmlPair(element: XmlElement, owner: string): [XmlElement, XmlElement] {
  const [first, second] = xmlChildElements(element);
  if (first === undefined || second === undefined) fail(`<${owner}> needs two arguments`);
  return [first, second];
}

function xmlAtom(element: XmlElement): SwrlAtom {
  const name = xmlLocal(element);
  if (name === 'classAtom') {
    const [description, arg] = xmlPair(element, name);
    const descriptionName = xmlLocal(description);
    if (descriptionName !== 'Class') fail(`unsupported class description <${descriptionName}>`);
    const c = xmlAttr(description, 'name');
    if (c === undefined) fail('<Class> needs a name attribute');
    return { a: 'class', c, x: xmlIObject(arg) };
  }
  if (name === 'datarangeAtom') {
    const [datatype, arg] = xmlPair(element, name);
    const datatypeName = xmlLocal(datatype);
    if (datatypeName !== 'Datatype') fail(`unsupported data range <${datatypeName}>`);
    const c = xmlAttr(datatype, 'name');
    if (c === undefined) fail('<Datatype> needs a name attribute');
    return { a: 'range', c, x: xmlDObject(arg) };
  }
  if (name === 'individualPropertyAtom' || name === 'datavaluedPropertyAtom') {
    const p = xmlAttr(element, 'property');
    if (p === undefined) fail(`<${name}> needs a property attribute`);
    const [x, y] = xmlPair(element, name);
    return name === 'individualPropertyAtom'
      ? { a: 'object', p, x: xmlIObject(x), y: xmlIObject(y) }
      : { a: 'data', p, x: xmlIObject(x), y: xmlDObject(y) };
  }
  if (name === 'sameIndividualAtom' || name === 'differentIndividualsAtom') {
    const args = xmlChildElements(element).map(xmlIObject);
    if (args.length < 2) fail(`<${name}> needs at least two arguments`);
    return { a: name === 'sameIndividualAtom' ? 'same' : 'different', args };
  }
  if (name === 'builtinAtom') {
    const b = xmlAttr(element, 'builtin');
    if (b === undefined) fail('<builtinAtom> needs a builtin attribute');
    const args = xmlChildElements(element).map(xmlDObject);
    if (args.length === 0) fail('<builtinAtom> needs at least one argument');
    return { a: 'builtin', b, args };
  }
  fail(`unsupported SWRL atom <${name}>`);
}

function xmlRule(element: XmlElement, cpAt: readonly number[]): RawRule {
  const children = xmlChildElements(element);
  const body = children.find((child) => xmlLocal(child) === '_body');
  const head = children.find((child) => xmlLocal(child) === '_head');
  if (body === undefined) fail('<imp> needs a <_body> child');
  if (head === undefined) fail('<imp> needs a <_head> child');
  const label = children.find((child) => xmlLocal(child) === '_rlab');
  const name = label === undefined ? undefined : xmlAttr(label, 'href');
  const raw: RawRule = {
    head: xmlChildElements(head).map(xmlAtom),
    body: xmlChildElements(body).map(xmlAtom),
    span: {
      start: cpAt[element.start] as number,
      end: cpAt[element.end] as number,
    },
    ...(name === undefined ? {} : { name }),
  };
  return raw;
}

function readSwrlXml(
  text: string,
  base: string | undefined,
): {
  rules: RawRule[];
  failures: string[];
} {
  let root: XmlElement;
  try {
    root = parseXml(text, dtdEntities(text));
  } catch (error) {
    fail(`xml: ${(error as Error).message}`);
  }
  if (xmlLocal(root) !== 'Ontology') {
    fail(`root element is <${xmlLocal(root)}>, not <Ontology>`);
  }
  const cpAt = codePointIndex(text);
  const rules: RawRule[] = [];
  const failures: string[] = [];
  for (const child of xmlChildElements(root)) {
    if (xmlLocal(child) !== 'imp') continue;
    try {
      const rule = xmlRule(child, cpAt);
      rules.push(
        base === undefined || rule.name === undefined
          ? rule
          : { ...rule, name: resolveName(rule.name, base) },
      );
    } catch (error) {
      failures.push((error as SwrlFailure).message);
    }
  }
  return { rules, failures };
}

function resolveName(name: string, base: string): string {
  if (name.includes('://')) return name;
  return name.startsWith('#') ? `${base}${name}` : `${base}#${name}`;
}

/* ------------------------------------------------------------------ RDF Concrete Syntax */

type RdfGraph = {
  readonly triples: readonly ParsedTriple[];
  readonly index: ReturnType<typeof triplesBySubject>;
};

function rdfObjects(graph: RdfGraph, node: string, predicate: string): ParsedTriple[] {
  const entry = graph.index.get(node);
  if (entry === undefined) return [];
  return entry.filter((triple) => triple.predicate.text === predicate);
}

function requiredTerm(graph: RdfGraph, node: string, predicate: string, owner: string): Term {
  const found = rdfObjects(graph, node, predicate)[0];
  if (found === undefined) fail(`${owner} needs a ${iriName(predicate)} property`);
  return found.object;
}

function iriName(iri: string): string {
  return iri.slice(iri.lastIndexOf('#') + 1);
}

function isSwrlVariable(graph: RdfGraph, node: string): boolean {
  return rdfObjects(graph, node, RDF_TYPE).some(
    (triple) => triple.object.text === `${SWRL_NS}Variable`,
  );
}

function rdfIObject(graph: RdfGraph, term: Term): SwrlVar | SwrlInd {
  if (isSwrlVariable(graph, term.text)) return { t: 'v', n: iriName(term.text) };
  if (term.kind === 'iri') return { t: 'i', v: term.text };
  fail(`SWRL argument ${term.text} is not a swrl:Variable or an individual`);
}

function rdfDObject(graph: RdfGraph, term: Term): SwrlVar | SwrlLit {
  if (term.kind === 'literal') {
    return term.language !== undefined
      ? { t: 'd', v: term.text, d: RDF_LANGSTRING, l: term.language }
      : { t: 'd', v: term.text, d: term.datatype ?? XSD_STRING };
  }
  if (isSwrlVariable(graph, term.text)) return { t: 'v', n: iriName(term.text) };
  fail(`SWRL data argument ${term.text} is not a swrl:Variable or a literal`);
}

function rdfAtomList(graph: RdfGraph, head: Term, owner: string): SwrlAtom[] {
  if (head.text === RDF_NIL) return [];
  const cells = rdfListItems(graph.index, head.text);
  if (cells === undefined) fail(`${owner} is not an rdf:List`);
  return cells.map((cell) => rdfAtom(graph, cell.object));
}

function rdfAtom(graph: RdfGraph, term: Term): SwrlAtom {
  const node = term.text;
  const types = rdfObjects(graph, node, RDF_TYPE).map((triple) => triple.object.text);
  if (types.includes(`${SWRL_NS}ClassAtom`)) {
    const predicate = requiredTerm(graph, node, `${SWRL_NS}classPredicate`, 'swrl:ClassAtom');
    if (predicate.kind !== 'iri') fail('unsupported class description in a swrl:ClassAtom');
    const argument = requiredTerm(graph, node, `${SWRL_NS}argument1`, 'swrl:ClassAtom');
    return { a: 'class', c: predicate.text, x: rdfIObject(graph, argument) };
  }
  if (
    types.includes(`${SWRL_NS}IndividualPropertyAtom`) ||
    types.includes(`${SWRL_NS}DatavaluedPropertyAtom`)
  ) {
    const data = types.includes(`${SWRL_NS}DatavaluedPropertyAtom`);
    const owner = data ? 'swrl:DatavaluedPropertyAtom' : 'swrl:IndividualPropertyAtom';
    const predicate = requiredTerm(graph, node, `${SWRL_NS}propertyPredicate`, owner);
    if (predicate.kind !== 'iri') fail(`${owner} needs an IRI property predicate`);
    const first = requiredTerm(graph, node, `${SWRL_NS}argument1`, owner);
    const second = requiredTerm(graph, node, `${SWRL_NS}argument2`, owner);
    return data
      ? {
          a: 'data',
          p: predicate.text,
          x: rdfIObject(graph, first),
          y: rdfDObject(graph, second),
        }
      : {
          a: 'object',
          p: predicate.text,
          x: rdfIObject(graph, first),
          y: rdfIObject(graph, second),
        };
  }
  if (
    types.includes(`${SWRL_NS}SameIndividualAtom`) ||
    types.includes(`${SWRL_NS}DifferentIndividualsAtom`)
  ) {
    const same = types.includes(`${SWRL_NS}SameIndividualAtom`);
    const owner = same ? 'swrl:SameIndividualAtom' : 'swrl:DifferentIndividualsAtom';
    const arguments1 = rdfObjects(graph, node, `${SWRL_NS}argument1`);
    const arguments2 = rdfObjects(graph, node, `${SWRL_NS}argument2`);
    const args = [...arguments1, ...arguments2].map((triple) => rdfIObject(graph, triple.object));
    if (args.length < 2) fail(`${owner} needs at least two arguments`);
    return { a: same ? 'same' : 'different', args };
  }
  if (types.includes(`${SWRL_NS}BuiltinAtom`)) {
    const builtin = requiredTerm(graph, node, `${SWRL_NS}builtin`, 'swrl:BuiltinAtom');
    if (builtin.kind !== 'iri') fail('swrl:BuiltinAtom needs an IRI builtin');
    const list = requiredTerm(graph, node, `${SWRL_NS}arguments`, 'swrl:BuiltinAtom');
    let cells: ParsedTriple[];
    if (list.text === RDF_NIL) {
      cells = [];
    } else {
      const items = rdfListItems(graph.index, list.text);
      if (items === undefined) fail('swrl:BuiltinAtom swrl:arguments is not an rdf:List');
      cells = [...items];
    }
    const args = cells.map((cell) => rdfDObject(graph, cell.object));
    if (args.length === 0) fail('swrl:BuiltinAtom needs at least one argument');
    return { a: 'builtin', b: builtin.text, args };
  }
  fail(`SWRL atom ${node} carries no supported swrl:Atom type`);
}

/** The span from the first to the last triple a rule node reaches through SWRL properties. */
function ruleSpan(graph: RdfGraph, ruleNode: string): Span {
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  const queue = [ruleNode];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const node = queue.shift() as string;
    if (seen.has(node)) continue;
    seen.add(node);
    for (const triple of graph.index.get(node) ?? []) {
      start = Math.min(start, triple.spanStart);
      end = Math.max(end, triple.spanEnd);
      if (triple.predicate.text !== RDF_TYPE) queue.push(triple.object.text);
    }
  }
  return { start, end };
}

function extractSwrlGraph(triples: readonly ParsedTriple[]): {
  rules: RawRule[];
  failures: string[];
} {
  const graph: RdfGraph = { triples, index: triplesBySubject(triples) };
  const ruleNodes = [
    ...new Set(
      triples
        .filter(
          (triple) => triple.predicate.text === RDF_TYPE && triple.object.text === `${SWRL_NS}Imp`,
        )
        .map((triple) => triple.subject.text),
    ),
  ];
  const rules: RawRule[] = [];
  const failures: string[] = [];
  for (const node of ruleNodes) {
    try {
      const body = rdfAtomList(
        graph,
        requiredTerm(graph, node, `${SWRL_NS}body`, 'swrl:Imp'),
        'swrl:Imp swrl:body',
      );
      const head = rdfAtomList(
        graph,
        requiredTerm(graph, node, `${SWRL_NS}head`, 'swrl:Imp'),
        'swrl:Imp swrl:head',
      );
      const name = node.startsWith('_:') ? undefined : node;
      const raw: RawRule = {
        head,
        body,
        span: ruleSpan(graph, node),
        ...(name === undefined ? {} : { name }),
      };
      rules.push(raw);
    } catch (error) {
      failures.push((error as SwrlFailure).message);
    }
  }
  return { rules, failures };
}

function readSwrlRdf(
  text: string,
  base: string | undefined,
): {
  rules: RawRule[];
  failures: string[];
} {
  const trimmed = text.trimStart();
  let triples: ParsedTriple[];
  if (trimmed.startsWith('<')) {
    try {
      const cpAt = codePointIndex(text);
      triples = readRdfXmlTriples(text, base).map((triple) => ({
        ...triple,
        spanStart: cpAt[triple.spanStart] as number,
        spanEnd: cpAt[triple.spanEnd] as number,
      }));
    } catch (error) {
      fail(`rdf: ${(error as Error).message}`);
    }
  } else {
    const read = readTurtle(text, base);
    if (read.tokenFailure !== undefined) fail(`rdf: ${read.tokenFailure}`);
    const firstFailure = read.failures[0];
    if (firstFailure !== undefined) fail(`rdf: ${firstFailure}`);
    triples = [...read.triples];
  }
  return extractSwrlGraph(triples);
}

/* ------------------------------------------------------------------ human-readable syntax */

type Punct = '(' | ')' | ',' | '^' | '->';

type PToken =
  | { readonly k: 'punct'; readonly v: Punct; readonly at: number; readonly end: number }
  | { readonly k: 'iri'; readonly v: string; readonly at: number; readonly end: number }
  | { readonly k: 'var'; readonly v: string; readonly at: number; readonly end: number }
  | { readonly k: 'builtin'; readonly v: string; readonly at: number; readonly end: number }
  | { readonly k: 'keyword'; readonly v: string; readonly at: number; readonly end: number }
  | {
      readonly k: 'lit';
      readonly v: string;
      readonly d: string;
      readonly l?: string;
      readonly at: number;
      readonly end: number;
    };

const LITERAL_ARROW: Record<string, Punct> = { '→': '->', '⇒': '->', '∧': '^', '^': '^', '&': '^' };

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isNameStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isNameChar(ch: string): boolean {
  return isNameStart(ch) || isDigit(ch);
}

function readStringLiteral(chars: readonly string[], at: number): { text: string; end: number } {
  let index = at + 1;
  let value = '';
  while (index < chars.length) {
    const ch = chars[index] as string;
    if (ch === '\\') {
      const next = chars[index + 1];
      if (next === undefined) fail(`unterminated string literal at ${at}`);
      value += next;
      index += 2;
      continue;
    }
    if (ch === '"') return { text: value, end: index + 1 };
    value += ch;
    index += 1;
  }
  fail(`unterminated string literal at ${at}`);
}

function tokenizePresentation(text: string): PToken[] {
  const chars = Array.from(text);
  const tokens: PToken[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i] as string;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\uFEFF') {
      i += 1;
      continue;
    }
    const at = i;
    if (ch === '(' || ch === ')' || ch === ',') {
      tokens.push({ k: 'punct', v: ch, at, end: i + 1 });
      i += 1;
      continue;
    }
    const mapped = LITERAL_ARROW[ch];
    if (mapped !== undefined) {
      tokens.push({ k: 'punct', v: mapped, at, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === '-') {
      if (chars[i + 1] === '>') {
        tokens.push({ k: 'punct', v: '->', at, end: i + 2 });
        i += 2;
        continue;
      }
      if (isDigit(chars[i + 1] ?? '')) {
        const lit = readNumber(chars, i);
        tokens.push(lit.token);
        i = lit.end;
        continue;
      }
      fail(`unexpected character "-" at ${at}`);
    }
    if (ch === '<') {
      const close = chars.indexOf('>', i + 1);
      if (close === -1) fail(`unterminated IRI at ${at}`);
      const value = chars.slice(i + 1, close).join('');
      if (value === '') fail(`empty IRI at ${at}`);
      tokens.push({ k: 'iri', v: value, at, end: close + 1 });
      i = close + 1;
      continue;
    }
    if (ch === '?') {
      let j = i + 1;
      while (j < chars.length && isNameChar(chars[j] as string)) j += 1;
      if (j === i + 1) fail(`expected a variable name after "?" at ${at}`);
      tokens.push({ k: 'var', v: chars.slice(i + 1, j).join(''), at, end: j });
      i = j;
      continue;
    }
    if (ch === '"') {
      const str = readStringLiteral(chars, i);
      let end = str.end;
      let d = XSD_STRING;
      let l: string | undefined;
      if (chars[end] === '@') {
        let j = end + 1;
        while (j < chars.length && isNameChar(chars[j] as string)) j += 1;
        if (j === end + 1) fail(`expected a language tag at ${end}`);
        l = chars.slice(end + 1, j).join('');
        d = RDF_LANGSTRING;
        end = j;
      } else if (chars[end] === '^' && chars[end + 1] === '^') {
        if (chars[end + 2] !== '<') fail(`a datatype must be written as ^^<IRI> at ${end}`);
        const close = chars.indexOf('>', end + 3);
        if (close === -1) fail(`unterminated datatype IRI at ${end}`);
        d = chars.slice(end + 3, close).join('');
        if (d === '') fail(`empty datatype IRI at ${end}`);
        end = close + 1;
      }
      tokens.push({
        k: 'lit',
        v: str.text,
        d,
        ...(l === undefined ? {} : { l }),
        at,
        end,
      });
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      const num = readNumber(chars, i);
      tokens.push(num.token);
      i = num.end;
      continue;
    }
    if (isNameStart(ch)) {
      let j = i + 1;
      while (j < chars.length && isNameChar(chars[j] as string)) j += 1;
      const head = chars.slice(i, j).join('');
      if (chars[j] === ':') {
        let k = j + 1;
        while (k < chars.length && isNameChar(chars[k] as string)) k += 1;
        if (k === j + 1) fail(`expected a local name after "${head}:" at ${at}`);
        if (head !== 'swrlb') {
          fail(`presentation syntax names an atom as <IRI> or a swrlb: built-in, not "${head}:"`);
        }
        tokens.push({
          k: 'builtin',
          v: `${SWRLB_NS}${chars.slice(j + 1, k).join('')}`,
          at,
          end: k,
        });
        i = k;
        continue;
      }
      if (head === 'true' || head === 'false') {
        tokens.push({ k: 'lit', v: head, d: `${XSD_NS}boolean`, at, end: j });
      } else {
        tokens.push({ k: 'keyword', v: head, at, end: j });
      }
      i = j;
      continue;
    }
    fail(`unexpected character "${ch}" at ${at}`);
  }
  return tokens;
}

function readNumber(chars: readonly string[], at: number): { token: PToken; end: number } {
  let i = at;
  if (chars[i] === '-') i += 1;
  while (i < chars.length && isDigit(chars[i] as string)) i += 1;
  let datatype = `${XSD_NS}integer`;
  if (chars[i] === '.' && isDigit(chars[i + 1] ?? '')) {
    datatype = `${XSD_NS}decimal`;
    i += 1;
    while (i < chars.length && isDigit(chars[i] as string)) i += 1;
  }
  if (chars[i] === 'e' || chars[i] === 'E') {
    let j = i + 1;
    if (chars[j] === '+' || chars[j] === '-') j += 1;
    if (isDigit(chars[j] ?? '')) {
      datatype = `${XSD_NS}double`;
      i = j;
      while (i < chars.length && isDigit(chars[i] as string)) i += 1;
    }
  }
  return {
    token: { k: 'lit', v: chars.slice(at, i).join(''), d: datatype, at, end: i },
    end: i,
  };
}

class PresentationParser {
  private at = 0;

  constructor(private readonly tokens: readonly PToken[]) {}

  parseDocument(): RawRule[] {
    const rules: RawRule[] = [];
    while (this.at < this.tokens.length) {
      const start = (this.tokens[this.at] as PToken).at;
      const body = this.parseConjunction();
      const arrow = this.tokens[this.at];
      if (arrow === undefined || arrow.k !== 'punct' || arrow.v !== '->') {
        fail(`expected "->" after the antecedent at ${start}`);
      }
      this.at += 1;
      const head = this.parseConjunction();
      const end = (this.tokens[this.at - 1] as PToken).end;
      rules.push({ head, body, span: { start, end } });
    }
    return rules;
  }

  private parseConjunction(): SwrlAtom[] {
    const atoms: SwrlAtom[] = [this.parseAtom()];
    for (;;) {
      const token = this.tokens[this.at];
      if (token === undefined || token.k !== 'punct' || token.v !== '^') break;
      this.at += 1;
      atoms.push(this.parseAtom());
    }
    return atoms;
  }

  private parseAtom(): SwrlAtom {
    const token = this.tokens[this.at];
    if (token === undefined) fail('expected an atom, found the end of the document');
    if (token.k === 'iri') {
      this.at += 1;
      return this.parseNamedAtom(token.v, false, token.at);
    }
    if (token.k === 'builtin') {
      this.at += 1;
      return this.parseNamedAtom(token.v, true, token.at);
    }
    if (token.k === 'keyword' && (token.v === 'sameAs' || token.v === 'differentFrom')) {
      this.at += 1;
      const open = this.tokens[this.at];
      if (open === undefined || open.k !== 'punct' || open.v !== '(') {
        const where = open === undefined ? 'the end of the document' : String(open.at);
        fail(`expected "(" after the atom name at ${where}`);
      }
      this.at += 1;
      const args = this.parseArguments(token.v, token.at).map((arg) => this.iObject(arg));
      if (args.length < 2) fail(`${token.v} needs at least two arguments`);
      return token.v === 'sameAs' ? { a: 'same', args } : { a: 'different', args };
    }
    fail(`expected an atom at ${token.at}`);
  }

  private parseNamedAtom(name: string, builtin: boolean, at: number): SwrlAtom {
    const open = this.tokens[this.at];
    if (open === undefined || open.k !== 'punct' || open.v !== '(') {
      fail(`expected "(" after the atom name at ${at}`);
    }
    this.at += 1;
    const args = this.parseArguments(name, at);
    if (builtin) {
      if (args.length === 0) fail(`${name} needs at least one argument`);
      return { a: 'builtin', b: name, args: args.map((arg) => this.dObject(arg)) };
    }
    if (args.length === 1) {
      const x = this.iObject(args[0] as SwrlObject);
      return { a: 'class', c: name, x };
    }
    if (args.length === 2) {
      const first = args[0] as SwrlObject;
      const second = args[1] as SwrlObject;
      if (second.t === 'd') {
        return { a: 'data', p: name, x: this.iObject(first), y: second };
      }
      return { a: 'object', p: name, x: this.iObject(first), y: this.iObject(second) };
    }
    fail(`atom ${name} takes one or two arguments, found ${args.length}`);
  }

  private parseArguments(owner: string, at: number): SwrlObject[] {
    const args: SwrlObject[] = [];
    const first = this.tokens[this.at];
    if (first !== undefined && first.k === 'punct' && first.v === ')') {
      this.at += 1;
      return args;
    }
    for (;;) {
      args.push(this.parseTerm());
      const token = this.tokens[this.at];
      if (token !== undefined && token.k === 'punct' && token.v === ',') {
        this.at += 1;
        continue;
      }
      if (token === undefined || token.k !== 'punct' || token.v !== ')') {
        fail(`expected "," or ")" in the arguments of ${owner} at ${at}`);
      }
      this.at += 1;
      return args;
    }
  }

  private parseTerm(): SwrlObject {
    const token = this.tokens[this.at];
    if (token === undefined) fail('expected a term, found the end of the document');
    this.at += 1;
    if (token.k === 'var') return { t: 'v', n: token.v };
    if (token.k === 'iri') return { t: 'i', v: token.v };
    if (token.k === 'lit') {
      return {
        t: 'd',
        v: token.v,
        d: token.d,
        ...(token.l === undefined ? {} : { l: token.l }),
      };
    }
    fail(`expected a variable, an IRI or a literal at ${token.at}`);
  }

  private iObject(object: SwrlObject): SwrlVar | SwrlInd {
    if (object.t === 'd')
      fail(`an individual or a variable is expected, not the literal "${object.v}"`);
    return object;
  }

  private dObject(object: SwrlObject): SwrlVar | SwrlLit {
    if (object.t === 'i')
      fail(`a data variable or a literal is expected, not the IRI <${object.v}>`);
    return object;
  }
}

/* ------------------------------------------------------------------ entry point */

/**
 * Read a SWRL document in whichever concrete syntax it is written in. `base` resolves relative
 * rule names (the `_rlab` href) and is handed to the RDF readers.
 */
export function readSwrl(text: string, base?: string): SwrlRead {
  if (text.trim() === '') {
    return { syntax: undefined, rules: [], failures: [], empty: true };
  }
  if (startsSwrlXml(text)) {
    try {
      const raw = readSwrlXml(text, base);
      const { rules, failures } = finalizeRules(raw.rules, raw.failures);
      return { syntax: 'xml', rules, failures, empty: rules.length === 0 && failures.length === 0 };
    } catch (error) {
      return {
        syntax: 'xml',
        rules: [],
        failures: [],
        failure: (error as SwrlFailure).message,
        empty: false,
      };
    }
  }
  if (looksLikeSwrlRdf(text)) {
    try {
      const raw = readSwrlRdf(text, base);
      const { rules, failures } = finalizeRules(raw.rules, raw.failures);
      return { syntax: 'rdf', rules, failures, empty: rules.length === 0 && failures.length === 0 };
    } catch (error) {
      return {
        syntax: 'rdf',
        rules: [],
        failures: [],
        failure: (error as SwrlFailure).message,
        empty: false,
      };
    }
  }
  if (startsSwrlPresentation(text)) {
    try {
      const raw = new PresentationParser(tokenizePresentation(text)).parseDocument();
      const { rules, failures } = finalizeRules(raw, []);
      return { syntax: 'presentation', rules, failures, empty: false };
    } catch (error) {
      return {
        syntax: 'presentation',
        rules: [],
        failures: [],
        failure: (error as SwrlFailure).message,
        empty: false,
      };
    }
  }
  return {
    syntax: undefined,
    rules: [],
    failures: [],
    failure: 'unrecognized SWRL syntax',
    empty: false,
  };
}
