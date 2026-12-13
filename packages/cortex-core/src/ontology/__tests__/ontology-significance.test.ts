/**
 * The paired instrument: exact values worked out from the binomial, and a gate whose four reasons all occur.
 *
 * The p-values below are arithmetic, not readings: `2 × 0.5^9` is `0.00390625`, and `(1 + 4) / 16 × 2`
 * is `0.625`. If the tail ever starts being computed by an approximation, these numbers move.
 */

import * as significance from '../significance.js';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ALPHA,
  DEFAULT_SEED,
  GATE_MEANING,
  GATE_REASONS,
  PAIRED_METHOD,
  admitPairedGate,
  bootstrapDelta,
  mcnemarExact,
  pairedRates,
  readPairs,
  type GateReason,
  type PairedPair,
} from '../significance.js';

function pairs(gained: number, lost: number, both = 0): readonly PairedPair[] {
  const built: PairedPair[] = [];
  for (let at = 0; at < gained; at += 1) built.push({ baseline: false, feature: true });
  for (let at = 0; at < lost; at += 1) built.push({ baseline: true, feature: false });
  for (let at = 0; at < both; at += 1) built.push({ baseline: true, feature: true });
  return Object.freeze(built);
}

function read(input: unknown): readonly PairedPair[] {
  const reading = readPairs(input);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.pairs;
}

describe('the exact McNemar p-value', () => {
  it('is two tails of a fair coin over the discordant pairs', () => {
    expect(mcnemarExact(9, 0)).toBeCloseTo(2 * 0.5 ** 9, 15);
    expect(mcnemarExact(0, 9)).toBeCloseTo(mcnemarExact(9, 0), 15);
    expect(mcnemarExact(1, 3)).toBeCloseTo((2 * (1 + 4)) / 16, 15);
  });

  it('reports no evidence when the arms agree on every question', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
  });

  it('caps the doubled tail at one, because a p-value above one is not a p-value', () => {
    expect(mcnemarExact(5, 5)).toBe(1);
    expect(mcnemarExact(50, 50)).toBe(1);
  });

  it('reports no evidence for a count that is not a count', () => {
    expect(mcnemarExact(-1, 3)).toBe(1);
    expect(mcnemarExact(1.5, 3)).toBe(1);
  });

  it('agrees with itself in the region an ablation lives in', () => {
    // Ten gains against two losses over twelve questions: p ≈ 0.0386, which is the kind of verdict a
    // feature has to earn before the gate will look at its interval.
    const p = mcnemarExact(2, 10);
    expect(p).toBeCloseTo((2 * (1 + 12 + 66)) / 4096, 12);
    expect(p).toBeLessThan(0.05);
  });
});

describe('reading the pairs', () => {
  it('refuses a value that is not a list', () => {
    const reading = readPairs({ baseline: true });
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.problems[0]?.problem).toBe('not-a-list');
      expect(reading.problems[0]?.path).toBe('$');
    }
  });

  it('refuses an entry that is not a pair, and one with an arm missing', () => {
    const notPair = readPairs([null]);
    expect(notPair.ok).toBe(false);
    if (!notPair.ok) {
      expect(notPair.problems[0]?.problem).toBe('not-a-pair');
      expect(notPair.problems[0]?.detail).toContain('null');
    }
    const listEntry = readPairs([[]]);
    expect(listEntry.ok).toBe(false);
    if (!listEntry.ok) expect(listEntry.problems[0]?.detail).toContain('a list');
    const notBoolean = readPairs([{ baseline: true, feature: 1 }]);
    expect(notBoolean.ok).toBe(false);
    if (!notBoolean.ok) expect(notBoolean.problems[0]?.problem).toBe('not-a-boolean');
  });

  it('returns every pair when all of them are pairs', () => {
    expect(read([{ baseline: true, feature: false }])).toHaveLength(1);
  });
});

describe('the rates', () => {
  it('counts both arms, the difference, and the two discordant directions', () => {
    const rates = pairedRates(pairs(2, 1, 3));
    expect(rates.baseline).toBeCloseTo(4 / 6, 12);
    expect(rates.feature).toBeCloseTo(5 / 6, 12);
    expect(rates.delta).toBeCloseTo(1 / 6, 12);
    expect(rates.baselineOnly).toBe(1);
    expect(rates.featureOnly).toBe(2);
  });

  it('reports zero rates for no pairs rather than dividing by zero', () => {
    expect(pairedRates([])).toEqual({
      baseline: 0,
      feature: 0,
      delta: 0,
      baselineOnly: 0,
      featureOnly: 0,
    });
  });
});

