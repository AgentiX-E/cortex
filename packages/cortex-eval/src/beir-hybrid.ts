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
} from '@agentix-e/cortex-core/ontology';

import {
  BEIR_DEPTH,
  BEIR_REFUSAL_MEANING,
  buildBeirTextCorpus,
  type BeirParse,
  type BeirSources,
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

function invalid(detail: string): BeirParse<never> {
  return {
    ok: false,
    reason: 'invalid-options',
    detail: `${detail} ${BEIR_REFUSAL_MEANING['invalid-options']}`,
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
  const budgetCny = options.budgetCny;
  if (budgetCny !== undefined && (!Number.isFinite(budgetCny) || budgetCny < 0)) {
    return invalid(`budgetCny: expected a non-negative finite number, found ${String(budgetCny)}.`);
  }
  const pricing = options.pricing ?? EMBEDDING3_PRICING;
  if (!Number.isFinite(pricing.cnyPerMillionTokens) || pricing.cnyPerMillionTokens < 0) {
    return invalid(
      `pricing.cnyPerMillionTokens: expected a non-negative finite number, found ${String(pricing.cnyPerMillionTokens)}.`,
    );
  }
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
  const parsed = buildBeirTextCorpus(sources);
  if (!parsed.ok) return parsed;
  const { documents, queries, judgements } = parsed.value;
  const declared = declareDocuments(documents);
  if (!declared.ok) {
    return {
      ok: false,
      reason: 'document-refused',
      detail: `${sources.name}: ${declared.problems
        .map((problem) => `${problem.path}: ${problem.problem}`)
        .join('; ')}. ${BEIR_REFUSAL_MEANING['document-refused']}`,
    };
  }
  const index = indexDocuments(declared.documents, analyzer);

  let truncatedDocuments = 0;
  const documentTexts = documents.map((document) => {
    if (document.text.length <= maxChars) return document.text;
    truncatedDocuments += 1;
    return document.text.slice(0, maxChars);
  });
  const queryTexts = queries.map((query) => query.text.slice(0, maxChars));
  const sentTexts = [...documentTexts, ...queryTexts];
  let tokensEstimate = 0;
  for (const text of sentTexts) tokensEstimate += Math.ceil(text.length / 4);
  const estimatedCostCny = (tokensEstimate / 1_000_000) * pricing.cnyPerMillionTokens;
  if (budgetCny !== undefined && estimatedCostCny > budgetCny + 1e-12) {
    return {
      ok: false,
      reason: 'budget-exceeded',
      detail: `estimated ${tokensEstimate} embedding tokens cost ${estimatedCostCny.toFixed(6)} CNY, above the ${budgetCny.toFixed(6)} CNY ceiling. ${BEIR_REFUSAL_MEANING['budget-exceeded']}`,
    };
  }
  const before = embeddingSourceStats();
  const vectors = await embedManyCached(
    embedding,
    sentTexts,
    options.batchIntervalMs === undefined ? {} : { batchIntervalMs: options.batchIntervalMs },
  );
  const after = embeddingSourceStats();
  const declaredDimension = embedding.dimension();
  for (const vector of vectors) {
    if (vector.length !== declaredDimension) {
      return {
        ok: false,
        reason: 'embedding-refused',
        detail: `embedding returned a ${vector.length}-dimension vector while the model declares ${declaredDimension}. ${BEIR_REFUSAL_MEANING['embedding-refused']}`,
      };
    }
  }
  const documentVectors = vectors.slice(0, documentTexts.length).map((vector) => normalize(vector));
  const queryVectors = vectors.slice(documentTexts.length).map((vector) => normalize(vector));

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
    const dense = scoredDocuments.slice(0, candidates).map((hit) => hit.id);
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
        .slice(0, rerankPool)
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
  const liveTexts = after.liveTexts - before.liveTexts;
  const identity = embedding.identity?.();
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
          pool: rerankPool,
          ndcg10: scored === 0 ? 0 : rerankTotal / scored,
          pairs: rerankPairs,
          moved: rerankMoved,
          perQuery: Object.freeze(rerankPerQuery),
        });
  return {
    ok: true,
    value: Object.freeze({
      dataset: parsed.value.name,
      depth,
      analyzer,
      k1,
      b,
      candidates,
      rrfK,
      model: identity?.model ?? null,
      dimensions: declaredDimension,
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
      embedding: Object.freeze({
        texts: liveTexts,
        requests: after.liveRequests - before.liveRequests,
        tokensEstimate,
        estimatedCostCny,
        cnyPerMillionTokens: pricing.cnyPerMillionTokens,
      }),
    }),
  };
}
