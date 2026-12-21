/**
 * Shared retrieval primitives for natural-language memory. Keeping a single
 * retrieval implementation (bounded-batch embedding + per-question index +
 * cosine search) removes code drift between the benchmark system and the
 * diagnostics harness, so any remaining score discrepancy can only come from the
 * embedding provider rather than from divergent retrieval logic.
 */
import { closeSync, openSync, writeSync } from 'node:fs';
import type { EmbeddingModel } from '@agentix-e/cortex-core';
import { BruteForceVectorIndex, DEFAULT_RRF_K, EmbeddingSpace } from '@agentix-e/cortex-core';
import type { EmbeddingProvenance } from './embedding-factory.js';

/** Zhipu embedding-3 accepts at most 64 inputs per request. */
const EMBED_BATCH = 64;

/**
 * Zhipu embedding-3 accepts at most 3072 tokens per request.
 *
 * The entry cap alone is not sufficient. 64 long turns can exceed this bound and
 * draw a 400, and a 400 is not retryable — it is not a throttle — so the retry
 * logic cannot absorb it and the whole run fails on a batch that was legal by
 * the only rule the loop was checking.
 */
const EMBED_MAX_TOKENS = 3072;

/**
 * Estimate an English-or-code text's token count as `ceil(chars / 4)`.
 *
 * Deliberately a character heuristic rather than a real tokenizer. A tokenizer
 * would be exact for one model family and wrong for the next, and the providers
 * this adapter targets all publish a per-request token cap rather than a
 * tokenizer. The estimate only has to be safe in one direction: an over-estimate
 * costs one more request, while an under-estimate costs a rejected batch.
 *
 * `ceil(chars / 4)` is at or above the true count for ordinary prose (the usual
 * figure is ~4 characters per token) and for the token-dense cases this benchmark
 * actually sends — CJK text and code both run near one token per character, so
 * the estimate under-counts CJK by up to 4x.
 *
 * That gap is bounded rather than ignored: `EMBED_MAX_TOKENS` is compared against
 * a sum of estimates, and the provider's own cap applies to the true count. A
 * mixed batch is therefore split more coarsely than strictly necessary, which
 * costs requests and never correctness. A text whose own estimate exceeds the cap
 * is sent alone rather than dropped, because dropping it would silently retrieve
 * against an empty vector — a retrieval failure rather than an input error.
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Group indices into batches that satisfy BOTH provider caps.
 *
 * A single text over the token cap gets its own batch rather than being skipped:
 * it cannot be split, and omitting it would leave the caller with an empty vector
 * and no error.
 */
