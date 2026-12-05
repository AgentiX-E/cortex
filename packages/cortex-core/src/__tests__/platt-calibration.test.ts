import { describe, it, expect } from 'vitest';
import { fitPlatt, applyPlatt, type CalibrationSample, type PlattModel } from '../math/platt.js';

/** Identity calibration: applyPlatt(model, z) === sigmoid(z), so stability is observable through the public fit/apply API. */
const identity: PlattModel = { a: 1, b: 0, samples: 1, converged: true };
import { createMemory } from '../domain/memory.js';
import { defaultValueFunction } from '../value/value.js';
import {
  fitAbstentionCalibrator,
  fitAbstentionModel,
  decideRetrievalCalibrated,
} from '../value/calibration.js';

/** Deterministic labelled scores: a low-score population that is mostly wrong and a high-score one mostly right. */
const separable = (): CalibrationSample[] => [
  { score: 0.1, label: false },
  { score: 0.2, label: false },
  { score: 0.3, label: false },
  { score: 0.7, label: true },
  { score: 0.8, label: true },
  { score: 0.9, label: true },
];

describe('sigmoid (through the identity calibration applyPlatt)', () => {
  it('maps zero to one half and is monotonic', () => {
    expect(applyPlatt(identity, 0)).toBeCloseTo(0.5, 12);
    expect(applyPlatt(identity, -10)).toBeLessThan(applyPlatt(identity, 0));
    expect(applyPlatt(identity, 10)).toBeGreaterThan(applyPlatt(identity, 0));
  });

  it('stays finite and in range at extreme arguments (no overflow)', () => {
    expect(Number.isFinite(applyPlatt(identity, 1e6))).toBe(true);
    expect(applyPlatt(identity, 1e6)).toBeLessThanOrEqual(1);
    expect(applyPlatt(identity, -1e6)).toBeGreaterThanOrEqual(0);
    expect(applyPlatt(identity, 1e6)).toBeCloseTo(1, 12);
    expect(applyPlatt(identity, -1e6)).toBeCloseTo(0, 12);
  });
});

