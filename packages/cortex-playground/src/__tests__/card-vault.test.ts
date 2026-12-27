import { describe, expect, it } from 'vitest';

import { CARD_VAULT_TABLE, openCardVault, webLockPort } from '../card-vault.js';
import type { CardVaultBackend, CardVaultLock, WebLockManagerLike } from '../card-vault.js';
import { emptyCardReplica, parseCardReplicaText, putCard, serialiseCardReplica } from '../cards.js';
import type { CardReplica, MemoryCard } from '../cards.js';

const T1 = '2026-12-27T00:00:00Z';
const T2 = '2026-12-27T01:00:00Z';
const T3 = '2026-12-27T02:00:00Z';

function memoryBackend(options: { failPut?: boolean; failPutTimes?: number } = {}) {
  const rows = new Map<string, unknown>();
  let puts = 0;
  let gets = 0;
  let failures = options.failPutTimes ?? (options.failPut === true ? Number.POSITIVE_INFINITY : 0);
  const backend: CardVaultBackend = {
    async get<T>(table: string, key: string): Promise<T | undefined> {
      gets += 1;
      return rows.get(`${table}/${key}`) as T | undefined;
    },
    async put(table: string, key: string, value: unknown): Promise<void> {
      puts += 1;
      if (failures > 0) {
        failures -= 1;
        throw new Error('backend put failed');
      }
      rows.set(`${table}/${key}`, value);
    },
  };
  return { backend, rows, counts: () => ({ gets, puts }) };
}

function cardOf(replica: CardReplica, id: string): MemoryCard {
  const card = replica.cards.find((one) => one.id === id);
  if (card === undefined) throw new Error(`no card ${id}`);
  return card;
}

function seeded(replica: string): CardReplica {
  const outcome = putCard(
    emptyCardReplica(replica),
    { id: 'seed', text: 'seed note', tags: [] },
    T1,
  );
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.problems));
  return outcome.replica;
}

describe('openCardVault', () => {
  it('refuses a backend that is not an object with get and put', () => {
    expect(() =>
      openCardVault({ backend: null as unknown as CardVaultBackend, replica: 'alpha' }),
    ).toThrow('openCardVault needs a backend with get and put');
    expect(() =>
      openCardVault({ backend: [] as unknown as CardVaultBackend, replica: 'alpha' }),
    ).toThrow('openCardVault needs a backend with get and put');
    expect(() =>
      openCardVault({
        backend: { get: async () => undefined } as unknown as CardVaultBackend,
        replica: 'alpha',
      }),
    ).toThrow('openCardVault needs a backend with get and put');
    expect(() =>
      openCardVault({
        backend: { put: async () => undefined } as unknown as CardVaultBackend,
        replica: 'alpha',
      }),
    ).toThrow('openCardVault needs a backend with get and put');
  });

  it('refuses an invalid replica id, a blank table and a non-function clock', () => {
    const { backend } = memoryBackend();
    expect(() => openCardVault({ backend, replica: 'has space' })).toThrow(/replica id/);
    expect(() => openCardVault({ backend, replica: 'alpha', table: '  ' })).toThrow(
      'openCardVault needs a non-blank table name',
    );
    expect(() =>
      openCardVault({ backend, replica: 'alpha', now: 'soon' as unknown as () => string }),
    ).toThrow('openCardVault needs a clock function');
    expect(() =>
      openCardVault({
        backend,
        replica: 'alpha',
        lock: 'serial' as unknown as CardVaultLock,
      }),
    ).toThrow('openCardVault needs a lock function');
  });

  it('stores under the default table and key, or the table the host names', async () => {
    const one = memoryBackend();
    const vault = openCardVault({ backend: one.backend, replica: 'alpha', now: () => T1 });
    await vault.put({ id: 'a', text: 'note', tags: [] });
    expect([...one.rows.keys()]).toEqual([`${CARD_VAULT_TABLE}/cards:alpha`]);
    expect(
      parseCardReplicaText(one.rows.get(`${CARD_VAULT_TABLE}/cards:alpha`) as string).cards,
    ).toHaveLength(1);

    const two = memoryBackend();
    const custom = openCardVault({
      backend: two.backend,
      replica: 'alpha',
      table: 'cards-room',
      now: () => T1,
    });
    await custom.put({ id: 'a', text: 'note', tags: [] });
    expect([...two.rows.keys()]).toEqual(['cards-room/cards:alpha']);
  });
});

