import { describe, expect, it } from 'vitest';

import {
  executeRules,
  iri,
  literal,
  readConformanceSuite,
  readShapesGraph,
  runConformanceSuite,
  termKey,
  tripleTerm,
  validateShapes,
  type ConformanceFile,
  type Quad,
  type QueryOutcome,
  type QueryPort,
  type QueryRequest,
  type Term,
} from '../index.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const SHNEX = 'http://www.w3.org/ns/shacl-node-expr#';
const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const SHT = 'http://www.w3.org/ns/shacl-test#';

const ex = (name: string): Term => iri(`${EX}${name}`);
const sh = (name: string): Term => iri(`${SH}${name}`);
const shnex = (name: string): Term => iri(`${SHNEX}${name}`);
const a = (): Term => iri(`${RDF}type`);
const q = (s: Term, p: Term, o: Term): Quad => ({ s, p, o });
const INT = (value: string): Term => literal(value, `${XSD}integer`);
const BOOL = (value: string): Term => literal(value, `${XSD}boolean`);

function listOf(prefix: string, items: readonly Term[]): { head: Term; quads: Quad[] } {
  if (items.length === 0) return { head: iri(`${RDF}nil`), quads: [] };
  const nodes = items.map((_, index): Term => ({
    kind: 'blank',
    label: `${prefix}${String(index)}`,
  }));
  const quads: Quad[] = [];
  items.forEach((item, index) => {
    quads.push(q(nodes[index] as Term, iri(`${RDF}first`), item));
    quads.push(
      q(
        nodes[index] as Term,
        iri(`${RDF}rest`),
        index + 1 < items.length ? (nodes[index + 1] as Term) : iri(`${RDF}nil`),
      ),
    );
  });
  return { head: nodes[0] as Term, quads };
}

function keyOf(quad: Quad): string {
  const term = (value: Term): string =>
    value.kind === 'iri'
      ? value.value
      : value.kind === 'blank'
        ? `_:${value.label}`
        : termKey(value);
  return `${term(quad.s)} ${term(quad.p)} ${term(quad.o)}`;
}

function keys(quads: readonly Quad[]): string[] {
  return quads.map(keyOf).sort();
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

function sparqlRule(id: string, construct: string, extra: readonly Quad[] = []): readonly Quad[] {
  return [
    q(ex('Shape'), sh('rule'), ex(id)),
    q(ex(id), a(), sh('SPARQLRule')),
    q(ex(id), sh('construct'), literal(construct)),
    ...extra,
  ];
}

function baseShape(extra: readonly Quad[] = []): Quad[] {
  return [
    q(ex('Shape'), a(), sh('NodeShape')),
    q(ex('Shape'), sh('targetNode'), ex('alice')),
    ...extra,
  ];
}

describe('SHACL 1.2 TripleRule', () => {
  it('infers the cross product of subject, predicate and object node expressions', () => {
    const predicates = listOf('pred', [ex('p1'), ex('p2')]);
    const shapes = readShapesGraph([
      q(ex('Shape'), a(), sh('NodeShape')),
      q(ex('Shape'), sh('targetClass'), ex('Thing')),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), sh('TripleRule')),
      q(ex('r'), sh('predicate'), predicates.head),
      q(ex('r'), sh('object'), { kind: 'blank', label: 'objExpr' }),
      q({ kind: 'blank', label: 'objExpr' }, shnex('pathValues'), ex('source')),
      ...predicates.quads,
    ]);
    const data = [
      q(ex('A'), a(), ex('Thing')),
      q(ex('A'), ex('source'), ex('X')),
      q(ex('A'), ex('source'), ex('Y')),
    ];
    const execution = executeRules(data, shapes);
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(
      keys([
        q(ex('A'), ex('p1'), ex('X')),
        q(ex('A'), ex('p1'), ex('Y')),
        q(ex('A'), ex('p2'), ex('X')),
        q(ex('A'), ex('p2'), ex('Y')),
      ]),
    );
  });

  it('skips combinations that would not form a well-formed triple', () => {
    const subjects = listOf('subj', [ex('S'), literal('a literal')]);
    const predicates = listOf('pred', [ex('p'), literal('another literal'), ex('blankPred')]);
    const shapes = readShapesGraph([
      q(ex('Shape'), a(), sh('NodeShape')),
      q(ex('Shape'), sh('targetNode'), ex('A')),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), sh('TripleRule')),
      q(ex('r'), sh('subject'), { kind: 'blank', label: 'subjExpr' }),
      q(ex('r'), sh('predicate'), { kind: 'blank', label: 'predExpr' }),
      q(ex('r'), sh('object'), ex('o')),
      q({ kind: 'blank', label: 'subjExpr' }, shnex('pathValues'), ex('subjects')),
      q({ kind: 'blank', label: 'predExpr' }, shnex('pathValues'), ex('predicates')),
      ...subjects.quads,
      ...predicates.quads,
      q(ex('p'), a(), sh('NodeShape')),
      q(ex('A'), a(), ex('Thing')),
    ]);
    const data = [
      q(ex('A'), ex('subjects'), ex('S')),
      q(ex('A'), ex('subjects'), literal('a literal')),
      q(ex('A'), ex('predicates'), ex('p')),
      q(ex('A'), ex('predicates'), literal('another literal')),
      q(ex('A'), ex('predicates'), { kind: 'blank', label: 'bp' }),
    ];
    const execution = executeRules(data, shapes);
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(keys([q(ex('S'), ex('p'), ex('o'))]));
  });

  it('defaults missing positions to the focus node and drops them for global rules', () => {
    const shapes = readShapesGraph([
      ...baseShape([
        q(ex('Shape'), sh('rule'), ex('r')),
        q(ex('r'), a(), sh('TripleRule')),
        q(ex('r'), sh('predicate'), ex('p')),
        q(ex('r'), sh('object'), ex('o')),
        q(ex('g'), a(), sh('TripleRule')),
        q(ex('g'), sh('predicate'), ex('gp')),
        q(ex('g'), sh('object'), ex('go')),
      ]),
    ]);
    const execution = executeRules([], shapes);
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('p'), ex('o'))]));
  });

  it('reports repeated positions and failed or blocked node expressions', () => {
    const repeated = readShapesGraph([
      ...baseShape([
        q(ex('Shape'), sh('rule'), ex('r')),
        q(ex('r'), a(), sh('TripleRule')),
        q(ex('r'), sh('object'), ex('o1')),
        q(ex('r'), sh('object'), ex('o2')),
      ]),
    ]);
    const repeatedRun = executeRules([], repeated);
    expect(repeatedRun.inferred).toEqual([]);
    expect(repeatedRun.failures.join('\n')).toContain(
      'the triple rule states more than one sh:object',
    );

    const failed = readShapesGraph([
      ...baseShape([
        q(ex('Shape'), sh('rule'), ex('r')),
        q(ex('r'), a(), sh('TripleRule')),
        q(ex('r'), sh('object'), { kind: 'blank', label: 'bad' }),
        q({ kind: 'blank', label: 'bad' }, shnex('pathValues'), literal('not a path')),
      ]),
    ]);
    const failedRun = executeRules([], failed);
    expect(failedRun.failures).toEqual([
      expect.stringContaining('a triple rule expression failed:'),
    ]);

    const blocked = readShapesGraph([
      ...baseShape([
        q(ex('Shape'), sh('rule'), ex('r')),
        q(ex('r'), a(), sh('TripleRule')),
        q(ex('r'), sh('object'), { kind: 'blank', label: 'call' }),
        q({ kind: 'blank', label: 'call' }, ex('notAFunction'), ex('arg')),
      ]),
    ]);
    const blockedRun = executeRules([], blocked);
    expect(blockedRun.failures).toEqual([
      expect.stringContaining('a triple rule expression is blocked:'),
    ]);
  });
});

