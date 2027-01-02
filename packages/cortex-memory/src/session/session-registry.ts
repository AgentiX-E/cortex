/**
 * The session registry: one row per session, one row per turn, one row per summary.
 *
 * ## The three tables and why turns are one of them
 *
 * `session.registry` records that a session exists (its owner and when it was first and last
 * touched), `session.turn` holds the turns under the baseline turn identity `turnId(sessionId,
 * ordinal)`, and `session.summary` holds the recomputable extractive summary. The window and the
 * cross-session view both read turns through this store, so `(sessionId, ordinal)` is the only
 * turn identity in the profile — the same one the corpus uses.
 *
 * ## Determinism
 *
 * `list` orders by `updatedAt` descending and breaks ties by session id; `turns` orders by ordinal
 * ascending; `touch` is idempotent by key, keeping the first `createdAt` and the latest
 * `updatedAt`. Nothing here reads a clock: `now` is injected, and `at` on a touch defaults to it.
 */

import { PROACTIVE_TABLES, normalizeSessionId } from '@agentix-e/cortex-core';
import type { SessionSummary as ContinuitySummary, Storage } from '@agentix-e/cortex-core';
import { turnId } from '../corpus.js';
import {
  SESSION_STORE_SCHEMA,
  compareText,
  ensureTable,
  readRows,
  requireTable,
} from '../proactive/table.js';
import { SessionStoreError } from './errors.js';

/** One row of the session registry. */
export type SessionRow = {
  readonly sessionId: string;
  readonly owner?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
};

/** One stored turn. `role` is stored as given; the window narrows it at ingest. */
export type SessionTurnRow = {
  readonly sessionId: string;
  readonly ordinal: number;
  readonly role: string;
  readonly text: string;
  readonly at: number;
};

/** What the session continuity profile needs from storage. */
export interface SessionStore {
  touch(input: { sessionId: string; owner?: string; at?: number }): Promise<SessionRow>;
  list(input?: { owner?: string; limit?: number }): Promise<SessionRow[]>;
  summary(input: { sessionId: string }): Promise<ContinuitySummary | undefined>;
  setSummary(summary: ContinuitySummary): Promise<void>;
  appendTurn(turn: SessionTurnRow): Promise<void>;
  turns(sessionId: string): Promise<SessionTurnRow[]>;
  lastOrdinal(sessionId: string): Promise<number>;
  ensureTables(): Promise<void>;
}

/** The registry is the session store; the alias names the role in a call site. */
export type SessionRegistry = SessionStore;

function compareRows(a: SessionRow, b: SessionRow): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return compareText(a.sessionId, b.sessionId);
}

function registryKey(sessionId: string): string {
  return `session:${sessionId}`;
}

/** Create the session registry over an injected `Storage`. */
export function createSessionRegistry(options: {
  store: Storage;
  now: () => number;
}): SessionRegistry {
  const { store } = options;
  const fail = (message: string): Error => new SessionStoreError(message);
  const registryTable = PROACTIVE_TABLES.sessionRegistry;
  const summaryTable = PROACTIVE_TABLES.sessionSummary;
  const turnTable = PROACTIVE_TABLES.sessionTurn;

  const touch = async (input: {
    sessionId: string;
    owner?: string;
    at?: number;
  }): Promise<SessionRow> => {
    await requireTable(store, registryTable, fail);
    const sessionId = normalizeSessionId(input.sessionId);
    const at = input.at ?? options.now();
    const existing = await store.get<SessionRow>(registryTable, registryKey(sessionId));
    const row: SessionRow =
      existing === undefined
        ? {
            sessionId,
            ...(input.owner === undefined ? {} : { owner: input.owner }),
            createdAt: at,
            updatedAt: at,
          }
        : {
            ...existing,
            ...(input.owner === undefined ? {} : { owner: input.owner }),
            updatedAt: Math.max(existing.updatedAt, at),
          };
    await store.put(registryTable, registryKey(sessionId), row);
    return row;
  };

  const list = async (input: { owner?: string; limit?: number } = {}): Promise<SessionRow[]> => {
    await requireTable(store, registryTable, fail);
    const rows = await readRows<SessionRow>(store, registryTable);
    const filtered = rows
      .filter((row) => input.owner === undefined || row.owner === input.owner)
      .sort(compareRows);
    if (input.limit === undefined) return filtered;
    const cap = Number.isInteger(input.limit) && input.limit > 0 ? input.limit : 0;
    return filtered.slice(0, cap);
  };

  const summary = async (input: { sessionId: string }): Promise<ContinuitySummary | undefined> => {
    await requireTable(store, summaryTable, fail);
    return store.get<ContinuitySummary>(summaryTable, normalizeSessionId(input.sessionId));
  };

  const setSummary = async (value: ContinuitySummary): Promise<void> => {
    await requireTable(store, summaryTable, fail);
    const sessionId = normalizeSessionId(value.sessionId);
    await store.put(summaryTable, sessionId, { ...value, sessionId });
  };

  const appendTurn = async (turn: SessionTurnRow): Promise<void> => {
    await requireTable(store, turnTable, fail);
    const sessionId = normalizeSessionId(turn.sessionId);
    const key = turnId(sessionId, turn.ordinal);
    const existing = await store.get<SessionTurnRow>(turnTable, key);
    if (existing !== undefined) {
      throw new SessionStoreError(`session ${sessionId} already holds ordinal ${turn.ordinal}`);
    }
    await store.put(turnTable, key, { ...turn, sessionId });
  };

  const turns = async (sessionId: string): Promise<SessionTurnRow[]> => {
    await requireTable(store, turnTable, fail);
    const id = normalizeSessionId(sessionId);
    const rows = await readRows<SessionTurnRow>(store, turnTable);
    return rows.filter((row) => row.sessionId === id).sort((a, b) => a.ordinal - b.ordinal);
  };

  const lastOrdinal = async (sessionId: string): Promise<number> => {
    const rows = await turns(sessionId);
    const last = rows[rows.length - 1];
    return last === undefined ? -1 : last.ordinal;
  };

  const ensureTables = async (): Promise<void> => {
    await ensureTable(store, registryTable, SESSION_STORE_SCHEMA, fail);
    await ensureTable(store, summaryTable, SESSION_STORE_SCHEMA, fail);
    await ensureTable(store, turnTable, SESSION_STORE_SCHEMA, fail);
  };

  return { touch, list, summary, setSummary, appendTurn, turns, lastOrdinal, ensureTables };
}
