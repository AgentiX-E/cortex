/**
 * RuleML reader: reads a Deliberation RuleML 1.0-family document in its XML syntax (`RuleML`
 * root in the `http://ruleml.org/spec` namespace) into one canonical formula tree per top-level
 * formula, with the code-point span that stated it and the named refusals the core grammar
 * requires.
 *
 * ## What a RuleML document carries as knowledge
 *
 * RuleML (Rule Markup Language, Deliberation RuleML 1.0/1.01/1.02/1.03) is an XML rule language
 * whose core is a family of logic-programming sublanguages (Datalog, Hornlog, FOL and their
 * negation, equality and quantified variants). A document has a `RuleML` root holding
 * performatives (`Assert`, `Retract`, `Query`, `Rulebase`, optionally wrapped in `act`) whose
 * formulas are implications (`Implies`, with `if`/`then` edges or two positional formulas),
 * equivalences (`Equivalent` with `torso` edges), conjunctions and disjunctions (`And`/`Or`),
 * quantifiers (`Forall`/`Exists` over `Var`/`declare` bindings), negation (`Neg` strong, `Naf`
 * weak), equations (`Equal` with `left`/`right` edges or two positional terms) and atoms
 * (`Atom` with a `Rel` or `op` predicate, positional `arg`s, `slot`s and rest variables). Terms
 * are variables (`Var`), individuals (`Ind`), data literals (`Data`), Skolem constants
 * (`Skolem`), rest variables (`repo`/`resl`) and functional expressions (`Expr` with `Fun`).
 *
 * ## Canonical projection
 *
 * The projection a caller inspects must not depend on how the XML was written: an `op` edge
 * and a direct `Rel`, an `if`/`then` pair and a positional implication, a `left`/`right` pair
 * and a positional equation, a `declare` wrapper and a bare quantifier variable all produce the
 * same canonical value, with a fixed key order. Attributes outside the core (annotations such
 * as `meta`, `oid`, `degree`, reification `Reify`, `Subsumes`, `Abduce`, signature and key
 * constraints) are refused by name so an incomplete reading is never silent; the remaining
 * formulas of the document still decode.
 *
 * ## Schema-level grammar checks
 *
 * The published RuleML XML grammars make each constructor's arity a grammar rule; a formula that
 * breaks one is refused by name (`<Implies> needs two formulas`, `<Forall> needs at least one
 * variable`, `<slot> needs two terms`, …) and the other formulas still decode. A document that
 * is not well-formed XML, whose root is not `<RuleML>`, or whose root is not in the RuleML
 * namespace is refused as a whole. Legacy 0.91 documents are not claimed.
 */

import type { Span } from '../spi/contracts.js';
import { codePointIndex } from '../text/markup.js';
import { dtdEntities, isXmlText, parseXml, type XmlElement } from '../text/xml.js';

export const RULEML_NS = 'http://ruleml.org/spec';
export const RULEML_LEGACY_NS = 'http://www.ruleml.org/0.91/xsd';
const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';

/** A variable term; `ty` keeps the optional `type` attribute as written. */
export type RulemlVar = { readonly t: 'v'; readonly n: string; readonly ty?: string };
/** An individual constant; `iri` keeps an optional `iri` attribute next to the written name. */
export type RulemlInd = { readonly t: 'i'; readonly v: string; readonly iri?: string };
/** A data literal; `d` keeps the datatype written through `xsi:type` or `type`, unprefixed. */
export type RulemlData = { readonly t: 'd'; readonly v: string; readonly d?: string };
/** A Skolem individual constant. */
export type RulemlSkolem = { readonly t: 'k'; readonly v: string };
/** A rest variable (`repo` positional, `resl` slotted) wrapping its variable term. */
export type RulemlRest = {
  readonly t: 'r';
  readonly k: 'repo' | 'resl';
  readonly x: RulemlVar;
};
/** A functional expression: the function name, positional arguments and optional slots. */
export type RulemlExpr = {
  readonly t: 'e';
  readonly f: string;
  readonly a: readonly RulemlTerm[];
  readonly s?: readonly RulemlSlot[];
};
/** One term of a RuleML formula. */
export type RulemlTerm =
  RulemlVar | RulemlInd | RulemlData | RulemlSkolem | RulemlRest | RulemlExpr;

/** One slotted argument: the role term and its value term. */
export type RulemlSlot = { readonly r: RulemlTerm; readonly v: RulemlTerm };

