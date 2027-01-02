import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import { PROACTIVE_TABLES, type OpenLoop, type ProactiveObservation } from '@agentix-e/cortex-core';
import {
  ProactiveStoreError,
  SCHEMA_MARKER_KEY,
  compareText,
  createObservationLog,
  createOpenLoopStore,
  createProactiveStore,
  createSpokenLedger,
  isSchemaMarker,
  readRows,
  spokenKey,
} from '../index.js';
import type { ObservationLog, OpenLoopStore } from '../index.js';

function loop(overrides: Partial<OpenLoop> = {}): OpenLoop {
  return {
    id: 'loop-a',
    sessionId: 's1',
    text: 'submit the expense report',
    targets: ['expense report'],
    status: 'open',
    createdAt: 100,
    digest: 'digest-a',
    ...overrides,
  };
}

function observation(overrides: Partial<ProactiveObservation> = {}): ProactiveObservation {
  return {
    id: 'o1',
    sessionId: 's1',
    text: 'the expense report is on screen',
    digest: 'obs-digest-1',
    at: 100,
    ...overrides,
  };
}

async function openLoopStore(): Promise<{
  store: OpenLoopStore;
  now: () => number;
  clock: number[];
}> {
  const storage = new MemoryStorage();
  const clock = [500];
  const store = createOpenLoopStore({ store: storage, now: () => clock[0] as number });
  await store.ensureTables();
  return { store, now: () => clock[0] as number, clock };
}

describe('proactive store tables', () => {
  it('orders ids deterministically', () => {
    expect(compareText('a', 'b')).toBe(-1);
    expect(compareText('b', 'a')).toBe(1);
    expect(compareText('a', 'a')).toBe(0);
  });

  it('refuses every read and write until the tables are ensured', async () => {
    const storage = new MemoryStorage();
    const openLoops = createOpenLoopStore({ store: storage, now: () => 1 });
    const observations = createObservationLog({ store: storage, now: () => 1 });
    const spoken = createSpokenLedger({ store: storage });
    await expect(openLoops.list()).rejects.toThrow(
      /table proactive.open_loop is missing; call ensureTables\(\) before use/,
    );
    await expect(openLoops.add(loop())).rejects.toThrow(ProactiveStoreError);
    await expect(observations.since(0)).rejects.toThrow(ProactiveStoreError);
    await expect(spoken.has('k')).rejects.toThrow(ProactiveStoreError);
    const empty = await storage.query(PROACTIVE_TABLES.openLoop);
    expect(empty).toEqual([]);
  });

  it('writes one schema marker per table, is idempotent, and hides markers from reads', async () => {
    const storage = new MemoryStorage();
    const proactive = createProactiveStore({ store: storage, now: () => 1 });
    await proactive.ensureTables();
    await proactive.ensureTables();
    for (const table of [
      PROACTIVE_TABLES.openLoop,
      PROACTIVE_TABLES.observation,
      PROACTIVE_TABLES.spoken,
    ]) {
      const raw = await storage.query<unknown>(table);
      expect(raw).toHaveLength(1);
      expect(isSchemaMarker(raw[0])).toBe(true);
      expect(await readRows(storage, table)).toEqual([]);
    }
    const marker = await storage.get<{ kind: string; schema: string }>(
      PROACTIVE_TABLES.openLoop,
      SCHEMA_MARKER_KEY,
    );
    expect(marker).toMatchObject({ kind: 'schema', schema: 'cortex.proactive.store/1' });
    expect(isSchemaMarker('not a marker')).toBe(false);
    expect(isSchemaMarker(null)).toBe(false);
  });

  it('refuses a table whose marker carries a different schema', async () => {
    const storage = new MemoryStorage();
    await storage.put(PROACTIVE_TABLES.openLoop, SCHEMA_MARKER_KEY, {
      kind: 'schema',
      schema: 'cortex.proactive.store/0',
      table: PROACTIVE_TABLES.openLoop,
    });
    const proactive = createProactiveStore({ store: storage, now: () => 1 });
    await expect(proactive.ensureTables()).rejects.toThrow(
      /table proactive.open_loop carries schema cortex.proactive.store\/0; expected cortex.proactive.store\/1/,
    );
  });
});

