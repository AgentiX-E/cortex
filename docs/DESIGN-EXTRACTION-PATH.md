# The extraction path: what the product would have to do, and what it must not break

`buildProposerPrompt` is exported from `cortex-core` and called by nothing.
`AUDIT-LEDGER-COMPLETENESS.md` §4 records that; this document is the design that would end it.

**Status:** implemented, unrun. The option, the pipeline, the renderer branch and the ninth erasure
surface exist; the registration in `PREREGISTRATION-EXTRACTION.md` is dispatchable and has not been
dispatched, so there is no reading and `D1` stays `unrun`. §8 records the three places the shipped code
differs from this design, and why.

## 1. The gap, stated as a measurement rather than as an absence

Every published number this repository has is produced by **rendering turns**. `AnswerShape` selects
sessions, `width.ts` prices the room, `excerpt.ts` cuts a turn, and the reader reads text a person
wrote. The `S10` row's competitor recipe is where the cost of that choice is written:

> a system can beat a verbatim window by choosing what text it prints, and the cheapest version of that
> choice is a window inside a turn rather than an extraction call per turn

The window-inside-a-turn half shipped (`excerpt.ts`, ledger row 4). The other half — printing text
**nobody wrote**, derived from a turn — is `proposer.ts`, and the only importer in the tree is its own
test:

```
packages/cortex-core/src/triage/__tests__/proposer.test.ts:46
packages/cortex-core/src/index.ts:285
```

Two consequences follow, and both are currently true:

- `D1` cannot be run as registered. Its dataset is "A3 round 2, 20 pairs, prompt v4", and an A3 run
  would measure the fidelity of a prompt no sender exists for.
- A customer who wants atoms has to call `buildProposerPrompt`, build the request, parse the reply and
  decide what to do with a malformed one. That is the same "write the memory yourself" complaint
  `AUDIT-PRODUCT-SURFACE.md` was written about, one layer down.

## 2. What extraction would change, and the one thing it must not

|                           | today                  | with the path                                                      |
| ------------------------- | ---------------------- | ------------------------------------------------------------------ |
| what the reader sees      | turns, cut to a window | atoms, each citing the turn and span it came from                  |
| when the model is called  | once per question      | once per turn, **at ingest**, memoised by `(turn, prompt version)` |
| what a question costs     | the prompt             | the prompt — the extraction calls are not on it                    |
| what erasure has to reach | eight surfaces         | the atoms, which are a ninth                                       |

The bill is the point. Extraction moves cost from **read time to write time**, and a question asked
twice pays for the turns' atoms once. That is what a 6.8K-token, 94.4% competitor is doing, and it is
the only shape in which this product can bill less per question while printing better text.

The invariant it must not break is `C7`/`C8` — verifiable erasure, both at `0`. An atom is derived from
a turn, so erasing the turn must drop the atom, its bytes, and the memo entry that would regenerate it.
`EmbeddingMemo` already solved this shape for embeddings (`forget`, `held`, and a census that counts
what the store actually returned); the extraction cache is the same pattern with a different key, and
`ErasureCensus` grows a surface only if `held()` can still report `0` after `forget()`.

## 3. Where it lives

| layer           | module                            | what it owns                                                                                       |
| --------------- | --------------------------------- | -------------------------------------------------------------------------------------------------- |
| `cortex-core`   | `src/triage/proposer.ts` (exists) | the prompt, the version, the caps, the redaction vocabulary                                        |
| `cortex-core`   | `src/extraction/atom.ts` (new)    | `Atom` — the derived text, its turn, its span, its kind — and the projection from a `ProposedFact` |
| `cortex-core`   | `src/extraction/cache.ts` (new)   | the memo: `(turnId, promptVersion)` → atoms, `forget`, `held`, `stats`, refusal on version drift   |
| `cortex-ai`     | `src/llm.ts` (exists)             | the one call; no new provider surface                                                              |
| `cortex-memory` | `src/extraction.ts` (new)         | `prepareExtraction({ propose, store, promptVersion })`, the batching, the failure policy           |
| `cortex-memory` | `src/prompt.ts` (exists)          | a renderer that prints atoms when the arm carries them, turns when it does not                     |

