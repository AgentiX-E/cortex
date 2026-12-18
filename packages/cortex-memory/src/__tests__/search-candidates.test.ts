/**
 * `SearchIndexOptions.candidates`: how many candidates each channel ranks before the fusion takes the
 * head of width `k`.
 *
 * ## Why the product needs the knob
 *
 * The BEIR cross-encoder reading (`beir-hybrid --candidates 100 --rerank-pool 30 --depth 10`) fuses the
 * top 100 of each channel and hands the first 30 of that fusion to the reranker. A product index whose
 * only width is `k` cannot say that: `search(q, 30)` ranks 30 per channel, fuses, and reranks all 30,
 * which is a different set of 30. The third case is what this file pins: a turn ranked second by both
 * channels outranks a turn ranked first by one of them once the channel lists are long enough to hold it,
 * because RRF gives it two votes (`2 / 62 = 0.0323`) against one (`1 / 61 = 0.0164`). With the channel
 * depth fixed to the search width it is never in the list and cannot be found.
 *
 * ## What the test corpus is
 *
 * Three turns -- the lexical-only favourite, the vector-only favourite, and the consensus runner-up --
 * plus a hand-built embedder so the vector order is exact and costs no model call.
 */
import { describe, expect, it } from 'vitest';
import type { LLM } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

import { assembleMemory } from '../assemble.js';
import { SearchIndex } from '../retrieval/search-index.js';

/** A table-keyed embedder: the vector order tests assert is the map below, not a model's. */
function embedder(table: Readonly<Record<string, readonly number[]>>) {
  return (texts: readonly string[]): Promise<readonly (readonly number[])[]> =>
    Promise.resolve(texts.map((text) => table[text] ?? [0, 1]));
}

/**
 * Query `alpha beta`; lexical ranks `A = "alpha beta"`-equivalent (turn 0) first and `C = "alpha gamma"`
 * second, vector ranks `B = "gamma"` first and `C` second. Turn 0 is orthogonal to the query vector so the
 * lexical favourite is absent from the vector list, and `C` is the only turn both channels rank.
 */
function consensusCorpus() {
  const turns = ['alpha beta alpha', 'gamma', 'alpha gamma'];
  const embed = embedder({
    'alpha beta': [1, 0],
    'alpha beta alpha': [0, 1],
    gamma: [1, 0],
    'alpha gamma': [0.6, 0.8],
  });
  return { turns, embed };
}