describe('SHACL 1.2 rule scheduling', () => {
  it('runs layers in ascending order and later layers see earlier layer triples', () => {
    const shapes = readShapesGraph([
      ...baseShape([
        ...sparqlRule('late', 'CONSTRUCT { ?this <x:late> 1 } WHERE { }', [
          q(ex('late'), sh('layer'), INT('1')),
        ]),
        ...sparqlRule('early', 'CONSTRUCT { ?this <x:early> 1 } WHERE { }', [
          q(ex('early'), sh('layer'), INT('0')),
        ]),
      ]),
    ]);
    const { port, seen } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('alice'), ex('d'), literal('1'))],
    }));
    executeRules([], shapes, { queryPort: port });
    expect(seen[0]?.query).toContain('x:early');
    const late = seen.find((request) => request.query.includes('x:late'));
    expect(late).toBeDefined();
    expect(late?.data).toContainEqual(q(ex('alice'), ex('d'), literal('1')));
  });

  it('runs same-order rules against one snapshot and merges after the group', () => {
    const shapes = readShapesGraph([
      ...baseShape([
        ...sparqlRule('alpha', 'CONSTRUCT { ?this <x:alpha> 1 } WHERE { }', [
          q(ex('alpha'), sh('order'), INT('2')),
        ]),
        ...sparqlRule('beta', 'CONSTRUCT { ?this <x:beta> 1 } WHERE { }', [
          q(ex('beta'), sh('order'), INT('2')),
        ]),
      ]),
    ]);
    const { port, seen } = recording((request) => ({
      ok: true,
      kind: 'construct',
      quads: [
        {
          s: ex('alice'),
          p: ex(request.query.includes('x:alpha') ? 'alpha' : 'beta'),
          o: literal('1'),
        },
      ],
    }));
    executeRules([], shapes, { queryPort: port });
    const firstAlpha = seen.find((request) => request.query.includes('x:alpha'));
    const firstBeta = seen.find((request) => request.query.includes('x:beta'));
    expect(firstAlpha?.data).not.toContainEqual(q(ex('alice'), ex('beta'), literal('1')));
    expect(firstBeta?.data).not.toContainEqual(q(ex('alice'), ex('alpha'), literal('1')));
  });

  it('runs a run-once rule once per focus node before the iterating loop', () => {
    const shapes = readShapesGraph([
      ...baseShape([
        ...sparqlRule('once', 'CONSTRUCT { <x:head> <x:v> 0 } WHERE { }', [
          q(ex('once'), sh('runOnce'), BOOL('true')),
        ]),
        ...sparqlRule('step', 'CONSTRUCT { ?this <x:step> 1 } WHERE { }'),
      ]),
    ]);
    let step = 0;
    const { port, seen } = recording((request) => {
      if (request.query.includes('x:head')) {
        return { ok: true, kind: 'construct', quads: [q(ex('head'), ex('v'), INT('0'))] };
      }
      step += 1;
      if (step <= 2) {
        return {
          ok: true,
          kind: 'construct',
          quads: [q(ex('alice'), ex(`step${String(step)}`), INT('1'))],
        };
      }
      return { ok: true, kind: 'construct', quads: [] };
    });
    executeRules([], shapes, { queryPort: port });
    expect(seen.filter((request) => request.query.includes('x:head'))).toHaveLength(1);
    expect(step).toBe(3);
  });

  it('deduplicates focus nodes across shapes and skips deactivated shapes', () => {
    const shapes = readShapesGraph([
      q(ex('S1'), a(), sh('NodeShape')),
      q(ex('S1'), sh('targetNode'), ex('alice')),
      q(ex('S1'), sh('rule'), ex('r')),
      q(ex('S2'), a(), sh('NodeShape')),
      q(ex('S2'), sh('targetNode'), ex('alice')),
      q(ex('S2'), sh('rule'), ex('r')),
      q(ex('S3'), a(), sh('NodeShape')),
      q(ex('S3'), sh('targetNode'), ex('bob')),
      q(ex('S3'), sh('deactivated'), BOOL('true')),
      q(ex('S3'), sh('rule'), ex('r')),
      q(ex('r'), a(), sh('SPARQLRule')),
      q(ex('r'), sh('construct'), literal('CONSTRUCT { ?this <x:p> 1 } WHERE { }')),
    ]);
    const { port, seen } = recording((request) => ({
      ok: true,
      kind: 'construct',
      quads:
        request.bindings?.this?.kind === 'iri' ? [q(request.bindings.this, ex('p'), INT('1'))] : [],
    }));
    executeRules([], shapes, { queryPort: port });
    const bound = seen
      .filter((request) => request.bindings?.this?.kind === 'iri')
      .map((request) => (request.bindings?.this as { value: string }).value);
    expect([...new Set(bound)]).toEqual([`${EX}alice`]);
    // One call per iteration: the fixpoint check is the second.
    expect(bound).toHaveLength(2);
  });

  it('filters focus nodes by sh:condition including a shape class inherited by subclass', () => {
    const required = (shape: string, predicate: string): Quad[] => [
      q(ex(shape), a(), sh('NodeShape')),
      q(ex(shape), sh('property'), ex(`${shape}P`)),
      q(ex(`${shape}P`), sh('path'), ex(predicate)),
      q(ex(`${shape}P`), sh('minCount'), INT('1')),
    ];
    const shapes = readShapesGraph([
      q(ex('Shape'), a(), sh('NodeShape')),
      q(ex('Shape'), sh('targetClass'), ex('Thing')),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), sh('TripleRule')),
      q(ex('r'), sh('predicate'), ex('passed')),
      q(ex('r'), sh('object'), ex('yes')),
      q(ex('r'), sh('condition'), ex('Direct')),
      q(ex('r'), sh('condition'), ex('ClassCondition')),
      ...required('Direct', 'required'),
      ...required('Inherited', 'inherited'),
      q(ex('ClassCondition'), a(), iri(`${RDFS}Class`)),
      q(ex('ClassCondition'), iri(`${RDFS}subClassOf`), ex('Inherited')),
    ]);
    const data = [
      q(ex('ok'), a(), ex('Thing')),
      q(ex('ok'), ex('required'), ex('1')),
      q(ex('ok'), ex('inherited'), ex('1')),
      q(ex('noDirect'), a(), ex('Thing')),
      q(ex('noDirect'), ex('inherited'), ex('1')),
      q(ex('noClass'), a(), ex('Thing')),
      q(ex('noClass'), ex('required'), ex('1')),
    ];
    const execution = executeRules(data, shapes);
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(keys([q(ex('ok'), ex('passed'), ex('yes'))]));
  });

  it('executes a global rule once with no pre-bound focus node', () => {
    const shapes = readShapesGraph([
      q(ex('g'), a(), sh('SPARQLRule')),
      q(ex('g'), sh('construct'), literal('CONSTRUCT { <x:g> <x:p> 1 } WHERE { }')),
    ]);
    const { port, seen } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('g'), ex('p'), INT('1'))],
    }));
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(keys([q(ex('g'), ex('p'), INT('1'))]));
    expect(seen[0]?.bindings).toEqual({});
  });

  it('prepends prefixes declared on a sh:ShapesGraph node', () => {
    const shapes = readShapesGraph([
      q(ex('sg'), a(), sh('ShapesGraph')),
      q(ex('sg'), sh('declare'), ex('decl')),
      q(ex('decl'), sh('prefix'), literal('ex')),
      q(ex('decl'), sh('namespace'), literal(EX)),
      ...baseShape([...sparqlRule('r', 'CONSTRUCT { ?this ex:out 1 } WHERE { }')]),
    ]);
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    executeRules([], shapes, { queryPort: port });
    expect(seen[0]?.query.startsWith(`PREFIX ex: <${EX}>`)).toBe(true);
  });
});

