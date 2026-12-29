/**
 * The AG-UI surface: the run's event vocabulary, the fold that checks a stream's order, JSON Patch
 * state, and the interrupt/resume contract an approval travels through.
 *
 * ## Why the fold refuses rather than repairs
 *
 * A run stream is a client's map of server state: `STATE_SNAPSHOT` writes that state wholesale and
 * `STATE_DELTA` is a remote write of individual paths (RFC 6902), which is why the AG-UI 1.0
 * specification says consumers must validate before they render or act. This module is that
 * validation for the portal's side of the wire, and it is a pure function over the events so the
 * same checks run in a browser and in a test with no server. The first violation names its kind, its
 * event index and its reason; a stream that violates nothing yields the folded run.
 *
 * ## Why interrupts are a pair of pure steps
 *
 * A human decision in AG-UI 1.0 is not a long-lived promise. The run ends with
 * `RUN_FINISHED { outcome: { type: "interrupt", interrupts } }` after snapshotting the state the
 * resume needs; the next input on the same thread carries a `resume` entry per open interrupt, and
 * the specification's contract rules are checks on that second input (same thread, linked ids, every
 * open interrupt covered, payload shape, expiry). `pauseForApproval` emits the first half and
 * `validateResume` checks the second, so an approval card cannot resume a run it does not belong to
 * or answer an ask that has gone stale. The model's `approved` boolean becomes an
 * `ApprovalDecision` through `resumeDecision`, and only then does the caller seal the approval token
 * with `signApproval` — the protocol layer never holds a signing key.
 *
 * ## What this module does not do
 *
 * It does not transport events (an HTTP/SSE binding is the host's), it does not draw them (the
 * closed component catalogue in `components.ts` is the renderer's contract), and it does not judge
 * whether the change set is worth approving: it checks shapes and order the way the protocol
 * defines them.
 */

import type { ApprovalDecision } from './approval.js';

/** A JSON value as AG-UI carries it in state, messages and interrupt metadata. */
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/**
 * One question the agent needs a person to answer before a run can continue.
 *
 * Mirrors AG-UI 1.0's `Interrupt`: `reason` is the routing hint (`cortex:approval` is this package's
 * custom reason, following the `<framework>:<name>` form), `message` is the human-readable prompt,
 * `responseSchema` is the JSON Schema a `resume` payload is checked against, and `expiresAt` is an
 * ISO-8601 instant after which a resume is stale.
 */
export type Interrupt = {
  readonly id: string;
  readonly reason: string;
  readonly message?: string;
  readonly toolCallId?: string;
  readonly responseSchema?: JsonValue;
  readonly expiresAt?: string;
  readonly metadata?: { readonly [key: string]: JsonValue };
};

/** A run's terminal outcome. A missing outcome on the wire reads as `success`. */
export type RunOutcome =
  | { readonly type: 'success' }
  | { readonly type: 'interrupt'; readonly interrupts: readonly Interrupt[] };

/** One RFC 6902 operation, restricted to the three the portal's state needs. */
export type JsonPatchOperation =
  | { readonly op: 'add'; readonly path: string; readonly value: JsonValue }
  | { readonly op: 'replace'; readonly path: string; readonly value: JsonValue }
  | { readonly op: 'remove'; readonly path: string };

/** Every event the fold understands. The union is closed. */
export type AguiEvent =
  | { readonly type: 'RUN_STARTED'; readonly threadId: string; readonly runId: string }
  | { readonly type: 'STEP_STARTED'; readonly stepName: string }
  | { readonly type: 'STEP_FINISHED'; readonly stepName: string }
  | { readonly type: 'STATE_SNAPSHOT'; readonly snapshot: JsonValue }
  | { readonly type: 'STATE_DELTA'; readonly delta: readonly JsonPatchOperation[] }
  | { readonly type: 'MESSAGES_SNAPSHOT'; readonly messages: readonly JsonValue[] }
  | {
      readonly type: 'RUN_FINISHED';
      readonly threadId: string;
      readonly runId: string;
      readonly outcome?: RunOutcome;
    }
  | { readonly type: 'RUN_ERROR'; readonly message: string };

/** What a client sends back to answer an interrupt. */
export type ResumeStatus = 'resolved' | 'cancelled';

/** One answer to one interrupt. */
export type ResumeEntry = {
  readonly interruptId: string;
  readonly status: ResumeStatus;
  readonly payload?: JsonValue;
};

