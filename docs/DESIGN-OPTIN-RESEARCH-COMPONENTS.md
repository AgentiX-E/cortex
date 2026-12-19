# Design: opt-in research components (CoEvo-Mem, DCPM, RecMem adaptation)

Status: implemented, opt-in only. Default answer paths are byte-identical.

## Scope

Three host-injected components, each exported from its package barrel and absent from every default
path:

| package | module | surface |
| --- | --- | --- |
| `cortex-core` | `src/archive/` | `RecurrentArchive`, `softmaxDistribution`, `kullbackLeibler`, `streamConsistency` |
| `cortex-memory` | `src/coevolution/` | `AlternatingSchedule`, `GatedResidualRouter`, `propagateRelationCredit`, `CoEvoLoop` |
| `cortex-memory` | `src/induction/` | `InductionGraph`, `clusterPoints`, `clusterTwoStage`, `dualSpaceCollisions`, `NightlyInduction` |

`CortexMemoryOptions.coevolution` / `.induction` accept an injected instance and
`CortexMemory.coevolution()` / `.induction()` return the same instance. Nothing in
`assemble`, `prompt`, the retrieval stack or the answer path reads either one.

## Invariants

- **Injected clocks.** `observeQuery({ at })`, `run({ now })` and all schedules take caller-supplied
  epoch milliseconds. No module calls `Date.now()` or `Math.random()`.
- **Independent induction graph.** `InductionGraph` never writes into `MemoryGraph` or the typed
  retrieval edge set. `expandTyped` still refuses `supersedes` and still traverses `causes`.
- **No consolidation revival.** `consolidate` stays declined; the nightly engine writes only its
  own graph and skips fact ids the host marks as retired by System 1 supersedes receipts.
- **Credit chain reuse.** `CoEvoLoop` settles memory-phase queries through the real
  `eligibilityTrace -> assignCredit -> applyCredit` chain and `propagateRelationCredit` over typed
  relation kinds (`semantic`, `cooccurrence`, `temporal`), not a reimplementation.
- **Constant archive state.** `RecurrentArchive.stateBytes()` depends only on slots, dimensions and
  recent capacity; `streamConsistency` measures sequential-vs-packed KL and returns an aligned copy.

## Evidence and decisions

The executable evidence lives in `AgentiX-E/cortex-docs/poc/p08-coevo-dcpm-recmem/`. The readings
are synthetic proxies with fixed seeds and no LLM; they establish feasibility, conditional marginal
effects and invariant compatibility, and are not LongMemEval/LoCoMo/BEAM accuracy. The decision
record is `cortex-docs/docs/11-coevo-dcpm-recmem-introduction.md`; the full plan with authoritative
benchmark acceptance rules is `cortex-docs/docs/cortex设计优化和实现推进计划.md`.

The published manual documents the options in `USER-MANUAL.md` §6.1.4.
