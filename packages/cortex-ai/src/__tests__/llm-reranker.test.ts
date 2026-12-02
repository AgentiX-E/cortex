/**
 * Tests for the LLM-as-reranker adapter (roadmap measure B1, provider-agnostic path).
 *
 * Why this adapter exists alongside the two in `rerank.ts`. A cross-encoder scores a
 * `question</s></s>passage` pair jointly and emits a scalar; a bi-encoder (the embedding
 * layer) encodes the two sides independently and therefore cannot express interaction;
 * an LLM emits a token sequence. Providers that publish no dedicated `/rerank` endpoint —
 * DeepSeek among them — can still act as a reranker if the reranker is an LLM *caller*
 * rather than an HTTP client bound to the `/rerank` convention. That is the entire point:
 * reranking must not be a single point of lock-in to a vendor that ships a rerank API.
 *
 * The granularity is listwise: one completion per distinct question returning a JSON array
 * of scores. Per-pair scoring would cost `questions x candidates` calls and would become
 * unaffordable the moment `RERANK_CANDIDATE_POOL` widens the pool — and the widest pool is
 * exactly the configuration the B1 A/B needs to test.
 *
 * The failure contract matters more than the happy path. `rerankHits` in cortex-core
 * treats a short score array as a failure and returns the input order, so a bucket that
 * cannot be parsed must contribute NO scores rather than a fabricated middle value.
 * A fabricated score would silently reorder the candidates and turn a provider hiccup
 * into an apparent (and false) experimental result.
 *
 * The LLM boundary is an injected object implementing `LLM`; no network is performed and
 * no module is mocked.
 */

import { describe, expect, it } from 'vitest';

import type { LLM } from '@agentix-e/cortex-core';
import {
  LLMReranker,
  buildListwiseRerankPrompt,
  parseListwiseScores,
} from '../rerank/llm-reranker.js';

/** A stand-in for the LLM boundary that records every prompt it was handed. */
function recordingLlm(replies: readonly string[]): LLM & { prompts: string[] } {
  const prompts: string[] = [];
  let index = 0;
  return {
    prompts,
    complete: async (prompt: string) => {
      prompts.push(prompt);
      const reply = replies[index];
      index += 1;
      return reply ?? '';
    },
    // The reranker only ever calls `complete`; the structured method is present
    // because `LLM` requires it, and it throws rather than returning a plausible
    // value so that a future implementation routing scoring through it fails here
    // instead of silently scoring everything the same.
    completeStructured: async () => {
      throw new Error('LLMReranker must not use completeStructured');
    },
  };
}

const PAIRS = [
  { question: 'q1', candidateId: 'a', text: 'alpha' },
  { question: 'q1', candidateId: 'b', text: 'beta' },
  { question: 'q2', candidateId: 'c', text: 'gamma' },
] as const;

describe('buildListwiseRerankPrompt', () => {
  it('numbers the candidates so the reply indices are unambiguous', () => {
    const prompt = buildListwiseRerankPrompt('when did it happen', ['alpha', 'beta']);

    expect(prompt).toContain('0');
    expect(prompt).toContain('1');
    expect(prompt).toContain('alpha');
    expect(prompt).toContain('beta');
    expect(prompt).toContain('when did it happen');
  });

  it('states that the reply must be a JSON array, since the parser requires it', () => {
    expect(buildListwiseRerankPrompt('q', ['a'])).toMatch(/json/i);
  });
});

