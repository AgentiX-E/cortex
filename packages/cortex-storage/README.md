# @agentix-e/cortex-storage

Storage backends for [Cortex](https://github.com/AgentiX-E/cortex), one subpath per backend. Every
backend implements the `Storage` contract from `@agentix-e/cortex-core`.

## Install

Install the package and only the peer your backend needs:

```bash
# Node, embedded SQLite
pnpm add @agentix-e/cortex-storage better-sqlite3

# Node, shared PostgreSQL
pnpm add @agentix-e/cortex-storage pg
```

The package root exports nothing by design: a root that re-exported every backend would link a native
addon into builds that never use it. Import the subpath you deploy.

## Usage

```ts
import type { Storage } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const storage: Storage = new SqliteStorage({ filename: './cortex.db' });
await storage.put('turns', 'session-1/turn-3', { text: 'I moved to Berlin' }, { tags: ['place'] });
const rows = await storage.query<{ text: string }>('turns', { tags: ['place'], limit: 10 });
await storage.close();
```

## Entry points

| Entry                                | Backend                                                  | Peer                 |
| ------------------------------------ | -------------------------------------------------------- | -------------------- |
| `@agentix-e/cortex-storage/sqlite`   | SQLite through `better-sqlite3` (Node)                   | `better-sqlite3`     |
| `@agentix-e/cortex-storage/pg`       | PostgreSQL through a `pg.Pool` (Node)                    | `pg`                 |
| `@agentix-e/cortex-storage/opfs`     | OPFS with SQLite compiled to WebAssembly (browser, worker) | none                 |
| `@agentix-e/cortex-storage/opfs/worker` | The worker entry that `opfs` starts                   | none                 |
| `@agentix-e/cortex-storage/idb`      | IndexedDB (browser)                                      | none                 |
| `@agentix-e/cortex-storage/memory`   | In-memory reference adapter (`new MemoryStorage()`; not durable) | none        |

Both Node peers are optional: they are declared under `peerDependenciesMeta` as optional and nothing in
the package root reaches them.

## Documentation

- [User manual: choosing a store](https://github.com/AgentiX-E/cortex/blob/master/docs/USER-MANUAL.md)
- [Architecture](https://github.com/AgentiX-E/cortex/blob/master/ARCHITECTURE.md)
- [Source and issues](https://github.com/AgentiX-E/cortex)

## License

MIT
