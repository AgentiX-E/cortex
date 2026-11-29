import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import type { LLM } from '@agentix-e/cortex-core';
import { runAblationReport, formatAblationReport } from '../report.js';
import {
  runEmbeddingBenchmark,
  runMrAggregationAblation,
  runNaturalLanguageBenchmark,
  runTemporalEngineAblation,
  runTimeWindowAnnotationAblation,
  runDeterministicCoverageAblation,
  runBitemporalKnowledgeUpdateAblation,
  runAbstentionRetryAblation,
  formatRetryFireSection,
  runQueryExpansionDecompositionAblation,
  CONJUNCTION_ABS_COHORT,
  CONJUNCTION_ABS_TARGET,
} from '../runner.js';
import type { AnswerJudge } from '../judge.js';
import { buildAblationSkipRecord } from '../ablation-skip.js';
import { NaturalLanguageMemorySystem } from '../natural-language-memory.js';
import type { DecisionTrace } from '../natural-language-memory.js';
import { DEFAULT_HASH_DIMENSION, createEmbeddingFromEnv } from '../embedding-factory.js';
import { DEFAULT_RETRY_BUDGET_MS } from '@agentix-e/cortex-ai';
import { createLlmFromEnv } from '../llm-factory.js';
import { resolveRetryBudgetMs, resolveTimeoutMs } from '../reader-transport.js';
import { HashEmbedding } from '../embedding.js';
import { FactMemorySystem } from '../fact-memory.js';
import { createLongMemEvalMini } from '../datasets/longmemeval-mini.js';
import type { LongMemEvalInstance } from '../datasets/longmemeval-loader.js';
import type { MemorySystem } from '../types.js';

const instances: LongMemEvalInstance[] = [
  {
    question_id: 'q1',
    question_type: 'single-session-user',
    question: 'What is the favorite color?',
    answer: 'blue',
    haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
  },
  {
    question_id: 'q2_abs',
    question_type: 'single-session-user',
    question: 'What is the phone number?',
    answer: '',
    haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
  },
];

describe('runAblationReport', () => {
  it('produces a report with ablation and per-capability metrics', async () => {
    const ds = createLongMemEvalMini();
    const baseline = new FactMemorySystem('naive', { fallback: 'unknown' });
    const feature = new FactMemorySystem('abstain', { abstainThreshold: 0.3 });
    const report = await runAblationReport(ds, baseline, feature, { runs: 3 });
    expect(report.dataset).toBe('longmemeval-mini');
    expect(report.questionCount).toBe(ds.questions.length);
    expect(report.ablation.delta).toBeGreaterThan(0);
    expect(report.feature.metrics.perCapability['ABS']).toBeDefined();
  });

  it('names the report after the corpus passed via datasetName', async () => {
    // The LoCoMo dispatch printed a LongMemEval header beside a LoCoMo sha256
    // (run 46225363204). The runner must carry the caller's corpus name into the
    // report rather than loading it back as 'longmemeval'.
    const localLlm: LLM = {
      complete: async (prompt) => (prompt.includes('color') ? 'blue' : 'UNANSWERABLE'),
      completeStructured: async <T>() => ({}) as T,
    };
    const { report } = await runNaturalLanguageBenchmark(
      instances,
      new HashEmbedding(64),
      localLlm,
      {
        datasetName: 'locomo',
        runs: 1,
      },
    );
    expect(report.dataset).toBe('locomo');
  });

  it('forwards all ablation options when provided', async () => {
    const ds = createLongMemEvalMini();
    const baseline = new FactMemorySystem('naive', { fallback: 'unknown' });
    const feature = new FactMemorySystem('abstain', { abstainThreshold: 0.3 });
    const report = await runAblationReport(ds, baseline, feature, {
      runs: 3,
      alpha: 0.01,
      abstentionAware: false,
    });
    expect(report.ablation.delta).toBeGreaterThan(0);
    expect(report.ablation.mcnemarSignificant).toBe(false);
  });

  it('evaluates each system exactly once (no double evaluation)', async () => {
    const ds = createLongMemEvalMini();
    let baselineCalls = 0;
    let featureCalls = 0;
    const baseline: MemorySystem = {
      name: 'counting-baseline',
      answer: async () => {
        baselineCalls++;
        return 'blue';
      },
    };
    const feature: MemorySystem = {
      name: 'counting-feature',
      answer: async () => {
        featureCalls++;
        return 'blue';
      },
    };
    await runAblationReport(ds, baseline, feature, { runs: 1 });
    // Each question is answered once per system, not once in the ablation and
    // again for the report metrics.
    expect(baselineCalls).toBe(ds.questions.length);
    expect(featureCalls).toBe(ds.questions.length);
  });
});

describe('formatAblationReport', () => {
  it('renders a Markdown report', async () => {
    const ds = createLongMemEvalMini();
    const baseline = new FactMemorySystem('naive', { fallback: 'unknown' });
    const feature = new FactMemorySystem('abstain', { abstainThreshold: 0.3 });
    const report = await runAblationReport(ds, baseline, feature, { runs: 3 });
    const md = formatAblationReport(report);
    expect(md).toContain('# Cortex Benchmark Report');
    expect(md).toContain('Δ accuracy');
    expect(md).toContain('Welch t-test p-value');
  });

  it('renders positive and negative infinite effect sizes', async () => {
    const base = await runAblationReport(
      createLongMemEvalMini(),
      new FactMemorySystem('naive', { fallback: 'unknown' }),
      new FactMemorySystem('abstain', { abstainThreshold: 0.3 }),
      { runs: 3 },
    );
    const posInf = formatAblationReport({
      ...base,
      ablation: { ...base.ablation, effectSize: Infinity },
    });
    expect(posInf).toContain('+∞');
    const negInf = formatAblationReport({
      ...base,
      ablation: { ...base.ablation, effectSize: -Infinity },
    });
    expect(negInf).toContain('-∞');
    const finite = formatAblationReport({
      ...base,
      ablation: { ...base.ablation, effectSize: 0.42 },
    });
    expect(finite).toContain('0.420');
  });

  it('renders negative delta, McNemar significance, and a defined t-test', async () => {
    const base = await runAblationReport(
      createLongMemEvalMini(),
      new FactMemorySystem('naive', { fallback: 'unknown' }),
      new FactMemorySystem('abstain', { abstainThreshold: 0.3 }),
      { runs: 3 },
    );
    const md = formatAblationReport({
      ...base,
      ablation: {
        ...base.ablation,
        delta: -0.25,
        pValue: 0.001,
        significant: true,
        mcnemarPValue: 0.03125,
        mcnemarSignificant: true,
        discordant: { baselineCorrectFeatureIncorrect: 0, baselineIncorrectFeatureCorrect: 6 },
      },
    });
    // A negative delta renders without a spurious "+" sign.
    expect(md).toContain('-25.00%');
    expect(md).toContain('significant: yes');
    expect(md).toContain('1.000e-3');
    expect(md).toContain('3.125e-2');
    expect(md).toContain('baseline-wrong/feature-correct = 6');
  });

  it('renders the per-capability significance yes/no label', async () => {
    const base = await runAblationReport(
      createLongMemEvalMini(),
      new FactMemorySystem('naive', { fallback: 'unknown' }),
      new FactMemorySystem('abstain', { abstainThreshold: 0.3 }),
      { runs: 1 },
    );
    const mr = base.ablation.perCapability['MR']!;
    const md = formatAblationReport({
      ...base,
      ablation: {
        ...base.ablation,
        perCapability: {
          ...base.ablation.perCapability,
          MR: { ...mr, mcnemarSignificant: true },
        },
      },
    });
    expect(md).toContain('## Per-capability paired significance');
    expect(md).toContain('| MR |');
    expect(md).toContain('| yes |');
  });
});