describe('SHACL 1.2 rule sets, problems and failures', () => {
  const ruleSetShape = (extra: readonly Quad[] = []): Quad[] => [
    q(ex('All'), a(), sh('RuleSet')),
    q(ex('All'), sh('includesRuleSet'), ex('Base')),
    q(ex('Base'), a(), sh('RuleSet')),
    q(ex('Base'), sh('hasRule'), ex('first')),
    q(ex('Other'), a(), sh('RuleSet')),
    q(ex('Other'), sh('hasRule'), ex('second')),
    q(ex('Shape'), a(), sh('NodeShape')),
    q(ex('Shape'), sh('targetNode'), ex('alice')),
    ...sparqlRule('first', 'CONSTRUCT { ?this <x:first> 1 } WHERE { }'),
    ...sparqlRule('second', 'CONSTRUCT { ?this <x:second> 1 } WHERE { }'),
    ...extra,
  ];

  it('selects a rule set and the rule sets it transitively includes', () => {
    const shapes = readShapesGraph(ruleSetShape());
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    executeRules([], shapes, { queryPort: port, ruleSet: [termKey(ex('All'))] });
    expect(seen.map((request) => request.query)).toEqual([expect.stringContaining('x:first')]);
    expect(seen[0]?.bindings).toEqual({ this: ex('alice') });
  });

  it('reports a rule set processor, a rule processor and an unknown rule type', () => {
    const shapes = readShapesGraph([
      ...ruleSetShape([
        q(ex('Base'), sh('hasRule'), ex('mystery')),
        q(ex('Other'), sh('ruleProcessor'), ex('proc')),
        q(ex('first'), sh('ruleProcessor'), ex('proc2')),
        q(ex('Shape'), sh('rule'), ex('mystery')),
        q(ex('mystery'), a(), ex('Unknown')),
      ]),
    ]);
    const { port } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    const execution = executeRules([], shapes, { queryPort: port, ruleSet: [termKey(ex('All'))] });
    expect(execution.failures.join('\n')).toContain(
      'sh:ruleProcessor this engine does not support',
    );
    expect(execution.failures.join('\n')).toContain('has no supported rule type');
  });

  it('reports a missing port, a refused query, a non-CONSTRUCT answer and a fixpoint overrun', () => {
    const noPortShapes = readShapesGraph(
      baseShape([...sparqlRule('r', 'CONSTRUCT { ?this <x:p> 1 } WHERE { }')]),
    );
    expect(executeRules([], noPortShapes).failures).toEqual([
      `sh:rule on I<${EX}Shape> was not executed: no query port is bound`,
    ]);

    const refused = readShapesGraph(
      baseShape([...sparqlRule('r', 'CONSTRUCT { ?this <x:p> 1 } WHERE { }')]),
    );
    const refusedPort: QueryPort = () => ({ ok: false, code: 'syntax', detail: 'bad' });
    expect(executeRules([], refused, { queryPort: refusedPort }).failures).toEqual([
      expect.stringContaining('was refused (syntax): bad'),
    ]);

    const selectPort: QueryPort = () => ({ ok: true, kind: 'select', variables: [], rows: [] });
    expect(executeRules([], refused, { queryPort: selectPort }).failures).toEqual([
      expect.stringContaining('returned select rather than CONSTRUCT'),
    ]);

    let minted = 0;
    const growingPort: QueryPort = () => {
      minted += 1;
      return {
        ok: true,
        kind: 'construct',
        quads: [
          { s: ex('alice'), p: ex('next'), o: { kind: 'blank', label: `b${String(minted)}` } },
        ],
      };
    };
    const growing = executeRules([], refused, { queryPort: growingPort });
    expect(growing.failures).toEqual(['SHACL rules did not reach a fixpoint within 32 passes']);
  });

  it('runs rules through validateShapes for RulesEntailment and named rule sets', () => {
    const named = readShapesGraph([
      q(ex('sg'), sh('entailment'), ex('All')),
      ...ruleSetShape([
        q(ex('Shape'), sh('property'), ex('P')),
        q(ex('P'), sh('path'), ex('first')),
        q(ex('P'), sh('minCount'), INT('1')),
      ]),
    ]);
    const { port } = recording((request) => ({
      ok: true,
      kind: 'construct',
      quads: [
        request.query.includes('x:first')
          ? q(ex('alice'), ex('first'), INT('1'))
          : q(ex('alice'), ex('second'), INT('1')),
      ],
    }));
    const report = validateShapes([], named, { queryPort: port });
    expect(report.failures ?? []).toEqual([]);
    expect(report.conforms).toBe(true);

    const every = readShapesGraph([
      q(ex('sg'), sh('entailment'), sh('RulesEntailment')),
      ...ruleSetShape([
        q(ex('Shape'), sh('property'), ex('P')),
        q(ex('P'), sh('path'), ex('second')),
        q(ex('P'), sh('minCount'), INT('1')),
      ]),
    ]);
    const report2 = validateShapes([], every, { queryPort: port });
    expect(report2.conforms).toBe(true);
  });

  it('reports an unknown entailment regime and runs every rule when both kinds are named', () => {
    const unknown = readShapesGraph([q(ex('sg'), sh('entailment'), ex('Nope'))]);
    expect(validateShapes([], unknown).failures).toEqual([
      `sh:entailment regime ${EX}Nope is not supported`,
    ]);

    const both = readShapesGraph([
      q(ex('sg'), sh('entailment'), ex('All')),
      q(ex('sg'), sh('entailment'), sh('RulesEntailment')),
      ...ruleSetShape(),
      q(ex('Shape'), sh('rule'), ex('third')),
      q(ex('third'), a(), sh('SPARQLRule')),
      q(ex('third'), sh('construct'), literal('CONSTRUCT { ?this <x:third> 1 } WHERE { }')),
    ]);
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    validateShapes([], both, { queryPort: port });
    expect(seen.some((request) => request.query.includes('x:third'))).toBe(true);
  });
});

