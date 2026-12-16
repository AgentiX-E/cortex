/**
 * Scoring denominator reconciliation, counted outcomes, and the fixed paired-report instruments.
 */

import { describe, expect, it } from 'vitest';

import {
  OUTCOME_LABELS,
  clusterBootstrap,
  cohenDz,
  finalizeResult,
  holmAdjust,
  passAtK,
  reconcileDenominator,
  signFlipExact,
} from '../index.js';

describe('denominator reconciliation and finalised outcomes', () => {
  it('accepts a plan that scores every corpus item exactly once', () => {
    expect(reconcileDenominator([{ id: 'a' }, { id: 'b' }], ['a', 'b'])).toEqual({
      ok: true,
      count: 2,
    });
  });

  it('refuses bad inputs, duplicate scores, unknown items and missing scores', () => {
    expect(reconcileDenominator([], 'nope')).toEqual({ ok: false, code: 'bad-input' });
    expect(reconcileDenominator([], [1])).toEqual({ ok: false, code: 'bad-input' });
    expect(reconcileDenominator('nope', [])).toEqual({ ok: false, code: 'bad-input' });
    expect(reconcileDenominator([null], ['a'])).toEqual({ ok: false, code: 'bad-input' });
    expect(reconcileDenominator([{ id: '' }], ['a'])).toEqual({ ok: false, code: 'bad-input' });
    expect(reconcileDenominator([{ id: 'a' }, { id: 'a' }], ['a'])).toEqual({
      ok: false,
      code: 'duplicate-score',
    });
    expect(reconcileDenominator([{ id: 'z' }], ['a'])).toEqual({ ok: false, code: 'unknown-item' });
    expect(reconcileDenominator([], ['a'])).toEqual({ ok: false, code: 'missing-score' });
  });

  it('counts every outcome and scores only correct as 1', () => {
    for (const label of OUTCOME_LABELS) {
      const result = finalizeResult({ id: 'q1', result: label });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.record.score).toBe(label === 'correct' ? 1 : 0);
        expect(result.record.counted).toBe(true);
        expect(result.record.result).toBe(label);
      }
    }
    expect(finalizeResult(null)).toEqual({ ok: false, code: 'bad-outcome' });
    expect(finalizeResult({ id: '', result: 'correct' })).toEqual({
      ok: false,
      code: 'bad-outcome',
    });
    expect(finalizeResult({ id: 'q', result: 'skipped' })).toEqual({
      ok: false,
      code: 'unknown-outcome',
    });
    expect(finalizeResult({ id: 'q', result: 5 })).toEqual({ ok: false, code: 'unknown-outcome' });
  });
});

describe('Holm step-down adjustment', () => {
  it('adjusts monotonically and keeps the input order', () => {
    expect(holmAdjust([])).toEqual({ ok: true, adjusted: [] });
    expect(holmAdjust([0.01, 0.04, 0.03])).toEqual({ ok: true, adjusted: [0.03, 0.06, 0.06] });
    expect(holmAdjust([0.5, 0.5])).toEqual({ ok: true, adjusted: [1, 1] });
    expect(holmAdjust([0.02, 0.02])).toEqual({ ok: true, adjusted: [0.04, 0.04] });
  });

  it('refuses non-p-values', () => {
    expect(holmAdjust('nope')).toEqual({ ok: false, code: 'bad-p-value' });
    expect(holmAdjust([Number.NaN])).toEqual({ ok: false, code: 'bad-p-value' });
    expect(holmAdjust([-0.01])).toEqual({ ok: false, code: 'bad-p-value' });
    expect(holmAdjust([1.01])).toEqual({ ok: false, code: 'bad-p-value' });
  });
});

describe('cluster bootstrap', () => {
  it('reports the observed delta and a seeded interval', () => {
    const constant = clusterBootstrap([0.5, 0.5], { resamples: 20, seed: 1, alpha: 0.05 });
    expect(constant).toEqual({ ok: true, delta: 0.5, lower: 0.5, upper: 0.5, resamples: 20 });
    const defaults = clusterBootstrap([0.1, 0.3, 0.2], {});
    expect(defaults.ok).toBe(true);
    if (!defaults.ok) return;
    expect(defaults.resamples).toBe(2000);
    expect(defaults.delta).toBeCloseTo(0.2, 12);
    expect(defaults.lower).toBeLessThanOrEqual(defaults.delta);
    expect(defaults.upper).toBeGreaterThanOrEqual(defaults.delta);
    const spread = clusterBootstrap([0, 1], { resamples: 50, seed: 7 });
    if (!spread.ok) return;
    expect(spread.lower).toBeLessThan(spread.delta);
    const weirdSeed = clusterBootstrap([0, 1], { resamples: 5, seed: Number.POSITIVE_INFINITY });
    expect(weirdSeed.ok).toBe(true);
  });

  it('refuses malformed input, an empty cluster list and bad options', () => {
    expect(clusterBootstrap('nope', {})).toEqual({ ok: false, code: 'bad-input' });
    expect(clusterBootstrap([], {})).toEqual({ ok: false, code: 'empty-clusters' });
    expect(clusterBootstrap([1], { resamples: 0 })).toEqual({ ok: false, code: 'bad-options' });
    expect(clusterBootstrap([1], { resamples: 1.5 })).toEqual({ ok: false, code: 'bad-options' });
    expect(clusterBootstrap([1], { alpha: 0 })).toEqual({ ok: false, code: 'bad-options' });
    expect(clusterBootstrap([1], { alpha: 1 })).toEqual({ ok: false, code: 'bad-options' });
    expect(clusterBootstrap([1], { alpha: Number.NaN })).toEqual({
      ok: false,
      code: 'bad-options',
    });
  });
});

describe('exact sign flip, dz and pass^k', () => {
  it('computes the exact two-sided sign-flip p-value and refuses more than 16 differences', () => {
    expect(signFlipExact('nope')).toEqual({ ok: false, code: 'bad-input' });
    expect(signFlipExact([0, 0])).toEqual({ ok: true, pValue: 1, n: 0 });
    expect(signFlipExact([1, 1])).toEqual({ ok: true, pValue: 0.5, n: 2 });
    expect(signFlipExact([1, 0, 1])).toEqual({ ok: true, pValue: 0.5, n: 2 });
    expect(signFlipExact(new Array(17).fill(1))).toEqual({
      ok: false,
      code: 'too-many-differences',
    });
  });

  it('computes dz and returns zero for degenerate input', () => {
    expect(cohenDz('nope')).toBe(0);
    expect(cohenDz([1])).toBe(0);
    expect(cohenDz([1, 1, 1])).toBe(0);
    expect(cohenDz([1, 2, 3])).toBeCloseTo(2, 12);
  });

  it('computes pass^k with every loop path', () => {
    expect(passAtK([[true]], 0)).toEqual({ ok: false, code: 'bad-k' });
    expect(passAtK([[true]], 1.5)).toEqual({ ok: false, code: 'bad-k' });
    expect(passAtK('nope', 1)).toEqual({ ok: false, code: 'bad-input' });
    expect(passAtK([[true, 'yes']], 1)).toEqual({ ok: false, code: 'bad-input' });
    expect(passAtK([[true]], 2)).toEqual({ ok: false, code: 'too-few-trials' });
    expect(passAtK([], 1)).toEqual({ ok: true, pass: 0, tasks: 0 });
    expect(
      passAtK(
        [
          [true, true],
          [true, false],
          [false, true],
        ],
        2,
      ),
    ).toEqual({
      ok: true,
      pass: 1 / 3,
      tasks: 3,
    });
  });
});
