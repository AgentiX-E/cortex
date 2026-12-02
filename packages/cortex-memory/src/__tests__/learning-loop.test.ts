/**
 * Strict TDD for the product-side learning loop that closes issue #1's
 * feedback -> credit -> calibration chain inside cortex-memory. RED first --
 * the module under test does not exist yet, so this file must fail to import.
 *
 * This is the composition layer the three gaps lacked: a host records the
 * read window that produced an answer, reports a post-hoc verdict, and settles
 * the verdict back into the value store. The defect classes these tests exist
 * to catch are orchestration bugs that the pure core functions cannot see:
 *   - settling twice would apply the same credit twice and drift the value;
 *   - a verdict whose clock predates a read window must not retroactively
 *     capture that window (temporal inversion);
 *   - a verdict about m1 must not consume credit from a window that only read
 *     m2 (wrong-subject attribution);
 *   - with no labelled feedback there is no honest calibrator to hand back.
 * All are "looks fine, corrupts silently" failures of the kind guarded in
 * cortex-core's gap 1/2 boundaries (§236.76-77).
 */
import { describe, it, expect } from 'vitest';
import { MemoryLearningLoop, type LearningOptions } from '../learning-loop.js';
import {
  createMemory,
  type FeedbackEvent,
  type MemoryValue,
  type ReadEvent,
} from '@agentix-e/cortex-core';

const read = (memoryId: string, at: number, score = 0.5): ReadEvent => ({ memoryId, at, score });
const verdict = (over: Partial<FeedbackEvent> = {}): FeedbackEvent => ({
  id: 'f1',
  memoryId: 'm1',
  signal: 'helpful',
  score: 0.8,
  at: 200,
  ...over,
});
const store = (): Map<string, MemoryValue> =>
  new Map([
    ['m1', createMemory({ id: 'm1', content: 'a', value: 0.4 })],
    ['m2', createMemory({ id: 'm2', content: 'b', value: 0.4 })],
  ]);

describe('RED: the product learning loop exists and is strongly typed', () => {
  it('exports a class with the orchestration surface', () => {
    const loop = new MemoryLearningLoop();
    expect(typeof loop.observeRead).toBe('function');
    expect(typeof loop.recordFeedback).toBe('function');
    expect(typeof loop.settle).toBe('function');
    expect(typeof loop.calibrator).toBe('function');
    expect(typeof loop.census).toBe('function');
  });
});

describe('observation and feedback ingestion', () => {
  it('records a read window and a verdict, reflected in the census', () => {
    const loop = new MemoryLearningLoop();
    loop.observeRead('w1', [read('m1', 100, 0.8)]);
    loop.recordFeedback(verdict());
    const c = loop.census();
    expect(c.windows).toBe(1);
    expect(c.feedback.accepted).toBe(1);
    expect(c.settled).toBe(0);
  });

  it('refuses a duplicate read-window id', () => {
    const loop = new MemoryLearningLoop();
    loop.observeRead('w1', [read('m1', 100)]);
    expect(() => loop.observeRead('w1', [read('m2', 101)])).toThrow(/window/);
    expect(loop.census().windows).toBe(1);
  });

  it('refuses an empty or blank window id', () => {
    expect(() => new MemoryLearningLoop().observeRead('', [read('m1', 100)])).toThrow(/id/);
    expect(() => new MemoryLearningLoop().observeRead('   ', [read('m1', 100)])).toThrow(/id/);
  });

  it('refuses an empty read window', () => {
    expect(() => new MemoryLearningLoop().observeRead('w1', [])).toThrow(/empty/);
  });

  it('refuses a non-finite read clock', () => {
    expect(() =>
      new MemoryLearningLoop().observeRead('w1', [read('m1', Number.POSITIVE_INFINITY)]),
    ).toThrow(/at/);
  });

  it('passes through feedback validation (a NaN verdict is refused)', () => {
    const loop = new MemoryLearningLoop();
    const outcome = loop.recordFeedback(verdict({ score: Number.NaN }));
    expect(outcome.ok).toBe(false);
    expect(loop.census().feedback.invalid).toBe(1);
  });

  it('returns a defensive snapshot of windows that cannot mutate the loop', () => {
    const loop = new MemoryLearningLoop();
    const snapshot = loop.readWindow('w1');
    loop.observeRead('w1', [read('m1', 100)]);
    expect(snapshot).toBeUndefined();
    const w = loop.readWindow('w1')!;
    (w.reads as ReadEvent[]).push(read('m2', 200));
    expect(loop.readWindow('w1')!.reads.length).toBe(1);
  });
});

