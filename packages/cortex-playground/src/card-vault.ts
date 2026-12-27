/**
 * The browser-side persistence binding for the memory-card replica.
 *
 * ## Why a vault rather than a store
 *
 * `cards.ts` is a pure merge protocol and has no I/O; `node/card-store.ts` gives the server its
 * file. A browser replica needs the same three verbs -- load a snapshot, write one back, merge a
 * remote snapshot -- over whatever asynchronous key-value backend the page opened. `cortex-storage`
 * already provides that backend: `openBrowserStorage` returns a `Storage` over OPFS or IndexedDB,
 * and `openIdbStorage` returns one over IndexedDB alone. This module depends on that port's shape
 * (`get` and `put`), not on the package, so a host with any compatible store can use it and the
 * root entry stays free of `node:*` and of the browser tier's own bundle.
 *
 * ## One row, one snapshot, serialised text
 *
 * A replica is stored as one row: table `playground`, key `cards:<replica>`, value the exact text
 * `serialiseCardReplica` produced. Text rather than a structured value keeps the row canonical (a
 * store that reorders object keys cannot change what is stored), gives `parseCardReplicaText` one
 * input shape to validate, and makes a corrupt row a named refusal instead of a half-parsed object.
 * A missing row is an empty replica; a row whose replica name is someone else's is refused rather
 * than merged, because adopting another replica's name would let two devices claim one stamp.
 *
 * ## Why writes are queued, and why a page queue is not enough
 *
 * `put`, `forget` and `sync` are read-modify-write over one row. Two writes started from the same
 * page would both read the same snapshot and the second would erase the first. The vault therefore
 * runs its operations one after another on a promise chain: a failure settles its caller's promise
 * but does not stall the chain, and a read queued behind a write sees the write. A replay (forgetting
 * an already forgotten card) writes nothing, so a retried request cannot rewrite the tombstone.
 *
 * The chain is per vault instance -- one page. A second tab of the same origin that opens the same
 * row has its own chain, and the two chains interleave: both read, both merge into their own
 * snapshot, both write, and one card is gone. `openCardVault` therefore takes an optional `lock`
 * port that wraps each operation in a named critical section; `webLockPort(navigator.locks)` is the
 * browser adapter (exclusive mode, released when the callback settles), and the lock name
 * `cortex-card-vault:<table>:<replica>` is the row, not the page. Without a lock the behaviour is
 * exactly the round-182 vault; with one, a second tab waits and reads the first tab's write.
 */

import {
  emptyCardReplica,
  forgetCard,
  mergeCardReplicas,
  parseCardReplica,
  parseCardReplicaText,
  putCard,
  serialiseCardReplica,
} from './cards.js';
import type { CardReplica, CardWriteOutcome, MergeOutcome } from './cards.js';

/** The table every card snapshot row is stored under unless the host names another. */
export const CARD_VAULT_TABLE = 'playground';

/** The asynchronous key-value port the vault reads and writes; `Storage` satisfies it. */
export type CardVaultBackend = {
  get<T>(table: string, key: string): Promise<T | undefined>;
  put(table: string, key: string, value: unknown): Promise<void>;
};

/**
 * One cross-tab critical section: run `task` while holding the named lock and return its result.
 *
 * The port is a function rather than a manager so the vault names the row and the host chooses the
 * facility: Web Locks in a browser, a promise mutex in a test.
 */
export type CardVaultLock = <T>(name: string, task: () => Promise<T>) => Promise<T>;

/** The part of `LockManager` that `webLockPort` uses; structural so a fake needs only `request`. */
export type WebLockManagerLike = {
  request(
    name: string,
    options: { readonly mode: 'exclusive' },
    callback: () => Promise<unknown>,
  ): Promise<unknown>;
};

/**
 * Adapt a Web Locks manager (`navigator.locks`) into a vault lock port.
 *
 * `mode: 'exclusive'` is stated rather than left to the default because a shared lock would let two
 * tabs write the same row at once, which is the thing the port exists to prevent. The lock is
 * released by the platform when the callback's promise settles, including when it rejects.
 */
export function webLockPort(manager: unknown): CardVaultLock {
  const candidate = manager as Partial<WebLockManagerLike> | null | undefined;
  if (candidate === null || candidate === undefined || typeof candidate.request !== 'function') {
    throw new Error('webLockPort needs a lock manager with request');
  }
  const locks = candidate as WebLockManagerLike;
  return <T>(name: string, task: () => Promise<T>): Promise<T> =>
    locks.request(name, { mode: 'exclusive' }, task) as Promise<T>;
}

