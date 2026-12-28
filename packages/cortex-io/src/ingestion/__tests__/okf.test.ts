/**
 * The OKF adapter and reader: probing, the concept/source/section chunks with code-point spans,
 * the OKF v0.3 projection rules (§5, §11.2), trust tiers, refusals and format selection in
 * `ingest`.
 */
import { describe, expect, it } from 'vitest';
import type { SourceBlob } from '../spi/contracts.js';
import { sliceCodePoints } from '../text/codepoints.js';
import { okfAdapter } from '../adapters/text/okf.js';
import {
  hasOkfConceptHead,
  linkTargetsOf,
  readOkf,
  readOkfBytes,
  trustTierOf,
  type OkfOutcome,
  type OkfReading,
} from '../text/okf.js';
import { createBuiltinRegistry } from '../registry/builtin.js';
import { ingest } from '../ingest.js';

const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const blobOf = (text: string, uri = 'http://example.org/concept.md'): SourceBlob => ({
  ref: { uri, tenant: 'T', workspace: 'W' },
  bytes: bytesOf(text),
});
const ctx = { sourceHash: 'h', graph: 'g' };

function entry() {
  if (okfAdapter.detector === undefined || okfAdapter.decoder === undefined) {
    throw new Error('okf adapter fixture is incomplete');
  }
  return { detector: okfAdapter.detector, decoder: okfAdapter.decoder };
}

const { detector, decoder } = entry();

function readingOf(text: string): OkfReading {
  const outcome: OkfOutcome = readOkf(text);
  if (!outcome.ok) throw new Error(`expected a reading, got ${outcome.refusal.detail}`);
  return outcome.reading;
}

function failureOf(text: string): string {
  const outcome = readOkf(text);
  if (outcome.ok) throw new Error('expected a refusal');
  return outcome.refusal.detail;
}

const FULL = [
  '---',
  'type: Attested Computation',
  'title: Revenue for a fiscal year',
  'description: Sanctioned SQL that produces the recognized-revenue figure',
  'tags: [finance, revenue, attested]',
  'runtime: bigquery',
  'parameters:',
  '  - { name: year, type: integer, required: true }',
  '  - { name: region, type: string }',
  'executor:',
  '  resource: /skills/run-on-bq.md',
  '  receipt: [job_id, executed_sql, result]',
  'attester:',
  '  resource: /attesters/sql_equality.py',
  'generated: { by: reference_agent/gemini-2.5-pro, at: 2026-06-30T14:00:00Z }',
  'verified:',
  '  - { by: process:nightly, at: 2026-06-29T09:00:00Z }',
  '  - { by: human:jsmith@acme, at: 2026-07-01T09:00:00Z }',
  'status: stable',
  'stale_after: 2026-12-31T00:00:00Z',
  'sources:',
  '  - id: revenue-policy',
  '    resource: /policies/revenue-recognition.md',
  '    title: Revenue Recognition Policy (FY2026)',
  '    author: human:jsmith@acme',
  '    last_modified: 2026-06-15T00:00:00Z',
  '  - id: orders-table',
  '    resource: /tables/orders.md',
  '    title: Customer Orders',
  '    author: team:data-platform',
  '    usage_count: 5000',
  '    usage_window: { from: 2026-04-01T00:00:00Z, to: 2026-06-30T00:00:00Z }',
  'usage_window: { from: 2026-04-01T00:00:00Z, to: 2026-06-30T00:00:00Z }',
  '---',
  '',
  '# Computation',
  '',
  'Read the [policy](/policies/revenue-recognition.md#scope) first.',
  '',
].join('\n');

