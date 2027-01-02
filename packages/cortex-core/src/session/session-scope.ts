/**
 * Scope resolution for the session continuity profile.
 *
 * ## Degrading is a value, refusing is an error
 *
 * A cross-session read must match both `owner` and `deviceId`: without them it is not a
 * cross-session read, it is a read of whatever the store happens to hold. That situation is not an
 * error (the caller may be a browser tab with no owner yet), so it degrades to the current session
 * and says so — `degraded: true` travels with the result. A scope name that is not one of the three
 * closed values is a programming error and raises `SessionScopeError`.
 */

import { SESSION_SCOPES, SessionScopeError, type SessionScope } from './types.js';

/** The effective scope and whether it had to be narrowed. */
export type ScopeResolution = {
  readonly scope: SessionScope;
  readonly degraded: boolean;
};

function blank(value: string | undefined): boolean {
  return value === undefined || value === '';
}

function assertScope(scope: SessionScope): void {
  if (!SESSION_SCOPES.includes(scope)) {
    throw new SessionScopeError(`unknown session scope "${String(scope)}"`);
  }
}

/**
 * Whether the asked scope has to be narrowed to `session`: any scope that includes another
 * session's evidence needs both `owner` and `deviceId`, and without either it does not have them.
 */
export function scopeDegrade(
  scope: SessionScope,
  owner: string | undefined,
  deviceId: string | undefined,
): boolean {
  assertScope(scope);
  if (scope === 'session') return false;
  return blank(owner) || blank(deviceId);
}

/** The effective scope and the degradation flag together. */
export function scopeFilter(
  scope: SessionScope,
  owner: string | undefined,
  deviceId: string | undefined,
): ScopeResolution {
  const degraded = scopeDegrade(scope, owner, deviceId);
  return { scope: degraded ? 'session' : scope, degraded };
}
