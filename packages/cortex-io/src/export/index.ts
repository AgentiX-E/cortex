/**
 * `@agentix-e/cortex-io` — serialisers from cortex values to exchange syntaxes.
 *
 * `exportKnowledge(input, format, options)` writes one discriminated input (RDF quads, a table, a
 * SPARQL result, a SKOS scheme, SHACL shapes, an OKF bundle or an OBO document) in one of twenty
 * formats: RDF 1.1 Turtle, N-Triples, N-Quads, TriG, RDF/XML and JSON-LD (the four line and graph
 * RDF writers also carry the RDF 1.2 surface — triple terms and directional language tags — under
 * an `@version` or `VERSION` declaration when a graph needs it); OWL 2 Functional, XML and
 * Manchester syntax; SKOS and SHACL as Turtle; SPARQL results as JSON, XML, CSV and TSV; tabular
 * CSV and TSV; an Open Knowledge Format v0.3 bundle; and OBO Flat File 1.4 plus OBO Graphs JSON.
 * `negotiate(accept, { kind })` picks a format from an HTTP `Accept` header against the same
 * catalog `exportMetadata()` publishes.
 *
 * The package is pure: no clock, no I/O, no model, no runtime dependency beyond
 * `@agentix-e/cortex-core`'s ontology value types. Every renderer is a total function from values
 * to text and refuses what it cannot write with an `ExportError` carrying a closed code.
 */

export { EXPORT_FORMATS, ExportError } from './model.js';
export type {
  AskInput,
  ExportArtifact,
  ExportErrorCode,
  ExportFormat,
  ExportFormatInfo,
  ExportInput,
  ExportOptions,
  Exporter,
  GraphInput,
  InputKind,
  NamedGraph,
  OboInput,
  OboTerm,
  OboTypedef,
  OkfConcept,
  OkfGenerated,
  OkfInput,
  OkfLogEntry,
  OkfSource,
  OkfStatus,
  OkfUsageWindow,
  OkfVerification,
  PrefixMap,
  ResolvedOptions,
  SelectInput,
  SelectRow,
  ShaclInput,
  ShaclNodeKind,
  ShaclProperty,
  ShaclShape,
  SkosConcept,
  SkosInput,
  TableInput,
} from './model.js';

export { EXPORT_CATALOG } from './catalog.js';
export { exportKnowledge, exportMetadata } from './export.js';
export { canonicalTerm, rdf12VersionOf } from './terms.js';
export type { Rdf12Version } from './terms.js';
export { negotiate, parseAccept } from './negotiate.js';
export type { AcceptRange, NegotiatedExport } from './negotiate.js';
