/**
 * The hybrid arm of the `BEIR` measurement: the product's lexical channel and dense channel fused
 * by the product's own reciprocal rank fusion, on the same corpus, queries and judgements.
 *
 * ## Why the fusion is imported rather than re-implemented
 *
 * `cortex-core` exports `reciprocalRankFusion` and `DEFAULT_RRF_K`, and `cortex-memory`'s
 * `SearchIndex` fuses its lexical and vector channels through them. An arm that wrote its own RRF —
 * even the same formula — would be measuring an algorithm the product does not ship, and a constant
 * tuned here would read as a product result. The fusion here is the product's function at its
 * default `k = 60`, so the reading and the shipped path cannot drift apart without a test failing.
 *
 * ## What each channel contributes
 *
 * The lexical channel is the product's `BM25` index over the corpus, built with the analysis the
 * anchor was read with (`english`) at the product's own constants (`k1 = 1.2`, `b = 0.75`) unless
 * overridden. The dense channel embeds the same `title + body` text the dense arm embeds, with the
 * same truncation and cosine ordering, and excludes the query's own document on both channels as
 * `Pyserini`'s `--remove-query` does. Each channel produces a candidate list; only the top
 * `candidates` (default 100, never below `depth`) enter the fusion.
 *
 * ## What the report separates
 *
 * A fused score alone cannot say whether the fusion helped or one channel carried it. Every row
 * therefore carries `arms.lexical`, `arms.dense` and `arms.hybrid` over the **same** scored query
 * set, computed from the same candidate lists, so the fusion's contribution is a subtraction on one
 * artifact rather than a comparison across two runs. A fixture test asserts `arms.dense` equals
 * `scoreBeirDense`'s score and `arms.lexical` equals the lexical arm's production score, which is
 * what makes "the channels are the product's channels" a checked claim.
 *
 * ## Optional cross-encoder stage
 *
 * When `rerank` is supplied, the first `pool` items of the product RRF are ordered by the product's
 * `rerankHits` (candidate text is the same truncated document text the dense channel embedded) and
 * the headline depth is scored from that order. A scoring failure is refused as `rerank-refused`
 * rather than published as the degraded input order: `rerankHits` intentionally falls back to the
 * input order, and an arm that reported that fallback as a reranked reading would be wrong without
 * looking wrong. `moved` counts queries whose top-`depth` order actually changed.
 *
 * ## Sharded dense channel
 *
 * A corpus whose dense channel cannot be embedded and ranked inside one job (TREC-COVID with a
 * 768-dimension model needed more than the 350-minute job ceiling) is split across jobs that run
 * the same dense channel over **contiguous slices** of the documents. Each shard emits, per query,
 * its top `candidates` by cosine with the document's index in the full corpus, and the merge
 * re-orders candidates from every shard by the same `(score descending, index ascending)`
 * comparison the unsharded loop applies. The top `candidates` of the union of per-shard top
 * `candidates` is exactly the global top `candidates`: a document in the global list cannot be
 * below position `candidates` in its own shard. The lexical channel, the fusion and the metrics
 * are computed once in the merge over the full corpus, so a sharded reading is arithmetically the
 * unsharded reading with an extra hop through JSON; a fixture test asserts the two results are
 * equal on every field but the embedding request counts. Shards validate the dataset name, the
 * shard set, the model and dimensions, the query coverage, and each hit's index-to-id binding, so
 * a missing or foreign artifact is refused rather than merged into a different corpus' reading.
 *
 * ## Query-sharded rerank
 *
 * A dataset whose document channel finishes but whose cross-encoder stage does not — runs
 * `50347453054` (`arguana`, `jina-reranker-v2`) and `50347856328` (`arguana`,
 * `bge-reranker-v2-m3-int8`) were cancelled at the 350-minute ceiling — is cut the other way:
 * `queryShard` assigns each query by its position in `queries.jsonl` to one job, every job scores
 * the whole corpus on its own queries (lexical, dense, fusion and rerank) and exports its per-query
 * ledger, and `mergeBeirHybridQueryShards` re-adds the ledgers in dataset order. The merged
 * reading is the unsharded one field for field — including the single-channel arms, because the
 * ledger carries the lexical and dense nDCG of every query rather than only the fused score — and
 * only the embedding counts differ, each shard having embedded the full corpus once. The merge
 * refuses a piece whose options, pricing, fusion designs or reranker disagree with the first, whose
 * own means disagree with its per-query rows, whose queries are not the dataset's scored set, or
 * whose union is short of that set, so a missing or tampered shard cannot pass as a partial mean.
 *
 * ## Cost
 *
 * Pricing, preflight and the refusal to spend above `budgetCny` are the dense arm's: the token
 * estimate is `ceil(chars / 4)` over the texts actually sent, priced at the injected rate, checked
 * before the first provider call. Lexical scoring is free and the fusion is arithmetic. A local
 * cross-encoder is self-hosted and therefore zero-cost; the paired counts (`pairs`) are what a
 * hosted reranker would invoice against.
 */
import {
  DEFAULT_RRF_K,
  dot,
  normalize,
  reciprocalRankFusion,
  rerankHits,
  type AnalyzerName,
  type EmbeddingModel,
  type RerankScoreFn,
} from '@agentix-e/cortex-core';
import {
  BM25_DEFAULTS,
  declareDocuments,
  dcgAtK,
  indexDocuments,
  rankByBm25,
  type DocumentSet,
  type LexicalIndex,
} from '@agentix-e/cortex-core/ontology';

import {
  BEIR_DEPTH,
  BEIR_REFUSAL_MEANING,
  buildBeirTextCorpus,
  type BeirParse,
  type BeirQuery,
  type BeirSources,
  type BeirTextCorpus,
} from './beir.js';
import { DENSE_MAX_CHARS, EMBEDDING3_PRICING } from './beir-dense.js';
import { fuseBeirDesign, fusionDesignProblem, type BeirFusionDesign } from './beir-fusion.js';
import { embedManyCached, embeddingSourceStats } from './retrieval.js';

/**
 * How many documents each channel ranks before the fusion.
 *
 * `100` is `BEIR`'s own evaluation cutoff and deep enough that RRF brings together items a
 * single channel placed low; it is an option rather than a constant because a smaller corpus cannot
 * supply that many and the genuine length is `min(candidates, documents)` via slicing.
 */
export const HYBRID_CANDIDATES = 100;

/** One query's contribution, kept so a report can be re-derived rather than trusted. */
export type BeirHybridQueryScore = {
  readonly query: string;
  readonly ndcg10: number;
  /**
   * The lexical-only nDCG for this query.
   *
   * The two single-channel scores are kept per query because a query-sharded reading is merged by
   * re-adding every channel in dataset order; without them the merged `arms.lexical` and
   * `arms.dense` would be a re-weighted average of rounded shard means rather than the unsharded
   * sum. They are not published in the report's baseline rows: `perQuery` is an internal ledger
   * and the report keeps the five fields it has always carried.
   */
  readonly lexical: number;
  /** The dense-only nDCG for this query, for the reason `lexical` gives. */
  readonly dense: number;
  readonly hits: number;
  readonly gold: number;
  readonly retrieved: number;
};

/** The three scores on the same scored query set, so the fusion's contribution is a subtraction. */
export type BeirHybridArms = {
  readonly lexical: number;
  readonly dense: number;
  readonly hybrid: number;
};

/** One query's score under one pre-registered fusion design. */
export type BeirFusionQueryScore = {
  readonly query: string;
  readonly ndcg10: number;
};

/** One pre-registered fusion design's score on the dataset, with every query kept for paired checks. */
export type BeirFusionDesignScore = {
  readonly name: string;
  readonly weights: readonly [number, number];
  readonly ndcg10: number;
  readonly perQuery: readonly BeirFusionQueryScore[];
};

/** The pre-registered fusion designs evaluated alongside the equal-vote baseline. */
export type BeirFusionScore = {
  readonly designs: readonly BeirFusionDesignScore[];
};

/** One query's score under the cross-encoder rerank stage. */
export type BeirRerankQueryScore = {
  readonly query: string;
  readonly ndcg10: number;
};

