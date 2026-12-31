/**
 * The four built-in adapters: probing, decoding, and the refusals each one promises.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { csvAdapter } from '../adapters/structured/csv.js';
import { jsonlAdapter } from '../adapters/structured/jsonl.js';
import { markdownAdapter } from '../adapters/text/markdown.js';
import { transcriptAdapter } from '../adapters/text/transcript.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string): SourceBlob => ({
  ref: { uri: 'in/memory', tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

/** Read the decoder of an entry, failing loudly if the fixture is malformed. */
function decoderOf(entry: typeof csvAdapter) {
  if (entry.decoder === undefined) throw new Error('adapter fixture has no decoder');
  return entry.decoder;
}
function detectorOf(entry: typeof csvAdapter) {
  if (entry.detector === undefined) throw new Error('adapter fixture has no detector');
  return entry.detector;
}

describe('markdown adapter', () => {
  const detector = detectorOf(markdownAdapter);
  const decoder = decoderOf(markdownAdapter);

  it('probes by hint, by extension, by content, and refuses the rest', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'Markdown' })).toMatchObject({
      ok: true,
      formatId: 'markdown',
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'notes.MD' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('x'), { uri: 'lake/readme.markdown' })).toMatchObject({
      ok: true,
    });
    expect(detector.probe(bytesOf('\n\n# Title\nbody'), {})).toMatchObject({
      ok: true,
      confidence: 0.6,
    });
    expect(detector.probe(bytesOf('# Title #\nbody'), {})).toMatchObject({
      ok: true,
      confidence: 0.6,
    });
    expect(detector.probe(bytesOf('##\nbody'), {})).toMatchObject({
      ok: true,
      confidence: 0.6,
    });
    expect(detector.probe(bytesOf('plain words only'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('   '), {})).toMatchObject({ ok: false });
  });

  it('decodes one chunk per section', () => {
    const text = '# Title\nintro line\n\n## Part\nbody a\nbody b\n\n\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['section-0', 'section-1']);
    expect(outcome.chunks[0]?.labels).toEqual({ heading: 'Title', level: '1' });
    expect(outcome.chunks[0]?.text).toBe('# Title\nintro line');
    expect(outcome.chunks[1]?.labels).toEqual({ heading: 'Part', level: '2' });
    expect(outcome.chunks[1]?.text).toBe('## Part\nbody a\nbody b');
    for (const chunk of outcome.chunks) {
      expect(chunk.span.end - chunk.span.start).toBe(Array.from(chunk.text).length);
    }
  });

  it('keeps text before the first heading as a preamble block', () => {
    const outcome = decoder.decode(blobOf('intro\n\n# Title\nbody'), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['preamble', 'section-0']);
    expect(outcome.chunks[0]?.labels).toEqual({ region: 'preamble' });
    expect(outcome.chunks[0]?.text).toBe('intro');
  });

  it('drops a preamble that is only blank lines', () => {
    const outcome = decoder.decode(blobOf('\n\n# Only heading\nbody'), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['section-0']);
  });

  it('keeps a heading-only document as one chunk', () => {
    const outcome = decoder.decode(blobOf('# Solo'), ctx);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.text).toBe('# Solo');
  });

  it('refuses a blank document by name', () => {
    const outcome = decoder.decode(blobOf('  \n\n'), ctx);
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([
      { reason: 'empty', detail: 'markdown source has no content' },
    ]);
  });
  it('reads ATX headings with indentation, closing hashes and empty content', () => {
    const text = '  ###   indented  ###\nbody\n##\n# foo#\n#foo\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      { heading: 'indented', level: '3' },
      { heading: '', level: '2' },
      { heading: 'foo#', level: '1' },
    ]);
    expect(outcome.chunks[0]?.text).toBe('  ###   indented  ###\nbody');
  });

  it('reads setext headings and leaves container lines as paragraph text', () => {
    const text = 'Title\n=====\nbody\n\nSub\n---\ntail\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      { heading: 'Title', level: '1' },
      { heading: 'Sub', level: '2' },
    ]);
    expect(outcome.chunks[0]?.text).toBe('Title\n=====\nbody');

    for (const notHeading of [
      '> quote\n---',
      '    indented code\n---',
      '- item\n---',
      '***\n---',
      '[ref]: /url\n===',
      '\n---',
    ]) {
      const blocked = decoder.decode(blobOf(notHeading), ctx);
      expect(blocked.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    }
  });

  it('reads headings inside block quotes and list items, and never from lazy continuations', () => {
    const quoted = decoder.decode(blobOf('> # Foo\n> bar\n> baz\n'), ctx);
    expect(quoted.chunks.map((chunk) => chunk.labels)).toEqual([{ heading: 'Foo', level: '1' }]);
    // A tab after the quote marker is the one optional space before the content.
    const tabbed = decoder.decode(blobOf('>\t# Tabbed\nbar\n'), ctx);
    expect(tabbed.chunks.map((chunk) => chunk.labels)).toEqual([{ heading: 'Tabbed', level: '1' }]);
    // The underline of a setext heading cannot be a lazy continuation line: it stays paragraph text.
    const lazy = decoder.decode(blobOf('> foo\nbar\n===\n'), ctx);
    expect(lazy.chunks.map((chunk) => chunk.labels)).toEqual([{ region: 'preamble' }]);
    expect(lazy.chunks[0]?.text).toBe('> foo\nbar\n===');

    // A list item carries its own headings; an ATX heading and a setext heading inside one.
    const listed = decoder.decode(blobOf('- # Foo\n- Bar\n  ---\n  baz\n'), ctx);
    expect(listed.chunks.map((chunk) => chunk.labels)).toEqual([
      { heading: 'Foo', level: '1' },
      { heading: 'Bar', level: '2' },
    ]);
    // Nested: a heading inside a list item inside a block quote.
    const nested = decoder.decode(blobOf('> - # Nested\n'), ctx);
    expect(nested.chunks.map((chunk) => chunk.labels)).toEqual([{ heading: 'Nested', level: '1' }]);
    // Five or more spaces after a marker leave an indented code block, not a heading.
    const coded = decoder.decode(blobOf('-     # code\n'), ctx);
    expect(coded.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // A fence opened inside a list item still hides its `#` lines.
    const fenced = decoder.decode(blobOf('-\n  ```\n  # not a heading\n  ```\n- # Real\n'), ctx);
    expect(fenced.chunks.map((chunk) => chunk.labels)).toEqual([
      { region: 'preamble' },
      { heading: 'Real', level: '1' },
    ]);
  });

  it('keeps list, ordered-list and depedented paragraph lines out of headings', () => {
    const ordered = decoder.decode(blobOf('1. one\n2. two\n'), ctx);
    expect(ordered.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // An ordered list numbered from 2 cannot interrupt the open paragraph: the line stays a paragraph.
    const interrupt = decoder.decode(blobOf('foo\n2. bar\n'), ctx);
    expect(interrupt.chunks.map((chunk) => chunk.labels)).toEqual([{ region: 'preamble' }]);
    // An empty `-` cannot interrupt a paragraph either, so it is the setext underline of `foo`.
    const underline = decoder.decode(blobOf('foo\n-\n'), ctx);
    expect(underline.chunks.map((chunk) => chunk.labels)).toEqual([{ heading: 'foo', level: '2' }]);
    // Inside a list item an empty sibling item is ordinary (`- foo` / `-`), not an underline.
    const sibling = decoder.decode(blobOf('- foo\n-\n'), ctx);
    expect(sibling.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // A blank line inside a list item keeps the item open, and the indented line is its paragraph.
    const blank = decoder.decode(blobOf('- foo\n\n  bar\n'), ctx);
    expect(blank.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // A paragraph line dedented out of the list item is a lazy continuation, while `#` still starts
    // a new heading because an ATX heading can interrupt a paragraph.
    const lazy = decoder.decode(blobOf('- foo\nbar\n# Heading\n'), ctx);
    expect(lazy.chunks.map((chunk) => chunk.labels)).toEqual([
      { region: 'preamble' },
      { heading: 'Heading', level: '1' },
    ]);
    // A tab-indented line is an indented code block, so its `#` is not a heading.
    const tabCode = decoder.decode(blobOf('\t# code\n# Real\n'), ctx);
    expect(tabCode.chunks.map((chunk) => chunk.labels)).toEqual([
      { region: 'preamble' },
      { heading: 'Real', level: '1' },
    ]);
    // A setext heading whose underline sits under a block quote line is a thematic break.
    const quoteBreak = decoder.decode(blobOf('> quote\n---\n'), ctx);
    expect(quoteBreak.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
  });

  it('matches container markers without a space and lets block starts interrupt paragraphs', () => {
    // `>` needs no space before the heading text, as a new quote and as a continued one.
    const tight = decoder.decode(blobOf('># Tight\n'), ctx);
    expect(tight.chunks.map((chunk) => chunk.labels)).toEqual([{ heading: 'Tight', level: '1' }]);
    const continued = decoder.decode(blobOf('> # Foo\n>bar\n'), ctx);
    expect(continued.chunks.map((chunk) => chunk.labels)).toEqual([{ heading: 'Foo', level: '1' }]);
    // `-foo` is not a list item, so it stays a paragraph and the next `#` is a heading.
    const notItem = decoder.decode(blobOf('-foo\n# Real\n'), ctx);
    expect(notItem.chunks.map((chunk) => chunk.labels)).toEqual([
      { region: 'preamble' },
      { heading: 'Real', level: '1' },
    ]);
    // A block quote and a fence can interrupt the paragraph of a list item.
    const quoteAfterItem = decoder.decode(blobOf('- foo\n> bar\n'), ctx);
    expect(quoteAfterItem.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    const fenceAfterItem = decoder.decode(blobOf('- foo\n```\n# hidden\n```\n'), ctx);
    expect(fenceAfterItem.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // At top level a non-empty bullet or an ordered list starting at 1 interrupts a paragraph.
    const bullet = decoder.decode(blobOf('foo\n- bar\n'), ctx);
    expect(bullet.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    const ordered = decoder.decode(blobOf('foo\n1. bar\n'), ctx);
    expect(ordered.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // An underline indented by four columns is indented code, not a setext underline.
    const deepUnderline = decoder.decode(blobOf('foo\n    ---\n'), ctx);
    expect(deepUnderline.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    // Four spaces after a quoted paragraph line continue the paragraph lazily.
    const lazyIndented = decoder.decode(blobOf('> foo\n    bar\n'), ctx);
    expect(lazyIndented.chunks.map((chunk) => chunk.labels)).toEqual([{ region: 'preamble' }]);
    // A list that leaves a block quote interrupts the quoted paragraph when it may (`- bar`, `1. bar`);
    // an ordered list starting at 2 cannot, so that line stays a lazy continuation of the paragraph.
    for (const interrupting of ['> foo\n- bar\n', '> foo\n1. bar\n']) {
      const closed = decoder.decode(blobOf(interrupting), ctx);
      expect(closed.chunks.every((chunk) => chunk.labels?.heading === undefined)).toBe(true);
    }
    const lazyOrdered = decoder.decode(blobOf('> foo\n2. bar\n'), ctx);
    expect(lazyOrdered.chunks.map((chunk) => chunk.labels)).toEqual([{ region: 'preamble' }]);
    expect(lazyOrdered.chunks[0]?.text).toBe('> foo\n2. bar');
  });

  it('ignores heading markers inside fenced code blocks', () => {
    const text = '```\n# not a heading\n```\n# Real\nbody\n\n~~~\n## also not\n~~~~\n# Next\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.chunks.map((chunk) => chunk.labels)).toEqual([
      { region: 'preamble' },
      { heading: 'Real', level: '1' },
      { heading: 'Next', level: '1' },
    ]);
    // A backtick fence whose info string contains a backtick is not a fence opener.
    const info = decoder.decode(blobOf('``` a`b\n# Heading\n'), ctx);
    expect(info.chunks.map((chunk) => chunk.labels)).toEqual([
      { region: 'preamble' },
      { heading: 'Heading', level: '1' },
    ]);
    // An unclosed fence runs to the end of the document; a short closing run does not end it.
    const unclosed = decoder.decode(blobOf('```\n# one\n``\n# two\n'), ctx);
    expect(unclosed.chunks.map((chunk) => chunk.labels)).toEqual([{ region: 'preamble' }]);
    expect(unclosed.chunks[0]?.text).toContain('# two');
  });
});

describe('csv adapter', () => {
  const detector = detectorOf(csvAdapter);
  const decoder = decoderOf(csvAdapter);

  it('probes by hint, extension and content, and refuses a lone column', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'csv' })).toMatchObject({
      ok: true,
      confidence: 0.95,
    });
    expect(detector.probe(bytesOf('x'), { fileName: 'a.CSV' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('a,b\n1,2\n3,4\n'), {})).toMatchObject({
      ok: true,
      confidence: 0.7,
    });
    expect(detector.probe(bytesOf('a,b\n1,2,3\n'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('single\ncolumn\n'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('a,"unclosed\n1,2\n'), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'signature-mismatch' },
    });
    expect(detector.probe(bytesOf('\n\n'), {})).toMatchObject({ ok: false });
  });

  it('decodes a header chunk and one chunk per row with cells', () => {
    const outcome = decoder.decode(blobOf('id,name\n1,Ada\n2,"Grace, Hopper"\n'), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['header', 'row-2', 'row-3']);
    expect(outcome.chunks[0]?.labels).toEqual({ role: 'header' });
    expect(outcome.chunks[1]?.cells).toEqual({ id: '1', name: 'Ada' });
    expect(outcome.chunks[2]?.cells).toEqual({ id: '2', name: 'Grace, Hopper' });
    expect(outcome.chunks[2]?.text).toBe('2,"Grace, Hopper"');
    expect(outcome.chunks[2]?.span).toEqual({ start: 14, end: 31 });
  });

  it('unescapes doubled quotes and names unnamed columns by position', () => {
    const outcome = decoder.decode(blobOf('"a","",c\n"say ""hi""",2,3\n'), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks[1]?.cells).toEqual({ a: 'say "hi"', 'column-2': '2', c: '3' });
  });

  it('refuses an unclosed quote in the header and in a data row', () => {
    const header = decoder.decode(blobOf('"a,b\n1,2\n'), ctx);
    expect(header.chunks).toEqual([]);
    expect(header.refusals[0]).toMatchObject({ reason: 'decode-failed' });
    expect(header.refusals[0]?.detail).toContain('line 1: unclosed quote in header');

    const row = decoder.decode(blobOf('a,b\n1,2\n"x,y\n'), ctx);
    expect(row.chunks.map((chunk) => chunk.id)).toEqual(['header', 'row-2']);
    expect(row.refusals).toEqual([{ reason: 'decode-failed', detail: 'line 3: unclosed quote' }]);
  });

  it('refuses a row whose field count differs from the header, without padding it', () => {
    const outcome = decoder.decode(blobOf('a,b\n1,2\n3\n4,5,6\n7,8\n'), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['header', 'row-2', 'row-5']);
    expect(outcome.refusals.map((refusal) => refusal.detail)).toEqual([
      'line 3: expected 2 fields, found 1',
      'line 4: expected 2 fields, found 3',
    ]);
  });

  it('skips blank lines and refuses an empty source', () => {
    const outcome = decoder.decode(blobOf('a,b\n\n1,2\n\n'), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['header', 'row-3']);
    const empty = decoder.decode(blobOf('\n \n'), ctx);
    expect(empty.chunks).toEqual([]);
    expect(empty.refusals).toEqual([{ reason: 'empty', detail: 'csv source has no rows' }]);
  });
});

describe('jsonl adapter', () => {
  const detector = detectorOf(jsonlAdapter);
  const decoder = decoderOf(jsonlAdapter);

  it('probes by hint, extension and content, and refuses non-objects', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'ndjson' })).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('x'), { fileName: 'a.ndjson' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('{"a":1}\n{"b":2}\n'), {})).toMatchObject({
      ok: true,
      confidence: 0.7,
    });
    expect(detector.probe(bytesOf('[1,2]\n'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('not json\n'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('   \n'), {})).toMatchObject({ ok: false });
  });

  it('decodes one row per object with scalar cells and JSON text for nested values', () => {
    const outcome = decoder.decode(
      blobOf('{"id":1,"name":"ada","ok":true,"none":null,"tags":["a"],"meta":{"x":1}}\n'),
      ctx,
    );
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toHaveLength(1);
    expect(outcome.chunks[0]?.cells).toEqual({
      id: '1',
      name: 'ada',
      ok: 'true',
      none: '',
      tags: '["a"]',
      meta: '{"x":1}',
    });
  });

  it('refuses invalid JSON and non-object lines by line number', () => {
    const outcome = decoder.decode(blobOf('{"a":1}\n{bad}\n[1]\n"text"\n{"a":2}\n'), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['row-1', 'row-5']);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'line 2: not valid JSON' },
      { reason: 'decode-failed', detail: 'line 3: not a JSON object' },
      { reason: 'decode-failed', detail: 'line 4: not a JSON object' },
    ]);
  });

  it('refuses an empty source', () => {
    const outcome = decoder.decode(blobOf('\n\n'), ctx);
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([{ reason: 'empty', detail: 'jsonl source has no records' }]);
  });
});

