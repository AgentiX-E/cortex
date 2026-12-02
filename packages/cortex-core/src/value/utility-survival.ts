/**
 * Strategic forgetting: dynamic utility survival for structured memory, the
 * provider-agnostic arithmetic core of SF-AMS (Yang et al., arXiv:2607.22562,
 * 2026). The paper reports up to +9.65 F1 on multi-hop LoCoMo by replacing a
 * static value function with a utility that evolves from usage, redundancy and
 * entity-consistent structure. This module is the pure, side-effect-free part:
 * every signal (salience, entity priors, similarity, usage) is caller-supplied,
 * so it needs no LLM, no clock and no network. A host decides what counts as a
 * "use" and what the entity priors are; the formulas below only combine them.
 *
 * Four formulas, faithful to the paper:
 *   CIS       I(m_i)      = Norm(alpha * S_LLM(m_i) + (1-alpha) * sum_k 1_k(m_i) w_k)   (eq. 1)
 *   Norm      Norm(x_i)   = (x_i - min_j x_j) / (max_j x_j - min_j x_j + epsilon)        (eq. 2)
 *   Diversity Psi_div     = 1 + alpha_div * tanh(beta * (tau - Sim(m_i, M_t)))          (eq. 6)
 *   Survival  Phi_i^{t+1} = max(0, Phi_i^t + I(m_i) * Gamma_usage^t * Psi_div - lambda) (eq. 5)
 *
 * Why the guards are load-bearing: eq. 2 divides by (max - min). With a single
 * candidate, or candidates whose raw scores tie, that denominator is zero and
 * the "obvious" implementation yields NaN — a NaN potential then survives every
 * later max(0, ...) and quietly poisons the whole store. The epsilon floor makes
 * a tie collapse to 0 (no relative advantage), not to NaN. Likewise the usage
 * signal is binary in the paper (a memory was used in this step or not); letting
 * a fractional usage through would let a caller smuggle an unvalidated weight
 * in through the back door and break the bounded-potential guarantee.
 */

/** One memory's contribution to CIS: semantic salience plus entity anchors. */
export type ImportanceInput = Readonly<{
  /** S_LLM(m_i) in [0,1]: task-conditioned semantic salience. */
  salience: number;
  /** sum_k 1_k(m_i) w_k >= 0: structural prior for the entity types present. */
  entityWeight: number;
}>;

export type CisOptions = Readonly<{
  /** Balances semantic salience (1) against entity priors (0). Default 0.5. */
  alpha?: number;
  /** Denominator floor in min-max normalisation; must be > 0. Default 1e-6. */
  epsilon?: number;
}>;

export type DiversityOptions = Readonly<{
  /** Amplitude in (0,1); Psi_div stays in (1-alphaDiv, 1+alphaDiv). Default 0.5. */
  alphaDiv?: number;
  /** Slope of the tanh; must be > 0. Default 5. */
  beta?: number;
  /** Similarity threshold in [0,1] at which Psi_div = 1. Default 0.5. */
  tau?: number;
}>;

export type SurvivalOptions = Readonly<{
  /** Constant decay subtracted each step; must be > 0. Default 0.1. */
  lambda?: number;
}>;

export type EvictionResult = Readonly<{
  /** Indices retained, in ascending order. */
  kept: number[];
  /** Indices evicted (lowest potential first; ties by lowest index), ascending. */
  evicted: number[];
}>;

function requireFinite(value: number | undefined, field: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new TypeError(`${field} must be finite, got ${String(value)}`);
  }
  return value;
}

/**
 * Composite Importance Scoring (eq. 1-2). Combines each memory's semantic
 * salience and entity prior into a raw score, then min-max normalises the raw
 * scores over the current set into [0,1]. Empty input yields empty output; a
 * set of tied scores collapses to all-zero (no relative advantage), never NaN.
 */
export function compositeImportance(
  inputs: readonly ImportanceInput[],
  options: CisOptions = {},
): number[] {
  const alpha = options.alpha ?? 0.5;
  const epsilon = options.epsilon ?? 1e-6;
  requireFinite(alpha, 'alpha');
  requireFinite(epsilon, 'epsilon');
  if (alpha < 0 || alpha > 1) throw new RangeError(`alpha must be in [0,1], got ${alpha}`);
  if (epsilon <= 0) throw new RangeError(`epsilon must be > 0, got ${epsilon}`);

  const raw = inputs.map((input, i) => {
    requireFinite(input.salience, `salience[${i}]`);
    requireFinite(input.entityWeight, `entityWeight[${i}]`);
    if (input.salience < 0 || input.salience > 1) {
      throw new RangeError(`salience[${i}] must be in [0,1], got ${input.salience}`);
    }
    if (input.entityWeight < 0) {
      throw new RangeError(`entityWeight[${i}] must be >= 0, got ${input.entityWeight}`);
    }
    return alpha * input.salience + (1 - alpha) * input.entityWeight;
  });

  if (raw.length === 0) return [];
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of raw) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min + epsilon;
  return raw.map((value) => (value - min) / span);
}

