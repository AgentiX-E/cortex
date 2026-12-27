/**
 * Parquet adapter: the rows of a flat Apache Parquet table.
 *
 * ## What is read and what is not
 *
 * A Parquet file is `PAR1`, one page or more per column chunk, and a footer holding the Thrift
 * Compact Protocol `FileMetaData` (its length in the last four bytes before the trailing `PAR1`).
 * This decoder reads that footer, resolves the flat schema (the root element's children are the
 * leaf columns; every leaf is `REQUIRED` or `OPTIONAL`), walks each row group's column chunks from
 * the dictionary page (when one exists) through the data pages, and prints the rows.
 *
 * Pages may be `DATA_PAGE` (version 1) or `DICTIONARY_PAGE`; `INDEX_PAGE` pages are skipped and
 * `DATA_PAGE_V2` is refused by name. A data page is decompressed as a whole (`UNCOMPRESSED`, the
 * Snappy block format, or gzip) and then read as: the definition levels, when the column is
 * optional, as an RLE/bit-packed hybrid with a four-byte length prefix; and the values, as PLAIN
 * or as `RLE_DICTIONARY`/`PLAIN_DICTIONARY` indices into the page's dictionary (whose own page is
 * always PLAIN). A `BOOLEAN` value page is read as LSB-first bit-packed PLAIN. Numbers print in
 * decimal (`INT64` through `BigInt`, so full-width values do not lose their low digits), booleans
 * as `true`/`false`, and byte arrays (both `BYTE_ARRAY` and `FIXED_LEN_BYTE_ARRAY`) as UTF-8 text.
 * A null prints as `null`.
 *
 * Deliberately outside this slice: nested schemas (groups and repeated fields), `INT96`, the
 * `DELTA_*`, `BYTE_STREAM_SPLIT` and `ALP` encodings, RLE-encoded boolean value pages, Data Page
 * V2, codecs other than the three above (`LZO`, `BROTLI`, `LZ4`, `ZSTD`), encryption and external
 * column files. Each is a named `decode-failed` refusal rather than a silent misread.
 *
 * ## Why the footer reader skips unknown fields
 *
 * `FileMetaData` only ever grows: `created_by`, key/value metadata, column orders and logical
 * types are all fields this decoder does not use and future writers add more. A reader that only
 * knew its own field ids would fail on every newer writer, so every unknown field is walked by its
 * Thrift compact type and ignored. The same walker lets a known struct keep its named fields and
 * skip the rest.
 *
 * ## Security boundary
 *
 * Every read is bounded by the buffer it comes from: the footer length must fit the file and stay
 * under {@link PARQUET_MAX_FOOTER_BYTES}, every page must fit before the footer, Snappy copies and
 * RLE runs are checked against the output they write into, and a gzip page passes through the
 * package's bounded inflater. Malformed input is a `decode-failed` refusal naming the structure; a
 * file with zero rows is the `empty` refusal.
 */

import { inflateRaw } from '../../archive/inflate.js';
import type {
  AdapterEntry,
  DecodeOutcome,
  Decoder,
  FormatDetector,
  NormalisedChunk,
} from '../../spi/contracts.js';
import { codePointLength, utf8Text } from '../../text/codepoints.js';
import { accept, emptyProbe, hintSays, mismatch, refuse } from '../shared.js';

const FORMAT_ID = 'parquet';
const VERSION = '1';
const EXTENSIONS = ['.parquet'];
const FOOTER_TRAILER = 8;
/** Ceiling on the footer the decoder will read; keeps a hostile length from being trusted. */
const PARQUET_MAX_FOOTER_BYTES = 64 * 1024 * 1024;

/** Physical types (`Type` in parquet.thrift). */
const TYPE_BOOLEAN = 0;
const TYPE_INT32 = 1;
const TYPE_INT64 = 2;
const TYPE_INT96 = 3;
const TYPE_FLOAT = 4;
const TYPE_DOUBLE = 5;
const TYPE_BYTE_ARRAY = 6;
const TYPE_FIXED_LEN_BYTE_ARRAY = 7;

/** Field repetition. */
const REP_REQUIRED = 0;
const REP_OPTIONAL = 1;
const REP_REPEATED = 2;

/** Value encodings used by this slice. */
const ENCODING_PLAIN = 0;
const ENCODING_PLAIN_DICTIONARY = 2;
const ENCODING_RLE = 3;
const ENCODING_RLE_DICTIONARY = 8;

/** Compression codecs this slice understands. */
const CODEC_UNCOMPRESSED = 0;
const CODEC_SNAPPY = 1;
const CODEC_GZIP = 2;

