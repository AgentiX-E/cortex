# Layered memory context: L0-L3 as views, a partitioned prompt, and explicit cache pricing

**Status:** implemented at zero cost, with two paid steps read. The L2 record contract,
the extractive producer and the deterministic L3 fold are in `packages/cortex-memory/src/layers.ts`; the
stable-prefix partition with optional instruction relocation is in `layer-prompt.ts`; the isolated,
provenance-aware summary and profile surfaces are in `layer-store.ts`; the trace/quota contract is in
`layer-trace.ts`; the model-backed L2 producer is in `layer-model.ts` (opt-in; the extractive producer
stays the default); the end-to-end navigation block and its composition factory are in
`layer-navigation.ts`. Both surfaces are registered in `DisclosureSession`'s erasure census (counts
`summaries` and `profiles` on `ErasureRecord`). The paid steps are the 50-session DeepSeek sample
(`tools/l2-summary-sample.mjs`, hard cap 2 CNY) and the registered end-to-end re-dispatch `Z4B`
(`cortex-docs/docs/PREREGISTRATION-Z4B-LAZY-L2.md`, run `51877707958`): the model producer read
**94.60%** against the registered arm's 94.55% (pooled 1,892/2,000 against 1,891/2,000; question-level
McNemar p = 0.8506; `MR` 90.50% against 89.05%, p = 0.5811) at 6,976 prompt tokens per question against
5,947 and 15.1448 CNY published against 10.0718, so it is **not adopted** -- the default remains
`l2Summaries: off` and the model producer stays opt-in. T2 of `PLAN-TENCENTDB-AGENT-MEMORY-ADOPTION`
(in `cortex-docs`).

## 1. What this document decides

The adoption plan names four things to take from TencentDB-Agent-Memory's data contract and one
boundary to keep. This document covers the layering and prompt partition:

1. **L0-L3 are views over records this repository already has or already knows how to produce**, not
   a second corpus abstraction. L0 is the admitted turns; L1 is the atom the extraction path already
   derives (`DESIGN-EXTRACTION-PATH.md`); L2 is one summary per session; L3 is a long-lived profile
   derived from L1 records of declared kinds. L2 and L3 are the only new record kinds.
2. **The prompt is split into a stable prefix and a dynamic suffix**, in that order, so a provider's
   prefix cache has something to hit. The current prompt order (`EVIDENCE`, then `QUESTION`, then the
   instructions) is unchanged by default; the partition is an opt-in option and the legacy prompt is
   byte-identical without it.
3. **Cache credit is a parameter, not an assumption.** The cost of a partitioned prompt is computed
   from `SpendRates` (`cacheHitCnyPerMillion` / `cacheMissCnyPerMillion` / `outputCnyPerMillion`)
   supplied by the caller. No default rate is baked into the product.
4. **Every derived record is erasable and isolated by the same contracts as the turn it came from**:
   `DisclosureSession` for erasure, `IsolationContext` for tenancy. A layer that cannot be forgotten
   through the turn is not allowed to exist.
5. **Deadlines and refusals are data.** A recall that runs out of time or budget returns a structured
   `LayerError`, the same shape as a refused retrieval, instead of throwing into a session.

## 2. What the layers are, and what they are not

| layer | existing record or producer                                        | what changes in T2                                                                                                | what does not change                                                                                                   |
| ----- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| L0    | `AdmittedTurn` (`admission.ts`), verbatim, `buildPrompt`           | nothing; it remains the ground truth every derived record cites                                                   | the registered arm still answers from L0                                                                               |
| L1    | `Atom` from `triage/proposer.ts`, produced by `ExtractionPipeline` | nothing in the producer                                                                                           | the atoms are already opt-in (`extraction`), memoised by wording and prompt version, and counted in the erasure census |
| L2    | none yet                                                           | a `SessionSummary` produced per session by an injected `summarize` call, memoised by `(sessionId, promptVersion)` | no session summary exists in the prompt today                                                                          |
| L3    | none yet                                                           | a `Profile` folded from L1 atoms whose `kind` is declared as a profile kind                                       | no profile exists in the prompt today                                                                                  |

