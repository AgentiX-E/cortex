# The closed axes cannot span the SOTA gap — even at 100% conversion

**Status:** closed. Six read-side axes were each closed on their own criterion; this audit asks the
one question none of them asked — whether their per-question populations, taken together, even
span the distance to the published leaders. They do not. No runner and no model call was spent.

## 1. Question and verdict

Cortex reads **467/500 = 93.40%** on the adopted arm (`45923435343`). The two nearest leaders are
Synap at **95.6%** (478/500, +11 questions) and ContextStream at **96.8%** (484/500, +17 questions).
The campaign closed six read-side mechanisms this cycle: answer shape (`AUDIT-ANSWER-SHAPE.md`),
commitment re-ask (`AUDIT-COMMITMENT-AXIS.md`), MR enumeration
(`AUDIT-MR-ENUMERATION-FEASIBILITY.md`), per-question routing (`PREREG-PER-QUESTION-ROUTE.md`),
extraction (`MEASURE-COMPETITOR-MATCHED-MODEL.md` §362), and the reader model
(`AUDIT-READER-AXIS-ATTRIBUTION.md`).

The question: **if every one of these worked perfectly on every question it could touch, would the
union of their reachable wrong answers cover the +11 / +17 gap?** The answer is no.

| quantity | value | reading |
| --- | ---: | --- |
| read-side dispatchable ceiling (union, dedup) | **7** | upper bound, assumes 100% conversion |
| gap to Synap 95.6% | **11** | ceiling below gap — unreachable |
| gap to ContextStream 96.8% | **17** | ceiling far below gap |
| wrongs no priced read-side axis can touch | **26 / 33** | the gap is elsewhere |

`tools/combined-ceiling-audit.py` recomputes this from any report; verdict **closed**.

## 2. Per-axis reachable population on the adopted arm

Only three axes have a per-question population the product's own classifiers will name. The other
three failed at the mechanism level and contribute zero.

| axis | reachable wrongs | layer | own gate (already proven) |
| --- | ---: | --- | --- |
| shape (C-cards render) | 1 | read-side dispatchable | criterion 3 > ceiling 1 — unreachable |
| commitment (re-ask) | 2 | read-side dispatchable | lift 0.4pp < 0.9pp resolution — undetectable |
| MR enumeration (ledger) | 4 | read-side dispatchable | gate 6 > population 4 — unreachable |
| route | 0 | mechanism | 92.2% have no text-only signal |
| extraction | 0 | mechanism | 73× tokens, no accuracy gain |
| reader | 0 | mechanism | strong reader −7.20pp |

The three named populations are **disjoint on this arm** (union 7 = 1 + 2 + 4), so the ceiling is
not inflated by overlap. `37f165cf` is a commitment target and also appears in MR's *numeric-
excluded* set, but that set is not the enumeration mechanism's target (§13.333.1), so it is counted
once.

## 3. What is deliberately NOT in the ceiling

Two categories of wrong answer are real but are not read-side dispatches. Counting them would
claim the gap is reachable by "another prompt" when it is not.

- **Write-side store slots.** Three `KU` stale twins have both values in the window; the fix is a
  `supersedes` edge in the store (`cortex-core` has the slot, `cortex-memory` does not import it).
  `MEASURE-KU-STALE.md` §7 closes the read side: `mark` and `drop` were both withdrawn, and two
  `conflicts:true` dispatches were rejected (conversions bought with regressions).
- **Retrieval.** Two `KU` undelivered answers, the non-full-delivery preference questions, and the
  `TR` failures need turns or a date frame that never reached the window. These are retrieval or
  write-path changes, not a reader-side mechanism.

The tool reports these counts in `axisTargets.kuStaleTwin` / `kuUndelivered` with
`inCeiling: false`, so a reader can see them without mistaking them for dispatchable reach.

## 4. The three defects this gate pins down

Each was learned from a paid experiment and is now a regression test.

1. **Layer separation.** In the final mutation, folding the 3 KU stale twins into the ceiling
   moved it 7 → 10 and flipped `test_real_adopted_arm_ceiling_below_synap`. Write/retrieve-side
   populations must not be presented as read-side reach.
2. **Union, not sum.** A question that is both a fully-delivered preference and a prose refusal
   (`_overlap` fixture) counted twice under a plain concatenation (4) and once under the set union
   (3). `test_union_deduplicates_overlap` pins it.
3. **Ceiling is not a gain; gap is in questions.** Each axis's own gate is already proven
   unreachable, so the number is a `theoretical-upper-bound`, never a predicted gain. The gap is
   `need = round(pct·N/100) − correct` (11 / 17 questions), not a 2.2 / 3.4 percentage-point
   difference. Mutating the gap to a pp difference broke four tests.

## 5. TDD and reproducibility

- 12 CLI tests (`tools/__tests__/test_combined_ceiling_audit.py`) + 8 self-test checks.
- Three reverse mutations, each precise: layer (1 test), dedup (1 test), pp-vs-questions (4 tests).
  Restored to 12/12 green.
- Classifiers imported, never copied: MR set-of-items from `mr-residual-census.py` via importlib;
  shape and commitment from the product's mjs modules through the thin
  `tools/combined-ceiling-probe.mjs` adapter. No mock, no network, no clock: given a report the
  JSON is byte-identical forever.

```sh
python3 tools/combined-ceiling-audit.py <report.json>            # table
python3 tools/combined-ceiling-audit.py <report.json> --json     # machine-readable
python3 tools/combined-ceiling-audit.py --self-test
```

## 6. What this does and does not conclude

It concludes that **the gap is not in the six closed read-side axes**: their combined ceiling is
below the Synap gap, and three of the six have zero per-question population. Another dispatch of
any of them cannot close it, at any conversion rate.

It does not conclude that the gap is uncloseable. The 26 residual wrongs are concentrated in write-
side slots, retrieval, and temporal resolution — changes to the store and the evidence window,
not to the reader. The next decision is whether to spend on those architectural paths; that is a
product choice with a different cost profile, and this audit deliberately does not price it.
