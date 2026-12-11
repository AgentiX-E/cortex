# Pre-registration — the renderer asks what is there

**Status:** decided. Dispatched 2026-12-11 as `48738429745` on the tree of `d9616736` and read in §6: bar 1
**failed** at 0.3562 against 0.70, bar 2 **failed** at −23 against −3, bar 3 passed at 0.495 (and the *total*
bill, which bar 3 does not measure, is 2.7×). §7 is what that closes: the extraction line, at the renderer.

**What changed since the last registration, and what did not.** `PREREGISTRATION-EXTRACTION.md` dispatched a
renderer that printed atoms instead of turns and it lost: 80.00% against a 95.00% control on `IE`
(`48704774588`), replicated at 82.67% against 94.83% (`48728455590`). Both of that registration's guards passed
-- `D1` at 7.1% and 7.0% against a 45% ceiling -- and its own census explains the loss in one number: **0.79
atoms per turn**, i.e. a turn compressed to one statement. The mechanism was a **coverage** idea administered by
an **admission** prompt (`triage-proposer/v4`, rule 1: _"the smallest set of statements it supports"_), and
`MEASURE-ENTITY-RETENTION.md` read what that cost on the axis that matters: **35.6% of the names in the turns it
replaced** (9,259 of 26,018).

This registration keeps the rendering, the gates, the projection, the census, the memo and the population, and
changes **the question**. If the atoms move and the accuracy does not, the reading is about the question; if
both move, it is about the coverage hypothesis; and if the bill moves past the control's, the customer is paying
for a rewrite.

## 0. What is being tested, and why now

The product prints turns. `PREREGISTRATION-EXTRACTION.md` §0 put the alternative as one sentence -- _extract
each turn once into atoms that cite their turn and span, and print those instead_ -- and §6 measured it as a
loss with the bill halved. Two explanations were on the table afterwards, and they are not the same experiment:

1. **Extraction is lossy.** Any rewrite of a turn drops what a later question asks about, so a renderer should
   not rewrite. Then `V2` fails too, and the line closes with two readings instead of one.
2. **That prompt is a filter.** `triage-proposer/v4` was written for a card, where the person is shown their own
   sentence and the model's job is to propose what could be _shared_. A renderer needs the opposite instruction,
   and the instrument that separates the two -- entity retention -- was shipped and defined before this file.

This registration is the second explanation, stated so that it can lose. It is the one §6.4 named: _"a renderer
whose prompt is asked for every fact rather than for the memorable ones"_, and the reading it must beat is
35.6% retention and −12.17 points.

## 1. What is already measured, and what is not

| fact                                                        | reading                                                   | source                             |
| ----------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------- |
| an admission prompt at render time, `IE`, four repetitions  | 82.67% against 94.83% control                             | `48728455590`                      |
| what that prompt kept of the names in the turns it replaced | **35.6%** (9,259 / 26,018)                                | same run, `census.entityRetention` |
| atoms per turn under that prompt                            | **0.79** (9,449 / 11,912)                                 | `48704774588`                      |
| its bill, as a fraction of the control's                    | 0.542 (2,799 against 5,161 tokens/question)               | same                               |
| proposer calls spent                                        | 2,968 for 150 questions × 4                               | same                               |
| a coverage prompt's retention                               | **not measured** — this registration is its first reading | `MEASURE-ENTITY-RETENTION.md`      |
| whether coverage costs more than it saves                   | **not measured**                                          | this registration, bar 3           |

The cap that could confound it is not in play: `MAX_FACTS` is 8 and the arm cuts a turn at 400 characters, so a
turn cannot yield more than eight statements without becoming a paragraph. The coverage prompt inherits that
cap unchanged, which is what keeps this registration a change of **question** rather than of question and
width.

## 2. The registration