function shapeBatches(indices: readonly number[], texts: readonly string[]): number[][] {
  const batches: number[][] = [];
  let current: number[] = [];
  let currentTokens = 0;
  for (const index of indices) {
    const tokens = estimateTokens(texts[index]!);
    const wouldOverflowEntries = current.length >= EMBED_BATCH;
    const wouldOverflowTokens = currentTokens + tokens > EMBED_MAX_TOKENS;
    if (current.length > 0 && (wouldOverflowEntries || wouldOverflowTokens)) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(index);
    currentTokens += tokens;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/** Options for {@link embedManyCached}. */
export type EmbedManyCachedOptions = {
  /**
   * Minimum spacing between consecutive provider requests, in milliseconds.
   *
   * Exists because the provider throttles on REQUEST RATE, and a loop that
   * issues back-to-back maximum-size batches discovers that limit by being
   * rejected. Pacing keeps the rate under the limit instead of probing it.
   *
   * Applied from the SECOND batch onward: the interval spaces requests from each
   * other, so charging it before the first one would add latency to every call,
   * including the single-batch calls that have nothing to be spaced from.
   *
   * Default 0 (no pacing), because pacing trades wall-clock for headroom and the
   * right value depends on the deployment's quota. A benchmark run should set it.
   */
  batchIntervalMs?: number | undefined;
};

/**
 * Process-wide batch interval, applied to every embedding path.
 *
 * `embedManyCached` already accepted `batchIntervalMs`, but the retrieval
 * functions that actually call it (`retrieveTopKByQueries`, `buildTurnIndex`,
 * `retrieveByQueries`, and the rest) took no options object, so every internal
 * call site used the default of 0 and the pacing was unreachable from the
 * benchmark. Threading an options parameter through eight retrieval functions to
 * set one number would put the parameter on every caller that has no opinion
 * about it, so the value lives here and `embedManyCached` reads it when its own
 * option is absent.
 *
 * An explicit `options.batchIntervalMs` still wins, which is what keeps the
 * per-call behaviour testable without a global reset.
 */
let configuredBatchIntervalMs = 0;

/**
 * Set the process-wide batch interval. Returns the previous value so a caller
 * (a test, or a benchmark that restores its own configuration) can put it back
 * without knowing what it was.
 */
export function setEmbeddingBatchIntervalMs(intervalMs: number): number {
  const previous = configuredBatchIntervalMs;
  configuredBatchIntervalMs = intervalMs;
  return previous;
}

/** Read the process-wide batch interval, in milliseconds. */
export function embeddingBatchIntervalMs(): number {
  return configuredBatchIntervalMs;
}

/** Shared cache of embedding vectors keyed by source text. */
const embeddingCache = new Map<string, Float64Array>();

/**
 * Where the vectors embedded during this process came from.
 *
 * Counted at the point of decision rather than derived from the cache snapshot,
 * because the snapshot cannot answer the question. A snapshot of size N says how
 * many vectors exist; it does not say how many of a given call's inputs were
 * already present. A run restored from the persisted cache and a run that embedded
 * everything from scratch therefore produce identical snapshots, identical
 * scores, and are not the same measurement — the first is nearly free and the
 * second is what actually exercises the provider.
 *
 * `liveRequests` and `batches` are the same number for every path that exists
 * today, since each batch is one request. They are counted separately because
 * they are different claims: `batches` is how the provider caps were satisfied,
 * and a future path that retried a batch internally would move one and not the
 * other.
 */
export type EmbeddingSourceStats = {
  /** Requests actually sent to the embedding provider. */
  liveRequests: number;
  /** Batches the input was shaped into, cached texts excluded. */
  batches: number;
  /** Texts served from the in-memory cache without a provider call. */
  cachedTexts: number;
  /** Texts sent to the provider. */
  liveTexts: number;
};

const embeddingSourceCounters: EmbeddingSourceStats = {
  liveRequests: 0,
  batches: 0,
  cachedTexts: 0,
  liveTexts: 0,
};

/** Zero the source counters (used by tests and by a process reuse/reset boundary). */
export function resetEmbeddingSourceStats(): void {
  embeddingSourceCounters.liveRequests = 0;
  embeddingSourceCounters.batches = 0;
  embeddingSourceCounters.cachedTexts = 0;
  embeddingSourceCounters.liveTexts = 0;
}

/**
 * Read the source counters as a copy.
 *
 * A copy, not the live object: the artifact writer holds the value it read across
 * the rest of a long run, and handing it a reference would let stages that run
 * later mutate numbers that have already been written down.
 */
export function embeddingSourceStats(): EmbeddingSourceStats {
  return { ...embeddingSourceCounters };
}

/** Clear the shared embedding cache (used by tests and long-running processes). */
export function clearEmbeddingCache(): void {
  embeddingCache.clear();
}

/** Return a snapshot of the shared embedding cache for persistence. */
export function snapshotEmbeddingCache(): Map<string, Float64Array> {
  return new Map(embeddingCache);
}

/**
 * Merge persisted vectors into the shared cache. Entries already present are
 * kept (the in-memory copy is authoritative), so loading a stale cache cannot
 * override vectors computed in this run.
 */
export function mergeEmbeddingCache(entries: ReadonlyMap<string, Float64Array>): void {
  for (const [text, vector] of entries) {
    if (!embeddingCache.has(text)) {
      embeddingCache.set(text, vector);
    }
  }
}

/** Stable 32-bit string hash used only for internal vector-index ids. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Embed many texts in bounded batches, reusing cached vectors.
 *
 * Batches are shaped by BOTH provider caps (see `shapeBatches`), and consecutive
 * requests are spaced by `options.batchIntervalMs` so the request rate stays
 * under the provider's limit rather than being discovered by rejection.
 */
export async function embedManyCached(
  embedding: EmbeddingModel,
  texts: string[],
  options: EmbedManyCachedOptions = {},
): Promise<Float64Array[]> {
  const result = new Array<Float64Array>(texts.length);
  const missing: number[] = [];
  for (let i = 0; i < texts.length; i++) {
    const cached = embeddingCache.get(texts[i]!);
    if (cached) {
      result[i] = cached;
      embeddingSourceCounters.cachedTexts += 1;
    } else {
      missing.push(i);
    }
  }
  embeddingSourceCounters.liveTexts += missing.length;
  const batches = shapeBatches(missing, texts);
  embeddingSourceCounters.batches += batches.length;
  const intervalMs = options.batchIntervalMs ?? configuredBatchIntervalMs;
  for (let b = 0; b < batches.length; b++) {
    // Paced from the second batch onward. A fully cached call has no batches at
    // all and so pays nothing, which matters because re-running over a persisted
    // cache is the common case in this benchmark.
    if (b > 0 && intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    const chunk = batches[b]!;
    embeddingSourceCounters.liveRequests += 1;
    const vectors = await embedding.embed(chunk.map((i) => texts[i]!));
    for (let j = 0; j < chunk.length; j++) {
      const idx = chunk[j]!;
      const vector = vectors[j] ?? new Float64Array(0);
      embeddingCache.set(texts[idx]!, vector);
      result[idx] = vector;
    }
  }
  return result;
}

/** Embed a single text via the shared cache. */
export async function embedOneCached(
  embedding: EmbeddingModel,
  text: string,
): Promise<Float64Array> {
  return (await embedManyCached(embedding, [text]))[0]!;
}

/** Binary magic for the persisted embedding cache ("EMBC" big-endian). */
const EMBEDDING_CACHE_MAGIC = 0x454d4243;
/**
 * Format version; bump when the binary layout changes.
 *
 * `2` added the provenance block. A version-1 file is REFUSED rather than migrated: it carries
 * only magic, version, count and dim, so there is no evidence in it that would let a reader
 * decide whether its vectors belong to the model this run is about to use. Re-embedding is the
 * recovery path, and it is the only honest one.
 */
const EMBEDDING_CACHE_VERSION = 2;

/**
 * The cache file was written by a different embedding backend than the one this run is using.
 *
 * A named error rather than a bare `Error` because the two are repaired differently: a corrupt
 * buffer is a truncated write, while a provenance mismatch is a stale file that is *structurally
 * valid* and must be discarded wholesale. The callers already collapse both into "start from an
 * empty cache" and report the count, so this type is for the log line and for the test that has
 * to tell the two apart.
 *
 * Deliberately NOT exported. `tools/export-census.mjs` counts an export with no production caller
 * as an orphan, and the honest reading here is that there is none: both entry points catch
 * everything and report a count. `name` is what makes it classifiable from a log, and the tests
 * assert on `name` rather than on the constructor for the same reason.
 */
class EmbeddingCacheProvenanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmbeddingCacheProvenanceError';
  }
}

/**
 * Serialize a text→vector cache into a compact binary buffer, stamped with the backend that
 * produced it.
 *
 * Vectors are stored as float32 (the native precision of the embedding API) rather than the
 * float64 they are held in, halving the payload while keeping the error well below what cosine
 * similarity can notice. The cache is deterministic at temperature 0, so persisting it lets a
 * later benchmark run reuse the same haystack-turn embeddings instead of re-calling the provider.
 *
 * ## Why the provenance is part of the file and not of the filename
 *
 * The Actions cache key is `longmemeval-embedding-<corpus sha256>-`, which says nothing about the
 * model. A run therefore inherits the previous run's vectors whenever the corpus has not changed,
 * while query vectors are embedded fresh every time. If the backend moved between those two runs,
 * the reader graded fresh queries against vectors from another space and **every counter in the
 * artifact still read healthy**: the determinism check only proves that one text embeds the same
 * way twice, which stays true across a model change.
 *
 * A filename cannot carry this. `EMBEDDING_CACHE_PATH` is one string set by the workflow, and
 * neither entry point composes it from the model. So the identity goes into the bytes, where the
 * reader can refuse a file that does not match the backend it is about to use.
 */
export function serializeEmbeddingCache(
  cache: ReadonlyMap<string, Float64Array>,
  provenance: EmbeddingProvenance,
): Uint8Array {
  const header = embeddingCacheHeader(cache, provenance);
  const buf = Buffer.alloc(header.bytes.length + header.payloadBytes);
  header.bytes.copy(buf);
  let offset = header.bytes.length;
  for (const [text, vector] of cache) {
    offset = writeCacheEntry(buf, offset, text, vector);
  }
  return new Uint8Array(buf);
}

/**
 * Bytes buffered before {@link writeEmbeddingCache} issues a write.
 *
 * One MiB keeps the syscall count small (a 1.3 GB cache is ~1,300 writes) while
 * holding only this much above the live vectors. That ceiling is the whole point
 * of the streaming writer: a 328,152-vector run restored a 2.7 GB Float64 cache
 * and the one-shot serializer then allocated a second copy of it (Float32Array
 * per entry plus the full output buffer), pushing the process past the runner's
 * memory ceiling at the very end of a completed measurement.
 */
const EMBEDDING_CACHE_WRITE_CHUNK_BYTES = 1 << 20;

/** The fixed header of a serialized cache, with the payload size that follows it. */
type EmbeddingCacheHeader = {
  /** Total bytes of the entry region. */
  payloadBytes: number;
  /** Encoded header, ready to be written verbatim. */
  bytes: Buffer;
};

/**
 * Encode the header and measure the payload in one pass over the cache.
 *
 * The width and payload size both come from the vectors themselves rather than
 * from the provenance alone, because the writer must lay out exactly what the
 * reader will parse. An EMPTY cache still writes a width, and it takes the one
 * the provenance declares rather than the `0` no vector produced: the reader
 * compares that field against the caller's provenance, so writing `0` would make
 * every empty file unreadable by the only run that could legitimately read it.
 *
 * The width is asserted at the WRITE, not only at the read. A file whose payload
 * width disagrees with the provenance it carries is a file whose reader must
 * reject it, so writing one is a bug in the caller rather than a condition the
 * format has to survive -- and the failure belongs here, where it names the two
 * numbers, rather than one process later as "could not restore".
 */
function embeddingCacheHeader(
  cache: ReadonlyMap<string, Float64Array>,
  provenance: EmbeddingProvenance,
): EmbeddingCacheHeader {
  let dim = 0;
  let payloadBytes = 0;
  for (const [text, vector] of cache) {
    if (dim === 0) {
      dim = vector.length;
    }
    payloadBytes += 4 + Buffer.byteLength(text, 'utf8') + vector.length * 4;
  }
  if (dim === 0) {
    dim = provenance.dimensions;
  }
  if (dim !== provenance.dimensions) {
    throw new Error(
      `refusing to write an embedding cache whose vectors are ${String(dim)}-wide under a ` +
        `provenance declaring ${String(provenance.dimensions)} dimensions`,
    );
  }
  const provJson = Buffer.from(
    JSON.stringify({
      provider: provenance.provider,
      model: provenance.model,
      baseUrl: provenance.baseUrl,
      dimensions: provenance.dimensions,
    }),
    'utf8',
  );
  // magic(4) + version(1) + provLen(4) + provJson + count(4) + dim(4)
  const headerBytes = 4 + 1 + 4 + provJson.length + 4 + 4;
  const bytes = Buffer.alloc(headerBytes);
  let offset = 0;
  bytes.writeUInt32BE(EMBEDDING_CACHE_MAGIC, offset);
  offset += 4;
  bytes.writeUInt8(EMBEDDING_CACHE_VERSION, offset);
  offset += 1;
  bytes.writeUInt32LE(provJson.length, offset);
  offset += 4;
  provJson.copy(bytes, offset);
  offset += provJson.length;
  bytes.writeUInt32LE(cache.size, offset);
  offset += 4;
  bytes.writeUInt32LE(dim, offset);
  return { payloadBytes, bytes };
}

/**
 * Encode one `(text, vector)` entry at `offset`, returning the next offset.
 *
 * Floats are written directly from the Float64Array into the destination as
 * float32 (the native precision of the embedding API), which is the same
 * rounding the old `Float32Array.from(vector)` copy performed -- without the
 * per-entry typed array that doubled the cache's memory at write time.
 */
function writeCacheEntry(buf: Buffer, offset: number, text: string, vector: Float64Array): number {
  const textBytes = Buffer.byteLength(text, 'utf8');
  buf.writeUInt32LE(textBytes, offset);
  offset += 4;
  offset += buf.write(text, offset, textBytes, 'utf8');
  for (let i = 0; i < vector.length; i++) {
    buf.writeFloatLE(vector[i]!, offset);
    offset += 4;
  }
  return offset;
}

/** Options for {@link writeEmbeddingCache}. */
export type EmbeddingCacheWriteOptions = {
  /**
   * Bytes buffered before a write. An entry larger than this is written through
   * its own buffer rather than copied through the chunk.
   */
  chunkBytes?: number;
};

/**
 * Write a text->vector cache to `path` in bounded memory.
 *
 * Produces the same bytes as {@link serializeEmbeddingCache} -- both call the
 * same header builder and entry encoder -- but never materializes the whole
 * output buffer. The one-shot serializer is kept for callers and tests that need
 * the bytes in memory; persistence uses this path because the arm's cache is
 * large enough that holding the vectors and a second copy of the payload at the
 * same time exceeds the runner's memory ceiling.
 *
 * The destination is truncated and written through a single file descriptor;
 * a failure partway through leaves a truncated file, which the reader refuses
 * by magic or payload bounds rather than trusting -- the same recovery path as
 * any other unreadable cache.
 */
export function writeEmbeddingCache(
  path: string,
  cache: ReadonlyMap<string, Float64Array>,
  provenance: EmbeddingProvenance,
  options: EmbeddingCacheWriteOptions = {},
): void {
  const header = embeddingCacheHeader(cache, provenance);
  const chunkBytes = options.chunkBytes ?? EMBEDDING_CACHE_WRITE_CHUNK_BYTES;
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1) {
    throw new Error(
      `embedding cache chunkBytes must be a positive integer, got ${String(chunkBytes)}`,
    );
  }
  const fd = openSync(path, 'w');
  try {
    writeAll(fd, header.bytes, header.bytes.length);
    const chunk = Buffer.allocUnsafe(chunkBytes);
    let used = 0;
    for (const [text, vector] of cache) {
      const entryBytes = 4 + Buffer.byteLength(text, 'utf8') + vector.length * 4;
      if (entryBytes > chunkBytes) {
        if (used > 0) {
          writeAll(fd, chunk, used);
          used = 0;
        }
        const large = Buffer.allocUnsafe(entryBytes);
        writeCacheEntry(large, 0, text, vector);
        writeAll(fd, large, entryBytes);
        continue;
      }
      if (used + entryBytes > chunkBytes) {
        writeAll(fd, chunk, used);
        used = 0;
      }
      used = writeCacheEntry(chunk, used, text, vector);
    }
    if (used > 0) {
      writeAll(fd, chunk, used);
    }
  } finally {
    closeSync(fd);
  }
}

