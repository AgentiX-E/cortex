/**
 * The dense arm of the `BEIR` measurement: the product's vector channel scored on the same corpus,
 * the same queries and the same judgements as the lexical floor.
 *
 * ## Why this arm exists
 *
 * The lexical arm reproduces `BM25` to within 0.02 points of its anchor on all six datasets, which
 * answers "is the floor real" and leaves the competitive question open: the board is led by dense
 * and reranked systems (`bge-small-en-v1.5` reads 0.7130 `nDCG@10` on `SciFact`). A gap is only
 * actionable once it is measured with cortex's own vector path, the same `EmbeddingModel` the
 * memory layer is injected with, on the same judgements and the same `nDCG@10` depth. So this
 * module embeds `${title} ${body}` with the injected model, ranks by cosine similarity, excludes
 * the query's own document when its identifier names one (`Pyserini`'s `--remove-query`), and
 * computes `nDCG@10` with the same ideal over **all** judgements the lexical arm uses.
 *
 * ## Why it is a module and not a bench-only function
 *
 * A score written in an entry point is a decision no unit test can reach. Parsing, truncation,
 * ranking, the exclusion rule, the ideal and the cost arithmetic live here; the bench command
 * only reads files, builds the embedding from the environment and prints the report.
 *
 * ## Cost
 *
 * `embedding-3` is billed at 0.5 CNY per million tokens (BigModel pricing page, read 2026-12-17).
 * The token count here is the repository's safe heuristic `ceil(chars / 4)` per sent text, not a
 * provider tokenizer count: it prices the worst case in one direction and is reported beside the
 * cost so a reader can see which number is an estimate. The report carries `tokensEstimate` and
 * `estimatedCostCny`; the provider's own usage is the bill, and no reading is taken without it.
 */
import { dot, normalize, type EmbeddingModel } from '@agentix-e/cortex-core';
import { dcgAtK } from '@agentix-e/cortex-core/ontology';

import {
  BEIR_DEPTH,
  BEIR_REFUSAL_MEANING,
  buildBeirTextCorpus,
  type BeirParse,
  type BeirSources,
} from './beir.js';
import { embedManyCached, embeddingSourceStats } from './retrieval.js';

/**
 * Truncation ceiling per input text, in characters.
 *
 * `embedding-3` accepts at most 3,072 tokens per input (`retrieval.ts` carries the same cap for
 * the memory paths). At the `ceil(chars / 4)` token heuristic that is 12,288 characters; 12,000
 * keeps an input inside the cap with margin. A document longer than this is truncated for the
 * vector only and counted in `truncatedDocuments`, so a reading says how many documents were cut
 * rather than hiding it.
 */
export const DENSE_MAX_CHARS = 12_000;

/** The published rate this arm prices embeddings at. */
export const EMBEDDING3_PRICING = Object.freeze({
  model: 'embedding-3',
  cnyPerMillionTokens: 0.5,
  source: 'docs.bigmodel.cn/cn/guide/start/pricing (read 2026-12-17)',
});

/** One query's contribution, kept so a report can be re-derived rather than trusted. */
export type BeirDenseQueryScore = {
  readonly query: string;
  readonly ndcg10: number;
  readonly hits: number;
  readonly gold: number;
  readonly retrieved: number;
};

/** How one dataset scored with the vector channel, and what was paid to score it. */
export type BeirDenseScore = {
  readonly dataset: string;
  readonly depth: number;
  readonly model: string | null;
  readonly dimensions: number;
  readonly documents: number;
  readonly truncatedDocuments: number;
  readonly scored: number;
  readonly empty: number;
  readonly missed: number;
  readonly ndcg10: number;
  readonly perQuery: readonly BeirDenseQueryScore[];
  readonly embedding: {
    /** Texts sent to the provider in this call. */
    readonly texts: number;
    /** Provider requests the batching produced. */
    readonly requests: number;
    /** `ceil(chars / 4)` summed over the texts the provider was asked to embed. */
    readonly tokensEstimate: number;
    readonly estimatedCostCny: number;
    readonly cnyPerMillionTokens: number;
  };
};

/** Options for the dense arm. */
export type BeirDenseOptions = {
  readonly depth?: number;
  readonly maxChars?: number;
  readonly batchIntervalMs?: number;
  /** Ceiling in CNY for this dataset's estimated embedding cost; checked before any provider call. */
  readonly budgetCny?: number;
  /**
   * Rate used to price this dataset's tokens and evaluate `budgetCny`.
   *
   * Defaults to the published `embedding-3` rate. A self-hosted backend has no provider bill, so
   * its arm passes a zero rate rather than inheriting a remote price that would overstate the cost
   * and stop on a ceiling it never spends. The rate is carried into the report so a zero-cost
   * reading names the rate that produced the zero instead of leaving it to be assumed.
   */
  readonly pricing?: {
    readonly model: string;
    readonly cnyPerMillionTokens: number;
    readonly source: string;
  };
};

