/**
 * The wikitext views: the closed summary tree, the escaped page with section, link, template and
 * table cards, and its refuse-to-print rule when a hand-built reading cannot pass the component
 * catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { renderWikitextPage, wikitextComponent, wikitextOf } from '../index.js';
import type { WikitextReading } from '../index.js';

function chunk(id: string, labels: Record<string, string>): NormalisedChunk {
  return { id, kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<WikitextReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[], fileName = 'page.wiki'): AcceptedReading {
  const projection = wikitextOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'wikitext',
    ...projection,
    refusals: [],
  };
}

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

const FULL_CHUNKS = [
  chunk('preamble', { region: 'preamble' }),
  chunk('section-1', { heading: 'Alpha', level: '2' }),
  chunk('link-1', {
    wikitextElement: 'link',
    wikitextLinkKind: 'internal',
    wikitextTarget: 'Beta',
    wikitextLabel: 'b',
    wikitextFragment: 'sec',
  }),
  chunk('link-2', {
    wikitextElement: 'link',
    wikitextLinkKind: 'external',
    wikitextTarget: 'https://example.org',
  }),
  chunk('template-1', {
    wikitextElement: 'template',
    wikitextTemplate: 'cite',
    wikitextArguments: JSON.stringify([{ value: 'a' }, { key: 'k', value: 'v' }]),
    wikitextArgumentCount: '2',
  }),
  chunk('template-2', {
    wikitextElement: 'template',
    wikitextTemplate: 'stub',
    wikitextArguments: '[]',
    wikitextArgumentCount: '0',
  }),
  chunk('table-1', {
    wikitextElement: 'table',
    wikitextRows: '2',
    wikitextCells: '3',
    wikitextCaption: 'Cap',
  }),
  chunk('table-2', { wikitextElement: 'table', wikitextRows: '1', wikitextCells: '1' }),
];

const FULL = readingOf(FULL_CHUNKS);

describe('wikitextComponent', () => {
  it('summarises the format, counts and element-kind badges', () => {
    const tree = wikitextComponent(FULL);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'Wikitext' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'wikitext' } },
        { kind: 'metric', props: { label: 'sections', value: '2' } },
        { kind: 'metric', props: { label: 'links', value: '2' } },
        { kind: 'metric', props: { label: 'templates', value: '2' } },
        { kind: 'metric', props: { label: 'tables', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: '2 links', tone: 'product' } },
        { kind: 'badge', props: { text: '2 templates', tone: 'product' } },
        { kind: 'badge', props: { text: '2 tables', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading and refused or partially refused readings', () => {
    expect(
      wikitextComponent(
        readingOf([chunk('preamble', { region: 'preamble' })], 'none.wiki'),
      ).children?.map((child) => child.props),
    ).toEqual([
      { label: 'format', value: 'wikitext' },
      { label: 'sections', value: '1' },
      { label: 'links', value: '0' },
      { label: 'templates', value: '0' },
      { label: 'tables', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no elements', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = wikitextComponent({
      ok: false,
      fileName: 'bad.wiki',
      refusals: [{ reason: 'decode-failed', detail: 'wikitext: unclosed template' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = wikitextComponent({
      ...FULL,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'wikitext: bad' }],
    });
    expect(partial.children?.at(-1)?.props).toEqual({
      text: 'refused: decode-failed',
      tone: 'gap',
    });
    expect(
      partial.children?.find((child) => child.props?.['label'] === 'other chunks')?.props,
    ).toEqual({ label: 'other chunks', value: '3' });
  });

  it('shows only the element badges that are present', () => {
    const onlyLinks = wikitextComponent(
      readingOf([
        chunk('link-1', {
          wikitextElement: 'link',
          wikitextLinkKind: 'internal',
          wikitextTarget: 'Beta',
        }),
      ]),
    );
    expect(onlyLinks.children?.map((child) => child.props?.['text'])).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '1 links',
      'no refusals',
    ]);

    const tablesOnly = wikitextComponent(
      readingOf([
        chunk('table-1', {
          wikitextElement: 'table',
          wikitextRows: '1',
          wikitextCells: '2',
        }),
      ]),
    );
    expect(
      tablesOnly.children
        ?.filter((child) => child.kind === 'badge')
        .map((child) => child.props?.['text']),
    ).toEqual(['1 tables', 'no refusals']);
  });
});

describe('renderWikitextPage', () => {
  it('prints the summary, sections, links, templates and tables', () => {
    const html = renderWikitextPage(FULL);
    expect(html).toContain('<h1>Wikitext page</h1>');
    expect(html).toContain('<p class="pg-file">page.wiki</p>');
    expect(html).toContain('<h2>Sections</h2>');
    expect(html).toContain('<h3 class="pg-wikitext-title">Preamble</h3>');
    expect(html).toContain(
      '<h3 class="pg-wikitext-title">Section 1 <span class="pg-kind">level 2</span></h3>',
    );
    expect(html).toContain('<dt>heading</dt><dd><code>Alpha</code></dd>');
    expect(html).toContain('<h2>Links</h2>');
    expect(html).toContain('<span class="pg-wikitext-meta">#1 internal</span> <code>Beta</code>');
    expect(html).toContain(' label <code>b</code> fragment <code>sec</code>');
    expect(html).toContain(
      '<span class="pg-wikitext-meta">#2 external</span> <code>https://example.org</code></li>',
    );
    expect(html).toContain('<h2>Templates</h2>');
    expect(html).toContain(
      '<h3 class="pg-wikitext-title">Template 1 <span class="pg-kind">cite</span></h3>',
    );
    expect(html).toContain('<li><code>a</code></li>');
    expect(html).toContain('<li><code>k</code> = <code>v</code></li>');
    expect(html).toContain('No arguments.');
    expect(html).toContain('<h2>Tables</h2>');
    expect(html).toContain('2 rows · 3 cells</span> caption <code>Cap</code>');
    expect(html).toContain('1 rows · 1 cells</span></li>');
    expect(html).not.toContain('<script');
  });

  it('shows the empty state for a reading without sections and omits absent lists', () => {
    const empty = renderWikitextPage(readingOf([], 'none.wiki'));
    expect(empty).toContain('No Wikitext section was decoded.');
    expect(empty).not.toContain('<h2>Sections</h2>');
    expect(empty).not.toContain('<h2>Links</h2>');
    expect(empty).not.toContain('<h2>Templates</h2>');
    expect(empty).not.toContain('<h2>Tables</h2>');
  });

  it('shows refused uploads and remaining refusals', () => {
    const refused = renderWikitextPage({
      ok: false,
      fileName: 'bad.wiki',
      refusals: [{ reason: 'decode-failed', detail: 'wikitext: unclosed template' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">decode-failed: wikitext: unclosed template</li>',
    );

    const partial = renderWikitextPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'wikitext: bad' }],
    });
    expect(partial).toContain('<h2>Sections</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: wikitext: bad</li>');
  });

  it('escapes markup in every file, section, link, template, table and refusal field', () => {
    const markup = [
      'file<1>.wiki',
      'Heading<2>',
      'Target<3>',
      'label<4>',
      'frag<5>',
      'Template<6>',
      'key<7>',
      'value<8>',
      'Caption<9>',
      'detail<10>',
    ];
    const html = renderWikitextPage({
      ...readingOf(
        [
          chunk('section-1', { heading: markup[1]!, level: '3' }),
          chunk('link-1', {
            wikitextElement: 'link',
            wikitextLinkKind: 'internal',
            wikitextTarget: markup[2]!,
            wikitextLabel: markup[3]!,
            wikitextFragment: markup[4]!,
          }),
          chunk('template-1', {
            wikitextElement: 'template',
            wikitextTemplate: markup[5]!,
            wikitextArguments: JSON.stringify([{ key: markup[6]!, value: markup[7]! }]),
            wikitextArgumentCount: '1',
          }),
          chunk('table-1', {
            wikitextElement: 'table',
            wikitextRows: '1',
            wikitextCells: '1',
            wikitextCaption: markup[8]!,
          }),
        ],
        markup[0]!,
      ),
      refusals: [{ reason: 'decode-failed', detail: markup[9]! }],
    });
    for (let index = 1; index <= 10; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.wiki');
    expect(html).toContain('<code>Heading&lt;2&gt;</code>');
    expect(html).toContain('<code>Target&lt;3&gt;</code>');
    expect(html).toContain('label <code>label&lt;4&gt;</code>');
    expect(html).toContain('fragment <code>frag&lt;5&gt;</code>');
    expect(html).toContain('<span class="pg-kind">Template&lt;6&gt;</span>');
    expect(html).toContain('<code>key&lt;7&gt;</code> = <code>value&lt;8&gt;</code>');
    expect(html).toContain('caption <code>Caption&lt;9&gt;</code>');
    expect(html).toContain('detail&lt;10&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: WikitextReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderWikitextPage(unsafe))).toBe(
      'portal refused the wikitext view: root.children[0].props.value',
    );
  });
});
