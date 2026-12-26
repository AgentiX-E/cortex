import { describe, expect, it } from 'vitest';

import {
  APPROVAL_QUEUE_VERSION,
  EMPTY_APPROVAL_STATE,
  emptyQueue,
  enqueueApproval,
  parseQueue,
  pendingApprovals,
  resolveApproval,
  serialiseQueue,
  type ApprovalQueue,
  type QueueEntry,
} from '../index.js';

const KEY = 'queue-test-key';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function ask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    interruptId: 'ask-1',
    threadId: 'thread-1',
    runId: 'run-1',
    changeSetHash: HASH_A,
    reason: 'merge the pending change set',
    openedAt: '2026-12-26T00:00:00Z',
    ...overrides,
  };
}

function resolution(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    interruptId: 'ask-1',
    decision: 'approve',
    actor: 'reviewer',
    reason: 'checked the diff',
    at: '2026-12-26T01:00:00Z',
    ...overrides,
  };
}

function withAsk(overrides: Record<string, unknown> = {}): ApprovalQueue {
  const outcome = enqueueApproval(emptyQueue(), ask(overrides));
  if (!outcome.ok) throw new Error('fixture ask was refused');
  return outcome.queue;
}

function entryOf(queue: ApprovalQueue, id = 'ask-1'): QueueEntry {
  const found = queue.entries.find((entry) => entry.interruptId === id);
  if (found === undefined) throw new Error('fixture entry is missing');
  return found;
}

describe('emptyQueue and pendingApprovals', () => {
  it('starts with the current version, no entries and the empty applied state', () => {
    const queue = emptyQueue();
    expect(queue.version).toBe(APPROVAL_QUEUE_VERSION);
    expect(queue.entries).toEqual([]);
    expect(queue.state).toEqual(EMPTY_APPROVAL_STATE);
    expect(pendingApprovals(queue)).toEqual([]);
  });

  it('lists only pending entries, in admission order', () => {
    const first = enqueueApproval(emptyQueue(), ask());
    if (!first.ok) throw new Error('first ask refused');
    const second = enqueueApproval(first.queue, ask({ interruptId: 'ask-2' }));
    if (!second.ok) throw new Error('second ask refused');
    const resolved = resolveApproval(second.queue, resolution(), KEY);
    if (!resolved.ok) throw new Error('resolution refused');
    const pending = pendingApprovals(resolved.queue);
    expect(pending.map((entry) => entry.interruptId)).toEqual(['ask-2']);
    expect(pending[0]!.status).toBe('pending');
  });
});