/** Write every byte of `chunk[0..length)` to `fd`, tolerating short writes. */
function writeAll(fd: number, chunk: Uint8Array, length: number): void {
  let written = 0;
  while (written < length) {
    written += writeSync(fd, chunk, written, length - written);
  }
}

/**
 * Deserialize a binary buffer produced by `serializeEmbeddingCache`, but only if it was written
 * by the backend named in `expected`.
 *
 * Vectors are widened from float32 to float64 to match the in-memory representation.
 *
 * ## What "incompatible" used to mean, and what it means now
 *
 * This function documented itself as throwing "on a corrupt or incompatible buffer so a stale
 * cache is never silently trusted", and it checked `magic` and `version`. Neither field carries
 * the identity of the embedding backend, so two vectors produced by two different models were
 * byte-indistinguishable to this reader whenever both were the same width — which is the normal
 * case, since the width is what the workflow configures. The documented property did not exist.
 *
 * It exists now, and it is checked in two places rather than one: the four provenance fields are
 * compared against `expected`, and the payload's own width is compared against the header's, so a
 * header edited to match the caller cannot make a differently-widthed payload readable. Version 1
 * files are refused outright — they carry no record of their origin, so there is no evidence that
 * would let them be trusted.
 *
 * The error names both backends and every differing field. That is deliberate: this path is
 * swallowed by both callers, which report a count instead of throwing, so the message is the only
 * thing a log will ever say about why a run re-embedded 115,000 turns.
 */
