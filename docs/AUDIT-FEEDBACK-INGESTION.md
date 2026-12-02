# Audit: downstream feedback ingestion (issue #1, gap 1)

This document records the implementation of the first gap in issue #1's
`feedback -> credit -> calibration` chain. It is an external, English-facing
design note; the Chinese product/tracking narrative lives in `cortex-docs`.

## The gap, verified against the tree before writing code

`ARCHITECTURE.md` lists the memory-learning loop as partially unimplemented. A
read-only scan of `packages/**` confirmed that gap 1 was real: there was no
`FeedbackEvent`, `CreditEvent`, `Correction` or `Edit` type anywhere. The triage
queue (`triage/card.ts`, `proposer.ts`, `release.ts`) curates writes at admission
time — a human yes/no before a claim is stored — but nothing carried a
*post-hoc* signal from the task that consumed a memory back to the store. The
layer could write, supersede and erase; it could not be told "this item helped"
or "this item misled". Without such an event, gap 2 (credit assignment) has no
input and gap 3 (abstention calibration) has no labels to fit on.

## What was implemented

A new module `packages/cortex-core/src/feedback/ingest.ts` supplies the
append-only event that starts the chain:

- **`FeedbackEvent`** — an immutable post-hoc verdict with a stable idempotency
  key (`id`), the target `memoryId`, a closed `signal` union
  (`helpful | misled | neutral`), the `score` the reader actually saw, an
  optional `weight` in `[0, 1]`, an injected epoch-millisecond `at`, and an
  optional `taskId` for provenance.
- **`FeedbackLedger`** — validates at the boundary and stores append-only.
  `append` throws with the offending field named; `tryAppend` is the
  untrusted-stream form, returning a typed reason and bumping a census instead
  of throwing. `byId`, `byMemory` and `events` return frozen records or
  defensive snapshots so a caller cannot rewrite an append-only verdict.
- **`aggregateCredit`** — signed weighted credit per memory (helpful adds,
  misled subtracts, neutral is inert): the input gap 2 needs.
- **`feedbackToCalibrationSamples`** and **`fitFeedbackCalibrator`** — project
  helpful/misled into labelled `(score, label)` samples and fit the gap 3
  calibrator directly. This connects the two ends of the issue's chain today,
  before full TD(lambda) credit assignment exists.

## The defect class the tests target

The design deliberately attacks two "looks fine, corrupts silently" failures:

1. **A NaN or out-of-range `weight`/`score` admitted at the door.** Left
   unvalidated, a NaN weight becomes a NaN credit for that memory and stays NaN
   through every later value update; a score outside `[0, 1]` poisons the
   calibration sample. This is the same boundary-validation discipline as
   `AUDIT-REGRADE-NUMERIC-GUARDS`, `AUDIT-HARNESS-NUMERIC-FLAGS` and
   `AUDIT-SPEND-BUDGET-NAN-GUARD`.
2. **A duplicate delivery overwriting the first verdict.** In a naive
   `Map.set` ledger, a retried event with the same id silently replaces the
   original signal. The ledger refuses the duplicate so the first verdict is
   immutable.

## Strict TDD: RED -> GREEN -> two reverse mutations

- **RED**: the test file imported `feedback/ingest.js` before it existed; the
  suite failed to import (no module).
- **GREEN**: 31 tests pass. Coverage on `ingest.ts` is **100 / 100 / 100 / 100**
  (statements / branches / functions / lines), each dimension well above the
  95% floor.
- **Reverse mutation 1**: replacing the weight-validity predicate with `if
  (false)` failed exactly the five bad-weight cases (NaN, ±Infinity, below 0,
  above 0) — evidence the validation tests are real rather than decorative.
- **Reverse mutation 2**: removing the duplicate-id guard failed exactly the two
  duplicate cases (append throws; `tryAppend` reports `duplicate` and counts it).
  Restored to GREEN after each mutation.

While reaching full branch coverage, one unreachable `String(error)` fallback
was removed rather than annotated: `append` only throws `Error` instances, so
the branch was dead code. This follows the repository's de-gamification rule —
earn coverage with real tests, do not paper over dead branches.

## Debt accounting, honestly

The eight host-facing names are exported from the barrel so a distributed user
can reach them (the capability is real, not harness-only). They have no
in-repo production caller yet because the credit-assignment consumer (gap 2)
is not implemented; they are recorded in `tools/export-census-baseline.json`
under a new `feedback-ingestion-api` group with that reason rather than given a
fake caller to make the census green.

The bridge paid off two pre-existing debt entries: `fitFeedbackCalibrator`
calls `fitAbstentionCalibrator` and returns its `Calibrator` type, so those two
names now have a genuine in-repo caller and the `abstention-calibration-api`
group shrank from 5 to 3. The remaining three abstention names still await a
host's labelled set / non-default decision. Net baseline movement: 507 to 513
known orphans (+8 new, −2 paid off), all reasons recorded.

## What remains (why issue #1 stays open)

Gap 2 (TD(lambda) credit assignment / eligibility traces scoped to the read
window) is still absent. `aggregateCredit` is a simple signed sum — the seed a
real eligibility trace will replace — and `fitFeedbackCalibrator` fits directly
from the raw feedback labels. Issue #1 is therefore **kept open**: closing it
would misreport gap 2 as done. The next step is to implement the eligibility
trace over the read window and feed its attributed values into the calibrator,
which will also give feedback's remaining exports real callers and shrink this
group.

No published accuracy, cost or chart number moves. This is an additive
capability; nothing on an existing benchmark path changes behaviour.

## Root-cause fix: host-facing projections must validate untrusted events

A strict audit found a defence-in-depth gap. `FeedbackLedger.append` validates
every event at the door, but `aggregateCredit` and
`feedbackToCalibrationSamples` are barrel-exported pure functions that accept a
public `FeedbackEvent[]` directly. A host can construct such an array by JSON
deserialisation without ever passing through the ledger; TypeScript cannot
exclude NaN at runtime. An unvalidated NaN weight then becomes a NaN credit that
sticks through every later value update — the exact failure this module's
defect-class section names as the thing to prevent, and one already guarded in
gap 2's `feedbackDelta`. An unknown signal was silently treated as `neutral`,
mislabelling a bad verdict as "no opinion".

Fix: a shared `validateProjectionEvent` now runs at the top of both projection
loops, applying the same field checks as `normalise` (id, memoryId, signal,
score, weight, at) and throwing with the offending field named. The two
projections now agree with the ledger and with gap 2, so a host cannot bypass
validation by calling a projection directly.

Verification (strict TDD): six RED tests failed before the fix (`expected
[Function] to throw`) — four on `aggregateCredit` (NaN weight, out-of-range
weight, unknown signal, out-of-range score) and two on
`feedbackToCalibrationSamples` (NaN score, unknown signal). After the fix 37
tests pass; `ingest.ts` is 98.78/98.57/100/98.71 (each dimension above the 95%
gate). Two reverse mutations — removing the guard from each projection — fail
exactly 4 and 2 tests respectively; GREEN restored after each. The fix is
additive: no baseline accuracy, cost or chart figure moved; cost ¥0.

## Documentation consistency: Newton iteration budget

While auditing the calibration fit, a doc/code mismatch was found in
`math/platt.ts`: `FitOptions.maxIterations` documented "default 100" while the
implementation has always used `?? 5000`. The comment was corrected to 5000 to
match the behaviour (pure comment change, no runtime effect). It matters because
a host reading the type comment would plan its convergence budget against the
wrong number; the fit's `converged` flag remains the honest signal of whether
the budget was enough.
