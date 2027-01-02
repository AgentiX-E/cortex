/** cortex-core: value-driven cognitive memory contracts and pure algorithms. */

// interfaces
export type {
  Storage,
  StorageTransaction,
  PutOptions,
  QueryPredicate,
} from './interfaces/storage.js';
export type { VectorIndex, VectorHit, VectorFilter } from './interfaces/vector.js';
export type { LLM, CompleteOptions, CompletionUsage, JsonSchema } from './interfaces/llm.js';
export type { EmbeddingIdentity, EmbeddingModel } from './interfaces/embedding.js';

// domain
export type { MemoryValue, MemoryType } from './domain/memory.js';
export { createMemory } from './domain/memory.js';
export type { Fact } from './domain/fact.js';
export { isFactCurrentAt } from './domain/fact.js';
export { leastRetained } from './domain/retention.js';

// math
export { dot, norm, normalize, cosineSimilarity, l2Distance } from './math/vector.js';
// `#25`. `kahanSum` is the one statistic the product itself computes: `norm` reduces a vector with
// it. Everything else that lived beside it -- `mean`, `variance`, `stddev`, `welchTTest`,
// `studentTCdf`, `logGamma`, `binomialCdf`, `wilsonScoreInterval` and `type ConfidenceInterval` from
// this barrel, plus the file-level `degenerateDfPValue` and `clampAwayFromZero` -- moved to
// `@agentix-e/cortex-eval`, where every consumer already was. They were exported here for as long as
// the barrel was treated as "where arithmetic lives", and the cost was a product surface advertising
// a paired t-test the product never ran.
export { kahanSum } from './math/kahan.js';
export { sinkhorn, squaredEuclideanCostMatrix, type SinkhornResult } from './math/ot.js';
export {
  retrievability,
  review,
  initialFsrsState,
  MIN_STABILITY,
  MAX_REVIEW_BOOST,
  type FsrsState,
  type ReviewOutcome,
} from './math/fsrs.js';

// text: the English analysis shared by the ontology lexical arm and the memory channel's key
export { analyseEnglish, type AnalyzerName } from './text/english.js';
// protocol: isolation contract shared by every storage backend (pure validation + SQL predicate)
export {
  IsolationError,
  assertIsolation,
  assertIsolationFilter,
  buildIsolationWhere,
  rowMatchesIsolation,
  type IsolationContext,
  type IsolationFilter,
} from './protocol/isolation.js';
// text: the tokenizer contract every lexical consumer reads through (legacy Latin + segmented CJK)
export { createTokenizer, type Tokenizer, type TokenizerToken } from './text/tokenizer.js';

// vector
export { BruteForceVectorIndex } from './vector/brute-force.js';
export {
  EmbeddingSpace,
  EmbeddingSpaceError,
  type EmbeddingSpaceOptions,
  type EmbeddingSpaceRefusal,
} from './vector/embedding-space.js';

// cache: a text is embedded once, on both surfaces that can ask
export {
  EmbeddingMemo,
  CachingEmbedding,
  MemoryEmbeddingCacheStore,
  defaultEmbeddingCacheKey,
  type EmbedFn,
  type EmbeddingVector,
  type EmbeddingCacheStats,
  type EmbeddingCacheStore,
  type EmbeddingMemoOptions,
  type CachingEmbeddingOptions,
  type VectorEraser,
} from './cache/embedding-cache.js';

// cache: the digest the default key is built from, exported so a product path that needs SHA-256
// (the corpus snapshot contract) borrows the one checked implementation instead of reimplementing
// one or reaching for the ontology subpath, which tools/ontology-independence.mjs keeps shut.
export { sha256Hex } from './cache/sha256.js';

// cache, durable: the same memo over the `Storage` a deployment already has
export {
  StorageEmbeddingCache,
  DEFAULT_EMBEDDING_CACHE_TABLE,
  type StorageEmbeddingCacheOptions,
  type StorageEmbeddingCacheReport,
} from './cache/storage-embedding-cache.js';

// retrieval
export {
  rerankHits,
  fuseRerank,
  type RerankCandidate,
  type RerankPair,
  type RerankScoreFn,
  type FuseRerankOptions,
} from './retrieval/rerank.js';

// graph
export { MemoryGraph, significanceOf, type MemoryGraphOptions } from './graph/memory-graph.js';

// value
export {
  defaultValueFunction,
  decideWrite,
  decideRetrieval,
  type ValueFunction,
  type WriteDecision,
  type RetrievalDecision,
} from './value/value.js';

// abstention calibration (issue #1, gap 3). The Platt numerics in math/platt.ts
// stay internal to value/calibration.ts; only the host-facing API is public.
export {
  fitAbstentionCalibrator,
  fitAbstentionModel,
  decideRetrievalCalibrated,
  type Calibrator,
  type CalibratedRetrievalDecision,
} from './value/calibration.js';

