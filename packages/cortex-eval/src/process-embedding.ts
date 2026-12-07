/**
 * The arm's own embedding calls go through the cache the run has already restored.
 *
 * ## The reading this file exists for
 *
 * `R1c` (`47795560434`) and its same-commit control `R1d` (`47815613441`) were dispatched with one input
 * changed — the reader's model — and 5 of 121 prompts were not byte-identical. That is a **failed criterion**
 * (`R1c.3`), so neither arm could be read against the other.
 *
 * The evidence pointed at the ranking rather than at the reader: the five questions' `evidenceChars` and
 * `evidenceTurns` were identical to the digit, their `featureRankings` had the same length and the same set of
 * ids and differed in order from position 24 onward, and `promptVariants` was `2` on fourteen of the 121
 * questions — **inside one arm**, across its own four repetitions. A window that moves between two passes of
 * the same question is not a repetition.
 *
 * `memoryArmConfig` carries the account of what produced the ranking:
 *
 * ```text
 * selfIndex=indexes:484+turns:117332+texts:81601+hits:35747+reuse:true+rerank:0/0+degraded:0
 * ```
 *
 * `texts:81601` are the texts the product's index handed to the embedder after its own memo missed them, and
 * `reuse:true` says a memo existed. The memo is **per `CortexMemory` instance**, and the arm builds one
 * instance per question per pass, so every one of the 484 index builds started with an empty memo and asked
 * the embedding endpoint for its whole corpus again. The endpoint is not reproducible across calls — this
 * repository has said so for months at the one place that priced it — so the same turn got a slightly
 * different vector in each of the four passes, two candidates two millionths apart swapped places at the
 * window boundary, and the prompt moved.
 *
 * `Restored 291294 embedding vectors` at the head of the same run is the other half: the run had restored a
 * cache of exactly those vectors and then never consulted it on this path, because the arm's embedder is the
 * bare provider client. The cache is read by `embedManyCached`, and `retrieval.ts`'s own paths use it; the
 * product's index does not.
 *
 * ## What the decorator is, and what it is not
 *
 * It is the process-wide cache in front of any `EmbeddingModel`, one line over `embedManyCached`. It is not a
 * second cache: the same `Map` that the restore fills and the persist reads, which is what makes "the arm read
 * the vectors this run restored" a fact rather than a hope.
 *
 * It is applied to the **arm's embedder**, below the product's own memo. The two answer different questions
 * and both are wanted: the memo is per instance and decides what one index asks for, this is per process and
 * decides what the provider is asked for. Stacked, a repeated question in a later pass finds the vectors the
 * first pass paid for — which is the determinism the reading needs and the bill the campaign is trying to
 * stop paying twice.
 *
 * ## Why this is not inside the product
 *
 * The product ships the same idea at the seam it owns: `CortexMemory` takes `index.store`, and
 * `assembleMemory` builds one store per assembly and hands it to both the index and the disclosure boundary.
 * A deployment assembles once and asks many questions, so its store already outlives every index it builds.
 * The arm assembles **once per question**, which is the bench's shape rather than a deployment's — the fix
 * therefore belongs to the instrument, and putting a second cache policy in the product to serve an
 * instrument would be the tail wagging the dog.
 */
import type { EmbeddingModel } from '@agentix-e/cortex-core';

import { embedManyCached } from './retrieval.js';

/**
 * The same model, with the process-wide cache in front of `embed`.
 *
 * `identity` is forwarded only when the wrapped model states one. Copying `identity: undefined` onto the
 * decorator would turn "this model does not say which space it is" into "this model said nothing", and the
 * second is a value an `EmbeddingSpace` would then compare against another model's silence.
 */
export function withProcessEmbeddingCache(embedding: EmbeddingModel): EmbeddingModel {
  const identity = embedding.identity?.bind(embedding);
  return {
    embed: (texts: string[]) => embedManyCached(embedding, texts),
    dimension: () => embedding.dimension(),
    ...(identity === undefined
      ? {}
      : { identity: (): ReturnType<NonNullable<EmbeddingModel['identity']>> => identity() }),
  };
}