/** The next input on a thread. Only the fields the resume check reads are named. */
export type ResumeInput = {
  readonly threadId: string;
  readonly resume?: readonly ResumeEntry[];
};

/** Every way a JSON Patch can be refused. Closed. */
export type JsonPatchProblemKind =
  'bad-op' | 'bad-path' | 'not-found' | 'bad-index' | 'out-of-range';

/** One named patch problem. */
export type JsonPatchProblem = {
  readonly kind: JsonPatchProblemKind;
  readonly path: string;
  readonly detail: string;
};

/** The result of applying a patch atomically. */
export type JsonPatchOutcome =
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly problems: readonly JsonPatchProblem[] };

/** Every way a run stream can be refused. Closed. */
export type AguiProblemKind =
  | 'not-an-array'
  | 'empty-run'
  | 'bad-event'
  | 'run-order'
  | 'step-order'
  | 'bad-patch'
  | 'bad-interrupt'
  | 'after-terminal';

/** One named stream problem. `index` is -1 when the fault is the whole value. */
export type AguiProblem = {
  readonly kind: AguiProblemKind;
  readonly index: number;
  readonly detail: string;
};

/** How a run ended. */
export type RunEnd =
  | { readonly kind: 'finished'; readonly outcome: RunOutcome }
  | { readonly kind: 'error'; readonly message: string };

/** A stream that checked out. */
export type FoldedRun = {
  readonly ok: true;
  readonly threadId: string;
  readonly runId: string;
  readonly state: JsonValue;
  readonly messages: readonly JsonValue[];
  readonly steps: readonly string[];
  readonly end: RunEnd;
};

/** The fold's verdict. */
export type FoldOutcome =
  FoldedRun | { readonly ok: false; readonly problems: readonly AguiProblem[] };

/** Every way a resume can be refused. Closed. */
export type ResumeProblemKind =
  | 'not-an-input'
  | 'not-paused'
  | 'wrong-thread'
  | 'missing-resume'
  | 'bad-entry'
  | 'unknown-interrupt'
  | 'duplicate-interrupt'
  | 'unexpected-payload'
  | 'bad-payload'
  | 'bad-amendment'
  | 'expired'
  | 'uncovered-interrupt';

/** One named resume problem. `index` is the resume entry's index, or -1 for the input as a whole. */
export type ResumeProblem = {
  readonly kind: ResumeProblemKind;
  readonly index: number;
  readonly detail: string;
};

/**
 * What a reviewer may change in the answer a paused run asked about: the approve-with-edits half
 * of the AG-UI interrupt contract, where the payload a person answers with is not only a yes or a
 * no but the content they would rather approve. Shape only — whether the answer is uncited or
 * cites a passage that was never offered is the proposal book's question, asked by
 * `decideProposal`. At least one field is present when the object is.
 */
export type ResumeAmendment = {
  readonly answer?: string;
  readonly citations?: readonly string[];
};

/** One answer after validation: a boolean the portal can render as a decision. */
export type ResolvedResume =
  | {
      readonly interruptId: string;
      readonly status: 'resolved';
      readonly approved: boolean;
      readonly amendment?: ResumeAmendment;
    }
  | { readonly interruptId: string; readonly status: 'cancelled' };

/** The resume check's verdict. */
export type ResumeOutcome =
  | { readonly ok: true; readonly entries: readonly ResolvedResume[] }
  | { readonly ok: false; readonly problems: readonly ResumeProblem[] };

/** What the portal knows before asking a human to approve a change set. */
export type ApprovalPrompt = {
  readonly id: string;
  readonly changeSetHash: string;
  readonly reason: string;
};

/** What a paused run exposes to the resume check. */
export type PausedRun = {
  readonly threadId: string;
  readonly interrupts: readonly Interrupt[];
};

/** The custom reason every approval ask carries, in AG-UI's `<framework>:<name>` form. */
export const APPROVAL_INTERRUPT_REASON = 'cortex:approval';

/**
 * The JSON Schema a `resume` payload for an approval must satisfy.
 *
 * `approved` is the decision; `amendment` is the optional approve-with-edits answer — an answer, a
 * citation list or both that the person would approve in place of what the proposer wrote. It is
 * absent from `required` because a plain approve or deny carries no edit, and `additionalProperties`
 * is closed on both objects so a client that invents a field learns from validation rather than
 * from a silently ignored key.
 */