// strategic forgetting (SF-AMS, arXiv:2607.22562): the provider-agnostic
// arithmetic core that evolves a memory's utility from usage, redundancy and
// entity-consistent structure. Pure functions; every signal is caller-supplied.
export {
  compositeImportance,
  diversityFactor,
  survivalPotential,
  strategicEvict,
  type ImportanceInput,
  type CisOptions,
  type DiversityOptions,
  type SurvivalOptions,
  type EvictionResult,
} from './value/utility-survival.js';

// HORMA evidence-grounded retrieval reward (arXiv:2606.11680): the
// provider-agnostic arithmetic core for scoring a retrieval offline (eq. 7
// Jaccard overlap), select/done stop decisions, and GRPO group-relative
// advantage. Pure functions; the caller supplies normalised evidence units.
export {
  evidenceRetrievalReward,
  marginalRetrievalReward,
  retrievalStopDecision,
  groupRelativeAdvantage,
  type RetrievalReward,
  type StopState,
  type StopPolicy,
  type StopDecision,
} from './retrieval/evidence-reward.js';

// mem0 hybrid retrieval scoring (mem0ai/mem0, utils/scoring.py): the
// provider-agnostic arithmetic core of additive semantic + BM25 + entity fusion
// with a pre-combination semantic threshold gate and top-k ranking. Pure
// functions; every score is caller-supplied, no LLM or clock involved.
export {
  bm25SigmoidParams,
  normalizeBm25,
  scoreAndRank,
  ENTITY_BOOST_WEIGHT,
  type Bm25Params,
  type ScoringCandidate,
  type ScoreDetails,
  type RankedScore,
  type ScoreAndRankOptions,
} from './retrieval/hybrid-scoring.js';

// downstream feedback ingestion (issue #1, gap 1). The append-only event that
// supplies the post-hoc signal gap 2 attributes and gap 3 calibrates against.
export {
  FeedbackLedger,
  feedbackToCalibrationSamples,
  aggregateCredit,
  fitFeedbackCalibrator,
  type FeedbackEvent,
  type FeedbackSignal,
  type AppendOutcome,
  type FeedbackCensus,
} from './feedback/ingest.js';

// verifiable feedback-score provenance (issue #1 gate 3). Classifies a score as
// host-observed only when a labelled verdict diverges from the read-time prior;
// a self-reported source string can no longer authorize the effect experiment.
export { scoreProvenance, type ScoreProvenance } from './feedback/provenance.js';

// host-observed adoption signal (issue #1 gate 3). Deterministic, no-LLM reading
// of how much of the produced answer a single retrieved turn explains; accepts
// only answer/turns so the evaluator's verdict cannot enter the signal.
export {
  adoptionOf,
  type AdoptionInput,
  type Adoption,
  type AdoptionReason,
} from './feedback/adoption.js';

// delayed credit assignment (issue #1, gap 2). Eligibility traces attribute a
// post-hoc verdict from gap 1 back to the memories in the read window, and the
// attributed credit feeds gap 3's calibrator -- closing feedback -> credit ->
// calibration.
export {
  eligibilityTrace,
  feedbackDelta,
  assignCredit,
  applyCredit,
  attributedCalibrationSamples,
  fitAttributedCalibrator,
  type ReadEvent,
  type TraceMode,
  type TraceOptions,
  type Credit,
  type CreditOptions,
  type CreditApplication,
} from './credit/eligibility.js';

// temporal
export { currentFacts, currentValue, findContradictions } from './temporal/bitemporal.js';

// contradiction
export { resolveContradiction, type Resolution } from './contradiction/resolve.js';

// consolidation
export {
  consolidate,
  type ConsolidationStats,
  type AccessRecord,
} from './consolidation/consolidate.js';

// federation: routing across two stores, and the read-side policy over them
export {
  FederatedStorage,
  FederationError,
  scopeOf,
  type MemoryScope,
  type ScopedRow,
} from './federation/federated-storage.js';
export {
  ReadSideAssembler,
  ScopeViolation,
  type AssembleRequest,
  type ReadSideOptions,
  type TaskScope,
} from './federation/read-side.js';