/** The cross-encoder stage over the fused pool, with every query kept for paired checks. */
export type BeirRerankScore = {
  readonly model: string;
  readonly pool: number;
  readonly ndcg10: number;
  readonly pairs: number;
  readonly moved: number;
  readonly perQuery: readonly BeirRerankQueryScore[];
};

/** How one dataset scored with the fused channels, and what was paid to score it. */
export type BeirHybridScore = {
  readonly dataset: string;
  readonly depth: number;
  readonly analyzer: AnalyzerName;
  readonly k1: number;
  readonly b: number;
  readonly candidates: number;
  readonly rrfK: number;
  readonly model: string | null;
  readonly dimensions: number;
  readonly documents: number;
  readonly truncatedDocuments: number;
  readonly scored: number;
  readonly empty: number;
  readonly missed: number;
  readonly ndcg10: number;
  readonly arms: BeirHybridArms;
  readonly perQuery: readonly BeirHybridQueryScore[];
  readonly fusion?: BeirFusionScore;
  readonly rerank?: BeirRerankScore;
  readonly embedding: {
    readonly texts: number;
    readonly requests: number;
    readonly tokensEstimate: number;
    readonly estimatedCostCny: number;
    readonly cnyPerMillionTokens: number;
  };
};

/** Options for the hybrid arm. */
export type BeirHybridOptions = {
  readonly depth?: number;
  readonly maxChars?: number;
  readonly batchIntervalMs?: number;
  readonly budgetCny?: number;
  readonly pricing?: {
    readonly model: string;
    readonly cnyPerMillionTokens: number;
    readonly source: string;
  };
  /** Analysis the lexical channel indexes with. Defaults to `english`, the anchored analysis. */
  readonly analyzer?: AnalyzerName;
  /** `BM25` constants for the lexical channel. Default to the product's own constants. */
  readonly k1?: number;
  readonly b?: number;
  /** Documents each channel contributes to the fusion. Must be at least `depth`. */
  readonly candidates?: number;
  /** Reciprocal-rank constant; defaults to the product's `DEFAULT_RRF_K`. */
  readonly rrfK?: number;
  /** Pre-registered fusion designs to evaluate on the same candidate lists; absent keeps the old report. */
  readonly fusionDesigns?: readonly BeirFusionDesign[];
  /**
   * Optional cross-encoder stage over the fused pool. The pool is the first `pool` items of the
   * product's RRF (default `candidates`, matching `SearchIndex.search(candidates)` followed by the
   * reranker), re-ordered by the product's `rerankHits`, and the headline depth is scored from it.
   */
  readonly rerank?: {
    readonly score: RerankScoreFn;
    readonly model: string;
    readonly pool?: number;
  };
  /**
   * Score only one part of the query population.
   *
   * The split is by position in `queries.jsonl`: a query belongs to shard `i` when its zero-based
   * position is congruent to `i` modulo `shards`. The corpus, the lexical index and the dense
   * vectors are still the whole dataset's, so each query's score is the score it receives
   * unsharded; only the query set each process scores is smaller. That is the split for a stage
   * whose cost scales with the query count -- a CPU cross-encoder over ~1.4 K long `ArguAna`
   * queries -- where cutting the document channel buys nothing because the reranker runs after
   * the fusion. `mergeBeirHybridQueryShards` recombines the shards into the unsharded reading.
   */
  readonly queryShard?: { readonly shard: number; readonly shards: number };
};

/**
 * Which part of a dataset's query population one job scores.
 *
 * Module-local: the exported option spells the two fields inline so the declaration emit needs no
 * second exported name, and the census would otherwise carry a new export with no caller outside
 * this file.
 */
type BeirQueryShard = {
  readonly shard: number;
  readonly shards: number;
};

/** One query shard's reading: the shard's own score over its share of the queries. */
export type BeirHybridQueryShard = {
  readonly shard: number;
  readonly shards: number;
  readonly score: BeirHybridScore;
};

/** One dense candidate a shard exports for one query, addressed by its place in the full corpus. */
export type BeirDenseHit = {
  readonly index: number;
  readonly id: string;
  readonly score: number;
};

/** One query's dense candidates from one shard. */
export type BeirHybridShardQuery = {
  readonly query: string;
  readonly hits: readonly BeirDenseHit[];
};

/**
 * The dense channel over one contiguous slice of a corpus.
 *
 * `index` in every hit is the document's position in the **full** corpus, not in the slice, so the
 * merge can apply the unsharded tie-break without knowing how the corpus was cut.
 */
export type BeirHybridShard = {
  readonly dataset: string;
  readonly shard: number;
  readonly shards: number;
  readonly model: string | null;
  readonly dimensions: number;
  readonly documents: number;
  readonly slice: number;
  readonly queries: readonly BeirHybridShardQuery[];
  readonly embedding: { readonly texts: number; readonly requests: number };
};

/** Options for producing one document shard of the dense channel. */
export type BeirHybridShardOptions = {
  readonly shard: number;
  readonly shards: number;
  readonly maxChars?: number;
  readonly candidates?: number;
  readonly batchIntervalMs?: number;
  readonly budgetCny?: number;
  readonly pricing?: {
    readonly model: string;
    readonly cnyPerMillionTokens: number;
    readonly source: string;
  };
};

type Pricing = {
  readonly model: string;
  readonly cnyPerMillionTokens: number;
  readonly source: string;
};

type ResolvedHybrid = {
  readonly depth: number;
  readonly maxChars: number;
  readonly candidates: number;
  readonly rrfK: number;
  readonly analyzer: AnalyzerName;
  readonly k1: number;
  readonly b: number;
  readonly budgetCny: number | undefined;
  readonly pricing: Pricing;
  readonly fusionDesigns: readonly BeirFusionDesign[] | undefined;
  readonly rerank:
    { readonly score: RerankScoreFn; readonly model: string; readonly pool: number } | undefined;
  readonly queryShard: BeirQueryShard | undefined;
};

type ResolvedShard = {
  readonly shard: number;
  readonly shards: number;
  readonly maxChars: number;
  readonly candidates: number;
  readonly budgetCny: number | undefined;
  readonly pricing: Pricing;
};

type HybridEvidence = {
  readonly model: string | null;
  readonly dimensions: number;
  readonly embedding: BeirHybridScore['embedding'];
};

function invalid(detail: string): BeirParse<never> {
  return {
    ok: false,
    reason: 'invalid-options',
    detail: `${detail} ${BEIR_REFUSAL_MEANING['invalid-options']}`,
  };
}

function isFiniteRate(rate: number): boolean {
  return Number.isFinite(rate) && rate >= 0;
}

function resolvePricing(pricing: Pricing | undefined): BeirParse<Pricing> {
  const resolved = pricing ?? EMBEDDING3_PRICING;
  if (!isFiniteRate(resolved.cnyPerMillionTokens)) {
    return invalid(
      `pricing.cnyPerMillionTokens: expected a non-negative finite number, found ${String(resolved.cnyPerMillionTokens)}.`,
    );
  }
  return { ok: true, value: resolved };
}

function resolveBudget(budgetCny: number | undefined): BeirParse<number | undefined> {
  if (budgetCny !== undefined && !isFiniteRate(budgetCny)) {
    return invalid(`budgetCny: expected a non-negative finite number, found ${String(budgetCny)}.`);
  }
  return { ok: true, value: budgetCny };
}

