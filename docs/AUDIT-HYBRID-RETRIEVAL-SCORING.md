# Hybrid Retrieval Scoring (mem0 replication)

**Status**: architectural replication, arithmetic core only. Not wired into the
shipping retriever or any runner; the token/recall gains are hypotheses, not
published Cortex figures. No accuracy, cost or chart number in this repository
changed.

## Why this exists

This is the third architectural mechanism after SF-AMS (write/survival side)
and HORMA (retrieval reward). Where those decide *what to keep* and *what a good
read looks like*, this one is the read scoring itself: how a retriever combines
semantic similarity with lexical (BM25) and entity evidence into one ranking.

The matched-model pilot at `evidence/mem0-pilot-46529321244/` is the empirical
motivation. On LongMemEval/s/20 with the same DeepSeek reader and judge, mem0
2.2.1's embedding-only path (`infer=0`, no LLM extraction at ingest) reached
**recall@10 = 100% / MRR 0.908 at 1,768 tokens**, against cortex-session's 85% /
0.792 at 33,556 tokens. mem0's answer accuracy there was 60% — the retrieval
was excellent and the reading was the bottleneck, which is exactly why the
retrieval *scoring* is worth replicating in isolation. Our driver already runs
mem0's own code; this module replicates its arithmetic so Cortex can evaluate
and later adopt the same scoring without depending on mem0 at runtime.

## The formulas, faithfully

`packages/cortex-core/src/retrieval/hybrid-scoring.ts` implements the pure
arithmetic of `mem0/utils/scoring.py`. Every score is caller-supplied, so
nothing here calls an LLM, reads a clock or performs I/O.

1. **`bm25SigmoidParams(termCount)`** — mem0 `get_bm25_params`. Longer queries
   produce higher raw BM25, so the sigmoid midpoint rises with term count:
   `≤3 → (5.0, 0.7)`, `≤6 → (7.0, 0.6)`, `≤9 → (9.0, 0.5)`,
   `≤15 → (10.0, 0.5)`, `>15 → (12.0, 0.5)`. Zero terms fall back to one.
2. **`normalizeBm25(raw, {midpoint, steepness})`** — the logistic map
   `1 / (1 + exp(−s·(raw − mid)))` into `[0,1]`, with the exponent clamped to a
   safe band so extreme raw scores saturate to 0/1 without NaN.
3. **`scoreAndRank(candidates, bm25, entity, options)`** — mem0
   `score_and_rank`. For each candidate:

   > `combined = min((semantic + bm25 + entity) / maxPossible, 1)`

   where `maxPossible` is the **global** sum of active-signal weights — semantic
   always 1, `+1` if any BM25 score is present, `+ENTITY_BOOST_WEIGHT (0.5)` if
   any entity boost is present (giving 1 / 1.5 / 2 / 2.5). Candidates whose
   **semantic** score is below `threshold` (default `0.1`) are dropped *before*
   fusion — a high BM25 cannot rescue an under-floor semantic match. Results
   are sorted by combined score descending, ties broken by original candidate
   order, and truncated to `top_k` (default 20). `explain: true` attaches a
   `score_details` breakdown.

### Guards that are load-bearing

- The threshold gate runs **before** fusion. Moving it after fusion was one of
  the two reverse mutations and a dedicated test caught it: otherwise a low
  semantic match with a high BM25 would leak into the ranking — precisely the
  false-positive class the gate exists to prevent.
- `maxPossible` is chosen **once per call**, not per candidate. A per-candidate
  divisor would rescore every candidate by a different denominator and make the
  ranking incomparable.
- `Math.exp` overflow and non-finite scores are handled explicitly: a `NaN`
  score would otherwise survive every `sort` comparison and poison the whole
  ranking. `top_k` rejects booleans and non-integers, matching mem0's validation.

## Method and evidence

Strict TDD, no mocks. The 27 tests in
`packages/cortex-core/src/__tests__/hybrid-scoring.test.ts` were first run
against a deliberately wrong stub (**24 failed**), then against the real
implementation (**27 passed**). Two reverse mutations were applied and each was
caught: removing the pre-combination threshold gate failed the high-BM25 rescue
test; removing the clamp at 1.0 failed the clamp test. Coverage is
**100/100/100/100** (70 statements, 59 branches, 6 functions). The full gate
`pnpm check` exits 0.

Three functions, one weight constant and five types are exported from the
`cortex-core` barrel and registered in `tools/export-census-baseline.json` under
`hybrid-retrieval-scoring-api` as honest debt: a deployment must name the
shapes it passes and reads, and no shipped harness fuses its retrieval with
these primitives yet.

## Scope and non-claims

This is a **mechanism replication**, not an accuracy result. There is no
registered ablation showing the scoring improves Cortex's accuracy or token
cost on/off. The `100% recall / 1,768 tok` figures belong to mem0's run in *our*
pilot harness, on a 20-question sample, and are not mixed into Cortex's 93.40%
headline. Inputs (semantic, BM25, entity scores) are injected; this module does
not compute embeddings or BM25 itself. The default answer path, prompt bytes
and every published number are unchanged.

Relation to the other work: SF-AMS decides what to *keep*, HORMA defines the
*reward* a good read should maximise, and this module is the *scoring* that
ranks a read. All three are complementary and none enters the default answer
path without a registered ablation.
