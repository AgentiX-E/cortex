# The reranking pair: a scale, three bars, and four decisions, all taken before the numbers

**Status:** decided — written before either dispatch, read on 2026-12-11 and closed by section 5. `§13.115` registers *what* the pair is — a 128-wide
pool with the cross-encoder on, against the same 128-wide pool with it off, everything else at
`tools/arm-config-baseline.json`. It does not fix the **scale**, and a scale chosen after a delta is a
scale chosen to produce one. This file fixes it.

---

## 1. What moves, and what the pair is a pair of

Two dispatches through `benchmark-cortex-memory.yml`, both at `caadeae2` (or the tree this file lands
on), both 500 questions, **two repetitions**, pool width **128 on both sides**:

| | treatment | control |
| --- | --- | --- |
| `cortex_memory_rerank` | `on` | `none` |
| `cortex_memory_relevance_top_k` | `128` | `128` |
| everything else | `tools/arm-config-baseline.json` | the same |

The width is the one field that moves *with* the stage, and §13.115 already says why: Zhipu's
`/rerank` takes 128 documents per call and the index refuses a wider pool at construction rather than
batching it, because `relevance_score` is normalised per call and a batch-local winner can outrank a
true winner while every number still looks plausible. A control at 256 would differ from the treatment
in two fields, and the delta would belong to whichever of them the reader found convenient.

**Two repetitions, not four, and the reason is arithmetic rather than budget.** The reading is the
per-question mean over R runs, so R = 2 resolves a delta of 0.5 questions per question and R = 4
resolves 0.25. `S7`'s threshold is 3 questions over 121, i.e. 0.025 per question — two orders of
magnitude above the resolution at R = 2. A third and fourth repetition buy precision the threshold
cannot use, at 17.16 CNY each. If the delta lands between 2 and 4 anyway, the answer is a larger
cohort, not more repetitions of this one, and that is a different registration.

## 1a. The amendment of 2026-12-11: the endpoint's third limit, and the clip it forces

**Written after the treatment dispatch (`48790866579`) and before any accuracy number was read, and it
moves no bar.** It records a measurement that did not exist when this file was written, and the one
configuration value that measurement forces. The bars in §2 are unchanged, and no number in §3 was
edited.

`§13.115` and §1 above both rest on two published limits -- 128 documents per call, 4,096 characters
per document. There is a third, which the provider does not publish and its gateway enforces: the
**total** of `query` plus `documents` in one call. `probe-quota.yml` measured it on 2026-12-11 with a
four-rung ladder and then a bisection, on English prose (the limit is counted in tokens, so a filler of
one repeated character under-counts it by an order of magnitude):

| rung | documents x characters | total | answer |
| --- | ---: | ---: | --- |
| control | 8 x 200 | 1,600 | `200`, 8 scores |
| typical | 128 x 400 | 51,200 | `200`, 128 scores |
| one long passage | 127 x 400 + 1 x 4096 | 55,296 | `200`, 128 scores |
| **the new clip** | **128 x 768** | **98,304** | **`200`, 128 scores** |
| — | 128 x 800 | 102,400 | `200`, 128 scores |
| — | 128 x 1,000 | 128,000 | `400 {"code":"1214","message":"query+document超长"}` |
| — | 128 x 1,200 | 153,600 | `400 1214` |
| the registered clip | 128 x 4,096 | 524,288 | `400 1214` |
| a repeated passage | 128 x 200, last one repeats the first | 25,600 | `200`, 128 scores -- no de-duplication |
| an empty passage | 128 x 200, one empty | 25,600 | `200`, 128 scores -- an empty document is accepted |
| a model that does not exist | 8 x 200, `rerank-2` | 1,600 | `400 1211 模型不存在` (and `1214` above it: the length check runs first) |

**What that means for this pair.** The registered per-document clip of 4,096 allows a full pool of
**524,288** characters -- four to five times the cap, so the clip was never a bound on the call at all:
a question whose 128 retrieved turns averaged 1,000 characters was refused outright. Smoke
`48781032069` lost **4 of 12** questions to it and reported the registered assembly failure:

> **Assembly failure, not a null result.** 4 of 12 invocations returned nothing usable...