/** One quantifier binding: the variable name and its optional `type` attribute. */
export type RulemlBinding = { readonly n: string; readonly ty?: string };

/** One formula of a RuleML document. */
export type RulemlFormula =
  | {
      readonly k: 'atom';
      readonly rel: string;
      readonly iri?: string;
      readonly a: readonly RulemlTerm[];
      readonly s?: readonly RulemlSlot[];
    }
  | { readonly k: 'and' | 'or'; readonly a: readonly RulemlFormula[] }
  | { readonly k: 'implies'; readonly if: RulemlFormula; readonly then: RulemlFormula }
  | { readonly k: 'equivalent'; readonly a: readonly RulemlFormula[] }
  | {
      readonly k: 'forall' | 'exists';
      readonly v: readonly RulemlBinding[];
      readonly f: RulemlFormula;
    }
  | { readonly k: 'neg' | 'naf'; readonly f: RulemlFormula }
  | { readonly k: 'equal'; readonly l: RulemlTerm; readonly r: RulemlTerm };

/** The performative that introduced a formula. */
export type RulemlPerformative = 'assert' | 'retract' | 'query' | 'rulebase' | 'document';

/** One opening-tag block: an `act` edge or a performative wrapper. */
export type RulemlBlock = {
  readonly element: 'act' | 'performative';
  readonly performative?: RulemlPerformative;
  readonly mapClosure?: string;
  readonly index?: string;
  readonly actIndex?: string;
  readonly span: Span;
};

/** One top-level formula with its performative context, variables and source span. */
export type RulemlRecord = {
  readonly ordinal: number;
  readonly formula: RulemlFormula;
  readonly variables: readonly string[];
  readonly performative: RulemlPerformative;
  readonly mapClosure?: string;
  readonly actIndex?: string;
  readonly name?: string;
  readonly span: Span;
};

/** What one read of a RuleML document produced. */
export type RulemlRead =
  | { readonly status: 'failure'; readonly failure: string }
  | { readonly status: 'empty' }
  | {
      readonly status: 'document';
      readonly blocks: readonly RulemlBlock[];
      readonly formulas: readonly RulemlRecord[];
      readonly failures: readonly string[];
    };

class RulemlFailure extends Error {}

function fail(message: string): never {
  throw new RulemlFailure(message);
}

type NsMap = Readonly<Record<string, string>>;

type Node = {
  readonly el: XmlElement;
  readonly ns: NsMap;
  readonly local: string;
  readonly uri: string;
};

/** Extend a namespace map with the `xmlns` attributes the element declares. */
function extendNs(parent: NsMap, el: XmlElement): NsMap {
  let ns: Record<string, string> | undefined;
  for (const attr of el.attrs) {
    if (attr.name === 'xmlns') {
      ns ??= { ...parent };
      ns[''] = attr.value;
    } else if (attr.name.startsWith('xmlns:')) {
      ns ??= { ...parent };
      ns[attr.name.slice(6)] = attr.value;
    }
  }
  return ns ?? parent;
}

function splitQName(name: string): { prefix: string; local: string } {
  const colon = name.indexOf(':');
  return colon === -1
    ? { prefix: '', local: name }
    : { prefix: name.slice(0, colon), local: name.slice(colon + 1) };
}

function makeNode(ns: NsMap, el: XmlElement): Node {
  const own = extendNs(ns, el);
  const { prefix, local } = splitQName(el.name);
  const uri = prefix === '' ? (own[''] ?? '') : (own[prefix] ?? '');
  return { el, ns: own, local, uri };
}

function childrenOf(node: Node): Node[] {
  return node.el.children
    .filter((child): child is XmlElement => !isXmlText(child))
    .map((child) => makeNode(node.ns, child));
}

function textOf(el: XmlElement): string {
  return el.children.map((child) => (isXmlText(child) ? child.value : '')).join('');
}

/** The value of an unprefixed attribute, or `undefined`. */
function attr(el: XmlElement, name: string): string | undefined {
  for (const entry of el.attrs) {
    if (entry.name === name) return entry.value;
  }
  return undefined;
}

/** The value of an attribute in `namespace` with local name `local`, or `undefined`. */
function nsAttr(node: Node, namespace: string, local: string): string | undefined {
  for (const entry of node.el.attrs) {
    const { prefix, local: name } = splitQName(entry.name);
    if (name !== local || prefix === '') continue;
    if ((node.ns[prefix] ?? '') === namespace) return entry.value;
  }
  return undefined;
}

