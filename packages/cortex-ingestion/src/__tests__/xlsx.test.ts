/**
 * The xlsx adapter over real zipped spreadsheets: probing, row chunks with exact spans and cells,
 * shared/inline strings, value types and every named refusal.
 */
import { describe, expect, it } from 'vitest';

import type { SourceBlob } from '../spi/contracts.js';
import { codePointLength, sliceCodePoints } from '../text/codepoints.js';
import { xlsxAdapter } from '../adapters/structured/xlsx.js';
import { buildZip } from './zip-fixture.js';

const SHEET = 'xl/worksheets/sheet1.xml';
const SHARED = 'xl/sharedStrings.xml';

function entry() {
  if (xlsxAdapter.detector === undefined || xlsxAdapter.decoder === undefined) {
    throw new Error('xlsx adapter fixture is incomplete');
  }
  return { detector: xlsxAdapter.detector, decoder: xlsxAdapter.decoder };
}

function blobOf(bytes: Uint8Array): SourceBlob {
  return { ref: { uri: 'in/table.xlsx', tenant: 'T', workspace: 'W' }, bytes };
}

function sheet(body: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${body}</worksheet>`
  );
}

function shared(body: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${body}</sst>`
  );
}

function xlsx(body: string, strings?: string, method = 8): Uint8Array {
  const entries = [{ name: SHEET, data: sheet(body), method }];
  if (strings !== undefined) entries.push({ name: SHARED, data: shared(strings), method });
  return buildZip(entries);
}

function rawXlsx(xml: string, sharedXml?: string): Uint8Array {
  const entries = [{ name: SHEET, data: xml }];
  if (sharedXml !== undefined) entries.push({ name: SHARED, data: sharedXml });
  return buildZip(entries);
}

const ctx = { sourceHash: 'h', graph: 'g' };

describe('xlsx probe', () => {
  const { detector } = entry();

  it('recognises by hint, extension and a zip that carries sheet1', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(xlsx('<row/>'), { formatHint: 'XLSX' })).toMatchObject({
      ok: true,
      formatId: 'xlsx',
      confidence: 0.95,
    });
    expect(detector.probe(xlsx('<row/>'), { fileName: 'table.XLSX' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(xlsx('<row r="1"><c r="A1"><v>1</v></c></row>'), {})).toMatchObject({
      ok: true,
      formatId: 'xlsx',
      confidence: 0.8,
    });
  });

  it('rejects other archives, truncated zips and plain text by name', () => {
    const other = buildZip([{ name: 'word/document.xml', data: '<w:document/>' }]);
    expect(detector.probe(other, {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]), {})).toMatchObject({
      ok: false,
    });
    expect(detector.probe(Uint8Array.from([0x50, 0x4b]), {})).toMatchObject({ ok: false });
    expect(detector.probe(new TextEncoder().encode('just words'), {})).toMatchObject({
      ok: false,
    });
  });
});

