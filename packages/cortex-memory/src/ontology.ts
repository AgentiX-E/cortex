/**
 * The shipped ontology surface: a gate over a declarative model, with no store behind it.
 *
 * ## Why this lives in `cortex-memory` and not in `cortex-core`
 *
 * `cortex-core` holds the algorithms; `cortex-memory` is the composition layer a user installs. An
 * ontology capability that exists only as a pure function in core is a capability nobody can reach
 * without reading the source — the defect `AUDIT-CODE-VS-DOCS.md` §6.1 records for four gates that
 * shipped with zero production callers.
 *
 * So the surface is here, it is exported from the package entry point, and it is exercised by a test
 * that goes through the same import a customer would.
 *
 * ## The decoupling contract, stated as three properties
 *
 * 1. **No database is required, and none is optional-but-expected.** `createOntologyGate` takes a
 *    document and returns values. It never asks for a `Storage`, a connection string, a URL, or an
 *    endpoint, so there is no configuration in which it silently degrades because one is missing.
 * 2. **Nothing else in the package depends on it.** `Memory`, `assembleMemory`, the disclosure
 *    session and the retrieval paths do not import this module; a build that never calls it behaves
 *    exactly as before. That is asserted by an import-graph check in
 *    `tools/ontology-independence.mjs`, not by this comment.
 * 3. **The same call is the acceptance path.** `validate` / `score` / `infer` are the operations a
 *    conformance suite drives. There is no separate "test mode": the W3C cases, the RL closure and a
 *    customer's own instances all enter through these methods.
 *
 * ## What it deliberately does not do
 *
 * It does not persist, embed, retrieve or answer. An ontology here is a *contract* — what must be
 * true of an instance, and what follows from what is true — not a second index of the corpus. A
 * caller who wants the graph on disk writes the quads to their own storage; the gate's job ends at
 * the value, which is the boundary that keeps the product free of an ontology database.
 */

import {
  BENCHMARKS,
  DATATYPE_LEXICAL_DECLINED,
  DATATYPE_MAP,
  IMPLEMENTED_COMPONENTS,
  ONTOLOGY_CAPABILITIES,
  UNREAD_FAMILIES,
  OWL2_RL_DECLARED_RULES,
  OWL2_RL_FALSE_HEADED,
  OWL2_RL_TABLE_COUNTS,
  RULES,
  WELL_KNOWN_SEVERITIES,
  capabilityCensus,
  compareReports,
  compileOntology,
  exportOWL,
  exportSHACL,
  materializeRl,
  normalizeReportForFullCompliance,
  parseNTriples,
  projectionsAgree,
  readShapesGraph,
  serializeNTriples,
  toJSONLD,
  activeDocument,
  validateCapabilities,
  validateShapes,
  compileModel,
  declareCatalog,
  emitArtefact,
  enumerateBridges,
  planAnswer,
  EMPTY_JOURNAL,
  declareCorpus,
  declareDocuments,
  declareIds,
  declareTypeSpace,
  searchEdges,
  typeClaims,
  admitLearning,
  indexDocuments,
  cueProposal,
  extractCandidates,
  groundMentions,
  rankByBm25,
  validateRules,
  ALIGNMENT_RELATION_MEANING,
  CROSSOVER_MEANING,
  GRAPH_OP_MEANING,
  PROPOSAL_REFUSAL_MEANING,
  TRAVERSAL_REFUSAL_MEANING,
  alignmentAxiom,
  alignmentCrossOver,
  attributeFailures,
  checkAlignment,
  declareToolRegistry,
  extendProjection,
  projectGraph,
  proposeAlignments,
  sameProjection,
  traverseTyped,
  renderToolList,
  toolsOf,
  resolveToolCall,
  startPublish,
  applyPublishDecision,
  verifyPublishLog,
  recordFact,
  stateOf,
  verifyCitations,
  type Actor,
  type AnswerPlan,
  type Benchmark,
  type CapabilityCensus,
  type CapabilityViolation,
  type ComplianceVerdict,
  type CompiledOntology,
  type JsonLdClass,
  type NormalizedReport,
  type NTriplesOptions,
  type OntologyDocument,
  type Proposal,
  type Quad,
  type RlClosure,
  type ShapesGraph,
  type ValidationReport,
  type BridgeEnumeration,
  type DocumentProblem,
  type DocumentSet,
  type EdgeProblem,
  type EdgeRule,
  type Hit,
  type Learning,
  type LearningContext,
  type TermCandidate,
  type TermGraph,
  type TypeProblem,
  type TypeSpace,
  type TypingReport,
  type CatalogSnapshot,
  type CompiledModel,
  type Emission,
  type Grant,
  type CitationCensus,
  type Corpus,
  type CorpusProblem,
  type Grounding,
  type GroundingSet,
  type IdProblem,
  type Journal,
  type RecordOutcome,
  type StateReading,
  type MetricDefinition,
  type ModelProblem,
  type CatalogProblem,
  type Question,
  type AlignmentCheck,
  type AlignmentCheckOptions,
  type AlignmentZone,
  type FailureReport,
  type GraphOp,
  type TraversalReading,
  type PublishRecord,
  type ToolCall,
  type ToolDomainProblem,
  type ToolListing,
} from '@agentix-e/cortex-core/ontology';
import type { CortexTelemetry } from '@agentix-e/cortex-core/observability';
import {
  createMemoryObserver,
  errorTypeOf,
  MEMORY_SIGNALS,
  type MemoryObserver,
} from './observe.js';

/**
 * Structured observation for `cortex.shacl.validate`.
 *
 * One span per validation, carrying only counts and a boolean: how many shapes were read, how many
 * quads were checked, how many results came back and whether the data conformed. A conformant run
 * ends `ok`; a non-conformant run still ends `ok` (the validation itself succeeded) and increments
 * `cortex.validation.failures` with the closed reason `non-conformant`. A thrown run is the error
 * path: `cortex.outcome=error`, the error class name, and the reason `validate-failed`.
 *
 * Kept as a callback over a pure kernel for the same reason as the memory stages: `validateShapes`
 * stays a function of its arguments, and a caller that never passes `telemetry` pays for no span.
 */
