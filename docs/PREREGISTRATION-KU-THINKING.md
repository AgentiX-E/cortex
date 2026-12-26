# Registration: reader thinking on the `knowledge-update` route (`KU`)

**Status:** decided — run `51830920525` (round 166, 2026-12-25); confirmed at 500 × 4 by run `51833999963`
(round 167, §9). The registration was written before the dispatch. One variable: `thinking` `multi-session+temporal` -> `multi-session+temporal+knowledge-update`,
capability-scoped pair on the 72 `KU` questions x 4 repetitions; control is the archived registered arm
`51813616563`. The Chinese working copy is `cortex-docs/docs/PREREGISTRATION-KU-THINKING.md`.

## 1. One sentence

`KU` reads **89.24%** pooled (64.25 / 72; per pass 64 / 64 / 65 / 64) on the registered arm
`51813616563`, the lowest of the five capabilities, and it is the only capability whose route the
reader's thinking switch does not reach: `reader.thinking` is `enabled` on
`multi-session+temporal` only. All eight `KU` failures in that artifact are the same shape — the
window carries the later statement and the reader returns the earlier value — so this registration
asks whether enabling the reader's thinking mode on the `knowledge-update` route alone raises `KU`
on the same 72 questions, at zero prompt-token cost and a measured completion-token cost.

## 2. Previous readings (none of them this experiment)

