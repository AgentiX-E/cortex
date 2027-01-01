/**
 * `@agentix-e/cortex-core/ontology` — the ontology layer's public surface.
 *
 * A subpath rather than a root export, for the reason `entry-guard` exists: a consumer that never
 * touches an ontology should not pay for the quad model in its bundle. The root barrel stays as it
 * was, and nothing here reaches storage, a network, a clock or a model.
 *
 * What a consumer gets, in the order they need it:
 *
 * 1. `OntologyDocument` and `compileOntology` — declare a model, get shapes and a fingerprint.
 * 2. `validateShapes` / `compareReports` — check instances against those shapes, and score the
 *    check the way the W3C suite scores it.
 * 3. `exportOWL` / `exportSHACL` / `toJSONLD` — hand the model to another tool.
 * 4. `materializeRl` — derive what follows, with the coverage arithmetic stated.
 * 5. `decide` / `createProposal` — the review a change goes through, and the log it leaves.
 * 6. `openZone` / `propose` / `activate` — where a proposed change waits, and the proposal that
 *    releases it into the asserted model.
 * 7. `applyPatch` / `mergeDraft` — what an edit is held to: the base it was written against, the
 *    blocks it may touch, and the entities a merge may not move.
 * 8. `governedRead` / `signEvidence` — the read that refuses rather than probing, and the signature
 *    that makes its evidence checkable.
 * 9. `checkAction` / `recordAttempt` — what the kernel's five actions must carry before they may
 *    happen, and the append-only log of every attempt, including the refused ones.
 * 10. `validateRecords` / `admitRecords` / `normaliseLoose` — reading a model's proposal against a
 *    schema, holding what does not stand, and recording every liberty the reading took.
 * 11. `declareIds` / `groundMentions` — a mention resolved to an identifier the caller declared, or
 *    held with the reason it is not one; the fabricated count is `0` by type.
 * 12. `declareCorpus` / `recordFact` / `stateOf` / `canClose` / `admitTool` — an extraction session:
 *    what a citation proves, the state a log folds into, whether the work may be closed, and the tool
 *    schema that may not carry a completion claim.
 * 13. `declareCatalog` / `compileModel` / `enumerateBridges` — the ontology compiled onto a frozen
 *    catalogue: which table answers a term, which table is a relation between two, and the snapshot
 *    every artefact can name.
 * 14. `admitOperation` / `admitQuery` / `chooseTier` / `compileMetric` / `emitArtefact` — what may run,
 *    who may run it, which tier answers a question, and the gate every compiled artefact leaves through.
 * 15. `ONTOLOGY_CAPABILITIES` — what this build claims, and how each claim is measured.
 * 16. `foldNamedGraphs` / `partitionByPredicate` / `materializeRlGuarded` — folding named graphs
 *     with provenance, splitting a quad set by predicate with its census, and refusing a truncated
 *     RL closure by name.
 * 17. `shapesCacheKey` / `readShapesGraphCached` / `projectReport` / `liftReport` — a
 *     content-addressed shapes cache key with the caller holding the map, and the two directions of
 *     the validation-report port whose two accounts are stated rather than equated.
 * 18. `declareBenchmarkDomain` — a host's benchmark sidecar, registered without touching the
 *     kernel's 19-benchmark inventory or its 101-row capability ledger.
 * 19. `reportQuads` — a validation report written back as the SHACL report graph (the other
 *     direction of `validateShapes`), deterministic and readable by `readPath` again.
 * 20. `readNodeExpression` / `evaluateNodeExpression` / `evaluateStandaloneNodeExpression` —
 *     SHACL 1.2 node expressions (the `shnex:` library, the `sparql:` function library of §5 and
 *     custom named/list parameter functions of §6), the `sh:expression` and `sh:nodeByExpression`
 *     components, and the failure that is a value beside an empty list.
 */

export {
  RDF,
  RDFS,
  OWL,
  SH,
  XSD,
  blankFrom,
  canonicalQuads,
  codePointCompare,
  fingerprintQuads,
  iri,
  literal,
  quadKey,
  tripleTerm,
  termKey,
  type BlankNode,
  type Iri,
  type Literal,
  type Quad,
  type Term,
} from './terms.js';

