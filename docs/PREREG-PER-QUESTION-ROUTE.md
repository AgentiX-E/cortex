# PREREG-PER-QUESTION-ROUTE

**Status:** decided — feasibility instrument run on archived data; decision **do not dispatch** a
paired runner, with the evidence and the falsifier recorded below. The instrument is
`tools/per-question-route.mjs`; its own self-test and CLI tests are the measurement.

Holding the corpus and every prompt fixed, this registers the question that gates a
ContextStream-style per-question router: **can a capability route be inferred from the question
text at all, without the gold label the harness reads and the product never has?**

## 0. What is being tested, and what is not

**Not** "is per-question routing better" — that cannot be tested until the product can infer a
route from text, which is the thing measured here. The question is **how much of the route is a
property of the question string** versus a property of the dataset label:

| evidence | what it says |
| --- | --- |
| ContextStream 96.8% full / 96.0% held-out | its reader selects the strategy from question text, not the type label |
| `benchmark.ts` `routeToWorker` | cortex dispatches by `q.capability` / `q.questionType`, both gold labels |
| `longmemeval-loader.toCapability` | `ABS` is `question_id.endsWith('_abs')` — a filename, not a property of the question |
| `CortexMemory.lastRoute()` | the product records the route it took; it cannot read a capability label a user never supplies |

Three observations make the label dependency load-bearing: the harness routes on labels, `ABS`
is defined by a label, and the product has no label to read. A router that reads text is the only
kind that generalizes past the benchmark — so its reach has to be measured before it is built.

## 1. The design — a lower-bound instrument, not a classifier

One arm, no model: a bounded lexical rule infers the temporal (`TR`) route from explicit
elapsed/order phrases and **declines on everything else**. A decline is the honest answer for
`MR`/`KU`/`IE`/`ABS`, whose text does not distinguish them. The instrument is injectable only
so its ABS guard can be tested with a fake misrouter.

| field | value |
| --- | --- |
| data | 500 LongMemEval-S questions, archived report from run `45923435343` (question text + gold capability) |
| inference | `TEMPORAL_MARKER` regex; no model, no embedding, no network, no clock |
| prediction | `TR` when a marker fires, `null` (decline) otherwise |
| scoring | `covered` = questions it spoke on; `precision` = correct / covered; `absInferred` must be 0 |
| ABS rule | if any inferred route has gold `ABS`, **throw** — ABS is "gold has no answer", unreadable from text |

## 2. Predictions written before the reading

| id | prediction | falsifier |
| --- | --- | --- |
| P1 | coverage is far below 100% — most routes have no text signal | coverage ≥ 90% on the 500 questions |
| P2 | `absInferred == 0` — no text rule can see an abstention | any ABS question receives an inferred route |
| P3 | on covered questions, temporal precision is high | precision < 80% on covered questions |
| P4 | a misroute is visible in the confusion map | the two expected non-TR hits are not reported |

## 3. Result — read back from run `45923435343`

| id | reading | verdict |
| --- | --- | --- |
| P1 | **39/500 covered (7.8%)**; 461/500 (92.2%) have no text-only signal | **confirmed** — far below the 90% falsifier |
| P2 | **ABS inferred = 0**; all 30 ABS questions declined | **confirmed** |
| P3 | precision **37/39 (94.9%)** on covered | **confirmed** — marker is clean where it fires |
| P4 | confusion `TR->MR:1`, `TR->IE:1` reported | **confirmed** |

The temporal marker is precise but sparse: it reaches only 29.1% of the 127 TR questions, and
it cannot reach any other capability. The 92.2% decline rate is the number that matters.

## 4. Decision

**Do not dispatch a paired runner.** A text-only router covers 7.8% of questions and cannot see
an abstention at all; the gold label it would have to replace is precisely what defines `ABS`.
Replicating ContextStream's per-question strategy selection in this harness would require
either (a) a learned classifier trained on labels — which just relocates the label dependency
into training data and still cannot see a never-before-seen abstention — or (b) the answerer
itself deciding "unanswerable" after retrieval, which is the `answerAbstention` path cortex
already routes by label. Neither is a new capability the current architecture lacks.

This closes the third of the three candidate replication mechanisms (`per-question routing`,
`Mem0 extraction`, `reader swap`) on evidence rather than on a runner bill:

| candidate | status | evidence |
| --- | --- | --- |
| per-question strategy routing | **measured, not reproduced** | this document: 7.8% text reach, ABS unreadable |
| Mem0 LLM extraction (`infer=1`) | measured, declined | `MEASURE-COMPETITOR-MATCHED-MODEL.md` §362: 73× tokens, no accuracy gain |
| reader swap / thinking | measured, declined | `PREREG-READER-AXIS.md` §8, `AUDIT-READER-THINKING-REVERSES.md` |

## 5. What remains, honestly

Cortex is **not SOTA**: 93.40% @ 7,346 tok versus ContextStream 96.8% and Maximem Synap
95.6% @ 7,400. All three "replication" levers are now measured and declined on cost/reach
grounds; the gap therefore sits in retrieval/evidence and answer-shape, not in a router that
reads text. The instrument is kept as a reusable feasibility gate: any future per-question
mechanism must clear its 7.8% lower bound before a runner is spent.

No model, embedding, prompt, scorer, workflow, or product change. R2 path A remains frozen.
This document and the instrument are English, external, and reviewable; the Chinese tracking
entry lives in `cortex-docs`.