| item                 | value                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| arm                  | the registered configuration plus `extraction=atoms-coverage`                                                                                                             |
| treatment            | `COVERAGE_TEMPLATE` -- `extraction-proposer/v1`, same schema, same four gates, same projection                                                                            |
| how it is dispatched | `CORTEX_MEMORY_AB=extraction` with `CORTEX_MEMORY_EXTRACTION_PROMPT=coverage`; the workflow composes the label, and the artifact's `memoryArmConfig.extraction` prints it |
| population           | LongMemEval-S, every `IE` question in the file (150), four repetitions, paired by question against the same cognitive system printing turns in the same job               |
| bar 1 — mechanism    | **entity retention ≥ 0.70** of the names in the turns the renderer replaced                                                                                               |
| bar 2 — product      | **net ≥ −3 correct** of 600 paired repetitions (non-inferiority within 0.5 points), exact McNemar reported beside it                                                      |
| bar 3 — bill         | prompt tokens per question **≤ 1.00×** the control's                                                                                                                      |
| void rule            | `D1`'s `verbatimShare` **above 45%**: an atom that is a slice is a window with extra steps, and a window has already been measured (`S10`, +3)                            |
| reported, not bars   | atoms per turn, unattested refusals per turn, proposer calls, the retention and accuracy point estimates with Wilson intervals                                            |

**Why bar 1 is 0.70 and not 0.50.** The number has to be far enough from the measured 35.6% that drift cannot
carry a run over it -- the between-run drift this repository prices at 1.7-2.1 points of accuracy is the wrong
unit here, but a bar at 0.50 would be passed by a prompt that is merely _less_ lossy than the admission one and
would say nothing about whether the renderer keeps what a question asks about. Seven names in ten is the
weakest claim a prompt that says _keep every name, in the message's own words_ can be held to, and it is
double the measurement it replaces.

**Why bar 2 is non-inferiority rather than a gain.** The product claim for a renderer is not "more accurate
than printing the turn" -- the turn contains everything, so a rewrite cannot add information. It is "the same
answer for less context", which is what `S16` priced and what the Halved Bill in §6 of the previous
registration accidentally delivered. Registering a **gain** would be registering a claim the mechanism cannot
make; registering **no more than half a point of loss** is the claim a customer would accept, and it is
asymmetric in the right direction: −3 of 600 is 0.5 points, while the previous two runs lost 15.0 and 12.2.

**Why bar 3 is 1.00× and not the previous registration's 0.85×.** The 0.85 was written for atoms that compress;
a prompt asked to keep everything cannot also halve the bill, and a bar that forbids its own mechanism is a bar
drawn to fail. 1.00× is the honest line: the renderer must not cost more than the thing it replaces. If it
lands between 0.85 and 1.00 it is a cheaper prompt at equal accuracy and a product decision, not a scientific
one -- and that is reported here rather than hidden in a bar.

**The decision rule, written before the reading.**

| reading                        | what it means                                                                   | what happens                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| all three pass                 | the question was the defect                                                     | the product key re-opens with the coverage template as the extraction recipe, and a full-500 read (`MR` included) is the next registration |
| bar 1 fails                    | the prompt still summarises                                                     | the extraction line closes with two readings; **no third prompt** -- a third wording of the same instruction is a search, not a hypothesis |
| bars 1 and 3 pass, bar 2 fails | coverage is necessary and not sufficient: the loss is downstream of the rewrite | the extraction line closes, and the next mechanism is the one §6.4 named and this one does not test -- **print the turn and the atoms**    |
| bar 3 fails alone              | the mechanism works and costs more than it replaces                             | nothing ships at this width; the next question is the width, not the prompt                                                                |

## 3. Cost, before it is spent

| step          | what it costs                                                        | why                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| proposer      | one call per distinct turn body, memoised by `(text, promptVersion)` | the previous run spent 2,968 calls for the same population; a coverage prompt returns more statements, so completion tokens rise and call count does not |
| reader        | 150 questions × 4 × 2 arms                                           | the treatment's prompt is longer than the admission arm's and shorter than the control's, and bar 3 is what measures where                               |
| **estimated** | **¥6–9** for the pair                                                | `48704774588` billed 5.90 CNY at list price; the delta is the atoms' extra tokens                                                                        |

The account read **105.37 CNY** at 15:06 +08 on 2026-12-11 (`probe-quota` on `48733644648`, `is_available`
true). The band is a bound, not a quote, and the artifact's own `extraction.calls` and `usage` are what
confirm or refute it.

## 4. What would make this registration wrong

1. **The model summarises anyway.** A prompt that says _write down what the message says_ and gets one atom per
   turn back is a model refusing the instruction, not a mechanism failing. Bar 1 catches it as a number; if it
   reads below 0.70 the finding is about the instruction's reach, and it is reported as that rather than as
   "extraction does not work" -- which two runs have now already said at the admission prompt.