describe('open-loop store', () => {
  it('adds, reads and lists loops with every filter', async () => {
    const { store } = await openLoopStore();
    const a = loop();
    const b = loop({
      id: 'loop-b',
      sessionId: 's2',
      owner: 'user-a',
      createdAt: 200,
      digest: 'digest-b',
    });
    await store.add(a);
    await store.add(b);
    expect(await store.get('loop-a')).toEqual(a);
    expect(await store.get('missing')).toBeUndefined();
    expect(await store.list()).toEqual([a, b]);
    expect(await store.list({ sessionId: 's2' })).toEqual([b]);
    expect(await store.list({ owner: 'user-a' })).toEqual([b]);
    expect(await store.list({ status: 'open' })).toHaveLength(2);
    expect(await store.list({ status: 'resolved' })).toEqual([]);
  });

  it('lists loops by creation time and then by id', async () => {
    const { store } = await openLoopStore();
    await store.add(loop({ id: 'z', createdAt: 5 }));
    await store.add(loop({ id: 'a', createdAt: 10, digest: 'd-a' }));
    await store.add(loop({ id: 'b', createdAt: 10, digest: 'd-b' }));
    expect((await store.list()).map((entry) => entry.id)).toEqual(['z', 'a', 'b']);
  });

  it('merges a duplicate session and digest, unioning targets and keeping the earlier due time', async () => {
    const { store } = await openLoopStore();
    await store.add(loop({ dueAt: 500 }));
    const merged = await store.add(
      loop({ id: 'loop-other', targets: ['expense report', 'friday'], dueAt: 400 }),
    );
    expect(merged.id).toBe('loop-a');
    expect(merged.targets).toEqual(['expense report', 'friday']);
    expect(merged.dueAt).toBe(400);
    expect(await store.list()).toHaveLength(1);

    const later = await store.add(loop({ dueAt: 900 }));
    expect(later.dueAt).toBe(400);

    const kept = await store.add(loop({}));
    expect(kept.dueAt).toBe(400);
  });

  it('keeps a missing due time missing when neither copy has one', async () => {
    const { store } = await openLoopStore();
    const first = await store.add(loop());
    expect('dueAt' in first).toBe(false);
    const merged = await store.add(loop({ targets: ['report'] }));
    expect('dueAt' in merged).toBe(false);
    expect(merged.targets).toEqual(['expense report', 'report']);
  });

  it('opens a new loop when the previous one with the same digest is terminal', async () => {
    const { store } = await openLoopStore();
    await store.add(loop());
    await store.resolve('loop-a');
    const reopened = await store.add(loop({ targets: ['fresh'] }));
    expect(reopened.status).toBe('open');
    expect(reopened.targets).toEqual(['fresh']);
  });

  it('updates a stored loop and refuses an unknown one', async () => {
    const { store } = await openLoopStore();
    await store.add(loop());
    await store.update(loop({ status: 'armed' }));
    expect((await store.get('loop-a'))?.status).toBe('armed');
    await expect(store.update(loop({ id: 'missing' }))).rejects.toThrow(
      'open loop missing is not stored',
    );
  });

  it('resolves a loop once and leaves a terminal loop unchanged on a second call', async () => {
    const { store, clock } = await openLoopStore();
    await store.add(loop());
    clock[0] = 777;
    const resolved = await store.resolve('loop-a');
    expect(resolved.status).toBe('resolved');
    expect(resolved.resolvedAt).toBe(777);
    const again = await store.resolve('loop-a');
    expect(again.status).toBe('resolved');
    expect(again.resolvedAt).toBe(777);
    await expect(store.resolve('missing')).rejects.toThrow('open loop missing is not stored');
  });

  it('supersedes a loop only when the replacing loop exists', async () => {
    const { store } = await openLoopStore();
    await store.add(loop());
    await store.add(loop({ id: 'loop-b', digest: 'digest-b' }));
    const superseded = await store.supersede('loop-a', 'loop-b');
    expect(superseded.status).toBe('superseded');
    expect(await store.supersede('loop-a', 'loop-b')).toEqual(superseded);
    await expect(store.supersede('loop-b', 'missing')).rejects.toThrow(
      'open loop missing is not stored; cannot supersede loop-b',
    );
    await expect(store.supersede('missing', 'loop-b')).rejects.toThrow(
      'open loop missing is not stored',
    );
  });
});

