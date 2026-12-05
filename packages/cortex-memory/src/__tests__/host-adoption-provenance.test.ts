/**
 * Strict TDD (issue #1 gate 3, host side): the learning loop must expose a
 * VERIFIABLE score provenance, computed from the read windows a host observed
 * and the feedback events the host reported -- never from a self-reported label.
 *
 * Why this is the last mile: `learning-loop-effect-reach.py` authorizes a paid
 * experiment from a report's `scoreSource` string. That string is a claim. The
 * product loop owns both halves of the underlying fact (the read-time utilities
 * in `#windows` and the post-hoc scores in `#ledger`), so it is the one place that
 * can compute provenance a runner cannot fake by writing a field.
 *
 * RED first: `MemoryLearningLoop.scoreProvenance()` does not exist yet.
 */
import { describe, expect, it } from 'vitest';
import type { ScoreProvenance } from '@agentix-e/cortex-core';

import { MemoryLearningLoop } from '../learning-loop.js';

describe('RED: MemoryLearningLoop exposes verifiable score provenance', () => {
  it('is unverifiable with no reads and no feedback', () => {
    const loop = new MemoryLearningLoop();
    const p: ScoreProvenance = loop.scoreProvenance();
    expect(p.source).toBe('unverifiable');
    expect(divergentCounts(p)).toEqual([0, 0, 0, 0]);
  });

  it('classifies host feedback that diverges from the observed read utility', () => {
    const loop = new MemoryLearningLoop();
    // The host observed utility 0.3 at read time, then reported a post-hoc
    // adoption verdict with score 0.9 -- an external observation entered.
    loop.observeRead('w1', [
      { memoryId: 'm1', at: 100, score: 0.3 },
      { memoryId: 'm2', at: 100, score: 0.7 },
    ]);
    loop.recordFeedback({
      id: 'f1',
      memoryId: 'm1',
      signal: 'helpful',
      score: 0.9,
      at: 200,
    });
    loop.recordFeedback({
      id: 'f2',
      memoryId: 'm2',
      signal: 'misled',
      score: 0.7,
      at: 200,
    });
    const p = loop.scoreProvenance();
    expect(p.labelled).toBe(2);
    expect(p.comparable).toBe(2);
    expect(p.divergent).toBe(1); // only m1 diverged (0.9 vs 0.3)
    expect(p.source).toBe('host-observed');
  });

  it('reports circular fixed-prior when every feedback equals the read utility', () => {
    const loop = new MemoryLearningLoop();
    loop.observeRead('w1', [{ memoryId: 'm1', at: 100, score: 0.3 }]);
    loop.recordFeedback({
      id: 'f1',
      memoryId: 'm1',
      signal: 'helpful',
      score: 0.3,
      at: 200,
    });
    expect(loop.scoreProvenance().source).toBe('fixed-prior');
  });

  it('a self-reported label cannot promote unverifiable data', () => {
    // Even though the host might claim "host-observed" elsewhere, with no
    // feedback and no reads the loop can only report 'unverifiable'.
    const loop = new MemoryLearningLoop();
    loop.observeRead('w1', [{ memoryId: 'm1', at: 100, score: 0.5 }]);
    expect(loop.scoreProvenance().source).toBe('unverifiable');
  });
});

function divergentCounts(p: ScoreProvenance): number[] {
  return [p.labelled, p.comparable, p.divergent, p.unmatched];
}
