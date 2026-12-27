import { describe, expect, it } from 'vitest';
import { exportKnowledge, type OboInput, type OkfInput } from '../index.js';

const bundle: OkfInput = {
  kind: 'okf',
  bundle: {
    title: 'Cortex Notes',
    description: 'What the portal learned',
    license: 'MIT',
    concepts: [
      {
        slug: 'metrics/mrr',
        type: 'metric',
        title: 'Monthly Recurring Revenue',
        description: 'Recurring revenue',
        tags: ['finance', 'mrr'],
        sources: [{ resource: 'https://example.com/mrr' }],
        body: '# MRR\n\nDefinition here.\n\n',
      },
      { slug: 'playbooks/qbr', type: 'playbook', body: 'Run the quarterly review.' },
      { slug: 'empty/tags', type: 'note', tags: [], sources: [], body: 'Plain.' },
    ],
  },
};

describe('OKF export', () => {
  it('writes index.md plus one Markdown file per concept with typed frontmatter', () => {
    const artifact = exportKnowledge(bundle, 'okf');
    expect(artifact.mediaType).toBe('text/markdown');
    expect(artifact.entry).toBe('index.md');
    expect(Object.keys(artifact.files)).toEqual([
      'concepts/metrics/mrr.md',
      'concepts/playbooks/qbr.md',
      'concepts/empty/tags.md',
      'index.md',
    ]);
    expect(artifact.text).toBe(artifact.files['index.md']);
    expect(artifact.files['index.md']).toBe(
      [
        '---',
        'okf_version: "0.3"',
        'title: "Cortex Notes"',
        'description: "What the portal learned"',
        'license: "MIT"',
        '---',
        '',
        '# Cortex Notes',
        '',
        '* [Monthly Recurring Revenue](concepts/metrics/mrr.md) - Recurring revenue',
        '* [playbooks/qbr](concepts/playbooks/qbr.md)',
        '* [empty/tags](concepts/empty/tags.md)',
        '',
      ].join('\n'),
    );
    expect(artifact.files['concepts/metrics/mrr.md']).toBe(
      [
        '---',
        'type: "metric"',
        'title: "Monthly Recurring Revenue"',
        'description: "Recurring revenue"',
        'sources:',
        '  - resource: "https://example.com/mrr"',
        'tags: ["finance", "mrr"]',
        '---',
        '',
        '# Monthly Recurring Revenue',
        '',
        '# MRR',
        '',
        'Definition here.',
        '',
      ].join('\n'),
    );
    expect(artifact.files['concepts/playbooks/qbr.md']).toBe(
      ['---', 'type: "playbook"', '---', '', 'Run the quarterly review.', ''].join('\n'),
    );
    expect(artifact.files['concepts/empty/tags.md']).not.toContain('tags:');
    expect(artifact.files['concepts/empty/tags.md']).not.toContain('sources:');
  });

  it('writes a minimal index for a bundle without metadata or concepts', () => {
    const artifact = exportKnowledge({ kind: 'okf', bundle: { concepts: [] } }, 'okf');
    expect(artifact.files['index.md']).toBe(
      ['---', 'okf_version: "0.3"', '---', '', '# Knowledge bundle', ''].join('\n'),
    );
  });

  it('quotes scalar values that would otherwise change the YAML shape', () => {
    const artifact = exportKnowledge(
      {
        kind: 'okf',
        bundle: {
          title: 'a: "b"',
          concepts: [{ slug: 'c', type: 'note: special', title: 'has: colon', body: 'body' }],
        },
      },
      'okf',
    );
    expect(artifact.files['index.md']).toContain('title: "a: \\"b\\""');
    expect(artifact.files['concepts/c.md']).toContain('type: "note: special"');
    expect(artifact.files['concepts/c.md']).toContain('title: "has: colon"');
  });

  it('refuses unsafe slugs, duplicate slugs and an empty type by name', () => {
    const cases: { slug: string; type?: string; error: string }[] = [
      { slug: '../escape', error: 'concept slug "../escape" is not a safe relative path' },
      { slug: 'a/./b', error: 'concept slug "a/./b" is not a safe relative path' },
      { slug: 'a\\b', error: 'concept slug "a\\b" is not a safe relative path' },
      { slug: 'has space', error: 'concept slug "has space" is not a safe relative path' },
      { slug: '/absolute', error: 'concept slug "/absolute" is not a safe relative path' },
      { slug: 'ok', type: '  ', error: 'concept "ok" has an empty type' },
    ];
    for (const entry of cases) {
      expect(() =>
        exportKnowledge(
          {
            kind: 'okf',
            bundle: { concepts: [{ slug: entry.slug, type: entry.type ?? 'note', body: 'x' }] },
          },
          'okf',
        ),
      ).toThrow(entry.error);
    }
    expect(() =>
      exportKnowledge(
        {
          kind: 'okf',
          bundle: {
            concepts: [
              { slug: 'dup', type: 'a', body: 'x' },
              { slug: 'dup', type: 'b', body: 'y' },
            ],
          },
        },
        'okf',
      ),
    ).toThrow('concept slug "dup" is declared twice');
  });

  it('refuses a non-okf input', () => {
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'okf')).toThrow(
      'the okf exporter reads an okf input, got "table"',
    );
  });
});

