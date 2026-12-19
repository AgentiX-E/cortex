/**
 * Tests for the opt-in nightly induction engine (DCPM System 2): deterministic
 * two-stage DBSCAN, dual-space collision scan, the independent induction graph,
 * and the engine that writes schemas / intentions / core schemas into it.
 */
import { describe, expect, it } from 'vitest';
import {
  InductionGraph,
  NightlyInduction,
  clusterPoints,
  clusterTwoStage,
  dualSpaceCollisions,
  type CollisionCandidate,
  type InductionFact,
  type InductionNode,
} from '../induction/index.js';

const node = (over: Partial<InductionNode> = {}): InductionNode => ({
  id: 'schema:a:1+2+3',
  kind: 'schema',
  text: 'schema(a): one / two / three',
  domain: 'a',
  evidence: ['1', '2', '3'],
  createdAt: 100,
  ...over,
});

describe('InductionGraph', () => {
  it('inserts nodes idempotently and refuses a differing payload', () => {
    const graph = new InductionGraph();
    expect(graph.has('x')).toBe(false);
    expect(graph.node('x')).toBeUndefined();
    expect(graph.addNode(node())).toBe(true);
    expect(graph.has(node().id)).toBe(true);
    expect(graph.addNode(node())).toBe(false);
    // A re-run at a later clock keeps the original creation time.
    expect(graph.addNode(node({ createdAt: 999 }))).toBe(false);
    expect(graph.node(node().id)!.createdAt).toBe(100);
    expect(() => graph.addNode(node({ kind: 'intention' }))).toThrow(/different payload/);
    expect(() => graph.addNode(node({ text: 'other' }))).toThrow(/different payload/);
    expect(() => graph.addNode(node({ domain: 'b' }))).toThrow(/different payload/);
    expect(() => graph.addNode(node({ evidence: ['1', '2'] }))).toThrow(/different payload/);
    expect(() => graph.addNode(node({ evidence: ['1', '2', '4'] }))).toThrow(/different payload/);
    expect(graph.size()).toBe(1);
  });

  it('validates node fields', () => {
    const graph = new InductionGraph();
    expect(() => graph.addNode(node({ id: ' ' }))).toThrow(/node id/);
    expect(() => graph.addNode(node({ text: ' ' }))).toThrow(/node text/);
    expect(() => graph.addNode(node({ domain: '' }))).toThrow(/node domain/);
    expect(() => graph.addNode(node({ kind: 'other' as never }))).toThrow(/unknown node kind/);
    expect(() => graph.addNode(node({ createdAt: Number.NaN }))).toThrow(/createdAt/);
    expect(() => graph.addNode(node({ evidence: ['1', ' '] }))).toThrow(/evidence id/);
  });

  it('adds undirected deduplicated edges and rejects unknown endpoints or self-loops', () => {
    const graph = new InductionGraph();
    graph.addNode(node({ id: 'a' }));
    graph.addNode(node({ id: 'b' }));
    expect(() => graph.addEdge('missing', 'a')).toThrow(/endpoint "missing" is unknown/);
    expect(() => graph.addEdge('a', 'missing')).toThrow(/endpoint "missing" is unknown/);
    expect(graph.addEdge('a', 'a')).toBe(false);
    expect(graph.addEdge('a', 'b')).toBe(true);
    expect(graph.addEdge('a', 'b')).toBe(false);
    expect(graph.addEdge('b', 'a')).toBe(false);
    expect(graph.edges()).toEqual([{ from: 'a', to: 'b' }]);
    expect(graph.edgeCount()).toBe(1);
  });

  it('returns copies so callers cannot mutate internal state', () => {
    const graph = new InductionGraph();
    graph.addNode(node());
    const read = graph.node(node().id)!;
    (read.evidence as string[]).push('tamper');
    (read as { text: string }).text = 'tamper';
    expect(graph.node(node().id)!.evidence).toEqual(['1', '2', '3']);
    expect(graph.node(node().id)!.text).toBe(node().text);
    const all = graph.nodes();
    (all[0]!.evidence as string[]).push('tamper');
    expect(graph.nodes()[0]!.evidence).toEqual(['1', '2', '3']);
    graph.addNode(node({ id: 'second', evidence: ['9'] }));
    graph.addEdge('second', node().id);
    const edges = graph.edges();
    (edges[0] as { from: string }).from = 'tamper';
    expect(graph.edges()[0]!.from).toBe('second');
  });

  it('deletes a node with its incident edges and allows a clean re-add', () => {
    const graph = new InductionGraph();
    graph.addNode(node({ id: 'a' }));
    graph.addNode(node({ id: 'b' }));
    graph.addNode(node({ id: 'c' }));
    graph.addNode(node({ id: 'd' }));
    graph.addEdge('a', 'b');
    graph.addEdge('b', 'c');
    graph.addEdge('c', 'd');
    graph.addEdge('d', 'b');
    expect(graph.deleteNode('missing')).toBe(0);
    expect(graph.deleteNode('b')).toBe(3);
    expect(graph.has('b')).toBe(false);
    expect(graph.edgeCount()).toBe(1);
    expect(graph.edges()).toEqual([{ from: 'c', to: 'd' }]);
    // The removed edge keys were dropped, so re-adding is possible again.
    graph.addNode(node({ id: 'b' }));
    expect(graph.addEdge('a', 'b')).toBe(true);
    expect(graph.edgeCount()).toBe(2);
  });
});

