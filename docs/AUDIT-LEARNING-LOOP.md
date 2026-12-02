# Audit: product-side learning loop (issue #1, feedback to credit to calibration)

This document records the composition step that makes issue #1's three gaps a
product capability rather than three isolated algorithms. It is an external,
English-facing design note; the Chinese product and tracking narrative lives in
`cortex-docs`.

## The gap after gaps 1, 2 and 3

`feedback/ingest.ts` (gap 1), `credit/eligibility.ts` (gap 2) and
`value/calibration.ts` (gap 3) each implement one link of the chain, but all
three are pure: none holds state across questions, so none has a production
caller, and the capability ledger correctly reported them as debt. A host that
wanted to use the chain had to wire the three modules together itself, and there
was no place in the shipped object to hand a verdict back to. Note 16 of the
working agreement requires that an evaluation-proven capability be reachable in
the product and usable by a distributed caller; this increment closes that.

## What was implemented

A new product module `packages/cortex-memory/src/learning-loop.ts` supplies
`MemoryLearningLoop`, which owns the small amount of state the pure gaps cannot:

- **read windows** registered by `observeRead(id, reads)` — idempotent by `id`,
  with a defensive snapshot returned by `readWindow`;
- **verdicts** ingested by `recordFeedback(event)` through gap 1's validated
  `FeedbackLedger`;
- **settled ids**, so `settle(store)` is idempotent, and a verdict is attributed
  exactly once.

Attribution in `settle` uses gap 2 end to end: the most recent window whose
latest read is at or before the verdict and that actually read the target memory
is selected (time order, never arrival order), an eligibility trace is built,
the reward-prediction-error delta is multiplied across it, and clamped credit is
written into a caller-owned `Map<string, MemoryValue>` through `applyCredit`.
`calibrator()` fits gap 3's abstention calibrator from labelled verdicts and
returns `undefined` when no label exists — no fabricated boundary. `census()`
reports windows, feedback counts, settled verdicts and usable labels.

The loop is injected through `CortexMemoryOptions.learning` and returned by
`CortexMemory.learning()`. Absent, every answer path is byte-identical to every
published artifact; the getter is what makes the capability reachable from the
product entry without spending a token by default.

## Defects guarded in the composition layer

A pure function cannot see an orchestration bug, so these are tested here:

1. **double settlement** — settling twice would apply the same credit twice and
   drift a value; the settled-id set makes it idempotent (a reverse mutation
   removing the guard fails the idempotency test).
2. **temporal inversion** — a verdict stamped before a read window must not
   retroactively capture a window observed later; only windows ending at or
   before the verdict time are eligible (a reverse mutation removing the guard
   fails the temporal test).
3. **wrong-subject attribution** — the chosen window must actually contain the
   verdict's memory, so a verdict about m1 cannot consume credit from a window
   that read only m2.
4. **honest calibration** — with no helpful/misled verdict there is no
   calibrator to hand back; `calibrator()` returns `undefined` rather than a
   constant that would pretend to be fitted.

## Verification

`learning-loop.test.ts` was written first (RED: import failure), implemented
(GREEN: 21 tests), and checked by two reverse mutations (idempotency guard and
temporal guard), GREEN restored after each. Coverage of `learning-loop.ts` is
**100 / 97.5 / 100 / 100** on statements / branches / functions / lines, above
the 95% gate on each dimension. `learning-reach.test.ts` adds 3 product-reach
tests: no loop means no behaviour change, an injected loop is the same instance
the host holds, and credit settled through the reached loop lands in the host's
value store. No mocks: the LLM collaborator is a hand-written deterministic
object.

## Ledger consequences, recorded honestly

- **Product capability ledger**: a 29th row `post-hoc learning loop` is declared
  `product`, and the ledger now reports 29 capabilities / 20 product / 0 blocked
  / 0 gap. This is a real maturity increase, not a relabel.
- **Export census**: `MemoryLearningLoop` itself has a caller (the getter), so
  it is not debt. Four host-facing types (`LearningOptions`, `ReadWindow`,
  `SettlementReport`, `LearningCensus`) are exported from the barrel for a
  distributed host and recorded in a new `learning-loop-api` group.
- Wiring the loop to the pure gaps paid real debt elsewhere: the feedback group
  shrank 7 to 3 and the eligibility group 12 to 7, because the loop calls
  `FeedbackLedger`, `feedbackToCalibrationSamples`, `eligibilityTrace`,
  `feedbackDelta`, `assignCredit` and `applyCredit` in production. Net ledger
  change 524 to 519 known orphans plus the four newly recorded host types.

## Scope and cost

This is additive: no published accuracy, cost or comparison-chart figure moved,
and the default path still emits the same prompt bytes. The loop makes no LLM or
embedding call — all arithmetic is on values the host holds — so the iteration
costs ¥0. Product maturity and SOTA standing are reported separately in the
execution tracking report.

## Root-cause fix: arrival order must not destroy time-valid attribution

A strict audit found a real orchestration defect in `settle()`: a verdict with
no eligible read window was marked permanently settled on that call. The
temporal-inversion guard that actually matters already lives in
`#eligibleWindow` (`window.latestAt > event.at` is refused). Marking the verdict
settled here confused **arrival order with time order**, contradicting the
"time order, not arrival order" discipline established for the gap-2 trace.

Consequence: a host that reports a verdict before its read window is flushed
(async delivery, batched window writes) would have that verdict's credit
**silently and permanently dropped** — even when a later-registered window is
time-valid (`latestAt <= verdict.at`). The value function would never learn from
that feedback, and `census().settled` would count it as done.

Fix: an unattributable verdict is now left pending, not consumed. It is retried
on the next `settle()`, so a time-valid window registered later is attributed;
a genuinely future window is still refused by `#eligibleWindow`, so keeping the
verdict pending cannot retroactively capture it.

Verification (strict TDD): two RED tests were written first — (1) a verdict
whose valid window is registered after it must be attributed on a later settle;
(2) a pending verdict must still never capture a future window. GREEN restored
both (23 tests in `learning-loop.test.ts`, 100/97.5/100/100 coverage on the
file). Two reverse mutations confirmed guard strength: re-inserting the
permanent `settled.add` fails exactly the two new tests; deleting the temporal
guard fails exactly the temporal tests. GREEN restored after each. The fix is
additive: default path, prompt bytes and every published accuracy/cost/chart
figure are unchanged; cost ¥0.