function requireRuleml(node: Node): void {
  if (node.uri !== RULEML_NS) {
    const where = node.uri === '' ? 'no namespace' : `namespace "${node.uri}"`;
    fail(`element <${node.local}> is in ${where}, not the RuleML namespace`);
  }
}

function singleChild(node: Node, owner: string): Node {
  requireRuleml(node);
  const children = childrenOf(node);
  if (children.length !== 1) fail(`<${owner}> needs one child element`);
  return children[0] as Node;
}

function textTerm(node: Node): string {
  return textOf(node.el).trim();
}

function parseTerm(node: Node): RulemlTerm {
  requireRuleml(node);
  if (node.local === 'Var') {
    const n = textTerm(node);
    if (n === '') fail('<Var> needs a variable name');
    const ty = attr(node.el, 'type');
    return ty === undefined ? { t: 'v', n } : { t: 'v', n, ty };
  }
  if (node.local === 'Ind') {
    const iri = attr(node.el, 'iri');
    const written = textTerm(node);
    if (written === '' && iri === undefined) fail('<Ind> needs a name or an iri');
    const v = written === '' ? (iri as string) : written;
    return iri === undefined ? { t: 'i', v } : { t: 'i', v, iri };
  }
  if (node.local === 'Data') {
    const v = textTerm(node);
    const dt = nsAttr(node, XSI_NS, 'type') ?? attr(node.el, 'type');
    return dt === undefined ? { t: 'd', v } : { t: 'd', v, d: dt };
  }
  if (node.local === 'Skolem') {
    const v = textTerm(node);
    if (v === '') fail('<Skolem> needs a name');
    return { t: 'k', v };
  }
  if (node.local === 'repo' || node.local === 'resl') {
    const inner = parseTerm(singleChild(node, node.local));
    if (inner.t !== 'v') fail(`<${node.local}> needs a <Var>`);
    return { t: 'r', k: node.local, x: inner };
  }
  if (node.local === 'Expr') return parseExpr(node);
  return fail(`unsupported term element <${node.local}>`);
}

function parseSlot(node: Node): RulemlSlot {
  requireRuleml(node);
  const children = childrenOf(node);
  if (children.length !== 2) fail('<slot> needs two terms');
  return { r: parseTerm(children[0] as Node), v: parseTerm(children[1] as Node) };
}

function parseExpr(node: Node): RulemlExpr {
  requireRuleml(node);
  let fn: string | undefined;
  const args: RulemlTerm[] = [];
  const slots: RulemlSlot[] = [];
  for (const child of childrenOf(node)) {
    requireRuleml(child);
    if (child.local === 'Fun' || child.local === 'op') {
      if (fn !== undefined) fail('<Expr> has more than one <Fun>');
      const fun = child.local === 'op' ? singleChild(child, 'op') : child;
      if (fun.local !== 'Fun') fail('<op> needs a <Fun>');
      fn = textTerm(fun);
      if (fn === '') fail('<Fun> needs a name');
    } else if (child.local === 'slot') {
      slots.push(parseSlot(child));
    } else if (child.local === 'arg') {
      args.push(parseTerm(singleChild(child, 'arg')));
    } else {
      args.push(parseTerm(child));
    }
  }
  if (fn === undefined) fail('<Expr> needs a <Fun>');
  return slots.length === 0 ? { t: 'e', f: fn, a: args } : { t: 'e', f: fn, a: args, s: slots };
}

function parseAtom(node: Node): RulemlFormula {
  requireRuleml(node);
  let rel: string | undefined;
  let iri: string | undefined;
  const args: RulemlTerm[] = [];
  const slots: RulemlSlot[] = [];
  for (const child of childrenOf(node)) {
    requireRuleml(child);
    if (child.local === 'Rel' || child.local === 'op') {
      if (rel !== undefined) fail('<Atom> has more than one predicate');
      const predicate = child.local === 'op' ? singleChild(child, 'op') : child;
      if (predicate.local !== 'Rel') fail('<op> needs a <Rel>');
      rel = textTerm(predicate);
      const written = attr(predicate.el, 'iri');
      if (written !== undefined) iri = written;
    } else if (child.local === 'slot') {
      slots.push(parseSlot(child));
    } else if (child.local === 'arg') {
      args.push(parseTerm(singleChild(child, 'arg')));
    } else {
      args.push(parseTerm(child));
    }
  }
  if (rel === undefined) fail('<Atom> needs an <op> or <Rel>');
  const head = iri === undefined ? { k: 'atom' as const, rel } : { k: 'atom' as const, rel, iri };
  const withArgs = { ...head, a: args };
  return slots.length === 0 ? withArgs : { ...withArgs, s: slots };
}