describe('parseListwiseScores', () => {
  it('parses a bare JSON array', () => {
    expect(parseListwiseScores('[0.9, 0.1]', 2)).toEqual([0.9, 0.1]);
  });

  it('parses an array wrapped in prose, which models emit despite instructions', () => {
    expect(parseListwiseScores('Here are the scores:\n[0.9, 0.1]\nDone.', 2)).toEqual([0.9, 0.1]);
  });

  it('parses a fenced code block', () => {
    expect(parseListwiseScores('```json\n[0.5, 0.5]\n```', 2)).toEqual([0.5, 0.5]);
  });

  it('rejects an array of the wrong length rather than padding it', () => {
    // A padded score would reorder candidates on fabricated data.
    expect(parseListwiseScores('[0.9]', 2)).toBeNull();
    expect(parseListwiseScores('[0.9, 0.1, 0.4]', 2)).toBeNull();
  });

  it('rejects non-finite entries', () => {
    expect(parseListwiseScores('[0.9, null]', 2)).toBeNull();
    expect(parseListwiseScores('[0.9, "x"]', 2)).toBeNull();
  });

  it('rejects a non-array payload', () => {
    expect(parseListwiseScores('{"scores":[0.9,0.1]}', 2)).toBeNull();
    expect(parseListwiseScores('', 2)).toBeNull();
  });

  it('accepts an empty expectation without consulting the text', () => {
    expect(parseListwiseScores('anything', 0)).toEqual([]);
  });

  it('rejects an array that is an object member because of the closing brace', () => {
    // The trailing-side guard, which the `{...}` test above does NOT reach: there
    // the opening brace precedes the array, so the first guard returns before the
    // second is evaluated. Here the array comes first and the object closes after
    // it, which is the shape a model produces for `{"scores": [...]}` when the
    // opening fence is lost to truncation.
    //
    // Both sides need their own case precisely because each is an early return:
    // testing one can never execute the other, and a single test named after "the
    // object-member guard" would leave one of the two branches uncovered while
    // reading as though the rule were verified.
    expect(parseListwiseScores('[0.9, 0.1]}', 2)).toBeNull();
  });

  it('rejects an opening brace anywhere in the prefix, not only immediately before', () => {
    // The prefix check is on the whole slice before the array, so a brace from
    // unrelated prose counts. Pinning that keeps a later "optimisation" that
    // narrows the slice from silently accepting an object member.
    expect(parseListwiseScores('{"a": 1, "b": [0.9, 0.1]}', 2)).toBeNull();
  });

  it('parses an array with no closing bracket by using the last one found', () => {
    // `lastIndexOf(']')` rather than a match on a balanced pair: a truncated reply
    // that still contains a complete array must not be discarded merely because
    // text follows. This asserts the bracket search is index-based and that
    // trailing prose is tolerated.
    expect(parseListwiseScores('scores: [0.9, 0.1] (end)', 2)).toEqual([0.9, 0.1]);
  });

  it('returns null when the bracketed text is not valid JSON', () => {
    // The `catch` around `JSON.parse`. The surrounding tests all pass text that
    // parses, so this arm is reached only by content that is bracketed and
    // malformed — which is not the same as absent. A model that emits
    // `[0.9, 0.1, ]` or `[0.9 0.1]` produces a complete bracket pair that JSON
    // rejects, and the difference matters: without the catch the throw would
    // escape `parseListwiseScores` and abort the whole rerank rather than falling
    // back for one bucket.
    expect(parseListwiseScores('[0.9, 0.1, ]', 2)).toBeNull();
    expect(parseListwiseScores('[0.9 0.1]', 2)).toBeNull();
    expect(parseListwiseScores("[0.9, 'x']", 2)).toBeNull();
  });

  it('takes the last balanced array when a reasoning reply echoes an example first', () => {
    // A reasoning model restates the requested shape while thinking, then emits its
    // decision. A first-'[' to last-']' slice spans both arrays and the prose between
    // them, so JSON.parse fails, the whole bucket is dropped, and the A/B reads it only
    // as a rerank fallback -- "reranking does not help" when reranking never ran.
    expect(parseListwiseScores('Example: [0.5, 0.5]. Final scores: [0.9, 0.1]', 2)).toEqual([
      0.9, 0.1,
    ]);
  });

  it('skips an unparseable earlier array and reads a later valid one', () => {
    // An echoed draft with a trailing comma is an aside; the conclusion after it is
    // the vector whose positions map to the candidates.
    expect(parseListwiseScores('Draft [0.9, 0.1, ] then [0.2, 0.8]', 2)).toEqual([0.2, 0.8]);
  });

  it('rejects nested arrays rather than reading an inner vector as a score', () => {
    // Bracket-depth tracking keeps an inner `]` from closing the outer array; the
    // entries then fail the number check rather than silently scoring a sub-vector.
    expect(parseListwiseScores('[[0.9, 0.1], [0.2, 0.8]]', 2)).toBeNull();
  });

  it('accepts the conclusion array when reasoning closed an object earlier', () => {
    // A reasoning model may emit an object-shaped example while thinking, close it, and
    // then give the ordered vector as its conclusion. The brace guard must ask whether
    // the array is *inside* an open object (unclosed `{` before / unmatched `}` after),
    // not whether any brace appears anywhere in the reply — otherwise a correct ranking
    // is discarded and the A/B reads it as "reranking does not help" when rerank never ran.
    expect(parseListwiseScores('Reasoning: {"scores": [0.5, 0.5]}. Final: [0.9, 0.1]', 2)).toEqual([
      0.9, 0.1,
    ]);
  });

  it('still rejects an array inside a genuinely open object', () => {
    // Keeps the object-member contract: a *balanced* earlier object is decoration, but
    // an array whose own braces are still open is a keyed payload, not the ordered vector.
    expect(parseListwiseScores('{"scores": [0.9, 0.1]', 2)).toBeNull();
  });

  it('keeps the conclusion array when later prose closes an unrelated object', () => {
    // A reasoning model may state the ordered vector first and then explain its choice,
    // mentioning a JSON object in that explanation. The trailing `}` then belongs to the
    // prose, NOT to the array: the array has no unclosed `{` before it. Rejecting it here
    // silently turns a correct ranking into a fallback, which the A/B reads as "reranking
    // does not help" when in fact rerank never ran.
    expect(
      parseListwiseScores('Final scores: [0.9, 0.1]. I discarded the {"draft": 1} guess.', 2),
    ).toEqual([0.9, 0.1]);
  });

  it('ignores a stray closing bracket at depth zero', () => {
    // A `]` with no matching `[` cannot take the depth negative; the valid array
    // before it is still read.
    expect(parseListwiseScores('[0.9, 0.1]]', 2)).toEqual([0.9, 0.1]);
  });
});

