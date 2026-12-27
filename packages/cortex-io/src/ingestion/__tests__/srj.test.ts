/**
 * The SPARQL Results JSON (`srj`) adapter: probing, the shared result-table chunk shape, RDF 1.2
 * triple terms, and every named `srj:` refusal.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { srjAdapter } from '../adapters/structured/srj.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.srj', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (srjAdapter.detector === undefined || srjAdapter.decoder === undefined) {
    throw new Error('srj adapter fixture is incomplete');
  }
  return { detector: srjAdapter.detector, decoder: srjAdapter.decoder };
}

function decode(text: string): DecodeOutcome {
  return entry().decoder.decode(blobOf(text), ctx);
}

function failureOf(text: string): string {
  const outcome = decode(text);
  expect(outcome.chunks, text).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  return outcome.refusals[0]?.detail as string;
}

describe('srj probe', () => {
  it('accepts hints, extensions and result-document content, and refuses the rest', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SRJ' })).toMatchObject({
      ok: true,
      formatId: 'srj',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'answers.SRJ' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { uri: 'answers.srj' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('{"head":{"vars":[]},"boolean":true}'), {})).toMatchObject({
      ok: true,
      formatId: 'srj',
      confidence: 0.9,
    });
    expect(
      detector.probe(bytesOf('  {"head": {"vars": []}, "results": {"bindings": []}}'), {}),
    ).toMatchObject({ ok: true, confidence: 0.9 });
    expect(detector.probe(bytesOf('{"head":{"vars":[]}}'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch', detail: 'content does not match srj' },
    });
    expect(detector.probe(bytesOf('[{"head":{},"boolean":true}]'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({ ok: false });
  });
});

describe('srj decode', () => {
  const { decoder } = entry();

  it('emits a head block and one row per binding object with typed cells and labels', () => {
    const document = {
      head: { vars: ['s', 'v', 'n', 't', 'missing'], links: ['http://example.org/meta'] },
      results: {
        bindings: [
          {
            s: { type: 'uri', value: 'http://example.org/s1' },
            v: { type: 'literal', value: 'hi 😀' },
            n: { type: 'bnode', value: 'b1' },
            t: {
              type: 'triple',
              value: {
                subject: { type: 'uri', value: 'http://example.org/s' },
                predicate: { type: 'uri', value: 'http://example.org/p' },
                object: { type: 'literal', value: 'o', 'xml:lang': 'en', 'its:dir': 'ltr' },
              },
            },
          },
          {
            v: { type: 'literal', value: 'bonjour', 'xml:lang': 'fr' },
            x: { type: 'literal', value: '7', datatype: `${XSD}integer` },
          },
        ],
      },
    };
    const text = JSON.stringify(document, null, 2);
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.kind])).toEqual([
      ['head', 'block'],
      ['row-1', 'row'],
      ['row-2', 'row'],
    ]);
    expect(outcome.chunks[0]?.labels).toEqual({
      role: 'header',
      variables: '["s","v","n","t","missing"]',
    });
    expect(outcome.chunks[1]?.cells).toEqual({
      s: 'http://example.org/s1',
      v: 'hi 😀',
      n: '_:b1',
      t: '<<( <http://example.org/s> <http://example.org/p> "o"@en--ltr )>>',
      missing: '',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      's.kind': 'uri',
      'v.kind': 'literal',
      'n.kind': 'bnode',
      't.kind': 'triple',
    });
    expect(outcome.chunks[2]?.cells).toEqual({
      s: '',
      v: 'bonjour',
      n: '',
      t: '',
      missing: '',
      x: '7',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      'v.kind': 'literal',
      'v.language': 'fr',
      'x.kind': 'literal',
      'x.datatype': `${XSD}integer`,
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
    }
    expect(outcome.chunks[0]?.text.startsWith('{')).toBe(true);
  });

  it('reads nested triple terms and literal directions', () => {
    const document = {
      head: { vars: ['t'] },
      results: {
        bindings: [
          {
            t: {
              type: 'triple',
              value: {
                subject: { type: 'bnode', value: 'b0' },
                predicate: { type: 'uri', value: 'http://example.org/p' },
                object: {
                  type: 'triple',
                  value: {
                    subject: { type: 'uri', value: 'http://example.org/s' },
                    predicate: { type: 'uri', value: 'http://example.org/q' },
                    object: { type: 'literal', value: 'inner', 'its:dir': 'rtl' },
                  },
                },
              },
            },
          },
        ],
      },
    };
    const outcome = decoder.decode(blobOf(JSON.stringify(document)), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[1]?.cells?.['t']).toBe(
      '<<( _:b0 <http://example.org/p> <<( <http://example.org/s> <http://example.org/q> "inner" )>> )>>',
    );
    expect(outcome.chunks[1]?.labels).toEqual({ 't.kind': 'triple' });
  });

  it('projects an ASK result to one boolean row and accepts a head without vars', () => {
    for (const [word, cell] of [
      [true, 'true'],
      [false, 'false'],
    ] as const) {
      const text = JSON.stringify({ head: {}, boolean: word });
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.refusals).toEqual([]);
      expect(outcome.chunks[0]?.labels).toEqual({ role: 'header', variables: '[]' });
      expect(outcome.chunks[1]).toMatchObject({
        id: 'row-1',
        kind: 'row',
        cells: { boolean: cell },
        labels: { 'boolean.kind': 'boolean' },
      });
      for (const chunk of outcome.chunks) {
        expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
      }
    }
  });

  it('reports declared capabilities and version', () => {
    expect(decoder.formatId).toBe('srj');
    expect(decoder.version).toBe('1');
    expect(decoder.capabilities).toEqual(['span-addressable', 'stable-row-id']);
  });

  it('refuses an empty source with an empty reason', () => {
    for (const text of ['', ' \n\t ']) {
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'srj source has no content' }]);
    }
  });

  it('refuses malformed JSON with the parser message', () => {
    const detail = failureOf('{"head":}');
    expect(detail.startsWith('srj: ')).toBe(true);
    expect(detail.length).toBeGreaterThan(5);
  });

  it('refuses every structural violation by name', () => {
    const term = (t: unknown): string =>
      JSON.stringify({ head: { vars: ['x'] }, results: { bindings: [{ x: t }] } });
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ['root is not an object', '[]', 'result document must be an object'],
      ['missing head', '{"boolean":true}', 'missing head'],
      ['head is not an object', '{"head":1,"boolean":true}', 'head must be an object'],
      [
        'vars is not an array',
        '{"head":{"vars":"s"},"boolean":true}',
        'head.vars must be an array',
      ],
      [
        'vars has a non-string entry',
        '{"head":{"vars":[1]},"boolean":true}',
        'head.vars entries must be non-empty strings',
      ],
      [
        'vars has an empty entry',
        '{"head":{"vars":[""]},"boolean":true}',
        'head.vars entries must be non-empty strings',
      ],
      [
        'both results and boolean',
        '{"head":{},"boolean":true,"results":{"bindings":[]}}',
        'result carries both results and boolean',
      ],
      ['neither results nor boolean', '{"head":{}}', 'result carries neither results nor boolean'],
      ['boolean is not a boolean', '{"head":{},"boolean":"true"}', 'boolean must be true or false'],
      ['results is not an object', '{"head":{},"results":[]}', 'results must be an object'],
      ['bindings missing', '{"head":{},"results":{}}', 'results.bindings must be an array'],
      [
        'bindings is not an array',
        '{"head":{},"results":{"bindings":{}}}',
        'results.bindings must be an array',
      ],
      [
        'binding is not an object',
        '{"head":{},"results":{"bindings":[1]}}',
        'binding must be an object',
      ],
      ['term is not an object', term(1), 'binding "x" must be an object'],
      ['term without type', term({ value: 'v' }), 'binding "x".type is required'],
      [
        'term type is not a string',
        term({ type: 1, value: 'v' }),
        'binding "x".type must be a string',
      ],
      [
        'term type unknown',
        term({ type: 'quad', value: 'v' }),
        'binding "x".type "quad" is not a SPARQL result term type',
      ],
      ['uri without value', term({ type: 'uri' }), 'binding "x".value is required'],
      [
        'uri value is not a string',
        term({ type: 'uri', value: 1 }),
        'binding "x".value must be a string',
      ],
      ['bnode without value', term({ type: 'bnode' }), 'binding "x".value is required'],
      ['literal without value', term({ type: 'literal' }), 'binding "x".value is required'],
      [
        'literal language is not a string',
        term({ type: 'literal', value: 'v', 'xml:lang': 1 }),
        'binding "x".xml:lang must be a string',
      ],
      [
        'literal datatype is not a string',
        term({ type: 'literal', value: 'v', datatype: 1 }),
        'binding "x".datatype must be a string',
      ],
      [
        'literal direction is not a string',
        term({ type: 'literal', value: 'v', 'its:dir': 1 }),
        'binding "x".its:dir must be a string',
      ],
      [
        'literal direction is invalid',
        term({ type: 'literal', value: 'v', 'its:dir': 'auto' }),
        'binding "x".its:dir must be ltr or rtl',
      ],
      [
        'triple value is not an object',
        term({ type: 'triple', value: 1 }),
        'binding "x".value must be an object',
      ],
      ['triple value is missing', term({ type: 'triple' }), 'missing binding "x".value'],
      [
        'triple subject is missing',
        term({
          type: 'triple',
          value: {
            predicate: { type: 'uri', value: 'p' },
            object: { type: 'uri', value: 'o' },
          },
        }),
        'missing binding "x".subject',
      ],
      [
        'triple subject is not an object',
        term({
          type: 'triple',
          value: {
            subject: 1,
            predicate: { type: 'uri', value: 'p' },
            object: { type: 'uri', value: 'o' },
          },
        }),
        'binding "x".subject must be an object',
      ],
    ];
    for (const [name, text, detail] of cases) {
      expect(failureOf(text), name).toBe(`srj: ${detail}`);
    }
  });
});
