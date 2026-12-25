# Measuring the I8 candidate gate as a union: 90.4% coverage at 19,384 characters

The I8 stage-one gate asks one question before any verdict prompt is registered: on the 94
enumeration questions of LongMemEval-S, does a candidate list contain **every grounded gold item**
of a question (>= 90% of questions) **and still fit a prompt** (median <= 32 candidates, <= 1,000
characters)? Two candidate generators have been measured and neither cleared it:

| generator | question coverage | items covered | median candidates | median block chars | gate |
| --- | ---: | ---: | ---: | ---: | --- |
| deterministic (`tools/item-coverage.mjs`, run `item-coverage-reading.json`) | 41.5% (39/94) | 56.5% (152/269) | 1,077 | 19,289 | fail |
| model-side (`tools/i8-model-candidates.mjs`, v2 run `51215315125`) | 78.7% (74/94) | 85.5% (230/269) | 4 | 188.5 | fail (coverage) |
| **union of the two** (`tools/i8-union-coverage.mjs`) | **90.4% (85/94)** | **91.8% (247/269)** | **1,082.5** | **19,384.5** | **fail (budget)** |

`tools/i8-union-coverage.mjs` composes the two lists per question (`deterministic ++ model`, no
de-duplication — a duplicate costs characters and changes no containment) and scores them with the
same `scoreCoverage` and the same `median` the earlier two gates used, so all three numbers are one
copy of the containment rule.

## What the union says

**The coverage half is reachable.** The two lists miss different questions: the deterministic
extractor splits a span at any closed-class word, so a gold item like `pair of boots` is never one
of its candidates, while the model-side list supplies exactly those phrases and omits the long tail
of single nouns the deterministic list keeps. Unioning them clears 90% (85/94) and 91.8% of items.
That is the first time this gate's coverage bar has been met by any candidate list.

**The budget half is not, and it is not close.** 1,082.5 candidates and 19,384 characters per
question is 34x and 19x the registered ceilings, and it is *the deterministic half that pays it*:
the model-only list sits at 4 candidates and 188.5 characters, comfortable inside the budget. The
union inherits the deterministic list's size because a union is not a selection rule.

**So the gate stays closed, and the reason is now specific.** Not "the extractor is too weak"
(which the first two gates said) but "there is no rule that keeps the covering candidates and drops
the 1,070 others". A candidate generator that selects — rather than a list that merely contains —
is the next thing to design; no dispatch is registered on the strength of this reading, and the
verdict prompt stays unbuilt.

## What this does not license

- It does not open the I8 stage-two registration: the gate is coverage **and** budget, and the
  budget is what fails.
- It does not say the union would help a reader: no question-answering arm was run, and the
  coverage is measured against annotated gold items rather than against answers.
- It does not re-open the model-side generator: its 78.7% is unchanged, and a second model run with
  the same prompt would measure the same population again.

## Reproducing

    node tools/i8-union-coverage.mjs --dataset data/longmemeval_s_cleaned.json \
        --gold tools/i8-item-gold.json --model tools/i8-model-candidates-v2.json \
        --out tools/i8-union-coverage.json

The reading is `tools/i8-union-coverage.json`; the tests are
`tools/__tests__/test_i8_union_coverage.py` (five cases: either half covers a question the other
misses, the union is the concatenation and not de-duplicated, coverage alone does not pass while
the block is over budget, and the block characters are the comma-joined list).

## The selector this gate asked for (round 162)

The paragraph above names the missing piece: "a candidate generator that selects". `tools/i8-model-candidates.mjs`
now has a `--mode select` branch (`buildSelectionPrompt`, `SELECTION_RULES`, `unionCandidateMap`; workflow
`i8-model-candidates.yml` input `mode=select`) that gives the reader the question and the de-duplicated union
list and asks for at most 32 candidates copied from it — the same cap, JSON shape and parser as the extractor.
The gate over the selected lists is the same `scoreCoverage` and the same budget thresholds; the registration
is `cortex-docs/docs/PREREGISTRATION-I8-SELECTION.md` (S1–S5).

### Reading (round 162)

Run `51767278241` (head `9c3a205c`, `deepseek-chat`, T=0, 94 calls, ¥0.974722, tokens 461,337 prompt /
6,506 completion; `complete`, 0 failed, 0 stopped, 0 parse failures, 0 overCap). Artifact
`tools/i8-select-candidates.json`; reading `tools/model-candidate-coverage-select-reading.json`.

| gate | threshold | reading | verdict |
| --- | --- | ---: | --- |
| S1 parse | 94 records, `parseOk ≥ 95%` | 94/94 = 100.0% | pass |
| S2 cap | `overCap ≤ 5%` | 0/94 = 0.0% | pass |
| S3 question coverage | ≥ 90% (≥ 85/94) | **57/94 = 60.6%** (items 186/269 = 69.1%) | **fail** |
| S4 block budget | median ≤ 32 and ≤ 1,000 chars | median **5** candidates / **147** chars | pass |
| S5 completion | complete, failed 0, stopped 0, spent ≤ 5 | all hold, ¥0.9747 | pass |

**The gate stays closed and the candidate-list family is now exhausted.** The selector chose a median of
5 candidates (not 32) and covered 60.6% of questions — below the model-side extractor's 78.7% (v2) and far
below the 90% bar. Three candidate generators have now been measured against the same annotation with the
same containment rule: deterministic 41.5% at 1,077 candidates, model-side extraction 78.7% at 4, union
90.4% at 1,082 (coverage passes, budget fails), model-side selection 60.6% at 5 (budget passes, coverage
fails). No list in this family clears coverage **and** budget together, so I8 stage two (the verdict
prompt) stays unregistered; per the pre-registration's falsifier this family is closed rather than
re-prompted.
