# Audit: Gate 2 is structurally unreachable on clean data

**Date:** 2026-12-06
**Status:** Measured finding; recorded against the frozen PREREG criteria. No criterion moved.

## Conclusion

Issue #1's effect experiment cannot be authorized, and — more strongly — its
gate 2 (decision point) is **structurally unreachable** on the archived, clean
data, even after the harness wiring shipped in §236.117. This is not an
engineering gap that more wiring closes. It is a property of the data: no
zero-cost read-time signal predicts adoption, so the abstention calibrator
degenerates to a constant, and no retrieval threshold can decline only the
questions that should be declined.

The correct action is therefore to keep the experiment on the shelf and spend
nothing on a paid dispatch (¥3.57) or on further harness loop wiring. The
missing prerequisite is a *predictive, non-circular read-time signal*, which
does not exist in the current artifacts.

## Evidence chain

All numbers come from the real 467/500 archived report
(`art45989342121/longmemeval-s-report/benchmark-cortex-memory-ablation-report.json`),
121 questions with `featureRetrievedContexts`, using the product's own
functions via `dist` (not reimplementations):

| Fact | Value |
| --- | --- |
| Archived `abstentionReasons` | `{empty:0, threshold:0, llm:1, answered:241}` — retrieval gate never declined |
| Archived arm config | `confidenceSignal:'none'`, `sourceTrust:0.5` → every turn's utility is identical |
| Held-out split (FNV-1a `questionId` parity) | fit 45:8 helpful:misled, measure 56:12, disjoint, both fittable |
| Read-time signal AUC vs adoption | length 0.469, keyword-overlap 0.525, mean-overlap 0.519, retrieval-rank 0.495 — all chance |
| Calibrator on measure half | maps every utility to constant `0.8490` (`measureDistinct=1`) |
| Threshold scan in (0, 0.5] | `T<0.849` → 0 declines (gate 2 closed); `T>0.849` → all 58 correct declined (E3 loses 58 ≫ 2) |
| Verdict | `unreachable`, reason `calibrator-constant` |

### Why the calibrator is constant

`fitAbstentionCalibrator` fits a Platt model with `score = read-time utility`
and `label = adoption`. With `confidenceFromLength` as the signal, the utility
is `min(1, len/2000) × 0.5` — essentially uncorrelated with whether the answer
actually used the displayed evidence. The maximum-likelihood slope collapses to
zero and the model returns the base rate (≈0.849, the fit-half helpful rate).
This is *correct* Platt behaviour, not a bug: a calibrator must not invent a
boundary the data does not support. §236.105 already fixed the opposite failure
(slope clamped to zero with intercept saturating) — this case is the honest
constant, not that defect.

### The counterfactual proves the probe discriminates

`--signal perfect` replaces the read-time signal with adoption itself. The
calibrator then separates perfectly (AUC 1.0, `measureDistinct=2`) — so the
tool is not hardcoded to report "unreachable". But E3 is *still* unsatisfiable:
11 of 12 low-adoption measure questions are **correct-but-not-adopted**, so any
cut that declines them destroys 11 right answers (E3 allows ≤2). Gate 2 and E3
are jointly unreachable even with an oracle signal.

### The forbidden path

Keyword overlap AUC against the evaluator's `correct` is 0.617 — the only
signal with any power — but `correct` is exactly what PREREG §2.1 forbids as
feedback. Fitting on `correct` and re-measuring accuracy on the same answers is
circular. Using it would manufacture a positive delta that cannot generalize.

## What this closes

- **P1 (harness inject loop + feed held-out feedback):** reclassified from
  "pending ¥0 engineering" to "measured, unreachable — do not build". Wiring a
  loop whose calibrator is provably constant cannot open gate 2.
- **P2 (pay ¥3.57 paired effect experiment):** not payable. Both §1's gate rule
  and this probe refuse dispatch.
- **Issue #1:** stays open; the reason is now specific and evidence-backed, not
  "not enough wiring".

## What would reopen it

A read-time signal that (a) is computable from what the machine sees at read
time, (b) has predictive power for adoption above chance on held-out data, and
(c) does not encode `correct`. None of the four zero-cost candidates qualifies.
A qualified signal must be proposed and pre-registered before any result is
read. Until then the design stays on the shelf.

## Test evidence

`tools/__tests__/test_learning_reachability.py`: 14 tests, all green. The
suite builds a deterministic in-repo artifact (adoption planted independently
of turn length), so CI verifies the probe's algorithm without depending on a
gitignored 31 MB runner artifact — the local-pass/CI-fail class of defect recorded
in §236.112. The concrete numbers from the real 121-question artifact are
recorded above and in PREREG §2.5; the tests verify the algorithm that produced
them. Three load-bearing reverse mutations were injected one at a time and each
was precisely caught: hardcoded `verdict='reachable'` (3 tests fail), fitting on
all rows instead of the fit half (the fit-sample-count test fails), and inverting
the E3 correct-check (the perfect-signal E3 test fails). A fourth mutation
(threshold ceiling 0.5→1.0) did not fail any test, correctly showing that the
ceiling is not a load-bearing parameter here. The probe is a pure, offline,
zero-cost instrument: no runner, no model, no network.