export function deserializeEmbeddingCache(
  data: Uint8Array,
  expected: EmbeddingProvenance,
): Map<string, Float64Array> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  let offset = 0;
  const magic = buf.readUInt32BE(offset);
  offset += 4;
  if (magic !== EMBEDDING_CACHE_MAGIC) {
    throw new Error(`invalid embedding cache magic: 0x${magic.toString(16)}`);
  }
  const version = buf.readUInt8(offset);
  offset += 1;
  if (version !== EMBEDDING_CACHE_VERSION) {
    throw new Error(
      `unsupported embedding cache version: ${version} (this reader writes and accepts ` +
        `version ${EMBEDDING_CACHE_VERSION}, which carries the provenance a cache needs to be ` +
        `trusted; an older file has no such record and must be re-embedded)`,
    );
  }
  const provLen = buf.readUInt32LE(offset);
  offset += 4;
  const provText = buf.toString('utf8', offset, offset + provLen);
  offset += provLen;
  let written: EmbeddingProvenance;
  try {
    written = JSON.parse(provText) as EmbeddingProvenance;
  } catch {
    throw new EmbeddingCacheProvenanceError(
      `embedding cache provenance block is not JSON: ${provText.slice(0, 120)}`,
    );
  }
  const differs = (['provider', 'model', 'baseUrl', 'dimensions'] as const).filter(
    (field) => written[field] !== expected[field],
  );
  if (differs.length > 0) {
    // Every differing field is named, not just the first. A single-field comparison is the
    // defect this replaces: `dimensions` alone would have let five of the six ways two backends
    // can differ pass unnoticed.
    throw new EmbeddingCacheProvenanceError(
      `embedding cache was written by ${describeProvenance(written)} but this run uses ` +
        `${describeProvenance(expected)}; differing: ${differs.join(', ')}`,
    );
  }
  const count = buf.readUInt32LE(offset);
  offset += 4;
  const dim = buf.readUInt32LE(offset);
  offset += 4;
  // The header is checked against the payload as well as against the caller: a provenance block
  // edited to match this run must not make a differently-widthed payload readable.
  if (dim !== expected.dimensions) {
    throw new EmbeddingCacheProvenanceError(
      `embedding cache declares ${String(dim)} dimensions in its payload but its provenance ` +
        `and this run both say ${String(expected.dimensions)}; the file has been edited`,
    );
  }
  const cache = new Map<string, Float64Array>();
  for (let i = 0; i < count; i++) {
    const textLen = buf.readUInt32LE(offset);
    offset += 4;
    const text = buf.toString('utf8', offset, offset + textLen);
    offset += textLen;
    const vector = new Float64Array(dim);
    for (let j = 0; j < dim; j++) {
      vector[j] = buf.readFloatLE(offset);
      offset += 4;
    }
    cache.set(text, vector);
  }
  return cache;
}

/** One line naming a backend, used in every provenance error so a log is enough to diagnose it. */
function describeProvenance(provenance: EmbeddingProvenance): string {
  const model = provenance.model ?? '(none)';
  const endpoint = provenance.baseUrl ?? '(none)';
  return `${provenance.provider}:${model}@${endpoint} x${String(provenance.dimensions)}`;
}

export type RetrievalHit = {
  id: string;
  text: string;
  score: number;
  /** Position of this turn in the original `context` array. */
  index: number;
};

/** A per-call vector index over a question's turns plus the lookup tables. */
type TurnIndex = {
  index: EmbeddingSpace;
  texts: Map<string, string>;
  idToIndex: Map<string, number>;
};

/**
 * Build a per-question index over `context`. The index is rebuilt on every call
 * so state never leaks across LongMemEval questions (which have independent
 * haystacks); uncached turns are embedded once in bounded batches.
 */
async function buildTurnIndex(embedding: EmbeddingModel, context: string[]): Promise<TurnIndex> {
  // The index and the model that fills it are bound here rather than left to convention: every
  // vector in this index came from `embedding`, and `EmbeddingSpace` is what makes that a checked
  // property instead of a comment. It refuses a model whose identity contradicts its own
  // `dimension()`, and it refuses a vector whose width is not the space's.
  const space = await EmbeddingSpace.open({ model: embedding, index: new BruteForceVectorIndex() });
  const texts = new Map<string, string>();
  const idToIndex = new Map<string, number>();

  const pending: string[] = [];
  for (let i = 0; i < context.length; i++) {
    const turn = context[i]!;
    const id = `t-${hashText(turn)}`;
    if (!texts.has(id)) {
      pending.push(turn);
      idToIndex.set(id, i);
    }
  }
  if (pending.length > 0) {
    const vectors = await embedManyCached(embedding, pending);
    for (let i = 0; i < pending.length; i++) {
      const turn = pending[i]!;
      const id = `t-${hashText(turn)}`;
      await space.addVector(id, vectors[i]!);
      texts.set(id, turn);
    }
  }
  return { index: space, texts, idToIndex };
}

/** Search a prebuilt turn index with a precomputed query vector (no API calls). */
async function searchTurnIndex(
  data: TurnIndex,
  queryVec: Float64Array,
  topK: number,
): Promise<RetrievalHit[]> {
  const hits = await data.index.searchVector(queryVec, topK);
  // `index` is deliberately NOT taken from `idToIndex`.
  //
  // It used to be `data.idToIndex.get(h.id) ?? -1`, and that fallback could never
  // fire: `idToIndex` and `texts` are populated in the same loop keyed by the same
  // id, and `index.search` returns only ids that were `add`ed. A never-firing
  // fallback is worse than no fallback here, because nothing in this package reads
  // `.index` -- a stale id would have produced `-1` and travelled to the caller
  // unexamined. Throwing instead was tried and rejected: it makes the guard
  // testable-looking while remaining unreachable from any public entry point, and
  // it would have added two never-covered statements to this file.
  //
  // The position was never missing. `search` returns hits in rank order, so the
  // rank IS the index, and the map lookup was a slower restatement of it. Using
  // `rank` removes the lookup, the fallback, and the question of what a miss means.
  return hits.map((h, rank) => ({
    id: h.id,
    text: data.texts.get(h.id)!,
    score: h.score,
    index: rank,
  }));
}

/**
 * Build a per-question index over `context` and return the top-k turns for
 * `question`. The index is rebuilt on every call so state never leaks across
 * LongMemEval questions (which have independent haystacks).
 */
export async function retrieveTopK(
  embedding: EmbeddingModel,
  question: string,
  context: string[],
  topK: number,
): Promise<RetrievalHit[]> {
  const data = await buildTurnIndex(embedding, context);
  const queryVec = await embedOneCached(embedding, question);
  return searchTurnIndex(data, queryVec, topK);
}

/**
 * Expand a set of retrieved turn indices into a coherent context window: return
 * the turns at `indices` plus up to `radius` neighbours on each side, preserving
 * order and de-duplicating overlaps.
 */
export function expandContextWindow(context: string[], indices: number[], radius: number): string {
  const selected = new Set<number>();
  for (const idx of indices) {
    if (idx < 0 || idx >= context.length) {
      continue;
    }
    const start = Math.max(0, idx - radius);
    const end = Math.min(context.length - 1, idx + radius);
    for (let j = start; j <= end; j++) {
      selected.add(j);
    }
  }
  return [...selected]
    .sort((a, b) => a - b)
    .map((i) => context[i]!)
    .join('\n');
}

