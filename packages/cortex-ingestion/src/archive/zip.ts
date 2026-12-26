/**
 * A minimal ZIP reader over the central directory, for the document formats built on ZIP
 * containers (DOCX today; XLSX and the rest of the OOXML/ODF family share this code).
 *
 * ## What is read and what is refused
 *
 * The central directory is the authoritative index: the end-of-central-directory record is located
 * by signature from the end of the file, its directory is walked once, and each entry's payload is
 * cut from the local header's name and extra lengths (which may differ from the central copy; the
 * local header is what sits in front of the bytes). Only stored (0) and deflate (8) entries are
 * read, only one-disk archives without encryption, and ZIP64 sentinels are refused by name rather
 * than misread as small sizes.
 *
 * No CRC check is performed: the reader's output is spans and text that carry their own verification
 * downstream, and a CRC mismatch would only tell us what the inflate step already detects as a
 * malformed stream. Bounds are checked for every header field, entry count and payload, so a
 * truncated file is a named refusal rather than a silent short read.
 */

import { utf8Text } from '../text/codepoints.js';
import { inflateRaw } from './inflate.js';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** The most entries one archive may declare; keeps a hostile directory from exhausting a walk. */
export const ZIP_MAX_ENTRIES = 1024;

/** One entry as the central directory describes it, with its payload's offset in the archive. */
export type ZipEntry = {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly dataOffset: number;
};

/** The directory read; or why the archive was refused. */
export type ZipRead =
  | { readonly ok: true; readonly entries: readonly ZipEntry[] }
  | { readonly ok: false; readonly detail: string };

/** One entry's decoded bytes; or why it could not be decoded. */
export type ZipEntryRead =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly detail: string };

/** Internal refusal; caught once at the public boundary and turned into a value. */
class ZipFailure extends Error {}

function need(bytes: Uint8Array, offset: number, count: number): void {
  if (offset < 0 || offset + count > bytes.length) throw new ZipFailure('zip is truncated');
}

function u16(bytes: Uint8Array, offset: number): number {
  need(bytes, offset, 2);
  return (bytes[offset] as number) | ((bytes[offset + 1] as number) << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  need(bytes, offset, 4);
  return (
    ((bytes[offset] as number) |
      ((bytes[offset + 1] as number) << 8) |
      ((bytes[offset + 2] as number) << 16) |
      ((bytes[offset + 3] as number) << 24)) >>>
    0
  );
}

function locateEocd(bytes: Uint8Array): number {
  const latest = bytes.length - 22;
  if (latest < 0) throw new ZipFailure('zip is truncated');
  const earliest = Math.max(0, latest - 0xffff);
  for (let at = latest; at >= earliest; at -= 1) {
    if (u32(bytes, at) !== EOCD_SIGNATURE) continue;
    if (u16(bytes, at + 20) === bytes.length - at - 22) return at;
  }
  throw new ZipFailure('zip has no end of central directory');
}

function parseZip(bytes: Uint8Array): ZipEntry[] {
  const eocd = locateEocd(bytes);
  if (u16(bytes, eocd + 4) !== 0 || u16(bytes, eocd + 6) !== 0) {
    throw new ZipFailure('multi-disk archives are not read');
  }
  const entriesTotal = u16(bytes, eocd + 10);
  const directorySize = u32(bytes, eocd + 12);
  const directoryOffset = u32(bytes, eocd + 16);
  if (entriesTotal === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new ZipFailure('zip64 archives are not read');
  }
  if (entriesTotal > ZIP_MAX_ENTRIES) {
    throw new ZipFailure(`zip declares ${entriesTotal} entries, more than ${ZIP_MAX_ENTRIES}`);
  }
  need(bytes, directoryOffset, directorySize);
  const entries: ZipEntry[] = [];
  let cursor = directoryOffset;
  for (let index = 0; index < entriesTotal; index += 1) {
    const at = cursor;
    if (u32(bytes, at) !== CENTRAL_SIGNATURE) {
      throw new ZipFailure('bad central directory entry');
    }
    const flags = u16(bytes, at + 8);
    if ((flags & 1) !== 0) throw new ZipFailure('encrypted entries are not read');
    const method = u16(bytes, at + 10);
    const compressedSize = u32(bytes, at + 20);
    const uncompressedSize = u32(bytes, at + 24);
    const nameLength = u16(bytes, at + 28);
    const extraLength = u16(bytes, at + 30);
    const commentLength = u16(bytes, at + 32);
    const localOffset = u32(bytes, at + 42);
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      throw new ZipFailure('zip64 archives are not read');
    }
    need(bytes, at + 46, nameLength + extraLength + commentLength);
    const name = utf8Text(bytes.subarray(at + 46, at + 46 + nameLength));
    if (u32(bytes, localOffset) !== LOCAL_SIGNATURE) {
      throw new ZipFailure(`bad local header for ${name}`);
    }
    const localNameLength = u16(bytes, localOffset + 26);
    const localExtraLength = u16(bytes, localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    need(bytes, dataOffset, compressedSize);
    entries.push({ name, method, compressedSize, uncompressedSize, dataOffset });
    cursor = at + 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** Read an archive's central directory. */
export function readZip(bytes: Uint8Array): ZipRead {
  try {
    return { ok: true, entries: parseZip(bytes) };
  } catch (error) {
    return { ok: false, detail: (error as Error).message };
  }
}

/** Decode one entry's payload: stored bytes copied, deflated bytes inflated and size-checked. */
export function readZipEntry(bytes: Uint8Array, entry: ZipEntry): ZipEntryRead {
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      return {
        ok: false,
        detail:
          `stored entry ${entry.name} declares ${entry.compressedSize} compressed and ` +
          `${entry.uncompressedSize} uncompressed bytes`,
      };
    }
    return {
      ok: true,
      bytes: bytes.slice(entry.dataOffset, entry.dataOffset + entry.compressedSize),
    };
  }
  if (entry.method === 8) {
    const inflated = inflateRaw(
      bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize),
    );
    if (!inflated.ok) {
      return { ok: false, detail: `entry ${entry.name} could not be inflated: ${inflated.detail}` };
    }
    if (inflated.bytes.length !== entry.uncompressedSize) {
      return {
        ok: false,
        detail:
          `entry ${entry.name} inflated to ${inflated.bytes.length} bytes, ` +
          `header says ${entry.uncompressedSize}`,
      };
    }
    return { ok: true, bytes: inflated.bytes };
  }
  return {
    ok: false,
    detail:
      `entry ${entry.name} uses compression method ${entry.method}, ` +
      `only stored and deflate are read`,
  };
}
