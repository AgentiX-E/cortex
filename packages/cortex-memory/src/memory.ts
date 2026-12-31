/**
 * `CortexMemory` — `cortex-core`'s value gates composed into one conformant
 * `MemorySystem`.
 *
 * This is the file that closes `AUDIT-CODE-VS-DOCS.md` §6. Before it existed,
 * `decideWrite` and `decideRetrieval` had no production caller, so the
 * cognitive layer was unreachable and every claim about it was untestable.
 *
 * The flow per question is:
 *
 *   turns -> admitSessions (decideWrite, per session) -> selectSessionBudget
 *         -> buildPrompt (per answer contract) -> LLM.complete -> parseAnswer
 *
 * Two properties are deliberate:
 *
 * 1. **No evidence means no LLM call.** When the gates admit nothing the answer
 *    is `null`. The reference pipeline reaches abstention by asking the model to
 *    notice an absence; here the absence is detected before the model is
 *    consulted, which cannot hallucinate and does not cost a request.
 * 2. **The contract is structural.** Plain object literals satisfy it, no class
 *    hierarchy is required, and every one of the six optional paths is declared
 *    by name rather than inherited from a base class.
 */
import type {
  Answer,
  AnswerRoute,
  EmbeddingCacheStore,
  LLM,
  MemoryType,
  MemoryValue,
  SessionAwareMemorySystem,
  ValueFunction,
} from '@agentix-e/cortex-core';
import {
  MemoryEmbeddingCacheStore,
  decideRetrieval,
  decideRetrievalCalibrated,
  leastRetained,
} from '@agentix-e/cortex-core';
import { applyScope, type QaScope, type ScopeCandidate } from './scope.js';
import {
  createMemoryObserver,
  errorTypeOf,
  MEMORY_SIGNALS,
  type MemoryObserver,
} from './observe.js';
import { augmentContext, type AugmentationReading, type AugmentRequest } from './augment.js';
import type { CortexSpan, TelemetryScope } from '@agentix-e/cortex-core/observability';
import {
  ANSWER_REFUSAL_MEANING,
  CITATION_INSTRUCTION,
  emptyCitationVerification,
  envelopeRoute,
  extractInlineCitations,
  promptDigestOf,
  verifyAnswerCitations,
  type AnswerEnvelope,
  type AnswerEnvelopeOptions,
  type AnswerRefusalReason,
  type EnvelopeEvidence,
  type EnvelopeUsage,
  type RetrievalCensus,
  type RetrievalOptions,
  type RetrievalReading,
} from './envelope.js';
import { lexicalRelevance } from './relevance.js';
import { conflictBlock, insertRelatedStatements } from './conflict.js';
import { supersededTurns, type SupersededMarks } from './superseded.js';
import type { AppendReport, Corpus, CorpusTurn } from './corpus.js';
import { admitSessions, selectSessionBudget, type AdmittedSession } from './sessionize.js';
import { annotateSessionBoundaries } from './turn-clock.js';
import {
  AdmissionCensusBuilder,
  admissionOptionsFrom,
  admitTurns,
  clockAwareValueFunction,
  type AdmissionCensus,
  type AdmissionOptions,
  type AdmittedTurn,
} from './admission.js';
import {
  ASSEMBLY_BY_CONTRACT,
  DEFAULT_MAX_PROMPT_CHARS,
  RENDERING_BY_CONTRACT,
  buildAuditPrompt,
  buildCommitPrompt,
  buildEchoPrompt,
  buildPrompt,
  buildRetryPrompt,
  buildSessionPrompt,
  buildShapePrompt,
  buildSupersedePrompt,
  buildTallyPrompt,
  rankedCandidates,
  type AssembledPrompt,
  type EvidenceOrdering,
  type TurnWindowCensus,
  type PromptContract,
  type PromptOptions,
} from './prompt.js';
import {
  buildRecoveryPrompt,
  isBareDecline,
  planAbstentionRecovery,
} from './abstention-recovery.js';
import { planReplyRepair } from './reply-repair.js';
import { prepareExtraction, type ExtractionCensus, type ExtractionPipeline } from './extraction.js';
import {
  buildSecondLookPrompt,
  digestOf,
  parseSecondLookQuery,
  readerSearchOptions,
  type DigestRow,
  type ReaderSearchOptions,
  type SecondLookVerdict,
} from './reader-search.js';
import {
  SearchIndex,
  assertLexicalAnalysis,
  assertLexicalWeighting,
  assertSearchCandidates,
  foldIndexCost,
  type IndexCost,
  type SearchCensus,
  type SearchIndexOptions,
} from './retrieval/search-index.js';
import { planEvidenceRoom, type WidthDecision } from './width.js';
import { resolveCappedTurn } from './resolution.js';
import {
  adjudicateSupersession,
  emptySupersessionCensus,
  parseSupersessionReport,
  type SupersessionRefusal,
  type SupersessionReport,
  type SupersessionRewrite,
  type SupersessionVerdict,
} from './supersede.js';
import { isTallyQuestion, parseTallyLedger, renderTally, tallyTotal } from './tally.js';
import {
  assembleSemanticUpdate,
  memoryForUpdate,
  semanticUpdateFrom,
  updateAppliesTo,
  type SemanticUpdate,
} from './semantic-facts.js';
import { renderTimeline, timelineOf } from './timeline.js';
import { renderEdgeValidity, edgeValidityOf } from './edge-validity.js';
import { buildLedger } from './aggregation/ledger.js';
import { parseEventSpec } from './aggregation/spec.js';
import { executeSpec } from './aggregation/execute.js';
import { renderAggregate } from './aggregation/render.js';
import { buildSpecPrompt } from './aggregation/plan-prompt.js';
import { authoriseSpecSubstitution } from './aggregation/authorization.js';
import type { SpecAuthorization } from './aggregation/authorization.js';
import { parseAnswer, voteAnswers, type Vote } from './parse.js';
import type { CortexMemoryOptions, RoleCensus, TurnCapRoute } from './types.js';
import { TURN_CAP_ROUTES } from './types.js';
import type { MemoryLearningLoop } from './learning-loop.js';
import type { CoEvoLoop } from './coevolution/loop.js';
import type { NightlyInduction } from './induction/engine.js';

/**
 * How many semantic updates one instance holds before it evicts the oldest.
 *
 * Eight rather than a size in characters, because the unit that matters is the prompt: a window that still
 * carries nine authorised records is a window the reader has to resolve nine changes in, and the failures
 * this mechanism is aimed at are single substitutions. The bound is also what keeps the per-prompt block
 * bounded, which is the one property a prompt option has to have.
 */
const SEMANTIC_UPDATES_MAX = 8;

/**
 * One entry in the semantic store, holding both the knowledge and the memory that represents it.
 *
 * ## Why the block is stored rather than rendered on read
 *
 * `assemble` is deterministic in the four things it is given — the unit, the rank, `learnedAt` and `omitFrame`
 * — and all four are fixed at absorption. Rendering on read would therefore recompute a constant once per
 * prompt, and the two costs are not the interesting part: the interesting part is that a store which renders on
 * read has two places where "what this entry says" is decided, and the store's own content field would drift
 * from the prompt's on the first change to either.
 *
 * The census is still accumulated **at read time**, because `served` and `withheld` are counts of what prompts
 * carried, not counts of what the store holds. Caching the block must not move those numbers, and the tests
 * that read them per `answer()` are what say so.
 *
 * ## Where the read count lives now
 *
 * On `MemoryValue.reads`, which is why the domain type grew the field. It lived here for one round: it is
 * the quantity `retentionRank` tie-breaks on, an observation the store makes and a count of windows rather
 * than of the entry's own content. Keeping it here made the eviction call pass `{ memory, reads }` into a
 * pure rule — a store-side count crossing into a function that should have needed nothing but the entry.
 *
 * The rule moved to `cortex-core` and the count went with it, which is the general form of that repair: a
 * quantity a domain rule ranks by is a quantity the domain has to be able to hold. This record keeps the
 * rendered block and the update it renders; the count is on the {@link MemoryValue} it holds.
 */
type StoredUpdate = {
  readonly update: SemanticUpdate;
  readonly block: ReturnType<typeof assembleSemanticUpdate>;
  /** The {@link MemoryValue} this update *is*: `type: 'semantic'`, built once at absorption. `reads` moves on use. */
  readonly memory: MemoryValue;
};

/**
 * The offer's size, counted the way the record counts the delivery.
 *
 * ## Why this is a module function and not two lines inside the method
 *
 * Because the unit is a decision and it is stated once. `§13.16.6` repaired it: this
 * counted **lines of the joined context** -- a turn whose content spans newlines
 * counted as several -- because the record derived its own count from a joined string
 * the same way, and the offer has to be counted on the same unit as the delivery for
 * the two to be comparable. Now that the capture is a turn list, both sides count
 * turns, and the offer's count is the admission layer's own list length rather than a
 * second derivation that could drift from it. Two call sites counting independently is
 * how units drift apart, which is the same argument `#admit` makes for applying the
 * session budget in one place.
 *
 * `chars` is unchanged and still the size of the same evidence: the sum of the turn
 * contents plus the separators a join would have inserted between them. It is computed
 * arithmetically rather than by joining, because joining builds the whole string -- up
 * to 506,338 characters on this arm -- to call `.length` on it.
 */
/** The two answers of one review pass, and whether they differ. */
type Review = { first: Answer; final: Answer; changed: boolean } | null;

/**
 * The role filter, resolved once at construction.
 *
 * Resolved rather than read from the options per call because "roles without a classifier" is
 * a state the constructor refuses: keeping the three fields together is what lets the filter
 * be a total function of a turn and a route instead of a sequence of presence checks.
 */
type RoleFilter = {
  /** The roles whose turns may reach the prompt. */
  readonly roles: ReadonlySet<string>;
  /** How a turn's role is read. `undefined` means the format could not be read at all. */
  readonly roleOf: (turn: string) => string | undefined;
  /** The routes the filter reaches. Absent means all six. */
  readonly routes?: readonly TurnCapRoute[];
};

function admittedEvidenceOf(admitted: readonly AdmittedTurn[]): { turns: number; chars: number } {
  let chars = 0;
  for (const turn of admitted) chars += turn.content.length;
  return { turns: admitted.length, chars: chars + Math.max(0, admitted.length - 1) };
}

/** Group retrieved evidence rows into session blocks, first appearance order preserved. */
function sessionsOf(items: readonly EnvelopeEvidence[]): string[][] {
  const grouped = new Map<string, string[]>();
  for (const item of items) {
    const existing = grouped.get(item.sessionId);
    if (existing === undefined) grouped.set(item.sessionId, [item.text]);
    else existing.push(item.text);
  }
  return [...grouped.values()];
}

/** The envelope for a refusal decided before any reader answer exists. */
function declinedEnvelope(
  route: AnswerRoute,
  reason: AnswerRefusalReason,
  detail: string,
  retrieval: RetrievalCensus,
  citationsEnabled: boolean,
  asOf: number,
  evidence: readonly EnvelopeEvidence[] = [],
  promptDigest: string | null = null,
): AnswerEnvelope {
  return {
    status: 'declined',
    reason,
    detail,
    citations: [],
    citationsEnabled,
    citationVerdicts: [],
    citationCensus: emptyCitationVerification().census,
    evidence,
    route,
    promptDigest,
    retrieval,
    asOf,
  };
}

/**
 * A `MemorySystem` whose retrieval is decided by `cortex-core`'s value gates.
 *
 * Declares all six of the optional routing paths, and the last one arrived by measurement rather
 * than by symmetry. `answerPreference` was omitted on the argument that "a value gate filters
 * *evidence*, while a preference question asks for a *suggestion*" -- true, and beside the point:
 * the flat path then answered those questions with a contract written for a different kind of
 * `question, and 30 preference questions in the archived arm read 20 correct with eight of the ten
 * failures replying that the evidence did not answer. `docs/PREREGISTRATION-PREFERENCE-ROUTE.md`
 * §1 counts the population and §4 states what the dispatch has to show.
 */
export class CortexMemory implements SessionAwareMemorySystem {
  readonly name: string;

  readonly #llm: LLM;
  readonly #now: number;
  readonly #options: CortexMemoryOptions;
  /** Telemetry emitter built once from the optional telemetry; the shared no-op when absent. */
  readonly #observer: MemoryObserver;
  /** The resolved role filter, or `undefined` when no roles were named. */
  readonly #roleFilter: RoleFilter | undefined;
  /** Per-question augmentation result, absent until an augmenter runs or when none are configured. */
  #augmentation: { block: string; readings: readonly AugmentationReading[] } | undefined;
  /** Scope and telemetry for the answering call in flight; read by the prompt augmentation step. */
  #questionScope: QaScope | undefined;
  #questionTelemetry: TelemetryScope | undefined;

