/**
 * JSON-LD 1.1 adapter: expands a JSON-LD document and emits one `symbol` chunk per RDF quad,
 * anchored to the JSON member that stated it and labelled with the subject, predicate and object.
 *
 * ## What a JSON-LD document carries as knowledge
 *
 * A JSON-LD document is a JSON tree that a context turns into triples: `@context` maps short terms
 * to IRIs, `@id` and `@type` name nodes and classes, `@value` / `@language` / `@type` describe
 * literals, `@list` and `@reverse` describe collections and inverse edges, and `@graph` /
 * `@included` nest statements. The knowledge unit is the quad: each one becomes a `symbol` chunk
 * whose `labels` carry the resolved subject, predicate and object (with `objectKind`,
 * `objectDatatype` and `objectLanguage` when they apply) and whose `span` is the JSON member that
 * stated it.
 *
 * ## What the reader covers
 *
 * The full JSON-LD 1.1 processing pipeline: context processing (including remote contexts supplied
 * by the host, `@import`, `@protected`, scoped contexts and all container mappings), expansion,
 * node-map generation and RDF desugaring (lists via `rdf:first` / `rdf:rest`, language-tagged and
 * direction-tagged literals, `@json` literals canonicalised with RFC 8785, generalised RDF when
 * asked). A positioned RFC 8259 reader keeps the offset of every JSON value, because `JSON.parse`
 * forgets where a value came from.
 *
 * ## What is refused by name instead of guessed
 *
 * The specification's own error codes — `invalid term definition`, `invalid IRI mapping`,
 * `list of lists`, `loading remote context failed`, `invalid @nest value` and the rest — are
 * `decode-failed` refusals named `jsonld: <code>: …`, so a caller learns which rule refused the
 * document rather than receiving a truncated graph. Malformed JSON is refused with its offset.
 * RDF semantics — blank node identity across documents, entailment — are left to `cortex-core`.
 */

import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
  SourceBlob,
} from '../../spi/contracts.js';
import { sliceCodePoints, utf8Text } from '../../text/codepoints.js';
import { isAbsoluteIri } from '../../text/iri.js';
import { parseJsonDocument, type JsonNode, type JsonSyntaxError } from '../../text/json.js';
import { codePointIndex } from '../../text/markup.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';
import type { Runtime } from '../../jsonld/context.js';
import { expandDocument, type ExpandState } from '../../jsonld/expand.js';
import { toRdfQuads, type RdfQuad } from '../../jsonld/tordf.js';
import {
  hasOwn,
  isJsonObject,
  type JsonArray,
  type JsonLdFailure,
  type JsonLdMode,
  type JsonObject,
  type JsonValue,
  type SpanRange,
} from '../../jsonld/types.js';

const FORMAT_ID = 'jsonld';
const VERSION = '1';
const EXTENSIONS = ['.jsonld', '.json-ld'];

/** How a host may tune one JSON-LD decode: base, mode, injected contexts and RDF projection. */
export type JsonLdDecodeOptions = {
  readonly base?: string;
  readonly processingMode?: JsonLdMode;
  readonly documents?: Readonly<Record<string, string>>;
  readonly expandContext?: JsonValue;
  readonly rdfDirection?: 'i18n-datatype' | 'compound-literal';
  readonly produceGeneralizedRdf?: boolean;
};

type SpanMaps = {
  readonly spans: WeakMap<object, SpanRange>;
  readonly members: WeakMap<object, ReadonlyMap<string, SpanRange>>;
};

/**
 * Turn a positioned JSON tree into plain JSON values while recording the span of every object,
 * array and object member. Primitive spans are not recorded because every expanded literal is
 * carried by the object or member that stated it.
 */
function convertNode(node: JsonNode, maps: SpanMaps): JsonValue {
  switch (node.kind) {
    case 'object': {
      const object: JsonObject = {};
      const memberSpans = new Map<string, SpanRange>();
      for (const member of node.members) {
        object[member.key] = convertNode(member.value, maps);
        memberSpans.set(member.key, { start: member.keyStart, end: member.value.end });
      }
      maps.spans.set(object, { start: node.start, end: node.end });
      maps.members.set(object, memberSpans);
      return object;
    }
    case 'array': {
      const array: JsonArray = node.items.map((item) => convertNode(item, maps));
      maps.spans.set(array, { start: node.start, end: node.end });
      return array;
    }
    case 'string':
    case 'number':
    case 'boolean':
      return node.value;
    case 'null':
      return null;
  }
}

