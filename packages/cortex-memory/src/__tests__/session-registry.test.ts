import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import { summarizeSession } from '@agentix-e/cortex-core';
import { SessionStoreError, createSessionRegistry } from '../index.js';
import type { SessionRegistry } from '../index.js';

async function registry(): Promise<{ registry: SessionRegistry; clock: number[] }> {
  const storage = new MemoryStorage();
  const clock = [100];
  const instance = createSessionRegistry({ store: storage, now: () => clock[0] as number });
  await instance.ensureTables();
  return { registry: instance, clock };
}

describe('session registry', () => {
  it('refuses reads and writes before the tables exist', async () => {
    const storage = new MemoryStorage();
    const bare = createSessionRegistry({ store: storage, now: () => 1 });
    await expect(bare.touch({ sessionId: 's1' })).rejects.toThrow(SessionStoreError);
    await expect(bare.list()).rejects.toThrow(/table session.registry is missing/);
    await expect(bare.summary({ sessionId: 's1' })).rejects.toThrow(
      /table session.summary is missing/,
    );
    await expect(bare.turns('s1')).rejects.toThrow(/table session.turn is missing/);
  });

  it('touches a session idempotently, keeping the first creation time and the latest update', async () => {
    const { registry: store, clock } = await registry();
    const first = await store.touch({ sessionId: 's1', owner: 'user-a' });
    expect(first).toEqual({ sessionId: 's1', owner: 'user-a', createdAt: 100, updatedAt: 100 });
    clock[0] = 200;
    const updated = await store.touch({ sessionId: 's1', owner: 'user-b', at: 150 });
    expect(updated).toEqual({ sessionId: 's1', owner: 'user-b', createdAt: 100, updatedAt: 150 });
    clock[0] = 50;
    const older = await store.touch({ sessionId: 's1', at: 50 });
    expect(older.updatedAt).toBe(150);
    expect(older.owner).toBe('user-b');
  });

  it('defaults the touch time to the injected clock and omits an absent owner', async () => {
    const { registry: store, clock } = await registry();
    clock[0] = 321;
    const row = await store.touch({ sessionId: 's1' });
    expect(row).toEqual({ sessionId: 's1', createdAt: 321, updatedAt: 321 });
    expect('owner' in row).toBe(false);
  });

  it('lists sessions by most recent update, breaking ties by session id', async () => {
    const { registry: store } = await registry();
    await store.touch({ sessionId: 's-b', owner: 'user-a', at: 10 });
    await store.touch({ sessionId: 's-a', owner: 'user-a', at: 10 });
    await store.touch({ sessionId: 's-c', owner: 'user-b', at: 30 });
    expect((await store.list()).map((row) => row.sessionId)).toEqual(['s-c', 's-a', 's-b']);
    expect((await store.list({ owner: 'user-a' })).map((row) => row.sessionId)).toEqual([
      's-a',
      's-b',
    ]);
    expect(await store.list({ owner: 'nobody' })).toEqual([]);
  });

  it('applies a limit only when it is a positive integer', async () => {
    const { registry: store } = await registry();
    await store.touch({ sessionId: 's-a', at: 10 });
    await store.touch({ sessionId: 's-b', at: 20 });
    await store.touch({ sessionId: 's-c', at: 30 });
    expect((await store.list({ limit: 2 })).map((row) => row.sessionId)).toEqual(['s-c', 's-b']);
    expect(await store.list({ limit: 0 })).toEqual([]);
    expect(await store.list({ limit: -1 })).toEqual([]);
    expect(await store.list({ limit: 1.5 })).toEqual([]);
    expect(await store.list({ limit: 99 })).toHaveLength(3);
  });

  it('stores and reads a summary per session', async () => {
    const { registry: store } = await registry();
    expect(await store.summary({ sessionId: 's1' })).toBeUndefined();
    const summary = summarizeSession([{ ordinal: 0, role: 'user', text: 'hello there', at: 10 }], {
      sessionId: 's1',
    });
    await store.setSummary(summary);
    expect(await store.summary({ sessionId: 's1' })).toEqual(summary);
    expect(await store.summary({ sessionId: 's2' })).toBeUndefined();
  });

  it('appends turns under the baseline turn identity and returns them in ordinal order', async () => {
    const { registry: store } = await registry();
    await store.appendTurn({
      sessionId: 's1',
      ordinal: 1,
      role: 'assistant',
      text: 'second',
      at: 20,
    });
    await store.appendTurn({ sessionId: 's1', ordinal: 0, role: 'user', text: 'first', at: 10 });
    await store.appendTurn({
      sessionId: 's2',
      ordinal: 0,
      role: 'user',
      text: 'other session',
      at: 5,
    });
    expect((await store.turns('s1')).map((turn) => turn.ordinal)).toEqual([0, 1]);
    expect((await store.turns('s2')).map((turn) => turn.text)).toEqual(['other session']);
    expect(await store.turns('missing')).toEqual([]);
    expect(await store.lastOrdinal('s1')).toBe(1);
    expect(await store.lastOrdinal('missing')).toBe(-1);
  });

  it('refuses a second turn under an ordinal already used', async () => {
    const { registry: store } = await registry();
    await store.appendTurn({ sessionId: 's1', ordinal: 0, role: 'user', text: 'first', at: 10 });
    await expect(
      store.appendTurn({ sessionId: 's1', ordinal: 0, role: 'user', text: 'again', at: 11 }),
    ).rejects.toThrow('session s1 already holds ordinal 0');
    expect(await store.turns('s1')).toHaveLength(1);
  });

  it('reuses the corpus turn key shape', async () => {
    const storage = new MemoryStorage();
    const store = createSessionRegistry({ store: storage, now: () => 1 });
    await store.ensureTables();
    await store.appendTurn({ sessionId: 'sess', ordinal: 7, role: 'user', text: 'x', at: 1 });
    const raw = await storage.query<{ ordinal: number }>('session.turn');
    expect(
      raw.filter((row) => typeof row === 'object' && row !== null && !('kind' in row)),
    ).toEqual([{ sessionId: 'sess', ordinal: 7, role: 'user', text: 'x', at: 1 }]);
    const keyed = await storage.get<{ ordinal: number }>('session.turn', 'sess/000007');
    expect(keyed?.ordinal).toBe(7);
  });
});
