/**
 * The four-level certification ladder a knowledge claim climbs: `draft`, `verified`, `certified`,
 * `deprecated`.
 *
 * ## Why four levels rather than a boolean
 *
 * A single `verified` flag cannot say which of three different questions was answered. *Does this
 * claim point at the bytes it came from?* is an anchor question and is answered on the way out of
 * `draft`. *Did every declared gate pass, and does the author bind themselves to those results with
 * a signature they cannot later disown?* is an attestation question and is answered on the way out
 * of `verified`. *Is it still in force?* is a withdrawal question and is answered on the way to
 * `deprecated`. Collapsing them lets a claim that merely has a span be served beside one whose gates
 * passed and whose author signed the result, which is the difference between an extraction and a
 * certificate.
 *
 * The ladder is deliberately one-way: there is no edge back from `certified` to `verified` and none
 * out of `deprecated`. A claim that no longer holds is deprecated and a new claim is started; a
 * record that could be relabelled backwards would let a revoked certification be reinstated by
 * editing a level, which is the failure an append-only history exists to make visible.
 *
 * ## Why verification requires an anchor and certification requires a signature
 *
 * `verify` refuses a record with no anchor (`missing-anchor`) or with an anchor that is not a real
 * binding (`malformed-anchor` — a digest that is not 64 lowercase hex, or a span that is not
 * `start:end` with `end > start`). The anchor is the physical evidence the plan commits every
 * verified claim to carry; a level called `verified` over a claim that cannot be traced to bytes is
 * a word without a referent.
 *
 * `certify` refuses while any declared gate is open (`gates-open`), refuses without a signature
 * (`unsigned`), refuses when the caller has no key to check it (`no-key`), and refuses a signature
 * that does not verify (`signature-invalid`). The signed payload is canonical JSON over a domain
 * tag, the record's id, its fingerprint, its anchors and the gate results — the tag keeps a
 * signature made for a certification from being replayed as an approval token, which signs a
 * different shape with the same construction (`signEvidence`). The signature is issued through
 * `attestCertification`, so a host does not have to re-derive the payload to sign it.
 *
 * ## What this module does not decide
 *
 * It does not run the gates: each gate is declared with its verdict by the caller, and the kernel
 * that decided it (consistency, shapes, closure, paired gate, ledger) is the authority on that
 * verdict. It does not decide what a signature covers beyond the four fields above. And it keeps
 * the approval machinery (`approval.ts`, `evolution/publish.ts`) where it is: publishing an
 * ontology document and certifying a knowledge claim are two different questions about two
 * different things, and one state machine answering both would conflate them.
 */

import { signEvidence, verifyEvidence } from './compliance.js';

/** The four levels, in the order a claim climbs them. */
export type CertificationLevel = 'draft' | 'verified' | 'certified' | 'deprecated';

/** Every level, in declared order. */
export const CERTIFICATION_LEVELS: readonly CertificationLevel[] = Object.freeze([
  'draft',
  'verified',
  'certified',
  'deprecated',
]);

/** The three moves. `deprecate` is the only one that ends a claim. */
export type CertificationAction = 'verify' | 'certify' | 'deprecate';

/** Every action, in declared order. */
export const CERTIFICATION_ACTIONS: readonly CertificationAction[] = Object.freeze([
  'verify',
  'certify',
  'deprecate',
]);

/**
 * The exhaustive transition table.
 *
 * Every level is a key and every action a level does not accept is spelled `null` rather than
 * omitted, so an out-of-order action and an action nobody considered are different values. `draft`
 * cannot be deprecated directly and `certified` cannot be verified again: the ladder is a path, not
 * a bag of edges.
 */
export const CERTIFICATION_TRANSITIONS: Readonly<
  Record<CertificationLevel, Readonly<Record<CertificationAction, CertificationLevel | null>>>
> = Object.freeze({
  draft: Object.freeze({ verify: 'verified', certify: null, deprecate: null }),
  verified: Object.freeze({ verify: null, certify: 'certified', deprecate: 'deprecated' }),
  certified: Object.freeze({ verify: null, certify: null, deprecate: 'deprecated' }),
  deprecated: Object.freeze({ verify: null, certify: null, deprecate: null }),
});

/** Why an attempt did not move the level. A closed set, one sentence each. */
export type CertificationRefusal =
  | 'undefined-transition'
  | 'terminal-deprecated'
  | 'no-actor'
  | 'missing-anchor'
  | 'malformed-anchor'
  | 'gates-open'
  | 'unsigned'
  | 'no-key'
  | 'signature-invalid'
  | 'empty-reason';

