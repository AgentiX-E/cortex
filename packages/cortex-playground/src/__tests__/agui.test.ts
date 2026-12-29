import { describe, expect, it } from 'vitest';

import {
  APPROVAL_INTERRUPT_REASON,
  APPROVAL_RESPONSE_SCHEMA,
  applyJsonPatch,
  approvalInterrupt,
  foldRun,
  interruptsOf,
  pauseForApproval,
  resumeAmendment,
  resumeDecision,
  validateResume,
  type AguiEvent,
  type Interrupt,
  type JsonValue,
  type ResumeEntry,
} from '../index.js';

const HASH = 'b'.repeat(64);
const PROMPT = { id: 'approval-1', changeSetHash: HASH, reason: 'merge the rule change' } as const;

function paused(interrupts: readonly Interrupt[], threadId = 'thread-1') {
  return { threadId, interrupts };
}

describe('applying a JSON Patch state delta', () => {
  it('adds, replaces and removes members and array elements', () => {
    const document: JsonValue = { a: { b: [1, 2, 3] }, keep: true };
    const outcome = applyJsonPatch(document, [
      { op: 'add', path: '/a/c', value: 'new' },
      { op: 'replace', path: '/a/b/1', value: 20 },
      { op: 'add', path: '/a/b/-', value: 4 },
      { op: 'add', path: '/a/b/0', value: 0 },
      { op: 'remove', path: '/a/b/2' },
      { op: 'remove', path: '/keep' },
    ]);
    expect(outcome).toEqual({ ok: true, value: { a: { b: [0, 1, 3, 4], c: 'new' } } });
    expect(document).toEqual({ a: { b: [1, 2, 3] }, keep: true });
  });

  it('replaces the whole document with an empty pointer and unescapes pointer tokens', () => {
    expect(applyJsonPatch({ old: 1 }, [{ op: 'replace', path: '', value: [1] }])).toEqual({
      ok: true,
      value: [1],
    });
    expect(applyJsonPatch({}, [{ op: 'add', path: '/a~1b~0c', value: 1 }])).toEqual({
      ok: true,
      value: { 'a/b~c': 1 },
    });
    expect(applyJsonPatch({ x: 1 }, [])).toEqual({ ok: true, value: { x: 1 } });
  });

  it('refuses a malformed operation, path or value by name', () => {
    const cases: Array<[unknown, string]> = [
      ['nope', 'bad-op'],
      [[1], 'bad-op'],
      [[{ op: 'add', path: 7, value: 1 }], 'bad-path'],
      [[{ op: 'add', path: 'noleading', value: 1 }], 'bad-path'],
      [[{ op: 'add', path: '/~2', value: 1 }], 'bad-path'],
      [[{ op: 'copy', path: '/a' }], 'bad-op'],
      [[{ op: 'add', path: '/a' }], 'bad-op'],
      [[{ op: 'remove', path: '' }], 'bad-path'],
    ];
    for (const [operations, kind] of cases) {
      const outcome = applyJsonPatch({ a: 1 }, operations);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.problems[0]?.kind).toBe(kind);
    }
  });

  it('refuses a path that does not exist, a bad index or a scalar parent', () => {
    const cases: Array<[JsonValue, unknown, string]> = [
      [5, [{ op: 'add', path: '/a', value: 1 }], 'not-found'],
      [{ a: 5 }, [{ op: 'replace', path: '/a/b', value: 1 }], 'not-found'],
      [{ a: [1] }, [{ op: 'replace', path: '/a/x', value: 1 }], 'bad-index'],
      [{ a: [1] }, [{ op: 'replace', path: '/a/05', value: 1 }], 'bad-index'],
      [{ a: [1] }, [{ op: 'replace', path: '/a/1', value: 1 }], 'out-of-range'],
      [{ a: [1] }, [{ op: 'add', path: '/a/2', value: 1 }], 'out-of-range'],
      [{ a: [1] }, [{ op: 'remove', path: '/a/1' }], 'out-of-range'],
      [{ a: [1] }, [{ op: 'add', path: '/a/0/b', value: 1 }], 'not-found'],
      [{ a: [1] }, [{ op: 'replace', path: '/a/x/b', value: 1 }], 'bad-index'],
      [{ a: [1] }, [{ op: 'replace', path: '/a/5/b', value: 1 }], 'out-of-range'],
      [{ a: {} }, [{ op: 'replace', path: '/a/missing/b', value: 1 }], 'not-found'],
      [{ a: 5 }, [{ op: 'replace', path: '/a/b/c', value: 1 }], 'not-found'],
      [{ a: {} }, [{ op: 'remove', path: '/a/missing' }], 'not-found'],
    ];
    for (const [document, operations, kind] of cases) {
      const outcome = applyJsonPatch(document, operations);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.problems[0]?.kind).toBe(kind);
    }
  });
});

