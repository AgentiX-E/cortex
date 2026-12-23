/**
 * `MemoryStorage` against the `Storage` contract: lazy expiry, JSON isolation, tag-filtered paging,
 * transaction rollback and the two refusal classes the SQL backends share.
 *
 * The clock is injected rather than slept on; every expiry assertion moves the clock by hand.
 */
import { describe, expect, it } from 'vitest';

import { StorageClosedError, TransactionOpenError } from '../storage/errors.js';
import { MemoryStorage } from '../storage/memory.js';

function clock(start = 1_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('MemoryStorage', () => {
  it('stores and returns a JSON copy, so mutating the caller object does not change the row', async () => {
    const storage = new MemoryStorage();
    const value = { name: 'cortex', tags: ['a'] };
    await storage.put('facts', 'one', value);
    value.tags.push('mutated');
    expect(await storage.get('facts', 'one')).toEqual({ name: 'cortex', tags: ['a'] });
  });

  it('returns undefined for a missing table, key or row and deletes a row', async () => {
    const storage = new MemoryStorage();
    expect(await storage.get('absent', 'x')).toBeUndefined();
    await storage.put('t', 'x', { v: 1 });
    expect(await storage.get('t', 'x')).toEqual({ v: 1 });
    await storage.del('t', 'x');
    expect(await storage.get('t', 'x')).toBeUndefined();
    await storage.del('missing', 'x');
    expect(await storage.query('missing')).toEqual([]);
  });

  it('expires a row on get, put and query against the injected clock', async () => {
    const c = clock();
    const storage = new MemoryStorage({ now: c.now });
    await storage.put('t', 'a', 1, { ttlMs: 100, tags: ['x'] });
    await storage.put('t', 'b', 2, { tags: ['x'] });
    expect(await storage.get('t', 'a')).toBe(1);
    c.advance(100);
    expect(await storage.get('t', 'a')).toBeUndefined();
    expect(await storage.query<number>('t')).toEqual([2]);

    await storage.put('t', 'c', 3, { ttlMs: 5 });
    c.advance(5);
    // The next put touches the table and purges c along with any other expired row.
    await storage.put('t', 'd', 4);
    expect(await storage.query<number>('t')).toEqual([2, 4]);
  });

  it('purges an expired row before filtering a query over tags and prefix', async () => {
    const c = clock();
    const storage = new MemoryStorage({ now: c.now });
    await storage.put('t', 'keep', { n: 1 }, { tags: ['a', 'b'] });
    await storage.put('t', 'drop', { n: 2 }, { tags: ['a'] });
    await storage.put('t', 'other', { n: 3 }, { tags: ['b'] });
    c.advance(10);
    await storage.put('t', 'expired', { n: 9 }, { ttlMs: 1, tags: ['a'] });
    await storage.put('t', 'expired2', { n: 8 }, { ttlMs: 1 });
    c.advance(1);
    expect(await storage.query<{ n: number }>('t', { tags: ['a', 'b'] })).toEqual([{ n: 1 }]);
    expect(await storage.query<{ n: number }>('t', { tags: [] })).toEqual([
      { n: 1 },
      { n: 2 },
      { n: 3 },
    ]);
    expect(await storage.query<{ n: number }>('t', { keyPrefix: 'z' })).toEqual([]);
    expect(await storage.query<{ n: number }>('t', { keyPrefix: '' })).toHaveLength(3);
  });

  it('pages after the tag filter, not before it', async () => {
    const storage = new MemoryStorage();
    const rows = [
      ['a', 'yes'],
      ['b', 'no'],
      ['c', 'yes'],
      ['d', 'yes'],
    ] as const;
    for (const [key, tag] of rows) {
      await storage.put('t', key, key, { tags: [tag] });
    }
    expect(await storage.query<string>('t', { tags: ['yes'], limit: 2, offset: 1 })).toEqual([
      'c',
      'd',
    ]);
    expect(await storage.query<string>('t', { tags: ['yes'] })).toEqual(['a', 'c', 'd']);
  });

  it('defaults the clock to Date.now when none is given', async () => {
    const storage = new MemoryStorage();
    await storage.put('t', 'a', 1, { ttlMs: 60_000 });
    expect(await storage.get('t', 'a')).toBe(1);
  });

  it('commits a transaction and rolls back both writes when the body throws', async () => {
    const storage = new MemoryStorage();
    await storage.put('t', 'before', 0);
    const committed = await storage.transaction(async (tx) => {
      await tx.put('t', 'a', 1);
      expect(await tx.get<number>('t', 'a')).toBe(1);
      expect(await tx.get('t', 'absent')).toBeUndefined();
      expect(await tx.get('missing', 'a')).toBeUndefined();
      await tx.del('t', 'absent');
      return 'ok';
    });
    expect(committed).toBe('ok');
    expect(await storage.get('t', 'a')).toBe(1);

    await expect(
      storage.transaction(async (tx) => {
        await tx.put('t', 'a', 2);
        await tx.put('t', 'b', 3);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await storage.get('t', 'a')).toBe(1);
    expect(await storage.get('t', 'b')).toBeUndefined();

    // A failed transaction does not wedge the queue: the next one still runs.
    await storage.transaction(async (tx) => {
      await tx.put('t', 'c', 4);
    });
    expect(await storage.get('t', 'c')).toBe(4);
  });

  it('refuses a write from outside while a transaction is open, and a nested transaction', async () => {
    const storage = new MemoryStorage();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const running = storage.transaction(async (tx) => {
      entered();
      await gate;
      await tx.put('t', 'inside', 1);
    });
    await started;
    await expect(storage.put('t', 'outside', 2)).rejects.toBeInstanceOf(TransactionOpenError);
    await expect(storage.del('t', 'x')).rejects.toBeInstanceOf(TransactionOpenError);
    await expect(storage.transaction(async () => undefined)).rejects.toBeInstanceOf(
      TransactionOpenError,
    );
    release();
    await running;
    expect(await storage.get('t', 'inside')).toBe(1);
  });

  it('serialises two transactions so they cannot interleave', async () => {
    const storage = new MemoryStorage();
    const order: string[] = [];
    const first = storage.transaction(async (tx) => {
      order.push('first-start');
      await Promise.resolve();
      await tx.put('t', 'a', 1);
      order.push('first-end');
    });
    const second = storage.transaction(async (tx) => {
      order.push('second-start');
      await tx.put('t', 'b', 2);
      order.push('second-end');
    });
    await Promise.all([first, second]);
    expect(order).toEqual(['first-start', 'first-end', 'second-start', 'second-end']);
    expect(await storage.get('t', 'b')).toBe(2);
  });

  it('refuses every operation after close, and closes idempotently', async () => {
    const storage = new MemoryStorage();
    await storage.put('t', 'a', 1);
    await storage.close();
    await storage.close();
    await expect(storage.put('t', 'a', 1)).rejects.toBeInstanceOf(StorageClosedError);
    await expect(storage.get('t', 'a')).rejects.toBeInstanceOf(StorageClosedError);
    await expect(storage.del('t', 'a')).rejects.toBeInstanceOf(StorageClosedError);
    await expect(storage.query('t')).rejects.toBeInstanceOf(StorageClosedError);
    await expect(storage.transaction(async () => undefined)).rejects.toBeInstanceOf(
      StorageClosedError,
    );
  });
});
