/**
 * The `cortex-memory` A/B entry point.
 *
 * ## Why this file exists in this package rather than in `cortex-eval`
 *
 * This is the only place in the repository that can construct **both** sides of the
 * comparison, and that is a fact about the dependency graph rather than a choice:
 *
 *   cortex-core                     <- cortex-memory
 *   cortex-core, cortex-ai         <- cortex-eval
 *   cortex-memory --(devDep)--> cortex-eval
 *
 * `cortex-eval` cannot see `CortexMemory`, so it cannot build the feature side.
 * `cortex-memory` dev-depends on `cortex-eval`, so it can build the baseline side and
 * call the harness. The edge that made `cortex-memory` conformant in step 2 is the
 * same edge that makes this file possible, which is why the arrow points this way.
 *
 * ## What is NOT here
 *
 * Every decision. The environment parsing is `cortextMemoryArmOptions` and the
 * assembly is `runCortexMemoryArm`, both in `cortex-eval/src/` and both inside the
 * coverage boundary. `bench-arm-options.ts` documents why: this directory is excluded
 * from coverage as an entry point, so "deleting it, defaulting it on, or reading the
 * wrong environment variable each left every test green -- because no test could
 * import the file the line lived in."
 *
 * What remains is construction and delegation, and neither has a branch worth
 * testing: build the reader from the environment, build the reference system, build
 * the cognitive system from the parsed options, hand both to the arm, write what it
 * returns. A change to any *decision* belongs in `cortex-eval`, not here.
 *
 * ## Why `NaturalLanguageMemorySystem` is constructed here
 *
 * The baseline is `cortex-eval`'s reference pipeline -- the system the 83.55% figure
 * was measured on -- and it is built with the same reader and the same caches as the
 * feature. The caches are shared deliberately: they pin the two sides to identical
 * evidence for identical prompts, so a difference between them is a difference in
 * admission and not a difference in what the model was asked.
 */
import {
  assertExpansionReachesRanking,
  assertReaderSearchReachesRanking,
  assertRerankReachesRanking,
  expansionQueryPlan,
  // §13.197.4's pair rather than the single reader: a route-scoped `thinking` value names the routes
  // that carry a second reader, and `createLlmFromEnv` refuses such a value instead of building the
  // base reader and letting the artifact claim a treatment the run never administered.
  createJudgeFromEnv,
  createReadersFromEnv,
  describeJudgeTransport,
  // §13.312: the judge's identity, read by the same function the client above was built from.
  resolveJudgeIdentity,
  // §13.306. The reader's bound is printed before the first question for the reason the judge's is:
  // `42381840503` lost a 500-question pass to a 300 s deadline that appeared in no line of its log,
  // and the loss it produced named the bound only after it had already ended the arm.
  describeReaderTransport,
  describeTransportLosses,
  // §13.306's ceiling, printed on the gate line: a bound the pass enforces and a reader cannot see
  // is the same defect as the deadline that only appeared in the error object of the question that
  // reached it.
  deadlineLossCeiling,
  lostToTransport,
  createMemoryArmReranker,
  resolveReaderIdentity,
  resolveRerankBounds,
  resolveRerankIdentity,
  createEmbeddingWithProvenanceFromEnv,
  adaptivePacerReading,
  describePacing,
  resolveEmbeddingProvenance,
  describeFailure,
  // The latch's counters, read on the failure path. `bench-failure.ts` prints them; the reading is
  // published by the factory rather than closed over here because this handler runs when `main`
  // threw, outside the scope where the embedding was built.
  embeddingQuotaReading,
  llmQuotaLatchReading,
  // §14.22's width. Read here rather than inside the arm: it is a property of the invocation, not
  // of the registered configuration, and the registration check compares the latter field for field.
  readWorkers,
  // §13.227's two transport variables. Read here for the gate line only: the factory reads the same
  // environment with the same function, so the log and the client cannot disagree, and a run whose
  // pace is not on the line is a run whose wall clock and 429 rate cannot be interpreted later.
  readReaderPacing,
  retrieveTopKByQueriesHybrid,
  // §13.153's two readers. Both are the arm's to supply because both are facts about a corpus: the
  // turn stamp is this corpus's rendering, and the range inference is the reference's own arithmetic
  // (`temporal-engine.ts`), not the product's.
  readTurnStamp,
  resolveTimeRange,
  EXTENDED_ENGINE_OPTIONS,
  type Retrieval,
} from '@agentix-e/cortex-eval';
import { retryStats, type RetryExhaustion } from '@agentix-e/cortex-ai';
// The proposer the shipped extraction gates are: `TriageProposer` is what the composition root constructed for
// `extraction: { llm }` until `PREREGISTRATION-EXTRACTION.md` §4 withdrew it, so this entry point builds the same
// object rather than a second implementation of the four gates. The withdrawal is why this is now the only
// construction of it outside a test: the mechanism's reader is a dispatch, not a deployment.
import { COVERAGE_TEMPLATE, TRIAGE_TEMPLATE, TriageProposer } from '@agentix-e/cortex-core';
import {
  NaturalLanguageMemorySystem,
  buildRetrievalRelevanceIndex,
  buildSessionRelevanceIndex,
  type SessionRelevanceCase,
  createLlmJudge,
  judgeScorer,
  loadLongMemEval,
  cortexMemoryArmEmbeddingCachePath,
  cortextMemoryArmOptions,
  describeEmbeddingCachePersist,
  describeOracleCensus,
  assertOracleReached,
  buildsProductIndex,
  oracleEvidenceDataset,
  type OracleEvidenceCensus,
  type OracleEvidenceDataset,
  expandMultiSessionQueries,
  fingerprintBytes,
  readRevision,
  persistEmbeddingCache,
  restoreArmEmbeddingCache,
  roleOfTurn,
  preflightEmbedding,
  preflightRerank,
  type RerankPreflight,
  type RerankPreflightBounds,
  createAblationPool,
  runCortexMemoryArm,
  sampleInstances,
  selectDatasetInstances,
  datasetName,
  readWholeNumberLimit,
  toMemoryArmConfig,
  toRerankRecord,
  // §13.274's restore counterfactual. The four calls are the whole of the intervention on this
  // side: parse the plan, narrow the dataset, decorate the feature-side readers, and let the ledger
  // fall out of the decorator. Every decision behind them is in `cortex-eval/src/restore-plan.ts`,
  // where a test can reach it.
  readRestorePlanFromEnv,
  restoringReader,
  restoreBlock,
  restrictDatasetToPlan,
  // §13.345's population selector. Two calls and no decisions: the reader parses the variable, the
  // restriction narrows the sampled dataset. It sits beside the restore restriction above because
  // both answer "which questions", and both are applied before the relevance index is built.
  readCapabilityFilter,
  restrictDatasetToCapability,
  // §E6's population. The reader parses `CORTEX_WINDOWS`, the transform multiplies the corpus
  // population by it, and the marker is printed on the run's own line so the ids an artifact carries
  // are explained by the log of the run that wrote them.
  readWindowCount,
  withWindows,
  WINDOW_MARKER,
  // §E6's split. A population too large for one job's wall clock is cut by **corpus**, not by
  // question: one job per shard, each multiplying its own slice into windows, so the two windows of
  // a corpus are always answered by one instance (`Question.corpus`, `claimRun`).
  readShardPartition,
  shardDataset,
  // §E6's pair. `carry` puts one system on both sides with one flag between them; `reference` is the
  // registered pair and what an unset variable means. `pairingViolation` is the same module's answer to
  // "can this treatment be this pairing", moved there so each rung is a value a test can assert rather
  // than a throw inside a function that cannot be called without a dataset.
  pairingViolation,
  readArmPairing,
  type PairingTreatment,
  // §13.378's instrument. `createReadersFromEnv` and `createJudgeFromEnv` answer from constants when
  // the variable is set, so these four calls are the whole of this entry point's part: refuse the
  // configuration the reading cannot be taken under, say on the run's own line what answered, check
  // that one retrieval happened per question, and write the file that keeps a later reader from
  // quoting a constant's accuracy as a result.
  OFFLINE_INSTRUMENT_REPLY,
  OFFLINE_INSTRUMENT_VARIABLE,
  OFFLINE_INSTRUMENT_VERDICT,
  assertOfflineInstrumentConfiguration,
  assertOfflineInstrumentReached,
  offlineInstrumentRequested,
  type MemorySystem,
  type BenchmarkProgress,
  type EmbeddingPreflight,
  type ExpansionTarget,
  type RelevanceCase,
  type RelevanceIndex,
  type RelevanceIndexOptions,
  type QuestionExpansion,
  type RestoreCall,
} from '@agentix-e/cortex-eval';
import {
  CortexMemory,
  confidenceFromLength,
  // PREREGISTRATION-EXTRACTION.md §2. The pipeline the run administers, built from the arm's own parser rather
  // than from a copy of the gates: `prepareExtraction` is the seam `assembleMemory` uses for `{ propose }`, so a
  // dispatch and a customer take the same path into `atom.ts`'s four gates.
  prepareExtraction,
  // The type the arm's census reader returns, named so the reader cannot drift from the record it feeds.
  type ExtractionPipeline,
  type EvidenceAsk,
  type PromptContract,
  type RelevanceUnits,
  // Named for `RelevanceUnits`'s reason: `RESOLUTION_FORWARDING` is keyed by this union, so a form added to
  // it has to be a compile error here rather than a value that reaches a prompt as a string.
  type ResolutionMode,
  type ReplyRepair,
  type ReviewPass,
  type TurnCapRoute,
  // Named at this boundary rather than inferred from the literal below: the two readers are the product's
  // injection point, so the shape belongs to the product's public surface and this file only supplies an
  // instance of it. Inferred, the type would have no caller outside its own module and
  // `tools/export-census.mjs` would report it as an export nothing names.
  type WindowOrdering,
  // §14.126's plan, named here for the reason `WindowOrdering` is: the three numbers are supplied by
  // `cortex-eval` through an environment variable, so the shape belongs to this package's surface and
  // the arm only carries a structural copy of it.
  type WidthPlanOptions,
  // `self-index`'s options record, named here for the reason `WidthPlanOptions` is: the product owns the
  // shape (its index is the product's own), and the arm supplies an instance of it rather than a copy.
  type SearchIndexOptions,
  // §18's rendering, named here for the reason `PromptContract` is: the arm carries it as `string`
  // because `cortex-eval` cannot import this package, and the cast at the constructor states that the
  // value has already been validated against the product's own list rather than re-checking it.
  type SupersededRendering,
  // The second look's registered configuration, named here rather than spelled as a literal: the bounds are
  // the product's (16 digest lines of 120 characters, a 16-turn second ranking, 32 output tokens), and a copy
  // in this file would be a second registration the manager of one would not update.
  DEFAULT_READER_SEARCH,
  // PREREGISTRATION-Z4-LAZY-L2.md §3. The L2 scene navigation, composed once per run so its memo is shared
  // across questions and workers and its census has one writer rather than one per instance.
  createL2SceneNavigation,
  type SceneNavigation,
} from '../src/index.js';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  REDUCED_TURNS_MARKER,
  describeProviderRefusals,
  describeScorerChannels,
  providerRefusals,
  scorerChannelStats,
  serializeReportOrReduce,
  embeddingSourceStats,
  withProcessEmbeddingCache,
} from '@agentix-e/cortex-eval';

/**
 * The evidence bound used when the dispatch did not name one.
 *
 * `§13.12` registers `CORTEX_MEMORY_EVIDENCE_TURNS` as the dispatch input, and a
 * configured run takes its value from the parsed arm options. This constant is the
 * FALLBACK, and it exists because the arm's own default is `unbounded` while the
 * writer needs a finite number to reduce toward.
 *
 * The asymmetry is deliberate rather than an oversight: an unconfigured run should
 * carry everything, and an unconfigured run must still produce an artifact. So the
 * arm is handed no bound (carry everything) and the writer is handed this one (so
 * that a report which cannot be written is reduced rather than lost). When the
 * fallback engages, the artifact's `evidenceReduction` field records it -- a
 * reduced report is never silently reduced.
 *
 * The number is two hundred and fifty-six rather than a round one, and §13.15 is
 * why. The roster it bounds holds the evidence the prompt **carried**, which the
 * prompt budget already bounds at roughly one hundred and sixty-seven turns on this
 * arm, so this is a writability guard and not a measurement. It stays finite
 * because a run that sets a large `maxPromptChars` would otherwise have no outer
 * bound at all -- which is the failure `§13.11.10` records, reached from the
 * configuration side.
 */
const EVIDENCE_TURNS_PER_RECORD = 256;

/**
 * The last progress event seen, read by the failure handler.
 *
 * Module-level because the handler runs outside `main()`'s scope and after it has
 * unwound. `null` means no question was ever started, which is itself a fact worth
 * recording -- it distinguishes "died before the first call" from "died at
 * question N" and both from a crash on startup.
 *
 * This exists because of run `37281155088`: the arm spent ~52 minutes in the LLM,
 * died on an HTTP 402 when the account's balance ran out, and its
 * `benchmark-error.log` carried a stack trace that named no question and no side.
 * The embedding cache was already being persisted from the `catch` below, on the
 * argument that "a run that dies at question 300 of 500 has still paid for its
 * embeddings". The question of WHERE it died had no such record.
 */
let lastProgress: BenchmarkProgress | null = null;

/**
 * How often to print, in questions, per side and per run. `0` prints only the
 * first and last of each.
 *
 * A 500-question dataset evaluated four times is 4000 events; one line each would
 * bury the run's own report. The first and last always print because they are what
 * a truncated log is read for -- the last one is the line a reader greps for.
 */
const PROGRESS_EVERY = Number(process.env['PROGRESS_EVERY'] ?? 25);

/**
 * The progress sink, printing to stdout so a live run is watchable.
 *
 * The printing policy lives here rather than in `cortex-eval` for the reason this
 * file's header gives: `cortex-eval/src` emits nothing to a stream, and output
 * policy is not a measurement decision.
 */
/**
 * The per-pass wall-clock ceiling, from the environment, or `undefined` for none.
 *
 * ## Why an environment variable and not a constant
 *
 * A ceiling exists because a pass can hang, and how long "too long" is belongs to the
 * dispatch: the same code runs a 500-question arm and a 60-question probe, and a constant
 * would have to be wrong for one of them. It also has to be **visible in the workflow**, so
 * a reader of a run can see the ceiling it ran under without reading this file -- which is
 * the same argument `evidenceTurnsPerRecord` is an input for.
 *
 * ## Why absent means "no ceiling" rather than a default
 *
 * Every archived artifact was produced without one, so a default would silently change what
 * those runs measured -- the compatibility rule `maxPromptChars`, the prompt contract and
 * the relevance unit are all under.
 *
 * `0` and negatives are rejected rather than treated as "no ceiling": a ceiling of zero
 * would abandon every pass before its first question, which is a run that produces a
 * failure record and no measurement while reading as a healthy configuration.
 */
function readBudgetMs(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env['CORTEX_MEMORY_BUDGET_MINUTES'];
  if (raw === undefined || raw.trim() === '') return undefined;
  const minutes = Number(raw.trim());
  if (!Number.isFinite(minutes) || minutes <= 0) {
    throw new Error(
      `CORTEX_MEMORY_BUDGET_MINUTES must be a positive number of minutes or unset, got ` +
        `${JSON.stringify(raw)}. It is the ceiling for the whole run -- every pass shares one ` +
        'deadline, so 0 abandons the run before its first question, which fails the measurement ' +
        'while looking like a healthy configuration.',
    );
  }
  return minutes * 60_000;
}

/**
 * The unit each arm-level name forwards to the product, or `undefined` for the shipped default.
 *
 * ## Why this is a table keyed by the product's union instead of a comparison
 *
 * Because the comparison was wrong, it ran, and nothing could see it. This forwarding used to read
 *
 *     armOptions.relevanceUnits === 'session' ? { relevanceUnits: 'session' } : {}
 *
 * which accepted `session-fill` at the arm's parser, projected `relevanceUnits=session-fill` into the
 * artifact's configuration line, and then ran the **turn** unit. Run `38828538851` was registered as
 * §13.32 and read as §13.34's "`session-fill` spends the room and changes nothing" -- a sentence
 * about the turn unit, which is exactly why it agreed with the turn unit to within a question.
 *
 * `Record<RelevanceUnits, ...>` is the repair rather than a test, because the failure mode
 * is **omission** and `bench/**` is excluded from coverage: a fifth unit added to the product's union
 * fails to compile here until this table names it, and the compiler runs on every commit. A test
 * would have to read the source to notice, and the source was the thing that was wrong -- the same
 * shape as the four "the comment claims a check" defects `bench-memory-arm.test.ts` records.
 */
const RELEVANCE_UNIT_FORWARDING: Record<RelevanceUnits, RelevanceUnits | undefined> = {
  turn: undefined,
  // The sixth unit, and the second time this table's compile error was the mechanism rather than a test:
  // the row exists because the union grew. Unlike the four session-shaped units it is not restricted to
  // one route -- `buildPrompt` forwards it now -- so a dispatch on it is a single-variable comparison
  // against `turn` across all six capabilities.
  'turn-fill': 'turn-fill',
  session: 'session',
  'session-fill': 'session-fill',
  'anchor-window': 'anchor-window',
  // The fifth unit, and the compile error that arrived with it is this table doing its job: the row was
  // added because the union grew, not because a test read the source. `PREREG-SESSION-TEXT-UNIT.md` names
  // the dispatch that will read it.
  'session-text': 'session-text',
};

