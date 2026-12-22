# The portable card-vault contract

**Applies to:** `@agentix-e/cortex-core` 0.1.0, `@agentix-e/cortex-storage` 0.1.0 and
`@agentix-e/cortex-core/ontology` 0.1.0. **Contract revision:** 1 (2026-12-23).

This page is the consumer contract for a **card vault**: a host that stores sentences through the
disclosure boundary (`TriageWriter`), turns deferred claims into cards (`CardQueue`), keeps the two
stores behind `FederatedStorage`, and optionally projects an ontology with `compileOntology`. It is
written for a browser-side or local host that wants to build on the published packages without
reading `dist/` internals, and it is host-neutral: nothing here assumes a product domain.

Every behavioural statement below is a statement about the code in
`packages/cortex-core/src/triage/`, `packages/cortex-core/src/federation/` and
`packages/cortex-core/src/ontology/projection.ts`, and each section names the tests that pin it.
The TypeScript fences on this page are compiled by `pnpm manual:check` against the packages' built
declarations, and the JSON vectors in
[`card-vault-vectors.json`](card-vault-vectors.json) are executed by
`node tools/card-vault-vectors.mjs`. What the page does **not** claim is stated where it arises.

## 1. Package surface and supported import specifiers

The exports map of each package is closed. A path that is not listed in `exports` is not a public
import, and nothing in this contract gives meaning to a file reached through `dist/` directly.

| Specifier | What it provides | Notes |
| --- | --- | --- |
| `@agentix-e/cortex-core` | The root API: the triage rule table and `TriageWriter`, `CardQueue`, `FederatedStorage` and `scopeOf`, the `Storage`, `LLM` and `EmbeddingModel` contracts | Zero I/O; Node and browser. Storage backends are **not** exported here. |
| `@agentix-e/cortex-core/ontology` | `compileOntology`, `exportOWL`, `exportSHACL`, `toJSONLD`, `checkDl`, `compileKernel`, shape validation and the ontology kernel | A subpath so a consumer that never touches an ontology does not link the quad model. |
| `@agentix-e/cortex-storage` | Nothing: the root module is deliberately empty (`export {}`) | A backend is a choice, and each choice carries an optional peer. Importing the root links no engine. |
| `@agentix-e/cortex-storage/sqlite` | `SqliteStorage` (Node) | Peer: `better-sqlite3` (optional). |
| `@agentix-e/cortex-storage/pg` | `PgStorage`, `ensurePgSchema` (Node) | Peer: `pg` (optional). |
| `@agentix-e/cortex-storage/opfs` | `openOpfsStorage`, `openBrowserStorage` (browser, OPFS) | Worker-backed; `./opfs/worker` is its supporting worker entry point. |
| `@agentix-e/cortex-storage/idb` | `IdbStorage`, `openIdbStorage` (browser, IndexedDB) | Browser only. |
| `@agentix-e/cortex-memory` | `DisclosureSession` (a thin shell over `TriageWriter` + `CardQueue`) and `CortexMemory` | Optional for a vault; `DisclosureSession` is the convenience wrapper, not the contract. |
| `@agentix-e/cortex-ai` (`./agent`, `./local`, `./web`) | Model providers, prompt tools and the tool runtime | Not required by a card vault. |
| `@agentix-e/cortex-eval` | Measurement harness | Not required by a card vault. |

**Stability.** The package names, the subpath layout, and the three contracts (`LLM`,
`EmbeddingModel`, `Storage`) are stable in the same sense as the user manual's §13: an option is
never renamed silently, and a default never changes the behaviour of a configuration that named
nothing. For the vault itself, record fields documented in this page are additive-only within
0.1.x: a new **optional** field may appear on a returned record, and a closed string union may grow,
so consumers should ignore unknown fields and treat unknown state strings defensively rather than
switching exhaustively without a fallback. Returned records are snapshots — treat them as read-only
and never construct them by hand (see §13).

## 2. A minimal vault

The two stores must be two distinct stores, not two tables in one store. `FederatedStorage` strips
the `private/` or `shared/` prefix before it calls a backend, so a single backend would put both
halves of the boundary into the same table under the same name — the isolation this design offers is
"the data did not go there".

```ts
import { CardQueue, FederatedStorage, TriageWriter, scopeOf } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const federation = new FederatedStorage({
  private: new SqliteStorage({ filename: './private.db' }),
  shared: new SqliteStorage({ filename: './shared.db' }),
});
const writer = new TriageWriter(federation, { owner: 'ana@example.com' });
const queue = new CardQueue(federation, writer);

const admission = await writer.admit('I keep a list of books I want to read on the train.');
const card = admission.stored ? await queue.open(admission) : null;
console.log(card?.state, scopeOf('shared/facts'), scopeOf('cards')); // 'proposed' 'shared' 'private'
```