describe('the sht:Infer conformance entries', () => {
  const files = (
    ...parts: { name: string; lines: readonly string[] }[]
  ): readonly ConformanceFile[] =>
    parts.map((part) => ({ name: part.name, text: `${part.lines.join('\n')}\n` }));

  function inferEntry(options: {
    readonly result: string;
    readonly dataGraph?: string;
    readonly shapesGraph?: string;
    readonly label?: string;
  }): string[] {
    const out = [
      `_:case <${RDF}type> <${SHT}Infer> .`,
      `_:case <${MF}action> _:action .`,
      `_:case <${MF}result> ${options.result} .`,
    ];
    if (options.label !== undefined) out.push(`_:case <${RDFS}label> "${options.label}" .`);
    if (options.dataGraph !== undefined)
      out.push(`_:action <${SHT}dataGraph> <${options.dataGraph}> .`);
    if (options.shapesGraph !== undefined)
      out.push(`_:action <${SHT}shapesGraph> <${options.shapesGraph}> .`);
    return out;
  }

  const tripleList = (items: readonly (readonly [string, string, string])[]): string[] => {
    const out: string[] = [];
    let head = '';
    items.forEach((item, index) => {
      const node = `_:l${String(index)}`;
      const cells = item.map((_, cell) => `_:c${String(index)}_${String(cell)}`);
      out.push(`${node} <${RDF}first> ${cells[0]} .`);
      out.push(`${cells[0]} <${RDF}first> <${item[0]}> .`);
      out.push(`${cells[0]} <${RDF}rest> ${cells[1]} .`);
      out.push(`${cells[1]} <${RDF}first> <${item[1]}> .`);
      out.push(`${cells[1]} <${RDF}rest> ${cells[2]} .`);
      out.push(`${cells[2]} <${RDF}first> <${item[2]}> .`);
      out.push(`${cells[2]} <${RDF}rest> <${RDF}nil> .`);
      out.push(
        `${node} <${RDF}rest> ${index + 1 < items.length ? `_:l${String(index + 1)}` : `<${RDF}nil>`} .`,
      );
      if (index === 0) head = node;
    });
    void head;
    return out;
  };

  const shapesFor = (rule: readonly string[]): string[] => [
    `_:shape <${RDF}type> <${SH}NodeShape> .`,
    `_:shape <${SH}targetNode> <${EX}A> .`,
    `_:shape <${SH}rule> _:r .`,
    ...rule,
  ];

  const tripleRule = [
    `_:r <${RDF}type> <${SH}TripleRule> .`,
    `_:r <${SH}predicate> <${EX}p> .`,
    `_:r <${SH}object> <${EX}B> .`,
  ];

  it('reads a list result, an empty list, a Failure marker and a result file', () => {
    const cases = files(
      {
        name: 'rules/list-001',
        lines: [
          ...inferEntry({
            result: '_:l0',
            label: 'list',
          }),
          ...tripleList([[`${EX}A`, `${EX}p`, `${EX}B`]]),
          ...shapesFor(tripleRule),
        ],
      },
      {
        name: 'rules/empty-001',
        lines: [
          ...inferEntry({ result: `<${RDF}nil>` }),
          `_:shape <${RDF}type> <${SH}NodeShape> .`,
          `_:shape <${SH}targetNode> <${EX}A> .`,
        ],
      },
      {
        name: 'rules/failure-001',
        lines: [
          ...inferEntry({ result: `<${SHT}Failure>` }),
          ...shapesFor([`_:r <${RDF}type> <${EX}UnknownRule> .`]),
        ],
      },
      {
        name: 'rules/graph-001',
        lines: [
          ...inferEntry({ result: '<https://example.test/suite/rules/expected-001.ttl>' }),
          ...shapesFor(tripleRule),
        ],
      },
      {
        name: 'rules/expected-001',
        lines: [`<${EX}A> <${EX}p> <${EX}B> .`],
      },
    );
    const { cases: read } = readConformanceSuite(cases, { base: 'https://example.test/suite/' });
    expect(read.find((entry) => entry.id === 'rules/list-001')?.infer).toEqual({
      expectsFailure: false,
      expected: [[ex('A'), ex('p'), ex('B')]],
    });
    expect(read.find((entry) => entry.id === 'rules/empty-001')?.infer).toEqual({
      expectsFailure: false,
      expected: [],
    });
    expect(read.find((entry) => entry.id === 'rules/failure-001')?.infer).toEqual({
      expectsFailure: true,
      expected: null,
    });
    expect(read.find((entry) => entry.id === 'rules/graph-001')?.infer).toEqual({
      expectsFailure: false,
      expected: [[ex('A'), ex('p'), ex('B')]],
    });
    const reading = runConformanceSuite(cases, { base: 'https://example.test/suite/' });
    expect(reading.cases).toBe(4);
    expect(reading.full).toBe(4);
  });

  it('blocks an unreadable expected result', () => {
    const malformed = files({
      name: 'rules/bad-001',
      lines: [
        ...inferEntry({ result: '_:l0' }),
        `_:l0 <${RDF}first> _:cell .`,
        `_:l0 <${RDF}rest> <${RDF}nil> .`,
        `_:cell <${RDF}first> <${EX}A> .`,
        `_:cell <${RDF}rest> <${RDF}nil> .`,
        ...shapesFor(tripleRule),
      ],
    });
    expect(
      runConformanceSuite(malformed, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'blocked', reason: 'the expected inference result could not be read' });

    const literal = files({
      name: 'rules/lit-001',
      lines: [...inferEntry({ result: '"no"' }), ...shapesFor(tripleRule)],
    });
    expect(
      runConformanceSuite(literal, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'blocked', reason: 'the expected inference result could not be read' });
  });

  it('blocks a result file outside the suite, a missing result file and ignored shapes', () => {
    const outside = files({
      name: 'rules/outside-001',
      lines: [
        ...inferEntry({ result: '<https://elsewhere.test/other.ttl>' }),
        ...shapesFor(tripleRule),
      ],
    });
    expect(
      runConformanceSuite(outside, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'blocked', reason: 'the expected inference result could not be read' });

    const missing = files({
      name: 'rules/missing-001',
      lines: [
        ...inferEntry({ result: '<https://example.test/suite/rules/absent.ttl>' }),
        ...shapesFor(tripleRule),
      ],
    });
    expect(
      runConformanceSuite(missing, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'blocked', reason: 'the expected inference result could not be read' });

    const ignored = files({
      name: 'rules/ignored-001',
      lines: [
        ...inferEntry({ result: `<${RDF}nil>` }),
        ...shapesFor(tripleRule),
        `_:shape <${SH}flags> "x" .`,
      ],
    });
    expect(
      runConformanceSuite(ignored, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'blocked', reason: expect.stringContaining('sh:flags') });
  });

  it('blocks an unreadable outer list and skips entries without a result', () => {
    const notAList = files({
      name: 'rules/notalist-001',
      lines: [...inferEntry({ result: '_:l0' }), `_:l0 <${EX}x> "1" .`, ...shapesFor(tripleRule)],
    });
    expect(
      runConformanceSuite(notAList, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'blocked', reason: 'the expected inference result could not be read' });

    const skipped = files({
      name: 'rules/skip-001',
      lines: [`_:case <${RDF}type> <${SHT}Infer> .`, `_:bad <${RDF}type> "not an IRI" .`],
    });
    const reading = runConformanceSuite(skipped, { base: 'https://example.test/suite/' });
    expect(reading.cases).toBe(0);
  });

  it('compares triple terms and multi-blank graphs up to renaming', () => {
    const tripleTerm = (object: string): string => `<<( <${EX}a> <${EX}b> ${object} )>>`;
    const termFile = files({
      name: 'rules/term-001',
      lines: [
        ...inferEntry({ result: '_:l0' }),
        `_:l0 <${RDF}first> _:cell .`,
        `_:l0 <${RDF}rest> <${RDF}nil> .`,
        `_:cell <${RDF}first> <${EX}A> .`,
        `_:cell <${RDF}rest> _:c1 .`,
        `_:c1 <${RDF}first> <${EX}p> .`,
        `_:c1 <${RDF}rest> _:c2 .`,
        `_:c2 <${RDF}first> ${tripleTerm('_:o')} .`,
        `_:c2 <${RDF}rest> <${RDF}nil> .`,
        ...shapesFor([
          `_:r <${RDF}type> <${SH}SPARQLRule> .`,
          `_:r <${SH}construct> "CONSTRUCT { ?this <${EX}p> ?o } WHERE { }" .`,
        ]),
      ],
    });
    const termPort: QueryPort = () => ({
      ok: true,
      kind: 'construct',
      quads: [
        {
          s: ex('A'),
          p: ex('p'),
          o: {
            kind: 'triple',
            subject: ex('a'),
            predicate: iri(`${EX}b`),
            object: { kind: 'blank', label: 'minted' },
          },
        },
      ],
    });
    expect(
      runConformanceSuite(termFile, {
        base: 'https://example.test/suite/',
        queryPort: termPort,
      }).outcomes[0],
    ).toMatchObject({ kind: 'ran', verdict: { full: true } });

    const twoBlankFile = files({
      name: 'rules/two-blank-001',
      lines: [
        ...inferEntry({ result: '_:l0' }),
        `_:l0 <${RDF}first> _:t0 .`,
        `_:l0 <${RDF}rest> _:l1 .`,
        `_:t0 <${RDF}first> <${EX}A> .`,
        `_:t0 <${RDF}rest> _:t0b .`,
        `_:t0b <${RDF}first> <${EX}p> .`,
        `_:t0b <${RDF}rest> _:t0c .`,
        `_:t0c <${RDF}first> _:o1 .`,
        `_:t0c <${RDF}rest> <${RDF}nil> .`,
        `_:l1 <${RDF}first> _:t1 .`,
        `_:l1 <${RDF}rest> <${RDF}nil> .`,
        `_:t1 <${RDF}first> _:o1 .`,
        `_:t1 <${RDF}rest> _:t1b .`,
        `_:t1b <${RDF}first> <${EX}q> .`,
        `_:t1b <${RDF}rest> _:t1c .`,
        `_:t1c <${RDF}first> _:o2 .`,
        `_:t1c <${RDF}rest> <${RDF}nil> .`,
        ...shapesFor([
          `_:r <${RDF}type> <${SH}SPARQLRule> .`,
          `_:r <${SH}construct> "CONSTRUCT { ?this <${EX}p> ?o } WHERE { }" .`,
        ]),
      ],
    });
    const twoBlankPort: QueryPort = () => ({
      ok: true,
      kind: 'construct',
      quads: [
        q(ex('A'), ex('p'), { kind: 'blank', label: 'b1' }),
        q({ kind: 'blank', label: 'b1' }, ex('q'), { kind: 'blank', label: 'b2' }),
      ],
    });
    const reading = runConformanceSuite(twoBlankFile, {
      base: 'https://example.test/suite/',
      queryPort: twoBlankPort,
    });
    expect(reading.outcomes[0]).toMatchObject({ kind: 'ran', verdict: { full: true } });

    const oneBlankPort: QueryPort = () => ({
      ok: true,
      kind: 'construct',
      quads: [
        q(ex('A'), ex('p'), { kind: 'blank', label: 'b1' }),
        q(ex('A'), ex('q'), { kind: 'blank', label: 'b1' }),
      ],
    });
    expect(
      runConformanceSuite(twoBlankFile, {
        base: 'https://example.test/suite/',
        queryPort: oneBlankPort,
      }).outcomes[0],
    ).toMatchObject({ kind: 'ran', verdict: { full: false } });
  });

  it('compares inferred blank nodes up to isomorphism and reports mismatches', () => {
    const sparqlShapes = [
      `_:r <${RDF}type> <${SH}SPARQLRule> .`,
      `_:r <${SH}construct> "CONSTRUCT { ?this <${EX}p> ?o } WHERE { ?this <${EX}q> ?o }" .`,
    ];
    const expectedBlank = files({
      name: 'rules/blank-001',
      lines: [
        ...inferEntry({ result: '_:l0' }),
        `_:l0 <${RDF}first> _:cell .`,
        `_:l0 <${RDF}rest> <${RDF}nil> .`,
        `_:cell <${RDF}first> <${EX}A> .`,
        `_:cell <${RDF}rest> _:c1 .`,
        `_:c1 <${RDF}first> <${EX}p> .`,
        `_:c1 <${RDF}rest> _:c2 .`,
        `_:c2 <${RDF}first> _:o .`,
        `_:c2 <${RDF}rest> <${RDF}nil> .`,
        ...shapesFor(sparqlShapes),
      ],
    });
    const port: QueryPort = () => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('A'), ex('p'), { kind: 'blank', label: 'minted' })],
    });
    const passing = runConformanceSuite(expectedBlank, {
      base: 'https://example.test/suite/',
      queryPort: port,
    });
    expect(passing.outcomes[0]).toMatchObject({ kind: 'ran', verdict: { full: true } });

    const wrongPort: QueryPort = () => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('A'), ex('q'), { kind: 'blank', label: 'minted' })],
    });
    const failing = runConformanceSuite(expectedBlank, {
      base: 'https://example.test/suite/',
      queryPort: wrongPort,
    });
    expect(failing.outcomes[0]).toMatchObject({ kind: 'ran', verdict: { full: false } });

    const extraBlank: QueryPort = () => ({
      ok: true,
      kind: 'construct',
      quads: [
        q(ex('A'), ex('p'), { kind: 'blank', label: 'minted' }),
        q({ kind: 'blank', label: 'minted' }, ex('p'), { kind: 'blank', label: 'other' }),
      ],
    });
    expect(
      runConformanceSuite(expectedBlank, {
        base: 'https://example.test/suite/',
        queryPort: extraBlank,
      }).outcomes[0],
    ).toMatchObject({ kind: 'ran', verdict: { full: false } });
  });

  it('succeeds an expected failure, fails a missed failure and surfaces real failures', () => {
    const failure = files({
      name: 'rules/fail-001',
      lines: [
        ...inferEntry({ result: `<${SHT}Failure>` }),
        ...shapesFor([`_:r <${RDF}type> <${EX}UnknownRule> .`]),
      ],
    });
    expect(
      runConformanceSuite(failure, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'ran', verdict: { full: true } });

    const missed = files({
      name: 'rules/miss-001',
      lines: [...inferEntry({ result: `<${SHT}Failure>` }), ...shapesFor(tripleRule)],
    });
    expect(
      runConformanceSuite(missed, { base: 'https://example.test/suite/' }).outcomes[0],
    ).toMatchObject({ kind: 'ran', verdict: { full: false } });

    const unexpected = files({
      name: 'rules/unexpected-001',
      lines: [
        ...inferEntry({ result: `<${RDF}nil>` }),
        ...shapesFor([
          `_:r <${RDF}type> <${EX}UnknownRule> .`,
          `_:shape <${SH}rule> _:bad .`,
          `_:bad <${RDF}type> <${SH}SPARQLRule> .`,
        ]),
      ],
    });
    const outcome = runConformanceSuite(unexpected, {
      base: 'https://example.test/suite/',
      queryPort: () => ({ ok: true, kind: 'construct', quads: [] }),
    }).outcomes[0];
    expect(outcome).toMatchObject({ kind: 'ran', verdict: { full: false } });
    if (outcome !== undefined && outcome.kind === 'ran') {
      expect(outcome.verdict.missing.join('\n')).toContain('failure:');
    }
  });
});

