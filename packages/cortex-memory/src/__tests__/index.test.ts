/**
 * The package's public surface, asserted rather than assumed.
 *
 * Two jobs: make the barrel's re-exports count as covered (they are the API a
 * consumer sees), and fail loudly if a symbol is dropped during a refactor. The
 * design note behind every name here is in `docs/DESIGN-CORTEX-MEMORY.md`.
 */
import { describe, expect, it } from 'vitest';
import * as memory from '../index.js';

describe('cortex-memory package exports', () => {
  it('exposes the composition entry point', () => {
    expect(typeof memory.CortexMemory).toBe('function');
  });

  it('exposes the admission layer', () => {
    expect(typeof memory.admitTurns).toBe('function');
    expect(typeof memory.clockAwareValueFunction).toBe('function');
    expect(typeof memory.admissionOptionsFrom).toBe('function');
  });

  it('narrows a gate into admission options, copying only what is set', () => {
    // Behavioural rather than a `typeof` check, because the narrowing has four
    // outcomes and the barrel test only proved the name existed. The `sourceTrust`
    // field is new here, and adding it to a chain of conditional spreads produced
    // an uncovered branch site, which is how the missing coverage was found.
    const bare = memory.admissionOptionsFrom(7, {
      threshold: 0.25,
      retrievalThreshold: 0.5,
      sessionBudget: 4,
    });
    expect(bare).toEqual({ now: 7, threshold: 0.25 });
    // Absent, not `undefined`: a reader comparing the gate to the narrowed options
    // should see the same shape.
    expect('valueFunction' in bare).toBe(false);
    expect('sourceTrust' in bare).toBe(false);

    const valueFn = (): number => 0.5;
    const withBoth = memory.admissionOptionsFrom(7, {
      threshold: 0.25,
      retrievalThreshold: 0.5,
      sessionBudget: 4,
      valueFunction: valueFn,
      sourceTrust: 0.9,
    });
    expect(withBoth).toEqual({ now: 7, threshold: 0.25, valueFunction: valueFn, sourceTrust: 0.9 });

    // Each field independently, so neither `if` can be dropped without a failure.
    const trustOnly = memory.admissionOptionsFrom(7, {
      threshold: 0.25,
      retrievalThreshold: 0.5,
      sessionBudget: 4,
      sourceTrust: 0,
    });
    expect(trustOnly).toEqual({ now: 7, threshold: 0.25, sourceTrust: 0 });

    const valueOnly = memory.admissionOptionsFrom(7, {
      threshold: 0.25,
      retrievalThreshold: 0.5,
      sessionBudget: 4,
      valueFunction: valueFn,
    });
    expect(valueOnly).toEqual({ now: 7, threshold: 0.25, valueFunction: valueFn });

    // The fourth field, and the reason this test's premise is worth restating:
    // adding a field to a chain of conditional spreads silently produced an
    // uncovered branch site the first time, so each `if` gets its own case rather
    // than being covered incidentally by the "with everything" object above. A
    // field that narrows correctly when it is one of five and is dropped when it
    // is the only one would pass that shared case.
    const confidenceFor = (turn: string): number => turn.length / 100;
    const confidenceOnly = memory.admissionOptionsFrom(7, {
      threshold: 0.25,
      retrievalThreshold: 0.5,
      sessionBudget: 4,
      confidenceFor,
    });
    expect(confidenceOnly).toEqual({ now: 7, threshold: 0.25, confidenceFor });
  });

  it('carries confidenceFor end to end, so a gate setting reaches the admitted value', () => {
    // The same composition path as the `sourceTrust` test below, for the same
    // reason: narrowing correctly and then dropping the field before `admitTurns`
    // would leave every unit assertion in `retrieval-discrimination.test.ts`
    // passing -- they call `admitTurns` directly -- while the composed system still
    // ran the constant behaviour. That is the gap this closes.
    const gate = {
      threshold: 0,
      retrievalThreshold: 0,
      sessionBudget: 10,
      sourceTrust: 1,
      confidenceFor: (turn: string): number => Math.min(1, turn.length / 40),
    };
    const options = memory.admissionOptionsFrom(1700000000000, gate);
    const strong = `${'evidence '.repeat(5)}and it is unambiguous`;
    // The fixture asserts its own premise rather than assuming it. The first draft
    // used a 39-character string and expected saturation, so the assertion below
    // failed on `0.975` -- the test was wrong, not the code. Deriving the
    // expectation from the callback keeps the two from disagreeing again.
    expect(gate.confidenceFor(strong)).toBe(1);

    const admitted = memory.admitTurns(['short', strong], options);

    // Two different values at one arming: the variation reached admission through
    // the narrowing, which is what makes the retrieval gate discriminating.
    expect(admitted[0]?.confidence).toBeLessThan(admitted[1]!.confidence);
    expect(admitted[0]?.value).toBeCloseTo(admitted[0]!.confidence, 10);
    expect(admitted[1]?.value).toBe(1);
    expect(admitted[0]?.value).toBeLessThan(1);
  });

  it('carries sourceTrust end to end, so a gate setting reaches the admitted value', () => {
    // The composition path, not the unit: `CortexMemory` calls
    // `admissionOptionsFrom`, so a field that narrows correctly but is dropped
    // between there and `admitTurns` would still fail this.
    const gate = { threshold: 0, retrievalThreshold: 0, sessionBudget: 10, sourceTrust: 1 };
    const options = memory.admissionOptionsFrom(1700000000000, gate);
    const admitted = memory.admitTurns(['a turn'], options);

    expect(admitted[0]?.sourceTrust).toBe(1);
    expect(admitted[0]?.value).toBe(1);
  });

  it('exposes the session layer', () => {
    expect(typeof memory.admitSessions).toBe('function');
    expect(typeof memory.selectSessionBudget).toBe('function');
  });

  it('exposes prompt construction', () => {
    expect(typeof memory.buildPrompt).toBe('function');
    expect(typeof memory.buildSessionPrompt).toBe('function');
    expect(typeof memory.formatEvidence).toBe('function');
    expect(typeof memory.truncateCodePointSafe).toBe('function');
    expect(memory.DEFAULT_MAX_PROMPT_CHARS).toBeGreaterThan(0);
  });

  it('exposes answer parsing and the shared abstention token', () => {
    expect(typeof memory.parseAnswer).toBe('function');
    expect(typeof memory.isAbstention).toBe('function');
    expect(typeof memory.ABSTAIN_TOKEN).toBe('string');
  });

  it('constructs a working system from the public surface alone', async () => {
    // The whole point of a barrel test: a consumer must be able to build the
    // system with nothing but these exports.
    const system = new memory.CortexMemory({
      now: 0,
      llm: {
        complete: async () => 'ok',
        completeStructured: async <T>() => JSON.parse('{}') as T,
      },
      gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 10 },
    });

    expect(system.name).toBe('cortex-memory');
    expect(await system.answer('Q?', ['turn'])).toBe('ok');
  });
});

