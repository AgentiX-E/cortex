/**
 * A natural-language retrieval-augmented QA memory system for LongMemEval-style
 * benchmarks. It retrieves the most relevant conversational turns by embedding
 * similarity, generates an answer with an LLM grounded in the retrieved context,
 * and abstains either when retrieval confidence is too low or when the LLM
 * reports the answer is absent from the context.
 *
 * Retrieval and embedding are delegated to the shared `retrieval.ts` module so
 * the system and the diagnostics harness use identical logic.
 

 *
 * ## Module-private exports
 *
 * Some declarations below are deliberately not exported. They are used only inside
 * this file, appear in no package barrel, and are referenced by no test or tool —
 * so `export` would advertise a consumer that does not exist. The `export-census`
 * tool reports them as `referenced-locally`, and
 * `packages/cortex-eval/src/__tests__/export-surface.test.ts` pins the set from both
 * sides. Restoring an `export` is a deliberate act: add it when a real caller
 * appears, not in advance of one.
*/
import type { EmbeddingModel, JsonSchema, LLM } from '@agentix-e/cortex-core';
import { fuseRerank, type RerankScoreFn } from '@agentix-e/cortex-core';
import type { Answer, SessionAwareMemorySystem } from './types.js';
import {
  CANDIDATE_DISCRIMINATION_INSTRUCTION,
  discriminateContext,
  renderDiscriminatedContext,
  retrievalCandidateSides,
  type TurnLike,
} from './candidate-context.js';
import {
  expandContextWindowBounded,
  expandContextWindowBySession,
  reciprocalRankFusion,
  retrieveByQueries,
  retrieveSessionsByTurns,
  retrieveTopKByQueries,
  retrieveTopKByQueriesHybrid,
  retrieveTopKSessions,
  type RetrievalHit,
  type SessionHit,
} from './retrieval.js';
import {
  classifyTemporalQuestion,
  computeTemporalAnswer,
  elapsedDays,
  normalizeDate,
  resolveTimeRange,
  TIME_WINDOW_ANNOTATION_HORIZON_DAYS,
  type TemporalEngineOptions,
  type TemporalEvent,
  type TemporalKind,
  type TimeRange,
} from './temporal-engine.js';
import {
  classifyKnowledgeUpdateQualifier,
  currentObject,
  previousObject,
  type ExtractedFact,
} from './fact-store.js';

export { clearEmbeddingCache } from './retrieval.js';

export type AbstainReason = 'empty' | 'threshold' | 'llm' | 'answered';

export type DecisionTrace = {
  question: string;
  top1Score: number;
  abstained: boolean;
  reason: AbstainReason;
  /** Context actually injected into the LLM (empty when abstained pre-LLM). */
  retrieved?: string;
  /** Raw LLM response (undefined when the LLM was not called). */
  llmRaw?: string;
  /** Final answer returned to the benchmark. */
  answer?: Answer;
  /** Query-expansion phrases used for targeted recall (single-session and MR). */
  expansionQueries?: string[];
  /**
   * Whether the bare-abstention retry was ARMED for this call, and whether it
   * actually FIRED. Recorded because the retry's entire effect lives in the gap
   * between those two: a run where `retryArmed` is true and `retryFired` is
   * false everywhere has measured nothing, and a delta of 0.00 pp from it is
   * indistinguishable from a run where the mechanism was never wired in. The
   * ablation report aggregates the two counts into a fire rate for exactly this
   * reason — the fire count is a more sensitive diagnostic than Δaccuracy,
   * because at small R the accuracy signal is dominated by model-side noise.
   */
  retryArmed?: boolean;
  retryFired?: boolean;
  /**
   * Whether the candidate-cluster labels were actually applied to `retrieved`.
   *
   * `CANDIDATE_ANNOTATION_VERSION` claims that two contexts rendered by different
   * annotation revisions are indistinguishable, and that claim needs this boolean
   * to be checkable: an unlabelled context looks the same whether the annotation
   * was off for the arm or declined for this question.
   *
   * Per question, not per run, because the annotation declines per question --
   * fewer than two sides or no clusters means no labels, and that is a property of
   * the retrieval, not of the arm. A run-level flag would assert the annotation
   * was applied to questions it silently skipped.
   */
  candidateAnnotationApplied?: boolean;
};

export type NaturalLanguageMemorySystemOptions = {
  embedding: EmbeddingModel;
  llm: LLM;
  /** Number of retrieved turns passed to the LLM (default 15). */
  topK?: number;
  /** Number of retrieved sessions passed to the LLM in session mode (default 10). */
  sessionTopK?: number;
  /** Number of neighbouring turns to include around each turn hit (default 1). */
  contextRadius?: number;
  /**
   * Hard cap on the number of turns admitted into a single-session prompt
   * (default 45, equal to `topK * (1 + 2 * contextRadius)`). It bounds the
   * session-coherent admission path, which completes a hit's session before
   * spending the remainder on neighbours.
   */
  admissionBudget?: number;
  /**
   * How the single-session path expands its hits into a prompt.
   *
   * `session` (default) admits a hit's whole session before spending budget on
   * `contextRadius` neighbours, which is what a question with a located answer
   * wants: the answer's surrounding turns carry the qualifier that disambiguates
   * it.
   *
   * `hits` admits each hit with its `contextRadius` neighbours but WITHOUT
   * session completion, and caps the total at `abstentionAdmissionBudget`. It
   * exists for the abstention path, where the expected answer is that NO
   * evidence exists, so there is no session to complete and completion can only
   * append turns that compete with the abstention.
   *
   * This mode is what recovered the abstention block. Session completion
   * (`4955d8e`) left the abstention prompts with a 37,224-char mean and 23 of 30
   * above 32k characters, where the model answers a near-miss instead of
   * abstaining; the ceiling took those to 25,410 and 0 of 30, and accuracy from
   * 24/30 to 29/30 (5 gained, 0 lost, all flips on questions the ceiling bound).
   *
   * Note the unit: the ceiling counts TURNS, so it bounds size only indirectly,
   * via `maxTurnChars`. It happens to be sufficient here. A character budget
   * would be the direct expression of the same constraint -- see
   * `expandContextWindowBounded`. See analysis/verdicts/p24-cap-verdict.md.
   *
   * The abstention path is the only one that overrides this, and it does so per
   * call rather than by constructing a second system, because constructing one
   * would also reset the query-expansion and answer caches and make the path
   * incomparable to the others.
   */
  admissionMode?: 'session' | 'hits';
  /**
   * Turn ceiling for the `hits` admission mode (default 30). Load-bearing -- see
   * `admissionMode` for the measurement -- but note that the count bounds prompt
   * size only indirectly, through `maxTurnChars`.
   */
  abstentionAdmissionBudget?: number;
  /**
   * Include the entity-identity sentence in the abstention prompt (default true).
   * Exists to separate that sentence from the admission cap, which shipped in the
   * same commit; see `buildConservativeQaPrompt`. Only an experiment should set it.
   */
  entityIdentityClause?: boolean;
  /**
   * Add the candidate-discrimination instruction to the QA prompt (default false).
   *
   * Roadmap measure B7. Placed on the system rather than only on the prompt
   * builder because that was the gap: the option existed on `QaPromptOptions`
   * and nothing on this class ever passed it, so no configuration of this system
   * could turn the instruction on. `respondWith` reads it from here.
   *
   * Off by default, and it must stay off in every arm that is not measuring it:
   * the instruction is only meaningful when the context carries the cluster
   * labels `renderDiscriminatedContext` adds, and an instruction about labels
   * that are not present is text the model has to read and discard.
   */
  candidateDiscrimination?: boolean;
  /**
   * Supply the QA path with the ANNOTATED context, using candidate sides derived
   * from the retrieval result rather than from the ground truth.
   *
   * Roadmap measure B7, and the producer the feature has been missing. It is not
   * a switch that changes the prompt text; it is the missing half of the pair,
   * because `renderDiscriminatedContext` is the only thing that writes
   * ` [candidateCluster: N]` into a turn and nothing in production has ever
   * called it. With `candidateDiscrimination` on and this off, the reader is told
   * to choose between labelled candidates while the context carries no labels.
   *
   * Off by default, and the default must stay off: an A/B that is not measuring
   * this must not have its context rewritten, and the annotation is a claim about
   * which turns discuss which candidate -- a claim that has to be earned per
   * question, not applied globally.
   *
   * Deliberately NOT a `groundTruth` field. The sides come from the retrieved
   * turns and, when the baseline has one, its answer; both are things the system
   * already has at inference time. A ground-truth input would make every arm that
   * set it measure a system no deployment can reproduce, because at inference
   * time the truth is exactly what is unknown -- that is why the question is
   * being asked. See docs/16.3 and 16.6.3.
   */
  retrievalSides?: boolean;
  /** Per-session character budget when aggregating sessions (default 2000). */
  maxSessionChars?: number;
  /** Per-turn character budget for the single-session path (default 2000). */
  maxTurnChars?: number;
  /** Total character budget for the injected multi-session evidence (default 20000). */
  maxAggregationChars?: number;
  /** When true, expand the question into concrete phrases before MR recall (default true). */
  enableQueryExpansion?: boolean;
  /**
   * Shared cache for query-expansion results, keyed by `<builder>:<question>`.
   * The benchmark runs several systems (baseline vs feature, ablation variants)
   * over the SAME questions, so expansion is deterministic at temperature 0 and
   * can be reused across those instances instead of re-calling the LLM per
   * system. Injected (rather than module-global) so tests stay isolated.
   */
  queryExpansionCache?: Map<string, string[]>;
  /**
   * Shared cache for raw QA answers, keyed by the full prompt. The benchmark
   * runs a baseline and a feature system over the SAME questions with the SAME
   * prompt builder, abstain token, and retrieved context (abstention does not
   * change the prompt), so every question the feature system actually answers
   * produces a byte-identical LLM call to the baseline's. At temperature 0 that
   * call is deterministic, so the feature system can reuse the baseline's raw
   * answer instead of re-billing the LLM. Injected (not module-global) so tests
   * stay isolated and the cache lifetime stays under caller control.
   */
  answerCache?: Map<string, string>;
  /**
   * Shared cache for raw STRUCTURED LLM results, keyed by the full prompt and
   * the schema.
   *
   * This is a separate cache from `answerCache` because `completeStructured` is
   * a separate LLM entry point, and caching it by the same map would be a type
   * error — but the reason it needs its own cache is the same reason
   * `answerCache` exists at all. The endpoint is not reproducible across calls
   * even at `temperature=0`, so two arms that issue a byte-identical structured
   * prompt must not each send it.
   *
   * The structured path was missed when `answerCache` was introduced. Measured on
   * the main benchmark in `34586809021`: with the answer cache shared and no
   * structured cache, a single KU extraction prompt was sent **6 times** across
   * the run's arms, and each re-send could return different JSON because the
   * endpoint is not reproducible. Capabilities that answer only via `complete`
   * were exactly paired (IE 0/0 and MR 0/0 over 271 questions), which is what
   * isolated this entry point as the remaining source.
   *
   * Keyed by prompt AND schema, because the provider is handed the schema inline
   * and two different schemas over the same prompt are different requests.
   */
  structuredCache?: Map<string, unknown>;
  /** Top sessions recalled per expansion phrase (default 3). */
  queryExpansionTopKPerQuery?: number;
  /**
   * Extra sessions the turn-level recall channel may ADD to the multi-session
   * (MR) result; 0 disables the channel (default 3).
   *
   * A session is normally represented by the mean of its turn vectors, so a
   * short evidence turn buried in a long session is diluted out of the top-k.
   * The turn channel scores turns individually and admits the best sessions it
   * found that the centroid channel did not. See `retrieveSessionsByTurns`.
   */
  turnRecallSessions?: number;
  /**
   * Cross-encoder reranking stage (roadmap measure B1). When supplied, the
   * fused recall pool is re-scored jointly against the question and reordered
   * beneath a protected head. Left undefined, retrieval is bit-identical to the
   * pre-reranker pipeline, which is what makes the ablation arms comparable.
   *
   * The head size is `rerankProtectedHead`, and it exists because the
   * abstention signal is read from the top of the hit list. See the
   * `rerankProtectedHead` docs for the regression that made this necessary.
   */
  reranker?: RerankScoreFn | undefined;
  /**
   * Width of the candidate pool the reranker is allowed to choose from. Defaults
   * to `topK`, which is the honest default but the weakest possible one.
   *
   * This is the measure that decides whether reranking can do anything at all.
   * `retrieveTopKByQueries` fuses by reciprocal rank and then **truncates to
   * `topK` internally**, so by the time the reranker runs, everything outside
   * the initial top-K has already been discarded. With `rerankCandidatePool ===
   * topK` the reranker can only permute `topK` survivors: it cannot promote
   * evidence that cosine ranked 20th. Every published system that reranks
   * retrieves a WIDE pool first (typically 3-10x the final context width) and
   * lets the cross-encoder do the narrowing, because the bi-encoder's recall@k
   * is far better than its precision@k.
   *
   * Uses 2000-char truncation and the same per-query fan-out as the graded path,
   * so widening the pool changes only the width, not the query set.
   */
  rerankCandidatePool?: number;
  /**
   * Number of leading hits pinned above the reranked region, so the reranker
   * can reorder the tail without moving the abstention signal.
   *
   * This is not decoration. When RRF was integrated it re-ordered hits while
   * the abstention confidence was still read from `hits[0].score`, and IE fell
   * from 95.0% to 87.5% — a ~7.5pp loss with no change in evidence. Any stage
   * that reorders the list has the same failure available, so a reranker
   * reorders only what the abstention path does not read. Defaults to 0 (the
   * whole list is reranked) because the abstention signal now comes from
   * `maxHitScore`, which is order-independent; a caller may still pin a prefix
   * to hold the first-hit evidence stable for other readers.
   */
  rerankProtectedHead?: number;
  /**
   * Turns retrieved per query by the turn-level recall channel (default 50).
   *
   * A search scores every indexed turn regardless of this number — it only caps
   * how many are returned — so a deeper search is free. Depth matters because
   * the already-retrieved sessions' turns occupy the very top of the ranking; a
   * shallow search would return only sessions already in hand, leaving the
   * channel nothing to add.
   */
  turnRecallTurnsPerQuery?: number;
  /** Abstain before calling the LLM when the best similarity is below this value. */
  abstainThreshold?: number;
  /**
   * Similarity threshold for the multi-session (MR) path only. Defaults to
   * undefined, which disables threshold abstention on the session path: a
   * multi-session answer aggregates evidence across sessions, so the top-1
   * session similarity is a poor abstention signal and would discard answerable
   * questions. The LLM's own `abstainToken` response remains the session path's
   * abstention mechanism.
   */
  sessionAbstainThreshold?: number;
  /** The LLM's abstention marker (default UNANSWERABLE). */
  abstainToken?: string;
  /** When false, the system never abstains (baseline behavior); default true. */
  enableAbstention?: boolean;
  /**
   * When true (default), temporal questions are answered through the
   * deterministic temporal engine first: the LLM extracts event dates and the
   * elapsed-time / interval / ordering arithmetic is computed exactly. When
   * false, every temporal question falls back to the LLM date-reading prompt, so
   * an ablation can isolate the deterministic engine's contribution.
   */
  enableDeterministicTemporal?: boolean;
  /**
   * When true (default), knowledge-update questions with a previous/current time
   * qualifier are answered through a bitemporal path first: the LLM extracts the
   * subject's (object, date) history and exact date order picks the current vs
   * previous value. When false, every such question falls back to the CoT prompt,
   * so an ablation can isolate the bitemporal selection's contribution.
   */
  enableBitemporalKnowledgeUpdate?: boolean;
  /**
   * When true, temporal and time-anchored questions annotate every context turn
   * with its signed distance to the question's deterministically resolved time
   * window. The annotation is a label, not a filter: the turn list is unchanged,
   * so enabling it cannot lose evidence and an ablation isolates the
   * discrimination signal. Default false: nothing new is enabled on the graded
   * path until its own ablation is green.
   */
  enableTimeWindowAnnotation?: boolean;
  /**
   * Which deterministic temporal-engine refinements are active. Defaults to the
   * engine's own defaults (refinements off), so the graded path only changes once
   * an ablation has measured the refinement.
   */
  temporalEngineOptions?: TemporalEngineOptions;
  /**
   * Prompt builder for multi-session aggregation (default buildAggregationQaPrompt).
   * Overridable so an ablation can hold abstention constant while swapping only
   * the aggregation prompt (e.g. legacy inline-counting vs CoT enumeration).
   */
  aggregationPrompt?: PromptBuilder;
  /**
   * Prompt builder for query expansion (default `buildQueryExpansionPrompt`).
   * Overridable so an ablation can hold retrieval constant while swapping only
   * the expansion instruction, which is what isolates the conjunction
   * decomposition (R4) from everything else in the pipeline.
   */
  queryExpansionPrompt?: (question: string) => string;
  /**
   * When true, an enumeration-type multi-session question gets a second pass:
   * the LLM re-examines the FIRST pass's own ledger against the same context and
   * is asked only to critique membership (items missed, an exchange collapsed
   * into one item, items that should have been excluded), then the original
   * prompt is re-asked with that critique folded in.
   *
   * The measured MR error is dominated by set membership rather than arithmetic:
   * the model already emits a numbered ledger, already folds duplicate mentions
   * correctly at Step 2, and its stated count follows its own list. What it gets
   * wrong is which items enter the list. A revision that restates the rules
   * cannot repair that, so this pass attacks the decision instead of the
   * instructions. The critique is never shown the first pass's number, because a
   * critique that is shown the answer it is meant to check agrees with it.
   *
   * Default false: it costs one extra LLM call per question and nothing is
   * enabled on the graded path until its own ablation is green.
   */
  enableAggregationCritique?: boolean;
  /**
   * How the critique forms its view of what the first pass missed (default `recall`).
   *
   * `recall` is the original pass: the model is shown its own ledger and the evidence and asked to report
   * `MISSED` / `MERGED` / `WRONG` entries. That is an **enumeration** — "tell me what is not in this list" — and
   * *Judging != Enumerating* (arXiv 2608.01000) reports that models asked to produce a complete list commit
   * silent omission: a few items and the list looks done, while the same items offered one at a time are
   * confirmed about 90% of the time.
   *
   * `per-item` removes the enumeration. Every line of the context is numbered and the model must emit exactly
   * one verdict per line — `COUNT`, `NOT-COUNT`, or `DUP-OF <n>` — so the decision is made **per candidate
   * presented to it** rather than recalled, and the two summary lines at the end are computed from that
   * verdict table instead of from memory. Coverage is checkable: a missing line number is a malformed answer,
   * which is not true of "list everything you think is missing".
   *
   * Kept as a mode rather than a replacement because the difference is the experiment. `recall` is what the
   * flag documented before this round; `per-item` is the arm the paper predicts should work better, and one run
   * of each on the same questions is what turns that prediction into a measurement.
   */
  aggregationCritiqueMode?: 'recall' | 'per-item';
  /**
   * When true (default), an answer that comes back as a BARE abstention gets
   * exactly one re-ask of the byte-identical prompt.
   *
   * The defect it targets is measured, not hypothetical: of 968 multi-session
   * decisions on LongMemEval-S, 35 returned a bare `UNANSWERABLE` with no ledger
   * and no reasoning, and 10 of the 11 affected questions are flaky — the same
   * prompt, run again, produces the correct answer. Re-asking cannot lose: it
   * only fires when the first pass already abstained, and it is accepted only
   * when the retry parses to a real answer, so an abstention (a guaranteed loss)
   * is the sole outcome it can replace.
   *
   * It applies to every answering path except the abstention path, where the
   * abstention IS the answer. The scoping is not incidental: run 34791592602
   * abstained on 15 of 127 TR and 4 of 150 IE questions, every one of them in
   * the bare form and every one of them wrong, with the labelled evidence
   * already in the prompt — 19 guaranteed losses that a multi-session-only retry
   * could not see.
   *
   * The retry is bounded at one call. A model that declines twice has made a
   * stable decision, and looping on it would burn budget without evidence of
   * recovery. It fires on the bare form only: a reasoned abstention is a verdict
   * the engine respects, so re-asking it is noise.
   */
  enableAbstentionRetry?: boolean;
  /** LLM sampling temperature; default 0 for deterministic evaluation. */
  temperature?: number;
  /** Optional callback for per-question decision tracing (diagnostic). */
  onDecision?: (trace: DecisionTrace) => void;
};

