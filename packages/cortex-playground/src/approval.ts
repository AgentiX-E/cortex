/**
 * Human approval tokens and their idempotent application.
 *
 * A human approves a change once; the approval is an HMAC-signed, domain-tagged payload the same way
 * a certification is (`signEvidence` over canonical JSON, constant-time compare inside
 * `verifyEvidence`). The queue that records approvals is a value, not a side effect: `applyApproval`
 * returns a new frozen state, and a token applied a second time returns `replay: true` with the state
 * it already had, which is what makes a retried request safe. Two different payloads claiming the
 * same approval id are refused as a conflict instead of silently overwriting the first.
 *
 * The token shape follows the audit surface the repository already uses for approvals
 * (`changeSetHash`, `actor`, `at`, `reason`, `decision`), with `kind: "approval"` as the domain tag
 * so a certification signature can never be replayed as an approval.
 */

import {
  canonicalJson,
  sha256Hex,
  signEvidence,
  verifyEvidence,
} from '@agentix-e/cortex-core/ontology';

/** What a human can decide. Closed. */
export const APPROVAL_DECISIONS = ['approve', 'deny'] as const;

/** One approval decision. */
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/** The domain tag that separates an approval payload from every other signed payload. */
export const APPROVAL_KIND = 'approval';

/** What a caller states to request an approval. */
export type ApprovalRequest = {
  readonly id: string;
  readonly changeSetHash: string;
  readonly actor: string;
  readonly at: string;
  readonly reason: string;
  readonly decision: ApprovalDecision;
};

/** The signed payload: the request plus its domain tag. */
export type ApprovalPayload = ApprovalRequest & { readonly kind: typeof APPROVAL_KIND };

/** A sealed approval token. */
export type ApprovalToken = { readonly payload: ApprovalPayload; readonly signature: string };

/** One applied approval as the queue records it. */
export type ApprovalRecord = {
  readonly id: string;
  readonly decision: ApprovalDecision;
  readonly digest: string;
};

/** The queue state: applied approvals in the order they were admitted. */
export type ApprovalState = { readonly applied: readonly ApprovalRecord[] };

/** Empty queue state. */
export const EMPTY_APPROVAL_STATE: ApprovalState = Object.freeze({ applied: Object.freeze([]) });

/** Every way an approval token can be refused. Closed. */
export type ApprovalProblemKind =
  'malformed' | 'missing-field' | 'bad-decision' | 'bad-signature' | 'conflict';

/** One named problem with the path it was found at. */
export type ApprovalProblem = {
  readonly kind: ApprovalProblemKind;
  readonly path: string;
  readonly detail: string;
};

/** The verification verdict for a token. */
export type ApprovalVerification =
  | { readonly ok: true; readonly payload: ApprovalPayload }
  | { readonly ok: false; readonly problems: readonly ApprovalProblem[] };

/** The outcome of applying a token to a queue state. */
export type ApprovalOutcome =
  | {
      readonly ok: true;
      readonly replay: boolean;
      readonly state: ApprovalState;
      readonly decision: ApprovalDecision;
    }
  | { readonly ok: false; readonly problems: readonly ApprovalProblem[] };