/** One sentence per refusal, which is the definition of the enum. */
export const CERTIFICATION_REFUSAL_MEANING: Readonly<Record<CertificationRefusal, string>> =
  Object.freeze({
    'undefined-transition':
      'the action does not apply at the current level, and the only path is draft to verified to certified.',
    'terminal-deprecated':
      'a deprecated claim is closed; certifying it again would reinstate a withdrawn claim by relabelling it',
    'no-actor': 'the attempt names no actor, so there is nobody accountable for the level change',
    'missing-anchor':
      'verification needs at least one physical anchor (source digest and span) or the claim cannot be traced to bytes',
    'malformed-anchor':
      'an anchor must carry a 64-hex source digest and a start:end span with end greater than start',
    'gates-open':
      'certification needs at least one declared gate and every declared gate to have passed',
    unsigned:
      'certification needs a signature over the record so the author is bound to the gate results they attest',
    'no-key': 'certifying needs a key to check the signature with, and none was supplied',
    'signature-invalid':
      "the signature does not verify over this record's id, fingerprint, anchors and gates, so it attests some other claim",
    'empty-reason':
      'deprecating needs a reason, or the log records a withdrawal nobody can explain',
  });

/** One physical anchor: a source digest and the span inside that source. */
export type CertificationAnchor = {
  /** 64 lowercase hex characters: the digest of the bytes the claim was read from. */
  readonly sourceHash: string;
  /** `start:end` in code points, with `end > start`. */
  readonly span: string;
};

/** One gate result the certification is held to. */
export type CertificationGate = {
  readonly name: string;
  readonly ok: boolean;
};

/** One line of the ladder's history. Written for refusals too. */
export type CertificationDecision = {
  readonly sequence: number;
  readonly recordId: string;
  readonly from: CertificationLevel;
  readonly action: CertificationAction;
  readonly to: CertificationLevel | null;
  readonly at: string;
  readonly actor: string;
  readonly reason: CertificationRefusal | null;
};

/** A record on the ladder. Immutable; `applyCertification` returns a new one. */
export type CertificationRecord = {
  readonly id: string;
  readonly fingerprint: string;
  readonly level: CertificationLevel;
  readonly anchors: readonly CertificationAnchor[];
  readonly gates: readonly CertificationGate[];
  readonly history: readonly CertificationDecision[];
};

/** An attempt to move a record. `at` is supplied, never read from a clock. */
export type CertificationRequest = {
  readonly action: CertificationAction;
  readonly actor: string;
  readonly at: string;
  /** Required by `verify`: the anchors the claim is traced to. */
  readonly anchors?: readonly CertificationAnchor[];
  /** Required by `certify`: the gate results the author attests. */
  readonly gates?: readonly CertificationGate[];
  /** Required by `certify`: signature from `attestCertification`. */
  readonly signature?: string;
  /** Required by `deprecate`: why the claim is withdrawn. */
  readonly reason?: string;
};

/** The outcome. A refusal still carries the record with the decision appended. */
export type CertificationOutcome =
  | {
      readonly accepted: true;
      readonly record: CertificationRecord;
      readonly decision: CertificationDecision;
    }
  | {
      readonly accepted: false;
      readonly record: CertificationRecord;
      readonly decision: CertificationDecision;
    };

/** No anchor check can pass a record with a blank id or fingerprint. */
export function startCertification(input: {
  readonly id: string;
  readonly fingerprint: string;
}): CertificationRecord {
  if (input.id.trim() === '') {
    throw new Error('a certification record needs an id: it is the key of its own history');
  }
  if (input.fingerprint.trim() === '') {
    throw new Error(
      'a certification record needs a fingerprint: certifying unnamed content certifies nothing',
    );
  }
  return Object.freeze({
    id: input.id,
    fingerprint: input.fingerprint,
    level: 'draft' as CertificationLevel,
    anchors: Object.freeze([] as CertificationAnchor[]),
    gates: Object.freeze([] as CertificationGate[]),
    history: Object.freeze([] as CertificationDecision[]),
  });
}

const SOURCE_DIGEST = /^[0-9a-f]{64}$/;
const SPAN = /^(\d+):(\d+)$/;

/** Whether an anchor is a real binding: a 64-hex digest and a non-empty span. */
function validAnchor(anchor: CertificationAnchor): boolean {
  if (typeof anchor.sourceHash !== 'string' || !SOURCE_DIGEST.test(anchor.sourceHash)) return false;
  if (typeof anchor.span !== 'string') return false;
  const match = SPAN.exec(anchor.span);
  if (match === null) return false;
  return Number(match[2]) > Number(match[1]);
}

