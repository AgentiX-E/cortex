/**
 * The pdf adapter over handcrafted documents and zlib-deflated streams: probing, object scanning,
 * page order, content-stream operators, string escapes, hexadecimal strings, ToUnicode CMaps,
 * object streams and every named refusal.
 */
import { deflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import type { DecodeOutcome, SourceBlob } from '../spi/contracts.js';
import { pdfAdapter } from '../adapters/structured/pdf.js';
import { codePointLength } from '../text/codepoints.js';

function entry() {
  if (pdfAdapter.detector === undefined || pdfAdapter.decoder === undefined) {
    throw new Error('pdf adapter fixture is incomplete');
  }
  return { detector: pdfAdapter.detector, decoder: pdfAdapter.decoder };
}

const { detector, decoder } = entry();

function bytesOf(text: string): Uint8Array {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

function latin1(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

function deflated(content: string): Uint8Array {
  return new Uint8Array(deflateSync(Buffer.from(content, 'latin1')));
}

function blobOf(bytes: Uint8Array): SourceBlob {
  return { ref: { uri: 'in/report.pdf', tenant: 'T', workspace: 'W' }, bytes };
}

function decodeOf(bytes: Uint8Array): DecodeOutcome {
  return decoder.decode(blobOf(bytes), { sourceHash: 'h', graph: 'g' });
}

function textOf(bytes: Uint8Array): string[] {
  const outcome = decodeOf(bytes);
  expect(outcome.refusals).toEqual([]);
  return outcome.chunks.map((chunk) => chunk.text);
}

function failureOf(bytes: Uint8Array): string {
  const outcome = decodeOf(bytes);
  expect(outcome.chunks).toEqual([]);
  expect(outcome.refusals).toHaveLength(1);
  const refusal = outcome.refusals[0];
  expect(refusal?.reason).toBe('decode-failed');
  return refusal?.detail as string;
}

function emptyOf(bytes: Uint8Array): string {
  const outcome = decodeOf(bytes);
  expect(outcome.chunks).toEqual([]);
  expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'pdf has no extractable text' }]);
  return outcome.refusals[0]?.detail as string;
}

function pdfOf(objects: readonly (readonly [number, string])[]): Uint8Array {
  let text = '%PDF-1.4\n';
  for (const [number, body] of objects) text += `${number} 0 obj\n${body}\nendobj\n`;
  return bytesOf(text + 'trailer\n<< >>\n%%EOF\n');
}

/** An unfiltered stream object body carrying literal text. */
function rawStream(content: string, dict = ''): string {
  return `<< ${dict} >>\nstream\n${content}\nendstream`;
}

/** A FlateDecode stream object body deflated from the Latin-1 bytes of `content`. */
function packedStream(content: string, dict = '/Filter /FlateDecode'): string {
  const packed = deflated(content);
  return `<< ${dict} /Length ${packed.length} >>\nstream\n${latin1(packed)}\nendstream`;
}

/** A stream body whose bytes are exactly the given Latin-1 payload. */
function byteStream(dict: string, payload: string): string {
  return `<< ${dict} >>\nstream\n${payload}endstream`;
}

/** One page (object 1) whose single Flate stream (object 2) carries `content`. */
function pageWith(content: string): Uint8Array {
  return pdfOf([
    [1, '<< /Type /Page /Contents 2 0 R >>'],
    [2, packedStream(content)],
  ]);
}

/** A one-page document whose content is an uncompressed stream object 2. */
function plainPage(content: string): Uint8Array {
  return pdfOf([
    [1, '<< /Type /Page /Contents 2 0 R >>'],
    [2, rawStream(content)],
  ]);
}

function show(text: string): string {
  return `BT (${text}) Tj ET`;
}

