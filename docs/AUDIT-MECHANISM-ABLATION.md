# Offline Mechanism Ablation Instrument

**Status**: measuring instrument, not a runtime answer path. No accuracy, cost
or chart number in this repository changed. No model, embedder, clock or I/O is
used: every signal is injected by the caller. The instrument exists so a
DeepSeek-pinned runner is spent only on a mechanism whose reading moves in the
promised direction — it does not itself claim any accuracy gain.

## Why this exists

Three provider-agnostic arithmetic cores were replicated in earlier rounds:

- **SF-AMS** (`cortex-core/src/value/utility-survival.ts`) decides *which memory
  deserves to stay* (write/survival side).
- **HORMA** (`cortex-core/src/retrieval/evidence-reward.ts`) scores *how good a
  retrieved evidence set is* (Jaccard reward, retrieval side).
- **mem0** (`cortex-core/src/retrieval/hybrid-scoring.ts`) fuses semantic + BM25
  + entity scores into a *retrieval ranking*.

All three were exported, audited and covered to 100%, but **reachable ≠ effect**:
no harness consumed them, so their contribution to Cortex's published number
was unknown. Wiring all three into a runner blind would cost a DeepSeek A/B
dispatch (~¥20–60) with no prior directional evidence, and could move the
number in the wrong direction. This instrument supplies that prior, at zero cost.

The design is deliberately **offline**: it takes a fixed hit list and gold
evidence set, hands the identical input to the baseline and to each mechanism,
and reads back a comparable recall / Jaccard number. The only thing that differs
is the ranking or retention rule under test, so a delta is attributable to the
mechanism rather than to a model, an embedder or a clock.

## The four adapters

Each adapter delegates the arithmetic to the audited cortex-core primitive; this
module contributes only the projection from an injected evaluation instance into
that primitive's input and the read-back of its output.

### `mem0RetrievalReading(hits, options)`

Projects each hit's injected semantic score into `scoreAndRank`'s `score` field
(the field name matters — passing `semantic` instead silently scores every
candidate `0` and the pre-fusion threshold gate drops them all, which is exactly
what the reverse-mutation test kills). BM25 and entity signals are carried in
keyed maps. The baseline is the retriever's own order; the treatment is the
additive-fusion ranking. A pre-fusion semantic gate means a high BM25 cannot
rescue a below-floor semantic hit.

### `hormaRetrievalReading(candidateSets, gold)`

Scores each candidate evidence set with `evidenceRetrievalReward` (eq. 7 Jaccard
plus precision/recall), then prices the group with `groupRelativeAdvantage`.
The first set is the baseline (e.g. the shipped retriever's selection). A tight
set covering the gold with no noise scores above a padded one on Jaccard even
when precision ties — the token-efficiency signal HORMA trains for. The both-empty
vacuous case is a perfect match (J=1), never `0/0 = NaN`.

### `sfamsRetentionReading(candidates, gold, capacity, options)`

Blends salience and entity priors with `compositeImportance`, reinforces novel
memories with `diversityFactor`, applies one `survivalPotential` step with the
injected usage bits, and keeps the highest-potential memories under `capacity`
with `strategicEvict`. The baseline is the arrival-order prefix — what a
deployment with no value function would keep. An empty gold set reads as full
recall (nothing is required).

### `compareMechanism('mem0', instance)`

Reports a baseline/treatment recall delta for the reordering mechanism. It
refuses `horma` and `sfams` with a message naming the dedicated reader, because
their treatment is a reward or a retained set, not a reordered hit list — a
single generic comparator would make a reward delta readable as a recall delta.

## Method and evidence

- **Strict TDD**: 17 tests written against a missing module (RED: `Cannot find
  module`), then implemented (GREEN 17/17).
- **Three reverse mutations**, each killing only its own test:
  1. `score: h.semantic` → `semantic:` — mem0 fusion tests fail (every candidate
     gated out).
  2. HORMA group advantage on `precision` instead of `jaccard` — the
     Jaccard-vs-precision test fails.
  3. SF-AMS usage bits forced to `0` — the retention test fails.
  All restored; GREEN re-confirmed.
- **One real wiring bug caught before GREEN**: the first implementation named
  the semantic field `semantic`, but `scoreAndRank` reads `score`, so all
  candidates scored 0. The pre-fusion gate test exposed it. This is why the
  adapter is tested end-to-end rather than assumed correct from the primitive's
  own tests.
- **Coverage**: 100% statements / 100% branches / 100% functions on the new
  module; full eval package 3,924 tests pass. Thresholds are 95% per dimension
  in `vitest.config.ts`; no baseline was relaxed.
- **Census debt**: recorded under `mechanism-ablation-instrument-api` — 13
  host-facing symbols (4 functions + 9 types) with no shipped caller yet. Kept
  rather than deleted: a deployment needs to name the shapes it passes and
  reads, and deleting them would delete the instrument.

## Scope and non-claims

- This is a **direction signal**, not an accuracy result. A non-zero delta here
  justifies a registered A/B dispatch; it does not by itself update any
  published number or prompt.
- The three cores' paper figures (+9.65 F1, 1.24%–22.17% tokens, 100% recall@10)
  belong to their respective harnesses and are **not** compared to Cortex's
  93.40% — the six-tuple is not shared.
- The instrument reads archived or injected data only. It does not run a reader,
  a judge, an embedder or any external API.
- R2 path A (`zhipu:glm-4.6` reader) remains frozen; this instrument touches no
  provider and no credential.

## Next

Only mechanisms with a non-zero instrument delta are promoted to a runner: a
fixed `deepseek-chat` reader + judge A/B pair, one control and one treatment arm
per promoted mechanism, with the delta read back before any product wiring or
number change. A mechanism whose instrument delta is zero is not dispatched.
