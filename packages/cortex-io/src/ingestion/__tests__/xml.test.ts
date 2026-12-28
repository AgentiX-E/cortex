/**
 * The xml adapter: probing, leaf-element chunks with paths, and named well-formedness refusals.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { xmlAdapter } from '../adapters/structured/xml.js';
import { isXmlText, parseXml } from '../text/xml.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.xml', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (xmlAdapter.detector === undefined || xmlAdapter.decoder === undefined) {
    throw new Error('xml adapter fixture is incomplete');
  }
  return { detector: xmlAdapter.detector, decoder: xmlAdapter.decoder };
}

describe('xml adapter probe', () => {
  it('recognises by hint, extension and declaration, and refuses the rest', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'XML' })).toMatchObject({
      ok: true,
      formatId: 'xml',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'feed.XML' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf(' \n<?xml version="1.0"?><a/>'), {})).toMatchObject({
      ok: true,
      confidence: 0.85,
    });
    expect(detector.probe(bytesOf('<a>text</a>'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({ ok: false });
  });
});

describe('xml adapter decode', () => {
  const { decoder } = entry();

  it('emits one chunk per leaf element with its tag, path and code-point span', () => {
    const text =
      '<?xml version="1.0" encoding="utf-8"?>\n' +
      '<!-- export -->\n' +
      '<catalog><book id="b1"><title>😀 Atlas</title><price>3.5</price><note/></book>' +
      '<book><title>Second</title></book><empty></empty></catalog>\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.text, chunk.labels])).toEqual([
      ['title-1', '😀 Atlas', { tag: 'title', path: 'catalog/book/title' }],
      ['price-1', '3.5', { tag: 'price', path: 'catalog/book/price' }],
      ['title-2', 'Second', { tag: 'title', path: 'catalog/book/title' }],
    ]);
    for (const chunk of outcome.chunks) {
      expect(chunk.kind).toBe('block');
      expect(sliceCodePoints(text, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
    expect(outcome.chunks[0]?.span.start).toBe([...text.slice(0, text.indexOf('😀'))].length);
  });

  it('passes over comments, declarations with internal subsets, CDATA and nested elements', () => {
    const text =
      "<!DOCTYPE note SYSTEM 'note.dtd'>\n" +
      '<!DOCTYPE note [\n' +
      '  <!ENTITY x ">">\n' +
      '  <!ELEMENT note ANY>\n' +
      ']>\n' +
      '<root><!-- hidden --><a><b>inner</b></a>' +
      '<c><![CDATA[raw <x> text]]></c>' +
      '<?pi target?><d qu=\'a>b\' other="x">shown</d></root>';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.text])).toEqual([
      ['b-1', 'inner'],
      ['c-1', '<![CDATA[raw <x> text]]>'],
      ['d-1', 'shown'],
    ]);
    expect(outcome.chunks[0]?.labels).toEqual({ tag: 'b', path: 'root/a/b' });
    expect(outcome.chunks[2]?.labels).toEqual({ tag: 'd', path: 'root/d' });
  });

  it('accepts a namespaced leaf and refuses a document with no leaf text', () => {
    expect(decoder.decode(blobOf('<root/>'), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'xml source has no leaf content' }],
    });
    const namespaced = decoder.decode(
      blobOf('<rss><item><dc:title>Feed</dc:title></item></rss>'),
      ctx,
    );
    expect(namespaced.refusals).toEqual([]);
    expect(namespaced.chunks[0]).toMatchObject({
      id: 'dc:title-1',
      text: 'Feed',
      labels: { tag: 'dc:title', path: 'rss/item/dc:title' },
    });
    expect(decoder.decode(blobOf('   '), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'xml source has no content' }],
    });
    expect(decoder.decode(blobOf('<root><a/><b> </b></root>'), ctx)).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'xml source has no leaf content' }],
    });
  });

  it('refuses text outside the root and a second root element', () => {
    expect(decoder.decode(blobOf('oops <a>1</a>'), ctx).refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'text outside the root element at code point 0',
      },
    ]);
    expect(decoder.decode(blobOf('<a>1</a> trailing'), ctx).refusals).toEqual([
      {
        reason: 'decode-failed',
        detail: 'text outside the root element at code point 8',
      },
    ]);
    expect(decoder.decode(blobOf('<a>1</a><b>2</b>'), ctx).refusals).toEqual([
      { reason: 'decode-failed', detail: 'xml source has more than one root element' },
    ]);
  });

  it('names each malformed construct with its code point or tag', () => {
    const cases: [string, string][] = [
      ['<a><!-- open', 'unterminated comment at code point 3'],
      ['<a><![CDATA[x', 'unterminated CDATA section at code point 3'],
      ['<?xml version="1.0"', 'unterminated processing instruction at code point 0'],
      ['<!DOCTYPE a', 'unterminated declaration at code point 0'],
      ['<a>text<', 'unterminated tag at code point 7'],
      ['<a>text</a', 'unterminated tag at code point 7'],
      ['<a></b>', 'closing </b> does not match an open element'],
      ['</a>', 'closing </a> does not match an open element'],
      ['<a><b></a>', 'closing </a> does not match an open element'],
      ['<a>1', 'unclosed <a>'],
      ['<a><1>x</1></a>', 'unexpected markup at code point 3'],
    ];
    for (const [text, detail] of cases) {
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.refusals).toEqual([{ reason: 'decode-failed', detail }]);
      expect(outcome.chunks).toEqual([]);
    }
  });
});

describe('parseXml entity declarations', () => {
  it('decodes general entities supplied by an internal DTD subset in text and attributes', () => {
    const root = parseXml(
      '<Document xmlns="&rif;"><Const type="&xs;string">a &amp; b</Const></Document>',
      { rif: 'http://www.w3.org/2007/rif#', xs: 'http://www.w3.org/2001/XMLSchema#' },
    );
    expect(root.name).toBe('Document');
    expect(root.attrs.find((attr) => attr.name === 'xmlns')?.value).toBe(
      'http://www.w3.org/2007/rif#',
    );
    const constElement = root.children.find((child) => !isXmlText(child) && child.name === 'Const');
    expect(constElement !== undefined && !isXmlText(constElement)).toBe(true);
    if (constElement === undefined || isXmlText(constElement)) return;
    expect(constElement.attrs.find((attr) => attr.name === 'type')?.value).toBe(
      'http://www.w3.org/2001/XMLSchema#string',
    );
    const text = constElement.children.find(isXmlText);
    expect(text?.value).toBe('a & b');
  });

  it('rejects an undeclared entity and keeps the five XML entities fixed', () => {
    expect(() => parseXml('<a>&rif;</a>')).toThrow('unknown entity "&rif;"');
    const root = parseXml('<a>&amp;</a>', { amp: 'x' });
    const text = root.children.find(isXmlText);
    expect(text?.value).toBe('&');
  });
});
