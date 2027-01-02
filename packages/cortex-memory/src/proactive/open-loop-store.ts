/**
 * The open-loop store: the first-class table of intentions (promises, to-dos, facts to confirm).
 *
 * ## Dedupe and merge
 *
 * Two intents from one session with the same content digest are one intent: the store keeps the
 * first row, merges the target words (order-preserving union) and keeps the earlier due time. That
 * is what makes repeated extraction of the same promise idempotent instead of a growing list.
 *
 * ## Transitions go through the lifecycle
 *
 * `resolve` and `supersede` apply the same pure transition the decision path uses, so a call on a
 * loop that is already terminal is a no-op that returns the loop unchanged rather than an error —
 * evidence arrives out of order, and a late resolution must not fail a turn.
 */

import {
  PROACTIVE_TABLES,
  isTerminal,
  normalizeSessionId,
  transitionOutcome,
} from '@agentix-e/cortex-core';
import type { OpenLoop, ProactiveIntentionStatus, Storage } from '@agentix-e/cortex-core';
import { ProactiveStoreError } from './errors.js';
import {
  PROACTIVE_STORE_SCHEMA,
  compareText,
  ensureTable,
  readRows,
  requireTable,
} from './table.js';

/** Which loops to list. Every field is optional and narrows the result when present. */
export type OpenLoopListInput = {
  readonly sessionId?: string;
  readonly owner?: string;
  readonly status?: ProactiveIntentionStatus;
};

export type OpenLoopStore = {
  add(loop: OpenLoop): Promise<OpenLoop>;
  list(input?: OpenLoopListInput): Promise<OpenLoop[]>;
  get(id: string): Promise<OpenLoop | undefined>;
  update(state: OpenLoop): Promise<void>;
  resolve(id: string): Promise<OpenLoop>;
  supersede(id: string, byId: string): Promise<OpenLoop>;
  ensureTables(): Promise<void>;
};

function loopKey(loop: { readonly sessionId: string; readonly id: string }): string {
  return `${loop.sessionId}\u0000${loop.id}`;
}

function mergeTargets(a: readonly string[], b: readonly string[]): string[] {
  const merged = [...a];
  for (const target of b) {
    if (!merged.includes(target)) merged.push(target);
  }
  return merged;
}

function earlier(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function compareLoops(a: OpenLoop, b: OpenLoop): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return compareText(a.id, b.id);
}

/** Create the open-loop store over an injected `Storage`. */
export function createOpenLoopStore(options: { store: Storage; now: () => number }): OpenLoopStore {
  const { store } = options;
  const table = PROACTIVE_TABLES.openLoop;
  const fail = (message: string): Error => new ProactiveStoreError(message);

  const read = async (): Promise<OpenLoop[]> => {
    await requireTable(store, table, fail);
    return readRows<OpenLoop>(store, table);
  };

  const write = async (state: OpenLoop): Promise<void> => {
    await store.put(table, loopKey(state), state);
  };

  const add = async (loop: OpenLoop): Promise<OpenLoop> => {
    const rows = await read();
    const sessionId = normalizeSessionId(loop.sessionId);
    const incoming: OpenLoop = { ...loop, sessionId };
    const existing = rows.find(
      (row) => row.sessionId === sessionId && row.digest === loop.digest && !isTerminal(row.status),
    );
    if (existing === undefined) {
      await write(incoming);
      return incoming;
    }
    const dueAt = earlier(existing.dueAt, loop.dueAt);
    const merged: OpenLoop = {
      ...existing,
      targets: mergeTargets(existing.targets, loop.targets),
      ...(dueAt === undefined ? {} : { dueAt }),
    };
    await write(merged);
    return merged;
  };

  const list = async (input: OpenLoopListInput = {}): Promise<OpenLoop[]> => {
    const rows = await read();
    const wanted = input.sessionId === undefined ? undefined : normalizeSessionId(input.sessionId);
    return rows
      .filter((row) => wanted === undefined || row.sessionId === wanted)
      .filter((row) => input.owner === undefined || row.owner === input.owner)
      .filter((row) => input.status === undefined || row.status === input.status)
      .sort(compareLoops);
  };

  const get = async (id: string): Promise<OpenLoop | undefined> => {
    const rows = await read();
    return rows.find((row) => row.id === id);
  };

  const update = async (state: OpenLoop): Promise<void> => {
    const rows = await read();
    if (!rows.some((row) => loopKey(row) === loopKey(state))) {
      throw new ProactiveStoreError(`open loop ${state.id} is not stored`);
    }
    await write(state);
  };

  const resolve = async (id: string): Promise<OpenLoop> => {
    const rows = await read();
    const loop = rows.find((row) => row.id === id);
    if (loop === undefined) throw new ProactiveStoreError(`open loop ${id} is not stored`);
    const outcome = transitionOutcome(loop, 'resolve', options.now());
    if (outcome.applied) await write(outcome.state);
    return outcome.state;
  };

  const supersede = async (id: string, byId: string): Promise<OpenLoop> => {
    const rows = await read();
    const loop = rows.find((row) => row.id === id);
    if (loop === undefined) throw new ProactiveStoreError(`open loop ${id} is not stored`);
    if (!rows.some((row) => row.id === byId)) {
      throw new ProactiveStoreError(`open loop ${byId} is not stored; cannot supersede ${id}`);
    }
    const outcome = transitionOutcome(loop, 'supersede', options.now());
    if (outcome.applied) await write(outcome.state);
    return outcome.state;
  };

  const ensureTables = async (): Promise<void> => {
    await ensureTable(store, table, PROACTIVE_STORE_SCHEMA, fail);
  };

  return { add, list, get, update, resolve, supersede, ensureTables };
}