`FederatedStorage` routes `shared/<table>` to the shared store and both `private/<table>` and an
unprefixed `<table>` to the private store; the unprefixed default is the safe one on purpose (see
§9). The vault's table names default to `facts`, `cards`, `releases` and `erasures`.

## 3. Card lifecycle

A card is a question about one stored fact: may this be shared? One identifier is used for the fact,
the private row, the shared row and the card. `CardQueue` has six states and no seventh.

| State | Meaning |
| --- | --- |
| `proposed` | Open question. The only state from which `attach`, `edit` and `dismiss` are legal. |
| `accepted` | Published as the sentence it was opened with; `decidedAt` and `decayAt` set. |
| `edited` | Published under a replacement sentence; `text` is the replacement, `sourceText` is what the person originally said. |
| `stale` | A previously published fact whose `decayAt` passed; withdrawn from answers pending `refresh`. |
| `dismissed` | Refused by the person; terminal and idempotent. The card row stays for the audit export. |
| `forgotten` | Tombstone of an erased fact; no wording survives. Terminal for every mutator and for the id. |

### 3.1 Normative transition table

| From | Operation | Condition / effect | To | Refusal |
| --- | --- | --- | --- | --- |
| — | `open(admission)` | `admission.stored === true`, `triage.scope === 'defer'`, at least one claim in the text | `proposed` | returns `null` (no exception) otherwise |
| any existing | `open(admission)` with the same id | idempotent: returns the existing row, even a tombstone | unchanged | — |
| `proposed` | `attach(id, proposal)` | non-empty proposal, every atom grounded in `card.text`; replaces any previous proposal | `proposed` | `TriageError` |
| `proposed` | `accept(id)` | `text === sourceText`, or the re-classification in §5 stores | `accepted`; fact promoted to `shared` | refusal returns the card with `refused` and state still `proposed` |
| `accepted`, `edited` | `accept(id)` | idempotent: returns the card unchanged | unchanged | — |
| `proposed` | `edit(id, text)` | non-blank string; `revise()` stores the new sentence | `edited`; fact promoted to `shared` | refusal returns the card with `refused`; `TypeError` for a blank text; `TriageError` from any other state |
| `proposed` | `dismiss(id)` | — | `dismissed` | `TriageError` from any other state |
| `accepted`, `edited` | `expire()` at `now >= decayAt` | fact marked `stale: true` in the store | `stale` | skipped when `decayAt` is absent or in the future |
| `accepted`, `edited` | `edit`, `dismiss`, `attach`, `refresh` | not legal | unchanged | `TriageError` |
| `stale` | `refresh(id)` | fact marked not stale, new interval | `accepted` | `TriageError` |
| `stale` | `accept`, `edit`, `dismiss`, `attach` | not legal | unchanged | `TriageError` |
| `dismissed` | `dismiss(id)` | idempotent: returns the card unchanged | unchanged | — |
| `dismissed` | `accept`, `edit`, `attach`, `refresh` | terminal | unchanged | `TriageError` |
| `forgotten` | `get`, `list`, `toJSON`, `toMarkdown` | tombstone is still returned | `forgotten` | — |
| `forgotten` | `attach`, `accept`, `edit`, `dismiss`, `refresh` | terminal | unchanged | `TriageError` |
| any | `forget(id, { acknowledge, reason })` | correct token and reason, something stored | `forgotten` | `TriageError` otherwise (§6) |

**Which operations are legal only from `proposed`:** `attach`, `edit` and `dismiss`. `accept` is
legal from `proposed` and is an idempotent read from `accepted`/`edited`. `refresh` is legal only
from `stale`.

### 3.2 What `open` puts on a card

`open` requires a stored admission whose `triage.scope` is `defer` and a turn that contains at
least one **claim** (a question, a request or a fragment is not a claim; see `claims.ts`). The card
then carries:

| Field | Value at `open` |
| --- | --- |
| `id` | `admission.id` — the same identifier as the fact row |
| `text` | the claims in the admission joined by a single space |
| `sourceText` | the full sentence that was admitted (kept even after `text` changes) |
| `state` | `proposed` |
| `reason` | the fixed deferral sentence, or the classifier-failure sentence when `triage.failure` is set |
| `rule` | `admission.triage.rule` (a deferral has `null`) |
| `origin` | only when supplied as `{ sessionId, turns }` |
| `createdAt`, `updatedAt` | the queue's clock at `open` |
| `decidedAt`, `decayAt`, `refused`, `proposal` | absent |