describe('CardVault.read', () => {
  it('reads an empty replica from a missing row without writing one', async () => {
    const { backend, rows, counts } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha' });
    expect(await vault.read()).toEqual(emptyCardReplica('alpha'));
    expect(rows.size).toBe(0);
    expect(counts()).toEqual({ gets: 1, puts: 0 });
  });

  it('reads back a stored snapshot after a second vault opens the same row', async () => {
    const { backend } = memoryBackend();
    const writer = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    await writer.put({ id: 'a', text: 'stored note', tags: ['work'] });
    const reader = openCardVault({ backend, replica: 'alpha' });
    const replica = await reader.read();
    expect(cardOf(replica, 'a').text).toBe('stored note');
    expect(replica.replica).toBe('alpha');
  });

  it('refuses a stored value that is not text, naming what it was', async () => {
    const objectRow = memoryBackend();
    objectRow.rows.set(`${CARD_VAULT_TABLE}/cards:alpha`, { version: 1 });
    const objectVault = openCardVault({ backend: objectRow.backend, replica: 'alpha' });
    await expect(objectVault.read()).rejects.toThrow(
      'stored card replica is not text (got object)',
    );

    const arrayRow = memoryBackend();
    arrayRow.rows.set(`${CARD_VAULT_TABLE}/cards:alpha`, []);
    const arrayVault = openCardVault({ backend: arrayRow.backend, replica: 'alpha' });
    await expect(arrayVault.read()).rejects.toThrow('stored card replica is not text (got array)');
  });

  it('refuses stored text that is not a valid replica', async () => {
    const { backend, rows } = memoryBackend();
    rows.set(`${CARD_VAULT_TABLE}/cards:alpha`, '{"version":1}');
    const vault = openCardVault({ backend, replica: 'alpha' });
    await expect(vault.read()).rejects.toThrow(
      'stored card replica is unreadable: a card replica needs a replica id matching',
    );

    rows.set(`${CARD_VAULT_TABLE}/cards:alpha`, '{not json');
    await expect(vault.read()).rejects.toThrow(
      'stored card replica is unreadable: card replica is not valid JSON',
    );
  });

  it('refuses a stored row that belongs to another replica', async () => {
    const { backend, rows } = memoryBackend();
    rows.set(`${CARD_VAULT_TABLE}/cards:alpha`, serialiseCardReplica(seeded('beta')));
    const vault = openCardVault({ backend, replica: 'alpha' });
    await expect(vault.read()).rejects.toThrow(
      'stored card replica is named "beta", this vault is "alpha"',
    );
  });
});

describe('CardVault.put', () => {
  it('creates a card and persists the new snapshot', async () => {
    const { backend, rows, counts } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    const outcome = await vault.put({ id: 'a', text: 'first note', tags: ['idea'] });
    expect(outcome.ok).toBe(true);
    expect(counts()).toEqual({ gets: 1, puts: 1 });
    const stored = parseCardReplicaText(rows.get(`${CARD_VAULT_TABLE}/cards:alpha`) as string);
    expect(cardOf(stored, 'a').text).toBe('first note');
    if (outcome.ok) expect(outcome.card.createdAt).toBe(T1);
  });

  it('returns the problems of a refused draft and writes nothing', async () => {
    const { backend, rows, counts } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    const outcome = await vault.put({ id: 'bad id', text: '', tags: [] });
    expect(outcome.ok).toBe(false);
    expect(counts()).toEqual({ gets: 1, puts: 0 });
    expect(rows.size).toBe(0);
    if (!outcome.ok) {
      expect(outcome.problems.map((problem) => problem.detail)).toEqual([
        'id must match [A-Za-z0-9][A-Za-z0-9._:-]*',
        'text must be a non-blank string',
      ]);
    }
  });

  it('uses the wall clock when no clock is supplied', async () => {
    const { backend } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha' });
    const outcome = await vault.put({ id: 'a', text: 'timed note', tags: [] });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(Number.isFinite(Date.parse(outcome.card.createdAt))).toBe(true);
    }
  });
});

describe('CardVault.forget', () => {
  it('writes a tombstone and leaves the remaining cards untouched', async () => {
    const { backend, rows } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    await vault.put({ id: 'a', text: 'keep', tags: [] });
    await vault.put({ id: 'b', text: 'drop', tags: [] });
    const outcome = await vault.forget('b');
    expect(outcome.ok).toBe(true);
    const stored = parseCardReplicaText(rows.get(`${CARD_VAULT_TABLE}/cards:alpha`) as string);
    expect(cardOf(stored, 'b')).toMatchObject({ deleted: true, text: '', tags: [] });
    expect(cardOf(stored, 'a').text).toBe('keep');
  });

  it('refuses an unknown id without writing and writes nothing on a replay', async () => {
    const { backend, counts } = memoryBackend();
    let tick = 0;
    const clock = (): string => {
      tick += 1;
      return tick === 1 ? T1 : T2;
    };
    const vault = openCardVault({ backend, replica: 'alpha', now: clock });
    await vault.put({ id: 'a', text: 'note', tags: [] });
    expect(counts().puts).toBe(1);

    const missing = await vault.forget('nope');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problems[0]?.kind).toBe('unknown-card');
    expect(counts().puts).toBe(1);

    expect((await vault.forget('a')).ok).toBe(true);
    expect(counts().puts).toBe(2);

    const replay = await vault.forget('a');
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.replay).toBe(true);
    expect(counts().puts).toBe(2);
  });
});

