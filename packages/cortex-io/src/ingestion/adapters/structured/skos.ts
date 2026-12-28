/**
 * SKOS adapter: one `block` chunk per concept scheme, one `symbol` chunk per collection and one
 * `symbol` chunk per concept, each anchored to the statements that described it.
 *
 * ## What a SKOS document carries as knowledge
 *
 * A SKOS vocabulary is a thesaurus in RDF: a scheme, its concepts, their labels and definitions,
 * the broader/narrower hierarchy and associative and cross-vocabulary links. The knowledge unit a
 * reader looks for is the concept — one definition with all its labels, not one chunk per triple —
 * so each concept becomes one chunk whose `labels` carry its identity (`conceptIri`), every
 * literal field (`prefLabel`, `altLabel`, `hiddenLabel`, `definition`, `scopeNote`, `notation`)
 * and every relation (`broader`, `narrower`, `related`, `exactMatch`, `closeMatch`, `broadMatch`,
 * `narrowMatch`, `relatedMatch`, `inScheme`, `topConceptOf`, `memberOf`, `deprecated`). Label keys
 * are the SKOS term names, so a reader of a chunk can look the key up in the SKOS Reference
 * without a translation table. Multi-valued labels are sorted, deduplicated, joined with `, `, and
 * literals keep their language as `text@language`.
 *
 * ## Anchoring
 *
 * Each chunk's `span` covers the code points from the first to the last statement about its
 * subject, and `text` is that slice (`sliceCodePoints`), so evidence is re-readable. A scheme
 * chunk is a `block` (it introduces the vocabulary); concepts and collections are `symbol`s.
 *
 * ## How the format is told apart from plain Turtle
 *
 * `.skos.ttl`/`.skos` by hint (0.97) or content (0.96): the text binds the SKOS namespace to a
 * prefix and uses a SKOS term through it, and tokenizes as Turtle without a TriG graph block.
 * Plain Turtle that never uses SKOS terms stays with `turtle`; a TriG document stays with `trig`;
 * a SHACL shapes graph that names `skos:Concept` as a target class is claimed by `shacl`, which
 * is registered before `skos` at the same content confidence.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  Refusal,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { isAbsoluteIri } from '../../text/iri.js';
import { mentionsVocabularyTerm, outsideTurtleProjection } from '../../rdf/vocabulary.js';
import { readTurtle } from '../../rdf/turtle.js';
import {
  readSkos,
  type SkosCollection,
  type SkosConcept,
  type SkosLiteralValue,
  type SkosScheme,
} from '../../rdf/skos.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'skos';
const VERSION = '1';
const EXTENSIONS = ['.skos.ttl', '.skos'];
const SKOS_NS = 'http://www.w3.org/2004/02/skos/core#';
const SKOS_TERMS = [
  'ConceptScheme',
  'Concept',
  'prefLabel',
  'altLabel',
  'inScheme',
  'broader',
  'narrower',
  'related',
  'topConceptOf',
  'hasTopConcept',
];

/** True when the text reads as a SKOS Turtle document: namespace bound, term used, no graph block. */
function looksLikeSkos(text: string): boolean {
  if (!text.includes(SKOS_NS)) return false;
  if (outsideTurtleProjection(text)) return false;
  return mentionsVocabularyTerm(text, SKOS_NS, SKOS_TERMS);
}

const detector: FormatDetector = {
  id: 'skos-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeSkos(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.96);
    return mismatch(FORMAT_ID);
  },
};

type LiteralField =
  'prefLabels' | 'altLabels' | 'hiddenLabels' | 'definitions' | 'scopeNotes' | 'notations';

type RelationField =
  | 'broader'
  | 'narrower'
  | 'related'
  | 'exactMatch'
  | 'closeMatch'
  | 'broadMatch'
  | 'narrowMatch'
  | 'relatedMatch'
  | 'inScheme'
  | 'topConceptOf'
  | 'memberOf';

/** Literal fields of a concept, in the SKOS term name each label key carries. */
const CONCEPT_LITERAL_LABELS: readonly (readonly [LiteralField, string])[] = [
  ['prefLabels', 'prefLabel'],
  ['altLabels', 'altLabel'],
  ['hiddenLabels', 'hiddenLabel'],
  ['definitions', 'definition'],
  ['scopeNotes', 'scopeNote'],
  ['notations', 'notation'],
];