describe('settle (attribute a verdict to its read window)', () => {
  it('credits the memories in the latest window at or before the verdict time', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w1', [read('m1', 100, 0.8), read('m2', 101, 0.6)]);
    loop.recordFeedback(
      verdict({ id: 'f1', memoryId: 'm1', signal: 'helpful', score: 0.8, at: 200 }),
    );
    const s = store();
    const report = loop.settle(s);
    expect(report.processed).toBe(1);
    // TD(lambda): the verdict about m1 is attributed across the whole window by
    // eligibility. m2 was read last (eligibility 1), m1 decayed to 0.5 (lambda
    // 0.5); delta = (1 - 0.8) = 0.2 -> m1 +0.1, m2 +0.2 from a 0.4 base.
    expect(s.get('m1')!.value).toBeCloseTo(0.5, 10);
    expect(s.get('m2')!.value).toBeCloseTo(0.6, 10);
    expect(report.applied).toBe(2);
  });

  it('uses the latest eligible window, not an earlier one', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('old', [read('m1', 10, 0.8)]);
    loop.observeRead('new', [read('m1', 150, 0.8)]);
    loop.recordFeedback(verdict({ at: 200 }));
    const s = store();
    loop.settle(s);
    // The 'new' window has m1 as its most recent access, so eligibility 1.
    expect(s.get('m1')!.value).toBeCloseTo(0.6, 10);
  });

  it('is idempotent: a second settle does not apply credit again', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w1', [read('m1', 100, 0.8)]);
    loop.recordFeedback(verdict());
    const s = store();
    loop.settle(s);
    const afterFirst = s.get('m1')!.value;
    const second = loop.settle(s);
    expect(second.processed).toBe(0);
    expect(second.alreadySettled).toBe(1);
    expect(s.get('m1')!.value).toBe(afterFirst);
    expect(loop.census().settled).toBe(1);
  });

  it('does not retroactively capture a window stamped after the verdict (temporal inversion)', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.recordFeedback(verdict({ at: 50 }));
    loop.observeRead('future', [read('m1', 100, 0.8)]);
    const s = store();
    const report = loop.settle(s);
    expect(report.unattributable).toBe(1);
    expect(s.get('m1')!.value).toBe(0.4);
  });

  it('does not attribute a verdict to a window that never read its memory', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w1', [read('m2', 100, 0.5)]);
    loop.recordFeedback(verdict({ memoryId: 'm1' }));
    const s = store();
    const report = loop.settle(s);
    expect(report.unattributable).toBe(1);
    expect(s.get('m1')!.value).toBe(0.4);
  });

  it('counts credit for a memory the store no longer holds as skipped', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w1', [read('m1', 100, 0.8), read('gone', 101, 0.5)]);
    loop.recordFeedback(verdict());
    const s = store(); // no 'gone'
    const report = loop.settle(s);
    expect(report.skipped).toBe(1);
    expect(report.applied).toBe(1);
  });

  it('aggregates multiple verdicts into one settlement', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w1', [read('m1', 100, 0.8)]);
    loop.recordFeedback(verdict({ id: 'f1', signal: 'helpful', score: 0.8, at: 200 }));
    loop.recordFeedback(verdict({ id: 'f2', signal: 'misled', score: 0.6, at: 201 }));
    const s = store();
    const report = loop.settle(s);
    expect(report.processed).toBe(2);
    // delta1 = +0.2, delta2 = -0.6, each on eligibility 1 -> net -0.4 from 0.4 => 0
    expect(s.get('m1')!.value).toBeCloseTo(0, 10);
  });
});

