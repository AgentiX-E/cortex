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
 * 6. `ONTOLOGY_CAPABILITIES` — what this build claims, and how each claim is measured.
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
