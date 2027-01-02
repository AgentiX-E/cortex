import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import type { OpenLoop } from '@agentix-e/cortex-core';
import {
  SessionStoreError,
  createOpenLoopStore,
  createSessionRegistry,
  createSessionWindow,
} from '../index.js';
import type {
  OpenLoopStore,
  SessionRegistry,
  SessionWindow,
  SessionWindowMemory,
} from '../index.js';

type SearchCall = { query: string; context: readonly string[] };

function stubMemory(
  search: SessionWindowMemory['search'] | undefined,
  calls: SearchCall[] = [],
): SessionWindowMemory {
  return {
    name: 'stub-memory',
    answer: async () => null,
    answerSessions: async () => null,
    ...(search === undefined
      ? {}
      : {
          search: async (query: string, context: readonly string[]) => {
            calls.push({ query, context });
            return search(query, context);
          },
        }),
  };
}

type SetupOptions = {
  recentTurns?: number;
  summaryChars?: number;
  search?: SessionWindowMemory['search'];
  withLoops?: boolean;
};

async function setup(options: SetupOptions = {}) {
  const storage = new MemoryStorage();
  const clock = [100];
  const store: SessionRegistry = createSessionRegistry({
    store: storage,
    now: () => clock[0] as number,
  });
  await store.ensureTables();
  let openLoops: OpenLoopStore | undefined;
  if (options.withLoops === true) {
    openLoops = createOpenLoopStore({ store: storage, now: () => clock[0] as number });
    await openLoops.ensureTables();
  }
  const calls: SearchCall[] = [];
  const window: SessionWindow = createSessionWindow({
    memory: stubMemory(options.search, calls),
    store,
    now: () => clock[0] as number,
    ...(options.recentTurns === undefined ? {} : { recentTurns: options.recentTurns }),
    ...(options.summaryChars === undefined ? {} : { summaryChars: options.summaryChars }),
    ...(openLoops === undefined ? {} : { openLoops }),
  });
  return { storage, store, window, openLoops, clock, calls };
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

describe('createSessionWindow ingest', () => {
  it('stores a turn, registers the session and reports the next ordinal', async () => {
    const { window, store } = await setup();
    expect(await window.beforeTurn('s1')).toBe(-1);
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'hello', at: 10 });
    expect(await window.beforeTurn('s1')).toBe(0);
    await window.ingest({ sessionId: 's1', ordinal: 3, role: 'assistant', text: 'hi', at: 20 });
    expect(await store.turns('s1')).toEqual([
      { sessionId: 's1', ordinal: 0, role: 'user', text: 'hello', at: 10 },
      { sessionId: 's1', ordinal: 3, role: 'assistant', text: 'hi', at: 20 },
    ]);
    expect(await store.list()).toEqual([{ sessionId: 's1', createdAt: 10, updatedAt: 20 }]);
  });

  it('refuses a negative, fractional or non-increasing ordinal', async () => {
    const { window } = await setup();
    await expect(
      window.ingest({ sessionId: 's1', ordinal: -1, role: 'user', text: 'x', at: 1 }),
    ).rejects.toThrow(SessionStoreError);
    await expect(
      window.ingest({ sessionId: 's1', ordinal: 1.5, role: 'user', text: 'x', at: 1 }),
    ).rejects.toThrow('ordinal must be a non-negative integer, got 1.5');
    await window.ingest({ sessionId: 's1', ordinal: 2, role: 'user', text: 'x', at: 1 });
    await expect(
      window.ingest({ sessionId: 's1', ordinal: 2, role: 'user', text: 'y', at: 2 }),
    ).rejects.toThrow('session s1 holds ordinal 2; ordinal 2 is not greater');
    await expect(
      window.ingest({ sessionId: 's1', ordinal: 1, role: 'user', text: 'z', at: 3 }),
    ).rejects.toThrow('session s1 holds ordinal 2; ordinal 1 is not greater');
  });

  it('summarises earlier turns once the session grows past the recent window', async () => {
    const { window, store } = await setup({ recentTurns: 2 });
    await window.ingest({
      sessionId: 's1',
      ordinal: 0,
      role: 'user',
      text: 'First turn about alpha.',
      at: 10,
    });
    expect(await store.summary({ sessionId: 's1' })).toBeUndefined();
    await window.ingest({
      sessionId: 's1',
      ordinal: 1,
      role: 'user',
      text: 'Second turn about beta.',
      at: 20,
    });
    expect(await store.summary({ sessionId: 's1' })).toBeUndefined();
    await window.ingest({
      sessionId: 's1',
      ordinal: 2,
      role: 'user',
      text: 'Third turn about gamma.',
      at: 30,
    });
    const first = await store.summary({ sessionId: 's1' });
    expect(first).toMatchObject({
      sessionId: 's1',
      turns: 1,
      lastOrdinal: 0,
      startedAt: 10,
      updatedAt: 10,
      text: 'First turn about alpha.',
      openLoopIds: [],
      skillIds: [],
    });
    expect(await store.turns('s1')).toHaveLength(3);
  });

  it('recomputes the summary from all earlier turns as the session keeps growing', async () => {
    const { window, store } = await setup({ recentTurns: 2 });
    await window.ingest({
      sessionId: 's1',
      ordinal: 0,
      role: 'user',
      text: 'First turn about alpha.',
      at: 10,
    });
    await window.ingest({
      sessionId: 's1',
      ordinal: 1,
      role: 'user',
      text: 'Second turn about beta.',
      at: 20,
    });
    await window.ingest({
      sessionId: 's1',
      ordinal: 2,
      role: 'user',
      text: 'Third turn about gamma.',
      at: 30,
    });
    const before = await store.summary({ sessionId: 's1' });
    await window.ingest({
      sessionId: 's1',
      ordinal: 3,
      role: 'user',
      text: 'Fourth turn about delta.',
      at: 40,
    });
    const after = await store.summary({ sessionId: 's1' });
    expect(after).toMatchObject({
      turns: 2,
      lastOrdinal: 1,
      startedAt: 10,
      updatedAt: 20,
      text: 'First turn about alpha. | Second turn about beta.',
    });
    expect(after?.digest).not.toBe(before?.digest);
  });

  it('passes summaryChars through to the summary budget', async () => {
    const { window, store } = await setup({ recentTurns: 1, summaryChars: 15 });
    await window.ingest({
      sessionId: 's1',
      ordinal: 0,
      role: 'user',
      text: 'A very long opening sentence.',
      at: 10,
    });
    await window.ingest({ sessionId: 's1', ordinal: 1, role: 'user', text: 'Closing.', at: 20 });
    const summary = await store.summary({ sessionId: 's1' });
    expect(summary?.text.length).toBeLessThanOrEqual(15);
  });
});

