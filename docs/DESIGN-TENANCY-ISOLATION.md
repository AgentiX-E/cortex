# Design: storage isolation contract

> Status: implemented (T1 of the TencentDB-Agent-Memory adoption plan). Contract:
> `@agentix-e/cortex-core` (`src/protocol/isolation.ts`, `Storage` types in `src/interfaces/storage.ts`).
> Backends: `MemoryStorage`, `SqlStorage` (SQLite and browser SQL), `PgStorage`, `IdbStorage`.

## The gap

`Storage` is a table-oriented key/value port with tags, TTL and a transaction, and no concept of who owns a
row. A host that stores one team's turns and another team's turns in the same table must filter by hand
after every read, in every backend, and a single forgotten filter is a cross-tenant leak. There was also no
"legacy row" state: any filter added later would either expose old rows or hide them without saying so.

## The contract

```ts
export type IsolationContext = {
  readonly teamId?: string;
  readonly userId: string;       // required
  readonly agentId: string;      // required
  readonly sessionId: string;    // required
  readonly taskId?: string;
};

export type IsolationFilter = {
  readonly teamId?: string;
  readonly userId?: string;
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly taskId?: string;
};
```

- **Validation is fail-closed.** `assertIsolation(context)` trims and freezes a write scope and throws
  `IsolationError` on any empty, whitespace-only or non-string field, or a missing required dimension.
  `assertIsolationFilter(filter)` does the same for reads and additionally rejects a filter that names no
  dimension — "match everything" is what an absent predicate already means, and an empty object would make a
  mistyped scope look like an intentional full read.
- **Verdicts.** `rowMatchesIsolation(scope, filter, { includeLegacy? })` returns true only when every named
  dimension equals the row's scope. A row with no scope is **legacy**: hidden by default, admitted only when
  `includeLegacy: true`. This is what keeps a library upgrade from being the same event as exposing every row
  written before scopes existed.
- **SQL pushdown.** `buildIsolationWhere(filter, { includeLegacy? })` returns a WHERE fragment plus bound
  values, with every column name from a single shared map (`scope_team`, `scope_user`, `scope_agent`,
  `scope_session`, `scope_task`) and every value bound as a parameter. Legacy rows are excluded with
  `scope_user IS NOT NULL` (the user id is required on every scoped write, so its nullness is the scope
  marker); `includeLegacy: true` changes the clause to `(scope_user IS NULL OR (...))`.

## Storage API

`PutOptions` and `QueryPredicate` gain optional fields; absent means the previous behaviour, so existing
callers are unchanged.

```ts
await storage.put('turns', 's1/t3', { text: '…' }, {
  tags: ['place'],
  scope: { teamId: 'acme', userId: 'u1', agentId: 'assistant', sessionId: 's1' },
});

const rows = await storage.query('turns', {
  tags: ['place'],
  isolation: { teamId: 'acme', userId: 'u1' },
  includeLegacy: false,
});
```

## Backend behaviour

| Backend | Write | Read | Legacy rows |
| --- | --- | --- | --- |
| `MemoryStorage` | stores the validated scope beside value/tags | `rowMatchesIsolation` per row | `null` scope, hidden unless opted in |
| `SqlStorage` (SQLite, node:sqlite, OPFS SQL worker) | five `scope_*` columns via `KV_PUT` | `buildIsolationWhere` appended to the SQL WHERE, plus `rowMatchesIsolation` in `selectPage` as a safety net | `scope_user IS NULL` |
| `PgStorage` | five columns via `SQL_PUT` | reads the five columns and filters with `rowMatchesIsolation`; stays consistent with the SQLite predicate-parity tests | missing scope columns read as null |
| `IdbStorage` | five columns on the record | `selectPage` applies `rowMatchesIsolation` | old records have no scope columns → legacy |

Filters combine with `keyPrefix` and `tags` as AND. Isolation is applied **before** pagination, like tags, so
`limit`/`offset` page over rows that actually match.

## Existing databases

`CREATE TABLE IF NOT EXISTS` does nothing to a table created by an earlier version, so the SQLite backends
would fail on the first scoped insert. `SqlStorage` runs a migration when it opens: it reads
`PRAGMA table_info(kv)` and adds any missing scope column with `ALTER TABLE kv ADD COLUMN <column> TEXT`. The
columns are nullable, so existing rows read back as legacy. PostgreSQL's `ensurePgSchema` does the same with
`ALTER TABLE cortex_kv ADD COLUMN IF NOT EXISTS`.

## Tests

- `cortex-core/src/__tests__/isolation.test.ts` — validation, verdicts, the SQL predicate, and a
  property-based check (fast-check) that generated scopes and filters only match when every named dimension
  is equal.
- `cortex-storage/src/__tests__/isolation-parity.test.ts` — one scripted session over four backends
  (SQLite, node:sqlite `SqlStorage`, pg-mem `PgStorage`, `MemoryStorage`): matching only, legacy hidden and
  opt-in, combination with tags/prefix, rewrite moves scope, invalid scope/filter refusal, transactional write,
  and a pre-isolation SQLite table migrating to legacy rows.

## Packaging

The contract is published as the dependency-free `@agentix-e/cortex-core/isolation` subpath as well as through
the root barrel. The storage backends import the subpath: the browser suite serves the emitted
`dist/browser/*.js` as native ES modules, and the root barrel's graph reaches `math/ot.ts` → `ml-matrix`,
which that page cannot resolve. Adding the subpath fixed a real failure (`the page never became ready` with an
empty body) rather than a hypothetical one; the root export keeps existing Node consumers unchanged.

## Limits

- The scope fields are opaque strings: this module answers "which rows belong to this scope", not "may this
  caller read this dimension". Authorization policy stays with the host (the question-answering surface's
  `QaScope`/`PolicyPort` remains the place for row-level policy).
- `shared` visibility and `tenant` in `QaScope` are a different axis and were not removed or unified.
