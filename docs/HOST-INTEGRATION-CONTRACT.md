# Host integration contract

Cortex is a memory **library**: the host owns the store, the model clients and the policy engine. This page
is the boundary a host integrates against — what is deterministic, what is enforced, what is observable,
what can be replaced, and which failures have stable names. Every type named here is exported from the
published packages unless it says otherwise; every example on this page is compiled against the built
declarations by `tools/manual-examples.mjs`.

Related contracts: the browser card store in [`CARD-VAULT-CONTRACT.md`](./CARD-VAULT-CONTRACT.md), the
user manual in [`USER-MANUAL.md`](./USER-MANUAL.md).

## 1. Deterministic snapshots

A corpus snapshot is a byte-stable description of stored memory state that two replicas, a restored backup
and the original can compare without agreeing on anything outside the transcript.

### 1.1 Schema (version 1)

| field | type | meaning |
| --- | --- | --- |
| `schema` | `1` (`CORPUS_SNAPSHOT_SCHEMA`) | snapshot format version; unknown versions are refused, never guessed |
| `turnCount` | integer | total turns in `sessions` |
| `sessions[].sessionId` | string | host-chosen session identity, unique in the snapshot |
| `sessions[].seq` | integer | arrival position of the session, `0..n-1`, in snapshot order |
| `sessions[].turns[].ordinal` | integer | position inside the session; strictly increasing |
| `sessions[].turns[].text` | string | the stored text, verbatim |
| `digest` | 64 hex chars | SHA-256 of the UTF-8 bytes of `snapshotBodyJson(snapshot)` |

The **body** is `{schema, turnCount, sessions}`; the digest covers the body only, so it can be computed by a
host in another language from the same five fields.

### 1.2 Canonical bytes and ordering

`snapshotBodyJson` writes the objects itself in this exact order — `schema`, `turnCount`, `sessions`; and
inside a session `sessionId`, `seq`, `turns`; inside a turn `ordinal`, `text` — with `JSON.stringify`'s
standard escaping and no whitespace. There is no key sorting and no pretty printing: the literal layout is
the contract, pinned byte for byte by `packages/cortex-memory/src/__tests__/snapshot.test.ts`.

Order is the corpus's own: sessions by arrival, turns by ordinal ascending. The stored arrival sequence
(`seq`) is re-numbered from `0` in the snapshot, so an erased session that left a gap in the store does not
change the snapshot of the surviving transcript.

### 1.3 What is deliberately absent

| absent | why |
| --- | --- |
| the row's `at` (wall clock) | two replicas replaying the same turns at different instants hold the same memory; `at` is history, not state |
| the row's primary key `id` and schema field `v` | both are derived from `(sessionId, ordinal)` and `schema`, so storing them would be a second representation that could disagree |
| embeddings, indexes, provider state | they are rebuildable from the transcript and are not part of the snapshot contract |

### 1.4 API

```ts
import { Corpus, snapshotBodyJson, verifyCorpusSnapshot } from '@agentix-e/cortex-memory';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';

const corpus = new Corpus({ store: new MemoryStorage(), now: 1_760_000_000_000 });
await corpus.append([
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's2', ordinal: 0, text: 'The invoice was paid late again.' },
]);

const snapshot = await corpus.snapshot();
console.log(snapshot.schema, snapshot.turnCount, snapshot.digest);
console.log(snapshotBodyJson(snapshot).length);

const target = new Corpus({ store: new MemoryStorage(), now: 0 });
const report = await target.restore(snapshot);
console.log(report.appended, report.duplicates);

const check = await verifyCorpusSnapshot(target, snapshot);
console.log(check.ok, check.firstDifference); // true null
```

`Corpus.restore` appends the snapshot's turns in snapshot order and is idempotent over a corpus that already
holds the same rows (they count as duplicates). A corpus holding **different** text at one of the snapshot's
identities refuses the restore with `CorpusError` code `rewrite`; restoring is never rewriting history.
`verifyCorpusSnapshot` (or `corpus.verifySnapshot`) validates the supplied snapshot first, then recomputes
and compares digests, reporting the first differing field (`sessions[0].turns[1].text`) on a mismatch.

