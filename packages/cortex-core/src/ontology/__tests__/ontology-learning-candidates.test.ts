/**
 * Candidates: the counts, the divisors and the ordering, each worked out by hand.
 *
 * The fixture is three sentences over two documents, small enough that every number in the assertions
 * can be recomputed from the text in the test. `salience` is `count × ln(1 + D/df) × cohesion` with
 * `D = 2`, so with equal document frequency the whole ordering turns on mutual information — which is
 * the point of testing it here rather than trusting it.
 */

import { describe, expect, it } from 'vitest';

import { declareDocuments, type DocumentSet } from '../learning/documents.js';
import {
  MAX_CANDIDATE_WORDS,
  extractCandidates,
  type CandidateReading,
} from '../learning/candidates.js';

const CORPUS = [
  { id: 'd1', text: 'alpha beta gamma. alpha beta delta.' },
  { id: 'd2', text: 'alpha beta gamma.' },
];

function declared(input: unknown = CORPUS): DocumentSet {
  const reading = declareDocuments(input);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.documents;
}

function extract(
  input: Parameters<typeof extractCandidates>[1],
  set = declared(),
): CandidateReading {
  return extractCandidates(set, input);
}

function keys(reading: CandidateReading): readonly string[] {
  if (!reading.ok) throw new Error(reading.detail);
  return reading.candidates.map((one) => one.key);
}

const PERMISSIVE = { stopwords: [], maxWords: 2, minCount: 2, minCohesion: 0 };

describe('the arithmetic of a candidate', () => {
  it('ranks by salience, which is frequency, document spread and cohesion multiplied', () => {
    expect(keys(extract(PERMISSIVE))).toEqual([
      'alpha beta',
      'alpha',
      'beta',
      'beta gamma',
      'gamma',
    ]);
  });

  it('computes the bigram cohesion as the mutual information of its two words', () => {
    const reading = extract(PERMISSIVE);
    if (!reading.ok) throw new Error(reading.detail);
    const bigram = reading.candidates.find((one) => one.key === 'alpha beta');
    // alpha 3, beta 3, "alpha beta" 3, nine tokens: ln(3 × 9 / (3 × 3)) = ln 3.
    expect(bigram?.cohesion).toBeCloseTo(Math.log(3), 10);
    expect(bigram?.count).toBe(3);
    expect(bigram?.documents).toBe(2);
    expect(bigram?.words).toBe(2);
    // 3 × ln(1 + 2/2) × ln 3
    expect(bigram?.salience).toBeCloseTo(3 * Math.log(2) * Math.log(3), 10);
  });

  it('gives a single token cohesion 1, because it has no pair to be cohesive with', () => {
    const reading = extract(PERMISSIVE);
    if (!reading.ok) throw new Error(reading.detail);
    const unigram = reading.candidates.find((one) => one.key === 'alpha');
    expect(unigram?.cohesion).toBe(1);
    expect(unigram?.salience).toBeCloseTo(3 * Math.log(2), 10);
  });

  it('counts the keys the boundary rules admitted before the thresholds removed any', () => {
    // alpha, beta, gamma, delta, alpha beta, beta gamma, beta delta.
    const reading = extract(PERMISSIVE);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.considered).toBe(7);
  });

  it('carries the span of the first occurrence, so the candidate can be re-read', () => {
    const reading = extract(PERMISSIVE);
    if (!reading.ok) throw new Error(reading.detail);
    const bigram = reading.candidates.find((one) => one.key === 'alpha beta');
    expect(bigram?.span).toEqual({ docId: 'd1', start: 0, end: 10 });
    expect(bigram?.form).toBe('alpha beta');
    expect(bigram?.forms).toEqual(['alpha beta']);
  });

  it('keeps every spelling the key folded away, and names the commonest one', () => {
    const reading = extractCandidates(declared([{ id: 'd1', text: 'Alpha beta. alpha beta.' }]), {
      stopwords: [],
      minCohesion: 0,
    });
    if (!reading.ok) throw new Error(reading.detail);
    const bigram = reading.candidates.find((one) => one.key === 'alpha beta');
    expect(bigram?.forms).toEqual(['Alpha beta', 'alpha beta']);
    // One occurrence each, so the tie is broken by code point: `A` sorts before `a`.
    expect(bigram?.form).toBe('Alpha beta');
  });
});

