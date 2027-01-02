/**
 * cortex-memory: composes `cortex-core`'s value gates into a runnable,
 * conformance-passing `MemorySystem`.
 *
 * The package exists because `decideWrite`, `decideRetrieval`, `consolidate`
 * and `resolveContradiction` had zero production callers — see
 * `docs/AUDIT-CODE-VS-DOCS.md` §6.1. It is the composition layer between the
 * pure algorithms and whatever backs them.
 */

// types
export type {
  GateOptions,
  CortexMemoryOptions,
  ReplyRepair,
  ReviewPass,
  // The filter's effect as a value: the artifact records a census, so the shape has to be nameable at
  // the boundary where the arm serialises it.
  RoleCensus,
  TurnCapRoute,
  // §13.153: the arm constructs both readers from `cortex-eval`'s turn clock and window
  // resolver, and the type has to be nameable at that boundary or the arm would restate it.
  WindowOrdering,
} from './types.js';
// The vocabulary as a value, so a caller can name every route without restating the six names --
// and so `test_ask_table_parity.py` has one product-side list to compare against the arm's copy.
export { TURN_CAP_ROUTES } from './types.js';

// ontology
// The shipped ontology surface. Deliberately not wired into the write path: a caller opts in by
// constructing a gate, and a build that never does behaves exactly as it did before. See
// `ontology.ts` for why the capability lives here rather than behind a store.
//
// Everything a customer needs is re-exported *here*, not only from `./ontology.js`. A re-export
// through an internal path is not a published surface: `@agentix-e/cortex-memory` declares one
// entry in `package.json`, so `import ... from '@agentix-e/cortex-memory/ontology'` fails at
// resolution. `index.test.ts` therefore drives the whole path through this file, which is the only
// import a deployment has.
export {
  EMPTY_LEDGER,
  PROPOSAL_ACTIONS,
  PROPOSAL_STATES,
  TRANSITIONS,
  activate,
  activeDocument,
  admitGuardedQuery,
  admitOperation,
  admitQuery,
  admitRecords,
  applyPatch,
  append,
  assertedView,
  auditLog,
  bindPort,
  checkAction,
  chooseTier,
  compileMetric,
  compileModel,
  createCompilationGate,
  createOntologyGate,
  createProposal,
  createShapesGate,
  decide,
  declareCatalog,
  diffDocuments,
  draftState,
  emitArtefact,
  enumerateBridges,
  governedRead,
  mergeDraft,
  normaliseLoose,
  CANDIDATE_REFUSAL_MEANING,
  HELD_EDGE_MEANING,
  HELD_EDGE_REASONS,
  LEARN_REASON_MEANING,
  LEARN_REASONS,
  MAX_CANDIDATE_WORDS,
  TYPE_REFUSAL_MEANING,
  TYPE_REFUSALS,
  createLearningGate,
  createToolSurface,
  ONTOLOGY_MEANINGS,
  alignmentAxioms,
  proposeAlignment,
  projectFactGraph,
  reviewAlignment,
  traceTypedHops,
  attributeTurnFailures,
  openPublication,
  decidePublication,
  checkPublicationLog,
  ontologySupport,
  openZone,
  planAnswer,
  propose,
  recordAttempt,
  signEvidence,
  touchBlocks,
  validateContracts,
  validateRecords,
  validateSchema,
  verifyEvidence,
  verifyLedger,
  type Actor,
  type AlignmentReading,
  type AlignmentZone,
  type OntologyDocument,
  type FactGraphReading,
  type GraphOp,
  type TraversalReading,
  type Activation,
  type ActivationRefusal,
  type AnswerPlan,
  type Artefact,
  type ApplyOptions,
  type ApprovalPolicy,
  type AuditLedger,
  type BridgeEnumeration,
  type CandidateZone,
  type CatalogSnapshot,
  type CompiledModel,
  type CompilationGate,
  type CompilationGateReading,
  type ContractVerdict,
  type Decision,
  type DraftState,
  type GovernedRead,
  type Grant,
  type HeldRecord,
  type LooseReading,
  type MergeResult,
  type MetricDefinition,
  type OntologyGate,
  type OntologySupport,
  type PatchResult,
  type Proposal,
  type ProposalAction,
  type ProposalDecision,
  type ProposalEvent,
  type ProposalState,
  type Provenance,
  type PublishedArtefact,
  type Question,
  type ReadCensus,
  type RefusalReason,
  type Repair,
  type Schema,
  type SchemaReading,
  type ShapesGate,
  type UnreadFamily,
} from './ontology.js';

