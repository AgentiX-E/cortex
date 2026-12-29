/**
 * BioPAX adapter: one `symbol` chunk per BioPAX entity, anchored to the statements that described
 * it and labelled with its class list and property values.
 *
 * ## What a BioPAX document carries as knowledge
 *
 * BioPAX (Biological Pathway Exchange) is an OWL DL ontology serialised as RDF/XML (and, in
 * practice, Turtle). A pathway document is a graph of entities — pathways, conversions,
 * interactions, physical entities, references, xrefs — typed by BioPAX classes and joined by
 * BioPAX properties. The knowledge unit a reader looks for is the entity: one chunk per resource
 * typed by a BioPAX class, carrying `biopaxClass` (the canonical Level 3 class names, comma
 * joined), `biopaxIri`, `biopaxLevel` and one label per property, keyed by the property's
 * canonical name and holding its sorted, comma-joined values. A literal keeps its language as
 * `text@language`; a resource is carried by its resolved IRI or blank-node label.
 *
 * ## How the two serialisations are read
 *
 * XML input (the format BioPAX specifies) is read through the same RDF/XML evaluator the `rdfxml`
 * adapter uses, and Turtle input through the same Turtle reader `turtle` uses; both feed one
 * projection (`rdf/biopax.ts`), so the chunks do not depend on the serialisation. Level 2 terms
 * are renamed to their Level 3 counterparts through Paxtools' published mapping tables; a Level 2
 * `catalysisDirection` literal is renamed from its `PHYSIOL-*`/`IRREVERSIBLE-*` spelling too.
 * Level 1 is not claimed.
 *
 * ## Anchoring and relative IRIs
 *
 * Each chunk's span covers every statement about its subject and `text` is that slice
 * (`sliceCodePoints`), so evidence is re-readable. RDF/XML offsets are code-unit offsets and are
 * converted to code points before slicing. RDF/XML requires a base IRI for relative identifiers:
 * when the source URI is not absolute (a portal upload), relative IRIs resolve against the fixed
 * synthetic base `https://cortex-e.invalid/biopax/document`, so decoding is deterministic and
 * independent of the upload name.
 *
 * ## How the format is told apart
 *
 * `.biopax.owl`, `.biopax.rdf`, `.biopax.ttl` and `.bp.owl` by hint (0.97). By content (0.96), an
 * XML document must bind a prefix to the Level 2/3 BioPAX namespace and use a BioPAX class as a
 * prefixed element; a Turtle document must bind the namespace and use a BioPAX class term. Plain
 * RDF/XML (including OWL ontologies that only import BioPAX), plain Turtle, TriG, JSON and XML
 * containers with BioPAX text inside comments or strings are not claimed. The content confidence
 * sits above the `.owl`/`.rdf`/`.ttl` hint confidence of the generic RDF readers, so a BioPAX file
 * keeps its own adapter even when its name says `.owl`.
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
import { codePointIndex } from '../../text/markup.js';
import { mentionsVocabularyTerm, outsideTurtleProjection } from '../../rdf/vocabulary.js';
import { readTurtle, type ParsedTriple } from '../../rdf/turtle.js';
import {
  BIOPAX_LEVEL2_CLASSES,
  BIOPAX_LEVEL2_NS,
  BIOPAX_LEVEL3_CLASSES,
  BIOPAX_LEVEL3_NS,
  readBiopax,
  type BiopaxEntity,
} from '../../rdf/biopax.js';
import { readRdfXmlTriples } from './rdfxml.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'biopax';
const VERSION = '1';
const EXTENSIONS = ['.biopax.owl', '.biopax.rdf', '.biopax.ttl', '.bp.owl'];
const DOCUMENT_BASE = 'https://cortex-e.invalid/biopax/document';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const LEVEL3_TAGS = BIOPAX_LEVEL3_CLASSES.join('|');
const LEVEL2_TAGS = BIOPAX_LEVEL2_CLASSES.join('|');

/** True when `text` binds a prefix to `namespace` and uses one of `tags` as a prefixed element. */
function usesBoundTag(text: string, namespace: string, tags: string): boolean {
  const binding = new RegExp(
    `xmlns:([A-Za-z_][\\w.-]*)\\s*=\\s*["']${escapeRegExp(namespace)}["']`,
    'g',
  );
  for (const match of text.matchAll(binding)) {
    const prefix = escapeRegExp(match[1] as string);
    if (new RegExp(`<${prefix}:(?:${tags})[\\s/>]`).test(text)) return true;
  }
  return false;
}

