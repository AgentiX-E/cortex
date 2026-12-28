# The acceptance matrix

Every criterion this project claims, what it is measured on, what a competitor reports on the same axis, and
what happens when it is missed. The rows come from `packages/cortex-eval/src/acceptance.ts`: `node
tools/acceptance-check.mjs` evaluates every criterion and prints this matrix, and the table below is that
output. The tool prints rather than writes — so the copy is a copy, and the round that added `S19` corrected
this sentence instead of repeating it. The values carrying a reading marker — an HTML comment naming a criterion id, written
`reading:<id>` — are recomputed by `node tools/docs-crosscheck.mjs` on every check, so a document cannot
quote a value the code does not produce.

## 1. Why this file exists

Before it, acceptance criteria lived in eight `PREREG-*.md` files and four measurement reports, written as
prose. That arrangement fails twice, and both failures are silent:

- **A number drifts from the code that produced it.** Nothing reads the document, so nothing notices.
- **A criterion with no current value cannot fail.** "Multi-session should reach 85%" is a wish until
  something compares 69.6% against 85% and decides.

So a criterion is a record with six fields that each do work:

| Field                               | What it prevents                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| `metric` + `dataset`                | a number whose measurement is not stated, which is a number nobody can reproduce        |
| `comparator` + `threshold` + `unit` | a gap written as a ratio, so 28 points reads as 0.28                                    |
| `source`                            | a value typed into the table, which would be a second copy of a measurement             |
| `kind` (`gate` / `aim`)             | a build that can never be green, or a project that cannot block a regression            |
| `onMiss`                            | a threshold that is decoration, because nothing was decided in advance about missing it |
| `competitors` + `grade`             | a comparison with a number that was measured differently                                |

## 2. Three statuses, and the two axes that decide whether a miss blocks

```
pass     the value was computed and met the threshold
fail     the value was computed and missed it
unrun    no value could be computed — reported, never counted as a pass
```

`fail` is split by `kind`:

- **`gate`** — a number already reached. Falling below it is a regression and **exits 1**.
- **`aim`** — a number not yet reached. Missing it is the work; it is printed and does not block, because a
  build that cannot be green while the project is honest teaches people to delete rows.
- **`accepted`** — a known miss the project decided not to fix, with the reason in `onMiss`. Printed as
  `accept`, never blocking, never deleted. There are two. `R1` is the abstention-recovery pass that measured
  net **−1**. `S11` is the unranked bare construction, **39.6%** against 88.0%: its on-miss delivery change
  landed in round 166 -- the Quick Start passes `index` -- so the row now prices the conformance profile the
  manual labels with that number rather than staying an open aim.

## 3. The matrix

| id  | current                   | threshold | status | capability                             | measured on                                                 |
| --- | ------------------------- | --------- | ------ | -------------------------------------- | ----------------------------------------------------------- |
| G1  | <!-- reading:G1 -->75.0%  | ≥ 70.0%   | pass   | relation-preserving split              | the 20 pairs the reviewer judged                            |
| G2  | <!-- reading:G2 -->5      | = 5       | pass   | relation-preserving split              | the same 20 pairs                                           |
| G3  | <!-- reading:G3 -->40.6%  | ≥ 30.0%   | pass   | relation-preserving split              | `g00`, grouped against self-contained                       |
| K0  | <!-- reading:K0 -->100.0% | = 100.0%  | pass   | assumption ledger                      | controlled contradiction set, 17 cases, `gated`             |
| K1  | <!-- reading:K1 -->64.7pp | ≥ 40.0pp  | pass   | assumption ledger                      | controlled set, `gated − flat`                              |
| K2  | <!-- reading:K2 -->58.8%  | ≤ 65.0%   | pass   | assumption ledger                      | controlled set, `−persistence`                              |
| K3  | <!-- reading:K3 -->0      | = 0       | pass   | assumption ledger                      | controlled set, `gated`                                     |
| V1  | <!-- reading:V1 -->0.0pp  | ≥ 0.0pp   | pass   | memory pollution                       | controlled set, `flat` minus `no-memory`                    |
| T1  | <!-- reading:T1 -->88.2%  | ≤ 90.0%   | pass   | settled fact versus plan               | controlled set, `−temporality`                              |
| T2  | <!-- reading:T2 -->94.1%  | ≤ 95.0%   | pass   | settled fact versus plan               | controlled set, `−immutability`                             |
| T3  | <!-- reading:T3 -->94.1%  | ≤ 95.0%   | pass   | settled fact versus plan               | controlled set, `−fulfil`                                   |
| T4  | <!-- reading:T4 -->100.0% | = 100.0%  | pass   | settled fact versus plan               | controlled set, `−lapse`                                    |
| D1  | <!-- reading:D1 -->7.1%   | ≤ 45.0%   | pass   | extraction fidelity                    | LongMemEval-S `IE`, 150 questions × 4, dispatch `48704774588` |
| R1  | <!-- reading:R1 -->-1     | ≥ 1       | accept | abstention recovery                    | LongMemEval-S, 500 questions                                |
| S1  | <!-- reading:S1 -->94.5%  | ≥ 91.0%   | pass   | end-to-end memory, `cortex-memory` arm | LongMemEval-S, 500 questions, `benchmark-cortex-memory.yml` |
| S2  | <!-- reading:S2 -->97.9%  | ≥ 85.0%   | pass   | knowledge update                       | LongMemEval-S, 72 of the 78 published                     |
| S3  | <!-- reading:S3 -->89.0%  | ≥ 85.0%   | pass   | multi-session reasoning                | LongMemEval-S, 121 of the 133 published                   |
| S4  | <!-- reading:S4 -->94.9%  | ≥ 94.0%   | pass   | temporal reasoning                     | LongMemEval-S, 127 of the 133 published                   |
| S5  | <!-- reading:S5 -->100.0% | ≥ 80.0%   | pass   | abstention                             | LongMemEval-S, 30 questions                               |
| S6  | <!-- reading:S6 -->0      | ≤ 0       | pass   | reranking                              | LongMemEval-S, 500 questions, one rerank call each          |
| S7  | <!-- reading:S7 -->0.50   | ≥ 3       | aim    | reranking                              | LongMemEval-S, 121 multi-session questions, paired; a fresh confirmation read +3.00 exactly, so the two draws average +1.75 |
| S8  | <!-- reading:S8 -->-3.75  | ≥ 9       | aim    | multi-session reasoning                | LongMemEval-S, 121 multi-session questions, four repetitions per side, differenced against a control dispatched at a different room and corrected by the reference arm's own drift between the two runs |
| S9  | <!-- reading:S9 -->3.25   | ≥ -15     | pass   | self-index retrieval                   | LongMemEval-S, 500 questions, two dispatches paired         |
| S15 | <!-- reading:S15 -->91.6% | ≥ 91.0%  | pass   | the prompt room, every route cut       | LongMemEval-S, 500 questions, `maxPromptCharsByRoute` at 24,000 on all six routes, paired against the registered arm at the same room table (one field moved, four repetitions each) |
| S16 | <!-- reading:S16 -->-1   | ≥ -5      | pass   | the prompt room, one route kept wide   | LongMemEval-S, 500 questions, `multi-session` 48,460 and the other five 24,000, paired against `S9`, **and** a bill ≤ 85% of 9,201 |
| S17 | <!-- reading:S17 -->1.75   | ≥ +5      | aim    | query expansion on the product’s ranking | LongMemEval-S, the `MR` cell, 121 questions, `queryExpansion: llm` as the one departure from the registered table, paired against a control dispatched at the same sha, **and** a bill ≤ 1.15× that control’s, **and** `selfIndex.queries > selfIndex.indexes` |
| S19 | <!-- reading:S19 -->7 | ≥ 5 | pass | single-session preference | LongMemEval-S `IE`, the 30 questions whose gold states a preference, run 45297492685 paired by question against the archived `S16` on the same 150, same reader, same judge, the evidence byte-identical on 26 of the 30 |
| S10 | <!-- reading:S10 -->3      | ≥ -5      | pass   | turn window                            | LongMemEval-S, 500 questions, two dispatches paired, same cap |
| S11 | <!-- reading:S11 -->39.6%   | ≥ 88.0%   | accept | end-to-end memory, no ranking configured | LongMemEval-S, 500 questions, `relevanceSignal: none`, the arm default |
| S12 | <!-- reading:S12 -->-2    | ≥ -5      | pass   | semantic layer, paired                 | LongMemEval-S, 500 corpora asked twice over one store, four repetitions, carry on against off, paired on the second window |
| S13 | <!-- reading:S13 -->27    | ≥ 1       | pass   | semantic layer, reach                  | the `semanticCarry: true` arm of S12, prompts whose window still carried the authorised record, summed over every worker instance |
| S14 | <!-- reading:S14 -->91.3% | ≥ 88.0%   | pass   | index channel, no vector channel       | LongMemEval-S, 500 questions, `CORTEX_MEMORY_INDEX_EMBEDDING=none` and the `bm25` weighting a lexical-only index defaults to (run `51709656128`), the same reader, judge and prompt as S1 and S9 |
| C1  | <!-- reading:C1 -->5947   | ≤ 6,000   | pass   | cost                                   | LongMemEval-S, 500 questions, prompt tokens per question, feature side of `51833999963` |
| B1  | <!-- reading:B1 -->0      | = 0       | pass   | browser persistence                    | committed Chromium reading, 24 checks over 2,000 rows        |
| B2  | <!-- reading:B2 -->0      | = 0       | pass   | browser persistence                    | committed Firefox reading, the same suite                    |
| B3  | <!-- reading:B3 -->0      | = 0       | pass   | browser composition                    | committed corpus reading, 11 checks: the `full` profile over OPFS, across a restart, prompt digest against `node:sqlite` |
| B4  | <!-- reading:B4 -->0      | = 0       | pass   | browser distribution                   | committed manual-example reading, 6 checks: the §6.8 example from `docs/USER-MANUAL.md` compiled against installed tarballs, OPFS twice in Chromium, prompt digest against Node |
| C2  | <!-- reading:C2 -->48.7%  | ≤ 70.0%   | pass   | cost                                   | LongMemEval-S, paired, median evidence tokens per question   |
| C3  | <!-- reading:C3 -->— | ≤ 100.0%   | unrun  | cost                                   | LongMemEval-S, billed prompt tokens per question at the reduced budget, as a fraction of the registered configuration; a cache hit is charged at 2% of a miss, and at the price list the arm actually runs against the same pair reads 102.6% |
| C4  | <!-- reading:C4 -->0      | = 0       | pass   | cost                                   | every full-500 arm read, against the registered configuration |
| C5  | <!-- reading:C5 -->1      | = 1        | pass   | embedding cost                         | synthetic 4-turn corpus, 3 questions: texts the second question embeds |
| C6  | <!-- reading:C6 -->1      | = 1        | pass   | embedding cost                         | the same three questions, prompts compared byte for byte across the store and `reuse: false` |
| C7  | <!-- reading:C7 -->0      | = 0        | pass   | verifiable erasure                      | synthetic 2 sentences + 1 survivor, 8 surfaces, 3 stores, 1 vector cache: occurrences of an erased sentence anywhere, including the transcript, the cache key list and the cache entries |
| C8  | <!-- reading:C8 -->0      | = 0        | pass   | verifiable erasure                      | the same session: private evidence, shared evidence, the export, the release log |
| M1  | <!-- reading:M1 -->4.3pp  | ≥ 3.0pp   | pass   | reader strength                        | LongMemEval-S, 500 questions, two readers, prompt bytes held |
| P1  | <!-- reading:P1 -->2      | ≥ 2        | pass   | provider portability (contract-level)  | two LLM providers executing the 12-probe classifier and one-way guard replay |
| P2  | <!-- reading:P2 -->0      | = 0       | pass   | reader portability guard               | the 12-probe set on deepseek-chat and glm-4.6, 5 repeats each |
| F1  | <!-- reading:F1 -->38     | ≥ 38      | pass   | input format coverage                  | the `cortex-io` built-in adapter table, distinct formats resolved at runtime |
| U1  | <!-- reading:U1 -->11     | ≥ 11      | pass   | portal coverage                        | the `cortex-playground` server on an ephemeral port, documented GET pages answering 200 |

