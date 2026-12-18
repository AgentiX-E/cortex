/**
 * Citation-quality instrument: deterministic ALCE-style scores, AIS attribution, unsupported claims
 * and the dual-judge agreement report.
 *
 * Every fixture is a small, checkable envelope; the numbers asserted are computed from content-token
 * overlap rather than copied from a model's judgment, so the suite pins the arithmetic.
 */
import { describe, expect, it } from 'vitest';
import {
  JUDGE_AUDIT_BAR,
  dualJudgeAudit,
  judgeAgreement,
  lexicalSupport,
  scoreCitationQuality,
  splitAnswerSentences,
} from '../citation-quality.js';

const EVIDENCE = [
  { id: 's1', text: 'The user moved to Berlin in March and adopted a dog named Biscuit.' },
  { id: 's2', text: 'The invoice was paid twice; the invoice was paid twice.' },
];

const MOVE = { span: 's1', quote: 'moved to Berlin in March', offset: 9 };
const PAID = { span: 's2', quote: 'invoice was paid twice;' };

describe('sentence splitting and lexical support', () => {
  it('splits on terminators, newlines and trims empty fragments', () => {
    expect(splitAnswerSentences('   ')).toEqual([]);
    expect(splitAnswerSentences('One. Two! Three?\nFour')).toEqual([
      'One.',
      'Two!',
      'Three?',
      'Four',
    ]);
    expect(splitAnswerSentences('Only one sentence')).toEqual(['Only one sentence']);
  });

  it('measures content-token coverage and returns zero for a stopword-only claim', () => {
    expect(lexicalSupport('The user moved to Berlin.', 'The user moved to Berlin in March.')).toBe(
      1,
    );
    expect(
      lexicalSupport('User moved and baked fresh bread.', 'User moved to Berlin.'),
    ).toBeCloseTo(2 / 5, 10);
    expect(lexicalSupport('the of and', 'the of and')).toBe(0);
    expect(lexicalSupport('25 apples', 'there were 25 apples')).toBe(1);
    expect(lexicalSupport('', 'anything')).toBe(0);
  });
});

