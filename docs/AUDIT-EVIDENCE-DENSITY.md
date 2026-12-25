# What the evidence block spends its characters on

`§236.127` closed the selection axis by measurement: 120 of 121 multi-session questions score every
turn and every prompt spends its entire room, so what a reader gets is decided by characters, not by
ranking. This is the census of those characters, taken from the same paid artifact
(`46416614554`, 121 questions, `MR` only) at **zero cost**.

## The composition, measured on the rendered block

Every number below is computed from the artifact's own admitted turns, rendered exactly as the arm
renders them (`N. ` + the first 400 characters + a blank line between items):

| component                             |  characters |      share |
| ------------------------------------- | ----------: | ---------: |
| the turn's text                       |   4,642,485 | **83.22%** |
| `[date]` stamp in front of every turn |     608,475 | **10.91%** |
| `user:` label in front of every turn  |     170,373 |      3.05% |
| the item number (`N. `)               |     108,627 |      1.95% |
| the blank line between items          |      48,436 |      0.87% |
| **format, all of it**                 | **935,911** | **16.78%** |

`16.78%` is the number `§236.127` set a bar for: it said a dispatch is worth pricing only if format is
at least 15% of the block. It is.

## Of the format, how much repeats itself

The `[date]` stamp is the same string on every turn of a session, so the question is whether the
corpus ever interleaves sessions. It does not:

| quantity                                                  |                          value |
| --------------------------------------------------------- | -----------------------------: |
| turns carrying a stamp                                    |                         24,339 |
| distinct stamps                                           |                          5,546 |
| turns per stamp                                           | **4.4** (median run 5, max 38) |
| questions where a stamp reappears after a different stamp |                   **0 of 121** |

Zero is the load-bearing reading. It says every distinct stamp forms exactly one **contiguous run**,
i.e. the stamp is constant inside a session on all 121 questions -- so printing it once per run
conveys the same turn-to-date mapping as printing it 4.4 times.

| reformat                                                | characters freed | share of block |
| ------------------------------------------------------- | ---------------: | -------------: |
| print the stamp only when it changes                    |          469,825 |      **8.42%** |
| drop the `user:` label when every delivered turn is one |          170,373 |      **3.05%** |
| both                                                    |          640,198 |     **11.47%** |

11.47% of a 45,885-character prompt is **5,263 characters**, which at the arm's own average of 228
characters per rendered turn is **23 more turns** in a room that `§236.127` measured as the binding
constraint. `§13.283` measured the same class once before -- the per-turn source id was 13.83% of the
block -- and the arm adopted `evidence-blocks-unsourced` on the strength of it. The stamp is the
remaining instance of the pattern, and it is larger than what the source id cost.

## Why this is not "compressing the evidence"

Three properties separate the reformat from a change of content, and each is checkable without a
reader.

1. **The information is unchanged, by construction.** The rule is "print a stamp when it differs from
   the previous turn's", not "print the session's first stamp". A corpus whose turns each carry a
   different timestamp -- a chat log with per-message clocks -- is reformatted by exactly zero
   characters, so the mechanism cannot lie about a corpus it was not measured on.
2. **It is the same information the session header already carries -- when the clock is on.** `sessionClock`
   writes a session's own date range into its boundary line, which is precisely this string printed once. The
   registered arm runs with the clock **off**, so the first turn's stamp is the only date the block states;
   that is why the rule prints the head of every run rather than only runs after the first, and it is what
   keeps the boundary annotation's input intact.
3. **It changes no rule.** The duplicate rule ("one event is one line"), the merging sentence, the
   `Session N` header and the item numbers are all untouched, because they are what the block's
   reasoners address.

What it does change is **what fits**: 23 more turns of the same corpus, delivered under the same
room, at the same token cost.

## The `user:` label, which is a property of the arm rather than of the corpus

`evidenceRoles: user` on `multi-session` and `temporal` means every delivered turn is a user turn --
`roleCensus` reports `{user: 190}` on the question inspected, and the same shape on all 121. A label
that never varies is 3.05% of the block for no discrimination. Dropping it is lossless **only** on a
configuration where the roles are filtered; a mixed block must keep it, and the mechanism therefore
reads the census the product already computes rather than a constant.

## What this does not license