function observeValidation(
  observer: MemoryObserver,
  shapeCount: number,
  data: readonly Quad[],
  run: () => ValidationReport,
): ValidationReport {
  const span = observer.span(MEMORY_SIGNALS.shaclSpan, {
    'cortex.shapes': shapeCount,
    'cortex.data': data.length,
  });
  try {
    const report = run();
    span.setAttribute('cortex.violations', report.results.length);
    span.setAttribute('cortex.conforms', report.conforms);
    span.setStatus('ok');
    if (!report.conforms) observer.validation('shacl', 'non-conformant');
    return report;
  } catch (error) {
    span.setAttribute('cortex.outcome', 'error');
    span.setAttribute('error.type', errorTypeOf(error));
    span.setStatus('error', 'shacl-validate-failed');
    observer.validation('shacl', 'validate-failed');
    throw error;
  } finally {
    span.end();
  }
}

/** Options for {@link createOntologyGate}: nothing but the observation hook. */
export type OntologyGateOptions = {
  /** Structured observation; absent means the shared no-op and no span allocation. */
  readonly telemetry?: CortexTelemetry;
};

/**
 * The review API, re-exported so a caller reaches the whole path through one import.
 *
 * A gate that accepts a `Proposal` is only reachable if the caller can obtain one, and a caller who
 * has to know that `createProposal` lives in a different package will instead pass a bare document
 * and skip the review. Re-exporting is not convenience here; it is what makes the reviewed path the
 * shorter one.
 */
export {
  PROPOSAL_ACTIONS,
  PROPOSAL_STATES,
  TRANSITIONS,
  activeDocument,
  auditLog,
  createProposal,
  decide,
} from '@agentix-e/cortex-core/ontology';
export type {
  ApprovalPolicy,
  Decision,
  Proposal,
  ProposalAction,
  ProposalDecision,
  ProposalEvent,
  ProposalState,
  PublishedArtefact,
  RefusalReason,
} from '@agentix-e/cortex-core/ontology';

/**
 * The evolution, governed-read and proposal-reading surface, re-exported for the same reason as the
 * review API.
 *
 * The pieces are one path: `openZone` → `propose` → `decide` → `activate` puts a change into the
 * asserted model, `applyPatch`/`mergeDraft` hold the edit to its base and its locks, `governedRead`
 * answers from what the model already implies rather than from a probe, and the three the extraction
 * family added -- `normaliseLoose` → `validateRecords` → `admitRecords` -- turn what a model wrote
 * into records that stand, with the liberties recorded and the rest held. `recordAttempt` and its
 * ledger are the kernel's own account of the five actions it allows. A caller who could reach only
 * one of them would build the path twice and differently.
 */
export {
  EMPTY_LEDGER,
  activate,
  admitRecords,
  append,
  applyPatch,
  assertedView,
  bindPort,
  checkAction,
  diffDocuments,
  draftState,
  governedRead,
  mergeDraft,
  normaliseLoose,
  openZone,
  propose,
  recordAttempt,
  signEvidence,
  touchBlocks,
  validateContracts,
  validateRecords,
  validateSchema,
  verifyEvidence,
  verifyLedger,
} from '@agentix-e/cortex-core/ontology';
export type {
  Activation,
  ActivationRefusal,
  ApplyOptions,
  AuditLedger,
  Candidate,
  ContractVerdict,
  CandidateZone,
  DraftState,
  GovernancePort,
  GovernedAnswer,
  GovernedRead,
  HeldRecord,
  LooseReading,
  MergeOptions,
  MergeResult,
  OntologyChange,
  OntologyDraft,
  OntologyPatch,
  PatchRefusal,
  PatchResult,
  PatchScope,
  PortBinding,
  PortField,
  ReadCensus,
  ReadRefusal,
  Repair,
  Schema,
  SchemaReading,
  SchemaViolation,
} from '@agentix-e/cortex-core/ontology';

/** A compiled model plus the operations a caller performs with it. Every member returns a value. */
export type OntologyGate = {
  /** SHA-256 over both projections. Two compilations of one document produce one fingerprint. */
  readonly fingerprint: string;
  /**
   * Whether reversing the document changes any projection.
   *
   * Exposed because it is a property a caller needs before caching one: a false here means the
   * document's declaration order is load-bearing somewhere it should not be, and the caller should
   * look at the projection rather than trust the cache.
   */
  readonly stable: boolean;
  /** The shapes derived from the document, for a caller that wants to inspect what will be checked. */
  readonly shapes: ShapesGraph;
  /** Validates instance quads against the document's shapes. */
  validate(data: readonly Quad[]): ValidationReport;
  /** Scores a validation against an expected report, at both compliance levels. */
  score(actual: ValidationReport, expected: ValidationReport): ComplianceVerdict;
  /** Projects a report onto the W3C comparison rows. */
  normalize(report: ValidationReport): NormalizedReport;
  /** The OWL 2 RL closure, with its coverage arithmetic and its inconsistency witnesses. */
  infer(data: readonly Quad[]): RlClosure;
  /** The model as OWL quads. */
  readonly owl: readonly Quad[];
  /** The model as SHACL quads. */
  readonly shacl: readonly Quad[];
  /**
   * The same SHACL quads as N-Triples text: what a caller writes to a file, and what
   * `createShapesGate` reads back.
   *
   * The round trip is the point. It is the difference between a projection that exists as
   * objects inside this process and a shapes graph a customer can hand to another engine, edit
   * and return — and it is asserted, because a serializer whose output this repository cannot
   * parse is a one-way door nobody notices until a user reports it.
   */
  readonly shaclText: string;
  /** The model as JSON-LD, readable without an RDF library. */
  readonly jsonld: readonly JsonLdClass[];
};

