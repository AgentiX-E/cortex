# The harness and the product fused with three separate copies of the same constant

**Found 2026-12-06 during the eval-to-product consistency pass.** Reciprocal rank fusion (RRF)
appears in three places: `cortex-core/src/retrieval/fuse.ts`, `cortex-eval/src/retrieval.ts`, and
`cortex-memory/src/retrieval/search-index.ts`. All three used the literal `60`. This is not an
accuracy bug today — the algorithms are equivalent and the numbers agree — but it is a structural
gap against the eval-to-product invariant: the harness must measure the system the product ships.

## Why a shared literal is a real risk, not a style nit

`k = 60` and `k = DEFAULT_RRF_K` compute identically while the constant equals 60. No behavioural
test can distinguish a consumer that will follow a future change of the constant from one that keeps
a stale copy. Three literals are one edit away from a harness that scores a different fusion than the
product uses, and the resulting accuracy delta would be attributed to a retrieval change that never
happened. The fix is to make the sharing structural so the drift cannot be expressed.

## The fix

`DEFAULT_RRF_K = 60` is now defined once, exported from `cortex-core`, and documented with its
provenance (the original fusion literature and the published four-way read-path architecture,
arXiv 2512.12818). The two fusion implementations default to it, and the product search index
imports it rather than shadowing it:

```ts
// cortex-core/src/retrieval/fuse.ts
export const DEFAULT_RRF_K = 60;
export function reciprocalRankFusion<T>(lists, keyOf, k = DEFAULT_RRF_K) { ... }
export function fuseWithScores<T>(lists, keyOf, k = DEFAULT_RRF_K) { ... }
```

```ts
// cortex-eval/src/retrieval.ts and cortex-memory/src/retrieval/search-index.ts
import { DEFAULT_RRF_K } from '@agentix-e/cortex-core';
export function reciprocalRankFusion<T>(lists, keyOf, k = DEFAULT_RRF_K) { ... }
```

Callers may still pass an explicit `k` (the registration knob `rrfK` on the product side, and the
report's `fuseWithScores(..., k)`); only the *default* is unified. No published number changes,
because the value is unchanged.

## Why a source-level guard, not only a behavioural test

`packages/cortex-core/src/__tests__/rrf-single-source.test.ts` reads the three real source files and
asserts: the constant is defined once at 60; both core defaults reference it; the harness default
references it and has no surviving bare `60`; the product imports it and has no local copy. This is
source-level on purpose — the property is structural, and reading the three files (rather than a
fixture) makes the test a claim about this checkout.

Behavioural guards remain alongside it: `typed.test.ts` asserts the exported constant is 60 and that
the no-argument path equals the explicit-constant path; `retrieval.test.ts` asserts the same for the
harness on a k-sensitive list. Together they pin both the value and the wiring.

## Reverse mutations

Four mutations were each injected, confirmed to fail their own guard, and reverted:

| mutation | guard that fails |
| --- | --- |
| core `reciprocalRankFusion` default back to bare `60` | source guard (core defaults) |
| `DEFAULT_RRF_K = 61` | source guard (definition) + behavioural (value) |
| eval default back to bare `60` | source guard (harness default) |
| product restores a local `const DEFAULT_RRF_K = 60` | source guard (no local copy) |

After reverting all four, 143/143 tests passed across the three affected packages. Typecheck passes
for `cortex-core`, `cortex-eval` and `cortex-memory` (the core `dist` must be rebuilt before
downstream typechecks, as with any new core export).

**The export census caught the new public symbol.** `DEFAULT_RRF_K` is a genuine new export from
`cortex-core`, so the census counts one more declaration site (1426→1427) and one more symbol with a
caller (878→879); the orphan groups are unchanged (548 / 484 / 64, all 548 known orphans still
matched). The first full `pnpm check` failed exactly there — `expected 1426 to be 1427` — a real
gate doing its job, not a flake. `rebuild-export-census-baseline.py` refused to rewrite the ledger
because of an unrelated pre-existing `RATIONALE` prose conflict; rather than edit that prose to
appease the tool, the two totals were updated by hand to the values the fresh census reports, and
`export-census-gate.test.ts` (24/24) plus `--check` confirmed the ledger reconciles. The final full
gate was then re-run clean.

## Non-claims

- No benchmark number, accuracy figure or token count changes; the constant's value is identical.
- The two RRF implementations remain separate functions (different callers, different return shapes);
  this change unifies their default, not their code. Collapsing them is a larger refactor and is not
  claimed here.
- This is scoped to the eval-to-product consistency invariant, not to the accuracy SOTA work.
