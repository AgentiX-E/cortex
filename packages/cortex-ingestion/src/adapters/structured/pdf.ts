/**
 * PDF adapter: the text layer of a PDF document, page by page.
 *
 * ## What is read and what is not
 *
 * A PDF file is scanned for its indirect objects (`N G obj … endobj`), including the objects
 * packed inside a compressed object stream (`/Type /ObjStm`), so a document whose cross-reference
 * table is missing or corrupt still decodes. Pages are ordered by the page tree (`/Pages` root and
 * its `/Kids`), falling back to object order when no root is declared. Each page's content streams
 * (`/Contents`, one reference or an array) are decoded — stored bytes as they are, or the
 * `ASCII85Decode` and `FlateDecode` filter chain (the latter through the package's pure RFC 1951
 * inflater over the two-byte zlib header) — and
 * tokenised as a content stream: literal strings `(…)` with their backslash escapes and
 * continuation lines, hexadecimal strings `<…>`, names, numbers, arrays and inline dictionaries.
 * The text operators `BT`/`ET`, `Tf`, `Td`/`TD`/`Tm`/`T*`, `Tj`, `TJ` (a negative adjustment at or
 * below {@link TJ_SPACE_ADJUSTMENT} thousandths of an em becomes a word space), `'` and `"` are
 * applied; every other operator is ignored.
 *
 * A string's bytes are decoded with the selected font's `/ToUnicode` CMap when it has one
 * (`beginbfchar`, `beginbfrange` in both its scalar and array forms, bounded by
 * {@link CMAP_MAX_RANGE} per range, and `begincodespacerange` for the code width) and otherwise
 * read as Latin-1. A font without a ToUnicode map, a missing font object, and a missing `/Font`
 * key all fall back to Latin-1 rather than failing the page.
 *
 * Deliberately outside this slice: encrypted documents (refused by name), glyph-program fonts
 * without a ToUnicode map, hyphenation and ligatures, geometric multi-column reordering, inline
 * images (`BI … EI`), other filters (LZW, …), and inherited resource dictionaries — the
 * portal's resource names live on the page. Images and scanned pages carry no text layer at all
 * and therefore produce the `empty` refusal.
 *
 * ## Security boundary
 *
 * The whole decode is bounded by the source bytes and the inflater's own 16 MiB ceiling; every
 * malformed structure (missing header, unterminated object or stream, unbalanced dictionary,
 * invalid hex, unexpected delimiter, missing Contents object, unreadable ToUnicode stream) is a
 * `decode-failed` refusal naming the structure, never an exception.
 */

import { inflateRaw } from '../../archive/inflate.js';
import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { codePointLength } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'pdf';
const VERSION = '1';
const EXTENSIONS = ['.pdf'];

/** The `TJ` adjustment, in thousandths of an em, at or below which a word space is emitted. */
const TJ_SPACE_ADJUSTMENT = 200;

/** The most mappings one `bfrange` may expand; larger ranges stop at this many. */
const CMAP_MAX_RANGE = 512;

const WHITESPACE = '\0\t\n\f\r ';
const DELIMITERS = '()<>[]{}/%';
const NUMBER_AT = /^[+-]?(?:\d+\.?\d*|\.\d+)/;

/** Internal refusal; caught at the decode boundary and turned into a named refusal. */
class PdfFailure extends Error {}

/** The bytes as a Latin-1 string, where char code equals byte value and index equals offset. */
function latin1Text(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

function hexDigit(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

/** Decode an even-length run of hex digits; `undefined` when a character is not hex. */
function parseHexDigits(hex: string): Uint8Array | undefined {
  if (hex.length % 2 !== 0) return undefined;
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    const high = hexDigit(hex.charCodeAt(index * 2));
    const low = hexDigit(hex.charCodeAt(index * 2 + 1));
    if (high < 0 || low < 0) return undefined;
    out[index] = (high << 4) | low;
  }
  return out;
}

/** Strict CMap hex: no whitespace, even length, hex digits only. */
function hexToBytes(hex: string): Uint8Array {
  const bytes = parseHexDigits(hex);
  if (bytes === undefined) throw new PdfFailure(`malformed CMap hex string "${hex}"`);
  return bytes;
}

/** Lowercase hex key for a code, the form the CMap maps are keyed by. */
function bytesKey(bytes: Uint8Array): string {
  let key = '';
  for (const byte of bytes) key += byte.toString(16).padStart(2, '0');
  return key;
}

/** The UTF-16BE string held in a CMap destination (even byte count enforced by the caller). */
function utf16FromBytes(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 2) {
    out += String.fromCharCode(((bytes[index] as number) << 8) | (bytes[index + 1] as number));
  }
  return out;
}