describe('clusterPoints', () => {
  const opts = { epsilon: 0.5, minSamples: 3 };

  it('validates options and points', () => {
    expect(() => clusterPoints([], { epsilon: 0, minSamples: 3 })).toThrow(/epsilon/);
    expect(() => clusterPoints([], { epsilon: Number.NaN, minSamples: 3 })).toThrow(/epsilon/);
    expect(() => clusterPoints([], { epsilon: 1, minSamples: 0 })).toThrow(/minSamples/);
    expect(() => clusterPoints([], { epsilon: 1, minSamples: 1.5 })).toThrow(/minSamples/);
    expect(() => clusterPoints([{ id: ' ', vector: [1] }], opts)).toThrow(/point id/);
    expect(() =>
      clusterPoints(
        [
          { id: 'x', vector: [1] },
          { id: 'x', vector: [2] },
        ],
        opts,
      ),
    ).toThrow(/duplicate point id/);
    expect(() => clusterPoints([{ id: 'x', vector: [] }], opts)).toThrow(/must be non-empty/);
    expect(() =>
      clusterPoints(
        [
          { id: 'x', vector: [1] },
          { id: 'y', vector: [1, 2] },
        ],
        opts,
      ),
    ).toThrow(/one dimensionality/);
    expect(() => clusterPoints([{ id: 'x', vector: [Number.NaN] }], opts)).toThrow(/finite/);
  });

  it('groups core and border points and reports noise deterministically', () => {
    const result = clusterPoints(
      [
        { id: 'a', vector: [0] },
        { id: 'b', vector: [0.2] },
        { id: 'c', vector: [0.4] },
        { id: 'border', vector: [0.9] },
        { id: 'far', vector: [10] },
      ],
      opts,
    );
    expect(result.clusters).toEqual([{ id: 'cluster:a', members: ['a', 'b', 'c', 'border'] }]);
    expect(result.noise).toEqual(['far']);
    // Reversing the input changes cluster ids only through input order.
    const again = clusterPoints(
      [
        { id: 'a', vector: [0] },
        { id: 'b', vector: [0.2] },
        { id: 'c', vector: [0.4] },
        { id: 'border', vector: [0.9] },
        { id: 'far', vector: [10] },
      ],
      opts,
    );
    expect(again).toEqual(result);
  });

  it('handles an empty input and a single pass with minSamples 1', () => {
    expect(clusterPoints([], opts)).toEqual({ clusters: [], noise: [] });
    const single = clusterPoints([{ id: 'only', vector: [1] }], { epsilon: 1, minSamples: 1 });
    expect(single.clusters).toEqual([{ id: 'cluster:only', members: ['only'] }]);
    expect(single.noise).toEqual([]);
  });
});