describe('pdf probe', () => {
  it('probes by hint, extension, header and refuses the rest', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('not really'), { formatHint: 'PDF' })).toMatchObject({
      ok: true,
      formatId: 'pdf',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('not really'), { fileName: 'paper.PDF' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('%PDF-1.7\n'), {})).toMatchObject({
      ok: true,
      formatId: 'pdf',
      confidence: 0.9,
    });
    expect(detector.probe(bytesOf('%PDF'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('plain text'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
  });
});

describe('pdf pages and text', () => {
  it('decodes a minimal page with exact spans, ids and labels', () => {
    const outcome = decodeOf(pageWith('BT /F1 12 Tf (Hello PDF) Tj ET'));
    expect(outcome).toEqual({
      chunks: [
        {
          id: 'page-1',
          kind: 'block',
          span: { start: 0, end: 9 },
          text: 'Hello PDF',
          labels: { role: 'page', page: '1' },
        },
      ],
      refusals: [],
    });
  });

  it('orders pages by the page tree, follows nested Pages nodes and skips other nodes', () => {
    const bytes = pdfOf([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [6 0 R 3 0 R 9 0 R] >>'],
      [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>'],
      [4, packedStream(show('Second page'))],
      [5, packedStream(show('First page'))],
      [6, '<< /Type /Pages /Parent 2 0 R /Kids [8 0 R] >>'],
      [8, '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>'],
      [9, '<< /Title (not a page) >>'],
    ]);
    const outcome = decodeOf(bytes);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['page-1', 'page-2']);
    expect(outcome.chunks.map((chunk) => chunk.text)).toEqual(['First page', 'Second page']);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      { role: 'page', page: '1' },
      { role: 'page', page: '2' },
    ]);
    expect(outcome.chunks.map((chunk) => chunk.span)).toEqual([
      { start: 0, end: 10 },
      { start: 11, end: 22 },
    ]);
  });

  it('falls back to object order when the document declares no page tree root', () => {
    const bytes = pdfOf([
      [1, '<< /Type /Page /Contents 3 0 R >>'],
      [2, '<< /Type /Page /Contents 4 0 R >>'],
      [3, rawStream(show('Alpha'))],
      [4, rawStream(show('Beta'))],
    ]);
    const outcome = decodeOf(bytes);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.text)).toEqual(['Alpha', 'Beta']);
    expect(outcome.chunks.map((chunk) => chunk.span)).toEqual([
      { start: 0, end: 5 },
      { start: 6, end: 10 },
    ]);
    expect(
      outcome.chunks.every(
        (chunk) => codePointLength(chunk.text) === chunk.span.end - chunk.span.start,
      ),
    ).toBe(true);
  });

  it('decodes an array of content streams, skipping empty ones and joining with LF', () => {
    const bytes = pdfOf([
      [1, '<< /Type /Page /Contents [3 0 R 4 0 R 5 0 R] >>'],
      [3, packedStream(show('Alpha'))],
      [4, packedStream('q')],
      [5, packedStream('% note\n(Beta) Tj')],
    ]);
    expect(textOf(bytes)).toEqual(['Alpha\nBeta']);
  });

  it('accepts an array Filter and FlateDecode with spaces and skips comments to either newline', () => {
    const bytes = pdfOf([
      [1, '<< /Type /Page /Contents [2 0 R 3 0 R] >>'],
      [2, packedStream('(Packed) Tj', '/Filter [ /FlateDecode ]')],
      [3, '<< >>\nstream\n% comment without a newlineendstream'],
    ]);
    expect(textOf(bytes)).toEqual(['Packed']);
  });

  it('extracts text from an uncompressed stream and reads a name that ends the stream', () => {
    expect(textOf(plainPage('(Plain) Tj'))).toEqual(['Plain']);
    const bytes = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, '<< /Length 15 >>\nstream\n(Tail) Tj /F1endstream'],
    ]);
    expect(textOf(bytes)).toEqual(['Tail']);
  });

  it('applies the text positioning and quote operators', () => {
    const positioned = pageWith(
      'BT /F1 12 Tf (One) Tj Td (Two) Tj TD (Three) Tj Tm (Four) Tj T* (Five) Tj ET',
    );
    expect(textOf(positioned)).toEqual(['One\nTwo\nThree\nFour\nFive']);

    const quotes = pageWith('BT (One) \' 1 2 (Six) " ET BT (Y) Tj ET');
    expect(textOf(quotes)).toEqual(['One\nSix\nY']);
  });

  it('applies TJ arrays, word-space adjustments and ignores malformed operands', () => {
    const bytes = pageWith(
      'BT [(Hel) -250 (lo)] TJ T* [(A) 40 (B) -250 (C) /X (D)] TJ T* ' +
        'Tj 5 Tj TJ (x) TJ (Real) Tj q (Visible) Tj ET',
    );
    expect(textOf(bytes)).toEqual(['Hel lo\nAB CD\nRealVisible']);
  });

  it('falls back to Latin-1 when Tf carries no usable font name or an unknown one', () => {
    const bytes = pageWith('BT /Missing 12 Tf (a) Tj 0 Tf (b) Tj (x) 12 Tf (c) Tj (s) \' " ET');
    expect(textOf(bytes)).toEqual(['abc\ns']);
  });

  it('decodes literal-string escapes, octal codes, continuations and nested parentheses', () => {
    const first = String.fromCharCode(10, 13, 9, 8, 12, 40, 41, 92, 65, 7, 65, 113);
    const content =
      '(\\n\\r\\t\\b\\f\\(\\)\\\\\\101\\7A\\q) Tj T* ' +
      '(a(b)c) Tj T* ' +
      '(line\\\ncont\\\r\nnext\\\rX) Tj';
    expect(textOf(pageWith(content))).toEqual([`${first}\na(b)c\nlinecontnextX`]);
  });

  it('decodes hexadecimal strings with whitespace and pads a trailing nibble', () => {
    const bytes = pageWith('BT <48656C6C6F> Tj T* <48 65> Tj T* <48656C6C6F7> Tj T* <> Tj ET');
    expect(textOf(bytes)).toEqual(['Hello\nHe\nHellop']);
  });

  it('skips inline dictionaries in the content stream', () => {
    const bytes = pageWith(
      'BT /Span << /ActualText (x) /Nested << /Hex <41> >> /Plain 1 >> BDC (Shown) Tj ET',
    );
    expect(textOf(bytes)).toEqual(['Shown']);
  });

  it('decodes strings through the font ToUnicode CMap: bfchar, scalar range and array range', () => {
    const cmap = [
      '/CIDInit /ProcSet findresource begin',
      'begincmap',
      '1 begincodespacerange',
      '<00> <FF>',
      'endcodespacerange',
      '2 beginbfchar',
      '<41> <0041>',
      '< 42 > <4e2d>',
      'endbfchar',
      '1 beginbfrange',
      '<30> <32> <0030>',
      'endbfrange',
      '1 beginbfrange',
      '<61> <63> [<0058> <0059> <005A>]',
      'endbfrange',
      '1 beginbfrange',
      '<64> <66> [<0057>]',
      'endbfrange',
      'endcmap',
    ].join('\n');
    const bytes = pdfOf([
      [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
      [
        2,
        packedStream(
          'BT /F1 12 Tf <4142> Tj T* <30> Tj T* <3132> Tj T* <616263> Tj T* <646566> Tj ET',
        ),
      ],
      [20, '<< /Type /Font /ToUnicode 21 0 R >>'],
      [21, packedStream(cmap)],
    ]);
    expect(textOf(bytes)).toEqual(['A中\n0\n12\nXYZ\nW']);
  });

  it('decodes two-byte codes, skips unmapped codes and drops a trailing partial code', () => {
    const cmap = [
      'begincodespacerange',
      '<0000> <FFFF>',
      'endcodespacerange',
      '1 beginbfchar',
      '<0041> <0041>',
      'endbfchar',
    ].join('\n');
    const bytes = pdfOf([
      [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
      [2, rawStream('BT /F1 12 Tf <0041004200430044FF> Tj ET')],
      [20, '<< /Type /Font /ToUnicode 21 0 R >>'],
      [21, rawStream(cmap)],
    ]);
    expect(textOf(bytes)).toEqual(['A']);
  });

  it('caps one bfrange expansion and decodes a surrogate-pair destination', () => {
    const capped = ['1 beginbfrange', '<0000> <FFFF> <0041>', 'endbfrange'].join('\n');
    const cappedBytes = pdfOf([
      [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
      [2, rawStream('BT /F1 12 Tf <000001FF0200> Tj ET')],
      [20, '<< /Type /Font /ToUnicode 21 0 R >>'],
      [21, rawStream(capped)],
    ]);
    expect(textOf(cappedBytes)).toEqual([`A${String.fromCharCode(0x240)}`]);

    const surrogate = ['1 beginbfchar', '<41> <D83DDE00>', 'endbfchar'].join('\n');
    const surrogateBytes = pdfOf([
      [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
      [2, rawStream('BT /F1 12 Tf <41> Tj ET')],
      [20, '<< /Type /Font /ToUnicode 21 0 R >>'],
      [21, rawStream(surrogate)],
    ]);
    expect(textOf(surrogateBytes)).toEqual(['😀']);
  });

  it('follows indirect Resources and Font dictionaries and ignores unusable font entries', () => {
    const bytes = pdfOf([
      [1, '<< /Type /Page /Resources 5 0 R /Contents 2 0 R >>'],
      [2, rawStream('BT /F1 12 Tf <41> Tj T* /F2 12 Tf (b) Tj T* (c) Tj ET')],
      [5, '<< /Font 6 0 R >>'],
      [6, '<< /F1 7 0 R /Missing 9 0 R /NoMap 10 0 R /F2 11 0 R >>'],
      [7, '<< /Type /Font /ToUnicode 8 0 R >>'],
      [8, rawStream('1 beginbfchar\n<41> <0042>\nendbfchar')],
      [10, '<< /Type /Font >>'],
      [11, '<< /Type /Font >>'],
    ]);
    expect(textOf(bytes)).toEqual(['B\nb\nc']);
  });

  it('extracts text when the page has empty resources or no resources at all', () => {
    const noFonts = pdfOf([
      [1, '<< /Type /Page /Resources << >> /Contents 2 0 R >>'],
      [2, rawStream(show('Bare resources'))],
    ]);
    expect(textOf(noFonts)).toEqual(['Bare resources']);
    const emptyResources = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R /Resources 8 0 R >>'],
      [2, rawStream(show('No resources'))],
      [8, '<< >>'],
    ]);
    expect(textOf(emptyResources)).toEqual(['No resources']);
  });

  it('orders code widths ascending when a CMap mixes one- and two-byte codes', () => {
    const cmap = [
      'begincodespacerange',
      '<0000> <FFFF>',
      '<00> <FF>',
      'endcodespacerange',
      '1 beginbfchar',
      '<0041> <0041>',
      'endbfchar',
      '1 beginbfchar',
      '<42> <0042>',
      'endbfchar',
    ].join('\n');
    const bytes = pdfOf([
      [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
      [2, rawStream('BT /F1 12 Tf <41420041> Tj ET')],
      [20, '<< /Type /Font /ToUnicode 21 0 R >>'],
      [21, rawStream(cmap)],
    ]);
    expect(textOf(bytes)).toEqual(['BA']);
  });

  it('picks the lowest-numbered page tree root when two roots are declared', () => {
    const bytes = pdfOf([
      [1, '<< /Type /Page /Contents 4 0 R >>'],
      [2, '<< /Type /Pages /Kids [1 0 R] >>'],
      [3, '<< /Type /Page /Contents 4 0 R >>'],
      [4, rawStream(show('Only'))],
      [5, '<< /Type /Pages /Kids [3 0 R] >>'],
    ]);
    const outcome = decodeOf(bytes);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.text)).toEqual(['Only']);
  });
});