const DEFAULT_ABSTAIN_TOKEN = 'UNANSWERABLE';
const DEFAULT_TEMPERATURE = 0;
const DEFAULT_TOP_K = 15;
const DEFAULT_SESSION_TOP_K = 10;
const DEFAULT_CONTEXT_RADIUS = 1;
/**
 * Hard cap on the number of turns admitted into a single-session prompt. Kept
 * numerically equal to `topK * (1 + 2 * contextRadius)` = 15 * 3 = 45, which is
 * the exact size the previous neighbour-only rule could reach, so promoting
 * session-coherent admission does not silently resize the prompt. Admission
 * ORDER changes; the ceiling does not. Keeping the two in step is what makes an
 * A/B attribute the change to which turns are admitted rather than to how many.
 */
const DEFAULT_ADMISSION_BUDGET = 45;
/**
 * Turn ceiling for the abstention path (`admissionMode: 'hits'`). Set to
 * `topK * 2`: at the production shape (topK 15, radius 1) it keeps every hit with
 * its nearest neighbours and stops there.
 *
 * WHY 30, AND WHAT IS ACTUALLY MEASURED. The original justification was a
 * turn-count banding ("100% abstention below 45 turns, 75% between 45 and 60")
 * which was WRONG at the source: a rendered prompt cannot be split into turns,
 * because a turn's continuation lines share the session timestamp and are
 * indistinguishable from fresh headers, so two separate counters both returned
 * the count of distinct sessions. The real per-question maximum is 45 turns and
 * the 45-60 band was never populated.
 *
 * What the constant does is nonetheless load-bearing, and measurably so. The
 * quantity that separates the abstention block is prompt SIZE, and this ceiling
 * bounds it: on run `35019792901` it bound on 29 of 30 questions, taking the
 * block from a 37,224-char mean (max 49,585, 23 of 30 over 32k) to a 25,410-char
 * mean (max 31,129, 0 over 32k) -- and accuracy from 24/30 to 29/30, 5 gained
 * and 0 lost, with all 5 flips among the questions the ceiling bound and 0 among
 * those it did not.
 *
 * DO NOT READ THAT 29/30 AS THE CAP'S ALONE. Both figures come from `0b0069a`,
 * which shipped this ceiling AND the entity-identity sentence in one commit.
 * Run `35097952715` later removed the sentence with this ceiling unchanged and
 * ABS fell 29/30 -> 26/30, 3 lost and 0 gained, two of the three with an
 * identical `top1Score`. So of the 24/30 -> 29/30 recovery, +2 is this ceiling's
 * alone and +3 is the sentence's, and they act on DISJOINT question sets -- the
 * questions the ceiling recovered are untouched by the sentence, and vice versa.
 *
 * So: keep the value, distrust the stated reason. See
 * `analysis/verdicts/p24-cap-verdict.md` and
 * `analysis/verdicts/p25-clause-isolation-verdict.md`.
 */
const DEFAULT_ABSTENTION_ADMISSION_BUDGET = 30;
const DEFAULT_MAX_SESSION_CHARS = 2000;
const DEFAULT_QUERY_EXPANSION_TOP_K = 3;
const DEFAULT_MAX_TURN_CHARS = 2000;
const DEFAULT_MAX_AGGREGATION_CHARS = 20_000;
const DEFAULT_TURN_RECALL_SESSIONS = 3;
const DEFAULT_TURN_RECALL_TURNS_PER_QUERY = 50;

/** Structured output schema for the temporal event-extraction prompt. */
const TEMPORAL_EVENTS_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    events: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          date: { type: 'string' },
          turnDate: { type: 'string' },
        },
        required: ['name', 'date'],
      },
    },
  },
  required: ['events'],
};

/** Structured output schema for the bitemporal fact-extraction prompt. */
const FACTS_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    facts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          predicate: { type: 'string' },
          object: { type: 'string' },
          date: { type: 'string' },
        },
        required: ['subject', 'object', 'date'],
      },
    },
  },
  required: ['facts'],
};

type PromptBuilder = (
  question: string,
  context: string,
  abstainToken?: string,
  options?: QaPromptOptions,
) => string;
type AnswerParser = (raw: string, abstainToken?: string) => Answer;

