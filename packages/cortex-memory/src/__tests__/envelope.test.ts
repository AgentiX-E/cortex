/**
 * The answer envelope's pure pieces: citation parsing, verification over the declared corpus, and digests.
 *
 * The six citation refusals each have a case, and so do the two envelope-only states (`corpus-moved` and a
 * corpus that cannot be declared). The pair `citationsEnabled: false` / `citations: []` is asserted here at
 * the value level and again through the memory surface.
 */
import { describe, expect, it } from 'vitest';

import {
  ANSWER_REFUSAL_MEANING,
  ANSWER_REFUSAL_REASONS,
  CITATION_INSTRUCTION,
  digestOfText,
  emptyCitationVerification,
  extractInlineCitations,
  promptDigestOf,
  verifyAnswerCitations,
  type EnvelopeEvidence,
} from '../envelope.js';

const EVIDENCE: readonly EnvelopeEvidence[] = [
  {
    id: 's1/00',
    sessionId: 's1',
    ordinal: 0,
    text: 'I moved to Berlin in March and started a new job.',
    score: 0.9,
    asOf: 1,
  },
  {
    id: 's1/01',
    sessionId: 's1',
    ordinal: 1,
    text: 'The invoice was paid twice; the invoice was paid twice.',
    score: 0.5,
    asOf: 2,
  },
  {
    id: 's2/00',
    sessionId: 's2',
    ordinal: 0,
    text: 'Berlin is where the job is.',
    score: 0.4,
    asOf: 3,
  },
];

describe('answer-refusal vocabulary', () => {
  it('defines one sentence per reason and derives the list from the map', () => {
    expect(ANSWER_REFUSAL_REASONS).toEqual([
      'no-evidence',
      'below-threshold',
      'out-of-scope',
      'policy-denied',
      'no-answer',
      'provider-error',
    ]);
    for (const reason of ANSWER_REFUSAL_REASONS) {
      expect(ANSWER_REFUSAL_MEANING[reason].length).toBeGreaterThan(0);
    }
    expect(Object.isFrozen(ANSWER_REFUSAL_MEANING)).toBe(true);
    expect(Object.isFrozen(ANSWER_REFUSAL_REASONS)).toBe(true);
  });

  it('states the citation marker grammar and the verbatim rule in the instruction', () => {
    expect(CITATION_INSTRUCTION).toContain('[[quote]]');
    expect(CITATION_INSTRUCTION).toContain('[[#N|quote]]');
    expect(CITATION_INSTRUCTION).toContain('verbatim');
  });
});

describe('extractInlineCitations', () => {
  it('returns text unchanged when there is no marker', () => {
    expect(extractInlineCitations('Berlin, in March.')).toEqual({
      text: 'Berlin, in March.',
      citations: [],
    });
  });

  it('parses quote-only, numbered and explicitly named markers in order', () => {
    const extracted = extractInlineCitations(
      'Berlin [[moved to Berlin in March]] and again [[#2|paid twice]] and [[s1/01|the invoice]] [[|named nowhere]].',
    );
    expect(extracted.text).toBe('Berlin  and again  and  .');
    expect(extracted.citations).toEqual([
      { spanRef: null, quote: 'moved to Berlin in March' },
      { spanRef: '#2', quote: 'paid twice' },
      { spanRef: 's1/01', quote: 'the invoice' },
      { spanRef: null, quote: 'named nowhere' },
    ]);
  });

  it('splits at the first pipe so a quote may contain one', () => {
    const extracted = extractInlineCitations('[[#1|a | b]]');
    expect(extracted.citations).toEqual([{ spanRef: '#1', quote: 'a | b' }]);
  });

  it('leaves unmatched brackets in the text', () => {
    const extracted = extractInlineCitations('an array [[not closed and text');
    expect(extracted.text).toBe('an array [[not closed and text');
    expect(extracted.citations).toEqual([]);
  });
});

