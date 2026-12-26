/**
 * The ZIP directory reader over fixture archives: stored and deflated entries, then one wrong
 * field at a time so every named refusal has a case.
 */
import { describe, expect, it } from 'vitest';

import { readZip, readZipEntry, ZIP_MAX_ENTRIES } from '../archive/zip.js';
import { buildZip, eocdOffset } from './zip-fixture.js';

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function writeU16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] as number) |
      ((bytes[offset + 1] as number) << 8) |
      ((bytes[offset + 2] as number) << 16) |
      ((bytes[offset + 3] as number) << 24)) >>>
    0
  );
}

describe('readZip', () => {
  it('reads stored and deflated entries with their data offsets and payloads', () => {
    const archive = buildZip([
      { name: 'readme.txt', data: 'stored words', method: 0 },
      { name: 'word/document.xml', data: '<w:document/>', method: 8 },
    ]);
    const read = readZip(archive);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.entries.map((entry) => entry.name)).toEqual(['readme.txt', 'word/document.xml']);
    expect(read.entries[0]?.method).toBe(0);
    expect(read.entries[1]?.method).toBe(8);
    const stored = readZipEntry(archive, read.entries[0]!);
    expect(stored).toEqual({ ok: true, bytes: ascii('stored words') });
    const deflated = readZipEntry(archive, read.entries[1]!);
    expect(deflated).toEqual({ ok: true, bytes: ascii('<w:document/>') });
  });

  it('reads an archive with no entries', () => {
    expect(readZip(buildZip([]))).toEqual({ ok: true, entries: [] });
  });

  it('refuses an unsupported compression method when the entry is read', () => {
    const archive = buildZip([{ name: 'odd.bin', data: 'raw', method: 12 }]);
    const read = readZip(archive);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(readZipEntry(archive, read.entries[0]!)).toEqual({
      ok: false,
      detail: 'entry odd.bin uses compression method 12, only stored and deflate are read',
    });
  });

  it('refuses a stored entry whose declared sizes disagree', () => {
    const archive = buildZip([{ name: 's', data: 'abc', method: 0, declaredCompressedSize: 4 }]);
    const read = readZip(archive);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(readZipEntry(archive, read.entries[0]!)).toEqual({
      ok: false,
      detail: 'stored entry s declares 4 compressed and 3 uncompressed bytes',
    });
  });

  it('refuses a deflated entry that inflates to a size other than its header claim', () => {
    const archive = buildZip([{ name: 'd', data: 'hello', declaredUncompressedSize: 99 }]);
    const read = readZip(archive);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(readZipEntry(archive, read.entries[0]!)).toEqual({
      ok: false,
      detail: 'entry d inflated to 5 bytes, header says 99',
    });
  });

  it('refuses a deflated entry whose stream is corrupt', () => {
    const archive = buildZip([{ name: 'bad.txt', data: 'payload' }]);
    const dataOffset = 30 + 'bad.txt'.length;
    archive[dataOffset] = 0x07; // BFINAL=1, BTYPE=3
    const read = readZip(archive);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(readZipEntry(archive, read.entries[0]!)).toEqual({
      ok: false,
      detail: 'entry bad.txt could not be inflated: invalid block type 3',
    });
  });

  it('refuses a file shorter than an end-of-central-directory record', () => {
    expect(readZip(new Uint8Array(10))).toEqual({ ok: false, detail: 'zip is truncated' });
  });

  it('refuses bytes with no end-of-central-directory signature', () => {
    expect(readZip(new Uint8Array(40).fill(1))).toEqual({
      ok: false,
      detail: 'zip has no end of central directory',
    });
    // A signature whose comment length does not reach the end of the file is skipped, not trusted.
    const decoy = new Uint8Array(30);
    decoy[2] = 0x50;
    decoy[3] = 0x4b;
    decoy[4] = 0x05;
    decoy[5] = 0x06;
    expect(readZip(decoy)).toEqual({
      ok: false,
      detail: 'zip has no end of central directory',
    });
  });

  it('refuses a multi-disk archive', () => {
    const archive = buildZip([{ name: 'a.txt', data: 'a' }]);
    writeU16(archive, eocdOffset(archive) + 4, 1);
    expect(readZip(archive)).toEqual({ ok: false, detail: 'multi-disk archives are not read' });
  });

  it('refuses zip64 sentinels in the end record and in every entry field', () => {
    const entries = buildZip([{ name: 'a.txt', data: 'a' }]);
    const eocd = eocdOffset(entries);
    const cdOffset = readU32(entries, eocd + 16);
    for (const patch of [
      (bytes: Uint8Array) => writeU16(bytes, eocdOffset(bytes) + 10, 0xffff),
      (bytes: Uint8Array) => writeU32(bytes, eocdOffset(bytes) + 12, 0xffffffff),
      (bytes: Uint8Array) => writeU32(bytes, eocdOffset(bytes) + 16, 0xffffffff),
    ]) {
      const archive = entries.slice();
      patch(archive);
      expect(readZip(archive)).toEqual({ ok: false, detail: 'zip64 archives are not read' });
    }
    for (const field of [20, 24, 42]) {
      const archive = entries.slice();
      writeU32(archive, cdOffset + field, 0xffffffff);
      expect(readZip(archive)).toEqual({ ok: false, detail: 'zip64 archives are not read' });
    }
  });

  it('refuses an archive declaring more entries than the ceiling', () => {
    const archive = buildZip([]);
    writeU16(archive, eocdOffset(archive) + 10, ZIP_MAX_ENTRIES + 1);
    expect(readZip(archive)).toEqual({
      ok: false,
      detail: `zip declares ${ZIP_MAX_ENTRIES + 1} entries, more than ${ZIP_MAX_ENTRIES}`,
    });
  });

  it('refuses a bad central directory signature and an encrypted entry', () => {
    const entries = buildZip([{ name: 'a.txt', data: 'a' }]);
    const eocd = eocdOffset(entries);
    const cdOffset = readU32(entries, eocd + 16);
    const badSignature = entries.slice();
    badSignature[cdOffset] = 0;
    expect(readZip(badSignature)).toEqual({
      ok: false,
      detail: 'bad central directory entry',
    });
    const encrypted = buildZip([{ name: 'a.txt', data: 'a', flags: 1 }]);
    expect(readZip(encrypted)).toEqual({ ok: false, detail: 'encrypted entries are not read' });
  });

  it('refuses a truncated directory, a truncated entry header and an out-of-range payload', () => {
    const entries = buildZip([{ name: 'a.txt', data: 'a' }]);
    const eocd = eocdOffset(entries);
    const cdOffset = readU32(entries, eocd + 16);

    const hugeDirectory = entries.slice();
    writeU32(hugeDirectory, eocd + 12, 99999);
    expect(readZip(hugeDirectory)).toEqual({ ok: false, detail: 'zip is truncated' });

    const hugeName = entries.slice();
    writeU16(hugeName, cdOffset + 28, 900);
    expect(readZip(hugeName)).toEqual({ ok: false, detail: 'zip is truncated' });

    const badLocal = entries.slice();
    badLocal[0] = 0xff;
    expect(readZip(badLocal)).toEqual({ ok: false, detail: 'bad local header for a.txt' });

    const shortPayload = buildZip([
      { name: 'a.txt', data: 'a', method: 0, declaredCompressedSize: 5000 },
    ]);
    expect(readZip(shortPayload)).toEqual({ ok: false, detail: 'zip is truncated' });
  });
});
