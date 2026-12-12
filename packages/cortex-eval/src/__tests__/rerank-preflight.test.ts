import { describe, expect, it } from 'vitest';

import type { RerankPair, RerankScoreFn } from '@agentix-e/cortex-core';

import { preflightRerank } from '../rerank-preflight.js';

/** A scorer that records what it was asked and answers with one score per pair. */
function recorder(override?: (pairs: readonly RerankPair[]) => Promise<readonly number[]>) {
  const calls: RerankPair[][] = [];
  const score: RerankScoreFn = async (pairs) => {
    calls.push([...pairs]);
    if (override !== undefined) return override(pairs);
    return pairs.map((_, at) => 1 / (at + 1));
  };
  return { score, calls };
}

describe('preflightRerank', () => {
  it('passes when the endpoint scores every pair it was sent', async () => {
    const { score, calls } = recorder();
    const verdict = await preflightRerank(score);
    expect(verdict.ok).toBe(true);
    expect(verdict.pairs).toBe(2);
    expect(verdict.scored).toBe(2);
    expect(verdict.message).toBe('');
    // One request, two pairs: the check costs the shape of a request and not the shape of a run.
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
  });

  it('relays the endpoint words when the call throws', async () => {
    // The whole point of the field. `429 Too Many Requests -- {"code":"1113"}` is a rate limit to its first
    // half and an empty account to its second, and the two want opposite repairs; a verdict that summarised
    // to "the provider refused" would keep the fact and lose the remedy.
    const { score } = recorder(() =>
      Promise.reject(new Error('429 Too Many Requests -- {"code":"1113"}')),
    );
    const verdict = await preflightRerank(score);
    expect(verdict.ok).toBe(false);
    expect(verdict.scored).toBe(0);
    expect(verdict.message).toContain('1113');
  });

  it('refuses a scorer that answers fewer scores than pairs, which no catch would see', async () => {
    // A short reply is a 200 with a length mismatch: it throws nothing, so an entry point that only handled
    // exceptions would pass it and the run would degrade on every call with a healthy endpoint.
    const { score } = recorder((pairs) => Promise.resolve(pairs.slice(0, 1).map(() => 1)));
    const verdict = await preflightRerank(score);
    expect(verdict.ok).toBe(false);
    expect(verdict.scored).toBe(1);
    expect(verdict.message).toBe('the endpoint scored 1 of 2 pair(s)');
  });

  it('refuses a score that is not a number at all', async () => {
    // The endpoint's own vocabulary: a JSON body with `"relevance_score": "0.9"` is a string, and
    // `Number.isFinite` answers `false` for it while `typeof` names why. Both halves of the check are
    // reachable from a real provider, and a check that only tested `NaN` would leave the other half dead.
    const { score } = recorder((pairs) =>
      Promise.resolve(pairs.map(() => '0.9' as unknown as number)),
    );
    const verdict = await preflightRerank(score);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toBe('the endpoint answered with a non-finite score');
  });

  it('refuses a non-finite score', async () => {
    const { score } = recorder((pairs) => Promise.resolve(pairs.map(() => Number.NaN)));
    const verdict = await preflightRerank(score);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toBe('the endpoint answered with a non-finite score');
  });

  it('refuses an answer that is not a list at all', async () => {
    const { score } = recorder(() =>
      Promise.resolve({ results: [] } as unknown as readonly number[]),
    );
    const verdict = await preflightRerank(score);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain('not a list of scores');
  });

  it('sends the declared pool as a second request, at exactly the declared document width', async () => {
    // The bound is what the arm will send at its widest, and a check that reproduced the observed mean
    // instead would be a check that agrees with the run it gates. `48951944700` averaged 46,397 characters
    // per call against a declared bound of 128 x 768 = 98,304, so the two are not the same request.
    const { score, calls } = recorder();
    const verdict = await preflightRerank(score, { maxDocuments: 8, maxDocumentChars: 32 });
    expect(verdict.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]!).toHaveLength(8);
    expect(calls[1]!.every((pair) => pair.text.length === 32)).toBe(true);
    expect(verdict.pairs).toBe(10);
    expect(verdict.scored).toBe(10);
  });

  it('names which of the two requests the endpoint refused', async () => {
    // "The endpoint refused" is true of both requests and says nothing about whether to shrink the pool or
    // to top up the account. A verdict that cannot name the next action sends its reader to the wrong file.
    let call = 0;
    const { score } = recorder((pairs) => {
      call += 1;
      if (call === 1) return Promise.resolve(pairs.map(() => 1));
      return Promise.reject(new Error('400 the request is too large'));
    });
    const verdict = await preflightRerank(score, { maxDocuments: 128, maxDocumentChars: 768 });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain('scored the two-pair request and refused');
    expect(verdict.message).toContain('128 x 768');
    expect(verdict.message).toContain('too large');
  });

  it('skips the pool check when the bounds are not usable numbers', async () => {
    // Absent, zero and fractional bounds are all "this arm did not declare a wire limit", which is a
    // different statement from "the pool is zero documents wide". The narrow check still runs, because a
    // key that cannot call `/rerank` fails regardless of the pool.
    for (const bounds of [
      { maxDocuments: 0, maxDocumentChars: 768 },
      { maxDocuments: 128, maxDocumentChars: 0 },
      { maxDocuments: 12.5, maxDocumentChars: 768 },
      { maxDocuments: Number.NaN, maxDocumentChars: 768 },
    ]) {
      const { score, calls } = recorder();
      const verdict = await preflightRerank(score, bounds);
      expect(verdict.ok).toBe(true);
      expect(calls).toHaveLength(1);
      expect(verdict.pairs).toBe(2);
    }
  });
});