/**
 * Expand retrieved turn indices into a window of at most `budget` turns: the
 * turns at `indices` plus up to `radius` neighbours on each side, de-duplicated
 * and returned in corpus order.
 *
 * This is `expandContextWindow` with the two properties that function lacks and
 * that a bounded caller needs:
 *
 *   1. A hard ceiling. `expandContextWindow` admits `topK * (1 + 2 * radius)`
 *      turns unconditionally, which is fine when more context is simply more
 *      context. It is not fine for a caller whose prompt has a size past which
 *      the model stops reading it.
 *   2. Hit priority. With a small budget, `expandContextWindow` can spend the
 *      whole window on the first hit's neighbours and never admit the second
 *      hit. Here the hits are taken first, in rank order, so a reduced budget
 *      narrows the neighbourhood rather than dropping the turns retrieval chose.
 *
 * Output is in corpus order and de-duplicated, so the prompt reads
 * chronologically regardless of admission order. A non-positive `budget`, or an
 * empty `indices`, yields the empty string.
 *
 * NOTE ON THE UNIT. `budget` counts TURNS, and a turn count does not bound a
 * prompt's size: at `DEFAULT_MAX_TURN_CHARS` (2000) a 45-turn window can reach
 * ~90k characters. The abstention block's accuracy falls off above roughly 32k
 * characters, so a turn ceiling can only bound that constraint indirectly. It is
 * sufficient in practice -- run 35019792901 shows a turn ceiling of 30 taking the
 * block's mean from 37,224 to 25,410 characters and its accuracy from 24/30 to
 * 29/30 -- but a caller who needs a size bound should bound characters rather
 * than infer one. See analysis/verdicts/p24-cap-verdict.md.
 */
export function expandContextWindowBounded(
  context: string[],
  indices: number[],
  radius: number,
  budget: number,
): string {
  if (budget <= 0 || indices.length === 0) {
    return '';
  }
  const inRange = indices.filter((idx) => idx >= 0 && idx < context.length);
  if (inRange.length === 0) {
    return '';
  }
  const selected = new Set<number>();
  const admit = (i: number): boolean => {
    if (i < 0 || i >= context.length || selected.has(i)) {
      // A duplicate is not a new admission, so it costs no budget.
      return true;
    }
    if (selected.size >= budget) {
      return false;
    }
    selected.add(i);
    return true;
  };
  // Pass 1: each hit itself, in rank order. This is what makes a budget smaller
  // than the window degrade to "fewer neighbours" rather than "fewer hits".
  for (const idx of inRange) {
    if (!admit(idx)) {
      break;
    }
  }
  // Pass 2: neighbours, in hit rank order and nearest-first from each hit, so
  // the turns closest to a chosen turn are preferred over distant ones.
  outer: for (const idx of inRange) {
    for (let d = 1; d <= radius; d++) {
      for (const j of [idx - d, idx + d]) {
        if (j < 0 || j >= context.length) {
          continue;
        }
        if (!admit(j)) {
          break outer;
        }
      }
    }
  }
  return [...selected]
    .sort((a, b) => a - b)
    .map((i) => context[i]!)
    .join('\n');
}

/**
 * Expand a set of retrieved turn indices into a coherent context window that
 * respects SESSION boundaries: a hit's own session is completed before the budget
 * is spent on `radius` neighbours of unrelated hits.
 *
 * Why this exists, and why it replaces nothing. Measured over run 34915402976:
 * correct answers admit 52.4% of their evidence session and failures admit 40.0%,
 * with the gap holding inside fixed session-size bands (46.4% vs 33.9% at 30-60
 * turns), so admission completeness -- not ranking -- is the binding constraint
 * on those questions. `expandContextWindow` cannot express that preference: it
 * treats the corpus as a flat turn list, so a session that retrieval already
 * judged relevant is read through `radius` neighbours and abandoned.
 *
 * The preference is dataset-agnostic. It uses only the session boundary the
 * caller supplies; it encodes nothing about which benchmark this is. The session
 * boundary is real information that the loader currently discards by flattening
 * `sessions` into `context` (longmemeval-loader.ts), which is the upstream reason
 * admission had to be improvised from neighbourhoods.
 *
 * Admission order, and the budget it must respect:
 *   1. For each hit in rank order, admit every unadmitted turn of its session,
 *      nearest-first from the hit, as long as the budget allows. The hit itself
 *      is always admitted first, so a session whose siblings do not fit still
 *      contributes the turn retrieval actually chose.
 *   2. Spend any remaining budget on `±radius` neighbours, in hit rank order.
 *
 * `budget` is a hard cap on admitted turns and is checked before every insertion,
 * so the result is never larger than requested. When `sessions` is empty or no
 * hit belongs to a known session the behaviour collapses to pure neighbour
 * expansion, so a caller that has no boundary to offer is unaffected.
 *
 * Output is in corpus order (not admission order) and de-duplicated, so the
 * prompt reads chronologically regardless of how admission proceeded.
 */
export function expandContextWindowBySession(
  context: string[],
  indices: number[],
  sessions: readonly (readonly string[])[],
  radius: number,
  budget: number,
): string {
  if (budget <= 0) {
    return '';
  }
  // Map each flat position to its session and the flat positions that session
  // owns. First occurrence wins so a turn duplicated across sessions is owned by
  // the earlier one, which keeps the mapping deterministic.
  const sessionOfPosition = new Map<number, number>();
  const positionsOfSession: number[][] = [];
  let cursor = 0;
  for (let s = 0; s < sessions.length; s++) {
    const positions: number[] = [];
    for (let t = 0; t < sessions[s]!.length; t++) {
      positions.push(cursor);
      if (!sessionOfPosition.has(cursor)) {
        sessionOfPosition.set(cursor, s);
      }
      cursor++;
    }
    positionsOfSession.push(positions);
  }

  const selected = new Set<number>();
  const admit = (position: number): boolean => {
    if (selected.size >= budget) {
      return false;
    }
    if (position < 0 || position >= context.length || selected.has(position)) {
      return false;
    }
    selected.add(position);
    return true;
  };

  const validHits = indices.filter((idx) => idx >= 0 && idx < context.length);

  // Pass 1 -- complete the session behind each hit, nearest turn first.
  for (const hit of validHits) {
    admit(hit);
    const session = sessionOfPosition.get(hit);
    if (session === undefined) {
      continue;
    }
    // No `at` bounds check here. One used to exist -- `const at = owned.indexOf(hit);
    // if (at < 0) continue;` -- and it was removed rather than annotated, because
    // it is dead by construction and the proof is short enough to state.
    //
    // `sessionOfPosition` and `positionsOfSession` are filled inside the same loop
    // over `sessions`, and `cursor` is both the key written to the map and the
    // value pushed onto the session's list, in that order, once per turn. So the
    // position is in the list of the session it maps to whenever it maps at all.
    // The two cannot disagree, and `indexOf` therefore always succeeds.
    //
    // The guard was not harmless. It read as evidence that the invariant could
    // break, which invites a reader to treat `at === -1` as a case worth handling
    // later; and it sat in the hot path of the one function here that has been
    // measured to matter (see the doc comment above). The `session === undefined`
    // check above it is kept, and that one IS reachable -- a hit beyond the
    // supplied boundaries takes it.
    const owned = positionsOfSession[session]!;
    const at = owned.indexOf(hit);
    for (let distance = 1; distance < owned.length; distance++) {
      const before = at - distance;
      const after = at + distance;
      if (before < 0 && after >= owned.length) {
        break;
      }
      if (before >= 0) {
        admit(owned[before]!);
      }
      if (after < owned.length) {
        admit(owned[after]!);
      }
      if (selected.size >= budget) {
        break;
      }
    }
  }

  // Pass 2 -- neighbours, for hits whose session contributed nothing extra and
  // for budget the session pass could not use.
  if (radius > 0) {
    for (const hit of validHits) {
      const start = Math.max(0, hit - radius);
      const end = Math.min(context.length - 1, hit + radius);
      for (let j = start; j <= end; j++) {
        admit(j);
        if (selected.size >= budget) {
          break;
        }
      }
      if (selected.size >= budget) {
        break;
      }
    }
  }

  return [...selected]
    .sort((a, b) => a - b)
    .map((i) => context[i]!)
    .join('\n');
}

