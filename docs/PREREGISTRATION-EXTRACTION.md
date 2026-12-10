# Pre-registration — the reader is shown atoms instead of turns

**Status:** pending. Blocked on the option it names.

**Blocked on:** `extraction` -- `assembleMemory` has no such key, so no arm can carry it and nothing
below can be dispatched. `DESIGN-EXTRACTION-PATH.md` is the design that would remove the block.

**How this block is known, and how it is not.** `guard:prereg-knobs` reads this registration
`buildable`, and that reading is wrong in the direction that matters: the word `extraction` occurs in
the dispatch path as *data* -- a workflow `description:`, a JSON blob in a comparison script, a tuple of
axis names -- and the knob census searches text. The comments and docstrings that also carried it no
longer count (`tools/prereg-knobs.mjs` strips those; three tests in `test_prereg_knobs.py` are the
boundary), but a name that survives as vocabulary cannot be told from a knob by any search. So the
block is **declared here rather than detected there**, which is the same distinction the ledger makes
between a row and a derivation, and it is why this paragraph exists instead of an issue.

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
| treatment knob | `assembleMemory({ extraction: { propose, promptVersion } })` |
| population | LongMemEval-S, 120 `IE` questions, four repetitions, paired by question against the registered arm dispatched at the same commit |
| bar 1 | **net ≥ +9 correct** on `IE` (7.5 points), sign-flip exact test at α = 0.05 |
| bar 2 | prompt tokens per question **≤ 0.85×** the control's, i.e. at most 6,227 against 7,326 |
| bar 3 | the control's prompts are byte-identical to the registered arm's (`promptDigest`, one instrument, two arms) |
| revert rule | **bar 1 fails, or bar 2 fails, or `D1` reads above 45%**: the option is removed from `assembleMemory` rather than defaulted off, because an option that is defaulted off and measured worse is dead configuration with a paragraph |
| `D1` guard | the same dispatch reads `D1` on its own atoms; above 45% the proposer is cutting sentences rather than extracting facts, and the arm is void at any accuracy |

Bar 2 is stated as a *fraction of the control's bill* rather than as an absolute, because the control
is the thing the customer would otherwise run. 0.85 is the number `S16` already uses for the same
question, so two rows pricing the same trade cannot disagree about what "cheaper" means.

Bar 3 exists because this is the one mechanism in the campaign whose treatment is **a different
prompt**, and a prompt difference that nobody verified is how the `idf` row in §16.4 came to be
retracted. Two arms that delivered the same digest were told apart by nothing but reader variance.

## 3. Cost, before it is spent

| step | what it costs | why |
| --- | --- | --- |
| extraction at ingest, 500 questions × 4 repetitions | one call per turn per corpus, memoised by `(turn, promptVersion)` | the write-time bill; the same corpus repeats across repetitions, so the memo serves three of four |
| reader | 120 questions × 4 × 2 arms | the read-time bill, and it is smaller than the control's |
| **estimated** | **¥12–18** for the pair | one full-500 arm at this scale has cost ¥17.16; this is one route, two arms |

The estimate is a bound rather than a quote: the first dispatch is also the one that measures whether
the memo hits, and `EmbeddingMemo`'s census is where that reading lands.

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
