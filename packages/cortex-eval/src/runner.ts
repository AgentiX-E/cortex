/**
 * End-to-end embedding benchmark runner: loads LongMemEval instances, builds a
 * naive baseline and an abstaining feature system over the same embedding, runs
 * a scientific ablation, and renders a Markdown report.
 */
import type { EmbeddingModel, LLM } from '@agentix-e/cortex-core';
import type { RerankScoreFn } from '@agentix-e/cortex-core';
import {
  loadLongMemEval,
  toCapability,
  type LongMemEvalInstance,
} from './datasets/longmemeval-loader.js';
import { cohortCoverage, type CohortCoverage } from './datasets/sampling.js';
import type { Capability } from './types.js';
import { EmbeddingMemorySystem } from './embedding-memory.js';
import {
  buildAggregationQaPrompt,
  buildLegacyAggregationQaPrompt,
  buildQueryExpansionPromptWith,
  NaturalLanguageMemorySystem,
} from './natural-language-memory.js';
import { CANDIDATE_ANNOTATION_VERSION } from './candidate-context.js';
import { assertOracleReached, oracleEvidenceDataset } from './oracle-evidence.js';
import { createLlmJudge, type AnswerJudge } from './judge.js';
import { judgeScorer } from './metrics.js';
import {
  buildRecordsFromDataset,
  type RecordableQuestion,
  type RecordableTrace,
} from './question-record.js';
import type { DecisionTrace } from './natural-language-memory.js';
import { classifyKnowledgeUpdateQualifier } from './fact-store.js';
import { EXTENDED_ENGINE_OPTIONS } from './temporal-engine.js';
import {
  formatAblationReport,
  retryFireLines,
  runAblationReport,
  type AblationReport,
  type FeatureConfig,
} from './report.js';

/**
 * Fallback counters read off a reranker that exposes them.
 *
 * This is deliberately a structural read rather than a widened `RerankScoreFn`.
 * The score contract is `(pairs) => Promise<number[]>`, and it is implemented by
 * the `/rerank` HTTP client, the local cross-encoder, and the LLM adapter alike.
 * Adding counters to it would force every implementation — including the ones that
 * cannot fail this way — to carry accounting they have no use for, so the counter
 * is an optional capability detected at the boundary instead.
 */
export type RerankFallbackReport = {
  /** Buckets whose reply did not parse, so their ordering was left as retrieved. */
  fallbackCount: number;
  /** Buckets attempted. The ratio is the provider's parse-failure rate. */
  bucketCount: number;
};

/**
 * Read the fallback counters a reranker may expose, or `null` if it exposes none.
 *
 * `null` rather than zero on purpose. A plain `RerankScoreFn` has no counters, and
 * reporting `0 / 0` for it would put a fabricated measurement in the report next to
 * real ones. Whether reranking actually ran is the single fact that decides if a
 * `0.00pp` delta means "no effect" or "never executed", so "unknown" has to be
 * representable — and it also catches the partially-instrumented case, where a
 * non-finite counter would otherwise render as `NaN` beside plausible numbers.
 */
export function readRerankFallbacks(
  reranker: RerankScoreFn | undefined,
): RerankFallbackReport | null {
  if (reranker === undefined) {
    return null;
  }
  const { fallbackCount, bucketCount } = reranker as {
    fallbackCount?: unknown;
    bucketCount?: unknown;
  };
  if (
    typeof fallbackCount !== 'number' ||
    typeof bucketCount !== 'number' ||
    !Number.isFinite(fallbackCount) ||
    !Number.isFinite(bucketCount)
  ) {
    return null;
  }
  return { fallbackCount, bucketCount };
}

