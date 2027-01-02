# @agentix-e/cortex-core

Contracts and pure algorithms for [Cortex](https://github.com/AgentiX-E/cortex) — a value-driven
cognitive memory layer for AI agents. Zero I/O, so the same code runs in Node.js and in the browser.

## Install

```bash
pnpm add @agentix-e/cortex-core
```

## Usage

```ts
import { decideRetrieval, decideWrite, defaultValueFunction } from '@agentix-e/cortex-core';
import type { MemoryValue } from '@agentix-e/cortex-core';

declare const candidate: MemoryValue;

// A memory is a value judgement, not a similarity score.
const write = decideWrite(candidate, defaultValueFunction, 0.5);
if (write.write) {
  console.log(`keep ${candidate.id} at utility ${write.value.toFixed(2)}`);
}

// The read side may decline. `retrieve: false` is an answer, and silence beats a guess.
const read = decideRetrieval([candidate], defaultValueFunction, 0.5);
if (!read.retrieve) {
  console.log(`declined at confidence ${read.confidence.toFixed(2)}`);
}
```

## What is in this package

- **The contracts** — `LLM`, `EmbeddingModel`, `Storage`, `MemorySystem`-facing types and the value
  gates that the other packages compose.
- **Pure algorithms** — ranking, temporal arithmetic, consolidation, contradiction resolution and the
  text analysis helpers, with no clock, no network and no filesystem.
- **`@agentix-e/cortex-core/ontology`** — the ontology kernel: a separate entry point for callers that
  align or validate ontologies.
- **`@agentix-e/cortex-core/isolation`** — the row-level tenancy contract (`assertIsolation`,
  `rowMatchesIsolation`, `buildIsolationWhere`). It imports nothing, so a browser page can load the
  emitted module directly; the storage backends import this entry rather than the root barrel.

The package is ESM only and declares Node.js 22 or later as its floor. Every runtime dependency is
declared in `package.json`, and every published file is inside `dist`.

## Documentation

- [User manual](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Architecture](https://github.com/AgentiX-E/cortex/blob/master/ARCHITECTURE.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)


## Proactive and session contracts

The proactive profile and session continuity share one contract layer in this package, with no
I/O, no clock reads and no model calls. `resolveProactiveSwitch` resolves the opt-in switch across
four layers and raises `ProactiveConfigError` for an unknown spelling; `transition` and
`decideProactive` implement the loop lifecycle and the ordered decision cascade;
`summarizeSession` produces the deterministic extractive session summary; `scopeFilter` narrows a
cross-session read when `owner` or `deviceId` is missing; and `textDigest`, `scoreOverlap` and the
schema and table constants name the shared vocabulary. All of these are re-exported from the
package root.

## License

MIT
