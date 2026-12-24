/**
 * The in-memory surfaces that hold L2 summaries and L3 profiles, keyed by their isolation scope and
 * reachable from the turns they were derived from.
 *
 * ## Why the store is the erasure surface, and not just a map
 *
 * `DESIGN-LAYERED-MEMORY.md` §6 refuses a layer that cannot show two properties: every record is
 * reachable from the turn it came from, and every read is filtered by an isolation scope. A plain
 * `Map<sessionId, summary>` shows neither. This store checks the scope on `put`, checks the filter
 * on every `get`/`list` through `rowMatchesIsolation` (the same predicate the four storage backends
 * use), and implements `TextEraser` so the existing erasure census can ask it both "how many copies
 * does this wording still have?" and "remove them".
 *
 * ## What a wording matches
 *
 * A record keeps provenance ids and never the source text, so an erasure offered the wording of a
 * turn cannot find a summary by wording alone unless the summary-printing producer copied a
 * substring. It matches on three surfaces: the record text contains an offered string, the
 * record's provenance names an offered turn id, or the record key is the offered string. That is
 * why `held` and `forget` take the same list the card erasure already hands every surface -- the
 * flattened strings of the fact row and the card, which include provenance turn ids -- and why
 * neither method claims to find a paraphrase nothing on the record mentions.
 */
import type { TextEraser } from '@agentix-e/cortex-core';
import {
  assertIsolation,
  assertIsolationFilter,
  rowMatchesIsolation,
  type IsolationContext,
  type IsolationFilter,
} from '@agentix-e/cortex-core/isolation';
import type { Profile, SessionSummary } from './layers.js';

const SCOPE_FIELDS = ['teamId', 'userId', 'agentId', 'sessionId', 'taskId'] as const;

function scopeKey(scope: IsolationContext): string {
  return SCOPE_FIELDS.map((field) => scope[field] ?? '').join('\u0001');
}

type StoredRecord = SessionSummary | Profile;

function recordKey(record: StoredRecord): string {
  return `${scopeKey(record.isolation)}\u0002${record.key}`;
}

function matches(record: StoredRecord, texts: readonly string[]): boolean {
  for (const text of texts) {
    if (typeof text !== 'string' || text === '') continue;
    if (record.key === text) return true;
    if (record.text.includes(text)) return true;
    if (record.sourceTurnIds.includes(text)) return true;
  }
  return false;
}

/** One record surface: isolation-filtered reads, provenance-aware erasure, and a count. */
type StoreCore<T extends StoredRecord> = TextEraser & {
  /** Replace the record for its `(isolation, key)` after checking the scope. */
  put(record: T): void;
  /** The record for one key under one scope, or `undefined` when the filter does not match. */
  get(key: string, filter: IsolationFilter): T | undefined;
  /** Every record a filter may read, in insertion order. */
  list(filter: IsolationFilter): readonly T[];
  /** Number of records currently held. */
  size(): number;
};

function createStore<T extends StoredRecord>(
  layer: T['layer'],
): StoreCore<T> & { eraseKey(key: string): number } {
  const records = new Map<string, T>();

  const put = (record: T): void => {
    if (record.layer !== layer) throw new Error(`only ${layer} records may be stored`);
    if (typeof record.key !== 'string' || record.key.trim() === '') {
      throw new Error('record key must not be blank');
    }
    if (typeof record.text !== 'string' || record.text.trim() === '') {
      throw new Error('record text must not be blank');
    }
    if (!Array.isArray(record.sourceTurnIds) || record.sourceTurnIds.length === 0) {
      throw new Error('record provenance must not be empty');
    }
    const isolation = assertIsolation(record.isolation);
    const normalized = Object.freeze({
      ...record,
      isolation,
      sourceTurnIds: Object.freeze([...record.sourceTurnIds]),
    }) as unknown as T;
    records.set(recordKey(normalized), normalized);
  };

  const forget = (texts: readonly string[]): number => {
    let removed = 0;
    for (const [key, record] of [...records.entries()]) {
      if (matches(record, texts)) {
        records.delete(key);
        removed += 1;
      }
    }
    return removed;
  };

  return {
    put,
    get(key, filter) {
      const wanted = assertIsolationFilter(filter);
      for (const record of records.values()) {
        if (record.key !== key) continue;
        if (rowMatchesIsolation(record.isolation, wanted)) return record;
      }
      return undefined;
    },
    list(filter) {
      const wanted = assertIsolationFilter(filter);
      return Object.freeze(
        [...records.values()].filter((record) => rowMatchesIsolation(record.isolation, wanted)),
      );
    },
    forget,
    held(texts) {
      let count = 0;
      for (const record of records.values()) if (matches(record, texts)) count += 1;
      return count;
    },
    eraseKey(key) {
      let removed = 0;
      for (const [stored, record] of [...records.entries()]) {
        if (record.key === key) {
          records.delete(stored);
          removed += 1;
        }
      }
      return removed;
    },
    size: () => records.size,
  };
}

/** One summary surface: isolation-filtered reads, provenance-aware erasure, and a count. */
export type LayeredSummaryStore = StoreCore<SessionSummary> & {
  /** Remove every record for one session id across scopes; returns how many were held. */
  eraseSession(sessionId: string): number;
};

/** One profile surface: the same contract keyed by profile slot (atom kind). */
export type LayeredProfileStore = StoreCore<Profile> & {
  /** Remove every recording of one profile slot across scopes; returns how many were held. */
  eraseProfile(kind: string): number;
};

/** Construct an empty summary surface. */
export function createLayeredSummaryStore(): LayeredSummaryStore {
  const store = createStore<SessionSummary>('l2');
  return {
    put: store.put,
    get: store.get,
    list: store.list,
    eraseSession: store.eraseKey,
    size: store.size,
    forget: store.forget,
    held: store.held,
  };
}

/** Construct an empty profile surface. */
export function createLayeredProfileStore(): LayeredProfileStore {
  const store = createStore<Profile>('l3');
  return {
    put: store.put,
    get: store.get,
    list: store.list,
    eraseProfile: store.eraseKey,
    size: store.size,
    forget: store.forget,
    held: store.held,
  };
}