export type BenchmarkRunnerOptions = {
  /** Abstention threshold for the feature system (default 0.5). */
  abstainThreshold?: number;
  /**
   * Cross-encoder reranking stage for the feature system (roadmap measure B1).
   * Left undefined, the feature system runs exactly as before the stage existed,
   * which is what makes the ablation arms comparable.
   *
   * The BASELINE deliberately never reranks. The baseline exists to be the
   * untouched reference, so giving it the candidate stage would destroy the
   * comparison it is there to provide.
   */
  reranker?: RerankScoreFn | undefined;
  /**
   * Candidate pool width handed to the reranker (default: the system's `topK`).
   * See `NaturalLanguageMemorySystemOptions.rerankCandidatePool`: a pool equal
   * to `topK` leaves the reranker unable to rescue anything the bi-encoder
   * ranked below the cut, so a meaningful reranking arm needs this set wider.
   */
  rerankCandidatePool?: number | undefined;
  /**
   * Leading hits the reranker may not move (default 0: the whole list is
   * reorderable).
   *
   * Exposed because the abstention decision is read from `hits[0].score`. A stage
   * that reorders freely therefore relocates the abstention boundary as a side
   * effect of reordering, and this project has already paid for that once: when RRF
   * re-ordered hits while the signal still came from `hits[0].score`, IE fell from
   * 95.0% to 87.5%. Pinning a head is the control for that confound — anything the
   * reranker changes below the pinned prefix cannot be an abstention-rate change.
   */
  rerankProtectedHead?: number | undefined;
  /**
   * Include the entity-identity sentence in the abstention prompt (default true).
   *
   * Exposed only to separate that sentence from the admission cap, which shipped
   * in the same commit and is otherwise perfectly confounded with it. Flip it and
   * run the benchmark to attribute the abstention recovery to one or the other;
   * see `buildConservativeQaPrompt`.
   */
  entityIdentityClause?: boolean;
  /**
   * The aggregation critique pass: re-examine a multi-session enumeration's own ledger for membership errors
   * and re-ask with the critique folded in (default false).
   *
   * Exposed because the flag existed, was consumed, and had **never run on the graded path** — it was reachable
   * only from unit tests, which is the same shape as the orphan exports and the inert `retrievalThreshold` this
   * repository has caught before. Its own documentation states the failure it targets: *"the measured MR error is
   * dominated by set membership rather than arithmetic: the model already emits a numbered ledger, already folds
   * duplicate mentions correctly at Step 2, and its stated count follows its own list. What it gets wrong is
   * which items enter the list."*
   *
   * Forwarded to the FEATURE only, on the same reasoning as every option above: a control side that also carries
   * the pass measures nothing. Costs one extra model call per enumeration question, which is why it stays off
   * until an ablation says otherwise.
   */
  enableAggregationCritique?: boolean;
  /**
   * How the critique looks for what the first pass missed (default `recall`).
   *
   * `recall` asks the model what is absent from its own list, which is an enumeration; `per-item` numbers every
   * context line and requires one verdict per line, then derives the summary from those verdicts. The distinction
   * matters because *Judging != Enumerating* (2608.01000) reports that enumeration silently stops while per-item
   * judgement confirms at about 90%.
   *
   * Only meaningful when {@link enableAggregationCritique} is on, and forwarded for the same reason: a control
   * side that carried a different critique mode would not be a control.
   */
  aggregationCritiqueMode?: 'recall' | 'per-item';
  /**
   * Called with the feature system once it is constructed.
   *
   * Exists so a caller can read what the system counted after the run — the critique counters in particular, which
   * are the only way to tell "the pass did nothing" from "the pass never ran". A test can use it without reaching
   * into the runner's internals.
   */
  onSystem?: (feature: unknown) => void;
  /**
   * Candidate-context discrimination in the feature system (roadmap measure B7).
   *
   * The feature renders retrieved candidates as sides of a discriminated
   * rendering instead of a flat list, so the reader is shown which candidate
   * contradicts which rather than being handed one undifferentiated block.
   *
   * Forwarded to the FEATURE only, on the same reasoning as `reranker`: the
   * baseline is the untouched reference, and an arm whose control side also has
   * the feature measures nothing. This is the reason the option exists here at
   * all -- before it did, the switch was declared and consumed inside
   * `natural-language-memory.ts` and set nowhere outside it, so no dispatch could
   * turn it on. See `runRerankAblation`'s test suite for the reachability proof.
   */
  candidateDiscrimination?: boolean;
  /**
   * Also build the candidate-cluster LABELS the instruction refers to, deriving
   * the competing sides from the retrieval result.
   *
   * The instruction and the labels are one intervention split across two
   * switches, and either alone is inert in a different way. The instruction
   * without labels tells the reader to choose between marked candidates that are
   * not marked; the labels without the instruction mark turns and never say what
   * a mark means. This option is the half that was missing -- `discriminateContext`
   * and `renderDiscriminatedContext` had no production caller at all before it, so
   * the feature could not fire however it was configured.
   *
   * Forwarded to the FEATURE only, for the same reason as `reranker` and
   * `candidateDiscrimination`: a control arm carrying the feature measures
   * nothing.
   *
   * The sides come from the retrieval result, never from the question's answer.
   * At inference time the truth is what is unknown, so deriving sides from it
   * would make the arm a measurement of a system no deployment can reproduce.
   */
  retrievalSides?: boolean;
  /**
   * The switches this run is configured with, as recorded in the report.
   *
   * When absent the runner derives it from the options it received, which is the
   * right default for a library caller. An entry-point caller supplies it
   * explicitly because it can see state the runner cannot: `bench/run.ts` knows
   * whether it *tried* to build a reranker and what `CORTEX_RERANK` said, and
   * that distinction -- requested-but-absent versus never-requested -- is exactly
   * what a reader needs to interpret a delta. A supplied config is therefore used
   * as given rather than merged, so the artifact records the caller's view
   * instead of a reconciliation of two views.
   */
  featureConfig?: FeatureConfig;
  /**
   * Grade the **gold-only** evidence on this arm, so the reading is the reader's ceiling.
   *
   * ## Why this arm needs it and the product arm was not enough
   *
   * `oracleEvidence` has existed on the `CortexMemory` arm since §1.38.5 and read `92.90%` there against a
   * shipped `80.80%` -- a retrieval loss of `12.1` points on **that** system. The number this campaign
   * quotes is `91.25%`, and it is produced by **this** runner, which is a different system: a different
   * retrieval stack, a different admission rule, a different prompt builder. An oracle reading cannot be
   * transferred between arms -- the ceiling belongs to the reader and the pool, and neither is shared --
   * so the one decomposition every serious rival publishes (`Caura`'s 92.2/94.6 split) has never existed
   * for the arm whose number is on the front page.
   *
   * That gap is also why §143.7 could not close its own question. Our `91.25%` sits `8.85` points above
   * `LongMemEval-S`'s published oracle ceiling of `82.4%`, and the three explanations it listed -- a more
   * lenient judge, a stronger reader, a different variant -- all require the same measurement to separate:
   * **what does this reader score when retrieval is removed from the equation entirely?** Until that number
   * exists, `91.25` is either a real result or an artifact, and the artifact contains nothing that says which.
   *
   * ## What it does
   *
   * The dataset is rewritten before either arm is constructed (`oracleEvidenceDataset`), so the transform is
   * upstream of every route, every cache and every count. The report carries the census and the dataset name
   * gains the `+oracle` suffix, and `assertOracleReached` refuses a finished run whose artifact does not say
   * it -- because a shipped score published under an oracle label is a number no later re-reading can repair.
   *
   * Both arms are transformed, which is deliberate: the baseline rides inside the same artifact and is the
   * anchor that separates "the condition changed the ceiling" from "the harness moved". Giving it the shipped
   * corpus would make the two arms differ in two variables.
   *
   * Defaults to off, so every earlier artifact keeps its meaning, and `undefined` is the only absent value --
   * a caller that passes `false` gets the same run as one that passes nothing.
   */
  oracleEvidence?: boolean;
  /** Number of independent ablation runs (default 3). */
  runs?: number;
  /**
   * LLM sampling temperature for both systems. Defaults to the system default
   * (0, deterministic). Set > 0 together with runs > 1 to measure sampling
   * variance; at 0 repeated runs are identical and the over-run t-test is NaN.
   */
  temperature?: number;
  /** Optional answer judge; defaults to an LLM judge over the same LLM. */
  judge?: AnswerJudge;
  /**
   * Restrict the retry ablation to these capabilities (default: none, i.e. the
   * whole dataset).
   *
   * The default is the whole dataset because that is the population the retry
   * serves — it is armed inside `respondWith`, which every QA path routes
   * through. The option exists so a scoped re-measurement (e.g. `['MR']` to
   * reproduce the historical number) is possible without reverting the default.
   */
  retryAblationCapabilities?: readonly Capability[] | undefined;
  /**
   * Restrict an ablation to these capabilities (default per-ablation; see
   * `runQueryExpansionDecompositionAblation`, which defaults to `['ABS','IE']`).
   * A mechanism that affects a handful of questions is invisible in a 500-question
   * average, so scoping is what makes its effect distinguishable from model noise.
   */
  capabilities?: readonly Capability[] | undefined;
  /**
   * Whether a cohort-coverage shortfall is a hard error (default true).
   *
   * Set false only to deliberately run an under-covered cohort — a smoke test,
   * or a re-measurement of questions that are present. When false the shortfall
   * is still reported, never hidden.
   */
  requireCohortCoverage?: boolean | undefined;
  /**
   * Corpus name written to the report header. Defaults to 'longmemeval' so every
   * archived artifact keeps its identity. A foreign corpus adapted into shared
   * rows must pass its own name, or the report claims LongMemEval next to a
   * foreign fingerprint (run 46225363204). The `+oracle` suffix is still applied
   * by `oracleEvidenceDataset` on top of whatever base name is given here.
   */
  datasetName?: string | undefined;
  /** Optional callback for per-question decision tracing (diagnostic). */
  onDecision?: (trace: DecisionTrace) => void;
};

export async function runEmbeddingBenchmark(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  const dataset = loadLongMemEval(instances);
  const threshold = options.abstainThreshold ?? 0.5;
  const baseline = new EmbeddingMemorySystem('naive-baseline', {
    embedding,
    fallback: 'unknown',
  });
  const feature = new EmbeddingMemorySystem('abstain-feature', {
    embedding,
    abstainThreshold: threshold,
  });
  const report = await runAblationReport(dataset, baseline, feature, {
    runs: options.runs ?? 3,
  });
  return { report, markdown: formatAblationReport(report) };
}