describe('enqueueApproval', () => {
  it('admits a valid ask as a frozen pending entry without carrying an expiresAt', () => {
    const outcome = enqueueApproval(emptyQueue(), ask());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.entry).toMatchObject({
      interruptId: 'ask-1',
      threadId: 'thread-1',
      runId: 'run-1',
      changeSetHash: HASH_A,
      reason: 'merge the pending change set',
      openedAt: '2026-12-26T00:00:00Z',
      status: 'pending',
    });
    expect('expiresAt' in outcome.entry).toBe(false);
    expect(Object.isFrozen(outcome.entry)).toBe(true);
    expect(Object.isFrozen(outcome.queue.entries)).toBe(true);
    expect(outcome.queue.entries).toHaveLength(1);
  });

  it('keeps an expiresAt that parses as an instant', () => {
    const outcome = enqueueApproval(emptyQueue(), ask({ expiresAt: '2026-12-27T00:00:00Z' }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.entry.expiresAt).toBe('2026-12-27T00:00:00Z');
  });

  it('refuses a non-object ask', () => {
    const outcome = enqueueApproval(emptyQueue(), 'ask-1');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems[0]!.kind).toBe('bad-field');
    expect(outcome.problems[0]!.detail).toContain('must be an object');
  });

  it('names an unexpected field and a missing field in one verdict', () => {
    const outcome = enqueueApproval(
      emptyQueue(),
      ask({ extra: true, reason: '   ', threadId: undefined }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const kinds = outcome.problems.map((problem) => problem.kind);
    expect(kinds.every((kind) => kind === 'missing-field' || kind === 'bad-field')).toBe(true);
    expect(
      outcome.problems.some((problem) => problem.detail.includes('unexpected field "extra"')),
    ).toBe(true);
    expect(
      outcome.problems.filter((problem) => problem.kind === 'missing-field').map((p) => p.detail),
    ).toEqual(['"threadId" must be a non-blank string', '"reason" must be a non-blank string']);
  });

  it('refuses a changeSetHash that is not 64 lowercase hex characters', () => {
    const outcome = enqueueApproval(emptyQueue(), ask({ changeSetHash: 'A'.repeat(64) }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems).toEqual([
      {
        kind: 'bad-field',
        detail: 'changeSetHash must be 64 lowercase hex characters',
      },
    ]);
  });

  it('treats a blank changeSetHash as missing rather than as a bad hash', () => {
    const outcome = enqueueApproval(emptyQueue(), ask({ changeSetHash: ' ' }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems.map((problem) => problem.kind)).toEqual(['missing-field']);
  });

  it('refuses an expiresAt that does not parse as an instant', () => {
    for (const expiresAt of ['not-a-date', 3600]) {
      const outcome = enqueueApproval(emptyQueue(), ask({ expiresAt }));
      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.problems).toEqual([
        {
          kind: 'bad-field',
          detail: 'expiresAt must be an ISO-8601 instant when present',
        },
      ]);
    }
  });

  it('refuses a second ask with an interrupt id already in the queue', () => {
    const first = withAsk();
    const outcome = enqueueApproval(first, ask({ changeSetHash: HASH_B }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems).toEqual([
      { kind: 'duplicate-interrupt', detail: 'an approval with id "ask-1" already exists' },
    ]);
    expect(first.entries).toHaveLength(1);
  });
});

describe('resolveApproval', () => {
  it('seals and applies an approval decision, resolving the entry', () => {
    const queue = withAsk();
    const outcome = resolveApproval(queue, resolution(), KEY);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.replay).toBe(false);
    expect(outcome.decision).toBe('approve');
    expect(outcome.entry).toMatchObject({
      interruptId: 'ask-1',
      status: 'resolved',
      decision: 'approve',
      resolvedAt: '2026-12-26T01:00:00Z',
    });
    expect(outcome.queue).not.toBe(queue);
    expect(outcome.queue.state.applied).toHaveLength(1);
    expect(outcome.queue.state.applied[0]).toMatchObject({ id: 'ask-1', decision: 'approve' });
    expect(outcome.queue.state.applied[0]!.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(queue.entries[0]!.status).toBe('pending');
  });

  it('keeps the other entries untouched while resolving one', () => {
    const first = enqueueApproval(emptyQueue(), ask());
    if (!first.ok) throw new Error('first ask refused');
    const second = enqueueApproval(first.queue, ask({ interruptId: 'ask-2' }));
    if (!second.ok) throw new Error('second ask refused');
    const outcome = resolveApproval(second.queue, resolution({ decision: 'deny' }), KEY);
    if (!outcome.ok) throw new Error('resolution refused');
    expect(entryOf(outcome.queue, 'ask-1').decision).toBe('deny');
    expect(entryOf(outcome.queue, 'ask-2').status).toBe('pending');
  });

  it('replays the same decision as the very same queue object', () => {
    const first = resolveApproval(withAsk(), resolution(), KEY);
    if (!first.ok) throw new Error('first resolution refused');
    const again = resolveApproval(first.queue, resolution(), KEY);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.replay).toBe(true);
    expect(again.queue).toBe(first.queue);
    expect(again.decision).toBe('approve');
    expect(again.queue.state.applied).toHaveLength(1);
  });

  it('refuses the opposite decision on a resolved entry as a conflict', () => {
    const first = resolveApproval(withAsk(), resolution(), KEY);
    if (!first.ok) throw new Error('first resolution refused');
    const opposite = resolveApproval(first.queue, resolution({ decision: 'deny' }), KEY);
    expect(opposite.ok).toBe(false);
    if (opposite.ok) return;
    expect(opposite.problems[0]!.kind).toBe('decision-conflict');
    expect(opposite.problems[0]!.detail).toContain('already resolved the other way');
  });

  it('surfaces an applied-approval conflict when the state records another payload for the id', () => {
    const queue: ApprovalQueue = {
      ...withAsk(),
      state: {
        applied: [{ id: 'ask-1', decision: 'deny', digest: '0'.repeat(64) }],
      },
    };
    const outcome = resolveApproval(queue, resolution(), KEY);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems[0]!.kind).toBe('approval-conflict');
    expect(outcome.problems[0]!.detail).toContain('already recorded with a different payload');
  });

  it('refuses an unknown interrupt id', () => {
    const outcome = resolveApproval(emptyQueue(), resolution(), KEY);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems).toEqual([
      { kind: 'unknown-interrupt', detail: 'no approval has id "ask-1"' },
    ]);
  });

  it('refuses a non-object resolution', () => {
    const outcome = resolveApproval(emptyQueue(), null, KEY);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problems[0]!.detail).toBe('a resolution must be an object');
  });

  it('names an unexpected field and a missing field in one verdict', () => {
    const outcome = resolveApproval(
      withAsk(),
      resolution({ note: 'extra', actor: '', decision: 'maybe' }),
      KEY,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    const details = outcome.problems.map((problem) => problem.detail);
    expect(details).toContain('unexpected field "note"');
    expect(details).toContain('"actor" must be a non-blank string');
    expect(details).toContain('decision must be approve or deny');
    expect(outcome.problems.find((problem) => problem.detail.includes('actor'))!.kind).toBe(
      'missing-field',
    );
  });

  it('refuses a non-object or malformed resolution before looking up the entry', () => {
    for (const request of [[1], { interruptId: 'ask-1' }, { ...resolution(), decision: 7 }]) {
      const outcome = resolveApproval(withAsk(), request, KEY);
      expect(outcome.ok).toBe(false);
    }
  });
});