A rule-matched admission (`shared` or `private`) never opens a card: `TriageWriter.admit` has
already stored the row in its destination store, and `open` returns `null`. `dismissed`,
`forgotten` and accepted cards all remain in `list()` and in the Markdown/JSON exports, because the
export is the audit surface. `list()` sorts by `createdAt` ascending with the id as a stable
tie-break, so two exports of the same store are byte-identical.

```ts
import { CardQueue, TriageWriter, type FederatedStorage } from '@agentix-e/cortex-core';

declare const federation: FederatedStorage;
const writer = new TriageWriter(federation);
const queue = new CardQueue(federation, writer);

const admission = await writer.admit('I keep a list of books I want to read on the train.');
const opened = admission.stored ? await queue.open(admission) : null;
if (opened !== null) {
  const accepted = await queue.accept(opened.id);
  console.log(accepted.state); // 'accepted'
  const again = await queue.accept(opened.id);
  console.log(again.state); // 'accepted' — idempotent
}
```

## 4. Credential withholding and the caller's redaction obligation

`TriageWriter.admit` returns a discriminated union, not a boolean:

| Arm | Shape | Meaning |
| --- | --- | --- |
| stored | `AdmittedFact & { stored: true }` | A row was written to `private/<table>` or `shared/<table>`. |
| withheld | `AdmittedFact & { stored: false; withheld: { rule: string; policy: string } }` | The rule table matched with `retention: 'never'`. **Nothing was written**, to either store. |

Only one rule declares `retention: 'never'`: `credential`, whose policy sentence is
`credentials are never stored, not even as a card`. When it matches, `admit` returns before any
store call, with `stored: false`, `withheld.rule === 'credential'` and `withheld.policy` equal to
that sentence. `CardQueue.open` returns `null` for a withheld admission. The returned object still
carries the caller's own `text` in memory (the caller passed it in), and the caller must therefore
**not persist it anywhere**: not in a session transcript, not in a telemetry or debug log, not in
an analytics event, not in a retry queue, not in an application cache. Cortex never saw a copy it
could erase, so it cannot erase yours.

```ts
import { CardQueue, TriageWriter, type FederatedStorage } from '@agentix-e/cortex-core';

declare const federation: FederatedStorage;
const writer = new TriageWriter(federation);
const queue = new CardQueue(federation, writer);

const withheld = await writer.admit('My password is hunter2.');
console.log(withheld.stored); // false
if (!withheld.stored) {
  console.log(withheld.withheld.rule, withheld.withheld.policy);
  // 'credential' 'credentials are never stored, not even as a card'
  console.log(await queue.open(withheld)); // null
}
// Do not pass `withheld.text` to a transcript, logger or telemetry sink.
```

A credential is likewise never carried as an atom: an atom whose text matches a `retention: 'never'`
rule is withheld from a `TriageProposal`, and its text is not kept in `proposal.withheld` (only the
rule id and policy).

## 5. Edit, accepted re-classification, and a refused edit

`edit(id, text)` is legal only from `proposed`. It treats the replacement as a **new sentence** and
re-runs the rule table through `TriageWriter.revise`:

- **Stored** (the new sentence is `shared` or remains `defer`): the private row is rewritten with
  the new text and a new `version`; the row is then promoted to `shared`; the card becomes
  `edited` with `text` set to the replacement, a fresh `decidedAt` and `decayAt`, and `sourceText`
  left as the original sentence. `triage` on the fact is the *new* verdict.
- **Refused** (`retention: 'never'`, or the new sentence classifies `private`): `revise` stores
  nothing. The card's `text` and `state` stay as they were; the row is written with
  `refused: { rule, policy, at }` and a new `updatedAt`, and that card is returned. The refused
  string is never stored anywhere — a password typed into a rejected edit is still a password, and
  the export reads cards.
- `accept(id)` follows the same rule when `card.text !== card.sourceText` (that happens when the
  card carries extracted claims rather than the whole turn): it re-classifies the claims before
  publishing, and a refusal is recorded on the card the same way, with the state left `proposed`.

`refused` is the record of the last refused attempt (its `rule`, `policy` and time `at`). It is not
cleared by a later successful edit or accept, so read `refused.at` if you need to know whether the
refusal predates the decision. A blank or non-string `edit` text is a `TypeError` and mutates
nothing.

```ts
import { CardQueue, TriageWriter, type FederatedStorage } from '@agentix-e/cortex-core';

declare const federation: FederatedStorage;
const writer = new TriageWriter(federation);
const queue = new CardQueue(federation, writer);

const admission = await writer.admit('I keep a list of books I want to read on the train.');
const card = admission.stored ? await queue.open(admission) : null;
if (card !== null) {
  const refused = await queue.edit(card.id, 'My password is hunter2.');
  console.log(refused.state, refused.refused?.rule, refused.text);
  // 'proposed' 'credential' 'I keep a list of books I want to read on the train.'
  const edited = await queue.edit(card.id, 'The bookshop on the corner reopens next month.');
  console.log(edited.state, edited.sourceText);
  // 'edited' 'I keep a list of books I want to read on the train.'
}
```

