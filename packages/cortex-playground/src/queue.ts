/**
 * The durable approval queue: the asks a portal has opened, the decisions recorded against them,
 * and the applied-approval state those decisions produced.
 *
 * ## Why the queue is a value and the file is the caller's problem
 *
 * `enqueueApproval` and `resolveApproval` are pure transitions over a frozen queue value, the same
 * shape `applyApproval` already gives a single token. A browser can hold the value in memory, a
 * file store can serialise it, and a test can replay a transition without touching a disk — the
 * persistence boundary lives in the Node-only `./node` entry and is injected, so this module keeps
 * the package's portable promise (no clock, no `node:*`, no I/O).
 *
 * ## Why an entry is never deleted and a decision is never overwritten
 *
 * A pending ask is what a person can still answer; a resolved ask is the record of what they
 * answered. The first decision seals an approval token (`signApproval` → `applyApproval`) and the
 * entry keeps that decision. Repeating the same decision returns `replay: true` with the same queue
 * object, so a retried request changes nothing; a different decision against the same interrupt is
 * a `decision-conflict` and is refused, because silently overwriting an approval would make the
 * audit trail disagree with itself. Expiry is checked by the protocol layer (`validateResume` keeps
 * the `expiresAt` rule), so this module enforces shape, uniqueness and idempotency only.
 *
 * ## Why the file format is validated on read
 *
 * A queue file edited by hand or truncated by a crash is the one input this package can receive
 * that was never produced by this code. `parseQueue` names the first violation instead of letting a
 * malformed entry reach a decision as `undefined`; and because a write goes through a temporary
 * file and a rename (in `./node/store.ts`), a truncated write is not a reachable state of this
 * format in the first place.
 */

import type {
  ApprovalDecision,
  ApprovalProblem,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalState,
} from './approval.js';
import {
  APPROVAL_DECISIONS,
  EMPTY_APPROVAL_STATE,
  applyApproval,
  signApproval,
} from './approval.js';

/** The version tag a serialised queue carries; a reader refuses any other number. */
export const APPROVAL_QUEUE_VERSION = 1;

/** Where an entry is in its lifecycle. A resolved entry is the durable record of one decision. */
export type QueueStatus = 'pending' | 'resolved';

/** One approval ask and, once answered, the decision recorded against it. */
export type QueueEntry = {
  readonly interruptId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly changeSetHash: string;
  readonly reason: string;
  readonly openedAt: string;
  readonly expiresAt?: string;
  readonly status: QueueStatus;
  readonly decision?: ApprovalDecision;
  readonly resolvedAt?: string;
};

/** A resolved entry with the fields the decision filled in; the narrowing is what a replay carries. */
export type ResolvedQueueEntry = QueueEntry & {
  readonly status: 'resolved';
  readonly decision: ApprovalDecision;
  readonly resolvedAt: string;
};

/** The whole queue: its entries in admission order, beside the state the decisions produced. */
export type ApprovalQueue = {
  readonly version: typeof APPROVAL_QUEUE_VERSION;
  readonly entries: readonly QueueEntry[];
  readonly state: ApprovalState;
};

/** Every way a queue transition can be refused. Closed. */
export type QueueProblemKind =
  | 'missing-field'
  | 'bad-field'
  | 'duplicate-interrupt'
  | 'unknown-interrupt'
  | 'decision-conflict'
  | 'approval-conflict';

/** One named queue problem. */
export type QueueProblem = {
  readonly kind: QueueProblemKind;
  readonly detail: string;
};

/** The outcome of opening a new pending ask. */
export type EnqueueOutcome =
  | {
      readonly ok: true;
      readonly queue: ApprovalQueue;
      readonly entry: QueueEntry;
    }
  | { readonly ok: false; readonly problems: readonly QueueProblem[] };

/** The outcome of recording a decision against an entry. */
export type ResolveOutcome =
  | {
      readonly ok: true;
      readonly replay: boolean;
      readonly queue: ApprovalQueue;
      readonly entry: ResolvedQueueEntry;
      readonly decision: ApprovalDecision;
    }
  | { readonly ok: false; readonly problems: readonly QueueProblem[] };

