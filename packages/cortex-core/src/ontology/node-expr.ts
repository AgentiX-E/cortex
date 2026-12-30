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

export const SHNEX = 'http://www.w3.org/ns/shacl-node-expr#';
const SPARQL_FUNCTIONS = 'http://www.w3.org/ns/sparql#';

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
 * Reads a node expression from `index`.
 *
 * Per section 4, a blank node is only well-formed when it is the subject of the properties its
 * function defines and nothing else; an extra predicate is reported as a problem rather than
 * ignored, because the specification's syntax rules make it ill-formed.
 */
export function readNodeExpression(index: QuadIndex, term: Term): NodeExpr {
  if (term.kind === 'iri' || term.kind === 'literal' || term.kind === 'triple') {
    return { kind: 'constant', term };
  }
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
    return value === undefined ? undefined : readNodeExpression(index, value);
  };
  const children = (name: string): NodeExpr[] | string => {
    // `allow` has already refused a repeated property, so the single value is present here.
    const value = (properties.get(name) as Term[])[0] as Term;
    const members = readList(index, value);
    if (members === null) return `${name} is not a well-formed SHACL list`;
    return members.map((member) => readNodeExpression(index, member));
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
    const focus = focusTerm === undefined ? undefined : readNodeExpression(index, focusTerm);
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
      const expr = readNodeExpression(index, argument);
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
      node: readNodeExpression(index, members[0] as Term),
      shape: readNodeExpression(index, members[1] as Term),
    };
  }

  // No named parameter function matched: a list parameter function is one triple whose predicate
  // names the function, and anything else is a function this build does not implement.
  if (properties.size === 1) {
    const [name, values] = [...properties.entries()][0] as [string, Term[]];
    if (values.length !== 1) return fail(`${name} is stated more than once`);
    if (name.startsWith(SPARQL_FUNCTIONS)) {
      return blockedNodeExpression(`the SPARQL function expression ${name} is not implemented`);
    }
    if (name.startsWith(SHNEX)) return fail(`unknown node expression function ${name}`);
    return blockedNodeExpression(`the node expression function ${name} is not implemented`);
  }
  // A blank node whose predicates are not a built-in function is a call of a custom named
  // parameter function: its key parameter is an IRI outside the `shnex:` namespace. The function is
  // declared in the shapes graph and evaluated by `sh:bodyExpression`, which this build does not
  // implement yet, so the call is blocked by name rather than reported as a malformed expression.
  const outside = [...properties.keys()].find((name) => !name.startsWith(SHNEX));
  if (outside !== undefined) {
    return blockedNodeExpression(`the node expression function ${outside} is not implemented`);
  }
  return fail('the blank node is not a well-formed node expression');
}

/** Evaluate one parsed node expression. */
export function evaluateNodeExpression(
  expression: NodeExpr,
  focus: Term | undefined,
  scope: Readonly<Record<string, Term>>,
  host: NodeExprHost,
): NodeExprOutcome {
  const go = (
    expr: NodeExpr,
    at: Term | undefined,
    vars: Readonly<Record<string, Term>>,
  ): NodeExprOutcome => {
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
      case 'arg':
        return failed('an arg expression has no custom function scope');
      case 'pathValues': {
        let node: Term;
        if (expr.focus !== undefined) {
          const evaluated = go(expr.focus, at, vars);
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
        const evaluated = go(expr.expr, at, vars);
        if (!evaluated.ok) return evaluated;
        return ok([evaluated.nodes.length > 0 ? TRUE : FALSE]);
      }
      case 'if': {
        const condition = go(expr.condition, at, vars);
        if (!condition.ok) return condition;
        const isTrue =
          condition.nodes.length === 1 && isBoolean(condition.nodes[0] as Term, 'true');
        if (isTrue) return expr.thenExpr === undefined ? ok([]) : go(expr.thenExpr, at, vars);
        return expr.elseExpr === undefined ? ok([]) : go(expr.elseExpr, at, vars);
      }
      case 'distinct': {
        const evaluated = go(expr.expr, at, vars);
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
          const evaluated = go(member, at, vars);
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
          const evaluated = go(member, at, vars);
          if (!evaluated.ok) return evaluated;
          out.push(...evaluated.nodes);
        }
        return ok(out);
      }
      case 'remove': {
        const removed = go(expr.remove, at, vars);
        if (!removed.ok) return removed;
        const nodes = go(expr.nodes, at, vars);
        if (!nodes.ok) return nodes;
        const dropped = new Set(removed.nodes.map(termKey));
        return ok(nodes.nodes.filter((term) => !dropped.has(termKey(term))));
      }
      case 'filterShape': {
        const nodes = go(expr.nodes, at, vars);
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
        const nodes = go(expr.nodes, at, vars);
        if (!nodes.ok) return nodes;
        return ok(nodes.nodes.slice(0, expr.limit));
      }
      case 'offset': {
        const nodes = go(expr.nodes, at, vars);
        if (!nodes.ok) return nodes;
        return ok(nodes.nodes.slice(expr.offset));
      }
      case 'orderBy': {
        const nodes = go(expr.nodes, at, vars);
        if (!nodes.ok) return nodes;
        const keyed: {
          readonly node: Term;
          readonly key: Term | undefined;
          readonly at: number;
        }[] = [];
        for (let index = 0; index < nodes.nodes.length; index += 1) {
          const node = nodes.nodes[index] as Term;
          const key = go(expr.orderBy, node, vars);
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
          const nodes = go(expr.nodes, at, vars);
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
            const mapped = go(expr.expr, node, vars);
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
        const evaluated = go(expr.expr, at, vars);
        if (!evaluated.ok) return evaluated;
        return ok([literal(String(evaluated.nodes.length), `${XSD}integer`)]);
      }
      case 'sum': {
        const evaluated = go(expr.expr, at, vars);
        if (!evaluated.ok) return evaluated;
        return sumNumbers(evaluated.nodes);
      }
      case 'min':
      case 'max': {
        const evaluated = go(expr.expr, at, vars);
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
        const evaluated = go(expr.expr, at, vars);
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
        const node = go(expr.node, at, vars);
        if (!node.ok) return node;
        const shape = go(expr.shape, at, vars);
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