describe('runEmbeddingBenchmark', () => {
  it('runs an embedding ablation and returns a report', async () => {
    const embedding = new HashEmbedding(64);
    const { report, markdown } = await runEmbeddingBenchmark(instances, embedding, {
      abstainThreshold: 0.5,
      runs: 3,
    });
    expect(report.questionCount).toBe(2);
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('uses default threshold and runs when options are omitted', async () => {
    const embedding = new HashEmbedding(64);
    const { report } = await runEmbeddingBenchmark(instances, embedding);
    expect(report.questionCount).toBe(2);
    expect(report.ablation.featureAggregate.avg).toBeGreaterThanOrEqual(0);
  });
});

/**
 * Which client the factory builds, read through its identity.
 *
 * These four assertions used to be `toBeInstanceOf(OpenAIEmbedding)` / `(HashEmbedding)` and could not
 * stay that way: the factory now wraps every client in the quota latch, so the object it returns is a
 * decorator and its class is the decorator's. `identity()` is the stronger assertion of the same fact --
 * it is what `EmbeddingSpace` reads before it will query an index, and it is what a mismatched cache is
 * refused on, so a client whose identity names the wrong backend is broken in a way `instanceof` would
 * not have caught either.
 */
describe('createEmbeddingFromEnv', () => {
  it('returns the remote client when API credentials are present', () => {
    const embedding = createEmbeddingFromEnv({
      EMBEDDING_API_KEY: 'k',
      EMBEDDING_BASE_URL: 'https://api.example.com/v1',
      EMBEDDING_MODEL: 'text-embedding-3-small',
      EMBEDDING_DIMENSIONS: '1536',
    });
    expect(embedding.identity?.()).toEqual({
      provider: 'openai-compatible',
      model: 'text-embedding-3-small',
      endpoint: 'https://api.example.com/v1',
      dimensions: 1536,
    });
    expect(embedding.dimension()).toBe(1536);
  });

  it('uses Zhipu embedding-3 defaults with ZHIPU_API_KEY', () => {
    const embedding = createEmbeddingFromEnv({ ZHIPU_API_KEY: 'zhipu-key' });
    expect(embedding.identity?.()).toEqual({
      provider: 'openai-compatible',
      model: 'embedding-3',
      endpoint: 'https://open.bigmodel.cn/api/paas/v4',
      dimensions: 1024,
    });
    expect(embedding.dimension()).toBe(1024);
  });

  it('falls back to the hash embedding when credentials are missing', () => {
    const embedding = createEmbeddingFromEnv({});
    expect(embedding.identity?.()).toEqual({
      provider: 'hash',
      model: null,
      endpoint: null,
      dimensions: DEFAULT_HASH_DIMENSION,
    });
  });

  it('falls back when the dimension is invalid', () => {
    const embedding = createEmbeddingFromEnv({
      ZHIPU_API_KEY: 'k',
      EMBEDDING_DIMENSIONS: 'not-a-number',
    });
    expect(embedding.identity?.().provider).toBe('hash');
  });
});

describe('resolveTimeoutMs', () => {
  it('extends the per-attempt deadline for thinking mode', () => {
    expect(resolveTimeoutMs({ type: 'enabled' })).toBe(300_000);
  });

  it('keeps the default deadline for non-thinking mode', () => {
    expect(resolveTimeoutMs({ type: 'disabled' })).toBeUndefined();
  });
});

/**
 * The budget and the per-attempt deadline have to be chosen together, and nothing enforced it.
 *
 * ## The loss this pins
 *
 * The retry budget is measured from the **first attempt**, so an attempt that runs longer than
 * the budget spends all of it: at that point `retrying` is impossible by construction, not
 * merely unlikely. Thinking mode sets a 300 s attempt deadline while the adapter's default
 * budget is 120 s, and run `41393748964` ran exactly that pair. A thinking attempt stalled for
 * 133 s, the next one was unaffordable, and the run died reporting `429` -- a status the
 * provider never sent, because the refusal path used to invent one.
 *
 * Both numbers are legitimate in isolation. The defect is in the **composition**, which is why
 * the assertion lives here rather than in either module: `resolveTimeoutMs` returns a deadline
 * and `resolveRetryBudgetMs` returns an allowance, and the invariant is a relation between them.
 */
describe('resolveRetryBudgetMs', () => {
  it('leaves the adapter default alone for non-thinking mode', () => {
    // Not a copy of 120_000: a second constant is a second thing to keep in step, and the
    // adapter already owns that number.
    expect(resolveRetryBudgetMs({ type: 'disabled' })).toBeUndefined();
  });

  it('gives thinking mode a budget that can fund a retry after a full-length attempt', () => {
    const timeout = resolveTimeoutMs({ type: 'enabled' });
    const budget = resolveRetryBudgetMs({ type: 'enabled' });

    expect(timeout).toBeDefined();
    expect(budget).toBeDefined();
    // The invariant, stated as an inequality rather than as two literals: whichever way either
    // number moves, a budget at or below the deadline makes the ladder unreachable.
    expect(budget!).toBeGreaterThan(timeout!);
    // And the allowance is one full attempt plus the window the non-thinking path gets, so the
    // sequence is bounded at two attempts rather than at nine.
    expect(budget!).toBe(timeout! + DEFAULT_RETRY_BUDGET_MS);
  });
});

describe('createLlmFromEnv', () => {
  it('throws when DEEPSEEK_API_KEY is missing', () => {
    expect(() => createLlmFromEnv({})).toThrow(/DEEPSEEK_API_KEY/);
  });

  it('returns an OpenAI-compatible LLM for DeepSeek', () => {
    const llm = createLlmFromEnv({ DEEPSEEK_API_KEY: 'deepseek-key' });
    expect(typeof llm.complete).toBe('function');
    expect(typeof llm.completeStructured).toBe('function');
  });

  it('disables DeepSeek thinking by default so V4-Pro answers on the fast non-reasoning path', async () => {
    let captured: Record<string, unknown> | null = null;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        captured = JSON.parse(body) as Record<string, unknown>;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    try {
      const llm = createLlmFromEnv({
        DEEPSEEK_API_KEY: 'k',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${addr.port}/v1`,
        DEEPSEEK_MODEL: 'deepseek-v4-pro',
      });
      await llm.complete('hi');
      expect(captured!['thinking']).toEqual({ type: 'disabled' });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('opts back into thinking when DEEPSEEK_THINKING=enabled', async () => {
    let captured: Record<string, unknown> | null = null;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        captured = JSON.parse(body) as Record<string, unknown>;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    try {
      const llm = createLlmFromEnv({
        DEEPSEEK_API_KEY: 'k',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${addr.port}/v1`,
        DEEPSEEK_MODEL: 'deepseek-v4-pro',
        DEEPSEEK_THINKING: 'enabled',
      });
      await llm.complete('hi');
      expect(captured!['thinking']).toEqual({ type: 'enabled' });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });
});

describe('formatAblationReport single deterministic run', () => {
  it('labels the p-value as n/a when runs are deterministic', async () => {
    const ds = createLongMemEvalMini();
    const baseline = new FactMemorySystem('naive', { fallback: 'unknown' });
    const feature = new FactMemorySystem('abstain', { abstainThreshold: 0.3 });
    const report = await runAblationReport(ds, baseline, feature, { runs: 1 });
    const md = formatAblationReport(report);
    expect(Number.isNaN(report.ablation.pValue)).toBe(true);
    expect(md).toContain('n/a (deterministic)');
  });
});

describe('runNaturalLanguageBenchmark', () => {
  it('records the annotation version, derived from what the run did and not what it asked for', async () => {
    // THE END-TO-END WIRING for `CANDIDATE_ANNOTATION_VERSION`. The constant was
    // exported and read by nothing, so its stated guarantee -- two contexts
    // rendered by different annotation revisions are indistinguishable -- had no
    // mechanism behind it.
    //
    // The version is derived from the traces rather than from the option, so a run
    // that requested the annotation and annotated nothing records `0` instead of
    // claiming a revision it never used. This fixture is exactly that case: the
    // sessions are undated and single-turn, so no question ever offers two
    // competing sides and the producer declines on every one.
    const candidateEmbedding = new HashEmbedding(64);
    const candidateLlm: LLM = {
      complete: async () => 'blue',
      completeStructured: async <T>() => ({}) as T,
    };
    const { report, markdown } = await runNaturalLanguageBenchmark(
      instances,
      candidateEmbedding,
      candidateLlm,
      { abstainThreshold: 0.5, runs: 1, retrievalSides: true },
    );
    expect(report.candidateAnnotationVersion).toBe(0);
    expect(markdown).toContain('Annotation version');
    expect(markdown).toContain('not applied');
  });

  it('omits the annotation line only when the field is absent, never for a zero version', async () => {
    // `0` is a claim about the run ("the annotation was off"); an absent field is a
    // claim about the artifact's age. Collapsing them would let a report that
    // predates the field pass for a report that says the annotation was off.
    const candidateEmbedding = new HashEmbedding(64);
    const candidateLlm: LLM = {
      complete: async () => 'blue',
      completeStructured: async <T>() => ({}) as T,
    };
    const { report, markdown } = await runNaturalLanguageBenchmark(
      instances,
      candidateEmbedding,
      candidateLlm,
      { runs: 1 },
    );
    expect(report.candidateAnnotationVersion).toBe(0);
    expect(markdown).toContain('not applied');
  });

  const embedding = new HashEmbedding(64);
  const llm: LLM = {
    complete: async (prompt) => (prompt.includes('color') ? 'blue' : 'UNANSWERABLE'),
    completeStructured: async <T>() => ({}) as T,
  };

  it('runs a natural-language ablation and returns a report', async () => {
    const { report, markdown } = await runNaturalLanguageBenchmark(instances, embedding, llm, {
      abstainThreshold: 0.5,
      runs: 1,
    });
    expect(report.questionCount).toBe(2);
    expect(markdown).toContain('Cortex Benchmark Report');
    expect(markdown).toContain('n/a (deterministic)');
  });

  it('uses default threshold and runs when options are omitted', async () => {
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm);
    expect(report.questionCount).toBe(2);
    expect(report.ablation.featureAggregate.avg).toBeGreaterThanOrEqual(0);
  });

  it('grades the gold-only pool when asked, and says so on the artifact', async () => {
    // THE END-TO-END WIRING for `BenchmarkRunnerOptions.oracleEvidence`. The transform, its census and its
    // assertion were already written and tested (`oracle-evidence.test.ts`, 333 lines); what had no caller was
    // the **graded runner**. That distinction is the whole point: a condition reachable only from the product arm
    // produces a ceiling for a system nobody quotes.
    //
    // The fixture carries two sessions and names one of them as the answer, so the shipped pool and the gold pool
    // are genuinely different. Without that difference every assertion below would pass on a transform that did
    // nothing.
    const oracleInstances: LongMemEvalInstance[] = [
      {
        question_id: 'oracle-q1',
        question_type: 'single-session-user',
        question: 'What is the favorite color?',
        answer: 'blue',
        haystack_session_ids: ['s1', 's2'],
        haystack_sessions: [
          [{ role: 'user', content: 'favorite color=blue' }],
          [{ role: 'user', content: 'the weather was cold' }],
        ],
        answer_session_ids: ['s1'],
      },
    ];
    const oracleLlm: LLM = {
      complete: async () => 'blue',
      completeStructured: async <T>() => ({}) as T,
    };
    // `retrieved` is optional: an empty pool records `undefined` rather than `''`, and a collector typed as
    // `string[]` would have to invent a value for that case. Keeping the absence lets the assertion below say
    // "every prompt carried the gold turn" instead of "no prompt carried the distractor", which a run that
    // offered no evidence at all would also satisfy.
    const prompts: (string | undefined)[] = [];
    const { report, markdown } = await runNaturalLanguageBenchmark(
      oracleInstances,
      new HashEmbedding(64),
      oracleLlm,
      { runs: 1, oracleEvidence: true, onDecision: (trace) => prompts.push(trace.retrieved) },
    );
    // The artifact has to be unable to be filed beside a shipped run: the name carries the suffix, the census
    // describes what was rewritten, and the population is unchanged -- a ceiling over a different question set
    // cannot be quoted beside a shipped score.
    expect(report.dataset.endsWith('+oracle')).toBe(true);
    expect(report.questionCount).toBe(1);
    expect(report.oracleCensus?.sourced).toBe(1);
    expect(report.oracleCensus?.unsourced).toBe(0);
    expect(report.oracleCensus?.turns).toBe(1);
    // The transform must have reached the SYSTEMS, not only the report. This is the assertion the option exists
    // for: a prompt that still carries the distractor means the dataset hand-off lost the rewrite, and the number
    // would be a shipped score wearing an oracle label.
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((prompt) => prompt?.includes('favorite color=blue') === true)).toBe(true);
    expect(prompts.some((prompt) => prompt?.includes('the weather was cold') === true)).toBe(false);
    expect(markdown).toContain('+oracle');
  });

  it('leaves the shipped corpus alone unless the condition is asked for', async () => {
    // The control, and it is not redundant with the test above: `false` and absent must be the same run, and a
    // reader checking out the commit behind the registered 91.25% has to get that configuration back. The
    // distractor is in the prompt here, which is what makes the previous test's absence-assertion meaningful.
    const shippedLlm: LLM = {
      complete: async () => 'blue',
      completeStructured: async <T>() => ({}) as T,
    };
    const prompts: (string | undefined)[] = [];
    const shippedInstances: LongMemEvalInstance[] = [
      {
        question_id: 'shipped-q1',
        question_type: 'single-session-user',
        question: 'What is the favorite color?',
        answer: 'blue',
        haystack_session_ids: ['s1', 's2'],
        haystack_sessions: [
          [{ role: 'user', content: 'favorite color=blue' }],
          [{ role: 'user', content: 'the weather was cold' }],
        ],
        answer_session_ids: ['s1'],
      },
    ];
    const { report } = await runNaturalLanguageBenchmark(
      shippedInstances,
      new HashEmbedding(64),
      shippedLlm,
      { runs: 1, oracleEvidence: false, onDecision: (trace) => prompts.push(trace.retrieved) },
    );
    expect(report.dataset.endsWith('+oracle')).toBe(false);
    expect(report.oracleCensus).toBeUndefined();
    expect(prompts.some((prompt) => prompt?.includes('the weather was cold') === true)).toBe(true);
  });

  it('passes the configured temperature through to the LLM', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        return 'blue';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    await runNaturalLanguageBenchmark(instances, embedding, capturingLlm, {
      temperature: 0.7,
      runs: 1,
    });
    expect(temperatures.length).toBeGreaterThan(0);
    expect(temperatures.every((t) => t === 0.7)).toBe(true);
  });

  it('forwards the onDecision callback for per-question tracing', async () => {
    const questions: string[] = [];
    await runNaturalLanguageBenchmark(instances, embedding, llm, {
      runs: 1,
      onDecision: (trace) => questions.push(trace.question),
    });
    expect(questions.length).toBeGreaterThan(0);
  });
});

