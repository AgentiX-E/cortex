/**
 * The extractive knowledge question: ranking, citations, sentence choice, outcomes and argument
 * checking, all deterministic over the passages given.
 */
import { describe, expect, it } from 'vitest';

import {
  QA_MAX_CITATIONS,
  QA_MAX_HITS,
  QA_MIN_TERM_LENGTH,
  askKnowledge,
  filterPassagesByVersion,
} from '../index.js';
import type { Passage } from '../index.js';

describe('askKnowledge', () => {
  it('starts with the declared caps and stops words out of the terms', () => {
    expect(QA_MIN_TERM_LENGTH).toBe(2);
    expect(QA_MAX_HITS).toBe(5);
    expect(QA_MAX_CITATIONS).toBe(3);
  });

  it('ranks passages by term frequency and reports the matched terms in question order', () => {
    const passages: Passage[] = [
      { id: 'p-1', text: 'cache vectors cache' },
      { id: 'p-2', text: 'cache store vectors store store' },
    ];
    const answer = askKnowledge('How does the cache store its vectors?', passages);
    expect(answer.outcome).toBe('answered');
    expect(answer.terms).toEqual(['cache', 'store', 'vectors']);
    expect(answer.hits).toEqual([
      { id: 'p-2', score: 5, matched: ['cache', 'store', 'vectors'] },
      { id: 'p-1', score: 3, matched: ['cache', 'vectors'] },
    ]);
    expect(answer.citations).toEqual(['p-2', 'p-1']);
    expect(answer.answer).toBe('cache store vectors store store');
  });

  it('keeps passage order on a score tie', () => {
    const passages: Passage[] = [
      { id: 'first', text: 'alpha beta' },
      { id: 'second', text: 'alpha beta' },
    ];
    const answer = askKnowledge('alpha beta', passages);
    expect(answer.hits.map((hit) => hit.id)).toEqual(['first', 'second']);
  });

  it('caps hits at five and citations at three', () => {
    const passages: Passage[] = Array.from({ length: 7 }, (_, index) => ({
      id: `p-${index + 1}`,
      text: `needle ${'needle '.repeat(index)}`,
    }));
    const answer = askKnowledge('needle', passages);
    expect(answer.hits).toHaveLength(QA_MAX_HITS);
    expect(answer.hits.map((hit) => hit.id)).toEqual(['p-7', 'p-6', 'p-5', 'p-4', 'p-3']);
    expect(answer.citations).toEqual(['p-7', 'p-6', 'p-5']);
    expect(answer.hits.map((hit) => hit.score)).toEqual([7, 6, 5, 4, 3]);
  });

  it('answers with the sentence of the top passage carrying the most term occurrences', () => {
    const passages: Passage[] = [
      {
        id: 'top',
        text: '\nFirst sentence mentions cache once. Second sentence has cache cache twice. Third none.',
      },
      { id: 'other', text: 'cache appears here as well' },
    ];
    const answer = askKnowledge('cache', passages);
    expect(answer.hits[0]).toEqual({ id: 'top', score: 3, matched: ['cache'] });
    expect(answer.answer).toBe('Second sentence has cache cache twice.');
  });

  it('treats a missing question as an outcome, not a throw', () => {
    const passages: Passage[] = [{ id: 'p', text: 'cache' }];
    expect(askKnowledge('', passages)).toEqual({
      question: '',
      terms: [],
      outcome: 'empty-question',
      answer: null,
      citations: [],
      hits: [],
    });
    expect(askKnowledge('   ', passages).outcome).toBe('empty-question');
    expect(askKnowledge('the and of', passages)).toMatchObject({
      outcome: 'no-terms',
      terms: [],
      answer: null,
    });
    expect(askKnowledge('?!', passages)).toMatchObject({ outcome: 'no-terms', terms: [] });
  });

  it('reports no-passages and no-match with empty citations', () => {
    const noPassages = askKnowledge('cache', []);
    expect(noPassages).toEqual({
      question: 'cache',
      terms: ['cache'],
      outcome: 'no-passages',
      answer: null,
      citations: [],
      hits: [],
    });
    const noMatch = askKnowledge('missing', [{ id: 'p', text: 'nothing relevant here' }]);
    expect(noMatch).toEqual({
      question: 'missing',
      terms: ['missing'],
      outcome: 'no-match',
      answer: null,
      citations: [],
      hits: [],
    });
  });

  it('deduplicates terms, drops one-character tokens and keeps first-appearance order', () => {
    const answer = askKnowledge('Cache cache X beta cache alpha BETA', [
      { id: 'p', text: 'cache beta alpha' },
    ]);
    expect(answer.terms).toEqual(['cache', 'beta', 'alpha']);
    expect(answer.hits).toEqual([{ id: 'p', score: 3, matched: ['cache', 'beta', 'alpha'] }]);
  });

  it('refuses malformed arguments with named errors', () => {
    expect(() => askKnowledge(42 as unknown as string, [])).toThrow(
      'askKnowledge needs the question as a string',
    );
    expect(() => askKnowledge('cache', null as unknown as Passage[])).toThrow(
      'askKnowledge needs passages as an array',
    );
    for (const bad of [
      [null],
      [{ id: '', text: 'cache' }],
      [{ id: '  ', text: 'cache' }],
      [{ id: 7, text: 'cache' }],
      [{ id: 'p', text: 5 }],
      ['not an object'],
    ]) {
      expect(() => askKnowledge('cache', bad as unknown as Passage[])).toThrow(
        'askKnowledge needs every passage to carry a non-blank id and string text',
      );
    }
  });
});