const HEX64 = /^[0-9a-f]{64}$/;
const REQUEST_FIELDS: readonly string[] = [
  'id',
  'changeSetHash',
  'actor',
  'at',
  'reason',
  'decision',
];
const REQUIRED_TEXT_FIELDS = ['id', 'actor', 'at', 'reason'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function inspectRequest(
  input: Readonly<Record<string, unknown>>,
  path: string,
  allowKind: boolean,
): ApprovalProblem[] {
  const problems: ApprovalProblem[] = [];
  for (const key of Object.keys(input)) {
    if (key === 'kind' && allowKind) continue;
    if (!REQUEST_FIELDS.includes(key)) {
      problems.push({ kind: 'malformed', path, detail: `unexpected field "${key}"` });
    }
  }
  for (const field of REQUIRED_TEXT_FIELDS) {
    if (!nonBlankString(input[field])) {
      problems.push({
        kind: 'missing-field',
        path: `${path}.${field}`,
        detail: `"${field}" must be a non-blank string`,
      });
    }
  }
  const hash = input['changeSetHash'];
  if (typeof hash !== 'string' || !HEX64.test(hash)) {
    problems.push({
      kind: 'missing-field',
      path: `${path}.changeSetHash`,
      detail: 'changeSetHash must be 64 lowercase hex characters',
    });
  }
  const decision = input['decision'];
  if (
    typeof decision !== 'string' ||
    !(APPROVAL_DECISIONS as readonly string[]).includes(decision)
  ) {
    problems.push({
      kind: 'bad-decision',
      path: `${path}.decision`,
      detail: 'decision must be approve or deny',
    });
  }
  return problems;
}

function payloadOf(input: Readonly<Record<string, unknown>>): ApprovalPayload {
  return Object.freeze({
    kind: APPROVAL_KIND,
    id: input['id'] as string,
    changeSetHash: input['changeSetHash'] as string,
    actor: input['actor'] as string,
    at: input['at'] as string,
    reason: input['reason'] as string,
    decision: input['decision'] as ApprovalDecision,
  });
}

/**
 * Seal an approval request into a token.
 *
 * The request is validated first and every problem is reported in the thrown message; a blank key is
 * refused before anything is signed, so a misconfigured host never mints an unverifiable token.
 */
export function signApproval(request: unknown, key: string): ApprovalToken {
  if (!nonBlankString(key)) throw new Error('key must be a non-blank string');
  if (!isRecord(request)) throw new Error('an approval request must be an object');
  const problems = inspectRequest(request, 'request', false);
  if (problems.length > 0) {
    throw new Error(
      problems.map((problem) => `${problem.kind} at ${problem.path}: ${problem.detail}`).join('; '),
    );
  }
  const payload = payloadOf(request);
  return Object.freeze({ payload, signature: signEvidence(payload, key) });
}

/**
 * Check a token's shape, domain tag and signature without looking at any queue.
 *
 * Shape problems are reported before signature problems, and the signature is checked only when the
 * payload is well formed: a malformed payload has no canonical meaning to verify over.
 */
export function verifyApprovalToken(token: unknown, key: string): ApprovalVerification {
  if (!isRecord(token)) {
    return {
      ok: false,
      problems: Object.freeze([
        { kind: 'malformed', path: 'token', detail: 'a token must be an object' },
      ]),
    };
  }
  const payload = token['payload'];
  if (!isRecord(payload)) {
    return {
      ok: false,
      problems: Object.freeze([
        { kind: 'malformed', path: 'token.payload', detail: 'payload must be an object' },
      ]),
    };
  }
  if (payload['kind'] !== APPROVAL_KIND) {
    return {
      ok: false,
      problems: Object.freeze([
        {
          kind: 'malformed',
          path: 'token.payload.kind',
          detail: `a token payload must be kind "${APPROVAL_KIND}"`,
        },
      ]),
    };
  }
  const problems = inspectRequest(payload, 'token.payload', true);
  const signature = token['signature'];
  if (!nonBlankString(signature)) {
    problems.push({
      kind: 'bad-signature',
      path: 'token.signature',
      detail: 'signature must be a non-blank string',
    });
  } else if (problems.length === 0 && !verifyEvidence(payload, key, signature)) {
    problems.push({
      kind: 'bad-signature',
      path: 'token.signature',
      detail: 'signature does not verify with this key',
    });
  }
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  return { ok: true, payload: payloadOf(payload) };
}

/**
 * Apply an approval token to a queue state.
 *
 * Idempotency is by payload digest: the same token (or a re-sealed token with identical fields)
 * applied to the state it produced returns `replay: true` and the very same state object, so a
 * retried request changes nothing. A token whose id is already recorded with a different payload is
 * refused as `conflict` rather than overwriting the approved decision.
 */
export function applyApproval(state: ApprovalState, token: unknown, key: string): ApprovalOutcome {
  const verified = verifyApprovalToken(token, key);
  if (!verified.ok) return verified;
  const payload = verified.payload;
  const digest = sha256Hex(canonicalJson(payload));
  const existing = state.applied.find((record) => record.id === payload.id);
  if (existing !== undefined) {
    if (existing.digest === digest) {
      return { ok: true, replay: true, state, decision: existing.decision };
    }
    return {
      ok: false,
      problems: Object.freeze([
        {
          kind: 'conflict',
          path: 'token.payload.id',
          detail: `approval "${payload.id}" is already recorded with a different payload`,
        },
      ]),
    };
  }
  const record: ApprovalRecord = Object.freeze({
    id: payload.id,
    decision: payload.decision,
    digest,
  });
  return {
    ok: true,
    replay: false,
    state: Object.freeze({ applied: Object.freeze([...state.applied, record]) }),
    decision: payload.decision,
  };
}
