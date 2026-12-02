# Strategic Forgetting: dynamic utility survival (SF-AMS replication)

**Status**: architectural replication, arithmetic core only. Not wired into the
shipping value function; the accuracy gain is a hypothesis, not a published
figure. No accuracy, cost or chart number in this repository changed.

## Why this exists

Issues #1's feedback → credit → calibration chain made the memory value learn
from post-hoc verdicts, and four audit rounds hardened its correctness
(arrival-order attribution, empty-candidate abstention, untrusted-event
validation). Those are boundary fixes. The next real gain is architectural: a
value that evolves from usage, redundancy and entity-consistent structure rather
than a fixed `confidence × sourceTrust × recency` prior.

SF-AMS (Ning Yang et al., *SF-AMS: Strategic Forgetting for Structured Memory in
LLM Agent*, [arXiv:2607.22562](https://arxiv.org/abs/2607.22562), 2026) reports
consistent gains over LightMem, Mem0 and A-Mem on LoCoMo and LongMemEval-s, with
the largest at **+9.65 F1** on multi-hop reasoning (Qwen2.5-7B), **+6.91 F1** on
temporal reasoning (GPT-4o-mini) and **+6.53 F1** on open-domain tasks. The
claim is that modelling memory importance as a *dynamic utility signal* is what
buys the gain, and that this transfers across backbones. Those numbers are the
paper's harness and are **not** compared to Cortex's 93.40% — the six-tuple is
not shared. The value here is the mechanism shape, which is what this module
replicates.

## The four formulas, faithfully

The module `packages/cortex-core/src/value/utility-survival.ts` implements the
pure arithmetic of SF-AMS. Every signal is caller-supplied, so nothing here calls
an LLM, reads a clock or performs I/O.

1. **Composite Importance Scoring (CIS)** — `I(mᵢ) = Norm(α·S(mᵢ) + (1−α)·Σₖ1ₖ(mᵢ)wₖ)`.
   Blends a task-conditioned semantic salience with structural priors for the
   entity types present. `α` is host-tunable.
2. **Normalisation** — `Norm(xᵢ) = (xᵢ − min)/(max − min + ε)`. Maps raw scores to
   `[0,1]` over the current memory set. **The ε is load-bearing**: with a single
   candidate or a tie, `max − min` is zero and the obvious implementation yields
   NaN; a NaN potential survives every later `max(0, …)` and silently poisons
   the store. With ε, a tie collapses to zero relative advantage, not NaN.
3. **Diversity factor** — `Ψ_div = 1 + α_div·tanh(β·(τ − Sim))`. Novel memories
   (similarity below τ) are reinforced above 1; redundant ones are penalised
   below 1. `tanh` keeps the result strictly inside `(1−α_div, 1+α_div)`.
4. **Survival potential** — `Φᵢᵗ⁺¹ = max(0, Φᵢᵗ + I(mᵢ)·Γ_usageᵗ·Ψ_div − λ)`.
   A used, important, novel memory gains potential; every memory loses the decay
   `λ`; the clamp keeps potential non-negative. `Γ_usage` is strictly binary in
   the paper (used or not this step) — a fractional value would let an
   unvalidated weight through and break the bounded-potential guarantee.
5. **Strategic eviction** — under `|M| ≤ N_max`, retain the highest-potential
   memories, evict the rest lowest-first. Ties break by lowest index, making the
   outcome deterministic and auditable.

## API

```ts
import {
  compositeImportance, diversityFactor, survivalPotential, strategicEvict,
} from '@agentix-e/cortex-core';

// 1. importance for the current memory set
const importance = compositeImportance(
  [{ salience: 0.9, entityWeight: 0.2 }, { salience: 0.3, entityWeight: 0.7 }],
  { alpha: 0.6 },
);
// 2. how novel each memory is relative to the set
const psi = diversityFactor(0.25, { tau: 0.5 });
// 3. one survival step (usage is the caller's binary signal)
const phiNext = survivalPotential([0.5, 0.5], importance, [1, 0], [psi, psi]);
// 4. enforce a capacity bound
const { kept, evicted } = strategicEvict(phiNext, 1);
```

The host owns the semantics: what counts as a semantic salience, which entity
types carry prior weight, what similarity means, and which reads count as a
"use". This keeps the replication provider-agnostic — a deployment can drive it
from a Zhipu GLM embedding, an offline ONNX embedder, or a hand-built signal,
without changing this module.

## Verification (strict TDD)

- **33 tests** in `packages/cortex-core/src/__tests__/strategic-forgetting.test.ts`,
  written RED against a deliberately wrong stub (29 failed, 4 passed because the
  stub's empty arrays happened to satisfy the empty-input cases), then GREEN.
- **Two reverse mutations** confirm guard strength: removing the ε floor makes
  the all-equal-scores test produce NaN and fail; removing the non-negative clamp
  makes the clamp test fail. GREEN restored after each, no residue.
- **Coverage** 100/100/100/100 on `utility-survival.ts` (each dimension ≥95%).
- **Two real type errors caught by the build gate** during wiring: with
  `noUncheckedIndexedAccess`, indexed array reads are `number | undefined`. The
  fix binds each checked element to a local via a `requireFinite` that returns
  the narrowed number, and initialises min/max with infinities instead of
  `raw[0]` — guards strengthened, constraints not relaxed.
- `export census`: recorded as honest host-facing debt (`strategic-forgetting-api`)
  with a real payoff statement; `census:check` reports no new orphans.

## Scope and non-claims

- This is **mechanism replication**, not an accuracy result. No registered
  ablation has measured the on/off contribution of survival potential to
  Cortex's benchmark numbers; until one does, the +9.65 F1 figure belongs to the
  paper's harness, not to Cortex.
- It does not duplicate issue #1's `MemoryLearningLoop`. That loop adjusts value
  from verdicts; this module changes how a value *evolves and competes for
  retention* under capacity. They are complementary and neither is wired into
  the default answer path.
- Default answers, prompts and every published figure remain byte-identical.
  Cost this round: ¥0 (no LLM or embedding call).
