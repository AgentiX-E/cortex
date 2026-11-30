# Audit: a vacuous ledger and a divided-by-zero projection

Two cost-instrument defects found by a focused read-only audit of `tools/`, both confirmed by
minimal local reproduction, both fixed under strict TDD with reverse mutation.

## 1. An empty ledger was reported as valid

`competitor-ledger.mjs --check` calls `problems(entries)` and, when it returns no problems, prints
`N entries, every group agrees with itself` and exits 0. For an empty entry list that message is a
vacuous truth: there are no groups, so none can disagree. The tool handed a green light to an
artifact that carries no evidence at all. Reproduction:

```
node tools/competitor-ledger.mjs --check --ledger <empty.json>
# before: exit 0, "0 entries, every group agrees with itself"
```

Fix: `problems()` now pushes an explicit problem when `entries.length === 0`, so `--check` exits 1
and the table-printing path refuses. Red test added, reverse mutation confirmed (removing the
guard makes the test fail).

### 1b. A false positive rejected, on evidence

The same audit proposed a second rule: reject any `(groupKey, system)` appearing twice, because
two scores for one system under one set of conditions look like a duplicate row. Implementation
broke three existing tests. Reading them showed the ledger _deliberately_ models version drift
this way: mem0 at 93.4 and 94.4 under one harness, and the `drifty` fixture at 84.4 and 93.4, are
legal release differences, and `spreads()` ranks them below cross-harness effects. Two scores under
one group are not detectable as a duplicate from anything the ledger records. Per the standing
rule that an empirically broken change is reverted even when its reasoning sounds right, the rule
was removed and a regression test now pins `two_scores_for_one_system_are_a_legitimate_version_difference`
as legal. The empty-ledger fix is independent and retained.

## 2. `scopedSpend` divided by zero

`scopedSpend(reading, design)` in `scoped-spend.mjs` validates reps, arms, capability selection and
non-empty rows, but never validated the two denominators it divides by:

- `reps / observedRuns` with `observedRuns === 0` produced `Infinity`;
- `questionRuns / allQuestionRuns` with all question counts zero produced `NaN` (serialized as
  `null`, which the caller's `cost === null` check could not distinguish from a missing price).

Both figures reached the budget gate as if priced. Reproduction:

```
scopedSpend({rows:[{capability:'MR',questions:10,cny:5}],observedRuns:0,judgeCny:1}, …).rows[0].cny  // Infinity
scopedSpend({rows:[{capability:'MR',questions:0,cny:5}],observedRuns:2,judgeCny:1}, …).rows[0].cny   // NaN
```

Fix: two new refusal constants (`noObservedRuns`, `noQuestions`) and guards before any division;
both require a finite, positive denominator. Added as red assertions in the module's own
`selfTest()`, which failed before the fix and passes after (`23 checks`). Reverse mutation
(removing the guards) made the red assertion fail again. `test_spend_projection.py` (36 tests)
stays green.

Neither fix moves a published accuracy or cost number: both paths only fire on malformed or empty
artifacts that never entered the archived readings.
