# Design: verifiable feedback-score provenance (issue #1 gate 3)

> External design document (English only). This closes the last mile of the
> pre-dispatch reach gate: turning the `score_provenance` check from a
> self-reported claim into a fact derived from the product's own state.

## 0. Verdict first

The `feedback -> credit -> calibration` chain is implemented, tested and wired to
the sole machine abstention point (`DESIGN-LEARNING-LOOP-WIRING.md`). What remained
was a **decorative gate**: `tools/learning-loop-effect-reach.py` authorized the
¥3.57 paired experiment whenever a report carried the string
`learningConfig.scoreSource: "host-observed"` (or a CLI `--score-source` override).
That string is a claim. A runner could write it while its calibration score was
still the fixed decision-time prior `confidence * sourceTrust * recency` — fitting
and deciding on the same utility is circular (issue #1 gap 2), so the delta of a
paid dispatch would be unattributable. This is the same class of defect §10.10 paid
a round for with an inert `retrievalThreshold`: a check that confirms a label, not
a fact.

This change makes provenance **verifiable** and keeps the honest default. No
accuracy, cost, or SOTA number moves; no answer path changes byte; the archived arm
still reports `closed`. It is product correctness, not an effect claim.

## 1. The discriminator: a data relation, not a claim

Two numbers already exist in the product, owned by `MemoryLearningLoop`:

| Number | Where | Meaning |
| --- | --- | --- |
| `ReadEvent.score` | `observeRead` read windows | utility the reader saw at decision time (the prior) |
| `FeedbackEvent.score` | `recordFeedback` ledger | utility the host observed after the task |

Comparing them per memory gives a fact no caller can assert by fiat:

- a labelled verdict (`helpful | misled`) whose score equals **every** read-time
  score of that memory is circular — the host fed the prior back unchanged;
- a labelled verdict whose score **differs from at least one** read-time score
  proves an external observation (adoption, task outcome, a correction) entered
  the chain.

This is the TIDE principle (arXiv:2609.37544): a retrieved item that did not change
the decision earns no credit; only divergence is real signal. It is also the
product form of the MERIT finding (arXiv:2609.05441) that retrieval quality and
adoption of the retrieved value are different quantities.

## 2. Package layout and dependency direction

```
packages/
  cortex-core/
    src/feedback/provenance.ts   # NEW: scoreProvenance(events, reads) pure function
    src/__tests__/feedback-provenance.test.ts   # NEW: 6 TDD tests
    src/index.ts                 # + export scoreProvenance, type ScoreProvenance
  cortex-memory/
    src/learning-loop.ts         # + MemoryLearningLoop.scoreProvenance()
    src/__tests__/host-adoption-provenance.test.ts  # NEW: 4 TDD tests
tools/
  learning-loop-effect-reach.py  # consume structured scoreProvenance; no bare-string flip
  __tests__/test_learning_loop_effect_reach.py     # + 5 tests
docs/
  DESIGN-VERIFIABLE-SCORE-PROVENANCE.md  # this document
```

Dependency direction is unchanged: `cortex-core` owns the pure classifier;
`cortex-memory` composes it over state it already holds; the Python instrument
consumes the emitted census. No new cross-package edge, no runtime dependency.

## 3. The classifier (`cortex-core`)

```ts
export type ScoreProvenance = {
  readonly labelled: number;     // helpful | misled; neutral is unlabelled
  readonly comparable: number;   // labelled verdicts with a matching read
  readonly divergent: number;    // comparable verdicts differing from a read score
  readonly unmatched: number;    // labelled verdicts with no read event
  readonly source: 'host-observed' | 'fixed-prior' | 'unverifiable';
};

scoreProvenance(events: readonly FeedbackEvent[], reads: readonly ReadEvent[]): ScoreProvenance;
```

Rules:

1. pair by `memoryId` (arrival order is not time order — a later-flushed window
   may still be valid);
2. neutral verdicts never count as labels (no calibration signal);
3. a verdict is `comparable` only if its memory appears in at least one read;
4. `divergent` requires `Object.is` inequality against at least one read score,
   so `-0`/`+0` and `NaN` cannot masquerade as equality;
5. `source = 'host-observed'` iff `divergent > 0`, else `'fixed-prior'` if any
   verdict was comparable, else `'unverifiable'`.

The function is pure: same inputs, same census, no clock, no network, no mutation.

## 4. The product accessor (`cortex-memory`)

`MemoryLearningLoop.scoreProvenance()` collects every read from `#windows` and
every verdict from `#ledger` and calls the core classifier. It is the one object
that can answer the question without trusting a report: it owns both halves of
the fact. A host calls it **before** authorizing a paid run; a runner that merely
writes `scoreSource: "host-observed"` proves nothing.

## 5. The gate instrument (`tools/learning-loop-effect-reach.py`)

`_gate_score_provenance` now reads `learningConfig.scoreProvenance` first:

| Evidence | Result |
| --- | --- |
| `source: host-observed` and `divergent > 0` | reachable (`non-circular`) |
| `source: host-observed` and `divergent == 0` | closed (`claimed-without-divergence`) |
| `source: fixed-prior` | closed (`circular`) |
| structured object with no comparable reads | closed (`unverifiable`) |
| only a bare `scoreSource` string in the report | closed (`unverifiable`) |
| explicit CLI `--score-source host-observed` override | reachable (informed escape hatch, preserved for legacy reports) |

The CLI override is deliberately retained: it is an explicit, informed assertion
by the operator, not a silent self-report embedded in an artifact. Every other
report path now requires structured evidence.

## 6. Byte-identity and honest boundaries

- No answer path changed: `scoreProvenance()` is an additive accessor; nothing
  calls it on the default route.
- The archived arm (`45923435343`) has no structured provenance and stays
  `closed` — correctly — so the E1–E5 dispatch is still not authorized.
- A host claiming `host-observed` with zero divergence is refused, so the two
  fields of the structured object cannot be played against each other.
- No effect is measured here. Closing issue #1 still requires a real host to
  supply divergent post-hoc verdicts and run the paired dispatch.

## 7. Test discipline (TDD, strict)

Written RED before implementation, then GREEN, then three reverse mutations each
breaking exactly its target test:

| Module | Tests | Mutations that were caught |
| --- | --- | --- |
| `cortex-core` classifier | 6 | neutral counted as label (1 red); equality inverted (2 red); unmatched counted as comparable (1 red) |
| `cortex-memory` accessor | 4 | drop reads (2 red); drop feedback (2 red); hardcode `host-observed` (3 red) |
| reach-gate Python tool | 15 | bare claim opens (2 red); zero-divergence opens (2 red); ignore structured (3 red) |

Coverage target: every changed statement/branch/function/line at ≥95% (goal
100%), no mocks — real ledger, real read windows, real Platt fit, real subprocess
invocations of the instrument.

## 8. Why this is not SOTA work

This is product maturity (note 9/16 of the operating discipline): it guarantees
that the evaluation-side capability can only be reached by a product-side host
that actually supplies an external signal. The SOTA gap (Cortex 93.40% vs
ContextStream 96.8%) is unchanged here; the competing mechanisms worth replicating
(SAGE/TIDE adoption credit, StaleBench symmetric keying) are recorded in the
internal tracking report for a separately registered experiment.
