# Audit: malformed numeric flags silently corrupted harness readings

## Summary

`tools/competitor-harness.mjs` parsed five operator-supplied numbers with bare conversions:

```js
const limit = Number(flag('--limit') ?? 10);
const people = Number(flag('--people') ?? 8);
const wanted = Number(flag('--questions') ?? 100);
const offset = Number(flag('--offset') ?? 0);
const budgetTokens = Number(flag('--budget-tokens') ?? 2800);
```

`Number('abc')`, `Number('NaN')` and `Number('Infinity')` are `NaN`, and every comparison and
arithmetic operation against `NaN` is false or `NaN`. Consequences:

- `--budget-tokens abc` made `charsForTokens(NaN)` a NaN budget, so the trim bounded nothing, and
  printed the misleading label `cortex/trim-NaNk` in the cost column.
- `--questions abc` silently changed the sample size — the exact defect class this tool's own
  header warns about ("a table that described a different run than the paired test").
- `--limit abc`, `--people abc`, `--offset abc` similarly corrupted counts or block selection with
  no error, so a table could be published for a reading nobody intended.
- `0`, `-1` and `2.5` were also accepted where a non-negative or positive integer was required.

## Why it matters

The harness is the fair-comparison instrument: it puts competitors and cortex on the same corpus
and prints the accuracy/cost table the repository reasons from. A number that silently becomes
`NaN` does not fail loudly — it produces a plausible-looking table for a different experiment.
This is the same discipline already enforced across the tool layer:

- `AUDIT-REGRADE-NUMERIC-GUARDS.md` (ceiling / price),
- `AUDIT-SPEND-BUDGET-NAN-GUARD.md` (`--budget`),
- `AUDIT-PAIRED-TEST-ALPHA-VALIDATION.md` (`--alpha`),
- and the importing `scoped-spend.mjs` / `spend-projection.mjs` guards.

A reading whose size is a typo is worse than one that refuses to run: it is indistinguishable from
a real reading once printed.

## Fix

One parse-time validator that names the offending flag:

```js
function requireCount(name, raw, fallback, min = 1) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new TypeError(`${name} must be an integer >= ${min}, got ${JSON.stringify(raw)}`);
  }
  return value;
}
```

All five flags now go through it. `min = 0` for `--offset` (it may select the first block);
`min = 1` for the counts and the token budget. Legal values in the existing suite (`--questions 4`,
`--offset 2`, `--budget-tokens 120`) are untouched. The tool's top level has no `try/catch`, so a
thrown `TypeError` writes the message to stderr and exits non-zero.

## Verification

Strict TDD. **RED**: a cross-product of five flags × five malformed values (`abc / NaN / Infinity /
-1 / 2.5`) asserted a non-zero exit and the offending flag named in stderr — all 25 failed on the
unfixed tool. **GREEN**: all 44 tests in `test_competitor_harness.py` pass. **Reverse mutation**:
replacing the predicate with `if (false)` made exactly the 25 bad-value cases fail again; the file
was restored to GREEN.

No published accuracy, cost or chart number moves. The fix is load-bearing for future harness runs,
not a re-run of any past experiment.