/**
 * The value to forward, refusing a name this table does not know.
 *
 * `undefined` and "not in the table" are different states and the index alone cannot separate them,
 * which is the bug above repeated one layer down: an unlisted name would index to `undefined`, forward
 * nothing, and behave exactly like `turn`. The `in` check makes that loud. It should be unreachable --
 * `readRelevanceUnits` throws first -- and it is here because "should be unreachable" is what the
 * guard at the other end always says.
 */
function relevanceUnitToForward(units: string): RelevanceUnits | undefined {
  if (!(units in RELEVANCE_UNIT_FORWARDING)) {
    throw new Error(
      `relevanceUnits ${JSON.stringify(units)} has no forwarding rule. Add it to ` +
        'RELEVANCE_UNIT_FORWARDING; forwarding nothing would run the turn unit under a ' +
        'configuration line that names another one, which is the §13.286.2 defect.',
    );
  }
  return RELEVANCE_UNIT_FORWARDING[units as RelevanceUnits];
}

/**
 * The constructor spread for one arm-level unit.
 *
 * One function rather than the spread written inline at the constructor, because the `units` pairing puts
 * TWO values through it -- the feature side's and the control's `turn` -- and two inline spreads are two
 * places that have to keep agreeing. `exactOptionalPropertyTypes` forbids `{ relevanceUnits: undefined }`,
 * and the absent key is the shipped behaviour, so the control returns the empty object rather than a key
 * holding nothing.
 */
function relevanceUnitOption(units: RelevanceUnits): { relevanceUnits?: RelevanceUnits } {
  const forwarded = relevanceUnitToForward(units);
  return forwarded === undefined ? {} : { relevanceUnits: forwarded };
}

/**
 * The resolution as the product's union, keyed so a new form is a compile error rather than a silent drop.
 *
 * Same shape and same reason as `RELEVANCE_UNIT_FORWARDING`: the arm carries the name as a `string`
 * because `cortex-eval` cannot import this package's union, and the union has to be the thing that fails
 * to build when a member is added without a rule. `raw` forwards `undefined` because that IS the shipped
 * rendering -- expressed by not passing the key, so a run that names it reproduces every archived prompt
 * byte for byte.
 */
const RESOLUTION_FORWARDING: Record<ResolutionMode, ResolutionMode | undefined> = {
  raw: undefined,
  layered: 'layered',
};

/**
 * The ask one side is asked with, or the sentinel that renders the reference block.
 *
 * `'route'` is not a fourth instruction block: it is the **absence** of the key, which is what every route
 * renders when a run names no ask (`ASK_ROUTES`' own reference block). It is spelled in the treatment rather
 * than left as `undefined` because `ArmTreatment` is a statement about what a side is, and "asked with
 * nothing named" is a state of the side rather than a hole in the record -- the same reason `resolution`
 * spells `raw` rather than omitting the key.
 */
type TreatmentAsk = EvidenceAsk | 'route';

/**
 * The keys of the constructor a one-flag pairing is allowed to put between its two sides.
 *
 * `CORTEX_MEMORY_AB` names which key; this type is what the baseline branch is built from, and it exists
 * so that the two sides of a pair cannot drift by the shape of the code rather than by an edit: every
 * branch of `buildPairBaseline` is `buildCortex({ ...armTreatment, key: otherValue })`, which cannot
 * change a second key without writing it down. Positional arguments could, and the comment that used to
 * carry this invariant ("each branch flips exactly ONE argument and passes the other through") was
 * enforceable only by string-comparing whole lines -- a check that stops being readable at the second key.
 *
 * A key added to `ArmPairing` that has no entry here is a compile error at the `switch`, which is the
 * property that keeps a fourth pairing from silently falling through to the reference baseline -- a
 * two-system delta published under a one-flag artifact.
 */
type ArmTreatment = PairingTreatment & {
  readonly resolution: ResolutionMode;
  readonly ask: TreatmentAsk;
  /**
   * The evidence unit this side selects by, in the **arm's** spelling rather than the product's.
   *
   * `turn` is a member of this union and is not a member of the constructor's forwarded options -- the
   * shipped behaviour is expressed by NOT passing the key. Carrying the arm-level name here rather than
   * the forwarded value is what lets the `units` pair name its control (`turn`) without a second
   * translation table: `buildCortex` runs every branch through `relevanceUnitToForward`, so the control
   * branch and the feature branch take the same path to the constructor.
   */
  readonly units: RelevanceUnits;
  /**
   * Whether the extraction asks the **coverage** question (`extraction-proposer/v1`) rather than the archived
   * admission one (`triage-proposer/v4`).
   *
   * Here rather than in `PairingTreatment`, because it is not something a pairing can require: both atom
   * spellings print atoms, so the two sides of `pairing=extraction` are the same two and the only thing that
   * differs is the bytes the model is sent. It is still a side-level fact rather than a read of `armOptions`
   * inside the constructor, for the reason `reader` and `superseded` are -- under any other pairing the
   * baseline branch spreads this record with one key rewritten, and a value read from the environment would
   * travel across that branch and put the treatment on both sides.
   */
  readonly coverage: boolean;
  /**
   * Whether the renderer prints the turn **and** its atoms (`extraction=atoms-alongside`,
   * `PREREGISTRATION-EXTRACTION-V3.md`) rather than the atoms in place of the body.
   *
   * A side-level fact for the same reason `coverage` is: it rides the label the artifact prints instead of
   * a read of `armOptions`, so the bytes the reader saw and the configuration line that describes them
   * cannot disagree.
   */
  readonly alongside: boolean;
  /**
   * Which L2 producer builds the scene navigation block, or `off` for the shipped prompt.
   *
   * A side-level key for the reason `alongside` is one: an artifact that printed `l2Summaries=model` beside a
   * prompt with no block would describe a treatment nobody administered, and the only place that knows what
   * the prompt carried is the treatment record the constructor reads.
   */
  readonly l2Summaries: 'off' | 'extractive' | 'model';
};

/**
 * The value to forward, refusing a name this table does not know.
 *
 * `undefined` and "not in the table" are different states, and the index alone cannot separate them -- the
 * same defect the unit table's comment records one mechanism up: an unlisted name would index to
 * `undefined`, forward nothing, and run the historical rendering under a configuration line that named
 * another one.
 */
function resolutionToForward(resolution: string): ResolutionMode | undefined {
  if (!(resolution in RESOLUTION_FORWARDING)) {
    throw new Error(
      `resolution ${JSON.stringify(resolution)} has no forwarding rule. Add it to ` +
        'RESOLUTION_FORWARDING; forwarding nothing would render the historical form under a configuration ' +
        'line that names another one.',
    );
  }
  return RESOLUTION_FORWARDING[resolution as ResolutionMode];
}

function onProgress(progress: BenchmarkProgress): void {
  lastProgress = progress;
  const isFirst = progress.index === 0;
  const isLast = progress.index === progress.total - 1;
  const atInterval = PROGRESS_EVERY > 0 && progress.index % PROGRESS_EVERY === 0;
  if (!isFirst && !isLast && !atInterval) return;
  console.log(
    `[progress] ${progress.system} run=${progress.run} ` +
      `q=${progress.index + 1}/${progress.total} id=${progress.questionId} ` +
      // §13.28: the duration beside the counter, because the counter alone cannot tell a
      // pass that died immediately from one that spent hours inside a single question.
      // Run `38659495034` printed `q=1/500` after 1h49m and the two were indistinguishable.
      `+${(progress.elapsedMs / 1000).toFixed(0)}s`,
  );
}