export const APPROVAL_RESPONSE_SCHEMA: JsonValue = Object.freeze({
  type: 'object',
  properties: {
    approved: { type: 'boolean' },
    amendment: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        citations: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
  },
  required: ['approved'],
});

const AMENDMENT_FIELDS: readonly string[] = ['answer', 'citations'];

const INDEX = /^(0|[1-9][0-9]*)$/;
const BAD_ESCAPE = /~(?![01])/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function clone<T extends JsonValue>(value: T): T {
  return structuredClone(value) as T;
}

function patchProblem(
  kind: JsonPatchProblemKind,
  path: string,
  detail: string,
): { readonly ok: false; readonly problems: readonly JsonPatchProblem[] } {
  return { ok: false, problems: Object.freeze([Object.freeze({ kind, path, detail })]) };
}

/** Split a JSON Pointer into its unescaped tokens, or return undefined for a malformed pointer. */
function pointerTokens(path: string): string[] | undefined {
  if (path === '') return [];
  if (!path.startsWith('/')) return undefined;
  const raw = path.slice(1).split('/');
  if (raw.some((token) => BAD_ESCAPE.test(token))) return undefined;
  return raw.map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** Navigate one segment of a container, returning the child or a problem. */
function child(
  node: JsonValue,
  token: string,
  path: string,
):
  | { readonly ok: true; readonly value: JsonValue }
  | { readonly ok: false; readonly problems: readonly JsonPatchProblem[] } {
  if (Array.isArray(node)) {
    if (!INDEX.test(token))
      return patchProblem('bad-index', path, `"${token}" is not an array index`);
    const index = Number(token);
    if (index >= node.length) {
      return patchProblem('out-of-range', path, `index ${index} is past the end of the array`);
    }
    return { ok: true, value: node[index] as JsonValue };
  }
  if (isRecord(node)) {
    if (!Object.hasOwn(node, token)) {
      return patchProblem('not-found', path, `"${token}" is not a member`);
    }
    return { ok: true, value: node[token] as JsonValue };
  }
  return patchProblem('not-found', path, 'the path descends into a scalar');
}

/**
 * Apply RFC 6902 `add`, `replace` and `remove` operations to a copy of `document`.
 *
 * The patch is atomic: the first problem is returned and no partial result escapes. Array indices
 * are strict (`-` appends on `add` only), and pointer escapes must be well formed, so a patch cannot
 * silently write a different key than the one its author meant.
 */
export function applyJsonPatch(document: JsonValue, operations: unknown): JsonPatchOutcome {
  if (!Array.isArray(operations)) {
    return patchProblem('bad-op', '', 'a state delta must be an array of operations');
  }
  let current = clone(document);
  for (const raw of operations as readonly unknown[]) {
    if (!isRecord(raw)) return patchProblem('bad-op', '', 'an operation must be an object');
    const path = raw['path'];
    if (typeof path !== 'string') return patchProblem('bad-path', '', 'path must be a string');
    const tokens = pointerTokens(path);
    if (tokens === undefined) return patchProblem('bad-path', path, 'not a JSON Pointer');
    const op = raw['op'];
    if (op !== 'add' && op !== 'replace' && op !== 'remove') {
      return patchProblem('bad-op', path, `unsupported operation "${String(op)}"`);
    }
    const needsValue = op !== 'remove';
    if (needsValue && !Object.hasOwn(raw, 'value')) {
      return patchProblem('bad-op', path, `a "${op}" operation needs a value`);
    }
    const value = raw['value'] as JsonValue;
    if (tokens.length === 0) {
      if (op === 'remove')
        return patchProblem('bad-path', path, 'cannot remove the whole document');
      current = clone(value);
      continue;
    }
    let target = current;
    for (const token of tokens.slice(0, -1)) {
      const step = child(target, token, path);
      if (!step.ok) return step;
      target = step.value;
    }
    const leaf = tokens[tokens.length - 1] as string;
    if (Array.isArray(target)) {
      if (op === 'add' && leaf === '-') {
        target.push(clone(value));
        continue;
      }
      if (!INDEX.test(leaf))
        return patchProblem('bad-index', path, `"${leaf}" is not an array index`);
      const index = Number(leaf);
      if (op === 'add') {
        if (index > target.length) {
          return patchProblem('out-of-range', path, `index ${index} is past the end of the array`);
        }
        target.splice(index, 0, clone(value));
        continue;
      }
      if (index >= target.length) {
        return patchProblem('out-of-range', path, `index ${index} is past the end of the array`);
      }
      if (op === 'replace') target[index] = clone(value);
      else target.splice(index, 1);
      continue;
    }
    if (!isRecord(target)) return patchProblem('not-found', path, 'the parent is not a container');
    if (op === 'remove') {
      if (!Object.hasOwn(target, leaf))
        return patchProblem('not-found', path, `"${leaf}" is not a member`);
      delete target[leaf];
      continue;
    }
    target[leaf] = clone(value) as JsonValue;
  }
  return { ok: true, value: current };
}

function streamProblem(
  kind: AguiProblemKind,
  index: number,
  detail: string,
): { readonly ok: false; readonly problems: readonly AguiProblem[] } {
  return { ok: false, problems: Object.freeze([Object.freeze({ kind, index, detail })]) };
}

/** Validate one interrupt's shape, returning it frozen when it passes. */
function interruptOf(value: unknown): Interrupt | string {
  if (!isRecord(value)) return 'an interrupt must be an object';
  if (!nonBlankString(value['id'])) return 'an interrupt needs a non-blank id';
  if (!nonBlankString(value['reason'])) return 'an interrupt needs a non-blank reason';
  return Object.freeze({ ...value }) as unknown as Interrupt;
}

/**
 * Fold a run's events, checking the order the AG-UI contract requires and the state they write.
 *
 * The stream must start with `RUN_STARTED` and end with exactly one terminal event (`RUN_FINISHED`
 * or `RUN_ERROR`). Steps open and close in pairs, one at a time. `STATE_SNAPSHOT` replaces state and
 * `MESSAGES_SNAPSHOT` replaces messages (the specification forbids merging snapshots);
 * `STATE_DELTA` is applied atomically through `applyJsonPatch`. An interrupt outcome must snapshot
 * its state before finishing, which is what makes either replay or checkpoint resume see the same
 * run. A successful fold returns the final state, messages, completed steps and end.
 */
export function foldRun(events: unknown): FoldOutcome {
  if (!Array.isArray(events))
    return streamProblem('not-an-array', -1, 'a run is an array of events');
  const list = events as readonly unknown[];
  if (list.length === 0) return streamProblem('empty-run', -1, 'a run has at least RUN_STARTED');
  const first = list[0];
  if (
    !isRecord(first) ||
    first['type'] !== 'RUN_STARTED' ||
    !nonBlankString(first['threadId']) ||
    !nonBlankString(first['runId'])
  ) {
    return streamProblem(
      'run-order',
      0,
      'the first event must be RUN_STARTED with a threadId and runId',
    );
  }
  const threadId = first['threadId'] as string;
  const runId = first['runId'] as string;
  let state: JsonValue = null;
  let messages: readonly JsonValue[] = Object.freeze([]);
  const steps: string[] = [];
  let openStep: string | undefined;
  let sawSnapshot = false;
  let end: RunEnd | undefined;

  for (let index = 1; index < list.length; index += 1) {
    const event = list[index];
    if (!isRecord(event)) return streamProblem('bad-event', index, 'an event must be an object');
    const type = event['type'];
    if (type === 'RUN_STARTED') {
      return streamProblem('run-order', index, 'RUN_STARTED may appear only first');
    }
    if (type === 'STEP_STARTED') {
      if (!nonBlankString(event['stepName'])) {
        return streamProblem('step-order', index, 'STEP_STARTED needs a non-blank stepName');
      }
      if (openStep !== undefined) {
        return streamProblem('step-order', index, `step "${openStep}" is still open`);
      }
      openStep = event['stepName'] as string;
      continue;
    }
    if (type === 'STEP_FINISHED') {
      const stepName = event['stepName'];
      if (openStep === undefined || openStep !== stepName) {
        return streamProblem('step-order', index, 'STEP_FINISHED does not close the open step');
      }
      steps.push(openStep);
      openStep = undefined;
      continue;
    }
    if (type === 'STATE_SNAPSHOT') {
      if (!Object.hasOwn(event, 'snapshot')) {
        return streamProblem('bad-event', index, 'STATE_SNAPSHOT needs a snapshot');
      }
      state = clone(event['snapshot'] as JsonValue);
      sawSnapshot = true;
      continue;
    }
    if (type === 'STATE_DELTA') {
      const patched = applyJsonPatch(state, event['delta']);
      if (!patched.ok) {
        return streamProblem('bad-patch', index, patched.problems[0]!.detail);
      }
      state = patched.value;
      continue;
    }
    if (type === 'MESSAGES_SNAPSHOT') {
      const raw = event['messages'];
      if (!Array.isArray(raw)) {
        return streamProblem('bad-event', index, 'MESSAGES_SNAPSHOT needs an array of messages');
      }
      messages = Object.freeze(clone(raw as JsonValue[]));
      continue;
    }
    if (type === 'RUN_FINISHED') {
      if (index !== list.length - 1) {
        return streamProblem('after-terminal', index + 1, 'an event follows the terminal event');
      }
      if (event['threadId'] !== threadId || event['runId'] !== runId) {
        return streamProblem('run-order', index, 'RUN_FINISHED must name the run that started');
      }
      if (openStep !== undefined) {
        return streamProblem('step-order', index, `the run finished with step "${openStep}" open`);
      }
      const outcome = event['outcome'];
      if (outcome === undefined) {
        end = { kind: 'finished', outcome: Object.freeze({ type: 'success' }) };
        continue;
      }
      if (!isRecord(outcome))
        return streamProblem('bad-event', index, 'an outcome must be an object');
      if (outcome['type'] === 'success') {
        end = { kind: 'finished', outcome: Object.freeze({ type: 'success' }) };
        continue;
      }
      if (outcome['type'] !== 'interrupt') {
        return streamProblem(
          'bad-event',
          index,
          `unknown outcome type "${String(outcome['type'])}"`,
        );
      }
      const rawInterrupts = outcome['interrupts'];
      if (!Array.isArray(rawInterrupts) || rawInterrupts.length === 0) {
        return streamProblem(
          'bad-interrupt',
          index,
          'an interrupt outcome needs at least one interrupt',
        );
      }
      const interrupts: Interrupt[] = [];
      const seen = new Set<string>();
      for (const raw of rawInterrupts as readonly unknown[]) {
        const made = interruptOf(raw);
        if (typeof made === 'string') return streamProblem('bad-interrupt', index, made);
        if (seen.has(made.id)) {
          return streamProblem('bad-interrupt', index, `duplicate interrupt id "${made.id}"`);
        }
        seen.add(made.id);
        interrupts.push(made);
      }
      if (!sawSnapshot) {
        return streamProblem(
          'bad-interrupt',
          index,
          'an interrupt run must snapshot its state first',
        );
      }
      end = {
        kind: 'finished',
        outcome: Object.freeze({ type: 'interrupt', interrupts: Object.freeze(interrupts) }),
      };
      continue;
    }
    if (type === 'RUN_ERROR') {
      if (index !== list.length - 1) {
        return streamProblem('after-terminal', index + 1, 'an event follows the terminal event');
      }
      if (!nonBlankString(event['message'])) {
        return streamProblem('bad-event', index, 'RUN_ERROR needs a non-blank message');
      }
      end = { kind: 'error', message: event['message'] as string };
      continue;
    }
    return streamProblem('bad-event', index, `unknown event type "${String(type)}"`);
  }
  if (end === undefined) {
    return streamProblem('run-order', list.length, 'the run has no RUN_FINISHED or RUN_ERROR');
  }
  return { ok: true, threadId, runId, state, messages, steps: Object.freeze(steps), end };
}

/** The interrupts a folded run is waiting on, or an empty list when it is not paused. */
export function interruptsOf(folded: FoldOutcome): readonly Interrupt[] {
  if (!folded.ok || folded.end.kind !== 'finished' || folded.end.outcome.type !== 'interrupt') {
    return Object.freeze([]);
  }
  return folded.end.outcome.interrupts;
}

/**
 * Build the interrupt that asks a human to approve a change set.
 */
export function approvalInterrupt(
  prompt: ApprovalPrompt,
  options?: { readonly expiresAt?: string },
): Interrupt {
  if (!nonBlankString(prompt.id)) throw new Error('an approval prompt needs a non-blank id');
  if (!nonBlankString(prompt.changeSetHash)) {
    throw new Error('an approval prompt needs a non-blank changeSetHash');
  }
  const base = {
    id: prompt.id,
    reason: APPROVAL_INTERRUPT_REASON,
    message: `Approve change set ${prompt.changeSetHash.slice(0, 12)}: ${prompt.reason}`,
    responseSchema: APPROVAL_RESPONSE_SCHEMA,
    metadata: Object.freeze({ changeSetHash: prompt.changeSetHash }),
  };
  if (options?.expiresAt === undefined) return Object.freeze(base);
  return Object.freeze({ ...base, expiresAt: options.expiresAt });
}

/**
 * The event stream of a run that pauses for one approval: start, snapshot the state the resume
 * needs, then finish with the interrupt. Feeding this array to `foldRun` gives a paused run whose
 * `interruptsOf` are exactly the ask.
 */
export function pauseForApproval(input: {
  readonly threadId: string;
  readonly runId: string;
  readonly state: JsonValue;
  readonly prompt: ApprovalPrompt;
  readonly expiresAt?: string;
}): readonly AguiEvent[] {
  const interrupt = approvalInterrupt(
    input.prompt,
    input.expiresAt === undefined ? undefined : { expiresAt: input.expiresAt },
  );
  return Object.freeze([
    Object.freeze({ type: 'RUN_STARTED' as const, threadId: input.threadId, runId: input.runId }),
    Object.freeze({ type: 'STATE_SNAPSHOT' as const, snapshot: clone(input.state) }),
    Object.freeze({
      type: 'RUN_FINISHED' as const,
      threadId: input.threadId,
      runId: input.runId,
      outcome: Object.freeze({
        type: 'interrupt' as const,
        interrupts: Object.freeze([interrupt]),
      }),
    }),
  ]);
}

function resumeProblem(
  kind: ResumeProblemKind,
  index: number,
  detail: string,
): { readonly ok: false; readonly problems: readonly ResumeProblem[] } {
  return { ok: false, problems: Object.freeze([Object.freeze({ kind, index, detail })]) };
}

type AmendmentRead =
  | { readonly ok: true; readonly amendment: ResumeAmendment }
  | { readonly ok: false; readonly detail: string };

/**
 * Read the shape of one resume amendment: an object over `answer` and `citations` only, carrying
 * at least one of them, a non-blank answer when present and a non-blank citation list when
 * present. Content — whether a citation was offered, whether the edit changes anything, whether a
 * denial may edit at all — belongs to `decideProposal`, which owns the proposal's offered set.
 */
function readAmendment(raw: unknown): AmendmentRead {
  if (!isRecord(raw)) return { ok: false, detail: 'an amendment must be an object' };
  for (const key of Object.keys(raw)) {
    if (!AMENDMENT_FIELDS.includes(key)) {
      return { ok: false, detail: `amendment has unexpected field "${key}"` };
    }
  }
  const answer = raw['answer'];
  const citations = raw['citations'];
  if (answer === undefined && citations === undefined) {
    return { ok: false, detail: 'an amendment needs an answer or citations' };
  }
  if (answer !== undefined && !nonBlankString(answer)) {
    return { ok: false, detail: 'an amendment answer must be a non-blank string' };
  }
  let listed: readonly string[] | undefined;
  if (citations !== undefined) {
    if (!Array.isArray(citations)) {
      return { ok: false, detail: 'amendment citations must be an array' };
    }
    const kept: string[] = [];
    for (const item of citations) {
      if (!nonBlankString(item)) {
        return { ok: false, detail: 'every amended citation must be a non-blank string' };
      }
      kept.push(item);
    }
    listed = Object.freeze(kept);
  }
  return {
    ok: true,
    amendment: Object.freeze({
      ...(answer === undefined ? {} : { answer }),
      ...(listed === undefined ? {} : { citations: listed }),
    }),
  };
}

/**
 * Check the `resume` half of the AG-UI interrupt contract before a decision is acted on.
 *
 * Implements the specification's rules as named refusals: the input must be an object on the paused
 * thread; the resume array must be non-empty and address every open interrupt exactly once; each
 * entry's status is `resolved` or `cancelled`; a `cancelled` entry carries no payload; a `resolved`
 * entry for an approval interrupt carries `{ approved: boolean }` and, for an approve-with-edits
 * answer, an `amendment` whose shape `readAmendment` reads (`bad-amendment` when it does not, and
 * a denial cannot carry one); and an entry whose interrupt has an `expiresAt` at or before `nowIso`
 * is stale. Nothing is signed here — an approved result is handed to `signApproval` by the caller
 * that holds the key.
 */
export function validateResume(input: unknown, paused: PausedRun, nowIso: string): ResumeOutcome {
  if (!isRecord(input))
    return resumeProblem('not-an-input', -1, 'a resume input must be an object');
  if (paused.interrupts.length === 0) {
    return resumeProblem('not-paused', -1, 'the paused run has no open interrupt');
  }
  if (input['threadId'] !== paused.threadId) {
    return resumeProblem('wrong-thread', -1, 'a resume must stay on the paused thread');
  }
  const resume = input['resume'];
  if (!Array.isArray(resume) || resume.length === 0) {
    return resumeProblem('missing-resume', -1, 'a paused thread needs a non-empty resume array');
  }
  const byId = new Map(paused.interrupts.map((interrupt) => [interrupt.id, interrupt]));
  const answered = new Set<string>();
  const entries: ResolvedResume[] = [];
  const now = Date.parse(nowIso);
  for (let index = 0; index < resume.length; index += 1) {
    const raw = resume[index];
    if (!isRecord(raw))
      return resumeProblem('bad-entry', index, 'a resume entry must be an object');
    const interruptId = raw['interruptId'];
    if (!nonBlankString(interruptId)) {
      return resumeProblem('bad-entry', index, 'a resume entry needs a non-blank interruptId');
    }
    const status = raw['status'];
    if (status !== 'resolved' && status !== 'cancelled') {
      return resumeProblem('bad-entry', index, 'status must be resolved or cancelled');
    }
    const interrupt = byId.get(interruptId);
    if (interrupt === undefined) {
      return resumeProblem('unknown-interrupt', index, `no open interrupt has id "${interruptId}"`);
    }
    if (answered.has(interruptId)) {
      return resumeProblem(
        'duplicate-interrupt',
        index,
        `interrupt "${interruptId}" is answered twice`,
      );
    }
    if (interrupt.expiresAt !== undefined && !(now < Date.parse(interrupt.expiresAt))) {
      return resumeProblem('expired', index, `interrupt "${interruptId}" has expired`);
    }
    answered.add(interruptId);
    const payload = raw['payload'];
    if (status === 'cancelled') {
      if (payload !== undefined) {
        return resumeProblem('unexpected-payload', index, 'a cancelled entry carries no payload');
      }
      entries.push(Object.freeze({ interruptId, status: 'cancelled' as const }));
      continue;
    }
    if (!isRecord(payload) || typeof payload['approved'] !== 'boolean') {
      return resumeProblem(
        'bad-payload',
        index,
        'a resolved approval payload needs { approved: boolean }',
      );
    }
    const rawAmendment = payload['amendment'];
    let amendment: ResumeAmendment | undefined;
    if (rawAmendment !== undefined) {
      if (payload['approved'] !== true) {
        return resumeProblem('bad-amendment', index, 'a denial cannot carry an amendment');
      }
      const read = readAmendment(rawAmendment);
      if (!read.ok) return resumeProblem('bad-amendment', index, read.detail);
      amendment = read.amendment;
    }
    entries.push(
      Object.freeze({
        interruptId,
        status: 'resolved' as const,
        approved: payload['approved'],
        ...(amendment === undefined ? {} : { amendment }),
      }),
    );
  }
  const untouched = paused.interrupts.find((interrupt) => !answered.has(interrupt.id));
  if (untouched !== undefined) {
    return resumeProblem('uncovered-interrupt', -1, `interrupt "${untouched.id}" is unanswered`);
  }
  return { ok: true, entries: Object.freeze(entries) };
}

/**
 * Turn a validated answer into the decision an approval token records.
 *
 * A cancelled entry has no decision: the human walked away, so nothing is sealed and nothing is
 * recorded. A resolved entry maps its `approved` boolean to `approve` or `deny`.
 */
export function resumeDecision(entry: ResolvedResume): ApprovalDecision | undefined {
  if (entry.status === 'cancelled') return undefined;
  return entry.approved ? 'approve' : 'deny';
}

/**
 * The edit a validated answer carries, or undefined when the person answered without one.
 *
 * The amendment is returned as validated by `validateResume` — shape only. A caller hands it to
 * the proposal book, which checks the offered set and records it as the immutable amendment.
 */
export function resumeAmendment(entry: ResolvedResume): ResumeAmendment | undefined {
  return entry.status === 'resolved' ? entry.amendment : undefined;
}
