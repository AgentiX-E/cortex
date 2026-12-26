import { describe, expect, it } from 'vitest';

import {
  APPROVAL_DECISIONS,
  APPROVAL_KIND,
  EMPTY_APPROVAL_STATE,
  applyApproval,
  signApproval,
  verifyApprovalToken,
  type ApprovalRequest,
  type ApprovalToken,
} from '../index.js';

const KEY = 'playground-test-key';
const HASH = 'a'.repeat(64);

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'approval-1',
    changeSetHash: HASH,
    actor: 'reviewer@example.com',
    at: '2026-12-26T10:00:00Z',
    reason: 'reviewed the certificate bindings',
    decision: 'approve',
    ...overrides,
  };
}

describe('signing an approval token', () => {
  it('seals a frozen, domain-tagged payload', () => {
    const token = signApproval(request(), KEY);
    expect(token.payload).toEqual({ kind: APPROVAL_KIND, ...request() });
    expect(Object.isFrozen(token)).toBe(true);
    expect(Object.isFrozen(token.payload)).toBe(true);
    expect(token.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(APPROVAL_DECISIONS).toEqual(['approve', 'deny']);
  });

  it('refuses a blank key before signing anything', () => {
    for (const key of ['', '   ']) {
      expect(() => signApproval(request(), key)).toThrow('key must be a non-blank string');
    }
  });

  it('refuses a request that is not an object', () => {
    expect(() => signApproval([], KEY)).toThrow('an approval request must be an object');
    expect(() => signApproval(null, KEY)).toThrow('an approval request must be an object');
  });

  it('reports every malformed field of a request in one message', () => {
    expect(() =>
      signApproval(
        {
          id: '',
          changeSetHash: 'abc',
          actor: 'a',
          at: ' ',
          reason: 'r',
          decision: 'maybe',
          extra: true,
          kind: 'approval',
        },
        KEY,
      ),
    ).toThrow(
      /unexpected field "extra".*missing-field at request\.id.*missing-field at request\.at.*changeSetHash must be 64 lowercase hex.*bad-decision at request\.decision/,
    );
    expect(() => signApproval({ ...request(), changeSetHash: 5 }, KEY)).toThrow(
      'changeSetHash must be 64 lowercase hex characters',
    );
    expect(() => signApproval({ ...request(), decision: 7 }, KEY)).toThrow(
      'bad-decision at request.decision: decision must be approve or deny',
    );
  });
});

describe('verifying an approval token', () => {
  it('accepts a freshly signed token and rebuilds the payload', () => {
    const token = signApproval(request(), KEY);
    const verified = verifyApprovalToken(token, KEY);
    expect(verified).toEqual({ ok: true, payload: token.payload });
  });

  it('refuses a token or payload that is not an object, and a payload of another kind', () => {
    expect(verifyApprovalToken(null, KEY)).toEqual({
      ok: false,
      problems: [{ kind: 'malformed', path: 'token', detail: 'a token must be an object' }],
    });
    expect(verifyApprovalToken({ payload: 'x', signature: 'y' }, KEY)).toEqual({
      ok: false,
      problems: [{ kind: 'malformed', path: 'token.payload', detail: 'payload must be an object' }],
    });
    expect(
      verifyApprovalToken({ payload: { kind: 'certification' }, signature: 'y' }, KEY),
    ).toEqual({
      ok: false,
      problems: [
        {
          kind: 'malformed',
          path: 'token.payload.kind',
          detail: 'a token payload must be kind "approval"',
        },
      ],
    });
  });

  it('refuses a missing or blank signature', () => {
    const token = signApproval(request(), KEY);
    expect(verifyApprovalToken({ payload: token.payload }, KEY)).toEqual({
      ok: false,
      problems: [
        {
          kind: 'bad-signature',
          path: 'token.signature',
          detail: 'signature must be a non-blank string',
        },
      ],
    });
    expect(verifyApprovalToken({ payload: token.payload, signature: '  ' }, KEY)).toEqual({
      ok: false,
      problems: [
        {
          kind: 'bad-signature',
          path: 'token.signature',
          detail: 'signature must be a non-blank string',
        },
      ],
    });
  });

  it('reports shape problems and a missing signature together, without checking the signature', () => {
    const token = signApproval(request(), KEY);
    const verified = verifyApprovalToken(
      { payload: { ...token.payload, reason: '', signature: undefined }, signature: '' },
      KEY,
    );
    expect(verified.ok).toBe(false);
    if (verified.ok) return;
    expect(verified.problems.map((problem) => problem.kind)).toEqual([
      'malformed',
      'missing-field',
      'bad-signature',
    ]);
  });

  it('refuses a tampered payload and a wrong key with the same named problem', () => {
    const token = signApproval(request(), KEY);
    const tampered: ApprovalToken = {
      payload: { ...token.payload, reason: 'rewritten' },
      signature: token.signature,
    };
    expect(verifyApprovalToken(tampered, KEY)).toEqual({
      ok: false,
      problems: [
        {
          kind: 'bad-signature',
          path: 'token.signature',
          detail: 'signature does not verify with this key',
        },
      ],
    });
    expect(verifyApprovalToken(token, 'another-key')).toEqual({
      ok: false,
      problems: [
        {
          kind: 'bad-signature',
          path: 'token.signature',
          detail: 'signature does not verify with this key',
        },
      ],
    });
  });

  it('skips the signature check when the payload has shape problems even with a signature present', () => {
    const token = signApproval(request(), KEY);
    const broken = { payload: { ...token.payload, decision: 'maybe' }, signature: token.signature };
    const verified = verifyApprovalToken(broken, 'wrong-key');
    expect(verified.ok).toBe(false);
    if (verified.ok) return;
    expect(verified.problems.map((problem) => problem.kind)).toEqual(['bad-decision']);
  });
});

describe('applying an approval idempotently', () => {
  it('applies a fresh token to an empty state and returns a new frozen state', () => {
    const token = signApproval(request(), KEY);
    const outcome = applyApproval(EMPTY_APPROVAL_STATE, token, KEY);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.replay).toBe(false);
    expect(outcome.decision).toBe('approve');
    expect(outcome.state.applied).toHaveLength(1);
    expect(Object.isFrozen(outcome.state)).toBe(true);
    expect(Object.isFrozen(outcome.state.applied)).toBe(true);
    expect(EMPTY_APPROVAL_STATE.applied).toHaveLength(0);
  });

  it('treats a replayed token as a no-op returning the very same state', () => {
    const token = signApproval(request(), KEY);
    const first = applyApproval(EMPTY_APPROVAL_STATE, token, KEY);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const again = applyApproval(first.state, token, KEY);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.replay).toBe(true);
    expect(again.state).toBe(first.state);
    expect(again.decision).toBe('approve');
  });

  it('treats an independently re-sealed token with the same fields as a replay', () => {
    const first = applyApproval(EMPTY_APPROVAL_STATE, signApproval(request(), KEY), KEY);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = applyApproval(first.state, signApproval(request(), KEY), KEY);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.replay).toBe(true);
    expect(second.state).toBe(first.state);
  });

  it('refuses a second payload that claims an already-recorded approval id', () => {
    const first = applyApproval(EMPTY_APPROVAL_STATE, signApproval(request(), KEY), KEY);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const conflicting = signApproval(request({ decision: 'deny', reason: 'changed my mind' }), KEY);
    const second = applyApproval(first.state, conflicting, KEY);
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.problems).toEqual([
      {
        kind: 'conflict',
        path: 'token.payload.id',
        detail: 'approval "approval-1" is already recorded with a different payload',
      },
    ]);
  });

  it('returns the verification problems when the token does not verify', () => {
    const outcome = applyApproval(EMPTY_APPROVAL_STATE, signApproval(request(), KEY), 'wrong-key');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems[0]?.kind).toBe('bad-signature');
  });

  it('records a deny decision as a deny record', () => {
    const outcome = applyApproval(
      EMPTY_APPROVAL_STATE,
      signApproval(request({ id: 'approval-2', decision: 'deny' }), KEY),
      KEY,
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.decision).toBe('deny');
    expect(outcome.state.applied[0]?.decision).toBe('deny');
  });
});
