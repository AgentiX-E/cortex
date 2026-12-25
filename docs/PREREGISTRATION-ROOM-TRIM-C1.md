# Registration: trimming the `multi-session` room to 35,000 characters for `C1`

**Status:** pending — registered before dispatch (round 164, 2026-12-25); one variable:
`cortex_memory_max_prompt_chars` `multi-session` 48,460 -> 35,000, 500 x 4 pair.

This file is the English registration whose Chinese working copy is
`cortex-docs/docs/PREREGISTRATION-ROOM-TRIM-C1.md`. The population, the single variable, the criteria,
the stopping rule and the budget are written before the dispatch; the reading will be recorded as a
Result section in this file after both arms complete.

## 1. One sentence

`C1` reads **6,619** prompt tokens per question per run under the §13.384 compact contract (run
`51767211533`, 500 x 4), **619 tokens above its 6,000 aim**. Section 15 of `COST-AND-ACCURACY.md`
closed the rendering family by arithmetic (removing every header character still leaves 6,752) and
§13.384 spent it. The remaining path is the room this file carries: this registration asks whether
cutting the `multi-session` room from **48,460 to 35,000 characters** — one declarative field, the
other five routes unchanged — brings `C1` under 6,000 while the five capability gates hold and the
paired accuracy loss stays inside the bound §15 prices.

## 2. Previous readings (none of them this experiment)

| fact | reading | source |
| --- | --- | --- |
| registered arm, compact contract (500 x 4) | pooled **93.75%**; majority 472/500 = 94.40%; **6,619.1** prompt tokens per question per run; `MR` 91.12% (110.25 / 121) | run `51767211533`, `cortex-docs/evidence/longmemeval/{categories,cost}.json` |
| room endpoints on the 2026-12-12 build (pre-compact, `evidence-blocks-unsourced`) | control `48934124252` **92.95%** at **7,333.6** tokens; all-six-at-24,000 `48941029998` **91.65%** at **5,722.4**; paired **−1.30 points** (majority, exact McNemar p = 0.031), `MR` 89.88% -> 83.68% (**−6.20 points**) | `cortex-docs/evidence/longmemeval/room-24k.json` |
| the room map on the `S16` pair | `multi-session` 48,460 with the other five at 24,000, paired against `S9`: **−1 question**, 7,448 tokens | `cortex-docs/evidence/longmemeval/route-room.json` |
| per-character slope under compact | 0.230 prompt tokens per `multi-session` character on the 121 `multi-session` questions, i.e. **0.0557 tokens per question per character of the room** averaged over 500 | `cortex/docs/COST-AND-ACCURACY.md` §18: 0.0659 measured on `room-24k.json` scaled by the −14.22% token share §13.384's density audit measured on `MR` |
| accuracy exchange rate | **0.835 points per 1,000 tokens** (§15); the 2026-12-12 endpoint is 0.81 points per 1,000 tokens (1.30 / 1.611) | `COST-AND-ACCURACY.md` §15 and `room-24k.json` |

## 3. Design and arithmetic prediction

| field | control | treatment |
| --- | --- | --- |
| `cortex_memory_max_prompt_chars` | the registered six-route map `abstention:24000,assistant:24000,flat:24000,knowledge-update:24000,multi-session:48460,temporal:24000` | the same map with **`multi-session:35000`** |
| every other arm field | `tools/arm-config-baseline.json` verbatim | identical |
| population | LongMemEval-S **500 questions** x **4 repetitions** (`capability=all`, `limit=0`, `ablation_runs=4`) | same |
| commit / head | remote `master` at dispatch | **same commit** (`--pair-with` enforces it) |
| reader / judge | `deepseek-chat` / `deepseek-chat` (judge pinned, temperature 0) | same |

Declared departure: the treatment arm writes `cortex_memory_max_prompt_chars`; the control carries zero
departures (a replication of the registered configuration).

Under the compact rendering the 121 `multi-session` questions deliver **47,935** mean prompt characters
and none delivers fewer than 42,345, so a 35,000 room binds on all 121 by the full difference.

| `multi-session` room | characters removed per `multi-session` question | predicted tokens saved per question per run | predicted `C1` | predicted `S1` | predicted `S3` (`MR`) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 48,460 (registered) | — | — | 6,619 | 93.75% | 91.1% |
| 37,000 | 10,935 | 609 | 6,010 | 93.17% | 88.35% |
| **35,000 (this registration)** | **12,935** | **720** | **5,899** | **93.06%** | **87.84%** |
| 24,000 | 23,935 | 1,333 | 5,286 | 92.48% | 85.05% |

The accuracy column is the 2026-12-12 endpoint applied per character (1.30 points / 24,460 characters);
the `MR` column is −6.20 points / 24,460 characters. Both are extrapolations, which is why the criteria
below are not set at the prediction.

## 4. Criteria

Read on both the question-level majority and the pooled per-pass number; cost is the feature side's
`promptTokens` divided by 500 questions and 4 repetitions (retries included), the same division `C1`
uses.