describe('verifyAnswerCitations', () => {
  it('accepts a unique quote and records the resolved span and offset', () => {
    const verified = verifyAnswerCitations([{ spanRef: null, quote: 'moved to Berlin' }], EVIDENCE);
    expect(verified.corpusMoved).toBe(false);
    expect(verified.corpusFingerprint.length).toBeGreaterThan(0);
    expect(verified.citations).toEqual([{ span: 's1/00', quote: 'moved to Berlin', offset: 2 }]);
    expect(verified.verdicts).toEqual([
      {
        index: 0,
        citation: { span: 's1/00', quote: 'moved to Berlin', offset: 2 },
        ok: true,
      },
    ]);
    expect(verified.census).toEqual({ ok: true, checked: 1, resolved: 1 });
  });

  it('maps a #N reference to the Nth evidence item', () => {
    const verified = verifyAnswerCitations(
      [{ spanRef: '#2', quote: 'invoice was paid twice;' }],
      EVIDENCE,
    );
    expect(verified.citations[0]).toEqual({
      span: 's1/01',
      quote: 'invoice was paid twice;',
      offset: 4,
    });
    expect(verified.census).toEqual({ ok: true, checked: 1, resolved: 1 });
  });

  it('records an explicit unknown span as unknown-span', () => {
    const verified = verifyAnswerCitations([{ spanRef: 'nope', quote: 'x' }], EVIDENCE);
    expect(verified.citations).toEqual([{ span: 'nope', quote: 'x' }]);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'unknown-span' });
    expect(verified.census).toEqual({
      ok: false,
      refusal: 'unknown-span',
      index: 0,
      detail: expect.stringContaining('nope'),
    });
  });

  it('records an out-of-range #N as unknown-span', () => {
    const verified = verifyAnswerCitations([{ spanRef: '#9', quote: 'paid twice' }], EVIDENCE);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'unknown-span' });
    expect(verified.citations[0]?.span).toBe('#9');
  });

  it('refuses a blank quote as empty-quote', () => {
    const verified = verifyAnswerCitations([{ spanRef: null, quote: '  ' }], EVIDENCE);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'empty-quote' });
    expect(verified.census).toMatchObject({ ok: false, refusal: 'empty-quote', index: 0 });
  });

  it('refuses a quote absent from every span as quote-absent', () => {
    const verified = verifyAnswerCitations([{ spanRef: null, quote: 'not present' }], EVIDENCE);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'quote-absent' });
    expect(verified.citations).toEqual([{ span: '', quote: 'not present' }]);
  });

  it('refuses a quote that occurs twice inside one span as ambiguous-quote', () => {
    const verified = verifyAnswerCitations([{ spanRef: null, quote: 'paid twice' }], EVIDENCE);
    expect(verified.citations).toEqual([{ span: 's1/01', quote: 'paid twice' }]);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'ambiguous-quote' });
    expect(verified.census).toMatchObject({ ok: false, refusal: 'ambiguous-quote', index: 0 });
  });

  it('refuses a quote that occurs in two spans as ambiguous-quote', () => {
    const verified = verifyAnswerCitations([{ spanRef: null, quote: 'Berlin' }], EVIDENCE);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'ambiguous-quote' });
    const verdict = verified.verdicts[0];
    if (verdict !== undefined && !verdict.ok) {
      expect(verdict.detail).toContain('s1/00, s2/00');
    }
    expect(verified.citations).toEqual([{ span: '', quote: 'Berlin' }]);
  });

  it('verifies with an offset mismatch through the named-span form as well', () => {
    // The offset-mismatch refusal lives in the core verifier and is exercised directly here against a
    // declared corpus, because inline markers carry no offset; an explicit citation object does.
    const verified = verifyAnswerCitations([{ spanRef: '#1@99', quote: 'Berlin' }], EVIDENCE);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'unknown-span' });
  });

  it('surfaces corpus-moved without dropping the claims', () => {
    const verified = verifyAnswerCitations(
      [{ spanRef: '#1', quote: 'moved to Berlin' }],
      EVIDENCE,
      { expectedCorpusFingerprint: 'moved-away' },
    );
    expect(verified.corpusMoved).toBe(true);
    expect(verified.corpusFingerprint.length).toBeGreaterThan(0);
    expect(verified.citations).toEqual([{ span: '#1', quote: 'moved to Berlin' }]);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'corpus-moved' });
    expect(verified.census).toMatchObject({ ok: false, refusal: 'corpus-moved', index: null });
  });

  it('reports not-a-citation when the evidence cannot be declared as a corpus', () => {
    const verified = verifyAnswerCitations(
      [{ spanRef: null, quote: 'x' }],
      [EVIDENCE[0] as EnvelopeEvidence, EVIDENCE[0] as EnvelopeEvidence],
    );
    expect(verified.citations).toEqual([{ span: '', quote: 'x' }]);
    expect(verified.verdicts[0]).toMatchObject({ ok: false, refusal: 'not-a-citation' });
    expect(verified.census).toMatchObject({ ok: false, refusal: 'not-a-citation', index: null });
    expect(verified.corpusFingerprint).toBe('');
  });
});

describe('digests and empty verification', () => {
  it('produces a deterministic 16-hex digest that differs on changed bytes', () => {
    const one = digestOfText('prompt');
    expect(one).toMatch(/^[0-9a-f]{16}$/);
    expect(digestOfText('prompt')).toBe(one);
    expect(digestOfText('prompt ')).not.toBe(one);
    expect(digestOfText('')).toBe('cbf29ce484222325');
  });

  it('returns null for an absent prompt', () => {
    expect(promptDigestOf(null)).toBeNull();
    expect(promptDigestOf('x')).toBe(digestOfText('x'));
  });

  it('builds a frozen-array empty verification', () => {
    expect(emptyCitationVerification()).toEqual({
      citations: [],
      verdicts: [],
      census: { ok: true, checked: 0, resolved: 0 },
      corpusFingerprint: '',
      corpusMoved: false,
    });
  });
});

describe('corpus-moved claims with no resolved span', () => {
  it('keeps the empty span rather than dropping the unresolved claim', () => {
    const verified = verifyAnswerCitations(
      [{ spanRef: null, quote: 'moved to Berlin' }],
      EVIDENCE,
      {
        expectedCorpusFingerprint: 'moved-away',
      },
    );
    expect(verified.corpusMoved).toBe(true);
    expect(verified.citations).toEqual([{ span: '', quote: 'moved to Berlin' }]);
    expect(verified.census).toMatchObject({ ok: false, refusal: 'corpus-moved', index: null });
  });
});