describe('CardVault.sync', () => {
  it('merges a remote replica, persists the local side and reports what moved', async () => {
    const { backend, rows } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T2 });
    await vault.put({ id: 'a', text: 'local note', tags: [] });

    let remote = emptyCardReplica('beta');
    const written = putCard(remote, { id: 'b', text: 'remote note', tags: ['remote'] }, T1);
    if (!written.ok) throw new Error(JSON.stringify(written.problems));
    remote = written.replica;

    const merged = await vault.sync(remote);
    expect(merged.local.cards.map((card) => card.id)).toEqual(['a', 'b']);
    expect(merged.remote.cards.map((card) => card.id)).toEqual(['a', 'b']);
    expect(merged.report.appliedToLocal).toEqual(['b']);
    expect(merged.report.appliedToRemote).toEqual(['a']);

    const stored = parseCardReplicaText(rows.get(`${CARD_VAULT_TABLE}/cards:alpha`) as string);
    expect(stored).toEqual(merged.local);
    expect((await vault.read()).cards.map((card) => card.id)).toEqual(['a', 'b']);
  });

  it('refuses a remote that is not a replica, and one carrying this replica id', async () => {
    const { backend, counts } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    await vault.sync(seeded('beta'));
    expect(counts().gets).toBe(1);

    await expect(vault.sync(null)).rejects.toThrow(
      'a card sync needs a card replica: a card replica must be an object',
    );
    await expect(vault.sync({ version: 9, replica: 'beta', cards: [] })).rejects.toThrow(
      'a card sync needs a card replica: a card replica must have version 1',
    );
    await expect(vault.sync(seeded('alpha'))).rejects.toThrow(
      'a merge needs two distinct replica ids, got "alpha" on both sides',
    );
    expect(counts().puts).toBe(1);
  });
});

describe('CardVault queueing', () => {
  it('serialises concurrent writes so no card is lost', async () => {
    const { backend } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T3 });
    const outcomes = await Promise.all(
      Array.from({ length: 20 }, (_unused, index) =>
        vault.put({ id: `card-${String(index)}`, text: `note ${String(index)}`, tags: [] }),
      ),
    );
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
    const replica = await vault.read();
    expect(replica.cards).toHaveLength(20);
    expect(replica.cards.map((card) => card.id)).toEqual(
      Array.from({ length: 20 }, (_unused, index) => `card-${String(index)}`).sort(),
    );
  });

  it('keeps serving queued operations after one fails', async () => {
    const { backend, counts } = memoryBackend({ failPutTimes: 1 });
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    const failing = vault.put({ id: 'a', text: 'first try', tags: [] });
    const following = vault.put({ id: 'b', text: 'second try', tags: [] });
    await expect(failing).rejects.toThrow('backend put failed');
    const outcome = await following;
    expect(outcome.ok).toBe(true);
    expect(counts().puts).toBe(2);
    const replica = await vault.read();
    expect(replica.cards.map((card) => card.id)).toEqual(['b']);
  });

  it('lets a queued read see a write that started before it', async () => {
    const { backend } = memoryBackend();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1 });
    const write = vault.put({ id: 'a', text: 'ordered', tags: [] });
    const read = vault.read();
    await write;
    const replica = await read;
    expect(cardOf(replica, 'a').text).toBe('ordered');
  });
});

/** A backend whose reads and writes settle after a turn, so two vaults can interleave on one row. */
function delayedBackend(delayMs: number): CardVaultBackend & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  const pause = (): Promise<void> =>
    new Promise((resolvePause) => {
      setTimeout(resolvePause, delayMs);
    });
  return {
    rows,
    async get<T>(table: string, key: string): Promise<T | undefined> {
      await pause();
      return rows.get(`${table}/${key}`) as T | undefined;
    },
    async put(table: string, key: string, value: unknown): Promise<void> {
      await pause();
      rows.set(`${table}/${key}`, value);
    },
  };
}

/** A promise mutex with the vault lock port's shape, recording every name it was handed. */
function mutexLock(): CardVaultLock & { names: string[] } {
  let chain: Promise<void> = Promise.resolve();
  const names: string[] = [];
  const lock = (<T>(name: string, task: () => Promise<T>): Promise<T> => {
    names.push(name);
    const run = chain.then(task, task);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }) as CardVaultLock & { names: string[] };
  lock.names = names;
  return lock;
}

