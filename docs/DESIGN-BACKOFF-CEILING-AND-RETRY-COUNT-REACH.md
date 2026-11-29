# Design: a per-retry backoff ceiling so the ladder reaches its declared count

Run `46276146752` re-dispatched the reasoning-reader arm (`R2`) with all three throttle levers set:
`CORTEX_LLM_MIN_INTERVAL_MS=12000`, `CORTEX_LLM_RETRY_BUDGET_MS=1200000` (20 min), and
`CORTEX_LLM_MAX_RETRIES=16`. It still failed, at q41/121, on:

```
LLM request failed: 429 ... code 1302 "控制请求频率" —
not retried (budget-exhausted) after 11 attempt(s) and 0 s was left
```

The transport record confirmed the mechanism: `attempts=538, retried=32, rateLimited=29,
retryAfterHonoured=0`. All 29 throttles were absorbed, but one call died at attempt 11 with the
budget at zero, and the pass was lost with it.

## 1. The count had been raised, but the budget still bound first

The retry ladder sleeps a computed exponential backoff: `base * 2^(attempt-1)` with the default
base of `1000 ms`. The cumulative sleep over ten retries is

```
1 + 2 + 4 + 8 + 16 + 32 + 64 + 128 + 256 + 512 = 1023 s
```

That is 17 of the 20 minutes. By attempt 11 the ceiling was spent, so the ladder stopped on
`budget-exhausted` — five declared rungs (`maxRetries=16`) were never walked. Raising the count
above the previous eight was the right diagnosis for run `44575952564`, whose ladder ran out of
rungs with time to spare; it is the wrong fix when time is what runs out. The two failures need two
different levers:

| Failure | Record | Binding constraint | Lever that fixes it |
|---|---|---|---|
| `44575952564` | `attempts-exhausted`, budget had room | retry **count** | `CORTEX_LLM_MAX_RETRIES` |
| `46276146752` | `budget-exhausted`, count had room | per-retry **wait** | `CORTEX_LLM_MAX_BACKOFF_MS` |

## 2. The fix: clamp the computed wait, never the server's window

`retryableFetchWithStats` now takes an optional `maxBackoffMs`. When it is set, each computed
wait is clamped with `Math.min(base * 2^(attempt-1), maxBackoffMs)`; the server's own
`Retry-After` is deliberately **not** clamped — it is the provider naming its window, and
shortening it would retry inside a window the server said was closed, the exact defect the
header-reading path exists to prevent. With a `60000 ms` ceiling, waits become
`1,2,4,8,16,32,60,60,60,60,...` (seconds), so all 16 rungs fit inside the 20-minute budget instead
of stalling at 11.

The option is opt-in and threaded end to end, following the same four-endpoint discipline as
`maxRetries`:

1. `retry.ts` — the clamp, applied only to the computed backoff; absent keeps every archived
   ladder byte-for-byte, `0` means "retry at once" and is not the same as absent.
2. `openai-compatible.ts` — `OpenAICompatibleLLM` accepts `maxBackoffMs` and forwards it unchanged
   to the retry ladder.
3. `reader-transport.ts` — `CORTEX_LLM_MAX_BACKOFF_MS` is read with the strict whole-number grammar
   (blank is unset, digits only, `0` is a decision), stored on `ReaderPacing`, composed by
   `resolveReaderTransport`, and printed on the reader's log line (`maxBackoffMs=`).
4. `.github/workflows/benchmark-cortex-memory.yml` — forwards the value from a repository variable,
   guarded by a test that holds the workflow name and the resolver name to the same spelling so a
   one-sided wiring cannot pass silently.

## 3. Acceptance

Strict TDD, red → green → reverse mutation:

- `retry.test.ts` — four new tests: clamped waits reach all declared rungs inside the budget;
  an absent ceiling keeps the exact geometric schedule archived runs used; a `Retry-After` of 20 s
  is not clamped by a 1 s ceiling; a zero ceiling lands retries immediately. Removing the clamp made
  the first and last tests fail again.
- `llm.test.ts` — the adapter forwards the ceiling to the ladder (observed through the `fetchFn`
  seam). Before the fix the adapter produced the uncapped schedule.
- `reader-transport.test.ts` — eight tests cover parsing, absent/blank/zero semantics, resolver
  threading, and the log line. Reverse mutation confirmed they fail without the wiring.
- `test_workflow_max_retries_wiring.py` — four more assertions pin the workflow variable to the
  resolver name; removing the workflow line made two of them fail again.

Both changed TypeScript packages pass `tsc --noEmit` (catching the type drift that esbuild-based
vitest transforms do not). The repository variable `CORTEX_LLM_MAX_BACKOFF_MS=60000` was set
through the Actions variables API — a run parameter, not a credential, so it is never a secret and
never committed.

## 4. Why the ceiling is 60000 ms

Zhipu's `1302` throttle is a per-minute rate window, so a wait shorter than a minute retries inside
a window the provider has not yet reopened, while a wait much longer wastes the budget. `60000 ms`
matches the window: retries land at or after the window rolls over, and the geometric sum of
`1+2+4+8+16+32 + 10*60 = 663 s` leaves ample room under the 1200 s ceiling for the full 16 rungs
plus the paced gaps (which are not charged to the budget). The value is a variable, not a constant,
because the right window is a property of the provider that a dispatch knows and this module
cannot infer — exactly why the other three transport numbers are variables too.
