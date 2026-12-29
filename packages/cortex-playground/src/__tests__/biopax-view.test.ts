/**
 * The BioPAX views: the closed summary tree, the escaped page with readable entities, classes,
 * levels and property rows, and its refuse-to-print rule when a hand-built reading cannot pass
 * the component catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { biopaxComponent, biopaxOf, renderBiopaxPage } from '../index.js';
import type { BiopaxReading } from '../index.js';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<BiopaxReading, { ok: true }>;

function readingOf(
  chunks: readonly NormalisedChunk[],
  fileName = 'pathway.biopax.owl',
): AcceptedReading {
  const projection = biopaxOf(chunks);
  return {
    ok: true,
    fileName,
    formatId: 'biopax',
    ...projection,
    refusals: [],
  };
}

const FULL = readingOf([
  chunk({
    biopaxElement: 'entity',
    biopaxClass: 'Protein, ProteinReference',
    biopaxIri: 'https://example.org/p',
    biopaxLevel: '3',
    displayName: 'Alpha@en',
    entityReference: 'https://example.org/r',
  }),
  chunk({
    biopaxElement: 'entity',
    biopaxClass: 'BiochemicalReaction',
    biopaxIri: 'https://example.org/reaction',
    biopaxLevel: '2',
    left: 'https://example.org/a, https://example.org/b',
  }),
]);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('biopaxComponent', () => {
  it('summarises the format, levels, counts and badges', () => {
    const tree = biopaxComponent(FULL);
    expect(tree).toEqual({
      kind: 'panel',
      props: { title: 'BioPAX pathway' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'biopax' } },
        { kind: 'metric', props: { label: 'entities', value: '2' } },
        { kind: 'metric', props: { label: 'classes', value: '3' } },
        { kind: 'metric', props: { label: 'level 2', value: '1' } },
        { kind: 'metric', props: { label: 'level 3', value: '1' } },
        { kind: 'metric', props: { label: 'properties', value: '3' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: '2 entities', tone: 'product' } },
        { kind: 'badge', props: { text: 'level 2', tone: 'product' } },
        { kind: 'badge', props: { text: 'level 3', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an empty reading and refused or partially refused readings', () => {
    expect(
      biopaxComponent(readingOf([], 'none.biopax.owl')).children?.map((child) => child.props),
    ).toEqual([
      { label: 'format', value: 'biopax' },
      { label: 'entities', value: '0' },
      { label: 'classes', value: '0' },
      { label: 'level 2', value: '0' },
      { label: 'level 3', value: '0' },
      { label: 'properties', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no entities', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);

    const refused = biopaxComponent({
      ok: false,
      fileName: 'bad.biopax.owl',
      refusals: [{ reason: 'decode-failed', detail: 'biopax: bad xml' }],
    });
    expect(refused.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);

    const partial = biopaxComponent({
      ...FULL,
      otherChunks: 3,
      refusals: [{ reason: 'decode-failed', detail: 'biopax: bad' }],
    });
    expect(partial.children?.at(-1)?.props).toEqual({
      text: 'refused: decode-failed',
      tone: 'gap',
    });
    expect(
      partial.children?.find((child) => child.props?.['label'] === 'other chunks')?.props,
    ).toEqual({ label: 'other chunks', value: '3' });
  });
});

describe('renderBiopaxPage', () => {
  it('prints the summary and one card per entity with readable fields', () => {
    const html = renderBiopaxPage(FULL);
    expect(html).toContain('<h1>BioPAX pathway</h1>');
    expect(html).toContain('<p class="pg-file">pathway.biopax.owl</p>');
    expect(html).toContain('<h2>Entities</h2>');
    expect(html).toContain(
      '<h3 class="pg-biopax-title">Entity 1 <span class="pg-kind">level 3</span></h3>',
    );
    expect(html).toContain('<dt>IRI</dt><dd><code>https://example.org/p</code></dd>');
    expect(html).toContain(
      '<dt>classes</dt><dd><code>Protein</code>, <code>ProteinReference</code></dd>',
    );
    expect(html).toContain('<dt>displayName</dt><dd>Alpha@en</dd>');
    expect(html).toContain('<dt>entityReference</dt><dd>https://example.org/r</dd>');
    expect(html).toContain(
      '<h3 class="pg-biopax-title">Entity 2 <span class="pg-kind">level 2</span></h3>',
    );
    expect(html).toContain('<dt>left</dt><dd>https://example.org/a, https://example.org/b</dd>');
    expect(html).not.toContain('<script');
  });

  it('shows the empty state for a reading without entities', () => {
    const empty = renderBiopaxPage(readingOf([], 'none.biopax.owl'));
    expect(empty).toContain('No BioPAX entity was decoded.');
    expect(empty).not.toContain('<h2>Entities</h2>');
    expect(empty).not.toContain('<section class="pg-biopax-card">');
  });

  it('shows refused uploads and remaining refusals', () => {
    const refused = renderBiopaxPage({
      ok: false,
      fileName: 'bad.biopax.owl',
      refusals: [{ reason: 'decode-failed', detail: 'biopax: bad xml' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain('<li class="pg-refusal">decode-failed: biopax: bad xml</li>');

    const partial = renderBiopaxPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'biopax: bad' }],
    });
    expect(partial).toContain('<h2>Entities</h2>');
    expect(partial).toContain('<li class="pg-refusal">decode-failed: biopax: bad</li>');
  });

  it('escapes markup in every file, IRI, class, property and refusal field', () => {
    const markup = [
      'file<1>.biopax.owl',
      'https://example.org/p<2>',
      'Protein<3>',
      'display<4>',
      'value<5>',
      'detail<6>',
    ];
    const html = renderBiopaxPage({
      ...readingOf(
        [
          chunk({
            biopaxElement: 'entity',
            biopaxClass: markup[2]!,
            biopaxIri: markup[1]!,
            biopaxLevel: '3',
            [markup[3]!]: markup[4]!,
          }),
        ],
        markup[0]!,
      ),
      refusals: [{ reason: 'decode-failed', detail: markup[5]! }],
    });
    for (let index = 1; index <= 6; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('file&lt;1&gt;.biopax.owl');
    expect(html).toContain('https://example.org/p&lt;2&gt;');
    expect(html).toContain('<code>Protein&lt;3&gt;</code>');
    expect(html).toContain('<dt>display&lt;4&gt;</dt><dd>value&lt;5&gt;</dd>');
    expect(html).toContain('detail&lt;6&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: BiopaxReading = { ...FULL, formatId: 'bad<x>' };
    expect(errorOf(() => renderBiopaxPage(unsafe))).toBe(
      'portal refused the biopax view: root.children[0].props.value',
    );
  });
});
