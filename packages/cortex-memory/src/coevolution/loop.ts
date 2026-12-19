/**
 * The opt-in co-evolution loop: exposure receipt → outcome credit → router /
 * memory update, alternated by a schedule.
 *
 * It composes the real core credit chain (`eligibilityTrace` → `assignCredit` →
 * `applyCredit`), the real `MemoryGraph` for typed relations and
 * {@link propagateRelationCredit} for relation credit. Time is always supplied by
 * the caller (`at` on the receipt; `now` for graph strengthening), duplicate query
 * ids are refused and a settled query cannot be settled twice, so a replayed host
 * log produces one update per query and identical state.
 *
 * Default behaviour is unchanged: nothing constructs this class unless a host opts
 * in, and `CortexMemory` never consults it on the answer path.
 */
import {
  applyCredit,
  assignCredit,
  eligibilityTrace,
  type MemoryValue,
} from '@agentix-e/cortex-core';
import { AlternatingSchedule, type CoevolutionPhase } from './schedule.js';
import type { GatedResidualRouter } from './router.js';
import type { RelationKind } from './credit.js';
import {
  propagateRelationCredit,
  type CreditGraphEdge,
  type RelationCreditOptions,
} from './credit.js';

/** Construction options for {@link CoEvoLoop}. */
export type CoEvoLoopOptions = {
  /** Caller-owned store whose `value` field holds the utility in [0, 1]. */
  readonly store: Map<string, MemoryValue>;
  /** Phase clock. Defaults to a fresh `AlternatingSchedule()`. */
  readonly schedule?: AlternatingSchedule;
  /** Residual router. Optional: without one the prior is used unchanged. */
  readonly router?: GatedResidualRouter;
  /**
   * Optional typed graph that receives `strengthen` calls for registered links.
   * Typed structurally so the loop does not import the product typed-graph class:
   * a host supplies the same `MemoryGraph` it owns, without making the loop part of
   * the semantic-kernel reach table.
   */
  readonly graph?: StrengthenGraph;
  /** Learning rate on the utility scale. Finite in (0, 1]; default 0.3. */
  readonly alpha?: number;
  /** Bootstrap discount toward the exposure mean. In [0, 1]; default 0.35. */
  readonly gamma?: number;
  /** Propagation options (depth / per-kind decay / clamp). */
  readonly propagation?: RelationCreditOptions;
};

/** Input to {@link CoEvoLoop.observeQuery}. */
export type ObserveQueryInput = {
  readonly queryId: string;
  /** Injected epoch milliseconds; non-decreasing across queries. */
  readonly at: number;
  /** Route prior over channels, positive mass. */
  readonly prior: readonly number[];
  /** Sampled channel index in `[0, channels)`. */
  readonly sampledChannel: number;
  /** Feature key the residual is conditioned on; default `global`. */
  readonly key?: string;
};

/** What a query exposure looks like before its outcome is known. */
export type QueryReceipt = {
  readonly queryId: string;
  readonly at: number;
  readonly phase: CoevolutionPhase;
  readonly prior: readonly number[];
  readonly sampledChannel: number;
  readonly key: string;
  readonly weights: readonly number[];
};

/** Outcome and exposure set supplied when a query settles. */
export type SettleInput = {
  /** Reward in [0, 1] (task outcome). */
  readonly reward: number;
  /** Memory ids exposed to the reader, in exposure order. */
  readonly exposed: readonly string[];
  /** Per-memory attribution in [0, 1]; defaults to 1 for every exposed id. */
  readonly attributions?: ReadonlyMap<string, number>;
};

/** What settling a query did. */
export type SettlementReadout = {
  readonly queryId: string;
  readonly phase: CoevolutionPhase;
  readonly routerUpdated: boolean;
  readonly creditApplied: number;
  readonly propagated: number;
  readonly skipped: number;
};

/** Observable counters for one loop. */
export type CoEvoCensus = {
  readonly queries: number;
  readonly settled: number;
  readonly pending: number;
  readonly routerSteps: number;
  readonly memorySteps: number;
  readonly creditApplied: number;
  readonly propagated: number;
  readonly links: number;
  readonly phase: CoevolutionPhase;
};