function resolveHybridOptions(options: BeirHybridOptions): BeirParse<ResolvedHybrid> {
  const depth = options.depth ?? BEIR_DEPTH;
  if (!Number.isSafeInteger(depth) || depth <= 0) {
    return invalid(`depth: expected a positive integer, found ${depth}.`);
  }
  const maxChars = options.maxChars ?? DENSE_MAX_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars <= 0) {
    return invalid(`maxChars: expected a positive integer, found ${maxChars}.`);
  }
  const candidates = options.candidates ?? HYBRID_CANDIDATES;
  if (!Number.isSafeInteger(candidates) || candidates < depth) {
    return invalid(
      `candidates: expected a safe integer of at least depth (${depth}), found ${candidates}.`,
    );
  }
  const rrfK = options.rrfK ?? DEFAULT_RRF_K;
  if (!Number.isFinite(rrfK) || rrfK <= 0) {
    return invalid(`rrfK: expected a positive finite number, found ${String(rrfK)}.`);
  }
  const analyzer = options.analyzer ?? 'english';
  const k1 = options.k1 ?? BM25_DEFAULTS.k1;
  if (!Number.isFinite(k1) || k1 < 0) {
    return invalid(`k1: expected a non-negative finite number, found ${String(k1)}.`);
  }
  const b = options.b ?? BM25_DEFAULTS.b;
  if (!Number.isFinite(b) || b < 0 || b > 1) {
    return invalid(`b: expected a finite number in [0, 1], found ${String(b)}.`);
  }
  const budget = resolveBudget(options.budgetCny);
  if (!budget.ok) return budget;
  const pricing = resolvePricing(options.pricing);
  if (!pricing.ok) return pricing;
  const fusionDesigns = options.fusionDesigns;
  if (fusionDesigns !== undefined) {
    const problem = fusionDesignProblem(fusionDesigns);
    if (problem !== null) return invalid(problem);
  }
  const rerank = options.rerank;
  let rerankPool = candidates;
  if (rerank !== undefined) {
    if (rerank.model.trim() === '') {
      return invalid('rerank.model: expected a non-empty model id.');
    }
    rerankPool = rerank.pool ?? candidates;
    if (!Number.isSafeInteger(rerankPool) || rerankPool < depth) {
      return invalid(
        `rerank.pool: expected a safe integer of at least depth (${depth}), found ${rerankPool}.`,
      );
    }
    if (rerankPool > candidates) {
      return invalid(
        `rerank.pool: expected at most candidates (${candidates}), found ${rerankPool}.`,
      );
    }
  }
  const queryShard = resolveQueryShard(options.queryShard);
  if (!queryShard.ok) return queryShard;
  return {
    ok: true,
    value: {
      depth,
      maxChars,
      candidates,
      rrfK,
      analyzer,
      k1,
      b,
      budgetCny: budget.value,
      pricing: pricing.value,
      fusionDesigns,
      rerank:
        rerank === undefined
          ? undefined
          : { score: rerank.score, model: rerank.model, pool: rerankPool },
      queryShard: queryShard.value,
    },
  };
}

function resolveQueryShard(
  queryShard: BeirQueryShard | undefined,
): BeirParse<BeirQueryShard | undefined> {
  if (queryShard === undefined) return { ok: true, value: undefined };
  const { shard, shards } = queryShard;
  if (!Number.isSafeInteger(shards) || shards < 1) {
    return invalid(`queryShard.shards: expected a positive integer, found ${String(shards)}.`);
  }
  if (!Number.isSafeInteger(shard) || shard < 0 || shard >= shards) {
    return invalid(
      `queryShard.shard: expected an integer in [0, ${shards - 1}], found ${String(shard)}.`,
    );
  }
  return { ok: true, value: { shard, shards } };
}

function resolveShardOptions(options: BeirHybridShardOptions): BeirParse<ResolvedShard> {
  const shards = options.shards;
  if (!Number.isSafeInteger(shards) || shards < 1) {
    return invalid(`shards: expected a positive integer, found ${String(shards)}.`);
  }
  const shard = options.shard;
  if (!Number.isSafeInteger(shard) || shard < 0 || shard >= shards) {
    return invalid(`shard: expected an integer in [0, ${shards - 1}], found ${String(shard)}.`);
  }
  const maxChars = options.maxChars ?? DENSE_MAX_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars <= 0) {
    return invalid(`maxChars: expected a positive integer, found ${maxChars}.`);
  }
  const candidates = options.candidates ?? HYBRID_CANDIDATES;
  if (!Number.isSafeInteger(candidates) || candidates <= 0) {
    return invalid(`candidates: expected a positive integer, found ${candidates}.`);
  }
  const budget = resolveBudget(options.budgetCny);
  if (!budget.ok) return budget;
  const pricing = resolvePricing(options.pricing);
  if (!pricing.ok) return pricing;
  return {
    ok: true,
    value: {
      shard,
      shards,
      maxChars,
      candidates,
      budgetCny: budget.value,
      pricing: pricing.value,
    },
  };
}

function declaredOrRefused(sources: BeirSources, corpus: BeirTextCorpus): BeirParse<DocumentSet> {
  const declared = declareDocuments(corpus.documents);
  if (!declared.ok) {
    return {
      ok: false,
      reason: 'document-refused',
      detail: `${sources.name}: ${declared.problems
        .map((problem) => `${problem.path}: ${problem.problem}`)
        .join('; ')}. ${BEIR_REFUSAL_MEANING['document-refused']}`,
    };
  }
  return { ok: true, value: declared.documents };
}

function truncateDocuments(
  documents: readonly { readonly text: string }[],
  maxChars: number,
): { readonly texts: readonly string[]; readonly truncated: number } {
  let truncated = 0;
  const texts = documents.map((document) => {
    if (document.text.length <= maxChars) return document.text;
    truncated += 1;
    return document.text.slice(0, maxChars);
  });
  return { texts, truncated };
}

function estimateTokens(texts: readonly string[]): number {
  let tokens = 0;
  for (const text of texts) tokens += Math.ceil(text.length / 4);
  return tokens;
}

function budgetRefusal(
  tokensEstimate: number,
  pricing: Pricing,
  budgetCny: number | undefined,
): BeirParse<never> | null {
  const estimatedCostCny = (tokensEstimate / 1_000_000) * pricing.cnyPerMillionTokens;
  if (budgetCny !== undefined && estimatedCostCny > budgetCny + 1e-12) {
    return {
      ok: false,
      reason: 'budget-exceeded',
      detail: `estimated ${tokensEstimate} embedding tokens cost ${estimatedCostCny.toFixed(6)} CNY, above the ${budgetCny.toFixed(6)} CNY ceiling. ${BEIR_REFUSAL_MEANING['budget-exceeded']}`,
    };
  }
  return null;
}

function vectorWidthProblem(
  vectors: readonly Float64Array[],
  declaredDimension: number,
): number | null {
  for (const vector of vectors) {
    if (vector.length !== declaredDimension) return vector.length;
  }
  return null;
}

function embeddingRefusal(actual: number, declaredDimension: number): BeirParse<never> {
  return {
    ok: false,
    reason: 'embedding-refused',
    detail: `embedding returned a ${actual}-dimension vector while the model declares ${declaredDimension}. ${BEIR_REFUSAL_MEANING['embedding-refused']}`,
  };
}