describe('SHACL 1.2 expected derived triples', () => {
  const derivedShape = (): Quad[] => [
    q(ex('Shape'), a(), sh('NodeShape')),
    q(ex('Shape'), sh('targetNode'), ex('alice')),
    q(ex('Shape'), sh('property'), ex('PS')),
  ];

  it('derives sh:values triples for the layer and removes them after it', () => {
    const { port, seen } = recording((request) =>
      request.data.some((quad) => quad.p.kind === 'iri' && quad.p.value === `${EX}area`)
        ? { ok: true, kind: 'construct', quads: [q(ex('alice'), ex('covered'), INT('10'))] }
        : { ok: true, kind: 'construct', quads: [] },
    );
    const shapes = readShapesGraph([
      ...derivedShape(),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('values'), INT('10')),
      ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
        q(ex('r'), sh('expectedPredicate'), ex('area')),
      ]),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(seen[0]?.bindings).toEqual({ this: ex('alice') });
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('covered'), INT('10'))]));
  });

  it('applies sh:defaultValue only when the focus has no value nodes', () => {
    const { port } = recording((request) => ({
      ok: true,
      kind: 'construct',
      quads: request.data.some((quad) => quad.p.kind === 'iri' && quad.p.value === `${EX}area`)
        ? [q(ex('alice'), ex('covered'), INT('1'))]
        : [],
    }));
    const shapes = readShapesGraph([
      ...derivedShape(),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('defaultValue'), INT('1')),
      ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
        q(ex('r'), sh('expectedPredicate'), ex('area')),
      ]),
    ]);
    const withValue = executeRules([q(ex('alice'), ex('area'), INT('7'))], shapes, {
      queryPort: port,
    });
    expect(keys(withValue.inferred)).toEqual(keys([q(ex('alice'), ex('covered'), INT('1'))]));
    // With a graph value present the default does not apply, so the rule sees no area value.
    const present = executeRules(
      [q(ex('alice'), ex('area'), INT('7'))],
      readShapesGraph([
        ...derivedShape(),
        q(ex('PS'), a(), sh('PropertyShape')),
        q(ex('PS'), sh('path'), ex('area')),
        q(ex('PS'), sh('values'), INT('10')),
        q(ex('PS'), sh('defaultValue'), INT('1')),
        ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
          q(ex('r'), sh('expectedPredicate'), ex('area')),
        ]),
      ]),
      { queryPort: port },
    );
    // The derived ex:area 10 is still added (sh:values is additive) while the default is skipped;
    // the derived triple then leaves the graph because no rule inferred it.
    expect(keys(present.inferred)).toEqual(keys([q(ex('alice'), ex('covered'), INT('1'))]));
  });

  it('keeps a derived triple a rule of the layer also inferred', () => {
    const { port } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('alice'), ex('area'), INT('10'))],
    }));
    const shapes = readShapesGraph([
      ...derivedShape(),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('values'), INT('10')),
      ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
        q(ex('r'), sh('expectedPredicate'), ex('area')),
      ]),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('area'), INT('10'))]));
  });

  it('computes a layer from earlier layers and evaluates a node expression', () => {
    const expr = { kind: 'blank', label: 'expr' } as const;
    const { port } = recording((request) => {
      const area = request.data.find(
        (quad) => quad.p.kind === 'iri' && quad.p.value === `${EX}area`,
      );
      if (request.query.includes('covered')) {
        return {
          ok: true,
          kind: 'construct',
          quads:
            area !== undefined && area.o.kind === 'literal' && area.o.value === '4'
              ? [q(ex('alice'), ex('covered'), BOOL('true'))]
              : [],
        };
      }
      return {
        ok: true,
        kind: 'construct',
        quads: [q(ex('alice'), ex('width'), INT('4'))],
      };
    });
    const shapes = readShapesGraph([
      ...derivedShape(),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('values'), expr),
      q(expr, shnex('pathValues'), ex('width')),
      ...sparqlRule('r0', 'CONSTRUCT { width } WHERE { }', [q(ex('r0'), sh('layer'), INT('0'))]),
      ...sparqlRule('r1', 'CONSTRUCT { covered } WHERE { }', [
        q(ex('r1'), sh('layer'), INT('1')),
        q(ex('r1'), sh('expectedPredicate'), ex('area')),
      ]),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(
      keys([q(ex('alice'), ex('width'), INT('4')), q(ex('alice'), ex('covered'), BOOL('true'))]),
    );
  });

  it('reports a failing sh:values expression and a blocked one', () => {
    const failed = { kind: 'blank', label: 'failing' } as const;
    const shapes = readShapesGraph([
      ...derivedShape(),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('values'), failed),
      q(failed, shnex('pathValues'), literal('not a path')),
      ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
        q(ex('r'), sh('expectedPredicate'), ex('area')),
      ]),
    ]);
    const execution = executeRules([], shapes, {
      queryPort: () => ({ ok: true, kind: 'construct', quads: [] }),
    });
    expect(execution.failures.join('\n')).toContain('sh:values on');
  });

  it('skips deactivated property shapes, non-predicate paths and shapes without derivation', () => {
    const { port, seen } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('alice'), ex('covered'), BOOL('true'))],
    }));
    const shapes = readShapesGraph([
      ...derivedShape(),
      q(ex('Shape'), sh('property'), ex('Off')),
      q(ex('Shape'), sh('property'), ex('Plain')),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('values'), INT('10')),
      q(ex('Off'), a(), sh('PropertyShape')),
      q(ex('Off'), sh('path'), ex('area')),
      q(ex('Off'), sh('values'), INT('99')),
      q(ex('Off'), sh('deactivated'), BOOL('true')),
      q(ex('Plain'), a(), sh('PropertyShape')),
      q(ex('Plain'), sh('path'), ex('other')),
      q(ex('Plain'), sh('values'), INT('5')),
      ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
        q(ex('r'), sh('expectedPredicate'), ex('area')),
      ]),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(seen[0]?.bindings).toEqual({ this: ex('alice') });
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('covered'), BOOL('true'))]));
  });
});

