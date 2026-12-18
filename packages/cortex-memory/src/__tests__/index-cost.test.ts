/**
 * What a run's own retrieval cost, summed rather than estimated.
 *
 * ## Why this is not `index-reuse.test.ts`
 *
 * That file pins one census at a time: what the index for *this* question did. This pins the total, which
 * is the only number an arm can read after the run. The distinction is load-bearing rather than tidy: the
 * per-question census is overwritten by the next question, so a report that read it after a 500-question
 * run would price one question and call it five hundred. Multiplying the last one by the question count
 * is the estimate this file exists to make unnecessary.
 *
 * ## What is asserted, and why each assertion can fail
 *
 * 1. **The total reconciles with the embedder.** `embedTexts` is compared against the number of texts the
 *    fake model was actually asked for. A counter that drifted from the calls would pass every "is it a
 *    number" assertion and price a run wrongly, which is the failure the cost axis cannot see in accuracy.
 * 2. **Three states stay three.** No `index` at all, `index` present but overridden by `relevanceFor`, and
 *    `index` used: the first two return `undefined` and the third returns a record. A product that always
 *    returned a zeroed record would make "the product never ranked anything" indistinguishable from "the
 *    product ranked and the store saved nothing".
 * 3. **`reuse` is a conjunction.** One index without a store makes the total incomparable with a run that
 *    had one throughout, and `and` is the only spelling of that.
 */
import { describe, expect, it } from 'vitest';
import type { LLM, MemoryValue, ValueFunction } from '@agentix-e/cortex-core';

import { CortexMemory } from '../memory.js';
import { foldIndexCost, type SearchCensus } from '../retrieval/search-index.js';
import type { CortexMemoryOptions } from '../types.js';

const NOW = 1_759_470_000_000;

const OPEN_GATE = {
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: Number.POSITIVE_INFINITY,
  valueFunction: ((_memory: MemoryValue) => 1) as ValueFunction,
} as const;

const CORPUS = [
  'the bicycle was repaired on tuesday',
  'a parcel arrived for the neighbour',
  'the invoice was paid late again',
  'rain cancelled the football match',
];

const QUESTIONS = [
  'when was the bicycle repaired?',
  'did the parcel arrive?',
  'why was the invoice late?',
];

/** A bag-of-words embedder that records every batch, so the counter can be reconciled with the calls. */
function recordingEmbed(): {
  batches: string[][];
  texts: () => number;
  embed: (texts: string[]) => Promise<number[][]>;
} {
  const batches: string[][] = [];
  const vocabulary = ['bicycle', 'parcel', 'invoice', 'rain', 'paid', 'late', 'arrived'];
  return {
    batches,
    texts: () => batches.reduce((total, batch) => total + batch.length, 0),
    embed: (texts) => {
      batches.push([...texts]);
      return Promise.resolve(
        texts.map((text) => {
          const words = new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
          return vocabulary.map((term) => (words.has(term) ? 1 : 0));
        }),
      );
    },
  };
}

function recorder(): LLM {
  return {
    complete: () => Promise.resolve('42'),
    completeStructured: () => Promise.reject(new Error('unused by this package')),
  };
}

/** Answer every question in order and return the instance, so the total can be read at the end. */
async function askAll(options: Partial<CortexMemoryOptions>): Promise<CortexMemory> {
  const system = new CortexMemory({ now: NOW, gate: OPEN_GATE, llm: recorder(), ...options });
  for (const question of QUESTIONS) await system.answer(question, [...CORPUS]);
  return system;
}

