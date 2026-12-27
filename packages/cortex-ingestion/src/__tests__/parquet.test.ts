/**
 * The parquet adapter over handcrafted files: probing, the Thrift Compact footer, flat schemas,
 * pages (plain, dictionary, gzip, snappy), the RLE/bit-packed hybrid, every physical type and every
 * named refusal.
 *
 * The fixtures are built from the format itself (a tiny Thrift Compact writer and page assemblers
 * below) rather than from a writer dependency, so a refusal can be aimed at one structure at a
 * time. `test_parquet_interop.py` covers files written by pyarrow.
 */
import { deflateRawSync, gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { parquetAdapter } from '../adapters/structured/parquet.js';
import { codePointLength } from '../text/codepoints.js';

function entry() {
  if (parquetAdapter.detector === undefined || parquetAdapter.decoder === undefined) {
    throw new Error('parquet adapter fixture is incomplete');
  }
  return { detector: parquetAdapter.detector, decoder: parquetAdapter.decoder };
}

const { detector, decoder } = entry();

const utf8 = new TextEncoder();
const PAR1 = [0x50, 0x41, 0x52, 0x31];

const T_BOOLEAN = 0;
const T_INT32 = 1;
const T_INT64 = 2;
const T_INT96 = 3;
const T_FLOAT = 4;
const T_DOUBLE = 5;
const T_BYTE_ARRAY = 6;
const T_FIXED = 7;

// -------------------------------------------------------------------------------------------------
// Thrift Compact writer (enough for the metadata structs and for unknown-field fixtures)
// -------------------------------------------------------------------------------------------------

type TField = { readonly id: number; readonly type: number; readonly bytes: number[] };

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  do {
    let byte = rest % 128;
    rest = Math.floor(rest / 128);
    if (rest > 0) byte |= 0x80;
    out.push(byte);
  } while (rest > 0);
  return out;
}

function zigzag(value: number): number {
  return value < 0 ? -2 * value - 1 : 2 * value;
}

function thriftStruct(fields: TField[]): number[] {
  const out: number[] = [];
  let last = 0;
  for (const field of fields) {
    const delta = field.id - last;
    if (delta > 0 && delta <= 15) out.push((delta << 4) | field.type);
    else {
      out.push(field.type);
      out.push(...varint(zigzag(field.id)));
    }
    out.push(...field.bytes);
    last = field.id;
  }
  out.push(0);
  return out;
}

const fI32 = (id: number, value: number): TField => ({
  id,
  type: 5,
  bytes: varint(zigzag(value)),
});
const fI64 = (id: number, value: number): TField => ({
  id,
  type: 6,
  bytes: varint(zigzag(value)),
});
const fBool = (id: number, value: boolean): TField => ({ id, type: value ? 1 : 2, bytes: [] });
const fBytes = (id: number, bytes: number[]): TField => ({
  id,
  type: 8,
  bytes: [...varint(bytes.length), ...bytes],
});
const fString = (id: number, text: string): TField => fBytes(id, [...utf8.encode(text)]);
const fStruct = (id: number, fields: TField[]): TField => ({
  id,
  type: 12,
  bytes: thriftStruct(fields),
});

function listHeader(size: number, element: number): number[] {
  if (size < 15) return [(size << 4) | element];
  return [0xf0 | element, ...varint(size)];
}

const fListStruct = (id: number, items: number[][]): TField => ({
  id,
  type: 9,
  bytes: [...listHeader(items.length, 12), ...items.flat()],
});
const fListI32 = (id: number, values: number[]): TField => ({
  id,
  type: 9,
  bytes: [...listHeader(values.length, 5), ...values.flatMap((value) => varint(zigzag(value)))],
});
const fListBinary = (id: number, values: string[]): TField => ({
  id,
  type: 9,
  bytes: [
    ...listHeader(values.length, 8),
    ...values.flatMap((value) => [...varint(utf8.encode(value).length), ...utf8.encode(value)]),
  ],
});

// -------------------------------------------------------------------------------------------------
// Parquet fixtures
// -------------------------------------------------------------------------------------------------

function u32(value: number): number[] {
  return [
    value % 256,
    Math.floor(value / 256) % 256,
    Math.floor(value / 65536) % 256,
    Math.floor(value / 16777216) % 256,
  ];
}

function int32le(value: number): number[] {
  return u32(value < 0 ? value + 2 ** 32 : value);
}

function int64le(value: bigint): number[] {
  const out: number[] = [];
  let rest = value;
  for (let index = 0; index < 8; index += 1) {
    out.push(Number(rest & 0xffn));
    rest >>= 8n;
  }
  return out;
}

function floatle(value: number): number[] {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, value, true);
  return [...new Uint8Array(view.buffer)];
}

function doublele(value: number): number[] {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, true);
  return [...new Uint8Array(view.buffer)];
}

function byteArrayValue(text: string): number[] {
  const payload = [...utf8.encode(text)];
  return [...u32(payload.length), ...payload];
}

function fixedValue(text: string, width: number): number[] {
  const payload = [...utf8.encode(text)];
  return Array.from({ length: width }, (_unused, index) => payload[index] ?? 0);
}

function rleRun(run: number, value: number, bitWidth: number): number[] {
  const out = varint(run * 2);
  const width = Math.ceil(bitWidth / 8);
  for (let index = 0; index < width; index += 1) {
    out.push(Math.floor(value / 2 ** (8 * index)) & 0xff);
  }
  return out;
}

function bitPack(values: number[], bitWidth: number): number[] {
  const groups = Math.ceil(values.length / 8);
  const out = varint(groups * 2 + 1);
  const bytes = new Array<number>(groups * bitWidth).fill(0);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index] as number;
    for (let bit = 0; bit < bitWidth; bit += 1) {
      if (((value >> bit) & 1) === 1) {
        const position = index * bitWidth + bit;
        bytes[position >> 3] = (bytes[position >> 3] as number) | (1 << (position & 7));
      }
    }
  }
  return [...out, ...bytes];
}