/** The labels one quad carries: its three terms plus the object's kind, datatype and language. */
function labelsOf(quad: RdfQuad): Record<string, string> {
  const labels: Record<string, string> = {
    subject: quad.subject,
    predicate: quad.predicate,
    object: quad.object.value,
    objectKind: quad.object.kind,
  };
  if (quad.object.kind === 'literal') {
    if (quad.object.language !== undefined) {
      labels.objectLanguage = quad.object.language;
    } else {
      labels.objectDatatype = quad.object.datatype;
    }
  }
  if (quad.graph !== undefined) labels.graph = quad.graph;
  return labels;
}

function looksLikeJsonLd(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
  return /"(?:@context|@id|@type|@value|@language|@list|@set|@graph|@included|@reverse|@vocab|@base)"/.test(
    trimmed,
  );
}

const detector: FormatDetector = {
  id: 'jsonld-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeJsonLd(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob) {
    return decodeJsonLd(blob);
  },
};

/**
 * Decode one JSON-LD document with host-supplied options.
 *
 * The plain `Decoder` surface carries no options, so this entry exists for hosts that need to name
 * a base IRI, inject remote context documents, select a processing mode or ask for generalised
 * RDF. The decoder registered in the built-in table calls it with the defaults.
 */
export function decodeJsonLd(blob: SourceBlob, options: JsonLdDecodeOptions = {}): DecodeOutcome {
  const text = utf8Text(blob.bytes);
  if (text.trim() === '') {
    return { chunks: [], refusals: [refuse('empty', 'jsonld source has no content')] };
  }
  let root: JsonNode;
  try {
    root = parseJsonDocument(text);
  } catch (error) {
    return {
      chunks: [],
      refusals: [
        refuse('decode-failed', `jsonld: invalid JSON: ${(error as JsonSyntaxError).message}`),
      ],
    };
  }
  const spans: WeakMap<object, SpanRange> = new WeakMap();
  const members: WeakMap<object, ReadonlyMap<string, SpanRange>> = new WeakMap();
  const document = convertNode(root, { spans, members });
  let expandContext = options.expandContext;
  if (isJsonObject(expandContext) && hasOwn(expandContext, '@context')) {
    expandContext = expandContext['@context'] ?? null;
  }
  const runtime: Runtime = {
    documentBase: options.base ?? (isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined),
    initialMode: options.processingMode ?? 'json-ld-1.1',
    documents: options.documents ?? {},
    parsedDocuments: new Map(),
    resolvedContexts: new Map(),
  };
  const state: ExpandState = { runtime, spans, members };
  const rootSpan: SpanRange = { start: root.start, end: root.end };
  let quads: RdfQuad[];
  try {
    const expanded = expandDocument(state, document, rootSpan, expandContext);
    quads = toRdfQuads(expanded, spans, rootSpan, {
      rdfDirection: options.rdfDirection,
      generalizedRdf: options.produceGeneralizedRdf ?? false,
    });
  } catch (error) {
    const failure = error as JsonLdFailure;
    return {
      chunks: [],
      refusals: [refuse('decode-failed', `jsonld: ${failure.code}: ${failure.message}`)],
    };
  }
  if (quads.length === 0) {
    return { chunks: [], refusals: [refuse('empty', 'jsonld source has no triples')] };
  }
  const cpAt = codePointIndex(text);
  const last = cpAt.length - 1;
  const chunks: NormalisedChunk[] = quads.map((quad, index) => {
    const start = cpAt[Math.min(quad.span.start, last)] as number;
    const end = cpAt[Math.min(quad.span.end, last)] as number;
    return {
      id: `triple-${index + 1}`,
      kind: 'symbol',
      span: { start, end },
      text: sliceCodePoints(text, start, end),
      labels: labelsOf(quad),
    };
  });
  return { chunks, refusals: [] };
}

/** The jsonld adapter's entry, as registered in the built-in table. */
export const jsonldAdapter: AdapterEntry = { detector, decoder };