describe('transcript adapter', () => {
  const detector = detectorOf(transcriptAdapter);
  const decoder = decoderOf(transcriptAdapter);

  it('probes by hint, extension and content, and refuses other text', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'transcript' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('x'), { fileName: 'a.chat.txt' })).toMatchObject({ ok: true });
    expect(detector.probe(bytesOf('User: hi\nAssistant: hello\n'), {})).toMatchObject({
      ok: true,
      confidence: 0.75,
    });
    expect(detector.probe(bytesOf('User: hi\nplain line\n'), {})).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf(' \n'), {})).toMatchObject({ ok: false });
  });

  it('decodes one turn per line with the role as a label', () => {
    const outcome = decoder.decode(blobOf('User: hi\nAssistant: hello\n'), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks).toEqual([
      {
        id: 'turn-1',
        kind: 'turn',
        span: { start: 0, end: 8 },
        text: 'User: hi',
        labels: { role: 'user' },
      },
      {
        id: 'turn-2',
        kind: 'turn',
        span: { start: 9, end: 25 },
        text: 'Assistant: hello',
        labels: { role: 'assistant' },
      },
    ]);
  });

  it('refuses a line outside the role vocabulary and numbers the turns kept', () => {
    const outcome = decoder.decode(blobOf('user: hi\nnot a turn\nassistant: hello\n'), ctx);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual(['turn-1', 'turn-2']);
    expect(outcome.refusals).toEqual([
      { reason: 'decode-failed', detail: 'line 2: not a transcript turn' },
    ]);
  });

  it('refuses an empty source', () => {
    const outcome = decoder.decode(blobOf('\n \n'), ctx);
    expect(outcome.chunks).toEqual([]);
    expect(outcome.refusals).toEqual([
      { reason: 'empty', detail: 'transcript source has no turns' },
    ]);
  });
});
