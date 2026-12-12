# The joint reading: accuracy and cost as one order, not one number

**Why this document exists.** Every criterion this project has prices one axis at a time. `S1`–`S5` and
`R1` read accuracy; `C1` and `C2` read cost; and the reading the field is actually decided on — *more
accuracy for the same readers spending fewer tokens* — had no row at all. This is the design of the one
that now exists (`C3`), the three-axis order behind it (`packages/cortex-eval/src/efficiency-frontier.ts`),
and the arithmetic that says why a single weighted score would have been worse than nothing.

**Status.** The instrument exists and is runnable (`tools/efficiency-frontier.mjs`). The first reading is
taken, off two archived artifacts, and it is not the reading the project expected.

---

## 1. What the matrix could not see, in one pair

Two dispatches, one configuration field apart (`max_prompt_chars` 48,000 → 24,000), same 500 questions,
same reader, same judge:

| | `42310779222` (control) | `42373407439` (reduced) | delta |
| --- | ---: | ---: | ---: |
| overall accuracy | 90.85% (mean of 4) | **88.20%** (mean of 2) | **−2.65 pp** |
| `IE` | 142.5/150 | 139/150 | −2.33 |
| `MR` | 95.75/121 | 93/121 | −2.27 |
| `KU` | 63.75/72 | 63/72 | −1.74 |
| `TR` | 122.25/127 | 116/127 | **−4.53** |
| `ABS` | 30/30 | 30/30 | 0.00 |
| **context tokens / question** | **12,105** | **6,077** | **0.502x** |
| repetitions | 4 | 2 | — |
| cache-hit share | 78.21% | 51.07% | **not admissible** |

Three facts a reader needs, and before this document the matrix could carry none of them jointly:

1. **The saving is real on context.** 0.502x, from 12,105 tokens to 6,077 — `C1`'s 6,000 threshold is
   **1.013x** away on this arm, i.e. the aim that row has carried since 2026-11-07 is reachable.
2. **The loss is not where the total says it is.** `TR` loses 4.53 and blocks; `IE` and `MR` lose about
   2.3 each and sit inside the margin; `ABS` does not move. `C2`'s sentence named the aggregate, and the
   aggregate is the number that hides a part-level loss.
3. **The bill cannot be read from this pair at all**, and that is the finding that produced `C3`'s
   `unrun` rather than a value — see §1.1.

The verdict is **`incomparable`**, blocking on `overall` and `TR`. That is the correct answer: one arm
reads less and answers less, and a reader who wants one of them has to say which axis the product
optimises. Saying it out loud is the point.

### 1.1 Three corrections, and the shape they have in common

This section was wrong three times before it was right, and each correction is the same mistake wearing a
different coat: **a number was read on a population that is not the one the sentence claims.**

| # | what was read | what was wrong | the reading it gave |
| --- | --- | --- | --- |
| 1 | the bill, against `42355323615` | `runs` 4 against 2, and the cache-hit share moves with it | 6.90x on a 0.50x context |
| 2 | the accuracy, against `42355323615` | `ask` moved alongside the window in the same dispatch | −3.20 overall, `MR −6.61`, `TR −4.72` |
| 3 | the accuracy, from `feature.metrics` | that field is **one repetition**; `featureAggregate.avg` is the mean | 90.20% against a mean of 90.85% |

**1. The bill.** A cache hit is charged at 2% of a miss, so the bill is
`promptTokens × (hit × 0.02 + (1 − hit))` and moves with the hit share. A prompt run four times can hit on
three; run twice, on one. The first version of this instrument reported 1.074x against one control and
6.90x against the right one, on a 0.501x context, and neither number is a cost effect. Equal `runs` is
**necessary** — and, it turned out, **not sufficient**:

| pairing | context | bill | cache share | runs |
| --- | ---: | ---: | ---: | --- |
| `42310779222` / `42373407439` | 0.502x | 1.074x | 78.21% / 51.07% | 4 / 2 |
| `42355323615` / `42373407439` | 0.501x | 6.90x | 98.34% / 51.07% | 4 / 2 |
| **`42310779222` / `42355323615`** | **1.003x** | **0.156x** | **78.21% / 98.34%** | **4 / 4** |