describe('readOkf projection', () => {
  it('projects every OKF v0.3 family under its specification name', () => {
    const reading = readingOf(FULL);
    expect(reading.concept).toMatchObject({
      type: 'Attested Computation',
      title: 'Revenue for a fiscal year',
      description: 'Sanctioned SQL that produces the recognized-revenue figure',
      tags: ['finance', 'revenue', 'attested'],
      status: 'stable',
      staleAfter: '2026-12-31T00:00:00Z',
      generatedBy: 'reference_agent/gemini-2.5-pro',
      generatedAt: '2026-06-30T14:00:00Z',
      verified: [
        { by: 'process:nightly', at: '2026-06-29T09:00:00Z' },
        { by: 'human:jsmith@acme', at: '2026-07-01T09:00:00Z' },
      ],
      trustTier: 'human-reviewed',
      runtime: 'bigquery',
      parameters: ['year', 'region'],
      executorResource: '/skills/run-on-bq.md',
      executorReceipt: ['job_id', 'executed_sql', 'result'],
      attesterResource: '/attesters/sql_equality.py',
      usageFrom: '2026-04-01T00:00:00Z',
      usageTo: '2026-06-30T00:00:00Z',
    });
    expect(reading.concept.sources).toHaveLength(2);
    const [policy, orders] = reading.concept.sources;
    expect(policy).toMatchObject({
      ordinal: 1,
      id: 'revenue-policy',
      resource: '/policies/revenue-recognition.md',
      title: 'Revenue Recognition Policy (FY2026)',
      author: 'human:jsmith@acme',
      lastModified: '2026-06-15T00:00:00Z',
    });
    expect(orders).toMatchObject({
      ordinal: 2,
      id: 'orders-table',
      resource: '/tables/orders.md',
      title: 'Customer Orders',
      author: 'team:data-platform',
      usageCount: '5000',
      usageFrom: '2026-04-01T00:00:00Z',
      usageTo: '2026-06-30T00:00:00Z',
    });
    const conceptText = sliceCodePoints(FULL, reading.concept.span.start, reading.concept.span.end);
    expect(conceptText.startsWith('---\ntype: Attested Computation')).toBe(true);
    expect(
      conceptText.endsWith(
        '\nusage_window: { from: 2026-04-01T00:00:00Z, to: 2026-06-30T00:00:00Z }\n---',
      ),
    ).toBe(true);
    const sourceText = sliceCodePoints(FULL, policy!.span.start, policy!.span.end);
    expect(sourceText).toContain('id: revenue-policy');
    expect(sourceText).toContain('last_modified: 2026-06-15T00:00:00Z');
    expect(sourceText).not.toContain('orders-table');
  });

  it('reads the bytes entry point with a BOM as utf8Text does', () => {
    const outcome = readOkfBytes(bytesOf('\ufeff---\ntype: Metric\n---\n\nBody.\n'));
    if (!outcome.ok) throw new Error('expected a reading');
    expect(outcome.reading.concept.type).toBe('Metric');
  });

  it('keeps pageless concepts and an unknown type without rejecting them', () => {
    const reading = readingOf('---\ntype: Experimental Thing\n---\n\nPlain body.\n');
    expect(reading.concept).toMatchObject({ type: 'Experimental Thing', tags: [] });
    expect(reading.concept.title).toBeUndefined();
    expect(reading.concept.resource).toBeUndefined();
    expect(reading.concept.status).toBeUndefined();
    expect(reading.concept.trustTier).toBe('unverified');
    expect(reading.concept.sources).toEqual([]);
    expect(reading.concept.verified).toEqual([]);
    expect(reading.sections).toHaveLength(1);
    expect(reading.sections[0]?.heading).toBeUndefined();
  });

  it('treats empty values as absent, a scalar tags value as one tag and a single item as a list', () => {
    const text = [
      '---',
      'type: Metric',
      'title: ""',
      'description:  ',
      'tags: finance, revenue',
      'status: experimental',
      'superseded_by: /metrics/new.md',
      'verified: { by: human:ann, at: 2026-01-01 }',
      'sources: { id: only, resource: https://example.com/a }',
      'parameters: { name: year, type: integer }',
      'unknown_key: kept',
      '---',
      '',
    ].join('\n');
    const reading = readingOf(text);
    expect(reading.concept.title).toBeUndefined();
    expect(reading.concept.description).toBeUndefined();
    expect(reading.concept.tags).toEqual(['finance, revenue']);
    expect(reading.concept.status).toBe('experimental');
    expect(reading.concept.supersededBy).toBe('/metrics/new.md');
    expect(reading.concept.verified).toEqual([{ by: 'human:ann', at: '2026-01-01' }]);
    expect(reading.concept.trustTier).toBe('human-reviewed');
    expect(reading.concept.sources).toHaveLength(1);
    expect(reading.concept.sources[0]).toMatchObject({
      ordinal: 1,
      id: 'only',
      resource: 'https://example.com/a',
    });
    expect(reading.concept.parameters).toEqual(['year']);
  });

  it('ignores malformed list entries, empty tags and partial verification events', () => {
    const text = [
      '---',
      'type: Metric',
      'tags: []',
      'verified:',
      '  - by: human:ann',
      '  - at: 2026-01-01',
      '  - not-a-map',
      '  - {}',
      'parameters:',
      '  - { type: integer }',
      '  - { name: year }',
      'sources: []',
      '---',
    ].join('\n');
    const reading = readingOf(text);
    expect(reading.concept.tags).toEqual([]);
    expect(reading.concept.verified).toEqual([]);
    expect(reading.concept.trustTier).toBe('unverified');
    expect(reading.concept.parameters).toEqual(['year']);
    expect(reading.concept.sources).toEqual([]);
  });

  it('drops non-scalar, null and blank list items and keeps scalar booleans as text', () => {
    const text = [
      '---',
      'type: Metric',
      'resource: https://example.com/resource',
      'status: true',
      'computation: /computations/mrr.sql',
      'tags: [a, { k: v }, null, [x], "", b]',
      'executor: { resource: /skills/run.md, receipt: [job_id, { k: v }, null, "", result] }',
      'tags_extra: null',
      'sources: null',
      '---',
    ].join('\n');
    const reading = readingOf(text);
    expect(reading.concept.resource).toBe('https://example.com/resource');
    expect(reading.concept.status).toBe('true');
    expect(reading.concept.computation).toBe('/computations/mrr.sql');
    expect(reading.concept.tags).toEqual(['a', 'b']);
    expect(reading.concept.executorResource).toBe('/skills/run.md');
    expect(reading.concept.executorReceipt).toEqual(['job_id', 'result']);
    expect(reading.concept.sources).toEqual([]);
  });

  it('refuses a non-mapping root and a non-scalar type', () => {
    expect(failureOf('---\n- a\n- b\n---\n')).toContain('frontmatter is not a YAML mapping');
    expect(failureOf('---\ntype: [x]\n---\n')).toContain('needs a non-blank type');
  });

  it('refuses the document-level defects by name', () => {
    expect(readOkf('   \n')).toMatchObject({ ok: false, refusal: { reason: 'empty' } });
    expect(failureOf('no frontmatter here\n')).toContain('does not start with a frontmatter line');
    expect(failureOf('---\ntype: Metric\n')).toContain('frontmatter block is not closed');
    expect(failureOf('---\ntype: Metric\nbad: |\n---\n')).toContain(
      'frontmatter is not readable YAML: block scalars are not supported at line 2',
    );
    expect(failureOf('---\ntype: Metric\nnot yaml line\n---\n')).toContain(
      'frontmatter is not readable YAML',
    );
    expect(failureOf('---\ntype: A\ntype: B\n---\n')).toContain('duplicate frontmatter key "type"');
    expect(failureOf('---\ntitle: No type\n---\n')).toContain('needs a non-blank type');
    expect(failureOf('---\ntype: "  "\n---\n')).toContain('needs a non-blank type');
    expect(failureOf('---\n---\n')).toContain('frontmatter is not readable YAML');
  });

  it('refuses a malformed sources entry per item and keeps the ordinal of the written list', () => {
    const text = [
      '---',
      'type: Metric',
      'sources:',
      '  - id: no-resource',
      '  - not-a-mapping',
      '  - { resource: "  " }',
      '  - { id: good, resource: /tables/orders.md }',
      '---',
    ].join('\n');
    const outcome = readOkf(text);
    if (!outcome.ok) throw new Error('expected a reading with refusals');
    expect(outcome.refusals.map((refusal) => refusal.detail)).toEqual([
      'okf: source 1 needs a non-blank resource',
      'okf: source 2 needs a non-blank resource',
      'okf: source 3 needs a non-blank resource',
    ]);
    expect(outcome.refusals.every((refusal) => refusal.reason === 'decode-failed')).toBe(true);
    expect(outcome.reading.concept.sources).toHaveLength(1);
    expect(outcome.reading.concept.sources[0]?.ordinal).toBe(4);
    expect(outcome.reading.concept.sources[0]?.id).toBe('good');
  });
});

