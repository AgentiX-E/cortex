/**
 * The three proactive stores composed behind one object.
 *
 * `createProactiveMemory` takes this composite rather than a raw `Storage` so a caller can swap
 * one store (an observation log with a different retention window) without restating the others,
 * and so `ensureTables()` is one call that covers exactly the three proactive tables.
 */

import type { Storage } from '@agentix-e/cortex-core';
import { PROACTIVE_TABLES } from '@agentix-e/cortex-core';
import { ProactiveStoreError } from './errors.js';
import { createObservationLog, type ObservationLog } from './observation-log.js';
import { createOpenLoopStore, type OpenLoopStore } from './open-loop-store.js';
import { createSpokenLedger, type SpokenLedger } from './spoken-ledger.js';
import { PROACTIVE_STORE_SCHEMA, ensureTable } from './table.js';

export interface ProactiveStore {
  readonly openLoops: OpenLoopStore;
  readonly observations: ObservationLog;
  readonly spoken: SpokenLedger;
  ensureTables(): Promise<void>;
}

export function createProactiveStore(options: {
  store: Storage;
  now: () => number;
  windowMs?: number;
}): ProactiveStore {
  const fail = (message: string): Error => new ProactiveStoreError(message);
  return {
    openLoops: createOpenLoopStore(options),
    observations: createObservationLog(options),
    spoken: createSpokenLedger({ store: options.store }),
    async ensureTables(): Promise<void> {
      await ensureTable(options.store, PROACTIVE_TABLES.openLoop, PROACTIVE_STORE_SCHEMA, fail);
      await ensureTable(options.store, PROACTIVE_TABLES.observation, PROACTIVE_STORE_SCHEMA, fail);
      await ensureTable(options.store, PROACTIVE_TABLES.spoken, PROACTIVE_STORE_SCHEMA, fail);
    },
  };
}
