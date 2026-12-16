/**
 * Deterministic scoring and paired reporting for a compiled-kernel evaluation.
 *
 * ## Why the denominator is reconciled rather than trusted
 *
 * A score is a mean over a corpus, and the two ways a mean lies are a missing item and a duplicated
 * one. Both are silent: dropping an abstention raises the mean, scoring an item twice weights it
 * twice. `reconcileDenominator` compares the scored plan with the corpus by identity and refuses
 * `missing-score`, `duplicate-score` or `unknown-item` before any arithmetic happens.
 * `finalizeResult` keeps every planned item counted: an empty plan, an exception and an abstention
 * are a score of 0, never a deletion.
 *
 * ## Fixed reporting shape
 *
 * The paired instruments are part of the reading, not chosen after seeing the numbers: cluster
 * bootstrap over cluster deltas with a seeded generator, an exact sign-flip p-value (valid up to 16
 * non-zero differences; refused beyond rather than approximated), Holm step-down adjustment, Cohen's
 * dz over paired differences, and `pass^k` as the fraction of tasks whose first `k` trials all pass.
 */

/** The closed set of outcome labels a scored item may carry. */
export type OutcomeLabel = 'correct' | 'incorrect' | 'empty-plan' | 'error' | 'abstain';

/** The outcome labels as a list. */
export const OUTCOME_LABELS: readonly OutcomeLabel[] = Object.freeze([
  'correct',
  'incorrect',
  'empty-plan',
  'error',
  'abstain',
]);

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function allFiniteNumbers(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  );
}

/**
 * Reconcile a scored plan against the corpus: every corpus item scored once, nothing else scored.
 */
export function reconcileDenominator(
  plan: unknown,
  corpus: unknown,
): { readonly ok: true; readonly count: number } | { readonly ok: false; readonly code: string } {
  if (!Array.isArray(corpus) || !corpus.every((entry) => typeof entry === 'string')) {
    return { ok: false, code: 'bad-input' };
  }
  if (!Array.isArray(plan)) return { ok: false, code: 'bad-input' };
  const universe = new Set<string>(corpus as readonly string[]);
  const seen = new Set<string>();
  for (const entry of plan) {
    if (!isPlain(entry) || typeof entry.id !== 'string' || entry.id === '') {
      return { ok: false, code: 'bad-input' };
    }
    if (seen.has(entry.id)) return { ok: false, code: 'duplicate-score' };
    if (!universe.has(entry.id)) return { ok: false, code: 'unknown-item' };
    seen.add(entry.id);
  }
  for (const id of universe) {
    if (!seen.has(id)) return { ok: false, code: 'missing-score' };
  }
  return { ok: true, count: seen.size };
}

/**
 * Finalise one outcome into a counted score. Every outcome is counted; only `correct` scores 1.
 */
export function finalizeResult(outcome: unknown):
  | {
      readonly ok: true;
      readonly record: {
        readonly id: string;
        readonly score: number;
        readonly counted: true;
        readonly result: OutcomeLabel;
      };
    }
  | { readonly ok: false; readonly code: string } {
  if (!isPlain(outcome) || typeof outcome.id !== 'string' || outcome.id === '') {
    return { ok: false, code: 'bad-outcome' };
  }
  const result = outcome.result;
  if (typeof result !== 'string' || !OUTCOME_LABELS.includes(result as OutcomeLabel)) {
    return { ok: false, code: 'unknown-outcome' };
  }
  const label = result as OutcomeLabel;
  return {
    ok: true,
    record: Object.freeze({
      id: outcome.id,
      score: label === 'correct' ? 1 : 0,
      counted: true as const,
      result: label,
    }),
  };
}

/** Holm step-down adjustment, returned in the input order. */
export function holmAdjust(
  pValues: unknown,
):
  | { readonly ok: true; readonly adjusted: readonly number[] }
  | { readonly ok: false; readonly code: string } {
  if (!allFiniteNumbers(pValues)) return { ok: false, code: 'bad-p-value' };
  if (pValues.some((value) => value < 0 || value > 1)) return { ok: false, code: 'bad-p-value' };
  const values = pValues as readonly number[];
  const m = values.length;
  const order = values
    .map((value, index) => ({ value, index }))
    .sort((left, right) => left.value - right.value || left.index - right.index);
  const adjusted = new Array<number>(m).fill(0);
  let running = 0;
  for (let rank = 0; rank < m; rank += 1) {
    const entry = order[rank] as { value: number; index: number };
    const raw = Math.min(1, entry.value * (m - rank));
    running = Math.max(running, raw);
    adjusted[entry.index] = running;
  }
  return { ok: true, adjusted: Object.freeze(adjusted) };
}