describe('webLockPort', () => {
  it('refuses a manager that has no request function', () => {
    for (const bad of [null, undefined, 'locks', 42, {}, { request: 'later' }]) {
      expect(() => webLockPort(bad)).toThrow('webLockPort needs a lock manager with request');
    }
  });

  it('requests the exclusive mode under the given name and returns the task result', async () => {
    const calls: { name: string; mode: string }[] = [];
    const manager: WebLockManagerLike = {
      request: async (name, options, callback) => {
        calls.push({ name, mode: options.mode });
        return await callback();
      },
    };
    const lock = webLockPort(manager);
    expect(await lock('row-name', async () => 41 + 1)).toBe(42);
    expect(calls).toEqual([{ name: 'row-name', mode: 'exclusive' }]);
  });

  it('passes a failing task promise through without swallowing it', async () => {
    const manager: WebLockManagerLike = {
      request: (_name, _options, callback) => callback(),
    };
    const lock = webLockPort(manager);
    await expect(
      lock('row-name', async () => Promise.reject(new Error('task failed'))),
    ).rejects.toThrow('task failed');
  });
});

describe('CardVault lock', () => {
  it('wraps every operation in the row lock named after the table and replica', async () => {
    const { backend } = memoryBackend();
    const lock = mutexLock();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1, lock });
    await vault.put({ id: 'a', text: 'note', tags: [] });
    await vault.read();
    const custom = openCardVault({
      backend,
      replica: 'beta',
      table: 'cards-room',
      now: () => T2,
      lock,
    });
    await custom.put({ id: 'b', text: 'other', tags: [] });
    expect(lock.names).toEqual([
      `cortex-card-vault:${CARD_VAULT_TABLE}:alpha`,
      `cortex-card-vault:${CARD_VAULT_TABLE}:alpha`,
      'cortex-card-vault:cards-room:beta',
    ]);
  });

  it('lets two vaults on one backend lose a write without a lock and keep both with one', async () => {
    const unlocked = delayedBackend(5);
    const first = openCardVault({ backend: unlocked, replica: 'alpha', now: () => T1 });
    const second = openCardVault({ backend: unlocked, replica: 'alpha', now: () => T2 });
    await Promise.all([
      first.put({ id: 'one', text: 'from vault one', tags: [] }),
      second.put({ id: 'two', text: 'from vault two', tags: [] }),
    ]);
    const lost = await first.read();
    expect(lost.cards).toHaveLength(1);

    const locked = delayedBackend(5);
    const lock = mutexLock();
    const left = openCardVault({ backend: locked, replica: 'alpha', now: () => T1, lock });
    const right = openCardVault({ backend: locked, replica: 'alpha', now: () => T2, lock });
    await Promise.all([
      left.put({ id: 'one', text: 'from vault one', tags: [] }),
      right.put({ id: 'two', text: 'from vault two', tags: [] }),
    ]);
    const kept = await left.read();
    expect(kept.cards.map((card) => card.id)).toEqual(['one', 'two']);
    expect(lock.names).toHaveLength(3);
  });

  it('keeps the queue alive after a failing write and after a lock that rejects', async () => {
    const { backend, counts } = memoryBackend({ failPutTimes: 1 });
    const lock = mutexLock();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1, lock });
    const failing = vault.put({ id: 'a', text: 'first try', tags: [] });
    const following = vault.put({ id: 'b', text: 'second try', tags: [] });
    await expect(failing).rejects.toThrow('backend put failed');
    expect((await following).ok).toBe(true);
    expect(counts().puts).toBe(2);
    expect(lock.names).toHaveLength(2);

    let refusals = 1;
    const flaky: CardVaultLock = async (name, task) => {
      if (refusals > 0) {
        refusals -= 1;
        throw new Error('lock denied');
      }
      return lock(name, task);
    };
    const guarded = openCardVault({ backend, replica: 'alpha', now: () => T2, lock: flaky });
    const denied = guarded.put({ id: 'c', text: 'denied', tags: [] });
    const accepted = guarded.put({ id: 'd', text: 'accepted', tags: [] });
    await expect(denied).rejects.toThrow('lock denied');
    expect((await accepted).ok).toBe(true);
    const replica = await guarded.read();
    expect(replica.cards.map((card) => card.id)).toEqual(['b', 'd']);
  });

  it('runs sync inside the same lock as writes', async () => {
    const { backend } = memoryBackend();
    const lock = mutexLock();
    const vault = openCardVault({ backend, replica: 'alpha', now: () => T1, lock });
    await vault.put({ id: 'a', text: 'mine', tags: [] });
    const before = lock.names.length;
    await vault.sync(seeded('beta'));
    expect(lock.names.length).toBe(before + 1);
    expect(lock.names.at(-1)).toBe('cortex-card-vault:playground:alpha');
  });
});
