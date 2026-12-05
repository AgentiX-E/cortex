/**
 * Platt scaling: fit a sigmoid `p(f) = 1 / (1 + exp(A*f + B))` that maps an
 * uncalibrated score `f` to a calibrated probability, with A constrained
 * positive so the mapping is monotonic (a better score can never become a
 * worse probability). A and B are estimated by maximizing the log-likelihood
 * of the observed binary labels, with a small L2 penalty so a short calibration
 * set cannot produce an extreme slope.
 *
 * This is the mathematical core of abstention calibration (issue #1, gap 3):
 * the value layer's `decideRetrieval` documented a "calibrated threshold" while
 * comparing a raw utility against a caller-supplied constant. The calibration
 * here turns that constant into a host-adaptive decision boundary.
 */

/** One labelled observation used to fit the calibrator. */
export type CalibrationSample = {
  /** Uncalibrated score in [0, 1] (e.g. the best memory utility for a query). */
  score: number;
  /** Whether the memory was in fact useful (the downstream outcome). */
  label: boolean;
};

/** The fitted sigmoid parameters and the evidence that produced them. */
export type PlattModel = {
  /** Positive slope. */
  a: number;
  /** Intercept. */
  b: number;
  /** Number of samples the model was fitted on. */
  samples: number;
  /** Whether the likelihood optimization converged within the iteration budget. */
  converged: boolean;
};

export type FitOptions = {
  /** L2 penalty on A and B; default 1e-3. Larger = smoother (less extreme) slope. */
  l2?: number;
  /** Maximum Newton steps; default 5000. Newton converges quadratically, so this is ample. */
  maxIterations?: number;
  /** Convergence threshold on the largest gradient component; default 1e-9. */
  tolerance?: number;
  /** Refuse a sample set that has no positive and no negative label; default false. */
  requireBothClasses?: boolean;
};

/**
 * Numerically stable logistic function. For large positive `z` the naive
 * `1/(1+exp(-z))` overflows exp and returns exactly 1 with no gradient
 * information; the negative branch `exp(z)/(1+exp(z))` keeps both tails finite.
 *
 * Kept module-private: it is an implementation detail of the fit and of
 * `applyPlatt`, not a host-facing API. Exporting it would create an orphan with
 * no production caller (the census correctly flags such exports).
 */
