/**
 * Host-adaptive abstention calibration (issue #1, gap 3).
 *
 * `value/value.ts`'s `decideRetrieval` compares a raw utility against a
 * caller-supplied threshold and its comment claimed that threshold was
 * "calibrated". It was not: a fixed constant cannot adapt to a host whose
 * usefulness base rate differs from the one the constant was chosen on. This
 * module fits a Platt sigmoid from labelled observations so the threshold is
 * interpreted against a calibrated probability instead of a raw score.
 *
 * It is additive: the existing `decideRetrieval` signature is untouched, so no
 * caller is forced to migrate. A caller that has calibration labels opts in by
 * fitting a calibrator and passing it here.
 */
import {
  applyPlatt,
  fitPlatt,
  type CalibrationSample,
  type FitOptions,
  type PlattModel,
} from '../math/platt.js';
import type { MemoryValue } from '../domain/memory.js';
import type { ValueFunction } from './value.js';

/** A calibrated probability in (0, 1) for a raw utility score. */
export type Calibrator = (score: number) => number;

/** The result of a calibrated retrieval decision. */
export type CalibratedRetrievalDecision =
  | { retrieve: true; rawConfidence: number; calibratedProbability: number }
  | {
      retrieve: false;
      rawConfidence: number;
      calibratedProbability: number;
      reason: 'below-threshold';
    };

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/**
 * Fit a calibrator from labelled `(score, label)` observations. Delegates all
 * validation and the numerics to `fitPlatt`, so a bad calibration set fails
 * loudly rather than producing a silently broken decision boundary.
 */
export function fitAbstentionCalibrator(
  samples: CalibrationSample[],
  options?: FitOptions,
): Calibrator {
  const model = fitPlatt(samples, options);
  return (score: number): number => applyPlatt(model, score);
}

/** Expose the fitted parameters for auditing the calibration, not just its use. */
export function fitAbstentionModel(samples: CalibrationSample[], options?: FitOptions): PlattModel {
  return fitPlatt(samples, options);
}

/**
 * Decide retrieval using a calibrated probability. The best candidate's raw
 * utility is computed exactly as in `decideRetrieval` (same `ValueFunction`,
 * same query context), then mapped through the calibrator before comparison
 * with `threshold`. `threshold` now means "minimum calibrated probability",
 * which is comparable across hosts.
 */
export function decideRetrievalCalibrated(
  candidates: MemoryValue[],
  valueFn: ValueFunction,
  calibrator: Calibrator,
  threshold: number,
  queryContext?: string,
): CalibratedRetrievalDecision {
  let best = 0;
  for (const memory of candidates) {
    best = Math.max(best, clamp01(valueFn(memory, queryContext)));
  }
  const calibratedProbability = calibrator(best);
  if (calibratedProbability >= threshold) {
    return { retrieve: true, rawConfidence: best, calibratedProbability };
  }
  return {
    retrieve: false,
    rawConfidence: best,
    calibratedProbability,
    reason: 'below-threshold',
  };
}
