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
        sources: ['https://example.com/mrr'],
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
        'tags: ["finance", "mrr"]',
        'sources:',
        '  - "https://example.com/mrr"',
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
