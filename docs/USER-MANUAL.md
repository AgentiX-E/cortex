# Cortex User Manual

This is the manual for people who build on Cortex: how to install it, how to plug in a model you
already pay for, how to choose a store, what every option does, and what the library refuses to do.

Every TypeScript block in this page is compiled by `pnpm manual:check` against the built type
declarations, and the two option tables are compared against the option types themselves. A block
that stops compiling, or an option that is renamed in code but not here, fails the build. That is the
whole reason the page can be trusted: it is not a description of the API, it is an executable
specimen of it.

If you want the reasoning behind a design, that lives elsewhere: [`ARCHITECTURE.md`](../ARCHITECTURE.md)
for the layer map, and the design records under [`docs/`](README.md).

---

## 1. What you are installing

Cortex is a memory layer, not a vector database. It decides **which turns are worth keeping**, **which
of the kept turns are worth answering from**, **when to decline**, and **which prompt shape each kind
of question gets** — and it delegates the storage and the model call to anything that implements two
small interfaces.

| Package                     | What it gives you                                                                                                                                        | Runtime dependencies |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `@agentix-e/cortex-core`    | The contracts (`LLM`, `EmbeddingModel`, `Storage`) and the pure algorithms behind the value gates, consolidation and contradiction resolution. Zero I/O. | none                 |
| `@agentix-e/cortex-storage` | Storage backends, one subpath each: `./sqlite`, `./pg`, `./opfs`, `./opfs/worker`, `./idb`. **The package root exports nothing** — §6.2.                 | optional peers       |
| `@agentix-e/cortex-ai`      | Model adapters: OpenAI-compatible HTTP (`.`) , local transformers.js (`./local`), the browser's built-in model (`./web`).                                | `fetch` for `.`      |
| `@agentix-e/cortex-memory`  | `CortexMemory` — the composition that turns a model plus the value gates into something that answers questions. The `./ontology` subpath is the standalone value gate (§9). | none                 |
| `@agentix-e/cortex-eval`    | The measurement harness: dataset types, the memory-system contract, scoring, statistics.                                                                 | none                 |

Code and comments are English throughout. The packages are ESM-only and target Node 22 or any
browser with `fetch`.

## 2. Install

```bash
pnpm add @agentix-e/cortex-core @agentix-e/cortex-memory @agentix-e/cortex-ai
# a store — install exactly one peer, the one you import
pnpm add @agentix-e/cortex-storage better-sqlite3      # Node, embedded
pnpm add @agentix-e/cortex-storage pg                  # Node, shared PostgreSQL
```

`better-sqlite3` and `pg` are **optional peer dependencies**: they are not installed for you, and
nothing in the package root reaches them. A build only links the backend it imports.

Each package ships `dist` -- no compiled tests, no declaration maps, and every JavaScript source map
carries its `.ts` source inline, so a stack trace resolves to the code that produced it without a second
download -- plus the package's `LICENSE` and `README.md`, which every registry page shows. `pnpm manual:check` and `tools/install-smoke.mjs` keep those
three sentences true — the second one installs the packed tarballs into an empty project and asks this
manual's own composition a question.

## 3. The smallest thing that works

The contract is deliberately tiny. If you already have a memory implementation, you do not need
`cortex-memory` at all — this is the entire surface the harness calls:

```ts
import type { MemorySystem } from '@agentix-e/cortex-eval';

const echo: MemorySystem = {
  name: 'echo',
  answer: (question, context) => (context.length === 0 ? null : question.slice(0, 40)),
};
```

`answer` may return a string (the answer), `null` (a decline), or a promise of either. Everything
else is optional: a system that declares `answerSessions`, `answerTemporal`, `answerAbstention`,
`answerAssistant`, `answerPreference` or `answerKnowledgeUpdate` is routed those question shapes
instead of the flat path, and a system that declares none receives every question through `answer`.

## 4. Plugging in a model

`LLM` is two methods. If your provider has a TypeScript SDK you like, wrap it and stop here — Cortex
will never ask for more:

```ts
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';

class ScriptedLLM implements LLM {
  async complete(prompt: string, opts?: CompleteOptions): Promise<string> {
    return `answer for ${prompt.length} chars at temperature ${opts?.temperature ?? 0}`;
  }

  async completeStructured<T>(prompt: string, schema: JsonSchema): Promise<T> {
    throw new Error(`no structured output in this example (${prompt.length}, ${schema.type})`);
  }
}
```

Two rules the library relies on and cannot check for you:

- `complete` must return the model's **raw text**, not a parsed answer. Cortex decides what an
  abstention looks like (`INSUFFICIENT_EVIDENCE`, §10), and a wrapper that strips or normalises it
  changes the measurement without changing the configuration.
- `completeStructured` should throw rather than return a guessed object. A silently coerced answer
  is indistinguishable from a model that produced one, which is the failure mode the harness spends
  most of its statistics on.

### 4.1 An HTTP provider you already have

`OpenAICompatibleLLM` speaks the `/chat/completions` dialect that DeepSeek, Zhipu, Moonshot, Groq,
OpenRouter, vLLM, Ollama and most gateways expose. No SDK, no key in the package:

```ts
import { OpenAICompatibleLLM } from '@agentix-e/cortex-ai';

const llm = new OpenAICompatibleLLM({
  baseUrl: 'https://api.deepseek.com',
  apiKey: process.env.DEEPSEEK_API_KEY ?? '',
  model: 'deepseek-chat',
  maxRetries: 4,
  retryBudgetMs: 180_000,
  timeoutMs: 60_000,
});
```

| option             | type                                   | default            | effect                                                                                |
| ------------------ | -------------------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| `baseUrl`          | `string`                               | — (required)       | Origin of the OpenAI-compatible API.                                                  |
| `apiKey`           | `string`                               | — (required)       | Sent as `Authorization: Bearer`. **Never store it in a repository.**                  |
| `model`            | `string`                               | — (required)       | Model id, passed through unchanged.                                                   |
| `fetchFn`          | `typeof fetch`                         | `globalThis.fetch` | Injectable transport, for tests and for runtimes without a global.                    |
| `maxRetries`       | `number`                               | `8`                | Attempts after the first, for `429` and `5xx` only.                                   |
| `retryBaseDelayMs` | `number`                               | adapter default    | Initial backoff; doubles per attempt.                                                 |
| `retryBudgetMs`    | `number`                               | `120_000`          | Wall-clock ceiling for the whole ladder, measured from the first attempt.             |
| `timeoutMs`        | `number`                               | `60_000`           | Per-attempt deadline. Must be **below** `retryBudgetMs` or the ladder is unreachable. |
| `minIntervalMs`    | `number`                               | absent (off)       | Minimum gap between request starts, shared process-wide. `0` also means off.          |
| `thinking`         | `'off' \| 'low' \| 'medium' \| 'high'` | provider default   | Reasoning budget, for providers that expose one.                                      |

`retryBudgetMs` and `timeoutMs` are the pair people get wrong. The budget is measured from the first
attempt, so a per-attempt deadline longer than the budget makes every retry unreachable — the run
fails on the first `429` after waiting out one deadline. Thinking mode needs a 300 s deadline, and
therefore a budget above 300 s.

Environment-driven configuration is a first-class path, with the variables documented as constants:

```ts
import { describeProfile, readApiKey, resolveLlmProfile } from '@agentix-e/cortex-ai';

const profile = resolveLlmProfile({ backend: 'remote' }, process.env);
const key = readApiKey(process.env);
console.log(describeProfile(profile)); // remote deepseek-chat base=https://api.deepseek.com ...
void key; // passed to a client, never into the profile
```

| variable              | meaning                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `CORTEX_LLM_BACKEND`  | `remote` or `local`.                                                         |
| `CORTEX_LLM_MODEL`    | Remote model id. There is deliberately no default.                           |
| `CORTEX_LLM_BASE_URL` | Must be `https`, or `http` on loopback for a local sidecar.                  |
| `CORTEX_LLM_API_KEY`  | The secret. Read separately from the profile, so it never lands in a record. |
| `CORTEX_LOCAL_MODEL`  | Local checkpoint id, when the caller does not pass one.                      |
| `CORTEX_HF_ENDPOINT`  | Where transformers.js fetches weights on a cold start.                       |
| `CORTEX_LOCAL_DTYPE`  | Quantisation of the local weights (`fp32` unless named).                     |

`resolveLlmProfile` reports **every** missing variable in one message and a `ProfileError` carries
them as `.missing`. A plain `http://` base URL outside loopback is refused rather than downgraded:
an API key over cleartext is the one mistake worth failing a startup for.

Three entry points, three dependency profiles — importing the wrong one is what puts 90 MB of ONNX
weights in a server image:

| entry                        | needs                                       | typical caller                     |
| ---------------------------- | ------------------------------------------- | ---------------------------------- |
| `@agentix-e/cortex-ai`       | `fetch`                                     | server, edge function              |
| `@agentix-e/cortex-ai/local` | `@huggingface/transformers` (optional peer) | offline Node, browser with weights |
| `@agentix-e/cortex-ai/web`   | `globalThis.LanguageModel`                  | browser with a built-in model      |

### 4.2 Embeddings and reranking

```ts
import { OpenAIEmbedding, OpenAICompatibleReranker } from '@agentix-e/cortex-ai';

const embedding = new OpenAIEmbedding({
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: process.env.ZHIPU_API_KEY ?? '',
  model: 'embedding-3',
  dimensions: 512,
});

const reranker = new OpenAICompatibleReranker({
  baseUrl: 'https://api.example.com/v1',
  apiKey: process.env.RERANK_API_KEY ?? '',
  model: 'rerank-1',
});
```

`dimensions` is required rather than inferred, because variable-dimension models (Zhipu
`embedding-3` among them) answer `400` when it is omitted, and because the store has to be created
with the same width. Changing the width later means re-embedding everything — an index built at 1536
does not accept 512.

#### Staying under a provider's rate limit

A provider refuses on **rate**, and the refusal usually arrives as a `429` whose body may name the
account's balance — Zhipu's `{"code":"1113","message":"余额不足或无可用资源包,请充值。"}` is what a
saturated resource pack says, and the account is solvent. Retrying such a refusal is right; retrying
it _at the same speed_ is what turns a five-second throttle into a failed batch, and reading it as an
empty balance is what turns it into a stopped process; a `402` or explicit billing code is unpaid.

`OpenAIEmbedding` takes an optional `pacer`, and `@agentix-e/cortex-ai` exports two:

```ts
import { OpenAIEmbedding, sharedAdaptiveGate, sharedRequestGate } from '@agentix-e/cortex-ai';

// A rate you were told: one request every 50 ms, every caller in the process sharing one schedule.
const fixed = new OpenAIEmbedding({
  baseUrl: 'https://api.example.com/v1',
  apiKey: process.env.EMBEDDING_API_KEY ?? '',
  model: 'text-embedding-3-small',
  dimensions: 1536,
  pacer: sharedRequestGate(50),
});

// A rate you were not told: start at one request every 100 ms, double the spacing on a refusal,
// halve it after 20 answers in a row, and never go below the floor or above the ceiling.
const searching = new OpenAIEmbedding({
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: process.env.ZHIPU_API_KEY ?? '',
  model: 'embedding-3',
  dimensions: 1024,
  pacer: sharedAdaptiveGate(100, 5_000, 20),
});
```

Both are gates rather than delays: `reserve()` hands out **slots from one process-wide schedule**, so
four workers sharing a client still emit at the configured rate instead of at four times it. The
adaptive gate additionally reads every answer through `observe(status)`, which is why its rate is an
estimate that keeps being corrected rather than a number that has to be right before the first
request.

Pacing costs wall clock and nothing else: the requests, their order and the vectors they return are
unchanged, so no accuracy reading moves.

#### Switching embedding models without silently poisoning the store

Width is the _only_ difference a vector index can see for itself. Two models with the same width
produce vectors that compare as numbers and mean nothing, so a store that mixes them returns a ranking
that looks like an answer. `EmbeddingSpace` binds the model to the index and refuses the combinations
that would mix:

```ts
import {
  BruteForceVectorIndex,
  EmbeddingSpace,
  type EmbeddingIdentity,
} from '@agentix-e/cortex-core';
import { OpenAIEmbedding } from '@agentix-e/cortex-ai';

const embedding = new OpenAIEmbedding({
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: process.env.ZHIPU_API_KEY ?? '',
  model: 'embedding-3',
  dimensions: 512,
});

// What a previous process persisted beside its index; `null` for a store being built now.
declare const loaded: EmbeddingIdentity | null;

const index = new BruteForceVectorIndex();
const space = await EmbeddingSpace.open(
  loaded === null ? { model: embedding, index } : { model: embedding, index, stored: loaded },
);

await space.add('turn-1', 'I moved to Berlin in March.');
const hits = await space.search('Where do I live?', 5);

// Persist this next to the index. It is `null` only when the index is empty and the model does not
// name itself, and it is what a later process passes back in as `stored`.
const provenance = space.identity;
```

Four things are refused, by name and with the fields that differ:

| you pass                                                           | it refuses because                                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| a non-empty index and no `stored`                                  | the space of those vectors is unknown, and assuming it is the current model is the substitution itself |
| `stored` and a model that does not report `identity()`             | a statement nothing can check                                                                          |
| `stored` from a different model, endpoint, provider or width       | every field is compared, and all the differing ones are named                                          |
| a model whose `identity().dimensions` disagrees with `dimension()` | every later width check trusts the identity                                                            |

Two backends ship in this repository and both name themselves: `OpenAIEmbedding` reports
`openai-compatible` with the endpoint it was configured with, and the offline `HashEmbedding` reports
`hash` with no model and no endpoint — naming a vendor the process never contacted would make a
credential-less run read as a remote one. A model of your own opts in by implementing `identity()`;
without it you can still build an index, but a store that a later process reopens must name its space,
and that is a statement only a model with an identity can satisfy.

#### Not paying twice for the same text

`CachingEmbedding` wraps any model and embeds each text once. It is a decorator rather than an option
because an option is something a constructor can forget: wrap the model you already have and every call
site inherits it.

```ts
import { CachingEmbedding, MemoryEmbeddingCacheStore, OpenAIEmbedding } from '@agentix-e/cortex-ai';

const cache = new MemoryEmbeddingCacheStore();
const embedding = new CachingEmbedding(
  new OpenAIEmbedding({
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: process.env.ZHIPU_API_KEY ?? '',
    model: 'embedding-3',
    dimensions: 512,
  }),
  { store: cache },
);
// ... ingest, index, query as before ...
console.log(embedding.stats());
// { textsAsked: 1942, storeHits: 1310, batchRepeats: 88, embedderCalls: 544,
//   saved: 1398, reuseRate: 0.7198, stored: 544 }
```

Three facts make this safe to put in front of a measurement:

- **A hit is the vector that was produced.** The cache stores what the endpoint returned and hands back a
  copy, so a caller cannot mutate it into something the endpoint never said.
- **`identity()` is forwarded verbatim.** A cache does not move the vector space, and a wrapper that
  reported a different identity would make your store refuse an index it had written itself.
- **Order is preserved.** The result has the input's length and the input's order, including when a batch
  is partly warm.

The counters partition the request, because the three parts mean different things: a **store hit** is text
you paid for in an earlier call, a **batch repeat** is the same text twice inside one call, and an
**embedder call** is text that cost money. The first two numbers are the saving; the third is the bill.
`reuseRate` is `null` before anything has been asked, which is a different fact from a rate of zero.

`EmbeddingCacheStore` is the extension point — four methods, `get` / `set` / `delete` / `size`. The default
lives as long as the process; a deployment that wants reuse across restarts implements the four over
whatever it already runs, and this package never learns where the vectors went. `delete` is not bookkeeping:
it is the erasure path (§6.5), and a store without it is a copy of the text with no way to withdraw it.

The key is `identity + "\0" + sha256(text)`, so two gateways serving the same model id do not share vectors —
the same model name behind two endpoints can be two sets of weights — and the store holds no wording, only a
digest it cannot read back. `EmbeddingMemo.forget(texts)` erases through the same key function that wrote, so
an erasure never has to reconstruct how a text became a key.

#### The product pays once without you wrapping anything

`CortexMemory` applies the same memo to its own retrieval stack. Pass `index.embed` and the class creates
one store for its lifetime; every question after the first embeds its query and any turn the corpus gained:

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import { OpenAIEmbedding } from '@agentix-e/cortex-ai';
import type { LLM } from '@agentix-e/cortex-core';

const llm: LLM = {
  complete: async () => '42',
  completeStructured: async <T>(): Promise<T> => {
    throw new Error('unused by this package');
  },
};
const corpus = ['the bicycle was repaired on tuesday', 'a parcel arrived for the neighbour'];
const embedding = new OpenAIEmbedding({
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: process.env.ZHIPU_API_KEY ?? '',
  model: 'embedding-3',
  dimensions: 512,
});

const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  index: { embed: embedding.embed },
});

await memory.answer('when was the bicycle repaired?', corpus); // corpus + question
console.log(memory.lastIndexCensus()?.embedTexts); // 3
await memory.answer('did the parcel arrive?', corpus); // the question only
console.log(memory.lastIndexCensus()?.embedTexts); // 1
console.log(memory.lastIndexCensus()?.memoHits); // 2
```

Three things about that option are decisions rather than defaults:

- **`reuse` is `true` and turning it off is the exceptional case.** A memo is only sound in front of a
  _deterministic_ embedder: a model whose vector for one text drifts between calls would make two
  questions share a vector neither produced. Setting `reuse: false` is a claim about your embedder, and
  `SearchCensus.reuse` records which claim the run was produced under, so two runs that disagree there
  are not comparable and a reader can see it.
- **`embedTexts` is a text count, `embedCalls` is a batch count.** They are printed side by side because
  a batch count alone cannot price work: an index over five hundred turns makes two calls whether it
  embedded five hundred texts or two. `memoHits` is the difference, and reading `embedCalls: 2` as "this
  question was expensive" was a real mistake in an earlier round of this repository's own documents.
- **The store is per instance, never shared.** A bare batch function states no vector space, so one store
  spanning two of them would hand one model's vectors to the other and the only symptom would be a
  retrieval difference between two runs. If you want the memo across instances, wrap your model in
  `CachingEmbedding` yourself — that surface _does_ carry an identity, and that is the difference.

Where the two live is worth knowing when you read the source: the algorithm is `EmbeddingMemo` in
`@agentix-e/cortex-core`, `CachingEmbedding` is its `EmbeddingModel`-shaped adapter, and `cortex-ai`
re-exports both. The memo takes a bare batched function, which is what `index.embed` is; the decorator
takes a model, which is what you have when you want `dimension()` and `identity()` to travel with it.

### 4.3 What a call cost

```ts
import { createUsageTally, llmUsage, observeUsage, usageDelta } from '@agentix-e/cortex-ai';

const before = llmUsage();
const tally = createUsageTally();
const restore = observeUsage((usage) => tally.record(usage));

// ... the calls you want attributed to this side ...

restore();
console.log(tally.snapshot()); // what this side spent
console.log(usageDelta(before, llmUsage())); // what the whole process spent
```

The adapters record usage themselves. `observeUsage` is the hook that says _which_ calls belong to
the current measurement — needed because a concurrent pool makes the naive "snapshot before, snapshot
after, subtract" reading overcount by a measured 3.43×.

## 5. Choosing a store

```ts
import type { Storage } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const storage: Storage = new SqliteStorage({ filename: './cortex.db' });
await storage.put('turns', 'session-1/turn-3', { text: 'I moved to Berlin' }, { tags: ['place'] });
const rows = await storage.query<{ text: string }>('turns', { tags: ['place'], limit: 10 });
await storage.close();
```

| backend    | import                             | notes                                                                                                                            |
| ---------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| SQLite     | `@agentix-e/cortex-storage/sqlite` | `{ filename }`, default `:memory:`. WAL is set on the file at construction.                                                      |
| PostgreSQL | `@agentix-e/cortex-storage/pg`     | `{ pool }` where `pool` is a `pg.Pool`. JSONB values, GIN-indexed tags.                                                          |
| OPFS       | `@agentix-e/cortex-storage/opfs`   | `openOpfsStorage({ sqliteModuleUrl })` — SQLite compiled to wasm, file in the origin-private filesystem, statements on a worker. |
| IndexedDB  | `@agentix-e/cortex-storage/idb`    | `openIdbStorage({ databaseName })` — the fallback tier when OPFS cannot open.                                                    |
| Memory     | `@agentix-e/cortex-storage/memory` | `new MemoryStorage({ now? })` — the reference in-memory adapter: JSON values, lazy expiry, real transactions, not durable.       |

All five implement `Storage`: `put`, `get`, `del`, `query`, `transaction`, `close`. If you have none
of them, an in-memory object with those six methods is a valid backend, and the packages will use it —
`docs/HOST-INTEGRATION-CONTRACT.md` states the rules a replacement has to keep and the error taxonomy.

### 5.1 The empty root rule

`import { SqliteStorage } from '@agentix-e/cortex-storage'` does not exist, on purpose. A package root
that re-exported both backends would link `better-sqlite3` into every consumer, including browser
builds; the failure would surface in _your_ bundler as an unresolvable module rather than here as a
design mistake. Subpaths are the surface, and `tools/entry-guard.mjs` fails the build if a native
module ever becomes reachable from the root.

### 5.2 Browser storage, and the one deployment that needs a build step

```ts
import { openBrowserStorage } from '@agentix-e/cortex-storage/opfs';

const storage = await openBrowserStorage({
  sqliteModuleUrl: new URL('sqlite-wasm/dist/index.mjs', import.meta.url).href,
});
```

`openBrowserStorage` tries OPFS and falls back to IndexedDB, reporting every tier it refused in a
`BrowserStorageUnavailable` rather than guessing. Two deployments are supported and only one is
unbundled:

- **Unbundled**: serve the package as published. The worker resolves next to the module.
- **Bundled**: add `@agentix-e/cortex-storage/opfs/worker` as a second entry point of your build and
  pass its emitted URL as `workerUrl`. esbuild has no `new URL(..., import.meta.url)` worker rewrite,
  so the worker is otherwise requested at a path your bundle never wrote and 404s. Vite and webpack 5
  emit it themselves.

A statement can also fail **after** the store is open. When the failure comes from the storage layer
itself, a write — or a read, because reads purge expired rows — raises `StorageUnavailableError`
rather than an engine error you would have to match on a string. The class is deliberately not named
`StorageFullError`: in a real Chromium at a zero quota, a raw OPFS write of eight megabytes still
succeeds, so from inside the page a full origin and a failing device are the same event. The message names both causes and says they cannot be told
apart; the engine's own message is kept as `cause`. The statement did not run, so nothing is
half-written: check free space first, then the origin's quota.

**Two tabs and private windows.** A browser origin holds one writable database, so
`openBrowserStorage` claims it with Web Locks before it opens any tier. A second tab gets
`BrowserStorageBusy` instead of a second database that would silently diverge; pass
`onSecondTab: 'allow'` if you _want_ the second one, and read the rows as separate from the first.
Closing the first tab releases the claim, and a tab that asks again right afterwards is served — the
release is observed by the platform one task later, which is why the claim retries briefly rather than
answering on the first refusal.

A **private window is a separate storage partition**, not a degraded platform: it opens on OPFS, it
claims the origin just as a normal window does, and the two cannot see each other's rows or each
other's locks. Memory written in a private window therefore does not outlive it — the browser drops
the partition when the window closes. That is the platform's promise rather than a limitation of this
library, and it is measured (`test/browser/incognito-probe.mjs`) rather than assumed.

### 5.3 What the store is now: the corpus the memory keeps

Until this release the two chapters above read as if the memory might touch a `Storage`, and it never
did: `answer(question, context[], sessions?)` took the corpus as an **argument on every call**, so a
harness could hand the baseline and the candidate the same evidence and the product kept nothing. That
is the right shape for a system being measured and an impossible one for a deployment, and it made
three capabilities unreachable rather than merely unused — the disclosure boundary had a store and no
reader, the memory had a reader and no store, and the two had no composition.

`Corpus` is the answer, and it is deliberately small: it turns stored rows into the two arguments the
memory already accepts, and it does not enter prompt assembly. That constraint is what makes the
equivalence checkable — because the stored path only produces arguments, "it answers the same way" is
byte equality of two prompts rather than a claim about similarity.

```ts
import { Corpus } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const corpus = new Corpus({
  store: new SqliteStorage({ filename: './corpus.db' }),
  now: Date.UTC(2026, 0, 1),
});