describe('scoreCitationQuality — verified citations and support', () => {
  it('scores a supported sentence at recall, precision and attribution 1', () => {
    const score = scoreCitationQuality({
      answer: 'The user moved to Berlin in March.',
      citations: [MOVE],
      evidence: EVIDENCE,
    });
    expect(score.sentences).toBe(1);
    expect(score.citations).toBe(1);
    expect(score.checks).toEqual([{ index: 0, verified: true, offset: 9 }]);
    expect(score.claims[0]).toEqual({
      index: 0,
      sentence: 'The user moved to Berlin in March.',
      support: 1,
      status: 'supported',
      citations: [0],
    });
    expect(score.citationPrecision).toBe(1);
    expect(score.citationRecall).toBe(1);
    expect(score.supportedSentences).toBe(1);
    expect(score.supportedCitations).toBe(1);
    expect(score.aisAttribution).toBe(1);
    expect(score.unsupportedClaims).toEqual([]);
    expect(score.uncitedClaims).toEqual([]);
  });

  it('separates an unsupported cited sentence from an uncited one', () => {
    const unsupported = scoreCitationQuality({
      answer: 'The weather was sunny today.',
      citations: [MOVE],
      evidence: EVIDENCE,
    });
    expect(unsupported.claims[0]!.status).toBe('unsupported');
    expect(unsupported.unsupportedClaims).toEqual(['The weather was sunny today.']);
    expect(unsupported.uncitedClaims).toEqual([]);
    expect(unsupported.citationPrecision).toBe(0);
    expect(unsupported.citationRecall).toBe(0);
    expect(unsupported.aisAttribution).toBe(0);

    const uncited = scoreCitationQuality({
      answer: 'The weather was sunny today.',
      citations: [],
      evidence: EVIDENCE,
    });
    expect(uncited.claims[0]!.status).toBe('uncited');
    expect(uncited.uncitedClaims).toEqual(['The weather was sunny today.']);
    expect(uncited.unsupportedClaims).toEqual(['The weather was sunny today.']);
    expect(uncited.citationPrecision).toBe(0);
    expect(uncited.citationRecall).toBe(0);
  });

  it('treats an unverified citation as attached but incapable of support', () => {
    const score = scoreCitationQuality({
      answer: 'The user moved to Berlin in March.',
      citations: [{ span: 's1', quote: 'flew to Paris' }],
      evidence: EVIDENCE,
    });
    expect(score.checks).toEqual([{ index: 0, verified: false, refusal: 'quote-absent' }]);
    expect(score.claims[0]!.status).toBe('unsupported');
    expect(score.citationPrecision).toBe(0);
  });

  it('honours an explicit sentence-to-citation map', () => {
    const mapped = scoreCitationQuality(
      {
        answer: 'The user moved to Berlin in March. The invoice was paid twice.',
        citations: [MOVE, PAID],
        evidence: EVIDENCE,
      },
      { sentenceCitations: [[0], [1]] },
    );
    expect(mapped.citationRecall).toBe(1);
    expect(mapped.citationPrecision).toBe(1);
    expect(mapped.claims.map((claim) => claim.citations)).toEqual([[0], [1]]);

    const partial = scoreCitationQuality(
      {
        answer: 'The user moved to Berlin in March. The invoice was paid twice.',
        citations: [MOVE, PAID],
        evidence: EVIDENCE,
      },
      { sentenceCitations: [[0], []] },
    );
    expect(partial.claims[1]!.status).toBe('uncited');
    expect(partial.uncitedClaims).toEqual(['The invoice was paid twice.']);
  });

  it('applies the support threshold inclusively and validates its range', () => {
    const answer = 'User moved to Berlin and baked bread.';
    const citation = [{ span: 's1', quote: 'moved to Berlin' }];
    const atBoundary = scoreCitationQuality(
      { answer, citations: citation, evidence: EVIDENCE },
      { supportThreshold: 0.6 },
    );
    expect(atBoundary.claims[0]!.support).toBeCloseTo(0.6, 10);
    expect(atBoundary.claims[0]!.status).toBe('supported');
    const above = scoreCitationQuality(
      { answer, citations: citation, evidence: EVIDENCE },
      { supportThreshold: 0.61 },
    );
    expect(above.claims[0]!.status).toBe('unsupported');
    expect(() =>
      scoreCitationQuality(
        { answer, citations: citation, evidence: EVIDENCE },
        {
          supportThreshold: 0,
        },
      ),
    ).toThrow(/\(0, 1\]/);
    expect(() =>
      scoreCitationQuality(
        { answer, citations: citation, evidence: EVIDENCE },
        {
          supportThreshold: 1.1,
        },
      ),
    ).toThrow(/\(0, 1\]/);
  });

  it('refuses a malformed sentence-to-citation map', () => {
    const envelope = {
      answer: 'One. Two.',
      citations: [MOVE],
      evidence: EVIDENCE,
    };
    expect(() => scoreCitationQuality(envelope, { sentenceCitations: [[0]] })).toThrow(
      /sentenceCitations has 1 entries for 2 sentences/,
    );
    expect(() => scoreCitationQuality(envelope, { sentenceCitations: [[0], [1]] })).toThrow(
      /sentenceCitations\[1\] names citation 1/,
    );
    expect(() => scoreCitationQuality(envelope, { sentenceCitations: [[-1], [0]] })).toThrow(
      /names citation -1/,
    );
    expect(() => scoreCitationQuality(envelope, { sentenceCitations: [[0.5], [0]] })).toThrow(
      /names citation 0.5/,
    );
  });

  it('marks every citation unverifiable when the declared corpus is invalid', () => {
    const score = scoreCitationQuality({
      answer: 'The user moved to Berlin in March.',
      citations: [MOVE],
      evidence: [
        { id: 's1', text: 'First text.' },
        { id: 's1', text: 'Duplicate id.' },
      ],
    });
    expect(score.checks).toEqual([{ index: 0, verified: false, refusal: 'corpus-invalid' }]);
    expect(score.claims[0]!.status).toBe('unsupported');
    expect(score.citationPrecision).toBe(0);
  });

  it('handles a non-answered envelope without inventing numbers', () => {
    for (const answer of [null, undefined, '']) {
      const score = scoreCitationQuality({ answer, citations: [], evidence: EVIDENCE });
      expect(score.sentences).toBe(0);
      expect(score.citationRecall).toBe(0);
      expect(score.citationPrecision).toBe(0);
      expect(score.aisAttribution).toBe(0);
      expect(score.claims).toEqual([]);
      expect(score.unsupportedClaims).toEqual([]);
    }
    const citationsWithoutAnswer = scoreCitationQuality({
      answer: null,
      citations: [MOVE],
      evidence: EVIDENCE,
    });
    expect(citationsWithoutAnswer.citations).toBe(1);
    expect(citationsWithoutAnswer.supportedCitations).toBe(0);
    expect(citationsWithoutAnswer.citationPrecision).toBe(0);
  });

  it('computes the mean attribution across sentences and precision over all citations', () => {
    const score = scoreCitationQuality({
      answer: 'The user moved to Berlin in March. The weather was sunny.',
      citations: [MOVE, { span: 's1', quote: 'moved to Berlin' }],
      evidence: EVIDENCE,
    });
    expect(score.claims[0]!.status).toBe('supported');
    expect(score.claims[1]!.status).toBe('unsupported');
    expect(score.citationRecall).toBeCloseTo(0.5, 10);
    expect(score.citationPrecision).toBe(1);
    expect(score.aisAttribution).toBeCloseTo(0.5, 10);
    expect(score.unsupportedClaims).toEqual(['The weather was sunny.']);
  });
});