export { indexQuads, type QuadIndex } from './quad-index.js';

export {
  SHNEX,
  compareNodeValues,
  evaluateNodeExpression,
  readNodeExprFunctions,
  readNodeExpression,
  type NodeExpr,
  type NodeExprFunctions,
  type NodeExprHost,
  type NodeExprOutcome,
} from './node-expr.js';

export {
  IMPLEMENTED_COMPONENTS,
  UNREAD_FAMILIES,
  DATATYPE_LEXICAL_DECLINED,
  WELL_KNOWN_SEVERITIES,
  callJsFunction,
  callSparqlFunction,
  compareReports,
  evaluateStandaloneNodeExpression,
  executeRules,
  normalizeReportForFullCompliance,
  readComponent,
  readSeverity,
  readShapesGraph,
  shapeKeyForRow,
  validateShapes,
  type ComplianceVerdict,
  type Constraint,
  type ConstraintComponent,
  type JsFunction,
  type JsFunctionCallOptions,
  type JsFunctionOutcome,
  type JsFunctionParameter,
  type SparqlFunction,
  type SparqlFunctionCallOptions,
  type SparqlFunctionOutcome,
  type NodeExpressionRequest,
  type NodeKind,
  type NormalizedReport,
  type RuleExecution,
  type RuleExecutionOptions,
  type RuleSet,
  type RuleTrace,
  type RuleTraceEntry,
  type Shape,
  type ShapeSeverity,
  type ShapeTarget,
  type ShaclRule,
  type ShapesGraph,
  type SparqlConstraint,
  type ValidationReport,
  type ValidationResult,
} from './shapes.js';

export { RDFS_ENTAILMENT, materializeRdfs, type RdfsClosure, type RdfsOptions } from './rdfs.js';

export {
  evaluatePath,
  predicatePath,
  readList,
  readPath,
  renderPath,
  renderSparqlPath,
  type PathIssue,
  type PathRead,
  type PropertyPath,
} from './paths.js';

export { parseNTriples, serializeNTriples, type NTriplesOptions } from './ntriples.js';

export {
  readConformanceSuite,
  runConformanceSuite,
  type ConformanceCase,
  type ConformanceFile,
  type ConformanceOptions,
  type ConformanceOutcome,
  type ConformanceReading,
  type ConformanceSuite,
  type NodeExprCase,
} from './conformance.js';

export {
  compileOntology,
  exportOWL,
  exportSHACL,
  projectionsAgree,
  toJSONLD,
  type CompiledOntology,
  type JsonLdClass,
  type OntologyClass,
  type OntologyDocument,
  type OntologyProperty,
} from './projection.js';

export {
  GRAPH_OP_MEANING,
  extendProjection,
  projectGraph,
  sameProjection,
  type GraphOp,
} from './graph.js';

export { TRAVERSAL_REFUSAL_MEANING, traverseTyped, type TraversalReading } from './traverse.js';

export {
  ALIGNMENT_RELATION_MEANING,
  CROSSOVER_MEANING,
  PROPOSAL_REFUSAL_MEANING,
  ZONE_EXTENSION_REFUSAL_MEANING,
  alignmentAxiom,
  alignmentCrossOver,
  checkAlignment,
  extendAlignmentZone,
  proposeAlignments,
  proposePropertyAlignments,
  type AlignmentAssignment,
  type AlignmentCheck,
  type AlignmentCheckOptions,
  type AlignmentZone,
  type ZoneExtensionRefusal,
  type ZoneExtensionReading,
} from './learning/alignment.js';

export {
  DATATYPE_MAP,
  OWL2_RL_DECLARED_RULES,
  OWL2_RL_FALSE_HEADED,
  OWL2_RL_TABLE_COUNTS,
  RULES,
  RL_TRUNCATION_REFUSAL_REASON,
  materializeRl,
  materializeRlGuarded,
  type DatatypePairCensus,
  type Inconsistency,
  type RlClosure,
  type RlGuardOptions,
  type RlGuardRefusal,
  type RlOptions,
  type RlRule,
  type RuleTable,
} from './rl.js';

