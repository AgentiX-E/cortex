import { describe, expect, it } from 'vitest';
import { scopeDegrade, scopeFilter } from '../session/session-scope.js';
import { SessionScopeError } from '../session/types.js';

describe('session scope', () => {
  it('never degrades the session scope', () => {
    expect(scopeDegrade('session', undefined, undefined)).toBe(false);
    expect(scopeFilter('session', 'user-a', 'device-1')).toEqual({
      scope: 'session',
      degraded: false,
    });
    expect(scopeFilter('session', undefined, undefined)).toEqual({
      scope: 'session',
      degraded: false,
    });
  });

  it('keeps cross-session and all when owner and device are both present', () => {
    expect(scopeFilter('cross-session', 'user-a', 'device-1')).toEqual({
      scope: 'cross-session',
      degraded: false,
    });
    expect(scopeFilter('all', 'user-a', 'device-1')).toEqual({ scope: 'all', degraded: false });
  });

  it('degrades cross-session to session when owner or device is missing or empty', () => {
    for (const [owner, deviceId] of [
      [undefined, 'device-1'],
      ['user-a', undefined],
      ['', 'device-1'],
      ['user-a', ''],
      [undefined, undefined],
    ] as const) {
      expect(scopeFilter('cross-session', owner, deviceId)).toEqual({
        scope: 'session',
        degraded: true,
      });
    }
  });

  it('degrades all to session when owner or device is missing', () => {
    expect(scopeFilter('all', 'user-a', undefined)).toEqual({ scope: 'session', degraded: true });
    expect(scopeFilter('all', undefined, 'device-1')).toEqual({ scope: 'session', degraded: true });
    expect(scopeDegrade('all', '', 'device-1')).toBe(true);
  });

  it('refuses a scope name outside the closed set', () => {
    expect(() => scopeDegrade('other' as never, 'user-a', 'device-1')).toThrow(SessionScopeError);
    expect(() => scopeFilter('other' as never, 'user-a', 'device-1')).toThrow(
      /unknown session scope "other"/,
    );
  });
});