| # | criterion | threshold | decision |
| --- | --- | --- | --- |
| **T1** (cost aim) | treatment prompt tokens per question per run | **≤ 6,000** | adopt only if it holds |
| **T2** (capability gates) | treatment `S1` ≥ 91.0, `S2` ≥ 85.0, `S3` ≥ 85.0, `S4` ≥ 94.0, `S5` ≥ 80.0 | all pass | any miss: reject |
| **T3** (paired loss bound) | treatment − control: pooled delta ≥ **−1.5 points** **and** question-majority net ≥ **−8 questions** | both hold | fail: reject, keep 48,460 |
| **T4** (mechanism) | same head, 500 x 4; `memoryArmConfig.maxPromptCharsByRoute` differs in `multi-session` only; the 379 non-`multi-session` questions carry identical `promptDigest` across arms; all 121 `multi-session` digests differ; mean `deliveredPromptChars` on those 121 is 35,000 ± 1% | exact | any failure: the reading is void, not a negative result |
| **T5** (budget) | spend per arm | **≤ 20 CNY** (pair ≤ 40) | stop at the ceiling |

**Adoption rule (T1–T5 all hold):** re-record `tools/arm-config-baseline.json` from the treatment
artifact (`dispatch.cortex_memory_max_prompt_chars` carries `multi-session:35000`), re-read
`cortex-docs/evidence/longmemeval/{categories,cost,evidence-budget}.json` from that artifact, move
`S1`–`S5` and `C1` to the treatment readings (the row `C1` then satisfies its 6,000 aim), move
`REGISTERED_ROOMS['multi-session']` in `packages/cortex-memory/src/rooms.ts` to `35_000`, and move §10.3
and the `USER-MANUAL` room table with it.

**Refutation clause:** T1 fails with T2–T5 holding → the slope was over-priced and this cut does not
reach 6,000; do not dispatch a second cell under this registration. T2 or T3 fails → the cut is rejected
and the registered table keeps 48,460; the reading is recorded as the price of the room at this arm.
T4 fails → void. One dispatch per arm, no partial products, no third dispatch.

## 5. Cost

- Control: `python3 tools/dispatch-cortex-memory-ab.py --budget 20` with `CORTEX_JUDGE_MODEL=deepseek-chat`
  in the dispatcher's environment (the pin the `§13.384` record carries).
- Treatment: `--set cortex_memory_max_prompt_chars=abstention:24000,assistant:24000,flat:24000,knowledge-update:24000,multi-session:35000,temporal:24000 --budget 20 --pair-with <control>`.
- Expected ¥8–13 per arm (the compact pair paid ¥10.20 / ¥13.23, both sides and judge); hard ceiling
  ¥40 for the pair. Offline re-reads cost 0 CNY.

## 6. Aborted dispatch (2026-12-25), no verdict

Control run **`51794300574`** completed at head `06330e61` (`capability=all`, 500 x 4): pooled 1,871/2,000
= **93.55%** (per pass 467 / 465 / 471 / 468), question majority 467, **6,621.5** prompt tokens per
question per run, `MR` 89.67, list-price spend **9.99 CNY**. It is a faithful repeat of the registered
compact contract and is the pair's control.

Treatment run **`51803596155`** was dispatched for the same head `06330e61` (the spend-shape commit had
moved `master`, so the dispatcher paired across a brief rewind of `master` to the control's commit and
the run's `revision.sha` is `06330e61`). It died at **15:36:59Z on call 4018 with
`402 Payment Required -- Insufficient Balance`**, on repetition 3 of 4 (`run=2 q=224/500`), after
4,015 calls: 10,167,667 prompt tokens (8,505,399 from the prefix cache, **83.7%**), 1,007,091 completion
tokens -- **8.05 CNY** at list price for ~2.44 of 4 passes. The uploaded partial is 59 KB, carries
answers and no verdicts. A quota probe after the failure read the account at **-0.06 CNY,
`is_available: false`**.

The cause is the projection, not the provider's price: the gate priced the warm repeat `51794300574`
(9.99 CNY, 93.4% cache hit) while this arm changes the 121 `multi-session` prompts, and the cache is
keyed on the prompt. The partial extrapolates to **13.19 CNY** for a full pass, which is the compact
contract's first-pass bill (`51767211533`, 13.23 CNY, 82.2% hit) within 0.3%. `COST-AND-ACCURACY.md`
section 21 records the incident and the repair: `renderings.shapes.layered` now prices the first pass
(13.23 CNY), so the gate would have compared 13.23 -- and the balance at dispatch was 13.34, 0.11 CNY
above it. The account is now exhausted and no paid dispatch can run until it is topped up.

**No clause was read.** T1-T5 are not evaluated: a partial with no verdicts is not a reading, and the
counting rule ("one dispatch per arm, no partial products") is not consumed by an abort that produced
nothing. The registration stays `pending`; the control `51794300574` remains the pair's control at head
`06330e61`. The intended continuation after a top-up of at least **20 CNY** (13.23 plus headroom for the
gross-up the account actually sees) is one treatment dispatch at head `06330e61` with the same `--set`
and `--pair-with 51794300574`; this section is updated with the run id before any reading is written.