// disclosure
// The composition root of the boundary: write side, card queue, proposal layer and read side, in the
// one order that makes "they said it" become "a colleague can read it".
export {
  DisclosureSession,
  type DisclosureSessionOptions,
  type SayResult,
} from './disclosure/session.js';
// Governance over the stored facts: who owns a record, which version it is, and who may read it --
// derived from the owner and version the write path stamps and the boundary the row already declares.
export {
  governanceOf,
  mayRead,
  type GovernanceReader,
  type RecordGovernance,
} from './disclosure/governance.js';
// Verifiable erasure closure: the receipt asked, then the stores and erasers asked again -- whether an
// erasure actually held, independently of the counts recorded while it ran.
export {
  erasureVerificationOf,
  residueOf,
  type ErasureVerification,
} from './disclosure/erasure-verification.js';
// The knowledge graph channel: the typed facts and licensed links one stored sentence reads as, built
// with zero model calls -- the producer half of a graph channel, measured by nothing yet.
export { knowledgeGraphOf, type KnowledgeGraph } from './knowledge-graph.js';

// retrieval
// The product's own index: postings over `contentTerms`, an optional vector channel through an injected
// batch embedder, rank fusion, and an optional cross-encoder pass. Exported because a caller with a stable
// corpus can build one itself and pass `relevanceFor` -- the per-question build `answerSessions` performs is
// a consequence of the protocol, not of the design.
//
// `IndexCost` is the shape `CortexMemory.indexCost()` returns, so it is on this barrel for the reason
// `SearchCensus` is: a caller reading the cost of a run should not have to import a module path to name it.
export {
  SearchIndex,
  type IndexCost,
  type QueryPlan,
  type SearchCensus,
  type SearchChannel,
  type SearchIndexOptions,
} from './retrieval/search-index.js';

// admission
export {
  admitTurns,
  clockAwareValueFunction,
  admissionOptionsFrom,
  AdmissionCensusBuilder,
  type AdmissionCensus,
  type AdmittedTurn,
  type AdmissionOptions,
} from './admission.js';

// confidence
// `confidenceFromLength` is the signal the arm supplies; the saturation constant
// beside it is asserted by `__tests__` and deliberately not re-exported, since a
// barrel entry with no consumer is an orphan the census gate reports.
export { confidenceFromLength } from './confidence.js';

// relevance
// The signal session selection ranks by. Exported because `CortexSessionProvider`
// below and the measurement arm both supply it; `confidence.ts` records why the
// alternative -- widening `confidenceFor` -- was refused.
// `TermWeight` is on the barrel because `lexicalRelevance`'s third parameter is one: a caller that injects a
// weighting must be able to name its type without importing a module path.
export { lexicalRelevance, type TermWeight } from './relevance.js';

// width
// §14.126's per-question evidence budget, exported as a value and a type for the reason `relevance`
// above is: the measurement arm is a caller outside this package and supplies the three numbers.
// `planEvidenceRoom` is here as well as `CortexMemoryOptions.widthPlan` because the arm's own tests
// assert the cut against the question rather than against an assembled prompt.
export { planEvidenceRoom } from './width.js';
export type { WidthDecision, WidthPlan, WidthPlanOptions } from './width.js';

// sessionize
export {
  admitSessions,
  selectSessionBudget,
  selectTurnsWithinBudget,
  type AdmittedSession,
  type SessionRelevance,
  type TurnBudgetOptions,
  type TurnBudgetPlan,
  type TurnCost,
  type TurnRelevance,
} from './sessionize.js';

