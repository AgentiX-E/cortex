/**
 * RED: product-side adoption bridge on MemoryLearningLoop (issue #1 gate 3).
 *
 * The design doc promises "a host can now supply the signal gate 3 was designed
 * to verify", but until now a host had to duplicate the census tool's threshold
 * and reason-to-signal mapping by hand. This bridge is the product entry: a host
 * hands over what the reader produced (answer) and was shown (turns); the loop
 * computes the adoption, maps it to a validated feedback signal, and records it
 * through gap 1's ledger. It also gives the three adoption types a real product
 * caller instead of an export-census orphan.
 *
 * These tests are written against the intended API before any implementation.
 */
import { describe, expect, it } from 'vitest';
import { createMemory } from '@agentix-e/cortex-core';

import { MemoryLearningLoop } from '../learning-loop.js';

const FULL_TURNS = [
  'user: I studied Business Administration at the university.',
  'user: My degree was in Business Administration.',
];
const FULL_ANSWER = 'Business Administration';

describe('RED: MemoryLearningLoop.recordAdoption', () => {
  it('returns the adoption and records a helpful verdict when a turn explains the answer', () => {
    const loop = new MemoryLearningLoop();
    const adoption = loop.recordAdoption(
      { answer: FULL_ANSWER, turns: FULL_TURNS },
      { id: 'f1', memoryId: 'm1', at: 2 },
    );
    expect(adoption.score).toBe(1);
    expect(adoption.reason).toBe('adopted');
    expect(loop.census().feedback.helpful).toBe(1);
    expect(loop.census().feedback.misled).toBe(0);
  });

  it('records a misled verdict when the answer is not adopted at the threshold', () => {
    const loop = new MemoryLearningLoop();
    // Answer content tokens appear in only one of four tokens in the turn.
    loop.recordAdoption(
      { answer: 'alpha beta gamma delta', turns: ['user: alpha'] },
      { id: 'f2', memoryId: 'm2', at: 2 },
    );
    expect(loop.census().feedback.helpful).toBe(0);
    expect(loop.census().feedback.misled).toBe(1);
  });

  it('treats no-content and no-evidence adoptions as neutral, not a fabricated misled', () => {
    const loop = new MemoryLearningLoop();
    const noContent = loop.recordAdoption(
      { answer: 'the and of', turns: FULL_TURNS },
      { id: 'f3', memoryId: 'm3', at: 2 },
    );
    const noEvidence = loop.recordAdoption(
      { answer: FULL_ANSWER, turns: [] },
      { id: 'f4', memoryId: 'm4', at: 2 },
    );
    expect(noContent.reason).toBe('no-content-tokens');
    expect(noEvidence.reason).toBe('no-evidence');
    const feedback = loop.census().feedback;
    expect(feedback.helpful).toBe(0);
    expect(feedback.misled).toBe(0);
    expect(feedback.neutral).toBe(2);
  });

  it('honours a custom threshold and rejects a non-finite or out-of-range threshold', () => {
    const loop = new MemoryLearningLoop();
    loop.recordAdoption(
      { answer: 'alpha beta', turns: ['user: alpha beta'] },
      { id: 'f5', memoryId: 'm5', at: 2, threshold: 0.5 },
    );
    expect(loop.census().feedback.helpful).toBe(1);
    expect(() =>
      loop.recordAdoption(
        { answer: 'alpha beta', turns: ['user: alpha beta'] },
        { id: 'f6', memoryId: 'm6', at: 2, threshold: 1.5 },
      ),
    ).toThrow();
    expect(() =>
      loop.recordAdoption(
        { answer: 'alpha beta', turns: ['user: alpha beta'] },
        { id: 'f7', memoryId: 'm7', at: 2, threshold: Number.NaN },
      ),
    ).toThrow();
  });

  it('is structurally non-circular: an evaluator correct flag cannot enter the verdict', () => {
    const loop = new MemoryLearningLoop();
    // A caller smuggling `correct: true` onto the input must not change the
    // signal: it is derived only from answer/turns adoption.
    loop.recordAdoption({ answer: FULL_ANSWER, turns: ['user: unrelated content'] }, {
      id: 'f8',
      memoryId: 'm8',
      at: 2,
      correct: true,
    } as never);
    expect(loop.census().feedback.helpful).toBe(0);
    expect(loop.census().feedback.misled).toBe(1);
  });

  it('never marks zero adoption helpful, even at threshold 0', () => {
    const loop = new MemoryLearningLoop();
    // Turns were shown (hadEvidence) but the answer's content tokens appear in
    // none of them -> reason 'no-evidence', score 0. A zero-coverage answer did
    // NOT use the displayed evidence, so it must be misled rather than helpful.
    // A host explicitly configuring threshold 0 must not turn that into a
    // maximal positive verdict (which would push memory value to 1 on settle).
    loop.recordAdoption(
      { answer: 'alpha beta gamma', turns: ['user: unrelated content here'] },
      { id: 'f10', memoryId: 'm10', at: 2, threshold: 0 },
    );
    expect(loop.census().feedback.helpful).toBe(0);
    expect(loop.census().feedback.misled).toBe(1);
  });

  it('the recorded verdict drives host-observed provenance without a hand-built FeedbackEvent', () => {
    const loop = new MemoryLearningLoop();
    loop.observeRead('w1', [{ memoryId: 'm9', at: 1, score: 0.1 }]);
    loop.recordAdoption(
      { answer: FULL_ANSWER, turns: FULL_TURNS },
      { id: 'f9', memoryId: 'm9', at: 2, taskId: 'task9' },
    );
    const p = loop.scoreProvenance();
    expect(p.labelled).toBe(1);
    expect(p.divergent).toBe(1);
    expect(p.source).toBe('host-observed');
  });

  it('carries a predictedScore through to the calibration axis and TD baseline', () => {
    // RED: recordAdoption writes adoption.score into `score` (post-hoc). A host
    // that knows the machine's read-time utility must be able to pass it as
    // `predictedScore` so calibration and credit stay on the decision domain.
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w-pred', [{ memoryId: 'm-pred', at: 1, score: 0.2 }]);
    loop.recordAdoption(
      { answer: FULL_ANSWER, turns: FULL_TURNS },
      { id: 'f-pred', memoryId: 'm-pred', at: 2, predictedScore: 0.2 },
    );
    // The calibrator must be fitted on 0.2 (read-time), not 1.0 (adoption).
    // With a single label the Platt slope is 0, so the calibrated probability
    // equals the base rate for both inputs; assert via the TD credit instead,
    // which is observable: helpful with baseline 0.2 -> +0.8 on the trace.
    const store = new Map([['m-pred', createMemory({ id: 'm-pred', content: 'a', value: 0.5 })]]);
    const report = loop.settle(store);
    expect(report.applied).toBe(1);
    // 0.5 + clamp(+0.8) -> 1.0 (clamped). A post-hoc baseline of 1.0 would give
    // delta 0 and leave the value at 0.5, so this distinguishes the two.
    expect(store.get('m-pred')!.value).toBe(1);
    // Provenance still compares the post-hoc adoption (1.0) to the read (0.2).
    expect(loop.scoreProvenance().source).toBe('host-observed');
  });

  it('rejects a non-finite predictedScore in the verdict input', () => {
    const loop = new MemoryLearningLoop();
    expect(() =>
      loop.recordAdoption(
        { answer: FULL_ANSWER, turns: FULL_TURNS },
        { id: 'f-bad', memoryId: 'm-bad', at: 2, predictedScore: Number.NaN },
      ),
    ).toThrow(/predictedScore/);
  });
});
