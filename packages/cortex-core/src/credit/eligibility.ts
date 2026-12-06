/**
 * Delayed credit assignment via eligibility traces (issue #1, gap 2).
 *
 * Gap 1 admits a post-hoc verdict ("this item helped" / "misled") but has no
 * way to attribute that delayed outcome to the specific items that were read
 * in the window which produced it. Without that attribution the value function
 * stays a fixed prior -- `confidence x sourceTrust x recency` -- never updated
 * by experience, which is exactly the failure the FGSE / "useful memories
 * become faulty" papers in issue #1 describe: the store keeps updating on a
 * schedule instead of on measured utility.
 *
 * An eligibility trace marks which memories were recent participants in a read
 * window and how strongly, so a single delayed reward / punishment can be
 * spread back over them. This module is pure and side-effect-free: it computes
 * traces, deltas and credit maps from injected values; `applyCredit` is the
 * only function that mutates, and it writes to a store the caller owns.
 *
 * Three defects are refused at the boundary, all of the "looks fine, corrupts
 * silently" class guarded elsewhere in this package (§236.70-73, gap 1):
 *   1. reads arriving out of time order would assign the trace to the wrong
 *      items -- the window is sorted by an injected `at`, stably, so arrival
 *      order cannot change the result and equal timestamps fall back to order;
 *   2. an accumulating trace lets a frequently-read item exceed eligibility 1,
 *      so one verdict is amplified over the item that actually caused it --
 *      replacing is the default and accumulating is opt-in;
 *   3. a NaN delta / credit would stick in `MemoryValue.value` through every
 *      later update, and an unclamped credit would break its [0, 1] contract --
 *      both are rejected or clamped here, never written raw.
 *
 * The module closes the chain issue #1 describes: `feedbackDelta` consumes the
 * gap 1 `FeedbackEvent`, and `fitAttributedCalibrator` calls gap 3's
 * `fitAbstentionCalibrator`, so credit feeds the host-adaptive decision boundary.
 */
import type { MemoryValue } from '../domain/memory.js';
import type { FeedbackEvent } from '../feedback/ingest.js';
import { fitAbstentionCalibrator, type Calibrator } from '../value/calibration.js';
import type { FitOptions } from '../math/platt.js';

/** One memory's participation in a read window, stamped by the caller's clock. */
export type ReadEvent = {
  /** Memory the reader consumed. */
  readonly memoryId: string;
  /** Injected epoch millisecond; never a `Date.now()` read. */
  readonly at: number;
  /** Utility the reader saw, in [0, 1]; the prediction a verdict is scored against. */
  readonly score: number;
};

/** How a trace responds to a repeated access to the same memory. */
export type TraceMode = 'replace' | 'accumulate';

export type TraceOptions = {
  /** Trace decay in [0, 1]; 0 keeps only the latest access, 1 keeps full history. Default 0.9. */
  readonly lambda?: number;
  /** Extra per-step discount in [0, 1]. Default 1 (no discount). */
  readonly gamma?: number;
  /** `replace` (default) resets eligibility to 1 on access; `accumulate` adds 1. */
  readonly mode?: TraceMode;
};

type TraceOptionsNormalised = {
  readonly lambda: number;
  readonly gamma: number;
  readonly mode: TraceMode;
};

/** Signed credit per memory id, after clamping to a symmetric bound. */
export type Credit = ReadonlyMap<string, number>;

export type CreditOptions = {
  /** Symmetric bound on any single credit update in magnitude. Default 1. */
  readonly clamp?: number;
};

export type CreditApplication = {
  readonly applied: number;
  readonly clamped: number;
  readonly skipped: number;
};

const DEFAULT_LAMBDA = 0.9;
const DEFAULT_GAMMA = 1;
const DEFAULT_CLAMP = 1;

function requireUnit(name: string, value: number, fallback: number): number {
  const result = value === undefined ? fallback : value;
  if (!Number.isFinite(result) || result < 0 || result > 1) {
    throw new Error(`credit: ${name} must be a finite number in [0, 1]`);
  }
  return result;
}

function requireNonEmpty(value: string, name: string): void {
  if (!value || value.trim().length === 0) {
    throw new Error(`credit: ${name} must be a non-empty string`);
  }
}

function normaliseOptions(options: TraceOptions = {}): TraceOptionsNormalised {
  const lambda = requireUnit('lambda', options.lambda as number, DEFAULT_LAMBDA);
  const gamma = requireUnit('gamma', options.gamma as number, DEFAULT_GAMMA);
  const mode = options.mode ?? 'replace';
  if (mode !== 'replace' && mode !== 'accumulate') {
    throw new Error('credit: mode must be replace | accumulate');
  }
  return { lambda, gamma, mode };
}

/**
 * Eligibility of each memory after a read window. The window is processed in
 * time order: at each access every existing trace is multiplied by
 * `gamma * lambda`, then the accessed memory is set to 1 (`replace`) or has 1
 * added (`accumulate`). A defensive Map is returned so a caller cannot mutate
 * internal state (there is none retained, but the contract is explicit).
 */
