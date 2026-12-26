/**
 * The tsv adapter: the shared delimited row loop behind a tab delimiter.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { tsvAdapter } from '../adapters/structured/tsv.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.tsv', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (tsvAdapter.detector === undefined || tsvAdapter.decoder === undefined) {
    throw new Error('tsv adapter fixture is incomplete');
  }
  return { detector: tsvAdapter.detector, decoder: tsvAdapter.decoder };
}

describe('tsv adapter', () => {
  it('probes by hint, extension and content, and refuses other text', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'TSV' })).toMatchObject({
      ok: true,
      formatId: 'tsv',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'table.TAB' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('a\tb\n1\t2\n'), {})).toMatchObject({
      ok: true,
      confidence: 0.7,
    });
    expect(detector.probe(bytesOf('a,b\n1,2\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('single column only\nrow two\n'), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(bytesOf('  \n'), {})).toMatchObject({ ok: false });
  });

  it('decodes header and rows with cells and names blank columns', () => {
    const { decoder } = entry();
    const text = 'name\t\tnote\nAda\t1\t"a\tb"\n\nBob\t2\t"say ""hi"""\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(3);
    expect(outcome.chunks[0]).toEqual({
      id: 'header',
      kind: 'block',
      span: { start: 0, end: 10 },
      text: 'name\t\tnote',
      labels: { role: 'header' },
    });
    expect(outcome.chunks[1]?.cells).toEqual({ name: 'Ada', 'column-2': '1', note: 'a\tb' });
    expect(outcome.chunks[2]?.cells).toEqual({ name: 'Bob', 'column-2': '2', note: 'say "hi"' });
    expect(outcome.chunks[2]?.text).toBe('Bob\t2\t"say ""hi"""');
  });

  it('refuses empty sources, unclosed quotes and rows of the wrong width', () => {
    const { decoder } = entry();
    expect(decoder.decode(blobOf('\n\n'), ctx).refusals).toEqual([
      { reason: 'empty', detail: 'tsv source has no rows' },
    ]);
    expect(decoder.decode(blobOf('a\t"b\n1\t2'), ctx).refusals).toEqual([
      { reason: 'decode-failed', detail: 'line 1: unclosed quote in header' },
    ]);
    const outcome = decoder.decode(blobOf('a\tb\n1\t"2\n3\t4\t5\n6\t7'), ctx);
    expect(outcome.chunks).toHaveLength(2);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'line 2: unclosed quote' },
      { reason: 'decode-failed', detail: 'line 3: expected 2 fields, found 3' },
    ]);
  });
});