/** True when the text is an RDF/XML document using a BioPAX class element. */
export function looksLikeBiopaxXml(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<')) return false;
  return (
    usesBoundTag(trimmed, BIOPAX_LEVEL3_NS, LEVEL3_TAGS) ||
    usesBoundTag(trimmed, BIOPAX_LEVEL2_NS, LEVEL2_TAGS)
  );
}

/** True when the text is a Turtle document using a BioPAX class term. */
export function looksLikeBiopaxTurtle(text: string): boolean {
  if (outsideTurtleProjection(text)) return false;
  return (
    mentionsVocabularyTerm(text, BIOPAX_LEVEL3_NS, BIOPAX_LEVEL3_CLASSES) ||
    mentionsVocabularyTerm(text, BIOPAX_LEVEL2_NS, BIOPAX_LEVEL2_CLASSES)
  );
}

const detector: FormatDetector = {
  id: 'biopax-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    const text = utf8Text(bytes);
    if (looksLikeBiopaxXml(text) || looksLikeBiopaxTurtle(text)) {
      return accept(FORMAT_ID, VERSION, 0.96);
    }
    return mismatch(FORMAT_ID);
  },
};

function labelsOf(entity: BiopaxEntity): Record<string, string> {
  const labels: Record<string, string> = {
    biopaxElement: 'entity',
    biopaxClass: entity.classes.join(', '),
    biopaxIri: entity.subject,
    biopaxLevel: String(entity.level),
  };
  for (const property of entity.properties) {
    labels[property.term] = property.values.join(', ');
  }
  return labels;
}

function documentBase(uri: string): string {
  return isAbsoluteIri(uri) ? uri : DOCUMENT_BASE;
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    if (text.trim() === '') {
      return { chunks: [], refusals: [refuse('empty', 'biopax source has no content')] };
    }
    const base = documentBase(blob.ref.uri);
    let triples: readonly ParsedTriple[];
    let failures: readonly string[] = [];
    if (text.trimStart().startsWith('<')) {
      try {
        const cpAt = codePointIndex(text);
        triples = readRdfXmlTriples(text, base).map((triple) => ({
          ...triple,
          spanStart: cpAt[triple.spanStart] as number,
          spanEnd: cpAt[triple.spanEnd] as number,
        }));
      } catch (error) {
        return {
          chunks: [],
          refusals: [refuse('decode-failed', `biopax: ${(error as Error).message}`)],
        };
      }
      if (triples.length === 0) {
        return { chunks: [], refusals: [refuse('empty', 'biopax source has no triples')] };
      }
    } else {
      const read = readTurtle(text, base);
      if (read.tokenFailure !== undefined) {
        return {
          chunks: [],
          refusals: [refuse('decode-failed', `biopax: ${read.tokenFailure}`)],
        };
      }
      if (read.empty) {
        return { chunks: [], refusals: [refuse('empty', 'biopax source has no triples')] };
      }
      triples = read.triples;
      failures = read.failures;
    }
    const model = readBiopax(triples);
    const chunks: NormalisedChunk[] = model.entities.map((entity, index) => ({
      id: `entity-${index + 1}`,
      kind: 'symbol',
      span: { start: entity.start, end: entity.end },
      text: sliceCodePoints(text, entity.start, entity.end),
      labels: labelsOf(entity),
    }));
    const refusals: Refusal[] = failures.map((message) =>
      refuse('decode-failed', `biopax: ${message}`),
    );
    if (chunks.length === 0 && refusals.length === 0) {
      refusals.push(refuse('empty', 'biopax source has no BioPAX entities'));
    }
    return { chunks, refusals };
  },
};

/** The BioPAX adapter's entry, as registered in the built-in table. */
export const biopaxAdapter: AdapterEntry = { detector, decoder };