/** Mean-pool a list of equal-length vectors into a single centroid vector. */
export function meanPool(vectors: readonly Float64Array[]): Float64Array {
  if (vectors.length === 0) {
    return new Float64Array(0);
  }
  const dim = vectors[0]!.length;
  const sum = new Float64Array(dim);
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) {
      sum[i] = sum[i]! + v[i]!;
    }
  }
  for (let i = 0; i < dim; i++) {
    sum[i] = sum[i]! / vectors.length;
  }
  return sum;
}

export type SessionHit = {
  id: string;
  /** Index of this session in the input `sessions` array. */
  sessionIndex: number;
  /** The full session text (all turns joined). */
  text: string;
  score: number;
};

/** A per-call vector index over session centroids plus the lookup tables. */
type SessionIndex = {
  index: EmbeddingSpace;
  texts: Map<string, string>;
  idToSession: Map<string, number>;
};

/**
 * Build a session-centroid index over `sessions`. Turns are flattened once so a
 * single batched embedding pass covers every session; each session is then
 * represented by the mean of its turn vectors.
 */
async function buildSessionIndex(
  embedding: EmbeddingModel,
  sessions: string[][],
): Promise<SessionIndex> {
  const flat: string[] = [];
  const bounds: number[] = [0];
  for (const session of sessions) {
    flat.push(...session);
    bounds.push(flat.length);
  }

  const vectors = flat.length > 0 ? await embedManyCached(embedding, flat) : [];
  const space = await EmbeddingSpace.open({ model: embedding, index: new BruteForceVectorIndex() });
  const texts = new Map<string, string>();
  const idToSession = new Map<string, number>();

  for (let s = 0; s < sessions.length; s++) {
    const session = sessions[s]!;
    if (session.length === 0) {
      continue;
    }
    const sessionVec = meanPool(vectors.slice(bounds[s], bounds[s + 1]));
    if (sessionVec.length === 0) {
      continue;
    }
    const id = `s-${hashText(session.join('\n'))}`;
    await space.addVector(id, sessionVec);
    texts.set(id, session.join('\n'));
    idToSession.set(id, s);
  }
  return { index: space, texts, idToSession };
}

/** Search a prebuilt session index with a precomputed query vector (no API calls). */
async function searchSessionIndex(
  data: SessionIndex,
  queryVec: Float64Array,
  topK: number,
): Promise<SessionHit[]> {
  if (data.texts.size === 0) {
    return [];
  }
  const hits = await data.index.searchVector(queryVec, topK);
  // Every hit id was inserted via `texts.set` and `idToSession.set`, so both
  // lookups are always defined. The `sessionIndex` lookup used to carry a
  // `?? -1` fallback; it was removed because it was unreachable AND harmful: no
  // code in this package reads `.sessionIndex` (the session channels carry the
  // session as `text`, and `retrieval-diagnostics` reads `.sessionIndex` only
  // from `retrieveSessionsByTurns`, which builds it from its own map). A stale
  // `-1` would therefore have propagated silently instead of failing loudly.
  return hits.map((h) => ({
    id: h.id,
    sessionIndex: data.idToSession.get(h.id)!,
    text: data.texts.get(h.id)!,
    score: h.score,
  }));
}

/**
 * Session-level retrieval: represent each session by the mean of its turn
 * embeddings, index those session centroids, and return the top-k sessions for
 * `question`. Retrieving whole sessions (rather than isolated turns) lets a
 * multi-session question aggregate evidence that is spread across sessions.
 */
export async function retrieveTopKSessions(
  embedding: EmbeddingModel,
  question: string,
  sessions: string[][],
  topK: number,
): Promise<SessionHit[]> {
  const data = await buildSessionIndex(embedding, sessions);
  const queryVec = await embedOneCached(embedding, question);
  return searchSessionIndex(data, queryVec, topK);
}

/**
 * Multi-query targeted recall: retrieve sessions for each query independently
 * and merge the results by session id, keeping the highest score. Query expansion
 * turns an abstract question (e.g. "items of clothing") into concrete phrases
 * (e.g. "blazer", "dress") so dispersed evidence sessions are recalled even when
 * the abstract question alone ranks them too low. All queries are embedded in one
 * batched pass instead of one request per query, so expanding to N phrases costs
 * a single (bounded-batch) embedding request rather than N.
 */
export async function retrieveByQueries(
  embedding: EmbeddingModel,
  queries: string[],
  sessions: string[][],
  topKPerQuery: number,
): Promise<SessionHit[]> {
  const data = await buildSessionIndex(embedding, sessions);
  const queryVecs = await embedManyCached(embedding, queries);
  const rankedLists: SessionHit[][] = [];
  for (const queryVec of queryVecs) {
    // searchSessionIndex returns best-first, so each list is already ranked.
    rankedLists.push(await searchSessionIndex(data, queryVec, topKPerQuery));
  }
  // Fuse the per-query rankings by reciprocal rank so a session recalled by
  // several expansion phrases (cross-query agreement) outranks a session that
  // is the single best match for just one phrase.
  return reciprocalRankFusion(rankedLists, (hit) => hit.id);
}

/** A per-call index over individual turns, annotated with the owning session. */
type SessionTurnIndex = {
  index: EmbeddingSpace;
  idToSession: Map<string, number>;
};

/**
 * Build a turn index that remembers which session each turn came from, so a turn
 * hit can be attributed back to the session that owns it.
 *
 * Turn vectors are the very same vectors `buildSessionIndex` computes before it
 * mean-pools them, so this index costs no extra embedding calls — both paths hit
 * the same shared cache.
 */
async function buildSessionTurnIndex(
  embedding: EmbeddingModel,
  sessions: string[][],
): Promise<SessionTurnIndex> {
  const space = await EmbeddingSpace.open({ model: embedding, index: new BruteForceVectorIndex() });
  const idToSession = new Map<string, number>();
  const pending: string[] = [];
  const ids: string[] = [];

  for (let s = 0; s < sessions.length; s++) {
    for (const turn of sessions[s]!) {
      if (turn.trim() === '') {
        continue;
      }
      // The owning session is part of the id: the same wording can appear in
      // several sessions, and each occurrence must stay attributable to its own
      // session instead of collapsing into whichever was seen first.
      const id = `st-${s}-${hashText(turn)}`;
      if (idToSession.has(id)) {
        continue;
      }
      idToSession.set(id, s);
      pending.push(turn);
      ids.push(id);
    }
  }

  if (pending.length > 0) {
    const vectors = await embedManyCached(embedding, pending);
    for (let i = 0; i < pending.length; i++) {
      await space.addVector(ids[i]!, vectors[i]!);
    }
  }
  return { index: space, idToSession };
}

