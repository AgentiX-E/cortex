/**
 * Wikitext reader and adapter: heading-delimited sections, internal and external links, template
 * invocations, tables and list counts, code-point anchoring, comment and literal-tag masking,
 * named refusals, chunk labels and detection by hint or content.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { looksLikeWikitext, readWikitext, type WikitextRead } from '../text/wikitext.js';
import { wikitextAdapter } from '../adapters/text/wikitext.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'https://example.org/page.wiki'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});

function entry() {
  if (wikitextAdapter.detector === undefined || wikitextAdapter.decoder === undefined) {
    throw new Error('wikitext adapter fixture is incomplete');
  }
  return { detector: wikitextAdapter.detector, decoder: wikitextAdapter.decoder };
}

const { detector, decoder } = entry();
const ctx = { sourceHash: 'h', graph: 'g' };
const decode = (text: string, uri?: string) => decoder.decode(blobOf(text, uri), ctx);

type Document = Extract<WikitextRead, { status: 'document' }>;
function documentOf(text: string): Document {
  const read = readWikitext(text);
  if (read.status !== 'document') throw new Error('expected a document');
  return read;
}
const spanText = (text: string, span: { start: number; end: number } | undefined): string =>
  span === undefined ? '' : sliceCodePoints(text, span.start, span.end);

describe('readWikitext: sections and headings', () => {
  it('splits a page into a preamble and heading sections and counts list items', () => {
    const text = 'Lead\n\n== One ==\nBody\n\n=== Two ===\n* item\n# num\n: def\n; term\n';
    const read = documentOf(text);
    expect(
      read.sections.map((section) => [section.ordinal, section.heading, section.level]),
    ).toEqual([
      [0, undefined, undefined],
      [1, 'One', 2],
      [2, 'Two', 3],
    ]);
    expect(spanText(text, read.sections[0]?.span)).toBe('Lead');
    expect(spanText(text, read.sections[1]?.span)).toBe('== One ==\nBody');
    expect(spanText(text, read.sections[2]?.span)).toBe(
      '=== Two ===\n* item\n# num\n: def\n; term',
    );
    expect(read.listItems).toBe(4);
    expect(read.failures).toEqual([]);
  });

  it('keeps a document that starts with a heading free of a preamble', () => {
    const text = '== Only ==\nbody';
    const read = documentOf(text);
    expect(read.sections).toHaveLength(1);
    expect(read.sections[0]).toMatchObject({ ordinal: 1, heading: 'Only', level: 2 });
  });

  it('ignores comments and malformed heading lines, and trims trailing whitespace', () => {
    const text = [
      '<!-- hidden == Not a heading == -->',
      '== Real == <!-- note -->',
      '= Single = y',
      '======= Seven =======',
      '== = =',
      '== ==',
      '== Valid ==',
      '',
      'words',
    ].join('\n');
    const read = documentOf(text);
    expect(read.sections.map((section) => section.heading)).toEqual(['Real', 'Valid']);
    expect(read.sections.map((section) => section.ordinal)).toEqual([1, 2]);
    expect(spanText(text, read.sections[0]?.span).startsWith('== Real ==')).toBe(true);
    expect(spanText(text, read.sections[0]?.span).endsWith('== ==')).toBe(true);
    expect(read.listItems).toBe(0);
  });

  it('masks nowiki, pre and code content and reports unclosed literal regions', () => {
    const text =
      'before <nowiki lang="en">== fake == [[x]]</nowiki> after\n' +
      '<pre>== pre ==</pre>\n<code>[[c]]</code>\n== Real ==\n';
    const read = documentOf(text);
    expect(read.sections.map((section) => section.heading)).toEqual([undefined, 'Real']);
    expect(read.links).toEqual([]);
    expect(read.templates).toEqual([]);
    expect(read.failures).toEqual([]);

    expect(documentOf('text <!-- never closes\n== heading ==').failures).toEqual([
      'unclosed comment',
    ]);
    expect(documentOf('a <nowiki>x\nb').failures).toEqual(['unclosed nowiki']);
    expect(documentOf('<pre>x').failures).toEqual(['unclosed pre']);
    expect(documentOf('<code class="x">x').failures).toEqual(['unclosed code']);
    expect(documentOf('<nowiki attr').failures).toEqual(['unclosed nowiki']);
  });

  it('reports a blank or comment-only page as empty or structureless', () => {
    expect(readWikitext('  \n\t ')).toEqual({ status: 'empty' });
    const textOnly = documentOf('hello world');
    expect(textOnly.sections).toHaveLength(1);
    expect(textOnly.sections[0]).toMatchObject({ ordinal: 0 });
    expect(textOnly.links).toEqual([]);
    expect(readWikitext('<!-- only -->')).toEqual({
      status: 'document',
      sections: [],
      links: [],
      templates: [],
      tables: [],
      listItems: 0,
      failures: [],
    });
  });
});

describe('readWikitext: links', () => {
  it('reads internal links, fragments, labels, bracket links, angle URLs and bare URLs', () => {
    const text = [
      'See [[Page]] and [[Page|label]] and [[Other#frag|text]].',
      'Also [[#anchor]] and [[Category:Physics]] and [[Foo|]] and [[A|B|C]].',
      'Web [https://example.org/a label] and [https://example.org/b] and <http://angle.example/> and http://bare.example/x.',
      'Punct http://p.example/a. and (http://p.example/b(c)) and xhttp://no.example word http://end.example/y!',
    ].join('\n');
    const read = documentOf(text);
    expect(read.links.map((link) => [link.kind, link.target, link.label, link.fragment])).toEqual([
      ['internal', 'Page', undefined, undefined],
      ['internal', 'Page', 'label', undefined],
      ['internal', 'Other', 'text', 'frag'],
      ['internal', '', undefined, 'anchor'],
      ['internal', 'Category:Physics', undefined, undefined],
      ['internal', 'Foo', undefined, undefined],
      ['internal', 'A', 'B|C', undefined],
      ['external', 'https://example.org/a', 'label', undefined],
      ['external', 'https://example.org/b', undefined, undefined],
      ['external', 'http://angle.example/', undefined, undefined],
      ['external', 'http://bare.example/x', undefined, undefined],
      ['external', 'http://p.example/a', undefined, undefined],
      ['external', 'http://p.example/b(c)', undefined, undefined],
      ['external', 'http://end.example/y', undefined, undefined],
    ]);
    expect(read.links[0]?.ordinal).toBe(1);
    expect(spanText(text, read.links[0]?.span)).toBe('[[Page]]');
    expect(spanText(text, read.links[3]?.span)).toBe('[[#anchor]]');
    expect(spanText(text, read.links[7]?.span)).toBe('[https://example.org/a label]');
    expect(spanText(text, read.links[9]?.span)).toBe('<http://angle.example/>');
    expect(read.failures).toEqual([]);
  });

  it('refuses unclosed links and empty targets by name', () => {
    expect(documentOf('a [[missing').failures).toEqual(['unclosed link']);
    expect(documentOf('a [http://missing').failures).toEqual(['unclosed link']);
    expect(documentOf('see [[ ]] here').failures).toEqual(['empty link target']);
    expect(documentOf('see [[]] here').failures).toEqual(['empty link target']);
    expect(documentOf('[[|label]]').failures).toEqual(['empty link target']);
  });

  it('reads a bare URL at the start of the document', () => {
    const read = documentOf('http://start.example/');
    expect(read.links.map((link) => [link.kind, link.target, link.span.start])).toEqual([
      ['external', 'http://start.example/', 0],
    ]);
  });

  it('falls back to a bare URL for an angle link with whitespace or no closer', () => {
    const spaced = documentOf('<http://a b>');
    expect(spaced.links.map((link) => link.target)).toEqual(['http://a']);
    const open = documentOf('<http://no-close');
    expect(open.links.map((link) => link.target)).toEqual(['http://no-close']);
  });
});

describe('readWikitext: templates', () => {
  it('reads nested templates and named, positional and repeated-equals arguments', () => {
    const text =
      'Hi {{Infobox\n| name = Foo\n| pos = {{Nested|a}} \n}} and {{only}} and {{ Pair | k = v = w | x }} and {{t|[[a|b]]=c}} and {{t|{{u|x}}=c}}';
    const read = documentOf(text);
    expect(read.templates.map((template) => template.name)).toEqual([
      'Infobox',
      'Nested',
      'only',
      'Pair',
      't',
      't',
      'u',
    ]);
    expect(read.templates[0]?.args).toEqual([
      { key: 'name', value: 'Foo' },
      { key: 'pos', value: '{{Nested|a}}' },
    ]);
    expect(read.templates[1]?.args).toEqual([{ value: 'a' }]);
    expect(read.templates[2]?.args).toEqual([]);
    expect(read.templates[3]?.args).toEqual([{ key: 'k', value: 'v = w' }, { value: 'x' }]);
    expect(read.templates[4]?.args).toEqual([{ key: '[[a|b]]', value: 'c' }]);
    expect(read.templates[5]?.args).toEqual([{ key: '{{u|x}}', value: 'c' }]);
    expect(read.templates[6]?.args).toEqual([{ value: 'x' }]);
    expect(read.templates.map((template) => template.ordinal)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(read.templates[0]?.span.start).toBe(3);
    expect(read.failures).toEqual([]);
  });

  it('refuses empty template names and unclosed templates by name', () => {
    expect(documentOf('a {{ }} b').failures).toEqual(['empty template name']);
    expect(documentOf('a {{|x}} b').failures).toEqual(['empty template name']);
    expect(documentOf('a {{open').failures).toEqual(['unclosed template']);
    expect(documentOf('a {{open').templates).toEqual([]);
  });
});

describe('readWikitext: tables', () => {
  it('counts rows, cells and the first caption of a table', () => {
    const text = [
      'Before',
      '{| class="wikitable"',
      '|+ Caption here',
      '|+ Second ignored',
      '|-',
      '! Head 1 !! Head 2',
      '|-',
      '| A || B',
      '| C',
      '|}',
      'After',
    ].join('\n');
    const read = documentOf(text);
    expect(read.tables).toHaveLength(1);
    const table = read.tables[0];
    expect(table).toMatchObject({
      ordinal: 1,
      caption: 'Caption here',
      rows: 2,
      cells: 5,
    });
    expect(spanText(text, table?.span).startsWith('{| class="wikitable"')).toBe(true);
    expect(spanText(text, table?.span).endsWith('|}')).toBe(true);
    expect(read.failures).toEqual([]);
  });

  it('handles a table with an implicit row, an empty table, a blank caption and an unclosed table', () => {
    const implicit = documentOf('{|\n| only\n|}');
    expect(implicit.tables[0]).toMatchObject({ rows: 1, cells: 1 });
    expect(implicit.tables[0]?.caption).toBeUndefined();

    const empty = documentOf('{|\n|}');
    expect(empty.tables[0]).toMatchObject({ rows: 0, cells: 0 });

    const captioned = documentOf('{|\n|+   \n|+ Real\n| cell\n|}');
    expect(captioned.tables[0]?.caption).toBe('Real');

    const prose = documentOf('{|\nplain text\n| cell\n|}');
    expect(prose.tables[0]).toMatchObject({ rows: 1, cells: 1 });

    const unclosed = documentOf('{|\n| cell');
    expect(unclosed.tables).toEqual([]);
    expect(unclosed.failures).toEqual(['unclosed table']);
  });
});

describe('readWikitext: refusal order and list counting', () => {
  it('reports masking, table, template and link refusals in construction order', () => {
    expect(documentOf('== A ==\n{{t\n[[x\n{|\n| c').failures).toEqual([
      'unclosed table',
      'unclosed template',
      'unclosed link',
    ]);
    expect(documentOf('{{ }}\n[[]] ').failures).toEqual([
      'empty template name',
      'empty link target',
    ]);
  });

  it('counts only list markers at the start of an unmasked line', () => {
    const read = documentOf('* a\n## b\n: c\n; d\nplain\n * spaced\n<!--\n* hidden\n-->');
    expect(read.listItems).toBe(4);
  });
});

describe('wikitext detection and adapter', () => {
  it('recognises wikitext by content and accepts a wikitext hint', () => {
    const probe = (text: string, hint: Record<string, string> = {}) =>
      detector.probe(bytesOf(text), hint);
    expect(probe('== Heading ==\ntext')).toMatchObject({
      ok: true,
      formatId: 'wikitext',
      confidence: 0.94,
    });
    expect(probe('text', { fileName: 'page.wiki' })).toMatchObject({
      ok: true,
      formatId: 'wikitext',
      confidence: 0.97,
    });
    expect(probe('text', { formatHint: 'wikitext' })).toMatchObject({ ok: true, confidence: 0.97 });
    expect(probe('')).toMatchObject({ ok: false });
    expect(probe('plain prose only')).toMatchObject({ ok: false });
  });

  it('decides content detection from headings and MediaWiki-only structure', () => {
    expect(looksLikeWikitext('== Heading ==\ntext')).toBe(true);
    expect(looksLikeWikitext('a [[page]] and {{tpl}}')).toBe(true);
    expect(looksLikeWikitext('[[a]]\n{|\n|x\n|}')).toBe(true);
    expect(looksLikeWikitext('{{t}}\n{|\n|x\n|}')).toBe(true);
    expect(looksLikeWikitext('a [[page]] only')).toBe(false);
    expect(looksLikeWikitext('a {{tpl}} only')).toBe(false);
    expect(looksLikeWikitext('a {|\n|x\n|} only')).toBe(false);
    expect(looksLikeWikitext('')).toBe(false);
    expect(looksLikeWikitext('   ')).toBe(false);
    expect(looksLikeWikitext('<?xml version="1.0"?>\n<RuleML>== H ==</RuleML>')).toBe(false);
    expect(looksLikeWikitext('<!DOCTYPE html>\n<h1>x</h1>')).toBe(false);
    expect(looksLikeWikitext('<div>== H ==</div>')).toBe(false);
    expect(looksLikeWikitext('<br/>')).toBe(false);
    expect(looksLikeWikitext('{"a": 1}')).toBe(false);
    expect(looksLikeWikitext('[1, 2]')).toBe(false);
    expect(looksLikeWikitext('<!-- == H == -->\n[[x]]')).toBe(false);
  });

  it('decodes a page into sorted, labelled chunks with exact spans', () => {
    const page =
      '== Title ==\nSee [[Page|label]] and [https://example.org ext].\n{{Box|k=v}}\n{|\n! H\n|}';
    const outcome = decode(page);
    expect(outcome.chunks.map((chunk) => chunk.id)).toEqual([
      'section-1',
      'link-1',
      'link-2',
      'template-1',
      'table-1',
    ]);
    expect(outcome.chunks.map((chunk) => chunk.kind)).toEqual([
      'block',
      'symbol',
      'symbol',
      'symbol',
      'symbol',
    ]);
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(spanText(page, chunk.span));
    }
    expect(outcome.chunks[0]?.labels).toEqual({ heading: 'Title', level: '2' });
    expect(outcome.chunks[1]?.labels).toEqual({
      wikitextElement: 'link',
      wikitextLinkKind: 'internal',
      wikitextTarget: 'Page',
      wikitextLabel: 'label',
    });
    expect(outcome.chunks[2]?.labels).toEqual({
      wikitextElement: 'link',
      wikitextLinkKind: 'external',
      wikitextTarget: 'https://example.org',
      wikitextLabel: 'ext',
    });
    expect(outcome.chunks[3]?.labels).toEqual({
      wikitextElement: 'template',
      wikitextTemplate: 'Box',
      wikitextArguments: '[{"key":"k","value":"v"}]',
      wikitextArgumentCount: '1',
    });
    expect(outcome.chunks[4]?.labels).toEqual({
      wikitextElement: 'table',
      wikitextRows: '1',
      wikitextCells: '1',
    });
    expect(outcome.refusals).toEqual([]);
  });

  it('labels a preamble, a fragment link and a table caption', () => {
    const page = 'intro\n\n== H ==\n[[A#s]]\n{|\n|+ Cap\n| x\n|}';
    const outcome = decode(page);
    const preamble = outcome.chunks.find((chunk) => chunk.id === 'preamble');
    expect(preamble?.labels).toEqual({ region: 'preamble' });
    const link = outcome.chunks.find((chunk) => chunk.id === 'link-1');
    expect(link?.labels).toEqual({
      wikitextElement: 'link',
      wikitextLinkKind: 'internal',
      wikitextTarget: 'A',
      wikitextFragment: 's',
    });
    const table = outcome.chunks.find((chunk) => chunk.id === 'table-1');
    expect(table?.labels).toEqual({
      wikitextElement: 'table',
      wikitextRows: '1',
      wikitextCells: '1',
      wikitextCaption: 'Cap',
    });
  });

  it('maps empty sources and refused constructs to named refusals', () => {
    expect(decode('   ')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'wikitext source has no content' }],
    });
    expect(decode('<!-- hidden -->')).toEqual({
      chunks: [],
      refusals: [{ reason: 'empty', detail: 'wikitext source declares no structure' }],
    });
    const refused = decode('== A ==\n{{t\n[[x');
    expect(refused.chunks.map((chunk) => chunk.id)).toEqual(['section-1']);
    expect(refused.refusals).toEqual([
      { reason: 'decode-failed', detail: 'wikitext: unclosed template' },
      { reason: 'decode-failed', detail: 'wikitext: unclosed link' },
    ]);
  });

  it('registers as a built-in format and is selected by ingest', async () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('wikitext', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'wikitext')).toEqual({
      formatId: 'wikitext',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    expect(registry.capabilities()).toHaveLength(42);
    expect(registry.detectors().map((row) => row.id)).toContain('wikitext-detector');

    const sniffed = await ingest(
      { uri: 'upload.bin', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('== Title ==\nBody') },
    );
    expect(sniffed.ok).toBe(true);
    if (sniffed.ok) expect(sniffed.bundle.formatId).toBe('wikitext');

    const named = await ingest(
      { uri: 'page.wiki', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('*Item 1\n*Item 2') },
    );
    expect(named.ok).toBe(true);
    if (named.ok) expect(named.bundle.formatId).toBe('wikitext');
  });
});