/**
 * Diversity factor (eq. 6). Novel memories (Sim below tau) are reinforced
 * above 1; redundant ones (Sim above tau) are penalised below 1. The result is
 * strictly inside (1-alphaDiv, 1+alphaDiv) because tanh never reaches +/-1.
 */
export function diversityFactor(similarity: number, options: DiversityOptions = {}): number {
  const alphaDiv = options.alphaDiv ?? 0.5;
  const beta = options.beta ?? 5;
  const tau = options.tau ?? 0.5;
  requireFinite(similarity, 'sim');
  requireFinite(alphaDiv, 'alphaDiv');
  requireFinite(beta, 'beta');
  requireFinite(tau, 'tau');
  if (similarity < 0 || similarity > 1) {
    throw new RangeError(`sim must be in [0,1], got ${similarity}`);
  }
  if (alphaDiv <= 0 || alphaDiv >= 1) {
    throw new RangeError(`alphaDiv must be in (0,1), got ${alphaDiv}`);
  }
  if (beta <= 0) throw new RangeError(`beta must be > 0, got ${beta}`);
  if (tau < 0 || tau > 1) throw new RangeError(`tau must be in [0,1], got ${tau}`);
  return 1 + alphaDiv * Math.tanh(beta * (tau - similarity));
}

/**
 * One survival-potential step (eq. 5): reinforce a used memory by its importance
 * times its diversity factor, subtract the constant decay, and clamp at zero.
 * `usage` is the binary Gamma_usage signal; `diversity` is Psi_div > 0 from
 * `diversityFactor`. All four arrays must be the same length.
 */
export function survivalPotential(
  phi: readonly number[],
  importance: readonly number[],
  usage: readonly number[],
  diversity: readonly number[],
  options: SurvivalOptions = {},
): number[] {
  const lambda = options.lambda ?? 0.1;
  requireFinite(lambda, 'lambda');
  if (lambda <= 0) throw new RangeError(`lambda must be > 0, got ${lambda}`);

  const n = phi.length;
  if (importance.length !== n || usage.length !== n || diversity.length !== n) {
    throw new RangeError(
      `length mismatch: phi=${n}, importance=${importance.length}, usage=${usage.length}, diversity=${diversity.length}`,
    );
  }

  const next: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    // Bind each checked element to a local so the compiler keeps it narrowed
    // (and so each element is read once, not twice).
    const p = requireFinite(phi[i], `phi[${i}]`);
    const imp = requireFinite(importance[i], `importance[${i}]`);
    const use = requireFinite(usage[i], `usage[${i}]`);
    const div = requireFinite(diversity[i], `diversity[${i}]`);
    if (imp < 0 || imp > 1) {
      throw new RangeError(`importance[${i}] must be in [0,1], got ${imp}`);
    }
    if (use !== 0 && use !== 1) {
      throw new RangeError(`usage[${i}] must be 0 or 1, got ${use}`);
    }
    if (div <= 0) {
      throw new RangeError(`diversity[${i}] must be > 0, got ${div}`);
    }
    const updated = p + imp * use * div - lambda;
    next[i] = updated > 0 ? updated : 0;
  }
  return next;
}

/**
 * Strategic eviction under a capacity bound: retain the highest-potential
 * memories, evict the rest lowest-first. Ties are broken by the lowest index
 * being evicted first, making the outcome deterministic and auditable.
 */
export function strategicEvict(phi: readonly number[], capacity: number): EvictionResult {
  requireFinite(capacity, 'capacity');
  if (!Number.isInteger(capacity) || capacity < 0) {
    throw new RangeError(`capacity must be a non-negative integer, got ${capacity}`);
  }
  phi.forEach((value, i) => requireFinite(value, `phi[${i}]`));

  const order = phi.map((value, index) => ({ value, index }));
  order.sort((a, b) => a.value - b.value || a.index - b.index);
  const evictCount = Math.max(0, phi.length - capacity);
  const evicted = order.slice(0, evictCount).map((entry) => entry.index);
  const kept = order.slice(evictCount).map((entry) => entry.index);
  kept.sort((a, b) => a - b);
  evicted.sort((a, b) => a - b);
  return { kept, evicted };
}
