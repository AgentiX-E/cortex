# PREREG — LoCoMo category 1: what the same room buys, measured as a unit

**Status:** pending

**Registered before the dispatch it describes.** Every number below is either read from an archived
artifact by name or produced by the offline instrument, which calls no model; none of them is from the
run this file predicts.

## 1. The question

`AUDIT-LOCOMO-RANKING-DEPTH.md` closed the recall question: the pool contains **100%** of the gold turns
(`never = 0`), and the ones that are missing from the prompt are missing because they rank **429** in the
median while the 48,000-character room stops at **271 turns**. Its §5 refused to double the room
(≈2× prompt tokens for ≈10 of the 16.5 available points) and instead set a gate on the ranking: bring
`K@90%` from 544 to ≤271 inside the same room.

That gate is about *which* turns are offered. This registration asks the adjacent question the same
artifact cannot answer, and which costs nothing to ask:

> Holding the ranking, the reader, the judge and the 48,000-character room fixed, does **what the room
> buys** — the next best single turn, or the whole session around a hit — move full gold delivery enough
> to clear the campaign's certification floor?

## 2. The mechanism, named and already built

`CORTEX_MEMORY_AB=units` (`bench/run-ablation.ts:1473`): the control side is `relevanceUnits: 'turn'`
(the archived unit, `47645471627`'s baseline side), the feature side is whatever
`CORTEX_MEMORY_RELEVANCE_UNITS` names. Both sides share one signal (`self-index`), one room table
(`effectivePromptChars: 48,000` on all six routes), one reader (`deepseek-chat`, thinking disabled), one
judge, one repetition count, and one corpus digest (`sha256:79fa87e9…`) — so the delta is attributable to
one key, which is the property `buildPairBaseline`'s `units` branch exists for.

**The treatment value is `session-fill`**, and the choice is not a preference. §3's offline read priced
all five units at one signal and one room; `session-fill` is the best of them on the metric this corpus
binds on, and its difference from `session` is the one line `MEASURE-UNSPENT-ROOM.md` argues for: a
session that does not fit is **skipped** rather than ending the pass.

**Hard precondition, and it is a switch that can be dead without failing.** The workflow declared no
`relevance_units` input until this round, so `CORTEX_MEMORY_RELEVANCE_UNITS` had a reader and no writer:
every dispatch was `turn`, and a payload naming a unit would have been dropped silently by the dispatch
API. `repo-gates.test.ts` now fails on that class in both directions, and E6 below refuses a reading from
a run whose artifact records the control unit on the feature side.

## 3. The population, the offline read, and the bar

`CORTEX_ARM_OFFLINE=1 CORTEX_DATASET=locomo CORTEX_DATASET_CATEGORIES=1 LIMIT=0 ABLATION_RUNS=1
CORTEX_MEMORY_RELEVANCE=self-index CORTEX_MEMORY_INDEX_EMBEDDING=none` — retrieval, fusion, room
arithmetic, truncation and rendering all run for real; the reader answers `offline instrument` and the
judge answers `incorrect`, so **accuracy in these artifacts is the accuracy of a constant** and only
delivery is read.

| unit | delivered gold | full-delivery questions | zero-delivery | chars / question |
| --- | ---: | ---: | ---: | ---: |
| `turn` (control) | 9,591 / 17,235 = **55.6%** | **67 / 281 = 23.8%** | 6 | 47,904 |
| `turn-fill` | 9,616 / 17,235 = 55.8% | 67 / 281 = 23.8% | 6 | 47,972 |
| `session` | 12,299 / 17,235 = 71.4% | 132 / 281 = 47.0% | 23 | 45,871 |
| **`session-fill`** | 12,402 / 17,235 = **72.0%** | **136 / 281 = 48.4%** | 23 | **47,030** |
| `anchor-window` (±2) | 10,040 / 17,235 = 58.3% | 51 / 281 = 18.1% | 6 | 47,904 |

Three calibrations, each stated because the treatment would otherwise be read off an instrument nobody
checked:

1. **The instrument reproduces the arm.** `47645471627`'s baseline side (self-index, vector channel,
   no second look) delivered **57.6%** of gold with **66/281** full-delivery questions. The lexical-only
   instrument reads **55.6%** and **67/281** — within 2 points on the share and one question on the count,
   on a corpus of 17,235 gold turns.