describe('the natural-language report carries a per-question roster', () => {
  const embedding = new HashEmbedding(64);
  const llm: LLM = {
    complete: async (prompt) => (prompt.includes('color') ? 'blue' : 'UNANSWERABLE'),
    completeStructured: async <T>() => ({}) as T,
  };

  /**
   * THE REGRESSION TEST for the artefact that could not be audited.
   *
   * Three readers need a per-question array and none of them had one. The B7
   * criterion reader fails outright without it ("no per-question array found"),
   * `compareQuestionVectors` has no vectors to compare, and a reader asking
   * "which questions moved" has only a count -- which §20 records as the reason
   * an A/B whose arms differed by two questions could not name them.
   *
   * Asserted through the entry point a caller actually uses, so a future change
   * that stops threading the records fails here rather than producing a report
   * that looks complete and cannot be re-read.
   */
  it('persists one record per graded question, in dataset order', async () => {
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, { runs: 1 });
    expect(report.questions).toBeDefined();
    expect(report.questions).toHaveLength(instances.length);
    expect(report.questions!.map((r) => r.questionId)).toEqual(['q1', 'q2_abs']);
  });

  it('carries the fields the criterion clusters over', async () => {
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, { runs: 1 });
    const record = report.questions![0]!;
    expect(record.question).toBe('What is the favorite color?');
    expect(record.capability).toBe('IE');
    // The gold is the dataset's `answer`, passed through uncoerced.
    expect(record.groundTruth).toBe('blue');
    expect(record.correct).toBe(true);
    // Every record carries the retrieved context as split turns, which is what
    // `computeTargetCohort` clusters. An empty `turns` for a question that WAS
    // answered would report every target `unseparable` and look like an
    // instrument limitation rather than a transcription gap.
    expect(record.turns.length).toBeGreaterThan(0);
  });

  it('stamps the configuration onto every record, so a record states its own arm', async () => {
    // The whole point of the C5 fix, one layer down: a reader handed ONE record
    // out of the array -- a diff, a filtered subset -- must still see which side
    // of the switch produced it.
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, {
      runs: 1,
      retrievalSides: true,
      candidateDiscrimination: true,
    });
    for (const record of report.questions!) {
      expect(record.featureConfig).toBeDefined();
      expect(record.featureConfig!['retrievalSides']).toBe(true);
      expect(record.featureConfig!['candidateDiscrimination']).toBe(true);
    }
  });

  it('agrees with the ablation correctness vector it was built from', async () => {
    // Two sources for one boolean is how a report and the vector inside it come
    // to disagree. The records are built FROM `featureCorrect`, so this asserts
    // the join actually used it rather than a second scoring pass.
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, { runs: 1 });
    expect(report.questions!.map((r) => r.correct)).toEqual(report.ablation.featureCorrect);
  });

  it('survives the JSON round-trip the CI artifact takes', async () => {
    // A roster present in memory and absent after serialisation would be in the
    // report at review time and missing for whoever downloads the artefact --
    // which is the same class of defect the null p-value round-trip test covers.
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, { runs: 1 });
    const parsed = JSON.parse(JSON.stringify(report)) as typeof report;
    expect(parsed.questions).toHaveLength(instances.length);
    expect(parsed.questions![0]!.turns.length).toBeGreaterThan(0);
  });

  it('emits no roster for the embedding-only benchmark that has no traces', async () => {
    // `runEmbeddingBenchmark` runs a system with no decision tracing, so it has
    // no retrieved context to record. It must still produce a valid report --
    // and the report must not fabricate a roster of abstentions, which would
    // read as a reader that refused every question.
    const ds = createLongMemEvalMini();
    const { report } = await runEmbeddingBenchmark(
      [
        {
          question_id: 'e1',
          question_type: 'single-session-user',
          question: 'What is the favorite color?',
          answer: 'blue',
          haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
        },
      ] as never,
      new HashEmbedding(64),
      { runs: 1 },
    );
    expect(report.questionCount).toBeGreaterThan(0);
    expect(report.questions).toBeUndefined();
    void ds;
  });
  it('collects traces for the roster even when the caller passes no onDecision', async () => {
    // The roster must not depend on the caller asking for traces. Before this,
    // the collector was installed only when `options.onDecision` was given, so
    // the two callers that matter most -- `bench/run.ts` supplies one, a library
    // caller does not -- would have produced rosters of different completeness
    // from the same code path. Asserted here because the difference is invisible
    // in the report's own shape: both produce a `questions` array, and only this
    // test tells them apart.
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, { runs: 1 });
    expect(report.questions).toHaveLength(instances.length);
    expect(report.questions!.some((r) => r.turns.length > 0)).toBe(true);
  });

  it('still fires the caller callback alongside its own collector', async () => {
    // Both must run. An implementation that installed the collector INSTEAD of
    // the caller's callback would drop the tracing `bench/run.ts` depends on for
    // its MR and single-session diagnostics, and the roster would look correct.
    const seen: string[] = [];
    const { report } = await runNaturalLanguageBenchmark(instances, embedding, llm, {
      runs: 1,
      onDecision: (trace) => seen.push(trace.question),
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(report.questions).toHaveLength(instances.length);
  });
});