`assembleMemory` gains one option:

```ts
readonly extraction?: {
  /** The model call. Injected, so a deployment chooses the provider and this package never reads a key. */
  readonly propose: (text: string) => Promise<unknown>;
  /** Where the atoms survive the process. The same store the memory already has, or a second one. */
  readonly store?: ExtractionStore;
  /** Part of the key: two prompt versions must not share a cache entry. */
  readonly promptVersion?: string;
};
```

**Off by default, and its absence is the registered configuration.** That is not caution for its own
sake: every number in `SOTA-BASELINE.md` was read from a build without this key, so turning it on by
default would silently redefine the arm those numbers describe.

## 4. The three failure modes this design has to answer

1. **A malformed proposal.** `parseProposal` already refuses rather than repairs, and the refusal is
   typed. The extraction path must count refusals beside the calls, in the shape `rerankDegraded` and
   `truncatedCalls` established: a stage that fired on 500 turns and produced nothing must not read the
   same as one that never fired.
2. **A version change under a warm cache.** The key carries the prompt version. Two versions sharing
   entries would make an A/B of the prompt measure the cache, which is the defect
   `DESIGN-EMBEDDING-CACHE-DIMENSION-KEY.md` recorded for embedding dimensions.
3. **Atoms that lose the turn they came from.** An atom without a `turn` cannot be erased and cannot be
   cited, and an uncitable atom is a hallucination with a receipt. The projection refuses a proposal
   whose span is not a substring of its turn — that is the one check that makes "verbatim run"
   (`D1`) measurable rather than asserted.

## 5. What it is worth, and how it gets measured

`S10` is the criterion the path is aimed at, and `D1` is its guard rail:

| criterion                                                        | today                 | after the path                                                      |
| ---------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------- |
| `D1` share of atoms that are verbatim runs of their frame, ≤ 45% | **unrun** — no sender | runnable: the A3 pairs feed a prod function instead of a prompt     |
| `S10` turn window, net correct answers ≥ −5                      | **pass** at +3        | unchanged unless the arm carries atoms; the registered arm does not |
| a new criterion for atoms on `IE`                                | —                     | registered in `PREREGISTRATION-EXTRACTION.md` §2, +9 of 120         |

`IE` (150 of the 500 questions) is where it is aimed and `MR` (121) is where it is not: `IE`'s gold is a fact stated in one turn, so
printing the fact rather than the turn is strictly less text for the same answer. `MR`'s gold is a
count over items across sessions, and §16.3 measured that route as insensitive to term weighting and
`PREREGISTRATION-MULTI-STEP.md` measured it as insensitive to a second look (−1.65, p = 0.23). A
mechanism that prints facts is the third thing to try there, and it is registered on `IE` first
because `IE` is where a fact is the answer.

## 6. What this document does not decide

- Whether atoms replace turns on **every** route. The registration prices `IE` alone.
- The extraction model. `propose` is injected; the arm passes whatever the dispatch passes.
- Whether the cache belongs in `Storage`. It is a `Map`-backed memo behind an interface in this design,
  so a deployment can put it wherever its embeddings already live.

## 7. The order of work

1. `atom.ts` + `cache.ts` + `extraction.ts`, with the refusal and the span check (tests first). **Done.**
2. The renderer branch, behind `extraction`, with a test that asserts the **registered** prompt is
   byte-identical when the option is absent — the `promptDigest` instrument from §16.7 is the check.
   **Done, as byte equality against a memory assembled without the option and against one whose
   proposer throws**; the digest instrument is for two dispatched arms, and this is cheaper and stricter
   for the same claim.