// prompt
export {
  buildCommitPrompt,
  buildEchoPrompt,
  buildPrompt,
  routeInstructions,
  buildShapePrompt,
  buildSessionPrompt,
  formatEvidence,
  truncateCodePointSafe,
  DEFAULT_MAX_PROMPT_CHARS,
  // `PROMPT_CONTRACTS` and `DEFAULT_PROMPT_CONTRACT` are exported so the measurement arm
  // can validate a dispatch-supplied name against the same list the product layer
  // implements. A second copy in `cortex-eval` is the drift the arm's own comment on
  // `DEFAULT_SOURCE_TRUST` warns about, inverted: there the risk was a default moving with
  // the product and breaking historical comparability, here it is a list that accepts a
  // name `buildPrompt` does not implement, which would publish config for a run that used
  // a different prompt.
  PROMPT_CONTRACTS,
  DEFAULT_PROMPT_CONTRACT,
  // `ASK_ROUTES` exists for the same reason as the list above and is exported for the
  // same consumer: the arm reports which routes an ask actually reached, and it cannot
  // read that from the product without this. §13's headline prediction is about MR,
  // which the extractive ask does NOT change, so the reach is the difference between a
  // readable result and a misleading one.
  ASK_ROUTES,
  type AssembledPrompt,
  type EvidenceAsk,
  type EvidenceOrdering,
  type PromptContract,
  type PromptOptions,
  // The marker's two names, exported for the reason `ASK_ROUTES` is: the arm carries the value as
  // a `string` (the dependency runs the other way), validates it against its own list at parse
  // time, and casts at the boundary -- so the union has to be nameable from outside for that cast
  // to be a statement about a real type rather than about `string`.
  type TurnCutMarker,
  // §14.143's window, exported for the marker's reason exactly: `run-ablation.ts` forwards it at one
  // boundary where `cortex-eval` carries a `string`, so the union has to be nameable from outside for that
  // cast to be a statement about a real type. A window added to the union is then a compile error in the
  // forwarding table rather than a value that reaches a prompt as a `string` nobody branched on.
  type TurnWindow,
  // Named for the same reason: `run-ablation.ts` forwards this value at one boundary and the
  // forwarding table is keyed by this union, so a unit added here has to be a compile error there
  // rather than a silently-omitted forward. See `RELEVANCE_UNIT_FORWARDING`.
  type RelevanceUnits,
} from './prompt.js';
// The resolution has the same requirement and one more: it is the first option whose *values* are a closed
// list the arm has to validate against its own copy, and the forwarding table in `run-ablation.ts` is keyed
// by this union, so a form added here is a compile error there rather than a value that reaches a prompt as
// a `string` no renderer branched on.
// Only the union is exported. `ResolutionPlan` and `EvidenceForm` are named by no caller outside this
// package, and `tools/export-census.mjs` counts an export with no production caller as an orphan -- so
// publishing them would be a wider surface with the same number of users, which is the shape the census
// exists to refuse.
export type { ResolutionMode } from './resolution.js';

// render in order
/**
 * Print a caller's chosen turns in the caller's order, through the shipped renderer.
 *
 * Exported because `@agentix-e/cortex-ai/agent` selects turns and must not import a renderer: the
 * loop takes a `Renderer` seam, and this is the implementation an arm passes to it. Two things
 * follow from putting it here rather than there -- the loop's package depends only on `core`, and
 * "the multi-step arm prints through the registered renderer" becomes a claim about the *instance*
 * a caller passes rather than about a package name.
 *
 * The caller that keeps this symbol from being an orphan before the evaluation arm is wired is
 * `cortex-eval/bench/probe-multi-step.ts`, which is scanned by the export census for exactly this
 * reason.
 */
export { renderInOrder, type RenderInOrderOptions } from './render-in-order.js';

