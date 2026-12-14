/**
 * The lexical floor: BM25 with values recomputed by hand, and nDCG as `BEIR` defines it.
 *
 * The numbers in this file are the module's contract with a published reading. If `k1`, `b` or the
 * idf variant drifts, the arithmetic here stops matching the formula written beside it, which is the
 * only way a "we beat the lexical baseline" claim can be checked at all.
 */

import { describe, expect, it } from 'vitest';

import { declareDocuments, type DocumentSet } from '../learning/documents.js';
import {
  BM25_DEFAULTS,
  bm25Index,
  dcgAtK,
  ndcgAtK,
  rankByBm25,
  type LexicalIndex,
} from '../learning/lexical.js';

// alpha 3 (d1 once, d2 twice), beta 1, gamma 1; five tokens over two documents, average length 2.5.
const CORPUS = [
  { id: 'd1', text: 'alpha beta' },
  { id: 'd2', text: 'alpha gamma alpha' },
];

function declared(input: unknown = CORPUS): DocumentSet {
  const reading = declareDocuments(input);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.documents;
}

function index(set: DocumentSet = declared()): LexicalIndex {
  const reading = bm25Index(set);
  if (!reading.ok) throw new Error(reading.detail);
  return reading.index;
}

describe('the index', () => {
  it('records each document length, its term counts, and the corpus digest', () => {
    const built = index();
    expect(built.documents.map((one) => one.id)).toEqual(['d1', 'd2']);
    expect(built.documents.map((one) => one.length)).toEqual([2, 3]);
    expect(built.documents[1]?.terms.get('alpha')).toBe(2);
    expect(built.total).toBe(5);
    expect(built.averageLength).toBeCloseTo(2.5, 12);
    expect(built.fingerprint).toBe(declared().fingerprint);
  });

  it('counts a document once per term however often the term occurs', () => {
    // The count is the posting list's length, so it cannot disagree with the list a query reads.
    expect(index().postings.get('alpha')).toHaveLength(2);
    expect(index().postings.get('beta')).toHaveLength(1);
  });

  it('leaves the average length at zero for an empty corpus instead of dividing by it', () => {
    const empty = index(declared([]));
    expect(empty.documents).toHaveLength(0);
    expect(empty.averageLength).toBe(0);
    expect(rankByBm25(empty, 'alpha', 5)).toHaveLength(0);
  });

  it('refuses a saturation constant outside its range', () => {
    const negative = bm25Index(declared(), { k1: -1 });
    expect(negative.ok).toBe(false);
    if (!negative.ok) {
      expect(negative.reason).toBe('invalid-options');
      expect(negative.detail).toContain('k1');
    }
    const notFinite = bm25Index(declared(), { k1: Number.NaN });
    expect(notFinite.ok).toBe(false);
  });

  it('refuses a length-normalisation constant outside [0, 1]', () => {
    const reading = bm25Index(declared(), { b: 1.5 });
    expect(reading.ok).toBe(false);
    if (!reading.ok) {
      expect(reading.detail).toContain('b:');
      expect(reading.detail).toContain('[0, 1]');
    }
    expect(bm25Index(declared(), { b: Number.POSITIVE_INFINITY }).ok).toBe(false);
  });

  it('declares the two constants a score was taken at', () => {
    expect(BM25_DEFAULTS).toEqual({ k1: 1.2, b: 0.75 });
  });
});

