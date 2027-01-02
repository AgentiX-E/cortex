/**
 * The observation log: every observation the proactive profile was handed, deduplicated by digest.
 *
 * ## Why observations are deduplicated
 *
 * The same wording arrives repeatedly — a page re-renders, a screenshot OCRs the same line — and
 * each copy would occupy a slot in the evidence the decision reads. The digest of the normalised
 * text is the identity: the first copy is stored and returned for every later copy, so a duplicate
 * stream collapses to "unique observations" which is the quantity the census reports.
 *
 * ## The retention window
 *
 * `windowMs` bounds how far back the log looks: when set, an append that lands after the window
 * drops rows older than `now() - windowMs`. `purge(before)` is the explicit form for a caller that
 * wants to schedule the sweep itself.
 */

import { PROACTIVE_TABLES, normalizeSessionId } from '@agentix-e/cortex-core';
import type { ProactiveObservation, Storage } from '@agentix-e/cortex-core';
import { ProactiveStoreError } from './errors.js';
import {
  PROACTIVE_STORE_SCHEMA,
  compareText,
  ensureTable,
  readRows,
  requireTable,
} from './table.js';

export type ObservationLog = {
  append(observation: ProactiveObservation): Promise<ProactiveObservation>;
  since(ts: number): Promise<ProactiveObservation[]>;
  purge(before: number): Promise<number>;
  ensureTables(): Promise<void>;
};

function compareObservations(a: ProactiveObservation, b: ProactiveObservation): number {
  if (a.at !== b.at) return a.at - b.at;
  return compareText(a.id, b.id);
}

function observationKey(id: string): string {
  return `obs:${id}`;
}

/** Create the observation log over an injected `Storage`. */
export function createObservationLog(options: {
  store: Storage;
  now: () => number;
  windowMs?: number;
}): ObservationLog {
  const { store } = options;
  const table = PROACTIVE_TABLES.observation;
  const fail = (message: string): Error => new ProactiveStoreError(message);
  const windowMs = options.windowMs;

  const read = async (): Promise<ProactiveObservation[]> => {
    await requireTable(store, table, fail);
    return readRows<ProactiveObservation>(store, table);
  };

  const append = async (observation: ProactiveObservation): Promise<ProactiveObservation> => {
    const sessionId = normalizeSessionId(observation.sessionId);
    const incoming: ProactiveObservation = { ...observation, sessionId };
    const rows = await read();
    const existing = rows.find((row) => row.digest === observation.digest);
    if (existing !== undefined) return existing;

    await store.put(table, observationKey(observation.id), incoming);

    if (windowMs !== undefined && Number.isFinite(windowMs)) {
      const cutoff = options.now() - windowMs;
      for (const row of rows) {
        if (row.at < cutoff) await store.del(table, observationKey(row.id));
      }
    }
    return incoming;
  };

  const since = async (ts: number): Promise<ProactiveObservation[]> => {
    const rows = await read();
    return rows.filter((row) => row.at >= ts).sort(compareObservations);
  };

  const purge = async (before: number): Promise<number> => {
    const rows = await read();
    const stale = rows.filter((row) => row.at < before);
    for (const row of stale) await store.del(table, observationKey(row.id));
    return stale.length;
  };

  const ensureTables = async (): Promise<void> => {
    await ensureTable(store, table, PROACTIVE_STORE_SCHEMA, fail);
  };

  return { append, since, purge, ensureTables };
}