const obo: OboInput = {
  kind: 'obo',
  document: {
    ontology: 'go',
    dataVersion: '2026-12-27',
    terms: [
      {
        id: 'GO:0000001',
        name: 'mitochondrion inheritance',
        namespace: 'biological_process',
        definition: 'The distribution of "mitochondria"',
        synonyms: ['mitochondrial inheritance'],
        isA: ['GO:0048308'],
        relationships: [{ type: 'part_of', target: 'GO:0007005' }],
      },
      { id: 'GO:0000002', name: 'obsolete thing', obsolete: true },
      { id: 'GO:0000003', name: 'minimal' },
    ],
    typedefs: [
      { id: 'part_of', name: 'part of' },
      { id: 'regulates' },
      { id: 'old_rel', name: 'old relation', obsolete: true },
    ],
  },
};

describe('OBO flat file export', () => {
  it('writes the header and Term/Typedef frames', () => {
    const artifact = exportKnowledge(obo, 'obo');
    expect(artifact.mediaType).toBe('text/obo');
    expect(artifact.extension).toBe('obo');
    expect(artifact.text).toBe(
      [
        'format-version: 1.4',
        'data-version: 2026-12-27',
        'ontology: go',
        '',
        '[Term]',
        'id: GO:0000001',
        'name: mitochondrion inheritance',
        'namespace: biological_process',
        'def: "The distribution of \\"mitochondria\\""',
        'synonym: "mitochondrial inheritance" EXACT []',
        'is_a: GO:0048308',
        'relationship: part_of GO:0007005',
        '',
        '[Term]',
        'id: GO:0000002',
        'name: obsolete thing',
        'is_obsolete: true',
        '',
        '[Term]',
        'id: GO:0000003',
        'name: minimal',
        '',
        '[Typedef]',
        'id: part_of',
        'name: part of',
        '',
        '[Typedef]',
        'id: regulates',
        '',
        '[Typedef]',
        'id: old_rel',
        'name: old relation',
        'is_obsolete: true',
        '',
      ].join('\n'),
    );
  });

  it('omits data-version when absent and writes backslash escapes in definitions', () => {
    const artifact = exportKnowledge(
      {
        kind: 'obo',
        document: {
          ontology: 'go',
          terms: [{ id: 'GO:1', name: 'n', definition: 'a\\b' }],
        },
      },
      'obo',
    );
    expect(artifact.text).not.toContain('data-version');
    expect(artifact.text).toContain('def: "a\\\\b"');
    expect(artifact.text).not.toContain('[Typedef]');
    expect(artifact.text).not.toContain('is_obsolete');
  });

  it('refuses line breaks in values, bad ids and an invalid ontology name', () => {
    const base = { ontology: 'go', terms: [] };
    expect(() =>
      exportKnowledge({ kind: 'obo', document: { ...base, dataVersion: 'a\nb' } }, 'obo'),
    ).toThrow('the value of "data-version" contains a line break');
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ...base, terms: [{ id: 'GO:1', name: 'a\nb' }] } },
        'obo',
      ),
    ).toThrow('the value of "name" contains a line break');
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ...base, terms: [{ id: '', name: 'n' }] } },
        'obo',
      ),
    ).toThrow('the term id "" must be a non-empty token');
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ...base, terms: [{ id: 'has space', name: 'n' }] } },
        'obo',
      ),
    ).toThrow('the term id "has space" must be a non-empty token');
    expect(() =>
      exportKnowledge({ kind: 'obo', document: { ...base, typedefs: [{ id: '' }] } }, 'obo'),
    ).toThrow('the typedef id "" must be a non-empty token');
    expect(() =>
      exportKnowledge({ kind: 'obo', document: { ...base, ontology: '' } }, 'obo'),
    ).toThrow('an OBO ontology name must be a non-empty token');
    expect(() =>
      exportKnowledge({ kind: 'obo', document: { ...base, ontology: 'bad name' } }, 'obo'),
    ).toThrow('an OBO ontology name must be a non-empty token');
  });
});