2. **Retention passes and accuracy does not move.** Then names were not the axis either, and the next
   measurement is not about the prompt at all: it is about what a reader does with a list of statements
   instead of a transcript (ordering, co-reference, the count questions). The registration would still have
   bought that distinction for ¥9.
3. **The bill passes the control's.** Follows from keeping everything: the atoms approach the turn in length,
   and the mechanism is a rewrite that costs what it replaced. §3 is where that shows up before the accuracy
   is read.
4. **The label and the prompt disagree.** Closed by construction and checked on the artifact: the label is
   composed from the two variables in the workflow, the pipeline reports its own `promptVersion` in the census,
   and `assertExtractionReached` refuses the pair. A run whose census does not start with
   `extraction-proposer/` cannot be written under this label.

## 5. What the run will carry, so the reading does not depend on a reviewed page

| quantity                                        | where it lands                                        | read by                                       |
| ----------------------------------------------- | ----------------------------------------------------- | --------------------------------------------- |
| `entityRetention.tokens / retained / share`     | `AblationReport.extraction`, and the 40 KB projection | `tools/readout-arm-run.py`, beside `D1`'s bar |
| `promptVersion`                                 | the same census, from the pipeline that asked         | `assertExtractionReached` against the label   |
| prompt tokens per question                      | `usage`, per repetition                               | the projection's bill line                    |
| paired per-question correctness                 | both arms' answers, in the same job                   | the sign-flip exact test on the artifact      |
| `refused.unattested`, `atoms`, `calls`, `cache` | the census                                            | the projection, for the cost explanation      |

The treatment's shape is asserted in two places before the dispatch and neither is a prose claim:
`cortex-core/src/triage/__tests__/coverage-prompt.test.ts` (the prompt asks for coverage, a template's version is
the proposal's version, the default is the archived template, the gates do not fork, the fence is not
reproducible) and `cortex-eval/src/__tests__/extraction-arm.test.ts` (the third label parses, is recorded, is
printed, and refuses a census that names the other question). Three mutants were run against the first file --
ignoring the template, defaulting it to coverage, deleting the entity rule -- and each turns exactly one test
red.

## 6. Result — the reading

Run `48738429745` executed the registration as written: `capability=IE` (all 150 questions), four repetitions,
`pairing=extraction`, `extraction=atoms-coverage`, the registered reader, judge and room table. It finished in
**9m25s** and billed **7.89 CNY** at list price (8,313,160 prompt tokens, 69.0% of them cached, 529,001
completion tokens; 4,625 calls of which 2,968 were the proposer). The census reports
`promptVersion: extraction-proposer/v1`, so the label and the bytes the model was sent agree.

| bar | what it asked | reading | verdict |
| --- | --- | --- | --- |
| 1 | entity retention ≥ 0.70 | **0.3562** (11,084 of 31,116 names) | **fail** |
| 2 | net ≥ −3 correct of 600 | **−23** (26 sold, 3 bought; exact McNemar p = 1.5e-5) | **fail** |
| 3 | prompt tokens per question ≤ 1.00× the control | **0.495** (2,549 against 5,151) | pass |
| void | `D1` verbatim share ≤ 45% | **17.99%** (2,120 of 11,786) | pass |

Accuracy: control **94.33%** (566/600: 143, 141, 141, 141), treatment **80.50%** (483/600: 120, 120, 121, 122),
**−13.83 points / −20.75 questions** per pass. Wilson intervals [92.19, 95.92] and [77.14, 83.47] do not
overlap. Against the admission prompt's −12.17 the coverage question is **1.7 points worse**, which is inside the
1.7-2.1pp between-run drift this repository prices, i.e. the two questions are indistinguishable on accuracy.

The mechanism moved, and this is the part that matters:

| | admission `triage-proposer/v4` | coverage `extraction-proposer/v1` |
| --- | --- | --- |
| atoms per turn | 0.79 (9,449 / 11,912) | **0.99** (11,786 / 11,912) |
| `D1` verbatim share | 7.0% | **18.0%** |
| entity retention | 0.3558 (9,259 / 26,018) | **0.3562** (11,084 / 31,116) |
| accuracy against control | −12.17 points | **−13.83 points** |

