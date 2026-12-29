/**
 * The stored ZIP writer: the header structure a reader needs, deterministic bytes and the named
 * refusals on the three limits.
 */
import { describe, expect, it } from 'vitest';

import { zipStore } from '../index.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

type Member = {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly crc: number;
  readonly method: number;
  readonly flags: number;
  readonly modTime: number;
  readonly modDate: number;
};

/** Read an archive back through its end, central directory and local headers. */
function readZip(zip: Uint8Array): { members: Member[]; centralSize: number } {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralStart = view.getUint32(end + 16, true);
  expect(end).toBe(centralStart + centralSize);
  const members: Member[] = [];
  let at = centralStart;
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const modTime = view.getUint16(at + 12, true);
    const modDate = view.getUint16(at + 14, true);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const localOffset = view.getUint32(at + 42, true);
    const name = decoder.decode(zip.slice(at + 46, at + 46 + nameLength));
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    expect(view.getUint16(localOffset + 8, true)).toBe(method);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const dataStart = localOffset + 30 + localNameLength;
    expect(view.getUint32(localOffset + 18, true)).toBe(size);
    members.push({
      name,
      bytes: zip.slice(dataStart, dataStart + size),
      crc,
      method,
      flags,
      modTime,
      modDate,
    });
    at += 46 + nameLength;
  }
  return { members, centralSize };
}

describe('zipStore', () => {
  it('stores each member in order with the CRC32 of 123456789 and fixed headers', () => {
    const { members } = readZip(zipStore([{ name: 'a.txt', bytes: encoder.encode('123456789') }]));
    expect(members).toHaveLength(1);
    const [member] = members;
    expect(member?.name).toBe('a.txt');
    expect(member?.method).toBe(0);
    expect(member?.flags).toBe(0x0800);
    expect(member?.modTime).toBe(0);
    expect(member?.modDate).toBe(0x0021);
    expect(member?.crc).toBe(0xcbf43926);
    expect(decoder.decode(member?.bytes)).toBe('123456789');
  });

  it('round-trips a nested UTF-8 name and binary bytes and writes an empty archive', () => {
    const bytes = new Uint8Array([0, 1, 2, 255, 254]);
    const { members } = readZip(
      zipStore([
        { name: 'dir/café-Ω.ttl', bytes },
        { name: 'empty', bytes: new Uint8Array(0) },
      ]),
    );
    expect(members.map((member) => member.name)).toEqual(['dir/café-Ω.ttl', 'empty']);
    expect(members[0]?.bytes).toEqual(bytes);
    expect(members[1]?.crc).toBe(0);
    expect(zipStore([])).toHaveLength(22);
    expect(readZip(zipStore([])).members).toEqual([]);
  });

  it('produces the same bytes for the same entries regardless of wall clock', () => {
    const entries = [{ name: 'x.ttl', bytes: encoder.encode('x') }];
    const first = zipStore(entries);
    expect(zipStore(entries)).toEqual(first);
    expect(zipStore([{ name: 'x.ttl', bytes: encoder.encode('y') }])).not.toEqual(first);
  });

  it('refuses an empty name, duplicate names and past 65535 entries', () => {
    expect(() => zipStore([{ name: '', bytes: new Uint8Array(0) }])).toThrow(
      'zipStore needs a non-empty member name',
    );
    expect(() =>
      zipStore([
        { name: 'a.txt', bytes: new Uint8Array(0) },
        { name: 'a.txt', bytes: new Uint8Array(0) },
      ]),
    ).toThrow('zipStore needs unique member names; "a.txt" repeats');
    expect(() => zipStore([{ name: 'a'.repeat(65536), bytes: new Uint8Array(0) }])).toThrow(
      'zipStore member name is longer than 65535 bytes',
    );
    const many = Array.from({ length: 65536 }, (_unused, index) => ({
      name: `f${String(index)}`,
      bytes: new Uint8Array(0),
    }));
    expect(() => zipStore(many)).toThrow('zipStore writes at most 65535 entries');
  });
});
