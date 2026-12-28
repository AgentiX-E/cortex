/**
 * SKOS vocabulary readings: the label projection over decoder chunks, its argument checks, and
 * the end-to-end reading of a SKOS upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readVocabulary, vocabularyOf } from '../index.js';
import type { VocabularyReading } from '../index.js';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const SKOS = [
  '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .',
  '@prefix ex: <http://example.org/> .',
  'ex:scheme a skos:ConceptScheme ; skos:prefLabel "Scheme"@en ; skos:hasTopConcept ex:c1 .',
  'ex:c1 a skos:Concept ; skos:prefLabel "One"@en ; skos:inScheme ex:scheme .',
  'ex:c2 a skos:Concept ; skos:prefLabel "Two"@en ; skos:broader ex:c1 ; skos:inScheme ex:scheme .',
  '',
].join('\n');

const TURTLE = [
  '@prefix ex: <http://example.org/> .',
  'ex:subject ex:predicate ex:object .',
  '',
].join('\n');

describe('vocabularyOf', () => {
  it('projects schemes, collections and concepts sorted by IRI', () => {
    const full = vocabularyOf([
      chunk({
        skosElement: 'concept',
        conceptIri: 'http://example.org/c2',
        prefLabel: 'Two@en, Zwei@de',
        altLabel: 'Second@en',
        hiddenLabel: 'hidden',
        definition: 'A second concept',
        scopeNote: 'scope',
        notation: '002',
        broader: 'http://example.org/c1',
        narrower: 'http://example.org/c3, http://example.org/c4',
        related: 'http://example.org/c5',
        exactMatch: 'http://other.org/e1',
        closeMatch: 'http://other.org/c1',
        broadMatch: 'http://other.org/b1',
        narrowMatch: 'http://other.org/n1',
        relatedMatch: 'http://other.org/r1',
        inScheme: 'http://example.org/scheme',
        topConceptOf: 'http://example.org/scheme',
        memberOf: 'http://example.org/col',
        deprecated: 'true',
      }),
      chunk({ skosElement: 'concept', conceptIri: 'http://example.org/c1' }),
      chunk({
        skosElement: 'collection',
        collectionIri: 'http://example.org/col',
        prefLabel: 'Group@en',
        member: 'http://example.org/c1, http://example.org/c2',
        ordered: 'true',
      }),
      chunk({ skosElement: 'collection', collectionIri: 'http://example.org/plain' }),
      chunk({
        skosElement: 'scheme',
        schemeIri: 'http://example.org/scheme',
        title: 'Scheme@en',
        description: 'The scheme',
        topConcept: 'http://example.org/c1',
        conceptCount: '2',
      }),
      chunk({ skosElement: 'scheme', schemeIri: 'http://example.org/bare', conceptCount: '0' }),
    ]);
    expect(full.schemes).toEqual([
      {
        iri: 'http://example.org/bare',
        topConcepts: [],
        conceptCount: 0,
      },
      {
        iri: 'http://example.org/scheme',
        title: 'Scheme@en',
        description: 'The scheme',
        topConcepts: ['http://example.org/c1'],
        conceptCount: 2,
      },
    ]);
    expect(full.collections).toEqual([
      {
        iri: 'http://example.org/col',
        prefLabel: 'Group@en',
        members: ['http://example.org/c1', 'http://example.org/c2'],
        ordered: true,
      },
      {
        iri: 'http://example.org/plain',
        members: [],
        ordered: false,
      },
    ]);
    expect(full.concepts).toEqual([
      {
        iri: 'http://example.org/c1',
        broader: [],
        narrower: [],
        related: [],
        exactMatch: [],
        closeMatch: [],
        broadMatch: [],
        narrowMatch: [],
        relatedMatch: [],
        inScheme: [],
        topConceptOf: [],
        memberOf: [],
        deprecated: false,
      },
      {
        iri: 'http://example.org/c2',
        prefLabel: 'Two@en, Zwei@de',
        altLabel: 'Second@en',
        hiddenLabel: 'hidden',
        definition: 'A second concept',
        scopeNote: 'scope',
        notation: '002',
        broader: ['http://example.org/c1'],
        narrower: ['http://example.org/c3', 'http://example.org/c4'],
        related: ['http://example.org/c5'],
        exactMatch: ['http://other.org/e1'],
        closeMatch: ['http://other.org/c1'],
        broadMatch: ['http://other.org/b1'],
        narrowMatch: ['http://other.org/n1'],
        relatedMatch: ['http://other.org/r1'],
        inScheme: ['http://example.org/scheme'],
        topConceptOf: ['http://example.org/scheme'],
        memberOf: ['http://example.org/col'],
        deprecated: true,
      },
    ]);
    expect(full.otherChunks).toBe(0);
  });

  it('counts unlabelled chunks as other chunks and ignores blank optional labels', () => {
    const projection = vocabularyOf([
      chunk(),
      chunk({ skosElement: 'concept', conceptIri: 'http://example.org/c1', prefLabel: '   ' }),
      chunk({ shaclElement: 'shape', shapeId: 's' }),
    ]);
    expect(projection.otherChunks).toBe(2);
    expect(projection.concepts).toEqual([
      {
        iri: 'http://example.org/c1',
        broader: [],
        narrower: [],
        related: [],
        exactMatch: [],
        closeMatch: [],
        broadMatch: [],
        narrowMatch: [],
        relatedMatch: [],
        inScheme: [],
        topConceptOf: [],
        memberOf: [],
        deprecated: false,
      },
    ]);
  });

  it('rejects malformed labelled chunks by name', () => {
    expect(errorOf(() => vocabularyOf([chunk({ skosElement: 'scheme', conceptCount: '1' })]))).toBe(
      'vocabularyOf needs every scheme to carry a non-blank schemeIri',
    );
    expect(
      errorOf(() =>
        vocabularyOf([chunk({ skosElement: 'scheme', schemeIri: '  ', conceptCount: '1' })]),
      ),
    ).toBe('vocabularyOf needs every scheme to carry a non-blank schemeIri');
    expect(
      errorOf(() => vocabularyOf([chunk({ skosElement: 'scheme', schemeIri: 'http://e/s' })])),
    ).toBe('vocabularyOf needs every scheme to carry a non-negative integer conceptCount');
    expect(
      errorOf(() =>
        vocabularyOf([
          chunk({ skosElement: 'scheme', schemeIri: 'http://e/s', conceptCount: 'many' }),
        ]),
      ),
    ).toBe('vocabularyOf needs every scheme to carry a non-negative integer conceptCount');
    expect(errorOf(() => vocabularyOf([chunk({ skosElement: 'collection' })]))).toBe(
      'vocabularyOf needs every collection to carry a non-blank collectionIri',
    );
    expect(errorOf(() => vocabularyOf([chunk({ skosElement: 'concept' })]))).toBe(
      'vocabularyOf needs every concept to carry a non-blank conceptIri',
    );
    expect(errorOf(() => vocabularyOf([chunk({ skosElement: 'term', termIri: 'x' })]))).toBe(
      'vocabularyOf received unknown skosElement "term"',
    );
  });

  it('rejects duplicate IRIs across elements', () => {
    expect(
      errorOf(() =>
        vocabularyOf([
          chunk({ skosElement: 'scheme', schemeIri: 'http://e/s', conceptCount: '0' }),
          chunk({ skosElement: 'scheme', schemeIri: 'http://e/s', conceptCount: '0' }),
        ]),
      ),
    ).toBe('vocabularyOf received duplicate scheme IRI "http://e/s"');
    expect(
      errorOf(() =>
        vocabularyOf([
          chunk({ skosElement: 'collection', collectionIri: 'http://e/c' }),
          chunk({ skosElement: 'collection', collectionIri: 'http://e/c' }),
        ]),
      ),
    ).toBe('vocabularyOf received duplicate collection IRI "http://e/c"');
    expect(
      errorOf(() =>
        vocabularyOf([
          chunk({ skosElement: 'concept', conceptIri: 'http://e/c' }),
          chunk({ skosElement: 'concept', conceptIri: 'http://e/c' }),
        ]),
      ),
    ).toBe('vocabularyOf received duplicate concept IRI "http://e/c"');
  });
});

describe('readVocabulary', () => {
  it('reads a SKOS upload end to end', async () => {
    const reading = await readVocabulary('scheme.ttl', new TextEncoder().encode(SKOS));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('skos');
    expect(reading.fileName).toBe('scheme.ttl');
    expect(reading.schemes).toHaveLength(1);
    expect(reading.schemes[0]).toMatchObject({
      iri: 'http://example.org/scheme',
      topConcepts: ['http://example.org/c1'],
      conceptCount: 2,
    });
    expect(reading.concepts.map((concept) => concept.iri)).toEqual([
      'http://example.org/c1',
      'http://example.org/c2',
    ]);
    expect(reading.concepts[1]?.broader).toEqual(['http://example.org/c1']);
    expect(reading.otherChunks).toBe(0);
    expect(reading.refusals).toEqual([]);
  });

  it('accepts a non-SKOS upload with empty elements and counts its chunks', async () => {
    const reading = await readVocabulary('plain.ttl', new TextEncoder().encode(TURTLE));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('turtle');
    expect(reading.schemes).toEqual([]);
    expect(reading.collections).toEqual([]);
    expect(reading.concepts).toEqual([]);
    expect(reading.otherChunks).toBeGreaterThan(0);
  });

  it('returns the ingest refusals for an empty upload', async () => {
    const reading: VocabularyReading = await readVocabulary('empty.ttl', new Uint8Array());
    expect(reading.ok).toBe(false);
    expect(reading.fileName).toBe('empty.ttl');
    expect(reading.refusals.length).toBeGreaterThan(0);
  });

  it('rejects a blank name and a non-byte body', async () => {
    await expect(readVocabulary('  ', new Uint8Array())).rejects.toThrow(
      'readVocabulary needs a non-blank file name',
    );
    await expect(readVocabulary('a.ttl', 'text' as unknown as Uint8Array)).rejects.toThrow(
      'readVocabulary needs the file bytes as a Uint8Array',
    );
  });
});