type MergedShards = {
  readonly denseByQuery: ReadonlyMap<string, readonly string[]>;
  readonly model: string | null;
  readonly dimensions: number;
  readonly texts: number;
  readonly requests: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeShardCandidates(
  corpus: BeirTextCorpus,
  documents: readonly { readonly id: string }[],
  shards: readonly BeirHybridShard[],
  candidates: number,
): BeirParse<MergedShards> {
  const raw: unknown = shards;
  if (!Array.isArray(raw) || raw.length === 0) {
    return invalid('shards: expected a non-empty list of shard readings.');
  }
  const count = raw.length;
  const queryIds = new Set(corpus.queries.map((query) => query.id));
  const collected = new Map<string, BeirDenseHit[]>();
  const seenShards = new Set<number>();
  let model: string | null = null;
  let dimensions = 0;
  let texts = 0;
  let requests = 0;
  let first = true;
  for (const entry of raw) {
    if (!isRecord(entry)) return invalid('shards: expected every shard to be an object.');
    const index = entry['shard'];
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= count) {
      return invalid(`shard: expected an integer in [0, ${count - 1}], found ${String(index)}.`);
    }
    if (seenShards.has(index)) return invalid(`shards: shard ${index} appears twice.`);
    seenShards.add(index);
    if (entry['shards'] !== count) {
      return invalid(`shard ${index}: expected shards=${count}, found ${String(entry['shards'])}.`);
    }
    if (entry['dataset'] !== corpus.name) {
      return invalid(
        `shard ${index}: dataset ${String(entry['dataset'])} does not match ${corpus.name}.`,
      );
    }
    const shardModel = entry['model'];
    if (shardModel !== null && typeof shardModel !== 'string') {
      return invalid(`shard ${index}: model must be a string or null.`);
    }
    const shardDimensions = entry['dimensions'];
    if (
      typeof shardDimensions !== 'number' ||
      !Number.isSafeInteger(shardDimensions) ||
      shardDimensions <= 0
    ) {
      return invalid(
        `shard ${index}: dimensions expected a positive integer, found ${String(shardDimensions)}.`,
      );
    }
    if (first) {
      model = shardModel;
      dimensions = shardDimensions;
      first = false;
    } else if (shardModel !== model || shardDimensions !== dimensions) {
      return invalid(`shard ${index}: model or dimensions disagree with the first shard.`);
    }
    const embedding = entry['embedding'];
    if (!isRecord(embedding)) return invalid(`shard ${index}: embedding stats must be an object.`);
    const shardTexts = embedding['texts'];
    const shardRequests = embedding['requests'];
    if (
      typeof shardTexts !== 'number' ||
      !Number.isSafeInteger(shardTexts) ||
      shardTexts < 0 ||
      typeof shardRequests !== 'number' ||
      !Number.isSafeInteger(shardRequests) ||
      shardRequests < 0
    ) {
      return invalid(`shard ${index}: embedding counts must be non-negative integers.`);
    }
    texts += shardTexts;
    requests += shardRequests;
    const queries = entry['queries'];
    if (!Array.isArray(queries)) {
      return invalid(`shard ${index}: queries expected a list.`);
    }
    const covered = new Set<string>();
    for (const record of queries) {
      if (!isRecord(record)) return invalid(`shard ${index}: a query entry is not an object.`);
      const queryId = record['query'];
      if (typeof queryId !== 'string' || !queryIds.has(queryId)) {
        return invalid(
          `shard ${index}: query ${String(queryId)} is not a query of ${corpus.name}.`,
        );
      }
      if (covered.has(queryId)) {
        return invalid(`shard ${index}: query ${queryId} appears twice.`);
      }
      covered.add(queryId);
      const hits = record['hits'];
      if (!Array.isArray(hits)) {
        return invalid(`shard ${index}: hits expected a list for query ${queryId}.`);
      }
      for (const hit of hits) {
        if (!isRecord(hit)) return invalid(`shard ${index}: a hit is not an object.`);
        const hitIndex = hit['index'];
        if (
          typeof hitIndex !== 'number' ||
          !Number.isSafeInteger(hitIndex) ||
          hitIndex < 0 ||
          hitIndex >= documents.length
        ) {
          return invalid(
            `shard ${index}: hit index ${String(hitIndex)} is outside the ${documents.length}-document corpus.`,
          );
        }
        const hitId = hit['id'];
        if (typeof hitId !== 'string' || documents[hitIndex]!.id !== hitId) {
          return invalid(
            `shard ${index}: hit ${String(hitId)} does not name document ${hitIndex}.`,
          );
        }
        const hitScore = hit['score'];
        if (typeof hitScore !== 'number' || !Number.isFinite(hitScore)) {
          return invalid(`shard ${index}: hit ${hitId} has a non-finite score.`);
        }
        const bucket = collected.get(queryId);
        const candidate: BeirDenseHit = { index: hitIndex, id: hitId, score: hitScore };
        if (bucket === undefined) collected.set(queryId, [candidate]);
        else bucket.push(candidate);
      }
    }
    if (covered.size !== queryIds.size) {
      return invalid(
        `shard ${index}: expected ${queryIds.size} query entries, found ${covered.size}.`,
      );
    }
  }
  const denseByQuery = new Map<string, readonly string[]>();
  for (const [queryId, hits] of collected) {
    hits.sort((left, right) =>
      left.score === right.score ? left.index - right.index : right.score - left.score,
    );
    denseByQuery.set(
      queryId,
      hits.slice(0, candidates).map((hit) => hit.id),
    );
  }
  return { ok: true, value: { denseByQuery, model, dimensions, texts, requests } };
}

async function scoreHybridWithDense(
  corpus: BeirTextCorpus,
  index: LexicalIndex,
  resolved: ResolvedHybrid,
  evidence: HybridEvidence,
  documentTexts: readonly string[],
  truncatedDocuments: number,
  denseOf: (query: BeirQuery, queryIndex: number) => readonly string[],
): Promise<BeirParse<BeirHybridScore>> {
  const { depth, candidates, rrfK, k1, b, analyzer, fusionDesigns, rerank } = resolved;
  const { documents, queries, judgements } = corpus;
  const perQuery: BeirHybridQueryScore[] = [];
  let hybridTotal = 0;
  let lexicalTotal = 0;
  let denseTotal = 0;
  let empty = 0;
  let missed = 0;
  const designTotals: number[] = (fusionDesigns ?? []).map(() => 0);
  const designQueries: BeirFusionQueryScore[][] = (fusionDesigns ?? []).map(() => []);
  const documentTextById = new Map<string, string>();
  for (const [documentIndex, document] of documents.entries()) {
    documentTextById.set(document.id, documentTexts[documentIndex]!);
  }
  let rerankFailure: string | null = null;
  const strictRerank: RerankScoreFn | undefined =
    rerank === undefined
      ? undefined
      : async (pairs) => {
          try {
            const answer: unknown = await rerank.score(pairs);
            if (!Array.isArray(answer)) {
              rerankFailure ??= 'the scorer answered with something that is not a list of scores';
              return [];
            }
            if (answer.length !== pairs.length) {
              rerankFailure ??= `the scorer returned ${answer.length} score(s) for ${pairs.length} pair(s)`;
              return [];
            }
            if (answer.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
              rerankFailure ??= 'the scorer returned a non-finite score';
              return [];
            }
            return answer as number[];
          } catch (error) {
            rerankFailure ??= error instanceof Error ? error.message : String(error);
            throw error;
          }
        };
  let rerankTotal = 0;
  let rerankPairs = 0;
  let rerankMoved = 0;
  const rerankPerQuery: BeirRerankQueryScore[] = [];
  const keyOf = (id: string): string => id;
  for (const [queryIndex, query] of queries.entries()) {
    const judged = judgements.get(query.id);
    if (judged === undefined) continue;
    let gold = 0;
    for (const score of judged.values()) if (score > 0) gold += 1;
    if (gold === 0) continue;
    const lexical = rankByBm25(index, query.text, candidates + 1, { k1, b })
      .filter((hit) => hit.docId !== query.id)
      .slice(0, candidates)
      .map((hit) => hit.docId);
    const dense = denseOf(query, queryIndex);
    const fullFused = reciprocalRankFusion([lexical, dense], keyOf, rrfK);
    const fused = fullFused.slice(0, depth);
    const ideal = dcgAtK(
      [...judged.values()].sort((left, right) => right - left),
      depth,
    );
    const ndcgOf = (ids: readonly string[]): number => {
      const relevances = ids.slice(0, depth).map((id) => judged.get(id) ?? 0);
      return dcgAtK(relevances, depth) / ideal;
    };
    const lexicalNdcg = ndcgOf(lexical);
    const denseNdcg = ndcgOf(dense);
    const hybridNdcg = ndcgOf(fused);
    if (rerank !== undefined) {
      const poolCandidates = fullFused
        .slice(0, rerank.pool)
        .map((id) => ({ id, text: documentTextById.get(id)!, score: 0 }));
      rerankPairs += poolCandidates.length;
      const ordered = await rerankHits(poolCandidates, query.text, strictRerank!);
      if (rerankFailure !== null) {
        return {
          ok: false,
          reason: 'rerank-refused',
          detail: `${rerankFailure}. ${BEIR_REFUSAL_MEANING['rerank-refused']}`,
        };
      }
      const rerankedIds = ordered.slice(0, depth).map((entry) => entry.id);
      const rerankedNdcg = ndcgOf(rerankedIds);
      rerankTotal += rerankedNdcg;
      if (rerankedIds.some((id, position) => id !== fused[position])) rerankMoved += 1;
      rerankPerQuery.push(Object.freeze({ query: query.id, ndcg10: rerankedNdcg }));
    }
    for (const [designIndex, design] of (fusionDesigns ?? []).entries()) {
      const designNdcg = ndcgOf(fuseBeirDesign(lexical, dense, design.weights, depth, rrfK));
      designTotals[designIndex] = designTotals[designIndex]! + designNdcg;
      designQueries[designIndex]!.push(Object.freeze({ query: query.id, ndcg10: designNdcg }));
    }
    let found = 0;
    for (const id of fused) if ((judged.get(id) ?? 0) > 0) found += 1;
    if (fused.length === 0) empty += 1;
    if (found === 0) missed += 1;
    lexicalTotal += lexicalNdcg;
    denseTotal += denseNdcg;
    hybridTotal += hybridNdcg;
    perQuery.push(
      Object.freeze({
        query: query.id,
        ndcg10: hybridNdcg,
        lexical: lexicalNdcg,
        dense: denseNdcg,
        hits: found,
        gold,
        retrieved: fused.length,
      }),
    );
  }
  const scored = perQuery.length;
  const fusion =
    fusionDesigns === undefined
      ? undefined
      : Object.freeze({
          designs: Object.freeze(
            fusionDesigns.map((design, designIndex) =>
              Object.freeze({
                name: design.name,
                weights: design.weights,
                ndcg10: scored === 0 ? 0 : designTotals[designIndex]! / scored,
                perQuery: Object.freeze(designQueries[designIndex]!),
              }),
            ),
          ),
        });
  const rerankScore =
    rerank === undefined
      ? undefined
      : Object.freeze({
          model: rerank.model,
          pool: rerank.pool,
          ndcg10: scored === 0 ? 0 : rerankTotal / scored,
          pairs: rerankPairs,
          moved: rerankMoved,
          perQuery: Object.freeze(rerankPerQuery),
        });
  return {
    ok: true,
    value: Object.freeze({
      dataset: corpus.name,
      depth,
      analyzer,
      k1,
      b,
      candidates,
      rrfK,
      model: evidence.model,
      dimensions: evidence.dimensions,
      documents: documents.length,
      truncatedDocuments,
      scored,
      empty,
      missed,
      ndcg10: scored === 0 ? 0 : hybridTotal / scored,
      arms: Object.freeze({
        lexical: scored === 0 ? 0 : lexicalTotal / scored,
        dense: scored === 0 ? 0 : denseTotal / scored,
        hybrid: scored === 0 ? 0 : hybridTotal / scored,
      }),
      perQuery: Object.freeze(perQuery),
      ...(fusion === undefined ? {} : { fusion }),
      ...(rerankScore === undefined ? {} : { rerank: rerankScore }),
      embedding: evidence.embedding,
    }),
  };
}