The third row is two dispatches of **one system** with the same 24.2M prompt tokens. A term that can price
a 20-point cache difference as an 84% saving on a 0.3% context difference is not a cost measurement; it is
a reading of how the walk was shaped. So the bill **keeps its veto and loses its vote** — a risen bill can
refuse a context saving, a fallen bill can never be the reason an arm is called better. That rule was
found by running the first version: it reported `dominates` for that row.

**2. The control.** `42355323615` was used as the control for the window cut and it is the wrong control:
it moves `ask` (`verbatim` → `verbatim-acts`) and the room representation *in the same dispatch* that
shrank the room. Against the arm that differs in exactly one field, the cut's `MR` loss is −2.27 rather
than −6.61, and its overall loss is −2.65 rather than −3.20. Both are true measurements of two different
questions, and only the second is about `max_prompt_chars`. The tool now **diffs the two
`memoryArmConfig`s**, collapses the aliases (`maxPromptChars` and `maxPromptCharsByRoute.*` are one
variable; `*Routes` and `effectivePromptChars.*` are renderings rather than variables), and forces
`incomparable` when more than one field moved — the arithmetic still prints and may not promote anything.

**3. The population.** `feature.metrics.correct` is the **first repetition**; `ablation.featureAggregate.avg`
is the unweighted mean over all of them, and `report.ts` already states why the second is the one to read:
every cost ratio's numerator is a sum over every repetition, so the denominator has to describe the same
repetitions or the ratio is two populations. This tool read the first field and therefore published
90.20% for an arm that averages 90.85%, and 91.40% for one that averages 91.95% — in both cases the first
repetition, which happened to be the worst. The correction is the repository's own documented rule, which
is the part worth writing down: **the field was named, and the tool still read the other one.**

The general lesson is one line and it recurs: **an axis that moves with the configuration rather than with
the system has to be checked for the same confound the accuracy axis has.** A token counter looks exact and
is not; an accuracy field looks like *an* accuracy and there are two of them; a configuration looks like
one variable and the dispatch moved two.

### 1.2 The fourth correction: the pairing read one repetition, and the data for four was in the artifact

Correction 3 fixed **which field the accuracy came from**. It did not fix **which field the paired test came
from**, and the tool kept pairing on repetition 0 for a round after the accuracy had moved. The cost was a
verdict, not a decimal place:

| pairing | design | `MR` | aggregate |
| --- | --- | --- | --- |
| `42310779222 → 42355323615` | repetition 0 only, exact McNemar | 2 won / 9 lost, **p = 0.0654** | 6 won / 12 lost, p = 0.238 |
| the same two arms | four-repetition means, exact sign-flip | **16 won / 5 lost, p = 0.0044** | **22 won / 12 lost, p = 0.0211** |

Same artifacts, same 500 questions, opposite conclusions. And nothing needed dispatching to fix it:
`ablation.featureCorrectByRun` has been written since §13.88 — one correctness mask per repetition, indexed
like `questions[]` — so **the data for a repetition-mean paired test was in every four-repetition artifact
this project ever produced**, and the reader was throwing it away. That is the same shape as correction 3 and
worth naming as a pattern: *the field existed, was documented, and one consumer read the other one.*

The two instruments are now separated by data shape rather than by preference:

- **`discordant`** — one repetition, so a question is right or wrong; exact McNemar on the counts that moved.
- **`series`** — `k` repetitions, so a question is "three of four"; exact **sign-flip** on the integer
  differences, folded over reachable sums rather than over `2ⁿ` assignments (34 non-zero pairs with six
  distinct magnitudes cost 273 states instead of 1.7×10¹⁰).

A `series` is **not** a `discordant` with more pairs, and the difference is not bookkeeping. Collapsing the
series to one repetition is what produced the `p = 0.065` row above. Expanding a single repetition into `k`
copies would be worse: it divides a p-value by roughly `k` while the evidence is unchanged. The union type is
what makes the two unsubstitutable.

### 1.3 The fifth correction: repetitions are not independent, and the pooled p is false precision

