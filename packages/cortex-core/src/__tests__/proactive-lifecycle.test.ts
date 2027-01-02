import { describe, expect, it } from 'vitest';
import {
  LIFECYCLE_EVENTS,
  initialState,
  isTerminal,
  transition,
  transitionOutcome,
} from '../proactive/lifecycle.js';
import type { LifecycleEvent } from '../proactive/lifecycle.js';
import { PROACTIVE_INTENTION_STATUSES } from '../proactive/types.js';
import type { OpenLoop, ProactiveIntentionStatus } from '../proactive/types.js';

function seed(overrides: Partial<OpenLoop> = {}): OpenLoop {
  return {
    id: 'loop-a',
    sessionId: 's1',
    text: 'submit the expense report',
    targets: ['expense report'],
    status: 'open',
    createdAt: 100,
    digest: 'd1',
    ...overrides,
  };
}

function from(status: ProactiveIntentionStatus): OpenLoop {
  return { ...seed(), status };
}

describe('proactive lifecycle', () => {
  it('exposes the seven events and starts a loop open', () => {
    expect([...LIFECYCLE_EVENTS]).toEqual([
      'observe',
      'arm',
      'speak',
      'dismiss',
      'resolve',
      'expire',
      'supersede',
    ]);
    const loop = initialState(seed());
    expect(loop.status).toBe('open');
    expect(loop.id).toBe('loop-a');
    expect('resolvedAt' in loop).toBe(false);
  });

  it('marks dismissed, resolved, expired and superseded as terminal', () => {
    expect(isTerminal('dismissed')).toBe(true);
    expect(isTerminal('resolved')).toBe(true);
    expect(isTerminal('expired')).toBe(true);
    expect(isTerminal('superseded')).toBe(true);
    expect(isTerminal('open')).toBe(false);
    expect(isTerminal('armed')).toBe(false);
    expect(isTerminal('spoken')).toBe(false);
  });

  it('accepts every legal transition and moves to the mapped status', () => {
    const cases: Array<[ProactiveIntentionStatus, LifecycleEvent, ProactiveIntentionStatus]> = [
      ['open', 'arm', 'armed'],
      ['open', 'speak', 'spoken'],
      ['armed', 'speak', 'spoken'],
      ['open', 'dismiss', 'dismissed'],
      ['open', 'resolve', 'resolved'],
      ['armed', 'resolve', 'resolved'],
      ['spoken', 'resolve', 'resolved'],
      ['open', 'expire', 'expired'],
      ['armed', 'expire', 'expired'],
      ['spoken', 'expire', 'expired'],
      ['open', 'supersede', 'superseded'],
      ['armed', 'supersede', 'superseded'],
    ];
    for (const [fromStatus, event, expected] of cases) {
      const outcome = transitionOutcome(from(fromStatus), event, 500);
      expect(outcome.applied).toBe(true);
      expect(outcome.refusal).toBeUndefined();
      expect(outcome.state.status).toBe(expected);
    }
  });

  it('stamps resolvedAt on resolve and leaves other fields alone', () => {
    const before = seed({ dueAt: 999, owner: 'user-a' });
    const after = transition(before, 'resolve', 700);
    expect(after.status).toBe('resolved');
    expect(after.resolvedAt).toBe(700);
    expect(after.dueAt).toBe(999);
    expect(after.owner).toBe('user-a');
    expect(after.digest).toBe('d1');
    expect(before.status).toBe('open');
  });

  it('treats observe as accepted in every state without changing it', () => {
    for (const status of PROACTIVE_INTENTION_STATUSES) {
      const state = from(status);
      const outcome = transitionOutcome(state, 'observe', 800);
      expect(outcome.applied).toBe(true);
      expect(outcome.state).toBe(state);
    }
  });

  it('refuses every event from every terminal state with the terminal reason', () => {
    const terminal: ProactiveIntentionStatus[] = ['dismissed', 'resolved', 'expired', 'superseded'];
    const events: LifecycleEvent[] = ['arm', 'speak', 'dismiss', 'resolve', 'expire', 'supersede'];
    for (const status of terminal) {
      for (const event of events) {
        const state = from(status);
        const outcome = transitionOutcome(state, event, 900);
        expect(outcome.applied).toBe(false);
        expect(outcome.refusal).toBe('terminal');
        expect(outcome.state).toBe(state);
        expect(transition(state, event, 900)).toBe(state);
      }
    }
  });

  it('refuses an event that is not defined from a live state with the illegal reason', () => {
    const cases: Array<[ProactiveIntentionStatus, LifecycleEvent]> = [
      ['armed', 'arm'],
      ['spoken', 'arm'],
      ['spoken', 'speak'],
      ['spoken', 'dismiss'],
      ['spoken', 'supersede'],
    ];
    for (const [status, event] of cases) {
      const outcome = transitionOutcome(from(status), event, 1000);
      expect(outcome.applied).toBe(false);
      expect(outcome.refusal).toBe('illegal');
      expect(outcome.state.status).toBe(status);
    }
  });

  it('is idempotent once a terminating event has been applied', () => {
    const resolved = transition(seed(), 'resolve', 10);
    const again = transitionOutcome(resolved, 'resolve', 20);
    expect(again.applied).toBe(false);
    expect(again.refusal).toBe('terminal');
    expect(again.state).toBe(resolved);

    const expired = transition(seed(), 'expire', 10);
    expect(transitionOutcome(expired, 'expire', 20).state.status).toBe('expired');
  });
});
