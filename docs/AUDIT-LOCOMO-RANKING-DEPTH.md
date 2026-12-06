# AUDIT — what the second look returned, and the depth the ranking actually needs

**Status:** decided. One dispatch (`47645471627`, LoCoMo category 1, 282 questions, 4 repetitions, ≈¥22).
The registration it answers is `PREREG-LOCOMO-SECOND-LOOK.md`; the diagnosis it corrects is
`AUDIT-LOCOMO-MULTIHOP-DELIVERY.md`.

## 1. The verdict, in one table

| criterion | registered bar | reading | verdict |
| --- | --- | --- | --- |
| **E1** delivery | `shown` +30 questions **and** median share of the 95 delivery failures +10 points | full-delivery questions **66** of 281 (the reference had **73**); share **57.6%** (reference 55.1%) | **refuted** — delivery did not move, and in the count of complete questions it fell |
| **E2** accuracy | `b − c ≥ 6` and `p ≤ 0.05`, majority over four repetitions | `b = 23`, `c = 17`, net **+6**, exact McNemar **p = 0.4296** | **refuted** — a net of six on forty discordant pairs is a coin flip |
| **E3** leakage | `c ≤ b/2` | `17 ≤ 11.5` is false, so no leak: the buys do not exceed twice the sells | passes |
| **E5** cost | tokens per correct answer `≤ +25%` | 24,831 vs 24,356 = **+1.95%** | passes |
| **E6** administered | `readerSearchCounts.attempted > 0` | `attempted 1128`, `queries 1127`, `refused 1`, `promoted **0**` | administered, **and inert** |
| **E7** confound | control within ±5 points of 35.82% | control **55.32%**, +19.5 points away | **triggered** — see §2, where it is the finding rather than a confound |

`E6` is the line that changes what the run means. The stage ran on every question and wrote 1,127
second queries, and **promoted zero sessions**, because `sessionBudget` is `unbounded`: the first pass
already holds every eligible session, so "a session the second query found that the first did not" is
an empty set by construction. What the stage still could do was re-rank turns *inside* the sessions,
and it did — **178 of 282 prompts changed**, with character deltas between −349 and +218, because the
48,000-character room stops mid-turn and a reordering moves that boundary.

So the honest description of the treatment is not "a second look that widened the window". It is "a
re-ranker that never widened anything", and as a re-ranker it bought +1.68 points at p = 0.43 while
rewriting 63% of the prompts. **Rejected.** The product switch stays, unregistered and off.

## 2. The number the run carried in by accident

