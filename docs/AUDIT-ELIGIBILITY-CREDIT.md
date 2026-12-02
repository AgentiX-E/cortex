# Audit: delayed credit assignment via eligibility traces (issue #1, gap 2)

This document records the implementation of the second gap in issue #1's
`feedback -> credit -> calibration` chain. It is an external, English-facing
design note; the Chinese product and tracking narrative lives in `cortex-docs`.

## The gap, verified against the tree before writing code

`ARCHITECTURE.md` line 300 listed TD(λ) credit assignment as **Not implemented**
with the note "No eligibility traces exist in the codebase". Issue #1 states the
consequence precisely: even once a feedback signal exists, there is no mechanism
to assign a delayed outcome to the specific memory items that were read in the
window which produced it, so the value function stays
`confidence x sourceTrust x recency` — a fixed prior, never updated by
experience. A read-only scan confirmed no eligibility, trace or credit-assignment
code existed outside unrelated `AgentTrace` instrumentation. This is not feature
polish: it is the attribution step the whole learning loop is missing, and the
2026 papers cited in issue #1 (FGSE, "Useful Memories Become Faulty") give the
empirical reason — without measured credit, a store keeps updating on a schedule
instead of on utility and eventually degrades below its no-memory baseline.

## What was implemented

A new module `packages/cortex-core/src/credit/eligibility.ts` supplies a pure,
side-effect-free attribution pipeline:

- **`ReadEvent`** — one memory's participation in a read window, with an
  injected epoch-millisecond `at` (never a `Date.now()` read) and the utility
  `score` the reader actually saw.
- **`eligibilityTrace`** — processes the window in time order (a stable sort on
  `at`, tie-broken by arrival) and marks how strongly each memory participated.
  At each access every existing trace decays by `gamma * lambda`; the accessed
  memory is then set to 1 (`replace`, default) or has 1 added (`accumulate`,
  opt-in). A defensive `Map` is returned.
- **`feedbackDelta`** — scores a verdict as a reward prediction error:
  `(observed outcome - score seen by the reader) x weight`, where helpful is
  outcome 1, misled is 0, and neutral is the predicted score itself (no
  surprise). It consumes gap 1's `FeedbackEvent` directly.
- **`assignCredit`** — multiplies the delta across the trace and clamps each
  credit to a symmetric bound, refusing a non-finite delta, a bad clamp, or a
  corrupted (NaN / negative) eligibility.
- **`applyCredit`** — writes credit into a caller-owned `Map<string, MemoryValue>`.
  It validates the whole batch before any write (so a NaN cannot leave the store
  half-corrupted), clamps values to `MemoryValue`'s `[0, 1]` contract, counts
  applied / clamped / skipped, and skips ids no longer in the store.
- **`attributedCalibrationSamples` / `fitAttributedCalibrator`** — project
  attributed credit into labelled samples (positive = useful, negative =
  harmful, zero = dropped) and fit gap 3's `fitAbstentionCalibrator`, closing the
  `feedback -> credit -> calibration` chain in code today.

## Defects guarded at the boundary

Three "looks fine, corrupts silently" failures are refused rather than assumed:

1. **Arrival order misattribution** — processing reads as delivered, rather than
   in time order, assigns the trace to the wrong items when events arrive out of
   order. Reads are stably sorted by the injected clock; a reverse-mutation that
   removes the sort fails exactly the ordering tests.
2. **Accumulation amplification** — an accumulating trace lets a frequently-read
   item exceed eligibility 1, so one verdict is amplified over the item that
   actually caused the outcome. `replace` is the default and accumulation is
   explicit; a test asserts `accumulate` can exceed 1 while `replace` cannot.
3. **Sticky NaN / out-of-range value** — a NaN delta or credit would stick in
   `MemoryValue.value` through every later update, and an unclamped credit would
   break its `[0, 1]` scale. Deltas and credits are validated as finite, credits
   are clamped, and values are clamped on write. Reverse-mutations that drop the
   clamp or the sort each fail a dedicated test.

`lambda`, `gamma`, `mode`, `at`, `score`, `weight` and `memoryId` are all
validated at the door with the offending field named, matching the discipline of
gap 1 and §236.70-73.

## Verification (strict TDD)

`eligibility-credit.test.ts` was written first and failed to import (RED),
then implemented (GREEN: 38 passing tests), then verified by two reverse
mutations: removing the time sort failed exactly one ordering test, and removing
the credit clamp failed exactly one clamp test; GREEN was restored after each.
The module measures **100 / 100 / 100 / 100** on statements / branches /
functions / lines, above the 95% gate on every dimension. No mocks are used.

## Export census: recorded debt, honest caller accounting

Twelve host-facing names are exported from the barrel so a distributed user can
reach the capability, but no shipped consumer wires a read window into the trace
yet, so they are recorded in a dedicated `eligibility-credit-api` group rather
than given a synthetic caller. The bridge pays one real debt item off: gap 2's
`feedbackDelta` imports `FeedbackEvent`, giving it an in-repo caller outside the
feedback module and shrinking `feedback-ingestion-api` from 8 to 7. Net change is
512 -> 524 known orphans (+12 added, -1 paid off), all reasons in the ledger.
`ARCHITECTURE.md` line 300 is updated from "Not implemented" to implemented and
tested, awaiting a host read window.

## Scope

This is an additive capability. It does not change `decideRetrieval` or any
published accuracy / cost figure. It introduces no LLM or embedding call, so the
iteration costs ¥0. Product maturity and SOTA standing are reported separately
in the execution tracking report.