describe('pdf object streams', () => {
  it('materialises packed objects, lets a top-level object win and reads the page tree from the stream', () => {
    const pageBody = '<< /Type /Page /Contents 3 0 R >>';
    const pagesBody = '<< /Type /Pages /Kids [21 0 R 22 0 R] >>';
    const data = pageBody + pageBody + pagesBody;
    const header = `21 0 22 ${pageBody.length} 23 ${pageBody.length * 2}`;
    const bytes = pdfOf([
      [
        1,
        packedStream(
          header + data,
          `/Filter /FlateDecode /Type /ObjStm /N 3 /First ${header.length}`,
        ),
      ],
      [3, packedStream(show('packed page'))],
      [4, packedStream(show('kept top level'))],
      [21, '<< /Type /Page /Contents 4 0 R >>'],
    ]);
    expect(textOf(bytes)).toEqual(['kept top level', 'packed page']);
  });

  it('refuses a packed object stream without a stream, bounds or a full header', () => {
    const noStream = pdfOf([[1, '<< /Type /ObjStm /N 1 /First 4 >>']]);
    expect(failureOf(noStream)).toBe('pdf: an object stream has no stream data');

    const noCount = pdfOf([
      [1, packedStream('1 0', '/Filter /FlateDecode /Type /ObjStm /First 4')],
    ]);
    expect(failureOf(noCount)).toBe('pdf: an object stream needs N and First');

    const noFirst = pdfOf([[1, packedStream('1 0', '/Filter /FlateDecode /Type /ObjStm /N 1')]]);
    expect(failureOf(noFirst)).toBe('pdf: an object stream needs N and First');

    const shortHeader = pdfOf([
      [
        1,
        packedStream('1 0 << /Type /Page >>', '/Filter /FlateDecode /Type /ObjStm /N 2 /First 4'),
      ],
    ]);
    expect(failureOf(shortHeader)).toBe('pdf: an object stream header is shorter than its N');
  });
});