describe('the bootstrap interval', () => {
  it('contains the point estimate and is reproducible from its seed', () => {
    const observed = pairs(6, 0, 3);
    const first = bootstrapDelta(observed, { resamples: 400, seed: 7 });
    const again = bootstrapDelta(observed, { resamples: 400, seed: 7 });
    expect(again).toEqual(first);
    expect(first.lower).toBeLessThanOrEqual(first.delta);
    expect(first.delta).toBeLessThanOrEqual(first.upper);
    expect(first.resamples).toBe(400);
    expect(first.seed).toBe(7);
  });

  it('collapses to the point estimate when every pair agrees', () => {
    const flat = bootstrapDelta(pairs(0, 0, 5), { resamples: 50 });
    expect(flat).toEqual({ delta: 0, lower: 0, upper: 0, resamples: 50, seed: DEFAULT_SEED });
  });

  it('reports zeros for no pairs, with the seed it was asked for', () => {
    expect(bootstrapDelta([], { resamples: 10, seed: 3 })).toEqual({
      delta: 0,
      lower: 0,
      upper: 0,
      resamples: 10,
      seed: 3,
    });
  });

  it('moves with the data: a bigger gain has a higher lower bound', () => {
    const small = bootstrapDelta(pairs(9, 0, 21), { resamples: 500, seed: 11 });
    const large = bootstrapDelta(pairs(30, 0, 0), { resamples: 500, seed: 11 });
    expect(large.lower).toBeGreaterThan(small.lower);
    expect(large.delta).toBeGreaterThan(small.delta);
  });

  it('narrows the interval as the sample grows', () => {
    const narrow = bootstrapDelta(pairs(90, 0, 210), { resamples: 500, seed: 5 });
    const wide = bootstrapDelta(pairs(9, 0, 21), { resamples: 500, seed: 5 });
    expect(narrow.upper - narrow.lower).toBeLessThan(wide.upper - wide.lower);
  });
});

describe('the gate', () => {
  it('accepts a gain the test and the interval both support', () => {
    const verdict = admitPairedGate(pairs(9, 0));
    expect(verdict.accepted).toBe(true);
    expect(verdict.reason).toBe('accepted');
    expect(verdict.pValue).toBeCloseTo(2 * 0.5 ** 9, 15);
    expect(verdict.delta).toBe(1);
    expect(verdict.interval.lower).toBe(1);
    expect(verdict.discordant).toEqual({ baselineOnly: 0, featureOnly: 9 });
    expect(verdict.pairs).toBe(9);
    expect(verdict.alpha).toBe(DEFAULT_ALPHA);
    expect(verdict.method).toBe(PAIRED_METHOD);
  });

  it('refuses when the two arms agree on every question', () => {
    const verdict = admitPairedGate(pairs(0, 0, 12));
    expect(verdict.accepted).toBe(false);
    expect(verdict.reason).toBe('no-discordant-pairs');
    expect(verdict.pValue).toBe(1);
  });

  it('refuses a difference the discordant pairs cannot support', () => {
    const verdict = admitPairedGate(pairs(3, 1));
    expect(verdict.reason).toBe('below-alpha');
    expect(verdict.pValue).toBeCloseTo(0.625, 12);
  });

  it('refuses an interval that does not exclude no change, even when the test is significant', () => {
    // Nine losses and no gain: the test is decisive at 0.0039 and the change is a regression, so the
    // interval is bounded away from zero on the wrong side and the gate still will not accept it.
    const verdict = admitPairedGate(pairs(0, 9));
    expect(verdict.pValue).toBeLessThan(0.05);
    expect(verdict.reason).toBe('interval-touches-zero');
    expect(verdict.accepted).toBe(false);
    expect(verdict.delta).toBe(-1);
  });

  it('carries the alpha it was asked for, and refuses at a stricter level', () => {
    const strict = admitPairedGate(pairs(9, 0), { alpha: 0.001 });
    expect(strict.alpha).toBe(0.001);
    expect(strict.reason).toBe('below-alpha');
    expect(strict.accepted).toBe(false);
  });

  it('reaches every reason in the enum, which is what makes the vocabulary complete', () => {
    const seen = new Set<GateReason>(
      [
        admitPairedGate(pairs(9, 0)),
        admitPairedGate(pairs(0, 0, 4)),
        admitPairedGate(pairs(3, 1)),
        admitPairedGate(pairs(0, 9)),
      ].map((verdict) => verdict.reason),
    );
    expect([...seen].sort()).toEqual([...GATE_REASONS].sort());
    for (const reason of GATE_REASONS) expect(GATE_MEANING[reason].length).toBeGreaterThan(20);
  });
});

describe('the approximation that is not here', () => {
  it('carries the floor it would have needed, so the absence is a claim and not an omission', () => {
    expect(PAIRED_METHOD.approximationFloor).toBe(25);
    expect(PAIRED_METHOD.test).toBe('exact-mcnemar-two-sided');
    expect(PAIRED_METHOD.note).toContain('valid at every sample size');
  });

  it('exports nothing that returns an approximation', () => {
    // "Refused by construction": there is no function a caller could reach that would give them a
    // chi-square p-value on nine discordant pairs, so the failure cannot happen by accident.
    const names = Object.keys(significance);
    expect(names.filter((name) => /chi|square/iu.test(name))).toEqual([]);
  });
});
