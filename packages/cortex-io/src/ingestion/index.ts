/**
 * `@agentix-e/cortex-io` — the extraction layer that hands `cortex-core`'s pure kernels
 * declared, anchored input.
 *
 * Nothing exported here judges semantics: decoders produce spans and cells, the registry resolves
 * and validates adapters by name, anchors bind a chunk to its source digest, and `ingest` orders
 * the steps. Every semantic verdict belongs to `@agentix-e/cortex-core`.
 */

export type {
  AdapterCapabilityRow,
  AdapterEntry,
  AdapterRegistryLike,
  Capability,
  DecodeContext,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  FormatId,
  IngestionPorts,
  KernelBinding,
  KnowledgeCategory,
  NormalisedChunk,
  NormalisedChunkKind,
  PhysicalAnchor,
  ProbeResult,
  Refusal,
  RefusalReason,
  RegistryOutcome,
  ResolvedAdapter,
  SourceBlob,
  SourceConnector,
  SourceHint,
  SourceRef,
  Span,
  TelemetryEvent,
  TelemetrySink,
} from './spi/contracts.js';

export { anchorFor, checkSpanText, sourceHash } from './anchors/anchor.js';
export { codePointLength, sliceCodePoints, splitLines, utf8Text } from './text/codepoints.js';
export { isAbsoluteIri, resolveIriReference } from './text/iri.js';
export { createRegistry } from './registry/registry.js';
export { createBuiltinRegistry } from './registry/builtin.js';
export type { ColumnKind, ColumnProfile, TableCatalog, ValueCount } from './catalog/catalog.js';
export { profileTable } from './catalog/catalog.js';
export { ingest } from './ingest.js';
export type { IngestionBundle, IngestionOutcome } from './ingest.js';
export { declareChunkDocuments } from './assembly/documents.js';
export { compileDeclaredOntology, foldDeclaredQuads } from './assembly/ontology.js';
export { assembleGrounding, termMentions } from './assembly/grounding.js';
export type {
  GroundingAssembly,
  GroundingOutcome,
  GroundingRefusal,
  GroundingStage,
} from './assembly/grounding.js';
export { assembleLearning } from './assembly/learning.js';
export type {
  LearningAssembly,
  LearningConfig,
  LearningOutcome,
  LearningRefusal,
  LearningStage,
} from './assembly/learning.js';
export { assembleConsistency } from './assembly/consistency.js';
export type {
  ConsistencyInput,
  ConsistencyOutcome,
  ConsistencyRefusal,
  EdgeFinding,
  FactFinding,
} from './assembly/consistency.js';
export { diffDeclaredDocuments, materializeDeclaredClosure } from './assembly/closure.js';
export type {
  ClosureAssembly,
  ClosureOptions,
  ClosureOutcome,
  DocumentDiff,
} from './assembly/closure.js';
export { assembleShapeCheck } from './assembly/shapes.js';
export type {
  ShapeCheckAssembly,
  ShapeCheckOptions,
  ShapeCheckOutcome,
  UnreadShapeReading,
} from './assembly/shapes.js';
export {
  admitDeclaredOperation,
  assembleAnswerPlan,
  chooseDeclaredTier,
  compileDeclaredMetric,
} from './assembly/query.js';
export type { AnswerPlanInput } from './assembly/query.js';
export {
  CERTIFICATE_BINDINGS,
  assemblePairedGate,
  assembleProposal,
  certificateBindingsOf,
  decideDeclaredProposal,
  sealCertificate,
  verifyCertificate,
} from './assembly/certificate.js';
export type {
  Certificate,
  CertificateBindingName,
  CertificateBindings,
  CertificateBindingsOutcome,
  CertificateEvidence,
  CertificateProblem,
  CertificateRefusal,
  CertificateVerdict,
  PairedGateOptions,
  PairedGateOutcome,
  ProposalAssembly,
  ProposalInput,
  ProposalPolicy,
} from './assembly/certificate.js';
export { csvAdapter } from './adapters/structured/csv.js';
export { jsonlAdapter } from './adapters/structured/jsonl.js';
export { tsvAdapter } from './adapters/structured/tsv.js';
export { htmlAdapter, visibleText } from './adapters/text/html.js';
export { xmlAdapter } from './adapters/structured/xml.js';
export { emlAdapter } from './adapters/structured/eml.js';
export { docxAdapter } from './adapters/structured/docx.js';
export { xlsxAdapter } from './adapters/structured/xlsx.js';
export { pdfAdapter } from './adapters/structured/pdf.js';
export { parquetAdapter } from './adapters/structured/parquet.js';
export { sqlAdapter } from './adapters/structured/sql.js';
export { trigAdapter, turtleAdapter } from './adapters/structured/turtle.js';
export { nquadsAdapter, ntriplesAdapter } from './adapters/structured/rdf.js';
export { oboAdapter } from './adapters/structured/obo.js';
export { oboGraphsAdapter } from './adapters/structured/obo-graphs.js';
export { owlFunctionalAdapter, owlXmlAdapter } from './adapters/structured/owl.js';
export { codegraphAdapter } from './adapters/structured/codegraph.js';
export { agentTraceAdapter } from './adapters/structured/agent-trace.js';
export { shaclAdapter } from './adapters/structured/shacl.js';
export { skosAdapter } from './adapters/structured/skos.js';
export { r2rmlAdapter } from './adapters/structured/r2rml.js';
export { okfAdapter } from './adapters/text/okf.js';
export { rifAdapter } from './adapters/text/rif.js';
export { readRif, startsRifPresentation, startsRifXml } from './rules/rif.js';
export type {
  RifFormula,
  RifImport,
  RifPair,
  RifPrefix,
  RifRead,
  RifSentence,
  RifTerm,
} from './rules/rif.js';
export { swrlAdapter } from './adapters/structured/swrl.js';
export { looksLikeSwrlRdf, readSwrl, startsSwrlPresentation, startsSwrlXml } from './rules/swrl.js';
export type {
  SwrlAtom,
  SwrlInd,
  SwrlLit,
  SwrlObject,
  SwrlRead,
  SwrlRule,
  SwrlSyntax,
  SwrlVar,
} from './rules/swrl.js';
export { xtmAdapter } from './adapters/structured/xtm.js';
export { looksLikeXtm, readXtm } from './topicmaps/xtm.js';
export type {
  XtmAssociation,
  XtmDocument,
  XtmName,
  XtmOccurrence,
  XtmRef,
  XtmRefKind,
  XtmRole,
  XtmTopic,
  XtmVariant,
  XtmVersion,
} from './topicmaps/xtm.js';
export { clifAdapter } from './adapters/structured/clif.js';
export {
  biopaxAdapter,
  looksLikeBiopaxTurtle,
  looksLikeBiopaxXml,
} from './adapters/structured/biopax.js';
export { readBiopax } from './rdf/biopax.js';
export type { BiopaxEntity, BiopaxModel, BiopaxProperty } from './rdf/biopax.js';
export { looksLikeRuleml, readRuleml, RULEML_LEGACY_NS, RULEML_NS } from './rules/ruleml.js';
export type {
  RulemlBinding,
  RulemlBlock,
  RulemlData,
  RulemlExpr,
  RulemlFormula,
  RulemlInd,
  RulemlPerformative,
  RulemlRead,
  RulemlRecord,
  RulemlRest,
  RulemlSkolem,
  RulemlSlot,
  RulemlTerm,
  RulemlVar,
} from './rules/ruleml.js';
export { rulemlAdapter } from './adapters/structured/ruleml.js';
export { looksLikeWikitext, readWikitext } from './text/wikitext.js';
export type {
  WikitextArgument,
  WikitextLink,
  WikitextRead,
  WikitextSection,
  WikitextTable,
  WikitextTemplate,
} from './text/wikitext.js';
export { wikitextAdapter } from './adapters/text/wikitext.js';
export { categoryOf, isSecretKey, looksLikeDsn, readDsn } from './text/dsn.js';
export type { DsnCategory, DsnForm, DsnParameter, DsnRead, DsnSection } from './text/dsn.js';
export { dsnAdapter } from './adapters/text/dsn.js';
export { looksLikeClif, readClif } from './clauses/common-logic.js';
export type {
  ClifBinding,
  ClifFormula,
  ClifImport,
  ClifModule,
  ClifRead,
  ClifSentence,
  ClifSyntax,
  ClifTerm,
} from './clauses/common-logic.js';
export { rdfxmlAdapter } from './adapters/structured/rdfxml.js';
export { jsonldAdapter, decodeJsonLd } from './adapters/structured/jsonld.js';
export { rdfaAdapter } from './adapters/structured/rdfa.js';
export type { JsonLdDecodeOptions } from './adapters/structured/jsonld.js';
export { srxAdapter } from './adapters/structured/srx.js';
export { srjAdapter } from './adapters/structured/srj.js';
export { sparqlCsvAdapter } from './adapters/structured/sparql-csv.js';
export { sparqlTsvAdapter } from './adapters/structured/sparql-tsv.js';
export { markdownAdapter } from './adapters/text/markdown.js';
export { transcriptAdapter } from './adapters/text/transcript.js';