/**
 * The corpus a query shard owns: the same documents and judgements, the shard's share of queries.
 *
 * The partition is by position in the dataset's query list, so every shard of one dispatch agrees
 * on what shard `i` means without needing the scored subset first. A shard that owns no position
 * at all is refused rather than published as a zero reading: an empty artifact is
 * indistinguishable from a job that died before its first query, the same rule `shard.ts` applies
 * to a document shard that owns no corpus. A shard that owns only unjudged queries is not refused
 * -- it owns real queries and legitimately scores zero of them.
 */
function scopeCorpusQueries(
  corpus: BeirTextCorpus,
  queryShard: BeirQueryShard | undefined,
): BeirParse<BeirTextCorpus> {
  if (queryShard === undefined) return { ok: true, value: corpus };
  const { shard, shards } = queryShard;
  const owned = corpus.queries.filter((_, position) => position % shards === shard);
  if (owned.length === 0) {
    return invalid(
      `queryShard ${shard} of ${shards} owns none of ${corpus.queries.length} queries, so this ` +
        'job would score nothing. A smaller shard count is the repair: an artifact with no ' +
        'queries is indistinguishable from a job that died before its first query.',
    );
  }
  return { ok: true, value: { ...corpus, queries: owned } };
}

/**
 * Score one dataset with the lexical and dense channels fused by the product's RRF.
 *
 * Refusals match the dense arm: the same corpus parsing, the same invalid-option shape, the same
 * budget preflight before any provider call, and the same dimensional check on returned vectors.
 * One refusal is added: `candidates` below `depth` would truncate a channel's own arm before the
 * headline depth, making `arms.lexical` and `arms.dense` different from the single-channel readings
 * they claim to equal.
 */
export async function scoreBeirHybrid(
  sources: BeirSources,
  embedding: EmbeddingModel,
  options: BeirHybridOptions = {},
): Promise<BeirParse<BeirHybridScore>> {
  const resolved = resolveHybridOptions(options);
  if (!resolved.ok) return resolved;
  const corpus = buildBeirTextCorpus(sources);
  if (!corpus.ok) return corpus;
  const scoped = scopeCorpusQueries(corpus.value, resolved.value.queryShard);
  if (!scoped.ok) return scoped;
  const declared = declaredOrRefused(sources, scoped.value);
  if (!declared.ok) return declared;
  const index = indexDocuments(declared.value, resolved.value.analyzer);
  const { texts: documentTexts, truncated } = truncateDocuments(
    scoped.value.documents,
    resolved.value.maxChars,
  );
  const queryTexts = scoped.value.queries.map((query) =>
    query.text.slice(0, resolved.value.maxChars),
  );
  const sentTexts = [...documentTexts, ...queryTexts];
  const tokensEstimate = estimateTokens(sentTexts);
  const pricing = resolved.value.pricing;
  const refused = budgetRefusal(tokensEstimate, pricing, resolved.value.budgetCny);
  if (refused !== null) return refused;
  const before = embeddingSourceStats();
  const vectors = await embedManyCached(
    embedding,
    sentTexts,
    options.batchIntervalMs === undefined ? {} : { batchIntervalMs: options.batchIntervalMs },
  );
  const after = embeddingSourceStats();
  const declaredDimension = embedding.dimension();
  const width = vectorWidthProblem(vectors, declaredDimension);
  if (width !== null) return embeddingRefusal(width, declaredDimension);
  const documentVectors = vectors.slice(0, documentTexts.length).map((vector) => normalize(vector));
  const queryVectors = vectors.slice(documentTexts.length).map((vector) => normalize(vector));
  const { documents } = scoped.value;
  const denseOf = (query: BeirQuery, queryIndex: number): readonly string[] => {
    const queryVector = queryVectors[queryIndex]!;
    const scoredDocuments: {
      readonly index: number;
      readonly score: number;
      readonly id: string;
    }[] = [];
    for (const [documentIndex, document] of documents.entries()) {
      if (document.id === query.id) continue;
      scoredDocuments.push({
        index: documentIndex,
        score: dot(documentVectors[documentIndex]!, queryVector),
        id: document.id,
      });
    }
    scoredDocuments.sort((left, right) =>
      left.score === right.score ? left.index - right.index : right.score - left.score,
    );
    return scoredDocuments.slice(0, resolved.value.candidates).map((hit) => hit.id);
  };
  const identity = embedding.identity?.();
  const estimatedCostCny = (tokensEstimate / 1_000_000) * pricing.cnyPerMillionTokens;
  const evidence: HybridEvidence = {
    model: identity?.model ?? null,
    dimensions: declaredDimension,
    embedding: {
      texts: after.liveTexts - before.liveTexts,
      requests: after.liveRequests - before.liveRequests,
      tokensEstimate,
      estimatedCostCny,
      cnyPerMillionTokens: pricing.cnyPerMillionTokens,
    },
  };
  return scoreHybridWithDense(
    scoped.value,
    index,
    resolved.value,
    evidence,
    documentTexts,
    truncated,
    denseOf,
  );
}

/**
 * Score one contiguous document slice of the dense channel.
 *
 * The shard embeds its slice and every query, ranks the slice by cosine for each query, and emits
 * the top `candidates` with their positions in the full corpus. It performs no lexical work and
 * returns no metric: those belong to the merge, which sees the whole corpus.
 */
