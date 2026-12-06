# LoCoMo multi-hop: the decline is a symptom, the room is not the constraint, and 161 questions are reachable

> Companion of `tools/failure-classes.mjs` and `tools/ceiling-witnesses.mjs`. Every number below is a
> pure function of one archived artifact: run `47008330663`, 282 LoCoMo category-1 questions, four
> repetitions, `DeepSeek` reader, `cortex-judge`. Zero model calls, zero embedding calls, zero network.

## 0. Verdict, in four sentences

1. On LoCoMo category 1 (multi-hop, 282 questions) Cortex answers **101/282 = 35.82%** on the first
   repetition and **101.75/282 = 36.08%** averaged over four.
2. Of the 181 failures, **62 decline**, **51 never had the gold's operand delivered**, **54 had it
   delivered and chose another**, and **19 had the whole gold set in the window**.
3. The decline is a **symptom, not a disease**: 33 of the 62 declining questions had **zero** gold turns
   carried, and the class's median gold coverage is **0.0%** — the reader is declining because the
   retrieval failed, so a mechanism that suppresses declines would convert correct abstentions into
   inventions.
4. Under the campaign's registered test (exact McNemar, six discordant questions all one way), the
   reachable population is **156** questions — 95 where the answer's own terms were in no carried turn and
   57 where they were carried and the answer was still wrong — and converting **5.0%** of it certifies. The
   same mechanism on LongMemEval-S had four reachable questions and no conversion rate could certify.

## 1. Why this reading did not exist before this round

`tools/failure-classes.mjs` refused a **record** whose `goldOverlap` is missing, and let that refusal
escape through `census` into `main`. On this artifact exactly one failure — `conv-26#37`, the question
whose every gold evidence id is unresolvable and is reported by the converter's own `onUnresolved` —
carries no map. The tool printed

```
REFUSED: question conv-26#37 carries no `goldOverlap.goldTurns`; three of the six classes are decided
by searching that text, and their absence would read as "the operand was never delivered" on every question
```

and **no census at all**, over 281 questions it could read perfectly. The largest available population in
the campaign was hidden by one question in 282.

The refusal is right about the record and wrong about the scope. The repair keeps three properties
instead of trading one for another:

| property | how |
| --- | --- |
| the reading is not lost | the table is printed over the **readable** population |
| the hole is not hidden | every refused record is named with its reason under the table |
| a hole cannot pass for a clean read | the exit code is **4**, distinct from `0` (complete) and `1` (nothing readable) |

`1` is kept for the corpus that reads nothing, which is what the existing tests pin, so the degenerate
case stays a refusal and this document's case becomes a reading with a stated hole.

## 2. The classification, on `47008330663`

```
282 questions, 281 readable, 1 refused, 180 failures, 6 class(es)

class                   n   share  cov med  routes
declined               62  22.06%     0.0%  multi-session 62
text-misselected       54  19.22%    61.3%  multi-session 54
text-absent            51  18.15%    45.9%  multi-session 51
number-misselected      6   2.14%    54.4%  multi-session 6
number-absent           5   1.78%    48.4%  multi-session 5
derived-number          2   0.71%    28.7%  multi-session 2
```

The `cov med` column is the finding. `declined`'s median gold coverage is **0.0%**, against **61.3%** for
the decision class beside it: the two populations are not the same failure seen twice, and the class the
campaign called a "decline cascade" is on this corpus the reader's correct response to an empty window.

| cross-tabulation | n |
| --- | ---: |
| failures with **nothing** of the gold delivered (`carried == 0`) | 43 |
| of those that decline | 33 |
| failures declining with **partial** delivery | 29 |
| failures with the **whole** gold set delivered (`carried == total`) | **19** |
| all questions with `carried == 0` (including 4 answered correctly) | 47 |

## 3. The room is not the constraint, and that rules out half the queue