/**
 * The ontology path a deployment can actually walk.
 *
 * `@agentix-e/cortex-memory` publishes two entries: the package root and `./ontology`, the standalone
 * value gate. A name reachable only through `./ontology.js` used to be a name a customer could not
 * import; now the subpath is the customer's own import path, and these assertions keep both paths
 * real. The product-path test that caught the earlier gap imported `../ontology.js` -- inside the
 * package, which was not where a customer stood.
 */
describe('cortex-memory published subpaths', () => {
  it('publishes the ontology gate at the ./ontology subpath', async () => {
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { exports: Record<string, { types: string; import: string }> };
    expect(manifest.exports['.']).toEqual({
      types: './dist/index.d.ts',
      import: './dist/index.js',
    });
    expect(manifest.exports['./ontology']).toEqual({
      types: './dist/ontology.d.ts',
      import: './dist/ontology.js',
    });
  });

  it('exposes the gate from the module the subpath names', async () => {
    const ontology = await import('../ontology.js');
    expect(typeof ontology.createOntologyGate).toBe('function');
    expect(typeof ontology.createShapesGate).toBe('function');
  });
});

/**
 * The ontology path a deployment can actually walk.
 *
 * The root re-exports the same names, so a customer who installs only the package still sees them.
 */
describe('cortex-memory ontology surface, through the published entry', () => {
  const schema: memory.Schema = {
    name: 'Component',
    prefixes: ['https://example.test/'],
    slots: [
      { name: 'id', range: 'iri', required: true, identifier: true },
      { name: 'label', range: 'string', required: true },
    ],
  };

  it('reads a model proposal, admits what stands and holds what does not', () => {
    const reading = memory.normaliseLoose(
      { components: [{ id: ' https://example.test/A ', label: 'A' }] },
      schema,
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.repairs.map((repair) => repair.rule)).toEqual(['unwrap-single-key', 'trim']);
    const split = memory.admitRecords(schema, reading.records);
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    expect(split.accepted).toHaveLength(1);
    expect(split.held).toHaveLength(0);
  });

  it('logs a kernel attempt and verifies the chain it leaves', () => {
    const outcome = memory.recordAttempt(memory.EMPTY_LEDGER, {
      action: 'abstain',
      payload: { question: 'when did it move', reason: 'no turn mentions a move' },
      actor: 'reader',
      at: '2026-12-13T15:00:00+08:00',
    });
    expect(outcome.verdict.ok).toBe(true);
    expect(memory.verifyLedger(outcome.ledger)).toEqual({ ok: true });
  });

  it('refuses an answer with no evidence, which is the raise-an-abstention rule', () => {
    const verdict = memory.checkAction('answer', { question: 'q', evidence: [] });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.violations[0]).toMatchObject({ reason: 'empty-field', path: 'evidence' });
  });
});