The obvious way to use four repetitions is to pool them: 500 questions × 4 repetitions = 2,000 pairs, so
26 won against 48 lost reads **p = 0.0141**. That number is wrong, and it is wrong in the direction that
manufactures findings.

The repetitions are **the same questions**. On this dataset only **28 of 500** questions change their answer
at all across four repetitions of one arm, so the 2,000 "pairs" are 500 observations each counted about
four times. Majority-vote per question — the honest aggregation — leaves **1 won to 4 lost**, p = 0.375. The
same data, pooled, is "significant"; correctly aggregated, it is a tie.

The general rule: **a repetition buys reliability information, not sample size.** What it tells us is that
the answers are nearly deterministic (28/500 flip), which is useful — it means the paired test's power comes
from the *questions* and cannot be bought by running more passes.

### 1.4 The sixth correction: there is no null control, and the floor had to be measured elsewhere

The floor a promotion has to clear is "how far apart do two dispatches of **one** configuration land". The
tempting pair is `42310779222` (90.85%) against `42328499107` (90.20%) — both `ask: verbatim`, both 48,000
characters, both four repetitions. It is not a rerun: `relevanceUnits` moves from `turn` to `session-fill`,
which is a mechanism change. A first version of the tool accepted that pair and reported a **0.65-point
noise floor** off it — a number with the shape of a measurement and the content of a confound. It now refuses
the pair by name.

What every artifact does carry is its own repetitions, and their spread is a direct reading of runner noise:

| arm | four repetition accuracies | sd | standard error of the mean |
| --- | --- | ---: | ---: |
| `42310779222` | 451, 452, 460, 454 | 0.81 pt | **0.40 pt** |
| `42337560027` | 457, 466, 457, 459 | 0.85 pt | **0.43 pt** |

That is the `noiseFloor`, and it is a **lower bound** on dispatch-to-dispatch noise — a cold cache, a
different runner image and a different provider shard all move more than four passes of one process do.
Nothing in the artifacts measures that part, so the floor is honest about which half it is.

The floor **only blocks a promotion**, for the same reason the bill only keeps a veto: demotion cannot be
overstated by a noisy floor, promotion can.

### 1.5 The seventh correction: two variables are not the same as two unattributed variables

`42355323615` differs from `42310779222` in `ask` and the room representation, so the tool marked it
`incomparable` and a reader concluded nothing had been established. That discarded the finding. The set has a
**ladder**, and each step moves one field:

| step | variable | overall | context | exact p (aggregate) |
| --- | --- | ---: | ---: | --- |
| `42310779222 → 42337560027` | `ask` (`verbatim` → `verbatim-acts`) | **+0.50 pt** | 0.998x | 0.354 |
| `42337560027 → 42355323615` | `maxPromptChars` (48,000 → route room) | **+0.60 pt** | 1.005x | 0.170 |
| `42310779222 → 42355323615` | both | **+1.10 pt** | 1.003x | **0.0211** |
| `42310779222 → 42373407439` | `maxPromptChars` (48,000 → 24,000) | **−2.65 pt** | 0.502x | < 1e-16 |

`0.50 + 0.60 = 1.10`: the two single-variable steps account for the combined pair exactly, so there is no
interaction to explain and the combined reading is attributable after all. **The verdict word changed from
`incomparable` to `confounded`** — "the instrument cannot tell these apart" and "this pair is better but two
things moved" are different findings with different next experiments, and one word for both is how the second
got lost.

This is also the finding that reaches the acceptance matrix: `S1` was read off a file describing a
configuration three increments old and printed 83.45% for three rounds. It now reads the **shipping** arm out
of this tool's own output, with three attestations (`accuracySource`, `runs`, `arm`), and a mismatch is a new
status — `stale` — which is neither a pass nor a fail.

## 2. Why not one weighted score

The proposal on the table was a composite index — something like `0.7·accuracy + 0.3·(1/tokens)` — and
the argument against it is not taste. It is that **the two axes have resolution that differs by two orders
of magnitude**, so a fixed weight multiplies a noise source by a constant and an exact quantity by another
constant, and the verdict becomes a function of the weights rather than of the measurement.

Measured on the reference arm:

