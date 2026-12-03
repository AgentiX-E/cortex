# Instrument recall de-duplication: a bounded-set-overlap fix

> Correctness fix in the offline mechanism-ablation instrument. No accuracy,
> cost or chart number changed; no shipped prompt, answer path or product export
> changed. No model, embedder, clock or I/O is involved.

## The bug

`packages/cortex-eval/src/mechanism-ablation.ts::recallOf` computed recall as a
plain count of injected ids found in the gold set, divided by `|gold|`:

```ts
let found = 0;
for (const id of ids) if (gold.has(id)) found++;
return found / gold.size;
```

Recall is a **set overlap**, `|ids ∩ gold| / |gold |`. The instrument accepts
injected data with no uniqueness constraint, so a duplicated id was counted
twice. With `ids = ['e1','e1','e1']` and `gold = {'e1'}` the helper returned `3`,
not `1` — a recall above 1. Both of its call sites were reachable:

- `compareMechanism('mem0', …)` reads the retriever's own order and the fused
  order; a duplicate in either would report a recall > 1 and a corrupted
  baseline/treatment delta.
- `sfamsRetentionReading(...)` reports `goldRecall` over `keptIds`; two distinct
  candidates injected under one id and both kept produced `goldRecall = 2`.

This is a direction-signal instrument whose whole job is to decide whether a
DeepSeek runner is spent on a mechanism. A recall above 1 is not a cosmetic
error: it can manufacture a non-zero delta and promote a mechanism that does
not deserve a run.

## The fix

```ts
const found = new Set<string>();
for (const id of ids) if (gold.has(id)) found.add(id);
return found.size / gold.size;
```

De-duplicating before counting bounds recall to `[0, 1]` for any injected input,
which is the definition of a set-overlap ratio. The empty-gold short-circuit
(return 1: nothing is required) is unchanged.

## Method and evidence

- **Strict TDD**: two regression tests written first against the fixed module
  contract, then confirmed RED against the un-fixed code:
  - `compareMechanism` with two copies of a single gold hit at `k=2`:
    `expected 1, received 2` for both baseline and treatment recall.
  - `sfamsRetentionReading` with two candidates sharing one id under
    `capacity=2`: `expected 1, received 2` for `goldRecall`.
- **GREEN**: both pass after the fix; the module's 22 tests all pass.
- **Reverse mutation**: restoring the plain counter made **exactly these two**
  tests fail (`expected 2 to be 1`), while the other 20 stayed green — evidence
  that the tests target the bug and are not vacuous. The fix was restored and
  GREEN re-confirmed.
- **Coverage**: the fix adds no branch; full-package thresholds (95% per
  dimension) are unchanged and verified by the package gate.

## Scope and non-claims

- Direction signal only. This does not establish any mechanism's contribution
  to Cortex's published number; it makes the existing instrument's reading
  correct on repeated-id input.
- No metric, prompt, product export or six-tuple ledger entry changed.
- R2 path A (`zhipu:glm-4.6`) stays frozen; no provider or credential touched.