function levelBlock(encoded: number[]): number[] {
  return [...u32(encoded.length), ...encoded];
}

function dataPage(
  bytes: number[],
  numValues: number,
  options: {
    encoding?: number;
    defEnc?: number;
    uncompressed?: number;
    compressed?: number;
    crc?: boolean;
    statistics?: boolean;
  } = {},
): number[] {
  const headerFields: TField[] = [fI32(1, 0), fI32(2, options.uncompressed ?? bytes.length)];
  headerFields.push(fI32(3, options.compressed ?? bytes.length));
  if (options.crc === true) headerFields.push(fI32(4, 0));
  const dataFields: TField[] = [
    fI32(1, numValues),
    fI32(2, options.encoding ?? 0),
    fI32(3, options.defEnc ?? 3),
  ];
  if (options.statistics === true) dataFields.push(fStruct(5, []));
  headerFields.push(fStruct(5, dataFields));
  return [...thriftStruct(headerFields), ...bytes];
}

function dictionaryPage(
  bytes: number[],
  numValues: number,
  options: { encoding?: number; sorted?: boolean } = {},
): number[] {
  const dictFields: TField[] = [fI32(1, numValues), fI32(2, options.encoding ?? 0)];
  if (options.sorted === true) dictFields.push(fBool(3, true));
  const header = thriftStruct([
    fI32(1, 2),
    fI32(2, bytes.length),
    fI32(3, bytes.length),
    fStruct(7, dictFields),
  ]);
  return [...header, ...bytes];
}

function indexPage(bytes: number[]): number[] {
  return [...thriftStruct([fI32(1, 1), fI32(2, bytes.length), fI32(3, bytes.length)]), ...bytes];
}

function v2Page(bytes: number[]): number[] {
  return [...thriftStruct([fI32(1, 3), fI32(2, bytes.length), fI32(3, bytes.length)]), ...bytes];
}

type LeafSpec = {
  name: string;
  type?: number;
  repetition?: number | null;
  typeLength?: number;
  numChildren?: number;
  converted?: number;
};

function schemaElement(leaf: LeafSpec): number[] {
  const fields: TField[] = [];
  if (leaf.type !== undefined) fields.push(fI32(1, leaf.type));
  if (leaf.typeLength !== undefined) fields.push(fI32(2, leaf.typeLength));
  if (leaf.repetition !== null) fields.push(fI32(3, leaf.repetition ?? 1));
  fields.push(fString(4, leaf.name));
  if (leaf.numChildren !== undefined) fields.push(fI32(5, leaf.numChildren));
  if (leaf.converted !== undefined) fields.push(fI32(6, leaf.converted));
  return thriftStruct(fields);
}

function rootElement(children: number | null): number[] {
  const fields: TField[] = [fI32(3, 0), fString(4, 'schema')];
  if (children !== null) fields.push(fI32(5, children));
  return thriftStruct(fields);
}

type ChunkSpec = {
  name: string;
  path?: string[];
  physical?: number;
  codec?: number;
  numValues?: number;
  filePath?: string;
  noMetadata?: boolean;
  pages: { kind: 'dictionary' | 'data' | 'index' | 'other'; bytes: number[] }[];
  offsets?: { data?: number; dictionary?: number };
};

type RowGroupSpec = { rows: number; chunks: ChunkSpec[] };

type FileSpec = {
  leaves: LeafSpec[];
  rootChildren?: number | null;
  rowGroups: RowGroupSpec[];
  numRows?: number | null;
  noSchema?: boolean;
  extraFooter?: TField[];
};

function assemble(body: number[], footer: number[]): Uint8Array {
  return Uint8Array.from([...PAR1, ...body, ...footer, ...u32(footer.length), ...PAR1]);
}

function paged(
  data: number[],
  numValues: number,
  options: { dict?: number[]; encoding?: number; defEnc?: number; codec?: number } = {},
): ChunkSpec['pages'] {
  const pages: ChunkSpec['pages'] = [];
  if (options.dict !== undefined) pages.push({ kind: 'dictionary', bytes: options.dict });
  pages.push({
    kind: 'data',
    bytes: dataPage(data, numValues, {
      encoding: options.encoding ?? 0,
      defEnc: options.defEnc ?? 3,
    }),
  });
  return pages;
}

function buildParquet(spec: FileSpec): Uint8Array {
  const body: number[] = [];
  const rowGroupStructs: number[][] = [];
  let totalRows = 0;
  for (const group of spec.rowGroups) {
    const chunkStructs: number[][] = [];
    group.chunks.forEach((chunk, index) => {
      const start = 4 + body.length;
      let dictionaryOffset: number | undefined;
      let dataOffset: number | undefined;
      for (const page of chunk.pages) {
        const at = 4 + body.length;
        if (page.kind === 'dictionary' && dictionaryOffset === undefined) dictionaryOffset = at;
        if (page.kind === 'data' && dataOffset === undefined) dataOffset = at;
        body.push(...page.bytes);
      }
      const data = chunk.offsets?.data ?? dataOffset ?? start;
      const dictionary = chunk.offsets?.dictionary ?? dictionaryOffset;
      const metaFields: TField[] = [
        fI32(1, chunk.physical ?? spec.leaves[index]?.type ?? -1),
        fListI32(2, [0, 3]),
        fListBinary(3, chunk.path ?? [chunk.name]),
        fI32(4, chunk.codec ?? 0),
        fI64(5, chunk.numValues ?? group.rows),
        fI64(6, 0),
        fI64(7, 0),
        fI64(9, data),
      ];
      if (dictionary !== undefined) metaFields.push(fI64(11, dictionary));
      const chunkFields: TField[] = [fI64(2, start)];
      if (chunk.filePath !== undefined) chunkFields.unshift(fString(1, chunk.filePath));
      if (chunk.noMetadata !== true) chunkFields.push(fStruct(3, metaFields));
      chunkStructs.push(thriftStruct(chunkFields));
    });
    rowGroupStructs.push(
      thriftStruct([fListStruct(1, chunkStructs), fI64(2, 0), fI64(3, group.rows)]),
    );
    totalRows += group.rows;
  }
  const footerFields: TField[] = [fI32(1, 2)];
  if (spec.noSchema !== true) {
    const children = spec.rootChildren === undefined ? spec.leaves.length : spec.rootChildren;
    const elements = [rootElement(children), ...spec.leaves.map(schemaElement)];
    footerFields.push(fListStruct(2, elements));
  }
  const numRows = spec.numRows === undefined ? totalRows : spec.numRows;
  if (numRows !== null) footerFields.push(fI64(3, numRows));
  footerFields.push(fListStruct(4, rowGroupStructs));
  if (spec.extraFooter !== undefined) footerFields.push(...spec.extraFooter);
  return assemble(body, thriftStruct(footerFields));
}