export {
  REFUTATION_BUDGET,
  negationOf,
  refuteNegativeFacts,
  type NegativeFact,
  type NegativeRefutation,
  type RefutationOptions,
  type RefutationReport,
} from './refutation.js';

export {
  PROPOSAL_ACTIONS,
  PROPOSAL_STATES,
  TRANSITIONS,
  activeDocument,
  auditLog,
  createProposal,
  decide,
  type ApprovalPolicy,
  type Decision,
  type Proposal,
  type ProposalAction,
  type ProposalDecision,
  type ProposalEvent,
  type ProposalState,
  type PublishedArtefact,
  type RefusalReason,
} from './approval.js';

export {
  BENCHMARKS,
  ONTOLOGY_CAPABILITIES,
  capabilityCensus,
  validateCapabilities,
  type Benchmark,
  type BenchmarkId,
  type BenchmarkTier,
  type Capability,
  type CapabilityCensus,
  type CapabilityStatus,
  type CapabilityViolation,
  type OntologyFamily,
  type OntologyShapes,
} from './capabilities.js';

export { canonicalJson } from './canonical.js';

// The subpath carries the digest its own signature path already uses, so a consumer of
// `@agentix-e/cortex-core/ontology` never has to reach into `dist/cache/sha256.js` -- a build path,
// not an entry point. See docs/ONTOLOGY-KERNEL.md, "Consumption contract".
export { sha256Hex } from '../cache/sha256.js';

export {
  ONTOLOGY_KERNEL_MANIFEST,
  type KernelExport,
  type KernelExportKind,
  type KernelManifest,
  type KernelRuntime,
} from './manifest.js';

export {
  bindPort,
  governedRead,
  signEvidence,
  verifyEvidence,
  type GovernancePort,
  type GovernedAnswer,
  type GovernedRead,
  type PortBinding,
  type PortField,
  type ReadCensus,
  type ReadRefusal,
} from './compliance.js';

export {
  applyPatch,
  diffDocuments,
  draftState,
  mergeDraft,
  touchBlocks,
  type ApplyOptions,
  type DraftState,
  type MergeOptions,
  type MergeResult,
  type OntologyChange,
  type OntologyDraft,
  type OntologyPatch,
  type PatchRefusal,
  type PatchResult,
  type PatchScope,
} from './patch.js';

export {
  activate,
  assertedView,
  openZone,
  propose,
  type Activation,
  type ActivationRefusal,
  type Candidate,
  type CandidateZone,
} from './candidate.js';

export {
  CERTIFICATION_ACTIONS,
  CERTIFICATION_LEVELS,
  CERTIFICATION_REFUSAL_MEANING,
  CERTIFICATION_TRANSITIONS,
  applyCertification,
  attestCertification,
  certificationPayload,
  startCertification,
  type CertificationAction,
  type CertificationAnchor,
  type CertificationDecision,
  type CertificationGate,
  type CertificationLevel,
  type CertificationOutcome,
  type CertificationRecord,
  type CertificationRefusal,
  type CertificationRequest,
} from './certification.js';

export {
  ACTION_CONTRACTS,
  CONTRACT_REASONS,
  EMPTY_LEDGER,
  GENESIS,
  KERNEL_ACTIONS,
  REASON_MEANING,
  append,
  checkAction,
  recordAttempt,
  validateContracts,
  verifyLedger,
  type ActionContract,
  type AttemptOutcome,
  type AuditEntry,
  type AuditLedger,
  type AuditRecord,
  type ContractProblem,
  type ContractReason,
  type ContractVerdict,
  type ContractViolation,
  type KernelAction,
  type KernelRequirement,
  type LedgerVerdict,
  type RequirementKind,
} from './contract.js';

export {
  RULE_MEANING,
  SCHEMA_RULES,
  admitRecords,
  validateRecords,
  validateSchema,
  type AcceptedRecord,
  type HeldRecord,
  type Schema,
  type SchemaProblem,
  type SchemaReading,
  type SchemaRule,
  type SchemaVerdict,
  type SchemaViolation,
  type Slot,
  type SlotRange,
} from './schema.js';

