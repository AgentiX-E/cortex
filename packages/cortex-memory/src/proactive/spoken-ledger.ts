/**
 * The spoken ledger: which loop was already raised on which observation, in which session.
 *
 * ## Why the key includes the observation
 *
 * "Already spoken" is not a property of the loop alone: the same loop may legitimately be raised
 * again when a new observation makes it relevant. The identity of one raising is the triple
 * `sessionId:intentionId:observationDigest`, which is the ledger key. A second `mark` for the same
 * triple is a no-op, so the consult path and an explicit `speak` call cannot double-count one
 * raising.
 */

import { PROACTIVE_TABLES, normalizeSessionId } from '@agentix-e/cortex-core';
import type { SpokenEntry, Storage } from '@agentix-e/cortex-core';
import { ProactiveStoreError } from './errors.js';
import {
  PROACTIVE_STORE_SCHEMA,
  compareText,
  ensureTable,
  readRows,
  requireTable,
} from './table.js';

export type SpokenLedger = {
  has(key: string): Promise<boolean>;
  mark(entry: SpokenEntry): Promise<void>;
  list(sessionId: string): Promise<SpokenEntry[]>;
  ensureTables(): Promise<void>;
};

/** The ledger key of one raising. */
export function spokenKey(entry: {
  readonly sessionId: string;
  readonly intentionId: string;
  readonly observationDigest: string;
}): string {
  return `${entry.sessionId}:${entry.intentionId}:${entry.observationDigest}`;
}

function compareEntries(a: SpokenEntry, b: SpokenEntry): number {
  if (a.at !== b.at) return a.at - b.at;
  if (a.intentionId !== b.intentionId) return compareText(a.intentionId, b.intentionId);
  return compareText(a.observationDigest, b.observationDigest);
}

/** Create the spoken ledger over an injected `Storage`. */
export function createSpokenLedger(options: { store: Storage }): SpokenLedger {
  const { store } = options;
  const table = PROACTIVE_TABLES.spoken;
  const fail = (message: string): Error => new ProactiveStoreError(message);

  const has = async (key: string): Promise<boolean> => {
    await requireTable(store, table, fail);
    return (await store.get<SpokenEntry>(table, key)) !== undefined;
  };

  const mark = async (entry: SpokenEntry): Promise<void> => {
    await requireTable(store, table, fail);
    const incoming: SpokenEntry = { ...entry, sessionId: normalizeSessionId(entry.sessionId) };
    const key = spokenKey(incoming);
    const existing = await store.get<SpokenEntry>(table, key);
    if (existing !== undefined) return;
    await store.put(table, key, incoming);
  };

  const list = async (sessionId: string): Promise<SpokenEntry[]> => {
    await requireTable(store, table, fail);
    const id = normalizeSessionId(sessionId);
    const rows = await readRows<SpokenEntry>(store, table);
    return rows.filter((row) => row.sessionId === id).sort(compareEntries);
  };

  const ensureTables = async (): Promise<void> => {
    await ensureTable(store, table, PROACTIVE_STORE_SCHEMA, fail);
  };

  return { has, mark, list, ensureTables };
}
