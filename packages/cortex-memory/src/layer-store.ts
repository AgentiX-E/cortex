/**
 * The in-memory surface that holds L2 summaries, keyed by their isolation scope and reachable from
 * the turns they were derived from.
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
 * substring. It matches on three surfaces: the summary text contains an offered string, the
 * summary's provenance names an offered turn id, or the summary key is the offered string. That is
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
import type { SessionSummary } from './layers.js';

const SCOPE_FIELDS = ['teamId', 'userId', 'agentId', 'sessionId', 'taskId'] as const;

function scopeKey(scope: IsolationContext): string {
  return SCOPE_FIELDS.map((field) => scope[field] ?? '').join('\u0001');
}

function recordKey(summary: SessionSummary): string {
  return `${scopeKey(summary.isolation)}\u0002${summary.key}`;
}

function matches(summary: SessionSummary, texts: readonly string[]): boolean {
  for (const text of texts) {
    if (typeof text !== 'string' || text === '') continue;
    if (summary.key === text) return true;
    if (summary.text.includes(text)) return true;
    if (summary.sourceTurnIds.includes(text)) return true;
  }
  return false;
}

/** One summary surface: isolation-filtered reads, provenance-aware erasure, and a count. */
export type LayeredSummaryStore = TextEraser & {
  /** Replace the record for its `(isolation, key)` after checking the scope. */
  put(summary: SessionSummary): void;
  /** The record for one session under one scope, or `undefined` when the filter does not match. */
  get(sessionId: string, filter: IsolationFilter): SessionSummary | undefined;
  /** Every record a filter may read, in insertion order. */
  list(filter: IsolationFilter): readonly SessionSummary[];
  /** Remove every record for one session id across scopes; returns how many were held. */
  eraseSession(sessionId: string): number;
  /** Number of records currently held. */
  size(): number;
};

/** Construct an empty summary surface. */
export function createLayeredSummaryStore(): LayeredSummaryStore {
  const records = new Map<string, SessionSummary>();

  const put = (summary: SessionSummary): void => {
    if (summary.layer !== 'l2') throw new Error('only l2 summaries may be stored');
    if (typeof summary.key !== 'string' || summary.key.trim() === '') {
      throw new Error('summary key must not be blank');
    }
    if (typeof summary.text !== 'string' || summary.text.trim() === '') {
      throw new Error('summary text must not be blank');
    }
    if (!Array.isArray(summary.sourceTurnIds) || summary.sourceTurnIds.length === 0) {
      throw new Error('summary provenance must not be empty');
    }
    const isolation = assertIsolation(summary.isolation);
    const normalized: SessionSummary = Object.freeze({
      ...summary,
      isolation,
      sourceTurnIds: Object.freeze([...summary.sourceTurnIds]),
    });
    records.set(recordKey(normalized), normalized);
  };

  const forget = (texts: readonly string[]): number => {
    let removed = 0;
    for (const [key, summary] of [...records.entries()]) {
      if (matches(summary, texts)) {
        records.delete(key);
        removed += 1;
      }
    }
    return removed;
  };

  return {
    put,
    get(sessionId, filter) {
      const wanted = assertIsolationFilter(filter);
      for (const summary of records.values()) {
        if (summary.key !== sessionId) continue;
        if (rowMatchesIsolation(summary.isolation, wanted)) return summary;
      }
      return undefined;
    },
    list(filter) {
      const wanted = assertIsolationFilter(filter);
      return Object.freeze(
        [...records.values()].filter((summary) => rowMatchesIsolation(summary.isolation, wanted)),
      );
    },
    forget,
    held(texts) {
      let count = 0;
      for (const summary of records.values()) if (matches(summary, texts)) count += 1;
      return count;
    },
    eraseSession(sessionId) {
      let removed = 0;
      for (const [key, summary] of [...records.entries()]) {
        if (summary.key === sessionId) {
          records.delete(key);
          removed += 1;
        }
      }
      return removed;
    },
    size: () => records.size,
  };
}
