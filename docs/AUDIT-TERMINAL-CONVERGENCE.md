# Audit: terminal convergence — why no priced mechanism remains for the SOTA gap

> External audit document (English only). The Chinese product/competitive/tracking
> record lives in `AgentiX-E/cortex-docs`. This file records the endgame state of the
> LongMemEval-S effort, and is the machine-checkable companion of
> `tools/terminal-convergence-audit.py`.

## 0. Verdict first

On the adopted arm `45923435343` Cortex answers **467/500 = 93.40%** at **7,346
prompt tokens/question**. It is **not SOTA**: Maximem Synap is **95.6% @ ~7,400 tok**
(478/500, a gap of **11 questions** at near-identical cost), and ContextStream is
**96.8%** (484/500, a gap of **17 questions**). Published leaders relying on stronger
readers (`gpt-5-mini`, Opus/Gemini-class) are not directly comparable; the independent
reproducible frontier is 85.8–86.5%, which Cortex leads by ~7 points.

This audit's conclusion: **every mechanism ever registered for this benchmark is now
closed, each by its own evidence, and the two residual failure classes both reduce to
reader candidate-selection ability — the axis the project explicitly abandoned
(§10.3).** The audit tool outputs `verdict: closed` on the real arm:

```
33 wrong = reader-selection 12 + delivery 21 + unclassified 0
gap: 467/500; need 11 questions to Synap (478), 17 to ContextStream (484)
  reader_selection  closed (pop 12)   delivery closed (pop 21)   ceiling_vs_gap closed (pop 7)
VERDICT: CLOSED
```

It becomes `open` only through an explicit `--override-reader-upgrade`, i.e. by
re-opening the abandoned "chase the public leaderboard" axis. No runner, no model
call, no embedding, no clock: every number is a pure function of the archived report.

## 1. Scope of this audit — what "terminal" does and does not claim

"Terminal" is a statement about the **registered mechanism search**, not about the
physical possibility of a higher score. It claims:

- every mechanism that was ever given a criterion has been evaluated against that
  criterion, and failed or was withdrawn;
- the wrong-answer population has been partitioned into two failure classes, and
  each class's named remedies are themselves closed;
- the union of the closed axes' reachable populations (7 questions) is below the
  Synap gap (11 questions), so even perfect conversion of all of them would not
  close the gap;
- the only remaining lever is a reader change, which §10.3 abandoned because a
  reader swap moves ±7–10 points — larger than any memory-layer mechanism — and
  because stronger readers previously produced answers outside the scoring contract.

It does **not** claim that no future model, tool-use harness, or benchmark-level
redefinition could raise the number. Those are outside the registered mechanism
search and are named explicitly as overrides.

## 2. Evidence chain: the seven rounds that closed the read side

| #   | Axis                             | Closure evidence                                                                                                                                                                                                             | Source                                          |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 1   | Reader model swap                | Two dispatches rejected; `mark`/`drop` variants withdrawn; stronger reader's answers landed outside the scoring contract                                                                                                     | §14.1–14.7, §10.3                               |
| 2   | Extraction (Mem0 LLM extraction) | Measured, cost-rejected; `infer=0` vs `infer=1` cannot both be called "Mem0's score"                                                                                                                                         | §236.98, `05-competitor-analysis.md` §7         |
| 3   | Per-question route               | Product has no gold route label; from question text only 39/500 (7.8%) inferable; all 30 ABS unreadable                                                                                                                      | §236.99, `PREREG-PER-QUESTION-ROUTE.md`         |
| 4   | Answer shape (C-cards)           | Oracle ceiling +5 < gate +6; full delivery only 1 < gate 3                                                                                                                                                                   | §236.100, `AUDIT-ANSWER-SHAPE.md`               |
| 5   | Reader commitment axis           | Current arm prose-decline 2/2 wrong, purity 100%, lift 0.4 pp < harness resolution 0.9 pp; `purity !== lift`                                                                                                                 | §236.101, `AUDIT-COMMITMENT-AXIS.md`            |
| 6   | MR enumeration                   | Current-arm set-membership wrongs 4; registration gate ≥6 conversions → unreachable                                                                                                                                          | §236.102, `AUDIT-MR-ENUMERATION-FEASIBILITY.md` |
| 7   | Combined ceiling                 | Union of shape(1)+commitment(2)+enumeration(4) = 7 < Synap gap 11 and ContextStream 17; 26/33 wrongs untouchable                                                                                                             | §236.103, `AUDIT-COMBINED-CEILING.md`           |
| 8   | Write-path slot                  | Both functions exist (`deriveSupersedes`, `semanticUpdateFrom`) but entry is gated on the withdrawn reader call; stale-twin population 3 < gate 6; per-turn ingest call + published cross-benchmark tie (−6.6 pp) → `closed` | §236.104, `AUDIT-WRITE-PATH-SLOT.md`            |

## 3. Evidence chain: the axes closed earlier, re-verified this round

- **Time-window reorder** (`windowOrdering`): the product already carries the
  abstraction and the eval bench supplies `windowOf`/`dateOf` from `resolveTimeRange`.
  Re-pricing on the real arm with `tools/window-wired.mjs` gives fired 19 / moved 18 /
  **sold 15** — most promoted questions were already correct. Paid dispatch S18 closed
  the family: +1.75 questions < +5 registered, p=0.39 (§142.13). The four relative-time
  TR wrongs (e.g. "10 days ago" → smoker at `2023/03/15`, correct window
  `03/08–03/22`) are resolved by the existing parser, but reordering them was already
  measured as net-negative on the class.