describe('runMrAggregationAblation', () => {
  const embedding = new HashEmbedding(64);
  const llm: LLM = {
    complete: async (prompt) => (prompt.includes('favorite color') ? 'blue' : 'UNANSWERABLE'),
    completeStructured: async <T>() => ({}) as T,
  };

  const mrInstances: LongMemEvalInstance[] = [
    {
      question_id: 'mr-1',
      question_type: 'multi-session',
      question: 'What is the favorite color?',
      answer: 'blue',
      haystack_sessions: [
        [{ role: 'user', content: 'My favorite color is blue.' }],
        [{ role: 'user', content: 'unrelated' }],
      ],
      answer_session_ids: [],
    },
    {
      question_id: 'ie-1',
      question_type: 'single-session-user',
      question: 'What is the favorite color?',
      answer: 'blue',
      haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
    },
  ];

  it('isolates MR questions only and labels the prompt variants', async () => {
    // Omit runs so the single-deterministic-run default is exercised.
    const { report, markdown } = await runMrAggregationAblation(mrInstances, embedding, llm);
    expect(report.questionCount).toBe(1);
    expect(report.baseline.name).toBe('mr-legacy-aggregation');
    expect(report.feature.name).toBe('mr-cot-aggregation');
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('records a declined answer as an abstention in both MR arms', async () => {
    // Pins the same defect the two TR arms had (see the ablation's docblock).
    // The MR arms answer through a custom `aggregationPrompt`, which opts out of
    // the bare-abstention re-ask but must NOT opt out of recording the
    // abstention: those are two different switches, and conflating them is how
    // the arm would report an abstention rate of 0.00% while the model declines
    // every question.
    const abstainingLlm: LLM = {
      complete: async () => 'UNANSWERABLE',
      completeStructured: async <T>() => ({}) as T,
    };
    const { report } = await runMrAggregationAblation(mrInstances, embedding, abstainingLlm);
    expect(report.baseline.metrics.abstentionRate).toBeGreaterThan(0);
    expect(report.feature.metrics.abstentionRate).toBeGreaterThan(0);
  });

  it('forwards temperature and a custom judge through the MR ablation', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        // A non-exact answer forces the judge path (exact matches are now
        // short-circuited without consulting the judge).
        return 'green';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const judgeQuestions: string[] = [];
    const judge: AnswerJudge = async (question, predicted, expected) => {
      judgeQuestions.push(question);
      return predicted === expected;
    };
    const { report } = await runMrAggregationAblation(mrInstances, embedding, capturingLlm, {
      runs: 2,
      temperature: 0.6,
      judge,
    });
    expect(report.questionCount).toBe(1);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
    expect(judgeQuestions.length).toBeGreaterThan(0);
  });
});

describe('runTemporalEngineAblation', () => {
  const embedding = new HashEmbedding(64);

  // An ordering question reaches the LLM judge (it is not a "how many" counting
  // question), so the judge-forwarding test below can assert the judge is used.
  const trInstances: LongMemEvalInstance[] = [
    {
      question_id: 'tr-1',
      question_type: 'temporal-reasoning',
      question: "Which event happened first, my cousin's wedding or Michael's engagement party?",
      answer: "Michael's engagement party",
      question_date: '2023/10/01',
      haystack_sessions: [
        [
          {
            role: 'user',
            content: "I attended my cousin's wedding and Michael's engagement party.",
          },
        ],
      ],
      haystack_dates: ['2023/05/15'],
    },
    {
      question_id: 'ie-1',
      question_type: 'single-session-user',
      question: 'What is the favorite color?',
      answer: 'blue',
      haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
    },
  ];

  const eventsLlm: LLM = {
    complete: async (prompt) => (prompt.includes('Specific events:') ? 'receive chandelier' : '4'),
    completeStructured: async <T>() =>
      ({
        events: [
          { name: "my cousin's wedding", date: '2023/05/15' },
          { name: "Michael's engagement party", date: '2023/04/06' },
        ],
      }) as T,
  };

  it('isolates TR questions only and labels the engine variants', async () => {
    const { report, markdown } = await runTemporalEngineAblation(trInstances, embedding, eventsLlm);
    expect(report.questionCount).toBe(1);
    expect(report.baseline.name).toBe('tr-llm-temporal');
    expect(report.feature.name).toBe('tr-deterministic-temporal');
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('records a declined answer as an abstention in both TR-engine arms', async () => {
    // The engine arm is the one that could hide this: if the deterministic path
    // returned a non-null answer it would never reach the LLM, so a decline
    // would be unreachable rather than unrecorded. Empty event extraction keeps
    // both arms on the LLM path, so the assertion is about recording.
    const abstainingLlm: LLM = {
      complete: async () => 'UNANSWERABLE',
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const { report } = await runTemporalEngineAblation(trInstances, embedding, abstainingLlm);
    expect(report.baseline.metrics.abstentionRate).toBeGreaterThan(0);
    expect(report.feature.metrics.abstentionRate).toBeGreaterThan(0);
  });

  it('forwards temperature and a custom judge through the temporal ablation', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        return '4';
      },
      completeStructured: async <T>() =>
        ({
          events: [
            { name: "my cousin's wedding", date: '2023/05/15' },
            { name: "Michael's engagement party", date: '2023/04/06' },
          ],
        }) as T,
    };
    const judgeQuestions: string[] = [];
    const judge: AnswerJudge = async (question, predicted, expected) => {
      judgeQuestions.push(question);
      return predicted === expected;
    };
    const { report } = await runTemporalEngineAblation(trInstances, embedding, capturingLlm, {
      runs: 2,
      temperature: 0.6,
      judge,
    });
    expect(report.questionCount).toBe(1);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
    expect(judgeQuestions.length).toBeGreaterThan(0);
  });
});

describe('runTimeWindowAnnotationAblation', () => {
  const embedding = new HashEmbedding(64);

  // A weekday-anchored lookup question: "last Saturday" resolves through the
  // extended engine, so the annotation has a window to measure against.
  const trInstances: LongMemEvalInstance[] = [
    {
      question_id: 'tr-window-1',
      question_type: 'temporal-reasoning',
      question: 'Who did I receive the jewelry from last Saturday?',
      answer: 'my aunt',
      question_date: '2023/04/10',
      haystack_sessions: [
        [
          { role: 'user', content: 'I received a crystal chandelier from my aunt.' },
          { role: 'user', content: 'I bought wire-wrapped jewelry-making tools.' },
        ],
      ],
      haystack_dates: ['2023/04/08', '2023/03/04'],
    },
    {
      question_id: 'ie-1',
      question_type: 'single-session-user',
      question: 'What is the favorite color?',
      answer: 'blue',
      haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
    },
  ];

  const llm: LLM = {
    complete: async () => 'my aunt',
    completeStructured: async <T>() => ({ events: [] }) as T,
  };

  it('isolates dated TR questions only and labels the annotation variants', async () => {
    const { report, markdown } = await runTimeWindowAnnotationAblation(trInstances, embedding, llm);
    // The IE question has no question_date, so it is excluded from the arm.
    expect(report.questionCount).toBe(1);
    expect(report.baseline.name).toBe('tr-no-time-window');
    expect(report.feature.name).toBe('tr-time-window');
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('shows the annotation in the prompt but not in the control arm', async () => {
    const prompts: string[] = [];
    const capturingLlm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'my aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    await runTimeWindowAnnotationAblation(trInstances, embedding, capturingLlm);
    // Both arms are evaluated, so the rendered field appears in exactly the
    // annotated arm's prompt — this is what makes the delta attributable to the
    // label rather than to the retrieval stack, which both arms share.
    expect(prompts.some((p) => p.includes('"timeWindow":'))).toBe(true);
    expect(prompts.some((p) => !p.includes('"timeWindow":'))).toBe(true);
  });

  it('runs with abstention enabled, so the population it exists to explain is observable', async () => {
    // P29 (analysis/verdicts/p29-retry-population-causes.md) found that the
    // questions this ablation was built for are ABSTENTIONS: temporal kinds the
    // deterministic engine will not serve abstain at 19.4% against 2.2% for the
    // kinds it does serve. The annotation's whole job is to let the reader tell
    // an in-window anchor from a near miss -- a discrimination that, when it
    // fails, manifests as an abstention.
    //
    // The arms used to disable abstention, so a declined answer was coerced to
    // the literal string `'unknown'` and recorded as `abstained: false`, pinning
    // the reported abstention rate at 0.00% whatever the model did. The accuracy
    // null from run 35162802298 is NOT invalidated by this -- `'unknown'` scores
    // exactly like an abstention, so a recovery would still have moved accuracy
    // and the discordant count -- but the run could not attribute anything, and
    // it measured a system that is not the one being graded: the graded feature
    // system abstains.
    const abstainingLlm: LLM = {
      complete: async () => 'UNANSWERABLE',
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const { report } = await runTimeWindowAnnotationAblation(trInstances, embedding, abstainingLlm);
    // A model that declines must be recorded as declining, in BOTH arms, or the
    // ablation cannot attribute an abstention change to the annotation.
    expect(report.baseline.metrics.abstentionRate).toBeGreaterThan(0);
    expect(report.feature.metrics.abstentionRate).toBeGreaterThan(0);
  });

  it('forwards a custom judge and temperature through the annotation ablation', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        // Deliberately NOT the expected answer: an exact match short-circuits
        // the scorer before the judge, so the answer must be a paraphrase for
        // this test to observe the judge being consulted at all.
        return 'my beloved aunt';
      },
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const judgeQuestions: string[] = [];
    const judge: AnswerJudge = async (question, predicted, expected) => {
      judgeQuestions.push(question);
      return predicted.includes(expected) || expected.includes(predicted);
    };
    const { report } = await runTimeWindowAnnotationAblation(trInstances, embedding, capturingLlm, {
      runs: 2,
      temperature: 0.6,
      judge,
    });
    expect(report.questionCount).toBe(1);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
    expect(judgeQuestions.length).toBeGreaterThan(0);
  });
});

describe('runDeterministicCoverageAblation', () => {
  const embedding = new HashEmbedding(64);

  const trInstances: LongMemEvalInstance[] = [
    {
      question_id: 'tr-cover-1',
      question_type: 'temporal-reasoning',
      // An eventLookup question: `computeTemporalAnswer` returns null for this
      // kind by construction, so the LLM (and therefore the judge) is always
      // reached. A counting question would be graded numerically and an
      // ordering/interval question with two extractable events would be answered
      // by the engine; neither can observe judge forwarding.
      question: 'Where did I attend the wedding two weeks ago?',
      answer: 'the botanical garden',
      question_date: '2023/10/01',
      haystack_sessions: [
        [
          { role: 'user', content: "I attended my cousin's wedding." },
          { role: 'user', content: "I attended Michael's engagement party." },
        ],
      ],
      haystack_dates: ['2023/05/15', '2023/04/06'],
    },
    {
      question_id: 'ie-1',
      question_type: 'single-session-user',
      question: 'What is the favorite color?',
      answer: 'blue',
      haystack_sessions: [[{ role: 'user', content: 'favorite color=blue' }]],
    },
  ];

  const llm: LLM = {
    complete: async () => '39',
    completeStructured: async <T>() =>
      ({
        events: [
          { name: "my cousin's wedding", date: '2023/05/15' },
          { name: "Michael's engagement party", date: '2023/04/06' },
        ],
      }) as T,
  };

  it('isolates dated TR questions and labels the engine variants', async () => {
    const { report, markdown } = await runDeterministicCoverageAblation(
      trInstances,
      embedding,
      llm,
    );
    expect(report.questionCount).toBe(1);
    expect(report.baseline.name).toBe('tr-base-engine');
    expect(report.feature.name).toBe('tr-extended-engine');
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('runs with abstention enabled, so weekday-anchored resolution can be observed', async () => {
    // The coverage ablation compares DEFAULT against EXTENDED engine options,
    // and `extendedTimeRange` is what lets a weekday anchor resolve at all.
    // Probed directly against run 35162802298: with DEFAULT options the two
    // weekday-anchored eventLookup fires ("last Saturday", "last Friday")
    // resolve to NO window, and with EXTENDED they resolve to a concrete date --
    // so the option provably changes the input for exactly those questions.
    //
    // Both of them abstained, and the arms disabled abstention -- so the run
    // reported +0.00pp with 0 discordant pairs AND an abstention rate of 0.00%,
    // the last figure being pinned there by construction rather than measured.
    // See analysis/verdicts/p29-retry-population-causes.md.
    const abstainingLlm: LLM = {
      complete: async () => 'UNANSWERABLE',
      completeStructured: async <T>() => ({ events: [] }) as T,
    };
    const { report } = await runDeterministicCoverageAblation(
      trInstances,
      embedding,
      abstainingLlm,
    );
    expect(report.baseline.metrics.abstentionRate).toBeGreaterThan(0);
    expect(report.feature.metrics.abstentionRate).toBeGreaterThan(0);
  });

  it('forwards a custom judge and temperature through the coverage ablation', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        return 'the rose garden';
      },
      completeStructured: async <T>() =>
        ({
          events: [
            { name: "my cousin's wedding", date: '2023/05/15' },
            { name: "Michael's engagement party", date: '2023/04/06' },
          ],
        }) as T,
    };
    const judgeQuestions: string[] = [];
    const judge: AnswerJudge = async (question, predicted, expected) => {
      judgeQuestions.push(question);
      // The two answers share only the noun "garden", so an exact-match
      // short-circuit cannot fire and the judge must be consulted.
      return predicted.includes('garden') && expected.includes('garden');
    };
    const { report } = await runDeterministicCoverageAblation(
      trInstances,
      embedding,
      capturingLlm,
      { runs: 2, temperature: 0.6, judge },
    );
    expect(report.questionCount).toBe(1);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
    expect(judgeQuestions.length).toBeGreaterThan(0);
  });
});

describe('runBitemporalKnowledgeUpdateAblation', () => {
  const embedding = new HashEmbedding(64);

  const kuInstances: LongMemEvalInstance[] = [
    {
      question_id: 'ku-1',
      question_type: 'knowledge-update',
      question: 'What is my current city?',
      answer: 'Shanghai',
      haystack_sessions: [
        [{ role: 'user', content: 'I lived in Beijing.' }],
        [{ role: 'user', content: 'I moved to Shanghai.' }],
      ],
    },
    {
      question_id: 'ku-2',
      question_type: 'knowledge-update',
      question: 'What is my favorite color?',
      answer: 'blue',
      haystack_sessions: [[{ role: 'user', content: 'My favorite color is blue.' }]],
    },
  ];

  const factsLlm: LLM = {
    complete: async (prompt) => (prompt.includes('Specific items:') ? 'city' : 'Shanghai'),
    completeStructured: async <T>() =>
      ({
        facts: [
          { subject: 'city', predicate: 'resides_in', object: 'Beijing', date: '2023/01/08' },
          { subject: 'city', predicate: 'resides_in', object: 'Shanghai', date: '2023/03/04' },
        ],
      }) as T,
  };

  it('isolates KU temporal questions only and labels the variants', async () => {
    const { report, markdown } = await runBitemporalKnowledgeUpdateAblation(
      kuInstances,
      embedding,
      factsLlm,
    );
    // Only the "current city" question carries a previous/current qualifier; the
    // "favorite color" question is excluded.
    expect(report.questionCount).toBe(1);
    expect(report.baseline.name).toBe('ku-cot-knowledge-update');
    expect(report.feature.name).toBe('ku-bitemporal-knowledge-update');
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('records a declined answer as an abstention in both KU arms', async () => {
    const abstainingLlm: LLM = {
      complete: async () => 'UNANSWERABLE',
      completeStructured: async <T>() => ({ facts: [] }) as T,
    };
    const { report } = await runBitemporalKnowledgeUpdateAblation(
      kuInstances,
      embedding,
      abstainingLlm,
    );
    expect(report.baseline.metrics.abstentionRate).toBeGreaterThan(0);
    expect(report.feature.metrics.abstentionRate).toBeGreaterThan(0);
  });

  it('forwards temperature through the bitemporal ablation', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        return 'Shanghai';
      },
      completeStructured: async <T>(
        _prompt: string,
        _schema: unknown,
        opts?: { temperature?: number },
      ) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        return {
          facts: [
            { subject: 'city', predicate: 'resides_in', object: 'Shanghai', date: '2023/03/04' },
          ],
        } as T;
      },
    };
    const { report } = await runBitemporalKnowledgeUpdateAblation(
      kuInstances,
      embedding,
      capturingLlm,
      { runs: 2, temperature: 0.6 },
    );
    expect(report.questionCount).toBe(1);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
  });
});

