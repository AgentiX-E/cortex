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