export class NaturalLanguageMemorySystem implements SessionAwareMemorySystem {
  readonly name: string;
  private readonly options: NaturalLanguageMemorySystemOptions;
  /**
   * How the aggregation critique behaved, question by question.
   *
   * ## Why these four numbers exist
   *
   * Two end-to-end arms that differ in one prompt returned identical verdicts on all 500 questions. Three states
   * produce that and the artifact could not distinguish them: the critique never reached the model, it reached it
   * and the model reported nothing to change, or it changed the ledger and the change did not move the answer.
   * Without these counters the first two collapse into "the pass did nothing", which is the state that makes an
   * inert mechanism look like a working one.
   *
   * `eligible` is the sum of the other three by construction, and a test asserts it: a counter that can drift
   * while looking plausible is worse than no counter.
   */
  #critique: { eligible: number; fired: number; noOp: number; skipped: number } = {
    eligible: 0,
    fired: 0,
    noOp: 0,
    skipped: 0,
  };

  /** What the critique pass did. Read after a run; never reset, because a run is one system. */
  get critiqueStats(): {
    readonly eligible: number;
    readonly fired: number;
    readonly noOp: number;
    readonly skipped: number;
  } {
    return { ...this.#critique };
  }

  constructor(name: string, options: NaturalLanguageMemorySystemOptions) {
    this.name = name;
    this.options = options;
  }

  /**
   * Turn-level answering for the flattened `MemorySystem.answer` contract. The
   * question is expanded into concrete phrases first so dispersed evidence turns
   * (a specific object or event named only once in a large haystack) are recalled
   * even when the abstract question alone ranks them below unrelated distractors.
   * Retrieval is restricted to user turns because the facts live in the user's
   * statements; assistant turns are verbose generated chatter that dilutes the
   * answer signal (and for temporal questions, drown the date-bearing turns).
   */
  async answer(question: string, context: string[], sessions?: string[][]): Promise<Answer> {
    const { hits, retrieved, expansionQueries } = await this.retrieveTurns(
      question,
      context,
      false,
      buildQueryExpansionPrompt,
      false,
      sessions,
    );
    return this.respondWith(
      question,
      this.maxHitScore(hits),
      retrieved,
      buildQaPrompt,
      parseQaAnswer,
      expansionQueries,
      this.options.abstainThreshold,
      undefined,
      true,
      hits,
    );
  }

  /**
   * Temporal-reasoning answering for single-session questions. It first tries a
   * deterministic path: the LLM extracts the event(s) and copies their turn
   * dates, then the temporal engine computes the elapsed time, interval, or
   * ordering exactly. Only when that path cannot produce an answer does it fall
   * back to the LLM date-reading prompt (the previous behaviour).
   *
   * `sessions` is the session-grouped view of `context` when the caller has it.
   * It is optional and additive -- omitting it preserves the previous behaviour
   * exactly -- and it exists so admission can complete a retrieved session rather
   * than spend its budget on neighbours of unrelated hits.
   */
  async answerTemporal(
    question: string,
    context: string[],
    questionDate?: string,
    sessions?: string[][],
  ): Promise<Answer> {
    const kind = classifyTemporalQuestion(question);
    const { hits, retrieved, expansionQueries } = await this.retrieveTurns(
      question,
      context,
      false,
      buildTemporalQueryExpansionPrompt,
      true,
      sessions,
    );
    // Resolve the question's time qualifier once, deterministically, and reuse it
    // for both temporal kinds: `eventLookup` needs it to locate the anchor turn,
    // and every other kind can use it to label how far each context turn sits
    // from the window. `resolveTimeRange` reads only the question text and the
    // question date, never the dataset's injected timestamps, so the signal stays
    // dataset-agnostic.
    const engineOptions = this.options.temporalEngineOptions;
    const timeRange = questionDate
      ? (resolveTimeRange(question, questionDate, engineOptions) ?? undefined)
      : undefined;
    // The annotation is applied when the turns are rendered into the prompt, so
    // the retrieved turn list itself is never rewritten: the deterministic path
    // keeps seeing the exact text it was written against, and no intermediate
    // string format has to stay in sync with the renderer.
    const annotationWindow =
      this.options.enableTimeWindowAnnotation === true ? timeRange : undefined;
    const supportsDeterministic = kind !== 'other' && kind !== 'eventLookup';
    if (
      this.options.enableDeterministicTemporal !== false &&
      questionDate &&
      supportsDeterministic &&
      retrieved !== ''
    ) {
      const deterministic = await this.tryDeterministicTemporal(
        question,
        questionDate,
        kind,
        retrieved,
        expansionQueries,
      );
      if (deterministic !== null) {
        return deterministic;
      }
    }
    // Event-lookup questions ("What was the event two weeks ago?") ask for the
    // entity at a time anchor, not for a date computation, so they use a lookup
    // prompt instead of the date-arithmetic prompt (which would make the model
    // try to compute an elapsed time that the question never asked for).
    // The resolved window is handed to the prompt so the model locates the anchor
    // turn by date instead of converting "ago"/"last"/"next" itself (its
    // arithmetic is the error this removes).
    const temporalPrompt: PromptBuilder =
      kind === 'eventLookup'
        ? (q, c, t) =>
            buildTemporalEventLookupPrompt(q, c, questionDate, t, timeRange, annotationWindow)
        : (q, c, t) => buildTemporalQaPrompt(q, c, questionDate, t, annotationWindow);
    return this.respondWith(
      question,
      hits[0]?.score ?? 0,
      retrieved,
      temporalPrompt,
      parseQaAnswer,
      expansionQueries,
      this.options.abstainThreshold,
      undefined,
      true,
      hits,
    );
  }

  /**
   * Deterministic temporal answering: ask the LLM to report the question's
   * event(s) and their evidence-turn dates, then compute the answer with exact
   * date arithmetic. Returns `null` to signal the caller to fall back to the LLM
   * temporal prompt (e.g. when the extraction fails or is unanswerable).
   */
  private async tryDeterministicTemporal(
    question: string,
    questionDate: string,
    kind: TemporalKind,
    retrieved: string,
    expansionQueries: string[],
  ): Promise<Answer> {
    let extracted: { events?: TemporalEvent[] };
    try {
      extracted = await this.completeStructuredCached<{ events?: TemporalEvent[] }>(
        buildTemporalEventExtractionPrompt(
          question,
          retrieved,
          questionDate,
          expansionQueries,
          kind,
        ),
        TEMPORAL_EVENTS_SCHEMA,
      );
    } catch {
      // Structured extraction failed (e.g. the provider returned non-JSON);
      // fall back rather than guessing from an unparseable response.
      return null;
    }
    const events = Array.isArray(extracted?.events) ? extracted.events : [];
    const answer = computeTemporalAnswer(
      question,
      kind,
      questionDate,
      events,
      this.options.temporalEngineOptions,
    );
    if (answer === null) {
      return null;
    }
    this.emitTrace(question, 0, false, 'answered', {
      retrieved,
      answer,
      expansionQueries,
    });
    return answer;
  }

  /**
   * Single-session answering for `single-session-assistant` questions. The
   * evidence for these questions lives in an assistant turn, so retrieval runs
   * over ALL turns instead of the user-turn-only filter used by `answer`.
   */
  async answerAssistant(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    const { hits, retrieved, expansionQueries } = await this.retrieveTurns(
      question,
      context,
      true,
      buildQueryExpansionPrompt,
      false,
      sessions,
    );
    return this.respondWith(
      question,
      this.maxHitScore(hits),
      retrieved,
      buildQaPrompt,
      parseQaAnswer,
      expansionQueries,
      this.options.abstainThreshold,
      undefined,
      true,
      hits,
    );
  }

  /**
   * Single-session answering for abstention questions. Their expected answer is
   * to abstain because the context offers no answer at all, which is the
   * opposite of knowledge-update/extraction questions where the answer is
   * present and must be selected among candidates. It therefore uses the
   * conservative prompt (looser abstention wording) and retrieves over ALL turns
   * so no evidence is missed before the model decides whether to abstain.
   *
   * This is the one path that opts OUT of the bare-abstention retry. Everywhere
   * else a bare abstention is a skip the retry may repair; here the abstention
   * IS the answer — 26 of the 30 ABS questions in LongMemEval-S are correctly
   * declined, all of them in the bare form — so re-asking would spend a model
   * call to turn right answers into wrong ones.
   */
  async answerAbstention(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    const { hits, retrieved, expansionQueries } = await this.retrieveTurns(
      question,
      context,
      true,
      buildQueryExpansionPrompt,
      false,
      sessions,
      // The abstention path takes hits only, under a tighter ceiling. Its
      // expected answer is that no evidence exists, so there is no session to
      // complete and completion can only add topically-adjacent turns -- which
      // is what 4955d8e did, growing the block's mean prompt to 37,224 chars
      // with 23 of 30 above the ~32k region where the model stops abstaining.
      // This ceiling took it to 25,410 and 0 of 30. Of the resulting 24/30 ->
      // 29/30 recovery, +2 is this ceiling's alone and +3 belongs to the
      // entity-identity sentence shipped in the same commit, and the two act on
      // disjoint questions: with this ceiling held and the sentence removed,
      // run 35097952715 measured 26/30. See
      // analysis/verdicts/p25-clause-isolation-verdict.md.
      'hits',
    );
    // Bind the entity-identity option so an A/B can run the admission cap without
    // the co-shipped sentence. The signature stays `(question, context, token)`
    // so the builder remains interchangeable with every other prompt builder;
    // `abstainToken` and the option are both optional, so each is spread
    // conditionally rather than passed as `undefined`.
    //
    // The fourth parameter is forwarded rather than dropped. This closure is the
    // point where the switch was dying: it accepted three arguments, so the
    // `QaPromptOptions` `respondWith` now passes were discarded here and the
    // instruction could not appear on this path however the system was
    // configured.
    const entityIdentityClause = this.options.entityIdentityClause;
    const conservativePrompt: PromptBuilder = (q, c, token, promptOptions) => {
      // The two conditional spreads are written as bindings rather than inline
      // ternaries. Semantically identical, and it fixes two readings at once: the
      // v8 provider cannot attribute `promptOptions?.candidateDiscrimination`
      // (optional chain, one location) or a ternary sitting on the spread line, so
      // both arms of the renderer selection had read as uncovered even though the
      // `true` arm ran (instrumented: `disc=true` 4 times). Naming the values also
      // makes the prompt-option protocol visible at the point it is forwarded,
      // which is where it was previously dropped.
      const clauseOption = entityIdentityClause === undefined ? {} : { entityIdentityClause };
      const discriminationOption =
        promptOptions?.candidateDiscrimination === true ? { candidateDiscrimination: true } : {};
      return buildConservativeQaPrompt(q, c, token ?? DEFAULT_ABSTAIN_TOKEN, {
        ...clauseOption,
        ...discriminationOption,
      });
    };
    return this.respondWith(
      question,
      this.maxHitScore(hits),
      retrieved,
      conservativePrompt,
      parseQaAnswer,
      expansionQueries,
      this.options.abstainThreshold,
      undefined,
      false,
      hits,
    );
  }

  /**
   * Single-session answering for preference/recommendation questions. Their
   * expected answer is a suggestion that reflects the user's stated preferences
   * (brands, products, topics, styles), NOT a single extracted fact. The
   * extractive `answer` prompt therefore fails on them: it demands a short fact
   * phrase and abstains when none is present, even though the evidence turn was
   * retrieved. Retrieval runs over ALL turns (a preference can be restated in an
   * assistant turn) and the generative prompt asks for a concrete, specific
   * recommendation instead of a bare fact.
   */
  async answerPreference(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    const { hits, retrieved, expansionQueries } = await this.retrieveTurns(
      question,
      context,
      true,
      buildQueryExpansionPrompt,
      false,
      sessions,
    );
    return this.respondWith(
      question,
      this.maxHitScore(hits),
      retrieved,
      buildPreferencePrompt,
      parseRecommendationAnswer,
      expansionQueries,
      this.options.abstainThreshold,
      undefined,
      true,
      hits,
    );
  }

  /**
   * Single-session answering for knowledge-update questions. These ask which
   * value a time qualifier selects: "previous/before" selects the earlier value,
   * "currently/now/most recent" selects the later value, and Yes/No comparison
   * questions compare turns. The generic extractive prompt only says "choose the
   * most recent", which the model applies unreliably when both old and new values
   * are present. The dedicated prompt makes the mapping explicit so the model
   * picks the version the qualifier asks for instead of abstaining.
   */
  async answerKnowledgeUpdate(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    const { hits, retrieved, expansionQueries } = await this.retrieveTurns(
      question,
      context,
      false,
      buildQueryExpansionPrompt,
      false,
      sessions,
    );
    const qualifier = classifyKnowledgeUpdateQualifier(question);
    if (
      this.options.enableBitemporalKnowledgeUpdate !== false &&
      qualifier !== 'other' &&
      retrieved !== ''
    ) {
      const bitemporal = await this.tryBitemporalKnowledgeUpdate(
        question,
        retrieved,
        qualifier,
        expansionQueries,
      );
      if (bitemporal !== null) {
        return bitemporal;
      }
    }
    return this.respondWith(
      question,
      this.maxHitScore(hits),
      retrieved,
      buildKnowledgeUpdatePrompt,
      parseQaAnswer,
      expansionQueries,
      this.options.abstainThreshold,
      undefined,
      true,
      hits,
    );
  }

  /**
   * Bitemporal knowledge-update answering: ask the LLM to report the subject's
   * (object, date) history, then select the current or previous value by exact
   * date order. Returns `null` to fall back to the CoT prompt when the extraction
   * fails or yields too few facts for the requested qualifier.
   */
  private async tryBitemporalKnowledgeUpdate(
    question: string,
    retrieved: string,
    qualifier: 'previous' | 'current',
    expansionQueries: string[],
  ): Promise<Answer> {
    let extracted: { facts?: ExtractedFact[] };
    try {
      extracted = await this.completeStructuredCached<{ facts?: ExtractedFact[] }>(
        buildFactExtractionPrompt(question, retrieved),
        FACTS_SCHEMA,
      );
    } catch {
      return null;
    }
    const facts = Array.isArray(extracted?.facts) ? extracted.facts : [];
    const subject = facts[0]?.subject;
    if (!subject) {
      return null;
    }
    const answer =
      qualifier === 'previous' ? previousObject(facts, subject) : currentObject(facts, subject);
    if (answer === null) {
      return null;
    }
    this.emitTrace(question, 0, false, 'answered', {
      retrieved,
      answer,
      expansionQueries,
    });
    return answer;
  }

  /**
   * User-turn retrieval shared by `answer`, `answerAssistant`, and
   * `answerTemporal`. The temporal path passes an event-level expansion builder
   * because temporal questions ask WHEN an event happened, so the answer turn is
   * recalled by matching the event (verb + object), not a bare object noun that
   * also occurs in unrelated turns. `includeAssistant` selects all turns for the
   * `single-session-assistant` sub-type whose evidence is an assistant turn.
   * `enableLexicalRecall` additionally guarantees keyword-bearing turns a place
   * in the result; the temporal path enables it because its evidence turns are
   * concrete events that the question names, while embedding similarity alone
   * ranks them below semantically-close distractors.
   */
  /**
   * Apply the cross-encoder reranking stage (roadmap measure B1) to a fully
   * fused recall pool.
   *
   * Shared by both retrieval paths on purpose. The first implementation wired
   * only the session path, which left `answer()` — the path most LongMemEval
   * questions take — unreranked: the stage was implemented, reachable from one
   * caller, and silently absent from the graded path. That is the exact defect
   * class the code-vs-docs audit found in the cognitive layer, so the shared
   * helper exists to make "one path forgot to rerank" unrepresentable rather
   * than to save lines.
   *
   * Returns the input untouched when no reranker is configured, or when there is
   * nothing to reorder.
   */
  private async applyRerank<T extends { id: string; text: string; score: number }>(
    question: string,
    hits: readonly T[],
  ): Promise<T[]> {
    const reranker = this.options.reranker;
    if (reranker === undefined || hits.length === 0) {
      return [...hits];
    }
    const head = this.options.rerankProtectedHead ?? 0;
    return fuseRerank(hits.slice(0, head), hits.slice(head), question, reranker);
  }

  private async retrieveTurns(
    question: string,
    context: string[],
    includeAssistant: boolean = false,
    expansionPromptBuilder: (question: string) => string = buildQueryExpansionPrompt,
    enableLexicalRecall: boolean = false,
    sessions?: string[][],
    admissionMode: 'session' | 'hits' = 'session',
  ): Promise<{ hits: RetrievalHit[]; retrieved: string; expansionQueries: string[] }> {
    const topK = this.options.topK ?? DEFAULT_TOP_K;
    const factTurns = includeAssistant ? context : context.filter(isUserTurn);
    const searchable = (factTurns.length > 0 ? factTurns : context).map((turn) =>
      truncateText(turn, this.options.maxTurnChars ?? DEFAULT_MAX_TURN_CHARS),
    );
    // The session boundary has to be projected through the SAME filtering and
    // truncation applied to `searchable`, or the session indices would refer to a
    // different array than the one admission indexes into. Both steps are needed:
    // dropping assistant turns changes positions, and truncation changes the text
    // the identity check compares against.
    const searchableSessions = projectSessions(sessions, {
      includeAssistant,
      maxTurnChars: this.options.maxTurnChars ?? DEFAULT_MAX_TURN_CHARS,
    });
    const expansionQueries = await this.expandQuestion(question, expansionPromptBuilder);
    const queries = [question, ...expansionQueries];
    // Fetch a wider pool than we intend to admit when (and only when) a reranker
    // will narrow it. `retrieveTopKByQueries` truncates internally, so passing
    // `topK` here would leave the reranker unable to see anything outside the
    // bi-encoder's top-K -- it could permute the survivors but never rescue a
    // turn the embedding ranked just below the cut.
    const poolWidth =
      this.options.reranker === undefined
        ? topK
        : Math.max(topK, this.options.rerankCandidatePool ?? topK);
    const fused = enableLexicalRecall
      ? await retrieveTopKByQueriesHybrid(this.options.embedding, queries, searchable, poolWidth)
      : await retrieveTopKByQueries(this.options.embedding, queries, searchable, poolWidth);
    // Rerank before admission, not after: the admission window is bounded (by
    // session or by budget), so which turns survive it depends on the order. A
    // reranker applied afterwards could only shuffle turns that admission had
    // already picked, leaving the evidence it was meant to promote unadmitted.
    //
    // The reranked pool is then cut back to `topK`, so widening the pool cannot
    // widen what the answer prompt receives: the change is confined to WHICH
    // turns are admitted, which is the whole point of the measure.
    const reranked = await this.applyRerank(question, fused);
    const hits = reranked.length > topK ? reranked.slice(0, topK) : reranked;
    const retrieved =
      hits.length === 0
        ? ''
        : (this.options.admissionMode ?? admissionMode) === 'hits'
          ? // Hits plus their `contextRadius` neighbours, WITHOUT session
            // completion and under a tighter ceiling. This is the abstention
            // path: its expected answer is that no evidence exists, so there is
            // no session to complete and completion can only append turns that
            // compete with the abstention. The ceiling is what actually does the
            // work -- see `abstentionAdmissionBudget`.
            expandContextWindowBounded(
              searchable,
              hits.map((h) => h.index),
              this.options.contextRadius ?? DEFAULT_CONTEXT_RADIUS,
              this.options.abstentionAdmissionBudget ?? DEFAULT_ABSTENTION_ADMISSION_BUDGET,
            )
          : expandContextWindowBySession(
              searchable,
              hits.map((h) => h.index),
              searchableSessions,
              this.options.contextRadius ?? DEFAULT_CONTEXT_RADIUS,
              this.options.admissionBudget ?? DEFAULT_ADMISSION_BUDGET,
            );
    return { hits, retrieved, expansionQueries };
  }

  /**
   * Multi-session aggregation answering: expand the abstract question into
   * concrete retrieval phrases, recall evidence sessions for both the question
   * and each phrase, then inject their (bounded) content so the LLM can aggregate
   * evidence spread across sessions.
   */
  async answerSessions(question: string, sessions: string[][]): Promise<Answer> {
    // Multi-session questions ask about facts the user stated across sessions,
    // so assistant replies are pure noise: they dilute the session centroid and
    // the aggregation context. Filter them out before retrieval so the LLM
    // aggregates over clean user facts only.
    const factSessions = sessions.map((session) =>
      session.filter((turn) => !isAssistantTurn(turn)),
    );
    // Derivation questions differ from enumeration questions at TWO layers: the
    // answer prompt (operand identification vs item enumeration) and the query
    // expansion (operands vs activities). Classify once and route both layers
    // from the same decision so they cannot drift apart.
    const kind = classifyAggregationKind(question);
    const { hits, expansionQueries } = await this.retrieveSessionsForQuestion(
      question,
      factSessions,
      kind,
    );
    const maxChars = this.options.maxSessionChars ?? DEFAULT_MAX_SESSION_CHARS;
    const retrieved = truncateText(
      hits.map((h) => truncateSession(h.text, maxChars)).join('\n\n'),
      this.options.maxAggregationChars ?? DEFAULT_MAX_AGGREGATION_CHARS,
    );
    // A derivation question (percentage/average/difference/min-max) needs a
    // prompt that identifies operands, not one that enumerates items; the
    // enumeration framing makes the model look for items to list, find none,
    // and abstain. Only the default path routes this way — a custom
    // `aggregationPrompt` (the MR ablation) must be used verbatim.
    const promptBuilder =
      this.options.aggregationPrompt === undefined && kind === 'derivation'
        ? buildDerivationQaPrompt
        : (this.options.aggregationPrompt ?? buildAggregationQaPrompt);
    // The critique pass re-examines the first ledger's membership. It applies to
    // enumeration questions only: a derivation question has no item list whose
    // membership could be audited, and a custom `aggregationPrompt` (the MR
    // ablation) must keep using its own prompt verbatim so the ablation still
    // isolates the prompt swap it was built to measure.
    const critiqueEligible =
      this.options.enableAggregationCritique === true &&
      kind === 'enumeration' &&
      this.options.aggregationPrompt === undefined;
    // A custom `aggregationPrompt` (the MR ablation) carries its own abstention
    // contract, so this path opts out: enforcing a foreign one on top of it would
    // confound the comparison the ablation exists to make. The `enableAbstention-
    // Retry` option is applied inside `respondWith` for every path, so it is not
    // repeated here.
    const abstentionRetryAllowed = this.options.aggregationPrompt === undefined;
    return this.respondWith(
      question,
      hits[0]?.score ?? 0,
      retrieved,
      promptBuilder,
      parseAggregationAnswer,
      expansionQueries,
      this.options.sessionAbstainThreshold,
      critiqueEligible
        ? {
            critique: (raw) => this.critiqueAggregationLedger(question, retrieved, raw),
            revise: buildRevisedAggregationPrompt,
          }
        : undefined,
      abstentionRetryAllowed,
      // No turns: this path retrieves SESSIONS, not turns, so its hits carry a
      // `sessionIndex` and a joined session text rather than one turn per hit.
      // The annotation labels individual turns, and a joined session is not one,
      // so there is nothing here to label. Omitted deliberately rather than
      // adapted -- the aggregation prompt lists items rather than selecting a
      // value among competing candidates, so B7 does not apply to it either.
    );
  }

  /**
   * Ask the LLM to audit a first-pass ledger's membership, and return the
   * critique text. Returns '' when the model reports no issue, which makes the
   * revision a no-op rather than a second guess.
   */
  private async critiqueAggregationLedger(
    question: string,
    context: string,
    raw: string,
  ): Promise<string> {
    this.#critique.eligible += 1;
    const ledger = extractAggregationLedger(raw);
    if (ledger === '') {
      // Nothing to audit is counted apart from a no-op: "the model found nothing missing" and "there was
      // nothing for the model to look at" are different claims about the same pass.
      this.#critique.skipped += 1;
      return '';
    }
    const prompt =
      this.options.aggregationCritiqueMode === 'per-item'
        ? buildPerItemCritiquePrompt(question, context, ledger)
        : buildAggregationCritiquePrompt(question, context, ledger);
    const cache = this.options.answerCache;
    let critique = cache === undefined ? undefined : cache.get(prompt);
    if (critique === undefined) {
      critique = await this.options.llm.complete(prompt, {
        temperature: this.options.temperature ?? DEFAULT_TEMPERATURE,
      });
      if (cache !== undefined) {
        cache.set(prompt, critique);
      }
    }
    if (/no issue found/i.test(critique)) {
      this.#critique.noOp += 1;
      return '';
    }
    // "Nothing to add" is a no-op in either mode: it claims the list needs no supplement, which is the same claim
    // as "No issue found". Recognising it only under `per-item` counted an inert pass as a fire, and the counters
    // exist precisely to keep those two apart.
    if (/nothing (?:to add|missing)/i.test(critique)) {
      this.#critique.noOp += 1;
      return '';
    }
    this.#critique.fired += 1;
    return critique;
  }

  private async retrieveSessionsForQuestion(
    question: string,
    sessions: string[][],
    kind: AggregationKind,
  ): Promise<{ hits: SessionHit[]; expansionQueries: string[] }> {
    const sessionTopK = this.options.sessionTopK ?? DEFAULT_SESSION_TOP_K;
    const baseHits = await retrieveTopKSessions(
      this.options.embedding,
      question,
      sessions,
      sessionTopK,
    );

    // Derivation questions expand into their operands (e.g. "my age", "my
    // birthday"), not activities, so the evidence session stating the operand
    // is recalled even when its main topic is unrelated to the question.
    const expansionPrompt =
      kind === 'derivation'
        ? buildDerivationQueryExpansionPrompt
        : buildMultiSessionQueryExpansionPrompt;
    const expansionQueries = await this.expandQuestion(question, expansionPrompt);
    // The LLM expansion restates the question's own vocabulary, so a question
    // phrased with one word for a relation ("siblings") yields phrases that all
    // reuse that word — and a corpus that says "sisters"/"brother" is then
    // unreachable through every channel at once. Appending deterministic lexical
    // variants widens the query set to the wording the evidence actually uses.
    // This sits before BOTH the expansion channel and turn recall, since turn
    // recall queries with `[question, ...expansionQueries]` and would otherwise
    // inherit the same blind spot.
    const lexicalVariants = expandLexicalVariants(question);
    // The query list is the union of both sources rather than "LLM phrases plus
    // variants only if the LLM produced some": a question whose expansion came
    // back empty still deserves the lexical bridge, and with no variants at all
    // the list stays empty so the pre-existing no-expansion path is unchanged.
    const expansionQueriesAll = [...expansionQueries, ...lexicalVariants];
    const expandedHits =
      expansionQueriesAll.length > 0
        ? await retrieveByQueries(
            this.options.embedding,
            expansionQueriesAll,
            sessions,
            this.options.queryExpansionTopKPerQuery ?? DEFAULT_QUERY_EXPANSION_TOP_K,
          )
        : [];
    // Fuse the bare-question centroid channel with the expansion-phrase channel
    // by reciprocal rank: a session recalled by BOTH the question and one of its
    // expansion phrases outranks a session that wins only one channel, which the
    // previous max-score merge could not express. The centroid channel is listed
    // first so its ranking breaks ties, keeping `hits[0]` (and therefore the
    // abstention signal) stable for the common single-channel case.
    const hits = reciprocalRankFusion([baseHits, expandedHits], (hit) => hit.id);

    // Turn-level recall runs last and only ADDS sessions. Two properties make
    // this a clean, low-risk channel:
    //   1. Sessions already in hand are excluded before the cap, so the few
    //      slots this channel owns are never spent on duplicates.
    //   2. New sessions are APPENDED rather than merged by score. Turn cosines
    //      are systematically higher than centroid cosines, so re-sorting would
    //      promote an added session to hits[0] and silently move the abstention
    //      signal. Appending keeps hits[0] — and therefore abstention — exactly
    //      as the centroid channel produced it, so an A/B isolates the effect of
    //      the extra evidence instead of conflating it with a threshold shift.
    const turnRecall = this.options.turnRecallSessions ?? DEFAULT_TURN_RECALL_SESSIONS;
    if (turnRecall > 0) {
      const turnHits = await retrieveSessionsByTurns(
        this.options.embedding,
        // Turn recall gets the same widened vocabulary as the expansion channel.
        // It queries with the question plus its expansions, so without the
        // variants it would reproduce the exact blind spot the variants exist to
        // close — and it is the only channel that can reach a session whose
        // single evidence turn is diluted in its centroid.
        [question, ...expansionQueriesAll],
        sessions,
        this.options.turnRecallTurnsPerQuery ?? DEFAULT_TURN_RECALL_TURNS_PER_QUERY,
        turnRecall,
        new Set(hits.map((hit) => hit.id)),
      );
      hits.push(...turnHits);
    }

    // Reranking runs LAST, over the fully fused pool, because a reranker can
    // only reorder what it is given: running it before the turn-recall channel
    // would leave the appended sessions unranked and let a weak turn-recall hit
    // outrank a strong reranked one. Every recall channel keeps its recall role;
    // the reranker decides the order they are read in.
    const ordered = await this.applyRerank(question, hits);
    return { hits: ordered, expansionQueries };
  }

  /**
   * Expand an abstract question into concrete phrases for targeted recall. The
   * single-session, temporal, and multi-session paths all use it, but each may
   * pass a different prompt builder: object phrases for general/MR recall and
   * event phrases (verb + object) for temporal recall. Returns [] when expansion
   * is disabled or the LLM produces no phrases.
   */
  private async expandQuestion(
    question: string,
    promptBuilder: (question: string) => string = buildQueryExpansionPrompt,
  ): Promise<string[]> {
    if (this.options.enableQueryExpansion === false) {
      return [];
    }
    // The default builder means "use whatever this system is configured with",
    // so an ablation can swap the expansion instruction once instead of at every
    // call site. Recognising the default by identity is what keeps the temporal
    // paths -- which pass their own event-level builder -- unaffected.
    const builder =
      promptBuilder === buildQueryExpansionPrompt
        ? (this.options.queryExpansionPrompt ?? buildQueryExpansionPrompt)
        : promptBuilder;
    const cache = this.options.queryExpansionCache;
    // The builder name distinguishes object-level expansion (general/MR) from
    // event-level expansion (temporal), which produce different phrases for the
    // same question.
    const cacheKey = `${builder.name}:${question}`;
    const cached = cache === undefined ? undefined : cache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const expansionRaw = await this.options.llm.complete(builder(question), {
      temperature: this.options.temperature ?? DEFAULT_TEMPERATURE,
    });
    const parsed = parseQueryExpansion(expansionRaw);
    if (cache !== undefined) {
      cache.set(cacheKey, parsed);
    }
    return parsed;
  }

  /**
   * Structured LLM call routed through the shared structured cache.
   *
   * Every structured call in this class goes through here rather than calling
   * `llm.completeStructured` directly, so that two arms sharing a cache cannot
   * each send a byte-identical structured prompt. The key is the prompt plus the
   * serialized schema: the provider receives the schema inline, so the same
   * prompt under a different schema is a different request.
   *
   * Errors are NOT cached. A failed extraction falls back to another path in the
   * caller, and caching the failure would make the fallback depend on which arm
   * happened to run first.
   */
  private async completeStructuredCached<T>(prompt: string, schema: JsonSchema): Promise<T> {
    const cache = this.options.structuredCache;
    const cacheKey = `${prompt}\u0000${JSON.stringify(schema)}`;
    const cached = cache === undefined ? undefined : cache.get(cacheKey);
    if (cached !== undefined) {
      return cached as T;
    }
    const result = await this.options.llm.completeStructured<T>(prompt, schema, {
      temperature: this.options.temperature ?? DEFAULT_TEMPERATURE,
    });
    if (cache !== undefined) {
      cache.set(cacheKey, result);
    }
    return result;
  }

  /**
   * Strongest cosine among the retrieved hits. The abstention signal must be the
   * most relevant evidence turn's similarity, NOT the similarity of whichever
   * turn a fusion ordering happened to place first: reciprocal rank fusion
   * re-orders hits by multi-query agreement, so `hits[0]` can be a turn with a
   * weaker cosine than another hit, and reading its score as confidence would
   * trigger a spurious threshold abstention.
   */
  private maxHitScore(hits: readonly { score: number }[]): number {
    // Seed from the first hit, not from 0. All-negative similarity is a real
    // reading (the query is anti-parallel to every retrieved turn), and reporting
    // 0 for it makes a threshold of 0 fail to abstain on contradictory-only
    // evidence while writing a confidence into the trace that was never measured.
    // The empty case keeps returning 0: `respondWith` handles empty `retrieved`
    // separately, and no caller compares this value when there was no evidence.
    if (hits.length === 0) {
      return 0;
    }
    let max = hits[0]!.score;
    for (let index = 1; index < hits.length; index += 1) {
      const score = hits[index]!.score;
      if (score > max) {
        max = score;
      }
    }
    return max;
  }

  /**
   * Render `retrieved` with candidate-cluster labels, when the B7 producer is on
   * and the retrieval actually contains a competition.
   *
   * Returns the input BYTE-IDENTICAL otherwise, which is the load-bearing part:
   * an annotation that always fired would rewrite every prompt and turn a
   * targeted reader fix into a global one. The measurement that justifies the
   * annotation is per-question, so a question with one candidate leaves the
   * context alone.
   *
   * The sides come from the retrieval result. `answer` is not passed even when
   * the caller has one, and that is a deliberate narrowing rather than an
   * oversight: on this path the answer is what the system is ABOUT to produce, so
   * it does not exist yet. Using it would mean annotating with a value the arm
   * has not committed to, which is oracle-assisted by the back door. The
   * retrieval alone is enough -- measured, it separates a two-candidate
   * question into `cargo bike` and `racing bike` (docs/16).
   */
  /**
   * Apply the candidate-cluster labels, reporting whether they were applied.
   *
   * `CANDIDATE_ANNOTATION_VERSION` states its own contract -- "two revisions that
   * render the same context must be indistinguishable" -- and nothing carried the
   * value, so the guarantee was unverifiable by construction. The version is only
   * meaningful if a reader can tell whether the annotation was applied at all,
   * which is what the second element reports.
   *
   * Reported from the point where the decision is made, not inferred by the
   * caller. There are four ways to decline -- the switch is off, no turns, fewer
   * than two sides, no clusters -- and a caller recomputing any of them would be a
   * second copy of this logic that drifts. Same reasoning as the retry-fire
   * counter: only the fact that a mechanism RAN separates a feature that is inert
   * on a dataset from one that was never wired.
   */
  private annotateWithCandidateSides(
    retrieved: string,
    turns: readonly TurnLike[] | undefined,
  ): { context: string; applied: boolean } {
    if (this.options.retrievalSides !== true || turns === undefined || turns.length === 0) {
      return { context: retrieved, applied: false };
    }
    const sides = retrievalCandidateSides({ question: '', retrieved: turns });
    // Written as a block rather than `if (sides.length < 2) return {...};`.
    // The one-line spelling is where this branch read as uncovered: the v8
    // provider attributes a single-line `if` with a `return` as ONE location with
    // count zero, even though the arm runs -- instrumented on this very line, the
    // decline fired 4 times against 5 passes with two sides. Expanding it costs
    // three lines and makes the reading describe the code.
    if (sides.length < 2) {
      return { context: retrieved, applied: false };
    }
    // `discriminateContext` can return zero clusters, but not for a side set
    // produced by `retrievalCandidateSides` -- so the `if (clusters.length === 0)`
    // fallback that used to sit here was unreachable and has been removed.
    //
    // The two functions differ in what they are given, and the difference is
    // decisive. `retrievalCandidateSides` returns one `[modifier, sharedHead]`
    // pair per alternative, and each modifier is admitted only because it was
    // seen in some turn of the slot. Every such turn therefore mentions exactly
    // one side's modifier, so `sideForTurn` resolves it to exactly one side and
    // `clusterCandidates` emits at least one cluster. Zero clusters needs a turn
    // set where NO turn matches exactly one side -- every turn ambiguous or
    // irrelevant -- and that is excluded by the admission rule itself: the pair
    // exists because its two members were seen apart.
    //
    // Verified rather than argued: twelve adversarial corpora were run through
    // this exact pair of calls. Eight produced `sides.length >= 2` and every one
    // of those eight produced at least one cluster; the four that produced fewer
    // than two sides returned above. A hand-built side set could reach zero
    // clusters, which is why the guard looked plausible -- but nothing
    // `retrievalCandidateSides` derives can.
    const { clusters } = discriminateContext(turns, { question: '', sidesOverride: sides });
    return {
      context: renderDiscriminatedContext(retrieved, clusters, { question: '' }),
      applied: true,
    };
  }

  private async respondWith(
    question: string,
    top1Score: number,
    retrieved: string,
    promptBuilder: PromptBuilder,
    parser: AnswerParser,
    expansionQueries: string[] = [],
    abstainThreshold?: number,
    critiquePass?: {
      /** Produce the critique for a first-pass response; '' means "no issue". */
      critique: (raw: string) => Promise<string>;
      /** Fold a critique back into the original prompt for the revision pass. */
      revise: (prompt: string, critique: string) => string;
    },
    /**
     * Whether THIS PATH may re-ask a bare abstention. Defaults to on, because a
     * bare abstention is a skip rather than a verdict: the model declined to
     * read, and the retry can only replace it with a parsed answer.
     *
     * The abstention path passes `false`, and that exception is the whole
     * reason the switch exists. There the correct answer IS the abstention —
     * 26 of the 30 ABS questions are correctly declined — so re-asking would
     * spend a model call to convert right answers into wrong ones.
     */
    abstentionRetry = true,
    /**
     * The admitted turns `retrieved` was rendered from, in the order they appear
     * in it. Only the B7 annotation reads them, and it cannot use the string:
     * `retrieved` has already been through session completion and truncation, so
     * a newline in it is not a turn boundary. Passing the turns keeps the
     * annotation aligning on the same units the renderer splits on.
     *
     * Omitted by paths that do not build a turn list; the annotation then has
     * nothing to cluster and declines, which is the correct outcome rather than
     * an error.
     */
    turns?: readonly TurnLike[],
  ): Promise<Answer> {
    const abstentionEnabled = this.options.enableAbstention !== false;
    // The path permits the pass; the caller may still forbid it. `runAbstention-
    // RetryAblation` needs a control arm that cannot fire, and keeping the option
    // here rather than at each call site is what stops a new path from silently
    // escaping the ablation's control.
    const retryEnabled = abstentionRetry && this.options.enableAbstentionRetry !== false;
    if (retrieved === '') {
      const answer = abstentionEnabled ? null : 'unknown';
      this.emitTrace(question, 0, answer === null, 'empty', {
        retrieved,
        answer,
        expansionQueries,
      });
      return answer;
    }
    if (abstentionEnabled && abstainThreshold != null && top1Score < abstainThreshold) {
      this.emitTrace(question, top1Score, true, 'threshold', {
        retrieved,
        answer: null,
        expansionQueries,
      });
      return null;
    }

    // `candidateDiscrimination` is read from the system's options, not from the
    // caller. Before this, the builder was invoked with three arguments and the
    // option only existed on `QaPromptOptions`, so no system configuration could
    // reach it -- the option was present on the prompt builder and unreachable
    // from the class that calls it.
    //
    // The annotation is applied to the context BEFORE the builder sees it, and
    // only when `retrievalSides` is on. Without it the reader receives an
    // instruction to pick between labelled candidates while the context carries
    // no labels -- the instruction is then text the model must read and discard.
    // The two options are independent so an A/B can isolate the instruction from
    // the labels; see `annotateWithCandidateSides`.
    const { context, applied: annotationApplied } = this.annotateWithCandidateSides(
      retrieved,
      turns,
    );
    const prompt = promptBuilder(
      question,
      context,
      this.options.abstainToken,
      this.options.candidateDiscrimination === true ? { candidateDiscrimination: true } : {},
    );
    const cache = this.options.answerCache;
    /** Cache-first call: the default path, and what makes repeats free. */
    const complete = async (p: string): Promise<string> => {
      let text = cache === undefined ? undefined : cache.get(p);
      if (text === undefined) {
        text = await this.options.llm.complete(p, {
          temperature: this.options.temperature ?? DEFAULT_TEMPERATURE,
        });
        if (cache !== undefined) {
          cache.set(p, text);
        }
      }
      return text;
    };
    /**
     * The second attempt's prompt IS the first prompt, and the retry goes
     * through the ordinary cache-first `complete`. Both halves matter and they
     * interact:
     *
     *   - because the prompt is identical, the cache key is the one the first
     *     attempt just wrote, so the re-ask resolves from memory and the
     *     provider is not billed for it. Under the rewritten-instruction
     *     design the retry had its OWN key, so every fire cost a real request
     *     (14 per run on `35162802298`) to learn nothing;
     *   - because the prompt is identical, the re-ask cannot differ from the
     *     first attempt at temperature 0, so the mechanism has no yield. That
     *     is the cost, it is measured, and it is recorded rather than papered
     *     over -- see `analysis/verdicts/p28-retry-redesign-verdict.md`.
     *
     * The alternative reading -- "the retry must bypass the cache or it reads
     * back the abstention it is escaping" -- was only ever true of a design
     * whose second prompt differed. With the prompt held equal, reading back
     * the first attempt IS the second attempt.
     */
    let raw = await complete(prompt);
    const abstainToken = this.options.abstainToken ?? DEFAULT_ABSTAIN_TOKEN;
    let retryFired = false;

    // Contract enforcement on the abstention decision. The prompt forbids a
    // bare token, but a prompt is advisory; this is the mechanistic half of the
    // same rule.
    //
    // The re-ask is byte-identical BY DECISION. It was rewritten to ask
    // something different in f39e7f9 and that rewrite was falsified by run
    // 35162802298: 14 fires, 0 recoveries, on a population where 10 of the 14
    // had their evidence in the context and 5 had it at top1Score 1.000. Across
    // two designs and 26 fires the yield is 0, so the wording is not the lever
    // and a third rewrite would be a guess. The mechanism stays wired and
    // measured; see the verdict's section 8 for whether to keep paying for it.
    if (retryEnabled && detectBareAbstention(raw, abstainToken)) {
      const retried = await complete(prompt);
      // `retryFired` records the re-ask, not its outcome: an accepted retry and
      // a retry that abstained again are both evidence the mechanism ran. Only
      // whether it RAN separates "the feature is inert on this dataset" from
      // "the feature was never wired in", and those two are indistinguishable
      // from Δaccuracy alone.
      retryFired = true;
      if (!isAbstentionValue(retried, abstainToken) && parser(retried, abstainToken) !== null) {
        raw = retried;
      }
    }
    // Threaded out of this method so the three `emitTrace` sites below can each
    // report the same retry state without recomputing it.
    //
    // The annotation state joins it for the same reason, and with the same
    // contract: `CANDIDATE_ANNOTATION_VERSION`'s guarantee is that two contexts
    // rendered by different annotation revisions are indistinguishable, and that
    // is only checkable if the artifact records which revision rendered it. The
    // boolean here is what separates "this arm ran without the annotation" from
    // "this arm's annotation declined on this question", which `retrieved` alone
    // cannot say -- an unlabelled context and a labelled one look the same to a
    // reader who does not know what to look for.
    const retryState = {
      ...(retryEnabled ? { retryArmed: true, retryFired } : {}),
      candidateAnnotationApplied: annotationApplied,
    };

    // Second pass (enumeration questions only): audit the ledger's membership
    // and re-ask the SAME prompt with the audit folded in. The first pass's
    // parsed answer stands whenever the audit finds nothing, the revision
    // abstains, or the revision cannot be parsed, so the pass can only change
    // the result when it actually produces a usable alternative — a revision
    // that degrades the answer cannot silently replace a good one with garbage.
    if (critiquePass && !isAbstentionValue(raw, this.options.abstainToken)) {
      const critique = await critiquePass.critique(raw);
      if (critique !== '') {
        const revisionPrompt = critiquePass.revise(prompt, critique);
        const revised = await complete(revisionPrompt);
        if (
          !isAbstentionValue(revised, this.options.abstainToken) &&
          parser(revised, this.options.abstainToken) !== null
        ) {
          raw = revised;
        }
      }
    }

    const parsed = parser(raw, this.options.abstainToken);
    if (parsed === null) {
      if (!abstentionEnabled) {
        this.emitTrace(question, top1Score, false, 'answered', {
          retrieved: context,
          llmRaw: raw,
          answer: 'unknown',
          expansionQueries,
          ...retryState,
        });
        return 'unknown';
      }
      this.emitTrace(question, top1Score, true, 'llm', {
        retrieved: context,
        llmRaw: raw,
        answer: null,
        expansionQueries,
        ...retryState,
      });
      return null;
    }
    this.emitTrace(question, top1Score, false, 'answered', {
      retrieved: context,
      llmRaw: raw,
      answer: parsed,
      expansionQueries,
      ...retryState,
    });
    return parsed;
  }

  private emitTrace(
    question: string,
    top1Score: number,
    abstained: boolean,
    reason: AbstainReason,
    extra: {
      retrieved?: string;
      llmRaw?: string;
      answer?: Answer;
      expansionQueries?: string[];
      retryArmed?: boolean;
      retryFired?: boolean;
      /**
       * Whether the candidate-cluster labels were actually applied to `retrieved`.
       *
       * Recorded per question rather than once per run because the annotation
       * declines per question: fewer than two sides or no clusters means no
       * labels, and that is a property of the question's retrieval, not of the
       * arm. A run-level flag would claim the annotation was on for questions it
       * silently skipped.
       */
      candidateAnnotationApplied?: boolean;
    },
  ): void {
    this.options.onDecision?.({ question, top1Score, abstained, reason, ...extra });
  }
}

