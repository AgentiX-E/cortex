# Audit: an unvalidated alpha silently flipped every paired-test verdict

## Summary

`tools/paired-test.mjs` is the tool behind the R2 significance criterion (R2.2: exact McNemar
`p < 0.05`). It read its significance threshold with:

```js
const alpha = Number(flags.get('--alpha') ?? 0.05);
```

with no finiteness or range check. `alpha` is a documented option (it appears in the tool's own
usage header), but any malformed or out-of-range value was accepted and printed verbatim:

| invocation | printed alpha | p=0.125 verdict (should be `not significant`) |
|---|---|---|
| `--alpha 0.05` | `0.05` | `not significant` (correct) |
| `--alpha abc` | `NaN` | `improved` (wrong) |
| `--alpha 2` | `2` | `improved` (wrong) |

## Why it matters

`verdictOf()` is `if (result.p >= alpha) return 'not significant'; return delta > 0 ? 'improved' : 'regressed'`.
When `alpha` is `NaN`, `p >= NaN` is always `false`, so the function falls through to a
significance verdict for **every** comparison, whatever its p-value. An out-of-range alpha (`2`,
`0`, `-1`) does the same by making the comparison vacuously true or false. The tool still prints
the **correct** p-value next to a **false** conclusion, and exits 0 — so a CI step or a reader
trusting the verdict column sees a claim of significance that the statistic does not support.

This is the same failure class the repository has already refused elsewhere: `mcnemarExact()` in
`cortex-eval` validates that its discordant counts are non-negative integers precisely because "a
wrong answer wearing the look of 'no evidence'" is the one outcome a significance test must never
produce by accident. The CLI threshold was the one place that had not caught up.

## Fix

Validate `alpha` at the point it is parsed:

```js
const alphaInput = flags.get('--alpha') ?? 0.05;
const alpha = Number(alphaInput);
if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
  process.stderr.write(
    `alpha must be a finite number strictly between 0 and 1, got ${JSON.stringify(String(alphaInput))}\n`,
  );
  process.exit(2);
}
```

A significance level is a probability strictly between 0 and 1; anything else is refused with a
reason on stderr and a non-zero exit, before any table is printed. Valid values (`0.05`, `0.01`,
`0.1`) are unaffected. No p-value arithmetic changes — only the threshold's admission.

## Verification (strict TDD)

1. **RED** — a test added to `test_paired_test.py` drives the real CLI with a `p=0.125` comparison
   (four improved, none regressed) across six bad thresholds (`abc`, `2`, `0`, `-1`, `NaN`,
   `Infinity`) and asserts each is refused (non-zero exit, `alpha` named on stderr, no `improved`
   in stdout). It failed on the unmodified tool: `--alpha abc` was accepted, printed `alpha: NaN`
   and `improved`, exit 0.
2. **GREEN** — with the guard, all 11 tests in the file pass, including the existing test that
   checks `p=0.125` still reads `not significant` at the valid default `alpha=0.05`.
3. **Reverse mutation** — removing the guard made exactly the one new test fail while the other 10
   stayed green, proving the test pins the defect rather than passing vacuously.
4. **Restored GREEN**, then the full `pnpm check` gate.

No published accuracy, cost, or p-value changes. What is protected is the verdict column of every
future paired reading — including the R2 re-dispatch — against a threshold that would make it lie.