describe('calibration bridge (gap 3) and honest reporting', () => {
  it('returns no calibrator before any labelled feedback', () => {
    expect(new MemoryLearningLoop().calibrator()).toBeUndefined();
  });

  it('returns a callable, monotonic calibrator after mixed labelled feedback', () => {
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.observeRead('w1', [read('m1', 100, 0.1), read('m2', 101, 0.9)]);
    loop.recordFeedback(
      verdict({ id: 'f1', memoryId: 'm1', signal: 'misled', score: 0.1, at: 200 }),
    );
    loop.recordFeedback(
      verdict({ id: 'f2', memoryId: 'm2', signal: 'helpful', score: 0.9, at: 201 }),
    );
    const cal = loop.calibrator();
    expect(typeof cal).toBe('function');
    expect(cal!(0.9)).toBeGreaterThan(cal!(0.1));
  });

  it('surfaces a calibration census count of usable labels', () => {
    const loop = new MemoryLearningLoop();
    loop.recordFeedback(verdict({ id: 'f1', signal: 'helpful', score: 0.8 }));
    loop.recordFeedback(verdict({ id: 'f2', signal: 'neutral', score: 0.5 }));
    expect(loop.census().calibrationLabels).toBe(1);
  });
});

describe('arrival order must not destroy time-valid attribution (root-cause regression)', () => {
  it('still attributes a verdict whose valid window is registered after the verdict', () => {
    // A verdict can arrive before its read window is registered (async hosts,
    // batched flush). When settle() runs with no window yet, the verdict must
    // stay pending -- not be permanently consumed -- so a later-registered
    // window whose latestAt <= verdict.at can still be attributed. The temporal
    // guard lives in #eligibleWindow (window.latestAt > event.at), NOT here.
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.recordFeedback(verdict({ id: 'f1', at: 200 }));
    const s = store();
    const first = loop.settle(s);
    expect(first.unattributable).toBe(1);
    expect(s.get('m1')!.value).toBe(0.4); // nothing attributed yet

    // Register the window AFTER the verdict and after the first settle. Its
    // clock (150) is <= verdict.at (200), so it is a time-valid window.
    loop.observeRead('late-window', [read('m1', 150, 0.8)]);
    const second = loop.settle(s);
    // RED today: the verdict was permanently settled on the first call, so
    // processed=0 and value stays 0.4. Expected after fix: attributed now.
    expect(second.processed).toBe(1);
    expect(s.get('m1')!.value).toBeCloseTo(0.6, 10);
  });

  it('never lets a pending verdict retroactively capture a future window', () => {
    // Keeping an unattributable verdict pending must NOT weaken the temporal
    // inversion guard: a window whose latestAt > verdict.at is still refused.
    const loop = new MemoryLearningLoop({ lambda: 0.5 });
    loop.recordFeedback(verdict({ id: 'f1', at: 50 }));
    const s = store();
    loop.settle(s); // no window yet -> verdict stays pending
    loop.observeRead('future-window', [read('m1', 100, 0.8)]);
    const report = loop.settle(s);
    expect(report.unattributable).toBe(1);
    expect(s.get('m1')!.value).toBe(0.4);
  });
});

describe('option validation fails loudly at construction', () => {
  const bad: Array<[string, LearningOptions, RegExp]> = [
    ['NaN lambda', { lambda: Number.NaN }, /lambda/],
    ['gamma above 1', { gamma: 1.2 }, /gamma/],
    ['zero clamp', { clamp: 0 }, /clamp/],
  ];
  for (const [label, options, pattern] of bad) {
    it(`refuses ${label}`, () => {
      expect(() => new MemoryLearningLoop(options)).toThrow(pattern);
    });
  }
});