and the loss is not noise. The pool runs long exactly on the multi-session questions `S7` reads, so the
questions that lost the stage are the ones the stage exists for, and a delta read across them would be
biased against the capability this pair was registered to measure.

**The configuration.** `CORTEX_MEMORY_RERANK_MAX_DOCUMENT_CHARS` is **768**, which makes a full pool
98,304 characters -- under the 102,400 the endpoint accepted, with 4% margin for the query. It costs a
turn longer than 768 characters its prefix, which is the mechanism `§13.115` already registered and
counts: `clipped` said how often the ordering judged one, and the reader still sees the whole turn. The
same value is declared in all three workflows that speak to this endpoint, because an artifact whose
`rerank.bounds.maxDocumentChars` differs from the arm's is a different configuration read as the same
one.

**The evidence that it works, in the order it arrived.** The second smoke (`48790056886`, 6 questions x
2 passes, the same shape as the first) reports `calls 12`, `pairs 1536`, **`fallbacks 0`**,
`changed 12 (100.0%)`, `clipped 422`. The first smoke at the 4,096 clip reported `fallbacks 4`,
`changed 8`, `clipped 8`. Nothing else moved between them, so the clip is the difference, and 27% of
passages being judged on a 768-character prefix is the price.

**What this amendment does not do.** It does not change bar 1. `fallbacks = 0` still has to hold over
500 questions, and a transient throttle over four times as many calls is still a possible failure --
the smoke proves the configuration can reach zero, not that it will. If `fallbacks > 0` the decision is
§3's first: fix the call and re-dispatch, and nothing else in this document is read.

## 1b. The confirmation extraction of 2026-12-12, and one prompt that moved

**Written while the confirmation's control side was still running, and it moves no bar.** The pair in
§2/§3 was read from one extraction per side. A second extraction of the treatment at `101fd7ac`
(`48917346674`) was dispatched to check that the reading is not a property of that draw. Its control
(`48922111488`, the same arm at `k = 128` without the stage, the same commit) was dispatched before any
number below was read, and **its numbers are not in this document**: what follows is the treatment side
and one instrument finding, and the delta is `tools/rerank-stage-reading.mjs`'s to publish when both
sides exist.

**Bar 1, second extraction.** `census.calls 1000`, `pairs 128,000`, `degraded 0`, `changed 1000`,
`clipped 31,430`, `chars 46,396,910`. A full 500-question x 2-pass arm with **zero** fallbacks, for the
second time and at a fresh set of 1,000 calls -- so the 768-character clip is not a lucky run. The two
extractions agree on the shape and not on nothing: `clipped` is 24.6% of pairs here against the 27.5%
the smoke projected, and mean payload is 362 characters per pair, which is why a 768 clip is a bound
only 24.6% of the time.

**The accuracy, against the extraction in §2.** Published `472/500` (94.40%) over one repetition,
`477/500` (95.40%) over the second, mean **94.90%**. The first extraction read 94.10%. The two draws
therefore differ by 0.80 pp -- and this arm's own two passes differ by 5 questions (1.00 pp), so the
confirmation is closer to the original than the original's passes are to each other. No conclusion in
§3 depends on a number this run could not reproduce.

**The instrument finding, which is the reason this section exists.** `repeat identity` reports
`499/500`: question `6613b389` (`TR`) was handed **two different prompts** across the two passes. The
first extraction reported `500/500`. The arm's evidence order is decided by Zhipu's `/rerank`, a hosted
cross-encoder: its logits are not bit-reproducible across calls, two candidates swap at a near-tie, and
the reader receives the same passages in a different order. The treated prompt is therefore a random
variable at the 0.2% level, and the previous gate -- which reads *any* movement as the arm
contradicting itself -- was reading a property of the stage as a defect of the arm.

The repair is arithmetic rather than a widened bar, and it is in `tools/repeat-identity.mjs`:

- the exemption is available **only** to an arm whose artifact records an off-process order stage (a
  `host`, which `local` reranking by construction does not have) -- an arm without one fails on any
  movement at all, because it promised there would be none;
- movement is tolerated only when **every capability's** moved count is below the smallest bar the pair
  is judged by, passed as `--moved-cap 2` from the workflow that knows the bar (`not below -2` on any
  capability, §2);
- the bound is printed either way: one moved question is worth `100 / 500 = 0.20 pp`, and a
  `::warning::` states the count, the stage and the bound.