describe('trustTierOf', () => {
  it('applies the §5.3 rules over RFC 3339 timestamps', () => {
    expect(trustTierOf([], undefined)).toBe('unverified');
    expect(trustTierOf([{ by: 'process:nightly', at: '2026-01-01' }], undefined)).toBe(
      'machine-confirmed',
    );
    expect(trustTierOf([{ by: 'human:ann', at: '2026-01-01' }], undefined)).toBe('human-reviewed');
    expect(
      trustTierOf([{ by: 'human:ann', at: '2026-01-01T10:00:00Z' }], '2026-01-01T11:00:00Z'),
    ).toBe('unverified');
    expect(
      trustTierOf([{ by: 'human:ann', at: '2026-01-01T11:00:00Z' }], '2026-01-01T11:00:00Z'),
    ).toBe('human-reviewed');
    expect(trustTierOf([{ by: 'human:ann', at: '2026-01-01T11:00:00Z' }], 'not-a-date')).toBe(
      'unverified',
    );
    expect(trustTierOf([{ by: 'human:ann', at: '2026-13-01T11:00:00Z' }], '2026-01-01')).toBe(
      'unverified',
    );
    expect(trustTierOf([{ by: 'human:ann', at: '2026-13-01T11:00:00Z' }], undefined)).toBe(
      'human-reviewed',
    );
    expect(trustTierOf([{ by: 'process:x', at: '2026-01-01' }], '2026-01-01')).toBe(
      'machine-confirmed',
    );
    expect(
      trustTierOf([{ by: 'human:ann', at: '2026-01-01T09:00:00+02:00' }], '2026-01-01T08:00:00Z'),
    ).toBe('unverified');
    expect(
      trustTierOf([{ by: 'human:ann', at: '2026-01-01T10:00:00+02:00' }], '2026-01-01T08:00:00Z'),
    ).toBe('human-reviewed');
    expect(
      trustTierOf([{ by: 'human:ann', at: '2026-01-01T10:00:00-02:00' }], '2026-01-01T12:00:00Z'),
    ).toBe('human-reviewed');
    expect(trustTierOf([{ by: 'human:ann', at: '2026-02-30' }], '2026-01-01')).toBe('unverified');
    expect(trustTierOf([{ by: 'human:ann', at: '2026-01-01T10:00:00+24:00' }], '2026-01-01')).toBe(
      'unverified',
    );
    expect(trustTierOf([{ by: 'human:ann', at: '2026-01-01T10:00:00+02:60' }], '2026-01-01')).toBe(
      'unverified',
    );
    expect(trustTierOf([{ by: 'human:ann', at: '2026-01-01 10:00:00Z' }], '2026-01-01')).toBe(
      'unverified',
    );
  });
});