  /**
   * Why each abstention happened, accumulated across every route that can decline.
   *
   * ## The five keys
   *
   * The five keys name five mutually exclusive outcomes of a question this arm was asked.
   * `empty` and `threshold` are machine-derived and consume no request; `llm` and `answered`
   * are the model's two outcomes; `failed` is a reader call that raised (a provider content
   * refusal, a transport exhaustion) before either outcome existed. Run `50347059442` is why
   * `failed` exists: question `46a3abf7` was refused by Zhipu's content filter on all four
   * passes, the harness recorded its substituted blank `''` as that question's answer, and a
   * census that stopped at the four return-site buckets summed to 480 against 484
   * question-answers -- so the artifact's own `census-unit` audit refused a legitimate run.
   * Counting the throw where it is caught keeps the identity "one outcome per question-answer"
   * true without the harness having to guess what the arm would have said, and without folding
   * a provider refusal into `llm` (which means the model declined).
   *
   * `threshold` is reachable **only** on the abstention route, because
   * `#retrievalAdmitted` is called from `answerAbstention` and nowhere else. On
   * every other route the key is present and stays `0`, which is a true statement
   * about those routes rather than a missing measurement.
   *
   * ## The scope, and why it changed
   *
   * This used to be a census of the **abstention route alone**:
   * `runBenchmark` dispatches `answerAbstention` **only** for
   * `capability === 'ABS'`, and `#reasons` was written in that one method. A
   * question declined on the session, temporal, assistant, preference,
   * knowledge-update or flat route was invisible here.
   *
   * ## What the narrow scope cost
   *
   * It was misread, and the misreading cost a whole round. The §12.5 artifact
   * carried `abstentionReasons.llm = 120`, and §55 read it as "the model declined
   * 120 times". §55.4 then made the next investigation "read the 30 ABS outputs
   * for a common decline pattern". Both readings are wrong in the same way:
   * `30 ABS questions x 4 runs = exactly 120`, ABS gold **is** abstention, and ABS
   * scored **30/30 correct** -- so those 120 calls are the capability passing, and
   * the artifact's own per-capability table said so all along
   * (`ABS: total=30 base=30 feat=30 b+f-=0`).
   *
   * Meanwhile the real loss is invisible to the narrow field: 449 of 470 non-ABS
   * questions abstained, and `answerAbstention` never ran for one of them. A
   * counter that reads like a run-wide census while measuring one route is how a
   * 95.5% non-ABS abstention rate came to be investigated as an ABS problem.
   *
   * It exists because those four outcomes were indistinguishable in every
   * artifact this project has produced. `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md`
   * §10.10 records what that cost: an arm at `retrievalThreshold: 0.25` moved
   * abstention `+46.40pp`, the movement was attributed to the retrieval gate, and
   * the gate had never closed once — it could not have, because the value at that
   * arming is the constant `0.5`. The `479` abstentions were all the model's. The
   * run's own output could not contradict the wrong reading, so the reading
   * survived until the gate was probed directly.
   *
   * ## Why the scope was widened rather than only documented
   *
   * §58 documented it: it made the narrow scope legible in the artifact and left
   * the counter alone, because the misreading came from the number and widening a
   * counter to fix a reading is how numbers get tuned. That was right for its
   * round, because nothing was yet measuring the loss the field could not see.
   *
   * §13 is what changed the premise. The ask experiment produced MR `13 -> 0` and
   * TR `16 -> 0` with `b-f+ = 0` on every capability, and every one of those
   * declines happened on a route this census did not cover. The artifact could not
   * say which route declined because the model declined: `turns` is `[]` by design
   * (this arm collects no retrieval trace) and `rawOutput` carries the text but
   * not the decision. Widening the counter is what makes the next hypothesis --
   * retrieval quality -- testable at all.
   *
   * The widening is instrumentation and not a behaviour change: `threshold` stays
   * `0` everywhere it did not already apply, no route gains or loses a gate, and
   * every prior artifact's accuracy numbers keep their meaning.
   *
   * `empty` is separated from `llm` because the two are repaired differently:
   * `empty` means the arm supplied no evidence to decline *from*, which is a
   * dataset- or write-gate-level problem and not a retrieval- or model-level
   * result.
   */
  readonly #reasons: {
    empty: number;
    threshold: number;
    llm: number;
    answered: number;
    failed: number;
  } = {
    empty: 0,
    threshold: 0,
    llm: 0,
    answered: 0,
    failed: 0,
  };

  /**
   * The bare-decline retry, counted.
   *
   * Two numbers rather than one, for the reason §13.105's null result lacked: "the pass did not fire" and "the pass
   * fired and changed nothing" are different findings about the same run, and a single tally collapses them.
   */
  readonly #bareRetries: { attempted: number; answered: number } = { attempted: 0, answered: 0 };

  /**
   * The second look, resolved once at construction and `undefined` when the build does not carry it.
   *
   * Resolved through {@link readerSearchOptions} rather than stored as handed in, because every field of
   * it is a bound on a prompt or on a bill and a hand-built caller can pass a `NaN` that compares false
   * against every total. The refusal happens once, at the place the value was chosen.
   */
  readonly #secondLookOptions: ReaderSearchOptions | undefined;

  /**
   * The extraction pipeline, when the caller named one.
   *
   * Read per answer rather than per turn, because it is the object the composition root also hands to the
   * erasure: a copy made here would be a second memo holding bytes nobody can erase.
   */
  readonly #extraction: ExtractionPipeline | undefined;

  /**
   * What the second look did, across every question this instance answered.
   *
   * Six counters rather than one pair, because each names a *paid* outcome the others cannot stand in
   * for. `refused` is a consultation the model answered `NONE` to and is the mechanism's own stop rule;
   * `empty` is a consultation that came back with no usable line at all, which is a bound in this stage's
   * own configuration rather than an answer; `unranked` is a question that reached the stage with no
   * signal to search by, which is a configuration finding rather than a model finding; `promoted` counts
   * sessions whose entry into the budget the second query is the only reason for, and it is the one
   * number that separates "looked twice" from "got a longer prompt".
   *
   * `promoted` **can only be non-zero when the session budget bites.** With `sessionBudget` unbounded --
   * which is what the registered gate carries, and what `null` resolves to in `provider.ts` -- the first
   * pass already holds every eligible session, so the final selection minus the first pass is empty by
   * construction rather than by the mechanism failing. Run `45989342121` is the reading that made this
   * explicit: `queries: 185, promoted: 0`. The counter is still the right counter; it is simply not
   * readable on a configuration with no budget to compete for, and a reader who takes that zero for a
   * verdict on the mechanism is reading `§208.10`'s shape one level down.
   *
   * Cumulative rather than per question. Every per-question slot on this class is cleared by
   * `#resetPerQuestion` because the arm reads it once per question; this one is read once per **run**,
   * and a slot that a decline cleared would report a mechanism that stopped firing on the questions it
   * declined -- which is `#reasons`' defect one level down.
   */
  readonly #secondLookCensus: {
    attempted: number;
    queries: number;
    refused: number;
    empty: number;
    unranked: number;
    promoted: number;
  } = { attempted: 0, queries: 0, refused: 0, empty: 0, unranked: 0, promoted: 0 };

  /**
   * The reply-contract repair, counted by kind.
   *
   * By kind rather than as one pair, because the two treatments are different sentences on disjoint populations
   * and a run that reports `attempted: 9, answered: 3` has said nothing about which repair earned the three. The
   * totals are derived in {@link replyRepairCensus} instead of being kept beside these two, so a counter that
   * stopped being incremented cannot leave a total that disagrees with its parts.
   */
  readonly #repairs: Record<
    'commitment' | 'echo' | 'shape',
    { attempted: number; answered: number; questions: string[] }
  > = {
    commitment: { attempted: 0, answered: 0, questions: [] },
    echo: { attempted: 0, answered: 0, questions: [] },
    shape: { attempted: 0, answered: 0, questions: [] },
  };

  /**
   * How many corrective consultations were attempted, and how many produced an answer.
   *
   * Separate from `#reasons` on purpose. That census counts one question once, and its four routes
   * are what every archived artifact was read through; folding a retry into it would either
   * double-count a question (`attempted` then `answered`) or hide the retry. These two numbers are
   * about the treatment, not about the question, and a run that reports `attempted: 15,
   * answered: 6` has said something a rate cannot: the pass fired and converted.
   */
  readonly #recoveries: { attempted: number; answered: number } = { attempted: 0, answered: 0 };

  /**
   * The membership audit, counted: how many times it ran, and how many answers it moved.
   *
   * ## Why `changed` and not `answered`
   *
   * The two sibling censuses above answer "did the pass fire, and did it produce something" -- both true for a
   * retry that returns the same answer it was given. This pass is different in kind: it is handed an answer that
   * already exists and its only product is a **difference**. A tally of "consultations that returned a value"
   * would therefore be a count of calls, which the transport section already carries, and the number a reader of
   * an audit run needs is the one that says the review disagreed with the first pass.
   *
   * ## Why it is a census on the instance and not a field on the record
   *
   * `#lastReview` holds one slot and is reset at the start of every question, so it describes the most recent
   * consultation and nothing else. A run-level reader that wants "how many answers the audit moved, and did that
   * help" needs the paired before/after per question, which the arm takes as a delta around each answer; this
   * counter is the monotonic side of that delta, exactly as `#recoveries` is for the recovery pass.
   */
  readonly #audits: { attempted: number; changed: number } = { attempted: 0, changed: 0 };

  /**
   * Ledgers the tally pass could not read, counted rather than logged.
   *
   * A refusal is not a failure of the run: it is the pass declining to answer from a list it could not
   * add. It is counted because a null result has two completely different explanations -- the pass never
   * fired, or it fired and every ledger was untagged -- and only the count separates them.
   */
  #tallyRefusals = 0;

  /** Plans the specification pass could not read, by refusal code, summed for the census. */
  #specRefusals = 0;

  /**
   * What the specification pass's authorization would have said, summed over every substitution it offered.
   *
   * ## Why this is recorded before the veto exists
   *
   * §13.365 registers a veto — substitute the plan's value only if the first answer's own token is among the
   * rows the plan selected — and the four numbers that decide it. The order matters and this campaign has paid
   * for getting it wrong twice: `support` was computed on every call and **dropped here**, so the relation the
   * veto is built from could not be measured after the run that needed it, and the arm would have to be
   * re-dispatched to learn whether the predicate had a population at all.
   *
   * So the arithmetic lands with no model call attached and no behaviour change: `authorized` is computed and
   * counted, and nothing acts on it yet. What that buys is the reading `V3` needs — *would the veto have
   * authorized the three known repairs* — from a run that was going to happen anyway, and the answer to
   * "does this predicate separate the two populations" before the dispatch that depends on it.
   *
   * `evaluated` counts substitutions the pass *offered*, so a plan that refused (`#specRefusals`) is outside
   * this population and `evaluated + refused = attempted` keeps the identity `auditCensus` already publishes.
   */
  readonly #specAuthorization: {
    evaluated: number;
    authorized: number;
    selected: number;
    supportHits: number;
    ledgerRows: number;
    tokens: number;
  } = {
    evaluated: 0,
    authorized: 0,
    selected: 0,
    supportHits: 0,
    ledgerRows: 0,
    tokens: 0,
  };

  /**
   * The supersession pass's counters: consultations issued, answers replaced, and every refusal by name.
   *
   * The identity is `attempted = replaced + Σ refusals`, and it is reconstructible from the artifact
   * rather than asserted in prose -- the same property `specified = attempted - refused` gives the
   * specification pass. The reasons are kept apart because two defects with one name is one defect the
   * census can no longer see: a run refusing everything on `not-in-evidence` is a fabricating reader,
   * and a run refusing everything on `agrees` is a reader that restated its own answer.
   */
  readonly #supersessions: {
    attempted: number;
    replaced: number;
    refusals: Record<SupersessionRefusal, number>;
    /**
     * Every substitution this build performed, in the order it performed them.
     *
     * Cumulative rather than a slot, because the arm reads this accessor **twice per answer** and takes the
     * difference: a slot would describe the last substitution of the run on every question after it, which is
     * the stale-beacon defect §13.145.6 rejected for the review counters. A list is what makes the difference
     * computable at all -- two counts can only say "one happened", and the value it happened to is the part
     * that decides whether the mechanism helped.
     *
     * Unbounded on purpose. The bound a caller cares about is per run (one entry per substitution, and a
     * substitution requires a consultation that was already billed), and truncating here would remove exactly
     * the long answers whose direction is hardest to guess from the shipped text.
     */
    rewrites: SupersessionRewrite[];
  } = emptySupersessionCensus();

  /**
   * The model's own output for the most recent call, before `parseAnswer`.
   *
   * ## Why the parsed answer is not enough
   *
   * Dispatch `37792539133` was the first real artifact to carry the
   * per-question roster §57 built. The roster arrived -- 120 records, one per
   * sampled question, with `answer` populated rather than uniformly absent --
   * and the read it was dispatched for still came back empty, because 115 of
   * those 120 records read `null`.
   *
   * `null` is correct and it is also the whole of the information. `Answer` is
   * `string | null`, and `parseAnswer` decides a decline from the **last
   * non-empty line only**, after stripping a label like `Answer:` and comparing
   * case-insensitively. So three distinct model behaviours arrive at the scorer
   * as one value: the bare token, a labelled token, and an explanation followed
   * by the token. The MR route lost 13 baseline-correct questions and the TR
   * route 16 in that run; which shape produced them is not recoverable, because
   * the text that would say so was a local in `#prompt` and died at
   * `parseAnswer`'s return.
   *
   * This is §57's defect one layer down, and §56's below that. §56: a value was
   * computed and never reached the field. §57: a value was computed and
   * discarded before the report layer saw it. Here: a value is computed and
   * then **replaced by its own summary**. `parseAnswer` is not wrong; treating
   * its output as a substitute for its input was.
   *
   * ## Why one slot rather than a list
   *
   * The benchmark asks one question at a time and reads this immediately after
   * the call, so a slot is the whole requirement and an accumulating list would
   * grow without bound on a 500-question run for a reader that never looks
   * backwards. The scope is stated in the name: this describes the **most recent
   * call**, not the run, and a caller that needs the run has to retain it the
   * way the arm retains its answers.
   *
   * ## Why `null` and not `''`
   *
   * `''` is an answer in this package -- a blank, wrong one -- and not an
   * abstention, which is the distinction `parse.ts` opens by naming. A default
   * of `''` would therefore present "no call has happened" indistinguishably
   * from "the model replied with nothing", on the one field whose purpose is to
   * stop two different model behaviours from collapsing into one value.
   */
  #lastRawOutput: string | null = null;
  /**
   * The two answers of the most recent review pass, or `null` when no pass ran.
   *
   * Kept because the mechanism §13.94 registers is "the audit changed the number", and a run that
   * only published its final answer could not tell a pass that never disagreed from one that never
   * ran. `lastReview()` reports it; the arm records it, which is what makes the mechanism legible
   * instead of inferred.
   */
  #lastReview: Review = null;
  /**
   * How the most recent vote resolved, or `null` when the route did not vote.
   *
   * Kept beside `#lastReview` and for the same reason: §13.101's mechanism is "a majority of
   * three consultations", and a run that published only the answer could not tell a vote that
   * never disagreed from one that never ran. `lastVote()` reports it; `voteCounts()` aggregates
   * it for the artifact, which is what makes prediction 1 of §13.101.4 checkable at all.
   */
  #lastVote: Vote | null = null;
  /**
   * How the most recent question's evidence budget was decided, or `undefined` when no arm asked.
   *
   * Four reasons rather than a character count, because a count alone cannot distinguish the two
   * findings a reader has to separate: **the plan looked and declined** (`identity`: the prefix already
   * covered every candidate, so the cap would remove nothing) and **the plan cut and delivered**
   * (`capped`). §14.126.2 clause 4 requires `width`/`reason` per question, and a mechanism whose
   * negative form is a closure decision cannot be scored from a number that reads the same when it
   * never fired.
   */
  #lastWidth: WidthDecision | undefined = undefined;
  /**
   * What the product's own retrieval did for the question being answered, when `index` is configured.
   *
   * Recorded for the same reason `#lastWidth` is: a stage whose configuration is described in the artifact
   * and whose behaviour is not visible anywhere is a configuration a run can claim without operating. The
   * pair that matters is `rerankCalls` beside `rerankDegraded` -- a reranker that failed and a reranker that
   * agreed produce one accuracy, and only this census separates them.
   */
  #lastIndex: SearchCensus | undefined = undefined;
  /**
   * The order the most recent prompt was cut from, and the question it was cut for.
   *
   * ## Why the question travels beside the ranking
   *
   * This is a single slot written once per question, and the two readers of it are a benchmark that asks
   * afterwards. A slot read one question late is the defect that made `BenchmarkWorkerPool` give every worker
   * its own instance (`§13.216`, `§13.220`): the numbers stay well-formed and describe another question. So the
   * accessor names the question it wants and a mismatch reads as absence, which turns "you asked about a
   * ranking this instance no longer holds" from an inference into a value.
   *
   * ## Why this is the selection's order and not the index's
   *
   * The delivery is already readable (`lastRetrievedContext`). What was missing is the part of the ranking the
   * room did not buy: a gold turn beyond the order was never placed, and one whose rank is beyond the delivery
   * was placed and cut. Those two license opposite increments, and telling them apart is the whole purpose
   * of this slot.
   *
   * It is written from `AssembledPrompt.ranking` -- the array `selectByRelevance` sorted -- and not from
   * `SearchIndex`'s pool, which is a **different order on purpose**: the selector quantises scores to a
   * `1e-4` grid and breaks the ties by arrival (`R1` needed that, because near-ties were swapping a budget
   * boundary on provider noise) and it scores turns the index deduplicated. Round 147 shipped the pool here
   * and `44768451597` contains the contradiction: `a1cc6108`'s gold turn sits at pool rank **199** on a
   * question whose window delivered **204** turns, which is impossible if the two are one order.
   */
  #lastRanking: readonly string[] = [];
  /** The question {@link #lastRanking} was built for, or `null` before any. */
  #lastRankingQuestion: string | null = null;
  /**
   * Whether the signal behind the current question's prompt was this instance's own index.
   *
   * The slot above is a statement about the **product**'s ranking, and a caller-supplied `relevanceFor` is the
   * caller's: the window is cut from it either way, but an accessor named `rankingCensusOf` on `CortexMemory`
   * claiming a ranking the caller built is the same overstatement `goldAccount` exists to prevent an artifact
   * from making. The builder reports the order in both cases -- it cannot tell them apart, and should not --
   * so the provenance is resolved here, where it is decided.
   */
  #rankingIsProductOwn = false;
  /**
   * What every index this instance built has cost, summed.
   *
   * The per-question census above answers what the current index did; this answers what the run has paid.
   * Two states rather than one, because the arm's artifact has to be able to say "no index was ever built"
   * (a run with no `index` configured) apart from "an index was built and its store saved nothing"
   * (`memoHits: 0`, which on a per-question corpus is the true count and a finding in its own right).
   */
  #indexCost: IndexCost | undefined = undefined;
  /**
   * What the write gate computed for every turn this instance was shown, accumulated.
   *
   * The sibling of `#indexCost`, and it answers the question the gate's configuration
   * could not: **did the threshold cut anything**. `types.ts` records the §49 repair that
   * made the two gate variables reachable; reachable and *reached* are different claims,
   * and until this field existed an artifact could only make the first one.
   *
   * Owned by the instance rather than computed per call because a run's question is asked
   * once, not five hundred times: a per-question census would be overwritten by the next
   * question, which is the defect `#indexCost` was added to fix one layer down.
   */
  readonly #admission = new AdmissionCensusBuilder();
  /**
   * The index options this instance actually uses, resolved once at construction.
   *
   * Differs from `options.index` in exactly one case -- an embedder with reuse on -- where it carries the store.
   * Kept as a resolved value rather than a getter because the difference is a decision, and a getter would hide
   * that a *mutable* store is being shared across every question this instance answers.
   */
  readonly #indexOptions: SearchIndexOptions | undefined;
  /**
   * Where this instance's vectors go, when reuse is on.
   *
   * One store per instance, never shared between instances: a bare embed function states no vector space, so a
   * store spanning two of them would hand one model's vectors to the other and the only symptom would be a
   * retrieval difference between two runs. Held so the store outlives every index the instance builds -- which
   * is the entire point, since each index lives for one question.
   */
  readonly #embedStore: EmbeddingCacheStore | undefined;
  /**
   * How every vote this instance resolved, counted by outcome.
   *
   * Three outcomes rather than two, because "unanimous" and "majority" are different facts about
   * the endpoint: a run whose votes are 121 unanimous did not vote at all in any useful sense,
   * and a run whose votes are mostly split is measuring a reader that disagrees with itself more
   * often than §13.100.2's two-run comparison suggested.
   */
  #votes: { unanimous: number; majority: number; split: number } = {
    unanimous: 0,
    majority: 0,
    split: 0,
  };

  /**
   * The evidence the reader was shown for the most recent call, or `null`.
   *
   * ## Why this exists
   *
   * §13 measured MR `13 -> 0` and TR `16 -> 0` with `b-f+ = 0` on every
   * capability, and the artifact could not say whether retrieval returned the
   * wrong evidence or none at all. Those are repaired in different places, and
   * the next hypothesis -- retrieval quality -- is untestable while the two
   * collapse into one reading. `QuestionRecord.turns` is `[]` on every record
   * because the arm supplies `retrieved: ''`, which is honest and also the
   * problem: the arm cannot report evidence nobody retained.
   *
   * ## Why one slot, and why `null` rather than `''`
   *
   * The benchmark asks one question at a time and reads this immediately after
   * the call, so a slot is the whole requirement; a list would grow without bound
   * on a 500-question run for a reader that never looks backwards. The scope is
   * stated in the name: the most recent call, not the run.
   *
   * `''` is an answer in this package and not an abstention, and here it would be
   * worse: an empty context is a real, diagnosable outcome -- it is what the
   * census's `empty` counts -- so `''` would present "the reader was shown
   * nothing" indistinguishably from "no call has happened". `null` says the
   * latter only.
   *
   * ## Why a list of turns and not the joined text, since §13.16.6
   *
   * It held `carried.map((turn) => turn.content).join('\n')` -- one string -- and
   * every reader split that string back into turns with `split('\n')`. The round
   * trip is lossy in one direction only: the split cannot tell a turn that contains
   * a newline from two turns. Run `38142407062` measured the cost -- of 17,341
   * roster entries across the MR questions, **14,724 (84.9%)** were continuation
   * lines of a turn whose content spans newlines, and the budget's "~143 turns" was
   * ~143 lines, about 22 turns at 6.6 lines per turn.
   *
   * The unit was wrong, not the measurements, and the repair is to stop destroying
   * the boundary: `assembled.carried` is in hand here, so the turn list is what is
   * stored. Re-encoding the boundary instead -- a sentinel separator, a quoted form --
   * would substitute one implicit encoding for another on content that is
   * model-generated free text, and no sentinel can be shown to be absent from it.
   *
   * `[]` is the old `''`: the reader was reached and carried nothing. `null` is
   * unchanged and still means no reader was reached.
   */
  #lastRetrievedContext: readonly string[] | null = null;

  /**
   * The roles the most recent window carried, or `null` when no classifier was injected.
   *
   * ## Why the filter needed an effect and not only a configuration
   *
   * `evidenceRoles` was recorded in every artifact as `evidenceRoles: ["user"]`, and a reader of that
   * line could not tell a filter that ran from one that was configured and never reached a route.
   * Screening run `43465626013` is where that ambiguity cost a round: its audit reported four windows
   * carrying an assistant turn, and separating "the filter stopped working" from "the audit read the
   * wrong set" required reconstructing four records by hand.
   *
   * `null` rather than an all-`unclassified` census when `roleOf` is absent, because the two say
   * different things: no classifier means this arm cannot answer the question at all, while
   * `unclassified: n` means it asked the classifier and got no answer. Collapsing them would make a
   * missing injection read as a corpus of unreadable turns.
   *
   * ## Same window as `#lastRetrievedContext`, by construction
   *
   * Both are written in {@link #recordCoverage} from the same `assembled.carried`, so
   * `sum(counts) + unclassified === total === lastRetrievedContext().length` holds as an invariant
   * rather than as a hope. A census taken one layer away — on the offer instead of the delivery —
   * would satisfy its own arithmetic and describe a different window, which is the `§13.262` split
   * between delivery and coverage arriving on a new field.
   */
  #lastRoleCensus: RoleCensus | null = null;

  /**
   * What the cap did to the turns the most recent prompt delivered.
   *
   * The field `MEASURE-TURN-WINDOW.md` §9.4 asks for: `P1` -- whether at least 90% of the turns the control
   * cut now carry an elision -- could not be read from the prompt text, because both parsers available
   * disagree with each other on 53 of 200 prompts before any mechanism is involved. Written from the same
   * `assembled` the window was rendered into, so the census and the delivered prompt cannot describe
   * different sets.
   */
  #lastTurnWindowCensus: TurnWindowCensus | null = null;

  /**
   * Which of the six paths the most recent question took, or `null` before any question.
   *
   * ## Why this survives a decline when every other per-question slot does not
   *
   * The other slots are **reader-side** readings, so a question that never reached a reader has no
   * reading and reports `null` — that is what {@link #resetPerQuestion} is for. The route is not a
   * reader-side reading: it is where the question **entered**, and it is known before any gate runs.
   * `answerSessions` on an empty session list declined, and "this question took the multi-session path
   * and closed before the reader" is exactly the fact that would have settled `43465626013` from the
   * artifact alone.
   *
   * ## Why the audit reads this instead of `capability`
   *
   * `capability` is the **dataset's** word for a question's shape (`IE`, `MR`, `TR`, `KU`, `ABS`); a
   * route is the **arm's** word for the path it took. They diverge precisely where an audit is most
   * likely to be wrong: `ABS` can carry `single-session-assistant`, and a `TR` question whose system
   * does not declare `answerTemporal` falls through to the flat path. An audit that inferred the route
   * from the capability would check `evidenceRoles` against a path the question never took.
   */
  #lastRoute: TurnCapRoute | null = null;

  /**
   * Why the most recent question ended without a reader answer, or `null` when it was answered.
   *
   * Written at the exits that decide it (`#declinedEmpty`, the retrieval gate, `#recordOutcome`) and cleared
   * when a new question enters a route. It is the typed reason the answer envelope reports for a `declined` or
   * `abstained` status; the string-returning methods keep returning `null` and never read it.
   */
  #lastDeclineReason: AnswerRefusalReason | null = null;

  /**
   * Every semantic update this instance has authorised, in absorption order.
   *
   * ## What is stored, and what it costs
   *
   * A {@link StoredUpdate} is a {@link SemanticUpdate} — a `KnowledgeUnit` with two facts and one `supersedes`
   * edge — plus the rendered block and the {@link MemoryValue} that represents it. Absorbing one costs no model
   * call: the substitution it describes was already made, and the construction is arithmetic over two strings
   * the verdict carried.
   *
   * ## Why this is not reset per question
   *
   * Every other slot in this class is a **reader-side reading**, so a question that reached no reader has
   * none. This is not a reading of the last question: it is the store's own knowledge, and a question about
   * a corpus the store has already seen a change in is exactly the question it exists for. {@link #lastRoute}
   * states the same rule from the other side.
   *
   * ## Why it is bounded, and what decides the victim
   *
   * A store that grows with every question is a leak, and one whose growth changes prompt bytes as the run
   * proceeds would make two repetitions of one question differ. Past {@link SEMANTIC_UPDATES_MAX} one entry
   * leaves, and since this round the choice is `retention.ts`'s rule rather than `shift()`: the ranking is
   * read from the entry's `MemoryType`, so a knowledge entry a window has carried outlives one no window has
   * seen, and an entry that is neither read nor recent is what goes. `dropped` counts it, so the bound is a
   * number a reader can compare against `absorbed` instead of inferring from the code.
   */
  #semanticUpdates: StoredUpdate[] = [];

  /** Dedup keys, so a corpus seen twice does not produce the same update line twice. */
  readonly #semanticKeys = new Set<string>();

  /** A monotone id for each frame, so two units cannot collide on fact ids. */
  #semanticSeq = 0;

  /**
   * What the semantic store did, as three counts.
   *
   * `absorbed` minus `dropped` is what is in hand; `applied` is how many prompts actually carried a line.
   * The three are separate because "the store has knowledge and no prompt used it" and "the store never got
   * any" are different reports, and a single counter would collapse them.
   */
  #semantic: {
    absorbed: number;
    dropped: number;
    matched: number;
    served: number;
    withheld: number;
  } = {
    absorbed: 0,
    dropped: 0,
    matched: 0,
    served: 0,
    withheld: 0,
  };

  /**
   * The evidence characters the most recent prompt carried, or `null`.
   *
   * ## Why this is not `#lastRetrievedContext.length`
   *
   * It is the size of what the prompt **carried**, after `fitToBudget` cut the
   * evidence to fit `maxChars`. The captured context is what was **offered** to
   * the builder, and the two differ whenever the budget binds -- which it did on
   * every question of run `38044858147`, where 506,338 characters of evidence met
   * a 24,000-character budget.
   *
   * So the artifact's `evidenceTurns` reports the offer and this reports the
   * delivery, and a reader who has only the first will overstate what the model
   * saw by whatever the budget removed. `§13.11.5`'s ranking question -- was the
   * gold turn inside what the model saw -- is asked of this field, not that one.
   *
   * `null` means no prompt has been built, for the same reason and with the same
   * distinction as `lastRetrievedContext`: a decline before the reader is reached
   * is not a prompt that carried nothing.
   */
  #lastPromptEvidenceChars: number | null = null;

  /**
   * The text handed to the model on the most recent call, or `null`.
   *
   * ## Why the text travels instead of a digest
   *
   * `§13.168.8` registers a fingerprint of the prompt on every record, to answer a
   * question two artifacts raised and neither could settle: why the provider's
   * prefix cache credited 6.47% and 11.16% of the prompt tokens where `§13.147.3`
   * predicted 60-80%. Equal fingerprints mean the four passes really did resend the
   * same request and the provider is the explanation; unequal ones mean the passes
   * were never repetitions.
   *
   * The digest itself is computed by `packages/cortex-eval/src/prompt-digest.ts`, and
   * not here, because this package imports no host API -- no `node:crypto`, no
   * `node:fs` -- which is the property the browser feasibility study rests on. The
   * text is one prompt, bounded by the evidence budget plus the instruction block,
   * and it lives exactly as long as this slot, so carrying it costs what
   * `#lastPromptEvidenceChars` already costs.
   *
   * ## Why this is not `#lastRetrievedContext` rejoined
   *
   * A rejoin reproduces the evidence section and loses the rest: the instruction
   * block, the question and the section headers are all part of what the provider
   * sees, and a fingerprint over the evidence alone would report "same request" for
   * two calls that differ in the question. `assembled.prompt` is the object the
   * model was handed, so this is the only value that can be hashed without a
   * reconstruction step that could disagree with it.
   *
   * `null` means no prompt has been built -- a decline before a reader was reached --
   * for the same reason and with the same distinction as the two accessors above.
   */
  #lastPromptText: string | null = null;

  /**
   * How much evidence admission produced for the most recent call, or `null`.
   *
   * ## Why the offer needs its own slot, and why §13.15 is the reason
   *
   * The roster holds the evidence the prompt **carried** since §13.15, and a size for
   * the delivery travels with it. What was lost in that change is the **offer**: the
   * context `#admit` produced, before any budget. Run `38142407062` showed the
   * consequence -- `evidenceTurns` fell from 3,016-4,528 to a median of 141, because
   * it is derived from the captured context and the captured context is now the
   * carried subset. The artifact could therefore no longer say how much evidence
   * existed, which is what `§13.11.3` reads and what makes the budget's effect
   * legible at all.
   *
   * So the offer is recorded as two numbers rather than as text. Text was what the
   * pre-`§13.15` capture held, and it was the wrong shape twice over: it was
   * unbounded (the 258 MB artifact of `§13.14`), and a *prefix* of it was carried,
   * so the roster could not name what the model read. Two numbers bound the artifact
   * and answer the question that was actually being asked.
   *
   * Counted the same way the record counts `evidenceTurns`, which is **lines** of the
   * joined context and not turns -- see `§13.16`. That unit is a defect and it is
   * registered; measuring the offer in the unit the rest of the artifact uses is what
   * keeps the two comparable until it is repaired.
   *
   * `null` means no call has happened, for the same reason the other slots are
   * nullable: a decline reached the machine and never a reader.
   */
  #lastAdmittedEvidence: { turns: number; chars: number } | null = null;

  /**
   * The transcript this instance holds, when the caller gave it one.
   *
   * Absent is the historical contract — every archived artifact ran with the harness passing `context` as an
   * argument — and it stays the default so that adding the corpus changed no published number. Present is
   * what makes `remember`/`askStored` meaningful: the memory stops being a function of its arguments and
   * becomes an object with state, which is what an installer expects of a memory library.
   *
   * Held as a `Corpus` rather than as a `Storage` because the two questions are different: "where do rows go"
   * belongs to the corpus (which is why it takes any `Storage`), and "what does a stored transcript look
   * like as `context[]` and `sessions[][]`" belongs here. A second copy of that mapping in this class is how
   * the two paths would come to disagree about order.
   */
  readonly #corpus: Corpus | undefined;

  constructor(options: CortexMemoryOptions) {
    // A filter that cannot run is refused here rather than silently kept. `evidenceRoles`
    // without a classifier would leave the artifact recording a filter the run never applied,
    // which is the inert-configuration class §10.10 recorded for the retrieval gate; an empty
    // list would admit nothing on every reached route, which is a decline every time.
    if (options.evidenceRoles !== undefined) {
      if (options.roleOf === undefined) {
        throw new Error(
          'evidenceRoles was named without roleOf: the filter has no way to read a role, so ' +
            'it would keep every turn while the configuration said it kept some. Supply the ' +
            'classifier, or drop evidenceRoles.',
        );
      }
      if (options.evidenceRoles.length === 0) {
        throw new Error(
          'evidenceRoles must name at least one role: an empty list admits no evidence on ' +
            'every route it reaches, which spends a decline per question and reads as a ' +
            'dataset with nothing in it. Omit the option to disable the filter.',
        );
      }
      // Resolved once, with `roleOf` narrowed to non-optional by the throw above, so no
      // later reader has to treat "roles without a classifier" as a state. A guard further
      // down would be unreachable through the public type and would cost a branch that no
      // test can enter -- §57.6's rule against safety nets that read as behaviour.
      this.#roleFilter = {
        roles: new Set(options.evidenceRoles),
        roleOf: options.roleOf,
        ...(options.evidenceRolesRoutes === undefined
          ? {}
          : { routes: options.evidenceRolesRoutes }),
      };
    }
    // §13.101's sample count. Refused rather than clamped for the reason every option here is:
    // a run dispatched at 2 would silently consult twice and report a configuration it did not
    // administer, and a count of 0 would return no answer at all.
    if (options.selfConsistency !== undefined) {
      if (!Number.isInteger(options.selfConsistency) || options.selfConsistency < 1) {
        throw new Error(
          'selfConsistency must be a positive integer: it is the number of consultations per ' +
            'question, and a count below 1 leaves the route with no answer to return.',
        );
      }
      if (options.selfConsistency > 1 && options.reviewPass === 'audit') {
        throw new Error(
          'selfConsistency and reviewPass: audit cannot both be on: the route would consult the ' +
            'model six times per question, and nothing has measured what the two passes do to ' +
            'each other. Choose one, or register the combination with its own prediction.',
        );
      }
    }
    // §13.334. Refused rather than resolved in favour of one of them, for the reason the
    // `selfConsistency` check above refuses its own combination: `reviewPass: 'recover'` and `'audit'` both put a
    // second consultation on the multi-session route, and the repair puts a third possibility on the same route.
    // A run that carried two of them could not say which one moved a question, and the two populations are not
    // even disjoint -- a decline that lists items is quoteable by `recover` and refusable by this pass.
    //
    // `reviewBareDecline` is deliberately NOT refused: `classifyReply` reads the bare shape first, so a reply this
    // pass acts on is never a bare decline, and the two treatments cannot both fire on one question.
    // The window needs the cap, and the refusal is here rather than in `prompt.ts` for the reason every
    // guard in this constructor is: a field that cannot act is a configuration line that names a treatment
    // the run never administered, and the artifact would then be the only thing claiming it. `'head'` is
    // exempt because it is what an absent field renders anyway -- there is nothing to refuse.
    if (options.turnWindow === 'match' && options.maxTurnChars === undefined) {
      throw new Error(
        "turnWindow: 'match' needs maxTurnChars: the window decides which characters of a turn a cap " +
          'keeps, and without a cap every turn renders whole. Dispatch the width with the window ' +
          '(CORTEX_MEMORY_MAX_TURN_CHARS=<width>[:<marker>[:match]]), or drop the window.',
      );
    }
    // Layering needs the cap for the reason the window does, plus one of its own: the two form ceilings are
    // ratios of `maxTurnChars`, so without a cap there is no scale to take a ratio of. The refusal is here
    // rather than in `prompt.ts` for the reason every guard in this constructor is: a field that cannot act
    // is a configuration line naming a treatment the run never administered.
    //
    // It tests the **explicit** value, and that is now load-bearing rather than incidental: `assembleMemory`
    // resolves the registered rendering, and it does so only where a width resolved too (`assemble.ts`'s
    // fourth term). So the default can never arrive here as `layered` without a cap, and a caller who
    // spelled the pair by hand still gets the refusal rather than a silent no-op.
    if (options.resolution === 'layered' && options.maxTurnChars === undefined) {
      throw new Error(
        "resolution: 'layered' needs maxTurnChars: the three form ceilings are ratios of the per-turn " +
          'width, so layering without a width has no scale. Dispatch the width with the resolution ' +
          '(CORTEX_MEMORY_MAX_TURN_CHARS=<width> and CORTEX_MEMORY_RESOLUTION=layered).',
      );
    }
    // The window and the excerpt form both decide *which characters* of a long turn the room keeps, so a run
    // carrying both would be two mechanisms competing for one slot and a movement could not be attributed to
    // either. Refused rather than ranked, the same shape as the `replyRepair` / `reviewPass` guard below.
    if (options.resolution === 'layered' && options.turnWindow === 'match') {
      throw new Error(
        "resolution: 'layered' and turnWindow: 'match' cannot both be on: the window chooses which " +
          'characters of a turn a cap keeps and the layered form chooses how long it is, so a prompt would ' +
          'carry two renderers and the reading could not say which one moved a question. Choose one.',
      );
    }
    if (options.replyRepair !== undefined && options.replyRepair !== 'off') {
      if (options.reviewPass !== undefined && options.reviewPass !== 'none') {
        throw new Error(
          'replyRepair and reviewPass cannot both be on: the route would carry two second consultations with ' +
            'overlapping populations, and nothing has measured what they do to each other. Choose one, or ' +
            'register the combination with its own prediction.',
        );
      }
    }
    this.name = options.name ?? 'cortex-memory';
    this.#llm = options.llm;
    this.#now = options.now;
    this.#options = options;
    this.#observer = createMemoryObserver(options.telemetry);
    // Calibrated retrieval reads `retrievalThreshold` in a different unit from
    // the raw gate: a calibrated probability lives in (0, 1), while the raw
    // utility tops out below 0.5 (DEFAULT_SOURCE_TRUST). Both endpoints are
    // inert — 0 answers from anything, 1 answers from nothing — and a NaN
    // compares false against every probability, silently closing the gate.
    // Refuse here, BEFORE the index early-return below: a refusal that waited
    // for the first question would surface after `remember()` had already
    // written to a caller's store. Raw mode keeps every value legal, including
    // the identity 0, so no published configuration is disturbed.
    if (options.calibratedRetrieval === true) {
      const t = options.gate.retrievalThreshold;
      if (!Number.isFinite(t) || t <= 0 || t >= 1) {
        throw new Error(
          'calibratedRetrieval requires gate.retrievalThreshold in the open interval (0, 1): ' +
            'it is a minimum calibrated probability. Endpoints are inert (always-open / ' +
            'always-closed) and a non-finite value closes the gate silently. ' +
            'Omit calibratedRetrieval to keep the raw-utility gate.',
        );
      }
    }
    // A route name the class does not know is refused here rather than silently never matching: a typo in
    // the gate-reach list would otherwise leave the gate unapplied while the artifact reported the list.
    if (options.retrievalGateRoutes !== undefined) {
      for (const route of options.retrievalGateRoutes) {
        if (!(TURN_CAP_ROUTES as readonly string[]).includes(route)) {
          throw new Error(
            `retrievalGateRoutes names ${JSON.stringify(route)}, which is not one of the six routes ` +
              `(${TURN_CAP_ROUTES.join(', ')}): a route the list cannot match is a gate the run believes it applied.`,
          );
        }
      }
    }
    // Resolved here rather than read through `#options` at each question, and *validated* rather than
    // stored as handed in: every field is a bound on a prompt or a bill, and a `NaN` compares false against
    // every total -- so a hand-built value would silently produce a stage that never stopped. Absent stays
    // absent, which is the first pass alone.
    this.#secondLookOptions =
      options.readerSearch === undefined ? undefined : readerSearchOptions(options.readerSearch);
    // The options form builds exactly one pipeline here, so the memo identity the class documents is
    // preserved; a pre-built pipeline passes through untouched. `assembleMemory` still withholds the
    // key (PREREGISTRATION-EXTRACTION.md §4 removed it after the 80.00% vs 95.00% reading).
    const extraction = options.extraction;
    this.#extraction =
      extraction === undefined
        ? undefined
        : 'propose' in extraction
          ? prepareExtraction(extraction)
          : extraction;
    this.#corpus = options.corpus;

    // The retrieval stack is resolved once, here, rather than per question, because one of the two things
    // resolved is a **mutable** store: a store created inside `#relevanceFor` would be a cache rebuilt with the
    // index it was meant to make cheap, and the census would report `reuse: true` on a run that never had one.
    // The second reason is the same one `#roleFilter` has: a configuration that only takes effect on some
    // questions is a configuration the artifact cannot describe.
    const index = options.index;
    // Validated here as well as inside `SearchIndex`, and **before** the branch below because that branch
    // returns: the index is built per question, so the constructor's refusal would surface after the first
    // `remember()` -- on a store that may already hold the user's data -- while the typo is in the call the
    // caller can read. Same function, so the two moments cannot give different messages.
    if (index !== undefined) assertLexicalWeighting(index.lexicalWeighting);
    if (index !== undefined) assertLexicalAnalysis(index.lexicalAnalysis);
    if (index !== undefined) assertSearchCandidates(index.candidates, index.k);
    if (index?.embed === undefined || index.reuse === false) {
      // A lexical index needs no store, and `reuse: false` is a claim about the embedder rather than an
      // omission -- the run says its model is not deterministic and the census has to agree with it.
      this.#indexOptions = index;
      return;
    }
    // A store the caller supplied is kept, not replaced.
    //
    // This used to be `store: new MemoryEmbeddingCacheStore()` unconditionally, which was wrong in two
    // directions at once. The smaller one: a caller passing a durable store (a file, a database) got an
    // in-memory map instead, silently, and the reuse it was buying across restarts never happened. The
    // larger one: `assemble.ts`'s `full` profile constructs one store and hands it to both the index and the
    // disclosure boundary, because erasure has to reach the entries the index wrote -- and with the store
    // replaced, the boundary's eraser was pointed at a map nothing ever filled. The measurement is in
    // `assemble.test.ts`: `removed.vectors` read `0` over a sentence the index had embedded, while every
    // row-based count said the erasure was complete.
    this.#embedStore = index.store ?? new MemoryEmbeddingCacheStore();
    this.#indexOptions = { ...index, store: this.#embedStore };
  }

  /**
   * The resolved role filter, or `undefined` when this route's evidence is unfiltered.
   *
   * Reach is resolved per route rather than once at construction because one instance serves
   * every route in a run: a filter decided at construction would either reach all six or none,
   * and §13.83 registers two.
   */
  #roleFilterForRoute(route: TurnCapRoute): RoleFilter | undefined {
    const filter = this.#roleFilter;
    if (filter === undefined) return undefined;
    if (filter.routes !== undefined && !filter.routes.includes(route)) return undefined;
    return filter;
  }

  /**
   * The turns a route may build its evidence from: the admitted ones, minus the roles the
   * filter excludes.
   *
   * Applied **after admission and before selection**, which is where the room is spent. A
   * filter applied at admission would move the write gate, and one applied after capture
   * would leave the artifact describing evidence the reader never saw.
   *
   * The order is preserved and no turn is rewritten, so the surviving turns keep their
   * ordinals and the selection sees the same content it would have seen.
   */
  #turnsForRoute(turns: readonly AdmittedTurn[], route: TurnCapRoute): AdmittedTurn[] {
    const filter = this.#roleFilterForRoute(route);
    if (filter === undefined) return [...turns];
    return turns.filter((turn) => {
      const role = filter.roleOf(turn.content);
      return role === undefined || filter.roles.has(role);
    });
  }

  /**
   * The sessions a route may build its evidence from, with each session filtered and any
   * session left empty dropped.
   *
   * `size` is recomputed rather than carried: it is the cached count the session budget spends
   * against, so a stale size would make the budget reserve room for turns the filter removed
   * and spend it on nothing -- a defect that shows up as a window wider than the evidence in it.
   */
  #sessionsForRoute(sessions: readonly AdmittedSession[], route: TurnCapRoute): AdmittedSession[] {
    if (this.#roleFilterForRoute(route) === undefined) return [...sessions];
    const kept: AdmittedSession[] = [];
    for (const session of sessions) {
      const turns = this.#turnsForRoute(session.turns, route);
      if (turns.length === 0) continue;
      kept.push({ index: session.index, size: turns.length, turns });
    }
    return kept;
  }

  /**
   * The model output of the most recent call, or `null` if the model was not
   * consulted for it.
   *
   * `null` covers two cases that a caller must not confuse, and the way to tell
   * them apart is `abstentionReasons()` rather than this field: no call has
   * happened yet, or the last question was declined by the machine before the
   * model was reached. Both mean "there is no model text for the last question",
   * which is what this field reports.
   */
  lastRawOutput(): string | null {
    return this.#lastRawOutput;
  }

  /**
   * The optional product-side learning loop (issue #1's feedback -> credit ->
   * calibration chain), or `undefined` when the host did not inject one.
   *
   * Returned from the option rather than copied into a field: the loop owns
   * its own verdicts, windows and settled ids, and the host that injected it
   * may also hold the same reference to report feedback and settle credit.
   * Reading it here is what makes the capability reachable from the product
   * entry (`CortexMemory`) while leaving every answer path byte-identical for
   * hosts that never opt in.
   */
  learning(): MemoryLearningLoop | undefined {
    return this.#options.learning;
  }

  /**
   * The optional co-evolution loop, or `undefined` when the host did not inject
   * one. Returned from the option for the same reason as `learning()`: the host
   * owns the receipts and settles them out of band, and no answer path reads it.
   */
  coevolution(): CoEvoLoop | undefined {
    return this.#options.coevolution;
  }

  /**
   * The optional nightly induction engine, or `undefined` when the host did not
   * inject one. Its graph is never consulted by the prompt builder.
   */
  induction(): NightlyInduction | undefined {
    return this.#options.induction;
  }

  /**
   * The most recent review pass's two answers, or `null` when none ran.
   *
   * `first` is what the multi-session route would have returned without §13.94, and `final` is what
   * it returned. `changed` compares the two answers as `Answer` values, so an audit that restated
   * the same number in different words reads as unchanged — which is the question the mechanism
   * asks: did the pass move the answer, not did it move the prose.
   */
  lastReview(): Review {
    return this.#lastReview;
  }

  /**
   * How the most recent multi-session vote resolved, or `null` when the route consulted once.
   *
   * `chosen` is the answer the route returned (unless the review pass replaced it, which cannot
   * happen while both are on because the constructor refuses the combination). `agreement` is the
   * largest share of samples that agreed, and `split` marks the questions where no answer held a
   * majority and the first pass was returned.
   */
  lastVote(): Vote | null {
    return this.#lastVote;
  }

  /**
   * How the most recent question's evidence budget was decided, or `undefined` when the arm asked for none.
   *
   * Returned by value rather than as a live reference, for the reason `voteCounts()` is: the arm
   * serialises this straight into its artifact, and a caller holding the object could otherwise change
   * what a later reading attributes to this question.
   *
   * `reason` is the field to read first. `capped` is the only one that means the mechanism acted;
   * `identity` means it looked and the prefix already covered every candidate; `unsignalled` means the
   * question shares no content term with anything retrieved, which is the population the cut must not
   * touch; `empty` means there was nothing to rank.
   */
  lastWidth(): WidthDecision | undefined {
    const decision = this.#lastWidth;
    if (decision === undefined) return undefined;
    return decision.plan === undefined
      ? { reason: decision.reason }
      : { reason: decision.reason, plan: { ...decision.plan } };
  }

  /**
   * What the product's own retrieval did for the most recent question.
   *
   * `undefined` is three states and the arm must not conflate them: `index` was not configured, the question
   * was declined before any index was built, or the signal came from `relevanceFor` and the product was not
   * the one ranking. The census exists for the fourth state -- an index that was built -- where
   * `rerankCalls` beside `rerankDegraded` is the pair that separates a reranker that agreed from one that
   * returned its input because it failed.
   *
   * Returned by value, for the reason `lastWidth()` is: the arm serialises this straight into its artifact.
   */
  lastIndexCensus(): SearchCensus | undefined {
    const census = this.#lastIndex;
    return census === undefined ? undefined : { ...census, channels: [...census.channels] };
  }

  /**
   * The order the room was spent from for `question`, best first, or `undefined` when there was none.
   *
   * ## What this is the order *of*
   *
   * The candidates the selection sorted, in the selection's order -- not the delivery (`lastRetrievedContext`)
   * and not the index's pool. The three differ: the delivery is a permutation of the order's prefix, and the
   * pool is the index's own exact order before the `1e-4` quantisation and arrival tie-break the selector
   * applies. A rank is only readable as "where the room stopped" if it is a position in the order the room
   * was spent from, which is why the field this reads is the selector's array.
   *
   * ## The two absences this keeps apart
   *
   * `undefined` means there is no order to report: the signal came from the caller's `relevanceFor`, this
   * instance never answered this question, or the answer was a clip with no ranking at all. `[]` would mean an
   * order that held nothing, which is a finding about the corpus. Only the absent instrument is silent; a
   * window that fitted its whole corpus reports its order in full, so `length === delivered` states that the
   * room did not bind instead of leaving the reader to infer it from a silence.
   *
   * ## Why the question is a parameter rather than a field
   *
   * A caller reading "the last ranking" after a pass gets the last question's, silently, which is how a
   * 500-question artifact comes to explain every question with one question's evidence. Naming the question
   * makes that mistake unrepresentable: the answer is about the ranking this instance holds **for that
   * question** or it is `undefined`.
   *
   * ## What it is for
   *
   * `goldRanks` in a benchmark artifact: `-1` is "the ranking never surfaced this gold turn" and a positive
   * rank beyond the delivery is "surfaced and cut by the room". The first is repaired by a different ranking,
   * the second by a wider room, and `goldOverlap.carried < total` cannot tell a reader which one happened --
   * which is the reading `S18`'s pair was misread as, at sixteen of 121 multi-session questions.
   *
   * Returned by value, for the reason every census on this class is: the arm serialises it into its artifact.
   */
  rankingCensusOf(question: string): readonly string[] | undefined {
    if (this.#lastRankingQuestion !== question) return undefined;
    return [...this.#lastRanking];
  }

  /**
   * What this instance's own retrieval has cost, across every index it built.
   *
   * The sibling of {@link lastIndexCensus}, and the one an arm reads: a per-question census is overwritten
   * by the next question, so a run's bill cannot be recovered from it after the fact. `undefined` means no
   * index was ever built — `index` was not configured, every question was declined before one was, or the
   * signal came from `relevanceFor` and the product was not the one ranking.
   *
   * Returned by value, for the reason every census on this class is: the arm serialises it straight into
   * its artifact.
   */
  indexCost(): IndexCost | undefined {
    const cost = this.#indexCost;
    return cost === undefined ? undefined : { ...cost };
  }

  /**
   * Every vote this instance resolved, counted by outcome. A copy, for the reason the abstention
   * census is returned by value: the arm serialises this straight into its artifact.
   */
  voteCounts(): { unanimous: number; majority: number; split: number } {
    return { ...this.#votes };
  }

  /**
   * What the write gate computed for every turn this instance has been shown, and what it did.
   *
   * ## The question this answers, and the one it does not
   *
   * It answers **did the threshold cut anything**: `rejected > 0` is that statement, and
   * `distinct` is the companion fact that the value function produced more than one value to
   * cut between. It does **not** answer whether the cut was a good idea — that is an
   * accuracy question, and this artifact field exists so that a paired run can attribute an
   * accuracy change to a gate that demonstrably operated rather than to one that was merely
   * configured.
   *
   * ## Why the criterion is not "some admitted turns are below the threshold"
   *
   * Because that is arithmetically impossible: the admission test is `value >= threshold`,
   * so every admitted turn is at or above the cut, and a census of the admitted set would
   * report `rejected: 0` for every configuration that ever ran. The counts here are over
   * **candidates**, which is what makes the statement falsifiable — a run whose
   * configuration is a pass-through reports `rejected: 0` and is visibly a non-experiment.
   *
   * ## Why `threshold` is read at the end rather than captured per call
   *
   * The gate is fixed at construction, so the two are the same number on this class. It is
   * read from the live options rather than remembered because the census is a description
   * of the gate that is *running*, and a remembered copy is a second place for it to drift.
   */
  admissionCensus(): AdmissionCensus {
    return this.#admission.census(this.#options.gate.threshold);
  }

  /**
   * The evidence the reader was shown for the most recent call, or `null`.
   *
   * One element per turn the **prompt carried**, in the order the prompt printed
   * them, each element the turn's whole content. It is the same list the assembler
   * selected, so a record built from this agrees with what the reader actually
   * received rather than with a re-rendering of it.
   *
   * ## Why this is a list of turns rather than the joined text, since §13.16.6
   *
   * It returned the carried turns **joined with newlines** until §13.16.6, and every
   * reader of it -- the arm's roster, the coverage measurement, the two offline
   * readers in `tools/` -- split the string back into turns on the same newline. A
   * turn whose content spans newlines is then indistinguishable from several turns,
   * and the caller cannot recover the boundary. Run `38142407062` measured it: 84.9%
   * of the MR roster's entries were continuation lines, and every count named "turns"
   * was a count of lines, by about 6.6 lines per turn on this data.
   *
   * The list is the assembler's own, so the boundary is never destroyed rather than
   * destroyed and re-guessed. It is `readonly` because the caller does not own it and
   * a mutation here would alter the evidence another reader holds.
   *
   * `[]` is "the reader was reached and carried nothing", which the joined form
   * spelled `''`. A turn whose content contains a newline is a single element; that
   * is the whole of the repair.
   *
   * ## "Carried" rather than "admitted", since §13.15
   *
   * This returned the **admitted** turns until §13.15, which is a superset whenever
   * the prompt budget binds -- and it bound on every question of run `38044858147`.
   * The docstring above it claimed the carried set all along ("which turns reached
   * the reader", "the same turns the prompt carried"), so the accessor was the one
   * place where the artifact's roster and the artifact's size described different
   * runs, and a reader comparing the gold turn against the roster was comparing it
   * against evidence the model never saw.
   *
   * The order is the prompt's own, which is chronological. With a relevance signal
   * the selection is not a prefix, so this list is the only place the carried set is
   * nameable at all.
   *
   * `null` means no call has happened, or the machine declined before a reader
   * was shown anything. It does **not** mean an empty context was shown; that is
   * the census's `empty`, and the two are different outcomes this accessor keeps
   * apart. A prompt that carried no evidence reports `[]` -- the reader was reached
   * and shown nothing -- which is a third state and is why this is not `null`.
   */
  lastRetrievedContext(): readonly string[] | null {
    return this.#lastRetrievedContext;
  }

  /**
   * Which of the six paths the most recent question took, or `null` before any question.
   *
   * Read instead of inferring a route from a dataset's `capability`, because the two are different
   * vocabularies and they diverge exactly where an audit is most likely to be wrong: a `TR` question on a
   * system that does not declare `answerTemporal` takes the flat path, and an `ABS` question can carry
   * `single-session-assistant`. An audit that checked `evidenceRoles` against a capability would be
   * checking it against a path the question never took — which is one of the two readings screening run
   * `43465626013` could not distinguish.
   *
   * Not cleared by a decline: see {@link #lastRoute}.
   */
  lastRoute(): TurnCapRoute | null {
    return this.#lastRoute;
  }

  /**
   * Why the most recent question ended without a reader answer, or `null` when it was answered.
   *
   * The typed decline the envelope reports: `no-evidence`, `below-threshold` or `no-answer`. Scope and
   * policy refusals are decided by the envelope before any route is entered and are reported there.
   */
  lastDeclineReason(): AnswerRefusalReason | null {
    return this.#lastDeclineReason;
  }

  /**
   * Read-only retrieval over the stored corpus, under a scope and host policy.
   *
   * Returns ranked evidence with span ids (the corpus turn identity), session/ordinal provenance and the
   * deterministic lexical score, or a typed scope refusal. Nothing here calls a reader and nothing mutates
   * a per-question slot, so a UI, an auditor or an independent citation evaluator may call it alone. The
   * integrated answer path calls this same method, so both observe one ranking for one input.
   */
  async retrieve(question: string, options: RetrievalOptions = {}): Promise<RetrievalReading> {
    if (options.k !== undefined && (!Number.isInteger(options.k) || options.k <= 0)) {
      throw new Error(
        `retrieve options.k must be a positive integer, got ${String(options.k)}: a depth that selects ` +
          'nothing would report a working retrieval that found no evidence.',
      );
    }
    const route = envelopeRoute({
      capability: options.capability,
      questionType: options.questionType,
    });
    const scope = options.telemetry;
    const span = this.#observer.span(MEMORY_SIGNALS.retrieveSpan, { 'cortex.route': route }, scope);
    try {
      return await this.#retrieveScoped(question, options, route, span, scope);
    } finally {
      span.end();
    }
  }

  /** Retrieval body of {@link retrieve}, below the retrieval span. */
  async #retrieveScoped(
    question: string,
    options: RetrievalOptions,
    route: AnswerRoute,
    span: CortexSpan,
    scope: TelemetryScope | undefined,
  ): Promise<RetrievalReading> {
    const stored = await this.#requireCorpus('retrieve').turns();
    const candidates: ScopeCandidate[] = stored.map((turn) => ({
      id: turn.id,
      sessionId: turn.sessionId,
      ordinal: turn.ordinal,
      text: turn.text,
      at: turn.at,
    }));
    const filterSpan = this.#observer.span(
      MEMORY_SIGNALS.retrieveFilterSpan,
      {
        'cortex.candidates.in': candidates.length,
        'cortex.visibility.scope': options.scope === undefined ? 'absent' : 'provided',
        'cortex.visibility.policy': options.policy === undefined ? 'none' : 'port',
      },
      scope,
      span.context,
    );
    let scoped: ReturnType<typeof applyScope>;
    try {
      scoped = applyScope(candidates, options.scope, {
        ...(options.policy === undefined ? {} : { policy: options.policy }),
        ...(options.visibilityOf === undefined ? {} : { visibilityOf: options.visibilityOf }),
      });
      filterSpan.setAttribute('cortex.candidates.out', scoped.ok ? scoped.admitted.length : 0);
      filterSpan.setAttribute('cortex.outcome', scoped.ok ? 'ok' : scoped.refusal);
      if (scoped.ok) filterSpan.setStatus('ok');
      else filterSpan.setStatus('error', scoped.refusal);
    } catch (error) {
      filterSpan.setAttribute('cortex.outcome', 'error');
      filterSpan.setAttribute('error.type', errorTypeOf(error));
      filterSpan.setStatus('error', 'filter-failed');
      throw error;
    } finally {
      filterSpan.end();
    }
    if (!scoped.ok) {
      this.#observer.validation('scope', scoped.refusal, scope);
      span.setStatus('error', scoped.refusal);
      span.setAttribute('cortex.outcome', scoped.refusal);
      return {
        ok: false,
        refusal: scoped.refusal,
        detail: scoped.detail,
        route,
        items: [],
        census: { candidates: candidates.length, admitted: 0, delivered: 0 },
      };
    }
    const rerankSpan = this.#observer.span(
      MEMORY_SIGNALS.retrieveRerankSpan,
      {
        'cortex.rerank.enabled': true,
        'cortex.rerank.kind': 'lexical',
        'cortex.candidates.in': scoped.admitted.length,
      },
      scope,
      span.context,
    );
    try {
      const ranked = scoped.admitted
        .map((row) => ({ row, score: lexicalRelevance(question, row.text) }))
        .sort((left, right) => right.score - left.score);
      const limited = options.k === undefined ? ranked : ranked.slice(0, options.k);
      rerankSpan.setAttribute('cortex.candidates.out', limited.length);
      rerankSpan.setStatus('ok');
      const items: EnvelopeEvidence[] = limited.map(({ row, score }) => ({
        id: row.id,
        sessionId: row.sessionId,
        ordinal: row.ordinal,
        text: row.text,
        score,
        asOf: row.at,
      }));
      const census: RetrievalCensus = {
        candidates: candidates.length,
        admitted: scoped.admitted.length,
        delivered: items.length,
      };
      this.#observer.retrieval(route, census, scope);
      span.setAttribute('cortex.retrieval.candidates', census.candidates);
      span.setAttribute('cortex.retrieval.admitted', census.admitted);
      span.setAttribute('cortex.retrieval.delivered', census.delivered);
      span.setStatus('ok');
      return { ok: true, route, items, census };
    } finally {
      rerankSpan.end();
    }
  }

  /**
   * Answer with a structured, evidence-bound, scope-checked envelope.
   *
   * One call: retrieval under the caller's scope and policy, one answer through the dispatched route,
   * citation verification against the evidence corpus, and a census naming exactly what was read and
   * delivered. A scope refusal, an empty admissible set, a closed abstention gate and a reader failure all
   * return a typed envelope with zero or one reader call as appropriate, never a thrown string error.
   */
  async answerEnvelope(
    question: string,
    options: AnswerEnvelopeOptions = {},
  ): Promise<AnswerEnvelope> {
    const route = envelopeRoute({
      capability: options.capability,
      questionType: options.questionType,
    });
    const scope = options.telemetry;
    const span = this.#observer.span(MEMORY_SIGNALS.answerSpan, { 'cortex.route': route }, scope);
    this.#augmentation = undefined;
    this.#questionScope = options.scope;
    this.#questionTelemetry = scope;
    try {
      const envelope = await this.#answerEnvelopeBody(question, options, route);
      const reason = envelope.reason;
      if (envelope.status !== 'answered') {
        // Every non-answered envelope is built by a decline or abstain exit that names a reason.
        const refusal = reason as AnswerRefusalReason;
        if (refusal === 'provider-error') {
          this.#observer.validation('reply', refusal, scope);
        } else if (refusal !== 'out-of-scope' && refusal !== 'policy-denied') {
          this.#observer.abstention(refusal, route, scope);
        }
      }
      if (envelope.citationVerdicts.length > 0) {
        this.#observer.citations(envelope.citationVerdicts, scope);
      }
      if (envelope.status === 'declined' && !envelope.citationCensus.ok) {
        this.#observer.validation('citation', 'declined', scope);
      }
      span.setAttribute('cortex.envelope.status', envelope.status);
      if (reason !== undefined) span.setAttribute('cortex.abstention.reason', reason);
      span.setAttribute('cortex.retrieval.candidates', envelope.retrieval.candidates);
      span.setAttribute('cortex.retrieval.admitted', envelope.retrieval.admitted);
      span.setAttribute('cortex.retrieval.delivered', envelope.retrieval.delivered);
      if (envelope.promptDigest !== null) {
        span.setAttribute('cortex.prompt.digest', envelope.promptDigest);
      }
      span.setAttribute('cortex.answer.chars', envelope.answer?.length ?? 0);
      span.setStatus(envelope.status === 'answered' ? 'ok' : 'error', reason ?? envelope.status);
      const readings = this.#augmentationReadings();
      return readings.length === 0 ? envelope : { ...envelope, augmentations: readings };
    } finally {
      this.#questionScope = undefined;
      this.#questionTelemetry = undefined;
      span.end();
    }
  }

  /** The augmentation readings recorded for the question in flight, or an empty list. */
  #augmentationReadings(): readonly AugmentationReading[] {
    return this.#augmentation === undefined ? [] : this.#augmentation.readings;
  }

  /** Body of {@link answerEnvelope}, below the answer span and envelope-level signal emission. */
  async #answerEnvelopeBody(
    question: string,
    options: AnswerEnvelopeOptions,
    route: AnswerRoute,
  ): Promise<AnswerEnvelope> {
    const asOf = options.asOf ?? this.#now;
    const citationsEnabled = this.#options.citations === true;
    const reading = await this.retrieve(question, {
      ...(options.scope === undefined ? {} : { scope: options.scope }),
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(options.visibilityOf === undefined ? {} : { visibilityOf: options.visibilityOf }),
      ...(options.k === undefined ? {} : { k: options.k }),
      ...(options.capability === undefined ? {} : { capability: options.capability }),
      ...(options.questionType === undefined ? {} : { questionType: options.questionType }),
      ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry }),
    });
    if (!reading.ok) {
      return declinedEnvelope(
        route,
        reading.refusal,
        reading.detail,
        reading.census,
        citationsEnabled,
        asOf,
      );
    }
    const items = reading.items;
    if (items.length === 0) {
      return declinedEnvelope(
        route,
        'no-evidence',
        'the corpus holds no admissible evidence for this question',
        reading.census,
        citationsEnabled,
        asOf,
      );
    }
    const sessions = sessionsOf(items);
    const context = items.map((item) => item.text);
    let answer: Answer;
    try {
      answer = await this.#answerByRoute(route, question, context, sessions, options.questionDate);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return declinedEnvelope(
        route,
        'provider-error',
        detail,
        reading.census,
        citationsEnabled,
        asOf,
        items,
      );
    }
    const promptDigest = promptDigestOf(this.lastPromptText());
    const usage = this.#usageFor(route, options);
    if (answer === null) {
      const reason = this.#lastDeclineReason;
      if (reason === 'no-evidence' || reason === 'below-threshold') {
        return {
          ...declinedEnvelope(
            route,
            reason,
            ANSWER_REFUSAL_MEANING[reason],
            reading.census,
            citationsEnabled,
            asOf,
            items,
            promptDigest,
          ),
          ...(usage === undefined ? {} : { usage }),
        };
      }
      return {
        status: 'abstained',
        reason: 'no-answer',
        citations: [],
        citationsEnabled,
        citationVerdicts: [],
        citationCensus: emptyCitationVerification().census,
        evidence: items,
        route,
        promptDigest,
        retrieval: reading.census,
        ...(usage === undefined ? {} : { usage }),
        asOf,
      };
    }
    if (!citationsEnabled) {
      return {
        status: 'answered',
        answer,
        citations: [],
        citationsEnabled: false,
        citationVerdicts: [],
        citationCensus: emptyCitationVerification().census,
        evidence: items,
        route,
        promptDigest,
        retrieval: reading.census,
        ...(usage === undefined ? {} : { usage }),
        asOf,
      };
    }
    const raw = this.#lastRawOutput as string;
    const verification = verifyAnswerCitations(
      extractInlineCitations(raw).citations,
      items,
      options.expectedCorpusFingerprint === undefined
        ? {}
        : { expectedCorpusFingerprint: options.expectedCorpusFingerprint },
    );
    const answerText = extractInlineCitations(answer).text;
    const census = verification.census;
    if ((options.citationPolicy ?? 'report') === 'decline' && !census.ok) {
      return {
        status: 'declined',
        reason: 'no-answer',
        detail: `citation verification failed: ${census.detail}`,
        citations: verification.citations,
        citationsEnabled: true,
        citationVerdicts: verification.verdicts,
        citationCensus: census,
        corpusFingerprint: verification.corpusFingerprint,
        evidence: items,
        route,
        promptDigest,
        retrieval: reading.census,
        ...(usage === undefined ? {} : { usage }),
        asOf,
      };
    }
    return {
      status: 'answered',
      answer: answerText,
      citations: verification.citations,
      citationsEnabled: true,
      citationVerdicts: verification.verdicts,
      citationCensus: census,
      corpusFingerprint: verification.corpusFingerprint,
      evidence: items,
      route,
      promptDigest,
      retrieval: reading.census,
      ...(usage === undefined ? {} : { usage }),
      asOf,
    };
  }

  /** Dispatch one answering call by the shared capability table. */
  #answerByRoute(
    route: AnswerRoute,
    question: string,
    context: string[],
    sessions: string[][],
    questionDate: string | undefined,
  ): Promise<Answer> {
    switch (route) {
      case 'multi-session':
        return this.answerSessions(question, sessions);
      case 'temporal':
        return this.answerTemporal(question, context, questionDate, sessions);
      case 'abstention':
        return this.answerAbstention(question, context, sessions);
      case 'assistant':
        return this.answerAssistant(question, context, sessions);
      case 'knowledge-update':
        return this.answerKnowledgeUpdate(question, context, sessions);
      case 'preference':
        return this.answerPreference(question, context, sessions);
      case 'flat':
        return this.answer(question, context, sessions);
    }
  }

  /** The reader's reported usage for this envelope, when either the caller or the reader provides one. */
  #usageFor(route: AnswerRoute, options: AnswerEnvelopeOptions): EnvelopeUsage | undefined {
    if (options.usage !== undefined) return options.usage();
    const memoryRoute: TurnCapRoute = route === 'preference' ? 'flat' : route;
    const reader = this.#readerFor(memoryRoute) as LLM & {
      lastUsage?: () => EnvelopeUsage | undefined;
    };
    return reader.lastUsage === undefined ? undefined : reader.lastUsage();
  }

  /**
   * How many turns of the most recent window each role accounted for, or `null` without a classifier.
   *
   * The filter's **effect**, as distinct from its configuration. `evidenceRoles: ["user"]` beside
   * `counts.assistant: 0` is a filter that ran; the same configuration beside `counts.assistant: 3` is a
   * filter that did not reach the route; and `unclassified: 3` is neither, because the contract keeps a
   * turn whose role cannot be read.
   *
   * Returned by value, for the reason {@link abstentionReasons} is: the arm serialises this straight into
   * its artifact, and a consumer that mutated what it read would change what the next reader sees.
   */
  lastRoleCensus(): RoleCensus | null {
    const census = this.#lastRoleCensus;
    if (census === null) return null;
    return { counts: { ...census.counts }, unclassified: census.unclassified, total: census.total };
  }

  /**
   * What the cap did to the turns the most recent prompt delivered: cut, cut-and-marked, and whole.
   *
   * `P1`'s reading, as a field. `MEASURE-TURN-WINDOW.md` §9.3 records the attempt to read it from the prompt
   * text and why that failed -- two parsers, 53 of 200 prompts splitting differently, a 3-point gap measured
   * by an instrument whose own error was larger. This accessor is the repair: the number is produced by the
   * code that decides whether to cut, so `marked / cut` is a ratio of two counts of the same event rather
   * than of a parse of the result.
   *
   * Returned by value for the reason {@link lastRoleCensus} is: the arm serialises this straight into its
   * artifact, and a consumer that mutated what it read would change what the next reader sees.
   */
  lastTurnWindowCensus(): TurnWindowCensus | null {
    const census = this.#lastTurnWindowCensus;
    if (census === null) return null;
    // `forms` forwarded rather than dropped, and the drop is measured rather than feared: this accessor was
    // written as an explicit three-key copy when the census had three keys, so the per-form split that
    // `resolution.ts` charges reached `CortexMemory` and never left it. Run `44915923906` is the reading that
    // found it -- the run-level block said 3,710 turns shortened, and `forms` was absent from all 500 records,
    // which the reader reported as "no form reached the population" when in fact a form had rendered every
    // one of them.
    //
    // A copy is still a copy, for the reason the class's other accessors copy: the arm serialises what it
    // reads, and a consumer that mutated the tally would change what the next reader sees. The split is
    // copied key by key rather than shared, because a shallow share would make that promise true of the three
    // counts and false of the six numbers inside `forms` -- the shape of every "it is a copy" comment that
    // was written before the nested object existed.
    //
    // The absent state stays absent: `{ raw: 0, excerpt: 0, record: 0 }` would say "the forms chose nothing",
    // which is a different claim from "no form was involved".
    if (census.forms === undefined) {
      return { cut: census.cut, marked: census.marked, whole: census.whole };
    }
    const copied = (form: { turns: number; chars: number }): { turns: number; chars: number } => ({
      turns: form.turns,
      chars: form.chars,
    });
    return {
      cut: census.cut,
      marked: census.marked,
      whole: census.whole,
      forms: {
        raw: copied(census.forms.raw),
        excerpt: copied(census.forms.excerpt),
        record: copied(census.forms.record),
      },
    };
  }

  /**
   * What the semantic store has absorbed, evicted, matched and handed over.
   *
   * Returned rather than the units themselves: a caller that reads the units would be reading the store, and
   * the store is the thing the product is supposed to own. These counts answer the only questions an outside
   * reader has — did it get anything, did it lose anything, did a window qualify, and did the ledger then
   * refuse any of it — and the unit types stay unexported so no caller can turn five counts into an API.
   *
   * `served` and `withheld` are the ledger's two halves and neither is a measurement alone. `withheld` is the
   * one that can be zero while every other number looks healthy: it goes to zero the moment the revision stops
   * writing `refuted`, which is exactly the state this path was in for one round, when the block printed the
   * superseded value on its own `fact:` line and nothing said it was stale. On a well-formed unit
   * `served === withheld`, and a test asserts that rather than a total.
   *
   * `matched` counts **questions whose window still carried an authorised record**, which is the condition
   * for a line, not the line itself: a prompt whose budget refused the block reports a match and carries no
   * line. The two are separated deliberately, because collapsing them would make an eviction and a budget
   * refusal the same number — and `prompt-digest` is what observes the bytes.
   *
   * `stored` is the one field here that is not a count of events but a census **over `MemoryType`**, and it
   * exists because the other five cannot distinguish the two things the store is supposed to hold. Eight
   * `episodic` entries would be eight absorptions by every other number in this object — the type is the only
   * place the product's own taxonomy shows up in a reading, which is what semantic-layer exit criterion E3
   * asks for. It is a count of the entries in hand, so `absorbed - dropped` equals its sum.
   */
  semanticCarryCensus(): {
    readonly absorbed: number;
    readonly dropped: number;
    readonly matched: number;
    readonly served: number;
    readonly withheld: number;
    readonly stored: Readonly<Record<MemoryType, number>>;
  } {
    const stored: Record<MemoryType, number> = { episodic: 0, semantic: 0, procedural: 0 };
    for (const entry of this.#semanticUpdates) stored[entry.memory.type] += 1;
    return { ...this.#semantic, stored };
  }

  /**
   * The evidence characters the most recent prompt carried, or `null`.
   *
   * Exactly the field `§13.11.5` needs and `lastRetrievedContext` cannot supply:
   * the size of the evidence the model was actually given, after the prompt
   * builder's character budget was spent. Read alongside
   * `lastRetrievedContext().length`, it makes the budget's cost measurable per
   * question instead of inferred from a constant.
   */
  lastPromptEvidenceChars(): number | null {
    return this.#lastPromptEvidenceChars;
  }

  /**
   * The text handed to the model on the most recent call, or `null`.
   *
   * The exact bytes, so a consumer can fingerprint what was sent rather than what
   * could be rebuilt from the parts. `§13.168.8` reads it to separate "the passes
   * were byte-identical and the cache did not serve them" from "the passes were
   * never byte-identical", which is the difference between a provider question and
   * an arm defect.
   *
   * `null` when no prompt has been built: a decline before the reader was reached is
   * not an empty prompt.
   */
  lastPromptText(): string | null {
    return this.#lastPromptText;
  }

  /**
   * How much evidence admission produced for the most recent call, or `null`.
   *
   * The **offer**, as against `lastPromptEvidenceChars`'s delivery. Two numbers, and
   * both are needed: a reader with only the delivery cannot tell a budget that cut
   * ninety-eight per cent of the context from a retrieval that found almost nothing,
   * and those two runs want opposite repairs.
   *
   * Counted in **lines of the joined context**, which is the unit the record's
   * `evidenceTurns` uses -- and which is a defect, registered as `§13.16`: a turn
   * whose content spans newlines is counted as several. The unit is matched here
   * rather than corrected in one field, because the offer and the delivery have to be
   * commensurable for their ratio to mean anything, and correcting one of them alone
   * would make the ratio a fact about two different units.
   *
   * `null` means no call has happened, or the machine declined before a reader was
   * reached.
   */
  lastAdmittedEvidence(): { turns: number; chars: number } | null {
    return this.#lastAdmittedEvidence;
  }

  /**
   * Record the evidence a reader is about to be shown.
   *
   * Called at every point a route hands admitted turns to a prompt builder, for
   * the reason the model outcome is tallied in one place: the accessor is read as
   * one answer, so a route that forgot to record would report the previous
   * question's evidence as its own -- which is the exact defect
   * `#lastRawOutput`'s docstring records for the capture hook that reads the
   * accessor once after the loop.
   *
   * The value is the TURNS and not the prompt. A prompt carries the instruction
   * block, the question and the evidence, and a reader trying to tell "the wrong
   * turn was retrieved" from "no turn was retrieved" would have to parse the
   * other two back out. The turns are the claim.
   *
   * ## The turns recorded are the ones the prompt CARRIED, and that is the repair
   *
   * This recorded the turns **offered** to the builder until §13.15, and the
   * accessor's own docstring claimed the opposite -- "which turns reached the
   * reader", "the same turns the prompt carried, in the same order". Both sentences
   * were false whenever the budget bound, and it bound on every question of run
   * `38044858147`: 506,338 characters of evidence against a 24,000-character budget.
   *
   * So the artifact could report a size for the delivery while identifying the
   * offer, which made `§13.11.5`'s question -- was the gold turn inside what the
   * model saw -- unanswerable from it. A size cannot answer a question about
   * membership, and the reader's context is the roster every downstream consumer
   * transcribes.
   *
   * `carried` is taken from the builder rather than re-derived here for the reason
   * `AssembledPrompt` gives: the selection is not a prefix, so nothing outside the
   * builder can name the set. And `carried` is a subset of `turns`, so a route still
   * cannot record a turn it never admitted.
   *
   * ## Why the offer is recorded as well, and what went wrong without it
   *
   * Three measurements come out of this one call, and they answer three different
   * questions about the same run:
   *
   *   - the **offer** -- what admission produced (`lastAdmittedEvidence`), which is
   *     what `§13.11.3` asks about and what makes the budget's effect legible;
   *   - the **delivery** -- the turns the prompt carried (`lastRetrievedContext`)
   *     and how many characters of them it printed (`lastPromptEvidenceChars`);
   *   - nothing else. A reader wanting "did retrieval find it" from the delivery
   *     alone would read a budget cut as a retrieval failure.
   *
   * A fourth value is taken here since `§13.168.8` and it is not a measurement of the
   * evidence: `assembled.prompt` itself (`lastPromptText`). It is recorded at this
   * call site for the reason the others are -- this is the last point where the exact
   * bytes handed to the model are in hand -- and it exists so a consumer can
   * fingerprint the request instead of rebuilding one and hoping the rebuild matches.
   *
   * `§13.15` recorded only the delivery, and run `38142407062` showed the cost: the
   * record's `evidenceTurns` is derived from the captured context, so it fell from
   * 3,016-4,528 to a median of 141 and the artifact could no longer say how much
   * evidence had existed. The offer is therefore taken here, where the admitted turns
   * are still in hand, and carried out as **counts** rather than as text -- text was
   * the pre-`§13.15` shape and it was unbounded.
   *
   * Written in one call so a route cannot update one measurement and not the others,
   * which is the shape `#consult` exists to prevent on the model-outcome axis.
   *
   * `carried` cannot name a turn that was never admitted: the builder is handed the
   * admitted turns and can only return a subset of what it was handed.
   *
   * `[]` cannot reach here, and the accessor does not pretend otherwise. All
   * three call sites sit behind a `turns.length === 0` return that hands the
   * decline to `#declinedEmpty`, so an empty list is a decline and never a
   * recorded context. A `turns.length === 0 ? null : ...` guard here would be
   * unreachable code that reads as a safety net -- the shape §57.6 removed one
   * field over -- while leaving `null` and `''` indistinguishable to a reader of
   * the source. The invariant is asserted where it can be reached:
   * `retrieved-context.test.ts` requires an empty admission to report `null` and
   * to never consult the model.
   *
   * An empty `carried` **can** reach here, and it is not the same state: the reader
   * was reached and shown nothing because no turn fitted the room. It records `[]`,
   * which the roster reads as `turns: []` against a non-zero `evidenceTurns` -- the
   * three-state distinction `question-record.ts` registers.
   *
   * The captured list is `carried`'s own contents and not a re-join of them, which
   * is `§13.16.6`'s repair: a turn whose content spans newlines stays one element,
   * so the roster's count is a count of turns rather than of the lines they printed.
   */
  #recordEvidence(
    admitted: readonly AdmittedTurn[],
    assembled: Pick<AssembledPrompt, 'evidenceChars' | 'carried' | 'prompt'>,
  ): void {
    this.#recordDelivery(assembled);
    this.#recordCoverage(admitted, assembled);
  }

  /**
   * What the order behind this prompt was, or that there was none.
   *
   * Written from the builder rather than from the index, and written at the same place the prompt is: the two
   * states a caller must be able to tell apart are "this question was cut from an order" and "it was not", and
   * a slot left holding the previous question's order answers neither.
   *
   * `undefined` is the second state, and here it has one cause: no signal was consulted, i.e. a clip. A
   * question whose evidence fitted the room still has an order -- the builder reports it in full, so a caller
   * can tell "the room did not bind" (`ranking.length === carried.length`) from "nothing ranked".
   * `#relevanceFor` clears the slot first, so a question that reaches no builder cannot leave the previous
   * one's order behind.
   */
  #recordRanking(question: string, ranking: readonly string[] | undefined): void {
    if (ranking === undefined) {
      this.#lastRanking = [];
      this.#lastRankingQuestion = null;
      return;
    }
    this.#lastRanking = ranking;
    this.#lastRankingQuestion = question;
  }

  /**
   * What the answered call was shown: the window the reader replied from.
   *
   * Split from {@link #recordDelivery} because a second consultation makes the two answer different
   * questions. `lastRetrievedContext` and `lastAdmittedEvidence` are read by the arm's coverage counts and
   * by `goldOverlap`, and both of those ask "what did the answer come from" -- so an audit that re-selected
   * evidence has to supply them, even though it did not change what retrieval delivered.
   */
  #recordCoverage(
    admitted: readonly AdmittedTurn[],
    assembled: Pick<AssembledPrompt, 'carried' | 'turnWindow'>,
  ): void {
    this.#lastRetrievedContext = assembled.carried.map((turn) => turn.content);
    this.#lastAdmittedEvidence = admittedEvidenceOf(admitted);
    // Written from the same `carried` the line above reads, so the census and the window cannot
    // describe different sets. `§13.262` is the reason this is not computed from `admitted`: the offer
    // and the delivery are the same set only when the budget did not bind, and every question of run
    // `38044858147` is a case where it did.
    this.#lastRoleCensus = this.#censusOf(this.#lastRetrievedContext);
    // `null` when the prompt carried no evidence, which is the same state `carried: []` reports: no window
    // ran, as distinct from a window that cut nothing. The arm serialises the null as absent rather than as
    // three zeros, for the reason `AssembledPrompt.turnWindow` documents.
    this.#lastTurnWindowCensus = assembled.turnWindow ?? null;
  }

  /**
   * The roles in a window, by the classifier the filter itself used.
   *
   * The classifier is not re-derived here and it is not optional per call: `#roleFilterForRoute`
   * resolves the same `roleOf` for the filter, so a census and a filter that disagree about a turn's
   * role are unrepresentable rather than merely unlikely. An audit that re-implemented the parse — as
   * the one on `43465626013` did, with its own copy of the dataset's prefix regex — could report a
   * filter defect that was a parser divergence.
   */
  #censusOf(turns: readonly string[]): RoleCensus | null {
    const roleOf = this.#options.roleOf;
    if (roleOf === undefined) return null;
    const counts: Record<string, number> = {};
    let unclassified = 0;
    for (const turn of turns) {
      const role = roleOf(turn);
      if (role === undefined) unclassified += 1;
      else counts[role] = (counts[role] ?? 0) + 1;
    }
    return { counts, unclassified, total: turns.length };
  }

  /**
   * What **delivery** produced for this question, as distinct from what the answer came from.
   *
   * §13.262, and the two are not the same fact once a run carries a second consultation. Delivery is a
   * function of the corpus, the embedding, the fusion, the anchors and the budget, and it has to be
   * comparable across runs of one configuration: `42054107910` showed what happens when it is not, with
   * `promptChars` **+530** and `promptDigest` changed on 117 of the 118 questions the audit touched, while
   * `deliveredPromptChars` moved by a median of two characters -- the run published "the bytes changed" for
   * a mechanism whose input bytes had not moved at all.
   *
   * So this writes the three fields that describe the request the *retrieval* built, and the audit branch
   * below leaves them alone. Coverage (`carried`, `admittedEvidence`) still describes the call the final
   * answer came from, because that is the window the answer was actually produced against.
   */
  #recordDelivery(assembled: Pick<AssembledPrompt, 'evidenceChars' | 'prompt'>): void {
    this.#lastPromptEvidenceChars = assembled.evidenceChars;
    this.#lastPromptText = assembled.prompt;
  }

  /**
   * The abstention census, as a copy.
   *
   * Returned by value so a consumer that mutates what it reads cannot alter the
   * numbers a later reader sees. The benchmark arm serialises this straight into
   * its artifact, so the returned object is the artifact's payload.
   */
  abstentionReasons(): {
    empty: number;
    threshold: number;
    llm: number;
    answered: number;
    failed: number;
  } {
    return { ...this.#reasons };
  }

  /** How often a bare decline was re-asked, and how often the second answer stood. */
  bareRetryCensus(): { attempted: number; answered: number } {
    return { ...this.#bareRetries };
  }

  /**
   * What the second look did, or `null` when this build was not configured to carry it.
   *
   * `null` rather than a zeroed census, for the reason {@link replyRepairCensus} answers `null`: a run
   * reporting `attempted: 0` on every counter is "the stage reached nothing" only if the stage was on, and
   * a build that never carried it must say so by omission. The arm reads an absent or `null` payload as
   * "this system has no second look", which is the statement its artifact then makes by leaving the field
   * out -- the defect `assertQueryExpansionReached` exists for is an artifact that claims a treatment the
   * index never issued, and the only defence is a census that can be absent.
   */
  readerSearchCensus(): {
    attempted: number;
    queries: number;
    refused: number;
    empty: number;
    unranked: number;
    promoted: number;
  } | null {
    if (this.#secondLookOptions === undefined) return null;
    return { ...this.#secondLookCensus };
  }

  /**
   * What the extraction path did, or `null` when this memory prints turns.
   *
   * `null` rather than a zeroed census for the reason {@link readerSearchCensus} answers `null`: a build
   * that never carried the path must say so by omission, or its artifact claims a treatment the index
   * never issued. `verbatimShare` is the reading `D1` is defined on -- the share of atoms that are slices
   * of their turn rather than distillations -- and it is computed here, from the atoms the reader was
   * shown, rather than by a script over a reviewed page.
   */
  extractionCensus(): ExtractionCensus | null {
    if (this.#extraction === undefined) return null;
    return this.#extraction.census();
  }

  /**
   * What the reply-contract repair did, by kind, or `null` when this build was not configured to carry it.
   *
   * `null` rather than a zeroed pair, for the reason `auditCensus` answers `null` (§13.268): a run with
   * `attempted: 0` on every kind is "the repair ran on nothing" only if the repair was on, and a build that never
   * carried it must say so by omission. The arm reads an absent or `null` payload as "this system has no repair",
   * which is the statement the artifact then makes by leaving the field out.
   */
  replyRepairCensus(): {
    attempted: number;
    answered: number;
    commitment: { attempted: number; answered: number; questions: string[] };
    echo: { attempted: number; answered: number; questions: string[] };
    shape: { attempted: number; answered: number; questions: string[] };
  } | null {
    const mode = this.#options.replyRepair;
    if (mode === undefined || mode === 'off') return null;
    // The arrays are copied rather than shared: the caller keeps this census past the next question, and a
    // reference would let a later repair append to a record that has already been read.
    const commitment = {
      ...this.#repairs.commitment,
      questions: [...this.#repairs.commitment.questions],
    };
    const echo = { ...this.#repairs.echo, questions: [...this.#repairs.echo.questions] };
    const shape = { ...this.#repairs.shape, questions: [...this.#repairs.shape.questions] };
    return {
      attempted: commitment.attempted + echo.attempted + shape.attempted,
      answered: commitment.answered + echo.answered + shape.answered,
      commitment,
      echo,
      shape,
    };
  }

  /** What the abstention-recovery pass did, for a run that turned it on. */
  recoveryCensus(): { attempted: number; answered: number } {
    return { ...this.#recoveries };
  }

  /**
   * What the membership audit did, for a run that turned `reviewPass: 'audit'` on.
   *
   * Two numbers, and the second is the one that matters: `attempted` counts consultations this pass issued, and
   * `changed` counts the ones whose answer differed from the first pass. A run with `attempted: 486, changed: 0`
   * has measured a mechanism that looked at every answer and agreed with all of them, which is a finding; the same
   * run reporting only `attempted` would read as a mechanism whose effect is unknown.
   *
   * ## Why `null` and not a zeroed pair (§13.268)
   *
   * The accessor used to answer `{ attempted: 0, changed: 0 }` on a build with no audit, on the reasoning that
   * the artifact would omit the field. It did not omit it: the harness read the accessor, got zeros, and
   * `42161343457` -- the first `reviewPass: bare` run to reach the arm audit -- published
   * `audit: { attempted: 0, changed: 0 }` beside `auditConsultations: 0` on all five hundred records. The arm
   * audit failed the run, correctly: that artifact claims a census of a mechanism that was never configured, and
   * a reader cannot tell it from a run whose audit looked at five hundred answers and agreed with none.
   *
   * So the mechanism reports its own absence, because **the mechanism is the only thing that knows**. A zero is
   * a measurement and stays a measurement -- a configured pass that declined every list still answers
   * `{ attempted: 0, changed: 0 }`. Absence is a fact about the build, and only this method can state it.
   */
  auditCensus(): {
    attempted: number;
    changed: number;
    refused?: number;
    authorization?: {
      evaluated: number;
      authorized: number;
      selected: number;
      supportHits: number;
      ledgerRows: number;
      tokens: number;
    };
  } | null {
    const pass = this.#options.reviewPass;
    if (pass !== 'audit' && pass !== 'tally' && pass !== 'spec') return null;
    if (pass === 'tally') {
      // The same two numbers with the same meaning under both passes -- a second consultation ran, and
      // the answer it produced differs from the first -- plus the refusals, which only this pass can
      // have. The audit's own payload has no third field, so adding one to the shared type would print
      // a zero the audit never measured.
      return { ...this.#audits, refused: this.#tallyRefusals };
    }
    if (pass === 'spec') {
      // `specified` is `attempted - refused` by construction rather than a fourth counter: two counters
      // that can disagree are two counters that will, and the identity is checkable from the artifact.
      //
      // `authorization` is the veto's arithmetic, present only under this pass and only as a measurement:
      // §13.365 registers the predicate and the dispatch that prices it, and the numbers have to be
      // recorded on a run before the one that depends on them, or the arm has to be paid for twice.
      return {
        ...this.#audits,
        refused: this.#specRefusals,
        authorization: { ...this.#specAuthorization },
      };
    }
    return { ...this.#audits };
  }

  /**
   * What the supersession pass did, or `null` when this build was not configured to carry it.
   *
   * `null` rather than a zeroed record, for the reason §13.268 gives `auditCensus`: the mechanism is the
   * only thing that knows whether the build carried it, and a zero from a build without the pass reads
   * exactly like a pass that looked at five hundred answers and superseded none.
   *
   * The refusals are reported as a record with every reason present, zero or not, so a reader never has
   * to infer "this reason did not occur" from a missing key. That is the opposite decision from the
   * `null` above, and it is deliberate: the build-level question ("did this run carry the pass") has an
   * answer the build knows, and the per-reason question ("did this failure mode occur") is a measurement
   * whose zero is informative.
   */
  supersessionCensus(): {
    attempted: number;
    replaced: number;
    refused: number;
    refusals: Record<SupersessionRefusal, number>;
    rewrites: readonly SupersessionRewrite[];
  } | null {
    if (this.#options.reviewPass !== 'supersede') return null;
    const refusals = { ...this.#supersessions.refusals };
    // Derived, never stored: two counters that can disagree are two counters that will, and this
    // identity is what lets a reader check the artifact's numbers against each other.
    const refused = Object.values(refusals).reduce((sum, count) => sum + count, 0);
    return {
      attempted: this.#supersessions.attempted,
      replaced: this.#supersessions.replaced,
      refused,
      refusals,
      // Copied for the same reason the refusals are: the arm takes a delta around one answer and keeps it, so
      // an array handed out by reference would keep growing underneath a reading that had already been taken.
      rewrites: [...this.#supersessions.rewrites],
    };
  }

  /**
   * The turns this memory would show for a query, in the order it would show them.
   *
   * ## Why this is public, and why it was not
   *
   * `docs/DESIGN-MULTI-STEP-RETRIEVAL.md` builds a reader that looks twice: it answers from a window, and
   * when its own list is short it asks a second question about the same corpus. `PREREGISTRATION-MULTI-STEP.md`
   * §2 named this method as the one thing that did not exist yet, and it still did not: every probe over the
   * loop built a second `SearchIndex` over the same turns, and **a probe that builds its own index measures
   * its own index.** The registered arm ranks with `self-index`, so a second implementation of "what would
   * you show me" is the class of defect §14.97.8 already priced at −3.75 questions, where the reference
   * pipeline's contract met a selection it had not built.
   *
   * ## The order is the prompt's order, not the pool's
   *
   * The comparator is `rankedCandidates` — the one `selectByRelevance` spends the room on — and
   * `relevance-order.ts` says why a rank is not `SearchIndex`'s exact order: the selector quantises scores to
   * a `1e-4` grid and breaks ties by arrival, so an order that skipped the comparator would report ranks
   * produced by a different rule from the ones the prompt was built with.
   *
   * `turn` is the turn's position in **`context`** (`AdmittedTurn.ordinal`), which is the id a caller can
   * index its own array with and the same id `indexRetrieval` hands the loop.
   *
   * ## What the score means, and the one state in which it means nothing
   *
   * `score` is the signal's raw value, not the quantised one: a caller inspecting a boundary wants the
   * number the signal produced, and the grid exists to order rather than to report.
   *
   * With **no** ranking configured — state 3 of `#relevanceFor` — the answer is arrival order with every
   * score `0`. That is not a low score; it is the absence of one, and it is the honest answer because that
   * configuration has no ordering of its own and this method does not invent one.
   *
   * ## What it refuses
   *
   * `k` must be a positive integer when given, or the call is refused by name: a silently clamped `k` is a
   * caller that asked for ten ids and received eight without a way to notice. `relevanceUnits: 'session-text'`
   * also refuses, through `#relevanceFor`, because that unit scores a **session** as one document while this
   * method returns turn ids — the two cannot be reconciled without inventing a projection the selector does
   * not have.
   *
   * ## Cost
   *
   * One index build per call, exactly as one `answer` costs. The embedding store is per instance
   * (`#embedStore`), so text this instance has already vectorised is a memo hit rather than a provider call —
   * which is what makes a loop that searches three times affordable at all. The build is folded into
   * `indexCost()` even though it does not own the per-question slots: the bill is real whether or not the
   * census slot is.
   */
  async search(
    query: string,
    context: readonly string[],
    options: { readonly k?: number } = {},
  ): Promise<readonly { readonly turn: number; readonly score: number }[]> {
    const k = options.k;
    if (k !== undefined && (!Number.isInteger(k) || k <= 0)) {
      throw new Error(
        `search options.k must be a positive integer, got ${String(k)}. A call that asked for a number of ` +
          'turns and silently received a different one cannot tell a short corpus from a truncated answer, ' +
          'and the reader that asked would then stop looking for a reason nothing in its trace records.',
      );
    }
    // Copied because `#admit` takes a mutable array and this signature takes `readonly`: a copy per call is
    // the price of not widening a signature eleven call sites depend on. The turns that come back carry
    // `ordinal`, which is this array's position, so the ids survive the copy.
    const turns = this.#admit([...context]);
    if (turns.length === 0) return [];
    // `record: false`: this call did not ask a question, so it must not claim the per-question slots an
    // answer owns. The cost is folded inside `#relevanceFor` either way.
    const relevance = await this.#relevanceFor(query, turns, undefined, { record: false });
    if (relevance === undefined) {
      const arrival = turns.map((turn) => ({ turn: turn.ordinal, score: 0 }));
      return k === undefined ? arrival : arrival.slice(0, k);
    }
    const ranked = rankedCandidates(query, turns, relevance).map((row) => ({
      turn: row.turn.ordinal,
      score: row.relevance,
    }));
    return k === undefined ? ranked : ranked.slice(0, k);
  }

  /**
   * Flat answering. Also the fallback for every shape whose dedicated path is
   * absent, and for `single-session-preference`.
   *
   * ## Why `sessions` is ignored here, and why that is not an oversight
   *
   * `MemorySystem.answer` declares `sessions?: string[][]`, and this method used to take it as
   * `_sessions` with nothing said about it. The argument was read as a contract violation and
   * forwarded to `answerSessions` -- which would have been a **silent re-route of every `IE`
   * question in the benchmark**:
   *
   * `longmemeval-loader.ts` builds `sessions` for every instance (`context: sessions.flat()`), and
   * `benchmark.ts`'s fallback branch is `workerSystem.answer(q.question, q.context, q.sessions)`.
   * That branch is reached by the shapes with no dedicated path -- `IE` and the non-preference
   * single-session types -- so forwarding would have replaced their extractive prompt with the
   * multi-session one on 150 of the 467 graded questions, and every number in the campaign would
   * have been compared against a 91.05% taken with a different prompt set. Nothing in the suite
   * would have failed: the artifact is not regenerated by a unit test.
   *
   * The contract does not ask for the forward. Its docblock says `sessions` is "optional and
   * additive: a system that wants only the flat list is unaffected", which is a promise about
   * **implementations** (a two-argument system keeps working), not a promise that every
   * implementation must exploit it. This one exploits it on the paths where the benchmark routes
   * session-grouped shapes explicitly -- `answerSessions`, `answerTemporal`, `answerAbstention`,
   * `answerKnowledgeUpdate` -- and stays flat here, which is what makes this the fallback.
   *
   * Making the flat route session-aware is an accuracy experiment, not a defect repair: it changes
   * what the reader is shown for one capability and has to be dispatched, paired and read like any
   * other mechanism, which is what `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` is for. Until that
   * reading exists, the behaviour is pinned by `answer-sessions-forwarding.test.ts` so that the next
   * reader of the signature finds the reason instead of the underscore.
   */
  async answer(question: string, context: string[], _sessions?: string[][]): Promise<Answer> {
    return this.#answerFlat(question, context, 'extractive');
  }

  /**
   * Answer a preference question with a composition rather than with a statement.
   *
   * ## Why this route exists, and what refuted its absence
   *
   * The class header used to record that `answerPreference` was omitted *on purpose*: "a value gate
   * filters evidence, while a preference question asks for a suggestion". The premise is true and the
   * conclusion did not follow, because the flat path then answered those questions with a contract
   * written for a different kind of question.
   *
   * `docs/PREREGISTRATION-PREFERENCE-ROUTE.md` §1 counts it on the archived arm `S16`
   * (`44017278305`): **30** questions whose gold states what the user would prefer, all 30 on the flat
   * route, **20 correct, 10 wrong**, and eight of the ten replying that the evidence does not answer
   * the question. They were reading `Reply with the answer alone. If the evidence does not contain the
   * answer, reply exactly <token>.`, which is exactly what they did.
   *
   * So the route is the fifth of the six the `MemorySystem` contract declares, and the one the
   * benchmark's dispatch was already selecting by name — `runBenchmark` calls `answerPreference`
   * whenever the member exists and falls back to `answer` when it does not. Until this method, the
   * product was the fallback.
   *
   * ## What it shares with the flat route, and what it does not
   *
   * The evidence: the same admission, the same width plan, the same relevance order, the same
   * `24,000`-character room, and the same bare-decline retry — `#respond` is the one path both call,
   * and `preference-route.test.ts` asserts the rendered prefix is byte-equal, so "only the block
   * moved" is a fact about bytes rather than about this paragraph.
   *
   * The route name is `flat` for the same reason: the route is the room and the filter, and inventing
   * a seventh would put a `REGISTERED_ROOMS` entry — and therefore a field of the arm configuration
   * the baseline artifact records — on a window that is the flat route's to the character. What
   * distinguishes the two calls is the contract, which is observable in `lastPromptText()`.
   *
   * `sessions` is accepted and ignored, exactly as `answer` accepts and ignores it, and for the same
   * documented reason: forwarding would re-route questions onto a prompt the registration did not
   * price.
   */
  async answerPreference(
    question: string,
    context: string[],
    _sessions?: string[][],
  ): Promise<Answer> {
    return this.#answerFlat(question, context, 'preference');
  }

  /**
   * The flat route's one entry, so that "one `#enterRoute` call per route" stays true.
   *
   * `evidence-census.test.ts` asserts that each route states itself exactly once, on the argument that
   * two entries for one path means one of them is wrong. The preference contract is the first thing on
   * this arm to share a route rather than to add one — it spends the flat window, the flat room and the
   * flat filters — so the route is stated here, once, and the contract is the parameter. Writing the
   * literal in both methods would have made the census red and, worse, would have left two places to
   * change if the flat route ever moved.
   */
  async #answerFlat(
    question: string,
    context: string[],
    contract: PromptContract,
  ): Promise<Answer> {
    this.#enterRoute('flat');
    return this.#respond(question, context, contract);
  }

  /**
   * Append turns to the corpus this instance holds.
   *
   * ## Why this is on the class and not on the corpus alone
   *
   * Because a caller who has a memory should not have to keep a second reference to its storage in order to
   * tell it something. The corpus is reachable here (`install.disclosure`/`install.corpus` in
   * `assemble.ts`), but the common case — "remember these turns" then "ask about them" — reads as two
   * methods on one object, and that is the shape the user manual documents.
   *
   * ## What the report is for
   *
   * `{appended, duplicates}` rather than `void`. A restart replays, and a caller that cannot tell a replay
   * from an insert cannot tell whether its corpus doubled. The corpus refuses a rewrite at the same position
   * rather than reporting it here: an edit to history is not a count, it is an error.
   *
   * @throws when the instance was constructed without `corpus` — a memory that was never given a transcript
   *   cannot be told about one later, because the corpus is what names the store.
   */
  async remember(turns: readonly CorpusTurn[]): Promise<AppendReport> {
    const span = this.#observer.span(MEMORY_SIGNALS.rememberSpan, {
      'cortex.write.turns': turns.length,
    });
    try {
      const report = await this.#requireCorpus('remember').append(turns);
      span.setAttribute('cortex.write.appended', report.appended);
      span.setAttribute('cortex.write.duplicates', report.duplicates);
      span.setAttribute('cortex.outcome', 'ok');
      span.setStatus('ok');
      this.#observer.metric(MEMORY_SIGNALS.writesMetric, 'counter', report.appended, '{item}', {
        'cortex.write.kind': 'appended',
      });
      if (report.duplicates > 0) {
        this.#observer.metric(MEMORY_SIGNALS.writesMetric, 'counter', report.duplicates, '{item}', {
          'cortex.write.kind': 'duplicate',
        });
      }
      return report;
    } catch (error) {
      span.setAttribute('cortex.outcome', 'error');
      span.setAttribute('error.type', errorTypeOf(error));
      span.setStatus('error', 'remember-failed');
      throw error;
    } finally {
      span.end();
    }
  }

  /**
   * Answer from the stored corpus instead of from an argument.
   *
   * ## The delegation is the design
   *
   * It reads `sessions()` and calls the public {@link answerSessions} — it does not build a prompt, and it
   * does not flatten to the flat route. That is what makes "a stored corpus answers the same way as a passed
   * one" checkable as **byte equality of two prompts** rather than as a claim about similarity: the argument
   * list `askStored` produces is exactly the argument list a caller would have produced by hand, and the same
   * method consumes both (`corpus-equivalence.test.ts` asserts the digests are equal).
   *
   * ## Why the grouped view and not the flat one
   *
   * A stored corpus knows its session boundaries by construction, so the flat route would be throwing away
   * the only thing storage adds. This is the same argument `answerSessions` exists for, and the opposite of
   * `answer`'s: that method stays flat because *forwards* would silently re-route 150 of the 467 graded
   * questions onto a different prompt. Here the caller asked for the stored path by name.
   *
   * @throws when the instance was constructed without `corpus`.
   */
  async askStored(question: string): Promise<Answer> {
    const sessions = await this.#requireCorpus('askStored').sessions();
    return this.answerSessions(question, sessions);
  }

  /** The corpus, or the reason there is none. Absent is a configuration, not a runtime state. */
  #requireCorpus(method: string): Corpus {
    const corpus = this.#corpus;
    if (corpus === undefined) {
      throw new Error(
        `${method} needs options.corpus: this instance was constructed without a transcript store, so it ` +
          'has nothing to remember and nothing to read. Construct it with a `Corpus` (assemble.ts does that ' +
          'from any `Storage`), or keep passing `context` explicitly through answer().',
      );
    }
    return corpus;
  }

  /**
   * Multi-session answering over preserved boundaries.
   *
   * Admission runs per session, then the turn budget decides which sessions are
   * presented. Both steps are what let the budget be spent on a session
   * retrieval already judged relevant instead of on scattered neighbours.
   *
   * The budget is applied by `#admit` rather than here, so this path and the
   * abstention path cannot disagree about it. It used to be applied here only,
   * which left every other session-taking path unbounded; see `#admit`.
   */
  async answerSessions(question: string, sessions: string[][]): Promise<Answer> {
    this.#enterRoute('multi-session');
    const admitted = this.#admitObserved(
      sessions.reduce((total, session) => total + session.length, 0),
      (admissionOptions) => admitSessions(sessions, admissionOptions),
      (kept) => kept.reduce((total, session) => total + session.turns.length, 0),
    );

    if (admitted.length === 0) return this.#declinedEmpty();

    // §13.83's filter runs **before** the budget, because both spend the same room. With the
    // budget first, a session the filter would empty can win the whole budget on the strength of
    // a turn the reader will never see, and the question is then declined with admissible
    // evidence sitting in the session behind it. The registered configuration's session budget is
    // unbounded, so this order was latent rather than visible -- `evidence-roles.test.ts` found it
    // with a budget of one session and a value function that prefers the excluded turn.
    const eligible = this.#sessionsForRoute(admitted, 'multi-session');
    if (eligible.length === 0) return this.#declinedEmpty();

    // `selectSessionBudget` never returns empty for a non-empty input: when no
    // session fits the budget it admits the highest-value one anyway, because
    // answering from no evidence is worse than exceeding a prompt budget. An
    // earlier version carried a `selected.length === 0` guard here that no test
    // could reach, which is how the redundancy was found.
    //
    // The relevance signal is resolved once, over every eligible session's turns, so the budget and the
    // prompt rank the same corpus. Resolving twice would let the product's index narrow one set and rank
    // another -- and with a vector channel that is not a hypothetical: the budget would order sessions by a
    // signal the prompt never received.
    //
    // Hoisted out of the call below because the second look reads it too: the digest is ranked over
    // **exactly** the array the first pass ranked, and a second flattening would be the same turns in the
    // same order only by coincidence of an immutable input.
    const rankedTurns = eligible.flatMap((session) => session.turns);
    const relevance = await this.#relevanceFor(
      question,
      rankedTurns,
      // The boundaries, for the one unit that scores a session as a document. Passed unconditionally rather
      // than only when that unit is configured: the argument is what the route *has*, and a caller-side
      // `if` would make this the second place that knows which unit needs what.
      eligible.map((session) => session.turns),
    );
    const asked =
      relevance === undefined
        ? undefined
        : (session: AdmittedSession): number =>
            session.turns.reduce(
              (best, turn) => Math.max(best, relevance(question, turn.content)),
              // `-Infinity` rather than `0`: `relevanceFor` may legitimately return
              // negative scores (a log-likelihood), and seeding with `0` would
              // report that signal's best turn as `0` -- a value it never
              // produced.
              Number.NEGATIVE_INFINITY,
            );
    const firstPass = selectSessionBudget(eligible, this.#options.gate.sessionBudget, asked);

    // The second look (§`readerSearch`). It returns `undefined` on every path that must leave the first
    // pass alone -- the stage is off, no signal ranked the corpus, the model said `NONE`, or its query was
    // refused -- and the branch below is the *only* caller-visible difference, so a run that turns this on
    // and reaches none of those is byte-identical to the control.
    const second = await this.#secondLook(question, firstPass, eligible, rankedTurns, relevance);
    // The boundary label is the reason this path exists. Flattening the
    // sessions here would reproduce exactly the behaviour of the flat path and
    // make the MR route decorative.
    if (second === undefined) return this.#promptSessionAware(question, firstPass, relevance);

    // The room is spent a second time over the same candidates, so a session the second query promoted
    // competes for the budget rather than being appended after it. The prompt receives the **composite**
    // signal, because the invariant this route already holds -- the budget and the prompt rank the same
    // corpus by the same signal -- would otherwise be broken by the very stage that widened the corpus:
    // a session admitted under a second query and then ordered under the first would be ranked by a
    // signal that did not admit it.
    const selected = selectSessionBudget(eligible, this.#options.gate.sessionBudget, second.score);
    const firstPassIndexes = new Set(firstPass.map((session) => session.index));
    for (const session of selected) {
      if (!firstPassIndexes.has(session.index)) this.#secondLookCensus.promoted += 1;
    }
    return this.#promptSessionAware(question, selected, second.signal);
  }

  /**
   * One additional query, written after a first pass has ranked, searched through the same index.
   *
   * ## Why this is here and not in a caller
   *
   * The digest has to be a line from each turn the reader is about to read, and the only place that set
   * exists is one frame up: `#relevanceFor` builds the product's index per question, so a caller that
   * wanted to aim a query at "what the first pass showed" would have to build a second index to see it --
   * and a second index is a second ranking. `docs/PREREGISTRATION-MULTI-STEP.md` §3.1 named this seam and
   * it is the reason the queued row sat un-dispatchable for four rounds: the *public* `search()` shipped,
   * but the set it would have to read is this frame's.
   *
   * ## Why the digest is the first pass and not the whole corpus
   *
   * The mechanism is "look again at what you saw". A digest of the corpus would be the blind expansion
   * `queryExpansion` already administers -- `S17` read **+1.75 points against a bar of +5** on the paired
   * roster -- and the only difference between the two stages is what the model has in front of it. Ranked
   * over `firstPass` rather than over the eligible corpus for the same reason: the turns the reader is
   * about to read are the only ones whose absence from the answer is its failure.
   *
   * ## Why the union is a maximum and not a concatenation
   *
   * A turn's score is its best score under either query, and the room is then spent by
   * `selectSessionBudget` exactly as before. Concatenating the two rankings would need a second
   * comparator, and a second comparator is a second ranking -- the class of defect §14.97.8 priced at
   * −3.75 questions. The maximum is also monotone, which is what makes the mechanism's reach readable:
   * the second look can only *promote* a session, never demote one, so a question that lost a place did
   * so to a session the second query found.
   *
   * The boost is keyed by turn **text**, not by ordinal or identity: the signal is a function of
   * `(query, text)`, and two turns with identical text are the same document to an embedder. The
   * occurrence rule is `SearchIndex.lookup`'s -- first occurrence wins, duplicates cannot be equal or
   * better, since the index scores the text once.
   */
  async #secondLook(
    question: string,
    firstPass: readonly AdmittedSession[],
    eligible: readonly AdmittedSession[],
    turns: readonly AdmittedTurn[],
    relevance: ((question: string, turn: string) => number) | undefined,
  ): Promise<
    | {
        readonly score: (session: AdmittedSession) => number;
        readonly signal: (question: string, turn: string) => number;
      }
    | undefined
  > {
    const options = this.#secondLookOptions;
    if (options === undefined) return undefined;
    this.#secondLookCensus.attempted += 1;
    // No signal means no ranking to widen and no digest to rank: the stage would consult the model, search
    // arrival order, and report a treatment. Counted rather than thrown, because a caller can legally
    // answer through this route without an index -- `relevanceFor` is an override that ranks nothing.
    if (relevance === undefined) {
      this.#secondLookCensus.unranked += 1;
      return undefined;
    }

    // Typed at the call site rather than inferred, which is what keeps `DigestRow` and `SecondLookVerdict` from
    // being exports nothing names: `tools/export-census.mjs` counts a type whose only mention is its own
    // declaration as an orphan, and a barrel entry inferred at every call site is exactly that.
    const rows: DigestRow[] = rankedCandidates(
      question,
      firstPass.flatMap((session) => session.turns),
      relevance,
    ).map((row) => ({ text: row.turn.content, score: row.relevance }));
    const digest = digestOf(rows, options);
    // The reader's own route, so a run that names a stronger model for `multi-session` gets the stronger
    // model here too: a stage that quietly used `#llm` would be a second reader under one configuration line.
    const reply = await this.#completeReader(
      buildSecondLookPrompt(question, digest, options),
      'multi-session',
      { maxTokens: options.maxTokens, temperature: 0 },
    );
    const verdict: SecondLookVerdict = parseSecondLookQuery(reply, question, options);
    // The two no-query verdicts are counted apart, and the reason is a measurement rather than a taxonomy:
    // a reply cut by `maxTokens` and a reader that answered `NONE` are different findings about the same
    // bill. Run `45974552492` had 242 of the first and reported them as 242 of the second.
    if (verdict.kind === 'empty') {
      this.#secondLookCensus.empty += 1;
      return undefined;
    }
    if (verdict.kind === 'refused') {
      this.#secondLookCensus.refused += 1;
      return undefined;
    }
    this.#secondLookCensus.queries += 1;

    // `record: false` -- this call did not ask the question, so it must not claim the per-question slots an
    // answer owns. The **cost** is still folded, because the index was built and the bill is real.
    //
    // The boundaries travel with it: `relevanceUnits: 'session-text'` scores a session as one document and
    // refuses without them, and passing `undefined` here would make the second look throw on a
    // configuration the first look supports.
    //
    // Assigned rather than narrowed, and the cast is the statement of an invariant: `#relevanceFor` answers
    // `undefined` only when this class ranks nothing at all (`no index` and `no override`), and that state is
    // excluded one frame up -- `relevance` **is** this same resolution for these same turns. A second
    // `undefined` guard here would be a branch no test can enter, which this repository counts as a finding
    // rather than as a safety net.
    const second = (await this.#relevanceFor(
      verdict.query,
      turns,
      eligible.map((session) => session.turns),
      { record: false },
    )) as (question: string, turn: string) => number;
    const ranked = rankedCandidates(verdict.query, turns, second).slice(0, options.k);
    // First occurrence wins, which is `SearchIndex.lookup`'s own rule for a repeated text: `rankedCandidates`
    // is best-first, so a duplicate can only be equal or worse and the map holds the best score the query gave
    // that document. Written as a reversed map construction rather than a loop with a `has` guard, because
    // `Map` lets the last write win -- reversed, the last write is the best-first entry -- and the guard would
    // be a branch a corpus without a repeated turn cannot enter. This corpus *does* repeat turns verbatim; the
    // branchless form is the one that stays correct on the corpora that do not.
    const boost = new Map(
      ranked.map((row) => [row.turn.content, row.relevance] as const).reverse(),
    );
    const signal = (query: string, text: string): number => {
      const base = relevance(query, text);
      const extra = boost.get(text);
      return extra === undefined ? base : Math.max(base, extra);
    };
    return {
      signal,
      score: (session) =>
        session.turns.reduce(
          (best, turn) => Math.max(best, signal(question, turn.content)),
          Number.NEGATIVE_INFINITY,
        ),
    };
  }

  /** Relative-time answering. The date is the reference point, and only this path gets it. */
  async answerTemporal(
    question: string,
    context: string[],
    questionDate?: string,
    sessions?: string[][],
  ): Promise<Answer> {
    this.#enterRoute('temporal');
    const turns = this.#admit(context, sessions);
    if (turns.length === 0) return this.#declinedEmpty();

    return this.#promptWithDate(question, turns, 'temporal', questionDate);
  }

  /**
   * Abstention answering.
   *
   * This is the path where the cognitive layer has a mechanism rather than just
   * a wording change. `decideRetrieval` returns
   * `{retrieve:false, reason:'below-threshold'}` when the best candidate is
   * below the threshold, and that is a machine-derived abstention: the system
   * declines before the model is consulted. When the gate does admit evidence
   * the conservative contract is still used, because the question may have no
   * answer even though related evidence exists.
   *
   * ## The docstring above described code that did not exist
   *
   * It is kept because it is still the intent, and rewritten below because for
   * a measured period **it was not true**. `decideRetrieval` had no call site in
   * this package -- grepping for it returned docstrings and one barrel comment --
   * so this method abstained only on an empty admission, and every other
   * abstention in a run was the model's response to the `INSUFFICIENT_EVIDENCE`
   * instruction. The layer had a *wording* change and no mechanism.
   *
   * Dispatch `37094200823` is what made it visible, and only because the arm
   * measured against a system that does have a mechanism: 6.40% against the
   * reference pipeline's 85.20%, with abstention at 95.40% and the per-capability
   * table showing ABS at 100% while IE, MR, KU and TR sat between 0.00% and
   * 0.83%. A system that declines everything is indistinguishable from a system
   * whose "abstention mechanism" is an instruction string.
   *
   * The tests in `abstention-decision.test.ts` assert the property that was
   * missing -- the model is **not consulted** when the gate decides to abstain
   * (`seen).toHaveLength(0)`) -- rather than that the name `decideRetrieval`
   * appears in this file. That distinction is load-bearing here: the name
   * appeared in the comments all along, so a textual assertion would have passed
   * on the broken code.
   */
  async answerAbstention(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    this.#enterRoute('abstention');
    const turns = this.#admit(context, sessions);
    if (turns.length === 0) return this.#declinedEmpty();

    // The only `threshold` in this class, and the reason the key stays `0` on
    // every other route: this is the one method `#retrievalAdmitted` is called
    // from. A reader who sees `threshold` move on a route without a gate is
    // looking at a bug, which is what the widened census's test pins.
    if (this.#gateReaches('abstention') && !this.#retrievalAdmitted(turns)) {
      this.#reasons.threshold += 1;
      this.#lastDeclineReason = 'below-threshold';
      // The second exit that leaves the reader unreached, and the reason the reset is a named method:
      // this one was added after the four slots it has to clear, and it did not clear them.
      this.#resetPerQuestion();
      return null;
    }

    // Recorded as `llm` when the prompt comes back as a decline, and `answered`
    // otherwise -- by `#consult`, which every route goes through. The three
    // non-`answered` outcomes are the ones a reader has to be able to separate;
    // the distinction between "the model declined" and "the model answered" is
    // what makes the tally a complete census of the path rather than a census of
    // its failures only.
    //
    // The model outcome is NOT tallied here. It was, and once `#consult` began
    // tallying every route the abstention route counted each decline twice --
    // overstating the one route that was already correct.
    const answer = await this.#prompt(question, turns, 'abstention', 'abstention');
    return answer;
  }

  /**
   * The machine-derived decision, computed before the model is consulted.
   *
   * `decideRetrieval` takes the maximum over candidates, so one strong turn
   * opens the gate for the whole context. That is deliberate and matches the
   * reference pipeline's abstention boundary, which reads `hits[0].score`: a
   * question with one reliable piece of evidence is answerable, and a mean-based
   * aggregate would decline it.
   *
   * The candidates are the admitted turns rather than raw context, so the two
   * gates compose in one direction only: a turn the write gate rejected can
   * never be the evidence that opens the retrieval gate. Reversing that would
   * make `threshold` decorative -- raising it would reject turns from the prompt
   * while still letting them justify answering from the prompt.
   */
  #retrievalAdmitted(turns: readonly AdmittedTurn[]): boolean {
    const candidates: MemoryValue[] = turns.map((turn) => ({ ...turn }));
    const valueFn = this.#valueFunctionFor();
    // The learning loop's fitted probability reaches the ONLY machine abstention
    // point here. Opt-in, with a loop and at least one labelled verdict, selects
    // the calibrated comparator; every other state (no opt-in, no loop, or a
    // loop with no feedback yet) takes the identical historical path, so a host
    // that never supplied post-hoc verdicts cannot abstain on a fabricated
    // boundary. The `threshold` census is incremented by the caller either way,
    // so a calibrated decline is counted with the same four-key shape.
    const calibrator =
      this.#options.calibratedRetrieval === true ? this.#options.learning?.calibrator() : undefined;
    const decision =
      calibrator === undefined
        ? decideRetrieval(candidates, valueFn, this.#options.gate.retrievalThreshold)
        : decideRetrievalCalibrated(
            candidates,
            valueFn,
            calibrator,
            this.#options.gate.retrievalThreshold,
          );
    return decision.retrieve;
  }

  /** The value function both gates read, so they can never disagree. */
  #valueFunctionFor(): ValueFunction {
    return this.#options.gate.valueFunction ?? clockAwareValueFunction(this.#now);
  }

  /** Single-session answering whose evidence may live in an assistant turn. */
  async answerAssistant(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    this.#enterRoute('assistant');
    const turns = this.#admit(context, sessions);
    if (turns.length === 0) return this.#declinedEmpty();

    return this.#prompt(question, turns, 'assistant', 'assistant');
  }

  /**
   * Knowledge-update answering.
   *
   * The second path with a real mechanism: a question that asks for a previous
   * versus a current value is a bitemporal query, and `cortex-core` already
   * carries `currentFacts` / `currentValue` / `findContradictions` for it. The
   * prompt therefore names the qualifier explicitly instead of hoping the model
   * infers it.
   */
  async answerKnowledgeUpdate(
    question: string,
    context: string[],
    sessions?: string[][],
  ): Promise<Answer> {
    this.#enterRoute('knowledge-update');
    const turns = this.#admit(context, sessions);
    if (turns.length === 0) return this.#declinedEmpty();

    return this.#prompt(question, turns, 'knowledge-update', 'knowledge-update');
  }

  /**
   * The machine declined before the model was consulted: nothing was admitted.
   *
   * A named method rather than six copies of `this.#reasons.empty += 1`, for the
   * reason the three `#prompt*` methods share `#consult`: the census is read as
   * one number, so every route that can produce `empty` has to produce it the
   * same way. Six independent increments is six chances for one route to be
   * added later and forgotten.
   *
   * `empty` is separated from `llm` because they are repaired differently --
   * `empty` is a write-gate or dataset problem, `llm` is the model's own
   * behaviour. Folding them would make a broken admission path read as a model
   * that declines everything, which is the same collapse §10.10 records for the
   * inert retrieval gate.
   */
  #declinedEmpty(): null {
    this.#reasons.empty += 1;
    this.#lastDeclineReason = 'no-evidence';
    this.#resetPerQuestion();
    return null;
  }

  /**
   * Clear every slot a reader of the artifact reads exactly once, after one question.
   *
   * ## Why this is one method rather than a paragraph repeated at two exits
   *
   * There are two ways to decline before the reader is reached: `#declinedEmpty` (nothing was
   * admitted, or a filter left nothing) and `answerAbstention`'s retrieval gate (evidence was
   * admitted, the machine decided the question is unanswerable). Both leave the slots holding the
   * previous question's values, and both were leaving them. The reset was written for `#lastWidth`
   * and `#lastIndex` only, at one of the two exits, which is the shape a rule takes when it is
   * restated per field instead of named once.
   *
   * ## What the misattribution cost, named
   *
   * Screening run `43465626013` produced four records carrying the **wrong question's** evidence.
   * `28dc39ac`'s first delivered turn is `[2023/05/20 (Sat) 20:20] assistant: Based on your
   * description, it's likely that Hwang's Kitchen's ...` and index 101's is the same string, on a
   * question whose gold is thirty user turns about open-world games. `gpt4_4fc4f797` carries index
   * 169's `New Orleans is an amazing city!`, `gpt4_7fce9456` index 154's, `gpt4_a1b77f9c` index
   * 124's. All four are `answer: null`; all four are the only records in that artifact with
   * `promptVariants: 2`.
   *
   * The reading published for them -- `goldOverlap.carried: 0 of 30`, "retrieval never surfaced a
   * gold turn" -- was about a different question. That is the failure this campaign is against: not
   * a wrong number, but a right number attached to the wrong row.
   *
   * ## Why the offer is cleared too, and not kept as a true reading
   *
   * `#lastAdmittedEvidence` really was computed on the abstention path, so keeping it would be
   * honest in isolation. It is cleared because the artifact publishes it **beside** the delivery,
   * and `question-record.ts` documents `turns.length < evidenceTurns` as "a budget or a bound
   * removed turns". `turns: []` with `evidenceTurns: 5` would therefore read as a cut, when the
   * truth is that no reader was reached. Both are absent instead, which is the state the same
   * docstring defines for a system that cannot report the pair.
   *
   * ## `null` rather than `[]`, and the docstrings are the authority
   *
   * `[]` means "the reader was reached and carried nothing"; `null` means "no reader was reached".
   * Every exit that calls this one is the second kind by definition -- it is taken before
   * `#consult` -- so `[]` here would be a claim that a prompt was built and left empty.
   */
  #resetPerQuestion(): void {
    this.#clearModelOutcome();
    // No prompt was assembled, so no budget was decided. Leaving the previous question's decision in
    // place would make `lastWidth()` describe a cut that this question never had -- and the arm writes
    // that field once per question.
    this.#lastWidth = undefined;
    // Same argument one field over: the arm writes this census per question, and a decline from a question
    // that never built an index must not inherit the previous question's counters.
    this.#lastIndex = undefined;
    this.#lastRetrievedContext = null;
    this.#lastAdmittedEvidence = null;
    this.#lastPromptEvidenceChars = null;
    this.#lastPromptText = null;
    this.#augmentation = undefined;
    // The census goes with the window it describes: a window that was never shown has no roles, and a
    // census that survived would report the previous question's composition under this question's name --
    // the exact shape of the defect this method exists for.
    //
    // `#lastRoute` is deliberately **not** reset. Everything above is a reader-side reading, so a question
    // that never reached a reader has none. The route is where the question entered, it is known before any
    // gate runs, and "took the multi-session path and closed before the reader" is the finding a decline
    // still carries -- clearing it would remove the one fact an audit of a decline most needs.
    this.#lastRoleCensus = null;
    this.#lastTurnWindowCensus = null;
  }

  /**
   * Clear the model's own output for this question and leave its delivery alone.
   *
   * Called from `#resetPerQuestion` and from `#completeReader`'s catch. The two callers differ in what
   * else they clear: a question that declined before a reader has no delivery to keep, and a question
   * whose reader threw has the prompt and evidence it was sent. Both have no model output of their
   * own, so `#lastRawOutput`, `#lastReview` and `#lastVote` are cleared in both.
   */
  #clearModelOutcome(): void {
    this.#lastRawOutput = null;
    this.#lastReview = null;
    this.#lastVote = null;
  }

  /**
   * Record where this question entered, before any gate runs.
   *
   * One method rather than six assignments for the reason {@link #resetPerQuestion} is one method: the
   * rule is "every public answering entry states its route", and a rule restated at six sites is a rule
   * that one site will eventually miss — the shape that cost the previous round seven uncleared slots.
   *
   * Calling it first in each method is not decoration. A route recorded only on the way to a prompt would
   * be absent on every question that declined, and a decline is exactly the case an audit needs the route
   * for: `answerSessions` on an empty session list never reaches a builder, and "took the multi-session
   * path and closed before the reader" is a different finding from "no question ran".
   */
  #enterRoute(route: TurnCapRoute): void {
    // Every question starts from a clean slate, because the happy path is not the only exit: a
    // reader call that raises (run `50347059442`'s provider content refusal on `46a3abf7`) unwinds
    // before any slot is written, and without this line `lastRawOutput()` and `lastPromptText()`
    // still held the previous question's text. The harness recorded that text under the refused
    // question's name and `repeat-identity` read the stale prompt as `promptVariants: 2`. Clearing
    // on entry rather than only at the declines' exits is what makes the staleness impossible for
    // a path that leaves by throwing: an exit can be forgotten, an entry cannot be skipped.
    this.#resetPerQuestion();
    this.#lastRoute = route;
    // A new question starts with no decline verdict; each exit that declines writes its own reason.
    this.#lastDeclineReason = null;
  }

  /**
   * Whether the machine abstention gate reaches `route`.
   *
   * Absent names `['abstention']`, which is the gate's historical reach and the configuration every
   * archived reading was taken under. A caller may widen it to every route or narrow it to none; an empty
   * list declares every route model-decided.
   */
  #gateReaches(route: TurnCapRoute): boolean {
    const routes = this.#options.retrievalGateRoutes ?? ['abstention'];
    return routes.includes(route);
  }

  /**
   * The gate as admission's options, with this instance's census sink attached.
   *
   * One method rather than a call to `admissionOptionsFrom` at each site: this class admits
   * on **two** paths — {@link #admit}, which serves the flat and temporal routes, and
   * `answerSessions`, which admits by the session — and the first version of this wiring
   * instrumented only the first. `admission-census-run.test.ts`'s
   * `counts what the session path refused` read `candidates: 0` on its first run and named
   * the missed site, which is why the sink now travels inside the options.
   */
  #admissionOptions(parent: CortexSpan): AdmissionOptions {
    const options = admissionOptionsFrom(this.#now, this.#options.gate, this.#admission);
    if (this.#observer.enabled) {
      const threshold = this.#options.gate.threshold;
      const scope = this.#questionTelemetry;
      options.onDecision = (value, admitted) => {
        const span = this.#observer.span(
          MEMORY_SIGNALS.writeGateSpan,
          {
            'cortex.decision': admitted ? 'admitted' : 'rejected',
            'cortex.value': value,
            'cortex.threshold': threshold,
          },
          scope,
          parent.context,
        );
        span.setStatus('ok');
        span.end();
      };
    }
    return options;
  }

  /**
   * One admission observation: a `cortex.memory.admit` span over the call and, when telemetry is
   * live, one `cortex.memory.write.gate` child span per candidate decision.
   *
   * The span is parented to the admission's own `CortexSpan` context rather than to a question
   * span because the flat and session paths enter admission at different depths; the counts are
   * read from the result the caller receives, so the span cannot describe a different set.
   */
  #admitObserved<T>(
    inputTurns: number,
    run: (options: AdmissionOptions) => T,
    admittedCount: (result: T) => number,
  ): T {
    const span = this.#observer.span(
      MEMORY_SIGNALS.admitSpan,
      { 'cortex.turns': inputTurns },
      this.#questionTelemetry,
    );
    try {
      const result = run(this.#admissionOptions(span));
      const admitted = admittedCount(result);
      span.setAttribute('cortex.admitted', admitted);
      span.setAttribute('cortex.rejected', inputTurns - admitted);
      span.setAttribute(
        'cortex.reason',
        inputTurns === 0 ? 'empty' : admitted === 0 ? 'write-gate' : 'ok',
      );
      span.setStatus('ok');
      return result;
    } catch (error) {
      span.setAttribute('cortex.outcome', 'error');
      span.setAttribute('error.type', errorTypeOf(error));
      span.setStatus('error', 'admit-failed');
      throw error;
    } finally {
      span.end();
    }
  }

  /** Admit a flat context, or the flattened sessions when the caller supplied them. */
  #admit(context: string[], sessions?: string[][]): AdmittedTurn[] {
    if (sessions !== undefined && sessions.length > 0) {
      const inputTurns = sessions.reduce((total, session) => total + session.length, 0);
      // Sessions are admitted independently, then flattened, because the flat
      // paths receive no boundary information to present.
      //
      // The budget is applied HERE, before flattening, and not only in
      // `answerSessions`. It used to be applied only there, and `selectSessionBudget`
      // had exactly one call site -- so `answerAbstention`, which is the path an
      // arm experiment exercises, ran with its budget silently unapplied while the
      // artifact recorded the budget it believed it was running with. That is the
      // same class of defect as the inert `retrievalThreshold` in
      // `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §10.10: a recorded
      // configuration value that does not reach the decision it names.
      //
      // Ranking is by session, so it must happen on `AdmittedSession[]` and not on
      // the flattened turns; flattening first would lose the boundaries and make
      // "admit a session whole" unexpressible.
      return this.#admitObserved(
        inputTurns,
        (admissionOptions) =>
          selectSessionBudget(
            admitSessions(sessions, admissionOptions),
            this.#options.gate.sessionBudget,
          ).flatMap((session) => session.turns),
        (turns) => turns.length,
      );
    }
    return this.#admitObserved(
      context.length,
      (admissionOptions) => admitTurns(context, admissionOptions),
      (turns) => turns.length,
    );
  }

  /** Admit a flat context and render it as one block. */
  async #respond(question: string, context: string[], contract: PromptContract): Promise<Answer> {
    const turns = this.#admit(context);
    if (turns.length === 0) return this.#declinedEmpty();

    return this.#prompt(question, turns, contract, 'flat');
  }

  async #prompt(
    question: string,
    turns: AdmittedTurn[],
    contract: PromptContract,
    /**
     * Which route is asking.
     *
     * Required rather than defaulted, so a seventh route added later cannot compile without
     * naming itself -- and therefore cannot silently inherit a cap the artifact says reaches
     * something else. The contract is not a route: `#respond` builds the flat prompt with the
     * `extractive` contract, and `#prompt` is the path all four flat-ish routes share.
     */
    route: TurnCapRoute,
  ): Promise<Answer> {
    return this.#answerWithBareRetry(question, turns, contract, route, undefined);
  }

  /**
   * Consult, and if the reply was the token and nothing else, ask once more without offering it.
   *
   * ## Why the answer is taken from the second call and the decline from the second call too
   *
   * A retry that declined again is not a failure of the retry — it is the honest outcome for evidence that holds
   * nothing, and both `attempted` and `answered` are reported so that "the pass did not fire" and "the pass fired
   * and changed nothing" stay distinguishable.
   *
   * ## What is deliberately not overridden
   *
   * `contract` names this route's ASK and is passed through untouched. Overriding it here is what an earlier fix
   * did, and §12.9 records why that was wrong: naming the abstention contract on the KU or flat route would replace
   * their instruction block with one that tells the model to decline — two variables at once, in a run whose whole
   * value is that it has one.
   *
   * ## Why the reach is the routes that call this and not the abstention route
   *
   * `answerAbstention` does not go through here at all. `ABS`'s gold is a decline, 29 of its 30 answers are this
   * exact bare token, and it reads 30/30 — a treatment reaching it would spend a call to convert a correct answer
   * into a wrong one.
   */
  async #answerWithBareRetry(
    question: string,
    turns: AdmittedTurn[],
    contract: PromptContract,
    route: TurnCapRoute,
    questionDate: string | undefined,
  ): Promise<Answer> {
    const kept = this.#turnsForRoute(turns, route);
    if (kept.length === 0) return this.#declinedEmpty();
    // The machine abstention gate on the routes that opt into it. `abstention` checked it before this
    // method was entered; every other route checks it here, over the turns the route will actually deliver,
    // and returns before the width, relevance and prompt work so a closed gate spends no index build and no
    // model call. One accounting site per route: the `threshold` census counts each decline once.
    if (route !== 'abstention' && this.#gateReaches(route) && !this.#retrievalAdmitted(kept)) {
      this.#reasons.threshold += 1;
      this.#lastDeclineReason = 'below-threshold';
      this.#resetPerQuestion();
      return null;
    }
    // §14.126. After the route filter and before the prompt, because both halves of that ordering are
    // load-bearing: a width computed over turns this route will not see would fund evidence the prompt
    // cannot carry, and a width computed after the prompt would be a description rather than an input.
    const options = this.#promptOptions(
      route,
      this.#widthFor(question, kept, route)?.plan?.evidenceChars,
      await this.#relevanceFor(question, kept),
    );
    const ordering = this.#orderingFor(question, questionDate);
    // Computed before the prompt and after the route filter, for the same reason the width is: an update whose
    // record this route will not show is not an update about this prompt. Absent from the options entirely
    // when no line survived — an always-present key holding `[]` reads as "configured" to the `!== undefined`
    // checks this file uses elsewhere, and this one has to be inert when it has nothing to say.
    const updates = this.#updatesFor(kept);
    // Before the prompt, for the reason the width and the updates are: the mark is a rendering of the
    // turns this route will deliver, and a mark computed after the assembly would be a description of a
    // prompt rather than an input to one.
    const superseded = this.#supersededMarks(question, kept, route);
    const withMarks = {
      ...options,
      ...(questionDate === undefined ? {} : { questionDate }),
      ...(updates.length === 0 ? {} : { knownUpdates: updates }),
      ...(superseded === undefined ? {} : { superseded }),
    };
    // Assembled twice when extraction is on, and the first assembly is the one that decides **which**
    // turns the reader is shown. Both properties below come from that ordering and both are load-bearing.
    //
    // ## The set is held, so the only variable is the text
    //
    // `DESIGN-EXTRACTION-PATH.md` §9 prices a *rendering*: "the renderer prints the atoms instead". A
    // substitution applied before the width is not that, because every turn it shortens lets the budget
    // carry more of them -- on a 120-turn fixture the control prints 39 turns and the arm that substituted
    // first printed all 120, so the treatment moved the evidence and its rendering at once and no delta
    // could be attributed to either. Re-assembling over `carried` makes the printed set the control's by
    // construction rather than by hope: the second builder is handed the identities the first one chose.
    //
    // ## The bill is the prompt, which is what §2 of that design says it is
    //
    // The proposer is asked about `carried` and about nothing else. Applied to the route instead, the bill
    // is the haystack: `48575420551` spent 48,928 calls and 49.97M prompt tokens on the first of eight
    // passes, emptying a 94.78 CNY balance at question 100 of 150 against a registration that budgeted
    // 15-22 CNY for all eight. The instrument is the same substitution either way; the difference is that
    // one of them buys atoms for turns the reader never sees.
    //
    // A memory built without a pipeline takes `assembledOnce` untouched, so its prompt is byte-identical to
    // the one every published number was read under -- no pipeline is the registered configuration, and that
    // is an assertion in `memory-extraction.test.ts` rather than an intention here. That file is also where
    // the mechanism's two guards live since the composition root stopped offering it: the registration read
    // this path at 80.00% against a 95.00% control, and `PREREGISTRATION-EXTRACTION.md` §4 obliged the
    // option's removal rather than its default. What the class still accepts is what the instrument builds.
    const assemble = (candidates: readonly AdmittedTurn[]) =>
      this.#withConflicts(
        question,
        kept,
        route,
        buildPrompt(question, candidates, contract, withMarks, ordering),
      );
    const assembledOnce = assemble(kept);
    const pipeline = this.#extraction;
    const assembled =
      pipeline === undefined
        ? assembledOnce
        : assemble(await pipeline.render(assembledOnce.carried));
    this.#recordEvidence(kept, assembled);
    // The order this prompt was cut from, recorded where the prompt is: the builder is the only thing that
    // knows it, and a second resolution here would be a second ranking of the same question. Gated on the
    // provenance resolved above, so a caller's own signal is not published as the product's ranking.
    this.#recordRanking(question, this.#rankingIsProductOwn ? assembled.ranking : undefined);
    // §13.107: the outcome is recorded once per question, here rather than inside `#consult`, so a route that
    // consults twice does not enter the census twice.
    const first = await this.#consult(assembled.prompt, route, question);
    // §13.334. The reply-contract repair, read before the bare retry and before the guard below, because the two
    // declines it acts on are the ones that guard returns early on: a prose refusal parses as an answer
    // (`first !== null`), and a reply of `None` names no token at all. The ordering with `reviewBareDecline` is
    // structural rather than positional -- `classifyReply` reads the bare shape first, so a bare decline never
    // becomes a repair plan here -- and that is what keeps the reach at one extra call per question.
    if (route !== 'abstention') {
      const repaired = await this.#repairReply(question, assembled, route);
      if (repaired !== undefined) return this.#recordOutcome(repaired);
    }
    // §13.366. The supersession pass, which is the only mechanism in this arm aimed at a failure the
    // prompt already forbids. `MEASURE-FAILURE-STABILITY.md` §3 reads the seven `KU` questions that are
    // wrong in all four repetitions: six are one mode -- the reply answers with a statement the corpus
    // later supersedes -- and the `knowledge-update` contract states the rule against it on every one of
    // them, four times each, 24 failures out of 24. A rule that is present and fails every time is not a
    // rule that needs rewording; it is a comparison demanded across a window whose median is 23,084
    // characters. So this asks for the comparison alone, and a function decides.
    //
    // Reach is one route. `knowledge-update` is the only place a supersession is the failure mode, and
    // the gate is the route rather than the question text so the other four capabilities answer from
    // byte-identical prompts -- the property `42161343457`'s audit and `42930900136`'s spec pass both
    // failed to keep and both had to add a reach audit for.
    //
    // A decline is out of reach by construction and that is not a gap: the first answer has to exist for
    // there to be a value to supersede. `0977f2af` -- the seventh stable `KU` failure, whose gold is
    // `Instant Pot` and whose reply declines -- is therefore absent from this population rather than
    // silently included in it, which is the distinction `MEASURE-FAILURE-STABILITY.md` §3 draws between
    // "absent, not superseded" and the six it counts.
    if (
      this.#options.reviewPass === 'supersede' &&
      route === 'knowledge-update' &&
      first !== null
    ) {
      return this.#recordOutcome(await this.#supersede(question, first, assembled.carried, route));
    }
    // The abstention route shares this path and must be excluded here rather than at the call site: `#prompt` is the
    // entry point for it, so a guard on the option alone would reach the one capability whose gold is a decline.
    // `ABS` reads 30/30 with 29 bare tokens; converting one of those would spend a call to turn a right answer into
    // a wrong one.
    if (first !== null || this.#options.reviewBareDecline !== true || route === 'abstention') {
      return this.#recordOutcome(first);
    }
    if (!isBareDecline(this.#lastRawOutput)) return this.#recordOutcome(first);
    this.#bareRetries.attempted += 1;
    // `assembled.carried`, not `kept`. `buildRetryPrompt`'s contract is that the retry re-reads *the same
    // evidence* ("rendered exactly as the first pass rendered them"), and on a question where the budget
    // binds, "the same evidence" is the set the first pass carried -- not the window the route admitted.
    // Built from `kept`, the retry re-sent the part of the window the first pass had just refused to send:
    // a 1,024-character prompt against a 520-character first pass on the fixture in
    // `bare-decline-retry.test.ts`, and none of that extra evidence was in the call it was correcting.
    // Two consequences, both asserted there: the retry's evidence block is now a byte prefix of the first
    // prompt's (so the shared head is cacheable, which it was not when the block was longer), and the retry
    // never carries more of the window than the call it corrects. It can still be the longer *prompt* --
    // its instruction block is the treatment and is not the evidence's budget to spend. The reach is zero on
    // the registered budget and that is the point: §13.139 measures no question above the 48,000 ceiling, so
    // `fitToBudget` never fires there and this defect is latent -- but it is live at the 24,000 product
    // default every run before §13.82 used, where the median window is nearly twice the ceiling and every
    // retried question re-sent all of it. §13.147 has the arithmetic.
    const second = await this.#consult(
      buildRetryPrompt(question, assembled.carried, options),
      route,
      question,
    );
    if (second !== null) this.#bareRetries.answered += 1;
    return this.#recordOutcome(second);
  }

  /**
   * The one comparison a `knowledge-update` answer earns, and the function that decides what to do with it.
   *
   * ## Why the reply is adjudicated rather than used
   *
   * `MEASURE-PLAN-SHAPE.md` is the campaign's most expensive lesson about substitution: the `spec` pass
   * replaced 46 answers, 43 of them wrong to replace, and every candidate shape gate priced against that
   * population came back at or below the noise floor. The finding registered there is that a gate has to
   * be a property of the **relation between the two answers**. This pass has the strongest form of that
   * relation available: the proposed value must be a span copied character for character out of the
   * evidence, and the date it claims must sit on the same evidence record. A reader that invents a value
   * fails the first test; a reader that promotes a real value on an invented date fails the second.
   *
   * ## Why the answer is the value the quote carries, and not the quote itself
   *
   * The six target questions' golds are values -- `Friday`, `Paris`, `20`, `6:00 pm`, `38`, `1300` -- and
   * `42976296380` measured what happens when the quote is used as the answer instead: the ceiling that
   * existed to keep a passage out of an answer refused **6 of the 10** correct identifications on length
   * alone, two of them gate targets. The quote is how the reader demonstrates it copied; the value inside
   * it is what the answer becomes (§13.369). Re-rendering it through a template would put the pass's own
   * prose between the evidence and the grader, which is the defect `renderAggregate` was written to
   * avoid on `MR` -- so the value is copied, not composed.
   *
   * ## Why `#lastReview` is written even though the question's outcome is the only answer
   *
   * `lastReview()` is what makes "the pass disagreed" legible, and a run whose pass replaced 40 answers
   * and a run whose pass ran on nothing both publish one final answer per question without it.
   *
   * ## What it does not touch
   *
   * The evidence and the delivery. Both calls read the same `carried` turns, so what the answer came
   * from is the window the first pass read -- `#recordEvidence` already ran, and a second call that
   * re-recorded coverage would make the artifact's evidence fields describe the second prompt instead of
   * the answer.
   */
  async #supersede(
    question: string,
    first: string,
    carried: readonly AdmittedTurn[],
    route: TurnCapRoute,
  ): Promise<Answer> {
    const built = buildSupersedePrompt(question, first, carried, this.#promptOptions(route));
    // Counted before the call, so `attempted` means "a consultation was issued" rather than "a
    // consultation returned something" -- the rule the audit and spec branches both follow.
    this.#supersessions.attempted += 1;
    const raw = await this.#consult(built.prompt, route, question);
    // Annotated rather than inferred, so the two shapes the census is read against are the types this file
    // names and not two anonymous literals that could drift from the module's own declaration.
    const report: SupersessionReport = parseSupersessionReport(
      raw === null ? this.#lastRawOutput : raw,
    );
    const verdict: SupersessionVerdict = adjudicateSupersession(
      report,
      first,
      built.evidence,
      question,
    );
    if (verdict.kind === 'keep') {
      this.#supersessions.refusals[verdict.reason] += 1;
      this.#lastReview = { first, final: first, changed: false };
      return first;
    }
    this.#supersessions.replaced += 1;
    // Recorded before the answer is returned, so the pair exists on the same call that produced it. A
    // substitution written anywhere later would be a substitution the artifact could report without the text
    // that decided it, which is the state §14.110.1 had to pay a second dispatch to escape.
    this.#supersessions.rewrites.push({ first, final: verdict.value });
    // Absorbed before the answer is returned, on the same rule the rewrite pair follows: a unit built later
    // would be a unit the artifact could report without the decision that produced it. Unconditional with
    // respect to `semanticCarry` — the store having the knowledge and a prompt using it are two facts, and
    // collapsing them would make "the switch is off" and "nothing was ever authorised" the same reading.
    this.#semanticAbsorb(question, first, verdict, built.evidence);
    this.#lastReview = { first, final: verdict.value, changed: true };
    return verdict.value;
  }

  /**
   * Turn one authorised substitution into a typed unit, or decline to.
   *
   * `semanticUpdateFrom` returns `null` for every case where the two records do not support a relation — no
   * date on one end, both values on one instant, the same text twice — and this method stores the cases it
   * does not refuse. It does not report a refusal count: `supersede.ts` has already published why each
   * substitution was accepted, and a second census of the same population would be a second place for the
   * two to disagree.
   */
  #semanticAbsorb(
    question: string,
    first: string,
    verdict: Extract<SupersessionVerdict, { kind: 'replace' }>,
    evidence: string,
  ): void {
    this.#semanticSeq += 1;
    const update = semanticUpdateFrom({
      evidence,
      frameId: `semantic:${this.#semanticSeq}`,
      question,
      first,
      verdict,
    });
    if (update === null) return;
    if (this.#semanticKeys.has(update.key)) return;
    this.#semanticKeys.add(update.key);
    this.#semantic.absorbed += 1;
    // Rendered, typed and stored in one expression, so an entry cannot be held without the block a prompt would
    // serve or without the `MemoryValue` the eviction ranks. The ordering this replaced was `push` then compute;
    // splitting them is how a store comes to hold a unit whose `content` was never rendered.
    const block = assembleSemanticUpdate(update);
    this.#semanticUpdates.push({
      update,
      block,
      memory: memoryForUpdate({ update, lines: block.lines, now: this.#options.now }),
    });
    if (this.#semanticUpdates.length <= SEMANTIC_UPDATES_MAX) return;
    // `leastRetained` on a non-empty array. The guard above has already established that the array is one past
    // the bound, which is the same fact that makes the `splice` safe — the `undefined` branch an earlier version
    // checked for was unreachable, and the coverage gate reported it as the dead branch it was.
    //
    // The rule takes entries and nothing else, so the store projects its records onto the `MemoryValue`s they
    // already hold. A projection rather than a parallel array of counts: a second array would be a second place
    // the count lives, and the point of moving it onto the entry was that there is one.
    const victim = leastRetained(this.#semanticUpdates.map((stored) => stored.memory));
    const [evicted] = this.#semanticUpdates.splice(victim, 1) as [StoredUpdate];
    this.#semantic.dropped += 1;
    // The key leaves with the unit. A set that kept it would refuse to re-absorb an update the store has
    // since evicted, so a corpus that returns after nine other changes would silently lose a line it
    // qualifies for — a bound becoming a permanent ban.
    this.#semanticKeys.delete(evicted.update.key);
  }

  /**
   * The update lines this window earns, or none.
   *
   * Two gates, and both are needed. `semanticCarry` is the switch: absent means every archived prompt's
   * bytes, which is what lets the delta be asserted before it is shipped. The anchor test is the scope: an
   * update is about a record, and a window that no longer carries that record is not the window the update
   * describes — so a benchmark whose questions each bring their own corpus reaches nothing, by construction
   * rather than by a hope about the data.
   */
  #updatesFor(turns: readonly AdmittedTurn[]): readonly string[] {
    if (this.#options.semanticCarry !== true) return [];
    if (this.#semanticUpdates.length === 0) return [];
    const contents = turns.map((turn) => turn.content);
    const lines: string[] = [];
    let applied = 0;
    for (const stored of this.#semanticUpdates) {
      if (!updateAppliesTo(stored.update, contents)) continue;
      applied += 1;
      // The read-back, in the one place a window can perform it. `MemoryValue.reads` is what the eviction rule
      // ranks a `semantic` entry by after its stamp, and the stamp cannot do the job alone: the clock is injected
      // and fixed, so every entry in this store carries the same `lastAccessedAt` whether or not a window ever
      // carried it. That is why the count exists as a field and why it is incremented here rather than at
      // absorption — an entry absorbed is not an entry used.
      stored.memory.reads += 1;
      this.#semantic.served += stored.block.served;
      this.#semantic.withheld += stored.block.withheld;
      lines.push(...stored.block.lines);
      // The interval comes **after** the facts it dates, and only for the facts this block served. Reading
      // `stored.block.lines` back to decide which is a second renderer; reading `servedIds` is the same list
      // `assemble` used to build those lines. `factTimeline` alone renders nothing here: the guard two frames
      // up is `semanticCarry`, because an interval describes a fact the prompt does not carry.
      if (this.#options.factTimeline === true) {
        lines.push(...renderTimeline(timelineOf(stored.update), stored.block.servedIds));
      }
      // The relation's own interval, after the facts it relates: world time from the facts' instants and
      // the recording time from the instant the update was learned. Same served list, same inert-without-
      // `semanticCarry` property, and off by default so archived prompt bytes are unchanged.
      if (this.#options.edgeTimeline === true) {
        lines.push(...renderEdgeValidity(edgeValidityOf(stored.update), stored.block.servedIds));
      }
    }
    // Counted per **prompt**, and on the *anchor* rather than on the lines. Two updates over one corpus are one
    // question that learned two things, not two questions; and a window whose block the prompt budget later
    // refused still matched, which is the distinction the census docblock states and which an
    // `if (lines.length > 0)` guard would collapse. That guard was written first and the coverage gate reported
    // it as unreachable, which it was: `assemble` always serves the confirmed end of a well-formed unit.
    if (applied > 0) this.#semantic.matched += 1;
    return lines;
  }

  /**
   * The one consultation a broken reply earns, or `undefined` when it earned none.
   *
   * ## Why the plan is read here rather than at the two call sites
   *
   * The single-block routes and `answerSessions` reach this with the same state -- `#lastRawOutput` holds the
   * reply, `assembled.carried` holds the evidence that reply read -- and they differ only in the route name they
   * pass back to `#consult`. Two copies of the plan-and-count sequence is how the counters came to disagree with
   * the artifact twice in this repository's history (`retryFires`, §13.259), so there is one copy and the callers
   * pass the route.
   *
   * ## Why `undefined` and not `null`
   *
   * `null` is an answer: it is the reply that declined **again**, and the honest reading of a repair that found
   * nothing. `undefined` is the state "no repair was planned", which is the only value that lets a caller
   * distinguish "the first answer stands" from "the second call declined". A caller that collapsed them would
   * return the first pass's answer for a question the repair just declined, and the census would count a
   * conversion that never happened.
   *
   * ## Why the evidence block is `assembled.carried`
   *
   * Both builders render it through `renderCarried`, so the second call reads the same characters as the first.
   * The bare retry's docstring records what passing `kept` cost (§13.147); this pass inherits the rule rather than
   * rediscovering it.
   */
  async #repairReply(
    question: string,
    assembled: Pick<AssembledPrompt, 'carried'>,
    route: TurnCapRoute,
  ): Promise<Answer | undefined> {
    const repair = planReplyRepair(this.#lastRawOutput, this.#options.replyRepair);
    if (repair.kind === 'none') return undefined;
    const options = this.#promptOptions(route);
    const repaired = await this.#consult(
      repair.kind === 'commitment'
        ? buildCommitPrompt(question, assembled.carried, options)
        : repair.kind === 'echo'
          ? buildEchoPrompt(question, assembled.carried, options)
          : buildShapePrompt(question, assembled.carried, options),
      route,
      question,
    );
    const census = this.#repairs[repair.kind];
    census.attempted += 1;
    // §13.358. The question, not just the count: `E3.2` asks whether the repair reached anything outside its
    // registered population, and that is a question about a **set** -- which six of the five hundred. A census of
    // two integers cannot name it, so the run that paid for the reading (42791109966) could not produce it, and
    // the criterion stayed unscorable for a third reason after the room was finally matched.
    census.questions.push(question);
    if (repaired !== null) census.answered += 1;
    return repaired;
  }

  /**
   * The time-window reorder for one question, or `undefined` when it does not apply.
   *
   * ## Why it is resolved here rather than configured once
   *
   * A window is a property of the **question** -- "last week" is a different range for every question
   * and is undefined for most of them -- so an ordering resolved at construction would be one window
   * imposed on five hundred questions. Resolving per call is what makes the mechanism's population a
   * measured set rather than the whole roster.
   *
   * ## Why the route does not appear in this method
   *
   * The reference date does. `#answerWithBareRetry` is shared by every single-block route, and the
   * routes that are not given a `questionDate` cannot resolve a window through
   * {@link WindowOrdering.windowOf} -- they answer `undefined` and the mechanism is absent. Spelling
   * a route list here would be a second statement of which routes carry a date, and the first one is
   * the call site that passes the date.
   *
   * ## Why `false` for a turn the reader cannot date
   *
   * `false` is `partitionLead`'s "leave it where the retrieval ranked it", which is the only answer
   * that says nothing about an undated turn. Omitting the call would be indistinguishable from a
   * window that excluded it, and promoting it would be a claim the reader never made.
   */
  #orderingFor(question: string, questionDate: string | undefined): EvidenceOrdering | undefined {
    const readers = this.#options.windowOrdering;
    if (readers === undefined) return undefined;
    const window = readers.windowOf(question, questionDate);
    if (window === undefined) return undefined;
    return {
      leadWhen: (turn) => {
        // Lexicographic comparison, correct for `YYYY/MM/DD` and the reason that format was chosen.
        // Both bounds inclusive, matching the `TimeRange` the resolver returns.
        const date = readers.dateOf(turn.content);
        return date !== undefined && date >= window.start && date <= window.end;
      },
    };
  }

  async #promptWithDate(
    question: string,
    turns: AdmittedTurn[],
    contract: PromptContract,
    questionDate: string | undefined,
  ): Promise<Answer> {
    // One implementation for both paths, so the retry cannot exist on `flat` and not on `temporal` — the two routes
    // that carry the 21 first-attempt bare declines the treatment was derived from.
    return this.#answerWithBareRetry(question, turns, contract, 'temporal', questionDate);
  }

  /** Render selected sessions with their boundaries intact. */
  async #promptSessionAware(
    question: string,
    sessions: readonly AdmittedSession[],
    /**
     * The signal the caller already resolved for this question, when it did.
     *
     * Passed rather than re-resolved here because the session budget above ranked sessions with it: a second
     * resolution would build a second index, and with a vector channel the two would not be the same index.
     * `undefined` means the caller resolved nothing and `#promptOptions` falls back to the configured
     * override, which is the state every pre-`index` call site is in.
     */
    relevance?: (question: string, turn: string) => number,
  ): Promise<Answer> {
    const sessionTurns = sessions.flatMap((session) => session.turns);
    if (this.#gateReaches('multi-session') && !this.#retrievalAdmitted(sessionTurns)) {
      this.#reasons.threshold += 1;
      this.#lastDeclineReason = 'below-threshold';
      this.#resetPerQuestion();
      return null;
    }
    // §14.126. The width is decided over the turns this route will render, flattened, so the plan ranks
    // the same set `buildSessionPrompt` will spend the room on. Ranking the sessions instead would make
    // the unit of the cut a session while the unit of the budget is a character, and `MR` -- the route
    // this reaches -- is the one whose failure mode is a room too small for the events it needs.
    // L2 scene navigation is charged to the route's room rather than added on top of it: the assembled
    // prompt is what `maxPromptChars` bounds (`USER-MANUAL` §6.1, and the audit's `budget` check), so a
    // block that sits above the evidence must leave room for itself. The evidence therefore sees the
    // route's room less the block's ceiling and separator; with no navigation object the room is the
    // route's own and nothing moves.
    const navigation = this.#options.l2Summaries;
    const routeRoom = this.#promptCharsFor('multi-session');
    const blockCeiling =
      navigation === undefined
        ? 0
        : routeRoom === undefined
          ? navigation.blockChars
          : Math.max(0, Math.min(navigation.blockChars, routeRoom - 3));
    const evidenceRoom =
      navigation === undefined || routeRoom === undefined
        ? undefined
        : Math.max(1, routeRoom - blockCeiling - 2);
    const evidenceChars = this.#widthFor(question, sessionTurns, 'multi-session')?.plan
      ?.evidenceChars;
    const options = this.#promptOptions('multi-session', evidenceChars, relevance);
    const superseded = this.#supersededMarks(question, sessionTurns, 'multi-session');
    const assembleAt = (roomOverride: number | undefined) => {
      const promptOptions =
        roomOverride === undefined
          ? options
          : this.#promptOptions('multi-session', evidenceChars, relevance, roomOverride);
      return buildSessionPrompt(
        question,
        sessions,
        // The multi-session route, named here rather than defaulted: this builder is the one
        // §13.72 measured at +13, so a default would make the measurement's route the one route
        // whose reach is never written down.
        //
        // The superseded mark is the one option composed here rather than read from `#promptOptions`,
        // because `#promptOptions` is shared with the five flat routes and this is the route the
        // composition root's `askStored` reaches. A mark computed over the flattened sessions rather than
        // over what each block will carry is the same set: `buildSessionPrompt` renders every admitted turn
        // of every session, and the budget's subset is keyed by turn id.
        superseded === undefined ? promptOptions : { ...promptOptions, superseded },
      );
    };
    let assembled = assembleAt(evidenceRoom);

    // L2 scene navigation (`DESIGN-LAYERED-MEMORY.md` §4.1). The block is bounded by its own ceiling
    // and the room it reserved above, so the final prompt stays within the route's room. It describes
    // the sessions the delivered evidence actually carries, read off `assembled.carried` rather than
    // the session budget's output, because the room may drop a session the budget kept. Absent is the
    // shipped configuration: the prompt is the object `buildSessionPrompt` returned, byte for byte.
    const scenes =
      navigation === undefined
        ? ''
        : await navigation.describe({
            sessions,
            carried: assembled.carried,
            ...(routeRoom === undefined ? {} : { maxChars: blockCeiling }),
          });
    // An empty block is no block: a question whose summaries all failed (or that delivered no
    // session) is reassembled at the route's own room, so it sees exactly the evidence its control
    // sees. The navigation has already asked and counted its producer; nothing is requested twice.
    if (navigation !== undefined && scenes === '' && evidenceRoom !== undefined) {
      assembled = assembleAt(undefined);
    }

    // The boundary clock is written onto the assembled prompt rather than into the renderer, and the
    // placement is the mechanism's correctness: the clip path ends inside a turn, so "the turns the budget
    // selected" and "the turns the reader receives" are different sets on exactly the route this is for. A
    // label computed from the selected set printed a date whose text was never delivered -- caught by a
    // property test, not by inspection. `annotateSessionBoundaries` reads what was rendered, so it cannot
    // make that mistake, and it cannot move the delivered multiset either: it edits boundary lines only.
    const withClock =
      this.#options.sessionClock === true
        ? { ...assembled, prompt: annotateSessionBoundaries(assembled.prompt) }
        : assembled;
    // The navigation block sits above the evidence so the reader meets the map before the turns. Its
    // ceiling was reserved from the room before assembly, so the total stays within `maxPromptChars`.
    const delivered =
      scenes === '' ? withClock : { ...withClock, prompt: `${scenes}\n\n${withClock.prompt}` };

    // The order this prompt was cut from. `buildSessionPrompt` shares the selection with `buildPrompt`, so
    // this is the same array the room spent on this route -- which is the route `MR` reads and the one the
    // gold-coverage campaign is about.
    this.#recordRanking(question, this.#rankingIsProductOwn ? assembled.ranking : undefined);
    this.#lastReview = null;
    this.#lastVote = null;
    // Recorded before the reader is called, as the flat route already does, so a refusal leaves the
    // prompt and delivery of the question that was refused on the slots rather than nothing: the
    // provider-portability comparison needs the digest of the bytes that were sent
    // (`P1-a`, run `51354405144`).
    this.#recordEvidence(sessionTurns, assembled);
    // §13.101's sample count. One consultation is the shipped behaviour, and the loop reduces to
    // exactly the previous single call when the count is 1: same prompt, same one parse, same raw.
    const samples = this.#options.selfConsistency ?? 1;
    const answers: Answer[] = [];
    const raws: string[] = [];
    for (let index = 0; index < samples; index++) {
      answers.push(await this.#consult(delivered.prompt, 'multi-session', question));
      raws.push(this.#lastRawOutput as string);
    }
    const vote = samples === 1 ? null : voteAnswers(answers);
    if (vote !== null) {
      this.#lastVote = vote;
      if (vote.split) this.#votes.split += 1;
      else if (vote.unanimous) this.#votes.unanimous += 1;
      else this.#votes.majority += 1;
      // The retained text is the sample the answer came from rather than the last sample: a reader
      // comparing `answer` against `rawOutput` in the roster has to be reading one response, and
      // `indexOf` always finds it because `chosen` is one of `answers` by construction.
      this.#lastRawOutput = raws[answers.indexOf(vote.chosen)] as string;
    }
    const first = vote === null ? (answers[0] as Answer) : vote.chosen;
    // `#consult` assigns the raw text before parsing, so this cannot be null after it returns; the
    // assertion states a fact about that method rather than a hope about the model. A `=== null`
    // guard here would be a branch no test can enter, which is the shape §57.6 removed from this
    // file once already.
    const firstRaw = this.#lastRawOutput as string;

    // The decline that contradicts its own list. `reviewPass` below deliberately skips an
    // abstention -- "this pass audits a list that does not exist" -- and three archived runs say
    // that premise is false for MR: 10/10, 9/9 and 9/9 of its declines carry a non-empty Step 1
    // list. Those questions are pure loss, because an abstention is only correct when the gold
    // answer is a decline, and MR and TR gold never is.
    //
    // The retry quotes the list rather than re-sending the window: the list is the reader's own
    // extraction, so re-sending would make this a second sample rather than a correction (§13.100.2
    // measured what a second sample changes -- 24 of 121 answers).
    //
    // Only when the first pass declined, so no question that answered can move, and the pass can
    // only ever consult on questions that are already wrong.
    const recovery = planAbstentionRecovery(
      firstRaw,
      first !== null,
      this.#options.reviewPass === 'recover',
    );
    if (recovery.kind === 'retry') {
      this.#recoveries.attempted += 1;
      const retried = await this.#consult(
        buildRecoveryPrompt(question, recovery.items),
        'multi-session',
        question,
      );
      // A retry that declines again leaves its own text in `#lastRawOutput`, which is the honest
      // one to keep: the record's `answer` is null either way, and the last thing the reader said
      // about this question is the more informative of the two declines.
      if (retried !== null) {
        this.#recoveries.answered += 1;
        // Evidence is recorded from the prompt the answer **came from**. The recovery prompt
        // carries no evidence block, and the list it quotes came from `assembled`, so `assembled`
        // is what the reader read. Recording nothing here would make the question look like one
        // answered with no context.
        this.#recordEvidence(
          sessions.flatMap((session) => session.turns),
          delivered,
        );
        return this.#recordOutcome(retried);
      }
    }

    // §13.334. The reply-contract repair, on the route that holds half the population.
    //
    // `MEASURE-ORACLE-CEILING.md` §7.4 puts 4 of the 8 prose refusals and 2 of the 6 quotation dumps on `MR`, and
    // neither pass on this route can see either shape: the recovery pass above is told `answered: true` for a
    // refusal written in prose (`parseAnswer` returns the sentence), and the bare retry below needs the token and
    // nothing else. The three are mutually exclusive at the constructor for `reviewPass`, and disjoint by
    // `classifyReply`'s ordering for `reviewBareDecline`, so at most one of them consults on any question.
    //
    // Placed after the recovery pass and before the bare retry, which is also the reading order: a reply that
    // quoted a list and then declined belongs to `recover`; a refusal in prose belongs here; a bare token belongs
    // to the retry.
    {
      const repaired = await this.#repairReply(question, assembled, 'multi-session');
      if (repaired !== undefined) {
        // Recorded from the prompt the answer came from, for the reason the recovery branch above records it: the
        // repair prompt carries `assembled.carried` and no other evidence, so `assembled` is what the reader read.
        this.#recordEvidence(
          sessions.flatMap((session) => session.turns),
          delivered,
        );
        return this.#recordOutcome(repaired);
      }
    }

    // §13.196. The bare-decline retry, on the route that never had it.
    //
    // `41188431321` ends 58 `MR` questions on the bare token and its census claims every attempt converted, because
    // `#answerWithBareRetry` is reached from `#prompt` and `#promptWithDate` only. The registered configuration's
    // `MR` declines are prose, so the absence cost nothing until a vague block changed the shape of the decline.
    //
    // Placed **after** the recovery pass and only where that pass did not fire, because `types.ts` is right that two
    // retries on one route make any movement two variables: the recovery pass quotes the reader's own list back and
    // this one re-reads the evidence. A bare decline carries no list, so the recovery pass cannot act on it -- that
    // gap is exactly the population this covers, and in the registered `reviewPass: bare` mode the recovery pass is
    // off entirely.
    if (
      first === null &&
      this.#options.reviewBareDecline === true &&
      isBareDecline(this.#lastRawOutput)
    ) {
      this.#bareRetries.attempted += 1;
      // `assembled.carried`, not `kept`, for the reason `#answerWithBareRetry` records at length: the retry must
      // re-read the evidence the first pass was given, not the window the route admitted.
      const second = await this.#consult(
        buildRetryPrompt(question, assembled.carried, options),
        'multi-session',
        question,
      );
      if (second !== null) this.#bareRetries.answered += 1;
      this.#recordEvidence(
        sessions.flatMap((session) => session.turns),
        delivered,
      );
      return this.#recordOutcome(second);
    }

    // §13.363. The specification pass: a ledger built before the question, and a plan rather than a list.
    //
    // The pass this replaces asked the reader for "the single bare number this item contributes" and lost
    // **9.5 multi-session questions** doing it, with no arithmetic error among the ten losses: `$12` was
    // tagged 60 (a mug count), `$300` was tagged 700 (spent, not earned), `0.5 hours` was tagged 0 (a
    // fraction is not a count). The autoreview located the failure in the *selection* of the quantity, so
    // this pass does not ask for quantities at all -- it asks for a scope, a conjunction of field filters
    // and an operation, and runs that plan over a ledger whose rows were compiled by programme from the
    // same admitted turns the reader was given.
    //
    // Three gates, each a state this pass must not enter, and they are the tally pass's own: a decline has
    // nothing to compute over (the audit's rule), a derivation question would be answered with an age
    // instead of a difference (`question-shape.ts` owns it), and reach is the route itself -- the other
    // five capabilities answer from byte-identical prompts because this branch is never reached for them.
    if (this.#options.reviewPass === 'spec' && first !== null && isTallyQuestion(question)) {
      // The ledger is compiled from the admitted turns, not from the corpus: `support` then indexes the
      // same strings the reader was shown, so a count and the prompt cannot disagree about what a step is.
      const ledger = buildLedger(
        sessions.map((session) => session.turns.map((turn) => turn.content)),
      );
      const plan = buildSpecPrompt(question, ledger);
      this.#audits.attempted += 1;
      await this.#consult(plan.prompt, 'multi-session', question);
      const parsed = parseEventSpec(this.#lastRawOutput as string, ledger.steps, ledger.sessions);
      const result = parsed.kind === 'spec' ? executeSpec(ledger, parsed.spec) : null;
      const answered = result === null ? null : renderAggregate(result);
      // The two refusals are one branch because they are one population for the census: no substitution was
      // offered. Narrowing them separately would leave `result` possibly-null below, and the authorization
      // needs a computed result to read a support list from.
      if (result === null || answered === null) {
        // One counter for two shapes of "the plan did not produce an answer", and the shape is
        // recoverable from the response: an unreadable plan leaves prose, an empty plan leaves a plan
        // that selected nothing, and a mixed-unit sum leaves a plan that added two quantities. Counting
        // them together keeps the census's identity (`specified = attempted - refused`) checkable, which
        // is worth more than a fourth number that could disagree with the other three.
        this.#specRefusals += 1;
        this.#recordEvidence(
          sessions.flatMap((session) => session.turns),
          delivered,
        );
        return this.#recordOutcome(first);
      }
      // §13.365's relation, recorded and not yet acted on: the arithmetic of the veto lands before the
      // dispatch that prices it, because a relation nobody recorded cannot be measured afterwards.
      const authorization: SpecAuthorization = authoriseSpecSubstitution(result, ledger, first);
      this.#specAuthorization.evaluated += 1;
      if (authorization.authorized) this.#specAuthorization.authorized += 1;
      this.#specAuthorization.selected += authorization.selected;
      this.#specAuthorization.supportHits += authorization.supportHits;
      this.#specAuthorization.ledgerRows += authorization.ledgerRows;
      this.#specAuthorization.tokens += authorization.tokens;
      if (answered !== first) this.#audits.changed += 1;
      this.#lastReview = { first, final: answered, changed: answered !== first };
      // Delivery stays retrieval's own prompt, coverage comes from the pass. The ledger is built from the
      // admitted turns, so what the answer came from and what retrieval delivered are the same evidence --
      // which is a stronger claim than the tally pass can make, and it is why the two are recorded the
      // same way here even though the prompts differ.
      this.#recordDelivery(delivered);
      this.#recordCoverage(
        sessions.flatMap((session) => session.turns),
        delivered,
      );
      return this.#recordOutcome(answered);
    }

    // §13.362. The tally pass, which is the arithmetic the audit pass is instructed not to do.
    //
    // The population is not a hypothesis: on run `42533236864`, **102 of the 121 multi-session questions
    // ask for a count or a total and 18 of the capability's 20 failures are inside that 102** (82.4%
    // there, 19 of 19 elsewhere). Every one of them carries its gold turns, and the misses are
    // off-by-one counts, wrong sums, and `37f165cf` answering "440 pages and 416 pages" against a gold of
    // 856 -- the reader found the operands and did not add them.
    //
    // Three gates, each a state this pass must not enter. A **decline** has no list (the audit's own
    // rule). A question whose answer is a name, a maximum or a derivation has nothing to sum here:
    // `question-shape.ts` owns the derivation prompt and this arithmetic would answer "how many years
    // older" with an age. And the reach is the multi-session route by construction, so the other five
    // capabilities answer from byte-identical prompts.
    if (this.#options.reviewPass === 'tally' && first !== null && isTallyQuestion(question)) {
      const tallyPrompt = buildTallyPrompt(question, sessions, firstRaw, options);
      // Counted before the call and compared after it, for the reason the audit branch gives: `attempted`
      // has to mean "a consultation was issued".
      this.#audits.attempted += 1;
      await this.#consult(tallyPrompt.prompt, 'multi-session', question);
      const ledger = parseTallyLedger(this.#lastRawOutput as string);
      if (ledger.kind === 'refused') {
        this.#tallyRefusals += 1;
        // The first pass's answer stands, and the evidence recorded is the prompt that answer came from.
        // A partial sum is not a partial answer: dropping the line that did not parse would answer 440
        // for a question whose gold is 856, with the same confidence as a complete ledger.
        this.#recordEvidence(
          sessions.flatMap((session) => session.turns),
          delivered,
        );
        return this.#recordOutcome(first);
      }
      const answered = renderTally(tallyTotal(ledger.entries));
      if (answered !== first) this.#audits.changed += 1;
      this.#lastReview = { first, final: answered, changed: answered !== first };
      // Delivery from retrieval's prompt and coverage from this one, which is the split §13.262 states:
      // the tally pass re-selects evidence against the room its instruction needs, so what the answer
      // came from is its own prompt while what retrieval delivered is unchanged.
      this.#recordDelivery(delivered);
      this.#recordCoverage(
        sessions.flatMap((session) => session.turns),
        tallyPrompt,
      );
      return this.#recordOutcome(answered);
    }

    // §13.94's second consultation. Two conditions, each a state this pass must not enter: no pass
    // was configured, or the first pass declined -- an abstention is a decision, and this pass audits
    // a list that does not exist.
    if (this.#options.reviewPass !== 'audit' || first === null) {
      // Flattened for the two measurements the builder cannot report, which are about
      // the **offer** and not the delivery: the prompt keeps its boundaries, the offer
      // is one list of admitted turns, and the boundary is presentation. A reader
      // comparing this against the carried set wants the same turns the session
      // admission produced, and `lastAdmittedEvidence` counts them in the record's own
      // unit.
      this.#recordEvidence(
        sessions.flatMap((session) => session.turns),
        delivered,
      );
      // The answer the caller receives, recorded once. With a vote this is the majority's answer;
      // with one consultation it is that consultation's. Either way the question contributes one
      // census outcome (§13.107).
      return this.#recordOutcome(first);
    }

    const audit = buildAuditPrompt(question, sessions, firstRaw, options);
    // Counted before the call and compared after it, because `attempted` has to mean "a consultation was
    // issued": a counter incremented on the returned value would report a provider fault as a pass that never
    // fired, and the two are different findings about the run.
    this.#audits.attempted += 1;
    const final = await this.#consult(audit.prompt, 'multi-session', question);
    if (final !== first) this.#audits.changed += 1;
    this.#lastReview = { first, final, changed: first !== final };
    // Two facts, two sources (§13.262). Coverage comes from the prompt the **answer came from**:
    // recording the first pass would describe a consultation whose answer was discarded, and every
    // coverage count would then be about evidence the reader was not answering from. Delivery comes
    // from the first pass, because that is the prompt retrieval built -- the audit re-selects evidence
    // against the room its own instruction needs, so taking delivery from it would report a retrieval
    // change on every question a *review* touched.
    this.#recordDelivery(delivered);
    this.#recordCoverage(
      sessions.flatMap((session) => session.turns),
      audit,
    );
    // The **final** answer, not the first pass: the first pass was discarded, and a census that
    // counted it would report a question as answered whose answer no reader saw. This is also why
    // the audit run's census used to double — two calls, two outcomes, one question.
    return this.#recordOutcome(final);
  }

  /**
   * The reader that answers one route, or the run's reader when the route names none.
   *
   * §13.197 measured the reader axis as a **per-route** effect: `temporal` and `multi-session` end their blocks with
   * *"reply with the Step 2 number alone"*, and the reader that obeys them gained four `TR` questions with none lost,
   * while the same reader cost `IE` sixteen. A run therefore needs two readers and a rule for which route gets which,
   * and the rule belongs here because this is the only layer that knows the route at the moment of the call.
   *
   * `#llm` is the fallback rather than a required entry: a map covering one route must not force a caller to name the
   * other five, and absent means exactly the behaviour every archived artifact was produced under.
   */
  #readerFor(route: TurnCapRoute): LLM {
    return this.#options.readerByRoute?.[route] ?? this.#llm;
  }

  /**
   * Ask the model, retain its text, and tally which of its two outcomes it was.
   *
   * The single place a model outcome is recorded, for the reason `#promptOptions`
   * resolves the rendering in one place: three copies of the `llm` / `answered`
   * branch is three chances for two routes to disagree about the same model
   * behaviour, and the census is only readable if one decline counts once.
   *
   * ## Why this is here and not in `answerAbstention`
   *
   * It was in `answerAbstention` alone, and `runBenchmark` dispatches that method
   * only for `capability === 'ABS'`. So the census covered one route, and the
   * sustained loss this arm exists to explain -- MR and TR, 13 -> 0 and 16 -> 0 in
   * §13 -- never entered it. §58 made that scope legible in the artifact and
   * deliberately left the counter narrow; §13 is what made narrowing untenable,
   * because no other field in the artifact could say which route declined.
   *
   * ## Why `answerAbstention` no longer tallies the model outcome itself
   *
   * It still tallies `empty` and `threshold`, which are decisions made *before*
   * this call and that no other route can reach. Its own `llm` / `answered`
   * branch was removed rather than left in place, because with this method
   * tallying every route the abstention route would otherwise count one decline
   * twice -- and it would overstate exactly the route that was already correct.
   */
  async #consult(prompt: string, route: TurnCapRoute, question: string): Promise<Answer> {
    const buildSpan = this.#observer.span(
      MEMORY_SIGNALS.promptBuildSpan,
      { 'cortex.route': route },
      this.#questionTelemetry,
    );
    let augmented: string;
    try {
      const asked =
        this.#options.citations === true ? `${prompt}\n\n${CITATION_INSTRUCTION}` : prompt;
      augmented = await this.#withAugmentation(asked, route, question);
      buildSpan.setAttribute('cortex.prompt.chars', augmented.length);
      // Every route records its delivered evidence before it reaches the reader, so the slot holds
      // an array here by construction; the public accessor still reports `null` before any question.
      const evidence = this.#lastRetrievedContext as readonly string[];
      buildSpan.setAttribute('cortex.evidence.count', evidence.length);
      buildSpan.setAttribute('cortex.stable.chars', this.#augmentation?.block.length ?? 0);
      buildSpan.setAttribute('cortex.augment.providers', this.#augmentationReadings().length);
      buildSpan.setStatus('ok');
    } finally {
      buildSpan.end();
    }
    const raw = await this.#completeReader(augmented, route);
    // Retained before the parse, not after: `parseAnswer` returns the summary
    // and the text it summarised is gone by then. See `#lastRawOutput`.
    this.#lastRawOutput = raw;
    return parseAnswer(raw);
  }

  /**
   * Prepends the stable augmentation block for this question, once.
   *
   * The block is bounded by the room the route's prompt still has, computed from the assembled
   * prompt rather than a constant, and is cached per question so a retry or a second look sees the
   * same prefix. Without configured augmenters this is the identity on bytes.
   */
  async #withAugmentation(prompt: string, route: TurnCapRoute, question: string): Promise<string> {
    const augmenters = this.#options.contextAugmenters;
    if (augmenters === undefined || augmenters.length === 0) return prompt;
    if (this.#augmentation === undefined) {
      const room = this.#promptCharsFor(route) ?? DEFAULT_MAX_PROMPT_CHARS;
      const request: AugmentRequest = {
        question,
        route,
        budgetChars: Math.max(0, room - prompt.length),
        ...(this.#questionScope === undefined ? {} : { scope: this.#questionScope }),
        ...(this.#questionTelemetry === undefined ? {} : { telemetry: this.#questionTelemetry }),
      };
      const result = await augmentContext({
        augmenters,
        request,
        telemetry: this.#observer.telemetry,
      });
      this.#augmentation = { block: result.text, readings: result.readings };
      if (result.text.length > 0 && this.#lastPromptText !== null) {
        this.#lastPromptText = `${result.text}\n\n${this.#lastPromptText}`;
      }
    }
    const block = this.#augmentation.block;
    return block.length === 0 ? prompt : `${block}\n\n${prompt}`;
  }

  /**
   * One reader call, with a throw booked as the question's `failed` outcome before it propagates.
   *
   * ## Why the catch is here and not at the callers
   *
   * Every LLM consultation the memory issues -- the answer call, the retries, the audit passes,
   * the second look -- goes through this method, and the outcome census needs to see the one
   * that ended in an exception. The harness substitutes a blank `''` for a question whose reader
   * raised (`benchmark.ts`'s provider-refusal and transport-loss catches) and keeps it in the
   * accuracy denominator; without a row in the census that question-answer has no outcome at
   * all, which is the `census-unit` failure run `50347059442` recorded (480 against 484).
   *
   * ## Why this cannot double-count a question
   *
   * `#recordOutcome` is reached only on a route's return, after every consultation it made has
   * finished. A throw abandons the route where it stands, so the first exception is the only
   * outcome this question books: a self-consistency sample or a bare-decline retry that raised
   * after an earlier sample returned leaves `llm`/`answered` at zero and `failed` at one.
   */
  async #completeReader(
    prompt: string,
    route: TurnCapRoute,
    opts?: { maxTokens?: number; temperature?: number },
  ): Promise<string> {
    try {
      return await this.#readerFor(route).complete(prompt, opts);
    } catch (error) {
      this.#reasons.failed += 1;
      // The delivery stays and only the model's own outcome is cleared: the reader was reached,
      // the prompt was built and sent, and the provider's refusal is why there is no answer. That
      // is the state a provider comparison needs -- run `51354405144`: question `46a3abf7`,
      // refused by `glm-4.6` on all four repetitions, was the one prompt digest `P1-a` could not
      // see -- and it cannot publish another question's text: `#enterRoute` resets every delivery
      // slot before the question starts, so what survives a throw is this question's own
      // delivery. The outcome is still the question's one `failed` booking, and a throw on a later
      // consultation of the same question clears `#lastRawOutput`, `#lastReview` and `#lastVote`
      // because the question produced no outcome of its own.
      this.#clearModelOutcome();
      throw error;
    }
  }

  /**
   * Count one question's outcome, and return it unchanged so call sites can `return` through here.
   *
   * ## Why this is separate from `#consult`
   *
   * It was inside `#consult` — the per-**call** method — and that made the census's unit depend on
   * how many times a question happened to be consulted. `selfConsistency: 3` turned one question
   * into three outcomes and the voting run's artifact published a census summing to **2,968**
   * against the 2,000 its roster implies; `reviewPass: 'audit'` did the same with one surplus call.
   * Nothing in that artifact said the denominator had changed, which is what made it a measurement
   * defect rather than a cosmetic one: an abstention rate computed from it is not comparable with
   * any control run's.
   *
   * The unit is the **question answered**, because that is the unit every count in the artifact is
   * about — `questionCount x runs` declares how many answers a run produces, and this census has to
   * agree with it.
   *
   * ## Why the tally returns its argument
   *
   * So a call site reads `return this.#recordOutcome(await ...)` and cannot record one answer while
   * returning another. Every route now records exactly the value it hands the caller, which is the
   * property the audit pass needed: it discards the first pass, so the first pass must not be
   * counted.
   */
  #recordOutcome(answer: Answer): Answer {
    this.#reasons[answer === null ? 'llm' : 'answered'] += 1;
    this.#lastDeclineReason = answer === null ? 'no-answer' : null;
    return answer;
  }

  /**
   * The prompt options every route shares, including the resolved rendering.
   *
   * The run names a **prompt contract** -- that is the published knob, and its
   * name is what prior artifacts and the arm's CLI carry. What the run is
   * actually varying is the **evidence rendering**, and this is the single place
   * the former is translated into the latter. Resolving it here rather than at
   * each call site is what makes the reachable set "every route" rather than
   * "whichever route happens to funnel through one private method": MR and TR
   * build their prompts outside `#prompt`, and previously received no rendering
   * at all -- the 28-question loss at `bcf66463` was on exactly those two routes
   * plus the two flat ones this reaches as well.
   *
   * The translation is total over `PROMPT_CONTRACTS`: every contract either names
   * a rendering or deliberately does not, and the default reproduces the baseline
   * byte for byte so prior artifacts stay comparable.
   */
  /**
   * Whether the per-turn cap reaches this route.
   *
   * One predicate for the six paths, and the reason it is not inlined at each of them is
   * §13.72's result: the same cap is worth **+13 on MR and −30 on IE**, so the reach is not a
   * detail of one call site. Absent means every route (what §13.68 shipped); an empty list
   * reaches none.
   */
  #capReaches(route: TurnCapRoute): boolean {
    const routes = this.#options.maxTurnCharsRoutes;
    return routes === undefined || routes.includes(route);
  }

  /**
   * The character room this route's prompt is assembled under.
   *
   * One lookup, in one place, for the reason `#capReaches` is one predicate: the six paths resolve
   * their options here, so a route cannot be added and silently keep a room the run's artifact says
   * it does not have. An unnamed route falls back to {@link CortexMemoryOptions.maxPromptChars} --
   * the global room -- which is what makes a two-route map leave the other four byte-identical.
   *
   * `??` rather than a truthiness test, because a room of `0` is a value the caller may mean (it
   * produces the degenerate prompt `fitToBudget` already handles) and silently substituting the
   * global room for it would make the artifact describe a prompt that was never assembled.
   */
  #promptCharsFor(route: TurnCapRoute): number | undefined {
    const named = this.#options.maxPromptCharsByRoute?.[route];
    return named ?? this.#options.maxPromptChars;
  }

  /**
   * The turns whose own words state a value the evidence later replaces, or `undefined` when the arm is
   * off.
   *
   * ## Why the reach is five routes, and why that is one more than the side block's
   *
   * `conflicts` reaches four: the block is excluded from abstention (its gold is a decline) and from
   * multi-session, where "a block that flattened the sessions back into one order would undo the one
   * thing that builder is for". Neither reason transfers to a mark. A mark is not a section — it is
   * appended to a turn **inside** its block, so the session boundaries are exactly where the renderer
   * drew them — and it names no value, so it is not an invitation to answer.
   *
   * The first draft of this method copied `conflicts`' reach anyway, on the argument that an arm which
   * reached one route more than its own control is two variables. Composing the product then showed what
   * that costs: `askStored` — the only method `assembleMemory` gives a customer for asking a question of
   * a transcript — routes to **multi-session**, so a mark excluded there would have been a mechanism that
   * exists in the package and is unreachable from the composition root. The reach is five, and the test
   * that catches this class is in `assemble.test.ts`, where it is asserted through `askStored` rather than
   * through a route method.
   *
   * Abstention stays excluded, and its reason is the same one the side block gives: `ABS`'s gold is a
   * decline and its evidence arrives to be declined over.
   *
   * ## Why it is computed here and not inside the builder
   *
   * Because the selection is a function of the **route-filtered** turns, and only this depth knows which
   * turns those are. A mark computed over the unfiltered list would name a turn the route then dropped,
   * which renders as a mechanism that fired with nothing to show.
   *
   * ## `undefined` for both "off" and "nothing to mark", because the two produce the same prompt
   *
   * They are not the same fact about the run, and the run says which one it is: the configuration is in
   * the artifact (`supersededRendering`), and whether it had anything to mark is what a paired reading
   * against the control measures. Returning an empty map instead would put a `superseded` key on every
   * prompt options record, which is the always-present-key defect the `knownUpdates` comment records.
   */
  #supersededMarks(
    question: string,
    turns: readonly AdmittedTurn[],
    route: TurnCapRoute,
  ): SupersededMarks | undefined {
    const rendering = this.#options.supersededRendering;
    if (rendering === 'off' || rendering === undefined) return undefined;
    if (route === 'abstention') return undefined;
    const replaced = supersededTurns(question, turns);
    if (replaced.length === 0) return undefined;
    return { rendering, turns: new Map(replaced.map((entry) => [entry.id, entry.sentence])) };
  }

  /**
   * Insert the related-statements block between the evidence and the question.
   *
   * ## Why the insertion is here and not in a builder
   *
   * The five routes that assemble through `#answerWithBareRetry` end at one `buildPrompt` call, and
   * the block is a function of two things that exist only at this depth: the question, and the
   * **carried** set after the budget decided it. Computing it inside `buildPrompt` would put it
   * before `fitToBudget`, where the block's characters would compete with the evidence for the
   * room — a run would then carry fewer turns than its control and the reading could no longer be
   * attributed to the block. Inserting after the event keeps the delivered multiset byte-identical,
   * which `conflict-reach.test.ts` asserts by deleting the block and requiring the control's prompt
   * back.
   *
   * ## Why abstention and multi-session do not get it
   *
   * The abstention route's gold is a decline, 29 of its 30 answers are the bare token and it reads
   * 30/30: a block showing it two statements about the question's subject is an invitation to
   * answer, which on that population is an invitation to be wrong. `#promptSessionAware` hands
   * `buildSessionPrompt` **sessions** and renders them with their boundaries intact, and a block
   * that flattened them back into one order would undo the one thing that builder is for. The reach
   * is therefore four routes and is stated rather than discovered.
   */
  #withConflicts(
    question: string,
    turns: readonly AdmittedTurn[],
    route: TurnCapRoute,
    assembled: AssembledPrompt,
  ): AssembledPrompt {
    if (this.#options.conflicts !== true) return assembled;
    if (route === 'abstention') return assembled;
    return {
      ...assembled,
      prompt: insertRelatedStatements(assembled.prompt, conflictBlock(question, turns)),
    };
  }

  /**
   * This question's evidence budget, or `undefined` when the arm did not ask for one.
   *
   * One method rather than a call to `planEvidenceRoom` at each of the two builders that can carry
   * evidence, for the reason `#capReaches` is one predicate: the six paths resolve their options in one
   * place, so a route cannot be added and silently answer at its full width while the artifact reports a
   * cap. The decision is also recorded -- {@link #lastWidth} -- because `price` is not the only thing a
   * reader needs: "the plan did not act" and "the plan acted and delivered what it asked for" are
   * different findings about the mechanism, and only the second is evidence that the cut is affordable.
   */
  #widthFor(
    question: string,
    turns: readonly AdmittedTurn[],
    route: TurnCapRoute,
  ): WidthDecision | undefined {
    const options = this.#options.widthPlan;
    if (options === undefined) {
      // Cleared rather than left alone, so `lastWidth()` describes **this** question. A run that turned
      // the option off halfway would otherwise report the previous question's cut against a prompt it did
      // not produce, which is the same defect `#lastReview` is reset at the start of every question for.
      this.#lastWidth = undefined;
      return undefined;
    }
    const decision = planEvidenceRoom(
      question,
      turns.map((turn) => turn.content),
      options,
      // The characters each turn will actually contribute, which is the turn's length only when no cap
      // reaches this route. The registered arm caps one turn at 400 characters on `multi-session` and
      // `temporal` (§13.68), so a budget measured on raw lengths would be twelve times the prompt it
      // budgets on a 5,000-character turn: `fitToBudget` would read the plan as non-binding and the
      // mechanism would do nothing on exactly the two routes it exists for.
      this.#renderedChars(question, turns, route),
    );
    this.#lastWidth = decision;
    return decision;
  }

  /**
   * What each of these turns contributes to the prompt, as the renderer will print it.
   *
   * Resolved through `#capReaches` rather than by reading `maxTurnChars` directly, for the reason that
   * predicate exists: the cap's reach is a list, and a plan that assumed the cap reached every route
   * would under-fund the four routes it does not reach. Absent means the whole turn.
   */
  #renderedChars(
    question: string,
    turns: readonly AdmittedTurn[],
    route: TurnCapRoute,
  ): readonly number[] | undefined {
    const cap = this.#options.maxTurnChars;
    if (cap === undefined || !this.#capReaches(route)) return undefined;
    // Under `layered` the cap does not bound a turn -- the form does -- so the estimate cannot be
    // `min(length, cap)` any more. It is `resolveCappedTurn`, the same function the renderer calls on the
    // same content, which is what makes "the plan and the prompt agree" a property of the code rather than
    // of a test: `43259468403` was cancelled because a plan budgeted raw lengths against a 400-character
    // rendering, and a second estimate here would be that defect with a new cause.
    if (this.#options.resolution === 'layered') {
      return turns.map((turn) => resolveCappedTurn(question, turn.content, cap).chars);
    }
    return turns.map((turn) => Math.min(turn.content.length, cap));
  }

  /**
   * The relevance signal this question is answered with.
   *
   * Three states, and the order between them is the contract:
   *
   * 1. **`relevanceFor` supplied** -- returned untouched. The arm passes `cortex-eval`'s index through it, so
   *    a measured run and a shipped run cannot drift: the override is what makes the reading describe the
   *    product rather than a second implementation of it.
   * 2. **`index` configured** -- the product builds the index over the turns of *this* question, primes the
   *    vector channel in one batch, and returns a synchronous lookup. `#lastIndex` records what it did.
   * 3. **Neither** -- `undefined`, and the prompt keeps its previous behaviour byte for byte: arrival order,
   *    clipped from the tail. That third state is not a fallback for a broken configuration; it is the
   *    configuration every run on record was taken with, and changing it silently would move every delta.
   *
   * The index is built per question because the corpus arrives per question
   * (`answerSessions(question, sessions)`). A caller with a stable corpus holds one `SearchIndex` and passes
   * `relevanceFor`; that is the same path state 1 covers, not a fourth one.
   */
  async #relevanceFor(
    question: string,
    turns: readonly AdmittedTurn[],
    /**
     * The session boundaries this route holds, when it holds any.
     *
     * Supplied by the one caller that has them, and required by `'session-text'` because that unit scores a
     * **document** rather than a turn: without boundaries there is no document to score, and a fallback to
     * per-turn scoring would be a run whose artifact says `relevanceUnits: 'session-text'` while nothing
     * about it differs from the turn unit — the inert-configuration class `§10.10` recorded. Refused rather
     * than degraded, and the message names the field so the fix is in the call rather than in a search.
     */
    sessions?: readonly (readonly AdmittedTurn[])[],
    /**
     * Whether this call owns the per-question census slots.
     *
     * `true` for every route that asks and answers a question, because those slots describe **that**
     * question's prompt. `false` for {@link CortexMemory.search}, which is the same signal built for a query
     * the caller wrote: a caller that answers and then searches would otherwise read `rankingCensusOf` as
     * `undefined` on the answer it just took, and a caller that searches first would have its ownerless
     * ranking attributed to the question that followed. The **cost** is still folded either way — the index
     * was built and the bill is real — because "this call did not own the slots" is not "this call was free".
     */
    options: { readonly record?: boolean } = {},
  ): Promise<((question: string, turn: string) => number) | undefined> {
    // Cleared here rather than at each exit, so the slot can never describe a question this call is not
    // answering: the three states below are "the caller ranked", "the product ranked" and "nothing ranked",
    // and only the second writes. Two assignments on every question, including the two paths that do not
    // build an index -- which is the price of a slot whose staleness would otherwise be unobservable.
    //
    // A call that does not own the slots skips the clearing as well as the writing: clearing is a write of
    // "no ranking", and a search that erased the answer's census would be the first half of the attribution
    // defect with the report already filed.
    const record = options.record ?? true;
    if (record) {
      this.#lastRanking = [];
      this.#lastRankingQuestion = null;
      this.#rankingIsProductOwn = false;
    }
    const override = this.#options.relevanceFor;
    if (override !== undefined) return override;

    const index = this.#indexOptions;
    if (index === undefined || turns.length === 0) return undefined;

    // A session scored as a document, or the turn unit as it has always been. The branch is on the
    // configured unit rather than on whether boundaries arrived, so a run that named `'session-text'` and
    // reached a route without them fails loudly instead of producing turn-unit numbers under a session-unit
    // label.
    //
    // `boundaries` is assigned once and read three times below, rather than re-testing
    // `asDocument && sessions !== undefined` at each use: after the refusal the conjunction is settled, so a
    // repeated test is a branch the throw has already made unreachable -- and an unreachable branch in this
    // file is a finding at the 100% ratchet, not a dead line.
    const documentUnit = this.#options.relevanceUnits === 'session-text';
    const boundaries = documentUnit ? sessions : undefined;
    if (documentUnit && boundaries === undefined) {
      throw new Error(
        "relevanceUnits: 'session-text' scores a whole session as one document, so it needs the session " +
          'boundaries this call did not receive. It is reachable from answerSessions(), which has them, and ' +
          'not from the flat routes, which flatten the corpus before ranking. Drop the unit to "turn" for a ' +
          'flat route, or answer through answerSessions().',
      );
    }
    // The texts the index embeds. One per turn, or one per session, and the second is the whole of what
    // `'session-text'` changes about the index — the selector below is shared with `'session'`.
    const documents =
      boundaries === undefined
        ? turns.map((turn) => turn.content)
        : boundaries.map((session) => session.map((turn) => turn.content).join('\n'));

    const built = new SearchIndex(index);
    built.add(documents);
    await built.prime();
    // `k` is spent per channel by the index and again on the fused list, so a caller naming `k` bounds the
    // pool the budget may draw from rather than only the vector channel's contribution to it.
    const scorer = await built.lookup(question, index.k);
    // The slot stays clear here. The index's own order is **not** the delivered order -- the selector
    // quantises scores and breaks the resulting ties by arrival, and scores turns the index deduplicated --
    // so the ranking is written by the prompt builder, from the array it actually spent
    // (`AssembledPrompt.ranking`). Recording the pool here was the round-147 proxy that `a1cc6108`
    // contradicted: a gold turn at pool rank 199 on a window that delivered 204 turns.
    // After the lookup, not before: the query embedding and the reranker both fire inside it, so a census
    // taken earlier would report a run that made one model call and never the second -- and `rerankCalls`
    // would be zero on every run, which is the exact count a reader would use to decide the stage ran.
    const census = built.census();
    // Folded from the same census object the field above holds, rather than from a second `census()` call:
    // the two counters would then be free to disagree if that call ever became non-idempotent, and an
    // artifact whose per-question and cumulative numbers disagree is unreadable in the one place it matters.
    //
    // Folded **before** the `record` branch and unconditionally, because this counter answers what the run
    // has paid rather than what the current question looked like, and a search pays the same bill an answer
    // does.
    this.#indexCost = foldIndexCost(this.#indexCost, census);
    if (record) {
      this.#lastIndex = census;
      this.#rankingIsProductOwn = true;
    }

    if (boundaries !== undefined) {
      // The projection that makes the comparison single-variable. Every turn of a session carries that
      // session's own score, so `'session'`'s "maximum of its turns" **is** the session score and the
      // selector needs no second implementation. See `PromptOptions.relevanceUnits`.
      //
      // First occurrence wins, which is `SearchIndex.lookup`'s own rule for a repeated text ("the first
      // occurrence of a text is its best score"). A text that appears in two sessions therefore takes the
      // score of the session it first arrived in, matching the arrival-order tie-break the selector uses for
      // sessions the signal cannot separate — a second rule here would let one turn be ranked under one
      // session and grouped under another.
      const projected = new Map<string, number>();
      boundaries.forEach((session, at) => {
        const score = scorer(question, documents[at] as string);
        for (const turn of session) {
          if (!projected.has(turn.content)) projected.set(turn.content, score);
        }
      });
      // No `?? 0`. A text the projection never saw is impossible — `projected` is built from the same
      // boundaries the prompt's turns come from — and a default of zero would rank it at the bottom instead
      // of saying so. Left unmapped, the `undefined` reaches `validateRelevance`, which refuses a
      // non-finite score by name; a silent zero would make the same state read as a real ranking.
      return (_question: string, text: string) => projected.get(text) as number;
    }

    return scorer;
  }

  #promptOptions(
    route: TurnCapRoute,
    evidenceChars?: number,
    relevance?: (question: string, turn: string) => number,
    roomOverride?: number,
  ): PromptOptions {
    // The resolved signal is the parameter when this route resolved one, and the configured override
    // otherwise. Threaded as an argument rather than read from `#options` at each call site because the
    // product's own index is a *per-question* signal: it does not exist until the question is known, and a
    // lookup that fell back to the field would hand four routes the previous question's ranking.
    const signal = relevance ?? this.#options.relevanceFor;
    // `promptContract` is absent on every pre-switch construction, and an absent
    // contract means the baseline rendering -- which is the same answer as naming
    // `abstention`. The lookup is guarded rather than defaulted so the record stays a
    // partial map: defaulting here would make an unknown name resolve to
    // `abstention`'s (absent) entry instead of failing loudly at the parse boundary,
    // which is where `readPromptContract` already rejects it.
    const named = this.#options.promptContract;
    const rendering = named === undefined ? undefined : RENDERING_BY_CONTRACT[named];
    // The second property a contract can name, resolved in the same place and for the same
    // reason: an option resolved at a call site is an option a route can miss. Only
    // `buildSessionPrompt` reads it, so the reach is the multi-session route by construction --
    // which is what makes the other five an internal control rather than a second treatment.
    const assembly = named === undefined ? undefined : ASSEMBLY_BY_CONTRACT[named];
    // The ask is a second, independent axis and is resolved the same way, in the same
    // place, for the same reason. §13 requires them to move separately: the ask
    // experiment holds the rendering at whatever the run named.
    const ask = this.#options.ask;
    const room = roomOverride ?? this.#promptCharsFor(route);
    return {
      ...(room === undefined ? {} : { maxChars: room }),
      // On by default, and decided here rather than at the six builders: the sentence is a statement about
      // the block below it, so a route that missed it would answer from turns whose provenance it never
      // stated. `??` rather than `||` because a caller may name `false` explicitly and that has to survive
      // -- `types.ts` records the switch as the way an archived prompt stays reproducible.
      arrivalNote: this.#options.arrivalNote ?? true,
      // §14.126's per-question width, resolved at the call sites that have the **question** rather than
      // here, because this method's only argument beyond the route is what the route needs. Forwarded
      // rather than computed here for the same reason `maxChars` is resolved here and not at the six
      // prompt builders: an option resolved at a call site is an option a route can miss, and a route that
      // missed this one would answer at its full width while the artifact reported a cap.
      ...(evidenceChars === undefined ? {} : { maxEvidenceChars: evidenceChars }),
      // §13.68's width, now reached through §13.73's route list. The decision is made HERE
      // rather than at the six call sites, so a route cannot be added and silently receive a
      // cap that the run's artifact says reaches two routes. `undefined` means "every route"
      // and reproduces §13.68 byte for byte; `[]` reaches none and is how the option is
      // disabled without being removed. Spread conditionally because `prompt.ts` tests
      // `=== undefined` to mean "no cap", and an always-present key holding `undefined` is the
      // state `types.ts` records as indistinguishable from absent.
      ...(this.#options.maxTurnChars === undefined || !this.#capReaches(route)
        ? {}
        : {
            maxTurnChars: this.#options.maxTurnChars,
            // Bound to the cap rather than independent of it, because the marker describes a cut
            // the cap performed: forwarding it on a route the cap does not reach would be a
            // render option that cannot act, and forwarding it while the cap is absent would be
            // one with nothing to describe. Both are inert on their own, and the pairing here is
            // what keeps a config line from claiming a visible cut on a prompt that has none.
            ...(this.#options.turnCutMarker === undefined
              ? {}
              : { turnCutMarker: this.#options.turnCutMarker }),
            // The window rides the same spread for the same reason, and on the same reach: it is a
            // way of spending the cap, so a route whose cap was withdrawn must not keep a window.
            ...(this.#options.turnWindow === undefined
              ? {}
              : { turnWindow: this.#options.turnWindow }),
            // The resolution rides the same spread and the same reach, for the reason one line up: it is
            // another way of spending the cap, so a route whose cap was withdrawn must not keep a resolution
            // -- a form list on an uncapped route would print every turn whole while the configuration line
            // named a treatment nothing received.
            ...(this.#options.resolution === undefined
              ? {}
              : { resolution: this.#options.resolution }),
          }),
      ...(rendering === undefined ? {} : { rendering }),
      ...(ask === undefined ? {} : { ask }),
      ...(assembly === undefined ? {} : { assembly }),
      // Forwarded here rather than at each `#prompt*` call site, so the three routes
      // cannot disagree about whether the budget is spent on relevant turns -- the
      // same argument `#admit` makes for applying the session budget in one place.
      // Spread conditionally because `admission.ts` and this class both treat a
      // present-but-undefined key as "configured".
      ...(signal === undefined ? {} : { relevanceFor: signal }),
      // Forwarded for the same reason and from the same place. Only the multi-session
      // route reads it, and that is a property of the route rather than of this
      // forwarding: `buildPrompt` receives no session boundary, so a selection in
      // sessions cannot be expressed there and the option is inert on flat, temporal,
      // knowledge-update, abstention and assistant. Stated because it is what makes
      // §13.27's dispatch a single-variable one -- MR moves and nothing else can.
      ...(this.#options.relevanceUnits === undefined
        ? {}
        : { relevanceUnits: this.#options.relevanceUnits }),
      // The radius one unit needs, forwarded from here for the same reason and with the same
      // reach: it is read inside the anchor rule and nowhere else, so it is inert on the five
      // routes that reach `buildPrompt` and on the session rules that do not read it.
      ...(this.#options.windowRadius === undefined
        ? {}
        : { windowRadius: this.#options.windowRadius }),
    };
  }
}