| population | n | observed | Wilson 95% half-width | margin 2.5 pp resolvable? |
| --- | ---: | ---: | ---: | --- |
| overall | 500 | 91.40% | **±2.47 pp** | **yes, by 0.03 pp** |
| `IE` | 150 | 93.33% | ±4.09 pp | no |
| `TR` | 127 | 96.06% | ±3.60 pp | no |
| `MR` | 121 | 83.47% | ±6.60 pp | no |
| `KU` | 72 | 88.89% | ±7.34 pp | no |
| `ABS` | 30 | 100.00% | ±5.68 pp | no |
| **context tokens / question** | 500 | 12,137 | **0 (a sum of provider counters)** | — |

Two consequences, and the second is the one that matters for the roadmap.

**The accuracy axis barely resolves anything at this sample size.** The Wilson interval on the reference is
±2.47 points, so a 2.5-point margin is the finest test the aggregate can support — by three hundredths of a
point — and **no capability subset can support one at all** (±3.60 at best, ±7.34 at `KU`). The judge's own
main effect on the same 29 preference answers was measured at 8–9 points (§13.312.8), three times the
aggregate's whole interval. An index that puts a weight on accuracy therefore puts a weight on a quantity
whose run-to-run movement is larger than every arm effect this campaign has ever reported — and a
re-weighting moves an arm past another **with no run in between**, which is the same failure as widening a
coverage band until the noise fits.

**The token axes have no sampling variance at all.** 12,137 is a sum of provider counters over a fixed
configuration; two runs of the same arm return it. Its only movement is a configuration change, which is
the thing being measured — **and its one confound is `runs`**, which §1.1 is the record of. So the only axis
on which a real improvement can be *demonstrated* here is cost, and the accuracy axis is only ever asked one
question: **was it bought?**

That is not a licence to stop measuring accuracy. It is the reason the criterion has the shape it has —
non-inferiority on accuracy, superiority on cost — which is a clinical-trial design and not a score.

---

## 3. The five candidate composites, and which survive

| candidate | form | verdict |
| --- | --- | --- |
| weighted scalar | `w₁·A + w₂·(1/K)` | **rejected.** Weights are unfalsifiable, the verdict moves with them and not with data, and it silently averages an axis with ±2.47 pp of resolution into one with none. |
| tokens per correct answer | `K / A` | **kept as descriptive only** (`costEfficiencyFrom`, §13.308). A ratio of two noisy quantities with no interval attached, and it explodes as accuracy falls. It already exists and is already displayed; it is not a criterion. |
| accuracy per 1k tokens | `A / K · 1000` | **rejected as a primary.** A monotone transform of the row above, and because `1/K` is convex it rewards very small budgets disproportionately — an arm with 100 tokens and 10% accuracy beats one with 12,137 and 91%. |
| **iso-budget accuracy** `A(K)` | accuracy at a fixed token budget | **accepted.** This is the axis the field publishes on ("24,000 tokens under the pinned reader", `arXiv:2610.05343`), so it is the only form in which our number can sit beside a competitor's. It needs several points at different budgets, which is why it is a curve rather than a row. |
| **iso-accuracy budget** `K(A)` | the cheapest budget that holds accuracy | **accepted, as the criterion.** `C2`'s 0.70 bar is one point on this curve; `C3`'s 1.0 bar is one point on the bill's. It answers the question a product decision actually asks: *how cheap can this be before it starts costing answers?* |
| **dominance / frontier** | Pareto over `(A, K_context, K_billed)` | **accepted as the primitive.** Every row above is derived from it, and it is the only construction that cannot manufacture an ordering out of a tie. |

The rule the matrix now enforces is the last two together:

> An arm may be recorded as an improvement over another only when it is **at least as good on every
> objective and strictly better on one**, where the objectives are aggregate accuracy, `TR`-and-friends
> accuracy (each gated capability separately), context tokens per question, and billed tokens per question.
> Anything else is `incomparable`, which is a result and not a gap.

---

## 4. The order, stated precisely

`compareEfficiency(a, b, policy)` answers *is `a` better than `b`*, and it is symmetric by construction —
`compare(a, b)` and `compare(b, a)` cannot both return `dominates`, and the frontier is computed from the
same relation rather than from a second implementation.