/**
 * The document a gate should compile, from either input shape.
 *
 * Discriminated on `state` rather than a brand, because a `Proposal` is a plain value by design and
 * a class instance could not be constructed by a caller who kept one in JSON.
 */
function documentOf(source: OntologyDocument | Proposal): OntologyDocument {
  if (!('state' in source)) return source;
  const document = activeDocument(source);
  if (document === null) {
    throw new Error(
      `proposal ${source.id} is ${source.state} and publishes nothing; a gate compiles a published ` +
        'contract, and a contract the review withdrew is not a weaker one',
    );
  }
  return document;
}

/**
 * Compiles a document -- or the document a reviewed proposal published -- and returns a gate.
 *
 * ## Why this takes a `Proposal` and not only a document
 *
 * A document is what a caller *wants* to be true. A published proposal is what the review *decided*
 * is true. Those are different values, and the difference is the whole point of `decide` in
 * `cortex-core/ontology`: without a path from a proposal to a gate, an approval process would exist
 * and guard nothing, because every caller would go on handing documents straight in. That is the
 * shape of the four gates `AUDIT-CODE-VS-DOCS.md` §6.1 records as shipped with no production
 * caller, and it is the reason the union is here rather than a second constructor nobody calls.
 *
 * A proposal that has not published, or that was withdrawn, has no active contract and is refused
 * with a message that says which state it is in. Refusing rather than falling back to the proposal's
 * own document is deliberate: a withdrawn TBox is not a weaker truth, and a gate that compiled it
 * anyway would validate new facts against a contract the review took back.
 *
 * The compilation happens once, at construction: a caller that validates ten thousand instances pays
 * for the shapes once. The projections are computed here too, because they are what the fingerprint
 * is over and a fingerprint that had to be recomputed per call would be a cache key nobody uses.
 */
export function createOntologyGate(
  source: OntologyDocument | Proposal,
  options: OntologyGateOptions = {},
): OntologyGate {
  const document = documentOf(source);
  const compiled: CompiledOntology = compileOntology(document);
  const owl = exportOWL(compiled.document);
  const shacl = exportSHACL(compiled.document);
  const observer = createMemoryObserver(options.telemetry);
  return {
    fingerprint: compiled.fingerprint,
    stable: projectionsAgree(document),
    shapes: compiled.shapes,
    validate: (data: readonly Quad[]) =>
      observeValidation(observer, compiled.shapes.shapes.length, data, () =>
        validateShapes(data, compiled.shapes),
      ),
    score: (actual: ValidationReport, expected: ValidationReport) =>
      compareReports(actual, expected),
    normalize: (report: ValidationReport) => normalizeReportForFullCompliance(report),
    infer: (data: readonly Quad[]) => materializeRl(data),
    owl,
    shacl,
    shaclText: serializeNTriples(shacl),
    jsonld: toJSONLD(compiled.document),
  };
}

/**
 * A shapes graph a caller received, plus the operations to check data against it.
 *
 * ## Why this is a second constructor and not a mode of `createOntologyGate`
 *
 * The two directions are different products. A document is *authored* by the caller — classes,
 * properties, constraints — and compiled here. A shapes graph is *received*: a customer already
 * has SHACL, in a file, written by a colleague or exported from another tool, and needs it to
 * mean something. Forcing that caller to first invent an `OntologyDocument` it does not have would
 * make the received case reachable only by a reader of this source.
 *
 * ## Why `ignored` is the most important member
 *
 * A validator that silently skips a constraint it does not understand answers "conforms" to a
 * question the caller did not ask. So the predicates this build read and did not interpret are
 * returned, sorted, and named — and a caller whose graph contains one knows its answer is partial
 * before it reads the report, not after a false negative reaches production.
 */
export type ShapesGate = {
  /** The graph as read: shapes, their targets, and what was left uninterpreted. */
  readonly shapes: ShapesGraph;
  /**
   * The `sh:` predicates this build read and did not interpret, sorted and deduplicated.
   *
   * Non-empty means every report below is a partial answer. Empty means the graph used only
   * components this build implements — the same denominator the W3C Core suite is measured on.
   */
  readonly ignored: readonly string[];
  /** Validates instance quads against this graph. */
  validate(data: readonly Quad[]): ValidationReport;
};

/** Options for {@link createShapesGate}: the N-Triples reader's options plus the observation hook. */
export type ShapesGateOptions = NTriplesOptions & {
  /** Structured observation; absent means the shared no-op and no span allocation. */
  readonly telemetry?: CortexTelemetry;
};

/**
 * Reads a shapes graph — from N-Triples text or from quads already in memory.
 *
 * Text in, because the overwhelmingly common case is a file: the alternative is asking a caller
 * who has `shapes.ttl` converted to N-Triples to also write its parser. Quads in, so a caller that
 * already holds a graph (including the one `createOntologyGate` exported) does not round-trip
 * through text to get here.
 */
export function createShapesGate(
  source: string | ShapesGraph,
  options: ShapesGateOptions = {},
): ShapesGate {
  const shapes =
    typeof source === 'string' ? readShapesGraph(parseNTriples(source, options)) : source;
  const observer = createMemoryObserver(options.telemetry);
  return {
    shapes,
    ignored: shapes.ignored,
    validate: (data: readonly Quad[]) =>
      observeValidation(observer, shapes.shapes.length, data, () => validateShapes(data, shapes)),
  };
}

/** What this build supports, and the integrity of the claim. */
/**
 * One `sh:` family this build does not read.
 *
 * `predicate` is the prefixed name a shapes graph would write; `requirement` is what reading it
 * would have taken. A caller can match on either and does not have to parse the other.
 */
export type UnreadFamily = {
  readonly predicate: string;
  readonly requirement: string;
};

