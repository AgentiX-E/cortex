# Audit: a malformed budget silently disabled the spend gate

## Summary

`tools/spend-projection.mjs` parses its budget ceiling with a bare conversion:

```js
else if (argument === '--budget') options.budget = Number(next());
```

The gate itself is one comparison:

```js
if (options.budget !== undefined && projection.cost.total > options.budget) { ... return 1; }
```

`Number('abc')`, `Number('NaN')` and `Number('Infinity')` are `NaN`, and every comparison against
`NaN` is false. So `--budget abc` printed a full price table, raised no `BUDGET EXCEEDED`, and
exited 0 — the gate was off while the log still looked like a budget had been enforced. `--budget
0` and `--budget -1` exited 1 only by accidentally tripping `BUDGET EXCEEDED` (any positive total
exceeds a non-positive ceiling), which is the right exit code for the wrong reason and would not
have caught the NaN case that matters.

## Why it matters

This tool is the arithmetic behind `dispatch-cortex-memory-ab.py`'s affordability gate, and the
same class the repository has already refused twice:

- `paired-test.mjs`'s `--alpha` used to accept `NaN`, making `p >= alpha` always false and turning
  `not significant` verdicts into `improved` ones (`AUDIT-PAIRED-TEST-ALPHA-VALIDATION.md`).
- `mcnemarExact()` validates its discordant counts as non-negative integers rather than assuming
  them, because "a wrong answer wearing the look of no evidence" is the one outcome a statistical
  gate must never produce by accident.

A budget ceiling whose malformed value disables enforcement is the monetary twin of both: a
decision that looks constrained but is not.

## Fix

Validate at parse time and name the rejected value:

```js
else if (argument === '--budget') {
  const raw = next();
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(
      `--budget must be a finite number greater than 0, got ${JSON.stringify(String(raw))}`,
    );
  }
  options.budget = value;
}
```

The CLI's existing `try/catch` prints the message to stderr and exits 1. A finite positive ceiling
(`--budget 1000`) is untouched, so the repair does not over-reach into legal budgets. The other
numeric options (`--limit`, `--runs`, `--windows`) are validated downstream by `project()`'s
`requireCount`, so they already had a guard; `--budget` was the one numeric option with no
downstream check.

## Verification

Strict TDD. **RED**: a parameterised test over `abc / NaN / Infinity / -1 / 0` asserted exit 1, a
stderr mentioning `budget`, no `BUDGET EXCEEDED`, and the offending value echoed back — all five
failed on the unfixed tool (NaN cases exited 0). A companion test confirmed a finite positive
ceiling stays legal. **GREEN**: all 42 tests in `test_spend_projection.py` pass after the fix.
**Reverse mutation**: replacing the predicate with `if (false)` made exactly the five bad-value
cases fail again; the file was restored to GREEN.

No published accuracy, cost or chart number moves. The fix is load-bearing for future budget
decisions, not a re-price of any past artifact.
