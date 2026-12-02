# Evidence-Grounded Retrieval Reward (HORMA replication)

**Status**: architectural replication, arithmetic core only. Not wired into the
shipping retriever or any runner; the accuracy and token gains are hypotheses,
not published Cortex figures. No accuracy, cost or chart number in this
repository changed.

## Why this exists

SF-AMS covered the **write/survival** side of the memory (which memory deserves
to stay). The other half of a SOTA memory system is the **read/retrieval** side:
select the smallest set of stored units that actually answers the query.
HORMA — Hao-Lun Hsu, Nikki Lijing Kuang, Boyi Liu, Zhewei Yao, Yuxiong He,
*Organize then Retrieve: Hierarchical Memory Navigation for Efficient Agents*,
[arXiv:2606.11680](https://arxiv.org/abs/2606.11680), submitted 10 Jun 2026 —
decouples working memory into a hierarchical construction module and a
navigation-based retrieval module. A **lightweight retrieval agent**, trained
with reinforcement learning, navigates a file-system-like memory tree with
`select` / `done` actions to gather minimal yet sufficient context.

The load-bearing idea is an **auxiliary, retrieval-only reward**, decoupled from
the sparse task-level reward that entangles memory construction and retrieval:

> Eq. 7 — `J(C_t, E) = |C_t ∩ E| / |C_t ∪ E|`

where `C_t` is the retrieved context and `E` is the task's ground-truth evidence
set. Jaccard overlap rewards relevant evidence and penalises irrelevant or
redundant context, which is *why* HORMA reports using only **3.07%–22.17%** of
baseline tokens on LoCoMo and **1.24%–16.19%** on LongMemEval while improving
or matching task performance. The reward is computed against evidence derived
from the original dataset; the retrieval policy is optimised with GRPO. Those
numbers belong to the paper's harness and are **not** compared to Cortex's
93.40% — the six-tuple is not shared. The value here is the mechanism shape.

## The four functions, faithfully

`packages/cortex-core/src/retrieval/evidence-reward.ts` implements the pure,
side-effect-free arithmetic. The caller supplies already-normalised evidence
units (fact ids, hashes or claims), so nothing here calls an LLM, reads a clock
or performs I/O — no model provider is locked in.

1. **`evidenceRetrievalReward(retrieved, evidence)`** — eq. 7. Intersects the
   two unit sets and returns `{ jaccard, precision, recall, intersection, union }`.
   `precision = |C∩E|/|C|`, `recall = |C∩E|/|E|` are the decomposition that tells
   a deployment whether a low score came from noise (low precision) or misses
   (low recall). Vacuous cases are explicit and never divide by zero: both
   empty is a perfect match (`J=1`), empty `C` with non-empty `E` is no noise
   but all evidence missed (`P=1, R=0`), and non-empty `C` with empty `E` is
   vacuous coverage but all noise (`P=0, R=1`).
2. **`marginalRetrievalReward(retrieved, candidate, evidence)`** — the Jaccard
   delta of one `select`: `J(C∪{c}, E) − J(C, E)`. Positive when the candidate
   is new evidence, negative when it is irrelevant, and exactly zero when it is
   already retrieved (duplicate selects carry no reward).
3. **`retrievalStopDecision(state, policy)`** — quantifies the `done` action:
   stop when coverage `>= sufficiency` (*sufficient*), when the last marginal
   gain `<= minMarginalGain` (*diminishing-returns*), or when
   `selectsUsed >= maxSelects` (*budget-exhausted*), else *continue*. Precedence
   is `sufficient > diminishing > budget > continue`, so a sufficient result is
   never mislabelled as a budget cap.
4. **`groupRelativeAdvantage(rewards, epsilon)`** — GRPO group normalisation
   (Shao et al., *DeepSeekMath*): `A_i = (r_i − mean) / (std + epsilon)` using
   the population standard deviation. A single-member group and a zero-variance
   group collapse to zero advantage rather than `Infinity`/`NaN`.

### Guards that are load-bearing

- The union in eq. 7 is zero when both sets are empty. Naive `0/0` yields `NaN`,
  and a `NaN` reward survives every downstream comparison — the same silent
  corruption class already fought in the feedback and calibration modules.
  The vacuous-perfect convention removes it.
- GRPO divides by the group standard deviation, which is zero whenever all
  rewards tie. The `epsilon` floor collapses that case to zero, not `Infinity`.
- `retrievalStopDecision` validates every numeric input as finite and the two
  coverage thresholds as `[0,1]`, so an untrusted `NaN` cannot silently disable
  a stop condition.

## Method and evidence

Strict TDD, no mocks. The 32 tests in
`packages/cortex-core/src/__tests__/evidence-reward.test.ts` were first run
against a deliberately wrong stub (**24 failed / 8 passed** — the eight passes
were vacuous cases the stub happened to match), then against the real
implementation (**32 passed**). Two reverse mutations were applied and each was
caught: removing the union-zero guard failed the both-empty tests with `NaN`;
removing the GRPO epsilon floor failed the zero-variance and single-member tests
with `NaN`. Coverage is **100/100/100/100** (statements/branches/functions/lines).

Four functions and four types are exported from the `cortex-core` barrel. They
are registered in `tools/export-census-baseline.json` under `evidence-reward-api`
as honest debt: a deployment must be able to name the shapes it passes and
reads, and no shipped harness scores a retriever with them yet.

## Scope and non-claims

This is a **mechanism replication**, not an accuracy result. There is no
registered ablation showing the reward improves Cortex's accuracy or token cost
on/off. The `+9.65 F1` / `22.17%` figures belong to HORMA's harness and are not
mixed into Cortex's numbers. The reward needs ground-truth evidence `E`, so it
is an **offline scoring / training** signal, not something the shipping answer
path computes at runtime. The default answer path, prompt bytes and every
published number are unchanged.

Relation to the other work: SF-AMS decides what to *keep* (write side); this
reward decides what to *read* (retrieval side); issue #1's learning loop decides
how post-hoc verdicts *revalue* what was read. They are complementary and none
of them enters the default answer path without a registered ablation.