async function main(): Promise<void> {
  const dataPath = process.env['LONGMEMEVAL_PATH'];
  if (!dataPath) throw new Error('LONGMEMEVAL_PATH is required');

  const armOptions = cortextMemoryArmOptions(process.env);
  if (!armOptions.enabled) {
    console.log('=== cortex-memory arm skipped: CORTEX_MEMORY is not enabled ===');
    return;
  }

  // §13.378. The retrieval instrument, checked before the dataset is parsed so that a
  // configuration which cannot produce a comparable reading costs nothing to find out about.
  const offline = offlineInstrumentRequested(process.env);
  if (offline) {
    assertOfflineInstrumentConfiguration(armOptions);
    // Printed rather than only recorded, because this is the one mode whose artifact looks like
    // every other artifact and means something narrower. A reader who scrolls past it is a reader
    // who quotes the accuracy of a constant.
    console.log(
      `=== OFFLINE INSTRUMENT (${OFFLINE_INSTRUMENT_VARIABLE}=1): the reader answers ` +
        `${JSON.stringify(OFFLINE_INSTRUMENT_REPLY)} and the judge ` +
        `${JSON.stringify(OFFLINE_INSTRUMENT_VERDICT)} on every question. ` +
        'Retrieval, fusion, room arithmetic and rendering run for real; accuracy in this artifact ' +
        'is the accuracy of a constant and is not a measurement of the product. ===',
    );
  }

  // One read, two uses: the parsed instances and the bytes they came from. The
  // fingerprint is taken here because this is the only place in the process that holds
  // the file -- by the time the arm is called the dataset is parsed and the bytes are
  // gone, which is why `CortexMemoryArmRunOptions.datasetFingerprint` is an input rather
  // than something the arm computes. `AblationReport.datasetFingerprint` says why the
  // report carries it: the workflow fetches this name from `resolve/main`, so a score is
  // a property of (pipeline, file) and only half of that pair was ever written down.
  const rawDataset = readFileSync(dataPath);
  const datasetFingerprint = fingerprintBytes(rawDataset);
  // `§13.377.9`'s `E0`: the pair is one flag apart only if both arms ran the same commit, and
  // nothing had ever written that down. Read here rather than in the arm for the reason the
  // fingerprint is: this is the process with an environment.
  const revision = readRevision(process.env);
  console.log(
    revision === undefined
      ? 'Revision: <none: no GITHUB_SHA in this environment, so the artifact cannot be paired by tree>'
      : `Revision: ${revision.sha}${revision.runId === undefined ? '' : ` (run ${revision.runId})`}`,
  );
  const parsed = JSON.parse(rawDataset.toString('utf8')) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error(`LONGMEMEVAL_PATH must contain a JSON array, got ${typeof parsed}`);
  }
  const limit = readWholeNumberLimit(process.env['LIMIT'], 'LIMIT', 0);
  // Dataset selection happens at this one boundary. `CORTEX_DATASET` names the
  // kind (unset = the archived LongMemEval identity), and `CORTEX_DATASET_CATEGORIES`
  // scopes LoCoMo to the integer categories whose reading is agreed. The choice
  // lives in a unit-tested src module so no LLM or corpus is needed to verify it;
  // everything after this line still consumes `LongMemEvalInstance[]` unchanged.
  const datasetKind = process.env['CORTEX_DATASET'];
  const categoryRaw = process.env['CORTEX_DATASET_CATEGORIES'];
  const categories =
    categoryRaw === undefined || categoryRaw.trim() === ''
      ? undefined
      : categoryRaw.split(',').map((s) => Number(s.trim()));
  const datasetInstances = selectDatasetInstances(datasetKind, parsed, {
    ...(categories !== undefined ? { categories } : {}),
  });
  const sampled = sampleInstances(datasetInstances as never, limit);
  // The report header must name the corpus that was actually graded. Passing
  // the selector's own name keeps `dataset` consistent with the fingerprint
  // (run 46225363204 printed longmemeval beside a LoCoMo sha256).
  const fullDataset = loadLongMemEval(sampled as never, datasetName(datasetKind));
  // §13.345. The population selector, applied after the sample and before everything that reads the
  // dataset. Order against the restore plan below is deliberate rather than incidental: the plan
  // names question ids from a previous artifact, and if a filter ran second it would silently drop
  // the entries it excluded -- a restore run that restored fewer questions than it registered. With
  // the filter first, `restrictDatasetToPlan` refuses the incoherent combination by name.
  const capabilityFilter = readCapabilityFilter(process.env['CORTEX_CAPABILITY']);
  const selected = restrictDatasetToCapability(fullDataset, capabilityFilter);
  if (capabilityFilter !== undefined) {
    // Printed because the artifact's `questionsByCapability` says what was graded and this line says
    // what was asked for; a run that selected `MR` and graded 121 questions is a different reading
    // from one that selected `MR,TR` and graded 248, and both print the same total.
    console.log(
      `Capability filter: ${capabilityFilter.join(', ')} -> ${selected.questions.length} of ` +
        `${fullDataset.questions.length} sampled question(s)`,
    );
  }
  // §13.274's restore counterfactual narrows the run to the population the plan names.
  //
  // The restriction is applied to the dataset rather than to the arm because both consumers of the
  // questions -- the relevance index and the graded passes -- read this value, and a run whose
  // index was built over 500 questions while the arm graded 22 would report a pool the questions
  // never had. `readRestorePlanFromEnv` answers `null` for an ordinary run, so an unset variable
  // leaves every number below byte-identical to the run before it.
  const restorePlan = readRestorePlanFromEnv(process.env, (path) => readFileSync(path, 'utf8'));
  const restricted = restorePlan === null ? selected : restrictDatasetToPlan(selected, restorePlan);
  // §E6's split, between the corpus selectors and everything that reads the dataset.
  //
  // Before `oracleEvidenceDataset` because the oracle annotates what it is given: sharding after it
  // would carry annotations for questions this job does not grade. Before the multiplication for the
  // reason `shard.ts` states -- a split taken afterwards separates `#w1` from `#w2` of one corpus,
  // and the carry would be written on one machine and read on another.
  //
  // Absent means one shard, which is every archived artifact and every dispatch before this one.
  const shardPartition = readShardPartition(
    process.env['CORTEX_SHARD'],
    process.env['CORTEX_SHARDS'],
  );
  const sharded =
    shardPartition === undefined ? restricted : shardDataset(restricted, shardPartition);
  if (shardPartition !== undefined) {
    // Printed beside the capability line, because both narrow the population and both change the
    // denominator of every number below: `31 corpora graded` on an artifact that is one sixteenth of
    // a 500-corpus dispatch has to be readable without the merge.
    console.log(
      `Shard ${shardPartition.shard} of ${shardPartition.shards}: ` +
        `${sharded.questions.length} of ${restricted.questions.length} corpus/corpora`,
    );
  }
  // §1.38.5's oracle condition, applied AFTER the restriction so its census describes the graded
  // population rather than the file. Both arms are handed this dataset, which is what makes the
  // condition a single variable: the two sides differ in their system, never in their evidence.
  //
  // `armOptions.oracleEvidence` is read from the environment by the arm's own parser, so a
  // dispatch that leaves it blank runs the shipped corpus byte-identically to every run before it.
  // Annotated rather than inferred: the union is the whole point of the conditional, and
  // `OracleEvidenceDataset` is the type both the transform and the post-run check agree on.
  const oracle: OracleEvidenceDataset | undefined = armOptions.oracleEvidence
    ? oracleEvidenceDataset(sharded)
    : undefined;
  // §E6's population, applied LAST among the selectors and for the reason `capability-filter.ts`
  // gives for its own placement: `LIMIT` asks how many corpora and `CORTEX_CAPABILITY` asks which,
  // so both have to see the corpora rather than the windows. `windows=1` returns the same object, so
  // an ordinary run's dataset is the one it always was and every archived artifact stays
  // reproducible.
  //
  // The multiplication is what gives the semantic layer a window to carry into: on a population of
  // one window per corpus the reach is zero by construction (`AUDIT-SEMANTIC-REACH.md` §15.2), and
  // `S13` exists so that a zero cannot be read as a pass.
  const windows = readWindowCount(process.env['CORTEX_WINDOWS']);
  if (windows > 1 && restorePlan !== null) {
    // A restore plan names question **ids** from a recorded artifact, and the multiplication renames
    // every one of them (`#w1`, `#w2`). Applied together, `restrictDatasetToPlan` would match nothing
    // and refuse -- but only after the dataset download, and with a message about the plan rather
    // than about the two selectors that cannot both be true. Refused here instead: a counterfactual
    // restores one window of a recorded pass, which is the opposite of asking a corpus twice.
    throw new Error(
      'CORTEX_WINDOWS > 1 cannot be combined with CORTEX_RESTORE_PLAN: the plan matches recorded ' +
        'question ids and the multiplication renames them, so the restriction would select nothing. ' +
        'A restore counterfactual replays one window of a recorded pass; a two-window population ' +
        'is a dispatch of its own.',
    );
  }
  const dataset = withWindows(oracle === undefined ? sharded : oracle.dataset, windows);
  if (windows > 1 || shardPartition !== undefined) {
    // On a line of its own, before every number below it, because it changes the denominator of
    // all of them: 500 questions and 500 corpora asked twice print the same `questionCount` and
    // mean different things. The marker is printed with the counts so a reader of the artifact's
    // ids does not have to infer what `#w2` means from the data.
    //
    // The shard is on the same line because it is the second reason a count can be smaller than
    // the dispatch: one artifact of sixteen.
    console.log(
      `Population: ${dataset.questions.length / windows} corpora x ${windows} windows = ` +
        `${dataset.questions.length} question(s); ids carry ${JSON.stringify(WINDOW_MARKER)}N, and a ` +
        'corpus keeps one instance by contract (Question.corpus)' +
        (shardPartition === undefined
          ? ''
          : `; shard ${shardPartition.shard} of ${shardPartition.shards}`),
    );
  }
  if (oracle !== undefined) {
    // Printed before the fingerprint line, because that line describes the FILE and this one
    // describes the run: two runs of the same file, one shipped and one oracle, share a digest
    // and differ in what their evidence was. The pool/shipped ratio is on the line because it is
    // the confound this condition cannot remove -- the reader sees correct AND far less evidence.
    // Typed at the boundary rather than passed inline: the census is what the post-run check is
    // held to, so the one object the log prints and the one `assertOracleReached` compares are
    // declared to be the same type here instead of meeting for the first time inside a call.
    const census: OracleEvidenceCensus = oracle.census;
    console.log(describeOracleCensus(census));
  }
  if (restorePlan !== null) {
    // Printed before the fingerprint line, because the fingerprint describes the FILE and this
    // describes the run: two runs of the same file, one of 500 and one of 22, share a digest and
    // differ in what they measured.
    console.log(
      `Restore plan: ${restorePlan.entries.length} question(s) from ${restorePlan.source} ` +
        `(${restorePlan.entries.filter((entry) => entry.recordedOutcome === 'incorrect').length} ` +
        'recorded incorrect, the rest are the control)',
    );
  }
  // Printed as well as recorded, because the two cross-check each other: the log is what
  // a triage reader sees while the job still exists, and the artifact is what survives it.
  // Printing the file's instance count beside the digest is what distinguishes a 500-question
  // run from a `LIMIT=220` probe over the same file -- the digest is equal in both.
  console.log(
    `Dataset fingerprint: ${datasetFingerprint} (${(parsed as unknown[]).length} instances in file, ` +
      `${dataset.questions.length} graded after sampling)`,
  );

  // The base reader, plus -- only when `thinking` names routes -- the map `CortexMemory` resolves per
  // route. The baseline below keeps `llm`: the reference pipeline is not the treatment, and a pair
  // that reached it would move both sides of the comparison.
  const { llm, readerByRoute } = createReadersFromEnv(process.env);
  if (readerByRoute !== undefined) {
    console.log(`Route-scoped reader: ${Object.keys(readerByRoute).sort().join(',')}`);
  }

  // §13.274's intervention, on the feature side only.
  //
  // `restoreCalls` is one ledger shared by every decorated reader, so a run that resolves a second
  // client per route still produces one record. The baseline keeps the undecorated `llm` on
  // purpose and for the reason the line above gives: this arm's pair is the product against the
  // reference pipeline, and decorating both would restore evidence into a system that is not the
  // treatment.
  const restoreCalls: RestoreCall[] = [];
  const featureLlm =
    restorePlan === null ? llm : restoringReader(llm, restorePlan, restoreCalls).llm;
  const featureReaderByRoute =
    restorePlan === null || readerByRoute === undefined
      ? readerByRoute
      : Object.fromEntries(
          Object.entries(readerByRoute).map(([route, reader]) => [
            route,
            restoringReader(reader, restorePlan, restoreCalls).llm,
          ]),
        );
  // A second client for the scoring instrument, on the same identity and the same pace, with the
  // pair a one-token verdict needs (§13.236). Logged because it is the pipe the verdicts travelled
  // through: `41585013786` died on a judge call and no line in its log said what that call had
  // been given.
  const judgeLlm = createJudgeFromEnv(process.env);
  // Read once, beside the client it describes, and handed to the report rather than re-read there:
  // two readings of one environment are two chances to name a judge the run did not use.
  const judgeIdentity = resolveJudgeIdentity(process.env);
  // Read once, here, and shared by the two transport lines below and by the arm further down: a
  // second read is a second answer to "what deadline did this run have", and the file's own rule for
  // the pace (§13.227) is that one function is what makes the log and the client agree.
  const pacing = readReaderPacing(process.env);
  console.log(describeJudgeTransport());
  // The subject's bound beside the instrument's, in the order the run meets them. Printed for both
  // thinking modes because the reader that died was the base one: the thinking routes had 300 s and
  // the four others had less, and a single line naming both is what makes that visible before the
  // first question rather than in the error object of the two-hundredth.
  for (const mode of ['disabled', 'enabled'] as const) {
    console.log(describeReaderTransport({ type: mode }, pacing));
  }
  const runs = Number(process.env['ABLATION_RUNS'] ?? 4);

  // Constructed and logged before any question is graded. The embedding backend is
  // the single largest determinant of the numbers that follow, and the factory falls
  // back silently to a 256-dimension hash embedding when no credential is present --
  // so a run that graded against the fallback and a run that graded against Zhipu
  // each produce a real report, and only this line separates them.
  const { embedding, provenance } = createEmbeddingWithProvenanceFromEnv(process.env);
  // The vectors this run restored, in front of the one path that was buying them again.
  //
  // `47795560434` restored 291,294 vectors and then handed the product a bare provider client, so the
  // product's per-instance memo missed on every index build and `memoryArmConfig` reported
  // `selfIndex=...+texts:81601+hits:35747`. The endpoint is not reproducible across calls, so those 81,601
  // texts bought a slightly different vector in each of four passes, and the window boundary moved with it:
  // `promptVariants` read `2` on 14 of 121 `MR` questions **inside one arm**. See
  // `cortex-eval/src/process-embedding.ts` for the reading and for why the fix is here rather than in the
  // product (a deployment assembles once, the arm assembles once per question).
  const armEmbedding = withProcessEmbeddingCache(embedding);
  console.log(
    `Embedding backend: ${provenance.provider} (model=${provenance.model ?? 'n/a'}, ` +
      `dimensions=${provenance.dimensions})`,
  );

  // One request, before anything that takes time, to learn whether the provider will serve
  // this run at all.
  //
  // The two failures that motivate it both died on the embedding provider: `38520676669`
  // after three hours (a socket the provider terminated) and `38566578567` after thirty
  // minutes of building the relevance index, with the provider's own refusal -- `429 Too
  // Many Requests — {"error":{"code":"1113","message":"余额不足或无可用资源包,请充值。"}}`.
  // The second one is the case this check is for: the account had no credit, and the only
  // way the run could find out was to spend the thirty minutes first.
  //
  // It cannot prevent a balance running out mid-run -- in `38566578567` about nine
  // thousand five hundred requests were served before the provider started refusing -- so
  // the claim is narrow and worth stating: every dispatch learns for one request what the
  // run would otherwise learn for a run.
  //
  // Thrown rather than logged-and-continued. A run that cannot embed cannot answer, and
  // the whole point of moving the discovery earlier is to not spend the money that
  // follows. The message carries the provider's own words, because `429` reads as a rate
  // limit -- something you wait out -- and this condition is the opposite.
  const preflight: EmbeddingPreflight = await preflightEmbedding(embedding);
  if (!preflight.ok) {
    throw new Error(
      `embedding preflight failed against ${provenance.provider} ` +
        `(model=${provenance.model ?? 'n/a'}): ${preflight.message}`,
    );
  }
  console.log(`Embedding preflight: ok (one vector of ${preflight.dimension} dimensions)`);

  // Restore the persisted vector cache BEFORE either system touches a turn.
  //
  // This step runs in the same job as `bench/run.ts`, which writes the cache at
  // its end, and the two are separate processes: the primary benchmark's
  // in-process cache does not survive into this one. Without the restore, every
  // haystack turn is re-embedded against the provider -- roughly 115k vectors --
  // which on a quota that is already returning 429 is a guaranteed failure, and on
  // a fresh quota is a second full bill for vectors that were already paid for.
  //
  // Both the path resolution and the restore are `cortex-eval` functions rather
  // than inline code, for the reason this file's header gives: `bench/**` is
  // excluded from coverage as an entry point, so a decision written here is a
  // decision no test can reach. What remains here is the call.
  const cachePath = cortexMemoryArmEmbeddingCachePath(process.env);
  const restored = restoreArmEmbeddingCache(cachePath, provenance);
  console.log(`Restored ${restored} embedding vectors from ${cachePath ?? '(no cache path)'}`);

  // One cache per system, plus a shared structured cache. Shared across the two
  // sides so an identical prompt is answered once: the endpoint is not reproducible
  // across calls, so re-querying would inject discordance the experiment never meant
  // to measure.
  const answerCache = new Map<string, string>();
  const structuredCache = new Map<string, unknown>();

  // A factory rather than a value, because the pool below needs one instance per worker and
  // a `MemorySystem` carries per-question state in single slots. The caches and the embedding
  // client are shared deliberately -- they pin every worker to the same answer for the same
  // prompt, which is what makes a concurrent pass comparable to a serial one at all.
  const builtAt = Date.now();
  const buildBaseline = (): NaturalLanguageMemorySystem =>
    new NaturalLanguageMemorySystem('reference-pipeline', {
      embedding,
      llm,
      enableAbstention: true,
      answerCache,
      structuredCache,
    });

  // §13.17's single variable, built before either side is graded.
  //
  // The index is a retrieval measurement over the arm's own embedding backend, and it
  // is built here rather than inside the arm because the prompt builder's relevance
  // callback is synchronous while embedding is not: `cortex-eval` turns that into a
  // pure table lookup (`relevance-index.ts`), and this is the call that fills the
  // table.
  //
  // The cost is one retrieval per question, against the same process-wide vector
  // cache the two graded sides read. That sharing is why the extra pass is not a
  // doubling of the embedding bill: the reference pipeline embeds the same haystack
  // turns, so the second reader finds them cached.
  //
  // The switch is read from the parsed arm options rather than decided here, for the
  // reason `evidenceBound` is below: `bench/**` is outside the coverage boundary, so a
  // decision written in this file is a decision no test can reach, and a value that
  // never reaches the environment is a value the pre-registration guard cannot compare
  // against `§10.3`.
  // §13.97's single variable, produced before the index it feeds.
  //
  // The phrases cannot be written while answering: `CortexMemory`'s `relevanceFor` is a
  // synchronous table lookup filled by the index below, so a phrase produced at answer time
  // would score every turn at the index's floor and the treatment would be unmeasurable.
  // That is why the call sits here rather than in the product, and why the index takes the
  // phrases as data (`RelevanceCase.queries`).
  //
  // Only the multi-session questions are expanded. The other four capabilities keep the
  // exact queries, ranking and window they had in the prior run, which is this dispatch's
  // internal control -- `expandMultiSessionQueries` owns the routing rule so a caller cannot
  // widen it by passing a different dataset.
  // The targets are named with their type rather than inlined, because the routing rule that
  // confines expansion to one capability lives behind `ExpansionTarget.capability` and a
  // caller that let the shape be inferred could pass a field the callee never reads.
  const expansionTargets: readonly ExpansionTarget[] = dataset.questions.map((question) => ({
    question: question.question,
    capability: question.capability,
  }));
  const expansion: QuestionExpansion | null =
    armOptions.queryExpansion === 'llm'
      ? await expandMultiSessionQueries(llm, expansionTargets)
      : null;
  if (expansion !== null) {
    console.log(
      `Query expansion: ${expansion.questions} multi-session questions, ` +
        `${expansion.phrases} phrases, ${expansion.empty} refused`,
    );
  }
  // §13.97 reaching the product's own ranking -- plan §34's seam.
  //
  // The phrases have two ways to reach a ranking and the signal decides which: `RelevanceCase.queries`
  // for the instrument's indexes (filled above) and `SearchIndexOptions.queryPlan` for the one the
  // product builds. Before this, `self-index` -- the registered arm since `S9` -- had only the first,
  // so a dispatch of `queryExpansion=llm` beside it wrote phrases, counted them, and answered from the
  // bare question. The plan is built from the same `QuestionExpansion`, so the two routes cannot
  // disagree about what the model said; the receipt that it *arrived* is the product's own
  // `queries`/`indexes` pair, and `assertQueryExpansionReached` refuses to write an artifact where
  // they contradict the configuration.
  //
  // Nothing is assigned when the run did not expand, rather than a plan that returns the bare
  // question: an absent key is the product's single-query path, which is byte-identical to the
  // control, and a plan that returns one query would be the same ranking reached through the fusion
  // code -- the difference `SearchIndex` documents and refuses to hide.
  const expansionPlan = expansion === null ? undefined : expansionQueryPlan(expansion);

  // The cases the index is built over: each question with its own context, and nothing
  // else. The type carries no ground-truth field, which is what makes the signal
  // non-oracle structurally rather than by convention -- the answer key is not a value
  // this call could reach even if a later edit wanted it to.
  const relevanceCases: readonly RelevanceCase[] = dataset.questions.map((question) => {
    const phrases = expansion?.byQuestion.get(question.question);
    return {
      question: question.question,
      context: question.context,
      // Carried unconditionally rather than only for `retrieval-session`. `loadLongMemEval` sets
      // `context: sessions.flat()`, so the two are index-aligned by construction and a case that
      // chose to include boundaries only sometimes would make the alignment a per-run fact. The
      // turn-scored builder ignores the field; `session-relevance.ts` refuses without it.
      // `Question.sessions` is optional in the contract, so the spread is conditional rather than
      // `?? []`: an empty array would tell `session-relevance.ts` the question has boundaries and
      // none, which is a different statement from "this dataset did not carry them" and would be
      // refused with the wrong message. Absent propagates, and that builder's refusal names the
      // real cause.
      ...(question.sessions === undefined ? {} : { sessions: question.sessions }),
      ...(phrases === undefined ? {} : { queries: phrases }),
    };
  });
  // §13.115. The reranker is resolved from the arm's own switch and handed to the index below; the
  // identity comes from the same resolver, so the model that reorders the pool and the model the
  // artifact names cannot be two readings of one environment. `arm: true` is what keeps the switch
  // off `CORTEX_RERANK`, which belongs to the reference pipeline this run pairs against.
  const rerankIdentity = resolveRerankIdentity(process.env, { arm: true });
  const rerankBounds = resolveRerankBounds(process.env);
  const rerank = createMemoryArmReranker(process.env);
  // Refused before any retrieval: an arm whose ranking cannot carry the stage must not produce a
  // number at all, because its delta would be read as the reranker's verdict.
  assertRerankReachesRanking(armOptions.relevanceSignal, rerankIdentity);
  // The same refusal for §13.97's phrases: `none` compares no query against a turn, so the expansion
  // would be produced, counted, and never read.
  assertExpansionReachesRanking(armOptions.relevanceSignal, armOptions.queryExpansion);
  // The same refusal for the second look: it reads the first pass, and `none` produces none.
  assertReaderSearchReachesRanking(armOptions.relevanceSignal, armOptions.readerSearch);
  if (rerank !== undefined) {
    console.log(
      `Rerank stage: ${rerankIdentity.provider}` +
        `${rerankIdentity.provider === 'none' ? '' : ` (${rerankIdentity.model ?? 'n/a'})`}`,
    );
  }
  // One request, before anything that takes time, to learn whether the cross-encoder will serve this arm.
  //
  // `48951944700` degraded on 2,000 of 2,000 scoring calls; the artifact said so, the gate refused it, and
  // both were right -- but the run had already spent about two hours to learn a count, and the count was the
  // only thing anybody got. The check sends the request the run will make at its widest, because the two
  // failures are different: a key that cannot call `/rerank` fails a two-pair probe, and an endpoint that
  // refuses the declared pool fails `maxDocuments x maxDocumentChars`. A one-document check passes the second
  // and licenses a run that degrades on every call while its endpoint answered the probe.
  //
  // Thrown rather than logged and continued, on the embedding preflight's argument one screen above: a run
  // whose stage cannot act cannot price the stage, and the whole point of moving the discovery earlier is
  // not to spend the money that follows.
  if (rerank !== undefined) {
    // Annotated rather than inferred, so the two types travel with the call that produces them: an export
    // nothing names is an orphan on the census, and the honest reading of an orphan is that the keyword was
    // unnecessary -- unless the caller's own declaration is what makes the shape legible, which it is here.
    const bounds: RerankPreflightBounds | undefined =
      rerankBounds.maxDocuments === null || rerankBounds.maxDocumentChars === null
        ? undefined
        : {
            maxDocuments: rerankBounds.maxDocuments,
            maxDocumentChars: rerankBounds.maxDocumentChars,
          };
    const checked: RerankPreflight = await preflightRerank(rerank, bounds);
    if (!checked.ok) {
      throw new Error(
        `rerank preflight failed against ${rerankIdentity.provider} ` +
          // The identity is a discriminated union and `provider: 'none'` has no `model`; narrowed rather
          // than asserted with `??` on a member the branch does not have, which is what the compiler
          // refused one line into the first version of this.
          `(model=${'model' in rerankIdentity ? rerankIdentity.model : 'n/a'}): ${checked.message}`,
      );
    }
    console.log(`Rerank preflight: ok (${checked.scored} of ${checked.pairs} pair(s) scored)`);
  }
  const relevanceOptions: RelevanceIndexOptions = {
    topK: armOptions.relevanceTopK,
    ...(rerank === undefined ? {} : { rerank }),
    // The endpoint's declared wire limits travel with the stage, because they decide whether a pool of
    // this width can be scored at all and how much of a long turn the ordering saw. Undeclared stays
    // undeclared rather than defaulting to one vendor's numbers.
    ...(rerankBounds.maxDocuments === null
      ? {}
      : { rerankMaxDocuments: rerankBounds.maxDocuments }),
    ...(rerankBounds.maxDocumentChars === null
      ? {}
      : { rerankMaxDocumentChars: rerankBounds.maxDocumentChars }),
  };
  // §13.63. Two mechanisms behind one name-typed switch, so the artifact's
  // `relevanceSignal` says which one ranked the turns and the two arms are comparable
  // across runs. `retrieval` is dense cosine alone and is what every archived run used;
  // `retrieval-hybrid` fuses that ranking with a rare-keyword channel by reciprocal rank.
  // Both share `Retrieval`'s signature, so the index takes a mechanism rather than a flag.
  const retriever: Retrieval | undefined =
    armOptions.relevanceSignal === 'retrieval-hybrid' ||
    armOptions.relevanceSignal === 'retrieval-anchored'
      ? (queries, context, topK) =>
          retrieveTopKByQueriesHybrid(embedding, [...queries], [...context], topK)
      : undefined;
  // Two builders behind one name-typed switch, for the same reason `retriever` above is a
  // mechanism rather than a flag: the artifact says which operation ranked the turns, and two runs
  // whose `relevanceSignal` differs can be compared because the difference is a value.
  //
  // `retrieval-session` is not a wider `retrieval`: it scores a session as one unit and projects the
  // score onto that session's turns, which is the operation `reference-pipeline` performs and this
  // arm could not express. Pair it with `relevanceUnits=session` — see `RELEVANCE_SIGNALS`.
  const relevance: RelevanceIndex | null =
    armOptions.relevanceSignal === 'retrieval-session'
      ? await buildSessionRelevanceIndex(
          embedding,
          relevanceCases as readonly SessionRelevanceCase[],
          {
            topK: armOptions.relevanceTopK,
          },
        )
      : armOptions.relevanceSignal === 'retrieval' ||
          armOptions.relevanceSignal === 'retrieval-hybrid' ||
          armOptions.relevanceSignal === 'retrieval-anchored'
        ? await buildRetrievalRelevanceIndex(embedding, relevanceCases, {
            ...relevanceOptions,
            ...(retriever === undefined ? {} : { retrieve: retriever }),
            // §13.256's increment. The empty object is the registration: `anchor-recall.ts` owns the
            // three parameters, so a dispatch that names the mechanism cannot also move the count,
            // the radius or the decay without editing the module the gates were written against.
            ...(armOptions.relevanceSignal === 'retrieval-anchored' ? { anchors: {} } : {}),
          })
        : null;
  // `self-index`: the product builds and owns the ranking, so nothing is built here.
  //
  // This is the one signal whose index does not exist until the question does -- `CortexMemory` builds it
  // per question over the turns it was handed, which is why the option is an *options* record rather than a
  // built index: what travels is the embedder, the width and the reranker, and the corpus arrives with the
  // question. `buildsProductIndex` is the single decision (it is in `cortex-eval`, where a test reaches it),
  // so this file cannot disagree with the assertion that refuses a reranker with no pool.
  //
  // The embedder is the arm's own, so the vectors are the ones the reference pipeline and every other
  // signal also use, and the process-wide cache sits under them: a question whose haystack the harness has
  // already embedded pays for its query only. That sharing is what makes the two cost readings comparable
  // rather than two different bills.
  // §19's channel. `none` withholds `SearchIndexOptions.embed`, which the product documents as a
  // working lexical index rather than a broken one -- and the withheld key is expressed by NOT passing
  // it, because `SearchIndex` decides on `!== undefined` and an always-present key holding `undefined`
  // would read as configured (the same rule `confidenceFor` and `promptContract` follow above).
  //
  // The reference pipeline keeps its embedder in either arm. That asymmetry is the measurement rather
  // than a defect: the control is the instrument's own retrieval, and the question is whether a
  // deployment that owns no embedder still gets a ranking from this product.
  const productIndexEmbedded = armOptions.indexEmbedding !== 'none';
  const selfIndexOptions: SearchIndexOptions | undefined = buildsProductIndex(
    armOptions.relevanceSignal,
  )
    ? {
        ...(productIndexEmbedded ? { embed: (texts: string[]) => armEmbedding.embed(texts) } : {}),
        // The arm opts in, and only the arm that has an embedder. A run of this length cannot buy
        // insurance against a balance that empties mid-run -- `43866639154` configured its embedder, passed
        // the one-vector preflight, ran two hours, and met `code 1113` at repetition 3 of 8 with 432 graded
        // answers in memory. What it can do is state in advance that a retrieval it cannot vectorise is
        // scored the way this product scores when there is no embedder, and count how often that happened;
        // `selfIndex.embedDegraded` is the count and `S14` is the price of the path it falls back to.
        //
        // The `none` arm does not name the policy: it passes no `embed`, so `prime()` returns before any
        // call and there is nothing for the policy to govern.
        ...(productIndexEmbedded ? { onEmbedFailure: 'lexical' as const } : {}),
        k: armOptions.relevanceTopK,
        // §13.379. The arm names the weighting and the index is the only place the corpus exists, so this is
        // the only line where term specificity can enter a measurement at all. `flat` is passed explicitly
        // rather than omitted: the option's default is the same value, and an artifact whose configuration
        // line says `lexicalWeighting=flat` cannot be mistaken for one that predates the field.
        lexicalWeighting:
          armOptions.lexicalWeighting === 'idf' || armOptions.lexicalWeighting === 'bm25'
            ? armOptions.lexicalWeighting
            : 'flat',
        // `§236.216`. The other half of what this channel does with a term: the weighting prices it and the
        // analysis says what it is. Passed explicitly rather than omitted for the reason above -- an artifact
        // whose configuration line says `lexicalAnalysis=none` cannot be mistaken for one that predates the field.
        lexicalAnalysis: armOptions.lexicalAnalysis === 'english' ? 'english' : 'none',
        ...(rerank === undefined ? {} : { rerank }),
        // §13.115's two wire bounds, on the product path. Without them the product sends whole turns to the
        // endpoint: Zhipu rejects the **whole call** when one document exceeds 4,096 characters, and this
        // corpus carries turns up to 15,369, so the stage would degrade on a technicality and report
        // `fallbacks` where the registration calls that an assembly failure. The width bound is the same
        // rule one level up: the harness refuses an over-wide pool at construction, and a `self-index` arm
        // has no harness index to refuse it -- `48774999372` is the smoke that found this, a stage configured
        // on a product index that reported neither the pairs it scored nor the passages it clipped.
        ...(rerank === undefined || rerankBounds.maxDocumentChars === null
          ? {}
          : { rerankMaxDocumentChars: rerankBounds.maxDocumentChars }),
        ...(rerank === undefined || rerankBounds.maxDocuments === null
          ? {}
          : { rerankMaxDocuments: rerankBounds.maxDocuments }),
        // The plan travels only here: a `retrieval*` signal reads the same phrases through
        // `RelevanceCase.queries` above, and handing it a plan as well would issue the queries twice
        // and price one treatment as two.
        ...(expansionPlan === undefined ? {} : { queryPlan: expansionPlan }),
      }
    : undefined;
  if (selfIndexOptions !== undefined) {
    console.log(
      `Self index: the product ranks its own turns at k=${selfIndexOptions.k ?? 'default'}` +
        `${productIndexEmbedded ? ' over its lexical and vector channels' : ' over its lexical channel alone'}` +
        `, valuing a query term ${
          selfIndexOptions.lexicalWeighting === 'bm25'
            ? 'by BM25 at k1=1.2, b=0.75'
            : selfIndexOptions.lexicalWeighting === 'idf'
              ? 'by its inverse document frequency'
              : 'flat'
        }` +
        `, matching on ${selfIndexOptions.lexicalAnalysis === 'english' ? 'Porter stems' : 'surface words'}` +
        `${rerank === undefined ? '' : ', with the cross-encoder inside the product'}`,
    );
  }
  if (relevance !== null) {
    console.log(
      `Relevance index: ${relevance.scoredPairs} scored (question, turn) pairs over ` +
        `${relevance.questions} questions at topK=${relevance.topK}`,
    );
    // The stage's own line, because the artifact's counters are only trustworthy if the log and the
    // report agree -- and because `fallbacks > 0` is worth seeing before a 40-minute run finishes.
    if (relevance.rerank !== undefined) {
      const { calls, pairs, fallbacks, changed, clipped } = relevance.rerank;
      console.log(
        `Rerank census: ${calls} calls, ${pairs} pairs, ${fallbacks} fallback(s), ` +
          `${changed} question(s) reordered, ${clipped} passage(s) clipped`,
      );
    }
    // §13.257. The same rule for the restoration: its counts are what separates "the selection fired
    // on nothing" from "the selection never ran", and the three parameters beside them are what
    // separates this dispatch of the mechanism from the last one -- both publish
    // `relevanceSignal=retrieval-anchored`, and the artifact's config line carries the parameters
    // while this line carries what they produced.
    if (relevance.anchors !== undefined) {
      const { questions, anchors, restored, count, radius, decay } = relevance.anchors;
      console.log(
        `Anchor census: ${questions} question(s), ${anchors} anchor(s), ` +
          `${restored} restored turn(s) at count=${count} radius=${radius} decay=${decay}`,
      );
    }
  }
  // The identity and the census travel together into the artifact. Split, a report could name a model
  // it never consulted -- the ambiguity §13.115 registers as unreadable rather than negative.
  const rerankRecord = toRerankRecord(rerankIdentity, rerankBounds, relevance?.rerank);

  // §13.153's mechanism. One decision, read by the two places that need it -- the product's readers and the
  // artifact's feature line -- and stated once for the reason `reviewBareDecline` is derived in the arm
  // rather than here: two reads of the same field cannot disagree about whether the mechanism was on.
  const windowReorder = armOptions.queryExpansion === 'window';

  // §13.286.2. Resolved once, next to the option block it feeds, so the value the product receives and
  // the value the artifact reports come from the same read -- the defect was not that they disagreed
  // but that one of them was never consulted.
  //
  // The unit is NOT resolved here any more, and the deletion is the `units` pairing's price: the
  // treatment carries the arm-level name and `buildCortex` translates it per side, so a run that resolved
  // the forward here would put the feature's unit on the control side and publish a null for a comparison
  // in which nothing differed. The translation itself did not move -- `relevanceUnitOption` calls the same
  // table -- so a unit the table does not know still throws before a dataset is opened.
  const forwardedResolution = resolutionToForward(armOptions.resolution ?? 'raw');

  // The feature side's treatment, named once. `buildFeature` passes it through untouched and every
  // `buildPairBaseline` branch spreads it with one key rewritten, so the pair's difference is visible at
  // the branch and nowhere else. `forwardedResolution ?? 'raw'` rather than `armOptions.resolution`
  // because a name the table does not know has already thrown above, and the fallback states what the
  // absent value means instead of letting `undefined` travel into a union that has no such member.
  const armTreatment: ArmTreatment = {
    carry: armOptions.semanticCarry === true,
    clock: armOptions.sessionClock === 'on',
    resolution: forwardedResolution ?? 'raw',
    // `'route'` is the arm's own spelling for "no ask was named", and it arrives here as a string because
    // `cortex-eval` carries the ask as `string` (the dependency runs the other way) and validates it against
    // the product's list at parse time. The cast states what that validation already established.
    ask: armOptions.ask as TreatmentAsk,
    // The arm-level unit, not `forwardedUnit`: `turn` is the control the `units` pairing holds, and
    // `forwardedUnit` has already erased it to `undefined`. The cast states what `readRelevanceUnits`
    // established at parse time, and `relevanceUnitToForward` re-checks the table on every construction.
    units: armOptions.relevanceUnits as RelevanceUnits,
    // The second look's side of the pair. A `treatment` key rather than a read of `armOptions` inside
    // `buildCortex`, because it is now one of the axes `CORTEX_MEMORY_AB` flips: under `pairing=reader` this
    // same construction is asked for twice with one flag between the two sides, and a read of the parsed
    // option there would put the second look on both -- the `resolution` defect, nine rounds long.
    reader: armOptions.readerSearch === true,
    // The inline superseded rendering's side of the pair. The same argument as `reader`'s, one axis over:
    // `armOptions.supersededRendering` is a single process-wide value, so leaving `buildCortex` to read it
    // would put the rendering on **both** sides of `pairing=superseded` -- the `resolution` defect, which
    // cost nine rounds before the resolution pairing existed to expose it.
    //
    // `'off'` rather than `undefined` for the absent case, because this record is a statement about what a
    // side **is**: `undefined` says "the key was not passed", and `'off'` says "this side renders nothing
    // special", which is the control the treatment is measured against.
    superseded: armOptions.supersededRendering ?? 'off',
    // PREREGISTRATION-EXTRACTION.md §2's side of the pair. A `treatment` key rather than a read of
    // `armOptions` inside `buildCortex`, for the reason `reader` and `superseded` are: under
    // `pairing=extraction` this same construction is asked for twice with one key between the sides, and a
    // read of the parsed option there would print atoms on both -- the `resolution` defect, which cost nine
    // rounds before the pairing existed to expose it.
    extraction: armOptions.extraction !== undefined && armOptions.extraction !== 'none',
    // The review pass's side of the pair. A `treatment` key rather than a read of `armOptions` inside
    // `buildCortex`, for the reason `reader` and `superseded` are: under `pairing=review` the same
    // construction is asked for twice with one pass between the sides, and a read of the parsed option
    // there would put the supersession pass on both -- the `resolution` defect, one axis over.
    reviewPass: armOptions.reviewPass ?? 'none',
    // The per-turn cap's side of the pair. A `treatment` key rather than a read of `armOptions` inside
    // `buildCortex`, for the reason `reader` and `superseded` are: under `pairing=width` the same construction
    // is asked for twice with one cap between the sides, and a read of the parsed option there would render
    // both at the treatment width -- the `resolution` defect, one axis over. `undefined` is the arm's "no
    // cap" state, which the product resolves to its registered 400 on the two capped routes; `pairingViolation`
    // refuses that and 400 on the feature side because both make the pair two controls.
    maxTurnChars: armOptions.maxTurnChars,
    // Which question the extraction asks. A second key rather than part of the boolean, because the two
    // sides of `pairing=extraction` differ in *whether* the renderer runs, while `V2`'s dispatch differs in
    // *what it asks* -- and a variant spelled as `extraction: true` with a different prompt would let the
    // pairing's own guard pass for a treatment it does not administer.
    coverage:
      armOptions.extraction === 'atoms-coverage' || armOptions.extraction === 'atoms-alongside',
    // `atoms-alongside` asks the coverage question as its extractor and prints the body too: the label
    // decides both, so a pipeline built for one rendering can never report the other.
    alongside: armOptions.extraction === 'atoms-alongside',
    // PREREGISTRATION-Z4-LAZY-L2.md §3's side of the treatment. `readL2Summaries` validated the string at
    // parse time, so the cast states what is already established; `off` is the shipped state every archived
    // artifact was produced under.
    l2Summaries: (armOptions.l2Summaries ?? 'off') as 'off' | 'extractive' | 'model',
  };

  // PREREGISTRATION-EXTRACTION.md §2. The pipeline is built ONCE, outside every instance, and that is the cost
  // argument rather than a tidiness: the memo is keyed by `(text, promptVersion)` and the same corpus repeats
  // across the four repetitions, so one pipeline pays for one sentence once while a per-worker pipeline would
  // pay four times -- the bill §3 prices at 12-18 CNY for the pair.
  //
  // It is also why the census is handed to the arm as a reader (`extractionCensus`) instead of being read off
  // the feature: four instances share this one object, so a per-instance read would report the same counts four
  // times and the arm's own sum would quadruple the run's bill.
  //
  // `TriageProposer` and `prepareExtraction` rather than a spelling of the composition root, which no longer has
  // one: this entry point builds `CortexMemory` directly (it needs per-worker instances and per-option control
  // the root does not expose, and since §4 of the registration the root does not offer this option at all), so
  // it constructs the shipped four gates of `atom.ts`'s pipeline and the shipped prompt version through the
  // public seam rather than a copy of them.
  //
  // The template is chosen from the label rather than from a variable of its own, so the artifact's
  // `extraction=atoms-coverage` and the bytes the model was sent cannot disagree -- the failure
  // `arm-pairing.ts` calls the `resolution` defect, one axis over. `promptVersion` is read off the proposer
  // for the third time in the same spirit: the memo is keyed by `(text, promptVersion)`, so a pipeline that
  // defaulted to the triage version while a coverage proposer filled it would file two different questions
  // under one cache entry.
  const extractionProposer =
    armTreatment.extraction === true
      ? new TriageProposer({
          llm: featureLlm,
          template: armTreatment.coverage === true ? COVERAGE_TEMPLATE : TRIAGE_TEMPLATE,
        })
      : undefined;
  const extractionPipeline =
    extractionProposer === undefined
      ? undefined
      : prepareExtraction({
          propose: (text: string) => extractionProposer.propose(text),
          promptVersion: extractionProposer.promptVersion,
          printing: armTreatment.alongside ? 'append' : 'replace',
        });
  // The reader the arm takes, as a value rather than a `!` inside a closure: the arm validates the payload and
  // recomputes the share, so nothing here can make the meter disagree with the counts it is derived from.
  const extractionCensusReader =
    extractionPipeline === undefined
      ? undefined
      : (): ReturnType<ExtractionPipeline['census']> => extractionPipeline.census();

  // PREREGISTRATION-Z4-LAZY-L2.md §3. Built ONCE, outside every instance, for the reason the extraction
  // pipeline is: the memo keyed by session digest is the lazy saving across questions and repetitions, and
  // the census must have one writer rather than one per worker (the `41773546221` defect). The isolation
  // scope is one constant because a run is one deployment.
  const sceneNavigation: SceneNavigation | undefined =
    armTreatment.l2Summaries === 'off'
      ? undefined
      : createL2SceneNavigation({
          producer: armTreatment.l2Summaries,
          llm: featureLlm,
          model: resolveReaderIdentity(process.env).model,
          isolation: {
            userId: 'longmemeval',
            agentId: 'cortex-memory',
            sessionId: 'longmemeval-s',
          },
          // The pre-registered dispatch's own quota (PREREGISTRATION-Z4-LAZY-L2.md Z4-E-b: total guard
          // spend <= 90 CNY). The library's standalone defaults (5,000 calls / 40 CNY) price a scoped
          // MR-only pass, not the full 500-question roster whose deduplicated touch count is 10,316; this
          // call ceiling leaves headroom above that count so a ceiling refusal marks a real breach rather
          // than stopping the last questions of a valid run.
          maxCalls: 13_000,
          maxCostCny: 90,
        });

  // The two readers the product asks for. Absent unless the run named it, so a dispatch of any other
  // configuration hands the product nothing it could reorder by.
  //
  // `EXTENDED_ENGINE_OPTIONS` rather than the default engine options, because the language the profile
  // was derived under is the extended one (the same options `answerTemporal`'s own reach was measured
  // with); the default profile would leave a third of the period families unresolved and the mechanism
  // would then be administered on a population nobody registered.
  const windowOrdering: WindowOrdering | undefined = windowReorder
    ? {
        dateOf: (content: string) => readTurnStamp(content)?.date,
        // `?? undefined` rather than a fallback range: `resolveTimeRange` answers `null` for a
        // question that names no period, and substituting the corpus span would promote the whole
        // delivered list -- a permutation that moves nothing while reporting that it fired.
        windowOf: (question: string, questionDate: string | undefined) =>
          questionDate === undefined
            ? undefined
            : (resolveTimeRange(question, questionDate, EXTENDED_ENGINE_OPTIONS) ?? undefined),
      }
    : undefined;

  // One instance per worker, for the reason the pool states: the optional accessors that carry a
  // question's prompt, evidence and raw output are single slots, and a shared instance under
  // concurrency attributes one question's prompt to another without throwing. Every value the
  // factory closes over is either immutable or shared on purpose (the answer cache, the embedding
  // client, the relevance table).
  // One treatment, one argument, because `CORTEX_MEMORY_AB` puts ONE key of it between the two sides
  // and every other key must be equal on both. Reading any of them from `armOptions` inside the literal
  // would build the treatment on both sides of the pair that is measuring it, and the artifact would
  // then publish a null delta for a comparison in which nothing differed -- the exact failure the
  // carry's own argument records six rounds of.
  //
  // An object rather than positional booleans, and the change is not cosmetic: with `(carry, clock)` the
  // claim "each branch flips exactly one argument" could only be asserted by string-comparing two whole
  // lines, and a third flag made those lines unreadable at exactly the point where a two-key typo would
  // publish a two-flag delta under a one-flag artifact. `{ ...armTreatment, carry: false }` states the
  // claim in its syntax: the second key cannot change without being written down.
  const buildCortex = (treatment: ArmTreatment): CortexMemory =>
    new CortexMemory({
      // Decorated only when the run restores (§13.274). `featureLlm` IS `llm` otherwise, so an
      // ordinary run constructs the identical object it always did.
      llm: featureLlm,
      // Hoisted out of the object literal so every worker's instance agrees: `now` participates in
      // the gate's decay arithmetic, and two instances built milliseconds apart would make the
      // workers disagree about the clock rather than about the questions.
      now: builtAt,
      gate: {
        threshold: armOptions.threshold,
        retrievalThreshold: armOptions.retrievalThreshold,
        sessionBudget: armOptions.sessionBudget,
        sourceTrust: armOptions.sourceTrust,
        // Spread conditionally rather than passing `undefined`. The distinction is
        // the config type's own rule (`bench-arm-options.ts`): an always-present key
        // holding `undefined` reads as "configured" to a `!== undefined` check, and
        // `admission.ts` uses exactly that check to decide whether the callback ran.
        ...(armOptions.confidenceSignal === 'length'
          ? { confidenceFor: confidenceFromLength }
          : {}),
      },
      name: 'cortex-memory',
      // §12.5's single variable, spread conditionally for the same reason as
      // `confidenceFor` above: an always-present key holding `undefined` reads as
      // "configured" to a `!== undefined` check, and `memory.ts` uses exactly that check
      // to decide whether to substitute the contract. The baseline contract is expressed
      // by NOT passing the key, so a run that does not name one reproduces the previous
      // prompt byte for byte.
      //
      // The cast is at this boundary rather than on the option's type. `cortex-eval` carries
      // the contract as `string` because it cannot import this package's union (the
      // dependency runs the other way), and it validates the string against the product's
      // own list at parse time -- `readPromptContract` throws on anything unrecognised. So by
      // the time execution reaches here the value IS one of the union's members, and the
      // assertion states that rather than re-checking it. Widening the option to `string`
      // would move the check to a place with no validation behind it.
      ...(armOptions.promptContract === 'abstention'
        ? {}
        : { promptContract: armOptions.promptContract as PromptContract }),
      // §13's single variable, on its own axis and spread conditionally for the same
      // reason: `route` IS the shipped behaviour and is expressed by NOT passing the key,
      // so a run that does not name an ask reproduces the previous prompt byte for byte.
      // Passing `'route'` explicitly would read as "configured" to the `!== undefined`
      // check in `#promptOptions` and take a different branch to the same result -- which
      // is harmless today and is exactly the kind of harmless-until-it-is-not that the
      // conditional spreads above exist to avoid.
      //
      // `treatment.ask` rather than `armOptions.ask`, for the reason `treatment.clock` gives one
      // spread down: under `CORTEX_MEMORY_AB=ask` this same construction is asked for twice with one
      // block between the two sides, and a read of the parsed option here would ask the control with
      // the treatment's block -- which is a zero delta reported for a comparison that never had a
      // control.
      //
      // The cast is unnecessary now that the treatment is typed: `TreatmentAsk` is `EvidenceAsk |
      // 'route'` and the spread has already excluded `'route'`, so the value IS one of the union's
      // members by construction rather than by assertion.
      ...(treatment.ask === 'route' ? {} : { ask: treatment.ask }),
      // §13.352. The related-statements block. Spread conditionally for the reason every option above
      // is: `false` IS the shipped behaviour and is expressed by NOT passing the key, so a run that
      // does not name it reproduces the previous prompt byte for byte -- which `conflict-reach.test.ts`
      // asserts on all six routes rather than assuming.
      ...(armOptions.conflicts === true ? { conflicts: true } : {}),
      // The second look (§`readerSearch`). Spread conditionally for the reason every option above is:
      // absent IS the shipped behaviour and is expressed by NOT passing the key, so a run that names nothing
      // reproduces every archived prompt byte for byte.
      //
      // `treatment.reader` rather than `armOptions.readerSearch`, for the reason `treatment.clock` gives one
      // spread down: this IS now one of the axes `CORTEX_MEMORY_AB` flips (`pairing=reader`), so a read of
      // the parsed option here would put the stage on both sides of its own instrument. Until the pairing
      // existed, the sentence in this comment claimed the opposite -- "no second side to disagree with" --
      // and it was true only because there was no way to ask the question.
      //
      // The guard that the ranking can serve it is `assertReaderSearchReachesRanking` below, and the receipt
      // is `assertReaderSearchReached` in `bench-memory-arm.ts` -- a stage that consults the model, spends
      // nothing on retrieval and reports a treatment is the §10.10 shape this repository has paid for three
      // times.
      ...(treatment.reader ? { readerSearch: DEFAULT_READER_SEARCH } : {}),
      // §13.386. The boundary clock. Spread conditionally for the reason `conflicts` is: `off` IS the
      // shipped behaviour and is expressed by NOT passing the key, so a run that names nothing reproduces
      // every archived prompt byte for byte -- which `turn-clock.test.ts` asserts on the rendering side and
      // this line is what makes the arm able to administer the treatment at all. Without it the mechanism
      // exists, is documented and is measured by nobody, which is the failure `semanticCarry` cost six
      // rounds to.
      //
      // The `treatment.clock` key, not `armOptions.sessionClock`, for the reason `treatment.carry` gives
      // one spread down: under `CORTEX_MEMORY_AB=clock` this same construction is asked for twice with one
      // flag between the two sides, and a read of the parsed option here would put the clock on both.
      ...(treatment.clock ? { sessionClock: true } : {}),
      // §18. The inline superseded rendering, spread conditionally for the reason `conflicts` is: `off`
      // IS the shipped behaviour and is expressed by NOT passing the key, so a run that does not name a
      // rendering reproduces every archived prompt byte for byte. The cast is at this boundary for the
      // reason `promptContract`'s is: `cortex-eval` carries the value as `string` because the dependency
      // runs the other way, and `readSuperseded` validates it against the arm's own list at parse time,
      // throwing on anything unrecognised -- so by the time execution reaches here the value IS one of
      // the union's members, and the assertion states that rather than re-checking it.
      //
      // `treatment.superseded` rather than `armOptions.supersededRendering`, for the reason
      // `treatment.clock` gives two spreads up: this is now one of the axes `CORTEX_MEMORY_AB` flips
      // (`pairing=superseded`), and a read of the parsed option here would put the rendering on **both**
      // sides of its own instrument -- a zero delta for a comparison that never had a control. The comment
      // this replaces said "no second side to disagree with", which was true only while there was no way to
      // ask the question; `reader`'s argument one axis over says the same thing and has the same history.
      ...(treatment.superseded === 'off'
        ? {}
        : { supersededRendering: treatment.superseded as SupersededRendering }),
      // PREREGISTRATION-EXTRACTION.md §2. `treatment.extraction` rather than `armOptions.extraction`, for the
      // reason `treatment.superseded` gives one spread up: this is one of the axes `CORTEX_MEMORY_AB` flips
      // (`pairing=extraction`), and a read of the parsed option here would print atoms on both sides of its own
      // instrument -- a zero delta and a smaller bill charged to a comparison that never had a control.
      //
      // Absent IS the shipped behaviour and is expressed by NOT passing the key, so a run that names nothing
      // reproduces every archived prompt byte for byte. The pipeline itself is built once above and shared:
      // this is the object that makes the memo survive the repetition boundary, and therefore the whole of
      // §3's cost claim.
      ...(treatment.extraction && extractionPipeline !== undefined
        ? { extraction: extractionPipeline }
        : {}),
      // PREREGISTRATION-Z4-LAZY-L2.md §3. The scene navigation block, spread conditionally for the reason
      // every treatment above is: absent is the shipped prompt byte for byte, and `treatment.l2Summaries`
      // rather than `armOptions` so a paired run cannot put the block on both sides.
      ...(treatment.l2Summaries !== 'off' && sceneNavigation !== undefined
        ? { l2Summaries: sceneNavigation }
        : {}),
      // §E6. The semantic layer's carry switch, and the option whose absence is why six rounds recorded
      // "E6 is `unrun`" as though the obstacle were a dispatch: the treatment had no on-switch in any
      // measurement this project can run, so `deltaQuestions` would have been `0` for the same reason a
      // control is `0`. Spread conditionally like every other treatment here -- absent is the shipped
      // configuration every archived artifact was produced under -- and projected into the artifact's config
      // so a run that did not administer it cannot be read as one that administered it and saw nothing.
      //
      // A key rather than `armOptions.semanticCarry`, because under `CORTEX_MEMORY_AB=carry` the SAME
      // construction is asked for twice with one flag between them: the feature side carries
      // (`armOptions.semanticCarry`, which the workflow sets) and the baseline side is the same system
      // with this line's expression false. Reading the parsed option here instead would build the
      // treatment on both sides, and the delta would be zero with a census of zero -- a null result
      // reported for a comparison that never happened.
      ...(treatment.carry ? { semanticCarry: true } : {}),
      // §7.2's third rendering channel. Spread conditionally for the reason every treatment above is, and
      // **inside** the pair rather than beside it: the product's renderer refuses to print an interval unless
      // the carry is on, so a `factTimeline: true` on the control side would be an option the product silently
      // ignores -- and an artifact recording it would describe a treatment that could not have been administered.
      // The preflight below makes that combination a refused dispatch rather than a silent one.
      ...(treatment.carry && armOptions.factTimeline === true ? { factTimeline: true } : {}),
      // §7.2's edge interval. Spread conditionally inside the pair for the same reason: the product
      // renderer returns nothing unless the carry is on, so an `edgeTimeline: true` on the control side
      // would be an option the product silently ignores while the artifact described a treatment that
      // could not have been administered. The preflight below refuses that combination before the call.
      ...(treatment.carry && armOptions.edgeTimeline === true ? { edgeTimeline: true } : {}),
      // §13.94's second consultation. `none` IS the shipped behaviour and is expressed by NOT passing
      // the key, for the reason every other conditional spread here is: every archived artifact was
      // produced without a pass, and a present-but-inert key would make the option indistinguishable
      // from a configured one to a `!== undefined` check.
      // `bare` is a value of `reviewPass` at the dispatch boundary but not a member of the product's `ReviewPass`
      // union: it is a different treatment, not a different pass over the same reply. Excluded here so the cast below
      // cannot smuggle it into a field the product would interpret as `recover`. Read from `treatment` rather than
      // `armOptions` for the reason every treatment above is: `pairing=review` puts one pass on each side.
      ...(treatment.reviewPass === 'none' || treatment.reviewPass === 'bare'
        ? {}
        : { reviewPass: treatment.reviewPass as ReviewPass }),
      // Same conditional shape as `reviewPass`: absent is the shipped behaviour, and a present-but-false key would
      // make "the control ran" indistinguishable from "the switch was configured off" to a `!== undefined` check.
      ...(armOptions.reviewBareDecline === true ? { reviewBareDecline: true } : {}),
      // §13.334. Same conditional shape and the same reason: `off` is the shipped behaviour every archived artifact
      // was produced under, so a present-but-off key would make "the control ran" indistinguishable from "the
      // treatment was configured to off" to the `!== undefined` check the census accessor performs. The cast is at
      // this boundary for the reason `reviewPass` above states: the arm carries the value as a string because the
      // dependency runs the other way, and `readReplyRepair` has already rejected anything outside the union.
      ...(armOptions.replyRepair === undefined || armOptions.replyRepair === 'off'
        ? {}
        : { replyRepair: armOptions.replyRepair as ReplyRepair }),
      // §13.197.4's knob, spread conditionally like every other treatment here: absent is the shipped
      // configuration every archived artifact was produced under, and a present-but-empty map would
      // read as configured to the `!== undefined` check `#readerFor` performs while resolving no route
      // at all -- an artifact then claiming a treatment the product never administered.
      ...(featureReaderByRoute === undefined ? {} : { readerByRoute: featureReaderByRoute }),
      // §13.153. Same conditional shape and for the same reason: absent is the shipped behaviour, and a
      // present-but-empty reader pair would read as configured to a `!== undefined` check while resolving
      // no window at all -- an artifact then claiming a treatment the product never administered.
      ...(windowOrdering === undefined ? {} : { windowOrdering }),
      // §13.101's sample count. `none` IS one consultation and is expressed by NOT passing the key, for
      // the reason every conditional spread here is: every archived artifact was produced with one
      // consultation, and a present-but-inert key would make the option indistinguishable from a
      // configured one to a `!== undefined` check. The cast is at this boundary because the arm carries
      // the count as a string so the artifact can spell `none`, and `readSelfConsistency` has already
      // rejected anything that is not one of the two names.
      ...(armOptions.selfConsistency === 'none' || armOptions.selfConsistency === undefined
        ? {}
        : { selfConsistency: Number(armOptions.selfConsistency) }),
      // §13.17's single variable, spread conditionally for the same reason as the two
      // above: `none` IS the shipped behaviour (the budget buys the first turns that
      // arrived) and is expressed by NOT passing the key, so a run that names no signal
      // reproduces the previous prompt byte for byte. `relevance.index`'s lookup is a
      // plain table read, so extracting it from its object does not lose a receiver.
      ...(relevance === null ? {} : { relevanceFor: relevance.relevanceFor }),
      // `self-index`. Spread only when the run asked for it, for the reason every conditional spread in
      // this constructor is: absent is the shipped behaviour (the harness's ranking, or arrival order),
      // which is what every archived artifact was produced under. The two keys cannot both arrive --
      // `#relevanceFor` returns `relevanceFor` first, and `buildsProductIndex` is the same decision the
      // relevance index above is built on -- but if they ever did, the product would rank with the
      // override and the artifact would name a signal that did not run.
      ...(selfIndexOptions === undefined ? {} : { index: selfIndexOptions }),
      // §13.27's single variable, spread conditionally for the reason `relevanceFor` above
      // is: `turn` IS the shipped behaviour (the budget buys individual turns wherever they
      // score highest) and is expressed by NOT passing the key, so a run that names no unit
      // reproduces the previous prompt byte for byte. Read from the TREATMENT rather than from
      // `armOptions`, because that is what makes the `units` pair possible: both sides are built by
      // this one constructor, and a value read from the dispatch here would put the feature's unit on
      // the control side and publish a null for a comparison in which nothing differed.
      ...relevanceUnitOption(treatment.units),
      // §13.67's single variable, spread conditionally for the reason the three above are:
      // no cap IS the shipped behaviour and is expressed by NOT passing the key, so a run that
      // names no cap reproduces the previous prompt byte for byte. This is the one line in the
      // chain that no test reaches -- `bench/**` is excluded from coverage as an entry point --
      // which is why the same value is echoed in the log line below and projected into the
      // artifact's config: a spread deleted here would leave the run's own log and its own
      // config claiming a treatment the prompt never received.
      //
      // `treatment.maxTurnChars` rather than `armOptions.maxTurnChars`, for the reason `reader` and
      // `superseded` give: under `pairing=width` this same construction is asked for twice with one cap
      // between the sides, and a read of the parsed option here would render the control at the treatment
      // width and publish a null for a comparison that never differed. The `width` pairing's control branch
      // writes `400` into this same field, so both sides take the same conditional spread.
      ...(treatment.maxTurnChars === undefined ? {} : { maxTurnChars: treatment.maxTurnChars }),
      // §13.187.6D's mark. Spread only when named, for the reason every conditional spread in this
      // constructor is: `none` IS the historical rendering and is expressed by NOT passing the key,
      // so a run that names no marker reproduces every archived capped prompt byte for byte. The
      // cast is at this boundary because `cortex-eval` carries the name as a `string` (it cannot
      // import this package's union) and validates it against its own copy at parse time -- which is
      // why `readTurnCutMarker` throws on anything unrecognised and `assertMarkerNeedsCap` refuses
      // it without a cap.
      ...(armOptions.turnCutMarker === 'ellipsis' ? { turnCutMarker: 'ellipsis' as const } : {}),
      // §14.143's window. Spread only when named, for the reason every conditional spread in this
      // constructor is: the head IS the historical rendering and is expressed by NOT passing the key, so a
      // run that names no window reproduces every archived capped prompt byte for byte. The cast is at this
      // boundary because `cortex-eval` carries the name as a `string` and validates it against its own copy
      // at parse time, and the product refuses `match` without a cap -- which is why the two spreads are
      // adjacent rather than one field: the window without the width is a render option that cannot act.
      ...(armOptions.turnWindow === 'match' ? { turnWindow: 'match' as const } : {}),
      // §14.133.2's form list, and since `45543010618` **always spelled**, because the product's default
      // moved and an omitted key no longer means `raw`.
      //
      // What this line used to say was that `raw` is "expressed by not passing the key so the control
      // reproduces every archived prompt byte for byte". That was true while the class read an absent field
      // as the head cut. It is now false: `assembleMemory` resolves the registered arm, and the class's own
      // absent-means-raw is below the composition root this bench builds through (`buildCortex` passes the
      // option explicitly). A run that left the key out would therefore render **layered** on the side whose
      // artifact says `resolution=raw` -- the exact shape this file exists to prevent, one field over: the
      // configuration line and the prompt disagreeing about which arm was administered.
      //
      // `treatment.resolution` rather than `forwardedResolution`, for the reason the pair is one flag: the
      // control side renders the registered form in the same job, and reading the parsed option would render
      // both sides layered. The table at the top of this file still validates the NAME once per process.
      resolution: treatment.resolution,
      // §13.81's budget. Absent means the product's 24,000, which is what every archived run used; a
      // number raises the room without touching a single turn, which is the only lever §13.80 left.
      ...(armOptions.maxPromptChars === undefined
        ? {}
        : { maxPromptChars: armOptions.maxPromptChars }),
      // §13.239's redistribution. The cast is at this boundary for the reason the reach's is: the
      // arm carries the route names as `string` because it cannot import this package's union, and
      // validates every one of them against its own copy at parse time, so what arrives here is a
      // checked fact rather than a widened option.
      ...(armOptions.maxPromptCharsByRoute === undefined
        ? {}
        : {
            maxPromptCharsByRoute: armOptions.maxPromptCharsByRoute as Partial<
              Record<TurnCapRoute, number>
            >,
          }),
      // §14.126's per-question budget. Spread only when named, for the reason every conditional spread in
      // this constructor is: an absent plan is the route's room, which is what every archived run used.
      // The annotation is the boundary check -- `cortex-eval` carries a structural copy of this type
      // because it cannot import the package, so a field renamed on either side stops this file building
      // rather than reaching the product as an unused property.
      ...(armOptions.widthPlan === undefined
        ? {}
        : { widthPlan: armOptions.widthPlan as WidthPlanOptions }),
      // §13.73's reach, passed beside the width and for the same reason. `undefined` on the arm's
      // side means every route, which is what §13.68 shipped; an explicit six-route list is the same
      // state reached by a different path, and the product treats both as "reaches everything". The
      // cast is at this boundary because `cortex-eval` carries the names as `string` -- it cannot
      // import this package's union -- and validates them against its own copy at parse time.
      ...(armOptions.maxTurnCharsRoutes === undefined
        ? {}
        : { maxTurnCharsRoutes: armOptions.maxTurnCharsRoutes as readonly TurnCapRoute[] }),
      // §13.83's filter. The classifier is passed with the roles rather than beside them, because
      // a role filter without one is refused by the product: the arm knows this dataset's prefix
      // and the product does not, which is the boundary the option exists to keep. Both reach and
      // classifier travel only when a filter was named, so an unfiltered run's options are
      // byte-identical to the previous run's.
      ...(armOptions.evidenceRoles === undefined
        ? {}
        : {
            evidenceRoles: armOptions.evidenceRoles,
            roleOf: roleOfTurn,
            ...(armOptions.evidenceRolesRoutes === undefined
              ? {}
              : { evidenceRolesRoutes: armOptions.evidenceRolesRoutes as readonly TurnCapRoute[] }),
          }),
    });

  // §E6's second half: WHICH two systems these sides are.
  //
  // `reference` is the registered pair -- the reference pipeline against the cognitive one -- and it is
  // what an unset variable means, so every archived artifact stays the run it was. `carry` puts the same
  // cognitive system on both sides with one flag between them, which is `S12`'s instrument and the only
  // pair whose delta is the semantic layer's carry rather than two systems' difference. `clock` is the
  // same instrument one flag over: the same system twice with the boundary clock off against on.
  // `units` is the same instrument on the evidence unit: the same system twice with the registered `turn`
  // selection on the control side, which is the pair `PREREG-TURN-FILL.md` describes and had no way to
  // dispatch before this branch existed.
  //
  // Built here rather than as two literals so the two sides cannot drift: `buildCortex` is one
  // construction, and the two flags that a pairing can split are its arguments. A second literal for the
  // control would be a second definition of the arm's 26 options, and the two would agree until one of
  // them was edited.
  const pairing = readArmPairing(process.env['CORTEX_MEMORY_AB']);
  if (armOptions.edgeTimeline === true && armOptions.semanticCarry !== true) {
    // §7.2's edge-interval preflight, checked before the pairing rule for the same reason as the
    // value timeline above: the product renderer returns nothing without the carry, so this would
    // publish a treatment that never executed.
    throw new Error(
      'CORTEX_MEMORY_EDGE_TIMELINE=1 renders the interval each relation held, and the product only ' +
        'renders it when the carry is on: set both CORTEX_MEMORY_EDGE_TIMELINE=1 and ' +
        'CORTEX_MEMORY_SEMANTIC_CARRY=1 (with CORTEX_MEMORY_AB=carry). Without the carry there is no ' +
        'relation to date, so the run would publish a treatment that never executed.',
    );
  }
  if (armOptions.factTimeline === true && armOptions.semanticCarry !== true) {
    // §7.2's preflight, checked BEFORE the pairing rule below so one dispatch names every variable it is
    // missing. The product's renderer opens with `if (this.#options.semanticCarry !== true) return []`, so this
    // combination is not a weaker treatment -- it is no treatment, recorded as one. The alternative reading is
    // worse: a delta of zero with `factTimeline: true` on the artifact, which is a published claim that the
    // interval was administered and reached nothing.
    throw new Error(
      'CORTEX_MEMORY_FACT_TIMELINE=1 renders the interval a served fact held, and the product only renders it ' +
        'when the carry is on: set both CORTEX_MEMORY_FACT_TIMELINE=1 and CORTEX_MEMORY_SEMANTIC_CARRY=1 ' +
        '(with CORTEX_MEMORY_AB=carry). Without the carry there is no fact to date, so the run would publish ' +
        'a treatment that never executed.',
    );
  }
  // The five pairing refusals are `arm-pairing.ts`'s `pairingViolation`, and the move is not cosmetic.
  // They were four `if (...) throw` blocks here for three rounds, in a function that opens a dataset and a
  // worker pool before it can be called -- so **not one of them had a test**, and the ladder of identical
  // refusals was carried by prose. Returning the message makes each rung a value a test asserts.
  const violation = pairingViolation(pairing, armTreatment);
  if (violation !== null) throw new Error(violation);
  const buildFeature = (): CortexMemory => buildCortex(armTreatment);
  // The control side, as a function of which key this pairing splits. Each branch spreads the feature's
  // treatment and rewrites EXACTLY one key, which is the property that makes the delta attributable: under
  // `carry` both sides carry the clock and the form the dispatch asked for, under `clock` both carry the
  // same `semanticCarry`, under `resolution` both carry the same two switches, and under `ask` both carry
  // the same rendering. Written as a switch over the pairing rather than as a chain of ternaries so that
  // adding a pairing is a compile error here rather than a silent fall-through to the reference baseline --
  // which would publish a two-system delta under a one-flag artifact.
  const buildPairBaseline = (): MemorySystem => {
    switch (pairing) {
      case 'carry':
        return buildCortex({ ...armTreatment, carry: false });
      case 'clock':
        return buildCortex({ ...armTreatment, clock: false });
      case 'resolution':
        return buildCortex({ ...armTreatment, resolution: 'raw' });
      case 'ask':
        // `'route'`, not `REGISTERED_ARM.ask`: the control of this instrument is the **reference block**,
        // which is the configuration every artifact published before `§13.291` was produced under and the
        // one the adoption was priced against (93.50% against 91.70%). Reading the shipped arm here would
        // make the pairing's control move whenever the product adopted a new ask, so a reading taken today
        // and one taken after the next adoption would be deltas against two different controls -- and the
        // register would have no way to say so.
        return buildCortex({ ...armTreatment, ask: 'route' });
      case 'reference':
        return buildBaseline();
      case 'reader':
        // The control is the **absence** of the option, which is what `buildCortex` already does when
        // `treatment.reader` is false -- so this branch flips one boolean and the construction stays one
        // construction. It is not `buildBaseline()`: the registered pair compares two systems, and
        // `PREREGISTRATION-MULTI-STEP.md` §3's comparison is one flag of one system. Reading it as the
        // reference pair is how the delta would have been charged to the second look while belonging to the
        // cognitive layer's whole difference from the reference pipeline.
        return buildCortex({ ...armTreatment, reader: false });
      case 'units':
        // The one key whose control is a **named** value rather than an absent or `false` one. `turn` is a
        // member of the product's union and the arm forwards it by NOT passing the key, so the control is
        // spelled as the name here and translated by the same `relevanceUnitOption` the feature side takes
        // -- which is what makes this branch one key and not a second construction. The name is a literal
        // rather than the registered value for the reason `ask`'s `'route'` is: the control is the
        // configuration the 93.40% reading was produced under, and it must not move when the product adopts.
        return buildCortex({ ...armTreatment, units: 'turn' });
      case 'superseded':
        // The control is `'off'`, which is both the shipped default and a **named** value rather than an
        // absent key -- so this branch writes it rather than relying on the conditional spread in
        // `buildCortex` to express it. The difference matters for the artifact rather than for the prompt:
        // `memoryArmConfig` records `supersededRendering: 'off'` on both sides of a `reference` pair, and a
        // `superseded` pair that left the key undefined would record the same field two different ways
        // depending on which branch built the instance.
        return buildCortex({ ...armTreatment, superseded: 'off' });
      case 'width':
        // The one key whose control is the registered **width** rather than an absent or `false` one. `400`
        // is a literal for the reason `ask`'s `'route'` and `units`'s `'turn'` are: the control is the
        // configuration every archived artifact was produced under, and it must not move when the product
        // adopts a wider default. Both sides keep the same `maxTurnCharsRoutes`, marker and window through
        // the spread, so the pair differs in the cap and nothing else.
        return buildCortex({ ...armTreatment, maxTurnChars: 400 });
      case 'review':
        // The control is the shipped `bare` pass, named explicitly for the reason `superseded`'s `'off'`
        // is: the artifact has to say what the control side **is** rather than leave the key absent.
        // `reviewBareDecline` stays true on both sides through the spread, so the pair differs in one key.
        return buildCortex({ ...armTreatment, reviewPass: 'bare' });
      case 'extraction':
        // The control is the **absence** of the pipeline, which `buildCortex` already expresses when
        // `treatment.extraction` is false -- so this branch flips one boolean and the construction stays one
        // construction. Not `buildBaseline()`: the registered pair compares two systems, and
        // `PREREGISTRATION-EXTRACTION.md` §2's comparison is one mechanism of one system. Reading it as the
        // reference pair is how a gain would be charged to extraction while belonging to the cognitive
        // layer's whole difference from the reference pipeline -- the same mistake `reader` and `superseded`
        // document above.
        // `coverage: false` beside it: the control asks no question at all, and a record that kept `true` there
        // would say the baseline side was dispatched for a prompt it never sent.
        return buildCortex({
          ...armTreatment,
          extraction: false,
          coverage: false,
          alongside: false,
        });
    }
  };

  // Workers in flight (§14.22). The first worker reuses the instances just built rather than
  // constructing a second pair, so a serial run is byte-identical to what it always was and a
  // concurrent one differs only in how many questions are open at once.
  //
  // §13.244: built through `createAblationPool` rather than as an object literal, because a literal
  // factory could not be enumerated and the arm's censuses are per-instance state. The literal this
  // replaces was `worker === 0 ? feature0 : buildFeature()`, so workers 1..n-1 got a **fresh instance
  // per pass**: the set of instances a run answered through was a function of (worker, pass) and no
  // reader could have listed it, which is how `41773546221` published a census covering a quarter of
  // its questions while every other field in the artifact agreed with itself.
  const baseline0 = buildPairBaseline();
  const feature0 = buildFeature();
  const workers = readWorkers(process.env);
  const pool =
    workers === 1
      ? undefined
      : createAblationPool({
          workers,
          first: { baseline: baseline0, feature: feature0 },
          baselineFor: () => buildPairBaseline(),
          featureFor: () => buildFeature(),
        });

  // Stated before the numbers, not after. Every figure below is conditioned on this
  // configuration, and `threshold=0` (gates open) and a near-1 threshold produce two
  // artifacts that look identical and mean opposite things.
  //
  // Both thresholds are printed for the same reason, and run `37094200823` is why.
  // That run logged `threshold=0` and published a `6.40%` accuracy with a `95.40%`
  // abstention rate; the line described the admission gate correctly and said
  // nothing about the retrieval decision, which did not exist. A reader with the
  // log alone had no way to see that, so the log must name the second gate now
  // that there is one.
  //
  // `sourceTrust` is on the line because it is the ceiling the thresholds are compared
  // against, and at its `0.5` default the reachable interval is `[0, 0.5]` -- so the
  // same `retrievalThreshold=0.25` means "the gate opens" under the default and "the
  // gate is near its midpoint" under a raised ceiling. `37110579101` reproduced
  // `37094200823`'s number to the digit and neither log named the ceiling.
  //
  // `confidenceSignal` is on the line because it is the other half of the same
  // question, and §49 is what separated them: raising the ceiling makes the gate
  // REACHABLE, and only per-turn confidence makes it DISCRIMINATING. A log naming
  // the ceiling alone therefore still cannot say whether a `retrievalThreshold`
  // in the reachable range had anything to cut -- which is precisely the reading
  // §10.10 had to retract.
  console.log(
    `cortex-memory gate: threshold=${armOptions.threshold}, ` +
      `retrievalThreshold=${armOptions.retrievalThreshold}, ` +
      `sessionBudget=${Number.isFinite(armOptions.sessionBudget) ? armOptions.sessionBudget : 'unbounded'}, ` +
      `sourceTrust=${armOptions.sourceTrust}, ` +
      `confidenceSignal=${armOptions.confidenceSignal}, ` +
      // On the same line and for the same reason as the rest: it is a prompt input that
      // changes what every number below means. §13 dispatches the ask change to the
      // routes that carry the loss, and a reader with the log alone has to be able to
      // tell an ask change from a gate change.
      `ask=${armOptions.ask}, ` +
      // On the same line for the same reason, and it is the variable §13.16 left open:
      // every other input to the prompt has been measured, and whether the budget buys
      // the turns that matter has not. A reader comparing this run against
      // `38142407062` needs both halves -- the signal and the width it was built at --
      // because `retrieval` at a width of `8` and at `64` are different experiments.
      `relevanceSignal=${armOptions.relevanceSignal}` +
      (armOptions.relevanceSignal === 'none' ? '' : `, relevanceTopK=${armOptions.relevanceTopK}`) +
      // Printed under the same rule as the width: the unit is a property of the ranking the
      // budget was spent by, and with no signal there is no ranking for it to describe.
      (armOptions.relevanceSignal === 'none'
        ? ''
        : `, relevanceUnits=${armOptions.relevanceUnits}`) +
      // Printed on every run, unlike the width and the unit: this one is a property of the
      // evidence section rather than of a ranking, so `none` is a fact about the prompt. It
      // is also the log's only record of the one spread in this file that no test covers.
      `, maxTurnChars=${armOptions.maxTurnChars ?? 'none'}` +
      // Printed on every run beside the width it modifies, and for the same reason: the marker is
      // a fact about the evidence section (`none` = the cut stays silent), and it is the only place
      // the log and the artifact config can be compared against the prompt that was rendered.
      `, turnCutMarker=${armOptions.turnCutMarker ?? 'none'}` +
      // §E6. Printed on every run, unlike the two ranking properties above, because `false` is a fact about the
      // run rather than a missing field -- and because this is the one treatment whose reading can be `0` while
      // it is on. The artifact carries the reach beside this value; the log carries the value alone, which is
      // enough to answer the question an operator asks a scrollback: did my dispatch turn it on?
      `, semanticCarry=${armOptions.semanticCarry === true}` +
      // §7.2. On the same line as the carry, and as the requested value for the reason the config entry above
      // gives: the question an operator asks a scrollback is "did my dispatch turn it on", and the answer is the
      // same number the artifact records.
      `, factTimeline=${armOptions.factTimeline === true}` +
      `, edgeTimeline=${armOptions.edgeTimeline === true}` +
      // §E6's other two facts, on the same line because they decide what the number above MEANS. `ab`
      // names the pair: under `carry` the baseline is the same cognitive system with this flag off, so
      // `semanticCarry=true` describes the treatment side and the control is implied rather than
      // printed. `windows` names the population: `semanticCarry=true` on one window per corpus is a
      // treatment that cannot reach anything, and a reader comparing two logs needs to see which one
      // multiplied the population before comparing a delta across them.
      `, ab=${pairing}` +
      `, windows=${windows}` +
      // Beside the marker for the reason the marker sits beside the width: the two describe the same cut,
      // `head` is the archived state, and a run whose window was dropped somewhere between the dispatch and
      // the renderer is visible here and nowhere else in the log.
      `, turnWindow=${armOptions.turnWindow ?? 'head'}` +
      `, resolution=${armOptions.resolution ?? 'raw'}` +
      `, maxPromptChars=${armOptions.maxPromptChars ?? 'default'}` +
      // §14.126's plan, on the same line as the room it replaces, because a reader comparing a wall clock
      // and a bill needs both: the room says what the route was allowed and the plan says what the
      // question was worth. `none` is the archived state and is printed rather than omitted for the
      // reason `maxTurnChars` is -- an absent value and a disabled one are the same bytes and different
      // facts only when one of them is written down.
      `, widthPlan=${armOptions.widthPlan === undefined ? 'none' : `${armOptions.widthPlan.coverage}/${armOptions.widthPlan.floorChars}/${armOptions.widthPlan.renderMargin}`}` +
      // The width the pass ran at, on the line every other run property is on. It is not part
      // of the arm's configuration (§14.22) but it is part of what the wall clock means, and a
      // reader comparing two durations needs it.
      `, workers=${workers}` +
      // §13.227. The pace is not part of the arm (§14.22) but it is the difference between a run
      // that finished and one that died at question 55, and `41553176719` left no trace of which
      // pace it had run at because there was none to have.
      `, minIntervalMs=${pacing.minIntervalMs ?? 'none'}` +
      `, retryBudgetMs=${pacing.retryBudgetMs ?? 'default'}` +
      // §13.306, on the same line for the same reason: the deadline is the third transport number
      // and the only one whose absence is invisible -- a run that took the implied 300 s and one
      // that declared 600 s produced the same bytes before this clause existed.
      `, readerTimeoutMs=${pacing.timeoutMs ?? 'implied'}` +
      // How many questions this pass may lose to a deadline before it stops being a measurement.
      // Computed through the same function the ceiling check uses, so the printed number and the
      // enforced one cannot be two answers.
      `, deadlineLossCeiling=${deadlineLossCeiling(dataset.questions.length)}`,
  );

  const result = await runCortexMemoryArm(dataset, baseline0, feature0, {
    runs,
    ...(revision === undefined ? {} : { revision }),
    // The same resolution the gate line above printed, handed to the report rather than re-read:
    // the artifact and the log then cannot disagree about the pace, which is the whole reason the
    // pace is in the artifact (§13.228).
    readerPacing: pacing,
    ...(pool === undefined ? {} : { pool }),
    scorer: judgeScorer(createLlmJudge(judgeLlm)),
    memoryArmConfig: toMemoryArmConfig(
      armOptions,
      {
        provider: provenance.provider,
        model: provenance.model,
        dimensions: provenance.dimensions,
        preflight: 'ok',
      },
      // §13.97's reach, as measured rather than as configured. The counts are what makes the
      // run falsifiable from its own artifact: `questions=121` says the treatment reached the
      // route, `phrases` says the model produced usable phrases, and `refused` separates a
      // model problem from a wiring problem. Absent when the arm ran the control, because a
      // zeroed object would read as "expanded nothing" rather than "did not expand".
      expansion === null
        ? undefined
        : {
            questions: expansion.questions,
            phrases: expansion.phrases,
            refused: expansion.empty,
          },
      // §13.110's debt, paid: which reader answered, in the artifact rather than in a job log
      // that expires. Resolved by the same function `createLlmFromEnv` calls, so the model that
      // answers and the model this record names cannot be two readings of one environment --
      // and `temperature: null` states the fact §13.114 registers rather than the value the
      // workflow input claims.
      resolveReaderIdentity(process.env),
      // §13.115: which scorer reordered the pool, and what it reported. Always present -- `provider:
      // 'none'` for the control -- so an artifact written from here never leaves "dispatched the
      // control" and "predates the field" as the same bytes.
      rerankRecord,
      // §13.312: which judge **graded**, which is not the same question as which reader answered
      // and was the same answer for so long that no artifact could tell them apart. Resolved by the
      // function `createJudgeFromEnv` itself calls, so the model that scores and the model this
      // record names cannot be two readings of one environment -- the same rule the reader line
      // above follows, applied to the object that moved.
      {
        providerId: judgeIdentity.providerId,
        model: judgeIdentity.model,
        temperature: judgeIdentity.temperature,
        source: judgeIdentity.source,
      },
    ),
    // §13.153's mechanism is recorded beside the flag that says the arm ran at all, because the two
    // artifacts this dispatch compares differ by exactly this entry: the config line is the only place
    // a reader of the JSON can see that the treatment was administered rather than merely dispatched.
    featureConfig: {
      cortexMemory: true,
      windowReorder,
      conflicts: armOptions.conflicts === true,
      // §E6. Beside the flag that says the arm ran at all, for the reason the comment above gives: the two
      // artifacts a carry dispatch compares differ by exactly this entry, and a reader of the JSON has no other
      // place to see that the treatment was administered rather than merely dispatched.
      semanticCarry: armOptions.semanticCarry === true,
      // §7.2. Beside `semanticCarry` because the two are one experiment split in half: the pair a carry
      // dispatch produces differs by this entry when the timeline is what is being measured, and a JSON reader
      // has no other place to see that the interval was rendered rather than merely requested.
      //
      // The REQUESTED value, not the conjunction with the carry, and the difference matters: `semanticCarry`
      // is recorded the same way one line up, and the two mechanisms share one reading rule -- the config says
      // what was asked for, the census says what it reached. Deriving this entry through `&& semanticCarry`
      // would hide a request the preflight had just refused, so the artifact would explain the failure as
      // "nobody asked" rather than as "the ask was rejected".
      factTimeline: armOptions.factTimeline === true,
      // §7.2's edge interval, recorded as the requested value for the reason `factTimeline` is: the
      // config says what was asked for and the census says what it reached.
      edgeTimeline: armOptions.edgeTimeline === true,
      // §E6's pair, beside the switch it pairs with. `carry` is the run whose baseline is the same
      // cognitive system with the carry off, so an artifact carrying this flag and `semanticCarry:
      // true` says both halves of what its delta compares -- and an artifact without it is the
      // registered pair, where the baseline is the reference pipeline and the delta is not the carry's.
      carryPair: pairing === 'carry',
      // The same flag for the other one-flag pair, and it is recorded rather than derived from
      // `sessionClock` because the two answer different questions: `sessionClock=on` says the treatment
      // was administered, and this says what it was administered *against*. Only the pair makes the
      // artifact's delta the clock's; without this entry a `clock` dispatch and a registered-population
      // dispatch that both set the clock would be the same bytes with two different meanings.
      clockPair: pairing === 'clock',
      // The third one-flag pair. `resolution=layered` says the treatment was administered; this says the
      // baseline rendered the registered form in the same job. `C7`'s `F3` reads density as the ratio of
      // two `roleCensus` medians on ONE population, so an artifact that recorded the form without the pair
      // would let a reader believe the two medians came from two runs of two systems.
      resolutionPair: pairing === 'resolution',
      // The fourth one-flag pair. `ask=verbatim-acts` says a block was named; this says the baseline rendered
      // each route's REFERENCE block in the same job, which is what makes the delta the block's rather than a
      // difference between two runs. Recorded for the reason `resolutionPair` is: the register's every ask
      // reading compares two artifacts, and this field is what tells a later reader that one did not.
      askPair: pairing === 'ask',
      // The fifth one-flag pair, and the one whose two halves are furthest apart in the record:
      // `relevanceUnits=turn-fill` names the treatment and says nothing about what it was compared
      // against, because the control is a **named** unit (`turn`) rather than an absent key. Without this
      // entry a reader of the artifact would have to know that `turn` is the control, which is a fact about
      // `arm-pairing.ts` rather than about the run -- and `read-merged-population.py`'s `PAIR_FLAGS` is the
      // one place that turns the flag back into a pairing, so an artifact that omitted it would be read as
      // the registered pair and its delta would be attributed to two systems.
      unitsPair: pairing === 'units',
      // The sixth one-flag pair, and the one whose two halves are furthest apart on the **bill**:
      // `readerSearch: true` says the feature side took a second look, and says nothing about the other
      // side of the same job. Without this entry a reader would have to know that the pair exists at all
      // before `selfIndex.indexes` could be read as one side's work rather than as a run's -- and
      // `read-merged-population.py`'s `PAIR_FLAGS` is the one place that turns the flag back into a
      // pairing, so an artifact that omitted it would be read as the registered pair and the delta would
      // be attributed to two systems instead of one flag.
      readerPair: pairing === 'reader',
      // §18's counterpart, and the reason it is a separate entry rather than a value of `readerPair`: the
      // two pairings put two different keys between their sides, and a reader of the JSON that saw one flag
      // for both would have no way to tell which key the delta belongs to. `read-merged-population.py`'s
      // `PAIR_FLAGS` carries the same table on the reading side, and a pairing added here without an entry
      // there is an artifact read as the registered pair -- the failure `readerPair`'s comment documents.
      supersededPair: pairing === 'superseded',
      // PREREGISTRATION-EXTRACTION.md §2's pair, and the one whose treatment is not a rendering at all: it
      // changes **what the evidence is**, so the artifact's delta is attributable only while a reader can see
      // that the two sides were one system printing two different things. `read-merged-population.py`'s
      // `PAIR_FLAGS` carries the same table on the reading side, and a pairing added here without an entry
      // there is an artifact read as the registered pair.
      extractionPair: pairing === 'extraction',
      // PREREGISTRATION-TURN-WIDTH.md §1's pair: `maxTurnChars=600` names the treatment and only this flag
      // says the control side rendered at the registered `400` in the same job. `read-merged-population.py`'s
      // `PAIR_FLAGS` carries the same table on the reading side.
      widthPair: pairing === 'width',
      // The full-500 supersede pair: `reviewPass='supersede'` names the treatment and only this flag
      // says the control side ran the shipped `bare` pass in the same job. `read-merged-population.py`'s
      // `PAIR_FLAGS` carries the same table on the reading side.
      reviewPair: pairing === 'review',
    },
    datasetFingerprint,
    // PREREGISTRATION-EXTRACTION.md §2's `D1`. Handed in as a reader rather than read off the feature, because
    // the pipeline is ONE object shared by every worker: reading `extractionCensus()` off each instance would
    // report one memo's counts once per worker, and the arm's sum would then publish a bill four times the run's
    // (`41773546221`'s `census-unit` defect, arriving from the other direction). Absent when the run carried no
    // pipeline, so a control artifact writes no field at all rather than a zeroed one.
    ...(extractionCensusReader === undefined ? {} : { extractionCensus: extractionCensusReader }),
    // §E6's population, when the run multiplied it or answered one part of a split dispatch. Absent
    // for an unsplit single-window run for the reason every optional field here is absent at its
    // identity: every archived artifact graded one window per corpus, and a `{ windows: 1 }` record
    // would make those artifacts and a run that named the identity two different bytes for one fact.
    //
    // The shard is recorded at `windows: 1` too, because it is the one field that keeps a part from
    // being read as a population: `corpora: 31` alone is indistinguishable from a dispatch of 31.
    ...(windows === 1 && shardPartition === undefined
      ? {}
      : {
          population: {
            windows,
            corpora: dataset.questions.length / windows,
            marker: WINDOW_MARKER,
            ...(shardPartition === undefined
              ? {}
              : { shard: { index: shardPartition.shard, shards: shardPartition.shards } }),
          },
        }),
    // Read from the parsed arm options, not decided here: §13.12 registers the
    // bound, and a value written in this file would never appear in the
    // environment the pre-registration guard compares against `§10.3`.
    //
    // The `undefined` branch omits the key rather than assigning `undefined` to
    // it: the workspace runs `exactOptionalPropertyTypes`, under which "no bound"
    // and "a bound of undefined" are different types, and only the omission means
    // what this branch means.
    ...(Number.isFinite(armOptions.evidenceTurnsPerRecord)
      ? { evidenceBound: { maxTurnsPerRecord: armOptions.evidenceTurnsPerRecord } }
      : {}),
    // §13.62. The candidate pool, so a record can say whether a gold turn it did not
    // receive was never ranked or was ranked and cut by the budget. Absent when no ranking
    // was built, which is the truth: with `relevanceSignal: none` there is no pool, and a
    // record that reported `pool: 0` would describe a ranking that surfaced nothing.
    //
    // The list arrives from `rankedCandidatesFor`, which is the same structure `candidatesFor`
    // reads as a set -- one ordered array, two views -- and it is the view this line needs.
    //
    // It used to spread `candidatesFor` instead, which worked only because a `Set` preserves
    // insertion order. That is a property of the JavaScript `Set`, not of this interface:
    // `candidatesFor`'s own docblock says the returned set deliberately answer only "was this
    // turn a candidate" and refuses the ordering question, so a caller reading the order out of
    // it was depending on a guarantee nobody made. `goldRanks` and the window composition both
    // read this array as ordered, and `rankedCandidatesFor` exists precisely so they can.
    ...(relevance === null
      ? {}
      : { relevancePoolFor: (question: string) => relevance.rankedCandidatesFor(question) }),
    // §13.85's policy, forwarded to the RECORD as well as to the product. The two are different
    // objects and this line is the whole difference: without it the prompt filters roles and the
    // artifact divides by a denominator the run could never fill. `bench/**` is an entry point and
    // is not covered, which is why the arm's own tests pin the behaviour and this line is stated
    // where a reader of the run's configuration will look.
    ...(armOptions.evidenceRoles === undefined
      ? {}
      : {
          evidenceRoles: armOptions.evidenceRoles,
          ...(armOptions.evidenceRolesRoutes === undefined
            ? {}
            : { evidenceRolesRoutes: armOptions.evidenceRolesRoutes }),
        }),
    onProgress,
    // §13.30, and it is set by the workflow rather than defaulted here: an absent value
    // means no ceiling, which is what every archived run was produced under, so a default
    // would silently change what those runs measured. See `readBudgetMs`.
    ...(readBudgetMs(process.env) === undefined ? {} : { budgetMs: readBudgetMs(process.env) }),
  });

  // §1.38.5's wiring proof, and it is a check on the ARTIFACT rather than on the variable.
  //
  // Between the transform above and this line sit the arm's own keying, the pool's per-worker
  // factories and four repetitions. A run whose transform never reached the graded dataset -- a
  // spread deleted at the call, a dataset replaced after the transform -- would publish a
  // shipped-corpus score under a name that says `+oracle`, and that number would be read as a
  // ceiling by everyone including this project's own readouts. The check is after the fact and on
  // the field a reader reads, so it cannot pass while the two describe different evidence.
  if (oracle !== undefined) {
    assertOracleReached(result.report, oracle.census);
  }

  // The census is already inside `result.report` -- `runCortexMemoryArm` puts it
  // there before rendering, so this file has nothing to merge. That is deliberate:
  // a second merge site here is the side channel the report type exists to close
  // (`report.ts`'s `abstentionReasons` doc, and `report-retry-fires.test.ts`).
  // The JSON and the Markdown are therefore two renderings of one object and
  // cannot disagree about whether the census is present.
  // The JSON is written through `serializeReportOrReduce` rather than by calling
  // `JSON.stringify` here, and the reason is run `38003036421`: the arm completed
  // all four runs of all five hundred questions and then died on this line with
  // `RangeError: Invalid string length`. A complete measurement -- about forty
  // minutes of grading -- was destroyed by a serialization limit, and the artifact
  // could not distinguish "measured and un-writable" from "never measured". The
  // decision of what to do when the report does not fit lives in `cortex-eval`
  // (`report-write.ts`) because `bench/**` is outside the coverage boundary and a
  // decision written here is a decision no test can reach.
  //
  // The Markdown stays the plain write it was. It renders the same object, it is
  // three orders of magnitude smaller, and routing it through the reducer would
  // imply it can be too large, which would be a claim about a document that has
  // never been near a limit.
  writeFileSync('benchmark-cortex-memory-ablation-report.md', result.markdown);
  const written = serializeReportOrReduce(
    result.report,
    { serialize: (value) => JSON.stringify(value, null, 2) },
    {
      // The fallback is the §13.12 bound, used only when the dispatch did not name
      // one. `Infinity` is the arm option's "carry everything" default, and this
      // writer cannot express that -- so an unconfigured run still gets a bound it
      // can write, and the artifact's `evidenceReduction` field says so. A bound of
      // at least 1 is required by the reducer itself.
      maxTurnsPerRecord: Number.isFinite(armOptions.evidenceTurnsPerRecord)
        ? armOptions.evidenceTurnsPerRecord
        : EVIDENCE_TURNS_PER_RECORD,
    },
  );
  writeFileSync('benchmark-cortex-memory-ablation-report.json', `${written.json}\n`);

  // PREREGISTRATION-Z4-LAZY-L2.md §3's cost record. Written beside the report rather than inside it for the
  // reason `admission.json` is: the navigation's census belongs to the one object the caller built, and
  // `benchmark-*.json` is the workflow's upload glob, so the file travels with the report without a second
  // upload rule. The billed amount is still the report's own `llmUsage` -- every summary call went through
  // the instrumented reader, so the artifact's bill is the run's bill and this file is the attribution.
  if (sceneNavigation !== undefined) {
    const census = sceneNavigation.census();
    writeFileSync(
      'benchmark-l2-census.json',
      `${JSON.stringify(
        {
          $comment:
            'L2 scene navigation census (PREREGISTRATION-Z4-LAZY-L2.md). `sessions` counts delivered ' +
            'sessions per occurrence, `reused` the occurrences served by the memo an earlier question filled, ' +
            '`usage.costCny` the guard-rate reservation the quota admitted (not the bill).',
          ...census,
        },
        null,
        2,
      )}\n`,
    );
    console.log(
      `L2 scene navigation: producer=${census.producer} questions=${census.questions} ` +
        `sessions=${census.sessions} lines=${census.lines} dropped=${census.dropped} reused=${census.reused} ` +
        `calls=${census.usage.calls} refused=` +
        `${Object.entries(census.failures)
          .map(([kind, count]) => `${kind}:${count}`)
          .join(',')}`,
    );
  }

  // How the provider was asked, written beside the report rather than inside it.
  //
  // The same argument `restore-calls.json` below makes, applied to the other half of a run's
  // comparability: `memoryArmConfig.embedding` says which backend produced the vectors and nothing
  // about the schedule the requests were issued on, and the 429 audit's §11.4 is exactly the case
  // where the backend was identical across two arms and the schedule was not -- 431 refusals in one
  // run and single digits in the other, from artifacts that read the same. A reader comparing two
  // runs needs both facts, and a log line is not an artifact.
  //
  // Read here rather than in `runCortexMemoryArm`, because the numbers are only final once the run
  // is over and the arm's own report is a pure function of the object it was given.
  //
  // Both readings are written even when they are `null`: a client with no schedule (the hash
  // fallback) and a process that built no client are different facts, and the absent key is
  // reserved for an artifact that predates this file.
  const admission = { pacing: adaptivePacerReading(), quota: embeddingQuotaReading() };
  writeFileSync(
    'admission.json',
    `${JSON.stringify(
      {
        $comment:
          'How this run asked the provider for embeddings. `pacing` is the client-side schedule: ' +
          '`intervalMs` in force when the run ended, `raised`/`lowered` how often it backed off and ' +
          'recovered, `refusals` how often the provider answered 429. `quota` is the admission valve: ' +
          '`state` is `serving`, `cooling` or `latched`, and a `latched` valve carries the refusal that ' +
          'produced its verdict. Null means no client or no schedule, not a healthy one.',
        pacing: admission.pacing,
        quota: admission.quota,
      },
      null,
      2,
    )}\n`,
  );
  // On the console as well, for §10.8's reason: the log is what survives when the artifact is not
  // collected, and this line is the only place the end-of-run schedule reaches a reader who has one.
  console.log(
    `Embedding admission: ${describePacing(admission.pacing)}, quota=${admission.quota?.state ?? 'none'}`,
  );

  // §13.378, the other half of the instrument: what it measured has to be checkable on the
  // artifact, and what it did not measure has to be written down where a reader of the artifact
  // will find it. Modelled on `restore-calls.json` below rather than on a new report field, for the
  // reason that file's comment gives -- a diagnostic's bookkeeping does not belong in a schema every
  // gate reads.
  if (offline) {
    assertOfflineInstrumentReached(result.report, runs);
    writeFileSync(
      'offline-instrument.json',
      `${JSON.stringify(
        {
          $comment:
            'This run measured retrieval. The reader and the judge answered from constants, so the ' +
            'accuracy columns are properties of those constants and of nothing else. Read ' +
            '`questions[].goldOverlap` and `questions[].turns`; do not read `ablation`, `paired` or ' +
            'any per-capability accuracy, and do not quote this file as a result.',
          instrument: 'deterministic-reader',
          variable: 'CORTEX_ARM_OFFLINE',
          // Which ranking this run read. Beside the constant replies rather than in the report, because the
          // report's schema is read by gates that must not learn a diagnostic's vocabulary -- and because a
          // candidate comparison is exactly the kind of artifact that gets quoted without its configuration.
          lexicalWeighting: result.report.memoryArmConfig?.lexicalWeighting ?? 'flat',
          readerReply: OFFLINE_INSTRUMENT_REPLY,
          judgeVerdict: OFFLINE_INSTRUMENT_VERDICT,
          measurable: [
            'questions[].goldOverlap',
            'questions[].turns',
            'questions[].evidenceChars',
            'questions[].deliveredPromptChars',
            'memoryArmConfig.selfIndex',
          ],
          notMeasurable: ['accuracy', 'perCapabilityAccuracy', 'delta', 'paired'],
          indexes: result.report.memoryArmConfig?.selfIndex?.indexes ?? null,
          questions: result.report.questionCount,
          runs,
        },
        null,
        2,
      )}\n`,
    );
  }

  // §13.274's ledger, written beside the report and never inside it.
  //
  // Inside would put an instrument's bookkeeping into the artifact schema, where every gate that
  // reads `questions[].promptChars` would start seeing a run whose prompts were edited after the
  // product built them -- and the gates that exist to notice that would be right to fail. A
  // separate file says the same thing without teaching the report a new shape: this run's prompts
  // grew by exactly these many characters, on these questions.
  //
  // Written only when the run restored, because an empty ledger on an ordinary run would be a
  // record of an experiment that was not administered.
  if (restorePlan !== null) {
    const matched = restoreCalls.filter((call) => call.questionId !== null);
    const perQuestion = new Map<string, { calls: number; grewBy: number }>();
    for (const call of matched) {
      if (call.questionId === null) continue;
      const current = perQuestion.get(call.questionId) ?? { calls: 0, grewBy: 0 };
      perQuestion.set(call.questionId, {
        calls: current.calls + 1,
        grewBy: current.grewBy + (call.afterChars - call.beforeChars),
      });
    }
    const ledger = {
      source: restorePlan.source,
      entries: restorePlan.entries.map((entry) => {
        const seen = perQuestion.get(entry.questionId);
        return {
          questionId: entry.questionId,
          recordedOutcome: entry.recordedOutcome,
          restoredTurns: entry.turns.length,
          restoredChars: restoreBlock(entry).length,
          // Absent rather than zero when the question was never asked: the same rule the artifact
          // follows, and the one §13.268.7 cost this campaign a table to learn.
          ...(seen === undefined ? {} : { calls: seen.calls, grewBy: seen.grewBy }),
        };
      }),
      // A non-zero count is an instrument defect, not a result: some prompt reached the provider
      // without a question line this plan could name, so its answer is not part of the intervention
      // and cannot be told apart from one that is.
      unmatchedCalls: restoreCalls.filter((call) => call.questionId === null).length,
      calls: restoreCalls.length,
    };
    writeFileSync('restore-calls.json', `${JSON.stringify(ledger, null, 2)}\n`);
    console.log(
      `Restore ledger: ${ledger.calls} call(s) over ${perQuestion.size} of ` +
        `${restorePlan.entries.length} planned question(s), ${ledger.unmatchedCalls} unmatched`,
    );
  }

  // Stated on the console as well as in the artifact, for §10.8's reason: the log
  // is what survives when the artifact is not collected, and a reader of the log
  // alone must not conclude that a reduced report is a complete one. The marker
  // constant comes from `cortex-eval` rather than being respelled here, so the
  // console line and the `turns` entries it describes can never disagree about
  // what a reduction looks like.
  if (written.reduced && written.manifest !== null) {
    console.log(`=== cortex-memory report REDUCED (${REDUCED_TURNS_MARKER} ...]) ===`);
    console.log(JSON.stringify(written.manifest));
  }

  // Read back off the return value rather than re-deriving the rule here. The
  // number is the only thing that distinguishes "the run published the vectors it
  // paid for" from "the run published nothing", and the workflow's cache entry for
  // this run is a copy of this file -- so a reader of the log can tell, without
  // opening the cache store, whether the next run will start from this one's work.
  console.log(
    describeEmbeddingCachePersist(persistEmbeddingCache(cachePath, provenance), cachePath),
  );

  // What the vector channel asked the provider for, beside what it found already paid for.
  //
  // Printed for the reason the persist line above is: `texts:81601` in `memoryArmConfig` counts the texts the
  // product's memo forwarded, which is the same number whether or not the run read the restored cache — so it
  // cannot distinguish "bought 81,601 vectors" from "read 81,601 from disk". These two counters can, and the
  // pair is the only evidence a run has that the corpus it restored was the corpus it ranked on.
  {
    const source = embeddingSourceStats();
    console.log(
      `Embedding source: ${source.liveTexts} text(s) bought in ${source.liveRequests} request(s) over ` +
        `${source.batches} batch(es), ${source.cachedTexts} served from the restored cache`,
    );
  }

  // Printed as well as written, for §10.8's reason: the log is what survives when
  // the artifact is not collected, and `37281155088` lost a ~52-minute arm with no
  // trace of what it had measured. A census the reader must download to see is a
  // census that does not answer the question at the moment the question is asked.
  // Read back off the report rather than off `result`, so the printed value is the
  // one the artifact carries.
  if (result.report.abstentionReasons !== undefined) {
    console.log('=== cortex-memory abstention reasons ===');
    console.log(JSON.stringify(result.report.abstentionReasons));
  }

  // Which channel decided each verdict, printed beside the run that produced them.
  //
  // Run `38953157688` raised MR's accuracy by 4.95pp and the entire rise came from
  // the LLM judge: the mechanical channels decided 86 of MR's 121 verdicts before the
  // ask changed and 33 after, none of the latter true. Nothing in that run said so,
  // and the split had to be reconstructed offline from the artifact with a stubbed
  // judge. §13.40.9 registers this line as the fix.
  console.log(`=== ${describeScorerChannels(scorerChannelStats())} ===`);

  // How many questions a provider's moderation gate refused, printed beside the number it affects.
  //
  // Run `42368550937` died instead of printing this: one refusal was one throw and the pass ended at
  // 83 of 500. The line exists so the next such run reports `provider refusals: 1 (IE 1)` and a score
  // rather than a stack, and so that a reader of the number can see the denominator it was computed
  // over is the denominator it claims.
  console.log(`=== ${describeProviderRefusals(providerRefusals())} ===`);
  // §13.309. One line for both kinds of transport loss, because they share the ceiling; the kinds
  // are named apart because their repairs differ, and a reader sent to `CORTEX_READER_TIMEOUT_MS`
  // over a quota problem would re-dispatch and lose the next pass the same way.
  console.log(`=== ${describeTransportLosses(lostToTransport(), dataset.questions.length)} ===`);

  console.log('=== cortex-memory ablation ===');
  console.log(result.markdown);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  // Name the question the run died on, before the stack, and say how long it had been
  // running and whether the retry ladder under it was exhausted.
  //
  // The first half is the one run `37281155088` was missing -- an HTTP 402 ended a
  // ~52-minute arm and the only durable trace said nothing about how far it got. The
  // progress event fires BEFORE a question is answered, so this line names the question
  // the throw happened inside, not the one before it.
  //
  // The second half is §13.28, and it is the half run `38659495034` was missing: it spent
  // 1h49m inside the reference pipeline's FIRST question, and `q=1/500` -- which is also
  // what a pass that died immediately would print -- was the whole record. The summary is
  // built by `describeFailure` rather than here so that it has tests; an entry point that
  // assembles a log line by hand is a log line no test can execute, which is why the
  // previous two incidents of this class changed nothing.
  const summary = describeFailure({
    progress: lastProgress ?? undefined,
    error,
    // Printed beside the progress line because the two numbers bound the damage together: the
    // question in flight says how far the pass got, and the valve says how many requests were spent
    // discovering the same fact. `pacing` is beside them because a valve that is cooling on a paced
    // client is a provider problem, and on an unpaced one it is ours.
    latch: embeddingQuotaReading(),
    pacing: adaptivePacerReading(),
    llmLatch: llmQuotaLatchReading(),
  });
  writeFileSync('benchmark-error.log', `${summary}\n${message}\n`);
  // Write what the run MEASURED, not only what it embedded.
  //
  // Run `37942775447` is why this exists: ~40 minutes of grading across six routes
  // and two sides, ended by `TypeError: terminated`, and the artifact held a stack
  // trace and nothing else. The failure path persisted the embedding cache and not
  // the answers -- the wrong way round, since a re-embed repeats a deterministic,
  // already-paid computation while a re-answer repeats the measurement itself.
  //
  // What is written is the answer VECTORS and their extent, never `delta`, an
  // aggregate or a per-capability table: every one of those is a function of both
  // sides over the same index vector, so with one side short they would be
  // arithmetic over data that was never paired and would read exactly like a real
  // result. The `partial` field is attached by `runAblation` (`attachPartial`),
  // which is where that rule lives and is tested -- this file only writes it out.
  const partial = (error as { partial?: unknown }).partial;
  if (partial !== undefined) {
    writeFileSync('benchmark-cortex-memory-partial.json', `${JSON.stringify(partial, null, 2)}\n`);
    console.log('=== cortex-memory partial measurement (INCOMPLETE, no delta) ===');
    console.log(JSON.stringify(partial));
  }
  // What the transport layer observed, and why it is printed rather than left in the
  // stack.
  //
  // Run `38520676669` spent three hours and eight minutes over four thousand questions
  // and ended on `TypeError: terminated`. The log named no endpoint, no provider and no
  // attempt count, so "was this a transient fault that survived six attempts, or a single
  // abort from somewhere the retry loop does not wrap" -- the only question that decides
  // whether the correct response is a re-dispatch or a code change -- had no answer in
  // the record. `RetryExhaustion` carries the first three; `retryStats()` carries the
  // run's whole retry history, which is what says whether the failing call was the only
  // trouble or the last of many.
  const exhaustion = (error as { retryExhausted?: RetryExhaustion }).retryExhausted;
  if (exhaustion !== undefined) {
    console.error('=== exhausted provider call ===');
    console.error(JSON.stringify(exhaustion));
  }
  // The channel split matters MOST on a failure: a run that died mid-pass has no
  // artifact to reconstruct it from, and this is the only record of which scorer the
  // answers it did grade went through.
  console.error(`=== ${describeScorerChannels(scorerChannelStats())} ===`);
  console.error(`=== ${describeProviderRefusals(providerRefusals())} ===`);
  console.error('=== transport retry accounting (process-wide) ===');
  console.error(JSON.stringify(retryStats()));
  console.error(summary);
  console.error(message);
  // Persist whatever was embedded before the failure, on the failure path too.
  // `bench/run.ts` does the same, and the reason is the same: a run that dies at
  // question 300 of 500 has still paid for its embeddings, and discarding them
  // charges the next run for the same vectors. Best-effort, so it can never mask
  // the original error.
  try {
    // Reported on stderr, next to the failure record rather than in the middle of
    // it. A failure path that persists nothing is now a normal outcome -- the
    // process may have died before it restored -- and the line saying so is what
    // separates that from a salvage that worked.
    console.error(
      describeEmbeddingCachePersist(
        // Like `bench/run.ts`, resolved here rather than closed over: this handler runs when
        // main threw, and the provenance is a pure function of the environment.
        persistEmbeddingCache(
          cortexMemoryArmEmbeddingCachePath(process.env),
          resolveEmbeddingProvenance(process.env),
        ),
        cortexMemoryArmEmbeddingCachePath(process.env),
      ),
    );
  } catch {
    // The console output and `benchmark-error.log` are the primary diagnostics.
  }
  process.exitCode = 1;
});