// -------------------------------------------------------------------------------------------------
// Running the adapter
// -------------------------------------------------------------------------------------------------

function blobOf(bytes: Uint8Array): SourceBlob {
  return { ref: { uri: 'table.parquet', tenant: 'T', workspace: 'W' }, bytes };
}

function run(bytes: Uint8Array): DecodeOutcome {
  return decoder.decode(blobOf(bytes), { sourceHash: 'h', graph: 'g' });
}

function texts(bytes: Uint8Array): string[] {
  const outcome = run(bytes);
  expect(outcome.refusals).toEqual([]);
  return outcome.chunks.map((chunk) => chunk.text);
}

function failureOf(bytes: Uint8Array): string {
  const outcome = run(bytes);
  expect(outcome.chunks).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  const refusal = outcome.refusals[0];
  expect(refusal?.reason).toBe('decode-failed');
  const detail = refusal?.detail ?? '';
  expect(detail.startsWith('parquet: ')).toBe(true);
  return detail;
}

/** One required column of one row holding a single value, with the given codec and page bytes. */
function singleValueFile(codec: number, payload: number[], uncompressedSize: number): Uint8Array {
  return buildParquet({
    leaves: [{ name: 'x', type: T_FIXED, typeLength: 1, repetition: 0 }],
    rowGroups: [
      {
        rows: 1,
        chunks: [
          {
            name: 'x',
            codec,
            pages: [
              {
                kind: 'data',
                bytes: dataPage(payload, 1, { uncompressed: uncompressedSize }),
              },
            ],
          },
        ],
      },
    ],
  });
}

const snappyPage = (blob: number[], outputLength: number): Uint8Array =>
  singleValueFile(1, blob, outputLength);

const gzipPage = (blob: number[], outputLength: number): Uint8Array =>
  singleValueFile(2, blob, outputLength);

function literalBlock(payload: number[]): number[] {
  const value = payload.length - 1;
  if (value < 60) return [(value << 2) | 0, ...payload];
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0) {
    bytes.push(rest % 256);
    rest = Math.floor(rest / 256);
  }
  return [((59 + bytes.length) << 2) | 0, ...bytes, ...payload];
}

// -------------------------------------------------------------------------------------------------
// Tests
// -------------------------------------------------------------------------------------------------

const LABEL = 'role';

describe('parquet probe', () => {
  it('reports empty bytes as empty, accepts hints and magic, and mismatches other content', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(Uint8Array.from([1, 2, 3]), { formatHint: 'PARQUET' })).toMatchObject({
      ok: true,
      formatId: 'parquet',
      confidence: 0.95,
    });
    expect(detector.probe(Uint8Array.from([1, 2, 3]), { fileName: 'data.PARQUET' })).toMatchObject({
      ok: true,
      formatId: 'parquet',
      confidence: 0.95,
    });
    expect(detector.probe(Uint8Array.from([...PAR1, 1, 2, 3, 4, ...PAR1]), {})).toMatchObject({
      ok: true,
      formatId: 'parquet',
      confidence: 0.9,
    });
    expect(detector.probe(utf8.encode('plain text here'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(PAR1 as unknown as Uint8Array, {})).toMatchObject({ ok: false });
  });
});

