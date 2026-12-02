# Abstention calibration: closing gap 3 of the memory-learning loop

## Summary

Issue #1 records three source-verified gaps in the memory-learning loop, in the order
feedback → credit → calibration. This change implements the third one and corrects a
documentation claim that had no implementation behind it.

`packages/cortex-core/src/value/value.ts`'s `decideRetrieval` documented its threshold as
"calibrated" while doing this:

```ts
return confidence >= threshold
  ? { retrieve: true, confidence }
  : { retrieve: false, confidence, reason: 'below-threshold' };
```

`threshold` is a caller-supplied constant applied to a raw utility. A fixed boundary cannot
adapt to a host whose usefulness base rate differs from the one the constant was chosen on —
the exact failure the cost-aware memory literature reports (a correct value retrieved but
ignored a large fraction of the time). The docblock now says so plainly, and the missing
capability is supplied as an additive module.

## What was implemented

- **`math/platt.ts`** (module-private numerics): Platt sigmoid
  `p(f) = 1 / (1 + exp(A·f + B))`. A and B are fitted by Newton-Raphson maximising the
  penalised binomial log-likelihood; A is constrained non-negative so a better score can
  never map to a lower probability. The L2 penalty makes the Hessian strictly
  negative-definite (`det ≥ λ² > 0` by Cauchy-Schwarz), which is why the separable-data
  divergence of unregularised logistic regression cannot occur here. Inputs are validated:
  empty set, score outside `[0,1]`, non-finite score and non-boolean label are refused.
  A single-class population yields a constant calibrator (zero slope) rather than an
  unidentifiable fit.
- **`value/calibration.ts`** (host-facing API): `fitAbstentionCalibrator`,
  `fitAbstentionModel`, `decideRetrievalCalibrated`. The threshold is now a minimum
  *calibrated probability*, comparable across hosts. `decideRetrieval`'s signature is
  untouched, so no existing caller is forced to migrate.

Method verified against scikit-learn's sigmoid/Platt calibration (`p = 1/(1+exp(A·f+B))`,
A/B by maximum likelihood, monotonic, small-sample friendly).

## Test discipline

Strict TDD, real numeric data, no mocks. **RED** before implementation (module import
failure), then mathematical assertions: positive slope on separable data, convergence,
low scores mapped lower and high scores higher, reduced log-loss versus the raw score,
single-class degeneracy, empty/out-of-range/non-finite/non-boolean refusals, sigmoid
stability at `±1e6`, calibrated abstention vs raw retrieval, and parameter auditing.
**GREEN**: 18 tests pass. **Reverse mutation**: flipping the Newton sign from `-` to `+`
made five mathematical-correctness tests fail; the file was restored and re-verified.

Coverage on the two new files: `platt.ts` **98.14 / 95.12 / 100 / 100** and
`calibration.ts` **100 × 4** (statements / branches / functions / lines) — every dimension
≥ 95%. The five host-facing exports have no in-repo caller yet because the labelled
outcomes are gap 1's feedback stream; they are recorded in
`tools/export-census-baseline.json` under `abstention-calibration-api` with that reason,
rather than given a fake caller to make the census green.

## What remains (and why the issue stays open)

Gaps 1 and 2 are still absent from the tree: no `FeedbackEvent`/`CreditEvent` type and no
eligibility traces (`ARCHITECTURE.md:300`). Both need a real post-hoc outcome stream from a
consuming host — the repository ships no application that produces one. Issue #1 is
therefore **kept open**: closing it would misreport two of three gaps as done. The
calibrator is ready to consume the attributed values once gap 1 (feedback) and gap 2
(credit) exist; that wiring is the next step in the chain, not a reason to fabricate a
caller here.

No published accuracy, cost or chart number moves. This is an additive capability plus a
docblock correction; nothing on an existing benchmark path changes behaviour.

## Root-cause fix: empty candidates must abstain for every base rate

A strict audit found a real semantic defect in `decideRetrievalCalibrated`: with
an empty candidate list it let `best` stay 0 and passed that through the
calibrator. The base `decideRetrieval` always abstains in that case (0 < a
positive threshold), but a host whose post-hoc feedback is overwhelmingly
`helpful` fits a high intercept, so `calibrator(0)` can clear the threshold and
the calibrated variant would report `retrieve: true` on an empty context — the
exact confident-without-evidence failure that abstention exists to prevent. The
existing empty-candidate test used a balanced calibrator whose `calibrator(0)`
was below the threshold, so it passed and masked the defect.

Fix: an explicit empty-candidate guard now returns `retrieve: false`,
`rawConfidence: 0`, `calibratedProbability: 0` and a distinct reason
`'no-candidates'`. `CalibratedRetrievalDecision` is widened to carry that reason
(additive, no existing caller breaks). No score is calibrated when there is no
candidate, so reporting probability 0 is more honest than `sigmoid(0)`.

Verification (strict TDD): a RED test with a high-base-rate calibrator failed
(`expected true to be false`) before the fix. After the guard, 19 tests pass;
`calibration.ts` is 100/100/100/100 and `platt.ts` 98.14/95.12/100/100 (each
dimension above the 95% gate). Two reverse mutations — removing the guard and
reverting the reason — each fail exactly the two empty-candidate tests; GREEN
restored after each. The fix is additive: no published accuracy, cost or chart
figure moved, and the default answer path is unchanged; cost ¥0.