describe('dual-judge agreement', () => {
  it('reports perfect agreement and kappa 1 for identical lists', () => {
    expect(
      judgeAgreement(
        ['supported', 'unsupported', 'uncited'],
        ['supported', 'unsupported', 'uncited'],
      ),
    ).toEqual({
      n: 3,
      agreed: 3,
      agreement: 1,
      kappa: 1,
      disagreements: [],
    });
    expect(judgeAgreement(['supported', 'supported'], ['supported', 'supported'])).toEqual({
      n: 2,
      agreed: 2,
      agreement: 1,
      kappa: 1,
      disagreements: [],
    });
  });

  it('computes Cohen kappa and names each disagreement', () => {
    const report = judgeAgreement(
      ['supported', 'supported', 'unsupported', 'uncited'],
      ['supported', 'unsupported', 'unsupported', 'uncited'],
    );
    expect(report.n).toBe(4);
    expect(report.agreed).toBe(3);
    expect(report.agreement).toBeCloseTo(0.75, 10);
    expect(report.kappa).toBeCloseTo((0.75 - 0.3125) / (1 - 0.3125), 10);
    expect(report.disagreements).toEqual([{ index: 1, first: 'supported', second: 'unsupported' }]);
  });

  it('handles an empty verdict list and refuses mismatched lengths', () => {
    expect(judgeAgreement([], [])).toEqual({
      n: 0,
      agreed: 0,
      agreement: 1,
      kappa: 1,
      disagreements: [],
    });
    expect(() => judgeAgreement(['supported'], [])).toThrow(/same sentences/);
  });

  it('passes and fails the dual-judge audit against the explicit bar', () => {
    expect(JUDGE_AUDIT_BAR).toEqual({ minAgreement: 0.9, minKappa: 0.6 });
    const passing = dualJudgeAudit(
      ['supported', 'supported', 'unsupported', 'uncited', 'supported'],
      ['supported', 'supported', 'unsupported', 'uncited', 'supported'],
    );
    expect(passing.passed).toBe(true);
    expect(passing.reasons).toEqual([]);

    const failing = dualJudgeAudit(
      ['supported', 'supported', 'unsupported', 'uncited', 'uncited'],
      ['supported', 'unsupported', 'unsupported', 'uncited', 'supported'],
    );
    expect(failing.passed).toBe(false);
    expect(failing.reasons).toHaveLength(2);
    expect(failing.reasons[0]).toMatch(/^agreement 0\.6/);
    expect(failing.reasons[1]).toMatch(/^kappa /);

    const relaxed = dualJudgeAudit(
      ['supported', 'supported', 'unsupported', 'uncited', 'uncited'],
      ['supported', 'unsupported', 'unsupported', 'uncited', 'supported'],
      { minAgreement: 0.5, minKappa: 0.4 },
    );
    expect(relaxed.passed).toBe(true);
  });
});