**Not a shipped change.** Nothing here moves until an accuracy read exists: the reformat is a different
prompt, and `§13.104`, `§13.124` and `§13.207` are three occasions on which a change that was
information-preserving on paper cost questions. The bar is registered in
`cortex-docs/docs/PREREGISTRATION-EVIDENCE-DENSITY.md` before any dispatch.

## How it is wired, and why as a contract

The mechanism is `PromptContract`'s `evidence-blocks-compact`, whose rendering is `labels-on-change`. It is a
contract rather than a new dispatch input for three reasons, and the third is the one that decided it:

1. the workflow sits at GitHub's ceiling of 25 `workflow_dispatch` inputs, and the contract is already the
   axis that carries "how this run renders" (`§13.279`, `§13.283`, `§13.346` each added one);
2. a new field would need four rings of wiring (product option, arm option, workflow, dispatcher) and would
   add a thirty-eighth field to the artifact, where every ring left unwired is `§13.383`'s "configured, never
   received";
3. the control is `evidence-blocks-unsourced` and the treatment keeps its instruction **by reference** and its
   assembly **by table entry**, so the only difference either artifact can record is the labelling.

Two rules travel under one flag -- stamp-on-change, and the role label withheld on a uniform block -- and that
is stated as a cost rather than a convenience: an `E1` pass is evidence about *this rendering*, not about which
of the two rules moved the number. Decomposing them is the follow-up only if it passes; if it fails the axis is
closed whole.

**Not a claim about `TR`.** The census is `MR`-only, because the artifact is. `temporal` shares the
renderer and the role filter, so the number is expected to carry; expected is not measured, and the
registration says so.

**Not a claim about the 400-character window.** This file's earlier round measured that too: 9.6% of
admitted turns are cut, and the gold string sits in a removed tail on **0 of 21** failures against
**11 of 100** successes. The window is not what the failures lost, so widening it is not the next
experiment even though it is the same shape of question.

## Re-tested on the registered generation (round 161)

The December 7 readout was taken on a code generation whose `MR` read 82.64%; the registered arm now reads
89.88% on the same 121 questions. A same-head two-arm pair was dispatched to re-measure the contract at that
level: control `evidence-blocks-unsourced` (run `51745679962`) against treatment `evidence-blocks-compact`
(run `51751496834`), both head `cdd89b83`, 121 questions x 4 repetitions, the contract the only field the two
readouts differ in.

| reading | control | treatment | difference |
| --- | ---: | ---: | ---: |
| pooled accuracy (484 judgments) | 435/484 = **89.88%** | 434/484 = **89.67%** | **-0.25 questions** (per-question mean) |
| per-run correct | 108 / 107 / 110 / 110 | 109 / 107 / 107 / 111 | +1 on the majority vote (109 vs 108) |
| prompt tokens (feature side) | 6,212,406 | 5,329,252 | **-14.22%** |
| delivered turns, mean | 194.3 | 214.4 | **+10.3%** |
| delivered characters, median | 48,344 | 48,307 | -0.08% (the room is full) |

**The contract is non-inferior and cheaper.** The accuracy difference is a quarter of a question on 121 x 4
(strict-majority 110 against 108, up 4 / down 2) and the token saving is larger than the December 7 readout's
10.0%: the characters the labels freed are bought back as turns, `+20.1` of them inside the same 48,460-character
room. That is the same mechanism the earlier round saw (+21.94 turns) at a higher accuracy level, and it is the
first time the saving is reported as a percentage of *prompt tokens* rather than of block characters.

**The bill does not show the saving, and the reason is not the contract.** The treatment was billed 6.86 CNY
against the control's 4.91: the control's prompts are byte-identical to earlier archived `MR` runs, so their
prefix cache was warm (96.5% hit), while the treatment's prompts are new text (76.7% hit, i.e. only the
repetitions inside the run). Prompt tokens is the mechanism measure; the paired bill is priced by cache warmth.

**What it does not do.** No accuracy gain (the criterion that asked for `+3.0` failed), so this is a cost
lever and not a candidate mechanism. No default changed: the contract stays selectable, and a full 500 x 4
confirmation with the fingerprint re-read is the registered next step, not this round's dispatch. Evidence:
`cortex-docs/evidence/longmemeval/compact-rendering-retest.json`; pre-registration:
`cortex-docs/docs/PREREGISTRATION-COMPACT-RENDERING-RETEST.md`.

