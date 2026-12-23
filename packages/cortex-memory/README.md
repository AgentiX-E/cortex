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
pnpm add @agentix-e/cortex-memory @agentix-e/cortex-core
```

## Usage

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
});

const answer = await memory.answerSessions('How many cities did I live in?', [
  ['I moved to Berlin in 2024.', 'Then Lisbon in 2025.'],
]);
console.log(answer); // string, or null for a decline
```

`llm`, `now` and `gate` are required on purpose: the model is injected rather than constructed, the
clock is fixed per instance so a fixture is reproducible, and the gates are explicit so two runs of one
configuration can be compared. `assembleMemory` is the higher-level entry point that resolves the
default profile, rooms and rendering for an installed deployment.

## Documentation

- [User manual](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Architecture](https://github.com/AgentiX-E/cortex/blob/master/ARCHITECTURE.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)

## License

MIT