describe('ranking', () => {
  it('scores a unique term by the formula written in the module', () => {
    // df 1 of 2 documents: idf = ln(1 + (2 - 1 + 0.5) / (1 + 0.5)) = ln 2.
    const idf = Math.log(2);
    // d1 length 2 against an average of 2.5: 1 + k1 × (1 - b + b × 0.8) = 1 + 1.2 × 0.85.
    const score = (idf * (1 * (1.2 + 1))) / (1 + 1.2 * (1 - 0.75 + 0.75 * 0.8));
    const hits = rankByBm25(index(), 'beta', 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.docId).toBe('d1');
    expect(hits[0]?.score).toBeCloseTo(score, 10);
    expect(hits[0]?.rank).toBe(1);
  });

  it('lets a second occurrence help by less than the first, which is what saturation means', () => {
    // d2 holds alpha twice in three tokens against d1's once in two. It wins, but by 1.2× and not by
    // 2×: k1 damps the second occurrence while b penalises the longer document.
    const hits = rankByBm25(index(), 'alpha', 5);
    expect(hits.map((one) => one.docId)).toEqual(['d2', 'd1']);
    const [first, second] = hits;
    const ratio = (first?.score ?? 0) / (second?.score ?? 1);
    expect(ratio).toBeGreaterThan(1);
    expect(ratio).toBeLessThan(2);
  });

  it('weights a repeated query term by its frequency, because that weight is part of the model', () => {
    // This assertion said the opposite until a `BEIR` reading disagreed with its anchor: the arm
    // deduplicated the query, so `beta beta beta` scored what `beta` scored. `BM25` sums over query
    // terms, and a term occurring twice adds its document score twice. Twice the terms, twice the score,
    // same document — exact, so it cannot drift into "roughly proportional".
    const single = rankByBm25(index(), 'beta', 1)[0];
    const repeated = rankByBm25(index(), 'beta beta', 1)[0];
    expect(single).toBeDefined();
    expect(repeated).toBeDefined();
    expect(repeated?.docId).toBe(single?.docId);
    expect(repeated?.score).toBeCloseTo((single?.score ?? 0) * 2, 12);
  });

  it('lets that weight decide which document wins, where the deduplicated model tied', () => {
    // One document per term, so both terms have the same document frequency and the same length
    // normalisation: without query frequency the two documents score identically and the identifier
    // decides, which is `d1`. The repeated term is the only thing that can separate them, and it
    // separates them the other way round.
    const twins = declared([
      { id: 'd1', text: 'alpha' },
      { id: 'd2', text: 'beta' },
    ]);
    expect(rankByBm25(index(twins), 'beta beta alpha', 2).map((one) => one.docId)).toEqual([
      'd2',
      'd1',
    ]);
  });

  it('breaks a tie by document identifier, because two equal scores have no order', () => {
    const twins = declared([
      { id: 'b', text: 'alpha beta' },
      { id: 'a', text: 'alpha beta' },
    ]);
    expect(rankByBm25(index(twins), 'alpha', 5).map((one) => one.docId)).toEqual(['a', 'b']);
  });

  it('returns nothing for an empty query, a depth of zero, or a negative depth', () => {
    expect(rankByBm25(index(), '', 5)).toHaveLength(0);
    expect(rankByBm25(index(), '  ,, ', 5)).toHaveLength(0);
    expect(rankByBm25(index(), 'alpha', 0)).toHaveLength(0);
    expect(rankByBm25(index(), 'alpha', -3)).toHaveLength(0);
  });

  it('returns at most the requested depth', () => {
    expect(rankByBm25(index(), 'alpha', 1)).toHaveLength(1);
    expect(rankByBm25(index(), 'alpha', 99)).toHaveLength(2);
  });

  it('scores a document with no tokens without letting a zero average leak in', () => {
    // `...` is a legal document with no token at all, so the corpus average is 0.5 rather than zero
    // and the ratio for the empty document is zero. It cannot match, and it cannot poison a score.
    const withEmpty = declared([
      { id: 'd1', text: '...' },
      { id: 'd2', text: 'alpha beta' },
    ]);
    const hits = rankByBm25(index(withEmpty), 'alpha', 5);
    expect(hits.map((one) => one.docId)).toEqual(['d2']);
    expect(Number.isFinite(hits[0]?.score ?? Number.NaN)).toBe(true);
  });

  it('does not return a document that shares no term with the query', () => {
    const hits = rankByBm25(index(), 'gamma', 5);
    expect(hits.map((one) => one.docId)).toEqual(['d2']);
    expect(hits[0]?.score).toBeGreaterThan(0);
  });
});