export function eligibilityTrace(
  reads: readonly ReadEvent[],
  options: TraceOptions = {},
): ReadonlyMap<string, number> {
  const { lambda, gamma, mode } = normaliseOptions(options);
  const decay = gamma * lambda;
  const trace = new Map<string, number>();

  // Stable sort by the injected clock. `Array.prototype.sort` is stable in the
  // engines this package targets, so equal timestamps keep arrival order.
  const ordered = [...reads]
    .map((r, index) => ({ r, index }))
    .sort((a, b) => a.r.at - b.r.at || a.index - b.index);

  for (const { r } of ordered) {
    requireNonEmpty(r.memoryId, 'memoryId');
    if (!Number.isFinite(r.score) || r.score < 0 || r.score > 1) {
      throw new Error('credit: score must be a finite number in [0, 1]');
    }
    if (!Number.isFinite(r.at)) {
      throw new Error('credit: at must be a finite epoch millisecond');
    }
    for (const [id, value] of trace) {
      trace.set(id, value * decay);
    }
    if (mode === 'replace') {
      trace.set(r.memoryId, 1);
    } else {
      trace.set(r.memoryId, (trace.get(r.memoryId) ?? 0) + 1);
    }
  }

  return new Map(trace);
}

/**
 * Turn a verdict into a reward prediction error: the observed outcome minus
 * the utility the reader was predicted to get, scaled by verdict strength.
 * `helpful` is outcome 1, `misled` is 0, and `neutral` is the predicted score
 * itself (no surprise). This is the TD error the trace is multiplied by, not
 * an arbitrary +/- sign.
 */
export function feedbackDelta(event: FeedbackEvent): number {
  if (event.signal !== 'helpful' && event.signal !== 'misled' && event.signal !== 'neutral') {
    throw new Error('credit: signal must be helpful | misled | neutral');
  }
  if (!Number.isFinite(event.score) || event.score < 0 || event.score > 1) {
    throw new Error('credit: score must be a finite number in [0, 1]');
  }
  if (
    event.predictedScore !== undefined &&
    (!Number.isFinite(event.predictedScore) || event.predictedScore < 0 || event.predictedScore > 1)
  ) {
    throw new Error('credit: predictedScore must be a finite number in [0, 1]');
  }
  const weight = event.weight === undefined ? 1 : event.weight;
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
    throw new Error('credit: weight must be a finite number in [0, 1]');
  }
  // The prediction baseline is the read-time utility: `predictedScore` when the
  // host separates it from the post-hoc observation, else the legacy `score`.
  // Credit must measure surprise against what the machine predicted at read
  // time, not against the post-hoc adoption the host reports later.
  const predicted = event.predictedScore ?? event.score;
  const observed = event.signal === 'helpful' ? 1 : event.signal === 'misled' ? 0 : predicted;
  return (observed - predicted) * weight;
}

/** Multiply a TD delta across a trace, clamping each credit to a symmetric bound. */
export function assignCredit(
  trace: ReadonlyMap<string, number>,
  delta: number,
  options: CreditOptions = {},
): Credit {
  if (!Number.isFinite(delta)) {
    throw new Error('credit: delta must be finite');
  }
  const limit = options.clamp === undefined ? DEFAULT_CLAMP : options.clamp;
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error('credit: clamp must be a finite positive number');
  }
  const out = new Map<string, number>();
  for (const [id, eligibility] of trace) {
    if (!Number.isFinite(eligibility) || eligibility < 0) {
      throw new Error(`credit: eligibility for ${JSON.stringify(id)} must be finite and >= 0`);
    }
    const raw = delta * eligibility;
    out.set(id, Math.min(limit, Math.max(-limit, raw)));
  }
  return out;
}

/**
 * Write attributed credit into a caller-owned store. Values are clamped to the
 * memory's [0, 1] contract and counted; a non-finite credit is refused before
 * any write, so a partial application cannot leave the store half-corrupted.
 */
export function applyCredit(store: Map<string, MemoryValue>, credit: Credit): CreditApplication {
  // Validate the whole batch before writing, so a NaN in a later entry cannot
  // leave earlier entries updated (all-or-nothing on validity).
  for (const [, value] of credit) {
    if (!Number.isFinite(value)) {
      throw new Error('credit: a credit value must be finite');
    }
  }
  let applied = 0;
  let clamped = 0;
  let skipped = 0;
  for (const [id, value] of credit) {
    const memory = store.get(id);
    if (memory === undefined) {
      skipped++;
      continue;
    }
    const raw = memory.value + value;
    const next = Math.min(1, Math.max(0, raw));
    if (next !== raw) clamped++;
    memory.value = next;
    applied++;
  }
  return { applied, clamped, skipped };
}

/**
 * Project attributed credit into labelled calibration samples for gap 3:
 * positive credit means the item was useful, negative means harmful, and zero
 * is uninformative and dropped. Ids absent from the read window are skipped.
 */
export function attributedCalibrationSamples(
  reads: readonly ReadEvent[],
  credit: Credit,
): Array<{ score: number; label: boolean }> {
  const scores = new Map<string, number>();
  for (const r of reads) {
    scores.set(r.memoryId, r.score);
  }
  const samples: Array<{ score: number; label: boolean }> = [];
  for (const [id, value] of credit) {
    if (value === 0) continue;
    const score = scores.get(id);
    if (score === undefined) continue;
    samples.push({ score, label: value > 0 });
  }
  return samples;
}

/** Fit the gap 3 abstention calibrator straight from attributed credit. */
export function fitAttributedCalibrator(
  reads: readonly ReadEvent[],
  credit: Credit,
  options?: FitOptions,
): Calibrator {
  return fitAbstentionCalibrator(attributedCalibrationSamples(reads, credit), options);
}