3. The erasure surface, with `C7`/`C8` re-read at `0`. **Done**: the memo is `removed.atoms`, counted
   apart from `removed.turns`, and `held` reads `0` after `forget`.
4. Dispatch the registration. Until step 4, ledger row **38** is the path (`product`, gated) and `D1`
   stays `unrun`, and neither is allowed to be reported as anything else.

## 8. Where the shipped code differs from this design

Three differences, each a measurement rather than a preference.

1. **The call is at render, not at ingest.** §2 said ingest, on the argument that extraction moves cost
   from read time to write time. It does — and at ingest it also pays for every turn in the haystack, of
   which the registered arm prints about forty. Atoms are a function of `(text, prompt version)`, so the
   two placements produce identical atoms; the lazy one produces them for a tenth of the bill. The memo
   survives across questions, so a repeated sentence is still paid for once.
2. **The prompt is `triage-proposer/v4`, unchanged.** A new prompt for extraction would need its own
   fidelity dataset before `D1` could be read on it. Reusing the proposer means `D1`'s existing 20-pair
   dataset (and its 44.1% reading, `MEASURE-DISTILLATION.md`) is a reading about the atoms the product
   prints. The four gates come with it: content grounding, the rule re-check, `retention: 'never'` and the
   span bounds — which is why `assembleMemory({ extraction: { llm } })` is the arm to use and
   `{ propose }` is the escape hatch for a deployment with its own.
3. **The memo is keyed by wording, not by turn identity.** §3 said `(turnId, promptVersion)`. Wording is
   the key erasure already uses on every other surface (`Corpus.forget`, `SearchIndex.forget`,
   `EmbeddingMemo.forget`), it makes two identical turns cost one call, and it needs no identity the
   boundary never sees. The version stays part of the entry, so a prompt change **refuses** rather than
   misses — `drifted` is counted.

## 9. The arm, and why it is a pairing rather than two dispatches

Step 4 in §7 is now buildable rather than merely written down, and the shape it took is worth recording
because the registration asked for something the harness could not yet build.

`PREREGISTRATION-EXTRACTION.md` §2 wrote its control as "the registered arm dispatched at the same
commit". On this corpus that is a **second run**, and the between-run drift is 1.7-2.1pp — 8.5 to 10.5
questions on 500, against a bar of nine. A bar smaller than the noise of its own control is not a bar,
which is the sentence `arm-pairing.ts` opens with and the reason eight pairings already exist.

So the treatment is `CORTEX_MEMORY_AB=extraction`: one job, one corpus, one key between the sides. Four
decisions in that wiring are load-bearing rather than tidy:

1. **The switch cannot be set separately.** `benchmark-cortex-memory.yml` derives
   `CORTEX_MEMORY_EXTRACTION` from the pairing name (`atoms` when it is `extraction`, `none` otherwise)
   instead of declaring an input of its own. The workflow sits at 24 of GitHub's 25 inputs and the suite
   forbids sitting at the ceiling, so the slot does not exist — and the derivation is stronger than a slot
   would have been: `pairingViolation`'s refusal for this key can never fire from a dispatch, because the
   feature side and the switch are one value.
2. **The pipeline is one object, outside every instance.** The memo is the whole cost argument in §2's
   pricing (one call per distinct sentence, three of four repetitions served from it), so a per-worker
   pipeline would pay four times for one corpus.
3. **The meter therefore arrives as a reader, not as an accessor.** `CortexMemory.extractionCensus()`
   exists and is the right instrument for a deployment; for this arm it is the wrong one, because summing
   it over the instances that share one pipeline multiplies the bill by the worker count — `41773546221`'s
   `census-unit` defect arriving from the other side. `runCortexMemoryArm` takes `extractionCensus` from the
   layer that built the pipeline, validates the payload field by field, recomputes `verbatimShare` from the
   two counts it was given, and publishes `AblationReport.extraction`.