Every question carries `turnWindowCensus: { cut, marked, whole }`. On this arm the median is
`{ cut: 0, marked: 0, whole: 249 }`: the window carried **249 turns whole**, cut **none**, marked **none**.
The delivered prompt is not truncating anything, and `deliveredPromptChars` sits at 97% of the route's own
room. So the delivery failures are **recall at selection**, not capacity at render — a bigger room, a
reordering, or a shorter-turn budget cannot address them. That eliminates `windowReorder`, the room
levers, and every assembly-side switch from the candidate list for this population, before any money is
spent.

## 4. The bar, in the units of the test that is actually run

Six discordant questions all one way is `2 * 0.5^6 = 0.03125`; five is `0.0625` and does not certify
(`tools/queue-floor.mjs --self-test` pins both). With `R` reachable questions and no leaks, the reading is
significant at 80% power when `P(Bin(R, q) >= 6) >= 0.8`.

The reachable population is read from `tools/ceiling-witnesses.mjs`, which asks the question at the level a
mechanism can act on — *was the answer's own operand in the window* — rather than at the level of the whole
gold set:

```
capability          n  never  control  shown  unknown  ceiling(c)  ceiling(s)
MR                282    156        0     57        4       44.68       64.89
```

| institution | reachable `R` | ceiling (points) | `q` needed | verdict |
| --- | ---: | ---: | ---: | --- |
| **operand absent** — the answer's terms were in no carried turn (delivery) | **95** | **33.69** | **8.2%** | certifiable |
| **operand delivered, answered wrongly** (decision / composition) | **57** | **20.21** | **13.5%** | certifiable |
| operand-less gold (`unknown`, not a witness) | 4 | — | — | not a target |
| everything the two witnesses can reach | 156 | 55.32 | 5.0% | the union, not a mechanism |

Six conversions on 282 questions is **2.13 points**. The same table on LongMemEval-S had `R = 3.75–7` for
every mechanism the queue ever held, which is why five rounds of dispatches produced no certifiable
reading: `R < 6` is impossible at **every** conversion rate, including 100%.

**The control column is zero, and that is itself a reading.** Of the 156 questions this arm never answers,
the reference pipeline answers **none** — on LongMemEval-S the same column held 6 of 26. So on this corpus
the "control ceiling" (44.68) is nothing but `1 − never/n` and carries no information about reachability;
the only witness that names headroom is this arm's own prompt, at 64.89. That is why the pricing above is
built on `shown` rather than on `control`.

### The strict cut under-prices the decision institution, and the gap is 38 questions

An earlier draft of this note priced the decision institution as the failures whose **whole** gold set was
delivered — 19 questions, 38.4% conversion needed, "certifiable but expensive". That cut is wrong for a
multi-hop corpus, and the reason is mechanical: LoCoMo's gold set names **every** evidence turn for the
question (61 turns per question on average, 17,235 in total), while `operandReach` asks only about the
answer's own terms. A question can have the sentence that answers it in the window and still miss the
twenty other turns the annotation lists, so `carried == total` measures *annotation completeness* and not
*reachability*. The witness reads 57, not 19, and only the witness is priced here.

| cut | n | what it means | used for |
| --- | ---: | --- | --- |
| `carried == total` | 19 | every annotated evidence turn was carried | nothing: not a reachability measure on this corpus |
| `operandReach == delivered` | 57 | the answer's own terms were in a carried turn | the decision institution |
| `carried == 0` | 43 | nothing of the gold was carried | the floor of the delivery institution, not its size |

## 4b. What the corpus says the disease is

Three facts point the same way, and they eliminate most of the queue before any money is spent:

1. the window carries 249 turns whole with `cut: 0`, so **capacity is not binding** — `windowReorder`, the
   room levers and every assembly switch are aimed at a fault this corpus does not have;
2. 33 of the 62 declines have **zero** gold carried, so **the decline is the reader correctly refusing an
   empty window** — suppressing it would convert correct abstentions into inventions;