| fact | reading | source |
| --- | --- | --- |
| registered arm `KU` | pooled **64.25 / 72 = 89.24%** (64 / 64 / 65 / 64); output of the run `51813616563` | `cortex-docs/evidence/longmemeval/categories.json` |
| `KU` failures in that arm | **6 stable** (0/4: `6a1eabeb` `852ce960` `69fee5aa` `a2f3aa27` `ba61f0b9` `07741c45`) and **2 wobbling** (`89941a93` 1/4, `ce6d2d27` 2/4), plus one wobbler graded correct (`f685340e` 2/4). Every one of the eight is a stale-value selection: the later statement is in the delivered window, the reader replies with the earlier value | `cortex-docs/evidence/longmemeval/ku-thinking-case.json` (from the artifact's `ablation.featureCorrectByRun` and `questions[]`) |
| the reader's thinking switch on a 220-question pair | `enabled` on **all** routes `41196814139` against `disabled` `41196801892`: `TR` 27 -> 31 (+3), `KU` 29 -> 31 (+2 of 32), `MR` 23 -> 24 (+1), but `IE` 88 -> 74 (-14) and `ABS` 29 -> 28 (-1). The route-scoped switch (`multi-session+temporal`) was adopted from this pair; `KU` was left at the disabled state without a `KU`-only reading | tracking report §9.148 / §9.151 (runs `41196801892`, `41196814139`, `41218182053`) |
| the cost of the switch, in tokens | on that 220-question pair completion tokens rose 44,668 -> 244,885 (`enabled` only) while prompt tokens stayed flat (6,327,996 -> 6,322,029); per-route (`multi-session+temporal`) is 244,885, i.e. ~750 extra completion tokens per thinking call | tracking report §9.151.4 |
| the `KU` prompt contract already states the rule | `knowledge-update` reads: *"Use the evidence with the latest date in the evidence that is consistent with the time qualifier in the question. ... If it asks for the current or most recent value, reply with the later one."* | `packages/cortex-memory/src/prompt.ts` |
| the preference route is live (checked this round, not a gap) | `runBenchmark` calls `answerPreference` whenever the system declares it; the arm wrapper forwards every `answer*` member; the `flat` route name in the artifact is the shared room, not a missing contract (`PREREGISTRATION-PREFERENCE-ROUTE.md` §3, decided by runs `45297492685` / `45314580164`) | `benchmark.ts` / `bench-memory-arm.ts` / `memory.ts` |

The 220-question reading is a one-repetition sample on 32 `KU` questions and is the only prior on
this route; it is quoted as a direction and a cost, not as a prediction to be hit.

## 3. Design

| field | control (archived) | treatment |
| --- | --- | --- |
| `thinking` | `multi-session+temporal` (registered) | **`multi-session+temporal+knowledge-update`** |
| every other arm field | `tools/arm-config-baseline.json` verbatim | identical, stated explicitly by the dispatcher |
| population | `capability=KU` on the same 72 questions, 4 repetitions (`limit=0`, `ablation_runs=4`) | same |
| reader / judge | `deepseek-chat` / `deepseek-chat` (judge pinned) | same |
| arm | registered arm at `51813616563` (head `06330e61`, compact contract, 35,000 `multi-session` room) | dispatched on a head whose `packages/`, `.github/` and rendering tools are byte-identical; the artifact records its own sha |

Declared departure: `reader.thinkingRoutes` (the dispatcher derives the declaration from the
`thinking` input). The prompts are untouched: `thinking` is a reader option and not a prompt input,
so every one of the 72 prompts must carry the control's `promptDigest` byte for byte.

## 4. Arithmetic prediction

| quantity | prediction | basis |
| --- | --- | --- |
| `KU` pooled correct | **67.25 – 69.25 / 72 (93.4% – 96.2%)**, point **68.25** | +6.25 points measured on 32 `KU` in the 220-question pair, applied to 72 (+4.5 questions); the failure anatomy puts a ceiling of 8 questions and a floor of 0 |
| `S1` (if adopted on the full roster) | **+0.6 to +0.9 points** (93.25% -> ~93.9–94.2%) | four-pass mean delta / 5 |
| prompt tokens per `KU` question per pass | **unchanged** (1.00x) | thinking is charged to completion; §9.151.4 measured the prompt column flat |
| completion tokens per `KU` question per pass | **+~750** at ~2.6 calls per pass | §9.151.4 |
| spend | **~7 CNY** (both sides, feature + baseline) at the guard rate; ceiling 15 CNY | 14.4% of the 18.92 CNY registered pair plus ~4.5 CNY of thinking completion |
| wall clock | ~15–25 minutes | 14.4% of the 50-minute pair x 2.08 thinking ratio |

The criteria are not set at the prediction: the 220-question sample is one repetition on 32
questions, and the pooled 4-repetition `KU` reading has its own spread (64–65 in the control).

## 5. Criteria

Read on the 72 `KU` questions against the same 72 in `51813616563`; pooled = mean over four passes.

| # | criterion | threshold | decision |
| --- | --- | --- | --- |
| **K1** (mechanism) | 72 of 72 `promptDigest` equal to the control's; `memoryArmConfig.reader.thinkingRoutes` reads `["multi-session", "temporal", "knowledge-update"]`; the departure is declared | exact | any failure: the reading is void, not a negative result |
| **K2** (accuracy) | pooled `KU` delta | **≥ +3.0 questions** (+4.2 points, 64.25 -> ≥ 67.25) | below +1.0: reject; 1.0–3.0: one confirmation at the same load |
| **K3** (stability) | at least **3 of the 6** stable failures (`0/4`) convert in ≥ 3 of 4 passes | a real mechanism moves the stable errors, not the wobblers | miss while K2 holds: report as a wobble-only gain, do not adopt |
| **K4** (cost) | prompt tokens per `KU` question-pass ≤ **1.05x** the control's; completion tokens per `KU` question-pass ≤ **+1,200**; feature-side spend ≤ **15 CNY** | arithmetic from §4 | miss: reject the adoption even if K2 holds |
| **K5** (population guard) | question count 72; four runs; `capability=KU` only | exact | miss: void |

**Adoption rule (K1–K5 hold):** move `thinking` in `tools/dispatch-cortex-memory-ab.py` (`INPUTS`)
and in the `benchmark-cortex-memory.yml` default to `multi-session+temporal+knowledge-update`, move
§10.3 of `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` with it, and record the reading here. `S1`–`S5`
and the evidence files move only after a **full-roster 500 x 4 confirmation** at the same head (the
published rows are 500-question numbers, and a 72-question subset cannot replace them); that
confirmation is the next dispatch only if this one passes.

**Refutation clause:** K2 ≤ +1.0 -> revert `thinkingRoutes` to the registered two routes, record in
`RETRACTIONS.md` why a reasoning-mode switch on a reasoning-shaped capability did not produce a
reading, and do not retry `KU` thinking without a new mechanism. K2 in 1.0–3.0 -> one confirmation
dispatch at the same load before any statement beyond "inconclusive". One dispatch per arm.

## 6. Cost and dispatch

```
python3 tools/dispatch-cortex-memory-ab.py \
  --set capability=KU \
  --set thinking=multi-session+temporal+knowledge-update \
  --budget 15
```

The control is the archived artifact `51813616563`; no new control run is dispatched (the arm,
reader provider, judge and prompts are the registered ones, and the head differs only by
documentation). The archived artifact is downloaded once and re-read offline at 0 CNY.

## 7. What this leaves out, on purpose

- **Other capabilities.** `capability=KU` scopes the pair; a `thinking` reach that also touched
  `flat` or `assistant` is the 220-question `IE` loss above and is not this registration.
- **A prompt rewrite.** The `knowledge-update` block already names the rule the reader breaks; this
  tests whether the reader can apply it with reasoning enabled, without mixing a prompt edit into
  the same dispatch.
- **`reviewPass: 'supersede'`.** It is gated/off and its family is closed; the +4.75 `KU` subgroup
  in `50624272704` is cited in the tracking report and not re-opened here.

## 8. Outcome

Run `51830920525` completed `success` at head `1e5649e5` (72 questions x 4 repetitions,
`capability=KU`, `thinking=multi-session+temporal+knowledge-update`, judge pinned
`deepseek-chat`; the dispatcher declared `capability`, `judge` and `thinking` as departures).
The pair cost **1.675 CNY** (list, both sides) plus 0.057 CNY judge = **1.732 CNY**, against a
ceiling of 15. **K1–K5 all hold; the adoption rule fires.**

| # | criterion | threshold | reading | verdict |
| --- | --- | --- | --- | --- |
| **K1** mechanism | 72/72 `promptDigest` equal; route list names `knowledge-update`; departure declared | **72/72 equal** (mean `promptChars` 22,020.0 both); `["multi-session", "temporal", "knowledge-update"]`; declared | pass |
| **K2** accuracy | pooled `KU` delta ≥ +3.0 questions | **64.25 -> 70.75 / 72** (+26 questions, +9.03 points; 89.24% -> 98.26%) | pass |
| **K3** stability | ≥ 3 of the 6 stable failures convert in ≥ 3 of 4 passes | **5 of 6** (`6a1eabeb`, `852ce960`, `69fee5aa`, `ba61f0b9` 4/4; `a2f3aa27` 3/4; `07741c45` 0/4) | pass |
| **K4** cost | prompt ≤ 1.05x; completion ≤ +1,200 per question-pass; feature side ≤ 15 CNY | 5,040.3 prompt tokens; 540.6 completion tokens; feature side **1.479 CNY** | pass |
| **K5** population | 72 questions, four runs, `KU` only | 72, 4, `KU` only | pass |

- **Per pass:** treatment `70 / 71 / 71 / 71` against the control's `64 / 64 / 65 / 64`. Question
  majority `63 -> 71`: eight conversions, zero regressions (McNemar exact p = 0.0078). Converted:
  `6a1eabeb` 0 -> 4, `852ce960` 0 -> 4, `69fee5aa` 0 -> 4, `ba61f0b9` 0 -> 4, `a2f3aa27` 0 -> 3,
  `89941a93` 1 -> 4, `ce6d2d27` 2 -> 4, `f685340e` 2 -> 4. Still wrong: `a2f3aa27` (3/4; the first
  pass answered `1,250` because the later "close to 1,300" states no exact figure) and `07741c45`
  (0/4; the shoe-rack sentence is read as a plan).
- **Mechanism:** the config comparison against `51813616563` differs only in `reader.thinkingRoutes`
  and in the two census counters (`admission`, `selfIndex`, both functions of the 72-question panel);
  the prompts are byte-identical. Both heads pass the six-route room map explicitly
  (`multi-session: 35,000`, the others `24,000`), so the §13.385 adoption between the heads does not
  move the effective arm.
- **Adoption:** §13.386 in `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` — `INPUTS["thinking"]`,
  the workflow default and the §10.3 `readerThinking` bullet move to the three-route list, and
  `tools/arm-config-baseline.json`'s `dispatch.thinking` moves with a `note` that `memoryArmConfig`
  still describes `51813616563` at the two-route reach. `S1`–`S5` and the evidence files stay at
  `93.25%` / `5,939` until the full 500 x 4 confirmation at this configuration lands.

## 9. Confirmation at 500 x 4

The full-roster confirmation named in §8 landed in run `51833999963` (head `bf9a48fc`, 500 questions ×
4 repetitions, judge pinned `deepseek-chat`, `--budget 20`), paired against the same control
`51813616563`. It holds every criterion the registration set, on the whole 500 rather than on the 72:

| criterion | threshold | reading | verdict |
| --- | --- | ---: | --- |
| `S1` pooled | ≥ 91.0% | **94.55%** (1,891/2,000; `472 / 476 / 471 / 472` against 93.25% / `463 / 465 / 470 / 467`) | pass |
| `K2` on the 72 `KU` questions inside the 500 | pooled `KU` delta ≥ +3.0 | **257 -> 282 / 288** (89.24% -> 97.92%, +8.68 points, +25) | pass |
| `K3` stability | ≥ 3 of the 6 stable failures convert | five stay converted (`6a1eabeb`, `69fee5aa`, `ba61f0b9` 4/4; `a2f3aa27` 4/4; `852ce960` 3/4; `07741c45` 0/4) | pass |
| `K4` cost | prompt ≤ 1.05x; completion ≤ +1,200; feature side ≤ 15 CNY | **5,946.7** prompt tokens (5,939.1, +0.13%); **814.0** completion (745.1, +68.9); feature+judge **8.36 CNY** (7.92, +0.44) | pass |
| `K5` population | 500 × 4, all capabilities | 500, 4, `IE`/`MR`/`KU`/`TR`/`ABS` | pass |

- **Mechanism at full scale:** 500 of 500 `promptDigest` equal and mean `promptChars` identical
  (24,912.6 both); the only `memoryArmConfig` differences are `reader.thinkingRoutes` and the
  `selfIndex` census counters.
- **Where the delta is:** the question-level moves on the pooled 500 are 19 up / 10 down
  (McNemar p = 0.136); the four capabilities whose reader call did not change move 11 up / 9 down
  (p = 0.82, the repetition draw), and `KU` alone moves **8 up / 1 down, p = 0.039** (majority
  65 -> 71). The one loss is `41698283` (4 -> 3).
- **What it replaced in the matrix:** `S1` 93.25% -> 94.55%, `S2` (`KU`) 89.24% -> 97.92%,
  `S3` (`MR`) 89.46% -> 89.05%, `S4` (`TR`) 94.29% -> 94.88%, `S5` unchanged at 100%,
  `C1` 5,939 -> 5,947; the three evidence files and `tools/arm-config-baseline.json` are re-read
  from `51833999963` (§13.387).
