# Audit: a negative price and a divided-by-zero cost table

Two defects in `costPerCapability` found by a focused read-only audit of the pricing core, both
confirmed by minimal local reproduction, both fixed under strict TDD with reverse mutation. A third
proposal from the same audit was rejected on evidence because it would have broken a documented
contract.

`costPerCapability` turns one feature-side token ledger into a per-capability cost table. It is the
join that prices a reading before any number is published, so a defect here either invents money or
silently emits a non-finite one. Neither class should reach a report.

## 1. A cache share above one priced a negative miss

The module computes `cacheHitShare = cacheHitPromptTokens / promptTokens` and then prices the
prompt line as

```
promptCost = apportionedPromptTokens *
  (cacheHitShare * cacheHitCnyPerMillion + (1 - cacheHitShare) * cacheMissCnyPerMillion) / 1e6
```

When `cacheHitPromptTokens > promptTokens` the share exceeds one and `(1 - share)` goes negative.
Because the miss price is the larger of the two, a larger credited share makes `promptCost`
negative: the artifact reports that reading the prompt earned money. Reproduction, with the
per-million prices from the test fixture (`cacheHit=0.2`, `cacheMiss=2`):

```
feature.promptTokens = 100
feature.cacheHitPromptTokens = 200
# before: cacheHitShare = 2, promptCost < 0
```

Two sibling modules already refuse this exact condition on this exact field: `cache-credit.ts`
(`creditedShare`) and `efficiency-frontier.ts` (`profileOf`, `cacheHitShare outside [0, 1]`). The
pricing join was the only reader of the field without the guard, so malformed or mis-merged ledgers
could pass this table while being rejected everywhere else.

Fix: `cacheHitShare` is checked for finiteness and membership in `[0, 1]` immediately after it is
computed, throwing `COST_REFUSALS.cacheShareOutOfRange`. Red test added first; reverse mutation
(removing the guard) makes exactly that test fail; restored code passes all 39 tests in the file.

## 2. An empty repetition mask divided by zero runs

The module reads the authoritative repetition count from the correctness mask:

```
runs = mask !== undefined ? mask.length : (report.ablation?.runs ?? report.runs ?? 1)
```

An empty mask (`featureCorrectByRun: []`) therefore sets `runs = 0`. Downstream,
`totalQuestionRuns = questions.length * runs` is zero, `apportionedCompletionTokens` divides a
nonzero numerator by a zero denominator (`NaN`), and `promptTokensPerQuestionRun` divides by a zero
`questionRuns` (`Infinity`). Without prices the table prints `NaN`/`Infinity`; with prices the NaN
propagates into `cost` and `ratioToCheapest`.

`arm-verdict.ts` already distinguishes this condition with `no-repetitions`: an empty mask is zero
measurements, not one question graded zero times. The cost join had no equivalent guard.

Fix: when a mask is present but has no rows, throw `COST_REFUSALS.emptyRepetitionMask`. Red test
added first; reverse mutation makes exactly that test fail; restored code passes all 39 tests.

## 3. A proposed rule rejected on evidence

The audit suggested rejecting any capability whose `questions` count is zero as a degenerate row.
That row cannot be produced: `byCapability` is built by iterating the question list, so every key
has `questions >= 1`, and the code already casts the lookup rather than guarding an impossible
branch (the same no-unreachable-branch rule used elsewhere in this file). Adding the guard would be
dead code that lowers branch coverage without changing any reading. It was rejected and no test was
written for it. This is the same discipline applied in `AUDIT-LEDGER-EMPTY-AND-SPEND-DENOMINATORS.md`
§1b: a proposed fix is adopted only after a concrete reproducing input exists.

## Verification

- `cost-per-capability.test.ts`: 37 → 39 tests, all green; both new refusals are exact-message
  assertions against `COST_REFUSALS`.
- Reverse mutation: removing either guard fails exactly its own new test (1 failed / 38 passed);
  restoring passes 39/39.
- Full package: `vitest run packages/cortex-eval` — 169 files, 3900 tests, all green.
- No published accuracy or cost figure moves: both guards fire only on malformed ledgers (a cache
  share outside `[0,1]`, or a zero-row mask), which no archived artifact produces.
