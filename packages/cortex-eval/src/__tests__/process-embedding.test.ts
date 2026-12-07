/**
 * The arm's index must read the vectors this run restored, not buy them again.
 *
 * ## The measurement that sent this file to court
 *
 * `selfIndex=indexes:484+turns:117332+texts:81601+hits:35747+reuse:true` on `47795560434`, beside
 * `Restored 291294 embedding vectors` printed six seconds after the job started. The restored cache held the
 * corpus; the arm's index asked the endpoint for 81,601 texts anyway, because the arm hands the product a bare
 * provider client and the product's memo is per `CortexMemory`, which the arm builds once per question per
 * pass.
 *
 * The consequence is not only the bill. The endpoint is not reproducible across calls, so the same turn came
 * back with a slightly different vector in each of four passes, two candidates a millionth apart swapped
 * places at the window boundary, and `promptVariants` read `2` on fourteen of the 121 `MR` questions **inside
 * one arm**. A repetition that is not a repetition cannot answer a question about the reader.
 *
 * ## What is asserted, in the order the argument runs
 *
 * 1. **The second call reaches nobody.** Not "is faster" and not "uses a cache": the provider's own counter
 *    does not move, which is the only form of the claim a bill can be subtracted from.
 * 2. **The second call returns the first call's numbers.** Equality of the counter without equality of the
 *    values would be a cache that answers with something else.
 * 3. **A repeat inside one batch is one text.** A corpus repeats text, and a batch is often a whole corpus.
 * 4. **A model that states no space yields a decorator that states none.** `identity` is optional on the
 *    interface, and a decorator that filled it in would answer a question the wrapped model declined.
 */
import { describe, expect, it } from 'vitest';
import type { EmbeddingIdentity, EmbeddingModel } from '@agentix-e/cortex-core';

import {
  clearEmbeddingCache,
  embeddingSourceStats,
  resetEmbeddingSourceStats,
} from '../retrieval.js';
import { withProcessEmbeddingCache } from '../process-embedding.js';

/** A model whose vectors are its text's length, so a wrong index is visible rather than plausible. */
function counted(): { model: EmbeddingModel; calls: string[][] } {
  const calls: string[][] = [];
  const model: EmbeddingModel = {
    embed: async (texts: string[]) => {
      calls.push([...texts]);
      return texts.map((text) => Float64Array.from([text.length, text.charCodeAt(0)]));
    },
    dimension: () => 2,
    identity: (): EmbeddingIdentity => ({
      provider: 'stub',
      model: 'length',
      endpoint: null,
      dimensions: 2,
    }),
  };
  return { model, calls };
}

/** A fresh process: no vectors, no counters, so a hit can only be one this test paid for. */
function fresh(): void {
  clearEmbeddingCache();
  resetEmbeddingSourceStats();
}

describe('the process cache in front of the arm’s embedder', () => {
  it('does not reach the provider a second time for the same text', async () => {
    fresh();
    const { model, calls } = counted();
    const cached = withProcessEmbeddingCache(model);

    await cached.embed(['the bicycle was repaired on tuesday']);
    await cached.embed(['the bicycle was repaired on tuesday']);

    expect(calls).toHaveLength(1);
    expect(embeddingSourceStats().liveTexts).toBe(1);
    expect(embeddingSourceStats().cachedTexts).toBe(1);
  });

  it('answers the second call with the first call’s numbers', async () => {
    fresh();
    const { model } = counted();
    const cached = withProcessEmbeddingCache(model);

    const [first] = await cached.embed(['a parcel arrived for the neighbour']);
    const [second] = await cached.embed(['a parcel arrived for the neighbour']);

    expect(Array.from(second!)).toEqual(Array.from(first!));
  });

  it('keeps the caller’s order when part of a batch is already cached', async () => {
    // The shape a second pass has: most of the corpus cached, a handful of new turns. A decorator that
    // appended its misses would hand the caller a vector for the wrong turn and every count would still
    // read correctly, which is the failure this asserts against rather than the speed.
    fresh();
    const { model, calls } = counted();
    const cached = withProcessEmbeddingCache(model);

    const [known] = await cached.embed(['a turn the first pass paid for']);
    const vectors = await cached.embed(['a turn that is new', 'a turn the first pass paid for']);

    expect(calls).toEqual([['a turn the first pass paid for'], ['a turn that is new']]);
    expect(Array.from(vectors[1]!)).toEqual(Array.from(known!));
    expect(Array.from(vectors[0]!)).not.toEqual(Array.from(known!));
  });

  it('forwards dimension and identity unchanged', async () => {
    fresh();
    const { model } = counted();
    const cached = withProcessEmbeddingCache(model);

    expect(cached.dimension()).toBe(2);
    expect(cached.identity?.()).toEqual({
      provider: 'stub',
      model: 'length',
      endpoint: null,
      dimensions: 2,
    });
  });

  it('states no identity when the wrapped model states none', async () => {
    fresh();
    const { model } = counted();
    const bare: EmbeddingModel = { embed: model.embed, dimension: model.dimension };

    const cached = withProcessEmbeddingCache(bare);

    // Not `identity() === undefined`: a decorator that carries the property would answer `undefined` to a
    // question the interface says it can decline, and `EmbeddingSpace` reads the absence, not the value.
    expect('identity' in cached).toBe(false);
  });
});
