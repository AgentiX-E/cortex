# Audit: unvalidated noise-floor policy and non-finite cache credit

Two refusals found by read-only audit of the verdict/price path on the r37 iteration. Both are
structurally invalid inputs that were silently accepted into a verdict or a price decision. Both
were fixed with strict red → green → reverse-mutation TDD. Neither moves a published accuracy or
cost figure.

## 1. An unvalidated `noiseFloor.delta` moved the efficiency verdict (P1)

`compareEfficiency()` in `packages/cortex-eval/src/efficiency-frontier.ts` validates three of its
four policy fields at entry — `margin` (non-negative finite), `tokenTolerance` (non-negative
finite) and `alpha` (strictly inside `(0, 1)`). The fourth, `noiseFloor.delta`, was not validated at
all, even though it is read directly in the promotion rule:

```
const noiseFloor = policy.noiseFloor?.delta ?? 0;
if (test.resolved && delta > noiseFloor) leading.push(label);   // paired promotion
if (delta > noiseFloor) leading.push(label);                    // unpaired promotion
```

The floor is a spread between two dispatches of one configuration — a share of the population, so
physically non-negative and finite, exactly like `margin`. Two invalid shapes moved the verdict in
opposite but equally wrong directions:

- A negative delta makes `delta > noiseFloor` true for *every* lead, so an arm whose gain is inside
  the measured runner noise is certified as `leading` and can be promoted. This is the unsafe
  direction: it licenses a mechanism the instrument was built to hold back.
- `NaN` (or `±Infinity`) makes `delta > noiseFloor` false for every lead, burying certified wins in
  `belowNoise`. This is the suppressing direction: it refuses a real gain.

Neither fired a guard; both produced a well-formed `EfficiencyComparison` that a downstream reader
would trust.

Fix: validate `noiseFloor.delta` beside the other three fields — refuse a value that is not finite
or is negative, with the message `the noise floor delta must be a non-negative finite number`. Two
red tests added (one over the four invalid shapes, one showing a negative floor must not manufacture
a promotion the measured floor blocks); reverse mutation (removing the guard) fails exactly those
two tests; restoring passes all.

## 2. Non-finite token counts were priced as a valid probe verdict (P2)

`creditedShare()` in `packages/cortex-eval/src/cache-credit.ts` guards a credit larger than the
prompt and a negative credit, but all three of its range guards are comparisons, and every
comparison against `NaN` is false. There was no `Number.isFinite` check, so:

```
sample('reference', promptTokens=NaN,       cacheHit=500)  -> credited NaN    -> residual NaN -> verdict 'neither'
sample('reference', promptTokens=Infinity,  cacheHit=500)  -> credited 0      -> a "legitimate no-hit"
sample('reference', promptTokens=1000,      cacheHit=NaN)  -> credited NaN    -> residual NaN -> verdict 'neither'
```

A `NaN` residual silently resolved to `neither` — which the probe's own header defines as "the
credit is not a reuse measure, so the price ratio cannot be a bill". A malformed ledger number was
therefore promoted into a pricing conclusion: exactly the decision this probe exists to license,
made on data no provider counter can emit. An infinite prompt count quietly credited zero and read
as a real no-hit.

Fix: refuse non-finite `promptTokens` and `cacheHitPromptTokens` at the top of `creditedShare()`
before the range comparisons, with messages naming the non-finite field. Two red tests added;
reverse mutation fails exactly those two and restoring passes all. This closes the same class of
defect fixed in `readout-arm-run.py` last iteration on a path that had been missed.

## Verification

- `efficiency-frontier.test.ts`: 63 → 65 tests, all green.
- `cache-credit.test.ts`: 37 → 39 tests, all green.
- Reverse mutation: removing each guard fails exactly its own two new tests; restoring passes all.
- No published figure moves: both guards fire only on inputs no real artifact emits (an invalid
  policy floor, a non-finite provider counter). Real runs carry a finite, non-negative floor and
  finite token counters, so every published verdict and price is unchanged.
