# AUDIT — The MR enumeration axis is below its own registered criterion

`Status: closed`. The registered conversion gate (`§13.333.2`) is unreachable on the adopted arm:
the set-of-items wrong population is 4, the gate asks for >= 6. This audit makes that verdict
recomputable from any report, offline, without a runner.

## 1. The question, and the nuance that must not be lost

The MR enumeration axis (§13.332/§13.333, the TallyMem mechanism) builds a ledger of events
before the question, with a schema for what counts as an item and what is a legitimate
exclusion. The reader writes scope, predicate and operation; the count is executed rather than
narrated. TallyMem measured +13.8 points exact match on 99 held-out MINTEval repositories
(arXiv 2610.19474). §13.332.3 registered the axis for this repository.

§13.333.2 then priced the axis honestly, and three parts of that registration decide this
audit:

| field | registered value |
| --- | --- |
| population | the **set-of-items** MR failures (golds in `[2, 10]`); 9 at registration (7 selection, 2 aggregation) |
| criterion | paired-mask movement **>= 6 conversions against <= 1 loss** on 4 repetitions |
| headline | **"the net-delta bar does not apply to this axis and never will"**; +1.8 points at absolute perfection |
| falsifier | if the nine convert and the corpus is silent, that is the **expected** outcome, not a failure |

The nuance: this audit does **not** ask "can the headline move". The registration says it cannot
and should not. It asks the cheaper prior question — **can the registered criterion be reached
at all on the current arm?** A mechanism cannot convert six questions that are not there to
convert. The population fell from 9 to 4 because accuracy rose (MR now 109/121), which is good
news that made the criterion stale, not evidence the mechanism is bad. What is decided here is
that no dispatch can satisfy the registered gate at the current configuration.

## 2. The bound, and the three defects it pins down

The ceiling on conversions is the count of count-shaped WRONG answers in the set population.
`tools/mr-enumeration-feasibility.py` takes that population from the product's own
`mr_residual_census.census()` — it imports the classifier, it does not copy it — and pins three
defects this campaign has already paid to learn:

1. **Set population, not `numeric_mismatch` (§13.333.1).** Two classifiers disagree. The failure
   census's `numeric_mismatch` counts any MR failure with a numeric gold and a different numeric
   answer, including balances/durations/percentages (`$3,750`, `720 minutes`, `99 posts`) whose
   operands are not members; it read 15 of 21 on `42467392736`. The set mechanism addresses the
   `[2, 10]` population (9 of 30 on `42013256884`). Quoting 15 while placing the mechanism on
   sets is the error. The tool reports the excluded numeric failures (5 on the adopted arm)
   beside the population so the two counts cannot be conflated.
2. **Conversions gate, not headline delta.** The registered criterion is paired conversions, not
   corpus accuracy; §13.333.2 forbids the net-delta bar on this axis and §13.333.2's falsifier
   says a silent corpus is expected. A headline-vs-resolution test (the gate used for the
   commitment and C-cards audits) would answer a question this registration explicitly does not
   ask. This tool has no `resolutionPoints` or `detectable` field by design.
3. **Already-correct items cannot convert.** `mr_residual_census` classifies only in-window
   records; its correct count (26 on the adopted arm) is reported, not treated as targets. A
   mechanism that flips a correct answer can only lose, against the guard's `<= 1` loss.

The threshold is an external, sourced input (default 6, §13.333.2), printed next to the verdict
with its provenance. No model, no embedding, no network, no clock: given a report the tool is
byte-identical forever.

## 3. The reading on the adopted arm

`python3 tools/mr-enumeration-feasibility.py <45923435343 report>` (467/500, 93.40%):

| quantity | value |
| --- | ---: |
| questions | 500 |
| set-window records | 30 |
| correct (not targets) | 26 |
| registered population (wrong) | **4** |
| — selection / aggregation | 2 / 2 |
| excluded numeric failures | 5 |
| reachable conversion ceiling | 4 |
| criterion | paired-conversions >= 6 |
| reachable | false |
| **verdict** | **closed** |

The count-shaped wrong population is 4 (2 selection-under, 2 aggregation-operation), below the
registered `>= 6` conversion threshold. Even a perfect TallyMem that converts every one of them
cannot reach 6, because two of the required conversions do not exist on this arm. Five further
numeric MR failures are excluded because their golds are balances/durations/percentages, not set
sizes — the mechanism does not address them and the set classifier correctly leaves them out.

`verdict: closed` — no dispatch, consistent with the registration's own arithmetic that the
axis was never going to reach 95.6% on its own.

## 4. Verification

- **TDD**: 10 CLI tests (`tools/__tests__/test_mr_enumeration_feasibility.py`) written RED (10
  failures against a missing tool), then GREEN; 13 in-process self-test assertions. The product
  classifier (`mr_residual_census.census`) and the set-window reader (`readout_arm_run.count_of`)
  are imported by path, not copied.
- **Fixture calibration**: a first draft used prose golds ("visited 3 places") that `count_of`
  reads as `None`; probing the product showed a bare numeral `[2,10]` is what enters the window,
  and fixtures were corrected rather than assertions relaxed. This is the same discipline as the
  commitment audit.
- **Three reverse mutations**, each killing its own target and no more:
  1. population from every numeric MR failure (the §13.333.1 `numeric_mismatch` error) → kills
     the set-population test, self-test and real-arm test;
  2. gate changed to headline-lift-vs-resolution (the wrong gate) → kills the conversions-gate
     test, threshold test and self-test;
  3. correct records added to the population (§13.333 population-as-ceiling) → kills the
     classifier, correct-not-target, self-test and real-arm tests.
  Each mutation was reverted and the suite returned to 10/10 green.
- **No mock**: fixtures are synthetic report records fed through the product's real classifier;
  the real-arm test reads the archived `45923435343` report. No model, embedding, network or
  clock. No product or prompt change; no runner, no LLM/embedding spend. R2 path A frozen.

## 5. What this does and does not close

This closes the **MR enumeration axis** as a feasibility question at the shipping configuration:
its registered conversion gate is unreachable because the population has shrunk below the
threshold. It does not claim TallyMem's mechanism is unsound — the paper's +13.8 points stands on
its own benchmark — and it does not reopen the axis for a dispatch that would re-label a
population the product no longer has. If a future configuration restored a >= 6 set-shaped MR
failure population, the tool would read `open` and the axis could be reconsidered against its
registered gate. What this audit provides is a checkable verdict now, so a stale 9-question
registration cannot quietly authorize a 4-question experiment.
