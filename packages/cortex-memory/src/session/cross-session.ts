/**
 * The cross-session view: recall across sessions inside one owner/device boundary, and carry over
 * unresolved open loops.
 *
 * ## Scope narrowing is a value
 *
 * `recall` asks `scopeFilter` what it may look at. A cross-session or `all` request without both
 * `owner` and `deviceId` is narrowed to the current session and reports `degraded: true` — the
 * caller sees that it got less than it asked for rather than quietly reading other sessions.
 *
 * ## Reuse, not a second ranker
 *
 * Sessions are screened coarsely by their stored summary (a session with no summary stays a
 * candidate: there is nothing to screen it with), and the turns of each kept session are ranked by
 * the injected memory's `search` (or word overlap when the port has none) and budgeted through
 * `selectSessionBudget` — the product's own session budget. Evidence is ordered by score then
 * session id then ordinal, and deduplicated by `(sessionId, ordinal)` so an `all` request that
 * sees one session through both halves reports its turns once.
 */

import { normalizeSessionId, scopeFilter, scoreOverlap } from '@agentix-e/cortex-core';
import type {
  OpenLoop,
  SessionAwareMemorySystem,
  SessionScope,
  SessionSummary as ContinuitySummary,
} from '@agentix-e/cortex-core';
import type { OpenLoopStore } from '../proactive/open-loop-store.js';
import { compareText } from '../proactive/table.js';
import { selectSessionBudget } from '../sessionize.js';
import type { AdmittedSession } from '../sessionize.js';
import type { SessionStore, SessionTurnRow } from './session-registry.js';
import type { SessionSearchPort } from './session-window.js';
import { admittedTurnsOf } from './turns.js';

/** One piece of evidence a recall returns. */
export type SessionEvidence = {
  readonly sessionId: string;
  readonly ordinal: number;
  readonly text: string;
  readonly score: number;
};

/** A memory system that may expose `search` for ranking candidate turns. */
export type CrossSessionMemory = SessionAwareMemorySystem & Partial<SessionSearchPort>;

export type RecallInput = {
  readonly owner: string;
  readonly deviceId: string;
  readonly sessionId?: string;
  readonly query: string;
  readonly scope: SessionScope;
};

export type RecallResult = {
  readonly evidence: readonly SessionEvidence[];
  readonly sessions: readonly string[];
  readonly degraded: boolean;
};

export interface CrossSessionView {
  recall(input: RecallInput): Promise<RecallResult>;
  carryOver(input: { owner: string }): Promise<readonly OpenLoop[]>;
}

/** Create the cross-session view over an injected memory port, session store and loop store. */
export function createCrossSessionView(options: {
  memory: CrossSessionMemory;
  registry: SessionStore;
  now: () => number;
  maxSessions?: number;
  openLoops?: OpenLoopStore;
}): CrossSessionView {
  const maxSessions = options.maxSessions ?? 4;

  const scoreTurns = async (query: string, turns: readonly SessionTurnRow[]): Promise<number[]> => {
    const byIndex: (number | undefined)[] = new Array<number | undefined>(turns.length).fill(
      undefined,
    );
    const search = options.memory.search;
    if (typeof search === 'function') {
      const hits = await search.call(
        options.memory,
        query,
        turns.map((turn) => turn.text),
      );
      for (const hit of hits) byIndex[hit.turn] = hit.score;
    }
    return turns.map((turn, index) => {
      const scored = byIndex[index];
      return scored === undefined ? scoreOverlap(query, [turn.text]) : scored;
    });
  };

  const collect = async (sessionId: string, query: string): Promise<SessionEvidence[]> => {
    const turns = await options.registry.turns(sessionId);
    if (turns.length === 0) return [];
    const scores = await scoreTurns(query, turns);
    const admitted = admittedTurnsOf(turns);
    let best = 0;
    for (const score of scores) {
      if (score > best) best = score;
    }
    const session: AdmittedSession = { index: 0, size: admitted.length, turns: admitted };
    const chosen = selectSessionBudget([session], Number.POSITIVE_INFINITY, () => best);
    const evidence: SessionEvidence[] = [];
    for (const kept of chosen) {
      for (const turn of kept.turns) {
        const row = turns[turn.ordinal] as SessionTurnRow;
        evidence.push({
          sessionId,
          ordinal: row.ordinal,
          text: turn.content,
          score: scores[turn.ordinal] as number,
        });
      }
    }
    return evidence;
  };

  const screens = async (
    owner: string,
    query: string,
  ): Promise<{ sessionId: string; coarse: number }[]> => {
    const recent = (await options.registry.list({ owner })).slice(0, maxSessions);
    const screened: { sessionId: string; coarse: number }[] = [];
    for (const row of recent) {
      const summary: ContinuitySummary | undefined = await options.registry.summary({
        sessionId: row.sessionId,
      });
      const coarse = summary === undefined ? 1 : scoreOverlap(query, [summary.text]);
      if (coarse > 0) screened.push({ sessionId: row.sessionId, coarse });
    }
    screened.sort((a, b) => b.coarse - a.coarse);
    return screened;
  };

  const recall = async (input: RecallInput): Promise<RecallResult> => {
    const { scope, degraded } = scopeFilter(input.scope, input.owner, input.deviceId);
    const wanted = input.sessionId === undefined ? undefined : normalizeSessionId(input.sessionId);
    const evidence: SessionEvidence[] = [];

    if ((scope === 'session' || scope === 'all') && wanted !== undefined) {
      evidence.push(...(await collect(wanted, input.query)));
    }

    if (scope === 'cross-session' || scope === 'all') {
      for (const entry of await screens(input.owner, input.query)) {
        evidence.push(...(await collect(entry.sessionId, input.query)));
      }
    }

    const sorted = [...evidence].sort(
      (a, b) => b.score - a.score || compareText(a.sessionId, b.sessionId) || a.ordinal - b.ordinal,
    );
    const seen = new Set<string>();
    const deduped: SessionEvidence[] = [];
    for (const entry of sorted) {
      const key = `${entry.sessionId}\u0000${String(entry.ordinal)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(entry);
    }
    const sessions = [...new Set(deduped.map((entry) => entry.sessionId))].sort();
    return { evidence: deduped, sessions, degraded };
  };

  const carryOver = async (input: { owner: string }): Promise<readonly OpenLoop[]> => {
    if (options.openLoops === undefined) return [];
    const loops = await options.openLoops.list({ owner: input.owner });
    return loops.filter((loop) => loop.status === 'open' || loop.status === 'armed');
  };

  return { recall, carryOver };
}
