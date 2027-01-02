import { describe, expect, it } from 'vitest';
import { DEFAULT_SUMMARY_CHARS, summarizeSession } from '../session/session-summary.js';
import type { SummaryTurn } from '../session/session-summary.js';

function turn(ordinal: number, text: string, at = 1_000 + ordinal): SummaryTurn {
  return { ordinal, role: 'user', text, at };
}

describe('summarizeSession', () => {
  it('returns an empty summary for an empty turn list', () => {
    const summary = summarizeSession([]);
    expect(summary.turns).toBe(0);
    expect(summary.lastOrdinal).toBe(0);
    expect(summary.startedAt).toBe(0);
    expect(summary.updatedAt).toBe(0);
    expect(summary.text).toBe('');
    expect(summary.sessionId).toBe('');
    expect(summary.openLoopIds).toEqual([]);
    expect(summary.skillIds).toEqual([]);
    expect(summary.digest).toMatch(/^[0-9a-f]{64}$/);
    expect('owner' in summary).toBe(false);
  });

  it('carries the session metadata and references it was given', () => {
    const summary = summarizeSession([turn(0, 'hello there')], {
      sessionId: 's1',
      owner: 'user-a',
      openLoopIds: ['l1'],
      skillIds: ['k1'],
    });
    expect(summary.sessionId).toBe('s1');
    expect(summary.owner).toBe('user-a');
    expect(summary.openLoopIds).toEqual(['l1']);
    expect(summary.skillIds).toEqual(['k1']);
  });

  it('is deterministic and its digest recomputes from the same turns', () => {
    const turns = [turn(1, 'second turn'), turn(0, 'first turn')];
    const a = summarizeSession(turns, { sessionId: 's1' });
    const b = summarizeSession([...turns].reverse(), { sessionId: 's1' });
    expect(a).toEqual(b);
    expect(a.digest).toBe(b.digest);
    expect(a.turns).toBe(2);
    expect(a.lastOrdinal).toBe(1);
    expect(a.text).toContain('first turn');
    expect(a.text).toContain('second turn');
  });

  it('changes the digest when the turns or the budget change', () => {
    const base = summarizeSession([turn(0, 'alpha beta')], { sessionId: 's1' });
    const otherTurn = summarizeSession([turn(0, 'alpha gamma')], { sessionId: 's1' });
    const otherBudget = summarizeSession([turn(0, 'alpha beta')], {
      sessionId: 's1',
      summaryChars: 50,
    });
    const otherSession = summarizeSession([turn(0, 'alpha beta')], { sessionId: 's2' });
    expect(otherTurn.digest).not.toBe(base.digest);
    expect(otherBudget.digest).not.toBe(base.digest);
    expect(otherSession.digest).not.toBe(base.digest);
  });

  it('spans the earliest and latest timestamps and the greatest ordinal', () => {
    const summary = summarizeSession([
      { ordinal: 2, role: 'assistant', text: 'later', at: 500 },
      { ordinal: 0, role: 'user', text: 'early', at: 100 },
      { ordinal: 5, role: 'tool', text: 'end', at: 300 },
    ]);
    expect(summary.turns).toBe(3);
    expect(summary.lastOrdinal).toBe(5);
    expect(summary.startedAt).toBe(100);
    expect(summary.updatedAt).toBe(500);
  });

  it('extracts the opening and closing sentences and keeps promise sentences', () => {
    const summary = summarizeSession(
      [
        turn(0, 'We need to file the report. I will send the receipt later.'),
        turn(1, 'Anything else? Remember to call the bank tomorrow.'),
      ],
      { summaryChars: 300 },
    );
    expect(summary.text).toContain('We need to file the report.');
    expect(summary.text).toContain('I will send the receipt later.');
    expect(summary.text).toContain('Remember to call the bank tomorrow.');
    expect(summary.text.endsWith('Remember to call the bank tomorrow.')).toBe(true);
  });

  it('deduplicates identical opening and closing sentences and handles missing punctuation', () => {
    const single = summarizeSession([turn(0, 'no punctuation here')], { summaryChars: 100 });
    expect(single.text).toBe('no punctuation here');

    const same = summarizeSession([turn(0, 'same sentence.'), turn(1, 'Same sentence.')], {
      summaryChars: 100,
    });
    expect(same.text).toBe('same sentence. | Same sentence.');
  });

  it('keeps both ends when the composition is longer than the budget', () => {
    const summary = summarizeSession(
      [
        turn(
          0,
          'Opening sentence that is fairly long. Remember to follow up on the invoice later.',
        ),
        turn(1, 'Closing sentence that is also fairly long.'),
      ],
      { summaryChars: 92 },
    );
    expect(summary.text.length).toBeLessThanOrEqual(92);
    expect(summary.text.startsWith('Opening sentence')).toBe(true);
    expect(summary.text.endsWith('Closing sentence that is also fairly long.')).toBe(true);
    expect(summary.text).toContain(' | ');
    // The promise sentence is dropped only when it cannot fit next to both ends.
    expect(summary.text).not.toContain('follow up');
  });

  it('keeps a promise sentence in the middle when it fits', () => {
    const summary = summarizeSession(
      [
        turn(
          0,
          'Opening sentence that is fairly long. Remember to follow up on the invoice later.',
        ),
        turn(1, 'Closing sentence that is also fairly long.'),
      ],
      { summaryChars: 200 },
    );
    expect(summary.text.length).toBeLessThanOrEqual(200);
    expect(summary.text).toContain('follow up');
    expect(summary.text.indexOf('Opening')).toBe(0);
    expect(summary.text.endsWith('Closing sentence that is also fairly long.')).toBe(true);
  });

  it('splits the budget between the two ends with an ellipsis when they cannot both fit', () => {
    const summary = summarizeSession(
      [
        turn(0, 'a very long opening sentence that goes on and on and on'),
        turn(1, 'a very long closing sentence that also goes on and on and on'),
      ],
      { summaryChars: 40 },
    );
    expect(summary.text.length).toBeLessThanOrEqual(40);
    expect(summary.text).toContain(' … ');
    expect(summary.text.startsWith('a very long opening')).toBe(true);
    expect(summary.text.endsWith('on and on and on')).toBe(true);
  });

  it('clips the opening alone when no closing distinct sentence exists', () => {
    const summary = summarizeSession([turn(0, 'one very long sentence without an end marker')], {
      summaryChars: 12,
    });
    expect(summary.text).toBe('one very lon');
    expect(summary.text.length).toBeLessThanOrEqual(12);
  });

  it('falls back to clipping the opening when the ellipsis does not fit', () => {
    const summary = summarizeSession([turn(0, 'abcdefghij'), turn(1, 'klmnopqrst')], {
      summaryChars: 2,
    });
    expect(summary.text).toBe('ab');
  });

  it('defaults a non-positive or non-finite budget to the default length', () => {
    expect(DEFAULT_SUMMARY_CHARS).toBe(1200);
    const turns = [turn(0, 'short text')];
    const zero = summarizeSession(turns, { summaryChars: 0 });
    const negative = summarizeSession(turns, { summaryChars: -5 });
    const nan = summarizeSession(turns, { summaryChars: Number.NaN });
    const infinite = summarizeSession(turns, { summaryChars: Number.POSITIVE_INFINITY });
    const none = summarizeSession(turns);
    expect(zero).toEqual(none);
    expect(negative).toEqual(none);
    expect(nan).toEqual(none);
    expect(infinite).toEqual(none);
  });

  it('floors a fractional budget', () => {
    const summary = summarizeSession([turn(0, 'abcdefghij')], { summaryChars: 4.9 });
    expect(summary.text).toBe('abcd');
  });

  it('normalises whitespace in the text it emits', () => {
    const summary = summarizeSession([turn(0, '  spaced\tout   words  ')], { summaryChars: 100 });
    expect(summary.text).toBe('spaced out words');
  });

  it('returns an empty text when every turn carries only whitespace', () => {
    const summary = summarizeSession([turn(0, '   \n\t '), turn(1, '  ')], { summaryChars: 100 });
    expect(summary.text).toBe('');
    expect(summary.turns).toBe(2);
    expect(summary.lastOrdinal).toBe(1);
  });

  it('skips a promise sentence that repeats an end or another turn, and one that cannot fit', () => {
    const opening = summarizeSession(
      [turn(0, 'I will call you later.'), turn(1, 'Remember to file the tax.'), turn(2, 'Done.')],
      { summaryChars: 40 },
    );
    expect(opening.text).toBe('I will call you later. | Done.');
    expect(opening.text.length).toBeLessThanOrEqual(40);

    const closing = summarizeSession(
      [turn(0, 'Open.'), turn(1, 'Remember to renew the lease. We will finish the report.')],
      { summaryChars: 50 },
    );
    expect(closing.text).toBe('Open. | We will finish the report.');
    expect(closing.text.length).toBeLessThanOrEqual(50);

    const repeated = summarizeSession(
      [
        turn(0, 'Opening. Remember to call the bank.'),
        turn(1, 'Middle. Remember to call the bank.'),
        turn(2, 'Closing.'),
      ],
      { summaryChars: 200 },
    );
    expect(repeated.text.split('Remember to call the bank.').length - 1).toBe(1);
  });

  it('fills the middle with the promises that fit and skips the ones that do not', () => {
    const opening = `${'a'.repeat(60)}.`;
    const small = 'Remember to call.';
    const big = `Remember to ${'z'.repeat(120)}.`;
    const closing = `${'b'.repeat(60)}.`;
    const summary = summarizeSession(
      [turn(0, `${opening} ${small}`), turn(1, `${big} ${closing}`)],
      { summaryChars: 150 },
    );
    expect(summary.text).toBe(`${opening} | ${small} | ${closing}`);
    expect(summary.text.length).toBeLessThanOrEqual(150);
  });

  it('tracks the earliest timestamp even when the first ordinal is not the earliest', () => {
    const summary = summarizeSession([
      { ordinal: 0, role: 'user', text: 'first by ordinal', at: 900 },
      { ordinal: 1, role: 'user', text: 'earlier clock', at: 200 },
    ]);
    expect(summary.startedAt).toBe(200);
    expect(summary.updatedAt).toBe(900);
  });
});