/** The numeric value of a code given as big-endian bytes. */
function valueOfBytes(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}

/** The big-endian hex key of a numeric code of the given byte width. */
function keyOfValue(value: number, width: number): string {
  let key = '';
  let rest = value;
  for (let index = 0; index < width; index += 1) {
    key = (rest & 0xff).toString(16).padStart(2, '0') + key;
    rest = Math.floor(rest / 256);
  }
  return key;
}

/** One decoded CMap: code keys to Unicode strings, and the code widths to try in order. */
type Cmap = {
  readonly map: ReadonlyMap<string, string>;
  readonly lengths: readonly number[];
};

const CODESPACE_BLOCK = /begincodespacerange([\s\S]*?)endcodespacerange/g;
const BFCHAR_BLOCK = /beginbfchar([\s\S]*?)endbfchar/g;
const BFRANGE_BLOCK = /beginbfrange([\s\S]*?)endbfrange/g;
const RANGE_ENTRY_TOKEN = /<([^<>]*)>|\[([^\]]*)\]/g;

/** The hex strings inside one CMap block, whitespace removed, in order. */
function cmapHexTokens(block: string): string[] {
  return [...block.matchAll(/<([^<>]*)>/g)].map((match) =>
    (match[1] as string).replace(/\s+/g, ''),
  );
}

type RangeEntryToken =
  | { readonly kind: 'hex'; readonly hex: string }
  | { readonly kind: 'array'; readonly hexes: readonly string[] };

/** The `<low> <high> <dst>` / `<low> <high> [<dst> …]` tokens of one bfrange block. */
function rangeTokens(block: string): RangeEntryToken[] {
  const tokens: RangeEntryToken[] = [];
  for (const match of block.matchAll(RANGE_ENTRY_TOKEN)) {
    if (match[1] !== undefined) {
      tokens.push({ kind: 'hex', hex: (match[1] as string).replace(/\s+/g, '') });
    } else {
      tokens.push({ kind: 'array', hexes: cmapHexTokens(match[2] as string) });
    }
  }
  return tokens;
}

/** Expand one `beginbfrange` block into the map, bounded per range by {@link CMAP_MAX_RANGE}. */
function expandRangeBlock(block: string, map: Map<string, string>, lengths: Set<number>): void {
  const tokens = rangeTokens(block);
  let index = 0;
  while (index < tokens.length) {
    const low = tokens[index] as RangeEntryToken;
    const high = tokens[index + 1];
    const destination = tokens[index + 2];
    if (
      high === undefined ||
      destination === undefined ||
      low.kind !== 'hex' ||
      high.kind !== 'hex'
    ) {
      throw new PdfFailure(
        'malformed bfrange block: each entry needs a low and high code and a destination',
      );
    }
    index += 3;
    const lowBytes = hexToBytes(low.hex);
    const highBytes = hexToBytes(high.hex);
    if (lowBytes.length === 0 || lowBytes.length !== highBytes.length) {
      throw new PdfFailure('bfrange bounds must be non-empty and the same width');
    }
    const lowValue = valueOfBytes(lowBytes);
    const highValue = valueOfBytes(highBytes);
    if (highValue < lowValue) throw new PdfFailure('bfrange upper bound is below its lower bound');
    const count = Math.min(highValue - lowValue + 1, CMAP_MAX_RANGE);
    lengths.add(lowBytes.length);
    if (destination.kind === 'array') {
      const mapped = Math.min(count, destination.hexes.length);
      for (let offset = 0; offset < mapped; offset += 1) {
        const target = hexToBytes(destination.hexes[offset] as string);
        map.set(keyOfValue(lowValue + offset, lowBytes.length), utf16FromBytes(target));
      }
    } else {
      const base = hexToBytes(destination.hex);
      if (base.length === 0 || base.length % 2 !== 0) {
        throw new PdfFailure('bfrange destination is not UTF-16');
      }
      const units: number[] = [];
      for (let position = 0; position < base.length; position += 2) {
        units.push(((base[position] as number) << 8) | (base[position + 1] as number));
      }
      for (let offset = 0; offset < count; offset += 1) {
        const incremented = [...units];
        incremented[incremented.length - 1] =
          ((incremented[incremented.length - 1] as number) + offset) & 0xffff;
        map.set(
          keyOfValue(lowValue + offset, lowBytes.length),
          String.fromCharCode(...incremented),
        );
      }
    }
  }
}

