# @agentix-e/cortex-memory

The composition root of [Cortex](https://github.com/AgentiX-E/cortex): `CortexMemory` and
`assembleMemory` wire the value gates in `@agentix-e/cortex-core` into a memory that remembers turns,
assembles evidence and answers questions — or declines to.

## The ontology gate, without a memory

`@agentix-e/cortex-memory/ontology` exports `createOntologyGate` and `createShapesGate`: compile a
declarative model (or a published proposal) into SHACL shapes, an OWL projection and an RL closure,
and validate instance quads by pure function. It opens no store, reads no clock and calls no model.

```ts
import { createOntologyGate } from '@agentix-e/cortex-memory/ontology';

const gate = createOntologyGate({ id: 'hr:model', classes: [], properties: [] });
gate.fingerprint;
```

## Install

```bash
pnpm add @agentix-e/cortex-memory @agentix-e/cortex-core @agentix-e/cortex-storage
```

## Usage

`assembleMemory` is the shipped entry point: it resolves the default `reader` profile, the registered
per-route rooms and rendering, and builds the product's own `self-index` ranking (lexical alone, plus a
vector channel when an embedder is supplied). A bare `new CortexMemory(...)` with no `index` or
`relevanceFor` ranks nothing and spends its budget in arrival order — 39.55% on LongMemEval-S — so use
it only for a minimal conformance check.

```ts
import { assembleMemory } from '@agentix-e/cortex-memory';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';
import type { CompleteOptions, JsonSchema, LLM } from '@agentix-e/cortex-core';

const llm: LLM = {
  complete: async (_prompt: string, _opts?: CompleteOptions) => 'INSUFFICIENT_EVIDENCE',
  completeStructured: async <T>(_prompt: string, _schema: JsonSchema): Promise<T> => {
    throw new Error('unused');
  },
};

const installed = assembleMemory({
  llm,
  now: Date.UTC(2026, 0, 1),
  storage: new MemoryStorage(),
});
await installed.corpus.append([
  { sessionId: 's1', ordinal: 0, text: 'user: I moved to Berlin in 2024.' },
  { sessionId: 's1', ordinal: 1, text: 'user: Then Lisbon in 2025.' },
]);
const answer = await installed.memory.askStored('How many cities did I live in?');
console.log(answer); // string, or null for a decline
```

`assembleMemory` resolves the default profile, rooms and rendering for an installed deployment; the
`storage` port is yours to pick, and `@agentix-e/cortex-storage` ships `memory`, `sqlite`, `pg`, `opfs`
and `idb` subpaths. A deployment that needs a fourth profile composes `CortexMemory` directly.

## Documentation

- [User manual](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Architecture](https://github.com/AgentiX-E/cortex/blob/master/ARCHITECTURE.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)

## License

MIT
