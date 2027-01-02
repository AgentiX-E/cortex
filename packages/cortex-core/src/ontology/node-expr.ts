/**
 * SHACL 1.2 node expressions (the `shnex:` library), evaluated without an engine.
 *
 * ## Why this is a separate module with a host, not code inside `shapes.ts`
 *
 * A node expression has two halves that fail in different ways. Reading an expression — deciding
 * that a blank node is an `IfExpression` with a `then` branch, or that a list of constants is a
 * list expression — is a function of the shapes graph alone. Evaluating it also needs the data
 * graph and, for `filterShape`, `findFirst`, `matchAll`, `nodesMatching` and `conformsToShape`,
 * the validator: those functions conform a node against a shape, which is the one thing a
 * node-expression module cannot own without importing the validator it is imported by.
 *
 * So evaluation takes a {@link NodeExprHost}: the data index, a `conforms` callback and a
 * `valuesForPath` callback. `shapes.ts` supplies those from its validation context, and a caller
 * evaluating an expression outside validation builds the same host from `readShapesGraph` and
 * `validateShapes`. There is no cycle: this module imports `paths.ts`, and `shapes.ts` imports this
 * module.
 *
 * ## Failures are values
 *
 * Section 3.3 of the specification makes a failure a third outcome beside "zero nodes" and "one or
 * more nodes": `count [ instancesOf 42 ]` must not become `count []`. Every evaluation therefore
 * returns {@link NodeExprOutcome} rather than a bare array, and a nested failure propagates
 * unchanged. A function the build does not implement produces a *blocked* outcome with the
 * function's name, so a suite reading counts it as blocked rather than as a failed case.
 */

import {
  RDF,
  RDFS,
  SH,
  XSD,
  codePointCompare,
  iri,
  literal,
  termKey,
  type Literal,
  type Term,
} from './terms.js';
import type { QuadIndex } from './quad-index.js';
import { evaluatePath, readList, readPath, type PropertyPath } from './paths.js';
import {
  applySparqlFunction,
  deterministicSparqlSource,
  isSparqlFunction,
  type SparqlSource,
} from './sparql-functions.js';

export const SHNEX = 'http://www.w3.org/ns/shacl-node-expr#';
const SPARQL_FUNCTIONS = 'http://www.w3.org/ns/sparql#';

/**
 * One parameter declaration of a custom named parameter expression function, from `sh:parameter`
 * / `sh:path` / `sh:keyParameter` / `sh:optional` on the function IRI.
 */
type NodeExprFunctionParameter = {
  readonly path: string;
  readonly key: boolean;
  readonly optional: boolean;
};

/**
 * A custom node expression function declared in a shapes graph: an IRI typed as
 * `sh:NamedParameterExpressionFunction` or `sh:ListParameterExpressionFunction` with a single
 * `sh:bodyExpression` (SHACL 1.2 node expressions §6).
 */
type NodeExprFunction =
  | {
      readonly iri: string;
      readonly kind: 'named';
      readonly body: Term;
      readonly parameters: readonly NodeExprFunctionParameter[];
    }
  | { readonly iri: string; readonly kind: 'list'; readonly body: Term };

/** The custom functions a shapes graph declares, keyed by function IRI. */
export type NodeExprFunctions = ReadonlyMap<string, NodeExprFunction>;

/** The SHACL 1.2 node-expression AST. */
export type NodeExpr =
  | { readonly kind: 'constant'; readonly term: Term }
  | { readonly kind: 'empty' }
  | { readonly kind: 'list'; readonly members: readonly Term[] }
  | { readonly kind: 'var'; readonly name: string }
  | {
      readonly kind: 'pathValues';
      readonly path: PropertyPath;
      readonly pathIri?: string;
      readonly focus?: NodeExpr;
    }
  | { readonly kind: 'exists'; readonly expr: NodeExpr }
  | {
      readonly kind: 'if';
      readonly condition: NodeExpr;
      readonly thenExpr?: NodeExpr;
      readonly elseExpr?: NodeExpr;
    }
  | { readonly kind: 'distinct'; readonly expr: NodeExpr }
  | { readonly kind: 'intersection'; readonly members: readonly NodeExpr[] }
  | { readonly kind: 'concat'; readonly members: readonly NodeExpr[] }
  | { readonly kind: 'remove'; readonly remove: NodeExpr; readonly nodes: NodeExpr }
  | { readonly kind: 'filterShape'; readonly shape: string; readonly nodes: NodeExpr }
  | { readonly kind: 'limit'; readonly limit: number; readonly nodes: NodeExpr }
  | { readonly kind: 'offset'; readonly offset: number; readonly nodes: NodeExpr }
  | {
      readonly kind: 'orderBy';
      readonly orderBy: NodeExpr;
      readonly nodes: NodeExpr;
      readonly desc: boolean;
    }
  | { readonly kind: 'flatMap'; readonly expr: NodeExpr; readonly nodes?: NodeExpr }
  | { readonly kind: 'findFirst'; readonly shape: string; readonly nodes?: NodeExpr }
  | { readonly kind: 'matchAll'; readonly shape: string; readonly nodes?: NodeExpr }
  | { readonly kind: 'count' | 'min' | 'max' | 'sum'; readonly expr: NodeExpr }
  | { readonly kind: 'instancesOf'; readonly expr: NodeExpr }
  | { readonly kind: 'nodesMatching'; readonly shape: string }
  | { readonly kind: 'arg'; readonly key: Term }
  | { readonly kind: 'sparql'; readonly name: string; readonly args: readonly NodeExpr[] }
  | {
      readonly kind: 'namedCall';
      readonly functionIri: string;
      readonly body: NodeExpr;
      readonly args: readonly { readonly path: string; readonly expr: NodeExpr }[];
    }
  | {
      readonly kind: 'listCall';
      readonly functionIri: string;
      readonly body: NodeExpr;
      readonly args: readonly NodeExpr[];
    }
  | {
      readonly kind: 'shaclFunction';
      readonly functionIri: string;
      readonly args: readonly NodeExpr[];
    }
  | { readonly kind: 'conformsToShape'; readonly node: NodeExpr; readonly shape: NodeExpr }
  | { readonly kind: 'blocked'; readonly reason: string }
  | { readonly kind: 'problem'; readonly reason: string };

/** The result of evaluating one node expression. */
export type NodeExprOutcome =
  | { readonly ok: true; readonly nodes: readonly Term[] }
  | { readonly ok: false; readonly failure: string }
  | { readonly ok: false; readonly blocked: string };