/** Page types. */
const PAGE_DATA = 0;
const PAGE_INDEX = 1;
const PAGE_DICTIONARY = 2;
const PAGE_DATA_V2 = 3;

/** Thrift Compact Protocol type ids. */
const CT_TRUE = 1;
const CT_FALSE = 2;
const CT_BYTE = 3;
const CT_I16 = 4;
const CT_I32 = 5;
const CT_I64 = 6;
const CT_DOUBLE = 7;
const CT_BINARY = 8;
const CT_LIST = 9;
const CT_SET = 10;
const CT_STRUCT = 12;

/** Raised internally when the file is not the Parquet this decoder can read; refused at the boundary. */
class ParquetFailure extends Error {}

const SUPPORTED_TYPES: ReadonlySet<number> = new Set([
  TYPE_BOOLEAN,
  TYPE_INT32,
  TYPE_INT64,
  TYPE_FLOAT,
  TYPE_DOUBLE,
  TYPE_BYTE_ARRAY,
  TYPE_FIXED_LEN_BYTE_ARRAY,
]);

function hasMagic(bytes: Uint8Array, at: number): boolean {
  return (
    bytes[at] === 0x50 && bytes[at + 1] === 0x41 && bytes[at + 2] === 0x52 && bytes[at + 3] === 0x31
  );
}

function looksLikeParquet(bytes: Uint8Array): boolean {
  return bytes.length >= 12 && hasMagic(bytes, 0) && hasMagic(bytes, bytes.length - 4);
}

