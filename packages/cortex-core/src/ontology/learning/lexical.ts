/**
 * The lexical floor: BM25 over the declared documents, and the ranking metric that scores it.
 *
 * ## Why a retrieval arm belongs in a module about terms
 *
 * `BEIR`'s mean nDCG@10 for BM25 is **0.429**, and that number is the reason this file exists. A
 * learned term set, an embedding index or a reranker is only an improvement if it beats the lexical
 * arm on the same corpus with the same judgements; without that arm in the repository, every
 * "improvement" is measured against nothing, which is how a project reports progress for a year while
 * ranking below a term-frequency table. So the floor is code, not a citation: it can be run on the
 * same documents, at zero tokens, and its score printed beside the model's.
 *
 * ## Why BM25 and not tf-idf
 *
 * BM25 is the strongest scorer that needs no training, no model and no tuning beyond two constants,
 * which is what a *floor* has to be. Its saturation term is also the property that matters here:
 * a term occurring twenty times in a document is not twenty times as relevant, so a long document
 * cannot win by repetition alone. `k1` and `b` are arguments with the values every BM25 reading in
 * the literature uses (`1.2`, `0.75`), not discoveries of this module.
 *
 * ## What is computed and what is not
 *
 * `rankByBm25` returns documents, because that is what a retrieval judgement is over. `ndcgAtK` takes
 * graded relevances in rank order and returns the standard discounted gain — `2^rel - 1` over
 * `log2(rank + 1)` — normalised by the ideal ordering of the same judgements. Neither function knows
 * what a query means; both are arithmetic, and a test pins each against values worked out by hand.
 */

import { codePointCompare } from '../terms.js';
import { tokenise, type DocumentSet } from './documents.js';

/** The two constants of BM25. Arguments because a reading has to name its own values. */
export type LexicalOptions = {
  /** Term-frequency saturation. Default `1.2`. */
  readonly k1?: number;
  /** Length normalisation, in `[0, 1]`. Default `0.75`. */
  readonly b?: number;
};

/** The values every BM25 reading in this repository is taken at, so a comparison is one reading. */
export const BM25_DEFAULTS: Required<LexicalOptions> = Object.freeze({ k1: 1.2, b: 0.75 });

/** One document as the index sees it: its identifier, its length in tokens, and its term counts. */
export type IndexedDocument = {
  readonly id: string;
  readonly length: number;
  readonly terms: ReadonlyMap<string, number>;
};

/** The index, with the corpus digest so a score can name the documents it was computed over. */
export type LexicalIndex = {
  readonly documents: readonly IndexedDocument[];
  readonly documentFrequency: ReadonlyMap<string, number>;
  readonly averageLength: number;
  readonly total: number;
  /** The `DocumentSet` digest this index was built from. A score from another corpus is a different one. */
  readonly fingerprint: string;
};

/** Why an index could not be built. */
export type LexicalRefusal = 'invalid-options';

/** Either the index, or the option that made every score uninterpretable. */
export type LexicalReading =
  | { readonly ok: true; readonly index: LexicalIndex }
  | { readonly ok: false; readonly reason: LexicalRefusal; readonly detail: string };

/** One sentence per refusal, so a message is never free text. */
export const LEXICAL_REFUSAL_MEANING: Readonly<Record<LexicalRefusal, string>> = Object.freeze({
  'invalid-options':
    'a BM25 constant is outside its admissible range, so the scores would not be comparable with any published reading',
});

/** A retrieved document, its score, and its one-based rank. */
export type Hit = {
  readonly docId: string;
  readonly score: number;
  readonly rank: number;
};

/**
 * Build the index.
 *
 * A document with no token contributes length zero, which `averageLength` has to survive: a corpus of
 * empty documents would divide by zero, so the average is left at `0` and every length ratio is then
 * `0` — the score is still defined, and the fact that the corpus carries no terms is visible in the
 * index rather than thrown at the caller.
 */