export async function scoreBeirHybridShard(
  sources: BeirSources,
  embedding: EmbeddingModel,
  options: BeirHybridShardOptions,
): Promise<BeirParse<BeirHybridShard>> {
  const resolved = resolveShardOptions(options);
  if (!resolved.ok) return resolved;
  const corpus = buildBeirTextCorpus(sources);
  if (!corpus.ok) return corpus;
  const declared = declaredOrRefused(sources, corpus.value);
  if (!declared.ok) return declared;
  const { documents, queries } = corpus.value;
  const total = documents.length;
  const start = Math.floor((resolved.value.shard * total) / resolved.value.shards);
  const end = Math.floor(((resolved.value.shard + 1) * total) / resolved.value.shards);
  const slice = documents.slice(start, end);
  const { texts: sliceTexts } = truncateDocuments(slice, resolved.value.maxChars);
  const queryTexts = queries.map((query) => query.text.slice(0, resolved.value.maxChars));
  const sentTexts = [...sliceTexts, ...queryTexts];
  const tokensEstimate = estimateTokens(sentTexts);
  const pricing = resolved.value.pricing;
  const refused = budgetRefusal(tokensEstimate, pricing, resolved.value.budgetCny);
  if (refused !== null) return refused;
  const before = embeddingSourceStats();
  const vectors = await embedManyCached(
    embedding,
    sentTexts,
    options.batchIntervalMs === undefined ? {} : { batchIntervalMs: options.batchIntervalMs },
  );
  const after = embeddingSourceStats();
  const declaredDimension = embedding.dimension();
  const width = vectorWidthProblem(vectors, declaredDimension);
  if (width !== null) return embeddingRefusal(width, declaredDimension);
  const documentVectors = vectors.slice(0, sliceTexts.length).map((vector) => normalize(vector));
  const queryVectors = vectors.slice(sliceTexts.length).map((vector) => normalize(vector));
  const emitted: BeirHybridShardQuery[] = [];
  for (const [queryIndex, query] of queries.entries()) {
    const queryVector = queryVectors[queryIndex]!;
    const scored: BeirDenseHit[] = [];
    for (const [local, document] of slice.entries()) {
      if (document.id === query.id) continue;
      scored.push({
        index: start + local,
        id: document.id,
        score: dot(documentVectors[local]!, queryVector),
      });
    }
    scored.sort((left, right) =>
      left.score === right.score ? left.index - right.index : right.score - left.score,
    );
    emitted.push(
      Object.freeze({
        query: query.id,
        hits: Object.freeze(scored.slice(0, resolved.value.candidates)),
      }),
    );
  }
  const identity = embedding.identity?.();
  return {
    ok: true,
    value: Object.freeze({
      dataset: corpus.value.name,
      shard: resolved.value.shard,
      shards: resolved.value.shards,
      model: identity?.model ?? null,
      dimensions: declaredDimension,
      documents: total,
      slice: slice.length,
      queries: Object.freeze(emitted),
      embedding: Object.freeze({
        texts: after.liveTexts - before.liveTexts,
        requests: after.liveRequests - before.liveRequests,
      }),
    }),
  };
}

/**
 * Merge dense shards of one dataset and score the hybrid arm exactly as `scoreBeirHybrid` does.
 *
 * Every shard's candidates for a query are unioned and re-ordered by `(score descending, index
 * ascending)` before the top `candidates` enter the fusion, so the merged dense list equals the
 * list an unsharded run produces. The lexical channel and the metrics are computed here over the
 * full corpus; the embedding stats are the shards' own sums, and the token estimate counts the
 * queries once per shard because each shard embedded them.
 */
export async function scoreBeirHybridFromShards(
  sources: BeirSources,
  shards: readonly BeirHybridShard[],
  options: BeirHybridOptions = {},
): Promise<BeirParse<BeirHybridScore>> {
  const resolved = resolveHybridOptions(options);
  if (!resolved.ok) return resolved;
  const corpus = buildBeirTextCorpus(sources);
  if (!corpus.ok) return corpus;
  const declared = declaredOrRefused(sources, corpus.value);
  if (!declared.ok) return declared;
  const merged = mergeShardCandidates(
    corpus.value,
    corpus.value.documents,
    shards,
    resolved.value.candidates,
  );
  if (!merged.ok) return merged;
  const index = indexDocuments(declared.value, resolved.value.analyzer);
  const { texts: documentTexts, truncated } = truncateDocuments(
    corpus.value.documents,
    resolved.value.maxChars,
  );
  const queryTexts = corpus.value.queries.map((query) =>
    query.text.slice(0, resolved.value.maxChars),
  );
  const tokensEstimate = estimateTokens(documentTexts) + shards.length * estimateTokens(queryTexts);
  const pricing = resolved.value.pricing;
  const refused = budgetRefusal(tokensEstimate, pricing, resolved.value.budgetCny);
  if (refused !== null) return refused;
  const estimatedCostCny = (tokensEstimate / 1_000_000) * pricing.cnyPerMillionTokens;
  const evidence: HybridEvidence = {
    model: merged.value.model,
    dimensions: merged.value.dimensions,
    embedding: {
      texts: merged.value.texts,
      requests: merged.value.requests,
      tokensEstimate,
      estimatedCostCny,
      cnyPerMillionTokens: pricing.cnyPerMillionTokens,
    },
  };
  const denseOf = (query: BeirQuery): readonly string[] =>
    merged.value.denseByQuery.get(query.id) ?? [];
  return scoreHybridWithDense(
    corpus.value,
    index,
    resolved.value,
    evidence,
    documentTexts,
    truncated,
    denseOf,
  );
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveFinite(value: unknown): value is number {
  return finiteNumber(value) && value > 0;
}

/**
 * The scalar fields every shard's score must carry, with the predicate each one must satisfy.
 *
 * A table rather than a chain of `if`s: the refusals name the field, and a new field is one line.
 */
const QUERY_SHARD_SCORE_FIELDS: Readonly<Record<string, (value: unknown) => value is number>> = {
  depth: positiveInteger,
  k1: finiteNumber,
  b: finiteNumber,
  candidates: positiveInteger,
  rrfK: positiveFinite,
  dimensions: positiveInteger,
  documents: positiveInteger,
  truncatedDocuments: nonNegativeInteger,
  scored: nonNegativeInteger,
  empty: nonNegativeInteger,
  missed: nonNegativeInteger,
  ndcg10: finiteNumber,
};

function carriesNumbers(
  record: unknown,
  names: readonly string[],
  accepts: (value: unknown) => value is number,
): record is Record<string, unknown> {
  if (!isRecord(record)) return false;
  for (const name of names) if (!accepts(record[name])) return false;
  return true;
}

/** What is wrong with one piece's score shape, or `null` when it has the shape of a score. */
function queryShardShapeProblem(score: Record<string, unknown>): string | null {
  if (typeof score['dataset'] !== 'string') return 'dataset must be a string';
  if (score['analyzer'] !== 'english' && score['analyzer'] !== 'none') {
    return 'analyzer must be english or none';
  }
  const model = score['model'];
  if (model !== null && typeof model !== 'string') return 'model must be a string or null';
  for (const [field, accepts] of Object.entries(QUERY_SHARD_SCORE_FIELDS)) {
    if (!accepts(score[field])) return `${field} is malformed`;
  }
  if (!carriesNumbers(score['arms'], ['lexical', 'dense', 'hybrid'], finiteNumber)) {
    return 'arms must carry finite lexical, dense and hybrid scores';
  }
  const embedding = score['embedding'];
  if (
    !carriesNumbers(embedding, ['texts', 'requests', 'tokensEstimate'], nonNegativeInteger) ||
    !carriesNumbers(embedding, ['estimatedCostCny', 'cnyPerMillionTokens'], finiteNumber)
  ) {
    return 'embedding must carry non-negative counts and finite amounts';
  }
  return null;
}

type QueryShardPiece = {
  readonly shard: number;
  readonly shards: number;
  readonly score: BeirHybridScore;
};

/** One piece after its header and shape are checked, or the refusal that names the field. */
function readQueryShard(
  value: unknown,
  count: number,
  dataset: string,
): BeirParse<QueryShardPiece> {
  if (!isRecord(value)) return invalid('query shards: expected every piece to be an object.');
  const index = value['shard'];
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= count) {
    return invalid(
      `query shard: expected an integer in [0, ${count - 1}], found ${String(index)}.`,
    );
  }
  if (value['shards'] !== count) {
    return invalid(
      `query shard ${index}: expected shards=${count}, found ${String(value['shards'])}.`,
    );
  }
  const score = value['score'];
  if (!isRecord(score)) return invalid(`query shard ${index}: score must be an object.`);
  const problem = queryShardShapeProblem(score);
  if (problem !== null) return invalid(`query shard ${index}: ${problem}.`);
  if (score['dataset'] !== dataset) {
    return invalid(
      `query shard ${index}: dataset ${String(score['dataset'])} does not match ${dataset}.`,
    );
  }
  return {
    ok: true,
    value: { shard: index, shards: count, score: score as unknown as BeirHybridScore },
  };
}