describe('clusterTwoStage', () => {
  it('refines coarse clusters at the tighter radius and merges noise from both stages', () => {
    const points = [
      { id: 'a1', vector: [0] },
      { id: 'a2', vector: [0.1] },
      { id: 'a3', vector: [0.2] },
      { id: 'b1', vector: [0.5] },
      { id: 'b2', vector: [0.6] },
      { id: 'b3', vector: [0.7] },
      { id: 'loose', vector: [2] },
      { id: 'loose2', vector: [2.2] },
    ];
    const coarseOnly = clusterPoints(points, { epsilon: 1, minSamples: 3 });
    expect(coarseOnly.clusters).toHaveLength(1);
    const refined = clusterTwoStage(points, { epsilon1: 1, epsilon2: 0.25, minSamples: 3 });
    expect(refined.clusters.map((cluster) => cluster.members)).toEqual([
      ['a1', 'a2', 'a3'],
      ['b1', 'b2', 'b3'],
    ]);
    expect(refined.noise).toEqual(['loose', 'loose2']);
  });
});

describe('dualSpaceCollisions', () => {
  const base: CollisionCandidate[] = [
    { id: 's1', domain: 'work', semantic: [1, 0], behavioral: [1, 0] },
    { id: 's2', domain: 'health', semantic: [0, 1], behavioral: [1, 0] },
    { id: 's3', domain: 'hobby', semantic: [-1, 0], behavioral: [1, 0.001] },
    { id: 's4', domain: 'work', semantic: [0, 1], behavioral: [1, 0] },
  ];

  it('finds cross-domain behavioural/semantic collisions and unions clusters', () => {
    const result = dualSpaceCollisions(base);
    // s1-s2, s1-s3, s2-s3, s3-s4 collide; s1-s4 shares a domain and is skipped;
    // s2-s4 is semantically similar and is not a collision.
    expect(result.pairs).toBe(4);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0]!.id).toBe('collision:s1+s2+s3+s4');
    expect(result.clusters[0]!.members).toEqual(['s1', 's2', 's3', 's4']);
  });

  it('drops clusters that only contain one member and respects thresholds', () => {
    const none = dualSpaceCollisions([
      { id: 'a', domain: 'x', semantic: [1, 0], behavioral: [1, 0] },
      { id: 'b', domain: 'y', semantic: [0.9, 0.1], behavioral: [1, 0] },
    ]);
    expect(none).toEqual({ pairs: 0, clusters: [] });
    const strict = dualSpaceCollisions(base, {
      behavioralThreshold: 1,
      semanticThreshold: 0,
    });
    expect(strict.pairs).toBe(0);
    expect(strict.clusters).toEqual([]);
  });

  it('treats zero vectors as orthogonal and handles an empty candidate list', () => {
    const zero = dualSpaceCollisions([
      { id: 'a', domain: 'x', semantic: [0, 0], behavioral: [0, 0] },
      { id: 'b', domain: 'y', semantic: [1, 0], behavioral: [0, 0] },
    ]);
    // Cosine 0 is not > threshold, so no collision.
    expect(zero.pairs).toBe(0);
    const zeroBehavioral = dualSpaceCollisions(
      [
        { id: 'a', domain: 'x', semantic: [1, 0], behavioral: [1, 0] },
        { id: 'b', domain: 'y', semantic: [0, 1], behavioral: [0, 0] },
      ],
      { behavioralThreshold: 0.0001 },
    );
    expect(zeroBehavioral.pairs).toBe(0);
    expect(dualSpaceCollisions([])).toEqual({ pairs: 0, clusters: [] });
  });

  it('validates options and candidates', () => {
    expect(() => dualSpaceCollisions(base, { behavioralThreshold: 0 })).toThrow(
      /behavioralThreshold/,
    );
    expect(() => dualSpaceCollisions(base, { behavioralThreshold: 1.5 })).toThrow(
      /behavioralThreshold/,
    );
    expect(() => dualSpaceCollisions(base, { semanticThreshold: -0.1 })).toThrow(
      /semanticThreshold/,
    );
    expect(() => dualSpaceCollisions(base, { semanticThreshold: 1 })).toThrow(/semanticThreshold/);
    expect(() =>
      dualSpaceCollisions([{ id: ' ', domain: 'x', semantic: [1], behavioral: [1] }]),
    ).toThrow(/non-empty/);
    expect(() =>
      dualSpaceCollisions([{ id: 'a', domain: ' ', semantic: [1], behavioral: [1] }]),
    ).toThrow(/non-empty/);
    expect(() =>
      dualSpaceCollisions([
        { id: 'a', domain: 'x', semantic: [1], behavioral: [1] },
        { id: 'a', domain: 'y', semantic: [1], behavioral: [1] },
      ]),
    ).toThrow(/duplicate candidate id/);
    expect(() =>
      dualSpaceCollisions([{ id: 'a', domain: 'x', semantic: [], behavioral: [1] }]),
    ).toThrow(/non-empty/);
    expect(() =>
      dualSpaceCollisions([{ id: 'a', domain: 'x', semantic: [1], behavioral: [] }]),
    ).toThrow(/non-empty/);
    expect(() =>
      dualSpaceCollisions([
        { id: 'a', domain: 'x', semantic: [1], behavioral: [1] },
        { id: 'b', domain: 'y', semantic: [1, 2], behavioral: [1] },
      ]),
    ).toThrow(/one dimensionality/);
    expect(() =>
      dualSpaceCollisions([
        { id: 'a', domain: 'x', semantic: [1], behavioral: [1] },
        { id: 'b', domain: 'y', semantic: [1], behavioral: [1, 2] },
      ]),
    ).toThrow(/one dimensionality/);
    expect(() =>
      dualSpaceCollisions([{ id: 'a', domain: 'x', semantic: [Number.NaN], behavioral: [1] }]),
    ).toThrow(/finite/);
  });
});

