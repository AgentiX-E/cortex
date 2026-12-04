# AUDIT — The reading-side commitment axis is below the harness resolution

`Status: closed`. Registered verdict `not adopted` (§13.358.6); this audit makes that verdict
recomputable from any report, offline, without a runner.

## 1. The question, and why it is worth asking without spending a dispatch

The commitment axis (`replyRepair=commitment`, §13.334) re-asks a reply that is a prose
refusal — "Not specified in the evidence", "Cannot be determined", `None`, "No items in the
evidence match". `MEASURE-ORACLE-CEILING.md` §7.4 hand-classified eight such refusals among the
35 questions the reader loses, and called them contract violations rather than reasoning
failures with a deterministic repair. That was a hand classification with no denominator.
`MEASURE-REPLY-CONTRACT.md` added the denominator and dispatched the repair.

It was dispatched three times and rejected each time:

| dispatch | reading | verdict |
| --- | --- | --- |
| `42539923976` (E3) | 15 of 15 prose refusals converted; headline inside the draw spread | E3.1 met, E3.2 unscorable |
| `43051879550` | 91.35% overall, 9 of 9 converted | missed the registered ≥ 92.0% gate |
| `42791109966` (same-room pair) | +0.25 points, McNemar p = 0.607, 6 of 6 converted | E3.1′ not met, movement inside the null |

The registration (§13.358.6) reads **"not adopted"** and states explicitly that a fourth
dispatch of the same configuration is **not owed**. Two instrument defects found along the way
were already repaired: the readout compared the string `"false"` to the boolean `false`
(§13.358.1), and the artifact could not name which questions a repair touched (§13.358.4).

The verdict is therefore settled. What was missing is a **recomputable bound**: the reasoning
that "a repair which changes no evidence cannot beat the noise floor" lives in prose across
four documents, while the census tool still prints `commitment: yes worth dispatching` on the
current arm. A reader of that line could reasonably re-dispatch a mechanism that three paid
experiments rejected. This audit closes that gap with zero model calls.

## 2. The bound, and the three defects it pins down

A commitment repair re-asks the same reply on the same evidence. It adds no information, so
it can at most flip targets that are currently **wrong**. Its lift upper bound, in percentage
points, is `(wrong commitment targets) / N`. When that bound is at or below the harness's own
resolution, no readout can distinguish the repair from one more draw of the same configuration.

`tools/commitment-axis-audit.mjs` computes the bound from a report's own records, using the
product's classifier and planner (`classifyReply`, `planReplyRepair`) rather than a copy of
them. It pins three defects that this campaign has already paid to learn:

1. **purity is not lift.** `reply-shape-census.mjs` prints "worth dispatching" when every
   target is wrong — 100% population purity. E3 proved 100% *conversion* with no headline
   movement. The verdict therefore compares **lift** against resolution, never purity. Purity
   is still reported beside lift so the two cannot be silently conflated.
2. **population size is not failure count (§13.333).** A target already correct cannot move
   up. The lift numerator is the wrong-target count, not the population. The instrument takes
   `correct` from the record — the judge's verdict the report's accuracy is built from — and
   never recomputes it.
3. **bare-decline is not a commitment target.** The product classifier routes the ABS token to
   `bare-decline`, which `planReplyRepair(raw, 'commitment')` never plans to repair. Counting it
   would manufacture a 30-question population the mechanism cannot touch. The instrument
   reports bare-declines separately and excludes them from the target population.

**Resolution is an external, sourced input.** The harness spans 0.90 points across three
dispatches of one configuration (§13.336.1: 91.95 / 91.65 / 91.05). No single report can
derive that number; the tool defaults to 0.90 and prints its provenance beside the verdict,
the same way `answer-shape-audit.mjs` sources the oracle gain. At or below resolution the
verdict is `closed` — a difference two draws of one configuration produced is not a price.

## 3. The reading on the adopted arm

`node tools/commitment-axis-audit.mjs --report <45923435343 report>` (467/500, 93.40%):

| quantity | value |
| --- | ---: |
| questions | 500 |
| commitment population | 2 |
| commitment wrong | 2 |
| purity (wrong / population) | 1.0000 |
| bare-decline (excluded) | 30 (wrong 0) |
| lift ceiling (points) | 0.4000 |
| harness resolution (points) | 0.9000 |
| detectable (lift > resolution) | false |
| **verdict** | **closed** |

The population purity is 1.0 — every target is wrong, which is exactly the condition the
census tool labels "worth dispatching". But two wrong targets out of 500 questions can move
the headline by at most **+0.4 points**, below the **0.9-point** spread the harness produces
from itself. Even a perfect 2-of-2 conversion lands inside the noise. The 30 bare declines are
all correct (ABS 30/30) and contribute no target.

This is the E3 finding reduced to arithmetic: conversion is not lift, and lift here is below
resolution. `verdict: closed` — no fourth dispatch, consistent with §13.358.6.

## 4. Verification

- **TDD**: 10 CLI tests (`tools/__tests__/test_commitment_axis_audit.py`) written RED (10
  failures against a missing tool), then GREEN; 24 in-process self-test assertions.
- **Three reverse mutations**, each killing its own target and no more:
  1. lift numerator `wrong` → `population` (reproduces §13.333) → kills the numerator test;
  2. verdict `lift > resolution` → `purity > 0` (reproduces "worth dispatching") → kills
     the purity-not-lift test, the self-test, and the real-arm test;
  3. add bare-declines to the population → kills the classifier, bare-decline, self-test and
     real-arm tests.
  Each mutation was reverted and the suite returned to 10/10 green.
- **No mock**: fixtures are synthetic report records fed through the product's real classifier;
  the real-arm test reads the archived `45923435343` report. No model, embedding, network or
  clock is consulted — given a report the tool is byte-identical forever.
- **No product or prompt change**: the switch stays `off` and measured, as registered. R2 path
  A (`zhipu:glm-4.6`) remains frozen; no runner, no LLM/embedding spend.

## 5. What this does and does not close

This closes the **reading-side commitment axis** as a feasibility question: at the shipping
room its reachable lift is below the instrument's resolution, matching three paid experiments.
It does not reopen the axis for a fourth identical dispatch, and it does not claim the
mechanism could never pay at a different room — §13.358.3 already established the reach is a
function of the room, and a wider room is a configuration the arm no longer runs. What it does
is make the current verdict checkable from a report, so a "worth dispatching" line cannot
quietly reverse three experiments.
