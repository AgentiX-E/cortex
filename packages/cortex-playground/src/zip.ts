/**
 * A store-method ZIP writer for the portal's batch archive.
 *
 * A directory of files converted to one format should leave the page as one download; a ZIP
 * with every member stored (method 0) is the smallest writer that produces an archive any
 * unzip, Python `zipfile` or Node archive library reads. Compression is deliberately absent:
 * deflate would add an encoder to the zero-dependency portal for files whose exporter output is
 * text and whose size the request body cap already bounds.
 *
 * The bytes are deterministic. Every member carries the same fixed DOS timestamp (1980-01-01
 * 00:00, the first instant the format can represent), names are UTF-8 with general-purpose flag
 * bit 11 set, and the member order is the caller's order, so the same reading produces the same
 * archive byte for byte. That is what lets a test pin the structure and a host cache on it.
 *
 * Limits are named rather than silent: at most 65,535 members (the 16-bit entry count), unique
 * non-empty member names, and member names lengths that fit the 16-bit name field.
 */
export type ArchiveEntry = {
  readonly name: string;
  readonly bytes: Uint8Array;
};

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const VERSION = 20;
const UTF8_FLAG = 0x0800;
const STORED = 0;
const DOS_DATE = 0x0021;
const MAX_ENTRIES = 0xffff;

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Write the members of `entries` as a stored ZIP archive, in order, with fixed timestamps. */
export function zipStore(entries: readonly ArchiveEntry[]): Uint8Array {
  if (entries.length > MAX_ENTRIES) {
    throw new Error(`zipStore writes at most ${String(MAX_ENTRIES)} entries`);
  }
  const encoder = new TextEncoder();
  const seen = new Set<string>();
  const prepared: { name: Uint8Array; bytes: Uint8Array; crc: number }[] = [];
  let localSize = 0;
  let centralSize = 0;
  for (const entry of entries) {
    if (entry.name === '') throw new Error('zipStore needs a non-empty member name');
    if (seen.has(entry.name)) {
      throw new Error(`zipStore needs unique member names; "${entry.name}" repeats`);
    }
    seen.add(entry.name);
    const name = encoder.encode(entry.name);
    if (name.length > 0xffff) throw new Error('zipStore member name is longer than 65535 bytes');
    prepared.push({ name, bytes: entry.bytes, crc: crc32(entry.bytes) });
    localSize += 30 + name.length + entry.bytes.length;
    centralSize += 46 + name.length;
  }
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];
  let at = 0;
  for (const item of prepared) {
    offsets.push(at);
    view.setUint32(at, LOCAL_SIGNATURE, true);
    view.setUint16(at + 4, VERSION, true);
    view.setUint16(at + 6, UTF8_FLAG, true);
    view.setUint16(at + 8, STORED, true);
    view.setUint16(at + 10, 0, true);
    view.setUint16(at + 12, DOS_DATE, true);
    view.setUint32(at + 14, item.crc, true);
    view.setUint32(at + 18, item.bytes.length, true);
    view.setUint32(at + 22, item.bytes.length, true);
    view.setUint16(at + 26, item.name.length, true);
    view.setUint16(at + 28, 0, true);
    out.set(item.name, at + 30);
    out.set(item.bytes, at + 30 + item.name.length);
    at += 30 + item.name.length + item.bytes.length;
  }
  const centralStart = at;
  for (let index = 0; index < prepared.length; index += 1) {
    const item = prepared[index] as { name: Uint8Array; bytes: Uint8Array; crc: number };
    view.setUint32(at, CENTRAL_SIGNATURE, true);
    view.setUint16(at + 4, VERSION, true);
    view.setUint16(at + 6, VERSION, true);
    view.setUint16(at + 8, UTF8_FLAG, true);
    view.setUint16(at + 10, STORED, true);
    view.setUint16(at + 12, 0, true);
    view.setUint16(at + 14, DOS_DATE, true);
    view.setUint32(at + 16, item.crc, true);
    view.setUint32(at + 20, item.bytes.length, true);
    view.setUint32(at + 24, item.bytes.length, true);
    view.setUint16(at + 28, item.name.length, true);
    view.setUint16(at + 30, 0, true);
    view.setUint16(at + 32, 0, true);
    view.setUint16(at + 34, 0, true);
    view.setUint16(at + 36, 0, true);
    view.setUint32(at + 38, 0, true);
    view.setUint32(at + 42, offsets[index] as number, true);
    out.set(item.name, at + 46);
    at += 46 + item.name.length;
  }
  view.setUint32(at, END_SIGNATURE, true);
  view.setUint16(at + 4, 0, true);
  view.setUint16(at + 6, 0, true);
  view.setUint16(at + 8, prepared.length, true);
  view.setUint16(at + 10, prepared.length, true);
  view.setUint32(at + 12, at - centralStart, true);
  view.setUint32(at + 16, centralStart, true);
  view.setUint16(at + 20, 0, true);
  return out;
}
