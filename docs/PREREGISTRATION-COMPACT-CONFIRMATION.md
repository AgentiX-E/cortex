# Registration: adopting `evidence-blocks-compact` from the full 500 x 4 pair

**Status:** decided — runs `51760367627` (control) and `51767211533` (treatment), head `43ac6dc4`,
500 x 4; F1–F5 all pass (pooled 93.55% -> 93.75%, prompt tokens −9.39%).

This file is the English registration that `tools/arm-adoptions.json` cites for the `promptContract`
adoption (the Chinese working copy is `cortex-docs/docs/PREREGISTRATION-COMPACT-FULL-CONFIRMATION.md`).
The population, the single variable, the criteria, the stopping rule and the budget were written before
the dispatch; §7 records the result and the adoption as executed.

## 1. One sentence

The density contract `evidence-blocks-compact` (a turn's label printed only when it changes, the date
stamp withheld on a repeated session) was re-tested on the contemporary `MR` arm in round 161 at
121 x 4: **−0.25 questions** (inside noise) for **−14.22%** prompt tokens. That closes the cost lever
on `MR` alone. This registration asks the full 500 x 4 question: is the contract **non-inferior at
full population scale, how much does it actually save, and do the five capability gates all hold?**

## 2. Previous readings (none of them this result)

| fact | reading | source |
| --- | --- | --- |
| `MR` same-generation pair (121 x 4) | pooled 89.88% → 89.67% (**−0.25 questions**); prompt tokens **−14.22%**; delivered turns 194.3 → 214.4 (+10.3%) | control `51745679962` / treatment `51751496834`, `evidence/longmemeval/compact-rendering-retest.json` |
| registered arm, full population | **93.05%** at **7,326.2** prompt tokens per question per repetition | run `48098500569` (head `779b207c`), `evidence/longmemeval/{categories,cost}.json` |
| label share of the delivered block | `MR` 10.51%, `TR` 10.69%, `IE` 3.11%, `KU` 2.81%, `ABS` 2.87%; weighted ≈ **6.8%** of characters | `cortex/docs/AUDIT-EVIDENCE-DENSITY.md` |
| predicted full-population saving | ≈ **−8%** (≈ 6,740 tokens per question) from the `MR` character→token scale (14.22 / 11.47 = 1.24x) | `cortex/docs/COST-AND-ACCURACY.md` §17.3 |

## 3. Design

| field | control | treatment |
| --- | --- | --- |
| `cortex_memory_prompt_contract` | **`evidence-blocks-unsourced`** (the registered value) | **`evidence-blocks-compact`** |
| every other arm field | `tools/arm-config-baseline.json` verbatim (`ask=verbatim-acts`, `relevance=self-index`, `rerank=none`, `thinking=multi-session+temporal`, room table 48,460/24,000x5 ...) | identical |
| population | LongMemEval-S **500 questions** x **4 repetitions** (`capability=all`, `limit=0`, `ablation_runs=4`) | same |
| commit / head | remote `master` at dispatch | **same commit** (`--pair-with` enforces it) |
| reader / judge | `deepseek-chat` / `deepseek-chat` (same as the registered arm, temperature 0) | same |

Declared departure: the treatment arm writes `promptContract`; the control carries zero departures (a
replication of the registered configuration). The two arms were dispatched in order, each ~65–75 min.

## 4. Criteria

Read on both the question-level majority and the pooled per-pass number; cost is `promptTokens`
(treatment side) divided by questions and repetitions.

| # | criterion | threshold | decision |
| --- | --- | --- | --- |
| **F1** (non-inferiority) | treatment pooled accuracy − control pooled accuracy (majority, 500) | **≥ −1.0 points** (at most 5 questions) | pass: adopt; fail: reject, keep the registered value |
| **F2** (cost) | treatment `promptTokens/question/repetition` ÷ control | **≤ 0.95** (save ≥ 5%) | adopted only with F1 |
| **F3** (mechanism) | same head, 500 x 4, artifact `promptContract` exactly the two values, `promptDigest` differs on every question, treatment delivered turns higher | exact | any failure voids the reading |
| **F4** (budget) | spend per arm | **≤ 20 CNY** (pair ≤ 40) | stop at the ceiling |
| **F5** (capability gates) | treatment `S1` ≥ 91.0, `S2` ≥ 85.0, `S3` ≥ 85.0, `S4` ≥ 94.0, `S5` ≥ 80.0 | all pass | any miss: reject |

**Adoption rule (F1–F5 all pass):** re-record `tools/arm-config-baseline.json` from the treatment
artifact (`dispatch.cortex_memory_prompt_contract` becomes `evidence-blocks-compact`), re-read the
evidence locked by `48098500569` (`categories.json`, `cost.json`, `evidence-budget.json`), and move
`S1` and `C1` to the treatment readings.

**Refutation clause:** F1 or F5 fails → the contract is rejected at full scale and not re-tested;
F1/F5 pass and F2 fails → the default is unchanged and the cost lever is recorded as not holding at
full scale. One dispatch per arm, no partial products, no third dispatch.

## 5. Cost

