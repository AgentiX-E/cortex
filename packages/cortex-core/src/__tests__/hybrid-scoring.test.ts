/**
 * Strict TDD for the mem0 hybrid retrieval scoring core (mem0/utils/scoring.py).
 * These tests pin the exact formulas AND the pathological edges: query-length
 * adaptive BM25 parameters, sigmoid exp overflow, the dynamic maxPossible
 * denominator, the pre-combination threshold gate, deterministic tie-break,
 * clamp at 1.0 and input validation. No mocks.
 */
import { describe, it, expect } from 'vitest';
import {
  bm25SigmoidParams,
  normalizeBm25,
  scoreAndRank,
  ENTITY_BOOST_WEIGHT,
  type Bm25Params,
  type ScoringCandidate,
} from '../retrieval/hybrid-scoring.js';

const close = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);
function nth<T>(xs: readonly T[], i: number): T {
  const v = xs[i];
  if (v === undefined) throw new Error(`no element at ${i}`);
  return v;
}

describe('bm25SigmoidParams (query-length adaptive, mem0 get_bm25_params)', () => {
  it('maps term counts to the exact piecewise (midpoint, steepness) table', () => {
    expect(bm25SigmoidParams(1)).toEqual({ midpoint: 5, steepness: 0.7 });
    expect(bm25SigmoidParams(3)).toEqual({ midpoint: 5, steepness: 0.7 });
    expect(bm25SigmoidParams(4)).toEqual({ midpoint: 7, steepness: 0.6 });
    expect(bm25SigmoidParams(6)).toEqual({ midpoint: 7, steepness: 0.6 });
    expect(bm25SigmoidParams(7)).toEqual({ midpoint: 9, steepness: 0.5 });
    expect(bm25SigmoidParams(9)).toEqual({ midpoint: 9, steepness: 0.5 });
    expect(bm25SigmoidParams(10)).toEqual({ midpoint: 10, steepness: 0.5 });
    expect(bm25SigmoidParams(15)).toEqual({ midpoint: 10, steepness: 0.5 });
    expect(bm25SigmoidParams(16)).toEqual({ midpoint: 12, steepness: 0.5 });
    expect(bm25SigmoidParams(100)).toEqual({ midpoint: 12, steepness: 0.5 });
  });

  it('treats zero terms as one (mem0 falls back to 1 when the query is empty)', () => {
    expect(bm25SigmoidParams(0)).toEqual({ midpoint: 5, steepness: 0.7 });
  });

  it('rejects a negative or non-integer term count', () => {
    expect(() => bm25SigmoidParams(-1)).toThrow(/termCount/);
    expect(() => bm25SigmoidParams(2.5)).toThrow(/termCount/);
    expect(() => bm25SigmoidParams(Number.NaN)).toThrow(/termCount/);
  });
});