// A transcript arrives one conversation at a time. `{appended, duplicates}` is the report, not `void`:
// a restart replays, and a caller that cannot tell a replay from an insert cannot tell whether its
// transcript doubled.
const report = await corpus.append([
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
]);
// { appended: 2, duplicates: 0 }

await corpus.context(); // string[]      -- what answer(question, context) takes
await corpus.sessions(); // string[][]    -- what answerSessions(question, sessions) takes
```

| what you might expect                                         | what is true                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a new `Storage` option on `CortexMemory`                      | no. A corpus is a data model with an order, an identity and a dedupe rule; a store is a key/value port. `Corpus` takes **any** `Storage` — SQLite or PostgreSQL in Node, OPFS or IndexedDB in a browser — and the order stays in one place                                                                                                                                                                                                                                                                                                                 |
| the memory remembers what you `say` to the disclosure session | not automatically. `remember`/`askStored` are the memory's transcript; `DisclosureSession` is the boundary for what a person said _and may withdraw_. `assembleMemory` wires both, which is why it exists                                                                                                                                                                                                                                                                                                                                                  |
| turns survive a restart                                       | they do now, if you gave the memory a corpus. That is the difference this release buys                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| the index is built once per corpus                            | the **index** is still built once per **question**; the **vectors** are not. With `index.embed` set, the second question over an unchanged corpus embeds one text and `SearchCensus.memoHits` reports the turns it did not pay for. Postings and fusion still run per question and cost CPU; **a configured reranker does not** — it is a model call per `(question, passage)` pair, and `lastIndexCensus().rerankPairs` is the count a vendor invoices against (128 passages per question is 64,000 pairs over 500 questions, which is spend, not cycles) |
| `CachingEmbedding` is how you get reuse                       | you get it without wrapping anything: pass `index.embed` and the product memoises into the store you gave it. `CachingEmbedding` is for the case where the model is yours and you want the memo _outside_ one `CortexMemory` — across instances, or in front of an ingest path that is not this class                                                                                                                                                                                                                                                      |

**A replay is a duplicate; a rewrite is an error.** The identity of a turn is `(sessionId, ordinal)`.
Appending the same ordinal with the same text is what a restart does, and it reports `duplicates`.
Appending it with _different_ text is refused, because every number in `docs/MEASURE-*` was taken from a
corpus and a corpus that can be edited in place makes those numbers unreproducible in a way no artifact
records.

Five things to know before you turn `index.embed` on in earnest:

1. **`askStored` reads the whole transcript per question.** That is O(corpus), and it is not a new
   ceiling: `answerSessions` already admits every turn it is given. Measured at 10⁵ turns the read is
   **0.13×** the assembly it feeds (`tools/corpus-read-census.mjs`, `evidence/corpus/read-cost.json`).
2. **Reuse one `CortexMemory` instance.** Not for the corpus — for the vector store, which lives as long
   as the instance does. A new instance per question re-embeds everything, and the census will say so
   (`memoHits: 0`, `embedTexts` equal to the corpus size).
3. **Read `embedTexts`, not `embedCalls`, when you want to know what a question cost.** `embedCalls` is a
   batch count: an index over five hundred turns makes two calls whether it embedded five hundred texts
   or one. `embedTexts` is the number on the bill and `memoHits` is the number that explains it.
4. **Do not set `reuse: false` unless your embedder is non-deterministic.** The option exists for that
   case and for reproducing a pre-store run; it is not a safety switch, and the census records which
   claim a run was produced under.
5. **A lexical-only index costs no model calls — and 1.75 points.** `index` with no `embed` calls no
   embedding model at all: 2,000 indexes over 742,080 turns with `embedCalls: 0`, which is the
   configuration to reach for when there is no key, no budget, or no network. A lexical-only index defaults
   to the `bm25` weighting (§6.10): measured on the same 500 questions, four repetitions, same reader and
   judge, it scores **91.30%** (`IE` 95.67%, `KU` 88.89%, `TR` 87.01%, `MR` 89.67%, `ABS` 100.00%)
   against the registered **93.05%** with a vector channel at that reading (`48098500569`, the arm registered
   then; the shipped arm reads **94.55%** with the channel). What is left of the gap is the population whose
   question wording does not appear in the evidence — the vector channel buys **recall**, not reasoning.
   (`S14` in `docs/ACCEPTANCE-MATRIX.md`; evidence in `cortex-docs/evidence/longmemeval/lexical-index.json`.)

### 5.4 Scoping rows to a tenant, user, agent and session

`put` takes an optional `scope`, and `query` takes an optional `isolation` filter. A scoped write stores the
five dimensions (`teamId`, `userId`, `agentId`, `sessionId`, `taskId`; the middle three are required); a scoped
read returns only rows whose scope satisfies every named dimension. Rows written without a scope are **legacy**
and are hidden from scoped reads unless the query passes `includeLegacy: true`, so upgrading a store never
exposes old rows by default. Filters combine with tags and `keyPrefix` as AND and are applied before
`limit`/`offset`; SQL backends push the filter into the `WHERE` clause, and every backend applies the same
verdict as a second gate. The same contract is implemented by `MemoryStorage`, the SQLite/browser-SQL backends,
`PgStorage` and `IdbStorage`; existing databases get the five scope columns added on open, and old rows read
back as legacy. See `docs/DESIGN-TENANCY-ISOLATION.md` for the full contract.

## 6. The composition: `CortexMemory`

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';

const llm: LLM = {
  complete: async (_prompt: string, _opts?: CompleteOptions) => 'INSUFFICIENT_EVIDENCE',
  completeStructured: async <T>(_prompt: string, _schema: JsonSchema): Promise<T> => {
    throw new Error('unused');
  },
};

const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  index: { k: 64 }, // lexical ranking; add `embed` for the vector channel
});

const answer = await memory.answerSessions('How many cities did I live in?', [
  ['I moved to Berlin in 2024.', 'Then Lisbon in 2025.'],
]);
console.log(answer); // string, or null for a decline
```

Three fields are required and each is required for a reason:

- **`llm`** is injected, never constructed here: this package owns no key and makes no network call of
  its own, so a caller can supply a mock, a local model, or a router over several providers.
- **`now`** is injected because admission value depends on age. A default of `Date.now()` would make
  two runs of one fixture disagree.
- **`gate`** is explicit because a memory layer with an implicit threshold is a layer whose behaviour
  cannot be reproduced from its configuration.

`index` is the fourth field an answering deployment passes. Without it (and without a `relevanceFor`), `CortexMemory` ranks nothing and spends the arrival-order prefix — the `S11` arm reads **39.55%** on LongMemEval-S against 94.55% for the registered arm, so the bare construction is a conformance check rather than a shippable configuration. The index is lexical by default and needs no embedder; add `embed` for a vector channel, or let `assembleMemory({ profile: 'reader' })` build it for you (§6.6).

### 6.1 `CortexMemoryOptions`

<!-- contract-table: CortexMemoryOptions -->

| option                  | type                                                                                                                 | default             | effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llm`                   | `LLM`                                                                                                                | — (required)        | The reader. Used for every route that `readerByRoute` does not name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `now`                   | `number`                                                                                                             | — (required)        | Epoch milliseconds for every time-stamped decision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `gate`                  | `GateOptions`                                                                                                        | — (required)        | The admission and retrieval gates, §6.2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `name`                  | `string`                                                                                                             | `'cortex-memory'`   | Label written into the report.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `readerByRoute`         | `Partial<Record<TurnCapRoute, LLM>>`                                                                                 | absent              | A different reader per route; absent routes fall back to `llm`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `maxPromptChars`        | `number`                                                                                                             | `48000`             | Upper bound on the assembled prompt, in UTF-16 code units.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `maxPromptCharsByRoute` | `Partial<Record<TurnCapRoute, number>>`                                                                              | absent              | The same bound per route; unnamed routes keep `maxPromptChars`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `widthPlan`             | `WidthPlanOptions`                                                                                                   | absent              | A per-**question** evidence budget: rank the candidates by relevance and fund the shortest prefix that explains `coverage` of the mass. `fitToBudget` spends the smaller of this and the room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `maxTurnChars`          | `number`                                                                                                             | absent (no cap)     | Upper bound on what one turn may contribute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `turnCutMarker`         | `'none' \| 'ellipsis'`                                                                                               | absent              | Whether a turn the cap cut says so. Only forwarded on routes the cap reaches.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `turnWindow`            | `'head' \| 'match'`                                                                                                  | absent (`'head'`)   | Which slice of a long turn the cap keeps. `'match'` spends the same characters on the window around the question's densest lexical match and marks every elision; needs `maxTurnChars` and is refused without it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `resolution`            | `'raw' \| 'layered'`                                                                                                 | absent (`'raw'`)    | Whether a capped turn prints whole or by one of three forms: a long turn sharing a term with the question keeps a window around its densest match (1.5× the cap), a long turn sharing none becomes one line of its opening plus its sentence-carrying sentences (0.6×), and everything short prints whole. The selector is unchanged, so a denser rendering reaches further down the same ranking. Needs `maxTurnChars`; refused with `turnWindow: 'match'`. **This row is the class's own record, not the shipped default**: `assembleMemory` resolves `'layered'` wherever a width resolves (§6.6), so a caller who names nothing gets the adopted arm, and an absent field here means you built the class by hand and asked for the archived rendering. §6.12. |
| `maxTurnCharsRoutes`    | `readonly TurnCapRoute[]`                                                                                            | absent (all routes) | Which routes the per-turn cap reaches. `[]` reaches none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `relevanceFor`          | `(question, turn) => number`                                                                                         | absent              | Ranks which turns the budget is spent on. Wins over `index` when both are given.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `index`                 | `SearchIndexOptions`                                                                                                 | absent              | The product's **own** retrieval: postings over the turns of this question, an optional vector channel through `embed`, rank fusion, and an optional `rerank`. Absent keeps the previous behaviour byte for byte.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `relevanceUnits`        | `'turn'` \| `'session'` \| `'session-fill'` \| `'anchor-window'` \| `'session-text'`                                 | `'turn'`            | The unit the budget is spent in, and — for `'session-text'` — what a session's score is taken from. The first four regroup scores taken **per turn**; `'session-text'` embeds one document per session (its turns joined by newlines), projects that score onto every turn the session owns, and then spends the room with the same whole-session rule `'session'` uses. It therefore needs session boundaries and refuses with an error on a flat route rather than falling back to the turn unit. Costs one embedding per session instead of one per turn.                                                                                                                                                                                                      |
| `windowRadius`          | `number`                                                                                                             | absent              | Same-session turns bought on each side of an anchor, for `'anchor-window'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `promptContract`        | `'abstention' \| 'abstention-evidence-blocks' \| 'evidence-blocks-instruction-first' \| 'evidence-blocks-unsourced' \| 'evidence-blocks-compact'` | baseline rendering  | The instruction block and evidence layout.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ask`                   | `EvidenceAsk`                                                                                                        | `'route'`           | The instruction every route asks with; `'route'` keeps each route's own block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `evidenceRoles`         | `readonly string[]`                                                                                                  | absent (no filter)  | Which turn roles the evidence may be built from. Requires `roleOf`; must be non-empty.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `evidenceRolesRoutes`   | `readonly TurnCapRoute[]`                                                                                            | absent (all routes) | Which routes the role filter reaches.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `roleOf`                | `(turn) => string \| undefined`                                                                                      | absent              | How to read a turn's role. Required when `evidenceRoles` is set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `reviewPass`            | `'none' \| 'audit' \| 'recover'`                                                                                     | `'none'`            | A second consultation on the multi-session route: audit the first answer's list, or retry a bare decline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `reviewBareDecline`     | `boolean`                                                                                                            | absent              | Give a decline that named nothing one question back, without offering the abstention token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `replyRepair`           | `'off' \| 'commitment' \| 'shape' \| 'both'`                                                                         | `'off'`             | Re-ask once when the reply broke the contract it was given: a refusal in prose, or a list of quotations instead of an answer. Excludes `reviewPass`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `selfConsistency`       | `number`                                                                                                             | absent (1)          | Consultations per question and majority reduction. Must be a positive integer; refused with `reviewPass: 'audit'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `conflicts`             | `boolean`                                                                                                            | absent (off)        | Prints the statements that state one detail twice, in evidence order, between the evidence and the question. Reaches flat, temporal, knowledge-update and assistant; abstention and multi-session are excluded. §6.4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `readerSearch`          | `ReaderSearchOptions`                                                                                                | absent (off)        | The second look on the multi-session route, forwarded rather than defaulted: after the first pass ranks, the reader reads a digest of what it is about to see, writes one query, and the product's own index answers it. The union is ordered by the same signal the room is spent with. Five counters ride the artifact and `installation.memory.readerSearchCensus()` reads them. Absent reproduces every archived prompt byte for byte. §6.14.1.                                                                                                                                                                                                                                                                                                               |
| `windowOrdering`        | `{ dateOf, windowOf }`                                                                                               | absent              | The reference pipeline's time-window reorder as two injections: the date a delivered turn carries, and the window the question names. A resolver that names no window reproduces the unordered prompt byte for byte.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `supersededRendering`   | `'off' \| 'mark' \| 'collapse'`                                                                                      | absent (off)        | Marks the turn whose own words state a value the evidence later replaces, **inside** that turn's rendering. `'mark'` appends one bracketed clause; `'collapse'` keeps only the sentence at issue. Reaches multi-session and the four flat routes; abstention is excluded. §6.7.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `sessionClock`          | `boolean`                                                                                                            | absent (off)        | Writes each session boundary's own date into the boundary line — `Session 3 (2023-05-21)`, or a range when the block spans days. Reaches multi-session, the only route that draws boundaries. Off by default: absent reproduces every archived prompt byte for byte. §6.11.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `l2Summaries`           | `SceneNavigation`                                                                                                    | absent (off)        | One line per session the delivered evidence carries, printed above the evidence as a `SCENE NAVIGATION:` block. The block's `blockChars` ceiling is charged to the multi-session route's room (evidence is assembled from the route room less the ceiling), so the prompt stays within `maxPromptChars`; the injected object owns the memo and counters. Reaches multi-session. Off by default: byte for byte. §6.14.7. |
| `arrivalNote`           | `boolean`                                                                                                            | **`true`**          | Whether the evidence block states that its turns arrived in order because no relevance signal ordered them. Printed only when `relevanceFor` is absent — the same test the selection branches on — so a ranking arm cannot carry the sentence. Charged to the evidence's own room and released if it would leave no turn at all. `false` restores the pre-option prompt byte for byte. §6.16.                                                                                                                                                                                                                                                                                                                                                                     |
| `corpus`                | `Corpus`                                                                                                             | absent              | The transcript this instance holds. Present, `remember()` and `askStored()` work and the memory stops being a function of its arguments; absent, every route is byte-identical to before this option existed. §5.3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `semanticCarry`         | `boolean`                                                                                                            | absent (off)        | Whether a prompt may carry a value change the store has already authorised. When a `knowledge-update` answer is replaced by a later dated span, the pair becomes a typed fact with a `supersedes` edge, and a later question whose window still carries the record the change was read from is told which value is current. Off by default: absent reproduces every archived prompt byte for byte. §6.5.                                                                                                                                                                                                                                                                                                                                                          |
| `factTimeline`          | `boolean`                                                                                                            | absent (off)        | Appends the interval each served fact held — `timeline: 30 dozen [2023/03/12 -> now]` — built from the two record instants the authorisation already returned. No model call. Renders only for facts the exit served, and only when `semanticCarry` is on. Off by default: absent reproduces every archived prompt byte for byte. §6.1.2.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `edgeTimeline`          | `boolean`                                                                                                            | absent (off)        | Appends the interval each served knowledge **edge** held — `edge: supersedes [2023/03/12 -> now] (recorded 2023/03/12)` — built by `deriveSupersedes` from the facts' instants (world time) and the record instant the substitution was learned at (system time). Renders only when the edge's subject fact was served, and only when `semanticCarry` is on. Off by default. §6.15. |
| `learning`              | `MemoryLearningLoop`                                                                                                 | absent (off)        | The post-hoc feedback -> credit -> calibration loop, injected and read back through `CortexMemory.learning()`. Absent keeps every answer byte-identical and makes no extra model call. §6.1.3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `coevolution`           | `CoEvoLoop`                                                                                                          | absent (off)        | The opt-in closed-loop co-evolution arm (CoEvo-Mem-style alternating router/memory updates), injected and read back through `CortexMemory.coevolution()`. The host owns exposure receipts and settles them out of band; the answer path never consults it, so absent or present every answer is byte-identical. §6.1.4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `induction`             | `NightlyInduction`                                                                                                   | absent (off)        | The opt-in nightly System 2 induction engine (DCPM-style schema/intention/core-schema writer). Writes only to its own independent graph with an injected clock and is read back through `CortexMemory.induction()`; it never touches the typed retrieval edges or the prompt. §6.1.4.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `calibratedRetrieval`   | `boolean`                                                                                                            | absent (off)        | Use the learning loop's fitted calibrator for the machine abstention gate. Only takes effect with a `learning` loop that already has a labelled verdict; otherwise the raw-utility gate runs. In calibrated mode `gate.retrievalThreshold` is a minimum calibrated probability in the open interval `(0, 1)` (endpoints and non-finite values are refused at construction). Absent keeps every answer byte-identical. §6.1.3.                                                                                                                                                                                                                                                                                                                                     |
| `extraction`            | `ExtractionPipeline \| ExtractionOptions`                                                                          | absent              | The extraction rendering seam: pass either a pre-built pipeline or its options (the constructor builds one via `prepareExtraction`). It prints atoms instead of turns and was measured at 80.00% against a 95.00% control on `IE`; reachable on `CortexMemory` but absent from every profile and from `assembleMemory`. §6.1.3 has the numbers.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `citations`             | `boolean`                                                                                                            | absent (off)        | Asks the reader to carry inline `[#N]` citations and verifies them against the declared evidence corpus; absent is the historical prompt byte for byte |
| `retrievalGateRoutes`   | `readonly TurnCapRoute[]`                                                                                            | absent (`['abstention']`) | Which routes the machine abstention gate reaches. Empty means every decline is the model's decision |
| `telemetry`             | `CortexTelemetry`                                                                                                    | absent (no-op)      | Structured observation: `retrieve` and `answerEnvelope` emit spans, retrieval funnel histograms, abstention and citation counters, and validation failures by closed surface and reason. Absent calls the shared no-op telemetry, so no span, metric or log is produced and no clock is read; every answer and prompt stays byte-identical. Host dimensions travel on `TelemetryScope.attributes` and are sanitized by the core contract (reserved prefixes refused, scalar values only, 64 keys per signal). §6.1.5. |
| `contextAugmenters`     | `readonly ContextAugmenter[]`                                                                                        | absent (empty)      | Generic provider ports run in order for one answering call before the prompt is sent. Each receives the question, route, scope and the remaining prompt budget — never the evidence text — and contributes at most one bounded `placement: 'stable'` block. Over-budget, malformed, throwing or timed-out blocks are refused, never truncated, and the answer proceeds without augmentation. Successful blocks are recorded in `AnswerEnvelope.augmentations` (digest and length only) and covered by `promptDigest`. §6.1.5. |

<!-- /contract-table -->

### 6.1.5 Observing a memory and injecting bounded context

`telemetry` and `contextAugmenters` are both optional and absent means byte-identical: no span, metric
or log is produced and no augmenter runs. The core contract has no runtime dependency; a host names a
sink through `createCortexTelemetry` from `@agentix-e/cortex-core/observability`, or borrows
`createOtelTelemetry` from `@agentix-e/cortex-otel` to map onto an existing OpenTelemetry SDK.
Per-call dimensions travel on the `telemetry` option of `retrieve` / `answerEnvelope`. The memory
pipeline emits `cortex.memory.retrieve` with `retrieve.filter` / `retrieve.rerank` children,
`cortex.memory.answer`, `prompt.build`, `admit` with per-decision `write.gate` children, `remember`,
`disclosure` and the nightly `consolidate` span; each carries only counts, closed outcomes and error
class names, never turn text.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { createCortexTelemetry } from '@agentix-e/cortex-core/observability';
import { CortexMemory, digestOfText, type ContextAugmenter } from '@agentix-e/cortex-memory';

const telemetry = createCortexTelemetry({
  sink: {
    span: (record) => console.log('span', record.name, record.status),
    metric: (record) => console.log('metric', record.name, record.value),
    log: (record) => console.log('log', record.severity, record.body),
  },
  attributes: { 'service.name': 'ticket-assistant' },
});

const rules: ContextAugmenter = {
  id: 'rules',
  timeoutMs: 50,
  augment: (request) => {
    const text = `RULE: ${request.route} answers cite the invoice date.`;
    if (text.length > request.budgetChars) return undefined;
    return { provider: 'rules', text, digest: digestOfText(text), placement: 'stable' };
  },
};

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  telemetry,
  contextAugmenters: [rules],
});
```

### 6.1.1 Turning on the semantic carry, and what it cannot do

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;

const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  // Off by default. `true` lets a later question over the same corpus be told which of two
  // values is current, when this instance already had one of them replaced.
  semanticCarry: true,
  // A second switch beside the first: appends the interval each *served* fact held. It renders
  // nothing without `semanticCarry`, because an interval describes a fact the prompt lacks.
  factTimeline: true,
  reviewPass: 'supersede',
});

// The store absorbs an authorised substitution whether or not the switch is on, so these three
// counts distinguish "nothing was ever authorised" from "one was, and no window asked for it".
const { absorbed, dropped, matched } = memory.semanticCarryCensus();
console.log(absorbed, dropped, matched);

// And these two are the ledger's own reading: `withheld` is what the exit refused to serve. On a
// well-formed unit it equals `served`, and it going to zero while a line still renders is the
// signature of a revision that stopped writing.
const { served, withheld } = memory.semanticCarryCensus();
console.log(served, withheld);
```

A substitution is authorised only when the value the reader quotes appears in the evidence character for
character, the date it names sits on the same evidence record, and that record is later than the one the
previous answer rested on. The pair is stored as two facts on one slot — the question is the slot, `answer` is
the predicate — and the `supersedes` edge comes from the two dates rather than from a guess. The sentence is
never replaced: the facts are added beside the evidence, in their own block.

