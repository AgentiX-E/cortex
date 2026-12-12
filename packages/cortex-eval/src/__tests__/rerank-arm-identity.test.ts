/**
 * The arm's reranking switch is its own variable, and the artifact names what it built.
 *
 * ## The two failures this suite exists to prevent
 *
 * **Conflation.** `run-ablation.ts` builds both sides of the A/B in one process. If the arm read
 * `CORTEX_RERANK` — the variable the reference pipeline's arm already wires — then one dispatch would
 * hand a reranker to the treatment *and* to the paired control, and the resulting delta would compare
 * two reranked systems while the artifact claimed a single variable. That is the class of defect
 * §13.110 charged a whole run for on the reader axis, so the separation is asserted in both
 * directions rather than assumed.
 *
 * **An unnameable stage.** The counters say whether the stage executed; the identity says which model
 * it was. An artifact with only the counters cannot attribute a delta, and one with only the identity
 * cannot tell a `401` from an agreement. Both are asserted through the real report renderer, because a
 * field that exists in the JSON and never reaches the Markdown is a field no reader of the artifact
 * will see.
 */
import { describe, it, expect } from 'vitest';
import {
  createMemoryArmReranker,
  createRerankerFromEnv,
  resolveRerankBounds,
  resolveRerankIdentity,
} from '../rerank-factory.js';
import {
  assertRerankReachesRanking,
  toMemoryArmConfig,
  toRerankRecord,
} from '../bench-memory-arm.js';
import { formatAblationReport } from '../report.js';
import { DEFAULT_RELEVANCE_TOP_K } from '../relevance-index.js';
import type { RerankCensus } from '../rerank-census.js';

const GATE = {
  enabled: true,
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: Number.POSITIVE_INFINITY,
  sourceTrust: 0.5,
  confidenceSignal: 'none',
  promptContract: 'abstention',
  ask: 'route',
  relevanceSignal: 'none',
  relevanceTopK: DEFAULT_RELEVANCE_TOP_K,
  relevanceUnits: 'turn',
  evidenceTurnsPerRecord: 256,
} as const;

const CENSUS: RerankCensus = {
  calls: 500,
  pairs: 128_000,
  fallbacks: 0,
  changed: 412,
  clipped: 3,
  chars: 24_576_000,
};

describe('the arm switch is not the reference pipeline switch', () => {
  it('leaves the arm off when only the reference pipeline is enabled', () => {
    // The conflation guard. `CORTEX_RERANK=on` is what `bench-arm-options.ts` reads for the control's
    // own arm; the memory arm must not inherit it.
    expect(resolveRerankIdentity({ CORTEX_RERANK: 'on' }, { arm: true })).toEqual({
      provider: 'none',
    });
    expect(createMemoryArmReranker({ CORTEX_RERANK: 'on' }, {})).toBeUndefined();
  });

  it('leaves the reference pipeline off when only the arm is enabled', () => {
    const env = { CORTEX_MEMORY_RERANK: 'on', RERANK_API_KEY: 'k' };
    expect(resolveRerankIdentity(env)).toEqual({ provider: 'none' });
    expect(createRerankerFromEnv(env)).toBeUndefined();
  });

  it('resolves the arm on its own variable', () => {
    expect(resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'on' }, { arm: true })).toMatchObject({
      provider: 'openai-compatible',
    });
  });

  it('accepts the word the registration and the artifact both use for "off"', () => {
    // `none` is not a synonym invented here: it is the value §10.3 registers
    // (`rerank: none`), the value `tools/dispatch-cortex-memory-ab.py` sends by default, and the
    // value `renderRerank` prints for the control group. The parser not accepting it meant the
    // **shipped payload could not start**: run `40749136661` died in its first minute with
    //
    //     Unknown CORTEX_MEMORY_RERANK value "none"; expected one of on, true, 1, yes, enabled
    //     to enable, or off, 0, false, no, disabled to disable.
    //
    // Three vocabularies, one value, and the parser owned the only one nobody else used. The
    // registry is the specification here, so the parser moves.
    expect(resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'none' }, { arm: true })).toEqual({
      provider: 'none',
    });
    expect(resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'NONE' }, { arm: true })).toEqual({
      provider: 'none',
    });
    expect(resolveRerankIdentity({ CORTEX_RERANK: 'none' })).toEqual({ provider: 'none' });
    expect(createMemoryArmReranker({ CORTEX_MEMORY_RERANK: 'none' }, {})).toBeUndefined();
  });
});