/**
 * The Step 2 directive, reply shape, and length bound a chain-of-note prompt
 * commits the model to. The extractive reading prompts (QA and temporal) and the
 * generative preference prompt share the same two-step skeleton but need
 * DIFFERENT terminal contracts: an extracted answer is a fact already present in
 * the context, so the model must restate only what it identified, in a short
 * phrase; a recommendation is COMPOSED from those facts, so the model must be
 * allowed to build on them and to answer in a few sentences instead of a single
 * short phrase.
 */
interface AnswerContract {
  /** The Step 2 directive, placed after the shared silent Step 1. */
  step2: string;
  /** The lines pinning the exact shape of the reply. */
  reply: readonly string[];
  /** Longest unlabelled answer admitted before the runaway safety net fires. */
  maxUnlabelledChars: number;
}

/** Restate an identified fact as a single short phrase. */
const EXTRACTIVE_CONTRACT: AnswerContract = {
  step2: 'Step 2 — Answer the question using ONLY those identified facts.',
  reply: [
    'Your entire reply is one line in exactly this form, with nothing before or after it:',
    'Answer: <a word, name, number, or short phrase>',
  ],
  maxUnlabelledChars: 200,
};

/**
 * Compose a concrete recommendation from the identified preferences. The
 * extractive contract is wrong for preference questions: their ground truth
 * reads "the user would prefer responses that build upon ...", so "answer using
 * ONLY those identified facts" and "a word, name, number, or short phrase" both
 * tell the model to add nothing, which it reads as having nothing to say and
 * abstains. Measured on LongMemEval-S, the extractive contract pushed abstention
 * on the 29 single-session-preference questions from 3.45% to 21.84%.
 */