// parse
export { parseAnswer, isAbstention, ABSTAIN_TOKEN } from './parse.js';
// The four the arm calls: the gate, the two halves of the arithmetic, and the renderer. The types and
// `classifyAnswerRequest` stay module-level because nothing outside reaches them -- the export census
// rejected exactly that shape, and a barrel entry nothing calls is public surface with no consumer.
export { isTallyQuestion, parseTallyLedger, renderTally, tallyTotal } from './tally.js';
/**
 * The specification layer: a ledger compiled before the question, a typed plan, and an executor.
 *
 * Five names, and each has a consumer outside the package. `buildLedger` and `buildSpecPrompt` are what
 * the offline ceiling harness in `bench/measure-spec-ceiling.ts` calls, and that harness is the reason
 * this pass could be priced before it was dispatched. `parseEventSpec`, `executeSpec` and
 * `renderAggregate` are the three halves of the mechanism a reader needs to re-run a plan by hand from
 * an artifact's own fields.
 *
 * `questionKeywords`, `buildPlanTable` and `ledgerVocabulary` stay module-level: the prompt uses them,
 * nothing outside the package does, and a barrel entry nothing calls is public surface with no consumer
 * -- the shape the export census rejected for the tally pass.
 */
export { buildLedger } from './aggregation/ledger.js';
export { parseEventSpec } from './aggregation/spec.js';
export { executeSpec } from './aggregation/execute.js';
export { renderAggregate } from './aggregation/render.js';
export { buildSpecPrompt } from './aggregation/plan-prompt.js';
/**
 * The two readings a question can call for, and the test that decides between them.
 *
 * Exported because the reach of an ask is a property of the **dataset**, not only of the dispatcher:
 * `ask: 'operands'` changes the block on derivation-shaped questions, so a run that cannot count its
 * own population cannot state what it treated. `tools/mr-failure-census.mjs` reads this function to
 * print that population rather than re-deriving it, which is the rule §13.141.6 states for every
 * treatment from here.
 */
export { classifyQuestionShape, type QuestionShape } from './question-shape.js';

// candidate values
/**
 * The identity rule for a candidate value and the value-preserving dedupe built on it.
 *
 * Exported because the offline coverage instrument (`tools/candidate-coverage.mjs`) has to measure
 * against the same key the grouping uses: a second normalisation in the instrument would make its
 * reading describe a different dedupe than the one the product would apply.
 */
export { candidateValueKey, groupCandidateValues } from './candidate-values.js';

// turn clock
/**
 * Writes each session boundary's own date into an already-assembled prompt.
 *
 * Exported because a caller that renders its own prompt needs the same labelling the shipped renderer
 * applies: two implementations of "which date is this block's" would disagree on exactly the blocks that
 * matter, and the disagreement would be invisible in both.
 */
export { annotateSessionBoundaries } from './turn-clock.js';

// layers
/**
 * The L2 record contract and the zero-cost producer that fills it.
 *
 * Exported because an arm that builds a paired reading needs to construct both sides of it: the
 * extractive baseline has to be the same function in the artifact and in the comparison, and the
 * failure kinds have to be nameable at the boundary where a caller decides whether to retry.
 */
export {
  createLazySessionSummaries,
  EXTRACTIVE_PROMPT_VERSION,
  extractiveProfiles,
  extractiveSessionSummary,
  LayerFailure,
  type DerivedLayer,
  type DerivedRecord,
  type ExtractiveSummaryInput,
  type LayerError,
  type LayerErrorKind,
  type LazySessionSummaries,
  type LazySummaryOptions,
  type MemoryLayer,
  type Profile,
  type ProfileAtom,
  type ExtractiveProfilesInput,
  type SessionSummary,
  type SessionTurn,
} from './layers.js';
export {
  PARTITION_SEPARATOR,
  partitionPrompt,
  partitionedBuildPrompt,
  type PartitionedAssembledPrompt,
  type PromptPartition,
} from './layer-prompt.js';
export {
  createLayeredProfileStore,
  createLayeredSummaryStore,
  type LayeredProfileStore,
  type LayeredSummaryStore,
} from './layer-store.js';
export {
  createLayerTrace,
  type LayerAdmission,
  type LayerCompletion,
  type LayerQuotaLimits,
  type LayerTrace,
  type LayerTraceEvent,
  type LayerTraceOptions,
  type LayerUsage,
} from './layer-trace.js';
/**
 * The L2 model producer.
 *
 * Exported for the same reason the extractive producer is: a deployment injects its own `LLM` and
 * names the model, so the composition of the producer with the lazy memo, the deadline and the trace
 * is the host's to write. It is opt-in -- the extractive producer remains the only one any product
 * path calls by default.
 */