describe('parquet tables', () => {
  it('reads every physical type, prints nulls and keeps schema column order', () => {
    const file = buildParquet({
      leaves: [
        { name: 'id', type: T_INT64, repetition: 0 },
        { name: 'small', type: T_INT32, repetition: 0 },
        { name: 'ratio', type: T_FLOAT, repetition: 0 },
        { name: 'score', type: T_DOUBLE, repetition: 0 },
        { name: 'text', type: T_BYTE_ARRAY, repetition: 1, converted: 0 },
        { name: 'fixed', type: T_FIXED, typeLength: 3, repetition: 0 },
        { name: 'flag', type: T_BOOLEAN, repetition: 0 },
      ],
      rowGroups: [
        {
          rows: 2,
          chunks: [
            {
              name: 'id',
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage([...int64le(1n), ...int64le(9223372036854775807n)], 2, {
                    crc: true,
                  }),
                },
              ],
            },
            {
              name: 'small',
              pages: [{ kind: 'data', bytes: dataPage([...int32le(7), ...int32le(-3)], 2) }],
            },
            {
              name: 'ratio',
              pages: [{ kind: 'data', bytes: dataPage([...floatle(1.5), ...floatle(-0.5)], 2) }],
            },
            {
              name: 'score',
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage([...doublele(2.25), ...doublele(0.1)], 2, {
                    statistics: true,
                  }),
                },
              ],
            },
            {
              name: 'text',
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage(
                    [...levelBlock(bitPack([1, 0], 1)), ...byteArrayValue('alpha')],
                    2,
                  ),
                },
              ],
            },
            {
              name: 'fixed',
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage([...fixedValue('abc', 3), ...fixedValue('xyz', 3)], 2),
                },
              ],
            },
            {
              name: 'flag',
              pages: [{ kind: 'data', bytes: dataPage([0x01], 2) }],
            },
          ],
        },
      ],
    });
    const outcome = run(file);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(2);
    const first = outcome.chunks[0];
    const second = outcome.chunks[1];
    expect(first?.text).toBe(
      'id=1\tsmall=7\tratio=1.5\tscore=2.25\ttext=alpha\tfixed=abc\tflag=true',
    );
    expect(second?.text).toBe(
      'id=9223372036854775807\tsmall=-3\tratio=-0.5\tscore=0.1\ttext=null\tfixed=xyz\tflag=false',
    );
    expect(first?.id).toBe('row-1');
    expect(second?.id).toBe('row-2');
    expect(first?.kind).toBe('row');
    expect(first?.labels).toEqual({ [LABEL]: 'row' });
    expect(first?.cells?.['text']).toBe('alpha');
    expect(second?.cells?.['text']).toBe('null');
    const firstLength = codePointLength(first?.text ?? '');
    expect(first?.span).toEqual({ start: 0, end: firstLength });
    expect(second?.span).toEqual({
      start: firstLength + 1,
      end: firstLength + 1 + codePointLength(second?.text ?? ''),
    });
  });

  it('reads dictionary columns, index pages, several pages and optional dictionary levels', () => {
    const file = buildParquet({
      leaves: [
        { name: 'word', type: T_BYTE_ARRAY, repetition: 0 },
        { name: 'pick', type: T_BYTE_ARRAY, repetition: 1 },
      ],
      rowGroups: [
        {
          rows: 3,
          chunks: [
            {
              name: 'word',
              pages: [
                {
                  kind: 'dictionary',
                  bytes: dictionaryPage(
                    [...byteArrayValue('alpha'), ...byteArrayValue('beta')],
                    2,
                    { sorted: true },
                  ),
                },
                { kind: 'index', bytes: indexPage([1, 2, 3]) },
                { kind: 'data', bytes: dataPage([1, ...bitPack([0, 1], 1)], 2, { encoding: 8 }) },
                { kind: 'data', bytes: dataPage([1, ...bitPack([0], 1)], 1, { encoding: 8 }) },
              ],
            },
            {
              name: 'pick',
              pages: [
                {
                  kind: 'dictionary',
                  bytes: dictionaryPage(
                    [
                      ...byteArrayValue('one'),
                      ...byteArrayValue('two'),
                      ...byteArrayValue('three'),
                    ],
                    3,
                  ),
                },
                {
                  kind: 'data',
                  bytes: dataPage(
                    [...levelBlock(bitPack([1, 0, 1], 1)), 2, ...bitPack([0, 2], 2)],
                    3,
                    { encoding: 8 },
                  ),
                },
              ],
            },
          ],
        },
      ],
    });
    expect(texts(file)).toEqual([
      'word=alpha\tpick=one',
      'word=beta\tpick=null',
      'word=alpha\tpick=three',
    ]);
  });

  it('reads legacy PLAIN_DICTIONARY pages and single-entry dictionaries', () => {
    const file = buildParquet({
      leaves: [
        { name: 'old', type: T_BYTE_ARRAY, repetition: 0 },
        { name: 'one', type: T_BYTE_ARRAY, repetition: 0 },
      ],
      rowGroups: [
        {
          rows: 2,
          chunks: [
            {
              name: 'old',
              pages: [
                {
                  kind: 'dictionary',
                  bytes: dictionaryPage(
                    [...byteArrayValue('first'), ...byteArrayValue('second')],
                    2,
                  ),
                },
                { kind: 'data', bytes: dataPage([1, ...bitPack([1, 1], 1)], 2, { encoding: 2 }) },
              ],
            },
            {
              name: 'one',
              pages: [
                { kind: 'dictionary', bytes: dictionaryPage(byteArrayValue('only'), 1) },
                { kind: 'data', bytes: dataPage([0, ...bitPack([0, 0], 0)], 2, { encoding: 8 }) },
              ],
            },
          ],
        },
      ],
    });
    expect(texts(file)).toEqual(['old=second\tone=only', 'old=second\tone=only']);
  });

  it('reads several row groups in order and a zero-row file as empty', () => {
    const twoGroups = buildParquet({
      leaves: [{ name: 'n', type: T_INT32, repetition: 0 }],
      rowGroups: [
        { rows: 1, chunks: [{ name: 'n', pages: paged(int32le(5), 1) }] },
        { rows: 1, chunks: [{ name: 'n', pages: paged(int32le(6), 1) }] },
      ],
    });
    expect(texts(twoGroups)).toEqual(['n=5', 'n=6']);

    const none = buildParquet({
      leaves: [{ name: 'n', type: T_INT32, repetition: 0 }],
      rowGroups: [],
    });
    const outcome = run(none);
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'parquet has no rows' }]);
  });

  it('uses the long list form for fifteen columns', () => {
    const leaves: LeafSpec[] = Array.from({ length: 15 }, (_unused, index) => ({
      name: `c${String(index)}`,
      type: T_INT32,
      repetition: 0,
    }));
    const chunks: ChunkSpec[] = leaves.map((leaf, index) => ({
      name: leaf.name,
      pages: paged(int32le(index), 1),
    }));
    const file = buildParquet({ leaves, rowGroups: [{ rows: 1, chunks }] });
    const outcome = run(file);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.text).toBe(
      leaves.map((leaf, index) => `${leaf.name}=${String(index)}`).join('\t'),
    );
  });

  it('reads gzip pages, including a header carrying every optional field', () => {
    const payload = [0x41];
    const plain = gzipPage([...gzipSync(Uint8Array.from(payload))], payload.length);
    expect(texts(plain)).toEqual(['x=A']);
    const payload2 = [0x42];
    const header = [
      0x1f,
      0x8b,
      8,
      0x1e,
      0,
      0,
      0,
      0,
      0,
      0xff,
      2,
      0,
      0xaa,
      0xbb,
      ...utf8.encode('name'),
      0,
      ...utf8.encode('note'),
      0,
      0,
      0,
    ];
    const deflated = [...deflateRawSync(Uint8Array.from(payload2))];
    const size = payload2.length;
    const blob = [...header, ...deflated, 0, 0, 0, 0, ...u32(size)];
    expect(texts(gzipPage(blob, size))).toEqual(['x=B']);
  });
});

