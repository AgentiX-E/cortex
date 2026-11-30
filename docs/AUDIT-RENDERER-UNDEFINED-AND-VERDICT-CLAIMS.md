# Audit: undefined numeric fields and unverifiable verdict claims

Two refusals found by read-only audit of the report renderer and the arm-verdict gate. Both are
situations where a tool either crashed or asserted a check it never ran. Both were fixed with strict
red → green → reverse-mutation TDD. Neither moves a published accuracy or cost figure.

## 1. A missing p-value field crashed the renderer (P1)

`formatPValue()` in `packages/cortex-eval/src/report.ts` documented that `undefined` takes the same
fallback as `null` ("both are unrenderable, so both take the fallback") but checked only
`p === null || Number.isNaN(p)`. `Number.isNaN(undefined)` is `false`, so an early artifact that
lacked the `mcnemarPValue` field reached `p.toExponential(3)` and threw:

```
formatAblationReport({ ablation: { ...ab, mcnemarPValue: undefined } })
  -> TypeError: Cannot read properties of undefined (reading 'toExponential')
```

The same applies to `formatEffectSize()` and `d.toFixed(3)`. A late reread of an archived report —
the only remaining copy — failed where it should have printed `exact` / `n/a`.

Fix: check `p === undefined` and `d === undefined` alongside `null`. Red test added to the
JSON-round-trip suite (delete the fields entirely, not set them to null); reverse mutation (removing
the guard) makes exactly that test fail.

## 2. The verdict claimed an evidence comparison it never ran (P2)

`armVerdict()` in `packages/cortex-eval/src/arm-verdict.ts` adds `evidence-not-identical` when
`requireIdenticalEvidence: true` and the evidence did not match. The old guard computed
`identical = refusals.size === 0 && shared.every(...)` and then added the refusal whenever
`!identical` — so when a prior refusal had already fired (e.g. `question-sets-differ`), it added
`evidence-not-identical` too:

```
armVerdict(control, otherRoster, { requireIdenticalEvidence: true })
  -> refusals = ['question-sets-differ', 'evidence-not-identical']
```

The second refusal names a check the verdict never performed — no evidence was paired when the
question sets differ — so it is a fabricated claim beside the real one. Fix: run the evidence check
(and emit its refusal) only when `refusals.size === 0`, i.e. only when the arms are actually
comparable. Red test asserts the refusal list is exactly `['question-sets-differ']`; reverse
mutation restores the fabricated refusal and fails exactly that test.

## Rejected as a false positive

`tools/job-budget.py` reports a pacing floor of 194 min at `min-interval-ms=12000` while the real
R2 run took 334 min. That gap is **by design and documented**: the tool reports the optimistic floor
("the provider's rate limit, the per-attempt retry ladder and the shared embedding cache all bound
the real speedup, and none of them appear in a workflow file"), so the gap between ideal and measured
is meant to be visible. Adding a retry model would change a documented reading, not fix a bug. Rejected.

## Verification

- `report-arm-shapes.test.ts`: 16 → 17 tests, all green.
- `arm-verdict.test.ts`: 27 → 28 tests, all green.
- Reverse mutation: removing each guard fails exactly its own new test; restoring passes 45/45.
- No published figure moves: the renderer guard fires only on an artifact missing a numeric field;
  the verdict guard only removes a refusal that was never substantiated.