export {
  createModelSessionSummarizer,
  type ModelSessionSummarizer,
  type ModelSummaryOptions,
  type ModelSummaryRequest,
} from './layer-model.js';
/**
 * L2 scene navigation: the block of one line per delivered session, and the census of what it cost.
 *
 * The object is built once per run and handed to every `CortexMemory` instance, for the same reason
 * the extraction pipeline is: its memo is the lazy saving across questions, and its census must have
 * one writer rather than one per worker.
 */
export {
  createL2SceneNavigation,
  createSceneNavigation,
  L2_SUMMARY_GUARD_CNY,
  SCENE_NAVIGATION_HEADER,
  sessionKeyOf,
  type L2SceneOptions,
  type SceneNavigation,
  type SceneNavigationCensus,
  type SceneNavigationOptions,
} from './layer-navigation.js';

// timeline
/**
 * The interval an authorised value held, and the lines a prompt may carry for it.
 *
 * Exported for the reason `annotateSessionBoundaries` is: a caller that renders its own prompt and holds the
 * store's updates should get the same lines the shipped renderer produces, because two implementations of
 * "when did this value stop being current" would disagree on exactly the units where the ledger withheld one
 * end — and the disagreement would be invisible in both.
 */
export { renderTimeline, timelineOf } from './timeline.js';
/**
 * The interval a knowledge edge held on both axes, and the lines a prompt may carry for it.
 *
 * Exported for the reason the timeline pair is: a caller that renders its own prompt should print the same
 * edge lines the shipped renderer does, and two implementations of "when did this relation hold" would
 * disagree on exactly the edges whose interval closes at a later fact.
 */
export { edgeValidityOf, renderEdgeValidity } from './edge-validity.js';
export {
  asksForCount,
  buildRecoveryPrompt,
  DECLINE_TOKEN,
  declinedItems,
  planAbstentionRecovery,
  type RecoveryPlan,
} from './abstention-recovery.js';
export { classifyReply, planReplyRepair } from './reply-repair.js';

// The second look: the digest, the decision prompt and the parser are pure functions, and a caller that
// wants to price the stage offline -- or that has its own reader -- needs them without an instance.
export {
  DEFAULT_READER_SEARCH,
  buildSecondLookPrompt,
  digestOf,
  parseSecondLookQuery,
  readerSearchOptions,
  type DigestRow,
  type ReaderSearchOptions,
  type SecondLookVerdict,
} from './reader-search.js';

// The extraction path: the caller `buildProposerPrompt` did not have. Exported because an arm has to build it
// from a proposer and hand it to `CortexMemory`, which is the only seam it has had since
// `PREREGISTRATION-EXTRACTION.md` §4 withdrew the composition root's option -- the registration read the path at
// 80.00% against a 95.00% control on `IE`. What remains exported is the mechanism and its census, so a dispatch
// can measure it and so a deployment that builds its own boundary can ask it how many derived atoms it holds.
export {
  ExtractionPipeline,
  prepareExtraction,
  type ExtractionCensus,
  type ExtractionOptions,
} from './extraction.js';

// composition
export { CortexMemory } from './memory.js';
export { consolidateMemoryStore, type MemoryConsolidationOptions } from './consolidation.js';

/**
 * The transcript the product holds, and the two arguments it becomes.
 *
 * `Corpus` is on the barrel because a caller with an existing transcript should be able to build the object
 * the memory takes, rather than being handed one through `assembleMemory` or nothing. `turnId` is here for the
 * same reason `defaultEmbeddingCacheKey` is on `cortex-core`'s: the identity of a row is the one thing a
 * caller and the store have to agree on, and restating `${session}/${pad(ordinal)}` at a call site is how the
 * two come to disagree.
 */
export {
  CORPUS_SCHEMA,
  CORPUS_SNAPSHOT_SCHEMA,
  Corpus,
  CorpusError,
  assertCorpusSnapshot,
  restoreCorpusSnapshot,
  snapshotBodyJson,
  snapshotCorpus,
  snapshotDigest,
  turnId,
  verifyCorpusSnapshot,
  type AppendReport,
  type CorpusErrorCode,
  type CorpusOptions,
  type CorpusSnapshot,
  type CorpusSnapshotBody,
  type CorpusTurn,
  type SnapshotCheck,
  type SnapshotSession,
  type SnapshotTurn,
  type StoredTurn,
} from './corpus.js';

