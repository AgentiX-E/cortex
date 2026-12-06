# The numeric census: what the 19 wrong numeric answers actually are

The tracking report (§236.123) proposed a third numeric axis from a by-eye count of one artifact: five
refused questions, four of them "direct-value/relational", three recoverable, which would carry the
multi-session route past the strongest competitor. This document replaces that count with a tool, and
the tool disagrees — first in the direction the report assumed, then in the opposite direction, which is
the part that changes the plan.

    node tools/numeric-census.mjs --report <ablation-report.json> [--json]

The tool emits one row per numeric question: the shape the **shipped** classifier gives it, the verdict
the artifact recorded, whether the gold was delivered (`carried/total`), and whether the gold's own
literal appears in the delivered window. No model call, no embedding call, no network request: a report
produces the same numbers every time.

## 1. Why the shape vocabulary is two, not four

The arm routes on `classifyAggregationKind` in `cortex-eval` — `derivation` or `enumeration` — and
`cortex-memory` ships a byte-equivalent copy held in place by `question-shape-parity.test.ts`. The
four-class vocabulary the earlier count used (`direct-value` / `relational` / `aggregate` /
`entity-count`) does not exist in the product, so a census scored in it describes the analyst. This tool
imports the shipped classifier instead of re-spelling its patterns, because a second classifier is how a
reach report comes to describe the dispatcher.

## 2. What run `46416614554` contains

121 multi-session questions on the registered arm (`ask: verbatim-acts`,
`promptContract: evidence-blocks-unsourced`), 100 correct. 109 have a numeric gold; 19 are wrong, 6 of
them refused.

| shape | correct | wrong, answered | refused | empty |
| --- | ---: | ---: | ---: | ---: |
| `derivation` | 23 | 0 | 3 | 0 |
| `enumeration` | 67 | 12 | 3 | 1 |
| **total** | **90** | **12** | **6** | **1** |

Two corrections to §236.123, both mechanical:

- **3 of 6 refusals are `derivation`-shaped, not 4 of 5.** The earlier count had five refusals because
  it counted only answers that rendered the abstention token; `46a3abf7` returned an empty answer, which
  this tool files as `empty` because the artifact has no evidence the reader refused.
- **None of the six is a "direct value" question.** Every one needs arithmetic over two delivered
  quantities except `a1cc6108`, which needs one quantity that was never delivered.

## 3. The counting residue: 13, and it is already spoken for

`N3` — wrong `enumeration` questions whose gold was **fully** delivered — is **13**. The two registered
counting axes claim 10 (undercount) + 3 (overcount) = **13**. The coincidence is the finding: **if both
axes land as claimed, they consume the entire full-delivery enumeration residue**, and a third counting
axis has no population left. That is why every enumeration attempt since has moved ≤1 question.

## 4. The six refusals, read one at a time

`literalDelivered` in the tool's output is a *quote* test, so it reads `false` for a derived gold even
when every operand is in front of the reader. Operand reachability is therefore checked here by hand,
against the delivered text, one question at a time:

| id | gold | shape | operands in window | what is missing |
| --- | --- | --- | --- | --- |
| `d905b33f` | `20%` | derivation | **yes** — `$30` and “got the book for `$24` after a discount” | the reader found `$30`, declared the sale price absent, and declined |
| `c18a7dc8` | `7` | derivation | **yes** — "32-year-old" and "completed at the age of 25" | nothing; the subtraction was never attempted |
| `a4996e51` | `50` | enumeration | **yes** — "usually work 40 hours" + "increase … by 10 hours weekly" | the classifier never saw it as derived, so no operand step ran |
| `37f165cf` | `856` | enumeration | **yes** — 440 pages and 416 pages | nothing; two counts were never added |
| `60bf93ed` | `5 days` | enumeration | **yes** — `1/15` and "arrived on `1/20`" | nothing; the date difference was never taken |
| `a1cc6108` | `11` | derivation | **no** — Alex is 21, the user's age is absent | a turn that was not delivered |

> **Five of the six refusals are arithmetic over text that was in front of the reader.** The earlier
> framing — that the failures were shape misclassification of "direct values" — was wrong in the
> opposite direction: there is no quoting failure here at all, and only one retrieval failure.

## 5. The arithmetic that decides the axis

The two counting axes saturate the multi-session route at 90.91%. Recovering five of these six is
`5/121 = 4.13` points, landing at **95.04%**, above the strongest reported competitor on this route
(92.6%). Recovering only the two the shipped classifier already calls `derivation` is `1.65` points,
landing at **92.56%** — a rounding error below the bar, which is precisely the shape of the last five
rounds.

So the axis is not "a new prompt contract". It is **the population**: widening the derivation test to
recognise an increase (`by 10 hours weekly`), a sum of two stated counts (`the two novels`), and an
elapsed interval (`how many days did it take … after`) routes five questions into the `operands` block
that today reads the enumeration block. `§13.166` measured the `operands` block on the *old* population
and found nothing; a population change is a different experiment, and its ceiling is now an arithmetic
fact rather than an assumption.

## 6. The instrument defect this found in the artifact

`46a3abf7` delivered 204 turns with `windowComposition.offered: 0` — not one delivered turn carried a
score, so 48,389 characters were spent in arrival order. The artifact cannot say whether the index
scored nothing (empty pool) or scored turns nobody delivered (disjoint pool), because `SearchCensus`
reported the width `k` a search *may* fill and never what it *did* fill.

`SearchCensus.pool` closes that: the number of hits the most recent search returned, `null` before the
first one. `null` rather than `0` because zero is a retrieval that ran and found nothing — the finding —
and "no retrieval yet" is the absence of one.

## 7. What this changes about the plan

The next numeric step is a **cheap** dispatch, not a ¥22 one: five known questions, four rounds, and the
question is whether a widened derivation test plus the existing `operands` block converts them. That is
bounded by the population the artifact already fixed, so its cost is a function of six questions rather
than of five hundred.