export type OntologySupport = {
  readonly census: CapabilityCensus;
  /** Empty in a healthy build. A caller may assert on it; the guard does, at build time. */
  readonly violations: readonly CapabilityViolation[];
  /** The SHACL components this build implements, named exactly as the specification names them. */
  readonly components: typeof IMPLEMENTED_COMPONENTS;
  readonly rules: {
    readonly implemented: number;
    readonly declared: number;
    readonly falseHeadedImplemented: number;
    readonly falseHeadedDeclared: number;
    /** The per-table split the 78 is made of. A total without its split cannot be audited. */
    readonly tables: typeof OWL2_RL_TABLE_COUNTS;
  };
  /**
   * The datatypes this build knows: every one appears in the RL datatype axiomatisation and is
   * compared by value. A literal outside this list is still a literal, and `sh:datatype` still
   * matches it; it is reasoning over the datatype's value space that declines.
   */
  readonly datatypes: readonly string[];
  /**
   * The datatypes whose lexical form this build accepts without checking.
   *
   * Not a complement of `datatypes` and not a subset of it either — the two lists answer different
   * questions. `datatypes` is the OWL 2 RL datatype map, the twenty the `dt-*` rules reason over.
   * This one is the XSD datatypes `sh:datatype` matches by IRI whose spelling this build does not
   * verify, so a member accepts a malformed literal of the right datatype. Published because that
   * gap is otherwise invisible in a passing report: `"zz"^^xsd:hexBinary` conforms here.
   */
  readonly declinedDatatypes: readonly string[];
  /**
   * The severities a report renders by local name.
   *
   * Any severity outside this list is carried verbatim as a full IRI rather than coerced into one
   * of these three, because the specification allows an arbitrary IRI and a closed union made the
   * W3C case that uses one unreadable.
   */
  readonly severities: typeof WELL_KNOWN_SEVERITIES;
  /**
   * The `sh:` families a shapes graph can state and this build does not read.
   *
   * Published before validation rather than discovered shape by shape through `ignored`: a caller
   * choosing a shapes graph would rather know that `sh:sparql` is out of scope than find one line
   * per shape in a report that otherwise reads as complete. `createShapesGate(...).ignored` is the
   * same fact for one particular file, and both are formatted from one table.
   */
  readonly unreadFamilies: readonly UnreadFamily[];
  readonly benchmarks: readonly Benchmark[];
  /** How many capability rows this build declares. Counted, not typed. */
  readonly capabilities: number;
};

/**
 * Describes the ontology layer without compiling anything.
 *
 * This is the function a host calls to answer "what does my build claim, and how is each claim
 * measured". It returns the declared numbers rather than derived guesses: `declared` is the
 * specification's 78, not `RULES.length`, which is why the two differ.
 */
export function ontologySupport(): OntologySupport {
  return {
    census: capabilityCensus(),
    violations: validateCapabilities(),
    components: IMPLEMENTED_COMPONENTS,
    rules: {
      implemented: RULES.length,
      declared: OWL2_RL_DECLARED_RULES,
      falseHeadedImplemented: RULES.filter((rule) => rule.head === 'false').length,
      falseHeadedDeclared: OWL2_RL_FALSE_HEADED,
      tables: OWL2_RL_TABLE_COUNTS,
    },
    datatypes: DATATYPE_MAP,
    declinedDatatypes: DATATYPE_LEXICAL_DECLINED,
    severities: WELL_KNOWN_SEVERITIES,
    unreadFamilies: [...UNREAD_FAMILIES].map(([predicate, requirement]) => ({
      predicate: `sh:${predicate}`,
      requirement,
    })),
    benchmarks: Object.values(BENCHMARKS),
    capabilities: ONTOLOGY_CAPABILITIES.length,
  };
}

/**
 * The semantic compilation surface, re-exported for the same reason as the review API.
 *
 * `cortex-core` holds the compiler; this is where a deployment reaches it. The pieces are one path:
 * `declareCatalog` freezes the tables a question may be compiled against, `compileModel` binds a
 * vocabulary's terms to relations and columns, `enumerateBridges` says which tables are relations
 * rather than entities, `chooseTier` says whether a question is a metric, a structured read or an agent
 * question, `compileMetric` compiles the metric with zero model calls, and `emitArtefact` refuses to let
 * any of it leave believing it was built from a catalogue that has since moved. A caller who could
 * reach only some of them would build the missing half differently, and the provenance chain would not
 * join.
 */
export {
  admitGuardedQuery,
  admitOperation,
  admitQuery,
  chooseTier,
  compileMetric,
  compileModel,
  declareCatalog,
  emitArtefact,
  enumerateBridges,
  matchTerm,
  planAnswer,
  provenanceOf,
  readProvenance,
  sealArtefact,
  tableIndex,
  verifyCatalog,
  AGGREGATES,
  BRIDGE_REASONS,
  BRIDGE_REASON_MEANING,
  CATALOG_DIALECTS,
  CATALOG_PROBLEMS,
  CATALOG_PROBLEM_MEANING,
  COLUMN_KINDS,
  DEFAULT_MAX_LIMIT,
  METRIC_REFUSALS,
  METRIC_REFUSAL_MEANING,
  METRIC_ROW_LIMIT,
  MODEL_PROBLEMS,
  MODEL_PROBLEM_MEANING,
  OPERATIONS,
  OPERATION_REFUSALS,
  OPERATION_REFUSAL_MEANING,
  PROVENANCE_MEANING,
  PROVENANCE_REFUSALS,
  SHAPE_REFUSALS,
  SHAPE_REFUSAL_MEANING,
  TERM_KINDS,
} from '@agentix-e/cortex-core/ontology';
export type {
  Actor,
  AdmissionOptions,
  Aggregate,
  AnswerPlan,
  Artefact,
  BridgeEnumeration,
  BridgeLink,
  BridgeReason,
  BridgeRow,
  CatalogColumn,
  CatalogDialect,
  CatalogProblem,
  CatalogProblemKind,
  CatalogReading,
  CatalogSnapshot,
  CatalogTable,
  ColumnKind,
  CompiledModel,
  CompiledTerm,
  CompilationCapability,
  Emission,
  Grant,
  GuardedAdmission,
  MetricCompilation,
  MetricDefinition,
  MetricFilter,
  MetricQuery,
  MetricRefusal,
  ModelProblem,
  ModelProblemKind,
  ModelReading,
  Operation,
  OperationDecision,
  OperationRefusal,
  PlanRefusal,
  Provenance,
  ProvenanceReading,
  ProvenanceRefusal,
  QueryColumn,
  QueryPlan,
  Question,
  ShapeAdmission,
  ShapeProblem,
  ShapeRefusal,
  TermKind,
  Tier,
  TierChoice,
  Vocabulary,
  VocabularyTerm,
} from '@agentix-e/cortex-core/ontology';