/** What a node expression may ask of the validator. */
export type NodeExprHost = {
  /** The focus graph (the data graph). */
  readonly index: QuadIndex;
  /** Conform `node` to the shape named by {@link shapeId} (`termKey` of the shape node). */
  conforms(
    shapeId: string,
    node: Term,
  ):
    | { readonly ok: true; readonly value: boolean }
    | { readonly ok: false; readonly failure: string };
  /**
   * The `sh:values` output nodes of every property shape whose `sh:path` is `pathIri` and that
   * has `focus` among its target nodes; the second arm of a path values expression.
   */
  valuesForPath(
    pathIri: string,
    focus: Term,
  ):
    | { readonly ok: true; readonly nodes: readonly Term[] }
    | { readonly ok: false; readonly failure: string };
  /**
   * The non-deterministic inputs of the SPARQL functions (`now`, `rand`, `uuid`, `bnode`).
   * Omitted, one deterministic source is made for the evaluation, so the same graphs answer the
   * same report on every run; a host that wants the wall clock or real entropy passes its own.
   */
  readonly source?: SparqlSource;
  /**
   * Call one SHACL function (`sh:SPARQLFunction` or `sh:JSFunction`) declared in the shapes graph
   * for a function expression (SHACL-AF §6.4). `args` is positional with one entry per argument
   * expression; an `undefined` entry is an argument expression that produced no node, which is an
   * absent optional parameter or, for a mandatory one, the §5.2 "no result node" answer. The
   * returned outcome carries the nodes the function answered (`[]` for "no result") or the
   * failure. Omitted, a function expression fails by name instead of silently passing.
   */
  callFunction?(functionIri: string, args: readonly (Term | undefined)[]): NodeExprOutcome;
};

function ok(nodes: readonly Term[]): NodeExprOutcome {
  return { ok: true, nodes };
}

function failed(failure: string): NodeExprOutcome {
  return { ok: false, failure };
}

function isBoolean(term: Term, value: 'true' | 'false'): boolean {
  return term.kind === 'literal' && term.datatype === `${XSD}boolean` && term.value === value;
}

const TRUE = literal('true', `${XSD}boolean`);
const FALSE = literal('false', `${XSD}boolean`);

const INTEGER_LOCALS = new Set([
  'integer',
  'int',
  'long',
  'short',
  'byte',
  'nonNegativeInteger',
  'positiveInteger',
  'nonPositiveInteger',
  'negativeInteger',
  'unsignedLong',
  'unsignedInt',
  'unsignedShort',
  'unsignedByte',
]);

const NUMERIC_LOCALS = new Set([...INTEGER_LOCALS, 'decimal', 'float', 'double']);

function localOf(datatype: string, namespace: string): string | undefined {
  return datatype.startsWith(namespace) ? datatype.slice(namespace.length) : undefined;
}

function numericValue(term: Literal): number | null {
  const local = localOf(term.datatype, XSD);
  if (local === undefined || !NUMERIC_LOCALS.has(local)) return null;
  const value = Number(term.value);
  return Number.isFinite(value) ? value : null;
}

function booleanValue(term: Literal): boolean | null {
  if (term.datatype !== `${XSD}boolean`) return null;
  if (term.value === 'true') return true;
  if (term.value === 'false') return false;
  return null;
}

function dateValue(term: Literal): number | null {
  const local = localOf(term.datatype, XSD);
  if (local !== 'date' && local !== 'dateTime') return null;
  const parsed = Date.parse(term.value);
  return Number.isNaN(parsed) ? null : parsed;
}

function isDecimalLike(term: Literal): boolean {
  return localOf(term.datatype, XSD) === 'decimal';
}

function isIntegerLike(term: Literal): boolean {
  const local = localOf(term.datatype, XSD);
  return local !== undefined && INTEGER_LOCALS.has(local);
}

/**
 * The SPARQL ORDER BY ordering, total so that a sort has one answer: unbound, blank nodes, IRIs,
 * then literals — numerics by value, dates by timeline, booleans `false < true`, strings by code
 * point, and any remaining pair by term key.
 */
export function compareNodeValues(left: Term | undefined, right: Term | undefined): number {
  if (left === undefined || right === undefined) {
    if (left === undefined && right === undefined) return 0;
    return left === undefined ? -1 : 1;
  }
  const rank = (term: Term): number => (term.kind === 'blank' ? 0 : term.kind === 'iri' ? 1 : 2);
  if (rank(left) !== rank(right)) return rank(left) - rank(right);
  if (left.kind !== 'literal' || right.kind !== 'literal') {
    return codePointCompare(termKey(left), termKey(right));
  }
  const leftNumber = numericValue(left);
  const rightNumber = numericValue(right);
  if (leftNumber !== null && rightNumber !== null) {
    return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
  }
  if (leftNumber !== null) return -1;
  if (rightNumber !== null) return 1;
  const leftDate = dateValue(left);
  const rightDate = dateValue(right);
  if (leftDate !== null && rightDate !== null) {
    return leftDate < rightDate ? -1 : leftDate > rightDate ? 1 : 0;
  }
  const leftBool = booleanValue(left);
  const rightBool = booleanValue(right);
  if (leftBool !== null && rightBool !== null) {
    return leftBool === rightBool ? 0 : leftBool ? 1 : -1;
  }
  if (left.datatype === right.datatype) {
    const byText = codePointCompare(left.value, right.value);
    if (byText !== 0) return byText;
    return codePointCompare(left.language ?? '', right.language ?? '');
  }
  return codePointCompare(termKey(left), termKey(right));
}

/** Scale a decimal lexical form to an integer with `scale` fractional digits. */
function scaledDecimal(text: string, scale: number): bigint | null {
  const match = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(text);
  if (match === null) return null;
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2] ?? '0';
  const fraction = (match[3] ?? '').padEnd(scale, '0');
  return sign * BigInt(`${whole}${fraction}`);
}

