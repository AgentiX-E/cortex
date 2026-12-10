# The ledger's denominator: 33 rows against 99 modules

What `tools/product-capability-ledger.mjs` counted, what it did not, and the three mechanisms the
count was hiding.

**Status:** closed. Two rows added for mechanisms that were shipped and unnamed, one row added that
derives `blocked` and is the finding, and the tool now prints the number that bounds its own claim.

## 1. The sentence that was true and unbounded

The generated ledger ends its summary with a fraction:

> Product completeness by this measure: **24/33** capabilities are reachable by a customer.

Every number in it is derived, and `--check` fails when the code and the record disagree, so the
fraction is not a guess. It is also **not about the tree**. The numerator and the denominator are the
same list — rows somebody wrote — so the fraction cannot move when the tree grows a mechanism that
nobody declared. A product could ship twenty new capabilities in a round and this sentence would go on
saying 24/33.

That is not a hypothetical. `packages/cortex-memory/src/reader-search.ts` is a mechanism with:

| fact                                                    | where                                                                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| a public option on the composition root                 | `assemble.ts`, `readonly readerSearch?: ReaderSearchOptions`                                                    |
| a resolved field and a per-question census in the class | `memory.ts`, `#secondLookOptions`, `readerSearchCensus()`                                                       |
| two barrels exporting its pure functions                | `index.ts`, and `memory.ts` importing four of them                                                              |
| a pre-registration and a decided reading                | `PREREGISTRATION-MULTI-STEP.md`, run `45989342121`, **−1.65 points at p = 0.2266** on 121 paired `MR` questions |
| a row in this ledger                                    | **none**                                                                                                        |

The ledger's own boundary check did not see it either, and the reason is exact: the boundary is the set
of product exports whose callers are _only_ the instrument, computed from `callerCount > 0`. A
mechanism called by the product, with no row, is invisible to both halves.

## 2. What the census does

`moduleCensus` walks the same reference graph the ledger already walks and answers a different
question: **which product modules does the entry reach that no row names?** The denominator is not the
rows. It is the modules a symbol the walk found reachable is declared in.

Three exclusions, each with a reason that is not "it was convenient":

- **loaded but unreachable is out.** An import makes a file load and leaves its symbols unreachable
  until something names them. A module nothing names is not a capability the product offers, so
  counting it would fill the denominator with code no question reaches.
- **the two composition roots are out.** `memory.ts` and `assemble.ts` are the surface: a customer
  starts there and what they get is the class and the constructor. Listing them at the head of a
  seventy-line list is noise.
- **test files need no rule here.** `tools/export-census.mjs` drops `src/__tests__/` before the index
  exists, so a symbol declared in a test is not a name this loop can meet. The first version of this
  change had a `__tests__` filter anyway, and the mutation that deleted it left every test green —
  which is what a branch no test can enter looks like from the outside. The filter is gone and the test
  pins the property instead.

The first version of this change also got the exclusion wrong in the direction that always hides: it
excluded **every** entry, and there are seven. Five of them — `opfs.ts`, `idb.ts`, `sqlite.ts`,
`pg.ts`, and the `cortex-ai/agent` barrel — are `exports` subpaths whose files _declare_ what an
installer imports, so they are mechanisms that happen to be entry points. Excluding them made the line
read `20 named by a row` against a ledger with 24 product rows; the four storage rows were naming
modules the denominator had thrown away. The fraction stayed plausible and the numerator was wrong,
which is the failure mode of every denominator bug.

The result, on the tree as it stands:

```
module census: 99 reached, 28 named by a row, 71 named by none (reported, not gated)
```

**Reported, never gated.** `math/kahan.ts` is reached and no row names it, and that is a true statement
about a two-function module rather than a defect to edit away by writing a row that says "compensated
summation". A gate over module names cannot tell a helper from a mechanism. What the number buys is
smaller and worth having: the sentence above now says what it does not cover, and a round that adds a
module without a row moves a number people already read.

## 3. The three rows it found

|   # | capability                                                         | state             | why it existed unwritten                                                     |
| --: | ------------------------------------------------------------------ | ----------------- | ---------------------------------------------------------------------------- |
|  34 | the second look: one query written after the first pass has ranked | `product (gated)` | shipped behind `readerSearch`, measured, decided closed, declared nowhere    |
|  35 | a decline that contradicts its own list                            | `product (gated)` | behind `reviewPass: 'recover'`, carrying criterion `R1` at −1 of a bar of +1 |
|  37 | the extraction proposer: atoms from a frame rather than sentences  | **`blocked`**     | exported from `cortex-core`'s barrel and called by nothing                   |

Row 34 and row 35 are corrections: both are product capabilities with a reading, and the ledger named
neither. Row 35 is the worse of the two, because `R1` is an acceptance criterion — the matrix has been
scoring a mechanism the ledger could not see, and the ledger is the instrument that answers "can a
customer install this?".

