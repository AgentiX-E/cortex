/**
 * The same-session multi-turn window: ingest turns, compress older ones into a summary, read a
 * budgeted context.
 *
 * ## Identity and ordering
 *
 * `(sessionId, ordinal)` is the baseline turn identity (`turnId`). `ingest` requires the ordinal to
 * be a non-negative integer strictly greater than the session's greatest stored ordinal — a second
 * write under an ordinal already used would silently rewrite a turn. Compression triggers when the
 * session grows past `recentTurns` (default 8): every turn older than the window is summarised
 * into `session.summary` by the deterministic `summarizeSession`, so the summary is always
 * recomputable from the stored turns.
 *
 * ## Budget
 *
 * `context` ranks the turns by the injected memory's `search` (or, when the port has none, by
 * word overlap with the query) and spends the caller's character budget through the existing
 * `selectTurnsWithinBudget` — the same budget function the product uses — then returns the kept
 * turns in ordinal order together with the stored summary and the session's open loops.
 */

import { normalizeSessionId, scoreOverlap, summarizeSession } from '@agentix-e/cortex-core';
import type {
  OpenLoop,
  SessionAwareMemorySystem,
  SessionSummary as ContinuitySummary,
} from '@agentix-e/cortex-core';
import type { AdmittedTurn } from '../admission.js';
import type { OpenLoopStore } from '../proactive/open-loop-store.js';
import { selectTurnsWithinBudget } from '../sessionize.js';
import type { AdmittedSession } from '../sessionize.js';
import { SessionStoreError } from './errors.js';
import type { SessionStore, SessionTurnRow } from './session-registry.js';
import { admittedTurnsOf } from './turns.js';

/** The roles a window turn may carry. */
export type SessionWindowRole = 'user' | 'assistant' | 'tool' | 'system';

/** The retrieval method a memory system may expose for ranking candidates. */
export type SessionSearchPort = {
  search(
    query: string,
    context: readonly string[],
    options?: { k?: number },
  ): Promise<readonly { turn: number; score: number }[]>;
};

/** A memory system that may also expose `search`; `CortexMemory` satisfies both halves. */
export type SessionWindowMemory = SessionAwareMemorySystem & Partial<SessionSearchPort>;

export interface SessionWindow {
  ingest(input: {
    sessionId: string;
    ordinal: number;
    role: SessionWindowRole;
    text: string;
    at: number;
  }): Promise<void>;
  context(input: { sessionId: string; query: string; budget: number }): Promise<{
    turns: readonly SessionTurnRow[];
    summary?: ContinuitySummary;
    openLoops: readonly OpenLoop[];
  }>;
  beforeTurn(sessionId: string): Promise<number>;
}

/** Create the session window over an injected memory port and session store. */
export function createSessionWindow(options: {
  memory: SessionWindowMemory;
  store: SessionStore;
  now: () => number;
  recentTurns?: number;
  summaryChars?: number;
  openLoops?: OpenLoopStore;
}): SessionWindow {
  const recentTurns = options.recentTurns ?? 8;
  const summaryChars = options.summaryChars;

  const scoreTurns = async (
    query: string,
    turns: readonly SessionTurnRow[],
  ): Promise<Map<number, number>> => {
    const scores = new Map<number, number>();
    const search = options.memory.search;
    if (typeof search === 'function') {
      const ranked = await search.call(
        options.memory,
        query,
        turns.map((turn) => turn.text),
      );
      for (const hit of ranked) scores.set(hit.turn, hit.score);
    }
    return scores;
  };

  const ingest = async (input: {
    sessionId: string;
    ordinal: number;
    role: SessionWindowRole;
    text: string;
    at: number;
  }): Promise<void> => {
    if (!Number.isInteger(input.ordinal) || input.ordinal < 0) {
      throw new SessionStoreError(
        `session ${input.sessionId} ordinal must be a non-negative integer, got ${String(input.ordinal)}`,
      );
    }
    const sessionId = normalizeSessionId(input.sessionId);
    const existing = await options.store.turns(sessionId);
    const last = existing[existing.length - 1];
    if (last !== undefined && input.ordinal <= last.ordinal) {
      throw new SessionStoreError(
        `session ${sessionId} holds ordinal ${last.ordinal}; ordinal ${input.ordinal} is not greater`,
      );
    }
    const row: SessionTurnRow = {
      sessionId,
      ordinal: input.ordinal,
      role: input.role,
      text: input.text,
      at: input.at,
    };
    await options.store.appendTurn(row);
    await options.store.touch({ sessionId, at: input.at });

    const all = [...existing, row];
    if (all.length > recentTurns) {
      const earlier = all.slice(0, all.length - recentTurns);
      const summary = summarizeSession(
        earlier.map((turn) => ({
          ordinal: turn.ordinal,
          role: turn.role,
          text: turn.text,
          at: turn.at,
        })),
        {
          sessionId,
          ...(summaryChars === undefined ? {} : { summaryChars }),
        },
      );
      await options.store.setSummary(summary);
    }
  };

  const context = async (input: {
    sessionId: string;
    query: string;
    budget: number;
  }): Promise<{
    turns: readonly SessionTurnRow[];
    summary?: ContinuitySummary;
    openLoops: readonly OpenLoop[];
  }> => {
    const sessionId = normalizeSessionId(input.sessionId);
    const turns = await options.store.turns(sessionId);
    const summary = await options.store.summary({ sessionId });
    const openLoops =
      options.openLoops === undefined
        ? []
        : (await options.openLoops.list({ sessionId })).filter(
            (loop) => loop.status === 'open' || loop.status === 'armed',
          );

    if (turns.length === 0) {
      return { turns: [], ...(summary === undefined ? {} : { summary }), openLoops };
    }

    const admitted = admittedTurnsOf(turns);
    const scores = await scoreTurns(input.query, turns);
    const session: AdmittedSession = { index: 0, size: admitted.length, turns: admitted };
    const relevance = (turn: AdmittedTurn, _session: AdmittedSession): number => {
      const scored = scores.get(turn.ordinal);
      if (scored !== undefined) return scored;
      const row = turns[turn.ordinal] as SessionTurnRow;
      return scoreOverlap(input.query, [row.text]);
    };
    const plan = selectTurnsWithinBudget([session], input.budget, {
      cost: (turn) => turn.content.length,
      relevance,
    });
    const selected: SessionTurnRow[] = [];
    for (const kept of plan.sessions) {
      for (const turn of kept.turns) selected.push(turns[turn.ordinal] as SessionTurnRow);
    }
    selected.sort((a, b) => a.ordinal - b.ordinal);
    return { turns: selected, ...(summary === undefined ? {} : { summary }), openLoops };
  };

  const beforeTurn = async (sessionId: string): Promise<number> =>
    options.store.lastOrdinal(normalizeSessionId(sessionId));

  return { ingest, context, beforeTurn };
}
