# The write-path slot facility exists — and still cannot reach its registered gate

**Status:** closed. The ingest-time `(subject, predicate, value, serial)` slot that the
knowledge-update literature names is the last architectural path left after the six read-side
axes closed (`AUDIT-COMBINED-CEILING.md`). Its two functions are already written in this
repository. This audit asks the prior question none of the earlier rounds asked: **can those
functions reach the criterion the campaign registered for them, on the current arm, at the
registered cost?** They cannot. No runner and no model call was spent.

## 1. Question and verdict

`cortex-core` has the slot primitive (`knowledge/edge.ts`'s `deriveSupersedes`, deriving a
`supersedes` edge from `subject` + `predicate` + `at`). `cortex-memory` has the fact builder
(`semantic-facts.ts`'s `semanticUpdateFrom`, producing a typed `KnowledgeFact` with those slots).
The reader-side rendering attempts are all withdrawn (`MEASURE-KU-STALE.md` §7,
`MEASURE-SUPERSEDE-REACH.md`). So the natural next move is to *wire the slot at ingest* and stop
asking the reader to compare dates in prose.

The registration (`MEASURE-SUPERSEDE-REACH.md` §6.1 / `PREREGISTRATION` §14.123.6) wrote three
conditions that must hold before that move is a gain:

| gate | registered condition | current arm `45923435343` | result |
| --- | --- | --- | --- |
| resolvability | ≥ 6 of 9 `KU` stale values resolvable by serial/timestamp | **3** stale twins in the window | fail |
| facility | a zero-cost ingest-time slot, wired at write | entry gated on a withdrawn reader call; ingest extraction "deferred, not refused" | fail |
| economics | ≥ 3 of 9 gain at **unchanged** cost | per-turn model call (275k bill); only cross-benchmark check is a **tie** (−6.6 pp) | fail |

All three fail → `verdict: closed`. `tools/write-path-slot-feasibility.py` recomputes this from
any report; no fallback path is claimed.

## 2. What the facility is, and why existence is not reachability

The two functions are real and tested:

- `packages/cortex-core/src/knowledge/edge.ts` — `deriveSupersedes(facts)` groups facts by
  `(subject, predicate)`, orders by `at`, and emits a `supersedes` edge from each newer fact to
  its predecessor when the texts differ. A fact with no `at` or no slot supersedes nothing.
- `packages/cortex-memory/src/semantic-facts.ts` — `semanticUpdateFrom(input)` builds the two
  facts with `subject = question`, `predicate = 'answer'`, and the two records' own timestamps,
  calls `deriveSupersedes`, and returns a `SemanticUpdate` whose `factIds` are `[newer, older]`.

But the single caller is `memory.ts`'s `#semanticAbsorb`, which runs only after
`adjudicateSupersession` returns `replace`. That adjudication is a **reader model call** whose two
dispatches were rejected (`MEASURE-KU-STALE.md` §7: `42754985453` −2 questions,
`42758152902` conversions bought with regressions and the falsifier fired), and whose `mark` and
`drop` render variants were withdrawn. `semantic-facts.ts:19` states the remaining ingest-time
extraction is "deferred, not refused". `MEASURE-SUPERSEDE-REACH.md` §6 records the same fact from
the import side: the memory arm imports value gates out of `cortex-core` and **no part of its
knowledge model**.

So the facility is a *downstream consumer of a decision the product no longer makes*. A wired
write path would require `entry: ingest-deterministic` and `ingestDeterministic: true`; the
shipped state is `entry: gated`, `ingestDeterministic: false`. Gate 2 fails by construction,
before any accuracy question is asked.

## 3. Population: stale-twin, not every `KU` wrong

The product's own `ku-stale-census.mjs` classifies each wrong `KU` answer by what its window
carried. On `45923435343`:

| class | count | can a slot resolve it? |
| --- | ---: | --- |
| stale-twin (old and new both in window) | 3 | yes — the relation is present, only unranked |
| undelivered (new value never arrived) | 2 | no — retrieval's job, no slot to attach to |
| wrong-value (not a superseded value) | 2 | no — no replacement relation exists |
| right | 63 | not a target |

The gate takes its population from the classifier, imported through the thin
`write-path-slot-probe.mjs` adapter — never a copy of the classifier. Counting all 7 wrongs (or
the 9 of the earlier control arm) as the target would claim the slot reaches questions whose
evidence was never delivered or whose answer is not a replacement. The registered threshold is
6; the reachable population is 3. Gate 1 fails on the product's own reading of its own windows.

## 4. Economics: an unchanged-cost gain the external record does not support

The arm's falsifier (`MEASURE-SUPERSEDE-REACH.md` §6) requires beating the control by at least
3 of 9 **at unchanged cost per question**. Ingest-time extraction is one model call per turn —
the 275k-call bill `PROTOCOL.md` already refuses for Mem0. The cost premise is violated before
the gain is measured.

Even setting cost aside, the one published check that transfers to this dataset says the gain is
not there. The paper that licensed the ingest-time design reports
`MemoryAgentBench`'s FactConsolidation at 78.0% (gpt-4o-mini) / 94.8% (gpt-4o) for deterministic
`max(serial)` aggregation — a 10.8-point move over leaving the judgement to the model. But its
cross-benchmark check on **LongMemEval knowledge-update, real timestamps, n=45** — the transfer
this arm would need — reports `max(timestamp)` at 57.8% against LLM judgment's 64.4%: a **tie,
with a 6.6-point deficit** (§6.1). The 10.8-point number is a different split and is not a
prediction for this arm, which reads `KU` at 88.2%. Gate 3 fails on both cost and evidence.

This is the same discipline the campaign applied to the other gates: an external threshold is
printed beside the verdict with its provenance, and a sourced null is allowed to close an axis.
No dispatch is bought to re-measure a number the source paper already reports as a tie.

## 5. The three defects this gate pins down

Each was learned from a paid experiment and is now a regression test:

1. **Population is stale-twin, not all `KU` wrong.** Mutating the gate to use `kuWrong` (7) instead
   of stale-twin (3) broke `test_population_is_stale_twin_not_all_ku_wrong`.
2. **Facility existence is not write-path reachability.** Mutating gate 2 to pass on the mere
   presence of the two functions broke the facility tests and the verdict test.
3. **Economics needs both unchanged cost and positive evidence.** Mutating gate 3 to ignore cost
   and the −6.6 tie broke the cost and verdict tests.

13 CLI tests (`tools/__tests__/test_write_path_slot_feasibility.py`) + 11 self-test assertions.
Three reverse mutations, each precise, restored to 13/13 green. The classifier is imported
through the adapter, never copied; given a report the JSON is byte-identical forever — no model,
no embedding, no network, no clock.

```sh
python3 tools/write-path-slot-feasibility.py <report.json>            # table
python3 tools/write-path-slot-feasibility.py <report.json> --json     # machine-readable
python3 tools/write-path-slot-feasibility.py --self-test
python3 tools/write-path-slot-feasibility.py <report.json> \
    --resolvability-threshold 3                                       # override the gate
```

## 6. What this does and does not conclude

It concludes that the write-path slot, **as registered**, cannot reach its criterion on the
current arm: the reachable population is below threshold, the facility is not wired at ingest,
and both the cost premise and the published evidence fail. Combining this with
`AUDIT-COMBINED-CEILING.md` (read-side ceiling 7 < Synap gap 11) and the retrieval and temporal
residual populations, no priced axis — read or write — reaches the SOTA gap today.

It does **not** conclude the axis is uncloseable at any future cost. A design that extracted
slots deterministically at ingest, raised resolvable population above 6, and carried positive
cross-benchmark evidence at unchanged cost would flip all three gates (the tool's override
flags show exactly that). The campaign has not paid for that design, and the source paper's own
tie is the reason it will not be paid for as a copy of the published recipe. That remains a
product choice, and this audit deliberately does not price it.