`S1`, `S9` and `S11` are one product measured with three answers to one question -- who builds the ranking --
and they differ in nothing else: same dataset, same reader, same judge, same prompt, same repetitions.

| row | `relevanceSignal` | who ranks | reading |
| --- | --- | --- | --- |
| `S11` | `none`, the arm **default** | nobody: the budget spends the arrival-order prefix | **39.6%** (run `51813616563`) |
| `S9`  | `self-index` | the product -- `SearchIndex`, 560 lines: postings, optional vector channel, RRF, optional rerank | `unrun` (a 200 x 2 screening pair reads **-1.50 questions, p = 1.0**) |
| `S1`  | `retrieval-anchored` | the harness -- `cortex-eval`'s relevance index | **91.1%**, gate |

Read together they price the ranking itself. `S1` answers "what does the product score when the instrument
supplies a ranking", which is not the same question as "what does a caller get", because a caller supplies
nothing: `none` is what `CortexMemory` does when neither `relevanceFor` nor `index` is configured, and it was the
one arm with no row. `S9` is the third answer -- a caller who wants the product to rank its own evidence -- and
its -1.50 is the only measurement of the product's own stack against the harness's.

`S12` and `S13` are the same construction on the semantic layer, and the pair exists because one of them alone
would be a lie. `S12` is the paired delta -- `deltaQuestions >= -5`, the convention `S10` registered -- and the
value a one-window population predicts for it is **`0`**, because every question brings its own corpus and an
update only reaches a window that still carries the record it was authorised by. `0` satisfies `>= -5`, so on
that population the row would **pass** while saying that a mechanism which reached nothing cost nothing.
`S13` is the reach, and `S12` declares it in `requires`: when the reach is not a pass, `S12` is reported
**`void`** -- a number that exists and cannot answer the question the row asks -- rather than `pass`. That state
is printed as `void` and counted with the rows that have no usable value, because a release that shipped on it
would be shipping on a reading nobody can act on.