2. **The depth is the same depth.** `K@90%` reads **548** here against the arm's **544**, which is the
   number `AUDIT-LOCOMO-RANKING-DEPTH.md` §4 published.
3. **One question has no gold turn at all** (`conv-26#37`, gold `sunset`): `goldOverlap` is absent rather
   than zero, so it is excluded from every denominator here and from E1 below, and it is 281 rather than
   282 in every row above.

The bar follows from the corpus's own dose-response, which `AUDIT-LOCOMO-RANKING-DEPTH.md` §4 measured:
questions with **100%** delivery answered **74.2%**, every band below it answered **51.4–54.7%**, and the
difference between the bands was not monotone. So the prediction is arithmetic rather than hopeful:
**+69 full-delivery questions** at the measured split is ≈ **+15 questions** of accuracy (5.3 points),
and the campaign's floor is 6.

| id | criterion | bar |
| --- | --- | --- |
| E1 | full delivery | feature full-delivery questions − control ≥ **30** (predicted 69) |
| E2 | accuracy | `b − c ≥ 6` **and** exact McNemar `p ≤ 0.05` against the control side of the same run |
| E3 | the trade is not hidden | zero-delivery questions rise by ≤ **20** (offline read +17) |
| E4 | leakage | control-correct-only `c ≤ b/2`, i.e. the feature side is not winning by rewriting prompts |
| E5 | cost | tokens per correct answer ≤ **+10%**; the room is unchanged, so a rise here is a mechanism bug, not a price |
| E6 | administered | artifact `memoryArmConfig.relevanceUnits` reads `session-fill`, and `unitsPair` is true |
| E7 | confound | control-side first-repetition accuracy ≤ ±3 points from `47645471627`'s 55.32% baseline |

E2 is the verdict. E1, E3 and E5 are the readout that says **why**, and a run that clears E2 while
failing E1 is a result about the corpus rather than about the unit — it will be reported as such and the
mechanism will not be adopted.

### 3b. Amendment, written before the result: E1's control side is not in the artifact

Reading the artifact schema while the run was in flight: `questions[].goldOverlap` is produced from the
prompt the **feature** side built, and the control side's delivered evidence is not recorded per
question — the paired readout carries correctness on both sides and delivery on one. So E1 as stated
("feature − control ≥ 30") is not decidable from the artifact alone, and a criterion that cannot be
decided is not a criterion.

The threshold is kept and its reference is named: the control side is the offline instrument's `turn`
reading on the same corpus at the same room, **67/281**, so E1 reads *feature full delivery ≥ 97*. That
is a cross-instrument comparison and is reported as one — the instrument reproduces the archived arm's
delivery to within 2 points (§3, calibration 1), which is what makes it usable as a reference at all.
This defect is registered rather than quietly fixed: the next registration that wants a paired delivery
criterion has to ask for it in the artifact schema, not in prose.

## 4. What this cannot establish

LoCoMo is not in the shipped acceptance matrix (`packages/cortex-eval/src/acceptance.ts`), so no bar here
gates a build; every bar is read on this dispatch's own artifact, against the run named beside it. The
reading is also **one corpus**: `session` and `session-fill` were measured on LongMemEval at −28 questions
(`MEASURE-MR-UNITS.md`), and a win here does not overturn that — it locates the difference in the room's
arithmetic (LoCoMo caps a turn at 400 characters on this route, so a session costs ~8k characters, not
~40k). If the two corpora disagree, the mechanism is corpus-dependent and the product must not adopt it
by default.

## 5. Cost

282 questions × 4 repetitions × 2 sides ≈ **¥22** (the shape `47645471627` cost, 73 minutes). One
dispatch, no competitor run, no second reading.

The outcome is written into this file — a new section below this one, added after the dispatch and before
any other document quotes a number from it — and `Status` moves to `decided` at that moment. It is not
`decided` now, and `tools/prereg-status.mjs` refuses a registration that carries a result section while
still declaring `pending`, which is why there is no heading here to fill in yet.
