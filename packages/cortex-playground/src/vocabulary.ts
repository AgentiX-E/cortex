/**
 * SKOS vocabulary readings: schemes, collections and concepts projected from the decoder's chunk
 * labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s SKOS adapter already resolves the entailments a browser would otherwise re-derive
 * (`broader` ↦ `narrower`, inverse mappings, ordered collection members) and writes one labelled
 * chunk per scheme, collection and concept. This module projects those labels into a deterministic
 * reading: scheme titles and top concepts, collection members, each concept's labels, documentation,
 * semantic relations and `deprecated` flag. IRIs and relation targets are split on the adapter's
 * own join (`", "`); literal labels keep the adapter's joined projection (`text@lang, …`) as one
 * string because a label may itself contain a comma, and resolving language tags again here would
 * invent a second parser that could disagree with the decoder.
 *
 * ## Validation
 *
 * A chunk without a `skosElement` label belongs to another format sharing the upload (a Turtle
 * file has plain chunks) and is counted in `otherChunks`. A chunk that claims `skosElement` with a
 * missing IRI, a non-integer `conceptCount`, an unknown element kind or a duplicate IRI is a
 * contract violation and throws a named error rather than being dropped silently.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { codePointCompare } from '@agentix-e/cortex-core/ontology';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** One SKOS concept scheme as the reading carries it. */
export type VocabularyScheme = {
  readonly iri: string;
  readonly title?: string;
  readonly description?: string;
  readonly topConcepts: readonly string[];
  readonly conceptCount: number;
};

/** One SKOS collection as the reading carries it. */
export type VocabularyCollection = {
  readonly iri: string;
  readonly prefLabel?: string;
  readonly members: readonly string[];
  readonly ordered: boolean;
};

/** One SKOS concept as the reading carries it. */
export type VocabularyConcept = {
  readonly iri: string;
  readonly prefLabel?: string;
  readonly altLabel?: string;
  readonly hiddenLabel?: string;
  readonly definition?: string;
  readonly scopeNote?: string;
  readonly notation?: string;
  readonly broader: readonly string[];
  readonly narrower: readonly string[];
  readonly related: readonly string[];
  readonly exactMatch: readonly string[];
  readonly closeMatch: readonly string[];
  readonly broadMatch: readonly string[];
  readonly narrowMatch: readonly string[];
  readonly relatedMatch: readonly string[];
  readonly inScheme: readonly string[];
  readonly topConceptOf: readonly string[];
  readonly memberOf: readonly string[];
  readonly deprecated: boolean;
};

/** The vocabulary elements projected out of one chunk list. */
export type VocabularyProjection = {
  readonly schemes: readonly VocabularyScheme[];
  readonly collections: readonly VocabularyCollection[];
  readonly concepts: readonly VocabularyConcept[];
  /** Chunks that carried no `skosElement` label. */
  readonly otherChunks: number;
};

/** An upload projected as a SKOS vocabulary, or the ingest refusals that stopped it. */
export type VocabularyReading =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly schemes: readonly VocabularyScheme[];
      readonly collections: readonly VocabularyCollection[];
      readonly concepts: readonly VocabularyConcept[];
      readonly otherChunks: number;
      readonly refusals: readonly UploadRefusal[];
    }
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

function optionalString(labels: Readonly<Record<string, string>>, key: string): string | undefined {
  const value = labels[key];
  return value === undefined || value.trim() === '' ? undefined : value;
}

function requireIri(
  labels: Readonly<Record<string, string>>,
  key: string,
  element: string,
): string {
  const value = labels[key];
  if (value === undefined || value.trim() === '') {
    throw new Error(`vocabularyOf needs every ${element} to carry a non-blank ${key}`);
  }
  return value;
}

function splitList(value: string | undefined): readonly string[] {
  return value === undefined || value.trim() === '' ? [] : value.split(', ');
}

function readCount(value: string | undefined): number {
  if (value === undefined || !/^\d+$/.test(value)) {
    throw new Error('vocabularyOf needs every scheme to carry a non-negative integer conceptCount');
  }
  return Number(value);
}

function schemeOf(labels: Readonly<Record<string, string>>): VocabularyScheme {
  const iri = requireIri(labels, 'schemeIri', 'scheme');
  const title = optionalString(labels, 'title');
  const description = optionalString(labels, 'description');
  return Object.freeze({
    iri,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    topConcepts: splitList(labels['topConcept']),
    conceptCount: readCount(labels['conceptCount']),
  });
}