/** The payload a certification signature covers: canonical JSON, domain-tagged. */
function attestationPayload(
  id: string,
  fingerprint: string,
  anchors: readonly CertificationAnchor[],
  gates: readonly CertificationGate[],
): unknown {
  return {
    kind: 'certification',
    id,
    fingerprint,
    anchors: anchors.map((anchor) => ({ sourceHash: anchor.sourceHash, span: anchor.span })),
    gates: gates.map((gate) => ({ name: gate.name, ok: gate.ok })),
  };
}

/**
 * Sign a certification: HMAC-SHA256 over the canonical attestation payload.
 *
 * A host calls this with the record it is about to certify and the gates it is attesting, then
 * passes the result as `request.signature` to `applyCertification`. The payload is not exported:
 * signing it through this function is the one way to produce a signature the checker accepts,
 * which is what keeps the two sides from drifting apart in a field order or a tag.
 */
export function attestCertification(
  record: CertificationRecord,
  gates: readonly CertificationGate[],
  key: string,
): string {
  return signEvidence(
    attestationPayload(record.id, record.fingerprint, record.anchors, gates),
    key,
  );
}

/** Apply one attempt to the ladder. Never throws for a refusal; every attempt is recorded. */
export function applyCertification(
  record: CertificationRecord,
  request: CertificationRequest,
  options: { readonly key?: string } = {},
): CertificationOutcome {
  const target = CERTIFICATION_TRANSITIONS[record.level][request.action] ?? null;
  const decide = (
    to: CertificationLevel | null,
    reason: CertificationRefusal | null,
  ): CertificationDecision =>
    Object.freeze({
      sequence: record.history.length + 1,
      recordId: record.id,
      from: record.level,
      action: request.action,
      to,
      at: request.at,
      actor: request.actor,
      reason,
    });
  const refuse = (reason: CertificationRefusal): CertificationOutcome => {
    const decision = decide(null, reason);
    return Object.freeze({
      accepted: false as const,
      record: Object.freeze({
        ...record,
        history: Object.freeze([...record.history, decision]),
      }),
      decision,
    });
  };

  if (target === null) {
    return refuse(record.level === 'deprecated' ? 'terminal-deprecated' : 'undefined-transition');
  }
  if (request.actor.trim() === '') return refuse('no-actor');

  let anchors = record.anchors;
  let gates = record.gates;
  if (request.action === 'verify') {
    const declared = request.anchors ?? [];
    if (declared.length === 0) return refuse('missing-anchor');
    if (!declared.every(validAnchor)) return refuse('malformed-anchor');
    anchors = Object.freeze(declared.map((anchor) => Object.freeze({ ...anchor })));
  } else if (request.action === 'certify') {
    const declared = request.gates ?? [];
    const allPassed =
      declared.length > 0 && declared.every((gate) => gate.name.trim() !== '' && gate.ok === true);
    if (!allPassed) return refuse('gates-open');
    const signature = request.signature ?? '';
    if (signature.trim() === '') return refuse('unsigned');
    const key = options.key ?? '';
    if (key.trim() === '') return refuse('no-key');
    const payload = attestationPayload(record.id, record.fingerprint, record.anchors, declared);
    if (!verifyEvidence(payload, key, signature)) return refuse('signature-invalid');
    gates = Object.freeze(declared.map((gate) => Object.freeze({ ...gate })));
  } else if ((request.reason ?? '').trim() === '') {
    return refuse('empty-reason');
  }

  const decision = decide(target, null);
  return Object.freeze({
    accepted: true as const,
    record: Object.freeze({
      ...record,
      level: target,
      anchors,
      gates,
      history: Object.freeze([...record.history, decision]),
    }),
    decision,
  });
}

/**
 * The payload a signature covers, for a checker that holds a record and gates and wants to verify a
 * signature without the signing key's counterpart. `attestCertification` signs exactly this value
 * and `applyCertification` verifies exactly this value, so a third-party check calls
 * `verifyEvidence(certificationPayload(record, gates), key, signature)`.
 */
export function certificationPayload(
  record: Pick<CertificationRecord, 'id' | 'fingerprint' | 'anchors'>,
  gates: readonly CertificationGate[],
): unknown {
  return attestationPayload(record.id, record.fingerprint, record.anchors, gates);
}