describe('createSessionWindow context', () => {
  it('returns an empty context for an unknown session', async () => {
    const { window } = await setup();
    expect(await window.context({ sessionId: 'missing', query: 'anything', budget: 100 })).toEqual({
      turns: [],
      openLoops: [],
    });
  });

  it('returns a stored summary even when the session holds no turns', async () => {
    const { window, store } = await setup();
    await store.touch({ sessionId: 'ghost', at: 1 });
    await store.setSummary({
      sessionId: 'ghost',
      turns: 0,
      lastOrdinal: 0,
      startedAt: 0,
      updatedAt: 0,
      digest: 'digest-ghost',
      text: 'nothing was said',
      openLoopIds: [],
      skillIds: [],
    });
    const context = await window.context({ sessionId: 'ghost', query: 'anything', budget: 100 });
    expect(context.turns).toEqual([]);
    expect(context.summary?.text).toBe('nothing was said');
    expect(context.openLoops).toEqual([]);
  });

  it('returns every turn inside the budget in ordinal order with the stored summary', async () => {
    const { window, store } = await setup({ recentTurns: 2 });
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'alpha', at: 10 });
    await window.ingest({ sessionId: 's1', ordinal: 1, role: 'user', text: 'beta', at: 20 });
    await window.ingest({ sessionId: 's1', ordinal: 2, role: 'user', text: 'gamma', at: 30 });
    const expected = await store.summary({ sessionId: 's1' });
    const context = await window.context({ sessionId: 's1', query: 'beta', budget: 100 });
    expect(context.turns.map((turn) => turn.ordinal)).toEqual([0, 1, 2]);
    expect(context.summary).toEqual(expected);
    expect(context.openLoops).toEqual([]);
  });

  it('uses the memory search port to rank turns and keeps the best one under a tight budget', async () => {
    const { window, calls } = await setup({
      search: async () => [{ turn: 1, score: 0.9 }],
    });
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'aaaaa', at: 10 });
    await window.ingest({ sessionId: 's1', ordinal: 1, role: 'user', text: 'bbbbb', at: 20 });
    const context = await window.context({ sessionId: 's1', query: 'bbb', budget: 5 });
    expect(context.turns.map((turn) => turn.ordinal)).toEqual([1]);
    expect(calls).toEqual([{ query: 'bbb', context: ['aaaaa', 'bbbbb'] }]);
  });

  it('falls back to word overlap when the memory has no search port', async () => {
    const { window, calls } = await setup();
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'alpha', at: 10 });
    await window.ingest({ sessionId: 's1', ordinal: 1, role: 'user', text: 'beta', at: 20 });
    const context = await window.context({ sessionId: 's1', query: 'beta', budget: 4 });
    expect(context.turns.map((turn) => turn.ordinal)).toEqual([1]);
    expect(calls).toEqual([]);
  });

  it('uses the overlap fallback for turns the search port did not score', async () => {
    const { window } = await setup({ search: async () => [] });
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'alpha', at: 10 });
    await window.ingest({ sessionId: 's1', ordinal: 1, role: 'user', text: 'beta', at: 20 });
    const context = await window.context({ sessionId: 's1', query: 'beta', budget: 4 });
    expect(context.turns.map((turn) => turn.ordinal)).toEqual([1]);
  });

  it('returns no turns when the budget is not positive', async () => {
    const { window } = await setup();
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'alpha', at: 10 });
    const context = await window.context({ sessionId: 's1', query: 'alpha', budget: 0 });
    expect(context.turns).toEqual([]);
  });

  it('returns only open and armed loops for the session', async () => {
    const { window, openLoops } = await setup({ withLoops: true });
    const store = openLoops as OpenLoopStore;
    await store.add(loop({ id: 'open', status: 'open' }));
    await store.add(loop({ id: 'armed', status: 'armed', digest: 'digest-2' }));
    await store.add(loop({ id: 'spoken', status: 'spoken', digest: 'digest-3' }));
    await store.add(loop({ id: 'resolved', status: 'resolved', digest: 'digest-4' }));
    await store.add(
      loop({ id: 'other-session', sessionId: 's2', status: 'open', digest: 'digest-5' }),
    );
    await window.ingest({ sessionId: 's1', ordinal: 0, role: 'user', text: 'alpha', at: 10 });
    const context = await window.context({ sessionId: 's1', query: 'alpha', budget: 100 });
    expect(context.openLoops.map((entry) => entry.id)).toEqual(['armed', 'open']);
  });

  it('reports open loops even when the session has no stored turns', async () => {
    const { window, openLoops } = await setup({ withLoops: true });
    await (openLoops as OpenLoopStore).add(loop());
    const context = await window.context({ sessionId: 's1', query: 'report', budget: 100 });
    expect(context).toEqual({ turns: [], openLoops: [loop()] });
  });
});

describe('session id normalisation', () => {
  it('refuses email-shaped ids and trims accepted ones', async () => {
    const { window, store } = await setup();
    await expect(
      window.ingest({ sessionId: 'alice@example.com', ordinal: 0, role: 'user', text: 'x', at: 1 }),
    ).rejects.toThrow('session id must not look like an email address');
    await window.ingest({ sessionId: ' s1 ', ordinal: 0, role: 'user', text: 'alpha', at: 1 });
    expect(
      (await window.context({ sessionId: 's1', query: 'alpha', budget: 100 })).turns,
    ).toHaveLength(1);
    expect(await window.beforeTurn(' s1 ')).toBe(0);
    expect(await store.turns('s1')).toHaveLength(1);
  });
});
