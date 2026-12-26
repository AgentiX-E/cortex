/**
 * Gate 1's document declaration: hand the chunks an ingestion produced to the kernel's
 * `declareDocuments`, under the ids and text the decoder already anchored.
 *
 * ## Why the chunks become documents verbatim
 *
 * `declareDocuments` is the only authority on what a corpus says: every term, type and edge the
 * learning chain later admits is re-read from these documents at a code-point span. Mapping a
 * chunk to `{ id: chunk.id, text: chunk.text }` without trimming, normalising or renaming keeps
 * that authority on the bytes the decoder read — a chunk id that is stable in the bundle stays
 * stable as a document id, so the anchor recorded by `ingest` and the span admitted by
 * `admitLearning` name the same characters.
 *
 * The list of chunks is passed as-is even when a chunk carries a per-chunk refusal: refusals live
 * beside the bundle, and a document declaration refuses a broken chunk by its own problems rather
 * than by silently dropping it.
 */

import { declareDocuments, type DocumentReading } from '@agentix-e/cortex-core/ontology';

import type { NormalisedChunk } from '../spi/contracts.js';

/** Declare the bundle's chunks as the kernel's document set, in bundle order. */
export function declareChunkDocuments(chunks: readonly NormalisedChunk[]): DocumentReading {
  return declareDocuments(chunks.map((chunk) => ({ id: chunk.id, text: chunk.text })));
}
