/**
 * High-precision vector primitives operating on Float64Array. All reductions use
 * Kahan compensated summation to avoid catastrophic cancellation.
 */
import { kahanSum } from './kahan.js';

/**
 * Kahan dot of `a` and `b` after dividing each component by its scale.
 *
 * `scaleA = scaleB = 1` reproduces `dot` exactly (`x / 1 === x`). The cosine
 * path passes the two norms instead, so the products are of unit components and
 * cannot overflow even when the raw magnitudes are near 1e200.
 */
function scaledDot(a: Float64Array, b: Float64Array, scaleA: number, scaleB: number): number {
  if (a.length !== b.length) {
    throw new Error(`vector dimension mismatch: ${a.length} != ${b.length}`);
  }
  let sum = 0;
  let c = 0;
  for (let i = 0; i < a.length; i++) {
    const y = (a[i]! / scaleA) * (b[i]! / scaleB) - c;
    const t = sum + y;
    c = t - sum - y;
    sum = t;
  }
  return sum;
}

export function dot(a: Float64Array, b: Float64Array): number {
  return scaledDot(a, b, 1, 1);
}

/**
 * Largest absolute component, used to keep reductions in range.
 *
 * Squaring a component before the Kahan sum is the wrong order for a Float64
 * magnitude: `1e200 * 1e200` overflows to Infinity and poisons the compensation
 * (`Inf - Inf - Inf = NaN`), while `1e-200 * 1e-200` underflows every square to
 * zero. Dividing by the peak first puts every square in `[0, 1]` and guarantees
 * at least one term is exactly 1, so the sum can neither overflow nor collapse
 * to zero. Rescaling once at the end restores the true magnitude.
 */
function peakAbsolute(v: Float64Array): number {
  let peak = 0;
  for (let i = 0; i < v.length; i++) {
    const magnitude = Math.abs(v[i]!);
    if (magnitude > peak) {
      peak = magnitude;
    }
  }
  return peak;
}

export function norm(v: Float64Array): number {
  const peak = peakAbsolute(v);
  if (peak === 0) {
    return 0;
  }
  return peak * Math.sqrt(kahanSum(Array.from(v, (x) => (x / peak) ** 2)));
}

export function normalize(v: Float64Array): Float64Array {
  const n = norm(v);
  if (n === 0) {
    return new Float64Array(v);
  }
  return new Float64Array(v.map((x) => x / n));
}

export function cosineSimilarity(a: Float64Array, b: Float64Array): number {
  const na = norm(a);
  const nb = norm(b);
  if (na === 0 || nb === 0) {
    return 0;
  }
  // Divide before multiplying: `dot(a, b) / (na * nb)` computes `na * nb` first,
  // which overflows to Infinity for 1e200 magnitudes and leaves a NaN quotient.
  // Scaling each component to the unit sphere keeps every product in [-1, 1].
  return scaledDot(a, b, na, nb);
}

export function l2Distance(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) {
    throw new Error(`vector dimension mismatch: ${a.length} != ${b.length}`);
  }
  // Scale by the larger peak of the two vectors so each normalized difference
  // is in [-2, 2]; squaring and summing then stay in range. Rescale once at the
  // end. Subtracting the raw 1e200 components first would overflow the square.
  const peak = Math.max(peakAbsolute(a), peakAbsolute(b));
  if (peak === 0) {
    return 0;
  }
  let sum = 0;
  let c = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! / peak - b[i]! / peak;
    const y = d * d - c;
    const t = sum + y;
    c = t - sum - y;
    sum = t;
  }
  return peak * Math.sqrt(sum);
}