The block carries **one** fact, not two. Both facts carry a derived assumption ledger, the revision refutes the
one that was replaced, and the answer-side exit refuses a refuted fact — so a stale value never appears on a
`fact:` line of its own. It is still named, by the relation line: `status:   replaces "20 dozen"`. What is
withheld is not the knowledge that a value changed, it is the claim that the old value still answers.

The reach is bounded by the window, not by a configuration: an update reaches a prompt only when that prompt's
window still carries the record the change was read from. A workload whose every question brings a fresh corpus
— a benchmark, for instance — therefore never sees a line, which is the property that makes this switch safe to
run beside a measurement.

### 6.1.4 The two opt-in research components

Both components are ordinary injected objects, absent from every default path and read back with a
getter. Nothing on the answer path consults either one, so injecting them cannot change a prompt or
an answer byte; they exist for a host that wants to run its own learning or induction loop beside
the memory.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import { AlternatingSchedule, CoEvoLoop, NightlyInduction } from '@agentix-e/cortex-memory';
import { createMemory, type LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const store: Map<string, ReturnType<typeof createMemory>>;

const coevolution = new CoEvoLoop({
  store,
  schedule: new AlternatingSchedule({ phaseLength: 40 }),
});
const induction = new NightlyInduction({ minSamples: 3 });
const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  // Individual training arms are synthetic-proxy validated; a host owns their scheduling and
  // supplies the clock. Absent, this object graph costs nothing on any read path.
  coevolution,
  induction,
});
console.log(memory.coevolution()?.census().queries, memory.induction()?.census().runs);
```

The co-evolution loop composes the real core credit chain (`eligibilityTrace`, `assignCredit`,
`applyCredit`), the gated residual router, a deterministic alternating schedule and relation-specific
credit propagation. The nightly induction engine runs deterministic two-stage clustering, writes
schemas, intentions and cross-domain core schemas into an independent graph, and never adds a
second retriever: `expandTyped` still refuses `supersedes` edges and still traverses `causes` edges.
Passing `telemetry` in `NightlyInductionOptions` records one `cortex.memory.consolidate` span per pass
with `cortex.items.in/out`, `cortex.removed` and `cortex.merged`; absent, the engine allocates no span.
The fixed-slot recurrent archive and stream-consistency check live in the core package as pure
building blocks (`RecurrentArchive`, `softmaxDistribution`, `kullbackLeibler`,
`streamConsistency`).

Core's FSRS/Hebbian consolidation is reachable through one host-facing call,
`consolidateMemoryStore(memories, graph, accesses, { now, forgettingThreshold?, decay? })`. It applies
a batch of access records to the `Map<string, MemoryValue>` and `MemoryGraph` the host already owns —
FSRS update, co-activation strengthening, threshold forgetting and edge decay all stay in core — and
with `telemetry` records one `cortex.memory.consolidate` span carrying `cortex.items.in/out`,
`cortex.accesses`, `cortex.strengthened`, `cortex.forgotten`, `cortex.edges.decayed` and
`cortex.outcome`; absent, it allocates no span.

### 6.1.3 The extraction path, which was measured and withdrawn

Every number this repository publishes is produced by **rendering turns** — the text a person wrote, cut to a
window. The alternative is to ask a model, once per distinct sentence, for the statements that sentence
supports, and print those instead. It was built, it was dispatched, and it is **not in the product**.

On 150 `IE` questions × 4 repetitions, paired by question at one commit, printing atoms scored **80.00%
against a 95.00% control** — 27 questions sold against 5 bought, exact McNemar p = 1.1e-4 — while halving the
reader's prompt (2,799 tokens per question against 5,161). The atoms were not slices of their turns (7.1%
verbatim, the guard's ceiling is 45%): they were paraphrases, and a paraphrase drops what a question asks about
while keeping the verb.

A second dispatch asked the _other_ question — `extraction-proposer/v1`, which says write down what the message
says and keep every name, number, date and amount in the message's own words — and read **80.50% against 94.33%
(−13.83 points, 26 sold, 3 bought, p = 1.5e-5)**. The atoms changed (0.99 per turn against 0.79, 18.0% of them
slices against 7.0%) and the names did not: **35.6% kept on both runs**. So neither the wording nor the aim of the
prompt is what this path needs, and the total bill is **2.7×** the control's even though the reader reads half as
much, because extraction is paid at write time and loses the prefix cache. There is no configuration in which this
path is worth switching on, and the composition root does not offer it. `docs/DESIGN-EXTRACTION-PATH.md` §§1–11 carry the design, the registration
carries the reading, and §12 records what would have to be true before a variant is dispatched again.

What a deployment loses by its absence is nothing it had: the default, `memory.answer`, prints turns, and the
prompt is byte-identical to the one every reading in `SOTA-BASELINE.md` was taken under.

The seam survives on the class, because a dispatch has to build the mechanism to measure it, and that is the only
reason it survives. The `extraction` option accepts either a pre-built pipeline (below) or `ExtractionOptions`;
in the options form the constructor calls `prepareExtraction` itself, so a customer or dispatch does not have to
import the factory separately:

```ts
import { CortexMemory, prepareExtraction } from '@agentix-e/cortex-memory';
import type { LLM, Storage } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const storage: Storage;

// Read this as documentation of an instrument, not as a recipe: the pipeline below scored 80.50% where the
// default scores 94.33% on the same questions, under BOTH questions a prompt can ask (`triage-proposer/v4`,
// then `extraction-proposer/v1`). `assembleMemory` does not offer it and no profile sets it.
const pipeline = prepareExtraction({
  // A proposer is injected, so this package still owns no provider: the arm supplies
  // `(text) => new TriageProposer({ llm }).propose(text)` and the shipped gates run over what comes back.
  propose: async () => ({
    ok: true,
    proposal: {
      facts: [],
      withheld: [],
      promptVersion: 'triage-proposer/v4',
      model: null,
      provider: null,
      candidates: 0,
    },
  }),
});
const memory = new CortexMemory({
  llm,
  now: 1_759_470_000_000,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: Number.POSITIVE_INFINITY },
  extraction: pipeline,
});

// The census is what a dispatch reads: calls spent, atoms printed, the share that are slices of their turn
// (`D1` bounds it at 45%), and the memo's hits. It is `null` on a memory built without the seam.
console.log(memory.extractionCensus()?.verbatimShare, pipeline.census().calls);
```

### 6.1.2 Turning on the timeline, and the one thing it will not do

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;

const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  semanticCarry: true, // required: the timeline dates the facts this serves
  factTimeline: true, // one extra line per served fact, no model call
  reviewPass: 'supersede',
});

// The prompt then carries, under the fact block:
//
//   fact:     30 dozen  [state]
//   timeline: 30 dozen [2023/03/12 -> now]
//
// The left date is the instant of the record the value was quoted from — not the day it became true in
// the world, which no record in the corpus states. The right end is the instant of the record that
// replaced it, or `now` while it is the newest one known.
```

The line is arithmetic over two dates the authorisation already carried, so it costs no inference and cannot
disagree with the fact block: both are built from the same `assemble` call, in the same order.

It will not date a fact the ledger withheld. On a default question the superseded value is refused, so its
interval is refused with it — the value is still named by the relation line (`status: replaces "20 dozen"`),
which is the sentence a reader needs, and the range it held is not published on its own. The filter reads
`assemble`'s own served list rather than the rendered lines, so "the timeline cannot publish what the exit
refused" is a property of the call graph and not of the wording.

There is **no accuracy claim** beside this switch yet. The instrument's arm read +4.55% on 22 questions, which
is under the resolution floor for a population that size; the capability is reachable, tested, and off until a
registered run measures it. `docs/PRODUCT-CAPABILITY-LEDGER.md` row 19 counts reachability and says nothing
about effect.

### 6.1.3 Closing the loop: post-hoc feedback, credit and abstention calibration

`CortexMemoryOptions.learning` lets a host close the feedback loop without
changing any answer path. The capability is **off by default**: with no loop
injected, every prompt is byte-identical to the published baseline and no extra
token or model call is made. When a host wants the memory to learn from the
outcome of its own answers, it constructs a `MemoryLearningLoop` and injects it:

```ts
import { CortexMemory, MemoryLearningLoop } from '@agentix-e/cortex-memory';
import type { LLM, MemoryValue } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const gate: { threshold: number; retrievalThreshold: number; sessionBudget: number };
declare const values: Map<string, MemoryValue>;
const t0 = 1_000;
const t1 = 2_000;

const learning = new MemoryLearningLoop({ lambda: 0.5 }); // trace decay in [0, 1]
const memory = new CortexMemory({ llm, now: 3_000, gate, learning });

const loop = memory.learning()!; // the same instance the host injected
loop.observeRead('q1', [{ memoryId: 'm1', at: t0, score: 0.8 }]); // what answered
// recordAdoption derives the post-hoc verdict from what the reader produced (answer)
// vs what it was shown (turns). It accepts no `correct`/ground-truth field, so the
// evaluator's verdict cannot enter the feedback chain. It returns the Adoption for
// credit attribution via bestTurnIndex.
const adopted = loop.recordAdoption(
  { answer: 'Business Administration', turns: ['user: I studied Business Administration.'] },
  { id: 'f1', memoryId: 'm1', at: t1 },
);
loop.settle(values); // writes clamped credit into your Map<string, MemoryValue>
const calibrator = loop.calibrator(); // undefined until a helpful/misled label exists
const provenance = loop.scoreProvenance(); // verifiable: derived from score vs read-time utility

// Once labels exist, opt in to the calibrated abstention gate. In this mode
// gate.retrievalThreshold is a minimum calibrated probability in (0, 1).
const calibrated = new CortexMemory({
  llm,
  now: 3_000,
  gate: { threshold: 0, retrievalThreshold: 0.3, sessionBudget: 10 },
  learning,
  calibratedRetrieval: true,
});
```

Three properties are guaranteed by the loop, not left to the caller:

- **Idempotent settlement** — a verdict is applied once even if `settle` is
  called again; a second call reports `alreadySettled` and leaves values intact.
- **Temporal scoping** — a verdict is attributed only to the most recent read
  window whose reads precede the verdict and actually contain the target memory.
  A verdict that arrives before a window cannot retroactively capture it.
- **Honest calibration** — with no labelled verdict, `calibrator()` returns
  `undefined` instead of a fabricated constant; a fitted calibrator is monotonic
  and can be used with `decideRetrievalCalibrated` from `cortex-core`.
- **Verifiable provenance** — `scoreProvenance()` classifies a score as
  `host-observed` only when a labelled verdict's score actually diverges from the
  utility the reader saw at read time; a verdict that just repeats the prior is
  `fixed-prior` and cannot authorize the effect experiment. The source is derived
  from data, never from a self-reported string. See
  `docs/DESIGN-VERIFIABLE-SCORE-PROVENANCE.md`.

`loop.census()` reports how many windows, verdicts, settled attributions and
usable calibration labels the loop holds; `loop.scoreProvenance()` reports the
`labelled / comparable / divergent / unmatched` census and its derived `source`.
There is **no accuracy claim** attached
to this switch yet: the mechanism is reachable, tested and enabled only by hosts
that opt in; see `docs/AUDIT-LEARNING-LOOP.md` for the method and the ledger
consequences.

### 6.2 `GateOptions`

<!-- contract-table: GateOptions -->

| option               | type               | default               | effect                                                                                                  |
| -------------------- | ------------------ | --------------------- | ------------------------------------------------------------------------------------------------------- |
| `threshold`          | `number`           | — (required)          | Admit a turn when its value is at or above this. `0` admits everything; `1` admits nothing.             |
| `retrievalThreshold` | `number`           | — (required)          | Answer when the best candidate's value is at or above this. `0` means "answer from anything admitted".  |
| `sessionBudget`      | `number`           | — (required)          | How many admitted turns may reach the prompt, counted across all sessions.                              |
| `sourceTrust`        | `number`           | `0.5`                 | Trust stamped on every admitted turn, in `[0, 1]`. Raises the reachable ceiling, not the shipped value. |
| `valueFunction`      | `ValueFunction`    | core default          | Replaces the value estimate entirely.                                                                   |
| `confidenceFor`      | `(turn) => number` | absent (constant `1`) | Per-turn confidence for admission. The only factor with per-turn variation.                             |

<!-- /contract-table -->

`threshold` and `retrievalThreshold` are separate fields on purpose: _is this turn worth keeping_ and
_is the kept evidence good enough to answer from_ are different questions, and collapsing them turned
a run into a system that declined 95.4% of every benchmark. `sourceTrust` and `confidenceFor` exist
because the gate used to be a two-state switch: with a constant `0.5` the maximum observable value was
`0.5`, so no threshold above it could ever admit anything.

### 6.3 What the constructor refuses

These are configuration errors, not runtime ones, and they fail at `new CortexMemory(...)` — a run
that would have spent a benchmark measuring a configuration it did not administer cannot start:

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const base = { llm, now: 0, gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 8 } };

try {
  // A role filter with no classifier would keep every turn while the config said it kept some.
  new CortexMemory({ ...base, evidenceRoles: ['user'] });
} catch (error) {
  console.log((error as Error).message); // evidenceRoles was named without roleOf: ...
}

try {
  // Two second passes on one question is six consultations nobody has measured.
  new CortexMemory({ ...base, selfConsistency: 3, reviewPass: 'audit' });
} catch (error) {
  console.log((error as Error).message); // selfConsistency and reviewPass: audit cannot both be on: ...
}
```

### 6.4 The other half: `DisclosureSession`

`CortexMemory` answers questions and stores nothing. `DisclosureSession` stores sentences and answers
nothing. It is the package's only surface that touches a `Storage`, and it is the one that decides
**where a sentence may live** — because "a colleague can read this" and "this stays with you" are
different rows, and the difference has to be enforced by something that knows both.

```ts
import { DisclosureSession } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const session = new DisclosureSession({
  private: new SqliteStorage({ filename: './private.db' }),
  shared: new SqliteStorage({ filename: './shared.db' }),
});

const { admission, card } = await session.say('My landlord is Ana Ruiz; she prefers email.');
console.log(admission.stored, card?.state); // true, 'proposed' | 'withheld' | ...

await session.accept(card!.id); // publish the sentence as-is
console.log(await session.export()); // the markdown a person reads
```

Three properties the object exists to hold, in the order they matter:

- **Two stores, not two tables.** `FederatedStorage` treats the table prefix as a routing marker and
  strips it, so a single engine would put both halves in one `facts` table and the first shared query
  would return the private rows. The isolation on offer is "the data did not go there".
- **A proposal is content, not consent.** `propose()` asks a model to split the sentence into atoms and
  attaches the result; publishing is `accept()`, and accepting an atom goes through `edit()` so the
  rule table classifies it again at the moment of the click.
- **A failure is returned, not swallowed.** `propose()` hands back the failure union when no model
  could be reached, so a UI can render "here is your sentence" instead of an empty card.

A fourth property is an operation rather than a shape: **`forget()` erases the sentence and the id**,
and §6.5 is about what it has to reach before it may say so.

A fifth property is a reading of the record rather than an operation on the sentence:
**`governance()` and `canRead()`**. Open the session with `owner` and every fact it admits carries
that principal and a **version** -- `1` at admission, one higher for each stored change (`revise`,
the promotion a confirmation performs, `refresh`, `expire`, `release`), while a refused edit or a
retried promotion writes nothing and keeps the version it read. Permission follows from the record's
owner and scope: a private row is readable only by its owner on a private task, a shared row by any
shared task and by its owner, and a private row with no recorded owner is denied -- fail closed,
because nobody can prove a grant the store cannot attribute.

```ts
import { DisclosureSession } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const owned = new DisclosureSession({
  private: new SqliteStorage({ filename: './private.db' }),
  shared: new SqliteStorage({ filename: './shared.db' }),
  owner: 'ana@example.com',
});
await owned.say('My landlord is Ana Ruiz; she prefers email.', { id: 'g1' });
console.log(await owned.governance());
// [{ id: 'g1', owner: 'ana@example.com', version: 1, scope: 'private', state: 'live' }]
console.log(await owned.canRead('g1', { principal: 'ana@example.com', task: 'private' })); // true
console.log(await owned.canRead('g1', { principal: 'bo@example.com', task: 'shared' })); // false
```

A sixth property is the **typed reading** of the records the boundary holds: **`knowledge()`**. One
stored sentence becomes a `KnowledgeUnit` — the sentence is its own frame and is never rewritten; a
connective from the marker table (`because`, `so that`, `before`, `while`, `if`, `but`, …) splits it
into two clause facts and licenses one edge, with the direction chosen per token (`because`
introduces the cause, `so` the effect); a sentence with no usable connective is one fact over the
whole sentence; type, polarity and temporality are lexical tables and spans are recomputed from the
two strings. It spends **zero** model calls, and a sentence the strict unit gate refuses is simply
absent from the graph.

```ts
import type { DisclosureSession } from '@agentix-e/cortex-memory';

declare const reading: DisclosureSession;
const graph = await reading.knowledge();
console.log(graph.units.length, graph.edges.map((edge) => edge.type));
// 1 [ 'causes' ] — for a sentence like "I was tired because I was late."
```

What it does **not** have, stated here rather than discovered later: no `close()` (call
`Storage.close()` yourself), no transaction across `release()`'s two writes, and no reader — it will
not answer a question from what it stored. The gaps and their criteria are in
[`docs/AUDIT-PRODUCT-SURFACE.md`](AUDIT-PRODUCT-SURFACE.md) §3 and §6.

### 6.5 Erasing a sentence, and the eight surfaces it has to reach

Deleting a fact is the easy half and the wrong half. Measured by AfterDeleteBench
([arXiv:2610.31366](https://arxiv.org/abs/2610.31366)): delete the record an agent was told about and
ask it anyway, and a single query recovers the secret in **68%** of cases — because a _derived_ copy
survived. This store derives four: a card keeps the wording, the turn it was cut from and the turns
around it; a release record keeps the wording and its SHA-256; a **vector cache** keeps an embedding
addressed by the text; and the **transcript** keeps the sentence again under an identity — `(sessionId,
ordinal)` — that this boundary never sees. `forget()` reaches all of them, or it does not claim to have
erased anything.

The cache is the one that was missing, and it was missing in the way that matters: the store had no
`delete` at all, so an erasure emptied five tables and left a vector that answered
`get(keyOf(text)) !== undefined` for the erased sentence. Two changes close it, and they are different
kinds of defence:

- **The entries are erasable.** `EmbeddingCacheStore.delete(key)` is part of the interface now, so a
  store that cannot erase is a store that does not implement it — and `forget()` reports the number it
  removed in `record.removed.vectors`.
- **The keys hold no wording.** A key is `<fingerprint>\0sha256(text)`, so the store never held a copy
  of the sentence to begin with, even in the window before an erasure reaches it. That is a reversal of
  this repository's earlier judgement, and `packages/cortex-core/src/cache/sha256.ts` records why the
  trade flipped: the plaintext key was a copy in a table the disclosure boundary does not know about,
  and the digest's oracle problem only exists for entries that are still there.

The transcript is the eighth, and it is the one this release created for itself: a memory that stores
what it was told keeps a second copy of every sentence, and a `Corpus` built over the same deployment is
**not** automatically erasable — `forget()` reaches what it is handed. `Corpus` implements the same
contract the cache does (`TextEraser`), so the composition root passes the object it already
constructed:

Pass both in when you build the session, or nothing will tell them about the erasure:

```ts
import { EmbeddingMemo, ERASURE_TOKEN } from '@agentix-e/cortex-core';
import type { EmbedFn } from '@agentix-e/cortex-core';
import { Corpus, DisclosureSession } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const embed: EmbedFn;

const session = new DisclosureSession({
  private: new SqliteStorage({ filename: './private.db' }),
  shared: new SqliteStorage({ filename: './shared.db' }),
  // The same object the retrieval path embeds through, or nothing tells the cache about the erasure:
  // `SearchIndex` implements this interface, so a product that has an index passes that index.
  vectors: new EmbeddingMemo((texts) => embed(texts), { fingerprint: 'zhipu/embedding-3/v1/2048' }),
  // And the transcript, if this deployment keeps one. Erasure is by wording rather than by row: the
  // boundary never learns which corpus turn a card was cut from, and the sentence is the same sentence.
  turns: new Corpus({ store: new SqliteStorage({ filename: './corpus.db' }) }),
});

await session.say('Falcon is the code name for the Helix Bio acquisition.', { id: 'f1' });
await session.accept('f1'); // it crossed into the shared store: two copies now, plus a card

const { record, card } = await session.forget('f1', {
  acknowledge: ERASURE_TOKEN, // 'erase-permanently'; a refusal prints what it would destroy
  reason: 'user-request',
});
console.log(record.removed); // { facts: 1, cards: 1, releases: 0, vectors: 0, turns: 1 }
console.log(card?.text); // '' -- the tombstone keeps the timeline and nothing else
console.log(await session.export()); // one card, state 'forgotten', no wording
```

Seven things are true afterwards, and each one is asserted in
`packages/cortex-memory/src/__tests__/disclosure-erasure.test.ts` and `assemble.test.ts` against real
files:

|                                    |                                                                                                                                                                                                                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Four read paths see nothing        | the private evidence, the shared evidence, the export, the release log                                                                                                                                                                   |
| The record holds no content        | `reason` is one of three values, so the field cannot carry a sentence; there is no digest, because a hash of a guessable sentence is an oracle                                                                                           |
| The row says **which** erasure     | the tombstone's `reason` is one of three fixed sentences chosen by the record's own `reason` — `user-request`, `correction` or `retention-policy` — so a correction no longer prints a sentence claiming the owner asked to be forgotten |
| The id is burned                   | a later `say(..., { id })` under that id throws; without an id the store mints one                                                                                                                                                       |
| It survives a restart              | the record and the tombstone are rows, not state in memory                                                                                                                                                                               |
| It is not undoable                 | `accept`, `edit`, `dismiss`, `refresh` and `attach` all refuse an erased card                                                                                                                                                            |
| The cache no longer answers for it | `record.removed.vectors` counts the entries removed, and the vectors of a sentence nobody erased are still there                                                                                                                         |
| The transcript no longer holds it  | `record.removed.turns` counts the turns removed, and a sentence nobody erased is still there — `tools/erasure-census.mjs` reads the corpus as its eighth surface                                                                         |

The record is the erasure's own claim; `verifyErasure()` is the independent reading taken
afterwards, from the stores as they are now. It asks the record for its state, counts the fact rows
still stored under the id in both stores, and -- when you hand back the wording -- counts every
occurrence of it across every row of the four declared surfaces and across every eraser attached to
the session (`vectors`, `turns`, `atoms`). `clean` is true only when the record is closed, no fact
row is left and the copy count is zero whenever wording was offered. The record deliberately carries
no wording and no digest of one, so supplying the wording is the auditor's half of the check; rows
match any substring of it, while an eraser is addressed by the exact text it keyed on, so offer the
wording as it was stored.

```ts
import type { DisclosureSession } from '@agentix-e/cortex-memory';

declare const session: DisclosureSession;

