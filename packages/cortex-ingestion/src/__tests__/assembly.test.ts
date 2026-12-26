/**
 * The ontology learning chain over an ingestion bundle, driven through the real kernel functions.
 *
 * Every input the kernel needs beyond the bundle — stopwords, the type space, the edge rules, and
 * an optional external proposal — is a caller declaration, so these tests state them as data and
 * never rely on a number the package picked. The assertions follow the evidence: a candidate span
 * is re-read from the chunk text, a fabricated span is held with its reason, and a malformed stage
 * input stops the chain at the stage that refused it.
 */

import { describe, expect, it } from 'vitest';

import { sliceText } from '@agentix-e/cortex-core/ontology';

import { declareChunkDocuments } from '../assembly/documents.js';
import { assembleLearning, type LearningConfig } from '../assembly/learning.js';
import { ingest } from '../ingest.js';
import type { IngestionBundle } from '../ingest.js';
import type { IngestionPorts, NormalisedChunk } from '../spi/contracts.js';
import type { EdgeRule, TermType } from '@agentix-e/cortex-core/ontology';

const encoder = new TextEncoder();

function portsOf(text: string): IngestionPorts {
  return { readSource: async () => encoder.encode(text) };
}

const ENZYMES =
  '# Enzymes\nkinase is a kind of protease.\nkinase is a kind of protease.\nkinase is a kind of protease.\n';

async function markdownBundle(text = ENZYMES): Promise<IngestionBundle> {
  const outcome = await ingest({ uri: 'corpus.md', tenant: 'T', workspace: 'W' }, portsOf(text));
  if (!outcome.ok) throw new Error(`fixture ingest refused: ${JSON.stringify(outcome.refusals)}`);
  return outcome.bundle;
}

const TYPES: readonly TermType[] = [
  { id: 'enzyme', label: 'Enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
];

const RULES: readonly EdgeRule[] = [
  {
    id: 'is-kind-of',
    kind: 'subsumption',
    relation: 'rdfs:subClassOf',
    cues: ['is a kind of'],
  },
];

/**
 * The stopwords are a caller declaration, and the ones chosen here matter to the reading: leaving
 * `of` or `kind` out would let `kind of protease` become a typed multi-word key that consumes the
 * cue phrase before the rule can read it, and the edge would silently disappear.
 */
const STOPWORDS = ['is', 'a', 'kind', 'of'];

function config(overrides: Partial<LearningConfig> = {}): LearningConfig {
  return { candidates: { stopwords: STOPWORDS }, types: TYPES, rules: RULES, ...overrides };
}

function minimalBundle(chunks: readonly NormalisedChunk[]): IngestionBundle {
  return {
    ref: { uri: 'memory', tenant: 'T', workspace: 'W' },
    sourceHash: '0'.repeat(64),
    formatId: 'test',
    formatVersion: '1',
    chunks,
    anchors: [],
    refusals: [],
  };
}

describe('declareChunkDocuments', () => {
  it('declares each chunk as a document under its own id and text', () => {
    const chunks: NormalisedChunk[] = [
      { id: 'section-0', kind: 'block', span: { start: 0, end: 5 }, text: 'alpha' },
      { id: 'row-1', kind: 'row', span: { start: 6, end: 11 }, text: 'beta!' },
    ];
    const reading = declareChunkDocuments(chunks);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    // The kernel orders documents by identifier so two input orders fingerprint the same corpus.
    expect(reading.documents.documents).toEqual([
      { id: 'row-1', text: 'beta!' },
      { id: 'section-0', text: 'alpha' },
    ]);
    expect(reading.documents.characters).toBe(10);
    expect(reading.documents.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an empty chunk text at the chunk that carried it', () => {
    const reading = declareChunkDocuments([
      { id: 'c0', kind: 'block', span: { start: 0, end: 1 }, text: 'ok' },
      { id: 'c1', kind: 'block', span: { start: 1, end: 1 }, text: '' },
    ]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems.map((problem) => problem.problem)).toContain('empty-text');
  });

  it('refuses two chunks sharing one id', () => {
    const reading = declareChunkDocuments([
      { id: 'c0', kind: 'block', span: { start: 0, end: 1 }, text: 'a' },
      { id: 'c0', kind: 'block', span: { start: 1, end: 2 }, text: 'b' },
    ]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems.map((problem) => problem.problem)).toContain('duplicate-id');
  });
});

describe('assembleLearning', () => {
  it('admits the corpus terms with spans that re-read from the declared documents', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(bundle, config());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { learning } = outcome;
    expect(learning.documents.documents.map((document) => document.id)).toEqual(['section-0']);
    expect(learning.candidates.length).toBeGreaterThanOrEqual(2);
    expect(learning.report.terms.map((term) => term.key)).toEqual(['kinase', 'protease']);
    expect(learning.report.fabricated).toBe(0);
    expect(learning.report.subsumption).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'kinase',
          to: 'protease',
          relation: 'rdfs:subClassOf',
          rule: 'is-kind-of',
        }),
      ]),
    );
    for (const term of learning.report.terms) {
      const document = learning.documents.documents.find((one) => one.id === term.span.docId);
      expect(document).toBeDefined();
      expect(sliceText(document!.text, term.span.start, term.span.end)).toBe(term.key);
    }
  });

  it('holds a callers proposal whose span does not reproduce the key', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(
      bundle,
      config({
        proposal: {
          terms: [
            {
              key: 'kinase',
              form: 'kinase',
              type: 'enzyme',
              span: { docId: 'section-0', start: 0, end: 6 },
            },
          ],
        },
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.learning.report.terms).toEqual([]);
    expect(outcome.learning.report.held.map((term) => term.reason)).toEqual([
      'span-does-not-reproduce-key',
    ]);
  });

  it('refuses a proposal that is not a proposal at the admission stage', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(bundle, config({ proposal: { terms: 'not-a-list' } }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toMatchObject({ stage: 'admission', reason: 'not-a-proposal' });
  });

  it('stops at the documents stage when a chunk cannot be declared', () => {
    const bundle = minimalBundle([
      { id: 'c0', kind: 'block', span: { start: 0, end: 0 }, text: '' },
    ]);
    const outcome = assembleLearning(bundle, config());
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('documents');
  });

  it('stops at the candidates stage when the candidate options are invalid', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(
      bundle,
      config({ candidates: { stopwords: STOPWORDS, minCount: 0 } }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toMatchObject({ stage: 'candidates', reason: 'invalid-options' });
  });

  it('stops at the types stage when the type declaration is not a list', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(bundle, config({ types: 'not-a-list' }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('types');
    if (outcome.refusal.stage !== 'types') return;
    expect(outcome.refusal.problems[0]?.problem).toBe('not-a-list');
  });

  it('stops at the rules stage when an edge rule has no relation', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(
      bundle,
      config({
        rules: [{ id: 'broken', kind: 'relation', relation: '', cues: ['x'] }],
      }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('rules');
    if (outcome.refusal.stage !== 'rules') return;
    expect(outcome.refusal.problems.map((problem) => problem.problem)).toContain('empty-relation');
  });

  it('admits nothing when no declared type cue matches a candidate', async () => {
    const bundle = await markdownBundle();
    const outcome = assembleLearning(
      bundle,
      config({
        types: [{ id: 'zebra', label: 'Zebra', cues: [{ kind: 'equals', text: 'zebra' }] }],
      }),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.learning.typing.typed).toEqual([]);
    expect(outcome.learning.report.terms).toEqual([]);
    expect(outcome.learning.report.subsumption).toEqual([]);
  });
});