type QueryShardEntry = {
  readonly row: BeirHybridQueryScore;
  readonly designs: readonly BeirFusionQueryScore[];
  readonly rerank: BeirRerankQueryScore | undefined;
};

/**
 * One piece's per-query ledger with every parallel list aligned to it.
 *
 * The fusion and rerank lists are indexed by position, not by query id: a score built by this
 * module pushes all three lists in one loop, so a piece whose design list names a different query
 * at the same position was not produced by that loop and cannot be merged by position.
 */
function queryShardRows(
  score: BeirHybridScore,
  index: number,
): BeirParse<readonly QueryShardEntry[]> {
  const rawRows: unknown = score.perQuery;
  if (!Array.isArray(rawRows)) return invalid(`query shard ${index}: perQuery must be a list.`);
  if (rawRows.length !== score.scored) {
    return invalid(
      `query shard ${index}: scored=${score.scored} but perQuery holds ${rawRows.length}.`,
    );
  }
  const rows: BeirHybridQueryScore[] = [];
  for (const value of rawRows) {
    if (!isRecord(value)) {
      return invalid(`query shard ${index}: a per-query entry is not an object.`);
    }
    const query = value['query'];
    if (typeof query !== 'string') {
      return invalid(`query shard ${index}: a per-query entry has no query id.`);
    }
    const ndcg10 = value['ndcg10'];
    const lexical = value['lexical'];
    const dense = value['dense'];
    if (!finiteNumber(ndcg10) || !finiteNumber(lexical) || !finiteNumber(dense)) {
      return invalid(`query shard ${index}: query ${query} carries a non-finite score.`);
    }
    const hits = value['hits'];
    const gold = value['gold'];
    const retrieved = value['retrieved'];
    if (!nonNegativeInteger(hits) || !nonNegativeInteger(gold) || !nonNegativeInteger(retrieved)) {
      return invalid(`query shard ${index}: query ${query} carries a non-integer count.`);
    }
    rows.push({ query, ndcg10, lexical, dense, hits, gold, retrieved });
  }

  let designs: readonly BeirFusionQueryScore[][] | undefined;
  if (score.fusion !== undefined) {
    const fusionRaw: unknown = score.fusion;
    const designList = isRecord(fusionRaw) ? fusionRaw['designs'] : undefined;
    if (!Array.isArray(designList) || designList.length === 0) {
      return invalid(`query shard ${index}: fusion.designs must be a non-empty list.`);
    }
    const perDesign: BeirFusionQueryScore[][] = [];
    for (const designRaw of designList) {
      if (!isRecord(designRaw)) {
        return invalid(`query shard ${index}: a fusion design is not an object.`);
      }
      const name = designRaw['name'];
      if (typeof name !== 'string' || name === '') {
        return invalid(`query shard ${index}: a fusion design has no name.`);
      }
      const weights = designRaw['weights'];
      if (
        !Array.isArray(weights) ||
        weights.length !== 2 ||
        !finiteNumber(weights[0]) ||
        !finiteNumber(weights[1])
      ) {
        return invalid(
          `query shard ${index}: fusion design ${name} must carry two finite weights.`,
        );
      }
      const list = designRaw['perQuery'];
      if (!Array.isArray(list) || list.length !== rows.length) {
        return invalid(
          `query shard ${index}: fusion design ${name} carries ${
            Array.isArray(list) ? list.length : 'no list of'
          } per-query scores for ${rows.length} queries.`,
        );
      }
      const aligned: BeirFusionQueryScore[] = [];
      for (const [position, rowValue] of list.entries()) {
        if (!isRecord(rowValue)) {
          return invalid(
            `query shard ${index}: fusion design ${name} has a non-object per-query entry.`,
          );
        }
        const query = rowValue['query'];
        const ndcg10 = rowValue['ndcg10'];
        if (query !== rows[position]!.query) {
          return invalid(
            `query shard ${index}: fusion design ${name} places query ${String(query)} where the query list holds ${rows[position]!.query}.`,
          );
        }
        if (!finiteNumber(ndcg10)) {
          return invalid(
            `query shard ${index}: fusion design ${name} carries a non-finite score for query ${String(query)}.`,
          );
        }
        aligned.push({ query, ndcg10 });
      }
      perDesign.push(aligned);
    }
    designs = perDesign;
  }

  let rerank: BeirRerankQueryScore[] | undefined;
  if (score.rerank !== undefined) {
    const rerankRaw: unknown = score.rerank;
    if (!isRecord(rerankRaw)) return invalid(`query shard ${index}: rerank must be an object.`);
    const model = rerankRaw['model'];
    if (typeof model !== 'string' || model === '') {
      return invalid(`query shard ${index}: rerank.model must be a non-empty string.`);
    }
    const pool = rerankRaw['pool'];
    const pairs = rerankRaw['pairs'];
    const moved = rerankRaw['moved'];
    const ndcg10 = rerankRaw['ndcg10'];
    if (
      !positiveInteger(pool) ||
      !nonNegativeInteger(pairs) ||
      !nonNegativeInteger(moved) ||
      !finiteNumber(ndcg10)
    ) {
      return invalid(
        `query shard ${index}: rerank must carry a positive pool, non-negative counts and a finite score.`,
      );
    }
    const list = rerankRaw['perQuery'];
    if (!Array.isArray(list) || list.length !== rows.length) {
      return invalid(
        `query shard ${index}: rerank.perQuery does not hold one score per query (${rows.length}).`,
      );
    }
    const aligned: BeirRerankQueryScore[] = [];
    for (const [position, rowValue] of list.entries()) {
      if (!isRecord(rowValue)) {
        return invalid(`query shard ${index}: rerank.perQuery has a non-object entry.`);
      }
      const query = rowValue['query'];
      const score10 = rowValue['ndcg10'];
      if (query !== rows[position]!.query) {
        return invalid(
          `query shard ${index}: rerank.perQuery places query ${String(query)} where the query list holds ${rows[position]!.query}.`,
        );
      }
      if (!finiteNumber(score10)) {
        return invalid(
          `query shard ${index}: rerank.perQuery carries a non-finite score for query ${String(query)}.`,
        );
      }
      aligned.push({ query, ndcg10: score10 });
    }
    rerank = aligned;
  }

  return {
    ok: true,
    value: rows.map((row, position) => ({
      row,
      designs: designs === undefined ? [] : designs.map((list) => list[position]!),
      rerank: rerank === undefined ? undefined : rerank[position]!,
    })),
  };
}

/** The choices that must agree across shards for their rows to belong to one reading. */
function queryShardSignature(score: BeirHybridScore): string {
  return JSON.stringify({
    depth: score.depth,
    analyzer: score.analyzer,
    k1: score.k1,
    b: score.b,
    candidates: score.candidates,
    rrfK: score.rrfK,
    model: score.model,
    dimensions: score.dimensions,
    documents: score.documents,
    truncatedDocuments: score.truncatedDocuments,
    pricing: score.embedding.cnyPerMillionTokens,
    fusion:
      score.fusion === undefined
        ? null
        : score.fusion.designs.map((design) => ({
            name: design.name,
            weights: design.weights,
          })),
    rerank:
      score.rerank === undefined ? null : { model: score.rerank.model, pool: score.rerank.pool },
  });
}