export {
  LOOSE_RULES,
  REPAIR_MEANING,
  normaliseLoose,
  type LooseReading,
  type LooseRule,
  type Repair,
} from './loose.js';

export {
  GROUND_MEANING,
  GROUND_REASONS,
  declareIds,
  groundMentions,
  type ClosedId,
  type GroundReason,
  type GroundVia,
  type Grounded,
  type Grounding,
  type GroundingReport,
  type GroundingSet,
  type HeldMention,
  type IdProblem,
  type IdProblemKind,
  type IdSetReading,
  type Mention,
} from './grounding.js';

export {
  CITE_MEANING,
  CITE_REFUSALS,
  EMPTY_JOURNAL,
  HELD_REASON_MEANING,
  HELD_REASONS,
  TOOL_REFUSAL_MEANING,
  admitTool,
  canClose,
  declareCorpus,
  factKey,
  recordFact,
  stateOf,
  verifyCitation,
  verifyCitations,
  verifyJournal,
  type AdmittedFactState,
  type CiteReading,
  type CiteRefusal,
  type Citation,
  type CitationCensus,
  type CloseDecision,
  type CloseRefusal,
  type Corpus,
  type CorpusProblem,
  type CorpusProblemKind,
  type CorpusReading,
  type Fact,
  type HeldFactState,
  type HeldReason,
  type Journal,
  type JournalEntry,
  type JournalRefusal,
  type JournalState,
  type JournalVerdict,
  type RecordOutcome,
  type Span,
  type StateReading,
  type ToolAdmission,
  type ToolParameter,
  type ToolRefusal,
  type ToolSchema,
} from './session.js';

export {
  CATALOG_DIALECTS,
  CATALOG_PROBLEMS,
  CATALOG_PROBLEM_MEANING,
  COLUMN_KINDS,
  declareCatalog,
  tableIndex,
  verifyCatalog,
  type CatalogColumn,
  type CatalogDialect,
  type CatalogForeignKey,
  type CatalogProblem,
  type CatalogProblemKind,
  type CatalogReading,
  type CatalogSnapshot,
  type CatalogTable,
  type ColumnKind,
} from './compilation/catalog.js';

export {
  PROVENANCE_MEANING,
  PROVENANCE_REFUSALS,
  emitArtefact,
  provenanceOf,
  readProvenance,
  sealArtefact,
  type Artefact,
  type Emission,
  type Provenance,
  type ProvenanceReading,
  type ProvenanceRefusal,
} from './compilation/provenance.js';

export {
  MODEL_PROBLEMS,
  MODEL_PROBLEM_MEANING,
  TERM_KINDS,
  compileModel,
  matchTerm,
  type CompiledModel,
  type CompiledTerm,
  type ModelProblem,
  type ModelProblemKind,
  type ModelReading,
  type TermKind,
  type Vocabulary,
  type VocabularyTerm,
} from './compilation/model.js';

export {
  BRIDGE_REASONS,
  BRIDGE_REASON_MEANING,
  enumerateBridges,
  type BridgeEnumeration,
  type BridgeLink,
  type BridgeReason,
  type BridgeRow,
} from './compilation/bridge.js';

export {
  AGGREGATES,
  DEFAULT_MAX_LIMIT,
  OPERATIONS,
  OPERATION_REFUSALS,
  OPERATION_REFUSAL_MEANING,
  SHAPE_REFUSALS,
  SHAPE_REFUSAL_MEANING,
  admitGuardedQuery,
  admitOperation,
  admitQuery,
  type Actor,
  type AdmissionOptions,
  type Aggregate,
  type Grant,
  type GuardedAdmission,
  type Operation,
  type OperationDecision,
  type OperationRefusal,
  type QueryColumn,
  type QueryPlan,
  type ShapeAdmission,
  type ShapeProblem,
  type ShapeRefusal,
} from './compilation/firewall.js';

export {
  METRIC_REFUSALS,
  METRIC_REFUSAL_MEANING,
  METRIC_ROW_LIMIT,
  chooseTier,
  compileMetric,
  planAnswer,
  type AnswerPlan,
  type CompilationCapability,
  type MetricCompilation,
  type MetricDefinition,
  type MetricFilter,
  type MetricQuery,
  type MetricRefusal,
  type PlanRefusal,
  type Question,
  type Tier,
  type TierChoice,
  type TierRefusal,
} from './compilation/tier.js';

