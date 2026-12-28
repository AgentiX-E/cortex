/**
 * The OKF concept views: the closed summary tree, the escaped page and its refuse-to-print rule
 * when a hand-built reading cannot pass the component catalogue.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { okfComponent, okfOf, renderOkfPage } from '../index.js';
import type { OkfReading } from '../index.js';

function chunk(labels: Record<string, string>): NormalisedChunk {
  return { id: 'c', kind: 'symbol', span: { start: 0, end: 1 }, text: 'x', labels };
}

type AcceptedReading = Extract<OkfReading, { ok: true }>;

function readingOf(chunks: readonly NormalisedChunk[]): AcceptedReading {
  const projection = okfOf(chunks);
  return {
    ok: true,
    fileName: 'mrr.md',
    formatId: 'okf',
    ...(projection.concept === undefined ? {} : { concept: projection.concept }),
    sources: projection.sources,
    sections: projection.sections,
    otherChunks: projection.otherChunks,
    refusals: [],
  };
}

const FULL = readingOf([
  chunk({
    okfElement: 'concept',
    okfType: 'Metric',
    trustTier: 'human-reviewed',
    title: 'Monthly recurring revenue',
    description: 'Revenue recognized in one month.',
    resource: '/metrics/mrr.md',
    tags: 'finance, revenue',
    status: 'stable',
    supersededBy: 'metrics/mrr-v2.md',
    staleAfter: '2026-12-31',
    generatedBy: 'reference_agent/gemini-2.5-pro',
    generatedAt: '2026-06-30T14:00:00Z',
    verifiedBy: 'human:jsmith@acme',
    verifiedAt: '2026-07-01T09:00:00Z',
    runtime: 'bigquery',
    parameters: 'year, month',
    computation: 'sum(net_amount)',
    executorResource: '/skills/run.md',
    executorReceipt: 'job_id, result',
    attesterResource: '/attesters/check.py',
    usageFrom: '2026-01-01',
    usageTo: '2026-06-30',
  }),
  chunk({
    okfElement: 'source',
    sourceIndex: '1',
    sourceResource: '/tables/orders.md',
    sourceId: 'orders',
    sourceTitle: 'Orders table',
    sourceAuthor: 'team:data-platform',
    sourceUsageCount: '3',
    sourceLastModified: '2026-06-15T00:00:00Z',
    sourceUsageFrom: '2026-01-01',
    sourceUsageTo: '2026-06-30',
  }),
  chunk({ okfElement: 'source', sourceIndex: '2', sourceResource: '/policies/revenue.md' }),
  chunk({ heading: 'Definition', level: '1', links: '/policies/revenue.md, /tables/orders.md' }),
]);

function errorOf(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the call was expected to throw');
}

describe('okfComponent', () => {
  it('summarises format, type, trust tier, counts and clean refusals', () => {
    expect(okfComponent(FULL)).toEqual({
      kind: 'panel',
      props: { title: 'OKF concept' },
      children: [
        { kind: 'metric', props: { label: 'format', value: 'okf' } },
        { kind: 'metric', props: { label: 'type', value: 'Metric' } },
        { kind: 'metric', props: { label: 'trust tier', value: 'human-reviewed' } },
        { kind: 'metric', props: { label: 'sources', value: '2' } },
        { kind: 'metric', props: { label: 'sections', value: '1' } },
        { kind: 'metric', props: { label: 'links', value: '2' } },
        { kind: 'metric', props: { label: 'other chunks', value: '0' } },
        { kind: 'badge', props: { text: 'human-reviewed', tone: 'product' } },
        { kind: 'badge', props: { text: 'no refusals', tone: 'product' } },
      ],
    });
  });

  it('flags an unverified concept and reports decoder refusals', () => {
    const unverified = readingOf([
      chunk({ okfElement: 'concept', okfType: 'Note', trustTier: 'unverified' }),
    ]);
    const tree = okfComponent({
      ...unverified,
      otherChunks: 2,
      refusals: [{ reason: 'decode-failed', detail: 'okf: source 1 needs a non-blank resource' }],
    });
    expect(tree.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'okf' },
      { label: 'type', value: 'Note' },
      { label: 'trust tier', value: 'unverified' },
      { label: 'sources', value: '0' },
      { label: 'sections', value: '0' },
      { label: 'links', value: '0' },
      { label: 'other chunks', value: '2' },
      { text: 'unverified trust', tone: 'gap' },
      { text: 'refused: decode-failed', tone: 'gap' },
    ]);
  });

  it('reports a reading with no concept and a refused reading', () => {
    const empty = okfComponent(readingOf([chunk({ heading: 'Body', level: '1' })]));
    expect(empty.children?.map((child) => child.props)).toEqual([
      { label: 'format', value: 'okf' },
      { label: 'type', value: 'none' },
      { label: 'trust tier', value: 'none' },
      { label: 'sources', value: '0' },
      { label: 'sections', value: '1' },
      { label: 'links', value: '0' },
      { label: 'other chunks', value: '0' },
      { text: 'no concept', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);
    const refused = okfComponent({
      ok: false,
      fileName: 'bad.md',
      refusals: [{ reason: 'empty', detail: 'okf source has no content' }],
    });
    expect(refused).toEqual({
      kind: 'panel',
      props: { title: 'OKF concept' },
      children: [
        { kind: 'badge', props: { text: 'refused', tone: 'gap' } },
        { kind: 'badge', props: { text: 'refused: empty', tone: 'gap' } },
      ],
    });
    const silent = okfComponent({ ok: false, fileName: 'bad.md', refusals: [] });
    expect(silent.children?.map((child) => child.props)).toEqual([
      { text: 'refused', tone: 'gap' },
      { text: 'no refusals', tone: 'product' },
    ]);
  });
});

describe('renderOkfPage', () => {
  it('renders the concept card, sources and sections', () => {
    const html = renderOkfPage(FULL);
    expect(html).toContain('<h1>OKF concept</h1>');
    expect(html).toContain('<p class="pg-file">mrr.md</p>');
    expect(html).toContain('class="pg-panel"');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toContain('<script');
    expect(html).toContain('<section class="pg-okf-card">');
    expect(html).toContain('<h2 class="pg-okf-title">Monthly recurring revenue</h2>');
    expect(html).toContain('<code>Metric</code>');
    expect(html).toContain('<span class="pg-kind">human-reviewed</span>');
    expect(html).toContain('<p class="pg-okf-description">Revenue recognized in one month.</p>');
    expect(html).toContain('<span class="pg-tag">finance</span>');
    expect(html).toContain('<span class="pg-tag">revenue</span>');
    expect(html).toContain('<dt>status</dt><dd>stable</dd>');
    expect(html).toContain('<dt>resource</dt><dd>/metrics/mrr.md</dd>');
    expect(html).toContain('<dt>usage window</dt><dd>2026-01-01 to 2026-06-30</dd>');
    expect(html).toContain(
      '<dt>generated</dt><dd>reference_agent/gemini-2.5-pro at 2026-06-30T14:00:00Z</dd>',
    );
    expect(html).toContain('<dt>verified</dt><dd>human:jsmith@acme at 2026-07-01T09:00:00Z</dd>');
    expect(html).toContain('<dt>stale after</dt><dd>2026-12-31</dd>');
    expect(html).toContain('<dt>superseded by</dt><dd>metrics/mrr-v2.md</dd>');
    expect(html).toContain('<dt>runtime</dt><dd>bigquery</dd>');
    expect(html).toContain('<dt>parameters</dt><dd>year, month</dd>');
    expect(html).toContain('<dt>computation</dt><dd>sum(net_amount)</dd>');
    expect(html).toContain('<dt>executor</dt><dd>/skills/run.md</dd>');
    expect(html).toContain('<dt>executor receipt</dt><dd>job_id, result</dd>');
    expect(html).toContain('<dt>attester</dt><dd>/attesters/check.py</dd>');
    expect(html).toContain(
      '<li class="pg-okf-source"><span class="pg-kind">1</span> ' +
        '<code>/tables/orders.md</code> ' +
        '<span class="pg-okf-source-detail">id orders · Orders table · team:data-platform · ' +
        'usage 3 · modified 2026-06-15T00:00:00Z · window 2026-01-01 to 2026-06-30</span></li>',
    );
    expect(html).toContain(
      '<li class="pg-okf-source"><span class="pg-kind">2</span> <code>/policies/revenue.md</code></li>',
    );
    expect(html).toContain(
      '<li class="pg-okf-section">Definition <span class="pg-kind">h1</span> ' +
        '<span class="pg-okf-links">/policies/revenue.md, /tables/orders.md</span></li>',
    );
  });

  it('prints open window ends, a preamble, the bare title and omitted lists', () => {
    const minimal = readingOf([
      chunk({
        okfElement: 'concept',
        okfType: 'Note',
        trustTier: 'machine-confirmed',
        generatedBy: 'tool:gen',
        usageFrom: '2026-01-01',
      }),
      chunk({ region: 'preamble', links: '/intro.md' }),
      chunk({ heading: 'Empty', level: '2' }),
      chunk({
        okfElement: 'source',
        sourceIndex: '1',
        sourceResource: '/s1.md',
        sourceUsageFrom: '2026-01-01',
      }),
      chunk({
        okfElement: 'source',
        sourceIndex: '2',
        sourceResource: '/s2.md',
        sourceUsageTo: '2026-06-30',
      }),
    ]);
    const html = renderOkfPage(minimal);
    expect(html).toContain('<h2 class="pg-okf-title">Note</h2>');
    expect(html).toContain('<dt>usage window</dt><dd>2026-01-01 to open</dd>');
    expect(html).toContain('<dt>generated</dt><dd>tool:gen</dd>');
    expect(html).toContain(
      '<li class="pg-okf-section">preamble <span class="pg-okf-links">/intro.md</span></li>',
    );
    expect(html).toContain('<span class="pg-okf-source-detail">window 2026-01-01 to open</span>');
    expect(html).toContain('<span class="pg-okf-source-detail">window open to 2026-06-30</span>');
    expect(html).toContain('<li class="pg-okf-section">Empty <span class="pg-kind">h2</span></li>');
    expect(html).not.toContain('pg-okf-description');
    expect(html).not.toContain('class="pg-okf-tags"');
    expect(html).not.toContain('<span class="pg-tag">');

    const onlyTo = readingOf([
      chunk({
        okfElement: 'concept',
        okfType: 'Note',
        trustTier: 'unverified',
        generatedAt: '2026-01-01',
        usageTo: '2026-06-30',
        resource: '/r.md',
      }),
    ]);
    const toHtml = renderOkfPage(onlyTo);
    expect(toHtml).toContain('<dt>usage window</dt><dd>open to 2026-06-30</dd>');
    expect(toHtml).toContain('<dt>generated</dt><dd>2026-01-01</dd>');

    const bare = readingOf([
      chunk({ okfElement: 'concept', okfType: 'Note', trustTier: 'unverified' }),
    ]);
    const bareHtml = renderOkfPage(bare);
    expect(bareHtml).not.toContain('<dl class="pg-okf-fields">');
    expect(bareHtml).not.toContain('<h3>Sections</h3>');
  });

  it('shows the empty state for a reading without a concept and refused uploads', () => {
    const empty = renderOkfPage({
      ...readingOf([chunk({ heading: 'Body', level: '1' })]),
      formatId: 'markdown',
      otherChunks: 1,
    });
    expect(empty).toContain('<h1>OKF concept</h1>');
    expect(empty).toContain('No OKF concept was decoded.');
    expect(empty).not.toContain('<section class="pg-okf-card">');

    const refused = renderOkfPage({
      ok: false,
      fileName: 'bad.md',
      refusals: [{ reason: 'empty', detail: 'okf source has no <content>' }],
    });
    expect(refused).toContain('The file did not decode.');
    expect(refused).toContain(
      '<li class="pg-refusal">empty: okf source has no &lt;content&gt;</li>',
    );

    const partial = renderOkfPage({
      ...FULL,
      refusals: [{ reason: 'decode-failed', detail: 'okf: source 3 needs a non-blank resource' }],
    });
    expect(partial).toContain('<section class="pg-okf-card">');
    expect(partial).toContain(
      '<li class="pg-refusal">decode-failed: okf: source 3 needs a non-blank resource</li>',
    );
  });

  it('escapes markup in every concept field, source and section', () => {
    const html = renderOkfPage(
      readingOf([
        chunk({
          okfElement: 'concept',
          okfType: 'Metric <1>',
          trustTier: 'unverified',
          title: 'ti<2>',
          description: 'd<3>',
          resource: 'r<4>',
          tags: 'g<5>',
          status: 's<6>',
          supersededBy: 'sb<7>',
          staleAfter: 'sa<8>',
          generatedBy: 'gb<9>',
          generatedAt: 'ga<10>',
          verifiedBy: 'vb<11>',
          verifiedAt: 'va<12>',
          runtime: 'rt<13>',
          parameters: 'p<14>',
          computation: 'c<15>',
          executorResource: 'er<16>',
          executorReceipt: 'rc<17>',
          attesterResource: 'ar<18>',
          usageFrom: 'uf<19>',
          usageTo: 'ut<20>',
        }),
        chunk({
          okfElement: 'source',
          sourceIndex: '1',
          sourceResource: 'sr<21>',
          sourceId: 'si<22>',
          sourceTitle: 'st<23>',
          sourceAuthor: 'sa<24>',
          sourceUsageCount: 'su<25>',
          sourceLastModified: 'sl<26>',
          sourceUsageFrom: 'sf<27>',
          sourceUsageTo: 'so<28>',
        }),
        chunk({
          heading: 'h<29>',
          level: '1',
          links: 'l<30>',
        }),
      ]),
    );
    for (let index = 1; index <= 30; index += 1) {
      expect(html).not.toContain(`<${String(index)}>`);
    }
    expect(html).toContain('Metric &lt;1&gt;');
    expect(html).toContain('unprintable type');
    expect(html).toContain('sr&lt;21&gt;');
    expect(html).toContain('h&lt;29&gt;');
    expect(html).toContain('l&lt;30&gt;');
  });

  it('refuses to print a page around a summary the catalogue refuses', () => {
    const unsafe: OkfReading = { ...readingOf([]), formatId: 'bad<x>' };
    expect(errorOf(() => renderOkfPage(unsafe))).toBe(
      'portal refused the okf view: root.children[0].props.value',
    );
  });
});
