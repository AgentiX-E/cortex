# Audit: a refused search must be priced like a refused answer

Run `46323429480` re-dispatched the reasoning-reader arm (`R2`) with the per-retry backoff ceiling
armed (`CORTEX_LLM_MAX_BACKOFF_MS=60000`). The ceiling worked: the pass ran for 82 minutes,
issued `565` attempts with `exhaustedCalls=0` — the `budget-exhausted @ attempt 11` of the prior
run was gone. It then died on a different event:

```
LLM request failed: 429 ... {"error":{"code":"1113","message":"余额不足或无可用资源包,请充值。"}}
— not retried (quota-exhausted) after 2 attempt(s)
```

`code 1113` is an empty account balance, not a throttle. `isQuotaExhausted` correctly typed it
as non-retryable and stopped the ladder after one balance-bearing response; the "2 attempt(s)"
is the first attempt (an ordinary `1302` throttle) plus the balance response, not an off-by-one.
This audit does not change that path. It records a separate metering defect found while auditing
the failure artifacts.

## 1. The defect: two refusal branches in one provider, only one priced

`tools/competitor-sut.mjs` builds a SUT provider whose `answer()` and `search()` operations both
handle a driver's `ok:false` refusal. A prior repair taught `answer()` that a refusal is not free:

```js
// answer() refusal arm — already correct
if (!response.ok) {
  noteUsage(response);              // price the calls spent deciding to refuse
  refusals.push(...);
  return '';
}
```

The sibling `search()` arm was left behind:

```js
// search() refusal arm — the defect
if (!response.ok) {
  refusals.push(...);               // refusal recorded
  return [];                        // usage dropped -> arm priced as free
}
```

A query-rewriting retriever can spend a model call to rewrite and then decline a query, carrying
that usage on its `ok:false` search response. `PROTOCOL.md` permits `usage` on any response, and
`noteUsage` is the sole pricing entry point. Dropping it scored such a refusal as zero cost, while
an identical refusal through `answer()` was charged — an asymmetry inside one provider, not a
policy difference between arms.

## 2. Why it was not caught before

Every driver that refuses a `search` in the current census (memcog's no-index path, the reference
driver's non-positive limit) reports no `usage` on the refusal, so `noteUsage` would be a no-op
and the omission was invisible. The reference driver had a `STUB_REFUSE_ANSWERS` switch to
reproduce the priced-answer refusal but no equivalent for search. The bug was latent: it would
surface the moment a query-rewriting retriever joined the census.

## 3. Repair, under strict TDD

1. Added `STUB_REFUSE_SEARCH` to `tools/competitor-sut/stub_driver.py` so the reference driver
   returns an `ok:false` search response that still carries `usage` — a real protocol round trip,
   no vendor key, no bill.
2. Wrote the red test `test_a_refused_search_still_reports_the_calls_it_spent`: it drives a refused
   search and asserts `p.usage.calls >= 1`. Before the fix it failed with `usage=None`.
3. Added `noteUsage(response)` to the `search()` refusal arm, mirroring `answer()`.
4. Reverse mutation: removing the new line made the red test fail again; restoring it returned the
   suite to green (`29 passed, 1 skipped`).

`noteUsage` is a no-op when the response carries no usage, so retrieval-only drivers that report
nothing on a refusal remain unaffected. No published accuracy or delta moves: the change affects
the cost column of a refusal arm, not scoring.

## 4. Why the sibling exception catches were left alone

The driver top-level `catch` blocks (mastra, mem0, memcog) emit `ok:false` without a `usage` block.
That is not the same defect: the parent's `noteUsage` is a **no-op** on a response with no usage, so
these fallbacks preserve the last successfully noted usage rather than clearing it. They cannot
turn a priced arm into a free one; at worst they leave the arm's spend at its last observed value.
Changing them would be an unproven edit made to look thorough, so it was declined.

## 5. Standing implication for R2

The run is still blocked on an empty Zhipu balance, which no code change can fix. The next
dispatch needs either a topped-up account or a reader switched to DeepSeek (the provider-agnostic
adapter already supports it). The backoff ceiling remains armed and verified; it is not the blocker.