describe('the thresholds', () => {
  it('drops a candidate below the document-wide cohesion floor by default', () => {
    const reading = extract({ stopwords: [], maxWords: 2, minCount: 2 });
    expect(keys(reading)).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('drops a candidate seen fewer times than the count floor', () => {
    expect(keys(extract({ ...PERMISSIVE, minCount: 3 }))).toEqual(['alpha beta', 'alpha', 'beta']);
  });

  it('keeps a phrase with an interior stopword, which is a term shape and not a fragment', () => {
    const set = declared([{ id: 'd1', text: 'kinase of protein. kinase of protein.' }]);
    const reading = extractCandidates(set, {
      stopwords: ['of'],
      maxWords: 3,
      minCohesion: 0,
    });
    if (!reading.ok) throw new Error(reading.detail);
    expect(reading.candidates.map((one) => one.key)).toContain('kinase of protein');
  });

  it('refuses a run that begins or ends with a stopword', () => {
    const set = declared([{ id: 'd1', text: 'the alpha. the alpha.' }]);
    const reading = extractCandidates(set, { stopwords: ['the'], minCohesion: 0 });
    if (!reading.ok) throw new Error(reading.detail);
    expect(reading.candidates.map((one) => one.key)).toEqual(['alpha']);
  });

  it('refuses a run containing a token with no letter, and keeps the word beside it', () => {
    const set = declared([{ id: 'd1', text: '2024 alpha. 2024 alpha.' }]);
    const reading = extractCandidates(set, { stopwords: [], maxWords: 2, minCohesion: 0 });
    if (!reading.ok) throw new Error(reading.detail);
    expect(reading.candidates.map((one) => one.key)).toEqual(['alpha']);
  });

  it('stops at the end of a segment rather than reading the next sentence', () => {
    const set = declared([{ id: 'd1', text: 'alpha beta. alpha beta.' }]);
    const reading = extractCandidates(set, { stopwords: [], maxWords: 3, minCohesion: 0 });
    if (!reading.ok) throw new Error(reading.detail);
    // Three words would have to cross the full stop, so no trigram exists.
    expect(reading.candidates.some((one) => one.words === 3)).toBe(false);
  });
});

describe('refusing an option set this module cannot count with', () => {
  const cases: readonly {
    readonly options: Parameters<typeof extractCandidates>[1];
    readonly says: string;
  }[] = [
    { options: { stopwords: [], minCount: 0 }, says: 'minCount' },
    { options: { stopwords: [], minCount: 1.5 }, says: 'minCount' },
    { options: { stopwords: [], maxWords: 0 }, says: 'maxWords' },
    { options: { stopwords: [], maxWords: MAX_CANDIDATE_WORDS + 1 }, says: 'maxWords' },
    { options: { stopwords: [], maxWords: 2.5 }, says: 'maxWords' },
    { options: { stopwords: [], minCohesion: Number.NaN }, says: 'minCohesion' },
  ];

  it.each(cases)('refuses an option set whose $says is out of range', ({ options, says }) => {
    const reading = extract(options);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('invalid-options');
    expect(reading.detail).toContain(says);
    // The sentence that defines the refusal is appended, so no message is free text.
    expect(reading.detail.split('. ').length).toBeGreaterThan(1);
  });

  it('accepts the ceiling itself, because the ceiling is a limit and not an error', () => {
    const set = declared([{ id: 'd1', text: 'a b c d. a b c d.' }]);
    const reading = extractCandidates(set, {
      stopwords: [],
      maxWords: MAX_CANDIDATE_WORDS,
      minCohesion: 0,
      minCount: 1,
    });
    expect(reading.ok).toBe(true);
    if (reading.ok) expect(reading.candidates.some((one) => one.words === 4)).toBe(true);
  });

  it('normalises a stopword the way it normalises a key', () => {
    const set = declared([{ id: 'd1', text: 'the alpha. the alpha.' }]);
    const reading = extractCandidates(set, { stopwords: ['  THE '], minCohesion: 0 });
    if (!reading.ok) throw new Error(reading.detail);
    expect(reading.candidates.map((one) => one.key)).toEqual(['alpha']);
  });
});
