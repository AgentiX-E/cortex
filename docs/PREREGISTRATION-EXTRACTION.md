# Pre-registration — the reader is shown atoms instead of turns

**Status:** pending. Dispatchable, not dispatched.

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
