# PREREG — LoCoMo multi-hop delivery, one retrieval-side mechanism

**Status:** decided

**Registered before the dispatch it describes.** No number in this file was produced by the run it
predicts; the baseline it is read against is `47008330663` and the population arithmetic is
`AUDIT-LOCOMO-MULTIHOP-DELIVERY.md` §4.

## 1. The question

`AUDIT-LOCOMO-MULTIHOP-DELIVERY.md` establishes three facts on LoCoMo category 1 (282 multi-hop
questions): the window is not truncating anything (`cut: 0`, `whole: 249` per question), the decline
class is a symptom of an empty window (33 of 62 declines have `carried == 0`), and **95 of 181 failures
are questions whose answer terms were in no carried turn** while a further **57 were carried and answered
wrongly**. The single question this registration asks:

> Does a retrieval-side second pass convert at least six of those 95 delivery questions, and does the
> conversion survive this corpus's noise floor?

## 2. The mechanism, named and already built

`CORTEX_MEMORY_AB=reader` — the **second look** (`Types.readerSearch`, `memory.ts:2206`,
`readerSearchCensus()`). One query is written *after* the first pass has ranked, and the turns it retrieves
enter the same window. It is chosen over every assembly switch for the reason §3 of the audit gives: the
room is not the constraint, so a reorder or a bigger budget cannot reach a recall fault.

It is **not** a decline repair. §2 of the audit is explicit that 33 of the 62 declines are correct
behaviour on an empty window, so suppressing them would convert correct abstentions into inventions. The
decline population is a *readout* of this mechanism, never its target.

**Hard precondition, and it is a switch that can be dead without failing:** `readerSearch` requires a
relevance signal that ranks turns (`assertReaderSearchReachesRanking`), and
`readerSearchCensus() === null` means the arm was configured and never took the second look. E6 below
refuses a reading from such a run.

## 3. The population and the bar

| quantity | value | source |
| --- | ---: | --- |
| questions | 282 | artifact `questionCount` |
| baseline first-repetition accuracy | 35.82% (101/282) | `47008330663` |
| baseline four-repetition mean | 36.08% (101.75/282) | `47008330663` |
| failures | 181 | 180 classified + 1 refused |
| never-right questions | 156 | `ceiling-witnesses.mjs` |
| reachable for this mechanism (operand in no carried turn) | **95** | audit §4 |
| reachable by a composition mechanism (operand carried, still wrong) | 57 | audit §4 |
| operand-less gold, not a witness | 4 | audit §4 |
| corrections that certify (`2·0.5^6`) | **6** | `queue-floor.mjs` self-test |
| conversion rate needed at 80% power, delivery | **8.2%** | `Bin(95, q) ≥ 6` |
| conversion rate needed at 80% power, composition | 13.5% | `Bin(57, q) ≥ 6` |
| points per six conversions | 2.13 | 6/282 |

## 3b. The control changes with the treatment, and why it is still paired

The archived LoCoMo arm ran `relevanceSignal: none` — arrival order, no ranking. The second look reads the
first pass's ranking, so it refuses `none` (`assertReaderSearchReachesRanking`): **no dispatch can add this
mechanism without giving both sides a ranking signal**. This run therefore pairs *lexical `retrieval` + second
look* against *lexical `retrieval` alone*, in one artifact, and the `47008330663` figures in §3 are a
pre-treatment **reference**, not the control the delta is read against.

Consequences, stated before the run rather than after it:

- E1 and E2 are read **within the artifact**, treatment side against the control side of the same dispatch;
- the control is not expected to reproduce 35.82%. A control that lands more than ±5 points away from that
  reference means the lexical signal moved the arm and the second look's delta is confounded — that is E7;
- `retrieval` (lexical) rather than `retrieval-hybrid` deliberately: hybrid embeds on a provider with a known
  quota failure, and a run that dies at the embedding stage produces no reading at all.

### 3c. What the first dispatch attempt found before it answered anything

Run `47644131365` was refused in 2.5 minutes with **zero** LLM calls and 379 embedding calls:

```
Error: CORTEX_MEMORY_AB=reader pairs the cognitive system against itself with the second look off, so the
feature side must be the side that looks twice: set CORTEX_MEMORY_READER_SEARCH=1. Without it both sides
are the first pass, the delta is zero by construction, and the artifact would publish a null.
```

The refusal is the dead-switch guard doing its job: `AB=reader` names the pairing and
`READER_SEARCH=1` administers it, and a dispatch carrying one without the other would have cost ¥20 to
publish a null. The workflow now carries a `reader_search` input.

The same attempt produced a second finding, and it is larger than the dispatch. `arm-config-guard`
compares every arm variable a workflow declares against the **registered** arm (dispatch of
`44017278305`, §32): it reads `relevanceSignal: self-index`. Every LoCoMo number in this repository —
including the 35.82% baseline this registration is read against — was produced by a workflow that declared
no relevance signal at all, which the harness defaults to `none`. **The second corpus has never been
measured on the registered arm.** That is recorded here rather than fixed in this round, and it changes
what E7 means: the control now runs `self-index` (the registered value), so E7 measures the arm difference
itself, and a control that lands away from 35.82% is the size of a defect, not a confound to apologise for.

## 4. The noise the criterion has to survive

