# The extraction path: what the product would have to do, and what it must not break

`buildProposerPrompt` is exported from `cortex-core` and called by nothing.
`AUDIT-LEDGER-COMPLETENESS.md` §4 records that; this document is the design that would end it.

**Status:** design. No code, no reading. The registration is `PREREGISTRATION-EXTRACTION.md`, and it
is blocked on the option it names.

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

| | today | with the path |
| --- | --- | --- |
| what the reader sees | turns, cut to a window | atoms, each citing the turn and span it came from |
| when the model is called | once per question | once per turn, **at ingest**, memoised by `(turn, prompt version)` |
| what a question costs | the prompt | the prompt — the extraction calls are not on it |
| what erasure has to reach | eight surfaces | the atoms, which are a ninth |

The bill is the point. Extraction moves cost from **read time to write time**, and a question asked
twice pays for the turns' atoms once. That is what a 6.8K-token, 94.4% competitor is doing, and it is
the only shape in which this product can bill less per question while printing better text.

The invariant it must not break is `C7`/`C8` — verifiable erasure, both at `0`. An atom is derived from
a turn, so erasing the turn must drop the atom, its bytes, and the memo entry that would regenerate it.
`EmbeddingMemo` already solved this shape for embeddings (`forget`, `held`, and a census that counts
what the store actually returned); the extraction cache is the same pattern with a different key, and
`ErasureCensus` grows a surface only if `held()` can still report `0` after `forget()`.

## 3. Where it lives

| layer | module | what it owns |
| --- | --- | --- |
| `cortex-core` | `src/triage/proposer.ts` (exists) | the prompt, the version, the caps, the redaction vocabulary |
| `cortex-core` | `src/extraction/atom.ts` (new) | `Atom` — the derived text, its turn, its span, its kind — and the projection from a `ProposedFact` |
| `cortex-core` | `src/extraction/cache.ts` (new) | the memo: `(turnId, promptVersion)` → atoms, `forget`, `held`, `stats`, refusal on version drift |
| `cortex-ai` | `src/llm.ts` (exists) | the one call; no new provider surface |
| `cortex-memory` | `src/extraction.ts` (new) | `prepareExtraction({ propose, store, promptVersion })`, the batching, the failure policy |
| `cortex-memory` | `src/prompt.ts` (exists) | a renderer that prints atoms when the arm carries them, turns when it does not |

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

| criterion | today | after the path |
| --- | --- | --- |
| `D1` share of atoms that are verbatim runs of their frame, ≤ 45% | **unrun** — no sender | runnable: the A3 pairs feed a prod function instead of a prompt |
| `S10` turn window, net correct answers ≥ −5 | **pass** at +3 | unchanged unless the arm carries atoms; the registered arm does not |
| a new criterion for atoms on `IE` | — | registered in `PREREGISTRATION-EXTRACTION.md` §2, +9 of 120 |

`IE` (120 of the 500 questions) is where it is aimed and `MR` (121) is where it is not: `IE`'s gold is a fact stated in one turn, so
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

1. `atom.ts` + `cache.ts` + `extraction.ts`, with the refusal and the span check (tests first).
2. The renderer branch, behind `extraction`, with a test that asserts the **registered** prompt is
   byte-identical when the option is absent — the `promptDigest` instrument from §16.7 is the check.
3. The erasure surface, with `C7`/`C8` re-read at `0`.
4. Dispatch the registration. Until step 4, ledger row 37 stays `blocked` and `D1` stays `unrun`, and
   neither is allowed to be reported as anything else.
