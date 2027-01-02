/**
 * cortex-playground — the portal over cortex ingestion and the kernel.
 *
 * The pure surfaces, all validated by name: the closed component catalogue that refuses anything a
 * generated view is not allowed to draw, the capability map that copies each capability ledger row
 * into one tile, the approval token whose replay is idempotent, the AG-UI run surface whose fold
 * and resume check an approval card end to end, the upload reading, the durable approval queue,
 * the memory-card replica whose merge is symmetric and remove-wins on a concurrent forget and the
 * browser-side vault binding that replica to an asynchronous key-value backend with an optional
 * cross-tab lock, the
 * extractive knowledge question that ranks passages and cites the sentence it returns, and the
 * ontology reasoning reading whose subclass closure, inherited properties and model warnings are
 * computed by pure functions over one document.
 */

export {
  BADGE_TONES,
  COMPONENT_CATALOGUE,
  COMPONENT_KINDS,
  escapeHtml,
  renderComponent,
  validateComponent,
} from './components.js';
export type {
  BadgeTone,
  ComponentKind,
  ComponentRefusal,
  ComponentRefusalKind,
  ComponentSpec,
  ComponentVerdict,
  PropSpec,
  PropType,
  RenderOutcome,
  TreeNode,
} from './components.js';

export {
  CAPABILITY_STATES,
  capabilityMapComponent,
  capabilityTile,
  capabilityTiles,
} from './capability-map.js';
export type { CapabilityState, CapabilityTile, LedgerRow } from './capability-map.js';

export {
  APPROVAL_DECISIONS,
  APPROVAL_KIND,
  EMPTY_APPROVAL_STATE,
  applyApproval,
  signApproval,
  verifyApprovalToken,
} from './approval.js';
export type {
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalPayload,
  ApprovalProblem,
  ApprovalProblemKind,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalState,
  ApprovalToken,
  ApprovalVerification,
} from './approval.js';

export {
  PORTAL_STYLE,
  renderBiopaxPage,
  renderRulemlPage,
  renderWikitextPage,
  renderDsnPage,
  renderCardsPage,
  renderCardMergePage,
  renderOkfPage,
  renderPortalPage,
  renderR2rmlPage,
  renderQaPage,
  renderQaFormPage,
  renderReasoningPage,
  renderReasoningFormPage,
  renderRifPage,
  renderSwrlPage,
  renderShapesPage,
  renderUploadPage,
  renderValidationPage,
  renderInferencePage,
  renderConsolidatePage,
  renderConsolidateSchedulePage,
  renderRdf12FormPage,
  renderRdf12Page,
  renderBatchConvertPage,
  renderBatchValidationPage,
  renderGraphEditPage,
  renderProposalsPage,
  renderVocabularyPage,
  renderClifPage,
  renderXtmPage,
  renderProactiveReplayFormPage,
  renderProactiveReplayPage,
  renderSessionsFormPage,
  renderSessionsPage,
} from './portal.js';
export type { CardWorkspaceOutcome, PortalPage } from './portal.js';
export {
  STUDIO_CSP,
  renderBiopaxFormPage,
  renderRulemlFormPage,
  renderWikitextFormPage,
  renderDsnFormPage,
  renderClifFormPage,
  renderOkfFormPage,
  renderR2rmlFormPage,
  renderRifFormPage,
  renderSwrlFormPage,
  renderShapesFormPage,
  renderStudioErrorPage,
  renderStudioPage,
  renderValidationFormPage,
  renderInferenceFormPage,
  renderConsolidateFormPage,
  renderGraphEditFormPage,
  renderVocabularyFormPage,
  renderXtmFormPage,
} from './studio.js';
export type { StudioPageOptions } from './studio.js';

export {
  CARD_REPLICA_VERSION,
  emptyCardReplica,
  forgetCard,
  mergeCardReplicas,
  parseCardReplica,
  parseCardReplicaText,
  putCard,
  serialiseCardReplica,
} from './cards.js';
export type {
  CardConflict,
  CardDraft,
  CardProblem,
  CardProblemKind,
  CardReplica,
  CardSeen,
  CardStamp,
  CardWriteOutcome,
  ConflictResolution,
  MemoryCard,
  MergeOutcome,
  SyncReport,
} from './cards.js';
export { cardMergeComponent, cardsComponent } from './cards-view.js';

export { cardSyncTransport, parseCardSyncAnswer, syncCardVault } from './card-sync.js';
export type {
  CardSyncAnswer,
  CardSyncFetch,
  CardSyncResponse,
  CardSyncResult,
  CardSyncTransport,
  CardVaultSync,
} from './card-sync.js';
export { CARD_VAULT_TABLE, openCardVault, webLockPort } from './card-vault.js';
export type {
  CardVault,
  CardVaultBackend,
  CardVaultLock,
  CardVaultOptions,
  WebLockManagerLike,
} from './card-vault.js';

