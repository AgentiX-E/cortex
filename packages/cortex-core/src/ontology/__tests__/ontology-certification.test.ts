/**
 * The four-level certification ladder, driven exhaustively: every (level, action) pair, every
 * refusal reason, and the signed attestation that moves `verified` to `certified`.
 */

import { describe, expect, it } from 'vitest';

import {
  CERTIFICATION_ACTIONS,
  CERTIFICATION_LEVELS,
  CERTIFICATION_REFUSAL_MEANING,
  CERTIFICATION_TRANSITIONS,
  applyCertification,
  attestCertification,
  certificationPayload,
  startCertification,
  type CertificationAnchor,
  type CertificationGate,
  type CertificationRecord,
  type CertificationRequest,
} from '../certification.js';
import { verifyEvidence } from '../compliance.js';

const KEY = 'cert-key-1';
const HASH = 'a'.repeat(64);
const ANCHOR: CertificationAnchor = { sourceHash: HASH, span: '0:12' };
const GATES: readonly CertificationGate[] = [
  { name: 'consistency', ok: true },
  { name: 'shapes', ok: true },
];

/** A record that has been verified, which is where `certify` and `deprecate` start. */
function verifiedRecord(): CertificationRecord {
  const draft = startCertification({ id: 'claim-1', fingerprint: 'sha256:model' });
  const outcome = applyCertification(draft, {
    action: 'verify',
    actor: 'lambertyan',
    at: '2026-12-26T18:00:00+08:00',
    anchors: [ANCHOR],
  });
  if (!outcome.accepted) throw new Error('fixture failed to verify');
  return outcome.record;
}

/** Apply a request and fail loudly in the fixture if it was refused. */
function move(
  record: CertificationRecord,
  request: CertificationRequest,
  options: { readonly key?: string } = {},
): CertificationRecord {
  const outcome = applyCertification(record, request, options);
  if (!outcome.accepted) throw new Error(`move refused: ${outcome.decision.reason ?? ''}`);
  return outcome.record;
}

function certifyRequest(record: CertificationRecord, gates = GATES): CertificationRequest {
  return {
    action: 'certify',
    actor: 'lambertyan',
    at: '2026-12-26T18:05:00+08:00',
    gates,
    signature: attestCertification(record, gates, KEY),
  };
}

describe('the ladder is one table, declared rather than derived', () => {
  it('names every level and every action on every row, with no missing key', () => {
    expect(Object.keys(CERTIFICATION_TRANSITIONS).sort()).toEqual([...CERTIFICATION_LEVELS].sort());
    for (const level of CERTIFICATION_LEVELS) {
      expect(Object.keys(CERTIFICATION_TRANSITIONS[level]).sort(), level).toEqual(
        [...CERTIFICATION_ACTIONS].sort(),
      );
    }
    expect(CERTIFICATION_TRANSITIONS.draft).toEqual({
      verify: 'verified',
      certify: null,
      deprecate: null,
    });
    expect(CERTIFICATION_TRANSITIONS.verified).toEqual({
      verify: null,
      certify: 'certified',
      deprecate: 'deprecated',
    });
    expect(CERTIFICATION_TRANSITIONS.certified).toEqual({
      verify: null,
      certify: null,
      deprecate: 'deprecated',
    });
    expect(CERTIFICATION_TRANSITIONS.deprecated).toEqual({
      verify: null,
      certify: null,
      deprecate: null,
    });
  });

  it('explains every refusal in one sentence, so no reason is a bare code', () => {
    const reasons: readonly string[] = [
      'undefined-transition',
      'terminal-deprecated',
      'no-actor',
      'missing-anchor',
      'malformed-anchor',
      'gates-open',
      'unsigned',
      'no-key',
      'signature-invalid',
      'empty-reason',
    ];
    for (const reason of reasons) {
      const sentence =
        CERTIFICATION_REFUSAL_MEANING[reason as keyof typeof CERTIFICATION_REFUSAL_MEANING];
      expect(typeof sentence, reason).toBe('string');
      expect(sentence.trim().length, reason).toBeGreaterThan(20);
      expect(sentence, reason).not.toBe(reason);
    }
  });
});