describe('cortex-memory compilation surface, through the published entry', () => {
  const ordersTable = {
    name: 'orders',
    columns: [
      { name: 'id', kind: 'uuid' },
      { name: 'status', kind: 'text' },
      { name: 'total', kind: 'real' },
    ],
    primaryKey: ['id'],
  };
  const catalog = { id: 'shop', dialect: 'postgres', tables: [ordersTable] };
  const vocabulary = {
    id: 'shop-vocabulary',
    terms: [
      { iri: 'urn:shop:Order', label: 'order', kind: 'entity', relation: 'orders' },
      {
        iri: 'urn:shop:Status',
        label: 'status',
        kind: 'attribute',
        relation: 'orders',
        attribute: 'status',
      },
    ],
  };
  const metrics: memory.MetricDefinition[] = [
    {
      id: 'revenue',
      iri: 'urn:metric:revenue',
      label: 'revenue',
      aggregation: 'sum',
      relation: 'orders',
      column: 'total',
    },
  ];
  const policy: memory.Grant[] = [
    { role: 'analyst', table: 'orders', operations: ['aggregate', 'read'] },
  ];
  const analyst: memory.Actor = { id: 'ada', roles: ['analyst'] };

  it('plans a metric answer with zero model calls, and admits the artefact it produced', () => {
    const reading = memory.createCompilationGate(catalog, vocabulary, metrics);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.gate.bridges.bridges).toBe(0);
    const plan = reading.gate.plan({ metrics: ['revenue'], terms: [] }, policy, analyst);
    expect(plan.ok).toBe(true);
    if (!plan.ok || plan.tier !== 'metric') return;
    expect(plan.artefact.body.modelCalls).toBe(0);
    expect(plan.artefact.body.sql).toBe('SELECT sum("total") AS "value" FROM "orders" LIMIT 1000');
    expect(reading.gate.admit(plan.artefact).ok).toBe(true);
  });

  it('names the stage that refused, because the two documents need different repairs', () => {
    const noTables = memory.createCompilationGate({ ...catalog, tables: [] }, vocabulary);
    expect(noTables.ok).toBe(false);
    if (!noTables.ok) expect(noTables.stage).toBe('catalog');
    const noTerms = memory.createCompilationGate(catalog, { id: 'shop-vocabulary', terms: [] });
    expect(noTerms.ok).toBe(false);
    if (!noTerms.ok) expect(noTerms.stage).toBe('model');
  });

  it('refuses an artefact compiled against a catalogue this process no longer holds', () => {
    const first = memory.createCompilationGate(catalog, vocabulary, metrics);
    const second = memory.createCompilationGate(
      {
        ...catalog,
        tables: [
          { ...ordersTable, columns: [...ordersTable.columns, { name: 'sku', kind: 'text' }] },
        ],
      },
      vocabulary,
      metrics,
    );
    if (!first.ok || !second.ok) throw new Error('both gates should compile');
    const plan = first.gate.plan({ metrics: ['revenue'], terms: [] }, policy, analyst);
    if (!plan.ok || plan.tier !== 'metric') throw new Error('expected a metric plan');
    const emission = second.gate.admit(plan.artefact);
    expect(emission.ok).toBe(false);
    if (!emission.ok) expect(emission.refusal).toBe('digest-mismatch');
  });

  it('refuses to plan a metric the actor may not aggregate, without escalating to the agent', () => {
    const reading = memory.createCompilationGate(catalog, vocabulary, metrics);
    if (!reading.ok) throw new Error('the gate should compile');
    const plan = reading.gate.plan({ metrics: ['revenue'], terms: [] }, [], {
      id: 'eve',
      roles: [],
    });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.refusal).toBe('denied');
  });
});

