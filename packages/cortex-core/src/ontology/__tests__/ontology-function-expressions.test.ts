import { describe, expect, it } from 'vitest';

import {
  callJsFunction,
  callSparqlFunction,
  evaluateStandaloneNodeExpression,
  executeRules,
  readShapesGraph,
  validateShapes,
} from '../shapes.js';
import { evaluateNodeExpression, type NodeExpr, type NodeExprOutcome } from '../node-expr.js';
import { indexQuads } from '../quad-index.js';
import {
  blankFrom,
  iri,
  literal,
  termKey,
  type JsPort,
  type JsRequest,
  type JsResult,
  type Quad,
  type QueryOutcome,
  type QueryPort,
  type QueryRequest,
  type Shape,
  type ShapesGraph,
  type Term,
} from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const SHNEX = 'http://www.w3.org/ns/shacl-node-expr#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const shnex = (name: string): Term => iri(`${SHNEX}${name}`);
const rdfType = iri(`${RDF}type`);
const rdfFirst = iri(`${RDF}first`);
const rdfRest = iri(`${RDF}rest`);
const rdfNil = iri(`${RDF}nil`);
const int = (value: number): Term => literal(String(value), `${XSD}integer`);
const bool = (value: boolean): Term => literal(String(value), `${XSD}boolean`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });

const MULTIPLY = `${EX}multiply`;
const MULTIPLY_QUERY = 'SELECT ($op1 * $op2 AS ?result) WHERE {}';
const SQUARE = `${EX}square`;
const LIBRARY = 'https://example.test/lib.js';

let nodeCounter = 0;

/** A fresh blank node label, unique across the file so two builders never collide. */
function fresh(...parts: string[]): Term {
  return blankFrom(...parts, String((nodeCounter += 1)));
}

function lexOf(term: Term | undefined): string {
  return term !== undefined && term.kind === 'literal' ? term.value : '';
}

function numberOf(term: Term | undefined): number {
  return Number(lexOf(term));
}

type ParameterSpec = { readonly name: string; readonly optional?: boolean };

/** The quads of a `sh:SPARQLFunction` declaration; `query` omitted leaves the declaration broken. */
function sparqlFunction(
  name: string,
  options: {
    readonly kind?: 'select' | 'ask';
    readonly query?: string;
    readonly parameters?: readonly ParameterSpec[];
  } = {},
): Quad[] {
  const fn = ex(name);
  const kind = options.kind ?? 'select';
  const quads: Quad[] = [q(fn, rdfType, sh('SPARQLFunction'))];
  if (options.query !== undefined) {
    quads.push(q(fn, sh(kind), literal(options.query)));
  }
  for (const parameter of options.parameters ?? []) {
    const node = blankFrom('parameter', name, parameter.name);
    quads.push(q(fn, sh('parameter'), node));
    quads.push(q(node, sh('path'), ex(parameter.name)));
    if (parameter.optional === true) {
      quads.push(q(node, sh('optional'), bool(true)));
    }
  }
  return quads;
}

/** The quads of a `sh:JSFunction` declaration with one library and an optional `sh:returnType`. */
function jsFunction(
  name: string,
  options: {
    readonly parameters?: readonly ParameterSpec[];
    readonly returnType?: string;
  } = {},
): Quad[] {
  const fn = ex(name);
  const library = blankFrom('library', name);
  const quads: Quad[] = [
    q(fn, rdfType, sh('JSFunction')),
    q(fn, sh('jsFunctionName'), literal(name)),
    q(fn, sh('jsLibrary'), library),
    q(library, sh('jsLibraryURL'), literal(LIBRARY, `${XSD}anyURI`)),
  ];
  if (options.returnType !== undefined) {
    quads.push(q(fn, sh('returnType'), iri(options.returnType)));
  }
  for (const parameter of options.parameters ?? []) {
    const node = blankFrom('jsParameter', name, parameter.name);
    quads.push(q(fn, sh('parameter'), node));
    quads.push(q(node, sh('path'), ex(parameter.name)));
    if (parameter.optional === true) {
      quads.push(q(node, sh('optional'), bool(true)));
    }
  }
  return quads;
}

/** A well-formed SHACL list of `args`, or `rdf:nil` when there are none. */
function argumentList(args: readonly Term[]): { readonly head: Term; readonly quads: Quad[] } {
  if (args.length === 0) return { head: rdfNil, quads: [] };
  const cells = args.map(() => fresh('arg'));
  const quads: Quad[] = [];
  args.forEach((argument, index) => {
    quads.push(q(cells[index] as Term, rdfFirst, argument));
    quads.push(
      q(
        cells[index] as Term,
        rdfRest,
        index + 1 < args.length ? (cells[index + 1] as Term) : rdfNil,
      ),
    );
  });
  return { head: cells[0] as Term, quads };
}