const RECOMMENDATION_CONTRACT: AnswerContract = {
  step2: 'Step 2 — Recommend something concrete that builds on those identified preferences.',
  reply: [
    'Your entire reply is one line in exactly this form, with nothing before or after it:',
    'Answer: <a specific recommendation, one to three sentences, naming the exact options>',
  ],
  maxUnlabelledChars: 400,
};

/**
 * Chain-of-Note (CoN) instruction shared by the single-session reading prompts.
 * LongMemEval's CP4 control point decomposes long-context reading into two
 * simpler subtasks — first pick out the relevant user details, then reason over
 * them — which the paper reports as up to +10 absolute points over a direct
 * read-and-answer prompt.
 *
 * Two halves of the wording are load-bearing, both added after the `7a349da`
 * benchmark showed the model writing out its Step 1 notes and never reaching
 * Step 2 on 7.5% of the diagnosed questions (up from 5.2% on `da4fe96`), which
 * leaked the entire narration — in one case 33 KB of self-talk — into the parsed
 * answer:
 *
 * 1. Step 1 must be SILENT. Asking the model to "identify" without saying so
 *    reads as an invitation to produce the notes, and a structured JSON context
 *    makes excerpting them nearly free, so the model stops there.
 * 2. The reply's shape is fixed to one `Answer:` line. Without an explicit
 *    terminal contract the model treats the notes themselves as the answer.
 *
 * Identifying first still forces the model to re-read each turn for the
 * question's signal before committing, which is what keeps an evidence turn from
 * being buried by semantically-close distractors. The extractive contract is the
 * default; `buildPreferencePrompt` passes the recommendation contract instead.
 */
function conInstruction(contract: AnswerContract = EXTRACTIVE_CONTRACT): string[] {
  return [
    'Work in two steps, but write ONLY the final answer.',
    '',
    "Step 1 — Silently read each turn and identify the user's facts, events, values, or preferences relevant to the question. Keep those notes to yourself; do NOT write them out.",
    contract.step2,
    '',
    ...contract.reply,
  ];
}

/**
 * Render a flat retrieved-context string (one "[date] role: content" turn per
 * line, as produced by `expandContextWindow`) as a JSON array of turn objects.
 * LongMemEval's CP4 reports that, combined with chain-of-note, a structured JSON
 * format helps the reader tell an evidence turn apart from semantically-close
 * distractors: each turn's date/role/content boundaries become explicit data
 * fields instead of prose. Turns that do not match the "[date] role:" shape are
 * preserved as a bare `content` object so no turn disappears.
 *
 * When `timeWindow` is supplied, each dated turn also carries a `timeWindow`
 * field giving its signed distance to that window. This is the deterministic
 * half of the reader-side fix for `eventLookup` questions: the window is known
 * exactly (it was resolved from the question text alone), yet the reader was
 * being asked to compare a stated offset ("two weeks ago") against a dozen
 * `[YYYY/MM/DD]` prefixes by itself — the arithmetic the deterministic engine
 * exists to remove. The annotation is a LABEL, never a filter: the turn list and
 * its length are identical with and without it, so a window that resolves
 * wrongly can mislabel a turn but can never delete evidence. Turns more than
 * `TIME_WINDOW_ANNOTATION_HORIZON_DAYS` outside the window are left unmarked,
 * because "not the window" adds nothing and marking everything would drown the
 * signal.
 */
/**
 * Render a turn list as JSON, optionally labelling each turn with its distance
 * to the question's resolved time window. The annotation is a LABEL, never a
 * filter: it only ever adds a `timeWindow` field to a turn's object, so the turn
 * list, its length, and its order are identical with and without it. A window
 * that resolves wrongly can therefore mislabel a turn but can never delete
 * evidence. Turns more than `TIME_WINDOW_ANNOTATION_HORIZON_DAYS` outside the
 * window, and turns whose date cannot be parsed, are left unmarked — a wrong
 * label is worse than none, and marking everything would drown the signal.
 *
 * The window is applied here, at render time, rather than by rewriting an
 * intermediate string: an earlier draft inserted a `[time_window: …]` marker
 * between a turn's date and its role, which broke the dated-turn pattern this
 * function matches on and silently merged the marked turn into its predecessor.
 * Taking the window as an argument keeps one representation of a turn.
 */
export function formatStructuredContext(context: string, timeWindow?: TimeRange): string {
  if (context === '') {
    return '[]';
  }
  // Split on the start of a dated turn so a truncated turn's trailing
  // "[truncated]" line stays attached to its own turn instead of becoming a
  // separate item.
  const turns = context.split(/(?=\[\d{4}\/\d{2}\/\d{2})/).filter((t) => t.trim() !== '');
  const items = turns.map((turn) => {
    const dated = turn.match(/^\[(\d{4}\/\d{2}\/\d{2})[^\]]*\]\s*(user|assistant):\s*([\s\S]*)$/);
    if (dated) {
      const annotation = timeWindow ? annotateTimeWindow(dated[1]!, timeWindow) : undefined;
      return JSON.stringify({
        date: dated[1]!,
        role: dated[2]!,
        content: dated[3]!.trim(),
        ...(annotation === undefined ? {} : { timeWindow: annotation }),
      });
    }
    const undated = turn.match(/^(user|assistant):\s*([\s\S]*)$/);
    if (undated) {
      return JSON.stringify({ role: undated[1]!, content: undated[2]!.trim() });
    }
    return JSON.stringify({ content: turn.trim() });
  });
  return `[${items.join(', ')}]`;
}

/**
 * Describe a dated turn's position relative to the resolved window. Returns
 * `undefined` when the turn is too far away to be worth calling out, which
 * leaves the JSON object exactly as it was before the feature existed.
 *
 * `turnDate` always arrives pre-validated: the only caller matches it against
 * `YYYY/MM/DD` before passing it in, and `normalizeDate` is the identity on that
 * shape. No validity re-check is needed here, and a defensive one would be
 * unreachable code that no test could honestly cover.
 */
function annotateTimeWindow(turnDate: string, window: TimeRange): string | undefined {
  const date = normalizeDate(turnDate);
  if (date >= window.start && date <= window.end) {
    return "in the question's time window";
  }
  const distance =
    date < window.start ? elapsedDays(date, window.start) : elapsedDays(window.end, date);
  if (distance > TIME_WINDOW_ANNOTATION_HORIZON_DAYS) {
    return undefined;
  }
  return `${distance} day${distance === 1 ? '' : 's'} outside the question's time window`;
}

/** Build a grounded QA prompt with an explicit abstention instruction. */
type QaPromptOptions = {
  /**
   * Add the candidate-discrimination instruction (default `false`).
   *
   * Off by default because the instruction is only meaningful when the context
   * actually carries cluster labels, which `renderDiscriminatedContext` adds.
   * An instruction about labels that are not there is noise the model must read
   * and discard, and it would apply to every question rather than to the 11 that
   * the measurement identified. The caller that renders the labels is the caller
   * that turns this on, so the two cannot drift apart.
   */
  readonly candidateDiscrimination?: boolean;
};

