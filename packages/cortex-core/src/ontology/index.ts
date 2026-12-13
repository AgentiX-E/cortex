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
 * 11. `ONTOLOGY_CAPABILITIES` — what this build claims, and how each claim is measured.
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
  termKey,
  type BlankNode,
  type Iri,
  type Literal,
  type Quad,
  type Term,
} from './terms.js';

export { indexQuads, type QuadIndex } from './quad-index.js';

export {
  IMPLEMENTED_COMPONENTS,
  UNREAD_FAMILIES,
  DATATYPE_LEXICAL_DECLINED,
  WELL_KNOWN_SEVERITIES,
  compareReports,
  normalizeReportForFullCompliance,
  readComponent,
  readSeverity,
  readShapesGraph,
  shapeKeyForRow,
  validateShapes,
  type ComplianceVerdict,
  type Constraint,
  type ConstraintComponent,
  type NodeKind,
  type NormalizedReport,
  type Shape,
  type ShapeSeverity,
  type ShapeTarget,
  type ShapesGraph,
  type ValidationReport,
  type ValidationResult,
} from './shapes.js';

export {
  evaluatePath,
  predicatePath,
  readList,
  readPath,
  renderPath,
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
  DATATYPE_MAP,
  OWL2_RL_DECLARED_RULES,
  OWL2_RL_FALSE_HEADED,
  OWL2_RL_TABLE_COUNTS,
  RULES,
  materializeRl,
  type DatatypePairCensus,
  type Inconsistency,
  type RlClosure,
  type RlOptions,
  type RlRule,
  type RuleTable,
} from './rl.js';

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
