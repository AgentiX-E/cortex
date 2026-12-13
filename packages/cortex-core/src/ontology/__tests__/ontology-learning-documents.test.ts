/**
 * Documents: the corpus is the only authority on what a document says, and spans are code points.
 *
 * The astral-character test is the one that earns the module: every other assertion would pass with
 * UTF-16 offsets, and the arithmetic of a span is what `admitLearning` re-reads.
 */

import { describe, expect, it } from 'vitest';

import {
  characterLength,
  declareDocuments,
  documentById,
  isWord,
  normaliseSurface,
  segment,
  sliceText,
  tokenise,
  type DocumentSet,
} from '../learning/documents.js';

const CORPUS = [
  { id: 'd1', text: 'Protein kinase inhibition reduces inflammation.' },
  { id: 'd2', text: 'The protein kinase family is large.' },
];

function declared(input: unknown = CORPUS): DocumentSet {
  const reading = declareDocuments(input);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.documents;
}

describe('declaring the documents', () => {
  it('refuses a value that is not a list, and names the root', () => {
    const reading = declareDocuments({ id: 'd1', text: 'x' });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems).toHaveLength(1);
    expect(reading.problems[0]?.problem).toBe('not-a-list');
    expect(reading.problems[0]?.path).toBe('$');
    expect(reading.problems[0]?.detail).toContain('a list of documents');
  });

  it('says what a refused entry was, including null and a list', () => {
    const nullEntry = declareDocuments([null]);
    expect(nullEntry.ok).toBe(false);
    if (!nullEntry.ok) expect(nullEntry.problems[0]?.detail).toContain('null');
    const listEntry = declareDocuments([[]]);
    expect(listEntry.ok).toBe(false);
    if (!listEntry.ok) expect(listEntry.problems[0]?.detail).toContain('a list');
  });

  it('refuses an empty id, and a duplicate one with the index that already holds it', () => {
    const empty = declareDocuments([{ id: '  ', text: 'x' }]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.problems[0]?.problem).toBe('empty-id');
      expect(empty.problems[0]?.path).toBe('$[0].id');
    }
    const duplicate = declareDocuments([
      { id: 'd1', text: 'one' },
      { id: 'd1', text: 'two' },
    ]);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.problems[0]?.problem).toBe('duplicate-id');
      expect(duplicate.problems[0]?.detail).toContain('$[0]');
    }
  });

  it('refuses a text that is not a string, and one that is blank', () => {
    const notString = declareDocuments([{ id: 'd1', text: 4 }]);
    expect(notString.ok).toBe(false);
    if (!notString.ok) {
      expect(notString.problems[0]?.problem).toBe('not-a-string');
      expect(notString.problems[0]?.detail).toContain('number');
    }
    const blank = declareDocuments([{ id: 'd1', text: '   \n ' }]);
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.problems[0]?.problem).toBe('empty-text');
  });

  it('returns no set at all when one document is broken', () => {
    const reading = declareDocuments([...CORPUS, { id: 'd3', text: '' }]);
    expect(reading.ok).toBe(false);
    if (!reading.ok) expect(reading.problems).toHaveLength(1);
  });

  it('accepts an empty corpus, which is a different claim from a broken one', () => {
    const set = declared([]);
    expect(set.documents).toHaveLength(0);
    expect(set.tokens).toBe(0);
    expect(set.characters).toBe(0);
  });

  it('digests the corpus independently of declaration order', () => {
    const forward = declared();
    const backward = declared([...CORPUS].reverse());
    expect(forward.fingerprint).toBe(backward.fingerprint);
    expect(forward.documents.map((one) => one.id)).toEqual(['d1', 'd2']);
  });

  it('counts tokens and code points, and finds a document by id', () => {
    const set = declared();
    expect(set.tokens).toBe(5 + 6);
    expect(set.characters).toBe(
      characterLength(CORPUS[0]?.text ?? '') + characterLength(CORPUS[1]?.text ?? ''),
    );
    expect(documentById(set, 'd2')?.text).toBe('The protein kinase family is large.');
    expect(documentById(set, 'missing')).toBeUndefined();
  });
});