export {
  CANDIDATE_REFUSAL_MEANING,
  MAX_CANDIDATE_WORDS,
  extractCandidates,
  type TermCandidate,
  type CandidateOptions,
  type CandidateReading,
  type CandidateRefusal,
} from './learning/candidates.js';

export {
  characterLength,
  declareDocuments,
  documentById,
  isWord,
  normaliseSurface,
  segment,
  sliceText,
  tokenise,
  type DocumentProblem,
  type DocumentProblemKind,
  type DocumentReading,
  type DocumentSet,
  type Segment,
  type SourceDocument,
  type Token,
} from './learning/documents.js';

export {
  BM25_DEFAULTS,
  LEXICAL_REFUSAL_MEANING,
  bm25Index,
  dcgAtK,
  indexDocuments,
  ndcgAtK,
  rankByBm25,
  type Hit,
  type IndexedDocument,
  type LexicalIndex,
  type LexicalOptions,
  type LexicalReading,
  type LexicalRefusal,
} from './learning/lexical.js';

export {
  HELD_EDGE_MEANING,
  HELD_EDGE_REASONS,
  discoverEdges,
  searchEdges,
  validateRules,
  type Edge,
  type EdgeDirection,
  type EdgeProblem,
  type EdgeProblemKind,
  type EdgeReading,
  type EdgeRule,
  type HeldEdge,
  type HeldEdgeReason,
  type Subject,
  type TermGraph,
} from './learning/edges.js';

export {
  TYPE_REFUSAL_MEANING,
  TYPE_REFUSALS,
  assignTypes,
  declareTypeSpace,
  typeClaims,
  type Cue,
  type CueKind,
  type HeldTermType,
  type TermClaim,
  type TermType,
  type TypeEvidence,
  type TypeProblem,
  type TypeProblemKind,
  type TypeRefusal,
  type TypeSpace,
  type TypeSpaceReading,
  type TypedTerm,
  type Typing,
  type TypingReport,
} from './learning/typing.js';

export {
  LEARN_REASON_MEANING,
  LEARN_REASONS,
  admitLearning,
  cueProposal,
  termId,
  type AdmittedTerm,
  type DroppedEdge,
  type HeldLearnTerm,
  type HeldProposedEdge,
  type LearnReason,
  type Learning,
  type LearningContext,
  type LearningReport,
  type ProposedEdgeReason,
} from './learning/admission.js';

export {
  REGISTRY_PROBLEM_MEANING,
  ALLOWLIST_REFUSAL_MEANING,
  declareToolRegistry,
  renderToolList,
  resolveToolCall,
  toolsOf,
  type RegistryReading,
  type ToolCall,
  type ToolCallRefusal,
  type ToolDomain,
  type ToolDomainProblem,
  type ToolDomainProblemKind,
  type ToolListing,
  type ToolRegistry,
} from './evolution/allowlist.js';

export {
  ATTRIBUTED_CODES,
  ATTRIBUTION_REFUSAL_MEANING,
  FAILURE_CLASSES,
  FAILURE_CLASS_MEANING,
  FAILURE_CLASS_OF,
  FAILURE_REPAIR_MEANING,
  attributeFailure,
  attributeFailures,
  repairFor,
  type Attribution,
  type AttributionRefusal,
  type FailureClass,
  type FailureReport,
  type RepairTarget,
} from './evolution/failure.js';

export {
  PUBLISH_REFUSAL_MEANING,
  PUBLISH_STATES,
  applyPublishDecision,
  readPublishRecord,
  startPublish,
  verifyPublishLog,
  type LogVerdict,
  type PublishAction,
  type PublishDecision,
  type PublishOutcome,
  type PublishReading,
  type PublishRecord,
  type PublishRefusal,
  type PublishRequest,
  type PublishState,
} from './evolution/publish.js';