/**
 * The inline superseded mark: what the reader sees where the replaced statement is.
 *
 * The marker and the sentence are exported together because the acceptance clause is arithmetic on the
 * first and a reach assertion on the second, and a test that had to restate either string would be
 * asserting a copy rather than the product's decision.
 */
export {
  SUPERSEDED_COLLAPSED,
  SUPERSEDED_MARKER,
  renderSupersededInline,
  supersededTurns,
  type SupersededMarks,
  type SupersededRendering,
  type SupersededTurn,
} from './superseded.js';

/**
 * The known-good assembly: the one function an integrator calls.
 *
 * Exported by name rather than as a namespace because the profiles are the product decision this package
 * could not previously state — `minimal` / `reader` / `full`, each driven end to end by
 * `assemble.test.ts` from `remember` to `askStored`.
 */
export {
  assembleMemory,
  type AssembleOptions,
  type AssemblyProfile,
  type Installation,
} from './assemble.js';
// The room table the composition root defaults to. Exported so a deployment can read the budget it is
// spending and state it explicitly where a config file wants a number rather than a default. One constant,
// pinned to `tools/arm-config-baseline.json` by `assemble-rooms.test.ts`; the export exists for legibility,
// not so a caller can assemble a second table.
export { REGISTERED_ROOMS } from './rooms.js';

export {
  CortexSessionProvider,
  type CortexSessionProviderOptions,
  type ProviderHit,
  type ProviderIngestReport,
  type ProviderSearchOptions,
  type ProviderSession,
  type ProviderTurn,
} from './provider.js';
// The second adapter: the assembled product, so a competitor table can carry the row this repository
// actually ships. Kept beside `CortexSessionProvider` because the difference between the two is the whole
// point — one is a bare route, the other is `assembleMemory` with every registered default.
export { CortexProductProvider, type CortexProductProviderOptions } from './product-provider.js';

// product-side learning loop (issue #1's feedback -> credit -> calibration chain).
// Injected through CortexMemoryOptions.learning and reachable via CortexMemory.learning();
// exported so a host can construct one with its own lambda/gamma/clamp before injecting.
export {
  MemoryLearningLoop,
  type LearningOptions,
  type ReadWindow,
  type SettlementReport,
  type LearningCensus,
} from './learning-loop.js';

/**
 * The extraction surface: what a mention grounds to, what a citation proves, and who may close the work.
 *
 * A capability that only exists inside `cortex-core` is a capability a deployment cannot use, and this
 * package publishes exactly one entry point -- so the six extraction functions and their five closed
 * enums are on it, and `createExtractionGate` is here to hold a vocabulary, a corpus and a journal in
 * one object rather than leaving a caller to wire three mutating calls in the right order.
 *
 * The ontology layer's `Corpus` type is deliberately not on this barrel: memory already publishes a
 * `Corpus` class for the turn store, and a second `Corpus` that means "the spans a citation resolves
 * against" would be one word with two meanings at one import. It is reachable as `ExtractionGate['corpus']`,
 * which is the only way a caller meets it.
 *
 * `Fact` is on it, and it is the extracted statement -- subject, predicate, object -- not the stored
 * record `@agentix-e/cortex-core` exports from `domain/fact.ts`. The two are told apart by the entry
 * they come from rather than by name, which is the same rule the rest of this barrel follows: one
 * meaning per import, and a caller who has both in hand wrote the import on purpose.
 */