describe('tokens', () => {
  it('keeps a hyphenated or apostrophised word as one token', () => {
    const tokens = tokenise("T-cell and Alzheimer's and p53");
    expect(tokens.map((token) => token.key)).toEqual([
      't-cell',
      'and',
      "alzheimer's",
      'and',
      'p53',
    ]);
  });

  it('does not continue a token across a trailing hyphen', () => {
    const tokens = tokenise('well- known');
    expect(tokens.map((token) => token.surface)).toEqual(['well', 'known']);
  });

  it('reports no token for punctuation', () => {
    expect(tokenise('... ,,, ')).toHaveLength(0);
  });

  it('counts offsets in code points, which is what a span is', () => {
    const text = '𝒜 protein';
    const [first, second] = tokenise(text);
    expect(first?.start).toBe(0);
    expect(first?.end).toBe(1);
    // In UTF-16 units the `protein` token would begin at 3; a span reported that way points at the
    // wrong character in any document containing an astral character.
    expect(second?.start).toBe(2);
    expect(sliceText(text, 2, 9)).toBe('protein');
  });

  it('says whether a token can carry a term', () => {
    const [year] = tokenise('2024');
    const [word] = tokenise('p53');
    expect(year === undefined ? true : isWord(year)).toBe(false);
    expect(word === undefined ? false : isWord(word)).toBe(true);
  });
});

describe('slicing a span', () => {
  it('returns an empty string for a reversed or empty range', () => {
    expect(sliceText('abcdef', 4, 4)).toBe('');
    expect(sliceText('abcdef', 4, 2)).toBe('');
  });

  it('clamps both ends rather than reading off the string', () => {
    expect(sliceText('abcdef', -5, 2)).toBe('ab');
    expect(sliceText('abcdef', 4, 99)).toBe('ef');
    expect(sliceText('abcdef', 99, 120)).toBe('');
  });

  it('slices by code point, not by UTF-16 unit', () => {
    expect(sliceText('𝒜ℬ', 1, 2)).toBe('ℬ');
    expect(characterLength('𝒜ℬ')).toBe(2);
  });
});

describe('segments', () => {
  it('returns nothing for a text with no tokens', () => {
    expect(segment('')).toHaveLength(0);
    expect(segment('  .  ')).toHaveLength(0);
  });

  it('breaks on a sentence terminator and keeps both runs', () => {
    const parts = segment('alpha beta. gamma delta!');
    expect(parts).toHaveLength(2);
    expect(parts[0]?.tokens.map((token) => token.key)).toEqual(['alpha', 'beta']);
    expect(parts[1]?.tokens.map((token) => token.key)).toEqual(['gamma', 'delta']);
  });

  it('does not invent a segment after a trailing terminator', () => {
    const parts = segment('the end.');
    expect(parts).toHaveLength(1);
    expect(parts[0]?.tokens).toHaveLength(2);
  });

  it('breaks where a decimal point sits between two numbers, which is the stated cost', () => {
    // `3.14` is two tokens with a terminator between them, so the run splits and the number is not a
    // candidate. Losing it is the lossy side of the rule, and the rule invents nothing.
    expect(segment('pi is 3.14 exactly')).toHaveLength(2);
  });

  it('breaks on a semicolon and on a newline', () => {
    expect(segment('alpha; beta')).toHaveLength(2);
    expect(segment('alpha\nbeta')).toHaveLength(2);
  });

  it('keeps offsets in code points when the text contains an astral character', () => {
    // `𝒜` is one character and two UTF-16 units: every offset after it shifts by one, which is the
    // difference between a span that locates a term and one that locates its shadow.
    const parts = segment('𝒜 alpha. beta');
    // `𝒜` is itself a letter, so it is a token: the word after it starts at 2, not at 3.
    expect(parts[0]?.tokens[0]?.start).toBe(0);
    expect(parts[0]?.tokens[1]?.start).toBe(2);
    expect(parts[1]?.start).toBe(9);
  });

  it('reports each segment extent in code points', () => {
    const parts = segment('alpha. beta');
    expect(parts[0]?.start).toBe(0);
    expect(parts[0]?.end).toBe(5);
    expect(parts[1]?.start).toBe(7);
    expect(parts[1]?.end).toBe(11);
  });
});

describe('normalising a surface', () => {
  it('trims, collapses inner runs and lowercases without a locale', () => {
    expect(normaliseSurface('  Protein   Kinase ')).toBe('protein kinase');
    // A Turkish host would fold `I` to `ı` with a locale-aware call, and the same document would
    // then ground differently on two machines.
    expect(normaliseSurface('I')).toBe('i');
  });
});
