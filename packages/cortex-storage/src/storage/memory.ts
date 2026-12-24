/**
 * An in-memory `Storage`: the reference adapter a host reads before writing its own.
 *
 * ## Why this ships rather than living in a test
 *
 * The `Storage` port is the extension point the product documents for hosts that want their own
 * persistence, and an interface alone leaves two questions unanswerable without reading the SQL
 * backends: how lazy expiry is supposed to behave, and what a transaction has to undo. Those are the
 * two places a fresh implementation drifts -- a store that never expires rows query-visible, or one
 * whose `transaction` writes straight through and rolls nothing back. This class answers both in the
 * smallest amount of code that is still a faithful implementation, so a host can copy its shape
 * rather than reverse-engineer `SqlStorage`.
 *
 * ## What it matches, deliberately
 *
 * 1. **Values cross the boundary as JSON**, exactly as the SQL backends store them. Mutating an object
 *    after `put` does not change the stored row, and a value that cannot be serialised fails at the
 *    write rather than surfacing later as a different object.
 * 2. **Expiry is lazy and per table.** `get`, `put` and `query` touch one table and delete its expired
 *    rows then; there is no timer.
 * 3. **Tags are AND-matched before pagination**, so `limit`/`offset` page over rows the predicate
 *    keeps, not over rows it discards.
 * 4. **A transaction is a unit.** Writes go through the handle, the map is snapshotted before the body
 *    runs, and any throw restores the snapshot. A write from outside while a transaction is open is
 *    refused with `TransactionOpenError`, and transactions are serialised so two bodies cannot
 *    interleave. Like `SqlStorage`, reads are not refused inside a transaction; the port's contract
 *    only forbids a write that would land in somebody else's unit of work.
 *
 * ## What it is not
 *
 * It holds no file, no lock and no cross-process claim, so it is the right backend for tests, for a
 * single process and for a short-lived tool, and the wrong one for anything that has to survive a
 * restart. Durability is what `./sqlite` and `./pg` are for.
 *
 * ## The clock
 *
 * `now` is injectable for the same reason it is everywhere else in this repository: a TTL test that
 * sleeps is a test that fails on a loaded machine. Absent, it is `Date.now`.
 */
import {
  assertIsolation,
  assertIsolationFilter,
  rowMatchesIsolation,
} from '@agentix-e/cortex-core/isolation';
import type {
  IsolationContext,
  PutOptions,
  QueryPredicate,
  Storage,
  StorageTransaction,
} from '@agentix-e/cortex-core';

import { StorageClosedError, TransactionOpenError } from './errors.js';

/** Row as the store keeps it: the serialised payload, its tags, and the instant it expires. */
type MemoryRow = {
  readonly value: string;
  readonly tags: string[];
  readonly expiresAt: number | null;
  /** The row's scope, or `null` for a row written before scopes existed. */
  readonly scope: IsolationContext | null;
};

export type MemoryStorageOptions = {
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: (() => number) | undefined;
};

export class MemoryStorage implements Storage {
  readonly #tables = new Map<string, Map<string, MemoryRow>>();
  readonly #clock: () => number;
  #closed = false;
  #open = false;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: MemoryStorageOptions = {}) {
    this.#clock = options.now ?? Date.now;
  }

  async put(table: string, key: string, value: unknown, opts?: PutOptions): Promise<void> {
    this.#assertWritable('put');
    this.#put(table, key, value, opts);
  }

  async get<T>(table: string, key: string): Promise<T | undefined> {
    this.#assertUsable();
    this.#purge(table);
    const bucket = this.#tables.get(table);
    const row = bucket?.get(key);
    return row === undefined ? undefined : (JSON.parse(row.value) as T);
  }

  async del(table: string, key: string): Promise<void> {
    this.#assertWritable('del');
    this.#tables.get(table)?.delete(key);
  }

  async query<T>(table: string, predicate: QueryPredicate = {}): Promise<T[]> {
    this.#assertUsable();
    this.#purge(table);
    const iso = predicate.isolation;
    if (iso !== undefined) assertIsolationFilter(iso);
    const bucket = this.#tables.get(table);
    if (bucket === undefined) return [];
    const prefix = predicate.keyPrefix;
    const requested = predicate.tags ?? [];
    const isoOptions = { includeLegacy: predicate.includeLegacy === true };
    const values: T[] = [];
    for (const [key, row] of bucket) {
      if (prefix !== undefined && prefix !== '' && !key.startsWith(prefix)) continue;
      if (!requested.every((tag) => row.tags.includes(tag))) continue;
      if (iso !== undefined && !rowMatchesIsolation(row.scope, iso, isoOptions)) continue;
      values.push(JSON.parse(row.value) as T);
    }
    const offset = predicate.offset ?? 0;
    const end = predicate.limit === undefined ? values.length : offset + predicate.limit;
    return values.slice(offset, end);
  }

  async transaction<T>(fn: (tx: StorageTransaction) => Promise<T>): Promise<T> {
    this.#assertUsable();
    if (this.#open) throw new TransactionOpenError('transaction');
    const run = this.#queue.then(() => this.#runTransaction(fn));
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#tables.clear();
  }

  async #runTransaction<T>(fn: (tx: StorageTransaction) => Promise<T>): Promise<T> {
    const snapshot = new Map<string, Map<string, MemoryRow>>();
    for (const [table, rows] of this.#tables) {
      snapshot.set(
        table,
        new Map([...rows].map(([key, row]) => [key, { ...row, tags: [...row.tags] }])),
      );
    }
    const tx: StorageTransaction = {
      put: async (table, key, value, opts) => {
        this.#put(table, key, value, opts);
      },
      get: async <U>(table: string, key: string) => this.#get<U>(table, key),
      del: async (table, key) => {
        this.#tables.get(table)?.delete(key);
      },
    };
    this.#open = true;
    try {
      return await fn(tx);
    } catch (error) {
      this.#tables.clear();
      for (const [table, rows] of snapshot) this.#tables.set(table, rows);
      throw error;
    } finally {
      this.#open = false;
    }
  }

  async #get<T>(table: string, key: string): Promise<T | undefined> {
    this.#purge(table);
    const row = this.#tables.get(table)?.get(key);
    return row === undefined ? undefined : (JSON.parse(row.value) as T);
  }

  #put(table: string, key: string, value: unknown, opts?: PutOptions): void {
    const row: MemoryRow = {
      value: JSON.stringify(value),
      tags: [...(opts?.tags ?? [])],
      expiresAt: opts?.ttlMs === undefined ? null : this.#clock() + opts.ttlMs,
      scope: opts?.scope === undefined ? null : assertIsolation(opts.scope),
    };
    let bucket = this.#tables.get(table);
    if (bucket === undefined) {
      bucket = new Map();
      this.#tables.set(table, bucket);
    }
    bucket.set(key, row);
    this.#purge(table);
  }

  /** Delete this table's expired rows. Every read and write of a table calls this, as `SqlStorage` does. */
  #purge(table: string): void {
    const bucket = this.#tables.get(table);
    if (bucket === undefined) return;
    const now = this.#clock();
    for (const [key, row] of bucket) {
      if (row.expiresAt !== null && row.expiresAt <= now) bucket.delete(key);
    }
  }

  #assertUsable(): void {
    if (this.#closed) throw new StorageClosedError();
  }

  #assertWritable(operation: string): void {
    this.#assertUsable();
    if (this.#open) throw new TransactionOpenError(operation);
  }
}