function u32le(bytes: Uint8Array, at: number, end: number): number {
  if (at < 0 || at + 4 > end)
    throw new ParquetFailure('unsigned integer runs past the end of the buffer');
  return (
    ((bytes[at] as number) |
      ((bytes[at + 1] as number) << 8) |
      ((bytes[at + 2] as number) << 16) |
      ((bytes[at + 3] as number) << 24)) >>>
    0
  );
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The Thrift Compact Protocol reader over one bounded region of a buffer. */
class Reader {
  #at: number;

  constructor(
    readonly bytes: Uint8Array,
    start: number,
    readonly end: number,
  ) {
    this.#at = start;
  }

  get at(): number {
    return this.#at;
  }

  byte(): number {
    if (this.#at >= this.end)
      throw new ParquetFailure('thrift value runs past the end of its buffer');
    const value = this.bytes[this.#at] as number;
    this.#at += 1;
    return value;
  }

  skip(count: number): void {
    if (this.#at + count > this.end)
      throw new ParquetFailure('thrift value runs past the end of its buffer');
    this.#at += count;
  }

  varint(): number {
    let result = 0;
    let scale = 1;
    for (let index = 0; index < 10; index += 1) {
      const byte = this.byte();
      result += (byte & 0x7f) * scale;
      if ((byte & 0x80) === 0) return result;
      scale *= 128;
    }
    throw new ParquetFailure('thrift varint is longer than ten bytes');
  }

  zigzag(): number {
    const value = this.varint();
    return value % 2 === 0 ? value / 2 : -(value + 1) / 2;
  }

  binary(): Uint8Array {
    const length = this.varint();
    this.skip(length);
    return this.bytes.subarray(this.#at - length, this.#at);
  }
}

/** Walk one compact-protocol struct, handing each field to `onField`; stop at the STOP byte. */
function readStruct(
  reader: Reader,
  onField: (id: number, type: number, body: Reader) => void,
): void {
  let last = 0;
  for (;;) {
    const header = reader.byte();
    if (header === 0) return;
    const type = header & 0x0f;
    const delta = header >> 4;
    const id = delta === 0 ? reader.zigzag() : last + delta;
    last = id;
    onField(id, type, reader);
  }
}

/** Walk a compact-protocol list and read each element with `readItem`. */
function readList<T>(reader: Reader, readItem: (body: Reader) => T): T[] {
  const header = reader.byte();
  let size = header >> 4;
  if (size === 15) size = reader.varint();
  const items: T[] = [];
  for (let index = 0; index < size; index += 1) items.push(readItem(reader));
  return items;
}

/** Skip one value of the given compact-protocol type. */
function skipValue(reader: Reader, type: number): void {
  if (type === CT_TRUE || type === CT_FALSE) return;
  if (type === CT_BYTE) {
    reader.skip(1);
    return;
  }
  if (type === CT_I16 || type === CT_I32 || type === CT_I64) {
    reader.varint();
    return;
  }
  if (type === CT_DOUBLE) {
    reader.skip(8);
    return;
  }
  if (type === CT_BINARY) {
    reader.skip(reader.varint());
    return;
  }
  if (type === CT_LIST || type === CT_SET) {
    const header = reader.byte();
    let size = header >> 4;
    const element = header & 0x0f;
    if (size === 15) size = reader.varint();
    if (element === CT_TRUE || element === CT_FALSE) {
      reader.skip(size);
      return;
    }
    for (let index = 0; index < size; index += 1) skipValue(reader, element);
    return;
  }
  if (type === CT_STRUCT) {
    for (;;) {
      const header = reader.byte();
      if (header === 0) return;
      if (header >> 4 === 0) reader.zigzag();
      skipValue(reader, header & 0x0f);
    }
  }
  throw new ParquetFailure(`unsupported thrift compact type ${String(type)}`);
}

/** One `SchemaElement`. */
type SchemaElement = {
  type: number;
  typeLength: number;
  repetition: number;
  name: string;
  numChildren: number;
};

function parseSchemaElement(reader: Reader): SchemaElement {
  const element: SchemaElement = {
    type: -1,
    typeLength: 0,
    repetition: -1,
    name: '',
    numChildren: -1,
  };
  readStruct(reader, (id, type, body) => {
    if (id === 1) element.type = body.zigzag();
    else if (id === 2) element.typeLength = body.zigzag();
    else if (id === 3) element.repetition = body.zigzag();
    else if (id === 4) element.name = utf8Text(body.binary());
    else if (id === 5) element.numChildren = body.zigzag();
    else skipValue(body, type);
  });
  return element;
}

/** One leaf column after the schema's root has been folded in. */
type LeafColumn = {
  readonly name: string;
  readonly physical: number;
  readonly typeLength: number;
  readonly optional: boolean;
};

type ColumnChunk = {
  readonly filePath: string;
  readonly metadata: ColumnMetadata | null;
};

type ColumnMetadata = {
  readonly physical: number;
  readonly path: readonly string[];
  readonly codec: number;
  readonly numValues: number;
  readonly dataPageOffset: number;
  readonly dictionaryPageOffset: number;
};

type RowGroup = {
  readonly numRows: number;
  readonly columns: readonly ColumnChunk[];
};

type FileMetadata = {
  readonly numRows: number;
  readonly rowGroups: readonly RowGroup[];
  readonly schema: readonly SchemaElement[];
};

type DataPageHeader = {
  readonly numValues: number;
  readonly encoding: number;
  readonly definitionLevelEncoding: number;
};

type DictionaryPageHeader = {
  readonly numValues: number;
  readonly encoding: number;
};

type PageHeader = {
  readonly type: number;
  readonly uncompressedSize: number;
  readonly compressedSize: number;
  readonly dataPage: DataPageHeader | null;
  readonly dictionaryPage: DictionaryPageHeader | null;
};

function parseColumnMetadata(reader: Reader): ColumnMetadata {
  let physical = -1;
  let path: string[] = [];
  let codec = -1;
  let numValues = 0;
  let dataPageOffset = -1;
  let dictionaryPageOffset = -1;
  readStruct(reader, (id, type, body) => {
    if (id === 1) physical = body.zigzag();
    else if (id === 3) path = readList(body, (item) => utf8Text(item.binary()));
    else if (id === 4) codec = body.zigzag();
    else if (id === 5) numValues = body.zigzag();
    else if (id === 9) dataPageOffset = body.zigzag();
    else if (id === 11) dictionaryPageOffset = body.zigzag();
    else skipValue(body, type);
  });
  return { physical, path, codec, numValues, dataPageOffset, dictionaryPageOffset };
}

function parseColumnChunk(reader: Reader): ColumnChunk {
  let filePath = '';
  let metadata: ColumnMetadata | null = null;
  readStruct(reader, (id, type, body) => {
    if (id === 1) filePath = utf8Text(body.binary());
    else if (id === 3) metadata = parseColumnMetadata(body);
    else skipValue(body, type);
  });
  return { filePath, metadata };
}

function parseRowGroup(reader: Reader): RowGroup {
  let numRows = 0;
  const columns: ColumnChunk[] = [];
  readStruct(reader, (id, type, body) => {
    if (id === 1) columns.push(...readList(body, parseColumnChunk));
    else if (id === 3) numRows = body.zigzag();
    else skipValue(body, type);
  });
  return { numRows, columns };
}

function parseFileMetadata(reader: Reader): FileMetadata {
  let numRows = -1;
  const schema: SchemaElement[] = [];
  const rowGroups: RowGroup[] = [];
  readStruct(reader, (id, type, body) => {
    if (id === 2) schema.push(...readList(body, parseSchemaElement));
    else if (id === 3) numRows = body.zigzag();
    else if (id === 4) rowGroups.push(...readList(body, parseRowGroup));
    else skipValue(body, type);
  });
  return { numRows, rowGroups, schema };
}

function parseDataPageHeader(reader: Reader): DataPageHeader {
  let numValues = 0;
  let encoding = -1;
  let definitionLevelEncoding = -1;
  readStruct(reader, (id, type, body) => {
    if (id === 1) numValues = body.zigzag();
    else if (id === 2) encoding = body.zigzag();
    else if (id === 3) definitionLevelEncoding = body.zigzag();
    else skipValue(body, type);
  });
  return { numValues, encoding, definitionLevelEncoding };
}

function parseDictionaryPageHeader(reader: Reader): DictionaryPageHeader {
  let numValues = 0;
  let encoding = -1;
  readStruct(reader, (id, type, body) => {
    if (id === 1) numValues = body.zigzag();
    else if (id === 2) encoding = body.zigzag();
    else skipValue(body, type);
  });
  return { numValues, encoding };
}

function parsePageHeader(reader: Reader): PageHeader {
  let type = -1;
  let uncompressedSize = 0;
  let compressedSize = 0;
  let dataPage: DataPageHeader | null = null;
  let dictionaryPage: DictionaryPageHeader | null = null;
  readStruct(reader, (id, fieldType, body) => {
    if (id === 1) type = body.zigzag();
    else if (id === 2) uncompressedSize = body.zigzag();
    else if (id === 3) compressedSize = body.zigzag();
    else if (id === 5) dataPage = parseDataPageHeader(body);
    else if (id === 7) dictionaryPage = parseDictionaryPageHeader(body);
    else skipValue(body, fieldType);
  });
  return { type, uncompressedSize, compressedSize, dataPage, dictionaryPage };
}

/** Resolve the schema into its leaf columns, refusing anything outside the flat slice. */
function leafColumnsOf(schema: readonly SchemaElement[]): LeafColumn[] {
  if (schema.length === 0) throw new ParquetFailure('file metadata carries no schema');
  const root = schema[0] as SchemaElement;
  const declared = root.numChildren < 0 ? 0 : root.numChildren;
  const leaves = schema.slice(1);
  if (leaves.length !== declared) {
    throw new ParquetFailure(
      `schema root declares ${declared} children but lists ${leaves.length} elements`,
    );
  }
  const columns: LeafColumn[] = [];
  for (const element of leaves) {
    if (element.numChildren > 0) {
      throw new ParquetFailure(`nested parquet schema at "${element.name}" is not supported`);
    }
    if (element.repetition === REP_REPEATED) {
      throw new ParquetFailure(`repeated column "${element.name}" is not supported`);
    }
    if (element.repetition !== REP_REQUIRED && element.repetition !== REP_OPTIONAL) {
      throw new ParquetFailure(`column "${element.name}" has no repetition type`);
    }
    if (element.type === TYPE_INT96) {
      throw new ParquetFailure(
        `column "${element.name}" uses INT96, which this decoder does not read`,
      );
    }
    if (!SUPPORTED_TYPES.has(element.type)) {
      throw new ParquetFailure(
        `column "${element.name}" has unsupported physical type ${String(element.type)}`,
      );
    }
    if (element.name.trim() === '') throw new ParquetFailure('a schema column has no name');
    columns.push({
      name: element.name,
      physical: element.type,
      typeLength: element.typeLength,
      optional: element.repetition === REP_OPTIONAL,
    });
  }
  if (columns.length === 0) throw new ParquetFailure('parquet schema has no columns');
  return columns;
}

/** Decode an RLE/bit-packed hybrid stream into exactly `count` values. */
function decodeHybrid(
  bytes: Uint8Array,
  start: number,
  end: number,
  bitWidth: number,
  count: number,
): number[] {
  const values: number[] = [];
  let at = start;
  while (values.length < count) {
    if (at >= end) throw new ParquetFailure('RLE stream ends after a shorter run than declared');
    let header = 0;
    let scale = 1;
    for (;;) {
      if (at >= end) throw new ParquetFailure('RLE run header is truncated');
      const byte = bytes[at] as number;
      at += 1;
      header += (byte & 0x7f) * scale;
      scale *= 128;
      if ((byte & 0x80) === 0) break;
    }
    if ((header & 1) === 1) {
      const groups = header >> 1;
      const total = groups * 8;
      const size = groups * bitWidth;
      if (at + size > end) throw new ParquetFailure('bit-packed run runs past the end of the page');
      for (let index = 0; index < total; index += 1) {
        if (values.length >= count) break;
        let value = 0;
        const bitStart = index * bitWidth;
        for (let bit = 0; bit < bitWidth; bit += 1) {
          const position = bitStart + bit;
          const byte = bytes[at + (position >> 3)] as number;
          value += ((byte >> (position & 7)) & 1) * 2 ** bit;
        }
        values.push(value);
      }
      at += size;
    } else {
      const run = header >> 1;
      if (run === 0) throw new ParquetFailure('RLE run declares zero values');
      const width = Math.ceil(bitWidth / 8);
      if (at + width > end) throw new ParquetFailure('RLE run value runs past the end of the page');
      let value = 0;
      for (let index = 0; index < width; index += 1) {
        value += (bytes[at + index] as number) * 2 ** (8 * index);
      }
      at += width;
      for (let index = 0; index < run && values.length < count; index += 1) values.push(value);
    }
  }
  return values;
}

function decodePlain(data: Uint8Array, start: number, column: LeafColumn, count: number): string[] {
  const values: string[] = [];
  const view = viewOf(data);
  if (column.physical === TYPE_BOOLEAN) {
    if (start + Math.ceil(count / 8) > data.length) {
      throw new ParquetFailure(`boolean page is shorter than its ${count} values`);
    }
    for (let index = 0; index < count; index += 1) {
      const byte = data[start + (index >> 3)] as number;
      values.push(((byte >> (index & 7)) & 1) === 1 ? 'true' : 'false');
    }
    return values;
  }
  if (column.physical === TYPE_BYTE_ARRAY || column.physical === TYPE_FIXED_LEN_BYTE_ARRAY) {
    if (column.physical === TYPE_FIXED_LEN_BYTE_ARRAY) {
      const width = column.typeLength;
      if (width <= 0) {
        throw new ParquetFailure(`fixed-length column "${column.name}" has no usable length`);
      }
      if (start + width * count > data.length) {
        throw new ParquetFailure(`fixed-length page is shorter than its ${count} values`);
      }
      for (let index = 0; index < count; index += 1) {
        const at = start + index * width;
        values.push(utf8Text(data.subarray(at, at + width)));
      }
      return values;
    }
    let at = start;
    for (let index = 0; index < count; index += 1) {
      if (at + 4 > data.length)
        throw new ParquetFailure('byte-array page is shorter than its values');
      const length = view.getUint32(at, true);
      at += 4;
      if (at + length > data.length)
        throw new ParquetFailure('byte-array value runs past the page');
      values.push(utf8Text(data.subarray(at, at + length)));
      at += length;
    }
    return values;
  }
  const wide = column.physical === TYPE_INT64 || column.physical === TYPE_DOUBLE;
  const width = wide ? 8 : 4;
  if (start + width * count > data.length) {
    throw new ParquetFailure(`fixed-width page is shorter than its ${count} values`);
  }
  for (let index = 0; index < count; index += 1) {
    const at = start + index * width;
    if (column.physical === TYPE_INT32) values.push(String(view.getInt32(at, true)));
    else if (column.physical === TYPE_INT64) values.push(view.getBigInt64(at, true).toString());
    else if (column.physical === TYPE_FLOAT) values.push(String(view.getFloat32(at, true)));
    else values.push(String(view.getFloat64(at, true)));
  }
  return values;
}

function decodeValues(
  data: Uint8Array,
  start: number,
  column: LeafColumn,
  encoding: number,
  count: number,
  dictionary: readonly string[] | null,
): string[] {
  if (encoding === ENCODING_PLAIN) return decodePlain(data, start, column, count);
  if (encoding === ENCODING_RLE_DICTIONARY || encoding === ENCODING_PLAIN_DICTIONARY) {
    if (dictionary === null) {
      throw new ParquetFailure(
        `column "${column.name}" has a dictionary-encoded page without a dictionary page`,
      );
    }
    if (start >= data.length) throw new ParquetFailure('dictionary-encoded page holds no indexes');
    const bitWidth = data[start] as number;
    if (bitWidth > 32) {
      throw new ParquetFailure(`dictionary indexes declare ${String(bitWidth)} bits, more than 32`);
    }
    return decodeHybrid(data, start + 1, data.length, bitWidth, count).map((index) => {
      const value = dictionary[index];
      if (value === undefined) {
        throw new ParquetFailure(
          `dictionary index ${String(index)} is outside the ${String(dictionary.length)}-entry dictionary`,
        );
      }
      return value;
    });
  }
  throw new ParquetFailure(`unsupported parquet value encoding ${String(encoding)}`);
}

/** Decompress one Snappy block into its declared length. */
function snappyDecompress(data: Uint8Array): Uint8Array {
  let at = 0;
  let length = 0;
  let scale = 1;
  for (;;) {
    if (at >= data.length) throw new ParquetFailure('snappy preamble is truncated');
    const byte = data[at] as number;
    at += 1;
    length += (byte & 0x7f) * scale;
    scale *= 128;
    if ((byte & 0x80) === 0) break;
  }
  const out = new Uint8Array(length);
  let written = 0;
  while (at < data.length) {
    const tag = data[at] as number;
    at += 1;
    const kind = tag & 3;
    if (kind === 0) {
      let size = tag >> 2;
      if (size < 60) {
        size += 1;
      } else {
        const extra = size - 59;
        if (at + extra > data.length)
          throw new ParquetFailure('snappy literal length is truncated');
        let value = 0;
        for (let index = 0; index < extra; index += 1) {
          value += (data[at + index] as number) * 2 ** (8 * index);
        }
        at += extra;
        size = value + 1;
      }
      if (at + size > data.length) throw new ParquetFailure('snappy literal runs past the input');
      if (written + size > length) throw new ParquetFailure('snappy literal overruns its output');
      for (let index = 0; index < size; index += 1) {
        out[written] = data[at + index] as number;
        written += 1;
      }
      at += size;
      continue;
    }
    let size: number;
    let offset: number;
    if (kind === 1) {
      if (at + 1 > data.length) throw new ParquetFailure('snappy copy is truncated');
      size = ((tag >> 2) & 0x7) + 4;
      offset = ((tag >> 5) << 8) | (data[at] as number);
      at += 1;
    } else if (kind === 2) {
      if (at + 2 > data.length) throw new ParquetFailure('snappy copy is truncated');
      size = (tag >> 2) + 1;
      offset = ((data[at] as number) | ((data[at + 1] as number) << 8)) >>> 0;
      at += 2;
    } else {
      if (at + 4 > data.length) throw new ParquetFailure('snappy copy is truncated');
      size = (tag >> 2) + 1;
      offset =
        ((data[at] as number) |
          ((data[at + 1] as number) << 8) |
          ((data[at + 2] as number) << 16)) +
        (data[at + 3] as number) * 2 ** 24;
      at += 4;
    }
    if (offset === 0) throw new ParquetFailure('snappy copy names offset zero');
    if (offset > written) throw new ParquetFailure('snappy copy reaches before its output');
    if (written + size > length) throw new ParquetFailure('snappy copy overruns its output');
    for (let index = 0; index < size; index += 1) {
      out[written] = out[written - offset] as number;
      written += 1;
    }
  }
  if (written !== length)
    throw new ParquetFailure(`snappy block produced ${written} bytes, expected ${length}`);
  return out;
}

function skipZeroTerminated(data: Uint8Array, start: number): number {
  let at = start;
  while (at < data.length && data[at] !== 0) at += 1;
  if (at >= data.length) throw new ParquetFailure('gzip header text is not terminated');
  return at + 1;
}

/** Decompress one gzip page: header flags, the raw deflate stream, then the ISIZE trailer. */
function gunzip(data: Uint8Array, expected: number): Uint8Array {
  if (data.length < 18) throw new ParquetFailure('gzip page is too short');
  if (data[0] !== 0x1f || data[1] !== 0x8b) {
    throw new ParquetFailure('gzip page does not carry the gzip magic');
  }
  if (data[2] !== 8) {
    throw new ParquetFailure(`gzip page uses compression method ${String(data[2])}, not deflate`);
  }
  const flags = data[3] as number;
  let at = 10;
  if ((flags & 0x04) !== 0) {
    const extra = (data[at] as number) | ((data[at + 1] as number) << 8);
    at += 2 + extra;
  }
  if ((flags & 0x08) !== 0) at = skipZeroTerminated(data, at);
  if ((flags & 0x10) !== 0) at = skipZeroTerminated(data, at);
  if ((flags & 0x02) !== 0) at += 2;
  if (at > data.length - 8) throw new ParquetFailure('gzip header runs past the end of the page');
  const inflated = inflateRaw(data.subarray(at, data.length - 8));
  if (!inflated.ok) {
    throw new ParquetFailure(`gzip page could not be inflated: ${inflated.detail}`);
  }
  const size = viewOf(data).getUint32(data.length - 4, true);
  if (inflated.bytes.length !== expected || size !== inflated.bytes.length) {
    throw new ParquetFailure(
      `gzip page inflates to ${inflated.bytes.length} bytes, expected ${expected}`,
    );
  }
  return inflated.bytes;
}

function decompress(codec: number, raw: Uint8Array, expected: number): Uint8Array {
  if (codec === CODEC_UNCOMPRESSED) {
    if (raw.length !== expected) {
      throw new ParquetFailure(
        `uncompressed page holds ${raw.length} bytes but declares ${expected}`,
      );
    }
    return raw;
  }
  if (codec === CODEC_SNAPPY) {
    const out = snappyDecompress(raw);
    if (out.length !== expected) {
      throw new ParquetFailure(`snappy page inflates to ${out.length} bytes, expected ${expected}`);
    }
    return out;
  }
  if (codec === CODEC_GZIP) return gunzip(raw, expected);
  throw new ParquetFailure(`unsupported parquet compression codec ${String(codec)}`);
}

/** Read one column chunk into its `numValues` printed values (`null` for undefined entries). */
function readColumn(
  bytes: Uint8Array,
  chunk: ColumnChunk,
  column: LeafColumn,
  expectedRows: number,
  footerStart: number,
): (string | null)[] {
  if (chunk.filePath !== '') {
    throw new ParquetFailure(
      `column "${column.name}" lives in an external file "${chunk.filePath}", which this decoder does not read`,
    );
  }
  const meta = chunk.metadata;
  if (meta === null) throw new ParquetFailure(`column "${column.name}" has no column metadata`);
  if (meta.path.length !== 1 || meta.path[0] !== column.name) {
    throw new ParquetFailure(`column "${column.name}" is stored as "${meta.path.join('.')}"`);
  }
  if (meta.physical !== column.physical) {
    throw new ParquetFailure(
      `column "${column.name}" changes its physical type between the schema and the row group`,
    );
  }
  if (meta.numValues !== expectedRows) {
    throw new ParquetFailure(
      `column "${column.name}" holds ${String(meta.numValues)} values for ${String(expectedRows)} rows`,
    );
  }
  const start = meta.dictionaryPageOffset >= 0 ? meta.dictionaryPageOffset : meta.dataPageOffset;
  if (start < 4 || start >= footerStart) {
    throw new ParquetFailure(`column "${column.name}" starts past the end of the file`);
  }
  const values: (string | null)[] = [];
  let dictionary: readonly string[] | null = null;
  let seen = 0;
  let pageAt = start;
  while (seen < meta.numValues) {
    const reader = new Reader(bytes, pageAt, footerStart);
    const page = parsePageHeader(reader);
    const dataStart = reader.at;
    if (page.compressedSize < 0 || dataStart + page.compressedSize > footerStart) {
      throw new ParquetFailure(`page in column "${column.name}" runs past the end of the data`);
    }
    const raw = bytes.subarray(dataStart, dataStart + page.compressedSize);
    pageAt = dataStart + page.compressedSize;
    if (page.type === PAGE_INDEX) continue;
    if (page.type === PAGE_DATA_V2) {
      throw new ParquetFailure(
        `column "${column.name}" uses a Data Page V2, which this decoder does not read`,
      );
    }
    if (page.type === PAGE_DICTIONARY) {
      const header = page.dictionaryPage;
      if (header === null) throw new ParquetFailure('dictionary page carries no dictionary header');
      if (header.encoding !== ENCODING_PLAIN) {
        throw new ParquetFailure(
          `dictionary page uses encoding ${String(header.encoding)}, only PLAIN is supported`,
        );
      }
      const block = decompress(meta.codec, raw, page.uncompressedSize);
      dictionary = decodePlain(block, 0, column, header.numValues);
      continue;
    }
    if (page.type !== PAGE_DATA) {
      throw new ParquetFailure(`unknown parquet page type ${String(page.type)}`);
    }
    const header = page.dataPage;
    if (header === null) throw new ParquetFailure('data page carries no data page header');
    if (header.numValues <= 0) throw new ParquetFailure('data page declares no values');
    const block = decompress(meta.codec, raw, page.uncompressedSize);
    let levels: number[] | null = null;
    let cursor = 0;
    let nonNull = header.numValues;
    if (column.optional) {
      if (header.definitionLevelEncoding !== ENCODING_RLE) {
        throw new ParquetFailure(
          `definition levels use encoding ${String(header.definitionLevelEncoding)}, only RLE is supported`,
        );
      }
      const levelBytes = u32le(block, 0, block.length);
      if (4 + levelBytes > block.length) {
        throw new ParquetFailure('definition levels run past the end of the page');
      }
      levels = decodeHybrid(block, 4, 4 + levelBytes, 1, header.numValues);
      cursor = 4 + levelBytes;
      nonNull = levels.reduce((total, level) => total + level, 0);
    }
    const encoded = decodeValues(block, cursor, column, header.encoding, nonNull, dictionary);
    let next = 0;
    for (let index = 0; index < header.numValues; index += 1) {
      const defined = levels === null || (levels[index] as number) === 1;
      if (defined) {
        values.push(encoded[next] as string);
        next += 1;
      } else {
        values.push(null);
      }
    }
    seen += header.numValues;
    if (seen > meta.numValues) {
      throw new ParquetFailure(
        `column "${column.name}" has more values than its ${String(meta.numValues)} declared`,
      );
    }
  }
  return values;
}

/** Assemble every row of the file as printed cells keyed by column name, in schema order. */
function tableRows(
  bytes: Uint8Array,
  footer: FileMetadata,
  columns: readonly LeafColumn[],
  footerStart: number,
): Record<string, string>[] {
  if (footer.numRows < 0) throw new ParquetFailure('file metadata declares no row count');
  const rows: Record<string, string>[] = [];
  let total = 0;
  for (const group of footer.rowGroups) {
    if (group.columns.length !== columns.length) {
      throw new ParquetFailure(
        `row group holds ${group.columns.length} columns for ${columns.length} schema columns`,
      );
    }
    const columnValues: (string | null)[][] = [];
    for (let index = 0; index < columns.length; index += 1) {
      columnValues.push(
        readColumn(
          bytes,
          group.columns[index] as ColumnChunk,
          columns[index] as LeafColumn,
          group.numRows,
          footerStart,
        ),
      );
    }
    for (let row = 0; row < group.numRows; row += 1) {
      const cells: Record<string, string> = {};
      for (let index = 0; index < columns.length; index += 1) {
        const value = (columnValues[index] as (string | null)[])[row];
        cells[(columns[index] as LeafColumn).name] = value === null ? 'null' : (value as string);
      }
      rows.push(cells);
    }
    total += group.numRows;
  }
  if (total !== footer.numRows) {
    throw new ParquetFailure(
      `file declares ${String(footer.numRows)} rows but its row groups hold ${String(total)}`,
    );
  }
  return rows;
}

function parseFile(bytes: Uint8Array): {
  footer: FileMetadata;
  footerStart: number;
} {
  if (!looksLikeParquet(bytes)) {
    throw new ParquetFailure('missing the PAR1 header or footer magic');
  }
  const footerLength = u32le(bytes, bytes.length - FOOTER_TRAILER, bytes.length);
  if (footerLength > PARQUET_MAX_FOOTER_BYTES) {
    throw new ParquetFailure(
      `footer of ${footerLength} bytes exceeds the ${PARQUET_MAX_FOOTER_BYTES}-byte ceiling`,
    );
  }
  const footerStart = bytes.length - FOOTER_TRAILER - footerLength;
  if (footerStart < 4) throw new ParquetFailure('footer overlaps the header');
  const reader = new Reader(bytes, footerStart, bytes.length - FOOTER_TRAILER);
  const parsed = parseFileMetadata(reader);
  return {
    footer: parsed,
    footerStart,
  };
}

const detector: FormatDetector = {
  id: 'parquet-detector',
  version: VERSION,
  probe(bytes, hint) {
    if (bytes.length === 0) return emptyProbe();
    if (hintSays(hint, FORMAT_ID, EXTENSIONS)) return accept(FORMAT_ID, VERSION, 0.95);
    if (looksLikeParquet(bytes)) return accept(FORMAT_ID, VERSION, 0.9);
    return mismatch(FORMAT_ID);
  },
};

const decoder: Decoder = {
  formatId: FORMAT_ID,
  version: VERSION,
  capabilities: ['span-addressable', 'streaming'],
  decode(blob, _ctx): DecodeOutcome {
    const failed = (detail: string): DecodeOutcome => ({
      chunks: [],
      refusals: [refuse('decode-failed', `parquet: ${detail}`)],
    });
    const bytes = blob.bytes;
    try {
      const { footer, footerStart } = parseFile(bytes);
      const columns = leafColumnsOf(footer.schema);
      const rows = tableRows(bytes, footer, columns, footerStart);
      const chunks: NormalisedChunk[] = [];
      let offset = 0;
      let rowNumber = 0;
      for (const cells of rows) {
        rowNumber += 1;
        const text = Object.entries(cells)
          .map(([name, value]) => `${name}=${value}`)
          .join('\t');
        const length = codePointLength(text);
        chunks.push({
          id: `row-${String(rowNumber)}`,
          kind: 'row',
          span: { start: offset, end: offset + length },
          text,
          cells,
          labels: { role: 'row' },
        });
        offset += length + 1;
      }
      if (chunks.length === 0) {
        return { chunks: [], refusals: [refuse('empty', 'parquet has no rows')] };
      }
      return { chunks, refusals: [] };
    } catch (error) {
      return failed((error as Error).message);
    }
  },
};

/** The Parquet adapter, registered as `parquet` in the built-in registry. */
export const parquetAdapter: AdapterEntry = { detector, decoder };