## 4. Row 37 is the finding

`packages/cortex-core/src/triage/proposer.ts` exports `buildProposerPrompt`, `PROPOSER_PROMPT_VERSION`
and the cap constants. The only importers in the tree are its own test file and
`packages/cortex-core/src/index.ts`:

```
packages/cortex-core/src/triage/__tests__/proposer.test.ts:46
packages/cortex-core/src/index.ts:285
```

Nothing in `src/` calls it. Nothing in `tools/` calls it. The harness does not call it. So the
distillation path that `D1` measures — _share of atoms that are verbatim runs of their frame_, on "A3
round 2, 20 pairs, prompt v4" — is a prompt builder **with no sender**.

Two consequences, and the second one matters more than the first:

1. `D1` cannot be run as registered. An A3 run would measure the fidelity of a prompt nothing sends,
   which is why the row is `blocked` and not `unrun`.
2. The product has no extraction at all. It prints turns, and the `S10` row's own competitor recipe is
   where that cost is written down: _a system can beat a verbatim window by choosing what text it
   prints, and the cheapest version of that choice is a window inside a turn rather than an extraction
   call per turn._ The window-inside-a-turn half shipped (`excerpt.ts`, row 4). The other half is this
   module, and it has no caller in the product.

Recorded as debt rather than repaired here: wiring a proposer into `assembleMemory` is a mechanism
change with its own pre-registration, and this round's subject is the count.

## 5. What is still unnamed, and the rule for promoting one

The 71 are listed in the generated document. Most are helpers (`math/*`, `interfaces/*`, `types.ts`,
`browser/rpc.ts`). The ones that are mechanisms rather than helpers are a to-do list with a shape:

| module                               | criterion it already answers                      | row today                                       |
| ------------------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| `prompt.ts`                          | the prompt every published number is read from    | none — the room and the window are rows 3 and 4 |
| `resolution.ts`                      | §15's _print the same events in fewer characters_ | none                                            |
| `sessionize.ts`                      | the session unit `MR` is scored in                | none                                            |
| `relevance.ts`, `relevance-order.ts` | `S11` (`relevanceSignal: none`)                   | none                                            |
| `supersede.ts`, `conflict.ts`        | `T1`-`T4`, `S12`                                  | partial (row 19)                                |
| `feedback/*`                         | `S19`, the adoption loop                          | none                                            |

The rule that decides promotion, written now so a later round does not relitigate it per module: **a
module needs a row when its behaviour changes what the reader is shown or what the caller must
supply.** `kahan.ts` does neither. `sessionize.ts` decides which session `MR` counts, so it does.

## 6. What this round cost, and what it changed

Zero dispatches, zero tokens. The ledger went from `33 rows / 24 product / 0 blocked` to `37 rows / 27
product / 1 blocked`, and the one blocked row is a capability the record previously implied existed.

The claim the tool prints is now bounded:

```
capability ledger: 37 rows -- 27 product (9 gated), 1 blocked, 9 instrument, 0 gap; boundary 64 exports
instrument reach: 2 every-question, 6 never, 1 conditional (0 active in the registered arm, 1 waiting for a knob)
module census: 99 reached, 28 named by a row, 71 named by none (reported, not gated)
the record and the code agree
```

`the record and the code agree` is still the line that matters, and it now means something narrower and
truer than it did last round.

## 8. Closed one round later: the row this audit filed as `blocked` is `product`

The audit's §4 named three rows. Two were bookkeeping; the third was a **missing pipeline**, and the
round after this one built it:

| row                                           | then                                | now                                                         |
| --------------------------------------------- | ----------------------------------- | ----------------------------------------------------------- |
| 34, the second look                           | `product (gated)`                   | unchanged                                                   |
| 35, the decline that contradicts its own list | `product (gated)`                   | unchanged                                                   |
| 37, the extraction proposer                   | **`blocked`** — exported, no caller | **`product (gated)`** on `options.extraction === undefined` |
| 38, the extraction path                       | did not exist                       | `product (gated)`, `prepareExtraction`                      |

The chain is `assembleMemory({ extraction: { llm } })` → `TriageProposer` → `ExtractionPipeline` →
the renderer, so `D1` now measures atoms a reader was shown rather than atoms a test built. The ledger
reads **38 rows, 29 product (11 gated), 0 blocked** — the first round in which the blocked count is
zero — and the module census reads 102 reached / 29 named / 73 named by none.

What the census could not see, and why the row's symbol changed: `buildProposerPrompt` is called
**inside** `proposer.ts` by `TriageProposer.propose`, and the reach walk credits the names a file
imports, not the names a file uses internally. So the row names `TriageProposer` — the unit a caller
constructs — and the helper it was written against is its internals. That is a row changed toward the
code, which is the direction this ledger requires; the alternative was a row that stays `blocked` while
the capability ships.
