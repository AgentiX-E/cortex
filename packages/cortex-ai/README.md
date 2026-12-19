# @agentix-e/cortex-ai

Model adapters for [Cortex](https://github.com/AgentiX-E/cortex): an OpenAI-compatible HTTP client, a
local `transformers.js` backend and the browser's built-in model, behind the `LLM`, `EmbeddingModel`
and reranker contracts from `@agentix-e/cortex-core`.

## Install

```bash
pnpm add @agentix-e/cortex-ai
```

One subpath per dependency profile, so a server image never links the local ONNX runtime by accident:

| Entry                         | Needs                                        | Typical caller                     |
| ----------------------------- | -------------------------------------------- | ---------------------------------- |
| `@agentix-e/cortex-ai`        | `fetch`                                      | server, edge function              |
| `@agentix-e/cortex-ai/agent`  | `fetch`                                      | callers driving the retrieval loop |
| `@agentix-e/cortex-ai/local`  | `@huggingface/transformers` (optional peer)  | offline Node, browser with weights |
| `@agentix-e/cortex-ai/web`    | `globalThis.LanguageModel`                   | browser with a built-in model      |

## Usage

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

The same package carries environment-driven profile resolution (`resolveLlmProfile`, `readApiKey`,
`describeProfile`), OpenAI-compatible embedding and reranking clients, retry pacing and token
accounting. API keys are read from the caller's environment; the package stores none and ships none.

## Documentation

- [User manual: plugging in a model](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Architecture](https://github.com/AgentiX-E/cortex/blob/master/ARCHITECTURE.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)

## License

MIT