export {
  QA_MAX_CITATIONS,
  QA_MAX_HITS,
  QA_MIN_TERM_LENGTH,
  askKnowledge,
  filterPassagesByVersion,
} from './qa.js';
export type { Passage, QaAnswer, QaHit, QaOutcome, QaVersionFilter } from './qa.js';
export { qaComponent } from './qa-view.js';
export { renderOpenUi } from './openui.js';
export type { OpenUiProblem, OpenUiRender } from './openui.js';

export { reasonOntology } from './reasoning.js';
export type {
  OntologyReasoning,
  ReasoningCardinalityClash,
  ReasoningClass,
  ReasoningProperty,
  ReasoningContradiction,
  ReasoningEqualityClash,
  ReasoningFact,
  ReasoningIndividual,
  ReasoningIndividualContradiction,
  ReasoningInferredEquality,
  ReasoningPropertyClash,
  ReasoningNegativeAssertion,
  ReasoningPropertyViolation,
} from './reasoning.js';
export { reasoningComponent } from './reasoning-view.js';
export { reasoningDiagramOf } from './reasoning-svg.js';
export type { ReasoningDiagramView } from './reasoning-svg.js';

export { okfOf, readOkf } from './okf.js';
export type {
  OkfConceptView,
  OkfProjection,
  OkfReading,
  OkfSectionView,
  OkfSourceView,
  OkfVerifiedEvent,
} from './okf.js';
export { okfComponent } from './okf-view.js';

export { readRif, rifOf } from './rif.js';
export type {
  RifFactView,
  RifFormulaView,
  RifImportView,
  RifPairView,
  RifPrefixView,
  RifProjection,
  RifQuantifier,
  RifReading,
  RifRuleView,
  RifSentenceView,
  RifSyntax,
  RifTermView,
} from './rif.js';
export { rifComponent } from './rif-view.js';

export { readSwrl, swrlOf } from './swrl.js';
export type {
  SwrlAtomView,
  SwrlIndView,
  SwrlLitView,
  SwrlObjectView,
  SwrlProjection,
  SwrlReading,
  SwrlRuleView,
  SwrlSyntax,
  SwrlVarView,
} from './swrl.js';
export { swrlComponent } from './swrl-view.js';

export { readXtm, xtmOf } from './xtm.js';
export type {
  XtmAssociationView,
  XtmNameView,
  XtmOccurrenceView,
  XtmProjection,
  XtmReading,
  XtmRefKindView,
  XtmRefView,
  XtmRoleView,
  XtmTopicView,
  XtmVariantView,
  XtmVersionView,
} from './xtm.js';
export { xtmComponent } from './xtm-view.js';

export { readClif, clifOf } from './clif.js';
export type {
  ClifBindingView,
  ClifFormulaView,
  ClifModuleView,
  ClifProjection,
  ClifReading,
  ClifSentenceView,
  ClifSyntaxView,
  ClifTermView,
} from './clif.js';
export { clifComponent } from './clif-view.js';

export { readBiopax, biopaxOf } from './biopax.js';
export type {
  BiopaxEntityView,
  BiopaxLevelView,
  BiopaxProjection,
  BiopaxPropertyView,
  BiopaxReading,
} from './biopax.js';
export { biopaxComponent } from './biopax-view.js';

export { readRuleml, rulemlOf } from './ruleml.js';
export type {
  RulemlActBlockView,
  RulemlBindingView,
  RulemlBlockView,
  RulemlDataView,
  RulemlExprView,
  RulemlFormulaKindView,
  RulemlFormulaRecordView,
  RulemlFormulaView,
  RulemlIndView,
  RulemlPerformativeBlockView,
  RulemlPerformativeView,
  RulemlProjection,
  RulemlReading,
  RulemlRestView,
  RulemlSkolemView,
  RulemlSlotView,
  RulemlTermView,
  RulemlVarView,
} from './ruleml.js';
export { rulemlComponent } from './ruleml-view.js';

export { readWikitext, wikitextOf } from './wikitext.js';
export type {
  WikitextArgumentView,
  WikitextLinkView,
  WikitextProjection,
  WikitextReading,
  WikitextSectionView,
  WikitextTableView,
  WikitextTemplateView,
} from './wikitext.js';
export { wikitextComponent } from './wikitext-view.js';

export { readDsn, dsnOf } from './dsn.js';
export type {
  DsnCategoryView,
  DsnFormView,
  DsnParameterView,
  DsnProjection,
  DsnReading,
  DsnSectionView,
} from './dsn.js';
export { dsnComponent } from './dsn-view.js';

