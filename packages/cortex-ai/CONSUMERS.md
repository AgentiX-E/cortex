# Consuming `@agentix-e/cortex-ai`

This file states the contract a consumer outside this repository may rely on: which entries it
may pin, which symbols are stable on each, what shapes they return, and which properties are
guaranteed rather than incidental. The design rationale lives in `cortex/docs/` and
`cortex-docs/docs/02-technical-design.md` §22.25.1; the normative checks are the files named in
`cortex-docs/docs/CONSUMER-CONTRACT-cortex-ai.md`.

## Entries and pinned surface

The package publishes four entries. Only `.` and `./agent` are meant for a non-ontology consumer;
`./local` and `./web` exist for the two offline model runtimes.

### `@agentix-e/cortex-ai` (root) — model transport, retry ladder, usage accounts

Pinned symbols:

| Group | Symbols |
| --- | --- |
| Chat provider | `OpenAICompatibleLLM`, `buildChatBody`, `sanitizePrompt`, `parseJson`, `ProviderContentRefusal`, `LlmQuotaExhaustedError` |
| Completion reading | `OpenAICompatibleLLM.completeReading`, type `CompletionReading` |
| Usage accounts | `createUsageTally`, `observeUsage`, `usageDelta`, `llmUsage`, types `UsageSnapshot`, `UsageTally`, `UsageCall` |
| Retry ladder | `retryableFetchWithStats`, `parseRetryAfterMs`, `isRetryableStatus`, `isQuotaExhausted` |
| Embedding | `OpenAIEmbedding`, `CachingEmbedding` |
| Reranking | `OpenAICompatibleReranker`, `LLMReranker` |

### `@agentix-e/cortex-ai/agent` — retrieval loop the reader drives

Pinned symbols: `retrieveStepwise`, `composeAgentPrompt` (the two calls a retrieval-driven
application is built around), plus `indexRetrieval`, `runDomainTools`, `carriedIds`,
`probeMultiStep`, and the named error `StepwiseOptionsError`. The vocabulary types
(`StepwiseOptions`, `AgentResult`, `AgentTrace`, `StopReason`, …) are exported as types.

### `@agentix-e/cortex-ai/local` and `@agentix-e/cortex-ai/web`

Offline model runtimes. They are dependency-separated on purpose: `./local` reaches
`@huggingface/transformers` (an optional peer), `./web` reaches `globalThis.LanguageModel` and
nothing else, and neither reaches this package's HTTP client.

## Closure guarantee

The root entry's source closure is **14 files** (`src/observe.ts`, the R228 observation decorators, joined in round 228). Its external specifiers are only `@agentix-e/cortex-core` and its `./observability` subpath, and it contains **no `node:` builtin** — that is why per-request usage scoping (`AsyncLocalStorage`) lives in the caller, not here. `tools/entry-guard.mjs` enforces the
portable entry set, and `src/__tests__/entry-surface.test.ts` pins the root closure count, its two
external specifiers and a failure fixture for a new builtin (including one reached through a
relative import). Adding a `node:` import to the root graph is a contract break, not a refactor; a
new file in the graph changes the pinned count and must update this contract with it.

## Behaviour a consumer observes

- **Empty versus absent completion.** `complete()` returns the text for the `LLM` interface and
  keeps returning `''` when the provider sent no content, because one `200 null` costs one
  question rather than a dispatch. A host that needs to tell the cases apart calls
  `completeReading(prompt, opts)`, which resolves with
  `{content, contentPresent, finishReason}`: `contentPresent` is true only when the provider's
  `message.content` was a JSON string (`content: ''` with `contentPresent: true` is a genuinely
  empty string), and `finishReason` is `choices[0].finish_reason` when it is a string, else `null`.
- **Per-call usage entry.** `observeUsage(next)` installs one process-wide observer and returns a
  restore function. The observer is called with `(usage, truncated, call?)`, where `call` is a
  frozen `UsageCall` `{model, priced, promptTokens?, completionTokens?, truncated}`: `model` is the
  adapter's configured model, `priced` is false when the response carried no usable `usage` block,
  and the token fields are **absent** (not zero) in that case. Forwarding it into
  `tally.record(usage, truncated, call)` keeps `tally.entries()` in call order without changing
  `tally.snapshot()`. `cacheHitPromptTokens` is a **subset** of `promptTokens`, never an addition
  to it.
- **Retry result.** `retryableFetchWithStats` resolves with `RetryOutcome`:
  `response`, `attempts`, `retried`, `rateLimited`, `retryAfterHonoured`, and optionally `refusal`
  (a retryable response that was not retried) or `exhausted` (every attempt failed without a
  response). The server's `Retry-After` is reported on `refusal.retryAfterMs` (milliseconds, or
  `null` when absent) — it is the server's ask, not the backoff slept. A `retry-after` whose wait
  exceeds `retryBudgetMs` is not slept and is still surfaced on the refusal with reason
  `retry-after-beyond-budget`. `pacer` is the production seam when it is `sharedRequestGate(...)`
  or `sharedAdaptiveGate(...)`; a hand-written `{reserve, observe?}` object is the test seam. Its
  wait is not charged to `retryBudgetMs`.
- **Invalid loop options.** `retrieveStepwise` refuses clampable bounds with
  `StepwiseOptionsError` (`name`, `option`, `value`, and the message
  `StepwiseOptions.<option> must be <requirement>, got <value>.`), while `maxSteps: 0` is a
  supported zero-call control that returns the seed retrieval with `stop: 'step-limit'`.

## Evidence

- `packages/cortex-ai/src/__tests__/entry-surface.test.ts` — closure pin, failure fixture, entries.
- `packages/cortex-ai/src/__tests__/openai-compatible-empty-body.test.ts` — empty/absent reading.
- `packages/cortex-ai/src/__tests__/usage-call-entry.test.ts` — per-call entry and tally forwarding.
- `packages/cortex-ai/src/__tests__/retry.test.ts` — refusal fields and `retry-after` surfacing.
- `packages/cortex-ai/src/__tests__/agent/loop.test.ts` — named option error and zero-call control.