## 6. Erasure, the tombstone, and what remains queryable

`forget(id, { acknowledge, reason })` is the only erasure door on a vault. It is permanent.

- `reason` is a closed union: `'user-request' | 'retention-policy' | 'correction'`
  (`ERASURE_REASONS`). Anything else is a `TriageError` raised before any read of the stores.
- `acknowledge` must be the literal `ERASURE_TOKEN` (`'erase-permanently'`). The wrong token throws
  a `TriageError` whose message is the consent prompt listing what would be destroyed; it mutates
  nothing.
- An id with no fact row, no card row and no release record is refused with a `TriageError`: an
  erasure record over nothing would claim a deletion that did not happen.

**Order (chosen for the crash case).** The protocol opens an `ErasureRecord` (`completedAt: null`,
zeroed `removed`), deletes the facts in **both** stores, redacts any `ReleaseRecord` (wording and
digest go; the override's rule, policy and times stay), writes the tombstone over the card row,
calls the three optional erasers (`vectors`, `turns`, `atoms`) and counts what each removed, and
finally closes the record with `completedAt` and the counts. A crash before the close leaves a
record that says the erasure did not finish and is retryable; every step is idempotent.

**The tombstone.** `forget` returns `{ record, card }`; the card is a `KnowledgeCard` with
`state: 'forgotten'` and `text: ''` that `get`, `list`, `toJSON` and `toMarkdown` still return.

| Kept on the tombstone | Cleared |
| --- | --- |
| `id`, `state: 'forgotten'` | `text` (becomes `''`) |
| `reason`: one of three fixed sentences chosen by the erasure reason | `sourceText` |
| `rule` (a rule id, when one claimed the sentence) | `proposal` (including atom text) |
| `createdAt`, `updatedAt`, `decidedAt` if it existed | `origin` (the turns around the claim) |
| | `refused`, `decayAt` |

The tombstone deliberately cannot say what the card was about: `rule === null` is all that survives
of a deferral. That is the price of closing the reconstruction channel; two erased cards from the
same rule are indistinguishable in the export.

**What the audit keeps.** `queue.erasure(id)` and `queue.erasures()` return the `ErasureRecord`
(`id`, `reason`, `acknowledged`, `requestedAt`, `completedAt`, `removed`) — the durable account of
the erasure, carrying no wording and no digest. `completedAt === null` means the erasure started
and did not finish; such a record is not a claim that the id is gone, and retrying `forget` completes
it. A record is never deleted: it is both the audit line and the ban on the id.

**What Cortex does not erase for you: your own projections.** Cortex stores no ontology in the
vault: `compileOntology(document)` projects a document *you* hand it, and `CardQueue`/`TriageWriter`
never build a graph. If your host derives an ontology, an RDF graph or a knowledge view from card
or fact text, that view is another copy, and `forget` cannot see it. Rebuild or drop that projection
when `forget` returns (the low-level `DisclosureSession.knowledge()` in `cortex-memory` is computed
from the live stores on every call, so erased rows disappear from it without a cache).

**After erasure.** `attach`, `accept`, `edit`, `dismiss` and `refresh` all throw `TriageError`
("erased … holds no wording"). The id is burned: a later `admit` with that explicit `id` throws
`TriageError`, while an admission without an id gets a fresh UUID. A second
`forget(id, …)` whose first record completed returns the first record and the tombstone unchanged
(no new timestamp, no second count). `ErasureRecord.removed` carries `facts`, `cards`, `releases`,
`vectors`, `turns` and `atoms` counts; `releases` counts records redacted rather than deleted.

```ts
import { ERASURE_TOKEN, CardQueue, TriageWriter, type FederatedStorage } from '@agentix-e/cortex-core';

declare const federation: FederatedStorage;
const writer = new TriageWriter(federation);
const queue = new CardQueue(federation, writer);

const admission = await writer.admit('I keep a list of books I want to read on the train.', { id: 'f1' });
if (admission.stored) await queue.open(admission);
await queue.accept('f1');

const { record, card } = await queue.forget('f1', {
  acknowledge: ERASURE_TOKEN,
  reason: 'user-request',
});
console.log(record.removed.facts, record.completedAt !== null); // 1 true
console.log(card?.state, card?.text); // 'forgotten' ''
console.log(await queue.toMarkdown()); // the export still counts the forgotten card
```

## 7. Ontology: input shape, validation, and projections

`compileOntology(document)` is the only constructor of an ontology in this layer; the projections
are functions of it. A model becomes RDF; RDF never becomes the model.

### 7.1 Input shape

```ts
type OntologyDocument = {
  readonly id: string;
  readonly classes: readonly OntologyClass[];
  readonly properties: readonly OntologyProperty[];
};

type OntologyClass = {
  readonly id: string;                 // IRI, required
  readonly label?: string;
  readonly subClassOf?: readonly string[]; // IRIs of superclasses
  readonly note?: string;              // display note; emits no quad
};

type OntologyProperty = {
  readonly id: string;                 // IRI, required
  readonly kind: 'datatype' | 'object'; // required
  readonly label?: string;
  readonly domain: string;             // IRI of a declared class, required
  readonly range: string;              // datatype: an XSD_RANGES IRI; object: a declared class IRI
  readonly required?: boolean;         // sh:minCount 1
  readonly maxCount?: number;          // sh:maxCount
};
```

### 7.2 What `compileOntology` returns and what it does not check

`compileOntology` returns `{ document, shapes, fingerprint }`:

- `document` is the **sorted** copy of the input (classes and properties by IRI, each
  `subClassOf` list sorted). The original document is not mutated.
- `shapes` is one node shape per class and one property shape per property whose `domain` is that
  class. A property whose domain names a class outside the document contributes nothing.
- `fingerprint` is the SHA-256 of the canonical OWL and SHACL quads.

`compileOntology` **trusts its input and does not validate it**. A malformed document can compile
without throwing (for example, a datatype property with a missing or relative `range` still
produces quads and a property shape), so a consumer that accepts documents from outside must call
`checkDl(document)` first and require `{ ok: true }`. `checkDl` is a pure deterministic recheck and
returns one of these codes:

| Code | Trigger |
| --- | --- |
| `bad-document` | document is not a plain object with `classes` and `properties` arrays |
| `bad-class` | a class is not a plain object, or its `id` is not a non-empty string |
| `duplicate-class` | two classes share an `id` |
| `unknown-class` | a `subClassOf`, a property `domain`, or an object property `range` names an undeclared class |
| `bad-property` | a property is not a plain object or its `kind` is not `datatype` or `object` |
| `unknown-datatype` | a `datatype` property's `range` is not in `XSD_RANGES` (an absolute XSD IRI) |
| `cycle` | `subClassOf` contains a cycle |

`compileKernel` applies the same `checkDl` and reports `{ ok: false, code: 'dl-violation', path }`
with the DL code in `path`.

### 7.3 Export functions take the document, not the wrapper

`exportOWL(document)` and `exportSHACL(document)` accept an `OntologyDocument`. Passing the
`CompiledOntology` wrapper returned by `compileOntology` is a runtime `TypeError`
(`document.classes is not iterable`): pass `compiled.document`.

```ts
import {
  checkDl,
  compileOntology,
  exportOWL,
  exportSHACL,
  type OntologyDocument,
} from '@agentix-e/cortex-core/ontology';

const document: OntologyDocument = {
  id: 'https://example.org/vault#',
  classes: [{ id: 'https://example.org/vault#Note', label: 'Note' }],
  properties: [
    {
      id: 'https://example.org/vault#title',
      kind: 'datatype',
      label: 'title',
      domain: 'https://example.org/vault#Note',
      range: 'http://www.w3.org/2001/XMLSchema#string',
      required: true,
    },
  ],
};

const dl = checkDl(document);
if (!dl.ok) throw new Error(`ontology refused: ${dl.code}`);
const compiled = compileOntology(document);
const owl = exportOWL(compiled.document);
const shacl = exportSHACL(compiled.document);
console.log(compiled.shapes.shapes.length, owl.length, shacl.length); // 1 6 6
console.log(compiled.fingerprint.length); // 64
```

```ts
import { checkDl } from '@agentix-e/cortex-core/ontology';

const malformed = {
  id: 'https://example.org/vault#',
  classes: [{ id: 'https://example.org/vault#Note' }],
  properties: [
    {
      id: 'https://example.org/vault#title',
      kind: 'datatype',
      domain: 'https://example.org/vault#Note',
      range: 'xsd:string',
    },
  ],
};
console.log(checkDl(malformed)); // { ok: false, code: 'unknown-datatype' }
```

Two documents that differ only in input order (or only in `note`) compile to the same fingerprint;
`projectionsAgree(document)` states that property as a function. The projections are pure values
over the same input order (`toJSONLD` emits the sorted order), so a cache keyed on the document's
inputs is unnecessary: cache on `fingerprint`.

## 8. Time travel: the consumer's event log (a recommendation, not a Cortex store)

Cortex stores **card snapshots**, not a history: a `KnowledgeCard` carries `createdAt`, `updatedAt`
and `decidedAt`, and each operation overwrites the previous snapshot. After a card is edited, its
earlier `text` is gone (except the original in `sourceText`), and after `open`→`edit`→`forget` the
exports show only the tombstone. A host that needs a time-travel view must keep its own append-only
event log. The schema below is a recommendation that matches the transitions in §3; Cortex neither
writes nor validates it.

| Field | Type | Meaning |
| --- | --- | --- |
| `cardId` | `string` | `KnowledgeCard.id` |
| `seq` | `number` | per-card, starting at `0`, incremented for every event |
| `at` | `number` | the queue's clock value for the operation (`updatedAt` of the returned card) |
| `type` | closed union | `'open'`, `'attach'`, `'accept'`, `'accept-refused'`, `'edit'`, `'edit-refused'`, `'dismiss'`, `'expire'`, `'refresh'`, `'forget'` |
| `state` | `CardState` | the card's state after the event |
| `promotedTo` | `'accepted'` \| `'edited'` \| `null` | the published state when this event moved the fact to `shared`; `null` otherwise |
| `reason` | `string` \| `null` | for `open`, the card's `reason` sentence; for `forget`, the erasure reason; `null` otherwise |
| `digest` | `string` (optional) | lowercase hex SHA-256 of this record without `digest` (see below) |

**Deterministic ordering.** Append one record for every call that returns a card (include the
refusals that return a card with `refused`), using the card's `updatedAt` as `at`; never a fresh
wall-clock read. Sort a view by `(at, cardId, seq)` with `seq` starting at `0` per card. Two
exports of the same log then sort identically.

**Digest recipe.** Serialise the record's six non-digest fields as JSON with the fixed key order
`cardId, seq, at, type, state, promotedTo, reason`, no whitespace, UTF-8 encoded; `digest` is the
lowercase hex SHA-256 of those bytes, using `crypto.subtle.digest('SHA-256', …)` — the same
primitive and the same digest spelling as `ReleaseRecord.digest` and `digestOf` in
`packages/cortex-core/src/triage/release.ts`. For a chained log, set `prevDigest` to the previous
record's `digest` (or 64 zeros for the first record) before hashing. The digest is content-free:
the recommended fields carry no card text, so the log does not become a copy of an erased sentence.

**Erasure and the log.** `forget` does not touch a consumer's event log. Because the recommended
schema carries no wording, the log remains safe to keep; if you add the card's `text` to your own
events, you must remove those events in the same operation as `forget` — Cortex cannot erase a copy
it was never given.

## 9. Federated storage and custom backends

`new FederatedStorage({ private, shared })` composes two `Storage` implementations and routes by
the table's prefix:

| Table name | Routed store | Name inside that store | `scopeOf(table)` |
| --- | --- | --- | --- |
| `shared/<name>` | `shared` | `<name>` | `'shared'` |
| `private/<name>` | `private` | `<name>` | `'private'` |
| `<name>` (no prefix) | `private` | `<name>` | `'private'` |

Other members: `storeFor(table)` returns the `Storage` a table routes to; `queryAcross(table,
predicate)` queries **both** stores with the same unprefixed predicate and labels each row
`{ origin: 'private' | 'shared', key?, value }` (`key` is `value.id` when that is a string);
`transaction(fn)` always throws `FederationError`; `transactionIn(scope, fn)` runs one store's
transaction and refuses any table whose prefix routes to the other scope with `FederationError`;
`close()` closes both stores.

**Custom backend contract (`Storage`).** A custom backend implements six methods:

| Method | Requirement |
| --- | --- |
| `put(table, key, value, opts?)` | Write or replace the value under `(table, key)`. `opts.ttlMs` and `opts.tags` are optional metadata; tags are string arrays used by `query`. |
| `get<T>(table, key)` | Return the stored value or `undefined`. |
| `del(table, key)` | Delete the key; deleting a missing key is not an error. |
| `query<T>(table, predicate?)` | Return the values matching `predicate`: `tags` is **all-of** (AND) matching, `keyPrefix` is a code-point prefix, plus `offset` and `limit` slicing. Returned order is **not** part of the contract; the vault sorts what it exports. |
| `transaction<T>(fn)` | One store's atomic transaction: `fn` receives `{ put, get, del }` for that store and its writes commit or roll back together. |
| `close()` | Release the backend. |

**KV/CAS expectations.** The contract is a key/value store: no compare-and-set, no conditional put
and no lock primitive is part of `Storage`. `CardQueue` and `TriageWriter` perform read-modify-write
(`get`, then `put`) with no locking, so a vault assumes **one writer at a time per vault** (or per
id). The `version` field on an `AdmittedFact` is a stored row-revision counter, not an optimistic
concurrency token: no method checks it before writing. A host that needs concurrent writers must
serialize those calls itself or wrap the whole operation in its own compare-and-set around the
backend; the backend cannot be asked to arbitrate. `FederatedStorage` cannot make a cross-store
write atomic either, and `transaction()` refuses rather than pretending: write one scope, then the
other, and reconcile on read (the promotion and erasure protocols do exactly this).

```ts
import { FederatedStorage, scopeOf } from '@agentix-e/cortex-core';
import { SqliteStorage } from '@agentix-e/cortex-storage/sqlite';

const federation = new FederatedStorage({
  private: new SqliteStorage({ filename: './private.db' }),
  shared: new SqliteStorage({ filename: './shared.db' }),
});
console.log(scopeOf('shared/facts'), scopeOf('private/facts'), scopeOf('cards'));
const rows = await federation.queryAcross<{ id: string }>('facts');
console.log(rows.map((row) => row.origin)); // 'private' / 'shared' labels
```

## 10. Retention boundary: decay vs consumer history

`CardQueue` takes `decayMs` (default `180 * 24 * 60 * 60 * 1000` ms, six months) and an injectable
`now`. A successful `accept` or `edit` stamps `decayAt = now + decayMs` on the card. When
`expire()` runs and `now >= decayAt`, a card in `accepted` or `edited` moves to `stale` and the
fact row gets `stale: true` and `staleAt`; a row with explicit `stale: true` is withheld by the
read side from answers. A card that never had `decayAt` (a pre-decay row) is left alone. `expire()`
never touches `proposed`, `dismissed` or `forgotten` cards, and `refresh(id)` requires `stale` and
re-establishes `accepted` with a fresh `decayAt` and the fact's stale flag cleared.

Decay is a review reminder, not a delete: it removes no card, no fact row and no release record.
A consumer's own event log (§8) and any transcript it keeps are outside this clock entirely:
`expire()` and `refresh()` never reach them. The only operation that erases wording is
`forget(id, …)` with the token and reason from §6, and even that leaves the tombstone card and the
content-free `ErasureRecord` queryable. Purging a consumer's history is therefore an explicit host
operation; Cortex exposes no API that deletes a host's own records.

## 11. Failure and refusal reference

Cortex does not assign numeric error codes to refusals. A refusal is either a typed exception — the
class name is the stable identifier, the message is prose for a person — or a returned record that
says `stored: false` / carries `refused`. The table below covers every refusal on the vault surface.

| Kind | Raised/returned when | Mutates state? |
| --- | --- | --- |
| `TypeError` (native) | `admit`/`revise`/`edit` with a blank or non-string sentence; `TriageWriter` constructed with a blank `owner` | No |
| `TriageError` | `admit` with an explicitly supplied id that has an erasure record (burned) | No |
| `TriageError` | `revise` on an id with no row in `private/<table>` | No |
| `TriageError` | `setStale` on an id in neither store | No |
| `TriageError` | `promote` on an id in neither store | No (a failed delete after the shared write throws after that write; retrying `promote` converges) |
| `TriageError` | `release` on a missing/complete row, on a `defer` row or a row without a rule/policy, on a wrong token, or when `crypto.subtle` is unavailable | No (record is written only after every check) |
| `TriageError` | `CardQueue` method on an unknown id (`no card with id …`) | No |
| `TriageError` | any mutator on a `forgotten` card (`attach`, `accept`, `edit`, `dismiss`, `refresh`) | No |
| `TriageError` | `attach` on a non-`proposed` card, with an empty proposal, or with an atom that is not grounded in the card text | No |
| `TriageError` | `accept` on `dismissed` or `stale`; `edit` on `dismissed` or any non-`proposed` card; `dismiss` on any non-`proposed` card; `refresh` on a non-`stale` card | No |
| `TriageError` | `forget` with an unknown reason, a wrong `acknowledge`, or when nothing is stored under the id | No |
| `TriageError` | `digestOf` when `crypto.subtle` is missing | No |
| `FederationError` | `FederatedStorage.transaction()` (always); `transactionIn` with an unknown scope; a table routed to the other scope inside `transactionIn` | No new row from the refused call |
| `RuleTableError` | `assertRuleTable` on a table that is not partitioned, has duplicate ids or stateful patterns (a programming error, not a data condition) | No |
| `stored: false` + `withheld` | `admit` matched a `retention: 'never'` rule (`credential`) | No row written |
| `refused` on the returned card | `edit` or an `accept` re-classification refused a new sentence | Card row gets `updatedAt` and `refused`; `text` and `state` unchanged |
| `checkDl` `{ ok: false, code }` | malformed ontology document (§7.2) | No (pure function) |
| `ProposalResult` failure (`{ ok: false, failure: { reason, detail } }`) | the proposer cannot produce a proposal (`provider-error`, `malformed`, `empty`, `all-withheld`) | No card change |

The exception classes set `name` to `'TriageError'`, `'FederationError'` or `'RuleTableError'`; use
that rather than matching message prose. `withheld.rule` and `refused.rule` are rule ids from
`RULE_TABLE` (or `'unknown'` for an injected classifier that withheld without a rule id, or the
original rule id after a refusal); `checkDl` returns the closed codes listed in §7.2.

## 12. Conformance vectors

[`docs/card-vault-vectors.json`](card-vault-vectors.json) is a small set of JSON scenarios a
consumer can replay against a Cortex build to check the contract without reading `dist/`. Each
vector has a `name`, a `category` and a list of `steps`; a step has an `op`, `args` and `expect`.
An expectation is a **subset match**: every key named in `expect` must equal the observed value
(objects are matched recursively and arrays element-wise); an `error` expectation checks
`name` and, when present, that `messageIncludes` is a substring of the thrown message. A vector
starts in a fresh in-memory vault with a fixed clock.

Required categories: `admission`, `refusal`, `edit`, `forget`, `ontology` (plus `lifecycle` for
expiry and refresh). The ops are `admit`, `open`, `edit`, `accept`, `dismiss`, `expire`,
`refresh`, `forget`, `advance`, `ontology`, `exportOntology` and `checkDl`.

```bash
node tools/card-vault-vectors.mjs
# card-vault vectors ok -- 12 vector(s), 5 required categories, 0 failed
```

The same file and runner are exercised by `tools/__tests__/test_card_vault_vectors.py` on every
push, so the published expectations are the measured behaviour of this build. A consumer porting
the vectors to another runtime should implement the same op set (the JSON is self-describing: the
inputs live in `steps[].args` and the expected shapes in `steps[].expect`).

## 13. Versioning and compatibility

- **Pre-1.0.** The packages are `0.x`. Within a minor series (here `0.1.x`), the subpaths in §1 and
  the names, fields and error classes documented in this page are stable; a breaking change is a
  minor bump and is recorded here with its migration.
- **Closed exports map.** Only the specifiers in §1 are public. `@agentix-e/cortex-storage`'s root
  stays empty; `@agentix-e/cortex-core` does not re-export `cortex-storage` or `cortex-ai`. Do not
  depend on a file path under `dist/` or on a non-exported symbol.
- **Additive fields.** A returned record (`KnowledgeCard`, `AdmittedFact`, `Admission`,
  `ErasureRecord`, `ReleaseRecord`, `CompiledOntology`, `Shape`, `Quad`) may gain optional fields
  in a patch release. Consumers must ignore fields they do not know and must not construct these
  records for Cortex to consume (Cortex normalises its own inputs from its own functions).
- **Closed string unions.** `CardState`, `ErasureReason` and `TriageScope` may grow additively;
  handle an unknown value with a safe default (`private`/no publish) rather than asserting it
  never happens. `checkDl` codes are closed and a new one is additive.
- **Defaults.** No option default changes the behaviour of a configuration that named nothing; a
  changed default is treated as a new configuration (USER-MANUAL §13).
- **Deprecation.** A documented name is deprecated in this page for at least one minor release
  before removal.

## 14. Where these claims are pinned

| Claim | Code | Tests |
| --- | --- | --- |
| Rule ids, policies, `retention: 'never'`, fail-closed ordering | `triage/rules.ts` | `triage-rules.test.ts` |
| Admission arms, revise, stale, promote, release, refusal ordering | `triage/writer.ts`, `triage/release.ts` | `writer.test.ts`, `release.test.ts` |
| Card states, transitions, ordering, export | `triage/card.ts` | `card.test.ts`, `claims.test.ts` |
| Erasure order, tombstone fields, burned ids, counts | `triage/card.ts`, `triage/erasure.ts` | `erasure.test.ts` |
| Prefix routing, `scopeOf`, `queryAcross`, transaction refusal | `federation/federated-storage.ts` | `federation.test.ts` |
| Ontology compile, exports, `checkDl` codes, projection agreement | `ontology/projection.ts`, `ontology/kernel/kernel.ts` | `ontology-projection.test.ts`, `ontology-kernel-kernel.test.ts` |
| Published examples compile | this page | `pnpm manual:check` (`tools/manual-examples.mjs`) |
| Conformance vectors equal measured behaviour | `card-vault-vectors.json` | `node tools/card-vault-vectors.mjs`, `tools/__tests__/test_card_vault_vectors.py` |
