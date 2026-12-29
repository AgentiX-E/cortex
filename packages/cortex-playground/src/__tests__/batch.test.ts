/**
 * Batch upload readings: the per-file readings kept unchanged, the collection counts, the cap
 * rules and the closed summary tree.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_BATCH_FILES,
  batchComponent,
  batchConvert,
  batchConvertArchive,
  batchConvertComponent,
  readBatch,
} from '../index.js';
import type { BatchConvertReading, BatchReading } from '../index.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Read a stored archive back through its end and central directory: names and contents in order. */
function readArchive(zip: Uint8Array): { name: string; text: string }[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const members: { name: string; text: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(zip.slice(at + 46, at + 46 + nameLength));
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true);
    members.push({ name, text: decoder.decode(zip.slice(dataStart, dataStart + size)) });
    at += 46 + nameLength;
  }
  return members;
}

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

describe('batchConvert', () => {
  it('converts every file to one export format and counts the totals', async () => {
    const reading = await batchConvert(
      [
        { fileName: 'one.ttl', bytes: bytes(TURTLE) },
        { fileName: 'two.ttl', bytes: bytes(TURTLE) },
      ],
      'turtle',
      { tenant: 'acme' },
    );
    expect(reading.tenant).toBe('acme');
    expect(reading.format).toBe('turtle');
    expect(reading.variant).toBe('compact');
    expect(reading.converted).toBe(2);
    expect(reading.refused).toBe(0);
    expect(reading.files).toHaveLength(2);
    const first = reading.files[0];
    if (first === undefined || !first.ok) throw new Error('fixture refused');
    expect(first).toMatchObject({
      ok: true,
      fileName: 'one.ttl',
      formatId: 'turtle',
      kind: 'graph',
      format: 'turtle',
      variant: 'compact',
      extension: 'ttl',
      mediaType: 'text/turtle',
    });
    expect(first.text).toContain('<http://example.org/a> <http://example.org/b> "c" .');
    expect(first.bytes).toBe(new TextEncoder().encode(first.text).length);
    expect(reading.bytes).toBe(first.bytes * 2);
  });

  it('exports a table to CSV, takes a named graph variant and defaults the tenant', async () => {
    const table = await batchConvert(
      [{ fileName: 'people.csv', bytes: bytes('name,age\nAlice,30\n') }],
      'csv',
    );
    expect(table.tenant).toBe('portal');
    expect(table.format).toBe('csv');
    expect(table.variant).toBe('standard');
    expect(table.converted).toBe(1);
    const row = table.files[0];
    if (row === undefined || !row.ok) throw new Error('fixture refused');
    expect(row.kind).toBe('table');
    expect(row.extension).toBe('csv');
    expect(row.text).toContain('Alice');

    const full = await batchConvert([{ fileName: 'one.ttl', bytes: bytes(TURTLE) }], 'turtle', {
      variant: 'full',
    });
    expect(full.variant).toBe('full');
    expect(full.converted).toBe(1);
  });

  it('keeps per-file refusals: an empty file and a table for a graph format', async () => {
    const reading = await batchConvert(
      [
        { fileName: 'empty.ttl', bytes: new Uint8Array() },
        { fileName: 'people.csv', bytes: bytes('name,age\nAlice,30\n') },
      ],
      'turtle',
    );
    expect(reading.converted).toBe(0);
    expect(reading.refused).toBe(2);
    expect(reading.bytes).toBe(0);
    const empty = reading.files[0];
    if (empty === undefined || empty.ok) throw new Error('fixture accepted');
    expect(empty.refusals[0]?.reason).toBe('empty');
    const table = reading.files[1];
    if (table === undefined || table.ok) throw new Error('fixture accepted');
    expect(table.refusals).toEqual([
      {
        reason: 'input-kind',
        detail:
          'csv: format "turtle" needs the "graph" input kind, the upload converted to "table"',
      },
    ]);
  });

  it('throws on an empty batch, the cap, an unknown format and an undeclared variant', async () => {
    const one = { fileName: 'one.ttl', bytes: bytes(TURTLE) };
    await expect(batchConvert([], 'turtle')).rejects.toThrow(
      'batchConvert needs at least one file',
    );
    const many = Array.from({ length: MAX_BATCH_FILES + 1 }, () => one);
    await expect(batchConvert(many, 'turtle')).rejects.toThrow(
      `batchConvert accepts at most ${String(MAX_BATCH_FILES)} files`,
    );
    await expect(batchConvert([one], 'not-a-format')).rejects.toThrow(
      'batchConvert needs an export format; "not-a-format" is not exported by cortex-io',
    );
    await expect(batchConvert([one], 'turtle', { variant: 'huge' })).rejects.toThrow(
      'format "turtle" has no variant "huge" (known: compact, full)',
    );
  });
});

