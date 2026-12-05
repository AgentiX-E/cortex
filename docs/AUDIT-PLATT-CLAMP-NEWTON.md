# Audit: Platt fit saturates the intercept when the slope is clamped

## Verdict

A real, reproduced defect in `packages/cortex-core/src/math/platt.ts`: with
anti-monotonic labels (a higher score that was *less* often useful), the Newton
step updated the intercept `b` using the full 2×2 Hessian cross term that assumed
the slope `a` reached its negative unconstrained optimum. But `a` is constrained
to `a ≥ 0` and clamped to 0. The stale cross term drove `b` to the ±30 saturation
clamp, producing a **confidently-wrong constant calibrator** (every score mapped
to ≈0 or ≈1). Because this calibrator is exactly what `decideRetrievalCalibrated`
consumes — and what `CortexMemory.calibratedRetrieval` wired into the machine
abstention point — the defect could make an opting-in host abstain from every
question (or retrieve from every one) after fitting on ordinary mixed feedback.

Fixed with an active-set Newton step plus a KKT-aware convergence test. Strict
TDD: RED → GREEN → three reverse mutations, each killing exactly its target
assertions. No benchmark number moved; the default (non-calibrated) path is
unchanged.

## Evidence (before the fix)

Compiled `dist/math/platt.js`, labels where the higher score was the worse
outcome:

| samples | a | b | converged | p(0.65) |
| --- | ---: | ---: | --- | ---: |
| `{0.7:false, 0.6:true}` | 0 | **−30** | false | **≈0** |
| `maxIterations=1`, same | 0 | **+12.74** | false | ≈1 |
| `maxIterations=5000`, same | 0 | **−30** | false | ≈0 |
| `{0.1:true ×2, 0.6:false, 0.5:false}` | 30 | **+30** | false | ≈1 |

Two independent failures are visible:

1. **Wrong value.** The constrained MLE for a 50/50 base rate is `a=0, b=0`,
   so `p ≈ 0.5`. The fit returned `b=−30`, `p ≈ 0`.
2. **Budget dependence.** Identical data gave `b=+12.74` at one iteration and
   `b=−30` at five thousand — opposite decisions from an arbitrary step budget.

A sweep of 175 random mixed-label sets had 89 non-converged fits, confirming
this is systematic, not a single pathological sample.

## Root cause

The likelihood's unconstrained slope optimum is negative for anti-monotonic
evidence. `a` is clamped to 0 to preserve monotonicity, but the intercept step

```
nextB = b - (hAA*gradB - hAB*gradA) / det
```

still contains the cross term `hAB*gradA`, derived under the assumption that
`a` moves to `rawA` (a negative value). Since `a` is pinned at 0 instead, `b`
takes a step that overshoots in the wrong direction, hits the −30 clamp, and the
gradient never falls below tolerance — so the loop reports `converged:false`
and returns the saturated intercept. Separately, the convergence test looked
only at `|grad| < tolerance`: at the `a=0` boundary a negative `gradA` is a
*satisfied* KKT condition (moving into the feasible positive region would
worsen the likelihood), but the test treated it as perpetual non-convergence.

## Fix

Two coupled changes in the Newton loop:

1. **Active-set intercept step.** When `rawA` is clamped, re-solve `b` as a
   1-D Newton step with `a` held at the boundary value — no `hAB` cross term:

   ```
   fixedGradB = -l2*b + Σ[(y_i - sigmoid(nextA*s_i + b))]
   fixedHBB   = -l2 - Σ[p_i(1-p_i)]   evaluated at nextA
   nextB      = b - fixedGradB / fixedHBB
   ```

   This converges `b` to the base-rate logit that the constrained optimum has.

2. **KKT-aware convergence.** A component at a box bound with a gradient
   pointing outward is satisfied: `a ≤ 0 && gradA ≤ 0`, `a ≥ 30 && gradA ≥ 0`
   count as converged alongside `|grad| < tol`. The intercept needs no bound
   test: with both classes present its optimum is the base-rate logit (bounded
   inside ±13.8), and a single class takes the constant-calibrator path — the
   symmetric `b` bound tests and a redundant `isFinite(nextB)` guard were dead
   code and were removed rather than covered with contrived fixtures.

After the fix, anti-monotonic evidence gives `a=0, b=0, p=0.5, converged=true`
on every iteration budget from 1 to 5000; separable evidence still converges
(`a≈16.3`); single-class and contradictory-label cases remain finite and in
range.

## Tests

Six RED tests added to `platt-calibration.test.ts`:

- intercept does not saturate under a clamped slope (`b≈0`, `p≈0.5`);
- anti-monotonic evidence reports `converged=true` (KKT at the lower bound);
- fit is invariant to `maxIterations` on identical data;
- all-negative population fits a constant below one half (mirror of all-positive);
- `l2=0` separable data converges at the `a=30` upper bound (KKT at the upper bound);
- singular Hessian (`l2=0`, identical scores) breaks with finite, non-converged parameters.

Reverse mutations (restored after each, verified to kill only the intended
assertions):

| mutation | tests killed |
| --- | --- |
| drop KKT convergence (`aDone = |grad|<tol`) | both `converges` tests (2) |
| drop active-set branch (always `rawB`) | saturate + both converges + invariant (4) |
| allow negative slope (`a ∈ [-30,30]`) | saturate + existing finite-fallback (2) |

All 25 tests pass after restore; 19 pre-existing tests never regressed. `platt.ts`
now measures **100%** on all four coverage dimensions — the two unreachable
defensive branches were removed rather than covered with mock fixtures.

## Scope and cost

Zero runner, zero model, zero embedding calls. Only `math/platt.ts` and its
test changed. The default retrieval path (no `calibratedRetrieval`) is byte
unchanged — this hardens an opt-in capability, not a shipped benchmark arm.
No PR/alert opened or closed; no credential committed.
