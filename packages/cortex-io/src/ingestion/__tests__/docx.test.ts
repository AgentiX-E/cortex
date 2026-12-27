/**
 * The docx adapter over real zipped archives: probing, paragraph chunks with exact spans, XML
 * entity decoding and every named refusal.
 */
import { describe, expect, it } from 'vitest';

import type { SourceBlob } from '../spi/contracts.js';
import { codePointLength, sliceCodePoints } from '../text/codepoints.js';
import { docxAdapter } from '../adapters/structured/docx.js';
import { buildZip } from './zip-fixture.js';

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function blobOf(bytes: Uint8Array): SourceBlob {
  return { ref: { uri: 'in/report.docx', tenant: 'T', workspace: 'W' }, bytes };
}

function entry() {
  if (docxAdapter.detector === undefined || docxAdapter.decoder === undefined) {
    throw new Error('docx adapter fixture is incomplete');
  }
  return { detector: docxAdapter.detector, decoder: docxAdapter.decoder };
}

function documentXml(body: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
  );
}

function docx(body: string, method = 8): Uint8Array {
  return buildZip([{ name: 'word/document.xml', data: documentXml(body), method }]);
}

const ctx = { sourceHash: 'h', graph: 'g' };

describe('docx probe', () => {
  const { detector } = entry();

  it('recognises by hint, extension and a zip that carries word/document.xml', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(docx('<w:p/>'), { formatHint: 'DOCX' })).toMatchObject({
      ok: true,
      formatId: 'docx',
      confidence: 0.95,
    });
    expect(detector.probe(docx('<w:p/>'), { fileName: 'report.DOCX' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(docx('<w:p><w:r><w:t>x</w:t></w:r></w:p>'), {})).toMatchObject({
      ok: true,
      formatId: 'docx',
      confidence: 0.8,
    });
  });

  it('refuses archives without the document part, truncated signatures and plain bytes', () => {
    const other = buildZip([{ name: 'xl/workbook.xml', data: '<workbook/>' }]);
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

describe('docx decode', () => {
  const { decoder } = entry();

  it('reads paragraphs as blocks with spans over the LF-joined projection', () => {
    const body =
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
      '<w:r><w:t>Hello</w:t></w:r><w:r><w:t xml:space="preserve"> world</w:t></w:r></w:p>' +
      '<w:p/>' +
      '<w:p><w:r><w:t>   </w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '<w:p><w:r><w:t>emoji 😀 done</w:t><w:t/></w:r></w:p>';
    const outcome = decoder.decode(blobOf(docx(body)), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);
    expect(outcome.chunks.map((chunk) => chunk.text)).toEqual([
      'Hello world',
      'A\tB\nC',
      'cell',
      'emoji 😀 done',
    ]);
    for (const chunk of outcome.chunks) {
      expect(chunk.kind).toBe('block');
      expect(chunk.labels).toEqual({ role: 'paragraph' });
    }
    const projection = outcome.chunks.map((chunk) => chunk.text).join('\n');
    for (const chunk of outcome.chunks) {
      expect(chunk.span.end - chunk.span.start).toBe(codePointLength(chunk.text));
      expect(sliceCodePoints(projection, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
    const first = outcome.chunks[0]!;
    const second = outcome.chunks[1]!;
    expect(first.span).toEqual({ start: 0, end: codePointLength('Hello world') });
    expect(second.span.start).toBe((first.span.end as number) + 1);
    expect(outcome.chunks[3]!.span.end - outcome.chunks[3]!.span.start).toBe(
      codePointLength('emoji 😀 done'),
    );
  });

  it('reads a stored document part as well as a deflated one', () => {
    const outcome = decoder.decode(blobOf(docx('<w:p><w:r><w:t>stored</w:t></w:r></w:p>', 0)), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[0]?.text).toBe('stored');
  });

  it('decodes named and numeric XML character references and leaves unknown ones as written', () => {
    const text =
      'Tom &amp; Jerry &lt;3 &gt; &quot;ok&quot; &apos;yes&apos; &#65; &#x1F600; ' +
      '&unknown; &#x110000; &#xD800;';
    const outcome = decoder.decode(blobOf(docx(`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`)), ctx);
    expect(outcome.chunks[0]?.text).toBe(
      'Tom & Jerry <3 > "ok" \'yes\' A 😀 &unknown; &#x110000; &#xD800;',
    );
    const blank = decoder.decode(blobOf(docx(`<w:p><w:r><w:t> </w:t></w:r></w:p>`)), ctx);
    expect(blank).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'docx source has no paragraph text' }],
    });
    const none = decoder.decode(blobOf(docx('<w:p/>')), ctx);
    expect(none.refusals).toEqual([
      { reason: 'empty', detail: 'docx source has no paragraph text' },
    ]);
  });

  it('refuses a non-zip, a missing part, a corrupt entry and an unsupported method by name', () => {
    const notZip = decoder.decode(blobOf(new TextEncoder().encode('plain words')), ctx);
    expect(notZip.chunks).toEqual([]);
    expect(notZip.refusals).toEqual([
      { reason: 'decode-failed', detail: 'docx: zip is truncated' },
    ]);
    const thirtyBytes = decoder.decode(blobOf(new Uint8Array(40).fill(1)), ctx);
    expect(thirtyBytes.refusals).toEqual([
      { reason: 'decode-failed', detail: 'docx: zip has no end of central directory' },
    ]);
    const other = buildZip([{ name: 'other.txt', data: 'x', method: 0 }]);
    expect(decoder.decode(blobOf(other), ctx).refusals).toEqual([
      { reason: 'decode-failed', detail: 'docx has no word/document.xml part' },
    ]);
    const unsupported = buildZip([
      {
        name: 'word/document.xml',
        data: documentXml('<w:p><w:r><w:t>x</w:t></w:r></w:p>'),
        method: 12,
      },
    ]);
    expect(decoder.decode(blobOf(unsupported), ctx).refusals).toEqual([
      {
        reason: 'decode-failed',
        detail:
          'docx: entry word/document.xml uses compression method 12, only stored and deflate are read',
      },
    ]);
    const corrupt = buildZip([{ name: 'word/document.xml', data: documentXml('<w:p/>') }]);
    corrupt[30 + 'word/document.xml'.length] = 0x07;
    expect(decoder.decode(blobOf(corrupt), ctx).refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'docx: entry word/document.xml could not be inflated: invalid block type 3',
      },
    ]);
  });

  it('refuses malformed WordprocessingML with the location named', () => {
    const unterminatedRun = decoder.decode(blobOf(docx('<w:p><w:r><w:t>open</w:r></w:p>')), ctx);
    expect(unterminatedRun.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'docx: unterminated w:t run in word/document.xml',
      },
    ]);
    const unterminatedParagraph = decoder.decode(blobOf(docx('<w:p><w:r><w:t>x</w:t></w:r>')), ctx);
    expect(unterminatedParagraph.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'docx: unterminated w:p in word/document.xml',
      },
    ]);
    const unterminatedOpen = decoder.decode(blobOf(docx('<w:p class="unclosed')), ctx);
    expect(unterminatedOpen.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'docx: unterminated w:p in word/document.xml',
      },
    ]);
    const unterminatedRunOpen = decoder.decode(blobOf(docx('<w:p><w:t class="x"</w:p>')), ctx);
    expect(unterminatedRunOpen.refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'docx: unterminated w:t in word/document.xml',
      },
    ]);
  });

  it('declares the format, version and capabilities it was registered with', () => {
    expect(docxAdapter.decoder?.formatId).toBe('docx');
    expect(docxAdapter.decoder?.version).toBe('1');
    expect(docxAdapter.decoder?.capabilities).toEqual(['span-addressable', 'streaming']);
    expect(DOCX_TYPE).toContain('wordprocessingml');
  });
});
