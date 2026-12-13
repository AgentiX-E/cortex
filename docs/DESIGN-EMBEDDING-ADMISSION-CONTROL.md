# Design: admission control on the embedding path

**Status:** implemented; the schedule is on every remote embedding client this repository builds, and
the valve is on every client the evaluation harness builds.
**Supersedes:** the client-side latch described in `cortex-docs/docs/DESIGN-EMBEDDING-QUOTA-LATCH.md`,
whose central premise — that provider code `1113` means the account cannot pay — was falsified.
**Relation to `AUDIT-ZHIPU-429-ROOT-CAUSE.md`:** that audit identified the missing pacing as defect 3 and
shipped it as `EMBEDDING_BATCH_INTERVAL_MS`, defaulting to `0`. §1 below is what that default cost.

## 1. The two failures, and why they had one cause

Run `44354315890` dispatched `turnWindow=match` and died twenty-eight minutes in. Its transport ledger
read:

```
attempts 3129 / calls 3129 / cleanCalls 2698 / refusedCalls 431 / retriedCalls 0
```

`retriedCalls: 0` is the ladder behaving correctly: it recognised `429 {"code":"1113"}` as an event a
retry cannot repair and returned immediately. The 431 is the damage, and it has a shape:

> **Every one of those 431 requests was issued by a client that had no schedule.** `OpenAIEmbedding`
> had no `pacer` option. `RequestGate` and its tests existed, `sharedRequestGate` existed, and the
> wiring existed for the LLM adapter only — so 3,129 embedding calls left at whatever rate the batch
> loop could produce, and the provider refused 13.8% of them.

The first repair was a latch: close the client on the first quota refusal and refuse every call after
it. That removed the 430 wasted round trips and encoded a second, false claim — that the account was
empty. It was not. `1113` is also what Zhipu answers when a *resource pack* has no slot free, and a
resource pack is a rate and concurrency budget: an unpaced client that fills it is told there is
nothing left in the exact words used for an empty balance.

So the two failures are one cause seen twice — **nothing between the caller and the wire was
controlling the rate** — and the two repairs failed in opposite directions. The latch protected the
bill by destroying work, and answered a question ("can this account pay?") it had no evidence for.

## 2. What was built

Two mechanisms, in two layers, with one rule between them: **the schedule decides how often to ask;
the valve decides how often to ask again.** Neither decides what an answer means to the layer above.

### 2.1 `AdaptiveRequestGate` — a rate that is searched for, not configured

```ts
const pacer = sharedAdaptiveGate(100, 5_000, 20);
new OpenAIEmbedding({ baseUrl, apiKey, model, dimensions, pacer });
```

- Starts at `floorMs` (100 ms by default: ten requests per second).
- A `429` doubles the spacing, up to `ceilingMs`.
- Twenty answered requests in a row halve it, never below the floor.
- `observe(status)` is called by the retry ladder after **every answered attempt**, not only the
  refused ones: an adaptive gate told only about refusals could widen its interval and never narrow
  it, so one bad minute would halve a run's throughput for its remaining hours.

Why powers of two: the limit is unknown, unpublished and per-account, so the schedule has to *search*
for it. Doubling and halving reaches any interval between the bounds in `log2` steps, needs no
per-vendor constant, and leaves a sawtooth behind — which is the point, because a settled interval is
one that stopped looking.

Why a *gate* and not a delay before each call: the pool may run several readers, and a delay carried
by each of them still lets N requests leave in the first N ticks. `reserve()` hands out slots from one
process-wide schedule keyed by `(floor, ceiling, decayRun)`, so the width of the pool changes how much
work is in flight and not the rate at which it reaches the provider.

`sharedRequestGate(intervalMs)` remains for deployments that *were* told the rate; it implements
`reserve` and, deliberately, not `observe`. The absence is a fact a reader can see rather than an
empty method that reads as a policy.

### 2.2 `guardEmbeddingQuota` — a refusal is waited out, a sustained refusal is a verdict

The harness wraps every client (remote and offline) in a valve:

| state | what it does | when it ends |
|---|---|---|
| `serving` | issues the call | a quota refusal |
| `cooling` | sleeps out the cooldown, then issues **one** probe | the probe is served, or refused |
| `latched` | throws, without a request | never (this process) |

- The cooldown starts at 5 s and doubles on each further refusal, capped at 30 s.
- The verdict requires the refusals to be **sustained for 120 s**, measured from the first one. At the
  default that is four to six requests. The old latch reached the same conclusion from one, which was
  cheaper and wrong; the run reached it after 431, which was neither.
- The probe is not an extra request: it is the call the caller was waiting for, so a throttle storm
  costs latency rather than a lost batch. That is the property the latch could not have — it answered
  "cannot pay" without ever testing the claim again.
- Probes are single-flight through a promise queue. Without it the cooldown expires for every waiting
  caller at the same instant and the repair reproduces the burst that caused the refusals.
- `verdictAfterMs: 0` is still available, for an operator who has just emptied an account and does not
  want to pay for a probe.

### 2.3 What the failure record says

Both the start-up line and `benchmark-error.log` name the schedule, and the valve prints one of three
lines:

```
pacing: floor 100 ms, ceiling 5000 ms, interval 800 ms — 3 refusal(s), 3 widened, 1 narrowed
embedding: no quota refusal in 3129 call(s)
embedding: COOLING after 2 provider refusal(s) in 40 call(s) — cooldown 10000 ms, probe pending
embedding: LATCHED at call 3 after 120000 ms of refusals (status 429, 3 refusal(s) in this outage) — 3 provider refusal(s) in 3 call(s), 0 refused without a request
```

`COOLING` is the state the previous design could not express, and the one a reader most needs: a run
that ends cooling was refused and never got its probe answered, so nothing is known about the account;
a latched run has an answer. Printing one line for both would make a tuning problem indistinguishable
from an outage.

## 3. Knobs

| variable | default | meaning |
|---|---|---|
| `EMBEDDING_MIN_INTERVAL_MS` | `100` | floor of the adaptive search; `0` or a non-number is refused rather than clamped |
| `EMBEDDING_MAX_INTERVAL_MS` | `5000` | ceiling, which stops a dead provider from stalling the run per call |
| `EMBEDDING_PACING_DECAY_AFTER` | `20` | answered requests in a row before the interval halves |
| `EMBEDDING_BATCH_INTERVAL_MS` | `0` | the older, fixed batch spacing; still honoured, and subsumed by the gate when both are set |

## 4. What this does and does not change

| changes | does not change |
|---|---|
| the rate at which requests leave, adaptively | the requests, their order, or the vectors returned |
| wall-clock duration of a run (longer) | any accuracy reading, which is what makes pacing free |
| the number of `429`s a throttled run produces (toward zero) | the retry ladder's budget, which still owns "after a refusal, when to try again" |
| what a `COOLING` run reports about itself | the product's per-retrieval policy (`SearchIndex.onEmbedFailure`), which is unchanged and still the right shape for a deployment |

A product process must not use the verdict: its operator can top the account up while it is running,
so a latch there turns a ten-minute outage into a permanent one for that process. The product's
decision is per retrieval; the harness's is per run. `guardEmbeddingQuota` lives in `cortex-eval` for
that reason.