3. 95 failures have the answer's terms in **no** carried turn, so the fault is **recall at selection**.

The mechanism this names is retrieval-side, and it is the second look: one query written after the first
pass has ranked (`Types.readerSearch`), registered in `PREREG-LOCOMO-SECOND-LOOK.md`.

## 5. The measurement caveat that has to be stated with the reading

The four repetitions are **not** reproducible: 48 of 282 questions (17.0%) change correctness between
byte-identical repetitions, with pairwise movement of `+11/−13`, `+13/−11`, `+15/−15`, `+12/−15`,
`+11/−14`, `+12/−13`. The artifact states `promptVariants: 1` and one `promptDigest` per question, so the
prompt is identical; `memory.ts:2297` passes `temperature: 0` to the answer call. The flip is therefore in
the serving path or in cross-repetition state, not in the prompt — and under `MEASURE-PAIRED-POWER.md`
§1's method the noise floor of this population is **13 questions**, larger than the six-conversion
threshold.

Two consequences, both recorded rather than resolved here:

1. **A single-repetition reading of this corpus cannot certify anything**, whatever the mechanism. The
   registered test has to be read on the four-repetition mean per question (4 paired observations per
   question), or the noise has to be removed first.
2. **17% flip under an identical prompt is a product finding of its own**, and it is cheaper to diagnose
   than any mechanism is to build: `promptDigest` is stable, so the candidate set is stable and the reply
   is not.

## 6. Verification

The defect had **two sites** — `failure-classes.mjs` (the census) and `ceiling-witnesses.mjs` (the
witnesses) — because both read `goldOverlap` per record and both let a per-record refusal escape into a
per-artifact one. Both are repaired to the same three-property shape, and both keep the degenerate case a
hard refusal.

| item | reading |
| --- | --- |
| `node tools/failure-classes.mjs --self-test` | passes, including the new `partial-census scope` case |
| `pytest tools/__tests__/test_queue_census.py` | **30 passed**, of which 5 new |
| `node tools/ceiling-witnesses.mjs --self-test` | passes, unchanged arithmetic |
| `pytest tools/__tests__/test_ceiling_witnesses.py` | **13 passed**, of which 4 new |
| mutation 1: let the refusal escape `census` again | 3 tests fail + self-test throws |
| mutation 2: `process.exitCode = 4` removed from the census | 2 tests fail |
| mutation 3: the `goldOverlap` guard moved above the `correct` short-circuit | `test_a_correct_record_needs_no_map` fails |
| mutation 4: count an unreadable witness as `shown` | `test_an_unreadable_witness_does_not_lift_the_ceiling` fails |
| mutation 5: drop exit `4` when a witness is a hole | `test_the_table_is_printed_for_the_questions_it_can_read` fails |
| mutation 6: remove the all-holes refusal | 2 tests fail |
| the corpus that reads nothing (either tool) | still exits non-zero with `REFUSED`, unchanged |

Six mutations, each failing exactly the test written for it. Mutation 1 exposed a real weakness in the
first version of mutation 4's test: it asserted `assertIn("66.67")`, which is also `ceiling(c)` on that
fixture, so it passed over the mutation it was written to catch — the same shape as `declined` being green
over a dead branch. It now asserts the pair of columns.

## 7. What this does not say

- **It does not say LoCoMo's 35.82% is comparable to any leaderboard.** The published LoCoMo board
  (MemOS 88.83, Cognee 83.48, Hindsight 81.99, Mem0 77.68) uses a GPT-4.1-mini reader and a GPT-4o-mini
  judge. The comparability gate is unchanged and unmet.
- **It does not say the 161 questions convert.** It says they are reachable, which is a statement about
  the population, not about a mechanism.
- **It does not re-read LongMemEval.** That arm's `R ≤ 7` is a property of its 500 questions and is
  unaffected by anything here.