4. **The artifact refuses a label it cannot back.** `assertExtractionReached` runs before the write: a
   `atoms` arm with no readable census is a wiring defect that would publish the control's accuracy under
   the treatment's name, and a `none` arm whose pipeline called or printed anything is the treatment
   running under the control's name. Both are refused, in the shape `assertIndexEmbeddingReached` uses.

`D1` is therefore read on the artifact the dispatch writes rather than by a script over a reviewed page:
`extraction.verbatimShare` is `null` when no atom was produced (a share of `0` would clear the 45% bar for
the worst possible reason) and `verbatim / atoms` otherwise. The `none` state is printed on the config line
of every run, so "ran the control" and "predates the field" are different bytes.

## 10. Where in the pipeline the substitution sits, and the run that priced the answer

§2 argued the call must be lazy "so the bill becomes proportional to what is printed". That sentence has a
premise the first implementation did not honour: **what is printed is decided by the width**, and the
substitution was applied before it.

Two things were wrong with that, and one dispatch measured both.

`48575420551` (`172d0bf8`, `CORTEX_MEMORY_AB=extraction`, `capability=IE`, `ablation_runs=4`) was the
registration's first dispatch. It died after 3h44m at question 100 of 150 in the **first of eight passes**:

| reading | value |
| --- | ---: |
| LLM calls | 48,928 |
| prompt tokens | 49.97M |
| completion tokens | 6.29M |
| balance at dispatch | 94.78 CNY |
| balance at death | 0 (`402 Insufficient Balance`) |
| registration's budget for all eight passes | 15-22 CNY |

**The bill was the haystack.** The arm asked the proposer about every turn the route admitted, before the
width chose which of them fit, so it paid for atoms for text the reader never sees — the exact waste §2's
own paragraph says the design avoids. The census that would have shown it was written only to the report a
finishing run produces, so the failure record carried the price and not the reason.

**And the treatment was not single-variable.** A substituted turn is shorter, and the width funds a *share of
the relevance mass* measured in the characters each turn contributes, so shortening every turn let the same
budget carry more of them. On the 120-turn fixture in `assemble-extraction.test.ts` the control prints 39
turns and the arm that substituted first printed **all 120**: the arm moved the evidence set and its
rendering at once, and no delta from it could have been attributed to either.

The substitution therefore moved **after** the width, over `AssembledPrompt.carried` — the turns the prompt
actually prints — and the prompt is assembled a second time over exactly those identities:

- the printed set is the control's **by construction**, because the second builder is handed the identities
  the first one chose rather than re-deriving them from shorter text;
- the bill is the prompt, because the proposer is asked about `carried` and nothing else;
- the second assembly cannot add evidence, because its only candidates are the turns already chosen.

What this does **not** change is a byte of the control arm: with no pipeline the first assembly is the one
used, which is the property `assemble-extraction.test.ts` asserts against the published prompt.

Two supporting changes came with it, both measured by the same failure:

1. **The render is concurrent, and its output is not.** `ExtractionPipeline.render` awaited one proposer call
   at a time, so a question that prints a hundred turns paid a hundred round trips end to end. Batches of
   `concurrency` (default 8) are dispatched together and the atoms are re-attached **by the sentence they came
   from**, never by arrival order — a version that pushed as replies landed would have made the prompt's
   evidence order a function of network timing, and every reading it produced would be about a different
   prompt. The same wording appearing twice in one prompt is answered once, because concurrency would
   otherwise have both copies in flight before either wrote a memo entry.