The policy, pre-registered in code (`DEFAULT_EFFICIENCY_POLICY`):

```ts
{ margin: 0.025,        // accuracy drop tolerated as a tie, in proportion
  tokenTolerance: 0.05, // smallest relative movement treated as movement at all
  alpha: 0.05           // level a *paired* accuracy claim has to reach
}
```

| outcome | condition |
| --- | --- |
| `dominates` | no gated reading drops by more than the margin, both token ratios are within tolerance of 1 or better, at least one is better, **and** the reference's own half-width is not larger than the margin |
| `dominated` | the same statement with `a` and `b` exchanged |
| `underpowered` | the promotion condition holds but the reference's half-width exceeds the margin, so the sample cannot support the claim — reported as neither a pass nor a fail |
| `incomparable` | everything else, including a genuine tie and a trade-off in either direction |

**Two instruments, combined asymmetrically.** `compareEfficiency` takes optional `PairedEvidence` — how
many questions each arm won that the other lost — and runs an exact two-sided McNemar test on it. Where it
is supplied:

| direction | rule | why |
| --- | --- | --- |
| demote (`blocking`) | margin rule **or** a certified paired loss | both are evidence against, so needing only one is strictly more conservative |
| promote (`leading`) | a certified paired win **only** | promotion can overstate as the interval widens; a margin is not a test |

The asymmetry is not caution, it is the falsification of a first draft that used the paired test alone. Against
one control the window cut reads 13 won to 23 lost at p = 0.1325, so a rule that demoted only on a significant
pair called a −3.20-point arm "not worse" and promoted it on the 0.50x context. **Absence of a significant pair
is not evidence of no effect**, and a rule built to be strict about evidence has to be strict in the direction
that costs something.

Four properties are deliberate and each has a reason:

1. **The power check applies only to the promotion.** `underpowered` is produced when an arm would be
   *promoted*, never when it would be demoted. "The reference is not worse and costs no more" only becomes
   easier to establish as the interval widens, so demotion cannot overstate; promotion can. `42373407439`
   is the case: demoting it is safe at ±2.47 pp, promoting anything at that width is not.
2. **Power is judged on the aggregate, never on the narrowest subset.** Judged on the subset, every
   comparison would be `underpowered` the moment an arm carries a breakdown (121-question subsets resolve
   ±7.35 pp), and a criterion that can never be green is the failure `ACCEPTANCE-MATRIX.md` §2 refuses.
   The subsets' resolutions are still reported, in `unresolvable`, because an aggregate-level test does not
   license a capability-level claim and a reader is entitled to see which labels that applies to.
3. **Blocking on a subset errs toward demotion.** `TR` dropped 4.53 pp against a 3.60 pp subset
   resolution, and its paired record is **0 won to 5 lost at p = 0.0625** — five questions moved and every
   one moved against the arm, which is a clean sweep the significance level has not yet licensed and the
   margin rule blocks anyway, because blocking denies a claim rather than making one.
4. **A cache hit is a bill, never a context, and the bill is a veto rather than a vote.**
   `billedPromptTokensPerQuestion` exists beside `promptTokensPerQuestion` and is documented as incomparable
   to any competitor's context figure — no vendor publishes a cache-hit share, so `Zep 4.4K` is a context
   number and stays on `C1` where it is one. It may also never be the sole basis of a promotion: its only
   independent content is the cache, and the cache moved 20 points between two four-repetition dispatches of
   one arm (§1.1, row 3).

---

## 5. What the reading licenses, and what it refuses

**Licensed.** `42373407439` at 6,077 context tokens per question is **1.013x** `C1`'s 6,000 threshold, so the
aim that row has carried since 2026-11-07 is reachable on this corpus — by a configuration whose overall
accuracy fell 2.65 points and whose `TR` fell 4.53. Both halves are on the page.

**Refused.** Reading `C2`'s met budget as a cost win. The order says `confounded` -- two fields moved with
the room -- and blocks on `overall` and `TR`; `C2` keeps its 0.487 and gains a neighbour that says what the
cut cost.