### 1.5 Guarantees

- Same transcript ⇒ same canonical bytes and the same digest, on every shipped `Storage` backend
  (SQLite, PostgreSQL, OPFS, IndexedDB, `MemoryStorage`), across restarts and processes.
- `restore` into an empty corpus followed by `verify` returns `ok: true`.
- A rewritten corpus (different text at an existing identity) cannot be produced through `Corpus.append`;
  it is refused at the write, so a snapshot cannot silently differ for that reason.
- Snapshotting reads through the corpus's own ordering, not through `Storage.query`'s unspecified row order.

## 2. Scoping model

Cortex knows two visibility values and one neutral descriptor. It does not embed a policy engine: the host
supplies the descriptor and, when it has one, a decision port.

### 2.1 The descriptor

| field | type | enforced by Cortex |
| --- | --- | --- |
| `visibility` | `'private' \| 'shared'` | **yes**: required; anything else is `out-of-scope` |
| `tenant` | non-empty string, optional | validated for shape; the value is opaque to Cortex |
| `task` | `'private' \| 'shared'`, optional | passed through to the host port |
| `subject` | record of string arrays, optional | passed through |
| `purpose`, `context` | string, optional | passed through |

A missing, malformed or empty-`tenant` scope is refused with `out-of-scope` **before any row is read**, so
the refusal costs no model call and surfaces no evidence.

### 2.2 Where isolation is enforced

`applyScope(candidates, scope, { policy, visibilityOf })` runs **before ranking** and keeps input order:

1. A row's visibility comes from `visibilityOf(row)`; absent means every row is `private` (the safe default:
   a host that never marked a row shared reads nothing under a shared scope).
2. The policy port (`policy.read(row, scope)`) returns `'allow'`, `'deny'` or `'out-of-scope'`.
   `'out-of-scope'` rows are counted separately from `'deny'` rows.
3. Under `visibility: 'shared'`, a `private` row is never admitted. If the policy port returns `'allow'` for
   it, Cortex throws `ScopeError` (`code: 'scope-violation'`) rather than resolving the contradiction in the
   permissive direction.
4. If nothing is admitted the result is a typed refusal: `out-of-scope` when any row was declared outside
   the scope, otherwise `policy-denied`. A successful result carries `admitted` and `denied`.

### 2.3 Read, write, search, delete

| operation | scope mechanism |
| --- | --- |
| read / answer / retrieve | `answerEnvelope(question, { scope, policy, visibilityOf })` and `retrieve(question, { scope, policy, visibilityOf, k })`; failure reasons surface as `envelope.reason`, `reading.refusal`, or `lastDeclineReason()` |
| write | the host chooses the table. `FederatedStorage` routes tables prefixed `shared/` to the shared store and `private/` (or unprefixed, **private by default**) to the private store; `DisclosureSession` applies the triage rules that stamp `visibility` on stored facts |
| search | `retrieve` applies the same pre-ranking scope gate to the candidate set it ranks; an ungraded index is never consulted for denied rows |
| delete | `Corpus.forget(texts)` erases every turn whose text matches, in the corpus it was constructed over, and drops empty session index rows; `DisclosureSession.forget(id, { acknowledge, reason })` erases an id across its declared surfaces and records an `ErasureRecord` without wording; `verifyErasure(id, { text })` is the post-erasure audit |

`FederatedStorage` is a `Storage`, so a scoped deployment can put both halves behind one port while keeping
row separation at the table-prefix boundary.

## 3. Observability

The product emits **readings**, not telemetry: nothing opens a network connection or a timer by itself. A
host folds them into whatever metrics or audit sink it runs.