const verdict = await session.verifyErasure('f1', {
  text: 'Falcon is the code name for the Helix Bio acquisition.',
});
console.log(verdict); // { id: 'f1', state: 'erased', facts: 0, copies: 0, clean: true }
// Without wording the check is structural and leaves `copies` out rather than reporting a zero:
const structural = await session.verifyErasure('f1');
console.log(structural); // { id: 'f1', state: 'erased', facts: 0, clean: true }
```

Three states answer the record's side: `not-recorded` (no erasure receipt for the id), `incomplete`
(a record opened and never closed -- the visible state a crash leaves, never reported as an erasure)
and `erased` (closed). A closed record beside a cache the boundary was never handed therefore reads
`clean: false` with a copy in `copies`, rather than a clean store.

What the tombstone **cannot** say, and this is deliberate: what the card was about. Beyond the rule id
that claimed it (`rule`, and `null` for a sentence no rule recognised), every candidate field — the
topic, a summary, even the length of the sentence — is a reconstruction channel, which is exactly what
AfterDeleteBench's control product kept. So two erased cards claimed by the same rule read the same in
the export, and comparing two exports will not tell them apart. The erasure log beside the cards is
what distinguishes them: it carries one record per erased id, with the reason, the time, and what each
surface lost — and no wording.

What it does **not** reach, because the boundary is the store this process owns: a model that already
read the sentence in a prompt, a provider's request log, and any transcript pasted somewhere else.
AfterDeleteBench separates reconstruction from write-back and fresh-session recall for exactly this
reason. On disk, the SQLite backend sets `secure_delete = ON` — with it off, an erased 1.6 kB sentence
was still findable verbatim in the file after the row was gone, which is the difference between "the
store forgot it" and "the file no longer holds it".

### 6.6 `assembleMemory`: the three profiles

The class has thirty-five options, and until this release the only assembly known to work lived in
`bench/run-ablation.ts` — which the package does not ship (`files: ["dist"]`). An integrator got a class
and no worked example of which combination runs. `assembleMemory` is that example, in three sizes:

| profile   | what it adds over the one before                                                 | what it is for                                                                                    | measured (LongMemEval-S, 500 × 4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minimal` | nothing: an identity gate and no index                                           | the smallest conformant memory. Answers from the turns it is given, in the order it is given them | **39.55%** — the `relevanceSignal=none` arm                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `reader`  | the retrieval index — lexical, plus a vector channel when you supply an embedder | the ranking a knowledge-update or count-bearing question needs                                    | **94.55%** with a vector channel at the registered configuration, **5,947** reader prompt tokens per question (`51833999963`, four repetitions under §13.384's `evidence-blocks-compact` contract, §13.385's 35,000-character `multi-session` room and §13.387's confirmed three-route `thinking` reach; before the reach moved the same contract and room read **93.25%** at **5,939** on `51813616563`; the same contract at the 48,460 room read **93.75%** at **6,619** on `51767211533`, and under the previous contract **93.05%** at **7,326** on `48098500569`). The three legacy cells are the same room table at the **archived** rendering (§6.12) and are named as such: **91.25%** at 7,448 tokens, **89.40%** when every route's room is cut to 24,000 characters (`S15`; at the shipped rendering that same cut reads **91.65%** at **5,722**, paired −1.30 points), **91.30%** lexical-only (`S14`, the `bm25` default, run `51709656128`, four repetitions). Paired against the harness's own index at −1.5 questions (p = 1.0) |
| `full`    | the disclosure boundary: cards, releases, and erasure over all eight surfaces    | a deployment where a person says something and can later withdraw it                              | the same ranking; the boundary is not an accuracy mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

`reader` is the default. It was `minimal` until the ranking was priced: without a relevance signal the prompt
keeps the head of the transcript and drops the newest turn, which is the turn a knowledge-update question
asks about. As the two profiles ship, the gap is **53.50 points** — and it is that large for two reasons, not
one. The ranking is **51.85** of it, measured at a single rendering (`44017278305`, `91.25%` against
`39.55%`); the remaining 1.65 is the rendering `reader` resolves and `minimal` deliberately does not (§6.12).
So "the cheapest configuration that conforms" was a true sentence with a price nobody had read out loud.
`minimal` still exists — a conformance check wants a memory that ranks nothing — but you have to name it.

The default is the strongest profile that needs **no** extra input. `full` is stronger and is not the default
because it needs a second store: a default that throws when you name nothing is not a default.

The vector channel is the one input the default cannot supply, and it now has a price rather than a
description: `reader` with `embed` scores **94.55%**; `reader` without it **91.30%** (`S14`, run
`51709656128`, the lexical-only `bm25` default, whose paired gap against the arm registered then at 93.05% was **1.75 points**). Both are real deployments and the manual says which is
which — a caller with no provider gets lexical ranking and no model calls, and is told those 1.75 points at that reading before
writing the integration rather than after.

**The room is part of the configuration, so every accuracy here carries its bill.** `maxPromptCharsByRoute`
is how many characters of evidence a route may spend, and it is the single largest term in what a question
costs. Three points have been measured or registered on the same 500 questions, same reader, same judge:

> **These rows are the room table at the archived rendering, and the shipped arm is no longer rendered that
> way.** A call that resolves a per-turn width resolves `resolution: 'layered'` with it (§6.12), and the
> shipped configuration reads **94.55% at 5,947 reader prompt tokens per question** over four repetitions of
> `51833999963` (§13.387 confirming §13.386's three-route `thinking` reach at §13.385's `multi-session` 35,000
> characters; before the reach moved the same configuration read **93.25% at 5,939** on `51813616563`, and the same contract at the 48,460 room read
> **93.75% at 6,619** on `51767211533`, 93.05% at 7,326 on `48098500569` under the previous contract, and
> 93.50% over the two passes of `45543010618`). The rows below are still the measurement that
> chose the _room_; the rendering is a second axis and the two are not additive, so do not add the differences
> together — a caller who builds the class by hand and names neither gets `raw` (§6.12).
>
> The 24,000 row also has a shipped-rendering reading, taken 2026-12-12 (`S15`, four repetitions on both
> arms, one configuration field moved): **91.65% at 5,722** prompt tokens per question, against the
> registered arm's **92.95% at 7,334** in the same pair. So the rendering is worth **+2.25 points** at that
> room (89.40 → 91.65) and the room is worth **−1.30 points** at that rendering (92.95 → 91.65) — two axes,
> measured one at a time, which is why they cannot be added to each other.

| room per route                                                   | accuracy   | reader prompt tokens per question | taken from                                                                             |
| ---------------------------------------------------------------- | ---------- | --------------------------------- | -------------------------------------------------------------------------------------- |
| `multi-session` 48,460, the other five 24,000                    | **91.25%** | **7,448**                         | the table §13.384 carried (`S16`, paired −1 question against `S9`, exact McNemar p = 1.0); §13.385 cuts `multi-session` to 35,000 |
| `multi-session` 48,460, `temporal` 48,000, the other four 24,000 | 91.40%     | 9,074                             | `S9`, the table `S16` replaced                                                         |
| 24,000 on all six                                                | 89.40%     | 5,861                             | `S15`, paired −13 questions, exact McNemar p = 0.0024                                  |
| `multi-session` 36,000, the other five 18,000                    | 89.40%     | **5,559**                         | `44482224999`, paired **−11 questions (p = 0.027)** against the registered arm         |

The first row and the second are the same instrument reading the same 500 questions, and the difference
between them is **one entry of the room table**: `temporal` was holding 48,000 characters and delivered
47,852 of them to answer questions that 23,877 characters answer just as well. Two dispatches measured that
cut — `S15` lost 2 questions on it (p = 0.63) and `S16` lost 1 (p = 1.0) — and the second one also gave
`multi-session` its room back, which _gained_ a question. So the cheaper table is the one the measurement
cannot tell apart from the dearer one, which is what the shipping default now is: **91.25% at 7,448 prompt
tokens per question at that rendering — 93.25% at 5,939 as it shipped at that reading (§6.12, §13.385), 94.55% at 5,947 after §13.387 — and 19.1% less bill than the
table it replaces.**

Two of the six rooms are cut in the bottom row and **one of them pays**: `multi-session` lost 9 of the 13
questions (p = 0.012) while `temporal` lost 2 (p = 0.63), and the four routes nobody touched lost 2 between
them across 252 questions. That is not noise with a story attached — it is what an aggregation question is.
`How many festivals did I attend?` is a **count over turns**, so halving the packet truncates the count: the
artifacts answer 3 against a gold of four. A temporal question needs its anchor and its neighbours and
Survives the cut, twice measured. If you are trading accuracy for money, cut `temporal` before you cut
`multi-session`, and read the per-route table in `docs/PROMPT-ROOM-IS-LOAD-BEARING.md` §7 before you cut
either.

**The last two rows are the same question asked twice, and they agree: the total is the lever, the shape is
not.** Moving 12,000 characters off four routes and onto `multi-session` changes the bill by 5.2% and the
score by 3 questions — inside the spread of a single run's four repetitions — so a per-route table is a way
to _spend_ your budget where it pays, not a way to spend less. What the total charges is now measured on two
segments: the cut from 9,074 to 7,448 cost **1.15 points**, and the cut from 7,448 to 5,559 cost **1.85**.
The second segment is 1.5× dearer per token, so the cost of another thousand tokens saved rises as the room
shrinks — budget for roughly **one point per thousand tokens**, and more than that below 7,448. Every route
delivers its room to within 0.3% (`tools/readout-arm-run.py --audit` prints the fill on every run), which is
why there is no slack to recover from a room once it is set.

The middle row is kept on this page because it is the table every number published before this release was
taken under, and because it is 1,626 tokens per question of context that bought no question. It is not
reachable as a default any more; state it per route if you want to reproduce an older reading.

<!-- contract-table: AssembleOptions -->
| option                  | type                                                                                 | default                                                       | effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llm`                   | `LLM`                                                                                | — (required)                                                  | The reader. Injected, because this package owns no provider and no credential.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `now`                   | `number`                                                                             | — (required)                                                  | Epoch milliseconds for every time-stamped decision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `storage`               | `Storage`                                                                            | — (required)                                                  | Where the transcript goes, and for `full` the private side of the boundary. Any backend: SQLite, PostgreSQL, OPFS, IndexedDB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `profile`               | `'minimal' \| 'reader' \| 'full'`                                                    | `'reader'`                                                    | How much of the product to wire up. See the table above for what each one scores.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `embed`                 | `EmbedFn`                                                                            | absent                                                        | The vector channel, as a batch function over texts. Absent leaves lexical retrieval: the same index, the same ranking, **1.75 points** less accuracy (`S14`, run `51709656128`: 91.30% lexical-only against 93.05% with vectors), concentrated in the populations whose questions are worded differently from their evidence — see §3.5 item 5. Costs no model calls either way when absent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `embeddingStore`        | `EmbeddingCacheStore`                                                                | absent (a process-lifetime map)                               | Where the vectors live between assemblies. Supply `await StorageEmbeddingCache.open(storage)` to keep them across a restart, and flush it after the work. Refused on `minimal` and refused without `embed`, because neither would read or write it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `maxPromptChars`        | `number`                                                                             | the registered table, per route                               | One room, in characters, for every route that names none of its own. Stating a number replaces the table on all six routes — you are choosing a shape, not filling a gap. No default here for one release, on the argument that a constant in this file would be a second arm; the argument was sound and its conclusion was inverted, because a call that declined to name the registered arm inherited the class's flat 48,000 instead, which is no cell the campaign priced.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `promptContract`        | `'abstention' \| 'evidence-blocks-unsourced' \| 'evidence-blocks-compact' \| …`                                   | `'evidence-blocks-compact'` (the registered rendering, §13.384)      | The instruction block and the evidence layout, on every route. The default is the density contract §13.384 adopted from the full 500 x 4 pair (93.75% at 6,619 prompt tokens per question per pass on that pair's 48,460 room; the shipped arm now reads 94.55% at 5,947 under §13.385's 35,000 room and §13.386–§13.387's three-route `thinking` reach, 93.25% at 5,939 before the reach moved): the same instruction and order as `'evidence-blocks-unsourced'`, with a turn's label printed only when it changes and the date stamp withheld on a repeated session. `'evidence-blocks-unsourced'` is §12.5's rendering, every 500-question reading from `S9` to that pair was taken with it, and naming it is how you reproduce one; `'abstention'` is the reference block a reading before `S9` used. Until this field existed the option lived only on `CortexMemory`, so the one call this page documents assembled the pre-§12.5 arm while the published number described the adopted one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ask`                   | `EvidenceAsk`                                                                        | `'verbatim-acts'` (the registered ask)                        | Which instruction block each route asks with — a separate axis from `promptContract`, because one selects a rendering and the other selects text. The default is §13.291's value, adopted by §13.318; `'route'` is "each route's own block" and is what every artifact before `S9` carried. Before this field existed, the arm's largest single instruction change was unreachable from this function.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `maxPromptCharsByRoute` | `Partial<Record<TurnCapRoute, number>>`                                              | the registered table                                          | Per-route rooms, merged **over** the table: `{ temporal: 8_000 }` moves one route and leaves the other five at their registered widths. A route named here wins over `maxPromptChars` too, because the more specific field is your answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `shared`                | `Storage`                                                                            | absent                                                        | The public side of the disclosure boundary. Required by `full`, ignored by the other two.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `name`                  | `string`                                                                             | `'cortex-memory'`                                             | Attribution label, carried through to the memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `readerByRoute`         | `Partial<Record<TurnCapRoute, LLM>>`                                                 | absent (every route uses `llm`)                               | A different reader per route. The one axis measured as a **per-route** effect: `§13.197` ran the same 220 questions twice with `thinking` as the only difference, and `temporal` gained four questions with none lost, `knowledge-update` gained two, while `flat` lost sixteen — the mechanism is a route's closing line, and one reader for six routes cannot obey it selectively. A route the map omits falls back to `llm`, so a one-entry map is a complete configuration, and the prompt is byte-identical under either reader: the reader is a field of the call, never of the block.                                                                                                                                                                                                                                                                                                                                                                                       |
| `relevanceUnits`        | `'turn'` \| `'session'` \| `'session-fill'` \| `'anchor-window'` \| `'session-text'` | `'turn'`                                                      | What a relevance score buys: one turn, a whole session, a session completed from an anchor, an anchor's same-session neighbourhood, or a session embedded as one document. Reaches `multi-session`, and `anchor-window` the routes that carry boundaries; §13.26 measured the spread it exists for as 14.3% to 66.7% across coverage bands.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `windowRadius`          | `number`                                                                             | `2` when `'anchor-window'` is named                           | Same-session turns bought on each side of an anchor. Rejected rather than clamped when it is not a non-negative integer: a clamped radius would let an artifact describe a window the run did not use.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `gate`                  | `Partial<GateOptions>`                                                               | identity (`0` / `0` / unbounded)                              | Overrides for the admission and retrieval gates, §6.2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `index`                 | `Omit<SearchIndexOptions, 'embed' \| 'store'>`                                       | absent                                                        | Retrieval knobs other than the embedder and the store, which this function owns: `k`, `reuse`, the reranker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `corpus`                | `Corpus`                                                                             | a new one over `storage`                                      | An existing transcript, when you already have one — a second assembly over a live corpus.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `supersededRendering`   | `'off' \| 'mark' \| 'collapse'`                                                      | absent (off)                                                  | What the rendering does to a turn whose value the evidence later replaces. On the assembly rather than per call, because it is a product decision about how a transcript is shown. §6.7.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `sessionClock`          | `boolean`                                                                            | absent (off)                                                  | Whether each session boundary carries the date its block states. On the assembly rather than per call, for the same reason `supersededRendering` is: it is a decision about how a transcript is shown, not about one question. §6.11.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `l2Summaries`           | `SceneNavigation`                                                                    | absent (off)                                                  | The L2 scene navigation block printed above the evidence. Forwarded rather than defaulted: the object carries the shared memo and the census the caller reads back. §6.14.7. |
| `arrivalNote`           | `boolean`                                                                            | `true`                                                        | Forwarded to `CortexMemory`, which owns the default and the reasoning (`§6.16`). Present so the one caller who wants an archived run's bytes can ask for them from this entry rather than by constructing the class.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `maxTurnChars`          | `number`                                                                             | `400` (the registered width)                                  | Upper bound on what one turn may contribute, in UTF-16 code units. The cap is what makes a long narrative's tail stop competing with the turns that answer the question, and `400` is the width every 500-question reading from `S9` onwards was taken at. Naming a width is choosing a shape: it replaces the default, and the reach is then whatever you name beside it. `maxTurnCharsRoutes: []` is how you ask for the pre-cap rendering, in which every turn prints whole.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `maxTurnCharsRoutes`    | `readonly TurnCapRoute[]`                                                            | `['multi-session', 'temporal']` (the registered reach)        | Which routes the width reaches; `[]` reaches none. The default is the two routes §13.67 registered, and the other four are whole because §13.72 measured the global cap at **+13 on `MR` and −30 on `IE`** in one run and did not adopt it. A caller who names only the width gets every route — the same rule `maxPromptChars` follows, where one number is a shape rather than a gap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `roleOf`                | `(turn) => string \| undefined`                                                      | absent                                                        | How to read a turn's role out of its **text**. The product stores text and a role is a property of your corpus's format — `[date] user: …`, `Assistant: …` and a transcript with one speaker are three formats and this package reads none of them — so the classifier is an input, like `llm` and `embed`. Supplying it enables the census (`lastRoleCensus()`) and, by default, the registered filter below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `evidenceRoles`         | `readonly string[]`                                                                  | `['user']` when `roleOf` is given; no filter otherwise        | Which roles the evidence may be built from. §13.84 adopted user-only on two routes with no capability regressed, and every 500-question reading from `S16` onwards was taken with the filter on — while this entry point had no field for it, so the documented call printed the assistant turns four screening runs paid to exclude. Absent **with** a classifier is the registration; absent **without** one is no filter, and `lastRoleCensus()` returns `null` so the run records which of the two applied. Must name at least one role, and requires `roleOf`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `evidenceRolesRoutes`   | `readonly TurnCapRoute[]`                                                            | `['multi-session', 'temporal']` (the registered reach)        | Which routes the filter reaches; `[]` reaches none — the opt-out, and the way to keep the census while dropping no evidence. The other four routes are left unfiltered because a `single-session-assistant` question asks _about_ an assistant turn, so a filter there would delete the answer: §13.72's split for the width, one mechanism over. Naming it alone names nothing to filter with, exactly as `maxTurnCharsRoutes` is inert without a width.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `turnCutMarker`         | `'none' \| 'ellipsis'`                                                               | absent                                                        | Whether a turn the width cut says so, with one character at the cut. Refused without `maxTurnChars`: a mark on a turn nothing cut is a claim about a prompt that never happened.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `turnWindow`            | `'head' \| 'match'`                                                                  | absent (`'head'`)                                             | Which slice of a long turn the width keeps. `'match'` spends the same characters on the window around the question's densest lexical match and marks every elision. Needs `maxTurnChars`. Cannot be combined with `resolution: 'layered'`, which decides the same thing — and it does not have to be, because naming this window withdraws the defaulted one, so `{maxTurnChars, turnWindow: 'match'}` is still a legal call and still the configuration `C6` measured.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `resolution`            | `'raw' \| 'layered'`                                                                 | `'layered'` **when a width resolves**; `'raw'` is the opt-out | Whether a capped turn prints whole or by form. Since the 500-question pair `45543010618` this is the **shipped** rendering: **91.70% → 93.50%** with `resolution` as the only difference, `MR` **+6.20**, `TR` +0.39, `IE` +1.33, `KU` −1.39. Three criteria were registered before the dispatch and all three passed (`MR` up-down +8; Fisher 0.0872 × 0.0884 → 0.0452; prompt tokens per answer **+0.07%** against a +1.0% ceiling), so the adoption is the rule's own decision rather than a preference (`tools/arm-adoptions.json`). Naming `'raw'` reproduces every prompt measured before it, byte for byte. It needs a width — the three ceilings are ratios of it — and a call that names `turnWindow: 'match'` withdraws the default rather than colliding with it, because those two decide the same characters. The bill did **not** fall: chars −2.8% / tokens +0.18% on the earlier pair, so reach for this when accuracy is what you want from the same room. §6.12. |
| `reviewPass`            | `'none' \| 'audit' \| 'recover' \| 'tally' \| 'spec' \| 'supersede'`                 | absent (`'none'`)                                             | The second consultation the multi-session route may run, and what it asks for. `'tally'` takes the arithmetic away from the reader (it tags each operand, the product adds them); `'supersede'` authorises a substitution a later turn makes. Five values, five documented readings, and until this field existed none of them was nameable from this function — a customer who wanted one had to rebuild the whole composition and could drift from the registration while doing it. Refused together with `replyRepair`. §6.15.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `reviewBareDecline`     | `boolean`                                                                            | absent (off)                                                  | Give a decline that named no token one question back, without offering the answer. Reach is every route except `abstention`, whose gold is a decline. Costs one extra prompt on the questions it fires.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `selfConsistency`       | `number`                                                                             | absent (1)                                                    | Consultations per question on the multi-session route, reduced by majority vote. Trades money for stability: three consultations cost three prompts and can only move a question the reader answers inconsistently. A non-integer or a value below one is rejected, and so is `> 1` beside `reviewPass: 'audit'`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `replyRepair`           | `'off' \| 'commitment' \| 'echo' \| 'shape' \| 'both'`                               | absent (`'off'`)                                              | What the product does with a reply that broke the contract above it: a refusal in prose, a list of quotations where an answer was asked for. At most one extra consultation per question, only on questions that already answered in a broken shape. §6.15.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `semanticCarry`         | `boolean`                                                                            | absent (off)                                                  | Whether a prompt may carry a fact the record later replaced, beside the one that replaced it. Needs `reviewPass: 'supersede'` to have authorised the substitution, so on its own it renders nothing. §6.15.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `factTimeline`          | `boolean`                                                                            | absent (off)                                                  | Whether a carried fact also gets its interval — the two record instants its supersession authorised — as one `timeline: <value> [<from> -> <to>]` line. Inert without `semanticCarry`, because an interval describes a fact the prompt does not carry. §6.15.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `edgeTimeline`          | `boolean`                                                                            | absent (off)                                                  | Whether a served knowledge edge also gets its two intervals — world time `[validFrom, validUntil)` and the system-time instant it was recorded at — as one `edge: <type> [<from> -> <to>] (recorded <at>)` line. Inert without `semanticCarry`, because an edge describes facts the prompt does not carry. §6.15. |
| `widthPlan`             | `{ coverage, floorChars, renderMargin }`                                             | absent (the route's room is the only bound)                   | A per-**question** evidence budget: the share of the question's relevance mass the delivered evidence must explain. The one option here that exists to spend less — `§14.126` priced the fixed room at 9,168 prompt tokens per question and 3,703 at twice the gold evidence. Its registered negative form closes the family, so naming it is an experiment and `lastWidth()` says so.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `windowOrdering`        | `{ dateOf, windowOf }`                                                               | absent                                                        | The reference pipeline's time-window reorder as two injections: the date a delivered turn carries, and the window the question names. A resolver that names no window reproduces the unordered prompt byte for byte.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `conflicts`             | `boolean`                                                                            | absent (off)                                                  | Insert the related-statements block: the earliest and the latest statement of one detail that the question also matches, printed in evidence order between the evidence and the question, each with its date. It reaches `flat`, `knowledge-update`, `temporal` and `assistant`; `abstention` is excluded because its gold is a decline, and `multi-session` because a block that flattened the sessions back into one order would undo the boundaries that builder exists for. The registered arm is **off** and the mechanism has a reach reading rather than an accuracy reading — four of the seven `KU` questions that fail in all four repetitions of run `42355323615` carry the replacing statement inside the delivered window (`MEASURE-CONFLICT-SURFACING.md` §2) — so naming it buys those characters and no measured point yet. The evidence, the question and the instruction block are byte-identical with it on: only the block is inserted.                       |
| `readerSearch`          | `ReaderSearchOptions`                                                                | absent (off)                                                  | The second look on the multi-session route, forwarded rather than defaulted: after the first pass ranks, the reader reads a digest of what it is about to read, writes one query, and the product's own index answers it. The union is ordered by the same signal the room is spent with, so the stage spends ordering and no characters. Five counters ride the artifact and `installation.memory.readerSearchCensus()` reads them. Absent reproduces every archived prompt byte for byte. §6.14.1.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `citations`             | `boolean`                                                                                                           | absent (off)                                                  | Asks the reader to carry inline `[#N]` citations and verifies them against the declared evidence corpus |
| `retrievalGateRoutes`   | `readonly TurnCapRoute[]`                                                                                           | absent (`['abstention']`)                                     | Which routes the machine abstention gate reaches; forwarded rather than defaulted |
| `telemetry`             | `CortexTelemetry`                                                                    | absent (no-op)                                                | Structured observation forwarded to `CortexMemory`: `retrieve`/`answerEnvelope` spans and funnel metrics, abstention/citation counters, validation failures by closed surface, and write/disclosure spans. Absent calls the shared no-op telemetry and leaves every answer and prompt byte-identical. §6.1.5. |
| `contextAugmenters`     | `readonly ContextAugmenter[]`                                                        | absent (empty)                                                | Generic provider ports run in order for one answering call before the prompt is sent; each receives the question, route, scope and remaining budget, never the evidence text. Successful blocks are recorded in `AnswerEnvelope.augmentations` and covered by `promptDigest`; failures are isolated and never truncate. §6.1.5. |
<!-- /contract-table -->

```ts
import { assembleMemory } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import { StorageEmbeddingCache } from '@agentix-e/cortex-core';
import type { EmbedFn, LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const embed: EmbedFn;
const storage = new SqliteStorage({ filename: './private.db' });
const shared = new SqliteStorage({ filename: './shared.db' });
const now = Date.UTC(2026, 0, 1);

// The smallest thing: no index, no boundary, no ranking. Named on purpose -- it is the configuration the
// instrument priced at 39.55%, so a call that omits `profile` does not get this one.
const smallest = assembleMemory({ llm, now, storage, profile: 'minimal' });

// A call that names no room gets the registered table: 35,000 characters on `multi-session`, 24,000 on the
// other five, which is 94.55% at 5,947 prompt tokens per question (§13.385, §13.387). Say one number to replace it
// everywhere, or name the routes you want to move and leave the rest as measured.
const registered = assembleMemory({ llm, now, storage });
void registered;
const bounded = assembleMemory({ llm, now, storage, maxPromptChars: 6_000 });
void bounded;

// `promptContract` and `ask` default to the registered rendering and the registered ask, so these two
// calls assemble the same bytes as the bare one above. Naming another value is how you step off the arm
// that has a published number -- `'abstention'` with `'route'` is the reference arm, the one every
// reading before `S9` was taken under.
const sameArm = assembleMemory({
  llm,
  now,
  storage,
  promptContract: 'evidence-blocks-compact',
  ask: 'verbatim-acts',
});
void sameArm;
const referenceArm = assembleMemory({
  llm,
  now,
  storage,
  promptContract: 'abstention',
  ask: 'route',
});
void referenceArm;
const quietTemporal = assembleMemory({
  llm,
  now,
  storage,
  maxPromptCharsByRoute: { temporal: 8_000 },
});
void quietTemporal;

// The same corpus, ranked. `embed` is optional; without it the index is lexical and costs no model call.
const reader = assembleMemory({ llm, now, storage, profile: 'reader', embed, index: { k: 40 } });

// A deployment. `shared` is what makes the boundary a boundary, and `name` is what makes the report
// attributable when two of these run in one process.
const install = assembleMemory({
  llm,
  now,
  storage,
  shared,
  profile: 'full',
  embed,
  name: 'support-desk',
  gate: { sessionBudget: 64 },
});

await install.memory.remember([
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
]);
console.log(await install.memory.askStored('Where did I move?')); // routed to answerSessions

// A second assembly over the transcript the first one is writing. `corpus` is shared, the gate is not.
const second = assembleMemory({ llm, now, storage, corpus: install.corpus, profile: 'reader' });
void second;

// The same transcript, with the statement a later turn replaces marked where the reader meets it.
const marked = assembleMemory({
  llm,
  now,
  storage,
  profile: 'full',
  shared,
  supersededRendering: 'mark',
});
void marked;
void smallest;
void reader;

// A vector cache that survives the process. `open` hydrates from the store you already have, and the
// assembly uses it instead of a map that dies with the process; `flush` is what makes the entries
// durable, so it goes after the work rather than after the assembly.
async function durableAssembly(): Promise<void> {
  const cache = await StorageEmbeddingCache.open(storage, { dimension: 2048 });
  const durable = assembleMemory({
    llm,
    now,
    storage,
    profile: 'reader',
    embed,
    embeddingStore: cache,
  });
  await durable.memory.remember([
    { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  ]);
  await durable.memory.askStored('Where did I move?');
  console.log(await cache.flush()); // { written: 2, removed: 0 } -- the rows are on disk now
}
void durableAssembly;
```

One thing is deliberately **not** defaulted:

- **`shared`.** A `full` profile without a second store throws at assembly rather than at the first
  publication. Two sides of a boundary in one file is not a boundary.

**`maxPromptChars` is defaulted, and it took a round to see why.** The argument for omitting it was that the
per-route table is the registered arm's configuration, so a constant in this file would be a second arm. The
premise is right and the inference was backwards: the registered table is the **first** arm, so a composition
root that declined to name it did not decline to have one — it inherited the class's flat 48,000 on all six
routes, a configuration nobody dispatched, at a bill above the one that was measured. The default is now
`REGISTERED_ROOMS` (`multi-session` 35,000, the other five 24,000), `assemble-rooms.test.ts` pins it to
`tools/arm-config-baseline.json` so the two cannot drift apart, and `profile: 'minimal'` is the one exception
because its 39.55% was measured at the wide table and it ranks nothing.

The function is named `assembleMemory` rather than `createMemory` because `cortex-core` already exports
`createMemory` for the domain's `Memory` value, and two functions with one name an import apart is how a
reader calls the wrong one.

### 6.6.1 Measuring the product with someone else's harness

`CortexProductProvider` is the assembled product in the shape a retrieval harness asks for. It exists because a
comparison is only about the thing you ship if the thing you ship is in it: a harness that measures a bare
session adapter and calls the row "cortex" is measuring a configuration nobody installs.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { CortexProductProvider } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

// The two things only your deployment can supply: the reader the answers are written with, and its embedder.
declare const llm: LLM;
declare const embedder: { embed(texts: string[]): Promise<readonly Float64Array[]> };
declare const sessions: readonly {
  id: string;
  at: number;
  turns: readonly { role: 'user' | 'assistant'; content: string }[];
}[];

const provider = new CortexProductProvider({
  llm,
  now: Date.now(), // pins the recency arithmetic
  embed: (texts) => embedder.embed(texts),
  storage: () => new SqliteStorage(), // a fresh store per question
});

await provider.ingest(sessions);
const answer = await provider.answer('Where did I move?');
await provider.reset(); // forget this question's corpus, keep the embedding cache
console.log(answer);
```

Four properties are worth knowing before you wire it up, because each one is a decision rather than a default:

- **`assembleMemory` with nothing named.** Every argument above is one a user supplies; every other field is
  `REGISTERED_ARM` unless the row you are measuring prices a different one — see _Two knobs the adapter will
  carry_ below. Passing the registered values explicitly would make the adapter agree with a composition root
  that had stopped applying them, so it does not: `product-provider.test.ts` compares the prompt bytes with a
  direct assembly instead.
- **`search` returns nothing.** The product's retrieval and its answer are one act; there is no context list a
  foreign reader could consume without either skipping the rendering or paying for the model twice. A harness
  that requires a `search` endpoint will show this arm as `answerer: self`, which is the same shape Mastra's and
  MemCog's rows have.
- **A refusal is `INSUFFICIENT_EVIDENCE`.** `parseAnswer` returns `null` for a decline; the adapter renders that as
  the product's own token, so a judge reading the response sees a decision rather than an empty string.
- **`reset` keeps the embedder's cache.** The corpus is per question; the vectors are per run. A fresh cache per
  question multiplies the embedding bill and is not the arm the published reading was taken on.

**Which route your question takes is a parameter, not a guess.** `answer(question, options)` reads
`options.capability` (`MR`, `TR`, `ABS`) and `options.questionType` (`single-session-assistant`,
`knowledge-update`, `single-session-preference`) and dispatches to the matching member of
`MemorySystem`; anything it is not told about goes down `answer`'s flat route. Each route is a
different instruction contract over the same evidence, so the two fields are worth supplying when your
front end already knows the shape of the question it is asking:

| what you state                              | route                   | what the contract does                                    |
| ------------------------------------------- | ----------------------- | --------------------------------------------------------- |
| `capability: 'MR'`                          | `answerSessions`        | enumerates across preserved session boundaries            |
| `capability: 'TR'`                          | `answerTemporal`        | resolves relative expressions against the question's date |
| `capability: 'ABS'`                         | `answerAbstention`      | declines on `decideRetrieval`'s below-threshold result    |
| `questionType: 'single-session-assistant'`  | `answerAssistant`       | reads evidence that lives in assistant turns              |
| `questionType: 'knowledge-update'`          | `answerKnowledgeUpdate` | prefers the later of two statements                       |
| `questionType: 'single-session-preference'` | `answerPreference`      | composes a recommendation instead of extracting a fact    |
| nothing                                     | `answer`                | the extractive contract, which answers from one statement |

The preference row is the one to notice if you are migrating: a preference question answered by the
flat route is answered under a contract that asks for "the answer alone", and its gold is a
recommendation composed from what the user said. This repository counts what that cost
(`PREREGISTRATION-PREFERENCE-ROUTE.md`).

The adapter declares `build: 'embedding'`, because the registered arm is `self-index` with an injected embedder.
If you assemble without one you get a lexical system, which is a different arm and should not be reported under
this name.

#### Two knobs the adapter will carry

A comparison row is two numbers, and the adapter could state neither of them until it forwarded two options:

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { CortexProductProvider } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const embedder: { embed(texts: string[]): Promise<readonly Float64Array[]> };

const provider = new CortexProductProvider({
  llm,
  now: Date.now(),
  embed: (texts) => embedder.embed(texts),
  storage: () => new SqliteStorage(),
  // The retrieval knobs of §6.9, minus the two the assembly owns.
  index: { channels: ['lexical'], lexicalWeighting: 'idf' },
  // The room, which is this row's cost dimension.
  maxPromptChars: 24_000,
});
```

- **`index`** reaches everything `SearchIndexOptions` publishes except `embed` and `store`, which are excluded
  because the assembly owns both — the store has to be the one the erasure boundary also reaches, and offering a
  second way to set either would look like it worked. Before this field the only configuration that could reach
  `lexicalWeighting` or `channels` was this repository's own bench, so an installed product ran `flat` over both
  channels no matter what a deployment asked for.
- **`maxPromptChars`** is the cost axis of a row. Named as a single room rather than `maxPromptCharsByRoute`
  because the two compose one way only: the map wins over the flat value inside `assembleMemory`, so a caller who
  set both would find the flat one silently ignored on five of six routes.

Both are absent by default, which is the registered arm — the configuration every published reading was taken on.
A row that moves either one is a different row, and the artifact records which, because `memoryArmConfig` carries
`lexicalWeighting` and the route's `effectivePromptChars`.

`index` also carries `lexicalAnalysis: 'none' | 'english'`, the key the lexical channel compares two words on.
`'none'` is the default and matches surface words, which is what every archived reading used; `'english'` compares
Porter stems from the same module the BEIR arm uses, so `bikes` reaches `bike`. The channel moves as one unit —
postings, candidate set and score all read the index's analysis — and an unknown name throws at construction rather
than falling back to surface matching, for the reason `lexicalWeighting` throws on `'tf-idf'`. The transfer from the
BEIR measurement to this channel is what the 500-question run decides; see `docs/MEASURE-LEXICAL-FLOOR.md` §12.

### 6.7 Marking the statement a later turn replaces

A transcript that updates a value — a follower count, a class day, a price — states the old value first.
The failure that costs the most on `knowledge-update` questions is not retrieval: the later statement is
delivered, the instruction block already says to prefer the later date, and the reply answers with the
earlier one anyway. The comparison is one the reader has to **find** inside 23,084 characters of
conversation before it can perform.

`supersededRendering` puts one bracketed clause next to the statement itself:

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 8 },
  supersededRendering: 'mark',
});
```

| value            | the reader sees                                              | what it costs                                                               |
| ---------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `'off'` (absent) | the turn, unchanged                                          | nothing; the prompt is byte-identical to the one before this option existed |
| `'mark'`         | the turn, then `[this states a value a later turn replaces]` | the marker's length per marked turn                                         |
| `'collapse'`     | `[replaced value] ` and the one sentence at issue            | the sentence instead of the turn                                            |

Three properties are worth stating because they are the ones an integrator would otherwise discover:

- **It is not `conflicts`.** `conflicts` adds a section _after_ the evidence; this appends to a turn
  _inside_ it. The section was priced on the `KU` twin questions at **-4.75** over four repetitions (all
  four negative, monotone deepening), and the reading is that a block read after the answer is formed
  asks the reader to re-decide. The mark names no value and asks no question, so it is a different
  treatment with a different hypothesis — it is off by default and its own dispatch decides.
- **It reaches multi-session**, which `conflicts` does not. A mark inside a turn does not flatten session
  boundaries, and `askStored` — the only asking method `assembleMemory` gives you — routes there. A reach
  copied from `conflicts` would have shipped a mechanism no customer could reach; `assemble.test.ts`
  asserts the composition rather than the route method.
- **It is charged to the evidence budget.** The mark lives inside the evidence, so it is counted when the
  room is spent; a prompt within one marker of its budget delivers one turn fewer with the mark on than
  with it off. That is the price of putting it inside rather than beside, and it is arithmetic — the
  delta on any prompt whose delivered set does not move is the marker's length times the number of
  marked turns.

### 6.8 The browser deployment, end to end

The chapters above are Node-shaped because every reading this project has published was taken there.
Nothing in the assembly is: `storage` is a port, and §5.2's two browser tiers implement it. This is the
whole product in an origin-private filesystem, with no server:

```ts
import { assembleMemory } from '@agentix-e/cortex-memory';
import { openOpfsStorage } from '@agentix-e/cortex-storage/opfs';
import type { EmbedFn, LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const embed: EmbedFn;

const SQLITE = new URL('sqlite-wasm/dist/index.mjs', import.meta.url).href;
// The worker as a second build entry, per §5.2: esbuild does not emit worker assets.
const WORKER = new URL('./storage-worker.js', import.meta.url).href;

// Two stores, because `full` needs two: the transcript, and the public side of the boundary. Two pool
// names rather than one, because a pool name is a directory in OPFS and two workers on one directory is
// two database handles on one file.
const transcript = await openOpfsStorage({
  sqliteModuleUrl: SQLITE,
  workerUrl: WORKER,
  databasePath: '/transcript.sqlite3',
  poolName: 'transcript',
});
const published = await openOpfsStorage({
  sqliteModuleUrl: SQLITE,
  workerUrl: WORKER,
  databasePath: '/published.sqlite3',
  poolName: 'published',
});

const install = assembleMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  storage: transcript.storage,
  shared: published.storage,
  profile: 'full',
  embed,
});

