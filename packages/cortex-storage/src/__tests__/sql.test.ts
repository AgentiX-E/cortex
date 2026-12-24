/**
 * The SQL vocabulary: statements, the two helpers whose order matters, and the prefix predicate.
 *
 * These are unit tests of pure functions, and they exist because every one of the behaviours below
 * was a *decision* rather than a transcription. A prefix filter implemented with `LIKE` passes
 * every test written from the outside, so the test has to be written from the side: a prefix
 * containing `_`, a prefix that differs only in case.
 */
import { describe, expect, it } from 'vitest';
import {
  KV_PUT,
  kvPutParams,
  kvQuery,
  matchesAllTags,
  parseTags,
  selectPage,
  type KvRow,
} from '../storage/sql.js';

describe('kvPutParams', () => {
  it('stores the tags as JSON and no expiry when no options are given', () => {
    expect(kvPutParams('t', 'k', { a: 1 }, undefined, 1_000)).toEqual([
      't',
      'k',
      '{"a":1}',
      '[]',
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('turns a ttl into an absolute deadline from the supplied clock', () => {
    // The clock is a parameter so this assertion is arithmetic rather than a race with a timer.
    expect(kvPutParams('t', 'k', 1, { ttlMs: 500 }, 1_000)[4]).toBe(1_500);
  });

  it('keeps a zero ttl, which expires immediately rather than meaning "no expiry"', () => {
    // `ttlMs: 0` is the value a caller reaches for when it wants the row gone by the time the call
    // returns. Treating falsy as absent would silently make it permanent.
    expect(kvPutParams('t', 'k', 1, { ttlMs: 0 }, 1_000)[4]).toBe(1_000);
  });

  it('serialises the tag list', () => {
    expect(kvPutParams('t', 'k', 1, { tags: ['x', 'y'] }, 0)[3]).toBe('["x","y"]');
  });

  it('names both conflict columns, because a single-column target throws on rewrite', () => {
    expect(KV_PUT).toContain('ON CONFLICT(table_name, key)');
  });
});

describe('kvPutParams: isolation scope columns', () => {
  it('writes the five scope columns from the validated scope', () => {
    const params = kvPutParams(
      't',
      'k',
      1,
      {
        scope: {
          teamId: 'team-1',
          userId: 'user-1',
          agentId: 'agent-1',
          sessionId: 'session-1',
          taskId: 'task-1',
        },
      },
      0,
    );
    expect(params.slice(5)).toEqual(['team-1', 'user-1', 'agent-1', 'session-1', 'task-1']);
  });

  it('leaves optional scope columns null when the scope omits them', () => {
    const params = kvPutParams(
      't',
      'k',
      1,
      { scope: { userId: 'u', agentId: 'a', sessionId: 's' } },
      0,
    );
    expect(params.slice(5)).toEqual([null, 'u', 'a', 's', null]);
  });

  it('refuses an invalid scope at write time', () => {
    expect(() =>
      kvPutParams('t', 'k', 1, { scope: { userId: ' ', agentId: 'a', sessionId: 's' } }, 0),
    ).toThrow(/userId/);
  });
});

describe('kvQuery', () => {
  it('binds the table and nothing else when there is no prefix', () => {
    expect(kvQuery('facts', {})).toEqual({
      sql:
        'SELECT value, tags, scope_team, scope_user, scope_agent, scope_session, scope_task ' +
        'FROM kv WHERE table_name = ?',
      params: ['facts'],
    });
  });

  it('adds length and value for a prefix, never making the prefix a pattern', () => {
    const { sql, params } = kvQuery('facts', { keyPrefix: 'a_b' });
    expect(sql).toContain('substr(key, 1, ?) = ?');
    expect(sql).not.toContain('LIKE');
    expect(params).toEqual(['facts', 3, 'a_b']);
  });

  it('ignores an empty prefix rather than matching everything explicitly', () => {
    expect(kvQuery('facts', { keyPrefix: '' }).sql).not.toContain('substr');
  });
});

describe('kvQuery: isolation pushdown', () => {
  it('appends the isolation predicate and its bound values after the prefix', () => {
    const { sql, params } = kvQuery('facts', {
      keyPrefix: 'turn:',
      isolation: { teamId: 'team-1', userId: 'user-1' },
    });
    expect(sql).toContain('(scope_user IS NOT NULL AND scope_team = ? AND scope_user = ?)');
    expect(params).toEqual(['facts', 5, 'turn:', 'team-1', 'user-1']);
  });

  it('excludes legacy rows by default and admits them only when asked', () => {
    const strict = kvQuery('facts', { isolation: { userId: 'u' } });
    expect(strict.sql).toContain('(scope_user IS NOT NULL AND scope_user = ?)');
    const lenient = kvQuery('facts', { isolation: { userId: 'u' }, includeLegacy: true });
    expect(lenient.sql).toContain('(scope_user IS NULL OR (scope_user = ?))');
  });

  it('does not interpolate a scope value into the SQL text', () => {
    const { sql } = kvQuery('facts', { isolation: { userId: "u' OR 1=1 --" } });
    expect(sql).not.toContain('OR 1=1');
  });
});

describe('matchesAllTags', () => {
  it('treats an absent filter as no filter', () => {
    expect(matchesAllTags(['a'], undefined)).toBe(true);
    expect(matchesAllTags(['a'], [])).toBe(true);
  });

  it('requires every requested tag', () => {
    expect(matchesAllTags(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(matchesAllTags(['a'], ['a', 'b'])).toBe(false);
  });
});

describe('selectPage', () => {
  const rows: KvRow[] = [
    { value: '{"n":1}', tags: '["a"]' },
    { value: '{"n":2}', tags: '["b"]' },
    { value: '{"n":3}', tags: '["a"]' },
    { value: '{"n":4}', tags: '["a","b"]' },
  ];

  it('filters on tags before paginating', () => {
    // The assertion that distinguishes the two orders. Filtered first, the `["a"]` rows are 1, 3, 4
    // and `limit: 2, offset: 1` is [3, 4]. Paged first, the window would be rows 2, 3 and the
    // answer would be [3] -- fewer rows than asked for, and wrong.
    expect(selectPage<{ n: number }>(rows, { tags: ['a'], limit: 2, offset: 1 })).toEqual([
      { n: 3 },
      { n: 4 },
    ]);
  });

  it('returns everything when the predicate is empty', () => {
    expect(selectPage<{ n: number }>(rows, {})).toHaveLength(4);
  });

  it('treats a limit of zero as zero rows and not as "unlimited"', () => {
    expect(selectPage(rows, { limit: 0 })).toEqual([]);
  });

  it('returns an empty page past the end', () => {
    expect(selectPage(rows, { offset: 99 })).toEqual([]);
  });
});

describe('selectPage: isolation filtering', () => {
  const scoped: KvRow[] = [
    {
      value: '{"n":1}',
      tags: '[]',
      scope_team: 't1',
      scope_user: 'u1',
      scope_agent: 'a1',
      scope_session: 's1',
      scope_task: null,
    },
    {
      value: '{"n":2}',
      tags: '[]',
      scope_team: 't1',
      scope_user: 'u2',
      scope_agent: 'a2',
      scope_session: 's2',
      scope_task: null,
    },
    { value: '{"n":3}', tags: '[]' },
  ];

  it('returns only rows whose scope matches', () => {
    expect(selectPage(scoped, { isolation: { teamId: 't1', userId: 'u1' } })).toEqual([{ n: 1 }]);
    expect(selectPage(scoped, { isolation: { teamId: 't1' } })).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('hides scope-less legacy rows by default and includes them on request', () => {
    expect(selectPage(scoped, { isolation: { teamId: 't1' } })).toHaveLength(2);
    expect(selectPage(scoped, { isolation: { teamId: 't1' }, includeLegacy: true })).toEqual([
      { n: 1 },
      { n: 2 },
      { n: 3 },
    ]);
  });

  it('filters before paginating, so the page holds matching rows only', () => {
    expect(selectPage(scoped, { isolation: { teamId: 't1' }, limit: 1, offset: 1 })).toEqual([
      { n: 2 },
    ]);
  });

  it('refuses an empty isolation filter', () => {
    expect(() => selectPage(scoped, { isolation: {} })).toThrow(/isolation/);
  });

  it('reads the task column and treats missing agent/session columns as empty', () => {
    const partial: KvRow[] = [
      {
        value: '{"n":9}',
        tags: '[]',
        scope_team: null,
        scope_user: 'u9',
        scope_agent: null,
        scope_session: null,
        scope_task: 't9',
      },
    ];
    expect(selectPage(partial, { isolation: { taskId: 't9' } })).toEqual([{ n: 9 }]);
    expect(selectPage(partial, { isolation: { agentId: 'a1' } })).toEqual([]);
  });
});

describe('parseTags', () => {
  it('reads a stored tag array', () => {
    expect(parseTags('["a","b"]')).toEqual(['a', 'b']);
  });

  it('refuses a payload that is not an array', () => {
    expect(() => parseTags('{"a":1}')).toThrow(TypeError);
  });

  it('refuses an array holding something other than strings', () => {
    // Otherwise a numeric tag would be compared against a string filter and simply never match,
    // which is a row the tag index cannot find rather than a corrupt row being reported.
    expect(() => parseTags('[1,2]')).toThrow(TypeError);
  });
});