**The prompt changed the atoms and not the names.** Atoms per turn rose a quarter, the share of atoms that are
slices of their turn went from 7% to 18% -- the model did start quoting -- and retention moved by **0.05
points**. So the sentence in §2 that made retention the mechanism bar is testable, and it is false: a prompt
that says *keep every name, number, date and amount in the message's own words* does not make this model keep
more names than one whose rule 4 already said *keep numbers and names exactly as written*.

### 6.1 What the identical retention means

Two readings of the same 0.35, and they are not the same finding:

1. **The instrument is insensitive.** It counts a name as kept when its token appears anywhere in the atoms that
   replaced the turn. A statement that names the store and the coupon keeps both, and it kept them in the exhibit
   too: question `51a45a95` was delivered turn 14 as *"Many retailers, like Target, send exclusive coupons and
   promotions to their email subscribers"* -- `Target` intact, mid-sentence, in the atom. The arm answered **"in
   my email inbox"** again, because turn 13 says the coupon *was* in the user's inbox and a bag of statements
   does not tell a reader which of two statements is the assistant correcting the user.
2. **The loss is not the names.** It is everything a turn carries that a statement does not: who is speaking,
   which claim corrects which, the enumeration itself (the lecture turn's topics 1, 2, 6 and 8 are gone from the
   coverage arm's atoms as they were from the admission arm's), and the fact that a turn is an *utterance* rather
   than a set of propositions.

Both are consistent with 0.99 atoms per turn. A model told *if the message states five things, return five
statements* returned one, on average, for the second run in a row -- on turns capped at 400 characters. That is
the ceiling this reading establishes, and it is a property of the call shape rather than of a sentence in the
prompt: one call per turn, asking a non-reasoning model to enumerate, produces a condensation.

### 6.2 Bar 3 passed, and the bill the bar does not measure

The registered bar is the reader's prompt, and the reader's prompt halved: 2,549 tokens per question against
5,151. Both sides are read the way the earlier registration read them, so the two are comparable and this one is
better: the treatment is the delivered prompt the artifact records (mean 10,477.5 characters per question) at the
4.11 characters per token that registration calibrated on this corpus, and the control is the provider's own
usage (3,090,881 prompt tokens over 150 questions × 4). At the repository's own 3.8528 constant the ratio is
0.528, which is the same verdict from a different divisor -- worth stating because a bar that passes at one
constant and fails at another is a bar that was never about the mechanism.

The **customer's** bill is not that quantity. The proposer is 2,968 calls and 3.1M prompt tokens of the run's
8.31M, and the total is 13,855 prompt tokens per question against the control's 5,151 -- **2.7×** -- with the
prompt cache hits falling from 96.1% on the control side to 53.6% on the treatment side, because evidence that
differs per question cannot share a prefix. So a mechanism that halves what the reader reads doubles what the
deployment pays, and loses 14 points of accuracy doing it. The bar was written before the number existed and it
stays as written; what this paragraph adds is that passing it would not have made the mechanism shippable.

## 7. What this closes

§2's decision rule, first row: **bar 1 fails, so there is no third prompt.** Two prompts, two readings, the same
retention and the same loss. The line closes at the renderer, and the two mechanisms §6.4 of the earlier
registration left open are answered by this run rather than deferred:

- *"a renderer whose prompt is asked for every fact"* -- measured here, and the model does not answer it. 0.99
  atoms per turn is the answer of a condensation engine, not of an enumerator.
- *"a renderer that prints the turn and the atoms"* -- not registered, and this reading is why it is not next:
  it can only add tokens (bar 3 would fail by construction, §6.2 says the total is already 2.7×), and its claim
  would be accuracy rather than cost. That is a different product question with a different bill, and it needs
  its own registration rather than this one's leftovers.

What survives, and what it cost:

| | state after this reading |
| --- | --- |
| `assembleMemory` | unchanged: no `extraction` key, since `PREREGISTRATION-EXTRACTION.md` §4 withdrew it |
| `CortexMemory` + `prepareExtraction` | unchanged: the seam a dispatch constructs, and the only caller |
| `COVERAGE_TEMPLATE` | shipped in `cortex-core`, reachable by a dispatch, **not** offered by any profile |
| the census | now carries `promptVersion`, so a label and a run cannot disagree |
| 94.78 + 5.90 + 6.12 + **7.89** CNY | the four dispatches this line spent, and the reason it is closed rather than tuned |