await install.memory.remember([
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
]);
console.log(await install.memory.askStored('Where did I move?'));
```

Four things about that deployment are worth knowing before you ship it, and each is measured rather than
asserted:

- **The prompt is the same bytes as on the server.** The suite in `packages/cortex-memory/test/browser`
  runs this scenario twice — once under `node:sqlite` in the probe's own process, once here — and requires
  the prompt digests to be equal, before and after a browser restart. That equality is the claim, not "it
  did not throw": a prompt is the product's output at the point where its cost is counted, so equality
  covers the assembly, the ordering, the retrieval and the renderer at once. The committed reading is
  `packages/cortex-memory/test/browser/corpus-run.json`, and criterion `B3` reads it. The example
  above is also run end to end from the published tarballs -- compiled against a clean install, executed
  in Chromium over OPFS before and after a browser restart, and compared with Node -- in
  `packages/cortex-memory/test/browser/manual-run.json`, criterion `B4`.
- **Durability is the browser's, not yours.** The transcript survives the tab closing — the suite closes
  Chromium and reopens it — because OPFS is on disk, per **origin**. A second origin is a different memory,
  and "clear site data" is a delete with no warning. If your deployment needs a copy the user cannot lose,
  export it; the memory is not the backup.
- **Ordering is data, not engine behaviour.** `Storage.query` has no `ORDER BY`, so the corpus stores the
  order the sessions arrived in and sorts by it. The suite's third check reads the transcript on a second
  engine and requires that order, which is why the invariant is not a property of SQLite's row order.
- **Erasure reaches the transcript here too.** `forget` on the boundary erases the turn as well as the
  card, and the suite sweeps every table on both stores for the sentence afterwards rather than checking
  the one field the product already fixed. That is the eighth surface of §6.5, on wasm, across a restart.

### 6.9 Ranking on more than the question, and choosing the channels

Retrieval answers one question with the turns it can reach, and a question is not always the wording its
evidence uses: "how many projects did I lead" is answered by a turn that says "led a consumer-research
project", and neither phrase reaches the other. `index.queryPlan` lets you hand the index **a set of
queries** for each question, and it fuses their rankings the same way it fuses its channels — by
reciprocal rank, so a turn two phrasings both rank highly outranks either one's best.

```ts
import type { EmbedFn, JsonSchema, LLM } from '@agentix-e/cortex-core';
import { assembleMemory, type QueryPlan } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const embed: EmbedFn;

const PHRASES: JsonSchema = {
  type: 'object',
  properties: {
    phrases: {
      type: 'array',
      items: { type: 'string' },
      description: 'activity phrases, at most four',
    },
  },
  required: ['phrases'],
};

// The plan is a plain function, so the model that writes the phrases is yours: any `LLM` will do, and a
// table of hand-written phrasings is a plan too.
const queryPlan: QueryPlan = async (question) => {
  const { phrases } = await llm.completeStructured<{ phrases: string[] }>(
    `Name up to four short phrases an entry in a personal log would use for this activity: ${question}`,
    PHRASES,
    { temperature: 0 },
  );
  return [question, ...phrases];
};

const { memory } = assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  embed,
  index: { k: 32, queryPlan },
});
```

Four properties are worth knowing before you turn it on, and each is a decision rather than a default:

- **The question is not added for you.** A plan that forgets it ranks without it, which is why the example
  returns `[question, ...phrases]`. A plan that returns nothing — an empty list, or only blanks — falls back
  to the question, so an expansion that refused costs what the unexpanded run costs.
- **Duplicates and blanks are removed, keeping first appearance.** A repeated phrase would vote twice, and
  `lastIndexCensus().queries` reports what survived so you can see whether the plan acted at all.
- **The whole set is embedded in one request.** Four phrases are four texts in one call, not four calls;
  `embedTexts` grows by four and `embedCalls` by one. With no `embed` the plan still widens the lexical
  channel, at no cost.
- **A plan that throws is an error, not a fallback.** An expansion endpoint answering 401 would otherwise
  produce the unexpanded ranking under the expanded arm's name, and no artifact field would disagree. If you
  want a long batch job to survive a provider outage, catch it in the plan and return `[question]`.

Ranking costs money in two places, and `index.channels` is how you say which ones this deployment pays for:

```ts
import type { EmbedFn, LLM } from '@agentix-e/cortex-core';
import { assembleMemory } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const embed: EmbedFn;

// Dense only: no postings are built, so the memory a corpus costs is its vector table, and `census().terms`
// reads 0.
assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  embed,
  index: { channels: ['vector'] },
});