describe('body sections and links', () => {
  it('splits the body on headings, keeps the preamble and records link targets', () => {
    const text = [
      '---',
      'type: Reference',
      '---',
      '',
      'Lead [intro](./intro.md#top) and ![figure](chart.png).',
      '',
      '# Schema',
      '',
      'See [orders](/tables/orders.md) and [orders again](/tables/orders.md#lines).',
      '',
      '## Notes',
      '',
      'Then [doc](<https://example.com/a b>) and [titled](https://example.com/t "T").',
      '',
      '',
    ].join('\n');
    const reading = readingOf(text);
    expect(reading.sections).toHaveLength(3);
    const [preamble, schema, notes] = reading.sections;
    expect(preamble).toMatchObject({ links: ['./intro.md'] });
    expect(preamble?.heading).toBeUndefined();
    expect(schema).toMatchObject({ heading: 'Schema', level: 1, links: ['/tables/orders.md'] });
    expect(notes).toMatchObject({
      heading: 'Notes',
      level: 2,
      links: ['https://example.com/a b', 'https://example.com/t'],
    });
    const schemaText = sliceCodePoints(text, schema!.span.start, schema!.span.end);
    expect(schemaText.startsWith('# Schema')).toBe(true);
    expect(schemaText.endsWith('/tables/orders.md#lines).')).toBe(true);
  });

  it('treats a null list field as absent and an unclosed angle target as written', () => {
    const reading = readingOf('---\ntype: Metric\ntags: null\n---\n');
    expect(reading.concept.tags).toEqual([]);
    expect(linkTargetsOf('[x](<abc)')).toEqual(['<abc']);
    expect(linkTargetsOf('[a](x.md) [b](x.md.bak)')).toEqual(['x.md', 'x.md.bak']);
  });

  it('extracts inline link targets and skips images, anchors and empty targets', () => {
    expect(linkTargetsOf('[a](x.md#frag) [b](#local) ![c](img.png) [d](<> "t") [e](e.md)')).toEqual(
      ['e.md', 'x.md'],
    );
    expect(linkTargetsOf('no links here')).toEqual([]);
    expect(linkTargetsOf('[angle](<x.md>)')).toEqual(['x.md']);
    expect(linkTargetsOf('[unclosed](x.md')).toEqual([]);
  });

  it('scans bracket runs without backtracking and keeps the same link grammar', () => {
    expect(linkTargetsOf('[[a]](x.md)')).toEqual([]);
    expect(linkTargetsOf('[a][b](c.md)')).toEqual(['c.md']);
    expect(linkTargetsOf('[a](x.md) ![b](y.png) [c](z.md)')).toEqual(['x.md', 'z.md']);
    expect(linkTargetsOf('[unclosed')).toEqual([]);
    expect(linkTargetsOf('['.repeat(20000) + '](')).toEqual([]);
    expect(linkTargetsOf('[x]'.repeat(5000))).toEqual([]);
  });

  it('skips a body that is empty or only blank lines', () => {
    expect(readingOf('---\ntype: Metric\n---').sections).toEqual([]);
    expect(readingOf('---\ntype: Metric\n---\n\n\n').sections).toEqual([]);
  });
});

