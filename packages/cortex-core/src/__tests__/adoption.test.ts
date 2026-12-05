/**
 * Strict TDD for a deterministic, host-observed adoption signal (issue #1 gate 3).
 *
 * ## The gap this closes
 *
 * Gate 3 needs a post-hoc score the host actually observed, not a self-report and
 * not the evaluator's `correct` (using correct as feedback and re-testing on the
 * same answers is circular -- PREREG-LEARNING-LOOP-EFFECT.md §2.1 explicitly
 * rejects it). MERIT (arXiv:2609.05441) shows retrieval quality and ADOPTION of
 * the retrieved value are different quantities: a reader can use a memory that
 * is wrong, or answer right from its own knowledge without using any memory.
 *
 * `adoptionOf` is the product-side, zero-LLM observation a host can make after a
 * task: how much of the answer's CONTENT is explained by a single retrieved turn.
 * It deliberately does NOT accept `groundTruth` or `correct` -- the type makes a
 * circular verdict unrepresentable. Its score feeds `scoreProvenance` as the
 * post-hoc half of the (read-time utility, observed utility) comparison.
 *
 * ## What the score means
 *
 * Answer content tokens (letters/digits, minus a stopword list, length > 2) are
 * compared word-boundary-wise against each retrieved turn. `score` is the BEST
 * single-turn coverage: the fraction of answer tokens one turn alone explains.
 * One turn explaining the whole answer is adoption; tokens scattered across
 * many turns with no single explainer is not. Numeric tokens require exact
 * word-boundary equality so "42" cannot be "borrowed" from "142".
 *
 * RED first: the module under test does not exist yet.
 */
import { describe, expect, it } from 'vitest';

import { adoptionOf, type AdoptionInput } from '../feedback/adoption.js';

const input = (over: Partial<AdoptionInput> = {}): AdoptionInput => ({
  answer: 'Business Administration',
  turns: [
    '[2023/05/30] user: I graduated with a degree in Business Administration last year.',
    '[2023/05/30] user: Can you recommend task management apps?',
  ],
  ...over,
});