describe('parseQueue and serialiseQueue', () => {
  it('round-trips a queue holding pending and resolved entries and the applied state', () => {
    const pending = enqueueApproval(emptyQueue(), ask({ expiresAt: '2026-12-27T00:00:00Z' }));
    if (!pending.ok) throw new Error('pending ask refused');
    const second = enqueueApproval(pending.queue, ask({ interruptId: 'ask-2' }));
    if (!second.ok) throw new Error('second ask refused');
    const resolved = resolveApproval(second.queue, resolution({ interruptId: 'ask-2' }), KEY);
    if (!resolved.ok) throw new Error('resolution refused');
    const text = serialiseQueue(resolved.queue);
    expect(text.endsWith('\n')).toBe(true);
    expect(parseQueue(text)).toEqual(resolved.queue);
    const parsed = parseQueue(text);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.entries[0])).toBe(true);
  });

  it('refuses text that is not JSON and JSON that is not a queue object', () => {
    expect(() => parseQueue('{')).toThrow('approval queue is not valid JSON');
    expect(() => parseQueue('[]')).toThrow('an approval queue must be a JSON object');
    expect(() => parseQueue('{"version":2,"entries":[],"state":{"applied":[]}}')).toThrow(
      'an approval queue must have version 1',
    );
    expect(() => parseQueue('{"version":1,"entries":{},"state":{"applied":[]}}')).toThrow(
      'approval queue entries must be an array',
    );
  });

  it('refuses a malformed entry with the entry index named', () => {
    const base = JSON.parse(serialiseQueue(withAsk())) as Record<string, unknown>;
    const entry = (base['entries'] as Record<string, unknown>[])[0]!;
    const broken: [unknown, string][] = [
      ['not-an-object', 'entry 0 must be an object'],
      [{ ...entry, extra: true }, 'entry 0 has unexpected field "extra"'],
      [{ ...entry, reason: '' }, 'entry 0 field "reason" must be a non-blank string'],
      [{ ...entry, changeSetHash: 'zz' }, 'entry 0 field "changeSetHash" must be 64 lowercase'],
      [{ ...entry, status: 'done' }, 'entry 0 field "status" must be pending or resolved'],
      [{ ...entry, expiresAt: 'never' }, 'entry 0 field "expiresAt" must be an ISO-8601 instant'],
      [{ ...entry, decision: 'approve' }, 'entry 0 is pending'],
      [
        { ...entry, status: 'resolved', decision: 'maybe', resolvedAt: '2026-12-26T01:00:00Z' },
        'entry 0 is resolved and needs a decision',
      ],
      [
        { ...entry, status: 'resolved', decision: 'approve', resolvedAt: '' },
        'entry 0 is resolved and needs a non-blank resolvedAt',
      ],
    ];
    for (const [value, message] of broken) {
      const text = JSON.stringify({ ...base, entries: [value] });
      expect(() => parseQueue(text)).toThrow(message);
    }
  });

  it('refuses repeated interrupt ids in the persisted entries', () => {
    const base = JSON.parse(serialiseQueue(withAsk())) as Record<string, unknown>;
    const entry = (base['entries'] as Record<string, unknown>[])[0]!;
    const text = JSON.stringify({ ...base, entries: [entry, entry] });
    expect(() => parseQueue(text)).toThrow('approval queue repeats interrupt id "ask-1"');
  });

  it('refuses a malformed state with the record index named', () => {
    const base = JSON.parse(serialiseQueue(withAsk())) as Record<string, unknown>;
    const broken: [unknown, string][] = [
      [null, 'approval queue state must be an object'],
      [{ applied: 'none' }, 'approval queue state.applied must be an array'],
      [{ applied: ['x'] }, 'state record 0 must be an object'],
      [{ applied: [{ id: '', decision: 'approve', digest: HASH_A }] }, 'record 0 field "id"'],
      [
        { applied: [{ id: 'ask-1', decision: 'approve', digest: 'zz' }] },
        'record 0 field "digest"',
      ],
      [
        { applied: [{ id: 'ask-1', decision: 'maybe', digest: HASH_A }] },
        'record 0 field "decision"',
      ],
    ];
    for (const [state, message] of broken) {
      const text = JSON.stringify({ ...base, state });
      expect(() => parseQueue(text)).toThrow(message);
    }
  });
});
