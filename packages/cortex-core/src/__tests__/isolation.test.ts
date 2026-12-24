/**
 * The isolation contract: validation is fail-closed, legacy rows are closed unless opted in, and the
 * SQL predicate binds every value.
 *
 * The property the tests exist for is not "a matching row matches". It is that each way of getting
 * isolation wrong — an empty field, an empty filter, a row from another scope, a row older than
 * scopes — lands on refusal by default. The SQL test asserts structure and parameters because a
 * clause that interpolated a scope id would still pass a naive round-trip.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  IsolationError,
  assertIsolation,
  buildIsolationWhere,
  rowMatchesIsolation,
  type IsolationContext,
  type IsolationFilter,
} from '../protocol/isolation.js';

const FULL: IsolationContext = {
  teamId: 'team-1',
  userId: 'user-1',
  agentId: 'agent-1',
  sessionId: 'session-1',
  taskId: 'task-1',
};

const MINIMAL: IsolationContext = {
  userId: 'user-1',
  agentId: 'agent-1',
  sessionId: 'session-1',
};

describe('assertIsolation', () => {
  it('returns a frozen, trimmed copy of a full scope', () => {
    const scope = assertIsolation({
      teamId: ' team-1 ',
      userId: ' user-1 ',
      agentId: 'agent-1',
      sessionId: 'session-1',
      taskId: ' task-1 ',
    });
    expect(scope).toEqual(FULL);
    expect(Object.isFrozen(scope)).toBe(true);
  });

  it('accepts a scope without the optional dimensions', () => {
    expect(assertIsolation(MINIMAL)).toEqual(MINIMAL);
  });

  it.each(['userId', 'agentId', 'sessionId'] as const)('rejects a missing required %s', (field) => {
    const scope: Record<string, unknown> = { ...MINIMAL };
    delete scope[field];
    expect(() => assertIsolation(scope as unknown as IsolationContext)).toThrow(IsolationError);
    try {
      assertIsolation(scope as unknown as IsolationContext);
    } catch (error) {
      expect((error as IsolationError).field).toBe(field);
    }
  });

  it('rejects an empty, whitespace-only or non-string field', () => {
    expect(() => assertIsolation({ ...MINIMAL, userId: ' ' })).toThrow(/userId/);
    expect(() => assertIsolation({ ...MINIMAL, teamId: '' })).toThrow(/teamId/);
    expect(() => assertIsolation({ ...MINIMAL, taskId: 7 as unknown as string })).toThrow(
      IsolationError,
    );
  });
});

describe('rowMatchesIsolation', () => {
  it('matches when every named dimension equals the row scope', () => {
    expect(rowMatchesIsolation(FULL, { teamId: 'team-1' })).toBe(true);
    expect(rowMatchesIsolation(FULL, { userId: 'user-1', sessionId: 'session-1' })).toBe(true);
    expect(rowMatchesIsolation(FULL, { teamId: ' team-1 ' })).toBe(true);
  });

  it('refuses any row whose named dimension differs', () => {
    expect(rowMatchesIsolation(FULL, { teamId: 'team-2' })).toBe(false);
    expect(rowMatchesIsolation(FULL, { userId: 'user-2' })).toBe(false);
    expect(rowMatchesIsolation(FULL, { agentId: 'agent-2' })).toBe(false);
    expect(rowMatchesIsolation(FULL, { sessionId: 'session-2' })).toBe(false);
    expect(rowMatchesIsolation(FULL, { taskId: 'task-2' })).toBe(false);
  });

  it('refuses when the filter names a dimension the row scope does not carry', () => {
    expect(rowMatchesIsolation(MINIMAL, { teamId: 'team-1' })).toBe(false);
  });

  it('treats a scope-less row as legacy and hides it by default', () => {
    expect(rowMatchesIsolation(null, { userId: 'user-1' })).toBe(false);
    expect(rowMatchesIsolation(undefined, { userId: 'user-1' })).toBe(false);
    expect(rowMatchesIsolation(null, { userId: 'user-1' }, {})).toBe(false);
  });

  it('admits a legacy row only when the caller opts in', () => {
    expect(rowMatchesIsolation(null, { userId: 'user-1' }, { includeLegacy: true })).toBe(true);
    expect(rowMatchesIsolation(undefined, { userId: 'user-1' }, { includeLegacy: true })).toBe(
      true,
    );
  });

  it('refuses an empty filter rather than treating it as "all rows"', () => {
    expect(() => rowMatchesIsolation(FULL, {})).toThrow(IsolationError);
    expect(() => rowMatchesIsolation(FULL, { userId: ' ' })).toThrow(IsolationError);
  });

  it('never admits a row from another scope, across generated scopes and filters', () => {
    const token = fc.string({ minLength: 1, maxLength: 8 }).filter((value) => value.trim() !== '');
    const context = fc.record({
      teamId: token,
      userId: token,
      agentId: token,
      sessionId: token,
      taskId: token,
    });
    const subset = fc.record({
      teamId: fc.option(token, { nil: undefined }),
      userId: fc.option(token, { nil: undefined }),
      agentId: fc.option(token, { nil: undefined }),
      sessionId: fc.option(token, { nil: undefined }),
      taskId: fc.option(token, { nil: undefined }),
    });
    fc.assert(
      fc.property(context, subset, (scope, raw) => {
        const filter: IsolationFilter = Object.fromEntries(
          Object.entries(raw).filter(([, value]) => value !== undefined),
        );
        if (Object.keys(filter).length === 0) return true;
        const expected = Object.entries(filter).every(
          ([field, value]) => (scope as Record<string, string>)[field] === value,
        );
        return rowMatchesIsolation(scope, filter) === expected;
      }),
      { numRuns: 100 },
    );
  });
});

describe('buildIsolationWhere', () => {
  it('binds every value and names every column from the shared map', () => {
    const where = buildIsolationWhere({ teamId: 'team-1', userId: 'user-1' });
    expect(where.clause).toBe('scope_user IS NOT NULL AND scope_team = ? AND scope_user = ?');
    expect(where.params).toEqual(['team-1', 'user-1']);
    expect(where.clause).not.toContain('team-1');
  });

  it('uses the column names the storage backends write', () => {
    const where = buildIsolationWhere({
      teamId: 't',
      userId: 'u',
      agentId: 'a',
      sessionId: 's',
      taskId: 'k',
    });
    for (const column of [
      'scope_team',
      'scope_user',
      'scope_agent',
      'scope_session',
      'scope_task',
    ]) {
      expect(where.clause).toContain(`${column} = ?`);
    }
    expect(where.params).toEqual(['t', 'u', 'a', 's', 'k']);
  });

  it('excludes legacy rows by default and admits them explicitly', () => {
    expect(buildIsolationWhere({ userId: 'u' }).clause).toBe(
      'scope_user IS NOT NULL AND scope_user = ?',
    );
    expect(buildIsolationWhere({ userId: 'u' }, { includeLegacy: true }).clause).toBe(
      '(scope_user IS NULL OR (scope_user = ?))',
    );
  });

  it('refuses an empty or invalid filter', () => {
    expect(() => buildIsolationWhere({})).toThrow(IsolationError);
    expect(() => buildIsolationWhere({ teamId: '' })).toThrow(IsolationError);
  });
});