describe('LLMReranker', () => {
  it('returns an empty array without calling the model when there are no pairs', async () => {
    const llm = recordingLlm([]);
    const reranker = new LLMReranker({ llm });

    expect(await reranker.score([])).toEqual([]);
    expect(llm.prompts).toEqual([]);
  });

  it('scores every pair in the order supplied, bucketed by question', async () => {
    const llm = recordingLlm(['[0.9, 0.1]', '[0.4]']);
    const reranker = new LLMReranker({ llm });

    expect(await reranker.score([...PAIRS])).toEqual([0.9, 0.1, 0.4]);
    // One completion per distinct question, not per pair.
    expect(llm.prompts).toHaveLength(2);
  });

  it('asks for deterministic scoring, because the A/B compares two orderings', async () => {
    const seen: (number | undefined)[] = [];
    const llm: LLM = {
      complete: async (_prompt: string, opts?: { temperature?: number }) => {
        seen.push(opts?.temperature);
        return '[0.5]';
      },
      completeStructured: async () => {
        throw new Error('LLMReranker must not use completeStructured');
      },
    };

    await new LLMReranker({ llm }).score([{ question: 'q', candidateId: 'a', text: 't' }]);

    expect(seen).toEqual([0]);
  });

  it('omits an unparseable bucket so the caller falls back instead of ranking on invented scores', async () => {
    const llm = recordingLlm(['not json at all', '[0.4]']);
    const reranker = new LLMReranker({ llm });

    // The q1 bucket contributes nothing; only q2's position is filled. The array is
    // short, which `rerankHits` reads as a failure and answers with the input order.
    expect(await reranker.score([...PAIRS])).toEqual([0.4]);
  });

  it('propagates a provider error rather than degrading it to a zero score', async () => {
    const llm: LLM = {
      complete: async () => {
        throw new Error('provider exploded');
      },
      completeStructured: async () => {
        throw new Error('LLMReranker must not use completeStructured');
      },
    };

    await expect(
      new LLMReranker({ llm }).score([{ question: 'q', candidateId: 'a', text: 't' }]),
    ).rejects.toThrow(/provider exploded/);
  });

  it('sends each candidate text to the model exactly once per question', async () => {
    const llm = recordingLlm(['[0.9, 0.1]']);
    await new LLMReranker({ llm }).score([...PAIRS]);

    expect(llm.prompts[0]).toContain('alpha');
    expect(llm.prompts[0]).toContain('beta');
    expect(llm.prompts[0]).not.toContain('gamma');
  });
});

/**
 * A silent fallback is indistinguishable from a real negative result.
 *
 * When every bucket fails to parse, `score` returns an empty array, `rerankHits`
 * returns the input order, and an A/B arm records exactly the same accuracy as its
 * baseline — reported as `0.00pp`, i.e. "reranking does not help". The true cause
 * is that reranking never ran. Without a counter the two are the same output, so
 * the adapter has to say which one happened.
 */
describe('LLMReranker fallback accounting', () => {
  it('reports zero fallbacks when every bucket parses', async () => {
    const llm = recordingLlm(['[0.9, 0.1]', '[0.4]']);
    const reranker = new LLMReranker({ llm });

    await reranker.score([...PAIRS]);

    expect(reranker.fallbackCount).toBe(0);
    expect(reranker.bucketCount).toBe(2);
  });

  it('counts a bucket that failed to parse', async () => {
    const llm = recordingLlm(['not json at all', '[0.4]']);
    const reranker = new LLMReranker({ llm });

    await reranker.score([...PAIRS]);

    expect(reranker.fallbackCount).toBe(1);
    expect(reranker.bucketCount).toBe(2);
  });

  it('counts every bucket when none parses, which is the total-failure case', async () => {
    const llm = recordingLlm(['nope', 'also nope']);
    const reranker = new LLMReranker({ llm });

    const scores = await reranker.score([...PAIRS]);

    // The observable output of a total failure is an empty array — the same shape
    // the caller would see from a genuinely useless reranker.
    expect(scores).toEqual([]);
    expect(reranker.fallbackCount).toBe(2);
    expect(reranker.bucketCount).toBe(2);
  });

  it('accumulates across invocations, because one turn scores one bucket', async () => {
    const llm = recordingLlm(['nope', '[0.5]']);
    const reranker = new LLMReranker({ llm });

    await reranker.score([{ question: 'q', candidateId: 'a', text: 't' }]);
    await reranker.score([{ question: 'q2', candidateId: 'b', text: 't2' }]);

    // The retrieval pipeline calls `score` once per retrieval turn, so a counter
    // that reset per call would report only the last turn's health.
    expect(reranker.fallbackCount).toBe(1);
    expect(reranker.bucketCount).toBe(2);
  });

  it('leaves the counters untouched when there is nothing to score', async () => {
    const llm = recordingLlm([]);
    const reranker = new LLMReranker({ llm });

    await reranker.score([]);

    expect(reranker.fallbackCount).toBe(0);
    expect(reranker.bucketCount).toBe(0);
  });
});