- Control: `python3 tools/dispatch-cortex-memory-ab.py --budget 20`.
- Treatment: `--set cortex_memory_prompt_contract=evidence-blocks-compact --budget 20 --pair-with <control>`.
- Expected ¥14–19 per arm (the registered arm cost ¥17.97, both sides and judge); hard ceiling ¥40.
- Offline re-reads cost 0 CNY.

## 6. Result (round 162, 2026-12-25)

Control run **`51760367627`** (head `43ac6dc4`, 09:07:45Z → 09:55:25Z, success); treatment run
**`51767211533`** (same head, 10:01:54Z → 10:55Z, success). Both arms `capability=all`, 500 x 4.
`memoryArmConfig` differs in exactly one declarative field (`promptContract`; `selfIndex` is `census`),
and no one of the 500 `promptDigest` values is equal. F3 holds.

| reading | control `51760367627` | treatment `51767211533` | delta |
| --- | ---: | ---: | ---: |
| pooled (2,000 verdicts) | 1,871 / 2,000 = **93.55%** | 1,875 / 2,000 = **93.75%** | **+0.20 points** |
| correct per pass | 468 / 466 / 468 / 469 | 468 / 469 / 469 / 469 | — |
| question majority | 473 / 500 = 94.60% | 472 / 500 = 94.40% | **−1 question** (up 4 / down 5, McNemar p = 1.0) |
| `promptTokens` (treatment side) | 14,610,188 | 13,238,107 | **−9.39%** |
| prompt tokens / question / pass | 7,305.1 | **6,619.1** | −9.39% |
| delivered turns, mean | 85.3 | 94.2 | **+10.4%** |
| delivered characters, median | 23,811.5 | 23,810.5 | −0.004% (the room is full) |
| spend (full run, list price) | ¥10.2024 | ¥13.2279 | cache temperature, see below |

Capability readings (treatment): IE 95.33 → **96.00**, MR 90.91 → **89.26**, KU 90.28 → 90.28,
TR 94.49 → **95.28**, ABS 100 → 100.

| # | threshold | reading | verdict |
| --- | --- | ---: | --- |
| **F1** | ≥ −1.0 points | **+0.20** (majority −0.20) | **pass** |
| **F2** | ≤ 0.95x | **0.9061 (−9.39%)** | **pass** |
| **F3** | exact | same head, 500 x 4, one field, all digests differ, +10.4% turns | **pass** |
| **F4** | ≤ 20 CNY per arm | 10.20 / 13.23 (pair 23.43) | **pass** |
| **F5** | S1 ≥ 91, S2 ≥ 85, S3 ≥ 85, S4 ≥ 94, S5 ≥ 80 | 93.75 / 90.28 / 89.26 / 95.28 / 100 | **pass** |

**Decision: adopt.** `evidence-blocks-compact` is non-inferior on the full 500 x 4 population and
saves 9.39% of reader prompt tokens; delivered turns rise 10.4% in the same character room; the five
capability gates hold. The treatment's higher bill on this pair is cache temperature (the control's
prompt text hit the cache at 93.9%, the new text at 82.2%); the mechanism quantity is prompt tokens.

**What adoption does not claim.** `MR` fell 1.65 points (110 → 108 of 121), which on 121 x 4 is 0.4
standard errors and inside the registered F1 bound, and pooled accuracy rose 0.20 points overall. If a
later dispatch shows `MR` falling again on the adopted default, that is a retraction ground for the
default and the undo is `--set cortex_memory_prompt_contract=evidence-blocks-unsourced`.

## 7. Adoption as executed (round 163)

- `tools/dispatch-cortex-memory-ab.py` `INPUTS.cortex_memory_prompt_contract` →
  `evidence-blocks-compact`; `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §10.3 names the same value.
- `tools/arm-config-baseline.json` re-recorded by `arm-config-record.py --record` from run
  `51767211533`, head `43ac6dc4`; `accuracy` 0.9375 and `promptTokensPerQuestion` 6,619.
- `packages/cortex-memory/src/registered-arm.ts` `REGISTERED_ARM.promptContract` →
  `evidence-blocks-compact`; the retirement of the adoption row is recorded in
  `tools/arm-adoptions.json` with `retiredBy: 51767211533`.
- The re-record carries two things the control artifact did not: `judge.source` reads `pinned` because
  the workflow now sets `CORTEX_JUDGE_MODEL=deepseek-chat` (the judge model is `deepseek-chat` on both
  records, so the judge did not move), and four `census`-class fields that `arm-config-record.py`
  classifies and `canonical()` drops from the fingerprint. Neither is a dispatch input; the whole
  configuration fingerprint moves for `promptContract` alone.
- `cortex-docs/evidence/longmemeval/{categories,cost,evidence-budget}.json` re-read from the treatment
  artifact; `S1` 93.75% and `C1` 6,619 in the acceptance matrix. `extraction-ie.json` and
  `provider-portability.json` keep their own registered runs (`48704774588` / `51354405144`) and their
  `48098500569` reference: their readings are of other experiments, no row reads the reference as the
  shipped level, and the reference artifact has expired so the pair cannot be re-read offline.
- `C1` still misses its 6,000 aim: the remaining 619 tokens per question are ~9,860 characters of the
  `multi-session` room (48,460 → about 38,600), priced in `cortex/docs/COST-AND-ACCURACY.md` §18.
