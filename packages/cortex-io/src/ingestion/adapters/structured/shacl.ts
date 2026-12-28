/**
 * SHACL adapter: one `symbol` chunk per shape a shapes graph declares, anchored to the statements
 * that declared it.
 *
 * ## What a shapes graph carries as knowledge
 *
 * A SHACL shapes graph states what data must look like: which nodes a shape targets, which path
 * a property shape constrains, and which core constraints apply. Each shape becomes one chunk
 * whose `labels` carry `shaclElement=shape`, `shapeId` (IRI or blank-node label), `shapeKind`
 * (`node`, `property`, `both`) and one label per SHACL predicate stated on the shape, keyed by the
 * predicate's local name (`targetClass`, `path`, `datatype`, `class`, `nodeKind`, `minCount`,
 * `maxCount`, `pattern`, `in`, `node`, `property`, `name`, `message`, `severity`, `deactivated`,
 * ...). List values (`sh:in ( ex:a ex:b )`) are written `( item item )`, literals keep `@language`,
 * and every value list is sorted and deduplicated so the chunk does not depend on statement order.
 *
 * A shapes graph is not a data graph and is not validated here: the chunk is the shape as
 * knowledge. `cortex-core`'s `validateShapes` answers the separate question of whether a data
 * graph conforms, and `cortex-io`'s `assembleShapeCheck` carries its report.
 *
 * ## How the format is told apart from plain Turtle
 *
 * `.shacl.ttl`/`.shacl` by hint (0.97) or content (0.96): the text binds the SHACL namespace and
 * uses a shape declaration term through it, and tokenizes as Turtle without a TriG graph block.
 * Plain Turtle stays with `turtle` and TriG with `trig`. A shapes graph that also names SKOS terms
 * (a shapes graph for SKOS data) is a shapes graph: `shacl` is registered before `skos`, which
 * wins ties between content probes.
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
import { readShacl, type ShaclShape } from '../../rdf/shacl.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'shacl';
const VERSION = '1';
const EXTENSIONS = ['.shacl.ttl', '.shacl'];
const SHACL_NS = 'http://www.w3.org/ns/shacl#';
const SHACL_TERMS = [
  'NodeShape',
  'PropertyShape',
  'targetClass',
  'targetNode',
  'targetObjectsOf',
  'targetSubjectsOf',
  'property',
  'path',
  'inversePath',
  'alternativePath',
  'zeroOrMorePath',
  'oneOrMorePath',
  'zeroOrOnePath',
  'class',
  'datatype',
  'nodeKind',
  'minCount',
  'maxCount',
  'minLength',
  'maxLength',
  'pattern',
  'languageIn',
  'uniqueLang',
  'equals',
  'disjoint',
  'lessThan',
  'lessThanOrEquals',
  'not',
  'and',
  'or',
  'xone',
  'node',
  'qualifiedValueShape',
  'closed',
  'hasValue',
  'in',
  'sparql',
  'severity',
  'deactivated',
  'message',
];

/** True when the text reads as a SHACL shapes graph: namespace bound, term used, no graph block. */
function looksLikeShacl(text: string): boolean {
  if (!text.includes(SHACL_NS)) return false;
  if (outsideTurtleProjection(text)) return false;
  return mentionsVocabularyTerm(text, SHACL_NS, SHACL_TERMS);
}

const detector: FormatDetector = {
  id: 'shacl-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeShacl(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.96);
    return mismatch(FORMAT_ID);
  },
};

function shapeChunk(shape: ShaclShape, index: number, text: string): NormalisedChunk {
  const labels: Record<string, string> = {
    shaclElement: 'shape',
    shapeId: shape.id,
    shapeKind: shape.kind,
  };
  for (const param of shape.params) labels[param.name] = param.values.join(', ');
  return {
    id: `shape-${index + 1}`,
    kind: 'symbol',
    span: { start: shape.start, end: shape.end },
    text: sliceCodePoints(text, shape.start, shape.end),
    labels,
  };
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'shacl source has no content')] };
    }
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const read = readTurtle(text, base);
    if (read.tokenFailure !== undefined) {
      return {
        chunks: [],
        refusals: [refuse('decode-failed', `shacl: ${read.tokenFailure}`)],
      };
    }
    if (read.empty) {
      return { chunks: [], refusals: [refuse('empty', 'shacl source has no triples')] };
    }
    const shapes = readShacl(read.triples);
    const chunks = shapes.map((shape, index) => shapeChunk(shape, index, text));
    const refusals: Refusal[] = read.failures.map((message) =>
      refuse('decode-failed', `shacl: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'shacl source declares no shapes'));
    }
    return { chunks, refusals };
  },
};

/** The SHACL adapter's entry, as registered in the built-in table. */
export const shaclAdapter: AdapterEntry = { detector, decoder };
