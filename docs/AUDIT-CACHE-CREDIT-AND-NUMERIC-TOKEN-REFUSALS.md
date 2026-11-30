# Audit: negative cache credit and non-finite numeric tokens

Two refusals found by read-only audit of the reading/price path. Both are physically impossible
inputs that were silently accepted (one) or crashed the tool (the other). Both were fixed with
strict red → green → reverse-mutation TDD. Neither moves a published accuracy or cost figure.

## 1. Negative cache credit produced a valid-looking price verdict (P1)

`creditedShare()` in `packages/cortex-eval/src/cache-credit.ts` refused a credit larger than the
prompt (`cacheHit > promptTokens`) but did not refuse a negative one. Its sibling
`cost-per-capability.ts` already guards the same share to `[0, 1]`; this function guarded only the
upper half. A provider counter cannot report a negative number of cached tokens, yet:

```
sample('head-changed', promptTokens=1000, cacheHitPromptTokens=-50)
creditedShare = -0.05
fitCacheCreditModels(...) -> verdict 'position'   // a pricing conclusion from an impossible reading
```

A negative residual can pull a mean absolute residual under `CLOSE_ENOUGH` and license a `position`
verdict — the cache-pricing claim the probe exists to decide — from data no counter can emit.

Fix: refuse `cacheHitPromptTokens < 0` with the same message shape as the upper-bound guard
(`..., which is negative`). Red test added beside the existing upper-bound test; reverse mutation
(removing the guard) makes exactly that test fail.

## 2. A non-finite numeric token crashed the readout (P2)

`_as_int()` in `tools/readout-arm-run.py` turns the first token extracted by `numbers_in()` into an
integer for the numeric-mismatch table. It caught `TypeError` and `ValueError` but not
`OverflowError`, and did not check finiteness:

```
_as_int('1e999')  -> OverflowError: cannot convert float infinity to integer
_as_int('inf')    -> OverflowError: cannot convert float infinity to integer
```

One malformed gold or answer in a decline-list question aborted the entire readout with a traceback,
where the honest result is `None` (no integer difference to compute) — the same contract the
function already documents for `1/48`.

Fix: check `math.isfinite()` before `int()`, and add `OverflowError` to the caught tuple. Red test
added; reverse mutation restores the crash and fails exactly that test.

## Verification

- `cache-credit.test.ts`: 36 → 37 tests, all green.
- `test_readout_arm_run.py`: 246 tests, all green (one new).
- Reverse mutation: removing each guard fails exactly its own new test; restoring passes all.
- No published figure moves: the negative-credit guard fires only on a counter reading no real
  provider emits; the numeric-token guard turns a tool crash into the `None` it already promises for
  non-comparable answers.