describe('filterPassagesByVersion', () => {
  const passages: Passage[] = [
    { id: 'spec-v1', text: 'The timeout is 30 seconds.', version: 'v1' },
    { id: 'spec-v2', text: 'The timeout is 45 seconds.', version: 'v2' },
    { id: 'plain', text: 'The timeout is noted here.' },
  ];

  it('keeps only the passages that declare the version and counts both sides', () => {
    const kept = filterPassagesByVersion(passages, 'v2');
    expect(kept.passages).toEqual([
      { id: 'spec-v2', text: 'The timeout is 45 seconds.', version: 'v2' },
    ]);
    expect(kept.filter).toEqual({ version: 'v2', offered: 3, kept: 1 });
    const answer = askKnowledge('what is the timeout?', kept.passages);
    expect(answer.answer).toBe('The timeout is 45 seconds.');
    expect(answer.citations).toEqual(['spec-v2']);
  });

  it('never matches an unversioned passage and trims the requested label', () => {
    const kept = filterPassagesByVersion(passages, '  v1  ');
    expect(kept.passages.map((passage) => passage.id)).toEqual(['spec-v1']);
    expect(kept.filter).toEqual({ version: 'v1', offered: 3, kept: 1 });
    const none = filterPassagesByVersion([{ id: 'plain', text: 'no label' }], 'v1');
    expect(none.passages).toEqual([]);
    expect(none.filter).toEqual({ version: 'v1', offered: 1, kept: 0 });
  });

  it('refuses a blank version and malformed passages by name', () => {
    expect(() => filterPassagesByVersion(passages, '')).toThrow(
      'filterPassagesByVersion needs a non-blank version',
    );
    expect(() => filterPassagesByVersion(passages, '   ')).toThrow(
      'filterPassagesByVersion needs a non-blank version',
    );
    expect(() => filterPassagesByVersion(passages, 7 as unknown as string)).toThrow(
      'filterPassagesByVersion needs a non-blank version',
    );
    expect(() => filterPassagesByVersion([{ id: '', text: 'x' }], 'v1')).toThrow(
      'askKnowledge needs every passage to carry a non-blank id and string text',
    );
  });
});
