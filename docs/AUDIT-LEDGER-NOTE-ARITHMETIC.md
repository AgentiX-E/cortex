# Audit: a published cost note contradicted its own numbers

## Summary

The `cortex-product` row of `tools/competitor-ledger.json` carried this sentence in its `note`:

> 6,682 own prompt tokens/question at ¥0.014/q -> 136.24 pts/1M

`pts/1M` is defined in the same pilot's cost table as accuracy per million **prompt** tokens:
`score/100 / promptTokensPerQuestion * 1e6`. At 90% accuracy, the figure `136.24` is reproduced by
**6,606** prompt tokens/question (`0.9 / 6605.85 * 1e6 = 136.24`), which is the value the cost
artifact prints in its normalised table. The number `6,682` is the **total** tokens/question —
prompt 6,606 plus completion 76 — taken from a different column of the same artifact. The note
labelled the total as "prompt tokens" and paired it with a points figure computed from the
prompt-only count, so `0.9 / 6682 * 1e6 = 134.69`, not the `136.24` it printed. Two numbers in one
published sentence disagreed, and nothing read them against each other.

The sibling `mem0` note ("1,768 prompt tokens/question -> 339.37 pts/1M" at 60%) is internally
consistent: `0.6 / 1768 * 1e6 = 339.37`. So this is a defect in one note, not a bad definition of
the metric.

## Why it matters

The ledger is the record the documents and the dual-axis chart cite. A reader who trusted the
labelled 6,682 would compute a cost efficiency of 134.69 — the note advertised 136.24. The gap is
small here, but the mechanism is not: a free-text field can hold a derived claim that no check
verifies, and a claim that survives long enough to be quoted becomes a number with no owner.

## Fix

1. **Correct the note** to name the denominator actually used: `6,606 own prompt tokens/question
   (6,682 incl. completion)`. No accuracy, cost, or chart number changes — the published 136.24
   and the mem0 339.37 are both correct and stand.
2. **Add a durable check** in `tools/competitor-ledger.mjs`: `noteCostClaim()` extracts a
   `N prompt tokens/question ... -> M pts/1M` claim from a note, and `problems()` refuses an entry
   whose `score/100 / N * 1e6` disagrees with `M` by more than half a point (a tolerance that
   absorbs the rounding of the printed figures). The check is deliberately narrow — it fires only
   on that specific arithmetic shape, and a note that states cost differently is simply not
   covered. `--check` now reports the contradiction instead of printing a table from it.

## Verification (strict TDD)

1. **RED** — two tests added to `test_competitor_ledger.py`: a note claiming 6,682 tokens and
   136.24 pts/1M at 90% must be refused; a note claiming 1,768 and 339.37 at 60% must pass. The
   first failed on the unmodified tool (exit 0, "every group agrees").
2. **GREEN** — added `noteCostClaim()` and the `problems()` rule, and corrected the real note. All
   36 ledger tests pass; `node tools/competitor-ledger.mjs --check` reports 58 entries clean.
3. **Reverse mutation** — removed the `problems()` rule; exactly the 1 new refusal test failed and
   the other 35 stayed green, proving the test pins the defect rather than passing vacuously.
   Restored the rule.

No published accuracy, cost, or chart figure changes. The fix protects the arithmetic inside
published notes so the next one cannot quietly disagree with itself.
