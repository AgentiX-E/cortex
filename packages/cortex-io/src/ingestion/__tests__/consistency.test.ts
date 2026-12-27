/**
 * Gate 2 through the ingestion seam: a declared frame, facts and edges checked element by element,
 * then as one unit, with every verdict — and every finding — the kernel's own.
 *
 * The fixtures are two sentences the knowledge model was reviewed against: one whose relation is a
 * connective (`so`), and one with no connective at all. The refusals exercised are the ones the
 * portal shows in its refusal path: a fact span outside its frame, a fact that is not grounded, an
 * edge whose connective does not license its type, an edge to a fact that is not there, and two
 * facts under one id.
 */

import { describe, expect, it } from 'vitest';

import type { EdgeType, FactType } from '@agentix-e/cortex-core';
import type { KnowledgeEdge, KnowledgeFact, KnowledgeFrame } from '@agentix-e/cortex-core';

import {
  assembleConsistency,
  type ConsistencyInput,
  type ConsistencyOutcome,
} from '../assembly/consistency.js';

/** A frame whose second clause is joined to the first by `so`. */
const CAUSAL_FRAME: KnowledgeFrame = {
  id: 'g00',
  text: "By the way, I just finished an online course on data analysis using Python, so I'm interested in applying my new skills to improve my SEO strategies.",
};

const FIRST: KnowledgeFact = {
  id: 'a1',
  frameId: 'g00',
  text: 'I just finished an online course on data analysis using Python.',
  type: 'event',
  polarity: 'positive',
  modality: 'actual',
  sourceSpan: { start: 12, end: 68 },
  references: [],
};

const SECOND: KnowledgeFact = {
  id: 'a2',
  frameId: 'g00',
  text: 'I am interested in applying my new skills to improve my SEO strategies.',
  type: 'preference',
  polarity: 'positive',
  modality: 'actual',
  sourceSpan: { start: 73, end: 145 },
  references: [],
};

const SO_EDGE: KnowledgeEdge = {
  id: 'causes:a1>a2',
  from: 'a1',
  to: 'a2',
  type: 'causes',
  origin: 'extracted',
  marker: 'so',
  evidenceSpan: { start: 0, end: CAUSAL_FRAME.text.length },
};

function run(overrides: Partial<ConsistencyInput> = {}): ConsistencyOutcome {
  return assembleConsistency({
    frame: CAUSAL_FRAME,
    facts: [FIRST, SECOND],
    edges: [SO_EDGE],
    policy: 'strict',
    ...overrides,
  });
}

function expectRefusal(outcome: ConsistencyOutcome) {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error('expected a refusal');
  return outcome.refusal;
}

describe('assembleConsistency', () => {
  it('accepts a unit whose edge carries the connective the sentence stated', () => {
    const outcome = run();
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.unit.frame).toEqual(CAUSAL_FRAME);
    expect(outcome.unit.facts).toEqual([FIRST, SECOND]);
    expect(outcome.unit.edges).toEqual([SO_EDGE]);
    expect(outcome.unit.unresolved).toEqual([]);
  });

  it('reports every broken fact in one pass with the kernel problem for each', () => {
    const broken: KnowledgeFact[] = [
      { ...FIRST, id: 'bad-span', sourceSpan: { start: 0, end: CAUSAL_FRAME.text.length + 1 } },
      { ...FIRST, id: 'bad-type', type: 'assertion' as FactType },
      { ...FIRST, id: 'bad-frame', frameId: 'other' },
    ];
    const refusal = expectRefusal(run({ facts: broken, edges: [] }));
    expect(refusal.unit).toBeNull();
    expect(refusal.edges).toEqual([]);
    expect(refusal.facts).toEqual([
      {
        id: 'bad-span',
        problem: {
          problem: 'span-outside-frame',
          detail: `fact "bad-span" points at [0, ${CAUSAL_FRAME.text.length + 1}) in a frame of ${CAUSAL_FRAME.text.length} characters`,
        },
      },
      {
        id: 'bad-type',
        problem: {
          problem: 'unknown-type',
          detail: 'fact "bad-type" has type "assertion"',
        },
      },
      {
        id: 'bad-frame',
        problem: {
          problem: 'frame-mismatch',
          detail: 'fact "bad-frame" says frame "other", but was checked against "g00"',
        },
      },
    ]);
  });

  it('reports edge findings beside fact findings, each naming its own element', () => {
    const refusal = expectRefusal(
      run({
        facts: [FIRST, SECOND, { ...SECOND, id: 'bad-frame', frameId: 'other' }],
        edges: [
          // `so` is a causal connective; `before` is temporal, so the marker cannot license it.
          { ...SO_EDGE, id: 'unlicensed', type: 'before' as EdgeType },
          // The endpoint names no fact in the declared set.
          { ...SO_EDGE, id: 'dangling', to: 'a9' },
          // A derived type may exist without a marker, never read off a sentence.
          { ...SO_EDGE, id: 'derived', type: 'supersedes' as EdgeType },
        ],
      }),
    );
    expect(refusal.unit).toBeNull();
    expect(refusal.facts.map((finding) => finding.id)).toEqual(['bad-frame']);
    expect(refusal.edges).toEqual([
      {
        id: 'unlicensed',
        problem: {
          problem: 'unlicensed-type',
          detail:
            'edge "unlicensed" is before, which "so" cannot license; "so" licenses ["before","after","during"]',
        },
      },
      {
        id: 'dangling',
        problem: {
          problem: 'unknown-endpoint',
          detail: 'edge "dangling" names "a9", which is not a fact of this frame',
        },
      },
      {
        id: 'derived',
        problem: {
          problem: 'derived-type-extracted',
          detail: 'edge "derived" is extracted but its type "supersedes" is derived, never read',
        },
      },
    ]);
  });

  it('hands a clean element set to buildKnowledgeUnit, which refuses duplicate ids', () => {
    const refusal = expectRefusal(run({ facts: [FIRST, { ...FIRST }], edges: [] }));
    expect(refusal.facts).toEqual([]);
    expect(refusal.edges).toEqual([]);
    expect(refusal.unit).toEqual({
      problem: 'duplicate-id',
      detail: 'two facts share id "a1"',
    });
  });

  it('refuses an ungrounded fact at the unit stage, not the element stage', () => {
    const invented: KnowledgeFact = {
      ...FIRST,
      id: 'invented',
      text: 'The weather is nice today.',
      sourceSpan: { start: 0, end: 15 },
    };
    const refusal = expectRefusal(run({ facts: [invented], edges: [] }));
    expect(refusal.facts).toEqual([]);
    expect(refusal.unit).toMatchObject({ problem: 'ungrounded' });
  });

  it('refuses a lost connective under strict and records it under record', () => {
    const strict = expectRefusal(run({ edges: [] }));
    expect(strict.unit).toEqual({
      problem: 'unresolved-marker',
      detail:
        'the sentence states "so" (causal) but no fact carries it and no edge licenses it; 1 marker(s) unresolved',
    });

    const record = run({ edges: [], policy: 'record' });
    expect(record.ok).toBe(true);
    if (!record.ok) return;
    expect(record.unit.unresolved).toMatchObject([{ token: 'so', kind: 'causal' }]);
  });
});
