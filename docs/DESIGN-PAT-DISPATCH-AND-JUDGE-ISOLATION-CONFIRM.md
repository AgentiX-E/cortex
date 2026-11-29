# PAT-driven dispatch and the runner confirmation of judge isolation

## Why this document exists

Two facts needed to be settled with the runner rather than argued from the
checkout:

1. The PAT held in `.git/config` is sufficient to trigger a `workflow_dispatch`
   run through the GitHub REST API. The dispatch scripts already read that token
   and POST to `actions/workflows/.../dispatches`; no human hand-off is required.
2. The judge-cache isolation fixed in the six-defect round (§234) actually
   executes on the runner. A local unit test proves the `WeakMap<LLM, ...>`
   partition in isolation; it does not prove the runner builds a fresh judge for
   a pinned cross-vendor selection instead of reusing a memoised verdict.

Both were confirmed by dispatching run `46210297384` and reading back its
`judge-audit` artifact.

## What was dispatched

| field | value |
| --- | --- |
| workflow | `judge-audit.yml` |
| ref | `master` at `6eb7e2b3` (contains the §234 judge isolation fix) |
| input `run_id` | `46011982917` (a successful `Benchmark (cortex-memory A/B)` with `longmemeval-s-report`) |
| input `mode` | `regrade` |
| input `model` | `zhipu:glm-4.6` (cross-vendor; the artifact was graded by `deepseek-chat`) |
| input `limit` / `passes` | `120` / `1` |
| conclusion | `success` |

## The reading, and what it does and does not prove

The artifact reported `judged=71`, `recordedCorrect=68`,
`regradedCorrect=68`, `artifactOnlyCorrect=0`, `regradeOnlyCorrect=0`, and
`matchesArtifact=false`. The decisive field is `judge.parse.calls=71` with
`unrecognised=0`.

- `calls=71` is the isolation proof. Under the pre-fix global prompt-keyed
  cache, a second judge on the same prompt would return the first judge's
  verdict without a model call, and `calls` would collapse toward zero. The
  pinned `zhipu:glm-4.6` selection built its own judge and actually spent 71
  calls.
- `matchesArtifact=false` means the reading is correctly labelled as a
  measurement of a *different* judge, not a silent correction of the artifact.
  The §234 identity change survives the runner path.
- `71/71 agreement, 0 flips` describes this 71-question KU-shaped population
  only. The single pass cannot report a variance (`flips=null` by
  construction), and this population must not be compared against the older
  467-question cross-vendor reading (which showed `artifactOnly=11`), because
  they are different measurements on different corpora.

## Cost discipline

Regrade judges emit a single verdict token, so the 71 calls are short. The
workflow runs a `--plan-only` step before the paid pass, exposing the case list
before it is spent. No competitor benchmark was dispatched; this is a
cross-vendor re-grade of our own archived artifact, triggered once on demand
per the standing cost rule, not attached to every push.

## Invariants preserved

- The judgement key remains `WeakMap<LLM, Map<prompt, verdict>>`: repeated
  triples within one model still share a verdict; cross-model selections do not.
- The dispatch names an exact `master` SHA and refuses to run against a stale
  checkout tree, so the reading describes the fixed code rather than whatever
  happens to be on the branch later.
- The runner artifact is evidence, not a published score. It moves neither the
  capability ledger nor the SOTA table.