describe('normalizeBm25 (logistic sigmoid to [0,1])', () => {
  const p: Bm25Params = { midpoint: 5, steepness: 0.7 };

  it('returns exactly 0.5 at the midpoint', () => {
    close(normalizeBm25(5, p), 0.5);
  });

  it('computes the exact logistic value below and above the midpoint', () => {
    // 1/(1+exp(-0.7*(10-5))) = 1/(1+exp(-3.5))
    close(normalizeBm25(10, p), 1 / (1 + Math.exp(-3.5)));
    close(normalizeBm25(2, p), 1 / (1 + Math.exp(2.1)));
  });

  it('is monotonic increasing in the raw score', () => {
    expect(normalizeBm25(6, p)).toBeGreaterThan(normalizeBm25(5, p));
    expect(normalizeBm25(5, p)).toBeGreaterThan(normalizeBm25(4, p));
  });

  it('saturates without NaN/Infinity for extreme raw scores (exp overflow guard)', () => {
    const hi = normalizeBm25(1e9, p);
    const lo = normalizeBm25(-1e9, p);
    expect(Number.isFinite(hi)).toBe(true);
    expect(Number.isFinite(lo)).toBe(true);
    expect(hi).toBeGreaterThan(0.999);
    expect(lo).toBeLessThan(0.001);
  });

  it('stays strictly inside [0,1]', () => {
    for (const raw of [-100, 0, 5, 20, 1e6]) {
      const v = normalizeBm25(raw, p);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('rejects non-finite raw score or invalid params', () => {
    expect(() => normalizeBm25(Number.NaN, p)).toThrow(/rawScore/);
    expect(() => normalizeBm25(1, { midpoint: Number.NaN, steepness: 0.7 })).toThrow(/midpoint/);
    expect(() => normalizeBm25(1, { midpoint: 5, steepness: 0 })).toThrow(/steepness/);
  });
});

describe('scoreAndRank (mem0 additive fusion + pre-gate + top_k)', () => {
  // An `undefined` id is emitted by omitting the field, so the "missing id"
  // case is represented exactly under exactOptionalPropertyTypes without
  // widening the production ScoringCandidate type.
  const c = (id: string | number | null | undefined, score: number | null): ScoringCandidate =>
    id === undefined ? { score } : { id, score };

  it('uses maxPossible=1.0 when only semantic scores exist (no BM25/entity)', () => {
    // semantic 0.8, no other signals => combined = 0.8/1.0 = 0.8
    const out = scoreAndRank([c('a', 0.8)], new Map(), new Map());
    expect(out).toHaveLength(1);
    close(nth(out, 0)!.score, 0.8);
  });

  it('uses maxPossible=2.0 when BM25 is active', () => {
    // semantic 0.8 + bm25 0.6 => 1.4/2.0 = 0.7
    const out = scoreAndRank([c('a', 0.8)], new Map([['a', 0.6]]), new Map());
    close(nth(out, 0)!.score, 0.7);
  });

  it('uses maxPossible=1.5 when only entity boost is active', () => {
    // semantic 0.9 + entity 0.3 => 1.2/1.5 = 0.8
    const out = scoreAndRank([c('a', 0.9)], new Map(), new Map([['a', 0.3]]));
    close(nth(out, 0)!.score, 0.8);
  });

  it('uses maxPossible=2.5 when all three signals are active', () => {
    // 0.9 + 0.8 + 0.5 = 2.2 / 2.5 = 0.88
    const out = scoreAndRank(
      [c('a', 0.9)],
      new Map([['a', 0.8]]),
      new Map([['a', ENTITY_BOOST_WEIGHT]]),
    );
    close(nth(out, 0)!.score, 0.88);
  });

  it('pre-gates on semantic score BEFORE combining: high BM25 cannot rescue a low semantic', () => {
    // semantic 0.05 < threshold 0.1, even though bm25 = 1.0 => excluded entirely
    const out = scoreAndRank([c('a', 0.05)], new Map([['a', 1.0]]), new Map(), {
      threshold: 0.1,
    });
    expect(out).toEqual([]);
  });

  it('includes a candidate exactly at the threshold (>= boundary)', () => {
    const out = scoreAndRank([c('a', 0.1)], new Map(), new Map(), { threshold: 0.1 });
    expect(out).toHaveLength(1);
  });

  it('clamps the combined score at 1.0', () => {
    // scores above their expected ranges push raw/maxPossible past 1
    const out = scoreAndRank([c('a', 2.0)], new Map(), new Map());
    expect(nth(out, 0)!.score).toBe(1);
  });

  it('sorts by score descending and truncates to topK', () => {
    const out = scoreAndRank([c('a', 0.2), c('b', 0.9), c('c', 0.5)], new Map(), new Map(), {
      topK: 2,
    });
    expect(out.map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('breaks score ties deterministically by original candidate order', () => {
    const out = scoreAndRank([c('z', 0.5), c('a', 0.5), c('m', 0.5)], new Map(), new Map());
    expect(out.map((r) => r.id)).toEqual(['z', 'a', 'm']);
  });

  it('skips candidates with a null or missing id', () => {
    const out = scoreAndRank([c(null, 0.9), c(undefined, 0.8), c('ok', 0.7)], new Map(), new Map());
    expect(out.map((r) => r.id)).toEqual(['ok']);
  });

  it('coerces a numeric id to string and uses it as the signal key', () => {
    const out = scoreAndRank([c(42, 0.6)], new Map([['42', 0.4]]), new Map());
    expect(nth(out, 0)!.id).toBe('42');
    close(nth(out, 0)!.score, 0.5); // (0.6+0.4)/2
  });

  it('treats a missing/null semantic score as zero', () => {
    const out = scoreAndRank([{ id: 'a' }, { id: 'b', score: null }], new Map(), new Map(), {
      threshold: 0,
    });
    expect(out).toHaveLength(2);
    close(nth(out, 0)!.score, 0);
  });

  it('emits score_details only when explain is true', () => {
    const plain = scoreAndRank([c('a', 0.8)], new Map([['a', 0.4]]), new Map([['a', 0.1]]));
    expect(nth(plain, 0)!.details).toBeUndefined();
    const explained = scoreAndRank([c('a', 0.8)], new Map([['a', 0.4]]), new Map([['a', 0.1]]), {
      explain: true,
    });
    const d = nth(explained, 0)!.details!;
    close(d.semanticScore, 0.8);
    close(d.bm25Score, 0.4);
    close(d.entityBoost, 0.1);
    close(d.rawScore, 1.3);
    close(d.maxPossibleScore, 2.5);
    close(d.threshold, 0.1);
  });

  it('preserves the payload on each ranked result', () => {
    const payload = { text: 'hello' };
    const out = scoreAndRank([{ id: 'a', score: 0.9, payload }], new Map(), new Map());
    expect(nth(out, 0)!.payload).toBe(payload);
  });

  it('does not mutate inputs', () => {
    const candidates = [c('a', 0.5), c('b', 0.8)];
    const bm25 = new Map([['a', 0.2]]);
    const entity = new Map([['b', 0.1]]);
    scoreAndRank(candidates, bm25, entity);
    expect(candidates).toEqual([c('a', 0.5), c('b', 0.8)]);
    expect([...bm25]).toEqual([['a', 0.2]]);
    expect([...entity]).toEqual([['b', 0.1]]);
  });

  it('rejects an out-of-range or non-finite threshold', () => {
    expect(() => scoreAndRank([], new Map(), new Map(), { threshold: -0.1 })).toThrow(/threshold/);
    expect(() => scoreAndRank([], new Map(), new Map(), { threshold: 1.1 })).toThrow(/threshold/);
    expect(() => scoreAndRank([], new Map(), new Map(), { threshold: Number.NaN })).toThrow(
      /threshold/,
    );
  });

  it('rejects a negative, non-integer or boolean topK', () => {
    // @ts-expect-error deliberately passing a boolean for topK
    expect(() => scoreAndRank([], new Map(), new Map(), { topK: true })).toThrow(/topK/);
    expect(() => scoreAndRank([], new Map(), new Map(), { topK: -1 })).toThrow(/topK/);
    expect(() => scoreAndRank([], new Map(), new Map(), { topK: 1.5 })).toThrow(/topK/);
  });

  it('rejects a non-finite score in candidates or signal maps', () => {
    expect(() => scoreAndRank([c('a', Number.NaN)], new Map(), new Map())).toThrow(/score/);
    expect(() =>
      scoreAndRank([c('a', 0.5)], new Map([['a', Number.POSITIVE_INFINITY]]), new Map()),
    ).toThrow(/bm25/);
    expect(() => scoreAndRank([c('a', 0.5)], new Map(), new Map([['a', Number.NaN]]))).toThrow(
      /entity/,
    );
  });
});