The control side of that dispatch is `cortex-memory` with the registered arm's `relevanceSignal:
self-index`, and it read **55.32%** first repetition (54.34% over four). Every LoCoMo number this
repository holds was produced with `relevanceSignal: none`, because the workflow declared no relevance
signal and the harness defaults to `none` — the 35.82% this campaign has been reasoning from included.

The two runs are the same corpus (`sha256:79fa87e9…`), the same reader (`deepseek-chat`, temperature
default, thinking disabled), the same judge, the same prompt contract, the same 48,000-character room,
the same four repetitions, and the same scorer. The configuration diff is one live field:
`relevanceSignal: none → self-index`. (`goldAccount` moves too, but it is *derived* from
`relevanceSignal` and the pool count — a label, not a switch.)

| | `none` (47008330663) | `self-index` (47645471627 control) |
| --- | ---: | ---: |
| first-repetition accuracy | 35.82% (101/282) | **55.32% (156/282)** |
| four-repetition mean | 36.08% | **54.34%** |
| 95% Wilson CI | — | 49.48%–61.01% |
| gold delivered | 9,504/17,235 = 55.1% | 9,931/17,235 = 57.6% |
| questions with all gold | 73/282 | 66/281 |
| declines per run | 62.8 | 40.0 |

**+19.5 points, at the same gold coverage.** That is the part worth sitting with. The delivery share
moved by 2.5 points and the count of complete questions *fell* by seven, so the accuracy gain cannot be
a recall effect. It is an effect of **which** 271 turns the reader saw: arrival order fills the room
with whatever came first, self-index fills it with turns that share the question's words, and the
reader answers better when the window's distractors are at least on-topic.

Two consequences:

- `AUDIT-LOCOMO-MULTIHOP-DELIVERY.md` §4's reachability table was computed on an arm that does not
  rank. Its arithmetic is still correct for that arm; its *conclusion* — "the disease is selection" —
  survives, but the population it priced (95 delivery failures, 4.9% conversion) belonged to `none`.
- The repository's LoCoMo record is understated by about twenty points. Nothing published claimed the
  corpus was on the registered arm, but nothing said it was not either, and the omission was load-
  bearing for five rounds of zero results.

## 3. Where the headroom is, measured

`tools/evidence-depth-curve.mjs` on the artifact:

```text
recall  pool / total      100.0%    every gold turn is in the ranking's candidate list
kept    carried / pool     57.6%    the room stops at a median of 271 turns
K@90%                       544     depth needed to cover 90% of gold
```

`goldRanks` says `never = 0`: the ranker surfaces every gold turn, and the missing ones sit at a
**median rank of 429** (p90 610, max 679) while the window delivers 271. `tools/gold-room.py` prices
the alternative: of the 215 questions whose gold was incompletely delivered, **214 would have fitted
inside the same 48,000-character room had the selector chosen them**, and one is a genuine room
failure. So the room is not the constraint and the ranking is not blind — it is *shallow*.

The accuracy follows a threshold, not a dose:

| delivery share | questions | accuracy |
| --- | ---: | ---: |
| 0.0–0.2 | 44 | 52.3% |
| 0.2–0.4 | 35 | 51.4% |
| 0.4–0.6 | 74 | 51.4% |
| 0.6–0.8 | 53 | 54.7% |
| **1.0** | **66** | **74.2%** |

Half the evidence is worth nothing; all of it is worth 22 points. Holding the reader at the
full-delivery rate and converting every partial question gives the ceiling this arm can reach with a
perfect selector at this room: **74.0%**, i.e. **+16.5 points** over 57.45%.

Depth, at 271 turns delivered and the same reader:

| depth | questions with all gold |
| ---: | ---: |
| 271 (current) | 70 / 281 = 24.9% |
| 350 | 104 = 37.0% |
| 450 | 173 = 61.6% |
| 544 | 218 = 77.6% |
| 700 | 281 = 100% |

## 4. The decision this rules out, and the bar it sets

A doubled room (96,000 characters) would put all gold inside the window for 218 of 281 questions and,
at the observed full-delivery rate, would land near **69%** — about ten of the sixteen available
points, for **twice the prompt tokens** (≈¥44 per four-repetition dispatch against ≈¥22, and 13,912 →
≈28,000 tokens per question forever). That is buying with cost what the ranking can have for free, and
this campaign's own rule — a change is adopted when the accuracy-and-cost normalised score rises, not
when accuracy alone does — refuses it.

So the next thing to move is the ranking, and the bar is stated before the work rather than after it:

> **A ranking change is worth a dispatch when, at the same 48,000-character room, `K@90%` falls from
> 544 to ≤ 271** — the depth the room already buys — **without losing coverage in the 0–40 band**
> (currently 13.8% at K=40).

That is an offline measurement: the same questions, the same gold, an embedder, and no reader. It costs
embedding calls and no completions, and `CORTEX_ARM_OFFLINE=1` already exists for exactly this shape of
measurement (`lexical-recall.yml`). Nothing about it needs a dispatch until it clears the bar.

One thing the instrument refuses today, recorded here so the next round does not rediscover it:
`offline-instrument.ts` requires `indexEmbedding: none`, because it was written to price the **lexical**
channel. The ranking this arm actually uses is lexical **plus vector**, so the bake-off's first task is
the same one this round's `gold-room.py` repair was — the instrument measures a configuration the arm
does not run, and a curve read off it would price the wrong ranker. Either the instrument grows a vector
mode (embedding cost only, no completions) or the bake-off states plainly that it is ranking the lexical
channel alone.

## 5. Two instrument defects fixed on the way

Both are the campaign's recurring shape — a field that exists, is correct, and is not read where the
decision is made.

**A dispatch input that no run read (2 workflows).** `benchmark-locomo.yml` and
`benchmark-longmemeval-m.yml` both declared `ablation_runs` and neither passed it;
`bench/run-ablation.ts` reads `process.env['ABLATION_RUNS'] ?? 4`. Every dispatch therefore ran four
repetitions and the input only ever agreed with the default — so the one knob that multiplies a
dispatch's cost could not be turned, and a request for two runs bought four. The repair is the
invariant rather than the instance: a gate asserts that **every `workflow_dispatch` input in every
workflow is referenced in the handler**, and separately that the repetition count reaches the variable
the bench reads. Three mutations (delete the wiring, read the right input into a wrong variable, add an
unread input) each fail exactly one assertion. A bad value now refuses before spending: `ablation.ts`
already rejects a non-positive-integer run count.

**A budget recorded as the name of its default.** `gold-room.py` read only
`memoryArmConfig.maxPromptChars`, which is absent when the arm takes the default — and for this
artifact it refused with "no budget to price the gold against" while the same config block carried
`effectivePromptChars: {…: 48000}` and the prompts were 47,893 characters long. The fallback reads the
effective map when it names one value, refuses and names the ambiguity when it does not, and never
overrides an explicitly chosen budget. Four tests, three mutations, each discriminating.

## 6. Cost

| item | cost |
| --- | --- |
| the dispatch (30.8M prompt tokens, 94% prefix-cached, 90k completion) | ≈¥22 |
| the refused dispatch before it (0 completions, 379 embeddings) | ≈¥0.05 |
| the instrument work in this round | ¥0 |

## 7. What this does not say

It does not say the second look is a bad mechanism — it says this corpus cannot administer it: with
`sessionBudget: unbounded` and a room that is not the constraint, a stage whose contract is "widen the
window" has nothing to widen. A corpus where the budget binds would be a fair test, and the arm has
never been dispatched on one. It also does not say Cortex is at 55% on LoCoMo in any comparable sense:
the published 88.83% (MemOS) and the rest of that table were read with different readers and judges,
and the parity gate has not been passed.
