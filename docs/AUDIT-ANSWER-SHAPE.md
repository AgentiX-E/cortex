# C-cards' two criteria are unreachable before a runner is spent

**Status:** read. One archived arm (`45923435343`, 500 questions, 467/500 = 93.40%), one
oracle measurement (`MEASURE-ORACLE-CEILING.md` §7.1), and `tools/answer-shape-audit.mjs` over
both. No model call, no embedding, no dispatch was spent producing this document. Every number
below is recomputable from the cited artifacts.

## 0. One paragraph

The answer-shape axis is the 37–93x gap between this arm's two-to-five-line reading contract
and the competitor's 21,366-character, seven-step contract (`MEASURE-COMPETITOR-PAIRING.md` §6).
Its last architecture candidate, C-cards (`03-execution-plan.md` §14.118.1), would reformat the
*same delivered turns* into dated fact cards, changing no retrieval, no window, no content, no
contract and no reader. That last property is decisive: a render that adds no information
cannot out-reach the information it was handed. Its criterion 2 asks for 3 of 5 preference
questions converted, but of the five wrong preference questions on the adopted arm, only **one**
had its gold fully delivered (12/12); the other four were cut (1/20, 4/14, 5/12, 7/12) and a
render cannot format a turn the window never sent. Its criterion 1 asks for +6 net on 500, but
the oracle condition — perfect gold sessions, a strictly stronger information condition —
scored **+5**, and that +5 carries two asymmetries in the reader's favour. Both criteria are
unreachable by construction, so C-cards is closed without a dispatch.

## 1. What is being audited, and what is not

C-cards is one variable, `evidenceShape: 'turns' | 'cards'`, default `turns`. It is not the whole
answer-shape axis. The axis's other mechanisms are already decided, and this audit does not
reopen them:

| mechanism | status | where |
| --- | --- | --- |
| reader swap | −7.20 points, prompt-contract defect, not adopted | `PREREG-READER-AXIS.md` §8, `AUDIT-READER-AXIS-ATTRIBUTION.md` |
| `replyRepair: echo` / shape / commitment | measured, no population, closed | `MEASURE-RETRY-SHAPE.md`, §13.334 |
| Step N heading | prevalence zero on the shipped arm, retracted | `AUDIT-READER-AXIS-ATTRIBUTION.md` §6 |
| `C-supersede-render` (`'drop'`) | third closure, rule cannot hit its target | `03-execution-plan.md` §14.123 |
| preference route (contract, **not** render) | **adopted**, 7 converted twice | `PREREGISTRATION-PREFERENCE-ROUTE.md` §9, `S19` |
| **C-cards** (render) | **closed here** | this file |

The last row is the only open one, and it is the only one this document decides.

## 2. Criterion 2: the render ceiling is 1, the threshold is 3

The registered criterion (§14.118.1, amended by §14.121) is: **5 preference questions, ≥ 3
converted**, stale twins excluded. The tool identifies the population by the same gold
substring the adopted preference-route prereg uses (`would prefer`, case-insensitive), so the
population is the product's, not a re-implementation.

On the adopted arm `45923435343`, that population is 30 questions, of which 5 are wrong. The
five, with their gold delivery from the artifact's own `goldOverlap.carried/total`:

| question | carried / total | band | can a render reach it? |
| --- | ---: | --- | --- |
| `1da05512` | **12 / 12** | full | yes — its gold is all in the window |
| `75832dbd` | 7 / 12 | partial | no — five gold turns were cut |
| `32260d93` | 5 / 12 | partial | no — seven gold turns were cut |
| `57f827a0` | 4 / 14 | partial | no — ten gold turns were cut |
| `09d032c9` | 1 / 20 | partial | no — nineteen gold turns were cut |

The render ceiling is therefore **1**. C-cards is a deterministic reformat of delivered turns:
it can change how a shown turn reads, not which turns were shown. Four of the five wrong
answers are missing the gold turns that would make them answerable — a deliver/retrieve
property, which §21984 already called "an index-level failure, write-time extraction, not
read-time". A render cannot touch it. `3 > 1`, so criterion 2 is unreachable by construction.

### 2.1 The delivery reading that would have manufactured a ceiling

`MEASURE-TWO-WITNESSES` records the defect where `goldOverlap.goldTurns` was read as the set of
delivered turns even though `question-record.ts:1160` writes it as *the text of every gold turn,
delivered or not*. Under that reading all five questions would look "full" (each carries the
gold text in the array), the ceiling would read 5, and criterion 2 would pass — against a
mechanism that cannot reach four of them. The tool reads only `carried/total` and treats a
missing or zero-total overlap as `unknown`, never `full`. A reverse mutation that restored the
text-match reading was killed by three tests including the self-test.

## 3. Criterion 1: the information bound is +5, the threshold is +6

Criterion 1 requires a full-roster net of **+6**. The oracle experiment (§7.1) supplied each
question's complete gold sessions — a strictly stronger information condition than any render —
and measured `C − S = 5 questions` (465 vs 460 on the paired pass, 1.00 point on the means,
McNemar exact `p = 0.44`, band 1 "retrieval is nearly lossless"). Two asymmetries in §2.1 of
that measurement inflate the oracle result in the reader's favour: the gold pool is ~12 turns
against ~550, so per-turn truncation and the 48,460-character room stop binding. Even that
optimistic, information-complete condition bought only five questions.

C-cards holds the evidence constant and changes only its presentation. A presentation change
cannot exceed a perfect-information change; a threshold of six sits above the five-question
information bound. The tool takes the oracle gain as a **sourced external input** (default 5,
provenance printed beside the verdict), because this report cannot re-derive a number from a
different experiment. `6 > 5`, so criterion 1 is unreachable by construction.

## 4. The verdict and what closes with it

`answer-shape-audit.mjs` prints `verdict: closed` on the adopted arm: both criteria unreachable,
no dispatch. This is the same evidence-first closure discipline as the per-question route
(`PREREG-PER-QUESTION-ROUTE.md`): ask the cheap, falsifiable question of a mechanism before
buying the expensive paired run.

With C-cards closed, every named mechanism on the answer/evidence-shape axis is decided. The
remaining distance to the frontier is not a render, a reader, a route or a repair: it is the
read-stage loss the oracle split priced at **35.5 questions (7.10 points)** — the reader's
counting, enumeration and commitment behaviour on evidence that is already delivered. That is
where §216 and `MEASURE-ORACLE-CEILING.md` §7.4 leave the work, and it is deliberately not
re-scoped by this document.

## 5. Reproduction

```
node tools/answer-shape-audit.mjs --self-test
node tools/answer-shape-audit.mjs --report <45923435343 report>.json --json
python3 -m pytest tools/__tests__/test_answer_shape_audit.py -q
```

The tool refuses a missing `--report`, tolerates an empty question list without dividing by
zero, and is byte-identical for a given report. Three reverse mutations were applied before
adoption — partial counted as full, `goldTurns` text counted as delivery, and the oracle gate
boundary shifted — each killed its target tests; the file was restored and 17/17 pass.

## 6. What this document does not claim

- It does not re-price the published score. 93.40% and the frontier gap are unchanged.
- It does not claim C-cards would fail if run — it claims the run cannot certify its own
  registered criteria, because both thresholds sit above the information bound.
- It does not reopen write-time extraction. `MEASURE-COMPETITOR-MATCHED-MODEL.md` §7.2 already
  priced that at 544,477 tokens/question with no accuracy gain.
- It does not change the product, the reader, the judge, the contract or any flag.