| hook | what it reports |
| --- | --- |
| `answerEnvelope(...)` | `status` (`answered` / `abstained` / `declined`), `reason`, `route`, `promptDigest`, `asOf`, `retrieval { candidates, admitted, delivered }`, `citationCensus` and per-citation `citationVerdicts`, optional `usage { promptTokens, completionTokens }`, and `evidence` |
| `retrieve(...)` | on success: `route`, `items`, `census { candidates, admitted, delivered }`; on refusal: `refusal` (`out-of-scope` / `policy-denied`) and `detail` |
| `lastDeclineReason()` | `'no-evidence' \| 'below-threshold' \| 'no-answer' \| 'policy-denied' \| 'out-of-scope' \| 'provider-error' \| null` |
| `DisclosureSession.releases()` | every boundary override, oldest first — the audit trail of who promoted what |
| `DisclosureSession.erasures()` / `erasure(id)` | deletion records, oldest first, carrying no wording; also answers "is this id burned" |
| `DisclosureSession.verifyErasure(id, { text })` | the independent post-erasure reading: record state, remaining fact rows, copies still held by each surface/eraser, `clean` |
| `DisclosureSession.governance()` / `canRead(id, reader)` | owner, version and scope per stored record, and whether a reader may see it |
| `Corpus` | the append-only transcript ledger: `append` reports `{ appended, duplicates }`, a conflicting text at an existing identity raises `rewrite`, and `snapshot()` gives the deterministic digest of its state |

### 3.1 Folding an audit ledger

The append-only pieces are the corpus rows and the two disclosure logs (`releases`, `erasures`). A host that
needs counters folds them from those records and from the envelopes it received: reads and writes from its
own call site, hits/misses from `retrieval` and `lastDeclineReason()`, and denial reasons from
`envelope.reason` / `reading.refusal`. The product ships no counter aggregator and no exporter; adding one
would be a second definition of "what was denied" next to the typed refusal the envelope already carries.

### 3.2 Optional structured telemetry

The default stays readings-only and byte-identical. A host that wants OpenTelemetry-compatible spans,
metrics and logs can opt in by injecting a `CortexTelemetry` into `CortexMemoryOptions.telemetry` or
`IngestionPorts.observer`. The contract lives in `@agentix-e/cortex-core/observability` with zero runtime
dependencies; `@agentix-e/cortex-otel` is a separate optional adapter package (optional peer
`@opentelemetry/api`) that maps the same records onto the host's tracer, meter and logger.

- Signal names, units and the closed validation surfaces are frozen in the catalogue module; host
  dimensions travel on `TelemetryScope.attributes`, are sanitized by the core (reserved `cortex.`/`gen_ai.`/
  `error.`/`otel.` prefixes refused, scalar values only, 64 keys per signal) and never carry prompt, evidence
  or answer text.
- Parent trace context is passed explicitly (`TelemetryScope.parent`); the core uses no
  `AsyncLocalStorage` and reads no ambient clock.
- Every sink call is fail-open: a throwing exporter never changes an answer, an envelope or a refusal.
- `CompleteOptions.onUsage` delivers per-call token usage to the caller without replacing the existing
  `observeUsage` pipe.
- `ContextAugmenter` (`CortexMemoryOptions.contextAugmenters`) is the generic provider port for bounded
  stable prefix blocks contributed by an external experience/rule service; budgets are computed from the
  prompt's remaining room, over-budget blocks are refused rather than truncated, and successful blocks are
  recorded as metadata in `AnswerEnvelope.augmentations` and covered by `promptDigest`.

## 4. Adapter boundary

Four ports, all in `@agentix-e/cortex-core`, are the whole extension surface. Implement the port, inject
the instance, and keep Cortex's internals out of the adapter.

