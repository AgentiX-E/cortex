# Pre-registration: effect experiment for the issue #1 learning loop

> Written before any effect reading and before any dispatch. The criteria below
> must not be changed after a result is seen. This document answers the user's
> 2026-12-05 choice "1": design a registered experiment that can honestly close
> issue #1 by verifying EFFECT, not just reachability.

**Status:** withdrawn — reach gate §1 closed; effect structurally unreachable on this harness, see §1's decision.

## 0. What is being tested, and what is not

Three gaps (feedback ingestion, TD(λ) credit, abstention calibration) are
**implemented, tested and composed** in `cortex-memory/src/learning-loop.ts`,
injected through `CortexMemoryOptions.learning` and reachable via
`CortexMemory.learning()`. This experiment does NOT re-test their existence.
It tests one claim:

> When a consuming host feeds post-hoc verdicts through the chain and the
> resulting calibrated threshold is used for retrieval decisions, the host's
> answer accuracy / abstention correctness changes by a measurable, attributable
> amount — with no byte change to any answer path that did not opt in.

If that claim fails, issue #1 stays open with the reason "reachable, effect not
demonstrated" — never "gaps unimplemented", which would be false.

## 1. Pre-dispatch reach gate (zero cost, already run)

`tools/learning-loop-effect-reach.py` was run on the archived arm
`45923435343` BEFORE this experiment was designed. Result: `VERDICT: CLOSED`,
all three gates off:

| Gate                | Requirement                       | Archived arm                  | Why                                                                                     |
| ------------------- | --------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------- |
| threshold_reachable | calibrated threshold in (0, 0.5]  | 0 (always-open)               | `DEFAULT_SOURCE_TRUST=0.5`, recency<1 → utility ceiling <0.5 (bench-memory-arm.ts:1384) |
| decision_point      | `abstentionReasons.threshold > 0` | 0 (all 32 declines are `llm`) | `#retrievalAdmitted` runs only in `answerAbstention` (bench-memory-arm.ts:5424)         |
| score_provenance    | host-observed post-hoc score      | fixed prior                   | `value/value.ts` prior is never updated by experience — gap 2's whole point             |

**Consequence, written before dispatch:** on the current harness the chain cannot
move a decision, so a paid effect dispatch cannot attribute any delta to it.
The ¥3.57 experiment is therefore NOT authorized yet. It becomes authorized only
when all three gates are turned on by real product wiring (§2), which is an
engineering change, not a spend.

