# Audit: empty verdict vectors crash the judge-agreement renderer

## Summary

`tools/judge-agreement.py` compares two per-question verdict vectors and prints an overlap table with
per-cell shares. When **both** input vectors are empty, they are the same (empty) population, so
`compare()` admits them. `overlap()` then honestly reports `judgeAgreementRate: None` for
`judged == 0`. But `main()`'s renderer ignored that guard: it formatted each cell as
`count / judged` and the rate as `percent(None)`. With `judged == 0` this raised
`ZeroDivisionError` before ever reaching the `None` format, so a valid-but-empty pair of evidence
files produced a traceback instead of a refusal.

## Why it is a real defect

- It is reachable through the documented CLI: `judge-agreement.py --a empty.json --b empty.json`
  where both files contain `[]`.
- The rest of the tool already treats an empty comparison as non-evidence: `test_an_empty_vector_is_not_a_table`
  asserts that a one-empty population mismatch is refused, and `overlap()` returns `None` (not `0`,
  which would read as "perfect disagreement") for the zero-denominator rate.
- The renderer was the one place that had not caught up, so the honest `None` from `overlap()` was
  converted into a crash. This is the same guarded-denominator class already fixed in
  `efficiency-frontier.ts`, `cache-credit.ts`, `sut-cost-report.mjs`, and `competitor-product.mjs`.

## Fix

Guard `main()` immediately after `compare()`: when `reading['judged'] == 0`, exit with a clear
refusal (`no questions to compare: both verdict vectors are empty, so there is no agreement rate to
render`) before any division or percentage formatting. No accuracy, cost, or agreement numbers are
affected -- the fix only changes what happens when there is nothing to measure.

## Verification (strict TDD)

1. **RED** -- added `test_two_empty_vectors_refuse_instead_of_dividing_by_zero`: two `[]` vectors,
   assert exit 1, no `Traceback`, no `ZeroDivisionError`, and a `no questions` message. It failed on
   the unmodified tool with the real `ZeroDivisionError`.
2. **GREEN** -- added the guard; all 8 tests in the file pass.
3. **Reverse mutation** -- removed the guard; exactly the 1 new test failed and the other 7 stayed
   green, proving the test pins the defect rather than passing vacuously. Restored the guard.

No published accuracy, cost, or agreement figure changes. This hardens the evidence tool that
renders cross-vendor judge overlap, so an empty run reads as a refusal rather than a fabricated or
crashed result.
