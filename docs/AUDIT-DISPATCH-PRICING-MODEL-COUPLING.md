# Audit: the dispatch budget gate priced a foreign model with another model's bill

## Summary

`tools/dispatch-cortex-memory-ab.py`'s `projected_spend()` is the preflight gate that decides
whether a dispatch is affordable. It reads `limit`, `ablation_runs`, `capability` and `thinking`
from the dispatch inputs — but it never read `model`. The baseline it prices against
(`tools/spend-baseline.json`) carries a measured `MR` rate whose own `armConfig` states it was
billed at `deepseek-chat`. Consequently a `--set model=zhipu:glm-4.6` dispatch was priced with the
`deepseek-chat` rate and the projection log asserted:

```
prices: deepseek-chat as of 2026-11-09, which is the price the bill was rendered at
```

That sentence is false for a zhipu dispatch. The gate, built to stop an unaffordable run,
certified a 4x-understated one.

## Why it matters

Dispatch `46652319719` ran a `zhipu:glm-4.6` treatment. Its projection printed **5.87 CNY**
(the deepseek bill) and passed a 20 CNY ceiling. The completed zhipu partial artifact
(`r2-zhipu-partial`, 121 questions x 4 runs) measured 6,878,801 prompt and 1,496,360 completion
tokens at zero cache hits. At published GLM-4.6 list prices (~3.36 CNY/M input, ~13.42 CNY/M
output, third-party CNY conversion) a two-run `MR` treatment alone is roughly **22 CNY** before
the judge. The gate that exists to make cost visible made it invisible at the moment a budget was
approved.

This is the same failure class the repository already refuses elsewhere: `mcnemarExact()` in
`cortex-eval` validates its counts rather than assuming them, and `spend-projection.mjs` rejects
float or negative token counts because "a corrupted artifact priced as a bill" is worse than no
bill. A price labelled with the wrong model is corrupted in exactly that way.

## Fix

Two module-level helpers make the coupling explicit and testable:

```python
def bare_model(value: str) -> str:
    return str(value or "").rsplit(":", 1)[-1].strip().lower()

def pricing_model_of(baseline: dict) -> str:
    reader = (baseline.get("memoryArmConfig") or {}).get("reader") or {}
    return str(reader.get("model") or "")
```

`projected_spend()` now compares the dispatch model against the baseline's priced model before any
price is printed:

- **Same model** (including a provider-qualified spelling such as `deepseek:deepseek-chat`): the
  historical projection is unchanged.
- **Different model + named budget**: refused with `SystemExit`. The message names both models and
  points at `--no-budget` and at `capabilityRates.measured` as the two honest ways forward.
- **Different model + `--no-budget`**: the gate does not block — taking responsibility for spend
  is the operator's choice — but it prints an explicit `unpriced` line and emits **no** price,
  so no foreign bill is attributed to this run.

`bare_model` folds the provider prefix so the same reader spelled two ways is not treated as a
mismatch; an empty priced model (baseline says nothing) leaves the historical behaviour intact.

## Verification

Strict TDD. **RED**: five new tests in `tools/__tests__/test_dispatch_spend.py::TestPricingModelCoupling`
assert the named-budget refusal, no false price line, the honest `--no-budget` path, the unchanged
priced-model path, and the provider-qualified spelling — on the unfixed gate 3 failed (a foreign
model was priced at 5.87 CNY and labelled `deepseek-chat`). **GREEN**: all 5 pass after the fix.
**Reverse mutation**: replacing the guard predicate with `if False:` made exactly those 3 tests
fail again; the file was restored to GREEN. The full dispatch test group (122 tests + 61 subtests)
passes, including the existing `--no-budget --set model=zhipu:glm-4.6` departure tests — the escape
hatch is preserved.

No published accuracy, cost or chart number moves. This fix protects future budget approvals from
attributing one model's bill to another; it does not retroactively re-price an artifact.

## Reading discipline

The earlier failed R2 runs remain failures (`46622832653` sustained 429 throttling;
`46652319719` business code `1113` quota exhausted). This audit does not recycle them as results,
and it does not authorize a re-dispatch. A legal re-dispatch still needs either a real GLM-4.6
billed rate recorded in the baseline or an explicit `--no-budget` decision by the operator.
