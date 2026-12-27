/**
 * A small ZIP writer for tests: stored or deflated entries, with optional overrides so a test can
 * build a well-formed archive and then declare one field wrongly.
 */
import { deflateRawSync } from 'node:zlib';

export type FixtureEntry = {
  readonly name: string;
  readonly data: string | Uint8Array;
  readonly method?: number;
  readonly flags?: number;
  /** Override the compressed size the headers declare (payload still holds the real bytes). */
  readonly declaredCompressedSize?: number;
  /** Override the uncompressed size the headers declare. */
  readonly declaredUncompressedSize?: number;
};

function pushU16(out: number[], value: number): void {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}

function pushU32(out: number[], value: number): void {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

export function buildZip(entries: readonly FixtureEntry[]): Uint8Array {
  const local: number[] = [];
  const central: number[] = [];
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name);
    const raw = typeof entry.data === 'string' ? new TextEncoder().encode(entry.data) : entry.data;
    const method = entry.method ?? 8;
    const payload = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const compressedSize = entry.declaredCompressedSize ?? payload.length;
    const uncompressedSize = entry.declaredUncompressedSize ?? raw.length;
    const flags = entry.flags ?? 0;
    const localOffset = local.length;
    pushU32(local, 0x04034b50);
    pushU16(local, 20);
    pushU16(local, flags);
    pushU16(local, method);
    pushU16(local, 0);
    pushU16(local, 0);
    pushU32(local, 0);
    pushU32(local, compressedSize);
    pushU32(local, uncompressedSize);
    pushU16(local, name.length);
    pushU16(local, 0);
    local.push(...name, ...payload);
    pushU32(central, 0x02014b50);
    pushU16(central, 20);
    pushU16(central, 20);
    pushU16(central, flags);
    pushU16(central, method);
    pushU16(central, 0);
    pushU16(central, 0);
    pushU32(central, 0);
    pushU32(central, compressedSize);
    pushU32(central, uncompressedSize);
    pushU16(central, name.length);
    pushU16(central, 0);
    pushU16(central, 0);
    pushU16(central, 0);
    pushU16(central, 0);
    pushU32(central, 0);
    pushU32(central, localOffset);
    central.push(...name);
  }
  const directoryOffset = local.length;
  local.push(...central);
  pushU32(local, 0x06054b50);
  pushU16(local, 0);
  pushU16(local, 0);
  pushU16(local, entries.length);
  pushU16(local, entries.length);
  pushU32(local, central.length);
  pushU32(local, directoryOffset);
  pushU16(local, 0);
  return Uint8Array.from(local);
}

/** The offset of the end-of-central-directory record in a fixture archive. */
export function eocdOffset(bytes: Uint8Array): number {
  return bytes.length - 22;
}