2. **A run that dies reports what the proposer cost.** `AblationReport.extraction` was only ever written on
   the success path; `PartialAblation.extraction` now carries the same reading, attached by the arm at the
   throw (the runner is generic over systems and cannot know one system's optional stage). Without it, the
   next failure of this shape is again a bill with no explanation.

The cost model the registration quotes is unchanged as a number and now has a mechanism behind it: at
`maxPromptChars` 48,000 and a 400-character turn cap, a question prints on the order of 72-120 turns, so the
proposer bill is a function of the prompt rather than of the haystack — which is what the 15-22 CNY band
assumed and what 94.78 CNY disproved.

## 11. What the first reading says, and what this design still owes

`PREREGISTRATION-EXTRACTION.md` §6 has the numbers; the design consequence belongs here. On the
registration's own dispatch the mechanism **halved the prompt and lost 22.5 questions** of `IE`
accuracy (95.00% → 80.00%, exact McNemar p = 1.1e-4). The bar that was written to catch a bad
extraction -- `D1`, verbatim share ≤ 45% -- read **7.1%** and passed.

So the guard and the failure were orthogonal, and the reason is in the census: **0.79 atoms per turn**.
The proposer is `triage-proposer/v4`, an *admission* prompt. Admission asks what is worth remembering;
a renderer has to ask what is *there*. Between those two questions sits everything an `IE` question
asks for -- the store a coupon was redeemed at, the day a sister visited, the brand in a preference --
and the second question is the one this design never asked.

Three things follow, and none of them is a parameter change:

1. **Extraction is not the axis; coverage is.** A renderer that prints atoms *and* the turn they came
   from is a different mechanism with a different bill, and it is the cheapest test of whether the loss
   is the rewrite or the reduction.
2. **The guard has to measure entities, not verbatim runs.** An atom that paraphrases is maximally far
   from a slice and can still be wrong, which is exactly what 7.1% beside −22.5 questions says. Entity
   retention -- of the named entities in a turn, how many survive into its atoms -- is the quantity, and
   it is a `MEASURE-` registration rather than a number invented after the result.
3. **The composition root does not offer this.** §4 of the registration obliges the option's removal from
   `assembleMemory`, and §12 records the execution. This paragraph said "the manual has never mentioned it" and
   that was **wrong**: `USER-MANUAL.md` §6.1.3 carried a compiling example of `assembleMemory({ extraction })`
   with a census readout beside it, which is how a customer would have found the path. §12's withdrawal is what
   made the sentence true, and the correction is recorded here rather than overwritten, because a document that
   quietly edits a false claim cannot be used to date the change.

What survives unchanged is everything in §3 and §10: the substitution sits after the width, the bill is
the prompt, the render is concurrent with a deterministic order, and a dead run still reports what the
proposer cost. Those were the defects that cost 94.78 CNY, and the run that produced this reading spent
**5.90 CNY in 16 minutes** -- 16x cheaper and 14x faster than the failure that found them.

## 12. Withdrawal: what the product no longer offers, and what the code still holds

`PREREGISTRATION-EXTRACTION.md` §6 read the registration at **80.00% against a 95.00% control** (−22.5
questions of `IE`, exact McNemar p = 1.1e-4) while halving the bill. §4 of that registration obliged the
option's **removal** rather than its defaulting, and this is the change that executes it:

- `assembleMemory` has no `extraction` key. `AssembleExtraction`, `resolveExtraction` and
  `Installation.extraction` are gone with it, and so is the `atoms` argument the `full` profile was passing to
  the disclosure boundary -- a boundary that erases atoms is meaningful only for a memory that holds them.
- `CortexMemory` still takes a pipeline. It is the seam a **dispatch** constructs, it is not offered by any
  profile, and `tools/product-capability-ledger.mjs` records the mechanism's two rows as `product-blocked`
  rather than as debt: what would move them is a new registration, not a caller.
- The mechanism's two load-bearing guards moved with the seam, one layer down and one file over, into
  `memory-extraction.test.ts`: *the reach is the prompt, not the route*, and *the evidence set is still*. They
  are properties of `memory.ts`'s ordering rather than of the composition root, and testing them at the class is
  more precise than testing them at a convenience that obtains the class.

What this does **not** withdraw is the machinery the next attempt needs: the census (calls, failures by kind,
atoms, verbatim share, refusals, the memo, and now entity retention), the concurrency with a deterministic
order, the prompt-is-the-bill ordering, and the erasure surface. Those cost 94.78 CNY to learn and they are
the reason the dispatch that refuted the mechanism cost 5.90 CNY in sixteen minutes.

The lesson §11 states is the design consequence and it is unchanged by this section: **the axis is coverage,
not reduction.** A renderer that prints the turn *and* its atoms, or one whose prompt asks for every fact
rather than for the memorable ones, is a new mechanism with a new bill, and it needs a new registration with
new bars before it needs a caller.

And the instrument the withdrawal shipped has now been read, on the same population: **entity retention 35.6%**
(9,259 of 26,018 names kept) beside **−12.17 points** of `IE` accuracy, with `D1` at 7.0% and passing. That is the
sentence this design has been trying to say since §11 in one number -- the atoms are not slices, they are
paraphrases that keep the verb and drop the name -- and it is why the next variant has to be a prompt that answers
*what is there* rather than a threshold on the old one. `MEASURE-ENTITY-RETENTION.md` §4 has the table;
`PREREGISTRATION-EXTRACTION.md` §7 has the replication.

## 13. The coverage variant, and why the renderer is not where this problem lives

§12 closed the product offer and left one hypothesis open in the only place a hypothesis can be left: a prompt
that answers *what is there* instead of *what is worth remembering*. It was built, registered and dispatched --
`COVERAGE_TEMPLATE` in `cortex-core`, `extraction-proposer/v1`, the same schema and the same four gates, with
`PREREGISTRATION-EXTRACTION-V2.md` fixing its bars before the run.

**It lost, and it lost the same way.** `48738429745`: 80.50% against 94.33% (−13.83 points, 26 sold, 3 bought,
p = 1.5e-5), entity retention 0.3562 against the admission prompt's 0.3558, `D1` 17.99% against 7.0%.

Three things that run established, in the order they matter:

1. **The question is not the defect.** A prompt that names names, numbers, dates and amounts explicitly keeps the
   same share of them as one whose fourth rule already said *keep numbers and names exactly as written*. Retention
   is not the axis of the loss; `MEASURE-ENTITY-RETENTION.md` §6 is where that is recorded.
2. **The shape is.** 0.99 atoms per turn against 400-character turns, twice in a row, under two different
   instructions -- the model answers a request to enumerate with a condensation. The rendering this design wants
   needs a call shape that forces enumeration (a schema with a minimum, one call per clause, or a summariser over
   a window rather than a statement list per turn), and that is a different mechanism from the one this file
   designed. It is not attempted here.
3. **The bill is not the reader's.** The reader's prompt halved (2,549 tokens per question against 5,151) and the
   deployment's bill is 2.7× the control's, because the proposer's 3.1M prompt tokens ride on top and evidence
   that differs per question loses the 96% prefix-cache rate the control side enjoys. A renderer that rewrites is
   a write-time cost, and this design's §2 argument -- that extraction moves cost from read time to write time --
   was right about the movement and wrong about the direction of the total.

What this leaves standing is the machinery §12 listed, plus one thing it did not have: **a template seam**. The
difference between the two attempts is now one value (`COVERAGE_TEMPLATE` vs `TRIAGE_TEMPLATE`), its version travels
onto every proposal and into the artifact's census, and `assertExtractionReached` refuses a run whose label and
whose prompt disagree. Any third attempt -- including the turn-plus-atoms variant §12 mentions -- can be priced
against two readings instead of a guess, and neither of these two registrations' bars may be reused.

`PREREGISTRATION-EXTRACTION-V3.md` registers that third mechanism (`atoms-alongside`): the body kept and the
coverage atoms printed after it behind a `Facts:` label, with its own bars and decision rule.