**Blocked, with the reason.** `C3`. Two blockers, and only one of them was about the arms: the candidate pair
ran unequal repetition counts *and* `configDelta` counted run counters as variables, so no registered pair
could be single-variable at all. Both were reader defects, both are fixed (section 8), and the pair that
clears them is in flight.

**Settled, in the direction that removes a claim.** `42310779222` against `42355323615` is **1.003x the
context and 0.156x the bill** on identical token totals, i.e. two dispatches of one system. Before this round
the order reported `dominates` for that pair. It is now `confounded`, and the reason is a property of the
instrument rather than of the arms.

**A capability-level claim is still unavailable, and the missing piece is no longer McNemar.** The paired test
exists now; what it lacks is a paired record of the *repetition mean*. The artifact stores **one answer per
question**, so the paired counts are first-repetition answers while the marginals are four-repetition means —
two populations again, in the one place the instrument cannot avoid it. `TR`'s 0 won to 5 lost is therefore a
first-repetition statement, and a confirmatory dispatch that records one answer per question per repetition
would make the same test available on the mean. Registered, not built.

**Still open, and named here so it is not discovered later.** The `ABS` subset is 30 questions with a ±5.68 pp
interval and reads 100% on both arms: it cannot detect anything, and its `0.00` contribution is a zero over 30
items rather than a demonstration.

## 6. The interface, and how the reading is reproduced

```bash
node tools/efficiency-frontier.mjs --json \
  --label registered --label route-room --label reduced \
  run-42310779222/benchmark-cortex-memory-ablation-report.json \
  run-42355323615/longmemeval-s-report/benchmark-cortex-memory-ablation-report.json \
  run-42373407439/benchmark-cortex-memory-ablation-report.json
```

The tool reads `questionCount`, `runs`, `ablation.featureAggregate.avg` (falling back to
`feature.metrics`, and saying which it used), `memoryArmConfig`, `questions[]` and `usageBySide.feature`
(or `usage`). It refuses by name on anything absent rather than defaulting — a missing ledger defaulted to
zero would report a 99.9% saving — and it will not pair on position: a record without a `questionId` is an
error rather than a guess about question order.

`--json` is what `C3` and `C4` read. `summary.matched.billedTokenRatio` is `null` when there is no
single-variable pair at all, or when that pair's arms ran different repetition counts or ran different cache
shares to the point of incomparability -- which is why `C3` is `unrun` rather than 107.4%. `summary.dominating`
is the number `C4` gates on, and it counts only arms whose configuration is recorded: an arm nobody can
describe cannot be said to dominate the one on the box. Neither can be typed into a table, which is the point.

Four refusals are part of the reading rather than the plumbing:

| refusal | what it prevents |
| --- | --- |
| unequal `runs` → bill excluded | a 6.90x "cost" that is the repetition count |
| a pair differing in >1 config field → `confounded` | `MR −6.61` published as the window's cost when it belonged to a two-variable pair |
| a pair with no recorded configuration → `incomparable` | an arm whose knobs are unknown counted as one that dominates the shipping configuration (`C4`), and its bill quoted as `C3` |
| a census block in the delta → not a variable | `selfIndex.memoHits` reported as a knob: every honest pair `confounded` by construction |
| a series pairing two repetition counts → the single stored answer | 4/4 against 2/2 read as +2 on every question, p = 1.55e-23 on two arms of equal accuracy |
| a cache difference → the bill cannot promote | a 0.156x bill on a 1.003x context, i.e. a dominance claim manufactured by the prefix cache |
| a non-significant pair → not a demotion | the first draft promoted a −3.20-point arm for want of a p-value |

The three divisions that `C1` documents are preserved: `usageBySide.feature.promptTokens` is a total over
**every** repetition, so the divisor is `questionCount × runs`. `§13.308` is the record of a reading that
divided an all-repetitions numerator by a one-repetition denominator and made the worse arm look 54% cheaper
than it was; the fixture in `tools/__tests__/test_efficiency_frontier.py` carries `runs: 4` precisely so
that a wrong divisor fails there rather than in a matrix row.

---

## 7. What this does not do