describe('okf probe', () => {
  it('recognises hints and content, and refuses empty or non-concept text', () => {
    expect(detector.probe(new Uint8Array(), {})).toMatchObject({
      ok: false,
      refusal: { reason: 'empty' },
    });
    expect(detector.probe(bytesOf(FULL), { fileName: 'concept.OKF.MD' })).toMatchObject({
      ok: true,
      formatId: 'okf',
      confidence: 0.98,
    });
    expect(detector.probe(bytesOf('x'), { formatHint: 'OKF' })).toMatchObject({
      ok: true,
      confidence: 0.98,
    });
    expect(detector.probe(bytesOf(FULL), { fileName: 'orders.md' })).toMatchObject({
      ok: true,
      confidence: 0.97,
    });
    expect(detector.probe(bytesOf('# Plain heading\n\nText\n'), {})).toMatchObject({
      ok: false,
    });
    expect(
      detector.probe(bytesOf('---\nokf_version: "0.3"\ntitle: Bundle\n---\n\n# Index\n'), {}),
    ).toMatchObject({ ok: false });
    expect(detector.probe(bytesOf('---\ntype: Metric\nbad: |\n---\n'), {})).toMatchObject({
      ok: false,
    });
    expect(hasOkfConceptHead('---\ntype: [x]\n---\n')).toBe(false);
    expect(hasOkfConceptHead('---\n- a\n---\n')).toBe(false);
  });
});

