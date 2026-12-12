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
  DATATYPE_MAP,
  IMPLEMENTED_COMPONENTS,
  ONTOLOGY_CAPABILITIES,
  OWL2_RL_DECLARED_RULES,
  OWL2_RL_FALSE_HEADED,
  OWL2_RL_TABLE_COUNTS,
  RULES,
  capabilityCensus,
  compareReports,
  compileOntology,
  exportOWL,
  exportSHACL,
  materializeRl,
  normalizeReportForFullCompliance,
  projectionsAgree,
  toJSONLD,
  validateCapabilities,
  validateShapes,
  type Benchmark,
  type CapabilityCensus,
  type CapabilityViolation,
  type ComplianceVerdict,
  type CompiledOntology,
  type JsonLdClass,
  type NormalizedReport,
  type OntologyDocument,
  type Quad,
  type RlClosure,
  type ShapesGraph,
  type ValidationReport,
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
  /** The model as JSON-LD, readable without an RDF library. */
  readonly jsonld: readonly JsonLdClass[];
};

/**
 * Compiles `document` and returns a gate over it.
 *
 * The compilation happens once, at construction: a caller that validates ten thousand instances pays
 * for the shapes once. The projections are computed here too, because they are what the fingerprint
 * is over and a fingerprint that had to be recomputed per call would be a cache key nobody uses.
 */
export function createOntologyGate(document: OntologyDocument): OntologyGate {
  const compiled: CompiledOntology = compileOntology(document);
  const owl = exportOWL(compiled.document);
  const shacl = exportSHACL(compiled.document);
  return {
    fingerprint: compiled.fingerprint,
    stable: projectionsAgree(document),
    shapes: compiled.shapes,
    validate: (data: readonly Quad[]) => validateShapes(data, compiled.shapes),
    score: (actual: ValidationReport, expected: ValidationReport) =>
      compareReports(actual, expected),
    normalize: (report: ValidationReport) => normalizeReportForFullCompliance(report),
    infer: (data: readonly Quad[]) => materializeRl(data),
    owl,
    shacl,
    jsonld: toJSONLD(compiled.document),
  };
}

/** What this build supports, and the integrity of the claim. */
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
  /** The datatypes whose values this build compares. Outside it, `dt-*` declines. */
  readonly datatypes: readonly string[];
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
    benchmarks: Object.values(BENCHMARKS),
    capabilities: ONTOLOGY_CAPABILITIES.length,
  };
}