/**
 * Embed every document and query with the injected model and score `nDCG@10`.
 *
 * Every refusal the lexical arm can produce is the same refusal here because both parse through
 * `buildBeirTextCorpus`. Two are added: a non-positive or fractional depth, and an embedding whose
 * returned vectors do not match the model's declared dimension or the input count — a wrong-width
 * vector would make every cosine meaningless while the file still looks healthy.
 */
export async function scoreBeirDense(
  sources: BeirSources,
  embedding: EmbeddingModel,
  options: BeirDenseOptions = {},
): Promise<BeirParse<BeirDenseScore>> {
  const depth = options.depth ?? BEIR_DEPTH;
  if (!Number.isSafeInteger(depth) || depth <= 0) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `depth: expected a positive integer, found ${depth}. ${BEIR_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  const maxChars = options.maxChars ?? DENSE_MAX_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars <= 0) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `maxChars: expected a positive integer, found ${maxChars}. ${BEIR_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  const budgetCny = options.budgetCny;
  if (budgetCny !== undefined && (!Number.isFinite(budgetCny) || budgetCny < 0)) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `budgetCny: expected a non-negative finite number, found ${String(budgetCny)}. ${BEIR_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  const pricing = options.pricing ?? EMBEDDING3_PRICING;
  if (!Number.isFinite(pricing.cnyPerMillionTokens) || pricing.cnyPerMillionTokens < 0) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `pricing.cnyPerMillionTokens: expected a non-negative finite number, found ${String(pricing.cnyPerMillionTokens)}. ${BEIR_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  const parsed = buildBeirTextCorpus(sources);
  if (!parsed.ok) return parsed;
  const { documents, queries, judgements } = parsed.value;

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
  const declared = embedding.dimension();
  // `embedManyCached` returns one slot per input and pads a short provider answer with an empty
  // vector, so a missing vector arrives here as a width mismatch rather than a count mismatch.
  for (const vector of vectors) {
    if (vector.length !== declared) {
      return {
        ok: false,
        reason: 'embedding-refused',
        detail: `embedding returned a ${vector.length}-dimension vector while the model declares ${declared}. ${BEIR_REFUSAL_MEANING['embedding-refused']}`,
      };
    }
  }
  const documentVectors = vectors.slice(0, documentTexts.length).map((vector) => normalize(vector));
  const queryVectors = vectors.slice(documentTexts.length).map((vector) => normalize(vector));

  const perQuery: BeirDenseQueryScore[] = [];
  let total = 0;
  let empty = 0;
  let missed = 0;
  for (const [queryIndex, query] of queries.entries()) {
    const judged = judgements.get(query.id);
    if (judged === undefined) continue;
    let gold = 0;
    for (const score of judged.values()) if (score > 0) gold += 1;
    if (gold === 0) continue;
    const queryVector = queryVectors[queryIndex]!;
    const ranked: { readonly index: number; readonly score: number; readonly id: string }[] = [];
    for (const [documentIndex, document] of documents.entries()) {
      if (document.id === query.id) continue;
      ranked.push({
        index: documentIndex,
        score: dot(documentVectors[documentIndex]!, queryVector),
        id: document.id,
      });
    }
    ranked.sort((left, right) =>
      left.score === right.score ? left.index - right.index : right.score - left.score,
    );
    const top = ranked.slice(0, depth);
    const relevances = top.map((hit) => judged.get(hit.id) ?? 0);
    let found = 0;
    for (const relevance of relevances) if (relevance > 0) found += 1;
    const ideal = dcgAtK(
      [...judged.values()].sort((left, right) => right - left),
      depth,
    );
    const ndcg = dcgAtK(relevances, depth) / ideal;
    if (top.length === 0) empty += 1;
    if (found === 0) missed += 1;
    total += ndcg;
    perQuery.push(
      Object.freeze({ query: query.id, ndcg10: ndcg, hits: found, gold, retrieved: top.length }),
    );
  }
  const scored = perQuery.length;
  const liveTexts = after.liveTexts - before.liveTexts;
  const identity = embedding.identity?.();
  return {
    ok: true,
    value: Object.freeze({
      dataset: parsed.value.name,
      depth,
      model: identity?.model ?? null,
      dimensions: declared,
      documents: documents.length,
      truncatedDocuments,
      scored,
      empty,
      missed,
      ndcg10: scored === 0 ? 0 : total / scored,
      perQuery: Object.freeze(perQuery),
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
