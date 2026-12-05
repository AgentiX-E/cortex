# Design: a deterministic, host-observed adoption signal (issue #1 gate 3)

> External design document (English only). This supplies the last missing input
> to the learning loop: a post-hoc score the consuming host actually observed,
> computed with no model and no network from data the host already holds.

## 0. Verdict first

`DESIGN-VERIFIABLE-SCORE-PROVENANCE.md` made gate 3 provable from a data relation
instead of a self-reported string. But provenance needs a post-hoc score to
compare against the read-time utility, and nothing in the product produced one:
`MemoryLearningLoop.recordFeedback` accepts a `FeedbackEvent.score`, but a host
had no defined way to derive an honest value. The tempting shortcut — reuse the
evaluator's `correct` — is circular and explicitly rejected by
`PREREG-LEARNING-LOOP-EFFECT.md` §2.1: fitting on the answer's verdict and
re-testing accuracy on the same answers cannot attribute a delta.

This design adds `adoptionOf` in `cortex-core`: a deterministic, no-LLM reading
of how much of the produced answer is explained by a single retrieved turn. It is
the product form of a measured distinction — MERIT (arXiv:2609.05441) found a
reader acts on a correctly retrieved value only ~55% of the time, and TIDE
(arXiv:2609.37544) found a retrieved item that did not change the decision earns
no credit. Adoption and correctness are different quantities; this is the former.

No answer path changes. No accuracy, cost, or SOTA number moves. No experiment is
dispatched. This is product maturity: a host can now supply the signal gate 3
was designed to verify.

## 1. Why the signal is structurally non-circular

```ts
export type AdoptionInput = {
  readonly answer: string;      // what the host produced
  readonly turns: readonly string[];  // what the reader was shown
};
```

There is no `groundTruth`, no `correct`, no label field. A caller cannot smuggle
the evaluator's verdict into the signal because there is nowhere to put it — so
"the answer was right, therefore the memory was adopted" is unrepresentable. The
verdict signal a host records is derived from adoption itself
(`adopted → helpful`), never from whether the answer matched gold.

## 2. What the score means

Content tokens are letters/digits (Unicode), lowercased, with grammatical
stopwords removed and length > 2 (pure numbers are kept: an answer `42` must be
attributable). For each retrieved turn, coverage is the fraction of the answer's
content tokens present in that turn on word boundaries (`42` is not borrowed from
`142`). `score` is the **best single-turn** coverage:

- one turn explaining the whole answer → `adopted` (score 1);
- tokens spread across turns with no single explainer → `partial` (the reader
  may have synthesised from its own knowledge), never union coverage;
- no answer content → `no-content-tokens`; no turns → `no-evidence`.

The result also returns `bestTurnIndex` so the host can attribute the verdict to
a memory id for `recordFeedback`; `-1` means no turn explained the answer and no
credit should be assigned. Every field is a fact about the inputs; a zero is
never ambiguous between "no answer", "no evidence", and "genuine low adoption".

The function is pure, total, deterministic, and never mutates its inputs.

## 3. Package layout and dependency direction

```
packages/
  cortex-core/
    src/feedback/adoption.ts              # NEW: adoptionOf — pure, no-LLM
    src/__tests__/adoption.test.ts        # NEW: 10 TDD tests
    src/index.ts                          # + export adoptionOf + 3 types
  cortex-memory/
    src/learning-loop.ts                          # + recordAdoption bridge
    src/__tests__/adoption-feedback-loop.test.ts  # NEW: 3 end-to-end tests
    src/__tests__/adoption-bridge.test.ts         # NEW: 6 product-bridge tests
tools/
  adoption-census.mjs                    # NEW: zero-cost artifact census
  adoption-census-fixture.json           # NEW: committed real-data rows (CI-safe)
  __tests__/test_adoption_census.py      # NEW: 7 pytest guards
docs/
  DESIGN-HOST-OBSERVED-ADOPTION.md       # this document
```

Dependency direction is unchanged: `cortex-core` owns the pure reader; the host
composes it with `cortex-memory`'s loop; the tool reads the compiled core over an
archived artifact. No new cross-package edge.

## 4. Zero-cost feasibility evidence

