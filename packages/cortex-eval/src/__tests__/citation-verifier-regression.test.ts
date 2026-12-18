/**
 * Regression suite over the citation verifier's six refusal cases.
 *
 * The evaluator scores citations through the same `verifyCitation` contract the product's answer
 * envelope uses. These cases pin the closed refusal enum and a valid quote end to end:
 * valid quote, empty quote, unknown span, absent quote, ambiguous quote, offset mismatch.
 */
import { describe, expect, it } from 'vitest';
import { declareCorpus, verifyCitation } from '@agentix-e/cortex-core/ontology';

const reading = declareCorpus([
  { id: 's1', text: 'The user moved to Berlin in March.' },
  { id: 's2', text: 'The invoice was paid twice; the invoice was paid twice.' },
]);
if (!reading.ok) throw new Error('fixture corpus must declare');
const corpus = reading.corpus;

describe('citation verifier regression suite', () => {
  it('accepts a valid quote and reports its offset and occurrences', () => {
    expect(verifyCitation(corpus, { span: 's1', quote: 'moved to Berlin' })).toEqual({
      ok: true,
      span: 's1',
      offset: 9,
      occurrences: 1,
    });
    expect(
      verifyCitation(corpus, { span: 's1', quote: 'moved to Berlin', offset: 9 }),
    ).toMatchObject({ ok: true, offset: 9 });
  });

  it('refuses an empty quote', () => {
    expect(verifyCitation(corpus, { span: 's1', quote: '' })).toMatchObject({
      ok: false,
      refusal: 'empty-quote',
    });
    expect(verifyCitation(corpus, { span: 's1', quote: '   ' })).toMatchObject({
      ok: false,
      refusal: 'empty-quote',
    });
  });

  it('refuses an unknown span', () => {
    expect(verifyCitation(corpus, { span: 'missing', quote: 'moved to Berlin' })).toMatchObject({
      ok: false,
      refusal: 'unknown-span',
    });
  });

  it('refuses a quote absent from the span', () => {
    expect(verifyCitation(corpus, { span: 's1', quote: 'flew to Paris' })).toMatchObject({
      ok: false,
      refusal: 'quote-absent',
    });
  });

  it('refuses an ambiguous quote repeated in the span', () => {
    expect(verifyCitation(corpus, { span: 's2', quote: 'paid twice' })).toMatchObject({
      ok: false,
      refusal: 'ambiguous-quote',
    });
  });

  it('refuses an offset that disagrees with the quote position', () => {
    expect(
      verifyCitation(corpus, { span: 's1', quote: 'moved to Berlin', offset: 2 }),
    ).toMatchObject({ ok: false, refusal: 'offset-mismatch' });
  });

  it('refuses a value that is not a citation at all', () => {
    expect(verifyCitation(corpus, { span: 's1' })).toMatchObject({
      ok: false,
      refusal: 'not-a-citation',
    });
  });
});