describe('okf decoder chunks', () => {
  it('emits the concept, source and section chunks with spans whose slices are the chunk text', () => {
    const text = [
      '---',
      'type: Metric',
      'title: Recognized Revenue',
      'tags: [finance, revenue]',
      'verified: { by: process:check, at: 2026-08-24T10:05:00Z }',
      'generated: { by: reference-bundle/1.0, at: 2026-08-24T10:00:00Z }',
      'sources:',
      '  - { id: policy, resource: /policies/revenue-recognition.md }',
      '---',
      '',
      'Preamble text.',
      '',
      '# Definition',
      '',
      'Follows the [policy](/policies/revenue-recognition.md).',
      '',
    ].join('\n');
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    expect(outcome.chunks.map((chunk) => [chunk.id, chunk.kind])).toEqual([
      ['concept', 'block'],
      ['source-1', 'symbol'],
      ['preamble', 'block'],
      ['section-0', 'block'],
    ]);
    for (const chunk of outcome.chunks) {
      expect(chunk.text).toBe(sliceCodePoints(text, chunk.span.start, chunk.span.end));
    }
    const [concept, source, preamble, section] = outcome.chunks;
    expect(concept?.text.startsWith('---\ntype: Metric')).toBe(true);
    expect(concept?.labels).toEqual({
      okfElement: 'concept',
      okfType: 'Metric',
      trustTier: 'machine-confirmed',
      title: 'Recognized Revenue',
      tags: 'finance, revenue',
      generatedBy: 'reference-bundle/1.0',
      generatedAt: '2026-08-24T10:00:00Z',
      verifiedBy: 'process:check',
      verifiedAt: '2026-08-24T10:05:00Z',
    });
    expect(source?.text).toBe('{ id: policy, resource: /policies/revenue-recognition.md }');
    expect(source?.labels).toEqual({
      okfElement: 'source',
      sourceIndex: '1',
      sourceResource: '/policies/revenue-recognition.md',
      sourceId: 'policy',
    });
    expect(preamble?.labels).toEqual({ region: 'preamble' });
    expect(section?.labels).toEqual({
      heading: 'Definition',
      level: '1',
      links: '/policies/revenue-recognition.md',
    });
  });

  it('carries the remaining optional concept labels: resource, supersededBy and computation', () => {
    const text = [
      '---',
      'type: Metric',
      'resource: https://example.com/r',
      'status: deprecated',
      'superseded_by: /metrics/new.md',
      'computation: /computations/mrr.sql',
      '---',
    ].join('\n');
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.chunks[0]?.labels).toEqual({
      okfElement: 'concept',
      okfType: 'Metric',
      trustTier: 'unverified',
      resource: 'https://example.com/r',
      status: 'deprecated',
      supersededBy: '/metrics/new.md',
      computation: '/computations/mrr.sql',
    });
  });

  it('carries the full concept and source labels, including a refusal outcome', () => {
    const outcome = decoder.decode(blobOf(FULL), ctx);
    expect(outcome.refusals).toEqual([]);
    const concept = outcome.chunks[0];
    expect(concept?.labels).toMatchObject({
      okfElement: 'concept',
      okfType: 'Attested Computation',
      runtime: 'bigquery',
      parameters: 'year, region',
      executorResource: '/skills/run-on-bq.md',
      executorReceipt: 'job_id, executed_sql, result',
      attesterResource: '/attesters/sql_equality.py',
      status: 'stable',
      staleAfter: '2026-12-31T00:00:00Z',
      trustTier: 'human-reviewed',
      usageFrom: '2026-04-01T00:00:00Z',
      usageTo: '2026-06-30T00:00:00Z',
    });
    const labels = concept?.labels ?? {};
    expect(Object.keys(labels).sort()).toEqual([
      'attesterResource',
      'description',
      'executorReceipt',
      'executorResource',
      'generatedAt',
      'generatedBy',
      'okfElement',
      'okfType',
      'parameters',
      'runtime',
      'staleAfter',
      'status',
      'tags',
      'title',
      'trustTier',
      'usageFrom',
      'usageTo',
      'verifiedAt',
      'verifiedBy',
    ]);
    const sources = outcome.chunks.filter((chunk) => chunk.id.startsWith('source-'));
    expect(sources).toHaveLength(2);
    expect(sources[0]?.labels).toEqual({
      okfElement: 'source',
      sourceIndex: '1',
      sourceResource: '/policies/revenue-recognition.md',
      sourceId: 'revenue-policy',
      sourceTitle: 'Revenue Recognition Policy (FY2026)',
      sourceAuthor: 'human:jsmith@acme',
      sourceLastModified: '2026-06-15T00:00:00Z',
    });
    expect(sources[1]?.labels).toEqual({
      okfElement: 'source',
      sourceIndex: '2',
      sourceResource: '/tables/orders.md',
      sourceId: 'orders-table',
      sourceTitle: 'Customer Orders',
      sourceAuthor: 'team:data-platform',
      sourceUsageCount: '5000',
      sourceUsageFrom: '2026-04-01T00:00:00Z',
      sourceUsageTo: '2026-06-30T00:00:00Z',
    });
    const section = outcome.chunks.find((chunk) => chunk.id === 'section-0');
    expect(section?.labels?.['heading']).toBe('Computation');
    expect(section?.labels?.['links']).toBe('/policies/revenue-recognition.md');

    const refused = decoder.decode(blobOf('---\ntitle: x\n---\n'), ctx);
    expect(refused.chunks).toEqual([]);
    expect(refused.refusals).toHaveLength(1);
    expect(refused.refusals[0]).toMatchObject({ reason: 'decode-failed' });
  });

  it('decodes through utf8Text, so a BOM and CRLF are handled before reading', () => {
    const text = '\ufeff---\r\ntype: Metric\r\ntitle: CRLF\r\n---\r\n\r\nBody line\r\n';
    const outcome = decoder.decode(blobOf(text), ctx);
    expect(outcome.refusals).toEqual([]);
    const concept = outcome.chunks[0];
    expect(concept?.labels).toMatchObject({ okfType: 'Metric', title: 'CRLF' });
    expect(outcome.chunks[1]?.labels).toEqual({ region: 'preamble' });
  });
});