describe('parquet refusals: container', () => {
  it('refuses bytes without the PAR1 magic at both ends', () => {
    expect(failureOf(utf8.encode('not parquet'))).toBe(
      'parquet: missing the PAR1 header or footer magic',
    );
    expect(failureOf(Uint8Array.from([...PAR1, 1, 2, 3, 4, 5, 6, 7, 0, 0, 0, 0, 0, 0]))).toBe(
      'parquet: missing the PAR1 header or footer magic',
    );
  });

  it('refuses a footer past the ceiling and one that overlaps the header', () => {
    const huge = Uint8Array.from([...PAR1, 1, 2, 3, 4, ...u32(64 * 1024 * 1024 + 1), ...PAR1]);
    expect(failureOf(huge)).toBe(
      'parquet: footer of 67108865 bytes exceeds the 67108864-byte ceiling',
    );
    const overlap = Uint8Array.from([...PAR1, ...Array<number>(8).fill(0), ...u32(10), ...PAR1]);
    expect(failureOf(overlap)).toBe('parquet: footer overlaps the header');
  });

  it('refuses a truncated footer value, an overlong varint and an unknown compact type', () => {
    expect(failureOf(assemble([], [0x15]))).toBe(
      'parquet: thrift value runs past the end of its buffer',
    );
    expect(failureOf(assemble([], [0x15, ...Array<number>(10).fill(0x80), 0x01]))).toBe(
      'parquet: thrift varint is longer than ten bytes',
    );
    expect(failureOf(assemble([], [0x1b]))).toBe('parquet: unsupported thrift compact type 11');
  });

  it('refuses a footer field whose declared length runs past the footer', () => {
    expect(failureOf(assemble([], [0x18, 0x7f]))).toBe(
      'parquet: thrift value runs past the end of its buffer',
    );
  });

  it('skips unknown footer fields of every compact type', () => {
    const extraFooter: TField[] = [
      { id: 20, type: 1, bytes: [] },
      { id: 21, type: 2, bytes: [] },
      { id: 22, type: 3, bytes: [7] },
      { id: 23, type: 4, bytes: varint(zigzag(-2)) },
      { id: 24, type: 6, bytes: varint(8) },
      { id: 25, type: 7, bytes: [0, 0, 0, 0, 0, 0, 0, 0] },
      { id: 26, type: 8, bytes: [2, 0xaa, 0xbb] },
      { id: 27, type: 9, bytes: [0x25, 1, 2] },
      { id: 28, type: 9, bytes: [0xf5, 15, ...Array<number>(15).fill(1)] },
      { id: 29, type: 9, bytes: [0x31, 1, 0, 1] },
      { id: 30, type: 10, bytes: [0x25, 3, 4] },
      {
        id: 31,
        type: 12,
        bytes: thriftStruct([
          { id: 1, type: 3, bytes: [9] },
          { id: 20, type: 5, bytes: varint(2) },
        ]),
      },
      {
        id: 32,
        type: 12,
        bytes: [0x05, ...varint(zigzag(20)), ...varint(4), 0],
      },
    ];
    const file = buildParquet({
      leaves: [{ name: 'n', type: T_INT32, repetition: 1 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [{ name: 'n', pages: paged([...levelBlock(rleRun(3, 1, 1)), ...int32le(9)], 1) }],
        },
      ],
      extraFooter,
    });
    expect(texts(file)).toEqual(['n=9']);
  });
});

describe('parquet refusals: schema', () => {
  it('refuses a missing schema and a root whose child count disagrees', () => {
    expect(failureOf(buildParquet({ noSchema: true, leaves: [], rowGroups: [] }))).toBe(
      'parquet: file metadata carries no schema',
    );
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'n', type: T_INT32, repetition: 0 }],
          rootChildren: 2,
          rowGroups: [{ rows: 1, chunks: [{ name: 'n', pages: paged(int32le(1), 1) }] }],
        }),
      ),
    ).toBe('parquet: schema root declares 2 children but lists 1 elements');
  });

  it('refuses a schema with no columns, a root without children and a nested schema', () => {
    expect(failureOf(buildParquet({ leaves: [], rootChildren: 0, rowGroups: [] }))).toBe(
      'parquet: parquet schema has no columns',
    );
    expect(failureOf(buildParquet({ leaves: [], rootChildren: null, rowGroups: [] }))).toBe(
      'parquet: parquet schema has no columns',
    );
    expect(
      failureOf(
        buildParquet({
          leaves: [
            { name: 'grp', numChildren: 1 },
            { name: 'child', type: T_INT32, repetition: 0 },
          ],
          rootChildren: 2,
          rowGroups: [],
        }),
      ),
    ).toBe('parquet: nested parquet schema at "grp" is not supported');
  });

  it('refuses repeated, untyped, INT96, unknown and unnamed columns', () => {
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'tags', type: T_BYTE_ARRAY, repetition: 2 }],
          rowGroups: [],
        }),
      ),
    ).toBe('parquet: repeated column "tags" is not supported');
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'x', type: T_INT32, repetition: null }],
          rowGroups: [],
        }),
      ),
    ).toBe('parquet: column "x" has no repetition type');
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'ts', type: T_INT96, repetition: 0 }],
          rowGroups: [],
        }),
      ),
    ).toBe('parquet: column "ts" uses INT96, which this decoder does not read');
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'x', type: 9, repetition: 0 }],
          rowGroups: [],
        }),
      ),
    ).toBe('parquet: column "x" has unsupported physical type 9');
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: '  ', type: T_INT32, repetition: 0 }],
          rowGroups: [],
        }),
      ),
    ).toBe('parquet: a schema column has no name');
  });

  it('refuses a footer without a row count and one whose row count disagrees', () => {
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'n', type: T_INT32, repetition: 0 }],
          rowGroups: [{ rows: 1, chunks: [{ name: 'n', pages: paged(int32le(1), 1) }] }],
          numRows: null,
        }),
      ),
    ).toBe('parquet: file metadata declares no row count');
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'n', type: T_INT32, repetition: 0 }],
          rowGroups: [{ rows: 1, chunks: [{ name: 'n', pages: paged(int32le(1), 1) }] }],
          numRows: -5,
        }),
      ),
    ).toBe('parquet: file metadata declares no row count');
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'n', type: T_INT32, repetition: 0 }],
          rowGroups: [{ rows: 1, chunks: [{ name: 'n', pages: paged(int32le(1), 1) }] }],
          numRows: 5,
        }),
      ),
    ).toBe('parquet: file declares 5 rows but its row groups hold 1');
  });
});