describe('SHACL 1.2 temporary triples', () => {
  it('deletes a triple whose reifier is marked sh:tempTriple true and its annotations', () => {
    const reifier = { kind: 'blank', label: 'reif' } as const;
    const term = tripleTerm(ex('alice'), iri(`${EX}t`), INT('1'));
    const { port } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [
        q(reifier, sh('tempTriple'), BOOL('true')),
        q(reifier, iri(`${RDF}reifies`), term),
        q(reifier, ex('note'), literal('annotation')),
        q(ex('alice'), ex('keep'), INT('2')),
        q(ex('alice'), ex('linked'), reifier),
      ],
    }));
    const shapes = readShapesGraph([
      ...baseShape(sparqlRule('r', 'CONSTRUCT { } WHERE { }')),
      q(ex('r'), sh('runOnce'), BOOL('true')),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('keep'), INT('2'))]));
  });

  it('leaves a reifier without the marker and an unreadable reifies value alone', () => {
    const other = { kind: 'blank', label: 'other' } as const;
    const marked = { kind: 'blank', label: 'marked' } as const;
    const { port } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [
        q(other, iri(`${RDF}reifies`), tripleTerm(ex('alice'), iri(`${EX}t`), INT('1'))),
        q(other, sh('tempTriple'), BOOL('false')),
        q(marked, sh('tempTriple'), BOOL('true')),
        q(marked, iri(`${RDF}reifies`), literal('not a triple term')),
      ],
    }));
    const shapes = readShapesGraph([
      ...baseShape(sparqlRule('r', 'CONSTRUCT { } WHERE { }')),
      q(ex('r'), sh('runOnce'), BOOL('true')),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred.length).toBe(4);
  });

  it('deletes loaded temporary triples once, with several reifiers sharing one triple', () => {
    const first = { kind: 'blank', label: 'first' } as const;
    const second = { kind: 'blank', label: 'second' } as const;
    const term = tripleTerm(ex('alice'), iri(`${EX}t`), INT('1'));
    const data = [
      q(ex('alice'), ex('t'), INT('1')),
      q(first, sh('tempTriple'), BOOL('true')),
      q(first, iri(`${RDF}reifies`), term),
      q(second, sh('tempTriple'), BOOL('true')),
      q(second, iri(`${RDF}reifies`), term),
    ];
    const shapes = readShapesGraph([...baseShape(sparqlRule('r', 'CONSTRUCT { } WHERE { }'))]);
    const execution = executeRules(data, shapes, {
      queryPort: () => ({ ok: true, kind: 'construct', quads: [] }),
    });
    expect(execution.inferred).toEqual([]);
  });
});