/**
 * A catalogue, the vocabulary compiled onto it, and the two questions a caller asks of the pair.
 *
 * ## Why a gate rather than four functions
 *
 * The four are ordered and each depends on the last: a model compiled against a catalogue that is not
 * the one this process holds is a model whose artefacts cannot be emitted, and a bridge enumeration
 * taken against a different model names rules it never applied. `createCompilationGate` performs the
 * order once and returns the values that agree with each other, so a caller cannot assemble a pair that
 * disagrees — which is the failure mode a four-call protocol invites and no type prevents.
 *
 * ## What it deliberately does not do
 *
 * It does not execute. `plan` returns a statement with its parameters and its provenance; running it is
 * the caller's, through whatever executor already has their credentials. That boundary is the same one
 * `createOntologyGate` draws: the layer produces values, so it needs no database to be useful and the
 * claim "works with none" stays a property of the code rather than of a deployment.
 */
export type CompilationGate = {
  readonly snapshot: CatalogSnapshot;
  readonly model: CompiledModel;
  readonly bridges: BridgeEnumeration;
  readonly metrics: readonly MetricDefinition[];
  /** Which tier answers the question, and the statement when the tier is a metric. */
  readonly plan: (question: Question, policy: readonly Grant[], actor: Actor) => AnswerPlan;
  /** Whether an artefact may leave this process: its provenance is checked against this catalogue. */
  readonly admit: <T>(artefact: unknown) => Emission<T>;
};

/** Either the gate, or the problems that stopped the catalogue or the vocabulary. */
export type CompilationGateReading =
  | { readonly ok: true; readonly gate: CompilationGate }
  | { readonly ok: false; readonly stage: 'catalog'; readonly problems: readonly CatalogProblem[] }
  | { readonly ok: false; readonly stage: 'model'; readonly problems: readonly ModelProblem[] };

/**
 * Compile a catalogue and a vocabulary into a gate.
 *
 * The stage is named on refusal because the two reports have different vocabularies of repair: a
 * catalogue problem is a table, a column or a key, and a model problem is a term. A caller who received
 * one merged list would not know which document to edit.
 */
export function createCompilationGate(
  catalog: unknown,
  vocabulary: unknown,
  metrics: readonly MetricDefinition[] = [],
): CompilationGateReading {
  const declared = declareCatalog(catalog);
  if (!declared.ok) return { ok: false, stage: 'catalog', problems: declared.problems };
  const compiled = compileModel(declared.snapshot, vocabulary);
  if (!compiled.ok) return { ok: false, stage: 'model', problems: compiled.problems };
  const { snapshot } = declared;
  const { model } = compiled;
  const frozen = Object.freeze([...metrics]);
  return {
    ok: true,
    gate: Object.freeze({
      snapshot,
      model,
      bridges: enumerateBridges(snapshot, model).body,
      metrics: frozen,
      plan: (question: Question, policy: readonly Grant[], actor: Actor): AnswerPlan =>
        planAnswer(question, { metrics: frozen, model }, snapshot, policy, actor),
      admit: <T>(artefact: unknown): Emission<T> => emitArtefact<T>(artefact, snapshot),
    }),
  };
}

/**
 * The extraction surface, re-exported, and the gate that keeps one session to one corpus.
 *
 * `declareIds` resolves a mention to an identifier the caller declared and never to one it did not;
 * `recordFact` admits a fact only if the corpus proves its citation; `stateOf` derives the session's
 * state from the log and nothing else; `canClose` decides whether the work is over from that state,
 * with no parameter for a claim; `admitTool` refuses a tool schema that would let the model declare
 * its own completion.
 */
export {
  CANDIDATE_REFUSAL_MEANING,
  HELD_EDGE_MEANING,
  HELD_EDGE_REASONS,
  LEARN_REASON_MEANING,
  LEARN_REASONS,
  MAX_CANDIDATE_WORDS,
  TYPE_REFUSAL_MEANING,
  TYPE_REFUSALS,
  admitLearning,
  assignTypes,
  bm25Index,
  cueProposal,
  dcgAtK,
  declareDocuments,
  declareTypeSpace,
  discoverEdges,
  searchEdges,
  extractCandidates,
  indexDocuments,
  ndcgAtK,
  rankByBm25,
  termId,
  tokenise,
  typeClaims,
  validateRules,
  type AdmittedTerm,
  type CandidateOptions,
  type CandidateReading,
  type Cue,
  type DroppedEdge,
  type Edge,
  type EdgeDirection,
  type EdgeProblem,
  type EdgeRule,
  type DocumentProblem,
  type DocumentReading,
  type DocumentSet,
  type HeldEdge,
  type HeldEdgeReason,
  type HeldLearnTerm,
  type HeldProposedEdge,
  type Hit,
  type IndexedDocument,
  type LearnReason,
  type Learning,
  type LearningContext,
  type LearningReport,
  type LexicalIndex,
  type ProposedEdgeReason,
  type Segment,
  type SourceDocument,
  type Subject,
  type TermCandidate,
  type TermGraph,
  type TermType,
  type Token,
  type TypeEvidence,
  type TypeProblem,
  type TypeRefusal,
  type TypeSpace,
  type TypedTerm,
  type Typing,
  type TypingReport,
} from '@agentix-e/cortex-core/ontology';