describe('parquet refusals: column chunks and pages', () => {
  const base = (chunk: Partial<ChunkSpec> = {}, leaves?: LeafSpec[]): Uint8Array =>
    buildParquet({
      leaves: leaves ?? [{ name: 'x', type: T_INT32, repetition: 0 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              pages: paged(int32le(1), 1),
              ...chunk,
            } as ChunkSpec,
          ],
        },
      ],
    });

  it('refuses external column files, missing metadata, wrong paths and changed types', () => {
    expect(failureOf(base({ filePath: 'other.parquet' }))).toBe(
      'parquet: column "x" lives in an external file "other.parquet", which this decoder does not read',
    );
    expect(failureOf(base({ noMetadata: true }))).toBe(
      'parquet: column "x" has no column metadata',
    );
    expect(failureOf(base({ path: ['other'] }))).toBe('parquet: column "x" is stored as "other"');
    expect(failureOf(base({ path: ['x', 'sub'] }))).toBe(
      'parquet: column "x" is stored as "x.sub"',
    );
    expect(failureOf(base({ physical: T_INT64 }))).toBe(
      'parquet: column "x" changes its physical type between the schema and the row group',
    );
    expect(failureOf(base({ numValues: 2 }))).toBe('parquet: column "x" holds 2 values for 1 rows');
  });

  it('refuses a row group with the wrong column count and a bad starting offset', () => {
    expect(
      failureOf(
        buildParquet({
          leaves: [{ name: 'x', type: T_INT32, repetition: 0 }],
          rowGroups: [{ rows: 1, chunks: [] }],
        }),
      ),
    ).toBe('parquet: row group holds 0 columns for 1 schema columns');
    expect(failureOf(base({ offsets: { data: 0 } }))).toBe(
      'parquet: column "x" starts past the end of the file',
    );
    expect(failureOf(base({ offsets: { data: 99999 } }))).toBe(
      'parquet: column "x" starts past the end of the file',
    );
  });

  it('refuses pages that run past the data, V2 pages, unknown pages and bad headers', () => {
    expect(
      failureOf(
        base({
          pages: [
            {
              kind: 'data',
              bytes: dataPage(int32le(1), 1, { compressed: 9999 }),
            },
          ],
        }),
      ),
    ).toBe('parquet: page in column "x" runs past the end of the data');
    expect(failureOf(base({ pages: [{ kind: 'other', bytes: v2Page([1]) }] }))).toBe(
      'parquet: column "x" uses a Data Page V2, which this decoder does not read',
    );
    const unknownPage = [...thriftStruct([fI32(1, 9), fI32(2, 0), fI32(3, 0)])];
    expect(failureOf(base({ pages: [{ kind: 'data', bytes: unknownPage }] }))).toBe(
      'parquet: unknown parquet page type 9',
    );
    const headerOnlyPage = (...fields: TField[]): number[] => thriftStruct(fields);
    expect(
      failureOf(
        base({
          pages: [
            {
              kind: 'dictionary',
              bytes: headerOnlyPage(fI32(1, 2), fI32(2, 0), fI32(3, 0)),
            },
          ],
        }),
      ),
    ).toBe('parquet: dictionary page carries no dictionary header');
    expect(
      failureOf(
        base({
          pages: [
            {
              kind: 'dictionary',
              bytes: dictionaryPage([], 1, { encoding: 8 }),
            },
          ],
        }),
      ),
    ).toBe('parquet: dictionary page uses encoding 8, only PLAIN is supported');
    expect(
      failureOf(
        base({
          pages: [{ kind: 'data', bytes: headerOnlyPage(fI32(1, 0), fI32(2, 0), fI32(3, 0)) }],
        }),
      ),
    ).toBe('parquet: data page carries no data page header');
    expect(failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([], 0) }] }))).toBe(
      'parquet: data page declares no values',
    );
  });

  it('refuses bad definition levels, short pages and unknown value encodings', () => {
    const optionalLeaves: LeafSpec[] = [{ name: 'x', type: T_INT32, repetition: 1 }];
    expect(
      failureOf(
        base(
          {
            pages: [
              {
                kind: 'data',
                bytes: dataPage([...levelBlock([0]), ...int32le(1)], 1, { defEnc: 4 }),
              },
            ],
          },
          optionalLeaves,
        ),
      ),
    ).toBe('parquet: definition levels use encoding 4, only RLE is supported');
    expect(
      failureOf(
        base(
          {
            pages: [
              {
                kind: 'data',
                bytes: dataPage([...u32(50), 0, 0], 1),
              },
            ],
          },
          optionalLeaves,
        ),
      ),
    ).toBe('parquet: definition levels run past the end of the page');
    expect(
      failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([], 1) }] }, optionalLeaves)),
    ).toBe('parquet: unsigned integer runs past the end of the buffer');
    expect(
      failureOf(
        base({ pages: [{ kind: 'data', bytes: dataPage(int32le(1), 1, { encoding: 5 }) }] }),
      ),
    ).toBe('parquet: unsupported parquet value encoding 5');
    expect(failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([1, 2, 3], 1) }] }))).toBe(
      'parquet: fixed-width page is shorter than its 1 values',
    );
  });

  it('refuses dictionary failures', () => {
    expect(
      failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([1, 0], 1, { encoding: 8 }) }] })),
    ).toBe('parquet: column "x" has a dictionary-encoded page without a dictionary page');
    expect(
      failureOf(
        base({
          pages: [
            { kind: 'dictionary', bytes: dictionaryPage(int32le(1), 1) },
            { kind: 'data', bytes: dataPage([], 1, { encoding: 8 }) },
          ],
        }),
      ),
    ).toBe('parquet: dictionary-encoded page holds no indexes');
    expect(
      failureOf(
        base({
          pages: [
            { kind: 'dictionary', bytes: dictionaryPage(int32le(1), 1) },
            { kind: 'data', bytes: dataPage([33], 1, { encoding: 8 }) },
          ],
        }),
      ),
    ).toBe('parquet: dictionary indexes declare 33 bits, more than 32');
    expect(
      failureOf(
        base({
          pages: [
            { kind: 'dictionary', bytes: dictionaryPage(int32le(1), 1) },
            { kind: 'data', bytes: dataPage([1, ...bitPack([1], 1)], 1, { encoding: 8 }) },
          ],
        }),
      ),
    ).toBe('parquet: dictionary index 1 is outside the 1-entry dictionary');
  });

  it('refuses bad byte-array and boolean pages and unknown codecs', () => {
    const strings: LeafSpec[] = [{ name: 'x', type: T_BYTE_ARRAY, repetition: 0 }];
    expect(
      failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([1, 2], 1) }] }, strings)),
    ).toBe('parquet: byte-array page is shorter than its values');
    expect(
      failureOf(
        base(
          {
            pages: [
              {
                kind: 'data',
                bytes: dataPage([...u32(100), ...utf8.encode('abc')], 1),
              },
            ],
          },
          strings,
        ),
      ),
    ).toBe('parquet: byte-array value runs past the page');
    const bools: LeafSpec[] = [{ name: 'x', type: T_BOOLEAN, repetition: 0 }];
    expect(failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([], 2) }] }, bools))).toBe(
      'parquet: boolean page is shorter than its 2 values',
    );
    const fixed: LeafSpec[] = [{ name: 'x', type: T_FIXED, repetition: 0 }];
    expect(
      failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([1, 2, 3], 1) }] }, fixed)),
    ).toBe('parquet: fixed-length column "x" has no usable length');
    const fixedTwo: LeafSpec[] = [{ name: 'x', type: T_FIXED, typeLength: 2, repetition: 0 }];
    expect(
      failureOf(base({ pages: [{ kind: 'data', bytes: dataPage([1, 2, 3], 2) }] }, fixedTwo)),
    ).toBe('parquet: fixed-length page is shorter than its 2 values');
    expect(
      failureOf(base({ codec: 6, pages: [{ kind: 'data', bytes: dataPage(int32le(1), 1) }] })),
    ).toBe('parquet: unsupported parquet compression codec 6');
    expect(
      failureOf(
        base({
          pages: [
            {
              kind: 'data',
              bytes: dataPage(int32le(1), 1, { uncompressed: 3 }),
            },
          ],
        }),
      ),
    ).toBe('parquet: uncompressed page holds 4 bytes but declares 3');
  });

  it('refuses a column that holds more values than it declares', () => {
    const file = buildParquet({
      leaves: [{ name: 'x', type: T_INT32, repetition: 0 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              numValues: 1,
              pages: [
                { kind: 'data', bytes: dataPage(int32le(1), 1) },
                { kind: 'data', bytes: dataPage(int32le(2), 1) },
              ],
            },
          ],
        },
      ],
    });
    // Two pages exist but the declared count is one: the loop stops after the first page, so the
    // extra page is never read. The overshoot is reachable only through a page that itself
    // reports more values than the column declares.
    expect(texts(file)).toEqual(['x=1']);
    const overshoot = buildParquet({
      leaves: [{ name: 'x', type: T_INT32, repetition: 0 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              numValues: 1,
              pages: [{ kind: 'data', bytes: dataPage([...int32le(1), ...int32le(2)], 2) }],
            },
          ],
        },
      ],
    });
    // The metadata check compares numValues with the row count before any page is read, so the
    // column passes it; the overshoot is the page reporting two values for a column declaring one.
    expect(failureOf(overshoot)).toBe('parquet: column "x" has more values than its 1 declared');
  });
});