**What this does not license.** It does not make a moved prompt harmless in general: 0.20 pp is below
the resolution of every bar in §2, and a movement that reached 2 questions in one capability would fail
the gate again. It also says nothing about whether the stage is *good* -- §3's decisions are unchanged,
and `S7`'s reading of +0.50 multi-session questions stands at decision 4.

## 2. The bars

| # | bar | value | where it comes from |
| --- | --- | --- | --- |
| 1 | `census.fallbacks` | **0** | `S6`, an invariant: `rerankHits` degrades to the retrieved order on a thrown request, a short reply or a non-finite score |
| 2 | `delta.multiSession` | **≥ +3 questions** | `S7` |
| 3 | every other capability | **≥ −2 questions** | `S7`'s `onMiss`: a stage that buys three multi-session questions and loses three temporal ones has moved the order without improving the answer |

Bar 1 is checked first and it is not a formality. The account carrying the reranker is the same one
whose embedding quota has answered 429 before; an endpoint that refuses every call produces 500
fallbacks and the *same accuracy* as a cross-encoder that agreed with the retriever on every question.
That is why a fallback is an assembly failure rather than a null result, and why the delta is not
published when one occurs: `tools/rerank-stage-reading.mjs` writes `census` and refuses `delta`.

## 3. The decisions, in the order they are applied

1. **`fallbacks > 0`** → fix the call and re-dispatch. Nothing else in this document is read.
2. **`changed = 0`, `fallbacks = 0`** → the cross-encoder agreed with the product's own fusion on all
   500 questions. The stage does not ship, and the finding is that this corpus at this pool width
   leaves nothing to reorder — a result, not a missing measurement.
3. **`delta.multiSession ≥ 3` and bar 3 holds** → adopt `rerank: on` and re-run `S1` at four
   repetitions, because a stage that adds accuracy and cost has to be read on the same two axes as the
   arm it joins. Adoption is not automatic on this pair: the joint reading is `C3`'s question and it
   is answered by the re-run, not by this delta.
4. **`0 < delta.multiSession < 3` or `delta ≤ 0`** → the stage does not ship. Which of the two it is
   changes the sentence, not the decision: a stage the strongest published pipeline needs and this arm
   does not is a difference in corpus or in what is being reranked, and both are findings about this
   arm rather than reasons to keep paying for the stage.

## 4. What this pair cannot say

- **What the stage costs.** `usageBySide` counts chat completions; a `/rerank` call is neither. The
  census carries `pairs` — `(question, passage)` pairs scored — which is the quantity a per-token
  rerank price multiplies, and the bill is computed from it separately in the tracking report. A pass
  here is an accuracy reading and is labelled as one.
- **Whether 128 is the right width.** Both sides are 128, so the pair is silent about the width by
  construction. `S14` and the registered arm's 256 remain the width evidence, and a 128-wide adoption
  would need its own control at 128 against the shipped 256.
- **Anything about the reader.** Same reader, same judge, same prompt on both sides — the delta is the
  ordering the reader was shown, and no part of it is the reader's.

## 5. Result

Read by `tools/rerank-stage-reading.mjs` from run `48790866579` (treatment) and run `48909071621`
(control), 500 questions x 2 passes, `k = 128`, the stage the only departure:

| # | bar | what it read | verdict |
| --- | --- | --- | --- |
| 1 | `census.fallbacks` = 0 | 0 of 1,000 calls; `changed` 1,000; `clipped` 31,430 | holds |
| 2 | `delta.multiSession >= 3` | **+0.50** (121 questions) | **fails** |
| 3 | every other capability `>= -2` | `IE +5.00`, `KU +1.50`, `TR 0`, `ABS 0`, overall **+7.00** | holds |

Section 3 decision 4 applies: `0 < delta.multiSession < 3`, so the stage does not ship as a default.
The seven questions it bought were bought on `IE`, which bar 2 never named -- that observation is what
`PREREGISTRATION-RERANK-OVERALL.md` re-registers, and its confirmation pair reads `MR` at +3.00, on a
fresh draw, which is the bar and not a replication of it. Decision 4 therefore stands: a second draw
that lands exactly on a bar does not turn a fail into a pass, and the re-read at four repetitions
(`run 48925857293`) is what would.