function seeded(seed: number): () => number {
  let state = (Number.isFinite(seed) ? Math.trunc(seed) : 0) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Options for the cluster bootstrap. */
export type ClusterBootstrapOptions = {
  readonly resamples?: number;
  readonly seed?: number;
  readonly alpha?: number;
};

function quantile(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  const start = sorted[low] as number;
  const end = sorted[high] as number;
  return start + (end - start) * (position - low);
}

/**
 * Percentile bootstrap over cluster-level deltas: resample clusters with replacement, recompute the
 * mean delta, report the seeded interval beside the observed delta.
 */
export function clusterBootstrap(
  clusterDeltas: unknown,
  options: ClusterBootstrapOptions,
):
  | {
      readonly ok: true;
      readonly delta: number;
      readonly lower: number;
      readonly upper: number;
      readonly resamples: number;
    }
  | { readonly ok: false; readonly code: string } {
  if (!allFiniteNumbers(clusterDeltas)) return { ok: false, code: 'bad-input' };
  const deltas = clusterDeltas as readonly number[];
  if (deltas.length === 0) return { ok: false, code: 'empty-clusters' };
  const resamples = options.resamples === undefined ? 2000 : options.resamples;
  const seed = options.seed === undefined ? 0x5eed : options.seed;
  const alpha = options.alpha === undefined ? 0.05 : options.alpha;
  if (!Number.isInteger(resamples) || resamples < 1) return { ok: false, code: 'bad-options' };
  if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    return { ok: false, code: 'bad-options' };
  }
  const total = deltas.length;
  const observed = deltas.reduce((sum, value) => sum + value, 0) / total;
  const next = seeded(seed);
  const means: number[] = [];
  for (let run = 0; run < resamples; run += 1) {
    let sum = 0;
    for (let draw = 0; draw < total; draw += 1) {
      const index = Math.floor(next() * total);
      sum += deltas[index] as number;
    }
    means.push(sum / total);
  }
  means.sort((left, right) => left - right);
  return Object.freeze({
    ok: true,
    delta: observed,
    lower: quantile(means, alpha / 2),
    upper: quantile(means, 1 - alpha / 2),
    resamples,
  });
}

/**
 * Exact two-sided sign-flip p-value over paired differences. Refuses more than 16 non-zero
 * differences instead of falling back to an approximation.
 */
export function signFlipExact(
  differences: unknown,
):
  | { readonly ok: true; readonly pValue: number; readonly n: number }
  | { readonly ok: false; readonly code: string } {
  if (!allFiniteNumbers(differences)) return { ok: false, code: 'bad-input' };
  const nonZero = (differences as readonly number[]).filter((value) => value !== 0);
  const n = nonZero.length;
  if (n > 16) return { ok: false, code: 'too-many-differences' };
  if (n === 0) return { ok: true, pValue: 1, n: 0 };
  const observed = Math.abs(nonZero.reduce((sum, value) => sum + value, 0));
  let extreme = 0;
  const masks = 1 << n;
  for (let mask = 0; mask < masks; mask += 1) {
    let sum = 0;
    for (let bit = 0; bit < n; bit += 1) {
      sum += (mask & (1 << bit)) === 0 ? (nonZero[bit] as number) : -(nonZero[bit] as number);
    }
    if (Math.abs(sum) >= observed - 1e-12) extreme += 1;
  }
  return { ok: true, pValue: extreme / masks, n };
}

/** Cohen's dz over paired differences; 0 when there are fewer than two differences or zero spread. */
export function cohenDz(differences: unknown): number {
  if (!allFiniteNumbers(differences)) return 0;
  const values = differences as readonly number[];
  const n = values.length;
  if (n < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  if (sd === 0) return 0;
  return mean / sd;
}

/** `pass^k`: the fraction of tasks whose first `k` trials all pass. */
export function passAtK(
  trials: unknown,
  k: unknown,
):
  | { readonly ok: true; readonly pass: number; readonly tasks: number }
  | { readonly ok: false; readonly code: string } {
  if (typeof k !== 'number' || !Number.isInteger(k) || k < 1) {
    return { ok: false, code: 'bad-k' };
  }
  if (
    !Array.isArray(trials) ||
    !trials.every(
      (entry) => Array.isArray(entry) && entry.every((flag) => typeof flag === 'boolean'),
    )
  ) {
    return { ok: false, code: 'bad-input' };
  }
  const rows = trials as readonly (readonly boolean[])[];
  for (const row of rows) {
    if (row.length < k) return { ok: false, code: 'too-few-trials' };
  }
  if (rows.length === 0) return { ok: true, pass: 0, tasks: 0 };
  let passing = 0;
  for (const row of rows) {
    let all = true;
    for (let index = 0; index < k; index += 1) {
      if (row[index] !== true) {
        all = false;
        break;
      }
    }
    if (all) passing += 1;
  }
  return { ok: true, pass: passing / rows.length, tasks: rows.length };
}
