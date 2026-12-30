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
      q(ex('A'), sh('order'), literal('2', `${XSD}integer`)),
      q(ex('A'), sh('rule'), ex('rA')),
      q(ex('rA'), iri(`${RDF}type`), sh('SPARQLRule')),
      q(ex('rA'), sh('construct'), literal('CONSTRUCT { <x:second> <x:p> 1 } WHERE { }')),
      q(ex('B'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('B'), sh('targetNode'), ex('alice')),
      q(ex('B'), sh('order'), literal('1', `${XSD}integer`)),
      q(ex('B'), sh('rule'), ex('rB')),
      q(ex('rB'), iri(`${RDF}type`), sh('SPARQLRule')),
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
        [q(ex('R'), sh('rule'), ex('r')), q(ex('r'), iri(`${RDF}type`), sh('TripleRule'))],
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
  it('reports a component declaration graph-wide, once per stating node', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('Comp'), iri(`${RDF}type`), sh('ConstraintComponent')),
      q(ex('Comp'), sh('parameter'), ex('p1')),
      q(ex('Comp'), sh('validator'), ex('v1')),
      q(ex('v1'), sh('ask'), literal('ASK { FILTER ($value = $p) }')),
      q(ex('v1'), sh('optional'), literal('true', `${XSD}boolean`)),
    ]);
    expect(graph.ignored).toEqual([
      'sh:ask (SPARQL-based constraint components with ASK validators are not implemented) on I<https://example.test/v1>',
      'sh:optional (custom constraint components are not implemented) on I<https://example.test/v1>',
      'sh:parameter (custom constraint components are not implemented) on I<https://example.test/Comp>',
      'sh:validator (custom constraint components are not implemented) on I<https://example.test/Comp>',
    ]);
  });

  it('does not repeat a note when the stating node is also a shape the per-shape census reads', () => {
    const graph = shape([
      q(ex('S'), iri(`${RDF}type`), sh('NodeShape')),
      q(ex('S'), sh('targetNode'), ex('alice')),
      q(ex('S'), sh('validator'), ex('v1')),
      q(ex('S'), sh('optional'), literal('true', `${XSD}boolean`)),
    ]);
    // One note per predicate: the per-shape census reads `sh:validator` and `sh:optional` on S, and
    // the graph-wide scan sees the same node and adds nothing further.
    expect(graph.ignored).toEqual([
      'sh:optional (custom constraint components are not implemented) on I<https://example.test/S>',
      'sh:validator (custom constraint components are not implemented) on I<https://example.test/S>',
    ]);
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