## Full 500 x 4 confirmation (round 162)

The registered next step was taken: two arms at one head (`43ac6dc4`), all six routes, 500 questions x 4
repetitions, control `evidence-blocks-unsourced` (run `51760367627`) against treatment `evidence-blocks-compact`
(run `51767211533`).

| reading | control | treatment | difference |
| --- | ---: | ---: | ---: |
| pooled accuracy (2,000 judgments) | 1,871/2,000 = **93.55%** | 1,875/2,000 = **93.75%** | **+0.20 points** |
| majority verdict (500 questions) | 473 | 472 | -1 (up 4 / down 5, McNemar p = 1.0) |
| prompt tokens (feature side) | 14,610,188 | 13,238,107 | **-9.39%** |
| prompt tokens per question per run (`C1`) | 7,305.1 | **6,619.1** | -9.39% |
| delivered turns, mean | 85.3 | 94.2 | **+10.4%** |
| delivered characters, median | 23,811.5 | 23,810.5 | the room is full |

**Same mechanism, smaller share.** On `MR` alone the saving was -14.22%; across the file it is -9.39%,
because the label share of the five other routes is 2.8-3.1% against `MR`'s 10.51%. The freed characters are
again bought back as turns (+10.4%) inside the same character room. Per capability: IE 95.33 -> 96.00,
MR 90.91 -> 89.26, KU 90.28 -> 90.28, TR 94.49 -> 95.28, ABS 100 -> 100; every gate threshold holds.

**The bill again moves the other way.** Control 10.20 CNY against treatment 13.23 on list prices, because the
control prompts hit the provider prefix cache at 93.9% and the treatment's are new text at 82.2%. The
mechanism measure is prompt tokens.

**What this licenses.** All five criteria (F1-F5) pass, so adopting the contract as the registered
`promptContract` is authorised; the adoption itself is deferred to the next round because re-recording the
baseline from this artifact would also move `judge.source` (`reader -> pinned`) and refresh schema fields
that the reading did not move. Evidence: `cortex-docs/evidence/longmemeval/compact-full-confirmation.json`;
pre-registration: `cortex-docs/docs/PREREGISTRATION-COMPACT-FULL-CONFIRMATION.md`.

## Adopted (round 163)

The adoption the previous section authorised was executed as §13.384. `evidence-blocks-compact` is now the
registered `promptContract`: `arm-config-baseline.json` is re-recorded from the treatment run `51767211533`
(93.75%, 6,619 prompt tokens per question), the dispatch table and §10.3 name the same value,
`REGISTERED_ARM.promptContract` moved in `packages/cortex-memory/src/registered-arm.ts`, and the evidence
files were re-read through their own tools (`categories.json` `S1`–`S5`, `cost.json` `C1`, `evidence-budget.json`).
`C1` therefore reads 6,619, which is the −9.39% this document priced against the 7,326 previous registration;
what is left of the 6,000 aim is 619 tokens of the `multi-session` room (`COST-AND-ACCURACY.md` §19).

One product interaction had to be repaired for the default to be safe. The compact rendering withholds the
`user:` label on a block whose turns share one role, and `semantic-facts.ts`'s record splitter required a
speaker before the date bracket — so every authorised substitution on a `reviewPass: supersede` arm became an
update that `semanticUpdateFrom` refused, and the carry/timeline tests failed on the composed product. The
splitter now reads the date bracket with the role label optional, and the regression is pinned in
`semantic-facts.test.ts` with a role-less record.

## Updated (round 165): the room moved, the density did not

§13.385 cut the `multi-session` room from 48,460 to 35,000 characters on the full 500 x 4 pair
(`51794300574` / `51813616563`): `C1` 6,619 -> **5,939** and the 6,000 aim is met, pooled 93.75% -> 93.25%
(-0.30 points), question majority -4 (p = 0.424), all capability gates held
(`COST-AND-ACCURACY.md` §22). The density contract this document measured is unchanged: the same compact
rendering runs, and the 121 `multi-session` prompts deliver 34,894 mean characters instead of 47,935. The
6,619 reading above is the §13.384 registration at the 48,460 room and stays as the record it is.

