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
 * graded relevances in rank order and returns the discounted gain `trec_eval`'s `ndcg_cut` sums — the
 * relevance value over `log2(rank + 1)` — normalised by the ideal ordering of the same judgements.
 * Neither function knows what a query means; both are arithmetic, and a test pins each against values
 * worked out by hand.
 */

import { codePointCompare } from '../terms.js';
import { tokenise, type DocumentSet } from './documents.js';
import { analyseEnglish, type AnalyzerName } from '../../text/english.js';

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

/** One document in one term's posting list: its position in `documents`, and its frequency there. */
type Posting = {
  readonly at: number;
  readonly tf: number;
};

/** The index, with the corpus digest so a score can name the documents it was computed over. */
export type LexicalIndex = {
  readonly documents: readonly IndexedDocument[];
  /**
   * Term to the documents that hold it, in document order.
   *
   * The list's length **is** the term's document frequency, which is why the index no longer carries a
   * second map for it: two structures holding one fact are two structures that can disagree, and the
   * only reader of the second one was the idf below, which can count the list it already has.
   *
   * The postings are what makes this an index rather than a table: without them a query costs one pass
   * over every document in the corpus, which is invisible on a fixture of ten and fatal on `BEIR`'s
   * `ArguAna` — 8,674 documents times 1,406 queries whose text is a two-hundred-token argument. That
   * run did not finish in two minutes before this list existed, and finishes in seconds after it.
   */
  readonly postings: ReadonlyMap<string, readonly Posting[]>;
  readonly averageLength: number;
  readonly total: number;
  /**
   * The analysis the terms above were reduced by, which is also the analysis a query must be read
   * through.
   *
   * Recorded rather than passed to `rankByBm25`, because the pair has to agree and a caller who passes
   * the wrong one gets a plausible number instead of an error: stemming an index and querying it
   * unstemmed scores every query at zero, which reads as a bad corpus. Here the index *is* the record,
   * and there is no second place to keep in step.
   */
  readonly analyzer: AnalyzerName;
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
 *
 * `analyzer` is a third argument rather than a field of {@link LexicalOptions} on purpose. Those options
 * are also what `rankByBm25` takes, and there the analysis is not a choice — it is whatever built the
 * index. A field that one function honours and the other must ignore is a field that will eventually be
 * passed to the wrong one, and the resulting reading (every query at zero) looks like a corpus problem.
 */
export function bm25Index(
  set: DocumentSet,
  options: LexicalOptions = {},
  analyzer: AnalyzerName = 'none',
): LexicalReading {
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
  return { ok: true, index: indexDocuments(set, analyzer) };
}

/**
 * The terms a text contributes under one analysis.
 *
 * One function, both arms, because the index and the ranking have to agree: if `indexDocuments` reduced
 * a document by stemming and `rankByBm25` read the query unstemmed, every query would score zero and the
 * reading would be indistinguishable from a corpus that holds no relevant documents.
 */
function termsOf(analyzer: AnalyzerName, text: string): readonly string[] {
  return analyzer === 'english' ? analyseEnglish(text) : tokenise(text).map((token) => token.key);
}

/**
 * The counts themselves.
 *
 * The index holds term frequencies and lengths; `k1` and `b` are applied when a query is scored, which
 * is why nothing here can be refused and why `bm25Index` exists as the checked entry point: it is the
 * caller's constants, not the corpus, that can make a reading incomparable.
 */
export function indexDocuments(set: DocumentSet, analyzer: AnalyzerName = 'none'): LexicalIndex {
  const postings = new Map<string, Posting[]>();
  const documents: IndexedDocument[] = [];
  let total = 0;
  for (const document of set.documents) {
    const terms = new Map<string, number>();
    for (const term of termsOf(analyzer, document.text)) {
      terms.set(term, (terms.get(term) ?? 0) + 1);
    }
    let length = 0;
    for (const count of terms.values()) length += count;
    total += length;
    const at = documents.length;
    for (const [term, tf] of terms) {
      // Pushed once per (term, document) pair, in document order, so a posting list is already sorted
      // by the position a reader would want and needs no second pass to become deterministic.
      const list = postings.get(term);
      const posting = Object.freeze({ at, tf });
      if (list === undefined) postings.set(term, [posting]);
      else list.push(posting);
    }
    documents.push(Object.freeze({ id: document.id, length, terms }));
  }
  const averageLength = documents.length === 0 ? 0 : total / documents.length;
  return Object.freeze({
    documents: Object.freeze(documents),
    postings,
    averageLength,
    total,
    analyzer,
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
  // The query's terms **with** their repetitions, which is the model and not an oversight. A term that
  // occurs three times in a query contributes its document score three times, so query-term frequency is
  // a weight. Deduplicating this list — which is what this line did until a `BEIR` reading disagreed with
  // its anchor — silently scores a different model: on `ArguAna`, whose queries are two-hundred-token
  // arguments, removing the dedupe moved nDCG@10 from 0.2504 to 0.2881 at the anchored constants, and on
  // `SciFact`, whose queries are short questions, it moved 0.6447 to 0.6432. A change of four points on
  // one corpus and nothing on another is the signature of a term-frequency weight, and it is the reason
  // the line is a `termsOf` call rather than a `Set`.
  const terms = termsOf(index.analyzer, query);
  if (terms.length === 0 || k <= 0) return Object.freeze([]);
  const k1 = options.k1 ?? BM25_DEFAULTS.k1;
  const b = options.b ?? BM25_DEFAULTS.b;
  // Accumulated by document position and then resolved, because a posting list knows the documents a
  // term appears in and nothing else. A document that shares no term with the query never enters this
  // map, which is why there is no `score > 0` filter below: an entry exists only because a term
  // matched, an `idf` is strictly positive by construction, and the denominator is a sum of positives.
  // Returning non-matching documents would let a caller read a depth as a result count, and an nDCG
  // over returned non-matches is arithmetic about documents no scorer chose.
  const scores = new Map<number, number>();
  for (const term of terms) {
    const posting = index.postings.get(term);
    if (posting === undefined) continue;
    // The document frequency is the posting list's own length: one term, one list, one count.
    const idf = idfOf(posting.length, index.documents.length);
    for (const { at, tf } of posting) {
      const document = index.documents[at] as IndexedDocument;
      // No guard on a zero average: a corpus whose average length is zero has no token anywhere, so
      // its postings are empty and this loop body is never reached. A guard here would be a branch no
      // input can enter, which is the kind of untested fallback this repository counts as a defect.
      const ratio = document.length / index.averageLength;
      scores.set(
        at,
        (scores.get(at) ?? 0) + (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + b * ratio)),
      );
    }
  }
  const scored: { readonly docId: string; readonly score: number }[] = [];
  for (const [at, score] of scores) {
    scored.push({ docId: (index.documents[at] as IndexedDocument).id, score });
  }
  scored.sort(
    (left, right) => right.score - left.score || codePointCompare(left.docId, right.docId),
  );
  return Object.freeze(
    scored
      .slice(0, k)
      .map((one, at) => Object.freeze({ docId: one.docId, score: one.score, rank: at + 1 })),
  );
}

/**
 * Discounted cumulative gain at depth `k` for graded relevances in rank order.
 *
 * The gain is the relevance value itself, which is what `trec_eval`'s `ndcg_cut` sums: its own
 * description says "Gain values are the relevance values in the qrels file" (`m_ndcg_cut.c`), and the
 * logarithm discounts a gain that arrives late. The Burges `2^rel - 1` convention is not this one,
 * and using it here read graded corpora against a different metric than the anchor's harness: on
 * `TREC-COVID`, where qrels grade at 1 and 2, that difference was the residual this arm had been
 * attributing to the analyzer (§236.220). Binary judgements are the same under both conventions,
 * which is why only the graded datasets could see it.
 */
export function dcgAtK(relevances: readonly number[], k: number): number {
  let sum = 0;
  const depth = Math.max(0, Math.min(k, relevances.length));
  for (const [at, relevance] of relevances.slice(0, depth).entries()) {
    if (relevance > 0) sum += relevance / Math.log2(at + 2);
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