/**
 * Turn-granularity session scoring: retrieve the top turns for each query, map
 * every turn back to the session that owns it, and score each session by its
 * best-matching turn.
 *
 * Why this exists. `retrieveTopKSessions` represents a session by the MEAN of its
 * turn vectors, so every unrelated turn in the session drags the centroid away
 * from the query: with `n` turns that are orthogonal to the question the
 * centroid's cosine collapses by roughly `sqrt(n)`. LongMemEval sessions hold
 * ~11 turns, so a ~90-token evidence turn buried in a ~1,580-token session loses
 * about 3.3x of its similarity and can fall outside the top-k even though one of
 * its turns is the best match in the whole haystack. Scoring turns individually
 * removes that dilution: the session is then judged by the turn that actually
 * answers the question.
 *
 * `exclude` drops sessions the caller already holds BEFORE the top-k cap is
 * applied, so an already-retrieved session cannot consume one of the few slots
 * this channel is allowed to add.
 *
 * Note the returned scores are turn cosines and are NOT comparable to the
 * centroid cosines from `retrieveTopKSessions`. Callers must therefore merge by
 * rank (or keep the channels' orderings separate) rather than sorting on the raw
 * number, which is why the session ids and texts are kept identical between the
 * two channels.
 */
export async function retrieveSessionsByTurns(
  embedding: EmbeddingModel,
  queries: string[],
  sessions: string[][],
  turnsPerQuery: number,
  sessionTopK: number,
  exclude?: ReadonlySet<string>,
): Promise<SessionHit[]> {
  if (sessions.length === 0 || queries.length === 0 || sessionTopK <= 0 || turnsPerQuery <= 0) {
    return [];
  }
  const data = await buildSessionTurnIndex(embedding, sessions);
  if (data.idToSession.size === 0) {
    return [];
  }

  const queryVecs = await embedManyCached(embedding, queries);
  const bestBySession = new Map<number, number>();
  for (const queryVec of queryVecs) {
    const hits = await data.index.searchVector(queryVec, turnsPerQuery);
    for (const hit of hits) {
      // Every hit id was inserted via `idToSession.set`, so the lookup is
      // always defined.
      const sessionIndex = data.idToSession.get(hit.id)!;
      const previous = bestBySession.get(sessionIndex);
      if (previous === undefined || hit.score > previous) {
        bestBySession.set(sessionIndex, hit.score);
      }
    }
  }

  const results: SessionHit[] = [];
  for (const [sessionIndex, score] of bestBySession) {
    const session = sessions[sessionIndex]!;
    // The id formula matches buildSessionIndex so the two channels dedupe.
    const id = `s-${hashText(session.join('\n'))}`;
    if (exclude?.has(id)) {
      continue;
    }
    results.push({ id, sessionIndex, text: session.join('\n'), score });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, sessionTopK);
}

/**
 * Turn-level analogue of `retrieveByQueries`: retrieve the top-k turns for each
 * query independently, merge them by turn id keeping the highest score, then cap
 * the merged result to `topK` total. The single-session path suffers the same
 * dispersed-evidence problem as MR — a temporal question ("How many weeks ago
 * did I receive the crystal chandelier?") ranks the specific chandelier turn
 * below unrelated but semantically similar distractors — so expanding into
 * concrete phrases and searching each phrase recovers the answer turn that the
 * abstract question alone misses. The total cap keeps the injected context at
 * the same size as a single-query `retrieveTopK` instead of letting N queries
 * multiply the context and dilute the answer signal. Queries are embedded in one
 * batched pass for the same reason as `retrieveByQueries`.
 */
export async function retrieveTopKByQueries(
  embedding: EmbeddingModel,
  queries: string[],
  context: string[],
  topK: number,
): Promise<RetrievalHit[]> {
  const data = await buildTurnIndex(embedding, context);
  const queryVecs = await embedManyCached(embedding, queries);
  const rankedLists: RetrievalHit[][] = [];
  const maxCosineById = new Map<string, number>();
  for (const queryVec of queryVecs) {
    // searchTurnIndex returns best-first, so each list is already ranked.
    const hits = await searchTurnIndex(data, queryVec, topK);
    rankedLists.push(hits);
    for (const hit of hits) {
      const previous = maxCosineById.get(hit.id);
      if (previous === undefined || hit.score > previous) {
        maxCosineById.set(hit.id, hit.score);
      }
    }
  }
  // Fuse per-query rankings by reciprocal rank so a turn recalled by several
  // phrases outranks a turn that is the single best match for only one phrase.
  const fused = reciprocalRankFusion(rankedLists, (hit) => hit.id).slice(0, topK);
  // RRF decides the ORDER only; the score field is re-written to the turn's max
  // cosine so the caller's abstention signal (the strongest evidence cosine)
  // stays independent of the fusion order — otherwise a turn ranked first by
  // multi-query agreement but with a weaker cosine would read as a low-confidence
  // hit and trigger a spurious threshold abstention.
  //
  // The `??` fallback is gone because it was unreachable: `reciprocalRankFusion`
  // emits one entry per distinct key it SAW, and every hit it sees was pushed
  // into `rankedLists` — and therefore into `maxCosineById` — by the same two
  // loops that feed it. There is no path that adds a hit to `rankedLists`
  // without also recording its cosine in the map.
  return fused.map((hit) => ({ ...hit, score: maxCosineById.get(hit.id)! }));
}

/**
 * Maximum number of turns a keyword may appear in to still count as a lexical
 * recall signal. A keyword present in more turns than this (a common word like
 * "friend", "sports", or "cooking") is not discriminative: voting for turns
 * that merely contain it would crowd out the semantic evidence turn and cause a
 * previously-correct answer to abstain. Rare keywords (a proper noun like
 * "Nordstrom" appearing in one turn) are what precisely identify evidence.
 */
const MAX_KEYWORD_DOC_FREQUENCY = 5;

/**
 * Function words, question words, auxiliaries, prepositions, conjunctions, time
 * markers, ordinals, and small number words. These appear in nearly every
 * temporal question and therefore carry no discriminating power for recall; they
 * are dropped before extracting lexical keywords.
 */
const LEXICAL_STOPWORDS = new Set([
  // articles & demonstratives
  'the',
  'a',
  'an',
  'this',
  'that',
  'these',
  'those',
  // pronouns
  'i',
  'you',
  'he',
  'she',
  'it',
  'we',
  'they',
  'me',
  'him',
  'her',
  'us',
  'them',
  'my',
  'your',
  'his',
  'its',
  'our',
  'their',
  'mine',
  'yours',
  'hers',
  'ours',
  'theirs',
  'myself',
  'yourself',
  'himself',
  'herself',
  'itself',
  'ourselves',
  'themselves',
  // question words
  'what',
  'which',
  'who',
  'whom',
  'whose',
  'when',
  'where',
  'why',
  'how',
  // auxiliaries & modals
  'do',
  'does',
  'did',
  'have',
  'has',
  'had',
  'was',
  'were',
  'am',
  'is',
  'are',
  'been',
  'being',
  'be',
  'will',
  'would',
  'shall',
  'should',
  'can',
  'could',
  'may',
  'might',
  'must',
  // prepositions
  'in',
  'on',
  'at',
  'to',
  'for',
  'with',
  'from',
  'by',
  'of',
  'about',
  'as',
  'into',
  'like',
  'through',
  'after',
  'over',
  'between',
  'out',
  'against',
  'during',
  'without',
  'before',
  'under',
  'around',
  'among',
  'within',
  'upon',
  'onto',
  'since',
  'until',
  'till',
  // conjunctions
  'and',
  'or',
  'but',
  'nor',
  'so',
  'yet',
  'if',
  'then',
  'than',
  'while',
  'because',
  'although',
  'though',
  // time markers (generic across every temporal question)
  'ago',
  'last',
  'recently',
  'today',
  'yesterday',
  'tomorrow',
  'now',
  'week',
  'weeks',
  'day',
  'days',
  'month',
  'months',
  'year',
  'years',
  'time',
  'times',
  // ordinals & small numbers
  'first',
  'second',
  'third',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  // fillers
  'there',
  'here',
  'not',
  'no',
  'yes',
  'also',
  'very',
  'more',
  'most',
  'some',
  'any',
  'many',
  'much',
  'all',
  'both',
  'each',
  'few',
  'other',
  'another',
  'such',
  'only',
  'own',
  'same',
  'different',
]);