describe('batchConvertComponent', () => {
  it('prints the target, counts and one badge per file position, never a file name or text', () => {
    const reading: BatchConvertReading = {
      tenant: 'acme',
      format: 'turtle',
      variant: 'compact',
      files: [
        {
          ok: true,
          fileName: 'secret<1>.ttl',
          formatId: 'turtle',
          kind: 'graph',
          format: 'turtle',
          variant: 'compact',
          extension: 'ttl',
          mediaType: 'text/turtle',
          text: 'secret body',
          bytes: 11,
        },
        {
          ok: false,
          fileName: 'secret<2>.ttl',
          refusals: [{ reason: 'empty', detail: 'secret detail' }],
        },
      ],
      converted: 1,
      refused: 1,
      bytes: 11,
    };
    const tree = batchConvertComponent(reading);
    expect(tree.kind).toBe('panel');
    const texts = (tree.children ?? []).map(
      (child) => (child.props ?? {})['text'] ?? (child.props ?? {})['value'],
    );
    expect(texts).toEqual([
      'acme',
      'turtle',
      'compact',
      '2',
      '1',
      '1',
      '11',
      'file 1: turtle → turtle',
      'file 2: refused',
    ]);
    expect(JSON.stringify(tree)).not.toContain('secret');
  });
});

describe('batchConvertArchive', () => {
  it('archives the converted files in batch order under their export extension and skips refusals', async () => {
    const reading = await batchConvert(
      [
        { fileName: 'dir/sub/one.ttl', bytes: bytes(TURTLE) },
        { fileName: 'empty.ttl', bytes: new Uint8Array() },
        { fileName: 'two.ttl', bytes: bytes(TURTLE) },
      ],
      'turtle',
      { tenant: 'acme' },
    );
    const members = readArchive(batchConvertArchive(reading));
    expect(members.map((member) => member.name)).toEqual(['one.ttl', 'two.ttl']);
    const first = reading.files[0];
    if (first === undefined || !first.ok) throw new Error('fixture refused');
    expect(members[0]?.text).toBe(first.text);
    expect(members[1]?.text).toContain('<http://example.org/a>');
    expect(batchConvertArchive(reading)).toEqual(batchConvertArchive(reading));
  });

  it('numbers colliding member names and keeps names without a directory or extension', () => {
    const converted = (
      fileName: string,
      extension: string,
      text: string,
    ): BatchConvertReading['files'][number] => ({
      ok: true,
      fileName,
      formatId: 'turtle',
      kind: 'graph',
      format: 'turtle',
      variant: 'compact',
      extension,
      mediaType: 'text/turtle',
      text,
      bytes: encoder.encode(text).length,
    });
    const reading: BatchConvertReading = {
      tenant: 'acme',
      format: 'turtle',
      variant: 'compact',
      files: [
        converted('a/dup.ttl', 'nt', 'one'),
        converted('b\\dup.txt', 'nt', 'two'),
        converted('dup', 'nt', 'three'),
        converted('README', 'ttl', 'four'),
        converted('.hidden', 'ttl', 'five'),
        converted('', 'ttl', 'six'),
      ],
      converted: 6,
      refused: 0,
      bytes: 19,
    };
    const members = readArchive(batchConvertArchive(reading));
    expect(members.map((member) => member.name)).toEqual([
      'dup.nt',
      'dup-2.nt',
      'dup-3.nt',
      'README.ttl',
      '.hidden.ttl',
      'file.ttl',
    ]);
    expect(members.map((member) => member.text)).toEqual([
      'one',
      'two',
      'three',
      'four',
      'five',
      'six',
    ]);
  });

  it('throws when the batch has no converted file', async () => {
    const reading = await batchConvert(
      [
        { fileName: 'empty.ttl', bytes: new Uint8Array() },
        { fileName: 'people.csv', bytes: bytes('name,age\nAlice,30\n') },
      ],
      'turtle',
    );
    expect(reading.converted).toBe(0);
    expect(() => batchConvertArchive(reading)).toThrow(
      'batchConvertArchive needs at least one converted file',
    );
    const allRefused: BatchConvertReading = {
      tenant: 'acme',
      format: 'turtle',
      variant: 'compact',
      files: [{ ok: false, fileName: 'x.ttl', refusals: [{ reason: 'empty', detail: 'empty' }] }],
      converted: 0,
      refused: 1,
      bytes: 0,
    };
    expect(() => batchConvertArchive(allRefused)).toThrow(
      'batchConvertArchive needs at least one converted file',
    );
  });
});