describe('pdf stream filters and structural refusals', () => {
  it('refuses an unsupported filter and every malformed flate stream by name', () => {
    const unsupported = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, rawStream('(x) Tj', '/Filter /DCTDecode')],
    ]);
    expect(failureOf(unsupported)).toBe('pdf: unsupported stream filter "DCTDecode"');

    const emptyFilter = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, rawStream('(x) Tj', '/Filter []')],
    ]);
    expect(failureOf(emptyFilter)).toBe('pdf: unsupported stream filter ""');

    const truncated = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, byteStream('/Filter /FlateDecode', 'X')],
    ]);
    expect(failureOf(truncated)).toBe('pdf: flate stream is truncated');

    const wrongCompression = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, byteStream('/Filter /FlateDecode', latin1(Uint8Array.from([0x79, 0x9c])))],
    ]);
    expect(failureOf(wrongCompression)).toBe('pdf: flate stream does not use deflate compression');

    const badCheck = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, byteStream('/Filter /FlateDecode', latin1(Uint8Array.from([0x78, 0x00])))],
    ]);
    expect(failureOf(badCheck)).toBe('pdf: flate stream header check failed');

    const corrupt = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, byteStream('/Filter /FlateDecode', latin1(Uint8Array.from([0x78, 0x9c, 0xff, 0xff])))],
    ]);
    expect(failureOf(corrupt).startsWith('pdf: flate stream: ')).toBe(true);
  });

  it('decodes ASCII85 alone and chained before FlateDecode, including zero and partial groups', () => {
    const plain = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, rawStream("6<#'U7;6CJF<G10G%E*F<,*OE;u~>", '/Filter /ASCII85Decode')],
    ]);
    expect(textOf(plain)).toEqual(['Eight five']);
    const chain = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [
        2,
        rawStream(
          "Garg^;:':,9[>+a8BWPWePlgr;K*'G!(F7!=o~>",
          '/Filter [/ASCII85Decode /FlateDecode]',
        ),
      ],
    ]);
    expect(textOf(chain)).toEqual(['Eight five']);
    const zeroAndPartial = pdfOf([
      [1, '<< /Type /Page /Contents 2 0 R >>'],
      [2, rawStream("z6<#'U=t(RnC*5r\nE~>", '/Filter /ASCII85Decode')],
    ]);
    expect(textOf(zeroAndPartial)).toEqual(['Z']);
  });

  it('refuses malformed ASCII85 payloads by name', () => {
    const decodeWith = (payload: string) =>
      failureOf(
        pdfOf([
          [1, '<< /Type /Page /Contents 2 0 R >>'],
          [2, rawStream(payload, '/Filter /ASCII85Decode')],
        ]),
      );
    expect(decodeWith('v~>')).toBe('pdf: ASCII85 stream has an invalid character (byte 118)');
    expect(decodeWith('a~>')).toBe('pdf: ASCII85 stream ends with a single character');
    expect(decodeWith('az~>')).toBe('pdf: ASCII85 stream has an invalid character (byte 122)');
  });

  it('scans object headers linearly and ignores look-alike tokens', () => {
    const lines = [
      '%PDF-1.4',
      'endobj',
      'x obj',
      'x12 obj',
      'x 12 obj',
      '1 0 objx',
      '1 0 obj',
      '<< /Type /Page /Contents 2 0 R >>',
      'endobj',
      '2 0 obj',
      '<< >>',
      'stream',
      'BT (linearly) Tj ET',
      'endstream',
      'endobj',
    ];
    expect(textOf(bytesOf(lines.join('\n')))).toEqual(['linearly']);
  });

  it('refuses a missing header, encrypted documents and malformed objects', () => {
    expect(failureOf(bytesOf('not a pdf'))).toBe('pdf: missing %PDF- header');
    expect(failureOf(pdfOf([[1, '<< /Encrypt 5 0 R >>']]))).toBe(
      'pdf: encrypted documents are not supported',
    );
    expect(failureOf(bytesOf('%PDF-1.4\n1 0 obj\n<< >>'))).toBe('pdf: object 1 has no endobj');
    expect(failureOf(bytesOf('%PDF-1.4\n1 0 obj\n<< /Length 3 >>\nstream\nabc\nendobj\n'))).toBe(
      'pdf: object 1 has an unterminated stream',
    );
    expect(
      failureOf(bytesOf('%PDF-1.4\n1 0 obj\n<< /Length 3 >>\nstream\nab endobj\nendstream\n')),
    ).toBe('pdf: object 1 has no endobj after its stream');
  });

  it('refuses a page tree that names a missing object and tolerates a cycle', () => {
    expect(failureOf(pdfOf([[1, '<< /Type /Pages /Kids [9 0 R] >>']]))).toBe(
      'pdf: page tree refers to missing object 9',
    );
    expect(emptyOf(pdfOf([[1, '<< /Type /Pages /Kids [1 0 R] >>']]))).toBe(
      'pdf has no extractable text',
    );
  });

  it('refuses malformed Contents references and pages with nothing to read', () => {
    expect(failureOf(pdfOf([[1, '<< /Type /Page /Contents null >>']]))).toBe(
      'pdf: page Contents is neither a reference nor an array',
    );
    expect(failureOf(pdfOf([[1, '<< /Type /Page /Contents 9 0 R >>']]))).toBe(
      'pdf: object 9 is missing',
    );
    expect(
      failureOf(
        pdfOf([
          [1, '<< /Type /Page /Contents 2 0 R >>'],
          [2, '<< /Type /Font >>'],
        ]),
      ),
    ).toBe('pdf: object 2 is not a stream');
    expect(emptyOf(pdfOf([[1, '<< /Type /Page >>']]))).toBe('pdf has no extractable text');
    expect(emptyOf(pdfOf([[1, '<< /Type /Catalog >>']]))).toBe('pdf has no extractable text');
  });

  it('refuses resource and ToUnicode references that are missing or not streams', () => {
    expect(
      failureOf(
        pdfOf([
          [1, '<< /Type /Page /Resources 9 0 R /Contents 2 0 R >>'],
          [2, rawStream(show('x'))],
        ]),
      ),
    ).toBe('pdf: Resources refers to missing object 9');

    expect(
      failureOf(
        pdfOf([
          [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
          [2, rawStream(show('x'))],
          [20, '<< /Type /Font /ToUnicode 9 0 R >>'],
        ]),
      ),
    ).toBe('pdf: ToUnicode 9 is not a readable stream');

    expect(
      failureOf(
        pdfOf([
          [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
          [2, rawStream(show('x'))],
          [9, '<< /Length 2 >>'],
          [20, '<< /Type /Font /ToUnicode 9 0 R >>'],
        ]),
      ),
    ).toBe('pdf: ToUnicode 9 is not a readable stream');

    expect(
      failureOf(
        pdfOf([
          [1, '<< /Type /Page /Resources << /Font << /F1 1 0 R >>'],
          [2, rawStream(show('x'))],
        ]),
      ),
    ).toBe('pdf: unbalanced dictionary in an object');
  });

  it('refuses malformed content-stream tokens by name', () => {
    expect(failureOf(pageWith('(unterminated'))).toBe('pdf: unterminated literal string');
    expect(failureOf(pageWith('(trailing\\'))).toBe('pdf: unterminated literal string');
    expect(failureOf(pageWith('<4142'))).toBe('pdf: unterminated hex string');
    expect(failureOf(pageWith('<48ZZ> Tj'))).toBe('pdf: malformed hex string in content stream');
    expect(failureOf(pageWith('<< /A 1'))).toBe('pdf: unterminated dictionary in content stream');
    expect(failureOf(pageWith('[ (a)'))).toBe('pdf: unterminated array in content stream');
    expect(failureOf(pageWith('BT } ET'))).toBe('pdf: unexpected delimiter "}" in content stream');
  });
});