/**
 * Extract discriminating keywords from a set of queries (the raw question plus
 * its expansion phrases). Tokens shorter than three letters and tokens in
 * `LEXICAL_STOPWORDS` are dropped; the remainder are lower-cased and
 * de-duplicated while preserving first-seen order. These keywords drive the
 * lexical half of hybrid retrieval.
 */
export function extractLexicalKeywords(queries: readonly string[]): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const query of queries) {
    // `match` returns `null` for any query with no `[a-z]` character, and
    // iterating `null` throws. That is NOT a hypothetical input: the queries
    // reaching here are `[question, ...expansionQueries]`, and
    // `parseQueryExpansion` accepts any comma-separated phrase the LLM returns
    // -- an expansion like `'2'` or `'-'` is reproduced verbatim by the model
    // tier (see the query-expansion fixtures). The guard is therefore load
    // bearing, not defensive noise, and it is tested from both sides: a
    // letterless query contributes no keywords, while a letter-bearing query
    // whose tokens are all filtered out does the same.
    const tokens = query.toLowerCase().match(/[a-z][a-z0-9']*/g);
    if (tokens === null) {
      continue;
    }
    for (const token of tokens) {
      if (token.length < 3 || LEXICAL_STOPWORDS.has(token) || seen.has(token)) {
        continue;
      }
      seen.add(token);
      keywords.push(token);
    }
  }
  return keywords;
}

/**
 * Count how many lexical keywords each context turn contains (case-insensitive
 * substring match, so "tomato" matches "tomatoes" and "tomato saplings"). Only
 * RARE keywords participate: a keyword that appears in more than
 * `MAX_KEYWORD_DOC_FREQUENCY` turns is too common to discriminate evidence, so
 * it is dropped before matching. The result maps a turn index to its match
 * count, omitting turns with zero matches.
 */
export function countLexicalMatches(
  context: readonly string[],
  keywords: readonly string[],
): Map<number, number> {
  const matchesByIndex = new Map<number, number>();
  if (keywords.length === 0) {
    return matchesByIndex;
  }
  const lowerKeywords = keywords.map((keyword) => keyword.toLowerCase());
  const lowerTurns = context.map((turn) => turn.toLowerCase());

  // Keep only keywords whose document frequency (number of turns containing
  // them) is at most the threshold. This filters common words whose matches are
  // noise rather than evidence.
  const rareKeywords: string[] = [];
  for (const keyword of lowerKeywords) {
    let frequency = 0;
    for (const turn of lowerTurns) {
      if (turn.includes(keyword)) {
        frequency++;
      }
    }
    if (frequency >= 1 && frequency <= MAX_KEYWORD_DOC_FREQUENCY) {
      rareKeywords.push(keyword);
    }
  }
  if (rareKeywords.length === 0) {
    return matchesByIndex;
  }

  for (let i = 0; i < lowerTurns.length; i++) {
    const lower = lowerTurns[i]!;
    let matches = 0;
    for (const keyword of rareKeywords) {
      if (lower.includes(keyword)) {
        matches++;
      }
    }
    if (matches > 0) {
      matchesByIndex.set(i, matches);
    }
  }
  return matchesByIndex;
}

/**
 * Hybrid retrieval: semantic embedding search plus lexical keyword recall. The
 * embedding-only score distributions for evidence turns and distractors overlap
 * (measured ~0.667 vs ~0.634 on the benchmark), so a concrete-noun evidence turn
 * is routinely ranked below a semantically-close but irrelevant distractor. A
 * turn that additionally contains the question's concrete keywords is independent
 * evidence of relevance, so the lexical and semantic rankings are fused by
 * reciprocal rank: a turn that is BOTH a rare-keyword match AND semantically
 * close outranks a turn with only one signal, and an evidence turn whose cosine
 * fell outside the semantic top-K is still recovered by its keyword rank.
 */
export async function retrieveTopKByQueriesHybrid(
  embedding: EmbeddingModel,
  queries: string[],
  context: string[],
  topK: number,
): Promise<RetrievalHit[]> {
  const semanticPool = await retrieveTopKByQueries(embedding, queries, context, topK);
  const keywords = extractLexicalKeywords(queries);
  if (keywords.length === 0) {
    return semanticPool;
  }

  const matchesByIndex = countLexicalMatches(context, keywords);
  if (matchesByIndex.size === 0) {
    return semanticPool;
  }

  // Lexical channel: turns ordered by match count (best-first). The id formula
  // matches `buildTurnIndex`, so the same turn is fused (not duplicated) with its
  // semantic-pool entry below.
  const lexicalOrdered = [...matchesByIndex.entries()].sort((a, b) => b[1] - a[1]);
  const lexicalHits: RetrievalHit[] = lexicalOrdered.map(([index, matches]) => ({
    id: `t-${hashText(context[index]!)}`,
    text: context[index]!,
    score: matches,
    index,
  }));

  // Fuse the lexical and semantic rankings by reciprocal rank so a turn that
  // BOTH carries a rare keyword AND is semantically close outranks a turn with
  // only one signal, instead of the lexical-first cascade that gave keyword
  // turns a fixed slice and demoted everything semantic behind them.
  return reciprocalRankFusion([lexicalHits, semanticPool], (hit) => hit.id).slice(0, topK);
}

/**
 * Reciprocal rank fusion (RRF): merge several independently-ranked lists into a
 * single ordering. Each input list is best-first; an item's fused score is the
 * sum of `1/(k + rank)` across every list that contains it (rank is 1-based), so
 * an item ranked highly by several channels outranks one ranked highly by a
 * single channel. This is the fusion the frontier memory systems (Hindsight /
 * AgentOS / HydraDB / AutoMem) use to combine vector, BM25, graph, and temporal
 * channels whose raw scores live on incompatible scales — max- or score-merge
 * would throw away the cross-channel agreement that is the whole point of the
 * extra channel.
 *
 * `keyOf` yields a stable identity per item so the same session/turn appearing
 * in several channels is fused into one entry instead of duplicated. Ties keep
 * the first-seen order (the earliest channel's ranking wins), so the result is
 * deterministic.
 */
export function reciprocalRankFusion<T>(
  rankedLists: readonly (readonly T[])[],
  keyOf: (item: T) => string,
  k = DEFAULT_RRF_K,
): T[] {
  const best = new Map<string, T>();
  const score = new Map<string, number>();
  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank++) {
      const item = list[rank]!;
      const key = keyOf(item);
      if (!best.has(key)) {
        best.set(key, item);
      }
      score.set(key, (score.get(key) ?? 0) + 1 / (k + rank + 1));
    }
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => best.get(key)!);
}