The distinction that keeps this from becoming a second memory: **a layer record is a projection with
provenance, never an independent store of truth.** Each record carries the ids of the L0 turns it was
derived from. A record whose provenance is empty is refused at construction, for the same reason an
atom without a span is refused: an uncitable projection cannot be checked and cannot be erased.

### 2.1 Why L2 and L3 are not produced at ingest either

`DESIGN-EXTRACTION-PATH.md` §8 records the correction that moved L1 from ingest to render time and
made it a measurement about the text a reader actually prints. L2 and L3 would be worse at ingest:
a long-conversation haystack holds hundreds of sessions, most of which no question reads. The
producer is therefore lazy and memoised, keyed by `(record key, promptVersion)` exactly like the
atom cache, and the key carries the prompt version so two prompts cannot share entries.

### 2.2 What L3 is allowed to fold

L3 reads L1 atoms, not turns. A fold over atoms is deterministic and costs no model call; an L3 that
needed its own synthesis model would be a third extraction prompt with its own fidelity reading,
which this design does not authorise. If a later arm needs synthesis, it is a new registration, not
a parameter of this one. In the same way L2 is one call per session and carries its own prompt
version, model id and source turn ids in the artifact.

## 3. The contracts

These are the shapes the implementation must hold to; names are proposals.

```ts
export type MemoryLayer = 'l0' | 'l1' | 'l2' | 'l3';

export interface DerivedRecord {
  readonly layer: Exclude<MemoryLayer, 'l0'>;
  /** Stable key within the layer: an atom key, a session id, or a profile slot. */
  readonly key: string;
  readonly text: string;
  /** L0 turns this was derived from. Empty is refused. */
  readonly sourceTurnIds: readonly string[];
  /** Part of the cache key and reported on the artifact. */
  readonly promptVersion: string | null;
  readonly tokenizerId: string;
  readonly tokenizerVersion: string;
}

export interface LayerBudget {
  /** Per-layer character ceilings for the delivered prompt, declared by the arm. */
  readonly chars: Partial<Record<MemoryLayer, number>>;
  /** Characters the partition may spend on the stable prefix. */
  readonly stableChars: number;
}

export interface LayerDeadline {
  /** Milliseconds a recall may spend in each layer before it is refused as a timeout. */
  readonly ms: Partial<Record<MemoryLayer, number>>;
  readonly signal?: AbortSignal;
}

export type LayerError = {
  readonly kind: 'timeout' | 'budget' | 'provider' | 'refused';
  readonly layer: MemoryLayer;
  readonly retryable: boolean;
  readonly detail: string;
};
```

A consumer switches on `LayerError.kind`, as it does on the existing refusal reasons. There is no
string matching on messages.

## 4. The prompt partition and the cache as an explicit price

### 4.1 Why the order matters more than the label

`buildPrompt` currently assembles `EVIDENCE`, then `QUESTION`, then the route's instructions. The
instructions are the only block that is constant across the questions of one route in the legacy
prompt, and they sit **after** the text that changes with every question — so no provider prefix
cache can hit on them. A block called "stable" that is printed second is not stable for the cache;
the partition therefore changes the order for the partitioned arm only:

```
[stable]   persona (L3), scene navigation (L2 titles), instructions
[separator]
[dynamic]  evidence (L1 atoms or L0 turns), question
```

The separator is a fixed line so the boundary is visible to a reader and the stable block's digest is
defined over its own bytes. Two fields travel with every prompt:

- `stableDigest` — FNV-1a over the stable block, so a hit-rate claim can be checked against whether
  two requests actually shared a prefix;
- `promptDigest` — the existing whole-prompt digest, unchanged, so a partitioned arm and a legacy arm
  are distinguishable in a reading.

The legacy prompt is not reordered: absent the partition option, `buildPrompt` returns the exact
bytes it returns today, and that byte identity is the gate.

