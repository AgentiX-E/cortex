# Audit: the search census that nothing could hear

## The defect

`CortexMemory.lastIndexCensus()` returns a `SearchCensus` describing the retrieval that produced one
question's evidence: corpus size, vocabulary size, vector count, embed batches and texts, store hits,
rerank calls and degradations, the query count, the **pool** a search actually returned, the **width** it
was allowed to fill, and the channels that ranked.

Every reader of that method was a test inside `cortex-memory` itself. `cortex-eval` never called it, so no
benchmark artifact carried a single field of it.

This is the fifth instance of the shape this repository has paid for repeatedly: a producer with no
consumer, which reads in review as a component that works.

| # | The shape | Where it was found |
|---|---|---|
| 1 | A dispatch naming a signal the product ignores | before `5208bf8f` |
| 2 | `ask` and `promptContract` as workflow inputs with no writer | `5208bf8f` |
| 3 | `SearchCensus.k` documented as making a degradation visible in the artifact | this audit |
| 4 | `SearchCensus.pool` added with a docblock citing a run no artifact could answer for | this audit |
| 5 | `C7`'s two density vectors: paid for, captured, absent from the merged artifact | recorded in `question-record.ts` |

Items 3 and 4 are the same defect twice: a field added so a reader could answer a question, with no path
from the field to the reader.

## The question the field existed for, and why it could not wait

Run `46416614554`, question `46a3abf7` — *"How many tanks do I currently have, including the one I set up
for my friend's kid?"* — delivered 204 turns and spent **56,883 characters** on them in **arrival order**,
with `windowComposition: { turns: 204, offered: 0, offeredChars: 0, unscoredChars: 56,883 }`.

The reader answered **5**, having enumerated *model kits* — a 1/72 B-29, a '69 Camaro, an F-15, a Tiger I
tank, a Spitfire. The gold answer is 3, counting **aquarium** tanks: the gold turns say *"live plants for my
community tank"* and name Amazon Swords and Water Wisteria. None of the 18 gold turns was delivered.

Two causes produce that record, and they have **opposite repairs**:

| `pool` | Reading | Repair |
|---|---|---|
| `0` | The search ran and returned nothing to deliver | A different ranking |
| Positive, with `offered: 0` | The search returned a pool; the selection discarded it | A different selection |

Before this change both render as `offered: 0`, and choosing between the repairs was an unaffordable guess.
The field that separates them is `pool`, and it reached no artifact.

## What was wired

```
CortexMemory.lastIndexCensus()          product API, unchanged
  -> accessor probe in runBenchmark      'lastIndexCensus' in worker, per worker and per question
  -> searchCensusRecordOf(payload)       cortex-eval/search-census-record.ts, refuses malformed input whole
  -> RetrievalCapture.searchCensus       one field on the capture the loop already takes
  -> RetrievalCaptureVectors.searchCensuses   per question, dataset order
  -> AblationResult.featureSearchCensuses     repetition 0 only, like the four captures beside it
  -> QuestionRecordInput.searchCensus          required and nullable
  -> QuestionRecord.searchCensus               omitted when null
  -> AblationReport.questions[].searchCensus   the artifact
```

The probe is per worker and per question, matching the four accessors beside it: reading the slot once
after the loop reports the last question's retrieval for every question, which is the defect the capture
exists to prevent.

## Why the record's `pool` is required and the census's is nullable

`SearchCensus.pool` is `number | null`, and `null` means *this index has not searched yet*. That is the
**absence** of a finding. A per-question record exists only for a question that was answered, so a census
with no search behind it is not a record with a null pool — it is no record, and the field is omitted.

Keeping `null` in the record would put two different statements in one column: `pool: 0` is *a search that
ran and found nothing*, and an absent field is *nothing to say about a retrieval*. The first is the finding
this change was made for; the second is the ordinary state of a system with no accessor.

## Why a malformed payload is refused whole

`searchCensusRecordOf` checks every counter, then the channel list, before returning anything. A record
carrying eight good counters beside a negative `pool` would look like a measurement of a retrieval that
nothing measured, and a reader has no way to see which row lied.

Refused rather than thrown: the accessor is optional, and its absence is an ordinary configuration, so a
caller must be able to say "nothing to record" without distinguishing "no accessor" from "an accessor that
answered nonsense". Both reach the artifact as the same absent field, which is correct — neither is a
statement about a retrieval.

## What is deliberately not carried

- `embedCalls` and `embedTexts` are batch and text **totals over every search the index performed**. Copied
  per question they would put the same bill in 500 rows and invite a reader to sum it, which is the defect
  `IndexCost` exists to prevent.
- `embedFailure` is the provider's message from the most recent failure. A string repeated per question is
  not a per-question reading.
- `reuse`, `memoHits`, `vectors` are index-level facts about the corpus, not about the retrieval that
  answered the question.

## Verification

- 11 new assertions in `search-census-account.test.ts`, driven through `runCortexMemoryArm` and
  `toMemoryArmConfig` rather than through the validator, so the fixture cannot disagree with the call path.
- `report-write.test.ts` extended: a reduction must forward the census unchanged, and a record that stated
  none must still state none.
- Three reverse mutations, all killed:

| Mutation | Result |
|---|---|
| The capture always reports `null` | **KILLED** — 4 assertions |
| The validator accepts negative counters | **KILLED** — 1 assertion |
| The reduction drops the field | **KILLED** — 2 assertions |

Coverage over the package is reported in the tracking report; `search-census-record.ts` is exercised through
the arm, so its refusal branches are entered by the same tests that assert the artifact's shape.

## What this does not do

It does not change an answer. It changes what the next artifact can say about **why** a window was what it
was, which is the input every retrieval repair needs and none of them had.
