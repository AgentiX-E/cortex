/**
 * Strict TDD for the SF-AMS strategic-forgetting core (arXiv:2607.22562).
 * These tests pin the formulas AND their pathological edges: division-by-zero in
 * min-max normalisation, non-negative clamping of the survival potential,
 * binary usage signals, NaN/Infinity rejection, purity and deterministic ties.
 */
import { describe, it, expect } from 'vitest';
import {
  compositeImportance,
  diversityFactor,
  survivalPotential,
  strategicEvict,
} from '../value/utility-survival.js';

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);

// noUncheckedIndexedAccess makes arr[i] a `number | undefined`. A test helper
// that throws at runtime if the element is missing keeps the assertion typed as
// number without a non-null assertion that would hide an empty-result regression.
function nth(values: readonly number[], i: number): number {
  const value = values[i];
  if (value === undefined) throw new Error(`expected a number at index ${i}, got ${String(value)}`);
  return value;
}

describe('compositeImportance (CIS: alpha*salience + (1-alpha)*entity prior, min-max normalised)', () => {
  it('maps the minimum raw score to 0 and the maximum to 1', () => {
    // Tiny epsilon keeps the paper's (max-min+epsilon) denominator while making
    // the endpoints numerically 0 and 1 for this assertion.
    const out = compositeImportance(
      [
        { salience: 0.2, entityWeight: 0 },
        { salience: 0.8, entityWeight: 0 },
        { salience: 0.5, entityWeight: 0 },
      ],
      { epsilon: 1e-12 },
    );
    expect(nth(out, 0)).toBe(0);
    close(nth(out, 1), 1); // index 1 has salience 0.8, the maximum
    expect(nth(out, 2)).toBeGreaterThan(0); // index 2 is the middle value
    expect(nth(out, 2)).toBeLessThan(1);
  });

  it('alpha=1 uses salience only; alpha=0 uses the entity prior only', () => {
    const items = [
      { salience: 0.9, entityWeight: 0.1 },
      { salience: 0.1, entityWeight: 0.9 },
    ];
    const salienceOnly = compositeImportance(items, { alpha: 1, epsilon: 1e-12 });
    const entityOnly = compositeImportance(items, { alpha: 0, epsilon: 1e-12 });
    close(nth(salienceOnly, 0), 1); // high salience wins
    expect(nth(entityOnly, 0)).toBe(0); // but loses on entity prior
    close(nth(entityOnly, 1), 1);
  });

  it('interpolates monotonically with alpha between the two signals', () => {
    const items = [
      { salience: 0.9, entityWeight: 0.1 },
      { salience: 0.1, entityWeight: 0.9 },
    ];
    const low = compositeImportance(items, { alpha: 0.1 });
    const high = compositeImportance(items, { alpha: 0.9 });
    expect(nth(high, 0)).toBeGreaterThan(nth(low, 0));
  });

  it('returns all zeros (never NaN) when every raw score is equal -- the epsilon floor', () => {
    const out = compositeImportance([
      { salience: 0.4, entityWeight: 0.1 },
      { salience: 0.4, entityWeight: 0.1 },
    ]);
    expect(out).toEqual([0, 0]);
    expect(out.every(Number.isFinite)).toBe(true);
  });

  it('returns an empty array for empty input rather than throwing', () => {
    expect(compositeImportance([])).toEqual([]);
  });

  it('rejects alpha outside [0,1]', () => {
    const items = [{ salience: 0.5, entityWeight: 0.5 }];
    expect(() => compositeImportance(items, { alpha: -0.1 })).toThrow(/alpha/);
    expect(() => compositeImportance(items, { alpha: 1.1 })).toThrow(/alpha/);
  });

  it('rejects a non-positive epsilon', () => {
    const items = [{ salience: 0.5, entityWeight: 0.5 }];
    expect(() => compositeImportance(items, { epsilon: 0 })).toThrow(/epsilon/);
    expect(() => compositeImportance(items, { epsilon: -1 })).toThrow(/epsilon/);
  });

  it('rejects NaN / Infinity salience', () => {
    expect(() => compositeImportance([{ salience: NaN, entityWeight: 0 }])).toThrow(/salience/);
    expect(() =>
      compositeImportance([{ salience: Number.POSITIVE_INFINITY, entityWeight: 0 }]),
    ).toThrow(/salience/);
  });

  it('rejects salience outside [0,1] and negative entity weight', () => {
    expect(() => compositeImportance([{ salience: 1.2, entityWeight: 0 }])).toThrow(/salience/);
    expect(() => compositeImportance([{ salience: 0.5, entityWeight: -1 }])).toThrow(/entity/);
  });

  it('does not mutate its input (purity)', () => {
    const items = Object.freeze([
      Object.freeze({ salience: 0.2, entityWeight: 0.1 }),
      Object.freeze({ salience: 0.8, entityWeight: 0.3 }),
    ]);
    expect(() => compositeImportance(items)).not.toThrow();
    expect(items[0]!.salience).toBe(0.2); // two frozen elements; index 0 exists
  });
});