| port | members | shipped implementations |
| --- | --- | --- |
| `Storage` | `put`, `get`, `del`, `query`, `transaction`, `close` | `@agentix-e/cortex-storage/sqlite`, `/pg`, `/opfs`, `/idb`, and the reference **`/memory`** (`MemoryStorage`) |
| `EmbeddingModel` | `embed(texts)`, `dimension()`, optional `identity()` | host/vendor embeddings (`cortex-ai` factories); `identity` is the four fields `provider`, `model`, `endpoint`, `dimensions` |
| `LLM` | `complete(prompt, opts?)`, `completeStructured(prompt, schema, opts?)` | host/vendor providers; the product always takes an injected `llm` |
| `VectorIndex` | `add`, `search`, `remove`, `size` | `BruteForceVectorIndex` (exact, every environment); sqlite-vec and pgvector backends live behind the storage subpaths |

### 4.1 The reference in-memory `Storage`

`MemoryStorage` from `@agentix-e/cortex-storage/memory` implements the contract for real — JSON values,
lazy per-table expiry, tag-AND filtering before pagination, transactional rollback, serialised transactions,
and the two refusal classes the SQL backends share. It is the shape to copy when writing a host backend;
it is not durable and should not be used where state must survive a restart.

```ts
import type { Storage } from '@agentix-e/cortex-core';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';

const storage: Storage = new MemoryStorage();
await storage.put('facts', 'one', { text: 'hello' }, { tags: ['shared'], ttlMs: 60_000 });
console.log(await storage.get<{ text: string }>('facts', 'one'));
console.log(await storage.query('facts', { tags: ['shared'], limit: 10 }));
await storage.transaction(async (tx) => {
  await tx.put('facts', 'two', { text: 'world' });
});
await storage.close();
```

### 4.2 Rules a replacement must keep

- Values cross the boundary as JSON; do not hand back a live reference that a caller mutation can change.
- Expiry is lazy and per table; a read or write of table `t` removes `t`'s expired rows.
- `transaction` commits as one unit and restores the prior state on any throw; a write from outside an open
  transaction is refused with `TransactionOpenError`.
- `query` applies the tag filter before `offset`/`limit`; row order is not guaranteed by the port.
- An `EmbeddingModel` used over a non-empty index must expose `identity()`; `EmbeddingSpace` refuses
  `unstated`, `unidentifiable`, `mismatch`, `width` and `count` rather than mixing vector spaces.

```ts
import type { EmbeddingIdentity, EmbeddingModel } from '@agentix-e/cortex-core';

const identity: EmbeddingIdentity = {
  provider: 'custom',
  model: 'my-embedder',
  endpoint: 'https://embed.example/v1',
  dimensions: 768,
};
const model: EmbeddingModel = {
  async embed(texts: string[]) {
    return texts.map(() => new Float64Array(768));
  },
  dimension: () => 768,
  identity: () => identity,
};
console.log(model.identity?.().dimensions);
```

## 5. Error taxonomy

Stable names are the `name` of the class (or the `code` / `reason` field where noted). They are exported and
covered by tests; messages are diagnostic and may change.

| class / value | discriminant | raised when | recovery |
| --- | --- | --- | --- |
| `ScopeError` | `code: 'scope-violation'` | the policy port admits a private row into a shared scope | fix the policy port or the row's visibility; do not retry |
| refusal `out-of-scope` | value | scope missing/malformed, or the policy placed every row outside the scope | supply a valid `QaScope`; no model call was made |
| refusal `policy-denied` | value | the policy denied every candidate row | widen the policy or accept the abstention |
| `CorpusError` | `code: 'input'` | malformed turn (empty session, non-integer/negative ordinal) or malformed snapshot shape | fix the caller input |
| `CorpusError` | `code: 'rewrite'` | different text at an existing `(sessionId, ordinal)` | append a new ordinal; never overwrite |
| `CorpusError` | `code: 'schema'` | unknown row/snapshot schema, missing index row, corrupted ordering | repair the store or migrate; do not guess |
| `CorpusError` | `code: 'digest'` | a snapshot's digest does not match its own body | treat the snapshot as damaged input |
| `StorageClosedError` | class | any operation after `close()` | reopen a session |
| `TransactionOpenError` | class | write from outside while a transaction is open, or a nested transaction | use the transaction handle; await the first transaction |
| `StorageUnavailableError` | class | the engine could not carry out the statement (device or origin quota) | check space/quota; retrying unchanged does not help |
| `BrowserStorageUnavailable` | `refused[]` | no requested browser tier could be opened | inspect the per-tier reasons |
| `BrowserStorageBusy` | `pool`, `mechanism` | another tab holds the single-writer claim | close the other tab or opt into a second database |
| `EmbeddingSpaceError` | `reason` | index/model space problem (`unstated`, `unidentifiable`, `mismatch`, `width`, `count`) | persist and pass `identity`, or rebuild the index |
| `FederationError` | class | a federated operation cannot be honoured as asked | fix the table scope or the request |
| `TriageError` | class | disclosure write refused: bad acknowledgement, bad reason, or nothing stored under the id | fix the request; unknown id is the not-found case |
| `EmbeddingQuotaExhaustedError` / `LlmQuotaExhaustedError` | `status`, `detail` | the provider returned a quota/rate refusal (`429`) | back off with retry guidance; a `429` is a throttle, not proof of a missing balance |