describe('xlsx decode', () => {
  const { decoder } = entry();

  it('emits one row chunk per non-empty row with cells by column and LF-projected spans', () => {
    const bytes = xlsx(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row>' +
        '<row r="2"><c r="A2" t="inlineStr"><is><t>caf\u00e9</t></is></c>' +
        '<c r="B2" t="b"><v>1</v></c><c r="C2" t="b"><v>0</v></c></row>',
      '<si><t>name</t></si>',
    );
    const outcome = decoder.decode(blobOf(bytes), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(2);
    const text = outcome.chunks.map((chunk) => chunk.text).join('\n');
    const [first, second] = outcome.chunks;
    expect(first).toMatchObject({
      id: 'row-1',
      kind: 'row',
      text: 'name\t42',
      cells: { A: 'name', B: '42' },
      labels: { role: 'row', sheet: 'sheet1' },
    });
    expect(second).toMatchObject({
      id: 'row-2',
      kind: 'row',
      text: 'caf\u00e9\ttrue\tfalse',
      cells: { A: 'caf\u00e9', B: 'true', C: 'false' },
    });
    for (const chunk of outcome.chunks) {
      expect(chunk.span.end - chunk.span.start).toBe(codePointLength(chunk.text));
      expect(sliceCodePoints(text, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
    expect(first?.span).toEqual({ start: 0, end: 7 });
    expect(second?.span).toEqual({ start: 8, end: 23 });
  });

  it('sorts cells by column number across letters and joins values with tabs', () => {
    const bytes = xlsx(
      '<row r="1"><c r="AA1"><v>last</v></c><c r="B1"><v>second</v></c><c r="A1"><v>first</v></c></row>',
    );
    const outcome = decoder.decode(blobOf(bytes), ctx);
    expect(outcome.chunks[0]).toMatchObject({
      text: 'first\tsecond\tlast',
      cells: { A: 'first', B: 'second', AA: 'last' },
    });
    expect(Object.keys(outcome.chunks[0]?.cells ?? {})).toEqual(['A', 'B', 'AA']);
  });

  it('numbers rows in order when the r attribute is absent and skips empty rows and cells', () => {
    const bytes = xlsx(
      '<row><c r="A1" t="inlineStr"><is><t></t></is></c><c r="B1"><v/></c></row>' +
        '<row/>' +
        '<row><c r="A2"><v>kept</v></c><c r="B2"/><c r="C2" t="inlineStr"/></row>',
    );
    const outcome = decoder.decode(blobOf(bytes), ctx);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]).toMatchObject({ id: 'row-3', text: 'kept', cells: { A: 'kept' } });
    expect(outcome.chunks[0]?.span.start).toBe(0);
  });

  it('decodes entities, preserved unknown entities, rich runs and empty shared strings', () => {
    const bytes = xlsx(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>' +
        '<c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row>',
      '<si><t>a &amp; b &#65; &#x41; &bogus; &#x110000; &#xD800; &#xE000;</t></si>' +
        '<si><r><t>rich</t></r><r><t> text</t></r></si>' +
        '<si/>' +
        '<si><t/></si>',
    );
    const outcome = decoder.decode(blobOf(bytes), ctx);
    expect(outcome.chunks[0]?.cells).toEqual({
      A: 'a & b A A &bogus; &#x110000; &#xD800; \uE000',
      B: 'rich text',
    });
    expect(outcome.chunks[0]?.text).toBe('a & b A A &bogus; &#x110000; &#xD800; \uE000\trich text');
  });

  it('keeps numeric, string, error and unusual boolean values as their cached text', () => {
    const bytes = xlsx(
      '<row r="1"><c r="A1" t="n"><v>3.5</v></c><c r="B1" t="str"><v>text</v></c>' +
        '<c r="C1" t="e"><v>#DIV/0!</v></c><c r="D1" t="b"><v>maybe</v></c>' +
        '<c r="E1"><f>SUM(A1:A1)</f><v>7</v></c></row>',
    );
    const outcome = decoder.decode(blobOf(bytes), ctx);
    expect(outcome.chunks[0]?.cells).toEqual({
      A: '3.5',
      B: 'text',
      C: '#DIV/0!',
      D: 'maybe',
      E: '7',
    });
  });

  it('refuses an empty sheet and a sheet with only empty rows', () => {
    expect(decoder.decode(blobOf(xlsx('<row r="1"/>')), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'xlsx sheet has no cell values' }],
    });
    expect(decoder.decode(blobOf(xlsx('<row r="1"><c r="A1"/></row>')), ctx)).toMatchObject({
      chunks: [],
      refusals: [{ reason: 'empty' }],
    });
  });

  it('refuses malformed archives, missing parts and failed part reads by name', () => {
    expect(decoder.decode(blobOf(new TextEncoder().encode('not a zip')), ctx)).toMatchObject({
      chunks: [],
      refusals: [{ reason: 'decode-failed' }],
    });
    const noSheet = buildZip([{ name: SHARED, data: shared('<si><t>x</t></si>') }]);
    expect(decoder.decode(blobOf(noSheet), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'decode-failed', detail: `xlsx has no ${SHEET} part` }],
    });
    const badSheet = buildZip([
      {
        name: SHEET,
        data: sheet('<row r="1"><c r="A1"><v>1</v></c></row>'),
        declaredUncompressedSize: 1,
      },
    ]);
    expect(decoder.decode(blobOf(badSheet), ctx).refusals[0]?.reason).toBe('decode-failed');
    expect(decoder.decode(blobOf(badSheet), ctx).refusals[0]?.detail).toContain('xlsx: entry');
    const badShared = buildZip([
      { name: SHEET, data: sheet('<row r="1"><c r="A1"><v>1</v></c></row>') },
      { name: SHARED, data: shared('<si><t>x</t></si>'), declaredUncompressedSize: 1 },
    ]);
    expect(decoder.decode(blobOf(badShared), ctx).refusals[0]).toMatchObject({
      reason: 'decode-failed',
      detail: expect.stringContaining('xlsx: entry'),
    });
  });

  it('refuses bad shared strings, bad indices and every malformed shared-string tag', () => {
    const sheetWithShared = '<row r="1"><c r="A1" t="s"><v>0</v></c></row>';
    expect(decoder.decode(blobOf(xlsx(sheetWithShared)), ctx)).toEqual({
      chunks: [],
      refusals: [
        { reason: 'decode-failed', detail: 'xlsx: shared string index "0" is out of range' },
      ],
    });
    expect(
      decoder.decode(blobOf(xlsx(sheetWithShared, '<si><t>only</t></si>')), ctx).chunks[0]?.cells,
    ).toEqual({ A: 'only' });
    expect(
      decoder.decode(
        blobOf(xlsx('<row r="1"><c r="A1" t="s"><v>x</v></c></row>', '<si><t>a</t></si>')),
        ctx,
      ).refusals[0],
    ).toEqual({ reason: 'decode-failed', detail: 'xlsx: shared string index "x" is out of range' });
    for (const broken of ['<si ', '<si><t>a</t>', '<si><t>a</si>']) {
      const outcome = decoder.decode(blobOf(xlsx(sheetWithShared, broken)), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals[0]?.reason).toBe('decode-failed');
      expect(outcome.refusals[0]?.detail).toMatch(/^xlsx: unterminated (si|t) /);
    }
    const noClose = rawXlsx(sheet(sheetWithShared), '<sst><si ');
    expect(decoder.decode(blobOf(noClose), ctx).refusals[0]?.detail).toBe(
      'xlsx: unterminated si in xl/sharedStrings.xml',
    );
    const noRunEnd = rawXlsx(sheet(sheetWithShared), '<sst><si><t </si></sst>');
    expect(decoder.decode(blobOf(noRunEnd), ctx).refusals[0]?.detail).toBe(
      'xlsx: unterminated t in xl/sharedStrings.xml',
    );
  });

  it('refuses every malformed row, cell and value tag by name', () => {
    for (const body of [
      '<row r="1"><c r="A1"/></xml>',
      '<row r="1"><c r="A1"</row>',
      '<row r="1"><c r="A1"><v>1</v></xml>',
      '<row r="1"><c r="A1"><v </c></row>',
      '<row r="1"><c r="A1"><v>1</c></row>',
      '<row r="1"><c r="A1"><v>1</v></c>',
      '<row r="1"><c r="A1"><v>1</v></row>',
    ]) {
      const outcome = decoder.decode(blobOf(xlsx(body)), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals[0]).toMatchObject({ reason: 'decode-failed' });
      expect(outcome.refusals[0]?.detail).toMatch(/^xlsx: unterminated (row|c|v) /);
    }
    const unterminatedRow = rawXlsx('<worksheet><row r="1"');
    expect(decoder.decode(blobOf(unterminatedRow), ctx).refusals[0]?.detail).toBe(
      'xlsx: unterminated row in xl/worksheets/sheet1.xml',
    );
    const missingRef = decoder.decode(blobOf(xlsx('<row r="1"><c><v>1</v></c></row>')), ctx);
    expect(missingRef.refusals[0]).toEqual({
      reason: 'decode-failed',
      detail: 'xlsx: a cell is missing its r attribute',
    });
    const badRef = decoder.decode(blobOf(xlsx('<row r="1"><c r="a1"><v>1</v></c></row>')), ctx);
    expect(badRef.refusals[0]).toEqual({
      reason: 'decode-failed',
      detail: 'xlsx: cell reference "a1" is not A1-style',
    });
  });

  it('refuses malformed inline strings by name', () => {
    const emptyInline = decoder.decode(
      blobOf(
        xlsx(
          '<row r="1"><c r="A1" t="inlineStr"></c><c r="A1" t="inlineStr"><is/></c><c r="A1"></c></row>',
        ),
      ),
      ctx,
    );
    expect(emptyInline.refusals[0]).toMatchObject({ reason: 'empty' });
    for (const cell of [
      '<c r="A1" t="inlineStr"><is></c>',
      '<c r="A1" t="inlineStr"><is </c>',
      '<c r="A1" t="inlineStr"><is><t>a</t></c>',
    ]) {
      const outcome = decoder.decode(blobOf(xlsx(`<row r="1">${cell}</row>`)), ctx);
      expect(outcome.chunks).toEqual([]);
      expect(outcome.refusals[0]).toMatchObject({ reason: 'decode-failed' });
      expect(outcome.refusals[0]?.detail).toMatch(/^xlsx: unterminated (is|t) /);
    }
    const unterminated = decoder.decode(
      blobOf(xlsx('<row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is>')),
      ctx,
    );
    expect(unterminated.refusals[0]?.detail).toMatch(/^xlsx: unterminated (row|is) /);
    const noIs = decoder.decode(
      blobOf(xlsx('<row r="1"><c r="A1" t="inlineStr"><v>1</v></c></row>')),
      ctx,
    );
    expect(noIs.chunks).toEqual([]);
    expect(noIs.refusals[0]).toMatchObject({ reason: 'empty' });
  });

  it('decodes a stored (uncompressed) workbook the same way', () => {
    const bytes = xlsx('<row r="1"><c r="A1"><v>9</v></c></row>', undefined, 0);
    const outcome = decoder.decode(blobOf(bytes), ctx);
    expect(outcome.chunks[0]).toMatchObject({ text: '9', cells: { A: '9' } });
  });

  it('declares the format, version and capabilities it was registered with', () => {
    expect(xlsxAdapter.decoder?.formatId).toBe('xlsx');
    expect(xlsxAdapter.decoder?.version).toBe('1');
    expect(xlsxAdapter.decoder?.capabilities).toEqual(['span-addressable', 'streaming']);
    expect(xlsxAdapter.detector?.id).toBe('xlsx-detector');
  });
});