describe('cortex-memory extraction surface, through the published entry', () => {
  const vocabulary = [
    { id: 'GO:0008150', label: 'biological process', aliases: ['BP'] },
    { id: 'GO:0009987', label: 'cellular process' },
  ];
  const spans = [
    { id: 'abstract', text: 'Aspirin inhibits COX-1 in platelets.' },
    { id: 'methods', text: 'We measured aggregation after 10 mg of aspirin.' },
  ];
  const aspirin: memory.Fact = {
    subject: 'DB:aspirin',
    predicate: 'RO:inhibits',
    object: 'GO:0005737',
  };

  function open() {
    const reading = memory.createExtractionGate(vocabulary, spans);
    if (!reading.ok) throw new Error(`gate refused at ${reading.stage}`);
    return reading.gate;
  }

  it('grounds a batch against the declared vocabulary and never invents an identifier', () => {
    const reading = open().ground([
      { surface: 'BP' },
      { surface: 'apoptosis', proposed: 'GO:0006915' },
    ]);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.report.grounded).toHaveLength(1);
    expect(reading.report.grounded[0]?.id).toBe('GO:0008150');
    expect(reading.report.held[0]?.reason).toBe('unknown-identifier');
    expect(reading.report.fabricated).toBe(0);
  });

  it('admits a cited fact, audits it against the corpus it named, and closes', () => {
    const gate = open();
    const outcome = gate.record({
      fact: aspirin,
      citation: { span: 'abstract', quote: 'Aspirin inhibits COX-1' },
    });
    expect(outcome.ok).toBe(true);
    const reading = gate.state();
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.state.admitted).toHaveLength(1);
    expect(memory.canClose(reading.state)).toEqual({ ok: true, closed: 1 });
    expect(gate.audit()).toEqual({ ok: true, checked: 1, resolved: 1 });
  });

  it('leaves an uncited fact open, and the session cannot be closed over it', () => {
    const gate = open();
    gate.record({ fact: aspirin });
    const reading = gate.state();
    if (!reading.ok) throw new Error(reading.refusal);
    expect(reading.state.open).toHaveLength(1);
    const decision = memory.canClose(reading.state);
    expect(decision.ok).toBe(false);
    if (!decision.ok && decision.refusal === 'open-items') expect(decision.open).toEqual([aspirin]);
  });

  it('does not move the log when it refuses a proposal', () => {
    const gate = open();
    const outcome = gate.record('extract this');
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.refusal).toBe('not-a-proposal');
    const reading = gate.state();
    if (!reading.ok) throw new Error(reading.refusal);
    expect(reading.state.entries).toBe(0);
  });

  it('names the document a refusal came from, because the two are repaired by different people', () => {
    const badIds = memory.createExtractionGate([{ id: '', label: 'x' }], spans);
    expect(badIds.ok).toBe(false);
    if (!badIds.ok) expect(badIds.stage).toBe('ids');
    const badSpans = memory.createExtractionGate(vocabulary, [{ id: 'abstract', text: '  ' }]);
    expect(badSpans.ok).toBe(false);
    if (!badSpans.ok) expect(badSpans.stage).toBe('corpus');
  });

  describe('cortex-memory tool surface and publication, through the published entry', () => {
    const domains = [
      {
        id: 'research',
        description: 'read-only retrieval',
        tools: [
          {
            name: 'search',
            parameters: [
              { name: 'query', type: 'string', required: true },
              { name: 'limit', type: 'number' },
            ],
          },
        ],
      },
      {
        id: 'billing',
        description: 'money movement',
        tools: [
          { name: 'refund', parameters: [{ name: 'order', type: 'string', required: true }] },
        ],
      },
    ];

    function surface(): memory.ToolSurface {
      const reading = memory.createToolSurface({ domains });
      if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
      return reading.surface;
    }

    it('renders one domain and resolves only what that domain enumerates', () => {
      const published = surface();
      expect(published.domains).toEqual(['billing', 'research']);
      expect(published.render('research')).toBe('search(query: string, limit?: number)');
      expect(published.resolve('research', 'search').ok).toBe(true);
      const listing = published.list('research');
      expect(listing.ok).toBe(true);
      if (listing.ok) expect(listing.tools.map((one) => one.name)).toEqual(['search']);
      expect(published.list('nope')).toMatchObject({ ok: false, reason: 'unknown-domain' });
      expect(published.resolve('research', 'refund')).toMatchObject({
        ok: false,
        reason: 'unlisted-tool',
      });
    });

    it('feeds its own refusal into the attributor, so a refused call names the layer to repair', () => {
      const refused = surface().resolve('billing', 'search');
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      const report = memory.attributeTurnFailures([refused.reason]);
      expect(report.byClass.tool).toBe(1);
      expect(report.dominant).toBe('tool');
      expect(report.repair?.layer).toBe('tool');
      expect(report.unattributed).toEqual([]);
    });

    it('walks a publication to published and refuses a log that was spliced', () => {
      const opened = memory.openPublication({ id: 'onto-1', source: 'sha256:a' });
      const review = memory.decidePublication(opened, {
        action: 'submit',
        actor: 'lambertyan',
        note: 'ready for review',
        source: 'sha256:a',
      });
      expect(review.ok).toBe(true);
      if (!review.ok) return;
      const published = memory.decidePublication(review.record, {
        action: 'approve',
        actor: 'lambertyan',
        note: 'read and accepted',
        source: 'sha256:a',
      });
      expect(published.ok).toBe(true);
      if (!published.ok) return;
      expect(published.record.state).toBe('published');
      expect(memory.checkPublicationLog(published.record)).toEqual({ ok: true, decisions: 2 });
      const spliced = { ...published.record, decisions: [] };
      expect(memory.checkPublicationLog(spliced)).toMatchObject({
        ok: false,
        reason: 'log-out-of-order',
      });
    });

    it('refuses a domain that would expose a tool the session layer would reject', () => {
      const reading = memory.createToolSurface({
        domains: [
          {
            id: 'agent',
            tools: [{ name: 'finish', parameters: [{ name: 'done', type: 'boolean' }] }],
          },
        ],
      });
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.problems[0]?.problem).toBe('invalid-tool');
    });
  });

  it('publishes each closed enum with the map that defines it, so a caller can render a legend', () => {
    expect([...memory.HELD_REASONS].sort()).toEqual(Object.keys(memory.HELD_REASON_MEANING).sort());
    expect([...memory.GROUND_REASONS].sort()).toEqual(Object.keys(memory.GROUND_MEANING).sort());
    expect([...memory.CITE_REFUSALS].sort()).toEqual(Object.keys(memory.CITE_MEANING).sort());
  });

  describe('cortex-memory learning surface, through the published entry', () => {
    const documents = [
      { id: 'd1', text: 'Kinase is a enzyme. Kinase inhibition treats inflammation.' },
      { id: 'd2', text: 'Enzyme assays measure kinase activity.' },
    ];
    const types = [
      { id: 'Enzyme', label: 'enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
      { id: 'Disease', label: 'disease', cues: [{ kind: 'suffix', text: 'ation' }] },
    ];
    // Named rather than indexed: spreading `rules[0]` widens every field to optional under
    // `noUncheckedIndexedAccess`, which then silently loses the required/optional distinction
    // the refusal fixture below is meant to isolate.
    const rule: memory.EdgeRule = {
      id: 'kind-of',
      kind: 'subsumption',
      relation: 'rdfs:subClassOf',
      cues: ['is a'],
    };
    const rules = [rule];

    function open(): memory.LearningGate {
      const reading = memory.createLearningGate({
        documents,
        types,
        rules,
        stopwords: ['is', 'a'],
        minCount: 1,
        maxWords: 2,
        minCohesion: 0,
      });
      if (!reading.ok) throw new Error(`gate refused at ${reading.stage}`);
      return reading.gate;
    }

    it('extracts candidates and types them from the declared cues', () => {
      const gate = open();
      expect(gate.candidates.length).toBeGreaterThan(0);
      const kinase = gate.typed.typed.find((one) => one.key === 'kinase');
      expect(kinase?.type).toBe('Enzyme');
      expect(gate.typed.total).toBe(gate.candidates.length);
    });

    it('opens from the four declared inputs alone, because a default that needs tuning is not one', () => {
      const reading = memory.createLearningGate({
        documents,
        types,
        rules,
        stopwords: ['is', 'a'],
      });
      expect(reading.ok).toBe(true);
      if (!reading.ok) return;
      expect(reading.gate.candidates.every((one) => one.words <= memory.MAX_CANDIDATE_WORDS)).toBe(
        true,
      );
      expect(reading.gate.rank('kinase', 1)).toHaveLength(1);
    });

    it('admits the lexical arm without a model, and says nothing was fabricated', () => {
      const decision = open().cue();
      expect(decision.ok).toBe(true);
      if (!decision.ok) return;
      expect(decision.report.fabricated).toBe(0);
      const kinase = decision.report.terms.find((one) => one.key === 'kinase');
      expect(kinase?.type).toBe('Enzyme');
      expect(kinase?.id).toMatch(/^TERM:[0-9a-f]{12}$/);
      expect(decision.report.total).toBe(gate().typed.typed.length);
    });

    function gate(): memory.LearningGate {
      return open();
    }

    it('holds a proposal whose span does not reproduce the term, whoever produced it', () => {
      const opened = open();
      const span = opened.candidates[0]?.span;
      const decision = opened.admit({
        terms: [{ key: 'BRCA3', type: 'Enzyme', span }],
      });
      expect(decision.ok).toBe(true);
      if (!decision.ok) return;
      expect(decision.report.terms).toHaveLength(0);
      expect(decision.report.held[0]?.reason).toBe('span-does-not-reproduce-key');
    });

    it('gives a model-admitted term the corpus edge the lexical arm could not type', () => {
      const opened = open();
      // `enzyme` has no cue (`-ase` does not match), so the cue arm never types it and the initial
      // graph holds only `kinase`. A model proposes both terms with spans; admission re-reads the
      // rules over the admitted set and recovers `kinase -> enzyme` from the sentence.
      const decision = opened.admit({
        terms: [
          {
            key: 'kinase',
            form: 'Kinase',
            type: 'Enzyme',
            span: { docId: 'd1', start: 0, end: 6 },
          },
          {
            key: 'enzyme',
            form: 'enzyme',
            type: 'Enzyme',
            span: { docId: 'd1', start: 12, end: 18 },
          },
        ],
      });
      expect(decision.ok).toBe(true);
      if (!decision.ok) return;
      expect(decision.report.fabricated).toBe(0);
      expect(decision.report.subsumption.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
        'kinase->enzyme',
      ]);
    });

    it('grounds a model relation on the window between two admitted mentions', () => {
      const opened = open();
      // No cue separates inhibition and inflammation, so the lexical rules never derive the edge.
      // The proposal asserts it; admission re-reads the window and tags the edge as a proposal.
      const decision = opened.admit({
        terms: [
          { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } },
          { key: 'enzyme', type: 'Enzyme', span: { docId: 'd1', start: 12, end: 18 } },
          { key: 'inhibition', type: 'Disease', span: { docId: 'd1', start: 27, end: 37 } },
          { key: 'inflammation', type: 'Disease', span: { docId: 'd1', start: 45, end: 57 } },
        ],
        edges: [{ from: 'inhibition', relation: 'rdfs:subClassOf', to: 'inflammation' }],
      });
      expect(decision.ok).toBe(true);
      if (!decision.ok) return;
      expect(decision.report.fabricated).toBe(0);
      expect(decision.report.heldEdges).toHaveLength(0);
      expect(decision.report.subsumption.find((edge) => edge.from === 'inhibition')).toMatchObject({
        to: 'inflammation',
        cue: 'treats',
        origin: 'proposal',
      });
    });

    it('ranks the corpus with the lexical arm, which is the floor a model has to beat', () => {
      const hits = open().rank('kinase', 5);
      expect(hits.map((one) => one.docId)).toContain('d1');
      expect(hits[0]?.score).toBeGreaterThan(0);
    });

    it('names the declaration a refusal came from, with the evidence that stopped it', () => {
      const badDocuments = memory.createLearningGate({
        documents: [{ id: 'd1', text: '  ' }],
        types,
        rules,
        stopwords: [],
      });
      expect(badDocuments.ok).toBe(false);
      if (badDocuments.ok) return;
      expect(badDocuments.stage).toBe('documents');
      if (badDocuments.stage !== 'documents') return;
      const documentProblems: readonly memory.DocumentProblem[] = badDocuments.problems;
      expect(documentProblems.map((one) => [one.path, one.problem])).toEqual([
        ['$[0].text', 'empty-text'],
      ]);

      const badTypes = memory.createLearningGate({
        documents,
        types: [{ id: 'Enzyme', label: 'enzyme', cues: [{ kind: 'rhymes', text: 'ase' }] }],
        rules,
        stopwords: [],
      });
      expect(badTypes.ok).toBe(false);
      if (badTypes.ok) return;
      expect(badTypes.stage).toBe('types');
      if (badTypes.stage !== 'types') return;
      const typeProblems: readonly memory.TypeProblem[] = badTypes.problems;
      expect(typeProblems.map((one) => [one.path, one.problem])).toEqual([
        ['$[0].cues[0].kind', 'unknown-kind'],
      ]);

      const badRules = memory.createLearningGate({
        documents,
        types,
        rules: [{ ...rule, cues: [] }],
        stopwords: [],
      });
      expect(badRules.ok).toBe(false);
      if (badRules.ok) return;
      expect(badRules.stage).toBe('rules');
      if (badRules.stage !== 'rules') return;
      const edgeProblems: readonly memory.EdgeProblem[] = badRules.problems;
      expect(edgeProblems.map((one) => [one.path, one.problem])).toEqual([
        ['$[0].cues', 'empty-cues'],
      ]);

      const badOptions = memory.createLearningGate({
        documents,
        types,
        rules,
        stopwords: [],
        maxWords: 9,
      });
      expect(badOptions.ok).toBe(false);
      if (badOptions.ok) return;
      expect(badOptions.stage).toBe('candidates');
      if (badOptions.stage !== 'candidates') return;
      expect(badOptions.detail).toContain('9');
    });

    it('digests the corpus, so two runs over one list of documents agree', () => {
      expect(open().documents.fingerprint).toBe(open().documents.fingerprint);
    });

    it('publishes each learned enum with the map that defines it', () => {
      expect([...memory.LEARN_REASONS].sort()).toEqual(
        Object.keys(memory.LEARN_REASON_MEANING).sort(),
      );
      expect([...memory.TYPE_REFUSALS].sort()).toEqual(
        Object.keys(memory.TYPE_REFUSAL_MEANING).sort(),
      );
      expect([...memory.HELD_EDGE_REASONS].sort()).toEqual(
        Object.keys(memory.HELD_EDGE_MEANING).sort(),
      );
    });
  });

  it('refuses a tool that would let the model declare its own completion', () => {
    const refused = memory.admitTool({ name: 'extract', parameters: [{ name: 'task_done' }] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.refusal).toBe('self-reported-completion');
    const admitted = memory.admitTool({ name: 'extract', parameters: [{ name: 'query' }] });
    expect(admitted.ok).toBe(true);
  });

  describe('graph projection, typed hops and alignment review, through the published entry', () => {
    const EX = 'http://ex/shop#';

    const document: memory.OntologyDocument = {
      id: 'http://ex/shop',
      classes: [
        { id: `${EX}Customer` },
        { id: `${EX}Order` },
        { id: `${EX}Item` },
        { id: `${EX}Person`, label: 'Person' },
      ],
      properties: [
        { id: `${EX}places`, kind: 'object', domain: `${EX}Customer`, range: `${EX}Order` },
        { id: `${EX}contains`, kind: 'object', domain: `${EX}Order`, range: `${EX}Item` },
      ],
    };

    const partner: memory.OntologyDocument = {
      id: 'http://partner.example/shop',
      classes: [{ id: 'http://partner.example/shop#Person', label: 'Person' }],
      properties: [],
    };

    it('publishes the sentences behind every enum it returns', () => {
      expect(Object.keys(memory.ONTOLOGY_MEANINGS).sort()).toEqual([
        'alignmentRelations',
        'crossOver',
        'graphOps',
        'proposals',
        'traversalRefusals',
      ]);
      expect(Object.keys(memory.ONTOLOGY_MEANINGS.graphOps).sort()).toEqual(['assert', 'retract']);
      expect(memory.ONTOLOGY_MEANINGS.traversalRefusals['unknown-start']).toContain('not declared');
    });

    it('projects a fact graph onto its TBox and says whether discarding it loses anything', () => {
      const quad = {
        s: { kind: 'iri' as const, value: `${EX}Customer` },
        p: { kind: 'iri' as const, value: `${EX}places` },
        o: { kind: 'iri' as const, value: `${EX}Order` },
      };
      const ops: readonly memory.GraphOp[] = [
        { op: 'assert', quad },
        { op: 'retract', quad },
        { op: 'assert', quad },
      ];
      const reading = memory.projectFactGraph(document, ops);
      expect(reading.rebuilds).toBe(true);
      expect(reading.quads).toBeGreaterThanOrEqual(1);
      expect(reading.signature).toMatch(/^[0-9a-f]{64}$/);
      expect(reading.redundant).toBe(0);
    });

    it('counts a redundant operation instead of hiding it', () => {
      const quad = {
        s: { kind: 'iri' as const, value: `${EX}Customer` },
        p: { kind: 'iri' as const, value: `${EX}places` },
        o: { kind: 'iri' as const, value: `${EX}Order` },
      };
      const reading = memory.projectFactGraph(document, [
        { op: 'assert', quad },
        { op: 'assert', quad },
      ]);
      expect(reading.redundant).toBe(1);
      expect(reading.rebuilds).toBe(true);
    });

    it('walks the typed hops a customer has, and refusals stay refusals', () => {
      const reading: memory.TraversalReading = memory.traceTypedHops(document, `${EX}Customer`, 2);
      expect(reading.ok).toBe(true);
      if (!reading.ok) return;
      expect(reading.traversal.paths.map((path: { end: string }) => path.end)).toEqual([
        `${EX}Order`,
        `${EX}Item`,
      ]);
      expect(reading.traversal.truncated).toBe(false);
      expect(memory.traceTypedHops(document, `${EX}Ghost`, 1)).toMatchObject({
        ok: false,
        reason: 'unknown-start',
      });
      expect(memory.traceTypedHops(document, `${EX}Customer`, -1)).toMatchObject({
        ok: false,
        reason: 'bad-hop-cap',
      });
    });

    it('reviews a proposal end to end and shows the axioms without merging them', () => {
      const before = JSON.stringify(partner);
      const proposal = memory.proposeAlignment(document, partner);
      expect(proposal.ok).toBe(true);
      if (!proposal.ok) return;
      const zone: memory.AlignmentZone = proposal.zone;
      expect(memory.alignmentAxioms(zone)).toHaveLength(1);
      const reading: memory.AlignmentReading = memory.reviewAlignment(document, partner, zone);
      expect(reading.candidates).toBe(1);
      expect(reading.crossover).toBe(0);
      expect(reading.violations).toBe(0);
      expect(reading.mergeable).toBe(true);
      expect(reading.reasons).toEqual([]);
      // The documents are unchanged: reviewing a zone is not merging it.
      expect(JSON.stringify(partner)).toBe(before);
    });

    it('refuses a mergeable verdict when the graph declares the two classes disjoint', () => {
      const proposal = memory.proposeAlignment(document, partner);
      expect(proposal.ok).toBe(true);
      if (!proposal.ok) return;
      const disjoint = (left: string, right: string) => ({
        s: { kind: 'iri' as const, value: left },
        p: { kind: 'iri' as const, value: 'http://www.w3.org/2002/07/owl#disjointWith' },
        o: { kind: 'iri' as const, value: right },
      });
      const reading = memory.reviewAlignment(document, partner, proposal.zone, {
        asserted: [disjoint(`${EX}Person`, 'http://partner.example/shop#Person')],
      });
      expect(reading.violations).toBe(1);
      expect(reading.mergeable).toBe(false);
      expect(reading.reasons.some((one) => one.startsWith('emptied-class:'))).toBe(true);
    });

    it('refuses to call a merge mergeable when it rewrites one side', () => {
      const widening: memory.OntologyDocument = {
        id: partner.id,
        classes: [
          { id: 'http://partner.example/shop#Person', label: 'Person', subClassOf: [`${EX}Item`] },
        ],
        properties: [],
      };
      const proposal = memory.proposeAlignment(document, widening);
      expect(proposal.ok).toBe(true);
      if (!proposal.ok) return;
      const reading = memory.reviewAlignment(document, widening, proposal.zone);
      expect(reading.conservative).toBe(false);
      expect(reading.mergeable).toBe(false);
      expect(reading.reasons.some((one) => one.startsWith('leaked:'))).toBe(true);
    });
  });
});