export function buildQaPrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
  options: QaPromptOptions = {},
): string {
  return [
    'You are answering questions based on a conversation memory.',
    ...conInstruction(),
    '',
    'Answer with ONLY the answer phrase (a word, name, number, or short phrase), with no explanation.',
    'If the context offers more than one possible answer, choose the one that best matches the question (the most recent, the most specific, or the one matching any qualifier in the question). Choosing between candidates or combining several turns is NOT a reason to abstain.',
    ...(options.candidateDiscrimination === true ? [CANDIDATE_DISCRIMINATION_INSTRUCTION] : []),
    `Respond with exactly "${abstainToken}" ONLY when the context offers no answer to the question at all.`,
    '',
    'Context (a JSON array of turns, each with date, role, and content):',
    formatStructuredContext(context),
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Options for `buildConservativeQaPrompt`.
 */
type ConservativeQaPromptOptions = {
  /**
   * Include the entity-identity sentence (default `true`).
   *
   * The option exists for one purpose: the sentence and the abstention admission
   * cap shipped in the same commit, so the run that showed the block recovering
   * 24/30 -> 29/30 cannot attribute the movement to one or the other -- the
   * sentence is present for all 30 questions. Setting this to `false` runs the cap
   * without the sentence, which is what separates them.
   *
   * Default-on because the shipped configuration is what production runs; do not
   * flip it in production without a run to justify it.
   */
  entityIdentityClause?: boolean;
  /**
   * Add the candidate-discrimination instruction (default `false`).
   *
   * Same meaning as on `QaPromptOptions`, and present here for the same reason:
   * the rerank arm answers through THIS builder, not through `buildQaPrompt`, so
   * a switch wired only into the other one would be reachable on a path the arm
   * never takes. Off by default for the reason stated there -- the instruction
   * describes cluster labels that a caller which did not render them has not
   * provided.
   */
  candidateDiscrimination?: boolean;
};

/**
 * Build a conservative QA prompt for abstention questions. Unlike the standard
 * `buildQaPrompt`, which tells the model to choose among candidates (the right
 * move for knowledge-update/extraction questions where the answer IS present but
 * requires selecting the latest/most-specific value), an abstention question's
 * correct answer is to recognize that no candidate exists. The looser wording
 * here preserves that recognition instead of pushing the model to invent an
 * answer from merely topically-related turns.
 */
export function buildConservativeQaPrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
  options: ConservativeQaPromptOptions = {},
): string {
  // Every abstention question in LongMemEval-S is a near-miss trap: the question
  // names an entity the conversation never mentions while a close relative is
  // present ("table tennis" vs "tennis", "Dr. Johnson" vs "Dr. Smith"). The
  // sentence below reads as satisfied by that near miss -- the context IS
  // topically relevant -- so the model answers with the relative's value.
  //
  // ATTRIBUTION. This sentence is individually validated. Run 35097952715
  // removed it with the admission cap held constant and the abstention block
  // fell 29/30 -> 26/30, 3 lost and 0 gained, two of the three with an identical
  // `top1Score`. It is worth +3 of the 24/30 -> 29/30 recovery; the cap is worth
  // the other +2, on disjoint questions. See
  // analysis/verdicts/p25-clause-isolation-verdict.md.
  const identityClause =
    options.entityIdentityClause === false
      ? []
      : [
          `Answer ${abstainToken} when the question names a specific entity (a person, object, place, or qualifier) that does not appear in the context, even if a related or similarly-named one does: a different name is not the same as the entity asked about, and a related object is not the same as the object asked about.`,
        ];
  return [
    'You are answering questions based on a conversation memory.',
    'Read the context carefully and extract the answer to the question.',
    'Answer with ONLY the answer phrase (a word, name, number, or short phrase), with no explanation.',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no relevant information at all.`,
    ...identityClause,
    ...(options.candidateDiscrimination === true ? [CANDIDATE_DISCRIMINATION_INSTRUCTION] : []),
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Build a generative preference/recommendation prompt. Unlike the extractive QA
 * prompts, which ask for a single short fact and abstain when none is present,
 * preference questions ask for a suggestion that reflects the user's stated
 * preferences. The prompt therefore asks the model to (1) read the user's
 * stated brands/products/topics/styles, and (2) produce a concrete, specific
 * recommendation naming those options. Specificity is what the judge grades, so
 * a generic answer ("watch a documentary") loses to one that names the options
 * the user already expressed interest in.
 */
export function buildPreferencePrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): string {
  return [
    'You are answering a recommendation question based on a conversation memory.',
    ...conInstruction(RECOMMENDATION_CONTRACT),
    '',
    "In Step 1, identify the user's stated preferences, interests, constraints, and dislikes (for example specific brands, products, models, topics, or styles they mention).",
    'In Step 2, produce a CONCRETE, SPECIFIC recommendation or suggestion that directly reflects those preferences.',
    'Name the exact brands, products, topics, or options the user already expressed interest in; do not give a generic answer.',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no information about the user's preferences at all.`,
    '',
    'Context (a JSON array of turns, each with date, role, and content):',
    formatStructuredContext(context),
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Build a knowledge-update QA prompt. Knowledge-update questions are the one
 * case where the generic "choose the most recent" instruction is not enough: the
 * model must select the value a time qualifier points to, and it abstains or
 * picks the wrong version when both an old and a new value are present and the
 * mapping is left implicit. It therefore forces a two-step enumeration (list
 * every distinct value with its date, then pick the one matching the qualifier)
 * before answering, mirroring the multi-session CoT prompt's enumerate-then-act
 * pattern. Listing the old and new values side by side makes "previous" vs
 * "currently" unambiguous.
 *
 * Step 2 must also cover the question that states NO time qualifier, because
 * enumerate-then-select is unsatisfiable without one: the model lists values it
 * has no rule for choosing between, and the only terminal the prompt defined
 * was the abstain token. Measured on LongMemEval-S that shape is 47 of the 72
 * KU questions (65%), and it abstained at 14.89% against 4.00% for the
 * qualifier-carrying ones (z = 2.801), with 6.8 of every 7 such abstentions
 * holding the gold answer verbatim in the retrieved context. The
 * anti-abstention guardrails below mirror the ones `buildAggregationQaPrompt`
 * already uses to suppress the same failure mode on the MR path.
 */
export function buildKnowledgeUpdatePrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): string {
  return [
    'You are answering a knowledge-update question based on a conversation memory.',
    'Each turn is prefixed with its date in [YYYY/MM/DD] form; read them in chronological order.',
    'Work in two steps.',
    '',
    "Step 1 — Enumerate every DIFFERENT value the question's subject has had, one per line:",
    '  - <value> | <date>',
    '  - If the user updated a value, list BOTH the old and the new value with their dates.',
    '',
    'Step 2 — Pick the value to report:',
    '  - "previous", "before", "originally", "used to" → the EARLIER (older) value.',
    '  - "currently", "now", "most recent", "latest", "after updating" → the LATER (newer) value.',
    '  - "still", "same", or a Yes/No question → compare the turns and answer Yes or No.',
    // A "how long / how often / where / how much" question frequently states no
    // qualifier at all. Without this branch the model enumerates values it has
    // no rule for choosing between and falls through to the abstain token.
    '  - NO time qualifier at all → report the value as stated. When the subject had several values, report the one from the LATEST turn.',
    '',
    'Answer with ONLY the answer phrase (a word, name, number, Yes, or No), with no explanation.',
    `Respond with exactly "${abstainToken}" ONLY if the context offers no answer to the question at all.`,
    'A question that states NO time qualifier is NOT a reason to abstain: report the value as stated.',
    'Finding only ONE value for the subject is NOT a reason to abstain.',
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Build a bitemporal fact-extraction prompt. It asks the LLM only to REPORT the
 * question subject's (object, date) history as triples; the previous-vs-current
 * selection is then done deterministically by date order. Leaving that selection
 * to the LLM (as the CoT prompt does) is the exact failure mode this removes —
 * the model mis-maps "previous"/"currently" when both values are present.
 */
export function buildFactExtractionPrompt(question: string, context: string): string {
  return [
    'You are extracting the history of a knowledge-update fact from a conversation memory.',
    'Each turn is prefixed with its date in [YYYY/MM/DD] form.',
    'Identify the ONE subject the question asks about. Normalize its name to a short noun (e.g. "city", "occupation", "shampoo brand").',
    'For every DIFFERENT value that subject has had, report one fact with its date.',
    'Use the SAME normalized subject for every fact, even when the turns phrase it differently.',
    'Do NOT select, compare, or answer the question. Just list the (subject, object, date) triples in any order.',
    'If the subject has only one value, list that single fact.',
    '',
    'Example:',
    'Context:',
    '[2022/01/10] user: I live in Beijing.',
    '[2023/06/20] user: I moved to Shanghai.',
    'Question: What is my current city?',
    '{"facts": [{"subject": "city", "predicate": "resides_in", "object": "Beijing", "date": "2022/01/10"}, {"subject": "city", "predicate": "resides_in", "object": "Shanghai", "date": "2023/06/20"}]}',
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Respond with a JSON object.',
  ].join('\n');
}

/**
 * Build a temporal-reasoning QA prompt. It makes the turn date prefixes and the
 * question date explicit so the model can answer "how many days/weeks/months ago
 * or between" and "which happened first" by reading dates instead of guessing.
 */
export function buildTemporalQaPrompt(
  question: string,
  context: string,
  questionDate?: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
  timeWindow?: TimeRange,
): string {
  const lines = [
    'You are answering a temporal-reasoning question based on a conversation memory.',
    'Each turn is prefixed with its date in [YYYY/MM/DD] form.',
    ...(questionDate
      ? [
          `The question was asked on ${questionDate}; use it as "today" for "how long ago" questions.`,
        ]
      : []),
    ...conInstruction(),
    '',
    'In Step 1, identify the relevant event turn(s) and their dates.',
    'In Step 2, compute the elapsed days/weeks/months or the event ordering from those dates, then answer with ONLY the final answer (a number, date, or short phrase).',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no relevant information at all.`,
    '',
    'Context (a JSON array of turns, each with date, role, and content):',
    formatStructuredContext(context, timeWindow),
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ];
  return lines.join('\n');
}

/**
 * Build a temporal event-lookup prompt for questions whose answer is the entity
 * (event, person, object, place, or time) at a time anchor, not a computed
 * number. `buildTemporalQaPrompt` tells the model to "compute elapsed time or
 * event ordering", which is wrong for "What was the event two weeks ago?": the
 * model tries to compute a duration the question never asked for and abstains.
 * This prompt instead directs the model to locate the time-anchored turn(s) and
 * extract the entity, leaving any counting/arithmetic out of scope.
 */
export function buildTemporalEventLookupPrompt(
  question: string,
  context: string,
  questionDate?: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
  timeRange?: TimeRange,
  annotationWindow?: TimeRange,
): string {
  // The window is rendered onto the turns whenever one is active, and the
  // instruction that explains the resulting `timeWindow` field rides along with
  // it: a marker the reader is not told how to use is worse than no marker.
  const renderWindow = annotationWindow ?? timeRange;
  const structured = formatStructuredContext(context, annotationWindow);
  const lines = [
    'You are answering a temporal question based on a conversation memory.',
    'Each turn is prefixed with its date in [YYYY/MM/DD] form.',
    ...(questionDate
      ? [
          `The question was asked on ${questionDate}; use it as "today" for "ago", "last", and "recently" references.`,
        ]
      : []),
    ...(timeRange
      ? [
          `The question's time qualifier resolves to ${timeRange.start} through ${timeRange.end}; locate the turn(s) dated in or nearest to this window.`,
        ]
      : []),
    ...(timeWindowIsAnnotated(renderWindow, structured)
      ? [
          'Each turn carries a "timeWindow" field computed from its date and the window above. A turn marked "in the question\'s time window" is a candidate for the answer; a turn marked "N days outside" is a near miss. Prefer an in-window turn, and do not answer from a turn that merely mentions a similar-sounding event.',
        ]
      : []),
    ...conInstruction(),
    '',
    "In Step 1, identify the turn(s) the question's time qualifier points to and the entity each states.",
    'In Step 2, extract the event, person, object, place, or value the question asks about.',
    'Do NOT count, compute elapsed time, or reorder events. Just report the entity the question asks for.',
    'Answer with ONLY the answer phrase (a word, name, number, or short phrase), with no explanation.',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no relevant information at all.`,
    '',
    'Context (a JSON array of turns, each with date, role, and content):',
    structured,
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ];
  return lines.join('\n');
}

/**
 * Whether the rendered context actually carries an annotation. Reading it back
 * off the rendered string keeps the instruction and the marker from drifting
 * apart: if no turn is near enough to be labelled, the reader is given the plain
 * turn list rather than an instruction referring to a field that is not there.
 */
function timeWindowIsAnnotated(window: TimeRange | undefined, structured: string): boolean {
  return window !== undefined && structured.includes('"timeWindow"');
}

/**
 * Build a temporal event-extraction prompt. Unlike `buildTemporalQaPrompt`,
 * which asks the LLM to read dates AND compute elapsed time (the failure mode
 * the deterministic engine removes), this prompt asks the LLM only to identify
 * the question's event(s) and COPY their evidence-turn dates. The arithmetic is
 * then performed deterministically by `computeTemporalAnswer`, so the LLM's
 * arithmetic ability never affects the result.
 *
 * `eventHints` carries the event phrases already produced by query expansion,
 * so the LLM does not re-derive which events the question refers to — it only
 * has to locate each hint's evidence turn and copy that turn's date. A short
 * worked example anchors the input→output mapping.
 */
export function buildTemporalEventExtractionPrompt(
  question: string,
  context: string,
  questionDate?: string,
  eventHints: readonly string[] = [],
  kind?: TemporalKind,
): string {
  // For ordering questions the expansion phrases are generic verbs ("took trip",
  // "flew with airline") repeated once per event; passing them as hints makes the
  // model copy that generic wording instead of the specific event names (Muir
  // Woods day hike, JetBlue) that only appear in the context. Suppress the hints
  // and instead ask the model to name each event from its evidence turn.
  const isOrdering = kind === 'ordering';
  const hintLines =
    !isOrdering && eventHints.length > 0
      ? [
          '',
          'The question likely refers to these event(s):',
          ...eventHints.map((hint) => `- ${hint}`),
          "For each listed event, find its evidence turn in the Context and copy that turn's date as YYYY/MM/DD.",
          'If a listed event cannot be found in the Context, omit it.',
        ]
      : [];
  const orderingLines = isOrdering
    ? [
        '',
        'This is an ORDERING question: identify EVERY event the question asks to order.',
        'Use each event\'s SPECIFIC name exactly as it appears in the Context (e.g. "Muir Woods day hike", "JetBlue flight"), never a generic phrase like "took trip" or "flew with airline".',
        "Copy each event's date from its evidence turn as YYYY/MM/DD.",
      ]
    : [];
  const example = isOrdering
    ? [
        'Example:',
        'Context:',
        '[2023/03/05] user: I went on a day hike to Muir Woods National Monument.',
        '[2023/04/10] user: I went on a road trip to Big Sur.',
        '[2023/05/20] user: I started a solo camping trip to Yosemite.',
        'Question: What is the order of the three trips I took?',
        '{"events": [{"name": "Muir Woods day hike", "date": "2023/03/05"}, {"name": "Big Sur road trip", "date": "2023/04/10"}, {"name": "Yosemite camping trip", "date": "2023/05/20"}]}',
      ]
    : [
        'Example:',
        'Context:',
        '[2023/01/08] user: I visited the Museum of Modern Art.',
        '[2023/01/15] user: I went to the Ancient Civilizations exhibit yesterday.',
        'Question: How many days passed between my visit to MoMA and the Ancient Civilizations exhibit?',
        '{"events": [{"name": "visit Museum of Modern Art", "date": "2023/01/08"}, {"name": "visit Ancient Civilizations exhibit", "date": "yesterday", "turnDate": "2023/01/15"}]}',
      ];
  return [
    'You are extracting event dates from a conversation memory to answer a temporal question.',
    'Each turn is prefixed with its date in [YYYY/MM/DD] form.',
    ...(questionDate ? [`The question was asked on ${questionDate}.`] : []),
    ...hintLines,
    ...orderingLines,
    'Identify the event(s) the question asks about. For each event, report its date.',
    'An event date may be stated absolutely (the [YYYY/MM/DD] turn prefix) or relative to the turn that states it ("a month ago", "two weeks before", "3 days ago", "yesterday").',
    'When the turn states the event relative to its OWN date, report that relative time VERBATIM as "date" AND the turn\'s [YYYY/MM/DD] prefix as "turnDate". Do NOT convert it to an absolute date; exact date arithmetic converts it later using "turnDate" as the reference.',
    'When the turn states the event absolutely, report the [YYYY/MM/DD] turn prefix as "date" and omit "turnDate".',
    "If you cannot determine an event's date, omit that event entirely rather than guessing.",
    'Do NOT compute elapsed time, reorder events, or convert relative times to absolute dates. Just report each event name and its date (absolute or verbatim relative, with "turnDate" when relative).',
    'If the question refers to multiple events, list each one as a separate item.',
    '',
    ...example,
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Respond with a JSON object.',
  ].join('\n');
}

/**
 * Build a multi-session aggregation prompt. Unlike single-session extraction,
 * this forces the LLM to enumerate every matching item with its exact action
 * BEFORE counting. The enumeration serves two purposes: it prevents the common
 * failure mode of collapsing an "exchange" (return the old item AND pick up the
 * replacement) into a single item, and it makes verb precision explicit so the
 * model does not substitute a related-but-different action (e.g. "participated"
 * for "led"). The enumeration is parsed back into a final answer by
 * `parseAggregationAnswer`.
 *
 * The abstention boundary is load-bearing: measured on LongMemEval-S, 53% of the
 * wrong multi-session answers are LLM abstentions, and 15 of those 20 have every
 * evidence session already retrieved. The model reads the facts but abstains on
 * questions whose answer must be DERIVED (an average, percentage, sum,
 * difference, or elapsed time) or combined across sessions, so the prompt names
 * those cases and forbids treating them as an abstention.
 *
 * A second, distinct abstention defect was measured afterwards: across 968 MR
 * decisions the model returned a BARE `UNANSWERABLE` 35 times — the entire
 * response, under 40 characters, with no `Step 1` list and no `Step 2`
 * reasoning. Those are not verdicts, they are skips: the model never wrote down
 * what it read. A prohibition phrased as a CONDITION ("only if there is no
 * relevant information") cannot catch them, because the model believes it
 * satisfies the condition at the moment it gives up. The clause below therefore
 * constrains the ORDER of the work instead: no token until the list is written.
 * `detectBareAbstention` and the bounded retry in `respondWith` enforce the same
 * contract from the outside, since the prompt alone is advisory.
 */
export function buildAggregationQaPrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): string {
  return [
    'You are answering a question based on MULTIPLE conversation sessions.',
    'The answer may require combining information spread across several sessions.',
    'Read ALL context carefully.',
    '',
    'Work in two steps.',
    '',
    "Step 1 — Enumerate every item matching the question's EXACT action, one per line:",
    '  - <item> | <exact action verb from the question> | <session date>',
    '  - Do NOT substitute or infer a different verb: for example "participated", "presented", "planned", and "working on" are NOT "led" or "leading".',
    '  - Treat an "exchange" as TWO items: return the old item AND pick up the replacement.',
    '  - Count the same event mentioned in multiple sessions only once.',
    '',
    'Step 2 — Compute the final answer exactly as the question asks (do NOT re-filter or exclude any of them):',
    '  - "how many distinct X" → count the distinct items.',
    '  - "how many hours/days/weeks/months in total" → sum the durations, NOT the item count.',
    '  - "how much money in total" → sum the amounts.',
    '  - "what time / which happened first / which event" → report that value or event, NOT a count.',
    'End your response with a single line in the exact form:',
    '  Answer: <final answer>',
    '',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no relevant information at all.`,
    'Combining facts across several sessions is NOT a reason to abstain.',
    'If the answer can be computed from facts already in the context — a sum, a difference, an average, a percentage, an elapsed time, or a date read from the context — compute it. Needing to derive the answer is NOT a reason to abstain.',
    `Do NOT write "${abstainToken}" without first writing your Step 1 list. Confirm that you completed Step 1 by listing each candidate item you considered, including the ones you decided to exclude and why.`,
    `A bare "${abstainToken}" with no Step 1 list is not a valid response.`,
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Build the critique prompt for a first-pass aggregation ledger.
 *
 * The measured MR failure is set membership, not arithmetic: the model emits a
 * numbered ledger and its stated count follows that ledger, but the ledger
 * itself sometimes merges two countable items into one (treating an exchange as
 * a single item) or admits an item the question excludes. An audit by the same
 * model, shown its own ledger and the evidence, targets that decision.
 *
 * Two properties are deliberate:
 *
 *  - The first pass's ANSWER is withheld. A critique shown the number it is
 *    meant to check agrees with it, which makes the pass decorative.
 *  - The critique is advisory. It returns observations, and the revision is the
 *    original prompt re-asked with those observations appended, so the output
 *    contract (`Step 1` ledger + `Answer:`) is unchanged and a critique that
 *    finds nothing costs nothing.
 */
function buildAggregationCritiquePrompt(question: string, context: string, ledger: string): string {
  return [
    'You are auditing a draft answer for a question about multiple conversation sessions.',
    'A first attempt produced the item list below. Audit ONLY the membership of that list.',
    'You are NOT told the draft answer, and you must not try to guess it.',
    '',
    'Report each problem you find, one per line, in one of these forms:',
    '  MISSED: <the item that should be listed but is not>',
    '  MERGED: <two items collapsed into one entry>',
    '  WRONG: <an entry the question does not actually count>',
    '',
    'Check these specifically:',
    '  - An "exchange" is TWO items: returning the old item AND picking up the replacement. If the list has one entry for it, that is MERGED.',
    '  - Two mentions of the same event are ONE item. If the list has two entries for it, that is WRONG.',
    "  - The question's exact action verb matters. An entry whose action does not match the question's verb is WRONG.",
    "  - An item stated in the context that matches the question's action but is absent from the list is MISSED.",
    '',
    'If the list is complete and correct, reply exactly: No issue found.',
    'Do not restate the list and do not answer the question.',
    '',
    'Draft item list:',
    ledger,
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
  ].join('\n');
}

/**
 * Number the context's non-empty lines, so a per-item critique can address them.
 *
 * Lines rather than turns: a session is rendered as one turn per line, and a line is the smallest unit a model can
 * be asked about one at a time. Blank lines are dropped before numbering so the numbering has no gaps -- a critique
 * that skipped "line 7" because the context had a blank line at that ordinal would look like a coverage failure.
 */
function numberContextLines(context: string): { numbered: string; lines: number } {
  const kept = context
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return {
    numbered: kept.map((line, index) => `[${index + 1}] ${line}`).join('\n'),
    lines: kept.length,
  };
}

/**
 * Build the per-item critique prompt: one verdict per context line, then a summary derived from the verdicts.
 *
 * ## Why this is not the recall critique with different wording
 *
 * The recall prompt asks *"what is missing from this list"*, which is an enumeration, and *Judging != Enumerating*
 * (arXiv 2608.01000) reports that enumeration silently stops: after a few items the list looks complete. The same
 * paper finds that the identical items, offered one at a time as yes/no questions, are confirmed about 90% of the
 * time. So the repair is not a better question about what is missing -- it is **not asking that question**.
 *
 * Every line of the context is therefore numbered and the model must emit one verdict per number. The two summary
 * lines are then stated to be *derived from the verdicts it just wrote*, which is the part that makes the count
 * arithmetic rather than recall.
 *
 * ## The three properties that make the output checkable
 *
 * 1. **Coverage is decidable.** A missing line number is a malformed response; "I found nothing missing" is not.
 *    A caller can count verdicts against `[n]` markers without understanding the question.
 * 2. **The exchange rule is a verdict, not a hint.** Two lines may both be `COUNT` even though the draft has one
 *    entry for them, which is how a merged entry gets caught rather than described.
 * 3. **The draft answer is withheld**, as in the recall prompt. A critique shown the number it is meant to check
 *    agrees with it.
 */
function buildPerItemCritiquePrompt(question: string, context: string, ledger: string): string {
  const { numbered, lines } = numberContextLines(context);
  return [
    'You are auditing a draft item list for a question about multiple conversation sessions.',
    `The context below is split into ${lines} numbered lines. Decide, for EVERY line, whether it states an item`,
    "that the question's action applies to. Reply with exactly one line per number, in this form:",
    '',
    '  <number>: COUNT',
    '  <number>: NOT-COUNT',
    '  <number>: DUP-OF <number>',
    '',
    'Rules:',
    '  - COUNT means this line states one item that the question counts. The line may describe the item in different',
    '    words from the draft.',
    '  - An "exchange" is TWO items: returning the old thing AND picking up the replacement. If one line mentions the',
    '    return and another mentions the replacement, both are COUNT.',
    '  - If two lines describe the SAME single item, the later one is DUP-OF the earlier one.',
    "  - A line that only mentions the topic, or whose action does not match the question's verb, is NOT-COUNT.",
    '  - You must emit a verdict for every numbered line, including the NOT-COUNT ones. Do not skip any.',
    '',
    'Then, on the last lines, derive the summary FROM THE VERDICTS YOU JUST WROTE:',
    '',
    '  MISSED: <numbers marked COUNT that are absent from the draft list, or "none">',
    '  EXTRA: <draft entries with no COUNT line behind them, or "none">',
    '',
    'Do not list items from memory. Do not restate the draft. Do not answer the question.',
    'If every COUNT line is already in the draft and every draft entry has one, reply "Nothing to add" instead of',
    'the two summary lines.',
    '',
    'Draft item list:',
    ledger,
    '',
    'Numbered context:',
    numbered,
    '',
    `Question: ${question}`,
  ].join('\n');
}

/**
 * Fold a critique back into the original aggregation prompt.
 *
 * The revision is the same task with the audit appended, not a new question, so
 * the ledger format and the `Answer:` contract carry over unchanged and the
 * second pass cannot drift into a different output shape.
 */
function buildRevisedAggregationPrompt(prompt: string, critique: string): string {
  return [
    prompt,
    '',
    'An audit of your previous attempt raised the following points about the ITEM LIST:',
    critique,
    '',
    'Re-do the task from the beginning, taking the audit into account:',
    '  - If a point is correct, fix the list accordingly.',
    '  - If you disagree with a point, keep your answer as it was.',
    'End with the same single line:',
    '  Answer: <final answer>',
  ].join('\n');
}

/**
 * Extract the `Step 1` ledger from a first-pass response, so the critique can
 * inspect the items without being shown the answer. Falls back to the whole
 * response when no Step 1 heading is present, which is what the legacy
 * aggregation prompt produces.
 */
function extractAggregationLedger(raw: string): string {
  const start = raw.search(/step\s*1/i);
  const body = start === -1 ? raw : raw.slice(start);
  const end = body.search(/step\s*2/i);
  const ledger = end === -1 ? body : body.slice(0, end);
  // Drop any stray `Answer:` line: the ledger passed to the critique must not
  // carry the first pass's number through a formatting accident.
  return ledger
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:final\s+)?answer\s*:/i.test(line))
    .join('\n')
    .trim();
}

/**
 * How a multi-session question should be answered. Enumeration questions ask
 * the model to list every matching item and count/sum them; derivation questions
 * ask it to compute a value (a percentage, average, difference, min/max) from a
 * few specific numbers. They need different prompts: "enumerate every item" is
 * wrong for a derivation question, where the model then looks for items to list,
 * finds none, and abstains.
 */
type AggregationKind = 'derivation' | 'enumeration';

/** Decide which aggregation prompt a multi-session question should use. */
export function classifyAggregationKind(question: string): AggregationKind {
  // The derivation set is the load-bearing complement of the enumeration
  // prompt: every pattern here is a question whose answer is a COMPUTED value
  // (a difference, ratio, average, elapsed time, or future age) that the
  // enumeration prompt's "sum / count" Step 2 cannot express. Routing such a
  // question to enumeration makes the model look for items to list, find none
  // equal to the answer, and abstain even when every operand is in the context.
  // Each addition below corresponds to a measured LongMemEval-S abstention
  // (see the MR aggregation audit): a duration difference, an age difference,
  // a future age, and a difference-by-margin.
  if (
    /\b(percentage|percent|average|mean|difference (?:in|between)|how much (?:more|less|faster|earlier|older)|increase in|decrease in|discount|cashback|minimum|maximum|how old was|how long (?:have|has) [a-z]+ been|how many (?:years|months|weeks|days) older|how many (?:years|months) (?:old )?will [a-z]+ be when|exceed [\w ]+? by)\b/i.test(
      question,
    )
  ) {
    return 'derivation';
  }
  return 'enumeration';
}

/**
 * Build a multi-session derivation prompt for questions whose answer is a value
 * computed from specific numbers (a percentage, average, difference, or
 * min/max) rather than an enumeration. It mirrors the aggregation prompt's
 * two-step CoN skeleton and abstention boundary, but Step 1 asks the model to
 * identify the OPERANDS (the few numbers the question compares or combines)
 * instead of enumerating items, and Step 2 spells out the arithmetic the
 * question implies.
 */
export function buildDerivationQaPrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): string {
  return [
    'You are answering a question based on MULTIPLE conversation sessions.',
    'The answer is a value COMPUTED from specific numbers in the context.',
    'Read ALL context carefully.',
    '',
    'Work in two steps.',
    '',
    'Step 1 — Identify the specific numbers the question needs, one per line:',
    '  - <what the number means> | <the number>',
    '  - Identify ONLY the numbers this question compares or combines; ignore unrelated amounts, dates, and counts.',
    '',
    'Step 2 — Compute the final answer from those identified numbers:',
    '  - "what percentage" → part ÷ whole × 100.',
    '  - "average" → sum of the values ÷ number of values.',
    '  - "how much more/older/faster/earlier" or "how many years older/younger" → larger − smaller.',
    '  - "how long have I been [in/at/working] X" → total tenure − time spent before X.',
    '  - "how many years will I be when X happens" → current age + years until X.',
    '  - "how many … did I exceed … by" → actual − target.',
    '  - "minimum/maximum" → the smallest/largest identified value.',
    '  - "discount/cashback" → the percentage or amount the context states.',
    'End your response with a single line in the exact form:',
    '  Answer: <final answer>',
    '',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no relevant information at all.`,
    'Combining facts across several sessions is NOT a reason to abstain.',
    'If the answer can be computed from numbers already in the context, compute it. Needing to derive the answer is NOT a reason to abstain.',
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Legacy multi-session aggregation prompt: the pre-CoT inline-counting rules.
 * Unlike `buildAggregationQaPrompt`, it does not force step-by-step enumeration,
 * so the model collapses an "exchange" (return + pick-up) into one item and can
 * over-infer a related verb ("participated" as "led"). It is kept only as the
 * baseline for the MR aggregation ablation so the CoT prompt's contribution can
 * be measured against the exact behavior it replaced.
 */
export function buildLegacyAggregationQaPrompt(
  question: string,
  context: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): string {
  return [
    'You are answering a question based on MULTIPLE conversation sessions.',
    'The answer may require combining information spread across several sessions.',
    'Read ALL context carefully.',
    '',
    'Counting rules:',
    '- Identify the EXACT action the question asks about (e.g. "led" vs "participated"; "pick up" vs "return").',
    '- Count ONLY items matching that exact action.',
    '- "exchange" means returning the old item AND picking up a replacement: count BOTH the return and the pick-up (TWO items total).',
    '- The same event mentioned multiple times counts only once.',
    '',
    'Identify EVERY relevant item, deduplicate, and compute the final answer.',
    'Answer with ONLY the final answer (a number, name, or short list), with no explanation.',
    `Respond with exactly "${abstainToken}" ONLY if the context contains no relevant information at all.`,
    '',
    'Context:',
    context,
    '',
    `Question: ${question}`,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * Slice a string to at most `maxChars` UTF-16 code units without splitting a
 * surrogate pair. A naive slice can leave a lone high-surrogate code unit at the
 * boundary (when the cut lands between the two halves of an emoji or another
 * non-BMP character); JSON.stringify then emits it as a `\uD800`-style escape
 * that a lenient provider parser rejects as "unexpected end of hex escape".
 */
function sliceCodePointSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** Bound a session's length so aggregation injects signal without overflowing. */
export function truncateText(text: string, maxChars: number): string {
  const sliced = sliceCodePointSafe(text, maxChars);
  return sliced.length < text.length ? `${sliced}\n[truncated]` : sliced;
}

/**
 * Project a session-grouped context through the same transform `retrieveTurns`
 * applies to build `searchable`, so the projected groups index the exact array
 * admission sees.
 *
 * This mapping is the part that is easy to get silently wrong, and a wrong
 * mapping does not fail loudly -- it just concatenates a session with its
 * neighbour and the resulting prompt looks plausible. So the two steps mirror
 * `retrieveTurns` mechanically rather than approximating it:
 *
 *   1. `includeAssistant` is false, the default, drops assistant turns. A passage
 *      that selects a session carries the same `includeAssistant` flag, so the
 *      same turns are dropped here.
 *   2. Every surviving turn is truncated at `maxTurnChars` with `truncateText`.
 *
 * The turn text is the only identity available, so a passage whose text is not
 * present in the built `searchable` array is dropped. That can only happen if the
 * caller passed a `sessions` that does not correspond to `context`, and dropping
 * it degrades to the pre-existing neighbour expansion rather than mis-attributing
 * a turn.
 */
function projectSessions(
  sessions: string[][] | undefined,
  options: { includeAssistant: boolean; maxTurnChars: number },
): string[][] {
  if (sessions === undefined || sessions.length === 0) {
    return [];
  }
  const projected: string[][] = [];
  for (const session of sessions) {
    const turns: string[] = [];
    for (const turn of session) {
      if (!options.includeAssistant && !isUserTurn(turn)) {
        continue;
      }
      turns.push(truncateText(turn, options.maxTurnChars));
    }
    if (turns.length > 0) {
      projected.push(turns);
    }
  }
  return projected;
}

/** Matches the start of a `[date] role:` turn prefix. */
const TURN_BOUNDARY = /(?=\[\d{4}\/\d{2}\/\d{2}[^\]]*\] )/;

/** Cap for a verbose assistant turn when a session exceeds its budget. */
const ASSISTANT_HEAD_CHARS = 200;

/**
 * Bound a session's length while preserving user turns, which carry the facts.
 * Simple character truncation can drop later user turns (where dispersed evidence
 * such as an exchanged item lives) because a long assistant reply consumes the
 * budget first. This keeps every user turn that fits complete and caps assistant
 * turns.
 *
 * Three invariants make the budget actually usable, and the first two were
 * violated by an earlier version that stopped at the first user turn too large
 * to fit:
 *
 *  1. An oversized user turn is SKIPPED, never fatal. Later turns are frequently
 *     shorter and still carry evidence. Stopping returned with most of the
 *     allowance unspent: measured over 316 LongMemEval-S gold sessions, a median
 *     of 325 of 2000 characters survived.
 *  2. Capped assistant heads are admitted only when every user turn still to
 *     come is guaranteed to fit. A reply otherwise consumes the budget it exists
 *     only to contextualise, which is the exact failure this function was
 *     written to prevent.
 *  3. Budget left over after the complete turns is spent on the largest skipped
 *     user turn, admitted as a head. Rule 2 guarantees a reply never crowds out a
 *     fact, but it says nothing about budget that no turn could use whole: an
 *     ignored oversized turn left the allowance partially unspent, discarding
 *     evidence while doing so. See Pass 1.5 for the measurements.
 *
 * The marker is appended unconditionally, and the reason is worth stating because
 * the `if (truncated)` that used to guard it read as the safer spelling. Reaching
 * this point at all requires `text.length > maxChars`, and that condition alone
 * entails a loss:
 *
 *  - If some user turn was dropped or admitted as a fragment, the loss is direct.
 *  - Otherwise every user turn was kept whole, so the assistant guards are what
 *    decided the outcome. Each admitted head passed `used + head.length +
 *    suffix[i + 1] <= maxChars`, and the trailing turn (index `n - 1`) has
 *    `suffix[n] = 0`, so its guard is `used + head.length <= maxChars`. Summing the
 *    guards over the admitted turns telescopes to `textLength <= maxChars` -- which
 *    contradicts the condition for being here. So at least one guard failed, and a
 *    failed guard means an assistant turn was skipped.
 *
 * So every session that reaches the end of this function has lost something, and the
 * flag that used to record which path did so had one dead arm and five dead stores:
 * `tsc` reports it under `noUnusedLocals` as a value that is written and never read.
 * An exhaustive search over every session shape of up to eight user/assistant turns
 * with bodies of 0-8 characters and every budget from 1 to 300 -- 1,225,156 cases
 * that got past the early exit -- produced a session with nothing lost zero times.
 * The v8 report naming the final return as never executed was therefore describing
 * dead code, not a coverage artifact. Keeping the branch and writing a test that
 * pretends to reach it would have been the dishonest fix.
 */
export function truncateSession(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const turns = text.split(TURN_BOUNDARY).filter((s) => s.length > 0);
  const userChars = turns.map((t) => (/\] user:/.test(t) ? t.length : 0));

  // Pass 1 — decide which user turns survive. Facts live in user turns, so the
  // budget exists to hold as many COMPLETE ones as it can.
  const keep = turns.map(() => false);
  let reserved = 0;
  for (let i = 0; i < turns.length; i++) {
    const len = userChars[i]!;
    if (len > 0 && reserved + len <= maxChars) {
      keep[i] = true;
      reserved += len;
    }
  }

  // A session whose smallest user turn still exceeds the budget would retain no
  // facts at all; fall back to plain truncation so the head of the session,
  // which normally names its topic, is not lost.
  if (!keep.some(Boolean)) {
    return truncateText(text, maxChars);
  }

  // Pass 1.5 — spend any budget the complete turns left behind on the largest
  // user turn that did not fit whole, admitted as a head rather than discarded.
  //
  // Under the budget this function is called with, a session's user turns sum to
  // a median of 1,444 characters, so normally every turn fits and this pass does
  // nothing. It earns its keep only in the tail: over 344 LongMemEval-S
  // multi-session gold sessions, 64 (18.6%) contain a user turn too large for
  // the remaining budget, and dropping such a turn wholesale left real budget
  // unspent — a session could abandon its evidence turn while sitting on
  // hundreds of unused characters. Measured on the median of those cases, the
  // discarded turn is the session's only statement of its headline number.
  //
  // The complete turns are allocated FIRST and are never displaced: this pass
  // only ever adds a fragment, so it cannot trade a certain fact for a partial
  // one. `truncated` is already true whenever a user turn was dropped, so the
  // marker needs no new condition.
  const partial = turns.map(() => 0);
  const dropped = turns.map((_, i) => i).filter((i) => userChars[i]! > 0 && !keep[i]);
  if (dropped.length > 0) {
    // The largest dropped turn is the best candidate: user turns are short
    // acknowledgements or full factual narrations, and the budget only buys a
    // fragment, so starting from the fullest narration maximises the chance the
    // fragment lands on a fact. Ties resolve to the earliest turn for a stable
    // output across runs.
    let best = dropped[0]!;
    for (const i of dropped) {
      if (userChars[i]! > userChars[best]!) {
        best = i;
      }
    }
    const remaining = maxChars - reserved;
    if (remaining > 0) {
      partial[best] = remaining;
    }
  }

  // Pass 2 — emit in order, spending only what is left on capped assistant
  // heads. `suffix[i]` is the character total of the kept user turns after
  // position `i`, so admitting a head can never displace a fact.
  const suffix: number[] = new Array(turns.length + 1).fill(0);
  for (let i = turns.length - 1; i >= 0; i--) {
    suffix[i] = suffix[i + 1]! + (keep[i] ? userChars[i]! : 0) + partial[i]!;
  }
  const kept: string[] = [];
  let used = 0;
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]!;
    if (userChars[i]! > 0) {
      if (keep[i]) {
        kept.push(turn);
        used += turn.length;
      } else if (partial[i]! > 0) {
        // The head of a dropped turn, sized in Pass 1.5. `sliceCodePointSafe`
        // keeps a split surrogate pair out of the output.
        kept.push(sliceCodePointSafe(turn, partial[i]!));
        used += partial[i]!;
      }
      continue;
    }
    const head = sliceCodePointSafe(turn, ASSISTANT_HEAD_CHARS);
    if (used + head.length + suffix[i + 1]! <= maxChars) {
      kept.push(head);
      used += head.length;
    }
  }
  // Unconditional, and justified by the proof in this function's doc comment: every
  // path that arrives here has already lost something, so there is no untruncated
  // case left to distinguish. A branch on a flag here would have exactly one
  // reachable arm, which is dead code dressed as caution.
  //
  // Adding `\n[truncated]` does not mark the last turn: `TURN_BOUNDARY` splits on the
  // start of a turn and leaves the separator attached to its predecessor, so the
  // marker lands on a line of its own and `formatStructuredContext` can keep it with
  // the turn it belongs to.
  return kept.join('') + '\n[truncated]';
}

/**
 * Build a query-expansion prompt that asks the LLM to turn an abstract question
 * into the concrete object names whose mention would be evidence for the answer.
 * The expanded phrases are used for targeted recall of dispersed evidence
 * sessions. Emphasizing specific objects (not verbs or categories) is what
 * recovers sessions about e.g. "boots" from a question about "clothing".
 */
export function buildQueryExpansionPrompt(question: string): string {
  return buildQueryExpansionPromptWith(question, { decomposeConjunctions: false });
}

/**
 * Whether a query-expansion prompt decomposes conjoined operands. Default off,
 * so the graded path is unchanged until an ablation measures it. See
 * `buildQueryExpansionPromptWith` for what the instruction does and why it is
 * the intervention under test.
 */
type QueryExpansionOptions = {
  /**
   * Instruct the model to emit one phrase per operand when the question conjoins
   * two or more (`X and Y`, `X or Y`, `X vs Y`).
   *
   * The mechanism under test: fusion into a single phrase resolves retrieval
   * toward whichever operand happens to be present in the corpus, producing a
   * context that is topically saturated but factually half-complete. Fusing is
   * the current behaviour, and one question in LongMemEval-S (`6456829e_abs`,
   * "did I use chili or tomatoes?") fails exactly that way -- its context
   * contains the tomatoes and not the chili, and the model answers the
   * answerable half instead of abstaining.
   *
   * The fused phrase is RETAINED alongside the per-operand phrases. A corpus
   * where both operands co-occur in one turn should not be penalised, and the
   * offline counter-example sweep (`analysis/verdicts/p27-r4-prereg.md` §3.5)
   * found no question in the conjunctive cohort that depends on a single turn
   * carrying both operands -- so retention removes the only identified risk.
   */
  decomposeConjunctions?: boolean;
};

/**
 * Build the query-expansion prompt. `decomposeConjunctions` adds the
 * conjunction-decomposition instruction (R4); everything else is the shared
 * prompt, so the two variants differ in exactly the one instruction the ablation
 * exists to measure.
 */
export function buildQueryExpansionPromptWith(
  question: string,
  options: QueryExpansionOptions = {},
): string {
  const decompositionLines =
    options.decomposeConjunctions === true
      ? [
          'If the question asks about TWO OR MORE things joined by "and", "or", or "vs", list a SEPARATE phrase for EACH one, plus the combined phrase.',
          'Do NOT merge distinct operands into a single phrase; a merged phrase retrieves only the operand that happens to appear in the memory.',
        ]
      : [];
  return [
    'You are helping retrieve evidence from a conversation memory.',
    'Given a question, list the SPECIFIC CONCRETE PHRASES whose wording would appear in the evidence for the answer.',
    'For a question about a property of an entity (name, breed, speed, brand, occupation, time, place, amount), phrase the entity TOGETHER with that property.',
    'Do NOT list a bare category noun ("cat", "dog", "game", "shampoo") without its property; the bare noun also matches unrelated turns about the same entity.',
    'Do NOT invent names, titles, or terms that are not stated in the question; the evidence names the specific thing, not you.',
    ...decompositionLines,
    'Output ONLY a comma-separated list of short phrases, with no explanation and no numbering.',
    '',
    'Example:',
    'Question: What is the name of my cat?',
    "name of the cat, my cat's name",
    '',
    `Question: ${question}`,
    '',
    'Specific items:',
  ].join('\n');
}

/**
 * Temporal questions ask WHEN an event happened, so the answer turn must be
 * matched by the event itself (action verb + object + distinguishing detail),
 * not by a bare object noun that also occurs in unrelated turns about the same
 * object. Event-level phrases recover the specific "receive the chandelier from
 * my aunt" turn instead of the "research the chandelier's history" distractor.
 */
export function buildTemporalQueryExpansionPrompt(question: string): string {
  return [
    'You are helping retrieve the evidence event for a temporal question.',
    'Given a question about WHEN something happened, list the SPECIFIC EVENT descriptions whose wording would appear in the evidence turn.',
    'Each event is a short phrase combining the action verb and the object (and any distinguishing detail).',
    'Do NOT list bare object nouns; include the verb so the correct event is matched instead of another mention of the same object.',
    'Output ONLY a comma-separated list of short event phrases, with no explanation and no numbering.',
    '',
    `Question: ${question}`,
    '',
    'Specific events:',
  ].join('\n');
}

/**
 * Multi-session query expansion. A multi-session question counts or aggregates
 * past ACTIVITIES ("how many projects did I lead", "how many workshops did I
 * attend"), and its evidence sessions are recalled by the activity, not by a
 * bare object noun that also appears in unrelated sessions about the same
 * object. Activity-level phrases ("led a consumer-research project", "attended a
 * machine-learning workshop") therefore recover the specific evidence session
 * instead of the distractors that a bare noun ("projects", "workshops") pulls in.
 */
export function buildMultiSessionQueryExpansionPrompt(question: string): string {
  return [
    'You are helping retrieve evidence sessions for a multi-session question.',
    'Given a question about counting or aggregating past activities, list the SPECIFIC ACTIVITIES whose descriptions would appear in the evidence sessions.',
    'Each activity is a short phrase combining an action and its object (and any distinguishing detail).',
    'Do NOT list bare object nouns; include the action so the correct session is matched instead of another mention of the same object.',
    'Output ONLY a comma-separated list of short activity phrases, with no explanation and no numbering.',
    '',
    `Question: ${question}`,
    '',
    'Specific activities:',
  ].join('\n');
}

/**
 * Query-expansion prompt for derivation questions (percentage/average/
 * difference/min-max/elapsed/age). The activity-oriented expansion is wrong for
 * these: a question like "how old was I when Alex was born?" asks for a value
 * COMPUTED from operands (my age, Alex's age), and expanding it into events
 * ("Alex's birth") recalls the event session but never the session that states
 * the user's own age, which is usually a by-the-way aside in a topically
 * unrelated session. Listing the operands instead — and, for age-at-event
 * questions, the user's own age/birthday explicitly — makes the existing
 * retrieval surface the fact that the computation needs.
 */
export function buildDerivationQueryExpansionPrompt(question: string): string {
  return [
    'You are helping retrieve evidence sessions for a multi-session question whose answer is a COMPUTED value.',
    'Given the question, list the SPECIFIC FACTS the computation needs: the numbers, ages, dates, or durations the question compares or combines.',
    'Each fact is a short phrase that would appear in the evidence session (e.g. "my age", "my birthday", "Alex\'s age", "Alex\'s birth year").',
    'For a question about the user\'s age at an event ("how old was I when…", "how many years will I be when…", "how many years older…"), ALWAYS include a phrase for the user\'s OWN age or birthday.',
    'Output ONLY a comma-separated list of short phrases, with no explanation and no numbering.',
    '',
    `Question: ${question}`,
    '',
    'Specific facts to retrieve:',
  ].join('\n');
}

/** Parse a comma/newline/semicolon-separated list of phrases into a clean list. */
export function parseQueryExpansion(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Lexical variants for the content nouns whose evidence wording differs from the
 * question's wording.
 *
 * Why this exists. The LLM expansion restates the QUESTION's vocabulary: asked
 * for the "total number of siblings", it returns `sibling count`, `count
 * siblings`, `list siblings`. If the evidence never uses that word, every
 * retrieval channel shares the same blind spot — the bare-question centroid, the
 * expansion phrases, and turn recall (whose queries are `[question,
 * ...expansionQueries]`). Widening the query with the terms the evidence
 * actually uses is then the only way to reach it, since no amount of re-ranking
 * can surface a session that scores ~0 against every query.
 *
 * Design constraints, each of which rules out an alternative:
 *   - DETERMINISTIC. The embedding endpoint is not reproducible across calls, and
 *     retrieval is the one stage that must stay stable; a second sampling LLM
 *     call would add variance exactly where a boundary tie already decides the
 *     outcome. A fixed table keeps this a pure function.
 *   - OFFLINE. No API call, so it costs nothing per question and is fully
 *     unit-testable.
 *   - BOUNDED. It only extends the query list, which the caller already caps via
 *     `queryExpansionTopKPerQuery`, so injected context cannot grow unboundedly.
 */
const LEXICAL_VARIANTS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  // Relational nouns: the question names the relation, the evidence names the
  // relatives. Word-bounded so "brotherly"/"siblinghood" do not match. Each entry
  // also matches the MEMBERS, because a question can name one relative ("how many
  // sisters") and still need the others to complete the count — matching only the
  // collective noun would leave that case with no variants at all.
  [/\bsiblings?\b|\bsisters?\b|\bbrothers?\b/i, ['sister', 'brother']],
  [
    /\bparents?\b|\bmothers?\b|\bfathers?\b|\bmoms?\b|\bdads?\b/i,
    ['mother', 'father', 'mom', 'dad'],
  ],
  [
    /\bgrandparents?\b|\bgrandmothers?\b|\bgrandfathers?\b|\bgrandmas?\b|\bgrandpas?\b/i,
    ['grandmother', 'grandfather', 'grandma', 'grandpa'],
  ],
  [/\bspouses?\b|\bhusbands?\b|\bwives\b|\bwife\b/i, ['husband', 'wife']],
  [/\bchildren\b|\bkids?\b|\bsons?\b|\bdaughters?\b/i, ['son', 'daughter']],
];

/**
 * Widen a question with the terms the evidence is likely to use for its content
 * nouns. Returns a deterministic list, excluding variants already present in the
 * question (so a question that says "sisters" is not padded with "sister"), and
 * an empty list when nothing applies — which keeps the caller's query set
 * byte-identical to before for the vast majority of questions.
 */
export function expandLexicalVariants(question: string): string[] {
  const variants: string[] = [];
  const seen = new Set<string>();
  for (const [pattern, terms] of LEXICAL_VARIANTS) {
    if (!pattern.test(question)) {
      continue;
    }
    for (const term of terms) {
      // Skip a term the question already contains, so the caller gains reach
      // rather than a duplicate of a query it already issued. The check is
      // anchored to the term's own singular/plural forms: matching a bare prefix
      // would let "brother" suppress itself in questions that merely start with
      // it, and matching loosely would let "sister" suppress "sisters".
      const alreadyPresent = new RegExp(`\\b${term}(?:s|es)?\\b`, 'i').test(question);
      if (alreadyPresent || seen.has(term)) {
        continue;
      }
      seen.add(term);
      variants.push(term);
    }
  }
  return variants;
}

/**
 * The answer label a model writes ahead of its value: `answer: ...` or
 * `final answer: ...`, case-insensitively, on a line of its own. Scanned by hand
 * rather than matched with a regular expression: a flexible run of spaces around
 * the label is what a backtracking engine turns quadratic on a line that repeats
 * `answer:` or tabs.
 */
function labelledAnswer(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    let value = afterAnswerLabel(lines[i]!);
    if (value === undefined) {
      continue;
    }
    while (value.trim() === '' && i + 1 < lines.length) {
      i += 1;
      value = lines[i]!;
    }
    const candidate = value.trim();
    if (candidate !== '') {
      return candidate;
    }
  }
  return undefined;
}

/** The text after an `answer:` / `final answer:` label, or undefined when the line has none. */
function afterAnswerLabel(line: string): string | undefined {
  let cursor = 0;
  while (cursor < line.length && (line[cursor] === ' ' || line[cursor] === '\t')) {
    cursor += 1;
  }
  const folded = line.slice(cursor, cursor + 12).toLowerCase();
  let labelLength: number;
  if (folded.startsWith('final answer')) {
    labelLength = 12;
  } else if (folded.startsWith('answer')) {
    labelLength = 6;
  } else {
    return undefined;
  }
  cursor += labelLength;
  while (cursor < line.length && (line[cursor] === ' ' || line[cursor] === '\t')) {
    cursor += 1;
  }
  if (line[cursor] !== ':') {
    return undefined;
  }
  return line.slice(cursor + 1);
}

/**
 * Parse the LLM response; returns null when it abstains or returns empty.
 *
 * The single-session prompts now carry a chain-of-note instruction, so the model
 * may narrate its two steps and finish with an `Answer:` line. Prefer that
 * labelled line (the canonical final answer) and fall back to the whole response
 * only when no label is present, which keeps the pre-CoN "bare phrase" answers
 * working unchanged.
 *
 * `maxUnlabelledChars` bounds the narration safety net. Extractive answers are a
 * word, a name, a number, or a short phrase, so they get the tight default; a
 * generative recommendation may run a few sentences and passes a wider bound via
 * `parseRecommendationAnswer`.
 */
export function parseQaAnswer(
  raw: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
  maxUnlabelledChars: number = EXTRACTIVE_CONTRACT.maxUnlabelledChars,
): Answer {
  const trimmed = raw.trim();
  if (trimmed === '' || isAbstentionValue(trimmed, abstainToken)) {
    return null;
  }
  const labelled = labelledAnswer(trimmed);
  const candidate = labelled !== undefined ? labelled : trimNarration(trimmed, maxUnlabelledChars);
  if (candidate === '' || isAbstentionValue(candidate, abstainToken)) {
    return null;
  }
  return stripWrappingQuotes(candidate);
}

/**
 * Parse a generative recommendation response. Identical to `parseQaAnswer` except
 * that the narration safety net admits up to `RECOMMENDATION_CONTRACT`'s wider
 * bound: a 1–3 sentence recommendation legitimately exceeds the extractive
 * 200-character cap, and the net exists to stop a runaway generation, not to
 * truncate a good answer.
 */
export function parseRecommendationAnswer(
  raw: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): Answer {
  return parseQaAnswer(raw, abstainToken, RECOMMENDATION_CONTRACT.maxUnlabelledChars);
}

/**
 * Safety net for a reply that ignored the CoN output contract and wrote its
 * Step 1 notes out. The scaffolding lines — step headers, markdown headings,
 * bullets, ordered items — are dropped so the model's concluding sentence becomes
 * the answer, and a runaway generation is capped at a sentence boundary.
 *
 * The prompt-side contract in `conInstruction` is the actual fix; this only limits
 * the damage when the model ignores it. Measured on the `7a349da` run it recovers
 * little: of the 33 leaked responses only 4 contain the ground truth verbatim, and
 * 3 of those 4 carry it in prose (recoverable here) rather than in the notes.
 *
 * When stripping leaves nothing but scaffolding the ORIGINAL (capped) text is
 * returned rather than abstaining, because the one remaining ground truth does
 * live inside a bullet. The cap bounds the cost of that fallback: the production
 * leak it replaces ran to 33,504 characters of self-talk, which the judge cannot
 * grade and the diagnostics artifact cannot usefully store.
 */
function trimNarration(text: string, maxUnlabelledChars: number): string {
  const prose = text
    .split(/\r?\n/)
    .filter((line) => !isNoteLine(line))
    .join('\n')
    .trim();
  // When every line is scaffolding there is no prose to rescue, so fall back to
  // the capped original rather than answering with nothing.
  return capNarrationLength(prose === '' ? text : prose, maxUnlabelledChars);
}

/** True for a scaffolding line of a chain-of-note narration. */
function isNoteLine(line: string): boolean {
  const l = line.trim();
  return (
    l !== '' &&
    (/^\*{0,2}step\s*\d/i.test(l) ||
      /^#{1,6}\s/.test(l) ||
      /^[-*•]\s/.test(l) ||
      /^\d+[.)]\s/.test(l))
  );
}

/**
 * Cut an over-long answer back to its FIRST sentence.
 *
 * The first sentence, not the last: a runaway generation restates and then
 * second-guesses itself (`... the answer is a tie. Alternatively ...`), so the
 * earliest sentence is the closest thing to an answer the model produced before
 * it started talking to itself.
 */
function capNarrationLength(text: string, maxUnlabelledChars: number): string {
  if (text.length <= maxUnlabelledChars) {
    return text;
  }
  const head = text.slice(0, maxUnlabelledChars);
  const boundaries = ['. ', '.\n', '? ', '! ']
    .map((marker) => head.indexOf(marker))
    .filter((index) => index > 0);
  const cut = boundaries.length > 0 ? Math.min(...boundaries) : -1;
  return cut > 0 ? head.slice(0, cut + 1).trim() : head.trim();
}

/**
 * The marker a reasoning model's transport puts between its trace and its answer.
 *
 * Some OpenAI-compatible providers and proxies deliver a reasoning model's trace inside
 * `choices[0].message.content`, closed by this marker, instead of in a separate
 * `reasoning_content` field. `openai-compatible.ts` reads `content` and nothing else, so the marker
 * arrives as part of the text this parser reads.
 *
 * Run `46416614554`'s `c18a7dc8` is the measured case: the model copied its prompt back, wrote
 * `</think>`, and then `INSUFFICIENT_EVIDENCE` **on the same line** as the prompt's closing
 * `QUESTION:` sentence. `lastNonEmptyLine` therefore returned 100 characters of prompt with the
 * token glued to its end -- not a decision, so not an abstention, and scored as a wrong answer.
 * Unwrapping before the line rules run is what makes the text they read the text addressed to the
 * reader. `cortex-memory/src/parse.ts` carries the same rule for its own parser, which additionally
 * distinguishes a blank answer from a decline; this parser renders silence as `null` on both sides,
 * so it needs only the unwrap.
 *
 * The **last** marker, because a trace may quote the tag while explaining the protocol. No marker
 * means the input is returned unchanged, which keeps this inert on every artifact published before
 * it -- 120 of that run's 121 multi-session records carry no marker.
 */
const THINKING_TRACE_END = '</think>';

function afterThinkingTrace(raw: string): string {
  const end = raw.lastIndexOf(THINKING_TRACE_END);
  return end === -1 ? raw : raw.slice(end + THINKING_TRACE_END.length);
}

/**
 * Parse the aggregation response produced by `buildAggregationQaPrompt`. It
 * prefers the explicit `Answer:` label (the prompt's canonical final answer),
 * then falls back to the last non-empty line. The intermediate `Count:` line is
 * deliberately ignored because the prompt can emit it as part of the step-2
 * narration before the final `Answer:` line; matching `Count:` first would leak
 * the verbose narration into the extracted answer. If the last line is an
 * evidence bullet (the model never wrote a final answer), it abstains rather
 * than mistaking an item for the answer.
 */
export function parseAggregationAnswer(
  raw: string,
  abstainToken: string = DEFAULT_ABSTAIN_TOKEN,
): Answer {
  const trimmed = afterThinkingTrace(raw).trim();
  if (trimmed === '' || isAbstentionValue(trimmed, abstainToken)) {
    return null;
  }
  const labelled = labelledAnswer(trimmed);
  const candidate = labelled !== undefined ? labelled : lastNonEmptyLine(trimmed);
  if (candidate === '' || isAbstentionValue(candidate, abstainToken)) {
    return null;
  }
  return stripWrappingQuotes(candidate);
}

/** True when a value is the abstention marker, with or without wrapping quotes. */
function isAbstentionValue(s: string, abstainToken: string | undefined): boolean {
  if (abstainToken === undefined) {
    return false;
  }
  return stripWrappingQuotes(s).toUpperCase() === abstainToken.toUpperCase();
}

/**
 * The value a response carries when the response is nothing but one labelled
 * answer line (`Answer: 5`), or `undefined` when it carries anything else — a
 * preceding ledger, a trailing sentence, a second line.
 *
 * Anchored to the WHOLE response and deliberately NOT multiline. A `Step 1`
 * ledger followed by `Answer: UNANSWERABLE` is a reasoned abstention, and a
 * multiline match would reach past the reasoning, strip the label off the last
 * line, and report a bare skip — which is precisely the verdict the retry must
 * leave alone.
 */
function soleLabelledValue(raw: string): string | undefined {
  const match = raw.match(/^\s*(?:final\s+)?answer\s*:\s*(.+?)\s*$/i);
  return match === null ? undefined : match[1]!.trim();
}

/**
 * True when a response is a BARE abstention: the abstention token and nothing
 * else, meaning the model skipped the work rather than performed it.
 *
 * Measured on LongMemEval-S, 35 of 968 multi-session decisions are exactly this
 * — the token alone, 12 characters, no `Step 1` list and no `Step 2` reasoning.
 * They are a distinct defect from a reasoned abstention: the reasoned form is a
 * verdict the retry must respect, while the bare form is a contract violation
 * the retry exists to repair.
 *
 * The membership test is the parser's own (`isAbstentionValue`), applied to the
 * value the parser would extract rather than to the raw string. That agreement
 * is the point: the prompt contract ends with `Answer: <final answer>`, so the
 * labelled form is the one a compliant model writes, and testing the raw string
 * let `Answer: UNANSWERABLE` escape while `parseQaAnswer` — which strips the
 * label first — reported it as an abstention. The two disagreed about what an
 * abstention is, and the disagreement is measurable: on run 34791592602 every
 * TR and IE abstention (19 of 19) arrived in the labelled form, so the retry
 * was wired to a path that never produced a shape it could see.
 *
 * An empty string is never bare: it does not match the token, so it is an output
 * failure handled by the ordinary parse-failure path, not an abstention.
 */
export function detectBareAbstention(raw: string, abstainToken: string): boolean {
  // The marker a provider inlines between a reasoning model's trace and its answer is transport, and
  // `parseAggregationAnswer` beside it already unwraps it. This predicate did not, so on a run whose
  // transport inlines the trace the parser called a reply a decline while this said it was not bare --
  // and the retry this arms is the one measured on exactly that shape. `46416614554` / `c18a7dc8` is the
  // record; the product's three readers are held together by
  // `cortex-memory/src/__tests__/thinking-trace-classification.test.ts`.
  const trimmed = afterThinkingTrace(raw).trim();
  if (trimmed === '') {
    return false;
  }
  return isAbstentionValue(soleLabelledValue(trimmed) ?? trimmed, abstainToken);
}

/** Return the last non-empty line, or '' when it looks like an evidence bullet. */
function lastNonEmptyLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const last = lines[lines.length - 1];
  return last && !/^[-*•]/.test(last) ? last : '';
}

/** Remove one layer of surrounding single/double quotes. */
function stripWrappingQuotes(s: string): string {
  let start = 0;
  while (start < s.length && (s[start] === '"' || s[start] === "'")) start += 1;
  let end = s.length;
  while (end > start && (s[end - 1] === '"' || s[end - 1] === "'")) end -= 1;
  return s.slice(start, end);
}

/**
 * True when a `turnText`-rendered turn is a user statement. Facts live in user
 * turns (the user narrates their life events); assistant turns are verbose
 * generated responses that dilute retrieval, so the single-session path indexes
 * only user turns. The role follows an optional `[date]` prefix.
 */
export function isUserTurn(turn: string): boolean {
  return /(?:^|\]\s*)user:/.test(turn);
}

/**
 * True when a `turnText`-rendered turn is an assistant reply. Assistant turns
 * are verbose generated responses; for multi-session aggregation questions the
 * answer facts live exclusively in user turns, so assistant turns are removed
 * before retrieval to keep the session centroid and the injected context clean.
 * Turns WITHOUT a role prefix are kept (they carry no assistant marker), which
 * also preserves the plain-text turns used by unit tests and synthetic inputs.
 */
export function isAssistantTurn(turn: string): boolean {
  return /(?:^|\]\s*)assistant:/.test(turn);
}
