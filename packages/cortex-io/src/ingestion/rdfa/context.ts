/**
 * RDFa 1.1 vocabularies and the host languages' initial contexts.
 *
 * The core initial context (`https://www.w3.org/2011/rdfa-context/rdfa-1.1.ttl`) fixes forty-six
 * prefix mappings and three term mappings (`describedby`, `license`, `role`). XHTML+RDFa 1.1
 * adds its twenty-five XHTML vocabulary terms; HTML+RDFa 1.1 adds no mappings of its own (its
 * context file only records a warning about `stylesheet`). The default prefix `:` is fixed by the
 * CURIE syntax to `http://www.w3.org/1999/xhtml/vocab#`, so it is not listed as a mapping.
 */

import type { HostLanguage } from './types.js';

const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const RDF_TYPE = `${RDF_NS}type`;
export const RDF_FIRST = `${RDF_NS}first`;
export const RDF_REST = `${RDF_NS}rest`;
export const RDF_NIL = `${RDF_NS}nil`;
export const RDF_XMLLITERAL = `${RDF_NS}XMLLiteral`;
export const RDF_HTML = `${RDF_NS}HTML`;

export const XSD_NS = 'http://www.w3.org/2001/XMLSchema#';

export const RDFA_NS = 'http://www.w3.org/ns/rdfa#';
export const RDFA_USES_VOCABULARY = `${RDFA_NS}usesVocabulary`;

export const XHV_NS = 'http://www.w3.org/1999/xhtml/vocab#';

