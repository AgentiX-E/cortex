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