describe('diversityFactor (Psi_div = 1 + alpha_div * tanh(beta * (tau - Sim)))', () => {
  it('returns exactly 1 at the similarity threshold', () => {
    close(diversityFactor(0.5, { tau: 0.5 }), 1);
  });

  it('reinforces novel memories (Sim < tau) and penalises redundant ones (Sim > tau)', () => {
    expect(diversityFactor(0.1, { tau: 0.5 })).toBeGreaterThan(1);
    expect(diversityFactor(0.9, { tau: 0.5 })).toBeLessThan(1);
  });

  it('is monotonically decreasing in similarity', () => {
    let prev = Number.POSITIVE_INFINITY;
    for (const sim of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const psi = diversityFactor(sim);
      expect(psi).toBeLessThan(prev);
      prev = psi;
    }
  });

  it('stays strictly within (1 - alpha_div, 1 + alpha_div)', () => {
    const alphaDiv = 0.4;
    for (const sim of [0, 0.25, 0.5, 0.75, 1]) {
      const psi = diversityFactor(sim, { alphaDiv, beta: 20 });
      expect(psi).toBeGreaterThan(1 - alphaDiv);
      expect(psi).toBeLessThan(1 + alphaDiv);
    }
  });

  it('handles the tau endpoints without escaping the range', () => {
    expect(diversityFactor(1, { tau: 0 })).toBeLessThan(1);
    expect(diversityFactor(0, { tau: 1 })).toBeGreaterThan(1);
  });

  it('rejects out-of-domain parameters', () => {
    expect(() => diversityFactor(0.5, { alphaDiv: 0 })).toThrow(/alphaDiv/);
    expect(() => diversityFactor(0.5, { alphaDiv: 1 })).toThrow(/alphaDiv/);
    expect(() => diversityFactor(0.5, { beta: 0 })).toThrow(/beta/);
    expect(() => diversityFactor(0.5, { tau: -0.1 })).toThrow(/tau/);
    expect(() => diversityFactor(0.5, { tau: 1.1 })).toThrow(/tau/);
  });

  it('rejects a similarity outside [0,1] or NaN', () => {
    expect(() => diversityFactor(-0.1)).toThrow(/sim/);
    expect(() => diversityFactor(1.1)).toThrow(/sim/);
    expect(() => diversityFactor(NaN)).toThrow(/sim/);
  });
});

