import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import { ProactiveConfigError, textDigest } from '@agentix-e/cortex-core';
import type { ProactiveSwitchInput, SessionAwareMemorySystem } from '@agentix-e/cortex-core';
import {
  PROACTIVE_DEFAULT_OVERLAP_THRESHOLD,
  PROACTIVE_DEFAULT_THRESHOLD,
  PROACTIVE_PROMOTION_THRESHOLD,
  ProactiveStoreError,
  createProactiveMemory,
  createProactiveStore,
  spokenKey,
} from '../index.js';
import type { ProactiveStore } from '../index.js';

const memory: SessionAwareMemorySystem = {
  name: 'stub-memory',
  answer: async () => null,
  answerSessions: async () => null,
};

type SetupOptions = {
  switch?: ProactiveSwitchInput | 'env';
  env?: Readonly<Record<string, string | undefined>>;
  threshold?: number;
  overlapThreshold?: number;
  withoutTables?: boolean;
};

async function setup(options: SetupOptions = {}) {
  const storage = new MemoryStorage();
  const clock = [1000];
  const store: ProactiveStore = createProactiveStore({
    store: storage,
    now: () => clock[0] as number,
  });
  if (options.withoutTables !== true) await store.ensureTables();
  const proactive = createProactiveMemory({
    memory,
    store,
    now: () => clock[0] as number,
    ...(options.switch === 'env' || options.switch === undefined ? {} : { switch: options.switch }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
    ...(options.overlapThreshold === undefined
      ? {}
      : { overlapThreshold: options.overlapThreshold }),
  });
  return { proactive, store, storage, clock };
}

describe('createProactiveMemory', () => {
  it('is silent and touches no storage when switched off', async () => {
    const { proactive, store, storage } = await setup({ switch: false, withoutTables: true });
    const calls: string[] = [];
    const raw = storage as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const method of ['put', 'get', 'del', 'query', 'transaction']) {
      const original = raw[method] as (...args: unknown[]) => unknown;
      raw[method] = (...args: unknown[]) => {
        calls.push(method);
        return original.apply(storage, args);
      };
    }
    const decision = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'expense  report', at: 10 },
    });
    expect(decision).toEqual({
      schema: 'operon.proactive.decision/1',
      intentionId: null,
      observationDigest: textDigest('expense report'),
      status: 'silent',
      reason: 'switch-off',
      score: 0,
    });
    expect(proactive.census()).toEqual({
      consults: 0,
      spoken: 0,
      silent: 0,
      promoted: 0,
      byReason: {
        'switch-off': 0,
        'no-open-loop': 0,
        expired: 0,
        'not-due': 0,
        'already-spoken': 0,
        'low-overlap': 0,
        'low-confidence': 0,
      },
    });
    expect(calls).toEqual([]);
    await expect(store.openLoops.list()).rejects.toThrow(ProactiveStoreError);
  });

  it('takes its switch from the environment and refuses a bad spelling', async () => {
    const enabled = await setup({ env: { CORTEX_PROACTIVE: 'on' } });
    await enabled.proactive.addOpenLoop({
      sessionId: 's1',
      text: 'file the report',
      targets: ['report'],
    });
    const decision = await enabled.proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'the report is due', at: 10 },
    });
    expect(decision.status).toBe('speak');
    await expect(setup({ env: { CORTEX_PROACTIVE: 'sometimes' } })).rejects.toThrow(
      ProactiveConfigError,
    );
  });

  it('reports no-open-loop and counts it by reason', async () => {
    const { proactive } = await setup({ switch: true });
    const decision = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'anything', at: 10 },
    });
    expect(decision.reason).toBe('no-open-loop');
    expect(proactive.census().silent).toBe(1);
    expect(proactive.census().byReason['no-open-loop']).toBe(1);
    expect(proactive.census().consults).toBe(1);
  });

  it('adds a deterministic open loop, merging a repeat and refusing blank text', async () => {
    const { proactive, clock } = await setup({ switch: true });
    await expect(proactive.addOpenLoop({ sessionId: 's1', text: '   ' })).rejects.toThrow(
      'open loop text must not be blank',
    );
    clock[0] = 42;
    const loop = await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'submit the expense report',
      dueAt: 900,
      owner: 'user-a',
    });
    expect(loop.id).toMatch(/^loop-[0-9a-f]{16}$/);
    expect(loop.text).toBe('submit the expense report');
    expect(loop.targets).toEqual([]);
    expect(loop.createdAt).toBe(42);
    expect(loop.dueAt).toBe(900);
    expect(loop.owner).toBe('user-a');
    expect(loop.status).toBe('open');

    const merged = await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'submit the expense report',
      targets: ['expense report'],
      dueAt: 500,
    });
    expect(merged.id).toBe(loop.id);
    expect(merged.targets).toEqual(['expense report']);
    expect(merged.dueAt).toBe(500);
    expect(merged.owner).toBe('user-a');

    const plain = await proactive.addOpenLoop({ sessionId: 's2', text: 'call the bank' });
    expect(plain.targets).toEqual([]);
    expect('dueAt' in plain).toBe(false);
    expect('owner' in plain).toBe(false);
  });

  it('speaks on a matching observation, marks the ledger, moves the loop and promotes', async () => {
    const { proactive, store, clock } = await setup({ switch: true });
    const loop = await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'submit the expense report',
      targets: ['expense report'],
    });
    clock[0] = 2000;
    const decision = await proactive.consult({
      sessionId: 's1',
      observation: {
        id: 'o1',
        text: 'the expense report is on screen',
        at: 1999,
        source: 'screen',
        kind: 'ui',
      },
    });
    expect(decision.status).toBe('speak');
    expect(decision.reason).toBe('speak');
    expect(decision.intentionId).toBe(loop.id);
    expect(decision.observationDigest).toBe(textDigest('the expense report is on screen'));
    expect(decision.score).toBe(1);

    const census = proactive.census();
    expect(census.spoken).toBe(1);
    expect(census.promoted).toBe(1);
    expect(PROACTIVE_PROMOTION_THRESHOLD).toBe(0.5);

    const ledger = await store.spoken.list('s1');
    expect(ledger).toEqual([
      {
        sessionId: 's1',
        intentionId: loop.id,
        observationDigest: decision.observationDigest,
        at: 2000,
      },
    ]);
    expect((await store.openLoops.get(loop.id))?.status).toBe('spoken');
    const stored = await store.observations.since(0);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: 'o1', source: 'screen', kind: 'ui', sessionId: 's1' });
  });

  it('uses the default thresholds when none are supplied', async () => {
    expect(PROACTIVE_DEFAULT_THRESHOLD).toBe(0.5);
    expect(PROACTIVE_DEFAULT_OVERLAP_THRESHOLD).toBe(0.4);
    const { proactive } = await setup({ switch: true });
    await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'check the report',
      targets: ['expense', 'report'],
    });
    const decision = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'expense line', at: 10 },
    });
    expect(decision.status).toBe('speak');
    expect(decision.score).toBe(0.5);
  });

  it('writes the observation before deciding and ignores older copies of its digest', async () => {
    const { proactive, store, clock } = await setup({ switch: true });
    await proactive.addOpenLoop({ sessionId: 's1', text: 'file the report', targets: ['report'] });
    const first = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'nothing relevant', at: 10 },
    });
    expect(first.reason).toBe('low-overlap');
    clock[0] = 20;
    const second = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o2', text: 'the  report  is due', at: 20 },
    });
    expect(second.status).toBe('speak');
    expect(second.observationDigest).toBe(textDigest('the report is due'));
    const stored = await store.observations.since(0);
    expect(stored.map((entry) => entry.id)).toEqual(['o1', 'o2']);
  });

  it('reports already-spoken when the ledger holds the loop for this observation', async () => {
    const { proactive, store } = await setup({ switch: true });
    const loop = await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'submit the expense report',
      targets: ['expense report'],
    });
    const digest = textDigest('the expense report is on screen');
    await store.spoken.mark({
      sessionId: 's1',
      intentionId: loop.id,
      observationDigest: digest,
      at: 5,
    });
    const decision = await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'the expense report is on screen', at: 10 },
    });
    expect(decision.reason).toBe('already-spoken');
    expect(proactive.census().byReason['already-spoken']).toBe(1);
  });

  it('keeps the ledger across a switch cycle', async () => {
    const storage = new MemoryStorage();
    const clock = [100];
    const store = createProactiveStore({ store: storage, now: () => clock[0] as number });
    await store.ensureTables();
    const loop = {
      id: 'loop-a',
      sessionId: 's1',
      text: 'submit the expense report',
      targets: ['expense report'],
      status: 'open' as const,
      createdAt: 1,
      digest: 'digest-a',
    };
    await store.openLoops.add(loop);
    const digest = textDigest('the expense report is on screen');
    await store.spoken.mark({
      sessionId: 's1',
      intentionId: loop.id,
      observationDigest: digest,
      at: 5,
    });

    const off = createProactiveMemory({
      memory,
      store,
      switch: false,
      now: () => clock[0] as number,
    });
    expect(
      (
        await off.consult({
          sessionId: 's1',
          observation: { id: 'o1', text: 'the expense report is on screen', at: 10 },
        })
      ).reason,
    ).toBe('switch-off');
    const on = createProactiveMemory({
      memory,
      store,
      switch: true,
      now: () => clock[0] as number,
    });
    expect(
      (
        await on.consult({
          sessionId: 's1',
          observation: { id: 'o1', text: 'the expense report is on screen', at: 10 },
        })
      ).reason,
    ).toBe('already-spoken');
  });

  it('speaks explicitly, idempotently, and reuses a stored observation when present', async () => {
    const { proactive, store } = await setup({ switch: true });
    const loop = await proactive.addOpenLoop({
      sessionId: 's1',
      text: 'file the report',
      targets: ['report'],
    });
    const digest = textDigest('the report is due');
    await expect(
      proactive.speak({ sessionId: 's1', intentionId: 'missing', observationDigest: digest }),
    ).rejects.toThrow('open loop missing is not stored in session s1');

    await proactive.speak({ sessionId: 's1', intentionId: loop.id, observationDigest: digest });
    expect(
      await store.spoken.has(
        spokenKey({ sessionId: 's1', intentionId: loop.id, observationDigest: digest }),
      ),
    ).toBe(true);
    expect((await store.openLoops.get(loop.id))?.status).toBe('spoken');

    // Second call: the loop is already spoken (transition refused) and the ledger entry exists.
    await proactive.speak({ sessionId: 's1', intentionId: loop.id, observationDigest: digest });
    expect(await store.spoken.list('s1')).toHaveLength(1);

    // A stored observation supplies the promoted text; without one the loop text is used.
    const other = await proactive.addOpenLoop({
      sessionId: 's2',
      text: 'call the bank today',
      targets: ['bank'],
    });
    await proactive.consult({
      sessionId: 's2',
      observation: { id: 'o9', text: 'the bank called', at: 20 },
    });
    // The stored observation supplies the promoted text when its digest is named.
    await proactive.speak({
      sessionId: 's2',
      intentionId: other.id,
      observationDigest: textDigest('the bank called'),
    });
    const second = await proactive.addOpenLoop({
      sessionId: 's3',
      text: 'ship the parcel',
      targets: ['parcel'],
    });
    await proactive.speak({
      sessionId: 's3',
      intentionId: second.id,
      observationDigest: textDigest('parcel is ready'),
    });
    expect(other.id).not.toBe(second.id);
    expect(proactive.census().promoted).toBeGreaterThan(0);
  });

  it('resolves a known loop and refuses an unknown one', async () => {
    const { proactive, store } = await setup({ switch: true });
    const loop = await proactive.addOpenLoop({ sessionId: 's1', text: 'file the report' });
    await proactive.resolve({ sessionId: 's1', intentionId: loop.id });
    expect((await store.openLoops.get(loop.id))?.status).toBe('resolved');
    await expect(proactive.resolve({ sessionId: 's1', intentionId: 'missing' })).rejects.toThrow(
      ProactiveStoreError,
    );
    await expect(proactive.resolve({ sessionId: 'other', intentionId: loop.id })).rejects.toThrow(
      'open loop',
    );
  });

  it('returns a census snapshot that cannot mutate the internal counters', async () => {
    const { proactive } = await setup({ switch: true });
    await proactive.addOpenLoop({ sessionId: 's1', text: 'file the report', targets: ['report'] });
    await proactive.consult({
      sessionId: 's1',
      observation: { id: 'o1', text: 'report due', at: 1 },
    });
    const snapshot = proactive.census();
    (snapshot.byReason as Record<string, number>)['low-overlap'] = 99;
    expect(proactive.census().byReason['low-overlap']).toBe(0);
  });
});

describe('session id normalisation', () => {
  it('refuses email- and credential-shaped ids at the view boundary', async () => {
    const { proactive } = await setup({ switch: true });
    await expect(
      proactive.consult({
        sessionId: 'alice@example.com',
        observation: { id: 'o1', text: 'report', at: 1 },
      }),
    ).rejects.toThrow('session id must not look like an email address');
    await expect(
      proactive.addOpenLoop({ sessionId: 'ghp_abcdef', text: 'file the report' }),
    ).rejects.toThrow('session id must not look like a credential or key');
  });
});
