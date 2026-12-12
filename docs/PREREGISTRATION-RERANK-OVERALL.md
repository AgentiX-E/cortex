# The rerank stage, registered a second time: for the whole cohort and not for multi-session

**Status:** decided. Read on 2026-12-12; section 3 decision 2 was taken -- both bars hold, the stage
is a measured treatment on the overall cohort, and `S1` is re-read at four repetitions with
`rerank: on` and `k=128`. Adoption is not taken and is not licensed by this pair.

## 0. The reading, and the two draws side by side

Both columns are `all-runs` means over the two repetitions, which is the estimator the bars are stated
on; the confirmation's levels are given so the arithmetic can be checked without the artifact.

| capability | questions | pair A delta | confirmation: no stage -> stage | confirmation delta |
| --- | ---: | ---: | --- | ---: |
| IE | 150 | +5.00 | 94.00% -> 99.00% | **+7.50** |
| KU | 72 | +1.50 | 92.36% -> 92.36% | 0.00 |
| MR | 121 | **+0.50** | 88.43% -> 90.91% | **+3.00** |
| TR | 127 | 0.00 | 94.09% -> 94.09% | 0.00 |
| ABS | 30 | 0.00 | 100.00% -> 100.00% | 0.00 |
| **overall** | **500** | **+7.00** (92.70% -> 94.10%) | **92.80% -> 94.90%** | **+10.50** |

Bar 1: `fallbacks 0`, both draws, 1,000 calls each. Bar 2 (`> +5`): **+10.50**, holds. Bar 3 (every
capability `>= -2`): the smallest is `0.00`, holds. By §3 decision 2 the stage is a measured treatment
on the overall cohort and the next dispatch is `S1` at four repetitions, `rerank: on`, `k = 128`.

**What the two draws disagree about, stated because it is the interesting part.** `MR` reads +0.50 in
pair A and **exactly +3.00** here, which is the bar itself. The treated arm's own passes differ by 5
questions and the two draws differ by 4, so a 2.5-question swing on one capability is inside this
arm's noise: the confirmation does not establish that the `MR` effect is 3, and it does not refute
that it is 0.5 either. `PREREGISTRATION-RERANK-PAIR.md`'s decision 4 (does not ship as a default)
therefore stands unamended, and the `S7` cell stays `fail`. What the two draws *do* agree on is
where the gain lives: `IE`, +5.00 and +7.50 of +7.00 and +10.50, with `TR`, `KU` and `ABS` unmoved
in both.


## 1. Why a second registration exists

`PREREGISTRATION-RERANK-PAIR.md` registered one bar that mattered: `delta.multiSession >= 3`, on the
hypothesis that a cross-encoder's value to this arm would show up on the multi-session questions, which
are the ones the room truncates and the ones `S3` is short on. Pair A (`48790866579` treatment,
`48909071621` control, both `k=128`, 500 questions x 2 passes) read:

| capability | questions | no stage | stage on | delta (questions) |
| --- | ---: | ---: | ---: | ---: |
| IE | 150 | 94.67% | 98.00% | **+5.00** |
| KU | 72 | 89.58% | 91.67% | +1.50 |
| MR | 121 | 88.84% | 89.26% | **+0.50** |
| TR | 127 | 94.09% | 94.09% | 0 |
| ABS | 30 | 100.0% | 100.0% | 0 |
| **overall** | **500** | **92.70%** | **94.10%** | **+7.00** |