describe('folding an AG-UI run', () => {
  it('folds steps, snapshot, delta and messages into the final state', () => {
    const events: AguiEvent[] = [
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      { type: 'STEP_STARTED', stepName: 'ingest' },
      { type: 'STEP_FINISHED', stepName: 'ingest' },
      { type: 'STATE_SNAPSHOT', snapshot: { approvals: [] } },
      { type: 'STATE_DELTA', delta: [{ op: 'add', path: '/approvals/-', value: { id: 'a' } }] },
      { type: 'MESSAGES_SNAPSHOT', messages: [{ role: 'user', content: 'hi' }] },
      { type: 'RUN_FINISHED', threadId: 't', runId: 'r' },
    ];
    const folded = foldRun(events);
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    expect(folded.state).toEqual({ approvals: [{ id: 'a' }] });
    expect(folded.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(folded.steps).toEqual(['ingest']);
    expect(folded.end).toEqual({ kind: 'finished', outcome: { type: 'success' } });
    expect(interruptsOf(folded)).toEqual([]);
  });

  it('reads an explicit success outcome as success and a run error as its message', () => {
    const ok = foldRun([
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      { type: 'RUN_FINISHED', threadId: 't', runId: 'r', outcome: { type: 'success' } },
    ]);
    expect(ok.ok && ok.end).toEqual({ kind: 'finished', outcome: { type: 'success' } });

    const failed = foldRun([
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      { type: 'RUN_ERROR', message: 'the model refused' },
    ]);
    expect(failed.ok && failed.end).toEqual({ kind: 'error', message: 'the model refused' });
  });

  it('folds a pause for approval and exposes its interrupt', () => {
    const events = pauseForApproval({
      threadId: 't',
      runId: 'r',
      state: { approvals: [] },
      prompt: PROMPT,
    });
    expect(events).toHaveLength(3);
    const folded = foldRun(events);
    expect(folded.ok).toBe(true);
    const pending = interruptsOf(folded);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.id).toBe('approval-1');
    expect(pending[0]?.reason).toBe(APPROVAL_INTERRUPT_REASON);
    expect(pending[0]?.responseSchema).toEqual(APPROVAL_RESPONSE_SCHEMA);

    const expiring = pauseForApproval({
      threadId: 't',
      runId: 'r',
      state: {},
      prompt: PROMPT,
      expiresAt: '2026-12-27T00:00:00Z',
    });
    const expiringFolded = foldRun(expiring);
    expect(interruptsOf(expiringFolded)[0]?.expiresAt).toBe('2026-12-27T00:00:00Z');
  });

  it('refuses malformed streams with a named kind and index', () => {
    const cases: Array<[unknown, string, number]> = [
      [{}, 'not-an-array', -1],
      [[], 'empty-run', -1],
      [[{ type: 'STEP_STARTED', stepName: 'x' }], 'run-order', 0],
      [[{ type: 'RUN_STARTED', threadId: '', runId: 'r' }], 'run-order', 0],
      [[{ type: 'RUN_STARTED', threadId: 't', runId: 'r' }], 'run-order', 1],
      [[{ type: 'RUN_STARTED', threadId: 't', runId: 'r' }, 7], 'bad-event', 1],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
        ],
        'run-order',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'STEP_STARTED', stepName: '' },
        ],
        'step-order',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'STEP_STARTED', stepName: 'a' },
          { type: 'STEP_STARTED', stepName: 'b' },
        ],
        'step-order',
        2,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'STEP_FINISHED', stepName: 'a' },
        ],
        'step-order',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'STEP_STARTED', stepName: 'a' },
          { type: 'RUN_FINISHED', threadId: 't', runId: 'r' },
        ],
        'step-order',
        2,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_FINISHED', threadId: 't', runId: 'other' },
        ],
        'run-order',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_FINISHED', threadId: 't', runId: 'r' },
          { type: 'RUN_ERROR', message: 'late' },
        ],
        'after-terminal',
        2,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_FINISHED', threadId: 't', runId: 'r', outcome: 7 },
        ],
        'bad-event',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_FINISHED', threadId: 't', runId: 'r', outcome: { type: 'weird' } },
        ],
        'bad-event',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'STEP_STARTED', stepName: 'a' },
          { type: 'STEP_FINISHED', stepName: 'b' },
        ],
        'step-order',
        2,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_ERROR', message: 'bad' },
          { type: 'RUN_ERROR', message: 'again' },
        ],
        'after-terminal',
        2,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'RUN_ERROR', message: '  ' },
        ],
        'bad-event',
        1,
      ],
      [
        [{ type: 'RUN_STARTED', threadId: 't', runId: 'r' }, { type: 'STATE_SNAPSHOT' }],
        'bad-event',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'STATE_DELTA', delta: [{ op: 'remove', path: '' }] },
        ],
        'bad-patch',
        1,
      ],
      [
        [
          { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
          { type: 'MESSAGES_SNAPSHOT', messages: 'nope' },
        ],
        'bad-event',
        1,
      ],
      [
        [{ type: 'RUN_STARTED', threadId: 't', runId: 'r' }, { type: 'SOMETHING_ELSE' }],
        'bad-event',
        1,
      ],
    ];
    for (const [events, kind, index] of cases) {
      const folded = foldRun(events);
      expect(folded.ok).toBe(false);
      if (!folded.ok) {
        expect(folded.problems[0]?.kind).toBe(kind);
        expect(folded.problems[0]?.index).toBe(index);
      }
    }
  });

  it('refuses interrupts that are empty, malformed, duplicated or unsnapshotted', () => {
    const finish = (outcome: unknown) => [
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      { type: 'STATE_SNAPSHOT', snapshot: {} },
      { type: 'RUN_FINISHED', threadId: 't', runId: 'r', outcome },
    ];
    const bad: unknown[] = [
      { type: 'interrupt', interrupts: [] },
      { type: 'interrupt', interrupts: 'x' },
      { type: 'interrupt', interrupts: [7] },
      { type: 'interrupt', interrupts: [{ id: '', reason: 'r' }] },
      { type: 'interrupt', interrupts: [{ id: 'a', reason: '' }] },
      {
        type: 'interrupt',
        interrupts: [
          { id: 'a', reason: 'r' },
          { id: 'a', reason: 'r' },
        ],
      },
    ];
    for (const outcome of bad) {
      const folded = foldRun(finish(outcome));
      expect(folded.ok).toBe(false);
      if (!folded.ok) expect(folded.problems[0]?.kind).toBe('bad-interrupt');
    }
    const unsnapshotted = foldRun([
      { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
      {
        type: 'RUN_FINISHED',
        threadId: 't',
        runId: 'r',
        outcome: { type: 'interrupt', interrupts: [{ id: 'a', reason: 'r' }] },
      },
    ]);
    expect(unsnapshotted.ok).toBe(false);
    if (!unsnapshotted.ok) expect(unsnapshotted.problems[0]?.kind).toBe('bad-interrupt');
  });
});