/** Parse one ToUnicode CMap: codespace widths, bfchar entries and bfrange entries. */
function parseCmap(text: string): Cmap {
  const map = new Map<string, string>();
  const lengths = new Set<number>();
  for (const block of text.matchAll(CODESPACE_BLOCK)) {
    const hexes = cmapHexTokens(block[1] as string);
    for (let index = 0; index + 1 < hexes.length; index += 2) {
      const low = hexToBytes(hexes[index] as string);
      if (low.length === 0) throw new PdfFailure('CMap codespace code is empty');
      lengths.add(low.length);
    }
  }
  for (const block of text.matchAll(BFCHAR_BLOCK)) {
    const hexes = cmapHexTokens(block[1] as string);
    if (hexes.length % 2 !== 0) {
      throw new PdfFailure('malformed bfchar block: odd hex string count');
    }
    for (let index = 0; index < hexes.length; index += 2) {
      const source = hexToBytes(hexes[index] as string);
      if (source.length === 0) throw new PdfFailure('CMap bfchar code is empty');
      map.set(bytesKey(source), utf16FromBytes(hexToBytes(hexes[index + 1] as string)));
      lengths.add(source.length);
    }
  }
  for (const block of text.matchAll(BFRANGE_BLOCK)) {
    expandRangeBlock(block[1] as string, map, lengths);
  }
  return { map, lengths: [...lengths].sort((left, right) => left - right) };
}

/** Decode a string with a CMap: codes with a mapping are replaced, unmapped bytes are skipped. */
function decodeWithCmap(bytes: Uint8Array, cmap: Cmap): string {
  let out = '';
  let index = 0;
  while (index < bytes.length) {
    let matched = false;
    for (const length of cmap.lengths) {
      if (index + length > bytes.length) continue;
      const mapped = cmap.map.get(bytesKey(bytes.subarray(index, index + length)));
      if (mapped !== undefined) {
        out += mapped;
        index += length;
        matched = true;
        break;
      }
    }
    if (!matched) index += 1;
  }
  return out;
}

/** Decode string bytes through the selected font's CMap, or as Latin-1 without one. */
function decodeText(bytes: Uint8Array, cmap: Cmap | null): string {
  return cmap === null ? latin1Text(bytes) : decodeWithCmap(bytes, cmap);
}

/** One object as scanned from the file: its dictionary text and, when it carries one, its stream. */
type PdfObject = {
  readonly dict: string;
  readonly stream: Uint8Array | undefined;
};

const DIGITS = '0123456789';
const WORD_CHAR = /[A-Za-z0-9_]/;
const STREAM_HEAD = />>\s*stream(?:\r\n|\n|\r)/g;

/** Walk backwards over whitespace; returns the index it stopped at. */
function skipWhitespaceBack(text: string, from: number): number {
  let at = from;
  while (at > 0 && WHITESPACE.includes(text.charAt(at - 1))) at -= 1;
  return at;
}

/** Walk backwards over digits; returns the index it stopped at. */
function skipDigitsBack(text: string, from: number): number {
  let at = from;
  while (at > 0 && DIGITS.includes(text.charAt(at - 1))) at -= 1;
  return at;
}

/**
 * Parse `N G obj` ending at the `obj` token at `at`, walking backwards without a regular expression
 * so a long run of digits cannot make the scan quadratic. Returns the header start and object number.
 */
function objectHeadBefore(
  text: string,
  at: number,
): { readonly start: number; readonly number: number } | null {
  const tokenStart = skipWhitespaceBack(text, at);
  if (tokenStart === at) return null;
  const generationStart = skipDigitsBack(text, tokenStart);
  if (generationStart === tokenStart) return null;
  const betweenStart = skipWhitespaceBack(text, generationStart);
  if (betweenStart === generationStart) return null;
  const numberStart = skipDigitsBack(text, betweenStart);
  if (numberStart === betweenStart) return null;
  return { start: numberStart, number: Number(text.slice(numberStart, betweenStart)) };
}