export {
  admitTool,
  canClose,
  declareCorpus,
  declareIds,
  factKey,
  groundMentions,
  recordFact,
  stateOf,
  verifyCitation,
  verifyCitations,
  verifyJournal,
  CITE_MEANING,
  CITE_REFUSALS,
  EMPTY_JOURNAL,
  GROUND_MEANING,
  GROUND_REASONS,
  HELD_REASON_MEANING,
  HELD_REASONS,
  TOOL_REFUSAL_MEANING,
} from '@agentix-e/cortex-core/ontology';
export type {
  AdmittedFactState,
  CiteReading,
  CiteRefusal,
  Citation,
  CitationCensus,
  CloseDecision,
  CloseRefusal,
  ClosedId,
  Corpus,
  CorpusProblem,
  CorpusProblemKind,
  CorpusReading,
  Fact,
  GroundReason,
  GroundVia,
  Grounded,
  Grounding,
  GroundingReport,
  GroundingSet,
  HeldFactState,
  HeldMention,
  HeldReason,
  IdProblem,
  IdProblemKind,
  IdSetReading,
  Journal,
  JournalEntry,
  JournalRefusal,
  JournalState,
  Mention,
  RecordOutcome,
  Span,
  StateReading,
  ToolAdmission,
  ToolParameter,
  ToolRefusal,
  ToolSchema,
} from '@agentix-e/cortex-core/ontology';

/**
 * One extraction session: a closed vocabulary, one corpus, and the log those two produce together.
 *
 * ## Why a gate and not six functions
 *
 * The six are not independent. A fact is admitted against a corpus, so a session that accepts a
 * second corpus has facts whose citations cannot be re-audited -- and the audit that would notice is
 * the one a caller forgets to write. `createExtractionGate` holds the corpus and the journal in one
 * closure, so `record` cannot mix them (`corpus-moved` is refused before anything is appended) and
 * `audit` always re-resolves against the corpus the facts were admitted against.
 *
 * ## What it does not do
 *
 * It does not decide when the work is over. `canClose` is the layer's function, taking the layer's
 * state: a gate with a `close()` that took a boolean would be the one call site where a model's claim
 * could enter a decision this layer exists to keep it out of. So the gate hands back `state()`, and the
 * caller passes that to `canClose` -- one function, one semantics, and no second place to look.
 */
export type ExtractionGate = {
  readonly ids: GroundingSet;
  readonly corpus: Corpus;
  /** Ground a batch of mentions against the declared vocabulary. */
  readonly ground: (mentions: unknown) => Grounding;
  /** Record one proposal, and return the log it produced or the reason it did not move. */
  readonly record: (proposal: unknown) => RecordOutcome;
  /** The state the log folds into, re-derived on every call. */
  readonly state: () => StateReading;
  /** Re-resolve every admitted fact against this corpus, which is the only corpus it can hold. */
  readonly audit: () => CitationCensus;
};

/** Either the gate, or the problems in the document that stopped it. */
export type ExtractionGateReading =
  | { readonly ok: true; readonly gate: ExtractionGate }
  | { readonly ok: false; readonly stage: 'ids'; readonly problems: readonly IdProblem[] }
  | { readonly ok: false; readonly stage: 'corpus'; readonly problems: readonly CorpusProblem[] };

/**
 * Open a session over a vocabulary and a corpus.
 *
 * The stage is named on refusal because the two documents are repaired by different people: a
 * vocabulary problem is a term or an alias, and a corpus problem is a span. One merged list would
 * leave the caller guessing which file to open.
 */
export function createExtractionGate(ids: unknown, corpus: unknown): ExtractionGateReading {
  const declared = declareIds(ids);
  if (!declared.ok) return { ok: false, stage: 'ids', problems: declared.problems };
  const spans = declareCorpus(corpus);
  if (!spans.ok) return { ok: false, stage: 'corpus', problems: spans.problems };
  const set = declared.set;
  const held = spans.corpus;
  let journal: Journal = EMPTY_JOURNAL;
  return {
    ok: true,
    gate: Object.freeze({
      ids: set,
      corpus: held,
      ground: (mentions: unknown): Grounding => groundMentions(set, mentions),
      record: (proposal: unknown): RecordOutcome => {
        const outcome = recordFact(journal, held, proposal);
        // Appended only on success: a refusal leaves the log exactly where it was, so a caller can
        // correct the proposal and try again without a gap in the chain.
        if (outcome.ok) journal = outcome.journal;
        return outcome;
      },
      state: (): StateReading => stateOf(journal),
      audit: (): CitationCensus => verifyCitations(journal, held),
    }),
  };
}

/**
 * The learning surface: extract, type, read the edges, and admit — with the corpus holding the pen.
 *
 * ## Why the gate owns the whole pipeline and not just the gate function
 *
 * `admitLearning` decides whether a claim is real; it cannot tell whether the claim was produced by
 * the lexical arm or by a model, and that is the point — the two arms are admitted by one rule so a
 * measurement can attribute a difference to the arm rather than to the door. But a caller assembling
 * the five steps by hand can pass a graph built over one corpus to an admission step holding another,
 * and the result would be a term set whose edges point at documents nobody re-read.
 *
 * So `createLearningGate` performs the pipeline once and returns the values that agree with each
 * other: the documents and their digest, the candidates the lexical arm found, the type space, the
 * graph read from the same text, and two ways in — `cue` for the arm that has no model, and `admit`
 * for a proposal from anywhere else.
 *
 * ## What the weak arm is, and why it is here rather than in a test
 *
 * `cue()` runs the cue-typed candidates back through admission, spans and all. It is the arm a
 * deployment with no model uses, and the one every model-backed run is measured against: if a model's
 * term set does not beat the cue arm on the same corpus at zero tokens, the model is not paying for
 * itself. That comparison only exists if the weak arm ships.
 *
 * ## What it deliberately does not do
 *
 * It does not read a file, call a model, or hold a store. The documents arrive as values, the proposal
 * arrives as a value, and the gate returns a value. A caller who wants a model in the loop passes its
 * answer to `admit` and gets the same refusals a lexical run gets.
 */