/** What `openCardVault` needs: the backend, this replica's name and optionally a clock and table. */
export type CardVaultOptions = {
  readonly backend: CardVaultBackend;
  readonly replica: string;
  /** Clock for card instants; defaults to `new Date().toISOString()`. */
  readonly now?: () => string;
  /** Table name; defaults to {@link CARD_VAULT_TABLE}. */
  readonly table?: string;
  /**
   * Cross-tab critical section for the row; absent means page-local queueing only. Pass
   * `webLockPort(navigator.locks)` in a browser so a second tab waits for this tab's write.
   */
  readonly lock?: CardVaultLock;
};

/** One replica's persistent handle: queued reads, writes and syncs over a backend row. */
export type CardVault = {
  readonly replica: string;
  /** Read the stored snapshot; a missing row is an empty replica. */
  read(): Promise<CardReplica>;
  /** Create or replace a live card in the stored snapshot. */
  put(input: unknown): Promise<CardWriteOutcome>;
  /** Forget a card in the stored snapshot, leaving its tombstone behind. */
  forget(id: unknown): Promise<CardWriteOutcome>;
  /** Merge a remote replica into the stored one and write the merged local side back. */
  sync(remote: unknown): Promise<MergeOutcome>;
};

function assertBackend(backend: unknown): asserts backend is CardVaultBackend {
  if (
    typeof backend !== 'object' ||
    backend === null ||
    typeof (backend as CardVaultBackend).get !== 'function' ||
    typeof (backend as CardVaultBackend).put !== 'function'
  ) {
    throw new Error('openCardVault needs a backend with get and put');
  }
}

/**
 * Open one replica over a backend: bind `replica`'s row, validate the options by name, and return
 * the queued vault. Nothing is read until `read` (or `put`, `forget`, `sync`) is called.
 */
export function openCardVault(options: CardVaultOptions): CardVault {
  assertBackend(options.backend);
  const { backend, replica } = options;
  // Validates the replica id with the same rule the replica itself enforces, and throws by name.
  emptyCardReplica(replica);
  const table = options.table ?? CARD_VAULT_TABLE;
  if (typeof table !== 'string' || table.trim() === '') {
    throw new Error('openCardVault needs a non-blank table name');
  }
  const now = options.now ?? (() => new Date().toISOString());
  if (typeof now !== 'function') throw new Error('openCardVault needs a clock function');
  const lock = options.lock;
  if (lock !== undefined && typeof lock !== 'function') {
    throw new Error('openCardVault needs a lock function');
  }
  const lockName = `cortex-card-vault:${table}:${replica}`;
  const key = `cards:${replica}`;

  const load = async (): Promise<CardReplica> => {
    const stored = await backend.get<unknown>(table, key);
    if (stored === undefined) return emptyCardReplica(replica);
    if (typeof stored !== 'string') {
      throw new Error(
        `stored card replica is not text (got ${Array.isArray(stored) ? 'array' : typeof stored})`,
      );
    }
    let parsed: CardReplica;
    try {
      parsed = parseCardReplicaText(stored);
    } catch (error) {
      throw new Error(`stored card replica is unreadable: ${(error as Error).message}`);
    }
    if (parsed.replica !== replica) {
      throw new Error(
        `stored card replica is named "${parsed.replica}", this vault is "${replica}"`,
      );
    }
    return parsed;
  };

  const save = async (next: CardReplica): Promise<void> => {
    await backend.put(table, key, serialiseCardReplica(next));
  };

  let tail: Promise<void> = Promise.resolve();
  const queue = <T>(body: () => Promise<T>): Promise<T> => {
    const gated = (): Promise<T> => (lock === undefined ? body() : lock(lockName, body));
    const run = tail.then(gated, gated);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const put = (input: unknown): Promise<CardWriteOutcome> =>
    queue(async () => {
      const outcome = putCard(await load(), input, now());
      if (!outcome.ok) return outcome;
      await save(outcome.replica);
      return outcome;
    });

  const forget = (id: unknown): Promise<CardWriteOutcome> =>
    queue(async () => {
      const outcome = forgetCard(await load(), id, now());
      if (!outcome.ok || outcome.replay) return outcome;
      await save(outcome.replica);
      return outcome;
    });

  const sync = (remote: unknown): Promise<MergeOutcome> =>
    queue(async () => {
      let incoming: CardReplica;
      try {
        incoming = parseCardReplica(remote);
      } catch (error) {
        throw new Error(`a card sync needs a card replica: ${(error as Error).message}`);
      }
      const merged = mergeCardReplicas(await load(), incoming);
      await save(merged.local);
      return merged;
    });

  return { replica, read: () => queue(load), put, forget, sync };
}