/** A §6.4 function expression `[ <function> ( args ) ]`: the call node and the quads stating it. */
function callExpression(
  functionName: string,
  args: readonly Term[],
): { readonly node: Term; readonly quads: Quad[] } {
  const node = fresh('call', functionName);
  const list = argumentList(args);
  return { node, quads: [q(node, ex(functionName), list.head), ...list.quads] };
}

/** The path values expression `[ shnex:pathValues <property> ]`. */
function pathValues(property: string): { readonly node: Term; readonly quads: Quad[] } {
  const node = fresh('path', property);
  return { node, quads: [q(node, shnex('pathValues'), ex(property))] };
}

function evalShapes(
  expression: Term,
  shapes: readonly Quad[],
  options: {
    readonly data?: readonly Quad[];
    readonly focusNode?: Term;
    readonly queryPort?: QueryPort;
    readonly jsPort?: JsPort;
  } = {},
): NodeExprOutcome {
  return evaluateStandaloneNodeExpression({
    expression,
    shapes,
    data: options.data ?? [],
    ...(options.focusNode === undefined ? {} : { focusNode: options.focusNode }),
    ...(options.queryPort === undefined ? {} : { queryPort: options.queryPort }),
    ...(options.jsPort === undefined ? {} : { jsPort: options.jsPort }),
  });
}

function nodesOf(outcome: NodeExprOutcome): readonly Term[] {
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) return [];
  return outcome.nodes;
}

function failureOf(outcome: NodeExprOutcome): string {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return '';
  return 'failure' in outcome ? outcome.failure : `blocked:${outcome.blocked}`;
}

function blockedOf(outcome: NodeExprOutcome): string {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return '';
  return 'blocked' in outcome ? outcome.blocked : `failure:${outcome.failure}`;
}

function recordingQueryPort(answer: (request: QueryRequest) => QueryOutcome): {
  readonly port: QueryPort;
  readonly requests: QueryRequest[];
} {
  const requests: QueryRequest[] = [];
  const port: QueryPort = (request) => {
    requests.push(request);
    return answer(request);
  };
  return { port, requests };
}

function recordingJsPort(answer: (request: JsRequest) => JsResult): {
  readonly port: JsPort;
  readonly requests: JsRequest[];
} {
  const requests: JsRequest[] = [];
  const port: JsPort = (request) => {
    requests.push(request);
    return { ok: true, value: answer(request) };
  };
  return { port, requests };
}

/** The §5.1 multiply answer: the product of the two bound operands as an `xsd:integer`. */
function multiplyAnswer(request: QueryRequest): QueryOutcome {
  const product = numberOf(request.bindings?.['op1']) * numberOf(request.bindings?.['op2']);
  return { ok: true, kind: 'select', variables: ['result'], rows: [{ result: int(product) }] };
}