/**
 * Describe the feature switches a run was configured with, for the report.
 *
 * Every entry is written for both states, because a report that lists only the
 * enabled switches cannot distinguish "this one was off" from "this one did not
 * exist when the file was written". The two are different claims about the same
 * artifact, and only one of them makes the numbers interpretable.
 *
 * Not exported: the runner is its only caller, and the census gate treats an
 * export without a non-test caller as debt. Its behaviour is asserted through
 * `runNaturalLanguageBenchmark`, which is the entry point a caller actually
 * uses -- the record has to be observable on the produced report, so a test of
 * the helper in isolation would not pin the property that matters.
 *
 * The mapping is explicit rather than `Object.entries(options).filter(boolean)`:
 * a generic sweep would silently begin recording unrelated boolean options
 * (there are several, e.g. `abstentionAware`) and the artifact would grow fields
 * that no consumer asked for and no reader expects.
 */
/**
 * Read the critique counters off a system, when it keeps them.
 *
 * Structural rather than nominal: the runner receives an unknown system here, and a probe that assumed the class
 * would make the runner depend on the thing it measures. A system without the field contributes nothing, which is
 * the honest report for an arm that does not have the pass.
 */
function readCritiqueCounters(
  feature: unknown,
): { eligible: number; fired: number; noOp: number; skipped: number } | undefined {
  const stats = (feature as { critiqueStats?: unknown }).critiqueStats;
  if (stats === null || typeof stats !== 'object') return undefined;
  const record = stats as Record<string, unknown>;
  const keys = ['eligible', 'fired', 'noOp', 'skipped'] as const;
  if (!keys.every((key) => typeof record[key] === 'number')) return undefined;
  return {
    eligible: record['eligible'] as number,
    fired: record['fired'] as number,
    noOp: record['noOp'] as number,
    skipped: record['skipped'] as number,
  };
}

function describeFeatureConfig(options: BenchmarkRunnerOptions): FeatureConfig {
  return {
    candidateDiscrimination: options.candidateDiscrimination === true,
    retrievalSides: options.retrievalSides === true,
    entityIdentityClause: options.entityIdentityClause !== false,
    reranker: options.reranker !== undefined,
    // Recorded for both states, so an artifact says "this arm did not carry the pass" rather than leaving a
    // reader to infer it from a missing key. Two arms whose artifacts differ only in what they omit cannot be
    // attributed -- the defect §20 already records for the reranking switch.
    aggregationCritique: options.enableAggregationCritique === true,
    // The mode is recorded even when the switch is off, as the recall default, so two artifacts can never differ
    // only in a key one of them omits.
    aggregationCritiquePerItem:
      options.enableAggregationCritique === true && options.aggregationCritiqueMode === 'per-item',
  };
}