/** What one piece's aggregate claims say against its own per-query rows, or `null` when equal. */
function pieceAggregateProblem(
  score: BeirHybridScore,
  entries: readonly QueryShardEntry[],
  index: number,
): string | null {
  let hybrid = 0;
  let lexical = 0;
  let dense = 0;
  let empty = 0;
  let missed = 0;
  const designTotals = (score.fusion?.designs ?? []).map(() => 0);
  let rerankTotal = 0;
  for (const entry of entries) {
    hybrid += entry.row.ndcg10;
    lexical += entry.row.lexical;
    dense += entry.row.dense;
    if (entry.row.retrieved === 0) empty += 1;
    if (entry.row.hits === 0) missed += 1;
    for (const [designIndex, design] of entry.designs.entries()) {
      designTotals[designIndex] = designTotals[designIndex]! + design.ndcg10;
    }
    if (entry.rerank !== undefined) rerankTotal += entry.rerank.ndcg10;
  }
  if (empty !== score.empty || missed !== score.missed) {
    return (
      `query shard ${index}: empty=${score.empty} and missed=${score.missed} disagree with its ` +
      `own queries (${empty}, ${missed}).`
    );
  }
  const mean = (total: number): number => (entries.length === 0 ? 0 : total / entries.length);
  const claims: readonly [string, number, number][] = [
    ['ndcg10', score.ndcg10, mean(hybrid)],
    ['arms.lexical', score.arms.lexical, mean(lexical)],
    ['arms.dense', score.arms.dense, mean(dense)],
    ['arms.hybrid', score.arms.hybrid, mean(hybrid)],
  ];
  for (const [label, claimed, expected] of claims) {
    if (Math.abs(claimed - expected) > 1e-9) {
      return `query shard ${index}: ${label}=${claimed} disagrees with its own queries.`;
    }
  }
  if (score.fusion !== undefined) {
    for (const [designIndex, design] of score.fusion.designs.entries()) {
      if (Math.abs(design.ndcg10 - mean(designTotals[designIndex]!)) > 1e-9) {
        return `query shard ${index}: fusion design ${design.name} disagrees with its own queries.`;
      }
    }
  }
  if (score.rerank !== undefined && Math.abs(score.rerank.ndcg10 - mean(rerankTotal)) > 1e-9) {
    return `query shard ${index}: rerank.ndcg10 disagrees with its own queries.`;
  }
  return null;
}

/**
 * Merge query shards of one dataset into the unsharded reading.
 *
 * Every aggregate is re-added from the per-query ledgers in the dataset's query order, so the
 * merged means are the unsharded sums rather than averages of shard means, and the order the
 * pieces arrive in cannot change a number. Only the embedding counts are not recomputable: each
 * shard embedded the whole corpus, and the merged counts are their sums. A piece that disagrees
 * with the first about anything that shapes a score, whose own aggregates disagree with its rows,
 * whose queries are outside the dataset's scored set, or whose union is short of that set is
 * refused rather than merged.
 */
export function mergeBeirHybridQueryShards(
  sources: BeirSources,
  pieces: readonly BeirHybridQueryShard[],
): BeirParse<BeirHybridScore> {
  const raw: unknown = pieces;
  if (!Array.isArray(raw) || raw.length === 0) {
    return invalid('pieces: expected a non-empty list of query-shard readings.');
  }
  const corpus = buildBeirTextCorpus(sources);
  if (!corpus.ok) return corpus;
  const scoredIds: string[] = [];
  const goldById = new Map<string, number>();
  for (const query of corpus.value.queries) {
    const judged = corpus.value.judgements.get(query.id);
    if (judged === undefined) continue;
    let gold = 0;
    for (const grade of judged.values()) if (grade > 0) gold += 1;
    if (gold === 0) continue;
    scoredIds.push(query.id);
    goldById.set(query.id, gold);
  }
  const scoredSet = new Set(scoredIds);
  const count = raw.length;
  const seen = new Set<number>();
  const collected = new Map<string, QueryShardEntry>();
  let base: BeirHybridScore | undefined;
  let signature = '';
  let rerankPairs = 0;
  let rerankMoved = 0;
  let texts = 0;
  let requests = 0;
  let tokensEstimate = 0;
  let estimatedCostCny = 0;
  for (const value of raw) {
    const read = readQueryShard(value, count, corpus.value.name);
    if (!read.ok) return read;
    const { shard: index, score } = read.value;
    if (seen.has(index)) return invalid(`query shards: shard ${index} appears twice.`);
    seen.add(index);
    const rows = queryShardRows(score, index);
    if (!rows.ok) return rows;
    const pieceSignature = queryShardSignature(score);
    if (base === undefined) {
      base = score;
      signature = pieceSignature;
    } else if (pieceSignature !== signature) {
      return invalid(
        `query shard ${index}: depth, analyzer, BM25 constants, candidates, rrfK, model, ` +
          'pricing, fusion designs or reranker disagree with the first shard.',
      );
    }
    for (const entry of rows.value) {
      const id = entry.row.query;
      if (!scoredSet.has(id)) {
        return invalid(
          `query shard ${index}: query ${id} is not a scored query of ${corpus.value.name}.`,
        );
      }
      if (collected.has(id)) {
        return invalid(`query shards: query ${id} appears in two shards.`);
      }
      if (entry.row.gold !== goldById.get(id)) {
        return invalid(
          `query shard ${index}: query ${id} reports gold ${entry.row.gold} where the judgements hold ${goldById.get(id)}.`,
        );
      }
      collected.set(id, entry);
    }
    const problem = pieceAggregateProblem(score, rows.value, index);
    if (problem !== null) return invalid(problem);
    rerankPairs += score.rerank?.pairs ?? 0;
    rerankMoved += score.rerank?.moved ?? 0;
    texts += score.embedding.texts;
    requests += score.embedding.requests;
    tokensEstimate += score.embedding.tokensEstimate;
    estimatedCostCny += score.embedding.estimatedCostCny;
  }
  if (collected.size !== scoredIds.length) {
    return invalid(
      `query shards: the pieces cover ${collected.size} of ${scoredIds.length} scored queries, ` +
        'so the merge would be a mean over a partial population.',
    );
  }
  const head = base!;
  const scored = scoredIds.length;
  let hybridTotal = 0;
  let lexicalTotal = 0;
  let denseTotal = 0;
  let empty = 0;
  let missed = 0;
  const designTotals: number[] = (head.fusion?.designs ?? []).map(() => 0);
  const designPerQuery: BeirFusionQueryScore[][] = (head.fusion?.designs ?? []).map(() => []);
  let rerankTotal = 0;
  const rerankPerQuery: BeirRerankQueryScore[] = [];
  const perQuery: BeirHybridQueryScore[] = [];
  for (const id of scoredIds) {
    const entry = collected.get(id)!;
    const row = entry.row;
    perQuery.push(Object.freeze(row));
    hybridTotal += row.ndcg10;
    lexicalTotal += row.lexical;
    denseTotal += row.dense;
    if (row.retrieved === 0) empty += 1;
    if (row.hits === 0) missed += 1;
    for (const [designIndex, design] of entry.designs.entries()) {
      designTotals[designIndex] = designTotals[designIndex]! + design.ndcg10;
      designPerQuery[designIndex]!.push(Object.freeze(design));
    }
    if (entry.rerank !== undefined) {
      rerankTotal += entry.rerank.ndcg10;
      rerankPerQuery.push(Object.freeze(entry.rerank));
    }
  }
  const mean = (total: number): number => (scored === 0 ? 0 : total / scored);
  const fusion =
    head.fusion === undefined
      ? undefined
      : Object.freeze({
          designs: Object.freeze(
            head.fusion.designs.map((design, designIndex) =>
              Object.freeze({
                name: design.name,
                weights: design.weights,
                ndcg10: mean(designTotals[designIndex]!),
                perQuery: Object.freeze(designPerQuery[designIndex]!),
              }),
            ),
          ),
        });
  const rerankScore =
    head.rerank === undefined
      ? undefined
      : Object.freeze({
          model: head.rerank.model,
          pool: head.rerank.pool,
          ndcg10: mean(rerankTotal),
          pairs: rerankPairs,
          moved: rerankMoved,
          perQuery: Object.freeze(rerankPerQuery),
        });
  return {
    ok: true,
    value: Object.freeze({
      dataset: head.dataset,
      depth: head.depth,
      analyzer: head.analyzer,
      k1: head.k1,
      b: head.b,
      candidates: head.candidates,
      rrfK: head.rrfK,
      model: head.model,
      dimensions: head.dimensions,
      documents: head.documents,
      truncatedDocuments: head.truncatedDocuments,
      scored,
      empty,
      missed,
      ndcg10: mean(hybridTotal),
      arms: Object.freeze({
        lexical: mean(lexicalTotal),
        dense: mean(denseTotal),
        hybrid: mean(hybridTotal),
      }),
      perQuery: Object.freeze(perQuery),
      ...(fusion === undefined ? {} : { fusion }),
      ...(rerankScore === undefined ? {} : { rerank: rerankScore }),
      embedding: Object.freeze({
        texts,
        requests,
        tokensEstimate,
        estimatedCostCny,
        cnyPerMillionTokens: head.embedding.cnyPerMillionTokens,
      }),
    }),
  };
}
