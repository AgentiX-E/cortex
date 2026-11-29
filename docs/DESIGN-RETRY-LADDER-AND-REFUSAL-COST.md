# Design: Retry-ladder rungs and the cost of a refused answer

Two defects were found while preparing to re-dispatch the reasoning-reader arm (`R2`) after the
Zhipu 429 throttle. Both are about a protection that existed but could not fire: a ladder with too
few rungs, and a cost column that priced a failed question as free.

## 1. The retry ladder ran out of rungs, not time

Run `44575952564` stopped at q22/121 with
`retry: exhausted after attempts=9 retried=8 rateLimited=8 elapsed=586328ms ... attempts-exhausted`.
Eight retries, every one throttled (`429 code 1302`), while the wall-clock budget still had room.
The ladder had no rungs left; a longer budget cannot add them.

The reader's transport had two declared levers — `CORTEX_LLM_MIN_INTERVAL_MS` (pace) and
`CORTEX_LLM_RETRY_BUDGET_MS` (ceiling) — plus a per-attempt deadline. The retry **count** was not one
of them: `OpenAICompatibleLLM` accepts `maxRetries` and defaults it to `DEFAULT_MAX_RETRIES = 8`,
but `resolveReaderTransport` never forwarded a value, so no dispatch could raise it.

The fix adds `CORTEX_LLM_MAX_RETRIES` as a third transport lever, following the same rules as its
siblings:

- strict whole-number grammar (blank is unset, digits only, `0` means "no retries"), so an unset
  GitHub variable interpolating to `''` cannot silently become zero;
- absent means absent — `readReaderPacing({})` and `resolveReaderTransport` keep the exact shape
  archived runs had, so no historical reading changes;
- the chosen count is threaded to the adapter and printed on the reader's transport log line
  (`maxRetries=`), so the artifact names the ladder the run actually used;
- the workflow forwards it from a repository variable, guarded by a test that holds the workflow
  name and the resolver name together (two ends, one spelling).

Nine red tests, green fix, three reverse mutations (remove the read, remove the passthrough, remove
the log line) each fail the test that pins it. `reader-transport.test.ts` 46/46.

## 2. A refused answer was priced as free

`answer()` pushed the refusal and returned `''` on `!response.ok` without calling `noteUsage`. But
self-answering drivers (Mem0/MemCog/Mastra) spend a model call to decide to decline and carry that
usage on the refusal itself. A run whose answers were all refused therefore printed a cost of zero
for work that was billed — the same class of defect as an unread arm certified as stable.

The fix calls `noteUsage(response)` before pushing the refusal. `noteUsage` is a no-op when a
response carries no usage, so retrieval-only drivers stay unaffected. The reference driver gained a
`STUB_REFUSE_ANSWERS` mode that returns a refusal carrying usage, so the parent-side price of a
failed question is a real channel round trip with no vendor key and no bill. One red test, green
fix, reverse mutation (remove the `noteUsage` call) fails it.

## Operational settings for the re-dispatch

These are repository variables, not code, and are recorded here so the reading can be re-read:

| Variable | Before | After | Why |
| --- | --- | --- | --- |
| `CORTEX_LLM_MIN_INTERVAL_MS` | 6000 | 12000 | Halve request rate; the throttle is TPM-bound (~8–12k prompt tokens/question). Pacing floor becomes 194 min for 121×8, under the 340-min budget. |
| `CORTEX_LLM_RETRY_BUDGET_MS` | unset (720000 effective) | 1200000 | Give the longer ladder wall-clock room; must exceed the 600000-ms per-attempt deadline or the first slow attempt spends the whole allowance. |
| `CORTEX_LLM_MAX_RETRIES` | unset (8) | 16 | More rungs so a throttled attempt does not end the call after eight. |

GitHub hosted jobs cap at 360 minutes and `test_job_budget.py` pins that ceiling, so the job timeout
is intentionally unchanged; the binding budget (340 min) and the pace floor are what gate the run.
`tools/job-budget.py --questions 121 --passes 8 --min-interval-ms 12000 --capability MR` reports
"the run can finish" (floor 194 < budget 340) and exits 0.