- **Budget axis**: the "reduce" direction was priced five times, all negative;
  the "increase" direction was measured once on the old `ask=verbatim` arm and the
  follow-up dispatch was demoted on arithmetic (§210.4, §207.3). Coverage to 99%
  requires 2.1×–6.0× the room (§3686).
- **Truncation knife ⑭**: registered in `PREREG-TRUNCATION-SHORT-ROUTES.md` with an
  11-cent upper bound. Dispatched (§198): coverage rose (`flat` 50.3%→72.8%,
  `knowledge-update` 49.9%→73.3%) but accuracy fell 206/222→197/222 (net −9,
  p=0.0784). Every new failure was `misselected`; "reader never saw it" stayed at 0.

## 4. The decisive partition: delivery vs reader selection

The audit recomputes the partition of the 33 wrong answers from
`goldOverlap.carried/total` alone:

| Failure class                                        |                      Count | Named remedies                                                         | Why each is closed                                                                     |
| ---------------------------------------------------- | -------------------------: | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Gold fully delivered, still wrong (reader selection) | **12** (10 MR, 1 IE, 1 TR) | reader swap, answer-shape, commitment, MR enumeration, stronger reader | All in §2; §198 showed adding gold increases `misselected`; §10.3 abandons reader swap |
| Gold partially delivered (delivery)                  |                     **21** | more budget, wider pool, time reorder, truncation                      | All in §3; truncation dispatched NEGATIVE; budget/width/reorder closed                 |

The two classes converge: even when delivery is perfect the reader picks the wrong
candidate among several (12 cases), and when delivery is improved without a reader
change the extra candidates create new `misselected` failures (§198). The bottleneck
is **candidate selection by the reader**, not retrieval, not rendering, not routing.

## 5. Two reviewer bug reports, both rejected after audit

Two independent review agents reported a P1: `extractLexicalKeywords`
(`retrieval.ts:1374/1379`) uses `/[a-z][a-z0-9']*/g` and drops pure-number tokens,
while the product's `contentTerms` (`relevance.ts`) keeps digits — "two tokenizers,
two definitions." Reviewing the full context rejects the report:

- `retrieval.test.ts:934` explicitly locks the behaviour ("drops time markers and
  small number words") with a rationale about expansion phrases `'123'` voting for
  nothing;
- `countLexicalMatches` filters keywords by `MAX_KEYWORD_DOC_FREQUENCY`: digits
  (years, prices, counts) occur in nearly every turn's date stamp and would be
  discarded as non-discriminating anyway — dropping them early is an equivalent
  speed-up, not a ranking change;
- the product side keeps digits because its `contentTerms` feeds coverage and
  excerpt placement, where every number is content, and it applies smoothed IDF
  downstream rather than a hard DF cut.

Changing it would break archived-prompt reproducibility and three closed experiments
for no measured gain. The correct action under §10.2 ("byte-identical when
switched off" is non-negotiable) is to leave it. This rejection is itself a result of the audit:
**not every reported inconsistency is a bug; some are deliberate separations of
purpose.**

## 6. Machine-checkable gate

`tools/terminal-convergence-audit.py` recomputes every number in this document from
an archived report. Three gates, each pinning a defect that cost an experiment:

1. **Classification**: `carried >= total` on a wrong answer is reader-selection,
   not delivery (else §198's lesson is lost).
2. **Gap in questions**: `need = 478 - correct`, never percentage points (the
   artifact carries no 11-pp field; inventing one invents resolution).
3. **Ceiling is a bound**: a closed axis contributes a population to the ceiling but
   zero realized gain; `verdict` is `open` only under an explicit override.

10 TDD CLI tests + 10 self-test checks; three reverse mutations each broke exactly
the intended tests (selection→delivery misclassification, pp-instead-of-questions
gap, ignored override), and all passed after restore. Zero runner, zero model call.

## 7. Six questions

1. **Authoritative benchmarks and leaderboards complete?** Yes; no new dataset.
   The audit explicitly notes there is no official LongMemEval leaderboard — published
   numbers differ by reader/judge/harness, so Synap/ContextStream are treated as
   reference points, not a single rankable table.
2. **Competitor ledger?** No new numbers this round; all figures are from archived
   artifacts and already-registered publications.
3. **Dual-axis (accuracy vs cost) chart?** Given in the tracking report and the
   companion PNG; the published comparison remains run `47027164906` plus this
   audit's failure-mode breakdown.
4. **All competitor value exhausted?** Every named mechanism from the competitor
   study is closed by its own criterion (§2, §3). The remaining gap is reader
   capability, which the project abandoned in §10.3.
5. **Is Cortex SOTA, and is there a path?** No — 93.40% vs Synap 95.6% (11
   questions) and ContextStream 96.8% (17). The only path left is a reader/tool-use
   change, explicitly outside the registered mechanism search; reopening it is an
   override decision, not a mechanism increment.
6. **Self-audit of correctness and product/eval alignment?** The audit recomputes
   from the product's own `goldOverlap` field, keeps gap in questions, keeps ceiling
   as a bound, and rejects a plausible-looking bug report by reading the locking
   test and downstream DF filter. No eval-side best combination is claimed as
   shipped: every closed mechanism was evaluated on the same archived arm.

## 8. Product maturity and release signal

Product maturity is unchanged: **29 items (20 product / 7 gated / 9 instrument /
0 gap)** on the current tracker, not 100%, **no release signal**. This round changed
no product behaviour and no archived prompt bytes; it added a machine-checkable
terminal gate and documented the endgame state. Cost this round: **¥0** — no runner,
no DeepSeek/embedding call, no GLM-4.6 chat; R2 path A remains frozen.
