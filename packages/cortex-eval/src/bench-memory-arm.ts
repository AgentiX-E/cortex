/**
 * The cross-system arm: `cortex-memory` against the reference pipeline.
 *
 * ## What this module is, and what it deliberately is not
 *
 * `AUDIT-CODE-VS-DOCS.md` §6.2 step 3 asks for "a benchmark arm that supplies
 * `cortex-memory` instead of the reference pipeline", verified by a "paired
 * same-instant A/B against the reference arm". This module is the assembly half of
 * that arm. It is **not** the construction half.
 *
 * Every other arm in this package builds both of its own systems from options
 * (`runRerankAblation` is the template: two `NaturalLanguageMemorySystem`
 * instances, one carrying the feature flags). This arm cannot, because its two
 * sides live in different packages: the baseline is `cortex-eval`'s own reference
 * pipeline and the feature is `cortex-memory`'s `CortexMemory`. So the arm takes
 * **both systems already constructed** and owns only what happens next.
 *
 * ## Why the injection boundary is load-bearing rather than stylistic
 *
 * `cortex-eval` is the measurement instrument. Its `package.json` depends on
 * `cortex-core` and `cortex-ai` and on nothing in the product layer, and
 * `AUDIT-EVAL-CONTRACTS.md` §2 relies on that when it records the edge to
 * `cortex-memory` as "type-only ... and acyclic". Importing `CortexMemory` here to
 * build it inline would reverse that: the harness would depend on the thing it
 * measures, and a change to the product could not be evaluated without rebuilding
 * the instrument. The last test in the arm's suite asserts this boundary rather
 * than trusting it.
 *
 * The alternative considered was a new `cortex-bench` package depending on both,
 * which is architecturally cleaner and costs moving a 1051-line CLI plus a full
 * toolchain. Recorded in `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §4.
 *
 * ## Why the wiring cannot live in `bench/run.ts`
 *
 * `bench-arm-options.ts` already paid for this lesson and wrote it down: the CLI is
 * excluded from coverage as an entry point, so the spread carrying the B7 toggle
 * into the arm was, from the suite's point of view, unreachable code -- "deleting
 * it, defaulting it on, or reading the wrong environment variable each left every
 * test green -- because no test could import the file the line lived in."
 *
 * The wiring therefore lives here, in `src/**`, which is inside
 * `coverage.include`. What stays in the CLI is the part that has no decision in
 * it: construct two systems, hand them over, write the file.
 */
import { readFileSync } from 'node:fs';

import {
  createUsageTally,
  llmUsage,
  resetRetryStats,
  retryStats,
  usageDelta,
  type UsageSnapshot,
  type UsageTally,
} from '@agentix-e/cortex-ai';

import { readToggle } from './env-toggle.js';
import type { RerankCensus } from './rerank-census.js';
import type { RerankBounds, RerankIdentity } from './rerank-factory.js';
import { promptDigest } from './prompt-digest.js';
import { ALL_TURN_CAP_ROUTES, PROMPT_ROOM_DEFAULT, TURN_CAP_ROUTES } from './turn-cap-routes.js';
import type {
  AblationReport,
  AbstentionReasons as ReportAbstentionReasons,
  AuditCensus,
  BareRetryCensus,
  ReplyRepairCensus,
  MemoryArmConfig,
  RecoveryCensus,
  SemanticCarryCensus,
} from './report.js';
import {
  boundRetrievedContexts,
  buildQuestionRecords,
  evidenceReductionOf,
  goldOverlapOf,
  windowCompositionOf,
  type EvidenceBoundOptions,
  type QuestionRecord,
  type WindowComposition,
} from './question-record.js';
import {
  attachCostEfficiency,
  attachLlmUsage,
  attachTransport,
  attachUsageBySide,
  formatAblationReport,
  runAblationReport,
  type FeatureConfig,
  type PopulationRecord,
} from './report.js';
import type { AblationPool } from './ablation.js';
import type { ReaderPacing } from './reader-transport.js';
import { transportRetryReport } from './retrieval-diagnostics.js';
import { traceUsage, type UsageSide } from './usage-by-side.js';
import { mirrorMembers } from './system-mirror.js';
import type { AnswerScorer } from './metrics.js';
import type { BenchmarkProgressCallback } from './benchmark.js';
import type { DeliveredTurnWindowCensus } from './types.js';
import {
  deserializeEmbeddingCache,
  mergeEmbeddingCache,
  snapshotEmbeddingCache,
  writeEmbeddingCache,
} from './retrieval.js';
import { DEFAULT_RELEVANCE_TOP_K } from './relevance-index.js';
import { resolveAnchorParameters } from './anchor-recall.js';
import { classifyTrFailure } from './tr-failure-class.js';
import type { EmbeddingProvenance } from './embedding-factory.js';
import type { RunRevision } from './revision.js';
import type { MultiStepDepth } from './multi-step-arm.js';
import type {
  AblationResult,
  BenchmarkDataset,
  ExtractionCensusReading,
  GoldOverlap,
  MemorySystem,
  PartialAblation,
} from './types.js';

/** The environment variables this arm reads. A subset of `process.env`. */
export type CortexMemoryArmEnv = Readonly<Record<string, string | undefined>>;

/**
 * A per-question evidence budget, as this module carries it.
 *
 * Structural rather than imported: `cortex-memory` depends on this package, so the type can only travel
 * the other way through a copy -- the same arrangement `maxPromptCharsByRoute` uses for the route names
 * and `prompt-turn-cap` uses for the marker. What holds the copy to the original is the boundary cast in
 * `cortex-memory/bench/run-ablation.ts`, which the compiler checks: a field renamed on either side stops
 * that file from building rather than silently reaching the product as an unused property.
 */
export type WidthPlan = {
  /** Share of the question's relevance mass the delivered evidence must explain, in `(0, 1]`. */
  readonly coverage: number;
  /** The smallest budget the plan will fund, in rendered characters. */
  readonly floorChars: number;
  /** Raw prefix length to rendered length, as a multiplier greater than or equal to 1. */
  readonly renderMargin: number;
};

/**
 * The arm's parsed configuration.
 *
 * `enabled` is separate from the numeric knobs on purpose. An unset environment
 * means "this measurement was not requested", and a run that is not this arm must
 * not fail because an unrelated variable holds a typo. So the numeric guards run
 * only when the arm is on, and `enabled: false` carries defaults that are never
 * used.
 */
export type CortexMemoryArmOptions = {
  /** True only when `CORTEX_MEMORY` is the strict string `'1'`. */
  enabled: boolean;
  /** Admission threshold handed to `decideWrite`. In `[0, 1]`. */
  threshold: number;
  /**
   * Retrieval threshold handed to `decideRetrieval`. In `[0, 1]`.
   *
   * Read from its own variable because it answers a different question from
   * {@link threshold} and the arm's first measured run is the reason the
   * distinction exists. That run left `threshold` at `0` (keep everything, the
   * identity configuration) and there was no second knob, so the abstention path
   * had no gate either: every abstention was the model's wording, and the arm
   * scored 6.40% against the reference pipeline's 85.20%.
   *
   * Kept separate rather than derived, so a run can hold admission wide open and
   * still gate answering -- which is the configuration this arm now needs.
   */
  retrievalThreshold: number;
  /** Turn budget across all presented sessions. A positive integer, or unbounded. */
  sessionBudget: number;
  /**
   * Source trust stamped on every memory the composition layer admits. In `[0, 1]`.
   *
   * Defaults to `0.5`, which is what `admission.ts` hardcoded before the field
   * existed. It is a knob rather than a constant because the value function is
   * bounded by `confidence * sourceTrust * (0.5 + 0.5 * recency)`, so this number
   * sets the ceiling: at `0.5` the write gate's upper half is unreachable and
   * `retrievalThreshold` can only ever be always-open or always-closed. Run
   * `37110579101` scored what run `37094200823` did for exactly that reason.
   */
  sourceTrust: number;
  /**
   * Whether to supply per-turn confidence to admission, from the turn's length.
   *
   * A switch rather than a number because the value it selects is a *signal*, not
   * a knob: the arming is "variation supplied or not", and the signal itself lives
   * in the product layer (`cortex-memory/src/confidence.ts`) where it can be
   * tested. An arm that took the signal as a parameter would need a caller to
   * construct it, and the CLI is excluded from coverage -- which is the defect
   * `bench-arm-options.ts` was extracted to fix.
   *
   * It exists because §49 measured that raising `sourceTrust` makes the retrieval
   * gate *reachable* without making it *discriminating*: with all three value
   * factors pinned per turn, every admitted turn carries the same value, so no
   * interior `retrievalThreshold` separates a strong candidate from a weak one.
   * A registration that changed only the threshold would therefore repeat §10.10's
   * mistake in a new arming. See `docs/07-sota-roadmap.md` §4.1.10.
   *
   * Defaults to the empty string, i.e. off, so every prior run's configuration and
   * every prior artifact's meaning are unchanged.
   */
  confidenceSignal: string;
  /**
   * Whether this run grades **gold-only evidence** instead of the shipped corpus.
   *
   * `true` replaces every question's `context`/`sessions` with its gold sessions before the
   * arm is called (`oracle-evidence.ts`), which turns the run's accuracy into the reader's
   * ceiling rather than a system measurement: the difference between the ceiling and the
   * shipped score is what retrieval lost, and the difference between the ceiling and 100%
   * is what the reader lost. `Caura` publishes this decomposition (92.2% shipped, 94.6%
   * oracle) and `docs/MEASURE-READING-STAGE.md` §5.2 records that this project could not.
   *
   * It is a *measurement mode*, not a treatment: the product is untouched, both sides see
   * the same pool, and the artifact is marked at the top level (`dataset` gains
   * `'+oracle'`) so its number cannot be filed beside a shipped one.
   *
   * Absent means `false`, and the difference is the reason this one is optional while
   * `enabled` is not: every construction site that predates the field is a run that graded the
   * shipped corpus, which is exactly what absence says. `toMemoryArmConfig` writes the resolved
   * value on every run, so the artifact never has to express the default by omission.
   */
  oracleEvidence?: boolean | undefined;
  /**
   * The evidence rendering the **abstention route** uses. §12.5's single variable.
   *
   * §12.4 localised the arm's loss to what the feature side presents: `b✗f✓ = 0` on every
   * capability (not one question repaired) with abstention at 95.8% and every abstention
   * attributed to the model. §12.3 then measured that the gate cannot carry the arm. So
   * the surviving hypothesis is about presentation, and this is the knob that changes it
   * while every gate parameter stays exactly as dispatched.
   *
   * Defaults to the baseline contract, so every prior run's configuration and every prior
   * artifact's meaning are unchanged.
   */
  promptContract: string;
  /**
   * The instruction block the arm asks with. §13's single variable.
   *
   * A separate field from `promptContract` because §12.9 established they are separate
   * axes: a contract selects a rendering, an ask selects an instruction block. §12.10
   * retired the rendering hypothesis by measuring it, which leaves the ask as the
   * candidate §13 registers.
   *
   * Defaults to `route`, i.e. each route's own block, so every prior artifact keeps its
   * meaning.
   */
  ask: string;
  /**
   * Which second consultation the arm administers on the multi-session route (§13.94).
   *
   * `none` is the identity. `audit` doubles the consultations on that route, so it is named rather
   * than enabled.
   *
   * Optional, unlike {@link CortexMemoryArmOptions.ask}, because `none` is both the default and the
   * state every archive is in: a missing field cannot mean a treatment that was not administered.
   * `toMemoryArmConfig` normalises it so the artifact always states a value rather than leaving the
   * difference between "no pass" and "not recorded" to a reader.
   */
  reviewPass?: string | undefined;
  /**
   * Whether a decline that named nothing is asked once more without the abstention token being offered
   * (`CORTEX_MEMORY_REVIEW_BARE_DECLINE`).
   *
   * A boolean rather than a pass name because it is a treatment, not a mode: `true` adds at most one call per
   * question, and only on questions that already declined bare. Optional for the reason `reviewPass` is — absent
   * means the shipped behaviour, which is what every archived artifact was produced under.
   */
  reviewBareDecline?: boolean | undefined;
  /**
   * Which reply-contract repairs a run administers (`CORTEX_MEMORY_REPLY_REPAIR`, §13.334).
   *
   * A value rather than a boolean pair because the two kinds act on disjoint reply shapes, and a run has to be able
   * to administer one of them: the commitment repair prices the prose refusals, the shape repair the quotation dumps.
   * Optional for the reason `reviewPass` is -- absent means `off`, which is the shipped behaviour, and
   * `toMemoryArmConfig` normalises it so the artifact always states a value rather than leaving the difference
   * between "no repair" and "not recorded" to a reader.
   */
  replyRepair?: string | undefined;
  /**
   * Whether the multi-session route's relevance index is built from the question alone or
   * from the question plus model-written activity phrases (§13.97).
   *
   * ## What the variable changes, and what it cannot
   *
   * `llm` adds one model call per multi-session question **before** the relevance index is
   * built, and retrieves that question against `[question, ...phrases]`. Nothing else moves:
   * the phrases reach `RelevanceCase.queries` for MR questions only, so the four untouched
   * capabilities keep the exact queries, the exact ranking and therefore the exact window
   * they had in the prior run -- which is this dispatch's internal control.
   *
   * The phrases cannot be produced during answering. `CortexMemory`'s `relevanceFor` is a
   * synchronous table lookup built before the ablation, so a phrase written at answer time
   * would read the index's floor score and the treatment would be unmeasurable. That is why
   * the call sits here, beside the index construction, rather than in the product.
   *
   * Optional, and `none` is the identity: every archived artifact was produced without it, so
   * a missing field cannot mean a treatment that was not administered. `toMemoryArmConfig`
   * normalises it so the artifact always states a value.
   *
   * ## `window` reaches a different route, and that is not a widening of `llm`
   *
   * `llm` writes phrases for the **multi-session** question and can only move the ranking that route
   * builds before answering. `window` reorders the **delivered** set inside `buildPrompt`, and it is
   * administered only on the questions the harness gives a reference date -- on this roster that is
   * the temporal route, whose capability is TR (§13.152.3, §13.153.3). Written down because a reader
   * comparing the two artifacts would otherwise take the different populations for a different
   * mechanism's effect, and because a run may not administer both: `#orderingFor` would resolve a
   * window for a question whose ranking `llm` had already rewritten, and the two would then be one
   * reading of two stages.
   */
  queryExpansion?: string | undefined;
  /**
   * Whether the product names the statements that state one detail twice (§13.352).
   *
   * A boolean rather than a string because there is no third state to name: unlike `ask` or
   * `queryExpansion`, "ran the control" is the absence of the block, which the artifact spells as
   * `conflicts: false` on every run from this point and as a missing field on every run before it.
   *
   * The mechanism is `cortex-memory/src/conflict.ts`: it picks the turns whose best sentence shares
   * terms with the question, keeps the earliest and latest of them plus the most relevant, and prints
   * them between the evidence and the question. It spends **zero model calls**, so a dispatch of it
   * costs the control's bill -- which is why it is the one mechanism the queue registers after three
   * were cancelled for having a ceiling below their population's noise.
   */
  conflicts?: boolean | undefined;
  /**
   * Whether the multi-session route takes a second look (§`readerSearch`).
   *
   * A boolean rather than a string, for the reason `conflicts` is one: "ran the control" is the absence of
   * the block. The mechanism lives in `cortex-memory/src/reader-search.ts` and its seam is
   * `CortexMemory.answerSessions`: after the first pass has ranked, the reader is shown a digest of what it
   * is about to read and writes **one** query, the product's own index answers it, and the union is ordered
   * by the same signal the room is spent with.
   *
   * Registered because the queued row was un-dispatchable for four rounds: `PREREGISTRATION-MULTI-STEP.md`
   * §3.1 named `readerSearch` as the queue's first row -- with a price, a bar and a control run -- while
   * `grep -r readerSearch` returned nothing. This field is what makes the row a run.
   */
  readerSearch?: boolean | undefined;
  /**
   * Multi-step reader decisions on the `multi-session` route, or absent for the registered arm.
   *
   * `0` is the parity control and `1` is the one-step intervention; absence is the configuration every
   * archived artifact was produced under. The mechanism, the parity wrapper and the paired verdict live
   * in `multi-step-arm.ts`; this field is what carries the explicit flag through env -> options -> the
   * artifact so a dispatch cannot run the treatment without saying so.
   */
  multiStep?: MultiStepDepth | undefined;
  /**
   * What the product does to a turn a later turn replaces (§18).
   *
   * ## Why the arm needs its own switch rather than reading `conflicts`
   *
   * The two mechanisms act on the same evidence and are priced very differently, and the difference
   * is **where the sentence appears**. `conflicts` prints a block *after* the evidence, so a reader
   * has already formed an answer when it arrives; its four repetitions on the registered roster read
   * `-1 / -4 / -6 / -8` questions, all negative and monotonically deeper. The inline rendering appends
   * a clause **inside** the turn that states the value, so it is read at the moment the value is.
   * That distinction is a hypothesis until a run administers one and not the other, which is what this
   * option exists to make possible.
   *
   * A string rather than a boolean because there are two treatments rather than a state and its
   * absence: `mark` appends `\n[this states a value a later turn replaces]` and is therefore charged
   * against the evidence budget, while `collapse` replaces the value with `[replaced value] ` and is
   * not. A run that could only spell `true` would measure one of them and publish it under both names.
   *
   * The mechanism is `cortex-memory/src/superseded.ts`; it spends **zero model calls**, and it lives
   * behind the product's own option (`CortexMemoryOptions.supersededRendering`), whose default is
   * `off` -- so an arm that names nothing here reproduces every archived prompt byte for byte.
   */
  supersededRendering?: string | undefined;
  /**
   * Whether the product's own index is handed the arm's embedder. §19's single variable.
   *
   * `injected` is the registered configuration and the one every published number was taken under;
   * `none` withholds `SearchIndexOptions.embed`, which the product documents as a working lexical
   * index rather than a broken one.
   *
   * A string rather than a boolean because the two states are not "on" and "off" of a mechanism: they
   * are two deployments, and the artifact has to be able to say which one produced its number without
   * a reader reconstructing it from the `embedding` block -- which, under `none`, describes the
   * **reference pipeline's** backend. That sentence is the reason the field exists.
   */
  indexEmbedding?: string | undefined;
  /**
   * How the product's lexical channel values a query term (§13.379).
   *
   * A string rather than a union for the reason `indexEmbedding` is one: the value is parsed from an
   * environment variable by a guard that refuses anything but the two documented names, and a union here would
   * only restate that guard. `flat` is the registered weighting and the one every archived artifact used.
   */
  lexicalWeighting?: string | undefined;
  /**
   * What two words are compared as in the product's lexical channel: `none` (registered) or `english`.
   *
   * A string for `lexicalWeighting`'s reason: the value crosses a process boundary as text and is parsed by a
   * guard that refuses anything but the two documented names, so a union here would restate the guard. `none`
   * is the registered analysis and the one every archived artifact used; the other value has a price on the
   * BEIR arm and no reading on this one, which is the question a dispatch carrying it asks.
   */
  lexicalAnalysis?: string | undefined;
  /**
   * Whether each rendered session boundary carries the date its block states (§13.386).
   *
   * `off` or `on`, parsed by a guard that refuses anything else, for the reason `lexicalWeighting` is a
   * string: the value crosses a process boundary as text and a union here would only restate the guard.
   * `off` is the registered value and the one every archived artifact used, so absent cannot mean a
   * treatment nobody administered.
   */
  sessionClock?: string | undefined;
  /**
   * Which L2 producer supplies the scene navigation block on the multi-session route (`PREREGISTRATION-Z4-LAZY-L2.md`).
   *
   * `off` (registered), `extractive` (no model call) or `model` (the injected reader LLM, lazily and
   * memoised across questions). A string for the reason `sessionClock` is one: the value crosses a process
   * boundary as text and is parsed by a guard that refuses anything else, so a union here would only
   * restate that guard.
   */
  l2Summaries?: string | undefined;
  /**
   * Whether the product carries an authorised semantic update into a later window (§E6).
   *
   * ## Why this option had to exist before E6 could be called `unrun`
   *
   * Exit criterion E6 is a paired reading of the semantic layer, and for six rounds it was recorded as `unrun`
   * as though the obstacle were a dispatch. It was not: the arm could not administer the treatment. Every
   * option in this type reaches `CortexMemory` through a conditional spread in `bench/run-ablation.ts`, and
   * `semanticCarry` was absent from that list -- so the mechanism had no on-switch in any measurement this
   * project can run, and `deltaQuestions` would have been `0` for the same reason a control is `0`.
   *
   * Optional, and absent is the shipped configuration: every archived artifact was produced with the layer off,
   * so a missing field cannot mean a treatment that was not administered. `toMemoryArmConfig` normalises it, so
   * the artifact always states a value.
   *
   * ## Why the switch alone is not the measurement
   *
   * `semanticCarry: true` guarantees that the store is asked, not that any window answers: an update is about the
   * record it was authorised by, and a window that does not carry that record is not the window it describes. On
   * a population whose questions each bring their own corpus the reach is zero **by construction**, so the
   * artifact carries the reach beside the switch (`AblationReport.semanticCarry`) and neither number means
   * anything without the other.
   */
  semanticCarry?: boolean | undefined;
  /**
   * Whether a served fact also carries the interval it held (§7.2's third rendering channel).
   *
   * ## Why the product could ship this and measure nothing
   *
   * `factTimeline` landed in `cortex-memory` with an option, a renderer, a manual section and twelve
   * tests, and it was reachable by every user of the library -- but no arm could request it, so no
   * artifact this project can produce says whether it helps. That is the exact shape `semanticCarry`
   * cost six rounds to, and the reason this field exists in the arm's options rather than only in the
   * product's: **an option nobody measures is an option nobody knows.**
   *
   * ## Why it is not a second switch in the product
   *
   * The renderer already refuses to print anything unless `semanticCarry` is on, because an interval
   * describes a fact the prompt does not carry. So the two travel as a **pair**, and `bench/run-ablation.ts`
   * refuses a dispatch that asks for the timeline without asking for the carry -- the same preflight
   * shape as `pairing === 'carry'` without `semanticCarry`, and for the same reason: a run that
   * administered nothing, recorded a switch that says it administered something, is worse than a
   * failed dispatch.
   *
   * ## What it does not cost
   *
   * No model call. The intervals come from the two record instants `adjudicateSupersession` already
   * returned, so the treatment spends prompt characters and nothing else -- which makes it a direct
   * test of whether a reader uses a date range when it is given one, with no confound from a second
   * inference.
   */
  factTimeline?: boolean | undefined;
  /**
   * Whether a served fact also carries the interval each relation (`supersedes` edge) held (§7.2's
   * fourth rendering channel, ledger row 40).
   *
   * ## Why the product could ship this and measure nothing
   *
   * `edgeTimeline` landed in `cortex-memory` with the bitemporal edge validator, the renderer, a
   * manual section and tests — and no arm could request it, the sixth instance of the shape that
   * cost `semanticCarry` six rounds and left `factTimeline` unmeasured for two. An option nobody
   * measures is an option nobody knows.
   *
   * ## Why it is not a second switch in the product
   *
   * The renderer returns nothing unless `semanticCarry` is on: an edge describes facts the prompt
   * does not carry. The two travel as a pair, and `bench/run-ablation.ts` refuses a dispatch that
   * asks for the edge interval without the carry — the same preflight shape `factTimeline` has,
   * and for the same reason: a run that administered nothing, recorded as a treatment, is worse
   * than a failed dispatch.
   *
   * ## What it does not cost
   *
   * No model call. The intervals are the world-time and system-time bounds `deriveSupersedes`
   * stamped from instants the product already held, so the treatment spends prompt characters and
   * nothing else — which makes the pair a direct test of whether a reader uses the validity
   * interval of a relation when it is given one.
   */
  edgeTimeline?: boolean | undefined;
  /**
   * How many times the multi-session route consults the model on one prompt (§13.101).
   *
   * `none` is one consultation, which is the shipped behaviour and the state every archived run is
   * in. `3` samples the judgement §13.100.2 measured moving on 24 of 121 answers and returns a strict
   * majority.
   *
   * A string rather than a number at this layer because the artifact's configuration line is a
   * string table and the two values are named: `none` has to be sayable, or "ran the control" and
   * "predates the field" become the same bytes. The product takes a number (`selfConsistency`), and
   * `run-ablation.ts` converts at the boundary.
   */
  selfConsistency?: string | undefined;
  /**
   * How many turns of evidence each roster record carries. `§13.12`'s bound.
   *
   * ## Why this is an option rather than a constant in the entry point
   *
   * It started as a constant in `bench/run-ablation.ts`, and that is the defect
   * `bench-arm-options.ts` was extracted to fix: `bench/**` is excluded from
   * coverage, so a decision written there is a decision no test can reach. Worse,
   * the pre-registration guard (`tools/__tests__/test_preregistration_config.py`)
   * compares the dispatch against `§10.3` by parsing the environment the runner is
   * given -- and a value baked into the entry point never appears in that
   * environment, so the guard could not see it and no artifact could show that the
   * registered bound was the applied one.
   *
   * ## Why the bound exists
   *
   * Run `38003036421` completed all four runs of all five hundred questions and
   * then died writing the JSON with `RangeError: Invalid string length`. The memory
   * arm carries the evidence unbounded -- `admission.ts` declines to truncate, and
   * this arm runs at `sessionBudget: unbounded` -- and carries it **twice**, once
   * in `ablation.featureRetrievedContexts` and once as `questions[].turns[].text`.
   *
   * `evidenceTurns` and `evidenceChars` are **never** reduced, so the measurement
   * `§13.11.3` reads survives any bound; only the carried text is bounded.
   *
   * Defaults to `Number.POSITIVE_INFINITY`, i.e. carry everything, so every prior
   * run's behaviour is unchanged and a caller must opt into a bound.
   */
  evidenceTurnsPerRecord: number;
  /**
   * Whether the prompt budget is spent on retrieval-ranked turns, and by what.
   *
   * §13.16's single remaining variable. Run `38142407062` established that the
   * feature side's loss is not the size of the budget: the prompt carried 4.69% of a
   * 506,338-character mean context (`§13.13`) and the gold turn sat inside what the
   * model read for 11.6% of questions, against a ceiling of 92.1% -- the share of
   * questions whose answer turn is in the bundle at all
   * (`MEASURE-B2-RECALL-CURVE.md`). Everything else about the budget has been
   * measured; whether the turns it spends on are the turns that matter has not.
   *
   * A signal *name* rather than a callback, for the reason `confidenceSignal` gives:
   * the arming is "ranked or not", the callback itself lives in
   * `cortex-eval/src/relevance-index.ts` where it can be tested, and the CLI is
   * excluded from coverage -- so an option taking a function would move the signal
   * into the one file no test can reach. `bench-arm-options.ts` records that
   * defect.
   *
   * Defaults to `none`, i.e. the arrival-order prefix every prior run used, so every
   * prior artifact's meaning is unchanged.
   */
  relevanceSignal: string;
  /**
   * How many turns per question the relevance index scores.
   *
   * Paired with `relevanceSignal` rather than folded into it, because the two are
   * different claims: the name says a ranking was applied, and this says how much of
   * the context the ranking could speak about. `MEASURE-B2-RECALL-CURVE.md` measured
   * `recall = 0.921` at `k = 50` with a flattened curve, so a width at or above that
   * knee is what makes the ranking complete rather than partial -- and a run reported
   * only by name would make a width of `8` and a width of `64` look like one
   * experiment.
   *
   * Defaults to the index's own default, so the CLI does not carry a second copy of
   * the number.
   */
  relevanceTopK: number;
  /**
   * The unit the evidence room is spent in: `turn` or `session`.
   *
   * ## Why this is a third field rather than a second `relevanceSignal` value
   *
   * The signal says **how a turn is scored**; the unit says **what a score buys**. They
   * are different claims about one budget and the experiment needs them to move
   * independently, so §13.27 holds the signal at `retrieval` and moves only this. A unit
   * folded into the signal's name would make a run that changed only the unit
   * indistinguishable, in its own configuration line, from one that changed the scoring.
   *
   * ## Why the name says "relevance" and not "evidence"
   *
   * The unit only has a meaning where the budget is spent by a ranking. With
   * `relevanceSignal: none` the budget buys the arrival-order prefix and there is no
   * ranking for a unit to act on, so the two names must stay adjacent -- a reader who saw
   * `relevanceUnits=session` beside `relevanceSignal=none` would be reading a unit that
   * nothing consumed.
   *
   * Defaults to `turn`, i.e. the behaviour every prior artifact was produced under, so
   * every archived run stays reproducible from the code.
   */
  relevanceUnits: string;
  /**
   * The three parameters anchor restoration ran with, when the signal was `retrieval-anchored`.
   *
   * ## Why these numbers are on the record rather than implied by the signal's name
   *
   * `retrieval-anchored` names a **family of pools**, not one pool. The campaign has already run two
   * points on its decay axis: the first widened each question's pool by its anchors' session
   * neighbourhoods and lost eight MR questions to displacement -- restored turns carried half their
   * anchor's score and outranked hits the retriever had placed far above that anchor (§13.257) -- so
   * the second one steepened the decay. Both dispatches publish `relevanceSignal=retrieval-anchored`,
   * and without this field their artifacts are the same bytes on the one axis that differed.
   *
   * ## Why it is resolved here rather than read from the environment
   *
   * `anchor-recall.ts` owns the three numbers, for the reason it owns the stopping rule: they were
   * chosen against a registered gate rather than tuned per dispatch, and an environment variable
   * would let a dispatch move a parameter the gates were written against without moving a name. The
   * projection is therefore derived from the module's own resolver, so the artifact and the pool
   * cannot disagree -- and a reader comparing two artifacts can see, without the source, which point
   * of the axis produced which number.
   *
   * Absent for every signal other than `retrieval-anchored`, because restoration is the only
   * mechanism whose parameters this field describes. That absence is readable against
   * `relevanceSignal`, which is always present: a signal that names the mechanism beside an absent
   * `anchors` is an artifact written before the field existed, and any other signal is a run that
   * administered no restoration at all. A zeroed object would instead be a third reading -- a
   * mechanism that fired with every parameter zero -- which no dispatch can mean.
   */
  anchors?: { readonly count: number; readonly radius: number; readonly decay: number } | undefined;
  /**
   * Upper bound on the characters one turn may contribute to the prompt, or absent for none.
   *
   * ## Why this is a `number | undefined` rather than a number with a sentinel
   *
   * `Infinity` would be the natural "no cap" and it is wrong here for the reason
   * `sessionBudget` gives: it would make the field always present, and §13.67's whole claim
   * is that archived runs carried **no cap at all**. An absent field says that; an infinite
   * one says "capped at infinity", which is a configuration nobody chose and which would
   * make the artifact's config line claim a treatment on every prior run.
   *
   * ## Where it reaches
   *
   * `CortexMemoryOptions.maxTurnChars` and from there the renderer, so it applies on every
   * route including the multi-session one. It is presentation only: `lastRetrievedContext`,
   * the roster and every coverage count describe the turns as they arrived, because a
   * record that described the capped text would report a prompt the model never read with a
   * number that looks like a coverage measurement.
   */
  maxTurnChars?: number | undefined;
  /**
   * Which routes the per-turn cap reaches. Every route when the run names none.
   *
   * Present rather than folded into `maxTurnChars`, because §13.72's result is that the width and
   * the reach are different claims about the same cap and this experiment moves only the second.
   * An empty list is a reach of nothing -- a run that configures a cap it does not apply -- and is
   * kept distinct from absent so the config line can tell a reader which of the two it was.
   */
  maxTurnCharsRoutes?: readonly string[] | undefined;
  /**
   * Whether a turn the cap cut says so: `'none'` (the default, and every archived run) or
   * `'ellipsis'`.
   *
   * §13.187's finding, registered as §13.187.6D. One of the five durable MR declines --
   * `a4996e51` -- is not a retrieval miss: the turn that answers it was **delivered and cut
   * mid-sentence** by `maxTurnChars`, and the contract tells the reader to decline when an
   * operand is missing. The reader was right and the prompt was wrong, so the treatment is a
   * mark of omission at the cut rather than a different retrieval.
   *
   * A `string` rather than the product's union, for the reason `promptContract` and `ask` are:
   * `cortex-memory` is imported type-only here for the acyclicity rule, and the value is
   * validated against `TURN_CUT_MARKERS` at parse time, so the cast at the boundary in
   * `bench/run-ablation.ts` states a checked fact rather than widening an option.
   *
   * Carried beside `maxTurnChars` and refused without it, because the marker describes a cut:
   * a run that named the marker and no cap would publish `turnCutMarker=ellipsis` over a prompt
   * that never cut anything, which is the §7.4 defect the guards in this file exist to prevent.
   */
  turnCutMarker?: string | undefined;
  /**
   * Which slice of a long turn the per-turn cap keeps: `'head'` (absent, and every archived prompt) or
   * `'match'`.
   *
   * The cap decides how much of a turn a prompt carries; this decides which characters, and the two are one
   * decision's halves -- which is why it rides the cap's value rather than a dispatch input of its own: the
   * workflow sits one input below GitHub's ceiling and the suite forbids sitting at it.
   *
   * `'match'` spends the same characters on the window around the question's densest lexical match and marks
   * every elision. It is **not** a cost lever: the width does not move, so neither does the bill. What it
   * answers is the measurement in `MEASURE-TURN-WINDOW.md` -- a ninth of the delivered blocks on this arm
   * reach the cap, and a head cut chooses them by position rather than by the question.
   *
   * A `string` rather than the product's union for the reason `turnCutMarker` is, validated against
   * `TURN_WINDOWS` at parse time.
   */
  turnWindow?: string | undefined;
  /**
   * Whether a capped turn prints whole or by one of three forms: `'raw'` (the registered arm) or `'layered'`.
   *
   * The width says **how many** characters a turn may spend; this says **what the turn becomes**. They are
   * two axes because both measured cost routes -- the room table and the width plan -- paid for a smaller
   * bill with accuracy, so the remaining lever is not a smaller room but a denser rendering inside the same
   * one. `DESIGN-C7-RESOLUTION-LAYERING.md` holds the design and `§14.133.2` the six criteria.
   *
   * A `string` rather than the product's union for the reason `turnWindow` is, validated against
   * `RESOLUTIONS` at parse time. Its own variable rather than a third value in the width's grammar: a run
   * that changed only the form would otherwise publish the same width and marker as one that changed only
   * the width, and the two are different experiments.
   */
  resolution?: string | undefined;
  /**
   * The extraction state: `'none'` (the shipped rendering, what every archived artifact printed) or
   * `'atoms'` (`PREREGISTRATION-EXTRACTION.md`'s treatment).
   *
   * A `string` rather than a boolean for the reason `resolution` is one: the control is a **named state** the
   * artifact has to be able to spell, and a boolean's `false` cannot be distinguished from "predates the
   * field" on an archived record.
   *
   * Optional on the type and always written by `cortextMemoryArmOptions`, for the reason every field in this
   * block is: partial objects are built by hand in tests and by any future entry point, and
   * `toMemoryArmConfig` defaults an absent one to `none` -- the state those callers were in.
   */
  extraction?: string | undefined;
  /**
   * The evidence budget in UTF-16 code units, or absent for the product default.
   *
   * What the default *is* has moved (24,000 before §13.82, 48,000 after), which is why an absent
   * field is no longer the whole statement: `effectivePromptChars` on the artifact records the room
   * every route assembled under, so a reader never has to resolve the default at the time of the
   * run from a constant that has since changed.
   *
   * A separate axis from `maxTurnChars`, and the pair is what §13.80 separated: the cap decides how
   * much of one turn is shown, the budget decides how many turns fit. Lowering the cap buys room by
   * destroying text; raising the budget buys room by spending tokens — and only the second has no
   * measured floor.
   */
  maxPromptChars?: number | undefined;
  /**
   * The evidence budget per route, overriding {@link maxPromptChars} for the routes it names.
   *
   * A room is not a depth: at 48,000 characters `41546569106` delivered 61 turns on `flat` (723
   * characters each) and 179 on `temporal` (205 each), so one number is five different amounts of
   * ranking paid for. Coverage -- the share of in-pool gold inside the delivered depth, recomputed
   * from that artifact's own `goldOverlap.goldRanks` -- runs 84.2% to 93.6% across the five routes
   * for the same reason. §13.239 registers the redistribution this field makes expressible.
   *
   * A plain record rather than a typed one, for the reason `maxTurnCharsRoutes` is a `string[]`:
   * `cortex-memory` is imported type-only here under the acyclicity rule, so the route names are
   * validated against this module's own copy at parse time and the cast at the boundary in
   * `bench/run-ablation.ts` states a checked fact.
   */
  maxPromptCharsByRoute?: Readonly<Record<string, number>> | undefined;
  /**
   * The per-question evidence budget (`03` §14.126, `C6`), or absent for the route's room.
   *
   * Three numbers rather than one, and the split is the mechanism rather than a convenience:
   * `coverage` is the share of a question's relevance mass the delivered evidence must explain,
   * `floorChars` is the smallest budget the plan will fund, and `renderMargin` inflates a raw prefix
   * length to the rendered length the prompt will actually spend. `cortex-memory` owns the type and the
   * arithmetic; this module carries a **structural** copy because the dependency runs type-only here
   * under the acyclicity rule, so the cast at the boundary in `bench/run-ablation.ts` is checked by the
   * compiler rather than asserted.
   *
   * Absent means the route's room is the only bound, which reproduces every archived artifact byte for
   * byte -- the property the whole campaign's comparability rests on.
   */
  widthPlan?: WidthPlan | undefined;
  /**
   * The turn roles the evidence may be built from, or absent for every role.
   *
   * §13.82's measurement, not a hypothesis: 51.9% of the multi-session route's rendered room is
   * assistant turns, while the reference pipeline reaches 85.95% on that capability at half the
   * budget by reading user turns only. `['user']` is the treatment §13.83 registers.
   *
   * Absent rather than an all-roles list, for the reason `maxTurnChars` is absent rather than
   * infinite: every archived run is the absent state, and a present list would make the config
   * line claim a filter on runs that had none.
   */
  evidenceRoles?: readonly string[] | undefined;
  /**
   * Which routes the role filter reaches. Every route when the run names none.
   *
   * Projected even when {@link CortexMemoryArmOptions.evidenceRoles} is absent, so the artifact
   * always answers what the filter *would* have reached.
   */
  evidenceRolesRoutes?: readonly string[] | undefined;
};

/** The signal names `CORTEX_MEMORY_CONFIDENCE` accepts, and what each supplies. */
const CONFIDENCE_SIGNALS = {
  /** No callback: `confidence` stays at `createMemory`'s `1`. The pre-§50 behaviour. */
  none: 'none',
  /** `min(1, turn.length / 2000)`, the only model-free signal this round ships. */
  length: 'length',
} as const;

/** The signal a run gets when it does not name one. */
const DEFAULT_CONFIDENCE_SIGNAL = CONFIDENCE_SIGNALS.none;

/**
 * The relevance signals `CORTEX_MEMORY_RELEVANCE` accepts, and what each supplies.
 *
 * `none` is the arrival-order prefix and `retrieval` is `buildRetrievalRelevanceIndex`
 * over the arm's own embedding backend. Both are names, not functions, for the layering
 * reason `CortexMemoryArmOptions.relevanceSignal` records.
 */
const RELEVANCE_SIGNALS = {
  /** No callback: the budget buys the first turns that arrived. The pre-§13.17 behaviour. */
  none: 'none',
  /** Cosine against the question, from the same bi-encoder the reference pipeline uses. */
  retrieval: 'retrieval',
  /**
   * Dense cosine fused with a rare-keyword channel, by reciprocal rank.
   *
   * ## Why this is a second value and not an edit to `retrieval`
   *
   * §13.62's partition put the loss where it had not been located before: across MR's 3663
   * gold turns, **1026 were never surfaced by the ranker** and 903 were surfaced and cut by
   * the budget, and the same ordering holds for all five capabilities. So the pool's reach
   * is the larger constraint, and `k = 256` failing to raise coverage (§13.54) says the
   * missing turns are not merely just below the cut -- they score far below it.
   *
   * `retrieveTopKByQueriesHybrid` already exists in `retrieval.ts`: it adds the turns
   * carrying a rare keyword from the question and fuses the two rankings by reciprocal
   * rank, so a turn that is BOTH lexically identifying and semantically close outranks one
   * with a single signal. It was written for the reference pipeline's own recall curve and
   * has never been the arm's ranking.
   *
   * Editing `retrieval`'s meaning instead would make every archived artifact ambiguous
   * about which mechanism produced it, which is the rule `RELEVANCE_UNITS` states for
   * `session`: a value whose meaning changed between two runs makes both unreadable.
   */
  'retrieval-hybrid': 'retrieval-hybrid',
  /**
   * Each **session** scored as one unit, projected onto its turns.
   *
   * ## Why this is a signal and not a fourth `relevanceUnits` value
   *
   * `session` in `RELEVANCE_UNITS` ranks *turns* and then takes the largest prefix of whole sessions
   * that fits; run `39699987781` measured it losing 11 questions to the turn unit. What the
   * reference pipeline does is different — one embedding per session, top-k sessions — and no value
   * of the unit could express it, because the unit decides what the budget buys while this decides
   * what the ranking is over.
   *
   * Pair it with `relevanceUnits=session`: a score constant inside a session makes the unit's own
   * "rank by best-scoring turn" rule rank by session, which is the point. On `turn` units the
   * constant score degenerates to arrival order, so the two are meant to travel together and the
   * registration fixes both.
   */
  'retrieval-session': 'retrieval-session',
  /**
   * `retrieval-hybrid`, then its pool widened by each anchor's session neighbourhood.
   *
   * ## Why this is a signal and not a wider `topK`
   *
   * §13.54 already spent the width: `k = 256` did not raise coverage, because the missing turns
   * are not below the cut -- they are far below it. §13.255.2 then located the population exactly:
   * for **145** of 500 questions the gold turn that never arrived is one the ranking never
   * surfaced, and §13.254.3 showed not one of MR's missing questions is room-limited. A count asks
   * for the **property** ("how many", "in total") while its evidence states the **items**, so the
   * members of the set score far under a cut no width can reach.
   *
   * So the pool is widened by *construction* instead: a few anchors chosen by question coverage and
   * lexical novelty, then each anchor's own session neighbourhood restored verbatim
   * (`anchor-recall.ts`, after Chain on Demand, arXiv:2611.02480). Both §13.254.5 gates are
   * structural rather than promised: **0** added model calls, and **0** added prompt characters --
   * restoration changes which turns the ordering knows, not how much room the reader gets.
   *
   * ## Why the name carries it rather than a flag
   *
   * The artifact's `relevanceSignal` is the only place a reader can see which operation produced a
   * pool, and `relevanceTopK` cannot express "the pool was widened after retrieval". A boolean
   * beside `retrieval-hybrid` would make two runs comparable only if a reader also compared the
   * flag, which is the shape of the defects §13.63 and §13.27 both fixed by naming the mechanism.
   */
  'retrieval-anchored': 'retrieval-anchored',
  /**
   * The product's own retrieval stack, ranking the turns with no index handed to it.
   *
   * ## Why this value has to exist
   *
   * Every signal above is built by **this package** (`relevance-index.ts`, `session-relevance.ts`) and
   * handed to the product as a synchronous callback. That arrangement was right when the product could not
   * rank, and it became a product problem the moment `CortexMemory` grew one: `SearchIndex` -- postings over
   * `contentTerms`, a vector channel through an injected batch embedder, reciprocal-rank fusion, an optional
   * cross-encoder pass -- has unit tests and two acceptance rows (`C5`/`C6`) and **no measured run**, because
   * no dispatch could reach it. A capability whose only evidence is a synthetic four-turn corpus is a
   * capability whose behaviour on 500 real questions is unknown, and the artifact of every run so far cannot
   * say whether it would have helped.
   *
   * ## What moves, and what it refuses to move
   *
   * The product builds the index over the turns of the question it is answering and returns a lookup; the
   * arm supplies the embedder and the width and nothing else. So this value is a comparison of two
   * **rankings**, not of two prompts: the window, the cap, the rendering and the ask are held at whatever the
   * dispatch names, which is what makes a delta here attributable to the retrieval stack.
   *
   * It refuses three things on purpose. It is not a wider `retrieval` (the mechanism is different: fusion
   * over a lexical channel is a second signal, not more of one). It does not restore an anchor's
   * neighbourhood (`retrieval-anchored` owns that, and mixing the two would make a delta unattributable to
   * either). And it does **not** accept a dispatched `relevanceFor`: the two are the same slot in the
   * product, and an arm that passed both would silently run the override it did not mean to test -- which is
   * why the run refuses the combination rather than picking one.
   *
   * ## What it costs, which is the other half of the reading
   *
   * The corpus arrives per question, so the index is built per question. `CortexMemory` owns one
   * `EmbeddingCacheStore` for its lifetime, so on a corpus that repeats the second question embeds its query
   * and nothing else. On LongMemEval-S each question brings its own haystack, so the memo may save nothing at
   * all -- and that is a finding rather than a defect, which is why the artifact carries `embedTexts` and
   * `memoHits` as counted numbers instead of an argument about them. `C5` is the same property measured on a
   * corpus that does repeat; this is the measurement that says whether repetition is the real case.
   */
  'self-index': 'self-index',
} as const;

/** The signal a run gets when it does not name one. */
const DEFAULT_RELEVANCE_SIGNAL = RELEVANCE_SIGNALS.none;

/**
 * The units `CORTEX_MEMORY_RELEVANCE_UNITS` accepts, and what each supplies.
 *
 * Separate from `RELEVANCE_SIGNALS` rather than a second value of it, for the reason
 * `CortexMemoryArmOptions.relevanceUnits` records: the signal says how a turn is scored
 * and this says what a score buys.
 *
 * `session` and `session-fill` are read by the multi-session route alone. `buildPrompt` is
 * handed no session boundary, so a selection in sessions cannot be expressed on flat,
 * temporal, knowledge-update, abstention or assistant -- which is what makes each dispatch
 * a single-variable one rather than a claim about five routes at once.
 *
 * `session` is **frozen**: it is the rule run `38753835652` measured, it lost, and it stays
 * reachable so that reading is reproducible from the code that produced it. §13.31's repair
 * is a third value rather than an edit to this one, for exactly that reason -- a value whose
 * meaning changed between two archived runs would make both artifacts ambiguous.
 */
const RELEVANCE_UNITS = {
  /** The budget buys individual turns wherever they score highest. The pre-§13.27 behaviour. */
  turn: 'turn',
  /**
   * The same unit and the same ranking, spending the room on the next turn that fits.
   *
   * `MEASURE-UNSPENT-ROOM.md`. `turn` returns the largest fitting **prefix**, so a turn that does not
   * fit ends the pass and the room behind it is returned to nobody -- a mean of 1,356 characters on the
   * four routes with no per-turn cap, up to 13,817 on one question. The rule was refuted for sessions by
   * `38753835652` (+25.75pp became +17.80pp) and `session-fill` is its repair; the turn unit kept it, and
   * no artifact has measured the difference since.
   *
   * Read on every route, unlike the session units, because a rule about **how the room is spent** needs
   * no session boundary -- `buildPrompt` forwards it, which is the one line that makes the unit
   * observable on the five flat capabilities.
   */
  'turn-fill': 'turn-fill',
  /** The budget buys whole sessions, ordered by their best-scoring turn, on the prefix rule. */
  session: 'session',
  /** The same, skipping a session that does not fit instead of ending the pass on it. */
  'session-fill': 'session-fill',
  /**
   * The budget buys an anchor and its same-session neighbourhood, `±2` turns on each side.
   *
   * §13.286. Distinct from `retrieval-anchored`, which also restores neighbourhoods, and the
   * difference is where they land: that signal puts restored turns **into the pool**, where they
   * compete on a decayed fraction of their anchor's score and displace hits the retriever ranked
   * above them (§13.257 lost eight MR questions that way). Here the neighbourhood is bought
   * **with** the anchor, indivisibly, so the neighbours are never ranked and cannot displace
   * anything -- which is the whole point, because §13.283 measured that the MR turns still
   * missing carry `goldRanks = -1`: they were never ranked to begin with.
   *
   * The radius is not an input, deliberately. It is the reference implementation's frozen
   * `expand window ±2` (`cod/expand.py`), the workflow is at its dispatch-input ceiling, and a
   * radius axis would be a second variable in a dispatch whose value is that it has one.
   */
  'anchor-window': 'anchor-window',
  /**
   * The budget buys whole sessions, ordered by **the joined text's own** score rather than by their best
   * turn's, on the same prefix rule as `session`.
   *
   * `PREREG-SESSION-TEXT-UNIT.md`. `session` ranks a session by the maximum of its turns' scores, which is
   * what `MEASURE-MR-UNITS.md` measured at −28 questions; the reference pipeline it is measured against
   * embeds *the session's concatenated text, one embedding* instead, and this arm could not express that
   * until now. Two estimators, not two spellings: a maximum is decided by the single best-matching
   * sentence, so a session holding one incidental match outranks a session that is about the question.
   *
   * `session` stays frozen beside it rather than being redefined, for the reason §13.31 gives: a value whose
   * meaning changed between two archived runs makes both artifacts ambiguous.
   */
  'session-text': 'session-text',
} as const;
/**
 * This table mirrors the product's `RelevanceUnits`, and it is **not** the enforcement point.
 *
 * `cortex-eval` does not depend on `cortex-memory` — the edge runs the other way, through that package's
 * `bench/` — so a `satisfies Record<RelevanceUnits, …>` is not available here. The enforcement lives on the
 * side that can see the union: `cortex-memory/bench/run-ablation.ts` declares
 * `Record<RelevanceUnits, RelevanceUnits | undefined>`, so a sixth unit fails to compile there until it is
 * forwarded. Missing a row **here** fails loudly too, one layer out: `readRelevanceUnits` refuses an
 * unlisted name instead of defaulting to `turn`, which is the §13.32 defect that produced a `session-fill`
 * artifact describing the turn unit.
 */

/** The unit a run gets when it does not name one. */
const DEFAULT_RELEVANCE_UNITS = RELEVANCE_UNITS.turn;

const THRESHOLD_VARIABLE = 'CORTEX_MEMORY_THRESHOLD';
const RETRIEVAL_THRESHOLD_VARIABLE = 'CORTEX_MEMORY_RETRIEVAL_THRESHOLD';
const BUDGET_VARIABLE = 'CORTEX_MEMORY_SESSION_BUDGET';
const SOURCE_TRUST_VARIABLE = 'CORTEX_MEMORY_SOURCE_TRUST';
const CONFIDENCE_VARIABLE = 'CORTEX_MEMORY_CONFIDENCE';
/**
 * The variable naming the **evidence source** for this run: the shipped corpus, or the
 * gold sessions alone (`oracle-evidence.ts`).
 *
 * Not a treatment and therefore not an arm input in the usual sense: it changes what the
 * reader is handed, not what the product does with it, and its number is a *ceiling* rather
 * than an accuracy. It is read here anyway, with the other arm options, because every layer
 * that would otherwise have to carry it -- the dispatch script, the workflow, the artifact --
 * already carries this block, and a switch read at the bench entry point could not be seen
 * by the pre-registration guard.
 */
const ORACLE_EVIDENCE_VARIABLE = 'CORTEX_MEMORY_ORACLE';
/**
 * The variable naming how many turns of evidence each record carries.
 *
 * `§13.12`'s bound. It is an environment variable rather than a constant in the
 * entry point because the pre-registration guard compares the DISPATCH against
 * `§10.3`, and a value that never reaches the environment is a value the guard
 * cannot see -- so a run could apply a bound the registration does not name and
 * no artifact would show it. See `CortexMemoryArmOptions.evidenceTurnsPerRecord`.
 */
const EVIDENCE_BOUND_VARIABLE = 'CORTEX_MEMORY_EVIDENCE_TURNS';
/**
 * The variable naming the §12.5 evidence-rendering experiment.
 *
 * Separate from `CONFIDENCE_VARIABLE` because the two answer different questions about
 * different layers: confidence is an *admission* input (which turns survive the value
 * gate) and the contract is a *presentation* input (what the surviving turns look like
 * to the model). A run that moved both would confound §12.5 with §11's registration.
 */
const PROMPT_CONTRACT_VARIABLE = 'CORTEX_MEMORY_PROMPT_CONTRACT';

/** Names the instruction block the arm asks with (§13). */
const ASK_VARIABLE = 'CORTEX_MEMORY_ASK';

/**
 * Names the relevance signal the prompt budget is spent under (§13.16).
 *
 * Its own variable rather than a reuse of `CORTEX_MEMORY_CONFIDENCE`, because the two
 * move different decisions: confidence is an **admission** input (which turns survive
 * the value gate) and this is a **selection** input (which admitted turns the budget
 * buys). `cortex-memory/src/types.ts` states the same boundary from the product side --
 * a signal that moved admissions would put two variables in a run whose whole value is
 * that it has one.
 */
const RELEVANCE_VARIABLE = 'CORTEX_MEMORY_RELEVANCE';

/**
 * Names the unit the relevance budget is spent in (§13.27).
 *
 * Its own variable rather than a second value of `CORTEX_MEMORY_RELEVANCE`, because the
 * artifact's configuration line has to be able to say which of the two moved. A run that
 * changed only the unit and one that changed only the scoring would otherwise publish the
 * same key with the same value, and the two are different experiments.
 */
const RELEVANCE_UNITS_VARIABLE = 'CORTEX_MEMORY_RELEVANCE_UNITS';

/**
 * Names how many turns per question the relevance index scores.
 *
 * Separate from the signal for the reason the signal is separate from confidence: the
 * name and the width are different claims, and a run that moved both would report a
 * ranking whose extent is unknown.
 */
const RELEVANCE_TOP_K_VARIABLE = 'CORTEX_MEMORY_RELEVANCE_TOP_K';

/**
 * How the product's lexical channel values a query term: `flat` (registered), `idf`, or `bm25`.
 *
 * Its own variable rather than a value of `CORTEX_MEMORY_RELEVANCE`, because `self-index` names **who**
 * ranks and this names **what a term is worth**: a run that changed only the weighting would otherwise
 * publish the same key with the same value as one that changed only the ranking's owner, and the two are
 * different experiments. §13.379 records the measurement that made it an axis -- twenty of `S14`'s
 * twenty-one zero-recall questions carried a gold turn that a distractor repeating the question's generic
 * words outranked, which is a statement about term value rather than about who computes the order.
 */
const SESSION_CLOCK_VARIABLE = 'CORTEX_MEMORY_SESSION_CLOCK';
/** The switch the boundary clock accepts. Named rather than `true`/`false`, for the reason the weighting is. */
const SESSION_CLOCKS: readonly string[] = ['off', 'on'];
/**
 * What a run that names nothing gets.
 *
 * `off` because the mechanism is unmeasured: an artifact that spelled nothing must be the arm every
 * published number was produced under, and `on` has a reading of its own to earn first.
 */
const DEFAULT_SESSION_CLOCK = 'off';

/**
 * The L2 scene navigation producer: `off` (registered), `extractive` or `model`.
 *
 * Its own variable rather than a value of `CORTEX_MEMORY_EXTRACTION`, because the two name different
 * layers: extraction is L1 (atoms printed instead of turns) and this is L2 (one navigation line per
 * session, above untouched evidence). A run that moved both under one key could not say which layer
 * produced a delta, and the shipped default is `off` because every archived artifact was produced under it.
 */
const L2_SUMMARIES_VARIABLE = 'CORTEX_MEMORY_L2_SUMMARIES';

/** The three producers the arm accepts, in the order the refusal message lists them. */
const L2_SUMMARIES: readonly string[] = ['off', 'extractive', 'model'];

/** What a run that names nothing gets: no block, byte for byte. */
const DEFAULT_L2_SUMMARIES = 'off';
const LEXICAL_WEIGHTING_VARIABLE = 'CORTEX_MEMORY_LEXICAL_WEIGHTING';

/** The two weightings the product documents, in the order the message lists them. */
const LEXICAL_WEIGHTINGS: readonly string[] = ['flat', 'idf', 'bm25'];

/** The registered weighting: every content term worth one, which is what every archived artifact used. */
const DEFAULT_LEXICAL_WEIGHTING = 'flat';
const LEXICAL_ANALYSIS_VARIABLE = 'CORTEX_MEMORY_LEXICAL_ANALYSIS';

/** The two analyses the product documents, in the order the refusal message lists them. */
const LEXICAL_ANALYSES: readonly string[] = ['none', 'english'];

/**
 * The registered analysis: surface words, which is what every archived artifact matched on.
 *
 * Its own variable rather than a value of `CORTEX_MEMORY_LEXICAL_WEIGHTING`, because the two name different
 * questions about the same channel: the weighting says what a term is **worth**, the analysis says what two
 * terms **are**. A run that changed only the key would otherwise publish the same weighting as one that
 * changed only the price, and the two are different experiments.
 */
const DEFAULT_LEXICAL_ANALYSIS = 'none';

/**
 * Whether a capped turn prints whole or by one of three forms (`C7`).
 *
 * Its own variable rather than a third name in the width's grammar, because the width says **how many**
 * characters a turn may spend and this says **what the turn becomes**: a run that changed only the form
 * would otherwise publish the same width and the same marker as one that changed only the width, and the
 * two are different experiments. The design is `DESIGN-C7-RESOLUTION-LAYERING.md`; the criteria are
 * `§14.133.2`; the ceilings are ratios of the width, which is why `layered` without a width is refused by
 * the product rather than defaulted here.
 */
const RESOLUTION_VARIABLE = 'CORTEX_MEMORY_RESOLUTION';
/** The two renderings the product documents, in the order the refusal message lists them. */
const RESOLUTIONS: readonly string[] = ['raw', 'layered'];
/**
 * What a run that names nothing gets: the **control**, which is the rendering every archived artifact used.
 *
 * ## What changed underneath this constant, and what did not
 *
 * `45543010618` adopted `layered` into the product (`REGISTERED_ARM.resolution`), so the product's default
 * and this constant are now deliberately different values answering different questions:
 *
 * - the product defaults a treatment because a customer calling `assembleMemory` should get the arm with a
 *   reading;
 * - this arm defaults the **control**, because the value here describes what one dispatch administered, and
 *   a dispatch that names nothing administered the rendering every published number was produced under.
 *
 * The dispatcher writes the variable explicitly before every run (`dispatch-cortex-memory-ab.py`), and since
 * `§236.149` it writes the **adopted** value when the operator names nothing -- because the old default was
 * this constant, and a dispatch that fell back to it measured the control under the arm's name twice
 * (`45636994046` charged a treatment with a +7-`MR` rendering and read `-4.96` for a `+0.83` change;
 * `48097729235` was written with `resolution=raw` because the shell that dispatched it did not export the
 * variable). The workflow's own fallback moved with it.
 *
 * Two routes still reach this constant, and both are the reason it cannot move: a local run that names
 * nothing, and -- the one that matters -- the **control side of a one-flag pairing**, which the harness
 * builds from the feature side's env var against this default. `semantic-carry.yml` sets
 * `CORTEX_MEMORY_RESOLUTION=layered` for `pairing=resolution`, so if this default were also `layered` that
 * pair would render both sides by form and administer nothing while reporting a delta.
 * `tools/arm-adoptions.json` records which arm ships, and `test_resolution_wiring.py` holds the dispatcher's
 * default, the workflow's fallback and the registration gate to that record in both directions.
 *
 * It is also why the value is always projected rather than spread conditionally: `raw` is a state this
 * campaign dispatches as its control, so a run that spelled it and a run that predates the field must not be
 * the same bytes.
 *
 * ## What this constant cost, and why the refusal lives in the pairing tool
 *
 * `45636994046` dispatched the clock-axis ask through `benchmark-cortex-memory.yml`, named no resolution, and
 * rendered this constant. Its artifact says `resolution=raw`, which is true; the archived arm it was compared
 * against renders `layered`, which that artifact also says. Both files were honest and the **comparison** was
 * not: it charged the ask with a rendering worth `+7` `MR` questions and recorded `-4.96` points for a change
 * worth `+0.83`. This is exactly the case the paragraph above describes -- *"that run measures the control, and
 * its artifact says `resolution=raw`, which is true"* -- and describing it was not enough, because the sentence a
 * reading needs is not about one artifact but about the pair. `tools/paired-delta-census.mjs` now compares
 * `memoryArmConfig` across two artifacts and refuses to print a table while they differ outside a declared axis,
 * which is the one check a single run cannot perform on itself.
 */
const DEFAULT_RESOLUTION = 'raw';

/**
 * The per-turn character cap: how much of one turn the prompt may show.
 *
 * §13.67 registered it from a measurement rather than from a hypothesis. §13.34.3 argued the
 * evidence room is not the constraint, on **counts** -- a median of 26 turns in the window
 * against a median gold set of 24 -- and `--turns` on the adopted run's artifact showed the
 * other half: the delivered turns have a **median of 272 characters** with a p90 of 2,305,
 * so 26 of them are 7,072 characters in a 24,000-character room. The room is spent on a
 * tail, which is why the cut that decides coverage falls at rank 26 while the pool holds 64.
 *
 * Separate from every other variable on this arm because it is the only one that changes
 * **how much of a turn** fits rather than **which turns** are chosen: the ranking, the unit,
 * the pool width and the gate all stay where §13.27-§13.66 put them.
 */
const MAX_TURN_CHARS_VARIABLE = 'CORTEX_MEMORY_MAX_TURN_CHARS';

/**
 * The evidence budget in UTF-16 code units: how many characters one prompt may hold.
 *
 * ## Why this input did not exist until §13.81
 *
 * `DEFAULT_MAX_PROMPT_CHARS` was 24,000 and every run before §13.82 used it, so every experiment up
 * to then traded truncation against room **inside** that budget. §13.213 has since raised the
 * constant to 48,000 -- the budget this variable's every published run already passed -- so the
 * sentence above is history rather than a description of the default. §13.80 found the trade's floor: at
 * a 200-character cap the room reached 100 turns and MR fell to 29 of 121, because a 223-character
 * mean turn is a fragment and the model declines from fragments. The only way past the floor is to
 * raise the budget, and until this variable existed the arm could not express that.
 *
 * **"Every run used it" stopped being true when this variable was added**, and the sentence stayed
 * in this comment for long enough that it misdescribed the archive: of the seventeen artifacts on
 * disk, ten ran at 48,000, six at 96,000 and one at the default. Absent still means the product
 * default — and the default is now the exception rather than the rule, which is why the resolved
 * room is written down per route as `effectivePromptChars` instead of being left to this field's
 * absence. The gap between the default and the dispatched widths is the subject of
 * `AUDIT-BENCHMARK-WALLCLOCK.md` §7.
 */
const MAX_PROMPT_CHARS_VARIABLE = 'CORTEX_MEMORY_MAX_PROMPT_CHARS';

/**
 * §14.126's per-question evidence budget (`C6`), as the **third shape** of the budget input.
 *
 * ## Why it rides `CORTEX_MEMORY_MAX_PROMPT_CHARS` instead of taking an input of its own
 *
 * The same reason `turnCutMarker` rides the cap and the route map rides this one: the workflow sits at
 * **24 of GitHub's 25 dispatch inputs** and `tools/__tests__/test_dispatch_inputs.py` forbids sitting at
 * the ceiling. The three shapes cannot be confused, and the character that decides is what makes that
 * true rather than a heuristic:
 *
 *   `<digits>`                 -- a scalar room (no `:`, no `=`)
 *   `<route>:<chars>,...`      -- a per-route room (contains `:`, no `=`)
 *   `coverage=...[,floor=...]` -- this plan (contains `=`)
 *
 * ## The grammar
 *
 *   `coverage=<0,1>[,floor=<chars>][,margin=<multiplier>]`
 *
 * `coverage` is required: a plan with no target is a plan with no reading, and defaulting it would make
 * an artifact unable to say what share of the relevance mass its cut was asked to explain. `floor`
 * defaults to 4,000 and `margin` to 1.15, both of them the registered values in `03` §14.126.2; naming
 * either is an override rather than a second experiment.
 *
 * ## Why every malformed input is refused
 *
 * The shapes this parser rejects -- an unknown key, a value that is not a number in range, a missing
 * `coverage`, a key named twice -- would all leave the run at its route's full width while the
 * artifact's config line claimed a cut. That is the same failure `§14.131` found in the sampler: an
 * input that parsed as empty and made two arms look like one configuration.
 */

/** The registered floor, in rendered evidence characters. One sixth of the narrowest route's room. */
const WIDTH_PLAN_DEFAULT_FLOOR = 4_000;

/** The registered margin between a prefix's raw length and its rendered length. */
const WIDTH_PLAN_DEFAULT_MARGIN = 1.15;

/**
 * What the cap's value may also say: whether the cut it makes is visible.
 *
 * ## Why this rides on the cap's value instead of an input of its own
 *
 * The workflow sits one input below GitHub's 25-input ceiling and the suite **forbids** sitting
 * at the ceiling, so the campaign's rule for a new knob is a new **value** -- the same rule that
 * put `bare` and `recover` on `cortex_memory_review_pass`. This is the rare case where the
 * carrier is also the truer shape: a marker without a cap cannot mark anything, so the grammar
 * makes the impossible combination unexpressible rather than guarding against it at runtime.
 *
 * ## The grammar
 *
 *   `<width>`            -- cap at `<width>`, silent cut: the historical rendering
 *   `<width>:<marker>`   -- cap at `<width>`, the cut says so; `<marker>` is `none` or `ellipsis`
 *   `none`, or blank     -- no cap at all, which is what every archived run was produced under
 *
 * The width is still parsed by the same guard with the same message, so a dispatch that names
 * `0` or `1.5` is refused for the reason it always was. A malformed marker is refused rather
 * than ignored: a run dispatched to mark its cuts that rendered them silently would publish an
 * unchanged number reading as evidence that the mark does not matter, and only its own config
 * line would show the difference.
 *
 * The artifact records the two halves as **separate fields** (`maxTurnChars`, `turnCutMarker`),
 * so the compound syntax exists only at the dispatch boundary -- which is the only layer that has
 * a ceiling -- and no reader of an artifact has to parse it back apart.
 */
/**
 * Which routes the per-turn cap reaches: `all`, `none`, or a comma-separated list of route names.
 *
 * §13.72 measured one cap over every route and got `+13` on MR and `−30` on IE in the same run, so
 * the reach is a separate dispatched value rather than a wider default or a different width. The
 * accepted names are `TURN_CAP_ROUTES` below, which is this package's copy of the product's
 * vocabulary -- the dependency runs the other way, so the names are declared twice and
 * `tools/__tests__/test_ask_table_parity.py` asserts the two copies agree.
 */
const MAX_TURN_CHARS_ROUTES_VARIABLE = 'CORTEX_MEMORY_MAX_TURN_CHARS_ROUTES';

/**
 * The marker names the cap's value may carry, and this module's copy of the product's
 * `TurnCutMarker`.
 *
 * Declared twice for the reason `TURN_CAP_ROUTES` is -- the dependency runs the other way, so
 * `cortex-eval` cannot import the product's union -- and the parity test in `tools/__tests__`
 * asserts the two copies agree on the names they accept.
 */
const TURN_CUT_MARKERS: Record<string, true> = { none: true, ellipsis: true };

/** The marker a run gets when it does not name one: the historical rendering, byte for byte. */
const DEFAULT_TURN_CUT_MARKER = 'none';

/**
 * The windows the cap's value may carry, and this module's copy of the product's `TurnWindow`.
 *
 * Declared here for the reason `TURN_CUT_MARKERS` is: the dependency runs the other way, so `cortex-eval`
 * cannot import the product's union, and the parity test in `tools/__tests__` asserts the two copies agree.
 *
 * `head` is accepted as a spelling even though it is the default, because a dispatched control arm has to be
 * able to say which window it ran -- the same argument that makes `turnCutMarker` always present on the
 * artifact.
 */
const TURN_WINDOWS: Record<string, true> = { head: true, match: true };

/**
 * Which turn roles the evidence may be built from: `all` (the identity), or a comma-separated
 * list drawn from the roles this dataset's haystack can carry.
 *
 * §13.82 measured the composition of the 48,000-character room and found **51.9% of the
 * multi-session route's rendered characters are assistant turns**, against a reference pipeline
 * that reaches 85.95% on the same capability at half the budget by restricting retrieval to user
 * turns. §13.83 registers this as the variable.
 *
 * `all` rather than `none` for the identity, because the product refuses an empty role list: an
 * empty list admits nothing and would spend a decline per question, so "no filter" has to be
 * expressible and it is expressed by naming no roles.
 */
const EVIDENCE_ROLES_VARIABLE = 'CORTEX_MEMORY_EVIDENCE_ROLES';

/**
 * Which routes the role filter reaches: `all`, `none`, or a comma-separated list of route names.
 *
 * Scoped from the start for §13.73's two reasons: a global filter moves three capabilities that
 * are not part of the experiment (75.8-77.3% of *their* rendered characters are assistant
 * turns), and the untouched routes are the experiment's own control.
 */
const EVIDENCE_ROLES_ROUTES_VARIABLE = 'CORTEX_MEMORY_EVIDENCE_ROLES_ROUTES';

/**
 * The roles a haystack turn can carry, in the order the config line spells them.
 *
 * The vocabulary is this dataset's, and it is closed here rather than open, because a run that
 * named a role the classifier can never return would filter out every parsed turn -- a run that
 * declines on almost every question while its artifact records a filter rather than a defect.
 */
const EVIDENCE_ROLE_ORDER: readonly string[] = ['user', 'assistant'];

/** The same vocabulary as a membership test, so validation and lookup are one operation. */
const EVIDENCE_ROLES: Record<string, true> = { user: true, assistant: true };

/**
 * The role a haystack turn carries, read from the prefix this dataset's rendering uses.
 *
 * `[2023/02/15 (Wed) 03:14] user: ...` is the shape, and it is **this package's** knowledge:
 * `cortex-memory` takes a classifier rather than parsing a format, so that the product's
 * behaviour is not a fact about one dataset. `undefined` means this turn's role could not be
 * read, and the product keeps such a turn -- a classifier failure must not empty the evidence.
 *
 * Anchored at the start with a non-empty bracketed prefix, so a turn that merely *mentions*
 * `assistant:` later in its text is not mislabelled, and so `[] user:` (an empty prefix) is not
 * read as a timestamp.
 */
export function roleOfTurn(turn: string): string | undefined {
  const match = EVIDENCE_ROLE_PREFIX.exec(turn);
  return match?.[1]?.toLowerCase();
}

/**
 * The route whose reach decides whether a question's gold is role-filtered.
 *
 * ## Why this table exists, and why it is in this package
 *
 * The filter's reach is expressed in routes, so the gold denominator has to know which route a
 * question answers on. That routing is `benchmark.ts`'s (`MR` to `answerSessions`, `TR` to
 * `answerTemporal`, `ABS` to `answerAbstention`, `KU` to `answerKnowledgeUpdate`, everything
 * else to `answer`), and duplicating it anywhere but here would be a second place for it to
 * drift. It lives in the same package as the dispatch so a test can read both.
 *
 * ## The one row that is approximate, stated
 *
 * `IE` covers `single-session-user`, `single-session-assistant` and `single-session-preference`,
 * which dispatch to three different methods. The table answers `flat`, which is exact for the
 * registered reach (`multi-session,temporal` — none of IE's routes) and would be wrong only for
 * a reach that named `assistant` or `preference` without naming `flat`. That is written down
 * rather than guarded because a guard would have to re-derive `questionType` routing here, which
 * is the duplication this table exists to avoid.
 *
 * ## Why it is exported
 *
 * A reading tool outside this package needs the same table to name a population by **route**
 * rather than by capability. `tools/recovery-reach.mjs` reads the abstention-recovery pass's
 * population, and that pass is wired into one route -- so a tool that hard-coded `MR` would be a
 * second copy of this switch, which is exactly what the paragraph above refuses. Exporting the
 * table is the alternative to duplicating it.
 */
export function evidenceRouteOf(capability: string): string {
  switch (capability) {
    case 'MR':
      return 'multi-session';
    case 'TR':
      return 'temporal';
    case 'ABS':
      return 'abstention';
    case 'KU':
      return 'knowledge-update';
    default:
      return 'flat';
  }
}

/**
 * The gold turns a question's policy admits, or every gold turn when no filter reaches it.
 *
 * ## Why the denominator, and not the numerator, is what moves
 *
 * `carried` counts delivered turns, and a filtered run can only deliver admitted roles. Comparing
 * it against a dataset total that includes excluded roles bounds the ratio by the policy rather
 * than by the room: §13.84 read MR at 48.35% on a window that had just grown by twenty turns.
 * The gold the policy admits is the largest set the record could ever carry, so it is the honest
 * denominator; the dataset's own count stays on the record as `totalAll`.
 *
 * An unreadable role is **kept**, for the reason the filter itself keeps it: a classifier failure
 * must not shrink a denominator.
 */
function eligibleGoldOf(
  goldTurns: readonly string[] | undefined,
  roles: readonly string[] | undefined,
  reach: readonly string[] | undefined,
  capability: string,
): readonly string[] | undefined {
  if (goldTurns === undefined || roles === undefined) return goldTurns;
  if (reach !== undefined && !reach.includes(evidenceRouteOf(capability))) return goldTurns;
  return goldTurns.filter((gold) => {
    const role = roleOfTurn(gold);
    return role === undefined || roles.includes(role);
  });
}

/** The prefix `roleOfTurn` reads. Exported nowhere: the shape is stated by the function. */
const EVIDENCE_ROLE_PREFIX = /^\[[^\]]+\]\s*(user|assistant)\s*:/i;

/**
 * The route names a reach may name, and the arm's own copy of the product's `TURN_CAP_ROUTES`.
 *
 * It is imported rather than declared here as of §13.197.4: the route-scoped `thinking` value gives
 * the table a second reader in `llm-factory`, and two copies in one package would be the drift the
 * copy exists to prevent. Both names are imported above and used below (`readRouteReach` validates
 * against the table, the parsers default to every route); neither is re-exported, because nothing
 * outside this module ever read them.
 */

/**
 * The contract a run gets when it does not name one.
 *
 * A local literal, and this file's own boundary rule requires it: `cortex-eval` depends
 * only on `cortex-core` and `cortex-ai`, while `cortex-memory` is the layer that depends
 * on `cortex-core` and is measured *by* this package. Importing `PROMPT_CONTRACTS` from
 * the product would reverse that direction and create a cycle.
 *
 * The first version of this comment claimed the import was safe because a renamed
 * constant would fail to compile. That is true and irrelevant: there is no edge to fail
 * to compile across. The duplication is real and it is the price of the acyclic layering,
 * so it is guarded instead of assumed -- `bench-memory-arm.test.ts` asserts this literal
 * is a member of the product's own list, which is a check that can actually run.
 *
 * The value is `abstention` because that is the contract the product hardcodes for this
 * route, so a run that names nothing reproduces every prior artifact's prompt.
 */
const DEFAULT_PROMPT_CONTRACT: string = 'abstention';

/**
 * The source trust a run gets when it does not name one.
 *
 * `0.5`, and it is the *same* `0.5` `admission.ts` hardcoded before the field
 * existed. Restating the literal here rather than importing it is deliberate and
 * is the one place this package's independence from the product layer must not be
 * traded away: `cortex-eval` is the measurement instrument, and an arm whose
 * default moved because the product's default moved would silently stop comparing
 * against the historical runs. `37110579101` and `37094200823` both ran under a
 * ceiling of `0.5`; a default that drifted would make every later number
 * incomparable to them without any artifact saying so.
 *
 * The reachable interval at this value is `[0, 0.5]`, so `retrievalThreshold` can
 * only be always-open or always-closed -- see
 * `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §9.3.
 */
const DEFAULT_SOURCE_TRUST = 0.5;

/**
 * Parses the arm's configuration out of the environment.
 *
 * The numeric guards are strict because both variables have a failure mode that
 * a satisfied type system cannot see:
 *
 *  - `decideWrite` admits on `>=` against a value bounded by
 *    `confidence * sourceTrust * (0.5 + 0.5 * recency)` with `recency < 1`
 *    strictly. So a threshold above `1` admits nothing and a threshold below `0`
 *    admits everything, and both are what a percent typed as `85` instead of
 *    `0.85` produces. Either way the run completes and the number is a fact about
 *    the typo.
 *  - `Number('abc')` is `NaN`, and `NaN >= x` is false for every `x`, so a
 *    non-numeric threshold admits nothing while every type in the program holds.
 *  - `selectSessionBudget` returns `[]` for `budget <= 0`, so a negative budget
 *    abstains on every question for a reason no artifact records. A fractional
 *    budget is meaningless because the unit is turns.
 *
 * The defaults are the **identity configuration**: threshold `0` opens the gates
 * (every turn is admitted), and an unbounded budget presents every session. That
 * is the honest first measurement -- "does composing the cognitive layer move
 * anything at all" -- with the gate knobs left out of it.
 */
export function cortextMemoryArmOptions(env: CortexMemoryArmEnv): CortexMemoryArmOptions {
  const enabled = readToggle(env, 'CORTEX_MEMORY');
  if (!enabled) {
    return {
      enabled: false,
      threshold: 0,
      retrievalThreshold: 0,
      sessionBudget: Number.POSITIVE_INFINITY,
      sourceTrust: DEFAULT_SOURCE_TRUST,
      confidenceSignal: DEFAULT_CONFIDENCE_SIGNAL,
      // Projected in the disabled state as well, because it is a property of the evidence
      // rather than of the arm: a disabled run measures nothing on either pool, and
      // `false` is the only truthful statement about which pool that was.
      oracleEvidence: false,
      promptContract: DEFAULT_PROMPT_CONTRACT,
      ask: DEFAULT_ASK,
      evidenceTurnsPerRecord: Number.POSITIVE_INFINITY,
      relevanceSignal: DEFAULT_RELEVANCE_SIGNAL,
      relevanceTopK: DEFAULT_RELEVANCE_TOP_K,
      relevanceUnits: DEFAULT_RELEVANCE_UNITS,
      // The reach is projected even when the cap is absent, so an artifact always answers "what
      // would the cap have reached" -- and so a run whose cap was removed cannot leave a stale
      // reach behind it. `all` is the shipped state.
      maxTurnCharsRoutes: ALL_TURN_CAP_ROUTES,
      // §13.83's reach, projected in the disabled state for the same reason: an artifact always
      // answers where the filter would have applied, and a run that turned the arm off cannot
      // leave a stale reach behind it.
      evidenceRolesRoutes: ALL_TURN_CAP_ROUTES,
      // Projected in the disabled state as well, because it is a state rather than a treatment: a disabled arm
      // answers no question, so no window carried anything, and `false` is the only truthful statement about it.
      // Projecting `true` here would put a treatment on the record of a run that never consulted a model.
      semanticCarry: false,
      // Projected as `false` for the reason above: a disabled arm renders no prompt, so no interval was
      // written and `false` is the only truthful statement about it. Reading the variable here would put a
      // treatment on the record of a run that answered nothing -- and this one is easy to get wrong, because
      // the option is independent of `semanticCarry` in the product's type even though the renderer gates on it.
      factTimeline: false,
      // Projected as `false` for the reason above: a disabled arm renders no prompt, so no edge interval
      // was written and `false` is the only truthful statement about it.
      edgeTimeline: false,
      // Projected too, because it is a state rather than a treatment: a disabled arm cuts
      // nothing, so the only truthful value is the one that says so.
      turnCutMarker: DEFAULT_TURN_CUT_MARKER,
      // Projected in the disabled state as well, and as `off` rather than by omission, for the reason
      // `turnCutMarker` is: a disabled arm renders no prompt, so the only truthful value is the one
      // that says the mechanism did nothing. Reading the variable here instead would let a run that
      // consulted no model carry a treatment on its record.
      supersededRendering: DEFAULT_SUPERSEDED_RENDERING,
      // Projected as the registered value, not as the variable, for the reason `supersededRendering`
      // is projected as `off`: a disabled arm builds no index, so it embedded nothing and the variable
      // reached nothing. Writing `none` here would put a treatment on the record of a run that answered
      // no question.
      indexEmbedding: DEFAULT_INDEX_EMBEDDING,
      // Projected as the registered value for the reason `indexEmbedding` is: a disabled arm builds no index,
      // so the variable reached nothing and no treatment was administered.
      lexicalWeighting: DEFAULT_LEXICAL_WEIGHTING,
      // Projected as the registered value for the reason `lexicalWeighting` is: a disabled arm builds no index,
      // so no term was keyed and no treatment was administered.
      lexicalAnalysis: DEFAULT_LEXICAL_ANALYSIS,
      // Projected as the registered value for the reason `lexicalWeighting` is: a disabled arm renders no
      // prompt, so the variable reached nothing and no treatment was administered.
      sessionClock: DEFAULT_SESSION_CLOCK,
      // Projected as the registered value for the reason `sessionClock` is: a disabled arm renders no prompt,
      // so the variable reached nothing and no navigation block was produced.
      l2Summaries: DEFAULT_L2_SUMMARIES,
      // Projected as the registered value for the reason `sessionClock` is: a disabled arm renders no prompt,
      // so the variable reached nothing and no treatment was administered. `raw` is the state, not the
      // treatment, which is why it is a value rather than an absence.
      resolution: DEFAULT_RESOLUTION,
      // Projected as the state for the reason `resolution` is: a disabled arm renders no prompt, so no turn
      // was replaced by atoms and `none` is the only truthful statement about it.
      extraction: DEFAULT_EXTRACTION,
      // Absent, not zero and not `Infinity`: no cap is the state every archived run was
      // produced under, and a present key would let an artifact claim a treatment on a run
      // that administered none. `exactOptionalPropertyTypes` keeps the two distinguishable.
    };
  }
  // Parsed once, above the object, because one value carries both halves: the width and whether
  // the cut it makes is visible. See `readTurnCap` for the grammar and for why the marker rides
  // on the cap instead of an input of its own.
  const turnCap = readTurnCap(env[MAX_TURN_CHARS_VARIABLE]);
  return {
    enabled: true,
    threshold: readThreshold(THRESHOLD_VARIABLE, env[THRESHOLD_VARIABLE]),
    retrievalThreshold: readThreshold(
      RETRIEVAL_THRESHOLD_VARIABLE,
      env[RETRIEVAL_THRESHOLD_VARIABLE],
    ),
    sessionBudget: readSessionBudget(env[BUDGET_VARIABLE]),
    sourceTrust: readSourceTrust(env[SOURCE_TRUST_VARIABLE]),
    confidenceSignal: readConfidenceSignal(env[CONFIDENCE_VARIABLE]),
    oracleEvidence: readOracleEvidence(env[ORACLE_EVIDENCE_VARIABLE]),
    promptContract: readPromptContract(env[PROMPT_CONTRACT_VARIABLE]),
    ask: readAsk(env[ASK_VARIABLE]),
    reviewPass: readReviewPass(env[REVIEW_PASS_VARIABLE]),
    // A value of `reviewPass` rather than an input of its own: the workflow is at the dispatch-input ceiling.
    //
    // `bare` is not the only name that turns this on, and that correction is the whole point of the
    // helper: the two passes act on **disjoint routes** (`bare` on the non-multi-session ones,
    // `recover` inside the multi-session one), so deriving this from `=== 'bare'` made a dispatch of
    // `recover` withdraw a shipped treatment on the route that did not gain anything. §13.128
    // registers that dispatch as one `recover` against its control; under the old derivation the run
    // would have measured a withdrawal it did not name.
    reviewBareDecline: carriesBareLadder(readReviewPass(env[REVIEW_PASS_VARIABLE])),
    // §13.334. Its own variable rather than a value of `REVIEW_PASS`, because it is a different treatment on a
    // disjoint population -- the same reason `reviewBareDecline` was split out of the pass name.
    replyRepair: readReplyRepair(env[REPLY_REPAIR_VARIABLE]),
    queryExpansion: readQueryExpansion(env[QUERY_EXPANSION_VARIABLE]),
    conflicts: readToggle(env, CONFLICTS_VARIABLE),
    // The second look. `readToggle` for the reason the three above use it: an unset variable is the control,
    // which is the state of every archived artifact, and a value it cannot read is refused where the run was
    // configured.
    readerSearch: readToggle(env, READER_SEARCH_VARIABLE),
    // The explicit multi-step flag. Absent is the registered arm; `0` and `1` are the parity control
    // and the one-step intervention. Spread conditionally so the default option object is unchanged
    // for every caller that never set the variable.
    ...(() => {
      const multiStep = readMultiStep(env[MULTI_STEP_VARIABLE]);
      return multiStep === undefined ? {} : { multiStep };
    })(),
    semanticCarry: readToggle(env, SEMANTIC_CARRY_VARIABLE),
    factTimeline: readToggle(env, FACT_TIMELINE_VARIABLE),
    edgeTimeline: readToggle(env, EDGE_TIMELINE_VARIABLE),
    selfConsistency: readSelfConsistency(env[SELF_CONSISTENCY_VARIABLE]),
    evidenceTurnsPerRecord: readEvidenceBound(env[EVIDENCE_BOUND_VARIABLE]),
    relevanceSignal: readRelevanceSignal(env[RELEVANCE_VARIABLE]),
    relevanceTopK: readRelevanceTopK(env[RELEVANCE_TOP_K_VARIABLE]),
    relevanceUnits: readRelevanceUnits(env[RELEVANCE_UNITS_VARIABLE]),
    maxTurnCharsRoutes: readMaxTurnCharsRoutes(env[MAX_TURN_CHARS_ROUTES_VARIABLE]),
    // Spread conditionally, because "the product default" is an absent field rather than a number
    // this module would have to keep in step with `prompt.ts`.
    // One input, three shapes (§14.126): a scalar room, a per-route map, or this round's per-question
    // plan. Spread rather than assigned, because "the product default" and "the route's room" are absent
    // fields on this type rather than numbers it would have to keep in step with `prompt.ts`.
    ...readPromptBudget(env[MAX_PROMPT_CHARS_VARIABLE]),
    // Spread rather than assigned, because "no cap" is an absent field on this type rather
    // than an infinite one -- see `CortexMemoryArmOptions.maxTurnChars`.
    ...(turnCap.width === undefined ? {} : { maxTurnChars: turnCap.width }),
    // §13.83's filter. Absent for the same reason the cap is: "every role" is the state every
    // archived run was produced under, and a present-but-empty list would be a filter that
    // admits nothing.
    ...(() => {
      const roles = readEvidenceRoles(env[EVIDENCE_ROLES_VARIABLE]);
      return roles === undefined ? {} : { evidenceRoles: roles };
    })(),
    // Projected even when the roles are absent, for the reason `maxTurnCharsRoutes` is: an
    // artifact always answers "what would the filter have reached", and a run whose filter was
    // removed cannot leave a stale reach behind it.
    evidenceRolesRoutes: readRouteReach(
      env[EVIDENCE_ROLES_ROUTES_VARIABLE],
      EVIDENCE_ROLES_ROUTES_VARIABLE,
    ),
    // §13.187.6D. Always present for the reason `queryExpansion` is: `none` is a state a run is
    // dispatched to -- the control arm of this experiment -- so an artifact that spelled nothing
    // would leave "ran the control" and "predates the field" as the same bytes. It comes from the
    // same parse as the width, so the two can never describe different caps.
    turnCutMarker: turnCap.marker,
    // Projected from the same parse for the reason the marker is, and absent when the run named neither
    // window nor width: `head` is what an absent field renders, so writing it would make "ran the default"
    // and "ran head explicitly" the same bytes on the artifact.
    ...(turnCap.window === undefined ? {} : { turnWindow: turnCap.window }),
    // §18. Always present for the reason `turnCutMarker` is, and read through the parser that refuses
    // an unknown name: `off` is a state this experiment dispatches as its control, so a run that
    // spelled nothing and a run that spelled `off` must not be the same bytes -- the difference
    // between them is whether the mechanism existed when the artifact was written.
    supersededRendering: readSuperseded(env[SUPERSEDED_VARIABLE]),
    // §19. Always present for the reason `supersededRendering` is: `injected` is what every archived
    // artifact was produced under, so a run that spelled nothing and a run that spelled `injected`
    // must not be the same bytes -- the difference between them is whether the channel existed when
    // the artifact was written. Read through the parser that refuses an unknown name, because the
    // quiet failure here is the registered arm publishing under the control's name.
    indexEmbedding: readIndexEmbedding(env[INDEX_EMBEDDING_VARIABLE]),
    lexicalWeighting: readLexicalWeighting(env[LEXICAL_WEIGHTING_VARIABLE]),
    lexicalAnalysis: readLexicalAnalysis(env[LEXICAL_ANALYSIS_VARIABLE]),
    sessionClock: readSessionClock(env[SESSION_CLOCK_VARIABLE]),
    // T4's first producer wired into the prompt. Read through the parser that refuses an unknown name, and
    // always present for the reason `sessionClock` is: `off` is a state this experiment dispatches as its
    // control, so a run that spelled nothing and a run that spelled `off` must not be the same bytes.
    l2Summaries: readL2Summaries(env[L2_SUMMARIES_VARIABLE]),
    // §14.133.2. Always present for the reason `turnCutMarker` is: `raw` is a state this campaign dispatches
    // as its control, so an artifact that spelled nothing would leave "ran the control" and "predates the
    // field" as the same bytes.
    resolution: readResolution(env[RESOLUTION_VARIABLE]),
    // PREREGISTRATION-EXTRACTION.md §2. Always present for the reason `resolution` is: `none` is the state
    // every archived artifact was printed under, so an artifact that spelled nothing would leave "ran the
    // control" and "predates the field" as the same bytes -- and this is the one field whose treatment can
    // make a prompt shorter and less true at once, which is why its fidelity meter travels beside it.
    extraction: readExtraction(env[EXTRACTION_VARIABLE]),
  };
}

/**
 * The number a variable holds, or `undefined` when it holds no configuration.
 *
 * `''` and whitespace both collapse to `undefined` because that is what an
 * unfilled `workflow_dispatch` input actually is. GitHub writes the empty string
 * into the environment rather than omitting the variable, and `Number('')` is `0`
 * -- so the "not configured" case would arrive as a perfectly valid zero.
 *
 * For the threshold that accident lands on the intended default, which is the more
 * dangerous kind of bug: it passes review because the number is right. For the
 * session budget it lands on `0` turns, which is the exact value the guard below
 * was written to reject, and it is not rejected because the guard tests `< 0`.
 *
 * The blank check is `trim() === ''` rather than a falsy test, so an explicit `'0'`
 * stays reachable. Turning "unset" into "the default" by making a real zero
 * unexpressible would be the same defect mirrored.
 */
function readNumeric(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  return Number(raw);
}

/**
 * Read the per-turn confidence signal name, rejecting anything unrecognised.
 *
 * Thrown rather than defaulted, and that is the whole point of this function.
 * `readToggle` treats an unrecognised value as off, which is right for a boolean
 * switch -- a typo runs the control arm, and the artifact's configuration line
 * says so. Here it would be wrong in the direction that matters: §49 established
 * that a registration whose variation is missing repeats §10.10's mistake, so a
 * run dispatched to introduce per-turn confidence and silently falling back to
 * *none* would produce an artifact claiming a mechanism it did not run. The delta
 * would then be read as evidence that variation does not help.
 *
 * The accepted set is enumerated from `CONFIDENCE_SIGNALS`, so adding a signal is
 * a deliberate edit in one place and the error message lists what does exist.
 */
function readConfidenceSignal(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_CONFIDENCE_SIGNAL;

  const value = raw.trim();
  const known = Object.keys(CONFIDENCE_SIGNALS);
  if (!known.includes(value)) {
    throw new Error(
      `${CONFIDENCE_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised signal is rejected rather ` +
        'than defaulted to "none": a run dispatched to introduce per-turn confidence would ' +
        'otherwise run the constant behaviour and its artifact would read as evidence that ' +
        'variation does not help.',
    );
  }
  return value;
}

/**
 * Read the evidence-source switch, rejecting anything unrecognised.
 *
 * ## Why this does not call `readToggle`
 *
 * `readToggle` reads an unrecognised value as off, and for a *treatment* that is the right
 * direction: a typo runs the control arm, and the artifact says the treatment was not
 * administered. This is not a treatment. `CORTEX_MEMORY_ORACLE=oracle` would run the
 * shipped corpus and publish a number that a reader -- including this project's own
 * readouts -- would file as a **ceiling**, which is the one class of number that cannot be
 * corrected later by re-reading it. The volume in which the silently-wrong value is
 * plausible is exactly the volume where it does the most damage.
 *
 * So the accepted set is `'0'`, `'1'` and the empty string (what an unfilled dispatch input
 * actually is), and anything else throws with those three named.
 */
export function readOracleEvidence(
  raw: string | undefined,
  /**
   * Which variable the message names.
   *
   * The two arms reach the same condition through two channels -- `CORTEX_MEMORY_ORACLE` on the product
   * arm, `ORACLE_EVIDENCE` on the graded runner -- and a message that named the wrong one would send its
   * reader to edit a workflow that had nothing to do with the failure. Defaulted to the product arm's
   * name, so every existing call site and its tests are unchanged.
   */
  variable: string = ORACLE_EVIDENCE_VARIABLE,
): boolean {
  if (raw === undefined) return false;
  const value = raw.trim();
  // `''` is the unfilled input rather than a value: GitHub writes it into the environment
  // for every input a dispatch leaves blank, and reading it as on would put the condition
  // into every run whose dispatch predates the field.
  if (value === '') return false;
  if (value === '1') return true;
  if (value === '0') return false;
  throw new Error(
    `${variable} must be '1', '0' or unset, got ${JSON.stringify(raw)}. ` +
      'An unrecognised value is rejected rather than read as off: a run dispatched for the ' +
      'reader ceiling would otherwise grade the shipped corpus, and a shipped score published ' +
      'under an oracle label is a number no later re-reading can repair.',
  );
}

/**
 * The contract names `CORTEX_MEMORY_PROMPT_CONTRACT` accepts.
 *
 * The product's own list, restated here, for the layering reason
 * {@link DEFAULT_PROMPT_CONTRACT} records. The duplication is checked rather than
 * trusted: `bench-memory-arm.test.ts` asserts these are exactly the contracts
 * `cortex-memory` exports, so a name added or removed on the product side fails a test
 * here instead of silently becoming an accepted-but-unimplemented value.
 */
export const PROMPT_CONTRACTS = {
  /** The baseline rendering: numbered turns, blank-line separated. */
  abstention: 'abstention',
  /** §12.5's candidate: every turn labelled with the memory it came from. */
  'abstention-evidence-blocks': 'abstention-evidence-blocks',
  /**
   * §13.279's candidate: the same rendering, assembled in the reference pipeline's order.
   *
   * A contract rather than a new dispatch input because the workflow sits at GitHub's 25-input
   * ceiling, and because the contract is already the axis that carries "how this run renders".
   */
  'evidence-blocks-instruction-first': 'evidence-blocks-instruction-first',
  /**
   * §13.283's candidate: the same instruction and the same order, with no per-turn source id.
   *
   * A contract rather than a new dispatch input for the reason the entry above gives, and one
   * variable rather than two because `ASSEMBLY_ROUTES` and `RENDERING_ROUTES` both report the
   * comparison it is read against.
   */
  'evidence-blocks-unsourced': 'evidence-blocks-unsourced',
  /**
   * §13.346's candidate: the same instruction and order, with the item identifier running across
   * the session blocks.
   *
   * A contract rather than a dispatch input for the reason the two entries above give -- the
   * workflow is at GitHub's 25-input ceiling -- and one variable rather than two because it
   * delegates the instruction to the contract above and keeps its assembly.
   */
  'evidence-blocks-item-ids': 'evidence-blocks-item-ids',
  /**
   * The density axis's candidate: the same instruction and order, with a per-turn label printed only where
   * it differs from its predecessor's.
   *
   * A contract rather than a dispatch input for the reason the three entries above give, and one variable
   * rather than two because it delegates the instruction to `evidence-blocks-unsourced` and keeps its
   * assembly. See `docs/PREREGISTRATION-EVIDENCE-DENSITY.md`.
   */
  'evidence-blocks-compact': 'evidence-blocks-compact',
} as const;

/**
 * The routes each contract's rendering reaches, restated for the report.
 *
 * Duplicated from `cortex-memory` for the same layering reason as
 * {@link PROMPT_CONTRACTS}. What is checked, and what is not, stated plainly because the
 * sentence that stood here claimed more than the check did: the route **vocabulary** is the
 * product's and a name that exists only here fails a test, but the **list per contract** has no
 * authority on the product side to compare against -- which routes a rendering reaches is a
 * property of the dispatch, decided in `bench/run-ablation.ts` where the contract is chosen, and
 * that file is outside the coverage boundary. So the list is the arm's claim about the dispatch,
 * the artifact records it per run as `renderingRoutes`, and a reader verifies it against the run
 * rather than against a table.
 *
 * ## Why the artifact needs this at all
 *
 * `promptContract` records the name the run passed. At `bcf66463` that name was
 * `abstention-evidence-blocks` and the rendering reached 17 of 120 questions,
 * because `memory.ts` gated it on `contract === 'abstention'` and only the ABS
 * capability dispatched that route. An artifact naming the contract therefore
 * described a treatment four of five capabilities never received, and the 45→17
 * drop read as a fact about the rendering. It was a fact about the dispatch.
 *
 * §12.8 made the reachable set a reported property for exactly that reason. The
 * list is written per contract rather than measured per run because the reach is a
 * property of the product's dispatch, not of a dataset -- and because measuring it
 * per run would require the arm to trust its own dispatch table, which is the thing
 * that was wrong.
 *
 * The baseline contract reaches nothing: it administers no rendering, so reporting
 * it as covering routes would claim a treatment the control arm did not receive.
 * That empty list is a real answer and is emitted as `[]` rather than omitted.
 */
const RENDERING_ROUTES: Record<string, readonly string[]> = {
  abstention: [],
  'abstention-evidence-blocks': [
    'abstention',
    'multi-session',
    'temporal',
    'knowledge-update',
    'assistant',
    'flat',
  ],
  // The same six, because the contract also selects the sourced rendering: §13.279's treatment
  // is additively "the adopted rendering plus a different order", so the evidence text is
  // identical to the control's and only the multi-session order moves.
  'evidence-blocks-instruction-first': [
    'abstention',
    'multi-session',
    'temporal',
    'knowledge-update',
    'assistant',
    'flat',
  ],
  // The same six, and the entry that stood here said `[]` -- which was wrong, and run `42310779222`'s
  // own audit said so: `FAIL reach  ask=verbatim touches ['multi-session', 'flat', 'temporal',
  // 'abstention'], of which all four never rendered`.
  //
  // The mistake was reading this table as "which routes draw a **sourced** rendering" and answering
  // "none" -- true, and not what the field means. `[]` is the baseline's answer and the baseline's
  // alone: `abstention` administers no rendering, so naming routes would claim a treatment the control
  // never received. Every other contract here **is** administered on every route, because
  // `instructionsFor` returns the contract's own block (`const own = CONTRACT_INSTRUCTIONS[contract]`)
  // for every route an ask does not override -- with `ask=verbatim` that is all of them. What
  // `unsourced` administers on those six routes is the withholding of the id, and §13.283 measures it
  // against `42237543941`, which drew the id on the same six.
  //
  // So `[]` here was a false claim in the one direction that matters: it read as the §12.8 defect
  // (an artifact naming a contract four of five capabilities never received) when the run had
  // administered it everywhere. The audit is the check that exists for that defect and it fired
  // correctly -- the artifact was what was wrong.
  'evidence-blocks-unsourced': [
    'abstention',
    'multi-session',
    'temporal',
    'knowledge-update',
    'assistant',
    'flat',
  ],
  // The same six, for the same reason: `formatEvidence` is reached by both builders, so the
  // numbering is administered wherever evidence is rendered. The entry describes the **contract**;
  // a dispatch that restricts the population (`capability=MR`, §13.345) records the population it
  // graded in `questionsByCapability`, so the two fields together say what actually rendered rather
  // than this table claiming a reach the run did not exercise.
  'evidence-blocks-item-ids': [
    'abstention',
    'multi-session',
    'temporal',
    'knowledge-update',
    'assistant',
    'flat',
  ],
  // The same six: the labelling is administered by `formatEvidence`, which both builders reach, so it
  // reaches wherever evidence is rendered.
  'evidence-blocks-compact': [
    'abstention',
    'multi-session',
    'temporal',
    'knowledge-update',
    'assistant',
    'flat',
  ],
};

/**
 * The routes each contract's assembly reaches, restated for the report.
 *
 * One entry, and its emptiness for the other two is the point: the shipped order is the baseline,
 * so a run that named a contract without an assembly administered no order change and reporting
 * one would claim a treatment nobody received.
 *
 * The reach is one route because `buildSessionPrompt` is the only builder that takes
 * `PromptOptions.assembly`; the five flat routes render through `buildPrompt`, whose signature
 * does not carry it. That is why §13.279's fourth gate can read their movement as leakage.
 */
const ASSEMBLY_ROUTES: Record<string, readonly string[]> = {
  abstention: [],
  'abstention-evidence-blocks': [],
  'evidence-blocks-instruction-first': ['multi-session'],
  // The same route as the contract above, because the order is held fixed: §13.283's single
  // variable is the rendering, and an assembly that moved as well would make the delta a statement
  // about two changes.
  'evidence-blocks-unsourced': ['multi-session'],
  // The same route as its control, because the order is held fixed: the density axis's single variable is
  // the labelling.
  'evidence-blocks-compact': ['multi-session'],
};

/**
 * The assembly each contract names, restated for the report.
 *
 * `undefined` rather than a default string for the two contracts that name none: `'shipped'`
 * would be a value, and a value is indistinguishable in an artifact from a run that chose it.
 */
const ASSEMBLY_BY_CONTRACT: Record<string, string | undefined> = {
  abstention: undefined,
  'abstention-evidence-blocks': undefined,
  'evidence-blocks-instruction-first': 'instruction-first',
  'evidence-blocks-unsourced': 'instruction-first',
  'evidence-blocks-compact': 'instruction-first',
};

/**
 * The routes each ask reaches, restated for the report.
 *
 * Checked rather than trusted, like the table above, and the check is the census test's
 * job. The trap this exists to make unreadable-as-success is specific and measured:
 *
 *   **MR's own ask IS `extractive`.** `buildSessionPrompt` hardcodes it, so an
 *   `ask: 'extractive'` run leaves MR's prompt byte-identical -- and §13's headline
 *   prediction is `MR >= 7/17`. A run that reported only the ask's name would claim a
 *   treatment MR never received, in the experiment written to learn from exactly that
 *   mistake.
 *
 * `route` reaches nothing by definition: it IS the shipped behaviour.
 */
const ASK_ROUTES: Record<string, readonly string[]> = {
  route: [],
  extractive: ['abstention', 'temporal', 'knowledge-update', 'assistant'],
  // §13.21's ask, restated for the same reason as the two above: the artifact reports
  // the reach from this table. §13.35 is why "restated" is a hazard rather than a
  // formality -- this copy is what `readAsk` validates against, a value added to the
  // product's union alone is accepted by every type here, and the first
  // `ask: enumerated` dispatch was rejected at startup with a stack trace pointing at
  // `readAsk`. `tools/__tests__/test_ask_table_parity.py` now compares the two key sets
  // by source; until it existed, the sentence that stood here claimed an assertion nobody
  // had written.
  aggregate: ['multi-session', 'flat'],
  // §13.22's ask: `aggregate` plus the temporal route. The artifact's `askRoutes` is how
  // the run states that the temporal block was composed with rather than replaced, which
  // is the one thing a reader of the headline delta cannot otherwise tell -- §13.20 and
  // §13.21 have the same `ask`-shaped delta from opposite directions.
  computed: ['multi-session', 'flat', 'temporal'],
  // §13.34's ask: `computed` plus the two-step enumeration contract, on the multi-session
  // route alone. The reach set equals `computed`'s because flat and temporal are
  // byte-identical to it -- which is exactly what makes the single-variable claim about
  // §13.26's run true -- so an artifact separates the two asks by this value beside an
  // unchanged `askRoutes`, and `tools/__tests__/test_ask_table_parity.py` holds this
  // table and the product's own to the same key set.
  enumerated: ['multi-session', 'flat', 'temporal'],
  // §13.92's ask, and the first entry whose reach is a single route. Unlike `enumerated`, the other
  // five routes are NOT `computed`: they fall through to the shipped block, so the run's artifact
  // can be read as one treatment with five controls rather than six subjects.
  //
  // The value is what `readAsk` validates a dispatch against, and the reason this table is
  // restated at all is §13.35 -- a value added to the product's union alone type-checks, is
  // accepted by every guard, and fails at startup in `readAsk`. `test_ask_table_parity.py` compares
  // the two key sets by source, and it is the only thing that makes this copy safe.
  sweep: ['multi-session'],
  // §13.103's ask, corrected by §13.104: the same three routes as `enumerated`, because the flat path
  // and the temporal route read `computed`'s block in both. The first dispatch declared one route and
  // fell through to the control's block elsewhere, which removed the merging sentence from flat and
  // temporal -- TR fell 21 questions in a run registered as a single-variable test.
  aggregation: ['multi-session', 'flat', 'temporal'],
  // §13.123's ask: `enumerated`'s reach and `enumerated`'s block on flat and temporal, with the
  // Step 1 notes made private on the multi-session route. Dispatchable against an `enumerated`
  // control as a single variable because the other two routes are byte-identical, which is what
  // keeps TR and IE from moving under a registration that names only multi-session.
  silent: ['multi-session', 'flat', 'temporal'],
  // §13.124's ask: the flat route alone, and the first whose reach is one route the session builder
  // cannot name. It states a reply SHAPE where `extractive` states a reply LENGTH, written against
  // nine of IE's ten wrong answers being the evidence block copied back, a sentence about not
  // finding anything, free prose, or an empty reply.
  //
  // Run `40807829150` measured it and the reach below is the corrected one. The first dispatch
  // declared one route and fell through to the *shipped* block on the other two, which cost MR 48
  // questions and TR 12 -- §13.104's defect a fourth time. The reach is therefore `enumerated`'s,
  // with flat the only route whose bytes change, and `ASK_CHANGES` in the product states that set.
  'answer-line': ['multi-session', 'flat', 'temporal'],
  // §13.129's ask: the flat route's licence to compose a recommendation and its ban on quoting the
  // evidence. Same reach and same change set as `answer-line`, and the two are separated by the
  // `ask` value beside an unchanged `askRoutes` -- exactly the argument the entry above makes.
  recommend: ['multi-session', 'flat', 'temporal'],
  // §13.132's ask: `enumerated` with the licence to combine evidence read **last**, on the
  // multi-session route alone. Same reach and same change set as `enumerated`, and the two are
  // separated by the `ask` value beside an unchanged `askRoutes`. Written against twelve MR declines
  // on `40751394094`, none correct, ten of them questions the reference pipeline answers and every one
  // carrying its gold turns: eleven of the twelve refuse to join two stated facts ("a separate
  // session and cannot be merged", "does not state the user's age"), which is what `MERGING_SENTENCE`
  // licenses and what `enumerated` buries six lines above its closing rule.
  derive: ['multi-session', 'flat', 'temporal'],
  // §13.166's ask: derivation-shaped questions read an operand-identification block on the
  // multi-session route, and every other question on every route reads `enumerated`'s bytes. Same
  // reach as `enumerated` and a conditional change set, which is why the arm reports `askRoutes`
  // here and the population itself is counted by `tools/mr-failure-census.mjs` through the product's
  // own classifier -- a dispatch field cannot express "for some questions", so the artifact must not
  // pretend it does.
  operands: ['multi-session', 'flat', 'temporal'],
  // §13.190's ask: the abstention route alone, and the first one whose subject is the route whose gold is
  // a decline. `operands`' complement rather than its extension -- `operands` asks the reading route to
  // find the numbers a derivation question needs, this asks the abstention route to notice that one of the
  // things the question names is absent from the evidence.
  //
  // The reach is a single route that is not `multi-session`, which is what makes this dispatch readable
  // without a second control run: the abstention route is the only route that reads the abstention
  // contract, so MR, IE, KU and TR cannot be moved by this value and their `promptChars` in the artifact
  // are a check on the claim rather than a hope about it.
  'operand-gap': ['abstention'],
  // §13.193.5's value: the two asks above, composed. The reach is their union -- four of the six routes
  // -- and the artifact states it because a reader comparing this run with `41185512391` (which ran
  // `operands`) needs to see that the difference is the abstention route and not a fourth route the
  // dispatcher forgot to name.
  //
  // This is the entry that would have been missing on the day the product's union grew: `readAsk`
  // validates against THIS table, so a composite added to `EvidenceAsk` alone type-checks everywhere and
  // is rejected at startup -- §13.35's failure, which `test_ask_table_parity.py` now reads out of both
  // sources. The value is spelled the way the product spells it, with a `+`, because a name that
  // restated the composition in words would let the two copies disagree about what is being composed.
  'operands+operand-gap': ['multi-session', 'flat', 'temporal', 'abstention'],
  // §13.205's value: `enumerated`'s reach, with the multi-session block's two steps replaced by a screen
  // -- one line per mention, included or excluded, and Step 2 counting the inclusions. The reach equals
  // `enumerated`'s and the change set is one route, so a run at the same load is a single variable on MR;
  // the artifact states the reach rather than the change set, which is why both are written here.
  candidates: ['multi-session', 'flat', 'temporal'],
  // §13.246's value: the reference pipeline's aggregation contract on the multi-session route, and the
  // registration's own composition everywhere else. The reach is one route because the other five read
  // the **control's** bytes by delegation, which is what makes a run at this load a single variable on
  // MR. §13.240.4 read the reference's ask off `conInstruction` -- the single-session skeleton -- and
  // concluded it was a silent Step 1; the multi-session path calls `buildAggregationQaPrompt`, which
  // enumerates in writing. This value is that builder, migrated whole.
  //
  // Four routes, because the reach is measured against the shipped block and this ask is composed on
  // the registered arm: the three routes `operands`/`operand-gap` moved stay moved.
  verbatim: ['multi-session', 'flat', 'temporal', 'abstention'],
  // §13.290's value: `verbatim` with **one line of it replaced**, on the question shape that line was
  // written for. Same reach, because the block is the same block; the change set is the multi-session
  // route alone, which is where the reference's aggregation contract is read.
  //
  // Why the line and not the block: §13.289 classified `MR`'s twenty-seven failures on `42310779222` and
  // found eighteen **below** the gold against four above — a one-sided error, which is the signature of
  // a missing item rather than a wrong computation. Eight of the eighteen carry the exclusion that cost
  // them in their own reply, and every one of those exclusions is licensed by one sentence of this
  // contract: *"Do NOT substitute or infer a different verb"*. `bc149d6b` excluded a 20-pound bag because
  // the question said "purchased" and the evidence said "bought"; 50 + 20 = the gold's 70. `129d1232`
  // excluded a $600 event because the evidence said "helped organize"; $5,250 + $600 = the gold's $5,850.
  //
  // The rule is not wrong — it was written for a real over-counting failure — it is mis-calibrated
  // against an arm whose error is one-sided toward omission, and the only way to find out is to move it
  // alone. The replacement keeps a rule (the act must be absent, or a different kind of act) so the four
  // above-gold failures are not licensed by the fix.
  'verbatim-acts': ['multi-session', 'flat', 'temporal', 'abstention'],
  // §13.291's value: `verbatim-acts` with **one line added**, on the route that reads the act rule.
  // Same reach, because the block is the same block; the change set is the multi-session route alone.
  //
  // Why the line: `verbatim-acts` was adopted on a one-sided error and removed it. The same
  // decomposition on `S16` (`44017278305`, the shipped arm, four repetitions) counts `MR`'s nineteen
  // failures **nine below and five above**, so the omission bias is much reduced rather than gone and
  // what remains is a screen with no period and no actor — `gpt4_2f8be40d` admits two weddings that are
  // not the speaker's and two dated
  // outside the year, `d851d5ba` sums *"event raised over $5,000"* into a total whose gold is
  // $1,000 + $250 + $500 + $2,000. The added line states both bounds and leaves the twenty existing
  // lines of the contract byte-identical, which is what makes the render a single variable.
  //
  // Measured on `S17` (`44642788342`) and **rejected**: 98 of 121 against the control's 102, two
  // conversions against six regressions, exact McNemar p = 0.070. The regressions are the bound doing
  // what it says, and `129d1232` -- the question §13.289 used to justify `verbatim-acts` -- is one of
  // them. The reason is in `SCOPE_BOUND_LINE`'s docblock and it is about the benchmark rather than
  // about the prompt: two gold totals in the same capability cannot both come from one actor rule.
  'verbatim-scope': ['multi-session', 'flat', 'temporal', 'abstention'],
  // §13.292's value: `verbatim-acts` with **one line added**, and the inverse claim to the value above.
  //
  // `verbatim-scope` bounded a mention by the period the question names and `S17` priced that bound at
  // **-4 questions** (98 of 121 against the control's 102, two conversions against six regressions,
  // exact McNemar p = 0.070). This one forbids the clock outright: a turn's date is when it was said,
  // not when the thing happened, and an item is not excluded because the turn carrying it falls outside
  // a period the question mentions.
  //
  // Read to the question, on the arm's own merged artifact (`45543010618`, 500 of 500, two
  // repetitions): `MR` reads 108 of 121, **nine of the thirteen failures carry every gold turn** and the
  // four that do not are short by 1, 1, 2 and 5 turns, so the route's remaining error is a decision rather
  // than a delivery. A census over the 121 replies
  // splits them at the decision: the 49 that exclude **nothing** read 47 (95.9%) and the 72 that
  // exclude something read 61 (84.7%), with 50 citing a period or a date (84.0%) and eight of the
  // thirteen failures among them. Three were read to the gold turn and all three are one arithmetic:
  // `3a704032` drops a plant *"received last month, which points to the prior calendar month"* against a
  // gold of three, `gpt4_731e37d7` drops two workshops as *"outside last four months"* from a
  // `2023/02/26` question against a gold of `$720` (`$200 + $20 + $500`), and `37f165cf` drops both
  // novels as *"finished in May, not January or March"* against a gold of `856` (`440 + 416`).
  //
  // Same reach, because the block is the same block; the change set is the multi-session route alone.
  'verbatim-clock': ['multi-session', 'flat', 'temporal', 'abstention'],
};

/**
 * Read the prompt-contract name, rejecting anything unrecognised.
 *
 * The same argument as {@link readConfidenceSignal}, applied to the §12.5 experiment.
 * §12.4 measured `b✗f✓ = 0` on every capability with the feature side's abstentions
 * attributed to the model (`reason: "llm"`), and §12.3 measured that no
 * `retrievalThreshold` can carry the arm -- the best reachable precision is 0.466 against
 * a base rate of 0.368. What remains is what the arm *presents* to the model, and this
 * variable is the one thing that changes it.
 *
 * Defaulted rather than thrown on the blank case, because unset is a real configuration:
 * every run before this one used the baseline rendering, and a blank input has to keep
 * reproducing it. Thrown on an *unrecognised* value, because that case is different in
 * kind -- a run dispatched to test a rendering, silently falling back to the baseline,
 * would publish an artifact whose `b✗f✓` of zero reads as evidence that the rendering
 * does not help. The delta would then be a fact about the typo.
 */
function readPromptContract(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PROMPT_CONTRACT;

  const value = raw.trim();
  const known = Object.keys(PROMPT_CONTRACTS);
  if (!known.includes(value)) {
    throw new Error(
      `${PROMPT_CONTRACT_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised contract is rejected rather ` +
        'than defaulted to the baseline: a run dispatched to test a different evidence ' +
        'rendering would otherwise run the baseline and its artifact would read as evidence ' +
        'that the rendering does not help.',
    );
  }
  return value;
}

/**
 * The ask a run gets when it names none: each route's own instruction block.
 *
 * The same shape as {@link DEFAULT_PROMPT_CONTRACT} and for the same reason -- every
 * prior run used the shipped block, so a blank input has to keep reproducing it or the
 * historical artifacts stop being comparable.
 */
const DEFAULT_ASK = 'route';

/**
 * Read the ask name, rejecting anything unrecognised.
 *
 * The same rule {@link readPromptContract} applies, on the second axis. A run dispatched
 * to change the ask and silently falling back to the shipped block would publish an
 * artifact whose unchanged MR/TR read as evidence that the ASK does not matter -- when
 * in fact the ask was never administered. That is precisely the reading §13.5 registers
 * as its falsifier, so a typo must not be able to produce it.
 *
 * Blank is defaulted rather than rejected: unset is a real configuration (every run
 * before §13), and the shipped block is what it means.
 */
function readAsk(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_ASK;

  const value = raw.trim();
  const known = Object.keys(ASK_ROUTES);
  if (!known.includes(value)) {
    throw new Error(
      `${ASK_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised ask is rejected rather than ` +
        'defaulted, because a run dispatched to widen the instruction block would otherwise ' +
        'run the shipped one and its artifact would read as evidence that the ask does not ' +
        'matter -- which is the falsifier §13.5 registers, reached by a typo instead of by ' +
        'measurement.',
    );
  }
  return value;
}

/**
 * The second consultation a run performs on the multi-session route (§13.94).
 *
 * `none` is the identity and every archived artifact was produced under it. `audit` re-asks with the
 * first pass quoted and the review restricted to membership, which is the decision §13.93 measured as
 * the one the reader gets wrong: a response that walked all forty-four sessions still named two
 * items, and the record it produced acted on a list that was short.
 */
const REVIEW_PASS_VARIABLE = 'CORTEX_MEMORY_REVIEW_PASS';

/** The passes this arm can dispatch, in the order the config line spells them. */
const REVIEW_PASSES: readonly string[] = [
  'none',
  'audit',
  'recover',
  'bare',
  'tally',
  'spec',
  'supersede',
];

/**
 * Read the review pass, rejecting anything the product does not implement.
 *
 * Rejected rather than defaulted for the reason `readAsk` rejects: a run dispatched to administer a
 * treatment that silently ran the control would publish an unchanged result, and that result would
 * read as evidence the treatment does not matter.
 */
function readReviewPass(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (trimmed === '') return 'none';
  if (!REVIEW_PASSES.includes(trimmed)) {
    throw new Error(
      `${REVIEW_PASS_VARIABLE} must be one of ${REVIEW_PASSES.map((name) => JSON.stringify(name)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}.`,
    );
  }
  return trimmed;
}

/**
 * Whether a review-pass name carries the bare-decline ladder.
 *
 * ## Why this is a function and not `=== 'bare'`
 *
 * Because the two passes it distinguishes act on **disjoint populations**, and the equality hid that.
 * `bare` re-asks a reply that is the abstention token and nothing else, and it is reached from every
 * route except `abstention` and `multi-session` (`#answerWithBareRetry`). `recover` re-asks a
 * `multi-session` decline that contradicted its own Step 1 list (`#promptSessionAware`). No question
 * can reach both, so "the bare ladder plus the recovery pass" is one configuration rather than two
 * treatments administered at once -- and the dispatch, which has one field, is the right place to
 * name it.
 *
 * The version this replaces read `=== 'bare'`, so `review_pass=recover` silently **removed** the
 * bare ladder from `flat`, `temporal`, `assistant` and `knowledge-update`. §13.128 registers that
 * dispatch as a pass that "can only ever consult on questions that are already wrong"; with the
 * ladder withdrawn, a question it had converted would go back to being a decline, and the section's
 * no-loss property would be false for a reason nothing in the artifact would show.
 *
 * `audit` used to be excluded, and the exclusion was wrong for the same reason the `=== 'bare'`
 * version was wrong -- it read a **field name** instead of asking which populations the passes act on.
 * The stated reason was that stacking a bare retry under `audit` "would make any movement two
 * consultations rather than one", and that cannot happen: `answerSessions` retries a bare decline and
 * returns before the audit branch, which requires a first pass that was **not** a decline. The two act
 * on disjoint outcomes of one call, so a run carrying both still gives each question at most one
 * extra consultation of each kind.
 *
 * Run `42054107910` is what the exclusion cost. It was dispatched as a single-field experiment against
 * `42013256884` and it moved two mechanisms: the control converted `71` bare declines
 * (`bareRetry: {attempted: 71, answered: 71}`) and the treatment converted none, while its decline
 * count rose from `134` to `209`. Every accuracy number in that dispatch is therefore the sum of the
 * audit and the withdrawal of a shipped pass, and neither can be read off it. The rule this file
 * already applied to `recover` -- a name covers the passes its dispatches intend, and `none` is the
 * only name that means "no ladder" -- now applies to `audit` too.
 */
function carriesBareLadder(pass: string): boolean {
  return pass !== 'none';
}

/** The variable this arm reads for §13.101's sample count. */
const SELF_CONSISTENCY_VARIABLE = 'CORTEX_MEMORY_SELF_CONSISTENCY';
/** The counts this arm can dispatch, in the order the config line spells them. */
const SELF_CONSISTENCY_COUNTS: readonly string[] = ['none', '3'];

/**
 * Read the sample count, rejecting anything this arm does not implement.
 *
 * Rejected rather than clamped, for the reason `readQueryExpansion` rejects: a run dispatched at a
 * count the product would clamp would publish a configuration it never administered, and a run that
 * silently ran one consultation under a treatment's name would read as evidence that voting does not
 * help. Only `3` is offered because a vote needs an odd count above one, and nothing has measured
 * five.
 */
function readSelfConsistency(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (trimmed === '') return 'none';
  if (!SELF_CONSISTENCY_COUNTS.includes(trimmed)) {
    throw new Error(
      `${SELF_CONSISTENCY_VARIABLE} must be one of ` +
        `${SELF_CONSISTENCY_COUNTS.map((name) => JSON.stringify(name)).join(', ')} or unset, ` +
        `got ${JSON.stringify(raw)}.`,
    );
  }
  return trimmed;
}

/** The variable this arm reads for §13.97's query expansion. */
const CONFLICTS_VARIABLE = 'CORTEX_MEMORY_CONFLICTS';
/**
 * The variable this arm reads for §E6's carry switch.
 *
 * Its own variable rather than a value of anything else, for the reason `replyRepair` was split out of
 * `REVIEW_PASS`: it is a different mechanism on a different population. The grammar is `readToggle`'s -- `'1'`
 * on, `'0'` off, absent is the control -- rather than a bespoke strict parser, because a treatment that silently
 * did not run is caught by the artifact rather than by the parser: the config records the value it actually
 * chose, and the census records what it reached. A reader holding both cannot mistake one for the other, and a
 * parser that threw would only move the failure from Thursday's artifact to Tuesday's log.
 */
const SEMANTIC_CARRY_VARIABLE = 'CORTEX_MEMORY_SEMANTIC_CARRY';
/**
 * The variable this arm reads for §7.2's timeline rendering.
 *
 * Read beside `SEMANTIC_CARRY_VARIABLE` rather than folded into it, because the two answer different
 * questions and a dispatch has to be able to hold one fixed while it varies the other: the carry decides
 * whether a fact is rendered at all, the timeline whether it is rendered **with the interval it held**.
 * Folding them would make "the carry does nothing" and "the carry's rendering does nothing" the same
 * experiment.
 */
const FACT_TIMELINE_VARIABLE = 'CORTEX_MEMORY_FACT_TIMELINE';
/**
 * The variable this arm reads for §7.2's edge-interval rendering (ledger row 40).
 *
 * Read beside `FACT_TIMELINE_VARIABLE` rather than folded into it, for the same reason: the value
 * timeline dates a fact and the edge timeline dates the relation between two facts, so a dispatch
 * has to be able to hold one fixed while it varies the other. Folding them would make "the fact
 * interval does nothing" and "the relation interval does nothing" the same experiment.
 */
const EDGE_TIMELINE_VARIABLE = 'CORTEX_MEMORY_EDGE_TIMELINE';
const QUERY_EXPANSION_VARIABLE = 'CORTEX_MEMORY_QUERY_EXPANSION';

/**
 * The second look's switch.
 *
 * A separate variable from `QUERY_EXPANSION_VARIABLE` rather than a third value of it, because the two are
 * different stages on the same route with different bills and different prompts: that one writes phrases
 * blind, before any index exists; this one writes a query after a first pass has ranked. One variable would
 * make a dispatch of the treatment indistinguishable in the artifact from a dispatch of the control it is
 * measured against.
 */
const READER_SEARCH_VARIABLE = 'CORTEX_MEMORY_READER_SEARCH';

/**
 * The explicit multi-step switch.
 *
 * Strict rather than `readToggle`: `0` and `1` are two distinct modes (parity control and one-step
 * intervention), so an unrecognised value must be refused where the run is configured rather than
 * silently running the registered arm. A missing or blank variable means the registered arm.
 */
const MULTI_STEP_VARIABLE = 'CORTEX_MEMORY_MULTI_STEP';

function readMultiStep(raw: string | undefined): MultiStepDepth | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '0') return 0;
  if (trimmed === '1') return 1;
  throw new Error(
    `${MULTI_STEP_VARIABLE} must be '0' (parity control), '1' (one-step intervention) or unset, ` +
      `got ${JSON.stringify(raw)}. An unrecognised value is refused rather than defaulted so a ` +
      'dispatch cannot publish the registered arm under the treatment name.',
  );
}

/** The variable this arm reads for §18's inline superseded rendering. */
const SUPERSEDED_VARIABLE = 'CORTEX_MEMORY_SUPERSEDED';

/**
 * The variable this arm reads for the extraction path: whether the reader is shown atoms instead of turns.
 *
 * A dispatching knob rather than a constant, and the reason is the one `PREREGISTRATION-EXTRACTION.md` §4
 * gives for the revert rule: the treatment's whole claim is that *choosing what to print* beats printing the
 * turn, and that claim is only measurable as a **pair** -- the same system twice, one difference. A product
 * default would make the control unreachable, so the registration could never be dispatched again.
 */
const EXTRACTION_VARIABLE = 'CORTEX_MEMORY_EXTRACTION';

/**
 * The variable this arm reads for §19's index channel: whether the product's own index is handed the
 * arm's embedder.
 *
 * ## Why this is a variable and not a constructor argument
 *
 * Because the question it answers is a question about a **deployment**, and a constructor argument
 * would only answer it for the one caller who knew to ask. `SearchIndexOptions.embed` has been optional
 * since the index was built -- "absent means a lexical index, which is still a working one" -- and the
 * manual's option table says so. What the manual could not say is what that costs, because every
 * published reading of this product was taken with the embedder injected. A user deciding whether to
 * buy an embedding quota needs the middle number, and the middle number only exists if a dispatch can
 * withhold the embedder while holding everything else.
 *
 * ## Why the two values are `injected` and `none`, and neither is called `off`
 *
 * `off` names a mechanism that was switched off; this is a channel that was never supplied, and the
 * product's own word for it is "absent". `injected` names what actually happens in the registered
 * configuration: the arm's embedder is handed to the index by the constructor, which is the same
 * arrangement the manual documents for a user.
 */
const INDEX_EMBEDDING_VARIABLE = 'CORTEX_MEMORY_INDEX_EMBEDDING';

/**
 * The two channel states this arm can dispatch.
 *
 * Duplicated from the product's own option rather than imported, for the reason `SUPERSEDED_RENDERINGS`
 * is: the dependency runs the other way. The duplication is not left to trust -- `readIndexEmbedding`
 * rejects anything outside this list, and `tools/__tests__/test_index_embedding_wiring.py` asserts the
 * list against the construct site in `bench/run-ablation.ts`, so a value added on one side and not the
 * other fails a gate rather than producing a run that names a channel it never withheld.
 */
const INDEX_EMBEDDINGS = {
  /** The registered configuration: the arm's embedder reaches `SearchIndexOptions.embed`. */
  injected: 'injected',
  /** The lexical index: `embed` is absent, so the vector channel does not exist for this run. */
  none: 'none',
} as const;

/** The channel a run gets when it names none, which is what every archived artifact carried. */
const DEFAULT_INDEX_EMBEDDING = INDEX_EMBEDDINGS.injected;

/**
 * The channel this run asks for, refusing a name the arm cannot administer.
 *
 * Strict rather than defaulting, for the reason `readSuperseded` is strict, and the size of this one is
 * larger: `91.40 - 39.55` is the measured price of having **a** ranking at all, and the registered
 * 91.40 was produced with the embedder. A dispatch that asked for `none` and silently kept the embedder
 * would publish the registered arm's accuracy under the control's name, and the conclusion drawn from
 * it -- that an embedding provider is worth nothing -- is the one this row exists to settle the other
 * way round.
 */
function readIndexEmbedding(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_INDEX_EMBEDDING;

  const value = raw.trim();
  const known = Object.keys(INDEX_EMBEDDINGS);
  if (!known.includes(value)) {
    throw new Error(
      `${INDEX_EMBEDDING_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised channel is rejected rather than ` +
        'defaulted to injected: this variable exists to price a deployment that owns no embedder, and ' +
        'a run that asked for that arm and kept the embedder would read as evidence that the vector ' +
        'channel is free, which is the opposite of what an unwired dispatch demonstrates.',
    );
  }
  return value;
}

/**
 * The renderings this arm can dispatch, and what each spends.
 *
 * Duplicated from `cortex-memory/src/superseded.ts` rather than imported, because the dependency
 * runs the other way: `cortex-eval` cannot see the product, which is the same reason
 * `PROMPT_CONTRACTS` is a local table. The duplication is not left to trust -- `readSuperseded`
 * rejects anything outside this list, and the arm test asserts the list against the product's own
 * `SUPERSEDED_RENDERINGS`, so a value added on one side and not the other fails here rather than
 * producing a run that names a rendering the product silently ignored.
 */
const SUPERSEDED_RENDERINGS = {
  /** The shipped state: the turn is rendered exactly as it was stored. */
  off: 'off',
  /** The clause is appended inside the turn, and is charged against the evidence budget. */
  mark: 'mark',
  /** The replaced value is shortened in place, and the shortening is not charged. */
  collapse: 'collapse',
} as const;

/** The rendering a run gets when it names none, which is what every archived artifact carried. */
const DEFAULT_SUPERSEDED_RENDERING = SUPERSEDED_RENDERINGS.off;

/**
 * The extraction states this arm can dispatch.
 *
 * Two values, and `none` is the whole point of listing it: every archived artifact printed turns, so
 * "ran the control" and "predates the field" have to be different bytes on the record or the first
 * extraction artifact cannot be compared with anything.
 *
 * The list is local rather than imported from `cortex-memory`, for the reason `SUPERSEDED_RENDERINGS` is:
 * `cortex-eval` imports the product type-only, so the arm validates the name at parse time and the cast at
 * the boundary states a checked fact.
 */
const EXTRACTIONS = {
  /** The shipped state: the reader is shown the turns the transcript holds. */
  none: 'none',
  /**
   * The reader is shown the statements the proposer drew out of those turns (`atom.ts`, `extraction.ts`).
   *
   * This spelling means the **archived question** -- `triage-proposer/v4`, *what is worth remembering* --
   * because that is what `48704774588` and `48728455590` were dispatched under. It is not renamed to say so:
   * a renamed value would make every artifact already on disk unreadable against the code that produced it.
   */
  atoms: 'atoms',
  /**
   * The same atoms, asked the **coverage** question (`extraction-proposer/v1`: *write down what the message
   * says*).
   *
   * A value of its own rather than a second variable, because a reader deciding whether two artifacts are
   * comparable asks one question -- *what was printed* -- and two fields would let a run report `atoms` with a
   * prompt nobody asked for. The dash says which question; the noun says what was rendered.
   *
   * `PREREGISTRATION-EXTRACTION-V2.md` §2 is the registration that dispatches it, and §1 there is the reason:
   * the admission question kept 35.6% of the names in the turns it replaced and sold 12.2 points of `IE`
   * accuracy doing it.
   */
  'atoms-coverage': 'atoms-coverage',
  /**
   * The coverage atoms printed **beside** the turn they came from (`PREREGISTRATION-EXTRACTION-V3.md`).
   *
   * Same question as `atoms-coverage` and a different rendering: the body stays, so names and numbers are
   * present by construction and any movement is the atoms' salience rather than the rewrite's coverage.
   */
  'atoms-alongside': 'atoms-alongside',
} as const;

/** The state a run gets when it names none, which is what every archived artifact was printed under. */
const DEFAULT_EXTRACTION = EXTRACTIONS.none;

/**
 * The extraction state this run asks for, refusing a name the product cannot apply.
 *
 * Strict in the `readSuperseded` shape and for the same reason: a dispatch that asked for atoms and kept
 * printing turns would publish the registered arm's own accuracy as the extraction path's price, and the
 * registration's revert rule would then delete the option on the strength of a run that never exercised it.
 */
function readExtraction(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_EXTRACTION;

  const value = raw.trim();
  const known = Object.keys(EXTRACTIONS);
  if (!known.includes(value)) {
    throw new Error(
      `${EXTRACTION_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised state is rejected rather than ` +
        'defaulted to none: the arm it would silently become is the control, and every number the ' +
        'dispatch then produced would be filed under the treatment.',
    );
  }
  return value;
}

/**
 * The rendering this run asks for, refusing a name the product cannot apply.
 *
 * Strict rather than defaulting, for the reason `readPromptContract` is strict: a run dispatched to
 * price the marker that silently rendered nothing would publish the control's reading under the
 * treatment's name, and the artifact -- whose whole point is that it says what ran -- would agree with
 * the dispatch rather than with the code. `off` is spelled rather than omitted at the call site so
 * that a blank variable is a *state* the record can carry, not a missing field.
 */
function readSuperseded(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_SUPERSEDED_RENDERING;

  const value = raw.trim();
  const known = Object.keys(SUPERSEDED_RENDERINGS);
  if (!known.includes(value)) {
    throw new Error(
      `${SUPERSEDED_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised rendering is rejected rather than ` +
        'defaulted to off: the mechanism this variable exists to price has a measured prior of ' +
        '-4.75 questions, so a run that asked for it and silently rendered the control would be ' +
        'read as evidence that marking does not move knowledge-update, which is the opposite of ' +
        'what an unwired dispatch demonstrates.',
    );
  }
  return value;
}

/**
 * The expansions this arm can dispatch, in the order the config line spells them.
 *
 * `window` is the reference pipeline's own index expansion (§13.151.1, §13.153): the same stage as
 * `llm`, implemented without a model. Its `temp_query_search_pruning.py` spends one gpt-4o call to
 * infer a date range and then moves the items inside it to the front of the list retrieval already
 * produced; this arm resolves the range with `resolveTimeRange` and moves them with a stable
 * partition of the delivered set. So the three values are three implementations of **one stage**
 * rather than three stages, and a run can administer one of them -- which is what one field says.
 */
const QUERY_EXPANSIONS: readonly string[] = ['none', 'llm', 'window'];

/**
 * Read the query expansion, rejecting anything this arm does not implement.
 *
 * Rejected rather than defaulted for the reason `readReviewPass` rejects: a run dispatched to widen
 * retrieval that silently ran the bare question would publish the control's reading under the
 * treatment's name. The two values are named rather than boolean because `none` has to be
 * *sayable* -- an absent field and a run that chose the control are different facts, and an
 * artifact that spells `none` is the one a reader can compare against `llm`.
 */
function readQueryExpansion(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (trimmed === '') return 'none';
  if (!QUERY_EXPANSIONS.includes(trimmed)) {
    throw new Error(
      `${QUERY_EXPANSION_VARIABLE} must be one of ${QUERY_EXPANSIONS.map((name) => JSON.stringify(name)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}.`,
    );
  }
  return trimmed;
}

/**
 * The reply-contract repair a run administers on every route whose gold is not a decline (§13.334).
 *
 * The population is what `tools/reply-shape-census.mjs` counts over an artifact's own replies: 3 to 5 prose refusals
 * per run, every one of them a loss, and 42 to 47 lists of quotations of which only 7 to 13 are losses. Neither shape
 * is visible to the two retries the product already carries -- `reviewBareDecline` needs the token and nothing else,
 * and `reviewPass: 'recover'` is told `answered: true` because `parseAnswer` reads "Not specified in the evidence" as
 * an answer.
 *
 * Five values, because the kinds are disjoint populations and a run has to be able to administer one of them.
 * `echo` is its own value rather than a wider `commitment` for the reason `reply-repair.ts` states: `commitment`
 * was dispatched on `43051879550` and its reading belongs to the nine prose refusals it was registered on.
 * `off` is a value rather than an absent field so a control arm can say it ran the control, the same reason
 * `QUERY_EXPANSIONS` carries `none`.
 */
const REPLY_REPAIR_VARIABLE = 'CORTEX_MEMORY_REPLY_REPAIR';

/** The repairs this arm can dispatch, in the order the config line spells them. */
const REPLY_REPAIRS: readonly string[] = ['off', 'commitment', 'echo', 'shape', 'both'];

/**
 * Read the reply repair, rejecting anything the product does not implement.
 *
 * Rejected rather than defaulted for the reason `readReviewPass` rejects: a run dispatched to administer a repair that
 * silently ran the control would publish an unchanged result, and that result would read as evidence the repair does
 * not matter -- on a population this repository has already spent a dispatch measuring.
 */
function readReplyRepair(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (trimmed === '') return 'off';
  if (!REPLY_REPAIRS.includes(trimmed)) {
    throw new Error(
      `${REPLY_REPAIR_VARIABLE} must be one of ${REPLY_REPAIRS.map((name) => JSON.stringify(name)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}.`,
    );
  }
  return trimmed;
}

/**
 * Read a `[0, 1]` threshold, naming the variable that was wrong.
 *
 * `variable` is a parameter rather than each gate carrying its own copy: the two
 * thresholds are compared against the same clamped `[0, 1]` utility and have the
 * same three failure modes, so two functions would be one rule with a redundant
 * copy -- and the copy is where the second one would eventually lose its guard.
 * What must differ is the message, because a run that fails has to say *which*
 * variable to fix.
 */
function readThreshold(variable: string, raw: string | undefined): number {
  const value = readNumeric(raw);
  if (value === undefined) return 0;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(
      `${variable} must be a number in [0, 1], got ${JSON.stringify(raw)}. ` +
        'The gate compares it against a value bounded by 1, so a threshold above 1 ' +
        'admits nothing, a threshold below 0 admits everything, and NaN admits nothing — ' +
        'each of which completes a full run whose result describes the typo.',
    );
  }
  return value;
}

/**
 * Read the evidence bound, defaulting to unbounded.
 *
 * ## Why the default is unbounded rather than a number
 *
 * A default bound would silently change what every prior artifact means. `§13.12`
 * registers the bound as a dispatch input precisely so that the run which applies
 * one says so, and so the pre-registration guard can compare it against `§10.3`.
 * A default of, say, `16` would make an unconfigured run look identical to a
 * configured one in every artifact.
 *
 * ## Why at least one
 *
 * A bound of `0` would carry no evidence while the record still reported
 * `evidenceTurns > 0` — making a reduced record read as one whose reader was shown
 * nothing. That is the confusion `REDUCED_TURNS_MARKER` exists to prevent, so the
 * value is rejected here rather than clamped, and `buildQuestionRecords` rejects it
 * again at the point where the bound is applied.
 *
 * Non-integers are rejected for the same class of reason as the session budget's:
 * the unit is turns, and a fractional bound has no meaning the artifact could
 * report.
 */
function readEvidenceBound(raw: string | undefined): number {
  const value = readNumeric(raw);
  if (value === undefined) return Number.POSITIVE_INFINITY;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${EVIDENCE_BOUND_VARIABLE} must be a positive integer or unset, got ${JSON.stringify(raw)}. ` +
        'The unit is turns per record; a bound of 0 would carry no evidence while the record ' +
        'still reported evidenceTurns > 0, making a reduced record indistinguishable from one ' +
        'whose reader was shown nothing.',
    );
  }
  return value;
}

/**
 * Read the relevance signal name, rejecting anything unrecognised.
 *
 * Thrown rather than defaulted, and the direction is the opposite of `readToggle`'s for
 * the reason `readConfidenceSignal` gives at length: an unrecognised *boolean* switch
 * running the control arm is safe because the artifact's config line says so, while an
 * unrecognised signal here would let a run dispatched to introduce a ranking publish a
 * delta taken under arrival order. That artifact's own config line would read
 * `relevanceSignal=none`, which is honest and arrives too late -- §13.16's reading of
 * run `38142407062` had to reconstruct the applied configuration from a delta whose two
 * sides differed by a variable the run never named.
 *
 * The accepted set is enumerated from `RELEVANCE_SIGNALS`, so adding a signal is a
 * deliberate edit in one place and the error message lists what does exist.
 */
function readRelevanceSignal(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_RELEVANCE_SIGNAL;

  const value = raw.trim();
  const known = Object.keys(RELEVANCE_SIGNALS);
  if (!known.includes(value)) {
    throw new Error(
      `${RELEVANCE_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised signal is rejected rather ` +
        'than defaulted to "none": a run dispatched to rank the turns its budget buys ' +
        'would otherwise run the arrival-order prefix, and its artifact would read as ' +
        'evidence that ranking does not help.',
    );
  }
  return value;
}

/**
 * Read how the product's lexical channel values a query term.
 *
 * Rejected rather than defaulted, for the reason every guard in this file gives: a run dispatched with
 * `idf` that silently ranked `flat` would publish an unchanged result reading as evidence that term
 * specificity does not matter, and the artifact would name a weighting it did not run.
 */
function readLexicalWeighting(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_LEXICAL_WEIGHTING;

  const value = raw.trim();
  if (!LEXICAL_WEIGHTINGS.includes(value)) {
    throw new Error(
      `${LEXICAL_WEIGHTING_VARIABLE} must be one of ` +
        `${LEXICAL_WEIGHTINGS.map((k) => JSON.stringify(k)).join(', ')} or unset, got ` +
        `${JSON.stringify(raw)}. "flat" counts every content term as one; "idf" weights it by how rare it ` +
        'is in the corpus the index holds; "bm25" scores a turn with saturated term frequency and ' +
        'length normalisation at k1=1.2, b=0.75.',
    );
  }
  return value;
}

/**
 * Read the lexical channel's analysis.
 *
 * Rejected rather than defaulted on an unrecognised value, for the reason `readLexicalWeighting` gives: a
 * dispatch sent to stem its terms that silently matched surfaces would publish an unchanged result reading as
 * evidence that stemming does not help, and the artifact would name a mechanism it never administered.
 */
function readLexicalAnalysis(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_LEXICAL_ANALYSIS;
  const value = raw.trim();
  if (!LEXICAL_ANALYSES.includes(value)) {
    throw new Error(
      `${LEXICAL_ANALYSIS_VARIABLE} must be one of ` +
        `${LEXICAL_ANALYSES.map((k) => JSON.stringify(k)).join(', ')} or unset, got ${JSON.stringify(raw)}. ` +
        '"none" compares surface words; "english" compares Porter stems, so "bikes" reaches "bike".',
    );
  }
  return value;
}

/**
 * Read the boundary clock's switch.
 *
 * Rejected rather than defaulted on an unrecognised value, for the reason `readLexicalWeighting` gives: a
 * dispatch sent to label every boundary that silently rendered the control would publish an unchanged
 * result reading as evidence that the label does not help, and the artifact would name a mechanism it
 * never administered. `off` and `on` rather than a boolean because a mistyped `treu` must be a refusal
 * and not a false.
 */
function readSessionClock(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_SESSION_CLOCK;
  const value = raw.trim();
  if (!SESSION_CLOCKS.includes(value)) {
    throw new Error(
      `${SESSION_CLOCK_VARIABLE} must be one of ` +
        `${SESSION_CLOCKS.map((k) => JSON.stringify(k)).join(', ')} or unset, got ${JSON.stringify(raw)}. ` +
        '"on" writes each session boundary the date its rendered block states; "off" is the registered arm.',
    );
  }
  return value;
}

/**
 * Read the L2 navigation producer.
 *
 * Rejected rather than defaulted on an unrecognised value, for the reason `readSessionClock` gives: a
 * dispatch that asked for summaries and silently ran the control would publish an unchanged result reading
 * as evidence that the block does not help, and the artifact would name a mechanism it never administered.
 */
function readL2Summaries(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_L2_SUMMARIES;
  const value = raw.trim();
  if (!L2_SUMMARIES.includes(value)) {
    throw new Error(
      `${L2_SUMMARIES_VARIABLE} must be one of ` +
        `${L2_SUMMARIES.map((k) => JSON.stringify(k)).join(', ')} or unset, got ${JSON.stringify(raw)}. ` +
        '"model" summarises each delivered session with the reader LLM; "extractive" prints its turns without ' +
        'a model call; "off" is the registered arm.',
    );
  }
  return value;
}

/**
 * Read the rendering's form list.
 *
 * Rejected rather than defaulted on an unrecognised value, for the reason every guard in this file gives: a
 * dispatch sent to render by form that silently rendered the control would publish an unchanged result
 * reading as evidence that the form does not help, and its artifact would name a mechanism it never
 * administered. `raw` and `layered` rather than a boolean because a mistyped `layerd` must be a refusal and
 * not a false.
 */
function readResolution(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_RESOLUTION;
  const value = raw.trim();
  if (!RESOLUTIONS.includes(value)) {
    throw new Error(
      `${RESOLUTION_VARIABLE} must be one of ` +
        `${RESOLUTIONS.map((k) => JSON.stringify(k)).join(', ')} or unset, got ${JSON.stringify(raw)}. ` +
        '"layered" prints a long turn as a window around its match with the question, or as one line of its ' +
        'opening plus its numeric sentences when it shares no term; "raw" is the registered arm.',
    );
  }
  return value;
}

/**
 * Read the unit the relevance budget is spent in.
 *
 * Rejected rather than defaulted on an unrecognised value, for the reason every guard in
 * this file gives: a run dispatched to spend the room on whole sessions that silently ran
 * the turn unit would publish an unchanged result reading as evidence that the unit does
 * not matter. The measurement and the claim would be about different experiments, and only
 * the artifact's own configuration line would show it -- which is exactly what the guard
 * makes impossible.
 */
function readRelevanceUnits(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return DEFAULT_RELEVANCE_UNITS;

  const value = raw.trim();
  const known = Object.keys(RELEVANCE_UNITS);
  if (!known.includes(value)) {
    throw new Error(
      `${RELEVANCE_UNITS_VARIABLE} must be one of ${known.map((k) => JSON.stringify(k)).join(', ')} ` +
        `or unset, got ${JSON.stringify(raw)}. An unrecognised unit is rejected rather ` +
        'than defaulted to "turn": a run dispatched to complete whole sessions would ' +
        'otherwise spend the room on turns, and its artifact would read as evidence that ' +
        'the unit does not matter.',
    );
  }
  return value;
}

/**
 * Read how many turns per question the relevance index scores.
 *
 * Strict, for the same class of reason as `readEvidenceBound`: the unit is turns, so a
 * fraction or a non-number describes nothing, and `0` is the dangerous value rather than
 * the harmless one. At `0` the retrieval returns no hits, every turn receives the
 * unscored floor, the selection degenerates to arrival order -- and the artifact's config
 * line says `relevanceSignal=retrieval`. That is a run reporting a treatment it did not
 * administer, which is the defect every "reject rather than default" guard in this file
 * exists to prevent.
 */
function readRelevanceTopK(raw: string | undefined): number {
  const value = readNumeric(raw);
  if (value === undefined) return DEFAULT_RELEVANCE_TOP_K;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${RELEVANCE_TOP_K_VARIABLE} must be a positive integer or unset, got ` +
        `${JSON.stringify(raw)}. The unit is turns scored per question; a width of 0 ` +
        'scores nothing, which leaves every turn at the unscored floor -- so the ' +
        'selection would be arrival order while the config line claimed a ranking.',
    );
  }
  return value;
}

/**
 * Read the evidence budget, defaulting to the product's own default (`PROMPT_ROOM_DEFAULT`).
 *
 * ## Why a smaller budget is accepted but zero is not
 *
 * A run may legitimately want a smaller room — it is the cheapest way to test whether the room
 * matters at all — so any positive integer is allowed. `0` is refused because the allocator would
 * fail at its first step and every question would answer from no evidence while the artifact
 * recorded a budget; that is a defect reading as a configuration, which is §7.4's failure mode.
 */
function readMaxPromptChars(raw: string | undefined): number | undefined {
  const value = readNumeric(raw);
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${MAX_PROMPT_CHARS_VARIABLE} must be a positive integer or unset, got ` +
        `${JSON.stringify(raw)}. The unit is UTF-16 code units of the whole prompt; a budget of 0 ` +
        'leaves the allocator nothing to spend and every question answers from no evidence, while ' +
        'the artifact would record a budget rather than a defect.',
    );
  }
  return value;
}

/**
 * The per-question budget as one input carries it, or `undefined` for none.
 *
 * The grammar is `coverage=<0,1>[,floor=<chars>][,margin=<multiplier>]`, and the parser is strict in the
 * three ways §14.126 needs it to be:
 *
 * 1. **`coverage` is required.** A plan with no target is a plan with no reading -- the artifact could
 *    not say what share of the relevance mass its cut was asked to explain, and two runs at different
 *    targets would carry the same bytes.
 * 2. **An unknown key is refused rather than ignored.** A typo in `coverage` would otherwise leave the
 *    default in place, which is precisely the failure an input that parses as empty produces: the run
 *    answers at its route's full width while the config line claims a cut.
 * 3. **Every number is range-checked.** `coverage` in `(0, 1]`, `floor` a non-negative integer, `margin`
 *    at least 1. A margin below 1 would under-fund the selector -- the one direction that costs accuracy
 *    -- and a coverage above 1 would fund nothing.
 */
function readWidthPlan(raw: string | undefined): WidthPlan | undefined {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') return undefined;

  const parts = new Map<string, string>();
  for (const pair of trimmed.split(',')) {
    const at = pair.indexOf('=');
    if (at <= 0) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} expects \`key=value\` pairs, got ${JSON.stringify(pair)}. ` +
          'The grammar is `coverage=<0,1>[,floor=<chars>][,margin=<multiplier>]`.',
      );
    }
    const key = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    if (parts.has(key)) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} names \`${key}\` twice; the first value is not the one applied.`,
      );
    }
    parts.set(key, value);
  }

  const unknown = [...parts.keys()].filter((key) => !['coverage', 'floor', 'margin'].includes(key));
  if (unknown.length > 0) {
    // Refused rather than dropped, because the alternative is a run whose config line records a cut it
    // never made -- the shape `§14.131` found in the sampler, arriving through a typo instead of an
    // unforwarded variable.
    throw new Error(
      `${MAX_PROMPT_CHARS_VARIABLE} does not know ${unknown.map((key) => JSON.stringify(key)).join(', ')}. ` +
        'Known keys: coverage, floor, margin.',
    );
  }

  const number = (key: string): number | undefined => {
    const text = parts.get(key);
    if (text === undefined) return undefined;
    const value = Number(text);
    if (text === '' || !Number.isFinite(value)) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} wants a number for \`${key}\`, got ${JSON.stringify(text)}.`,
      );
    }
    return value;
  };

  const coverage = number('coverage');
  if (coverage === undefined) {
    throw new Error(
      `${MAX_PROMPT_CHARS_VARIABLE} requires \`coverage\`. Without a target the plan has no reading: the ` +
        'artifact could not say what share of the relevance mass the cut was asked to explain.',
    );
  }
  if (!(coverage > 0) || coverage > 1) {
    throw new Error(
      `${MAX_PROMPT_CHARS_VARIABLE} wants coverage in (0, 1], got ${coverage}. Above 1 the plan funds nothing ` +
        'and at 0 it funds one turn, so neither is a budget.',
    );
  }

  const floorChars = number('floor') ?? WIDTH_PLAN_DEFAULT_FLOOR;
  if (!Number.isInteger(floorChars) || floorChars < 0) {
    throw new Error(
      `${MAX_PROMPT_CHARS_VARIABLE} wants a non-negative integer floor, got ${floorChars}. The unit is ` +
        'rendered evidence characters; a fractional floor is a number no prompt can spend.',
    );
  }

  const renderMargin = number('margin') ?? WIDTH_PLAN_DEFAULT_MARGIN;
  if (renderMargin < 1) {
    throw new Error(
      `${MAX_PROMPT_CHARS_VARIABLE} wants a margin of at least 1, got ${renderMargin}. The renderer prefixes ` +
        'each block, so a prefix measured in raw characters is shorter rendered than delivered -- a ' +
        'margin below 1 hands the selector less room than the plan reports, and the turns the plan ' +
        'counted as delivered are dropped.',
    );
  }

  return { coverage, floorChars, renderMargin };
}

/** The cap as the dispatch states it: a width, and whether a cut prints a mark of omission. */
type TurnCapSpec = {
  width?: number;
  marker: string;
  /** Which slice of a turn the cap keeps; absent is the head, which is every archived prompt. */
  window?: string;
};

/**
 * The evidence budget as one input carries it: a scalar, a map, a plan, a map **and** a plan, or nothing.
 *
 * ## Why four shapes on one variable
 *
 * Because the workflow sits at 24 of GitHub's 25 dispatch inputs and `test_dispatch_inputs.py` forbids
 * sitting at the ceiling. `turnCutMarker` took the same route onto the per-turn cap's value and the route
 * map took it onto this one; the plan is the third thing that wanted an input and could not have one.
 *
 * ## Why the plan and the map must coexist rather than replace each other
 *
 * They are orthogonal and both are needed by the one experiment that uses them. `maxPromptCharsByRoute`
 * is a **ceiling** -- `multi-session` at 48,460 and the other four at 24,000 -- while `widthPlan` is a
 * **per-question budget** that `fitToBudget` spends as `min(room, plan)`. So `C6`'s criterion 3 (a single
 * variable, with the two route ceilings untouched) is satisfiable **only** by a value that carries both:
 * replacing the map with a plan would move the room and the budget in one dispatch, and no reading could
 * say which of them earned the delta.
 *
 * ## The grammar, and the character that decides each shape
 *
 *   `<digits>`                                  -- a scalar room
 *   `abstention:24000,...,multi-session:48460`  -- a per-route room
 *   `coverage=0.9[,floor=4000][,margin=1.15]`   -- a plan
 *   `multi-session:48460,coverage=0.9`          -- both, one item each
 *
 * Items are split on commas and each is classified by the character it contains: an item with `=` is a
 * plan parameter and an item with `:` is a route. That is why `floor=4000` can never reach the route
 * parser -- it is routed by its own character rather than by a guess about the whole string.
 *
 * An absent or blank input returns an **empty object**, not a default: "the product default" is the
 * absence of the field, and a field carrying the number would make an artifact from before §13.213
 * indistinguishable from one that chose 24,000.
 */
function readPromptBudget(raw: string | undefined): {
  maxPromptChars?: number;
  maxPromptCharsByRoute?: Record<string, number>;
  widthPlan?: WidthPlan;
} {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '') return {};
  const items = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  const assignments = items.filter((item) => item.includes('='));
  const rooms = items.filter((item) => !item.includes('='));

  // A plan is parsed from its own items only, so a neighbouring route room cannot be read as an unknown
  // key and a plan key cannot be read as a route name. `readWidthPlan` refuses a blank result, which is
  // why no `undefined` check is needed on the way back.
  const plan = assignments.length === 0 ? undefined : readWidthPlan(assignments.join(','));
  // A single item with no colon is the scalar shape; anything else is a map, and the map parser owns the
  // refusals for an unknown route name, a duplicate pair and a width that is not a positive integer.
  const scalar =
    rooms.length === 1 && !rooms[0]!.includes(':') ? readMaxPromptChars(rooms[0]) : undefined;
  const byRoute =
    rooms.length === 0 || scalar !== undefined ? undefined : readRouteRooms(rooms.join(','));

  return {
    ...(scalar === undefined ? {} : { maxPromptChars: scalar }),
    ...(byRoute === undefined ? {} : { maxPromptCharsByRoute: byRoute }),
    ...(plan === undefined ? {} : { widthPlan: plan }),
  };
}

/**
 * Read the per-route rooms a budget input carries, or `undefined` for one room for every route.
 *
 * ## Why this rides the budget input rather than taking one of its own
 *
 * The workflow sits one dispatch input below GitHub's ceiling of 25, and its own suite forbids
 * sitting *at* the ceiling -- the reason `maxTurnChars` already carries `:ellipsis` in its grammar
 * (the same precedent, and `maxTurnChars`'s own docstring records it). The two shapes cannot be
 * confused: a scalar budget is digits, and a map contains a colon, so the parse is decided by a
 * character rather than by a guess. A run that wants both states the map and takes the product
 * default (48,000 since §13.213, which is the value the registered arm passed explicitly) for the
 * routes it does not name.
 *
 * ## Why every malformed input is refused rather than dropped
 *
 * Three shapes are rejected: a pair with no width, a route this module does not know, and a width
 * that is not a positive integer. All three would otherwise be *applied to nothing*, and the run
 * would proceed with the global room while its artifact's config line claimed a redistribution --
 * the §7.4 defect, in the one field a reader uses to attribute the whole delta.
 *
 * A duplicate is the fourth and the quietest. `Object.entries` over a map built by assignment keeps
 * the last value, so `flat:20000,flat:29000` would apply 29,000 and record one of the two numbers
 * depending on the order the record was serialised, which is a difference no field announces.
 *
 * Ordering is by the product's own route list, so two spellings of one map produce one config line
 * and the artifact does not distinguish `flat:29000,multi-session:55900` from its reverse.
 */
function readRouteRooms(raw: string): Record<string, number> {
  const trimmed = raw.trim();
  const out: Record<string, number> = {};
  for (const part of trimmed.split(',')) {
    const pair = part.trim();
    const colon = pair.lastIndexOf(':');
    if (colon <= 0 || colon === pair.length - 1) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} must be a comma-separated list of "<route>:<chars>" ` +
          `pairs, got ${JSON.stringify(raw)}. The pair ${JSON.stringify(pair)} names no width.`,
      );
    }
    const name = pair.slice(0, colon).trim();
    const widthText = pair.slice(colon + 1).trim();
    if (!Object.hasOwn(TURN_CAP_ROUTES, name)) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} named ${JSON.stringify(name)}, which is not a route; ` +
          `the routes are ${Object.keys(TURN_CAP_ROUTES)
            .map((route) => JSON.stringify(route))
            .join(
              ', ',
            )}. An unrecognised name is refused rather than ignored, because a run that ` +
          'applied six of seven entries would report every number consistent with having applied ' +
          'all of them.',
      );
    }
    if (Object.hasOwn(out, name)) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} named ${JSON.stringify(name)} twice. The last value ` +
          'would win while the config line recorded both, so the artifact would describe a room ' +
          'the prompt was not assembled under.',
      );
    }
    const width = Number(widthText);
    if (!/^\d+$/u.test(widthText) || !Number.isInteger(width) || width < 1) {
      throw new Error(
        `${MAX_PROMPT_CHARS_VARIABLE} gave ${JSON.stringify(name)} the width ` +
          `${JSON.stringify(widthText)}, which is not a positive integer. The unit is UTF-16 code ` +
          "units of that route's whole prompt; `0` leaves the allocator nothing to spend and the " +
          'route would answer from no evidence while the artifact recorded a room.',
      );
    }
    out[name] = width;
  }
  // Ordered by the product's own list, so two spellings of one map produce one config line. Built
  // with a loop rather than `fromEntries` so the value is read once and is known to be present.
  const ordered: Record<string, number> = {};
  for (const route of ALL_TURN_CAP_ROUTES) {
    const width = out[route];
    if (width !== undefined) ordered[route] = width;
  }
  return ordered;
}
/**
 * Read the per-turn character cap and its marker, defaulting to none.
 *
 * ## Why zero is refused rather than treated as "no cap"
 *
 * A cap of `0` is not an empty configuration, it is a prompt whose evidence section reads
 * `1. `, `2. `, `3. ` with nothing after the numbers -- while `carried` still reports 26
 * turns and every coverage count is computed from the turns as they arrived. The artifact
 * would then show a run that delivered 54% of its gold with an empty evidence section, and
 * no reader could tell that from a retrieval failure. The guard refuses the state rather
 * than discovering it in a reading.
 *
 * A fraction is refused for the reason the width's fraction is: the unit is characters of
 * text, and `1.5` completes a run whose cap is not the number it names.
 *
 * ## Why one reader for the width and the marker
 *
 * The grammar (`<width>`, `<width>:<marker>`, blank or `none`) makes them one value, so two
 * readers would have to agree about where the split is. The marker is enumerated from
 * `TURN_CUT_MARKERS` and refused when unknown, for the reason every guard in this file gives --
 * a run dispatched to mark its cuts that rendered them silently would publish an unchanged
 * number reading as evidence that the mark does not matter.
 *
 * `none` as a spelling of "no cap" is kept from the original reader because §10.3 registers the
 * adopted configuration that way and a dispatch must be able to send the value its registration
 * names.
 */
function readTurnCap(raw: string | undefined): TurnCapSpec {
  const trimmed = raw?.trim() ?? '';
  if (trimmed === '' || trimmed.toLowerCase() === 'none') {
    return { marker: DEFAULT_TURN_CUT_MARKER };
  }

  const parts = trimmed.split(':');
  const widthText = parts[0] ?? '';
  // An empty segment means "not named" rather than "the empty name". Without it the natural spelling of a
  // window with the default marker -- `400::match` -- would be refused for naming a marker that is a blank,
  // and the reader's only recourse would be to spell a marker the window then overrides.
  const markerText = parts[1] === '' ? undefined : parts[1];
  const windowText = parts[2] === '' ? undefined : parts[2];
  if (parts.length > 3) {
    throw new Error(
      `${MAX_TURN_CHARS_VARIABLE} takes an optional marker and an optional window, got ` +
        `${JSON.stringify(raw)}. The grammar is <width>[:<none|ellipsis>[:<head|match>]]; ` +
        'all three describe one decision -- how much of a turn a prompt carries, whether the ' +
        'cut says so, and which characters it keeps -- so none of them is a list.',
    );
  }
  if (windowText !== undefined && !(windowText in TURN_WINDOWS)) {
    throw new Error(
      `${MAX_TURN_CHARS_VARIABLE}'s window must be one of ` +
        `${Object.keys(TURN_WINDOWS)
          .map((k) => JSON.stringify(k))
          .join(', ')}, got ${JSON.stringify(raw)}. An unrecognised window is rejected rather ` +
        'than ignored: the run would render the head while its config claimed an anchored ' +
        'window, and its result would read as evidence that the window does not matter.',
    );
  }
  if (markerText !== undefined && !(markerText in TURN_CUT_MARKERS)) {
    throw new Error(
      `${MAX_TURN_CHARS_VARIABLE}'s marker must be one of ` +
        `${Object.keys(TURN_CUT_MARKERS)
          .map((k) => JSON.stringify(k))
          .join(', ')}, got ` +
        `${JSON.stringify(raw)}. An unrecognised marker is rejected rather than ignored: the ` +
        'run would render every cut silently while its config claimed a mark, and its result ' +
        'would read as evidence that the mark does not matter.',
    );
  }

  const value = Number(widthText);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${MAX_TURN_CHARS_VARIABLE} must be a positive integer or unset, got ` +
        `${JSON.stringify(raw)}. The unit is characters per turn, and a cap of 0 emits every ` +
        'turn number with no text after it while every coverage count still reports the ' +
        'turns as they arrived -- a prompt that reads as empty evidence and an artifact ' +
        'that reads as a delivery. The optional suffix is the marker: `<width>:ellipsis` ' +
        'prints a mark of omission where the cap cut.',
    );
  }

  // A window that always marks cannot be dispatched as a silent one. The refusal is here rather than in the
  // renderer because the artifact records `turnCutMarker` as a fact about the prompt: a run that named the
  // window and `none` would print an elision on every block while its own config line said it printed none,
  // and that is the defect class this file's guards exist for -- a configuration claiming a rendering the
  // prompt did not have.
  if (windowText === 'match' && markerText !== undefined && markerText !== 'ellipsis') {
    throw new Error(
      `${MAX_TURN_CHARS_VARIABLE}'s window \`match\` always marks its elisions, so its marker can only be ` +
        `\`ellipsis\` or unnamed, got ${JSON.stringify(raw)}. Dispatch \`<width>::match\` (the default ` +
        'marker becomes `ellipsis` for this window) or `<width>:ellipsis:match`.',
    );
  }

  return {
    width: value,
    marker: markerText ?? (windowText === 'match' ? 'ellipsis' : DEFAULT_TURN_CUT_MARKER),
    ...(windowText === undefined ? {} : { window: windowText }),
  };
}

/**
 * Read the routes the cap reaches: `all` (default), `none`, or a comma-separated list of names.
 *
 * ## Why three spellings rather than two
 *
 * `all` is the shipped state and is what §10.3 registers, so a dispatch can send the value the
 * registration names rather than relying on a blank resolving to it through a different path --
 * the defect §13.69 records for `maxTurnChars: none`. `none` is a reach of **nothing**, which is a
 * different statement from absence and is the only way to configure a cap the run does not apply.
 * Collapsing them into one would make the config line unable to say which it was.
 *
 * ## Why an unknown name is rejected
 *
 * Because the failure is silent otherwise. A typo would run the cap on five routes while the
 * artifact said six, and every number in the run would be consistent with the claim -- the §7.4
 * side-channel defect, in the one field where the artifact is the only witness.
 */
function readMaxTurnCharsRoutes(raw: string | undefined): readonly string[] {
  return readRouteReach(raw, MAX_TURN_CHARS_ROUTES_VARIABLE);
}

/**
 * Read a route reach: `all`, `none`, or a comma-separated list of route names.
 *
 * Shared by the cap's reach and the role filter's, because the semantics are identical and two
 * copies would eventually disagree about `none` or about ordering. The variable name is a
 * parameter so each caller's rejection names the input the operator actually set.
 */
function readRouteReach(raw: string | undefined, variable: string): readonly string[] {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'all') return ALL_TURN_CAP_ROUTES;
  if (trimmed.toLowerCase() === 'none') return [];
  const named = trimmed.split(',').map((part) => part.trim());
  for (const name of named) {
    // `Object.hasOwn`, not `in`. The table is an object literal, so `in` also answers true for
    // every inherited member -- `toString`, `constructor`, `__proto__` -- and such a name would
    // pass validation and then be dropped by the filter below, which is exactly the silent
    // five-of-six application the message argues against. §13.198 gave the table a second reader
    // in `llm-factory`, and the same hole was there; both sides were fixed together.
    if (!Object.hasOwn(TURN_CAP_ROUTES, name)) {
      throw new Error(
        `${variable} must be "all", "none", or a comma-separated list of ` +
          `${Object.keys(TURN_CAP_ROUTES)
            .map((route) => JSON.stringify(route))
            .join(', ')}; ` +
          `got ${JSON.stringify(raw)}. An unrecognised route is rejected rather than ignored, ` +
          'because a run that applied the filter to five of six routes would report every ' +
          'number consistent with having applied it to six.',
      );
    }
  }
  // De-duplicated and ordered by the product's own list, so two spellings of one reach produce
  // one config line and the artifact does not distinguish `flat,temporal` from `temporal,flat`.
  return ALL_TURN_CAP_ROUTES.filter((route) => named.includes(route));
}

/**
 * Read the roles the evidence may be built from, or `undefined` for no filter.
 *
 * Blank and `all` are the identity, which is the state every archived run is in. `none` is
 * **refused** rather than read as the empty list: the product rejects an empty list because it
 * admits no evidence at all, so a run that spelled `none` would fail at construction with a
 * message about a different layer. Rejecting it here names the input.
 */
function readEvidenceRoles(raw: string | undefined): readonly string[] | undefined {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'all') return undefined;
  const named = trimmed
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  if (named.length === 0) {
    throw new Error(
      `${EVIDENCE_ROLES_VARIABLE} must be "all" or a comma-separated list of ` +
        `${EVIDENCE_ROLE_ORDER.map((role) => JSON.stringify(role)).join(', ')}; ` +
        `got ${JSON.stringify(raw)}.`,
    );
  }
  for (const name of named) {
    if (!(name in EVIDENCE_ROLES)) {
      throw new Error(
        `${EVIDENCE_ROLES_VARIABLE} must be "all" or a comma-separated list of ` +
          `${EVIDENCE_ROLE_ORDER.map((role) => JSON.stringify(role)).join(', ')}; ` +
          `got ${JSON.stringify(raw)}. \`none\` is refused because an empty role set admits ` +
          'no evidence at all: omit the input to run unfiltered, which is the state every ' +
          'archived run is in.',
      );
    }
  }
  // De-duplicated and in the vocabulary's order, for the reason the reach is: one configuration
  // must have one spelling in the artifact's line.
  return EVIDENCE_ROLE_ORDER.filter((role) => named.includes(role));
}

/**
 * Read how many turns a session budget admits, defaulting to unbounded.
 *
 * The blank rule is `readNumeric`'s; `Infinity` is the honest default because
 * `selectSessionBudget` returns every session that fits and the identity
 * configuration presents all of them.
 */
function readSessionBudget(raw: string | undefined): number {
  const value = readNumeric(raw);
  if (value === undefined) return Number.POSITIVE_INFINITY;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(
      `${BUDGET_VARIABLE} must be a non-negative integer or unset, got ${JSON.stringify(raw)}. ` +
        'The unit is turns, and selectSessionBudget returns [] for a budget <= 0 — which ' +
        'abstains on every question for a reason no artifact records.',
    );
  }
  return value;
}

/**
 * Read the ceiling of the value function, defaulting to the hardcoded `0.5`.
 *
 * The blank rule is `readNumeric`'s, so an unfilled dispatch input arrives as
 * "not configured" and falls back to `DEFAULT_SOURCE_TRUST` -- the value every
 * prior run effectively used. Blank is deliberately NOT read as `0`: `0` is a
 * meaningful configuration ("trust nothing", which admits nothing and abstains on
 * every question) and collapsing the two would make the historical default
 * unreachable while looking identical to "left alone". `'0'` stays expressible,
 * which is the mirrored-defect rule from `readNumeric`'s docstring.
 *
 * The range check matches the thresholds' and exists for the same three reasons,
 * with one addition specific to this field: because the value function is
 * `confidence * sourceTrust * (0.5 + 0.5 * recency)`, a `sourceTrust` above `1`
 * makes the model's own ceiling `1` unattainable-but-exceedable, so the number in
 * the artifact would no longer describe the bound the code enforced.
 */
function readSourceTrust(raw: string | undefined): number {
  const value = readNumeric(raw);
  if (value === undefined) return DEFAULT_SOURCE_TRUST;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(
      `${SOURCE_TRUST_VARIABLE} must be a number in [0, 1], got ${JSON.stringify(raw)}. ` +
        'It scales the value function confidence * sourceTrust * (0.5 + 0.5 * recency), so it ' +
        'sets the ceiling the thresholds are compared against: above 1 the model bound no longer ' +
        'holds, below 0 or NaN admits nothing — each completing a full run whose result describes ' +
        'the argument.',
    );
  }
  return value;
}

/**
 * Projects the parsed options onto the persisted report field.
 *
 * `Infinity` becomes `null`, and the conversion happens here rather than at
 * `JSON.stringify` time. `JSON.stringify(Infinity)` is `null`, so an artifact that
 * carried `Infinity` in memory would be re-read as `null` while a comparison made
 * in the same process still saw `Infinity` — the persisted form and the live form
 * would disagree, and only one of them is what a reader downloads. Stating `null`
 * on the way in makes the persisted form the only form.
 *
 * Both thresholds are projected verbatim. They are already validated `[0, 1]`
 * numbers and have no unrepresentable value, so there is nothing to convert — and
 * converting them would be the bug this field exists to close. The arm's
 * `retrievalThreshold` reached the report only after run `37094200823` published a
 * `6.40%` feature accuracy whose artifact described its configuration as
 * `threshold=0`, i.e. as the identity gate, while the retrieval decision the
 * docstring promised was not being made at all.
 *
 * `sourceTrust` is projected for the same reason, and it is emitted even when it
 * holds the default. Omitting a defaulted field would make "this run left the
 * ceiling alone" and "this artifact predates the field" the same bytes, which is
 * precisely the ambiguity `37110579101` created when it reproduced `37094200823`'s
 * number without either artifact naming the ceiling.
 */
/**
 * Refuse a reranker that the arm's ranking cannot reach.
 *
 * ## Why this is a refusal and not a warning
 *
 * The stage reorders the retrieved pool, and the pool exists only when a relevance signal builds
 * one: with `relevanceSignal: none` the budget spends arrival order, and with `retrieval-session` the
 * score is a **session** constant projected onto its turns — neither has a pool for a cross-encoder
 * to permute. Configuring `CORTEX_MEMORY_RERANK=on` in either state produces an arm whose artifact
 * names a stage that provably never ran, and whose delta would then be read as the reranker's
 * verdict. That is the inert-configuration defect `retrievalThreshold: 0.25` cost a round for
 * (§10.10), and the test is cheap.
 *
 * Throwing rather than logging: a run that is provably incapable of administering its treatment must
 * not produce a number at all. The dispatch is one line away from correct, and the message says which
 * line.
 */
/**
 * The reranking record the artifact carries, assembled from what the run actually built.
 *
 * ## Why this is here rather than at the call site
 *
 * The assembly is a decision, not plumbing: the control must be spelled `provider: 'none'` while the
 * treatment must carry the identity **and** the census **and** the declared wire limits, and those
 * three travel together because any two of them alone is the ambiguity §13.115 exists to remove. The
 * CLI is excluded from coverage as an entry point, so a branch written there would be a branch no test
 * could reach -- the defect `bench-arm-options.ts` was written about, where "deleting it, defaulting
 * it on, or reading the wrong environment variable each left every test green".
 *
 * `census` is threaded only for a real stage: a control has nothing to count, and a zeroed census would
 * claim the stage ran and found nothing.
 */
export function toRerankRecord(
  identity: RerankIdentity,
  bounds: RerankBounds,
  census: RerankCensus | undefined,
): NonNullable<MemoryArmConfig['rerank']> {
  if (identity.provider === 'none') {
    return { provider: 'none' };
  }
  return {
    ...identity,
    bounds,
    ...(census === undefined ? {} : { census }),
  };
}

/**
 * Whether this signal makes the **product** build and own the ranking.
 *
 * A named predicate rather than a string comparison at each call site, because there are two call sites and
 * they have to agree: the run wires `index` into the product when this is true and the harness's
 * `relevanceFor` when it is false, and a file whose two decisions disagreed would pass a callback *and* an
 * index to a class that resolves one of them first (`#relevanceFor` returns the override), so the artifact
 * would name the treatment that did not run.
 *
 * `bench/**` is outside the coverage boundary, which is the second reason the decision lives here: a
 * comparison written in the CLI is a comparison no test can reach, and this repository has already paid for
 * that class once (§14: three broken links, all in the excluded file).
 */
export function buildsProductIndex(relevanceSignal: string): boolean {
  return relevanceSignal === 'self-index';
}

/**
 * What a run's artifact can say about the ranking that produced its evidence.
 *
 * | value | the pool lives in | what `goldOverlap` can answer |
 * | --- | --- | --- |
 * | `ranked` | the harness (`relevance-index.ts`) | where each gold turn sat in the ranking, and how many of them it surfaced |
 * | `product-reported` | the product, reported per question | where each gold turn sat in the order the room was **cut from**, and how many of them it carried |
 * | `product-unreported` | the product, but it reported no order | where each gold turn sat **in the delivery**, and nothing about the turns it did not deliver |
 * | `none` | nowhere | nothing, and the budget spent arrival order |
 *
 * ## Why `carried < total` needs this beside it
 *
 * `S18`'s pair read `goldOverlap.carried / total` on 121 multi-session questions, sixteen of them
 * short of parity, and the artifact could not say whether those gold turns were **never ranked** or
 * **ranked and cut by the 48,460-character room**. The two readings license opposite next steps --
 * a ranking change versus a wider room -- and the registered arm has been `self-index` since `S9`,
 * so `product-unreported` was true of every artifact this campaign reported on, not of one bad run.
 *
 * ## Why `product-reported` is a reading of the records and not of the configuration
 *
 * `product-unreported` used to be derived from the signal alone, which was right only while the
 * product had no way to report: the same signal now yields a pool on the questions where the index
 * was built and none on the questions where it was not, so a field derived before the run would
 * state a capability the artifact may not hold. The count is therefore taken from the records --
 * `goldOverlap.pool` present on at least one question -- and the two product values are that
 * count's two outcomes. A run whose product built no index says so, which is a different artifact
 * from one whose product was never asked.
 *
 * ## Why `ranked` and `product-reported` stay apart
 *
 * They support the same reading and they are not the same provenance: an artifact claiming `ranked`
 * was ranked by the harness, and a reader comparing two runs needs to know which ranking a rank
 * refers to before comparing ranks. One value would make the two indistinguishable at exactly the
 * field that exists to keep them apart.
 *
 * ## What `-1` means, which changed with the order it is measured in
 *
 * On the harness values the pool is `relevance-index.ts`'s candidate list, so `-1` is "the ranker did
 * not offer this turn" -- a `k` bound or a miss. On `product-reported` since round 148 the order is the
 * **selection's**, which lists every candidate the window considered (turns the index never scored sit
 * at zero, last), so `-1` there means the turn was not a candidate at all: a role filter
 * (`evidenceRoles`) or a route filter removed it before the window saw it. That is a reading about a
 * filter rather than about a ranking, and it is the row the round-147 pool shape could not express
 * without also claiming, wrongly, that a rank inside the delivery implied a delivered turn
 * (`a1cc6108`: rank 199, 204 turns delivered, not delivered).
 */
type GoldAccount = 'ranked' | 'product-reported' | 'product-unreported' | 'none';

/**
 * The four-value derivation, in one place, for the reason {@link buildsProductIndex} is a function.
 *
 * `reportedPools` is the number of questions whose record carried a pool, which is why this cannot be
 * evaluated before the run: it is a count of what happened rather than a statement about what was
 * configured.
 */
function goldAccountOf(relevanceSignal: string, reportedPools: number): GoldAccount {
  if (relevanceSignal === 'none') return 'none';
  if (!buildsProductIndex(relevanceSignal)) return 'ranked';
  return reportedPools > 0 ? 'product-reported' : 'product-unreported';
}

export function assertRerankReachesRanking(
  relevanceSignal: string,
  rerank: MemoryArmConfig['rerank'] | undefined,
): void {
  if (rerank === undefined || rerank.provider === 'none') {
    return;
  }
  // `retrieval-anchored` is included because the reranker runs over its pool too: restoration is
  // downstream of the stage, so enabling both means the cross-encoder reorders the retrieved pool and
  // the neighbourhoods are restored around the anchors that reordering produced.
  if (
    relevanceSignal === 'retrieval' ||
    relevanceSignal === 'retrieval-hybrid' ||
    relevanceSignal === 'retrieval-anchored' ||
    // `self-index` builds the pool inside the product (`SearchIndex`), which takes the reranker as its own
    // option — so the stage has something to reorder here too, and refusing it would make the one signal
    // that can carry a cross-encoder inside the product the one signal that cannot be dispatched with one.
    buildsProductIndex(relevanceSignal)
  ) {
    return;
  }
  throw new Error(
    `CORTEX_MEMORY_RERANK is enabled but relevanceSignal="${relevanceSignal}" builds no ranked pool ` +
      'for the stage to reorder, so the reranker would never fire and the artifact would name a ' +
      'treatment that did not run. Set CORTEX_MEMORY_RELEVANCE=retrieval, retrieval-hybrid, ' +
      'retrieval-anchored or self-index, or leave the reranker off.',
  );
}

/**
 * Refuse a query expansion that no ranking can receive.
 *
 * `queryExpansion=llm` produces phrases **before** the index is built, and they reach the ranking by
 * one of two routes: `RelevanceCase.queries`, which every `retrieval*` signal reads, or the product's
 * `SearchIndexOptions.queryPlan`, which only the product-built index exists to receive. With
 * `relevanceSignal=none` neither route is open -- the budget buys arrival order and no query is ever
 * compared against a turn -- so the phrases would be written, counted, and ignored.
 *
 * That is §10.10's shape one level down: an artifact whose configuration names a treatment and whose
 * numbers belong to the control. The refusal is here rather than in `bench/run-ablation.ts` for the
 * reason {@link assertRerankReachesRanking} is: `bench/**` is outside the coverage boundary, and a
 * guard written in the file no test can import has already cost this repository once (§14).
 *
 * It is a guard rather than a restriction on what a run may do. Both receiving routes stay legal, and
 * the artifact says which one carried the phrases -- `selfIndex` builds the index inside the product,
 * so it takes the plan; the instrument's own indexes take the cases.
 */
export function assertExpansionReachesRanking(
  relevanceSignal: string,
  queryExpansion: string | undefined,
): void {
  if (queryExpansion !== 'llm') return;
  if (relevanceSignal !== 'none') return;
  throw new Error(
    `CORTEX_MEMORY_QUERY_EXPANSION=llm but relevanceSignal="none" compares no query against a turn: ` +
      'the budget buys the turns that arrived, so the phrases would be written, counted in the ' +
      'artifact, and never used. Set CORTEX_MEMORY_RELEVANCE=retrieval, retrieval-hybrid, ' +
      'retrieval-anchored, retrieval-session or self-index, or leave the expansion off.',
  );
}

/**
 * Refuse a second look that no ranking can serve.
 *
 * The stage is `answerSessions`': it reads the first pass the product ranked, and every path that produces
 * no ranking -- `relevanceSignal: none` with no `index` -- makes `#secondLook` answer `undefined` before it
 * consults the model. A dispatch of `readerSearch=1` on such an arm would then announce a treatment whose
 * `readerSearchCounts.attempted` is zero, and the artifact would publish the control's reading under the
 * treatment's name.
 *
 * That is §10.10's shape: an inert configuration that reports a number. The refusal is here rather than in
 * `bench/run-ablation.ts` for the reason {@link assertExpansionReachesRanking} is: `bench/**` is outside the
 * coverage boundary, and a guard written in the file no test can import has already cost this repository
 * once (§14).
 */
export function assertReaderSearchReachesRanking(
  relevanceSignal: string,
  readerSearch: boolean | undefined,
): void {
  if (readerSearch !== true) return;
  if (relevanceSignal !== 'none') return;
  throw new Error(
    `CORTEX_MEMORY_READER_SEARCH=1 but relevanceSignal="none" ranks no turn: the second look reads the ` +
      'first pass, so it would be skipped on every question and the artifact would report a treatment that ' +
      'reached nothing. Set CORTEX_MEMORY_RELEVANCE=retrieval, retrieval-hybrid, retrieval-anchored, ' +
      'retrieval-session or self-index, or leave the second look off.',
  );
}

export function toMemoryArmConfig(
  options: CortexMemoryArmOptions,
  /**
   * The embedding backend the run will be graded against, when the caller knows it.
   *
   * A parameter rather than a read of the environment from here, because this module
   * never constructs a backend: `bench/run-ablation.ts` builds one from the environment
   * and is the only layer that can say what it built. Passing it keeps the fact where it
   * is known, and the field is optional so every existing caller keeps compiling and its
   * artifact keeps reading as "predates the field".
   */
  embedding?: MemoryArmConfig['embedding'],
  /**
   * How far §13.97's expansion reached, when the run administered it.
   *
   * Measured by the caller rather than derived from the option, for the reason `embedding`
   * is: the counts exist only in the process that made the model calls, and an option
   * projection cannot invent them. Absent means the control ran, which is a different fact
   * from a treatment that reached zero questions.
   */
  expansion?: MemoryArmConfig['queryExpansionCounts'],
  /**
   * Which reader will answer, when the caller knows it.
   *
   * A parameter for the reason `embedding` is one: this module never constructs a reader, so
   * only `bench/run-ablation.ts` can say which model it built. `PREREGISTRATION` §13.110 is
   * the run that made it necessary -- two artifacts 7.20 points apart with identical blocks.
   */
  reader?: MemoryArmConfig['reader'],
  /**
   * The reranking stage the index was built with, and what it reported.
   *
   * A parameter for the reason `reader` and `embedding` are: this module never constructs a scorer,
   * so only `bench/run-ablation.ts` can say which model answered or what the counters reached. It is
   * a single record rather than two parameters because the identity without the census is the
   * ambiguity §13.115 exists to remove -- an artifact naming a model it may never have consulted.
   */
  rerank?: MemoryArmConfig['rerank'],
  /**
   * Which judge graded this run, when the caller knows it.
   *
   * A parameter for the reason `reader` is one: this module never constructs a judge, so only
   * `bench/run-ablation.ts` can say which model scored the answers. §13.312 is the section that made
   * the fact necessary -- two artifacts graded by two judges, compared as if one instrument had
   * produced both, with a 34.5-point difference between the verdicts on the question type whose gold
   * is a criterion rather than an answer.
   */
  judge?: MemoryArmConfig['judge'],
): MemoryArmConfig {
  return {
    threshold: options.threshold,
    retrievalThreshold: options.retrievalThreshold,
    sessionBudget: Number.isFinite(options.sessionBudget) ? options.sessionBudget : null,
    sourceTrust: options.sourceTrust,
    confidenceSignal: options.confidenceSignal,
    promptContract: options.promptContract,
    // `?? []` rather than `?? []`-by-accident: the contract is validated against
    // `PROMPT_CONTRACTS` on the way in, so an unknown name cannot arrive here from a
    // dispatch. The fallback exists for a caller that constructs options directly, and
    // it reports "reached nothing" rather than "reached everything", because the two
    // mistakes are not equal -- claiming a treatment that was not administered is the
    // defect this field was added to close, and claiming one that was is merely a
    // missing list.
    renderingRoutes: RENDERING_ROUTES[options.promptContract] ?? [],
    // §13.279. Spread conditionally in both halves: an absent assembly is the shipped order and
    // the control's own state, so an always-present `assemblyRoutes: []` would be a claim the
    // pre-§13.279 artifacts cannot make either.
    ...(ASSEMBLY_BY_CONTRACT[options.promptContract] === undefined
      ? {}
      : { promptAssembly: ASSEMBLY_BY_CONTRACT[options.promptContract] as string }),
    assemblyRoutes: ASSEMBLY_ROUTES[options.promptContract] ?? [],
    ask: options.ask,
    reviewPass: options.reviewPass ?? 'none',
    // Recorded unconditionally rather than only when true: "the control ran" and "the field predates the run" are
    // the same bytes otherwise, and this field exists because a claim of treatment nobody can check is the defect
    // the whole `featureConfig` block was added to close.
    reviewBareDecline: options.reviewBareDecline === true,
    // §13.334. Always present, for the reason every field above is: `off` is the state of every archived run and also
    // what a blank switch selects, so an artifact that spelled nothing would leave "ran the control" and "predates the
    // field" as the same bytes -- and the arm that carries the repair would have no contrast.
    replyRepair: options.replyRepair ?? 'off',
    // The evidence source. Always present, like every field whose absence would otherwise be
    // ambiguous: `corpus` is the state of every archived run, and it is also what a dispatch
    // that leaves the switch blank selects -- so an artifact that spelled nothing would leave
    // "graded the shipped corpus" and "predates the field" as the same bytes, and the one
    // reading that matters (`'gold-sessions'`) would have no contrast on the page.
    evidenceSource: options.oracleEvidence ? ('gold-sessions' as const) : ('corpus' as const),
    // §13.97. Always present for the reason `reviewPass` is: `none` is a state a run can be
    // dispatched to, so an artifact that spelled nothing would leave "ran the control" and
    // "predates the field" as the same bytes.
    queryExpansion: options.queryExpansion ?? 'none',
    // The second look. Always present for the reason `conflicts` is: `false` is a state a run is dispatched
    // to, so an artifact that spelled nothing would leave "ran the control" and "predates the field" as the
    // same bytes -- and this is the switch the queued first row is measured under.
    readerSearch: options.readerSearch === true,
    // Absent until the explicit flag names a depth, so every archived option object keeps its bytes.
    ...(options.multiStep === undefined ? {} : { multiStep: options.multiStep }),
    // §13.352. Always present for the reason `queryExpansion` is: `false` is a state a run can be
    // dispatched to, so an artifact that spelled nothing would leave "ran the control" and "predates
    // the field" as the same bytes.
    conflicts: options.conflicts === true,
    // §E6. Always present for the reason `conflicts` is: `false` is a state a run can be dispatched to, so an
    // artifact that spelled nothing would leave "ran the control" and "predates the field" as the same bytes.
    semanticCarry: options.semanticCarry === true,
    // §7.2. Always present for the reason `semanticCarry` is, and with the same default: a caller that
    // builds this object by hand leaves the field `undefined`, and a projection written as
    // `options.factTimeline` would then put no value on the record while a reader took the absence for `off`.
    factTimeline: options.factTimeline === true,
    // §7.2's edge interval. Always present for the reason `factTimeline` is, and with the same
    // default: a caller that builds this object by hand leaves the field `undefined`, and a
    // projection written as `options.edgeTimeline` would put no value on the record while a reader
    // took the absence for `off`.
    edgeTimeline: options.edgeTimeline === true,
    // §18. Always present for the reason `semanticCarry` is, and defaulted rather than required because
    // a caller that builds this object by hand -- several tests do -- leaves the field `undefined`, and
    // a projection written as `options.supersededRendering` would then put no value on the record while
    // a reader took the absence for `off`, which is exactly the "predates the field" ambiguity every
    // always-present member of this block exists to remove.
    supersededRendering: options.supersededRendering ?? DEFAULT_SUPERSEDED_RENDERING,
    // §19. Always present for the reason `supersededRendering` is, and defaulted for the same reason:
    // a caller that builds this object by hand leaves the field `undefined`, and a projection written
    // as `options.indexEmbedding` would then put no value on the record while a reader took the
    // absence for the registered arm.
    indexEmbedding: options.indexEmbedding ?? DEFAULT_INDEX_EMBEDDING,
    // §13.379. Always present for the reason `indexEmbedding` is, and defaulted for the same reason: a caller
    // that builds this object by hand leaves the field `undefined`, and the registered weighting is what that
    // absence has always meant.
    lexicalWeighting: options.lexicalWeighting ?? DEFAULT_LEXICAL_WEIGHTING,
    // Always present for the reason `lexicalWeighting` is: `english` is a state a run can be dispatched to, so an
    // artifact that spelled nothing must not read like one that predates the field.
    lexicalAnalysis: options.lexicalAnalysis ?? DEFAULT_LEXICAL_ANALYSIS,
    // §13.386. Always present for the reason `lexicalWeighting` is: `off` is a state a run can be dispatched
    // to, so an artifact that spelled nothing must not read like one that predates the field.
    sessionClock: options.sessionClock ?? DEFAULT_SESSION_CLOCK,
    // Always present for the reason `sessionClock` is: `off` is a state a run can be dispatched to, so an
    // artifact that spelled nothing must not read like one that predates the field.
    l2Summaries: options.l2Summaries ?? DEFAULT_L2_SUMMARIES,
    // §13.101. Always present for the reason `queryExpansion` is: `none` is a state a run can be
    // dispatched to, so an artifact that spelled nothing would leave "ran the control" and
    // "predates the field" as the same bytes.
    selfConsistency: options.selfConsistency ?? 'none',
    // §13.97's reach. Spread conditionally because the absent state is "the control ran", and
    // a zeroed object would answer a question the run never asked.
    ...(expansion === undefined ? {} : { queryExpansionCounts: expansion }),
    askRoutes: ASK_ROUTES[options.ask] ?? [],
    // Projected rather than inferred from the signal name, for the reason the two
    // thresholds are projected verbatim: the width is a separate claim about the same
    // run, and a reader recomputing it from the name would have to know this module's
    // constants to do it.
    relevanceSignal: options.relevanceSignal,
    // `goldAccount` is NOT written here. It states what this artifact's gold account can support, and on
    // a `self-index` arm that is a fact about the questions that ran rather than about the configuration
    // they ran under -- so it is attached after the pass, from the records, in the same merge that carries
    // the other post-run censuses. `GoldAccount` documents the four values and the reading behind them.
    relevanceTopK: options.relevanceTopK,
    // Projected rather than inferred, for the reason the width is: the unit is a separate
    // claim about the same budget, and a reader recomputing it from the signal's name
    // would have to know this module's constants to do it. §13.27's artifact is read by
    // comparing this field against §13.26's, so it has to be on the record.
    relevanceUnits: options.relevanceUnits,
    // §13.257. Conditional on the signal rather than unconditional, because the numbers describe a
    // mechanism that only this signal runs: projecting them for `retrieval` would put a decay on the
    // record of a run that restored nothing. Resolved through the module's own resolver, so the
    // artifact states the values the pool was built with rather than a second reading of the
    // defaults -- the drift this field exists to make impossible.
    ...(options.relevanceSignal === 'retrieval-anchored'
      ? { anchors: resolveAnchorParameters({}) }
      : {}),
    // §13.68. Spread conditionally for the reason the optional fields above are: an absent
    // cap is a run that carried none, and a present-but-undefined key would read as
    // configured to every `!== undefined` check downstream and as pre-dating-the-field to a
    // reader of the JSON.
    ...(options.maxTurnChars === undefined ? {} : { maxTurnChars: options.maxTurnChars }),
    // §13.81. Absent means the product default, which is what every archived run used, so the
    // absence is a fact about the run rather than a missing field -- but which default is a
    // question the bytes do not answer, and `effectivePromptChars` below answers it.
    ...(options.maxPromptChars === undefined ? {} : { maxPromptChars: options.maxPromptChars }),
    // §13.239. Absent means one room for every route, which is what every archived run used, so the
    // absence is a fact about the run rather than a missing field -- and a reader who wanted to know
    // whether a delta came from a redistribution could otherwise not tell it from a lost field.
    ...(options.maxPromptCharsByRoute === undefined
      ? {}
      : { maxPromptCharsByRoute: options.maxPromptCharsByRoute }),
    // §14.126. Conditional for the reason every optional field here is: absent means the route's room
    // was the only bound, which is what every archived artifact was produced under, so the absence is a
    // fact about the run rather than a missing field. Spread as one object rather than flattened into
    // three top-level keys, because the three numbers are one plan -- a record that carried `coverage`
    // without `margin` would be a cut whose estimate nobody could reconstruct.
    ...(options.widthPlan === undefined ? {} : { widthPlan: options.widthPlan }),
    // §13.299. Always present, and the only field here that is computed rather than projected.
    //
    // The two fields above describe how the room was *requested*; neither describes the room the
    // prompt was *assembled under*, because the resolution has a third term the artifact cannot
    // see -- the product default -- and that term moved from 24,000 to 48,000 in §13.82. So an
    // artifact whose only room field is `maxPromptCharsByRoute` describes a run at 48,000 and a
    // run at 24,000 with the same bytes, and `42355323615` is exactly that shape: five routes took
    // the default and one took 48,460, while the artifact recorded `{multi-session: 48460}` and
    // nothing else. `tools/cost-ledger.py` read that as *uncapped*, in the row whose whole purpose
    // is to say whether the window was filled.
    //
    // Resolved here through the same three-term expression the product's `#promptCharsFor` uses,
    // rather than by reading `DEFAULT_MAX_PROMPT_CHARS` after the fact, so the artifact states the
    // room each of the six routes assembled under and a reader does not have to reconstruct it.
    effectivePromptChars: Object.fromEntries(
      ALL_TURN_CAP_ROUTES.map((route) => [
        route,
        options.maxPromptCharsByRoute?.[route] ?? options.maxPromptChars ?? PROMPT_ROOM_DEFAULT,
      ]),
    ),
    // §13.73. Always present, unlike the width: the reach is a statement about the run's intent
    // that survives the cap being absent, and a reader comparing two artifacts needs to see that
    // the second one reached two routes where the first reached six.
    ...(options.maxTurnCharsRoutes === undefined
      ? {}
      : { maxTurnCharsRoutes: options.maxTurnCharsRoutes }),
    // §13.187.6D. Always present, unlike the width: `none` is a state the run was dispatched to
    // (this experiment's control), and the artifact that answered it has to be distinguishable
    // from one that predates the field. Projected from the option rather than parsed again, so
    // the config line and the prompt cannot disagree about which marker was rendered.
    turnCutMarker: options.turnCutMarker ?? DEFAULT_TURN_CUT_MARKER,
    // §14.143. Absent rather than defaulted to `head`, unlike the marker: the marker's default is a state the
    // *prompt* can be in and a control arm has to be able to name it, whereas the window's default is what
    // every artifact written before the field already did. Writing `head` on every new run would make "ran the
    // head window" and "predates the window" the same bytes -- which is the distinction the archive exists for.
    ...(options.turnWindow === undefined ? {} : { turnWindow: options.turnWindow }),
    // §14.133.2. Always present, unlike the window and for the marker's reason: `raw` is a state a run is
    // dispatched to, so the artifact has to be able to say it. Projected from the option rather than parsed
    // again, so the configuration line and the prompt cannot disagree about which forms were rendered.
    resolution: options.resolution ?? DEFAULT_RESOLUTION,
    // PREREGISTRATION-EXTRACTION.md §2. Always present for the reason `resolution` is, and defaulted rather
    // than spread so that a hand-built option object -- a test, a future entry point -- records the state it
    // was actually in instead of an absent field a reader would have to interpret.
    extraction: options.extraction ?? DEFAULT_EXTRACTION,
    // §13.83. Absent means every role, which is what every archived run read; the routes are
    // always present for the reason the cap's are.
    ...(options.evidenceRoles === undefined ? {} : { evidenceRoles: options.evidenceRoles }),
    ...(options.evidenceRolesRoutes === undefined
      ? {}
      : { evidenceRolesRoutes: options.evidenceRolesRoutes }),
    // Spread conditionally rather than assigned, for the reason the two options above
    // are spread conditionally in the constructor: an always-present key holding
    // `undefined` is indistinguishable from a missing one under this workspace's
    // `exactOptionalPropertyTypes`, and the distinction -- a run that named no backend
    // versus an artifact that predates the field -- is the one the type exists to keep.
    ...(embedding === undefined ? {} : { embedding }),
    // Same rule and the same reason as `embedding`: a run that named no reader and an artifact
    // that predates the field are different facts, and only the conditional spread keeps them so.
    ...(reader === undefined ? {} : { reader }),
    // Same rule again. The arm's producer always passes one (`provider: 'none'` for the control), so
    // an artifact without this key is one written before §13.115 rather than a run that declined the
    // stage -- which is why the field is not defaulted here.
    ...(rerank === undefined ? {} : { rerank }),
    // Same rule once more (§13.312). The arm always passes one, so an artifact without this key is
    // one written before the judge's identity was recorded -- and that absence is itself the fact
    // that made the `M1` pair unreadable rather than a missing nicety.
    ...(judge === undefined ? {} : { judge }),
  };
}

/**
 * Resolve the embedding-cache path the arm should use, treating blank as absent.
 *
 * `undefined` and `''` are collapsed into one answer deliberately. GitHub passes
 * an unfilled `workflow_dispatch` input as the empty string rather than as an
 * absent variable, and for a PATH the difference is not cosmetic: `''` resolves
 * to the working directory, so a write to `''` is a failed stat on a directory
 * and a write to `''` under a different cwd is a stray file nobody looks for. The
 * read side has the mirror problem — `existsSync('')` is false, so a blank value
 * silently disables the restore, which is the defect this module was written to
 * close. Collapsing both spellings of "not configured" into `undefined` makes the
 * behaviour independent of which one the caller happened to hand over.
 *
 * `firstNonEmpty` in `embedding-factory.ts` draws the same line for credentials
 * and `readToggle` draws it for switches; this is the same rule applied to a path.
 */
export function cortexMemoryArmEmbeddingCachePath(env: CortexMemoryArmEnv): string | undefined {
  const raw = env['EMBEDDING_CACHE_PATH'];
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  return raw;
}

/**
 * Restore a persisted embedding cache into the process-wide cache the retrieval
 * functions read, and report how many vectors were absorbed.
 *
 * Returns a COUNT rather than nothing, and returns `0` rather than throwing, for
 * a reason specific to what this arm is: it exists to produce a report, and a
 * cache it cannot read is not a reason to fail — re-embedding is the recovery
 * path, not a failure mode. `deserializeEmbeddingCache` throws on a corrupt or
 * incompatible buffer on purpose (a stale cache must never be silently trusted),
 * so the decision to swallow that here has to live somewhere, and `cortex-eval`
 * rather than the excluded CLI is where a decision can be tested.
 *
 * The count is what makes the restore observable. A silent restore that in fact
 * did nothing is indistinguishable from a working one in every downstream number:
 * both produce a valid report, and the difference between them is a few cents of
 * embedding quota and a `429`. Recording the number lets the entry point say
 * `Restored N embedding vectors` — the same line `bench/run.ts` logs — so a run
 * whose cache did not load says `0` in its own log.
 *
 * `mergeEmbeddingCache` is what does the work, and its direction is load-bearing:
 * entries already present win, so a stale file can never override a vector this
 * process computed. Without that, an arm that restored at the wrong moment would
 * grade its two sides against inconsistent evidence.
 */
export function restoreArmEmbeddingCache(
  path: string | undefined,
  provenance: EmbeddingProvenance,
): number {
  // The blank check is repeated here rather than left to the caller. These two
  // functions accept a `string | undefined`, not a parsed environment, so a
  // caller may hand over the raw variable. Every other "not configured" spelling
  // was already collapsed by `cortexMemoryArmEmbeddingCachePath`, and `''` is not
  // a path on any filesystem -- `readFileSync('')` throws ENOENT, which would
  // make this return the right number for the wrong reason.
  if (path === undefined || path.trim() === '') {
    return 0;
  }
  try {
    const persisted = deserializeEmbeddingCache(readFileSync(path), provenance);
    mergeEmbeddingCache(persisted);
    return persisted.size;
  } catch {
    // Deliberately both catch and read: `readFileSync` throws ENOENT for an
    // absent file and `deserializeEmbeddingCache` throws for a foreign one, and
    // both mean the same thing to this arm -- "start from an empty cache".
    return 0;
  }
}

/**
 * Persist the shared embedding cache so a later run can skip the provider.
 *
 * Named for the cache rather than for the arm because both entry points publish
 * this file. `cortex-memory/bench/run-ablation.ts` and `cortex-eval/bench/run.ts`
 * are separate processes that share `EMBEDDING_CACHE_PATH` and, through the
 * workflow's Actions cache, one entry -- so a rule about what may be published is
 * a rule about the file, not about either caller. It sits next to
 * `restoreArmEmbeddingCache` because they are the two halves of that contract.
 *
 * ## A write that would lose vectors is not a write
 *
 * This used to write even when the cache was EMPTY, and the reasoning was stated
 * as a choice: "an empty file is a true statement ('this run embedded nothing');
 * a stale file is a false one", the concern being that skipping the write would
 * leave a previous run's file in the workspace and the next run would restore
 * vectors for turns this run never saw. The reversal here is forced by what that
 * reasoning could not see: **the file in the workspace is not the only copy**.
 * The workflow publishes it to the Actions cache under a key fresher than any
 * before it, so "a true statement" was in practice "the newest entry in the
 * cache store", and the next run's prefix restore prefers the newest.
 *
 * Two such entries are in the store now, and both are 200-odd bytes:
 *
 * | cache | size | run | why the snapshot was empty |
 * | --- | --- | --- | --- |
 * | `9050669935` | 216 B | `38908223281` | threw in `cortextMemoryArmOptions` before the restore |
 * | `8943694690` | 212 B | `38582212737` | hung before its first embed |
 *
 * 216 bytes is a compressed copy of the thirteen-byte header
 * `serializeEmbeddingCache` emits for an empty map, so the size alone identifies
 * the contents. Each of those runs ALSO overwrote the populated file the workflow
 * had just restored into the same directory, destroying the workspace copy as
 * well as publishing the empty one -- the salvage path calls this function on the
 * way out, which is exactly when the in-memory cache is most likely to be empty.
 *
 * Both were harmless while nothing read a run-keyed key (see
 * `tools/__tests__/test_embedding_cache_key.py` for that half). They stop being
 * harmless the moment the key coupling is repaired, because the repair makes the
 * newest entry the entry every run reads, and an empty newest entry would send
 * the next run back to embedding ~270k texts from an exhausted account.
 *
 * The counter-argument about the dataset is answered by the cache KEY rather than
 * by the file: the key carries `hashFiles` of the dataset, so a file embedded
 * from an older dataset can never be restored under a newer dataset's key, and a
 * prefix restore across datasets only ever returns vectors for turn texts that
 * are literally identical -- the same text, the same vector, by definition.
 *
 * So an empty snapshot is written nowhere, and the file on disk is left as the
 * restore left it. Nothing is lost that a write could have preserved.
 *
 * @param path the file to write, or an unconfigured path for a no-op.
 * @returns the number of vectors written, or `0` when nothing was written --
 *   either because the process held none or because no path was configured. The
 *   count exists for the same reason `restoreArmEmbeddingCache` returns one: a
 *   skipped publish and a publish of the whole cache are indistinguishable in
 *   every downstream number, and `describeEmbeddingCachePersist` is what puts the
 *   difference in the log.
 */
export function persistEmbeddingCache(
  path: string | undefined,
  provenance: EmbeddingProvenance,
): number {
  if (path === undefined || path.trim() === '') {
    return 0;
  }
  const snapshot = snapshotEmbeddingCache();
  if (snapshot.size === 0) {
    return 0;
  }
  // Streamed rather than serialized into one buffer: the arm's cache holds every
  // restored vector (328,152 x 1024 at the time of writing), so a second full
  // copy of the payload at the end of a completed run exceeds the runner's
  // memory ceiling. `writeEmbeddingCache` produces the same bytes as
  // `serializeEmbeddingCache` in a bounded buffer.
  writeEmbeddingCache(path, snapshot, provenance);
  return snapshot.size;
}

/**
 * One line describing what {@link persistEmbeddingCache} did, for an entry point
 * to print.
 *
 * Built here rather than assembled at the call site for the reason
 * `bench-failure.ts` gives about `describeFailure`: `bench/**` is excluded from
 * the coverage boundary, so a sentence assembled there is a sentence no test can
 * execute, and an untestable sentence is how a run that published an empty cache
 * managed to say nothing about it for seven weeks.
 */
export function describeEmbeddingCachePersist(written: number, path: string | undefined): string {
  if (written > 0) {
    return `Embedding cache: persisted ${written} vectors to ${path}`;
  }
  if (path === undefined || path.trim() === '') {
    return 'Embedding cache: not configured, nothing persisted';
  }
  return `Embedding cache: nothing to persist, ${path} left as restored`;
}

/** Options for {@link runCortexMemoryArm}. */
export type CortexMemoryArmRunOptions = {
  /** Independent runs handed to the ablation. Defaults to the ablation's own default. */
  runs?: number;
  /** Significance threshold. Defaults to the ablation's own default. */
  alpha?: number;
  /** Answer scorer. Required in practice: the arm is meaningless without one. */
  scorer?: AnswerScorer;
  /**
   * Workers in flight, and the per-worker instances that answer their questions.
   *
   * Forwarded verbatim to the ablation, which is where the concurrency lives. Absent means
   * one worker -- the serial pass every archived artifact was produced by -- so this option
   * changes nothing about a run that does not name it.
   */
  pool?: AblationPool | undefined;
  /**
   * What the entry point read about the reader's transport (§13.227), recorded in the artifact.
   *
   * Forwarded rather than read here for the reason `pool` is: this module has no environment, and
   * the entry point that DID read the variables is the only thing that can say what the client ran
   * at. Absent means the caller resolved no pace, which is every reference-pipeline invocation.
   */
  readerPacing?: ReaderPacing | undefined;
  /** Fixed timestamp, so a report is reproducible. */
  generatedAt?: string;
  /**
   * The content identity of the dataset file this run graded, as `sha256:<hex>`.
   *
   * Set by the entry point that reads the file, because this function is handed the
   * dataset already parsed -- the bytes are gone by the time it is called. Forwarded
   * into the report rather than logged: the artifact is the only thing that outlives
   * the job, and `AblationReport.datasetFingerprint` states the reasoning.
   */
  datasetFingerprint?: string;
  /**
   * The commit this job checked out, when it is running in one. See `AblationReport.revision`.
   *
   * Forwarded rather than read here for the reason `readerPacing` is: this module has no
   * environment, and the entry point that read `GITHUB_SHA` is the only thing that can say what the
   * job was. A pair of arms at one tree is `§13.377.9`'s precondition, and it is only a precondition
   * if both artifacts can be checked against it.
   */
  revision?: RunRevision;
  /**
   * The shape of the population this run graded, when it multiplied it.
   *
   * Set by the entry point for the reason the fingerprint above is: this function is handed a
   * dataset and cannot tell 500 corpora from 250 corpora asked twice without reading the ids.
   * `AblationReport.population` states why the artifact has to carry the distinction.
   */
  population?: PopulationRecord;
  /**
   * §13.85's policy, so the gold denominator follows the filter the product applied.
   *
   * ## Why the run needs it when the product already has it
   *
   * Two different objects: the product's options decide what reaches the prompt, these decide what
   * the **record** compares the delivery against. The record is built after the run from the
   * capture, in this package, and a measurement that did not know the policy would divide by a
   * denominator the run could never fill -- §13.84's MR read 48.35% that way on a window that had
   * just grown by twenty turns.
   *
   * Absent means every role, which is the state every artifact before §13.84 was produced in.
   */
  evidenceRoles?: readonly string[] | undefined;
  /** Which routes the filter reached, so the denominator follows the same reach. */
  evidenceRolesRoutes?: readonly string[] | undefined;
  /**
   * The switches this run was configured with.
   *
   * Recorded in the report rather than only logged, for §20's reason: two
   * downloaded artifacts differed by 2 questions and neither said which side of the
   * switch it was on, so the delta's sign was uninterpretable and the run was
   * discarded.
   */
  featureConfig?: FeatureConfig;
  /**
   * The arm's own gate configuration.
   *
   * Required, and required rather than optional on purpose: this arm's entire
   * result is conditioned on it, and a caller that forgets it produces an artifact
   * whose numbers cannot be compared against another arm's. Making it required
   * means the omission is a type error at the call site rather than a silently
   * thinner report. The `rerankArmOptions` precedent (`bench-arm-options.ts`) is
   * the same judgement: its B7 field is required so "adding a new caller cannot
   * silently omit it and run the control configuration while believing it enabled
   * the feature."
   */
  /**
   * The turns the ranking offered under a question, or `undefined` when it offered none.
   *
   * ## Why this one field is a handle rather than a value
   *
   * Every other field here is a setting read from the environment, and the reason is
   * stated beside `relevanceSignal`: a callback parsed from a string does not exist, and
   * moving the signal into the CLI would put it in the one file coverage cannot reach.
   * This is the opposite kind of thing -- **a measurement handle**, not a configuration.
   * The index that holds the candidates is built in `bench/run-ablation.ts` and consumed
   * by `CortexMemory`, so the arm is the only place where the candidates and the gold
   * turns are both in scope, and passing the set is the smallest way to get them to meet.
   *
   * The set is the ranking's own answer, not a second derivation: `candidatesFor` returns
   * the keys the lookup is built from, so "in the pool" and "scored above the floor" are
   * one fact with two readers.
   *
   * ## Why it is not on `CortexMemoryOptions`
   *
   * The memory package must not learn the gold. A pool-carrying option there would put
   * the dataset's annotation one field away from the selection, and `relevance-index.ts`
   * spends a paragraph on keeping it out of the signal at all. Eval owns both the index
   * and the gold, so eval is where they may meet.
   *
   * Absent means **no ranking was consulted** -- `relevanceSignal: none` -- and the record
   * then omits `goldOverlap.pool` rather than reporting a zero, which would read as a
   * ranking that surfaced nothing.
   */
  relevancePoolFor?: (question: string) => readonly string[] | undefined;
  memoryArmConfig: MemoryArmConfig;
  /**
   * A reader for the extraction pipeline's census, when the run carried one.
   *
   * ## Why a reader rather than an accessor on the system
   *
   * Every other census is read off the feature (`recoveryCensus()`, `readerSearchCensus()`, ...) and summed
   * over the worker instances, because each worker owns its own counters. The extraction pipeline does not:
   * it is **one object** built by the caller and handed to every instance, on purpose -- the memo is the cost
   * argument (`PREREGISTRATION-EXTRACTION.md` §3: one call per distinct sentence, served three of four
   * repetitions from cache), so a per-worker pipeline would pay four times for the same corpus. Summing an
   * accessor over instances that share one pipeline would then multiply the run's bill by the worker count,
   * which is `41773546221`'s `census-unit` defect in the opposite direction.
   *
   * So the caller that owns the pipeline hands the arm a reader for it, exactly as `toMemoryArmConfig`'s
   * `embedding` and `reader` parameters are handed in by the only layer that can see what it built.
   */
  extractionCensus?: (() => ExtractionCensusReading | undefined) | undefined;
  /**
   * Optional per-question progress sink, forwarded to the report runner.
   *
   * The arm is the longest-running thing this repository dispatches -- run
   * `37281155088` spent ~52 minutes before an HTTP 402 ended it -- so the runner
   * needs a way to say how far it got. Forwarded rather than consumed here for the
   * same reason the arm delegates everything else: the question index only exists
   * inside the benchmark loop, and a decision written in this file about it would
   * have no test that could reach it.
   */
  onProgress?: BenchmarkProgressCallback;
  /**
   * Wall-clock ceiling for **each pass**, in milliseconds. Absent means no ceiling.
   *
   * A run option rather than a member of `memoryArmConfig`, and the distinction is the
   * artifact's: the config is what the numbers are conditioned on and it is serialized,
   * while a ceiling changes only whether the run finishes. Putting it there would make two
   * artifacts that measured the same thing differ in a field describing neither.
   *
   * §13.30 records why it exists: run `38725510400` hung for over five hours inside the
   * reference pipeline's first question and never ended, and the workflow's own
   * `timeout-minutes: 240` did not fire -- so the durable record was **empty** rather than
   * thin, which is worse than the run before it, whose `TimeoutError` at least reached
   * `catch`.
   */
  budgetMs?: number | undefined;
  /**
   * How much of each record's evidence to carry in the artifact.
   *
   * ## Why a bound exists at all
   *
   * Run `38003036421` completed all four runs of all five hundred questions and
   * then died on the last line of the happy path:
   *
   *     RangeError: Invalid string length
   *         at JSON.stringify
   *
   * A complete measurement, destroyed by a serialization limit. The memory arm
   * carries the evidence unbounded -- `admission.ts` declines to truncate, and
   * this run set `sessionBudget: unbounded`, so every turn that clears the write
   * gate reaches the prompt -- and it carries the evidence **twice**, once in
   * `ablation.featureRetrievedContexts` and once as `questions[].turns[].text`.
   *
   * `§13.11.3`'s predictions need to know *whether* evidence reached a reader and
   * *how much*, not the text of every turn. `§13.12` therefore bounds what is
   * carried while leaving what is measured untouched: `evidenceTurns` and
   * `evidenceChars` are always the unreduced truth, and a reduction is stated
   * with a marker rather than rendered as a shorter context.
   *
   * Absent means carry everything, which is the pre-existing behaviour.
   */
  evidenceBound?: EvidenceBoundOptions;
};

/** What the arm returns: the report, its Markdown, and the delta it measured. */
export type CortexMemoryArmResult = {
  report: AblationReport;
  markdown: string;
  /** Feature accuracy minus baseline accuracy, abstention-aware. */
  delta: number;
  /**
   * Why the feature side abstained, when it can say.
   *
   * `undefined` when the feature system does not expose an abstention census, so
   * this is additive: an arm assembled over a system that cannot attribute its
   * abstentions is unaffected, and its artifact simply lacks the field rather than
   * carrying a fabricated one.
   *
   * It exists because a delta alone cannot distinguish the three mechanisms that
   * produce an abstention. `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §10.10 is
   * the cost: an arm at `retrievalThreshold: 0.25` moved abstention `+46.40pp`, the
   * movement was written up as the retrieval gate closing, and the gate had never
   * closed once -- the value at that arming is the constant `0.5`, so the cut was
   * inert and all `479` abstentions were the model's. The run's own artifact could
   * not contradict the reading. With this field it can: a census dominated by `llm`
   * says the model declined, and one dominated by `threshold` says the gate did.
   *
   * The reference CLI's `benchmark-report.json` already carries an equivalent
   * census as `decisionReasons`. This is the same shape under this arm's naming,
   * produced by the system rather than reconstructed by the harness -- so the two
   * bench entry points cannot disagree about the same run.
   */
  abstentionReasons?: AbstentionReasons;
};

/**
 * The abstention census: one count per outcome, and the four cover every question.
 *
 * Imported from `report.ts` rather than redeclared, so the arm that produces it,
 * the report that carries it, and the renderer that tables it cannot drift on the
 * key set. Redeclaring the same four keys here would create a second place to be
 * wrong about them, which is the defect `createMemory`'s `stability` field was
 * fixed for (`domain/memory.ts`: "two literals that had to agree and did, in the
 * wrong unit").
 */
type AbstentionReasons = ReportAbstentionReasons;

/**
 * Runs the paired same-instant A/B and returns an attributable artifact.
 *
 * ## The pairing invariant
 *
 * Both sides go through **one** `runAblationReport` call, which evaluates them once
 * each and reuses those metrics for the report tables. That is what makes the pair
 * simultaneous. Two separate `runBenchmark` calls would be a staggered comparison,
 * and `SOTA-BASELINE.md` §6 measures time-of-day drift at 1.7-2.1pp -- larger than
 * most effects this arm could plausibly find. The arm's suite asserts the call
 * shape, because the violation is a property of the call graph and no value in the
 * result exposes it.
 *
 * ## The two guards, and why they reject rather than warn
 *
 * A mis-assembled arm does not fail; it produces a plausible number. Two
 * misassemblies are checkable from the arguments, so they are checked:
 *
 *  - **Identical sides.** Passing the same system twice yields `Δ = 0.00pp`, which
 *    is the same artifact a genuinely-null result produces. §13 recorded exactly
 *    this: two byte-identical arms and a verdict that described the dispatch rather
 *    than the feature. Identity is cheap to test, so the tuple is rejected.
 *  - **Empty dataset.** `wilsonScoreInterval(0, 0)` and a McNemar over no
 *    discordant pairs both return confident-looking values, so a run that graded
 *    nothing would publish an interval over nothing.
 */
/**
 * What one question's census said about the review mechanisms, **as counts**.
 *
 * §13.262: these were booleans, and a boolean is the right unit only at one repetition. A dispatch runs
 * four, so a question is answered four times and can be corrected four times; `4199…` reported
 * `attempted: 469` at the run level against `118` records flagged, and the ratio was the repetition
 * count, not a defect in either side. A count is the unit both ledgers can be held to, and the identity
 * is then exact: the roster's column sums to the run-level tally.
 */
export type ReviewMechanismTrace = { attempted: number; answered: number };

/**
 * What one question's census said about the membership audit, as counts.
 *
 * `changed` is not a synonym for `answered`: an audit that ran and returned the first pass's own answer has
 * a consultation and no change, and that is the state a run needs to be able to report.
 *
 * `authorization` rides here rather than in a fourth trace because it is measured by the same accessor over the
 * same population: under `reviewPass: 'spec'` the census carries the veto's arithmetic, and a separate wrapper
 * would read the same method twice per question to split one payload. It is optional so a run of `audit` or
 * `tally` omits the fields entirely, which is the difference between "the veto did not fire" and "this pass has
 * no veto".
 */
type AuditMechanismTrace = {
  attempted: number;
  changed: number;
  authorization?: {
    evaluations: number;
    authorizations: number;
    selected: number;
    supportHits: number;
  };
};

/**
 * One question's refusals, by reason, as the difference between two readings of a monotonic census.
 *
 * `null` when either read lacked the payload, which is every pass but `supersede` and every build that
 * predates the field: a delta over absent readings would report a question the pass never consulted as one
 * it refused, and `P3` is a statement about which questions were refused **and why**.
 */
function refusalDelta(
  before: Readonly<Record<string, number>> | null,
  after: Readonly<Record<string, number>> | null,
): Record<string, number> | null {
  if (before === null || after === null) return null;
  const delta: Record<string, number> = {};
  for (const [reason, count] of Object.entries(after)) {
    const previous = before[reason] ?? 0;
    if (count !== previous) delta[reason] = count - previous;
  }
  return delta;
}

/** Two questions' refusal counts, summed by reason. Reasons absent from one side read as zero. */
function mergedRefusals(
  prev: Readonly<Record<string, number>>,
  next: Readonly<Record<string, number>>,
): Record<string, number> {
  const merged: Record<string, number> = { ...prev };
  for (const [reason, count] of Object.entries(next)) {
    merged[reason] = (merged[reason] ?? 0) + count;
  }
  return merged;
}

/**
 * What one question's census said about the supersession pass, as counts.
 *
 * `replaced` is the number of answers the pass actually substituted, which is the only number that can
 * move the score. `attempted` beside it separates "the pass ran on nothing" from "the pass ran and
 * refused every claim", and those two are the whole difference between an inert mechanism and a guard
 * that is doing its job -- the distinction `MEASURE-PLAN-SHAPE.md` had to reconstruct after the fact for
 * the specification pass, because its artifact carried neither.
 */
type SupersessionTrace = {
  attempted: number;
  replaced: number;
  /**
   * Why the pass refused, on this question, by reason (§13.370's `P3`).
   *
   * The run-level census says how many claims were refused for each reason *across the run*; it cannot say
   * which question a refusal belongs to, and `P3` is a statement about eight named questions -- "no gate
   * target may be refused as a restatement". Attribution is therefore not a convenience here: without it the
   * prediction cannot be scored at all, and an unscorable prediction is worse than a weaker one.
   */
  refusals: Readonly<Record<string, number>>;
  /**
   * What the pass substituted on this question, summed over its repetitions.
   *
   * The reason is the same one the refusals above give, one level deeper. The censuses can price **that** a
   * substitution happened and cannot price **what** it was: `answer` holds the shipped string, so a record
   * with a wrong answer reads identically whether the pass wrote it or merely failed to change it. `43001135439`
   * carried `replaced 18` and had to be read against a previous run's control arm to learn how many of the
   * eighteen were conversions -- a second dispatch of the same population, for one column.
   *
   * `first` is the counterfactual the mechanism owes: the string the route would have returned with the pass
   * switched off on that question. A rewrite whose `first` was already right is a **damage** and one whose
   * `first` was wrong is a **conversion**, both decidable from this record alone.
   */
  rewrites: readonly SupersessionRewrite[];
};

/**
 * Wrap a system so each answer records whether the review mechanisms fired **on that question**.
 *
 * ## Why this exists
 *
 * `recoveryCensus()` and `bareRetryCensus()` answer "how many, so far". A per-question read of the same
 * fact is a delta taken around **one** answer, which means the accessor that already exists is enough --
 * no second counter, and nothing that can drift from the total it is part of.
 *
 * The alternative considered and rejected was to keep a flag inside the product and reset it per question
 * (§13.145.6 option 1's first form): a stateful beacon is stale for every question the mechanism did not
 * touch, so a non-MR question would report the previous MR question's value. A delta cannot be stale,
 * because it is computed from two readings of a monotonic counter.
 *
 * ## Why the wrapper is a prototype chain, with every member delegated
 *
 * `Object.create(system)` rather than `{ ...system }`: a class instance keeps its methods on the
 * prototype, so a spread would copy no method at all and `isSessionAware` -- which tests for
 * `answerSessions` -- would see a flat-only system. The wrapper is also returned unchanged when the system
 * exposes no `recoveryCensus`, so "not measured" stays distinguishable from "did not fire".
 *
 * The chain alone was not enough, and `40984213349` is the run that proved it: a method reached through
 * the chain is called with `this` set to the wrapper, and a wrapper derived from an instance cannot read
 * that instance's private fields. `mirrorMembers` above does the delegation, and the defect is written up
 * there.
 *
 * ## What it does not do
 *
 * It does not filter, reorder or modify an answer. The wrapper's only effect is that the returned map
 * gains one entry per question, and it is keyed by the question string the caller passed -- the same
 * string the record builder is handed, which is what makes the join exact rather than approximate.
 */
export function traceReviewMechanisms(
  system: MemorySystem,
  trace: Map<string, ReviewMechanismTrace>,
): MemorySystem {
  return traceCensus(
    system,
    'recoveryCensus',
    trace,
    (delta) => ({ attempted: delta.attempted, answered: delta.answered }),
    (prev, next) => ({
      attempted: prev.attempted + next.attempted,
      answered: prev.answered + next.answered,
    }),
  );
}

/**
 * Wrap a system so each answer records whether the **membership audit** ran on that question, and whether it
 * moved the answer.
 *
 * ## Why this is a second wrapper and not a wider first one
 *
 * The recovery trace answers "did the corrective consultation fire"; the audit trace answers "did the review
 * disagree with the answer it was handed". They are different populations -- the recovery pass only runs on a
 * decline, the audit only runs on a non-decline -- so a single map keyed by question would have to carry two
 * meanings per entry and every reader would have to know which. Two maps, two types, one implementation each.
 *
 * ## Why the shared implementation is the point
 *
 * The two differ only in the accessor they read and the shape they project. Duplicating the delta, the
 * prototype mirroring and the "an accessor that throws is an instrument that is not there" rule would mean two
 * copies of four decisions, and the campaign has already paid for that shape once: §13.145.5 records a wrapper
 * that read `this` off an instance and silently measured nothing for three runs. One helper, two thin callers.
 */
function traceAuditPass(
  system: MemorySystem,
  trace: Map<string, AuditMechanismTrace>,
): MemorySystem {
  return traceCensus(
    system,
    'auditCensus',
    trace,
    (delta) => ({
      attempted: delta.attempted,
      changed: delta.changed,
      // Present only where the accessor reported it, so a pass with no plan leaves the record's fields absent
      // rather than zeroed -- the same rule the record applies to the whole trace one level up.
      ...(delta.authorization === null
        ? {}
        : {
            authorization: {
              evaluations: delta.authorization.evaluated,
              authorizations: delta.authorization.authorized,
              selected: delta.authorization.selected,
              supportHits: delta.authorization.supportHits,
            },
          }),
    }),
    (prev, next) => ({
      attempted: prev.attempted + next.attempted,
      changed: prev.changed + next.changed,
      ...(prev.authorization === undefined || next.authorization === undefined
        ? {}
        : {
            authorization: {
              evaluations: prev.authorization.evaluations + next.authorization.evaluations,
              authorizations: prev.authorization.authorizations + next.authorization.authorizations,
              selected: prev.authorization.selected + next.authorization.selected,
              supportHits: prev.authorization.supportHits + next.authorization.supportHits,
            },
          }),
    }),
  );
}

/**
 * Wrap a system so each answer records whether the **supersession pass** ran on that question, and
 * whether it replaced the answer.
 *
 * The third instance of the same machinery, and the reason to keep it as three thin callers rather than
 * one configurable one is the same reason `traceAuditPass` gives: the three censuses answer three
 * different questions on three disjoint populations, and a single map keyed by question would carry
 * three meanings per entry. What is shared is the part that has already been wrong once -- the delta, the
 * prototype mirroring, and "an accessor that throws is an instrument that is not there".
 */
function traceSupersession(
  system: MemorySystem,
  trace: Map<string, SupersessionTrace>,
): MemorySystem {
  return traceCensus(
    system,
    'supersessionCensus',
    trace,
    (delta) => ({
      attempted: delta.attempted,
      replaced: delta.replaced,
      refusals: delta.refusals ?? {},
      rewrites: delta.rewrites,
    }),
    (prev, next) => ({
      attempted: prev.attempted + next.attempted,
      replaced: prev.replaced + next.replaced,
      refusals: mergedRefusals(prev.refusals, next.refusals),
      // Concatenated in repetition order rather than deduplicated: four repetitions of one question that
      // substituted twice each are eight substitutions, and a set would report four and hide the instability
      // §13.370's `K1` is about -- the same question converting on some repetitions and damaging on others.
      rewrites: [...prev.rewrites, ...next.rewrites],
    }),
  );
}

/**
 * The authorization payload a `spec` census carries, as the product states it.
 *
 * The product's own shape, restated here because this module reads it through an accessor name rather than
 * through a type: `CortexMemory.auditCensus()` is on the `MemorySystem` surface only as an optional member, and
 * importing the class would make the harness depend on one implementation of the interface.
 */
type CensusAuthorization = {
  evaluated: number;
  authorized: number;
  selected: number;
  supportHits: number;
  ledgerRows: number;
  tokens: number;
};

/**
 * One substitution, as the pair of strings it was.
 *
 * Restated here rather than imported for the reason {@link CensusAuthorization} is: this module reads the
 * product through an accessor **name**, and importing the class or its types would make the instrument depend
 * on the implementation it measures. The two declarations have to agree, and the agreement is tested -- a
 * fixture that answers without the field is exactly what a type that had drifted apart would look like.
 */
type SupersessionRewrite = {
  readonly first: string;
  readonly final: string;
};

/** The same payload as a difference, which is what one question's share of it is. */
type CensusAuthorizationDelta = {
  evaluated: number;
  authorized: number;
  selected: number;
  supportHits: number;
};

/**
 * What one question contributed to the authorization counters.
 *
 * `null` when either read lacked the payload, which is the case under every pass but `spec` and -- more
 * importantly -- the case when a build predates the field. A delta over an absent reading would be a veto
 * counted as having evaluated zero substitutions, which reads as "the predicate had no population".
 */
function authorizationDelta(
  before: CensusAuthorization | null,
  after: CensusAuthorization | null,
): CensusAuthorizationDelta | null {
  if (before === null || after === null) return null;
  return {
    evaluated: after.evaluated - before.evaluated,
    authorized: after.authorized - before.authorized,
    selected: after.selected - before.selected,
    supportHits: after.supportHits - before.supportHits,
  };
}

/**
 * The machinery both traces above share: take a census before and after every `answer*` call and record the
 * difference against the question string the caller passed.
 *
 * ## Why the accessor is a name and not a function
 *
 * A function would be read off the instance once, and the whole point of the read is that it is taken through
 * `this` on every question. The name is resolved inside the wrapper for the same reason `mirrorMembers` exists.
 */
function traceCensus<T>(
  system: MemorySystem,
  accessor: 'recoveryCensus' | 'auditCensus' | 'supersessionCensus',
  trace: Map<string, T>,
  project: (delta: {
    attempted: number;
    answered: number;
    changed: number;
    replaced: number;
    authorization: CensusAuthorizationDelta | null;
    refusals: Record<string, number> | null;
    rewrites: readonly SupersessionRewrite[];
  }) => T,
  merge: (prev: T, next: T) => T,
): MemorySystem {
  const source = system as Partial<
    Record<
      typeof accessor,
      () => {
        attempted: number;
        answered?: number;
        changed?: number;
        replaced?: number;
        authorization?: CensusAuthorization;
        refusals?: Readonly<Record<string, number>>;
        rewrites?: readonly SupersessionRewrite[];
      } | null
    >
  >;
  const census = source[accessor];
  if (typeof census !== 'function') return system;
  const traced = mirrorMembers(system);
  // A census that throws is an instrument that is not there, which is the rule the report-level readers
  // already follow (`recoveryOf` turns a throwing accessor into an absent count rather than a failed run).
  // Checked once and then abandoned rather than retried per question: an accessor that throws on the first
  // read throws on the five-hundredth, and a per-question `try` would pay for the same failure every time.
  //
  // §13.268: a census that answers `null` is the same verdict reached on purpose rather than by fault. The
  // product states its own absence that way (`CortexMemory.auditCensus` under `reviewPass: bare`), and the
  // distinction between "no mechanism" and "a mechanism that measured zero" is the whole reason the member
  // exists. It is read as an explicit absence rather than left to the `try`: a `null` that reached
  // `reading.attempted` would throw a `TypeError` and take the same path by accident, which is a behaviour
  // no reader of this function could see.
  let usable = true;
  const readCensus = (): {
    attempted: number;
    answered: number;
    changed: number;
    replaced: number;
    authorization: CensusAuthorization | null;
    refusals: Record<string, number> | null;
    rewrites: readonly SupersessionRewrite[];
  } | null => {
    if (!usable) return null;
    try {
      const reading = census.call(system);
      if (reading === null) {
        usable = false;
        return null;
      }
      // One shape for two accessors: the recovery census carries `answered` and the audit census carries
      // `changed`, and a projection that had to branch on which one it was holding would be a second place
      // the two can disagree. The absent member reads as zero, which is exactly what a delta over it means.
      return {
        attempted: reading.attempted,
        answered: reading.answered ?? 0,
        changed: reading.changed ?? 0,
        replaced: reading.replaced ?? 0,
        // `null` rather than a zeroed record: under `audit` and `tally` the payload has no such field, and a
        // delta over zeros would report a veto that fired nowhere on a build that cannot fire it at all.
        authorization: reading.authorization ?? null,
        // Absent under the passes that have no refusal census, and `null` there for the same reason
        // `authorization` is: a delta over zeroed reasons would report a refusal that could not have happened.
        refusals: (reading.refusals as Record<string, number> | undefined) ?? null,
        // Absent under every pass but `supersede`, and an empty list here rather than `null` because the
        // arithmetic below is a slice: `null` would force every reader of this shape to branch on a field only
        // one accessor fills, and the branch would be on "which pass is this" rather than on the data.
        rewrites: reading.rewrites ?? [],
      };
    } catch {
      usable = false;
      return null;
    }
  };
  const names = new Set<string>([
    ...Object.getOwnPropertyNames(system),
    ...Object.getOwnPropertyNames(Object.getPrototypeOf(system) as object),
  ]);
  for (const name of names) {
    // Every member the harness can dispatch through starts with `answer`; the routing members are
    // `answer`, `answerSessions`, `answerTemporal`, `answerAbstention`, `answerAssistant`,
    // `answerPreference` and `answerKnowledgeUpdate`, and a member added later is covered by the prefix
    // rather than by a list that would have to be edited in step with it.
    if (!name.startsWith('answer')) continue;
    const original = (system as unknown as Record<string, unknown>)[name];
    if (typeof original !== 'function') continue;
    (traced as unknown as Record<string, unknown>)[name] = async (
      question: string,
      ...rest: unknown[]
    ) => {
      const before = readCensus();
      const answer = await (original as (...args: unknown[]) => unknown).call(
        system,
        question,
        ...rest,
      );
      const after = readCensus();
      // No entry when either read failed: the record then omits the fields, and `--treated` reports the
      // question as `unknown` rather than as one the mechanism did not reach.
      if (before !== null && after !== null) {
        // Accumulated, not overwritten: the map is keyed by question and a dispatching run asks each
        // question `runs` times, so the last write would have described one repetition out of four and
        // the roster would disagree with the tally by exactly that factor (§13.262).
        const entry = project({
          attempted: after.attempted - before.attempted,
          answered: after.answered - before.answered,
          changed: after.changed - before.changed,
          replaced: after.replaced - before.replaced,
          authorization: authorizationDelta(before.authorization, after.authorization),
          refusals: refusalDelta(before.refusals, after.refusals),
          // The slice rather than a difference of counts: substitutions are append-only on the product side, so
          // what this question added is the tail of the list past the length the previous read saw. A count
          // would say how many and leave the texts unattributable, which is the gap that made `replaced 18`
          // unreadable. `slice` past the end is empty rather than a throw, so a build whose list shrank (it
          // cannot, but a second implementation could) reports no rewrites rather than a wrong one.
          rewrites: after.rewrites.slice(before.rewrites.length),
        });
        const prev = trace.get(question);
        trace.set(question, prev === undefined ? entry : merge(prev, entry));
      }
      return answer;
    };
  }
  return traced;
}

/**
 * The run's window census, summed over the questions that reported one, or `undefined` when none did.
 *
 * `cut + whole` over the whole run is the delivered turn count, so `marked / cut` is `P1`'s ratio of two
 * counts of the same event. `unreported` counts questions whose system declined to report; it is published
 * rather than folded away because a sum over a subset of the population and a sum over all of it are
 * different readings, and only one of them is a measurement of the mechanism.
 */
function turnWindowSpread(censuses: readonly (DeliveredTurnWindowCensus | null)[] | undefined):
  | {
      turnWindow: {
        cut: number;
        marked: number;
        whole: number;
        questions: number;
        unreported: number;
      };
    }
  | Record<string, never> {
  if (censuses === undefined || censuses.length === 0) return {};
  let cut = 0;
  let marked = 0;
  let whole = 0;
  let questions = 0;
  let unreported = 0;
  for (const census of censuses) {
    if (census === null) {
      unreported += 1;
      continue;
    }
    cut += census.cut;
    marked += census.marked;
    whole += census.whole;
    questions += 1;
  }
  if (questions === 0) return {};
  return { turnWindow: { cut, marked, whole, questions, unreported } };
}

export async function runCortexMemoryArm(
  dataset: BenchmarkDataset,
  baseline: MemorySystem,
  feature: MemorySystem,
  options: CortexMemoryArmRunOptions,
): Promise<CortexMemoryArmResult> {
  if (baseline === feature) {
    throw new Error(
      'the arm was handed the same system object for both sides, so the delta would be ' +
        '0.00pp by construction — the artifact would read "the feature does not help" when ' +
        'no feature was supplied. See docs/09-progress-and-delivery-report.md §13.',
    );
  }
  if (dataset.questions.length === 0) {
    throw new Error(
      'the arm was handed a dataset with no questions, so every interval below would be ' +
        'computed over an empty denominator',
    );
  }

  // §13.140: what the provider said this run cost, taken as a difference across the
  // ablation rather than read as a process total. The two arms, the judge and the
  // retry ladder all issue requests through the same adapter, so this number is the
  // whole bill and not the reader's share of it -- which is the only version of the
  // number that can answer "did this change make the run more expensive".
  //
  // Taken BEFORE the ablation call so the arm's own setup -- a preflight, an embedding
  // warm-up -- is included. It is not included today (the adapter's first request is
  // the first answer), but a snapshot taken after the call would silently exclude it if
  // that ever changed, and the exclusion would be invisible in the artifact.
  const usageBefore = llmUsage();
  // §13.216: the transport counters describe THIS arm's passes and nothing before them.
  //
  // Reset here rather than in the entry point, and the placement is the same argument the
  // spend snapshot above makes one line up: the counters live in a process-level aggregate,
  // so without a reset they would include whatever the process did before the first
  // question -- an embedding preflight, a probe, a warm-up -- and the artifact would present
  // that residue as part of the measured run. A number nobody can attribute is worse than no
  // number, because it looks like a measurement.
  //
  // The cost of resetting inside a library function is that a caller measuring something
  // else across this call would lose its own counts. There is no such caller: this function
  // runs the whole ablation, and the CLI's only other question is what to write.
  resetRetryStats();
  // §13.145.6: which questions the review mechanisms reached, taken as a census delta around each answer.
  // The wrapper is a prototype chain and is a no-op for a system with no census, so this changes nothing
  // about what the run measures -- it only makes the population addressable in the artifact.
  const recoveryTrace = new Map<string, ReviewMechanismTrace>();
  // §13.260: the membership audit's own per-question trace. Separate map, separate type, same machinery --
  // this pass runs on non-declines where the recovery pass cannot, so one map keyed by question would carry
  // two meanings per entry.
  const auditTrace = new Map<string, AuditMechanismTrace>();
  // §13.366: the supersession pass's own per-question trace. Third map, third type, same machinery, and
  // for the reason the audit map gives -- the three passes run on disjoint populations, so one map keyed
  // by question would carry three meanings per entry.
  const supersessionTrace = new Map<string, SupersessionTrace>();
  // §13.189: the same ledger, read per side. Wrapped on BOTH arms so the split closes against
  // `llmUsage` above; the judge and the phrasing stage land in the residual by construction.
  //
  // §13.262: a tally per side rather than a snapshot, because `42054107910` measured the delta
  // method at 3.43x the whole run's calls under four workers. The pair is built once and handed to
  // every worker, so four concurrent answers credit one ledger instead of four overlapping ones.
  const usageLedger: Record<UsageSide, UsageTally> = {
    baseline: createUsageTally(),
    feature: createUsageTally(),
  };
  // §13.259. Under a pool the ablation answers through the pool's factories, so the two wrappers
  // below are never called -- the pool has to be wrapped instead, and both paths are kept because a
  // serial run is the one every archived artifact was produced by.
  const usagePool =
    options.pool === undefined
      ? undefined
      : tracedPool(options.pool, usageLedger, auditTrace, supersessionTrace);
  // The run is wrapped so a failure record can carry the extraction census. `runAblation` writes the partial
  // from what it can see, and it cannot see this: the pipeline is built by the arm's caller and reaches the
  // arm as a reader. `48575420551` is the case -- 48,928 proposer calls, 96 questions reached, and a failure
  // record that priced the bill without naming what bought it, so the one reading that would have explained
  // the spend was the one field the artifact did not have.
  let report: Awaited<ReturnType<typeof runAblationReport>>;
  try {
    report = await runAblationReport(
      dataset,
      traceUsage(baseline, 'baseline', usageLedger),
      traceSupersession(
        traceAuditPass(
          traceReviewMechanisms(traceUsage(feature, 'feature', usageLedger), recoveryTrace),
          auditTrace,
        ),
        supersessionTrace,
      ),
      {
        ...(options.runs === undefined ? {} : { runs: options.runs }),
        ...(options.alpha === undefined ? {} : { alpha: options.alpha }),
        ...(options.readerPacing === undefined ? {} : { readerPacing: options.readerPacing }),
        ...(options.scorer === undefined ? {} : { scorer: options.scorer }),
        // Stamped inside `runAblationReport`, after the ablation returns -- never here.
        //
        // This was `generatedAt: options.generatedAt ?? new Date().toISOString()`, which is an
        // ARGUMENT: it is evaluated when the call is made, so the stamp landed before the first
        // question and `runAblationReport`'s own post-run default never ran. Run `40722772896`
        // wrote `16:08:38Z` into a report whose artifact was uploaded at `18:15:55Z`, and a reader
        // auditing that run's duration from the artifact alone gets 92 seconds for 2h08m of work.
        // `PREREGISTRATION` §13.118.5 is where the wrong number was first read.
        ...(options.generatedAt === undefined ? {} : { generatedAt: options.generatedAt }),
        ...(options.datasetFingerprint === undefined
          ? {}
          : { datasetFingerprint: options.datasetFingerprint }),
        ...(options.revision === undefined ? {} : { revision: options.revision }),
        ...(options.population === undefined ? {} : { population: options.population }),
        ...(options.featureConfig === undefined ? {} : { featureConfig: options.featureConfig }),
        memoryArmConfig: options.memoryArmConfig,
        ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
        ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
        // The traced pool, not the caller's: a pooled run answers through this one, and passing the
        // original here is exactly the defect §13.259 registers.
        ...(usagePool === undefined ? {} : { pool: usagePool }),
      },
    );
  } catch (error) {
    // `?.` rather than a guard: a `catch` binds whatever was thrown, and a `TypeError` raised here would
    // replace the provider's 402 with a failure about this line.
    attachExtractionCensus(
      (error as { partial?: PartialAblation } | null | undefined)?.partial,
      extractionOf(options.extractionCensus).extraction,
    );
    throw error;
  }

  // The census is read BEFORE the Markdown is rendered, and put into the report
  // rather than returned beside it. That ordering is the whole point of this
  // block: `formatAblationReport` can only render what the report carries, so a
  // census produced after the render call would persist to JSON and be missing
  // from the document a human reads -- which is `retryFires`' defect for the third
  // time (`report-retry-fires.test.ts`), and exactly the gap §48.11.4 left open.
  //
  // Mutating the report object is safe here because `runAblationReport` just built
  // it and nothing else holds a reference: the return value below is the first
  // exposure. The alternative -- returning the census and having each caller
  // remember to feed it back into a render -- is the side channel this repository
  // has already removed twice.
  // Read immediately after the ablation returns, before any rendering: everything the
  // provider billed for has happened by now, and a snapshot taken after
  // `formatAblationReport` would include the renderer's own calls if it ever made any.
  const usage: UsageSnapshot = usageDelta(usageBefore, llmUsage());
  // §13.244. Every census below is **per-instance** state, and a pool gives each worker its own
  // instance -- so reading them off `feature` reads worker 0's share of the run. `41773546221`
  // published `llm=28, answered=460` for 2,000 question-answers; 488 is 122 per pass, which is
  // exactly what worker 0 claims out of 500 at four workers, and it looked plausible enough that
  // only the artifact's own `census-unit` check caught it.
  const censusSystems = censusSourcesOf(feature, options.pool);
  const census = {
    ...abstentionReasonsAcross(censusSystems),
    ...recoveryAcross(censusSystems),
    ...bareRetryAcross(censusSystems),
    ...replyRepairAcross(censusSystems),
    ...auditAcross(censusSystems),
    ...supersessionAcross(censusSystems),
    // §E6. The reach beside the switch, and neither means anything alone: `semanticCarry: true` with
    // `matched: 0` is a treatment that ran and reached no window, while `matched: 0` on a control is what the
    // control is supposed to produce. `deltaQuestions >= -5` is satisfied by zero, so without this field a
    // criterion for the semantic layer could not fail -- which is the defect this field exists to make
    // unavailable rather than to describe.
    ...semanticCarryAcross(censusSystems),
    // The second look's reach. Beside the switch for the reason `semanticCarry` is: `readerSearch: true` with
    // `attempted: 0` is a stage that reached nothing, while `promoted: 0` on a stage that ran is a different
    // finding -- and neither number means anything without the other.
    ...readerSearchAcross(censusSystems),
    // PREREGISTRATION-EXTRACTION.md §2's `D1`, read from the pipeline the caller built rather than from the
    // instances: the memo is shared by design (one call per distinct sentence serves every repetition), so a
    // per-instance sum would multiply one bill by the worker count. Absent when the run carried no pipeline,
    // for the reason every census here is: a zeroed record makes an inert mechanism look administered.
    ...extractionOf(options.extractionCensus),
  };
  const questions = buildArmRoster(
    dataset,
    report.ablation,
    options.featureConfig,
    options.evidenceBound,
    // §13.85's policy travels beside the pool, because the denominator and the numerator are two
    // halves of one measurement and a caller that passed one without the other would publish a
    // ratio between populations.
    {
      ...(options.evidenceRoles === undefined ? {} : { roles: options.evidenceRoles }),
      ...(options.evidenceRolesRoutes === undefined ? {} : { reach: options.evidenceRolesRoutes }),
    },
    options.relevancePoolFor,
    // Read from the ablation rather than from the options, because this one is a capture: it exists only
    // after the questions ran, and reading the product's accessor here would report the last question's
    // order for all five hundred.
    report.ablation.featureRankings,
    recoveryTrace,
    auditTrace,
    supersessionTrace,
  );
  // Derived from the records rather than tallied while building them, so the
  // manifest and the records it describes cannot disagree (`evidenceReductionOf`).
  // `null` means no record was reduced, which is a different fact from "a bound
  // was applied and dropped nothing" -- `§13.12.5` predicts the reducible set is
  // non-empty, and this field is what makes that prediction falsifiable.
  const evidenceReduction = evidenceReductionOf(questions);
  // §13.101's census, read after the ablation for the reason `abstentionReasonsOf` is: it counts what
  // happened rather than what was configured. Merged into the arm's config rather than carried at the
  // top level because the configuration line renders it beside the count that produced it.
  const vote = voteCountsAcross(censusSystems);
  // What the gold account can support, counted from the records the run produced rather than declared from
  // the signal it ran under. `self-index` now yields a pool on the questions whose index was built and none
  // on the questions where it was not, so a value derived before the pass would state a capability this
  // artifact may not hold -- and the field exists precisely to stop an artifact from overstating that.
  const reportedPools = questions.filter((record) => record.goldOverlap?.pool !== undefined).length;
  // `self-index`'s bill, read the same way and for the same reason: it counts what the product's own
  // retrieval did rather than what was configured, so it can only be taken after the questions were
  // answered. §13.17's index and this one are different instruments -- the harness's census describes a
  // ranking it built before the run, this one a ranking the product built per question.
  const indexCost = indexCostAcross(censusSystems);
  // §19's contradiction check, and the reason it is here rather than in the dispatch: the arm says
  // which channel the product's index was given, and the bill says what the index actually did. Those
  // are two statements about one run and only one of them can be wrong -- a `none` arm that embedded
  // two hundred and fifty texts is the registered arm wearing the control's name, and every other
  // field in the artifact would agree with the label.
  assertIndexEmbeddingReached(report.memoryArmConfig, indexCost.selfIndex);
  // §13.97's receipt, read from the same place and for the same reason: the artifact may not claim a
  // treatment whose queries the index never issued.
  assertQueryExpansionReached(report.memoryArmConfig, indexCost.selfIndex);
  // The second look's receipt, read from the same place and for the same reason: an artifact may not claim a
  // treatment the reader never issued a query for. `attempted` is the reach -- a dispatch whose switch is on
  // but whose digest never formed (no signal, no multi-session question) leaves it at zero.
  assertReaderSearchReached(report.memoryArmConfig, census.readerSearchCounts, indexCost.selfIndex);
  // §D1's receipt, read from the same place and for the same reason: an artifact may not claim an extraction
  // whose pipeline never ran, nor administer one under the control's name. Read from the **options** rather
  // than from `report.memoryArmConfig`, because the options are the block this arm wrote and are required on
  // its type -- a report without one is not an arm run at all, and a guard for it would be a branch no test
  // could reach.
  assertExtractionReached(options.memoryArmConfig, census.extraction);
  // The write gate's own census, read here for the same reason: it counts what the gate did
  // rather than what it was configured with, so it can only be taken after the questions were
  // answered. §14.146 records why the counts are over candidates -- a census of admitted turns
  // reports `rejected: 0` for every configuration that has ever run.
  /**
   * Every field of `memoryArmConfig` that a writer in this file fills in **after** the questions were
   * answered.
   *
   * The block has two readers that both require it to be a function of the configuration: `--registration`
   * compares it field for field, and `tools/merge-ablation.mjs` requires the shards of one dispatch to
   * agree on it. Run `45543010618` broke the second by writing `selfIndex` into it -- 8 shards, 500
   * questions, every job green, and the merge refused the population over a bill that differs between
   * two jobs because they read different corpora.
   *
   * The list is here rather than in the merge tool because the writers are here: three of the five are
   * spread into the block a hundred lines below and the fourth is written by `readQueryExpansion`.
   * `arm-census-declaration.test.ts` asserts the declaration equals the keys the block carries that the
   * option object did not, so a new census fails there instead of in a merge job eight shards later.
   */
  const CENSUS_FIELDS = [
    'admission',
    'goldAccount',
    'queryExpansionCounts',
    'selfIndex',
    'voteCounts',
  ] as const;

  const admission = admissionCensusAcross(censusSystems);
  /**
   * The readings this run folded into `memoryArmConfig`, and the record of having done it.
   *
   * `memoryArmConfig` is two things to two readers: the block `--registration` compares field for
   * field, and the block `tools/merge-ablation.mjs` requires to be equal across the shards of one
   * dispatch. Both are only sound while it is a function of the configuration, and run `45543010618`
   * paid for the lesson: eight shards answered 500 questions, every job succeeded, and the merge
   * refused because `selfIndex` -- the product's bill, written here, after the questions -- differed
   * between two jobs that read different corpora. Twelve yuan of answers went unread.
   *
   * The merge tool had a list of such fields and could not have had this one: the list is in
   * `tools/` and the fold is here. So the block declares its own readings, from the same object that
   * does the folding, and `censusKeys` cannot describe a set of fields other than the one below.
   *
   * `admission` is declared too even though the merge cannot add it (`min`/`max`/`mean` are not
   * counts): a declaration is a statement about what a field *is*, and the tool is where the
   * knowledge of how to combine it lives.
   */
  const foldedCensuses: Record<string, unknown> = {
    goldAccount: goldAccountOf(report.memoryArmConfig!.relevanceSignal, reportedPools),
    ...(vote.voteCounts === undefined ? {} : { voteCounts: vote.voteCounts }),
    ...(indexCost.selfIndex === undefined ? {} : { selfIndex: indexCost.selfIndex }),
    ...(admission.admission === undefined ? {} : { admission: admission.admission }),
  };
  const declaredBlock: MemoryArmConfig & Record<string, unknown> = {
    ...report.memoryArmConfig!,
    ...foldedCensuses,
  };
  const reported: AblationReport = {
    ...report,
    // The evidence is carried twice, and the registered bound has to reach both
    // copies. `buildArmRoster` above bounded `questions[].turns`; this is the
    // other copy, and run `38044858147` measured what leaving it alone costs --
    // a 258 MB artifact in which the records were down to seventeen turns each
    // while 256 MB of it was this vector, untruncated. Carrying one copy whole is
    // not a bound: it keeps the artifact one order of magnitude from V8's 537 MB
    // string limit, and it makes the writer's own reducer unable to make room
    // (`report-write.ts`'s `withBoundedAblationEvidence` records that failure).
    //
    // Bounded through the same function the records use, so the two copies cannot
    // describe different evidence: the vector's `i`-th entry splits into exactly
    // `questions[i].turns`.
    ablation: {
      ...report.ablation,
      featureRetrievedContexts: boundRetrievedContexts(
        report.ablation.featureRetrievedContexts!,
        options.evidenceBound,
      ),
    },
    ...(census.abstentionReasons === undefined
      ? {}
      : { abstentionReasons: census.abstentionReasons }),
    // The recovery pass's own tally, spread on the same rule: absent means the system does not
    // carry the pass, which is a different statement from "it fired zero times".
    ...(census.recovery === undefined ? {} : { recovery: census.recovery }),
    // The bare-decline retry's tally, on the same rule and in its own field: it counts a different
    // treatment on a different population, and a run that carries it must be able to say how often it
    // fired without a reader inferring it from an unchanged accuracy.
    ...(census.bareRetry === undefined ? {} : { bareRetry: census.bareRetry }),
    // §13.334's tally, on the same rule and in its own field: it counts a different treatment on populations the
    // retries above cannot see, so a run that carries it must be able to say how often each kind fired without a
    // reader inferring it from an unchanged accuracy.
    ...(census.replyRepair === undefined ? {} : { replyRepair: census.replyRepair }),
    // The membership audit's tally, on the same rule: a `bare` run has no audit to report, and writing
    // `attempted: 0` there would make "this build carries no audit" and "the audit ran and agreed with every
    // answer" produce the same artifact.
    ...(census.audit === undefined ? {} : { audit: census.audit }),
    // §13.366's tally, on the same absence rule. A run that does not carry the pass writes no field, so
    // "the pass superseded 40 answers" and "this build has no pass" are different bytes rather than the
    // same zeros.
    ...(census.supersession === undefined ? {} : { supersession: census.supersession }),
    // §E6's reach, on the same absence rule as the two above: a build without the carry path writes no field, so
    // "the layer reached no window" and "this build has no layer" are different bytes rather than the same zeros.
    ...(census.semanticCarry === undefined ? {} : { semanticCarry: census.semanticCarry }),
    // The second look's reach, on the same absence rule and at the same level: beside the switch rather than
    // inside `memoryArmConfig`, because the config block is required to be a function of the configuration and
    // this counts what happened. A build without the stage writes no field, so "the stage reached nothing" and
    // "this build has no stage" are different bytes rather than the same zeros.
    ...(census.readerSearchCounts === undefined
      ? {}
      : { readerSearchCounts: census.readerSearchCounts }),
    // PREREGISTRATION-EXTRACTION.md §2's `D1`, on the same absence rule and at the same level: a run without a
    // pipeline writes no field, so "the path printed no atom" and "this build has no path" stay different
    // bytes. The subtraction is the whole reason it is here rather than in `memoryArmConfig` -- the merge over
    // the shards of one dispatch refuses a census that differs between jobs that read different corpora.
    ...(census.extraction === undefined ? {} : { extraction: census.extraction }),
    // `S10`'s `P1`, as a field. The reading this replaces could not be made from the prompt text at all
    // (`MEASURE-TURN-WINDOW.md` §9.3: two parsers, 53 of 200 prompts splitting differently), so the count
    // travels from the code that decides whether to cut. Absent when no question reported one, which is a
    // different statement from a run whose cap cut nothing -- and `unreported` is carried rather than
    // silently dropped, because a sum over a subset would read as a smaller total.
    ...turnWindowSpread(report.ablation.featureTurnWindowCensuses),
    // Spread conditionally on both sides: a run that did not vote has no census, and a report built
    // without an arm config has nowhere to put one. Either absence means "not measured", which the
    // field's optionality already says.
    //
    // The two censuses are merged in ONE spread rather than two because both start from
    // `report.memoryArmConfig`: a second conditional spread would silently drop the first one's field,
    // and the artifact would lose a count that had been measured. Nothing would fail -- the run would
    // simply publish a configuration with one fewer reading than it took.
    // Unconditional, and the `!` is the statement that it can be: `memoryArmConfig` is a required option of
    // this arm, so a report reaching this line holds one, and a guard here would be the unreachable-code-
    // reads-as-a-safety-net shape this repository deletes. The field is now written on every arm rather than
    // only when a census produced something, because `goldAccount` is defined for every arm -- on `none` it
    // says the budget spent arrival order and no ranking existed to be missed.
    memoryArmConfig: {
      ...declaredBlock,
      // Filtered by what is actually in the block, so a field that this run did not measure is not
      // declared: `censusKeys` describes this artifact, not the arm's repertoire. `CENSUS_FIELDS`
      // names every reading any writer in this file folds in -- including
      // `queryExpansionCounts`, which is written by `readQueryExpansion` above and never passes
      // through `foldedCensuses` -- and the test beside this file asserts that the declaration and
      // the block agree, in both directions, on a run that carries all of them.
      censusKeys: CENSUS_FIELDS.filter((key) => key in declaredBlock),
    },
    questions,
    ...(evidenceReduction === null ? {} : { evidenceReduction }),
  };
  // §13.140's spend, attached LAST and through a function rather than as a conditional
  // spread in the literal above. The rule it encodes -- a run with no instrumented call
  // omits the field instead of stating zeros -- is a claim about what absence means, and
  // this repository has already paid three times for such a rule living in a spread at a
  // call site: it cannot be tested, so it cannot be wrong out loud.
  // The split is attached after the total, so the section that renders both reads them from one
  // place and the two cannot disagree about which run they describe.
  //
  // §13.308: the price of a correct answer follows the split, because it divides the split's feature
  // column by an accuracy the ablation already computed. Attaching it here rather than inside the
  // renderer is the same argument the two calls above record: a reading produced at render time
  // describes the moment of rendering, and the JSON and the Markdown must describe one reading.
  const withUsage = attachCostEfficiency(
    attachUsageBySide(attachLlmUsage(reported, usage), {
      baseline: usageLedger.baseline.snapshot(),
      feature: usageLedger.feature.snapshot(),
    }),
  );
  // §13.216: read after everything that talks to a provider has finished, and attached
  // unconditionally -- see `attachTransport` for why this field does not use the absence rule
  // the two above do. Snapshotted here rather than inside the renderer so the JSON and the
  // Markdown describe one reading; a renderer that took its own snapshot would describe the
  // moment of rendering, which is later than the run and would drift with any future work
  // done between the two writes.
  const withTransport = attachTransport(
    withUsage,
    transportRetryReport(retryStats(), { provider: 'run' }),
  );
  return {
    report: withTransport,
    markdown: formatAblationReport(withTransport),
    // Read from the ablation's own aggregate rather than recomputed here, so the
    // returned value cannot disagree with the tables rendered beside it.
    delta: report.ablation.delta,
    ...census,
  };
}

/**
 * Build this arm's per-question roster from its own ablation result.
 *
 * ## Why the arm was the gap
 *
 * `AblationReport.questions` is a declared, documented field whose own docstring
 * names three consumers -- `tools/read-b7-criterion.mjs` executes the
 * pre-registered criterion with it, `compareQuestionVectors` needs two aligned
 * correctness vectors, and a reader asking *which* questions moved needs the ids
 * -- and §12.5's artifact had none of them. The arm never supplied it, and
 * nothing beneath it could: `evaluateWithScorerDetailed` returned `{ metrics,
 * correct }` and discarded the `answers` array `runBenchmark` produced, so the
 * model's output for every question existed during the run and was thrown away
 * before any record could be written. That is the `runs` defect's shape one layer
 * lower, and it is what blocked §55.4's cheapest next step: 30 ABS questions were
 * declined and not one of the 30 outputs survived.
 *
 * ## Why the records are built here and not in `runAblationReport`
 *
 * `questions` is a caller-supplied field by contract: it is absent when nobody
 * supplies one, because `[]` would claim "this run graded zero questions" while
 * absence says "nobody recorded a roster". `runEmbeddingBenchmark` depends on
 * that -- it runs a system with no decision tracing and its own test requires the
 * roster to stay absent rather than be fabricated from an answer vector. So the
 * roster is assembled by the caller that can observe the answers, which is this
 * arm, and it is assembled AFTER the ablation because `featureAnswers` is the
 * ablation's own output.
 *
 * ## Why there is no absent-answer branch
 *
 * This arm is handed an `AblationResult` it produced itself, one line above, by
 * `runAblation` over `runBenchmark` over `scoreEvaluation`. That chain pushes
 * exactly one answer per dataset question and now returns them, so
 * `featureAnswers` is present on every path this function can be reached by. A
 * `?? []` or `if (answers === undefined)` guard here would be dead code that
 * reads as a safety net, which is the shape `report-runner.test.ts` calls out by
 * name: a fallback that can only fire on a misalignment would silently file an
 * unaligned question as abstained. The absent case is the report BUILDER's
 * contract, where it is exercised by every caller that supplies no roster, and it
 * is asserted there (`report-json-roundtrip.test.ts`, `report-runner.test.ts`)
 * rather than duplicated as an unreachable branch here.
 *
 * The read below is therefore an assertion, not a fallback: `featureAnswers` is
 * required to be present because the code path that reaches this function always
 * produces it, and a `!` states that rather than hiding it behind a default.
 *
 * ## What the records can and cannot say
 *
 * `answer` is read from the answer vector rather than from a decision trace,
 * because the answer is what this arm can observe with certainty: it is the value
 * the system returned and the value the scorer graded, so a record built from it
 * cannot disagree with the paired tables rendered beside it. It is carried
 * through verbatim -- `null` stays `null`, which is "the system abstained" and is
 * the finding §55.4 exists to explain; it is never collapsed to a missing field,
 * which would say "nobody recorded an answer" and report the model's behaviour as
 * a recording gap.
 *
 * `turns` is now reportable and no longer an absence. The evidence each reader was
 * shown is captured per question through the benchmark's retrieval hook, so a
 * record carries the turns that reached the model rather than an empty list. This
 * is what makes the question §13 left open askable: "the reader was shown the
 * wrong turn" and "the reader was shown nothing" reach the artifact as different
 * records instead of as the same `turns: []`.
 *
 * A record still reads `turns: []` when the machine declined before a reader was
 * shown anything, which is a true statement about that question and is the same
 * outcome the abstention census files at `empty`.
 *
 * `grounded` is reported since §13.33, and the paragraph that used to stand here said it
 * could not be. It argued that grounding is a property of the upstream failure classifier
 * and that this arm collects no classification, so the records said `false` rather than
 * guessing. The premise was right about the trace product and wrong about this one: the
 * classifier is a published rule over the graded answer and the delivered evidence, both
 * of which this arm holds, so `false` was not a refusal to guess -- it was a value the arm
 * had not measured, reported as if it had.
 *
 * What that cost is specific. `computeTargetCohort` files an ungrounded question under
 * `notGrounded` and excludes it **before** clustering, so a constant made that bucket
 * hold every question of every arm artifact: the published B7 criterion could not be run
 * against this product at all, and a reader would have seen five hundred questions the
 * classifier had called ungrounded. "Nobody classified these" and "these were all
 * ungrounded" are different findings, and the artifact was publishing the second.
 */
/**
 * One question's two accounts: where the gold went, and where the room went.
 *
 * ## Why one function returns both
 *
 * Both are membership tests against **the same pool**, and the pool arrives from a
 * callback the arm does not own (`relevancePoolFor`, which answers from the index's
 * `candidatesFor`). Calling that callback twice would leave two orderings possible in
 * principle and unverifiable in the artifact: a reader holding a record whose `goldOverlap`
 * and `windowComposition` disagree about what the ranking offered would have no way to tell
 * which of the two calls was the stale one. One read, two readers.
 *
 * ## The gold half, and the denominator the run's policy implies
 *
 * `totalAll` is attached only when the eligible set is **smaller** than the dataset's. Length
 * rather than identity: a filter that reaches a question but excludes nothing returns a new list
 * of the same size, and a field saying "the dataset named 2 and the policy admitted 2" is noise
 * standing where a reader looks for a difference.
 *
 * `null` passes through: a question with no gold turns has no ratio, and inventing one here would
 * make "the dataset names no gold" indistinguishable from "none of the gold reached the reader".
 *
 * ## The room half
 *
 * `windowCompositionOf`'s own docblock carries the argument; the point of returning it here is
 * that it is measured against the delivery as captured, before `evidenceBound` reduces it --
 * the same rule `goldOverlap` follows, so a writability guard cannot move either figure.
 */
function accountOf(
  question: BenchmarkDataset['questions'][number],
  retrieved: readonly string[],
  poolFor: ((question: string) => readonly string[] | undefined) | undefined,
  rolePolicy: { roles?: readonly string[]; reach?: readonly string[] } | undefined,
): { goldOverlap: GoldOverlap | null; windowComposition: WindowComposition | null } {
  const eligible = eligibleGoldOf(
    question.goldTurns,
    rolePolicy?.roles,
    rolePolicy?.reach,
    question.capability,
  );
  // Counted before the null check rather than after it, so both `?? 0` arms are reachable: a
  // question with no gold turns at all evaluates them, and that is the only state in which the
  // overlap is null. A `?? 0` inside the returned object would be dead code that reads as a
  // guard -- the shape §57.6 removed a field over.
  const eligibleCount = eligible?.length ?? 0;
  const goldCount = question.goldTurns?.length ?? 0;
  const pool = poolFor?.(question.question);
  const overlap = goldOverlapOf(retrieved, eligible, pool);
  return {
    goldOverlap:
      overlap === null || eligibleCount === goldCount
        ? overlap
        : { ...overlap, totalAll: goldCount },
    windowComposition: windowCompositionOf(retrieved, pool),
  };
}

/**
 * The record fields for one question's mechanism trace, or nothing when it was not traced.
 *
 * The absence case is the load-bearing one: a system with no `recoveryCensus` leaves the map empty, and
 * writing `recoveryConsultations: 0` for every question would turn "this instrument does not apply" into
 * "the mechanism did not fire", which `--treated` would then classify as `untouched` instead of `unknown`.
 *
 * §13.262: the four fields are **counts**, and the names say so. They were `recoveryAttempted` and
 * friends, booleans, which collapsed a question's four repetitions into one and made the column
 * unsummable against the run-level tally -- `4199…` published `attempted: 469` over a roster of 118
 * flags. A count is the unit in which "the tally is the sum of its rows" is an identity rather than a
 * coincidence, and renaming was part of the repair: a field whose unit changed under an unchanged name
 * is the defect this campaign has paid for as `bareRetry`'s silent loss (§13.259).
 */
function traceOf(
  trace: ReadonlyMap<string, ReviewMechanismTrace> | undefined,
  question: string,
  audit?: ReadonlyMap<string, AuditMechanismTrace>,
  supersession?: ReadonlyMap<string, SupersessionTrace>,
): {
  recoveryConsultations?: number;
  recoveryAnswers?: number;
  auditConsultations?: number;
  auditChanges?: number;
  supersessionConsultations?: number;
  supersessionReplacements?: number;
  supersessionRewrites?: readonly SupersessionRewrite[];
  specEvaluations?: number;
  specAuthorizations?: number;
  specSelected?: number;
  specSupportHits?: number;
} {
  const entry = trace?.get(question);
  const reviewed = audit?.get(question);
  const superseded = supersession?.get(question);
  const recovery: { recoveryConsultations?: number; recoveryAnswers?: number } =
    entry === undefined
      ? {}
      : { recoveryConsultations: entry.attempted, recoveryAnswers: entry.answered };
  const auditing: {
    auditConsultations?: number;
    auditChanges?: number;
    specEvaluations?: number;
    specAuthorizations?: number;
    specSelected?: number;
    specSupportHits?: number;
  } =
    reviewed === undefined
      ? {}
      : {
          auditConsultations: reviewed.attempted,
          auditChanges: reviewed.changed,
          // Four columns rather than the whole payload: `ledgerRows` and `tokens` are denominators for a rate
          // over the run, and a per-question copy of them would be two more columns whose sum nobody reads.
          ...(reviewed.authorization === undefined
            ? {}
            : {
                specEvaluations: reviewed.authorization.evaluations,
                specAuthorizations: reviewed.authorization.authorizations,
                specSelected: reviewed.authorization.selected,
                specSupportHits: reviewed.authorization.supportHits,
              }),
        };
  // `replaced` is the only field that can move a score, and `attempted` beside it separates an inert pass
  // from a guard that refused every claim. The refusals by name **also** travel per question, which they did
  // not before §13.370: the run-level census says how often a reason fired but not on which question, and
  // `P3` is a claim about eight named questions, so the reason had to be attributable before it could be
  // scored. Emitted only when non-empty, because a question the pass did not consult carries no refusals and
  // a record of eight zeros would be a value this build cannot distinguish from an absent field.
  const superseding: {
    supersessionConsultations?: number;
    supersessionReplacements?: number;
    supersessionRefusals?: Readonly<Record<string, number>>;
    supersessionRewrites?: readonly SupersessionRewrite[];
  } =
    superseded === undefined
      ? {}
      : {
          supersessionConsultations: superseded.attempted,
          supersessionReplacements: superseded.replaced,
          ...(Object.keys(superseded.refusals).length === 0
            ? {}
            : { supersessionRefusals: superseded.refusals }),
          // Written only when the pass actually substituted something, and then always: an empty list would be
          // a value a reader has to distinguish from an absent field for no gain, and the population is
          // already named by `supersessionReplacements > 0`.
          ...(superseded.rewrites.length === 0
            ? {}
            : { supersessionRewrites: superseded.rewrites }),
        };
  return { ...recovery, ...auditing, ...superseding };
}

function buildArmRoster(
  dataset: BenchmarkDataset,
  ablation: AblationResult,
  featureConfig: FeatureConfig | undefined,
  evidenceBound?: EvidenceBoundOptions,
  /**
   * §13.85's policy, so the gold denominator can follow it.
   *
   * Two arrays rather than the arm's options object, because this function's other parameters are
   * already the narrowest thing each caller needs and an options bag here would make it depend on
   * fields it never reads.
   */
  rolePolicy?: { roles?: readonly string[]; reach?: readonly string[] },
  /**
   * The candidates the ranking offered under a question, or `undefined` when none was.
   *
   * Passed in rather than captured here because this function holds the gold and not the
   * index; the caller holds the index. `MemoryArmOptions.relevancePoolFor` documents why
   * the two meet at this seam.
   */
  poolFor?: (question: string) => readonly string[] | undefined,
  /**
   * The ranking the product built, per question, in dataset order.
   *
   * The second source of the same thing and the one that matters on the registered arm: `self-index`
   * builds its pool inside the product, so `poolFor` is absent there and this is the only order a record
   * can be ranked against. It is read per index rather than per question text because a dataset may repeat
   * a question and two askings of one text can rank differently -- the index is where the capture placed it.
   *
   * Absent for a run that asked the product and got nothing, which is why it is optional rather than
   * required: `null` per entry means exactly that, and a `[]` would rank every gold turn at `-1`.
   */
  rankings?: readonly (readonly string[] | null)[],
  /**
   * Whether the review mechanisms fired on each question, keyed by the question text.
   *
   * Passed in for the reason `poolFor` above is: this function holds the records and the caller holds the
   * trace, and a trace captured here would have to be captured after the pass, when only the last question
   * is reachable. Empty when the system exposes no census, and a question missing from the map writes no
   * field at all -- `false` would be a statement about the mechanism rather than about the instrument.
   */
  recoveryTrace?: ReadonlyMap<string, ReviewMechanismTrace>,
  /**
   * Whether the membership audit ran on each question, and whether it moved the answer.
   *
   * A separate map for the reason {@link AuditMechanismTrace} gives, and passed in for the reason
   * `recoveryTrace` above is: the trace is captured around each answer and the roster is built after the whole
   * pass, so a reader inside this function would see only the last question.
   */
  auditTrace?: ReadonlyMap<string, AuditMechanismTrace>,
  /**
   * Whether the supersession pass ran on each question, and whether it replaced the answer.
   *
   * Passed in for the reason the two maps above are: the trace is captured around each answer and the roster
   * is built after the whole pass. Absent for a run that does not carry the pass, which is every archived
   * artifact -- so the field is written by the run that measured it and by no other.
   */
  supersessionTrace?: ReadonlyMap<string, SupersessionTrace>,
): readonly QuestionRecord[] {
  const answers = ablation.featureAnswers!;
  // Captured per question inside the answer loop and carried alongside the
  // answers. Reading `lastRawOutput()` here instead would report the LAST
  // question's text for every record, because the accessor holds one slot and
  // this runs after the whole pass -- the defect the capture hook exists to
  // prevent.
  //
  // A `!` and not a `?? []` guard, for the reason the answer read above states:
  // this arm is handed an `AblationResult` by the chain it called itself, and
  // `runAblation` requests the capture on the line that evaluates the feature, so
  // the vector is present on every path that reaches this function. A guard would
  // be dead code that reads as a safety net and would file a capture that failed
  // as a question whose model was never consulted.
  const rawOutputs = ablation.featureRawOutputs!;
  // The evidence vector, read the same way as the raw-output vector above and for
  // the same reason: this arm is handed an `AblationResult` by the chain it called
  // itself, and `runAblation` requests both captures on the same line with no
  // condition. So the vector is present on every path that reaches this function,
  // and a `?? []` guard here would be the "unreachable code that reads as a safety
  // net" shape -- one that would file a capture that FAILED as a fixture that never
  // retrieved anything.
  //
  // The type still declares it optional, because `AblationResult` is also a report
  // shape tests build by hand; that is a statement about the type, not licence for a
  // branch here. A hand-built `AblationResult` never reaches this function.
  /**
   * Where question `index`'s pool comes from: the product's order when it reported one, the harness's
   * otherwise.
   *
   * A run cannot have both -- `self-index` builds no harness index and the other signals build no product
   * one -- so this is a precedence that states which of the two a record was ranked against rather than a
   * policy. Written as a function of the index rather than as an expression at the call site because the
   * `null` case has to be decided before the closure is built: a closure that fell back per call would
   * carry an arm that can never execute, which is the shape a coverage ratchet finds and a reader cannot.
   */
  const poolForAt = (
    index: number,
  ): ((question: string) => readonly string[] | undefined) | undefined => {
    const reported = rankings?.[index];
    if (reported === null || reported === undefined) return poolFor;
    return () => reported;
  };
  const retrievedContexts = ablation.featureRetrievedContexts!;
  // The other half of the same capture. Read with `!` for the same reason as the
  // context vector: this arm is handed an `AblationResult` by the chain it called
  // itself, and `runAblation` asks for both under one flag on one line. Mapped per
  // question rather than passed whole, because a `null` entry means the system
  // exposes no accessor and must reach the record as *absent*, not as zero.
  const promptEvidenceChars = ablation.featurePromptEvidenceChars!;
  // The offer, captured under the same flag on the same line as the two above. Read
  // with `!` for the same reason, and mapped per question for the same reason: a
  // `null` entry means the system exposes no accessor, and there is no number that
  // honestly stands in for it -- `§13.16` records that a zero would read as a system
  // that admitted nothing, which is the opposite of what an absent accessor says.
  const admittedEvidence = ablation.featureAdmittedEvidence!;
  // The prompt text, captured under the same flag on the same line as the three above.
  // Read with `!` for the same reason, and mapped per question for the same reason: a
  // `null` entry means the system exposes no prompt, and there is no fingerprint that
  // honestly stands in for one -- `promptDigest('')` would be a claim about a request
  // that was never sent.
  //
  // Hashed here rather than in `ablation.ts` or in the benchmark loop because this is the
  // only hop that already imports from `node`, and `prompt-digest.ts` is the only file in
  // this package that imports `node:crypto`. Keeping the hash at the edge keeps the
  // package entry point's import graph host-free.
  const promptTexts = ablation.featurePromptTexts!;
  // §13.174. The same prompt measured across the run's own passes instead of across artifacts. Absent
  // when the ablation ran one pass, and `null` per question when a pass declined to report; both reach
  // the record as absent, which is the rule `promptDigest` follows one field over.
  const promptVariantCounts = ablation.featurePromptVariants;
  // The two facts about each request that the four captures above cannot answer: which path the question
  // took, and which roles the window it was shown actually contained. Read with `!` for the same reason as
  // `retrievedContexts`: `runAblation` requests the retrieval capture unconditionally on the line that
  // evaluates the feature, so the vectors are present on every path that reaches this function. A `?? []`
  // guard here would file a capture that FAILED as an artifact in which no system reported a route.
  //
  // A `null` entry flows through and is not a defect: it is the system saying it has no accessor, which the
  // record then omits. That is what keeps "this system cannot say which path it took" distinct from "it took
  // the flat path", which an audit would otherwise have to guess from `capability`.
  const routes = ablation.featureRoutes!;
  const roleCensuses = ablation.featureRoleCensuses!;
  // §`C8`. The per-question half of the cap's census, for the same reason and by the same `!`: the capture is
  // requested unconditionally on the feature side, so an absent vector would be a capture that failed rather
  // than a system that declined. Its run-level sum has been published since `S10`; what the roster adds is the
  // join with `correct`, which is the only form in which "did the gain concentrate where the compressing form
  // dominates" is a question the artifact can answer.
  const turnWindowCensuses = ablation.featureTurnWindowCensuses!;
  // §`C8`'s sibling for the retrieval itself: what the product's search returned before the room decided
  // what to show. Read with the same `!` and for the same reason -- the capture is requested unconditionally
  // on the feature side -- and mapped per question, because a census describes one search.
  const searchCensuses = ablation.featureSearchCensuses!;
  return buildQuestionRecords(
    dataset.questions.map((question, i) => ({
      questionId: question.id,
      question: question.question,
      capability: question.capability,
      // Carried through when the question states one, because a time qualifier resolves
      // against this date and nothing else in the artifact records it (§13.152.2). A run
      // whose artifact omits it leaves every window read from that artifact an
      // approximation; the field costs one line here and removes that.
      ...(question.questionDate === undefined ? {} : { questionDate: question.questionDate }),
      groundTruth: question.expected,
      answer: answers[i]!,
      rawOutput: rawOutputs[i]!,
      correct: ablation.featureCorrect[i]!,
      // Reported, not declared unreportable. The §13.33 repair: this arm used to write
      // `false` on the argument that grounding belongs to the upstream failure
      // classifier and no classification is collected here. That argument holds for the
      // *trace* product, whose predicate its caller supplies; it does not hold for this
      // one, because the classifier is a published rule over two values this arm already
      // holds -- the graded answer and the evidence the reader received -- and
      // `classifyTrFailure` is that rule. The arm supplies the haystack and reads a
      // verdict; it decides nothing about what counts as a match.
      //
      // The haystack is the **delivery** (`retrievedContexts[i]`), because grounding is a
      // statement about what the reader had in hand. And it is read here, beside
      // `goldOverlap` and before the bound, for the reason that field's own comment gives:
      // the bound is an artifact setting applied after the run, so a verdict taken from
      // the record's post-bound `turns` would make a question's groundedness depend on
      // how the JSON was written.
      grounded:
        classifyTrFailure({
          question: question.question,
          groundTruth: question.expected,
          answer: answers[i]!,
          retrieved: (retrievedContexts[i] ?? []).join('\n'),
        }) === 'grounded',
      // `null` becomes `[]`, because `QuestionRecordInput.retrieved` is a list of
      // turns and "no reader was shown anything" reaches the record as `turns: []`,
      // which is the same statement made in the shape the record can hold. `null` is
      // not collapsed into `[]` in the VECTOR, where the distinction is still
      // expressible -- and where it is what separates "the machine declined before a
      // reader" from "the reader was reached and carried nothing".
      //
      // This vector is the evidence the reader **received** since §13.15, because
      // it is built from `lastRetrievedContext` and that accessor reports what the
      // prompt carried rather than what admission offered. So the record's `turns`
      // are the turns the model read, which is what makes the artifact able to answer
      // whether the gold turn was among them.
      //
      // `admittedTurns`/`admittedChars` were previously derived from this same string
      // and therefore stopped describing the offer -- run `38142407062` is where that
      // was noticed, as `evidenceTurns` falling from thousands to a median of 141.
      // They now come from their own capture, and a system that cannot report the
      // offer is reported as `0`, which the record's own docs call a system that
      // admitted nothing rather than an unknown.
      retrieved: retrievedContexts[i] ?? [],
      // `!` for the same reason as `featureCorrect[i]` above: this arm is handed an
      // `AblationResult` by the chain it called itself, and the capture pushes one entry
      // per question. `null` flows through and is not a defect -- it is the system saying
      // it has no accessor for the offer, which the record then omits.
      admitted: admittedEvidence[i]!,
      promptChars: promptEvidenceChars[i] ?? null,
      // §13.231. The other term of the only subtraction that decomposes a prompt. `promptChars` is
      // the evidence the builder printed; this is the text it printed it into. Both are free here --
      // the prompt was already captured for the digest one line down, and a length is not a second
      // capture -- and without it the overhead is only bounded by `maxPromptChars`, which is how
      // §13.230.2 came to attribute 19% of a prompt to a 339-character instruction block.
      deliveredPromptChars:
        promptTexts[i] === null || promptTexts[i] === undefined ? null : promptTexts[i]!.length,
      // `§13.168.8`. The fingerprint of the bytes this question's reader was sent, so a
      // reader of two artifacts can tell four repetitions from four prompts. `null` when
      // the system exposes no prompt, which the record renders as absent rather than as
      // the digest of an empty string.
      promptDigest: promptDigest(promptTexts[i] ?? null),
      // The within-run half: how many different prompts this question cost. `undefined` at one pass,
      // which the record renders as absent rather than as the constant it would otherwise print.
      promptVariants: promptVariantCounts?.[i] ?? null,
      // The path and the window's role composition, carried per question. Both reach the record as
      // **absent** when the system reports `null`, so a reader of the artifact can tell an unreported route
      // from a flat one and an uninjected classifier from a window of unreadable turns.
      route: routes[i] ?? null,
      roleCensus: roleCensuses[i] ?? null,
      // `null` is "nothing to say about a retrieval", which the record renders as an absent field. It reaches
      // here from two states -- no accessor, and a payload that failed validation -- and the artifact has no
      // use for telling them apart: neither is a measurement.
      searchCensus: searchCensuses[i] ?? null,
      turnWindowCensus: turnWindowCensuses[i] ?? null,
      // §13.145.6. Two fields rather than one because a retry that fired and declined again is `attempted`
      // without `answered`, and that half is what says the mechanism ran rather than which way it went.
      ...traceOf(recoveryTrace, question.question, auditTrace, supersessionTrace),
      // Measured here rather than inside `buildQuestionRecords`, because the
      // measurement needs the **pre-bound** context and this is the last place it
      // exists: the record's `turns` are what the bound left. Computing it a hop later
      // would make coverage fall whenever the writability guard bit, which would make
      // two runs incomparable for a reason that is not about the system.
      //
      // The units are the accessor's own turns since §13.16.6, so this is a membership
      // test between two applications of `turnText` rather than a search through a
      // rendered string -- the gold turn either is one of the carried turns or is not.
      // The third count, when a ranking was consulted: how much of this question's gold
      // the ranking offered at all. `total - pool` is the ranking's miss, `pool - carried`
      // is the budget's -- while the delivery comes from the pool. Since §13.68's per-turn
      // cap the window can be wider than the pool, so `carried` can exceed `pool` and the
      // three counts become marginals rather than a partition (§13.214). §13.61.7 is what
      // six runs could not say without them.
      ...accountOf(question, retrievedContexts[i] ?? [], poolForAt(i), rolePolicy),
    })),
    featureConfig,
    ablation.featureCorrect,
    evidenceBound,
  );
}

/**
 * Read the feature system's abstention census, if it exposes one.
 *
 * ## What it counts, which used to be one route
 *
 * The census covers every route that can decline. It used to cover only
 * `answerAbstention` -- which `runBenchmark` dispatches for `capability === 'ABS'`
 * alone -- so the arm's sustained loss (MR and TR) never entered it. §13 measured
 * MR `13 -> 0` and TR `16 -> 0` with `b-f+ = 0` on every capability, and no field
 * in the artifact could say which route those declines came from: `turns` is `[]`
 * by design and `rawOutput` carries the text but not the decision. Widening the
 * counter is what makes the retrieval hypothesis testable.
 *
 * `threshold` remains reachable on the abstention route only, because
 * `#retrievalAdmitted` is called from `answerAbstention` and nowhere else. The
 * four-key shape is unchanged, so this reader and every artifact already written
 * keep working; what changed is which declines the four keys are counting.
 *
 * ## Why this is a structural read rather than a member of `MemorySystem`
 *
 * `MemorySystem` is the benchmark's *injection* contract: `{ name, answer }` plus
 * optional routing members. It is deliberately wider than any single system, and
 * `memory-system-conformance.test.ts` verifies that a bare `{ name, answer }`
 * object receives every question. Adding a census to it would make every system
 * -- including test doubles and the reference pipeline -- responsible for a field
 * only a value-gated system can fill, and the conformant minimum would stop being
 * conformant.
 *
 * So the census is read as an optional capability, the same way the router reads
 * `answerSessions`. The validation is not decorative: a system could expose the
 * name with a malformed value, and `{ ...payload }` would then put nonsense in the
 * artifact. A field that is present but wrong is worse than one that is absent,
 * because it is indistinguishable from a real reading -- so anything that is not
 * four finite non-negative integers is treated as absent rather than reported.
 */
/**
 * One instance's vote verdicts, or `null` when it has no vote census to report.
 *
 * ## Why this is an optional capability rather than a `MemorySystem` member
 *
 * The same reason `abstentionReasonsOf` gives: the contract is wider than any single system, and
 * adding a vote census to it would make every test double and the reference pipeline responsible for
 * a field only a voting system can fill. The reference pipeline never votes, and a shared type that
 * said it did would be a lie the conformance suite could not see.
 *
 * ## Why a malformed value is discarded rather than reported
 *
 * A field that is present but wrong is worse than an absent one: the artifact would show a vote
 * census that no mechanism produced, and a reader could not tell it from a real reading. Anything
 * that is not three finite non-negative integers is treated as absent.
 *
 * ## Why `null` and not `{}` for "all zeros" here
 *
 * Because under a pool a worker that took no votes is the **normal** case, and the zero rule
 * belongs to the total rather than to a part. `voteCountsAcross` applies it once, after summing;
 * applying it here would discard a worker that had nothing to vote on and then add up the rest.
 */
function voteVerdictsOf(
  system: MemorySystem,
): { unanimous: number; majority: number; split: number } | null {
  const candidate = (system as { voteCounts?: unknown }).voteCounts;
  if (typeof candidate !== 'function') return null;

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    // A throwing accessor is a broken optional capability, not a failed run.
    return null;
  }

  if (payload === null || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const keys = ['unanimous', 'majority', 'split'] as const;
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  }
  return {
    unanimous: record.unanimous as number,
    majority: record.majority as number,
    split: record.split as number,
  };
}

/**
 * The instances a census has to be read over: every one this run answered through.
 *
 * ## Why the guard throws instead of falling back to `feature`
 *
 * A pool that cannot name the instance the arm was handed is a pool built from different factories than
 * the arm's, and the only two possible behaviours there are both wrong: reading `feature` alone
 * reproduces the defect, and reading the pool alone silently drops worker 0's share. The arm refuses.
 *
 * ## Why `feature` is compared by identity and can be
 *
 * `runCortexMemoryArm`'s `feature` parameter is the caller's object, not a wrapper: the tracers this
 * function builds (`traceUsage`, `traceReviewMechanisms`) are constructed below and handed to the
 * ablation, so the census read keeps using the instance the caller passed -- which is exactly the
 * object `createAblationPool({ first: { feature } })` puts at index 0.
 */
/**
 * A pool whose instances are wrapped for the per-side spend split.
 *
 * ## The defect this fixes (§13.259)
 *
 * `traceUsage` wraps the two systems passed to `runCortexMemoryArm` positionally -- and under a
 * pool the ablation answers through `pool.baselineFor(worker)` / `pool.featureFor(worker)`, so
 * those two wrappers are **never called**. Both sides then read zero calls, and
 * `attachUsageBySide` drops the field when the sides sum to zero, which is why the loss was
 * invisible: `41546569106` (no pool, `workers` unset) carried `usageBySide`; `41970746908` and
 * `41990597116` (four workers) do not, and all three are complete 500-question runs of the same
 * arm.
 *
 * ## Why the enumeration passes through untouched
 *
 * `featureInstances()` is what `censusSourcesOf` reads to fold the arm's censuses across workers,
 * and it compares the caller's `feature` **by identity**. The wrapper delegates every call to the
 * instance it wraps, so the instance still accumulates its own per-question state and the census
 * path is unaffected; only the object that answers has changed.
 *
 * ## Why the memo is per worker
 *
 * `createAblationPool` memoises one instance per worker, so a factory that returned a fresh
 * wrapper each call would make instance identity a function of (worker, pass) -- the second half
 * of the defect that function documents. The map here restores that guarantee one layer out.
 */
function tracedPool(
  pool: AblationPool,
  ledger: Record<UsageSide, UsageTally>,
  auditTrace?: Map<string, AuditMechanismTrace>,
  supersessionTrace?: Map<string, SupersessionTrace>,
): AblationPool {
  const wrapped: Record<UsageSide, Map<number, MemorySystem>> = {
    baseline: new Map<number, MemorySystem>(),
    feature: new Map<number, MemorySystem>(),
  };
  const once = (side: UsageSide, worker: number, build: () => MemorySystem): MemorySystem => {
    const existing = wrapped[side].get(worker);
    if (existing !== undefined) return existing;
    const spent = traceUsage(build(), side, ledger);
    // The audit trace rides on the same per-worker object, and only on the feature side: the baseline is the
    // reference pipeline, which carries no `reviewPass` at all. Wrapping here rather than positionally is the
    // lesson §13.259 wrote down -- under a pool the positional wrapper is never called, so the trace would be
    // empty and the artifact would say the mechanism did not fire on any question.
    const audited =
      side === 'feature' && auditTrace !== undefined ? traceAuditPass(spent, auditTrace) : spent;
    const traced =
      side === 'feature' && supersessionTrace !== undefined
        ? traceSupersession(audited, supersessionTrace)
        : audited;
    wrapped[side].set(worker, traced);
    return traced;
  };
  return {
    workers: pool.workers,
    baselineFor: (worker) => once('baseline', worker, () => pool.baselineFor(worker)),
    featureFor: (worker) => once('feature', worker, () => pool.featureFor(worker)),
    featureInstances: () => pool.featureInstances(),
  };
}

function censusSourcesOf(feature: MemorySystem, pool: AblationPool | undefined): MemorySystem[] {
  if (pool === undefined) return [feature];
  const instances = [...pool.featureInstances()];
  if (!instances.includes(feature)) {
    throw new Error(
      'the pool does not enumerate the feature instance this arm measured, so the census could ' +
        'only be a subset of the run -- worker 0 answers through `feature`, and a sum that omits ' +
        'it understates every rate by one worker. Build the pool with createAblationPool and pass ' +
        'its `first.feature` here. See PREREGISTRATION §13.244.',
    );
  }
  return instances;
}

/**
 * The three per-question censuses, summed over every instance the run answered through.
 *
 * ## Why a partial answer is no answer
 *
 * These counts are per-instance state under a pool, so the correct total is a sum over the instances
 * that answered. The failure this function is written against is the **truncated** sum: `41773546221`
 * published a census summing to 488 against 2,000 question-answers, and 488 is worker 0's quarter.
 * A number that is a quarter of the run reads exactly like a measurement, which is why the rule here
 * is all-or-nothing -- if any instance cannot report, the field is absent, and the artifact's
 * `census-unit` check then says "no census" instead of a plausible lie.
 *
 * ## Why the zero rule is applied to the total and not per instance
 *
 * It is not: that rule belongs to the vote census (a system that took no votes), where an instance
 * with no votes is the normal case rather than a missing capability. It lives in
 * {@link voteCountsAcross}, one function down, for exactly that reason.
 */
function summedOver(
  systems: readonly MemorySystem[],
  read: (system: MemorySystem) => Record<string, number> | undefined,
): Record<string, number> | undefined {
  if (systems.length === 0) return undefined;
  const total: Record<string, number> = {};
  for (const system of systems) {
    const one = read(system);
    if (one === undefined) return undefined;
    for (const [key, value] of Object.entries(one)) {
      total[key] = (total[key] ?? 0) + value;
    }
  }
  return total;
}

function abstentionReasonsAcross(systems: readonly MemorySystem[]): {
  abstentionReasons?: AbstentionReasons;
} {
  const total = summedOver(systems, (system) => abstentionReasonsOf(system).abstentionReasons);
  if (total === undefined) return {};
  return {
    abstentionReasons: {
      empty: total.empty as number,
      threshold: total.threshold as number,
      llm: total.llm as number,
      answered: total.answered as number,
      failed: total.failed as number,
    },
  };
}

function recoveryAcross(systems: readonly MemorySystem[]): { recovery?: RecoveryCensus } {
  const total = summedOver(systems, (system) => recoveryOf(system).recovery);
  if (total === undefined) return {};
  return {
    recovery: { attempted: total.attempted as number, answered: total.answered as number },
  };
}

/**
 * What the second look reached, summed over the workers that ran it.
 *
 * A copy of `bareRetryOf`'s shape rather than a generic reader, for the reason that one is a copy of
 * `recoveryOf`'s: the payload is a shape on the **product's** public API, and a generic reader would move the
 * refusal of a malformed payload into a place no test of this module can reach. Every counter is validated,
 * because a payload with one non-integer would otherwise be summed into an artifact that looks like a
 * measurement.
 */
function readerSearchOf(
  system: MemorySystem,
): { readerSearch: Record<string, number> } | Record<string, never> {
  const candidate = (system as { readerSearchCensus?: unknown }).readerSearchCensus;
  if (typeof candidate !== 'function') return {};
  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return {};
  }
  if (payload === null || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  for (const key of READER_SEARCH_COUNTERS) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
  }
  const census: Record<string, number> = {};
  for (const key of READER_SEARCH_COUNTERS) census[key] = record[key] as number;
  return { readerSearch: census };
}

/** The counters a second-look census must carry before any of them is published. */
const READER_SEARCH_COUNTERS = [
  'attempted',
  'queries',
  'refused',
  'empty',
  'unranked',
  'promoted',
] as const;

function readerSearchAcross(systems: readonly MemorySystem[]): {
  readerSearchCounts?: {
    attempted: number;
    queries: number;
    refused: number;
    empty: number;
    unranked: number;
    promoted: number;
  };
} {
  const total = summedOver(systems, (system) => readerSearchOf(system).readerSearch);
  if (total === undefined) return {};
  return {
    readerSearchCounts: {
      attempted: total.attempted as number,
      queries: total.queries as number,
      refused: total.refused as number,
      empty: total.empty as number,
      unranked: total.unranked as number,
      promoted: total.promoted as number,
    },
  };
}

function bareRetryAcross(systems: readonly MemorySystem[]): { bareRetry?: BareRetryCensus } {
  const total = summedOver(systems, (system) => bareRetryOf(system).bareRetry);
  if (total === undefined) return {};
  return {
    bareRetry: { attempted: total.attempted as number, answered: total.answered as number },
  };
}

/** The counter fields of a self-index cost record, in the order the artifact lists them. */
const INDEX_COST_COUNTERS = [
  'indexes',
  'turns',
  'embedCalls',
  'embedTexts',
  'memoHits',
  'rerankCalls',
  'rerankDegraded',
  'rerankPairs',
  'rerankChanged',
  'rerankClipped',
  'rerankChars',
  'embedDegraded',
  'queries',
] as const;

/**
 * The record's non-count field, named here so the two guards below can read it by name.
 *
 * `rerankFailure` is a message rather than a counter -- it does not sum, it is not validated as a
 * non-negative integer, and folding it means keeping the first rather than adding. Putting it in
 * `INDEX_COST_COUNTERS` would make the loop above reject every record the product writes.
 */
const INDEX_COST_TEXT = ['rerankFailure'] as const;

/** A record with every counter at zero, which is what one instance that built no index contributes. */
type IndexCostRecord = NonNullable<MemoryArmConfig['selfIndex']>;

/**
 * Refuse an artifact whose bill contradicts its channel, rather than writing it.
 *
 * ## The two failure directions, and why only one of them is checked here
 *
 * A `none` arm that embedded anyway is the quiet one: the run's accuracy is the registered arm's, the
 * configuration says otherwise, and the dispatch that was bought to answer "does a deployment need an
 * embedder" would answer "no". The other direction -- an `injected` arm that embedded **nothing** -- is
 * not a wiring bug this project can produce: the index only exists because an embedder was handed to it,
 * and `CortexMemory.indexCost()` is written by that index. Asserting it here would refuse a legitimate
 * run whose corpus arrived empty.
 *
 * ## Why `undefined` is not a violation
 *
 * `indexCost.selfIndex` is absent when the feature side reported no index at all -- a system built
 * without one, which is every `relevanceSignal` other than `self-index`. Those runs do not claim a
 * channel either: `indexEmbedding` describes the product index, so a run with no product index has
 * nothing for the claim to be about. The check is therefore conditional on there being a bill.
 */
function assertIndexEmbeddingReached(
  config: MemoryArmConfig | undefined,
  bill: IndexCostRecord | undefined,
): void {
  if (config?.indexEmbedding !== 'none' || bill === undefined) return;
  if (bill.embedCalls === 0 && bill.embedTexts === 0) return;
  throw new Error(
    `indexEmbedding=none says the product's index received no embedder, and this run measured ` +
      `${String(bill.embedTexts)} text(s) over ${String(bill.embedCalls)} call(s) at ` +
      `${String(bill.indexes)} index(es). The two cannot both be true: either the arm's embedder ` +
      'reached `SearchIndexOptions.embed` and the run is the registered configuration, or the ' +
      'variable did not reach the constructor and the run is the lexical arm. Refusing to write an ' +
      'artifact that would publish one as the other.',
  );
}

/**
 * Refuse an artifact whose expansion never reached the ranking it was written for.
 *
 * ## The defect, stated as the two numbers that catch it
 *
 * §13.97's phrases are produced by a model **before** the index is built and reach the ranking by one of two
 * routes: `RelevanceCase.queries`, which the instrument's own indexes read, or the product's
 * `SearchIndexOptions.queryPlan`, which only a product-built index can receive. The first route existed when the
 * input was registered; the second did not, so a dispatch of `queryExpansion=llm` beside
 * `relevanceSignal=self-index` -- the registered arm since `S9` -- produced phrases, counted them in
 * `queryExpansionCounts`, and answered from the bare question. Every field of that artifact would agree with
 * itself, and its delta would be published as the expansion's verdict.
 *
 * The receipt is the product's own bill: `selfIndex.queries` is written by the index that issued the queries,
 * and `selfIndex.indexes` counts the retrievals it served. One query per index is the control. More than one is
 * the plan having acted on at least one question, which is exactly the claim the configuration makes.
 *
 * ## What it deliberately does not check
 *
 * It is not a check that the expansion *helped*, and it does not require every question to be widened: a plan
 * whose phrases all came back refused is a legitimate run whose `queries` may equal `indexes`, and
 * `empty`/`refused` is the field that says so. So the test is on `phrases > 0` -- a run whose model produced
 * nothing has nothing to reach and is judged by its accuracy, not by this assertion. The other exemption is a
 * bill with no index at all: a corpus that admitted no turns builds no index and issues no query, and refusing
 * that run would be blaming the wiring for the admission gate's outcome.
 */
function assertQueryExpansionReached(
  config: MemoryArmConfig | undefined,
  bill: IndexCostRecord | undefined,
): void {
  const counts = config?.queryExpansionCounts;
  if (counts === undefined || counts.phrases === 0 || bill === undefined) return;
  if (bill.queries > bill.indexes) return;
  throw new Error(
    `queryExpansion=llm produced ${String(counts.phrases)} phrase(s) over ` +
      `${String(counts.questions)} question(s), and the product's index issued ` +
      `${String(bill.queries)} quer${bill.queries === 1 ? 'y' : 'ies'} for ${String(bill.indexes)} ` +
      'retrieval(s) -- one query each, which is the control. The phrases reached no ranking: ' +
      '`relevanceSignal=self-index` builds its index inside the product, so it needs ' +
      '`index.queryPlan`, not `RelevanceCase.queries`. Dispatch `retrieval`, `retrieval-hybrid`, ' +
      '`retrieval-anchored` or `retrieval-session`, or pass the plan.',
  );
}

/**
 * Refuse an artifact whose second look produced queries no index answered.
 *
 * The receipt is the ratio `assertQueryExpansionReached` reads, one stage later: a question that takes a
 * second look builds **two** indexes (`#relevanceFor` once for the question, once for the query), so a run
 * that reached the stage must show more queries than indexes. A run reporting `queries > 0` with one query
 * per retrieval is a stage whose query the *reader* wrote and the *ranking* never saw -- which is exactly the
 * state `PREREGISTRATION-MULTI-STEP.md` §3.1 found the queued row in before the seam existed: a knobs table
 * entry, a price, a bar, and no call site.
 */
function assertReaderSearchReached(
  config: MemoryArmConfig | undefined,
  counts: { readonly attempted: number; readonly queries: number } | undefined,
  bill: IndexCostRecord | undefined,
): void {
  if (config?.readerSearch !== true) return;
  if (counts === undefined || counts.queries === 0) return;
  if (bill === undefined) return;
  // The floor, not the ratio. Each question the stage reached built one index, and each query it wrote built
  // exactly one more -- so a bill at or above `attempted + queries` is a bill in which every written query
  // was ranked, and a bill below it is a query the index never saw.
  //
  // **This replaces `bill.queries > bill.indexes`, which was wrong in the one direction that matters.** That
  // is the *expansion* receipt: one index, k queries, so the query count runs ahead of the index count. The
  // second look issues one query against one more index, so the two counts rise together, the strict
  // inequality is false on every correct run, and the receipt could not pass -- it would have thrown after
  // the money was spent, at the end of the 121-question dispatch it exists to police. A check that can only
  // fire on a correct run is §208.10's shape with the sign flipped.
  //
  // The bill is the **feature** side's: `censusSourcesOf` answers the instances that answer questions, so an
  // archived reference-pair run reads `indexes: 500` over 500 questions and one index each. That is what
  // makes `attempted` a lower bound on the ranking this stage can see rather than a count of one side of a
  // pair.
  //
  // A **lower** bound and not an equality, deliberately: the product may build indexes this stage knows
  // nothing about, and an equality would turn the next such mechanism into a false failure. The cost of the
  // weaker form is that a run whose stage reaches only some of its ranked questions can hide a defect here
  // -- `attempted` then under-counts the corpus, and the floor drops with it. That gap is stated rather than
  // closed, because the alternative is a gate that fails paid runs for being correct.
  const floor = counts.attempted + counts.queries;
  if (bill.indexes >= floor) return;
  throw new Error(
    `readerSearch wrote ${String(counts.queries)} quer${counts.queries === 1 ? 'y' : 'ies'} over ` +
      `${String(counts.attempted)} question(s) the stage reached, and the product's index built ` +
      `${String(bill.indexes)} -- below the ${String(floor)} that ranking ` +
      'every one of those queries requires. The second look never reached a ranking: check that the arm ' +
      'passed the switch to the product (`CortexMemory.readerSearch`), that `CORTEX_MEMORY_AB` put the ' +
      'other side on the control, and that the route resolved a signal.',
  );
}

/** The same record, writable: the accumulator this file sums into. */
type IndexCostSums = { -readonly [K in keyof IndexCostRecord]: IndexCostRecord[K] };

function emptyIndexCost(): IndexCostRecord {
  return {
    indexes: 0,
    turns: 0,
    embedCalls: 0,
    embedTexts: 0,
    memoHits: 0,
    reuse: true,
    rerankCalls: 0,
    rerankDegraded: 0,
    rerankPairs: 0,
    rerankChanged: 0,
    rerankClipped: 0,
    rerankChars: 0,
    embedDegraded: 0,
    queries: 0,
    rerankFailure: null,
  };
}

/**
 * One instance's cumulative index cost, `null` when it has no such capability.
 *
 * ## Why `undefined` from the accessor is a ZERO rather than an absence
 *
 * `CortexMemory.indexCost()` returns `undefined` when the instance never built an index, and under a
 * pool that is the normal state of a worker that drew no questions from a ranked route. Treating it as
 * "this system has no census" would discard the whole total on one idle worker -- the truncated-denominator
 * defect §14.22 records, arriving through a guard that looks like it protects the reader. The distinction
 * this function draws is therefore the one `voteVerdictsOf` draws: **no accessor** is an absence, an
 * accessor answering `undefined` is a part that contributed nothing.
 *
 * ## Why a malformed value is discarded rather than coerced
 *
 * A field that is present but wrong is worse than an absent one: the artifact would carry a cost no
 * instrument produced, and a reader could not tell it from a measurement. Anything that is not seven
 * finite non-negative integers plus a boolean is treated as absent, and so is an accessor that throws.
 */
function indexCostOf(system: MemorySystem): IndexCostRecord | null {
  const candidate = (system as { indexCost?: unknown }).indexCost;
  if (typeof candidate !== 'function') return null;

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    // A throwing accessor is a broken optional capability, not a failed run.
    return null;
  }
  if (payload === undefined) return emptyIndexCost();
  if (payload === null || typeof payload !== 'object') return null;

  const record = payload as Record<string, unknown>;
  for (const key of INDEX_COST_COUNTERS) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  }
  if (typeof record.reuse !== 'boolean') return null;
  // A message, and `null` is its zero. Checked rather than defaulted: a record whose message arrived as
  // something else is a record this file did not produce, and coercing it would put a string the product
  // never wrote into an artifact that reads as the stage's own words.
  if (
    record.rerankFailure !== null &&
    record.rerankFailure !== undefined &&
    typeof record.rerankFailure !== 'string'
  ) {
    return null;
  }
  // A counter the product reports and this list does not name would be summed over a shorter field list
  // than the run produced, and the total would understate the bill while looking exactly like a run that
  // measured less. Refused by name rather than dropped: the repair is one line here and one in
  // `emptyIndexCost`, and a failing dispatch is a cheaper way to learn that than a published number.
  const unknown = Object.keys(record).filter(
    (key) =>
      key !== 'reuse' &&
      !(INDEX_COST_COUNTERS as readonly string[]).includes(key) &&
      !(INDEX_COST_TEXT as readonly string[]).includes(key),
  );
  if (unknown.length > 0) {
    throw new Error(
      `the product reports index counter(s) this harness does not fold: ${unknown.join(', ')}. ` +
        'Add them to INDEX_COST_COUNTERS and emptyIndexCost; a bill summed over a shorter list is a ' +
        'number that looks measured and is not.',
    );
  }

  // Copied by spread rather than field by field, because a field-by-field copy is a second copy of the
  // product's record and the direction it fails in is silent: a counter the product reports and this file
  // does not name disappears between the product and the artifact, and nothing downstream can tell that
  // from a counter the product never had. `rerankChars` is the case that found it -- added to `IndexCost`,
  // absent here, and the artifact priced a population with no payload until this line changed.
  //
  // The loop above is still what refuses a malformed bill: every counter this list names must be a
  // non-negative integer, and `reuse` a boolean, before any of it is written.
  // `rerankFailure` is normalised rather than spread, because a build that predates the field omits the key
  // and an artifact whose message is `undefined` would render as a crash in `report.ts`'s inline census
  // (`undefined.slice`). `null` is the field's zero and the only spelling this file writes.
  return {
    ...(record as unknown as IndexCostRecord),
    rerankFailure: typeof record.rerankFailure === 'string' ? record.rerankFailure : null,
  };
}

/**
 * The product's own retrieval cost, summed across every feature instance and then judged.
 *
 * Two rules, in this order, for the reason {@link voteCountsAcross} has two:
 *
 * 1. **Sum over instances**, all-or-nothing on the capability. A worker that built no index contributes
 *    zeros; a worker that cannot answer the question at all makes the total unreadable.
 * 2. **Zero indexes is not a cost record.** A run that never built one did not price the stack, and
 *    `selfIndex=indexes:0` would put a mechanism on the page that never ran -- the reading §13.101.2 says
 *    these censuses exist to prevent. The rule applies to the **total** rather than to a part, because a
 *    worker with no questions is the normal case under a pool.
 *
 * `reuse` is the conjunction over the parts that built something. One index without a store makes the
 * total incomparable with a run that had one throughout, and an idle worker -- which embedded nothing --
 * must not turn a stored run into an unstored one.
 */
function indexCostAcross(systems: readonly MemorySystem[]): {
  selfIndex?: MemoryArmConfig['selfIndex'];
} {
  if (systems.length === 0) return {};
  const total: IndexCostSums = { ...emptyIndexCost() };
  let reuse = true;
  for (const system of systems) {
    const one = indexCostOf(system);
    if (one === null) return {};
    for (const key of INDEX_COST_COUNTERS) total[key] += one[key];
    // The first failure across instances, on `foldIndexCost`'s rule: an instance that failed after another
    // already had is not the one that names the cause.
    total.rerankFailure ??= one.rerankFailure;
    if (one.indexes > 0) reuse = reuse && one.reuse;
  }
  if (total.indexes === 0) return {};
  return { selfIndex: { ...total, reuse } };
}

/**
 * The counters an admission census must supply as non-negative integers.
 *
 * `min`/`max`/`mean` are checked separately because they are fractions rather than counts, and
 * `threshold` because it is the number the counts are read against.
 */
const ADMISSION_COUNTERS = ['candidates', 'admitted', 'rejected', 'distinct'] as const;

/** One instance's admission census, `null` when it has no such capability or reports nonsense. */
type AdmissionCensusRecord = NonNullable<MemoryArmConfig['admission']>;

/**
 * One instance's write-gate census, `null` when it has no such capability.
 *
 * ## Why the reconciliation is checked here and not left to the reader
 *
 * `rejected === candidates - admitted` is not an extra assertion, it is the definition: the
 * admission test is a single comparison, so a turn is admitted or it is not. A system whose
 * three counters disagree is describing a gate nobody ran, and an artifact carrying them would
 * be worse than one carrying nothing — a reader could not tell a measurement from a mistake.
 * This is the same rule `indexCostOf` applies to `reuse` and that the erasure census applies to
 * its four surfaces: a field that is present but wrong is worse than an absent one.
 *
 * ## Why a missing accessor and a zero census are different
 *
 * `admissionCensus()` returns a record with `candidates: 0` on an instance that was never shown
 * a turn, and reading that as "this system has no census" would discard the whole total on one
 * idle worker — the truncated-denominator defect §14.22 records, arriving through a guard that
 * looks like it protects the reader. No accessor is an absence; an accessor answering zero is a
 * part that contributed nothing.
 */
function admissionCensusOf(system: MemorySystem): AdmissionCensusRecord | null {
  const candidate = (system as { admissionCensus?: unknown }).admissionCensus;
  if (typeof candidate !== 'function') return null;

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    // A throwing accessor is a broken optional capability, not a failed run.
    return null;
  }
  if (payload === null || typeof payload !== 'object') return null;

  const record = payload as Record<string, unknown>;
  for (const key of ADMISSION_COUNTERS) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  }
  for (const key of ['threshold', 'min', 'max', 'mean'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null;
  }
  if (typeof record.distinctSaturated !== 'boolean') return null;

  const candidates = record.candidates as number;
  const admitted = record.admitted as number;
  const rejected = record.rejected as number;
  // One comparison, so a turn is admitted or it is not: the three counters cannot disagree
  // without the record describing a gate nobody ran. This single test also subsumes
  // `admitted > candidates` -- that shape forces `rejected` negative, which the loop above has
  // already refused -- and a second guard for it would be a branch no input can reach, which
  // the coverage ratchet reports as debt rather than as safety.
  if (rejected !== candidates - admitted) return null;

  return {
    threshold: record.threshold as number,
    candidates,
    admitted,
    rejected,
    min: record.min as number,
    max: record.max as number,
    mean: record.mean as number,
    distinct: record.distinct as number,
    distinctSaturated: record.distinctSaturated,
  };
}

/**
 * The run's write-gate census, summed across every feature instance and then judged.
 *
 * ## The three rules, in order
 *
 * 1. **Every part must report, or the field is absent.** A partial sum is a quarter of a run
 *    published as the run, which is §13.244's defect.
 * 2. **Every part must agree about the threshold.** The gate is one configuration, so two parts
 *    disagreeing means two configurations ran under one artifact — the field cannot name one
 *    number without being wrong about the other.
 * 3. **`candidates: 0` in total is not a census.** A run that admitted nothing did not measure
 *    its gate, and `rejected: 0` there would read exactly like the pass-through this field
 *    exists to disclose. Absence is the honest value, and it is distinguishable from a gate that
 *    refused everything (`candidates > 0, admitted: 0`).
 *
 * `mean` is re-weighted by each part's candidate count rather than averaged over parts: a worker
 * that drew two hundred questions and one that drew five must not contribute equally to a number
 * that describes the run. `distinct` is the maximum over parts, which is a **floor** on the run's
 * distinct count and is labelled so by `distinctSaturated` when any part hit the cap.
 */
function admissionCensusAcross(systems: readonly MemorySystem[]): {
  admission?: MemoryArmConfig['admission'];
} {
  // Every part is read before any arithmetic, so the all-or-nothing rule is one line rather
  // than a `return` buried in a loop: a partial sum is a quarter of a run published as the run,
  // which is §13.244's defect.
  const parts: AdmissionCensusRecord[] = [];
  for (const system of systems) {
    const one = admissionCensusOf(system);
    if (one === null) return {};
    parts.push(one);
  }
  // One gate ran. Two thresholds under one artifact means the field cannot name one number
  // without being wrong about the other part, so the honest value is absence.
  //
  // Expressed as a set rather than as a scan against `parts[0]`, and that is the coverage ratchet
  // talking rather than taste: the scan needs a `systems.length === 0` guard above it, and that
  // guard is unreachable through every caller this function has -- so it would be a branch no
  // test can cover, which is debt this repository's per-file gate reports as such. The set
  // answers the same question for an empty array (size 0, not 1) with no guard at all.
  const thresholds = new Set(parts.map((part) => part.threshold));
  if (thresholds.size !== 1) return {};
  const [threshold] = [...thresholds] as [number];

  // Idle workers are dropped before the fold rather than inside it: a worker that drew no
  // question reports `min: 0`, and folding that in would report a run whose values start at
  // zero when none did.
  const contributing = parts.filter((part) => part.candidates > 0);
  if (contributing.length === 0) return {};

  const candidates = contributing.reduce((total, part) => total + part.candidates, 0);
  const admitted = contributing.reduce((total, part) => total + part.admitted, 0);
  return {
    admission: {
      threshold,
      candidates,
      admitted,
      rejected: candidates - admitted,
      min: Math.min(...contributing.map((part) => part.min)),
      max: Math.max(...contributing.map((part) => part.max)),
      // Re-weighted rather than averaged over parts: a worker that drew five questions must not
      // weigh as much as one that drew two hundred.
      mean:
        contributing.reduce((total, part) => total + part.mean * part.candidates, 0) / candidates,
      // A floor on the run's distinct count, which no roll-up can compute exactly: each part
      // caps its own set, so the widest part is the closest thing to the union that stays bounded.
      distinct: Math.max(...contributing.map((part) => part.distinct)),
      distinctSaturated: contributing.some((part) => part.distinctSaturated),
    },
  };
}

/**
 * The reply-contract repair's census, summed over every instance the run answered through.
 *
 * ## Why this one flattens the payload to reuse `summedOver`
 *
 * The payload is nested by kind, and the nesting is the point: the two kinds are different sentences on disjoint
 * populations, and flattening it in the report would put the naming of the kinds in the arm. So the flattening is
 * local to the sum -- `summedOver` sees six integers and this function reassembles the two records -- and the rule it
 * carries comes for free: an instance that cannot report makes the whole field absent rather than making it a partial
 * sum, which is §13.244's defect (worker 0's quarter published as the run's).
 */
function replyRepairAcross(systems: readonly MemorySystem[]): { replyRepair?: ReplyRepairCensus } {
  const parts: ReplyRepairCensus[] = [];
  for (const system of systems) {
    const one = replyRepairOf(system).replyRepair;
    if (one === undefined) return {};
    parts.push(one);
  }
  if (parts.length === 0) return {};
  // Accumulated by hand rather than through `summedOver`, because two of the six fields are **sets**: §13.358 added
  // each kind's question list so `E3.2` could name its targets, and a summer that adds numbers would either have to
  // dispatch on the value's type or concatenate a count with a list. The populations concatenate; the counts add.
  const commitment = { attempted: 0, answered: 0, questions: [] as string[] };
  const echo = { attempted: 0, answered: 0, questions: [] as string[] };
  const shape = { attempted: 0, answered: 0, questions: [] as string[] };
  for (const one of parts) {
    commitment.attempted += one.commitment.attempted;
    commitment.answered += one.commitment.answered;
    commitment.questions.push(...one.commitment.questions);
    echo.attempted += one.echo.attempted;
    echo.answered += one.echo.answered;
    echo.questions.push(...one.echo.questions);
    shape.attempted += one.shape.attempted;
    shape.answered += one.shape.answered;
    shape.questions.push(...one.shape.questions);
  }
  return {
    replyRepair: {
      attempted: commitment.attempted + echo.attempted + shape.attempted,
      answered: commitment.answered + echo.answered + shape.answered,
      commitment,
      echo,
      shape,
    },
  };
}

/**
 * The audit census, summed over every instance the run answered through.
 *
 * Summed for the reason §13.244 gives about the other three: a pooled run answers through N instances and reading
 * the census off the feature object reads worker 0's share. The audit is the pass most exposed to that defect,
 * because it fires only on the multi-session route -- so a run at four workers would have published roughly a
 * quarter of its consultations and every reader would have compared that against the run's own call count and
 * found the two agreeing, since the call count is a process total and the census would not have been.
 */
function auditAcross(systems: readonly MemorySystem[]): { audit?: AuditCensus } {
  if (systems.length === 0) return {};
  let attempted = 0;
  let changed = 0;
  let refused: number | undefined;
  // Accumulated by hand rather than through `summedOver`, for the reason `supersessionAcross` gives about its
  // refusal record: this payload now carries one nested object, and a summer over a flat number record would
  // have to dispatch on the value's type. The three flat fields add; the authorization has to be checked.
  const authorization = {
    evaluated: 0,
    authorized: 0,
    selected: 0,
    supportHits: 0,
    ledgerRows: 0,
    tokens: 0,
  };
  let reporting = 0;
  for (const system of systems) {
    const one = auditOf(system).audit;
    // All-or-nothing, which is the rule every census in this file follows: `41773546221` published worker 0's
    // quarter of a census as if it were the run's, and a quarter reads exactly like a measurement.
    if (one === undefined) return {};
    attempted += one.attempted;
    changed += one.changed;
    if (one.refused !== undefined) refused = (refused ?? 0) + one.refused;
    if (one.authorization !== undefined) {
      reporting += 1;
      authorization.evaluated += one.authorization.evaluated;
      authorization.authorized += one.authorization.authorized;
      authorization.selected += one.authorization.selected;
      authorization.supportHits += one.authorization.supportHits;
      authorization.ledgerRows += one.authorization.ledgerRows;
      authorization.tokens += one.authorization.tokens;
    }
  }
  // A partial report is no report: one instance carrying the payload and another not is the truncated sum in
  // its subtler form, and the artifact would state a veto measured over some of the run.
  const complete = reporting === systems.length;
  // The identity is checked rather than trusted, for `supersessionAcross`'s reason: the product derives these
  // from one counter set, so they agree by construction inside an instance and across a pool -- which means a
  // disagreement is the only way a defect in this fold can become visible at all. A total that fails the check
  // is not published, because a census that cannot state its own population should not state a number.
  const sound =
    complete &&
    authorization.supportHits <= authorization.selected &&
    authorization.selected <= authorization.ledgerRows &&
    authorization.authorized <= authorization.evaluated &&
    authorization.evaluated + (refused ?? 0) === attempted;
  return {
    audit: {
      attempted,
      changed,
      ...(refused === undefined ? {} : { refused }),
      ...(sound ? { authorization } : {}),
    },
  };
}

/**
 * The supersession census: what the pass attempted, what it replaced, and every refusal by name.
 *
 * ## Why this is not `summedOver`
 *
 * `summedOver` folds a flat record of numbers, and this payload carries one nested record -- the refusal
 * reasons. Flattening them into `refusals.agrees` keys inside the same record would work and would make
 * the artifact's field names depend on the product's reason list, which is the drift `auditOf`'s
 * explicit key list refuses. So the fold is written out, and the reason list is read off the payload
 * rather than named here:
 *
 * **all-or-nothing, over the same rule as the other censuses.** A pooled run answers through N instances
 * and `41773546221` published worker 0's quarter of a census as if it were the run's -- a number that
 * reads exactly like a measurement. If any instance cannot report, the field is absent and the artifact
 * says "no census" rather than a quarter of one.
 *
 * ## Why the identity is checked here rather than trusted
 *
 * The product derives `refused` from its reasons, so `attempted = replaced + refused` is true by
 * construction inside one instance. Across a pool it is true by construction again, because both sides
 * are sums of the same instances. What is *not* implied is that a report whose numbers disagree is a
 * report this arm should publish, and a disagreeing sum is the only way a defect in the fold can become
 * visible at all. A mismatch drops the field for the reason above: an artifact that cannot state the
 * population it superseded should not state a number.
 */
function supersessionAcross(systems: readonly MemorySystem[]): {
  supersession?: {
    attempted: number;
    replaced: number;
    refused: number;
    refusals: Record<string, number>;
  };
} {
  if (systems.length === 0) return {};
  let attempted = 0;
  let replaced = 0;
  let refused = 0;
  const refusals: Record<string, number> = {};
  for (const system of systems) {
    const one = supersessionOf(system);
    if (one === undefined) return {};
    attempted += one.attempted;
    replaced += one.replaced;
    refused += one.refused;
    for (const [reason, count] of Object.entries(one.refusals)) {
      refusals[reason] = (refusals[reason] ?? 0) + count;
    }
  }
  if (attempted !== replaced + refused) return {};
  return { supersession: { attempted, replaced, refused, refusals } };
}

/**
 * Read the supersession census off one instance, or `undefined` when the instance carries no such
 * accessor -- the same three-step shape as `auditOf`, and `undefined` rather than `{}` because this
 * reader feeds a fold that has to be able to stop on the first absent instance.
 */
function supersessionOf(system: MemorySystem):
  | {
      attempted: number;
      replaced: number;
      refused: number;
      refusals: Record<string, number>;
    }
  | undefined {
  const candidate = (system as { supersessionCensus?: unknown }).supersessionCensus;
  if (typeof candidate !== 'function') return undefined;
  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return undefined;
  }
  if (payload === null || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of ['attempted', 'replaced', 'refused'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  }
  const reasons = record.refusals;
  if (reasons === null || typeof reasons !== 'object') return undefined;
  const refusals: Record<string, number> = {};
  for (const [reason, count] of Object.entries(reasons as Record<string, unknown>)) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return undefined;
    refusals[reason] = count;
  }
  return {
    attempted: record.attempted as number,
    replaced: record.replaced as number,
    refused: record.refused as number,
    refusals,
  };
}

/**
 * The semantic layer's carry census, summed over every instance the run answered through.
 *
 * ## Why the invariant is a check and not a comment
 *
 * `CortexMemory.semanticCarryCensus()`'s own docblock ends with the arithmetic that ties the two halves of this
 * record together: `stored` is a count of the entries **in hand**, so `absorbed - dropped` equals the sum of its
 * three fields. That equality is a property of the store rather than of the run, which makes it the one thing a
 * fold across workers can verify without knowing anything about the questions -- and therefore the one thing that
 * can turn a broken instrument into an absent field instead of a plausible table.
 *
 * `supersessionAcross` states the same rule one mechanism over (`attempted === replaced + refused`). Both are
 * here rather than in the product because a census is being *read*, and a reader that accepted a self-
 * contradictory record would be publishing the store's arithmetic error as the run's finding.
 *
 * ## Why `stored` is summed field by field and not carried as an object
 *
 * Because the sum is what the invariant is about. `summedOver` flattens a record of numbers, and `stored` is a
 * record of numbers one level down; passing it through the same helper is what makes the total obey the same
 * rule as the five event counts above it, rather than being a second aggregation with its own arithmetic.
 */
function semanticCarryAcross(systems: readonly MemorySystem[]): {
  semanticCarry?: SemanticCarryCensus;
} {
  // No empty-list guard, unlike `supersessionAcross`. The caller is `censusSourcesOf`, which returns either the
  // one instance the arm was handed or the pool's enumeration -- and that enumeration throws unless it includes
  // the same instance. So the list has at least one element by construction, and a guard for the empty case would
  // be a branch no run can take: the kind the coverage gate reports as dead, which is how the unreachable
  // `undefined` check in `#semanticAbsorb` was found.
  let absorbed = 0;
  let dropped = 0;
  let matched = 0;
  let served = 0;
  let withheld = 0;
  const stored: Record<string, number> = {};
  for (const system of systems) {
    const one = semanticCarryOf(system);
    if (one === undefined) return {};
    absorbed += one.absorbed;
    dropped += one.dropped;
    matched += one.matched;
    served += one.served;
    withheld += one.withheld;
    for (const [type, count] of Object.entries(one.stored)) {
      stored[type] = (stored[type] ?? 0) + count;
    }
  }
  if (absorbed - dropped !== Object.values(stored).reduce((sum, count) => sum + count, 0))
    return {};
  return {
    semanticCarry: {
      absorbed,
      dropped,
      matched,
      served,
      withheld,
      // The sums of three counts the reader has already refused to publish unless all three were present, so the
      // asserted type is the reader's own guarantee rather than a default supplied here.
      stored: {
        episodic: stored['episodic'] as number,
        procedural: stored['procedural'] as number,
        semantic: stored['semantic'] as number,
      },
    },
  };
}

/**
 * Read the carry census off one instance, or `undefined` when the instance carries no such accessor.
 *
 * The same three steps as `supersessionOf`, and `undefined` rather than `{}` for the same reason: this reader
 * feeds a fold that has to stop on the first instance that cannot report, because a sum over the instances that
 * happened to have a census is the truncated denominator `41773546221` published.
 */
function semanticCarryOf(system: MemorySystem): SemanticCarryCensus | undefined {
  const candidate = (system as { semanticCarryCensus?: unknown }).semanticCarryCensus;
  if (typeof candidate !== 'function') return undefined;
  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return undefined;
  }
  if (payload === null || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of ['absorbed', 'dropped', 'matched', 'served', 'withheld'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  }
  const stored = record['stored'];
  if (stored === null || typeof stored !== 'object') return undefined;
  // Exactly the three `MemoryType` names, each a non-negative integer. A fourth key means the build's taxonomy and
  // this reader's disagree, and a missing one means the record is describing fewer entry kinds than the store can
  // hold -- either way the census is not the shape the type declares, and a projection that filled the gap with
  // zero would publish three numbers on the strength of a record it did not understand.
  const counts = stored as Record<string, unknown>;
  for (const name of ['episodic', 'procedural', 'semantic'] as const) {
    const value = counts[name];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return undefined;
  }
  if (Object.keys(counts).length !== 3) return undefined;
  return {
    absorbed: record['absorbed'] as number,
    dropped: record['dropped'] as number,
    matched: record['matched'] as number,
    served: record['served'] as number,
    withheld: record['withheld'] as number,
    stored: {
      episodic: counts['episodic'] as number,
      procedural: counts['procedural'] as number,
      semantic: counts['semantic'] as number,
    },
  };
}

/**
 * The vote census, summed and then judged.
 *
 * The two rules are separate on purpose and in this order:
 *
 * 1. **Sum over instances**, all-or-nothing, for the reason {@link summedOver} gives.
 * 2. **A total of three zeros is not a census.** Every vote lands in exactly one of the three buckets,
 *    so their sum is the number of votes taken. Publishing `vote=0/0/0` on a control run -- which run
 *    `39641088296` did -- makes an artifact claim a mechanism that never ran, which is the reading
 *    §13.101.2 says the census exists to prevent.
 *
 * The order matters under a pool: an individual worker may legitimately take zero votes (it drew no
 * questions from the voting route), so applying rule 2 per instance would discard a worker that had
 * nothing to vote on and then sum the rest -- a truncated census again, hiding inside a guard that
 * looks like it is protecting the reader.
 */
function voteCountsAcross(systems: readonly MemorySystem[]): {
  voteCounts?: { unanimous: number; majority: number; split: number };
} {
  const total = summedOver(systems, (system) => voteVerdictsOf(system) ?? undefined);
  if (total === undefined) return {};
  const counts = {
    unanimous: total.unanimous as number,
    majority: total.majority as number,
    split: total.split as number,
  };
  if (counts.unanimous + counts.majority + counts.split === 0) return {};
  return { voteCounts: counts };
}

/**
 * The extraction pipeline's census, validated field by field and with its share recomputed.
 *
 * The three decisions `recoveryOf` makes are made here too -- a missing reader is a run without a pipeline,
 * a throwing one is a broken capability rather than a failed run, and a payload that is not the right shape
 * is discarded rather than coerced -- plus one this census needs and the others do not: `verbatimShare` is
 * **derived** from `verbatim` and `atoms` rather than copied. A share that arrived as its own field could
 * disagree with the two counts printed beside it, and a reader would then have to choose which of the three
 * was the reading.
 *
 * `null` rather than `0` when no atom was produced: `D1`'s bar is "at most 45%", which zero clears in the
 * best possible way for the worst possible reason.
 */
/**
 * Put the extraction census on a failure record, when there is a failure record to put it on.
 *
 * ## Why the arm decorates the error instead of `runAblation` writing the field
 *
 * `runAblation` is generic over systems: it knows a dataset, two sides and a scorer, and the census of one
 * system's optional stage is not one of those. Threading it through `AblationOptions` would make every caller
 * of a package-agnostic runner carry a field only one arm can produce. The arm already owns the reader and
 * already sits between the runner and the caller, so the decoration belongs here.
 *
 * ## Why it takes the partial rather than the thrown value
 *
 * The two states that reach it are both absences -- a control arm has no census, and a run that measured
 * nothing attaches no partial -- so the parameters say which absence is which. A version that took `unknown`
 * and probed it would need guards for values a `catch` can bind (a string, `null`), and every one of those
 * guards would be a branch no test could reach through this arm's own failure path.
 *
 * `extraction-arm.test.ts` drives all three states through `runCortexMemoryArm` with a system that throws,
 * so the carrier is proven wired rather than proven correct in isolation.
 */
function attachExtractionCensus(
  partial: PartialAblation | undefined,
  census: ExtractionCensusReading | undefined,
): void {
  if (partial === undefined || census === undefined) return;
  partial.extraction = census;
}

function extractionOf(reader: (() => unknown) | undefined): {
  extraction?: NonNullable<AblationReport['extraction']>;
} {
  if (reader === undefined) return {};
  let payload: unknown;
  try {
    payload = reader();
  } catch {
    return {};
  }
  if (payload === null || typeof payload !== 'object') return {};

  const record = payload as Record<string, unknown>;
  const whole = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0;
  const group = (value: unknown, keys: readonly string[]): Record<string, number> | undefined => {
    if (value === null || typeof value !== 'object') return undefined;
    const held = value as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const key of keys) {
      if (!whole(held[key])) return undefined;
      out[key] = held[key] as number;
    }
    return out;
  };

  // Which question was asked, when the pipeline said. Absent stays absent rather than becoming the triage
  // version: an artifact written before the field exists made no such claim, and a default would manufacture
  // one for it -- the rule `verbatimShare`'s `null` follows, applied to a string.
  const reported =
    typeof record.promptVersion === 'string' && record.promptVersion.trim() !== ''
      ? record.promptVersion.trim()
      : undefined;

  const counts = ['turns', 'calls', 'atoms', 'verbatim', 'withoutAtoms'] as const;
  for (const key of counts) if (!whole(record[key])) return {};
  const failed = group(record.failed, ['provider', 'malformed']);
  const refused = group(record.refused, ['empty', 'unattested']);
  const cache = group(record.cache, ['hits', 'misses', 'drifted', 'evicted']);
  if (failed === undefined || refused === undefined || cache === undefined) return {};

  const atoms = record.atoms as number;
  const verbatim = record.verbatim as number;
  const retention = record.entityRetention;
  if (retention === null || typeof retention !== 'object') return {};
  const held = retention as Record<string, unknown>;
  if (!whole(held.tokens) || !whole(held.retained)) return {};
  if (held.retained > held.tokens) return {};
  return {
    extraction: {
      ...(reported === undefined ? {} : { promptVersion: reported }),
      turns: record.turns as number,
      calls: record.calls as number,
      atoms,
      verbatim,
      // Recomputed, and `null` rather than zero when there is nothing to divide.
      verbatimShare: atoms === 0 ? null : verbatim / atoms,
      // Recomputed for the same reason, and refused when the pair cannot be a pair: `retained > tokens` is a
      // payload that disagrees with itself, which is worse than a missing field -- a share derived from it
      // would be a number nobody could reproduce.
      entityRetention: {
        tokens: held.tokens as number,
        retained: held.retained as number,
        share: held.tokens === 0 ? null : (held.retained as number) / (held.tokens as number),
      },
      withoutAtoms: record.withoutAtoms as number,
      failed: { provider: failed.provider as number, malformed: failed.malformed as number },
      refused: { empty: refused.empty as number, unattested: refused.unattested as number },
      cache: {
        hits: cache.hits as number,
        misses: cache.misses as number,
        drifted: cache.drifted as number,
        evicted: cache.evicted as number,
      },
    },
  };
}

/**
 * The receipt: the artifact may not claim an extraction the pipeline never performed, or perform one it does
 * not claim.
 *
 * The shape `assertIndexEmbeddingReached` has, and for the same reason -- a run whose label and whose bill
 * disagree is the registered arm wearing the control's name, and every other field of the artifact would
 * agree with the label. Two directions, because the two failures are different:
 *
 * - `atoms` with no pipeline is a **wiring** defect: the option reached the record and not the constructor,
 *   so the dispatch would publish the control's accuracy under the treatment's name. That is the failure
 *   `superseded-arm.test.ts` opens with, and here it would be read as "extraction does not help".
 * - A control with calls is a **dispatch** defect: the pipeline was built and the option was left at `none`,
 *   which is `PREREGISTRATION-EXTRACTION.md` §4's second row -- work moved to write time without a cheaper
 *   prompt -- reported against the wrong side of the pair.
 */
/**
 * The prompt family each `extraction` label promises. A prefix rather than the whole version, because the
 * version is bumped for a reworded question and the label is about *which question*, not which draft.
 *
 * Duplicated from `cortex-core` rather than imported, and held to it by a test: this package imports the
 * product type-only (the arm must not need the product to parse its own environment), and a `import` here
 * would be a runtime dependency from the harness to the thing it measures. `extraction-arm.test.ts` reads
 * both constants and fails if either stops starting with the prefix written here.
 */
const PROMPT_FAMILIES: Readonly<Record<string, string>> = {
  atoms: 'triage-proposer/',
  'atoms-coverage': 'extraction-proposer/',
  'atoms-alongside': 'extraction-proposer/',
};

function assertExtractionReached(
  config: MemoryArmConfig,
  extraction: AblationReport['extraction'],
): void {
  // Both atom spellings claim a pipeline: `atoms` is the admission question and `atoms-coverage` is the
  // coverage one, and which question was asked is not this receipt's business -- that it was asked at all
  // is, because a labelled arm with no pipeline publishes the control's accuracy under the treatment's name.
  const label = config.extraction;
  const claimed = label !== undefined && label !== 'none';
  if (claimed) {
    // A label this arm cannot map to a question is a label **no receipt can check**, which is the state the
    // whole field exists to prevent: the artifact would say `atoms-something` and a reader deciding whether two
    // runs are comparable would have nothing to compare. Refused rather than skipped, and the wording names
    // the labels it does know, because the reader of this message is looking at a failed run.
    const family = PROMPT_FAMILIES[label];
    if (family === undefined) {
      throw new Error(
        `the artifact says extraction=${JSON.stringify(label)} and this arm knows no question by that name: ` +
          `the labels are ${Object.keys(PROMPT_FAMILIES).join(', ')} (or \`none\`). An unrecognised label ` +
          'cannot be compared with any reading this campaign has taken.',
      );
    }
    if (extraction === undefined) {
      throw new Error(
        `the artifact claims \`extraction=${label}\` and the arm was handed no pipeline for it: the option ` +
          'reached the record and not the constructor, so both sides of this pair printed turns and the delta ' +
          'would be published under the treatment’s name. Pass `extractionCensus` from the layer that built ' +
          'the pipeline.',
      );
    }
    // The direction `V2` needed: the label names a question and the census names another.
    //
    // The harness builds the proposer and the pipeline in one function that no test can reach, so a template
    // chosen wrongly there is invisible to every gate in this repository -- the run would be filed under the
    // coverage prompt while its atoms came from the admission one, and the registration would then read the
    // admission question's −12 points as the coverage question's answer. Absent versions are allowed through:
    // an artifact written before this field exists made no claim, and refusing it would make the whole archive
    // unreadable.
    if (extraction.promptVersion !== undefined && !extraction.promptVersion.startsWith(family)) {
      throw new Error(
        `the artifact says extraction=${label} and its pipeline reports prompt ` +
          `${JSON.stringify(extraction.promptVersion)}: the label names one question and the run asked ` +
          `another, so every number here belongs to neither arm. The families are ` +
          `${Object.entries(PROMPT_FAMILIES)
            .map(([name, prefix]) => `${name} -> ${prefix}`)
            .join(', ')}.`,
      );
    }
    return;
  }
  if (extraction !== undefined && (extraction.calls > 0 || extraction.atoms > 0)) {
    throw new Error(
      `the artifact says extraction=${label ?? '<absent>'} and its pipeline made ` +
        `${extraction.calls} call(s) publishing ${extraction.atoms} atom(s): the treatment ran under the ` +
        'control’s name -- or under no name at all, which is the archive case and is refused for the same ' +
        'reason: an artifact that predates the field and carries a pipeline’s counts is two claims in one ' +
        'record, and neither can be checked against the other.',
    );
  }
}

/**
 * The recovery census, read the way `abstentionReasonsOf` reads its own.
 *
 * Same three decisions: an absent accessor is a system without the pass, a throwing one is a broken
 * optional capability rather than a failed run, and a payload that is not two non-negative integers
 * is discarded rather than coerced. The last one is what stops `NaN` from reaching a table and
 * rendering as a real observation.
 */
function recoveryOf(system: MemorySystem): { recovery?: RecoveryCensus } {
  const candidate = (system as { recoveryCensus?: unknown }).recoveryCensus;
  if (typeof candidate !== 'function') return {};

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return {};
  }

  if (payload === null || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  for (const key of ['attempted', 'answered'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
  }
  return {
    recovery: { attempted: record.attempted as number, answered: record.answered as number },
  };
}

/**
 * The bare-decline retry's tally, read the way `recoveryOf` reads its own.
 *
 * Same three decisions, for the same reasons: an absent accessor means the system does not carry the pass (which
 * the report must say by omission rather than by a zero), a throwing one is a broken optional capability rather
 * than a failed run, and a payload that is not two whole non-negative counts is discarded rather than coerced.
 */
function bareRetryOf(system: MemorySystem): { bareRetry?: BareRetryCensus } {
  const candidate = (system as { bareRetryCensus?: unknown }).bareRetryCensus;
  if (typeof candidate !== 'function') return {};

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return {};
  }

  if (payload === null || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  for (const key of ['attempted', 'answered'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
  }
  return {
    bareRetry: { attempted: record.attempted as number, answered: record.answered as number },
  };
}

/**
 * Read the reply-contract repair's census off one instance, or `{}` when it carries none.
 *
 * The same three-step shape as `bareRetryOf` and one extra step, because this payload has parts: an absent member is
 * a build without the repair, a throwing one is a broken optional capability rather than a failed run, and a payload
 * whose **kinds** are missing or malformed is discarded rather than coerced -- a total without its parts is the shape
 * `ReplyRepairCensus` exists to prevent, since a reader could then credit a conversion to a treatment that never
 * fired.
 */
function replyRepairOf(system: MemorySystem): { replyRepair?: ReplyRepairCensus } {
  const candidate = (system as { replyRepairCensus?: unknown }).replyRepairCensus;
  if (typeof candidate !== 'function') return {};

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return {};
  }

  if (payload === null || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  for (const key of ['attempted', 'answered'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
  }
  const kinds = {} as Record<
    'commitment' | 'echo' | 'shape',
    { attempted: number; answered: number; questions: string[] }
  >;
  for (const kind of ['commitment', 'echo', 'shape'] as const) {
    const part = record[kind];
    if (part === null || typeof part !== 'object') return {};
    const counts = part as Record<string, unknown>;
    for (const key of ['attempted', 'answered'] as const) {
      const value = counts[key];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
    }
    // §13.358. A build that predates the populations answers without the field, and the honest reading of that is
    // "this artifact cannot name its targets" rather than a made-up empty set -- which would read as a repair that
    // fired on nothing and licence `E3.2` on the strength of a missing array. So the whole census is refused, by
    // the same rule that refuses a malformed count.
    const questions = counts.questions;
    if (!Array.isArray(questions) || !questions.every((one) => typeof one === 'string')) return {};
    kinds[kind] = {
      attempted: counts.attempted as number,
      answered: counts.answered as number,
      questions: questions as string[],
    };
  }
  return {
    replyRepair: {
      attempted: record.attempted as number,
      answered: record.answered as number,
      commitment: kinds.commitment,
      echo: kinds.echo,
      shape: kinds.shape,
    },
  };
}

/**
 * Read the audit census off one instance, or `{}` when the instance carries no such accessor.
 *
 * The same three-step shape as its two siblings -- absent member, throwing member, malformed payload -- because a
 * reader of the artifact has to be able to tell "this build has no audit" from "the audit ran and moved nothing",
 * and a `try` that returned zeros on a fault would collapse them. A negative or fractional count is treated as
 * malformed rather than clamped: the only producer is a counter incremented by one, so a non-integer can only mean
 * the field is not the counter it claims to be.
 */
function auditOf(system: MemorySystem): { audit?: AuditCensus } {
  const candidate = (system as { auditCensus?: unknown }).auditCensus;
  if (typeof candidate !== 'function') return {};

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    return {};
  }

  if (payload === null || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  for (const key of ['attempted', 'changed'] as const) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
  }
  // `refused` is optional on the payload for the reason the field is optional in the artifact: only the
  // tally pass can refuse, so a missing value is the audit stating a fact rather than a gap. A present
  // value is held to the same rule as the two counters -- a count of registries is an integer.
  const refused = record.refused;
  if (
    refused !== undefined &&
    (typeof refused !== 'number' || !Number.isInteger(refused) || refused < 0)
  )
    return {};
  // `authorization` is optional for the same reason and is held to a stricter rule than `refused`: it is a
  // record rather than a count, so a malformed *part* is refused with the whole census. A payload whose
  // numerator arrived and whose denominator did not is the total-without-its-parts shape `ReplyRepairCensus`
  // exists to prevent -- a reader could divide by a number that was never measured.
  const raw = record.authorization;
  let authorization: AuditCensus['authorization'];
  if (raw !== undefined) {
    if (raw === null || typeof raw !== 'object') return {};
    const parts = raw as Record<string, unknown>;
    const keys = [
      'evaluated',
      'authorized',
      'selected',
      'supportHits',
      'ledgerRows',
      'tokens',
    ] as const;
    for (const key of keys) {
      const value = parts[key];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
    }
    authorization = {
      evaluated: parts.evaluated as number,
      authorized: parts.authorized as number,
      selected: parts.selected as number,
      supportHits: parts.supportHits as number,
      ledgerRows: parts.ledgerRows as number,
      tokens: parts.tokens as number,
    };
  }
  return {
    audit: {
      attempted: record.attempted as number,
      changed: record.changed as number,
      ...(refused === undefined ? {} : { refused: refused as number }),
      ...(authorization === undefined ? {} : { authorization }),
    },
  };
}

function abstentionReasonsOf(system: MemorySystem): { abstentionReasons?: AbstentionReasons } {
  const candidate = (system as { abstentionReasons?: unknown }).abstentionReasons;
  if (typeof candidate !== 'function') return {};

  let payload: unknown;
  try {
    payload = (candidate as () => unknown).call(system);
  } catch {
    // A throwing accessor is a broken optional capability, not a failed run. The
    // endpoint is already measured by this point, so discarding the census is the
    // right trade against discarding the arm.
    return {};
  }

  if (payload === null || typeof payload !== 'object') return {};
  const record = payload as Record<string, unknown>;
  const keys = ['empty', 'threshold', 'llm', 'answered'] as const;
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return {};
  }
  // `failed` is validated when reported and defaulted to `0` when absent, which is how a
  // `MemorySystem` written against the four-key census stays gradable. Defaulting cannot hide a
  // throw: the harness still records the question as answered/unanswered in its own roster, so a
  // throw on such a host leaves `sum(abstentionReasons) < questionCount x runs` and the
  // `census-unit` audit still fails. The product reports all five keys.
  const failed = record.failed;
  if (
    failed !== undefined &&
    (typeof failed !== 'number' || !Number.isInteger(failed) || failed < 0)
  ) {
    return {};
  }
  return {
    abstentionReasons: {
      empty: record.empty as number,
      threshold: record.threshold as number,
      llm: record.llm as number,
      answered: record.answered as number,
      failed: (failed ?? 0) as number,
    },
  };
}