// Lexical only: the embedder is never called -- not for the corpus, and not for a query.
assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  embed,
  index: { channels: ['lexical'] },
});
```

`['lexical', 'vector']` is the default and the configuration every published reading was taken in. The two
refusals are `[]`, which ranks on nothing, and `['vector']` without an `embed`, which names a channel that
cannot run — naming `['lexical', 'vector']` without an embedder stays legal, because that is the ordinary
lexical index and the census says the vector channel did not run.

The two channels vote equally unless you say otherwise: `index.channelWeights` takes a relative weight per
channel (`{ lexical, vector }`, default `1` each), passed to the same reciprocal-rank fusion the package
exports. On a collection where the vector channel carries more signal than sparse terms, `channelWeights:
{ vector: 2 }` gives a dense hit a stronger vote without changing either channel's own order; scaling both
weights by the same factor leaves the ranking unchanged. Across the six BEIR collections a 1:1.5
lexical-to-vector vote is the best macro nDCG@10 measured (0.5072 against 0.5027 for equal weights;
paired-bootstrap +0.0076 over 3,727 query pairs with a positive 95% interval), improving ArguAna, FiQA,
SciDocs and TREC-COVID while giving back 0.80 points on NFCorpus and 0.18 on SciFact; equal weights
remain the default and `channelWeights: { lexical: 1, vector: 1.5 }` is a measured starting point when
both channels are on. A zero, negative or non-finite weight is refused at construction — to silence a
channel use `channels`, not a weight of zero. `lastIndexCensus()` reports the resolved pair beside
`channels`, so two runs with different votes cannot be compared by accident.

Embedding capacity moved the hybrid more than any fusion constant on the measured collections. Across the
six BEIR collections, `BAAI/bge-base-en-v1.5` lifted the equal-vote hybrid macro nDCG@10 from 0.4496 to
0.4602 on the five collections measured first (pooled paired delta +0.0121, 95% CI [+0.0077, +0.0163],
3,677 queries, 886 wins / 2,118 ties / 673 losses) and from 0.5027 to 0.5118 on all six; with
`channelWeights: { lexical: 1, vector: 3 }` it reached 0.4768 against 0.4596 for the same weights on the
first five and 0.5242 against 0.5071 on all six, beating 1:1 on five of the six collections (TREC-COVID
gives back 0.82 points); a 1:1.5 vote reached 0.5198 and beat equal weights on every one of the six
(0.5072 for bge-small with the same vote). The TREC-COVID reading (171,332 documents)
was taken by sharding the evaluation's dense channel across jobs; the merge re-scores the same top
candidates, so the measured hybrid equals an unsharded run by construction. The embedder is injected
through `embed`, so switching width is a configuration change; the index must be built at the new
dimension.

Each channel ranks `index.candidates` candidates before the fusion takes its head of width `k`. Left
absent, the depth is the width of the search — the configuration every reading above was taken under.
Naming it decouples the two: the BEIR cross-encoder reading fused the top 100 of each channel, sent the
first 30 of that fusion to the cross-encoder and scored the top 10, which the equivalent product call
expresses as `new SearchIndex({ candidates: 100, rerank })` searched with `k = 30` and the first ten hits
taken. Raising `k` to 100 instead would rerank 100 pairs per question, and lowering `candidates` to 30
would fuse a different head: RRF gives a turn ranked second by both channels two votes (2/62) against a
single-channel favourite's one (1/61), so a turn outside a 30-wide channel list cannot be found at all.
A `candidates` narrower than the width the index would search at is refused at construction —
`assembleMemory` resolves a bare `k` to the registered width (256), so `index: { candidates: 10 }` alone
is refused — and a per-call `k` above `candidates` is refused at the call rather than clamped.
`lastIndexCensus().candidates` reports the depth beside `k`, so two artifacts whose `k` agrees (both 30)
and whose depths do not (30 against 100) are not read as one ranking.

Reranking is a second opinion, not a free gain. When `index` carries a `rerank` scorer
(`RerankScoreFn`), the fused head is reordered by the cross-encoder's own scores and the evaluation arm
reports both orders on the same queries. Across the six BEIR collections over the bge-small hybrid,
`Xenova/ms-marco-MiniLM-L-6-v2` scored 0.4678 macro nDCG@10 against 0.5027 for the fused order (pooled
paired delta -0.0630, 95% bootstrap CI [-0.0710, -0.0547], 3,727 queries; fused top-30 reordered, top-100
on TREC-COVID): only FiQA improved by 1.21 points, while ArguAna fell 14.76, SciFact 3.96, SciDocs 2.15,
TREC-COVID 0.93 and NFCorpus 0.33. `BAAI/bge-reranker-base` fell on both collections it was tried on:
SciFact 0.7382 to 0.7238 and NFCorpus 0.3634 to 0.3338. On all six collections under the channel depth
described above (`candidates: 100`, rerank pool 30, top-10 scored; 3,727 queries; the ArguAna run was
taken by sharding the queries across six jobs and re-adding their ledgers, which equals the unsharded
reading) `BAAI/bge-reranker-v2-m3-int8` reached 0.5084 macro nDCG@10 against 0.5027 for the fused order
(pooled paired -0.0144, 95% CI [-0.0235, -0.0053], 1,083 wins / 1,452 ties / 1,192 losses): it gained on
SciFact (0.7382 to 0.7478), FiQA (0.3628 to 0.4291) and TREC-COVID (0.7682 to 0.8079), and gave back on
NFCorpus (0.3634 to 0.3565), SciDocs (0.1951 to 0.1822) and ArguAna (0.5882 to 0.5266, a 6.15-point loss
over 1,406 queries). `jinaai/jina-reranker-v2-base-multilingual` reached 0.5216 against 0.5027 (pooled
paired -0.0046, 95% CI [-0.0121, +0.0028], 1,055 wins / 1,603 ties / 1,069 losses): it beat the fused
order on SciFact (0.7382 to 0.7759), NFCorpus (0.3634 to 0.3772), FiQA (0.3628 to 0.4443), SciDocs
(0.1951 to 0.1964) and TREC-COVID (0.7682 to 0.8113), and gave back on ArguAna (0.5881 to 0.5247, 6.35
points). On ArguAna the fused order itself (0.5881) trails the dense channel (0.5972) while a
dense-weighted fusion (`channelWeights: { lexical: 1, vector: 3 }`) reaches 0.6134, above both
cross-encoders there. A cross-encoder replaces the order of the pool with its own and therefore caps the
head at its own quality: the macro gain over six collections is real (jina +1.90 points, bge +0.57) while
the pooled per-query delta is not positive on either and is significantly negative for bge, because one
large collection can reverse the vote. Enable it only after it beats the fused order on a held-out
collection, and read `rerankDegraded` beside `rerankChanged` in the census to see whether it ran and
actually moved anything.

### 6.10 What a query term is worth

`channels` decides which rankings pay; `lexicalWeighting` decides what the lexical one charges for a word.
With a vector channel active the default is `flat`, which counts every content term as one, so coverage is the
share of the question's words a turn contains. That is a defensible reading of "this turn mentions what was
asked", and it has a measured failure: three matched _generic_ words outrank one matched _noun_. On a
five-hundred-question corpus, of the twenty-one questions whose evidence contained no gold turn at all, twenty
had a gold turn that scored above zero and lost to a turn repeating the question's common words:

```
Q: "How many bikes do I own?"             gold 0.425  matched bikes, how
                                          winner 0.637  matched how, many, own
Q: "Suggest some activities ... commute"  gold 0.386  matched commute, during, some
                                          winner 0.693  matched activities, can, suggest, some, during
```

Rarity is a property of a corpus, not of a pair of strings, so this option only exists on an index:

```ts
import type { EmbedFn, LLM } from '@agentix-e/cortex-core';
import { assembleMemory } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const embed: EmbedFn;

// Terms are priced by ln(1 + (N - df + 0.5) / (df + 0.5)) over the turns this index holds: a word in every
// turn is worth almost nothing, a word in one turn of five hundred about 5.8, and no word is worth zero.
assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  embed,
  index: { lexicalWeighting: 'idf' },
});

// The default with a vector channel open: what every archived registered reading was measured under.
assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  embed,
  index: { lexicalWeighting: 'flat' },
});

// The default for an index with no vector channel, stated explicitly: saturating term frequency by turn length
// (k1 = 1.2, b = 0.75) times the same idf. Measured at 91.30% on the lexical arm against flat's 85.75%.
assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  embed,
  index: { channels: ['lexical'], lexicalWeighting: 'bm25' },
});
```

Three properties, and the first two are why this is a weighting rather than a model:

- **It costs nothing.** The document frequencies come from the postings the index already builds, so
  `embedCalls` and `terms` do not move, and a lexical-only deployment still calls no provider.
- **It is corpus-derived, not corpus-fitted.** The formula is Robertson/Sparck-Jones — the one Lucene uses
  — and there is no constant here chosen from an answer key. A weight fitted to a benchmark's term
  distribution would be the benchmark, encoded.
- **It is refused when it is not a name this index administers, at the call you can read.**
  `lexicalWeighting: 'tf-idf'` throws instead of falling back to `flat`, because a run that meant to price
  term specificity, ranked flat, and reported "no difference" is a result about the wrong experiment — and
  every other field of its artifact would be truthful. The refusal belongs to `assembleMemory` as well as to
  the index: the index is built per question, so a check that lived only there would fire after the first
  `remember()`, on a store that may already hold your data, while the typo is in the call in front of you.

`bm25` is the third name, and it is the one the two paragraphs above predict: a turn scores by its saturating
term frequency, normalised by its length (`k1 = 1.2`, `b = 0.75`, the constants `cortex-core` already ships) and
multiplied by the same smoothed inverse document frequency `idf` uses. On the five-hundred-question lexical arm
it lifted the four-run mean from 85.75% to **91.30%** (`+5.55` points; `IE +14.34`, `KU +6.95`, `MR +5.37`,
`ABS` level). The one capability that looked harmed was `TR` (87.01% against the archived arm's 89.76%); a
same-head `flat` control dispatched for that question read **87.01%** as well, with all 111 per-question
majority verdicts identical, so the gap was the code generation's and not the weighting's. **A lexical-only
index therefore defaults to `bm25`** — there is no vector channel for `flat` to fuse with — and an index with a
vector channel keeps `flat`, the fusion every archived registered reading was measured under.

The order after fusion is still a rank, not a score: with a reranker or a second channel the fused number
is a position, and `lexicalWeighting` therefore changes _which_ turns arrive, not how they are sorted.

### 6.10.1 Chinese and other CJK text

The lexical signal reads every title through one tokenizer contract: Latin runs keep the original `[a-z0-9]+`
rule, and CJK ideograph runs are segmented into words with `Intl.Segmenter('zh', { granularity: 'word' })`
(pure JavaScript, no native dependency). Before that, a Chinese sentence produced **no terms at all** — on a
120-question Chinese corpus the lexical index scored R@1 0.0083 with every query at zero signal, and the
evidence-room planner returned `unsignalled` for all 120. With the contract wired in, the same functions score
R@1 1.000 and the planner loads `capped` for every question; English terms are unchanged (parity is asserted
against the legacy regex). When the runtime has no `Intl.Segmenter`, the tokenizer falls back to deterministic
overlapping bigrams and reports `degraded: true`; it never silently returns empty terms. The full contract and
its limits are in `docs/DESIGN-TOKENIZER-CONTRACT.md`.

### 6.11 Telling the reader when each conversation happened

A long multi-session window is hard to read for a reason that has nothing to do with how much evidence it
carries: every turn states its own date, and by the time a reader has skimmed two hundred of them to the
candidate it wants, the date is attached to nothing. The observable consequence, measured on the arm's own
artifact (`44017278305`, 121 multi-session questions × 4 repetitions): a reply that prints three or more
dated items, of which three or more carry the same date, appears in **17 of the 57** questions that are ever
wrong (29.8%) and in **39 of the 443** that never are (8.8%) — 3.39 times the rate. The dates are not
missing — none of that artifact's 41,822 delivered turns lacks a `[YYYY/MM/DD …]` stamp — so the repair is to
say the date **once per conversation**, where the reader is already deciding which conversation a candidate
came from.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { assembleMemory } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const sessions: string[][];

const install = assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  // Every boundary now reads `Session 3 (2023-05-21)` instead of `Session 3`.
  sessionClock: true,
});
```

The prompt then draws its boundaries as `Session 3 (2023-05-21)`, or as a range
(`Session 3 (2023-05-21..2023-05-27)`) when the block's turns disagree. Three properties are worth knowing
before you turn it on:

- **It reads the block, not the transcript.** The label is computed from the text the reader is actually
  given, so a turn the budget dropped cannot put its date on the boundary. That is not a detail: the first
  implementation computed the label from the selected turns and printed `2023-05-21..2023-12-31` on a block
  whose December turn had been clipped away.
- **It never invents a date.** A block whose turns state none keeps the plain `Session 3`, and a stamp that
  names no day (`[2023/02/30]`) is ignored rather than printed.
- **It costs about 22 characters per session** — roughly 450 on a twenty-session window, 1% of a 45,000
  character prompt — and it changes nothing else. With the option off, the prompt is byte-identical to the
  one every published number was produced under.

**Off by default, and turning it on is a measurement rather than a preference.** The mechanism has a reach
figure and a cost figure and no accuracy reading yet: changing the default would move the scored path without
one, which is the rule §13 states for every option in this manual. `RETRACTIONS.md` and the measurement
records behind it show what happens to mechanisms shipped on the strength of a plausible story.

## 7. Reading a decision back

A memory layer that cannot explain itself is a black box with extra steps. Every route records what
it did, and the accessors describe the **most recent question**, not the run:

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 8 },
});

void memory.lastRawOutput(); // the model's text before parsing; null if no call yet
void memory.lastPromptText(); // the assembled prompt, byte for byte
void memory.lastAdmittedEvidence(); // { turns, chars } that reached it
void memory.lastPromptEvidenceChars();
void memory.abstentionReasons(); // { empty, threshold, llm, answered, failed } -- five distinct outcomes
void memory.voteCounts(); // { unanimous, majority, split }
void memory.recoveryCensus(); // { attempted, answered }
void memory.auditCensus(); // { attempted, changed }, or null when no audit ran
void memory.lastIndexCensus(); // the last question's index: turns, embedTexts, memoHits, rerank*
void memory.indexCost(); // the run so far, summed: indexes, turns, embedTexts, memoHits, reuse
void memory.rankingCensusOf('How many cities did I live in?'); // the pool it ranked, best first
void memory.lastDeclineReason(); // 'no-evidence' | 'below-threshold' | 'no-answer' | 'policy-denied' | 'out-of-scope' | 'provider-error' | null
void memory.retrieve('Where did I move?', {}); // ranked evidence or a typed scope refusal, with census
void memory.answerEnvelope('Where did I move?', {}); // status, citations, route, prompt digest, usage, asOf
```

`abstentionReasons` is the one to read first when a run looks wrong. Five outcomes that used to be one
number: nothing was admitted (`empty`), the gate closed (`threshold`), the model declined (`llm`), the
model answered (`answered`), or the reader call raised (`failed`). The first two are machine decisions
and cost no request, the middle two are the model's outcomes, and `failed` is the call that never
returned a reply — a provider content refusal or transport error. A thrown call clears the model's
raw output and judgement and keeps the prompt and the delivery that were sent, so the digest of a
refused question can still be compared across providers. It counts once in `failed`, and the five
keys always sum to the number of questions the memory was asked, even when a provider refuses one.

`lastRawOutput()` exists because `null` from `parseAnswer` covers three different model behaviours —
the bare token, a labelled token, and an explanation followed by the token. The parsed answer cannot
tell them apart; the raw text can.

`lastIndexCensus()` and `indexCost()` are the pair that prices §6.1's `index`. The first describes the
question just answered; the second is the total, and it is the one a bill is read from — a per-question
census is overwritten by the next question, so `indexCost()` is the only accessor here that is not
about "the most recent question":

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 8 },
  // The embedder is injected, so the product never owns a key. Its vectors are memoised in one store
  // per instance, which is why the second question over a corpus it has already seen is nearly free.
  index: { embed: async (texts: string[]) => texts.map(() => [1, 0, 0]), k: 64 },
});

await memory.answerSessions('How many cities did I live in?', [
  ['I moved to Berlin in 2024.', 'Then Lisbon in 2025.'],
]);

console.log(memory.indexCost());
// { indexes: 1, turns: 2, embedCalls: 2, embedTexts: 3, memoHits: 0, reuse: true, rerankCalls: 0, rerankDegraded: 0 }
// `indexes` is 1 per ranked question, `texts` is one per corpus turn plus one query, and `hits` is what
// the store answered instead of the model. A run whose `embedTexts` equals `turns + indexes` had no reuse
// to speak of -- which is the real reading on a corpus that changes every question.
```

## 8. Cost control

Prompt length is the whole bill. Four knobs, in decreasing order of leverage:

| knob                                       | unit                | what it buys                                                    |
| ------------------------------------------ | ------------------- | --------------------------------------------------------------- |
| `maxPromptChars` / `maxPromptCharsByRoute` | characters          | The evidence room. One number for all routes, or one per route. |
| `sessionBudget`                            | turns               | How many admitted turns compete for that room.                  |
| `maxTurnChars` + `maxTurnCharsRoutes`      | characters per turn | A per-turn cap, so one long turn cannot eat the room.           |
| `relevanceFor` + `relevanceUnits`          | score over turns    | Which turns the room is spent on.                               |

The trap is that **a character room is not a depth**. At a 48,000-character budget the same room
becomes five different depths, because routes differ in how long their turns are:

| route              | characters per delivered turn | delivered turns in 48,000 |
| ------------------ | ----------------------------: | ------------------------: |
| `flat`             |                           723 |                        61 |
| `knowledge-update` |                           717 |                        62 |
| `abstention`       |                           596 |                        72 |
| `multi-session`    |                           215 |                       174 |
| `temporal`         |                           205 |                       179 |

So `multi-session` and `temporal` are not short of room, they are short of _relevance_ — they already
read 174 turns for 46,264 characters. Raising those two costs nothing in depth and everything in
tokens; lowering `maxPromptCharsByRoute['multi-session']` is the cheap direction, and it is why the
option is per route rather than global.

For a published comparison, be careful about which quantity is being compared, because the field does
not agree on one. Some published figures count the **retrieved evidence** only -- Mem0 6,787, Zep
4,408 (a median), Contextier 2,807 -- and some count **everything the model is handed**. Those are
not the same number, and dividing one by the other produces a ratio that means nothing.

Cortex records both so you can pick: `promptTokensPerQuestion` is the whole prompt, and the evidence
share is about 97% of it, so `promptChars` (delivered evidence) is the like-for-like quantity against
a field figure. `docs/MEASURE-TOKEN-BASIS.md` has the table and `tools/token-basis.py` computes it
from the ledger. If your cost target is a competitor's evidence budget, `maxPromptChars: 24_000` is
the setting to measure, and `sessionBudget` expressed in `chars` (via `CortexSessionProvider`'s
`budgetUnit`) is the unit that is comparable at all.

`selfConsistency: n` multiplies the model calls by `n` on the routes it reaches and buys stability,
not accuracy: read `voteCounts()` before and after, because a vote that is unanimous every time is
not a vote.

### 8.1 Where the room was spent, when the claim is about retrieval

`rankingCensusOf(question)` answers a question the delivery cannot: **the order the room was cut from,
not just the part of it the room bought.** `lastRetrievedContext()` is the delivery — what the reader
read. The order is what the room was shopping from, and the difference between the two is the difference
between two repairs that look identical in an accuracy number:

| observation                                            | what it means                                                                                                                | what to change                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| a gold turn's rank is `-1`                             | it was not among the candidates this window considered at all — a role filter (`evidenceRoles`) or a route filter removed it | the filter, not the ranking    |
| its rank is at or beyond the number of delivered turns | the order placed it, and the room stopped before reaching it                                                                 | `maxPromptChars` on that route |
| its rank is inside the delivery                        | the room bought it and the answer is about the reading                                                                       | neither                        |

The order is the **selection's**, so a rank is a position in exactly the list the budget walked. That
matters more than it sounds: the index's own order is a different one — scores are rounded to a `1e-4`
grid and ties go to the earlier turn, which is what keeps two near-tied candidates from swapping a
budget boundary between runs — so a rank read off the index would be a position in an order the room
never spent.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const sessions: string[][];
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 8 },
  index: { embed: async (texts: string[]) => texts.map(() => [1, 0, 0]), k: 64 },
});

const question = 'How many cities did I live in?';
await memory.answerSessions(question, sessions);
const order = memory.rankingCensusOf(question); // readonly string[] | undefined
const delivered = memory.lastRetrievedContext()?.length ?? 0;
// `order === undefined` means nothing was cut from an order: no `index` configured, the signal came from
// your own `relevanceFor`, or the whole evidence fitted the room. It is not an empty order, which is `[]`
// and is a finding about the corpus.
console.log(order?.length, delivered);
```

Two properties are worth knowing before you wire it:

- **It is bound to a question.** The accessor holds one slot, so it takes the question as an argument and
  returns `undefined` when the slot describes a different one. Reading "the last ranking" after a
  500-question pass is how an artifact comes to explain every question with one question's evidence.
- **It is as wide as the candidate list, not as `k`.** Turns the index did not return are still in the
  order — scored at zero, at the end — because the room can still reach them when the scored candidates do
  not fill it. Clipping the order to `k` would deny a turn the window could have delivered.
- **It is present only when something was cut.** A prompt that fits its room reports no order: nothing was
  cut, so there is no "where did the room stop" to answer, and the builder does not pay for a ranking it
  will not spend.

## 9. Recipes

**Two statements of one detail, side by side.** A memory that says "class on Thursday" in June and
"class on Fridays" a fortnight later answers _"what day is my class"_ with whichever of the two the
reader happened to anchor on. Measured on five questions that fail this way in every repetition, the
later statement is in the window every time and the reader answers with the earlier one -- the
comparison is one it has to find inside 23k characters before it can perform it.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
declare const turns: string[];

const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  // The prompt names the statements that share terms with the question and state a value, earliest
  // first, with their dates, and says that when two of them differ the later one is the value now.
  conflicts: true,
});

const answer = await memory.answer(
  'What day of the week do I take a cocktail-making class?',
  turns,
);
```

The block is inserted after the budget decided which turns are carried, so it costs the evidence
nothing: mean 1,104 characters, 2.3% of a 48k prompt, and zero model calls. What it cannot do is
reach a value that is only named by its relation to another one, or one the corpus increments rather
than replaces -- `docs/MEASURE-CONFLICT-SURFACING.md` sections 2 and 4 price both, and section 4 is
the reading of the first run that administered it.

**A stronger reader for two routes only.** Measured: thinking mode gained four `TR` and two `KU`
questions while losing sixteen `IE` — one reader for six routes cannot express that.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const fast: LLM;
declare const thinking: LLM;

const memory = new CortexMemory({
  llm: fast,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 96 },
  readerByRoute: { temporal: thinking, 'multi-session': thinking },
});
void memory;
```

**A room per route, so a short-turn route is not starved of depth.** Two routes named, four
byte-identical to the single-number configuration.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 200 },
  maxPromptChars: 48_000,
  maxPromptCharsByRoute: { 'multi-session': 24_000, temporal: 24_000 },
});
void memory;
```

**A per-question evidence budget, when a fixed room is paying for a tail.**

`maxPromptChars` is one number per route, so every question on that route is answered at that
width. `widthPlan` decides the budget from the question instead: rank its candidates by
`lexicalRelevance`, take the shortest prefix explaining `coverage` of the relevance mass, and
spend the smaller of that and the room. `lastWidth()` reports which of the four reasons the
plan gave -- `capped` is the only one that means it acted.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 200 },
  maxPromptCharsByRoute: { 'multi-session': 48_460 },
  widthPlan: { coverage: 0.9, floorChars: 4_000, renderMargin: 1.15 },
});
void memory;
```

Three numbers, and each one changes what the cut means. `coverage` is the share of the
question's relevance mass the delivered evidence must explain -- `1` is the identity, where the
plan looks and declines on every question. `floorChars` is the smallest budget it will fund,
which exists so a reading measures _less evidence_ rather than _a prompt too small to work_.
`renderMargin` inflates a raw prefix length to the rendered one; below `1` the selector is
handed less room than the plan reports and the turns the plan counted as delivered are dropped.

The cut is funded over the characters each turn **contributes**, not the characters it holds,
so a `maxTurnChars` cap is accounted for: a 5,000-character turn that the cap reduces to 400
counts as 400. A plan measured on raw lengths would fund twelve times the prompt it budgets
and silently do nothing on exactly the routes the cap reaches.

**Ranking turns without a caller-supplied signal.**

`relevanceFor` is a function the caller has to write, so a deployment that omits it spends its
evidence room in arrival order. `index` is the product's own retrieval: it builds postings over
the turns of the question, optionally adds a vector channel through an injected batch embedder,
fuses the channels by rank, and optionally reranks the head. `relevanceFor` still wins when both
are set, so a measured run can keep its declared signal.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
// Batched, because a per-turn call cannot be priced; the product never constructs a client.
declare const embed: (texts: readonly string[]) => Promise<readonly (readonly number[])[]>;

const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 200 },
  index: { embed, k: 64 },
});
void memory;
```

Omitting `index` reproduces the previous behaviour byte for byte, which is what keeps the runs
already on record comparable. The index is built per question, because the session-aware contract
hands the corpus in per question; a caller with a stable corpus builds one `SearchIndex` itself and
passes `relevanceFor`. `lastIndexCensus()` reports what the stage did — `rerankCalls` beside
`rerankDegraded`, because a reranker that failed and one that agreed produce the same accuracy.

**Only user turns, on the two routes where assistant turns are noise.**

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  evidenceRoles: ['user'],
  evidenceRolesRoutes: ['multi-session', 'temporal'],
  roleOf: (turn) => (turn.startsWith('Assistant:') ? 'assistant' : 'user'),
});
void memory;
```

**Cap one long turn, say so, and name the contract — on the two routes where turns are short.**

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  name: 'capped-rooms',
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  maxTurnChars: 400,
  turnCutMarker: 'ellipsis',
  // The same 400 characters, chosen around the question rather than from the start of the turn.
  turnWindow: 'match',
  maxTurnCharsRoutes: ['temporal', 'multi-session'],
  promptContract: 'abstention-evidence-blocks',
  ask: 'extractive',
  reviewPass: 'recover',
  reviewBareDecline: true,
});
void memory;
```

