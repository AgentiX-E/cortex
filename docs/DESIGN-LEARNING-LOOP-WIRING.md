# Design: wiring the issue #1 learning loop to the retrieval decision point

> External design document (English only). This is the engineering plan that
> turns the three pre-dispatch gates in `PREREG-LEARNING-LOOP-EFFECT.md` from
> `closed` to `open`, without changing a single published answer byte.

## 0. Verdict first

The learning loop's three gaps (feedback ingestion, TD(λ) credit, Platt
calibration) are implemented and composed in `cortex-memory/src/learning-loop.ts`.
What is missing is one wire: the loop's calibrated probability never reaches the
only decision point that can abstain before the model. This design adds exactly
that wire, as an **opt-in** option, so:

- a host that does not opt in gets byte-identical answers to every published
  artifact (the `CortexMemory.learning()` default stays `undefined`);
- a host that opts in supplies its own post-hoc verdicts (host-observed score,
  gate 3) and a calibrated threshold produced by the loop;
- the retrieved evidence gate actually fires (`abstentionReasons.threshold > 0`,
  gate 2) and the threshold lands in a non-inert interval (gate 1).

No benchmark number is claimed here. This is product wiring; the effect is
measured later by the pre-registered E1–E5 paired dispatch.

**Status: IMPLEMENTED (2026-12-05).** The wire in §2.2/§2.3 is in `memory.ts`
(`#retrievalAdmitted` calibrator branch + constructor (0,1) validation) and the
opt-in field is in `types.ts`. `calibrated-retrieval-wiring.test.ts` locks five
behaviours (calibrated decline without consulting the model, raw fallback when
opt-out, raw fallback when no labels, interval validation only in calibrated
mode, empty-evidence reason) with strict TDD (RED → GREEN → three reverse
mutations, each breaking exactly its target). Full `@agentix-e/cortex-memory`
coverage stays ≥95% on all four dimensions; `export-census --check` reports no
new orphans. The archived arm is unchanged (it never opts in), so this is reach
for a future host, not an effect claim.

## 1. Package layout and dependency direction

```
packages/
  cortex-core/
    src/value/calibration.ts     # decideRetrievalCalibrated — ALREADY EXISTS (no change)
    src/value/value.ts           # decideRetrieval (raw) — ALREADY EXISTS (no change)
    src/feedback/ingest.ts       # FeedbackLedger / FeedbackEvent — ALREADY EXISTS (no change)
    src/credit/eligibility.ts    # eligibilityTrace / assignCredit — ALREADY EXISTS (no change)
  cortex-memory/
    src/learning-loop.ts         # MemoryLearningLoop composition — ALREADY EXISTS (no change)
    src/types.ts                 # + optional calibratedRetrieval flag on CortexMemoryOptions
    src/memory.ts                # #retrievalAdmitted: raw or calibrated branch (THE WIRE)
    src/__tests__/               # new: calibrated-retrieval-wiring.test.ts
  cortex-eval/                   # unchanged — the runner stays a host that may opt in later
```

Dependency direction stays one-way: `cortex-memory` already imports
`decideRetrieval` from `@agentix-e/cortex-core`; adding `decideRetrievalCalibrated`
to that same import adds no edge. `cortex-core` does not learn about
`cortex-memory`. No file leaves its package.

## 2. The wire, precise

### 2.1 Option (gate 3 enabler, byte-identity guard)

`CortexMemoryOptions` gains one optional field:

```ts
/** Use the learning loop's calibrated probability for the retrieval gate. */
readonly calibratedRetrieval?: boolean;
```

Absent ⇒ the historical path. Present-and-true with no `learning` loop or no
calibrator yet (no labelled feedback) ⇒ also the historical path: an
uncalibrated host cannot be allowed to abstain on a fabricated constant
(`calibrator()` deliberately returns `undefined` with no labels; §gap 3).

### 2.2 Decision point (gate 2)

`#retrievalAdmitted(turns)` currently calls:

```ts
decideRetrieval(candidates, this.#valueFunctionFor(), this.#options.gate.retrievalThreshold);
```