describe('parquet refusals: RLE streams', () => {
  const optionalFile = (levelBytes: number[]): Uint8Array =>
    buildParquet({
      leaves: [{ name: 'x', type: T_INT32, repetition: 1 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage([...levelBlock(levelBytes), ...int32le(1)], 1),
                },
              ],
            },
          ],
        },
      ],
    });

  it('refuses truncated headers, short bit-packed runs, zero runs and short values', () => {
    expect(failureOf(optionalFile([]))).toBe(
      'parquet: RLE stream ends after a shorter run than declared',
    );
    expect(failureOf(optionalFile([0x80]))).toBe('parquet: RLE run header is truncated');
    expect(failureOf(optionalFile([0x03]))).toBe(
      'parquet: bit-packed run runs past the end of the page',
    );
    expect(failureOf(optionalFile([0x00]))).toBe('parquet: RLE run declares zero values');
    expect(failureOf(optionalFile([0x02]))).toBe(
      'parquet: RLE run value runs past the end of the page',
    );
  });

  it('accepts a run longer than the value count and ignores bit-packed padding', () => {
    const longRun = optionalFile(rleRun(4, 1, 1));
    expect(texts(longRun)).toEqual(['x=1']);
    const padded = buildParquet({
      leaves: [{ name: 'x', type: T_INT32, repetition: 1 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage([...levelBlock(bitPack([1], 1)), ...int32le(3)], 1),
                },
              ],
            },
          ],
        },
      ],
    });
    expect(texts(padded)).toEqual(['x=3']);
  });
});

