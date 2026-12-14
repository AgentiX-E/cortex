# PREREG-LEXICAL-ANALYSIS

**Status:** pending

Whether the memory arm's lexical channel, comparing Porter stems instead of surface words, raises
LongMemEval-S accuracy on the full 500 questions over the registered arm, or whether the information-extraction
gold turns the offline instrument saw it give back turn into a net loss.

## 0. What is being tested

One field, one dispatch: `memoryArmConfig.lexicalAnalysis` moves from `none` (the registered value) to
`english`, and nothing else in the arm moves. The question is the accuracy one the retrieval-level instrument
could not answer: the English analysis is +21 gold turns and -3 zero-recall questions on the calibrated
delivery instrument (`docs/MEASURE-LEXICAL-FLOOR.md` §12, run `49323091138`), but the same reading is -38 gold
turns on `IE`, and a stem that merges two unrelated surface words manufactures a match rather than a tie.
A retrieval-layer win with an extraction-side loss is decided by the reader, not by the index.

## 1. The design

| field                 | control                                                                   | treatment                              |
| --------------------- | ------------------------------------------------------------------------- | -------------------------------------- |
| `lexicalAnalysis`     | `none` (the registered arm's value; absent in its artifact, read as `none`) | **`english`**                          |
| everything else       | the registered configuration (`tools/arm-config-baseline.json`)           | **identical**                          |
| population            | LongMemEval-S, 500 questions (`limit=0`)                                  | **identical**                          |
| repetitions           | 4 (`ablation_runs=4`), temperature 0                                      | **identical**                          |
| reader / judge / embed | as registered                                                            | **identical**                          |
| commit                | remote `master` at dispatch                                               | **identical** (one dispatch)           |

The control is the registered arm's archived 500 x 4 artifact (`48098500569`, overall 93.05%). Both artifacts
carry per-question verdicts, so the comparison is paired on the same 500 questions. This workflow compares
the two sides of one `runAblationReport` call; the ablation's own baseline side is the `cortex-eval` reference
pipeline and is not the control for this question. Only the feature side (`CortexMemory`) differs between the
two arms.

Because the code changed after `48098500569` (the preference route and the room-floor clip each moved the
delivered text of named questions, as the offline calibration gate records), the pre-registered analysis has
two cohorts:

- **primary**: the paired comparison over all 500 questions;
- **sensitivity**: the subset whose delivered prompt digest agrees between the two artifacts, computed from
  the artifacts' own `turns`. A conclusion that holds only on the primary cohort and not on the sensitivity
  cohort is reported as such, not adopted.

## 2. Predictions, stated so that a failure is a failure

| #    | claim                                                           | bar                                                                                                         |
| ---- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `C1` | the analysis moves the arm in the direction the index reading suggests | paired overall accuracy is **above** the registered 93.05%; exact McNemar two-sided `p <= 0.05` and `b > c` |
| `C2` | the extraction loss is visible as a loss, not hidden by the net  | `IE` accuracy does not improve on the registered arm (it loses at most 38 gold turns in the index reading) |
| `C3` | the gain is where the retrieval reading put it                  | `MR` and `TR` do not regress; the questions that left zero-recall do not become wrong answers              |
| `R1` | no capability collapses                                        | every capability (`SS`, `MR`, `TR`, `KU`, `IE`, `ABS`) is not below the registered arm by more than 2 points |
| `R2` | the clock is not a confound                                    | prompt tokens per question stay within the registered band (the analysis changes neither ranks nor rooms)   |

`C1` is the adoption criterion: the default moves to `english` only if `C1` holds **and** `R1` holds. A null
or negative `C1` leaves `none` as the default and closes the analysis axis with that reading; a positive `C1`
that violates `R1` is reported as a capability trade, not a win.

## 3. The falsifier, and what a negative reading would mean

A null reading (McNemar `p > 0.05`, or `b <= c`) falsifies the claim that the English analysis is worth a
default change on the memory arm. The +21 gold turns the retrieval instrument measured would then be a
re-ordering with no accuracy value at this job, and the correct record is the negative result: the analysis
stays a BEIR-side gain and the memory arm keeps `none`. A negative `C1` (`b < c` at `p <= 0.05`) additionally
means stemming's surface-word merges cost accuracy through the reader, which is the failure mode
`MEASURE-LEXICAL-FLOOR.md` names before the dispatch.

## 4. Stopping rule and cost

One dispatch, no peeking at a partial artifact, no re-running for a better draw. If the run fails for an
infrastructure reason rather than a reading (provider error, runner failure before a complete artifact), one
re-dispatch of the identical inputs is permitted and recorded; a failed reading is not re-rolled. The
dispatch is priced by `tools/spend-projection.mjs` against `48098500569` (layered rendering): one 500 x 4 run
is projected at **17.16 CNY**, and the dispatch ceiling is **25 CNY** (`--budget 25`). No embedding or LLM
call is made before the dispatch; the calibration instrument and the wiring tests are offline (0 CNY).