describe('survivalPotential (Phi^{t+1} = max(0, Phi + I * usage * Psi - lambda))', () => {
  it('applies the reinforcement-minus-decay update', () => {
    const out = survivalPotential([0.5], [1], [1], [1.2], { lambda: 0.1 });
    close(nth(out, 0), 0.5 + 1 * 1 * 1.2 - 0.1);
  });

  it('clamps the potential to zero instead of going negative', () => {
    const out = survivalPotential([0.05], [0], [1], [1], { lambda: 0.5 });
    expect(out[0]).toBe(0);
    expect(out.every((v) => v >= 0)).toBe(true);
  });

  it('an unused memory (usage=0) still decays by lambda', () => {
    const out = survivalPotential([0.8], [1], [0], [1.5], { lambda: 0.2 });
    close(nth(out, 0), 0.8 - 0.2); // importance and diversity are gated off
  });

  it('usage must be binary (0 or 1)', () => {
    expect(() => survivalPotential([0.5], [1], [2], [1], {})).toThrow(/usage/);
    expect(() => survivalPotential([0.5], [1], [0.5], [1], {})).toThrow(/usage/);
  });

  it('rejects mismatched array lengths', () => {
    expect(() => survivalPotential([0.5, 0.5], [1], [1], [1], {})).toThrow(/length/);
    expect(() => survivalPotential([0.5], [1, 1], [1], [1], {})).toThrow(/length/);
  });

  it('rejects lambda <= 0', () => {
    expect(() => survivalPotential([0.5], [1], [1], [1], { lambda: 0 })).toThrow(/lambda/);
    expect(() => survivalPotential([0.5], [1], [1], [1], { lambda: -1 })).toThrow(/lambda/);
  });

  it('rejects NaN / Infinity in any input array', () => {
    expect(() => survivalPotential([NaN], [1], [1], [1], {})).toThrow(/phi/);
    expect(() => survivalPotential([0.5], [NaN], [1], [1], {})).toThrow(/importance/);
    expect(() => survivalPotential([0.5], [1], [1], [Infinity], {})).toThrow(/diversity/);
  });

  it('rejects importance outside [0,1] and diversity <= 0', () => {
    expect(() => survivalPotential([0.5], [1.2], [1], [1], {})).toThrow(/importance/);
    expect(() => survivalPotential([0.5], [1], [1], [0], {})).toThrow(/diversity/);
  });

  it('does not mutate its inputs and returns a fresh array', () => {
    const phi = Object.freeze([0.5, 0.3]);
    const out = survivalPotential(
      phi,
      Object.freeze([1, 1]),
      Object.freeze([1, 1]),
      Object.freeze([1, 1]),
      {},
    );
    expect(out).not.toBe(phi);
    expect(phi[0]).toBe(0.5);
  });
});

describe('strategicEvict (evict the argmin potential under a capacity bound)', () => {
  it('keeps everything when at or under capacity', () => {
    const r = strategicEvict([0.9, 0.5, 0.7], 3);
    expect(r.kept).toEqual([0, 1, 2]);
    expect(r.evicted).toEqual([]);
  });

  it('evicts the lowest-potential memory when over capacity', () => {
    const r = strategicEvict([0.9, 0.2, 0.7], 2);
    expect(r.evicted).toEqual([1]);
    expect(r.kept).toEqual([0, 2]);
  });

  it('breaks ties deterministically by evicting the lowest index first', () => {
    const r = strategicEvict([0.1, 0.9, 0.1, 0.5], 2);
    expect(r.evicted).toEqual([0, 2]); // both 0.1, lowest index first
    expect(r.kept).toEqual([1, 3]);
  });

  it('evicts everything at capacity zero and nothing above the count', () => {
    expect(strategicEvict([0.9, 0.2], 0).evicted).toEqual([0, 1]);
    expect(strategicEvict([0.9, 0.2], 10).kept).toEqual([0, 1]);
  });

  it('rejects a negative or non-integer capacity', () => {
    expect(() => strategicEvict([0.5], -1)).toThrow(/capacity/);
    expect(() => strategicEvict([0.5], 1.5)).toThrow(/capacity/);
  });

  it('rejects NaN / Infinity potentials', () => {
    expect(() => strategicEvict([NaN, 0.5], 1)).toThrow(/phi/);
    expect(() => strategicEvict([0.5, Infinity], 1)).toThrow(/phi/);
  });

  it('does not mutate its input', () => {
    const phi = Object.freeze([0.9, 0.2, 0.7]);
    expect(() => strategicEvict(phi, 2)).not.toThrow();
    expect(phi[1]).toBe(0.2);
  });
});