function singleFormulaEdge(edge: Node, owner: string): RulemlFormula {
  requireRuleml(edge);
  return parseFormula(singleChild(edge, owner));
}

function parseImplies(node: Node): RulemlFormula {
  const kids = childrenOf(node);
  const ifEdge = kids.find((child) => child.uri === RULEML_NS && child.local === 'if');
  const thenEdge = kids.find((child) => child.uri === RULEML_NS && child.local === 'then');
  if (ifEdge !== undefined || thenEdge !== undefined) {
    if (ifEdge === undefined || thenEdge === undefined)
      fail('<Implies> needs both <if> and <then>');
    if (kids.length !== 2) fail('<Implies> mixes <if>/<then> with other children');
    return {
      k: 'implies',
      if: singleFormulaEdge(ifEdge, 'if'),
      then: singleFormulaEdge(thenEdge, 'then'),
    };
  }
  if (kids.length !== 2) fail('<Implies> needs two formulas');
  return {
    k: 'implies',
    if: parseFormula(kids[0] as Node),
    then: parseFormula(kids[1] as Node),
  };
}

function parseEquivalent(node: Node): RulemlFormula {
  const kids = childrenOf(node);
  if (kids.length === 0) fail('<Equivalent> needs at least two formulas');
  const torsos = kids.every((child) => child.uri === RULEML_NS && child.local === 'torso');
  const parts = torsos
    ? kids.map((child) => parseFormula(singleChild(child, 'torso')))
    : kids.map((child) => parseFormula(child));
  if (parts.length < 2) fail('<Equivalent> needs at least two formulas');
  return { k: 'equivalent', a: parts };
}

function bindingOf(node: Node): RulemlBinding {
  if (node.local !== 'Var') fail('<declare> needs a <Var>');
  const n = textTerm(node);
  if (n === '') fail('<Var> needs a variable name');
  const ty = attr(node.el, 'type');
  return ty === undefined ? { n } : { n, ty };
}

function parseQuantifier(node: Node, kind: 'forall' | 'exists'): RulemlFormula {
  const owner = kind === 'forall' ? 'Forall' : 'Exists';
  const bindings: RulemlBinding[] = [];
  let body: Node | undefined;
  for (const child of childrenOf(node)) {
    requireRuleml(child);
    if (child.local === 'declare') {
      bindings.push(bindingOf(singleChild(child, 'declare')));
    } else if (child.local === 'Var' && body === undefined) {
      bindings.push(bindingOf(child));
    } else if (body === undefined) {
      body = child;
    } else {
      fail(`<${owner}> has more than one formula`);
    }
  }
  if (bindings.length === 0) fail(`<${owner}> needs at least one variable`);
  if (body === undefined) fail(`<${owner}> needs a formula`);
  return { k: kind, v: bindings, f: parseFormula(body) };
}

function parseNegation(node: Node, kind: 'neg' | 'naf'): RulemlFormula {
  const owner = kind === 'neg' ? 'Neg' : 'Naf';
  const kids = childrenOf(node);
  if (kids.length !== 1) fail(`<${owner}> needs a formula`);
  const inner = kids[0] as Node;
  if (inner.local === 'strong' || inner.local === 'weak') {
    return { k: kind, f: parseFormula(singleChild(inner, inner.local)) };
  }
  return { k: kind, f: parseFormula(inner) };
}

function parseEqual(node: Node): RulemlFormula {
  const kids = childrenOf(node);
  const left = kids.find((child) => child.uri === RULEML_NS && child.local === 'left');
  const right = kids.find((child) => child.uri === RULEML_NS && child.local === 'right');
  if (left !== undefined || right !== undefined) {
    if (left === undefined || right === undefined) fail('<Equal> needs both <left> and <right>');
    if (kids.length !== 2) fail('<Equal> mixes <left>/<right> with other children');
    return {
      k: 'equal',
      l: parseTerm(singleChild(left, 'left')),
      r: parseTerm(singleChild(right, 'right')),
    };
  }
  if (kids.length !== 2) fail('<Equal> needs two terms');
  return { k: 'equal', l: parseTerm(kids[0] as Node), r: parseTerm(kids[1] as Node) };
}