function sigmoid(z: number): number {
  if (z >= 0) {
    return 1 / (1 + Math.exp(-z));
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

/** Apply a fitted calibrator to a score, returning a probability in (0, 1). */
export function applyPlatt(model: PlattModel, score: number): number {
  return sigmoid(model.a * score + model.b);
}

/**
 * Fit Platt scaling by gradient ascent on the binomial log-likelihood.
 *
 * All inputs are validated rather than assumed: an empty set, a score outside
 * [0, 1], or a non-finite score would otherwise yield a NaN parameter that
 * silently turns every retrieval decision into an abstention (or none at all).
 * A single-class population has no information about the slope, so A is set to
 * 0 and B to the logit of the observed base rate — a constant calibrator.
 */
export function fitPlatt(samples: CalibrationSample[], options: FitOptions = {}): PlattModel {
  if (samples.length === 0) {
    throw new Error('fitPlatt: calibration samples must be non-empty');
  }

  const l2 = options.l2 ?? 1e-3;
  const maxIterations = options.maxIterations ?? 5000;
  const tolerance = options.tolerance ?? 1e-9;

  let positives = 0;
  for (const sample of samples) {
    if (!Number.isFinite(sample.score) || sample.score < 0 || sample.score > 1) {
      throw new Error(
        `fitPlatt: score must be a finite number in [0, 1], got ${JSON.stringify(sample.score)}`,
      );
    }
    if (sample.label !== true && sample.label !== false) {
      throw new Error(`fitPlatt: label must be a boolean, got ${JSON.stringify(sample.label)}`);
    }
    if (sample.label) positives++;
  }
  if (options.requireBothClasses === true && (positives === 0 || positives === samples.length)) {
    throw new Error('fitPlatt: calibration requires both classes when requireBothClasses is set');
  }

  // Single class: the slope is unidentifiable. Fit only the intercept to the base rate.
  if (positives === 0 || positives === samples.length) {
    const rate = positives === 0 ? 0 : 1;
    // Clamp away from the exact logit singularities so the constant probability is
    // near but not equal to 0 or 1 (an exact 0 would make log-loss infinite).
    const clamped = Math.min(1 - 1e-6, Math.max(1e-6, rate));
    return {
      a: 0,
      b: Math.log(clamped / (1 - clamped)),
      samples: samples.length,
      converged: true,
    };
  }

  // Newton-Raphson (IRLS) on the penalised binomial log-likelihood, the method
  // Platt (1999) uses. Plain gradient ascent converges too slowly on nearly
  // separable samples — the slope keeps creeping up and never satisfies a tight
  // tolerance — so the fitted parameters depended on an arbitrary step budget.
  // Newton uses the Hessian to take the full quadratic step and converges in a
  // handful of iterations. Initialise at identity calibration: a = 1, b = 0.
  let a = 1;
  let b = 0;
  let converged = false;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    let gradA = -l2 * a;
    let gradB = -l2 * b;
    let hAA = -l2;
    let hAB = 0;
    let hBB = -l2;
    for (const sample of samples) {
      const p = sigmoid(a * sample.score + b);
      const w = p * (1 - p); // second derivative weight
      const residual = (sample.label ? 1 : 0) - p;
      gradA += residual * sample.score;
      gradB += residual;
      hAA -= w * sample.score * sample.score;
      hAB -= w * sample.score;
      hBB -= w;
    }
    // KKT-aware convergence. The box constraint a in [0,30], b in [-30,30] means
    // a gradient pointing OUT of the feasible region is a SATISFIED condition, not
    // a failure to converge: at a=0 a negative gradA says the unconstrained slope
    // wants to be negative, so the constrained optimum sits exactly on that bound.
    // Testing only |grad| < tolerance would report non-convergence forever and,
    // worse, keep taking Newton steps that fight the clamp (see below).
    // The slope needs the KKT bound tests: its unconstrained optimum can be
    // negative (anti-monotonic evidence) or +infinity (separable, l2=0), both
    // pinned to a box bound. The intercept does not: with both classes present
    // its optimum is the base-rate logit (bounded well inside [-30,30]), and a
    // single-class population takes the constant-calibrator path above. Adding
    // bound tests for b would be unreachable code, so only the gradient test.
    const aDone = (a <= 0 && gradA <= 0) || (a >= 30 && gradA >= 0) || Math.abs(gradA) < tolerance;
    const bDone = Math.abs(gradB) < tolerance;
    if (aDone && bDone) {
      converged = true;
      break;
    }
    // Newton step w -= H^{-1} g, with H negative-definite; invert the 2x2 Hessian.
    // det = hAA*hBB - hAB^2. The L2 penalty adds -l2 to both diagonal entries, so
    // det >= l2^2 > 0 always (Cauchy-Schwarz on the W-weighted score moments):
    // the penalized Hessian is strictly negative-definite, and the singular
    // Hessian of an unregularized separable fit cannot occur. No gradient fallback
    // is needed; every iterate stays finite and the clamp below bounds the slope.
    const det = hAA * hBB - hAB * hAB;
    // Newton for a MAXIMUM: w_new = w - H^{-1} g. The minus sign is easy to drop
    // and its absence sends both parameters to +infinity instead of the MLE.
    const rawA = a - (hBB * gradA - hAB * gradB) / det;
    const rawB = b - (hAA * gradB - hAB * gradA) / det;
    if (!Number.isFinite(rawA) || !Number.isFinite(rawB)) break;
    // Clamp to a range far beyond where sigmoid is already saturated. This keeps
    // a perfectly-separable calibration set from producing an extreme slope whose
    // probability is 0 or 1 everywhere (which would make log-loss undefined and
    // the decision boundary unusable). Platt-style implementations bound the slope
    // for the same reason.
    const nextA = Math.min(30, Math.max(0, rawA)); // non-negative slope preserves monotonicity
    const aClamped = Math.abs(nextA - rawA) > 1e-12;
    let nextB: number;
    if (aClamped) {
      // Active set: with a pinned to its bound, the joint 2x2 step's cross term
      // (hAB) assumed a would move to rawA, which it does not. Using that b step
      // drives b to the opposite clamp and oscillates (verified: anti-monotonic
      // evidence sent b to -30 while rawA was negative). Re-solve b with a held
      // at nextA using the 1-D Newton step -- no cross term, so b converges to
      // the base-rate logit that the constrained optimum actually has.
      let fixedGradB = -l2 * b;
      let fixedHBB = -l2;
      for (const sample of samples) {
        const p = sigmoid(nextA * sample.score + b);
        fixedGradB += (sample.label ? 1 : 0) - p;
        fixedHBB -= p * (1 - p);
      }
      nextB = b - fixedGradB / fixedHBB;
    } else {
      nextB = rawB;
    }
    // nextB is finite here: rawB was checked above, and in the active-set branch
    // fixedHBB <= -l2 - sum(p(1-p)) < 0 whenever both classes are present, so the
    // 1-D Newton quotient is finite. The clamp bounds the magnitude; a separate
    // isFinite(nextB) would be unreachable (Math.min/max already maps +/-Inf to a
    // finite bound) and is omitted rather than left as dead code.
    a = nextA;
    b = Math.min(30, Math.max(-30, nextB));
  }

  return { a, b, samples: samples.length, converged };
}