**Update 2026-12-05 (wiring done, no dispatch):** the §2 wiring is implemented in
`memory.ts` (`#retrievalAdmitted` opts into `decideRetrievalCalibrated` when
`calibratedRetrieval` is on and the loop has a fit calibrator) and `types.ts`
(the opt-in field plus constructor interval validation). See
`DESIGN-LEARNING-LOOP-WIRING.md`. The three gates are now **code-reachable for an
opting-in host**: gate 1 via the (0,1) validation, gate 2 via the calibrated
comparator at the sole machine abstention point, gate 3 remains the host's
`FeedbackEvent.score`. This does NOT change the archived arm's reading — that arm
never opted in, so `learning-loop-effect-reach.py` still reports `closed` on it,
correctly. At this update the status stayed `pending`; the reach decision below
closes it as `withdrawn` — no effect experiment has been dispatched, and the
E1–E6 criteria below are unchanged. Reopening requires a new pre-registration
with a non-circular, predictive read-time signal (§1's decision).

## 2. What must be wired before the experiment is authorized

These are the flip conditions for the three gates, in dependency order. Each is
a product-side change with byte-identity preserved for non-opt-in hosts:

1. **Host-observed score (gate 3).** A consuming application records the utility
   it actually observed at read time (not the fixed prior) and emits a
   `FeedbackEvent` whose `score` is that observed utility. The benchmark runner
   has no such host; the archived `correct` field is an evaluator verdict, not a
   host verdict — using it as feedback and re-testing on the same answers is
   circular and is explicitly rejected.
2. **Threshold decision point (gate 2).** The calibrated threshold must be
   applied where `answerAbstention` actually calls `#retrievalAdmitted`, and the
   arm must produce `abstentionReasons.threshold > 0`. Today's ABS questions all
   decline at the LLM layer (`INSUFFICIENT_EVIDENCE`), so the gate never fires.
3. **Threshold interval (gate 1).** The fitted threshold must land in (0, 0.5].
   A value ≤0 is always-open and >0.5 is always-closed — both inert (§10.10's
   `retrievalThreshold: 0.25` defect). The fit must be checked against the
   interval before the arm is dispatched.

Until all three hold, the effect experiment is **not preregistered as payable**;
it is a design on the shelf. This is the honest answer to "why not just run it".

### 2.4 Held-out split — added 2026-12-06, BEFORE any effect reading (§2.1 consequence)

Fitting the calibrator on the same answers whose accuracy is then measured is the
in-sample circularity §2.1 rejects in its evaluator-`correct` form. The same
leak exists if adoption is computed from the harness's own answers, used to fit
the threshold, and measured on those same answers. The split below is therefore
**fixed now, before any result is seen**, and must not be moved after one.

- **Key:** `questionId`, hashed with FNV-1a 32-bit; parity `0` = fit, `1` =
  measure. The key is the id, not the row index, so reordering the roster cannot
  move a question across the boundary. `tools/heldout-split.mjs` is the single
  source of the split and reconstructs it deterministically for every host.
- **Fit half:** the ONLY questions whose adoption feedback may enter
  `calibrator()` and set the threshold for the paired run.
- **Measure half:** the ONLY questions on which E1–E5 are evaluated. Their
  adoption feedback is recorded but never used to re-fit the threshold.
- **Invariants (all must hold, checked by `tools/__tests__/test_heldout_split.py`):**
  `fit ∩ measure = ∅`, `fit ∪ measure = roster`, split is invariant under roster
  reorder, and the verdict is derived from adoption alone (`helpful == adopted`,
  never `== correct`).
- No re-fit on the measure half after reading E1–E5. A failed effect is reported
  against this fixed split; moving the boundary after seeing a number voids the
  registration.

### 2.5 Gate-2 reachability probe — measured 2026-12-06, BEFORE any dispatch

`tools/learning-reachability.mjs` evaluates gate 2 on the archived 467/500
arm with the product's own `adoptionOf`, `fitAbstentionCalibrator` and
`confidenceFromLength`, fitting only on the FNV-1a fit half. This is a fact
recorded against the frozen criteria above; it does not move E1–E6.

Measured on the 121-question archived report (`art45989342121`): fit 45:8,
measure 56:12, both fittable and disjoint. The length-based read-time signal
has AUC 0.4688 against adoption (chance). The calibrator fitted on the fit half
maps every measure-half utility to the same constant 0.8490 (`measureDistinct=1`).
Consequently no threshold T in (0, 0.5] satisfies gate 2 and E3 jointly:
T < 0.849 declines nothing (gate 2 closed), T > 0.849 declines all 58 correct
measure questions (E3 loses 58 ≫ 2). Verdict: `unreachable`, reason
`calibrator-constant`.

The counterfactual `--signal perfect` (signal = adoption itself) proves the
probe discriminates: the calibrator then separates perfectly (AUC 1.0,
`measureDistinct=2`) — yet E3 is still unsatisfiable, because 11 of the 12
low-adoption measure questions are *correct-but-not-adopted*, so declining them
destroys right answers. Gate 2 and E3 are jointly unreachable even with an
oracle read-time signal.

Decision: gate §1 remains closed; the effect experiment stays on the shelf and
is **not payable**. The missing prerequisite is not harness wiring (§236.117
shipped that) but a read-time signal with genuine predictive power for adoption
— none of the zero-cost candidates (length, keyword overlap, retrieval rank)
exceeds chance AUC (0.45–0.53) on this data. Writing a `correct`-predicting
signal as feedback would be the circular path §2.1 forbids. Revisit only when a
non-circular, predictive read-time signal is proposed and pre-registered.

## 3. Criteria (fixed now, for the day the gates are open)

Population: the full 500-question LongMemEval-S roster, two paired arms differing
in exactly one field — `learning: on` (chain wired, calibrated threshold applied)
vs `learning: off` (byte-identical control). Both arms use DeepSeek as reader;
no GLM-4.6 chat (R2 path A frozen).

| #   | Criterion                                                   | Threshold      | Fail meaning                                            |
| --- | ----------------------------------------------------------- | -------------- | ------------------------------------------------------- |
| E1  | Paired accuracy up − down (questions)                       | ≥ +5           | effect below the 2.5-pt Wilson resolution floor (n=500) |
| E2  | Exact McNemar p                                             | < 0.05         | point estimate positive but not significant             |
| E3  | No-decline regression on correct answers                    | ≤ 2 lost       | threshold suppresses answers that were right            |
| E4  | Prompt-byte identity of `learning: off` vs archived control | byte-identical | opt-in leaked into the default path                     |
| E5  | Cost per question (on vs off)                               | ≤ 1.05×        | feedback ingestion/calibration adds no meaningful bill  |
| E6  | Held-out split invariants (§2.4)                            | all hold       | fit/measure overlap, reorder-drift, or verdict-from-correct leak |

Decision rule, written now:

- E1–E6 all pass → issue #1 may be closed with "reachable and effect measured";
  the calibrated configuration may be proposed as an opt-in product default.
- Any fail → issue #1 stays open with the specific failed criterion recorded;
  no re-fit on the same sample, no threshold lowered after seeing the number.
- Gate §1 still closed → no dispatch at all; report "effect structurally
  unreachable on current harness" and keep the design in §2 on the shelf.

## 4. Falsifier and cost

- **Falsifier:** if after wiring §2 the paired delta is < +5 or p ≥ 0.05, the
  chain is real but ineffective as an accuracy lever, and issue #1's effect
  claim is rejected — the honest close reason becomes "implemented, no measured
  effect", which is a different state from "unimplemented".
- **Cost:** one paired dispatch, 500 questions × 2 arms, ≈ **CNY 3.57** (the
  established ③c price); engineering for §2 is unpriced here because it is a
  product change, not a benchmark spend. Zero cost today: this pre-registration
  and the reach instrument used no runner, no model, no embedding (¥0).

## 5. Provenance of every number

- Gate ceiling 0.5: `bench-memory-arm.ts:1384` `DEFAULT_SOURCE_TRUST = 0.5`.
- Gate-only-on-abstention: `bench-memory-arm.ts:5424`.
- Inert threshold history: §10.10, `retrievalThreshold: 0.25` moved abstention
  +46.40pp while the gate never fired.
- Fixed prior: `cortex-core/src/value/value.ts`, `confidence × sourceTrust ×
recency`, never updated by experience.
- Archived arm: `45923435343`, 467/500 = 93.40%, `abstentionReasons.threshold: 0`.
- Wilson resolution 2.5 pt: n=500 at ~91% has Wilson half-width 2.47 pt.

All figures are recomputable by `tools/learning-loop-effect-reach.py` with no
network or model call. R2 path A frozen. Fine-grained PAT has no issues write
scope (403 verified), so GitHub issue state cannot be changed by this agent;
the honest disposition is carried in `cortex-docs/04-execution-tracking-report.md`.
