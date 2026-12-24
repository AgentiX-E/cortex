/**
 * The lexical signal on Chinese text, and the guarantee that English did not move.
 *
 * Before the shared tokenizer, `contentTerms('用户五月去日本旅行，偏好TypeScript')` returned
 * `['typescript']`: the lexical channel, the excerpt window, the postings index and the evidence-room
 * planner all read Chinese as zero terms. These tests pin both sides of the repair — Chinese terms are
 * segmented and offsets still cut the source, while every English term stays exactly what the legacy
 * regex produced.
 */

import { describe, expect, it } from 'vitest';

import { SearchIndex } from '../retrieval/search-index.js';
import { contentTerms, contentTokens, lexicalRelevance } from '../relevance.js';

describe('contentTerms: Chinese terms are segmented', () => {
  it('returns the Chinese words of a mixed sentence instead of only the Latin word', () => {
    expect(contentTerms('用户五月去日本旅行，偏好TypeScript')).toEqual([
      '用户',
      '五月',
      '日本',
      '旅行',
      '偏好',
      'typescript',
    ]);
  });

  it('drops CJK function words but keeps a single-character content word', () => {
    expect(contentTerms('我的猫')).toEqual(['猫']);
  });

  it('keeps offsets that cut the original text', () => {
    const text = '用户五月去日本旅行';
    for (const token of contentTokens(text)) {
      expect(text.slice(token.at, token.at + token.term.length)).toBe(token.term);
    }
  });

  it('does not stem Chinese terms when the English analyzer is requested', () => {
    expect(contentTerms('用户五月去日本旅行', 'english')).toEqual(
      contentTerms('用户五月去日本旅行'),
    );
  });
});

describe('lexicalRelevance: a Chinese question reaches Chinese evidence', () => {
  const EVIDENCE = [
    '用户在同一次外出时提到京都，但没有说明偏好。',
    '记录：用户曾在五月参加音乐节，偏好安静路线。',
    '用户购买了TypeScript课程。',
  ];

  it('scores the evidence that states the answer above the distractors', () => {
    const question = '用户何时参加音乐节？';
    const scores = EVIDENCE.map((turn) => lexicalRelevance(question, turn));
    expect(scores[1]).toBeGreaterThan(0);
    expect(scores[1]).toBeGreaterThan(scores[0] as number);
    expect(scores[1]).toBeGreaterThan(scores[2] as number);
  });

  it('scores an unrelated Chinese turn zero instead of treating it as empty evidence', () => {
    expect(lexicalRelevance('用户何时参加音乐节？', '今天天气很好，适合散步。')).toBe(0);
  });
});

describe('lexicalRelevance: English terms are unchanged', () => {
  it('keeps the legacy term sequence on the English corpus', () => {
    expect(contentTerms("alice's city=new york")).toEqual(['alice', 'city', 'new', 'york']);
    expect(contentTerms('I moved to Berlin last month for a new job.')).toEqual([
      'moved',
      'berlin',
      'last',
      'month',
      'new',
      'job',
    ]);
  });

  it('keeps the hand-computed English coverage value', () => {
    expect(lexicalRelevance('alice city', 'alice job=manager')).toBeCloseTo(0.425, 6);
  });
});

describe('SearchIndex: the lexical channel sees Chinese postings', () => {
  it('scores posted Chinese terms rather than an empty candidate set', async () => {
    const index = new SearchIndex({ k: 3 });
    const corpus = [
      '今天天气很好，适合散步。',
      '用户曾在五月参加音乐节，偏好安静路线。',
      '用户购买了TypeScript课程。',
    ];
    index.add(corpus);
    const score = await index.lookup('用户何时参加音乐节？', 3);
    expect(index.census().terms).toBeGreaterThan(0);
    expect(score('用户何时参加音乐节？', corpus[1] as string)).toBeGreaterThan(0);
    expect(score('用户何时参加音乐节？', corpus[0] as string)).toBe(0);
  });
});