describe('fitPlatt', () => {
  it('fits a positive slope for separable data and returns converged parameters', () => {
    const model = fitPlatt(separable());
    expect(model.a).toBeGreaterThan(0);
    expect(Number.isFinite(model.a)).toBe(true);
    expect(Number.isFinite(model.b)).toBe(true);
    expect(model.converged).toBe(true);
    expect(model.samples).toBe(6);
  });

  it('maps low scores lower and high scores higher than the uncalibrated score', () => {
    const model = fitPlatt(separable());
    const low = applyPlatt(model, 0.1);
    const high = applyPlatt(model, 0.9);
    expect(low).toBeLessThan(0.1);
    expect(high).toBeGreaterThan(0.9);
    expect(high).toBeGreaterThan(low);
  });

  it('reduces log loss relative to the uncalibrated score on its training samples', () => {
    const model = fitPlatt(separable());
    const logLoss = (p: number, y: boolean): number => -(y ? Math.log(p) : Math.log(1 - p));
    let before = 0;
    let after = 0;
    for (const { score, label } of separable()) {
      before += logLoss(Math.min(1 - 1e-12, Math.max(1e-12, score)), label);
      after += logLoss(Math.min(1 - 1e-12, Math.max(1e-12, applyPlatt(model, score))), label);
    }
    expect(after).toBeLessThan(before);
  });

  it('handles a single-class population by returning a constant calibrator with zero slope', () => {
    const model = fitPlatt([
      { score: 0.2, label: true },
      { score: 0.4, label: true },
      { score: 0.6, label: true },
    ]);
    expect(model.a).toBeCloseTo(0, 6);
    expect(applyPlatt(model, 0.2)).toBeCloseTo(applyPlatt(model, 0.6), 6);
    expect(applyPlatt(model, 0.5)).toBeGreaterThan(0.5);
  });

  it('fits an all-negative population as a constant below one half', () => {
    // The mirror of the all-positive case: no positive label means base rate 0,
    // so the constant intercept is the logit of the clamped near-zero rate.
    const model = fitPlatt([
      { score: 0.2, label: false },
      { score: 0.4, label: false },
      { score: 0.6, label: false },
    ]);
    expect(model.a).toBeCloseTo(0, 6);
    expect(applyPlatt(model, 0.5)).toBeLessThan(0.5);
    expect(model.converged).toBe(true);
  });

  it('converges at the slope upper bound when regularization is disabled', () => {
    // With l2=0 on perfectly separable data the slope optimum is +infinity, so
    // Newton drives a to the 30 clamp. The KKT test at that upper bound must
    // recognise the outward gradient as converged rather than iterating forever.
    const model = fitPlatt(separable(), { l2: 0 });
    expect(model.a).toBeLessThanOrEqual(30);
    expect(model.a).toBeGreaterThan(10);
    expect(model.converged).toBe(true);
  });

  it('stops with finite parameters when the Hessian is singular (l2=0, identical scores)', () => {
    // With l2=0 and every score identical, the Hessian determinant is zero
    // (Cauchy-Schwarz equality), so the Newton step divides by zero. The guard
    // must break with FINITE parameters and report non-convergence rather than
    // emitting NaN that would later make every retrieval decision abstain.
    const model = fitPlatt(
      [
        { score: 0.5, label: true },
        { score: 0.5, label: false },
      ],
      { l2: 0 },
    );
    expect(Number.isFinite(model.a)).toBe(true);
    expect(Number.isFinite(model.b)).toBe(true);
    expect(Number.isFinite(applyPlatt(model, 0.5))).toBe(true);
    expect(model.converged).toBe(false);
  });

  it('refuses an empty sample set', () => {
    expect(() => fitPlatt([])).toThrow(/non-empty/);
  });

  it('refuses scores outside [0, 1]', () => {
    expect(() => fitPlatt([{ score: 1.5, label: true }])).toThrow(/score/);
    expect(() => fitPlatt([{ score: -0.1, label: false }])).toThrow(/score/);
  });

  it('refuses non-finite scores', () => {
    expect(() => fitPlatt([{ score: Number.NaN, label: true }])).toThrow(/score/);
    expect(() => fitPlatt([{ score: Number.POSITIVE_INFINITY, label: false }])).toThrow(/score/);
  });

  it('refuses a non-boolean label rather than coercing it', () => {
    expect(() => fitPlatt([{ score: 0.5, label: 1 } as unknown as CalibrationSample])).toThrow(
      /label/,
    );
  });

  it('uses a finite gradient fallback when the Hessian is degenerate', () => {
    // Two contradictory labels at saturated scores give p*(1-p) near zero, so
    // the Hessian determinant underflows and Newton must fall back to a gradient
    // step instead of dividing by ~0 and producing an infinite parameter.
    const model = fitPlatt([
      { score: 0, label: true },
      { score: 1, label: false },
    ]);
    expect(Number.isFinite(model.a)).toBe(true);
    expect(Number.isFinite(model.b)).toBe(true);
    expect(model.a).toBeGreaterThanOrEqual(0);
    expect(model.a).toBeLessThanOrEqual(30);
  });

  it('refuses a sample with no labels of both classes when strict mode is requested', () => {
    expect(() =>
      fitPlatt(
        [
          { score: 0.2, label: true },
          { score: 0.4, label: true },
        ],
        { requireBothClasses: true },
      ),
    ).toThrow(/both classes/);
  });

  it('does not saturate the intercept when the MLE slope is clamped to zero (anti-monotonic evidence)', () => {
    // A higher score that was LESS often useful is anti-monotonic: the likelihood's
    // slope optimum is negative, but a is constrained non-negative, so a=0 is the
    // constrained MLE and b should sit at the base-rate logit (0.5 -> b ~ 0).
    // The old Newton step updated b with the full 2x2 cross term that assumed a
    // reached its negative unconstrained value, driving b to the -30 clamp and
    // mapping every score to ~0 (a confidently-wrong constant calibrator).
    const model = fitPlatt([
      { score: 0.7, label: false },
      { score: 0.6, label: true },
    ]);
    expect(model.a).toBeCloseTo(0, 6);
    expect(model.b).toBeCloseTo(0, 1); // base rate 1/2 => logit(0.5) = 0
    expect(applyPlatt(model, 0.65)).toBeCloseTo(0.5, 1);
  });

  it('converges on anti-monotonic evidence instead of reporting a non-converged extreme', () => {
    // At a=0 with a negative gradient in a, the KKT condition is satisfied: moving
    // a into the feasible (positive) region would only worsen the likelihood. That
    // is a converged constrained optimum, not the non-convergence + saturation the
    // unconstrained Newton loop reports.
    const model = fitPlatt([
      { score: 0.7, label: false },
      { score: 0.6, label: true },
    ]);
    expect(model.converged).toBe(true);
  });

  it('is invariant to maxIterations on anti-monotonic evidence', () => {
    // A correct fit converges to the same constrained MLE regardless of the step
    // budget. The bug made maxIterations=1 yield b=+12.7 (retrieve everything)
    // while 5000 yielded b=-30 (abstain from everything) on identical data.
    const samples: CalibrationSample[] = [
      { score: 0.7, label: false },
      { score: 0.6, label: true },
    ];
    const one = fitPlatt(samples, { maxIterations: 1 });
    const many = fitPlatt(samples, { maxIterations: 5000 });
    expect(one.b).toBeCloseTo(many.b, 0);
    expect(applyPlatt(one, 0.65)).toBeCloseTo(applyPlatt(many, 0.65), 1);
  });
});