It becomes:

```ts
const calibrator =
  this.#options.calibratedRetrieval === true ? this.#options.learning?.calibrator() : undefined;
const decision =
  calibrator === undefined
    ? decideRetrieval(candidates, valueFn, this.#options.gate.retrievalThreshold)
    : decideRetrievalCalibrated(
        candidates,
        valueFn,
        calibrator,
        this.#options.gate.retrievalThreshold,
      );
return decision.retrieve;
```

The census increment (`this.#reasons.threshold += 1`) already lives at the call
site, so a calibrated decline is counted identically to a raw one — the
`abstentionReasons` four-key census needs no new key.

### 2.3 Threshold interval (gate 1)

`decideRetrievalCalibrated` compares a **calibrated probability in (0,1)** to
`retrievalThreshold`; the raw gate compares a utility in `[0,0.5]` to the same
number. These are different units. Reusing the field without a guard would
reproduce §10.10 (an arming that reads as a working gate but is inert or
always-on). Two rules, enforced at construction, not per question:

1. If `calibratedRetrieval === true`, `retrievalThreshold` must be in `(0, 1)`;
   outside that interval the constructor throws (a calibrated probability can
   never equal 0 or 1, so the two ends are always-on / always-off).
2. The runtime census (`thresholdsDeclined`) is the observable that the gate
   actually fired. A dispatch that reports `threshold: 0` after opting in has
   an inert arm, and the pre-registration rejects it before reading accuracy.

This is deliberately NOT a static clamp of the fitted value: whether a
calibrator's output separates candidates is a property of the host's labelled
sample, observable only in the dispatch. Clamping "to make it fire" would be the
same fabrication the census exists to prevent.

### 2.4 Host-observed score (gate 3)

No product change: `FeedbackEvent.score` is supplied by the consuming host via
`MemoryLearningLoop.recordFeedback`, which validates it is finite and in `[0,1]`.
`cortex-eval`'s runner remains a host that does not yet emit verdicts; that is a
separate, later wiring and is explicitly out of scope here. The effect
experiment's population is a host that does.

## 3. Byte-identity and regression guards

- Default path: `calibratedRetrieval` absent ⇒ `calibrator === undefined` ⇒
  exact `decideRetrieval` call, same arguments, same answer. A prompt-digest
  test compares opted-out answers to the archived arm byte-for-byte.
- No labels yet: `calibratedRetrieval: true` but `loop.calibrator() === undefined`
  ⇒ historical path (never abstain on a fabricated boundary).
- Empty candidate set: `decideRetrievalCalibrated` already returns
  `no-candidates` with `retrieve:false`; the raw path's `#declinedEmpty` still
  runs first, so no new decline reason is introduced.
- A constructor validation test rejects `retrievalThreshold` 0 and 1 (and NaN)
  when calibrated mode is on, while the same values stay legal in raw mode.

## 4. Test discipline (TDD, strict)

Written before the implementation (RED), then GREEN, then three reverse
mutations each breaking exactly one intended test:

1. opt-in with a calibrator that separates candidates ⇒ the weak turn is
   declined and `abstentionReasons.threshold` increments;
2. opt-out (or no labels) ⇒ `decideRetrieval` path, byte-identical prompt;
3. constructor rejects out-of-interval thresholds only in calibrated mode;
4. no-candidates still declines with the `empty` reason, not `threshold`.

Coverage target: every changed statement/branch/function/line in `memory.ts`
and `types.ts` at ≥95% (goal 100%), with no mock — real `MemoryLearningLoop`,
real `FeedbackLedger`, real Platt fit from labelled events.

## 5. What is NOT claimed

- No accuracy, cost, or SOTA number moves. This wiring is off by default.
- The effect experiment (E1–E5) is still a separate, pre-registered dispatch
  costing ¥3.57, authorized only after a real host supplies post-hoc verdicts.
- GitHub issue #1 cannot be closed by this change: it needs the measured effect,
  and the Fine-grained PAT lacks issues write scope (403 verified, §236.106).
