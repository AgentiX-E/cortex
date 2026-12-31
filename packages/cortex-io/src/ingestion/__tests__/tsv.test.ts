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

  it('decodes header and rows, keeping quotes and unescaping control characters', () => {
    const { decoder } = entry();
    const text =
      'name\t\tnote\nAda\t1\ta\\tb\n\nBob\t2\tsay "hi"\nCid\t3\tline\\nbreak back\\\\slash trail\\\nDee\t4\tx\\ty unknown\\q\nEve\t5\tcr\\rhere\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(6);
    expect(outcome.chunks[0]).toEqual({
      id: 'header',
      kind: 'block',
      span: { start: 0, end: 10 },
      text: 'name\t\tnote',
      labels: { role: 'header' },
    });
    expect(outcome.chunks[1]?.cells).toEqual({ name: 'Ada', 'column-2': '1', note: 'a\tb' });
    expect(outcome.chunks[2]?.cells).toEqual({ name: 'Bob', 'column-2': '2', note: 'say "hi"' });
    expect(outcome.chunks[3]?.cells).toEqual({
      name: 'Cid',
      'column-2': '3',
      note: 'line\nbreak back\\slash trail\\',
    });
    expect(outcome.chunks[4]?.cells).toEqual({
      name: 'Dee',
      'column-2': '4',
      note: 'x\ty unknown\\q',
    });
    expect(outcome.chunks[5]?.cells).toEqual({
      name: 'Eve',
      'column-2': '5',
      note: 'cr\rhere',
    });
  });

  it('refuses empty sources and rows of the wrong width', () => {
    const { decoder } = entry();
    expect(decoder.decode(blobOf('\n\n'), ctx).refusals).toEqual([
      { reason: 'empty', detail: 'tsv source has no rows' },
    ]);
    const outcome = decoder.decode(blobOf('a\tb\n1\n3\t4\t5\n6\t7'), ctx);
    expect(outcome.chunks).toHaveLength(2);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'line 2: expected 2 fields, found 1' },
      { reason: 'decode-failed', detail: 'line 3: expected 2 fields, found 3' },
    ]);
  });
});
