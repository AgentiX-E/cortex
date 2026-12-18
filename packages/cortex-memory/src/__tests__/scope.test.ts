/**
 * Scope and host policy enforcement, evaluated before ranking.
 *
 * Every refusal path is asserted to cost nothing and to name its reason: a missing scope is `out-of-scope`,
 * a policy that admits nothing is `policy-denied`, a shared reader never sees a private row, and a policy
 * that tries to put a private row into a shared scope is a hard error rather than a quiet pass.
 */
import { describe, expect, it } from 'vitest';

import {
  ScopeError,
  applyScope,
  validScope,
  type PolicyPort,
  type ScopeCandidate,
  type QaScope,
} from '../scope.js';

const ROWS: readonly ScopeCandidate[] = [
  { id: 's1/00', sessionId: 's1', ordinal: 0, text: 'private note', at: 1 },
  { id: 's1/01', sessionId: 's1', ordinal: 1, text: 'public note', at: 2 },
];

describe('validScope', () => {
  it('accepts the two visibilities and optional non-empty tenants', () => {
    expect(validScope({ visibility: 'private' })).toBe(true);
    expect(validScope({ visibility: 'shared', tenant: 'acme', purpose: 'qa' })).toBe(true);
  });

  it('refuses missing, malformed and empty-tenant scopes', () => {
    expect(validScope(undefined)).toBe(false);
    expect(validScope(null)).toBe(false);
    expect(validScope([])).toBe(false);
    expect(validScope('shared')).toBe(false);
    expect(validScope({})).toBe(false);
    expect(validScope({ visibility: 'team' })).toBe(false);
    expect(validScope({ visibility: 'shared', tenant: '   ' })).toBe(false);
    expect(validScope({ visibility: 'shared', tenant: 7 })).toBe(false);
  });
});

describe('applyScope', () => {
  it('fails closed before reading rows when the scope is absent or invalid', () => {
    expect(applyScope(ROWS, undefined)).toEqual({
      ok: false,
      refusal: 'out-of-scope',
      detail: expect.stringContaining('a read needs a scope'),
    });
    expect(applyScope(ROWS, { visibility: 'nope' }).ok).toBe(false);
  });

  it('admits nothing and refuses nothing for an empty candidate set under a valid scope', () => {
    expect(applyScope([], { visibility: 'private' })).toEqual({
      ok: true,
      admitted: [],
      denied: 0,
    });
  });

  it('treats absent visibility as private and admits every row in a private scope', () => {
    const result = applyScope(ROWS, { visibility: 'private' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.admitted.map((row) => row.id)).toEqual(['s1/00', 's1/01']);
    expect(result.admitted.every((row) => row.visibility === 'private')).toBe(true);
    expect(result.denied).toBe(0);
  });

  it('filters private rows out of a shared scope with no policy port', () => {
    const result = applyScope(
      ROWS,
      { visibility: 'shared' },
      {
        visibilityOf: (row) => (row.id === 's1/01' ? 'shared' : 'private'),
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.admitted.map((row) => row.id)).toEqual(['s1/01']);
    expect(result.denied).toBe(1);
  });

  it('refuses with policy-denied when the shared boundary leaves nothing', () => {
    const result = applyScope(ROWS, { visibility: 'shared' });
    expect(result).toEqual({
      ok: false,
      refusal: 'policy-denied',
      detail: 'the policy port denied all 2 row(s) for this scope',
    });
  });

  it('honours the host policy for every verdict', () => {
    const verdicts = new Map<string, 'allow' | 'deny' | 'out-of-scope'>([
      ['s1/00', 'deny'],
      ['s1/01', 'allow'],
    ]);
    const policy: PolicyPort = {
      read: (row, scope: QaScope) => {
        expect(scope.visibility).toBe('private');
        return verdicts.get(row.id) ?? 'deny';
      },
    };
    const result = applyScope(
      ROWS,
      { visibility: 'private', subject: { role: ['reader'] } },
      { policy },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.admitted.map((row) => row.id)).toEqual(['s1/01']);
    expect(result.denied).toBe(1);
  });

  it('returns out-of-scope when the port excludes any rows and admits none', () => {
    const policy: PolicyPort = { read: () => 'out-of-scope' };
    const result = applyScope(ROWS, { visibility: 'private' }, { policy });
    expect(result).toEqual({
      ok: false,
      refusal: 'out-of-scope',
      detail: 'the policy port placed 2 row(s) outside this scope and admitted none',
    });
  });

  it('counts denied and out-of-scope rows together when some rows are admitted', () => {
    const policy: PolicyPort = {
      read: (row) => (row.id === 's1/00' ? 'out-of-scope' : row.id === 's1/01' ? 'allow' : 'deny'),
    };
    const result = applyScope(
      [...ROWS, { id: 's1/02', sessionId: 's1', ordinal: 2, text: 'third', at: 3 }],
      { visibility: 'private' },
      { policy },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.admitted.map((row) => row.id)).toEqual(['s1/01']);
    expect(result.denied).toBe(2);
  });

  it('throws ScopeError when a policy admits a private row into a shared scope', () => {
    const policy: PolicyPort = { read: () => 'allow' };
    expect(() =>
      applyScope(
        [ROWS[0] as ScopeCandidate],
        { visibility: 'shared' },
        { policy, visibilityOf: () => 'private' },
      ),
    ).toThrow(ScopeError);
    try {
      applyScope([ROWS[0] as ScopeCandidate], { visibility: 'shared' }, { policy });
    } catch (err) {
      expect(err).toBeInstanceOf(ScopeError);
      expect((err as ScopeError).code).toBe('scope-violation');
      expect((err as ScopeError).message).toContain('private row must never enter a shared prompt');
    }
  });
});
