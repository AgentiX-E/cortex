import { describe, expect, it } from 'vitest';

import {
  compareReports,
  iri,
  literal,
  predicatePath,
  readShapesGraph,
  renderSparqlPath,
  validateShapes,
} from '../index.js';
import type {
  Quad,
  QueryOutcome,
  QueryPort,
  QueryRequest,
  QueryRow,
  ShapesGraph,
  Term,
} from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });

function shape(lines: readonly Quad[]): ShapesGraph {
  return readShapesGraph(lines);
}

function selectOf(rows: readonly QueryRow[]): QueryOutcome {
  return { ok: true, kind: 'select', variables: Object.keys(rows[0] ?? {}), rows };
}

function recording(handler: (request: QueryRequest) => QueryOutcome): {
  readonly port: QueryPort;
  readonly seen: QueryRequest[];
} {
  const seen: QueryRequest[] = [];
  const port: QueryPort = (request) => {
    seen.push(request);
    return handler(request);
  };
  return { port, seen };
}

function nodeShapeWithSparql(
  select: string,
  extra: readonly Quad[] = [],
  target: Term = ex('alice'),
): Quad[] {
  return [
    q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
    q(ex('S'), sh('targetNode'), target),
    q(ex('S'), sh('sparql'), ex('c1')),
    q(ex('c1'), sh('select'), literal(select)),
    ...extra,
  ];
}

