# Pre-registration — the reader is shown atoms instead of turns

**Status:** decided. Dispatched 2026-12-11 as `48704774588` and read in §6: bar 1 **failed** by 34.5 questions (−22.5 against +12), bar 2 passed at 0.542, `D1` passed at 7.1%. The bars in §2 and the void rule in §4 are unchanged; §6 records what the reading obliges.

**The block is gone.** This registration said `Blocked on: extraction` for one round, because
`assembleMemory` had no such key. It has one now -- `extraction: { llm }` builds the shipped gates and
`extraction: { propose }` takes a caller's -- so an arm can carry this treatment. Ledger rows 37 and 38
are `product` (gated on the option's absence), and `guard:prereg-knobs` reads this registration
`buildable` for a reason that is now true: `extraction` is a name the composition root accepts.

**The instrument is gone too, and that was the second block.** §2 wrote its control column as "the
registered arm dispatched at the same commit", i.e. a **second run** -- on a corpus whose between-run
drift this repository prices at 1.7-2.1pp (8.5-10.5 questions on 500), against a bar of nine. A bar
smaller than the noise of its own control is not a bar, which is the sentence `arm-pairing.ts` was written
for. `CORTEX_MEMORY_AB=extraction` is now the ninth pairing: one job, one corpus, one key (`atoms` vs the
turn it replaces) between the sides, and `CORTEX_MEMORY_EXTRACTION` is derived from it rather than set
beside it, so the switch and the pairing cannot disagree.

**What is still missing is the dispatch, and it is the only thing missing.** Pricing in §3, the bars in
§2 and the void rule in §4 are unchanged. The two readings §2 asks for now travel on the artifact the
dispatch writes: `memoryArmConfig.extraction` says which side was administered, `AblationReport.extraction`
carries the pipeline's census with `verbatimShare` recomputed from its own two counts (`D1`), and
`assertExtractionReached` refuses to write an artifact whose label and bill disagree -- a control that
extracted, or a treatment that did not.

## 0. What is being tested, and why now

Every published number in this repository is produced by rendering turns. `S10` prices the alternative
from the competitor side (*a system can beat a verbatim window by choosing what text it prints*), and
the product has no way to print anything else: `buildProposerPrompt` is exported from `cortex-core` and
imported by nothing outside its own test (`AUDIT-LEDGER-COMPLETENESS.md` §4, ledger row 37 = `blocked`).

The treatment is one sentence long: **extract each turn once, at ingest, into atoms that cite their
turn and span, and print those on `IE` instead of the turn.** The bill moves from read time to write
time; the prompt gets shorter for the same answer.

## 1. What is already measured, and what is not

| fact | reading | source |
| --- | --- | --- |
| printing the fact rather than the turn is worth up to 6 points at 6.8K tokens | 94.4% | `S10`'s competitor row (Mem0, vendor, grade C) |
| the same suite at this arm's configuration | 91.1% at 7,326 prompt tokens | registered arm, `SOTA-BASELINE.md` |
| atoms are not being cut out of sentences | **not measured** — `D1` is `unrun` because no sender exists | `ACCEPTANCE-MATRIX.md` `D1` |
| a window inside a turn | +3 questions, `S10` passes | `MEASURE-TURN-WINDOW.md` |

What is *not* measured, and is the reason this registration is on `IE` alone: whether atoms **hurt**
the routes whose answers are counts over items. `MR`'s gold is a list across sessions; an atom is a
single fact, and a renderer that prints facts can lose the item boundaries a count needs.

## 2. The registration

| item | value |
| --- | --- |
| arm | the registered configuration plus `extraction=atoms` |
| treatment knob | `assembleMemory({ extraction: { propose, promptVersion } })`, dispatched as `CORTEX_MEMORY_AB=extraction` |
| population | LongMemEval-S, every `IE` question in the file, four repetitions, paired by question against the same cognitive system printing turns in the same job |
| bar 1 | **net ≥ +12 correct** on `IE` (7.5 points of 150), sign-flip exact test at α = 0.05 |
| bar 2 | prompt tokens per question **≤ 0.85×** the control's, i.e. at most 6,227 against 7,326 |
| bar 3 | the control's prompts are byte-identical to the registered arm's (`promptDigest`, one instrument, two arms) |
| revert rule | **bar 1 fails, or bar 2 fails, or `D1` reads above 45%**: the option is removed from `assembleMemory` rather than defaulted off, because an option that is defaulted off and measured worse is dead configuration with a paragraph |
| `D1` guard | the same dispatch reads `D1` on its own atoms; above 45% the proposer is cutting sentences rather than extracting facts, and the arm is void at any accuracy |

**A correction made before the first dispatch, and why it is a correction rather than a move.** This
table said "120 `IE` questions" and "net ≥ +9 (7.5 points)" — two statements that agree with each other
and with neither the corpus nor the rest of the register. `IE` is **150** of the 500 questions
(`single-session-user` 70, `single-session-assistant` 56, `single-session-preference` 24), which is what
`PREREGISTRATION-CORTEX-MEMORY-ARM.md` has recorded in four places and what `COST-AND-ACCURACY.md`
§342 prices. 9 of 120 is 7.5%; 9 of 150 is 6.0%.

The **point** bar is kept and the question count it was derived from is fixed, so bar 1 becomes +12.
The alternative — keeping "+9" — would have loosened a 7.5-point bar to 6.0 points by a typo, and a bar
that moves by a fifth when its denominator is corrected is a bar nobody can read the result against. The
population is unchanged in kind (one capability, whole population, no sampling), and the dispatch is
`capability=IE` with no `limit`, which is the only spelling the spend gate accepts for a whole
capability.

Bar 2 is stated as a *fraction of the control's bill* rather than as an absolute, because the control
is the thing the customer would otherwise run. 0.85 is the number `S16` already uses for the same
question, so two rows pricing the same trade cannot disagree about what "cheaper" means.

Bar 3 exists because this is the one mechanism in the campaign whose treatment is **a different
prompt**, and a prompt difference that nobody verified is how the `idf` row in §16.4 came to be
retracted. Two arms that delivered the same digest were told apart by nothing but reader variance.

## 3. Cost, before it is spent

| step | what it costs | why |
| --- | --- | --- |
| extraction at ingest, 500 questions × 4 repetitions | one call per turn per corpus, memoised by wording and prompt version | the write-time bill; the same corpus repeats across repetitions, so the memo serves three of four |
| reader | 150 questions × 4 × 2 arms | the read-time bill, and it is smaller than the control's |
| **estimated** | **¥15–22** for the pair | one full-500 arm at this scale has cost ¥17.16; this is one capability, two arms |

The estimate is a bound rather than a quote: the first dispatch is also the one that measures whether
the memo hits, and `AblationReport.extraction.cache` is where that reading lands (`hits` per call,
`drifted` for a prompt version that invalidated its own entries).

`D1` is read twice and from both ends, because it is the one bar that can void the arm after the money is
spent. The producer refuses a bad one in process (`assertExtractionReached`, the receipt named in the
preamble). The reader (`tools/readout-arm-run.py`) prints the census and the share beside the 45.0% bar and
carries the field into the 40 KB projection, so a judgement does not depend on opening a 60 MB artifact --
the transfer that stalled on `44962474136` is why the projection exists at all. A missing census prints as
*no reading* rather than as `0%`: `verbatimShare` is `null` when no atom was published, and a zero would
pass the bar on the worst possible evidence.

## 4. What would make this registration wrong

1. **Atoms that are slices.** If `D1` reads above 45%, the "atom" is the first 240 characters of a
   turn and the mechanism is a window with extra steps. The arm is then void — not a miss, a void —
   because a window has already been measured (`S10`, +3) and this would be that result wearing a
   different name.
2. **A bill that does not move.** If bar 2 fails, extraction moved work from read time to write time
   without making the prompt cheaper, which means the atoms are longer than the turns they replaced.
3. **A gain that is all `IE` and all losses elsewhere.** The registration is on `IE` because that is
   where the mechanism is aimed; a full-500 dispatch that gains 9 on `IE` and loses 9 on `MR` would
   pass bar 1 and be a regression, so the full-500 read is the *next* step and not a formality.

## 5. The first dispatch, which died, and what it corrected

`48575420551` is the registration's first dispatch and it produced **no reading**. It was killed by the
provider at question 100 of 150 in the first of eight passes:

```
LLM request failed: 402 Payment Required — {"error":{"message":"Insufficient Balance"}}
48,928 calls · 49.97M prompt tokens · 6.29M completion tokens · 3h44m
balance at dispatch 94.78 CNY -> 0
```

That is not a bar that failed. It is an instrument that spent 15-22 CNY's registration against 94.78 CNY of
account to reach two thirds of one pass, and the correction is recorded here because a registration that
moves after seeing a number is not a registration. **No bar moved.** What moved is the implementation, and
the reason is that the implementation did not do what §2 says it does.

### 5.1 The bill was the haystack, not the prompt

§2's sentence is "the bill becomes proportional to what is printed". Printed is a decision the **width**
makes. The arm asked the proposer about every turn the route admitted, before the width ran, so it bought
atoms for text the reader never sees — the waste §2's own paragraph exists to avoid, reintroduced by the
order of two statements. Measured: 48,928 calls against 96 questions is ~506 calls per question, where a
prompt of 7,326 tokens carries tens of turns.

The fix is a placement: substitute over `AssembledPrompt.carried` (the turns the prompt prints) and assemble
again over exactly those identities. The control arm still assembles once, so its prompt is the registered
one byte for byte.

### 5.2 The treatment was two variables

A substituted turn is shorter, and the width funds a share of relevance mass measured in rendered
characters — so shortening turns let the same budget carry more of them. On the 120-turn fixture in
`assemble-extraction.test.ts` the control prints 39 turns and the arm that substituted first printed 120.
The delta of such a run would have been "distillation **plus** 3x the evidence", and §2 registers a
rendering.

Both defects are the same defect seen from two sides: the substitution happened before the thing that
decides what the reader sees. Both are now asserted, not intended — `the reach is the prompt, not the
route` measures the call count against the turns the reader was actually shown, on the delivered prompt.

### 5.3 What the next dispatch's projection rests on

The 15-22 CNY band is unchanged, and it is now a consequence of the pipeline rather than an estimate about
it: at `maxPromptChars` 48,000 with the 400-character turn cap, a question prints on the order of 72-120
turns, each costing one proposer call served once across four repetitions from the memo. The next dispatch
reports `extraction.calls` in its own artifact, which is the number that confirms or refutes this paragraph —
and `PartialAblation.extraction` now carries the same reading on the failure path, so the confirmation does
not depend on the run finishing.

**A dispatch that cannot be priced is a dispatch whose bill is the account.** The account was the ceiling
here: nothing in the arm refused a call, and the provider was the first thing to say no. A spend ceiling
derived from the artifact's own `extraction.calls` is the next instrument, and it is deliberately not
invented here — a made-up ceiling is a number that would have to be trusted rather than checked.

## 6. Result — the reading

Run `48704774588` executed the registration as written: `capability=IE` (all 150 questions), four repetitions,
`pairing=extraction`, the registered reader, judge and room table. It finished in **16 minutes** and
billed **5.90 CNY** at list price (8,128,999 prompt tokens, 79.6% of them cached, 429,016 completion
tokens). The dispatch before it, `48575420551`, spent 94.78 CNY and 3h44m to reach two thirds of one
pass and `402`; §5's placement fix is **16x cheaper and 14x faster** than the run that failed, and that
is the first thing this dispatch measures.

| bar | what it asked | reading | verdict |
| --- | --- | --- | --- |
| 1 | net ≥ +12 correct on `IE` | **−22.5** (27 sold, 5 bought; exact McNemar p = 1.1e-4) | **fail** |
| 2 | prompt tokens per question ≤ 0.85× the control | **0.542** (2,799 against 5,161) | pass |
| 3 | the control's prompts byte-identical to the registered arm's | **unread** — `48098500569`'s artifact has expired, so no digest pair exists | unread |
| `D1` | `verbatimShare` ≤ 45% | **7.1%** (671 of 9,449) | pass |

Accuracy: control **95.00%** on `IE` (aggregate of four; 143/150 on the first pass), treatment **80.00%**
(121/150). Wilson intervals [90.68, 97.72] and [73.61, 86.19] do not overlap; Welch p = 6.2e-8.

**No bar moved, and the revert rule fires.** §4 says bar 1 failing removes the option from
`assembleMemory` rather than defaulting it off, and that is what happens -- as a change of its own,
because the withdrawal has to relocate the two guards this option's tests hold (`the reach is the prompt,
not the route` and `holds the evidence set still`) rather than delete them with the seam.

That withdrawal has landed (§6.3), and it corrects a sentence this section carried: **the manual had
offered it.** `USER-MANUAL.md` §6.1.3 showed a compiling `assembleMemory({ extraction })` example with the
census readout beside it, so the mechanism was not merely reachable, it was documented -- which is the
opposite of "nothing ships it" and is the one claim in this registration that was wrong. The example is gone,
the section now states the reading and refuses the path, and `DESIGN-EXTRACTION-PATH.md` §11.3 keeps the
correction rather than overwriting it.

### 6.1 Why it lost, and the number behind it

The census is the explanation: **9,449 atoms from 11,912 turns -- 0.79 atoms per turn**, with 6.9% of
turns printing whole because no atom came back. The proposer is `triage-proposer/v4`, which is an
**admission** prompt: it decides what is worth remembering. What an admission filter discards is exactly
the incidental detail an `IE` question asks about.

The exhibit is question `51a45a95`, *"Where did I redeem a $5 coupon on coffee creamer?"*, gold
**Target**. The delivered evidence contained the turn *"Target sends exclusive coupons and promotions to
Target's email subscribers."* The arm answered **"in my email inbox"** -- the action survived the
rewrite, the entity did not. That is not a retrieval failure and not a truncation: the turn was in the
evidence set, and the atom that replaced it named the channel instead of the store.

It is offered as an exhibit rather than as a measurement, because this artifact does not carry the atom
text; what it carries is the count, and the count says the same thing in the aggregate -- the prompt
halved and ten points of accuracy went with it.

### 6.2 `D1` passed, and that is the finding

7.1% is far below the 45% ceiling, so the atoms are **not** slices. The guard was written for the
failure `MEASURE-DISTILLATION.md` priced -- an "atom" that is the first 240 characters of a turn, a
window with extra steps -- and the arm is maximally distant from that. It failed the other way: an atom
that paraphrases is as far from a slice as it is from the turn, and a paraphrase is where a named entity
is dropped without anything in the census noticing.

So the next guard cannot be verbatim share. The quantity that would have caught this is **entity
retention**: of the named entities in a turn, how many survive into the atoms that replace it, printed
beside the share. That is a `MEASURE-` registration of its own and it is not invented here, because a
guard invented after seeing the number it would have caught is a bar drawn around a result.

### 6.3 The withdrawal, executed

§4's revert rule fires, and it fired as a change of its own rather than as part of this reading: `assembleMemory`
no longer has the key, and the two guards this option's tests held moved to `memory-extraction.test.ts` rather
than going with the seam. `DESIGN-EXTRACTION-PATH.md` §12 is the record; the ledger's rows 37 and 38 read
`product-blocked`, which is the state "the mechanism is reachable by a dispatch and by nothing a deployment is
offered".

The instrument that would have caught this is now shipped and reading: `ExtractionCensus.entityRetention`,
defined in `MEASURE-ENTITY-RETENTION.md` before the next dispatch rather than after its number. Its first use
is a diagnosis of this reading -- does the retention share track the 22.5 questions that went -- and **no bar
is registered on it here**, because a bar drawn after seeing the number it would have caught is a circle around
a result.

### 6.4 What this does not refute

The hypothesis in §0 is *"a system can beat a verbatim window by choosing what text it prints"*, and
`S10`'s +3 is a reading about the same idea at a much weaker strength: a window inside a turn. What this
dispatch refutes is the **strong** form built on the admission prompt -- extraction as a lossy rewrite,
one atom per turn. It does not refute a renderer that prints the turn *and* the atoms, or one whose
prompt is asked for every fact rather than for the memorable ones. Both are new registrations, and
neither may reuse this one's bars: this one is spent.

## 7. The diagnosis: what the retention reading says

The instrument `MEASURE-ENTITY-RETENTION.md` defines was read on the same population, the same pairing and the
same registration, three commits later (`48728455590`, dispatched 2026-12-11T06:26Z, tree of `6c9a8907`).

| | first dispatch `48704774588` | diagnosis `48728455590` |
| --- | --- | --- |
| control | 95.00% | **94.83%** (142/150 on the first pass) |
| treatment | 80.00% | **82.67%** (125/150) |
| delta | −15.00 points (−22.5 questions) | **−12.17 points (−18.25 questions)** |
| sold / bought | 27 / 5 | 22 / 5 |
| exact McNemar | 1.1e-4 | **1.5e-3** |
| `D1` verbatim share | 7.1% | **7.0%** (670 of 9,578) |
| entity retention | *not measured* | **35.6%** (9,259 of 26,018 names) |
| proposer calls | 2,974 | **2,968** |
| provider failures | 8 | **4** |

Three readings, and the third is the one this section exists for:

1. **The direction replicates.** A second run of the same registration loses 12.2 points where the first lost
   15.0. Both are significant; neither is a fluke of one afternoon's network.
2. **`D1` passes in both.** 7.0% against a 45% ceiling: the atoms are still maximally unlike slices, which is
   why a guard on shape could never have caught this.
3. **Entity retention is 35.6%.** The atoms kept one name in three. Across 11,912 turns the proposer was handed
   26,018 name-bearing tokens and printed 9,259 of them, and the accuracy that went with the other 16,759 was
   12.2 points. The instrument and the failure are on the same axis, which is the property the first dispatch
   could not establish and the reason the measure was defined before this run rather than after it.

What follows for the next registration is stated in `DESIGN-EXTRACTION-PATH.md` §11 and is not new here: the
axis is **coverage**, not reduction. `triage-proposer/v4` is an admission prompt -- it answers *what is worth
remembering* -- and a renderer has to answer *what is there*. A prompt that asks the second question is a new
mechanism, dispatched under new bars, and 35.6% is the floor it has to clear before its accuracy is read.

The two determinism fixes this dispatch also paid for are recorded in §6.3's commit trail rather than here,
because they are about the arm rather than the mechanism: `render` de-duplicated within one call and the arm
builds one pipeline for all workers, so two workers could ask about the same sentence at the same time and print
different atoms for it; and a provider error was not cached, so a sentence that failed in pass 1 and answered in
pass 3 printed the turn in one pass and atoms in another. `48723144975` and `48725554115` failed repeat identity
on 2 and 1 questions respectively because of those two, and this dispatch is the first whose four passes are the
same experiment.
