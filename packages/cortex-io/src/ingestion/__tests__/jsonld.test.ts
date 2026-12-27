/**
 * The JSON-LD 1.1 adapter: probing, expansion, context processing, RDF projection, the option
 * surface a host may pass, and every named refusal the decoder can raise.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import {
  decodeJsonLd,
  jsonldAdapter,
  type JsonLdDecodeOptions,
} from '../adapters/structured/jsonld.js';

function entry() {
  if (jsonldAdapter.detector === undefined || jsonldAdapter.decoder === undefined) {
    throw new Error('jsonld adapter fixture is incomplete');
  }
  return { detector: jsonldAdapter.detector, decoder: jsonldAdapter.decoder };
}

const { detector, decoder } = entry();
const utf8 = new TextEncoder();
const URI = 'http://example.org/doc.jsonld';
const EX = 'http://example.org/ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function blobOf(text: string, uri = URI): SourceBlob {
  return { ref: { uri, tenant: 'T', workspace: 'W' }, bytes: utf8.encode(text) };
}

function decode(text: string, uri = URI, options?: JsonLdDecodeOptions): DecodeOutcome {
  return decodeJsonLd(blobOf(text, uri), options);
}

function labelsOf(
  text: string,
  uri = URI,
  options?: JsonLdDecodeOptions,
): Record<string, string>[] {
  const outcome = decode(text, uri, options);
  expect(outcome.refusals).toEqual([]);
  return outcome.chunks.map((chunk) => chunk.labels as Record<string, string>);
}

function failureOf(text: string, uri = URI, options?: JsonLdDecodeOptions): string {
  const outcome = decode(text, uri, options);
  expect(outcome.chunks, text).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  return outcome.refusals[0]?.detail as string;
}

describe('jsonld probe', () => {
  it('accepts hints, extensions and JSON-LD looking content, and refuses the rest', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(utf8.encode('x'), { formatHint: 'JSONLD' })).toMatchObject({
      ok: true,
      formatId: 'jsonld',
      confidence: 0.95,
    });
    expect(detector.probe(utf8.encode('x'), { fileName: 'a.JSONLD' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('x'), { uri: 'a.json-ld' })).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('{"@type": "ex:T"}'), {})).toMatchObject({
      ok: true,
      formatId: 'jsonld',
      confidence: 0.9,
    });
    expect(detector.probe(utf8.encode('[{"@id": "ex:1"}]'), {})).toMatchObject({ ok: true });
    expect(detector.probe(utf8.encode('{"name": "Alice"}'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(utf8.encode('[1, 2]'), {})).toMatchObject({ ok: false });
    expect(detector.probe(utf8.encode('plain words'), {})).toMatchObject({ ok: false });
  });
});

describe('jsonld decode basics', () => {
  it('expands a context and emits anchored symbol chunks per quad', () => {
    const text = `{
  "@context": {"name": "${EX}name", "knows": {"@id": "${EX}knows", "@type": "@id"}},
  "@id": "${EX}alice",
  "name": "Alice",
  "knows": "bob"
}`;
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['triple-1', 'triple-2']);
    expect(outcome.chunks.every((chunk) => chunk.kind === 'symbol')).toBe(true);
    const named = outcome.chunks.find((chunk) => chunk.labels?.predicate === `${EX}name`);
    const knows = outcome.chunks.find((chunk) => chunk.labels?.predicate === `${EX}knows`);
    expect(named?.labels).toEqual({
      subject: `${EX}alice`,
      predicate: `${EX}name`,
      object: 'Alice',
      objectKind: 'literal',
      objectDatatype: `${XSD}string`,
    });
    expect(named?.text).toBe('"name": "Alice"');
    expect([...text].slice(named!.span.start, named!.span.end).join('')).toBe(named?.text);
    expect(knows?.labels).toEqual({
      subject: `${EX}alice`,
      predicate: `${EX}knows`,
      object: 'http://example.org/bob',
      objectKind: 'iri',
    });
  });

  it('projects value, language, typed, list, reverse, graph and included forms', () => {
    const text = `{
  "@context": {
    "ex": "${EX}",
    "lang": {"@id": "ex:lang", "@language": "en"},
    "typed": {"@id": "ex:typed", "@type": "http://www.w3.org/2001/XMLSchema#integer"},
    "list": {"@id": "ex:list", "@container": "@list"},
    "knows": {"@id": "ex:knows", "@type": "@id"},
    "parent": {"@id": "ex:parent", "@type": "@id"},
    "flag": {"@id": "ex:flag", "@type": "http://www.w3.org/2001/XMLSchema#boolean"},
    "ratio": {"@id": "ex:ratio", "@type": "http://www.w3.org/2001/XMLSchema#double"},
    "json": {"@id": "ex:json", "@type": "@json"},
    "included": {"@id": "@included"},
    "nest": {"@id": "@nest", "@context": {"nested": "ex:nested"}}
  },
  "@id": "ex:root",
  "lang": "bonjour",
  "typed": 42,
  "list": ["one", "two"],
  "knows": {"@id": "ex:other", "@reverse": {"parent": {"@id": "ex:child"}}},
  "flag": true,
  "ratio": 1.5,
  "json": {"b": 1, "a": [true]},
  "included": {"@id": "ex:inc", "ex:nested": "yes"},
  "nest": {"nested": "inside"}
}`;
    const labels = labelsOf(text);
    const find = (predicate: string, object: string): Record<string, string> | undefined =>
      labels.find((label) => label.predicate === predicate && label.object === object);
    expect(find(`${EX}lang`, 'bonjour')).toMatchObject({
      objectKind: 'literal',
      objectLanguage: 'en',
    });
    expect(find(`${EX}typed`, '42')).toMatchObject({ objectDatatype: `${XSD}integer` });
    expect(find(`${EX}flag`, 'true')).toMatchObject({ objectDatatype: `${XSD}boolean` });
    expect(find(`${EX}ratio`, '1.5E0')).toMatchObject({ objectDatatype: `${XSD}double` });
    expect(find(`${EX}json`, '{"a":[true],"b":1}')).toMatchObject({
      objectDatatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#JSON',
    });
    expect(find(`${EX}nested`, 'yes')).toMatchObject({ subject: `${EX}inc` });
    expect(find(`${EX}nested`, 'inside')).toMatchObject({ subject: `${EX}root` });
    const first = labels.find((label) => label.predicate?.endsWith('first') === true);
    const rest = labels.find((label) => label.predicate?.endsWith('rest') === true);
    expect(first).toMatchObject({ object: 'one' });
    expect(rest).toMatchObject({ objectKind: 'blank' });
    const nextRest = labels.find(
      (label) => label.predicate?.endsWith('rest') === true && label.subject === rest?.object,
    );
    expect(nextRest).toMatchObject({ object: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil' });
    expect(find(`${EX}knows`, `${EX}other`)).toBeDefined();
    expect(find(`${EX}parent`, `${EX}other`)).toMatchObject({ subject: `${EX}child` });
  });

  it('produces named graph quads, direction literals and generalized RDF', () => {
    const graph = labelsOf(
      '{"@id":"http://example.org/g","@graph":[{"@id":"http://example.org/s","http://example.org/p":"o"}]}',
    );
    expect(graph).toEqual([
      {
        subject: 'http://example.org/s',
        predicate: 'http://example.org/p',
        object: 'o',
        objectKind: 'literal',
        objectDatatype: `${XSD}string`,
        graph: 'http://example.org/g',
      },
    ]);
    const i18n = labelsOf(
      '{"@id":"ex:s","ex:p":{"@value":"hello","@language":"en","@direction":"ltr"}}',
      URI,
      {
        rdfDirection: 'i18n-datatype',
      },
    );
    expect(i18n[0]).toMatchObject({
      objectDatatype: 'https://www.w3.org/ns/i18n#en_ltr',
      objectKind: 'literal',
    });
    const compound = labelsOf(
      '{"@id":"ex:s","ex:p":{"@value":"hello","@language":"en","@direction":"ltr"}}',
      URI,
      { rdfDirection: 'compound-literal' },
    );
    expect(compound.map((label) => [label.predicate, label.object])).toEqual(
      expect.arrayContaining([
        ['http://www.w3.org/1999/02/22-rdf-syntax-ns#value', 'hello'],
        ['http://www.w3.org/1999/02/22-rdf-syntax-ns#language', 'en'],
        ['http://www.w3.org/1999/02/22-rdf-syntax-ns#direction', 'ltr'],
      ]),
    );
    const generalized = labelsOf(
      '{"@context":{"term":"_:term","id":{"@id":"term","@type":"@id"}},"@id":"_:term","term":"x","id":"_:x"}',
      URI,
      { produceGeneralizedRdf: true },
    );
    expect(generalized.some((label) => label.predicate?.startsWith('_:') === true)).toBe(true);
    const plain = labelsOf(
      '{"@context":{"term":"_:term"},"@id":"_:term","term":"x","http://example.org/p":"y"}',
    );
    expect(plain.some((label) => label.predicate?.startsWith('_:') === true)).toBe(false);
    expect(plain).toHaveLength(1);
  });

  it('resolves relative references against the document IRI and drops ill-formed IRIs', () => {
    const text =
      '{"@context":{"@base":"http://example.org/base/"},"@id":"item","ex:link":{"@id":"other"},"ex:space":"x"}';
    const labels = labelsOf(text, 'http://example.org/doc.jsonld', {
      documents: {},
    });
    expect(labels.map((label) => label.subject)).toContain('http://example.org/base/item');
    const dropped = labelsOf(
      `{"@id":"${EX}ok","${EX}bad":"x","http://example.com/a b":"y","${EX}lang":{"@value":"z","@language":"a b"},"${EX}hash":"#"}`,
    );
    expect(dropped.map((label) => label.predicate)).toEqual([`${EX}bad`, `${EX}hash`]);
  });

  it('keeps spans aligned with astral characters in the source', () => {
    const emoji = '😀';
    const text = `{"@context":{"p":"${EX}p"},"@id":"${EX}s","p":"${emoji}${emoji}"}`;
    const outcome = decode(text);
    const chunk = outcome.chunks[0]!;
    expect(chunk.text).toContain(emoji);
    expect([...text].slice(chunk.span.start, chunk.span.end).join('')).toBe(chunk.text);
  });
});

describe('jsonld decode options', () => {
  it('uses an expand context document and accepts a bare context object', () => {
    const doc = '{"@id":"ex:s","p":"value"}';
    const withDocument = labelsOf(doc, URI, {
      expandContext: { '@context': { p: `${EX}p` } },
    });
    expect(withDocument[0]?.predicate).toBe(`${EX}p`);
    const withBare = labelsOf(doc, URI, { expandContext: { p: `${EX}p` } });
    expect(withBare[0]?.predicate).toBe(`${EX}p`);
    const bareDoc = '{"@id":"ex:s","ex:p":"value"}';
    const withNull = labelsOf(bareDoc, URI, { expandContext: { '@context': null } });
    expect(withNull[0]?.predicate).toBe('ex:p');
  });

  it('loads remote contexts from the injected document map, including @import and chains', () => {
    const remote = 'http://example.org/ctx.jsonld';
    const text = `{"@context":"${remote}","@id":"ex:s","name":"Alice"}`;
    const labels = labelsOf(text, URI, {
      documents: { [remote]: JSON.stringify({ '@context': { name: `${EX}name` } }) },
    });
    expect(labels[0]?.predicate).toBe(`${EX}name`);
    const imported = 'http://example.org/import.jsonld';
    const withImport = labelsOf(
      `{"@context":{"@version":1.1,"@import":"${imported}","extra":"${EX}extra"},"@id":"ex:s","name":"x","extra":"y"}`,
      URI,
      {
        documents: {
          [imported]: JSON.stringify({ '@context': { name: `${EX}name` } }),
        },
      },
    );
    expect(withImport.map((label) => label.predicate).sort()).toEqual([`${EX}extra`, `${EX}name`]);
    const arrayContext = 'http://example.org/array.jsonld';
    const fromArray = labelsOf(`{"@context":"${arrayContext}","@id":"ex:s","a":"1","b":"2"}`, URI, {
      documents: {
        [arrayContext]: JSON.stringify({
          '@context': [{ a: `${EX}a` }, { b: `${EX}b` }],
        }),
      },
    });
    expect(fromArray).toHaveLength(2);
  });

  it('honours processing mode 1.0 and the base option', () => {
    const legacy = labelsOf(
      `{"@context":{"term":"_:term","id":{"@id":"term","@type":"@id"}},"@id":"_:term","term":"x","id":"term:AppendedToBlankNode"}`,
      URI,
      { processingMode: 'json-ld-1.0', produceGeneralizedRdf: true },
    );
    expect(legacy.some((label) => label.object?.startsWith('_:') === true)).toBe(true);
    const numeric = labelsOf('{"@id":"ex:s","ex:p":1}', URI, { base: 'http://base.example/x/' });
    expect(numeric[0]?.predicate).toBe('ex:p');
    expect(
      decode(`{"@context":{"@base":"http://example.org/x/"},"@id":"a","ex:p":"v"}`, URI).refusals,
    ).toEqual([]);
    const relativeBlob = decode('{"@id":"ex:s","ex:p":"v"}', 'doc.jsonld');
    expect(relativeBlob.chunks.map((chunk) => chunk.labels?.predicate)).toEqual(['ex:p']);
  });
});

describe('jsonld refusals', () => {
  it('refuses empty and malformed sources by name', () => {
    expect(decode('   ').refusals).toEqual([
      { reason: 'empty', detail: 'jsonld source has no content' },
    ]);
    expect(decode('{"@id":"http://example.org/only"}').refusals).toEqual([
      { reason: 'empty', detail: 'jsonld source has no triples' },
    ]);
    expect(failureOf('{"@id": }')).toContain('jsonld: invalid JSON:');
  });

  it('names each JSON-LD processing failure with its specification code', () => {
    const failures: [string, string, JsonLdDecodeOptions?][] = [
      ['{"@context":{"@id":"ex:x"}}', 'keyword redefinition'],
      ['{"@context":{"":"ex:x"}}', 'invalid term definition'],
      ['{"@context":{"a":{"@id":"ex:a","nope":1}}}', 'invalid term definition'],
      ['{"@context":{"a":{"@id":"ex:a","@prefix":"yes"}}}', 'invalid @prefix value'],
      ['{"@context":{"ex:a":{"@id":"ex:a","@prefix":true}}}', 'invalid term definition'],
      ['{"@context":{"a":{"@id":"@context"}}}', 'invalid keyword alias'],
      ['{"@context":{"a":{"@reverse":"ex:a","@id":"ex:b"}}}', 'invalid reverse property'],
      ['{"@context":{"a":{"@reverse":"ex:a","@nest":"@nest"}}}', 'invalid reverse property'],
      ['{"@context":{"a":{"@reverse":"ex:a","@container":"@list"}}}', 'invalid reverse property'],
      ['{"@context":{"a":{"@reverse":1}}}', 'invalid IRI mapping'],
      [
        '{"@context":{"a":{"@id":"ex:a","@type":"@json"}}}',
        'invalid type mapping',
        { processingMode: 'json-ld-1.0' },
      ],
      ['{"@context":{"a":{"@id":"ex:a","@type":1}}}', 'invalid type mapping'],
      ['{"@context":{"a":{"@id":"ex:a","@type":"relative"}}}', 'invalid type mapping'],
      ['{"@context":{"a":{"@id":"ex:a","@container":"bad"}}}', 'invalid container mapping'],
      [
        '{"@context":{"a":{"@id":"ex:a","@container":["@list","@set"]}}}',
        'invalid container mapping',
      ],
      ['{"@context":{"a":{"@id":"ex:a","@nest":"@id"}}}', 'invalid @nest value'],
      ['{"@context":{"a":{"@id":"ex:a","@nest":1}}}', 'invalid @nest value'],
      ['{"@context":{"a":{"@id":"ex:a","@language":5}}}', 'invalid language mapping'],
      ['{"@context":{"@direction":"up"}}', 'invalid base direction'],
      ['{"@context":{"@base":5}}', 'invalid base IRI'],
      ['{"@context":{"@vocab":5}}', 'invalid vocab mapping'],
      ['{"@context":{"@vocab":"rel"}}', 'invalid vocab mapping', { processingMode: 'json-ld-1.0' }],
      ['{"@context":{"@version":1.2}}', 'invalid @version value'],
      [
        '{"@context":{"@version":1.1}}',
        'processing mode conflict',
        { processingMode: 'json-ld-1.0' },
      ],
      ['{"@context":5}', 'invalid local context'],
      ['{"@context":{"@import":5}}', 'invalid @import value'],
      ['{"@context":{"@import":"http://example.org/missing"}}', 'loading remote context failed'],
      ['{"@context":{"@import":"http://example.org/noctx"}}', 'invalid remote context'],
      ['{"@context":{"@propagate":"yes"}}', 'invalid @propagate value'],
      [
        '{"@context":{"@direction":"ltr"}}',
        'invalid context entry',
        { processingMode: 'json-ld-1.0' },
      ],
      ['{"@context":{"a":{"@id":"ex:a","@context":5}}}', 'invalid scoped context'],
      ['{"@context":{"a":{"@id":"ex:a"}},"@id":5}', 'invalid @id value'],
      ['{"@id":"ex:s","@type":[1]}', 'invalid type value'],
      ['{"@id":"ex:s","@index":5}', 'invalid @index value'],
      ['{"@id":"ex:s","@reverse":"ex:p"}', 'invalid @reverse value'],
      ['{"@id":"ex:s","@reverse":{"@id":"ex:p"}}', 'invalid reverse property map'],
      ['{"@id":"ex:s","@reverse":{"ex:p":{"@value":"v"}}}', 'invalid reverse property value'],
      ['{"@id":"ex:s","@included":"scalar"}', 'invalid @included value'],
      ['{"@id":"ex:s","@graph":"scalar"}', 'invalid @graph value'],
      ['{"@id":"ex:s","@value":"v","@language":"en","@type":"ex:t"}', 'invalid value object'],
      ['{"@id":"ex:s","@value":{"a":1}}', 'invalid value object value'],
      ['{"@id":"ex:s","@value":"v","@language":"en","@type":["ex:t"]}', 'invalid value object'],
      ['{"@id":"ex:s","@value":"v","@type":["ex:t","ex:u"]}', 'invalid typed value'],
      ['{"ex:p":{"@value":"v","@type":"http://example.com/a b"}}', 'invalid typed value'],
      ['{"@id":"ex:s","@list":["a"],"ex:p":"b"}', 'invalid set or list object'],
      ['{"ex:p":{"@list":[{"@list":["a"]}]}}', 'list of lists', { processingMode: 'json-ld-1.0' }],
      [
        '[{"@context":{"p":"ex:p"},"@id":"ex:a","@index":"one","p":"a"},{"@context":{"p":"ex:p"},"@id":"ex:a","@index":"two","p":"b"}]',
        'conflicting indexes',
      ],
    ];
    const documents = {
      'http://example.org/noctx': JSON.stringify({ other: 'no @context' }),
      'http://example.org/noctx2': JSON.stringify({ '@context': 5 }),
    };
    const failuresWithDocs = failures.map(([text, code, options]) => {
      const base = options ?? {};
      return [text, code, { ...base, documents }] as [string, string, JsonLdDecodeOptions];
    });
    for (const [text, code, options] of failuresWithDocs) {
      const detail = failureOf(text, URI, options);
      expect(detail, text).toContain(`jsonld: ${code}:`);
    }
  });

  it('refuses colliding keywords, remote context chains and invalid value objects', () => {
    const colliding = failureOf(
      '{"@context":{"id":"@id","identifier":"@id"},"id":"ex:a","identifier":"ex:b"}',
    );
    expect(colliding).toContain('jsonld: colliding keywords:');
    const cycle = 'http://example.org/cycle';
    const recursive = failureOf('{"@context":"http://example.org/cycle"}', URI, {
      documents: { [cycle]: JSON.stringify({ '@context': cycle }) },
    });
    expect(recursive).toContain('jsonld: context overflow:');
    const legacyRecursive = failureOf('{"@context":"http://example.org/cycle"}', URI, {
      documents: { [cycle]: JSON.stringify({ '@context': cycle }) },
      processingMode: 'json-ld-1.0',
    });
    expect(legacyRecursive).toContain('jsonld: recursive context inclusion:');
    const chain: Record<string, string> = {};
    for (let index = 0; index < 12; index += 1) {
      chain[`http://example.org/c${index}`] = JSON.stringify({
        '@context': `http://example.org/c${index + 1}`,
      });
    }
    chain['http://example.org/c12'] = JSON.stringify({ '@context': { p: 'ex:p' } });
    expect(failureOf('{"@context":"http://example.org/c0"}', URI, { documents: chain })).toContain(
      'jsonld: context overflow:',
    );
  });

  it('refuses protected term redefinition and context nullification', () => {
    expect(
      failureOf('{"@context":[{"@version":1.1,"@protected":true,"p":"ex:p"},{"p":"ex:q"}]}'),
    ).toContain('jsonld: protected term redefinition:');
    expect(
      failureOf('{"@context":[{"@version":1.1,"@protected":true,"p":"ex:p"},null]}'),
    ).toContain('jsonld: invalid context nullification:');
  });
});

describe('jsonld adapter surface', () => {
  it('registers the format, version and capabilities and decodes through the Decoder contract', () => {
    expect(decoder.formatId).toBe('jsonld');
    expect(decoder.version).toBe('1');
    expect(decoder.capabilities).toEqual(['span-addressable', 'streaming']);
    expect(detector.id).toBe('jsonld-detector');
    const outcome = decoder.decode(blobOf('{"@id":"ex:s","ex:p":"v"}'), {
      sourceHash: 'h',
      graph: 'g',
    });
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.labels?.subject).toBe('ex:s');
  });
});