function parseFormula(node: Node): RulemlFormula {
  requireRuleml(node);
  if (node.local === 'formula') return singleFormulaEdge(node, 'formula');
  if (node.local === 'Atom') return parseAtom(node);
  if (node.local === 'And' || node.local === 'Or') {
    const kind = node.local === 'And' ? 'and' : 'or';
    return { k: kind, a: childrenOf(node).map(parseFormula) };
  }
  if (node.local === 'Implies') return parseImplies(node);
  if (node.local === 'Equivalent') return parseEquivalent(node);
  if (node.local === 'Forall') return parseQuantifier(node, 'forall');
  if (node.local === 'Exists') return parseQuantifier(node, 'exists');
  if (node.local === 'Neg') return parseNegation(node, 'neg');
  if (node.local === 'Naf') return parseNegation(node, 'naf');
  if (node.local === 'Equal') return parseEqual(node);
  return fail(`unsupported element <${node.local}>`);
}

const FORMULA_ELEMENTS: ReadonlySet<string> = new Set([
  'Atom',
  'And',
  'Or',
  'Implies',
  'Equivalent',
  'Forall',
  'Exists',
  'Neg',
  'Naf',
  'Equal',
  'formula',
]);

function collectTermVars(term: RulemlTerm, out: string[], seen: Set<string>): void {
  if (term.t === 'v') {
    if (!seen.has(term.n)) {
      seen.add(term.n);
      out.push(term.n);
    }
    return;
  }
  if (term.t === 'r') {
    collectTermVars(term.x, out, seen);
    return;
  }
  if (term.t === 'e') {
    for (const arg of term.a) collectTermVars(arg, out, seen);
    for (const slot of term.s ?? []) {
      collectTermVars(slot.r, out, seen);
      collectTermVars(slot.v, out, seen);
    }
  }
}

function collectVars(formula: RulemlFormula, out: string[], seen: Set<string>): void {
  switch (formula.k) {
    case 'atom':
      for (const arg of formula.a) collectTermVars(arg, out, seen);
      for (const slot of formula.s ?? []) {
        collectTermVars(slot.r, out, seen);
        collectTermVars(slot.v, out, seen);
      }
      return;
    case 'and':
    case 'or':
    case 'equivalent':
      for (const part of formula.a) collectVars(part, out, seen);
      return;
    case 'implies':
      collectVars(formula.if, out, seen);
      collectVars(formula.then, out, seen);
      return;
    case 'forall':
    case 'exists':
      for (const binding of formula.v) {
        if (!seen.has(binding.n)) {
          seen.add(binding.n);
          out.push(binding.n);
        }
      }
      collectVars(formula.f, out, seen);
      return;
    case 'neg':
    case 'naf':
      collectVars(formula.f, out, seen);
      return;
    case 'equal':
      collectTermVars(formula.l, out, seen);
      collectTermVars(formula.r, out, seen);
      return;
  }
}

function variablesOf(formula: RulemlFormula): string[] {
  const out: string[] = [];
  collectVars(formula, out, new Set<string>());
  return out;
}

function spanOf(el: XmlElement, cpAt: readonly number[], openingOnly: boolean): Span {
  const end = openingOnly ? el.openEnd : el.end;
  return { start: cpAt[el.start] as number, end: cpAt[end] as number };
}

type Context = {
  readonly performative: RulemlPerformative;
  readonly mapClosure: string | undefined;
  readonly actIndex: string | undefined;
};

type Collected = {
  readonly blocks: RulemlBlock[];
  readonly formulas: RulemlRecord[];
  readonly failures: string[];
};

function addFormula(
  node: Node,
  context: Context,
  collected: Collected,
  cpAt: readonly number[],
): void {
  try {
    const formula = parseFormula(node);
    const name = attr(node.el, 'node');
    collected.formulas.push({
      ordinal: collected.formulas.length + 1,
      formula,
      variables: variablesOf(formula),
      performative: context.performative,
      ...(context.mapClosure === undefined ? {} : { mapClosure: context.mapClosure }),
      ...(context.actIndex === undefined ? {} : { actIndex: context.actIndex }),
      ...(name === undefined ? {} : { name }),
      span: spanOf(node.el, cpAt, false),
    });
  } catch (error) {
    collected.failures.push((error as Error).message);
  }
}