const HEX64 = /^[0-9a-f]{64}$/;

const ASK_FIELDS: readonly string[] = [
  'interruptId',
  'threadId',
  'runId',
  'changeSetHash',
  'reason',
  'openedAt',
  'expiresAt',
];
const REQUIRED_ASK_FIELDS = [
  'interruptId',
  'threadId',
  'runId',
  'changeSetHash',
  'reason',
  'openedAt',
] as const;

const RESOLUTION_FIELDS: readonly string[] = ['interruptId', 'decision', 'actor', 'reason', 'at'];
const REQUIRED_RESOLUTION_FIELDS = ['interruptId', 'actor', 'reason', 'at'] as const;

const ENTRY_FIELDS: readonly string[] = [
  'interruptId',
  'threadId',
  'runId',
  'changeSetHash',
  'reason',
  'openedAt',
  'expiresAt',
  'status',
  'decision',
  'resolvedAt',
];
const ENTRY_TEXT_FIELDS = ['interruptId', 'threadId', 'runId', 'reason', 'openedAt'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function problem(kind: QueueProblemKind, detail: string): QueueProblem {
  return Object.freeze({ kind, detail });
}

function refused(problems: readonly QueueProblem[]): {
  readonly ok: false;
  readonly problems: readonly QueueProblem[];
} {
  return { ok: false, problems: Object.freeze([...problems]) };
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isDecision(value: unknown): value is ApprovalDecision {
  return typeof value === 'string' && (APPROVAL_DECISIONS as readonly string[]).includes(value);
}

/** An empty queue: no asks, no applied approvals. */
export function emptyQueue(): ApprovalQueue {
  return Object.freeze({
    version: APPROVAL_QUEUE_VERSION,
    entries: Object.freeze([]),
    state: EMPTY_APPROVAL_STATE,
  });
}

/** The entries still waiting for a person, in admission order. */
export function pendingApprovals(queue: ApprovalQueue): readonly QueueEntry[] {
  return Object.freeze(queue.entries.filter((entry) => entry.status === 'pending'));
}

/**
 * Open a pending approval ask on the queue.
 *
 * The ask is validated before it is admitted: every required field must be a non-blank string,
 * `changeSetHash` must be the 64-hex digest an approval token will later be sealed over, an
 * `expiresAt` that is present must parse as an instant (an unparseable one would never expire),
 * and the interrupt id must not already exist in the queue — pending or resolved.
 */
export function enqueueApproval(queue: ApprovalQueue, request: unknown): EnqueueOutcome {
  if (!isRecord(request)) {
    return refused([problem('bad-field', 'an approval ask must be an object')]);
  }
  const problems: QueueProblem[] = [];
  for (const field of Object.keys(request)) {
    if (!ASK_FIELDS.includes(field)) {
      problems.push(problem('bad-field', `unexpected field "${field}"`));
    }
  }
  for (const field of REQUIRED_ASK_FIELDS) {
    if (!nonBlankString(request[field])) {
      problems.push(problem('missing-field', `"${field}" must be a non-blank string`));
    }
  }
  const changeSetHash = request['changeSetHash'];
  if (nonBlankString(changeSetHash) && !HEX64.test(changeSetHash)) {
    problems.push(problem('bad-field', 'changeSetHash must be 64 lowercase hex characters'));
  }
  const expiresAt = request['expiresAt'];
  if (expiresAt !== undefined && !isInstant(expiresAt)) {
    problems.push(problem('bad-field', 'expiresAt must be an ISO-8601 instant when present'));
  }
  if (problems.length > 0) return refused(problems);

  const interruptId = request['interruptId'] as string;
  if (queue.entries.some((entry) => entry.interruptId === interruptId)) {
    return refused([
      problem('duplicate-interrupt', `an approval with id "${interruptId}" already exists`),
    ]);
  }
  const entry: QueueEntry = Object.freeze({
    interruptId,
    threadId: request['threadId'] as string,
    runId: request['runId'] as string,
    changeSetHash: changeSetHash as string,
    reason: request['reason'] as string,
    openedAt: request['openedAt'] as string,
    ...(expiresAt === undefined ? {} : { expiresAt: expiresAt as string }),
    status: 'pending' as const,
  });
  const next: ApprovalQueue = Object.freeze({
    ...queue,
    entries: Object.freeze([...queue.entries, entry]),
  });
  return { ok: true, queue: next, entry };
}

/**
 * Record an approval decision against a pending entry.
 *
 * The decision is sealed into an approval token through `signApproval` and applied through
 * `applyApproval`; the entry moves to `resolved` with the decision and the timestamp. A repeat of
 * the same decision on a resolved entry returns `replay: true` with the very same queue object; an
 * opposite decision returns `decision-conflict`. An applied-approval conflict (the state already
 * records this id with a different payload) is surfaced as `approval-conflict`.
 */
export function resolveApproval(
  queue: ApprovalQueue,
  request: unknown,
  key: string,
): ResolveOutcome {
  if (!isRecord(request)) {
    return refused([problem('bad-field', 'a resolution must be an object')]);
  }
  const problems: QueueProblem[] = [];
  for (const field of Object.keys(request)) {
    if (!RESOLUTION_FIELDS.includes(field)) {
      problems.push(problem('bad-field', `unexpected field "${field}"`));
    }
  }
  for (const field of REQUIRED_RESOLUTION_FIELDS) {
    if (!nonBlankString(request[field])) {
      problems.push(problem('missing-field', `"${field}" must be a non-blank string`));
    }
  }
  const decision = request['decision'];
  if (!isDecision(decision)) {
    problems.push(problem('bad-field', 'decision must be approve or deny'));
  }
  if (problems.length > 0) return refused(problems);

  const interruptId = request['interruptId'] as string;
  const entry = queue.entries.find((one) => one.interruptId === interruptId);
  if (entry === undefined) {
    return refused([problem('unknown-interrupt', `no approval has id "${interruptId}"`)]);
  }
  const chosen = request['decision'] as ApprovalDecision;
  if (entry.status === 'resolved') {
    if (entry.decision === chosen) {
      return {
        ok: true,
        replay: true,
        queue,
        entry: entry as ResolvedQueueEntry,
        decision: chosen,
      };
    }
    return refused([
      problem('decision-conflict', `approval "${interruptId}" is already resolved the other way`),
    ]);
  }

  const ask: ApprovalRequest = Object.freeze({
    id: interruptId,
    changeSetHash: entry.changeSetHash,
    actor: request['actor'] as string,
    at: request['at'] as string,
    reason: request['reason'] as string,
    decision: chosen,
  });
  const sealed = signApproval(ask, key);
  const applied = applyApproval(queue.state, sealed, key);
  if (!applied.ok) {
    const first: ApprovalProblem = applied.problems[0] as ApprovalProblem;
    return refused([problem('approval-conflict', first.detail)]);
  }
  const resolvedEntry: ResolvedQueueEntry = Object.freeze({
    ...entry,
    status: 'resolved' as const,
    decision: chosen,
    resolvedAt: ask.at,
  });
  const next: ApprovalQueue = Object.freeze({
    ...queue,
    entries: Object.freeze(
      queue.entries.map((one) => (one.interruptId === interruptId ? resolvedEntry : one)),
    ),
    state: applied.state,
  });
  return { ok: true, replay: false, queue: next, entry: resolvedEntry, decision: chosen };
}

/** Serialise a queue as the file text `parseQueue` reads back. */
export function serialiseQueue(queue: ApprovalQueue): string {
  return `${JSON.stringify(queue, null, 2)}\n`;
}

function parseEntry(value: unknown, index: number): QueueEntry {
  const at = `approval queue entry ${index}`;
  if (!isRecord(value)) throw new Error(`${at} must be an object`);
  for (const field of Object.keys(value)) {
    if (!ENTRY_FIELDS.includes(field)) throw new Error(`${at} has unexpected field "${field}"`);
  }
  for (const field of ENTRY_TEXT_FIELDS) {
    if (!nonBlankString(value[field])) {
      throw new Error(`${at} field "${field}" must be a non-blank string`);
    }
  }
  const changeSetHash = value['changeSetHash'];
  if (typeof changeSetHash !== 'string' || !HEX64.test(changeSetHash)) {
    throw new Error(`${at} field "changeSetHash" must be 64 lowercase hex characters`);
  }
  const status = value['status'];
  if (status !== 'pending' && status !== 'resolved') {
    throw new Error(`${at} field "status" must be pending or resolved`);
  }
  const expiresAt = value['expiresAt'];
  if (expiresAt !== undefined && !isInstant(expiresAt)) {
    throw new Error(`${at} field "expiresAt" must be an ISO-8601 instant when present`);
  }
  const base = {
    interruptId: value['interruptId'] as string,
    threadId: value['threadId'] as string,
    runId: value['runId'] as string,
    changeSetHash,
    reason: value['reason'] as string,
    openedAt: value['openedAt'] as string,
    ...(expiresAt === undefined ? {} : { expiresAt: expiresAt as string }),
  };
  if (status === 'pending') {
    if (value['decision'] !== undefined || value['resolvedAt'] !== undefined) {
      throw new Error(`${at} is pending and must not carry a decision or resolvedAt`);
    }
    return Object.freeze({ ...base, status });
  }
  const decision = value['decision'];
  if (!isDecision(decision)) {
    throw new Error(`${at} is resolved and needs a decision of approve or deny`);
  }
  const resolvedAt = value['resolvedAt'];
  if (!nonBlankString(resolvedAt)) {
    throw new Error(`${at} is resolved and needs a non-blank resolvedAt`);
  }
  return Object.freeze({ ...base, status, decision, resolvedAt });
}

function parseRecord(value: unknown, index: number): ApprovalRecord {
  const at = `approval queue state record ${index}`;
  if (!isRecord(value)) throw new Error(`${at} must be an object`);
  const id = value['id'];
  const digest = value['digest'];
  const decision = value['decision'];
  if (!nonBlankString(id)) throw new Error(`${at} field "id" must be a non-blank string`);
  if (typeof digest !== 'string' || !HEX64.test(digest)) {
    throw new Error(`${at} field "digest" must be 64 lowercase hex characters`);
  }
  if (!isDecision(decision)) {
    throw new Error(`${at} field "decision" must be approve or deny`);
  }
  return Object.freeze({ id, decision, digest });
}

function parseState(value: unknown): ApprovalState {
  if (!isRecord(value)) throw new Error('approval queue state must be an object');
  const applied = value['applied'];
  if (!Array.isArray(applied)) throw new Error('approval queue state.applied must be an array');
  return Object.freeze({
    applied: Object.freeze(applied.map((record, index) => parseRecord(record, index))),
  });
}

/**
 * Parse the text of a queue file, refusing the first violation by name.
 *
 * A malformed file is a caller-visible error (a store that cannot be read must not quietly become
 * an empty queue, or every recorded approval would be forgotten on the next write).
 */
export function parseQueue(text: string): ApprovalQueue {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('approval queue is not valid JSON');
  }
  if (!isRecord(raw)) throw new Error('an approval queue must be a JSON object');
  if (raw['version'] !== APPROVAL_QUEUE_VERSION) {
    throw new Error(`an approval queue must have version ${APPROVAL_QUEUE_VERSION}`);
  }
  const entriesRaw = raw['entries'];
  if (!Array.isArray(entriesRaw)) throw new Error('approval queue entries must be an array');
  const entries = entriesRaw.map((value, index) => parseEntry(value, index));
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.interruptId)) {
      throw new Error(`approval queue repeats interrupt id "${entry.interruptId}"`);
    }
    seen.add(entry.interruptId);
  }
  const state = parseState(raw['state']);
  return Object.freeze({
    version: APPROVAL_QUEUE_VERSION,
    entries: Object.freeze(entries),
    state,
  });
}