describe('OBO Graphs JSON export', () => {
  it('writes nodes, edges and basic property values', () => {
    const artifact = exportKnowledge(obo, 'obo-graphs-json');
    expect(artifact.mediaType).toBe('application/json');
    expect(JSON.parse(artifact.text)).toEqual({
      graphs: [
        {
          id: 'http://purl.obolibrary.org/obo/go.owl',
          meta: { version: '2026-12-27' },
          nodes: [
            {
              id: 'GO:0000001',
              lbl: 'mitochondrion inheritance',
              type: 'CLASS',
              meta: {
                basicPropertyValues: [
                  {
                    pred: 'http://www.geneontology.org/formats/oboInOwl#hasOBONamespace',
                    val: 'biological_process',
                  },
                  {
                    pred: 'http://purl.obolibrary.org/obo/IAO_0000115',
                    val: 'The distribution of "mitochondria"',
                  },
                  {
                    pred: 'http://www.geneontology.org/formats/oboInOwl#hasExactSynonym',
                    val: 'mitochondrial inheritance',
                  },
                ],
              },
            },
            {
              id: 'GO:0000002',
              lbl: 'obsolete thing',
              type: 'CLASS',
              meta: {
                basicPropertyValues: [
                  { pred: 'http://www.w3.org/2002/07/owl#deprecated', val: 'true' },
                ],
              },
            },
            { id: 'GO:0000003', lbl: 'minimal', type: 'CLASS' },
            { id: 'part_of', lbl: 'part of', type: 'PROPERTY' },
            { id: 'regulates', type: 'PROPERTY' },
            {
              id: 'old_rel',
              lbl: 'old relation',
              type: 'PROPERTY',
              meta: {
                basicPropertyValues: [
                  { pred: 'http://www.w3.org/2002/07/owl#deprecated', val: 'true' },
                ],
              },
            },
          ],
          edges: [
            { subj: 'GO:0000001', pred: 'is_a', obj: 'GO:0048308' },
            { subj: 'GO:0000001', pred: 'part_of', obj: 'GO:0007005' },
          ],
        },
      ],
    });
  });

  it('omits meta when there is no data version and marks an obsolete typedef', () => {
    const artifact = exportKnowledge(
      {
        kind: 'obo',
        document: { ontology: 'go', terms: [], typedefs: [{ id: 'legacy', obsolete: true }] },
      },
      'obo-graphs-json',
    );
    const parsed = JSON.parse(artifact.text) as {
      graphs: { meta?: unknown; nodes: { meta?: unknown }[] }[];
    };
    expect(parsed.graphs[0]?.meta).toBeUndefined();
    expect(parsed.graphs[0]?.nodes[0]?.meta).toEqual({
      basicPropertyValues: [{ pred: 'http://www.w3.org/2002/07/owl#deprecated', val: 'true' }],
    });
  });

  it('refuses an invalid ontology name or term id and a non-obo input', () => {
    expect(() =>
      exportKnowledge({ kind: 'obo', document: { ontology: '', terms: [] } }, 'obo-graphs-json'),
    ).toThrow('an OBO ontology name must be a non-empty token');
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ontology: 'go', terms: [{ id: 'a b', name: 'n' }] } },
        'obo-graphs-json',
      ),
    ).toThrow('the term id "a b" must be a non-empty token');
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ontology: 'go', terms: [], typedefs: [{ id: '' }] } },
        'obo-graphs-json',
      ),
    ).toThrow('the typedef id "" must be a non-empty token');
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'obo')).toThrow(
      'the obo exporter reads an obo input',
    );
    expect(() =>
      exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'obo-graphs-json'),
    ).toThrow('the obo-graphs-json exporter reads an obo input');
  });
});