function processPerformative(
  node: Node,
  performative: RulemlPerformative,
  actIndex: string | undefined,
  collected: Collected,
  cpAt: readonly number[],
): void {
  const mapClosure = attr(node.el, 'mapClosure');
  collected.blocks.push({
    element: 'performative',
    performative,
    ...(mapClosure === undefined ? {} : { mapClosure }),
    ...(actIndex === undefined ? {} : { actIndex }),
    span: spanOf(node.el, cpAt, true),
  });
  const context: Context = { performative, mapClosure, actIndex };
  for (const child of childrenOf(node)) {
    if (child.uri !== RULEML_NS) {
      collected.failures.push(
        `element <${child.local}> is in namespace "${child.uri}", not the RuleML namespace`,
      );
      continue;
    }
    if (!FORMULA_ELEMENTS.has(child.local)) {
      collected.failures.push(`unsupported element <${child.local}>`);
      continue;
    }
    addFormula(child, context, collected, cpAt);
  }
}

function processNode(
  node: Node,
  context: Context,
  collected: Collected,
  cpAt: readonly number[],
): void {
  if (node.uri !== RULEML_NS) {
    collected.failures.push(`element <${node.local}> is not in the RuleML namespace`);
    return;
  }
  if (node.local === 'act') {
    const index = attr(node.el, 'index');
    collected.blocks.push({
      element: 'act',
      ...(index === undefined ? {} : { index }),
      span: spanOf(node.el, cpAt, true),
    });
    for (const child of childrenOf(node))
      processTopLevel(child, index ?? context.actIndex, collected, cpAt);
    return;
  }
  if (node.local === 'Assert' || node.local === 'Retract' || node.local === 'Query') {
    const performative =
      node.local === 'Assert' ? 'assert' : node.local === 'Retract' ? 'retract' : 'query';
    processPerformative(node, performative, context.actIndex, collected, cpAt);
    return;
  }
  if (node.local === 'Rulebase') {
    processPerformative(node, 'rulebase', context.actIndex, collected, cpAt);
    return;
  }
  if (FORMULA_ELEMENTS.has(node.local)) {
    addFormula(node, context, collected, cpAt);
    return;
  }
  collected.failures.push(`unsupported top-level element <${node.local}>`);
}

function processTopLevel(
  node: Node,
  actIndex: string | undefined,
  collected: Collected,
  cpAt: readonly number[],
): void {
  processNode(node, { performative: 'document', mapClosure: undefined, actIndex }, collected, cpAt);
}

/**
 * Read a RuleML document into blocks, top-level formula records and named per-formula refusals.
 * A document-level failure (not well-formed XML, wrong root or namespace) returns `failure`.
 */
export function readRuleml(text: string): RulemlRead {
  if (text.trim() === '') return { status: 'empty' };
  let rootEl: XmlElement;
  try {
    rootEl = parseXml(text, dtdEntities(text));
  } catch (error) {
    return { status: 'failure', failure: `xml: ${(error as Error).message}` };
  }
  const root = makeNode({}, rootEl);
  if (root.local !== 'RuleML') {
    return { status: 'failure', failure: `root element is <${root.local}>, not <RuleML>` };
  }
  if (root.uri !== RULEML_NS) {
    const where = root.uri === '' ? 'no namespace' : `namespace "${root.uri}"`;
    return { status: 'failure', failure: `root element is in ${where}, not the RuleML namespace` };
  }
  const cpAt = codePointIndex(text);
  const collected: Collected = { blocks: [], formulas: [], failures: [] };
  for (const child of childrenOf(root)) {
    processNode(
      child,
      { performative: 'document', mapClosure: undefined, actIndex: undefined },
      collected,
      cpAt,
    );
  }
  return {
    status: 'document',
    blocks: collected.blocks,
    formulas: collected.formulas,
    failures: collected.failures,
  };
}

/**
 * True when the text is an XML document whose root element is `<RuleML>` in the RuleML 1.0
 * namespace `http://ruleml.org/spec`. A legacy 0.91 document, a SWRL XML document (which uses
 * RuleML only for its `imp` element), OWL/XML, RDF/XML and generic XML are not claimed.
 */
export function looksLikeRuleml(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<')) return false;
  if (!trimmed.includes('ruleml.org/spec')) return false;
  let rootEl: XmlElement;
  try {
    rootEl = parseXml(text, dtdEntities(text));
  } catch {
    return false;
  }
  const root = makeNode({}, rootEl);
  return root.local === 'RuleML' && root.uri === RULEML_NS;
}
