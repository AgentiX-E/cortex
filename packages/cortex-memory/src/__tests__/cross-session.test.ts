import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import { SessionScopeError } from '@agentix-e/cortex-core';
import type { OpenLoop, SessionScope, SessionSummary } from '@agentix-e/cortex-core';
import { createCrossSessionView, createOpenLoopStore, createSessionRegistry } from '../index.js';
import type {
  CrossSessionMemory,
  CrossSessionView,
  OpenLoopStore,
  SessionRegistry,
} from '../index.js';

type SearchFn = (
  query: string,
  context: readonly string[],
) => Promise<readonly { turn: number; score: number }[]>;

function stubMemory(search?: SearchFn, calls: string[][] = []): CrossSessionMemory {
  return {
    name: 'stub-memory',
    answer: async () => null,
    answerSessions: async () => null,
    ...(search === undefined
      ? {}
      : {
          search: async (query: string, context: readonly string[]) => {
            calls.push([...context]);
            return search(query, context);
          },
        }),
  };
}

async function setup(
  options: { search?: SearchFn; maxSessions?: number; withLoops?: boolean } = {},
) {
  const storage = new MemoryStorage();
  const clock = [100];
  const registry: SessionRegistry = createSessionRegistry({
    store: storage,
    now: () => clock[0] as number,
  });
  await registry.ensureTables();
  let openLoops: OpenLoopStore | undefined;
  if (options.withLoops === true) {
    openLoops = createOpenLoopStore({ store: storage, now: () => clock[0] as number });
    await openLoops.ensureTables();
  }
  const calls: string[][] = [];
  const view: CrossSessionView = createCrossSessionView({
    memory: stubMemory(options.search, calls),
    registry,
    now: () => clock[0] as number,
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    ...(openLoops === undefined ? {} : { openLoops }),
  });
  return { storage, registry, view, openLoops, clock, calls };
}

async function addTurn(
  registry: SessionRegistry,
  sessionId: string,
  ordinal: number,
  text: string,
  at = 1,
): Promise<void> {
  await registry.appendTurn({ sessionId, ordinal, role: 'user', text, at });
}

function summaryOf(sessionId: string, text: string): SessionSummary {
  return {
    sessionId,
    turns: 1,
    lastOrdinal: 0,
    startedAt: 1,
    updatedAt: 1,
    digest: `digest-${sessionId}`,
    text,
    openLoopIds: [],
    skillIds: [],
  };
}

function loop(overrides: Partial<OpenLoop> = {}): OpenLoop {
  return {
    id: 'loop-1',
    sessionId: 's1',
    text: 'submit the report',
    targets: ['report'],
    status: 'open',
    createdAt: 100,
    digest: 'digest-1',
    ...overrides,
  };
}

