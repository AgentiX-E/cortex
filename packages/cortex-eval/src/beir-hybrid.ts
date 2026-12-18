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
    },
  };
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
  const declared = declaredOrRefused(sources, corpus.value);
  if (!declared.ok) return declared;
  const index = indexDocuments(declared.value, resolved.value.analyzer);
  const { texts: documentTexts, truncated } = truncateDocuments(
    corpus.value.documents,
    resolved.value.maxChars,
  );
  const queryTexts = corpus.value.queries.map((query) =>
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
  const { documents } = corpus.value;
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
    corpus.value,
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
