/**
 * Wikitext readings: the label projection over decoder chunks, every malformed label and
 * construct shape it refuses by name, and the end-to-end reading of a wikitext upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { readWikitext, wikitextOf } from '../index.js';

function chunk(id: string, labels?: Record<string, string>): NormalisedChunk {
  return {
    id,
    kind: 'symbol',
    span: { start: 0, end: 1 },
    text: 'x',
    ...(labels === undefined ? {} : { labels }),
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

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function link(extra: Record<string, string | undefined> = {}): NormalisedChunk {
  const labels: Record<string, string> = {};
  const base: Record<string, string | undefined> = {
    wikitextElement: 'link',
    wikitextLinkKind: 'internal',
    wikitextTarget: 'Beta',
    ...extra,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return chunk('link-1', labels);
}

function template(extra: Record<string, string | undefined> = {}): NormalisedChunk {
  const labels: Record<string, string> = {};
  const base: Record<string, string | undefined> = {
    wikitextElement: 'template',
    wikitextTemplate: 'cite',
    wikitextArguments: '[]',
    wikitextArgumentCount: '0',
    ...extra,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return chunk('template-1', labels);
}

function table(extra: Record<string, string | undefined> = {}): NormalisedChunk {
  const labels: Record<string, string> = {};
  const base: Record<string, string | undefined> = {
    wikitextElement: 'table',
    wikitextRows: '1',
    wikitextCells: '2',
    ...extra,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) labels[key] = value;
  }
  return chunk('table-1', labels);
}

describe('wikitextOf', () => {
  it('projects sections, links, templates, tables and foreign chunks', () => {
    const projection = wikitextOf([
      chunk('plain'),
      chunk('empty-labels', {}),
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
        wikitextLabel: '',
      }),
      chunk('template-1', {
        wikitextElement: 'template',
        wikitextTemplate: 'cite',
        wikitextArguments: JSON.stringify([{ value: 'a' }, { key: 'k', value: '' }]),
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
      chunk('table-2', { wikitextElement: 'table', wikitextRows: '0', wikitextCells: '0' }),
    ]);
    expect(projection).toEqual({
      otherChunks: 2,
      sections: [
        { kind: 'preamble', ordinal: 0 },
        { kind: 'heading', ordinal: 1, heading: 'Alpha', level: 2 },
      ],
      links: [
        { ordinal: 1, kind: 'internal', target: 'Beta', label: 'b', fragment: 'sec' },
        { ordinal: 2, kind: 'external', target: 'https://example.org', label: '' },
      ],
      templates: [
        { ordinal: 1, name: 'cite', arguments: [{ value: 'a' }, { key: 'k', value: '' }] },
        { ordinal: 2, name: 'stub', arguments: [] },
      ],
      tables: [
        { ordinal: 1, rows: 2, cells: 3, caption: 'Cap' },
        { ordinal: 2, rows: 0, cells: 0 },
      ],
    });
    expect(wikitextOf([])).toEqual({
      sections: [],
      links: [],
      templates: [],
      tables: [],
      otherChunks: 0,
    });
  });

  it('refuses malformed sections by name', () => {
    expect(errorOf(() => wikitextOf([chunk('preamble', { region: 'body' })]))).toBe(
      'wikitextOf received a malformed preamble section',
    );
    expect(
      errorOf(() => wikitextOf([chunk('preamble', { region: 'preamble', heading: 'A' })])),
    ).toBe('wikitextOf received a malformed preamble section');
    expect(errorOf(() => wikitextOf([chunk('preamble', { region: 'preamble', level: '2' })]))).toBe(
      'wikitextOf received a malformed preamble section',
    );
    expect(errorOf(() => wikitextOf([chunk('section-1', { region: 'preamble' })]))).toBe(
      'wikitextOf received a malformed preamble section',
    );
    expect(errorOf(() => wikitextOf([chunk('section-1', { level: '2' })]))).toBe(
      'wikitextOf received a malformed heading section',
    );
    expect(errorOf(() => wikitextOf([chunk('section-1', { heading: 'A' })]))).toBe(
      'wikitextOf received a malformed heading section',
    );
    expect(errorOf(() => wikitextOf([chunk('section-1', { heading: 'A', level: '7' })]))).toBe(
      'wikitextOf received a malformed section level',
    );
    expect(errorOf(() => wikitextOf([chunk('chapter-1', { heading: 'A', level: '2' })]))).toBe(
      'wikitextOf received a malformed section id',
    );
    expect(errorOf(() => wikitextOf([chunk('section-1', { heading: ' ', level: '2' })]))).toBe(
      'wikitextOf received a malformed heading',
    );
  });

  it('refuses unknown elements and malformed links', () => {
    expect(errorOf(() => wikitextOf([chunk('x', { wikitextElement: 'gallery' })]))).toBe(
      'wikitextOf received unknown wikitextElement "gallery"',
    );
    expect(
      errorOf(() =>
        wikitextOf([chunk('link-1', { wikitextElement: 'link', wikitextLinkKind: 'internal' })]),
      ),
    ).toBe('wikitextOf received a malformed wikitextTarget');
    expect(
      errorOf(() =>
        wikitextOf([
          chunk('link-1', {
            wikitextElement: 'link',
            wikitextLinkKind: 'internal',
            wikitextTarget: 5 as unknown as string,
          }),
        ]),
      ),
    ).toBe('wikitextOf received a malformed wikitextTarget');
    expect(errorOf(() => wikitextOf([link({ wikitextLinkKind: undefined })]))).toBe(
      'wikitextOf received a link with an unknown wikitextLinkKind',
    );
    expect(errorOf(() => wikitextOf([link({ wikitextLinkKind: 'anchor' })]))).toBe(
      'wikitextOf received a link with an unknown wikitextLinkKind',
    );
    expect(
      errorOf(() =>
        wikitextOf([
          chunk('link-1', {
            wikitextElement: 'link',
            wikitextLinkKind: 'internal',
            wikitextTarget: 'Beta',
            wikitextLabel: 5 as unknown as string,
          }),
        ]),
      ),
    ).toBe('wikitextOf received a malformed wikitextLabel');
    expect(
      errorOf(() =>
        wikitextOf([
          chunk('link-1', {
            wikitextElement: 'link',
            wikitextLinkKind: 'internal',
            wikitextTarget: 'Beta',
            wikitextFragment: 5 as unknown as string,
          }),
        ]),
      ),
    ).toBe('wikitextOf received a malformed wikitextFragment');
    expect(
      errorOf(() =>
        wikitextOf([
          chunk('link-0', {
            wikitextElement: 'link',
            wikitextLinkKind: 'internal',
            wikitextTarget: 'Beta',
          }),
        ]),
      ),
    ).toBe('wikitextOf received a malformed link id');
  });

  it('refuses malformed templates, argument lists and counts', () => {
    expect(errorOf(() => wikitextOf([template({ wikitextTemplate: undefined })]))).toBe(
      'wikitextOf received a malformed wikitextTemplate',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextTemplate: ' ' })]))).toBe(
      'wikitextOf received a malformed wikitextTemplate',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArguments: undefined })]))).toBe(
      'wikitextOf needs every construct to carry a non-blank wikitextArguments',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArguments: ' ' })]))).toBe(
      'wikitextOf needs every construct to carry a non-blank wikitextArguments',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArguments: '{' })]))).toBe(
      'wikitextOf received a malformed wikitextArguments',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArguments: '{}' })]))).toBe(
      'wikitextOf received a malformed wikitextArguments',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArgumentCount: 'x' })]))).toBe(
      'wikitextOf received a malformed wikitextArgumentCount',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArgumentCount: '01' })]))).toBe(
      'wikitextOf received a malformed wikitextArgumentCount',
    );
    expect(errorOf(() => wikitextOf([template({ wikitextArgumentCount: '1' })]))).toBe(
      'wikitextOf received a wikitextArgumentCount that disagrees with wikitextArguments',
    );
    expect(
      errorOf(() =>
        wikitextOf([template({ wikitextArguments: '[5]', wikitextArgumentCount: '1' })]),
      ),
    ).toBe('wikitextOf received a malformed argument');
    expect(
      errorOf(() =>
        wikitextOf([template({ wikitextArguments: '[[]]', wikitextArgumentCount: '1' })]),
      ),
    ).toBe('wikitextOf received a malformed argument');
    expect(
      errorOf(() =>
        wikitextOf([
          template({
            wikitextArguments: '[{"value":"a","x":"b"}]',
            wikitextArgumentCount: '1',
          }),
        ]),
      ),
    ).toBe('wikitextOf received a malformed argument');
    expect(
      errorOf(() =>
        wikitextOf([template({ wikitextArguments: '[{"key":"k"}]', wikitextArgumentCount: '1' })]),
      ),
    ).toBe('wikitextOf received a malformed argument');
    expect(
      errorOf(() =>
        wikitextOf([template({ wikitextArguments: '[{"value":5}]', wikitextArgumentCount: '1' })]),
      ),
    ).toBe('wikitextOf received a malformed argument');
    expect(
      errorOf(() =>
        wikitextOf([
          template({
            wikitextArguments: '[{"key":" ","value":"a"}]',
            wikitextArgumentCount: '1',
          }),
        ]),
      ),
    ).toBe('wikitextOf received a malformed argument');
    const badId = template();
    expect(errorOf(() => wikitextOf([{ ...badId, id: 'template-0' }]))).toBe(
      'wikitextOf received a malformed template id',
    );
  });

  it('refuses malformed tables and duplicate ordinals', () => {
    expect(errorOf(() => wikitextOf([table({ wikitextRows: undefined })]))).toBe(
      'wikitextOf received a malformed wikitextRows',
    );
    expect(errorOf(() => wikitextOf([table({ wikitextRows: '-1' })]))).toBe(
      'wikitextOf received a malformed wikitextRows',
    );
    expect(errorOf(() => wikitextOf([table({ wikitextCells: undefined })]))).toBe(
      'wikitextOf received a malformed wikitextCells',
    );
    expect(errorOf(() => wikitextOf([table({ wikitextCells: 'x' })]))).toBe(
      'wikitextOf received a malformed wikitextCells',
    );
    expect(errorOf(() => wikitextOf([table({ wikitextCaption: ' ' })]))).toBe(
      'wikitextOf received a malformed wikitextCaption',
    );
    const badTable = table();
    expect(errorOf(() => wikitextOf([{ ...badTable, id: 'table-0' }]))).toBe(
      'wikitextOf received a malformed table id',
    );
    expect(errorOf(() => wikitextOf([link(), link()]))).toBe(
      'wikitextOf received duplicate link ordinal "1"',
    );
    expect(errorOf(() => wikitextOf([template(), template()]))).toBe(
      'wikitextOf received duplicate template ordinal "1"',
    );
    expect(errorOf(() => wikitextOf([table(), table()]))).toBe(
      'wikitextOf received duplicate table ordinal "1"',
    );
  });
});

describe('readWikitext', () => {
  it('reads a wikitext upload into sections, links, templates and tables', async () => {
    const reading = await readWikitext(
      'page.wiki',
      bytesOf(
        'Lead [[Home]].\n== Alpha ==\nSee [[Beta|b]] and {{cite|k=v}}.\n{| class="wikitable"\n|+ Cap\n|-\n! h\n| c\n|}\n',
      ),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.fileName).toBe('page.wiki');
    expect(reading.formatId).toBe('wikitext');
    expect(reading.sections.map((section) => section.kind)).toEqual(['preamble', 'heading']);
    expect(reading.links).toHaveLength(2);
    expect(reading.templates).toHaveLength(1);
    expect(reading.tables).toHaveLength(1);
    expect(reading.otherChunks).toBe(0);
    expect(reading.refusals).toEqual([]);
  });

  it('keeps decoder refusals for an empty or unparsable upload', async () => {
    const empty = await readWikitext('empty.wiki', bytesOf('   '));
    expect(empty.ok).toBe(false);
    expect(empty.refusals[0]?.reason).toBe('empty');

    const prose = await readWikitext('prose.wiki', bytesOf('just prose without structure'));
    expect(prose.ok).toBe(true);
    if (prose.ok) expect(prose.sections).toEqual([{ kind: 'preamble', ordinal: 0 }]);
  });

  it('rejects a blank file name like the other structured readers', async () => {
    await expect(readWikitext(' ', bytesOf('x'))).rejects.toThrow(
      'readWikitext needs a non-blank file name',
    );
  });
});
