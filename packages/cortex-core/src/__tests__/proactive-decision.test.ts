import { describe, expect, it } from 'vitest';
import { decideProactive } from '../proactive/decision.js';
import {
  PROACTIVE_DECISION_SCHEMA,
  type OpenLoop,
  type ProactiveObservation,
  type SpokenEntry,
} from '../proactive/types.js';

const NOW = 1_000;

function loop(overrides: Partial<OpenLoop> = {}): OpenLoop {
  return {
    id: 'loop-a',
    sessionId: 's1',
    text: 'submit the expense report',
    targets: ['expense report'],
    status: 'open',
    createdAt: 10,
    digest: 'digest-a',
    ...overrides,
  };
}

function observation(text: string, digest = 'obs-1', at = NOW): ProactiveObservation {
  return { id: 'o1', sessionId: 's1', text, digest, at };
}

function input(overrides: Partial<Parameters<typeof decideProactive>[0]> = {}) {
  return {
    switch: { enabled: true },
    openLoops: [loop()],
    observations: [observation('the expense report is on screen')],
    spoken: [] as SpokenEntry[],
    threshold: 0.5,
    overlapThreshold: 0.4,
    now: NOW,
    ...overrides,
  };
}

describe('decideProactive', () => {
  it('reports switch-off first and names the audit fields', () => {
    const decision = decideProactive(
      input({ switch: { enabled: false }, openLoops: [], observations: [] }),
    );
    expect(decision).toEqual({
      schema: PROACTIVE_DECISION_SCHEMA,
      intentionId: null,
      observationDigest: '',
      status: 'silent',
      reason: 'switch-off',
      score: 0,
    });
  });

  it('reports no-open-loop when no loop is open or armed', () => {
    const decision = decideProactive(
      input({ openLoops: [loop({ status: 'resolved' }), loop({ id: 'b', status: 'dismissed' })] }),
    );
    expect(decision.status).toBe('silent');
    expect(decision.reason).toBe('no-open-loop');
    expect(decision.intentionId).toBeNull();
    expect(decision.observationDigest).toBe('obs-1');
  });

  it('reports expired when every candidate is at or past its due time', () => {
    const decision = decideProactive(
      input({ openLoops: [loop({ id: 'z', dueAt: NOW }), loop({ id: 'a', dueAt: NOW - 5 })] }),
    );
    expect(decision.reason).toBe('expired');
    expect(decision.intentionId).toBe('a');
  });

  it('reports not-due when every live candidate is due in the future', () => {
    const decision = decideProactive(input({ openLoops: [loop({ dueAt: NOW + 1 })] }));
    expect(decision.reason).toBe('not-due');
    expect(decision.intentionId).toBe('loop-a');
  });

  it('reports already-spoken only for the same session, loop and observation digest', () => {
    const spoken: SpokenEntry[] = [
      { sessionId: 's1', intentionId: 'loop-a', observationDigest: 'obs-1', at: 5 },
    ];
    expect(decideProactive(input({ spoken })).reason).toBe('already-spoken');
    expect(
      decideProactive(input({ spoken: [{ ...spoken[0]!, observationDigest: 'obs-2' }] })).status,
    ).toBe('speak');
    expect(decideProactive(input({ spoken: [{ ...spoken[0]!, sessionId: 's2' }] })).status).toBe(
      'speak',
    );
    expect(
      decideProactive(input({ spoken: [{ ...spoken[0]!, intentionId: 'other' }] })).status,
    ).toBe('speak');
  });

  it('reports low-overlap when the observation shares no target word', () => {
    const decision = decideProactive(input({ observations: [observation('nothing relevant')] }));
    expect(decision.reason).toBe('low-overlap');
    expect(decision.intentionId).toBe('loop-a');
    expect(decision.score).toBe(0);
  });

  it('reports low-overlap when there is no observation at all', () => {
    const decision = decideProactive(input({ observations: [] }));
    expect(decision.reason).toBe('low-overlap');
    expect(decision.observationDigest).toBe('');
  });

  it('falls back to the loop text as targets when targets are empty', () => {
    const decision = decideProactive(
      input({ openLoops: [loop({ targets: [] })], observations: [observation('submit it')] }),
    );
    // "submit" and "expense" and "report" and "the" -> informative words of the text: submit, expense, report
    expect(decision.reason).toBe('low-overlap');
  });

  it('reports low-confidence when overlap clears the overlap gate but not the threshold', () => {
    const decision = decideProactive(
      input({
        observations: [observation('the report is ready')],
        threshold: 0.75,
        overlapThreshold: 0.4,
      }),
    );
    expect(decision.reason).toBe('low-confidence');
    expect(decision.intentionId).toBe('loop-a');
    expect(decision.score).toBe(0);
  });

  it('speaks with the highest score and breaks ties by loop id', () => {
    const strong = loop({ id: 'loop-b', targets: ['expense', 'report'] });
    const weak = loop({ id: 'loop-a', targets: ['expense', 'report', 'friday'] });
    const decision = decideProactive(
      input({ openLoops: [weak, strong], observations: [observation('expense report')] }),
    );
    expect(decision.status).toBe('speak');
    expect(decision.reason).toBe('speak');
    expect(decision.intentionId).toBe('loop-b');
    expect(decision.score).toBe(1);
  });

  it('breaks equal scores by the smaller id and tolerates duplicate ids', () => {
    const first = loop({ id: 'loop-a', targets: ['expense', 'report'] });
    const twin = loop({ id: 'loop-a', targets: ['expense', 'report'], createdAt: 20 });
    const decision = decideProactive(
      input({ openLoops: [twin, first], observations: [observation('expense report')] }),
    );
    expect(decision.status).toBe('speak');
    expect(decision.intentionId).toBe('loop-a');
    expect(decision.score).toBe(1);
  });

  it('ignores loops that are not open or armed and plans an armed one', () => {
    const decision = decideProactive(
      input({ openLoops: [loop({ status: 'spoken' }), loop({ id: 'armed-1', status: 'armed' })] }),
    );
    expect(decision.status).toBe('speak');
    expect(decision.intentionId).toBe('armed-1');
  });

  it('orders several equal-score candidates deterministically by id', () => {
    const loops = ['d', 'c', 'b', 'a'].map((id) => loop({ id, targets: ['expense', 'report'] }));
    const decision = decideProactive(
      input({ openLoops: loops, observations: [observation('expense report')] }),
    );
    expect(decision.intentionId).toBe('a');
    expect(decision.score).toBe(1);
  });

  it('replays byte-identically and does not mutate its inputs', () => {
    const args = input({
      openLoops: [loop({ id: 'loop-b' }), loop({ id: 'loop-a' })],
    });
    const before = JSON.stringify(args);
    const one = decideProactive(args);
    const two = decideProactive(args);
    expect(one).toEqual(two);
    expect(JSON.stringify(args)).toBe(before);
  });
});