export { readShapes, shapesOf } from './shapes.js';
export type { ShaclShapeView, ShapeParameter, ShapesProjection, ShapesReading } from './shapes.js';
export { shapesComponent } from './shapes-view.js';

export { readVocabulary, vocabularyOf } from './vocabulary.js';
export type {
  VocabularyCollection,
  VocabularyConcept,
  VocabularyProjection,
  VocabularyReading,
  VocabularyScheme,
} from './vocabulary.js';
export { vocabularyComponent } from './vocabulary-view.js';

export { readUpload, uploadComponent } from './upload.js';
export { convertUpload, toExportInput } from './transfer.js';
export type { ConvertReading, ConvertRefusal } from './transfer.js';
export type {
  UploadAccepted,
  UploadKindCount,
  UploadReading,
  UploadRefusal,
  UploadRejected,
  UploadTable,
} from './upload.js';

export {
  APPROVAL_QUEUE_VERSION,
  emptyQueue,
  enqueueApproval,
  parseQueue,
  pendingApprovals,
  resolveApproval,
  serialiseQueue,
} from './queue.js';
export type {
  ApprovalQueue,
  EnqueueOutcome,
  QueueEntry,
  QueueProblem,
  QueueProblemKind,
  QueueStatus,
  ResolveOutcome,
  ResolvedQueueEntry,
} from './queue.js';

export {
  APPROVAL_INTERRUPT_REASON,
  APPROVAL_RESPONSE_SCHEMA,
  applyJsonPatch,
  approvalInterrupt,
  foldRun,
  interruptsOf,
  pauseForApproval,
  resumeAmendment,
  resumeDecision,
  validateResume,
} from './agui.js';
export type {
  AguiEvent,
  AguiProblem,
  AguiProblemKind,
  ApprovalPrompt,
  FoldOutcome,
  FoldedRun,
  Interrupt,
  JsonPatchOperation,
  JsonPatchOutcome,
  JsonPatchProblem,
  JsonPatchProblemKind,
  JsonValue,
  PausedRun,
  ResolvedResume,
  ResumeAmendment,
  ResumeEntry,
  ResumeInput,
  ResumeOutcome,
  ResumeProblem,
  ResumeProblemKind,
  ResumeStatus,
  RunEnd,
  RunOutcome,
} from './agui.js';

export { materializeR2rml, r2rmlOf, readR2rml, readR2rmlTables } from './r2rml.js';
export type {
  R2rmlBinding,
  R2rmlJoin,
  R2rmlLift,
  R2rmlLogicalTable,
  R2rmlPredicateObjectMap,
  R2rmlProjection,
  R2rmlReading,
  R2rmlReference,
  R2rmlSkip,
  R2rmlTable,
  R2rmlTableUpload,
  R2rmlTablesReading,
  R2rmlTermMap,
  R2rmlTermMapKind,
  R2rmlTriplesMapView,
} from './r2rml.js';
export { r2rmlComponent } from './r2rml-view.js';

export { fitText, localName, numberText, svgDocument } from './svg.js';
export type { SvgDocumentOptions } from './svg.js';

export { MAX_TREE_CONCEPTS, vocabularyTreeSvg } from './vocabulary-svg.js';
export type { VocabularyTreeView } from './vocabulary-svg.js';

export { MAX_MAP_ASSOCIATIONS, MAX_MAP_TOPICS, xtmMapSvg } from './xtm-svg.js';
export type { XtmMapView } from './xtm-svg.js';

export {
  VALIDATION_REPORT_FORMATS,
  mergedValidationArchiveOf,
  mergedValidationReportOf,
  readValidation,
  readValidationBatch,
  readValidationReport,
  termText,
  validationBatchOf,
  validationOf,
  validationReportOf,
} from './validation.js';
export type {
  BatchValidationFile,
  BatchValidationReading,
  MergedValidationArchive,
  MergedValidationReportExport,
  ShapeFocusView,
  ValidationInput,
  ValidationReading,
  ValidationReportExport,
  ValidationReportFormat,
  ValidationResultView,
  ValidationUpload,
} from './validation.js';
export { batchValidationComponent, validationComponent } from './validation-view.js';

export { inferenceOf, keyText, readInference } from './inference.js';
export type { InferenceApplicationView, InferenceReading, InferenceRuleView } from './inference.js';
export { inferenceComponent } from './inference-view.js';
export { MAX_DERIVATION_ROWS, inferenceDiagramOf } from './inference-svg.js';
export type { InferenceDiagramView } from './inference-svg.js';

export { MAX_REPORT_RESULTS, validationReportSvg } from './validation-svg.js';
export type { ValidationReportView } from './validation-svg.js';

