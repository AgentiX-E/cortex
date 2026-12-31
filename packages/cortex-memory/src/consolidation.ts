/**
 * The product seam for core's FSRS/Hebbian consolidation.
 *
 * `cortex-core`'s `consolidate()` has shipped, been tested and been exported since the first
 * release while having no production caller — `AUDIT-CODE-VS-DOCS.md` §6 records it and
 * `AUDIT-CONSOLIDATION-CLOCK.md` §8 names this package as the seam that would give it one. This
 * module is that seam: one call a host runs on a schedule over the store it already owns (a
 * `Map<string, MemoryValue>` and a `MemoryGraph`), with the access batch it already recorded.
 *
 * Why a function and not a method on `CortexMemory`: the composition object stores turns and
 * sessions, not `MemoryValue` records keyed by id, and it owns no FSRS graph. The host that
 * keeps `MemoryValue` entries (the form the core contract and the learning loop already use) is
 * the one that has accesses to consolidate. Making the seam a function keeps that boundary honest
 * and keeps the answer path byte-for-byte unchanged.
 *
 * Nothing here reimplements the forgetting arithmetic: the threshold, the clock unit and the
 * edge decay all live in core. This layer adds observation — one `cortex.memory.consolidate` span
 * carrying counts only — and passes the caller's options through untouched.
 */
import {
  consolidate,
  type AccessRecord,
  type ConsolidationStats,
  type MemoryGraph,
  type MemoryValue,
} from '@agentix-e/cortex-core';
import type { CortexTelemetry } from '@agentix-e/cortex-core/observability';

import { createMemoryObserver, errorTypeOf, MEMORY_SIGNALS } from './observe.js';

/** Options for {@link consolidateMemoryStore}: core's consolidation inputs plus observation. */
export type MemoryConsolidationOptions = {
  /** The instant this batch is consolidated at, in epoch milliseconds — the caller's clock. */
  readonly now: number;
  /** Retrievability below which a memory is forgotten. Core's default applies when omitted. */
  readonly forgettingThreshold?: number;
  /** Set `false` to skip edge decay. Core's default applies when omitted. */
  readonly decay?: boolean;
  /** Structured observation; absent means the shared no-op and no span allocation. */
  readonly telemetry?: CortexTelemetry;
};

/**
 * Apply one batch of access records to a caller-owned store: FSRS update, co-activation edge
 * strengthening and threshold forgetting, observed as `cortex.memory.consolidate`.
 *
 * The span reads the store's size before and after rather than recomputing what was forgotten, so
 * the `cortex.items.out` reading cannot disagree with the map the caller still holds.
 */
export function consolidateMemoryStore(
  memories: Map<string, MemoryValue>,
  graph: MemoryGraph,
  accesses: readonly AccessRecord[],
  options: MemoryConsolidationOptions,
): ConsolidationStats {
  const observer = createMemoryObserver(options.telemetry);
  const span = observer.span(MEMORY_SIGNALS.consolidateSpan, {
    'cortex.items.in': memories.size,
    'cortex.accesses': accesses.length,
  });
  try {
    const stats = consolidate(memories, graph, accesses, {
      now: options.now,
      ...(options.forgettingThreshold === undefined
        ? {}
        : { forgettingThreshold: options.forgettingThreshold }),
      ...(options.decay === undefined ? {} : { decay: options.decay }),
    });
    span.setAttribute('cortex.items.out', memories.size);
    span.setAttribute('cortex.strengthened', stats.strengthened);
    span.setAttribute('cortex.forgotten', stats.forgotten);
    span.setAttribute('cortex.edges.decayed', stats.decayedEdges);
    span.setAttribute('cortex.outcome', 'ok');
    span.setStatus('ok');
    return stats;
  } catch (error) {
    span.setAttribute('cortex.outcome', 'error');
    span.setAttribute('error.type', errorTypeOf(error));
    span.setStatus('error', 'consolidate-failed');
    throw error;
  } finally {
    span.end();
  }
}
