# Design: six defects where a measurement path fabricated a value or lost an identity

## The common shape

Six defects were found by reading the scoring, caching and cost paths directly rather than by
adding another boundary guard. In every one, a value that should have been **measured** was replaced
by a convenient constant, or an **identity** that should have partitioned a cache was dropped. None
changes the answer a user sees directly; all of them change a number a report prints or a call a bill
is charged, which is the class of defect most likely to survive a green test suite and then mislead a
decision.

Each fix was driven by a red test written against the real function, a green fix, and a reverse
mutation that restored the defect and confirmed the test failed again.

## 1. Reranker: a closed brace in reasoning discarded the real vector

`parseListwiseScores` rejects an array that is a value inside a JSON object, because a keyed payload
carries no positional guarantee. The guard asked whether a `{` appeared *anywhere* before the array
(or a `}` anywhere after it). A reasoning model that emitted `{"scores": [...]}` while thinking and
then closed the object before stating its conclusion had its final array treated as an object member.
The bucket was dropped, the pipeline fell back to input order, and the A/B read "reranking does not
help" when reranking never ran.

The guard now measures **containment**: `objectDepthAt` counts unclosed `{` up to the array. A
balanced earlier object is decoration; only an array still inside an open object is rejected. Both
the earlier object-member tests and the new reasoning test pass.

## 2. Judge cache: a verdict crossed from one LLM into another

`createLlmJudge` memoised verdicts by prompt in one module-global map. A re-grade binds a different
model (`CORTEX_JUDGE_MODEL`); the second judge hit the first judge's verdict, never called its own
LLM, and a judge-sensitivity reading reported a gap that had not been measured.

The cache is now a `WeakMap<LLM, Map<prompt, verdict>>`. Reuse survives within one judge (the repeated
triples across ablation runs, so the bill does not grow), while two judges on different LLMs cannot
read each other's verdicts. `clearJudgeCache` rebinds the whole table, preserving its global clear
semantics on a structure a `WeakMap` cannot enumerate.

## 3. Abstention confidence: all-negative similarity reported as zero

`maxHitScore` seeded its maximum at `0`. When every retrieved turn was anti-parallel to the question,
the true best cosine was negative but the function returned `0`. At a threshold of `0` — the value
the dispatch uses — the system answered a question for which it had only contradictory evidence and
wrote a confidence into the decision trace it had never measured.

The maximum now seeds from the first hit and can be negative. The empty-hit case still returns `0`,
because `respondWith` handles an empty `retrieved` separately and no caller compares the score when
there was no evidence.

## 4. Cost density: char/token divided by one run while apportionment used four

`costPerCapability` resolved `runs` correctly (mask first, declared count as fallback), but computed
`charsPerToken` with a hardcoded `repeats = 1` whenever no per-run mask was present. For a flat
correctness artifact declaring four runs, the density read `0.96` while `totalQuestionRuns` below it
multiplied by four — two numerators disagreeing in the same report. The density now uses the same
resolved `runs` as the apportionment.

## 5. Self-consistency: a split vote always reported a 1/n agreement

`voteAnswers` defines `agreement` as the largest share that agreed. On a split it hardcoded `1`,
so a two-of-five plurality read as `1/5` instead of `2/5`, and the reading was a constant regardless
of the actual distribution. The largest count is now tracked independently of the strict-majority
winner and used for `agreement`; on a split the fallback `chosen` is still the first pass, which need
not be the answer holding the largest share.

## 6. Embedding memo: two concurrent misses paid twice

`EmbeddingMemo.embed` de-duplicated texts within one batch and across completed calls, but two calls
that arrived before the first miss was written to the store both saw a miss and both called the
upstream embedder. A content-addressed memo that only settles after the network round trip needs an
in-flight table.

Each pending miss now registers a shared batch promise before the upstream call; a concurrent caller
joins that promise instead of starting a second batch. The owner awaits the batch (so a failure is
handled once); a joiner awaits a per-text promise derived from it. A noop catch on the derived promise
prevents an unhandled rejection when nobody joins, without hiding the error from a real joiner.
Joined texts count as `batchRepeats` — a repeat that cost nothing — so the counter partition
`storeHits + batchRepeats + embedderCalls === textsAsked` still holds. In-flight entries are removed
in `finally`, so a failed batch does not poison a retry.

## What was deliberately not changed

- The reranker still rejects a genuinely open object member; only *closed* earlier objects are now
  decoration.
- The judge still burns no extra call for a repeated triple within one LLM; isolation is per model,
  not per judge instance.
- `respondWith`'s empty-`retrieved` branch still reports `top1Score = 0`; the negative fix applies
  only when there was evidence.
- The cost artifact's `repetitionsMeasured` flag still reports whether a mask existed; only the
  density arithmetic changed.
- `voteAnswers` still requires a strict majority to elect a winner; only the reported share of a
  split changed.