export type LearningGate = {
  readonly documents: DocumentSet;
  readonly space: TypeSpace;
  readonly graph: TermGraph;
  /** The lexical arm's candidates, ranked for review. */
  readonly candidates: readonly TermCandidate[];
  /** Which candidate the cues typed, and which they could not: the arm's own account of itself. */
  readonly typed: TypingReport;
  /** What the lexical arm found, typed by cue, shaped as a proposal: the zero-token baseline. */
  readonly cue: () => Learning;
  /** Admit a proposal from anywhere — a model, another extractor — against this corpus. */
  readonly admit: (proposal: unknown) => Learning;
  /** Rank the documents against a query, which is the retrieval floor the model must beat. */
  readonly rank: (query: string, k: number) => readonly Hit[];
};

/** Either the gate, or the problems in the declaration that stopped it. */
export type LearningGateReading =
  | { readonly ok: true; readonly gate: LearningGate }
  | {
      readonly ok: false;
      readonly stage: 'documents';
      readonly problems: readonly DocumentProblem[];
    }
  | { readonly ok: false; readonly stage: 'types'; readonly problems: readonly TypeProblem[] }
  | { readonly ok: false; readonly stage: 'rules'; readonly problems: readonly EdgeProblem[] }
  | { readonly ok: false; readonly stage: 'candidates'; readonly detail: string };

/** What a learning run is declared with. Everything here is the caller's, including the stopwords. */
export type LearningGateOptions = {
  readonly documents: unknown;
  readonly types: unknown;
  readonly rules: readonly EdgeRule[];
  readonly stopwords: readonly string[];
  readonly minCount?: number;
  readonly maxWords?: number;
  readonly minCohesion?: number;
};

/**
 * Open a learning run over a corpus, a type space and a set of reading rules.
 *
 * The stage is named on refusal because each one is repaired in a different file: a document problem
 * is a corpus, a type problem is a type or a cue, and a rule problem is a phrase.
 *
 * Reading, typing, the edge search and the index each run only after the step they depend on has
 * agreed, which is why they are called through the `searchEdges`/`typeClaims`/`indexDocuments` forms: those
 * cannot report a refusal, so this function has exactly four ways to say no — one per declared input —
 * instead of four plus three branches no caller of this function could ever reach.
 */
export function createLearningGate(options: LearningGateOptions): LearningGateReading {
  const declared = declareDocuments(options.documents);
  if (!declared.ok) return { ok: false, stage: 'documents', problems: declared.problems };
  const space = declareTypeSpace(options.types);
  if (!space.ok) return { ok: false, stage: 'types', problems: space.problems };
  const rules = validateRules(options.rules);
  if (rules.length > 0) return { ok: false, stage: 'rules', problems: rules };
  const documents = declared.documents;
  const extracted = extractCandidates(documents, {
    stopwords: options.stopwords,
    ...(options.minCount === undefined ? {} : { minCount: options.minCount }),
    ...(options.maxWords === undefined ? {} : { maxWords: options.maxWords }),
    ...(options.minCohesion === undefined ? {} : { minCohesion: options.minCohesion }),
  });
  if (!extracted.ok) return { ok: false, stage: 'candidates', detail: extracted.detail };
  const typed = typeClaims(
    space.space,
    extracted.candidates.map((one) => ({ key: one.key })),
  );
  const graph = searchEdges(
    documents,
    typed.typed.map((one) => ({ key: one.key, type: one.type })),
    options.rules,
  );
  const context: LearningContext = {
    documents,
    typeSpace: space.space,
    graph,
    rules: options.rules,
  };
  const index = indexDocuments(documents);
  return {
    ok: true,
    gate: Object.freeze({
      documents,
      space: space.space,
      graph,
      candidates: extracted.candidates,
      typed,
      cue: (): Learning => admitLearning(cueProposal(extracted.candidates, typed), context),
      admit: (proposal: unknown): Learning => admitLearning(proposal, context),
      rank: (query: string, k: number): readonly Hit[] => rankByBm25(index, query, k),
    }),
  };
}

/** What a host declares to get a published tool surface. */
export type ToolSurfaceOptions = {
  readonly domains: unknown;
};

/**
 * The tool surface one process publishes.
 *
 * Three calls, one object: `render` for the prompt, `resolve` for the call, `list` for anything else.
 * They are bound to one registry, so a domain cannot be added between the render and the call -- which
 * is the failure this type exists to prevent, because a prompt that listed one surface and a resolver
 * that accepted another is the exact gap an injected instruction looks for.
 */
export type ToolSurface = {
  /** Every published domain, sorted. */
  readonly domains: readonly string[];
  readonly list: (domain: string) => ToolListing;
  readonly resolve: (domain: string, tool: string) => ToolCall;
  readonly render: (domain: string) => string;
};

/** Either the surface, or every domain that stopped it. */
export type ToolSurfaceReading =
  | { readonly ok: true; readonly surface: ToolSurface }
  | { readonly ok: false; readonly problems: readonly ToolDomainProblem[] };