describe('function expressions (SHACL-AF §6.4)', () => {
  it('evaluates a call over the query port with path values arguments', () => {
    const width = pathValues('width');
    const height = pathValues('height');
    const multiply = callExpression('multiply', [width.node, height.node]);
    const shapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...width.quads,
      ...height.quads,
      ...multiply.quads,
    ];
    const data = [q(ex('Box'), ex('width'), int(7)), q(ex('Box'), ex('height'), int(8))];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    const outcome = evalShapes(multiply.node, shapes, {
      data,
      focusNode: ex('Box'),
      queryPort: port,
    });
    expect(nodesOf(outcome)).toEqual([int(56)]);
    expect(requests).toEqual([
      {
        query: MULTIPLY_QUERY,
        data: indexQuads(data).quads,
        bindings: { op1: int(7), op2: int(8) },
      },
    ]);
  });

  it('reads the call without turning it into a shape', () => {
    const width = pathValues('width');
    const multiply = callExpression('multiply', [width.node]);
    const graph = readShapesGraph([
      ...sparqlFunction('multiply', { query: MULTIPLY_QUERY, parameters: [{ name: 'op1' }] }),
      ...width.quads,
      ...multiply.quads,
    ]);
    expect(graph.shapes).toEqual([]);
    expect(graph.ignored).toEqual([]);
    expect(graph.sparqlFunctions).toHaveLength(1);
  });

  it('evaluates a parameterless ASK function through an empty list and constant arguments', () => {
    const always = callExpression('always', []);
    const positive = callExpression('positive', [int(4)]);
    const negative = callExpression('positive', [int(-1)]);
    const shapes = [
      ...sparqlFunction('always', { kind: 'ask', query: 'ASK {}' }),
      ...sparqlFunction('positive', {
        kind: 'ask',
        query: 'ASK { FILTER (?v > 0) }',
        parameters: [{ name: 'v' }],
      }),
      ...always.quads,
      ...positive.quads,
      ...negative.quads,
    ];
    const { port, requests } = recordingQueryPort((request) => ({
      ok: true,
      kind: 'ask',
      boolean: request.query === 'ASK {}' ? true : numberOf(request.bindings?.['v']) > 0,
    }));
    expect(nodesOf(evalShapes(always.node, shapes, { queryPort: port }))).toEqual([bool(true)]);
    expect(nodesOf(evalShapes(positive.node, shapes, { queryPort: port }))).toEqual([bool(true)]);
    expect(nodesOf(evalShapes(negative.node, shapes, { queryPort: port }))).toEqual([bool(false)]);
    expect(requests.map((request) => request.bindings)).toEqual([
      {},
      { v: int(4) },
      { v: int(-1) },
    ]);
  });

  it('reports an object that is not a well-formed SHACL list instead of accepting a one-argument shorthand', () => {
    const shapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
    ];
    const message = `the arguments of the function call ${MULTIPLY} are not a well-formed SHACL list`;
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    const withObject = (object: Term, extra: readonly Quad[] = []): NodeExprOutcome => {
      const node = fresh('call', 'multiply');
      return evalShapes(node, [...shapes, q(node, ex('multiply'), object), ...extra], {
        queryPort: port,
      });
    };
    expect(failureOf(withObject(ex('notAList')))).toBe(message);
    expect(failureOf(withObject(int(4)))).toBe(message);
    // A list head that states rdf:first without rdf:rest is not a SHACL list either.
    const broken = fresh('brokenList');
    expect(failureOf(withObject(broken, [q(broken, rdfFirst, int(1))]))).toBe(message);
    expect(requests).toEqual([]);
  });

  it('leaves a call to an undeclared predicate blocked by name', () => {
    const unknown = callExpression('unknown', [int(1)]);
    const outcome = evalShapes(unknown.node, unknown.quads);
    expect(blockedOf(outcome)).toBe(`the node expression function ${EX}unknown is not implemented`);
  });

  it('reports a declaration with a problem without calling the port', () => {
    const broken = callExpression('broken', [int(1)]);
    const shapes = [...sparqlFunction('broken'), ...broken.quads];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    const outcome = evalShapes(broken.node, shapes, { queryPort: port });
    expect(failureOf(outcome)).toBe(
      `the SPARQL function ${EX}broken was not called: the SPARQL function ${EX}broken has no sh:ask or sh:select`,
    );
    expect(requests).toEqual([]);
  });

  it('fails by name when the port a function needs is not bound', () => {
    const multiply = callExpression('multiply', [int(7), int(8)]);
    const sparqlShapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...multiply.quads,
    ];
    expect(failureOf(evalShapes(multiply.node, sparqlShapes))).toBe(
      `the SPARQL function ${MULTIPLY} was not called: no SPARQL query port is bound`,
    );
    const square = callExpression('square', [int(4)]);
    const jsShapes = [
      ...jsFunction('square', { parameters: [{ name: 'number' }] }),
      ...square.quads,
    ];
    expect(failureOf(evalShapes(square.node, jsShapes))).toBe(
      `the JavaScript function ${SQUARE} was not called: no JavaScript port is bound`,
    );
  });

  it('calls a sh:JSFunction through the JavaScript port with purpose function', () => {
    const square = callExpression('square', [int(4)]);
    const shapes = [
      ...jsFunction('square', {
        parameters: [{ name: 'number' }],
        returnType: `${XSD}integer`,
      }),
      ...square.quads,
    ];
    const { port, requests } = recordingJsPort((request) => ({
      kind: 'number',
      value: numberOf(request.bindings['number']) ** 2,
    }));
    const outcome = evalShapes(square.node, shapes, { jsPort: port });
    expect(nodesOf(outcome)).toEqual([int(16)]);
    expect(requests).toEqual([
      {
        purpose: 'function',
        functionName: 'square',
        libraries: [LIBRARY],
        bindings: { number: int(4) },
        data: [],
        // A function called from a validation still carries §3.4; `$shapes` stays undefined (§8.2).
        conformsToShape: expect.any(Function),
      },
    ]);
  });

  it('enumerates combinations of argument nodes and deduplicates result nodes', () => {
    const width = pathValues('width');
    const height = pathValues('height');
    const multiply = callExpression('multiply', [width.node, height.node]);
    const shapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...width.quads,
      ...height.quads,
      ...multiply.quads,
    ];
    const data = [
      q(ex('Box'), ex('width'), int(2)),
      q(ex('Box'), ex('width'), int(5)),
      q(ex('Box'), ex('height'), int(4)),
      q(ex('Box'), ex('height'), int(10)),
    ];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    const outcome = evalShapes(multiply.node, shapes, {
      data,
      focusNode: ex('Box'),
      queryPort: port,
    });
    expect(requests).toHaveLength(4);
    expect(
      requests
        .map((request) => numberOf(request.bindings?.['op1']) * numberOf(request.bindings?.['op2']))
        .sort((left, right) => left - right),
    ).toEqual([8, 20, 20, 50]);
    const nodes = nodesOf(outcome);
    expect(nodes).toHaveLength(3);
    expect(nodes.map(lexOf).sort((left, right) => Number(left) - Number(right))).toEqual([
      '8',
      '20',
      '50',
    ]);
  });

  it('answers no result without calling the port when a mandatory argument produces no node', () => {
    const width = pathValues('width');
    const height = pathValues('height');
    const multiply = callExpression('multiply', [width.node, height.node]);
    const shapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...width.quads,
      ...height.quads,
      ...multiply.quads,
    ];
    const data = [q(ex('Box'), ex('width'), int(7))];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    const outcome = evalShapes(multiply.node, shapes, {
      data,
      focusNode: ex('Box'),
      queryPort: port,
    });
    expect(nodesOf(outcome)).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('omits an optional argument that produced no node without shifting the later ones', () => {
    const missing = pathValues('missing');
    const combine = callExpression('combine', [int(1), missing.node, int(3)]);
    const shapes = [
      ...sparqlFunction('combine', {
        query: 'SELECT ($a + $b + $c AS ?result) WHERE {}',
        parameters: [{ name: 'a' }, { name: 'b', optional: true }, { name: 'c' }],
      }),
      ...missing.quads,
      ...combine.quads,
    ];
    const { port, requests } = recordingQueryPort((request) => ({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [
        {
          result: int(
            numberOf(request.bindings?.['a']) +
              numberOf(request.bindings?.['b']) +
              numberOf(request.bindings?.['c']),
          ),
        },
      ],
    }));
    const outcome = evalShapes(combine.node, shapes, {
      data: [],
      focusNode: ex('Box'),
      queryPort: port,
    });
    expect(nodesOf(outcome)).toEqual([int(4)]);
    expect(requests[0]?.bindings).toEqual({ a: int(1), c: int(3) });
  });

  it('propagates an argument failure or blocked outcome without calling the port', () => {
    const failing = fresh('instances');
    const instancing = [q(failing, shnex('instancesOf'), int(42))];
    const multiply = callExpression('multiply', [failing, int(2)]);
    const shapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...instancing,
      ...multiply.quads,
    ];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    expect(failureOf(evalShapes(multiply.node, shapes, { queryPort: port }))).toBe(
      'shnex:instancesOf produced a node that is not an IRI',
    );
    const unknown = callExpression('unknownFn', [int(1)]);
    const blockedCall = callExpression('multiply', [unknown.node, int(2)]);
    const blockedShapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...unknown.quads,
      ...blockedCall.quads,
    ];
    expect(blockedOf(evalShapes(blockedCall.node, blockedShapes, { queryPort: port }))).toBe(
      `the node expression function ${EX}unknownFn is not implemented`,
    );
    expect(requests).toEqual([]);
  });

  it('refuses more arguments than the declaration has', () => {
    const call = callExpression('multiply', [int(1), int(2), int(3)]);
    const shapes = [
      ...sparqlFunction('multiply', {
        query: MULTIPLY_QUERY,
        parameters: [{ name: 'op1' }, { name: 'op2' }],
      }),
      ...call.quads,
    ];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    expect(failureOf(evalShapes(call.node, shapes, { queryPort: port }))).toBe(
      `the SPARQL function ${MULTIPLY} was called with 3 arguments but declares 2`,
    );
    expect(requests).toEqual([]);
  });

  it('refuses a function declared as both a SPARQL and a JavaScript function', () => {
    const fn = ex('both');
    const parameter = fresh('bothParameter');
    const library = fresh('bothLibrary');
    const call = callExpression('both', [int(1)]);
    const shapes = [
      q(fn, rdfType, sh('SPARQLFunction')),
      q(fn, sh('select'), literal('SELECT $v AS ?result WHERE {}')),
      q(fn, rdfType, sh('JSFunction')),
      q(fn, sh('jsFunctionName'), literal('both')),
      q(fn, sh('jsLibrary'), library),
      q(library, sh('jsLibraryURL'), literal(LIBRARY, `${XSD}anyURI`)),
      q(fn, sh('parameter'), parameter),
      q(parameter, sh('path'), ex('v')),
      ...call.quads,
    ];
    const queries = recordingQueryPort(multiplyAnswer);
    const scripts = recordingJsPort(() => ({ kind: 'number', value: 1 }));
    const outcome = evalShapes(call.node, shapes, {
      queryPort: queries.port,
      jsPort: scripts.port,
    });
    expect(failureOf(outcome)).toBe(
      `the function ${EX}both is declared both as a SPARQL function and as a JavaScript function`,
    );
    expect(queries.requests).toEqual([]);
    expect(scripts.requests).toEqual([]);
  });

  it('evaluates a function expression in sh:values during validation', () => {
    const width = pathValues('width');
    const height = pathValues('height');
    const multiply = callExpression('multiply', [width.node, height.node]);
    const shape = ex('AreaShape');
    const withMinimum = (minimum: number): ShapesGraph =>
      readShapesGraph([
        ...sparqlFunction('multiply', {
          query: MULTIPLY_QUERY,
          parameters: [{ name: 'op1' }, { name: 'op2' }],
        }),
        q(shape, rdfType, sh('PropertyShape')),
        q(shape, sh('targetNode'), ex('Box')),
        q(shape, sh('path'), ex('area')),
        q(shape, sh('minInclusive'), int(minimum)),
        q(shape, sh('values'), multiply.node),
        ...width.quads,
        ...height.quads,
        ...multiply.quads,
      ]);
    const data = [q(ex('Box'), ex('width'), int(7)), q(ex('Box'), ex('height'), int(8))];
    const { port, requests } = recordingQueryPort(multiplyAnswer);
    const passing = validateShapes(data, withMinimum(50), { queryPort: port });
    expect(passing.failures).toBeUndefined();
    expect(passing.conforms).toBe(true);
    expect(passing.results).toEqual([]);
    const strict = validateShapes(data, withMinimum(60), { queryPort: port });
    expect(strict.failures).toBeUndefined();
    expect(strict.conforms).toBe(false);
    expect(strict.results).toHaveLength(1);
    expect(strict.results[0]).toMatchObject({
      focusNode: ex('Box'),
      sourceConstraintComponent: 'sh:MinInclusiveConstraintComponent',
      sourceShape: termKey(shape),
      value: int(56),
    });
    expect(requests).toHaveLength(2);
  });

  it('evaluates a function expression in a sh:expression constraint', () => {
    const value = pathValues('v');
    const positive = callExpression('positive', [value.node]);
    const shape = ex('PositiveShape');
    const shapes = readShapesGraph([
      ...sparqlFunction('positive', {
        kind: 'ask',
        query: 'ASK { FILTER (?v > 0) }',
        parameters: [{ name: 'v' }],
      }),
      ...value.quads,
      ...positive.quads,
      q(shape, rdfType, sh('NodeShape')),
      q(shape, sh('targetClass'), ex('Reading')),
      q(shape, sh('expression'), positive.node),
    ]);
    const data = [
      q(ex('R1'), rdfType, ex('Reading')),
      q(ex('R1'), ex('v'), int(3)),
      q(ex('R2'), rdfType, ex('Reading')),
      q(ex('R2'), ex('v'), int(-1)),
    ];
    const { port } = recordingQueryPort((request) => ({
      ok: true,
      kind: 'ask',
      boolean: numberOf(request.bindings?.['v']) > 0,
    }));
    const report = validateShapes(data, shapes, { queryPort: port });
    expect(report.failures).toBeUndefined();
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: ex('R2'),
      sourceConstraintComponent: 'sh:ExpressionConstraintComponent',
      sourceShape: termKey(shape),
    });
  });

  it('evaluates a function expression as a sh:TripleRule object node expression', () => {
    const item = ex('Item');
    const rule = ex('rule');
    const value = pathValues('x');
    const double = callExpression('double', [value.node]);
    const shapes = readShapesGraph([
      ...sparqlFunction('double', {
        query: 'SELECT ($x + $x AS ?result) WHERE {}',
        parameters: [{ name: 'x' }],
      }),
      ...value.quads,
      ...double.quads,
      q(ex('Shape'), rdfType, sh('NodeShape')),
      q(ex('Shape'), sh('targetClass'), item),
      q(ex('Shape'), sh('rule'), rule),
      q(rule, rdfType, sh('TripleRule')),
      q(rule, sh('predicate'), ex('doubled')),
      q(rule, sh('object'), double.node),
    ]);
    const data = [q(ex('a'), rdfType, item), q(ex('a'), ex('x'), int(5))];
    const { port, requests } = recordingQueryPort((request) => ({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{ result: int(numberOf(request.bindings?.['x']) * 2) }],
    }));
    const execution = executeRules(data, shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([q(ex('a'), ex('doubled'), int(10))]);
    // One call per fixpoint pass: the pass that infers the triple and the pass that confirms it.
    expect(requests.map((request) => request.bindings)).toEqual([{ x: int(5) }, { x: int(5) }]);
  });

  it('reads sparse argument lists in both call contracts and checks mandatory parameters by position', () => {
    const graph = readShapesGraph(
      sparqlFunction('pair', {
        query: 'SELECT ($b AS ?result) WHERE {}',
        parameters: [{ name: 'a', optional: true }, { name: 'b' }],
      }),
    );
    const functions = graph.sparqlFunctions ?? [];
    const { port, requests } = recordingQueryPort((request) => ({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{ result: request.bindings?.['b'] ?? int(0) }],
    }));
    // One argument fills the optional `a` and leaves the mandatory `b` missing: no result, no call.
    expect(
      callSparqlFunction(functions, `${EX}pair`, [int(5)], { queryPort: port, data: [] }),
    ).toEqual({ ok: true, kind: 'none' });
    expect(requests).toEqual([]);
    // A hole at the optional position keeps the later argument at its own parameter.
    expect(
      callSparqlFunction(functions, `${EX}pair`, [undefined, int(6)], {
        queryPort: port,
        data: [],
      }),
    ).toEqual({ ok: true, kind: 'term', term: int(6) });
    expect(requests[0]?.bindings).toEqual({ b: int(6) });
    const jsGraph = readShapesGraph(
      jsFunction('square', { parameters: [{ name: 'number' }], returnType: `${XSD}integer` }),
    );
    const scripts = recordingJsPort((request) => ({
      kind: 'number',
      value: numberOf(request.bindings['number']) ** 2,
    }));
    expect(
      callJsFunction(jsGraph.jsFunctions ?? [], SQUARE, [undefined], {
        jsPort: scripts.port,
        data: [],
      }),
    ).toEqual({ ok: true, kind: 'none' });
    expect(scripts.requests).toEqual([]);
    expect(
      callJsFunction(jsGraph.jsFunctions ?? [], SQUARE, [int(4)], {
        jsPort: scripts.port,
        data: [],
      }),
    ).toEqual({ ok: true, kind: 'term', term: int(16) });
  });

  it('fails by name when the host binds no function capability', () => {
    const expression: NodeExpr = { kind: 'shaclFunction', functionIri: MULTIPLY, args: [] };
    const outcome = evaluateNodeExpression(
      expression,
      undefined,
      {},
      {
        index: indexQuads([]),
        conforms: () => ({ ok: true, value: true }),
        valuesForPath: () => ({ ok: true, nodes: [] }),
      },
    );
    expect(outcome).toEqual({
      ok: false,
      failure: `the function expression ${MULTIPLY} was not evaluated: the host binds no SHACL function`,
    });
  });

  it('fails by name when a hand-built shape graph carries a function call with no declaration', () => {
    const shapeId = termKey(ex('ExprShape'));
    const expression: NodeExpr = { kind: 'shaclFunction', functionIri: MULTIPLY, args: [] };
    const shape: Shape = {
      id: shapeId,
      targets: [{ kind: 'node', node: ex('Box') }],
      constraints: [{ component: 'sh:ExpressionConstraintComponent', expression }],
      properties: [],
    };
    const graph: ShapesGraph = { shapes: [shape], ignored: [] };
    const report = validateShapes([q(ex('Box'), ex('v'), int(3))], graph);
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:expression on ${shapeId} was not evaluated: the SHACL function ${MULTIPLY} is not declared in the shapes graph`,
    ]);
  });
});