/** The core initial context: 46 prefix mappings from `rdfa-1.1.ttl`. */
const CORE_PREFIXES: readonly (readonly [string, string])[] = [
  ['as', 'https://www.w3.org/ns/activitystreams#'],
  ['csvw', 'http://www.w3.org/ns/csvw#'],
  ['dcat', 'http://www.w3.org/ns/dcat#'],
  ['dqv', 'http://www.w3.org/ns/dqv#'],
  ['duv', 'https://www.w3.org/ns/duv#'],
  ['grddl', 'http://www.w3.org/2003/g/data-view#'],
  ['jsonld', 'http://www.w3.org/ns/json-ld#'],
  ['ldp', 'http://www.w3.org/ns/ldp#'],
  ['ma', 'http://www.w3.org/ns/ma-ont#'],
  ['oa', 'http://www.w3.org/ns/oa#'],
  ['odrl', 'http://www.w3.org/ns/odrl/2/'],
  ['org', 'http://www.w3.org/ns/org#'],
  ['owl', 'http://www.w3.org/2002/07/owl#'],
  ['prov', 'http://www.w3.org/ns/prov#'],
  ['qb', 'http://purl.org/linked-data/cube#'],
  ['rdf', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'],
  ['rdfa', 'http://www.w3.org/ns/rdfa#'],
  ['rdfs', 'http://www.w3.org/2000/01/rdf-schema#'],
  ['rif', 'http://www.w3.org/2007/rif#'],
  ['rr', 'http://www.w3.org/ns/r2rml#'],
  ['sd', 'http://www.w3.org/ns/sparql-service-description#'],
  ['skos', 'http://www.w3.org/2004/02/skos/core#'],
  ['skosxl', 'http://www.w3.org/2008/05/skos-xl#'],
  ['ssn', 'http://www.w3.org/ns/ssn/'],
  ['sosa', 'http://www.w3.org/ns/sosa/'],
  ['time', 'http://www.w3.org/2006/time#'],
  ['void', 'http://rdfs.org/ns/void#'],
  ['wdr', 'http://www.w3.org/2007/05/powder#'],
  ['wdrs', 'http://www.w3.org/2007/05/powder-s#'],
  ['xhv', 'http://www.w3.org/1999/xhtml/vocab#'],
  ['xml', 'http://www.w3.org/XML/1998/namespace'],
  ['xsd', 'http://www.w3.org/2001/XMLSchema#'],
  ['cc', 'http://creativecommons.org/ns#'],
  ['ctag', 'http://commontag.org/ns#'],
  ['dc', 'http://purl.org/dc/terms/'],
  ['dcterms', 'http://purl.org/dc/terms/'],
  ['dc11', 'http://purl.org/dc/elements/1.1/'],
  ['foaf', 'http://xmlns.com/foaf/0.1/'],
  ['gr', 'http://purl.org/goodrelations/v1#'],
  ['ical', 'http://www.w3.org/2002/12/cal/icaltzd#'],
  ['og', 'http://ogp.me/ns#'],
  ['rev', 'http://purl.org/stuff/rev#'],
  ['sioc', 'http://rdfs.org/sioc/ns#'],
  ['v', 'http://rdf.data-vocabulary.org/#'],
  ['vcard', 'http://www.w3.org/2006/vcard/ns#'],
  ['schema', 'http://schema.org/'],
];

/** Core initial context term mappings. */
const CORE_TERMS: readonly (readonly [string, string])[] = [
  ['describedby', 'http://www.w3.org/2007/05/powder-s#describedby'],
  ['license', 'http://www.w3.org/1999/xhtml/vocab#license'],
  ['role', 'http://www.w3.org/1999/xhtml/vocab#role'],
];

/** The twenty-five terms XHTML+RDFa 1.1 adds to the core initial context. */
const XHTML_TERMS: readonly (readonly [string, string])[] = [
  ['bookmark', 'http://www.w3.org/1999/xhtml/vocab#bookmark'],
  ['contents', 'http://www.w3.org/1999/xhtml/vocab#contents'],
  ['chapter', 'http://www.w3.org/1999/xhtml/vocab#chapter'],
  ['copyright', 'http://www.w3.org/1999/xhtml/vocab#copyright'],
  ['first', 'http://www.w3.org/1999/xhtml/vocab#first'],
  ['glossary', 'http://www.w3.org/1999/xhtml/vocab#glossary'],
  ['help', 'http://www.w3.org/1999/xhtml/vocab#help'],
  ['icon', 'http://www.w3.org/1999/xhtml/vocab#icon'],
  ['index', 'http://www.w3.org/1999/xhtml/vocab#index'],
  ['last', 'http://www.w3.org/1999/xhtml/vocab#last'],
  ['license', 'http://www.w3.org/1999/xhtml/vocab#license'],
  ['meta', 'http://www.w3.org/1999/xhtml/vocab#meta'],
  ['next', 'http://www.w3.org/1999/xhtml/vocab#next'],
  ['prev', 'http://www.w3.org/1999/xhtml/vocab#prev'],
  ['previous', 'http://www.w3.org/1999/xhtml/vocab#previous'],
  ['section', 'http://www.w3.org/1999/xhtml/vocab#section'],
  ['start', 'http://www.w3.org/1999/xhtml/vocab#start'],
  ['stylesheet', 'http://www.w3.org/1999/xhtml/vocab#stylesheet'],
  ['subsection', 'http://www.w3.org/1999/xhtml/vocab#subsection'],
  ['top', 'http://www.w3.org/1999/xhtml/vocab#top'],
  ['up', 'http://www.w3.org/1999/xhtml/vocab#up'],
  ['p3pv1', 'http://www.w3.org/1999/xhtml/vocab#p3pv1'],
  ['alternate', 'http://www.w3.org/1999/xhtml/vocab#alternate'],
  ['appendix', 'http://www.w3.org/1999/xhtml/vocab#appendix'],
  ['cite', 'http://www.w3.org/1999/xhtml/vocab#cite'],
];

/** The initial prefix mappings for a host language. */
export function initialPrefixes(): Map<string, string> {
  return new Map(CORE_PREFIXES);
}

/** The initial term mappings for a host language: core terms, plus XHTML's for XHTML1. */
export function initialTerms(host: HostLanguage): Map<string, string> {
  const terms = new Map(CORE_TERMS);
  if (host === 'xhtml1') {
    for (const [term, iri] of XHTML_TERMS) terms.set(term, iri);
  }
  return terms;
}