// triage: the deterministic disclosure layer and the write side of the boundary
export {
  RULE_TABLE,
  RuleTableError,
  assertRuleTable,
  classify,
  destinationOf,
  type TriageDecision,
  type TriageRule,
  type TriageScope,
} from './triage/rules.js';
export {
  TriageError,
  TriageWriter,
  type Admission,
  type AdmittedFact,
  type TriageRecord,
  type TriageWriterOptions,
} from './triage/writer.js';
export { RELEASE_TOKEN, type ReleaseRecord } from './triage/release.js';
export {
  ERASURE_REASONS,
  ERASURE_TOKEN,
  erasureSurfaces,
  isErased,
  stringsIn,
  type ErasureReason,
  type ErasureRecord,
  // The contract for a copy of a wording that lives outside the enumerated rows. Exported because the
  // objects that implement it are owned by other packages: `Corpus` here is the transcript surface, and a
  // deployment's own store is a third. A contract no implementer can name is a contract nobody can meet.
  type TextEraser,
} from './triage/erasure.js';
export {
  CardQueue,
  type CardQueueOptions,
  type CardState,
  type KnowledgeCard,
} from './triage/card.js';
export { claimsIn, isClaim, splitSentences } from './triage/claims.js';
export {
  contentGrounded,
  contentGroundedIn,
  distillationOf,
  isVerbatimRun,
  looksTemporal,
  type BorrowedWord,
  type DistillationOf,
  type GroundingInResult,
  type GroundingProblem,
  type GroundingResult,
  type GroundingSource,
} from './triage/grounding.js';
export {
  projectAtoms,
  verbatimShare,
  type Atom,
  type AtomProjection,
  type AtomRefusal,
} from './extraction/atom.js';
export { DEFAULT_MAX_ENTRIES, ExtractionCache, type ExtractionStats } from './extraction/cache.js';
export {
  COVERAGE_TEMPLATE,
  MAX_FACTS,
  MAX_FACT_CHARS,
  PROPOSER_PROMPT_VERSION,
  TRIAGE_TEMPLATE,
  TriageProposer,
  buildProposerPrompt,
  type ProposalFailure,
  type ProposalResult,
  type ProposedFact,
  type ProposedRedaction,
  type RedactionKind,
  type TriageProposal,
  type TriageProposerOptions,
  type WithheldFact,
} from './triage/proposer.js';
export {
  DEFAULT_ECHO_WIDTH,
  EchoCorpus,
  hashWindow,
  rollingHashes,
  type EchoCorpusStats,
} from './triage/echo-corpus.js';
export {
  OutputGuard,
  type FindingKind,
  type OutputFinding,
  type OutputScan,
  type OutputScanRequest,
} from './triage/output-guard.js';

// knowledge: typed facts, licensed edges, and the gates that keep a split faithful
export {
  DERIVED_EDGE_TYPES,
  EDGE_TYPES,
  EXTRACTED_EDGE_TYPES,
  FACT_TYPES,
  MODALITIES,
  POLARITIES,
  RELATION_KINDS,
  isEdgeType,
  isFactType,
  isModality,
  isPolarity,
  licenceClassOf,
  licensedEdgeTypes,
  type EdgeType,
  type FactType,
  type Modality,
  type Polarity,
  type RelationKind,
} from './knowledge/taxonomy.js';
export {
  MARKER_TOKENS,
  NOT_MARKERS,
  isMarkerOf,
  kindsIn,
  relationMarkers,
  type RelationMarker,
} from './knowledge/markers.js';
export {
  checkFact,
  covers,
  envelope,
  locate,
  type FactProblem,
  type KnowledgeFact,
  type KnowledgeFrame,
  type Span,
} from './knowledge/frame.js';
export {
  checkEdge,
  deriveSupersedes,
  edgeHoldsAt,
  edgeId,
  extractedSpan,
  type EdgeOrigin,
  type EdgeProblem,
  type KnowledgeEdge,
} from './knowledge/edge.js';
export {
  buildKnowledgeUnit,
  censusOf,
  type BuildUnitInput,
  type KnowledgeUnit,
  type MarkerPolicy,
  type UnitCensus,
  type UnitProblem,
  type UnitResult,
} from './knowledge/unit.js';

export {
  assumptionOf,
  assumptionPenalty,
  deriveAssumptions,
  describeAssumptions,
  isAnswerable,
  slotKey,
  type Assumption,
  type AssumptionKind,
  type AssumptionOrigin,
  type AssumptionStatus,
  type Penalty,
  type PenaltyOptions,
} from './knowledge/assumption.js';
export {
  describePlan,
  inferTemporality,
  isImmutable,
  isPlan,
  modalityOf,
  planFactor,
  reconcilePlans,
  type Certainty,
  type Futurity,
  type PlanState,
  type PlanTransition,
} from './knowledge/temporality.js';
export {
  reviseLedger,
  type Revision,
  type RevisionOptions,
  type RevisionResult,
  type RevisionVerdict,
} from './knowledge/revision.js';

export {
  assemble,
  effectiveAt,
  type AssembleCensus,
  type AssembleInput,
  type AssemblePolicy,
  type AssembleResult,
  type Exclusion,
  type ExclusionReason,
  type Ranked,
  type RetrievalIntent,
  type ServedFact,
} from './context/assemble.js';