Not-found is a **return value**, not an exception, on the read ports: `Storage.get`, `Corpus.turn` and
`DisclosureSession.erasure` return `undefined` for an absent key/id.

## 6. End-to-end examples

### 6.1 Multi-tenant isolation

```ts
import { applyScope, type PolicyPort, type QaScope } from '@agentix-e/cortex-memory';
import type { ScopeCandidate } from '@agentix-e/cortex-memory';
import { FederatedStorage } from '@agentix-e/cortex-core';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';

const privateStore = new MemoryStorage();
const sharedStore = new MemoryStorage();
const federated = new FederatedStorage({ private: privateStore, shared: sharedStore });
await federated.put('shared/facts', 'acme/1', { text: 'Acme runs on Postgres.' });
await federated.put('private/facts', 'acme/secret', { text: 'Acme renewal price.' });

const candidates: ScopeCandidate[] = [
  { id: 'acme/1', sessionId: 's1', ordinal: 0, text: 'Acme runs on Postgres.', at: 0 },
  { id: 'acme/secret', sessionId: 's1', ordinal: 1, text: 'Acme renewal price.', at: 0 },
];

const sharedScope: QaScope = { visibility: 'shared', tenant: 'acme' };
const policy: PolicyPort = {
  read: (row, scope) => (scope.tenant === 'acme' && row.visibility === 'shared' ? 'allow' : 'deny'),
};

const result = applyScope(candidates, sharedScope, { policy, visibilityOf: (row) => (row.id === 'acme/1' ? 'shared' : 'private') });
if (result.ok) {
  console.log(result.admitted.map((row) => row.id), result.denied); // [ 'acme/1' ] 1
} else {
  console.log(result.refusal, result.detail);
}
```

The private row is filtered by the shared-scope boundary and counted in `denied`. A policy port that
returned `allow` for it would throw `ScopeError` instead of leaking it.

### 6.2 Snapshot and restore verification

```ts
import { Corpus, snapshotBodyJson } from '@agentix-e/cortex-memory';
import { MemoryStorage } from '@agentix-e/cortex-storage/memory';

const source = new Corpus({ store: new MemoryStorage(), now: 1_760_000_000_000 });
await source.append([
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
]);
const snapshot = await source.snapshot();
const bytes = snapshotBodyJson(snapshot);

const replica = new Corpus({ store: new MemoryStorage(), now: 1_760_000_100_000 });
await replica.append([
  { sessionId: 's1', ordinal: 0, text: 'I moved to Berlin in March.' },
  { sessionId: 's1', ordinal: 1, text: 'My landlord is called Anke.' },
]);
const replicaSnapshot = await replica.snapshot();
console.log(replicaSnapshot.digest === snapshot.digest, bytes.length);

const check = await replica.verifySnapshot(snapshot);
console.log(check.ok, check.firstDifference);
```