describe('pdf CMap refusals', () => {
  function cmapFailure(cmap: string): string {
    const bytes = pdfOf([
      [1, '<< /Type /Page /Resources << /Font << /F1 20 0 R >> >> /Contents 2 0 R >>'],
      [2, rawStream('BT /F1 12 Tf <41> Tj ET')],
      [20, '<< /Type /Font /ToUnicode 21 0 R >>'],
      [21, rawStream(cmap)],
    ]);
    return failureOf(bytes);
  }

  it('refuses malformed bfchar entries and malformed hex strings', () => {
    expect(cmapFailure('beginbfchar\n<41> <0041> <42>\nendbfchar')).toBe(
      'pdf: malformed bfchar block: odd hex string count',
    );
    expect(cmapFailure('beginbfchar\n<> <0041>\nendbfchar')).toBe('pdf: CMap bfchar code is empty');
    expect(cmapFailure('beginbfchar\n<041> <0041>\nendbfchar')).toBe(
      'pdf: malformed CMap hex string "041"',
    );
    expect(cmapFailure('beginbfchar\n<4G> <0041>\nendbfchar')).toBe(
      'pdf: malformed CMap hex string "4G"',
    );
    expect(cmapFailure('beginbfchar\n<G4> <0041>\nendbfchar')).toBe(
      'pdf: malformed CMap hex string "G4"',
    );
    expect(cmapFailure('begincodespacerange\n<> <00>\nendcodespacerange')).toBe(
      'pdf: CMap codespace code is empty',
    );
  });

  it('refuses malformed bfrange entries by name', () => {
    expect(cmapFailure('beginbfrange\n<41>\nendbfrange')).toBe(
      'pdf: malformed bfrange block: each entry needs a low and high code and a destination',
    );
    expect(cmapFailure('beginbfrange\n<41> <42>\nendbfrange')).toBe(
      'pdf: malformed bfrange block: each entry needs a low and high code and a destination',
    );
    expect(cmapFailure('beginbfrange\n[<41>] <42> <43>\nendbfrange')).toBe(
      'pdf: malformed bfrange block: each entry needs a low and high code and a destination',
    );
    expect(cmapFailure('beginbfrange\n<41> [<42>] <43>\nendbfrange')).toBe(
      'pdf: malformed bfrange block: each entry needs a low and high code and a destination',
    );
    expect(cmapFailure('beginbfrange\n<00> <0001> <0041>\nendbfrange')).toBe(
      'pdf: bfrange bounds must be non-empty and the same width',
    );
    expect(cmapFailure('beginbfrange\n<> <00> <0041>\nendbfrange')).toBe(
      'pdf: bfrange bounds must be non-empty and the same width',
    );
    expect(cmapFailure('beginbfrange\n<42> <41> <0041>\nendbfrange')).toBe(
      'pdf: bfrange upper bound is below its lower bound',
    );
    expect(cmapFailure('beginbfrange\n<41> <41> <>\nendbfrange')).toBe(
      'pdf: bfrange destination is not UTF-16',
    );
    expect(cmapFailure('beginbfrange\n<41> <41> <004100>\nendbfrange')).toBe(
      'pdf: bfrange destination is not UTF-16',
    );
  });
});
