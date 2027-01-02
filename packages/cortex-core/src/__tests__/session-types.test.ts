import { describe, expect, it } from 'vitest';
import {
  ENVIRONMENT_KEY_PATTERN,
  SESSION_SCOPES,
  SESSION_SUMMARY_SCHEMA,
  SKILL_PROVENANCE_KINDS,
  SKILL_PROVENANCE_SCHEMA,
  SessionScopeError,
  isEnvironmentKey,
  isSessionScope,
  normalizeSessionId,
} from '../index.js';

describe('session types', () => {
  it('closes the scope set and recognises each member', () => {
    expect([...SESSION_SCOPES]).toEqual(['session', 'cross-session', 'all']);
    for (const scope of SESSION_SCOPES) expect(isSessionScope(scope)).toBe(true);
    expect(isSessionScope('other')).toBe(false);
    expect(isSessionScope(undefined)).toBe(false);
  });

  it('closes the provenance kind set', () => {
    expect([...SKILL_PROVENANCE_KINDS]).toEqual(['resource2skill', 'skill2skills', 'skillopt']);
    expect(Object.isFrozen(SKILL_PROVENANCE_KINDS)).toBe(true);
  });

  it('names the summary and provenance schemas', () => {
    expect(SESSION_SUMMARY_SCHEMA).toBe('cortex.session.summary/1');
    expect(SKILL_PROVENANCE_SCHEMA).toBe('cortex.skill.provenance/1');
    expect(ENVIRONMENT_KEY_PATTERN).toBe('^[0-9a-f]{64}$');
  });

  it('accepts only 64 lowercase hex characters as an environment key', () => {
    expect(isEnvironmentKey('a'.repeat(64))).toBe(true);
    expect(isEnvironmentKey('0123456789abcdef'.repeat(4))).toBe(true);
    expect(isEnvironmentKey('A'.repeat(64))).toBe(false);
    expect(isEnvironmentKey('g'.repeat(64))).toBe(false);
    expect(isEnvironmentKey('a'.repeat(63))).toBe(false);
    expect(isEnvironmentKey('a'.repeat(65))).toBe(false);
    expect(isEnvironmentKey('a'.repeat(63) + 'G')).toBe(false);
  });

  it('constructs a named scope error', () => {
    const error = new SessionScopeError('bad scope');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('SessionScopeError');
    expect(error.message).toBe('bad scope');
  });
});

describe('normalizeSessionId', () => {
  it('trims surrounding whitespace and accepts ordinary identifiers', () => {
    expect(normalizeSessionId('  s1  ')).toBe('s1');
    expect(normalizeSessionId('session-汇报-1')).toBe('session-汇报-1');
    expect(normalizeSessionId('user@localhost')).toBe('user@localhost');
    expect(normalizeSessionId('a@b@c')).toBe('a@b@c');
  });

  it('refuses a blank id', () => {
    expect(() => normalizeSessionId('')).toThrow(SessionScopeError);
    expect(() => normalizeSessionId('   ')).toThrow('session id must not be blank');
  });

  it('refuses an email-shaped id', () => {
    expect(() => normalizeSessionId('alice@example.com')).toThrow(
      'session id must not look like an email address',
    );
    expect(() => normalizeSessionId(' alice@example.com ')).toThrow(SessionScopeError);
  });

  it('refuses credential-shaped ids of every recognised family', () => {
    for (const value of [
      'ghp_abcdef',
      'github_pat_abcdef',
      'sk-abcdef',
      'pk_abcdef',
      'AKIA1234567890',
      'AIza1234567890',
      'xoxb-abc',
    ]) {
      expect(() => normalizeSessionId(value)).toThrow(SessionScopeError);
    }
    expect(() => normalizeSessionId('Bearer abc')).toThrow(SessionScopeError);
    expect(() => normalizeSessionId('key -----BEGIN RSA PRIVATE KEY-----')).toThrow(
      SessionScopeError,
    );
    expect(() => normalizeSessionId('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig')).toThrow(
      SessionScopeError,
    );
    expect(() => normalizeSessionId('a'.repeat(40))).toThrow(SessionScopeError);
    expect(() => normalizeSessionId('A'.repeat(64))).toThrow(SessionScopeError);
    expect(normalizeSessionId('eyJhbGciOiJIUzI1NiJ9')).toBe('eyJhbGciOiJIUzI1NiJ9');
  });
});