Four byte-identical repetitions of this arm disagree about **48 of 282 questions** (17.0%), with pairwise
movement of 11–15 questions. `promptVariants: 1` and a single `promptDigest` per question rule out prompt
variation; `memory.ts:2297` passes `temperature: 0`. **The noise floor of this population is therefore 13
questions, twice the certification threshold.**

A reading that ignores this would certify a coin flip. So the primary criterion below is a **continuous
delivery measure** (where the noise enters as a shift, not as a flip), and the accuracy criterion is read
on the **question-level majority outcome across the four repetitions**, which is the registered binary
test applied to a quantity the noise cannot move by itself.

## 5. Criteria

| # | criterion | pass | what a failure means |
| --- | --- | --- | --- |
| **E1** | the two witnesses re-read on the treatment side: `shown` (operand carried) over the same 282, and the delivered-gold share over the 95 delivery failures, both against `47008330663` | `shown` rises by ≥ 30 questions **and** the median share of the 95 rises by ≥ 10 points | the diagnosis "recall at selection" is wrong; the next candidate is the query side, not the window |
| **E2** | accuracy, question-level majority over four repetitions, exact McNemar | `b − c ≥ 6`, `p ≤ 0.05` | the mechanism reaches delivery but not answers, which is a different finding and is reported as such |
| **E3** | leaks | `c ≤ b/2` | the mechanism trades correct answers for delivered ones and is not adoptable at any `b` |
| **E4** | non-inferiority of determinism | treatment flip rate ≤ control flip rate + 5 points | the treatment's reading is inside its own noise and E2 is unreadable this round |
| **E5** | cost | prompt tokens per correct answer rises ≤ 25% | the mechanism cannot ship as a default even if it wins |
| **E6** | the arm was administered | `readerSearchCensus()` non-null on the treatment side, `null` on the control | a dead switch; the run is a no-op and no number from it may be quoted |
| **E7** | confound | the control side's accuracy is within ±5 points of the `47008330663` reference (35.82%) | the lexical signal, not the second look, is what moved the arm, and the delta is uninterpretable |

E1 is primary. E2–E5 are read only if E6 passes, because a null census means the run measured the
control twice — the shape `46219796473` produced when the arm toggle was missing. **No criterion may be
relaxed after the run**; a criterion that fails is reported as a failure with its number.

## 6. Predictions, written down so they can be wrong

| # | prediction | confidence |
| --- | --- | --- |
| P1 | E1 passes: the second look carries gold turns the first pass missed, because LoCoMo's multi-hop questions name an entity that appears in a session the question's own wording does not resemble | moderate |
| P2 | E2 fails while E1 passes: delivery rises but the reader still cannot compose two hops, so accuracy moves by fewer than six net questions | moderate |
| P3 | E3 passes: the second look only *adds* turns, so `c` should be small | high |
| P4 | E4 passes: the mechanism is deterministic given the same first pass | high |

The registration is worth more if P2 is right than if it is wrong: it would separate *delivery* from
*composition* on the one corpus that can resolve either, and the next mechanism would be aimed at
composition with a measured delivery baseline underneath it.

## 7. Cost, and what is not authorized by this file

One dispatch, 282 questions, four repetitions, both arms in the same run: **≈ 30M prompt tokens** at a
97% prefix-cache share, ≈ ¥20 (bounded at ¥25). No embedding re-index is required. No second dispatch, no
competitor run, and no LongMemEval run is authorized here — `AUDIT-TERMINAL-CONVERGENCE.md` closed that arm
by arithmetic (`R ≤ 7 < 6` is false at every conversion rate) and nothing in this file reopens it.

## 8. Re-deriving the baseline before dispatch

```
node tools/failure-classes.mjs <locomo-cat1-report.json>        # 282 questions, 1 refused, 180 failures
node tools/ceiling-witnesses.mjs <locomo-cat1-report.json>      # the two witnesses, per capability
python3 -m pytest tools/__tests__/test_queue_census.py -q       # 30 passed
```

## 9. Result (run `47645471627`, 2026-12-06)

| # | criterion | reading | verdict |
| --- | --- | --- | --- |
| E1 | delivery | 66/281 questions complete (reference 73), share 57.6% (55.1%) | refuted |
| E2 | accuracy | b=23, c=17, net +6, exact McNemar **p=0.4296** | refuted |
| E3 | leakage | 17 ≤ 23/2 false | passes |
| E5 | cost | +1.95% tokens per correct answer | passes |
| E6 | administered | attempted 1128, queries 1127, **promoted 0** | administered, inert |
| E7 | confound | control 55.32% vs reference 35.82% | triggered; the gap is the arm, not the mechanism |

`promoted = 0` is the reading that explains the other five. `sessionBudget` is `unbounded`, so the first
pass already holds every eligible session and a stage whose contract is "widen the window" has no empty
set to fill; it degenerated into a re-ranker, rewrote 178 of 282 prompts by reordering turns inside
sessions, and bought +1.68 points at p = 0.43. **Rejected**; the switch stays off and unregistered.

P2 was right on both halves (delivery does not rise, accuracy does not move) and P1 was wrong, which is
the direction the registration said would be worth more than the reverse. The full reading, including
what the run revealed about the arm itself (+19.5 points from `relevanceSignal` with delivery held
constant) and the depth the ranking would need (`K@90% = 544` against a room that buys 271), is
`AUDIT-LOCOMO-RANKING-DEPTH.md`.
