/**
 * Strict TDD for the HORMA evidence-grounded retrieval reward core
 * (arXiv:2606.11680). These tests pin eq. 7 Jaccard overlap AND its
 * pathological edges: empty/union division by zero, vacuous precision/recall,
 * redundant-context penalty, marginal-gain sign, stop-policy precedence, and
 * GRPO group-relative advantage with a zero-variance guard. No mocks.
 */
import { describe, it, expect } from 'vitest';
import {
  evidenceRetrievalReward,
  marginalRetrievalReward,
  retrievalStopDecision,
  groupRelativeAdvantage,
  type StopState,
  type StopPolicy,
} from '../retrieval/evidence-reward.js';

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);
const set = (...xs: string[]) => new Set(xs);
function nth(values: readonly number[], i: number): number {
  const v = values[i];
  if (v === undefined) throw new Error(`no number at index ${i}`);
  return v;
}

describe('evidenceRetrievalReward (HORMA eq. 7: J = |C∩E|/|C∪E|)', () => {
  it('returns J=1 with perfect precision/recall when C equals E', () => {
    const r = evidenceRetrievalReward(set('a', 'b', 'c'), set('a', 'b', 'c'));
    expect(r.jaccard).toBe(1);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(r.intersection).toBe(3);
    expect(r.union).toBe(3);
  });

  it('computes the exact Jaccard value for a partial overlap', () => {
    // C={a,b,c,d}, E={c,d,e} => inter=2, union=5, J=0.4
    const r = evidenceRetrievalReward(set('a', 'b', 'c', 'd'), set('c', 'd', 'e'));
    expect(r.intersection).toBe(2);
    expect(r.union).toBe(5);
    close(r.jaccard, 0.4);
    close(r.precision, 0.5); // 2/4
    close(r.recall, 2 / 3); // 2/3
  });

  it('returns J=0 for disjoint retrieved and evidence sets', () => {
    const r = evidenceRetrievalReward(set('a', 'b'), set('c', 'd'));
    expect(r.jaccard).toBe(0);
    expect(r.precision).toBe(0);
    expect(r.recall).toBe(0);
    expect(r.intersection).toBe(0);
    expect(r.union).toBe(4);
  });

  it('is symmetric in C and E on the Jaccard value', () => {
    expect(evidenceRetrievalReward(set('a', 'b', 'c'), set('c', 'd')).jaccard).toBe(
      evidenceRetrievalReward(set('c', 'd'), set('a', 'b', 'c')).jaccard,
    );
  });

  it('penalises redundant context: supersets score below 1', () => {
    // Retrieved a superset of evidence: recall perfect but precision < 1, J < 1.
    const r = evidenceRetrievalReward(set('a', 'b', 'c', 'x', 'y'), set('a', 'b', 'c'));
    expect(r.recall).toBe(1);
    expect(r.precision).toBeLessThan(1);
    expect(r.jaccard).toBeLessThan(1);
  });

  it('handles empty retrieved set with non-empty evidence (vacuous precision=1, recall=0)', () => {
    const r = evidenceRetrievalReward(set(), set('a', 'b'));
    expect(r.intersection).toBe(0);
    expect(r.union).toBe(2);
    expect(r.jaccard).toBe(0);
    expect(r.precision).toBe(1); // no retrieved noise
    expect(r.recall).toBe(0); // all evidence missed
  });

  it('handles non-empty retrieved set with empty evidence (precision=0, recall=1)', () => {
    const r = evidenceRetrievalReward(set('a', 'b'), set());
    expect(r.intersection).toBe(0);
    expect(r.union).toBe(2);
    expect(r.jaccard).toBe(0);
    expect(r.precision).toBe(0); // retrieved noise with no evidence
    expect(r.recall).toBe(1); // nothing required, vacuously covered
  });

  it('treats both sets empty as a vacuous perfect match, never NaN', () => {
    const r = evidenceRetrievalReward(set(), set());
    expect(r.intersection).toBe(0);
    expect(r.union).toBe(0);
    expect(r.jaccard).toBe(1);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(Number.isNaN(r.jaccard)).toBe(false);
  });

  it('does not mutate its input sets', () => {
    const c = set('a', 'b');
    const e = set('b', 'c');
    evidenceRetrievalReward(c, e);
    expect([...c].sort()).toEqual(['a', 'b']);
    expect([...e].sort()).toEqual(['b', 'c']);
  });

  it('keeps every score within [0,1]', () => {
    const r = evidenceRetrievalReward(set('a', 'b', 'c', 'd'), set('b', 'x'));
    for (const v of [r.jaccard, r.precision, r.recall]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('marginalRetrievalReward (Jaccard delta from one select)', () => {
  it('is positive when the candidate is new evidence', () => {
    const gain = marginalRetrievalReward(set('a'), 'b', set('a', 'b', 'c'));
    expect(gain).toBeGreaterThan(0);
  });

  it('is negative when the candidate is irrelevant (redundant context)', () => {
    const gain = marginalRetrievalReward(set('a'), 'x', set('a', 'b'));
    expect(gain).toBeLessThan(0);
  });

  it('is exactly zero when the candidate is already retrieved', () => {
    expect(marginalRetrievalReward(set('a', 'b'), 'a', set('a', 'b', 'c'))).toBe(0);
  });

  it('equals the exact Jaccard difference', () => {
    // C={a}, E={a,b,c}. J before = 1/3. add b: C={a,b}, J=2/3. gain=1/3.
    const gain = marginalRetrievalReward(set('a'), 'b', set('a', 'b', 'c'));
    close(gain, 2 / 3 - 1 / 3);
  });

  it('is -1 when selecting into an empty-evidence task (pure waste)', () => {
    // J(∅,∅)=1; J({a},∅)=0 => gain = -1.
    const gain = marginalRetrievalReward(set(), 'a', set());
    close(gain, -1);
  });

  it('does not mutate the retrieved set', () => {
    const c = set('a');
    marginalRetrievalReward(c, 'b', set('a', 'b'));
    expect([...c]).toEqual(['a']);
  });
});

describe('retrievalStopDecision (HORMA select/done: minimal yet sufficient)', () => {
  const policy: StopPolicy = { sufficiency: 0.9, minMarginalGain: 0.01, maxSelects: 8 };

  it('stops with sufficient when coverage reaches the threshold', () => {
    const state: StopState = { coverage: 0.92, marginalGain: 0.2, selectsUsed: 2 };
    const d = retrievalStopDecision(state, policy);
    expect(d.done).toBe(true);
    expect(d.reason).toBe('sufficient');
  });

  it('stops with diminishing-returns when the marginal gain is non-positive', () => {
    const state: StopState = { coverage: 0.5, marginalGain: 0, selectsUsed: 3 };
    const d = retrievalStopDecision(state, policy);
    expect(d.done).toBe(true);
    expect(d.reason).toBe('diminishing-returns');
  });

  it('stops with budget-exhausted when the select cap is reached', () => {
    const state: StopState = { coverage: 0.4, marginalGain: 0.3, selectsUsed: 8 };
    const d = retrievalStopDecision(state, policy);
    expect(d.done).toBe(true);
    expect(d.reason).toBe('budget-exhausted');
  });

  it('continues when none of the stop conditions hold', () => {
    const state: StopState = { coverage: 0.6, marginalGain: 0.2, selectsUsed: 3 };
    const d = retrievalStopDecision(state, policy);
    expect(d.done).toBe(false);
    expect(d.reason).toBe('continue');
  });

  it('treats coverage exactly at sufficiency as sufficient (>= boundary)', () => {
    const state: StopState = { coverage: 0.9, marginalGain: 0.2, selectsUsed: 1 };
    expect(retrievalStopDecision(state, policy).reason).toBe('sufficient');
  });

  it('treats marginal gain exactly at min as diminishing (<= boundary)', () => {
    const state: StopState = { coverage: 0.5, marginalGain: 0.01, selectsUsed: 1 };
    expect(retrievalStopDecision(state, policy).reason).toBe('diminishing-returns');
  });

  it('gives sufficient precedence over budget exhaustion', () => {
    const state: StopState = { coverage: 1, marginalGain: 0.5, selectsUsed: 99 };
    expect(retrievalStopDecision(state, policy).reason).toBe('sufficient');
  });

  it('rejects a non-finite coverage', () => {
    const state: StopState = { coverage: Number.NaN, marginalGain: 0.1, selectsUsed: 1 };
    expect(() => retrievalStopDecision(state, policy)).toThrow(/coverage/);
  });

  it('rejects a coverage below 0 and above 1', () => {
    expect(() =>
      retrievalStopDecision({ coverage: -0.1, marginalGain: 0.1, selectsUsed: 1 }, policy),
    ).toThrow(/coverage/);
    expect(() =>
      retrievalStopDecision({ coverage: 1.1, marginalGain: 0.1, selectsUsed: 1 }, policy),
    ).toThrow(/coverage/);
  });

  it('rejects a sufficiency threshold outside [0,1]', () => {
    const state: StopState = { coverage: 0.5, marginalGain: 0.2, selectsUsed: 1 };
    expect(() => retrievalStopDecision(state, { ...policy, sufficiency: -0.1 })).toThrow(
      /sufficiency/,
    );
    expect(() => retrievalStopDecision(state, { ...policy, sufficiency: 1.1 })).toThrow(
      /sufficiency/,
    );
  });
});

describe('groupRelativeAdvantage (GRPO: A_i = (r_i - mean) / (std + eps))', () => {
  it('mean-centres and std-normalises a group of rewards', () => {
    // A vanishing epsilon keeps the analytic GRPO value (pure std) exact here;
    // the zero-variance guard is exercised by its own test below.
    const a = groupRelativeAdvantage([1, 2, 3], 1e-12);
    expect(a).toHaveLength(3);
    close(nth(a, 0), -1.224744871391589); // (1-2)/sqrt(2/3)
    close(nth(a, 1), 0);
    close(nth(a, 2), 1.224744871391589);
  });

  it('returns all zeros (never NaN) when the group has zero variance', () => {
    const a = groupRelativeAdvantage([2, 2, 2, 2]);
    expect(a).toEqual([0, 0, 0, 0]);
    expect(a.every(Number.isFinite)).toBe(true);
  });

  it('returns [0] for a single-member group', () => {
    expect(groupRelativeAdvantage([5])).toEqual([0]);
  });

  it('returns an empty array for an empty group', () => {
    expect(groupRelativeAdvantage([])).toEqual([]);
  });

  it('produces advantages whose mean is ~zero', () => {
    const a = groupRelativeAdvantage([0.1, 0.4, 0.9, 0.2], 1e-12);
    const mean = a.reduce((s, v) => s + v, 0) / a.length;
    close(mean, 0);
  });

  it('rejects a non-finite reward', () => {
    expect(() => groupRelativeAdvantage([1, Number.POSITIVE_INFINITY, 3])).toThrow(/reward/);
    expect(() => groupRelativeAdvantage([1, Number.NaN, 3])).toThrow(/reward/);
  });

  it('rejects a non-positive epsilon', () => {
    expect(() => groupRelativeAdvantage([1, 2, 3], 0)).toThrow(/epsilon/);
  });

  it('does not mutate the reward array', () => {
    const rewards = [1, 2, 3];
    groupRelativeAdvantage(rewards);
    expect(rewards).toEqual([1, 2, 3]);
  });
});
