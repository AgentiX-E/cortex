# Pre-registration — `S9` at its registered instrument

**Status:** decided — runs `48752804671` (control) and `48764692445` (treatment), both at `caadeae2`, 500
questions × 4 repetitions; all three bars pass and §8 is the outcome.

## 0. Why this pair, and why not the artifacts already on disk

`MEASURE-SELF-INDEX.md` registered `S9` in November and the campaign has been carrying the row as `unrun`
since. Two artifacts exist and neither is the instrument:

| artifact | what it is | why it cannot be the pair |
| --- | --- | --- |
| `43395986372` / `43401057514` (200 × 2) | the screening tier, treatment and control | −15 questions is −7.5 points at 200 and −3.0 at 500; one threshold with two denominators is two rulers |
| `43778036604` (500 × 4, `self-index`, 91.40%) | the treatment side at the registered size | no control artifact at that size exists; the control column beside it in §6.19 is a *published reading* from a different commit, and `self-index-registered.json` says so in its own words |
| every 500 × 4 reading published since | the shipped arm building its own index | same problem on the other side: the standing 91.25% is the product, and the harness index has not been run at this size on this tree |

The gap is not a number, it is a **pair**: the same corpus, the same reader, the same judge, the same 22 inputs
apart from `cortex_memory_relevance`, at the same commit, on the same day. That is what this file registers.

## 1. The two dispatches

| side | `cortex_memory_relevance` | why it is the comparison |
| --- | --- | --- |
| control | `retrieval-anchored` | the harness builds the ranking **before** the product sees the corpus; this is what every published cell described until §32, and it is the strong dense baseline the product has to beat |
| treatment | `self-index` (the registered value since §32) | the product builds the ranking per question from an injected embedder, fuses a lexical channel by reciprocal rank, and reuses its own store |

Both sides: `limit = 0` (all 500 questions), `ablation_runs = 4`, `model = deepseek-chat`, judge follows the
reader (no pin), temperature 0, `relevance_top_k = 256`, `relevance_units = turn`, `ask = verbatim-acts`,
`prompt_contract = evidence-blocks-unsourced`, `max_turn_chars = 400` on `multi-session,temporal`, the
registered room map, `index_embedding = injected`, `resolution = layered`, `pairing = reference`,
`extraction = none`. The two gate thresholds stay at the registered 0 and 0.5, and nothing here moves them.

**One variable moves.** The control dispatch departs from the registered table in exactly
`cortex_memory_relevance` and declares that field; the treatment dispatch is the registered arm and declares
nothing.

## 2. What the pair can and cannot say

Three checks, each read off the artifacts rather than assumed:

1. **Corpus.** Both must print the same corpus sha256 (`d6f21ea9…`). Different sha, two datasets, no pair.
2. **Reader and judge.** `memoryArmConfig.reader` and `memoryArmConfig.judge` must agree. §13.312 is the round
   that found two artifacts graded by two judges being compared as if one instrument had produced both.
3. **What the ranking is allowed to change.** `S9` moves the order of evidence, not its wording, its room or its
   cap. Per-question `promptDigest` will differ wherever the evidence **set** differs, and that is the signal
   working. The check that matters is the converse: on questions whose delivered evidence sets are identical,
   a differing digest would be a rendering difference wearing a ranking result's name.

The pair is **internally valid at one commit on one day**. It is not a claim about any other day, and the third
reading below is how that distance is priced rather than argued.

## 3. Bars

| # | bar | value | where it comes from |
| --- | --- | --- | --- |
| 1 | paired net correct, treatment minus control, 500 questions | **≥ −15** | `MEASURE-SELF-INDEX.md` §4, unchanged since it was written and never spent |
| 2 | texts embedded per corpus turn per question, treatment | **≤ 1.00** | the adoption condition in the same section: a tie that doubles the embedding bill is not a tie |
| 3 | `rerankCalls` and `rerankDegraded` on the treatment | **0 and 0** | the dispatch configures no cross-encoder; either counter non-zero means a stage fired that the configuration did not name, and the ranking result is flagged rather than read |

Bar 1 is a tolerance, not a win, and that was decided before the first run: both channels are built from the
same vectors, so which one ranks better on 500 real questions is not predictable in advance. If the product
loses by less than 15 questions the row passes; the reading is "the product can rank", not "the product ranks
better than a harness that saw the corpus first".

## 4. Decisions

- **Bar 1 passes, bar 2 passes:** `S9` closes. The product's own index is the shipped ranking and the row stops
  being an architectural claim.
