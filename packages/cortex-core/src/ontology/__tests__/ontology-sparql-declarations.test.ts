import { describe, expect, it } from 'vitest';

import { blankFrom, callSparqlFunction, iri, literal, readShapesGraph } from '../index.js';
import type { Quad, QueryOutcome, QueryPort, QueryRequest, ShapesGraph, Term } from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });

const MULTIPLY = `${EX}multiply`;
const SELECT_QUERY = 'SELECT ($op1 * $op2 AS ?result) WHERE {}';

/** A query port over a fixed answer that records every request, like a host engine would. */
function scriptedQueryPort(answer: QueryOutcome): {
  readonly port: QueryPort;
  readonly calls: QueryRequest[];
} {
  const calls: QueryRequest[] = [];
  const port: QueryPort = (request) => {
    calls.push(request);
    return answer;
  };
  return { port, calls };
}

/**
 * The SHACL-AF §5.1 `ex:multiply` declaration: two integer parameters, an `xsd:integer` return
 * type and one `sh:select`.
 *
 * `select: null` omits the SELECT so an `ask` can carry the declaration alone; `returnType: null`
 * omits the return type; `ask` and `selects` state raw values for the malformed cases.
 */
function multiplyShape(
  options: {
    readonly select?: string | null;
    readonly asks?: readonly (string | Term)[];
    readonly selects?: readonly (string | Term)[];
    readonly returnType?: Term | null;
    readonly returnTypes?: readonly Term[];
    readonly parameters?: readonly {
      readonly name: string;
      readonly id?: string;
      readonly optional?: boolean;
      readonly order?: string;
    }[];
    readonly prefixes?: readonly Quad[];
  } = {},
): Quad[] {
  const fn = ex('multiply');
  const lines: Quad[] = [q(fn, iri(`${RDF}type`), sh('SPARQLFunction'))];
  for (const parameter of options.parameters ?? [{ name: 'op1' }, { name: 'op2' }]) {
    const node = blankFrom('multiply', parameter.id ?? parameter.name);
    lines.push(q(fn, sh('parameter'), node));
    lines.push(q(node, sh('path'), ex(parameter.name)));
    if (parameter.optional === true) {
      lines.push(q(node, sh('optional'), literal('true', `${XSD}boolean`)));
    }
    if (parameter.order !== undefined) {
      lines.push(q(node, sh('order'), literal(parameter.order, `${XSD}integer`)));
    }
  }
  if (options.returnTypes !== undefined) {
    for (const returnType of options.returnTypes) {
      lines.push(q(fn, sh('returnType'), returnType));
    }
  } else if (options.returnType === undefined) {
    lines.push(q(fn, sh('returnType'), iri(`${XSD}integer`)));
  } else if (options.returnType !== null) {
    lines.push(q(fn, sh('returnType'), options.returnType));
  }
  if (options.selects !== undefined) {
    for (const select of options.selects) {
      lines.push(q(fn, sh('select'), typeof select === 'string' ? literal(select) : select));
    }
  } else if (options.select !== null) {
    lines.push(q(fn, sh('select'), literal(options.select ?? SELECT_QUERY)));
  }
  for (const ask of options.asks ?? []) {
    lines.push(q(fn, sh('ask'), typeof ask === 'string' ? literal(ask) : ask));
  }
  if (options.prefixes !== undefined) lines.push(...options.prefixes);
  return lines;
}

function shapeOf(lines: readonly Quad[]): ShapesGraph {
  return readShapesGraph(lines);
}

const OP1 = literal('7', `${XSD}integer`);
const OP2 = literal('8', `${XSD}integer`);

