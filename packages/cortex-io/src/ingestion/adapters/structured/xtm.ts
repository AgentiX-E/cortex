/**
 * XTM adapter: one `block` chunk for the `topicMap` document element, one `symbol` chunk per
 * topic and one `symbol` chunk per association, each anchored to the element that stated it.
 *
 * ## What an XTM document carries as knowledge
 *
 * XTM (ISO/IEC 13250-3) serialises a topic map: topics with their identities, types, names
 * (`value`, optional type and scope, variants), occurrences (`value`, datatype, type, scope) and
 * associations with typed roles played by topics. The knowledge unit a reader looks for is the
 * topic and the association, so each becomes one chunk whose labels carry the resolved references
 * and the nested names, variants, occurrences and roles as compact JSON (`XtmRef`, `XtmName`,
 * `XtmOccurrence`, `XtmRole` in `topicmaps/xtm.ts`). The document chunk carries the XTM version,
 * the topic map's own item identifiers and its `mergeMap` hrefs.
 *
 * ## How the format is told apart
 *
 * `.xtm` by hint (0.97), or by content (0.96): the text declares the XTM 2.x namespace
 * (`http://www.topicmaps.org/xtm/`, quoted as a whole so the XTM 1.0 namespace differs) and names
 * a `topicMap` element. A generic XML document and the XTM 1.0 syntax stay theirs.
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
import {
  looksLikeXtm,
  readXtm,
  type XtmAssociation,
  type XtmDocument,
  type XtmTopic,
} from '../../topicmaps/xtm.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'xtm';
const VERSION = '1';
const EXTENSIONS = ['.xtm'];

const detector: FormatDetector = {
  id: 'xtm-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.97);
    if (looksLikeXtm(utf8Text(bytes))) return accept(FORMAT_ID, VERSION, 0.96);
    return mismatch(FORMAT_ID);
  },
};

type DocumentRead = Extract<XtmDocument, { status: 'document' }>;

function documentLabels(read: DocumentRead): Record<string, string> {
  const labels: Record<string, string> = {
    xtmElement: 'topicMap',
    xtmVersion: read.version,
  };
  if (read.itemIdentities.length > 0)
    labels['xtmItemIdentities'] = JSON.stringify(read.itemIdentities);
  if (read.mergeMaps.length > 0) labels['xtmMergeMaps'] = JSON.stringify(read.mergeMaps);
  return labels;
}

function topicLabels(topic: XtmTopic): Record<string, string> {
  const labels: Record<string, string> = {
    xtmElement: 'topic',
    xtmIndex: String(topic.ordinal),
  };
  if (topic.id !== undefined) labels['xtmId'] = topic.id;
  if (topic.itemIdentities.length > 0)
    labels['xtmItemIdentities'] = JSON.stringify(topic.itemIdentities);
  if (topic.subjectIdentifiers.length > 0) {
    labels['xtmSubjectIdentifiers'] = JSON.stringify(topic.subjectIdentifiers);
  }
  if (topic.subjectLocators.length > 0) {
    labels['xtmSubjectLocators'] = JSON.stringify(topic.subjectLocators);
  }
  if (topic.types.length > 0) labels['xtmTypes'] = JSON.stringify(topic.types);
  if (topic.names.length > 0) labels['xtmNames'] = JSON.stringify(topic.names);
  if (topic.occurrences.length > 0) labels['xtmOccurrences'] = JSON.stringify(topic.occurrences);
  return labels;
}

function associationLabels(association: XtmAssociation): Record<string, string> {
  const labels: Record<string, string> = {
    xtmElement: 'association',
    xtmIndex: String(association.ordinal),
    xtmTypes: JSON.stringify(association.types),
    xtmRoles: JSON.stringify(association.roles),
  };
  if (association.scope.length > 0) labels['xtmScope'] = JSON.stringify(association.scope);
  return labels;
}

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob): DecodeOutcome {
    const text = utf8Text(blob.bytes);
    const base = isAbsoluteIri(blob.ref.uri) ? blob.ref.uri : undefined;
    const read = readXtm(text, base);
    if (read.status === 'failure') {
      return { chunks: [], refusals: [refuse('decode-failed', `xtm: ${read.failure}`)] };
    }
    if (read.status === 'empty') {
      return { chunks: [], refusals: [refuse('empty', 'xtm source has no content')] };
    }
    const chunks: NormalisedChunk[] = [
      {
        id: 'topicmap',
        kind: 'block',
        span: read.span,
        text: sliceCodePoints(text, read.span.start, read.span.end),
        labels: documentLabels(read),
      },
    ];
    for (const topic of read.topics) {
      chunks.push({
        id: `topic-${topic.ordinal}`,
        kind: 'symbol',
        span: topic.span,
        text: sliceCodePoints(text, topic.span.start, topic.span.end),
        labels: topicLabels(topic),
      });
    }
    for (const association of read.associations) {
      chunks.push({
        id: `association-${association.ordinal}`,
        kind: 'symbol',
        span: association.span,
        text: sliceCodePoints(text, association.span.start, association.span.end),
        labels: associationLabels(association),
      });
    }
    chunks.sort((left, right) => left.span.start - right.span.start);
    const refusals: Refusal[] = [];
    return { chunks, refusals };
  },
};

/** The XTM adapter's entry, as registered in the built-in table. */
export const xtmAdapter: AdapterEntry = { detector, decoder };