/** Natural-language QA benchmark: baseline never abstains; feature abstains. */
export async function runNaturalLanguageBenchmark(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  // The transform runs before anything is constructed, so no route, cache or count can see the shipped corpus and
  // then be compared against a report that says `+oracle`. Loaded once and transformed once: calling the loader a
  // second time for the off branch would make the two configurations read the file twice as often, which is a bill
  // and a fingerprint risk rather than a style point.
  const loaded = loadLongMemEval(instances, options.datasetName ?? 'longmemeval');
  const oracle = options.oracleEvidence === true ? oracleEvidenceDataset(loaded) : undefined;
  const dataset = oracle === undefined ? loaded : oracle.dataset;
  const threshold = options.abstainThreshold ?? 0.5;
  // Query expansion is deterministic at temperature 0, so the baseline and the
  // feature systems can share one cache instead of re-calling the LLM for the
  // same question + expansion builder.
  const expansionCache = new Map<string, string[]>();
  // The baseline and feature systems share one answer cache as well: abstention
  // does not change the QA prompt, so every question the feature system answers
  // reuses the baseline's byte-identical, temperature-0 LLM call instead of
  // re-billing it (≈447 of the 500 feature calls per run).
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms. Without it the KU capability still carried a
  // re-query term after the answer cache was shared.
  const structuredCache = new Map<string, unknown>();
  const baseline = new NaturalLanguageMemorySystem('nl-naive-baseline', {
    embedding,
    llm,
    enableAbstention: false,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  // Per-question traces, collected here rather than by the caller.
  //
  // The runner is the only place that holds both the trace stream and the
  // per-question correctness vector the ablation computes, so it is the only
  // place that can assemble a record aligned with the graded set. A caller
  // collecting traces separately could not align them: `featureCorrect` is
  // produced inside `runAblationReport` and never leaves it.
  //
  // The caller's own `onDecision` still fires; this is an additional collector,
  // not a replacement.
  const traces: DecisionTrace[] = [];
  // The same objects, typed as what `buildRecordsFromDataset` consumes.
  //
  // A separate name rather than a cast at the call site: `DecisionTrace` is a
  // WIDER type than `RecordableTrace` (it carries the abstention reason, the
  // expansion queries, the score), and the narrower view is the part the record
  // builder is allowed to depend on. Naming it here means a future field added to
  // the record's inputs has to be added to `RecordableTrace` deliberately,
  // instead of becoming visible to every record through the wider type.
  const recordableTraces: RecordableTrace[] = traces;
  const feature = new NaturalLanguageMemorySystem('nl-abstain-feature', {
    embedding,
    llm,
    abstainThreshold: threshold,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    onDecision: (trace) => {
      traces.push(trace);
      options.onDecision?.(trace);
    },
    ...(options.entityIdentityClause !== undefined
      ? { entityIdentityClause: options.entityIdentityClause }
      : {}),
    ...(options.reranker !== undefined ? { reranker: options.reranker } : {}),
    ...(options.rerankCandidatePool !== undefined
      ? { rerankCandidatePool: options.rerankCandidatePool }
      : {}),
    ...(options.rerankProtectedHead !== undefined
      ? { rerankProtectedHead: options.rerankProtectedHead }
      : {}),
    // Roadmap B7. Forwarded to the FEATURE only, on the same reasoning as the
    // two options above: a control side that also carries the feature measures
    // nothing.
    //
    // This spread is the fix for a defect that a full A/B dispatch could not see.
    // The toggle was being read by the CLI into a local whose only consumers sat
    // inside the `CORTEX_RERANK` branch, so a dispatch with
    // `candidate_discrimination=1` and `rerank=off` produced a feature arm that
    // was byte-identical to its control. The option was already declared on this
    // type and documented here; the constructor never received it. Absence means
    // off, matching `candidateDiscrimination` on the system options, which is
    // read with `=== true`.
    ...(options.candidateDiscrimination === true ? { candidateDiscrimination: true } : {}),
    ...(options.retrievalSides === true ? { retrievalSides: true } : {}),
    // The aggregation critique, present only when on. Absence means off, matching the system's `=== true` read.
    // Omitted rather than `false` for the same reason as the other toggles here: the system's own default is
    // absent, and an explicit `false` would be a configured value meaning "off anyway".
    ...(options.enableAggregationCritique === true ? { enableAggregationCritique: true } : {}),
    // The mode is only forwarded alongside the switch. A mode without the switch would be a configured value that
    // changes nothing, which is the shape of defect this repository keeps finding; refusing to forward it keeps the
    // artifact honest about what ran.
    ...(options.enableAggregationCritique === true && options.aggregationCritiqueMode !== undefined
      ? { aggregationCritiqueMode: options.aggregationCritiqueMode }
      : {}),
  });
  options.onSystem?.(feature);
  // Natural-language answers need semantic equivalence grading, not exact match.
  const judge = options.judge ?? createLlmJudge(llm);
  const featureConfig = options.featureConfig ?? describeFeatureConfig(options);
  // What the critique pass actually did, read off the system rather than assumed from the option that enabled it.
  const critiqueCounters = readCritiqueCounters(feature);
  const report = await runAblationReport(dataset, baseline, feature, {
    runs: options.runs ?? 3,
    scorer: judgeScorer(judge),
    // Recorded from the options this function actually received, not from a
    // literal written here. A hardcoded object would describe the intent of
    // whoever wrote this line rather than the configuration of the run, and the
    // two drift silently -- which is how the C5 A/B produced two artifacts that
    // differed by 2 questions with neither one stating which side of the switch
    // it was on. Built by a helper so the mapping from option to entry is
    // testable: a caller that stops forwarding an option must fail a test here,
    // not produce a report that still claims the option was on.
    featureConfig,
    ...(critiqueCounters === undefined ? {} : { critiqueCounters }),
  });
  // The per-question roster, assembled AFTER the ablation because the correctness
  // vector is the ablation's own output (`featureCorrect`) and the records must
  // carry the verdict the scorer actually returned rather than a second guess at
  // it. Building them before would need this function to score the answers a
  // second time, which is both a doubled judge bill and a second source of truth
  // for one boolean.
  //
  // Without this the persisted artifact carries counts and discordant ids but no
  // roster: the pre-registered B7 criterion cannot be executed against it -- the
  // reader fails with "no per-question array found" -- and the noise model
  // (`compareQuestionVectors`) has no vectors to compare.
  const questions = buildRecordsFromDataset(
    // Annotated with the parameter's own element type rather than left to
    // inference. The two types ARE the call's contract -- the dataset side and
    // the trace side -- and naming them here is what keeps them from being
    // restated structurally at every future call site, where a renamed field
    // would silently stop matching.
    dataset.questions.map((q): RecordableQuestion => ({
      id: q.id,
      question: q.question,
      capability: q.capability,
      expected: q.expected,
    })),
    recordableTraces,
    // Indexed directly rather than through `?? false`. `featureCorrect` is built
    // by `scoreEvaluation`, which pushes once per dataset question, so it is
    // length-aligned with `dataset.questions` by construction -- and
    // `buildRecordsFromDataset` throws on a length mismatch, which is where an
    // alignment failure would surface. A `?? false` fallback here would be
    // unreachable code that reads as a safety net: it would silently file an
    // unaligned question as INCORRECT, which is the one verdict a missing entry
    // must never be read as.
    report.ablation.featureCorrect,
    // Groundedness for the B7 cohort: a grounded failure is a question the reader
    // ANSWERED and got WRONG. An abstention is excluded because a question with
    // no answer has no competing candidate to discriminate between, and a
    // correct answer is excluded because it is not a failure. The truth is not
    // consulted here -- the criterion's clustering does that, from the record's
    // own `groundTruth` and `turns`.
    ({ trace }) => trace !== undefined && trace.answer !== null && trace.answer !== undefined,
    featureConfig,
  );
  // Derived from the traces, after the run, for the same reason `retryFires` is:
  // the option records the request and the traces record the outcome, and only
  // the second is a statement about the artifact. `retrievalSides: true` on a
  // dataset where no question offers two competing sides annotates nothing, and a
  // report claiming otherwise would be describing the configuration's intent
  // rather than the run.
  const candidateAnnotationVersion = annotationVersionOf(traces);
  // The census rides the artifact rather than the log, and the assertion runs on the artifact rather than on the
  // local: between the transform and the number there is a dataset hand-off, a restriction plan and an ablation,
  // and a run whose transform was applied to a dataset the arm did not grade would publish a shipped score under
  // an oracle label. `questionCount` is checked too, because a ceiling measured on a different population cannot
  // be quoted beside a shipped number.
  if (oracle !== undefined) assertOracleReached(report, oracle.census);
  return {
    report: {
      ...report,
      questions,
      candidateAnnotationVersion,
      ...(oracle === undefined ? {} : { oracleCensus: oracle.census }),
    },
    markdown: formatAblationReport({ ...report, questions, candidateAnnotationVersion }),
  };
}

/**
 * Multi-session aggregation ablation. The main natural-language ablation varies
 * abstention, so it cannot attribute an MR accuracy change to the aggregation
 * prompt (both systems share it). This isolates the prompt: both systems hold
 * abstention at the graded path's setting and differ ONLY in the aggregation
 * prompt — legacy inline-counting vs the CoT enumerate-then-count prompt — so
 * the paired McNemar test on MR questions measures the prompt's contribution
 * directly.
 *
 * Abstention is held ON rather than off on purpose. Holding it constant is what
 * makes the swap attributable; the VALUE it is held at is a separate decision,
 * and `false` is the wrong one. With it off a model that declines is coerced to
 * the literal string `'unknown'` and recorded as `abstained: false`
 * (`respondWith`), so `abstentionRate` is 0 by construction and the run cannot
 * distinguish "this arm answered" from "this arm gave up quietly". The graded
 * feature system abstains, so an arm that cannot is not the system being graded.
 */
export async function runMrAggregationAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  const dataset = loadLongMemEval(instances);
  const mrQuestions = dataset.questions.filter((q) => q.capability === 'MR');
  const mrDataset = { name: 'longmemeval-mr', questions: mrQuestions };

  const expansionCache = new Map<string, string[]>();
  // Both arms share one answer cache. The cache is keyed by the fully rendered
  // prompt, so arms whose prompts differ cannot collide — sharing is safe by
  // construction, not by convention. Where the prompts are byte-identical, the
  // second arm reuses the first arm's raw LLM output instead of re-querying.
  //
  // This is not only a cost saving. The hosted endpoint is not reproducible
  // across calls even at `temperature=0`, so re-querying a byte-identical prompt
  // injects a difference between two arms that have no configuration difference.
  // Measured in `34389565513`: arms sharing a cache disagreed on 0 of 470
  // questions, while two identically-configured arms with separate caches
  // disagreed on 2 of 127 (see `analysis/verdicts/p5-pairing-verdict.md`).
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms. Without it the KU capability still carried a
  // re-query term after the answer cache was shared.
  const structuredCache = new Map<string, unknown>();
  const legacy = new NaturalLanguageMemorySystem('mr-legacy-aggregation', {
    embedding,
    llm,
    enableAbstention: true,
    aggregationPrompt: buildLegacyAggregationQaPrompt,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const cot = new NaturalLanguageMemorySystem('mr-cot-aggregation', {
    embedding,
    llm,
    enableAbstention: true,
    aggregationPrompt: buildAggregationQaPrompt,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const report = await runAblationReport(mrDataset, legacy, cot, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  return { report, markdown: formatAblationReport(report) };
}

/**
 * Deterministic temporal-engine ablation. The main natural-language ablation
 * enables the deterministic engine in both systems, so it cannot attribute a TR
 * accuracy change to the engine (both systems share it). This isolates the
 * engine: both systems hold abstention at the graded path's setting (see
 * `runMrAggregationAblation` for why the constant is ON, not off) and differ
 * ONLY in `enableDeterministicTemporal` — LLM date-reading vs deterministic date
 * arithmetic — so the paired McNemar test on TR questions measures the engine's
 * contribution directly.
 */
export async function runTemporalEngineAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  const dataset = loadLongMemEval(instances);
  const trQuestions = dataset.questions.filter((q) => q.capability === 'TR');
  const trDataset = { name: 'longmemeval-tr', questions: trQuestions };

  const expansionCache = new Map<string, string[]>();
  // Shared across both arms: keyed by the fully rendered prompt, so arms with
  // different prompts cannot collide, and a byte-identical prompt is never
  // re-queried (the endpoint is not reproducible across calls at temperature 0).
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms. Without it the KU capability still carried a
  // re-query term after the answer cache was shared.
  const structuredCache = new Map<string, unknown>();
  const llmTemporal = new NaturalLanguageMemorySystem('tr-llm-temporal', {
    embedding,
    llm,
    enableAbstention: true,
    enableDeterministicTemporal: false,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const deterministicTemporal = new NaturalLanguageMemorySystem('tr-deterministic-temporal', {
    embedding,
    llm,
    enableAbstention: true,
    enableDeterministicTemporal: true,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const report = await runAblationReport(trDataset, llmTemporal, deterministicTemporal, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  return { report, markdown: formatAblationReport(report) };
}

/**
 * Deterministic-coverage ablation. Isolates the two temporal-engine refinements
 * from the retrieval stack: both systems hold abstention at the graded path's
 * setting and keep the deterministic engine path on, and they differ ONLY in
 * `temporalEngineOptions` — weekday/named-day window resolution plus
 * unit-scaled margins, and the `before/after <event>` second-event predicate.
 *
 * Holding abstention ON is a reporting fix, not a re-measurement, and the
 * distinction is worth stating exactly. With it off a declined answer is coerced
 * to the literal string `'unknown'`, which scores exactly like an abstention, so
 * the +0.00pp and the 0 discordant pairs from run 35162802298 still stand: a
 * recovery would have moved them. What the setting destroyed is everything the
 * ablation could SAY about the mechanism. P29 established that this population's
 * failure mode is abstention: the temporal kinds the engine will not serve
 * abstain at 19.4% against 2.2% for the kinds it does serve, and the two
 * questions that `extendedTimeRange` provably moves — the weekday anchors "last
 * Saturday" and "last Friday" — both abstained. Yet both arms reported an
 * abstention rate of 0.00%, a figure pinned there by construction. The run
 * therefore could not separate "the option changed nothing" from "the option
 * changed abstentions into different wrong answers", and it measured a system
 * that is not the one being graded: the graded feature system abstains.
 *
 * The two refinements are ablated together rather than separately because they
 * share a single causal claim: the deterministic engine can answer a question it
 * currently falls back on the LLM for. Splitting them would produce two
 * sub-noise arms measuring halves of one mechanism, which the P3a iteration
 * already showed is worse than one arm measuring the mechanism.
 */
export async function runDeterministicCoverageAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  const dataset = loadLongMemEval(instances);
  const trQuestions = dataset.questions.filter((q) => q.capability === 'TR' && q.questionDate);
  const trDataset = { name: 'longmemeval-tr-deterministic', questions: trQuestions };

  const expansionCache = new Map<string, string[]>();
  // Shared across both arms: keyed by the fully rendered prompt, so arms with
  // different prompts cannot collide, and a byte-identical prompt is never
  // re-queried (the endpoint is not reproducible across calls at temperature 0).
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms. Without it the KU capability still carried a
  // re-query term after the answer cache was shared.
  const structuredCache = new Map<string, unknown>();
  const baseEngine = new NaturalLanguageMemorySystem('tr-base-engine', {
    embedding,
    llm,
    enableAbstention: true,
    enableTimeWindowAnnotation: false,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const extendedEngine = new NaturalLanguageMemorySystem('tr-extended-engine', {
    embedding,
    llm,
    enableAbstention: true,
    enableTimeWindowAnnotation: false,
    temporalEngineOptions: EXTENDED_ENGINE_OPTIONS,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const report = await runAblationReport(trDataset, baseEngine, extendedEngine, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  return { report, markdown: formatAblationReport(report) };
}

/**
 * Time-window annotation ablation. Isolates the labeling feature from the
 * retrieval stack: both systems hold abstention at the graded path's setting,
 * both keep the deterministic engine on, and they differ ONLY in
 * `enableTimeWindowAnnotation`. The turn list is identical in both arms — the
 * feature relabels turns in place rather than adding or dropping any — so a
 * positive delta is attributable to the reader being able to tell an in-window
 * anchor from a near miss, not to a change in what the reader was shown.
 *
 * The annotation's entire job is a discrimination the model makes at the moment
 * it decides whether it has enough to answer, so abstention is the natural unit
 * of its effect and must be observable in both arms. With it off, both arms
 * reported an abstention rate of 0.00% by construction, which is
 * indistinguishable from "the feature was never wired in" — see
 * `analysis/verdicts/p29-retry-population-causes.md`. The accuracy null from
 * that run is unaffected either way: a declined answer was coerced to
 * `'unknown'`, which scores exactly like an abstention, so a recovery would
 * still have moved accuracy and the discordant count.
 *
 * This is deliberately a within-context experiment. The three preceding TR arms
 * (date-range, occurrence-date, entity-graph) all widened recall and all lost,
 * which established that TR's bottleneck is discrimination rather than recall
 * depth; an arm that widens context again would re-test a settled question.
 */
export async function runTimeWindowAnnotationAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  const dataset = loadLongMemEval(instances);
  const trQuestions = dataset.questions.filter((q) => q.capability === 'TR' && q.questionDate);
  const trDataset = { name: 'longmemeval-tr-annotated', questions: trQuestions };

  const expansionCache = new Map<string, string[]>();
  // Shared across both arms: keyed by the fully rendered prompt, so arms with
  // different prompts cannot collide, and a byte-identical prompt is never
  // re-queried (the endpoint is not reproducible across calls at temperature 0).
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms. Without it the KU capability still carried a
  // re-query term after the answer cache was shared.
  const structuredCache = new Map<string, unknown>();
  // Both arms run the EXTENDED engine. The annotation is inert without a
  // resolvable window — with the default engine a weekday-anchored question
  // yields no window at all, so an "annotation off vs on" pair would compare two
  // identical prompts and measure nothing. Holding the engine constant across
  // the arms is what makes the delta attributable to the label rather than to
  // the window resolution that feeds it (that resolution is measured separately
  // by `runDeterministicCoverageAblation`).
  const unannotated = new NaturalLanguageMemorySystem('tr-no-time-window', {
    embedding,
    llm,
    enableAbstention: true,
    enableTimeWindowAnnotation: false,
    temporalEngineOptions: EXTENDED_ENGINE_OPTIONS,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const annotated = new NaturalLanguageMemorySystem('tr-time-window', {
    embedding,
    llm,
    enableAbstention: true,
    enableTimeWindowAnnotation: true,
    temporalEngineOptions: EXTENDED_ENGINE_OPTIONS,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const report = await runAblationReport(trDataset, unannotated, annotated, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  return { report, markdown: formatAblationReport(report) };
}

/**
 * Bitemporal knowledge-update ablation. The main natural-language ablation
 * enables the bitemporal path in both systems, so it cannot attribute a KU
 * accuracy change to it (both systems share it). This isolates the path: both
 * systems hold abstention at the graded path's setting (see
 * `runMrAggregationAblation` for why the constant is ON, not off) and differ
 * ONLY in `enableBitemporalKnowledgeUpdate` — CoT time-qualifier mapping vs LLM
 * fact-extraction + exact date-order selection — so the paired McNemar test on
 * KU previous/current questions measures the bitemporal selection's contribution.
 */
export async function runBitemporalKnowledgeUpdateAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string }> {
  const dataset = loadLongMemEval(instances);
  const kuTemporalQuestions = dataset.questions.filter(
    (q) => q.capability === 'KU' && classifyKnowledgeUpdateQualifier(q.question) !== 'other',
  );
  const kuTemporalDataset = { name: 'longmemeval-ku-temporal', questions: kuTemporalQuestions };

  const expansionCache = new Map<string, string[]>();
  // Shared across both arms: keyed by the fully rendered prompt, so arms with
  // different prompts cannot collide, and a byte-identical prompt is never
  // re-queried (the endpoint is not reproducible across calls at temperature 0).
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms. Without it the KU capability still carried a
  // re-query term after the answer cache was shared.
  const structuredCache = new Map<string, unknown>();
  const cot = new NaturalLanguageMemorySystem('ku-cot-knowledge-update', {
    embedding,
    llm,
    enableAbstention: true,
    enableBitemporalKnowledgeUpdate: false,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const bitemporal = new NaturalLanguageMemorySystem('ku-bitemporal-knowledge-update', {
    embedding,
    llm,
    enableAbstention: true,
    enableBitemporalKnowledgeUpdate: true,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const report = await runAblationReport(kuTemporalDataset, cot, bitemporal, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  return { report, markdown: formatAblationReport(report) };
}

export type RetryAblationReport = {
  ablation: AblationReport;
  /**
   * Times the abstention retry actually re-queried a bare abstention, per arm.
   *
   * A paired McNemar Δaccuracy is a *risky* readout for this feature: the retry
   * is one-directional by construction (it fires only on a bare abstention and
   * is accepted only when the re-ask parses to a real answer), so the expected
   * loss count is exactly zero and the test's power is driven entirely by the
   * gain count. At R = 1 that gain expectation is ~0.5 events, far below what
   * any pair test can resolve — measured power is 0.4 % at 1 run, 28.5 % at 3,
   * and 97.7 % at 8 (`analysis/verdicts/p17-abstention-retry-yield.md` §5).
   *
   * The fire count is therefore the honest small-R diagnostic. `controlFires`
   * MUST be 0: the control arm disables the flag, so any non-zero count means
   * the flag is not reaching the code path and the whole comparison is void.
   * `treatmentFires` being 0 means the feature is inert on this dataset slice —
   * that is a finding about the data, not a failure, but it must be visible,
   * because "0.00 pp with 0 fires" and "0.00 pp with 40 fires" are entirely
   * different claims and the ablation table renders them identically.
   */
  retryFires: { controlFires: number; treatmentFires: number; questions: number };
};

/**
 * Isolate the bare-abstention retry. Every other MR ablation holds the
 * aggregation prompt or the retrieval stack constant and varies something else;
 * this is the only arm that measures the retry, and it is the only arm whose
 * two systems are configurationally IDENTICAL apart from one flag.
 *
 * Both arms enable abstention (the retry only exists on the abstaining path)
 * and both use the default aggregation prompt. They differ ONLY in
 * `enableAbstentionRetry` — control `false`, treatment `true` — so the paired
 * McNemar test attributes any delta to the retry itself and to nothing else.
 *
 * SCOPE: the whole dataset, not the multi-session slice.
 *
 * The retry is armed inside `respondWith`, which every QA path routes through,
 * so the population it can serve is every question — not the multi-session ones
 * this ablation used to filter to. That filter was not a cost saving, it was a
 * mis-scoped instrument, and it made the null result uninterpretable: on run
 * `35097952715` the retry fired 12 times, all on IE/TR/KU, and the MR-only
 * ablation saw 1 fire over 121 questions. 92% of the mechanism's real traffic
 * sat outside the experiment, so `Δ = 0.00 pp` was a measurement of a
 * population the retry barely touches rather than evidence about the retry.
 *
 * The arms SHARE all three caches, exactly as the other MR-adjacent ablations
 * do, and this is load-bearing rather than a cost optimisation. The hosted
 * endpoint is not reproducible across calls even at `temperature = 0`, so two
 * arms that re-query a byte-identical prompt acquire a difference they were not
 * built to measure: measured in run `34389565513`, arms sharing a cache
 * disagreed on 0 of 470 questions, while two identically-configured arms with
 * SEPARATE caches disagreed on 2 of 127 (see
 * `analysis/verdicts/p5-pairing-verdict.md`). With separate caches this
 * ablation would report a non-zero delta on a null treatment.
 *
 * Sharing is sound under EITHER retry design, but for a reason that changed
 * when the retry was put back to a byte-identical re-ask, so the argument is
 * restated rather than carried over:
 *
 *   - Under the rewritten-instruction design (f39e7f9) the retry had its own
 *     cache key, so it made a genuine second request. Sharing the cache still
 *     held the FIRST attempt constant across arms — which is the property this
 *     doc comment is about — and the treatment's extra request was the
 *     treatment. Sound.
 *   - Under the byte-identical design (current) the retry's key IS the first
 *     attempt's key, so the re-ask resolves from the shared cache. The
 *     treatment and the control then differ in nothing observable, the ablation
 *     reports a clean `Δ = 0.00 pp`, and that is the true answer: there is no
 *     version of "re-ask the same bytes" that changes the outcome at
 *     temperature 0. A cache-first retry does not silently do nothing; it does
 *     exactly what a byte-identical re-ask can do, which is nothing.
 *
 * What must NOT be reintroduced is a retry that reads a DIFFERENT key yet still
 * cannot differ — that is the shape the old comment warned about, and it is the
 * shape that made eight unit tests blind: they all omitted `answerCache`, so
 * none of them exercised the configuration production actually runs.
 */
export async function runAbstentionRetryAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{
  report: AblationReport;
  markdown: string;
  retryFires: RetryAblationReport['retryFires'];
}> {
  const dataset = loadLongMemEval(instances);
  const questions = options.retryAblationCapabilities
    ? dataset.questions.filter((q) => options.retryAblationCapabilities!.includes(q.capability))
    : dataset.questions;
  const scoped = { name: 'longmemeval-retry', questions };

  const expansionCache = new Map<string, string[]>();
  // Shared across both arms: keyed by the fully rendered prompt, so arms with
  // different prompts cannot collide, and a byte-identical prompt is never
  // re-queried. Without this the arms acquire spurious discordance from the
  // endpoint's non-reproducibility — see the doc comment above.
  const answerCache = new Map<string, string>();
  // Structured calls (temporal-event extraction, KU fact extraction) are a
  // separate LLM entry point from `complete`, so they need a separate cache to
  // be shared across the arms.
  const structuredCache = new Map<string, unknown>();

  // Every decision each arm makes, so the retry can be counted. The counters are
  // per-arm rather than global because the control's count must be provably 0.
  const controlTraces: DecisionTrace[] = [];
  const treatmentTraces: DecisionTrace[] = [];

  const control = new NaturalLanguageMemorySystem('mr-retry-off', {
    embedding,
    llm,
    enableAbstention: true,
    enableAbstentionRetry: false,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    onDecision: (trace) => controlTraces.push(trace),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const treatment = new NaturalLanguageMemorySystem('mr-retry-on', {
    embedding,
    llm,
    enableAbstention: true,
    enableAbstentionRetry: true,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    onDecision: (trace) => treatmentTraces.push(trace),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const result = await runAblationReport(scoped, control, treatment, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  const retryFires = {
    controlFires: countRetryFires(controlTraces),
    treatmentFires: countRetryFires(treatmentTraces),
    questions: questions.length,
  };
  // Attached to the report BEFORE formatting, so the fire table is produced by the
  // renderer rather than concatenated at the return site. The previous shape
  // removed the section from a re-rendered report entirely -- the persisted JSON
  // carried the counts only because `bench/run.ts` spread them back in, so any
  // other consumer of this function's `report` produced a document missing the one
  // table that makes the arm's null result interpretable.
  const report: AblationReport = { ...result, retryFires };
  return { report, markdown: formatAblationReport(report), retryFires };
}

/**
 * Distinct QUESTIONS on which the retry actually re-queried.
 *
 * Deduplicated by question, because the same question is evaluated once per
 * ablation run: a raw trace count would grow with `runs` and report that the
 * retry fires eight times more often under `runs: 8` than under `runs: 1`. The
 * fire count is a property of the configuration and the dataset, so it must not
 * be a function of how many times the experiment was repeated. The rate is
 * reported against `questions`, and both sides have to be in the same unit.
 */
function countRetryFires(traces: readonly DecisionTrace[]): number {
  const fired = new Set<string>();
  for (const trace of traces) {
    if (trace.retryFired === true) {
      fired.add(trace.question);
    }
  }
  return fired.size;
}

/**
 * The candidate-annotation schema version this run rendered with, or `0` if it did
 * not render any.
 *
 * Derived from the traces rather than from the option, because the option says
 * what was ASKED FOR and the traces say what HAPPENED. `retrievalSides: true` is
 * perfectly compatible with a run that annotated nothing -- a question whose
 * retrieval offers fewer than two competing sides has no labels to write, and the
 * producer declines per question. Reporting the option would therefore claim the
 * annotation was applied to contexts it silently skipped, which is the same
 * reading error the retry-fire counters exist to prevent.
 *
 * `0` rather than omitting the field when nothing was annotated, so a reader can
 * tell "this arm ran without the annotation" from "this artifact predates the
 * field". That distinction is why the report type carries the field at all.
 *
 * @param traces every decision trace the feature arm emitted.
 */
function annotationVersionOf(traces: readonly DecisionTrace[]): number {
  return traces.some((trace) => trace.candidateAnnotationApplied === true)
    ? CANDIDATE_ANNOTATION_VERSION
    : 0;
}

/**
 * Render the retry fire count as its own section.
 *
 * Kept as a public entry point for callers that hold the counters but not a whole
 * report, but it now delegates to the single implementation in `report.ts` rather
 * than carrying its own copy of the table. Two copies is precisely how the section
 * came to be absent from a re-rendered report: the Markdown received it from here,
 * the JSON from a spread in `bench/run.ts`, and `formatAblationReport` knew about
 * neither.
 *
 * A bare `Δ = 0.00 pp` is unreadable on its own: it is the predicted output of a
 * working feature on a dataset it cannot help, and also the predicted output of a
 * feature that was never wired in. The counters are the only thing that separates
 * the two readings.
 */
export function formatRetryFireSection(fires: RetryAblationReport['retryFires']): string {
  return retryFireLines(fires).join('\n');
}

/**
 * The conjunctive ABS cohort that R4's pre-registered predictions name.
 *
 * `p27-r4-prereg.md` §3 fixes P2 against the target and P3 against all six
 * controls, so both predictions are statements about SPECIFIC questions. That
 * makes cohort completeness a precondition of the experiment, not a property of
 * it: a prediction scored on a cohort that lost five of its six members is not a
 * weaker test, it is a different test that happens to share a name.
 *
 * Every id here is listed with its role so a coverage shortfall names what is at
 * stake rather than just a count.
 */
export const CONJUNCTION_ABS_TARGET = '6456829e_abs' as const;

export const CONJUNCTION_ABS_CONTROLS: readonly string[] = [
  'edced276_abs',
  'e5ba910e_abs',
  'gpt4_70e84552_abs',
  'gpt4_c27434e8_abs',
  'gpt4_fe651585_abs',
  '80ec1f4f_abs',
];

/** The full cohort R4's P2 and P3 are defined over: target plus controls. */
export const CONJUNCTION_ABS_COHORT: readonly string[] = [
  CONJUNCTION_ABS_TARGET,
  ...CONJUNCTION_ABS_CONTROLS,
];

/**
 * Query-expansion conjunction-decomposition ablation (R4). Isolates the
 * expansion instruction from the retrieval stack: both systems hold abstention
 * and the deterministic engine at the graded path's setting and differ ONLY in
 * `queryExpansionPrompt` — fused phrasing vs one phrase per operand.
 *
 * Scoped to the capabilities that exercise conjunction, and to ABS in
 * particular, because that is where the mechanism was observed: `6456829e_abs`
 * asks whether the user used chili or tomatoes, the retrieved context contains
 * the tomatoes and not the chili, and the model answers the answerable half
 * instead of abstaining. A run over all 500 questions would dilute a mechanism
 * that affects a handful of questions by 30x and make a real effect
 * indistinguishable from model noise.
 *
 * `capabilities` therefore defaults to `['ABS', 'IE']`: ABS is the target
 * population and IE is the largest set of single-operand questions, which is
 * where decomposition must do no harm. Both arms share one expansion cache per
 * question, and the two builders produce different prompts for a conjoined
 * question by construction, so the cache cannot mask the treatment.
 *
 * ## Cohort coverage is asserted, not assumed
 *
 * The scoped instances come from the caller's sample, and the round-robin
 * sampler is proportional rather than guarantee-preserving. Measured on
 * LongMemEval-S, the seven-question conjunctive cohort arrives at these sizes:
 *
 * | `LIMIT` | conjunctive ABS present | P2 target present | P3 controls present |
 * |---|---|---|---|
 * | 60 | 1 | no | 1/6 |
 * | 100 | 3 | yes | 3/6 |
 * | 200 | 7 | yes | 6/6 |
 *
 * So at `LIMIT=60` P2 has no target to score and P3 reduces to a single
 * control — a 0-of-1 bound whose one-sided 95% upper bound on the per-question
 * collateral-damage rate is 95%, i.e. it cannot fail for any reason the
 * experiment could detect. That is a vacuous pass that reads as a pass, which is
 * the exact failure mode this guard exists to make impossible.
 *
 * The guard therefore throws when the cohort is incomplete, unless the caller
 * sets `requireCohortCoverage: false`, and the coverage is reported in both
 * cases so an under-covered run is visible in its own artifact.
 */
export async function runQueryExpansionDecompositionAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{ report: AblationReport; markdown: string; coverage: CohortCoverage }> {
  const dataset = loadLongMemEval(instances);
  const scoped = options.capabilities ?? ['ABS', 'IE'];
  const questions = dataset.questions.filter((q) => scoped.includes(q.capability));
  const scopedDataset = { name: 'longmemeval-conjunction', questions };

  // Measure coverage against the instances the caller supplied, but only count a
  // cohort member the ablation will actually RUN: an ABS question outside the
  // scoped capability set is present in the sample and absent from the
  // experiment, and conflating the two would let a mis-scoped arm pass its own
  // guard.
  const inScope = instances.filter((inst) =>
    scoped.includes(toCapability(inst.question_id, inst.question_type)),
  );
  const coverage = cohortCoverage(inScope, CONJUNCTION_ABS_COHORT);
  if (options.requireCohortCoverage !== false && coverage.missing.length > 0) {
    throw new Error(
      `conjunction ablation cohort is incomplete: ${coverage.present.length}/${CONJUNCTION_ABS_COHORT.length} present, ` +
        `missing ${coverage.missing.join(', ')}. P2/P3 are pre-registered against these exact questions, so scoring the ` +
        `present subset would report a different experiment under the same name. Raise LIMIT until the cohort is ` +
        `covered (200 covers all 7 on LongMemEval-S), or pass requireCohortCoverage: false to run deliberately ` +
        `under-covered with the shortfall recorded.`,
    );
  }

  const expansionCache = new Map<string, string[]>();
  // Shared across both arms. Keyed by the builder NAME plus the question, so the
  // two expansion variants can never collide, and a question whose expansion is
  // identical in both arms (any question the instruction does not fire on) is
  // never re-sent to the provider.
  const answerCache = new Map<string, string>();
  const structuredCache = new Map<string, unknown>();

  const fused = new NaturalLanguageMemorySystem('conjunction-fused', {
    embedding,
    llm,
    enableAbstention: true,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });
  const decomposed = new NaturalLanguageMemorySystem('conjunction-decomposed', {
    embedding,
    llm,
    enableAbstention: true,
    queryExpansionPrompt: (question: string) =>
      buildQueryExpansionPromptWith(question, { decomposeConjunctions: true }),
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const result = await runAblationReport(scopedDataset, fused, decomposed, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  // Attach the coverage to the report BEFORE formatting, so the Markdown cannot
  // describe a 1-of-7 cohort as an ordinary ablation. Returning it alongside the
  // report instead let the caller persist it to JSON while the rendered Markdown
  // carried no caveat at all — the numbers were shipped looking complete.
  const report: AblationReport = { ...result, cohortCoverage: coverage };
  return { report, markdown: formatAblationReport(report), coverage };
}

/**
 * Reranking ablation (roadmap measure B1).
 *
 * The main natural-language ablation varies abstention, so it cannot attribute an
 * accuracy change to the reranking stage — both of its systems would carry the
 * same `reranker` option. Passing the reranker into the existing arms is not the
 * fix either: each of those arms isolates exactly one feature, so giving all of
 * them a reranker would make every one bivariate and destroy the attribution
 * their headers were written to protect.
 *
 * So this arm does what the others do — hold everything constant, vary one thing —
 * and what varies is the reranker. Both systems are built inside this call from
 * one instance list, and they share the answer cache. The sharing is load-bearing
 * rather than an optimisation: the hosted endpoint is not reproducible across
 * calls even at `temperature=0`, so a re-queried byte-identical prompt contributes
 * a difference between two arms that have no configuration difference. Measured in
 * run `34389565513`, cache-sharing arms disagreed on 0 of 470 questions while
 * separately-cached identical arms disagreed on 2 of 127.
 *
 * The baseline never reranks. The baseline is the untouched reference; handing it
 * the candidate stage would delete the comparison it exists to provide.
 *
 * Returned alongside the report is `abstentionShift` — the feature arm's
 * abstention rate minus the baseline's. It is a separate return value rather than
 * something a reader is expected to derive from the two metric objects because it
 * decides whether the accuracy delta means anything. Reranking changes the
 * ordering, and the abstention decision is taken from `hits[0].score`, so a
 * reordered first hit moves the abstention boundary. This project has already paid
 * for that coupling: when RRF re-ordered hits while the abstention signal still
 * came from `hits[0].score`, IE fell from 95.0% to 87.5%. An accuracy gain
 * measured with a shifted abstention rate is confounded — the system did not get
 * better at answering, it changed when it declined.
 */
export async function runRerankAblation(
  instances: readonly LongMemEvalInstance[],
  embedding: EmbeddingModel,
  llm: LLM,
  options: BenchmarkRunnerOptions = {},
): Promise<{
  report: AblationReport;
  markdown: string;
  abstentionShift: number;
  fallbacks: RerankFallbackReport | null;
}> {
  const dataset = loadLongMemEval(instances);
  const expansionCache = new Map<string, string[]>();
  const answerCache = new Map<string, string>();
  const structuredCache = new Map<string, unknown>();

  // `enableAbstention: true` on both sides for the reason the MR arm documents:
  // with abstention off a declining model is coerced to the literal string
  // 'unknown' and recorded as `abstained: false`, so `abstentionRate` is 0 by
  // construction and the run cannot tell "answered" from "gave up quietly". The
  // abstention shift is one of this arm's two outputs, so it has to be measurable.
  const baseline = new NaturalLanguageMemorySystem('rerank-baseline', {
    embedding,
    llm,
    enableAbstention: true,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.entityIdentityClause !== undefined
      ? { entityIdentityClause: options.entityIdentityClause }
      : {}),
  });
  const feature = new NaturalLanguageMemorySystem('rerank-feature', {
    embedding,
    llm,
    enableAbstention: true,
    queryExpansionCache: expansionCache,
    answerCache,
    structuredCache,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.entityIdentityClause !== undefined
      ? { entityIdentityClause: options.entityIdentityClause }
      : {}),
    ...(options.reranker !== undefined ? { reranker: options.reranker } : {}),
    ...(options.rerankCandidatePool !== undefined
      ? { rerankCandidatePool: options.rerankCandidatePool }
      : {}),
    ...(options.rerankProtectedHead !== undefined
      ? { rerankProtectedHead: options.rerankProtectedHead }
      : {}),
    // Feature side only. The baseline does not receive this, for the reason its
    // own construction documents about the reranker: the baseline is the
    // untouched reference, and a control arm carrying the feature produces a
    // delta of zero by construction.
    ...(options.candidateDiscrimination === true ? { candidateDiscrimination: true } : {}),
    ...(options.retrievalSides === true ? { retrievalSides: true } : {}),
  });

  const judge = options.judge ?? createLlmJudge(llm);
  const result = await runAblationReport(dataset, baseline, feature, {
    runs: options.runs ?? 1,
    scorer: judgeScorer(judge),
  });
  return {
    report: result,
    markdown: formatAblationReport(result),
    // Read from the report's nested metric objects. `runAblationReport` evaluates
    // both systems once and reuses those metrics, so these are the same numbers the
    // Markdown and the persisted JSON carry — deriving the shift from a separate
    // evaluation would let the returned value disagree with the report beside it.
    abstentionShift: result.feature.metrics.abstentionRate - result.baseline.metrics.abstentionRate,
    // Read *after* the run, not before: the retrieval pipeline invokes the reranker
    // once per question, so the counters only become meaningful once both systems
    // have finished. Reading them at construction time would report zero fallbacks
    // for any run, including one in which every single call failed.
    fallbacks: readRerankFallbacks(options.reranker),
  };
}