// retrieval: fusion, budget, and the block a reader receives
export {
  DEFAULT_RRF_K,
  fillBudget,
  fuseWithScores,
  reciprocalRankFusion,
  type BudgetFill,
  type RankedItem,
} from './retrieval/fuse.js';
export {
  expandTyped,
  renderBlock,
  renderBlocks,
  tokenEstimate,
  type BlockOptions,
  type ExpansionOptions,
  type Reached,
} from './retrieval/typed.js';

// tooling: the export census that `tools/export-census.mjs` drives through dist
export {
  isSourceFile,
  isTestFile,
  isBarrelFile,
  isCallerOnlyFile,
  packageOf,
  extractExportedSymbols,
  countCallers,
  identifierPattern,
  censusPackage,
  buildCensusReport,
  listOrphans,
  listReferencedLocally,
  listUnreferenced,
  isReferencedLocally,
  bodyEndLine,
  type ExportKind,
  type ExportedSymbol,
  type SymbolCensusEntry,
  type PackageCensus,
  type CensusReport,
} from './export-census.js';

// The memory-system protocol: the contract between a memory system and whatever measures it.
// Lives here rather than in the harness because the shipping class implements it and the product may
// not depend on the instrument that measures it -- see `protocol/memory-system.ts`.
export type { Answer, MemorySystem, SessionAwareMemorySystem } from './protocol/memory-system.js';

// The capability-to-answer-target table, shared by the product adapter and the evaluation harness so the
// load-bearing precedence (`ABS` before `single-session-assistant`, preference last) is written once.
export {
  ANSWER_DISPATCH,
  FLAT_ANSWER_ROUTE,
  answerRouteFor,
  type AnswerDispatchRow,
  type AnswerRoute,
  type AnswerRouteInput,
} from './protocol/capability-route.js';

// Opt-in fixed-slot recurrent archive (RecMem-style compression building block).
// Nothing on the default read path constructs one; see `archive/slots.ts`.
export {
  RecurrentArchive,
  kullbackLeibler,
  softmaxDistribution,
  streamConsistency,
  type RecurrentArchiveOptions,
  type StreamConsistencyOptions,
  type StreamConsistencyReading,
} from './archive/index.js';

// The proactive memory profile: open loops, observations, the spoken ledger and the decision
// cascade. Opt-in; nothing on the default path constructs any of it.
export {
  PROACTIVE_DECISION_SCHEMA,
  PROACTIVE_INTENTION_STATUSES,
  PROACTIVE_OBSERVATION_SCHEMA,
  PROACTIVE_OPEN_LOOP_SCHEMA,
  PROACTIVE_SILENCE_REASONS,
  PROACTIVE_TABLES,
} from './proactive/types.js';
export type {
  OpenLoop,
  ProactiveDecision,
  ProactiveIntentionStatus,
  ProactiveObservation,
  ProactiveSilenceReason,
  ProactiveSwitch,
  ProactiveSwitchInput,
  ProactiveTableName,
  SpokenEntry,
} from './proactive/types.js';
export { normalizeProactiveText, proactiveDigest, textDigest } from './proactive/digest.js';
export {
  LIFECYCLE_EVENTS,
  initialState,
  isTerminal,
  transition,
  transitionOutcome,
} from './proactive/lifecycle.js';
export type {
  LifecycleEvent,
  LifecycleRefusal,
  OpenLoopSeed,
  TransitionOutcome,
} from './proactive/lifecycle.js';
export {
  DEFAULT_OVERLAP_THRESHOLD,
  PROACTIVE_ENV,
  ProactiveConfigError,
  SESSION_ENV,
  proactiveOverlap,
  resolveProactiveSwitch,
  scoreOverlap,
} from './proactive/gate.js';
export { decideProactive } from './proactive/decision.js';
export type { ProactiveDecisionInput } from './proactive/decision.js';

// The session continuity profile: recomputable summaries, scope degradation and skill provenance.
export {
  ENVIRONMENT_KEY_PATTERN,
  SESSION_SCOPES,
  SESSION_SUMMARY_SCHEMA,
  SKILL_PROVENANCE_KINDS,
  SKILL_PROVENANCE_SCHEMA,
  SessionScopeError,
  isEnvironmentKey,
  isSessionScope,
  normalizeSessionId,
} from './session/types.js';
export type {
  SessionScope,
  SessionSummary,
  SessionWindow,
  SkillProvenance,
  SkillProvenanceKind,
} from './session/types.js';
export { DEFAULT_SUMMARY_CHARS, summarizeSession } from './session/session-summary.js';
export type { SummarizeOptions, SummaryTurn } from './session/session-summary.js';
export { scopeDegrade, scopeFilter } from './session/session-scope.js';
export type { ScopeResolution } from './session/session-scope.js';