describe('the product reports what its own retrieval cost a run', () => {
  it('reports nothing when no index is configured', async () => {
    const system = await askAll({});
    expect(system.indexCost()).toBeUndefined();
  });

  it('reports nothing when `relevanceFor` overrode the index, because no index was built', async () => {
    // The product would otherwise build an index it never ranks with, and the artifact would price a stage
    // the run did not use. The override is what a measured arm passes, so this is the state that matters.
    const system = await askAll({
      index: { embed: recordingEmbed().embed },
      relevanceFor: () => 1,
    });
    expect(system.indexCost()).toBeUndefined();
    expect(system.lastIndexCensus()).toBeUndefined();
  });

  it('sums three questions into one record that reconciles with the embedder', async () => {
    const embedder = recordingEmbed();
    const system = await askAll({ index: { embed: embedder.embed } });

    expect(system.indexCost()).toEqual({
      indexes: 3,
      turns: 12,
      embedCalls: 4,
      embedTexts: 7,
      memoHits: 8,
      reuse: true,
      rerankCalls: 0,
      rerankDegraded: 0,
      // No reranker in this arm, so the stage's three counters are zero rather than absent: a census that
      // omitted them could not be told apart from one produced before the fields existed.
      rerankPairs: 0,
      rerankChanged: 0,
      rerankClipped: 0,
      // No reranker, so no characters left this process. Present for the reason above: zero is a stage that
      // was configured and sent nothing, and an absent field is a census from before the stage existed.
      rerankChars: 0,
      // No reranker, so nothing failed and nothing is explained. Present for the reason the counters above
      // are: an absent field is a census from before the stage existed, and `null` is a stage that was
      // configured and answered every pair.
      rerankFailure: null,
      embedDegraded: 0,
      // One query per retrieval, which is what a run that configures no plan should read: the
      // product's own wording, not the harness's expectation. A run that grew this number without
      // growing `indexes` is a run whose `queryPlan` acted, and the pair is the receipt.
      queries: 3,
    });
    // The counter and the model agree: four turns once, then one question per question.
    expect(system.indexCost()?.embedTexts).toBe(embedder.texts());
  });

  it('reproduces the cold total when reuse is refused, so the two runs are one variable apart', async () => {
    const embedder = recordingEmbed();
    const system = await askAll({ index: { embed: embedder.embed, reuse: false } });

    expect(system.indexCost()).toMatchObject({
      indexes: 3,
      turns: 12,
      embedTexts: 15,
      memoHits: 0,
      reuse: false,
    });
    expect(system.indexCost()?.embedTexts).toBe(embedder.texts());
  });

  it('reports a lexical index as three indexes that cost no texts and had no store', async () => {
    const system = await askAll({ index: {} });
    expect(system.indexCost()).toMatchObject({
      indexes: 3,
      turns: 12,
      embedCalls: 0,
      embedTexts: 0,
      memoHits: 0,
      reuse: false,
    });
  });

  it('returns a copy, so a caller cannot rewrite the instance it just measured', async () => {
    const system = await askAll({ index: {} });
    const first = system.indexCost();
    const second = system.indexCost();
    expect(first).not.toBe(second);
    expect(first).toEqual(second);
  });
});

/** One census, as an index would report it. The fold is arithmetic, so the fields are the whole input. */
function census(overrides: Partial<SearchCensus> = {}): SearchCensus {
  return {
    turns: 4,
    terms: 9,
    vectors: 4,
    embedCalls: 2,
    embedTexts: 5,
    memoHits: 0,
    reuse: true,
    rerankCalls: 0,
    rerankDegraded: 0,
    rerankPairs: 0,
    rerankChanged: 0,
    rerankFailure: null,
    rerankClipped: 0,
    rerankChars: 0,
    embedDegraded: 0,
    embedFailure: null,
    queries: 1,
    // Present because `SearchCensus` is a shape, absent from `IndexCost` because a width is not a bill: the
    // fold adds calls, texts and hits, and the width is a property of one retrieval rather than a total.
    k: 64,
    // The channel depth a search resolves when `candidates` is absent: the same per-retrieval reading as
    // `k`, and the same exclusion from the fold.
    candidates: 64,
    // The same arrangement as `k`: how many hits one search produced is a per-retrieval reading, and a total
    // over searches would describe a corpus.
    pool: 4,
    channels: ['lexical', 'vector'],
    channelWeights: { lexical: 1, vector: 1 },
    ...overrides,
  };
}