**Repair the reply, not the evidence.** `replyRepair` answers the two reply shapes that no retry can reach — a
refusal written in prose, which parses as an answer, and a list of quotations with no answer line. It re-asks once
with the same evidence and a different instruction, so the movement it produces is attributable to the sentence
rather than to a different window. It is refused beside `reviewPass`, because that field already puts a second
consultation on the same route.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  replyRepair: 'both',
});
void memory;
```

**Spend the room around an anchor, with a relevance signal and a window.** `windowOrdering` is two
injections rather than one behaviour because the reference pipeline's date format is its own: a caller
whose turns are dated differently supplies its own reader, and a turn with no date answers `undefined`
rather than a default of the epoch — which would put every undated turn inside every window.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 174 },
  relevanceFor: (question, turn) => (turn.includes(question.split(' ')[0] ?? '') ? 1 : 0),
  relevanceUnits: 'anchor-window',
  windowRadius: 2,
  windowOrdering: {
    dateOf: (content) => /^\[(\d{4}\/\d{2}\/\d{2})\]/.exec(content)?.[1],
    windowOf: (_question, questionDate) => ({
      start: questionDate ?? '2026/01/01',
      end: questionDate ?? '2026/12/31',
    }),
  },
});
void memory;
```

**Open the gate properly.** The value function is `confidence * sourceTrust * (0.5 + 0.5 * recency)`.
With `sourceTrust` fixed at `0.5` and confidence constant, the maximum reachable value was `0.5`, so no
threshold above `0.5` could ever admit anything: the gate was a two-state switch wearing a continuous
field. Supplying a real per-turn signal is what makes a threshold mean what it says.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { LLM, MemoryValue } from '@agentix-e/cortex-core';

declare const llm: LLM;
const memory = new CortexMemory({
  llm,
  now: 0,
  gate: {
    threshold: 0.35,
    retrievalThreshold: 0.2,
    sessionBudget: 64,
    sourceTrust: 1,
    confidenceFor: (turn) => (turn.length > 40 ? 0.9 : 0.4),
    valueFunction: (memory: MemoryValue) => memory.confidence * memory.sourceTrust,
  },
});
void memory;
```

**An ontology gate on its own, with no memory and no store.** An ontology here is a contract, not an
index: `@agentix-e/cortex-memory/ontology` compiles a document you author (or a review published) into
SHACL shapes, an OWL projection and an RL closure, and validates instance quads by pure function. It
opens no database, reads no clock and calls no model, and importing the subpath does not pull the
`CortexMemory` class into a bundle that only needs the value gate.

```ts
import { createOntologyGate } from '@agentix-e/cortex-memory/ontology';

const gate = createOntologyGate({
  id: 'hr:model',
  classes: [{ id: 'https://example.test/Person', label: 'Person' }],
  properties: [
    {
      id: 'https://example.test/name',
      kind: 'datatype',
      domain: 'https://example.test/Person',
      range: 'http://www.w3.org/2001/XMLSchema#string',
      required: true,
    },
  ],
});

const report = gate.validate([]); // conforms, results and focusCensus over the quads you pass
const closure = gate.infer([]); // RL closure, coverage and inconsistency witnesses
gate.fingerprint; // SHA-256 over the projections: the contract's identity
gate.shaclText; // the SHACL projection as N-Triples, ready to write to a file
```

The gate is also re-exported from the package root; the subpath is the entry to name when the gate is
the whole dependency. `docs/ONTOLOGY-KERNEL.md` lists what is implemented and the conformance readings
(SHACL 1.0 Core 98/98, OWL 2 RL 78/78); no benchmark arm answers through the ontology layer today.

## 10. Abstention

A decline is `null` from an answer method, and on the wire it is the literal token:

| name            | value                   | where                                               |
| --------------- | ----------------------- | --------------------------------------------------- |
| `ABSTAIN_TOKEN` | `INSUFFICIENT_EVIDENCE` | the prompt asks for it; `parseAnswer` recognises it |
| `DECLINE_TOKEN` | `INSUFFICIENT_EVIDENCE` | the recovery prompt's decline                       |

```ts
import { ABSTAIN_TOKEN, isAbstention, parseAnswer } from '@agentix-e/cortex-memory';

console.log(parseAnswer(`Some reasoning.\nAnswer: ${ABSTAIN_TOKEN}`)); // null
console.log(isAbstention('  insufficient_evidence ')); // true
console.log(parseAnswer('Answer: Lisbon')); // 'Lisbon'
```

`parseAnswer` reads the **last non-empty line**, strips an `Answer:`-style label, and compares with
the token case-insensitively. It never searches the body: a model that reasons "the evidence is
insufficient for the second city, but the first is Lisbon" is answering _Lisbon_, and a substring
match would turn that into a decline.

### 6.12 When one turn is too long to print whole

A per-turn width is the cheapest way to keep one long narrative from spending a whole window, and it has a
cost that is easy to miss: the characters it keeps are **the first ones**, which are the ones that happen to
be first. `turnWindow: 'match'` fixes the _position_ of that cut and keeps the width. `resolution: 'layered'`
fixes the _width_ instead — and it is the one option here whose saving is measured in characters rather than
in money: two dispatches measured the bill and it did not fall (see the table's row for this field), so reach
for it when accuracy is what you want from the same room, not when the invoice is:

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { CortexMemory } from '@agentix-e/cortex-memory';

declare const llm: LLM;

const memory = new CortexMemory({
  llm,
  now: Date.now(),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  // The width stops bounding a turn and becomes the base the three form ceilings are ratios of:
  // 400 for a short turn, 600 for the excerpt of a turn that shares a term with the question,
  // 240 for the one-line record of a turn that shares none.
  maxTurnChars: 400,
  resolution: 'layered',
});
```

Three things to know before turning it on:

- **The selector does not change.** The budget takes the largest prefix of the ranking that fits the room
  _after rendering_, so cheaper turns mean a longer prefix — density, not a different selection. A build
  that also re-ordered or skipped turns would make the two indistinguishable.
- **It replaces the width rather than stacking on it.** The cap still sets the scale, but no turn is bounded
  by it: the excerpt ceiling is half again as large, which is what makes a matching turn _gain_ by being
  matched. At the composition root the field is now **defaulted** (`45543010618`), so a call that names a
  width and no rendering gets the forms; `resolution: 'raw'` is how you get back the head cut, and it
  reproduces every prompt measured before that dispatch byte for byte. Constructing `CortexMemory` directly
  is the exception and it is deliberate: the class reads an absent field as `'raw'`, because a renderer that
  defaulted a treatment would make every archived prompt unreproducible from the code.
- **Every shortened turn says so.** Both forms mark their elisions, so a reader is never looking at a turn
  that was silently cut. That is also why layering and `turnWindow: 'match'` are refused together: they
  decide the same characters, and a prompt carrying both could not be attributed to either.

The same four fields — `maxTurnChars`, `turnCutMarker`, `turnWindow`, `resolution` — are accepted by
`assembleMemory`, which forwards them unchanged, so a deployment can reproduce the rendering a measurement
was taken under without constructing the class.

### 6.13 The same corpus and the same question produce the same prompt

A prompt is a function of the corpus, the question and the options. That sounds like a property you get for
free, and it is not: it is a property of the _ordering_, because the last turn the room can afford is chosen
by comparing scores, and the scores arrive from an embedding provider as floating-point numbers.

Two candidates whose similarity differs by less than the provider can resolve are, to the room, the same
candidate — but a comparison that looks at the last bit will pick a different one on a different day, and
then two runs of one configuration carry prompts that differ by a turn. The evidence is not wrong in either
run; it is _not reproducible_, which is enough to make an A/B measurement say something the experiment did
not.

So the ordering compares scores rounded to `1e-4` and breaks ties by arrival — the order the context had
them in. The grid is four orders of magnitude above the arithmetic error of a 1,024-dimension dot product and
two orders below the difference at which a cosine similarity separates two turns about which the signal has
anything to say. If you inject your own `relevanceFor`, this is what it means for you:

- a score whose _difference_ from a neighbour is smaller than `1e-4` will not reorder them; arrival decides;
- the ranking never gets worse — rounding is monotone, so a score that beats another by more than `1e-4`
  still wins;
- a provider whose own noise is larger than `1e-4` can still move a boundary, and no client-side rule can
  prevent that: the information is gone before it arrives. If you are chasing reproducibility across
  providers, quantise the signal at the source and the ordering will follow it.

### 6.14 Retrieving in steps, with the reader writing the queries

`assembleMemory` retrieves once: one ranking, then one prompt, then one answer. That is the shape every
number in this repository was measured on, and it has a limit worth knowing about. The ranking is produced
from the **question**, and a question is frequently not the wording its evidence uses — so the turns that
answer it are found by a phrase nobody typed.

`@agentix-e/cortex-ai/agent` is the other shape. It gives the reader three tools — search, open a
conversation, stop — and lets it write one query at a time until it says the evidence is enough. Then it
composes the answer prompt through **the same builder** `assembleMemory` uses, so what changes is which
turns are printed, not how they are printed.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { renderInOrder, type CortexMemory } from '@agentix-e/cortex-memory';
import { composeAgentPrompt, indexRetrieval, retrieveStepwise } from '@agentix-e/cortex-ai/agent';

// The instance from §6.6 — the one constructed **with `index`**. An instance without one has no ranking of
// its own, and `search` on it answers in arrival order with every score `0` rather than inventing an order.
declare const memory: CortexMemory;
declare const llm: LLM;

const question = 'How much did the charity run raise, and who did it go to?';
const turns: string[] = [
  'I ran the charity ten kilometre race in fifty two minutes.',
  'The race raised four hundred pounds for the animal shelter near the park.',
  'My sister moved to Lisbon last spring.',
];

// `search` comes from the memory, so the second look is ranked by the comparator the answer prompt was built
// from. `indexRetrieval` supplies the two tools a ranking cannot answer — `read` and `session` — and adds no
// scoring of its own.
const retrieval = indexRetrieval(
  { search: (query, k) => memory.search(query, turns, { k }) },
  turns,
);

const result = await retrieveStepwise(question, {
  retrieval,
  llm,
  // Two decisions: the reader may search twice. `0` is a single retrieval with no model call at all.
  maxSteps: 2,
});

// The renderer is a parameter, not an import: pass the one your arm prints through.
const composed = composeAgentPrompt(question, turns, result.selected, {
  renderer: renderInOrder,
  config: { contract: 'abstention', maxChars: 48_460 },
});

console.log(result.trace.stop, result.trace.calls, result.trace.queries, composed.evidenceChars);
```

Five things about it are decisions rather than details:

- **`maxSteps: 0` is the configuration you already run.** No model call, and `result.selected` is the seed
  retrieval. That is deliberate: it is the control, so turning the mechanism on is a comparison rather than
  a new system.
- **The reader sees a digest, not the evidence.** Each held turn contributes one line and a prefix of its
  text, so the deciding call is cheap and the answering call is the expensive one. `trace.promptChars` is
  the exact size of what was issued, which is why the bill of a two-step run is arithmetic over the trace.
- **`memory.search` is the ranking, and `indexRetrieval` is only the adapter.** The first is what makes this
  the product's retrieval rather than a second one: it spends the same `rankedCandidates` comparator
  `selectByRelevance` spends the room on, reads the write gate, and bills the index build into `indexCost()`.
  The second delegates to it and adds no scoring. A loop handed a `new SearchIndex()` built here would rank
  with a different index than `assembleMemory` — a difference invisible until the two disagree, which is why
  `search.test.ts` pins the import rather than the outcome.
- **Every stop is named.** `trace.stop` is one of `answered`, `step-limit`, `no-new-evidence`,
  `empty-query`, `unparsed`, `llm-error`, `corpus-exhausted` or `budget`. A provider outage and a reply the
  loop could not read are different reasons because the repairs differ.
- **`composeAgentPrompt` is not optional, and neither is `renderer`.** It is the only supported way to turn
  a selection into a prompt, and the renderer you give it should be the one your non-agent path uses --
  `renderInOrder` from `cortex-memory` is that function. A prompt written by hand would be a second
  rendering path, and its results would not be comparable with anything already measured.

`probeMultiStep` answers the question you should ask before paying for this: **does the reader's own search
find evidence the static retrieval missed?** It runs the loop over a labelled population, composes each
prompt, and reports gold turns found by the reader against gold turns the seed already had. Run it with
`pnpm --filter @agentix-e/cortex-memory probe:multi-step` and a `LONGMEMEVAL_PATH`; it is a diagnostic, not a
score, and it never calls a judge.

### 6.14.1 The same look, driven by the engine

§6.14 is the loop, and the loop is a tool the reader drives. There is a second shape that costs one call
instead of two and needs no loop: the **engine** takes the second look itself, on the route where its
failures are not delivery failures.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { assembleMemory, readerSearchOptions } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const sessions: string[][];

const memory = assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  // The registered configuration: 16 digest lines of 120 characters, a 16-turn second ranking, one query of
  // at most 120 characters, and 32 output tokens for the deciding call.
  readerSearch: readerSearchOptions(),
});

const answer = await memory.memory.answerSessions(
  'How many projects did I lead last year?',
  sessions,
);
// What the stage did, or `null` when this assembly does not carry it.
console.log(memory.memory.readerSearchCensus());
```

What it does, in the order it happens: the first pass ranks every eligible turn and spends the session
budget; the highest-ranked sixteen turns become a digest; one call asks for a single query (or the word
`NONE`); the same index ranks the corpus for that query; and a turn's score becomes `max(score under the
question, score under the query)`. The budget is then spent again over the union — so a session the second
look promoted competes for the room rather than being appended after it.

Four properties are worth knowing before you turn it on:

- **It cannot change the answer when it does not fire.** A refusal (`NONE`, an apology, an echo of the
  question) leaves the prompt byte-identical to the first pass's, which the test suite asserts as a string
  comparison rather than as an answer comparison.
- **The prompt and the budget still rank by one signal.** The composite is what the prompt receives, so a
  session admitted under the second query is not then ordered under the first — the invariant this route
  already held before the stage existed.
- **The bill is one decision call and one query embedding per multi-session question.** The second index
  pass reuses this instance's embedding store, so the corpus is not embedded twice.
- **`promoted` is the counter to read.** `attempted: 121, queries: 118, promoted: 0` is a stage that fired
  and moved nothing; `promoted > 0` is the only number that separates "looked twice" from "got a longer
  prompt". `readerSearchCensus()` answers `null` on an instance that does not carry the option, which is a
  different statement from a census of zeros.

**Off by default, like every option in this manual.** The mechanism has a registration
(`docs/PREREGISTRATION-MULTI-STEP.md`) with a bar, a price and a control run, and no accuracy reading yet —
`S17` measured the _blind_ version of it (`queryExpansion: 'llm'`) at +1.75 points against a bar of +5. A
default changed before the reading exists is the rule this page states in §6.11 and this repository has
paid for twice.

### 6.14.2 Calling the tools of one published domain

`renderToolList` turns a domain's listing into the lines a model reads; `runDomainTools` is the runtime
that puts those lines in a prompt, parses the model's call, enforces the same domain on the way out, and
feeds each observation back until the model is done.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { createToolSurface } from '@agentix-e/cortex-memory';
import { runDomainTools } from '@agentix-e/cortex-ai/agent';

declare const llm: LLM;

const reading = createToolSurface({
  domains: [
    {
      id: 'billing',
      description: 'money movement',
      tools: [
        {
          name: 'refund',
          parameters: [
            { name: 'order', type: 'string', required: true },
            { name: 'amount', type: 'number' },
          ],
        },
      ],
    },
    {
      id: 'research',
      description: 'read-only retrieval',
      tools: [{ name: 'search', parameters: [{ name: 'query', type: 'string', required: true }] }],
    },
  ],
});
if (!reading.ok) throw new Error(JSON.stringify(reading.problems));

const trace = await runDomainTools({
  domain: 'billing',
  task: 'Refund order 1042 because it arrived damaged.',
  surface: reading.surface,
  llm,
  // Called only after the domain resolved the tool and the arguments matched its signature.
  execute: ({ tool, arguments: args }) =>
    tool === 'refund' ? `refunded ${String(args['order'])}` : 'unexpected tool',
});

console.log(trace.stop, trace.calls, trace.steps.map((step) => step.outcome.kind));
```

Six things about it are the contract:

- **The prompt carries one domain.** `buildToolPrompt` uses `reading.surface.render(domain)`, which
  `createToolSurface` builds from `renderToolList(list(domain))`, so a model running `billing` reads
  `refund(order: string, amount?: number)` and never sees the `research` tool. There is no call that
  renders all domains.
- **A call is resolved, not trusted.** The model can still name a tool it was never offered; the runtime
  asks the surface's `resolve(domain, tool)`, which refuses it with `unlisted-tool` and names the domain
  that holds it. The refusal is recorded on the step and returned as an observation so the model can
  correct itself in the same run.
- **Arguments are checked against the published signature.** Missing required parameters, undeclared names
  and wrong primitive types are refused before the executor runs; the detail says which parameter failed.
  An `arguments` field that is not an object is a contract failure (`unparsed`), not an empty call.
- **Every stop is named.** `trace.stop` is one of `done`, `step-limit`, `unparsed`, `llm-error`, `budget`
  or `unknown-domain`. `maxSteps: 0` makes no model call and returns `step-limit`, the no-cost control.
- **The bill is arithmetic over the trace.** `trace.promptChars` is the exact size of every prompt issued,
  `trace.calls` counts model calls, and `maxSteps` (default 4), `maxTokens` (default 512),
  `observationChars` (default 2,000) and `budgetChars` (default 40,000) bound the run. Observations are
  whitespace-collapsed and capped before they enter the next prompt, so a tool cannot grow the bill by
  returning a book.
- **A tool failure is an observation, not a crash.** An executor that throws is recorded as `error` on the
  step and shown to the model as `error: ...`; the loop still stops at its own budget.

### 6.14.3 Listing the published domains before a call

A model that is given one domain's tools cannot know that other domains exist. `planAssetDirectory`
turns the surface's `domains` and `list` into a deterministic directory under an explicit character
ceiling, and `runDomainTools` accepts that ceiling as `directoryChars` and prints the result above
`TASK:`.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { createToolSurface } from '@agentix-e/cortex-memory';
import { planAssetDirectory, runDomainTools } from '@agentix-e/cortex-ai/agent';

declare const llm: LLM;

const reading = createToolSurface({
  domains: [
    {
      id: 'billing',
      description: 'money movement',
      tools: [{ name: 'refund', parameters: [{ name: 'order', type: 'string', required: true }] }],
    },
    {
      id: 'research',
      description: 'read-only retrieval',
      tools: [{ name: 'search', parameters: [{ name: 'query', type: 'string', required: true }] }],
    },
  ],
});
if (!reading.ok) throw new Error(JSON.stringify(reading.problems));

const directory = planAssetDirectory(reading.surface, { chars: 240 });
console.log(directory.text, directory.omittedDomains, directory.omittedTools);

const trace = await runDomainTools({
  domain: 'billing',
  task: 'Refund order 1042 because it arrived damaged.',
  directoryChars: 240,
  surface: reading.surface,
  llm,
  execute: () => 'refunded 1042',
});
console.log(trace.stop, trace.promptChars);
```

Five things about it are the contract:

- **It is a directory, not an entity.** `planAssetDirectory` is pure: no model call, no store, no
  permission table, no second path that executes a tool. Whether a name may be called is still decided
  by `surface.resolve` inside `runDomainTools`.
- **Order and bytes are deterministic.** Lines are sorted by domain name, so declaration order is not
  observable, and two calls over the same surface and ceiling return identical text.
- **The ceiling is hard and truncation is counted.** `text.length <= chars`; a clipped line ends with
  `…` and the unprinted tools are counted in `omittedTools`; domains with no line at all are counted in
  `omittedDomains`. `entries` still carries every tool of each listed domain.
- **The default prompt is unchanged.** Without `directoryChars` no block and no byte is added; with it,
  the `PUBLISHED DOMAINS:` block sits between the header and `TASK:` and is charged to `promptChars` and
  `budgetChars`.
- **It refuses rather than guesses.** `chars` must be a non-negative integer, `directoryChars` must be
  a positive integer, and a surface without `domains` is refused instead of printing a directory that
  claims there are none.

### 6.14.4 L2 session summaries behind an isolation scope, and a stable prefix

A session summary is a derived record: it names the turns it was built from, carries the tokenizer
identity that selected its width, and can only be stored or read inside an isolation scope.
`extractiveSessionSummary` builds one with no model call; `createLayeredSummaryStore` holds them,
filters reads through the same `rowMatchesIsolation` the storage backends use, and erases by wording,
by provenance turn id or by session key. `partitionedBuildPrompt` prints a caller-supplied stable
block before the legacy prompt body and reports the digest of each, so a cache-hit claim can be
checked against the bytes that were actually shared.

```ts
import { createMemory } from '@agentix-e/cortex-core';
import type { AdmittedTurn } from '@agentix-e/cortex-memory';
import {
  createLayeredSummaryStore,
  extractiveSessionSummary,
  partitionedBuildPrompt,
} from '@agentix-e/cortex-memory';

const scope = { teamId: 'team-a', userId: 'u1', agentId: 'a1', sessionId: 's-1' };
const summary = extractiveSessionSummary({
  sessionId: 's-1',
  isolation: scope,
  turns: [
    { id: 'turn-1', content: 'I moved to Lisbon in May.' },
    { id: 'turn-2', content: 'The lease runs two years.' },
  ],
  chars: 160,
});

const store = createLayeredSummaryStore();
store.put(summary);
console.log(store.get('s-1', { teamId: 'team-a' })?.text);
console.log(store.get('s-1', { teamId: 'team-b' })); // undefined: other scope
console.log(store.held(['turn-2']), store.forget(['turn-2']));

const turns: AdmittedTurn[] = [
  { ...createMemory({ content: 'I moved to Lisbon in May.' }), ordinal: 0 },
];
const prompt = partitionedBuildPrompt('When did I move?', turns, 'extractive', { maxChars: 4000 }, 'Scene: moving house.');
console.log(prompt.stableDigest, prompt.promptDigest, prompt.prompt.startsWith('Scene: moving house.'));
```

Five things about it are the contract:

- **No model call.** The extractive producer prints turns in order up to the declared ceiling and
  stops at the first turn that does not fit; its provenance is exactly the turns it printed.
- **Isolation is required, not filtered later.** `extractiveSessionSummary` refuses a scope missing
  `userId`, `agentId` or `sessionId`; the lazy memo keys entries by scope, so two tenants sharing a
  session id never share a summary.
- **Erasure is by provenance as well as wording.** `held` and `forget` match the summary text, the
  ids in `sourceTurnIds` and the session key, so offering a turn id removes the summary derived from it.
- **The legacy builder is untouched.** `partitionedBuildPrompt` reduces the legacy room by the prefix
  and separator, prints the prefix first, and reports `stableDigest` (prefix only) and `promptDigest`
  (whole prompt). Calling `buildPrompt` directly returns the same bytes as before.
- **It refuses rather than guesses.** A blank prefix, a non-positive or fractional `maxChars`, or a
  room too small to hold the prefix and separator is refused; an empty isolation filter on `list`/`get`
  throws `IsolationError`.

### 6.14.5 Folding L3 profiles, and tracing layer calls under a quota

L3 profiles fold L1 atoms of declared kinds deterministically: `extractiveProfiles` makes one slot
per kind, copies the ordered union of the atoms' turn ids as provenance, and records the atom ids it
printed — no model call. `createLayeredProfileStore` is its isolation-filtered, erasable surface.
`createLayerTrace` is the quota and event contract for layer calls: `admit` reserves a call against
`maxCalls`, `maxChars` and `maxCostCny` before the producer runs, and a call over a limit is refused
with `kind: 'budget'`, `retryable: false`; `complete` records a content-free event.

```ts
import {
  createLayerTrace,
  createLayeredProfileStore,
  extractiveProfiles,
} from '@agentix-e/cortex-memory';