describe('SearchIndex channel depth (candidates)', () => {
  it('reports the resolved channel depth before and after a search', async () => {
    // The three pre-search states are "the option names it", "k names it" and "the module default", and
    // the fourth is the width a search actually resolved. A field that only ever reports one of them is
    // indistinguishable from a constant.
    expect(new SearchIndex().census().candidates).toBe(64);
    expect(new SearchIndex({ k: 7 }).census().candidates).toBe(7);
    expect(new SearchIndex({ k: 4, candidates: 10 }).census().candidates).toBe(10);
    const index = new SearchIndex({ embed: embedder({ x: [1, 0] }) });
    index.add(['x']);
    await index.search('x', 3);
    expect(index.census().candidates).toBe(3);
    expect(index.census().k).toBe(3);
  });

  it('widens the channel depth without widening the returned pool', async () => {
    const { turns, embed } = consensusCorpus();
    const narrow = new SearchIndex({ k: 1, embed });
    narrow.add(turns);
    await narrow.prime();
    expect((await narrow.search('alpha beta')).map((hit) => hit.turn)).toEqual([0]);

    const deep = new SearchIndex({ k: 1, candidates: 10, embed });
    deep.add(turns);
    await deep.prime();
    // `C` is second in both channels: two RRF votes beat each single-channel favourite.
    expect((await deep.search('alpha beta')).map((hit) => hit.turn)).toEqual([2]);
    expect(deep.census().pool).toBe(1);
    expect(deep.census().candidates).toBe(10);
    expect(deep.census().k).toBe(1);
  });

  it('truncates the single-channel result at k even when the channel ranks deeper', async () => {
    // The lexical-only no-rerank path returns the channel order directly; without the slice it would
    // return `candidates` hits for a `k = 1` search.
    const index = new SearchIndex({ k: 1, candidates: 10, channels: ['lexical'] });
    index.add(['alpha beta', 'alpha', 'alpha gamma', 'nothing here']);
    const hits = await index.search('alpha beta');
    expect(hits).toHaveLength(1);
    expect(hits[0]!.turn).toBe(0);
  });

  it('hands the reranker exactly k candidates drawn from the deeper fusion', async () => {
    const { turns, embed } = consensusCorpus();
    const seen: string[][] = [];
    const index = new SearchIndex({
      k: 2,
      candidates: 10,
      embed,
      rerank: async (pairs) => {
        seen.push(pairs.map((pair) => pair.candidateId));
        return pairs.map(() => 1);
      },
    });
    index.add(turns);
    await index.prime();
    const hits = await index.search('alpha beta');
    // The fused head is `C` then `A` (tie with `B` broken by first appearance in the lexical channel).
    expect(seen).toEqual([['2', '0']]);
    expect(hits.map((hit) => hit.turn)).toEqual([2, 0]);
    const census = index.census();
    expect(census.rerankPairs).toBe(2);
    expect(census.rerankCalls).toBe(1);
    expect(census.candidates).toBe(10);
    expect(census.k).toBe(2);
    expect(census.pool).toBe(2);
  });

  it('applies the channel depth inside each query of a multi-query plan', async () => {
    // Two queries: `E` is first in both lexical orders (two votes), `D` is second in both; the vector
    // channel agrees on `D` and excludes `E` (orthogonal). Narrow, the first lexical vote wins the outer
    // fusion on first appearance (`E` before the vector list); wide, `D` has a lexical and a vector vote.
    const turns = ['alpha beta gamma delta', 'alpha beta', 'gamma delta', 'alpha gamma'];
    const embed = embedder({
      'alpha beta': [1, 0, 0],
      'gamma delta': [0, 1, 0],
      'alpha beta gamma delta': [0, 0, 1],
      'alpha gamma': [0.5, 0.5, 0.7],
    });
    const plan = async (): Promise<readonly string[]> => ['alpha beta', 'gamma delta'];
    const narrow = new SearchIndex({
      k: 1,
      channels: ['lexical', 'vector'],
      embed,
      queryPlan: plan,
    });
    narrow.add(turns);
    await narrow.prime();
    expect((await narrow.search('alpha beta')).map((hit) => hit.turn)).toEqual([0]);

    const wide = new SearchIndex({
      k: 1,
      candidates: 3,
      channels: ['lexical', 'vector'],
      embed,
      queryPlan: plan,
    });
    wide.add(turns);
    await wide.prime();
    expect((await wide.search('alpha beta')).map((hit) => hit.turn)).toEqual([3]);
  });

  it('refuses a candidates option that is not a positive integer', () => {
    for (const candidates of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new SearchIndex({ k: 1, candidates })).toThrow(
        /SearchIndexOptions\.candidates must be a positive integer/,
      );
    }
  });

  it('refuses a candidates option narrower than the width it would default to', () => {
    // `candidates` is the depth of the channels the fusion reads; a search cannot return more than the
    // fusion considered, and defaulting to the module width makes `{ candidates: 10 }` alone unsearchable.
    expect(() => new SearchIndex({ candidates: 10 })).toThrow(
      /SearchIndexOptions\.candidates=10 is narrower than the search width \(64\)/,
    );
    expect(() => new SearchIndex({ k: 5, candidates: 4 })).toThrow(
      /SearchIndexOptions\.candidates=4 is narrower than the search width \(5\)/,
    );
    expect(() => new SearchIndex({ k: 5, candidates: 5 })).not.toThrow();
  });

  it('refuses a per-call search wider than the configured channel depth and keeps the last reading', async () => {
    const index = new SearchIndex({ k: 2, candidates: 4, channels: ['lexical'] });
    index.add(['alpha beta', 'alpha', 'alpha gamma']);
    await index.search('alpha beta');
    const before = index.census();
    expect(before.k).toBe(2);
    expect(before.candidates).toBe(4);
    await expect(index.search('alpha beta', 5)).rejects.toThrow(
      /search k=5 is wider than SearchIndexOptions\.candidates=4/,
    );
    const after = index.census();
    expect(after.k).toBe(before.k);
    expect(after.candidates).toBe(before.candidates);
    expect(after.pool).toBe(before.pool);
  });
});

describe('SearchIndex channel depth through assembleMemory', () => {
  const NOW = 1_759_470_000_000;
  const CONVERSATION = [
    { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
    { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
    { sessionId: 's2', ordinal: 0, text: 'The invoice was paid late again.' },
    { sessionId: 's3', ordinal: 0, text: 'Anke raised the rent in June.' },
  ];

  function quietLlm(): LLM {
    return {
      complete: async () => 'Berlin',
      completeStructured: async () => {
        throw new Error('unused by this file');
      },
    };
  }

  it('reaches the retrieval and reports the configured depth beside the width', async () => {
    const install = assembleMemory({
      llm: quietLlm(),
      now: NOW,
      storage: new SqliteStorage(),
      index: { k: 30, candidates: 100, channels: ['lexical'] },
    });
    await install.memory.remember(CONVERSATION);
    await install.memory.askStored('Where did I move in March?');
    const census = install.memory.lastIndexCensus();
    expect(census?.k).toBe(30);
    expect(census?.candidates).toBe(100);
    expect(census?.channels).toEqual(['lexical']);
  });

  it('refuses a depth narrower than the assembled width at assembly, before any store is touched', () => {
    // `assembleMemory` resolves a bare `k` to the registered width (256), so `{ candidates: 10 }` alone is
    // narrower than the width the same call would search at -- refused where the caller can read it rather
    // than after the first `remember()` has written to their store.
    expect(() =>
      assembleMemory({
        llm: quietLlm(),
        now: NOW,
        storage: new SqliteStorage(),
        index: { candidates: 10 },
      }),
    ).toThrow(/SearchIndexOptions\.candidates=10 is narrower than the search width \(256\)/);
  });
});