/** Publish the domains a host declares and hand back the three calls that read them. */
export function createToolSurface(options: ToolSurfaceOptions): ToolSurfaceReading {
  const declared = declareToolRegistry(options.domains);
  if (!declared.ok) return { ok: false, problems: declared.problems };
  const registry = declared.registry;
  return {
    ok: true,
    surface: Object.freeze({
      domains: Object.freeze([...registry.domains.keys()].sort()),
      list: (domain: string): ToolListing => toolsOf(registry, domain),
      resolve: (domain: string, tool: string): ToolCall => resolveToolCall(registry, domain, tool),
      render: (domain: string): string => renderToolList(toolsOf(registry, domain)),
    }),
  };
}

export type { AlignmentZone, GraphOp, OntologyDocument, TraversalReading };

/** The three classes a turn failure is repaired in, and the batch report over them. */
export type TurnFailureReport = FailureReport;

/** One version under publication: its state, its source, and the decisions that got it there. */
export type PublicationRecord = PublishRecord;

/** Open a version at draft. Exposed so a host does not import from core to start one. */
export const openPublication = startPublish;

/** Apply one decision to a publication, and refuse anything outside the one legal path. */
export const decidePublication = applyPublishDecision;

/** Re-derive a publication's state from its log, which is what makes the log evidence. */
export const checkPublicationLog = verifyPublishLog;

/** Attribute a batch of refusal codes to content, tool or schema, without a catch-all bucket. */
export const attributeTurnFailures = attributeFailures;

/**
 * The graph a document's TBox and a log of fact operations describe, and whether it rebuilds.
 *
 * `rebuilds` is computed on every call rather than trusted: the projection is folded forward from the
 * document's asserted quads and the caller's operations, then rebuilt from scratch, and the two
 * signatures are compared. The cost is one extra canonicalisation over a graph this layer sizes for
 * hundreds of quads, and what it buys is the only claim that matters about a projection — that a
 * caller who discards it can get it back. A host that caches the value can therefore treat a
 * `rebuilds: false` reading as "do not serve from this projection", which is a decision it could not
 * make if the number were an assertion in a document.
 */
export type FactGraphReading = {
  readonly signature: string;
  readonly quads: number;
  /** Operations that changed nothing, which is how a writer that re-asserts its whole set shows up. */
  readonly redundant: number;
  readonly rebuilds: boolean;
};

export function projectFactGraph(
  document: OntologyDocument,
  ops: readonly GraphOp[],
): FactGraphReading {
  const tbox: readonly GraphOp[] = exportOWL(document).map((quad) => ({
    op: 'assert' as const,
    quad,
  }));
  const folded = extendProjection(projectGraph(tbox), ops);
  const rebuilt = projectGraph([...tbox, ...ops]);
  return Object.freeze({
    signature: folded.signature,
    quads: folded.size,
    redundant: folded.census.redundant,
    rebuilds: sameProjection(folded, rebuilt),
  });
}

/**
 * The classes reachable from one class by licensed property applications.
 *
 * A thin call on purpose: the walk, the cap and the refusals are the ontology layer's, and a second
 * implementation here would be a second answer to "is this hop legal". What the façade adds is the
 * import a host actually has, which is the difference between a capability and a capability nobody can
 * reach.
 */
export function traceTypedHops(
  document: OntologyDocument,
  start: string,
  hopCap: number,
): TraversalReading {
  return traverseTyped(document, { start, hopCap });
}

/** The quads an alignment zone would add, so a reviewer can see the proposal before approving it. */
export function alignmentAxioms(zone: AlignmentZone): readonly Quad[] {
  return Object.freeze(zone.candidates.map(alignmentAxiom));
}

/**
 * What a reviewer of an alignment needs in one value: how many candidates cross the boundary, whether
 * the merge contradicts the graph, and whether it rewrites one side.
 *
 * `mergeable` is the conjunction of the three, and it is a field rather than an instruction so that a
 * caller cannot accidentally treat "no violations" as "admit it" — a non-conservative merge has no
 * violations and still must not be admitted.
 */
export type AlignmentReading = {
  readonly candidates: number;
  readonly crossover: number;
  readonly violations: number;
  readonly conservative: boolean;
  readonly added: number;
  readonly mergeable: boolean;
  readonly reasons: readonly string[];
};

export function reviewAlignment(
  source: OntologyDocument,
  target: OntologyDocument,
  zone: AlignmentZone,
  options: AlignmentCheckOptions = {},
): AlignmentReading {
  const crossing = alignmentCrossOver(source, target, zone);
  const checked: AlignmentCheck = checkAlignment(source, target, zone, options);
  const reasons: string[] = [
    ...crossing.witnesses.map((one) => `${one.kind}: ${one.detail}`),
    ...checked.violations.map((one) => `${one.kind}: ${one.detail}`),
    ...checked.leaked.map((one) => `leaked: ${one}`),
  ];
  return Object.freeze({
    candidates: zone.candidates.length,
    crossover: crossing.crossover,
    violations: checked.violations.length,
    conservative: checked.conservative,
    added: checked.added,
    mergeable: crossing.crossover === 0 && checked.violations.length === 0 && checked.conservative,
    reasons: Object.freeze(reasons),
  });
}

/** Propose an alignment between two documents on the evidence the offline layer has: their labels. */
export const proposeAlignment = proposeAlignments;

/**
 * The sentences behind every enum these three capabilities return, in one value.
 *
 * A host that renders a refusal — a review panel, a log line, a transcript — needs the reason in words
 * rather than as a code, and reading it from the layer that produced the code is what keeps the two
 * from drifting. It is one object rather than five exports because a caller that wants one wants the
 * set, and five exports would be five imports to keep in step.
 */
export const ONTOLOGY_MEANINGS = Object.freeze({
  graphOps: GRAPH_OP_MEANING,
  traversalRefusals: TRAVERSAL_REFUSAL_MEANING,
  alignmentRelations: ALIGNMENT_RELATION_MEANING,
  crossOver: CROSSOVER_MEANING,
  proposals: PROPOSAL_REFUSAL_MEANING,
});