describe('foldIndexCost', () => {
  it('counts the first index from nothing, without a seed record', () => {
    expect(foldIndexCost(undefined, census())).toEqual({
      indexes: 1,
      turns: 4,
      embedCalls: 2,
      embedTexts: 5,
      memoHits: 0,
      reuse: true,
      rerankCalls: 0,
      rerankDegraded: 0,
      rerankPairs: 0,
      rerankChanged: 0,
      rerankClipped: 0,
      rerankChars: 0,
      rerankFailure: null,
      embedDegraded: 0,
      queries: 1,
    });
  });

  it('adds every counter across indexes', () => {
    const total = foldIndexCost(
      foldIndexCost(undefined, census()),
      census({
        turns: 5,
        embedCalls: 1,
        embedTexts: 1,
        memoHits: 4,
        rerankCalls: 3,
        rerankDegraded: 1,
        // The reranker's own three counters, moved together because they are one stage: an arm that reports a
        // question count and not the pairs it scored cannot price the stage, and one that reports neither
        // `changed` nor `clipped` cannot say whether the ordering was consulted or merely arrived.
        rerankPairs: 128,
        rerankChanged: 2,
        rerankClipped: 7,
        // 128 passages of 768 characters is 98,304 -- the quantity the endpoint's own bound is stated in, and
        // the one a vendor's invoice multiplies. A fold that carried pairs and not the payload would price a
        // population and not a bill.
        rerankChars: 98304,
        // One index that fell back to lexical scoring. A field present in the per-question census and
        // missing from this fold would make the two tables disagree about the same run.
        embedDegraded: 1,
      }),
    );
    expect(total).toEqual({
      indexes: 2,
      turns: 9,
      embedCalls: 3,
      embedTexts: 6,
      memoHits: 4,
      reuse: true,
      rerankCalls: 3,
      rerankDegraded: 1,
      rerankPairs: 128,
      rerankChanged: 2,
      rerankClipped: 7,
      rerankChars: 98304,
      rerankFailure: null,
      embedDegraded: 1,
      queries: 2,
    });
  });

  it('keeps the message of the first failing index, not of the last one folded', () => {
    // Four passes over one endpoint report four copies of one sentence, and the last pass's copy is the one
    // that would survive a `??` read in the wrong direction. The first is the only one with no failure
    // before it -- see `SearchCensus.rerankFailure` -- and a run summarised by its last pass is a run whose
    // 401 is published as a socket timeout, which is a different repair.
    const census = (failure: string | null): SearchCensus => ({
      turns: 0,
      terms: 0,
      vectors: 0,
      embedCalls: 0,
      embedTexts: 0,
      memoHits: 0,
      reuse: true,
      rerankCalls: 1,
      rerankDegraded: failure === null ? 0 : 1,
      rerankPairs: 1,
      rerankChanged: 0,
      rerankFailure: failure,
      rerankClipped: 0,
      rerankChars: 0,
      embedDegraded: 0,
      embedFailure: null,
      queries: 1,
      pool: 0,
      k: 1,
      candidates: 1,
      channels: [],
      channelWeights: { lexical: 1, vector: 1 },
    });
    const first = foldIndexCost(undefined, census('the endpoint said 401'));
    const second = foldIndexCost(first, census('the socket closed'));
    expect(second.rerankCalls).toBe(2);
    expect(second.rerankDegraded).toBe(2);
    expect(second.rerankFailure).toBe('the endpoint said 401');
    // A fold that answered a later index with `null` because *that* index had no failure would erase the
    // only record of one, which is the same defect as overwriting it.
    const third = foldIndexCost(second, census(null));
    expect(third.rerankFailure).toBe('the endpoint said 401');
  });

  it('reports reuse only when every index had a store', () => {
    const withStore = foldIndexCost(undefined, census({ reuse: true }));
    expect(foldIndexCost(withStore, census({ reuse: false })).reuse).toBe(false);
    // And the conjunction does not latch the other way: a cold first index stays cold.
    const cold = foldIndexCost(undefined, census({ reuse: false }));
    expect(foldIndexCost(cold, census({ reuse: true })).reuse).toBe(false);
  });
});
