# Measuring this store inside Supermemory's MemoryBench

`E4`. The adapter lives in `tools/memorybench-adapter/`; the job that compiles it lives in
`.github/workflows/benchmark-memorybench.yml`. This document is about the **scored** half of that workflow:
what it measures, what it refuses to measure, and what one dispatch costs.

## 1. Two jobs, and why they are not one

| job | trigger | calls a model | produces | cost |
| --- | --- | --- | --- | --- |
| `adapter` | every push touching the adapter | no | a type-check against **their** `Provider` interface, and a smoke of the store | ¥0 |
| `scored` | `workflow_dispatch` only | yes -- one answer call and one judge call per question | `accuracy`, `memscoreComponents.contextTokens`, `report.json` | ¥1-3 at 20 questions |

They are separate because a commit is not an experiment. Folding the score into the conformance job would
make every adapter edit a bill and would make a red job ambiguous: a type error and a bad answer would
arrive as the same signal.

## 2. One reader, both roles

The harness builds two OpenAI clients -- `src/orchestrator/phases/answer.ts` generates the answer,
`src/judges/openai.ts` grades it -- and both default to `api.openai.com`. The scored job patches both call
sites with an assertion and points them at `MEMORYBENCH_OPENAI_BASE_URL`, which the job sets to the
DeepSeek endpoint. `OPENAI_API_KEY` is read from the organisation secret `DEEPSEEK_API_KEY`; no credential
appears in the workflow, and the test that says so is a scan, not a review.

