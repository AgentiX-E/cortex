/**
 * Strict TDD for verifiable feedback-score provenance (issue #1 gate 3).
 *
 * The defect this suite is written against: the pre-dispatch reach gate reads a
 * SELF-REPORTED string `scoreSource: "host-observed"` from a report. Any runner can
 * write that string while its calibration score is still the fixed decision-time
 * prior `confidence * sourceTrust * recency`. Fitting and deciding on the same
 * utility is circular (issue #1 gap 2) -- it cannot move a decision, so a paid
 * effect dispatch would be unattributable. The gate that authorizes CNY 3.57 was
 * therefore decorative: it confirmed a label, not a fact.
 *
 * The honest discriminator is a DATA RELATION no caller can assert by fiat:
 *   - `ReadEvent.score` is the utility the reader saw at decision time (the prior).
 *   - `FeedbackEvent.score` is the utility the host observed post-hoc.
 * If, for every labelled item, the feedback score equals the read-time score, the
 * host fed back the very prior the gate decided on -> circular -> 'fixed-prior'.
 * If at least one labelled feedback score DIFFERS from its read-time score, the
 * host injected an external observation (adoption / task outcome) -> 'host-observed'.
 * This is the TIDE (arXiv:2609.37544) principle: a retrieved item that did not
 * change the decision earns no credit; only divergence is real signal.
 *
 * RED first: the module under test does not exist yet.
 */
import { describe, expect, it } from 'vitest';
import type { FeedbackEvent } from '../feedback/ingest.js';
import type { ReadEvent } from '../credit/eligibility.js';

import { scoreProvenance, type ScoreProvenance } from '../feedback/provenance.js';

const read = (memoryId: string, score: number, at = 100): ReadEvent => ({
  memoryId,
  score,
  at,
});

const feedback = (
  memoryId: string,
  signal: 'helpful' | 'misled' | 'neutral',
  score: number,
  id = 'f1',
): FeedbackEvent => ({ id, memoryId, signal, score, at: 200 });

describe('RED: scoreProvenance derives provenance from data, not a claim', () => {
  it('exports a function returning the five-field provenance shape', () => {
    const p: ScoreProvenance = scoreProvenance([], []);
    expect(p).toEqual({
      labelled: 0,
      comparable: 0,
      divergent: 0,
      unmatched: 0,
      source: 'unverifiable',
    });
  });

  it('labels with no matching read are unmatched, not comparable', () => {
    const p = scoreProvenance([feedback('m1', 'helpful', 0.9)], [read('other', 0.3)]);
    expect(p.labelled).toBe(1);
    expect(p.unmatched).toBe(1);
    expect(p.comparable).toBe(0);
    expect(p.source).toBe('unverifiable');
  });

  it('a feedback score identical to the read-time prior is circular (fixed-prior)', () => {
    // The host copied the decision-time utility back as feedback: fit and decide
    // use the same number, so the calibrator cannot move this decision.
    const p = scoreProvenance(
      [feedback('m1', 'helpful', 0.3, 'f1'), feedback('m2', 'misled', 0.7, 'f2')],
      [read('m1', 0.3), read('m2', 0.7)],
    );
    expect(p.labelled).toBe(2);
    expect(p.comparable).toBe(2);
    expect(p.divergent).toBe(0);
    expect(p.source).toBe('fixed-prior');
  });

  it('one divergent labelled feedback proves host-observed provenance', () => {
    // m1's host-observed score (0.9) differs from the read-time prior (0.3):
    // an external observation entered the chain. m2 still matches.
    const p = scoreProvenance(
      [feedback('m1', 'helpful', 0.9, 'f1'), feedback('m2', 'misled', 0.7, 'f2')],
      [read('m1', 0.3), read('m2', 0.7)],
    );
    expect(p.comparable).toBe(2);
    expect(p.divergent).toBe(1);
    expect(p.source).toBe('host-observed');
  });

  it('neutral feedback never counts as a label (no calibration signal)', () => {
    const p = scoreProvenance(
      [feedback('m1', 'neutral', 0.9), feedback('m2', 'neutral', 0.1, 'f2')],
      [read('m1', 0.3), read('m2', 0.7)],
    );
    expect(p.labelled).toBe(0);
    expect(p.source).toBe('unverifiable');
  });

  it('any differing score among repeated reads of one memory counts as divergence', () => {
    // The same memory was read twice at two different utilities. A host verdict
    // matching neither proves it used an observation beyond the read-time values.
    const p = scoreProvenance(
      [feedback('m1', 'helpful', 0.9)],
      [read('m1', 0.3, 100), read('m1', 0.6, 150)],
    );
    expect(p.comparable).toBe(1);
    expect(p.divergent).toBe(1);
    expect(p.source).toBe('host-observed');
  });
});