function requireFiniteUnit(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`coevolution: ${name} must be a finite number in [0, 1]`);
  }
  return value;
}

function requireNonEmpty(name: string, value: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`coevolution: ${name} must be a non-empty string`);
  }
  return value;
}

/**
 * The structural graph contract the loop needs: one undirected `strengthen` write.
 * `MemoryGraph` satisfies it without the loop importing the semantic kernel.
 */
type StrengthenGraph = {
  strengthen(from: string, to: string, kind: RelationKind, confidence: number): void;
};

/** Closed-loop co-evolution over a host-owned memory store. */
export class CoEvoLoop {
  readonly #store: Map<string, MemoryValue>;
  readonly #schedule: AlternatingSchedule;
  readonly #router: GatedResidualRouter | undefined;
  readonly #graph: StrengthenGraph | undefined;
  readonly #alpha: number;
  readonly #gamma: number;
  readonly #propagation: RelationCreditOptions;
  readonly #pending = new Map<string, QueryReceipt>();
  readonly #links = new Map<string, CreditGraphEdge>();
  #settled = 0;
  #routerSteps = 0;
  #memorySteps = 0;
  #creditApplied = 0;
  #propagated = 0;

  constructor(options: CoEvoLoopOptions) {
    if (!(options.store instanceof Map)) {
      throw new Error('coevolution: store must be a Map');
    }
    const alpha = options.alpha === undefined ? 0.3 : options.alpha;
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
      throw new Error('coevolution: alpha must be in (0, 1]');
    }
    const gamma = options.gamma === undefined ? 0.35 : options.gamma;
    if (!Number.isFinite(gamma) || gamma < 0 || gamma > 1) {
      throw new Error('coevolution: gamma must be in [0, 1]');
    }
    this.#store = options.store;
    this.#schedule = options.schedule ?? new AlternatingSchedule();
    this.#router = options.router;
    this.#graph = options.graph;
    this.#alpha = alpha;
    this.#gamma = gamma;
    this.#propagation = options.propagation ?? {};
  }

  /**
   * Register a typed relation on the loop's graph. Edges are deduplicated by
   * unordered endpoint pair and kind; the first kind registered for a pair wins.
   */
  link(edges: readonly CreditGraphEdge[]): number {
    let added = 0;
    for (const edge of edges) {
      requireNonEmpty('link.from', edge.from);
      requireNonEmpty('link.to', edge.to);
      if (edge.from === edge.to) continue;
      const key = [edge.from, edge.to].sort().join('\u0000');
      if (this.#links.has(key)) continue;
      this.#links.set(key, { from: edge.from, to: edge.to, kind: edge.kind });
      this.#graph?.strengthen(edge.from, edge.to, edge.kind, 0);
      added += 1;
    }
    return added;
  }

  /** Record the exposure receipt for a new query and return the phase/weights. */
  observeQuery(input: ObserveQueryInput): QueryReceipt {
    const queryId = requireNonEmpty('queryId', input.queryId);
    if (this.#pending.has(queryId)) {
      throw new Error(`coevolution: duplicate query id ${JSON.stringify(queryId)}`);
    }
    if (!Number.isFinite(input.at)) {
      throw new Error('coevolution: query time must be a finite epoch millisecond');
    }
    const phase = this.#schedule.record(input.at);
    const key = input.key === undefined ? 'global' : input.key;
    let weights: readonly number[];
    if (this.#router === undefined) {
      let total = 0;
      for (const value of input.prior) {
        if (!Number.isFinite(value) || value < 0) {
          throw new Error('coevolution: prior entries must be finite and >= 0');
        }
        total += value;
      }
      if (total <= 0) throw new Error('coevolution: prior must have positive mass');
      weights = input.prior.map((value) => value / total);
    } else {
      weights = this.#router.weights(input.prior, key, input.sampledChannel);
    }
    const receipt: QueryReceipt = {
      queryId,
      at: input.at,
      phase,
      prior: [...input.prior],
      sampledChannel: input.sampledChannel,
      key,
      weights: [...weights],
    };
    this.#pending.set(queryId, receipt);
    return receipt;
  }

  /** Settle a pending query: router update in router phase, credit in memory phase. */
  settle(queryId: string, input: SettleInput): SettlementReadout {
    requireNonEmpty('queryId', queryId);
    const receipt = this.#pending.get(queryId);
    if (receipt === undefined) {
      throw new Error(`coevolution: unknown or already settled query ${JSON.stringify(queryId)}`);
    }
    const reward = requireFiniteUnit('reward', input.reward);
    const seen = new Set<string>();
    const exposed: string[] = [];
    for (const id of input.exposed) {
      requireNonEmpty('exposed id', id);
      if (seen.has(id)) continue;
      if (!this.#store.has(id)) {
        throw new Error(`coevolution: exposed memory ${JSON.stringify(id)} is not in the store`);
      }
      seen.add(id);
      exposed.push(id);
    }
    if (input.attributions !== undefined) {
      for (const [id, value] of input.attributions) {
        if (!this.#store.has(id)) {
          throw new Error(`coevolution: attribution for unknown memory ${JSON.stringify(id)}`);
        }
        requireFiniteUnit(`attribution for ${id}`, value);
      }
    }
    this.#pending.delete(queryId);
    this.#settled += 1;

    if (receipt.phase === 'router') {
      this.#routerSteps += 1;
      let routerUpdated = false;
      if (this.#router !== undefined) {
        const update = this.#router.update({
          prior: receipt.prior,
          key: receipt.key,
          sampled: receipt.sampledChannel,
          reward,
        });
        routerUpdated = update.updated;
      }
      return {
        queryId,
        phase: receipt.phase,
        routerUpdated,
        creditApplied: 0,
        propagated: 0,
        skipped: 0,
      };
    }

    this.#memorySteps += 1;
    if (exposed.length === 0) {
      return {
        queryId,
        phase: receipt.phase,
        routerUpdated: false,
        creditApplied: 0,
        propagated: 0,
        skipped: 0,
      };
    }
    const reads = exposed.map((id) => ({
      memoryId: id,
      at: receipt.at,
      score: input.attributions?.get(id) ?? 1,
    }));
    const trace = eligibilityTrace(reads, { lambda: 0.9, gamma: 1 });
    let sum = 0;
    for (const id of exposed) sum += this.#store.get(id)!.value;
    const bootstrap = sum / exposed.length;
    const deltas = new Map<string, number>();
    const direct = new Map<string, number>();
    for (const id of exposed) {
      const value = this.#store.get(id)!.value;
      const attribution = input.attributions?.get(id) ?? 1;
      const delta = reward * attribution + this.#gamma * bootstrap - value;
      deltas.set(id, delta);
      // Every exposed id is in the trace by construction (`eligibilityTrace` sets
      // each read to 1), so the lookup cannot miss.
      const eligibility = trace.get(id) as number;
      const credit = assignCredit(new Map([[id, eligibility]]), this.#alpha * delta, {
        clamp: 1,
      });
      direct.set(id, credit.get(id) as number);
    }
    const directApplication = applyCredit(this.#store, direct);
    this.#creditApplied += directApplication.applied;

    const propagated = propagateRelationCredit(
      [...this.#links.values()],
      deltas,
      this.#propagation,
    );
    let appliedPropagated = 0;
    let skipped = 0;
    for (const [id, credit] of propagated) {
      if (!this.#store.has(id)) {
        skipped += 1;
        continue;
      }
      const application = applyCredit(this.#store, new Map([[id, this.#alpha * credit]]));
      appliedPropagated += application.applied;
    }
    this.#propagated += appliedPropagated;
    return {
      queryId,
      phase: receipt.phase,
      routerUpdated: false,
      creditApplied: directApplication.applied,
      propagated: appliedPropagated,
      skipped,
    };
  }

  census(): CoEvoCensus {
    return {
      queries: this.#settled + this.#pending.size,
      settled: this.#settled,
      pending: this.#pending.size,
      routerSteps: this.#routerSteps,
      memorySteps: this.#memorySteps,
      creditApplied: this.#creditApplied,
      propagated: this.#propagated,
      links: this.#links.size,
      phase: this.#schedule.phase(),
    };
  }
}