- **Bar 1 passes, bar 2 fails:** the row passes and the *adoption* does not. The next dispatch is the store, not
  the ranking: `CortexMemory` accepts a caller-supplied `EmbeddingCacheStore`, and the ablation pool gives each
  worker its own, so the memo measures worker affinity rather than corpus overlap (§6.42.5). Sharing one store
  across workers is a cost change and needs its own reading.
- **Bar 1 fails:** the stack is mis-weighted, not the idea. Ordered suspects, each as its own single-variable
  dispatch: `rrfK` (fusion), then pool width, then `contentTerms` (the lexical channel's term list). **The signal
  is not removed**: a product that cannot rank is not a product, and a mechanism that loses to a strong dense
  baseline by more than noise is a mechanism with a tuning defect.
- **Bar 1 is better than +15:** adopt, and the next question is whether the lexical channel is what bought it, by
  removing the vector channel (lexical-only index) in one dispatch.
- **Bar 3 fires:** nothing about the ranking can be concluded until the stage is repaired; the artifact is
  flagged, and the dispatch is not re-run for a better draw.

## 5. The third reading nobody has to pay for twice

The treatment side of this pair is the same configuration as `43778036604` (2026-11-16, 500 × 4, 91.40% mean,
91.00% first repetition), dispatched three weeks and one campaign later. The difference between the two is
therefore a **measurement of cross-time drift on this arm**, not a difference between two mechanisms.

It is reported, not barred. If it lands inside the 1.7–2.1 point band this project has priced for time-of-day
drift, every cross-commit comparison in the archive is bounded by it. If it lands outside, the band was too
small and the bound moves. Either way the reading costs nothing beyond the pair, which is the reason to look.

## 6. Spend, and the stopping rule

`spend-projection.mjs` priced one 500 × 4 run at **17.16 CNY** off `48098500569` (layered, 76.9% cached input,
reader calls only). Two runs: **34.32 CNY**, about four hours of wall clock at two hours each, dispatched
sequentially because this arm's repository variables are global and a second in-flight run would read a
treatment the first one did not choose.

**One dispatch per side, no peeking, no re-running for a better draw.** A run that dies on the provider is
re-dispatched unchanged and says so in the record; a run that produces a number is the number.

## 7. What this does not touch

The extraction line is closed (`PREREGISTRATION-EXTRACTION-V2.md` §7) and stays closed. Nothing here changes a
prompt, a room, a cap or a reader. `S8`, `S11`, `S14`, `S15`, `S17` and `C1` keep the values the matrix carries,
and this file adds no third signal to any of them.


## 8. Outcome: all three bars pass and the product's own index ranks

Run `48752804671` (`retrieval-anchored`, control) and run `48764692445` (`self-index`, treatment) were
dispatched at the same commit `caadeae2` on the same corpus (`sha256:d6f21ea9…`), same reader
(`deepseek:deepseek-chat`) and same judge (`deepseek:deepseek-chat#reader`). The reading is committed at
`cortex-docs/evidence/longmemeval/self-index.json`; the acceptance matrix reads it as `S9`.

| bar | threshold | measured | verdict |
| --- | --- | --- | --- |
| **1** paired net correct, treatment minus control, 500 questions | ≥ −15 | **+3.25** (mean over four repetitions; first repetition +7.0; discordant 16/16, McNemar p = 1.0) | **pass** |
| **2** texts embedded per corpus turn per question, treatment | ≤ 1.00 | **0.6912** (10,001 embed calls, 512,911 texts over 742,080 turns; 228,565 memo hits; 2,000 queries, 2,000 indexes) | **pass** |
| **3** `rerankCalls` and `rerankDegraded` on the treatment | 0 and 0 | **0 / 0** | **pass** |

Accuracy: control mean **92.20%** (first repetition 91.60%, Wilson 95% [89.51, 94.24]); treatment mean
**92.85%** (first repetition 93.00%, Wilson 95% [90.25, 94.80]). By capability (treatment − control, in
questions): `IE` −1.25, `ABS` 0, `MR` −1.0, `TR` +3.25, `KU` +2.25.

The third reading of §5 is reported as written: the archived treatment `43778036604` read 91.40% mean and
91.00% first repetition, so the cross-time drift is **+1.45 points** on the mean and **+2.00 points** on the
first repetition — inside the 1.7–2.1 point band on the first repetition and just below it on the mean.

**Decision: bar 1 passes and bar 2 passes, so `S9` closes.** The product's own index is the shipped ranking
and the row stops being an architectural claim. Prompt digests agree on the two questions whose delivered
length is identical, so the delta is attributable to the ranking rather than to a rendering difference. The
extraction line stays closed and no prompt, room, cap or reader moved.