describe('parquet refusals: snappy', () => {
  it('decodes literals (short and long forms) and all three copy forms with overlap', () => {
    const packed = [12, 8, 0x61, 0x62, 0x63, 1, 2, 10, 5, 0, 7, 1, 0, 0, 0];
    const file = buildParquet({
      leaves: [{ name: 'x', type: T_FIXED, typeLength: 12, repetition: 0 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              codec: 1,
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage(packed, 1, { uncompressed: 12 }),
                },
              ],
            },
          ],
        },
      ],
    });
    expect(texts(file)).toEqual(['x=abcbcbccbccc']);

    const sixtyOne = [...utf8.encode('x'.repeat(61))];
    const literal61 = [...varint(61), ...literalBlock(sixtyOne)];
    const file61 = buildParquet({
      leaves: [{ name: 'x', type: T_FIXED, typeLength: 61, repetition: 0 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              codec: 1,
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage(literal61, 1, { uncompressed: 61 }),
                },
              ],
            },
          ],
        },
      ],
    });
    expect(texts(file61)).toEqual([`x=${'x'.repeat(61)}`]);

    const threeHundredOne = [...utf8.encode('y'.repeat(301))];
    const literal301 = [...varint(301), ...literalBlock(threeHundredOne)];
    const file301 = buildParquet({
      leaves: [{ name: 'x', type: T_FIXED, typeLength: 301, repetition: 0 }],
      rowGroups: [
        {
          rows: 1,
          chunks: [
            {
              name: 'x',
              codec: 1,
              pages: [
                {
                  kind: 'data',
                  bytes: dataPage(literal301, 1, { uncompressed: 301 }),
                },
              ],
            },
          ],
        },
      ],
    });
    expect(texts(file301)).toEqual([`x=${'y'.repeat(301)}`]);
  });

  it('refuses every malformed snappy block by name', () => {
    expect(failureOf(snappyPage([], 1))).toContain('snappy preamble is truncated');
    expect(failureOf(snappyPage([5, 240], 5))).toContain('snappy literal length is truncated');
    expect(failureOf(snappyPage([5, 8, 0x61], 5))).toContain('snappy literal runs past the input');
    expect(failureOf(snappyPage([1, 4, 0x61, 0x62], 1))).toContain(
      'snappy literal overruns its output',
    );
    expect(failureOf(snappyPage([5, 1], 5))).toContain('snappy copy is truncated');
    expect(failureOf(snappyPage([5, 2], 5))).toContain('snappy copy is truncated');
    expect(failureOf(snappyPage([5, 3], 5))).toContain('snappy copy is truncated');
    expect(failureOf(snappyPage([4, 0, 0x61, 1, 0], 4))).toContain('snappy copy names offset zero');
    expect(failureOf(snappyPage([8, 0, 0x61, 1, 2], 8))).toContain(
      'snappy copy reaches before its output',
    );
    expect(failureOf(snappyPage([2, 0, 0x61, 1, 1], 2))).toContain(
      'snappy copy overruns its output',
    );
    expect(failureOf(snappyPage([5, 4, 0x61, 0x62], 5))).toContain(
      'snappy block produced 2 bytes, expected 5',
    );
    expect(failureOf(snappyPage([1, 0, 0x61], 7))).toContain(
      'snappy page inflates to 1 bytes, expected 7',
    );
  });
});

describe('parquet refusals: gzip', () => {
  it('refuses malformed gzip headers and bodies by name', () => {
    expect(failureOf(gzipPage([1, 2, 3], 3))).toContain('gzip page is too short');
    expect(failureOf(gzipPage(Array<number>(18).fill(0), 3))).toContain(
      'gzip page does not carry the gzip magic',
    );
    const badMethod = [0x1f, 0x8b, 9, 0, ...Array<number>(14).fill(0)];
    expect(failureOf(gzipPage(badMethod, 3))).toContain(
      'gzip page uses compression method 9, not deflate',
    );
    const unterminatedName = [0x1f, 0x8b, 8, 0x08, ...Array<number>(14).fill(0x41)];
    expect(failureOf(gzipPage(unterminatedName, 3))).toContain(
      'gzip header text is not terminated',
    );
    const unterminatedComment = [0x1f, 0x8b, 8, 0x10, ...Array<number>(14).fill(0x41)];
    expect(failureOf(gzipPage(unterminatedComment, 3))).toContain(
      'gzip header text is not terminated',
    );
    const hugeExtra = [
      0x1f,
      0x8b,
      8,
      0x04,
      ...Array<number>(6).fill(0),
      0xff,
      0xff,
      ...Array<number>(8).fill(0),
    ];
    expect(failureOf(gzipPage(hugeExtra, 3))).toContain(
      'gzip header runs past the end of the page',
    );
    const badDeflate = [
      0x1f,
      0x8b,
      8,
      0,
      0,
      0,
      0,
      0,
      0,
      0xff,
      ...Array<number>(8).fill(0xff),
      ...Array<number>(8).fill(0),
    ];
    expect(failureOf(gzipPage(badDeflate, 3))).toContain('gzip page could not be inflated');
    const payload = int32le(9);
    const wrongSizeTrailer = [...gzipSync(Uint8Array.from(payload))];
    wrongSizeTrailer[wrongSizeTrailer.length - 1] = 99;
    expect(failureOf(gzipPage(wrongSizeTrailer, payload.length))).toContain(
      `gzip page inflates to ${payload.length} bytes, expected ${payload.length}`,
    );
    expect(
      failureOf(gzipPage([...gzipSync(Uint8Array.from(payload))], payload.length + 5)),
    ).toContain(`gzip page inflates to ${payload.length} bytes, expected ${payload.length + 5}`);
  });
});