describe('RED: adoptionOf derives a host-observed score from answer/turns only', () => {
  it('exports the five-field adoption result', () => {
    const r = adoptionOf(input());
    expect(r).toEqual({
      score: expect.any(Number),
      matchedTurns: expect.any(Number),
      bestTurnIndex: expect.any(Number),
      coveredTokens: expect.any(Array),
      answerTokens: expect.any(Array),
      reason: expect.any(String),
    });
  });

  it('a single turn explaining every content token scores 1', () => {
    const r = adoptionOf(input());
    // "business" and "administration" both appear in turn 0 on word boundaries.
    expect(r.score).toBeCloseTo(1, 10);
    expect(r.coveredTokens).toEqual(['business', 'administration']);
    expect(r.matchedTurns).toBe(1);
    expect(r.reason).toBe('adopted');
  });

  it('is a best-single-turn measure, not union coverage', () => {
    // Each token is present, but in DIFFERENT turns: no single turn explains the
    // answer, so adoption is not established (the reader may have synthesised it
    // from its own knowledge). Union coverage would wrongly say 1.
    const r = adoptionOf(
      input({
        answer: 'Paris France',
        turns: ['user: I visited Paris.', 'user: I also went to France.'],
      }),
    );
    expect(r.score).toBeCloseTo(0.5, 10); // best single turn covers 1 of 2
    expect(r.matchedTurns).toBe(2);
  });

  it('empty answer is unobservable, not a fabricated zero-adoption', () => {
    const r = adoptionOf(input({ answer: '' }));
    expect(r.score).toBe(0);
    expect(r.answerTokens).toEqual([]);
    expect(r.reason).toBe('no-content-tokens');
  });

  it('an answer of only stopwords has no content to attribute', () => {
    const r = adoptionOf(input({ answer: 'the of and to' }));
    expect(r.answerTokens).toEqual([]);
    expect(r.reason).toBe('no-content-tokens');
  });

  it('no turns means no evidence, with an explicit reason', () => {
    const r = adoptionOf(input({ answer: 'Berlin', turns: [] }));
    expect(r.score).toBe(0);
    expect(r.reason).toBe('no-evidence');
  });

  it('numeric tokens require exact word boundaries (42 is not 142)', () => {
    const r = adoptionOf(input({ answer: '42', turns: ['user: I have 142 books and 42 pens.'] }));
    // '42' appears as a standalone token, so it IS covered.
    expect(r.score).toBeCloseTo(1, 10);
    const r2 = adoptionOf(input({ answer: '42', turns: ['user: I have 142 books.'] }));
    // '142' must NOT cover the answer token '42'.
    expect(r2.score).toBe(0);
  });

  it('case and punctuation are normalised', () => {
    const r = adoptionOf(
      input({ answer: 'Golden Retriever!', turns: ['user: We adopted a golden retriever.'] }),
    );
    expect(r.score).toBeCloseTo(1, 10);
    expect(r.coveredTokens).toEqual(['golden', 'retriever']);
  });

  it('reports which retrieved turn the answer adopted, so the host can attribute credit', () => {
    // The host needs the index of the best turn to map the verdict to a memory
    // id for `recordFeedback`; -1 means no turn explained the answer.
    const r = adoptionOf(
      input({
        answer: 'Berlin',
        turns: ['user: I visited Lisbon.', 'user: I moved to Berlin.'],
      }),
    );
    expect(r.bestTurnIndex).toBe(1);
    const none = adoptionOf(input({ answer: 'Berlin', turns: ['user: unrelated text.'] }));
    expect(none.bestTurnIndex).toBe(-1);
  });

  it('is deterministic and does not mutate its inputs', () => {
    const frozen = Object.freeze({
      answer: 'Berlin',
      turns: Object.freeze(['user: I moved to Berlin.']),
    });
    const a = adoptionOf(frozen);
    const b = adoptionOf(frozen);
    expect(a).toEqual(b);
  });

  it('matches a token at the very start of a turn (index 0 word boundary)', () => {
    // A retrieved turn may begin with the answer itself; the leading boundary
    // is the empty string, not a missing character. Every other fixture above
    // prefixes turns with "user: ", so this branch needed its own real case.
    const r = adoptionOf({ answer: 'Berlin', turns: ['Berlin is the capital.'] });
    expect(r.score).toBeCloseTo(1, 10);
    expect(r.bestTurnIndex).toBe(0);
  });

  it('is total against malformed runtime input: nullish fields and sparse turns', () => {
    // The documented contract: any string inputs produce a reading, and
    // malformed input is reported with an explicit reason rather than an
    // exception. Hosts deserialise turns from JSON, where a null entry or a
    // hole is possible even though TypeScript declares string[].
    const untyped = (value: unknown): AdoptionInput => value as AdoptionInput;

    const noAnswer = adoptionOf(untyped({ turns: ['user: Berlin'] }));
    expect(noAnswer.reason).toBe('no-content-tokens');

    const noTurns = adoptionOf(untyped({ answer: 'Berlin' }));
    expect(noTurns.reason).toBe('no-evidence');

    // A null turn must not be read as the literal word "null": with the guard,
    // only the second turn explains "berlin" (bestTurnIndex 1); without it,
    // String(null) would match a "null" answer token and steal attribution at 0.
    const nullTurn = adoptionOf(untyped({ answer: 'Berlin null', turns: [null, 'user: Berlin'] }));
    expect(nullTurn.coveredTokens).toEqual(['berlin']);
    expect(nullTurn.bestTurnIndex).toBe(1);

    // Array.prototype.map preserves holes, so lowered[index] is undefined for
    // the first slot; the `?? ''` guard keeps the walk total.
    const sparse = new Array<string>(2);
    sparse[1] = 'user: Berlin';
    const sparseTurn = adoptionOf({ answer: 'Berlin', turns: sparse });
    expect(sparseTurn.score).toBeCloseTo(1, 10);
    expect(sparseTurn.bestTurnIndex).toBe(1);
  });
});
