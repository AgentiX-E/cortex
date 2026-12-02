/**
 * Strict TDD for issue #1 gap 2: delayed credit assignment via eligibility
 * traces. RED first -- the module under test does not exist yet, so this file
 * must fail to import.
 *
 * The defect class these tests exist to catch is a delayed outcome being
 * attributed to the wrong memory, or a corrupted value being written back:
 *   - processing the read window in arrival order instead of time order
 *     assigns the trace to the wrong items when events arrive out of order;
 *   - an accumulating trace lets a frequently-read item exceed eligibility 1,
 *     so one feedback verdict is amplified and swamps the item that actually
 *     produced the outcome;
 *   - an unclamped credit pushes `MemoryValue.value` outside its [0, 1] scale,
 *     and a NaN delta sticks there through every later update.
 * All are "looks fine, corrupts silently" failures of the kind guarded at the
 * boundary in §236.70-73 and gap 1.
 */
import { describe, it, expect } from 'vitest';
import {
  eligibilityTrace,
  feedbackDelta,
  assignCredit,
  applyCredit,
  attributedCalibrationSamples,
  fitAttributedCalibrator,
  type ReadEvent,
  type TraceOptions,
} from '../credit/eligibility.js';
import { createMemory } from '../domain/memory.js';
import type { FeedbackEvent, FeedbackSignal } from '../feedback/ingest.js';

const read = (memoryId: string, at: number, score = 0.5): ReadEvent => ({ memoryId, at, score });
const event = (over: Partial<FeedbackEvent> = {}): FeedbackEvent => ({
  id: 'e1',
  memoryId: 'm1',
  signal: 'helpful',
  score: 0.8,
  at: 1000,
  ...over,
});

describe('RED: the eligibility credit module exists and is strongly typed', () => {
  it('exports trace, delta, attribution, application and the calibration bridge', () => {
    expect(typeof eligibilityTrace).toBe('function');
    expect(typeof feedbackDelta).toBe('function');
    expect(typeof assignCredit).toBe('function');
    expect(typeof applyCredit).toBe('function');
    expect(typeof attributedCalibrationSamples).toBe('function');
    expect(typeof fitAttributedCalibrator).toBe('function');
  });
});

