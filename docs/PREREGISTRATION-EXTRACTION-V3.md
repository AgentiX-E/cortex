# Pre-registration — the turn and its atoms

**Status:** registered 2026-12-23; dispatch pending. Two earlier renderings lost on the same population
(`PREREGISTRATION-EXTRACTION.md`, `PREREGISTRATION-EXTRACTION-V2.md`); this is the third mechanism those
readings named and did not yet test.

## 0. What is being tested, and why it is not a third prompt

The first two registrations replaced each turn with atoms and both lost on `IE`:

| run | rendering | accuracy (treatment vs control) | retention | D1 |
| --- | --- | --- | --- | --- |
| `48704774588` | admission prompt, atoms replace turns | 80.00% vs 95.00% | 35.6% | 7.1% pass |
| `48728455590` | same, replication | 82.67% vs 94.83% | 35.6% | 7.0% pass |
| `48738429745` | coverage prompt (`extraction-proposer/v1`), atoms replace turns | 80.50% vs 94.33% (−13.83, McNemar p=1.5e-5) | 35.62% | 17.99% pass |

The hypothesis tested here is not a better wording — two prompts produced one condensation shape — but the
other rendering `PREREGISTRATION-EXTRACTION-V2.md` §7 left open: **print the turn and its atoms**. The body
is kept byte for byte, so coverage is 100% by construction; the atoms are a labelled index after the body.
If accuracy moves at all, it moves because the atoms channel the reader's attention, and the bill is the
price of that index.

## 1. The registration

| item | value |
| --- | --- |
| arm | registered configuration plus `CORTEX_MEMORY_AB=extraction`, `CORTEX_MEMORY_EXTRACTION_PROMPT=alongside` → `extraction=atoms-alongside` |
| rendering | `ExtractionPipeline({ printing: 'append' })`: `{head}{body}\nFacts: {atoms}` |
| extractor | `COVERAGE_TEMPLATE` (`extraction-proposer/v1`), same four gates and projection as V2 |
| population | LongMemEval-S, every `IE` question in the file (150), four repetitions, paired by question inside one job against the same system printing turns |
| bar 1 — mechanism | the pipeline ran (`calls > 0`, `atoms > 0`, `census.promptVersion = extraction-proposer/v1`) and every turned printed carries its body; else the run is void as a wiring defect |
| bar 2 — product | **net ≥ +6 correct** of 600 paired repetitions (≥ +1.0 point), exact McNemar reported beside it |
| bar 3 — bill | reader prompt tokens per question **≤ 1.25×** the control's |
| void rule | `D1` `verbatimShare` **> 45%** |
| reported, not bars | atoms per turn, entity retention of the atoms, proposer calls, accuracy point estimates with Wilson intervals, prompt tokens per question on both sides |

**Why bar 2 is positive and +6.** The turn is already present, so the body loses nothing; a variant that
costs more tokens must buy something a reader can see or it is not a product candidate. +6 of 600 is one
point, below the measured cross-run drift (1.7–2.1 points), so it is the smallest gain that is neither noise
nor a rounding of zero; a larger bar would turn a small real effect into a miss, and a smaller one would
publish drift as a mechanism. The exact McNemar is reported so a reader can see whether +6 rests on 6 vs 0 or
shy of 50/50.

**Why bar 3 is 1.25×.** The V2 control spent 5,151 reader prompt tokens per question; the atoms the coverage
prompt returns are about one per turn and roughly a tenth to a quarter of the body in tokens. 1.25× is the
ceiling of a visible index; beyond it the halved-reader-prompt idea of extraction cannot be recovered by a
header that another registration would have to price at the new bill.

## 2. Decision rule, written before the reading

| reading | what it means | what happens |
| --- | --- | --- |
| all bars pass | the atoms work as a reader cue, and the index is affordable | the variant becomes a product candidate; next registration runs the full 500 questions (`MR` included) and prices a cheaper atom format |
| bar 2 fails, bars 1 and 3 pass | keeping the body fixes the loss and the index adds no accuracy | the extraction line closes with three readings; the loss was replacement, not extraction, and no fourth prompt is tried |
| bar 3 fails alone | accuracy gain is real but the index costs more than it returns | a product decision, not a scientific one: reported with both bills, no re-dispatch at this width |
| bar 1 fails | the label and the bytes disagree | void as a wiring defect; fixed and re-dispatched once on the same registration |

## 3. Cost, before it is spent

Same population and memo as V2 (proposer calls once per distinct sentence across four repetitions; the
pipeline is built once and shared by the workers). V2 spent ¥7.89; this rendering adds no proposer calls and
adds atoms to the reader prompt on the treatment side only. Estimate **¥8–12**; no new provider, same
`deepseek-chat` reader and judge on both sides.

## 4. What would make this registration wrong

1. **The reader ignores the index and the bill grows.** That is bar 2 and bar 3 reading at once; the report
   says so rather than claiming the atoms helped because the direction was expected.
2. **The label says alongside and the bytes replaced.** The pipeline takes one `printing` option and the
   label derives from the same arm field (`alongside`), and the test pins default `replace` byte for byte;
   bar 1 is the artifact-side check.
3. **The `D1` void fires.** The atoms are paraphrases by two readings; if a prompt change turns them into
   slices of the body, the index is a window with extra steps and the void rule closes the run before bar 2.
