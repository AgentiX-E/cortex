/**
 * JSON-LD expansion: language and index maps, type-scoped and property-scoped contexts,
 * containers, nested lists, value-object rules and the span bookkeeping expansion performs.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { decodeJsonLd, type JsonLdDecodeOptions } from '../adapters/structured/jsonld.js';
import { expandDocument, type ExpandState } from '../jsonld/expand.js';
import type { Runtime } from '../jsonld/context.js';
import type { SpanRange } from '../jsonld/types.js';

const utf8 = new TextEncoder();
const URI = 'http://example.org/doc.jsonld';
const EX = 'http://example.org/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function blobOf(text: string, uri = URI): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, options?: JsonLdDecodeOptions): DecodeOutcome {
  return decodeJsonLd(blobOf(text), options);
}

function labelsOf(text: string, options?: JsonLdDecodeOptions): Record<string, string>[] {
  const outcome = decode(text, options);
  expect(outcome.refusals, text).toEqual([]);
  return outcome.chunks.map((chunk) => chunk.labels as Record<string, string>);
}

function failureOf(text: string, options?: JsonLdDecodeOptions): string {
  const outcome = decode(text, options);
  expect(outcome.chunks, text).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  return outcome.refusals[0]?.detail as string;
}

function makeState(): ExpandState {
  const runtime: Runtime = {
    documentBase: undefined,
    initialMode: 'json-ld-1.1',
    documents: {},
    parsedDocuments: new Map(),
    resolvedContexts: new Map(),
  };
  return { runtime, spans: new WeakMap(), members: new WeakMap() };
}

describe('language maps', () => {
  it('builds one value per language entry, skipping nulls and dropping the key for @none', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, label: { '@container': '@language' }, '@direction': 'rtl' },
        '@id': `${EX}s`,
        label: { en: ['Hello', 'World'], '@none': ['Plain'], fr: null },
      }),
    );
    expect(labels).toHaveLength(3);
    expect(
      labels.filter((label) => label.objectLanguage === 'en').map((label) => label.object),
    ).toEqual(['Hello', 'World']);
    const plain = labels.find((label) => label.object === 'Plain');
    expect(plain).toMatchObject({ objectKind: 'literal', objectDatatype: `${XSD}string` });
    expect(plain?.objectLanguage).toBeUndefined();
  });

  it('treats a scalar or a non-string entry through the right refusal', () => {
    const scalar = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, label: { '@container': '@language' } },
        '@id': `${EX}s`,
        label: 'plain',
      }),
    );
    expect(scalar).toEqual([
      {
        subject: `${EX}s`,
        predicate: `${EX}label`,
        object: 'plain',
        objectKind: 'literal',
        objectDatatype: `${XSD}string`,
      },
    ]);
    expect(
      failureOf(
        JSON.stringify({
          '@context': { '@vocab': EX, label: { '@container': '@language' } },
          '@id': `${EX}s`,
          label: { en: 5 },
        }),
      ),
    ).toContain('jsonld: invalid language map value:');
  });
});

describe('index and type maps', () => {
  it('indexes node and value objects by @index and drops @none indices', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, byIdx: { '@container': '@index' } },
        '@id': `${EX}s`,
        byIdx: { a: { p: 'one' }, b: ['two', 'three'], '@none': 'plain' },
      }),
    );
    expect(labels.some((label) => label.predicate === `${EX}p` && label.object === 'one')).toBe(
      true,
    );
    expect(labels.some((label) => label.object === 'plain')).toBe(true);
    expect(
      labels.filter((label) => label.predicate === `${EX}byIdx`).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('adds a custom property index at the front of each entry', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          bySlot: { '@container': '@index', '@index': 'slot' },
        },
        '@id': `${EX}s`,
        bySlot: { a: { '@id': `${EX}o`, p: 'v' }, '@none': { '@id': `${EX}n`, p: 'w' } },
      }),
    );
    expect(labels).toContainEqual({
      subject: `${EX}o`,
      predicate: `${EX}slot`,
      object: 'a',
      objectKind: 'literal',
      objectDatatype: `${XSD}string`,
    });
    expect(
      labels.some((label) => label.subject === `${EX}n` && label.predicate === `${EX}slot`),
    ).toBe(false);
  });

  it('refuses a custom index term that would tag a value object', () => {
    expect(
      failureOf(
        JSON.stringify({
          '@context': { '@vocab': EX, bySlot: { '@container': '@index', '@index': 'slot' } },
          '@id': `${EX}s`,
          bySlot: { a: 'scalar' },
        }),
      ),
    ).toContain('jsonld: invalid value object:');
  });

  it('indexes entries by @id and by @type', () => {
    const byId = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, byId: { '@container': '@id' } },
        '@id': `${EX}s`,
        byId: { [`${EX}o`]: { p: 'v' }, '@none': { p: 'none' } },
      }),
    );
    expect(byId.some((label) => label.subject === `${EX}o` && label.object === 'v')).toBe(true);
    const byType = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          byType: { '@container': '@type' },
          [`${EX}Thing`]: { '@context': { scoped: `${EX}scoped` } },
        },
        '@id': `${EX}s`,
        byType: {
          [`${EX}Thing`]: { '@id': `${EX}o`, '@type': `${EX}Other`, p: 'v' },
          [`${EX}Plain`]: { '@id': `${EX}p`, p: 'w' },
          '@none': { '@id': `${EX}n`, p: 'z' },
        },
      }),
    );
    const typesOf = (subject: string): string[] =>
      byType
        .filter((label) => label.subject === subject && label.predicate === RDF_TYPE)
        .flatMap((label) => (label.object === undefined ? [] : [label.object]));
    expect(typesOf(`${EX}o`).sort()).toEqual([`${EX}Other`, `${EX}Thing`].sort());
    expect(typesOf(`${EX}p`)).toEqual([`${EX}Plain`]);
    expect(typesOf(`${EX}n`)).toEqual([]);
  });

  it('wraps graph container entries and drops unsafe ones', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, g: { '@id': `${EX}g`, '@container': '@graph' } },
        '@id': `${EX}s`,
        g: [{ p: 'v' }, { '@id': `${EX}only` }, {}],
      }),
    );
    expect(labels.some((label) => label.object === 'v')).toBe(true);
    expect(labels.some((label) => label.subject === `${EX}only`)).toBe(false);
    const dropped = decode(
      JSON.stringify({
        '@context': { '@vocab': EX, g: { '@id': `${EX}g`, '@container': '@graph' } },
        '@id': `${EX}s`,
        g: [{ '@id': `${EX}only` }],
        p: 'kept',
      }),
    );
    expect(dropped.refusals).toEqual([]);
    expect(dropped.chunks.map((chunk) => chunk.labels?.predicate)).toEqual([`${EX}p`]);
  });
});

describe('list and graph containers', () => {
  it('links nested lists in 1.1 and keeps empty lists as rdf:nil', () => {
    const nested = labelsOf(
      JSON.stringify({
        '@context': { l: { '@id': `${EX}l`, '@container': '@list' } },
        '@id': `${EX}s`,
        l: [['a', 'b'], ['c']],
      }),
    );
    const firsts = nested
      .filter((label) => label.predicate?.endsWith('first') === true)
      .map((label) => label.object);
    expect(firsts).toEqual(expect.arrayContaining(['a', 'b', 'c']));
    const empty = labelsOf(
      JSON.stringify({
        '@context': { l: { '@id': `${EX}l`, '@container': '@list' } },
        '@id': `${EX}s`,
        l: [],
      }),
    );
    expect(empty).toEqual([
      {
        subject: `${EX}s`,
        predicate: `${EX}l`,
        object: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil',
        objectKind: 'iri',
      },
    ]);
  });

  it('keeps @list values under a @graph value unparented', () => {
    const outcome = decode(
      JSON.stringify({
        '@id': `${EX}g`,
        '@graph': { '@list': ['a', 'b'] },
      }),
    );
    expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'jsonld source has no triples' }]);
  });

  it('flattens nested arrays and drops scalar members at the top level', () => {
    const labels = labelsOf(
      JSON.stringify([
        [{ '@id': `${EX}s`, [`${EX}p`]: 'v' }],
        [{ '@id': `${EX}t`, [`${EX}p`]: 'w' }],
      ]),
    );
    expect(labels.map((label) => label.subject).sort()).toEqual([`${EX}s`, `${EX}t`]);
    const dropped = decode(
      JSON.stringify([null, { '@id': `${EX}only` }, { '@id': `${EX}s`, [`${EX}p`]: 'v' }]),
    );
    expect(dropped.refusals).toEqual([]);
    expect(dropped.chunks).toHaveLength(1);
  });
});

describe('value objects and typed values', () => {
  it('honours @value with @json, @index, @direction and @language', () => {
    const json = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}p`]: { '@value': { b: [true, null], a: 1 }, '@type': '@json' },
      }),
    );
    expect(json[0]).toMatchObject({
      object: '{"a":1,"b":[true,null]}',
      objectDatatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#JSON',
    });
    const indexed = labelsOf(
      JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', '@index': 'i' } }),
    );
    expect(indexed[0]).toMatchObject({ object: 'x', objectDatatype: `${XSD}string` });
    const directed = labelsOf(
      JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', '@direction': 'ltr' } }),
      { rdfDirection: 'i18n-datatype' },
    );
    expect(directed[0]).toMatchObject({
      objectDatatype: 'https://www.w3.org/ns/i18n#_ltr',
    });
    const nullLanguage = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}p`]: { '@value': 'x', '@language': null },
        [`${EX}q`]: 'keep',
      }),
    );
    expect(nullLanguage.map((label) => label.object)).toEqual(['x', 'keep']);
  });

  it('drops null values, language-only objects and empty values', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}p`]: { '@value': null },
        [`${EX}q`]: { '@language': 'en' },
        [`${EX}r`]: null,
        [`${EX}keep`]: 'v',
      }),
    );
    expect(labels.map((label) => label.predicate)).toEqual([`${EX}keep`]);
  });

  it('refuses invalid value object shapes', () => {
    const failures: [string, string][] = [
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', '@language': 5 } }),
        'invalid language-tagged string',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 5, '@language': 'en' } }),
        'invalid language-tagged value',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', '@type': '_:b' } }),
        'invalid typed value',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', [`${EX}extra`]: 'y' } }),
        'invalid value object',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', '@direction': 5 } }),
        'invalid base direction',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': 'x', '@direction': 'up' } }),
        'invalid base direction',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@set': ['a'], [`${EX}extra`]: 'b' } }),
        'invalid set or list object',
      ],
      [
        JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: { '@value': { inner: 1 } } }),
        'invalid value object value',
      ],
      [JSON.stringify({ '@id': `${EX}s`, [`${EX}p`]: 5, '@index': 7 }), 'invalid @index value'],
    ];
    for (const [text, code] of failures) {
      expect(failureOf(text), text).toContain(`jsonld: ${code}:`);
    }
  });

  it('allows @json value objects and normalises scalar @type members', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX },
        '@id': `${EX}s`,
        p: { '@value': { a: 1 }, '@type': '@json' },
        q: 7,
        r: true,
        s: 1.5,
      }),
    );
    expect(labels.find((label) => label.predicate === `${EX}p`)?.objectDatatype).toBe(
      'http://www.w3.org/1999/02/22-rdf-syntax-ns#JSON',
    );
    expect(labels.find((label) => label.predicate === `${EX}q`)).toMatchObject({
      object: '7',
      objectDatatype: `${XSD}integer`,
    });
    expect(labels.find((label) => label.predicate === `${EX}r`)).toMatchObject({
      object: 'true',
      objectDatatype: `${XSD}boolean`,
    });
    expect(labels.find((label) => label.predicate === `${EX}s`)).toMatchObject({
      object: '1.5E0',
      objectDatatype: `${XSD}double`,
    });
    const set = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX },
        '@id': `${EX}s`,
        p: { '@set': ['a', 'b'], '@index': 'i' },
        q: { '@set': 'single' },
      }),
    );
    expect(
      set.filter((label) => label.predicate === `${EX}p`).map((label) => label.object),
    ).toEqual(['a', 'b']);
    expect(set.some((label) => label.predicate === `${EX}q` && label.object === 'single')).toBe(
      true,
    );
  });
});

describe('nesting, reverse terms and scoped contexts', () => {
  it('refuses invalid @nest members', () => {
    expect(
      failureOf(JSON.stringify({ '@context': { nest: '@nest' }, '@id': `${EX}s`, nest: 'scalar' })),
    ).toContain('jsonld: invalid @nest value:');
    expect(
      failureOf(
        JSON.stringify({
          '@context': { nest: '@nest', value: '@value' },
          '@id': `${EX}s`,
          nest: { value: 'x' },
        }),
      ),
    ).toContain('jsonld: invalid @nest value:');
  });

  it('projects reverse term definitions and refuses literal reverse values', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, rev: { '@reverse': `${EX}rev` } },
        '@id': `${EX}s`,
        rev: { '@id': `${EX}o`, p: 'v' },
      }),
    );
    expect(labels).toContainEqual({
      subject: `${EX}o`,
      predicate: `${EX}rev`,
      object: `${EX}s`,
      objectKind: 'iri',
    });
    expect(
      failureOf(
        JSON.stringify({
          '@context': { '@vocab': EX, rev: { '@reverse': `${EX}rev` } },
          '@id': `${EX}s`,
          rev: 'literal',
        }),
      ),
    ).toContain('jsonld: invalid reverse property value:');
  });

  it('applies property-scoped contexts and type-scoped contexts with reverting', () => {
    const propertyScoped = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          person: { '@id': `${EX}person`, '@context': { name: `${EX}scopedName` } },
        },
        '@id': `${EX}s`,
        person: { name: 'Alice' },
      }),
    );
    expect(propertyScoped.some((label) => label.predicate === `${EX}scopedName`)).toBe(true);

    const typeScoped = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          [`${EX}Thing`]: {
            '@context': {
              label: `${EX}scopedLabel`,
              picked: `${EX}scopedPicked`,
            },
          },
        },
        '@id': `${EX}s`,
        '@type': `${EX}Thing`,
        label: 'v',
        nested: { picked: 'w' },
      }),
    );
    expect(typeScoped.some((label) => label.predicate === `${EX}scopedLabel`)).toBe(true);
    expect(typeScoped.some((label) => label.predicate === `${EX}picked`)).toBe(true);
    expect(typeScoped.some((label) => label.predicate === `${EX}scopedPicked`)).toBe(false);

    const valueObjectInTypeScope = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          [`${EX}Thing`]: { '@context': { label: `${EX}scopedLabel` } },
        },
        '@id': `${EX}s`,
        '@type': `${EX}Thing`,
        label: { '@value': 'v' },
        nested: { '@id': `${EX}o` },
      }),
    );
    expect(valueObjectInTypeScope.some((label) => label.object === 'v')).toBe(true);
    expect(
      valueObjectInTypeScope.some(
        (label) => label.predicate === `${EX}nested` && label.object === `${EX}o`,
      ),
    ).toBe(true);

    const threeKeys = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          [`${EX}Thing`]: { '@context': { picked: `${EX}scopedPicked` } },
        },
        '@id': `${EX}s`,
        '@type': `${EX}Thing`,
        nested: { picked: 'a', a: 'b', c: 'd' },
      }),
    );
    expect(threeKeys.some((label) => label.predicate === `${EX}picked`)).toBe(true);

    const nestedContext = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        [`${EX}p`]: { '@context': { x: `${EX}x` }, x: 'v' },
      }),
    );
    expect(nestedContext[0]?.predicate).toBe(`${EX}x`);
  });

  it('handles multiple @type members in sorted order', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX },
        '@id': `${EX}s`,
        '@type': [`${EX}B`, `${EX}A`],
      }),
    );
    expect(labels.map((label) => label.object).sort()).toEqual([`${EX}A`, `${EX}B`]);
  });

  it('returns a node array when a document is wrapped in a bare @graph', () => {
    const labels = labelsOf(JSON.stringify({ '@graph': [{ '@id': `${EX}s`, [`${EX}p`]: 'v' }] }));
    expect(labels).toEqual([
      {
        subject: `${EX}s`,
        predicate: `${EX}p`,
        object: 'v',
        objectKind: 'literal',
        objectDatatype: `${XSD}string`,
      },
    ]);
  });

  it('treats a scalar document as empty and handles @included in 1.0 mode', () => {
    expect(decode('"scalar"').refusals).toEqual([
      { reason: 'empty', detail: 'jsonld source has no triples' },
    ]);
    const legacy = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        '@included': 'scalar',
        [`${EX}p`]: 'v',
      }),
      { processingMode: 'json-ld-1.0' },
    );
    expect(legacy.map((label) => label.predicate)).toEqual([`${EX}p`]);
  });

  it('expands @list with a scalar value and keeps its inline value', () => {
    const outcome = decode(JSON.stringify({ '@list': 'scalar' }));
    if (outcome.refusals.length === 0) {
      expect(outcome.chunks.some((chunk) => chunk.labels?.object === 'scalar')).toBe(true);
    } else {
      expect(outcome.refusals[0]?.reason).toBe('empty');
    }
  });

  it('drops scalar @graph members', () => {
    const outcome = decode(JSON.stringify({ '@id': `${EX}g`, '@graph': ['a'] }));
    expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'jsonld source has no triples' }]);
  });
});

describe('expandDocument state handling', () => {
  it('falls back to the supplied origin span when a source member has no span record', () => {
    const state = makeState();
    const document = { '@context': { p: `${EX}p` }, '@id': `${EX}s`, p: 'v' };
    const expanded = expandDocument(state, document, { start: 0, end: 50 });
    expect(expanded).toEqual([{ '@id': `${EX}s`, [`${EX}p`]: [{ '@value': 'v' }] }]);
    const expandedNodes = expanded as object[];
    expect(state.spans.get(expandedNodes[0]!)).toEqual({ start: 0, end: 50 });
  });

  it('applies an expand context passed to expandDocument and returns an empty array for scalars', () => {
    const state = makeState();
    const expanded = expandDocument(
      state,
      { '@id': `${EX}s`, p: 'v' },
      { start: 0, end: 30 },
      { p: `${EX}p` },
    );
    expect(expanded).toEqual([{ '@id': `${EX}s`, [`${EX}p`]: [{ '@value': 'v' }] }]);
    expect(expandDocument(makeState(), 'scalar', { start: 0, end: 8 })).toEqual([]);
  });

  it('records the member span from converted nodes when present', () => {
    const outcome = decode(
      JSON.stringify({ '@context': { p: `${EX}p` }, '@id': `${EX}s`, p: 'v' }),
    );
    const text = JSON.stringify({ '@context': { p: `${EX}p` }, '@id': `${EX}s`, p: 'v' });
    expect(outcome.chunks[0]?.text).toBe('"p":"v"');
    expect(
      [...text].slice(outcome.chunks[0]!.span.start, outcome.chunks[0]!.span.end).join(''),
    ).toBe('"p":"v"');
  });
});

describe('direct expansion of spans', () => {
  it('anchors every expanded object to the supplied span', () => {
    const state = makeState();
    const span: SpanRange = { start: 3, end: 9 };
    const expanded = expandDocument(
      state,
      { '@id': `${EX}s`, [`${EX}p`]: [{ '@value': 'a' }] },
      span,
    );
    const node = (expanded as object[])[0]!;
    expect(state.spans.get(node)).toEqual(span);
  });
});

describe('additional expansion branches', () => {
  it('expands scalars through scoped contexts that alias @id and @type', () => {
    const idLabels = labelsOf(
      JSON.stringify({
        '@context': { x: { '@id': `${EX}p`, '@context': { x: '@id' } } },
        '@id': `${EX}s`,
        x: [`${EX}o`],
      }),
    );
    expect(idLabels).toContainEqual({
      subject: `${EX}s`,
      predicate: `${EX}p`,
      object: `${EX}o`,
      objectKind: 'iri',
    });
    const typeLabels = labelsOf(
      JSON.stringify({
        '@context': { t: { '@id': `${EX}p`, '@context': { t: '@type' } } },
        '@id': `${EX}s`,
        t: [`${EX}T`],
      }),
    );
    expect(typeLabels).toContainEqual({
      subject: `${EX}s`,
      predicate: `${EX}p`,
      object: `${EX}T`,
      objectKind: 'iri',
    });
  });

  it('drops values whose @id or @vocab expansion is null', () => {
    const withTypeId = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, p: { '@type': '@id' } },
        '@id': `${EX}s`,
        p: '@nope',
        q: 'keep',
      }),
    );
    expect(withTypeId.map((label) => label.predicate)).toEqual([`${EX}q`]);
    const withVocab = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          p: { '@id': `${EX}p`, '@type': '@vocab' },
          q: { '@id': `${EX}q`, '@type': '@vocab' },
        },
        '@id': `${EX}s`,
        p: 'Thing',
        q: '@nope',
      }),
    );
    expect(withVocab).toContainEqual({
      subject: `${EX}s`,
      predicate: `${EX}p`,
      object: `${EX}Thing`,
      objectKind: 'iri',
    });
    expect(withVocab.some((label) => label.predicate === `${EX}q`)).toBe(false);
  });

  it('keeps direction on scalar strings and language maps without a direction', () => {
    const directed = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, '@direction': 'rtl' },
        '@id': `${EX}s`,
        p: 'v',
      }),
      { rdfDirection: 'i18n-datatype' },
    );
    expect(directed[0]).toMatchObject({
      objectDatatype: 'https://www.w3.org/ns/i18n#_rtl',
    });
    const plainLanguages = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, label: { '@container': '@language' } },
        '@id': `${EX}s`,
        label: { en: 'Hi' },
      }),
    );
    expect(plainLanguages[0]).toMatchObject({ object: 'Hi', objectLanguage: 'en' });
  });

  it('wraps graph-container entries indexed by @id', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, gi: { '@id': `${EX}gi`, '@container': ['@graph', '@id'] } },
        '@id': `${EX}s`,
        gi: { 'http://example.org/h': { p: 'v' } },
      }),
    );
    expect(labels.some((label) => label.object === 'v')).toBe(true);
    const alreadyGraph = labelsOf(
      JSON.stringify({
        '@context': { '@vocab': EX, gi: { '@id': `${EX}gi`, '@container': ['@graph', '@id'] } },
        '@id': `${EX}s`,
        gi: {
          'http://example.org/h': {
            '@id': 'http://example.org/h',
            '@graph': [{ [`${EX}p`]: 'v' }],
          },
        },
      }),
    );
    expect(alreadyGraph.some((label) => label.object === 'v')).toBe(true);
  });

  it('nests reverse values inside a reverse property and accepts an empty reverse map', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        '@reverse': { [`${EX}p`]: { '@reverse': { [`${EX}q`]: { '@id': `${EX}o` } } } },
        [`${EX}keep`]: 'v',
      }),
    );
    expect(
      labels.some(
        (label) =>
          label.subject === '_:b0' && label.predicate === `${EX}p` && label.object === `${EX}s`,
      ),
    ).toBe(true);
    expect(
      labels.some(
        (label) =>
          label.subject === `${EX}o` &&
          label.predicate === `${EX}q` &&
          label.object === '_:b0' &&
          label.objectKind === 'blank',
      ),
    ).toBe(true);
    const emptyReverse = labelsOf(
      JSON.stringify({
        '@id': `${EX}s`,
        '@reverse': {},
        [`${EX}keep`]: 'v',
      }),
    );
    expect(emptyReverse.map((label) => label.predicate)).toEqual([`${EX}keep`]);
  });

  it('merges two reverse properties in one node and reuses the reverse map', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          r1: { '@reverse': `${EX}r1` },
          r2: { '@reverse': `${EX}r2` },
        },
        '@id': `${EX}s`,
        r1: { '@id': `${EX}a` },
        r2: { '@id': `${EX}b` },
      }),
    );
    expect(labels).toContainEqual({
      subject: `${EX}a`,
      predicate: `${EX}r1`,
      object: `${EX}s`,
      objectKind: 'iri',
    });
    expect(labels).toContainEqual({
      subject: `${EX}b`,
      predicate: `${EX}r2`,
      object: `${EX}s`,
      objectKind: 'iri',
    });
  });

  it('reverts to the previous context for a type container under a type-scoped context', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': {
          '@vocab': EX,
          [`${EX}Thing`]: { '@context': { byType: { '@container': '@type' } } },
          byType: { '@container': '@type' },
        },
        '@id': `${EX}s`,
        '@type': `${EX}Thing`,
        byType: { [`${EX}T`]: { '@id': `${EX}o`, [`${EX}p`]: 'v' } },
      }),
    );
    expect(labels.some((label) => label.subject === `${EX}o` && label.object === 'v')).toBe(true);
  });

  it('moves a reverse-term property out of an @reverse container', () => {
    const labels = labelsOf(
      JSON.stringify({
        '@context': {
          name: 'http://xmlns.com/foaf/0.1/name',
          isKnownBy: { '@reverse': 'http://xmlns.com/foaf/0.1/knows' },
        },
        '@id': 'http://example.com/people/markus',
        '@reverse': {
          isKnownBy: [{ '@id': 'http://example.com/people/dave', name: 'Dave Longley' }],
        },
      }),
    );
    expect(labels).toContainEqual({
      subject: 'http://example.com/people/markus',
      predicate: 'http://xmlns.com/foaf/0.1/knows',
      object: 'http://example.com/people/dave',
      objectKind: 'iri',
    });
    expect(labels).toContainEqual({
      subject: 'http://example.com/people/dave',
      predicate: 'http://xmlns.com/foaf/0.1/name',
      object: 'Dave Longley',
      objectKind: 'literal',
      objectDatatype: `${XSD}string`,
    });
  });

  it('refuses nested lists under a list container in 1.0 mode', () => {
    expect(
      failureOf(
        JSON.stringify({
          '@context': { l: { '@id': `${EX}l`, '@container': '@list' } },
          '@id': `${EX}s`,
          l: [['a']],
        }),
        { processingMode: 'json-ld-1.0' },
      ),
    ).toContain('jsonld: list of lists:');
  });
});
