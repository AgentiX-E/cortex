# Second corpora: LoCoMo and LongMemEval-M behind one dataset seam

## The problem this solves

Two items had sat in the queue for many rounds as prose-only rows: "LoCoMo 300
questions" and "431-question wider population". Both were blocked by the same
fact: the benchmark runner loaded exactly one file shape -- `longmemeval_*.json`
-- at one place, and every downstream stage consumed `LongMemEvalInstance[]`.
There was no seam to hand it a second corpus, and the main workflow already sat
at 24 of GitHub's 25 `workflow_dispatch` inputs.

## The design decision: adapt at the boundary, not through the runner

`sampleToInstances` converts a LoCoMo dialogue sample into
`LongMemEvalInstance[]`: session bodies become the haystack, `speaker_a` becomes
the user role, evidence `dia_id`s resolve to answer-session numbers, and every
question of a dialogue carries the same `corpus` id so `runBenchmark` claims the
shared history atomically. Categories 1/2/4 map to MR/TR/IE through the single
capability table; 3 and 5 are refused rather than defaulted to IE, because a
guess would publish a score over a population nobody registered.

Everything after conversion is the **measured** LongMemEval path: `loadLongMemEval`,
the eleven runner entry points, the judge, the report. The difference between
corpora lives in one adapter, not in a fork of the harness.

`selectDatasetInstances(kind, parsed)` owns the file-read boundary as a pure
function, unit-tested without a corpus, an LLM, or a key. `CORTEX_DATASET=locomo`
selects the converter; unset is the byte-identical archived path; an unknown
value is refused so a typo cannot silently benchmark the wrong corpus. Both
bench entry points call this one function.

`LongMemEvalInstance` gained an optional `corpus` field, which `loadLongMemEval`
forwards to `Question.corpus`. Absent for every archived LongMemEval run, so no
existing artifact changes.

## Two independent workflows

- `benchmark-locomo.yml` downloads the digest-pinned `locomo10.json` (the same
  SHA the data-prep census asserts) and runs cat4 (single-hop, 841 questions)
  with a 300-question first pass through the flat/IE route.
- `benchmark-longmemeval-m.yml` downloads `longmemeval_m_cleaned.json` and runs
  the MR population with ~10x longer haystacks. This prices long-context
  retrieval reach.

Both are `workflow_dispatch`-only, never triggered by a commit, and pair with a
dispatch script whose input keys are checked against the workflow by
`test_dispatch_inputs.py`.

## What LongMemEval-M is not

It is the same 500 questions and the same 121 multi-session questions as S, only
with ~500-session haystacks. It therefore **cannot** stand in for the 431-question
wider population: that number was derived as the sample size needed to resolve a
4.96-point under-count ceiling, and M does not add multi-session questions. The
431 held-out population remains a dataset decision and is recorded as a blocker
in `cortex-docs`; this design does not relabel M to fake it.

## Invariants preserved

- `toCapability`, `sampleInstances`, the judge and the cost paths are unchanged
  for every archived artifact.
- A malformed LoCoMo turn (missing `dia_id`/`text`) is skipped without shifting
  session indices; an unresolvable evidence id is refused, not dropped.
- The category mapping refuses rather than guesses, so no silent population
  substitution is possible.
- Public surface additions that are consumed outside the runner are recorded in
  the export-census debt ledger with their rationale, not hidden by a default.