describe('the identity names the service that will answer', () => {
  it('reports the published default when nothing is configured but the switch', () => {
    expect(resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'on' }, { arm: true })).toEqual({
      provider: 'openai-compatible',
      model: 'rerank-v3.5',
      host: 'api.cohere.com',
    });
  });

  it('names a non-default endpoint by its host, and never echoes the URL', () => {
    // The credential rule: a base URL can carry a query string, so the artifact records `URL.host`
    // and never the string it was handed.
    const identity = resolveRerankIdentity(
      {
        CORTEX_MEMORY_RERANK: 'on',
        CORTEX_MEMORY_RERANK_BASE_URL: 'https://open.bigmodel.cn/api/paas/v4?token=leak',
        CORTEX_MEMORY_RERANK_MODEL: 'rerank',
      },
      { arm: true },
    );
    expect(identity).toEqual({
      provider: 'openai-compatible',
      model: 'rerank',
      host: 'open.bigmodel.cn',
    });
    expect(JSON.stringify(identity)).not.toContain('token');
  });

  it('reports no host for the local cross-encoder, which talks to no service', () => {
    expect(
      resolveRerankIdentity(
        { CORTEX_MEMORY_RERANK: 'on', CORTEX_MEMORY_RERANK_PROVIDER: 'local' },
        { arm: true },
      ),
    ).toEqual({ provider: 'local', model: 'Xenova/ms-marco-MiniLM-L-6-v2', host: null });
  });

  it('resolves without a credential, because the identity is not a permission', () => {
    // The reader axis established this: if the record can only be produced by a process that could
    // also score, a report rendered from a replayed artifact cannot state what scored it.
    expect(() => createMemoryArmReranker({ CORTEX_MEMORY_RERANK: 'on' }, {})).toThrow(
      /RERANK_API_KEY/,
    );
    expect(() =>
      resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'on' }, { arm: true }),
    ).not.toThrow();
  });

  it('refuses a backend name in the enable slot, naming both variables', () => {
    // The mistake the two adjacent variables invite, and the one that cost a whole offline rerun
    // before the reference pipeline's factory was fixed.
    expect(() => resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'local' }, { arm: true })).toThrow(
      /CORTEX_MEMORY_RERANK="local" is a backend name/,
    );
  });

  it('refuses an unknown value rather than reading it as off', () => {
    expect(() => resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'yolo' }, { arm: true })).toThrow(
      /Unknown CORTEX_MEMORY_RERANK value/,
    );
  });
});