describe('OKF trust signals and log', () => {
  it('writes sources, usage_window, generated, verified, status and lifecycle fields', () => {
    const artifact = exportKnowledge(
      {
        kind: 'okf',
        bundle: {
          title: 'Trusted bundle',
          log: [
            {
              date: '2026-05-22',
              entries: ['**Update**: Added a metric.', '**Creation**: First cut.'],
            },
            { date: '2026-05-15', entries: ['**Initialization**: Bundle created.'] },
          ],
          concepts: [
            {
              slug: 'metrics/mrr',
              type: 'metric',
              title: 'MRR',
              description: 'Recurring revenue',
              resource: 'https://example.com/resources/mrr',
              tags: ['finance'],
              sources: [
                {
                  resource: 'https://example.com/schema',
                  id: 'ga4-schema',
                  title: 'GA4 schema',
                  author: 'team:ga4-docs',
                  usageCount: 5000,
                  lastModified: '2026-05-30T00:00:00Z',
                },
                { resource: 'queries/mrr.sql' },
              ],
              usageWindow: { from: '2026-06-01T00:00:00Z', to: '2026-06-30' },
              generated: { by: 'reference_agent/gemini-2.5-pro', at: '2026-06-20T22:53:05Z' },
              verified: [
                { by: 'human:ahormati', at: '2026-06-25T09:00:00Z' },
                { by: 'process:finance-nightly', at: '2026-06-26T02:00:00Z' },
              ],
              status: 'deprecated',
              supersededBy: '/metrics/gross-margin.md',
              staleAfter: '2026-09-23T00:00:00Z',
              body: 'Definition.',
            },
          ],
        },
      },
      'okf',
    );
    expect(artifact.files['concepts/metrics/mrr.md']).toBe(
      [
        '---',
        'type: "metric"',
        'title: "MRR"',
        'description: "Recurring revenue"',
        'resource: "https://example.com/resources/mrr"',
        'sources:',
        '  - resource: "https://example.com/schema"',
        '    id: "ga4-schema"',
        '    title: "GA4 schema"',
        '    author: "team:ga4-docs"',
        '    usage_count: 5000',
        '    last_modified: "2026-05-30T00:00:00Z"',
        '  - resource: "queries/mrr.sql"',
        'usage_window:',
        '  from: "2026-06-01T00:00:00Z"',
        '  to: "2026-06-30"',
        'generated:',
        '  by: "reference_agent/gemini-2.5-pro"',
        '  at: "2026-06-20T22:53:05Z"',
        'verified:',
        '  - by: "human:ahormati"',
        '    at: "2026-06-25T09:00:00Z"',
        '  - by: "process:finance-nightly"',
        '    at: "2026-06-26T02:00:00Z"',
        'status: deprecated',
        'superseded_by: "/metrics/gross-margin.md"',
        'stale_after: "2026-09-23T00:00:00Z"',
        'tags: ["finance"]',
        '---',
        '',
        '# MRR',
        '',
        'Definition.',
        '',
      ].join('\n'),
    );
    expect(artifact.files['log.md']).toBe(
      [
        '# Directory Update Log',
        '',
        '## 2026-05-22',
        '* **Update**: Added a metric.',
        '* **Creation**: First cut.',
        '',
        '## 2026-05-15',
        '* **Initialization**: Bundle created.',
        '',
      ].join('\n'),
    );
    expect(artifact.entry).toBe('index.md');
  });

  it('omits empty verified lists, single-sided usage windows and optional generated timestamps', () => {
    const artifact = exportKnowledge(
      {
        kind: 'okf',
        bundle: {
          concepts: [
            {
              slug: 'a',
              type: 'note',
              sources: [],
              verified: [],
              usageWindow: { to: '2026-06-30' },
              generated: { by: 'agent/v1' },
              status: 'stable',
              body: 'x',
            },
            { slug: 'b', type: 'note', usageWindow: { from: '2026-06-01' }, body: 'y' },
          ],
        },
      },
      'okf',
    );
    const file = artifact.files['concepts/a.md'] ?? '';
    expect(artifact.files['concepts/b.md']).toContain('usage_window:\n  from: "2026-06-01"');
    expect(file).not.toContain('sources:');
    expect(file).not.toContain('verified:');
    expect(file).toContain('usage_window:\n  to: "2026-06-30"');
    expect(file).toContain('generated:\n  by: "agent/v1"');
    expect(file).toContain('status: stable');
    expect(artifact.files['log.md']).toBeUndefined();
  });

  it('refuses invalid trust signals and log shapes by name', () => {
    const conceptOf = (extra: Record<string, unknown>) => ({
      kind: 'okf' as const,
      bundle: {
        concepts: [{ slug: 'c', type: 'note', body: 'x', ...extra }],
      },
    });
    const cases: { input: unknown; error: string }[] = [
      { input: conceptOf({ resource: '  ' }), error: 'concept "c" has an empty resource' },
      {
        input: conceptOf({ sources: [{ resource: ' ' }] }),
        error: 'a source of concept "c" has an empty resource',
      },
      {
        input: conceptOf({ sources: [{ resource: 'r', lastModified: 'yesterday' }] }),
        error: 'sources[].last_modified "yesterday" is not an RFC 3339 date or date-time',
      },
      {
        input: conceptOf({ usageWindow: {} }),
        error: 'the usage_window of concept "c" names neither from nor to',
      },
      {
        input: conceptOf({ usageWindow: { from: 'soon' } }),
        error: 'usage_window.from "soon" is not an RFC 3339 date or date-time',
      },
      {
        input: conceptOf({ usageWindow: { to: 'later' } }),
        error: 'usage_window.to "later" is not an RFC 3339 date or date-time',
      },
      {
        input: conceptOf({ generated: { by: ' ' } }),
        error: 'generated.by of concept "c" must be non-empty',
      },
      {
        input: conceptOf({ generated: { by: 'a', at: 'now' } }),
        error: 'generated.at "now" is not an RFC 3339 date or date-time',
      },
      {
        input: conceptOf({ verified: [{ by: ' ', at: '2026-06-25' }] }),
        error: 'a verified event of concept "c" needs a non-empty by and at',
      },
      {
        input: conceptOf({ verified: [{ by: 'a', at: ' ' }] }),
        error: 'a verified event of concept "c" needs a non-empty by and at',
      },
      {
        input: conceptOf({ verified: [{ by: 'a', at: 'someday' }] }),
        error: 'verified[].at "someday" is not an RFC 3339 date or date-time',
      },
      {
        input: conceptOf({ status: 'published' }),
        error: 'status "published" is not draft, stable or deprecated',
      },
      { input: conceptOf({ supersededBy: ' ' }), error: 'superseded_by " " is not a safe path' },
      {
        input: conceptOf({ supersededBy: 'a/../b' }),
        error: 'superseded_by "a/../b" is not a safe path',
      },
      {
        input: conceptOf({ supersededBy: 'a\\b' }),
        error: 'superseded_by "a\\b" is not a safe path',
      },
      {
        input: conceptOf({ supersededBy: 'a//b' }),
        error: 'superseded_by "a//b" is not a safe path',
      },
      {
        input: conceptOf({ staleAfter: 'later' }),
        error: 'stale_after "later" is not an RFC 3339 date or date-time',
      },
      {
        input: { kind: 'okf', bundle: { concepts: [], log: [] } },
        error: 'log must carry at least one dated group',
      },
      {
        input: {
          kind: 'okf',
          bundle: { concepts: [], log: [{ date: '2026/05/22', entries: ['x'] }] },
        },
        error: 'log date "2026/05/22" is not YYYY-MM-DD',
      },
      {
        input: {
          kind: 'okf',
          bundle: { concepts: [], log: [{ date: '2026-05-22', entries: [] }] },
        },
        error: 'log group "2026-05-22" has no entries',
      },
      {
        input: {
          kind: 'okf',
          bundle: { concepts: [], log: [{ date: '2026-05-22', entries: ['  '] }] },
        },
        error: 'a log entry for "2026-05-22" must be one non-blank line',
      },
      {
        input: {
          kind: 'okf',
          bundle: { concepts: [], log: [{ date: '2026-05-22', entries: ['a\nb'] }] },
        },
        error: 'a log entry for "2026-05-22" must be one non-blank line',
      },
    ];
    for (const entry of cases) {
      expect(() => exportKnowledge(entry.input as never, 'okf')).toThrow(entry.error);
    }
  });
});