describe('sh:sparql constraints', () => {
  it('maps SELECT rows to focus, path, value and message while pre-binding ?this', () => {
    const graph = shape(
      nodeShapeWithSparql('SELECT ?this ?path ?value ?message WHERE { ?this ?p ?value }', [
        q(ex('S'), sh('severity'), sh('Warning')),
        q(ex('c1'), sh('message'), literal('bad {?value} at {$this}')),
      ]),
    );
    const { port, seen } = recording(() =>
      selectOf([
        {
          this: ex('alice'),
          path: ex('label'),
          value: literal('Spain'),
          message: literal('row message'),
        },
        { this: ex('alice'), value: ex('bob'), unbound: ex('x') },
      ]),
    );
    const report = validateShapes([q(ex('alice'), ex('p'), ex('o'))], graph, { queryPort: port });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bindings).toEqual({ this: ex('alice') });
    expect(seen[0]?.maxRows).toBe(50_000);
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(2);
    const first = report.results.find((r) => r.message === 'row message');
    expect(first).toMatchObject({
      focusNode: ex('alice'),
      resultPath: `${EX}label`,
      value: literal('Spain'),
      sourceConstraintComponent: 'sh:SPARQLConstraintComponent',
      sourceShape: expect.stringContaining('S'),
      severity: 'Warning',
    });
    const second = report.results.find((r) => r.message !== 'row message');
    expect(second?.message).toBe('bad https://example.test/bob at https://example.test/alice');
    expect(second?.value).toEqual(ex('bob'));
    expect(second?.resultPath).toBeUndefined();
  });

  it('templates unbound placeholders unchanged and falls back to the shape message', () => {
    const graph = shape(
      nodeShapeWithSparql('SELECT $this WHERE {}', [
        q(ex('c1'), sh('message'), literal('missing {$value} and {?this}')),
        q(ex('S'), sh('message'), literal('shape message')),
      ]),
    );
    const { port } = recording(() => selectOf([{ this: ex('alice') }]));
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.results[0]?.message).toBe('missing {$value} and https://example.test/alice');
    // And with no constraint message, the shape's message is used.
    const graph2 = shape(
      nodeShapeWithSparql('SELECT $this WHERE {}', [
        q(ex('S'), sh('message'), literal('shape message')),
      ]),
    );
    const { port: port2 } = recording(() => selectOf([{ this: ex('alice') }]));
    expect(validateShapes([], graph2, { queryPort: port2 }).results[0]?.message).toBe(
      'shape message',
    );
  });

  it('reports a failure for a row binding failure=true and drops that row', () => {
    const graph = shape(nodeShapeWithSparql('SELECT ?this ?failure WHERE {}'));
    const { port } = recording(() =>
      selectOf([
        { this: ex('alice'), failure: literal('true', `${XSD}boolean`) },
        { this: ex('alice'), value: ex('v') },
      ]),
    );
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.results).toHaveLength(1);
    expect(report.conforms).toBe(false);
    expect(report.failures?.[0]).toContain('reported a failure for');
  });

  it('uses the focus node as value for node shapes and omits it on property shapes', () => {
    const node = shape(nodeShapeWithSparql('SELECT ?this WHERE {}'));
    const { port } = recording(() => selectOf([{ this: ex('alice') }]));
    expect(validateShapes([], node, { queryPort: port }).results[0]?.value).toEqual(ex('alice'));

    const property = shape([
      q(ex('P'), iri(`${RDF}type`), sh('PropertyShape')),
      q(ex('P'), sh('targetNode'), ex('alice')),
      q(ex('P'), sh('path'), ex('name')),
      q(ex('P'), sh('sparql'), ex('c1')),
      q(ex('c1'), sh('select'), literal('SELECT ?this WHERE { }')),
    ]);
    const { port: port2 } = recording(() => selectOf([{ this: ex('alice') }]));
    const result = validateShapes([], property, { queryPort: port2 }).results[0];
    expect(result?.resultPath).toBe(`${EX}name`);
    expect(result?.value).toBeUndefined();
  });

  it('substitutes $PATH with SPARQL property path surface syntax', () => {
    const graph = shape([
      q(ex('P'), iri(`${RDF}type`), sh('PropertyShape')),
      q(ex('P'), sh('targetNode'), ex('alice')),
      q(ex('P'), sh('path'), ex('name')),
      q(ex('P'), sh('sparql'), ex('c1')),
      q(ex('c1'), sh('select'), literal('SELECT $this WHERE { $this $PATH ?value . }')),
    ]);
    const { port, seen } = recording(() => selectOf([]));
    validateShapes([], graph, { queryPort: port });
    expect(seen[0]?.query).toContain('$this <https://example.test/name> ?value .');
  });

  it('renders every path constructor as SPARQL path syntax', () => {
    const p = predicatePath(`${EX}name`);
    expect(renderSparqlPath(p)).toBe(`<${EX}name>`);
    expect(renderSparqlPath({ kind: 'inverse', path: p })).toBe(`^<${EX}name>`);
    expect(renderSparqlPath({ kind: 'sequence', paths: [p, predicatePath(`${EX}q`)] })).toBe(
      `<${EX}name>/<${EX}q>`,
    );
    expect(renderSparqlPath({ kind: 'alternative', paths: [p, predicatePath(`${EX}q`)] })).toBe(
      `<${EX}name>|<${EX}q>`,
    );
    expect(renderSparqlPath({ kind: 'zeroOrMore', path: p })).toBe(`<${EX}name>*`);
    expect(renderSparqlPath({ kind: 'oneOrMore', path: p })).toBe(`<${EX}name>+`);
    expect(renderSparqlPath({ kind: 'zeroOrOne', path: p })).toBe(`<${EX}name>?`);
    // Composite inner paths are parenthesised before a postfix or infix operator.
    const seq: Parameters<typeof renderSparqlPath>[0] = {
      kind: 'sequence',
      paths: [p, predicatePath(`${EX}q`)],
    };
    expect(renderSparqlPath({ kind: 'inverse', path: seq })).toBe(`^(<${EX}name>/<${EX}q>)`);
    expect(renderSparqlPath({ kind: 'sequence', paths: [{ kind: 'inverse', path: p }, p] })).toBe(
      `(^<${EX}name>)/<${EX}name>`,
    );
  });

  it('fails when a node shape uses $PATH', () => {
    const graph = shape(nodeShapeWithSparql('SELECT $this WHERE { $this $PATH ?v }'));
    const { port } = recording(() => selectOf([]));
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:sparql on I<${EX}S>: the query uses $PATH but the shape has no path`,
    ]);
  });

  it('reports refusals, wrong answer forms and a missing port as failures', () => {
    const graph = shape(nodeShapeWithSparql('SELECT ?this WHERE {}'));
    const cases: readonly [QueryOutcome, string][] = [
      [{ ok: false, code: 'syntax', detail: 'bad query' }, 'refused (syntax): bad query'],
      [{ ok: false, code: 'bindings', detail: 'no binding' }, 'refused (bindings): no binding'],
      [{ ok: true, kind: 'ask', boolean: true }, 'returned ask rather than SELECT'],
      [{ ok: true, kind: 'construct', quads: [] }, 'returned construct rather than SELECT'],
    ];
    for (const [outcome, fragment] of cases) {
      const { port } = recording(() => outcome);
      const report = validateShapes([], graph, { queryPort: port });
      expect(report.conforms).toBe(false);
      expect(report.failures?.[0]).toContain(fragment);
    }
    const report = validateShapes([], graph);
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      `sh:sparql on I<${EX}S> was not evaluated: no query port is bound`,
    ]);
  });

  it('deduplicates one missing-port failure over several focus nodes', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('a')),
      q(ex('S'), sh('targetNode'), ex('b')),
      q(ex('S'), sh('sparql'), ex('c1')),
      q(ex('c1'), sh('select'), literal('SELECT ?this WHERE {}')),
    ]);
    const report = validateShapes([], graph);
    expect(report.failures).toHaveLength(1);
  });

  it('records read-time problems: missing, duplicate or non-literal sh:select, and skips deactivated constraints', () => {
    const missing = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('a')),
      q(ex('S'), sh('sparql'), ex('c1')),
      q(ex('c1'), sh('message'), literal('m')),
    ]);
    const reportMissing = validateShapes([], missing);
    expect(reportMissing.failures?.[0]).toContain('has no sh:select');

    const duplicate = shape([
      ...nodeShapeWithSparql('SELECT ?this WHERE {}'),
      q(ex('c1'), sh('select'), literal('SELECT ?this WHERE { ?this ?p ?o }')),
    ]);
    expect(validateShapes([], duplicate).failures?.[0]).toContain('more than one sh:select');

    const nonLiteral = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('a')),
      q(ex('S'), sh('sparql'), ex('c1')),
      q(ex('c1'), sh('select'), ex('notLiteral')),
    ]);
    expect(validateShapes([], nonLiteral).failures?.[0]).toContain('sh:select is not a literal');

    const deactivated = shape([
      ...nodeShapeWithSparql('SELECT ?this WHERE {}'),
      q(ex('c1'), sh('deactivated'), literal('true', `${XSD}boolean`)),
    ]);
    const { port, seen } = recording(() => selectOf([]));
    const reportDeactivated = validateShapes([], deactivated, { queryPort: port });
    expect(reportDeactivated.conforms).toBe(true);
    expect(reportDeactivated.failures).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it('ignores a literal sh:sparql value and still evaluates sibling constraints', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('a')),
      q(ex('S'), sh('sparql'), literal('nope')),
    ]);
    expect(graph.ignored).toEqual(['sh:sparql (value is not a node)']);
    const { port, seen } = recording(() => selectOf([]));
    expect(validateShapes([], graph, { queryPort: port }).conforms).toBe(true);
    expect(seen).toHaveLength(0);
  });

  it('collects prefixes along sh:prefixes and owl:imports* and prepends them sorted', () => {
    const graph = shape(
      nodeShapeWithSparql('SELECT ?this WHERE { ?this ex:p ?o }', [
        q(ex('S'), sh('sparql'), ex('c2')),
        q(ex('c2'), sh('select'), literal('SELECT ?this WHERE { ?this ex:p ?o }')),
        q(ex('c2'), sh('prefixes'), ex('ont')),
        q(ex('ont'), iri(`${OWL}imports`), ex('other')),
        q(ex('ont'), sh('declare'), ex('d2')),
        q(ex('d2'), sh('prefix'), literal('ex')),
        q(ex('d2'), sh('namespace'), literal(`${EX}`, `${XSD}anyURI`)),
        q(ex('other'), sh('declare'), ex('d1')),
        q(ex('d1'), sh('prefix'), literal('a')),
        q(ex('d1'), sh('namespace'), ex('ns-a')),
        q(ex('other'), iri(`${OWL}imports`), ex('ont')),
      ]),
    );
    const { port, seen } = recording(() => selectOf([{ this: ex('alice') }]));
    validateShapes([], graph, { queryPort: port });
    expect(seen).toHaveLength(2);
    const prefixed = seen.find((request) => request.query.startsWith('PREFIX'))?.query ?? '';
    expect(prefixed.startsWith(`PREFIX a: <${EX}ns-a>\nPREFIX ex: <${EX}>\n`)).toBe(true);
    // A namespace may also be an IRI instead of an xsd:anyURI literal.
    const graphIri = shape(
      nodeShapeWithSparql('SELECT ?this WHERE {}', [
        q(ex('S'), sh('sparql'), ex('c2')),
        q(ex('c2'), sh('select'), literal('SELECT ?this WHERE {}')),
        q(ex('c2'), sh('prefixes'), ex('ont')),
        q(ex('ont'), sh('declare'), ex('d1')),
        q(ex('d1'), sh('prefix'), literal('ex')),
        q(ex('d1'), sh('namespace'), ex('ns')),
      ]),
    );
    const { port: port4, seen: seen4 } = recording(() => selectOf([]));
    validateShapes([], graphIri, { queryPort: port4 });
    expect(seen4.some((request) => request.query.startsWith(`PREFIX ex: <${EX}ns>\n`))).toBe(true);
  });

  it('reports bad prefix declarations as named problems', () => {
    function problemOf(declarations: readonly Quad[]): string | undefined {
      const g = shape(
        nodeShapeWithSparql('SELECT ?this WHERE {}', [
          q(ex('S'), sh('sparql'), ex('c2')),
          q(ex('c2'), sh('select'), literal('SELECT ?this WHERE {}')),
          q(ex('c2'), sh('prefixes'), ex('ont')),
          ...declarations,
        ]),
      );
      return validateShapes([], g, { queryPort: () => selectOf([]) }).failures?.[0];
    }
    const decl = (prefix: Term, ns: Term): Quad[] => [
      q(ex('ont'), sh('declare'), ex('d1')),
      q(ex('d1'), sh('prefix'), prefix),
      q(ex('d1'), sh('namespace'), ns),
    ];
    expect(problemOf([q(ex('ont'), sh('declare'), ex('d1'))])).toContain(
      'has no literal sh:prefix',
    );
    expect(
      problemOf([q(ex('ont'), sh('declare'), ex('d1')), q(ex('d1'), sh('prefix'), literal('ex'))]),
    ).toContain('has no sh:namespace');
    expect(problemOf(decl(literal('1bad'), literal(`${EX}`)))).toContain('not a valid prefix');
    expect(problemOf(decl(literal('ex'), literal('has space')))).toContain('is not an IRI');
    expect(problemOf(decl(literal('ex'), literal('')))).toContain('is not an IRI');
    expect(
      problemOf([
        ...decl(literal('ex'), literal(`${EX}`)),
        q(ex('ont'), sh('declare'), ex('d2')),
        q(ex('d2'), sh('prefix'), literal('ex')),
        q(ex('d2'), sh('namespace'), literal(`${EX}other`)),
      ]),
    ).toContain('declared with two namespaces');
    // The same prefix with the same namespace twice is not a conflict.
    expect(
      problemOf([
        ...decl(literal('ex'), literal(`${EX}`)),
        q(ex('ont'), sh('declare'), ex('d2')),
        q(ex('d2'), sh('prefix'), literal('ex')),
        q(ex('d2'), sh('namespace'), literal(`${EX}`)),
      ]),
    ).toBeUndefined();
  });

  it('rejects the query forms SHACL-SPARQL forbids and ignores them inside literals or comments', () => {
    const problem = (select: string): string | undefined => {
      const g = shape(nodeShapeWithSparql(select));
      return validateShapes([], g, { queryPort: () => selectOf([]) }).failures?.[0];
    };
    expect(problem('SELECT ?this WHERE { ?this ?p ?o MINUS { ?this ?q ?o } }')).toContain('MINUS');
    expect(problem('SELECT ?this WHERE { SERVICE <http://x> { ?this ?p ?o } }')).toContain(
      'SERVICE',
    );
    expect(problem('SELECT ?this WHERE { VALUES ?this { <http://x> } }')).toContain('VALUES');
    expect(problem('SELECT ?this WHERE { ?this ?p ?o } ORDER BY ?this # MINUS\n')).toBeUndefined();
    expect(problem('SELECT ?this WHERE { BIND(?x AS ?this) }')).toContain('AS');
    expect(problem('SELECT ?this WHERE { GRAPH $shapesGraph { ?s ?p ?o } }')).toContain(
      'shapesGraph',
    );
    expect(problem('SELECT ?this WHERE { ?this ?p ?currentShape }')).toContain('currentShape');
    // Words inside string literals, IRI refs, long strings and comments are not clauses.
    expect(problem('SELECT ?this WHERE { ?this ?p \'VALUES\' ; ?q "MINUS" }')).toBeUndefined();
    expect(problem('SELECT ?this WHERE { ?this ?p "a \\"VALUES\\" b" }')).toBeUndefined();
    expect(problem('SELECT ?this WHERE { ?this ?p """SERVICE""" }')).toBeUndefined();
    expect(problem("SELECT ?this WHERE { ?this ?p '''VALUES''' }")).toBeUndefined();
    expect(problem(`SELECT ?this WHERE { ?this ?p <${EX}VALUES> }`)).toBeUndefined();
    expect(problem('SELECT ?this WHERE { FILTER(?this < 3) }')).toBeUndefined();
    expect(problem('# VALUES\nSELECT ?this WHERE { ?this ?p ?o }')).toBeUndefined();
    // Appendix A: every subquery must return the pre-bound variable. `SELECT *` states no
    // projection to check, and a subquery without `$this` would evaluate without the binding.
    expect(problem('SELECT ?this WHERE { { SELECT * WHERE { ?this ?p ?o } } }')).toContain(
      'subquery does not return the pre-bound variable this',
    );
    expect(problem('SELECT ?this WHERE { { SELECT ?other WHERE { ?other ?p ?o } } }')).toContain(
      'subquery does not return the pre-bound variable this',
    );
    expect(
      problem('SELECT ?this WHERE { { SELECT $this WHERE { ?this ?p ?o } } }'),
    ).toBeUndefined();
    expect(
      problem('SELECT ?this WHERE { { SELECT DISTINCT ?this WHERE { ?this ?p ?o } } }'),
    ).toBeUndefined();
    // A nested query written inside a string is not a subquery.
    expect(
      problem('SELECT ?this WHERE { ?this ?p "SELECT ?x WHERE { ?x ?y ?z }" }'),
    ).toBeUndefined();
    // A subquery with no group at all still states a projection; one that omits `this` is refused.
    expect(problem('SELECT ?this WHERE { { SELECT $other } }')).toContain(
      'subquery does not return the pre-bound variable this',
    );
    // An unterminated long string is masked to the end of the query, not read as clauses.
    expect(problem('SELECT ?this WHERE { ?this ?p """SERVICE')).toBeUndefined();
  });

  it('keeps one failure when several focus nodes hit the same read-time problem', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('a')),
      q(ex('S'), sh('targetNode'), ex('b')),
      q(ex('S'), sh('sparql'), ex('c1')),
      q(ex('c1'), sh('message'), literal('no select here')),
    ]);
    const report = validateShapes([], graph);
    expect(report.failures).toEqual([
      `sh:sparql on I<${EX}S>: the SPARQL-based constraint has no sh:select`,
    ]);
  });

  it('formats message templates over blank, literal and triple terms', () => {
    const graph = shape(
      nodeShapeWithSparql('SELECT ?this WHERE {}', [
        q(ex('c1'), sh('message'), literal('{?b} {?l} {?t}')),
      ]),
    );
    const { port } = recording(() =>
      selectOf([
        {
          this: ex('alice'),
          b: { kind: 'blank', label: 'x' },
          l: literal('lit'),
          t: { kind: 'triple', subject: ex('s'), predicate: iri(`${EX}p`), object: ex('o') },
        },
      ]),
    );
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.results[0]?.message).toBe(
      '_:x lit https://example.test/s https://example.test/p https://example.test/o',
    );
  });

  it('uses the focus node when the port returns no ?this binding', () => {
    const graph = shape(nodeShapeWithSparql('SELECT ?value WHERE {}'));
    const { port } = recording(() => selectOf([{ value: ex('v') }]));
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.results[0]?.focusNode).toEqual(ex('alice'));
  });
});

describe('sh:rule and the sh:Rules regime', () => {
  const entailment = (regime: Term): Quad => q(ex('shapes'), sh('entailment'), regime);

  function ruleShape(rules: readonly Quad[], extra: readonly Quad[] = []): Quad[] {
    return [
      q(ex('R'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('R'), sh('targetNode'), ex('alice')),
      ...rules,
      ...extra,
    ];
  }

  function sparqlRule(node: string, construct: string, extra: readonly Quad[] = []): Quad[] {
    return [
      q(ex('R'), sh('rule'), ex(node)),
      q(ex(node), iri(`${RDF}type`), sh('SPARQLRule')),
      q(ex(node), sh('construct'), literal(construct)),
      ...extra,
    ];
  }

  it('infers triples before validation under sh:entailment sh:Rules', () => {
    const graph = shape([
      entailment(sh('Rules')),
      ...ruleShape(sparqlRule('r1', 'CONSTRUCT { ?this <x:derived> "yes" } WHERE { }'), [
        q(ex('R'), sh('property'), ex('P')),
        q(ex('P'), sh('path'), ex('derived')),
        q(ex('P'), sh('minCount'), literal('1', `${XSD}integer`)),
      ]),
    ]);
    const { port, seen } = recording((request) => {
      if (request.query.startsWith('PREFIX')) return { ok: true, kind: 'construct', quads: [] };
      expect(request.bindings).toEqual({ this: ex('alice') });
      return {
        ok: true,
        kind: 'construct',
        quads: [q(ex('alice'), ex('derived'), literal('yes'))],
      };
    });
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    // The rule ran twice: once adding the triple, once confirming the fixpoint.
    expect(seen.filter((r) => r.query.includes('CONSTRUCT')).length).toBe(2);
  });

  it('does not run rules without the sh:Rules entailment regime', () => {
    const graph = shape(
      ruleShape(sparqlRule('r1', 'CONSTRUCT { ?this <x:derived> "yes" } WHERE { }'), [
        q(ex('R'), sh('property'), ex('P')),
        q(ex('P'), sh('path'), ex('derived')),
        q(ex('P'), sh('minCount'), literal('1', `${XSD}integer`)),
      ]),
    );
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    const report = validateShapes([], graph, { queryPort: port });
    expect(seen).toHaveLength(0);
    expect(report.conforms).toBe(false);
  });

  it('orders rules by sh:order and makes earlier orders visible to later ones', () => {
    const graph = shape([
      entailment(sh('Rules')),
      q(ex('A'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('A'), sh('targetNode'), ex('alice')),
      q(ex('A'), sh('rule'), ex('rA')),
      q(ex('rA'), iri(`${RDF}type`), sh('SPARQLRule')),
      q(ex('rA'), sh('order'), literal('2', `${XSD}integer`)),
      q(ex('rA'), sh('construct'), literal('CONSTRUCT { <x:second> <x:p> 1 } WHERE { }')),
      q(ex('B'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('B'), sh('targetNode'), ex('alice')),
      q(ex('B'), sh('rule'), ex('rB')),
      q(ex('rB'), iri(`${RDF}type`), sh('SPARQLRule')),
      q(ex('rB'), sh('order'), literal('1', `${XSD}integer`)),
      q(ex('rB'), sh('construct'), literal('CONSTRUCT { <x:first> <x:p> 1 } WHERE { }')),
    ]);
    const seen: QueryRequest[] = [];
    const port: QueryPort = (request) => {
      seen.push(request);
      if (request.query.includes('x:first')) {
        return { ok: true, kind: 'construct', quads: [q(ex('first'), ex('p'), literal('1'))] };
      }
      return { ok: true, kind: 'construct', quads: [] };
    };
    validateShapes([], graph, { queryPort: port });
    expect(seen[0]?.query).toContain('x:first');
    const second = seen.find((request) => request.query.includes('x:second'));
    expect(second).toBeDefined();
    // The order-2 rule sees the triple inferred by order 1 in its data graph.
    expect(second?.data).toContainEqual(q(ex('first'), ex('p'), literal('1')));
  });

  it('honours sh:condition, deactivated rules and shape rule ordering', () => {
    const graph = shape([
      entailment(sh('Rules')),
      ...ruleShape(
        sparqlRule('r1', 'CONSTRUCT { ?this <x:out> 1 } WHERE { }', [
          q(ex('r1'), sh('condition'), ex('Cond')),
          q(ex('Cond'), sh('targetNode'), ex('nobody')),
          q(ex('Cond'), sh('property'), ex('CP')),
          q(ex('CP'), sh('path'), ex('required')),
          q(ex('CP'), sh('minCount'), literal('1', `${XSD}integer`)),
        ]),
      ),
    ]);
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    validateShapes([], graph, { queryPort: port });
    // The focus node has no `ex:required`, so the condition fails and the rule never runs.
    expect(seen.filter((r) => r.query.includes('CONSTRUCT'))).toHaveLength(0);

    const deactivated = shape([
      entailment(sh('Rules')),
      ...ruleShape(
        sparqlRule('r1', 'CONSTRUCT { ?this <x:out> 1 } WHERE { }', [
          q(ex('r1'), sh('deactivated'), literal('true', `${XSD}boolean`)),
        ]),
      ),
    ]);
    const { port: port2, seen: seen2 } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [],
    }));
    validateShapes([], deactivated, { queryPort: port2 });
    expect(seen2).toHaveLength(0);
  });

  it('reports rule problems: unknown type, missing construct, bad query, missing port', () => {
    const cases: readonly [readonly Quad[], string][] = [
      [
        [q(ex('R'), sh('rule'), ex('r')), q(ex('r'), iri(`${RDF}type`), ex('UnknownRule'))],
        'the rule has no supported rule type',
      ],
      [[q(ex('R'), sh('rule'), ex('r'))], 'the rule has no supported rule type (no rdf:type)'],
      [
        [q(ex('R'), sh('rule'), ex('r')), q(ex('r'), iri(`${RDF}type`), sh('SPARQLRule'))],
        'needs exactly one literal sh:construct',
      ],
      [
        [
          q(ex('R'), sh('rule'), ex('r')),
          q(ex('r'), iri(`${RDF}type`), sh('SPARQLRule')),
          q(ex('r'), sh('construct'), literal('CONSTRUCT { } WHERE { } MINUS { }')),
        ],
        'MINUS',
      ],
    ];
    for (const [ruleQuads, fragment] of cases) {
      const graph = shape([entailment(sh('Rules')), ...ruleShape(ruleQuads)]);
      const { port } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
      const report = validateShapes([], graph, { queryPort: port });
      expect(report.conforms).toBe(false);
      expect(report.failures?.join('\n')).toContain(fragment);
    }
    const graph = shape([
      entailment(sh('Rules')),
      ...ruleShape(sparqlRule('r1', 'CONSTRUCT { ?this <x:out> 1 } WHERE { }')),
    ]);
    const report = validateShapes([], graph);
    expect(report.failures).toEqual([
      `sh:rule on I<${EX}R> was not executed: no query port is bound`,
    ]);
    // A literal sh:rule value is counted as unread, never silently used.
    const malformed = shape([
      q(ex('R'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('R'), sh('rule'), literal('no')),
    ]);
    expect(malformed.ignored).toEqual(['sh:rule (value is not a node)']);
    const { port: p } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    expect(validateShapes([], malformed, { queryPort: p }).conforms).toBe(true);
  });

  it('reports a refused rule query, a non-CONSTRUCT answer and a bad prefix', () => {
    const refused = shape([
      entailment(sh('Rules')),
      ...ruleShape(sparqlRule('r1', 'CONSTRUCT { ?this <x:out> 1 } WHERE { }')),
    ]);
    const { port } = recording(() => ({ ok: false, code: 'syntax', detail: 'bad' }));
    expect(validateShapes([], refused, { queryPort: port }).failures?.[0]).toContain(
      'was refused (syntax): bad',
    );
    const { port: askPort } = recording(() => ({ ok: true, kind: 'ask', boolean: true }));
    expect(validateShapes([], refused, { queryPort: askPort }).failures?.[0]).toContain(
      'returned ask rather than CONSTRUCT',
    );
    const badPrefix = shape([
      entailment(sh('Rules')),
      ...ruleShape(
        sparqlRule('r1', 'CONSTRUCT { ?this <x:out> 1 } WHERE { }', [
          q(ex('r1'), sh('prefixes'), ex('ont')),
          q(ex('ont'), sh('declare'), ex('d')),
          q(ex('d'), sh('prefix'), literal('ex')),
          q(ex('d'), sh('namespace'), literal('bad space')),
        ]),
      ),
    ]);
    expect(validateShapes([], badPrefix, { queryPort: port }).failures?.[0]).toContain(
      'is not an IRI',
    );
  });

  it('deduplicates identical inferred triples and stops at the fixpoint', () => {
    const graph = shape([
      entailment(sh('Rules')),
      ...ruleShape(sparqlRule('r1', 'CONSTRUCT { ?this <x:out> 1 } WHERE { }')),
    ]);
    let calls = 0;
    const { port } = recording(() => {
      calls += 1;
      return { ok: true, kind: 'construct', quads: [q(ex('alice'), ex('out'), literal('1'))] };
    });
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.conforms).toBe(true);
    expect(calls).toBe(2);
  });

  it('reports a non-terminating rule set as a failure after the pass cap', () => {
    const graph = shape([
      entailment(sh('Rules')),
      ...ruleShape(sparqlRule('r1', 'CONSTRUCT { ?this <x:out> ?n } WHERE { }')),
    ]);
    let counter = 0;
    const { port } = recording(() => {
      counter += 1;
      return {
        ok: true,
        kind: 'construct',
        quads: [q(ex('alice'), ex('out'), literal(String(counter)))],
      };
    });
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.conforms).toBe(false);
    expect(report.failures?.join('\n')).toContain('did not reach a fixpoint within 32 passes');
  });

  it('runs SPARQL rules with declared prefixes and skips shapes without targets', () => {
    const graph = shape([
      entailment(sh('Rules')),
      ...ruleShape(
        sparqlRule('r1', 'CONSTRUCT { ?this ex:out 1 } WHERE { }', [
          q(ex('r1'), sh('prefixes'), ex('ont')),
          q(ex('ont'), sh('declare'), ex('d')),
          q(ex('d'), sh('prefix'), literal('ex')),
          q(ex('d'), sh('namespace'), literal(`${EX}`)),
        ]),
      ),
      // A rule on a shape with no target never runs.
      q(ex('Untargeted'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('Untargeted'), sh('rule'), ex('r2')),
      q(ex('r2'), iri(`${RDF}type`), sh('SPARQLRule')),
      q(ex('r2'), sh('construct'), literal('CONSTRUCT { <x:never> <x:p> 1 } WHERE { }')),
    ]);
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    validateShapes([], graph, { queryPort: port });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((request) => !request.query.includes('x:never'))).toBe(true);
    expect(seen[0]?.query.startsWith(`PREFIX ex: <${EX}>\n`)).toBe(true);
  });
});

describe('custom constraint components and self-referencing constraints', () => {
  it('evaluates a custom ASK component with its parameter pre-bound', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('ok')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('v1')),
      q(ex('v1'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v1'), sh('ask'), literal('ASK { FILTER ($value = $tag) }')),
      q(ex('v1'), sh('message'), literal('value {?value} is not {?tag}')),
    ]);
    expect(graph.ignored).toEqual([]);
    const { port, seen } = recording(() => ({ ok: true, kind: 'ask', boolean: false }));
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.conforms).toBe(false);
    expect(report.results.map((result) => result.sourceConstraintComponent)).toEqual([`${EX}Comp`]);
    expect(report.results[0]?.value).toEqual(ex('alice'));
    expect(report.results[0]?.message).toBe('value https://example.test/alice is not ok');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bindings).toMatchObject({
      this: ex('alice'),
      value: ex('alice'),
      tag: literal('ok'),
    });
  });

  it('prefers a nodeValidator over the generic validator for node shapes', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('vAsk')),
      q(ex('vAsk'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('vAsk'), sh('ask'), literal('ASK { FILTER (false) }')),
      q(ex('Comp'), sh('nodeValidator'), ex('vSel')),
      q(ex('vSel'), iri(`${RDF}type`), sh('SPARQLSelectValidator')),
      q(ex('vSel'), sh('select'), literal('SELECT $this WHERE { $this ?p ?o }')),
    ]);
    const { port, seen } = recording(() => selectOf([{ this: ex('alice') }]));
    const report = validateShapes([], graph, { queryPort: port });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query).toContain('SELECT');
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.value).toEqual(ex('alice'));
  });

  it('selects a propertyValidator, omits absent optional parameters and substitutes $PATH', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('property'), ex('ps')),
      q(ex('ps'), sh('path'), ex('label')),
      q(ex('ps'), ex('tag'), literal('en')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('parameter'), ex('p2')),
      q(ex('p2'), sh('path'), ex('extra')),
      q(ex('p2'), sh('optional'), literal('true', `${XSD}boolean`)),
      q(ex('Comp'), sh('propertyValidator'), ex('vSel')),
      q(ex('vSel'), iri(`${RDF}type`), sh('SPARQLSelectValidator')),
      q(ex('vSel'), sh('select'), literal('SELECT $this ?value WHERE { $this $PATH ?value }')),
    ]);
    expect(graph.ignored).toEqual([]);
    const { port, seen } = recording(() =>
      selectOf([{ this: ex('alice'), value: literal('boom') }]),
    );
    const report = validateShapes([], graph, { queryPort: port });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query).toContain(EX);
    expect(seen[0]?.bindings).toEqual({ this: ex('alice'), tag: literal('en') });
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.resultPath).toBe(`${EX}label`);
    expect(report.results[0]?.value).toEqual(literal('boom'));
  });

  it('reports a component problem as a failure and ignores components without a validator', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('vBad')),
      q(ex('vBad'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('vBad'), sh('ask'), literal('ASK { BIND (true AS ?value) }')),
      q(ex('NoValidator'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('NoValidator'), sh('parameter'), ex('p2')),
      q(ex('p2'), sh('path'), ex('tag')),
    ]);
    const report = validateShapes([], graph, {
      queryPort: () => ({ ok: true, kind: 'ask', boolean: true }),
    });
    expect(report.conforms).toBe(false);
    expect(report.results).toEqual([]);
    expect(report.failures?.some((failure) => failure.includes('binds a pre-bound variable'))).toBe(
      true,
    );
  });

  it('reads a constraint node that is the shape itself without calling its own predicates unread', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), iri(`${RDF}type`), sh('SPARQLConstraint')),
      q(ex('S'), sh('targetClass'), ex('Country')),
      q(ex('S'), sh('prefixes'), ex('ont')),
      q(ex('S'), sh('message'), literal('m')),
      q(ex('S'), sh('select'), literal('SELECT $this WHERE { $this ?p ?o }')),
      q(ex('S'), sh('sparql'), ex('S')),
      q(ex('ont'), sh('declare'), ex('d1')),
      q(ex('d1'), sh('prefix'), literal('ex')),
      q(ex('d1'), sh('namespace'), literal(`${EX}`)),
    ]);
    expect(graph.ignored).toEqual([]);
    const { port, seen } = recording(() => selectOf([]));
    const data = [q(ex('c'), iri(`${RDF}type`), ex('Country'))];
    const report = validateShapes(data, graph, { queryPort: port });
    expect(report.conforms).toBe(true);
    expect(report.failures).toBeUndefined();
    expect(seen[0]?.query.startsWith(`PREFIX ex: <${EX}>`)).toBe(true);
  });
});

describe('compareReports with failures', () => {
  it('treats a failure row as distinguishing a report from one with the same rows', () => {
    const failing = {
      conforms: false,
      results: [],
      focusCensus: {},
      failures: ['boom'],
    };
    const cleanButFalse = { conforms: false, results: [], focusCensus: {} };
    const verdict = compareReports(failing, cleanButFalse);
    expect(verdict.partial).toBe(true);
    expect(verdict.full).toBe(false);
    expect(verdict.unexpected).toEqual(['!failure|boom']);
    const same = compareReports(failing, { ...failing });
    expect(same.full).toBe(true);
  });
});

describe('custom component declarations and validator failures', () => {
  const askTrue: QueryPort = () => ({ ok: true, kind: 'ask', boolean: true });

  /** A shape and a component whose one parameter is the shape's ex:tag literal. */
  function componentQuads(extra: readonly Quad[]): Quad[] {
    return [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v'), sh('ask'), literal('ASK { FILTER (false) }')),
      ...extra,
    ];
  }

  /** The first failure of a node shape with a component described by the validator quads. */
  function validatorFailures(
    validatorQuads: readonly Quad[],
    port: QueryPort = askTrue,
  ): readonly string[] {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      ...validatorQuads,
    ]);
    return validateShapes([], graph, { queryPort: port }).failures ?? [];
  }

  it('reports a malformed parameter declaration and ignores odd rdf:type objects', () => {
    const cases: {
      readonly name: string;
      readonly extra: readonly Quad[];
      readonly fragment: string;
    }[] = [
      {
        name: 'a parameter without sh:path',
        extra: [q(ex('Comp'), sh('parameter'), ex('p2'))],
        fragment: 'has no IRI sh:path',
      },
      {
        name: 'a literal sh:path',
        extra: [q(ex('Comp'), sh('parameter'), ex('p2')), q(ex('p2'), sh('path'), literal('tag'))],
        fragment: 'has no IRI sh:path',
      },
      {
        name: 'a reserved parameter name',
        extra: [q(ex('Comp'), sh('parameter'), ex('p2')), q(ex('p2'), sh('path'), ex('value'))],
        fragment: 'is not a valid variable name',
      },
      {
        name: 'a parameter name that is not a variable',
        extra: [
          q(ex('Comp'), sh('parameter'), ex('p2')),
          q(ex('p2'), sh('path'), iri(`${EX}1bad`)),
        ],
        fragment: 'is not a valid variable name',
      },
      {
        name: 'two parameters with the same local name',
        extra: [
          q(ex('Comp'), sh('parameter'), ex('p2')),
          q(ex('p2'), sh('path'), iri(`${EX}other/tag`)),
        ],
        fragment: 'use the name tag',
      },
    ];
    for (const one of cases) {
      const graph = shape(
        componentQuads([...one.extra, q(ex('odd'), iri(`${RDF}type`), literal('t'))]),
      );
      const report = validateShapes([], graph, { queryPort: askTrue });
      expect(report.failures?.join('\n'), one.name).toContain(`sh:custom constraint ${EX}Comp`);
      expect(report.failures?.join('\n'), one.name).toContain(one.fragment);
    }
  });

  it('reports an all-optional component and ignores one with no parameters or a missing one', () => {
    const optional = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('p1'), sh('optional'), literal('true', `${XSD}boolean`)),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v'), sh('ask'), literal('ASK { FILTER (false) }')),
    ]);
    const allOptional = validateShapes([], optional, { queryPort: askTrue });
    expect(allOptional.failures?.join('\n')).toContain('needs at least one non-optional parameter');

    const noParameters = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v'), sh('ask'), literal('ASK { FILTER (false) }')),
    ]);
    const { port, seen } = recording(askTrue);
    const empty = validateShapes([], noParameters, { queryPort: port });
    expect(empty.conforms).toBe(true);
    expect(empty.failures).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it('ignores a component whose required parameter is absent from the shape', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('absent')),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v'), sh('ask'), literal('ASK { FILTER (false) }')),
    ]);
    const { port, seen } = recording(askTrue);
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    expect(report.failures).toBeUndefined();
    expect(seen).toHaveLength(0);
  });

  it('reports every malformed validator form by name', () => {
    const typedAsk = (askQuad: readonly Quad[] = []): Quad[] => [
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      ...askQuad,
    ];
    expect(
      validatorFailures([q(ex('Comp'), sh('validator'), literal('nope'))]).join('\n'),
    ).toContain('the validator is not a node');
    expect(
      validatorFailures([
        q(ex('Comp'), sh('validator'), ex('v')),
        q(ex('v'), sh('ask'), literal('ASK {}')),
      ]).join('\n'),
    ).toContain('the validator is not a SPARQL ASK validator');
    expect(
      validatorFailures([
        q(ex('Comp'), sh('nodeValidator'), ex('n')),
        q(ex('n'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
        q(ex('n'), sh('ask'), literal('ASK {}')),
      ]).join('\n'),
    ).toContain('the validator is not a SPARQL SELECT validator');
    expect(validatorFailures(typedAsk()).join('\n')).toContain(
      'the validator needs exactly one sh:ask',
    );
    expect(
      validatorFailures(
        typedAsk([
          q(ex('v'), sh('ask'), literal('ASK {}')),
          q(ex('v'), sh('ask'), literal('ASK { FILTER (true) }')),
        ]),
      ).join('\n'),
    ).toContain('the validator needs exactly one sh:ask');
    expect(validatorFailures(typedAsk([q(ex('v'), sh('ask'), ex('query'))])).join('\n')).toContain(
      'sh:ask is not a literal',
    );
    expect(
      validatorFailures(
        typedAsk([
          q(ex('v'), sh('ask'), literal('ASK {}')),
          q(ex('v'), sh('prefixes'), ex('ont')),
          q(ex('ont'), sh('declare'), ex('d')),
          q(ex('d'), sh('prefix'), literal('ex')),
          q(ex('d'), sh('namespace'), literal('bad space')),
        ]),
      ).join('\n'),
    ).toContain('is not an IRI');
  });

  it('picks the first validator in code point order when a component repeats sh:validator', () => {
    const graph = shape(
      componentQuads([
        q(ex('Comp'), sh('validator'), ex('z')),
        q(ex('z'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
        q(ex('z'), sh('ask'), literal('ASK { FILTER (true) }')),
      ]),
    );
    const { port, seen } = recording(askTrue);
    validateShapes([], graph, { queryPort: port });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.query).toContain('FILTER (false)');
  });

  it('uses the shape message when the validator carries no message or a non-literal one', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('message'), literal('shape says {?value}')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v'), sh('ask'), literal('ASK { FILTER (false) }')),
      q(ex('v'), sh('message'), ex('not-a-literal')),
    ]);
    const report = validateShapes([], graph, {
      queryPort: () => ({ ok: true, kind: 'ask', boolean: false }),
    });
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.message).toBe('shape says {?value}');
  });

  it('reports a custom constraint without a query port and every ASK failure form', () => {
    const graph = shape(componentQuads([]));
    const noPort = validateShapes([], graph);
    expect(noPort.failures?.join('\n')).toContain('was not evaluated: no query port is bound');

    const refused = validateShapes([], shape(componentQuads([])), {
      queryPort: () => ({ ok: false, code: 'syntax', detail: 'bad query' }),
    });
    expect(refused.failures?.join('\n')).toContain('was refused (syntax): bad query');

    const wrongKind = validateShapes([], shape(componentQuads([])), {
      queryPort: () => selectOf([]),
    });
    expect(wrongKind.failures?.join('\n')).toContain('returned select rather than ASK');

    const passing = validateShapes([], shape(componentQuads([])), { queryPort: askTrue });
    expect(passing.conforms).toBe(true);
    expect(passing.results).toEqual([]);
  });

  it('evaluates an ASK validator over every value node of a property shape', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('property'), ex('ps')),
      q(ex('ps'), sh('path'), ex('tag')),
      q(ex('ps'), ex('tag'), literal('filter')),
      q(ex('ps'), sh('message'), literal('shape message')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('v'), sh('ask'), literal('ASK { FILTER (false) }')),
    ]);
    const data = [q(ex('alice'), ex('tag'), literal('a')), q(ex('alice'), ex('tag'), literal('b'))];
    const { port, seen } = recording(() => ({ ok: true, kind: 'ask', boolean: false }));
    const report = validateShapes(data, graph, { queryPort: port });
    expect(seen).toHaveLength(2);
    expect(seen.map((request) => request.bindings?.['value'])).toEqual([
      literal('a'),
      literal('b'),
    ]);
    expect(report.results.map((result) => result.value)).toEqual([literal('a'), literal('b')]);
    expect(report.results.map((result) => result.message)).toEqual([
      'shape message',
      'shape message',
    ]);
  });

  it('reports the SELECT failure forms of a custom validator', () => {
    const selectQuads = (query: string): Quad[] => [
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('nodeValidator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLSelectValidator')),
      q(ex('v'), sh('select'), literal(query)),
    ];
    const pathOnNode = validateShapes(
      [],
      shape(selectQuads('SELECT $this WHERE { $this $PATH ?o }')),
      {
        queryPort: () => selectOf([]),
      },
    );
    expect(pathOnNode.failures?.join('\n')).toContain(
      'the query uses $PATH but the shape has no path',
    );

    const graph = shape(selectQuads('SELECT $this WHERE { $this ?p ?o }'));
    const refused = validateShapes([], graph, {
      queryPort: () => ({ ok: false, code: 'bindings', detail: 'no binding' }),
    });
    expect(refused.failures?.join('\n')).toContain('was refused (bindings): no binding');

    const wrongKind = validateShapes([], graph, {
      queryPort: () => ({ ok: true, kind: 'ask', boolean: true }),
    });
    expect(wrongKind.failures?.join('\n')).toContain('returned ask rather than SELECT');
  });

  it('maps SELECT rows with path, value and message fallbacks', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('nodeValidator'), ex('v')),
      q(ex('v'), iri(`${RDF}type`), sh('SPARQLSelectValidator')),
      q(ex('v'), sh('select'), literal('SELECT $this ?path ?value ?message WHERE { }')),
      q(ex('v'), sh('message'), literal('bad {?this}')),
    ]);
    const { port } = recording(() =>
      selectOf([
        { path: literal('not-iri') },
        { this: ex('bob'), value: literal('v'), message: ex('not-literal') },
        { this: ex('carol'), path: ex('p'), value: literal('x'), message: literal('row message') },
      ]),
    );
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.results).toHaveLength(3);
    expect(report.results[0]).toMatchObject({
      focusNode: ex('alice'),
      value: ex('alice'),
      message: 'bad https://example.test/alice',
    });
    expect(report.results[0]?.resultPath).toBeUndefined();
    expect(report.results[1]).toMatchObject({
      focusNode: ex('bob'),
      value: literal('v'),
      message: 'bad https://example.test/bob',
    });
    expect(report.results[2]).toMatchObject({
      focusNode: ex('carol'),
      resultPath: `${EX}p`,
      value: literal('x'),
      message: 'row message',
    });
  });
});

describe('custom SPARQL targets (SHACL-AF §3)', () => {
  const rdfType = iri(`${RDF}type`);
  const targetDeclaration = (extra: readonly Quad[]): Quad[] => [
    q(ex('T'), rdfType, sh('SPARQLTarget')),
    ...extra,
  ];
  const shapeWithTarget = (target: Term, targetQuads: readonly Quad[]): ShapesGraph =>
    shape([
      q(ex('S'), sh('target'), target),
      q(ex('S'), sh('class'), ex('Required')),
      ...targetQuads,
    ]);

  it('selects focus nodes with a sh:SPARQLTarget, folds prefixes and passes the data graph', () => {
    const graph = shapeWithTarget(ex('T'), [
      ...targetDeclaration([
        q(ex('T'), sh('prefixes'), ex('decl')),
        q(ex('decl'), sh('declare'), ex('d1')),
        q(ex('d1'), sh('prefix'), literal('ex')),
        q(ex('d1'), sh('namespace'), literal(EX)),
      ]),
      q(ex('T'), sh('select'), literal('SELECT ?this WHERE { ?this a ex:Person }')),
    ]);
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes).toHaveLength(1);
    const target = graph.shapes[0]?.targets[0];
    expect(target).toMatchObject({ kind: 'sparql' });
    if (target?.kind !== 'sparql') throw new Error('expected a sparql target');
    expect(target.query).toBe(`PREFIX ex: <${EX}>\nSELECT ?this WHERE { ?this a ex:Person }`);
    expect(target.problem).toBeUndefined();

    const data = [q(ex('alice'), rdfType, ex('Person')), q(ex('bob'), rdfType, ex('Other'))];
    const { port, seen } = recording((request) =>
      selectOf(
        (request.data as readonly Quad[])
          .filter(
            (quad) =>
              quad.p.kind === 'iri' &&
              quad.p.value === `${RDF}type` &&
              quad.o.kind === 'iri' &&
              quad.o.value === `${EX}Person`,
          )
          .map((quad) => ({ this: quad.s })),
      ),
    );
    const report = validateShapes(data, graph, { queryPort: port });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.data).toEqual(data);
    expect(seen[0]?.maxRows).toBe(50_000);
    expect(seen[0]?.bindings).toBeUndefined();
    expect(report.conforms).toBe(false);
    expect(report.results.map((result) => result.focusNode)).toEqual([ex('alice')]);
    expect(report.focusCensus[graph.shapes[0]?.id ?? '']).toBe(1);
  });

  it('pre-binds sh:SPARQLTargetType parameters, including a subclass target type and optional parameter', () => {
    const graph = shapeWithTarget(ex('T'), [
      q(ex('ByCountry'), rdfType, sh('SPARQLTargetType')),
      q(ex('ByCountry'), sh('parameter'), ex('pCountry')),
      q(ex('pCountry'), sh('path'), ex('country')),
      q(ex('ByCountry'), sh('parameter'), ex('pSince')),
      q(ex('pSince'), sh('path'), ex('since')),
      q(ex('pSince'), sh('optional'), literal('true', `${XSD}boolean`)),
      q(ex('ByCountry'), sh('select'), literal('SELECT ?this WHERE { ?this ex:bornIn $country }')),
      q(ex('SubByCountry'), iri(`${RDFS}subClassOf`), ex('ByCountry')),
      q(ex('T'), rdfType, ex('SubByCountry')),
      q(ex('T'), ex('country'), ex('Germany')),
    ]);
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes).toHaveLength(1);
    const target = graph.shapes[0]?.targets[0];
    expect(target).toMatchObject({ kind: 'sparql', bindings: { country: ex('Germany') } });

    const { port, seen } = recording(() => selectOf([{ this: ex('alice') }, { this: ex('bob') }]));
    const report = validateShapes(
      [q(ex('alice'), rdfType, ex('Person')), q(ex('bob'), rdfType, ex('Person'))],
      graph,
      { queryPort: port },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bindings).toEqual({ country: ex('Germany') });
    expect(report.conforms).toBe(false);
    expect(report.results.map((result) => result.focusNode)).toEqual([ex('alice'), ex('bob')]);
    expect(report.focusCensus[graph.shapes[0]?.id ?? '']).toBe(2);
  });

  it('runs a parameterless target type with no bindings and deduplicates sorted rows', () => {
    const graph = shapeWithTarget(ex('T'), [
      q(ex('AllPersons'), rdfType, sh('SPARQLTargetType')),
      q(
        ex('AllPersons'),
        sh('select'),
        literal('SELECT ?this WHERE { ?this a <https://example.test/Person> }'),
      ),
      q(ex('T'), rdfType, ex('AllPersons')),
    ]);
    expect(graph.ignored).toEqual([]);
    const { port, seen } = recording(() =>
      selectOf([{ this: ex('bob') }, { this: ex('alice') }, { this: ex('alice') }]),
    );
    const report = validateShapes(
      [q(ex('alice'), rdfType, ex('Person')), q(ex('bob'), rdfType, ex('Person'))],
      graph,
      { queryPort: port },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bindings).toBeUndefined();
    expect(report.results.map((result) => result.focusNode)).toEqual([ex('alice'), ex('bob')]);
  });

  it('skips a target type instance missing a required parameter without failing', () => {
    const graph = shapeWithTarget(ex('T'), [
      q(ex('ByCountry'), rdfType, sh('SPARQLTargetType')),
      q(ex('ByCountry'), sh('parameter'), ex('pCountry')),
      q(ex('pCountry'), sh('path'), ex('country')),
      q(ex('ByCountry'), sh('select'), literal('SELECT ?this WHERE { ?this ex:bornIn $country }')),
      q(ex('T'), rdfType, ex('ByCountry')),
    ]);
    expect(graph.ignored).toEqual([]);
    expect(graph.shapes[0]?.targets).toEqual([]);
    const port: QueryPort = () => {
      throw new Error('a skipped target must not query');
    };
    const report = validateShapes([q(ex('alice'), rdfType, ex('Person'))], graph, {
      queryPort: port,
    });
    expect(report.conforms).toBe(true);
    expect(report.failures).toBeUndefined();
    expect(report.focusCensus).toEqual({});
  });

  it('reports malformed target declarations and unsupported targets by name', () => {
    const literalTarget = shape([q(ex('S'), sh('target'), literal('nope'))]);
    expect(literalTarget.ignored).toEqual([
      expect.stringContaining('sh:target (value is not a node)'),
    ]);

    const unknownType = shape([
      q(ex('S'), sh('target'), ex('T')),
      q(ex('T'), rdfType, ex('NotATarget')),
    ]);
    expect(unknownType.ignored).toEqual([
      expect.stringContaining(
        `sh:target (custom target type ${EX}NotATarget is not SPARQL-based or JavaScript-based)`,
      ),
    ]);

    const untyped = shape([q(ex('S'), sh('target'), ex('T'))]);
    expect(untyped.ignored).toEqual([
      expect.stringContaining('sh:target (custom target has no rdf:type)'),
    ]);

    const badTarget = shapeWithTarget(ex('T'), [
      ...targetDeclaration([]),
      q(ex('T'), sh('select'), iri(`${EX}not-a-literal`)),
    ]);
    const report = validateShapes([], badTarget);
    expect(report.conforms).toBe(false);
    expect(report.failures?.[0]).toContain(
      `sh:target on ${badTarget.shapes[0]?.id ?? ''}: a SPARQL target needs exactly one literal sh:select`,
    );
  });

  it('reports malformed SPARQL target type parameters, selects, prefixes and queries', () => {
    const cases: {
      readonly name: string;
      readonly typeQuads: readonly Quad[];
      readonly fragment: string;
    }[] = [
      {
        name: 'a parameter without sh:path',
        typeQuads: [q(ex('Bad'), sh('parameter'), ex('p1'))],
        fragment: `a parameter of ${EX}Bad has no IRI sh:path`,
      },
      {
        name: 'a literal sh:path',
        typeQuads: [
          q(ex('Bad'), sh('parameter'), ex('p1')),
          q(ex('p1'), sh('path'), literal('country')),
        ],
        fragment: `a parameter of ${EX}Bad has no IRI sh:path`,
      },
      {
        name: 'an invalid variable name',
        typeQuads: [
          q(ex('Bad'), sh('parameter'), ex('p1')),
          q(ex('p1'), sh('path'), iri(`${EX}bad-name`)),
        ],
        fragment: `the parameter ${EX}bad-name of ${EX}Bad is not a valid variable name`,
      },
      {
        name: 'a duplicate parameter name',
        typeQuads: [
          q(ex('Bad'), sh('parameter'), ex('p1')),
          q(ex('p1'), sh('path'), ex('country')),
          q(ex('Bad'), sh('parameter'), ex('p2')),
          q(ex('p2'), sh('path'), iri(`${EX}other/country`)),
        ],
        fragment: `two parameters of ${EX}Bad use the name country`,
      },
      {
        name: 'a missing sh:select',
        typeQuads: [],
        fragment: `the target type ${EX}Bad needs exactly one literal sh:select`,
      },
      {
        name: 'two sh:select values',
        typeQuads: [
          q(ex('Bad'), sh('select'), literal('SELECT ?this WHERE { }')),
          q(ex('Bad'), sh('select'), literal('SELECT ?this { ?this ?p ?o }')),
        ],
        fragment: `the target type ${EX}Bad needs exactly one literal sh:select`,
      },
      {
        name: 'a non-literal sh:select',
        typeQuads: [q(ex('Bad'), sh('select'), ex('query'))],
        fragment: `the target type ${EX}Bad needs exactly one literal sh:select`,
      },
      {
        name: 'a bad prefix declaration',
        typeQuads: [
          q(ex('Bad'), sh('prefixes'), ex('decl')),
          q(ex('decl'), sh('declare'), ex('d1')),
          q(ex('Bad'), sh('select'), literal('SELECT ?this WHERE { }')),
        ],
        fragment: 'a prefix declaration has no literal sh:prefix',
      },
      {
        name: 'a query the processor declines',
        typeQuads: [
          q(ex('Bad'), sh('select'), literal('SELECT ?this WHERE { ?this ?p ?o MINUS { } }')),
        ],
        fragment: 'the query contains a MINUS clause',
      },
    ];
    for (const one of cases) {
      const graph = shapeWithTarget(ex('T'), [
        q(ex('Bad'), rdfType, sh('SPARQLTargetType')),
        ...one.typeQuads,
        q(ex('T'), rdfType, ex('Bad')),
      ]);
      const report = validateShapes([], graph);
      expect(report.conforms, one.name).toBe(false);
      expect(report.failures?.join('\n'), one.name).toContain(
        `sh:target on ${graph.shapes[0]?.id ?? ''}:`,
      );
      expect(report.failures?.join('\n'), one.name).toContain(one.fragment);
    }
  });

  it('reports repeated and blank target parameters as target problems', () => {
    const cases: {
      readonly name: string;
      readonly values: readonly Term[];
      readonly fragment: string;
    }[] = [
      {
        name: 'a repeated parameter',
        values: [ex('Germany'), ex('France')],
        fragment: 'the target sets more than one value for country',
      },
      {
        name: 'a blank parameter',
        values: [{ kind: 'blank', label: 'country' }],
        fragment: 'the target binds country to a blank node',
      },
    ];
    for (const one of cases) {
      const graph = shapeWithTarget(ex('T'), [
        q(ex('ByCountry'), rdfType, sh('SPARQLTargetType')),
        q(ex('ByCountry'), sh('parameter'), ex('pCountry')),
        q(ex('pCountry'), sh('path'), ex('country')),
        q(
          ex('ByCountry'),
          sh('select'),
          literal('SELECT ?this WHERE { ?this ex:bornIn $country }'),
        ),
        q(ex('T'), rdfType, ex('ByCountry')),
        ...one.values.map((value) => q(ex('T'), ex('country'), value)),
      ]);
      const report = validateShapes([], graph);
      expect(report.conforms, one.name).toBe(false);
      expect(report.failures?.join('\n'), one.name).toContain(one.fragment);
    }
  });

  it('reports a missing port, a refusal, a non-SELECT answer and a row without ?this as failures', () => {
    const graph = shapeWithTarget(ex('T'), [
      ...targetDeclaration([
        q(
          ex('T'),
          sh('select'),
          literal('SELECT ?this WHERE { ?this a <https://example.test/Person> }'),
        ),
      ]),
    ]);
    const data = [q(ex('alice'), rdfType, ex('Person'))];
    const shapeId = graph.shapes[0]?.id ?? '';

    const noPort = validateShapes(data, graph);
    expect(noPort.conforms).toBe(false);
    expect(noPort.failures).toEqual([
      `sh:target on ${shapeId} was not evaluated: no query port is bound`,
    ]);

    const cases: {
      readonly name: string;
      readonly port: QueryPort;
      readonly fragment: string;
    }[] = [
      {
        name: 'a refused query',
        port: () => ({ ok: false, code: 'syntax', detail: 'bad query' }),
        fragment: `sh:target on ${shapeId} was refused (syntax): bad query`,
      },
      {
        name: 'an ASK answer',
        port: () => ({ ok: true, kind: 'ask', boolean: true }),
        fragment: `sh:target on ${shapeId} returned ask rather than SELECT`,
      },
      {
        name: 'a row without ?this',
        port: () => selectOf([{ other: ex('alice') }]),
        fragment: `sh:target on ${shapeId} returned a row without ?this`,
      },
    ];
    for (const one of cases) {
      const report = validateShapes(data, graph, { queryPort: one.port });
      expect(report.conforms, one.name).toBe(false);
      expect(report.failures, one.name).toEqual([one.fragment]);
    }
  });
});

describe('annotation properties (SHACL-AF §4)', () => {
  /** The constraint `ex:c1` carrying one annotation node `ex:ann` on `ex:time`. */
  function annotation(extra: readonly Quad[]): Quad[] {
    return [
      q(ex('c1'), sh('resultAnnotation'), ex('ann')),
      q(ex('ann'), sh('annotationProperty'), ex('time')),
      ...extra,
    ];
  }

  it('copies a bound variable, defaults an unbound one and sorts the result', () => {
    const graph = shape(
      nodeShapeWithSparql('SELECT ?this ?time WHERE { ?this ?p ?o }', [
        ...annotation([
          q(ex('ann'), sh('annotationVarName'), literal('time')),
          q(ex('c1'), sh('resultAnnotation'), ex('ann2')),
          q(ex('ann2'), sh('annotationProperty'), ex('audit')),
          q(ex('ann2'), sh('annotationValue'), literal('other')),
          q(ex('ann2'), sh('annotationValue'), literal('fallback')),
        ]),
      ]),
    );
    const { port } = recording(() =>
      selectOf([{ this: ex('alice'), time: literal('2026-01-01') }]),
    );
    const report = validateShapes([], graph, { queryPort: port });
    expect(graph.ignored).toEqual([]);
    expect(report.conforms).toBe(false);
    expect(report.results[0]?.annotations).toEqual([
      { property: `${EX}audit`, value: literal('fallback') },
      { property: `${EX}audit`, value: literal('other') },
      { property: `${EX}time`, value: literal('2026-01-01') },
    ]);
  });

  it('defaults the variable to the annotation property local name after # or /', () => {
    const graph = shape(
      nodeShapeWithSparql('SELECT ?this WHERE { ?this ?p ?o }', [
        q(ex('c1'), sh('resultAnnotation'), ex('ann')),
        q(ex('ann'), sh('annotationProperty'), iri('http://example.test/ns#audio')),
        q(ex('c1'), sh('resultAnnotation'), ex('ann2')),
        q(ex('ann2'), sh('annotationProperty'), iri('http://example.test/ns/source')),
      ]),
    );
    const { port } = recording(() =>
      selectOf([{ this: ex('alice'), audio: literal('wav'), source: ex('mic') }]),
    );
    const report = validateShapes([], graph, { queryPort: port });
    expect(report.results[0]?.annotations).toEqual([
      { property: 'http://example.test/ns#audio', value: literal('wav') },
      { property: 'http://example.test/ns/source', value: ex('mic') },
    ]);
  });

  it('omits the field when nothing is declared and deduplicates repeated declarations', () => {
    const plain = shape(nodeShapeWithSparql('SELECT ?this WHERE {}'));
    const report = validateShapes([], plain, {
      queryPort: () => selectOf([{ this: ex('alice') }]),
    });
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.annotations).toBeUndefined();

    const twice = shape(
      nodeShapeWithSparql('SELECT ?this ?time WHERE {}', [
        ...annotation([q(ex('ann'), sh('annotationVarName'), literal('time'))]),
        q(ex('c1'), sh('resultAnnotation'), ex('ann2')),
        q(ex('ann2'), sh('annotationProperty'), ex('time')),
        q(ex('ann2'), sh('annotationVarName'), literal('time')),
      ]),
    );
    const deduped = validateShapes([], twice, {
      queryPort: () => selectOf([{ this: ex('alice'), time: ex('t1') }]),
    });
    expect(deduped.results[0]?.annotations).toEqual([{ property: `${EX}time`, value: ex('t1') }]);
  });

  it('reports every malformed annotation as a named failure', () => {
    const cases: {
      readonly name: string;
      readonly extra: readonly Quad[];
      readonly fragment: string;
    }[] = [
      {
        name: 'a literal annotation',
        extra: [q(ex('c1'), sh('resultAnnotation'), literal('x'))],
        fragment: 'a SPARQL-based constraint has a sh:resultAnnotation that is not a node',
      },
      {
        name: 'a missing annotation property',
        extra: [q(ex('c1'), sh('resultAnnotation'), ex('ann'))],
        fragment: 'needs exactly one IRI sh:annotationProperty',
      },
      {
        name: 'a literal annotation property',
        extra: [
          q(ex('c1'), sh('resultAnnotation'), ex('ann')),
          q(ex('ann'), sh('annotationProperty'), literal('time')),
        ],
        fragment: 'needs exactly one IRI sh:annotationProperty',
      },
      {
        name: 'two annotation properties',
        extra: [...annotation([]), q(ex('ann'), sh('annotationProperty'), ex('other'))],
        fragment: 'needs exactly one IRI sh:annotationProperty',
      },
      {
        name: 'two variable names',
        extra: [
          ...annotation([]),
          q(ex('ann'), sh('annotationVarName'), literal('time')),
          q(ex('ann'), sh('annotationVarName'), literal('other')),
        ],
        fragment: 'has more than one sh:annotationVarName',
      },
      {
        name: 'a non-string variable name',
        extra: [
          ...annotation([]),
          q(ex('ann'), sh('annotationVarName'), literal('7', `${XSD}integer`)),
        ],
        fragment: 'is not an xsd:string literal',
      },
      {
        name: 'an invalid variable name',
        extra: [...annotation([]), q(ex('ann'), sh('annotationVarName'), literal('1bad'))],
        fragment: 'is not a valid variable name',
      },
      {
        name: 'a property with no local name',
        extra: [
          q(ex('c1'), sh('resultAnnotation'), ex('ann')),
          q(ex('ann'), sh('annotationProperty'), iri('https://example.test/')),
        ],
        fragment: 'has no variable name',
      },
    ];
    for (const one of cases) {
      const graph = shape(nodeShapeWithSparql('SELECT ?this WHERE {}', one.extra));
      const report = validateShapes([], graph, {
        queryPort: () => selectOf([{ this: ex('alice') }]),
      });
      expect(report.conforms, one.name).toBe(false);
      expect(report.results, one.name).toEqual([]);
      expect(report.failures?.length, one.name).toBe(1);
      expect(report.failures?.[0], one.name).toContain(one.fragment);
    }
  });

  it('annotates custom component SELECT rows with the pre-bound parameters', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('nodeValidator'), ex('vSel')),
      q(ex('vSel'), iri(`${RDF}type`), sh('SPARQLSelectValidator')),
      q(ex('vSel'), sh('select'), literal('SELECT $this ?value WHERE { $this ?p ?value }')),
      q(ex('vSel'), sh('resultAnnotation'), ex('ann')),
      q(ex('ann'), sh('annotationProperty'), ex('checked')),
      q(ex('ann'), sh('annotationVarName'), literal('value')),
      q(ex('vSel'), sh('resultAnnotation'), ex('ann2')),
      q(ex('ann2'), sh('annotationProperty'), ex('tag')),
    ]);
    const { port } = recording(() => selectOf([{ this: ex('alice'), value: literal('bad') }]));
    const report = validateShapes([], graph, { queryPort: port });
    expect(graph.ignored).toEqual([]);
    expect(report.results[0]?.annotations).toEqual([
      { property: `${EX}checked`, value: literal('bad') },
      { property: `${EX}tag`, value: literal('x') },
    ]);
  });

  it('annotates the single outcome of a custom ASK validator from its pre-bound variables', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), ex('tag'), literal('x')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('p1'), sh('path'), ex('tag')),
      q(ex('Comp'), sh('validator'), ex('vAsk')),
      q(ex('vAsk'), iri(`${RDF}type`), sh('SPARQLAskValidator')),
      q(ex('vAsk'), sh('ask'), literal('ASK { FILTER (false) }')),
      q(ex('vAsk'), sh('resultAnnotation'), ex('ann')),
      q(ex('ann'), sh('annotationProperty'), ex('value')),
      q(ex('vAsk'), sh('resultAnnotation'), ex('ann2')),
      q(ex('ann2'), sh('annotationProperty'), ex('note')),
      q(ex('ann2'), sh('annotationValue'), literal('asked')),
    ]);
    const report = validateShapes([], graph, {
      queryPort: () => ({ ok: true, kind: 'ask', boolean: false }),
    });
    expect(report.results[0]?.annotations).toEqual([
      { property: `${EX}note`, value: literal('asked') },
      { property: `${EX}value`, value: ex('alice') },
    ]);
  });

  it('reads annotations off a shape that is its own sh:sparql constraint without calling them unread', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('sparql'), ex('S')),
      q(ex('S'), sh('select'), literal('SELECT ?this WHERE { ?this ?p ?o }')),
      q(ex('S'), sh('resultAnnotation'), ex('ann')),
      q(ex('ann'), sh('annotationProperty'), ex('time')),
      q(ex('ann'), sh('annotationValue'), literal('never')),
    ]);
    const report = validateShapes([], graph, {
      queryPort: () => selectOf([{ this: ex('alice') }]),
    });
    expect(graph.ignored).toEqual([]);
    expect(report.results[0]?.annotations).toEqual([
      { property: `${EX}time`, value: literal('never') },
    ]);
  });
});