**Implementation note.** `partitionedBuildPrompt` in `layer-prompt.ts` spends a declared character
room on the legacy body (reduced by the stable block and `PARTITION_SEPARATOR`), then prints the
caller's stable block first and reports `stableDigest` and `promptDigest` over the bytes it actually
produced. Passing `relocateInstructions` prints the caller's block followed by the exact route
instruction bytes (`routeInstructions`) in the stable prefix and asks the builder for the dynamic body
alone (`omitRouteInstructions`); the builder still reserves the instruction's characters first, so the
priority order inside `fitToBudget` is unchanged. `buildPrompt` remains byte-identical for every caller
that does not opt in, and `routeInstructions` is the one definition of what the tail would have said.

### 4.2 The price of a cache hit is an input

The bill of a partitioned prompt is `hits * cacheHitCnyPerMillion + misses * cacheMissCnyPerMillion

- output * outputCnyPerMillion`, with the hit/miss split measured by usage (`cacheHitPromptTokens`),
not assumed from the layout. `SpendCap` already prices those two rates separately; the partition adds
  no rate constant. A claim such as "the stable block saves 30%" is therefore only meaningful beside
  the rates it assumed, and the artifact records the rates.

### 4.3 Budgets and decisions are calibrated, not constant

- Evidence width remains `planEvidenceRoom` (`width.ts`) with the registered arm's options; the
  partition does not invent a second width rule.
- Abstention and retrieval decisions remain the existing route-level gates; where a host has labels,
  the threshold is the one `fitAbstentionCalibrator` / `decideRetrievalCalibrated` fits. No layer
  introduces a literal score threshold.
- `LayerBudget` is declared by the arm and reported in the artifact. The product has no default
  budget that silently replaces a measurement.

## 5. Deadlines and structured refusals

Each layer's producer receives an abort signal built from `LayerDeadline` via `AbortSignal.timeout`,
combined with any caller signal the same way `retry.ts` builds a per-attempt signal. A layer that
exceeds its deadline contributes no record and returns a `LayerError { kind: 'timeout' }`; the recall
reports it next to the prompt it did deliver. A call refused by `SpendCap` is reported as
`kind: 'budget'` with `retryable: false`, and is not retried.

**Implementation note.** The signal is no longer only a label on the promise: `CompleteOptions` carries
an optional `signal`, the OpenAI-compatible adapter forwards it to fetch and the retry ladder treats a
fired caller signal as terminal (one attempt, no retry, exhaustion recorded), and the local and
platform adapters reject an already-aborted signal without invoking the model and drop an answer that
arrives after the abort. The model producer therefore stops paying after its deadline instead of
letting an abandoned request walk the retry budget, and a late reply is refused rather than cached.

The session sees neither exception nor empty success: it sees the delivered prompt and the list of
layer errors. That is the same contract as a refused tool call becoming an observation.

## 6. Erasure and isolation

A derived record is reachable from the turn it came from:

1. `ErasureCensus` gains one surface for L2 session summaries and one for L3 profiles, in addition to
   the extraction memo's existing surface. `DisclosureSession.forget` removes a turn, every atom whose
   provenance names it, every summary whose provenance names it, and every profile slot recomputed
   from at least one of those atoms. `held()` must read `0` after `forget()` for each surface.
2. Every record is keyed by its `IsolationContext` like any stored row (`DESIGN-TENANCY-ISOLATION.md`);
   a session summary or profile without a full scope is refused by `assertIsolation`.
3. Provenance ids are stored; source text is not. A summary or profile does not keep a copy of the
   turns it read.

Any layer implementation that cannot show these three properties is not wired into the prompt.