/** Scan every indirect object, stepping over stream payloads so their bytes are not parsed. */
function scanObjects(text: string, bytes: Uint8Array): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  let cursor = 0;
  while (cursor < text.length) {
    const at = text.indexOf('obj', cursor);
    if (at === -1) break;
    if (WORD_CHAR.test(text.charAt(at + 3))) {
      cursor = at + 3;
      continue;
    }
    const head = objectHeadBefore(text, at);
    if (head === null) {
      cursor = at + 3;
      continue;
    }
    const number = head.number;
    const bodyStart = at + 3;
    const endobj = text.indexOf('endobj', bodyStart);
    if (endobj === -1) throw new PdfFailure(`object ${number} has no endobj`);
    STREAM_HEAD.lastIndex = bodyStart;
    const streamHead = STREAM_HEAD.exec(text);
    if (streamHead !== null && streamHead.index < endobj) {
      const dict = text.slice(bodyStart, streamHead.index + 2);
      const dataStart = streamHead.index + streamHead[0].length;
      const endstream = text.indexOf('endstream', dataStart);
      if (endstream === -1) throw new PdfFailure(`object ${number} has an unterminated stream`);
      const after = text.indexOf('endobj', endstream + 'endstream'.length);
      if (after === -1) throw new PdfFailure(`object ${number} has no endobj after its stream`);
      objects.set(number, { dict, stream: bytes.subarray(dataStart, endstream) });
      cursor = after + 'endobj'.length;
    } else {
      objects.set(number, { dict: text.slice(bodyStart, endobj), stream: undefined });
      cursor = endobj + 'endobj'.length;
    }
  }
  return objects;
}

const FILTER = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/;

/** Apply a stream's `/Filter` chain in order: ASCII85, FlateDecode; anything else is refused. */
function decodeStream(dict: string, stream: Uint8Array): Uint8Array {
  const match = FILTER.exec(dict);
  if (match === null) return stream;
  const names = [...(match[1] as string).matchAll(/\/([A-Za-z0-9]+)/g)].map((one) => one[1]);
  if (names.length === 0) throw new PdfFailure('unsupported stream filter ""');
  let bytes = stream;
  for (const name of names) {
    if (name === 'FlateDecode') bytes = inflateStream(bytes);
    else if (name === 'ASCII85Decode') bytes = ascii85Decode(bytes);
    else throw new PdfFailure(`unsupported stream filter "${name}"`);
  }
  return bytes;
}

