/**
 * The SPARQL Results CSV (`sparql-csv`) adapter: probing that stays under generic csv, the header
 * block plus per-line row chunks, per-line structural refusals, and the header checks.
 */
import { describe, expect, it } from 'vitest';
import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { sparqlCsvAdapter } from '../adapters/structured/sparql-csv.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.csv', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (sparqlCsvAdapter.detector === undefined || sparqlCsvAdapter.decoder === undefined) {
    throw new Error('sparql-csv adapter fixture is incomplete');
  }
  return { detector: sparqlCsvAdapter.detector, decoder: sparqlCsvAdapter.decoder };
}

function decode(text: string): DecodeOutcome {
  return entry().decoder.decode(blobOf(text), ctx);
}

describe('sparql-csv probe', () => {
  it('accepts an explicit hint at 0.99 and a term-shaped table at 0.65', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'SPARQL-CSV' })).toMatchObject({
      ok: true,
      formatId: 'sparql-csv',
      confidence: 0.99,
    });
    expect(detector.probe(bytesOf('s,v\nhttp://example.org/s,1\n'), {})).toMatchObject({
      ok: true,
      formatId: 'sparql-csv',
      confidence: 0.65,
    });
    expect(detector.probe(bytesOf('s, v\n_:b1,"x"\n'), {})).toMatchObject({
      ok: true,
      confidence: 0.65,
    });
  });

  it('declines generic tables, malformed headers and tables without term shapes', () => {
    const { detector } = entry();
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['single header line', 's,v\n'],
      ['blank lines only', '\n \n'],
      ['header with a dash', 's-1,v\nhttp://example.org/s,1\n'],
      ['unclosed header quote', '"s,v\nhttp://example.org/s,1\n'],
      ['ragged row', 's,v\nhttp://example.org/s\n'],
      ['unclosed row quote', 's,v\n"http://example.org/s,1\n'],
      ['no term-shaped cell', 's,v\n1,2\n'],
      ['plain prose', 'hello, world\n'],
    ];
    for (const [name, text] of cases) {
      expect(detector.probe(bytesOf(text), {}), name).toMatchObject({
        ok: false,
        refusal: { reason: 'signature-mismatch', detail: 'content does not match sparql-csv' },
      });
    }
    // A `.csv` file name does not select the SPARQL result reader: content alone keeps it at 0.65,
    // below the generic csv detector's 0.7.
    expect(
      detector.probe(bytesOf('s,v\nhttp://example.org/s,1\n'), { fileName: 'a.csv' }),
    ).toMatchObject({
      ok: true,
      confidence: 0.65,
    });
  });
});

describe('sparql-csv decode', () => {
  const { decoder } = entry();

  it('emits a header block and one row per line with raw cells and no invented kinds', () => {
    const text = ['s,v , n', 'http://example.org/s1,"hi, there",', '_:b1,"a ""quote""",7'].join(
      '\n',
    );
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.kind])).toEqual([
      ['head', 'block'],
      ['row-1', 'row'],
      ['row-2', 'row'],
    ]);
    expect(outcome.chunks[0]).toMatchObject({
      text: 's,v , n',
      labels: { role: 'header', variables: '["s","v","n"]' },
    });
    expect(outcome.chunks[1]?.cells).toEqual({
      s: 'http://example.org/s1',
      v: 'hi, there',
      n: '',
    });
    expect(outcome.chunks[1]?.labels).toEqual({});
    expect(outcome.chunks[2]?.cells).toEqual({
      s: '_:b1',
      v: 'a "quote"',
      n: '7',
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
    }
    expect(outcome.chunks[1]?.text).toBe('http://example.org/s1,"hi, there",');
  });

  it('decodes a header-only table and skips blank lines', () => {
    const text = '\ns , v\r\n\r\n';
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]).toMatchObject({
      id: 'head',
      text: 's , v',
      labels: { role: 'header', variables: '["s","v"]' },
    });
  });

  it('reports declared capabilities and version', () => {
    expect(decoder.formatId).toBe('sparql-csv');
    expect(decoder.version).toBe('1');
    expect(decoder.capabilities).toEqual(['span-addressable', 'stable-row-id']);
  });

  it('refuses an empty source, a broken header and repeated variables', () => {
    for (const text of ['', ' \n\t\n']) {
      const outcome = decode(text);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([
        { reason: 'empty', detail: 'sparql-csv source has no rows' },
      ]);
    }
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['"s,v\n1,2\n', 'sparql-csv: line 1: unclosed quote in header'],
      ['s,,v\n1,2,3\n', 'sparql-csv: header has an empty variable name'],
      ['s, ,v\n1,2,3\n', 'sparql-csv: header has an empty variable name'],
      ['s,s\n1,2\n', 'sparql-csv: header repeats a variable name'],
    ];
    for (const [text, detail] of cases) {
      const outcome = decode(text);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals).toEqual([{ reason: 'decode-failed', detail }]);
    }
  });

  it('refuses a wrong-width row and an unclosed-quote row by line and keeps the rest', () => {
    const text = ['s,v', 'only-one', '"open,2', 'ok,3', '4,5,6'].join('\n');
    const outcome = decode(text);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'sparql-csv: line 2: expected 2 fields, found 1' },
      { reason: 'decode-failed', detail: 'sparql-csv: line 3: unclosed quote' },
      { reason: 'decode-failed', detail: 'sparql-csv: line 5: expected 2 fields, found 3' },
    ]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['head', 'row-1']);
    expect(outcome.chunks[1]?.cells).toEqual({ s: 'ok', v: '3' });
    expect(outcome.chunks[1]?.text).toBe('ok,3');
  });
});
