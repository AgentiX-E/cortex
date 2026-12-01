# Audit: unguarded token coercion in the competitor cost meter

Found by read-only audit of the same-harness competitor cost path (note 18) on the r41 iteration,
while the legitimate R2 re-dispatch was running. One defect, fixed with strict red → green →
reverse-mutation TDD. It changes no published accuracy or cost figure; it protects the integrity of
the figure the next competitor reading will print.

## 1. The product arm coerced a malformed usage block into a poisoned bill (P1)

`chatClient()` in `tools/competitor-product.mjs` is how the `cortex-product` arm prices itself in a
same-harness comparison. Its accounting was:

```js
meter.promptTokens += Number(usage.prompt_tokens ?? 0);
meter.completionTokens += Number(usage.completion_tokens ?? 0);
```

`Number()` coerces silently, and the meter is serialized straight into the artifact `usage` block
that `competitor-harness.mjs` prints as the cost column:

```
(score.usage.promptTokens + score.usage.completionTokens) / max(score.measured, 1)
```

Two malformed shapes, both observable from a relay that rewrites the body, produced opposite but
equally wrong readings:

- `{"prompt_tokens": "abc"}` → `NaN`. `JSON.stringify` writes `NaN` as `null`, which is the exact
  byte the harness prints for "not measured" (`—`). A broken bill is indistinguishable from an
  absent one, so a reader cannot tell a failed instrument from a system whose spend was never seen.
- `{"completion_tokens": -5}` → a negative total, so the most expensive system in a table appears
  to have earned credit. Dividing a negative sum by the question count prints a negative cost.

The red test drove a local HTTP stand-in whose chat reply carries precisely these two malformed
fields through the real `product-arm-smoke.mjs` fixture. Before the fix the meter serialized to
`{ calls: 1, promptTokens: null, completionTokens: -5 }`, confirming the defect is reachable by the
same path a workflow uses, not a construct the test invented.

This repository had already settled the question twice, and the meter was the one place that had
not caught up:

| site | rule |
| --- | --- |
| `cortex-ai/src/usage.ts` `parseUsage()` | returns `undefined` unless both counts are non-negative integers; the call becomes `unpricedCalls` |
| `tools/sut-cost-report.mjs` `efficiency()` | refuses a non-finite or non-positive token total with `null` |
| `tools/competitor-product.mjs` `chatClient()` (before) | `Number()` coercion, no guard |

Fix: a `tokenCount()` helper accepts only a value that is `typeof 'number'`, an integer and
non-negative — the same rule as `parseUsage`. A `usage` block that names no countable spend is
counted in a new `unpricedCalls` field and contributes neither a `NaN` nor a negative to the total.
The harness's "not measured" branch and the honest "unknown ≠ free" contract are preserved: a reader
can now see that the bill is incomplete instead of inheriting a number no provider emitted.

Two red tests added (poisoned total rejected; refused block counted as unpriced). Reverse mutation —
restoring the two `Number()` lines — fails exactly those two tests; restoring the fix passes all.
Existing `test_product_arm_wiring.py` and `test_competitor_product.py` remain green, pinning the
valid-bill path (137 prompt tokens/call) unchanged.