describe('a record starts as a closed draft', () => {
  it('refuses a blank id or fingerprint, because either names nothing to certify', () => {
    expect(() => startCertification({ id: '  ', fingerprint: 'sha256:x' })).toThrow(/needs an id/);
    expect(() => startCertification({ id: 'c-1', fingerprint: '' })).toThrow(/needs a fingerprint/);
  });

  it('starts at draft with no anchors, no gates and an empty history', () => {
    expect(startCertification({ id: 'claim-1', fingerprint: 'sha256:model' })).toEqual({
      id: 'claim-1',
      fingerprint: 'sha256:model',
      level: 'draft',
      anchors: [],
      gates: [],
      history: [],
    });
  });
});

describe('verify: an anchor is the price of the first step', () => {
  it('refuses a record with no anchors and records the attempt', () => {
    const draft = startCertification({ id: 'claim-1', fingerprint: 'sha256:model' });
    const outcome = applyCertification(draft, {
      action: 'verify',
      actor: 'lambertyan',
      at: '2026-12-26T18:00:00+08:00',
      anchors: [],
    });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('missing-anchor');
    expect(outcome.decision.to).toBeNull();
    expect(outcome.record.level).toBe('draft');
    expect(outcome.record.history).toEqual([outcome.decision]);
    expect(outcome.decision.sequence).toBe(1);

    // An attempt that omits `anchors` altogether is the same refusal, not a crash.
    const omitted = applyCertification(draft, {
      action: 'verify',
      actor: 'lambertyan',
      at: '2026-12-26T18:00:00+08:00',
    });
    expect(omitted.decision.reason).toBe('missing-anchor');
  });

  it('refuses a digest that is not 64 lowercase hex and a span that is not start:end', () => {
    const draft = startCertification({ id: 'claim-1', fingerprint: 'sha256:model' });
    const cases: readonly CertificationAnchor[] = [
      { sourceHash: 'abc', span: '0:1' },
      { sourceHash: 'A'.repeat(64), span: '0:1' },
      { sourceHash: HASH, span: '0-1' },
      { sourceHash: HASH, span: '4:4' },
      { sourceHash: HASH, span: '9:4' },
      { sourceHash: HASH, span: 12 as unknown as string },
    ];
    for (const anchor of cases) {
      const outcome = applyCertification(draft, {
        action: 'verify',
        actor: 'lambertyan',
        at: '2026-12-26T18:00:00+08:00',
        anchors: [anchor],
      });
      expect(outcome.accepted, JSON.stringify(anchor)).toBe(false);
      expect(outcome.decision.reason, JSON.stringify(anchor)).toBe('malformed-anchor');
    }
  });

  it('accepts a clean anchor set and stores a frozen copy of it', () => {
    const outcome = applyCertification(
      startCertification({ id: 'claim-1', fingerprint: 'sha256:model' }),
      {
        action: 'verify',
        actor: 'lambertyan',
        at: '2026-12-26T18:00:00+08:00',
        anchors: [ANCHOR, { sourceHash: 'b'.repeat(64), span: '12:30' }],
      },
    );
    expect(outcome.accepted).toBe(true);
    if (!outcome.accepted) return;
    expect(outcome.record.level).toBe('verified');
    expect(outcome.record.anchors).toEqual([ANCHOR, { sourceHash: 'b'.repeat(64), span: '12:30' }]);
    expect(outcome.decision).toMatchObject({
      from: 'draft',
      action: 'verify',
      to: 'verified',
      reason: null,
    });
  });
});