describe('the stage reaches the artifact', () => {
  const identity = resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'on' }, { arm: true });

  const record = (
    rerank: ReturnType<typeof toMemoryArmConfig>['rerank'],
  ): ReturnType<typeof toMemoryArmConfig> =>
    toMemoryArmConfig(GATE, undefined, undefined, undefined, rerank);

  const render = (
    rerank: ReturnType<typeof toMemoryArmConfig>['rerank'],
    selfIndex?: NonNullable<ReturnType<typeof toMemoryArmConfig>['selfIndex']>,
  ): string => {
    const metrics = {
      total: 0,
      correct: 0,
      accuracy: 0,
      abstentionRate: 0,
      abstentionCorrectRate: 0,
      abstentionAwareAccuracy: 0,
      perCapability: {},
    } as never;
    return formatAblationReport({
      dataset: 'fixture',
      questionCount: 0,
      baseline: { name: 'reference-pipeline', metrics },
      feature: { name: 'cortex-memory', metrics },
      ablation: {
        feature: 'cortex-memory',
        baselineAggregate: { min: 0, max: 0, avg: 0, median: 0 },
        featureAggregate: { min: 0, max: 0, avg: 0, median: 0 },
        delta: 0,
        pValue: Number.NaN,
        significant: false,
        effectSize: Number.NEGATIVE_INFINITY,
        baselineConfidence: { lower: 0, upper: 0 },
        featureConfidence: { lower: 0, upper: 0 },
        mcnemarPValue: 1,
        mcnemarSignificant: false,
        discordant: { baselineCorrectFeatureIncorrect: 0, baselineIncorrectFeatureCorrect: 0 },
        discordantQuestions: {
          baselineCorrectFeatureIncorrect: [],
          baselineIncorrectFeatureCorrect: [],
        },
        baselineMetrics: metrics,
        featureMetrics: metrics,
        featureCorrect: [],
        perCapability: {},
      } as never,
      generatedAt: '1970-01-01T00:00:00.000Z',
      // `selfIndex` is merged the way the report assembly merges it: `toMemoryArmConfig` cannot fill it,
      // because the bill is only known after the questions were answered.
      memoryArmConfig: selfIndex === undefined ? record(rerank) : { ...record(rerank), selfIndex },
    });
  };

  it('projects the identity and the census together', () => {
    expect(record({ ...identity, census: CENSUS })).toMatchObject({
      rerank: {
        provider: 'openai-compatible',
        model: 'rerank-v3.5',
        host: 'api.cohere.com',
        census: CENSUS,
      },
    });
  });

  it('omits the field entirely when the caller recorded nothing', () => {
    expect('rerank' in toMemoryArmConfig(GATE)).toBe(false);
  });

  it('renders the treatment on the configuration line', () => {
    expect(render({ ...identity, census: CENSUS })).toContain(
      '`rerank=openai-compatible:rerank-v3.5@api.cohere.com`',
    );
  });

  it('renders the control as `none` rather than omitting it', () => {
    // "Dispatched the control" and "predates the field" must not be the same bytes.
    expect(render({ provider: 'none' })).toContain('`rerank=none`');
  });

  it('renders the stage bill in a section of its own, payload beside population', () => {
    const markdown = render({ ...identity, census: CENSUS });
    expect(markdown).toContain('## Rerank stage');
    // Calls, pairs, characters sent, characters per question, fallbacks, changed, clipped. The two middle
    // columns are the bill: `128000` is the population and `24576000` is what it cost, and a section that
    // printed only the population could not be held against the endpoint's own bound.
    expect(markdown).toContain('| 500 | 128000 | 24576000 | 49152 | 0 | 412 (82.4%) | 3 |');
  });

  it('names an assembly failure when the stage fell back, instead of printing a null result', () => {
    // The registered reading of §13.115: `fallbacks > 0` is unreadable, not negative. A report that
    // printed the counters without this sentence would let the delta be read as the reranker's.
    const markdown = render({
      ...identity,
      census: { calls: 500, pairs: 128_000, fallbacks: 500, changed: 0, clipped: 0, chars: 0 },
    });
    expect(markdown).toContain('Assembly failure, not a null result');
    expect(markdown).toContain('500 of 500 invocations');
  });

  it('distinguishes "ran and agreed" from "never ran"', () => {
    const agreed = render({
      ...identity,
      census: {
        calls: 500,
        pairs: 128_000,
        fallbacks: 0,
        changed: 0,
        clipped: 0,
        chars: 24_576_000,
      },
    });
    expect(agreed).toContain('The stage ran and reordered nothing');
    expect(agreed).not.toContain('Assembly failure');
  });

  it('says the arm is unmeasured when the census is missing', () => {
    // Not zeroed: `fallbacks: 0` is the most reassuring number in the record and must not be
    // fabricated for a run that could not measure it.
    const markdown = render({ ...identity });
    expect(markdown).toContain('no count below is available');
    expect(markdown).not.toContain('| 0 | 0 | 0 |');
  });

  it("reads the product's own bill when the product built the index", () => {
    // `rerank.census` is written by the harness index. On a `self-index` arm that index does not exist: the
    // product builds one per question and reports the counters on `indexCost()`. Reading only the first
    // source printed "the index did not report what it did" for a run whose index reported all five --
    // `48774999372` is that run, and this is the assertion that would have caught it.
    const markdown = render(
      { ...identity, bounds: { maxDocuments: 128, maxDocumentChars: 4096 } },
      {
        indexes: 5,
        turns: 1_204,
        embedCalls: 0,
        embedTexts: 0,
        memoHits: 4_353,
        reuse: true,
        rerankCalls: 5,
        rerankPairs: 640,
        rerankDegraded: 0,
        rerankChanged: 4,
        rerankClipped: 2,
        rerankChars: 2048,
        rerankFailure: null,
        embedDegraded: 0,
        queries: 5,
      },
    );
    // 5 calls, 640 pairs, 2,048 characters (410 per question), 0 fallbacks, 4 reordered, 2 clipped. The
    // characters come from the product's own bill, which is the point: the two instruments count one shape.
    expect(markdown).toContain('| 5 | 640 | 2048 | 410 | 0 | 4 (80.0%) | 2 |');
    expect(markdown).toContain("Counted by the product's own index");
    expect(markdown).not.toContain('no count below is available');
  });

  it('does not read a product index that never reranked as a census', () => {
    // `rerankCalls: 0` is an index that built itself and never reached the stage: a configured switch on an
    // arm whose pool was empty is not a measurement, and reporting five zeros would be the fabrication this
    // section exists to avoid.
    const markdown = render(
      { ...identity },
      {
        indexes: 5,
        turns: 1_204,
        embedCalls: 0,
        embedTexts: 0,
        memoHits: 4_353,
        reuse: true,
        rerankCalls: 0,
        rerankPairs: 0,
        rerankDegraded: 0,
        rerankChanged: 0,
        rerankClipped: 0,
        rerankChars: 0,
        rerankFailure: null,
        embedDegraded: 0,
        queries: 5,
      },
    );
    expect(markdown).toContain('no count below is available');
  });

  it('renders the limits on the configuration line, because they change what the counters mean', () => {
    const rendered = render({
      ...resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'on' }, { arm: true }),
      bounds: { maxDocuments: 128, maxDocumentChars: 4096 },
      census: CENSUS,
    });
    expect(rendered).toContain(
      '`rerank=openai-compatible:rerank-v3.5@api.cohere.com/max=128turns,4096chars`',
    );
  });

  it('renders no section at all for the control', () => {
    expect(render({ provider: 'none' })).not.toContain('## Rerank stage');
  });
});

