# Audit: zero-coverage adoption must never be `helpful` (issue #1, gate 3)

**Date:** 2026-12-06
**Scope:** `packages/cortex-memory/src/learning-loop.ts` (`MemoryLearningLoop.recordAdoption`)
**Cost:** zero runner, zero DeepSeek/Embedding, zero GLM-4.6 chat.

## Conclusion

A real defect was found and fixed under strict TDD: `adoptionSignal` could map a
**zero-coverage** answer to a `helpful` verdict when a host explicitly configured
`threshold: 0`. Zero coverage means the answer's content tokens appeared in none
of the displayed turns — the reader used none of the evidence it was shown. That
is the strongest possible *misled* signal, but `score >= threshold` evaluated
`0 >= 0` as true and emitted `helpful`. On `settle()` this drove `feedbackDelta`
to `(1 - 0) = +1`, pushing the attributed memory's value to the top of its `[0,1]`
scale from a single verdict that used no evidence at all.

The default path was unaffected (`threshold` defaults to `0.5`, under which
`score = 0` already mapped to `misled`), and no published artifact or byte-identity
contract changed. The defect only bit an opting-in host that deliberately set the
threshold to the inclusive lower bound the constructor already permits.

## Evidence

- `adoptionOf` (`cortex-core/src/feedback/adoption.ts`) defines `score = 0` with
  reason `no-evidence` as "answer content tokens matched no displayed turn".
- `adoptionSignal` checked only `score >= threshold`; with `threshold = 0` a
  zero score satisfied it.
- The census tool (`tools/adoption-census.mjs`) uses `ADOPT_THRESHOLD = 0.5`, so
  the buggy branch was unreachable from the instrument — only a direct product
  caller with `threshold = 0` could hit it. That is why prior audits missed it.

## Fix

`adoptionSignal` now returns `misled` for `score <= 0` before the threshold
comparison. `reason` alone cannot carry the rule: `no-evidence` also covers a
turn list that was never shown, which the earlier `!hadEvidence` guard already
maps to `neutral`. The check is therefore on the score itself, after the
neutral guards.

## Verification (strict TDD)

1. **RED:** a test asserts that `threshold: 0` with turns shown but zero coverage
   records `misled`, not `helpful` — the test failed before the fix (`helpful = 1`).
2. **GREEN:** the guard was added; the test passed.
3. **Three reverse mutations**, each injected individually then restored:
   - remove the zero-coverage guard → the new test failed;
   - return `neutral` instead of `misled` → the new test and the structural
     non-circularity test both failed;
   - `<= 0` relaxed to `< 0` (boundary) → the new test failed.

   All three were caught, proving the guard is load-bearing rather than decorative.

4. **Full package:** `cortex-memory` 2033 tests / 151 files pass. Coverage:
   `learning-loop.ts` 100% statements / lines / functions, 96.61% branches;
   package-wide 99.84% statements, 99.56% branches, 100% functions.
5. `export-census.mjs --check` reports no orphans beyond the recorded baseline
   (no exports changed); Prettier check passes.

## Related finding — deferred, not silently changed

The audit also surfaced a semantic tension worth recording but **not** changing
in this increment: `MemoryLearningLoop.recordAdoption` writes `adoption.score`
(an answer-evidence coverage ratio) into `FeedbackEvent.score`, whose type
comment in `cortex-core/src/feedback/ingest.ts` calls it "utility shown at read
time". Downstream, `feedbackDelta` reads it as the prediction in a TD error and
`feedbackToCalibrationSamples` fits Platt samples from it.

This is a cross-module semantic decision that predates this increment and is
interlocked with the frozen reach gate (which deliberately compares post-hoc
scores against read-time utilities to derive a non-circular provenance). Changing
the field's meaning now would alter the calibration and credit math and would
require re-registering the effect experiment. It is therefore logged here as a
next-cycle architecture decision, not patched on the eve of a delivery — in line
with the discipline of not changing core semantics to make a late test pass.