describe('certify: gates must pass and the author must sign', () => {
  it('refuses a draft, and refuses every attempt that names no actor', () => {
    const draft = startCertification({ id: 'claim-1', fingerprint: 'sha256:model' });
    const early = applyCertification(draft, {
      action: 'certify',
      actor: 'lambertyan',
      at: '2026-12-26T18:00:00+08:00',
      gates: GATES,
      signature: 'whatever',
    });
    expect(early.accepted).toBe(false);
    expect(early.decision.reason).toBe('undefined-transition');

    const anonymous = applyCertification(draft, {
      action: 'verify',
      actor: ' ',
      at: '2026-12-26T18:00:00+08:00',
      anchors: [ANCHOR],
    });
    expect(anonymous.accepted).toBe(false);
    expect(anonymous.decision.reason).toBe('no-actor');
  });

  it('refuses an unknown action as an undefined transition rather than a crash', () => {
    const draft = startCertification({ id: 'claim-1', fingerprint: 'sha256:model' });
    const outcome = applyCertification(draft, {
      action: 'promote' as unknown as CertificationRequest['action'],
      actor: 'lambertyan',
      at: '2026-12-26T18:00:00+08:00',
    });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('undefined-transition');
  });

  it('refuses while any declared gate is open, missing or unnamed', () => {
    const record = verifiedRecord();
    const cases: readonly (readonly CertificationGate[])[] = [
      [],
      [{ name: 'consistency', ok: false }],
      [{ name: ' ', ok: true }],
      [
        { name: 'consistency', ok: true },
        { name: 'shapes', ok: false },
      ],
    ];
    for (const gates of cases) {
      const outcome = applyCertification(
        record,
        { ...certifyRequest(record), gates },
        { key: KEY },
      );
      expect(outcome.accepted, JSON.stringify(gates)).toBe(false);
      expect(outcome.decision.reason, JSON.stringify(gates)).toBe('gates-open');
    }
    // A request that omits `gates` altogether is refused the same way.
    const omitted = applyCertification(record, {
      action: 'certify',
      actor: 'lambertyan',
      at: '2026-12-26T18:05:00+08:00',
      signature: 'sig',
    });
    expect(omitted.decision.reason).toBe('gates-open');
  });

  it('refuses an unsigned request, a missing key and a signature over other content', () => {
    const record = verifiedRecord();
    const unsigned = applyCertification(record, {
      action: 'certify',
      actor: 'lambertyan',
      at: '2026-12-26T18:05:00+08:00',
      gates: GATES,
    });
    expect(unsigned.decision.reason).toBe('unsigned');

    const blankSignature = applyCertification(
      record,
      { ...certifyRequest(record), signature: '  ' },
      { key: KEY },
    );
    expect(blankSignature.decision.reason).toBe('unsigned');

    const noKey = applyCertification(record, certifyRequest(record));
    expect(noKey.decision.reason).toBe('no-key');

    const wrongKey = applyCertification(record, certifyRequest(record), { key: 'another-key' });
    expect(wrongKey.decision.reason).toBe('signature-invalid');

    // A signature over a different gate set attests a different claim.
    const otherGates: readonly CertificationGate[] = [
      { name: 'consistency', ok: true },
      { name: 'shapes', ok: false },
    ];
    const swapped = applyCertification(
      record,
      {
        action: 'certify',
        actor: 'lambertyan',
        at: '2026-12-26T18:05:00+08:00',
        gates: GATES,
        signature: attestCertification(record, otherGates, KEY),
      },
      { key: KEY },
    );
    expect(swapped.decision.reason).toBe('signature-invalid');
  });

  it('accepts a signed attestation and stores the attested gates', () => {
    const record = verifiedRecord();
    const outcome = applyCertification(record, certifyRequest(record), { key: KEY });
    expect(outcome.accepted).toBe(true);
    if (!outcome.accepted) return;
    expect(outcome.record.level).toBe('certified');
    expect(outcome.record.gates).toEqual(GATES);
    expect(outcome.record.anchors).toEqual([ANCHOR]);
    expect(outcome.record.history.map((line) => line.action)).toEqual(['verify', 'certify']);
    expect(outcome.decision).toMatchObject({ from: 'verified', to: 'certified', reason: null });
  });

  it('gives a third party the exact payload to verify without the signing function', () => {
    const record = verifiedRecord();
    const signature = attestCertification(record, GATES, KEY);
    expect(verifyEvidence(certificationPayload(record, GATES), KEY, signature)).toBe(true);
    expect(verifyEvidence(certificationPayload(record, []), KEY, signature)).toBe(false);
    const moved = { ...record, anchors: [{ sourceHash: 'c'.repeat(64), span: '0:4' }] };
    expect(verifyEvidence(certificationPayload(moved, GATES), KEY, signature)).toBe(false);
  });

  it('refuses to verify a certified record again, so the level cannot be reopened', () => {
    const certified = move(verifiedRecord(), certifyRequest(verifiedRecord()), { key: KEY });
    const outcome = applyCertification(certified, {
      action: 'verify',
      actor: 'lambertyan',
      at: '2026-12-26T18:10:00+08:00',
      anchors: [ANCHOR],
    });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('undefined-transition');
  });
});

