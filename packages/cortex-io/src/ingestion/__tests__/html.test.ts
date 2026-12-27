/**
 * The html adapter: probing, block chunks with spans, named refusals, and `visibleText`.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { htmlAdapter, visibleText } from '../adapters/text/html.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory.html', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (htmlAdapter.detector === undefined || htmlAdapter.decoder === undefined) {
    throw new Error('html adapter fixture is incomplete');
  }
  return { detector: htmlAdapter.detector, decoder: htmlAdapter.decoder };
}

describe('html adapter probe', () => {
  it('recognises by hint, extension, doctype and <html>, and refuses the rest', () => {
    const { detector } = entry();
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'HTML' })).toMatchObject({
      ok: true,
      formatId: 'html',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'page.HTM' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('  <!DOCTYPE html><p>x</p>'), {})).toMatchObject({
      ok: true,
      confidence: 0.8,
    });
    expect(detector.probe(bytesOf('<HTML lang="en"></HTML>'), {})).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('plain words'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('   '), {})).toMatchObject({ ok: false });
  });
});

describe('html adapter decode', () => {
  const { decoder } = entry();

  it('emits one chunk per innermost block, with code-point spans and labels', () => {
    const text =
      '<!doctype html><!-- note --><html><body><span>😀</span>' +
      '<h2>Title</h2><div><p>Hello <em>world</em></p></div>' +
      '<p>  </p><div/> <br><img src="x"></body></html>';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['h2-1', 'p-1']);
    const heading = outcome.chunks[0]!;
    expect(heading.text).toBe('Title');
    expect(heading.labels).toEqual({ tag: 'h2', level: '2' });
    const paragraph = outcome.chunks[1]!;
    expect(paragraph.text).toBe('Hello <em>world</em>');
    expect(paragraph.labels).toEqual({ tag: 'p' });
    for (const chunk of outcome.chunks) {
      expect(sliceCodePoints(text, chunk.span.start, chunk.span.end)).toBe(chunk.text);
    }
    expect(paragraph.span.start).toBe([...text.slice(0, text.indexOf('Hello'))].length);
  });

  it('passes over comments, declarations, processing instructions and stray <', () => {
    const text =
      '<?xml version="1.0"?><body><!-- <p>hidden</p> --><p title="a>b">shown</P><p>a < b</p><aside>x</aside></body>';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels?.['tag'])).toEqual(['p', 'p', 'aside']);
    expect(outcome.chunks[0]?.text).toBe('shown');
    expect(outcome.chunks[1]?.text).toBe('a < b');
    expect(outcome.chunks[2]?.text).toBe('x');
  });

  it('skips script and style bodies and numbers repeated tags', () => {
    const text =
      '<style>p { color: red }</style><script>if (a < b) { run(); }</script>' +
      '<section><p>one</p><p>two</p></section>';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => `${chunk.id}:${chunk.text}`)).toEqual([
      'p-1:one',
      'p-2:two',
    ]);
  });

  it('refuses empty input, missing block content and malformed markup by name', () => {
    expect(decoder.decode(blobOf('   '), ctx).refusals).toEqual([
      { reason: 'empty', detail: 'html source has no content' },
    ]);
    expect(decoder.decode(blobOf('<span>only inline</span>'), ctx).refusals).toEqual([
      { reason: 'empty', detail: 'html source has no block content' },
    ]);
    const cases: Array<[string, RegExp]> = [
      ['<!-- open', /unterminated comment/],
      ['<p', /unterminated tag/],
      ['<p>x</div>', /does not match an open element/],
      ['<p>x', /unclosed <p>/],
      ['<script>never closed<p>x</p>', /unclosed <script>/],
      ['<script>x</script', /unterminated <\/script>/],
      ['</p>', /does not match an open element/],
    ];
    for (const [text, pattern] of cases) {
      const outcome = decoder.decode(blobOf(text), ctx);
      expect(outcome.refusals).toHaveLength(1);
      expect(outcome.refusals[0]?.reason).toBe('decode-failed');
      expect(outcome.refusals[0]?.detail).toMatch(pattern);
    }
  });
});

describe('html visibleText', () => {
  it('removes tags and comments and decodes entities', () => {
    expect(visibleText('plain text')).toBe('plain text');
    expect(visibleText('<p>Hello <em>world</em></p>')).toBe('Hello world');
    expect(visibleText('a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos; x&nbsp;y')).toBe(
      'a & b < c > d "e" \'f\' x\u00a0y',
    );
    expect(visibleText('&AMP; &#65; &#x41; &#X42; &unknown; & bare')).toBe(
      '& A A B &unknown; & bare',
    );
    expect(visibleText('<!-- hidden -->kept')).toBe('kept');
    expect(visibleText('kept<!-- open')).toBe('kept');
    expect(visibleText('a < b')).toBe('a < b');
    expect(visibleText('cut<a')).toBe('cut');
  });

  it('leaves out-of-range, surrogate and non-finite numeric entities as written', () => {
    expect(visibleText('&#x110000; &#55296; &#57344; &#x0;')).toBe(
      '&#x110000; &#55296; \uE000 \u0000',
    );
    expect(visibleText(`&#${'9'.repeat(400)};`)).toBe(`&#${'9'.repeat(400)};`);
  });
});