- **It does not compare us to a competitor.** Every point it can order is one of ours. A competitor's row
  becomes admissible only after `COMPETITOR-CODE-AVAILABILITY.md`'s protocol, because the token figure and
  the accuracy figure have to come from the same run under the same reader.
- **It does not replace `C1` or `C2`.** `C1` reads an absolute context figure in the field's unit; `C2` reads
  a paired budget cut. `C3` reads the bill. Three rows, three quantities, and the matrix prints all three.
- **It does not make the accuracy axis informative.** It makes it honest about being uninformative, which is
  the most a ±2.47 pp instrument can do at n = 500.
- **It does not resolve which artifact "the registered arm" is.** `42310779222` and `42355323615` are both
  described that way in the record, and they differ by `ask` and a route room — 0.26% on context, 1.2 points
  on accuracy. Every row picks one of them and none says so. `provenance` in the evidence file records the
  duplication; resolving it needs a dispatch at equal repetitions, not an edit.

---

## 8. Correction, 2026-12-12: four fields in this reading disagreed with the sentence beside them

The tool was audited against its own output on real artifacts before the next dispatch, because that
dispatch exists to fill `C3` and `C3` is one field of this file's `--json`. Four defects came out, three of
them reachable with the artifacts already on disk, and one of them would have made the ¥17 pair unreadable
while every gate stayed green.

**1. A series was paired across two denominators.** `featureCorrectByRun` holds one mask per repetition, so a
question's count is "right in k of `runs`" and the mask length is the denominator of the integer the exact
sign-flip test subtracts. `pairedOf` took `Math.max(seriesA.runs, seriesB.runs)`, manufacturing a common
scale instead of requiring one: four passes against two reads 4/4 against 2/2 as **+2 on every question**,
and two arms at 100% and 99.8% came out as 100 lost questions with an exact **p = 1.55e-23**. The sibling
reader `tools/paired-flip.mjs` already refuses that shape — *"a paired reading needs the same"* — so the rule
existed one file over. A pair whose counts differ now falls back to the single stored answer, which both
artifacts carry, and the label says `[mcnemar]` instead of `[sign-flip]`.

**2. A missing configuration read as a matching one.** `matched` was `delta === undefined || delta.length <= 1`,
and `undefined` means neither artifact records what it ran — the opposite of provenance. Two artifacts with
no `memoryArmConfig` therefore produced `matched: true`, `outcome: "dominates"` and
`summary.matched.billedTokenRatio = 0.8` in a run whose own text printed *"the pair is not admissible"* three
lines above the table. `C4` reads the same block, and its note promises the count errs conservative. Such a
pair is `incomparable` now: the instrument cannot tell, which is a different finding from *two variables
moved*.

**3. The repetition count had two authorities.** `pointOf` divided the all-repetitions token total by
`artifact.runs`, while `report.ts` reads `featureCorrectByRun.length` first — for the stated reason that the
producer writes a mask per repetition whatever the caller configured and writes `runs` only when a caller
configured one. An artifact carrying four masks and no `runs` read **48,548** tokens per question where its
own reading is **12,137**, and two arms of the same four passes were refused a bill. Both the point and the
`runs` comparison go through `repetitionCountOf` now, which takes the masks first.

**4. Run counters counted as knobs.** `tools/arm-config-record.py` classifies four blocks as `census`
("counted after the questions were answered, so two runs of one configuration disagree here; a difference is
a measurement, not a departure") and `censusKeys` as `derived` from them. `configurationFingerprint` drops all
five for that reason; `configDelta` dropped none. Two 500-question arms of one configuration read
`selfIndex.embedCalls`, `selfIndex.embedTexts`, `selfIndex.memoHits`, `selfIndex.queries` and `censusKeys` as
differences *beside* the field that moved, so the pair was `confounded` — which makes `summary.matched` null,
which is the whole of `C3`. The committed `frontier.json` is five pairs for five `confounded`; the next
dispatch would have been the sixth, differing in exactly one knob and in every counter the room moves. A
real pair that reported eleven fields reports six, and all six are knobs.

The tests are four new cases with four mutations killed, and the fixtures now carry the configuration
`report.ts` writes rather than the simpler shape that used to be read as a match — an artifact the producer
cannot emit is not a fixture, it is a licence.