by the registered decision 4, the stage does not ship: `delta.multiSession` was **+0.50** and the bar
was 3. Every capability stayed above the floor (`S7`'s second condition), so the failure is a failure of
magnitude on the bar's own axis and not a trade.

That decision was written on a premise — that a stage which pays for itself anywhere would pay for
itself there. The premise was wrong, and the wrongness is the reason this file exists: **the stage
bought seven questions and none of them were the seven the bar named.** The bar was not misapplied; it
was answered, and the answer was no. What it cannot do is describe the thing that did happen, and a
+1.40 point gain at an unchanged reader bill is too large to leave as a remark in a tracker.

## 2. What is registered

A **confirmation pair**, on fresh draws: two dispatches, treatment `rerank=on` and control `rerank=none`,
both at `relevanceTopK: 128`, 500 questions, **two repetitions each**, the same reader (`deepseek-chat`),
the same judge (the reader grades), the same prompt and the same rooms as pair A. Nothing else moves.

| # | bar | value | why this value |
| --- | --- | --- | --- |
| 1 | `census.fallbacks` | **0** | `S6`'s invariant, unchanged from pair A: a degraded invocation is an assembly failure, not a small delta |
| 2 | `delta.overall` | **>= +5 questions** | pair A read +7.00 of a possible 500. The bar is more than half of it, chosen before the draw and not moved after: two thirds of an observed effect is the largest confirmation that is still a confirmation |
| 3 | every capability | **>= -2 questions** | `S7`'s floor, for `S7`'s reason: a stage that buys seven questions and loses three elsewhere has moved the order without improving the answer |

Bar 2 is phrased over **questions**, the unit `S7` used, so the two pairs are readable side by side.
The overall figure in the table above is `+7.00`; the per-capability rows sum to `+7.00` as well, because
each row is `delta x n` on its own denominator and the overall is the same sum over 500. The bar is on
the overall; the capability rows are there to say where it came from, and in pair A it came from `IE`
(`+5.00` of `+7.00`).

## 3. The decisions

1. **`fallbacks > 0`** — the pair is an assembly failure (§13.115). Fix, re-dispatch, read nothing else.
2. **Bar 2 and bar 3 hold** — the stage is a **measured treatment on the overall cohort**, and the
   registration that follows is `S1` re-read at four repetitions with `rerank: on` and `k=128`, because
   a stage that adds accuracy has to be read on the same axes as the arm it would join (`C1`, `C3`).
   Adoption is still not automatic: the re-run is what licenses changing a default, and it costs money.
3. **Bar 2 fails** — pair A was a draw from a population whose mean is smaller than it looked, and the
   finding is that this corpus at this width gives the stage about nothing. The stage stays a supported
   option and not a default, and `PREREGISTRATION-RERANK-PAIR.md`'s decision 4 stands unamended.
4. **Bar 3 fails while bar 2 holds** — the stage moved accuracy from one capability to another. That is
   not a treatment on the overall cohort even if the total rose, and the row would be a numerator that
   hides a trade; treated as a failure of bar 2 for the purpose of adoption.

## 4. What this pair cannot say, stated before it runs

- **What the stage costs in money.** The census counts calls, pairs and characters; no artifact carries
  a CNY figure for the stage, and none will. The reader bill is the priced axis and the stage's payload
  is reported beside it (`characters sent`, `per question`) so a reader can apply their own vendor rate.
- **Whether the effect is the cross-encoder or the width.** Both sides run `k=128`; the comparison to
  the registered arm (`k=256`, no stage, 93.05%) is two variables and is not a bar here.
- **That the effect generalises beyond LongMemEval-S.** One suite, one reader, one vendor's reranker.
- **That `IE` is the mechanism.** Pair A's gain concentrated in `IE`, and a capability is a label the
  dataset applies rather than something this instrument observes. The bar is therefore on the cohort.

## 5. Cost, in advance

Two dispatches x 500 questions x 2 repetitions, reader only: **about 17.20 CNY** at the rate the two
pair A dispatches actually billed (`8.60` each, of which the reranker's own tokens are not on the
provider's usage block). No embeddings are re-bought: both sides reuse the arm's store.

## 6. Result

The confirmation pair is `run 48917346674` (treatment, `101fd7ac`) against `run 48922111488` (control,
the same commit), 500 questions x 2 passes, `k = 128`. Read by `tools/rerank-stage-reading.mjs`, which
writes `census`, `delta` and `verdict` from the two artifacts and refuses a pair whose corpora differ:

| bar | what it read | verdict |
| --- | --- | --- |
| `fallbacks = 0` | 0 of 1,000 calls, `changed` 1,000 of 1,000, `clipped` 31,430 | holds |
| `delta.overall >= +5` | **+10.50** (92.80% -> 94.90%) | holds |
| every capability `>= -2` | smallest is `0.00`; `IE +7.50`, `MR +3.00`, `KU`, `TR`, `ABS` 0.00 | holds |

By section 3 decision 2 the stage is a measured treatment on the overall cohort and the follow-up is
the `S1` re-read at four repetitions, `rerank: on`, `k = 128` (`run 48925857293`). **Adoption is not
taken here** and this result does not license it; what licenses a default is that re-read, and the
`MR` disagreement in section 0 is why the re-read is the next spend rather than a formality.
