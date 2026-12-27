/**
 * The SPARQL Results TSV (`sparql-tsv`) adapter: probing, typed cells from the TSV term syntax,
 * numeric and boolean shorthand, escapes, and every named `sparql-tsv:` refusal.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { sparqlTsvAdapter } from '../adapters/structured/sparql-tsv.js';

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.tsv', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (sparqlTsvAdapter.detector === undefined || sparqlTsvAdapter.decoder === undefined) {
    throw new Error('sparql-tsv adapter fixture is incomplete');
  }
  return { detector: sparqlTsvAdapter.detector, decoder: sparqlTsvAdapter.decoder };
}

function decode(text: string): DecodeOutcome {
  return entry().decoder.decode(blobOf(text), ctx);
}

function failureOf(text: string): { reason: string; detail: string } {
  const outcome = decode(text);
  expect(outcome.chunks, text).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  return outcome.refusals[0] as { reason: string; detail: string };
}

describe('sparql-tsv probe', () => {
  it('accepts an explicit hint at 0.99 and a ?var header at 0.8', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SPARQL-TSV' })).toMatchObject({
      ok: true,
      formatId: 'sparql-tsv',
      confidence: 0.99,
    });
    expect(detector.probe(bytesOf('?s\t?v\n'), {})).toMatchObject({
      ok: true,
      formatId: 'sparql-tsv',
      confidence: 0.8,
    });
    expect(detector.probe(bytesOf('$s\t?v\n<http://a>\t"x"\n'), {})).toMatchObject({
      ok: true,
      confidence: 0.8,
    });
  });

  it('declines headers that are not tab-separated ?variables', () => {
    const { detector } = entry();
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['one field without a tab', '?s\n'],
      ['space-separated header', '?s ?v\n'],
      ['blank lines only', '\n \n'],
      ['header field without a sigil', '?s\tbad\n'],
      ['empty variable name', '?\t?v\n'],
    ];
    for (const [name, text] of cases) {
      expect(detector.probe(bytesOf(text), {}), name).toMatchObject({
        ok: false,
        refusal: { reason: 'signature-mismatch', detail: 'content does not match sparql-tsv' },
      });
    }
  });
});

describe('sparql-tsv decode', () => {
  const { decoder } = entry();

  it('emits a header block and one typed row per line with the shared labels', () => {
    const text = [
      '?s\t$v\t?n\t?b\t?missing',
      '<http://example.org/s1>\t"hi"@en-US--ltr\t_:b1\ttrue\t',
      '<http://example.org/\\u0041>\t"x"@fr\t_:b2\t1.5e2\t',
    ].join('\n');
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.kind])).toEqual([
      ['head', 'block'],
      ['row-1', 'row'],
      ['row-2', 'row'],
    ]);
    expect(outcome.chunks[0]).toMatchObject({
      text: '?s\t$v\t?n\t?b\t?missing',
      labels: { role: 'header', variables: '["s","v","n","b","missing"]' },
    });
    expect(outcome.chunks[1]?.cells).toEqual({
      s: 'http://example.org/s1',
      v: 'hi',
      n: '_:b1',
      b: 'true',
      missing: '',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      's.kind': 'uri',
      'v.kind': 'literal',
      'v.language': 'en-US',
      'v.direction': 'ltr',
      'n.kind': 'bnode',
      'b.kind': 'literal',
      'b.datatype': `${XSD}boolean`,
    });
    expect(outcome.chunks[2]?.cells).toEqual({
      s: 'http://example.org/A',
      v: 'x',
      n: '_:b2',
      b: '1.5e2',
      missing: '',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      's.kind': 'uri',
      'v.kind': 'literal',
      'v.language': 'fr',
      'n.kind': 'bnode',
      'b.kind': 'literal',
      'b.datatype': `${XSD}double`,
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
    }
  });

  it('decodes escapes, blank-node labels and datatype IRIs', () => {
    const text = [
      '?uri\t?bn\t?lit\t?dt',
      `<http://example.org/\\U0001F600>\t_:a.b-c\t"a\\tb\\nc\\rd\\fe\\bf\\"g\\'h\\\\i\\u0041"@de--rtl\t"7"^^<${XSD}integer>`,
    ].join('\n');
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[1]?.cells).toEqual({
      uri: 'http://example.org/😀',
      bn: '_:a.b-c',
      lit: 'a\tb\nc\rd\fe\bf"g\'h\\iA',
      dt: '7',
    });
    expect(outcome.chunks[1]?.labels).toEqual({
      'uri.kind': 'uri',
      'bn.kind': 'bnode',
      'lit.kind': 'literal',
      'lit.language': 'de',
      'lit.direction': 'rtl',
      'dt.kind': 'literal',
      'dt.datatype': `${XSD}integer`,
    });
    const astral = decode('?v\n"\\U0001F600"');
    expect(astral.refusals).toEqual([]);
    expect(astral.chunks[1]?.cells).toEqual({ v: '😀' });
  });

  it('reads the numeric and boolean shorthand into xsd datatypes', () => {
    const rows = [
      ['4', `${XSD}integer`],
      ['-4', `${XSD}integer`],
      ['+4', `${XSD}integer`],
      ['3.5', `${XSD}decimal`],
      ['3.', `${XSD}decimal`],
      ['.5', `${XSD}decimal`],
      ['-0.25', `${XSD}decimal`],
      ['1.0e6', `${XSD}double`],
      ['1E6', `${XSD}double`],
      ['.5e2', `${XSD}double`],
      ['1.e-3', `${XSD}double`],
      ['+2.5e+2', `${XSD}double`],
      ['-1e2', `${XSD}double`],
      ['true', `${XSD}boolean`],
      ['false', `${XSD}boolean`],
    ];
    const text = ['?v', ...rows.map(([token]) => token)].join('\n');
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(
      outcome.chunks
        .slice(1)
        .map((chunk) => [
          chunk.cells?.['v'],
          chunk.labels?.['v.kind'],
          chunk.labels?.['v.datatype'],
        ]),
    ).toEqual(rows.map(([token, datatype]) => [token, 'literal', datatype]));
  });

  it('decodes a header-only result and keeps line numbers across blank lines', () => {
    const headerOnly = decode('?s\t?v\n');
    expect(headerOnly.refusals).toEqual([]);
    expect(headerOnly.chunks.map((chunk) => chunk.id)).toEqual(['head']);
    const outcome = decode('?s\t?v\n\n1\n');
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'sparql-tsv: line 3: expected 2 fields, found 1' },
    ]);
  });

  it('reports declared capabilities and version', () => {
    expect(decoder.formatId).toBe('sparql-tsv');
    expect(decoder.version).toBe('1');
    expect(decoder.capabilities).toEqual(['span-addressable', 'stable-row-id']);
  });

  it('refuses an empty source and malformed headers', () => {
    for (const text of ['', ' \n\t\n']) {
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([
        { reason: 'empty', detail: 'sparql-tsv source has no content' },
      ]);
    }
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['s\tv', 'sparql-tsv: header field "s" is not a ?variable'],
      ['?\tv', 'sparql-tsv: header field "?" is not a ?variable'],
      ['?s\t$s', 'sparql-tsv: header repeats variable "s"'],
      ['?s\t?s', 'sparql-tsv: header repeats variable "s"'],
    ];
    for (const [text, detail] of cases) {
      expect(failureOf(text)).toEqual({ reason: 'decode-failed', detail });
    }
  });

  it('refuses every malformed cell term by line and column', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['abc', 'invalid term "abc"'],
      ['TRUE', 'invalid term "TRUE"'],
      ['1e', 'invalid term "1e"'],
      ['.', 'invalid term "."'],
      ['1..2', 'invalid term "1..2"'],
      ['<http://x', 'unterminated IRI'],
      ['<http://x y>', 'character " " is not allowed in an IRI'],
      ['<http://x{y}>', 'character "{" is not allowed in an IRI'],
      ['<http://x/\\q>', 'only unicode escapes are allowed in an IRI'],
      ['<http://x/\\uZZZZ>', 'invalid unicode escape'],
      ['<http://x/\\u12>', 'invalid unicode escape'],
      ['<http://x/\\uD800>', 'invalid unicode escape'],
      ['<http://x/\\U00110000>', 'invalid unicode escape'],
      ['<http://x>a', 'trailing content after an IRI'],
      ['_:', 'invalid blank node label "_:"'],
      ['_:a.', 'invalid blank node label "_:a."'],
      ['_:a b', 'invalid blank node label "_:a b"'],
      ['"abc', 'unterminated string literal'],
      ['"a\rb"', 'newline inside a literal'],
      ['"\\q"', 'unknown string escape "\\q"'],
      ['"\\u12"', 'invalid unicode escape'],
      ['"a"x', 'unexpected suffix "x" after a literal'],
      ['"a"@', 'invalid language tag "@"'],
      ['"a"@en--xx', 'invalid language tag "@en--xx"'],
      ['"a"@1en', 'invalid language tag "@1en"'],
      ['"a"^^http://x', 'datatype must be an IRI in angle brackets'],
      [`"a"^^<http://x>tail`, 'trailing content after a datatype'],
      ['"a"^^<http://x', 'unterminated IRI'],
    ];
    for (const [token, detail] of cases) {
      expect(failureOf(`?v\n${token}`), token).toEqual({
        reason: 'decode-failed',
        detail: `sparql-tsv: line 2 column 1: ${detail}`,
      });
    }
    expect(failureOf('?a\t?b\n<http://ok>\tabc').detail).toBe(
      'sparql-tsv: line 2 column 2: invalid term "abc"',
    );
    expect(failureOf('?a\t?b\n<http://ok>').detail).toBe(
      'sparql-tsv: line 2: expected 2 fields, found 1',
    );
  });
});