/**
 * Cache-sharing contract across every ablation.
 *
 * Background: the P5 measurement found that two arms resolving to the *same*
 * configuration disagreed on 2 of 127 TR questions in run `34389565513`, while the
 * main benchmark's two arms — which share a query-expansion cache and an answer
 * cache — disagreed on 0 of 470 questions. The difference was not noise: the arms
 * with separate caches re-query the hosted endpoint, which is not reproducible
 * across calls even at `temperature=0`, so an arm comparison silently included an
 * LLM-non-reproducibility term.
 *
 * These tests pin the contract directly. A counting LLM returns different text
 * for the same prompt on each call, simulating exactly that endpoint. Any arm
 * pair that shares an answer cache must then still agree question-for-question,
 * because the second arm must reuse the first arm's raw output rather than call
 * the model again.
 */
describe('runAbstentionRetryAblation', () => {
  const embedding = new HashEmbedding(64);

  const mrInstances: LongMemEvalInstance[] = [
    {
      question_id: 'mr-1',
      question_type: 'multi-session',
      question: 'How many items of clothing do I need to pick up or return?',
      answer: '2',
      haystack_sessions: [
        [{ role: 'user', content: 'I need to pick up my dry cleaning for the blazer.' }],
        [{ role: 'user', content: 'I need to return some boots to Zara.' }],
      ],
      answer_session_ids: [],
    },
  ];

  /**
   * An LLM that emits a bare abstention on the FIRST aggregation call for a
   * question and a real answer on the second. This is the minimal model that
   * makes the retry fire, so the test can tell a wired-in arm from an inert one.
   */
  function bareThenAnswerLlm(): LLM & { aggregationCalls: () => number } {
    let call = 0;
    return {
      aggregationCalls: () => call,
      complete: async (prompt: string) => {
        if (prompt.includes('Specific activities:')) return 'pick up, return';
        call++;
        return call % 2 === 1 ? 'UNANSWERABLE' : 'Answer: 2';
      },
      completeStructured: async <T>() => ({}) as T,
    };
  }

  /**
   * The ablation must measure the population the retry actually serves, and that
   * population is NOT multi-session.
   *
   * `respondWith` arms the retry on every path that builds a QA prompt, so the
   * single-session paths are where it fires in production: run `35097952715`
   * recorded 12 fires, all on IE/TR/KU, and 0 on ABS. The MR-scoped ablation
   * measured 121 multi-session questions and saw 1 fire — 92% of the retry's
   * real traffic was outside the experiment, so its `Δ = 0.00 pp` was evidence
   * about a population the retry barely touches.
   *
   * This test is the minimal witness: a dataset with ONLY single-session
   * questions. An MR-scoped ablation sees zero questions here and reports a
   * "measured zero"; a correctly scoped one sees the question and counts the
   * fire.
   */
  it('counts single-session questions, where the retry actually fires', async () => {
    const singleSessionInstances: LongMemEvalInstance[] = [
      {
        question_id: 'ss-1',
        question_type: 'single-session-user',
        question: 'Where do I live?',
        answer: 'Shanghai',
        haystack_sessions: [[{ role: 'user', content: 'I live in Shanghai.' }]],
        answer_session_ids: [],
      },
    ];
    let answerCall = 0;
    const llm: LLM = {
      complete: async (prompt: string) => {
        if (/^Specific \w[^\n]*:$/m.test(prompt)) return 'where I live';
        // First answer call abstains (arming the retry); the re-ask answers.
        const reply = answerCall % 2 === 0 ? 'Answer: UNANSWERABLE' : 'Answer: Shanghai';
        answerCall++;
        return reply;
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const { report, retryFires } = await runAbstentionRetryAblation(
      singleSessionInstances,
      embedding,
      llm,
    );
    expect(report.questionCount).toBe(1);
    expect(retryFires.questions).toBe(1);
    expect(retryFires.controlFires).toBe(0);
    expect(retryFires.treatmentFires).toBe(1);
  });

  it('labels the two arms and measures every question by default', async () => {
    const { report, markdown } = await runAbstentionRetryAblation(
      mrInstances,
      embedding,
      bareThenAnswerLlm(),
    );
    // The scope is the whole dataset, so a single MR instance is measured
    // because it was supplied — not because it is MR.
    expect(report.questionCount).toBe(1);
    expect(report.baseline.name).toBe('mr-retry-off');
    expect(report.feature.name).toBe('mr-retry-on');
    expect(markdown).toContain('Abstention-retry fires');
  });

  it('restricts the scope to the requested capabilities when asked', async () => {
    // The historical MR-only number has to stay reproducible: scoping is an
    // option, not a rollback of the default.
    const mixed: LongMemEvalInstance[] = [
      ...mrInstances,
      {
        question_id: 'ss-scope',
        question_type: 'single-session-user',
        question: 'Where do I live?',
        answer: 'Shanghai',
        haystack_sessions: [[{ role: 'user', content: 'I live in Shanghai.' }]],
        answer_session_ids: [],
      },
    ];
    const { retryFires } = await runAbstentionRetryAblation(mixed, embedding, bareThenAnswerLlm(), {
      retryAblationCapabilities: ['MR'],
    });
    expect(retryFires.questions).toBe(1);
  });

  it('fires only in the treatment arm, which is what makes the pair valid', async () => {
    // The single assertion that separates a real experiment from a void one: the
    // control disables the flag, so its fire count MUST be 0. A non-zero control
    // count means `enableAbstentionRetry: false` is not reaching the retry and
    // the two arms are not the comparison the ablation claims to make.
    const { retryFires } = await runAbstentionRetryAblation(
      mrInstances,
      embedding,
      bareThenAnswerLlm(),
    );
    expect(retryFires.controlFires).toBe(0);
    expect(retryFires.treatmentFires).toBeGreaterThan(0);
    expect(retryFires.questions).toBe(1);
  });

  /**
   * The ablation's control must stay silent on EVERY path the retry now serves,
   * not just the multi-session one it was written for.
   *
   * The retry was widened from `answerSessions` to every path except abstention,
   * so a control that only gated the multi-session call site would let the other
   * capabilities retry anyway. The paired Δaccuracy would then credit the retry
   * with a change the control also underwent — the arms would still differ by
   * exactly one flag in the config while differing by two in behaviour, which no
   * assertion on `retryFires.controlFires` can see if the counter only reads
   * multi-session traces.
   */
  it('keeps the control disarmed on the single-session paths too', async () => {
    const controlTraces: DecisionTrace[] = [];
    const treatmentTraces: DecisionTrace[] = [];
    // The expansion call returns a phrase; only the ANSWER calls draw from the
    // queue. Sharing one counter between the two lets an expansion call consume a
    // queued answer, which on this path made the control return `'2'` and hid the
    // distinction the test exists to draw.
    let answerCall = 0;
    const llm: LLM = {
      complete: async (prompt: string) => {
        if (/^Specific \w[^\n]*:$/m.test(prompt)) return 'where I live';
        const reply = answerCall % 2 === 0 ? 'Answer: UNANSWERABLE' : 'Answer: 2';
        answerCall++;
        return reply;
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const shared = { embedding, llm, enableAbstention: true } as const;
    const control = new NaturalLanguageMemorySystem('c', {
      ...shared,
      enableAbstentionRetry: false,
      onDecision: (t) => controlTraces.push(t),
    });
    const treatment = new NaturalLanguageMemorySystem('t', {
      ...shared,
      enableAbstentionRetry: true,
      onDecision: (t) => treatmentTraces.push(t),
    });
    // A single-session question, which the retry only began serving in this
    // change: the control must decline, the treatment must recover.
    const context = ['Q: where do I live? A: Shanghai.'];
    expect(await control.answer('Where do I live?', context)).toBeNull();
    expect(await treatment.answer('Where do I live?', context)).toBe('2');
    expect(controlTraces[0]!.retryArmed).toBeUndefined();
    expect(treatmentTraces[0]!.retryArmed).toBe(true);
  });

  it('reports a zero fire count as inert rather than as a measured zero', async () => {
    // must say so: `Δ = 0.00 pp` and `Δ = 0.00 pp with 0 fires` are entirely
    // different claims, and the ablation table alone renders them identically.
    const llm: LLM = {
      complete: async (prompt: string) =>
        prompt.includes('Specific activities:') ? 'pick up, return' : 'Answer: 2',
      completeStructured: async <T>() => ({}) as T,
    };
    const { retryFires, markdown } = await runAbstentionRetryAblation(mrInstances, embedding, llm);
    expect(retryFires.controlFires).toBe(0);
    expect(retryFires.treatmentFires).toBe(0);
    expect(markdown).toContain('INERT ON THIS DATASET');
    expect(markdown).not.toContain('INVALID EXPERIMENT');
  });

  it('flags a non-zero control fire count as an invalid experiment', async () => {
    // The report cannot detect this itself — the runner counts what it observes —
    // so the flagging path is exercised through `formatRetryFireSection`, which
    // is the function the report renders through.
    const markdown = formatRetryFireSection({
      controlFires: 3,
      treatmentFires: 3,
      questions: 121,
    });
    expect(markdown).toContain('INVALID EXPERIMENT');
    expect(markdown).not.toContain('INERT ON THIS DATASET');
  });

  it('renders the treatment fire rate without dividing by zero on an empty dataset', async () => {
    const markdown = formatRetryFireSection({
      controlFires: 0,
      treatmentFires: 0,
      questions: 0,
    });
    expect(markdown).toContain('0.00%');
  });

  it('forwards temperature through both arms', async () => {
    const temperatures: number[] = [];
    const llm: LLM = {
      complete: async (prompt, opts) => {
        if (prompt.includes('Specific activities:')) return 'pick up, return';
        temperatures.push(opts?.temperature ?? Number.NaN);
        return 'Answer: 2';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    await runAbstentionRetryAblation(mrInstances, embedding, llm, { runs: 2, temperature: 0.6 });
    expect(temperatures.length).toBeGreaterThan(0);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
  });

  it('shares one cache across the arms so a byte-identical prompt is never re-sent', async () => {
    // The pairing invariant: the hosted endpoint is not reproducible across
    // calls even at temperature 0, so arms that re-query a byte-identical prompt
    // acquire discordance they were not built to measure. Both arms use the
    // default aggregation prompt, so every prompt they share is byte-identical —
    // which makes sharing mandatory here, not merely economical.
    const prompts = new Map<string, number>();
    const llm: LLM = {
      complete: async (prompt: string) => {
        prompts.set(prompt, (prompts.get(prompt) ?? 0) + 1);
        if (prompt.includes('Specific activities:')) return 'pick up, return';
        return 'Answer: 2';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    await runAbstentionRetryAblation(mrInstances, embedding, llm);
    for (const [prompt, seen] of prompts) {
      expect(seen, `prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
    expect(prompts.size).toBeGreaterThan(0);
  });

  it('reports a costed null when a byte-identical re-ask cannot differ', async () => {
    // This test used to assert the opposite, and the reversal is the P28
    // finding. It read: "sharing is safe only because a fired retry BYPASSES
    // the cache; a cache-first retry would read back the abstention it just
    // stored and the treatment would collapse onto the control."
    //
    // That was true of a retry whose second prompt DIFFERED. The retry was
    // rewritten to differ (f39e7f9) and the rewrite recovered nothing on its own
    // target population -- 14 fires, 0 gains, run 35162802298. With the prompt
    // held equal, reading back the first attempt IS the second attempt, and the
    // treatment arm collapsing onto the control's verdict is not a masked
    // feature: it is the honest report of a mechanism that cannot change an
    // outcome.
    //
    // What the harness must never do is report 0.00 pp while hiding that the
    // feature never ran. It does not: the fire count is reported separately and
    // stays non-zero, which is what separates "costed null" from "unwired".
    const llm = bareThenAnswerLlm();
    const { retryFires, report } = await runAbstentionRetryAblation(mrInstances, embedding, llm);
    expect(retryFires.treatmentFires).toBeGreaterThan(0);
    expect(retryFires.controlFires).toBe(0);
    // The null is measured, and the paired statistic agrees with it.
    expect(report.ablation.delta).toBe(0);
    expect(report.ablation.discordant.baselineCorrectFeatureIncorrect).toBe(0);
    expect(report.ablation.discordant.baselineIncorrectFeatureCorrect).toBe(0);
  });
});

describe('ablation arms share the answer cache', () => {
  const embedding = new HashEmbedding(64);

  type CountingLlm = LLM & {
    /** Calls whose prompt was not served from the answer cache. */
    uncachedCalls: () => number;
    /** Distinct prompts seen, to confirm the arms really issue identical prompts. */
    prompts: Map<string, number>;
    /**
     * The same count for `completeStructured`. Tracked separately because the two
     * are different LLM entry points with different caches: an earlier version of
     * this helper recorded only `complete`, the structured path was left
     * uncached, and every test in this block passed while the KU and TR
     * capabilities still carried a re-query term.
     */
    structuredPrompts: Map<string, number>;
  };

  /**
   * An LLM that answers a repeated prompt differently every time. Deterministic
   * by prompt would make a cache-sharing bug invisible, which is the whole point:
   * the real endpoint is not deterministic, so the test's model must not be either.
   */
  function nonReproducibleLlm(): CountingLlm {
    const prompts = new Map<string, number>();
    const structuredPrompts = new Map<string, number>();
    let calls = 0;
    return {
      prompts,
      structuredPrompts,
      uncachedCalls: () => calls,
      complete: async (prompt: string) => {
        const seen = (prompts.get(prompt) ?? 0) + 1;
        prompts.set(prompt, seen);
        calls++;
        // Same prompt, different answer each time it is actually sent.
        return seen === 1 ? 'blue' : `blue-variant-${seen}`;
      },
      completeStructured: async <T>(prompt: string) => {
        const seen = (structuredPrompts.get(prompt) ?? 0) + 1;
        structuredPrompts.set(prompt, seen);
        calls++;
        // Non-empty, so the temporal and bitemporal paths proceed past their
        // early returns and actually exercise the structured call.
        return {
          events: [{ description: 'bought a lamp', turnDate: '2023/05/07' }],
          facts: [{ subject: 'lamp', object: 'IKEA', validFrom: '2023/05/07' }],
        } as T;
      },
    } as CountingLlm;
  }

  const mrInstances: LongMemEvalInstance[] = [
    {
      question_id: 'mr-1',
      question_type: 'multi-session',
      question: 'What is the favorite color?',
      answer: 'blue',
      haystack_sessions: [[{ role: 'user', content: 'My favorite color is blue.' }]],
      answer_session_ids: [],
    },
  ];

  const trInstances: LongMemEvalInstance[] = [
    {
      question_id: 'tr-1',
      question_type: 'temporal-reasoning',
      question: 'How many days ago did I buy the lamp?',
      answer: '3',
      question_date: '2023/05/10',
      haystack_sessions: [[{ role: 'user', content: 'I bought a lamp.' }]],
      haystack_dates: ['2023/05/07'],
    },
  ];

  const kuInstances: LongMemEvalInstance[] = [
    {
      question_id: 'ku-1',
      question_type: 'knowledge-update',
      question: 'Where do I live now?',
      answer: 'Shanghai',
      question_date: '2023/05/10',
      haystack_sessions: [[{ role: 'user', content: 'I moved to Shanghai.' }]],
      haystack_dates: ['2023/05/01'],
    },
  ];

  it('never lets the MR arms share a prompt, so the cache cannot mask the treatment', async () => {
    // The MR arms differ in `aggregationPrompt`, so every aggregation prompt is
    // distinct between them and no answer-cache entry is shared. That is a weaker
    // guarantee than the TR arms enjoy — for MR the cache buys a saving on any
    // prompt both arms happen to issue, not a correctness guarantee — but it must
    // hold, or sharing would collapse the two arms into one call and the ablation
    // would measure nothing.
    const llm = nonReproducibleLlm();
    await runMrAggregationAblation(mrInstances, embedding, llm);
    for (const [prompt, seen] of llm.prompts) {
      expect(seen, `prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });

  it('exercises both MR prompt templates so the ablation is a real comparison', async () => {
    const llm = nonReproducibleLlm();
    const { report } = await runMrAggregationAblation(mrInstances, embedding, llm, {
      judge: async (_question, predicted, expected) => predicted === expected,
    });
    expect(report.ablation.perCapability.MR!.total).toBe(1);
    // Two distinct aggregation prompts on the same question means the contrast is
    // real; one would mean the cache merged the arms.
    const aggregationPrompts = [...llm.prompts.keys()].filter((p) => p.includes('favorite color'));
    expect(aggregationPrompts.length).toBeGreaterThan(1);
  });

  it('keeps both TR-engine arms in agreement when the model is not reproducible', async () => {
    const llm = nonReproducibleLlm();
    await runTemporalEngineAblation(trInstances, embedding, llm, {
      judge: async (_question, predicted, expected) => predicted === expected,
    });
    for (const [prompt, seen] of llm.prompts) {
      expect(seen, `prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });

  it('keeps both TR-window arms in agreement when the model is not reproducible', async () => {
    const llm = nonReproducibleLlm();
    await runTimeWindowAnnotationAblation(trInstances, embedding, llm, {
      judge: async (_question, predicted, expected) => predicted === expected,
    });
    for (const [prompt, seen] of llm.prompts) {
      expect(seen, `prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });

  it('keeps both TR-coverage arms in agreement when the model is not reproducible', async () => {
    const llm = nonReproducibleLlm();
    await runDeterministicCoverageAblation(trInstances, embedding, llm, {
      judge: async (_question, predicted, expected) => predicted === expected,
    });
    for (const [prompt, seen] of llm.prompts) {
      expect(seen, `prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });

  it('keeps both KU-bitemporal arms in agreement when the model is not reproducible', async () => {
    const llm = nonReproducibleLlm();
    await runBitemporalKnowledgeUpdateAblation(kuInstances, embedding, llm, {
      judge: async (_question, predicted, expected) => predicted === expected,
    });
    for (const [prompt, seen] of llm.prompts) {
      expect(seen, `prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });

  // The tests below cover the structured LLM entry point, which the four above do
  // not. `complete` and `completeStructured` are separate methods with separate
  // caches, and the structured one was left uncached when the answer cache was
  // introduced — so the KU capability still carried a re-query term and showed
  // 0 broken / 1 repaired on a run whose every other capability was exactly
  // paired. Every test in this block passed anyway, because the helper never
  // recorded a structured call.
  //
  // Note the shape of the bug: the bitemporal path returns WITHOUT passing
  // through `respondWith`, so it consults neither the abstention gate nor the
  // answer cache. A test that only asserts on the ablation arms cannot see it —
  // in the KU *ablation* only one arm enables the bitemporal path, so there is
  // nothing to deduplicate. It only appears when both arms run it, which is what
  // the main benchmark does.
  it('never re-sends a byte-identical structured prompt across the main benchmark arms', async () => {
    const llm = nonReproducibleLlm();
    await runNaturalLanguageBenchmark(kuInstances, embedding, llm, {
      judge: async (_question, predicted, expected) => predicted === expected,
    });
    for (const [prompt, seen] of llm.structuredPrompts) {
      expect(seen, `structured prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
    expect(llm.structuredPrompts.size).toBeGreaterThan(0);
  });

  it('caches the structured result per prompt and schema, not per arm', async () => {
    // Two systems sharing one structured cache must issue exactly one call for a
    // question, regardless of how many arms ask it.
    const structuredPrompts = new Map<string, number>();
    let calls = 0;
    const llm = {
      complete: async () => 'blue',
      completeStructured: async <T>(prompt: string) => {
        structuredPrompts.set(prompt, (structuredPrompts.get(prompt) ?? 0) + 1);
        calls++;
        return {
          events: [{ description: 'bought a lamp', turnDate: '2023/05/07' }],
          facts: [{ subject: 'lamp', object: 'IKEA', validFrom: '2023/05/07' }],
        } as T;
      },
    } as unknown as CountingLlm;
    const shared = new Map<string, unknown>();
    const mk = (name: string, abstain: boolean) =>
      new NaturalLanguageMemorySystem(name, {
        embedding,
        llm,
        enableAbstention: abstain,
        queryExpansionCache: new Map<string, string[]>(),
        answerCache: new Map<string, string>(),
        structuredCache: shared,
      });
    const armA = mk('arm-a', false);
    const armB = mk('arm-b', true);
    const context = ['[2023/05/07] user: I bought a lamp.'];
    for (const sys of [armA, armB]) {
      await sys.answerTemporal('How many days ago did I buy the lamp?', context, '2023/05/10');
    }
    expect(calls).toBe(structuredPrompts.size);
    expect(shared.size).toBeGreaterThan(0);
    for (const [prompt, seen] of structuredPrompts) {
      expect(seen, `structured prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });

  it('routes the KU bitemporal extraction through the structured cache', async () => {
    // The bitemporal path returns without passing through `respondWith`, so it
    // never touches the answer cache. This drives two systems that share only the
    // structured cache and asserts the extraction call is issued once.
    //
    // This is a unit-level companion to the main-benchmark test above: it covers
    // the cache mechanism itself, while that test covers the runner wiring the
    // cache in. Both are needed — the wiring test fails if the runner stops
    // passing `structuredCache`, and this one fails if `completeStructuredCached`
    // stops consulting it.
    const structuredPrompts = new Map<string, number>();
    const llm = {
      complete: async () => 'blue',
      completeStructured: async <T>(prompt: string) => {
        structuredPrompts.set(prompt, (structuredPrompts.get(prompt) ?? 0) + 1);
        return {
          facts: [{ subject: 'lamp', object: 'IKEA', validFrom: '2023/05/07' }],
        } as T;
      },
    } as unknown as CountingLlm;
    const shared = new Map<string, unknown>();
    const mk = (name: string) =>
      new NaturalLanguageMemorySystem(name, {
        embedding,
        llm,
        enableAbstention: false,
        queryExpansionCache: new Map<string, string[]>(),
        answerCache: new Map<string, string>(),
        structuredCache: shared,
      });
    const context = [
      '[2023/04/01] user: I used to live in Beijing.',
      '[2023/05/01] user: I moved to Shanghai.',
    ];
    await mk('arm-a').answerKnowledgeUpdate('Where did I live before?', context);
    await mk('arm-b').answerKnowledgeUpdate('Where did I live before?', context);
    // Non-vacuity: the extraction must actually have run, or the "sent once"
    // assertion below would hold trivially on an empty map.
    expect(structuredPrompts.size).toBeGreaterThan(0);
    expect(shared.size).toBe(structuredPrompts.size);
    for (const [prompt, seen] of structuredPrompts) {
      expect(seen, `structured prompt sent ${seen} times: ${prompt.slice(0, 60)}`).toBe(1);
    }
  });
});

describe('runQueryExpansionDecompositionAblation', () => {
  const embedding = new HashEmbedding(64);

  // One conjunctive ABS question (the mechanism's target: the user did NOT use
  // one of the two operands, so the honest answer is an abstention) plus one
  // plain IE question that must be unaffected. Scoping to ABS+IE is what the
  // runner does by default, so this fixture exercises the real scope.
  //
  // The fixture is deliberately NOT the real seven-question cohort, so every
  // test here passes `requireCohortCoverage: false`: the guard is about a
  // dataset property, and a hermetic fixture cannot satisfy it. The guard's own
  // behaviour is tested in the `cohort coverage guard` block below, which
  // supplies the real ids.
  const conjunctionInstances: LongMemEvalInstance[] = [
    {
      question_id: 'abs-chili_abs',
      question_type: 'single-session-user',
      question: 'Did I use chili or tomatoes in the recipe I made last week?',
      answer: null as never,
      haystack_sessions: [
        [
          { role: 'user', content: 'I made a big batch of tomato sauce last week.' },
          { role: 'user', content: 'The sauce needed more salt.' },
        ],
      ],
      answer_session_ids: [],
    },
    {
      question_id: 'ie-shelf',
      question_type: 'single-session-user',
      question: 'Where did I buy the bookshelf?',
      answer: 'the furniture store on Main St.',
      haystack_sessions: [[{ role: 'user', content: 'bought a bookshelf at the furniture store' }]],
    },
  ];

  const unscoped = { requireCohortCoverage: false } as const;

  it('isolates the scoped capabilities and labels the two expansion variants', async () => {
    const llm: LLM = {
      complete: async () => 'chili, tomatoes, chili or tomatoes',
      completeStructured: async <T>() => ({}) as T,
    };
    const { report, markdown } = await runQueryExpansionDecompositionAblation(
      conjunctionInstances,
      embedding,
      llm,
      unscoped,
    );
    expect(report.baseline.name).toBe('conjunction-fused');
    expect(report.feature.name).toBe('conjunction-decomposed');
    expect(report.questionCount).toBe(2);
    expect(markdown).toContain('Cortex Benchmark Report');
  });

  it('scopes to the requested capabilities', async () => {
    const llm: LLM = {
      complete: async () => 'x',
      completeStructured: async <T>() => ({}) as T,
    };
    const { report } = await runQueryExpansionDecompositionAblation(
      conjunctionInstances,
      embedding,
      llm,
      { capabilities: ['IE'], requireCohortCoverage: false },
    );
    // The ABS question is excluded, so only the IE question remains.
    expect(report.questionCount).toBe(1);
  });

  it('sends a DIFFERENT expansion prompt in the treatment arm, so the cache cannot mask it', async () => {
    const prompts: string[] = [];
    const llm: LLM = {
      complete: async (prompt) => {
        prompts.push(prompt);
        return 'chili, tomatoes';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    await runQueryExpansionDecompositionAblation(conjunctionInstances, embedding, llm, unscoped);
    // Expansion happens once per arm per question, and the two arms must not
    // share a prompt for the conjunctive question -- if they did, the shared
    // expansion cache would serve the control's phrases to the treatment and the
    // delta would measure nothing.
    const expansion = prompts.filter((p) => p.includes('Specific items:'));
    expect(expansion.length).toBeGreaterThanOrEqual(2);
    expect(expansion.some((p) => p.includes('TWO OR MORE'))).toBe(true);
    expect(expansion.some((p) => !p.includes('TWO OR MORE'))).toBe(true);
  });

  it('records a declined answer as an abstention in both arms', async () => {
    const abstainingLlm: LLM = {
      complete: async () => 'UNANSWERABLE',
      completeStructured: async <T>() => ({}) as T,
    };
    const { report } = await runQueryExpansionDecompositionAblation(
      conjunctionInstances,
      embedding,
      abstainingLlm,
      unscoped,
    );
    expect(report.baseline.metrics.abstentionRate).toBeGreaterThan(0);
    expect(report.feature.metrics.abstentionRate).toBeGreaterThan(0);
  });

  it('forwards temperature and a custom judge through the ablation', async () => {
    const temperatures: number[] = [];
    const capturingLlm: LLM = {
      complete: async (_prompt, opts) => {
        temperatures.push(opts?.temperature ?? Number.NaN);
        return 'tomatoes';
      },
      completeStructured: async <T>() => ({}) as T,
    };
    const judge: AnswerJudge = async () => false;
    const { report } = await runQueryExpansionDecompositionAblation(
      conjunctionInstances,
      embedding,
      capturingLlm,
      { runs: 1, temperature: 0.6, judge, requireCohortCoverage: false },
    );
    expect(report.questionCount).toBe(2);
    expect(temperatures.every((t) => t === 0.6)).toBe(true);
  });

  describe('cohort coverage guard', () => {
    const inert: LLM = {
      complete: async () => 'x',
      completeStructured: async <T>() => ({}) as T,
    };

    /** A conjunctive ABS instance carrying one of the real pre-registered ids. */
    function cohortMember(id: string): LongMemEvalInstance {
      return {
        question_id: id,
        question_type: id.startsWith('gpt4_') ? 'temporal-reasoning' : 'multi-session',
        question: `question for ${id}`,
        answer: null as never,
        haystack_sessions: [[{ role: 'user', content: `memories relevant to ${id}` }]],
        answer_session_ids: [],
      };
    }

    function fullCohort(): LongMemEvalInstance[] {
      return CONJUNCTION_ABS_COHORT.map(cohortMember);
    }

    it('throws when the sample kept only part of the pre-registered cohort', async () => {
      // The real failure mode: LIMIT=60 keeps 1 of the 6 controls, so P3 would
      // score 1/1 and read as a pass. Removing the guard makes this test fail by
      // resolving instead of rejecting.
      const partial = [cohortMember(CONJUNCTION_ABS_TARGET), cohortMember('80ec1f4f_abs')];
      await expect(
        runQueryExpansionDecompositionAblation(partial, embedding, inert),
      ).rejects.toThrow(/cohort is incomplete/);
    });

    it('names the missing cohort members in the error', async () => {
      const partial = [cohortMember(CONJUNCTION_ABS_TARGET)];
      await expect(
        runQueryExpansionDecompositionAblation(partial, embedding, inert),
      ).rejects.toThrow(/edced276_abs/);
    });

    it('emits a guard message the skip recorder can deconstruct', async () => {
      // `parseMissingCohortMembers` recovers the missing ids from the guard's
      // message TEXT, because the throw is the only place they exist by the time
      // the CLI catches it. That makes the two modules coupled through a string,
      // and a coupling nothing tests is a coupling that breaks silently: reword
      // the guard and every skip record loses its ids while the whole suite stays
      // green, which is exactly the data loss the recorder was added to prevent.
      //
      // `ablation-skip.test.ts` parses a hand-copied literal of this message, so
      // it pins the PARSER but cannot notice the guard drifting away from the
      // copy. This test runs the REAL guard and parses what actually comes out,
      // so the two sides are bound to each other rather than to a transcription.
      const partial = [cohortMember(CONJUNCTION_ABS_TARGET)];
      const error = await runQueryExpansionDecompositionAblation(partial, embedding, inert).then(
        () => null,
        (err: unknown) => err,
      );
      expect(error).toBeInstanceOf(Error);

      const record = buildAblationSkipRecord('conjunction', error, CONJUNCTION_ABS_COHORT.length);
      // Every cohort member except the one supplied must be recovered. Asserting
      // the exact set rather than a count, because "6 of 6" is also what a parser
      // returning six wrong strings would produce.
      expect(new Set(record.missing)).toEqual(
        new Set(CONJUNCTION_ABS_COHORT.filter((id) => id !== CONJUNCTION_ABS_TARGET)),
      );
      expect(record.required).toBe(CONJUNCTION_ABS_COHORT.length);
      // And the reason is carried unmodified, so a reader can see the guard's own
      // wording next to the ids it produced.
      expect(record.reason).toMatch(/cohort is incomplete/);
    });

    it('runs and reports full coverage when the whole cohort is present', async () => {
      const { coverage, report } = await runQueryExpansionDecompositionAblation(
        fullCohort(),
        embedding,
        inert,
      );
      expect(coverage.ratio).toBe(1);
      expect(coverage.missing).toEqual([]);
      expect(report.questionCount).toBe(CONJUNCTION_ABS_COHORT.length);
    });

    it('still reports the shortfall when the guard is deliberately disabled', async () => {
      // The opt-out exists for smoke runs and partial re-measurements. A
      // shortfall must remain visible in the returned coverage, never swallowed.
      const partial = [cohortMember(CONJUNCTION_ABS_TARGET), cohortMember('80ec1f4f_abs')];
      const { coverage } = await runQueryExpansionDecompositionAblation(partial, embedding, inert, {
        requireCohortCoverage: false,
      });
      expect(coverage.present).toEqual([CONJUNCTION_ABS_TARGET, '80ec1f4f_abs']);
      expect(coverage.missing.length).toBe(CONJUNCTION_ABS_COHORT.length - 2);
      expect(coverage.ratio).toBeCloseTo(2 / CONJUNCTION_ABS_COHORT.length);
    });

    it('counts only cohort members the ablation actually runs', async () => {
      // A cohort member present in the sample but outside the scoped
      // capabilities is not scored, so counting it as covered would let a
      // mis-scoped arm satisfy its own guard. Scoping to IE excludes every ABS
      // question, so a full cohort becomes zero coverage.
      await expect(
        runQueryExpansionDecompositionAblation(fullCohort(), embedding, inert, {
          capabilities: ['IE'],
        }),
      ).rejects.toThrow(/0\/7 present/);
    });
  });
});

describe('the runner records the feature configuration it was given', () => {
  /**
   * The runner must record the configuration it actually received, and the record
   * must be observable on the report it returns.
   *
   * Asserted through `runNaturalLanguageBenchmark` rather than a private helper:
   * the property that matters is on the produced report, and the earlier version
   * of this record -- a literal object written at one call site -- left the whole
   * suite green because nothing observed the field. A record that cannot fail a
   * test is a comment.
   *
   * The config is passed explicitly here because the CLI supplies its own (only it
   * knows whether a reranker was *requested* and what `CORTEX_RERANK` said). What
   * this pins is that a supplied config reaches the report unchanged, in every
   * direction, which is what makes the artifact a description of the run.
   */
  const emptyEmbedding = createEmbeddingFromEnv({});
  const stubLlm = { complete: async () => 'yes' } as unknown as LLM;

  async function configOf(featureConfig: Record<string, boolean>) {
    const { report } = await runNaturalLanguageBenchmark([], emptyEmbedding, stubLlm, {
      featureConfig,
      runs: 1,
    });
    return report.featureConfig;
  }

  it('records every switch, including the ones that are off', async () => {
    // `false` must be recorded, not omitted: a report listing only enabled
    // switches cannot distinguish "this switch was off" from "this run predates
    // the switch", and only the first makes the numbers interpretable.
    const config = await configOf({
      candidateDiscrimination: false,
      retrievalSides: false,
      entityIdentityClause: false,
      reranker: false,
    });
    expect(config).toEqual({
      candidateDiscrimination: false,
      retrievalSides: false,
      entityIdentityClause: false,
      reranker: false,
    });
  });

  it('carries the supplied value through in both directions', async () => {
    // Falsifiable both ways: a hardcoded object fails one of these two cases.
    expect(
      await configOf({ candidateDiscrimination: true, retrievalSides: true, reranker: false }),
    ).toMatchObject({ candidateDiscrimination: true, retrievalSides: true });

    expect(
      await configOf({ candidateDiscrimination: false, retrievalSides: false, reranker: true }),
    ).toMatchObject({ candidateDiscrimination: false, retrievalSides: false, reranker: true });
  });

  it('distinguishes the two arms of an A/B by the one switch that differs', async () => {
    // This is the property the C5 comparison needed and did not have: two
    // artifacts that differ only in `retrievalSides` must be distinguishable from
    // the files themselves.
    const control = await configOf({ candidateDiscrimination: true, retrievalSides: false });
    const feature = await configOf({ candidateDiscrimination: true, retrievalSides: true });

    expect(control?.retrievalSides).toBe(false);
    expect(feature?.retrievalSides).toBe(true);
    expect(control?.candidateDiscrimination).toBe(feature?.candidateDiscrimination);
  });

  it('derives a truthful record when the caller supplied none', async () => {
    // A library caller that passes no config still gets one, derived from the
    // options it did pass. Omitting the field would be worse than deriving it:
    // three of these four switches default in a way a reader cannot see from the
    // call site, and the artifact is the only place that records what the run
    // actually used.
    //
    // The derived values are asserted exactly, because each is a default that a
    // reader has to be able to trust: the two B7 switches default off, the
    // entity-identity clause defaults ON (unset means the shipped configuration),
    // no reranker was supplied, and the aggregation critique defaults off -- it
    // costs two model calls per enumeration question, so a caller that did not ask
    // for it must not get it.
    const { report } = await runNaturalLanguageBenchmark([], emptyEmbedding, stubLlm, { runs: 1 });
    expect(report.featureConfig).toEqual({
      candidateDiscrimination: false,
      retrievalSides: false,
      entityIdentityClause: true,
      reranker: false,
      aggregationCritique: false,
      aggregationCritiquePerItem: false,
    });
    // And it reaches the rendered report, not just the object.
    const md = formatAblationReport(report);
    expect(md).toContain('`entityIdentityClause=on`');
    expect(md).toContain('`retrievalSides=off`');
  });
});
