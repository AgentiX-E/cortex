/**
 * Prefix tables.
 *
 * A prefix is a rendering choice that never changes the graph: every exporter computes the same
 * terms with or without one. The default table covers the vocabularies the ontology layer and the
 * ontology exports actually use; a caller may add or override entries, and an invalid prefix name
 * is refused by name rather than written into a document a parser would reject.
 */

import { OWL, RDF, RDFS, SH, XSD } from '@agentix-e/cortex-core/ontology';
import { ExportError, type PrefixMap } from './model.js';

/** The vocabularies cortex writes without being asked to. */
export const DEFAULT_PREFIXES: PrefixMap = {
  rdf: RDF,
  rdfs: RDFS,
  owl: OWL,
  xsd: XSD,
  sh: SH,
  skos: 'http://www.w3.org/2004/02/skos/core#',
  dcterms: 'http://purl.org/dc/terms/',
  foaf: 'http://xmlns.com/foaf/0.1/',
  schema: 'https://schema.org/',
  obo: 'http://purl.obolibrary.org/obo/',
  oboInOwl: 'http://www.geneontology.org/formats/oboInOwl#',
};

/** A prefix name legal in both Turtle (`PNAME_NS`) and XML (`NCName` as a namespace prefix). */
const PREFIX_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** Validate a caller-supplied prefix map so a bad name fails here, not in a parser downstream. */
export function checkPrefixes(prefixes: PrefixMap | undefined): void {
  if (prefixes === undefined) return;
  for (const [name, namespace] of Object.entries(prefixes)) {
    if (!PREFIX_NAME.test(name)) {
      throw new ExportError('invalid-input', `prefix name "${name}" is not a legal prefix`);
    }
    if (namespace.length === 0) {
      throw new ExportError('invalid-input', `prefix "${name}" has an empty namespace`);
    }
  }
}

/** Defaults with the caller's entries laid over them, after validating the caller's. */
export function mergePrefixes(extra: PrefixMap | undefined): PrefixMap {
  checkPrefixes(extra);
  return extra === undefined ? DEFAULT_PREFIXES : { ...DEFAULT_PREFIXES, ...extra };
}