describe('eligibilityTrace (a delayed outcome is scoped to the read window)', () => {
  it('gives a single accessed memory eligibility 1 by default', () => {
    const e = eligibilityTrace([read('m1', 1)]);
    expect(e.get('m1')).toBe(1);
  });

  it('decays earlier accesses by gamma*lambda while the latest stays at 1', () => {
    const e = eligibilityTrace([read('m1', 1), read('m2', 2)], { lambda: 0.5, gamma: 1 });
    expect(e.get('m1')).toBeCloseTo(0.5, 12);
    expect(e.get('m2')).toBe(1);
  });

  it('processes the window in time order, so arrival order cannot change the trace', () => {
    const chronological = eligibilityTrace([read('m1', 1), read('m2', 2)], { lambda: 0.5 });
    const reversed = eligibilityTrace([read('m2', 2), read('m1', 1)], { lambda: 0.5 });
    expect(reversed.get('m1')).toBeCloseTo(chronological.get('m1')!, 12);
    expect(reversed.get('m2')).toBeCloseTo(chronological.get('m2')!, 12);
  });

  it('keeps a stable order for equal timestamps (tie broken by arrival)', () => {
    const a = eligibilityTrace([read('m1', 1), read('m2', 1)], { lambda: 0.5 });
    const b = eligibilityTrace([read('m2', 1), read('m1', 1)], { lambda: 0.5 });
    // The later-arriving item in each input is the last access and stays at 1.
    expect(a.get('m2')).toBe(1);
    expect(a.get('m1')).toBeCloseTo(0.5, 12);
    expect(b.get('m1')).toBe(1);
    expect(b.get('m2')).toBeCloseTo(0.5, 12);
  });

  it('with lambda 0 retains only the most recent access', () => {
    const e = eligibilityTrace([read('m1', 1), read('m2', 2)], { lambda: 0 });
    expect(e.get('m1')).toBe(0);
    expect(e.get('m2')).toBe(1);
  });

  it('applies gamma as an extra per-step discount', () => {
    const e = eligibilityTrace([read('m1', 1), read('m2', 2)], { lambda: 1, gamma: 0.5 });
    expect(e.get('m1')).toBeCloseTo(0.5, 12);
  });

  it('accumulates eligibility above 1 only when explicitly asked', () => {
    const replaced = eligibilityTrace([read('m1', 1), read('m1', 2)], {
      lambda: 0.5,
      mode: 'replace',
    });
    const accumulated = eligibilityTrace([read('m1', 1), read('m1', 2)], {
      lambda: 0.5,
      mode: 'accumulate',
    });
    expect(replaced.get('m1')).toBe(1);
    expect(accumulated.get('m1')).toBeCloseTo(1.5, 12);
    expect(accumulated.get('m1')!).toBeGreaterThan(1);
  });

  it('returns an empty trace for an empty window', () => {
    expect(eligibilityTrace([]).size).toBe(0);
  });

  const badOptions: Array<[string, TraceOptions, RegExp]> = [
    ['NaN lambda', { lambda: Number.NaN }, /lambda/],
    ['lambda above 1', { lambda: 1.1 }, /lambda/],
    ['negative gamma', { gamma: -0.1 }, /gamma/],
    ['Infinity gamma', { gamma: Number.POSITIVE_INFINITY }, /gamma/],
    ['unknown mode', { mode: 'decay' as 'replace' | 'accumulate' }, /mode/],
  ];
  for (const [label, options, pattern] of badOptions) {
    it(`refuses ${label}`, () => {
      expect(() => eligibilityTrace([read('m1', 1)], options)).toThrow(pattern);
    });
  }

  const badReads: Array<[string, ReadEvent, RegExp]> = [
    ['NaN score', read('m1', 1, Number.NaN), /score/],
    ['out-of-range score', read('m1', 1, 1.2), /score/],
    ['non-finite time', read('m1', Number.POSITIVE_INFINITY), /at/],
    ['blank memoryId', read('   ', 1), /memoryId/],
  ];
  for (const [label, r, pattern] of badReads) {
    it(`refuses ${label}`, () => {
      expect(() => eligibilityTrace([r])).toThrow(pattern);
    });
  }

  it('returns a defensive map that cannot mutate a later recomputation', () => {
    const first = eligibilityTrace([read('m1', 1)]) as Map<string, number>;
    first.set('m1', 999);
    first.set('injected', 42);
    expect(eligibilityTrace([read('m1', 1)]).get('m1')).toBe(1);
    expect(eligibilityTrace([read('m1', 1)]).has('injected')).toBe(false);
  });
});

describe('feedbackDelta (a verdict is a reward prediction error)', () => {
  it('helpful above expectation is a positive delta, misled a negative one', () => {
    expect(feedbackDelta(event({ signal: 'helpful', score: 0.8 }))).toBeCloseTo(0.2, 12);
    expect(feedbackDelta(event({ signal: 'misled', score: 0.6 }))).toBeCloseTo(-0.6, 12);
  });

  it('neutral has no prediction error even when the score is high', () => {
    expect(feedbackDelta(event({ signal: 'neutral', score: 0.9 }))).toBe(0);
  });

  it('scales the delta by the verdict weight', () => {
    expect(feedbackDelta(event({ signal: 'helpful', score: 0.5, weight: 0.5 }))).toBeCloseTo(
      0.25,
      12,
    );
  });

  it('treats an omitted weight as 1', () => {
    expect(feedbackDelta(event({ signal: 'helpful', score: 0.5 }))).toBeCloseTo(0.5, 12);
  });

  const bad: Array<[string, Partial<FeedbackEvent>, RegExp]> = [
    ['NaN score', { score: Number.NaN }, /score/],
    ['non-finite weight', { weight: Number.POSITIVE_INFINITY }, /weight/],
    ['negative weight', { weight: -0.2 }, /weight/],
    ['unknown signal', { signal: 'maybe' as FeedbackSignal }, /signal/],
  ];
  for (const [label, over, pattern] of bad) {
    it(`refuses ${label}`, () => {
      expect(() => feedbackDelta(event(over))).toThrow(pattern);
    });
  }
});