Answer and judge are the **same** model on purpose. This repository has measured a reader swap on a fixed
memory system at **+10.64 points** (`M1`, Mastra's own ablation). Two readers in this job would therefore
make the score a measurement of the swap rather than of the store, and the store is the only variable this
instrument exists to move.

The consequence is stated rather than hidden: **the score is not comparable to a published vendor figure
unless that figure used the same reader and judge.** It is comparable to another dispatch of this job.

## 3. The cap is 20, and it is enforced in the shell

`limit` is a dispatch input and the job refuses any value above 20. A default is not a bound; `-l 200` is
one typo away and would cost ten times the priced unit while producing no comparable reading, because
every published MemoryBench number is a full-suite figure and a different subset is a different dataset.

Twenty is the priced unit:

- prompt per question is bounded by the harness's own answer prompt plus the retrieved turns. The
  registered LongMemEval arm delivers 7,326 prompt tokens per question (`C1`), and the bridge in this job is
  lexical, so the retrieved text is the same order.
- 20 questions x (answer + judge + retrieval-eval) is under 300K input tokens and a few thousand output
  tokens on `deepseek-chat`, which prices at **under ¥1**. The published range is ¥1-3 to absorb retries.

## 4. What the number says, and what it does not

`report.json` carries a triple, not a scalar: `accuracy / latencyMs / contextTokens`. The triple is the
point -- a system can beat a verbatim window by spending more context, and a single number hides which of
the two happened.

What one scored run **cannot** say:

1. **It is not a full-suite reading.** 20 of 500 questions is a different dataset from the published 500,
   and no per-question breakdown makes the two comparable. It is a reading of this store under this
   harness, on a subset that is stable across dispatches because `limit` samples the same first twenty.
2. **It is not a competitor comparison.** Comparing against Mem0 or Zep inside this harness means running
   *their* provider with *their* API key, which is a different job with a different bill. What this job
   establishes is that the store can be scored at all under a third-party harness -- the precondition for
   that comparison, not the comparison.
3. **It does not exercise the product's evidence assembly.** The bridge returns admitted turns and never
   answers; the harness writes the answer prompt. The reading is of retrieval, under their reader.

## 5. Reproduce

```bash
# the conformance job, on any branch
gh workflow run benchmark-memorybench.yml

# the scored job: 20 questions, one reader, one bill
gh workflow run benchmark-memorybench.yml -f limit=20 -f benchmark=longmemeval -f confirm=scored

# a three-question probe first, when the pipeline itself is what is in doubt
gh workflow run benchmark-memorybench.yml -f limit=3 -f confirm=scored
```

The report is uploaded as `memorybench-report-<run id>` and the same two fields are printed in the log, so
the artifact and the transcript can be compared.

## 6. Why the adapter is installed twice in one file

The conformance job's checks read the workflow **text** (`tools/__tests__/test_memorybench_adapter_wiring.py`).
Extracting the installation into a composite action would move six assertions about this job into assertions
about a file neither job owns, so the scored job repeats the copy and adds the two base-URL patches. The
duplication is deliberate and bounded to one step.

## 7. A run in flight is readable

`Score` runs the harness in the background and a reader prints the harness's own `checkpoint.json` every two
minutes. Both halves exist because of the same two dispatches: `48306375666` at three LongMemEval questions
and `48327602028` at three LoCoMo questions each sat inside `Score` for over an hour, and neither left one
line saying which phase had spent the time. The second was still there at **170 minutes** on a corpus an
order of magnitude smaller than the first, which is what turned "add a timeout" into "add an instrument".

The checkpoint is written by the harness after every phase transition (`data/runs/<run id>/checkpoint.json`,
`src/orchestrator/checkpoint.ts` at the pinned SHA). The reader,
`tools/memorybench-progress.py`, is a **reader**: it opens no socket, calls no model, never writes to the
file, and exits zero on every path -- an absent checkpoint, a half-written one, a path that is a directory.
A watcher that failed on those would fail the run it was added to diagnose.

```
[progress] run=cortex-memorybench-… status=running questions=3 finished=0 active=ingest oldest=41.2m stale=0.1m
[progress]   q1 phase=ingest ingest=2473.0s
[progress]   q2 phase=ingest ingest=2473.0s
[progress]   q3 phase=ingest ingest=2472.9s
```

Two units, and they answer different questions:

| unit | where it comes from | what it tells you |
| --- | --- | --- |
| `elapsed`, seconds | `durationMs`; else `completedAt - startedAt`; else `now - startedAt` | how long a phase took |
| `oldest`, minutes | the longest-running unfinished phase | how long the run has been stuck in it |
| `stale`, minutes | `now - updatedAt` | whether the file is still moving at all |

`stale` is the field that separates *slow* from *wedged* without a second dispatch: a checkpoint that has
not been rewritten in ten minutes is not working on anything.

A failed phase reports its time and is **not** counted as active. The harness writes `error` and leaves
`completedAt` unset, so the two halves of that have to be split: reporting zero hides the phase that went
wrong, and reporting it as active claims the run is still working after it has decided not to.

The watcher stops on the harness's exit rather than on a tick count, because the harness's wall clock is
unknown before it starts -- which is the entire problem. Liveness is read from `/proc/<pid>/stat` rather
than from `kill(pid, 0)`: a child that has exited but not been reaped still answers the signal, and the
first version of this file watched a finished child for thirty seconds because of it.

The checkpoint is also uploaded, as `memorybench-checkpoint-<run id>`, guarded by `always()` rather than by
success. A run that times out or is cancelled writes no `report.json` and does write one checkpoint per
phase transition, so an upload guarded by success is absent in exactly the run whose evidence is worth
having.

Read it locally without a dispatch:

```bash
python3 tools/memorybench-progress.py data/runs/<run id>/checkpoint.json
# or watch a live local run every 30 seconds
python3 tools/memorybench-progress.py data/runs/<run id>/checkpoint.json --every 30 --pid <harness pid>
```

### The budget the probe needs is a wall clock, not a bill

The `minutes` input (default 15, refused above 180) sets **`timeout-minutes` on the `Score` step**, not on
the job. The difference decides whether a probe leaves evidence:

| where the timeout sits | what happens when it fires |
| --- | --- |
| the job | GitHub cancels the job; the `always()` steps never run; the checkpoint dies with the runner |
| the step | the harness is killed; `Upload the checkpoint even when the score never arrives` runs |

The job-level 180 stays as the ceiling GitHub enforces. The step value has to be below it in the shell,
because a step budget at or above the job's waits for the kill it was added to replace.

This input prices **observation**, not the score. A probe that only needs to know where the first ten
minutes go must not be forced to wait out a full run, and a twenty-question dispatch that intends to finish
passes a larger value explicitly. The two are different questions and now have different numbers.

## 8. Two defects that made an hour disappear, and one that made the answers wrong

Four dispatches produced no score, and the instrument in §7 was built to find out why. It did, and the
answer was not slowness: the run could never have finished. The first number the fixed run produced then
named a third defect -- one that had been invisible because no run had ever reached a question.

### 8.1 The store's total was read as a batch count

MemoryBench ingests **one session per call**:

```ts
for (const session of sessions) {
  const result = await provider.ingest([session], { containerTag })
```

The adapter compared `report.sessions` against `payload.length`. `report.sessions` is this repository's
`ProviderIngestReport.sessions` — *what the store holds now*, one per distinct id, never one per call. The
comparison therefore passed on the first session and failed on the second:

```
error: the bridge ingested 2 of 1 session(s)
```

Every question, at its second session. The failure surfaced as `Ingest failed at …`, which a cancelled run
never published, so it read as slowness for two rounds.

The fix is two numbers, because the caller asks two questions:

| field | question | whose contract |
| --- | --- | --- |
| `sessions` | what does the store hold now | this repository's, and what a report quotes |
| `accepted` | did **this** batch get taken | the caller's — the harness returns ids, not counts |

### 8.2 The child process held the event loop

`CortexProvider` spawns the bridge once and talks over pipes. A pipe is a handle, and a handle keeps the
event loop alive. After the harness wrote its report and printed its score, the process stayed up:

```
{"docs":1,"hits":1}          # printed
EXIT=124                     # still alive at the 40-second budget
```

On a runner that is a job which spends its entire timeout **after** producing a result — no read-back, no
artifact, no log. `Provider` has no `close()`, so nothing in their harness will ever ask; the adapter holds
the child for a request and releases it after the last answer (`ref` before a write, `unref` when nothing is
pending). The `close()` this file already had is for a caller that wants to shut down explicitly.

### 8.3 The session's date is on the session

The first reading that produced a number also produced the diagnosis, in the reader's own words:

> Since the memory timestamp (at) is 0 and represents the conversation date, ...

`byQuestionType` printed `temporal: 3/10`. LoCoMo's `UnifiedSession` carries `metadata.date` — its
`session_N_date_time` parsed to ISO — and its `UnifiedMessage` has **no** `timestamp` field. The adapter built
`at` from `messages.find((m) => m.timestamp !== undefined)`, found nothing, and dated every session of every
conversation to 1970. LongMemEval did not show it because its messages do carry timestamps, which is how a
93.05% arm and a 33.33% arm came from the same adapter.

The fallback stays — an unknown date at epoch 0 keeps a session *before* every `asOf` rather than inventing a
time a temporal question would rank against — but it is the last resort now, not the first field read.

### 8.4 Measured, afterwards

| run | before | after |
| --- | --- | --- |
| local LoCoMo, all 1986 questions / 10 containers | second session threw; process never exited | **3 m 46 s**, `EXIT=0`, `✓ Run complete!` |
| runner, 3 questions, 180-minute budget | cancelled at 111 / 170 minutes, no artifact | **2 m 36 s**, `accuracy=33.33%`, `contextTokens=1967` |
| runner, 20 questions, one conversation | 40.00% (8/20), `temporal 3/10` | **65.00% (13/20)**, `temporal 8/10` |

The 20-question pair is the only comparison in this document that moves one variable. The date mapping is the
only change between the two dispatches (`48377894164` and `48379125662`), the corpus and the reader are
identical, and the result lands entirely in the category the change could reach:

| question type | before | after | Δ |
| --- | ---: | ---: | ---: |
| temporal | 3/10 | **8/10** | **+5** |
| multi-hop | 4/8 | 4/8 | 0 |
| open-domain | 1/2 | 1/2 | 0 |
| **total** | **8/20 = 40.00%** | **13/20 = 65.00%** | **+25.0pp** |

Cost moved by **0.5%** (4,393 → 4,414 context tokens per question): the mapping is not bought with context.
Retrieval moved *down* slightly (`recallAtK` 0.70 → 0.65) while accuracy moved up 25 points, which is the
useful shape — the answers were failing on a date the prompt was given as `0`, not on missing evidence.

The lesson is the one §7 was built around: a step that reports nothing cannot distinguish *slow* from
*broken*, and four rounds were spent on an instrument pointed at a run that had already died at its second
session.





## 9. The floor arrived in another unit's clothes

The 20-question reading in §8.4 is `65.00%`, and the interrogable part of it was not the two categories it
did not move. It was the five questions whose answer began:

> Based on the provided memories, there is no information available to answer the question. (The memories
> list is empty.)

Five of twenty questions were handed an **empty** memory. They could not be answered by any reader. The
fifteen that received evidence scored **13/15 = 86.67%**.

### 9.1 Where the evidence went

Their harness asks for a similarity floor on every search, hard-coded in
`src/orchestrator/phases/search.ts`:

```ts
const results = await provider.search(question.question, {
  containerTag,
  limit: benchmark.searchLimit ?? 10,
  threshold: 0.3,
})
```

`0.3` is a **cosine** floor, because the providers it was written for return cosine. This store's `score` is
`lexicalRelevance`: term overlap in `0..1`, where a correct answer sits near `0.3` and unrelated text sits at
`0`. The bridge compared the magnitudes anyway (`score >= floor`).

The run's own numbers name the defect. Every hit the report kept scored **≥ 0.313**, and the five questions
whose sessions all fell below `0.3` returned nothing:

| question | best score in the store | hits at floor 0.3 | hits at no floor |
| --- | ---: | ---: | ---: |
| "What is Caroline's relationship status?" | 0.283 | 0 | 19 |
| "What career path has Caroline decided to persue?" | 0.170 | 0 | 19 |
| "What activities does Melanie partake in?" | — | 0 | 19 |
| "Where has Melanie camped?" | — | 0 | 19 |
| "Would Caroline still want to pursue counseling …?" | — | 0 | 19 |

### 9.2 The repair, and why it is the sign and not a rescaling

Only the floor's **sign** survives a change of unit. A positive floor says "do not hand me hits that match
none of my query", which is true in cosine and in term overlap alike; the magnitude says "0.3 of a cosine",
which is a statement about a scale this store does not use.

So `search` drops hits scoring exactly `0` when the caller asked for a floor, and returns everything else with
its own score and the caller's own judgement. A rescaling (`s -> 1 - (1-s)^k`) was refused for the reason
`search-index.ts` refuses score fusion: a normaliser fitted to this corpus is a free parameter the benchmark
would then be measuring.

Of the five providers bundled with the harness, only `supermemory` — their own cloud, whose search is a cosine
index — reads `SearchOptions.threshold` at all; `filesystem`, `rag`, `mem0` and `zep` ignore it. This is the same
refusal, minus the part that can be honoured.

### 9.3 What the repair is worth, measured without a model

Replaying the same twenty questions against the same dialogue, ranking with the provider's own score and
changing only the floor rule. No model in the loop, so this costs nothing:

| ordering | floor rule | hits | gold turns delivered | empty questions |
| --- | --- | ---: | ---: | ---: |
| best turn | cosine `>= 0.3` | 105 | 14 / 31 | 5 |
| best turn | **sign (`> 0`)** | 380 | **31 / 31** | **0** |
| union coverage | cosine `>= 0.3` | 240 | 21 / 31 | 1 |
| union coverage | sign (`> 0`) | 380 | 31 / 31 | 0 |

The third row is why the fix is stated in terms of the **unit** and not in terms of a better score: a
differently scaled score hides part of the damage without repairing any of it.

### 9.4 The session-ordering repair that measurement rejected

The same replay showed the shape this repository had a hypothesis for: on a LoCoMo dialogue, dozens of
sessions score exactly `0.425` — `0.85 x 0.5`, one matched term of two — and the tie is broken by arrival
order. A multi-hop question states its two operands in two different turns, and `max over turns` cannot see
the second one, so ranking a session by the **union coverage** of its turns looked like the repair.

It was implemented, tested, and then rejected, because six variants measured worse than the one already
shipping (turn recall@10 and the reciprocal rank of the first gold-bearing session, sign floor, same 20
questions):

| session score | recall@10 | MRR |
| --- | ---: | ---: |
| **max over turns (shipping)** | **0.968** | **0.742** |
| union coverage first | 0.935 | 0.667 |
| max, ties by union coverage | 0.935 | 0.717 |
| max of IDF-weighted turns | 0.935 | 0.702 |
| max of IDF-weighted turns, ties by coverage | 0.935 | 0.702 |
| sum of turn scores | 0.613 | 0.502 |

The tie is real. It is also not what limited the score on this sample: ranking cannot deliver evidence that a
floor has already deleted. The negative result is recorded in `RETRACTIONS.md` so the next round does not pay
for it twice.

### 9.5 Two things the retrieval metrics cannot say

`retrieval-eval.ts` computes `totalRelevant = Math.max(1, relevantRetrieved)` and
`recallAtK = relevantRetrieved > 0 ? 1 : 0`. **`recallAtK` is `hitAtK` under another name** — it is 1 whenever
a single retrieved result was judged relevant — so the two columns of a report that prints both are one
number, and neither is a recall.

`precisionAtK` divides by the number of results the provider **returned**, not by `k`. A store that returns
two hits and one relevant one prints `0.5`; a store that returns twenty with the same one relevant prints
`0.05`. The published `precisionAtK = 0.223` is therefore a statement about how many sessions the old floor
let through, not about ranking quality, and comparing it across stores compares their hit counts.

What is comparable across dispatches of this job: `hitAtK`, `mrr`, `ndcg` (all judged by the same model with
the same prompt), `accuracy`, `contextTokens` and latency. What is not: `precisionAtK`, `recallAtK`, and any
figure from a run whose reader or judge differed.

### 9.6 What it was worth on the runner

One dispatch, `48432726883`, same corpus, same twenty questions, same reader, same judge, one change
(`c882c6b4`: the floor applied as a sign):

| | `48379125662` (magnitude) | `48432726883` (sign) | Δ |
| --- | ---: | ---: | ---: |
| accuracy | 13/20 = **65.00%** | 20/20 = **100.00%** | **+35.0pp** |
| temporal | 8/10 | **10/10** | +2 |
| multi-hop | 4/8 | **8/8** | +4 |
| open-domain | 1/2 | **2/2** | +1 |
| questions with no evidence | 5 | **0** | −5 |
| `hitAtK` | 0.65 | **0.90** | +0.25 |
| `mrr` | 0.521 | **0.708** | +0.19 |
| `ndcg` | 0.561 | **0.733** | +0.17 |
| `precisionAtK` | 0.223 | 0.290 | +0.07 |
| context tokens per question | 4,414 | **16,243** | ×3.7 |
| total tokens | 97,406 | 333,987 | ×3.4 |

Three things this table is not allowed to say, and does not:

1. **It is not 100% on LoCoMo.** Twenty questions of one conversation is a smoke of the pipeline. The
   published LoCoMo board is 1,986 questions; this sample's 95% interval is roughly 83–100%.
2. **`precisionAtK` is not a ranking result.** Its denominator is the number of hits returned, and the repair
   returns seven times as many. The column that moved for the right reason is `mrr`.
3. **The accuracy was bought with context.** 16,243 tokens per question is 3.7× the previous reading and
   above every published cost figure on the LongMemEval board except Hindsight's 43.6K. Returning nineteen
   whole sessions per question is what a store does when its ranking cannot say which three matter.

That last line is the next experiment, and §9.4 is why it is not "rank the sessions better with a lexical
trick": the lexical variants were all measured and all lost. What has not been measured is the product's
**own** retrieval stack — a dense channel fused with the lexical one by RRF, which `retrieval/search-index.ts`
has and `CortexSessionProvider` does not use. Offline, the ranking's ceiling on this dialogue is already
visible: the gold evidence is complete in the top 3 sessions for 14 of 20 questions, in the top 6 for 16, and
in all 19 for 20. At 6 sessions the prompt would be ~5.1K tokens — inside the `C1` bar of 6,000 — but 4 of 20
questions would arrive incomplete. So the dispatch worth paying for is the one that puts the gold in the top 6,
not the one that truncates to 6.