export function bm25Index(set: DocumentSet, options: LexicalOptions = {}): LexicalReading {
  const k1 = options.k1 ?? BM25_DEFAULTS.k1;
  const b = options.b ?? BM25_DEFAULTS.b;
  if (!Number.isFinite(k1) || k1 < 0) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `k1: expected a finite number of at least 0, found ${k1}. ${LEXICAL_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  if (!Number.isFinite(b) || b < 0 || b > 1) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `b: expected a number in [0, 1], found ${b}. ${LEXICAL_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  return { ok: true, index: indexDocuments(set) };
}

/**
 * The counts themselves.
 *
 * The index holds term frequencies and lengths; `k1` and `b` are applied when a query is scored, which
 * is why nothing here can be refused and why `bm25Index` exists as the checked entry point: it is the
 * caller's constants, not the corpus, that can make a reading incomparable.
 */
export function indexDocuments(set: DocumentSet): LexicalIndex {
  const documentFrequency = new Map<string, number>();
  const documents: IndexedDocument[] = [];
  let total = 0;
  for (const document of set.documents) {
    const terms = new Map<string, number>();
    for (const token of tokenise(document.text)) {
      terms.set(token.key, (terms.get(token.key) ?? 0) + 1);
    }
    let length = 0;
    for (const count of terms.values()) length += count;
    total += length;
    for (const term of terms.keys()) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
    documents.push(Object.freeze({ id: document.id, length, terms }));
  }
  const averageLength = documents.length === 0 ? 0 : total / documents.length;
  return Object.freeze({
    documents: Object.freeze(documents),
    documentFrequency,
    averageLength,
    total,
    fingerprint: set.fingerprint,
  });
}

/**
 * The inverse document frequency of one term.
 *
 * The `+0.5` variant that never goes negative: a term in every document has `idf = ln(1 + 0.5/1.5)`,
 * which is small and positive, so a query term that cannot discriminate contributes almost nothing
 * instead of actively penalising a document. The alternative formulation returns a negative weight,
 * and a scorer that punishes a match is not a retrieval model.
 */
function idfOf(documentFrequency: number, total: number): number {
  return Math.log(1 + (total - documentFrequency + 0.5) / (documentFrequency + 0.5));
}

/**
 * Rank the documents against a query, best first.
 *
 * `k` is a ranking depth, not a score: `k = 0` returns nothing and a negative `k` is treated as `0`,
 * because a caller asking for the top of a list with no room is asking for an empty list. Ties are
 * broken by document identifier, since two documents with the same score have no order in the model
 * and the answer has to be reproducible.
 */
export function rankByBm25(
  index: LexicalIndex,
  query: string,
  k: number,
  options: LexicalOptions = {},
): readonly Hit[] {
  const terms = [...new Set(tokenise(query).map((token) => token.key))];
  if (terms.length === 0 || k <= 0) return Object.freeze([]);
  const k1 = options.k1 ?? BM25_DEFAULTS.k1;
  const b = options.b ?? BM25_DEFAULTS.b;
  const scored: { readonly docId: string; readonly score: number }[] = [];
  for (const document of index.documents) {
    let score = 0;
    for (const term of terms) {
      const frequency = document.terms.get(term) ?? 0;
      if (frequency === 0) continue;
      const idf = idfOf(index.documentFrequency.get(term) ?? 0, index.documents.length);
      // No guard on a zero average: a corpus whose average length is zero has no token anywhere, so
      // no term can be found in it and this line is never reached. A guard here would be a branch no
      // input can enter, which is the kind of untested fallback this repository counts as a defect.
      const ratio = document.length / index.averageLength;
      score += (idf * (frequency * (k1 + 1))) / (frequency + k1 * (1 - b + b * ratio));
    }
    scored.push({ docId: document.id, score });
  }
  scored.sort(
    (left, right) => right.score - left.score || codePointCompare(left.docId, right.docId),
  );
  // A document that shares no term with the query is not a hit: returning it at rank four would let a
  // caller read a depth as a result count, and an nDCG over returned non-matches is arithmetic about
  // documents no scorer chose.
  return Object.freeze(
    scored
      .filter((one) => one.score > 0)
      .slice(0, k)
      .map((one, at) => Object.freeze({ docId: one.docId, score: one.score, rank: at + 1 })),
  );
}

/**
 * Discounted cumulative gain at depth `k` for graded relevances in rank order.
 *
 * `2^rel - 1` rather than `rel` because a judgement of 3 is worth more than three judgements of 1;
 * the logarithm discounts a gain that arrives late. This is the definition `BEIR` scores with, which
 * is the only reason the number this function returns can be compared to a published one.
 */
export function dcgAtK(relevances: readonly number[], k: number): number {
  let sum = 0;
  const depth = Math.max(0, Math.min(k, relevances.length));
  for (const [at, relevance] of relevances.slice(0, depth).entries()) {
    sum += (2 ** relevance - 1) / Math.log2(at + 2);
  }
  return sum;
}

/**
 * nDCG@k: the gain of this ordering over the gain of the best ordering of the same judgements.
 *
 * A ranking of only-zero judgements has no ideal gain, and the definition leaves `0/0`; the answer
 * is `0` rather than `1`, because a query nothing is relevant to is not a query the arm answered.
 */
export function ndcgAtK(relevances: readonly number[], k: number): number {
  const ideal = [...relevances].sort((left, right) => right - left);
  const best = dcgAtK(ideal, k);
  if (best === 0) return 0;
  return dcgAtK(relevances, k) / best;
}