export { rdf12ReadingOf } from './rdf12.js';
export type {
  Rdf12Accepted,
  Rdf12Export,
  Rdf12ExportId,
  Rdf12LineDiff,
  Rdf12Reading,
  Rdf12Refused,
} from './rdf12.js';
export { rdf12Component } from './rdf12-view.js';

export {
  CHUNK_TEXT_PREVIEW,
  MAX_CHUNK_CARDS,
  MAX_CHUNK_ROWS,
  chunkCards,
  chunksComponent,
  previewChunkText,
  readChunks,
} from './chunks.js';
export type {
  ChunkCardDrafts,
  ChunkField,
  ChunkRow,
  ChunksAccepted,
  ChunksReading,
  ChunksRefused,
} from './chunks.js';

export {
  MAX_BATCH_FILES,
  batchComponent,
  batchConvert,
  batchConvertArchive,
  batchConvertComponent,
  readBatch,
} from './batch.js';
export { zipStore } from './zip.js';
export type { ArchiveEntry } from './zip.js';
export type { BatchConvertFile, BatchConvertReading, BatchReading, BatchUpload } from './batch.js';
export {
  MAX_GRAPH_ROWS,
  graphEditComponent,
  graphEditOf,
  graphEditTextOf,
  readGraphEdit,
  graphEditHistoryOf,
  MAX_GRAPH_HISTORY,
} from './graph-edit.js';
export type {
  GraphEditInput,
  GraphEditReading,
  GraphEditRow,
  GraphEditStep,
  GraphEdits,
  GraphEditTriple,
  GraphEditUpload,
} from './graph-edit.js';
export { PORTAL_TENANT, portalTenant } from './tenant.js';

export {
  PROPOSAL_BOOK_VERSION,
  PROPOSAL_DECISIONS,
  PROPOSAL_STATUSES,
  amendmentDigest,
  decideProposal,
  decideProposalBook,
  effectiveAnswer,
  effectiveCitations,
  emptyProposalBook,
  parseProposalBook,
  proposalCard,
  proposalComponent,
  proposalDigest,
  proposalId,
  proposalOf,
  putProposal,
  serialiseProposalBook,
} from './proposal.js';
export type {
  DecideOutcome,
  DecisionOutcome,
  LlmProposer,
  Proposal,
  ProposalAmendment,
  ProposalBook,
  ProposalDecision,
  ProposalEdit,
  ProposalOutcome,
  ProposalProblem,
  ProposalProblemKind,
  ProposalReply,
  ProposalRequest,
  ProposalStatus,
  PutOutcome,
} from './proposal.js';
export {
  DEFAULT_OBSERVABILITY_CAPACITY,
  OBSERVABILITY_SIGNALS,
  aggregateMetrics,
  createObservabilityBuffer,
  filterSnapshot,
} from './observability.js';
export type {
  AggregateOptions,
  AggregationRow,
  ObservabilityBuffer,
  ObservabilityBufferOptions,
  ObservabilityFilter,
  ObservabilitySignal,
  ObservabilitySnapshot,
} from './observability.js';
export {
  observabilityFilterOf,
  observabilityQueryOf,
  renderObservabilityPage,
} from './observability-view.js';
export type { ObservabilityQuery } from './observability-view.js';

export {
  consolidationOf,
  consolidationScheduleOf,
  isConsolidationSchedule,
  readConsolidation,
  readConsolidationSchedule,
} from './consolidation.js';
export type {
  ConsolidationEdgeRow,
  ConsolidationMemoryRow,
  ConsolidationReading,
  ConsolidationScheduleReading,
  ConsolidationScheduleStepRow,
} from './consolidation.js';
export { consolidationComponent, consolidationScheduleComponent } from './consolidation-view.js';
export { MAX_CONSOLIDATION_ROWS, consolidationDiagramOf } from './consolidation-svg.js';
export type { ConsolidationDiagramView } from './consolidation-svg.js';
export {
  MAX_SCHEDULE_STEPS,
  consolidationScheduleDiagramOf,
} from './consolidation-schedule-svg.js';
export type { ConsolidationScheduleDiagramView } from './consolidation-schedule-svg.js';

export {
  proactiveStateComponent,
  sessionListComponent,
  sessionSummaryComponent,
  sessionViewComponent,
} from './session-view.js';
export type { SessionEvidenceView, SessionViewInput } from './session-view.js';
export { replayProactive } from './proactive-replay.js';
export { readSessionPanel } from './session-panel.js';
export type { SessionPanel, SessionPanelInput, SessionPanelResult } from './session-panel.js';
export type {
  ProactiveReplay,
  ProactiveReplayInput,
  ProactiveReplayStep,
} from './proactive-replay.js';
