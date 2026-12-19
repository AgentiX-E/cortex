/**
 * Stream-consistency check (RecMem §3.4): do sequential updates over segments and one
 * packed update over their concatenation produce the same predictive distribution?
 *
 * The paper trains this with a KL term on the last two segments; a library without a
 * training loop can still **measure** it on any prefix and apply the paper's inference
 * alignment `M <- (1 - γ) M_seq + γ M_pack`. This module is that measurement and
 * alignment, deterministic and pure apart from the returned archive copy.
 */
import type { RecurrentArchive } from './slots.js';

/** How to read a consistency run. */
export type StreamConsistencyOptions = {
  /** Alignment mixing weight in [0, 1]; default 0.1 (the paper's λ). */
  readonly gamma?: number;
  /** Softmax temperature applied to logits before KL; default 1. */
  readonly temperature?: number;
};

/** The measurement returned by {@link streamConsistency}. */
export type StreamConsistencyReading = {
  /** Predictive distribution after sequential segment updates. */
  readonly sequential: readonly number[];
  /** Predictive distribution after one packed update over the concatenation. */
  readonly packed: readonly number[];
  /** KL(packed || sequential), >= 0. */
  readonly kl: number;
  /** Aligned archive: sequential blended toward packed by `gamma`. */
  readonly aligned: RecurrentArchive;
};

/** Softmax over finite logits with a positive temperature. */
export function softmaxDistribution(logits: readonly number[], temperature = 1): number[] {
  if (logits.length === 0) {
    throw new Error('archive: logits must be non-empty');
  }
  if (!Number.isFinite(temperature) || temperature <= 0) {
    throw new Error('archive: temperature must be a finite positive number');
  }
  for (const value of logits) {
    if (!Number.isFinite(value)) {
      throw new Error('archive: logits must be finite');
    }
  }
  const peak = Math.max(...logits);
  const exps = logits.map((value) => Math.exp((value - peak) / temperature));
  const total = exps.reduce((sum, value) => sum + value, 0);
  return exps.map((value) => value / total);
}

/** KL divergence `KL(from || to)` for distributions of equal length. */
export function kullbackLeibler(from: readonly number[], to: readonly number[]): number {
  if (from.length === 0 || from.length !== to.length) {
    throw new Error('archive: distributions must be non-empty and of equal length');
  }
  let total = 0;
  for (let i = 0; i < from.length; i += 1) {
    const p = from[i] as number;
    const q = to[i] as number;
    if (!Number.isFinite(p) || p < 0 || !Number.isFinite(q) || q < 0) {
      throw new Error('archive: distributions must be finite and non-negative');
    }
    if (p > 0) {
      if (q <= 0) return Number.POSITIVE_INFINITY;
      total += p * Math.log(p / q);
    }
  }
  return total;
}

/**
 * Compare sequential vs packed updates of `segments` starting from `prefix`, and
 * return the reading plus the aligned archive (sequential blended toward packed).
 */
export function streamConsistency(
  prefix: RecurrentArchive,
  segments: readonly (readonly number[])[],
  queryUnit: number,
  options: StreamConsistencyOptions = {},
): StreamConsistencyReading {
  const gamma = options.gamma === undefined ? 0.1 : options.gamma;
  const temperature = options.temperature === undefined ? 1 : options.temperature;
  if (!Number.isFinite(gamma) || gamma < 0 || gamma > 1) {
    throw new Error('archive: gamma must be a finite number in [0, 1]');
  }
  if (segments.length === 0) {
    throw new Error('archive: streamConsistency requires at least one segment');
  }
  const sequential = prefix.clone();
  for (const segment of segments) sequential.update(segment);
  const packed = prefix.clone();
  const concatenated: number[] = [];
  for (const segment of segments) concatenated.push(...segment);
  packed.update(concatenated);
  const sequentialDistribution = softmaxDistribution(sequential.logits(queryUnit), temperature);
  const packedDistribution = softmaxDistribution(packed.logits(queryUnit), temperature);
  const aligned = sequential.clone();
  aligned.blendWith(packed, gamma);
  return {
    sequential: sequentialDistribution,
    packed: packedDistribution,
    kl: kullbackLeibler(packedDistribution, sequentialDistribution),
    aligned,
  };
}