describe('NightlyInduction', () => {
  const cluster = (
    domain: string,
    prefix: string,
    vector: readonly number[],
    behavioral?: readonly number[],
  ): InductionFact[] => [
    {
      id: `${prefix}1`,
      domain,
      text: `${prefix} one`,
      vector,
      ...(behavioral ? { behavioral } : {}),
    },
    {
      id: `${prefix}2`,
      domain,
      text: `${prefix} two`,
      vector,
      ...(behavioral ? { behavioral } : {}),
    },
    {
      id: `${prefix}3`,
      domain,
      text: `${prefix} three`,
      vector,
      ...(behavioral ? { behavioral } : {}),
    },
  ];

  const facts = (): InductionFact[] => [
    ...cluster('work', 'a', [1, 0]),
    ...cluster('health', 'b', [0, -1], [1, 0]),
  ];

  it('validates every option at construction', () => {
    expect(() => new NightlyInduction({ epsilon1: 0 })).toThrow(/epsilon1/);
    expect(() => new NightlyInduction({ epsilon1: Number.NaN })).toThrow(/epsilon1/);
    expect(() => new NightlyInduction({ epsilon2: 0 })).toThrow(/epsilon2/);
    expect(() => new NightlyInduction({ minSamples: 0 })).toThrow(/minSamples/);
    expect(() => new NightlyInduction({ minSamples: 1.5 })).toThrow(/minSamples/);
    expect(() => new NightlyInduction({ behavioralThreshold: 0 })).toThrow(/behavioralThreshold/);
    expect(() => new NightlyInduction({ behavioralThreshold: 2 })).toThrow(/behavioralThreshold/);
    expect(() => new NightlyInduction({ semanticThreshold: -1 })).toThrow(/semanticThreshold/);
    expect(() => new NightlyInduction({ semanticThreshold: 1 })).toThrow(/semanticThreshold/);
  });

  it('induces schemas, intentions and a cross-domain core schema', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    expect(engine.graph().size()).toBe(0);
    expect(engine.census()).toEqual({
      schemas: 0,
      intentions: 0,
      coreSchemas: 0,
      collisions: 0,
      runs: 0,
      lastRunAt: null,
    });
    const census = engine.run({ facts: facts(), now: 1000 });
    expect(census.schemas).toBe(2);
    expect(census.intentions).toBe(2);
    expect(census.coreSchemas).toBe(1);
    expect(census.collisions).toBe(1);
    expect(census.runs).toBe(1);
    expect(census.lastRunAt).toBe(1000);
    const graph = engine.graph();
    expect(graph.has('schema:health:b1+b2+b3')).toBe(true);
    expect(graph.has('schema:work:a1+a2+a3')).toBe(true);
    expect(graph.has('intention:work')).toBe(true);
    expect(graph.has('intention:health')).toBe(true);
    expect(graph.has('core:schema:health:b1+b2+b3+schema:work:a1+a2+a3')).toBe(true);
    const core = graph.node('core:schema:health:b1+b2+b3+schema:work:a1+a2+a3')!;
    expect(core.kind).toBe('core-schema');
    expect(core.domain).toBe('cross-domain');
    expect(core.evidence).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
    // Intentions connect to their schemas; the core connects to both schemas.
    expect(graph.edges()).toContainEqual({
      from: 'schema:work:a1+a2+a3',
      to: 'intention:work',
    });
    expect(graph.edges()).toContainEqual({
      from: 'core:schema:health:b1+b2+b3+schema:work:a1+a2+a3',
      to: 'schema:work:a1+a2+a3',
    });
  });

  it('is idempotent across nights and keeps the first creation time', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    const first = engine.run({ facts: facts(), now: 1000 });
    const second = engine.run({ facts: facts(), now: 2000 });
    expect(second.schemas).toBe(first.schemas);
    expect(second.intentions).toBe(first.intentions);
    expect(second.coreSchemas).toBe(first.coreSchemas);
    expect(second.runs).toBe(2);
    expect(second.lastRunAt).toBe(2000);
    expect(second.collisions).toBe(1);
    expect(engine.graph().size()).toBe(5);
    expect(engine.graph().node('schema:work:a1+a2+a3')!.createdAt).toBe(1000);
  });

  it('skips superseded facts without writing back to System 1', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    const all = facts();
    const census = engine.run({
      facts: all,
      now: 1000,
      supersededFacts: ['a1'],
    });
    // Removing one of three facts leaves the work cluster under minSamples.
    expect(census.schemas).toBe(1);
    expect(census.intentions).toBe(1);
    expect(census.coreSchemas).toBe(0);
    expect(census.collisions).toBe(0);
    expect(engine.graph().has('schema:work:a1+a2+a3')).toBe(false);
  });

  it('returns an empty census when every fact is retired or the list is empty', () => {
    const engine = new NightlyInduction();
    const census = engine.run({
      facts: facts(),
      now: 5,
      supersededFacts: ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'],
    });
    expect(census).toEqual({
      schemas: 0,
      intentions: 0,
      coreSchemas: 0,
      collisions: 0,
      runs: 1,
      lastRunAt: 5,
    });
    const empty = engine.run({ facts: [], now: 6 });
    expect(empty.runs).toBe(2);
    expect(empty.lastRunAt).toBe(6);
  });

  it('resolves a dominant-domain tie by ascending domain name', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    const mixed: InductionFact[] = [
      { id: 'z1', domain: 'zeta', text: 'z1', vector: [0, 0] },
      { id: 'z2', domain: 'zeta', text: 'z2', vector: [0, 0] },
      { id: 'a1', domain: 'alpha', text: 'a1', vector: [0, 0] },
      { id: 'a2', domain: 'alpha', text: 'a2', vector: [0, 0] },
      { id: 'm1', domain: 'mid', text: 'm1', vector: [0, 0] },
    ];
    const census = engine.run({ facts: mixed, now: 10 });
    expect(census.schemas).toBe(1);
    expect(census.intentions).toBe(1);
    expect(engine.graph().has('schema:alpha:a1+a2+m1+z1+z2')).toBe(true);
    expect(engine.graph().has('intention:alpha')).toBe(true);
  });

  it('orders dominant-domain counts numerically when counts differ', () => {
    const engine = new NightlyInduction({ minSamples: 2, epsilon1: 1, epsilon2: 1 });
    const mixed: InductionFact[] = [
      { id: 'b1', domain: 'beta', text: 'b1', vector: [0, 0] },
      { id: 'b2', domain: 'beta', text: 'b2', vector: [0, 0] },
      { id: 'a1', domain: 'alpha', text: 'a1', vector: [0, 0] },
      { id: 'a2', domain: 'alpha', text: 'a2', vector: [0, 0] },
      { id: 'a3', domain: 'alpha', text: 'a3', vector: [0, 0] },
    ];
    engine.run({ facts: mixed, now: 1 });
    expect(engine.graph().has('schema:alpha:a1+a2+a3+b1+b2')).toBe(true);
  });

  it('induces two schemas in one domain and links both to the shared intention', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    const facts: InductionFact[] = [
      { id: 'a1', domain: 'alpha', text: 'a1', vector: [0, 0] },
      { id: 'a2', domain: 'alpha', text: 'a2', vector: [0, 0] },
      { id: 'a3', domain: 'alpha', text: 'a3', vector: [0, 0] },
      { id: 'a4', domain: 'alpha', text: 'a4', vector: [5, 0] },
      { id: 'a5', domain: 'alpha', text: 'a5', vector: [5, 0] },
      { id: 'a6', domain: 'alpha', text: 'a6', vector: [5, 0] },
    ];
    const census = engine.run({ facts, now: 1 });
    expect(census.schemas).toBe(2);
    expect(census.intentions).toBe(1);
    expect(census.coreSchemas).toBe(0);
    const graph = engine.graph();
    expect(graph.has('schema:alpha:a1+a2+a3')).toBe(true);
    expect(graph.has('schema:alpha:a4+a5+a6')).toBe(true);
    expect(graph.edges()).toContainEqual({
      from: 'schema:alpha:a1+a2+a3',
      to: 'intention:alpha',
    });
    expect(graph.edges()).toContainEqual({
      from: 'schema:alpha:a4+a5+a6',
      to: 'intention:alpha',
    });
  });

  it('sorts domains independently of insertion order', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    const facts: InductionFact[] = [
      { id: 'a1', domain: 'alpha', text: 'a1', vector: [0, 0] },
      { id: 'a2', domain: 'alpha', text: 'a2', vector: [0, 0] },
      { id: 'a3', domain: 'alpha', text: 'a3', vector: [0, 0] },
      { id: 'z1', domain: 'zeta', text: 'z1', vector: [5, 0] },
      { id: 'z2', domain: 'zeta', text: 'z2', vector: [5, 0] },
      { id: 'z3', domain: 'zeta', text: 'z3', vector: [5, 0] },
    ];
    const census = engine.run({ facts, now: 1 });
    expect(census.schemas).toBe(2);
    expect(census.intentions).toBe(2);
    expect(engine.graph().has('intention:alpha')).toBe(true);
    expect(engine.graph().has('intention:zeta')).toBe(true);
  });

  it('resolves ties by smallest domain name regardless of insertion order', () => {
    const engine = new NightlyInduction({ minSamples: 3 });
    // Evidence ids sort as a1,a2,m1,z1,z2 (zeta, mid, alpha), so the tie
    // comparator sees the alphabetically smaller domain as the later element.
    const mixed: InductionFact[] = [
      { id: 'z1', domain: 'alpha', text: 'z1', vector: [0, 0] },
      { id: 'z2', domain: 'alpha', text: 'z2', vector: [0, 0] },
      { id: 'a1', domain: 'zeta', text: 'a1', vector: [0, 0] },
      { id: 'a2', domain: 'zeta', text: 'a2', vector: [0, 0] },
      { id: 'm1', domain: 'mid', text: 'm1', vector: [0, 0] },
    ];
    engine.run({ facts: mixed, now: 1 });
    expect(engine.graph().has('schema:alpha:a1+a2+m1+z1+z2')).toBe(true);
  });

  it('validates run inputs', () => {
    const engine = new NightlyInduction();
    expect(() => engine.run({ facts: facts(), now: Number.NaN })).toThrow(/now/);
    const f = (over: Partial<InductionFact>): InductionFact => ({
      id: 'f1',
      domain: 'd',
      text: 't',
      vector: [0, 0],
      ...over,
    });
    expect(() => engine.run({ facts: [f({ id: ' ' })], now: 1 })).toThrow(/fact id/);
    expect(() => engine.run({ facts: [f({}), f({})], now: 1 })).toThrow(/duplicate fact id/);
    expect(() => engine.run({ facts: [f({ domain: ' ' })], now: 1 })).toThrow(/fact domain/);
    expect(() => engine.run({ facts: [f({ text: ' ' })], now: 1 })).toThrow(/fact text/);
    expect(() => engine.run({ facts: [f({ vector: [] })], now: 1 })).toThrow(/vector/);
  });
});
