# Audit: malformed ceiling and price bypassed the regrade's budget guard

## Summary

`tools/competitor-regrade.mjs` parses two operator-supplied numbers with a bare conversion and uses
them without validation:

```js
const maxCalls = Number(flag('--max-calls') ?? 600);
if (population.length > maxCalls) { /* refuse before the first LLM call */ }

const price = flag('--price-cny-per-mtok');
... { estimatedCny: (estimatedPromptTokens / 1_000_000) * Number(price), priceCnyPerMtok: Number(price) }
```

Two independent defects follow:

1. **`--max-calls`**: `Number('abc')`, `Number('NaN')` and `Number('Infinity')` are `NaN`, and every
   comparison against `NaN` is false. `--max-calls abc` therefore made `population.length > maxCalls`
   always false, silently removing the 600-call ceiling — the run would issue LLM judge calls with no
   budget guard, while the log still read like a budgeted run. `0`, `-1` and `2.5` are also not valid
   ceilings but were not rejected either.
2. **`--price-cny-per-mtok`**: `Number('abc')` is `NaN`, and `JSON.stringify` renders `NaN` as `null`.
   A bad price produced a cost object with `estimatedCny: null` and `priceCnyPerMtok: null`, which
   reads like "not priced" rather than "the price is invalid" — a silent corruption of the cost line.

## Why it matters

The call ceiling is the tool's only brake before it spends judge tokens; this tool re-grades a
competitor's answers through our judge and is exactly the kind of on-demand, costed run that must
stay bounded (the repository's standing rule that competitor evaluation is triggered deliberately,
never on every commit). A ceiling that a typo silently disables is the monetary twin of the guards
already established here:

- `AUDIT-SPEND-BUDGET-NAN-GUARD.md`: `--budget abc` disabled the spend gate via `total > NaN`.
- `AUDIT-PAIRED-TEST-ALPHA-VALIDATION.md`: `--alpha NaN` made `p >= alpha` always false and turned
  `not significant` into `improved`.
- `amortization-crossover.mjs` already validates its numeric arguments as finite and in range.

A decision that looks constrained but is not is the one outcome a budget gate must never produce by
accident.

## Fix

Two parse-time validators that name the rejected value:

```js
function requireCeiling(name, raw, fallback) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return value;
}

function requirePrice(name, raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a finite number >= 0, got ${JSON.stringify(raw)}`);
  }
  return value;
}
```

`--max-calls` is now a positive safe integer (so `2.5`, `0`, `-1` are refused as well as the
non-numeric values). The price is finite and non-negative; **zero is deliberately legal** — a free or
internal model priced at `0 CNY/Mtok` is a real configuration, so refusing it would over-reach. The
tool's uncaught-exit path writes the message to stderr and exits 1. Legal values (`--max-calls 4`,
`--price-cny-per-mtok 2`) are untouched.

A follow-on cleanup replaced a stale `price === ''` check with `price === undefined` once the parsed
price became a number.

## Verification

Strict TDD. **RED**: parameterised bad-value tests over
`abc / NaN / Infinity / -1 / 0 / 2.5` (ceiling) and `abc / NaN / Infinity / -1` (price) asserted a
non-zero exit, the offending flag named in stderr, no `budget is` line for the ceiling cases (the
guard must fail at parse time, not at the comparison), and no plan file written — all failed on the
unfixed tool (the NaN cases exited 0 and wrote a plan). **GREEN**: all 19 tests in
`test_competitor_regrade.py` pass. **Reverse mutation**: replacing both predicates with `if (false)`
made exactly the ten bad-value cases fail again; the file was restored to GREEN.

No published accuracy, cost or chart number moves. The fix is load-bearing for future re-grades, not
a re-price of any past artifact.