`tools/adoption-census.mjs` runs the real compiled `adoptionOf` and
`scoreProvenance` over archived data (no runner, no model, no network): the
full 150-question ablation report when present locally, and a committed
10-row fixture extracted from it for CI, where the 87 MB report is gitignored
and absent. The fixture keeps all four 2×2 cells populated, so orthogonality
and both Platt classes stay provable in a clean checkout. It establishes two
facts that must hold before a paid experiment is worth considering:

| Fact | Reading |
| --- | --- |
| Adoption is orthogonal to `correct` | 2×2 cells: adopt+correct 131, adopt+wrong 1, not-adopt+correct 14, not-adopt+wrong 4 — off-diagonal 15, so adoption is not `correct` relabelled |
| Adoption drives verifiable provenance | 148/150 labelled verdicts diverge from the read-time utility → `source: host-observed`, `divergent > 0` |
| Calibratable | verdict classes helpful 132 / misled 18 — both Platt classes present |
| Non-circular | verdict derived from adoption; a guard asserts `helpful == adopted ≠ correct` |

The end-to-end test drives the real `MemoryLearningLoop` with real archived data
and confirms a host can emit `host-observed` provenance from the product entry.

## 5. The product bridge: `MemoryLearningLoop.recordAdoption`

The census and the end-to-end test both hand-built a `FeedbackEvent` from an
adoption reading, duplicating the threshold (0.5) and the reason-to-signal rule.
That was a gap: the document promised a host could supply the signal, but the
product offered no entry point. `MemoryLearningLoop.recordAdoption(input, verdict)`
is that entry. A host passes what the reader produced (`answer`) and was shown
(`turns`); the loop computes `adoptionOf`, maps the reading to a validated signal,
and records it through gap 1's append-only ledger. It returns the `Adoption` so
the host can attribute credit to `bestTurnIndex`.

The mapping is deliberate about the two kinds of zero:

- `no-content-tokens` (the answer had nothing attributable) and an **empty** turn
  list (no evidence was shown) are `neutral` — a misled verdict there would be a
  negative signal the host never observed;
- a **non-empty** turn list that did not explain the answer is a genuine `misled`
  verdict. The `reason` string alone cannot distinguish those cases, so the
  bridge passes `hadEvidence = turns.length > 0` explicitly.

The verdict input has no `correct` or ground-truth field, so the evaluator's
label cannot enter the chain. A non-finite or out-of-range threshold is rejected
rather than silently defaulted. This bridge also gives the three exported
adoption types a real product caller, resolving the export-census finding
without recording them as orphans. It is additive: a host that does not call it
pays nothing and the default answer path is byte-identical.

## 6. What is NOT claimed

- This is a feasibility signal, not the product's default read-time utility. The
  census uses evidence volume as a read-time proxy to prove the data relation;
  a deployed host supplies its own gate value function.
- No accuracy, cost, or SOTA number moves. No dispatch is authorized by this
  document alone — gate 2 (threshold declines) and gate 1 (interval) still apply,
  and E1–E5 remain fixed.
- The signal is deterministic lexical reuse, not semantic entailment. A reader
  that paraphrases without token reuse reads as low adoption; this is a known
  limitation, stated rather than hidden.

## 7. Test discipline (TDD, strict)

| Module | Tests | Reverse mutations that were caught |
| --- | --- | --- |
| `adoption.test.ts` (core) | 10 | union-vs-best-turn (2 red); drop numeric exception (1 red); substring instead of word boundary (1 red) |
| `test_adoption_census.py` (tool) | 7 | verdict from `correct` (1 red, after strengthening); adoption=`correct` (1 red); hardcode `host-observed` (1 red) |
| `adoption-feedback-loop.test.ts` | 3 | end-to-end product reachability |
| `adoption-bridge.test.ts` (memory) | 6 | drop neutral guard (1 red); invert threshold comparison (4 red); drop threshold validation (1 red) |

Two test defects were found by the mutation discipline and fixed rather than
waved through: a numeric token `42` was wrongly dropped by a length floor, and a
census assertion trusted a `verdictSource` string until a mutation proved it
could lie — it was replaced with a data relation (`helpful == adopted ≠ correct`).
Coverage target: every changed statement/branch/function/line at ≥95% (goal
100%), no mocks — real archival data, real compiled core functions, real loop.