export {
  CITE_MEANING,
  CITE_REFUSALS,
  EMPTY_JOURNAL,
  GROUND_MEANING,
  GROUND_REASONS,
  HELD_REASON_MEANING,
  HELD_REASONS,
  TOOL_REFUSAL_MEANING,
  admitTool,
  canClose,
  createExtractionGate,
  declareCorpus,
  declareIds,
  factKey,
  groundMentions,
  recordFact,
  stateOf,
  verifyCitation,
  verifyCitations,
  verifyJournal,
  type AdmittedFactState,
  type Citation,
  type CitationCensus,
  type CiteReading,
  type CiteRefusal,
  type CloseDecision,
  type CloseRefusal,
  type ClosedId,
  type CorpusProblem,
  type CorpusProblemKind,
  type CorpusReading,
  type DocumentProblem,
  type DocumentSet,
  type EdgeProblem,
  type EdgeRule,
  type ExtractionGate,
  type ExtractionGateReading,
  type Fact,
  type Learning,
  type LearningGate,
  type LearningGateOptions,
  type LearningGateReading,
  type TermCandidate,
  type ToolSurface,
  type ToolSurfaceReading,
  type TurnFailureReport,
  type PublicationRecord,
  type TermGraph,
  type TypeProblem,
  type TypeSpace,
  type TypingReport,
  type Grounded,
  type GroundReason,
  type GroundVia,
  type Grounding,
  type GroundingReport,
  type GroundingSet,
  type HeldFactState,
  type HeldMention,
  type HeldReason,
  type Hit,
  type IdProblem,
  type IdProblemKind,
  type IdSetReading,
  type Journal,
  type JournalEntry,
  type JournalRefusal,
  type JournalState,
  type Mention,
  type RecordOutcome,
  type Span,
  type StateReading,
  type ToolAdmission,
  type ToolParameter,
  type ToolRefusal,
  type ToolSchema,
} from './ontology.js';

/**
 * The capability-to-answer-target table, re-exported from `cortex-core` so a consumer reads it from the
 * product package while the evaluation harness consumes the same definition without a cycle.
 */
export {
  ANSWER_DISPATCH,
  FLAT_ANSWER_ROUTE,
  answerRouteFor,
  type AnswerDispatchRow,
  type AnswerRoute,
  type AnswerRouteInput,
} from '@agentix-e/cortex-core';

/**
 * The evidence-bound question-answering surface: scope and policy inputs, the read-only retrieval
 * contract, the answer envelope, and citation verification over the declared evidence corpus.
 *
 * `ERASURE_TOKEN` is re-exported here because the documented `full` profile's `forget()` requires the
 * acknowledgement literal, and a consumer that imported the profile from this package should not have to
 * hardcode a string or reach into an internal subpath for it.
 */
export { ERASURE_TOKEN } from '@agentix-e/cortex-core';
export {
  applyScope,
  validScope,
  ScopeError,
  type PolicyPort,
  type QaScope,
  type RowVisibility,
  type ScopeCandidate,
  type ScopeDecision,
  type ScopeRefusal,
  type ScopeResult,
  type ScopeRow,
  type VisibilityOf,
} from './scope.js';
export {
  ANSWER_REFUSAL_MEANING,
  ANSWER_REFUSAL_REASONS,
  CITATION_INSTRUCTION,
  digestOfText,
  emptyCitationVerification,
  envelopeRoute,
  extractInlineCitations,
  promptDigestOf,
  verifyAnswerCitations,
  type AnswerEnvelope,
  type AnswerEnvelopeOptions,
  type AnswerRefusalReason,
  type AnswerStatus,
  type CitationVerification,
  type CitationVerdict,
  type EnvelopeCitationCensus,
  type EnvelopeCitationRefusal,
  type EnvelopeEvidence,
  type EnvelopeUsage,
  type ExtractedAnswer,
  type InlineCitation,
  type RetrievalCensus,
  type RetrievalOptions,
  type RetrievalReading,
} from './envelope.js';

// Opt-in co-evolution loop (CoEvo-Mem-style alternating router/memory updates).
// Absent from every default path; host constructs and injects it via
// `CortexMemoryOptions.coevolution` and reads `CortexMemory.coevolution()`.
export {
  AlternatingSchedule,
  CoEvoLoop,
  GatedResidualRouter,
  propagateRelationCredit,
  type AlternatingScheduleCensus,
  type AlternatingScheduleOptions,
  type CoEvoCensus,
  type CoEvoLoopOptions,
  type CoevolutionPhase,
  type CreditGraphEdge,
  type GatedResidualRouterOptions,
  type ObserveQueryInput,
  type QueryReceipt,
  type RelationCreditOptions,
  type RelationKind,
  type RouterCensus,
  type RouterUpdate,
  type SettleInput,
  type SettlementReadout,
} from './coevolution/index.js';