/** Decode one ASCII85 (base-85) payload, as ISO 32000-1 §7.4.3 defines the filter input. */
function ascii85Decode(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  let group: number[] = [];
  for (const byte of bytes) {
    const ch = String.fromCharCode(byte);
    if (WHITESPACE.includes(ch)) continue;
    if (ch === '~') break;
    if (ch === 'z' && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const value = byte - 33;
    if (value < 0 || value > 84) {
      throw new PdfFailure(`ASCII85 stream has an invalid character (byte ${byte})`);
    }
    group.push(value);
    if (group.length === 5) {
      let packed = 0;
      for (const digit of group) packed = packed * 85 + digit;
      out.push(
        (packed >>> 24) & 0xff,
        (packed >>> 16) & 0xff,
        (packed >>> 8) & 0xff,
        packed & 0xff,
      );
      group = [];
    }
  }
  if (group.length === 1) throw new PdfFailure('ASCII85 stream ends with a single character');
  if (group.length > 1) {
    const count = group.length - 1;
    while (group.length < 5) group.push(84);
    let packed = 0;
    for (const digit of group) packed = packed * 85 + digit;
    for (let index = 0; index < count; index += 1) {
      out.push((packed >>> (24 - index * 8)) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/** Inflate a zlib-wrapped DEFLATE stream: header check, then the package's raw inflater. */
function inflateStream(stream: Uint8Array): Uint8Array {
  if (stream.length < 2) throw new PdfFailure('flate stream is truncated');
  const cmf = stream[0] as number;
  const flg = stream[1] as number;
  if ((cmf & 0x0f) !== 8) throw new PdfFailure('flate stream does not use deflate compression');
  if (((cmf << 8) | flg) % 31 !== 0) throw new PdfFailure('flate stream header check failed');
  const result = inflateRaw(stream.subarray(2));
  if (!result.ok) throw new PdfFailure(`flate stream: ${result.detail}`);
  return result.bytes;
}

const OBJSTM_TYPE = /\/Type\s*\/ObjStm\b/;
const OBJSTM_FIRST = /\/First\s+(\d+)/;
const OBJSTM_COUNT = /\/N\s+(\d+)/;
const OBJSTM_PAIR = /(\d+)\s+(\d+)/g;

/** Materialise objects packed in `/Type /ObjStm` streams; a top-level object of the same number wins. */
function expandObjectStreams(objects: Map<number, PdfObject>): void {
  const packed = [...objects.values()].filter((object) => OBJSTM_TYPE.test(object.dict));
  for (const container of packed) {
    if (container.stream === undefined) throw new PdfFailure('an object stream has no stream data');
    const first = OBJSTM_FIRST.exec(container.dict);
    const count = OBJSTM_COUNT.exec(container.dict);
    if (first === null || count === null)
      throw new PdfFailure('an object stream needs N and First');
    const text = latin1Text(decodeStream(container.dict, container.stream));
    const firstOffset = Number(first[1]);
    const declared = Number(count[1]);
    OBJSTM_PAIR.lastIndex = 0;
    const pairs: { readonly number: number; readonly offset: number }[] = [];
    for (
      let match = OBJSTM_PAIR.exec(text);
      match !== null && pairs.length < declared;
      match = OBJSTM_PAIR.exec(text)
    ) {
      pairs.push({ number: Number(match[1]), offset: Number(match[2]) });
    }
    if (pairs.length < declared) {
      throw new PdfFailure('an object stream header is shorter than its N');
    }
    for (const [index, pair] of pairs.entries()) {
      if (objects.has(pair.number)) continue;
      const start = firstOffset + pair.offset;
      const next = pairs[index + 1];
      const end = next === undefined ? text.length : firstOffset + next.offset;
      objects.set(pair.number, { dict: text.slice(start, end), stream: undefined });
    }
  }
}

const PAGE_TYPE = /\/Type\s*\/Page(?![A-Za-z])/;
const PAGES_TYPE = /\/Type\s*\/Pages(?![A-Za-z])/;
const PARENT_KEY = /\/Parent\b/;
const KIDS_ARRAY = /\/Kids\s*\[([^\]]*)\]/;
const REFERENCE = /(\d+)\s+\d+\s+R/g;

/** Page object numbers in reading order: the page tree's `/Kids`, or object order without a root. */
function orderedPages(objects: Map<number, PdfObject>): number[] {
  const roots = [...objects.entries()]
    .filter(([, object]) => PAGES_TYPE.test(object.dict) && !PARENT_KEY.test(object.dict))
    .map(([number]) => number)
    .sort((left, right) => left - right);
  const root = roots[0];
  if (root === undefined) {
    return [...objects.entries()]
      .filter(([, object]) => PAGE_TYPE.test(object.dict))
      .map(([number]) => number)
      .sort((left, right) => left - right);
  }
  const pages: number[] = [];
  const seen = new Set<number>();
  const walk = (number: number): void => {
    if (seen.has(number)) return;
    seen.add(number);
    const object = objects.get(number);
    if (object === undefined) throw new PdfFailure(`page tree refers to missing object ${number}`);
    if (PAGE_TYPE.test(object.dict)) {
      pages.push(number);
      return;
    }
    const kids = KIDS_ARRAY.exec(object.dict);
    if (kids === null) return;
    for (const reference of (kids[1] as string).matchAll(REFERENCE)) {
      walk(Number(reference[1]));
    }
  };
  walk(root);
  return pages;
}

const CONTENTS_SINGLE = /\/Contents\s+(\d+)\s+\d+\s+R/;
const CONTENTS_ARRAY = /\/Contents\s*\[([^\]]*)\]/;
const CONTENTS_KEY = /\/Contents\b/;

/** The object numbers a page's `/Contents` names; empty when the page has no contents key. */
function contentRefs(dict: string): number[] {
  const single = CONTENTS_SINGLE.exec(dict);
  if (single !== null) return [Number(single[1])];
  const array = CONTENTS_ARRAY.exec(dict);
  if (array !== null) {
    return [...(array[1] as string).matchAll(REFERENCE)].map((one) => Number(one[1]));
  }
  if (CONTENTS_KEY.test(dict)) {
    throw new PdfFailure('page Contents is neither a reference nor an array');
  }
  return [];
}

/** One referenced object's decoded stream bytes, or a named failure for a missing/non-stream ref. */
function streamOf(objects: Map<number, PdfObject>, number: number): Uint8Array {
  const object = objects.get(number);
  if (object === undefined) throw new PdfFailure(`object ${number} is missing`);
  if (object.stream === undefined) throw new PdfFailure(`object ${number} is not a stream`);
  return decodeStream(object.dict, object.stream);
}

/** The dictionary value of `key` in `dict`: inline `<< … >>` or a reference to an object. */
function dictionaryAt(
  dict: string,
  key: string,
  objects: Map<number, PdfObject>,
): string | undefined {
  const match = new RegExp(`/${key}\\s*(\\d+\\s+\\d+\\s+R|<<)`).exec(dict);
  if (match === null) return undefined;
  if (match[1] === '<<') return sliceDictionary(dict, match.index + match[0].length - 2);
  const target = objects.get(Number.parseInt(match[1] as string, 10));
  if (target === undefined) {
    throw new PdfFailure(
      `${key} refers to missing object ${Number.parseInt(match[1] as string, 10)}`,
    );
  }
  return target.dict;
}

/** The balanced `<< … >>` region starting at `start`, or a failure when it never closes. */
function sliceDictionary(text: string, start: number): string {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    if (text.startsWith('<<', index)) {
      depth += 1;
      index += 2;
    } else if (text.startsWith('>>', index)) {
      depth -= 1;
      index += 2;
      if (depth === 0) return text.slice(start, index);
    } else {
      index += 1;
    }
  }
  throw new PdfFailure('unbalanced dictionary in an object');
}

const FONT_REFERENCE = /\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g;
const TO_UNICODE = /\/ToUnicode\s+(\d+)\s+\d+\s+R/;

/** The page's font resource names mapped to their parsed ToUnicode CMaps. */
function fontCmapsOf(dict: string, objects: Map<number, PdfObject>): Map<string, Cmap> {
  const cmaps = new Map<string, Cmap>();
  const resources = dictionaryAt(dict, 'Resources', objects);
  if (resources === undefined) return cmaps;
  const fonts = dictionaryAt(resources, 'Font', objects);
  if (fonts === undefined) return cmaps;
  FONT_REFERENCE.lastIndex = 0;
  for (let match = FONT_REFERENCE.exec(fonts); match !== null; match = FONT_REFERENCE.exec(fonts)) {
    const name = match[1] as string;
    const font = objects.get(Number(match[2]));
    if (font === undefined) continue;
    const toUnicode = TO_UNICODE.exec(font.dict);
    if (toUnicode === null) continue;
    const cmapObject = objects.get(Number(toUnicode[1]));
    if (cmapObject === undefined || cmapObject.stream === undefined) {
      throw new PdfFailure(`ToUnicode ${toUnicode[1]} is not a readable stream`);
    }
    cmaps.set(name, parseCmap(latin1Text(decodeStream(cmapObject.dict, cmapObject.stream))));
  }
  return cmaps;
}

/** One content-stream token: a string, a number, a name, an array, a dictionary or an operator. */
type ContentToken =
  | { readonly kind: 'string'; readonly bytes: Uint8Array }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'array'; readonly items: readonly ContentToken[] }
  | { readonly kind: 'dict' }
  | { readonly kind: 'operator'; readonly name: string };

/** A cursor into the content stream text. */
type Cursor = { readonly text: string; index: number };

function skipSpace(cursor: Cursor): void {
  const { text } = cursor;
  while (cursor.index < text.length) {
    const ch = text.charAt(cursor.index);
    if (WHITESPACE.includes(ch)) {
      cursor.index += 1;
    } else if (ch === '%') {
      const lineEnd = text.indexOf('\n', cursor.index);
      cursor.index = lineEnd === -1 ? text.length : lineEnd + 1;
    } else {
      break;
    }
  }
}

function isTokenLetter(ch: string): boolean {
  return ch !== '' && !WHITESPACE.includes(ch) && !DELIMITERS.includes(ch);
}

const LITERAL_ESCAPES: Readonly<Record<string, number>> = {
  n: 10,
  r: 13,
  t: 9,
  b: 8,
  f: 12,
  '(': 40,
  ')': 41,
  '\\': 92,
};

/** Read a literal string `( … )` with nesting, backslash escapes and octal codes. */
function readLiteral(cursor: Cursor): Uint8Array {
  const { text } = cursor;
  const out: number[] = [];
  let depth = 1;
  let index = cursor.index + 1;
  while (index < text.length) {
    const ch = text.charAt(index);
    if (ch === '\\') {
      index += 1;
      if (index >= text.length) break;
      const escaped = text.charAt(index);
      const simple = LITERAL_ESCAPES[escaped];
      if (simple !== undefined) {
        out.push(simple);
        index += 1;
      } else if (escaped === '\r' || escaped === '\n') {
        index += 1;
        if (escaped === '\r' && text.charAt(index) === '\n') index += 1;
      } else if (escaped >= '0' && escaped <= '7') {
        let octal = '';
        while (octal.length < 3 && text.charAt(index) >= '0' && text.charAt(index) <= '7') {
          octal += text.charAt(index);
          index += 1;
        }
        out.push(parseInt(octal, 8) & 0xff);
      } else {
        out.push(escaped.charCodeAt(0));
        index += 1;
      }
    } else if (ch === '(') {
      depth += 1;
      out.push(40);
      index += 1;
    } else if (ch === ')') {
      depth -= 1;
      index += 1;
      if (depth === 0) {
        cursor.index = index;
        return Uint8Array.from(out);
      }
      out.push(41);
    } else {
      out.push(ch.charCodeAt(0));
      index += 1;
    }
  }
  throw new PdfFailure('unterminated literal string');
}

/** Read a hexadecimal string `< … >`: whitespace ignored, an odd trailing nibble padded with 0. */
function readHexString(cursor: Cursor): Uint8Array {
  const { text } = cursor;
  const close = text.indexOf('>', cursor.index + 1);
  if (close === -1) throw new PdfFailure('unterminated hex string');
  const cleaned = text.slice(cursor.index + 1, close).replace(/\s+/g, '');
  cursor.index = close + 1;
  const bytes = parseHexDigits(cleaned.length % 2 === 0 ? cleaned : `${cleaned}0`);
  if (bytes === undefined) throw new PdfFailure('malformed hex string in content stream');
  return bytes;
}

/** Skip a `<< … >>` dictionary in the content stream, stepping over nested strings and dicts. */
function readDictToken(cursor: Cursor): ContentToken {
  const { text } = cursor;
  let depth = 1;
  let index = cursor.index + 2;
  while (index < text.length) {
    const ch = text.charAt(index);
    if (ch === '<' && text.charAt(index + 1) === '<') {
      depth += 1;
      index += 2;
    } else if (ch === '>' && text.charAt(index + 1) === '>') {
      depth -= 1;
      index += 2;
      if (depth === 0) {
        cursor.index = index;
        return { kind: 'dict' };
      }
    } else if (ch === '(') {
      const inner: Cursor = { text, index };
      readLiteral(inner);
      index = inner.index;
    } else if (ch === '<') {
      const inner: Cursor = { text, index };
      readHexString(inner);
      index = inner.index;
    } else {
      index += 1;
    }
  }
  throw new PdfFailure('unterminated dictionary in content stream');
}

/** Read an array `[ … ]` of tokens. */
function readArray(cursor: Cursor): readonly ContentToken[] {
  const { text } = cursor;
  cursor.index += 1;
  const items: ContentToken[] = [];
  for (;;) {
    skipSpace(cursor);
    if (cursor.index >= text.length) throw new PdfFailure('unterminated array in content stream');
    if (text.charAt(cursor.index) === ']') {
      cursor.index += 1;
      return items;
    }
    items.push(readToken(cursor));
  }
}

/** Read the token at the cursor: it must not be whitespace or a comment opener. */
function readToken(cursor: Cursor): ContentToken {
  const { text } = cursor;
  const ch = text.charAt(cursor.index);
  if (ch === '(') return { kind: 'string', bytes: readLiteral(cursor) };
  if (ch === '<') {
    if (text.charAt(cursor.index + 1) === '<') return readDictToken(cursor);
    return { kind: 'string', bytes: readHexString(cursor) };
  }
  if (ch === '[') return { kind: 'array', items: readArray(cursor) };
  if (ch === '/') {
    let index = cursor.index + 1;
    while (isTokenLetter(text.charAt(index))) index += 1;
    const name = text.slice(cursor.index + 1, index);
    cursor.index = index;
    return { kind: 'name', name };
  }
  const number = NUMBER_AT.exec(text.slice(cursor.index));
  if (number !== null) {
    cursor.index += number[0].length;
    return { kind: 'number', value: Number(number[0]) };
  }
  let index = cursor.index;
  while (isTokenLetter(text.charAt(index))) index += 1;
  if (index === cursor.index) {
    throw new PdfFailure(`unexpected delimiter "${ch}" in content stream`);
  }
  const name = text.slice(cursor.index, index);
  cursor.index = index;
  return { kind: 'operator', name };
}

/** Tokenise one content stream end to end. */
function tokenizeContent(content: string): readonly ContentToken[] {
  const cursor: Cursor = { text: content, index: 0 };
  const tokens: ContentToken[] = [];
  for (;;) {
    skipSpace(cursor);
    if (cursor.index >= cursor.text.length) return tokens;
    tokens.push(readToken(cursor));
  }
}

function lastString(operands: readonly ContentToken[]): Uint8Array | undefined {
  const last = operands[operands.length - 1];
  return last !== undefined && last.kind === 'string' ? last.bytes : undefined;
}

function lastArray(operands: readonly ContentToken[]): readonly ContentToken[] | undefined {
  const last = operands[operands.length - 1];
  return last !== undefined && last.kind === 'array' ? last.items : undefined;
}

/** Run one content stream's text operators and return the lines it draws. */
function linesOfContent(content: string, fontCmaps: ReadonlyMap<string, Cmap>): readonly string[] {
  const tokens = tokenizeContent(content);
  const lines: string[] = [];
  let current = '';
  let cmap: Cmap | null = null;
  let operands: ContentToken[] = [];
  const breakLine = (): void => {
    if (current !== '') {
      lines.push(current);
      current = '';
    }
  };
  for (const token of tokens) {
    if (token.kind !== 'operator') {
      operands.push(token);
      continue;
    }
    switch (token.name) {
      case 'BT':
      case 'ET':
      case 'Td':
      case 'TD':
      case 'Tm':
      case 'T*':
        breakLine();
        break;
      case 'Tf': {
        const font = operands[operands.length - 2];
        cmap =
          font !== undefined && font.kind === 'name' ? (fontCmaps.get(font.name) ?? null) : null;
        break;
      }
      case 'Tj': {
        const shown = lastString(operands);
        if (shown !== undefined) current += decodeText(shown, cmap);
        break;
      }
      case 'TJ': {
        const items = lastArray(operands);
        if (items !== undefined) {
          for (const item of items) {
            if (item.kind === 'string') {
              current += decodeText(item.bytes, cmap);
            } else if (item.kind === 'number' && item.value <= -TJ_SPACE_ADJUSTMENT) {
              current += ' ';
            }
          }
        }
        break;
      }
      case "'":
      case '"': {
        breakLine();
        const shown = lastString(operands);
        if (shown !== undefined) current += decodeText(shown, cmap);
        break;
      }
      default:
        break;
    }
    operands = [];
  }
  breakLine();
  return lines;
}

/** The text of one page: its content streams decoded in order, lines joined with LF. */
function pageText(dict: string, objects: Map<number, PdfObject>): string {
  const fontCmaps = fontCmapsOf(dict, objects);
  let text = '';
  for (const number of contentRefs(dict)) {
    const lines = linesOfContent(latin1Text(streamOf(objects, number)), fontCmaps);
    if (lines.length === 0) continue;
    text += (text === '' ? '' : '\n') + lines.join('\n');
  }
  return text;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  return latin1Text(bytes.subarray(0, 5)) === '%PDF-';
}

const detector: FormatDetector = {
  id: 'pdf-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (hasPdfHeader(bytes)) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob, _ctx): DecodeOutcome {
    try {
      const text = latin1Text(blob.bytes);
      if (!text.startsWith('%PDF-')) throw new PdfFailure('missing %PDF- header');
      if (/\/Encrypt\b/.test(text)) throw new PdfFailure('encrypted documents are not supported');
      const objects = scanObjects(text, blob.bytes);
      expandObjectStreams(objects);
      const pages = orderedPages(objects);
      const chunks: NormalisedChunk[] = [];
      let offset = 0;
      for (const [index, number] of pages.entries()) {
        const object = objects.get(number) as PdfObject;
        const text = pageText(object.dict, objects);
        if (text === '') continue;
        const length = codePointLength(text);
        chunks.push({
          id: `page-${index + 1}`,
          kind: 'block',
          span: { start: offset, end: offset + length },
          text,
          labels: { role: 'page', page: String(index + 1) },
        });
        offset += length + 1;
      }
      if (chunks.length === 0) {
        return { chunks: [], refusals: [refuse('empty', 'pdf has no extractable text')] };
      }
      return { chunks, refusals: [] };
    } catch (error) {
      const failure = error as Error;
      return { chunks: [], refusals: [refuse('decode-failed', `pdf: ${failure.message}`)] };
    }
  },
};

/** The PDF adapter, registered as `pdf` in the built-in registry. */
export const pdfAdapter: AdapterEntry = { detector, decoder };
