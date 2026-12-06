# Design: separating the read-time prediction from the post-hoc observation

**Status:** implemented (issue #1, gap 3 correctness). **Scope:** `cortex-core`, `cortex-memory`, `cortex-eval`. Default answer path is byte-identical; only hosts that opt into the learning loop and supply the new field are affected.

## 1. The defect: one field asked to carry two incompatible meanings

`FeedbackEvent.score` was overloaded with two roles that are mathematically exclusive:

| Consumer | What it needs `score` to mean | Why |
| --- | --- | --- |
| `feedbackToCalibrationSamples` (`feedback/ingest.ts`) | the read-time utility | Platt samples are `(score, label)`; the calibrator is queried at decision time with `decideRetrievalCalibrated`'s `valueFn` output, so fit and query must share one axis |
| `feedbackDelta` (`credit/eligibility.ts`) | the read-time utility | a TD error is `observed - predicted`; the prediction is what the machine showed at read time |
| `decideRetrievalCalibrated` (`value/calibration.ts`) | the read-time utility | the decision input is `valueFn(memory)` |
| `scoreProvenance` (`feedback/provenance.ts`) | the post-hoc observation | gate 3 proves a real external signal entered the chain when this value differs from `ReadEvent.score` |

`MemoryLearningLoop.recordAdoption` wrote `adoption.score` — an answer-coverage ratio that exists only **after** the answer — into `score`. A calibrator fitted on coverage was then queried on read-time utility: different axes, so the fitted boundary was meaningless. Worse, the host path in `adoption-feedback-loop.test.ts` derived the label from the same coverage (`signal = adoption.score >= 0.5`), so x and label were the same number and the fit learned only the threshold.

This did not corrupt any published answer (opt-in only, and the effect experiment was never dispatched), but it made the learning loop's calibration mathematically invalid — a correctness debt that must be cleared before an effect measurement can be attributed.

## 2. Why the alternative "pair with `ReadEvent.score`" is not a fix

An obvious alternative is to make `calibrator()` fit on `ReadEvent.score` instead of the feedback field. That does not work here:

- Production has **no** `observeRead` caller: `grep` finds only the method definition, so no read window is ever registered outside tests.
- The harness decides with `clockAwareValueFunction` (a `Date.now()`-dependent function), not a `ReadEvent` proxy such as `turns.length / 45`. Pairing would fit on a proxy and decide on the real value — still two axes, merely hidden.

So pairing relocates the mismatch rather than removing it.

## 3. The fix: a dedicated `predictedScore`

`FeedbackEvent` gains an optional `predictedScore` in `[0, 1]`:

- `feedbackToCalibrationSamples` fits on `predictedScore ?? score`.
- `feedbackDelta` uses `predictedScore ?? score` as its prediction baseline (neutral stays zero surprise).
- `scoreProvenance` keeps comparing `score` (post-hoc) to `ReadEvent.score` — unchanged.
- `MemoryLearningLoop.recordAdoption` accepts `predictedScore` in `AdoptionVerdictInput` and forwards it; it validates the range explicitly so a bad value throws rather than being silently dropped by the ledger.
- Both `normalise` and `validateProjectionEvent` validate `predictedScore`, so a deserialised hostile event cannot smuggle a `NaN` into a credit or calibration value.

`?? score` is deliberate: legacy hosts that supplied only `score` keep the exact historical behavior, so no published artifact changes.

## 4. P2: the report carries the host's real configuration — never fabricates one

`tools/learning-loop-effect-reach.py` already read `report.learningConfig.{calibratedThreshold, maxUtility, scoreSource, scoreProvenance}`; the eval harness simply never wrote that field, so the gate honestly read `{}` and stayed closed.

`AblationReport` / `AblationReportOptions` now carry an optional `learningConfig`. `runAblationReport` forwards it verbatim and omits it when absent. The report is a **passive carrier**: it never synthesizes a `learningConfig`, because a fabricated one would open an empirical gate with a self-reported claim — exactly the decorative-gate defect fixed in §236.110. The gate still requires a structured `scoreProvenance` with `divergent > 0`, so a bare `scoreSource: "host-observed"` string cannot open it.

## 5. Tests and mutation checks

Strict RED → GREEN → three reverse mutations, applied one at a time and restored:

- `feedback-predicted-score.test.ts` (cortex-core, 7 tests): calibration axis uses `predictedScore`; TD baseline uses it; neutral stays zero; range validation at ledger and projection boundaries; provenance stays on the post-hoc score. Mutations: (1) fit on `score` → calibration test fails; (2) TD baseline on `score` → TD test fails; (3) provenance on `predictedScore` → provenance test fails.
- `adoption-bridge.test.ts` (cortex-memory, +2 tests): `recordAdoption` forwards `predictedScore` to credit and provenance; rejects a non-finite value. Mutations: (1) drop forwarding → credit test fails; (2) drop validation → validation test fails; (3) forward `adoption.score` instead → credit test fails.
- `report-json-roundtrip.test.ts` (cortex-eval, +2 tests): a supplied `learningConfig` reaches the report and survives JSON; none means the key is absent. Mutations: (1) drop forwarding → test fails; (2) fabricate a default → omission test fails; (3) make the field non-enumerable → serialized-byte assertion fails.

All six mutations were pierced precisely; source was restored after each. Full suite and per-dimension coverage ≥ 95% verified by `pnpm test` and `pnpm typecheck`.

## 6. What this does and does not change

It does **not** raise the 93.40% LongMemEval-S number and does not make Cortex SOTA. It restores the mathematical validity of the learning loop's calibration and lets the reach gate read a real host configuration. Whether the calibrated threshold improves accuracy is an empirical question for the registered, held-out effect experiment (¥3.57), which remains undispatched until all three gates are genuinely open.