describe('createCrossSessionView recall', () => {
  it('reads only the named session under the session scope', async () => {
    const { registry, view, calls } = await setup({
      search: async (_query, context) => context.map((_text, turn) => ({ turn, score: 1 })),
    });
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'session one text');
    await addTurn(registry, 's2', 0, 'session two text');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      sessionId: 's1',
      query: 'text',
      scope: 'session',
    });
    expect(result.degraded).toBe(false);
    expect(result.sessions).toEqual(['s1']);
    expect(result.evidence.map((entry) => entry.text)).toEqual(['session one text']);
    expect(calls).toEqual([['session one text']]);
  });

  it('reads sessions of the same owner under cross-session and stops at the owner boundary', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await registry.touch({ sessionId: 's3', owner: 'u2', at: 3 });
    await addTurn(registry, 's1', 0, 'alpha text');
    await addTurn(registry, 's2', 0, 'beta text');
    await addTurn(registry, 's3', 0, 'gamma text');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      sessionId: 's1',
      query: 'text',
      scope: 'cross-session',
    });
    expect(result.degraded).toBe(false);
    expect(result.sessions).toEqual(['s1', 's2']);
    expect(result.evidence.map((entry) => entry.text)).toEqual(['alpha text', 'beta text']);
  });

  it('reads only the owner sessions when cross-session is asked without a sessionId', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'orphan text');
    await addTurn(registry, 's2', 0, 'owned text');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'text',
      scope: 'cross-session',
    });
    expect(result.sessions).toEqual(['s2']);
    expect(result.evidence.map((entry) => entry.text)).toEqual(['owned text']);
  });

  it('degrades a cross-session request without both owner and deviceId to the current session', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'one text');
    await addTurn(registry, 's2', 0, 'two text');

    const withSession = await view.recall({
      owner: '',
      deviceId: 'd1',
      sessionId: 's1',
      query: 'text',
      scope: 'cross-session',
    });
    expect(withSession.degraded).toBe(true);
    expect(withSession.sessions).toEqual(['s1']);
    expect(withSession.evidence.map((entry) => entry.text)).toEqual(['one text']);

    const withoutSession = await view.recall({
      owner: 'u1',
      deviceId: '',
      query: 'text',
      scope: 'cross-session',
    });
    expect(withoutSession.degraded).toBe(true);
    expect(withoutSession.evidence).toEqual([]);
    expect(withoutSession.sessions).toEqual([]);
  });

  it('degrades the all scope for the same missing identity and returns nothing without a sessionId', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await addTurn(registry, 's1', 0, 'one text');
    const result = await view.recall({
      owner: undefined as unknown as string,
      deviceId: 'd1',
      query: 'text',
      scope: 'all',
    });
    expect(result).toEqual({ evidence: [], sessions: [], degraded: true });
  });

  it('merges both halves of the all scope and reports each turn once', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'one text');
    await addTurn(registry, 's1', 1, 'one more');
    await addTurn(registry, 's2', 0, 'two text');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      sessionId: 's1',
      query: 'text',
      scope: 'all',
    });
    expect(result.degraded).toBe(false);
    expect(result.sessions).toEqual(['s1', 's2']);
    expect(result.evidence).toHaveLength(3);
    expect(
      result.evidence.map((entry) => `${entry.sessionId}/${String(entry.ordinal)}`).sort(),
    ).toEqual(['s1/0', 's1/1', 's2/0']);
  });

  it('screens sessions by summary overlap and keeps sessions that have no summary yet', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'deployment notes');
    await addTurn(registry, 's2', 0, 'zebra crossing');
    await registry.setSummary(summaryOf('s1', 'deployment notes'));

    const skipped = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'zebra',
      scope: 'cross-session',
    });
    expect(skipped.sessions).toEqual(['s2']);

    const kept = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'deployment',
      scope: 'cross-session',
    });
    expect(kept.sessions).toEqual(['s1', 's2']);
  });

  it('caps the screened sessions at maxSessions by recency', async () => {
    const { registry, view } = await setup({ maxSessions: 1 });
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 10 });
    await registry.touch({ sessionId: 's3', owner: 'u1', at: 5 });
    await addTurn(registry, 's1', 0, 'one text');
    await addTurn(registry, 's2', 0, 'two text');
    await addTurn(registry, 's3', 0, 'three text');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'text',
      scope: 'cross-session',
    });
    expect(result.sessions).toEqual(['s2']);
  });

  it('orders evidence by score, then session id, then ordinal', async () => {
    const scores: Record<string, number> = { a0: 0.5, a1: 0.9, b0: 0.9 };
    const { registry, view } = await setup({
      search: async (_query, context) =>
        context.map((text, turn) => ({ turn, score: scores[text] ?? 0 })),
    });
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'a0');
    await addTurn(registry, 's1', 1, 'a1');
    await addTurn(registry, 's2', 0, 'b0');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'q',
      scope: 'cross-session',
    });
    expect(
      result.evidence.map((entry) => `${entry.sessionId}/${entry.text}/${String(entry.score)}`),
    ).toEqual(['s1/a1/0.9', 's2/b0/0.9', 's1/a0/0.5']);
  });

  it('falls back to word overlap when the memory has no search port', async () => {
    const { registry, view } = await setup();
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await registry.touch({ sessionId: 's2', owner: 'u1', at: 2 });
    await addTurn(registry, 's1', 0, 'deploy now');
    await addTurn(registry, 's2', 0, 'zebra crossing');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'deploy',
      scope: 'cross-session',
    });
    expect(result.evidence.map((entry) => entry.sessionId)).toEqual(['s1', 's2']);
    const first = result.evidence[0]?.score as number;
    const second = result.evidence[1]?.score as number;
    expect(first).toBeGreaterThan(0);
    expect(second).toBe(0);
  });

  it('skips a registered session with no turns without consulting search', async () => {
    const { registry, view, calls } = await setup({
      search: async (_query, context) => context.map((_text, turn) => ({ turn, score: 1 })),
    });
    await registry.touch({ sessionId: 'empty', owner: 'u1', at: 2 });
    await registry.touch({ sessionId: 's1', owner: 'u1', at: 1 });
    await addTurn(registry, 's1', 0, 'one text');
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'text',
      scope: 'cross-session',
    });
    expect(result.sessions).toEqual(['s1']);
    expect(calls).toEqual([['one text']]);
  });

  it('returns nothing for the session scope without a sessionId', async () => {
    const { view } = await setup();
    const result = await view.recall({
      owner: 'u1',
      deviceId: 'd1',
      query: 'text',
      scope: 'session',
    });
    expect(result).toEqual({ evidence: [], sessions: [], degraded: false });
  });

  it('refuses an unknown scope', async () => {
    const { view } = await setup();
    await expect(
      view.recall({
        owner: 'u1',
        deviceId: 'd1',
        query: 'text',
        scope: 'everything' as SessionScope,
      }),
    ).rejects.toThrow(SessionScopeError);
  });
});

describe('createCrossSessionView carryOver', () => {
  it('returns only open and armed loops of the owner', async () => {
    const { view, openLoops } = await setup({ withLoops: true });
    const store = openLoops as OpenLoopStore;
    await store.add(loop({ id: 'open', owner: 'u1' }));
    await store.add(loop({ id: 'armed', owner: 'u1', status: 'armed', digest: 'd2' }));
    await store.add(loop({ id: 'resolved', owner: 'u1', status: 'resolved', digest: 'd3' }));
    await store.add(loop({ id: 'elsewhere', owner: 'u2', digest: 'd4' }));
    const loops = await view.carryOver({ owner: 'u1' });
    expect(loops.map((entry) => entry.id)).toEqual(['armed', 'open']);
  });

  it('returns no loops when no loop store was supplied', async () => {
    const { view } = await setup();
    expect(await view.carryOver({ owner: 'u1' })).toEqual([]);
  });
});