// Opt-in nightly induction (DCPM System 2 schema/intention/core-schema engine).
export {
  InductionGraph,
  NightlyInduction,
  clusterPoints,
  clusterTwoStage,
  dualSpaceCollisions,
  type ClusterOptions,
  type ClusterResult,
  type CollisionCandidate,
  type CollisionCluster,
  type CollisionOptions,
  type CollisionResult,
  type InductionCensus,
  type InductionEdge,
  type InductionFact,
  type InductionNode,
  type InductionNodeKind,
  type InductionRunInput,
  type NightlyInductionOptions,
  type PointCluster,
  type VectorPoint,
} from './induction/index.js';

// Structured observation and the generic context-augmenter port.
export {
  createMemoryObserver,
  MEMORY_SIGNALS,
  type MemoryObserver,
  type MemoryValidationSurface,
} from './observe.js';
export {
  augmentContext,
  type Augmentation,
  type AugmentationReading,
  type AugmentAttempt,
  type AugmentContextOptions,
  type AugmentContextResult,
  type AugmentOutcome,
  type AugmentRequest,
  type ContextAugmenter,
} from './augment.js';

// The proactive memory profile: open-loop, observation and spoken-ledger stores, the consult entry
// and the session-shaped provider. Opt-in; a profile that is not constructed creates no table.
export { ProactiveStoreError } from './proactive/errors.js';
export {
  PROACTIVE_STORE_SCHEMA,
  SCHEMA_MARKER_KEY,
  SCHEMA_MARKER_KIND,
  SESSION_STORE_SCHEMA,
  compareText,
  ensureTable,
  isSchemaMarker,
  readRows,
  requireTable,
} from './proactive/table.js';
export type { SchemaMarker } from './proactive/table.js';
export { createOpenLoopStore } from './proactive/open-loop-store.js';
export type { OpenLoopListInput, OpenLoopStore } from './proactive/open-loop-store.js';
export { createObservationLog } from './proactive/observation-log.js';
export type { ObservationLog } from './proactive/observation-log.js';
export { spokenKey, createSpokenLedger } from './proactive/spoken-ledger.js';
export type { SpokenLedger } from './proactive/spoken-ledger.js';
export { createProactiveStore } from './proactive/proactive-store.js';
export type { ProactiveStore } from './proactive/proactive-store.js';
export {
  PROACTIVE_DEFAULT_OVERLAP_THRESHOLD,
  PROACTIVE_DEFAULT_THRESHOLD,
  PROACTIVE_PROMOTION_THRESHOLD,
  createProactiveMemory,
} from './proactive/proactive-memory.js';
export type {
  ProactiveMemory,
  ProactiveMemoryCensus,
  ProactiveObservationInput,
} from './proactive/proactive-memory.js';
export { createProactiveSessionProvider } from './proactive/session-provider.js';
export type { ProactiveSessionProvider } from './proactive/session-provider.js';

// The session continuity profile: registry, window, cross-session view, skill provenance.
export { SessionStoreError } from './session/errors.js';
export { createSessionRegistry } from './session/session-registry.js';
export type {
  SessionRegistry,
  SessionRow,
  SessionStore,
  SessionTurnRow,
} from './session/session-registry.js';
export { admittedTurnsOf } from './session/turns.js';
export { createSessionWindow } from './session/session-window.js';
export type {
  SessionSearchPort,
  SessionWindow,
  SessionWindowMemory,
  SessionWindowRole,
} from './session/session-window.js';
export { createCrossSessionView } from './session/cross-session.js';
export type {
  CrossSessionMemory,
  CrossSessionView,
  RecallInput,
  RecallResult,
  SessionEvidence,
} from './session/cross-session.js';
export { SKILL_OUTCOMES, createSkillProvenanceStore } from './session/skill-provenance.js';
export type {
  SkillArtifactInput,
  SkillArtifactRecord,
  SkillOutcome,
  SkillOutcomeRecord,
  SkillProvenanceStore,
  SkillTrace,
} from './session/skill-provenance.js';