describe('assignCredit (attribute one delta across the trace)', () => {
  const trace = new Map([
    ['m1', 1],
    ['m2', 0.5],
  ]);

  it('multiplies the delta by each eligibility', () => {
    const credit = assignCredit(trace, 0.2);
    expect(credit.get('m1')).toBeCloseTo(0.2, 12);
    expect(credit.get('m2')).toBeCloseTo(0.1, 12);
  });

  it('clamps credit to the configured symmetric limit', () => {
    const credit = assignCredit(trace, 5, { clamp: 1 });
    expect(credit.get('m1')).toBe(1);
    expect(credit.get('m2')).toBe(1);
    expect(assignCredit(trace, -5, { clamp: 0.5 }).get('m1')).toBe(-0.5);
  });

  it('refuses a non-finite delta and a non-positive clamp', () => {
    expect(() => assignCredit(trace, Number.NaN)).toThrow(/delta/);
    expect(() => assignCredit(trace, 1, { clamp: 0 })).toThrow(/clamp/);
  });

  it('refuses corrupted eligibility rather than propagating NaN', () => {
    expect(() => assignCredit(new Map([['m1', Number.NaN]]), 1)).toThrow(/eligibility/);
    expect(() => assignCredit(new Map([['m1', -1]]), 1)).toThrow(/eligibility/);
  });
});

describe('applyCredit (write attributed value back without breaking the [0,1] scale)', () => {
  it('adds credit to the target memory value', () => {
    const m = createMemory({ id: 'm1', content: 'x', value: 0.4 });
    const store = new Map([[m.id, m]]);
    const report = applyCredit(store, new Map([['m1', 0.2]]));
    expect(m.value).toBeCloseTo(0.6, 12);
    expect(report.applied).toBe(1);
  });

  it('clamps an update that would exceed 1 or drop below 0 and counts it', () => {
    const high = createMemory({ id: 'hi', content: 'x', value: 0.95 });
    const low = createMemory({ id: 'lo', content: 'y', value: 0.05 });
    const store = new Map([
      [high.id, high],
      [low.id, low],
    ]);
    const report = applyCredit(
      store,
      new Map([
        ['hi', 0.2],
        ['lo', -0.3],
      ]),
    );
    expect(high.value).toBe(1);
    expect(low.value).toBe(0);
    expect(report.clamped).toBe(2);
  });

  it('skips credit for a memory that is no longer in the store', () => {
    const report = applyCredit(new Map(), new Map([['gone', 0.5]]));
    expect(report.skipped).toBe(1);
    expect(report.applied).toBe(0);
  });

  it('refuses a NaN credit rather than writing it into the value', () => {
    const m = createMemory({ id: 'm1', content: 'x', value: 0.4 });
    expect(() => applyCredit(new Map([[m.id, m]]), new Map([['m1', Number.NaN]]))).toThrow(
      /credit/,
    );
    expect(m.value).toBe(0.4);
  });
});

describe('gap 2 -> gap 3 bridge (attributed values become calibration labels)', () => {
  const reads = [read('m1', 1, 0.2), read('m2', 2, 0.8), read('m3', 3, 0.5)];

  it('labels positive credit useful, negative credit not useful, zero credit skipped', () => {
    const samples = attributedCalibrationSamples(
      reads,
      new Map([
        ['m1', 0.3],
        ['m2', -0.2],
        ['m3', 0],
      ]),
    );
    expect(samples).toEqual([
      { score: 0.2, label: true },
      { score: 0.8, label: false },
    ]);
  });

  it('skips credit ids that are not in the read window', () => {
    expect(attributedCalibrationSamples(reads, new Map([['unknown', 0.5]]))).toEqual([]);
  });

  it('fits a callable calibrator straight from attributed feedback', () => {
    const calibrator = fitAttributedCalibrator(
      [read('m1', 1, 0.1), read('m2', 2, 0.9)],
      new Map([
        ['m1', -0.5],
        ['m2', 0.5],
      ]),
    );
    expect(typeof calibrator).toBe('function');
    expect(Number.isFinite(calibrator(0.5))).toBe(true);
    expect(calibrator(0.9)).toBeGreaterThan(calibrator(0.1));
  });
});