**Implementation note.** `DerivedRecord` carries a validated `IsolationContext` (`assertIsolation` on
construction, compared field-for-field against the request in the lazy memo, whose entries are keyed by
scope as well as `(sessionId, promptVersion)`). `createLayeredSummaryStore` and
`createLayeredProfileStore` in `layer-store.ts` are the surfaces: `put` validates the scope,
`get`/`list` go through `rowMatchesIsolation`, and each implements `TextEraser` with wording,
provenance-id and key matching so `held()` reads zero after `forget()`. Both are passed to
`DisclosureSession` (`summaries`, `profiles`) and forwarded to `CardQueue`, so `forget()` removes the
records and `ErasureRecord.removed` counts `summaries` and `profiles` beside the nine existing surfaces;
the consent prompt names both counts. A derived record also carries `promptDigest` (FNV-1a of the
producer prompt, never the text) beside `promptVersion` and the tokenizer identity, per
`DESIGN-ERASURE-PROVENANCE.md`.

## 7. What is measured, and what is not claimed

The adoption plan registers `Z4` (layered delivery and cost) and `Z5` (asset discovery token cost).
This design supplies the mechanism for `Z4` only; it creates no reading. Before any paid dispatch,
the registration fixes the arm, the population, the paired comparison, the cost ceiling and the
per-shard caps. Until then the only executable evidence is:

- byte identity of the legacy prompt when the partition is absent;
- a delivery-rate computation over a fixed transcript fixture (no model calls);
- the cost arithmetic over a simulated usage vector with declared rates.

The TencentDB report's E2 numbers (delivery 0.927, 211.9 tokens, 95% hit rate) come from its own
synthetic harness and are not a baseline this repository has measured; they are a hypothesis `Z4`
tests.

### 7.1 The arithmetic a dispatch has to face first

The LongMemEval-S population that every `S*` row is read on holds **23,867 session instances** across
the 500 question haystacks (19,195 distinct session ids), 246,750 turns and 244.6 million characters;
one session averages 10,251 characters and one turn 991. That shape prices an L2 summary produced
for every session before any question is answered:

- 10,251 characters is roughly 2,560 prompt tokens at four characters per token, plus a few hundred
  tokens of summarisation instruction; a 200-token summary adds 200 completion tokens.
- At the V2 schedule's rates (4 CNY per million miss prompt tokens, 16 CNY per million completion
  tokens) one session summary is about **0.0146 CNY**; 23,867 of them are about **350 CNY**, with no
  cache hit because every session is distinct.

That number is larger than the whole P1 dispatch and is paid before a single question is read. The
consequence is a design constraint rather than a complaint: an L2 producer must either summarise only
the sessions a retrieval step actually touches (the touch count `k` is measured in §7.3) or be
deliberately budgeted at that scale. No dispatch of this design is authorised until its cap is
approved. The arithmetic above is from the local dataset file and a stated
token approximation, not from an API call.

### 7.2 Which model, and why that number is what it is

L2 does not name a model. The producer is the `summarize` call the host injects, so the price is
whatever the host's configured provider charges. The figure in §7.1 uses the V2 schedule's provider,
Zhipu `glm-4.6`, at **4 CNY per million miss prompt tokens and 16 CNY per million completion tokens**
(DeepSeek `deepseek-chat`, the C3 schedule, is 2 and 3). The arithmetic behind **350 CNY** is:

| quantity                                                  | value         |
| --------------------------------------------------------- | ------------- |
| session instances (500 haystacks)                         | 23,867        |
| average characters per session                            | 10,251        |
| prompt tokens per session (2,563 text + ~300 instruction) | ~2,860        |
| completion tokens per session (200-token summary)         | 200           |
| cost per session at 4 / 16 CNY per M                      | 0.01464 CNY   |
| all 23,867 sessions, no cache hits                        | **349.4 CNY** |
| the same deduplicated by distinct session id (19,195)     | 281.0 CNY     |

Three facts make it that large, and none is a mistake in the arithmetic: every session is paid for
before any question is read; each session is distinct, so a prompt cache contributes nothing; and at
16 CNY per million completion tokens a 200-token summary costs 0.0032 CNY on its own. It is a blanket
ingest-time price, the one shape §1 already refuses. Cheaper shapes (the lazy row's `k` is measured in §7.3; no paid
dispatch is authorised yet):