describe('observation log', () => {
  async function log(options: { windowMs?: number } = {}): Promise<{
    log: ObservationLog;
    clock: number[];
  }> {
    const storage = new MemoryStorage();
    const clock = [1000];
    const instance = createObservationLog({
      store: storage,
      now: () => clock[0] as number,
      ...options,
    });
    await instance.ensureTables();
    return { log: instance, clock };
  }

  it('deduplicates by digest and returns the first copy', async () => {
    const { log: observations } = await log();
    const first = await observations.append(observation());
    const second = await observations.append(observation({ id: 'o2', at: 200 }));
    expect(second).toEqual(first);
    expect(await observations.since(0)).toHaveLength(1);
  });

  it('filters by time and orders by timestamp then id', async () => {
    const { log: observations } = await log();
    await observations.append(observation({ id: 'o-b', digest: 'd-b', at: 50 }));
    await observations.append(observation({ id: 'o-a', digest: 'd-a', at: 50 }));
    await observations.append(observation({ id: 'o-c', digest: 'd-c', at: 30 }));
    const all = await observations.since(0);
    expect(all.map((entry) => entry.id)).toEqual(['o-c', 'o-a', 'o-b']);
    expect((await observations.since(40)).map((entry) => entry.id)).toEqual(['o-a', 'o-b']);
  });

  it('purges observations before a threshold and reports how many it dropped', async () => {
    const { log: observations } = await log();
    await observations.append(observation({ id: 'o-old', digest: 'd-old', at: 10 }));
    await observations.append(observation({ id: 'o-new', digest: 'd-new', at: 90 }));
    expect(await observations.purge(50)).toBe(1);
    expect((await observations.since(0)).map((entry) => entry.id)).toEqual(['o-new']);
    expect(await observations.purge(50)).toBe(0);
  });

  it('drops observations outside the retention window on append', async () => {
    const { log: observations, clock } = await log({ windowMs: 100 });
    await observations.append(observation({ id: 'o-old', digest: 'd-old', at: 950 }));
    await observations.append(observation({ id: 'o-keep', digest: 'd-keep', at: 1000 }));
    clock[0] = 1100;
    await observations.append(observation({ id: 'o-new', digest: 'd-new', at: 1100 }));
    expect((await observations.since(0)).map((entry) => entry.id)).toEqual(['o-keep', 'o-new']);
  });
});

describe('spoken ledger', () => {
  it('builds keys, marks idempotently and lists per session in time order', async () => {
    const storage = new MemoryStorage();
    const ledger = createSpokenLedger({ store: storage });
    await ledger.ensureTables();
    const entry = { sessionId: 's1', intentionId: 'loop-a', observationDigest: 'd1', at: 10 };
    expect(spokenKey(entry)).toBe('s1:loop-a:d1');
    expect(await ledger.has(spokenKey(entry))).toBe(false);
    await ledger.mark(entry);
    await ledger.mark(entry);
    expect(await ledger.has(spokenKey(entry))).toBe(true);
    await ledger.mark({ ...entry, intentionId: 'loop-b', at: 5 });
    await ledger.mark({ ...entry, sessionId: 's2' });
    const list = await ledger.list('s1');
    expect(list.map((row) => row.intentionId)).toEqual(['loop-b', 'loop-a']);
    expect(await ledger.list('s2')).toHaveLength(1);
  });

  it('orders equal timestamps by intention id and digest', async () => {
    const storage = new MemoryStorage();
    const ledger = createSpokenLedger({ store: storage });
    await ledger.ensureTables();
    await ledger.mark({ sessionId: 's1', intentionId: 'b', observationDigest: 'd', at: 5 });
    await ledger.mark({ sessionId: 's1', intentionId: 'a', observationDigest: 'z', at: 5 });
    await ledger.mark({ sessionId: 's1', intentionId: 'a', observationDigest: 'a', at: 5 });
    const list = await ledger.list('s1');
    expect(list.map((row) => `${row.intentionId}:${row.observationDigest}`)).toEqual([
      'a:a',
      'a:z',
      'b:d',
    ]);
  });
});

describe('session id normalisation', () => {
  it('refuses email- and credential-shaped ids and trims accepted ones', async () => {
    const { store } = await openLoopStore();
    await expect(store.add(loop({ sessionId: 'alice@example.com' }))).rejects.toThrow(
      'session id must not look like an email address',
    );
    await expect(store.add(loop({ sessionId: 'ghp_abcdef' }))).rejects.toThrow(
      'session id must not look like a credential or key',
    );
    const added = await store.add(loop({ sessionId: ' s1 ' }));
    expect(added.sessionId).toBe('s1');
    expect((await store.list({ sessionId: ' s1 ' })).map((entry) => entry.id)).toEqual(['loop-a']);
  });
});
