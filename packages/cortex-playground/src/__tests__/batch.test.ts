/**
 * Batch upload readings: the per-file readings kept unchanged, the collection counts, the cap
 * rules and the closed summary tree.
 */
import { describe, expect, it } from 'vitest';

import { MAX_BATCH_FILES, batchComponent, readBatch } from '../index.js';
import type { BatchReading } from '../index.js';

const TURTLE = '@prefix ex: <http://example.org/> .\nex:a ex:b "c" .\n';
const EMPTY = '';

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('readBatch', () => {
  it('reads every file in order and counts accepted, refused and chunks', async () => {
    const batch = await readBatch(
      [
        { fileName: 'good.ttl', bytes: bytes(TURTLE) },
        { fileName: 'empty.ttl', bytes: bytes(EMPTY) },
      ],
      'acme',
    );
    expect(batch.tenant).toBe('acme');
    expect(batch.files).toHaveLength(2);
    expect(batch.accepted).toBe(1);
    expect(batch.refused).toBe(1);
    expect(batch.files[0]?.ok).toBe(true);
    expect(batch.files[1]?.ok).toBe(false);
    const first = batch.files[0];
    if (first !== undefined && first.ok) expect(batch.chunks).toBe(first.chunks);
  });

  it('defaults the tenant and reports zero counts for an all-refused batch', async () => {
    const batch = await readBatch([{ fileName: 'empty.ttl', bytes: bytes(EMPTY) }]);
    expect(batch.tenant).toBe('portal');
    expect(batch.accepted).toBe(0);
    expect(batch.refused).toBe(1);
    expect(batch.chunks).toBe(0);
  });

  it('throws on an empty batch and on a batch past the file cap', async () => {
    await expect(readBatch([])).rejects.toThrow('readBatch needs at least one file');
    const many = Array.from({ length: MAX_BATCH_FILES + 1 }, (_unused, index) => ({
      fileName: `f${String(index)}.ttl`,
      bytes: bytes(TURTLE),
    }));
    await expect(readBatch(many)).rejects.toThrow(
      `readBatch accepts at most ${String(MAX_BATCH_FILES)} files`,
    );
  });
});

describe('batchComponent', () => {
  it('prints the tenant and counts and one badge per file position, never a file name', () => {
    const reading: BatchReading = {
      tenant: 'acme',
      files: [
        {
          ok: true,
          fileName: 'secret<1>.ttl',
          tenant: 'acme',
          formatId: 'turtle',
          formatVersion: '1.0',
          sourceHash: 'a'.repeat(64),
          chunks: 1,
          anchors: 1,
          kinds: [],
          refusals: [],
        },
        { ok: false, fileName: 'secret<2>.ttl', refusals: [{ reason: 'empty', detail: 'empty' }] },
      ],
      accepted: 1,
      refused: 1,
      chunks: 1,
    };
    const tree = batchComponent(reading);
    expect(tree.kind).toBe('panel');
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts).toEqual(['acme', '2', '1', '1', '1', 'file 1: turtle', 'file 2: refused']);
    expect(JSON.stringify(tree)).not.toContain('secret');
  });
});