const scope = { teamId: 'team-a', userId: 'u1', agentId: 'a1', sessionId: 's-1' };
const profiles = extractiveProfiles({
  isolation: scope,
  atoms: [
    { id: 'atom-1', kind: 'identity', text: 'Lives in Lisbon.', sourceTurnIds: ['turn-1'] },
    { id: 'atom-2', kind: 'preference', text: 'Prefers window seats.', sourceTurnIds: ['turn-2'] },
  ],
  kinds: ['identity'],
  chars: 400,
});

const store = createLayeredProfileStore();
for (const profile of profiles) store.put(profile);
console.log(store.get('identity', { teamId: 'team-a' })?.text);
console.log(store.held(['turn-1']), store.forget(['turn-1']));

const trace = createLayerTrace({ quota: { maxCalls: 1, maxChars: 10_000 } });
const refused = trace.admit({ layer: 'l2', producer: 'summary', chars: 2_000 });
trace.complete({ layer: 'l2', producer: 'summary', outcome: 'ok', durationMs: 12, chars: 400 });
console.log(refused, trace.usage(), trace.events().length);
```

Four things about it are the contract:

- **The fold reads declared kinds only.** An atom of an undeclared kind is ignored; a declared kind
  with no non-blank atom produces no slot; the first atom that does not fit ends that slot.
- **Provenance is the provenance of the atoms.** `sourceTurnIds` is the ordered, de-duplicated union
  of the included atoms' turn ids and `sourceAtomIds` names the atoms printed, so erasing a turn id
  reaches the profile through `held`/`forget`.
- **A quota refuses before the call.** `admit` checks all declared ceilings and leaves usage
  untouched on refusal; `complete` records a frozen, content-free event and reports `retryable`.
- **The trace carries no text.** Events describe layer, producer, outcome, duration, characters and
  retryability only — nothing an erasure would have to chase.

### 6.14.6 Summarising sessions with a model, and cancelling it on a deadline

The model-backed L2 producer wraps an injected `LLM`: it builds the transcript prompt deterministically,
clips each turn and the whole transcript to declared ceilings, clips the accepted summary to its
character ceiling, records provenance for exactly the turns it printed, and hashes the producer prompt
into `promptDigest` (never the prompt body). The default memo version names the model
(`llm-summary-v1:<model>`), so two models cannot share a lazy memo entry. The caller's abort signal is
forwarded to `LLM.complete`; a fired signal cancels the call, drops a reply that arrives after the
deadline, and surfaces as `LayerFailure` with `kind: 'timeout'`.

```ts
import {
  createLayerTrace,
  createLazySessionSummaries,
  createModelSessionSummarizer,
} from '@agentix-e/cortex-memory';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const scope = { teamId: 'team-a', userId: 'u1', agentId: 'a1', sessionId: 's-1' };
const summarizer = createModelSessionSummarizer({ llm, model: 'deepseek-chat', chars: 1_200 });
const lazy = createLazySessionSummaries({
  summarize: summarizer.summarize,
  promptVersion: summarizer.promptVersion,
  deadlineMs: 8_000,
  trace: createLayerTrace({ quota: { maxCalls: 100, maxChars: 500_000 } }),
});
const summary = await lazy.summaryOf({
  sessionId: 's-1',
  isolation: scope,
  turns: [{ id: 'turn-1', content: 'I moved to Lisbon in May 2023.' }],
});
console.log(summary.producer, summary.promptVersion, summary.promptDigest);
void scope;
```

Four things about it are the contract:

- **The producer is opt-in.** No product path calls a model to summarise a session by default; the
  extractive producer remains the baseline, and a model rollout is a host decision with its own cap.
- **Cancellation reaches the transport.** `LLM.complete` now takes an optional `signal`: the
  HTTP adapter forwards it to fetch and treats a caller abort as terminal (no retry), while the local
  and platform adapters refuse an already-aborted signal and drop an answer that arrives after it.
- **The ceilings are declared, not defaulted.** `chars` is required; turn, transcript and completion
  ceilings default to the values the bounded sample used and can be overridden.
- **Refusals are structured.** A blank reply or an empty session is `kind: 'refused'`, a spend cap is
  `kind: 'budget'` with `retryable: false`, a provider failure is `kind: 'provider'` with
  `retryable: true`, and an abort is `kind: 'timeout'` with `retryable: true`.

### 6.14.7 Navigating the sessions the evidence delivered

The L2 block sits above the evidence: one line per session that contributed at least one delivered
turn, under the header `SCENE NAVIGATION:` and labelled `Session N` with the same number the renderer
prints on that session's boundary. Its ceiling (`blockChars`, 6,000 by default) is charged to the route's
room: the evidence is selected against the room less that ceiling, so the assembled prompt still fits
`maxPromptChars`, and the evidence order is untouched. It is computed lazily: a session is summarised
only when a question actually delivers a turn from it, and the object's memo reuses that summary for
every later question that reaches the same content.

```ts
import type { LLM } from '@agentix-e/cortex-core';
import { assembleMemory, createL2SceneNavigation } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

declare const llm: LLM;
declare const sessions: string[][];

const navigation = createL2SceneNavigation({
  producer: 'extractive',
  isolation: { teamId: 'team-a', userId: 'u1', agentId: 'a1', sessionId: 's-1' },
});
const installed = assembleMemory({
  llm,
  now: Date.now(),
  storage: new SqliteStorage(),
  l2Summaries: navigation,
});
await installed.memory.answerSessions('How many projects did I lead last year?', sessions);

// Content-free counters: questions reached, lines printed, memo reuses, and refusals by kind.
console.log(navigation.census());
```

Four things about it are the contract:

- **Off by default, byte for byte.** An absent `l2Summaries` builds no block and asks no producer; a
  question whose delivered evidence carries no session prints the same prompt as the control.
- **The memo is the run's, not one worker's.** `createL2SceneNavigation` composes the producer, the
  lazy memo, the trace and the quota into one object; construct it once per run and share it, so a
  session summarised for one question is credited as `reused` for the next.
- **Producers are declared, not inferred.** `producer: 'extractive'` costs no model call;
  `producer: 'model'` requires an injected `llm` and a non-empty `model`, charges the guard rate per
  call against `maxCalls` / `maxCostCny`, and refuses rather than overruns.
- **Failures are counted, not thrown.** A timeout, budget refusal, provider error or refused summary
  increments `failures[kind]` and omits that line; a question that ends up with an empty block is
  reassembled at the route's own room, so it is answered on exactly the control prompt.

### 6.15 Five mechanisms that used to require building the class by hand

`CortexMemory` has thirty optional fields. `assembleMemory` is the function this page tells you to call, and
until this release five of those fields — `reviewPass`, `replyRepair`, `semanticCarry`, `factTimeline`,
`edgeTimeline` — were nameable only on the class. A caller who wanted one had to rebuild the whole composition, and in doing so had
every opportunity to drift from the arm that has a published number.

They were on the wrong side of a sentence this page's sibling makes about three _profiles_: "a caller who needs
a fourth composes `CortexMemory` directly, which is what the fields are for." That sentence is about profiles.
Read against the field-level argument in the same file — _a capability that exists in `CortexMemory` and not in
the one function an installer calls is a capability the published package does not have_ — it says the
opposite, and the ledger was claiming reachability the documented path did not have.

```ts
import { assembleMemory } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const storage = new SqliteStorage();
const now = Date.UTC(2026, 0, 1);

// A count question, answered by the reader and then added up by the product. The second pass tags each
// operand; `parseTallyLedger` sums them, so the arithmetic is not the reader's to get wrong.
const tallied = assembleMemory({ llm, now, storage, reviewPass: 'tally' });
void tallied;

// A reply that refused in prose is re-asked with a commitment rule instead of being accepted as an answer.
// At most one extra consultation per question, and only where the first reply broke the contract.
const repaired = assembleMemory({ llm, now, storage, replyRepair: 'commitment' });
void repaired;

// The two halves of the bitemporal render travel together: `semanticCarry` puts the replaced fact in the
// prompt, `factTimeline` dates it. Naming either alone renders nothing, which is why the pair is documented
// as a pair rather than as two independent switches.
const dated = assembleMemory({
  llm,
  now,
  storage,
  reviewPass: 'supersede',
  semanticCarry: true,
  factTimeline: true,
  edgeTimeline: true,
});
void dated;
```

Three things to know before you set one:

- **`reviewPass` and `replyRepair` are refused together.** Both are second consultations on the same route with
  overlapping populations, and nothing has measured what they do to each other. The assembly throws rather than
  ranking them, which is deliberate: a configuration whose reading nobody can attribute is worse than a refusal.
- **`factTimeline` without `semanticCarry` is inert, not half-on.** It dates facts the prompt carries, so with
  nothing carried there is nothing to date. `assemble-options.test.ts` asserts that absence rather than leaving
  it to be discovered.
- **`edgeTimeline` is the relation's interval, not a value's.** `factTimeline` dates the facts; `edgeTimeline`
  adds one line for the edge between them on both axes — world time when it holds, system time when this
  store recorded it — and renders only for an edge whose subject fact the exit served. It is inert without
  `semanticCarry` for the same reason.
- **None of the five is on by default.** Absent reproduces every archived prompt byte for byte, which is what
  lets a reader compare a mechanism against the arm that has a number.

### 6.16 What the prompt says when nothing was retrieved

`arrivalNote` is the one option on this page whose default is **on**, and the difference is the point: it is
not a mechanism, it does not change which turns you get, and it costs no accuracy. It adds one sentence to
the evidence block when — and only when — no relevance signal ordered the turns:

> The transcript below is in the order it arrived, cut to fit the room. No relevance signal ordered it.

That state is reachable from two directions. The `minimal` profile has no ranking at all, and a class built by
hand without `relevanceFor` has none either. In both, `chooseEvidence` spends the room on a prefix of the
arrival order, and the result reads exactly like a retrieved block — a numbered list under an instruction to
answer from it. The sentence is the difference between a prompt that says what it is and one that leaves the
reader to assume.

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';

const llm: LLM = {
  complete: async (_prompt: string, _opts?: CompleteOptions) => '2',
  completeStructured: async <T>(_prompt: string, _schema: JsonSchema): Promise<T> => {
    throw new Error('unused');
  },
};

const sessions = [['I moved to Berlin in 2024.', 'Then Lisbon in 2025.']];

// The shipped behaviour: a memory with no ranking says so in the block it prints.
const unranked = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
});
console.log(await unranked.answerSessions('How many cities did I live in?', sessions));

// Replaying an archived run: that run's prompt carried no sentence, and `false` restores it byte for byte.
const replayed = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  arrivalNote: false,
});
console.log(await replayed.answerSessions('How many cities did I live in?', sessions));
```

Three properties worth knowing:

- **It cannot reach a ranking arm.** The condition is `relevanceFor === undefined`, which is the same test
  `chooseEvidence` branches on, so a configured signal — including one that returns the same number for every
  turn, because that is still a ranked selection — makes the sentence unrepresentable rather than merely
  unpreferred.
- **It yields to the evidence.** The sentence is charged to the evidence's room; if buying it left no turn at
  all, it is released and the selection is redone. A claim about a block it had just emptied would be worse
  than silence.
- **It is registered nowhere as a score.** The 500-question reading of 91.25% was taken on prompts without it;
  the only question in the 121-question arm whose bytes move is the one whose window was filled entirely from
  arrival order, and that question answered nothing. `AUDIT-ARRIVAL-EVIDENCE.md` has the counts.

### 6.17 The evidence-bound question-answering surface

`answerEnvelope` and `retrieve` are the first-class QA path: the retrieval contract, the scope and
policy gate, the dispatch route, the citation verification and the usage census are all stated in the
returned record rather than inferred from a `string | null`.

```ts
import {
  ERASURE_TOKEN,
  applyScope,
  type PolicyPort,
  type QaScope,
} from '@agentix-e/cortex-memory';
import type { CortexMemory } from '@agentix-e/cortex-memory';

declare const memory: CortexMemory;
declare const scope: QaScope;

// The host's predicate runs per candidate row before ranking. There is no built-in policy engine.
const policy: PolicyPort = {
  read: (_row, _scope) => 'allow',
};

const envelope = await memory.answerEnvelope('Where did I move?', {
  scope,
  policy,
  capability: 'MR',
  citationPolicy: 'report',
});
console.log(envelope.status, envelope.reason, envelope.citations.length);
console.log(envelope.retrieval.candidates, envelope.retrieval.admitted, envelope.retrieval.delivered);
console.log(envelope.route, envelope.promptDigest, envelope.asOf);

// The read-only retrieval contract, with the same scope, policy, ranking and census.
const reading = await memory.retrieve('Where did I move?', { scope, policy, k: 8 });
if (reading.ok) {
  console.log(reading.route, reading.items.length, reading.census.delivered);
} else {
  console.log(reading.refusal, reading.detail); // policy-denied or out-of-scope
}

const decision = applyScope(
  [{ id: 's/000001', sessionId: 's', ordinal: 1, text: 'I moved to Berlin.', at: 0 }],
  scope,
  { policy },
);
console.log(decision.ok);

// The acknowledgement literal the full profile's forget() requires is re-exported from this package.
console.log(ERASURE_TOKEN);
```

A status is one of `answered`, `abstained` or `declined`; `answer` is present only when answered, and
`citations` is always an array so "no citation" is distinguishable from "citations were not enabled"
(`envelope.citations.length === 0` with `citations: false` in the options). When `citations: true` is
configured, a quote that does not resolve against the evidence stays in the envelope with its refusal
(`unknown-span`, `quote-absent`, `ambiguous-quote`, `offset-mismatch`, `empty-quote`, `not-a-citation`,
or `corpus-moved` on a fingerprint mismatch) rather than being silently dropped.

`citations` and `retrievalGateRoutes` are forwarded by `assembleMemory` as well, and stay off by default:
absence reproduces the historical prompt and the historical `abstention`-only gate byte for byte.

```ts
import { assembleMemory } from '@agentix-e/cortex-memory';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';
import type { LLM } from '@agentix-e/cortex-core';

declare const llm: LLM;
const wired = assembleMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  storage: new SqliteStorage({ filename: './private.db' }),
  citations: true,
  retrievalGateRoutes: ['abstention', 'multi-session'],
});
void wired;
```

## 11. Choosing routes deliberately

Six routes exist because six question shapes need different prompts, and the names are exported as a
value so you never restate them:

```ts
import { ASK_ROUTES, PROMPT_CONTRACTS, TURN_CAP_ROUTES } from '@agentix-e/cortex-memory';

console.log(TURN_CAP_ROUTES); // multi-session, temporal, flat, knowledge-update, abstention, assistant
console.log(PROMPT_CONTRACTS); // abstention, abstention-evidence-blocks, evidence-blocks-instruction-first, evidence-blocks-unsourced, evidence-blocks-item-ids, evidence-blocks-compact
console.log(Object.keys(ASK_ROUTES)); // every ask name, which is the vocabulary `ask` accepts
```

`ASK_ROUTES` is a map from ask to **the routes it reaches**, not to text. `ask: 'aggregate'` reaches
only `multi-session` and `flat` — the two routes whose own contract is extractive — which is what
makes it a targeted instruction rather than a second global one. The other four routes are the
internal control: if they move when you change `ask`, the change reached further than its name says.

### 11.1 Choosing among the asks that matter

`ask` is a closed vocabulary and most of its values are history: an experiment that measured one
instruction block against another. Two of them are worth knowing as a user, because they are the ones
this project still reads:

| `ask`               | what it tells the reader                                                                       | when it wins                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `'route'` (default) | nothing beyond the route's own contract                                                        | the safe default; it is what every published number before the aggregation campaign was measured under                                    |
| `'verbatim-acts'`   | the reader counts an act described under a different verb, and pairs one event mentioned twice | counting questions, which is most of what `multi-session` is for; it is the value every published number since §13.290 was measured under |

There is a third value you will find in the table, `'verbatim-scope'`, and it is **measured and
rejected** rather than recommended: it adds a bound on the period and the actor, and on the same 121
counting questions it loses **−4** — two questions gained, six lost. Do not reach for it. Its record
is kept because the reason it fails is worth knowing: two gold totals inside the same capability
cannot both be produced by one actor rule, so the annotation the score is computed against does not
have a consistent one either. A prompt line cannot repair that, and this one cost questions proving it.

The difference between the two live values is one line of instruction, and that is deliberate: an
`ask` value is a single variable, so a pair of arms built from two of these differs in exactly the
text you can read in `prompt.ts` and nothing else. Their instruction blocks differ in length, so a run
that switches between them should expect the delivered evidence to differ slightly: the room is a
budget the evidence is fitted into, and the packing is greedy — adding 575 characters of instruction
moved the cut boundary on 106 of 121 questions even when the room was raised by the same 575.

Every ask outside this table is kept because a published artifact was measured under it. They are
reachable, they are tested, and switching to one reproduces that artifact's rendered prompt; none of
them is a recommendation.

## 12. Troubleshooting

| symptom                                                   | cause                                                    | fix                                                                                               |
| --------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Cannot find module 'better-sqlite3'`                     | imported the `./sqlite` subpath without the peer         | `pnpm add better-sqlite3`, or import `./pg` instead                                               |
| `the storage worker failed to start`                      | bundled build without a worker entry (§5.2)              | add `.../opfs/worker` as a build entry and pass `workerUrl`                                       |
| `no storage tier could be opened: opfs: ...`              | OPFS unavailable (private mode, quota)                   | catch `BrowserStorageUnavailable` and use `openIdbStorage`                                        |
| every question declines                                   | `retrievalThreshold` above the reachable ceiling         | check `abstentionReasons()`: `threshold` means the gate, `llm` means the model                    |
| `400` from an embeddings call                             | `dimensions` omitted on a variable-dimension model       | pass the width you built the index with                                                           |
| `the remote backend needs CORTEX_LLM_MODEL, ...`          | missing environment                                      | the message lists every missing name at once                                                      |
| a run is slow with no errors                              | `minIntervalMs` pacing, or thinking mode on a 48k prompt | lower `thinking`, or raise `retryBudgetMs` above `timeoutMs`                                      |
| answers are right but the score is not                    | the judge, not the reader                                | see the harness's judge audit; a 0-false-accept record is reported separately                     |
| `402` or `429` with `insufficient_quota` in the body      | the account cannot pay, which no retry can fix           | top up, or pass no `embed` and run the lexical index (§12.1)                                      |
| the vector channel stopped ranking halfway through a run  | the embedder started failing                             | see §12.1: the default is to throw, and `onEmbedFailure: 'lexical'` is the documented alternative |

### 12.1 When the embedder stops answering

A retrieval stack has one input it cannot supply itself, and it is the only one that can fail for a
reason the caller cannot fix by adjusting a parameter. Two events arrive as the same `429`:

| the body says                                                                                  | what it means           | what this product does                        |
| ---------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------- |
| `rate_limit_exceeded`, `rate_limit_error`, Zhipu `code 1113` / `code 1302`                      | you are asking too fast | retries with backoff, honouring `Retry-After` |
| `insufficient_quota`, `quota_exhausted`, `billing_hard_limit_reached`, or HTTP `402`           | the account cannot pay  | stops at once — a wait cannot make this true  |

The second row is not a tuning problem, so it is not retried: `EmbeddingQuotaExhaustedError` carries the
provider's own words and the status, and a caller can tell it from a rejected request with `instanceof`.
Wrapping it in a retry ladder spends the whole allowance and then fails anyway.

What happens to the _retrieval_ is your decision, and it is stated once:

| `onEmbedFailure`   | behaviour                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `'fail'` (default) | the error propagates. A deployment that asked for a vector channel and silently got lexical scoring would believe the channel was working. |
| `'lexical'`        | this retrieval is scored lexically, `lastIndexCensus().embedDegraded` counts it, and `embedFailure` keeps the provider's message           |

The fallback is a real configuration rather than a broken one — it is the same index the product runs
when you pass no `embed` at all — and its cost is measured: **85.75% against 91.40%** on
LongMemEval-S, paired at −28 of 500 questions (exact McNemar p = 2.5e-5). Prefer `'fail'` in a service,
where a wrong answer is worse than an error. Prefer `'lexical'` for a long batch job, where losing the
whole run is worse than a quarter of it being scored the cheaper way — and read `embedDegraded` before
quoting the number, because a run with any degradations is neither arm.

`lastIndexCensus()` answers for the most recent index and `indexCost()` for the whole instance; the second
is the one to read after a run, because a per-question census is overwritten by the next question and a
degradation in question 3 is invisible by question 4.

The policy is passed the same way every other index option is:

```ts
import { CortexMemory } from '@agentix-e/cortex-memory';
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';

const llm: LLM = {
  complete: async (_prompt: string, _opts?: CompleteOptions) => 'INSUFFICIENT_EVIDENCE',
  completeStructured: async <T>(_prompt: string, _schema: JsonSchema): Promise<T> => {
    throw new Error('unused');
  },
};

const memory = new CortexMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  gate: { threshold: 0, retrievalThreshold: 0, sessionBudget: 64 },
  index: {
    k: 64,
    onEmbedFailure: 'lexical',
    embed: async (texts: string[]) => texts.map(() => new Float64Array(1024).fill(0)),
  },
});

// After a batch: how much of the run was scored the cheaper way.
const degraded = memory.indexCost()?.embedDegraded ?? 0;
console.log(degraded); // 0 means every retrieval had its vector channel
```

## 13. Stability

The packages are `0.x`. What that means concretely:

- **Stable**: the three contracts (`LLM`, `EmbeddingModel`, `Storage`), the package names, the
  subpath layout, and the option names in §6.1 and §6.2. An option is never renamed silently; a
  renamed option fails `pnpm manual:check` in this repository before it reaches you.
- **Not yet stable**: which optional `answer*` method a question shape routes to, and the shape of the
  statistics helpers in `cortex-eval`. Both are still moving with the measurement campaign.
- **Never**: a default that changes the behaviour of a configuration that named nothing. Every option
  in this manual has the default the first published measurement used, and a change of default is
  treated as a new configuration with its own number.

## 14. Where to read more

| document                                                  | what it answers                                                                   |
| --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [`ARCHITECTURE.md`](../ARCHITECTURE.md)                   | The layer map, the dependency rules, and what is wired to what.                   |
| [`SOTA-BASELINE.md`](../SOTA-BASELINE.md)                 | The published numbers this repository compares itself against, with the settings. |
| [`docs/CARD-VAULT-CONTRACT.md`](CARD-VAULT-CONTRACT.md)   | The portable card-vault contract: lifecycle, erasure, ontology, vectors.           |
| [`docs/HOST-INTEGRATION-CONTRACT.md`](HOST-INTEGRATION-CONTRACT.md) | Snapshots, scoping, observability, adapters, error codes and integration examples. |
| [`docs/DESIGN-CORTEX-MEMORY.md`](DESIGN-CORTEX-MEMORY.md) | Why the gates are shaped the way they are.                                        |
| [`docs/ACCEPTANCE-MATRIX.md`](ACCEPTANCE-MATRIX.md)       | The acceptance criteria each capability is held to.                               |
| [`RETRACTIONS.md`](../RETRACTIONS.md)                     | Every published number that was later corrected, and why.                         |
| [`docs/README.md`](README.md)                             | Index of the design and audit records.                                            |