function decimalScale(text: string): number {
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

function sumNumbers(nodes: readonly Term[]): NodeExprOutcome {
  if (nodes.length === 0) return ok([literal('0', `${XSD}integer`)]);
  const terms: Literal[] = [];
  for (const node of nodes) {
    if (node.kind !== 'literal') return failed('a sum expression needs numeric nodes');
    terms.push(node);
  }
  if (terms.every((term) => isIntegerLike(term))) {
    let total = 0n;
    for (const term of terms) {
      const parsed = scaledDecimal(term.value, 0);
      if (parsed === null) return failed('a sum expression needs numeric nodes');
      total += parsed;
    }
    return ok([literal(total.toString(), `${XSD}integer`)]);
  }
  if (terms.some((term) => isDecimalLike(term))) {
    let scale = 0;
    for (const term of terms) {
      if (isDecimalLike(term)) {
        scale = Math.max(scale, decimalScale(term.value));
      }
    }
    let total = 0n;
    for (const term of terms) {
      const parsed = scaledDecimal(term.value, scale);
      if (parsed === null) return failed('a sum expression needs numeric nodes');
      total += parsed;
    }
    const negative = total < 0n;
    const digits = (negative ? -total : total).toString().padStart(scale + 1, '0');
    const whole = digits.slice(0, digits.length - scale);
    const fraction = scale === 0 ? '' : `.${digits.slice(digits.length - scale)}`;
    return ok([literal(`${negative ? '-' : ''}${whole}${fraction}`, `${XSD}decimal`)]);
  }
  let total = 0;
  let datatype = '';
  for (const term of terms) {
    const value = numericValue(term);
    if (value === null) return failed('a sum expression needs numeric nodes');
    total += value;
    datatype = term.datatype;
  }
  return ok([literal(String(total), datatype)]);
}

type ShapeRefRead = { readonly shape?: string; readonly problem?: string };

function readShapeReference(index: QuadIndex, term: Term, property: string): ShapeRefRead {
  if (term.kind === 'literal') return { problem: `${property} is not a shape` };
  void index;
  return { shape: termKey(term) };
}

function stringLiteral(term: Term | undefined): string | undefined {
  if (term === undefined || term.kind !== 'literal' || term.datatype !== `${XSD}string`) {
    return undefined;
  }
  return term.value;
}

function nonNegativeInteger(term: Term | undefined): number | undefined {
  if (term === undefined || term.kind !== 'literal') return undefined;
  if (term.datatype !== `${XSD}integer`) return undefined;
  if (!/^[0-9]+$/.test(term.value)) return undefined;
  const value = Number(term.value);
  return Number.isSafeInteger(value) ? value : undefined;
}

function problem(reason: string): NodeExpr {
  return { kind: 'problem', reason };
}

function blockedNodeExpression(reason: string): NodeExpr {
  return { kind: 'blocked', reason };
}

/**
 * Reads the custom node expression functions declared in a shapes graph (SHACL 1.2 node
 * expressions §6): every IRI that is a `sh:NamedParameterExpressionFunction` or
 * `sh:ListParameterExpressionFunction` and states a single `sh:bodyExpression`.
 *
 * The vocabulary declarations of the built-in functions carry the classes but no body, so they do
 * not enter the table; a shapes graph that imports the vocabulary stays well-formed.
 */
export function readNodeExprFunctions(index: QuadIndex): NodeExprFunctions {
  const functions = new Map<string, NodeExprFunction>();
  const declarations = new Map<string, { readonly subject: Term; readonly bodies: Term[] }>();
  for (const quadruple of index.match({ p: iri(`${SH}bodyExpression`) })) {
    if (quadruple.s.kind !== 'iri') continue;
    const existing = declarations.get(quadruple.s.value);
    if (existing === undefined) {
      declarations.set(quadruple.s.value, { subject: quadruple.s, bodies: [quadruple.o] });
    } else {
      existing.bodies.push(quadruple.o);
    }
  }
  for (const [name, declaration] of declarations) {
    if (declaration.bodies.length !== 1) continue;
    const types = new Set<string>();
    for (const type of index.objectsOf(declaration.subject, iri(`${RDF}type`))) {
      if (type.kind === 'iri') types.add(type.value);
    }
    for (const type of index.objectsOf(declaration.subject, iri(`${RDFS}subClassOf`))) {
      if (type.kind === 'iri') types.add(type.value);
    }
    const body = declaration.bodies[0] as Term;
    if (
      types.has(`${SH}NamedParameterExpressionFunction`) ||
      types.has(`${SH}NamedParameterExpression`)
    ) {
      const parameters: NodeExprFunctionParameter[] = [];
      for (const parameter of index.objectsOf(declaration.subject, iri(`${SH}parameter`))) {
        if (parameter.kind === 'literal' || parameter.kind === 'triple') continue;
        const paths = index.objectsOf(parameter, iri(`${SH}path`));
        const path = paths[0];
        if (paths.length !== 1 || path === undefined || path.kind !== 'iri') continue;
        const flag = (property: string): boolean =>
          index
            .objectsOf(parameter, iri(`${SH}${property}`))
            .some((value) => isBoolean(value, 'true'));
        parameters.push({
          path: path.value,
          key: flag('keyParameter'),
          optional: flag('optional'),
        });
      }
      functions.set(name, { iri: name, kind: 'named', body, parameters });
    } else if (
      types.has(`${SH}ListParameterExpressionFunction`) ||
      types.has(`${SH}ListParameterExpression`)
    ) {
      functions.set(name, { iri: name, kind: 'list', body });
    }
  }
  return functions;
}

type ReadContext = {
  readonly index: QuadIndex;
  readonly functions: NodeExprFunctions;
  readonly shaclFunctions: ReadonlySet<string>;
  readonly bodies: Map<string, NodeExpr>;
  readonly reading: Set<string>;
  /**
   * The blank nodes on the path the reader is currently descending through. A nested expression
   * that names one of them again is a cycle, which SHACL-AF §6 forbids outright ("a node
   * expression cannot recursively contain itself"): answering it with a problem keeps a malformed
   * shapes graph from exhausting the call stack. A sibling that reuses the same subexpression is
   * not a cycle, because the node leaves the set when its own read returns.
   */
  readonly visiting: Set<string>;
};

/**
 * Reads a node expression from `index`.
 *
 * Per section 4, a blank node is only well-formed when it is the subject of the properties its
 * function defines and nothing else; an extra predicate is reported as a problem rather than
 * ignored, because the specification's syntax rules make it ill-formed. `functions` supplies the
 * custom functions declared in the shapes graph (§6), without which a call to one is blocked by
 * name rather than misread as a malformed expression. `shaclFunctions` names the declared SHACL
 * functions (`sh:SPARQLFunction` and `sh:JSFunction` IRIs), which turn a single-triple blank node
 * into a function expression (SHACL-AF §6.4) instead of leaving it blocked as an unknown function.
 */
export function readNodeExpression(
  index: QuadIndex,
  term: Term,
  functions: NodeExprFunctions = new Map(),
  shaclFunctions: ReadonlySet<string> = new Set(),
): NodeExpr {
  return readExpression(
    {
      index,
      functions,
      shaclFunctions,
      bodies: new Map(),
      reading: new Set(),
      visiting: new Set(),
    },
    term,
  );
}

function readExpression(context: ReadContext, term: Term): NodeExpr {
  if (term.kind === 'iri') {
    // SHACL-AF §6.2 keeps one IRI out of the constant terms: `sh:this` is the focus node
    // expression (§6.1), which reads to the same node as the SHACL 1.2 `shnex:var "focusNode"`.
    return term.value === `${SH}this`
      ? { kind: 'var', name: 'focusNode' }
      : { kind: 'constant', term };
  }
  if (term.kind === 'literal' || term.kind === 'triple') return { kind: 'constant', term };
  const key = termKey(term);
  if (context.visiting.has(key)) return problem(`the node expression ${key} is recursive`);
  context.visiting.add(key);
  try {
    return readBlankExpression(context, term);
  } finally {
    context.visiting.delete(key);
  }
}

function readBlankExpression(context: ReadContext, term: Term): NodeExpr {
  const { index } = context;
  const quads = index.match({ s: term });
  if (quads.length === 0) return { kind: 'empty' };
  const properties = new Map<string, Term[]>();
  for (const quadruple of quads) {
    if (quadruple.p.kind !== 'iri') {
      return problem('a node expression uses a predicate that is not an IRI');
    }
    const bucket = properties.get(quadruple.p.value);
    if (bucket === undefined) properties.set(quadruple.p.value, [quadruple.o]);
    else bucket.push(quadruple.o);
  }
  if (properties.has(`${RDF}first`) || properties.has(`${RDF}rest`)) {
    const members = readList(index, term);
    if (members === null) return problem('the list expression is not a well-formed SHACL list');
    for (const member of members) {
      if (member.kind !== 'iri' && member.kind !== 'literal' && member.kind !== 'triple') {
        return problem('a list expression member is not a constant node expression');
      }
    }
    return { kind: 'list', members };
  }

  const one = (name: string): Term | undefined => {
    const values = properties.get(name);
    if (values === undefined) return undefined;
    return values.length === 1 ? values[0] : undefined;
  };
  const copied = (name: string): boolean => {
    const values = properties.get(name);
    return values !== undefined && values.length > 1;
  };
  const allow = (names: readonly string[]): string | undefined => {
    for (const name of properties.keys()) {
      if (!names.includes(name)) return name;
    }
    for (const name of names) {
      if (copied(name)) return `${name} (repeated)`;
    }
    return undefined;
  };
  const fail = (reason: string): NodeExpr => problem(reason);
  const child = (name: string): NodeExpr | undefined => {
    const value = one(name);
    return value === undefined ? undefined : readExpression(context, value);
  };
  const children = (name: string): NodeExpr[] | string => {
    // `allow` has already refused a repeated property, so the single value is present here.
    const value = (properties.get(name) as Term[])[0] as Term;
    const members = readList(index, value);
    if (members === null) return `${name} is not a well-formed SHACL list`;
    return members.map((member) => readExpression(context, member));
  };

  if (properties.has(`${SHNEX}var`)) {
    const extra = allow([`${SHNEX}var`]);
    if (extra !== undefined) return fail(`a var expression states ${extra}`);
    const name = stringLiteral(one(`${SHNEX}var`));
    if (name === undefined || name.length === 0) return fail('shnex:var is not a non-empty string');
    return { kind: 'var', name };
  }
  if (properties.has(`${SHNEX}pathValues`)) {
    const extra = allow([`${SHNEX}pathValues`, `${SHNEX}focusNode`]);
    if (extra !== undefined) return fail(`a path values expression states ${extra}`);
    const pathTerm = one(`${SHNEX}pathValues`) as Term;
    const read = readPath(index, pathTerm);
    if ('issue' in read) return fail('shnex:pathValues is not a well-formed SHACL property path');
    const focusTerm = one(`${SHNEX}focusNode`);
    const focus = focusTerm === undefined ? undefined : readExpression(context, focusTerm);
    return {
      kind: 'pathValues',
      path: read.path,
      ...(pathTerm.kind === 'iri' ? { pathIri: pathTerm.value } : {}),
      ...(focus === undefined ? {} : { focus }),
    };
  }
  if (properties.has(`${SHNEX}exists`)) {
    const extra = allow([`${SHNEX}exists`]);
    if (extra !== undefined) return fail(`an exists expression states ${extra}`);
    return { kind: 'exists', expr: child(`${SHNEX}exists`) as NodeExpr };
  }
  if (properties.has(`${SHNEX}if`)) {
    const extra = allow([`${SHNEX}if`, `${SHNEX}then`, `${SHNEX}else`]);
    if (extra !== undefined) return fail(`an if expression states ${extra}`);
    const condition = child(`${SHNEX}if`) as NodeExpr;
    const thenExpr = child(`${SHNEX}then`);
    const elseExpr = child(`${SHNEX}else`);
    if (thenExpr === undefined && elseExpr === undefined) {
      return fail('an if expression needs shnex:then or shnex:else');
    }
    return {
      kind: 'if',
      condition,
      ...(thenExpr === undefined ? {} : { thenExpr }),
      ...(elseExpr === undefined ? {} : { elseExpr }),
    };
  }
  if (properties.has(`${SHNEX}distinct`)) {
    const extra = allow([`${SHNEX}distinct`]);
    if (extra !== undefined) return fail(`a distinct expression states ${extra}`);
    return { kind: 'distinct', expr: child(`${SHNEX}distinct`) as NodeExpr };
  }
  for (const local of ['intersection', 'concat'] as const) {
    if (!properties.has(`${SHNEX}${local}`)) continue;
    const extra = allow([`${SHNEX}${local}`]);
    if (extra !== undefined) return fail(`a ${local} expression states ${extra}`);
    const members = children(`${SHNEX}${local}`);
    if (typeof members === 'string') return fail(members);
    return { kind: local, members };
  }
  if (properties.has(`${SHNEX}remove`)) {
    const extra = allow([`${SHNEX}remove`, `${SHNEX}nodes`]);
    if (extra !== undefined) return fail(`a remove expression states ${extra}`);
    const remove = child(`${SHNEX}remove`);
    const nodes = child(`${SHNEX}nodes`);
    if (remove === undefined || nodes === undefined) {
      return fail('a remove expression needs one shnex:remove and one shnex:nodes');
    }
    return { kind: 'remove', remove, nodes };
  }
  if (properties.has(`${SHNEX}filterShape`)) {
    const extra = allow([`${SHNEX}filterShape`, `${SHNEX}nodes`]);
    if (extra !== undefined) return fail(`a filter shape expression states ${extra}`);
    const shapeTerm = one(`${SHNEX}filterShape`) as Term;
    const nodes = child(`${SHNEX}nodes`);
    if (nodes === undefined) return fail('a filter shape expression needs shnex:nodes');
    const shape = readShapeReference(index, shapeTerm, 'shnex:filterShape');
    if (shape.problem !== undefined) return fail(shape.problem);
    return { kind: 'filterShape', shape: shape.shape as string, nodes };
  }
  if (properties.has(`${SHNEX}limit`) || properties.has(`${SHNEX}offset`)) {
    const local = properties.has(`${SHNEX}limit`) ? 'limit' : 'offset';
    const extra = allow([`${SHNEX}${local}`, `${SHNEX}nodes`]);
    if (extra !== undefined) return fail(`a ${local} expression states ${extra}`);
    const limit = nonNegativeInteger(one(`${SHNEX}${local}`));
    const nodes = child(`${SHNEX}nodes`);
    if (limit === undefined || nodes === undefined) {
      return fail(`a ${local} expression needs a non-negative integer and shnex:nodes`);
    }
    return local === 'limit'
      ? { kind: 'limit', limit, nodes }
      : { kind: 'offset', offset: limit, nodes };
  }
  if (properties.has(`${SHNEX}orderBy`)) {
    const extra = allow([`${SHNEX}orderBy`, `${SHNEX}nodes`, `${SHNEX}desc`]);
    if (extra !== undefined) return fail(`an order by expression states ${extra}`);
    const orderOf = child(`${SHNEX}orderBy`);
    const nodes = child(`${SHNEX}nodes`);
    const descTerm = one(`${SHNEX}desc`);
    if (orderOf === undefined || nodes === undefined) {
      return fail('an order by expression needs shnex:orderBy and shnex:nodes');
    }
    let desc = false;
    if (descTerm !== undefined) {
      const value = descTerm.kind === 'literal' ? booleanValue(descTerm) : null;
      if (value === null) return fail('shnex:desc is not a boolean');
      desc = value;
    }
    return { kind: 'orderBy', orderBy: orderOf, nodes, desc };
  }
  for (const local of ['flatMap', 'findFirst', 'matchAll'] as const) {
    if (!properties.has(`${SHNEX}${local}`)) continue;
    const extra = allow([`${SHNEX}${local}`, `${SHNEX}nodes`]);
    if (extra !== undefined) return fail(`a ${local} expression states ${extra}`);
    const nodes = child(`${SHNEX}nodes`);
    const argument = one(`${SHNEX}${local}`) as Term;
    if (local === 'flatMap') {
      const expr = readExpression(context, argument);
      return { kind: 'flatMap', expr, ...(nodes === undefined ? {} : { nodes }) };
    }
    const shape = readShapeReference(index, argument, `shnex:${local}`);
    if (shape.problem !== undefined) return fail(shape.problem);
    return {
      kind: local,
      shape: shape.shape as string,
      ...(nodes === undefined ? {} : { nodes }),
    };
  }
  for (const local of ['count', 'min', 'max', 'sum'] as const) {
    if (!properties.has(`${SHNEX}${local}`)) continue;
    const extra = allow([`${SHNEX}${local}`]);
    if (extra !== undefined) return fail(`a ${local} expression states ${extra}`);
    return { kind: local, expr: child(`${SHNEX}${local}`) as NodeExpr };
  }
  if (properties.has(`${SHNEX}instancesOf`)) {
    const extra = allow([`${SHNEX}instancesOf`]);
    if (extra !== undefined) return fail(`an instances of expression states ${extra}`);
    return { kind: 'instancesOf', expr: child(`${SHNEX}instancesOf`) as NodeExpr };
  }
  if (properties.has(`${SHNEX}nodesMatching`)) {
    const extra = allow([`${SHNEX}nodesMatching`]);
    if (extra !== undefined) return fail(`a nodes matching expression states ${extra}`);
    const shapeTerm = one(`${SHNEX}nodesMatching`) as Term;
    const shape = readShapeReference(index, shapeTerm, 'shnex:nodesMatching');
    if (shape.problem !== undefined) return fail(shape.problem);
    return { kind: 'nodesMatching', shape: shape.shape as string };
  }
  if (properties.has(`${SHNEX}arg`)) {
    const extra = allow([`${SHNEX}arg`]);
    if (extra !== undefined) return fail(`an arg expression states ${extra}`);
    return { kind: 'arg', key: one(`${SHNEX}arg`) as Term };
  }
  if (properties.has(`${SHNEX}conformsToShape`)) {
    const extra = allow([`${SHNEX}conformsToShape`]);
    if (extra !== undefined) return fail(`a conforms to shape expression states ${extra}`);
    const value = one(`${SHNEX}conformsToShape`) as Term;
    const members = readList(index, value);
    if (members === null || members.length !== 2) {
      return fail('shnex:conformsToShape needs a list of two node expressions');
    }
    return {
      kind: 'conformsToShape',
      node: readExpression(context, members[0] as Term),
      shape: readExpression(context, members[1] as Term),
    };
  }

  // SHACL-AF 1.0 §6.3–§6.7: the same expression types written in the `sh:` namespace, which is
  // the spelling SHACL-AF 1.0 (and pySHACL) uses beside the SHACL 1.2 `shnex:` library above. A
  // blank node reaches these rules only when no 1.2 keyword claimed it; the legacy syntax is then
  // read as strictly as the 1.2 one, so an unexpected predicate is a problem rather than a silent
  // first match. Nothing new enters the AST: each form reads to the expression that already means
  // it.
  if (properties.has(`${SH}filterShape`)) {
    const extra = allow([`${SH}filterShape`, `${SH}nodes`]);
    if (extra !== undefined) return fail(`a filter shape expression states ${extra}`);
    const shapeTerm = one(`${SH}filterShape`);
    const nodesTerm = one(`${SH}nodes`);
    if (shapeTerm === undefined || nodesTerm === undefined) {
      return fail('a filter shape expression needs sh:filterShape and sh:nodes');
    }
    const shape = readShapeReference(index, shapeTerm, 'sh:filterShape');
    if (shape.problem !== undefined) return fail(shape.problem);
    return {
      kind: 'filterShape',
      shape: shape.shape as string,
      nodes: readExpression(context, nodesTerm),
    };
  }
  if (properties.has(`${SH}path`)) {
    const extra = allow([`${SH}path`, `${SH}nodes`]);
    if (extra !== undefined) return fail(`a path expression states ${extra}`);
    const pathTerm = one(`${SH}path`) as Term;
    const read = readPath(index, pathTerm);
    if ('issue' in read) return fail('sh:path is not a well-formed SHACL property path');
    const nodesTerm = one(`${SH}nodes`);
    const path: NodeExpr = {
      kind: 'pathValues',
      path: read.path,
      ...(pathTerm.kind === 'iri' ? { pathIri: pathTerm.value } : {}),
    };
    if (nodesTerm === undefined) return path;
    // §6.5 reads the values of the path from every node the `sh:nodes` expression produces. The
    // 1.2 `shnex:focusNode` parameter takes a single node, so the union over start nodes is
    // written as a flat map over those nodes, de-duplicated because the result is a set.
    return {
      kind: 'distinct',
      expr: { kind: 'flatMap', expr: path, nodes: readExpression(context, nodesTerm) },
    };
  }
  for (const local of ['intersection', 'union'] as const) {
    if (!properties.has(`${SH}${local}`)) continue;
    const article = local === 'intersection' ? 'an' : 'a';
    const extra = allow([`${SH}${local}`]);
    if (extra !== undefined) return fail(`${article} ${local} expression states ${extra}`);
    const members = readList(index, one(`${SH}${local}`) as Term);
    if (members === null) return fail(`sh:${local} is not a well-formed SHACL list`);
    if (members.length < 2)
      return fail(`${article} ${local} expression needs at least two members`);
    const read = members.map((member) => readExpression(context, member));
    if (local === 'intersection') return { kind: 'intersection', members: read };
    // §6.7 produces the set of nodes in any member's result set; the 1.2 `shnex:concat` keeps
    // order and repeats, so the legacy union is that concatenation followed by `distinct`.
    return { kind: 'distinct', expr: { kind: 'concat', members: read } };
  }

  // No built-in function matched. The remaining forms are the SPARQL functions (§5), the custom
  // list parameter functions and the custom named parameter functions (§6).
  const argumentList = (value: Term): readonly NodeExpr[] | string => {
    if (value.kind === 'iri' && value.value === `${RDF}nil`) return [];
    const isList =
      index.objectsOf(value, iri(`${RDF}first`)).length > 0 ||
      index.objectsOf(value, iri(`${RDF}rest`)).length > 0;
    if (!isList) return [readExpression(context, value)];
    const members = readList(index, value);
    if (members === null) return 'the argument list is not a well-formed SHACL list';
    return members.map((member) => readExpression(context, member));
  };
  const bodyOf = (fn: NodeExprFunction): NodeExpr => {
    const cached = context.bodies.get(fn.iri);
    if (cached !== undefined) return cached;
    if (context.reading.has(fn.iri)) {
      return problem(`the node expression function ${fn.iri} is recursive`);
    }
    context.reading.add(fn.iri);
    try {
      const body = readExpression(context, fn.body);
      context.bodies.set(fn.iri, body);
      return body;
    } finally {
      context.reading.delete(fn.iri);
    }
  };

  if (properties.size === 1) {
    const [name, values] = [...properties.entries()][0] as [string, Term[]];
    if (values.length !== 1) return fail(`${name} is stated more than once`);
    if (name.startsWith(SPARQL_FUNCTIONS)) {
      const local = name.slice(SPARQL_FUNCTIONS.length);
      if (!isSparqlFunction(local)) {
        return blockedNodeExpression(`the SPARQL function expression ${name} is not implemented`);
      }
      const args = argumentList(values[0] as Term);
      if (typeof args === 'string') return fail(args);
      return { kind: 'sparql', name: local, args };
    }
    if (name.startsWith(SHNEX)) return fail(`unknown node expression function ${name}`);
    const listFunction = context.functions.get(name);
    if (listFunction !== undefined && listFunction.kind === 'list') {
      const args = argumentList(values[0] as Term);
      if (typeof args === 'string') return fail(args);
      return { kind: 'listCall', functionIri: listFunction.iri, body: bodyOf(listFunction), args };
    }
    if (context.shaclFunctions.has(name)) {
      // SHACL-AF §6.4: the object is a well-formed SHACL list whose members are well-formed node
      // expressions. The single-argument shorthand of SHACL 1.2 §3.2.2 is not accepted here:
      // the §6.4 syntax rule names a list-valued triple, so `[ ex:f 4 ]` is reported as ill-formed
      // rather than read as a call with one argument.
      const members = readList(index, values[0] as Term);
      if (members === null) {
        return fail(`the arguments of the function call ${name} are not a well-formed SHACL list`);
      }
      return {
        kind: 'shaclFunction',
        functionIri: name,
        args: members.map((member) => readExpression(context, member)),
      };
    }
  }

  for (const fn of context.functions.values()) {
    if (fn.kind !== 'named') continue;
    const parameters = new Map(fn.parameters.map((parameter) => [parameter.path, parameter]));
    let keyPresent = false;
    let matches = true;
    for (const name of properties.keys()) {
      const parameter = parameters.get(name);
      if (parameter === undefined) {
        matches = false;
        break;
      }
      if (parameter.key) keyPresent = true;
    }
    if (!matches || !keyPresent) continue;
    for (const [name, values] of properties) {
      if (values.length !== 1) return fail(`${name} is stated more than once`);
    }
    const args = [...properties.entries()].map(([path, values]) => ({
      path,
      expr: readExpression(context, values[0] as Term),
    }));
    return { kind: 'namedCall', functionIri: fn.iri, body: bodyOf(fn), args };
  }

  if (properties.size === 1) {
    const [name] = [...properties.entries()][0] as [string, Term[]];
    return blockedNodeExpression(`the node expression function ${name} is not implemented`);
  }
  const outside = [...properties.keys()].find((name) => !name.startsWith(SHNEX));
  if (outside !== undefined) {
    return blockedNodeExpression(`the node expression function ${outside} is not implemented`);
  }
  return fail('the blank node is not a well-formed node expression');
}

type ArgScope =
  | {
      readonly kind: 'named';
      readonly entries: readonly { readonly path: string; readonly expr: NodeExpr }[];
    }
  | { readonly kind: 'list'; readonly values: ReadonlyMap<number, Term> };

/** Evaluate one parsed node expression. */
export function evaluateNodeExpression(
  expression: NodeExpr,
  focus: Term | undefined,
  scope: Readonly<Record<string, Term>>,
  host: NodeExprHost,
): NodeExprOutcome {
  const source = host.source ?? deterministicSparqlSource();
  const parseArgument = (
    outcome: NodeExprOutcome,
  ):
    | { readonly kind: 'value'; readonly term: Term }
    | { readonly kind: 'unbound' }
    | { readonly kind: 'error'; readonly reason: string }
    | { readonly kind: 'blocked'; readonly reason: string } => {
    if (!outcome.ok) {
      return 'blocked' in outcome
        ? { kind: 'blocked', reason: outcome.blocked }
        : { kind: 'error', reason: outcome.failure };
    }
    if (outcome.nodes.length === 0) return { kind: 'unbound' };
    if (outcome.nodes.length > 1) {
      return { kind: 'error', reason: 'a SPARQL function argument produced more than one node' };
    }
    return { kind: 'value', term: outcome.nodes[0] as Term };
  };
  const go = (
    expr: NodeExpr,
    at: Term | undefined,
    vars: Readonly<Record<string, Term>>,
    args?: ArgScope,
  ): NodeExprOutcome => {
    const evaluateSparql = (
      call: { readonly name: string; readonly args: readonly NodeExpr[] },
      evaluate: (index: number) => NodeExprOutcome,
    ): NodeExprOutcome => {
      const argument = (index: number) => parseArgument(evaluate(index));
      if (call.name === 'coalesce') {
        for (let index = 0; index < call.args.length; index += 1) {
          const current = argument(index);
          if (current.kind === 'blocked') return { ok: false, blocked: current.reason };
          if (current.kind === 'value') return ok([current.term]);
        }
        return failed('sparql:coalesce has no bound argument');
      }
      if (call.name === 'if') {
        if (call.args.length !== 3) return failed('sparql:if expects three arguments');
        const condition = argument(0);
        if (condition.kind === 'blocked') return { ok: false, blocked: condition.reason };
        if (condition.kind === 'error') {
          return failed(`the sparql:if condition failed: ${condition.reason}`);
        }
        if (condition.kind === 'unbound') return failed('the sparql:if condition is unbound');
        const truth =
          condition.term.kind === 'literal' &&
          condition.term.datatype === `${XSD}boolean` &&
          (condition.term.value === 'true' || condition.term.value === 'false')
            ? condition.term.value
            : undefined;
        if (truth === undefined) return failed('the sparql:if condition is not a boolean');
        const branch = argument(truth === 'true' ? 1 : 2);
        if (branch.kind === 'blocked') return { ok: false, blocked: branch.reason };
        if (branch.kind === 'error') {
          return failed(`the selected sparql:if branch failed: ${branch.reason}`);
        }
        if (branch.kind === 'unbound') {
          return failed('the selected sparql:if branch is unbound');
        }
        return ok([branch.term]);
      }
      if (call.name === 'bound') {
        if (call.args.length !== 1) return failed('sparql:bound expects one argument');
        const current = argument(0);
        if (current.kind === 'blocked') return { ok: false, blocked: current.reason };
        if (current.kind === 'error') return failed(current.reason);
        return ok([current.kind === 'value' ? TRUE : FALSE]);
      }
      if (call.name === 'logical-and' || call.name === 'logical-or') {
        if (call.args.length !== 2) return failed(`sparql:${call.name} expects two arguments`);
        const left = argument(0);
        const right = argument(1);
        if (left.kind === 'blocked') return { ok: false, blocked: left.reason };
        if (right.kind === 'blocked') return { ok: false, blocked: right.reason };
        const truthOf = (current: typeof left): boolean | undefined => {
          if (current.kind !== 'value' || current.term.kind !== 'literal') return undefined;
          if (current.term.datatype !== `${XSD}boolean`) return undefined;
          if (current.term.value === 'true') return true;
          if (current.term.value === 'false') return false;
          return undefined;
        };
        const leftTruth = truthOf(left);
        const rightTruth = truthOf(right);
        const decisive = call.name === 'logical-and' ? false : true;
        if (leftTruth === decisive || rightTruth === decisive) return ok([decisive ? TRUE : FALSE]);
        if (left.kind === 'error' || right.kind === 'error') {
          return failed(`sparql:${call.name} has an erroring argument`);
        }
        if (leftTruth === undefined || rightTruth === undefined) {
          return failed(`sparql:${call.name} has an unbound or non-boolean argument`);
        }
        return ok([leftTruth && rightTruth ? TRUE : FALSE]);
      }
      const values: Term[] = [];
      let blockedReason: string | undefined;
      let errorReason: string | undefined;
      let unbound = false;
      for (let index = 0; index < call.args.length; index += 1) {
        const current = argument(index);
        if (current.kind === 'blocked') blockedReason ??= current.reason;
        else if (current.kind === 'error') errorReason ??= current.reason;
        else if (current.kind === 'unbound') unbound = true;
        else values.push(current.term);
      }
      if (errorReason !== undefined) return failed(errorReason);
      if (blockedReason !== undefined) return { ok: false, blocked: blockedReason };
      if (unbound) return ok([]);
      const result = applySparqlFunction(call.name, values, source);
      return result.ok ? ok([result.term]) : failed(result.reason);
    };

    switch (expr.kind) {
      case 'constant':
        return ok([expr.term]);
      case 'empty':
        return ok([]);
      case 'list':
        return ok(expr.members);
      case 'blocked':
        return { ok: false, blocked: expr.reason };
      case 'problem':
        return failed(expr.reason);
      case 'var': {
        if (expr.name === 'focusNode') {
          return at === undefined
            ? failed('a var expression for focusNode has no focus node')
            : ok([at]);
        }
        return Object.prototype.hasOwnProperty.call(vars, expr.name)
          ? ok([vars[expr.name] as Term])
          : ok([]);
      }
      case 'arg': {
        if (args === undefined) return failed('an arg expression has no custom function scope');
        const key = expr.key;
        if (
          key.kind === 'literal' &&
          key.datatype === `${XSD}integer` &&
          /^-?[0-9]+$/.test(key.value)
        ) {
          if (args.kind !== 'list') return ok([]);
          const position = Number(key.value);
          const value = Number.isSafeInteger(position) ? args.values.get(position) : undefined;
          return ok(value === undefined ? [] : [value]);
        }
        if (key.kind === 'iri' && args.kind === 'named') {
          const entry = args.entries.find((candidate) => candidate.path === key.value);
          if (entry === undefined) return ok([]);
          return go(entry.expr, at, {}, undefined);
        }
        return ok([]);
      }
      case 'sparql':
        return evaluateSparql(expr, (index) => go(expr.args[index] as NodeExpr, at, vars, args));
      case 'namedCall':
        return go(expr.body, at, {}, { kind: 'named', entries: expr.args });
      case 'listCall': {
        const values = new Map<number, Term>();
        let empty = false;
        let failure: NodeExprOutcome | undefined;
        let blocked: NodeExprOutcome | undefined;
        for (let index = 0; index < expr.args.length; index += 1) {
          const argument = go(expr.args[index] as NodeExpr, at, vars, args);
          if (!argument.ok) {
            if ('blocked' in argument) blocked ??= argument;
            else failure ??= argument;
            continue;
          }
          if (argument.nodes.length > 1) {
            failure ??= failed('a list parameter function argument produced more than one node');
            continue;
          }
          if (argument.nodes.length === 0) {
            empty = true;
            continue;
          }
          values.set(index, argument.nodes[0] as Term);
        }
        if (failure !== undefined) return failure;
        if (blocked !== undefined) return blocked;
        if (empty) return ok([]);
        const evaluated = go(expr.body, at, {}, { kind: 'list', values });
        if (!evaluated.ok) return evaluated;
        if (evaluated.nodes.length > 1) {
          return failed('a list parameter function body produced more than one node');
        }
        return evaluated;
      }
      case 'shaclFunction': {
        // SHACL-AF §6.4: one call per combination of argument nodes. A member that yields no
        // node occupies its position as `undefined`, so the host answers "no result" for a
        // mandatory parameter (§5.2) and calls on for an optional one without shifting the rest.
        const valueSets: (Term | undefined)[][] = [];
        for (const argument of expr.args) {
          const evaluated = go(argument, at, vars, args);
          if (!evaluated.ok) return evaluated;
          valueSets.push(evaluated.nodes.length === 0 ? [undefined] : [...evaluated.nodes]);
        }
        const callFunction = host.callFunction;
        if (callFunction === undefined) {
          return failed(
            `the function expression ${expr.functionIri} was not evaluated: the host binds no SHACL function`,
          );
        }
        let combinations: (Term | undefined)[][] = [[]];
        for (const valueSet of valueSets) {
          const next: (Term | undefined)[][] = [];
          for (const prefix of combinations) {
            for (const value of valueSet) next.push([...prefix, value]);
          }
          combinations = next;
        }
        const seen = new Set<string>();
        const out: Term[] = [];
        for (const combination of combinations) {
          const outcome = callFunction.call(host, expr.functionIri, combination);
          if (!outcome.ok) return outcome;
          for (const node of outcome.nodes) {
            const key = termKey(node);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(node);
          }
        }
        return ok(out);
      }
      case 'pathValues': {
        let node: Term;
        if (expr.focus !== undefined) {
          const evaluated = go(expr.focus, at, vars, args);
          if (!evaluated.ok) return evaluated;
          if (evaluated.nodes.length === 0) return ok([]);
          if (evaluated.nodes.length > 1) {
            return failed('shnex:focusNode produced more than one node');
          }
          node = evaluated.nodes[0] as Term;
        } else {
          if (at === undefined) return failed('a path values expression has no focus node');
          node = at;
        }
        const found = new Map<string, Term>();
        for (const term of evaluatePath(host.index, node, expr.path)) {
          found.set(termKey(term), term);
        }
        if (expr.pathIri !== undefined) {
          const extra = host.valuesForPath(expr.pathIri, node);
          if (!extra.ok) return failed(extra.failure);
          for (const term of extra.nodes) found.set(termKey(term), term);
        }
        return ok([...found.values()]);
      }
      case 'exists': {
        const evaluated = go(expr.expr, at, vars, args);
        if (!evaluated.ok) return evaluated;
        return ok([evaluated.nodes.length > 0 ? TRUE : FALSE]);
      }
      case 'if': {
        const condition = go(expr.condition, at, vars, args);
        if (!condition.ok) return condition;
        const isTrue =
          condition.nodes.length === 1 && isBoolean(condition.nodes[0] as Term, 'true');
        if (isTrue) return expr.thenExpr === undefined ? ok([]) : go(expr.thenExpr, at, vars, args);
        return expr.elseExpr === undefined ? ok([]) : go(expr.elseExpr, at, vars, args);
      }
      case 'distinct': {
        const evaluated = go(expr.expr, at, vars, args);
        if (!evaluated.ok) return evaluated;
        const seen = new Set<string>();
        const out: Term[] = [];
        for (const term of evaluated.nodes) {
          const key = termKey(term);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(term);
        }
        return ok(out);
      }
      case 'intersection': {
        if (expr.members.length === 0) return ok([]);
        const lists: Term[][] = [];
        for (const member of expr.members) {
          const evaluated = go(member, at, vars, args);
          if (!evaluated.ok) return evaluated;
          lists.push([...evaluated.nodes]);
        }
        const first = lists[0] as Term[];
        const keys = new Set<string>();
        for (const term of first) keys.add(termKey(term));
        for (const list of lists.slice(1)) {
          const present = new Set(list.map(termKey));
          for (const key of [...keys]) if (!present.has(key)) keys.delete(key);
        }
        const seen = new Set<string>();
        const out: Term[] = [];
        for (const term of first) {
          const key = termKey(term);
          if (!keys.has(key) || seen.has(key)) continue;
          seen.add(key);
          out.push(term);
        }
        return ok(out);
      }
      case 'concat': {
        const out: Term[] = [];
        for (const member of expr.members) {
          const evaluated = go(member, at, vars, args);
          if (!evaluated.ok) return evaluated;
          out.push(...evaluated.nodes);
        }
        return ok(out);
      }
      case 'remove': {
        const removed = go(expr.remove, at, vars, args);
        if (!removed.ok) return removed;
        const nodes = go(expr.nodes, at, vars, args);
        if (!nodes.ok) return nodes;
        const dropped = new Set(removed.nodes.map(termKey));
        return ok(nodes.nodes.filter((term) => !dropped.has(termKey(term))));
      }
      case 'filterShape': {
        const nodes = go(expr.nodes, at, vars, args);
        if (!nodes.ok) return nodes;
        const out: Term[] = [];
        for (const node of nodes.nodes) {
          const conform = host.conforms(expr.shape, node);
          if (!conform.ok) return failed(conform.failure);
          if (conform.value) out.push(node);
        }
        return ok(out);
      }
      case 'limit': {
        const nodes = go(expr.nodes, at, vars, args);
        if (!nodes.ok) return nodes;
        return ok(nodes.nodes.slice(0, expr.limit));
      }
      case 'offset': {
        const nodes = go(expr.nodes, at, vars, args);
        if (!nodes.ok) return nodes;
        return ok(nodes.nodes.slice(expr.offset));
      }
      case 'orderBy': {
        const nodes = go(expr.nodes, at, vars, args);
        if (!nodes.ok) return nodes;
        const keyed: {
          readonly node: Term;
          readonly key: Term | undefined;
          readonly at: number;
        }[] = [];
        for (let index = 0; index < nodes.nodes.length; index += 1) {
          const node = nodes.nodes[index] as Term;
          const key = go(expr.orderBy, node, vars, args);
          if (!key.ok) return key;
          keyed.push({ node, key: key.nodes[0], at: index });
        }
        keyed.sort((left, right) => {
          const diff = compareNodeValues(left.key, right.key);
          const ordered = expr.desc ? -diff : diff;
          if (ordered !== 0) return ordered;
          return left.at - right.at;
        });
        return ok(keyed.map((entry) => entry.node));
      }
      case 'flatMap':
      case 'findFirst':
      case 'matchAll': {
        let inputs: readonly Term[];
        if (expr.nodes !== undefined) {
          const nodes = go(expr.nodes, at, vars, args);
          if (!nodes.ok) return nodes;
          inputs = nodes.nodes;
        } else if (at === undefined) {
          return failed(`a ${expr.kind} expression has no focus node`);
        } else {
          inputs = [at];
        }
        if (expr.kind === 'flatMap') {
          const out: Term[] = [];
          for (const node of inputs) {
            const mapped = go(expr.expr, node, vars, args);
            if (!mapped.ok) return mapped;
            out.push(...mapped.nodes);
          }
          return ok(out);
        }
        if (expr.kind === 'findFirst') {
          for (const node of inputs) {
            const conform = host.conforms(expr.shape, node);
            if (!conform.ok) return failed(conform.failure);
            if (conform.value) return ok([node]);
          }
          return ok([]);
        }
        for (const node of inputs) {
          const conform = host.conforms(expr.shape, node);
          if (!conform.ok) return failed(conform.failure);
          if (!conform.value) return ok([FALSE]);
        }
        return ok([TRUE]);
      }
      case 'count': {
        const evaluated = go(expr.expr, at, vars, args);
        if (!evaluated.ok) return evaluated;
        return ok([literal(String(evaluated.nodes.length), `${XSD}integer`)]);
      }
      case 'sum': {
        const evaluated = go(expr.expr, at, vars, args);
        if (!evaluated.ok) return evaluated;
        return sumNumbers(evaluated.nodes);
      }
      case 'min':
      case 'max': {
        const evaluated = go(expr.expr, at, vars, args);
        if (!evaluated.ok) return evaluated;
        if (evaluated.nodes.length === 0) return ok([]);
        let best = evaluated.nodes[0] as Term;
        for (const term of evaluated.nodes.slice(1)) {
          const diff = compareNodeValues(term, best);
          if (expr.kind === 'min' ? diff < 0 : diff > 0) best = term;
        }
        return ok([best]);
      }
      case 'instancesOf': {
        const evaluated = go(expr.expr, at, vars, args);
        if (!evaluated.ok) return evaluated;
        const classes = new Set<string>();
        for (const term of evaluated.nodes) {
          if (term.kind !== 'iri')
            return failed('shnex:instancesOf produced a node that is not an IRI');
          for (const cls of subclassClosure(host.index, term.value)) classes.add(cls);
        }
        const found = new Map<string, Term>();
        for (const quadruple of host.index.match({ p: iri(`${RDF}type`) })) {
          if (quadruple.o.kind !== 'iri' || !classes.has(quadruple.o.value)) continue;
          found.set(termKey(quadruple.s), quadruple.s);
        }
        return ok(
          [...found.entries()].sort((a, b) => codePointCompare(a[0], b[0])).map(([, term]) => term),
        );
      }
      case 'nodesMatching': {
        const candidates = new Map<string, Term>();
        for (const quadruple of host.index.quads) {
          candidates.set(termKey(quadruple.s), quadruple.s);
          candidates.set(termKey(quadruple.p), quadruple.p);
          candidates.set(termKey(quadruple.o), quadruple.o);
        }
        const out: Term[] = [];
        for (const [, node] of [...candidates.entries()].sort((a, b) =>
          codePointCompare(a[0], b[0]),
        )) {
          const conform = host.conforms(expr.shape, node);
          if (!conform.ok) return failed(conform.failure);
          if (conform.value) out.push(node);
        }
        return ok(out);
      }
      case 'conformsToShape': {
        const node = go(expr.node, at, vars, args);
        if (!node.ok) return node;
        const shape = go(expr.shape, at, vars, args);
        if (!shape.ok) return shape;
        if (node.nodes.length > 1 || shape.nodes.length > 1) {
          return failed('an argument of shnex:conformsToShape produced more than one node');
        }
        if (node.nodes.length === 0 || shape.nodes.length === 0) return ok([]);
        const shapeTerm = shape.nodes[0] as Term;
        if (shapeTerm.kind !== 'iri') {
          return failed('the shape argument of shnex:conformsToShape is not an IRI');
        }
        const conform = host.conforms(termKey(shapeTerm), node.nodes[0] as Term);
        if (!conform.ok) return failed(conform.failure);
        return ok([conform.value ? TRUE : FALSE]);
      }
    }
  };
  return go(expression, focus, scope);
}

function subclassClosure(index: QuadIndex, classIri: string): ReadonlySet<string> {
  const classes = new Set([classIri]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const quadruple of index.match({ p: iri(`${RDFS}subClassOf`) })) {
      if (quadruple.o.kind !== 'iri' || !classes.has(quadruple.o.value)) continue;
      if (quadruple.s.kind !== 'iri' || classes.has(quadruple.s.value)) continue;
      classes.add(quadruple.s.value);
      grew = true;
    }
  }
  return classes;
}