describe('SPARQL-based functions (SHACL-AF §5.4)', () => {
  it('reads the §5.1 declaration and keeps its parameter nodes out of the shapes', () => {
    const graph = shapeOf(multiplyShape());
    expect(graph.shapes).toEqual([]);
    expect(graph.ignored).toEqual([]);
    expect(graph.sparqlFunctions).toEqual([
      {
        id: MULTIPLY,
        form: 'select',
        query: SELECT_QUERY,
        parameters: [
          { name: 'op1', path: `${EX}op1`, optional: false },
          { name: 'op2', path: `${EX}op2`, optional: false },
        ],
        returnType: `${XSD}integer`,
      },
    ]);
  });

  it('orders parameters by local name, and by sh:order with a zero default once one states it', () => {
    const named = shapeOf(multiplyShape({ parameters: [{ name: 'op2' }, { name: 'op1' }] }));
    expect(named.sparqlFunctions?.[0]?.parameters.map((parameter) => parameter.name)).toEqual([
      'op1',
      'op2',
    ]);
    const ordered = shapeOf(
      multiplyShape({
        parameters: [
          { name: 'a', order: '2' },
          { name: 'b' },
          { name: 'c', order: '-1' },
          { name: 'd', order: '2' },
        ],
      }),
    );
    // SHACL-AF §5.2: a parameter without sh:order is 0 once any parameter states one; the tie
    // between `a` and `d` breaks on the local name so the order is total.
    expect(ordered.sparqlFunctions?.[0]?.parameters.map((parameter) => parameter.name)).toEqual([
      'c',
      'b',
      'a',
      'd',
    ]);
  });

  it('prepends the sh:prefixes declarations to the query the port receives', () => {
    const graph = shapeOf(
      multiplyShape({
        select: 'SELECT ($op1 * $op2 AS ?result) WHERE { ?s ex:p ?o }',
        prefixes: [
          q(ex('multiply'), sh('prefixes'), ex('decls')),
          q(ex('decls'), sh('declare'), ex('d1')),
          q(ex('d1'), sh('prefix'), literal('ex')),
          q(ex('d1'), sh('namespace'), literal(EX, `${XSD}anyURI`)),
        ],
      }),
    );
    const declared = graph.sparqlFunctions?.[0];
    expect(declared?.query).toBe(
      `PREFIX ex: <${EX}>\nSELECT ($op1 * $op2 AS ?result) WHERE { ?s ex:p ?o }`,
    );
    expect(declared?.problem).toBeUndefined();
  });

  it('lists two declarations in IRI order and keeps both parameter lists out of the shapes', () => {
    const second = ex('add');
    const secondParameter = blankFrom('add', 'op1');
    const graph = shapeOf([
      ...multiplyShape({ parameters: [] }),
      q(second, iri(`${RDF}type`), sh('SPARQLFunction')),
      q(second, sh('parameter'), secondParameter),
      q(secondParameter, sh('path'), ex('op1')),
      q(second, sh('ask'), literal('ASK { $op1 ?p ?o }')),
    ]);
    expect(graph.sparqlFunctions?.map((fn) => fn.id)).toEqual([`${EX}add`, MULTIPLY]);
    expect(graph.shapes).toEqual([]);
  });

  it('calls an ASK function with its arguments pre-bound and answers an xsd:boolean term', () => {
    const graph = shapeOf(
      multiplyShape({
        select: null,
        asks: ['ASK { $op1 ?p ?o }'],
        parameters: [{ name: 'op1' }],
        returnType: null,
      }),
    );
    const functions = graph.sparqlFunctions ?? [];
    const data: Quad[] = [q(ex('alice'), ex('knows'), ex('bob'))];
    const { port, calls } = scriptedQueryPort({ ok: true, kind: 'ask', boolean: true });
    expect(callSparqlFunction(functions, MULTIPLY, [OP1], { queryPort: port, data })).toEqual({
      ok: true,
      kind: 'term',
      term: literal('true', `${XSD}boolean`),
    });
    expect(calls).toEqual([{ query: 'ASK { $op1 ?p ?o }', data, bindings: { op1: OP1 } }]);

    const { port: falsePort } = scriptedQueryPort({ ok: true, kind: 'ask', boolean: false });
    expect(callSparqlFunction(functions, MULTIPLY, [OP1], { queryPort: falsePort, data })).toEqual({
      ok: true,
      kind: 'term',
      term: literal('false', `${XSD}boolean`),
    });
  });

  it('calls a SELECT function and answers the first solution of its single result variable', () => {
    const graph = shapeOf(multiplyShape());
    const data: Quad[] = [];
    const first = literal('56', `${XSD}integer`);
    const { port, calls } = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{ result: first }, { result: literal('64', `${XSD}integer`) }],
    });
    expect(
      callSparqlFunction(graph.sparqlFunctions ?? [], MULTIPLY, [OP1, OP2], {
        queryPort: port,
        data,
      }),
    ).toEqual({ ok: true, kind: 'term', term: first });
    expect(calls).toEqual([{ query: SELECT_QUERY, data, bindings: { op1: OP1, op2: OP2 } }]);
  });

  it('answers no result when a mandatory parameter is missing and binds only the supplied ones', () => {
    const graph = shapeOf(
      multiplyShape({ parameters: [{ name: 'op1' }, { name: 'op2', optional: true }] }),
    );
    const functions = graph.sparqlFunctions ?? [];
    const { port, calls } = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{ result: OP1 }],
    });
    expect(callSparqlFunction(functions, MULTIPLY, [], { queryPort: port, data: [] })).toEqual({
      ok: true,
      kind: 'none',
    });
    expect(calls).toEqual([]);
    expect(callSparqlFunction(functions, MULTIPLY, [OP1], { queryPort: port, data: [] })).toEqual({
      ok: true,
      kind: 'term',
      term: OP1,
    });
    expect(calls[0]?.bindings).toEqual({ op1: OP1 });
    expect(
      callSparqlFunction(functions, MULTIPLY, [OP1, OP2, OP1], { queryPort: port, data: [] }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} was called with 3 arguments but declares 2`,
    });
  });

  it('names an undeclared function, a missing port and a refusal', () => {
    const functions = shapeOf(multiplyShape()).sparqlFunctions ?? [];
    expect(callSparqlFunction(functions, `${EX}nope`, [OP1], { data: [] })).toEqual({
      ok: false,
      detail: `the SPARQL function ${EX}nope is not declared in the shapes graph`,
    });
    expect(callSparqlFunction(functions, MULTIPLY, [OP1, OP2], { data: [] })).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} was not called: no SPARQL query port is bound`,
    });
    const { port } = scriptedQueryPort({
      ok: false,
      code: 'bindings',
      detail: 'the engine cannot pre-bind $op1',
    });
    expect(
      callSparqlFunction(functions, MULTIPLY, [OP1, OP2], { queryPort: port, data: [] }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} was refused (bindings): the engine cannot pre-bind $op1`,
    });
  });

  it('reports a malformed declaration as a problem rather than dropping the function', () => {
    const problemOf = (lines: readonly Quad[]): string | undefined =>
      shapeOf(lines).sparqlFunctions?.[0]?.problem;
    expect(problemOf(multiplyShape({ select: null }))).toBe(
      `the SPARQL function ${MULTIPLY} has no sh:ask or sh:select`,
    );
    expect(problemOf(multiplyShape({ asks: ['ASK { $op1 ?p ?o }'] }))).toBe(
      `the SPARQL function ${MULTIPLY} has more than one sh:ask or sh:select`,
    );
    expect(
      problemOf(
        multiplyShape({
          select: null,
          selects: ['SELECT ?result WHERE {}', 'SELECT ?result WHERE { ?s ?p ?o }'],
        }),
      ),
    ).toBe(`the SPARQL function ${MULTIPLY} has more than one sh:ask or sh:select`);
    expect(problemOf(multiplyShape({ select: null, selects: [ex('query')] }))).toBe(
      `the sh:select of the SPARQL function ${MULTIPLY} is not a literal`,
    );
    expect(problemOf(multiplyShape({ select: 'SELECT * WHERE { ?s ?p ?o }' }))).toBe(
      `the sh:select of the SPARQL function ${MULTIPLY} uses SELECT *`,
    );
    expect(problemOf(multiplyShape({ select: 'SELECT DISTINCT * WHERE { ?s ?p ?o }' }))).toBe(
      `the sh:select of the SPARQL function ${MULTIPLY} uses SELECT *`,
    );
    expect(
      problemOf(multiplyShape({ select: 'SELECT ?result WHERE { ?s ?p ?o MINUS { ?s ?p ?o } }' })),
    ).toBe('the query contains a MINUS clause');
    expect(
      problemOf(multiplyShape({ returnTypes: [iri(`${XSD}integer`), iri(`${XSD}decimal`)] })),
    ).toBe(`the SPARQL function ${MULTIPLY} has more than one sh:returnType`);
    expect(problemOf(multiplyShape({ returnType: literal('integer') }))).toBe(
      `the sh:returnType of the SPARQL function ${MULTIPLY} is not an IRI`,
    );
    expect(
      problemOf(multiplyShape({ parameters: [{ name: 'op1' }, { name: 'op1', id: 'second' }] })),
    ).toBe(`two parameters of the SPARQL function ${MULTIPLY} use the name op1`);
    const badPrefixes = multiplyShape({
      select: 'SELECT ?result WHERE { ?s ex:p ?o }',
      prefixes: [
        q(ex('multiply'), sh('prefixes'), ex('decls')),
        q(ex('decls'), sh('declare'), ex('d1')),
        q(ex('d1'), sh('namespace'), literal(EX, `${XSD}anyURI`)),
      ],
    });
    expect(problemOf(badPrefixes)).toBe('a prefix declaration has no literal sh:prefix');
    // The raw query is kept beside the problem, so a host reading the declaration sees what the
    // declaration stated rather than an empty string.
    expect(shapeOf(badPrefixes).sparqlFunctions?.[0]?.query).toBe(
      'SELECT ?result WHERE { ?s ex:p ?o }',
    );
    const malformed = shapeOf(multiplyShape({ select: null }));
    const { port, calls } = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{ result: OP1 }],
    });
    expect(
      callSparqlFunction(malformed.sparqlFunctions ?? [], MULTIPLY, [OP1, OP2], {
        queryPort: port,
        data: [],
      }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} was not called: the SPARQL function ${MULTIPLY} has no sh:ask or sh:select`,
    });
    expect(calls).toEqual([]);
  });

  it('refuses an answer of the wrong kind, two result variables and an unbound result', () => {
    const functions = shapeOf(multiplyShape()).sparqlFunctions ?? [];
    const ask = scriptedQueryPort({ ok: true, kind: 'ask', boolean: true }).port;
    expect(
      callSparqlFunction(functions, MULTIPLY, [OP1, OP2], { queryPort: ask, data: [] }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} was answered with a ask result rather than a SELECT result`,
    });
    const two = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result', 'other'],
      rows: [{ result: OP1, other: OP2 }],
    }).port;
    expect(
      callSparqlFunction(functions, MULTIPLY, [OP1, OP2], { queryPort: two, data: [] }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} returned 2 result variables rather than one`,
    });
    const unbound = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{}],
    }).port;
    expect(
      callSparqlFunction(functions, MULTIPLY, [OP1, OP2], { queryPort: unbound, data: [] }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} did not bind its result variable result`,
    });
    const empty = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [],
    }).port;
    expect(
      callSparqlFunction(functions, MULTIPLY, [OP1, OP2], { queryPort: empty, data: [] }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} did not bind its result variable result`,
    });

    const askGraph = shapeOf(
      multiplyShape({
        select: null,
        asks: ['ASK { $op1 ?p ?o }'],
        parameters: [{ name: 'op1' }],
        returnType: null,
      }),
    );
    const select = scriptedQueryPort({
      ok: true,
      kind: 'select',
      variables: ['result'],
      rows: [{ result: OP1 }],
    }).port;
    expect(
      callSparqlFunction(askGraph.sparqlFunctions ?? [], MULTIPLY, [OP1], {
        queryPort: select,
        data: [],
      }),
    ).toEqual({
      ok: false,
      detail: `the SPARQL function ${MULTIPLY} was answered with a select result rather than an ASK result`,
    });
  });

  it('leaves a blank node sh:SPARQLFunction out of the table and says so in ignored', () => {
    const node = blankFrom('multiply', 'node');
    const parameter = blankFrom('multiply', 'op1');
    const graph = shapeOf([
      q(node, iri(`${RDF}type`), sh('SPARQLFunction')),
      q(node, sh('parameter'), parameter),
      q(parameter, sh('path'), ex('op1')),
      q(node, sh('ask'), literal('ASK { $op1 ?p ?o }')),
    ]);
    expect(graph.sparqlFunctions).toBeUndefined();
    expect(graph.shapes).toEqual([]);
    expect(graph.ignored).toEqual(['sh:SPARQLFunction (a blank node declares no function)']);
  });
});
