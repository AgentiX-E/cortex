# Audit: the issue #1 effect experiment was authorized on a false premise

**Recorded 2026-12-06, before any paid dispatch.** The user asked two questions
that forced a re-examination of the plan: (1) does the host side need a human?
(2) if not, why can the experiment not be part of the EvalHarness and driven by
the agent itself? Answering honestly required reading the source rather than
defending the previous plan. This document records what was found, what was
wrong in the previous reasoning, and what must be wired before a paid dispatch
is legitimate.

## 1. The host does not need a human — the previous framing was wrong

`adoptionOf` in `packages/cortex-core/src/feedback/adoption.ts` is a pure,
deterministic, offline text function. Its entire input is:

```ts
export type AdoptionInput = {
  readonly answer: string;
  readonly turns: readonly string[];
};
```

There is no `correct`, no `groundTruth`, no score label. The function computes
the best single-turn coverage of the answer's content tokens. It requires no
model, no network and no human judgement. A previous progress note described
gate 3 as "the repository-external host side" and asked the user whether a real
host integration existed. That was a misleading use of the word *host* (which
in this project means the consuming application, a machine component) and an
overly conservative framing. Corrected here: the host is a machine component,
the signal is machine-computable, and the experiment can live inside the
harness.

## 2. The real blocker in the pre-registration is in-sample circularity

`docs/PREREG-LEARNING-LOOP-EFFECT.md` §2.1 rejects feeding the evaluator's
`correct` verdict back as feedback and re-testing accuracy on the same answers.
That is circular. Using `adoption` (lexical coverage of the shown turns) is
structurally different from `correct`, so it does not embed the label. But a
naive harness wiring — compute adoption from the harness's own answer+turns,
fit the calibrator, then measure a paired delta on the same answers — is an
isomorphic in-sample leak: the fitted threshold rewards turns that already
explained answers, so the delta is contaminated.

The correct design is a held-out split: fit the calibrator on one half of the
roster, measure the paired delta on the other half. That can be implemented in
the harness, by the agent, with zero human involvement.

## 3. A deeper blocker was found: the harness does not wire the learning loop

Before building the held-out instrument, the harness was audited to check that
it can run a `learning: on/off` paired arm at all. It cannot, in its current
state. Evidence:

| Gap | Evidence (file:line) | Consequence |
| --- | --- | --- |
| The arm does not construct systems | `bench-memory-arm.ts:9-16` states it "takes both systems already constructed"; `run-ablation.ts:1131` builds `CortexMemory` without `learning` or `calibratedRetrieval` | the feature arm holds no loop, so it cannot produce post-hoc feedback |
| The public install entry has no learning option | `assemble.ts`'s `AssembleOptions` field list contains no `learning` / `calibratedRetrieval` | the product-side wire cannot be reached from the documented installation path |
| The reach gate's decision point is permanently closed | `learning-loop-effect-reach.py:75-86` requires `abstentionReasons.threshold > 0`; the archived arm has zero threshold declines; `packages/cortex-eval` has no `learning` / `calibratedRetrieval` call site (except comments) | no calibrated decision can move, so a paired delta is unattributable |

This is the mirror image of note 16 (no eval→product split): the product side
has a complete learning loop (wired in §213), but the evaluation side cannot
see it. This is a real, zero-cost engineering gap — not a reason to spend.

## 4. Decision recorded before acting

- The ¥3.57 paired dispatch is **not authorized** on the current tree. Spending
  it before the harness can produce a threshold decline would buy an
  unattributable delta — waste, under notes 8 and 17.
- The previous recommendation to "dispatch directly in step two" was based on
  the false premise that the product-side wiring made the experiment runnable.
  It did not: that wiring is opt-in and no harness opt-in exists.
- Zero-cost work first: (a) give `CortexMemory` a machine-host bridge that,
  when opted in, records the adoption of its own answer against the turns it
  was shown; (b) wire the harness construction layer to inject the loop and the
  calibrated gate; (c) build the held-out split instrument and freeze the
  criteria in the pre-registration before reading any result; (d) only then,
  with the reach gate genuinely open, authorize the paid dispatch.

## 5. Zero-cost work landed this round: the held-out split instrument

Before touching the harness, the in-sample guard itself was built and frozen:

- `tools/heldout-split.mjs` — deterministic fit/measure split keyed on
  `questionId` (FNV-1a 32-bit parity), recomputing every adoption reading with
  the real compiled `adoptionOf`. It reports per-half cells, Platt classes,
  fittability, and the `helpful == adopted ≠ correct` data relation.
- `tools/__tests__/test_heldout_split.py` — 8 tests covering exact partition,
  disjointness, determinism, reorder-invariance, per-half fittability, and the
  no-`correct`-in-verdict relation. Three reverse mutations each broke exactly
  their target: index-based split (reorder test), verdict-from-`correct`
  (relation test), and fit/measure overlap (disjoint + partition tests). All
  restored; 8/8 green.
- `docs/PREREG-LEARNING-LOOP-EFFECT.md` §2.4 and criterion E6 — the split, its
  key, its invariants and the no-re-fit rule were written BEFORE any effect
  reading, so moving the boundary after seeing a number voids the registration.
- Wired into `pnpm test:tools` (already discovers `tools/__tests__`), so the
  guard runs in CI, not just locally.

This is the part of the effect experiment that can honestly be advanced at zero
cost. The harness wiring (§4 steps a–b) and the paid dispatch (step d) remain
blocked and are recorded as P1–P3 in the Chinese tracking report.

## 6. Honesty statement

This audit reverses part of the previous round's plan at the moment the user
had already authorized the spend. That is deliberate: note 13 requires
re-checking the direction rather than persisting down a wrong path, and note 8
requires resisting waste. Admitting that "dispatch now" would waste ¥3.57 is
cheaper than the dispatch itself. No number, no SOTA claim and no issue closure
is asserted by this document.
