/**
 * Relation-specific credit propagation (CoEvo-Mem §3.4, eq. 8–10).
 *
 * Exposed memories receive a per-memory TD residual. A non-exposed memory that is
 * connected to one or more exposed memories receives the decayed, averaged residual
 * over paths up to `maxDepth` edges. Path strength is the product of per-kind decay
 * factors and the strongest path wins (max-product), so path multiplicity cannot
 * inflate credit.
 *
 * The proposal is pure: it returns a map of credit to apply, never mutates memory
 * values or the graph. The caller writes through `applyCredit`, which keeps the
 * [0, 1] clamp and the all-or-nothing validation in one place.
 */

/** Relation kinds carried by the typed graph. */
export type RelationKind = 'semantic' | 'cooccurrence' | 'temporal';

/** One typed edge (undirected for propagation). */
export type CreditGraphEdge = {
  readonly from: string;
  readonly to: string;
  readonly kind: RelationKind;
};

/** Options for {@link propagateRelationCredit}. */
export type RelationCreditOptions = {
  /** Per-kind decay factors in [0, 1]. Defaults: semantic 0.8, cooccurrence 0.5, temporal 0.6. */
  readonly decay?: Partial<Record<RelationKind, number>>;
  /** Maximum path length in edges. Non-negative integer; default 4. */
  readonly maxDepth?: number;
  /** Symmetric bound applied to each returned credit. Finite > 0; default 1. */
  readonly clamp?: number;
};

const DEFAULT_DECAY: Record<RelationKind, number> = {
  semantic: 0.8,
  cooccurrence: 0.5,
  temporal: 0.6,
};

const RELATION_KINDS: readonly RelationKind[] = ['semantic', 'cooccurrence', 'temporal'];

function requireId(value: string, name: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`coevolution: edge ${name} must be a non-empty string`);
  }
}

function resolveDecay(
  override: Partial<Record<RelationKind, number>> | undefined,
): Record<RelationKind, number> {
  const resolved: Record<RelationKind, number> = { ...DEFAULT_DECAY };
  if (override === undefined) return resolved;
  for (const kind of RELATION_KINDS) {
    const value = override[kind];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`coevolution: decay for ${kind} must be in [0, 1]`);
    }
    resolved[kind] = value;
  }
  return resolved;
}

function resolveKind(kind: string): RelationKind {
  if (kind !== 'semantic' && kind !== 'cooccurrence' && kind !== 'temporal') {
    throw new Error(`coevolution: unknown relation kind ${JSON.stringify(kind)}`);
  }
  return kind;
}

/**
 * Propagate residuals over typed edges to non-exposed memories.
 *
 * @param edges typed edges; self-loops are ignored (never propagate to self).
 * @param deltas residuals of the exposed set, keyed by memory id; must be finite.
 * @returns credit for nodes outside `deltas`, already averaged over connected
 *          exposed residuals and clamped to `±clamp`.
 */
export function propagateRelationCredit(
  edges: readonly CreditGraphEdge[],
  deltas: ReadonlyMap<string, number>,
  options: RelationCreditOptions = {},
): Map<string, number> {
  const decay = resolveDecay(options.decay);
  const maxDepth = options.maxDepth === undefined ? 4 : options.maxDepth;
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new Error('coevolution: maxDepth must be a non-negative integer');
  }
  const clamp = options.clamp === undefined ? 1 : options.clamp;
  if (!Number.isFinite(clamp) || clamp <= 0) {
    throw new Error('coevolution: clamp must be a finite positive number');
  }
  for (const [id, delta] of deltas) {
    requireId(id, 'exposed id');
    if (!Number.isFinite(delta)) {
      throw new Error(`coevolution: delta for ${id} must be finite`);
    }
  }
  if (maxDepth === 0 || deltas.size === 0 || edges.length === 0) return new Map();

  const adjacency = new Map<string, { neighbor: string; decay: number }[]>();
  for (const edge of edges) {
    requireId(edge.from, 'from');
    requireId(edge.to, 'to');
    const kind = resolveKind(edge.kind);
    if (edge.from === edge.to) continue;
    const weight = decay[kind];
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
    adjacency.get(edge.from)!.push({ neighbor: edge.to, decay: weight });
    adjacency.get(edge.to)!.push({ neighbor: edge.from, decay: weight });
  }

  const accumulated = new Map<string, { sum: number; count: number }>();
  for (const [source, delta] of deltas) {
    let frontier = new Map<string, number>([[source, 1]]);
    const best = new Map<string, number>([[source, 1]]);
    for (let depth = 0; depth < maxDepth; depth += 1) {
      const next = new Map<string, number>();
      for (const [node, strength] of frontier) {
        for (const link of adjacency.get(node) ?? []) {
          const candidate = strength * link.decay;
          if (candidate <= 0) continue;
          const seen = best.get(link.neighbor) ?? 0;
          if (candidate > seen) best.set(link.neighbor, candidate);
          const queued = next.get(link.neighbor) ?? 0;
          if (candidate > queued) next.set(link.neighbor, candidate);
        }
      }
      frontier = next;
      if (frontier.size === 0) break;
    }
    for (const [target, strength] of best) {
      if (deltas.has(target)) continue;
      const current = accumulated.get(target);
      if (current === undefined) accumulated.set(target, { sum: strength * delta, count: 1 });
      else {
        current.sum += strength * delta;
        current.count += 1;
      }
    }
  }
  const out = new Map<string, number>();
  for (const [target, record] of accumulated) {
    const value = record.sum / record.count;
    out.set(target, Math.min(clamp, Math.max(-clamp, value)));
  }
  return out;
}