describe('deprecate is the only way out and needs a reason', () => {
  it('refuses a draft, an empty reason and a blank reason', () => {
    const draft = startCertification({ id: 'claim-1', fingerprint: 'sha256:model' });
    const fromDraft = applyCertification(draft, {
      action: 'deprecate',
      actor: 'lambertyan',
      at: '2026-12-26T18:20:00+08:00',
      reason: 'superseded',
    });
    expect(fromDraft.decision.reason).toBe('undefined-transition');

    const record = verifiedRecord();
    for (const reason of [undefined, '', '   ']) {
      const outcome = applyCertification(record, {
        action: 'deprecate',
        actor: 'lambertyan',
        at: '2026-12-26T18:20:00+08:00',
        ...(reason === undefined ? {} : { reason }),
      });
      expect(outcome.accepted).toBe(false);
      expect(outcome.decision.reason).toBe('empty-reason');
    }
  });

  it('accepts a verified or certified record with a reason and keeps anchors and gates', () => {
    const fromVerified = move(verifiedRecord(), {
      action: 'deprecate',
      actor: 'lambertyan',
      at: '2026-12-26T18:20:00+08:00',
      reason: 'superseded by claim-2',
    });
    expect(fromVerified.level).toBe('deprecated');
    expect(fromVerified.anchors).toEqual([ANCHOR]);

    const record = verifiedRecord();
    const certified = move(record, certifyRequest(record), { key: KEY });
    const fromCertified = move(certified, {
      action: 'deprecate',
      actor: 'lambertyan',
      at: '2026-12-26T18:21:00+08:00',
      reason: 'source withdrawn',
    });
    expect(fromCertified.level).toBe('deprecated');
    expect(fromCertified.gates).toEqual(GATES);
    expect(fromCertified.history.map((line) => line.action)).toEqual([
      'verify',
      'certify',
      'deprecate',
    ]);
  });

  it('is terminal: every later action is refused as a deprecated record', () => {
    const deprecated = move(verifiedRecord(), {
      action: 'deprecate',
      actor: 'lambertyan',
      at: '2026-12-26T18:20:00+08:00',
      reason: 'source withdrawn',
    });
    for (const action of CERTIFICATION_ACTIONS) {
      const outcome = applyCertification(deprecated, {
        action,
        actor: 'lambertyan',
        at: '2026-12-26T18:30:00+08:00',
        anchors: [ANCHOR],
        gates: GATES,
        signature: 'x',
        reason: 'again',
      });
      expect(outcome.accepted, action).toBe(false);
      expect(outcome.decision.reason, action).toBe('terminal-deprecated');
    }
    expect(deprecated.history.length).toBe(2);
  });
});