| shape                                                                              | cost at these rates                                                                               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| lazy: summarise only the sessions a question's retrieval touches, `k` per question | 500 × k × 0.01464 ≈ 7.3·k CNY; k=3 is ~22 CNY, k=5 is ~37 CNY before the ~20% duplicate-id saving |
| all sessions, DeepSeek rates (2 / 3)                                               | 23,867 × 0.00632 ≈ 150.8 CNY (deduplicated by session id: 19,195 × 0.00632 ≈ 121.3 CNY)           |
| lazy at DeepSeek rates (2 / 3)                                                     | 500 × k × 0.00632 ≈ 3.16·k CNY; k=3 is ~9.5 CNY, k=5 is ~15.8 CNY before the duplicate-id saving  |
| deterministic extractive L2 (first/last turns or folded L1 atoms)                  | 0 CNY, no model call                                                                              |
| local model on the host                                                            | 0 CNY in API spend, host CPU time instead                                                         |

The model is not part of the contract: L2 names no provider, the host injects `summarize`, and
`deepseek-chat`'s published rates (0.2 cache hit / 2 cache miss / 3 output CNY per million, as of
2026-11-09) change the bill without changing the design. A useful consequence of the arithmetic is
that **input dominates**: a 2,860-token prompt costs 0.00572 CNY at DeepSeek miss rates while a
200-token summary costs 0.00060 CNY. Shortening the summary therefore buys almost nothing; feeding
fewer tokens (first and last turns, folded L1 atoms) or fewer sessions (lazy) is where the money is.
The full-corpus ingest shape stays refused at either provider: 150.8 or 349.4 CNY paid before a
question is read, for sessions no question may touch.

So the number is a ceiling on the worst shape, not the price of the design. `k` is measured in
§7.3 and the producer is settled by the bounded fidelity sample there; a dispatch still has to have
its cap approved, and until then nothing here authorises an L2 call.

### 7.3 What is built first, and what stays unspent

The order the arithmetic forces is: the **zero-cost producer first**. `extractiveSessionSummary`
in `layers.ts` writes a `SessionSummary` with no model call: turns in order until a declared
character ceiling is met, provenance equal to exactly the printed turns, deterministic bytes. It is
the baseline any paid producer has to beat in a paired reading, and the fallback a model producer
can degrade to. `extractiveProfiles` is the L3 counterpart: one `Profile` slot per declared atom
kind folded from L1 atoms, provenance as the ordered union of the included atoms' turn ids, and the
printed atom ids recorded beside it. It makes no model call and is deterministic and frozen.

Alongside them, `createLazySessionSummaries` implements the memo the design specifies: keyed by
`(sessionId, promptVersion)`, single-flight across concurrent questions, a failure never memoised,
and every returned record refused unless its key, prompt version, non-empty provenance, non-blank
text, matching scope and a non-blank `promptDigest` match the request. `LayerFailure` carries the
`LayerError` fields so a caller switches on `kind`. An optional `trace` (`createLayerTrace` in
`layer-trace.ts`) asks a declared quota before the call and records one content-free event per call.

`k` is now measured, not assumed. `tools/measure-lazy-reach.mjs` runs the product's lexical
`SearchIndex` over all 500 haystacks at the registered top-64 width and reports distinct sessions per
question: mean **23.15**, p50 24, p90 28, max 36; the sessions that fit a 24,000-character room at the
400-character per-turn cap are mean **23.03**. Across the 500 questions that is 10,316 distinct
session ids. At the repository's conservative guard rates (2 / 8 CNY per million, 2,860 prompt and
200 output tokens per summary = 0.00732 CNY) lazy costs **84.74 CNY** with per-question repeats and
**75.51 CNY** deduplicated; at the published 2 / 3 schedule, 73.17 and 65.20 CNY. A lazy pass is
therefore real but fivefold cheaper than the 349.4 CNY blanket ingest, and still needs a registered
cap before any dispatch.