export {
  DEFAULT_ALPHA,
  DEFAULT_RESAMPLES,
  DEFAULT_SEED,
  GATE_MEANING,
  GATE_REASONS,
  PAIRED_METHOD,
  admitPairedGate,
  bootstrapDelta,
  mcnemarExact,
  pairedRates,
  readPairs,
  type GateReason,
  type PairedInterval,
  type PairedPair,
  type PairedVerdict,
  type PairProblem,
  type PairProblemKind,
  type PairReading,
} from './significance.js';

export {
  DEFAULT_GRAPH_KEY,
  NAMED_GRAPH_REFUSAL_REASON,
  foldNamedGraphs,
  type FoldPolicy,
  type FoldProvenance,
  type FoldReading,
  type GraphQuad,
} from './named-graphs.js';

export {
  shapesCacheKey,
  readShapesGraphCached,
  type CachedShapesReading,
  type ShapesCache,
  type ShapesCacheEntry,
} from './shape-cache.js';

export { partitionByPredicate, type PredicatePartition } from './partition.js';

export {
  declareBenchmarkDomain,
  type BenchmarkDomains,
  type DomainEntry,
  type DomainRow,
  type DomainTier,
} from './domain-sidecar.js';

export {
  violationRowKey,
  projectReport,
  liftReport,
  type HostReport,
  type HostViolation,
  type LiftedReport,
} from './report-ports.js';

export { reportQuads } from './report-rdf.js';

export {
  DEFAULT_DERIVE_RULES,
  buildGraphSnapshot,
  gateGraph,
  gateRows,
  graphIndex,
  mergeSnapshots,
  type DeriveRule,
  type DerivedEdge,
  type EntityLink,
  type GraphIndex,
  type GraphSnapshot,
  type SnapshotConflict,
  type SnapshotOptions,
  type SnapshotReading,
  type SnapshotRecord,
  type SnapshotRecordInput,
} from './kernel/snapshot.js';

export {
  OPERATOR_TABLE,
  OP_KINDS,
  OPERATOR_NAMES,
  OP_REPAIR_MEANING,
  OP_REPAIR_REASONS,
  matchesKind,
  type Kind,
  type OperatorName,
  type OperatorOutcome,
  type OperatorParam,
  type OperatorSpec,
  type ParamType,
  type RepairReason,
  type Row,
} from './kernel/operators.js';

export {
  FORBIDDEN_NODES,
  checkDsl,
  composeFunction,
  createFunctionCatalog,
  executeFunction,
  freezeFunctionCatalog,
  registerFunction,
  trialFunction,
  verifyFunctionCatalog,
  type DslStep,
  type ExecutionContext,
  type ExecutionResult,
  type FunctionCatalog,
  type FunctionParam,
  type FunctionRefusal,
  type FunctionSpec,
  type FunctionSpecInput,
  type StepRefKind,
  type TrialGraphs,
  type TrialReading,
} from './kernel/functions.js';

export {
  checkDl,
  compileKernel,
  executeKernel,
  mutateKernel,
  verifyKernelDigest,
  type DlReading,
  type Kernel,
  type KernelEvaluator,
  type KernelExecution,
  type KernelPartsInput,
  type KernelReading,
  type KernelRequest,
  type KernelSpan,
  type OperatingWriteSet,
} from './kernel/kernel.js';

export {
  SIGMA_ACTIONS,
  SIGMA_UNITS,
  applySigmaPatch,
  parseSigma,
  roundSample,
  signApproval,
  type AnchorCase,
  type Sigma,
  type SigmaAction,
  type SigmaApproval,
  type SigmaContext,
  type SigmaDelta,
  type SigmaRefusal,
  type SigmaUnit,
} from './kernel/sigma.js';

export {
  OUTCOME_LABELS,
  clusterBootstrap,
  cohenDz,
  finalizeResult,
  holmAdjust,
  passAtK,
  reconcileDenominator,
  signFlipExact,
  type ClusterBootstrapOptions,
  type OutcomeLabel,
} from './kernel/evaluator.js';

export {
  type QueryAnswer,
  type QueryOutcome,
  type QueryPort,
  type QueryRefusal,
  type QueryRequest,
  type QueryRow,
} from './query-port.js';

export { type JsOutcome, type JsPort, type JsRequest, type JsResult } from './js-port.js';
