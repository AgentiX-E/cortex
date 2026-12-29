/**
 * BioPAX pathway readings: the label projection over decoder chunks, every malformed label and
 * entity shape it refuses by name, and the end-to-end reading of a BioPAX upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { biopaxOf, readBiopax } from '../index.js';
import type { BiopaxReading } from '../index.js';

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

function entity(
  overrides: Record<string, string | undefined> = {},
  extra: Record<string, string> = {},
): Record<string, string> {
  const base: Record<string, string | undefined> = {
    biopaxElement: 'entity',
    biopaxClass: 'Protein',
    biopaxIri: 'https://example.org/p',
    biopaxLevel: '3',
    ...overrides,
  };
  const labels: Record<string, string> = { ...extra };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return labels;
}

describe('biopaxOf', () => {
  it('projects entities in order with classes, levels, sorted properties and foreign chunks', () => {
    const projection = biopaxOf([
      chunk(),
      chunk({ swrlElement: 'rule' }),
      chunk(
        entity(
          {},
          {
            displayName: 'Alpha@en',
            entityReference: 'https://example.org/r',
            comment: '',
          },
        ),
      ),
      chunk(
        entity(
          {
            biopaxClass: 'BiochemicalReaction, Protein',
            biopaxIri: 'https://example.org/reaction',
            biopaxLevel: '2',
          },
          { left: 'https://example.org/a, https://example.org/b' },
        ),
      ),
    ]);
    expect(projection).toEqual({
      otherChunks: 2,
      entities: [
        {
          ordinal: 1,
          iri: 'https://example.org/p',
          level: 3,
          classes: ['Protein'],
          properties: [
            { term: 'comment', value: '' },
            { term: 'displayName', value: 'Alpha@en' },
            { term: 'entityReference', value: 'https://example.org/r' },
          ],
        },
        {
          ordinal: 2,
          iri: 'https://example.org/reaction',
          level: 2,
          classes: ['BiochemicalReaction', 'Protein'],
          properties: [{ term: 'left', value: 'https://example.org/a, https://example.org/b' }],
        },
      ],
    });
    expect(biopaxOf([])).toEqual({ entities: [], otherChunks: 0 });
  });

  it('keeps a property label value whole even when it carries a comma', () => {
    const projection = biopaxOf([chunk(entity({}, { displayName: 'alpha, beta' }))]);
    expect(projection.entities[0]?.properties).toEqual([
      { term: 'displayName', value: 'alpha, beta' },
    ]);
  });

  it('refuses unknown elements, malformed required labels and duplicate IRIs', () => {
    expect(errorOf(() => biopaxOf([chunk({ biopaxElement: 'property' })]))).toBe(
      'biopaxOf received unknown biopaxElement "property"',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxIri: undefined }))]))).toBe(
      'biopaxOf received a malformed biopaxIri',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxIri: ' ' }))]))).toBe(
      'biopaxOf received a malformed biopaxIri',
    );
    const badIri = {
      biopaxElement: 'entity',
      biopaxClass: 'Protein',
      biopaxIri: 5,
      biopaxLevel: '3',
    } as unknown as Record<string, string>;
    expect(errorOf(() => biopaxOf([chunk(badIri)]))).toBe(
      'biopaxOf received a malformed biopaxIri',
    );
    expect(errorOf(() => biopaxOf([chunk(entity()), chunk(entity())]))).toBe(
      'biopaxOf received duplicate entity IRI "https://example.org/p"',
    );
  });

  it('refuses malformed classes, levels and property values', () => {
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxClass: undefined }))]))).toBe(
      'biopaxOf received a malformed biopaxClass',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxClass: '  ' }))]))).toBe(
      'biopaxOf received a malformed biopaxClass',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxClass: 'Protein, ' }))]))).toBe(
      'biopaxOf received a malformed biopaxClass',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxClass: ', Protein' }))]))).toBe(
      'biopaxOf received a malformed biopaxClass',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxLevel: undefined }))]))).toBe(
      'biopaxOf received an entity with an unknown biopaxLevel',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxLevel: '1' }))]))).toBe(
      'biopaxOf received an entity with an unknown biopaxLevel',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({ biopaxLevel: '4' }))]))).toBe(
      'biopaxOf received an entity with an unknown biopaxLevel',
    );
    expect(errorOf(() => biopaxOf([chunk(entity({}, { '': 'value' }))]))).toBe(
      'biopaxOf received a blank property name',
    );
    const badValue = {
      biopaxElement: 'entity',
      biopaxClass: 'Protein',
      biopaxIri: 'https://example.org/p',
      biopaxLevel: '3',
      displayName: 5,
    } as unknown as Record<string, string>;
    expect(errorOf(() => biopaxOf([chunk(badValue)]))).toBe(
      'biopaxOf received a malformed property value',
    );
  });

  it('treats a non-string element as an unknown element', () => {
    const badElement = { biopaxElement: 7 } as unknown as Record<string, string>;
    expect(errorOf(() => biopaxOf([chunk(badElement)]))).toBe(
      'biopaxOf received unknown biopaxElement "7"',
    );
  });
});

const TURTLE =
  '@prefix bp: <http://www.biopax.org/release/biopax-level3.owl#> .\n' +
  '@prefix ex: <https://example.org/> .\n' +
  'ex:p a bp:Protein ;\n' +
  '  bp:displayName "Alpha"@en ;\n' +
  '  bp:entityReference ex:r .\n' +
  'ex:r a bp:ProteinReference ;\n' +
  '  bp:standardName "Protein one" .\n';

describe('readBiopax', () => {
  it('reads a BioPAX Turtle upload into typed entities', async () => {
    const reading = await readBiopax('pathway.ttl', new TextEncoder().encode(TURTLE));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.fileName).toBe('pathway.ttl');
      expect(reading.formatId).toBe('biopax');
      expect(reading.otherChunks).toBe(0);
      expect(reading.entities).toHaveLength(2);
      expect(reading.entities[0]).toEqual({
        ordinal: 1,
        iri: 'https://example.org/p',
        level: 3,
        classes: ['Protein'],
        properties: [
          { term: 'displayName', value: 'Alpha@en' },
          { term: 'entityReference', value: 'https://example.org/r' },
        ],
      });
      expect(reading.entities[1]).toMatchObject({
        ordinal: 2,
        iri: 'https://example.org/r',
        classes: ['ProteinReference'],
      });
      expect(reading.refusals).toEqual([]);
    }
  });

  it('keeps a decoder refusal and reports the failed upload', async () => {
    const reading: BiopaxReading = await readBiopax(
      'bad.biopax.owl',
      new TextEncoder().encode('<owl:Ontology'),
    );
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.fileName).toBe('bad.biopax.owl');
      expect(reading.refusals).toHaveLength(1);
      expect(reading.refusals[0]?.reason).toBe('decode-failed');
      expect(reading.refusals[0]?.detail.startsWith('biopax: ')).toBe(true);
    }
  });

  it('accepts a non-BioPAX upload as an empty projection with foreign chunks', async () => {
    const reading = await readBiopax('note.md', new TextEncoder().encode('# Notes\n\nwords\n'));
    expect(reading.ok).toBe(true);
    if (reading.ok) {
      expect(reading.formatId).toBe('markdown');
      expect(reading.entities).toEqual([]);
      expect(reading.otherChunks).toBeGreaterThan(0);
    }
  });
});