function collectionOf(labels: Readonly<Record<string, string>>): VocabularyCollection {
  const iri = requireIri(labels, 'collectionIri', 'collection');
  const prefLabel = optionalString(labels, 'prefLabel');
  return Object.freeze({
    iri,
    ...(prefLabel === undefined ? {} : { prefLabel }),
    members: splitList(labels['member']),
    ordered: labels['ordered'] === 'true',
  });
}

function conceptOf(labels: Readonly<Record<string, string>>): VocabularyConcept {
  const iri = requireIri(labels, 'conceptIri', 'concept');
  const prefLabel = optionalString(labels, 'prefLabel');
  const altLabel = optionalString(labels, 'altLabel');
  const hiddenLabel = optionalString(labels, 'hiddenLabel');
  const definition = optionalString(labels, 'definition');
  const scopeNote = optionalString(labels, 'scopeNote');
  const notation = optionalString(labels, 'notation');
  return Object.freeze({
    iri,
    ...(prefLabel === undefined ? {} : { prefLabel }),
    ...(altLabel === undefined ? {} : { altLabel }),
    ...(hiddenLabel === undefined ? {} : { hiddenLabel }),
    ...(definition === undefined ? {} : { definition }),
    ...(scopeNote === undefined ? {} : { scopeNote }),
    ...(notation === undefined ? {} : { notation }),
    broader: splitList(labels['broader']),
    narrower: splitList(labels['narrower']),
    related: splitList(labels['related']),
    exactMatch: splitList(labels['exactMatch']),
    closeMatch: splitList(labels['closeMatch']),
    broadMatch: splitList(labels['broadMatch']),
    narrowMatch: splitList(labels['narrowMatch']),
    relatedMatch: splitList(labels['relatedMatch']),
    inScheme: splitList(labels['inScheme']),
    topConceptOf: splitList(labels['topConceptOf']),
    memberOf: splitList(labels['memberOf']),
    deprecated: labels['deprecated'] === 'true',
  });
}

/**
 * Project one chunk list into schemes, collections and concepts.
 *
 * Elements are sorted by IRI and relations keep the adapter's order; `otherChunks` counts chunks
 * with no `skosElement` label. Throws on a malformed labelled chunk or a duplicate IRI.
 */
export function vocabularyOf(chunks: readonly NormalisedChunk[]): VocabularyProjection {
  const schemes: VocabularyScheme[] = [];
  const collections: VocabularyCollection[] = [];
  const concepts: VocabularyConcept[] = [];
  const seen = new Set<string>();
  const claim = (iri: string, element: string): void => {
    if (seen.has(iri)) throw new Error(`vocabularyOf received duplicate ${element} IRI "${iri}"`);
    seen.add(iri);
  };
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['skosElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element === 'scheme') {
      const scheme = schemeOf(labels);
      claim(scheme.iri, 'scheme');
      schemes.push(scheme);
    } else if (element === 'collection') {
      const collection = collectionOf(labels);
      claim(collection.iri, 'collection');
      collections.push(collection);
    } else if (element === 'concept') {
      const concept = conceptOf(labels);
      claim(concept.iri, 'concept');
      concepts.push(concept);
    } else {
      throw new Error(`vocabularyOf received unknown skosElement "${element}"`);
    }
  }
  const byIri = (left: { readonly iri: string }, right: { readonly iri: string }): number =>
    codePointCompare(left.iri, right.iri);
  return Object.freeze({
    schemes: Object.freeze([...schemes].sort(byIri)),
    collections: Object.freeze([...collections].sort(byIri)),
    concepts: Object.freeze([...concepts].sort(byIri)),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its SKOS vocabulary. A file that decodes to no SKOS element
 * is still an accepted reading with empty lists and `otherChunks` naming what was there.
 */
export async function readVocabulary(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<VocabularyReading> {
  const read = await readStructured('readVocabulary', fileName, bytes, 'vocabulary', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = vocabularyOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    schemes: projection.schemes,
    collections: projection.collections,
    concepts: projection.concepts,
    otherChunks: projection.otherChunks,
    refusals: read.refusals,
  });
}
