/**
 * Candidate-value identity and the value-preserving dedupe.
 *
 * The contract is deliberately narrow, because its whole value is that it is deterministic and
 * auditable: normalise to a key, group equal keys, never merge unequal ones, keep the first spelling
 * and every occurrence id. These tests pin each of those clauses, plus the negative controls that a
 * similarity-style dedupe would fail.
 */
import { describe, expect, it } from 'vitest';

import { candidateValueKey, groupCandidateValues } from '../candidate-values.js';

describe('candidateValueKey', () => {
  it('collapses whitespace and case', () => {
    expect(candidateValueKey('  Three   model   kits ')).toBe('three model kits');
  });

  it('strips matching outer quotes and trailing sentence punctuation', () => {
    expect(candidateValueKey('"Tamiya Spitfire".')).toBe('tamiya spitfire');
    expect(candidateValueKey("'Revell F-15 Eagle'")).toBe('revell f-15 eagle');
    expect(candidateValueKey('\u201cTiger I\u201d,')).toBe('tiger i');
  });

  it('keeps interior punctuation, because 3.5 and 35 are different values', () => {
    expect(candidateValueKey('3.5 weeks')).toBe('3.5 weeks');
    expect(candidateValueKey('35 weeks')).not.toBe(candidateValueKey('3.5 weeks'));
    expect(candidateValueKey('$5,850')).toBe('$5,850');
  });

  it('does not stem or map spelled numbers, which would be a second hypothesis', () => {
    expect(candidateValueKey('kits')).not.toBe(candidateValueKey('kit'));
    expect(candidateValueKey('three')).not.toBe(candidateValueKey('3'));
  });
});

describe('groupCandidateValues', () => {
  it('collapses equal keys, keeps the first spelling, and keeps every id in arrival order', () => {
    const groups = groupCandidateValues([
      { id: 'a', value: 'Tamiya  Spitfire' },
      { id: 'b', value: 'Tamiya Spitfire.' },
      { id: 'c', value: 'Revell Eagle' },
      { id: 'd', value: '"tamiya spitfire"' },
    ]);

    expect(groups).toEqual([
      { key: 'tamiya spitfire', value: 'Tamiya Spitfire', ids: ['a', 'b', 'd'] },
      { key: 'revell eagle', value: 'Revell Eagle', ids: ['c'] },
    ]);
  });

  it('never merges distinct values, even when they look alike', () => {
    const groups = groupCandidateValues([
      { id: 'a', value: 'Tiger I tank' },
      { id: 'b', value: 'Tiger II tank' },
      { id: 'c', value: '3.5 weeks' },
      { id: 'd', value: '35 weeks' },
    ]);

    expect(groups).toHaveLength(4);
    expect(groups.map((group) => group.key)).toEqual([
      'tiger i tank',
      'tiger ii tank',
      '3.5 weeks',
      '35 weeks',
    ]);
  });

  it('orders groups by first arrival and is a pure function of the input', () => {
    const occurrences = [
      { id: 'x', value: 'beta' },
      { id: 'y', value: 'alpha' },
      { id: 'z', value: 'beta.' },
    ];
    const first = groupCandidateValues(occurrences);
    const second = groupCandidateValues(occurrences);

    expect(first.map((group) => group.key)).toEqual(['beta', 'alpha']);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('partitions the occurrence ids: every id exactly once, none invented', () => {
    const occurrences = ['One', 'one.', 'Two', '"one"', 'TWO'].map((value, index) => ({
      id: `i${index}`,
      value,
    }));
    const groups = groupCandidateValues(occurrences);
    const ids = groups.flatMap((group) => group.ids);

    expect(ids).toHaveLength(occurrences.length);
    expect([...ids].sort()).toEqual(occurrences.map((occurrence) => occurrence.id).sort());
  });

  it('returns an empty list for an empty input', () => {
    expect(groupCandidateValues([])).toEqual([]);
  });
});