describe('the wire limits belong to the deployment, not to the library', () => {
  it('declares nothing when the deployment says nothing', () => {
    // Undeclared is the state of every run before the field and the correct state for a local
    // cross-encoder, which reads whole strings. Defaulting to one vendor's numbers would make a
    // Cohere deployment silently clip to Zhipu's limit.
    expect(resolveRerankBounds({})).toEqual({ maxDocuments: null, maxDocumentChars: null });
  });

  it('reads the numbers Zhipu publishes', () => {
    // 128 documents of at most 4,096 characters, from the endpoint's own reference page. These are
    // the numbers the workaround exists for: 129 documents is a rejected call, and one document of
    // 4,097 characters rejects the whole call rather than that document.
    expect(
      resolveRerankBounds({
        CORTEX_MEMORY_RERANK_MAX_DOCUMENTS: '128',
        CORTEX_MEMORY_RERANK_MAX_DOCUMENT_CHARS: '4096',
      }),
    ).toEqual({ maxDocuments: 128, maxDocumentChars: 4096 });
  });

  it('refuses zero rather than clipping every passage to nothing', () => {
    expect(() => resolveRerankBounds({ CORTEX_MEMORY_RERANK_MAX_DOCUMENT_CHARS: '0' })).toThrow(
      /positive integer/,
    );
    expect(() => resolveRerankBounds({ CORTEX_MEMORY_RERANK_MAX_DOCUMENTS: '128.5' })).toThrow(
      /positive integer/,
    );
  });

  it('treats a blank value as undeclared, because a dispatch leaves unused inputs empty', () => {
    expect(
      resolveRerankBounds({ CORTEX_MEMORY_RERANK_MAX_DOCUMENTS: '  ' }).maxDocuments,
    ).toBeNull();
  });
});

describe('the record is assembled where a test can reach it', () => {
  const identity = resolveRerankIdentity({ CORTEX_MEMORY_RERANK: 'on' }, { arm: true });
  const bounds = { maxDocuments: 128, maxDocumentChars: 4096 };

  it('carries identity, limits and census together for a treatment', () => {
    // Three together, because any one alone is the ambiguity §13.115 registers: which model, how wide
    // its wire limits were, and whether it actually answered.
    expect(toRerankRecord(identity, bounds, CENSUS)).toEqual({
      ...identity,
      bounds,
      census: CENSUS,
    });
  });

  it('spells the control as `none` and carries nothing else', () => {
    // A control has nothing to count and no model to name; a zeroed census here would claim the stage
    // ran and found nothing.
    expect(toRerankRecord({ provider: 'none' }, bounds, CENSUS)).toEqual({ provider: 'none' });
  });

  it('omits the census when the index could not report one', () => {
    // The replayed-artifact case: an identity without a census is honest, a zeroed census is not.
    const record = toRerankRecord(identity, bounds, undefined);
    expect('census' in record).toBe(false);
  });
});

describe('a reranker the ranking cannot reach is refused', () => {
  it('accepts the signals that build a pool', () => {
    const stage = { provider: 'openai-compatible' as const };
    expect(() => assertRerankReachesRanking('retrieval', stage)).not.toThrow();
    expect(() => assertRerankReachesRanking('retrieval-hybrid', stage)).not.toThrow();
    // `retrieval-anchored` runs the same retrieval as `retrieval-hybrid` and restores neighbourhoods
    // downstream of the stage, so the cross-encoder still has a retrieved pool to permute.
    expect(() => assertRerankReachesRanking('retrieval-anchored', stage)).not.toThrow();
  });

  it('refuses the signals that build none, and names the variable to change', () => {
    // `none` spends arrival order and `retrieval-session` scores a session as one unit; neither leaves
    // a pool for a cross-encoder to permute, so the stage would fire zero times while the artifact
    // named it. The message has to say which line of the dispatch to change.
    for (const signal of ['none', 'retrieval-session']) {
      expect(() => assertRerankReachesRanking(signal, { provider: 'openai-compatible' })).toThrow(
        /CORTEX_MEMORY_RELEVANCE/,
      );
    }
  });

  it('says nothing when the run is the control', () => {
    expect(() => assertRerankReachesRanking('none', { provider: 'none' })).not.toThrow();
    expect(() => assertRerankReachesRanking('none', undefined)).not.toThrow();
  });
});
