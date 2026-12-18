/**
 * The shared capability-to-route dispatch table.
 *
 * The ordering is the contract: `ABS` outranks `single-session-assistant`, a capability outranks a question
 * type, and the preference row is last. A test that only checked "MR -> multi-session" would pass on a table
 * whose rows were reordered, so every precedence pair is asserted explicitly.
 */
import { describe, expect, it } from 'vitest';

import {
  ANSWER_DISPATCH,
  FLAT_ANSWER_ROUTE,
  answerRouteFor,
} from '../protocol/capability-route.js';

describe('capability-route dispatch', () => {
  it('names the six selective rows in precedence order and falls back to flat', () => {
    expect(ANSWER_DISPATCH.map((row) => `${row.field}:${row.value}->${row.route}`)).toEqual([
      'capability:MR->multi-session',
      'capability:TR->temporal',
      'capability:ABS->abstention',
      'questionType:single-session-assistant->assistant',
      'questionType:knowledge-update->knowledge-update',
      'questionType:single-session-preference->preference',
    ]);
    expect(FLAT_ANSWER_ROUTE).toBe('flat');
    expect(Object.isFrozen(ANSWER_DISPATCH)).toBe(true);
    expect(ANSWER_DISPATCH.every((row) => Object.isFrozen(row))).toBe(true);
  });

  it('resolves each row and the fallback', () => {
    expect(answerRouteFor({ capability: 'MR' })).toBe('multi-session');
    expect(answerRouteFor({ capability: 'TR' })).toBe('temporal');
    expect(answerRouteFor({ capability: 'ABS' })).toBe('abstention');
    expect(answerRouteFor({ questionType: 'single-session-assistant' })).toBe('assistant');
    expect(answerRouteFor({ questionType: 'knowledge-update' })).toBe('knowledge-update');
    expect(answerRouteFor({ questionType: 'single-session-preference' })).toBe('preference');
    expect(answerRouteFor({ capability: 'IE' })).toBe('flat');
    expect(answerRouteFor({})).toBe('flat');
    expect(answerRouteFor({ capability: 'NEW', questionType: 'new-type' })).toBe('flat');
  });

  it('keeps capability rows ahead of question-type rows', () => {
    expect(answerRouteFor({ capability: 'ABS', questionType: 'single-session-assistant' })).toBe(
      'abstention',
    );
    expect(answerRouteFor({ capability: 'MR', questionType: 'knowledge-update' })).toBe(
      'multi-session',
    );
    expect(answerRouteFor({ capability: 'TR', questionType: 'single-session-preference' })).toBe(
      'temporal',
    );
  });

  it('keeps preference last among the question-type rows', () => {
    expect(answerRouteFor({ questionType: 'single-session-assistant' })).toBe('assistant');
    expect(answerRouteFor({ questionType: 'knowledge-update' })).toBe('knowledge-update');
    expect(answerRouteFor({ questionType: 'single-session-preference' })).toBe('preference');
  });
});