/** Relation fields of a concept, in the SKOS term name each label key carries. */
const CONCEPT_RELATION_LABELS: readonly (readonly [RelationField, string])[] = [
  ['broader', 'broader'],
  ['narrower', 'narrower'],
  ['related', 'related'],
  ['exactMatch', 'exactMatch'],
  ['closeMatch', 'closeMatch'],
  ['broadMatch', 'broadMatch'],
  ['narrowMatch', 'narrowMatch'],
  ['relatedMatch', 'relatedMatch'],
  ['inScheme', 'inScheme'],
  ['topConceptOf', 'topConceptOf'],
  ['memberOf', 'memberOf'],
];

function literalLabel(values: readonly SkosLiteralValue[]): string {
  return values
    .map((value) => (value.language === undefined ? value.text : `${value.text}@${value.language}`))
    .join(', ');
}

function anchoredChunk(
  id: string,
  kind: NormalisedChunk['kind'],
  text: string,
  start: number,
  end: number,
  labels: Record<string, string>,
): NormalisedChunk {
  return { id, kind, span: { start, end }, text: sliceCodePoints(text, start, end), labels };
}

function schemeChunk(scheme: SkosScheme, index: number, text: string): NormalisedChunk {
  const labels: Record<string, string> = { skosElement: 'scheme', schemeIri: scheme.iri };
  if (scheme.titles.length > 0) labels['title'] = literalLabel(scheme.titles);
  if (scheme.descriptions.length > 0) labels['description'] = literalLabel(scheme.descriptions);
  if (scheme.topConcepts.length > 0) labels['topConcept'] = scheme.topConcepts.join(', ');
  labels['conceptCount'] = String(scheme.conceptCount);
  return anchoredChunk(`scheme-${index + 1}`, 'block', text, scheme.start, scheme.end, labels);
}

function collectionChunk(collection: SkosCollection, index: number, text: string): NormalisedChunk {
  const labels: Record<string, string> = {
    skosElement: 'collection',
    collectionIri: collection.iri,
  };
  if (collection.prefLabels.length > 0) labels['prefLabel'] = literalLabel(collection.prefLabels);
  if (collection.members.length > 0) labels['member'] = collection.members.join(', ');
  if (collection.ordered) labels['ordered'] = 'true';
  return anchoredChunk(
    `collection-${index + 1}`,
    'symbol',
    text,
    collection.start,
    collection.end,
    labels,
  );
}

function conceptChunk(concept: SkosConcept, index: number, text: string): NormalisedChunk {
  const labels: Record<string, string> = { skosElement: 'concept', conceptIri: concept.iri };
  for (const [field, key] of CONCEPT_LITERAL_LABELS) {
    const joined = literalLabel(concept[field]);
    if (joined !== '') labels[key] = joined;
  }
  for (const [field, key] of CONCEPT_RELATION_LABELS) {
    if (concept[field].length > 0) labels[key] = concept[field].join(', ');
  }
  if (concept.deprecated) labels['deprecated'] = 'true';
  return anchoredChunk(`concept-${index + 1}`, 'symbol', text, concept.start, concept.end, labels);
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'skos source has no content')] };
    }
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const read = readTurtle(text, base);
    if (read.tokenFailure !== undefined) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `skos: ${read.tokenFailure}`)],
      };
    }
    if (read.empty) {
      return { chunks: [], refusals: [refuse('empty', 'skos source has no triples')] };
    }
    const vocabulary = readSkos(read.triples);
    const units: { readonly start: number; readonly chunk: NormalisedChunk }[] = [
      ...vocabulary.schemes.map((scheme, index) => ({
        start: scheme.start,
        chunk: schemeChunk(scheme, index, text),
      })),
      ...vocabulary.collections.map((collection, index) => ({
        start: collection.start,
        chunk: collectionChunk(collection, index, text),
      })),
      ...vocabulary.concepts.map((concept, index) => ({
        start: concept.start,
        chunk: conceptChunk(concept, index, text),
      })),
    ];
    units.sort((a, b) => a.start - b.start);
    const chunks = units.map((unit) => unit.chunk);
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `skos: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'skos source has no concept schemes, concepts or collections'));
    }
    return { chunks, refusals };
  },
};

/** The SKOS adapter's entry, as registered in the built-in table. */
export const skosAdapter: AdapterEntry = { detector, decoder };