describe('okf registry and ingest', () => {
  it('registers the format, its capabilities and its detector after skos', () => {
    const registry = createBuiltinRegistry();
    expect(registry.resolve('okf', '1')).toMatchObject({ ok: true });
    expect(registry.capabilities().find((row) => row.formatId === 'okf')).toEqual({
      formatId: 'okf',
      version: '1',
      capabilities: ['span-addressable', 'streaming'],
      hasDetector: true,
      hasConnector: false,
      hasBinding: false,
    });
    const ids = registry.detectors().map((entry) => entry.id);
    expect(ids).toContain('okf-detector');
    expect(registry.capabilities().map((row) => row.formatId)).toHaveLength(36);
  });

  it('selects okf over markdown for a concept named .md and keeps plain Markdown as markdown', async () => {
    const conceptOutcome = await ingest(
      { uri: 'http://example.org/tables/orders.md', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('---\ntype: Table\ntitle: Orders\n---\n\n# Schema\n') },
    );
    expect(conceptOutcome.ok).toBe(true);
    if (conceptOutcome.ok) expect(conceptOutcome.bundle.formatId).toBe('okf');

    const markdownOutcome = await ingest(
      { uri: 'http://example.org/README.md', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('# Readme\n\nPlain text.\n') },
    );
    expect(markdownOutcome.ok).toBe(true);
    if (markdownOutcome.ok) expect(markdownOutcome.bundle.formatId).toBe('markdown');

    const indexOutcome = await ingest(
      { uri: 'http://example.org/index.md', tenant: 'T', workspace: 'W' },
      {
        readSource: async () =>
          bytesOf(
            '---\nokf_version: "0.3"\ntitle: Bundle\n---\n\n# Index\n\n* [Orders](orders.md)\n',
          ),
      },
    );
    expect(indexOutcome.ok).toBe(true);
    if (indexOutcome.ok) expect(indexOutcome.bundle.formatId).toBe('markdown');
  });

  it('keeps a hinted .okf.md file as okf even when it refuses and propagates item refusals', async () => {
    const outcome = await ingest(
      { uri: 'http://example.org/x.okf.md', tenant: 'T', workspace: 'W' },
      { readSource: async () => bytesOf('---\ntitle: no type\n---\n') },
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.refusals[0]).toMatchObject({
        reason: 'decode-failed',
        detail: 'okf: the frontmatter needs a non-blank type',
      });
    }

    const partial = await ingest(
      { uri: 'http://example.org/y.md', tenant: 'T', workspace: 'W' },
      {
        readSource: async () =>
          bytesOf('---\ntype: Metric\nsources:\n  - id: missing\n  - { resource: /ok.md }\n---\n'),
      },
    );
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.bundle.formatId).toBe('okf');
      expect(partial.bundle.refusals).toHaveLength(1);
      expect(partial.bundle.chunks).toHaveLength(2);
    }
  });
});
