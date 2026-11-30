# Audit: three refusals that crashed or rejected a legal dispatch

Three defects in the reading tools found by a focused read-only audit, each confirmed by a minimal
reproducing input, each fixed under strict TDD with reverse mutation. None moves a published figure:
all three fire only on artifacts a valid run does not produce, or on a spelling a hand-typed dispatch
is allowed to use.

## 1. `paired()` crashed on a misaligned verdict vector

`arm-reading-ledger.py` has two readers of `ablation.featureCorrectByRun`: `accuracy()` and
`majority()`. Only `accuracy()` validated that each repetition vector has one character per question.
`paired()` calls `majority()` directly, so a vector shorter than the roster reached
`bits[index]` and raised `IndexError` — a traceback, where the tool's contract is a refusal naming
the misalignment.

Reproduction:

```
featureCorrectByRun = [""]   # one verdict
questions = [{questionId: "q1"}]  # one question, vector length 0
paired(report, report)  -> IndexError: string index out of range
```

Fix: the alignment and empty-roster checks are extracted into `_aligned_vectors()`, shared by both
readers. `paired()` now refuses with `repetition 0 carries 0 verdicts for 1 questions, so the
vector is not aligned with the roster`. Red test added; reverse mutation (restoring direct indexing
in `majority()`) makes it fail.

## 2. `accuracy()` divided by zero on an empty roster

The same guard checked the vector but not the roster. A report with `questions: []` and a zero-length
vector passed the length check and then divided by `len(questions) == 0`:

```
questions = [] , featureCorrectByRun = [""] -> ZeroDivisionError: division by zero
```

Fix: `_aligned_vectors()` refuses an empty roster explicitly. Red test added; reverse mutation
(removing the guard) makes it fail.

A fixture had to be corrected alongside this: `test_a_pair_across_two_rosters_is_refused` truncated
the control roster to 499 but left its vector at 500 characters, so it had been passing for the wrong
reason (the alignment guard, once added, fired before the roster-difference check). The fixture now
truncates the vector too, so the test exercises the condition it names.

## 3. `job-budget.py` matched capability census keys in one direction only

`graded_questions()` documents a case-insensitive match: the workflow spells `MR` while a hand-typed
dispatch may say `mr`. It upper-cased the query but `capability_census()` stored keys verbatim. The
reverse direction — an upper-case query against a lower-case census — was refused:

```
census = {ablation: {questionsByCapability: {mr: 121}}}
graded_questions(500, "MR", census) -> ValueError: the census carries no MR; it has mr
```

A green light for a run that cannot finish is worse than the refusal it replaces, but so is a refusal
of a run that can: this one made the two pre-flights disagree about the same dispatch.

Fix: `capability_census()` normalises keys to upper case on the way in, so the upper-cased lookup
matches either spelling. Red test added using a lower-case census fixture; reverse mutation
(restoring verbatim keys) makes it fail.

## Verification

- `test_arm_reading_ledger.py` + `test_job_budget.py`: 98 → 101 tests, all green.
- Reverse mutation: removing each guard fails exactly its own new test (1 failed each); restoring
  passes 101/101.
- No published accuracy or cost figure moves: the two reading guards fire on internally inconsistent
  artifacts (a misaligned vector or empty roster) that a complete run does not produce; the census
  fix only widens which spelling of a legal capability resolves to its already-published count.