**Both rows were dispatched twice: once on a screening population and once on the registered one.** The
screening pair (`semantic-carry.yml`, run
[`43590434060`](https://github.com/AgentiX-E/cortex/actions/runs/43590434060)) asked 72 corpora twice over one
store at two repetitions and read `S13 = 8` — the first non-zero reach this project measured; every earlier
dispatch reported `0`, and `0` is also what a mechanism that does nothing reports, which is why the row is a
count. That run left `S12` `unrun` on purpose: a screening pair writes its delta under
`screening.deltaQuestions` and leaves `paired.deltaQuestions` absent, because a `void`-to-`pass` transition on 72
corpora at two repetitions would be a claim about 500 at four.

**The registered pair now exists** — run
[`43624717757`](https://github.com/AgentiX-E/cortex/actions/runs/43624717757), 500 corpora asked twice over one
store, four repetitions, `CORTEX_MEMORY_AB=carry`, split into **16 shards** and merged back into one population
(`population.corpora = 500`, `population.merged = { shards: 16, parts: 16 }`, 1,000 questions). `S13` reads
**`27`** prompts whose window still carried a record an absorbed update authorised, and `S12` reads
**`-1.75`** questions over the second windows — `-2` in the table above, because a four-repetition delta is a
sum of per-question means and need not be an integer. The threshold is `>= -5`, so the row **passes for the
first time**. Four absorbed updates reached twenty-seven of five hundred second windows, and the answer moved
`15` times against the control and `10` times for it (`n = 500`, McNemar on the first repetition `b = 8 / c = 8`,
`p = 1.0`): the mechanism is administered, it reaches, and at this population it neither helps nor hurts.

The reading is in `cortex-docs/evidence/longmemeval/semantic-carry.json` at `paired.deltaQuestions` —
**`paired`, not `screening`**, and the distinction is the tier the analysis script was run under. The three
screening readings (`matched` 8, 9 and 11 over the same 78 corpora) are beside it in
`AUDIT-SEMANTIC-REACH.md` §16.7; they differ because `supersede` asks an LLM which updates are authorised, so
each run absorbs a different set (`absorbed` 3, 3, 4), which is a fact about the treatment rather than noise in
the counter.


Every `S*` row and `R1` are the **`cortex-memory`** arm, measured by `benchmark-cortex-memory.yml`. The
`benchmark.yml` workflow measures a different system (the reference pipeline) and reads 43.40% end to end;
its numbers are not on this page and must not be substituted for these. `MEASURE-BASELINE-DRIFT.md` §8 is
the record of what happens when they are.

`D1` is `unrun` and that is stated rather than hidden: the distillation reading needs an A3 run with a fresh
prompt, and no such run exists. A row with no value is the honest form of "we have not measured this".

`S10` is the row for the per-turn window (`turnWindow: 'match'`), and its threshold is five questions rather
than fifteen because the mechanism spends the same characters: it cannot buy accuracy with context, only with a
better-chosen slice of it. Its control is the registered configuration at the same cap, so the pair differs in one
field and the bill is identical -- which is what makes a win here a win rather than a trade.

Two 200 x 2 screening pairs ran and this row stayed `unrun` on purpose; the registered pair has now run. It
reads **+2.50 questions, `p = 0.3771`** (b = 13, c = 19) -- the matrix cell says `3` because the formatter
rounds to whole questions, the same way `S12`'s `-1.75` is printed as `-2`.

The second screening pair (`43433744411` / `43437140082`) read **-1.00 questions, p = 0.7812**, and the same
instrument produced **+1.50 questions between two identical-prompt control runs** -- so the effect was smaller
than the redraw on that sample, and the registered instrument is the 500 x 4 pair for that reason. The first
pair found a real defect (226 of 10,381 capped-route items lost their dateline, since fixed and measured at
zero) and the second found that `P1` -- did the mechanism reach the prompt -- cannot be answered by parsing
prompt prose: 53 of 200 prompts split into a different number of chunks because an assistant's numbered list
looks like an item head. That parse is gone: the census is now a field carried through five hops, and the
registered pair's own census reads **cut 2,457 / marked 2,457** on the treatment against **cut 2,426 /
marked 0** on the control, with `questions + unreported = 378 + 122 = 500` on both -- the roster.

The registered pair (`43673528695` control / `43673618979` treatment) also carries the noise ruler the
screening pairs lacked, and it does not flatter the window. The **baseline** side is
`NaturalLanguageMemorySystem` built without a cap, so it cannot see the treatment; it moved **-2.25
questions** between the two arms (b = 7, c = 4, p = 0.5488) on an identical population and an identical
reader. The treated side moved **+2.50**. The difference in differences is **+4.75**, and the honest reading
of the row is therefore: the anchored window is **not worse than the head cut**, by a margin inside the
measured redraw of an untouched system -- which is exactly what a non-inferiority floor asks and no more.
`MEASURE-TURN-WINDOW.md` §11 holds the reading in full, including the one thing the pair cannot separate.

`S9` is the row that turns "the product can rank" from a claim into a reading. Every other `S*` row is
measured on an arm whose ranking `cortex-eval` builds **before the run** and hands to the product as a
callback, so all of them say what the harness can rank. `self-index` is the one signal where
`CortexMemory` builds the index itself (`SearchIndex`: postings, a vector channel, rank fusion, an optional
cross-encoder), and `docs/MEASURE-SELF-INDEX.md` fixes the three readings and the pre-committed decisions
before the dispatch. Its threshold is a **parity** band (−15 questions) rather than a win, because the two
mechanisms use the same vectors and which one orders better on 500 real questions is not knowable in
advance.

`C1` was added on 2026-11-07, when the October board became the first that prints context length beside
accuracy. It was `unrun` for an arithmetic reason rather than a scheduling one: `llmUsage.promptTokens` is a
four-repetition total over 500 questions **and** over the bare-decline retries, and its three defensible
divisions give 11,690 (per call), 12,105 (per question per repetition) and 48,420 (per question across all
four) — a 4.14x spread from one number. The row now reads a generated evidence file instead of carrying a
hand-typed figure: `tools/cost-ledger.py` names the division (per question, retries included, §13.293.1) and
writes `cortex-docs/evidence/longmemeval/cost.json` with the run id it came from. The reading is **12,105**,
2.02x the threshold, so the row is an `aim` and not a `gate` — 6,000 is the cheapest published competitor
point rounded up (Zep 4.4K, Mem0 6.8K) and nothing there has been reached.

Two things the reading itself settles. It is **not** a selection from the window: the arm ran under
`maxPromptChars: 48000` and 48,000 / 11,690 = 4.11 characters per token, i.e. the delivery fills its cap, so
the row currently measures a configuration constant and retrieval improving will not move it (§13.293.2).
And the cap is not a free win: §13.291 measured that adding every gold turn moved accuracy by exactly +0.00,
which is evidence that more room does not help, not evidence that less room is free. Cache hits are also not
a discount here — 18,933,570 of the 24,209,976 prompt tokens were cache hits, which changes the bill and not
the context the reader had to read.

Five rows were added on 2026-11-07, and they are of three different kinds because the page had three different
holes. `LANDSCAPE-CONTROLLED-BOARD.md` §7 is the argument; this is the record of what changed.

- **`B3` is the row `B1` and `B2` could not be.** Those price the storage *tier*, and a tier is not the
  product: both were green for rounds while `assembleMemory` had never been handed a transcript in a browser,
  because a tier that opens and moves rows and a composition that produces a prompt are two different claims
  and only the first had a suite. `B3` reads the corpus suite's reading, whose eleven checks are the three
  acceptance clauses of that round — the `full` profile assembles under OPFS, the transcript survives the
  browser closing, and the prompt bytes equal the ones `node:sqlite` produces for the same transcript. The
  third is an equality rather than a count (`summary.digestMatches`), which is why it is not a row of its own:
  a boolean has no unit, and two of the eleven checks already are that equality, so `failed: 0` cannot be true
  while the digests disagree.
- **`B1` and `B2` are the first rows with a value on the browser axis**, and they cost nothing: the readings
  (`packages/cortex-storage/test/browser/last-run.json` and its Firefox twin) were already committed and are
  already regenerated in CI. They read `summary.failed` rather than `summary.passed` because a `passed: 24`
  threshold hard-codes the suite's size, so the next person to add a check would either break a gate or edit a
  threshold — and both are indistinguishable from lowering the bar. Requirement 9 puts product maturity ahead
  of the SOTA chase, and until these rows "maturity" was the number 24/24 typed into three documents.
- **`C2` exists because a document said it did.** `PREREGISTRATION` §13.297.7 states that "the adaptive-budget
  criterion is `C2` … registered as an aim". It was not registered; `acceptance.ts` had no such row. That is
  the matrix's own failure mode one level up — not a number drifting from its code, but a *criterion* living
  only in prose, where nothing can read it. Its unit is a **fraction of our own window**, which is why it
  carries no competitor figure: 4,400 tokens is 36% of 12,105 and 0% of whatever a reader assumed, so an
  absolute external number cannot be placed in that column. The absolute figures stay on `C1`.
- **`M1` and `P1` price requirements 11 and 12**, which until now were properties the architecture was said to
  have. `M1` is the paired reader-strength gain (≥ 3.0 points, against a measured noise floor of 1.6–2.2 and an
  external +10.64); `P1` is the cross-provider loss (≤ 2.0 points).
  **`M1` left `unrun` in round 60.** It reads `cortex-docs/evidence/longmemeval/reader-ladder.json`, which
  `tools/reader-ladder.py` writes from two artifacts, and it prints **4.3pp** from `42533236864` against
  `42826272421`: 500 questions, four repetitions each, **500 of 500 prompts byte-identical**, the shipped
  `thinking=multi-session+temporal` against `thinking=disabled`, +21.75 questions net on 5 repaired and 26
  broken (exact p = 1.9e-4, resolution 13). The row carries four attestations, so a pair drawn on another
  population, at another repetition count, or with one differing prompt prints `stale` rather than a number.
  **`P1` left `unrun` on 2026-12-23 with a reading, and the row is `stale` on purpose.** Run `51354405144`
  (8 shards, 500 questions × 4, reader `zhipu:glm-4.6`, judge pinned to `deepseek-chat`) scores 91.75%
  against the reference arm's 93.05% (`48098500569`): **1.30 points** of loss, inside the 2.0-point bar, and
  the loss stays between 1.10 and 1.30 under every treatment of the one refused question. The reading is
  written in `cortex-docs/evidence/longmemeval/provider-portability.json`, and the row carries the six
  pre-registered attestations — so it evaluates `stale` because the pair is **inadmissible as registered**:
  P1-a needs 500 of 500 prompt digests and reads 499 identical, 0 differ, 1 missing (question `46a3abf7`,
  which glm-4.6 refused with a content filter in all four repetitions, the same question Zhipu refused in
  `50347059442`, and for which the product then recorded no prompt when the reader threw — repaired
  after the reading so the artifact stays as dispatched), and P1-d reads 188.07
  CNY at ceiling list price against the 140 CNY cap (glm-4.6 reasoning output, 7.48M completion tokens
  against the 2.10M projected). A `stale` row is not a pass; see the P1 pre-registration's §5.2 for the
  attribution. The prompt-digest defect is repaired: a thrown reader clears only the model's outcome and
  keeps the prompt and delivery it was sent, and a second protocol still needs a budget sized to the
  measured reasoning output.
  **On 2026-12-24 `P1` became a research reading and `P2` became the product-face portability gate.**
  The release path no longer depends on re-burning a 500×4 second-provider accuracy run whose two
  admissibility clauses failed; what ships is the mechanism that classifies a reader before first use
  (12 probes, 30–60 calls) and the one-way guard that downgrades it on observable signals. `P2` is a
  gate on `contract violations in the probe classifier and the one-way degradation guard`, read from
  `cortex-docs/evidence/portability/guard-verification.json#violations`: the artifact records the
  probes, the majority verdicts, the classification and the guard replay for `deepseek-chat` and
  `glm-4.6`, and `verifyPortabilityEvidence` recomputes every verdict independently. `P1` keeps its
  measured 1.30-point loss in the matrix as a research reading (`stale` — no longer a blocker).
  **On 2026-12-25 the owner revised `P1` back to the closure bar the requirement actually asks for: the
  provider contract must admit more than one LLM provider and both must be executable, with no full
  benchmark required.** `P1` is therefore a contract-level gate on
  `guard-verification.json#providersCount >= 2`, attested by `probeCount = 12`, `mustPassCount = 6`,
  `repeats = 5` and `violations = 0`: run `51475524183` executes `deepseek-chat` and `glm-4.6` through
  the 12-probe classifier, the five-repeat majority and the controlled one-way guard replay
  (`as-measured -> guarded -> minimal`) with zero violations. The historical 500-question pair
  (`51354405144`, 1.30 points, 499/500 prompt digests identical) remains corroboration, not a
  requirement. `P1` now reads **2 >= 2 pass**.

### 2.1 `S1` read a stale artifact for three rounds, and the repair is an attestation

`S1` used to read **83.45%** from `cortex-docs/evidence/longmemeval/summary.json` while the arm it names
measured **90.85%** on the same 500 questions. The file was not wrong: it is four *independent dispatches* of a
**thinking-disabled** configuration that no longer ships. The row was therefore correctly labelled, in a
footnote, as stale — and a footnote is not a status. Three rounds of documents quoted 83.45% and the matrix
printed it in the `current` column with nothing beside it.

The repair is not an edit to the figure. `S1` reads `route-room.json#overall.accuracy` — the file the
registered configuration wrote about itself, produced by `tools/arm-reading-ledger.py --row S16` — and it
carries three **attestations** that the reading describes the system this build ships:

| clause | why it is needed |
| --- | --- |
| `row == S16` | the file is named after a cell, and a re-pointed copy under another cell's name reads as a plausible number for a configuration that was never run |
| `overall.accuracySource == recomputed from ablation.featureCorrectByRun` | `feature.metrics` is one repetition and read 90.20% where the four-repetition mean read 90.85% |
| `overall.runs == 4` | a two-repetition mean carries twice the standard error of the mean, so it is not the same reading |

The row read `frontier.json#shipping.accuracy` until §32. That file is a six-rung efficiency study whose
**reference** arm happened to be the registered arm on the day it was taken, so the fingerprint clause pinned
a historical study to a moving registration: after any adoption it could only be satisfied by re-downloading
six 60 MB artifacts. `S1` moved to the registration's own file and `CONFIGURATION_ATTESTED` moved with it,
which is why the clause that survives is a `row` rather than a `shipping.arm` label.

A clause that fails produces a fourth status, **`stale`**, which is neither `pass` nor `fail`: nothing was
compared, because the number describes something else. It is listed with the missing rows, it counts toward
`--strict-unrun`, and it is never counted as a pass. `eval` on a clean checkout with no `route-room.json` gives
`S1 = unrun`; a `route-room.json` from a different configuration gives `S1 = stale`; only the current
configuration gives a number.

The old reading stays in `summary.json` with its configuration named, because deleting a real measurement to
avoid a stale warning is the opposite of the fix.

### 2.1.1 Two rows already are generated, and that is the difference

`C1` and `C2` no longer have this problem, and the way they stopped having it is the shape the repair should
take for `S1`. Both are written by a tool from a report artifact, with the run id in the file:

```
python3 tools/cost-ledger.py       <artifact> --json --write evidence/longmemeval/cost.json --run 42355323615
python3 tools/evidence-budget.py   <artifact> --json --write evidence/longmemeval/evidence-budget.json --run 42355323615
```

`--write` refuses without `--run`, so a file that cannot name its provenance cannot exist. Regenerating both this
round moved `C1` from 12,105 to **12,137** and produced `C2`'s denominator for the first time; neither number was
touched by hand.

`S1` moved to that shape this round: `tools/efficiency-frontier.mjs --ship route-room` writes
`evidence/longmemeval/frontier.json`, and the row read `shipping.accuracy` out of it with the three
attestations above. (It reads `route-room.json#overall.accuracy` since §32, for the reason given two
sections above: a six-arm study's reference arm is a historical arm, and pinning it to a live registration
makes the clause satisfiable only by re-downloading every artifact in it.) `S2`/`S4`/`S5` still come from `evidence/longmemeval/summary.json`, which is written by a
different path with no `--run` discipline and no attestation — the distance between the two is one script, and
it is the script `13.298.4` specified.

`P1` carried an empty competitor field for two rounds; it now holds one published pair, `MemStrata` at
−0.2 points on byte-identical packets (`arXiv:2610.05343`), with its grade and recipe beside it. Vendor
sentences of the "works with any model" kind are still not values and are still not listed.

`S6` and `S7` are `unrun` for the same reason and became rows before the run that fills them, which is the point
of writing a criterion early: `S6` is a **gate on the instrument** rather than on accuracy — the number of
questions whose rerank reply had to be discarded — and `S7` is the paired gain in the multi-session category.
Neither can be evaluated from an artifact that does not exist, so both print as `unrun` and neither can pass by
default. `S6`'s threshold is an invariant and not a measurement: `rerankHits` degrades to the retrieved order on
a thrown request, a short reply or a non-finite score, so an endpoint answering `401` five hundred times and a
cross-encoder that agreed every time produce the **same accuracy**. One fallback makes the pair unreadable, and
the census carries `calls` beside `fallbacks` so that a stage which never ran cannot be mistaken for a clean one.

`S8` is the third row written before its run, and the one with the widest gap between its threshold and what the
field has published. It prices the **instruction** rather than the retrieval: §13.123.1 measured that every wrong
answer already carries its gold in the prompt, with a median best rank of **0**, so the eighteen multi-session
questions this arm trails the `reference-pipeline` by cannot be recovered by any change to the pool, the width or
the budget. What remains is what the reader is told to do, and the two arms are told opposite things — this one
asks for the list to be written out, the reference asks for it to be kept private. `S8` was meant to be measured
against a control whose flat and temporal blocks are byte-identical, so that a movement in TR or IE would mean the
dispatch administered more than one route and no number in the row would be readable.

**The row has a value now, and two sentences above did not survive it.** Run `44835820692` migrated the
reference's aggregation contract onto the multi-session route and read `-3.75` questions against a control at the
registered room — a loss, so the row is a miss and the ask returns to `verbatim-acts`. The premise that the
control sat on a byte-identical window is **false**: the control (`44829684980`) was dispatched at
`multi-session:62000` and the treatment at `48,460`, so the raw feature-to-feature gap of `-6.25` questions mixes
the ask with the room. What makes the row readable anyway is the `reference-pipeline` arm, which is present in
both artifacts, does not read this arm's ask, and therefore measures the harness rather than the change: it moved
`-2.50` questions between the same two runs. The difference of the two differences is `-3.75`, and it is the
number the row reports. It also supplies this campaign's first **noise floor** for a cross-run comparison on 121
questions: two dispatches of an arm nobody changed differ by 2.5 questions, so every cross-run delta smaller than
that in this document is a reading of the harness and not of a mechanism. The two rows that quote one — `S17`'s
`+1.75` and the room axis's `+0.25` — are inside it.

### 2.2 Four rows still read a dead configuration, and fixing it moved them 12 to 18 points

The §2.1 repair turned `S1` into an attested row and left `S2`, `S3`, `S4` and `S5` reading
`summary.json` — the same file, the same defect, four rows over. It was written down at the time as "the
distance between the two is one script, and it is the script `13.298.4` specified", and it stayed that way
because a stale reading does not fail anything: it prints a plausible percentage in the `current` column and
looks like a measurement.

`tools/capability-ledger.py` is that script. It reads one artifact, takes the repetition mean off
`ablation.featureCorrectByRun` rather than off `featureByCapability`'s `min / avg / max`, and writes
`evidence/longmemeval/categories.json` with the run id in it. Both files describe the same 500 questions; they
describe **different systems**:

| row | stale reading | corrected | delta |  | consequence |
| --- | ---: | ---: | ---: | --- | --- |
| `S2` knowledge update | 87.2% | **88.5%** | +1.4 | | stays `pass` |
| `S3` multi-session | 71.7% | **83.9%** | +12.2 | | stays `aim`, but the deficit shrinks from 13.3 points to 1.1 |
| `S4` temporal | 78.3% | **96.1%** | +17.8 | | **promoted `aim` → `gate`**, threshold 85% → 94% |
| `S5` abstention | 96.7% | **100.0%** | +3.3 | | stays `pass`; the row has zero wrong answers and no room |

`S4`'s promotion is not decoration in the other direction. An aim that is met and left as an aim prints `pass`
and blocks nothing — the failure `S1`'s own comment names — so the row changes class in the edit that re-hangs
it, and the new threshold is **derived**: the arm reads 96.06%, its four repetitions are 120/122/125/121 of
127, the standard deviation is 2.08 points, the standard error of the mean is 1.04, and 94.0 is 1.98 standard
errors below the measured value.

### 2.2.1 The interval and the resolution floor, which the page did not have

Every row on this page prints a point estimate. Two rows cannot be read without a second number, and the
ledger now writes both:

| capability | n | mean | exact 95% (Clopper-Pearson) | half-width | resolution floor |
| --- | ---: | ---: | --- | ---: | ---: |
| `IE` | 150 | 95.00% | [89.76, 97.67] | 3.95 | **4.99** |
| `MR` | 121 | 83.88% | [75.63, 89.60] | 6.98 | **9.36** |
| `KU` | 72 | 88.54% | [77.59, 94.12] | 8.26 | **10.52** |
| `TR` | 127 | 96.06% | [91.05, 98.71] | 3.83 | **4.83** |
| `ABS` | 30 | 100.00% | [88.43, 100.00] | 5.79 | — |
| overall | 500 | 91.95% | [89.04, 94.05] | 2.51 | **3.41** |

The interval is **exact** rather than Wilson because the denominators are 30 to 127, which is where
Bowyer, Aitchison and Ivanova (`arXiv:2402.04702`) measured CLT-based intervals to under-cover badly. The cost
of exactness is conservatism, and that is the direction a gate may err in. `ABS`'s floor is `—` rather than
`0.00` on purpose: `p(1-p)` is zero at 30 of 30, so the formula returns zero, and a zero floor reads as "this
population resolves any difference" when the exact interval is 11.6 points wide.

The floor is `2.8016 * sqrt(p(1-p)/n)` — Miller's smallest detectable effect at 5% significance and 80% power
(`Adding Error Bars to Evals`, `arXiv:2411.00640`), with Wang's `p(1-p)` rule of thumb in place of the true
paired variance. It is a **design** quantity and it is not the same number as the 2 sd of observed repetition
spread this project uses to judge mechanism bars; the two answer different questions ("what would this
population see?" versus "what did this configuration do?"), and this page now carries both.

Two consequences, and the second one is why the table is here:

- **`S3`'s remaining 1.1 points are not measurable.** The floor at 121 questions is 9.36 points. A threshold
  1.1 points above a reading whose own interval is 14 points wide is a number that cannot go red for the reason
  it names. The row stays — the measurement is real and a *large* regression must be caught — and the
  measurable form of the same target is `S8`, which counts paired conversions instead of differencing two
  ratios.
- **The repetition count does not buy resolution.** Four repetitions per question costs 2.8x the sampling of
  one and divides the reader's own noise; it does not touch `p(1-p)/n`, which is the question sample. Every
  "run it again to be sure" instinct in this campaign's history is priced by that sentence, and
  `docs/MEASURE-RESOLUTION-WALL.md` works through what it means for the mechanism queue.

### 2.2.2 What the four attestations are for

Each of the four rows now carries four clauses, and each closes a way the number could be about something
else:

| clause | what it prevents |
| --- | --- |
| `accuracySource == repetition-mean` | `feature.metrics` is one repetition; on `MR` the four repetitions span 99 to 104 of 121, so a one-repetition row and a mean row are four points apart |
| `runs == 4` | a two-repetition mean carries twice the standard error of the mean |
| `arm == route-room` | the capability file is only about the shipping system if it was generated from it; a file regenerated from the 48,000-everywhere arm would read 0.98 points lower on `TR` and be perfectly well-formed |
| `pooled.denominator == 500` | the per-category counts are taken out of the full suite; a file generated from a 72-question scoped arm has categories too, and they are not these |

A failing clause produces `stale`, not `fail`: nothing was compared, and the row says so instead of quoting a
number about a different system.

### 2.3 Six rows read a configuration that had stopped shipping, and the repair is a fingerprint

`docs/MEASURE-CONFIGURATION-IDENTITY.md` is the full record, including the playbook and the three things the
repair does not reach.

§13.336 adopted a six-route character-room allocation on 2026-11-09. It moved three files — §10.3 of the
pre-registration, `tools/dispatch-cortex-memory-ab.py`'s `INPUTS`, and `tools/arm-config-baseline.json`, which
`--record` had just rewritten from the run that carried the allocation (`42533236864`). Three files agreeing is
what this project calls a registration. **Nothing that a criterion reads was among them.**

| evidence file | read by | run it named | configuration that run applied |
| --- | --- | --- | --- |
| `cost.json` | `C1` | `42355323615` | `multi-session: 48460`, five routes at 48,000 |
| `categories.json` | `S2`–`S5` | `42355323615` | the same |
| `frontier.json#shipping` | `S1` | `42355323615`, via the label `route-room` | the same |
| `evidence-budget.json` | prose only | `42355323615` | the same |

`evidence-budget.json` is the one row of that table that has since moved, and it moved twice: §236.153
regenerated it from `48098500569` — the arm the product renders — so it now sits beside a `cost.json` from the
same dispatch, and the same round repaired the instrument's own arithmetic (`AUDIT-PROMPT-ROOM.md` §7: each
question is priced at its own route's room, not at the narrowest one). The table above is the §13.336 defect as it
stood, and the figures other documents quote from this instrument belong to the artifacts they name.

Every one of those files was a correct record of a real run. What none of them was, was a record of the
configuration the project ships, and nothing in any of them said which one the project registers. The two sizes
of the error are not comparable, and reporting them as one number would hide the interesting half:

| row | printed | registered configuration reads | difference | character of the difference |
| --- | ---: | ---: | ---: | --- |
| `C1` prompt tokens per question | 12,137 | **9,201** | **−24.2%** | not noise in any frame; it is the axis the adoption was for |
| `S1` overall, four-repetition mean | 91.95% | 91.05% | −0.90 | inside the 0.90-point span three draws of the *predecessor* produced (§13.336.1) |
| `S2` knowledge update | 88.5% | 87.2% | −1.39 | the same |
| `S3` multi-session | 83.9% | 83.1% | −0.84 | the same |
| `S4` temporal | 96.1% | 95.1% | −1.06 | the same |
| `S5` abstention | 100.0% | 100.0% | 0.00 | — |

So the accuracy rows move by less than one draw-spread and the bill moves by a quarter, which is the shape §13.336
predicted: the adoption could not be seen on accuracy and could be seen on cost. Correcting the rows is
consequently a correction *downward* on four of them, which is the direction a project has to be willing to move,
and it is why this section is not a win.

**The repair is not an edit to any of the six numbers.** It is `tools/registration-attest.py`: the artifact's
`memoryArmConfig` is hashed canonically into `sha256:…`, `arm-config-record.py --record` writes that fingerprint
into the baseline beside the configuration it came from, and:

- `cost-ledger.py --write`, `evidence-budget.py --write` and `capability-ledger.py --write` **refuse** an artifact
  whose fingerprint is not the baseline's, and the refusal names the dispatch input that moved rather than the hash;
- `efficiency-frontier.mjs --ship` writes `shipping.configurationFingerprint` beside `shipping.accuracy`;
- `CONFIGURATION_ATTESTED` in `acceptance.ts` lists the two committed files that carry a configuration, and
  `tools/acceptance-check.mjs` compares both against `tools/arm-config-baseline.json` and **fails the check** when
  they disagree. A file that is absent from the checkout is reported as skipped rather than failed, because CI
  checks out one repository and every `cortex-docs/...` path is missing there — the same state the five rows
  report as `unrun`. The check therefore fires where the defect would be introduced (a checkout carrying both),
  and its skip is printed rather than silent.

A `--write` refuses with the difference list, because a refusal that says only "the configuration differs" sends the
reader to diff two JSON files:

```
this artifact is not a measurement of the registered configuration (tools/arm-config-baseline.json).
  applied    sha256:8c72ad24…0e0d5bd
  registered sha256:0c6c25e7…480075  (run 42533236864, adopted by §13.336)
  cortex_memory_max_prompt_chars: the baseline records 'abstention:24000,…,temporal:48000'
    and this artifact applied 'multi-session:48460'
```

Three properties of the gate are pinned by tests rather than by intent. The fingerprint decides and the difference
list only diagnoses — ANDing them would report every artifact recorded before the projection gained a field as a
false failure. The refusal is unconditional, with no override: an artifact of another configuration is still
readable through `--json`, it simply may not become the file a criterion reads. And the fingerprint crosses
languages — `efficiency-frontier.mjs` computes it in Node and `registration-attest.py` in Python, and
`tools/__tests__/test_registration_attest.py` runs both on one fixture, because a gate that fires on every green
run is a gate that gets deleted.

**What this does not fix, stated here rather than discovered later.** `S1`'s gate is 91.0% and the registered
configuration reads 91.05%, so the margin is 0.05 points. Re-deriving the threshold would restore the margin and
would be indistinguishable from lowering the bar to stay green, so it is left where §2.1's derivation put it and the
consequence is recorded: the next dispatch that reads below 91.0% is reported as a regression whether or not one
occurred. `C2`'s denominator is the 48,000-everywhere control rather than the registered configuration, and cannot
be re-based without a dispatch, because no artifact runs the six-route room at 24,000 everywhere; the row's wording
now says so. `E3.2` is still unscored, and the reason has changed: the room no longer differs (`42791109966` pairs
`replyRepair=commitment` against `42533236864` on one allocation), but the artifact records how many questions the
repair consulted and not which, so the target set -- and therefore the non-targets the criterion is about -- cannot
be enumerated. §13.358.4 adds the population to the census; the next dispatch that carries the switch can score
the mask.

### 3.1 One row prices memory itself, and it can come out negative

Every arm on the controlled set was compared to another arm, so the set could price a *mechanism* and could never
price *memory*. TEPA (`arXiv:2608.07429`) is what makes that a defect: during full reversal, append-only and
last-write-wins both score **0.210** while **no memory at all** scores **0.309** — a persistent store that keeps
superseded evidence is worth less than not remembering, because a reader with nothing declines and a reader
handed the stale value answers.

`V1` is `flat` minus `no-memory`, and it reads **0.0pp**: six cases gained against six lost, so an append-only
store is worth exactly nothing on a set built to contain contradictions, while the ledger (`K1`) is worth
**64.7pp** over the same baseline. The `no-memory` arm is not a special case in the code — `resolve` passes
`ranked: []` down the same `assemble` call every other arm uses, so a difference between the floor and an arm is a
difference the product would also show.

### 3.2 The budget was met by halving the room, and the halving is not free

`42373407439` is `42355323615` with `max_prompt_chars` moved from 48,000 to 24,000 and nothing else.
`C2` reads **0.487** and clears its bar for the first time; `C1` reads **6,077** and does not, because the
figure this section used to quote — 5,623 — is a median of *evidence characters* divided by 4.06, and the row is
written on *mean billed tokens*. `ACCEPTANCE-MATRIX.md` §3.3 separates the three quantities and puts a floor
under the row. `A`, the accuracy registration written beside them, refuses the result either way.

| capability | n | 48,000 | 24,000 | delta | `gold-room.py` predicted |
| --- | ---: | ---: | ---: | ---: | --- |
| ABS | 30 | 100.00% | 100.00% | 0.00 | 9 exposed |
| IE | 150 | 93.33% | 92.67% | -0.67 | 2 exposed |
| KU | 72 | 88.89% | 87.50% | -1.39 | 38 exposed |
| MR | 121 | 83.47% | 76.86% | **-6.61** | 0 exposed |
| TR | 127 | 96.06% | 91.34% | **-4.72** | 0 exposed |

The instrument named three capabilities and the loss was in the other two. Every capability lost about
half its delivered turns; only the two that **aggregate** lost accuracy. `IE`, `KU` and `ABS` ask for one
fact in one turn and half a packet still holds it; `MR` and `TR` ask for a count over turns and a count
over a sample is not the count. `tools/gold-room.py`'s `room` column is therefore a **lower bound on
exposure**: a gold-coverage model is sufficient for a single-turn question and irrelevant for an
aggregation. `docs/PROMPT-ROOM-IS-LOAD-BEARING.md` has the whole reading; §13.302 registers the arm the
asymmetry licenses — 24,000 on four routes and 48,000 on the two that aggregate, predicted at `-0.36`
points for `-26%` tokens, every cell of it a measured number rather than a model.

### 3.2b Every row on this page is read under one judge, and the judge is worth 3.2 points

No row here compares two judges, so a judge's strictness cancels in every `S*`, `C*` and `M1` reading:
both arms of a dispatch are graded by the same instrument, in the same run, on the same template.

That is not true of the **cross-vendor** comparisons the same numbers are quoted against, and the size of
that difference was unmeasured until now. `MEASURE-JUDGE-SENSITIVITY.md` re-reads this arm's own 467
recorded answers with `deepseek-v4-pro` at `scorer=full`: **427 → 412 correct, −3.21 points, 13 down and 0
up**, against a same-judge flip rate of **0.43%**, with ten of the thirteen losses in `IE` (93.3% → 86.7%).
So a vendor row is decidable against this page only when it is more than about three points away, and the
rows at 3.6–4.4 points (Mastra 94.87, Synap 95.6) are not.

Two things this does **not** do. It does not move a threshold: a row is a comparison inside one dispatch,
and the band cancels there. And it does not make the vendored figures comparable — their judge is `gpt-4o`,
which this project will not call. The remedy for that is structural rather than instrumental: grade **their
software** on **our** instrument (`PLAN-COMPETITOR-HARNESS.md` §7), so the judge is inside the constant and
the vendor's number stops being an input to any claim.

### 3.3 `C1` has never been cleared, and under the shipping allocation it cannot be

Three rounds quoted a `C1` pass. There has not been one. The row's unit is prompt tokens per question per
repetition, taken from `cost-ledger.py`, which divides `usageBySide.feature.promptTokens` by
`questionCount x runs` — a **mean** over questions of **billed** tokens. The passing figure was produced by
dividing the **median** delivered *evidence* characters by **4.06**, an inferred ratio: three substitutions, each
of which moves the number in the same direction.

| what the row needs | what 5,623 used | what it reads | ledger on `42373407439` |
| --- | --- | --- | --- |
| mean over questions and repetitions | median delivered characters | 22,830 → mean is 23,447 | `per question per run 6,077` |
| billed prompt tokens | evidence characters only | 260 tokens of instructions are billed and are not evidence | `feature promptTokens 6,077,236` |
| the measured ratio, 3.8528 | 4.06 | `MEASURE-TOKEN-BASIS.md` §1 derives it per artifact | `per correct answer 6,890` |

**6,077 is the closest any dispatched configuration has come**, and it is 1.3% over. The allocation that ships is
further away, and not for a reason a narrower setting would fix — `tools/cost-floor.mjs` writes the bound out:

| arm | allocation | billed | floor | share | `C1` |
| --- | --- | --: | --: | --: | :-: |
| `42310779222` | 48,000 everywhere | 12,105 | 6,057 | 50.0% | blocked |
| `42373407439` | 24,000 everywhere | 6,077 | 3,070 | 50.5% | bill over by 1.3% |
| `42533236864` | two at 48,000, four at 24,000 | 9,201 | 6,189 | 67.3% | blocked |
| `43140878641` | the same, with the label repair | 9,168 | **6,167** | 67.3% | blocked |

The floor is `(heavy characters / delivered characters) x bill`, and the character ratio cancels out of it, so
none of these numbers rests on 4.06 or on 3.8528. What it says: **the `MR` and `TR` windows bill 6,167 tokens per
question on their own**, with every other route delivering nothing, and `C1` asks for 6,000. Narrowing the four
light routes cannot close a gap that is already open before they spend a character, and they cannot narrow much in
any case — their gold is **124%** (`KU`) and **120%** (`ABS`) of the window they already have.

The row stays at 6,000 because 6,000 is where the incumbents publish (Mem0 6,800, Zep 4,400), and its status
becomes the one this file already has a word for: **blocked by arithmetic on the current mechanism**, with `C6`
(`MEASURE-COST-FLOOR.md` §7) as the arm that could reach it. That arm's ceiling is measured in the same document:
a window sized to each question's own evidence bills **3,703**, which is 40.4% of today's bill, at two times its
gold per question.

The allocation is one of the two ways the row is blocked, and `COST-AND-ACCURACY.md` §15 measures the other.
`resolution.ts` names the remaining rendering lever — *"printing the same events in fewer characters"* — and
`tools/render-ceiling.py` prices it from an artifact: on `48098500569` every dateline and every role prefix is
**8.11%** of the turn characters, so removing **100%** of them, which no shippable rendering can do because on
`temporal` the dateline is the answer, leaves the bill at **6,752** against a target of 6,000, with 2,998
evidence characters per question left to cut. **The rendering family cannot reach the row at all**, and the
distance it leaves is inside the family that trades points for tokens — roughly 1.4 points by the measured
exchange rate (−1.15 for −18.8% of the bill). So `C1` has one live route (`C6`'s per-question window) and no
second one, which is the difference between "uncleared" and "unclearable".

## 4. How each increment is tested, on four levels

The user-facing question is "how do you know it works". The answer has to be four answers, because each level
catches a different defect and none of them subsumes the others.

| Level          | What it catches                                         | Where it lives                                                                 | Threshold                                         |
| -------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------- |
| **unit**       | a rule that does not do what its comment says           | `packages/*/src/**/__tests__`                                                  | 100% statements per file; ≥95% branch per package |
| **controlled** | a mechanism that does not act where it claims           | `assumption-ablation.ts`, 17 cases; `answer-transition.ts` on every paired run | each ablation moves only its targeted families    |
| **artifact**   | a mechanism that works but is not wired                 | `tools/export-census.mjs`, `tools/acceptance-check.mjs`                        | every export has a caller or a recorded reason    |
| **end to end** | a mechanism that helps on a fixture and not on a corpus | LongMemEval-S, 500 questions                                                   | S1–S7                                             |

The **artifact** level is the one that is usually missing, and it is the one that caught the largest defect in
this line of work: `assumptionPenalty` and `planFactor` existed, were tested, and had **no caller outside
their tests** until `assemble` was written. The export census reported them as orphans, which is how the gap
became visible; it is now zero, because `assemble` calls them.

### 4.1 The increments, one row each

Six columns, because a mechanism can be correct, act where it claims, be wired, help on a corpus — and still be
aimed at an axis nobody else competes on. The last column names the axis and who else reports on it, so an
increment that cannot be compared says so before it is built rather than after it is measured.

| Increment                           | unit                                           | controlled                                                                                                                                                                | artifact                                                                                           | end to end                           | axis, and who else reports on it                                                                          |
| ----------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| relation-preserving split (step 28) | `knowledge/*.test.ts`, 149 tests               | G1/G2/G3 on 20 reviewed pairs                                                                                                                                             | `knowledge-probe.mjs`                                                                              | not measured yet                     | internal only — no competitor publishes a relation-split corpus                                           |
| assumption ledger (step 29)         | `assumption`/`revision`, 39 tests              | K1/K2/K3                                                                                                                                                                  | census: `assumptionPenalty` gained a caller                                                        | not measured yet                     | internal only                                                                                             |
| temporality and plans (step 30)     | `temporality`, 34 tests                        | T1–T4                                                                                                                                                                     | census: `planFactor` gained a caller                                                               | not measured yet                     | temporal reasoning; every published system reports it, and all of them collapse on it                     |
| context assembler (step 33)         | `assemble`, 42 tests                           | all arms now call it                                                                                                                                                      | census: `Penalty`, `assumptionPenalty` left the orphan list                                        | not measured yet                     | context budget; agentmemory V4's per-capability token budgets are the public comparison                   |
| memory pollution floor              | `assumption-ablation.test.ts`, 9 tests          | V1: `flat` minus `no-memory` on the same 17 cases, plus a synthetic set that proves the number can go negative                                                            | `pollutionGap` is called by both the tool and the checker, so a floor nobody reads cannot pass       | not measured yet                     | memory pollution; TEPA (arXiv:2608.07429) reports append-only 0.210 against no memory 0.309, the same subtraction in the same unit |
| abstention recovery (step 26)       | `abstention-recovery`, 21 tests                | —                                                                                                                                                                         | `recovery` in the artifact                                                                         | R1, net −1                           | abstention; LongMemEval's 30 ABS questions are the only public axis                                       |
| date frame                          | pre-registered                                 | —                                                                                                                                                                         | —                                                                                                  | A7, unrun                            | temporal; the paper's own time-aware index ablation (+7–11pp)                                             |
| **`reviewPass: 'bare'`**            | `bare-decline-retry`, 12 tests                 | reach: `flat` + `temporal`, ABS excluded in code                                                                                                                          | `## Bare-decline retry` section, `bareRetry` in JSON                                               | run `40522788515`, 80.80% — see §4.2 | response shape; no competitor publishes a decline-shape ablation                                          |
| **ingest completeness**             | `test_competitor_sut.py`, 17 tests             | partial loss survives, total loss aborts                                                                                                                                  | `ingest: N of M session(s) stored, K refused` line                                                 | `40519523383` — see §4.2             | **all of them**: the benchd.ai 0.0%/20.0%/32.4% rows are unreconciled instrument results of this shape    |
| **store width declaration**         | 3 parametrised tests                           | faiss 1024/256, qdrant 768                                                                                                                                                | `vector_store_dims` in the manifest                                                                | `40519523383` reproduced and fixed   | **all of them**: any comparison whose store was built at a different width than its embedder              |
| **form list (`resolution: 'layered'`)** | `resolution-forms`, `resolution-reach`, `resolution-default`, `registered-arm`, 61 tests | exercised at the renderer: an excerpt at 1.5× the width around the turn's own match, a record at 0.6× for a turn that shares nothing, `raw` restoring the head cut byte for byte, and a call naming no width rendering whole | `evidenceForms` census in the artifact; `REGISTERED_ARM.resolution` pinned to `tools/arm-adoptions.json`, whose row names the dispatch | `45543010618`, 500 questions: **91.70% → 93.50%**, `MR` +6.20, `TR` +0.39, `IE` +1.33, `KU` −1.39 | multi-session reasoning; no competitor publishes a per-turn rendering ablation, so the axis is ours alone and the comparison is to our own control |
| **cross-encoder rerank** (§13.115)  | `rerank-census` / `relevance-rerank`, 24 tests | a pool wider than the endpoint's declared limit is rejected at construction, before one retrieval; a discarded reply keeps the original order **and** the original cosine | `## Rerank stage` section in the report, `rerank` in the arm config, five counters in the artifact | `48790866579`/`48909071621`: **`S6` pass** (0 fallbacks of 1,000 calls), **`S7` fail** (+0.50 of ≥3); the confirmation pair `48917346674`/`48922111488` reads **+3.00 exactly** on a fresh draw, which is the bar and not a replication of it | reranking; RAW-RAG's own single-variable ablation (−3.92) is the only published price of this exact stage |

### 4.2 The two increments built this round, and what settling them requires

| Increment            | what would make it a result                                                                | what would not                                                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reviewPass: 'bare'` | `attempted` > 0 and IE/TR each move by ≥3 questions, with ABS still 30/30 and MR unchanged | an unchanged total. `40522788515` returned 80.80% — the control's number exactly — and its artifact said the pass was _configured_, which is not the same statement as _fired_ |
| ingest completeness  | a competitor run that either reports `N of M stored` or aborts, never a 0.0% row           | a fixed driver that is only ever tested on a healthy corpus                                                                                                                    |

The first row is why the census was built: the prediction `attempted > 0` is unfalsifiable against an artifact
that does not carry the count, and `40522788515` is exactly such an artifact. A mechanism whose firing is
unobservable is not yet measured, whatever the accuracy column says.

## 4.2.1 The resolution of S1, now that it has been measured

`S1` reads **83.5%** (`417.25 / 500`, five 48,000-character runs). Two facts about that number were measured
after it was written and belong beside it:

- **The arm's own dispersion is wider than most of the increments it is used to judge.** Four repetitions of
  one configuration, one job, one dataset (`40722772896`) produced totals of **407 / 414.5 / 414.5 / 423** and
  MR counts spanning **81–88**. Any prediction of the form "±3 questions" is therefore not resolvable on this
  arm as configured — which is why `S6`/`S7` carry a criterion and not only a threshold, and why the
  temperature pin (§13.119) is queued ahead of the rerank.
- **Buying more room does not move it.** `max_prompt_chars=96000` was dispatched as one variable and **rejected**:
  82.95% mean against 83.40%, with the coverage it bought (+9 questions where the gold was incomplete) almost
  exactly cancelled by the dilution it sold (−8 where the gold was already complete). 48,000 stays, and on the
  two capabilities that decide the gap every wrong answer now has **complete** gold coverage — so no further
  coverage work can be aimed at them (§13.118).

## 4.3 What is honestly not measured

**None of the four model-side increments has an end-to-end reading.** They are justified by the level below — a
mechanism that acts where it claims, on a set built to contain the failure — and that justification is weaker than
a benchmark number. The next run of S1–S4 is what converts it.

## 5. What a competitor number may and may not be used for

The memory-benchmark literature has a comparability problem that is worse than the usual noise: one system
reports **four different LoCoMo scores** depending on judge, reader and subset, and vendor self-reports diverge
from independent runs by **18–24 points**. So every competitor figure carries a grade.

| Grade | Meaning                                                                          | May be used for    |
| ----- | -------------------------------------------------------------------------------- | ------------------ |
| `A`   | same dataset, judge, reader and metric                                           | claiming a gap     |
| `B`   | same dataset and metric, different reader or judge, or a proxy metric            | noting a direction |
| `C`   | different dataset, different subset, or a vendor figure with no published recipe | motivation only    |

### 5.1 LongMemEval-S, the only axis where a grade-A comparison exists

| System                           | Score                    | Grade | Recipe                                                                                                                             |
| -------------------------------- | ------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| memoricai                        | 85.8%                    | A     | 500 questions, official prompts, gpt-4o-2024-08-06 as reader and judge, ~11k-token contexts                                        |
| Supermemory                      | 81.6%                    | A     | the published GPT-4o-reader configuration, per the same independent comparison                                                     |
| oracle context, GPT-4o           | 82.4%                    | B     | one oracle configuration — **not a ceiling**, see consequence 3                                                                    |
| **Raw-RAG (naive, GPT-4o-mini)** | **87.5%**                | B     | timestamps, chunking, dense retrieval, reranking over raw turns — no extraction, no rewriting                                      |
| StateMem (DeepSeek reader)       | 65.6%                    | B     | state-tracking memory; the only published DeepSeek-reader figure on this benchmark                                                 |
| **Cortex** (`cortex-memory` arm) | <!-- reading:S1 -->94.5% | —     | DeepSeek reader, official judge prompts, four runs, six-route room map / `relevanceTopK=256`                                        |
| Mastra OM, GPT-4o                | 84.2%                    | B     | vendor research page, observational memory, GPT-4o reader and judge                                                                |
| Mem0 OSS, reproduced             | 32.4%                    | B     | benchd.ai, six systems on 500 questions — a reproduction of a vendor 94.4% that configures LLM extraction this run does not        |
| no-memory baseline               | 57.6%                    | B     | benchd.ai: the whole history in the window, no memory system                                                                       |
| Zep                              | 71.2%                    | A     | as reported in Zep's own LongMemEval paper, GPT-4o reader                                                                          |
| full-context GPT-4o              | 60.2%                    | A     | the paper baseline: the whole history in the window                                                                                |
| Hindsight (vendor)               | 94.6%                    | C     | vendor-reported; reader, judge and preprocessing not published reproducibly                                                        |
| Mastra OM, GPT-5-mini            | 94.9%                    | C     | the strongest reader; the same memory system as the GPT-4o row, which is what makes the 10.6-point gap an experiment on the reader |
| agentmemory V4                   | 96.2%                    | C     | single deterministic run, Claude Opus 4.6 reader, six-signal retrieval                                                             |
| Graphonomous                     | 92.6%                    | C     | keyword-recall proxy on an oracle split — not the official metric                                                                  |
| Recallium (Claude Opus 5.5 reader) | 98.4%                  | C     | vendor benchmark page, 500 questions, official GPT-4o grading prompts, 3.8 results per question                                    |
| ContextStream (Claude Opus 5.5 reader) | 96.8%              | C     | vendor benchmark page, 484/500 through the production API, official pinned GPT-4o judge, held-out half 96.0%                       |
| Recallium (GPT-4o reader)        | 90.2%                    | B     | the same memory and the same official prompts with the official GPT-4o reader — the like-for-like row for this arm                  |

Four consequences, and the last two are uncomfortable:

1. **The gap to close is 85.8% in the reproducible class, and 98.4% is the published ceiling.** The
   published, reproducible frontier on this benchmark with a GPT-4o-class reader is memoricai's 85.8%;
   everything above it is either a vendor claim or a different metric. The vendor rows that sit above 95%
   are kept in the table precisely so this section cannot be read as a frontier claim — and the like-for-like
   row, Recallium at 90.2 with a GPT-4o reader, is the one number here that this arm is level with rather than
   ahead of.
2. **Most open-source memory systems lose to having no memory at all.** The reproduced no-memory baseline is
   57.6%, and four of the six systems in the same harness scored below it. So the first acceptance question is
   "beats full context", and only then "beats the leaderboard". Cortex's 83.5% clears that bar by 25.9 points.
3. **A reading here is withdrawn rather than quietly corrected.** An earlier version of this section called the
   82.4% oracle the reader ceiling and inferred that 80.8% sitting 1.6 points under it meant retrieval had
   little left to buy. arXiv:2610.30755 retires that inference: a naive raw-RAG pipeline reads **87.53** with a
   GPT-4o-mini reader, five points _above_ the oracle. So 82.4 was one configuration and not a bound. The gap is
   still not all retrieval, but the reason now has to come from a measurement — same hits, different reader,
   recall held constant — rather than from a seat under an oracle.
4. **The reader axis is larger than the gap, and a second argument now agrees with it.** Mastra's own ablation
   moves one memory system from 84.23% to 94.87% by changing only the reader — a 10.6-point single-variable
   delta against the 4.8 points this project needs. And Raw-RAG reaches 87.5% with a mid-tier reader using this
   project's own shape: raw turns, dates, hybrid retrieval, no rewriting. Two independent lines, one conclusion:
   a reader swap is its own increment, measured, never assumed into a memory result. Judge prompts stay fixed at
   the benchmark's own either way.

The category split is where the deficit was, and as of §236.152 there is no category under its threshold.
Knowledge update is at <!-- reading:S2 -->97.9% multi-session at <!-- reading:S3 -->89.0% and temporal
reasoning at <!-- reading:S4 -->94.9% — all three above, and the one that held the whole deficit for a dozen
rounds (multi-session, 83.7% at `raw`) is now 4.5 points above its threshold. **That is a rendering, not a
mechanism**: `48098500569` and `44017278305` are the same arm printed two ways, and the adoption that priced
the second way (`45543010618`) read `MR +6.20` on the pair. The four capability deltas sum to the overall one
(+2.33 x 150 + 5.78 x 121 − 1.74 x 72 − 0.20 x 127 over 500 = **+1.80 points**), which is the check that the
category rows and the headline row are the same dispatch rather than two.

`S3` stays an `aim` and does not become a `gate`, unlike `S1`, and the difference is the row's own resolution:
121 questions at p = 0.895 resolves **7.8 points** (`capability-ledger.py`'s floor for this denominator), so a
gate at 85.0 would sit 4.5 points from the reading — inside one floor of the same configuration — and would
fire on noise rather than on a regression. The promotion rule for this row is therefore stated rather than
implied: it becomes a gate when a second reading of the shipped arm lands above 85.0, or when the margin
exceeds the row's floor. `S1` was promoted at a 0.05-point margin for the opposite reason — it is the headline
claim, and a headline that cannot fail is the row this matrix exists to prevent.

**How the current value was reached, because it changed this round.** The reading is now the mean of four runs
of the registered arm *rendered by form* (`48098500569`: 465 / 470 / 461 / 465), where it was the mean of four
runs of the same arm rendered raw (`44017278305`: 456 / 454 / 458 / 457). Two categories moved up and one moved
down — `IE` 92.17 → 94.50, `MR` 83.68 → 89.46, `KU` 92.36 → 90.62, `TR` 94.69 → 94.49, `ABS` 100 in both —
and the `KU` loss is the one the adoption's own pair recorded (−1.39 on 72 questions, `p = 0.0452` overall), so
the two files agree about which route paid. The previous configuration's numbers are kept in
`previousConfiguration` in the evidence file rather than overwritten, so a reader can see what moved instead of
only where it landed.

### 5.2 The reranking axis, where no grade-A figure exists

The one component of the strongest published pipeline this arm has never had at all is the cross-encoder rerank
stage, and it is the axis where the literature is least comparable. Nobody publishes a cross-encoder ablation on
LongMemEval-S, so there is no grade-A row to place beside ours and no grade-B row either. What exists is
RAW-RAG's own ablation on **their** 20,000-sample set: removing the reranker takes them from 48.32 to 44.40,
**−3.92 points**, more than any mechanism they _added_. Different corpus, different window unit, different
`k` — so the figure is **grade `C`**: it may motivate the increment and it may price the mechanism, and it may
not appear in a claim of the form "we are behind them by 3.92". The row is attached to `S7` with that grade
rather than omitted, because a comparison that says what it cannot support is more useful than silence.

## 6. The methodology that produced these numbers

Five rules, each of which was learned by breaking it:

1. **One run is a direction, two runs are a conclusion.** Every reading quoted here is a mean of at least two
   runs, or is deterministic and re-executable to the byte.
2. **Check the dispatched configuration before reading the score.** An empty field once meant "product default"
   rather than "adopted configuration", and the difference was eleven fields and a 482/500 refusal rate.
3. **An injection must be single-variable.** Changing a gate and a prompt in one step makes both readings
   unattributable, which is why the relation gate landed with the prompt untouched.
4. **Unmeasured is not zero.** Absence has its own status (`unrun`), its own note, and its own line in the
   report.
5. **Fixing a measurement must bring the original number back, not move the threshold to meet the code.** When
   `stripComments` failed to recognise a regex literal, the census denominator lost one row; the fix restored
   319 rather than re-baselining to 318.

## 7. Running it

```bash
node tools/acceptance-check.mjs            # the table; exits 1 on a broken gate
node tools/acceptance-check.mjs --json     # the same, machine-readable
node tools/docs-crosscheck.mjs             # every reading marker against the code
node tools/docs-crosscheck.mjs --list      # the markers a document should carry
node tools/assumption-ablation.mjs         # the controlled set, verbose
```

The two checkers are wired into `pnpm check`. `--strict-unrun` turns an absent reading into exit 2, which is
the flag a release uses and a normal check does not: during ordinary work, one unrun benchmark should not stop
the other sixteen criteria from being enforced.

`docs-crosscheck` reports three counts rather than one, because a bare checkout and a full one are different
environments: **verified** (a value was computed and matched), **skipped** (no value here — the evidence for
that criterion lives in the paired documents repository) and **mismatched** (both existed and disagreed). Only
the third fails. Reporting the middle one is what stops a CI run without the documents repository from
"passing" while silently comparing nothing, and it is also what stops it from failing twelve documented
numbers for a reason that has nothing to do with the numbers.
