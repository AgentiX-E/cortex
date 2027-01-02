/**
 * The format catalog: one row per export format, the single place media types, extensions, input
 * kinds, variants and descriptions are declared.
 *
 * `export.ts` builds the registry from these rows and `negotiate.ts` filters them, so a format that
 * gains a variant or a profile is edited in one place and the negotiation cannot drift away from
 * what the renderer accepts.
 */

import { EXPORT_FORMATS, type ExportFormat, type ExportFormatInfo } from './model.js';

export const EXPORT_CATALOG: Readonly<Record<ExportFormat, ExportFormatInfo>> = {
  turtle: {
    format: 'turtle',
    mediaType: 'text/turtle',
    extension: 'ttl',
    inputKinds: ['graph'],
    variants: ['compact', 'full'],
    description:
      'RDF 1.1 Turtle with prefix compaction and literal shorthand; RDF 1.2 triple terms and directional strings are written with an @version header.',
  },
  ntriples: {
    format: 'ntriples',
    mediaType: 'application/n-triples',
    extension: 'nt',
    inputKinds: ['graph'],
    variants: ['standard', 'canonical'],
    description:
      'N-Triples, one triple per line, with RDF 1.2 triple terms and directional strings under a VERSION line; the canonical variant writes the W3C RDF 1.2 canonical form (no VERSION, xsd:string omitted, lower-case tags, canonical escapes).',
  },
  nquads: {
    format: 'nquads',
    mediaType: 'application/n-quads',
    extension: 'nq',
    inputKinds: ['graph'],
    variants: ['standard', 'canonical'],
    description:
      'N-Quads, one quad per line with the graph name last, with RDF 1.2 terms under a VERSION line; the canonical variant writes the W3C RDF 1.2 canonical form (no VERSION, xsd:string omitted, lower-case tags, canonical escapes).',
  },
  trig: {
    format: 'trig',
    mediaType: 'application/trig',
    extension: 'trig',
    inputKinds: ['graph'],
    variants: ['compact', 'full'],
    description:
      'TriG: a default graph block plus one block per named graph, with RDF 1.2 terms under an @version header.',
  },
  rdfxml: {
    format: 'rdfxml',
    mediaType: 'application/rdf+xml',
    extension: 'rdf',
    inputKinds: ['graph'],
    variants: ['standard'],
    description: 'RDF 1.1 XML syntax with striped node elements.',
  },
  jsonld: {
    format: 'jsonld',
    mediaType: 'application/ld+json',
    extension: 'jsonld',
    inputKinds: ['graph'],
    variants: ['expanded'],
    description: 'JSON-LD 1.1 expanded form, with named graphs under @graph.',
  },
  'owl-functional': {
    format: 'owl-functional',
    mediaType: 'text/owl-functional',
    extension: 'ofn',
    inputKinds: ['graph'],
    variants: ['standard'],
    description: 'OWL 2 Functional-Style Syntax over the OWL axioms found in the graph.',
  },
  'owl-xml': {
    format: 'owl-xml',
    mediaType: 'application/owl+xml',
    extension: 'owl',
    inputKinds: ['graph'],
    variants: ['standard'],
    description: 'OWL 2 XML Serialization over the OWL axioms found in the graph.',
  },
  manchester: {
    format: 'manchester',
    mediaType: 'text/owl-manchester',
    extension: 'omn',
    inputKinds: ['graph'],
    variants: ['standard'],
    description: 'OWL 2 Manchester Syntax over the OWL axioms found in the graph.',
  },
  skos: {
    format: 'skos',
    mediaType: 'text/turtle',
    profile: 'http://www.w3.org/2004/02/skos/core#',
    extension: 'ttl',
    inputKinds: ['skos'],
    variants: ['standard'],
    description: 'SKOS concept scheme serialised as Turtle.',
  },
  shacl: {
    format: 'shacl',
    mediaType: 'text/turtle',
    profile: 'http://www.w3.org/ns/shacl#',
    extension: 'ttl',
    inputKinds: ['shacl'],
    variants: ['standard'],
    description: 'SHACL node shapes serialised as Turtle.',
  },
  'sparql-json': {
    format: 'sparql-json',
    mediaType: 'application/sparql-results+json',
    extension: 'srj',
    inputKinds: ['select', 'ask'],
    variants: ['standard'],
    description: 'SPARQL 1.1 Query Results JSON for SELECT and ASK.',
  },
  'sparql-xml': {
    format: 'sparql-xml',
    mediaType: 'application/sparql-results+xml',
    extension: 'srx',
    inputKinds: ['select', 'ask'],
    variants: ['standard'],
    description: 'SPARQL Query Results XML for SELECT and ASK.',
  },
  'sparql-csv': {
    format: 'sparql-csv',
    mediaType: 'text/csv',
    extension: 'csv',
    inputKinds: ['select'],
    variants: ['standard'],
    description: 'SPARQL 1.1 Query Results CSV (lossy: terms are printed without their kind).',
  },
  'sparql-tsv': {
    format: 'sparql-tsv',
    mediaType: 'text/tab-separated-values',
    extension: 'tsv',
    inputKinds: ['select'],
    variants: ['standard'],
    description: 'SPARQL 1.1 Query Results TSV with Turtle term syntax.',
  },
  csv: {
    format: 'csv',
    mediaType: 'text/csv',
    extension: 'csv',
    inputKinds: ['table'],
    variants: ['standard'],
    description: 'RFC 4180 CSV table with CRLF line endings.',
  },
  tsv: {
    format: 'tsv',
    mediaType: 'text/tab-separated-values',
    extension: 'tsv',
    inputKinds: ['table'],
    variants: ['standard'],
    description: 'Tab-separated table with escaped cell content.',
  },
  okf: {
    format: 'okf',
    mediaType: 'text/markdown',
    extension: 'md',
    inputKinds: ['okf'],
    variants: ['standard'],
    description: 'Open Knowledge Format v0.3 bundle: index.md, one Markdown file per concept.',
  },
  obo: {
    format: 'obo',
    mediaType: 'text/obo',
    extension: 'obo',
    inputKinds: ['obo'],
    variants: ['standard'],
    description: 'OBO Flat File Format 1.4 with Term and Typedef frames.',
  },
  'obo-graphs-json': {
    format: 'obo-graphs-json',
    mediaType: 'application/json',
    extension: 'json',
    inputKinds: ['obo'],
    variants: ['standard'],
    description: 'OBO Graphs basic JSON: one graph with nodes, edges and basic property values.',
  },
  'obo-graphs-yaml': {
    format: 'obo-graphs-yaml',
    mediaType: 'application/yaml',
    extension: 'yaml',
    inputKinds: ['obo'],
    variants: ['standard'],
    description: 'OBO Graphs basic YAML: the JSON value tree rendered as block-style YAML.',
  },
};

/** The catalog in `EXPORT_FORMATS` order; negotiation's final tie-break is this order. */
export const EXPORT_CATALOG_ROWS: readonly ExportFormatInfo[] = EXPORT_FORMATS.map(
  (format) => EXPORT_CATALOG[format],
);
