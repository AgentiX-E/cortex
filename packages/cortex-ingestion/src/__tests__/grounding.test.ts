/**
 * The grounding chain over a learning report: declared identifiers in, mentions resolved or held
 * with a reason, and a fabricated count that is a literal `0`.
 *
 * The suite drives the real kernels through a real bundle — ingest, learning, then grounding — so
 * the surfaces the grounder reads are the spellings the corpus actually carried, not fixtures
 * written to match the vocabulary.
 */

import { describe, expect, it } from 'vitest';

import { assembleLearning } from '../assembly/learning.js';
import { assembleGrounding, termMentions, type GroundingOutcome } from '../assembly/grounding.js';
import { ingest } from '../ingest.js';
import type { IngestionBundle } from '../ingest.js';
import type { IngestionPorts } from '../spi/contracts.js';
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

const STOPWORDS = ['is', 'a', 'kind', 'of'];

const IDS = [
  { id: 'GO:0003824', label: 'catalytic activity', aliases: ['enzyme activity'] },
  { id: 'GO:0006468', label: 'protein phosphorylation' },
  { id: 'GO:0008150', label: 'biological process' },
];

function expectOk(outcome: GroundingOutcome) {
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error('expected a grounding');
  return outcome.grounding;
}

describe('assembleGrounding', () => {
  it('grounds by label, by alias and by proposal while preserving the surface as written', () => {
    const grounding = expectOk(
      assembleGrounding(IDS, [
        { surface: 'Biological  Process' },
        { surface: '  Enzyme   Activity ' },
        { surface: 'protein phosphorylation', proposed: 'GO:0006468' },
      ]),
    );
    expect(grounding.report.fabricated).toBe(0);
    expect(grounding.report.total).toBe(3);
    expect(grounding.report.held).toEqual([]);
    expect(grounding.report.grounded).toEqual([
      {
        index: 0,
        surface: 'Biological  Process',
        id: 'GO:0008150',
        label: 'biological process',
        via: 'label',
      },
      {
        index: 1,
        surface: '  Enzyme   Activity ',
        id: 'GO:0003824',
        label: 'catalytic activity',
        via: 'alias',
      },
      {
        index: 2,
        surface: 'protein phosphorylation',
        id: 'GO:0006468',
        label: 'protein phosphorylation',
        via: 'proposed',
      },
    ]);
    expect(grounding.set.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('holds an unknown label, an undeclared identifier and an ambiguous label with their reasons', () => {
    const ambiguous = [
      { id: 'urn:one', label: 'binding' },
      { id: 'urn:two', label: 'binding' },
    ];
    const grounding = expectOk(
      assembleGrounding(ambiguous, [
        { surface: 'kinase' },
        { surface: 'kinase', proposed: 'GO:9999999' },
        { surface: 'binding' },
        'not a mention',
      ]),
    );
    expect(grounding.report.grounded).toEqual([]);
    expect(grounding.report.total).toBe(4);
    expect(grounding.report.fabricated).toBe(0);
    const byIndex = new Map(grounding.report.held.map((one) => [one.index, one]));
    expect(byIndex.get(0)).toMatchObject({ reason: 'unknown-label', surface: 'kinase' });
    // The undeclared identifier is reported back so the caller sees the fabrication it proposed.
    expect(byIndex.get(1)).toMatchObject({
      reason: 'unknown-identifier',
      candidates: ['GO:9999999'],
    });
    expect(byIndex.get(2)).toMatchObject({
      reason: 'ambiguous-label',
      candidates: ['urn:one', 'urn:two'],
    });
    expect(byIndex.get(3)).toMatchObject({ reason: 'not-a-mention', surface: '' });
  });

  it('holds a proposal whose surface is not the label of the identifier it names', () => {
    const grounding = expectOk(
      assembleGrounding(IDS, [{ surface: 'kinase', proposed: 'GO:0003824' }]),
    );
    expect(grounding.report.held).toEqual([
      expect.objectContaining({ reason: 'label-mismatch', candidates: ['GO:0003824'] }),
    ]);
    expect(grounding.report.fabricated).toBe(0);
  });

  it('refuses a declaration that is not a list before any mention is read', () => {
    const outcome = assembleGrounding({ id: 'GO:0003824' }, [{ surface: 'kinase' }]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('ids');
    if (outcome.refusal.stage !== 'ids') return;
    expect(outcome.refusal.problems).toEqual([
      expect.objectContaining({ path: '$', problem: 'not-a-list' }),
    ]);
  });

  it('refuses a declaration with one bad entry and names the path', () => {
    const outcome = assembleGrounding([{ id: '', label: 'catalytic activity' }], []);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal.stage).toBe('ids');
    if (outcome.refusal.stage !== 'ids') return;
    expect(outcome.refusal.problems).toEqual([
      expect.objectContaining({ path: '$[0].id', problem: 'empty-identifier' }),
    ]);
  });

  it('refuses mentions that are not a list at the mentions stage', () => {
    const outcome = assembleGrounding(IDS, { surface: 'kinase' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.refusal).toMatchObject({ stage: 'mentions', reason: 'not-a-list' });
  });

  it('fingerprints a set the same way whatever order the identifiers were declared in', () => {
    const forward = expectOk(assembleGrounding(IDS, []));
    const reversed = expectOk(assembleGrounding([...IDS].reverse(), []));
    expect(reversed.set.fingerprint).toBe(forward.set.fingerprint);
    expect(forward.report).toEqual({ grounded: [], held: [], fabricated: 0, total: 0 });
  });
});

describe('termMentions', () => {
  it('reads the admitted terms as mention surfaces and grounds them against the declared set', async () => {
    const bundle = await markdownBundle();
    const learned = assembleLearning(bundle, {
      candidates: { stopwords: STOPWORDS },
      types: TYPES,
      rules: RULES,
    });
    expect(learned.ok).toBe(true);
    if (!learned.ok) return;

    const mentions = termMentions(learned.learning.report);
    expect(mentions).toEqual([{ surface: 'kinase' }, { surface: 'protease' }]);

    const grounding = expectOk(
      assembleGrounding(
        [
          { id: 'urn:enzyme:kinase', label: 'kinase' },
          { id: 'urn:enzyme:protease', label: 'protease', aliases: ['peptidase'] },
          { id: 'urn:enzyme:lipase', label: 'lipase' },
        ],
        mentions,
      ),
    );
    expect(grounding.report.grounded.map((one) => one.id)).toEqual([
      'urn:enzyme:kinase',
      'urn:enzyme:protease',
    ]);
    expect(grounding.report.held).toEqual([]);
    expect(grounding.report.total).toBe(learned.learning.report.terms.length);
    expect(grounding.report.fabricated).toBe(0);
  });
});
