/**
 * JSON-LD node-map generation and RDF quad construction: literal typing and canonicalisation,
 * lists, reverse mappings, named graphs, well-formedness filtering and blank node allocation.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { decodeJsonLd, type JsonLdDecodeOptions } from '../adapters/structured/jsonld.js';
import { toRdfQuads, type RdfOptions, type RdfQuad } from '../jsonld/tordf.js';
import type { JsonValue } from '../jsonld/types.js';

const utf8 = new TextEncoder();
const URI = 'http://example.org/doc.jsonld';
const EX = 'http://example.org/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function blobOf(text: string): SourceBlob {
  return { ref: { uri: URI, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, options?: JsonLdDecodeOptions): DecodeOutcome {
  return decodeJsonLd(blobOf(text), options);
}

function labelsOf(text: string, options?: JsonLdDecodeOptions): Record<string, string>[] {
  const outcome = decode(text, options);
  expect(outcome.refusals, text).toEqual([]);
  return outcome.chunks.map((chunk) => chunk.labels as Record<string, string>);
}

function quadsOf(expanded: JsonValue, options: Partial<RdfOptions> = {}): RdfQuad[] {
  return toRdfQuads(
    expanded,
    new WeakMap(),
    { start: 0, end: 10 },
    { rdfDirection: undefined, generalizedRdf: false, ...options },
  );
}

describe('literal construction', () => {
  it('canonicalises @json values recursively and nested nulls', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}json`]: {
          '@value': { z: [null, true, 's', 2, { b: 1, a: [] }], a: {} },
          '@type': '@json',
        },
      }),
    );
    expect(labels[0]).toMatchObject({
      object: '{"a":{},"z":[null,true,"s",2,{"a":[],"b":1}]}',
      objectDatatype: `${RDF}JSON`,
    });
  });

  it('keeps explicit datatypes, coerces numbers and large doubles', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}b`]: { '@value': true, '@type': `${EX}bool` },
        [`${EX}n`]: { '@value': 3, '@type': `${EX}num` },
        [`${EX}d`]: { '@value': 3, '@type': `${XSD}double` },
        [`${EX}i`]: 7,
        [`${EX}big`]: 1e21,
      }),
    );
    const find = (predicate: string): Record<string, string> | undefined =>
      labels.find((label) => label.predicate === predicate);
    expect(find(`${EX}b`)).toMatchObject({ object: 'true', objectDatatype: `${EX}bool` });
    expect(find(`${EX}n`)).toMatchObject({ object: '3', objectDatatype: `${EX}num` });
    expect(find(`${EX}d`)).toMatchObject({ object: '3.0E0', objectDatatype: `${XSD}double` });
    expect(find(`${EX}i`)).toMatchObject({ object: '7', objectDatatype: `${XSD}integer` });
    expect(find(`${EX}big`)).toMatchObject({ object: '1.0E21', objectDatatype: `${XSD}double` });
  });

  it('drops literals with ill-formed language tags or datatype IRIs', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}lang`]: { '@value': 'x', '@language': 'a b' },
        [`${EX}typed`]: { '@value': 'x', '@type': 'http://example.org/a<b' },
        [`${EX}keep`]: 'v',
      }),
    );
    expect(labels.map((label) => label.predicate)).toEqual([`${EX}keep`]);
  });

  it('handles direction literals with and without a language', () => {
    const text = JSON.stringify({
      '@id': `${EX}s`,
      [`${EX}p`]: { '@value': 'v', '@direction': 'ltr' },
    });
    const i18n = labelsOf(text, { rdfDirection: 'i18n-datatype' });
    expect(i18n[0]).toMatchObject({ objectDatatype: 'https://www.w3.org/ns/i18n#_ltr' });
    const compound = decode(text, { rdfDirection: 'compound-literal' }).chunks.map(
      (chunk) => chunk.labels as Record<string, string>,
    );
    expect(compound.map((label) => label.predicate).sort()).toEqual(
      [`${EX}p`, `${RDF}direction`, `${RDF}value`].sort(),
    );
    expect(compound.find((label) => label.predicate === `${RDF}value`)?.object).toBe('v');
    expect(compound.some((label) => label.predicate === `${RDF}language`)).toBe(false);
  });
});

describe('node map generation', () => {
  it('allocates stable blank node labels and drops an empty @id reference', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@base': null },
        '@id': `${EX}s`,
        [`${EX}p1`]: { '@id': '_:x' },
        [`${EX}p2`]: { '@id': '_:x' },
        [`${EX}empty`]: { '@id': '' },
        [`${EX}q`]: 'keep',
      }),
    );
    const p1 = labels.find((label) => label.predicate === `${EX}p1`);
    const p2 = labels.find((label) => label.predicate === `${EX}p2`);
    expect(p1?.object).toBe('_:b0');
    expect(p2?.object).toBe('_:b0');
    expect(labels.some((label) => label.predicate === `${EX}empty`)).toBe(false);
    expect(labels.some((label) => label.predicate === `${EX}q`)).toBe(true);
  });

  it('keeps empty property arrays and creates blank nodes for empty node objects', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}empty`]: [],
        [`${EX}blank`]: {},
        [`${EX}q`]: 'keep',
      }),
    );
    expect(labels).toContainEqual({
      subject: `${EX}s`,
      predicate: `${EX}blank`,
      object: '_:b0',
      objectKind: 'blank',
    });
    expect(labels.some((label) => label.predicate === `${EX}empty`)).toBe(false);
  });

  it('renames blank node @type values and emits them once', () => {
    const labels = labelsOf(JSON.stringify({ '@id': `${EX}s`, '@type': '_:T' }));
    expect(labels).toEqual([
      {
        subject: `${EX}s`,
        predicate: `${RDF}type`,
        object: '_:b0',
        objectKind: 'blank',
      },
    ]);
  });

  it('handles reverse mappings to blank nodes and drops empty reverse maps', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        '@reverse': { [`${EX}p`]: { '@id': '_:bnode' } },
      }),
    );
    expect(labels).toEqual([
      {
        subject: '_:b0',
        predicate: `${EX}p`,
        object: `${EX}s`,
        objectKind: 'iri',
      },
    ]);
  });

  it('indexes nodes that collide on @id with the same @index', () => {
    const labels = labelsOf(
      JSON.stringify([
        { '@id': `${EX}s`, '@index': 'same', [`${EX}p`]: 'a' },
        { '@id': `${EX}s`, '@index': 'same', [`${EX}q`]: 'b' },
      ]),
    );
    expect(labels.map((label) => label.predicate).sort()).toEqual([`${EX}p`, `${EX}q`]);
  });
});

describe('well-formedness filtering', () => {
  it('drops predicates with spaces, controls, forbidden characters or repeated fragments', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}space key`]: 'v',
        'http://example.org/ctl\u007f': 'v',
        'http://example.org/bad<': 'v',
        'http://example.org/two#a#b': 'v',
        [`${EX}keep`]: 'v',
      }),
    );
    expect(labels.map((label) => label.predicate)).toEqual([`${EX}keep`]);
  });

  it('skips relative subject, predicate and graph labels', () => {
    const labels = labelsOf(
      JSON.stringify([
        {
          '@context': { '@base': null },
          '@id': 'relative',
          [`${EX}p`]: 'dropped',
        },
        { '@id': `${EX}s`, [`${EX}p`]: 'kept' },
      ]),
      {},
    );
    expect(labels).toEqual([
      {
        subject: `${EX}s`,
        predicate: `${EX}p`,
        object: 'kept',
        objectKind: 'literal',
        objectDatatype: `${XSD}string`,
      },
    ]);
    const graph = labelsOf(
      JSON.stringify([
        {
          '@context': { '@base': null },
          '@id': 'relativeGraph',
          '@graph': [{ '@id': `${EX}in`, [`${EX}p`]: 'inside' }],
        },
        { '@id': `${EX}s`, [`${EX}p`]: 'outside' },
      ]),
    );
    expect(graph).toEqual([
      {
        subject: `${EX}s`,
        predicate: `${EX}p`,
        object: 'outside',
        objectKind: 'literal',
        objectDatatype: `${XSD}string`,
      },
    ]);
  });
});

describe('lists', () => {
  it('skips ill-formed list items while still linking the chain', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@base': null, l: { '@id': `${EX}l`, '@container': '@list' } },
        '@id': `${EX}s`,
        l: [{ '@id': 'relativeItem' }, 'ok'],
      }),
    );
    const firsts = labels.filter((label) => label.predicate === `${RDF}first`);
    expect(firsts.map((label) => label.object)).toEqual(['ok']);
    const rests = labels.filter((label) => label.predicate === `${RDF}rest`);
    expect(rests).toHaveLength(2);
  });
});

describe('direct quad construction', () => {
  it('ignores scalar input and drops non-object reverse entries', () => {
    expect(quadsOf(5)).toEqual([]);
    expect(quadsOf([{ '@id': `${EX}s`, '@reverse': 'bad' }])).toEqual([]);
    expect(quadsOf([{ '@id': `${EX}s`, '@reverse': { [`${EX}p`]: ['scalar'] } }])).toEqual([]);
  });

  it('handles synthetic value objects with blank datatypes inside lists', () => {
    const quads = quadsOf([
      {
        '@id': `${EX}s`,
        [`${EX}p`]: [{ '@list': [{ '@value': 'v', '@type': '_:T' }] }],
      },
    ]);
    const first = quads.find((quad) => quad.predicate === `${RDF}first`);
    expect(first?.object).toMatchObject({ kind: 'literal', datatype: '_:b0' });
  });

  it('handles raw scalar properties and non-string object ids', () => {
    const scalar = quadsOf([{ '@id': `${EX}s`, [`${EX}p`]: ['http://example.org/o'] }]);
    expect(scalar).toHaveLength(1);
    expect(scalar[0]?.object).toEqual({ kind: 'iri', value: 'http://example.org/o' });

    const setObject = quadsOf([{ '@id': `${EX}s`, [`${EX}p`]: [{ '@set': [] }] }]);
    expect(setObject).toEqual([]);

    const relative = quadsOf([{ '@id': `${EX}s`, [`${EX}p`]: ['relative'] }]);
    expect(relative).toEqual([]);
  });

  it('runs the non-subject node object branch and records root fallback spans', () => {
    const quads = quadsOf([{ '@id': `${EX}s`, [`${EX}p`]: [{ '@id': `${EX}o`, '@set': [] }] }]);
    expect(quads).toHaveLength(1);
    expect(quads[0]?.object).toEqual({ kind: 'iri', value: `${EX}o` });
    expect(quads[0]?.span).toEqual({ start: 0, end: 10 });
  });
});