describe('abstention calibration (issue #1 gap 3)', () => {
  it('fits a calibrator that turns a fixed threshold into a host-adaptive decision', () => {
    const calibrator = fitAbstentionCalibrator(separable());
    // The uncalibrated best score 0.3 would be retrieved at threshold 0.25, but its
    // calibrated probability is far lower, so the calibrated decision abstains.
    expect(calibrator(0.3)).toBeLessThan(0.25);
    expect(calibrator(0.9)).toBeGreaterThan(0.75);
  });

  it('decides retrieval on the calibrated probability, not the raw utility', () => {
    const memory = createMemory({ content: 'x', confidence: 0.3, sourceTrust: 1 });
    const calibrator = fitAbstentionCalibrator(separable());
    const decision = decideRetrievalCalibrated([memory], defaultValueFunction, calibrator, 0.25);
    expect(decision.retrieve).toBe(false);
    expect(decision.calibratedProbability).toBeLessThan(0.25);
    expect(decision.rawConfidence).toBeGreaterThan(0);
  });

  it('retrieves when the calibrated probability clears the threshold', () => {
    const memory = createMemory({ content: 'x', confidence: 0.9, sourceTrust: 1 });
    const calibrator = fitAbstentionCalibrator(separable());
    const decision = decideRetrievalCalibrated([memory], defaultValueFunction, calibrator, 0.5);
    expect(decision.retrieve).toBe(true);
    expect(decision.calibratedProbability).toBeGreaterThanOrEqual(0.5);
  });

  it('abstains on an empty candidate set with zero confidence', () => {
    const calibrator = fitAbstentionCalibrator(separable());
    const decision = decideRetrievalCalibrated([], defaultValueFunction, calibrator, 0.5);
    expect(decision.retrieve).toBe(false);
    expect(decision.rawConfidence).toBe(0);
    // With no evidence there is no score to calibrate: report probability 0
    // and a distinct reason rather than sigmoid(0), which would misrepresent
    // "no candidate" as a real (and possibly high-base-rate) prediction.
    expect(decision.calibratedProbability).toBe(0);
    // Narrow the discriminated union: reaching the retrieve branch is itself a
    // failure, and it gives TypeScript access to the reason field.
    if (decision.retrieve) throw new Error('empty candidates must not retrieve');
    expect(decision.reason).toBe('no-candidates');
  });

  it('abstains on empty candidates even when the host base rate is high (no evidence, no retrieval)', () => {
    // A host whose post-hoc feedback is overwhelmingly helpful fits a high
    // intercept, so calibrator(0) clears 0.5. Without an explicit empty-candidate
    // guard, an empty context would then be reported as retrievable -- the very
    // "confident with no evidence" failure abstention exists to prevent. The
    // base decideRetrieval always abstains here (best 0 < threshold); the
    // calibrated variant must preserve that invariant for every calibrator.
    const highBaseRate = fitAbstentionCalibrator([
      { score: 0.4, label: true },
      { score: 0.6, label: true },
      { score: 0.8, label: true },
    ]);
    expect(highBaseRate(0)).toBeGreaterThan(0.5); // precondition: it *would* retrieve
    const decision = decideRetrievalCalibrated([], defaultValueFunction, highBaseRate, 0.5);
    expect(decision.retrieve).toBe(false);
    expect(decision.rawConfidence).toBe(0);
    if (decision.retrieve) throw new Error('no evidence must never retrieve');
    expect(decision.reason).toBe('no-candidates');
  });

  it('exposes the fitted parameters for auditing, not just the calibrator', () => {
    const model = fitAbstentionModel(separable());
    expect(model.a).toBeGreaterThan(0);
    expect(model.samples).toBe(6);
  });

  it('propagates calibration input validation to the fitter', () => {
    expect(() => fitAbstentionCalibrator([{ score: 2, label: true }])).toThrow(/score/);
  });
});
