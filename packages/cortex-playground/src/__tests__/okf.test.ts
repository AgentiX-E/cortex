/**
 * OKF concept readings: the label projection over decoder chunks, its argument checks, and the
 * end-to-end reading of an OKF upload.
 */
import { describe, expect, it } from 'vitest';

import type { NormalisedChunk } from '@agentix-e/cortex-io';

import { okfOf, readOkf } from '../index.js';
import type { OkfReading } from '../index.js';

function chunk(labels?: Record<string, string>): NormalisedChunk {
  return {
    id: 'c',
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

const OKF = [
  '---',
  'type: Metric',
  'title: "Monthly recurring revenue"',
  'description: Revenue recognized in one month.',
  'tags: [finance, revenue]',
  'status: stable',
  'stale_after: 2026-12-31',
  'superseded_by: metrics/mrr-v2.md',
  'generated: { by: reference_agent/gemini-2.5-pro, at: 2026-06-30T14:00:00Z }',
  'verified:',
  '  - { by: human:jsmith@acme, at: 2026-07-01T09:00:00Z }',
  'sources:',
  '  - id: orders',
  '    resource: /tables/orders.md',
  '    title: Orders table',
  '    author: team:data-platform',
  '    usage_count: 3',
  '    last_modified: 2026-06-15T00:00:00Z',
  '    usage_window: { from: 2026-01-01, to: 2026-06-30 }',
  '  - resource: /policies/revenue.md',
  '---',
  '',
  '# Definition',
  '',
  'See [the policy](/policies/revenue.md) and [orders](/tables/orders.md#schema).',
  '',
].join('\n');

const PLAIN = '# Notes\n\nNo frontmatter here.\n';

describe('okfOf', () => {
  it('projects the concept, sorted sources and document-order sections', () => {
    const projection = okfOf([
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
        verifiedBy: 'human:jsmith@acme, tool:linter',
        verifiedAt: '2026-07-01T09:00:00Z, 2026-07-01T10:00:00Z',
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
        sourceIndex: '2',
        sourceResource: '/policies/revenue.md',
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
      chunk({ region: 'preamble', links: '/intro.md' }),
      chunk({
        heading: 'Definition',
        level: '1',
        links: '/policies/revenue.md, /tables/orders.md',
      }),
    ]);
    expect(projection.concept).toEqual({
      type: 'Metric',
      trustTier: 'human-reviewed',
      title: 'Monthly recurring revenue',
      description: 'Revenue recognized in one month.',
      resource: '/metrics/mrr.md',
      tags: ['finance', 'revenue'],
      status: 'stable',
      supersededBy: 'metrics/mrr-v2.md',
      staleAfter: '2026-12-31',
      generatedBy: 'reference_agent/gemini-2.5-pro',
      generatedAt: '2026-06-30T14:00:00Z',
      verified: [
        { by: 'human:jsmith@acme', at: '2026-07-01T09:00:00Z' },
        { by: 'tool:linter', at: '2026-07-01T10:00:00Z' },
      ],
      runtime: 'bigquery',
      parameters: ['year', 'month'],
      computation: 'sum(net_amount)',
      executorResource: '/skills/run.md',
      executorReceipt: ['job_id', 'result'],
      attesterResource: '/attesters/check.py',
      usageFrom: '2026-01-01',
      usageTo: '2026-06-30',
    });
    expect(projection.sources).toEqual([
      {
        index: '1',
        resource: '/tables/orders.md',
        id: 'orders',
        title: 'Orders table',
        author: 'team:data-platform',
        usageCount: '3',
        lastModified: '2026-06-15T00:00:00Z',
        usageFrom: '2026-01-01',
        usageTo: '2026-06-30',
      },
      { index: '2', resource: '/policies/revenue.md' },
    ]);
    expect(projection.sections).toEqual([
      { links: ['/intro.md'] },
      { heading: 'Definition', level: 1, links: ['/policies/revenue.md', '/tables/orders.md'] },
    ]);
    expect(projection.otherChunks).toBe(0);
  });

  it('keeps a minimal concept and drops blank optional labels', () => {
    const projection = okfOf([
      chunk({ okfElement: 'concept', okfType: 'Note', trustTier: 'unverified', title: '   ' }),
      chunk(),
      chunk({ label: 'not a section' }),
      chunk({ heading: 'Empty links', level: '2', links: '   ' }),
    ]);
    expect(projection.concept).toEqual({
      type: 'Note',
      trustTier: 'unverified',
      tags: [],
      verified: [],
      parameters: [],
      executorReceipt: [],
    });
    expect(projection.sections).toEqual([{ heading: 'Empty links', level: 2, links: [] }]);
    expect(projection.otherChunks).toBe(2);
  });

  it('accepts an upload with no concept chunk', () => {
    const projection = okfOf([chunk({ heading: 'Body', level: '1' }), chunk()]);
    expect(projection.concept).toBeUndefined();
    expect(projection.sources).toEqual([]);
    expect(projection.sections).toEqual([{ heading: 'Body', level: 1, links: [] }]);
    expect(projection.otherChunks).toBe(1);
  });

  it('rejects malformed concept and source chunks by name', () => {
    const concept = { okfElement: 'concept', okfType: 'Metric', trustTier: 'unverified' };
    expect(errorOf(() => okfOf([chunk({ okfElement: 'concept', trustTier: 'unverified' })]))).toBe(
      'okfOf needs every concept to carry a non-blank okfType',
    );
    expect(
      errorOf(() =>
        okfOf([chunk({ okfElement: 'concept', okfType: '  ', trustTier: 'unverified' })]),
      ),
    ).toBe('okfOf needs every concept to carry a non-blank okfType');
    expect(errorOf(() => okfOf([chunk({ okfElement: 'concept', okfType: 'Metric' })]))).toBe(
      'okfOf needs every concept trustTier to be unverified, machine-confirmed or human-reviewed',
    );
    expect(errorOf(() => okfOf([chunk({ ...concept, trustTier: 'trusted' })]))).toBe(
      'okfOf needs every concept trustTier to be unverified, machine-confirmed or human-reviewed',
    );
    expect(errorOf(() => okfOf([chunk({ ...concept, verifiedBy: 'a' })]))).toBe(
      'okfOf needs verifiedBy and verifiedAt to list the same number of events',
    );
    expect(errorOf(() => okfOf([chunk(concept), chunk(concept)]))).toBe(
      'okfOf received a duplicate concept chunk',
    );
    expect(errorOf(() => okfOf([chunk({ okfElement: 'term' })]))).toBe(
      'okfOf received unknown okfElement "term"',
    );
    expect(errorOf(() => okfOf([chunk({ okfElement: 'source', sourceResource: '/a' })]))).toBe(
      'okfOf needs every source to carry a positive integer sourceIndex',
    );
    expect(
      errorOf(() =>
        okfOf([chunk({ okfElement: 'source', sourceIndex: '  ', sourceResource: '/a' })]),
      ),
    ).toBe('okfOf needs every source to carry a positive integer sourceIndex');
    expect(errorOf(() => okfOf([chunk({ okfElement: 'source', sourceIndex: 'one' })]))).toBe(
      'okfOf needs every source to carry a positive integer sourceIndex',
    );
    expect(errorOf(() => okfOf([chunk({ okfElement: 'source', sourceIndex: '1' })]))).toBe(
      'okfOf needs every source to carry a non-blank sourceResource',
    );
    expect(
      errorOf(() =>
        okfOf([chunk({ okfElement: 'source', sourceIndex: '1', sourceResource: '  ' })]),
      ),
    ).toBe('okfOf needs every source to carry a non-blank sourceResource');
    expect(
      errorOf(() =>
        okfOf([
          chunk({ okfElement: 'source', sourceIndex: '1', sourceResource: '/a' }),
          chunk({ okfElement: 'source', sourceIndex: '1', sourceResource: '/b' }),
        ]),
      ),
    ).toBe('okfOf received duplicate source index "1"');
  });

  it('rejects malformed sections by name', () => {
    expect(errorOf(() => okfOf([chunk({ region: 'body' })]))).toBe(
      'okfOf received unknown region "body"',
    );
    expect(
      errorOf(() => okfOf([chunk({ region: 'preamble' }), chunk({ region: 'preamble' })])),
    ).toBe('okfOf received a duplicate preamble section');
    expect(errorOf(() => okfOf([chunk({ level: '1' })]))).toBe(
      'okfOf needs every section heading to be non-blank',
    );
    expect(errorOf(() => okfOf([chunk({ heading: '  ', level: '1' })]))).toBe(
      'okfOf needs every section heading to be non-blank',
    );
    expect(errorOf(() => okfOf([chunk({ heading: 'H' })]))).toBe(
      'okfOf needs every section heading level to be an integer from 1 to 6',
    );
    expect(errorOf(() => okfOf([chunk({ heading: 'H', level: '7' })]))).toBe(
      'okfOf needs every section heading level to be an integer from 1 to 6',
    );
    expect(errorOf(() => okfOf([chunk({ heading: 'H', level: '0' })]))).toBe(
      'okfOf needs every section heading level to be an integer from 1 to 6',
    );
    expect(errorOf(() => okfOf([chunk({ heading: 'H', level: 'two' })]))).toBe(
      'okfOf needs every section heading level to be an integer from 1 to 6',
    );
  });
});

describe('readOkf', () => {
  it('reads an OKF upload end to end', async () => {
    const reading = await readOkf('mrr.md', new TextEncoder().encode(OKF));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.fileName).toBe('mrr.md');
    expect(reading.formatId).toBe('okf');
    expect(reading.concept).toMatchObject({
      type: 'Metric',
      title: 'Monthly recurring revenue',
      tags: ['finance', 'revenue'],
      trustTier: 'human-reviewed',
      status: 'stable',
      staleAfter: '2026-12-31',
      supersededBy: 'metrics/mrr-v2.md',
      verified: [{ by: 'human:jsmith@acme', at: '2026-07-01T09:00:00Z' }],
    });
    expect(reading.sources).toEqual([
      {
        index: '1',
        resource: '/tables/orders.md',
        id: 'orders',
        title: 'Orders table',
        author: 'team:data-platform',
        usageCount: '3',
        lastModified: '2026-06-15T00:00:00Z',
        usageFrom: '2026-01-01',
        usageTo: '2026-06-30',
      },
      { index: '2', resource: '/policies/revenue.md' },
    ]);
    expect(reading.sections).toEqual([
      { heading: 'Definition', level: 1, links: ['/policies/revenue.md', '/tables/orders.md'] },
    ]);
    expect(reading.otherChunks).toBe(0);
    expect(reading.refusals).toEqual([]);
  });

  it('keeps partial source refusals beside the decoded concept', async () => {
    const text = [
      '---',
      'type: Metric',
      'trustTier: unverified',
      'sources:',
      '  - title: missing resource',
      '  - resource: /kept.md',
      '---',
      '',
      'Body.',
      '',
    ].join('\n');
    const reading = await readOkf('partial.md', new TextEncoder().encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.concept?.type).toBe('Metric');
    expect(reading.sources).toEqual([{ index: '2', resource: '/kept.md' }]);
    expect(reading.refusals).toEqual([
      { reason: 'decode-failed', detail: 'okf: source 1 needs a non-blank resource' },
    ]);
  });

  it('accepts a plain Markdown upload without a concept', async () => {
    const reading = await readOkf('notes.md', new TextEncoder().encode(PLAIN));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('markdown');
    expect(reading.concept).toBeUndefined();
    expect(reading.sources).toEqual([]);
    expect(reading.otherChunks).toBeGreaterThanOrEqual(0);
  });

  it('returns the ingest refusals for an empty upload', async () => {
    const reading: OkfReading = await readOkf('empty.md', new Uint8Array());
    expect(reading.ok).toBe(false);
    expect(reading.fileName).toBe('empty.md');
    expect(reading.refusals.length).toBeGreaterThan(0);
  });

  it('rejects a blank name and a non-byte body', async () => {
    await expect(readOkf('  ', new Uint8Array())).rejects.toThrow(
      'readOkf needs a non-blank file name',
    );
    await expect(readOkf('a.md', 'text' as unknown as Uint8Array)).rejects.toThrow(
      'readOkf needs the file bytes as a Uint8Array',
    );
  });
});