describe('nDCG@k', () => {
  it('scores an ideal ordering at one and discounts a gain that arrives late', () => {
    expect(ndcgAtK([3, 2, 1], 3)).toBeCloseTo(1, 12);
    // 3 / log2(3) over the ideal 3 / log2(2).
    expect(ndcgAtK([0, 3], 2)).toBeCloseTo(3 / Math.log2(3) / 3, 12);
    expect(ndcgAtK([3, 0], 2)).toBeCloseTo(1, 12);
  });

  it('computes the discounted gain with the relevance value itself, as trec_eval does', () => {
    expect(dcgAtK([1], 1)).toBeCloseTo(1, 12);
    expect(dcgAtK([2], 1)).toBeCloseTo(2, 12);
    expect(dcgAtK([3, 2], 2)).toBeCloseTo(3 + 2 / Math.log2(3), 12);
  });

  it('reads no further than the requested depth', () => {
    expect(dcgAtK([3, 2, 1], 1)).toBeCloseTo(3, 12);
    expect(dcgAtK([3, 2, 1], 0)).toBe(0);
    // A negative depth is a depth with no room, which is the empty sum.
    expect(dcgAtK([3, 2, 1], -2)).toBe(0);
  });

  it('scores a ranking of nothing relevant at zero rather than one', () => {
    expect(ndcgAtK([0, 0], 2)).toBe(0);
    expect(ndcgAtK([], 10)).toBe(0);
  });

  it('reads every judgement when the depth exceeds the list', () => {
    expect(ndcgAtK([1, 1], 10)).toBeCloseTo(1, 12);
  });
});

describe('the postings', () => {
  it('records each term once per document that holds it, in document order', () => {
    const built = index();
    expect(built.postings.get('alpha')).toEqual([
      { at: 0, tf: 1 },
      { at: 1, tf: 2 },
    ]);
    expect(built.postings.get('gamma')).toEqual([{ at: 1, tf: 1 }]);
    // A term nothing holds has no posting list rather than an empty one, which is what makes the
    // scorer's `undefined` check a statement about the corpus.
    expect(built.postings.get('delta')).toBeUndefined();
  });

  it('ranks exactly as a pass over every document would', () => {
    // The reference implementation of the formula, written here rather than imported: the point of
    // this test is that the postings and a full scan agree, and importing the scorer to check the
    // scorer would assume the answer. Ten documents, five queries, one of them naming a term no
    // document holds.
    const corpus = Array.from({ length: 10 }, (_, at) => ({
      id: `d${String(at)}`,
      text: ['alpha beta gamma', 'alpha alpha delta', 'beta epsilon', 'gamma gamma gamma', ''][
        at % 5
      ] as string,
    })).filter((one) => one.text !== '');
    const built = index(declared(corpus));
    const idfOf = (df: number, total: number): number =>
      Math.log(1 + (total - df + 0.5) / (df + 0.5));
    const scan = (query: string, k: number): string[] => {
      const terms = [
        ...new Set(
          query
            .toLowerCase()
            .split(/\s+/u)
            .filter((one) => one !== ''),
        ),
      ];
      const scored: { docId: string; score: number }[] = [];
      for (const document of built.documents) {
        let score = 0;
        for (const term of terms) {
          const tf = document.terms.get(term) ?? 0;
          if (tf === 0) continue;
          const idf = idfOf(built.postings.get(term)?.length ?? 0, built.documents.length);
          const ratio = document.length / built.averageLength;
          score +=
            (idf * (tf * (BM25_DEFAULTS.k1 + 1))) /
            (tf + BM25_DEFAULTS.k1 * (1 - BM25_DEFAULTS.b + BM25_DEFAULTS.b * ratio));
        }
        if (score > 0) scored.push({ docId: document.id, score });
      }
      scored.sort((left, right) => right.score - left.score || (left.docId < right.docId ? -1 : 1));
      return scored.slice(0, k).map((one) => one.docId);
    };
    for (const query of ['alpha', 'beta gamma', 'gamma gamma', 'alpha delta', 'zeta']) {
      for (const k of [1, 3, 10]) {
        expect(rankByBm25(built, query, k).map((one) => one.docId)).toEqual(scan(query, k));
      }
    }
  });

  it('returns the same hits when the corpus is indexed in another document order', () => {
    // The posting lists are in document order, so a reordered corpus moves the positions. The ranking
    // must not: the tie-break is the identifier, and the score is a function of the counts.
    const forward = index(declared());
    const reversed = index(declared([...CORPUS].reverse()));
    expect(rankByBm25(reversed, 'alpha', 5).map((one) => one.docId)).toEqual(
      rankByBm25(forward, 'alpha', 5).map((one) => one.docId),
    );
  });
});