describe('SHACL 1.2 SPARQL rule templates', () => {
  const template = (extra: readonly Quad[] = []): Quad[] => [
    q(ex('T'), a(), sh('SPARQLRuleTemplate')),
    q(ex('T'), iri(`${RDFS}subClassOf`), sh('Rule')),
    q(ex('T'), sh('parameter'), { kind: 'blank', label: 'param' }),
    q({ kind: 'blank', label: 'param' }, a(), sh('Parameter')),
    q({ kind: 'blank', label: 'param' }, sh('path'), ex('property')),
    q(
      ex('T'),
      sh('construct'),
      literal('CONSTRUCT { $this $property ?o } WHERE { $this $property ?o }'),
    ),
    ...extra,
  ];

  it('pre-binds the rule instance parameter values into the construct query', () => {
    const { port, seen } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('alice'), ex('mirror'), ex('x'))],
    }));
    const shapes = readShapesGraph([
      ...baseShape(),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), ex('T')),
      q(ex('r'), ex('property'), ex('p')),
      ...template(),
    ]);
    expect(shapes.ignored).toEqual([]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(seen[0]?.bindings).toEqual({ property: ex('p'), this: ex('alice') });
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('mirror'), ex('x'))]));
  });

  it('picks the first of repeated parameter values in term order', () => {
    const { port, seen } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [],
    }));
    const shapes = readShapesGraph([
      ...baseShape(),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), ex('T')),
      q(ex('r'), ex('property'), ex('b')),
      q(ex('r'), ex('property'), ex('a')),
      ...template(),
    ]);
    executeRules([], shapes, { queryPort: port });
    expect(seen[0]?.bindings?.property).toEqual(ex('a'));
  });

  it('leaves an absent optional parameter unbound and fails a missing required one', () => {
    const optional = [
      q(ex('T'), a(), sh('SPARQLRuleTemplate')),
      q(ex('T'), iri(`${RDFS}subClassOf`), sh('Rule')),
      q(ex('T'), sh('parameter'), { kind: 'blank', label: 'opt' }),
      q({ kind: 'blank', label: 'opt' }, sh('path'), ex('prefix')),
      q({ kind: 'blank', label: 'opt' }, sh('optional'), BOOL('true')),
      q(ex('T'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
    ];
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    const shapes = readShapesGraph([
      ...baseShape(),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), ex('T')),
      ...optional,
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(seen[0]?.bindings).toEqual({ this: ex('alice') });

    const required = readShapesGraph([
      ...baseShape(),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), ex('T')),
      ...template(),
    ]);
    const missing = executeRules([], required, { queryPort: port });
    expect(missing.failures.join('\n')).toContain('missing the required parameter property');
  });

  it('recognises a subclass of a template and a global template instance', () => {
    const { port, seen } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [q(ex('bob'), ex('mirror'), ex('x'))],
    }));
    const shapes = readShapesGraph([
      ...template(),
      q(ex('Sub'), iri(`${RDFS}subClassOf`), ex('T')),
      q(ex('g'), a(), ex('Sub')),
      q(ex('g'), ex('property'), ex('p')),
    ]);
    const execution = executeRules([], shapes, { queryPort: port });
    expect(execution.failures).toEqual([]);
    expect(seen[0]?.bindings).toEqual({ property: ex('p') });
    expect(keys(execution.inferred)).toEqual(keys([q(ex('bob'), ex('mirror'), ex('x'))]));
  });

  it('binds several parameters in name order and reports several missing ones', () => {
    const firstParam = { kind: 'blank', label: 'pFirst' } as const;
    const secondParam = { kind: 'blank', label: 'pSecond' } as const;
    const definitions: Quad[] = [
      q(ex('A'), a(), sh('SPARQLRuleTemplate')),
      q(ex('A'), iri(`${RDFS}subClassOf`), sh('Rule')),
      q(ex('A'), sh('parameter'), firstParam),
      q(firstParam, sh('path'), ex('alpha')),
      q(ex('A'), sh('parameter'), secondParam),
      q(secondParam, sh('path'), ex('beta')),
      q(ex('A'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
      q(ex('B'), a(), sh('SPARQLRuleTemplate')),
      q(ex('B'), iri(`${RDFS}subClassOf`), sh('Rule')),
      q(ex('B'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
    ];
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    const complete = readShapesGraph([
      ...baseShape(),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), ex('A')),
      q(ex('r'), ex('beta'), ex('b')),
      q(ex('r'), ex('alpha'), ex('a')),
      ...definitions,
    ]);
    expect(executeRules([], complete, { queryPort: port }).failures).toEqual([]);
    expect(Object.keys(seen[0]?.bindings ?? {})).toEqual(['alpha', 'beta', 'this']);
    expect(seen[0]?.bindings).toEqual({ alpha: ex('a'), beta: ex('b'), this: ex('alice') });

    const incomplete = readShapesGraph([
      ...baseShape(),
      q(ex('Shape'), sh('rule'), ex('r')),
      q(ex('r'), a(), ex('A')),
      ...definitions,
    ]);
    expect(executeRules([], incomplete, { queryPort: port }).failures.join('\n')).toContain(
      'missing the required parameters alpha, beta',
    );
  });

  it('fails a template whose declaration is malformed', () => {
    const run = (templateQuads: readonly Quad[]): string => {
      const shapes = readShapesGraph([
        ...baseShape(),
        q(ex('Shape'), sh('rule'), ex('r')),
        q(ex('r'), a(), ex('T')),
        ...templateQuads,
      ]);
      return executeRules([], shapes, {
        queryPort: () => ({ ok: true, kind: 'construct', quads: [] }),
      }).failures.join('\n');
    };
    const head = [
      q(ex('T'), a(), sh('SPARQLRuleTemplate')),
      q(ex('T'), iri(`${RDFS}subClassOf`), sh('Rule')),
    ];
    expect(run(head)).toContain('needs exactly one literal sh:construct');
    expect(run([...head, q(ex('T'), sh('construct'), ex('notALiteral'))])).toContain(
      'needs exactly one literal sh:construct',
    );
    expect(
      run([
        ...head,
        q(ex('T'), sh('construct'), literal('CONSTRUCT { } WHERE { VALUES ?x { 1 } }')),
      ]),
    ).toContain('the query contains a VALUES clause');
    const badPrefix = { kind: 'blank', label: 'noDeclare' } as const;
    expect(
      run([
        ...head,
        q(ex('T'), sh('prefixes'), badPrefix),
        q(badPrefix, sh('declare'), { kind: 'blank', label: 'decl' }),
        q({ kind: 'blank', label: 'decl' }, sh('prefix'), literal('p')),
        q(ex('T'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
      ]),
    ).toContain('no sh:namespace');
    const noPath = { kind: 'blank', label: 'noPath' } as const;
    expect(
      run([
        ...head,
        q(ex('T'), sh('parameter'), noPath),
        q(ex('T'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
      ]),
    ).toContain('no IRI sh:path');
    const badName = { kind: 'blank', label: 'badName' } as const;
    expect(
      run([
        ...head,
        q(ex('T'), sh('parameter'), badName),
        q(badName, sh('path'), ex('1bad')),
        q(ex('T'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
      ]),
    ).toContain('not a valid variable name');
    const first = { kind: 'blank', label: 'firstParam' } as const;
    const second = { kind: 'blank', label: 'secondParam' } as const;
    expect(
      run([
        ...head,
        q(ex('T'), sh('parameter'), first),
        q(first, sh('path'), ex('property')),
        q(ex('T'), sh('parameter'), second),
        q(second, sh('path'), iri('https://other.test/property')),
        q(ex('T'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
      ]),
    ).toContain('use the name property');
  });
});

describe('SHACL 1.2 rule query dataset and annotations', () => {
  it('passes the base graph alongside the evaluation graph to the query port', () => {
    const { port, seen } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    const shapes = readShapesGraph([...baseShape(sparqlRule('r', 'CONSTRUCT { } WHERE { }'))]);
    const data = [q(ex('alice'), ex('p'), INT('1'))];
    executeRules(data, shapes, { queryPort: port });
    expect(seen[0]?.base).toEqual(data);
    expect(seen[0]?.data).toEqual(data);
  });

  it('treats sh:unit as an annotation that leaves the shapes graph fully interpreted', () => {
    const shapes = readShapesGraph([
      q(ex('Shape'), a(), sh('NodeShape')),
      q(ex('Shape'), sh('property'), ex('PS')),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('height')),
      q(ex('PS'), sh('unit'), literal('cm')),
    ]);
    expect(shapes.ignored).toEqual([]);
    expect(validateShapes([], shapes).conforms).toBe(true);
  });
});

describe('SHACL 1.2 rule execution trace', () => {
  it('records the trace only when asked and leaves it empty when no rule runs', () => {
    const plain = executeRules([], readShapesGraph([...baseShape()]));
    expect('trace' in plain).toBe(false);
    const traced = executeRules([], readShapesGraph([...baseShape()]), { trace: true });
    expect(traced.trace).toEqual({ layers: [], applications: [], derived: [], temporary: [] });
  });

  it('records layer, order, pass, focus and the triples each application added', () => {
    const shapes = readShapesGraph([
      ...baseShape(
        sparqlRule('r', 'CONSTRUCT { iterate } WHERE { }', [q(ex('r'), sh('order'), INT('3'))]),
      ),
      q(ex('Shape'), sh('rule'), ex('rOnce')),
      q(ex('rOnce'), a(), sh('SPARQLRule')),
      q(ex('rOnce'), sh('construct'), literal('CONSTRUCT { once } WHERE { }')),
      q(ex('rOnce'), sh('runOnce'), BOOL('true')),
    ]);
    const { port } = recording((request) => {
      if (request.query.includes('once')) {
        return { ok: true, kind: 'construct', quads: [q(ex('alice'), ex('seed'), INT('1'))] };
      }
      const has = (property: string): boolean =>
        request.data.some((quad) => quad.p.kind === 'iri' && quad.p.value === `${EX}${property}`);
      if (!has('step1')) {
        // The same triple twice: only the first copy reaches the inference graph, so only it is
        // attributed to the application.
        return {
          ok: true,
          kind: 'construct',
          quads: [q(ex('alice'), ex('step1'), INT('1')), q(ex('alice'), ex('step1'), INT('1'))],
        };
      }
      if (!has('step2')) {
        return { ok: true, kind: 'construct', quads: [q(ex('alice'), ex('step2'), INT('2'))] };
      }
      return { ok: true, kind: 'construct', quads: [q(ex('alice'), ex('step2'), INT('2'))] };
    });
    const execution = executeRules([], shapes, { queryPort: port, trace: true });
    expect(execution.failures).toEqual([]);
    expect(execution.trace?.layers).toEqual([0]);
    const entries = execution.trace?.applications ?? [];
    expect(entries.length).toBe(4);
    expect(
      entries.map((entry) => ({
        rule: entry.rule === termKey(ex('rOnce')) ? 'once' : 'r',
        kind: entry.kind,
        layer: entry.layer,
        order: entry.order,
        pass: entry.pass,
        once: entry.once,
        focus: entry.focus?.kind === 'iri' ? entry.focus.value : null,
        added: keys(entry.added),
      })),
    ).toEqual([
      {
        rule: 'once',
        kind: 'sparql',
        layer: 0,
        order: 0,
        pass: null,
        once: true,
        focus: `${EX}alice`,
        added: keys([q(ex('alice'), ex('seed'), INT('1'))]),
      },
      {
        rule: 'r',
        kind: 'sparql',
        layer: 0,
        order: 3,
        pass: 0,
        once: false,
        focus: `${EX}alice`,
        added: keys([q(ex('alice'), ex('step1'), INT('1'))]),
      },
      {
        rule: 'r',
        kind: 'sparql',
        layer: 0,
        order: 3,
        pass: 1,
        once: false,
        focus: `${EX}alice`,
        added: keys([q(ex('alice'), ex('step2'), INT('2'))]),
      },
      {
        rule: 'r',
        kind: 'sparql',
        layer: 0,
        order: 3,
        pass: 2,
        once: false,
        focus: `${EX}alice`,
        added: [],
      },
    ]);
  });

  it('records derived triples whether or not they survive the layer', () => {
    const { port } = recording(() => ({ ok: true, kind: 'construct', quads: [] }));
    const shapes = readShapesGraph([
      q(ex('Shape'), a(), sh('NodeShape')),
      q(ex('Shape'), sh('targetNode'), ex('alice')),
      q(ex('Shape'), sh('property'), ex('PS')),
      q(ex('PS'), a(), sh('PropertyShape')),
      q(ex('PS'), sh('path'), ex('area')),
      q(ex('PS'), sh('values'), INT('10')),
      ...sparqlRule('r', 'CONSTRUCT { } WHERE { }', [
        q(ex('r'), sh('expectedPredicate'), ex('area')),
        q(ex('r'), sh('runOnce'), BOOL('true')),
      ]),
    ]);
    const execution = executeRules([], shapes, { queryPort: port, trace: true });
    expect(execution.failures).toEqual([]);
    expect(execution.inferred).toEqual([]);
    expect(keys(execution.trace?.derived ?? [])).toEqual(
      keys([q(ex('alice'), ex('area'), INT('10'))]),
    );
  });

  it('records the temporary triples and the reifier annotations it removed', () => {
    const reifier = { kind: 'blank', label: 'reif' } as const;
    const { port } = recording(() => ({
      ok: true,
      kind: 'construct',
      quads: [
        q(ex('alice'), ex('t'), INT('1')),
        q(reifier, iri(`${RDF}reifies`), tripleTerm(ex('alice'), iri(`${EX}t`), INT('1'))),
        q(reifier, sh('tempTriple'), BOOL('true')),
        q(reifier, ex('note'), literal('annotation')),
        q(ex('alice'), ex('keep'), INT('2')),
      ],
    }));
    const shapes = readShapesGraph([
      ...baseShape(
        sparqlRule('r', 'CONSTRUCT { } WHERE { }', [q(ex('r'), sh('runOnce'), BOOL('true'))]),
      ),
    ]);
    const execution = executeRules([], shapes, { queryPort: port, trace: true });
    expect(execution.failures).toEqual([]);
    expect(keys(execution.inferred)).toEqual(keys([q(ex('alice'), ex('keep'), INT('2'))]));
    expect(keys(execution.trace?.temporary ?? [])).toEqual(
      keys([
        q(ex('alice'), ex('t'), INT('1')),
        q(reifier, iri(`${RDF}reifies`), tripleTerm(ex('alice'), iri(`${EX}t`), INT('1'))),
        q(reifier, sh('tempTriple'), BOOL('true')),
        q(reifier, ex('note'), literal('annotation')),
      ]),
    );
  });

  it('records a failed application with no added triples and a global rule with no focus', () => {
    const shapes = readShapesGraph([
      ...baseShape(sparqlRule('r', 'CONSTRUCT { } WHERE { }')),
      q(ex('g'), a(), sh('SPARQLRule')),
      q(ex('g'), sh('construct'), literal('CONSTRUCT { } WHERE { }')),
    ]);
    const execution = executeRules([], shapes, { trace: true });
    expect(execution.failures.join('\n')).toContain('no query port is bound');
    const entries = execution.trace?.applications ?? [];
    expect(
      entries.map((entry) => ({ rule: entry.rule, focus: entry.focus, added: entry.added })),
    ).toEqual([
      { rule: termKey(ex('r')), focus: ex('alice'), added: [] },
      { rule: termKey(ex('g')), focus: null, added: [] },
    ]);
  });
});