The model producer is `createModelSessionSummarizer` in `layer-model.ts`: it wraps an injected `LLM`
and a model name, builds the transcript prompt deterministically (per-turn and transcript ceilings,
whitespace collapsed, clipped turns marked with an ellipsis), forwards the abort signal to the
provider, drops an empty reply as `refused`, clips the accepted text to the declared character
ceiling, records provenance for exactly the turns it printed, and reports a `promptDigest` over the
prompt version and template. The default memo version names the model (`llm-summary-v1:<model>`), so
two models cannot share a lazy entry, and the model id travels on the artifact through the version.
It is opt-in: nothing in the product path calls it, the extractive producer stays the default, and a
lazy model rollout still needs its own registered cap (the measured lazy pass is 75.5-84.7 CNY at
guard rates). Composition is the host's: `createLazySessionSummaries({ summarize: producer.summarize,
promptVersion: producer.promptVersion, deadlineMs, trace })`.

The end-to-end rendering path is `layer-navigation.ts`. `createSceneNavigation` turns the sessions the
delivered evidence touches into one line per session under `SCENE NAVIGATION:`; `createL2SceneNavigation`
composes a producer, the lazy memo, the trace/quota and that block into one object shared across the
questions of a run (`producer: 'extractive'` costs nothing; `producer: 'model'` requires an injected
`LLM` and a model name). The memo key is a content digest of the session's turns (`sessionKeyOf`), so
the same conversation reached by several questions is summarised once and credited as `reused`. The
block is charged to the route's room: `CortexMemory` reserves its `blockChars` ceiling from the
multi-session room before assembling evidence, and an empty block restores the whole room. `CortexMemory`
with no `l2Summaries` prints every archived prompt byte for byte, a question whose evidence carries no
session or whose summaries all failed prints the control prompt, and failures are counted by
`LayerError.kind` rather than thrown. The census (`questions`, `sessions`, `lines`, `dropped`,
`reused`, `failures`, `usage`) rides the benchmark artifact as `benchmark-l2-census.json`. Forwarding
exists on both `CortexMemoryOptions` and `AssembleOptions`, so `assembleMemory({ llm, l2Summaries })`
reaches it from the public entry point. The registered end-to-end dispatches (`Z4` and its re-dispatch
`Z4B`, in `cortex-docs`) name the paired no-L2 control, the guard-rate hard cap and the isolation/erasure
contract as their acceptance conditions. `Z4` failed its `budget` audit before the room charge above
existed; `Z4B` (run `51877707958`, 500 x 4 against the registered arm `51833999963`) passed validity and
non-inferiority but not adoption: pooled 94.60% against 94.55% (question-level McNemar p = 0.8506), `MR`
90.50% against 89.05% (p = 0.5811), `C1` 6,976 against 5,947 and 15.1448 CNY published against 10.0718, so
the default stays `off`.

The one paid step taken is the bounded 50-session fidelity sample (`tools/l2-summary-sample.mjs`,
`l2-summary-sample.yml`): DeepSeek `deepseek-chat`, 50 evenly spaced distinct sessions, hard cap
2 CNY (worst case 0.3618 CNY at guard rates), comparing term recall and number recall against the
extractive producer on the same sessions. It is a fidelity measurement about a producer, not a
benchmark reading, and the L2 producer stays extractive in any product path until a registered
dispatch says otherwise. `P1`'s second dispatch (`51498913341`) settled at 201.907181 CNY with four
shards aborted by their per-shard caps and a refused merge; the reading stands unchanged and **no
re-dispatch is planned**.

## 8. What this document refuses

| refusal                                                 | reason                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| a second corpus or store for layers                     | L0/L1 already exist; a second store would need a second erasure surface and a second isolation path with no measured gain |
| reordering the legacy prompt by default                 | every archived prompt digest describes the current order                                                                  |
| a default cache-hit rate or a hardcoded score threshold | both are host properties; the first is a `SpendRates` field, the second comes from a fitted calibrator                    |
| ingest-time generation of L2/L3                         | pays for sessions no question reads, and the extraction path already measured why lazy wins                               |
| an L3 synthesis model in this step                      | it would be a new extraction prompt needing its own fidelity reading                                                      |
