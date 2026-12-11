# The reranking pair: a scale, three bars, and four decisions, all taken before the numbers

**Status:** pending — written before either dispatch. `§13.115` registers *what* the pair is — a 128-wide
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