describe('building an approval interrupt', () => {
  it('names the change set, the reason and the response schema', () => {
    const interrupt = approvalInterrupt(PROMPT);
    expect(interrupt).toEqual({
      id: 'approval-1',
      reason: 'cortex:approval',
      message: `Approve change set ${HASH.slice(0, 12)}: merge the rule change`,
      responseSchema: APPROVAL_RESPONSE_SCHEMA,
      metadata: { changeSetHash: HASH },
    });
    expect(Object.isFrozen(interrupt)).toBe(true);
    expect(approvalInterrupt(PROMPT, { expiresAt: '2026-12-27T00:00:00Z' }).expiresAt).toBe(
      '2026-12-27T00:00:00Z',
    );
  });

  it('refuses a prompt without an id or a change set hash', () => {
    expect(() => approvalInterrupt({ ...PROMPT, id: ' ' })).toThrow(/non-blank id/);
    expect(() => approvalInterrupt({ ...PROMPT, changeSetHash: '' })).toThrow(/changeSetHash/);
  });
});

describe('validating a resume against a paused run', () => {
  const interrupt = approvalInterrupt(PROMPT);
  const run = paused([interrupt]);
  const NOW = '2026-12-26T12:00:00Z';

  it('returns the answers in order and turns them into decisions', () => {
    const input = {
      threadId: 'thread-1',
      resume: [
        { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
      ] as ResumeEntry[],
    };
    const outcome = validateResume(input, run, NOW);
    expect(outcome).toEqual({
      ok: true,
      entries: [{ interruptId: 'approval-1', status: 'resolved', approved: true }],
    });
    if (outcome.ok) expect(resumeDecision(outcome.entries[0]!)).toBe('approve');

    const denied = validateResume(
      {
        threadId: 'thread-1',
        resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: false } }],
      },
      run,
      NOW,
    );
    if (denied.ok) expect(resumeDecision(denied.entries[0]!)).toBe('deny');

    const cancelled = validateResume(
      { threadId: 'thread-1', resume: [{ interruptId: 'approval-1', status: 'cancelled' }] },
      run,
      NOW,
    );
    expect(cancelled).toEqual({
      ok: true,
      entries: [{ interruptId: 'approval-1', status: 'cancelled' }],
    });
    if (cancelled.ok) expect(resumeDecision(cancelled.entries[0]!)).toBeUndefined();
  });

  it('covers every open interrupt and refuses an uncovered one', () => {
    const two = paused([interrupt, approvalInterrupt({ ...PROMPT, id: 'approval-2' })]);
    const partial = validateResume(
      { threadId: 'thread-1', resume: [{ interruptId: 'approval-1', status: 'cancelled' }] },
      two,
      NOW,
    );
    expect(partial.ok).toBe(false);
    if (!partial.ok) expect(partial.problems[0]?.kind).toBe('uncovered-interrupt');

    const both = validateResume(
      {
        threadId: 'thread-1',
        resume: [
          { interruptId: 'approval-1', status: 'cancelled' },
          { interruptId: 'approval-2', status: 'resolved', payload: { approved: false } },
        ],
      },
      two,
      NOW,
    );
    expect(both.ok).toBe(true);
  });

  it('refuses the input-level rule violations by name', () => {
    const cases: Array<[unknown, { threadId: string; interrupts: readonly Interrupt[] }, string]> =
      [
        [7, run, 'not-an-input'],
        [{ threadId: 'thread-1', resume: [] }, paused([]), 'not-paused'],
        [
          {
            threadId: 'thread-other',
            resume: [{ interruptId: 'approval-1', status: 'cancelled' }],
          },
          run,
          'wrong-thread',
        ],
        [{ threadId: 'thread-1' }, run, 'missing-resume'],
        [{ threadId: 'thread-1', resume: [] }, run, 'missing-resume'],
      ];
    for (const [input, pausedRun, kind] of cases) {
      const outcome = validateResume(input, pausedRun, NOW);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.problems[0]?.kind).toBe(kind);
    }
  });

  it('refuses entry-level rule violations by name', () => {
    const cases: Array<[unknown, string]> = [
      [[7], 'bad-entry'],
      [[{ interruptId: '', status: 'cancelled' }], 'bad-entry'],
      [[{ interruptId: 'approval-1', status: 'done' }], 'bad-entry'],
      [[{ interruptId: 'approval-x', status: 'cancelled' }], 'unknown-interrupt'],
      [
        [
          { interruptId: 'approval-1', status: 'cancelled' },
          { interruptId: 'approval-1', status: 'cancelled' },
        ],
        'duplicate-interrupt',
      ],
      [[{ interruptId: 'approval-1', status: 'cancelled', payload: {} }], 'unexpected-payload'],
      [[{ interruptId: 'approval-1', status: 'resolved' }], 'bad-payload'],
      [[{ interruptId: 'approval-1', status: 'resolved', payload: [] }], 'bad-payload'],
      [
        [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: 'yes' } }],
        'bad-payload',
      ],
    ];
    for (const [resume, kind] of cases) {
      const outcome = validateResume({ threadId: 'thread-1', resume }, run, NOW);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.problems[0]?.kind).toBe(kind);
    }
  });

  it('reads an approve-with-edits amendment off a resumed payload and exposes it', () => {
    const edited = validateResume(
      {
        threadId: 'thread-1',
        resume: [
          {
            interruptId: 'approval-1',
            status: 'resolved',
            payload: {
              approved: true,
              amendment: { answer: 'three books about orchids', citations: ['passage-2'] },
            },
          },
        ],
      },
      run,
      NOW,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.entries).toEqual([
      {
        interruptId: 'approval-1',
        status: 'resolved',
        approved: true,
        amendment: { answer: 'three books about orchids', citations: ['passage-2'] },
      },
    ]);
    expect(resumeAmendment(edited.entries[0]!)).toEqual({
      answer: 'three books about orchids',
      citations: ['passage-2'],
    });
    expect(resumeDecision(edited.entries[0]!)).toBe('approve');

    const answerOnly = validateResume(
      {
        threadId: 'thread-1',
        resume: [
          {
            interruptId: 'approval-1',
            status: 'resolved',
            payload: { approved: true, amendment: { answer: 'two books' } },
          },
        ],
      },
      run,
      NOW,
    );
    expect(answerOnly.ok).toBe(true);
    if (answerOnly.ok) {
      expect(resumeAmendment(answerOnly.entries[0]!)).toEqual({ answer: 'two books' });
    }

    const citationsOnly = validateResume(
      {
        threadId: 'thread-1',
        resume: [
          {
            interruptId: 'approval-1',
            status: 'resolved',
            payload: { approved: true, amendment: { citations: ['passage-3'] } },
          },
        ],
      },
      run,
      NOW,
    );
    expect(citationsOnly.ok).toBe(true);
    if (citationsOnly.ok) {
      expect(resumeAmendment(citationsOnly.entries[0]!)).toEqual({ citations: ['passage-3'] });
    }

    const plain = validateResume(
      {
        threadId: 'thread-1',
        resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: true } }],
      },
      run,
      NOW,
    );
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(resumeAmendment(plain.entries[0]!)).toBeUndefined();

    const cancelled = validateResume(
      { threadId: 'thread-1', resume: [{ interruptId: 'approval-1', status: 'cancelled' }] },
      run,
      NOW,
    );
    expect(cancelled.ok).toBe(true);
    if (cancelled.ok) expect(resumeAmendment(cancelled.entries[0]!)).toBeUndefined();
  });

  it('refuses a malformed amendment and one carried by a denial as bad-amendment', () => {
    const cases: Array<[unknown, string]> = [
      [7, 'an amendment must be an object'],
      [{ answer: 'a', extra: 1 }, 'amendment has unexpected field "extra"'],
      [{}, 'an amendment needs an answer or citations'],
      [{ answer: ' ' }, 'an amendment answer must be a non-blank string'],
      [{ citations: 'passage-1' }, 'amendment citations must be an array'],
      [{ citations: [1] }, 'every amended citation must be a non-blank string'],
      [{ citations: [''] }, 'every amended citation must be a non-blank string'],
    ];
    for (const [amendment, detail] of cases) {
      const outcome = validateResume(
        {
          threadId: 'thread-1',
          resume: [
            {
              interruptId: 'approval-1',
              status: 'resolved',
              payload: { approved: true, amendment },
            },
          ],
        },
        run,
        NOW,
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) continue;
      expect(outcome.problems[0]).toMatchObject({ kind: 'bad-amendment', index: 0 });
      expect(outcome.problems[0]?.detail).toContain(detail);
    }

    const denied = validateResume(
      {
        threadId: 'thread-1',
        resume: [
          {
            interruptId: 'approval-1',
            status: 'resolved',
            payload: { approved: false, amendment: { answer: 'a' } },
          },
        ],
      },
      run,
      NOW,
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.problems[0]).toMatchObject({ kind: 'bad-amendment', index: 0 });
      expect(denied.problems[0]?.detail).toContain('a denial cannot carry an amendment');
    }
  });

  it('names the amendment in the approval response schema without requiring it', () => {
    expect(APPROVAL_RESPONSE_SCHEMA).toMatchObject({
      type: 'object',
      properties: {
        approved: { type: 'boolean' },
        amendment: {
          type: 'object',
          properties: { answer: { type: 'string' }, citations: { type: 'array' } },
          additionalProperties: false,
        },
      },
      required: ['approved'],
    });
  });

  it('refuses a resume once its interrupt has expired or has no usable expiry', () => {
    const expiring = paused([approvalInterrupt(PROMPT, { expiresAt: '2026-12-26T12:00:00Z' })]);
    const answer = {
      threadId: 'thread-1',
      resume: [{ interruptId: 'approval-1', status: 'cancelled' }],
    };
    const atExpiry = validateResume(answer, expiring, NOW);
    expect(atExpiry.ok).toBe(false);
    if (!atExpiry.ok) expect(atExpiry.problems[0]?.kind).toBe('expired');

    const before = validateResume(answer, expiring, '2026-12-26T11:59:59Z');
    expect(before.ok).toBe(true);

    const broken = paused([approvalInterrupt(PROMPT, { expiresAt: 'not-a-date' })]);
    const invalid = validateResume(answer, broken, NOW);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.problems[0]?.kind).toBe('expired');
  });
});
