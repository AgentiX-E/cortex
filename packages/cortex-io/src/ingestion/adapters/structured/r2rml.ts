/**
 * R2RML adapter: one `symbol` chunk per TriplesMap an R2RML mapping document declares, anchored to
 * the statements that described it.
 *
 * ## What a mapping document carries as knowledge
 *
 * A mapping document states how relational rows become RDF: which logical table a TriplesMap reads
 * (`rr:tableName` or `rr:sqlQuery` with `rr:sqlVersion`), which subject a row produces (a template,
 * column or constant with its `rr:termType`, `rr:language`, `rr:datatype` and `rr:inverseExpression`
 * and the `rr:class` values it belongs to), and which predicates and objects each
 * `rr:predicateObjectMap` adds (including referencing object maps with `rr:parentTriplesMap` and
 * `rr:joinCondition` pairs, and graph maps). Each TriplesMap becomes one chunk whose scalar labels
 * carry the identity and whose nested structures (`logicalTable`, `subject`, `subjectGraphs`,
 * `predicateObjectMaps`) travel as compact JSON with a fixed key order, so the reading is complete
 * without a second grammar and an independent projection compares labels exactly.
 *
 * ## How the format is told apart from plain Turtle
 *
 * `.r2rml.ttl`/`.r2rml` by hint (0.97) or content (0.96): the text binds the R2RML namespace and
 * uses a mapping term (`TriplesMap`, `logicalTable`, `subjectMap`, `predicateObjectMap`) through
 * it, and tokenizes as Turtle without a TriG graph block. Plain Turtle stays with `turtle`; the
 * W3C RDB2RDF test manifests and direct-mapping graphs name the test vocabulary, never these
 * mapping terms, so they stay `turtle`.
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
import { readR2rml, type R2rmlTriplesMap } from '../../rdf/r2rml.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'r2rml';
const VERSION = '1';
const EXTENSIONS = ['.r2rml.ttl', '.r2rml'];
const R2RML_NS = 'http://www.w3.org/ns/r2rml#';
const R2RML_TERMS = ['TriplesMap', 'logicalTable', 'subjectMap', 'predicateObjectMap'];

/** True when the text reads as an R2RML mapping: namespace bound, mapping term used, no graph block. */
function looksLikeR2rml(text: string): boolean {
  if (!text.includes(R2RML_NS)) return false;
  if (outsideTurtleProjection(text)) return false;
  return mentionsVocabularyTerm(text, R2RML_NS, R2RML_TERMS);
}

const detector: FormatDetector = {
  id: 'r2rml-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeR2rml(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.96);
    return mismatch(FORMAT_ID);
  },
};

function mapLabels(map: R2rmlTriplesMap, base: string | undefined): Record<string, string> {
  const labels: Record<string, string> = {
    r2rmlElement: 'triplesMap',
    triplesMapId: map.id,
    logicalTable: JSON.stringify(map.logicalTable),
    subject: JSON.stringify(map.subject),
  };
  if (map.classes.length > 0) labels['subjectClass'] = map.classes.join(', ');
  if (map.graphs.length > 0) labels['subjectGraphs'] = JSON.stringify(map.graphs);
  labels['predicateObjectMaps'] = JSON.stringify(map.predicateObjectMaps);
  if (base !== undefined) labels['r2rmlBase'] = base;
  return labels;
}

function mapChunk(
  map: R2rmlTriplesMap,
  index: number,
  text: string,
  base: string | undefined,
): NormalisedChunk {
  return {
    id: `triplesMap-${index + 1}`,
    kind: 'symbol',
    span: { start: map.start, end: map.end },
    text: sliceCodePoints(text, map.start, map.end),
    labels: mapLabels(map, base),
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'r2rml source has no content')] };
    }
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const read = readTurtle(text, base);
    if (read.tokenFailure !== undefined) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `r2rml: ${read.tokenFailure}`)],
      };
    }
    if (read.empty) {
      return { chunks: [], refusals: [refuse('empty', 'r2rml source has no triples')] };
    }
    const mapping = readR2rml(read.triples, read.base);
    const chunks = mapping.triplesMaps.map((map, index) =>
      mapChunk(map, index, text, mapping.base),
    );
    const refusals: Refusal[] = [
      ...read.failures.map((message) => refuse('decode-failed', `r2rml: ${message}`)),
      ...mapping.failures.map((message) => refuse('decode-failed', `r2rml: ${message}`)),
    ];
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'r2rml source declares no triple maps'));
    }
    return { chunks, refusals };
  },
};

/** The R2RML adapter's entry, as registered in the built-in table. */
export const r2rmlAdapter: AdapterEntry = { detector, decoder };