describe('OBO Graphs YAML export', () => {
  it('writes the same basic graph as block-style YAML', () => {
    const artifact = exportKnowledge(obo, 'obo-graphs-yaml');
    expect(artifact.mediaType).toBe('application/yaml');
    expect(artifact.extension).toBe('yaml');
    expect(artifact.entry).toBe('output.yaml');
    expect(artifact.text).toBe(
      [
        'graphs:',
        '  - id: "http://purl.obolibrary.org/obo/go.owl"',
        '    meta:',
        '      version: "2026-12-27"',
        '    nodes:',
        '      - id: "GO:0000001"',
        '        lbl: "mitochondrion inheritance"',
        '        type: "CLASS"',
        '        meta:',
        '          basicPropertyValues:',
        '            - pred: "http://www.geneontology.org/formats/oboInOwl#hasOBONamespace"',
        '              val: "biological_process"',
        '            - pred: "http://purl.obolibrary.org/obo/IAO_0000115"',
        '              val: "The distribution of \\"mitochondria\\""',
        '            - pred: "http://www.geneontology.org/formats/oboInOwl#hasExactSynonym"',
        '              val: "mitochondrial inheritance"',
        '      - id: "GO:0000002"',
        '        lbl: "obsolete thing"',
        '        type: "CLASS"',
        '        meta:',
        '          basicPropertyValues:',
        '            - pred: "http://www.w3.org/2002/07/owl#deprecated"',
        '              val: "true"',
        '      - id: "GO:0000003"',
        '        lbl: "minimal"',
        '        type: "CLASS"',
        '      - id: "part_of"',
        '        lbl: "part of"',
        '        type: "PROPERTY"',
        '      - id: "regulates"',
        '        type: "PROPERTY"',
        '      - id: "old_rel"',
        '        lbl: "old relation"',
        '        type: "PROPERTY"',
        '        meta:',
        '          basicPropertyValues:',
        '            - pred: "http://www.w3.org/2002/07/owl#deprecated"',
        '              val: "true"',
        '    edges:',
        '      - subj: "GO:0000001"',
        '        pred: "is_a"',
        '        obj: "GO:0048308"',
        '      - subj: "GO:0000001"',
        '        pred: "part_of"',
        '        obj: "GO:0007005"',
        '',
      ].join('\n'),
    );
  });

  it('renders empty node and edge lists and omits meta without a data version', () => {
    const artifact = exportKnowledge(
      { kind: 'obo', document: { ontology: 'go', terms: [] } },
      'obo-graphs-yaml',
    );
    expect(artifact.text).toBe(
      [
        'graphs:',
        '  - id: "http://purl.obolibrary.org/obo/go.owl"',
        '    nodes: []',
        '    edges: []',
        '',
      ].join('\n'),
    );
  });

  it('refuses an invalid ontology or term id and a non-obo input', () => {
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ontology: 'bad name', terms: [] } },
        'obo-graphs-yaml',
      ),
    ).toThrow('an OBO ontology name must be a non-empty token');
    expect(() =>
      exportKnowledge(
        { kind: 'obo', document: { ontology: 'go', terms: [{ id: 'a b', name: 'n' }] } },
        'obo-graphs-yaml',
      ),
    ).toThrow('the term id "a b" must be a non-empty token');
    expect(() =>
      exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'obo-graphs-yaml'),
    ).toThrow('the obo-graphs-yaml exporter reads an obo input');
  });
});
