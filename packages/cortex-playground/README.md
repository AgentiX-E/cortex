# @agentix-e/cortex-playground

The portal over `cortex-io` and the kernel: a closed component catalogue, the capability map,
idempotent human approvals, the AG-UI run surface that carries an approval pause and its resume,
memory cards whose two replicas merge deterministically, a browser card vault that persists one
replica to an asynchronous key-value backend, an extractive knowledge question over the passages a
person extracted (with document-version filtering), an ontology reasoning view (subclass closure, property inheritance, equivalent classes,
disjoint contradictions and open-model warnings), SKOS vocabulary, SHACL shape, R2RML mapping, OKF concept, RIF rule, SWRL rule, Common Logic, XTM topic map, BioPAX pathway, RuleML rule, Wikitext page and DSN descriptor inspection views, server-side SVG drawings (a SKOS concept tree, an XTM topic map and a SHACL validation report), a two-file SHACL validation page, a memory consolidation workbench (one access batch or a multi-step schedule with a survivor curve), a universal chunk inspector, a batch upload page, a batch convert page and a batch validation page, a stored ZIP archive download for a batch conversion, an optional HTTP Basic gate with scoped credentials (including a separate `decide` scope for human decisions), tenant marking and rate limits (with a host-injected limiter port), an upload-to-export conversion route,
and — on the `./node` subpath — a file backed approval queue and card store plus an HTTP/SSE server
that serves the capability map, upload readings, the memory-card replica, knowledge questions,
ontology reasoning, SKOS vocabulary, SHACL shape, R2RML mapping, OKF concept, RIF rule, SWRL rule, Common Logic, XTM topic map, BioPAX pathway, RuleML rule, Wikitext and DSN readings, the SHACL validation report, the chunk reading, upload conversion
and the two approval routes.

Cortex reads an extraction as evidence, judges it in pure kernel functions and seals the result in a
certificate. This package is the human-facing side of that pipeline. It does not judge anything: it
validates what a generated view is allowed to draw, copies each capability ledger row into one
tile, records a human approval exactly once, and folds a run's AG-UI events into the state a
client may trust.

## What it does not do

It does not choose components, compute scores or decide approvals. The portal never certifies, never
recomputes a ledger verdict and never hides a refused input behind a silent fallback: an unknown
component kind, an undeclared prop, markup characters in a text prop, an approval replayed under a
different payload and a card replica whose forgotten tombstone still carries text are all refused by
name.

## Install and use

```bash
pnpm add @agentix-e/cortex-playground @agentix-e/cortex-core
```

```ts
import {
  EMPTY_APPROVAL_STATE,
  applyApproval,
  capabilityTiles,
  renderComponent,
  signApproval,
} from '@agentix-e/cortex-playground';

const tiles = capabilityTiles([
  {
    index: 1,
    capability: 'write value gate',
    claim: 'product',
    state: '**product**',
    d1: '✓',
    d2: '✓',
    d3: 'declared: reads the memory own admitted facts',
    d4: '✓',
    callers: '`packages/cortex-memory/src/admission.ts`',
    site: '`packages/cortex-core/src/value/value.ts`',
  },
]);

const rendered = renderComponent({
  kind: 'panel',
  props: { title: 'Cortex capability map' },
  children: tiles.map((tile) => ({
    kind: 'badge',
    props: { text: `${tile.id} ${tile.label}`, tone: tile.state },
  })),
});

const token = signApproval(
  {
    id: 'approval-1',
    changeSetHash: 'a'.repeat(64),
    actor: 'reviewer@example.com',
    at: '2026-12-26T10:00:00Z',
    reason: 'reviewed the certificate bindings',
    decision: 'approve',
  },
  'host-held-key',
);
const first = applyApproval(EMPTY_APPROVAL_STATE, token, 'host-held-key');
const replay = applyApproval(first.ok ? first.state : EMPTY_APPROVAL_STATE, token, 'host-held-key');
void rendered;
void replay;
```

## The component catalogue

| kind     | props (all required)                                            | children |
| -------- | --------------------------------------------------------------- | -------- |
| `panel`  | `title: string`                                                 | many     |
| `metric` | `label: string`, `value: string`                                | none     |
| `badge`  | `text: string`, `tone: product \| instrument \| blocked \| gap` | none     |
| `action` | `id: string`, `label: string`, `enabled: boolean`               | none     |

`validateComponent` collects every refusal in one verdict; `renderComponent` returns those refusals
and no HTML when the tree fails, and otherwise emits script-free HTML with every interpolation
escaped. Nodes may not nest deeper than four levels and a tree may not carry more than 64 nodes.

## The capability map and the approval queue

`capabilityTile` copies one `docs/PRODUCT-CAPABILITY-LEDGER.md` row into one tile: `id` is
`cap-<index>`, `label` is the row's capability, `state`/`gated` come from the state cell, `checks`
are the four tick cells and `site` is the row's site. `capabilityMapComponent` turns tiles into the
`panel` + `badge` tree, so the rendered HTML and the ledger row are the same fact.
`renderPortalPage` prints a standalone page with a denying Content Security Policy and no script;
its `<nav class="pg-export">` lists one `/api/export?format=<fmt>` link per graph-input export
format from `exportMetadata()`.

`signApproval` seals an `approval`-tagged payload with `signEvidence` (HMAC-SHA256 over canonical
JSON); `verifyApprovalToken` checks shape, kind and signature with named problems; `applyApproval`
returns a new frozen state and treats an identical re-application as `replay: true` with the same
state object, while a second payload under an already-recorded id is refused as `conflict`.

## The AG-UI run surface

A pause for a human is an AG-UI run that ends with an interrupt, followed by a new run whose
`resume` array answers every open interrupt. `pauseForApproval` emits the first half (start,
`STATE_SNAPSHOT`, then `RUN_FINISHED` with the interrupt); `foldRun` checks event order and applies
`STATE_DELTA` as an atomic RFC 6902 patch; `validateResume` enforces the resume contract (same
thread, linked ids, every open interrupt covered, `{ approved: boolean }` payload, expiry).
A resolved payload may also carry an optional `amendment` (`{ answer?, citations? }`, the
approve-with-edits shape `APPROVAL_RESPONSE_SCHEMA` names beside `approved`); `readAmendment`
refuses a non-object, an unexpected field, an empty amendment, a blank answer, a non-array
citations list and a blank citation as `bad-amendment`, and a denial that carries an amendment
is the same `bad-amendment` (`a denial cannot carry an amendment`). `resumeAmendment(entry)`
reads the edit (`ResumeAmendment`) back off a resolved entry for the caller that writes the decision.

```ts
import {
  foldRun,
  interruptsOf,
  pauseForApproval,
  resumeDecision,
  validateResume,
} from '@agentix-e/cortex-playground';

const paused = foldRun(
  pauseForApproval({
    threadId: 'thread-1',
    runId: 'run-1',
    state: { approvals: [] },
    prompt: { id: 'approval-1', changeSetHash: 'a'.repeat(64), reason: 'merge the rule change' },
  }),
);
const pending = interruptsOf(paused);
const answer = validateResume(
  {
    threadId: 'thread-1',
    resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: true } }],
  },
  { threadId: 'thread-1', interrupts: pending },
  '2026-12-26T12:00:00Z',
);
const decision = answer.ok ? resumeDecision(answer.entries[0]!) : undefined;
void decision;
```

`resumeDecision` maps a resolved answer to `approve`/`deny` and a cancelled one to `undefined`; the
caller that holds the key then seals the approval token with `signApproval` and applies it with
`applyApproval`. The protocol layer never holds a signing key and never sends events. The
resumed decision route (`POST /api/approvals/:id/decisions`) runs `validateResume` against the
pending ask before it records anything, so an amendment is refused at the protocol layer with the
same `bad-amendment` detail the proposal book reports for its own edits.

## Upload readings and the portal app

`readUpload(fileName, bytes)` hands a file's bytes to `cortex-io`'s `ingest` over the built-in
decoders and returns a flat reading: the format id and version, the source hash, chunk and anchor
counts, chunk kinds, a table summary by column kind and every refusal. Chunk text is never put in a
reading's component view — a tree names counts, built-in format ids and closed-vocabulary reasons
only, so an uploaded file cannot turn its content into markup. `readUpload` throws for a blank file
name or a non-`Uint8Array` body and returns a rejected reading for anything a decoder refuses.

`uploadComponent(reading)` is the closed-catalogue tree of that reading, and `renderUploadPage`
prints it as a standalone page with the same denying Content Security Policy as the capability map.

```ts
import { uploadComponent, validateComponent } from '@agentix-e/cortex-playground';

const view = uploadComponent({
  ok: false,
  fileName: 'empty.md',
  refusals: [{ reason: 'empty', detail: 'empty.md has no bytes' }],
});
const verdict = validateComponent(view);
void view;
void verdict;
```

## The durable queue and the Node server

`emptyQueue`, `enqueueApproval`, `resolveApproval`, `parseQueue` and `serialiseQueue` are pure
transitions over a frozen `ApprovalQueue`: entries in admission order beside the applied
`ApprovalState`, with `enqueueApproval` refusing a missing field, a hash that is not 64 lowercase
hex, an unparseable `expiresAt` or a duplicate interrupt id. `resolveApproval` seals the decision
through `signApproval`, applies it through `applyApproval`, resolves the entry and returns
`replay: true` with the same queue object when the same decision is repeated; the opposite decision
is a `decision-conflict`. `parseQueue` names the first violation by entry or record index rather
than reading a damaged file as an empty queue.

The `./node` subpath adds `openQueueFile(path)` — a missing file is the empty queue, a write goes
through `<file>.tmp` plus a rename — and the HTTP server. `createPlaygroundHandler(options)` returns
the request handler; `startPlaygroundServer(options)` listens (port 0 by default) and returns
`{ url, port, close }`. Routes: `GET /` capability-map page, `GET /api/capabilities` tiles,
`GET /api/formats` built-in input-format capability rows, `POST /api/upload?name=FILE` reading,
`GET /api/approvals` entries, `POST /api/approvals` pause run streamed as AG-UI SSE,
`POST /api/approvals/:id/decisions` resumed run streamed after `validateResume` and
`resolveApproval`, `POST /api/convert?name=` converts an uploaded file to an export format,
`GET /api/export` renders the capability map as an exported document, and the no-script studio
page `GET /studio` takes multipart `POST /upload` / `POST /convert` and lists the 42 built-in
input formats; `GET`/`POST /vocabulary` and `GET`/`POST /shapes` serve the SKOS vocabulary and
SHACL shape pages (form and multipart result), and `POST /api/vocabulary?name=` /
`POST /api/shapes?name=` answer `{vocabulary}` / `{shapes}` from raw bytes;
`GET`/`POST /r2rml` serve the R2RML mapping page (form and multipart result, optionally lifting
uploaded CSV tables to triples) and `POST /api/r2rml?name=` answers `{r2rml}`; `GET`/`POST /okf`
serve the OKF concept page (form and multipart result) and `POST /api/okf?name=` answers `{okf}`; `GET`/`POST /rif`
serve the RIF rules page (form and multipart result) and `POST /api/rif?name=` answers `{rif}`; `GET`/`POST /swrl`
serve the SWRL rules page (form and multipart result) and `POST /api/swrl?name=` answers `{swrl}`; `GET`/`POST /xtm` serve the XTM topic map page (form and multipart result) and `POST /api/xtm?name=` answers `{xtm}`; `GET`/`POST /clif` serve the Common Logic page (form and multipart result) and `POST /api/clif?name=` answers `{clif}`; `GET`/`POST /biopax` serve the BioPAX pathway page (form and multipart result) and `POST /api/biopax?name=` answers `{biopax}`; `GET`/`POST /ruleml` serve the RuleML rules page (form and multipart result) and `POST /api/ruleml?name=` answers `{ruleml}`; `GET`/`POST /wikitext` serve the Wikitext page (form and multipart result) and `POST /api/wikitext?name=` answers `{wikitext}`; `GET`/`POST /dsn` serve the DSN descriptor page (form and multipart result) and `POST /api/dsn?name=` answers `{dsn}`; `GET`/`POST /validate` serve the SHACL validation form (multipart `shapes` and `data` fields) and the rendered validation report, and `POST /api/validate` answers `{validation}` from the same two-file multipart body; `GET`/`POST /chunks` serve the chunk inspector (form and multipart result) and `POST /api/chunks?name=` answers `{reading}`; `GET`/`POST /consolidate` serve the memory consolidation workbench (form and multipart snapshot or schedule result; an upload declaring `steps` runs a schedule) and `POST /api/consolidate?name=` answers `{consolidation}` for a snapshot or `{schedule}` for a schedule (a `format=json` form field answers the reading as a `consolidate.json` or `consolidate-schedule.json` attachment); `GET`/`POST /batch` serve the batch upload page (form and multipart result over one or more `file` parts) and `POST /api/batch` answers `{batch}`; `GET`/`POST /batch-convert` serve the batch convert page (multipart `file` parts plus `format` and optional `variant`, plus an optional `archive=zip` field or query flag that answers one stored ZIP archive download instead of the page) and `POST /api/batch-convert` answers `{batchConvert}` (or the archive when `archive=zip` is asked); `GET`/`POST /batch-validate` serve the batch validation page (multipart `shapes` and one or more `data` parts, plus the optional `format` field described in Batch validation) and `POST /api/batch-validate` answers `{batchValidation}`; a `format=json` form field on `POST /validate` answers the report as a JSON attachment (`validation-report.json`) instead of the page. When `auth` is passed to `createPlaygroundHandler` or `startPlaygroundServer`, every route answers 401 with a `WWW-Authenticate: Basic` challenge until a configured credential is presented; a credential may carry `scopes` (`read` for `GET`/`HEAD`, `decide` for the decision routes, `write` for every other method) and a `tenant`, and a missing scope answers 403. When `limits` is passed, each caller (the credential's user, or the anonymous bucket) is admitted `requests` times per `windowMs` and then answered 429 with `Retry-After`; a host-injected `limiter` replaces that per-process limiter. A non-loopback host without `auth` is refused at start. The root
entry stays portable: it reaches no `node:` builtin.

```ts
import { emptyQueue, enqueueApproval, resolveApproval } from '@agentix-e/cortex-playground';
import { openQueueFile, startPlaygroundServer } from '@agentix-e/cortex-playground/node';

const asked = enqueueApproval(emptyQueue(), {
  interruptId: 'approval-1',
  threadId: 'thread-1',
  runId: 'run-1',
  changeSetHash: 'a'.repeat(64),
  reason: 'merge the rule change',
  openedAt: '2026-12-26T00:00:00Z',
});
if (asked.ok) {
  const resolved = resolveApproval(
    asked.queue,
    {
      interruptId: 'approval-1',
      decision: 'approve',
      actor: 'reviewer@example.com',
      reason: 'checked the change set',
      at: '2026-12-26T01:00:00Z',
    },
    'host-held-key',
  );
  void resolved;
}
const store = openQueueFile('/tmp/cortex-playground-queue.json');
const server = await startPlaygroundServer({ tiles: [], approvalKey: 'host-held-key', store });
await server.close();
```

`capabilityGraph(tiles)` projects the capability tiles into a graph (one typed, labelled node per
capability with its state, gate and dimension values); `GET /api/export` serves that graph through
`@agentix-e/cortex-io` with `?format=` or `Accept` content negotiation (RFC 9110, including the
SKOS/SHACL `profile` parameter) and `?variant=` selection — a `graph` format such as `turtle`,
`ntriples`, `rdfxml`, `jsonld`, `trig`, `nquads`, `owl-functional`, `owl-xml` or `manchester`.
An unknown format, a non-graph format, an unknown variant or an unacceptable `Accept` answers a
named 400/406 problem instead of a partial document:

```ts
import { capabilityGraph } from '@agentix-e/cortex-playground/node';
import type { CapabilityTile } from '@agentix-e/cortex-playground';

const tiles: readonly CapabilityTile[] = [];
const graph = capabilityGraph(tiles);
console.log(graph.quads.length);
```

### Upload-to-export conversion

`convertUpload(fileName, bytes)` runs an uploaded file through the same `ingest` the upload reading
uses, then `toExportInput(chunks)` maps the decoded chunks onto the `cortex-io` export input: row
chunks with cells become a `TableInput` (columns in first-seen order); symbol chunks carrying
`subject`, `predicate` and `object` labels become a `GraphInput`, rebuilding blank nodes,
typed/tagged literals, RDF 1.2 directional language tags (`objectDirection` with the
`rdf:dirLangString` datatype) and triple terms (`objectKind: "triple"` with the `objectTriple` JSON
label, nested triple terms included) as core `Term`s and keeping a `graph` label as a named graph;
any other mix is refused with `not-representable`. `POST /api/convert?name=` applies that conversion and
negotiates the output from `?format=` or the `Accept` header, answering the exported artifact with
`content-type`, `content-disposition: inline; filename="converted.<ext>"`,
`x-cortex-export-format`, `x-cortex-export-variant` and `x-cortex-export-source`. A bad name,
unknown format, input-kind mismatch or wrong variant is a named 400, a refused upload 422, an
unmatchable `Accept` 406; a missing `Accept` header is treated as `*/*`.

`GET /studio` serves the upload and convert conversions without script under a strict CSP
(`default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'`): two
multipart forms, one for `/upload` and one for `/convert` whose format `<select>` comes from
`exportMetadata()` plus an `auto` first option, and a no-script list of the 42 built-in input
formats from `createBuiltinRegistry().capabilities()`. `GET /api/formats` returns those same
capability rows as JSON (`formatId`, `version`, `capabilities`, detector/connector/binding flags)
so a host discovers the extraction surface without scraping HTML. `POST /upload` and
`POST /convert` read multipart bodies through `parseMultipart` with named 400 refusals; a refused
conversion answers a 422 HTML error page with an escaped detail and a link back to `/studio`.

`node tools/playground-server.mjs [--port N] [--queue FILE] [--js-library URL=PATH]` starts the same server over the
committed capability ledger: it prints the listening URL, reads `CORTEX_APPROVAL_KEY` (falling back
to a demo key named in the banner), stores the queue at `.cortex-playground/queue.json` unless
`--queue` is given, and closes on SIGINT/SIGTERM. The CLI binds the reference SHACL-JS runtime by
default (`js port: reference runtime (N library scripts)` in the banner); `--js-library URL=PATH`
(repeatable) registers one script under the exact `sh:jsLibraryURL` literal of a shapes graph, and
unregistered URLs are refused (`no script is registered for <url>`). A bad entry, a URL registered
twice or an unreadable file exits 2 with a named reason.

`node tools/playground-app.mjs [--out FILE]` builds the interactive single-file app: the capability
map drawn from the ledger, an upload card that runs the decoders in the tab, and an approval card
that pauses, resumes and records a decision once. The script is the package's own compiled modules
bundled for the browser and pinned in the Content Security Policy by its SHA-256 digest, so the page
runs exactly that bundle: no inline handler, no external origin and no network permission.

## Memory cards and the dual-store sync

A memory card is one remembered note — text, tags, timestamps — carried by a replica. Editing or
forgetting bumps a Lamport stamp and records it in the card's `seen` version vector. `mergeCardReplicas`
converges two replicas: one side's vector dominating the other's means its card wins, identical
content joins both vectors, and truly concurrent edits are reported as a conflict with a
deterministic resolution. A concurrent tombstone always beats an edit (remove-wins), and forgetting
scrubs the text and tags so a removal can travel without the forgotten words.

```ts
import {
  emptyCardReplica,
  forgetCard,
  mergeCardReplicas,
  putCard,
  renderCardsPage,
} from '@agentix-e/cortex-playground';

let browser = emptyCardReplica('browser');
const written = putCard(
  browser,
  { id: 'card-1', text: 'Prefers dark mode', tags: ['preference'] },
  '2026-12-27T00:00:00Z',
);
if (written.ok) browser = written.replica;

const merged = mergeCardReplicas(emptyCardReplica('server'), browser);
const server = merged.local; // merged.local and merged.remote hold the same cards

const forgotten = forgetCard(browser, 'card-1', '2026-12-27T01:00:00Z');
if (forgotten.ok) browser = forgotten.replica;

void renderCardsPage(server);
void mergeCardReplicas(server, browser);
```

Over HTTP the card routes are `GET /cards` (escaped workspace page), `POST /cards` (workspace
forms), `POST /cards/merge` (merge preview), `GET /api/cards`, `POST /api/cards`,
`POST /api/cards/forget` and `POST /api/cards/sync`; the sync route takes the browser's replica
snapshot, merges it into the server's persisted replica (`openCardFile` in the `./node` subpath) and
answers both converged snapshots with the report of applied ids and conflicts. Without a card store
the routes do not exist and answer 404.

### Card workspace page

`GET /cards` is the script-free card workspace: the summary panel, the outcome of the last action,
a write form (`action=write`, `id`, `text`, `tags`; tags split on commas and whitespace), the card
list with one forget form per live card (`action=forget`, hidden `id`), and a merge-preview upload
form. `POST /cards` reads the multipart form with trimmed UTF-8 fields and refuses by name: a
non-multipart body, an `action` other than `write` or `forget` (400) and any card problem from
`putCard`/`forgetCard` (422, page re-rendered with the named `problems` list). A successful write
answers 200 with `Saved card "<id>".`; a successful forget answers `Forgot card "<id>".` or, for a
replay, `Card "<id>" was already forgotten.`. `renderCardsPage(replica, outcome?)` is the page
renderer (`CardWorkspaceOutcome` is the notice or problems union); ids, texts and tags are escaped
outside the component tree, so a card whose note holds `<` still prints.

### Merge preview

`POST /cards/merge` takes a multipart `file` upload of one replica JSON, parses it through
`parseCardReplicaText`, refuses a malformed replica and a replica naming this server's own replica id
(422 workspace page with the named detail), and otherwise answers `renderCardMergePage(merge,
fileName)` — the report panel (`cardMergeComponent`: applied to local, applied to remote, in sync,
conflicts), the three id lists, every conflict with its resolution, winner stamp and both sides
(escaped; a tombstone prints "forgotten"), and the converged cards. The preview writes nothing: the
page says so and points a browser vault at `POST /api/cards/sync`.

### Browser card vault

`openCardVault({ backend, replica, now?, table? })` binds one card replica to an asynchronous
key-value port (`get<T>(table, key)` and `put(table, key, value)`, which a `cortex-storage`
`Storage` satisfies) as one canonical text row — `playground` / `cards:<replica>` by default, value
the exact `serialiseCardReplica` text. A missing row reads as an empty replica; a row that is not
text, does not parse, or carries another replica's name is refused by name rather than adopted.
`put`, `forget` and `sync` run on a per-vault promise chain, so concurrent read-modify-write calls
from one page cannot lose a card, a failed call settles without stalling the chain, a queued read
sees earlier writes and a refused or replayed call writes nothing. A second tab has its own page
queue, so pass `lock: webLockPort(navigator.locks)` to wrap every operation in the exclusive Web
Lock named after the row (`cortex-card-vault:<table>:<replica>`); the Web Locks API releases the
lock when the task settles and queues the other tab, so it reads the first tab's write instead of
overwriting it. `webLockPort` accepts any manager with an exclusive `request(name, options,
callback)` and refuses anything else by name:

```ts
import { openCardVault, type CardVaultBackend } from '@agentix-e/cortex-playground';

const rows = new Map<string, string>();
const backend: CardVaultBackend = {
  get: async <T>(table: string, key: string) => rows.get(`${table}:${key}`) as T | undefined,
  put: async (table, key, value) => {
    rows.set(`${table}:${key}`, String(value));
  },
};
const vault = openCardVault({ backend, replica: 'browser', now: () => '2026-12-26T12:00:00Z' });
const created = await vault.put({ id: 'card-1', text: 'Prefers dark mode', tags: ['preference'] });
const stored = await vault.read();
const converged = await vault.sync({ version: 1, replica: 'server', cards: [] });
void created;
void stored;
void converged;
```

```ts
import { openCardVault, webLockPort, type CardVaultBackend } from '@agentix-e/cortex-playground';

declare const backend: CardVaultBackend;
declare const lockManager: unknown;

const locked = openCardVault({
  backend,
  replica: 'browser',
  now: () => '2026-12-26T12:00:00Z',
  lock: webLockPort(lockManager), // webLockPort(navigator.locks) in a page
});
const storedLocked = await locked.read();
void storedLocked;
```

### Browser sync client

`syncCardVault(vault, transport)` is the browser half of the exchange: it reads the local replica
from the vault, sends it through the transport, checks the answer with `parseCardSyncAnswer` (an
object with a `server` and a `client` card replica, the client naming this vault, the server naming
a distinct replica — each violation is a named error) and merges the answered **server** replica
back through the vault's queued `sync`, so a local edit made while the request is in flight
survives. `cardSyncTransport(fetcher, url = '/api/cards/sync')` builds a transport over anything
`fetch`-shaped that POSTs the replica as JSON, names a non-2xx answer as
`card sync answered HTTP <status>: <message>` (the body's `error` string when it has one) and
refuses a 2xx body that is not JSON.

```ts
import { cardSyncTransport, openCardVault, syncCardVault } from '@agentix-e/cortex-playground';

declare const backend: Parameters<typeof openCardVault>[0]['backend'];

const vault = openCardVault({ backend, replica: 'browser' });
const synced = await syncCardVault(vault, cardSyncTransport(fetch));
const cards = synced.replica.cards.length;
const conflicts = synced.report.conflicts.length;
void cards;
void conflicts;
```

`pnpm --filter @agentix-e/cortex-playground test:browser` drives the built module in real Chromium
over one IndexedDB profile: a written card and a scrubbed tombstone survive a restart, the replica
syncs with the server's card store over HTTP and the `/cards` page renders both; then two tabs of
the page in one browser write concurrently over a `BroadcastChannel` barrier — without a lock one
of the two writes is lost, with `webLockPort(navigator.locks)` both survive, and a locked forget
racing a locked put keeps the tombstone and the new card. The checked report is
`test/browser/cards-run.json` (22 checks, `serialised: true`).

### Live dual-store page

`node tools/playground-live.mjs --out portal-live.html` builds the human-facing page for the same
protocol: a form to add a card (id, text, tags), the card list with one Forget button per live
card, an "Import file" form that decodes any file the built decoders read inside the browser
(`File.arrayBuffer()` → `readChunks(fileName, bytes)` → `chunkCards(reading)` → one `vault.put`
per card), a "Sync with server" button that runs `syncCardVault(vault, cardSyncTransport(fetch,
'/api/cards/sync'))` a status/report line, and an "Ask the memory" form that runs the built
`askKnowledge` over the live cards the page holds and prints the answer with the card ids it cites
(a forgotten card is filtered out before the question is answered, so it is neither read nor
cited). An import writes at most 200 cards; every chunk becomes a card whose id is
`chunk-<first 8 alphanumeric characters of the sourceHash>-<1-based chunk position>`, whose text
is the trimmed chunk text and whose tags are `extracted`, the format id and the chunk kind (blank
chunk text is skipped, and the status line reports `imported N of M chunks` plus any skipped or
limited counts; a refused reading reports `refused: <reasons>` and writes no card). The file bytes
never leave the browser: only the page's own origin is reachable (`connect-src 'self'`). The page
is a single file whose inlined script is
the package's own compiled modules bundled by esbuild and pinned by SHA-256 in the Content
Security Policy, so the page can only talk to
the origin that served it. Cards live in the browser's IndexedDB tier (`openBrowserStorage({ tiers:
['idb'] })`) behind `openCardVault` with `webLockPort(navigator.locks)`, and the server merges
through its `/api/cards/sync` route, so a second tab and a restart both keep the converged set.

Serve it from the playground server's origin with `node tools/playground-server.mjs --live
portal-live.html` (the page answers at `GET /live`) and open the printed URL followed by `/live`.
The second half of `test:browser` — `test/browser/live-probe.mjs` — builds the page with that tool,
serves it beside `createPlaygroundHandler`, drives the real controls in Chromium across two
browser launches, and checks that an added card stays local until Sync, that the vault survives the
restart, that the local card answers a question and is cited, that importing a file writes the
expected chunk cards with no server round trip, that asking about an imported card cites it and
that Sync brings both replicas to the same imported cards, that a card written on the server
arrives on the next Sync and answers the next question first, that forgetting scrubs the text on
both sides and stops the card from being cited, and that the browser and server end with the same
cards. Its checked report is `test/browser/live-run.json` (14 checks, `persistsAcrossRestart: true`,
`converged: true`).

## Knowledge questions

`askKnowledge(question, passages)` answers a question from passages that were already extracted: it
drops stop words and one-character tokens, ranks passages by how often the question's terms occur
in them (ties keep passage order), cites the top three ids and returns the sentence of the best
passage that carries the most term occurrences. The answer is always a substring of a cited
passage — there is no model call — so the same question over the same passages always returns the
same answer. `qaComponent` is the closed summary of an answer (term, hit and citation counts plus
an outcome badge) and `renderQaPage` prints the question, the answer, the citation list and the
hits escaped outside the tree; when the passages are passed as a third argument it also draws an
`Evidence` panel: the cited passage's text with the answer sentence cut out of it and wrapped in a
`<mark class="pg-evidence-mark">`, each piece escaped on its own, omitted when there is no answer,
no passage list, no passage under the first citation or the sentence is not found in that passage;
when a corpus was decoded it also draws the corpus reading (format, chunks, anchors, refusals)
above the question; `POST /api/qa` takes `{question, passages}` and
answers `{answer}`. The portal routes are `GET /qa` (the no-script form: a `question` box, a
`passages` box, an optional text `file`, an optional `corpus` file in any format the built-in
registry decodes, a `version` box and a `corpus_version` box) and `POST /qa` (multipart answer
page). One passage per line: a line that starts with `id: ` (letters, digits, dash or underscore)
names its passage, a line that starts with `id@version: ` also tags it with a document version,
a line that starts with `@version: ` in the passage file tags that line with the version, other
non-blank pasted lines are numbered `pasted-N` by line position and non-blank file lines are
numbered `file-N`. A corpus is decoded with `readChunks` over the same registry the chunk
inspector uses and every non-blank chunk becomes one passage with the trimmed chunk text and the
id `chunk:<chunk id>`, so the answer cites the exact decoded unit (a Markdown section, a CSV row,
a Turtle triple); a `corpus_version` stamps every chunk passage with that version. Pasted
passages come first, then the passage file, then the corpus chunks, so a tied score keeps the
earlier passage.

A passage may carry an optional `version` string (a document version such as `v2` or `r1`).
`filterPassagesByVersion(passages, version)` keeps only the passages whose version equals the
trimmed request (a passage with no version never matches — the portal does not cite a source
whose version is unknown) and returns the kept list plus a `QaVersionFilter` of
`{version, offered, kept}`. It throws on a blank or non-string version and on a passage the
checker refuses. The filter runs upstream of `askKnowledge`, once, so the answer and its
evidence panel read the same kept list. `GET /qa` and `POST /qa` read the optional `version`
box (and `corpus_version` for corpus chunks); when it is present the answer page prints a
`Version filter:` line (`N of M passages kept`) before the question and shows `No passage
carries version …` when nothing survives, in place of the `no-passages` wording. `POST /api/qa`
accepts an optional `version` on the body and answers `{answer, filter}` when it is set (the
shape stays `{answer}` without it); `POST /api/ask` filters the offered passages before the
proposer reads them, so a filtered-out passage is neither cited nor read. A blank `version` in
either JSON body and a passage `version` that is not a non-blank string are 400s naming the
field. A blank question and a corpus the registry refuses are 400s naming the field or the
refusals, a repeated `file` or `corpus` part is 400, an empty passage source is the page's
`no-passages` outcome, and the studio navigation links to `/qa`:

```ts
import { askKnowledge, renderQaPage } from '@agentix-e/cortex-playground';

const answer = askKnowledge('cache eviction', [
  { id: 'note-1', text: 'Cache eviction removes the oldest note. It runs nightly.' },
  { id: 'note-2', text: 'Deployment steps for the service.' },
]);
const outcome = answer.outcome; // 'answered'
void renderQaPage(answer);
```

## Ontology reasoning

`reasonOntology(document)` reads a declared ontology — classes with optional `subClassOf`,
`equivalentClass` and `disjointWith`, properties with `kind`, `domain`, `range` and optional
`subPropertyOf` — and returns each class's transitive `ancestors` (never itself or its equivalent
group, cycles reported in `cyclic`), the `inherited` properties, the `equivalents` group members,
the `contradictions` (a class whose closure holds both ends of a `disjointWith` pair), the `links`
total and the `undeclared` class names referenced by `subClassOf`, `equivalentClass`,
`disjointWith`, `domain` or an object `range`. Equivalent classes are merged into one group for
every calculation (a merge is not a cycle; the cycle predicate runs on the quotient graph of
groups); `subPropertyOf` narrows the domain licence, because using a sub-property entails using
every super-property, so a class inherits a property only when the property's own domain and every
declared super-property domain hold for that class; the transitive super-property chain is reported
as `superProperties`. All lists are sorted by code point, so the result does not depend on input
order, and malformed documents throw a named error. An optional `expressions` array adds OWL class expressions: each entry is
`{ id, kind: 'intersection' | 'union' | 'complement', of, subClassOf?, equivalentClass? }`. The
reasoner closes `subClassOf` over the named groups and the expressions (an intersection is below
every operand, every operand below a union, and an intersection above every class that reaches all
its operands; a union above every class that is above all its operands), reads a complement through
disjointness (`X ⊑ ¬A` makes `X` disjoint with `A`, and a complement of an expression is carried only
for its definition), and renders each class's `definitions` from the expressions it is equivalent
to, recursively and with sorted operands (`(A ⊓ B)`, `(A ⊔ B)`, `¬A`). Expression ids are structural
(`expr:intersection(A, B)`, sorted operands), so two uploads that state the same expression with
different blank-node labels produce the same document; an expression id may not equal a class id,
`disjointWith` may not name an expression, and a union or intersection operand naming no declared
class is reported in `undeclared`.

An optional `individuals` array — each `{ id, types?, facts? }` with `facts` a list of
`{ property, object }` over declared object properties and declared individuals — and an optional
`chain` on an object property (an ordered list of at least two declared object properties) extend
the reading to named individuals and property chains with a declared OWL 2 RL subset: an assertion
`(x, p, y)` types `x` with every class implied by `p`'s domain and `y` with every class implied by
`p`'s range (`prp-dom`, `prp-rng`, where `implied` is the term's subsumption closure including
class expressions), entails every super-property of `p` (`prp-spo1`), and a chain `[p₁ … pₙ]`
derives `(x, p, z)` from `x -p₁-> … -pₙ-> z` (`prp-spo2`); both close to a fixpoint. Each
individual carries the closure of its types (`types`) and its facts (`facts`, sorted by property
then object) plus the members the rules added (`inferredTypes`, `inferredFacts`), so a reader can
tell asserted from derived. A `chain` keeps its stated order because composition is ordered, and an
individual holding both ends of a `disjointWith` pair is reported in `individualContradictions`.
Chains shorter than two members, chains on datatype properties, chain members that are not declared
object properties, individual ids that collide with a class or property id, types naming an
expression, facts on a non-object property and facts naming an undeclared individual are named
errors; a type naming an undeclared class is reported in `undeclared`.

An individual may also carry `sameAs` and `differentFrom` lists of declared individual ids.
`sameAs` merges its individuals into one group (transitively, rooted at the smallest id): every
member of the group carries the group's types and facts (`eq-rep-s`, `eq-rep-o`) and the other
members appear in its `sameAs` list; `differentFrom` is symmetric and is carried across the
groups, so each individual's `differentFrom` names the members of the groups it was stated
against. A `differentFrom` pair whose two individuals fall in one `sameAs` group — including an
individual stated different from itself — is reported in `equalityClashes` rather than refused
(`eq-diff1`). `sameAs` or `differentFrom` entries that name no declared individual are named
errors.

Equality is also derived from three property rules: an object property with `functional: true`
reads `prp-fp` (two values of one subject are the same individual), one with
`inverseFunctional: true` reads `prp-ifp` (two subjects with one value are the same individual),
and a class `hasKey` list of declared object property ids reads `prp-key` (two members of the
class that share every key value are the same individual; a member without a value for a key
property is skipped). Every derived equality merges the same `sameAs` groups and the groups, the
fact store and the type closures are rebuilt until a round derives no new equality, so a merge
that completes a chain, a key or another rule reaches its own conclusion. Each merged pair is
reported in `inferredEqualities` as `{ rule, via, individuals }` — the rule, the property or
class it fired on, and the pair sorted by code point — sorted by rule, source and pair; a derived
equality that puts two stated-different individuals in one group is reported in `equalityClashes`.
A non-boolean `functional` or `inverseFunctional` flag, either flag on a datatype property and a
`hasKey` member that names no declared object property are named errors.

Two property links make the object property graph symmetric or exclusive. An object property with
`inverseOf` (a list of declared object property ids) reads `prp-inv1` and `prp-inv2`: an
assertion `(x, p, y)` entails `(y, q, x)` for every inverse `q`, the link is symmetric (both ends
list each other), and the reverse facts join the same fixpoint as super-properties and chains, so
they also feed chains, super-properties and domain/range types; a self-inverse property reverses
its own assertions. An object property with `disjointWith` reads `prp-pdw`: an assertion
`(x, p, y)` and an assertion `(x, q, y)` for two disjoint properties — including a property
disjoint with itself — is reported in `propertyClashes` as `{ properties, individuals }` with the
properties sorted and the shared assertion's subject then object (both `sameAs` group roots), not
refused; the pair is directional, so `(x, p, y)` with `(y, q, x)` is not a clash. An `inverseOf`
or `disjointWith` entry on a datatype property or one that names no declared object property is a
named error.

Four property characteristics close the Table 5 property rules. An object property with
`symmetric: true` reads `prp-symp`: an assertion `(x, p, y)` entails `(y, p, x)`. One with
`transitive: true` reads `prp-trp`: `(x, p, y)` and `(y, p, z)` entail `(x, p, z)`, closed to a
fixpoint in the same inner loop as super-properties, chains and inverses, so symmetric and
transitive facts feed `prp-spo1`, `prp-spo2` and domain/range types like any other fact. An object
property with `asymmetric: true` reads `prp-asyp` and one with `irreflexive: true` reads
`prp-irp`; both are inconsistency rules and report a `propertyViolations` entry
`{ property, rule, individuals }` sorted by property, rule then pair: an asymmetric property
asserted in both directions (a self-loop counts as both directions) once as the unordered pair
sorted by code point, an irreflexive property asserted on itself as the self-pair; a self-loop of
a property that is both reports under both rules. A non-boolean value for any of these flags or
any of them on a datatype property is a named error. An object property with `equivalentProperty`
(a list of declared object property ids) reads `prp-eqp1` and `prp-eqp2`: an assertion `(x, p, y)`
entails `(x, q, y)` for every equivalent `q`, the link is symmetric (both ends name each other) and
the copied facts join the same inner fixpoint as super-properties, chains, inverses and the
characteristics. The document may also carry `negativeAssertions: [{ source, property, target }]`,
each reading `prp-npa1`: when the closed fact store relates the two `sameAs` group roots by the
property (stated, merged, inherited or copied through an equivalent property), the denial is
reported in `propertyViolations` as `{ property, rule: 'prp-npa1', individuals: [source, target] }`;
a denial whose pair is absent reports nothing. An `equivalentProperty` entry on a datatype property
or naming no declared object property, a negative assertion whose property is not a declared object
property or whose ends name no declared individuals, and a non-array `negativeAssertions` or an
entry without non-blank ids are each a named error.

A document may also carry `individuals[].literalFacts`: `[{ property, value, datatype?,
language? }]` where `value` is a string (empty allowed), `datatype` and `language` are optional
non-blank strings that never appear together, and `property` names a declared datatype property.
Literal terms compare by RDF 1.1 term equality — lexical form, datatype (default `xsd:string`, or
`rdf:langString` when a language tag is present, compared lowercase) and the lowercase language tag
— and print as `"lex"`, `"lex"@lang` or `"lex"^^<datatype>` with `"`, `\`, newline, carriage return
and tab escaped. Literal facts aggregate on each `sameAs` group root, close under `subPropertyOf`
between datatype properties (`prp-spo1`), and `prp-dom` types their subject with the datatype
property's domain; the inferred member of `literalFacts` is reported as `inferredLiteralFacts` the
same way object facts are. Literal-valued negative assertions (`negativeLiteralAssertions: [{
source, property, value, datatype?, language? }]`) read `prp-npa2`: when the closed literal store
relates the source's `sameAs` group root to the denied `(property, canonical literal)` pair —
stated, merged or inherited through `subPropertyOf` — the denial is reported in `literalViolations`
as `{ source, property, literal }` sorted by source, property and literal; a denial that matches
nothing reports nothing, and the declared denials are echoed sorted in `negativeLiteralAssertions`.
A malformed `literalFacts` list, a blank property or non-string value, a blank datatype or
language, both fields together, a property that is not a declared datatype property, a non-array
`negativeLiteralAssertions`, and a denial with a non-datatype property or an undeclared source are
each a named error. Literal facts take no part in object-property chains, inverses or
characteristics; `prp-rng` derives no type for them because a literal is not an individual.

An optional `restrictions` array adds property restrictions (`owl:Restriction`): each entry is
`{ id, kind: 'hasValue' | 'someValuesFrom' | 'allValuesFrom' | 'maxCardinality' |
'maxQualifiedCardinality', onProperty, value?, onClass?, cardinality?, subClassOf?,
equivalentClass? }`. `onProperty` must name a declared object property; `hasValue` takes a declared
individual in `value`, `someValuesFrom`, `allValuesFrom` and `maxQualifiedCardinality` take a class
term in `onClass` (a named class, an expression id or another restriction id), and the two
cardinality kinds carry `cardinality: 0 | 1` (`maxCardinality` takes no `onClass`, reading the top
class as its filler, while `maxQualifiedCardinality` requires a non-blank `onClass`). A restriction
id is a class term like an expression id — a class `subClassOf` it inherits it, it takes part in
the subsumption closure and renders in `definitions` as `∃p.C`, `∀p.C`, `∃p.{a}`, `≤0 p`, `≤1 p.C`
or `≤1 p.owl:Thing` — and is counted in `restrictionCount`. The rules are OWL 2 RL Table 6:
`cls-hv1` gives every member of a `hasValue` restriction the fact `(u, p, a)`, `cls-hv2` types an
individual that has that fact with the restriction, `cls-svf1` types `u` with a `someValuesFrom`
restriction when one of its `p` values belongs to the filler class, `cls-svf2` does the same for
`owl:someValuesFrom owl:Thing` (every declared individual belongs to the top class without it being
added to the reported `types`), `cls-avf` types every `p` value of a member of an `allValuesFrom`
restriction with the filler (an `allValuesFrom owl:Thing` restriction adds nothing), and `cls-oo`
types every member of a class's `oneOf` enumeration with that class. Types and facts close together
to a fixpoint, so a restriction-derived type can produce a `hasValue` fact and a derived fact can
satisfy another restriction; the derived types and facts appear in `types`, `inferredTypes`, `facts`
and `inferredFacts` and feed the equality and contradiction checks. A zero-cardinality restriction
reports every value it refuses in `cardinalityClashes` as `{ restriction, rule, property,
individual, value }` under `cls-maxc1` (unqualified), `cls-maxqc1` (qualified, the value belongs to
the filler) or `cls-maxqc2` (`owl:Thing`), sorted by restriction, individual then value; a
one-cardinality restriction equates its values (`cls-maxc2`, `cls-maxqc3` when both belong to the
filler, `cls-maxqc4` for `owl:Thing`) through the same `sameAs` groups and `inferredEqualities`
list as the property rules, so a derived equality can trigger another cardinality or key rule and
an equality that contradicts a `differentFrom` is reported in `equalityClashes`. A class entry may
also carry `oneOf`, a list of declared individual ids (deduplicated and sorted) rendered in its
definitions as `{a, b}`. A restriction whose `onProperty` names no declared object property, a
`hasValue` restriction whose `value` names no declared individual, a cardinality restriction whose
`cardinality` is not 0 or 1, a `maxQualifiedCardinality` restriction without a non-blank `onClass`,
a `oneOf` member that names no declared individual, a malformed entry or a restriction id that is
also a class or expression id is a named error.

`reasoningComponent` is the closed summary (ontology id, class, expression, restriction,
individual, property,
link, undeclared, equivalent-pair, contradiction, clash, inferred-equality, property-clash,
property-violation, literal-fact, literal-violation, cardinality-clash, negative-assertion and
negative-literal-assertion metrics, a `cyclic` or `closed` badge
and a `contradicted` or `consistent` badge — an individual disjointness, an equality clash, a
disjoint-property clash, a cardinality clash, a literal violation or an asymmetric, irreflexive or
negatively denied property violation also marks the model contradicted)
and `renderReasoningPage` prints the escaped
classes, ancestors, equivalents, inherited properties, definitions, super-properties, contradiction
lines, the individuals with their same-as and different-from links, asserted and inferred types and
facts, asserted and inferred literal facts, the individual contradiction lines, the equality-clash
lines, the derived equality lines,
the property-clash, property-violation, literal-violation, cardinality-clash, negative-assertion and
negative-literal-assertion lines, the class key and property
characteristic, inverse, disjoint, equivalent, symmetric, transitive, asymmetric and irreflexive
markers and warnings, and
draws the class
hierarchy as a server-rendered SVG (`reasoningDiagramOf`): each class sits one indent below its direct
parents the closure implies (an ancestor with no other declared ancestor above it), a class with
several direct parents is drawn once under the first and the extra links are counted, a class whose
closure holds both ends of a disjoint pair is marked, a class's rendered definitions stay on its
tooltip, a subclass cycle starts its own tree, and at most 48 classes are placed with any
omission stated in the caption; `POST /api/reasoning` takes `{document}` and answers
`{reasoning}`. The portal
routes are `GET /reasoning` (the no-script form: a JSON `document` box, an optional JSON `file` and
an optional RDF/OWL `ontology` file) and `POST /reasoning` (multipart reasoning page; pasted text
wins over the JSON file; malformed JSON and a document the reasoner rejects are 400s naming the
problem), and the studio navigation links to `/reasoning`.

An `ontology` upload is decoded by the built-in registry (`readChunks`) and mapped onto the same
document: a decoded chunk whose labels name a resolved subject, predicate and object is one triple;
`rdf:type owl:Class` / `rdf:type rdfs:Class` declares a class, a named `rdfs:subClassOf` states a
parent (and declares its subject), a named `owl:equivalentClass` and a named `owl:disjointWith`
state a symmetric equivalence or disjointness (both directions are written into the document),
`rdf:type owl:ObjectProperty` / `rdf:type owl:DatatypeProperty` declares a property, a named
`rdfs:subPropertyOf` states a property parent and a named `rdfs:domain` / `rdfs:range` states a
property's ends. An `owl:propertyChainAxiom` list on a declared object property whose members are
all declared object properties with a single domain and range becomes that property's `chain` in
the stated list order (a property carrying more than one chain axiom, a dangling list, a list under
two members, a chain on a datatype property, a member that is not a surviving object property or a
chain on a dropped property stay in `ignored`); `rdf:type owl:NamedIndividual`, a named
`rdf:type <declared class>` and a triple whose predicate is a surviving object property with both
ends named (and neither a class, a property nor an expression) declare individuals and facts, an
individual id that is also a class, property or expression is not read, and a triple whose
predicate is a surviving datatype property with a named non-entity subject becomes a
`literalFacts` entry on that individual (its lexical form, datatype and lowercase language tag are
kept when the object is a literal; a literal on an object property, a dropped property or an
undeclared predicate, a literal on a blank node or an entity subject, and class-to-class statements
stay in `ignored`).
`owl:sameAs` and `owl:differentFrom` between two named individuals are written on both entries,
and an `owl:AllDifferent` node whose `owl:members` or `owl:distinctMembers` list resolves to
`rdf:nil` with at least two named individual members expands to pairwise `differentFrom` (the
triples of a resolved list count as read; a class or literal end, a one-member list, a dangling
list and a list on a node not typed `owl:AllDifferent` stay in `ignored`). `rdf:type
owl:FunctionalProperty`, `owl:InverseFunctionalProperty`, `owl:SymmetricProperty`,
`owl:TransitiveProperty`, `owl:AsymmetricProperty` and `owl:IrreflexiveProperty` set the matching
flag on a surviving object property and stay in `ignored` on a datatype property; `rdf:type
owl:ReflexiveProperty` stays in `ignored` even on a declared object property, because OWL 2 RL
disallows reflexive properties (Profiles §4.2.5) and Table 5 has no rule for them, so the document
carries no `reflexive` flag; an `owl:hasKey` list on a
named class with surviving object property members becomes that class's `hasKey` (a class with
more than one key axiom, an empty list or a member that is not a surviving object property stays
in `ignored`). `owl:inverseOf` and `owl:propertyDisjointWith` between two surviving object
properties are written on both ends; an entry naming a datatype property, a dropped property or a
non-property stays in `ignored`. An `owl:AllDisjointProperties` node whose `owl:members` list
resolves to `rdf:nil` with at least two surviving object property members expands to pairwise
`disjointWith` statements, with the resolved list triples counted as read and a class or datatype
member, a one-member list or a dangling list staying in `ignored`. `owl:equivalentProperty` between
two surviving object properties is written on both ends (`prp-eqp1`, `prp-eqp2`) and an entry naming
a datatype property, a dropped property or a non-property stays in `ignored`. An
`owl:NegativePropertyAssertion` node whose `owl:sourceIndividual`, `owl:assertionProperty` and
either `owl:targetIndividual` (a surviving object property) or `owl:targetValue` (a surviving
datatype property, a literal) name a declared non-entity source and one surviving property becomes
a `negativeAssertions` or `negativeLiteralAssertions` entry, declares its source individual (and
the target individual for the object form) and counts its four structural triples as read; a node
carrying both target kinds or neither, a missing component, an entity source, a literal where an
individual is expected or an individual where a literal is expected, or a property whose kind does
not match the target stays in `ignored`. A blank node carrying `owl:onProperty` beside one
`owl:hasValue`, `owl:someValuesFrom`, `owl:allValuesFrom`, `owl:maxCardinality` or
`owl:maxQualifiedCardinality` is read as an `owl:Restriction` over a surviving object property:
its structural id is `expr:hasValue(p, a)`, `expr:someValuesFrom(p, C)`,
`expr:allValuesFrom(p, C)`, `expr:maxCardinality(p, n)` or
`expr:maxQualifiedCardinality(p, C, n)`, fillers may be named classes (including `owl:Thing`) or
nested expressions/restrictions, a `hasValue` value must be a named resource that is not a class or
property the upload declares, and a resolved restriction's `rdf:type`, `owl:onProperty`,
`owl:onClass`, cardinality triples and filler triples count as read. A node with no
`owl:onProperty`, more than one property, class or filler, a literal filler or value, a datatype or
dropped property, a class value for `hasValue`, a cardinality that is not the literal `0` or `1`, a
`maxCardinality` carrying an `owl:onClass`, a `maxQualifiedCardinality` without one, a filler blank
node that is not an expression or restriction, or a blank-node cycle stays out of the document and
its triples stay in `ignored`; a `hasValue` individual is declared like any asserted individual.
An `owl:oneOf` RDF list on a declared named class whose members are all named non-entity resources
becomes that class's `oneOf`, types the listed members as individuals and counts the list triples as
read (a class with more than one `owl:oneOf` candidate, an empty, dangling or looping list and a
member that is an entity stay out of the document and in `ignored`). An
`owl:Ontology` subject names the document, otherwise the file stem does. So
Turtle, N-Triples, N-Quads, TriG, RDF/XML, JSON-LD, RDFa, OWL Functional and OWL/XML uploads all
become reasoner input through one mapping. An `owl:AllDisjointClasses` node with an `owl:members`
RDF list — how RDF/XML and Turtle state `DisjointClasses(:A :B :C)` — is expanded into pairwise
`owl:disjointWith` statements: the list is walked from its head to `rdf:nil`, every pair of named
class members becomes a symmetric disjointness, and the triples that made up a resolved list count
as read rather than ignored; a member that is not a named class, a list that dangles or loops, and
triples left outside a resolved list stay ignored. A blank node carrying `owl:intersectionOf` or
`owl:unionOf` over an RDF list, or `owl:complementOf` over one class, becomes an entry of the
document's `expressions` array: nested expressions are read bottom-up, operands are named class IRIs
or expression ids, and the structural id (`expr:intersection(A, B)`, `expr:union(A, B)`,
`expr:complement(A)`) is independent of blank-node labels and operand order. A named
`owl:equivalentClass` an expression writes the class into that expression's `equivalentClass`, an
expression `owl:equivalentClass` a named class writes the class's id into the expression's
`equivalentClass`, and an expression `rdfs:subClassOf` a named class writes the class into the
expression's `subClassOf`; the triples that built a resolved expression (its type, its operator and
its list links) count as read. A looping or dangling list, an operand that is a blank node which is
not an expression, and a complement of a literal stay out of the document and
their triples stay in `ignored`. The answer page prints an `Imported ontology` panel (format,
triples, ignored, dropped properties, expressions, restrictions, individuals) before the reasoning summary:
`ignored` counts every triple outside that subset (labels, literals on undeclared, object or dropped
properties, blank-node restrictions, unresolved expressions and chains, `owl:AllDisjointProperties`
lists) and
`droppedProperties` counts properties that do not end with exactly one domain and one range. A JSON document and an ontology
file in one post are a 400 (`not both`), a repeated `ontology` part is a 400, a source that does not
decode or decodes with per-unit refusals keeps those refusals, a decoded upload with no triple
shaped chunk is `no-triples` and a graph that declares no class is `no-classes`:

```ts
import {
  reasonOntology,
  reasoningComponent,
  reasoningDiagramOf,
  renderReasoningPage,
} from '@agentix-e/cortex-playground';

const reasoning = reasonOntology({
  id: 'shop',
  classes: [{ id: 'Entity' }, { id: 'Customer', subClassOf: ['Entity'] }],
  properties: [
    { id: 'owner', kind: 'object', domain: 'Entity', range: 'Customer' },
    {
      id: 'parentCompany',
      kind: 'object',
      domain: 'Customer',
      range: 'Customer',
      chain: ['owner', 'owner'],
    },
  ],
  individuals: [
    { id: 'shop1', types: ['Entity'], facts: [{ property: 'owner', object: 'acme' }] },
    { id: 'acme', types: ['Customer'], facts: [{ property: 'owner', object: 'holdings' }] },
    { id: 'holdings', types: ['Customer'] },
  ],
});
const ancestors = reasoning.classes[0]?.ancestors; // ['Entity'] for Customer
const derived = reasoning.individuals[2]?.inferredFacts; // parentCompany -> holdings for shop1
void reasoningComponent(reasoning);
void reasoningDiagramOf(reasoning);
void renderReasoningPage(reasoning);
```

## Vocabulary and shape inspection

`readVocabulary(fileName, bytes)` ingests an upload through the built-in registry and projects the
`skos` decoder's labelled chunks into schemes (title, description, top concepts, concept count),
collections (pref label, members, ordered) and concepts (pref/alt/hidden labels, definition, scope
note, notation, the eleven semantic relations, deprecated flag). `vocabularyOf(chunks)` is the pure
projection — elements sorted by IRI, relations split on the decoder's `", "` join, chunks without a
`skosElement` label counted in `otherChunks`, malformed labels and duplicate IRIs refused by name.
`vocabularyComponent` is the closed summary (format, counts, deprecated-concept badge, refusal
badges); `renderVocabularyPage` prints every IRI and label escaped. `readShapes` / `shapesOf` do the
same for the `shacl` decoder: each shape keeps its id, kind (`node`/`property`/`both`) and its
constraint parameters sorted by name (`ShapeParameter` values split on the decoder's join), and
`shapesComponent` / `renderShapesPage` summarise and print them. Neither view evaluates SHACL
constraints or performs SKOS entailment beyond what the decoder already projected:

```ts
import {
  readShapes,
  readVocabulary,
  renderShapesPage,
  renderVocabularyPage,
  shapesOf,
  vocabularyOf,
} from '@agentix-e/cortex-playground';

const vocabulary = await readVocabulary('scheme.ttl', new Uint8Array());
if (vocabulary.ok) void renderVocabularyPage(vocabulary);
const shapes = await readShapes('shapes.ttl', new Uint8Array());
if (shapes.ok) void renderShapesPage(shapes);
void vocabularyOf([]);
void shapesOf([]);
```

## OKF concept inspection

`readOkf(fileName, bytes)` ingests an upload through the built-in registry and projects the `okf`
decoder's labelled chunks into one reading: the concept (type, trust tier, title, description,
resource, tags, status, generated/verified events, usage window, runtime/parameters/computation
and executor/attester resources, stale-after and superseded-by), its sources sorted by index
(resource plus optional id/title/author/usage/last-modified/window) and its body sections
(optional heading, level 1-6 and link targets). `okfOf(chunks)` is the pure projection and throws
named errors for a missing type, unknown trust tier, mismatched verifier pairs, missing source
index or resource, duplicate concept/source/preamble, unknown element or region and bad heading
levels; a source entry missing its resource is refused individually and the others kept.
`okfComponent` is the closed summary (format, type, trust tier, counts, `no concept`,
`unverified trust`, `refused` and `no refusals` badges) and `renderOkfPage` prints the concept
card, source list, section list and refusal details escaped, with `No OKF concept was decoded.`
for a file the decoder accepted without a concept. The view shows what the decoder projected: it
does not evaluate staleness against a clock or verify attestations.

## R2RML mapping inspection

`readR2rml(fileName, bytes)` ingests an R2RML mapping through the built-in registry and projects the
`r2rml` decoder's labelled chunks into one reading: each triple map keeps its id, logical table
(`tableName` or `sqlQuery`, optional `sqlVersion`), subject term map, classes, graph maps and
predicate-object maps (predicates and objects as term maps or references with `ref` and join
pairs, and graphs), plus the document's base IRI when it declares one. `r2rmlOf(chunks)` is the
pure projection and throws named errors for a missing or malformed label, an unknown element,
term-map kind, term type or logical-table kind, a duplicate triples map id and conflicting base
labels; a document the decoder refused returns `{ ok: false, refusals }`.

`readR2rmlTables(uploads)` reads CSV table uploads through the registry (`csv` only; any other
format is refused as `unsupported-format`) and names each table by its file base name without
`.csv`. `materializeR2rml(reading, tables)` lifts a reading to sorted, deduplicated N-Triples
statements for the rows of its tables, following R2RML §11.2 term generation (a column value that
is already an absolute IRI is kept unchanged, otherwise the base IRI is concatenated as a string;
template values in IRI positions are percent-encoded against the RFC 3987 `iunreserved` set;
literals are escaped and carry their language tag or datatype). Triple maps that use a `sqlQuery`,
graph maps, referencing object maps, blank-node term maps, a missing table or a relative IRI term
map without a base are reported in `skipped` with a named reason, and their triples are not lifted.

`r2rmlComponent` is the closed summary (format, triple maps, predicate-object maps, referencing
objects, graph maps, SQL queries, other chunks and, with a lift, triple and skipped-map counts,
with `no triple maps`, `sql query`, `lift refused`, `no tables`, `lifted` and `refused` badges)
and `renderR2rmlPage` prints each triple map card, the base IRI, refusal details, lifted triples
and skipped maps escaped, with `No R2RML triple map was decoded.` for a mapping without one. The
page shows the mapping as written: it does not execute SQL, evaluate joins or materialise graph
maps.

## RIF rules inspection

`readRif(fileName, bytes)` ingests a RIF Core document through the built-in registry and projects
the `rif` decoder's labelled chunks into one reading: the document's optional syntax (Presentation
or XML), prefix list, base IRI, import list and its rules and facts in document order, with each
sentence carrying its index, quantifier, quantified variables and the pretty-printable canonical
formula tree for its head/body or formula. `rifOf(chunks)` is the pure projection: it validates
every term (`v`/`c`/`l`/`call`) and formula (`atom`/`ext`/`frame`/`eq`/`member`/`and`/`or`/
`implies`/`forall`/`exists`) with exact keys and throws named errors for a malformed label or tree,
an unknown element, term or formula kind, quantifier, syntax or sentence index, mixed syntaxes, a
duplicate directive chunk or sentence index and a rule/fact carrying the other element's formula
labels; chunks without `rifElement` are counted as foreign. A document the decoder refused returns
`{ ok: false, refusals }`.

`rifComponent` is the closed summary (format, syntax, prefixes, imports, sentences, rules, facts,
quantified sentences and other chunks, with syntax, `no sentences`, `no quantifiers`, quantified,
imports, `refused` and `no refusals` badges) and `renderRifPage` prints the prefix table, base IRI,
import list, a rule card per rule (index, quantifier and variables, head and body) and a fact card
per fact (index, quantifier and variables, formula), all escaped, with `No RIF sentence was
decoded.` for an import-only or empty reading. The page shows the rules as written: it does not
execute them, resolve imports or judge entailment.

## SWRL rules inspection

`readSwrl(fileName, bytes)` ingests a SWRL rule document (XML, RDF or human-readable syntax)
through the built-in registry and projects the `swrl` decoder's labelled chunks into one reading:
the document's optional syntax, its rules in document order with each rule's index, variables,
optional name, head atoms and body atoms. `swrlOf(chunks)` is the pure projection: it parses the
compact JSON atom arrays into typed terms (variable `v`, individual `i`, literal `d` with its
datatype and optional language tag) and atoms (`class`, `range`, `object`, `data`, `same`,
`different`, `builtin`), validating every tree with exact keys and throwing named errors for a
malformed label or tree, an unknown element or syntax, an invalid rule index, mixed syntaxes, a
duplicate rule index, an empty head and an atom whose arguments have the wrong term kind; chunks
without `swrlElement` are counted as foreign. A document the decoder refused returns
`{ ok: false, refusals }`.

`swrlComponent` is the closed summary (format, syntax, rules, atoms, named rules and other chunks,
with syntax, `no rules`/`N rules`, named and `refused`/`no refusals` badges) and `renderSwrlPage`
prints one card per rule (index, name and variables, head and body atoms in portable text:
`<class>(?x)`, `<property>(?x, ?y)`, `sameAs(…)`, `differentFrom(…)`, `<builtin>(…)` with literals
as quoted strings, language-tagged strings, bare numeric/boolean literals or typed literals), all
escaped, with `No SWRL rule was decoded.` for an accepted reading without rules. The page shows
the rules as written: it does not execute them, reason over OWL, or expand class descriptions.

## Common Logic inspection

`readClif(fileName, bytes)` ingests a Common Logic (ISO/IEC 24707) document in CLIF or KIF through
the built-in `clif` decoder and projects the labelled chunks into one reading: the detected syntax,
the optional text declaration name and imports, each `cl-module` with its name/imports, and every
sentence with its ordinal, formula tree and variable list. `clifOf(chunks)` is the strict pure
projection: malformed or missing labels, unknown formula or term kinds, duplicate indices or mixed
dialects throw named errors, and chunks without `clifElement` are counted as `otherChunks`. The
closed `clifComponent` summary carries format, syntax, module, sentence and variable counts plus
syntax / sentences / modules / refusal badges; `renderClifPage` prints the formulas as
S-expressions with every value escaped and renders the empty and refusal states. The portal routes
are `GET`/`POST /clif` (multipart `file`) and `POST /api/clif?name=` (raw bytes, blank name 400);
the studio navigation links to `/clif`. The page shows the decoded structure only — no theorem
prover, no model checker, no import fetch and no S-expression editor.

## XTM topic maps inspection

`readXtm(fileName, bytes)` ingests a Topic Maps XML document (XTM 2.0 or 2.1) through the built-in
registry and projects the `xtm` decoder's labelled chunks into one reading: the topic map version,
document-level item identities and merge-map targets, the topics in document order with each
topic's id, item identities, subject identifiers, subject locators, types, names (with variants),
and occurrences, and the associations with their types, scope and roles. `xtmOf(chunks)` is the
pure projection: it parses the compact JSON labels, resolves the `topic`/`si`/`sl` references and
validates every shape with exact keys, throwing named errors for a malformed label, an unknown
`xtmElement`, a duplicate `topicMap` chunk, an unknown `topic` or `association` index, an unknown
version, an invalid index and an unknown reference kind; chunks without `xtmElement` are counted
as `otherChunks`. A document the decoder refused returns `{ ok: false, refusals }`.

`xtmComponent` is the closed summary (format, version, topics, associations, names, occurrences,
roles and other chunks, with version, `no topics`/`N topics` and `N associations` badges) and
`renderXtmPage` prints the topic map card (document item identities and merge maps) and one card
per topic (id, identities, types, names with variants, occurrences) and per association (types,
scope, roles as `types → player`), with every value escaped and `No topic was decoded.` /
`No association was decoded.` for an accepted reading without them. The page shows the topic map
as written: it does not merge or load external documents, compute a canonical CXTM form or run a
topic-map engine.

## BioPAX pathway inspection

`readBiopax(fileName, bytes)` ingests a BioPAX pathway document (RDF/XML or Turtle) through the
built-in `biopax` decoder and projects its labelled chunks into one reading: the entities in file
order with a one-based ordinal, IRI, sharing level (`2` or `3`), sorted class names and sorted
property labels. `biopaxOf(chunks)` is the pure projection: it validates the element tag, class
list, level, IRI uniqueness and property values, throwing named errors for a malformed or unknown
label, a blank class or property name, a duplicate IRI or a non-string value; chunks without
`biopaxElement` are counted as `otherChunks`. A property label value is kept whole because the
adapter's comma-joined encoding cannot be split back losslessly when a literal contains a comma.
A document the decoder refused returns `{ ok: false, refusals }`.

`biopaxComponent` is the closed summary (format, entities, classes, Level 2, Level 3, properties
and other chunks, with entity and level badges) and `renderBiopaxPage` prints one card per entity
with its IRI, classes, level and every property row, all values escaped, plus the empty and refusal
states (`No BioPAX entity was decoded.`, `The file did not decode.`). The portal routes are
`GET`/`POST /biopax` (multipart `file`) and `POST /api/biopax?name=` (raw bytes, blank name 400);
the studio navigation links to `/biopax`. The page projects the decoded entities only — it does not
run BioPAX semantic validation, resolve `owl:imports`, or execute pathway logic.

## RuleML rules inspection

`readRuleml(fileName, bytes)` ingests a Deliberation RuleML document through the built-in
`ruleml` decoder and projects its labelled chunks into one reading: the `act` and performative
blocks in file order and the top-level formulas in file order with a one-based ordinal, kind and
introducing performative, optional name, map closure and act index, sorted variable names and the
canonical formula tree (atoms with positional arguments and slots, implications, equivalences,
quantifiers, negations and equations over variable, individual, data, Skolem, rest-variable and
expression terms). `rulemlOf(chunks)` is the pure projection: it validates the element tag, index,
kind, performative and every formula and term shape, throwing named errors for a malformed label,
an unknown element, performative or kind, a disagreeing `rulemlKind`, a duplicate formula index or
variable name and a malformed formula JSON; chunks without a `rulemlElement` label are counted as
`otherChunks`. A document the reader refused whole returns `{ ok: false, refusals }`; a reading
with refused formulas keeps the accepted formulas and carries the remaining refusals.

`rulemlComponent` is the closed summary (format, blocks, formulas, variables, other chunks, the
performatives present and formula, block and refusal badges) and `renderRulemlPage` prints one
card per formula with its kind, performative, optional name, map closure, act index, variables
and the canonical formula as an S-expression, every value escaped, plus the empty and refusal
states (`No RuleML formula was decoded.`, `The file did not decode.`). The portal routes are
`GET`/`POST /ruleml` (multipart `file`) and `POST /api/ruleml?name=` (raw bytes, blank name 400
`ruleml needs a non-blank name query parameter`); the studio navigation links to `/ruleml`. The
page projects the decoded formulas only — it does not run a RuleML reasoner or prover, fetch
external DTDs or schemas, or claim legacy 0.91 documents.

## Wikitext page inspection

`readWikitext(fileName, bytes)` ingests a MediaWiki wikitext page through the built-in `wikitext`
decoder and projects its labelled chunks into one reading: the sections in file order (a preamble
with ordinal 0 before the first heading, then `section-N` entries with heading and level), the
links, templates and tables in file order with one-based ordinals, and the chunks the page left
outside those lists. `wikitextOf(chunks)` is the pure projection: it validates every element tag,
section id and heading, link kind and target, template argument list and argument count, table
row and cell counts and caption, and rejects a duplicate ordinal or a malformed label with a named
error; chunks carrying no `wikitextElement`, `heading`, `level` or `region` label are counted as
`otherChunks`.

`wikitextComponent` is the closed summary (format, sections, links, templates, tables, other
chunks, element-count badges and refusal badges) and `renderWikitextPage` prints one card per
section with its heading, one row per link with its target, label and fragment, one card per
template with every argument (named or positional) and one row per table with its row and cell
counts and caption, every value escaped, plus the empty and refusal states (`No Wikitext section
was decoded.`, `The file did not decode.`). The portal routes are `GET`/`POST /wikitext`
(multipart `file`) and `POST /api/wikitext?name=` (raw bytes, blank name 400 `wikitext needs a
non-blank name query parameter`); the studio navigation links to `/wikitext`. The page projects
the decoded structure only -- it does not render HTML, expand templates or parser functions, or
evaluate extension tags.

## DSN descriptor inspection

`readDsn(fileName, bytes)` ingests a data-source descriptor through the built-in `dsn` decoder
and projects its labelled chunks into one reading: the INI sections in file order and the
parameters in file order with their form, key, category, optional section and value. A credential
parameter is projected with `secret: true` and no value at all: `dsnOf(chunks)` rejects a
`dsnSecret` that is not `present`, a secret parameter outside the `credential` category, a
parameter carrying both a secret marker and a value, and a non-credential parameter without a
value, so the withheld secret cannot reappear in the projection either.

`dsnComponent` is the closed summary (format, sections, parameters, credentials withheld, other
chunks, form badges -- `uri`, `string`, `ini` -- parameter and credential badges and refusal
badges) and `renderDsnPage` prints one card per parameter with its form, key, category, optional
section and either its value or `present (withheld)` for a secret, every value escaped, plus the
empty and refusal states (`No DSN parameter was decoded.`, `The file did not decode.`). The
portal routes are `GET`/`POST /dsn` (multipart `file`) and `POST /api/dsn?name=` (raw bytes, blank
name 400 `dsn needs a non-blank name query parameter`); the studio navigation links to `/dsn`.
The page never shows a credential value, and the JSON API omits the value of every secret
parameter for the same reason. It does not connect to or validate a data source.

## Server-side SVG drawings

Five portal views carry a server-rendered SVG drawing: the SKOS vocabulary page draws the concept
tree, the XTM topic-map page draws the ring of topics and associations, the SHACL validation
report page draws one result row per `sh:result`, the inference page draws the rule derivation and
the consolidation page draws each memory's retrievability before and after consolidation. The portal is script-free by contract (one static
document under a denying CSP), so each drawing is plain markup computed on the server: no layout
engine, no canvas, no client graph library, and the same reading produces the same bytes. Each
`<svg>` carries `role="img"`, `focusable="false"`, a `<title>` and a `<desc>` wired by
`aria-labelledby` -- the W3C WAI pattern for an inline SVG image -- and every label is drawn as
`<text>`, not as a path.

`src/svg.ts` holds the shared primitives: `escapeHtml` (from `components.ts`) for every source
text, `numberText(value)` (finite, at most one decimal place, throws on a non-finite coordinate),
`fitText(text, width)` (cuts on a code point boundary with an ellipsis at a fixed 6.4-unit glyph
advance, never splitting a surrogate pair), `localName(iri)`, and `svgDocument(options)` which
validates a lower-case document id and positive dimensions and writes the accessible frame.
`src/vocabulary-svg.ts` (`vocabularyTreeSvg`) draws an indented tree of the `broader` edges: roots
and siblings order by label then IRI, a concept with a resolved parent is never a root, a concept
reached through several parents is placed under the first parent the traversal reaches (later edges
count as `skippedLinks`), a broader cycle starts at its first concept in order, self-links and
unresolved parents are counted, a deprecated concept gets `pg-svg-node-deprecated`, and at most
`MAX_TREE_CONCEPTS` (48) concepts are drawn. `src/xtm-svg.ts` (`xtmMapSvg`) places up to
`MAX_MAP_TOPICS` (24) topics on an ellipse using a fixed 24-slot unit-circle table (no `Math.cos`,
which is not byte-identical across engines), resolves association players by topic id, subject
identifier or subject locator, draws one diamond per association at the centroid of its resolved
players with an edge and role label per player, counts unresolved roles, skips an association with
no resolved player, and caps associations at `MAX_MAP_ASSOCIATIONS` (24). Each drawing returns a
view carrying its caption -- counts, caps, skips and unresolved references -- printed as the
figure's `<figcaption>` and as the SVG description, so a drawing is never presented as complete
when it is not.

## SHACL validation report

`src/validation.ts` validates one data graph against one shapes graph through the kernel's
`readShapesGraph` and `validateShapes`. A shapes upload in Turtle is detected as the `shacl` format
by the full registry and decoded into shape chunks rather than triples, so `readValidation` decodes
both uploads through the RDF syntax table only (Turtle, TriG, N-Triples, N-Quads, RDF/XML, JSON-LD,
RDFa) and folds the chunks back to graphs with the export transfer mapping. An upload the syntax
table refuses keeps the ingest reason prefixed `shapes:` or `data:` with its file name; a decoded
input that is not an RDF graph is refused by name (`shapes-not-a-graph`, `data-not-a-graph`).
`validationOf(shapes, data, tenant?, queryPort?)` is the pure projection: `{ ok: true,
shapesFileName, dataFileName, shapesFormat, dataFormat, shapeCount, ignored, conforms, results,
focusCensus }` plus `failures` when a check could not execute (an unsupported `sh:entailment`
regime, a refused, missing-port or malformed `sh:sparql` or `sh:target` query, a failing
`sh:rule`, a `sh:js` JavaScript constraint — the kernel reads `sh:js` since round 254, and a
shape reports the named failure `sh:js on <shape> was not evaluated: no JavaScript port is bound`
unless the host binds a `JsPort` (the Node entry ships `createNodeJsPort`; see the SHACL-JS
runtime below) — or a SHACL-JS custom target, `sh:target` with
`sh:JSTarget` or a `sh:JSTargetType` instance, which reports `sh:target on <shape> was not
evaluated: no JavaScript port is bound`, or a `sh:JSRule` rule, which reports `sh:rule on <shape>
was not executed: no JavaScript port is bound` when `sh:entailment sh:Rules` runs it, or a custom
constraint component whose chosen validator is a `sh:JSValidator`, which reports `sh:custom
constraint <component> on <shape> was not evaluated: no JavaScript port is bound`); the server passes
`sparqlQueryPort`, so `sh:sparql`, `sh:rule` under `sh:entailment sh:Rules`,
`sh:entailment <http://www.w3.org/ns/entailment/RDFS>` and SHACL-AF SPARQL custom targets
(`sh:target` with `sh:SPARQLTarget` or a parameterised `sh:SPARQLTargetType`) run end to end on the
page and the JSON
route, where every
result carries the kernel's focus node, optional path and value, constraint component, severity,
source shape, optional message and the `sh:resultAnnotation` annotation rows (`sh:annotationProperty`
/ `sh:annotationVarName` / `sh:annotationValue`, SHACL-AF §4) printed by `termText` (IRI verbatim,
`_:label` for a blank node, quoted literals with `@lang` or `^^datatype` and no suffix for
`xsd:string`, triple terms in `<< s p o >>`), and `focusCensus` is sorted by shape id.
`validationComponent` draws the closed summary (formats, shapes, results, focus nodes, unread
predicates, a `result annotations` count when any result carries one, the verdict badge and the
unread predicate badge, a `failed checks` metric and badge, or the refusal badges) and
`renderValidationPage` prints the drawing, the `Failed checks` list, every result item, the focus
census and the unread `sh:` predicates this build did not interpret; a batch file with failed
checks is badged `file N: M failed check(s)` with its failure rows. The portal
routes are `GET`/`POST /validate` (multipart `shapes` and `data` files; a non-multipart body, a
missing filename, a repeated part or a missing file is a named 400) and `POST /api/validate`
answering `{ validation }`; the studio navigation links to `/validate`.

`src/validation-svg.ts` (`validationReportSvg`, `MAX_REPORT_RESULTS` = 20) draws the report: the
kernel's verdict as a header, one row per result with the focus node, result and source-shape
columns and connectors, severity colouring (`pg-svg-violation`, `pg-svg-warning`, `pg-svg-info`, a
neutral `pg-svg-other` for any other severity) that never changes the verdict, a conforming
single-box frame for a report with no result, and a "showing the first N of M" line when the cap
cuts the list. The caption states the result and focus-node counts, the shape count, the cap and
the number of unread shape predicates and the number of checks that could not be executed.

## Universal chunk inspector

`src/chunks.ts` (`readChunks`, `previewChunkText`, `chunksComponent`) shows the unified chunk
contract for whichever of the 42 built-in formats an upload turns out to be. The reading carries
`{ ok: true, fileName, formatId, formatVersion, sourceHash, anchors, chunks, refusals }` (or
`{ ok: false, fileName, refusals }`), and each chunk row keeps its id, kind, code-point span, full
text, and its labels and cells flattened to `{ key, value }` pairs sorted by key in the reading.
`renderChunksPage` prints the closed summary and one row per chunk with id, kind, span, a text
preview cut at a code point with an ellipsis (`CHUNK_TEXT_PREVIEW` = 160) and its label and cell
pairs, every value escaped and no chunk text inside the component tree. At most `MAX_CHUNK_ROWS`
(200) rows are drawn and the page states how many were left out. The portal routes are
`GET`/`POST /chunks` (no-script form and multipart page) and `POST /api/chunks?name=` (raw bytes
capped at 1 MiB, `{ reading }`, a missing or blank name is 400 `chunks needs a non-blank name query
parameter`); the studio navigation links to `/chunks`. The same reading maps to cards for the live
page: `chunkCards(reading, limit?)` returns `{ cards, total, blank, limited }` where each card id is
`chunk-<first 8 alphanumeric sourceHash characters>-<1-based chunk position>`, its text is the
trimmed chunk text (blank chunks are skipped and counted in `blank`), its tags are the ordered
distinct non-blank entries of `extracted`, the format id and the chunk kind, at most
`MAX_CHUNK_CARDS` (200) cards are returned and `limited` says some were left out; a refused reading
yields no cards. The question page reads the same chunks: a
`corpus` part on `POST /qa` is decoded here and its chunks become the passages `askKnowledge` ranks.

## Graph editor

`src/graph-edit.ts` edits an RDF graph without server state. `readGraphEdit(upload, edits, tenant?)`
decodes one upload through the seven-syntax registry (Turtle, TriG, N-Triples, N-Quads, RDF/XML,
JSON-LD, RDFa), folds the chunks to a graph (`graph-not-a-graph` otherwise), canonicalises the
quads, validates every 1-based `remove` row (`row-out-of-range`), parses the `add` lines with the
kernel's `parseNTriples` (`add-triple-invalid`), and reports the canonical diff: `{ ok: true,
tenant, fileName, formatId, before, after, unchanged, removed, added, rows, resultText }` where
each row carries its 1-based number and each triple its `subject`/`predicate`/`object` display
text, and `resultText` is the result graph as N-Triples. `graphEditOf(input, edits, tenant?)` is
the pure projection over one decoded input, `graphEditTextOf(text, edits, tenant?)` applies an edit
to the N-Triples carrier the page posts back (`graph-invalid` on unparseable text), and
`graphEditComponent` is the closed summary tree (counts, `edited` / `no change` and refusal badges;
no triple text). `renderGraphEditPage` prints the summary, the removed and added lists and a
no-script form over the result graph — one checkbox per numbered row (`MAX_GRAPH_ROWS` = 200 rows
drawn, the rest stated), an `add` textarea, a hidden `graph` field holding the result and an
`Answer` select (`html` result page or `turtle` download) — so edits compose without server state.
`renderGraphEditFormPage` is the upload form and the studio navigation links to `/graph-edit`. The
routes are `GET`/`POST /graph-edit` and `POST /api/graph-edit` (`{ edit }`); `format=turtle` answers
`graph-edit.ttl` (`text/turtle`, attachment headers, `x-cortex-export-format`) and a refused edit
answers 422. A non-multipart body, a duplicate file part or history part, a file part without a
filename, neither a file nor a graph field, a malformed history, a row number that is not a
positive integer and an unknown format are each a named 400.

The editor also keeps a session history without server state. The page writes the applied steps to
a hidden `history` JSON field; `graphEditHistoryOf` decodes it (blank means no step, otherwise a
list of at most `MAX_GRAPH_HISTORY` = 20 `{before, after, removed, added}` records; bad JSON, a
non-list, an oversized list, invalid sizes and a non-triple change list throw named errors that the
route turns into 400s). `readGraphEdit`, `graphEditOf` and `graphEditTextOf` accept an optional
fourth `history` argument and return the carried list as `reading.history`: a changed edit appends
one `GraphEditStep` numbered in order, a no-op edit appends nothing, and a changed edit once the cap
is reached is refused as `history-full`. `renderGraphEditPage` prints the timeline (`Step N ·
before X → after Y · removed R · added A` with the step's marked triples) above the current diff;
`graphEditComponent` reports `history steps`.

## RDF 1.2 workbench

`src/rdf12.ts` reads one upload for the RDF 1.2 surface it carries. `rdf12ReadingOf(fileName,
bytes, tenant?)` runs `convertUpload`, refuses with its refusals on a decode failure, refuses a
non-graph upload as `not-graph` (`{ ok: false, fileName, refusals }`), and otherwise returns
`{ ok: true, fileName, formatId, statements, version, tripleTerms, directionals, tripleOccurrences,
directionalOccurrences, exports }`: the distinct triple-term and directional-literal spellings (the
canonical `<<( s p o )>>` / `"v"@lang--dir` forms, sorted), how many times each occurs, the minimum
version `rdf12VersionOf` derives (`1.2`, `1.2-basic` or `undefined`) and six exports built from
`RDF12_EXPORT_IDS` — turtle, trig, ntriples and nquads in their default variants plus
`canonical-ntriples` and `canonical-nquads` through `{ variant: 'canonical' }`. `rdf12Component`
in `src/rdf12-view.ts` is the closed tree: format, statement count, term counts, required version,
export count and badges (`RDF 1.1 graph` / `needs …`, `triple terms present`, `directions present`),
or the refusal badges, plus a `differences <format>` metric (`onlyStandard / onlyCanonical`
counts) for N-Triples and N-Quads. An accepted reading also carries `diffs`: for each of the two
formats a line-multiset comparison of the standard and the canonical export — `standardLines`,
`canonicalLines`, `sharedLines` and `onlyStandard`/`onlyCanonical` (`{count, sample}`, at most
five distinct sample lines in code-point order) — computed from the same export texts the page
prints. `renderRdf12FormPage` is the upload form and `renderRdf12Page` prints the summary, the
escaped term lists, a `Standard versus canonical` table with the escaped sample lines each
spelling alone carries, and every export document with its variant and length; the routes are
`GET`/`POST /rdf12` and the studio navigation links to it. `rdf12.test.ts` 9 cases,
`rdf12-view.test.ts` 8 and `rdf12-routes.test.ts` 4.

## Proposals and the human decision

`src/proposal.ts` is the provider-agnostic proposer port and the pure book over what it returns.
`LlmProposer` is a host-injected function `(request: ProposalRequest) => Promise<ProposalReply>`
over `{ question, passages }`; the portal imports no model client and names no provider.
`proposalOf(question, reply, offeredIds, options?)` refuses a non-object reply, a blank or
non-string answer or a bad citations array as `bad-reply`, an empty citation list as `uncited`
and a citation that was not offered as `unknown-citation`, dedupes repeated citations, derives
the id from the question and answer (`proposalId`, `proposal-` plus 16 hex), and records an
optional `expiresAt` ISO-8601 instant when the caller sets one (an unparseable instant throws).
An expired proposal cannot be decided (`expired`, `proposal "…" expired at …`) while a decision
already recorded before the instant still replays; a re-ask that only moves the expiry replays
the first admission and keeps the stored instant, and the book version is 3. `decideProposal` and
`decideProposalBook` record a human approve or deny with actor and instant, replay the same
decision and refuse the opposite one as `decision-conflict`; `proposalCard` names the memory card
an approval writes (`Q: …\nA: …`, tags `proposal` and `cited:<passage>`), `proposalDigest` is the
64-hex digest the approval token is signed over, `serialiseProposalBook` / `parseProposalBook`
round-trip the book and check the derived id, and `proposalComponent` is the closed summary tree
(counts and one badge per proposal id and status, no question or answer text).

The routes are `GET`/`POST /proposals`, `POST /proposals/<id>/decisions` (HTML form),
`GET`/`POST /api/proposals` and `POST /api/proposals/<id>/decisions` (`{ proposal, replay, card? }`).
`POST /proposals` turns the upload into positional passages (`passage-1` …) through `readChunks`,
ranks them with `askKnowledge`, hands only the ranked hits to the proposer, checks the reply and
admits the proposal — on first admission it opens an approval ask whose interrupt id is the
proposal id. A decision computes the proposal transition, the queue resolution and (on approval)
the card write before writing any of them; `openProposalFile` keeps the book in a per-tenant file
beside the queue and card files. `GET /proposals` prints the ask form when a proposer is
configured (or the note that none is) and each proposal's escaped text with an approve/deny form
while it is pending; the studio navigation links `/proposals`.

The proposed answer and its citations are also the prefill of an edit. `proposalOf` stores the
`offered` passage set beside the citations (book version 2), and `decideProposal(proposal,
decision, actor, at, edit?)` takes an optional `edit` — an `answer`, a `citations` list or both.
An amended citation must come from `offered`, at least one must remain and the answer must be
non-blank (`bad-field` / `uncited` / `unknown-citation`); a denial cannot carry a changed edit. An
approval whose edit differs from the proposal records an immutable `amendment` (`answer`,
`citations`, `editedBy`, `editedAt` and a `digest` from `amendmentDigest`) beside the original
fields. The id and `proposalDigest` stay the original ones — the queue's `changeSetHash` is still
the proposal as asked — while `effectiveAnswer` / `effectiveCitations` read the amended pair, the
card written on approval carries the amended text with an `amended` tag, and a replay must repeat
the same effective content (another answer is a `decision-conflict`). The summary tree counts the
amendments. The page's pending `answer` textarea and `citations` input are prefilled from the
proposal and post back to the same decision route; the JSON twin takes `answer` and `citations`
beside `decision` and `actor`.

`PlaygroundServerOptions.proposalTtlMs` is an optional positive number of milliseconds: when
set, every admitted proposal is stamped with an expiry that long after `now()` and its approval
ask carries the same instant, so both the book and `validateResume` answer 410 to a late
decision. `GET /proposals` prints `Expires at …` on the item and, once the instant has passed,
replaces the decision form with `This proposal expired at … and can no longer be decided.`

`POST /api/approvals/<id>/decisions` delegates to the proposal decision when the approval entry
is bound to a proposal (its thread is `proposal:<interruptId>` and the server holds both a
proposal book and a card store). Its body may carry `amendment` (`answer`, `citations` or both);
the route validates it through `validateResume` against the pending ask (`resume refused:
bad-amendment: …`, 400, or 410 once the ask has expired), passes the edit to `decide`, and its
resumed `STATE_SNAPSHOT` echoes the amendment that was recorded. An approval that is not bound
to a proposal refuses an amendment with 409 `amendment refused: the approval is not bound to a
proposal` and keeps the plain `resolveApproval` path.

A proposal decision is its own authority: the `decide` scope. `POST /proposals/<id>/decisions`,
`POST /api/proposals/<id>/decisions` and the raw approval decision route
`POST /api/approvals/<id>/decisions` require `decide` rather than `write`, so a credential that may
upload does not thereby approve. `GET /proposals` needs only `read`; when the identity lacks
`decide` the page prints the note instead of the decision form.

## Portal authentication

`@agentix-e/cortex-playground/node` exports `authorizePortal`, `portalChallenge`,
`assertPortalBinding`, `DEFAULT_PORTAL_REALM` and the `PortalAuth` / `PortalCredential` types.
`PlaygroundServerOptions.auth` is an optional HTTP Basic gate: when it is set, every page and API
route answers 401 with `Basic realm="…", charset="UTF-8"` and `{ error: "authentication required" }`
until a configured `user:password` credential matches. Credentials are compared as HMAC-SHA256 digests (under a per-process random key, never persisted)
with `timingSafeEqual` across every configured entry, so neither password length nor the first
differing byte leaks, and a wrong password is indistinguishable from an unknown user. HTTP Basic is
chosen because the portal is script-free: a browser sends the header after the challenge on every
following navigation and form submission, and API clients send the same header. Without `auth` the
loopback development portal stays open, but `startPlaygroundServer` refuses any host other than
`127.0.0.1`, `::1` or `localhost`.

## Batch uploads

`src/batch.ts` (`readBatch`, `batchComponent`, `MAX_BATCH_FILES = 12`) reads several files in one
request by running `readUpload` over each in order and keeping every per-file reading unchanged, so
a refused file still names its own reason and a decoded file still reports its format, chunks,
anchors and optional table shape. The batch reading carries the tenant and the collection counts
(`accepted`, `refused`, `chunks`); an empty batch or one past the cap throws
(`readBatch needs at least one file`, `readBatch accepts at most 12 files`). `renderBatchPage`
prints the closed summary and one `<li>` per file with its escaped name, verdict badge, format,
counts, table shape and refusal list; file names never enter the component tree.
`renderBatchFormPage` is the no-script multi-file form, and the studio navigation links to
`/batch`. The routes are `GET`/`POST /batch` and `POST /api/batch` (multipart `file` parts; a
non-multipart body, a part without a filename, a body without any `file` part and a body past 12
files are each a named 400).

### Batch convert

`batchConvert(files, format, { variant?, tenant? })` answers the next question a directory asks:
what do these files look like as one format? It resolves the requested format and variant once
against the `cortex-io` export catalog (an unknown format or an undeclared variant throws
`batchConvert needs an export format; … is not exported by cortex-io` /
`format "…" has no variant "…" (known: …)`), runs the same `convertUpload` each file would go
through on its own and then the exporter, and returns one `BatchConvertFile` per file: the
artifact text, extension, media type, variant, source and target format, byte count and kind, or
the file's own converter refusals. A file that converted to a table cannot pass as a graph export:
it gets one `input-kind` refusal naming the format, its accepted kinds and the converted kind. The
reading additionally carries `converted`, `refused` and total `bytes`. `batchConvertComponent`
draws the closed summary (tenant, format, variant, files, converted, refused, bytes, one badge per
file position `file N: source → target` or `refused`; file names, exported text and refusal
details stay outside the tree). `renderBatchConvertPage` prints the summary and one row per file
with its escaped name, target badge, variant, bytes, media type and the artifact inside a
`<details>` block truncated to 2,000 characters with a note; the studio links `/batch-convert`.
Routes: `GET`/`POST /batch-convert` and `POST /api/batch-convert` (the same named 400s as the
batch reader plus `batch convert needs a "format" field`, `format "…" is not exported by
cortex-io` and `format "…" has no variant "…"`).

#### Batch archive

`batchConvertArchive(reading)` turns the converted files of a reading into one ZIP archive:
members come only from files that converted, in batch order, named from the uploaded file's base
name (any directory part dropped) with the export's own extension, so `dir/a.txt` exported as
Turtle becomes `a.ttl`, and colliding names are numbered `a-2.ttl`, `a-3.ttl`; a reading with no
converted file throws `batchConvertArchive needs at least one converted file`. `src/zip.ts` is
the writer underneath (`zipStore(entries)`): stored members only (method 0, no deflate — the
exported text is already bounded by the request body cap and the portal ships no compressor),
CRC-32 per member, UTF-8 names with flag bit 11, a fixed DOS timestamp (1980-01-01 00:00) and
caller order, so the same entries produce the same bytes; names must be non-empty and unique,
at most 65,535 entries and 65,535-byte names, each refused by name.

The archive is a download, not a page: `?archive=zip` on `POST /api/batch-convert` or the form's
`archive=zip` checkbox on `POST /batch-convert` answers `application/zip` with
`Content-Disposition: attachment; filename="batch-<format>.zip"`, `content-length`,
`x-cortex-export-format` and `x-cortex-export-variant`. The query flag wins over the form field;
any value other than `zip` (empty form field means no archive) is a 400 `archive must be "zip"`,
and a batch with nothing converted answers 422 `the batch has no converted file to archive`.

### Batch validation

`readValidationBatch(shapes, data, tenant?)` validates one SHACL shapes upload against many data
uploads through the RDF syntax table: the shapes graph is decoded and read once, each data file is
decoded on its own, and `runBatchValidation` (the pure half `validationBatchOf` exposes for
decoded inputs) folds and validates each one, so a data file that cannot be decoded or does not
fold to a graph is one refused entry rather than a failed batch. A shapes upload that cannot be
decoded fails the whole batch with the mapped `shapes:` refusals. The reading carries the shapes
format and count, the unread predicates, the per-file entries (verdict, results, focus census or
refusals) and the totals `conformed`, `refused` and `results`; an empty data list, one past the cap
or a bad upload shape throws. `batchValidationComponent` draws the closed summary; the page
`renderBatchValidationPage` prints the summary, one row per data file with its verdict badge,
decoded format and the results inside a `<details>` block, or the refusal list when the shapes
upload failed the batch. The studio links `/batch-validate`. Routes: `GET`/`POST /batch-validate`
and `POST /api/batch-validate`; the reader refuses a non-multipart body, a part without a
filename, a duplicate `shapes` part, a missing `shapes` file, no `data` file and more than 12 data
files by name.

`mergedValidationReportOf(reading, format)` folds a validated batch into one `sh:ValidationReport`
in Turtle or JSON-LD: `sh:conforms` is true only when every validated file conformed, every file's
results sit under one `sh:result` list with their blank-node labels prefixed per file (two files
with the same violation stay two result nodes), and each result names its upload through
`cortex:dataFile` (`https://agentix-e.github.io/cortex/ns#dataFile`). A shapes-level refusal and a
batch where no data file was validated answer `{ ok: false, reason }` rather than an empty graph.
The optional `format` field on `POST /batch-validate` selects the download: `turtle` or `jsonld`
returns the merged report (`batch-validation-report.ttl` / `.jsonld`, `x-cortex-export-format`),
`json` returns the reading as a JSON attachment (`batch-validation.json`), an empty or absent
field renders the page, and any other value is 400 `format must be "json", "turtle" or
"jsonld"`. A refused shapes graph or a batch with nothing validated answers 422 `batch validation
report refused: …`. The form carries a `format` select with those four choices.

### Per-file progress streams

A batch of twelve files is not one step, and `readBatch`, `batchConvert` and `readValidationBatch`
take an optional `onProgress` callback that fires two events per file in batch order:
`{ index, total, fileName, phase: 'start' }` before the file is read, converted or validated and
`{ index, total, fileName, phase: 'done', ok }` after, with `ok` the file's own verdict (`true`
when the file was accepted, converted or validated; `false` when it was refused, converted to the
wrong kind or failed to decode). A shapes upload that fails to decode ends a validation batch
before any data file starts, so no progress event is emitted for that batch. The callbacks never
change a reading: the return values of all three readers are the same with or without one.

The six batch routes (`POST /batch`, `/batch-convert`, `/batch-validate` and their `/api/`
counterparts) answer the same request as a Server-Sent Events stream when the client sends
`Accept: text/event-stream` (the type may be one of several accepted media types, with optional
parameters):

```
data: {"index":1,"total":2,"fileName":"good.ttl","phase":"start"}

data: {"index":1,"total":2,"fileName":"good.ttl","phase":"done","ok":true}

data: {"phase":"complete","reading":{…}}

```

The response is `text/event-stream; charset=utf-8`, `Cache-Control: no-cache` and
`X-Accel-Buffering: no`; frames are written as each file starts and finishes, so a client sees the
batch progress before the last file is done, and the response closes after the single `complete`
frame carrying the whole reading (the same object the JSON route returns under its key). A
validation batch whose shapes upload fails answers with a single `complete` frame whose reading has
`ok: false` and the shapes refusals.

Two combinations are refused with a 400 before anything streams: a progress stream and an archive
download together (`a progress stream cannot be combined with an archive`) on the convert routes,
and a progress stream and a `format` export together (`a progress stream cannot be combined with a
"format" export`) on `POST /batch-validate`. A request without `Accept: text/event-stream` gets
exactly the HTML, JSON or attachment answer it always got. The browser pages stay script-free
(`default-src 'none'`, `script-src 'none'`), so the stream is the API surface for a CLI or a script
client rather than a page script.

## Scoped credentials, tenant marking and rate limits

`PortalCredential` carries two optional fields. `scopes` (`'read'` / `'write'` / `'decide'`,
default all three) limits the credential to the band of the surface it names: `GET` and `HEAD`
need `read`, the decision routes (`/api/approvals/<id>/decisions`, `/proposals/<id>/decisions`
and `/api/proposals/<id>/decisions`) need `decide`, and every other method needs `write`; a
missing scope answers `403` with `{ error: 'the credential lacks the "write" scope' }` (or
`"read"` / `"decide"`). `tenant` is the label every
ingestion through that credential is marked with; when it is absent or blank the user name is used,
and an open server without `auth` reads as `portal`. `authenticatePortal(auth, header)` resolves
`{ user, tenant, scopes }`, `authorizePortal` stays as its boolean form, `hasPortalScope` answers
membership, and `DEFAULT_PORTAL_SCOPES` names the fallback list. The readers (`readUpload`,
`readChunks`, `readValidation`, `convertUpload`, `readBatch` and the format readers) take an
optional tenant argument resolved through `portalTenant` (`src/tenant.ts`), and their accepted
readings carry the resolved `tenant`; the server passes the authenticated identity's tenant on
every route.

`src/node/limits.ts` exports `createRateLimiter(limits, now?)`, a per-key fixed window over
`{ requests, windowMs }`: the first `requests` calls inside a window are admitted with the
remaining budget, the next answers `{ allowed: false, retryAfterSeconds }` (whole seconds until the
slice ends, never zero), and the window slides from the caller's first request rather than a clock
boundary. A non-positive or non-integer count and a non-positive or non-finite window throw at
construction. `PlaygroundServerOptions.limits` applies the limiter to every route keyed by the
authenticated user (or `anonymous` without a gate); a refused request answers `429` with a
`Retry-After` header and `{ error: 'rate limit exceeded' }`. `PlaygroundServerOptions.limiter` is
a host-injected `RateLimiter` port that replaces the per-process limiter built from `limits`: a
host running several server processes passes a limiter backed by shared state so the budget is
one across them. The portal ships no shared backend of its own.

## Validation report download

`POST /validate` accepts a `format` field in its multipart body. `format=json` answers the
validation reading as `application/json` with `Content-Disposition: attachment;
filename="validation-report.json"` (`{ validation }`); `format=turtle` and `format=jsonld` write
the kernel's report graph (`reportQuads` from `@agentix-e/cortex-core/ontology`) through
`exportKnowledge` as `validation-report.ttl` (`text/turtle`) or `validation-report.jsonld`
(`application/ld+json`) with a `Content-Disposition: attachment` header and
`x-cortex-export-format`, answering 422 with the named refusals when either upload is refused;
any other value renders the HTML report page. `VALIDATION_REPORT_FORMATS` names the two RDF
formats, `validationReportOf(shapes, data, format, tenant?)` is the pure projection (it throws
`readValidationReport needs format turtle or jsonld` on an unknown format and refuses a non-graph
input with `shapes-not-a-graph` / `data-not-a-graph`) and `readValidationReport` is the validated
reader. The report carries the credential's tenant label.

## Tenant-level card and approval queue storage

The durable stores are files: `src/node/tenant-file.ts` exports `tenantFile(file, tenant)`, which
keeps the configured path for the `portal` tenant (or a blank tenant) and maps any other tenant
to `${file}.${base64url(tenant)}.json` — an injective, filesystem-safe encoding, so two tenants
never share a file and no label escapes the directory. `QueueStore.forTenant(tenant)` and
`CardStore.forTenant(tenant)` open that file through the same readers, and the server resolves
the authenticated identity's tenant once per request, so every card and approval route reads and
writes that tenant's file and a decision on another tenant's ask answers 404.

## SPARQL workbench and the QueryPort binding

`cortex-core/ontology` declares `QueryPort`; the Node entry implements it with `oxigraph` (one
package, no transitive dependencies). `sparqlOverText` parses the data graph text into core quads,
answers through the port, and refuses an unprojectable term with `unsupported`; RDF 1.2 triple
terms are projected as core triple terms. `GET /sparql` renders the form, `POST /sparql` the
result page (table, ASK boolean or CONSTRUCT statements); `POST /api/sparql` accepts JSON
`{ query, data?, format?, maxRows? }` with `format` one of `turtle`, `ntriples`, `nquads`, `trig`
and answers `{ sparql: { kind, variables, rows } | { kind, boolean } | { kind, count, quads } }`;
a refusal answers 400 `sparql refused (syntax|unsupported|limit): …`.

## The SHACL-JS runtime and the JsPort binding

`cortex-core/ontology` declares `JsPort` and never runs JavaScript itself; the Node entry ships the
reference runtime, `createNodeJsPort({ libraries, timeoutMs? })`, built on `node:vm`. Every call
gets a fresh context holding only ECMAScript built-ins plus the SHACL-JS API (`TermFactory`,
`$data`, `$shapes`, `SHACL`): there is no `process`, `require`, `fetch`, `Buffer` or `console`, and
no state survives between calls. `timeoutMs` (default `DEFAULT_JS_TIMEOUT_MS = 1000`) covers both
loading the script closure and invoking the function, so a script that spins is answered with a
named `exception` refusal (`the script timed out after <n> ms`). Script text is never fetched and
never read from disk: every `sh:jsLibraryURL` must be registered in `libraries`, and an
unregistered URL (including a prototype key such as `toString`) is refused with `code: 'library'`.

The runtime maps the SHACL-JS JavaScript API (§3) onto core terms: frozen `NamedNode` (`uri`),
`BlankNode` (`id`) and `Literal` (`lex`, `language`, `datatype`) objects with `isURI()`,
`isBlankNode()`, `isLiteral()` and `equals()`; `TermFactory.namedNode`, `blankNode(id?)` (a minted
id is `jsc1`, `jsc2`, … per call) and `literal(lex, languageOrDatatype?)` (default `xsd:string`, a
language tag gives `rdf:langString`, a named node gives the datatype); `$data.find(s, p, o)` as a
synchronous iterator with `next()`/`close()`. `$shapes` is the uploaded shapes graph for a
constraint, target or rule (the portal hands the shapes quads to the kernel), and `undefined`
during a `sh:JSFunction` call, which SHACL-JS §8.2 defines as having no `$shapes`.
`SHACL.nodeConformsToShape(node, shape)` answers through the kernel's §3.4 entry point, so a script
spawns a nested validation over the same shapes and data graphs; the kernel refuses an unknown
shape and bounds nesting at 32, and the refusal reaches the report as a named `exception`. Where the
contract carries no callback (a standalone `callJsFunction`, or a request built by hand without one)
the global throws instead of answering a wrong `false`. A triple term has no SHACL-JS term object:
bound to a function it is refused with `code: 'unsupported'`, and inside `$data` it surfaces as an
`exception`.

`startPlaygroundServer` and `createPlaygroundHandler` accept `jsPort?: JsPort`, threaded to every
route that reaches `validateShapes` or `executeRules`. `validationOf`, `readValidation`,
`validationReportOf`, `readValidationReport`, `validationBatchOf` and `readValidationBatch` take an
optional `jsPort` after `queryPort` (`readValidationBatch(shapes, data, tenant?, queryPort?,
jsPort?, onProgress?)` keeps its `onProgress` last), and `inferenceOf`/`readInference` do the same
for rules. With no `jsPort` bound the portal behaves as before and every JavaScript check reports
the named `no JavaScript port is bound` failure.

`tools/playground-server.mjs` binds `createNodeJsPort` by default, so the portal a person starts
from the CLI runs uploaded `sh:js`, `sh:JSTarget`, `sh:JSValidator` and `sh:JSRule` declarations.
Its libraries come only from repeated `--js-library URL=PATH` flags — the operator's registration
table, read once at startup; the CLI never fetches a URL or opens a path named inside an upload
(pySHACL's loader does both through `urllib`/`open()`). A URL not registered that way answers
`sh:js on <shape> was refused (library): no script is registered for <url>`; an entry missing `=`,
with an empty URL or path, registered twice or pointing at an unreadable file exits 2 with a named
reason and the usage line. `--live` passes the same port to the `/live` page's server.

```ts
import { createNodeJsPort, openQueueFile, startPlaygroundServer } from '@agentix-e/cortex-playground/node';

const store = openQueueFile('/tmp/cortex-playground-queue.json');
const jsPort = createNodeJsPort({
  libraries: {
    'https://example.test/age.js': 'function checkAge($this, $value) { return $value >= 18; }',
  },
  timeoutMs: 250,
});
const server = await startPlaygroundServer({ tiles: [], approvalKey: 'host-held-key', store, jsPort });
await server.close();
```

The browser page binds no port and imports nothing from `node:vm`; a host that prefers its own
sandbox — a worker thread, a child process or a remote service — implements the same `JsPort`
contract and passes it the same way.

## Terminal-host model providers and multi-turn questions

`createDefaultProposer` reads `DEEPSEEK_API_KEY` (optional `DEEPSEEK_MODEL`, `DEEPSEEK_BASE_URL`)
and builds the proposer with `cortex-ai`'s OpenAI-compatible client; the handler uses it by
default and still accepts an explicit `proposer` or `env` (pass `env: {}` to pin the no-provider
path). `POST /api/ask` takes `{ question, passages, history? }`, ranks the passages, asks the
proposer with the conversation history and checks the reply through `proposalOf`; it answers
`{ ask: { question, answer, citations, history } }`, 503 without a provider, 422 on no-match or a
refused reply, 502 on a provider error.

## Batch validation archive

`POST /batch-validate` accepts `format=zip` as well and answers
`batch-validation-report.zip`, a stored deterministic archive of
`batch-validation-report.ttl`, `batch-validation-report.jsonld` and `batch-validation.json`.
A shapes refusal or a batch with no validated file answers 422 `batch validation archive refused: …`.

## OpenUI Lang over the closed component catalogue

`src/openui.ts` reads OpenUI Lang (thesysdev/openui's line-oriented generative-UI notation) into the
catalogue `src/components.ts` already owns, so an agent-written page carries no second vocabulary.
One assignment per line, `#` comments and blank lines ignored:

```
root = panel(title="Capability snapshot", children=[tests, status])
tests = metric(label="Tests", value="12,600")
status = badge(text="parked", tone="gap")
```

`id` is `[A-Za-z_][A-Za-z0-9_]*` and is assigned once; the component name is matched against the
catalogue case-insensitively; a prop is a double-quoted string (`\\` and `\"` escapes), `true`,
`false`, or a `[id, ...]` `children` list (structural, not a catalogue prop); references resolve
after the whole program is read, so a parent may precede its children, and a missing id or a cycle
is named with the line that holds the reference. `renderOpenUi(source)` returns
`{ ok: true, tree, html, nodes }` or `{ ok: false, problems }`: syntax problems carry their line,
catalogue refusals (`unknown-kind`, `missing-prop`, `bad-enum`, `unexpected-prop`, `bad-prop-type`,
`unsafe-text`, `children-not-allowed`, `too-deep`, `too-many-nodes`) are reported with line 0 and
the refusal's own vocabulary, and a program with any problem renders no HTML at all. `GET /openui`
serves the form pre-filled with `OPENUI_EXAMPLE`, `POST /openui` renders the page (`OpenUI: N
component(s)` plus the catalogue HTML, or a `Refused` list of `line N: detail` rows); a blank
`source` field answers 400; the studio navigation links `/openui`.

## SHACL 1.2 inference rules and the derivation diagram

`src/inference.ts` reads a shapes upload and a data upload through the validation page's RDF syntax
table, folds both graphs with its mapping (a non-graph upload is refused as `shapes-not-a-graph` or
`data-not-a-graph`), reads the shapes graph and runs its rules with `executeRules(..., { trace:
true })`. `readInference(shapes, data, tenant?, queryPort?)` is the decode-and-run entry point and
`inferenceOf(shapes, data, tenant?, queryPort?, jsPort?)` the pure half over decoded inputs (with no
`JsPort` bound, a `sh:JSRule` reads with `kind: js` and fails by name as unexecuted; pass
`createNodeJsPort(...)` to run it); `keyText`
unwraps the kernel's term keys for display (`I<…>`, `B_:…`). The accepted reading carries the
declared rules (kind — `sparql`, `triple` or `js` for a `sh:JSRule` — layer, order, run-once,
conditions, expected predicates, problem), the rule
and rule-set counts, layers, applications (rule, layer, order, pass or run-once, focus or global,
added triples), inferred, derived and temporary triples, failures and unread shape predicates.
`inferenceComponent` is the closed summary tree (metrics and verdict badges); `renderInferencePage`
prints the rules, failed checks, applications and triple lists with every term escaped;
`renderInferenceFormPage` is the upload form. Routes: `GET`/`POST /infer` (HTML page, or an
`inference.json` attachment with `format=json`), `POST /api/infer` (`{ inference }`), and a studio
link.

`src/inference-svg.ts` draws the derivation as a server-rendered SVG (`inferenceDiagramOf`): one
row per application connecting the rule's local name, its `layer·order·pass` schedule (`once` for
`sh:runOnce`), the focus node (or `global`) and the first triple that application added (`+N` when
it added more, `none` for a no-op pass). At most `MAX_DERIVATION_ROWS` = 16 rows are drawn; the
caption and the SVG description state the full counts (applications, layers, inferred, derived,
temporary, failures, unread predicates) and the cap when rows are omitted. The diagram is framed as
a `<figure>` above the lists on `/infer`; no script runs and source text is escaped.

## Observability page and bounded buffer

`src/observability.ts` is the playground's exporter for the core telemetry contract: a bound per
signal (`capacity`, default 256), a snapshot of the most recent spans, metrics and logs, and the
dropped counts that say how many older records were evicted. `createObservabilityBuffer({ capacity?,
attributes?, clock?, random? })` returns `{ capacity, telemetry, sink, snapshot(), clear() }`; pass
`telemetry` into `CortexMemory` or `IngestionPorts.observer` and `sink` into a host's own
`createCortexTelemetry` call. Capacity must be a positive integer.

The pure helpers are `filterSnapshot(snapshot, { signal?, name?, key?, value?, status? })` (exact
match; a metric or log dimension may live in its attributes or in its host `scope.attributes`) and
`aggregateMetrics(metrics, { name?, key? })`, which groups equal metric names or one dimension's
values into `{ group, count, sum, min, max }` rows sorted by group.

`GET /observability` renders the no-script page from the snapshot: buffer summary, a GET filter
form (`signal`, `name`, `key`, `value`, `status`, `agg`, `group`), the aggregated metric table, and
the metric, span and log tables with every value escaped. `GET /api/observability` returns the raw
snapshot as JSON. `createPlaygroundHandler` accepts an optional `observability` buffer; absent, the
routes answer with an empty buffer. The studio navigation links the page.

## Memory consolidation workbench

`src/consolidation.ts` runs core's `consolidate()` over a JSON snapshot and reads the store back
through the same graph, so the workbench is a view of the memory stage without a script or a
client. A snapshot is `{ now, memories, accesses?, forgettingThreshold?, decay? }`; each memory
needs `id`, `stability` (> 0), `difficulty` ([1, 10]) and `lastAccessedAt`, and may carry `content`,
`value`, `confidence`, `sourceTrust` (all three in [0, 1]), `source`, `type`
(`episodic | semantic | procedural`), `tags` (string array), `createdAt` and `reads` (a non-negative
integer). An access is `{ memoryId, outcome, at, coactiveWith? }`. Validation is field-by-field
with named refusals: `malformed-json`, `not-an-object`, `invalid-now`,
`invalid-forgetting-threshold`, `invalid-decay`, `invalid-memories`, `invalid-accesses`,
`invalid-memory`, `invalid-memory-field`, `duplicate-memory-id`, `invalid-access`,
`invalid-access-field`, `unknown-memory` and `unknown-coactive-memory`, with the offending path in
the detail; structural refusals are reported before memory entries, and memory entries before
accesses, so one snapshot never hides the next problem behind an earlier one.

`consolidationOf(fileName, text, tenant)` is the pure half and `readConsolidation(fileName, bytes,
tenant?)` the byte entry the Node server calls; both return `{ ok: true, ... }` with the tenant,
file name, `now`, the effective `forgettingThreshold` (`null` for the kernel default) and `decay`
flag, the memory and access counts, `retained`, `strengthened`, `forgotten`, `decayedEdges`, one row
per memory (`stability`, `difficulty`, `retrievability`, `lastAccessed` before and after, and
`forgotten`) and one deduplicated `{ a, b, weight }` row per edge (`coactiveWith` pairs, self pairs
skipped, weight read after the decay pass), or `{ ok: false, refusals }`.

`consolidationComponent(reading)` is the closed summary tree (memories in and out, forgotten,
accesses, strengthened, edges, edges removed by decay, the threshold as `kernel default` or its
number, and whether edge decay ran; the badge says `nothing forgotten` or `N forgotten`, and a
refused snapshot gives `refused` plus one `refused: <reason>` row per refusal).
`consolidationDiagramOf(reading)` draws the four-column SVG (`memory`, `retrievability before`,
`after`, `outcome`) with one bar per retrievability value clamped to the bar width, an empty bar
and `forgotten` verdict for a forgotten memory, at most `MAX_CONSOLIDATION_ROWS` = 16 rows and a
caption stating the full counts and the cap. `renderConsolidatePage` prints the summary, the
figure, the memories and the edges (every value escaped) or the refusal list;
`renderConsolidateFormPage` is the upload form. Routes: `GET`/`POST /consolidate` (HTML page, or a
`consolidate.json` attachment with `format=json`), `POST /api/consolidate?name=`
(`{ consolidation }`), and a studio link.

### Consolidation schedules

A snapshot that carries `steps` instead of `now` is a schedule: `{ memories, steps,
forgettingThreshold?, decay? }`, where `steps` is a non-empty array of `{ now, accesses? }` objects
whose times never decrease. `consolidationScheduleOf(fileName, text, tenant)` and
`readConsolidationSchedule(fileName, bytes, tenant?)` run the kernel once per step on the same
store and graph, so a memory forgotten at one step is absent from every later step;
`isConsolidationSchedule(bytes)` tells the two uploads apart by the presence of a `steps` property
(malformed JSON and non-objects answer `false` and keep the snapshot reader's own refusals).
Validation reuses the snapshot rules — the option fields, the memories and each access, with
`steps[i].accesses[j]` paths in the detail — and adds `invalid-steps`, `invalid-step`,
`invalid-step-time`, `non-monotonic-step-time` and `invalid-step-accesses`.

An accepted schedule reading carries the tenant, file name, effective threshold and decay flag, the
memory count, the summed `totalAccesses` and `skippedAccesses` (an access naming a memory an
earlier step already forgot is skipped by the kernel, and `applied` counts only what the kernel
strengthened), `survived`, `everForgotten`, `survivors` in final store order and one row per step:
`now`, `accessCount`, `applied`, `skipped`, `retained`, `forgotten`, `decayedEdges`, that step's
deduplicated `edges` weighted after its decay pass and the per-memory before/after `memories` of
that step.

`consolidationScheduleComponent(reading)` is the closed summary tree (steps, memories in, survived,
forgotten, accesses, accesses skipped, edges removed by decay summed over the steps, the threshold
as `kernel default` or its number, whether edge decay ran, and the `all retained` or `N forgotten`
badge; a refused schedule gives `refused` plus one `refused: <reason>` row per refusal).
`consolidationScheduleDiagramOf(reading)` draws the survivor curve: one column per step on a track
of the initial memory count, a retained bar, a red cap and `-k` label for the memories that step
forgot, the day offset `+Xd` under each column and a `<title>` carrying the step's counts; at most
`MAX_SCHEDULE_STEPS` = 24 columns are drawn and the caption states the omitted count, and a snapshot
without memories draws empty tracks instead of dividing by zero. `renderConsolidateSchedulePage`
prints the summary, the figure, one block per step (the counts line, the memory rows and the edge
rows) and the survivor list, or the refusal list. `POST /consolidate` sends an upload with `steps`
to the schedule reading (HTML page, or a `consolidate-schedule.json` attachment with `format=json`)
and `POST /api/consolidate?name=` answers `{ schedule }`.

## Session and proactive view

`sessionListComponent`, `sessionSummaryComponent`, `proactiveStateComponent` and
`sessionViewComponent` render the read-only session continuity view as closed component trees. They
consume stored summaries, recalled evidence and open loops and carry counts, closed status names
and bounded identifiers only; a missing dataset becomes a gap badge, and no decision logic or store
access lives in the portal. Every tree produced from any input passes `validateComponent`.

`readSessionPanel` and the `/sessions` route put that view in the browser over a posted transcript.
`GET /sessions` renders a no-script multipart form: session id, turns as `role | text`, optional
open loops as `status | text` and recalled evidence as `session id | ordinal | score`, plus a
checkbox for the degraded badge. `POST /sessions` parses each line (1-based line numbers in every
refusal), recomputes the summary with `summarizeSession` — extractive text under the 1,200-character
budget and a deterministic SHA-256 digest over the turns — and renders the session list panel, the
combined continuity view and the recomputed summary text with its full digest. Malformed turn, loop
or evidence lines and a refused session id (blank, email-shaped or credential-shaped) are 400 with
the reason named; the reader returns `{ ok, panel | reason }` rather than throwing. The studio
navigation links to the page. Nothing is stored and no model is called.

## Proactive replay

`replayProactive` runs the pure proactive decision cascade over a script of open loops and
observations without a store, a clock or a model: each step calls `decideProactive` and, on a
`speak`, records the spoken ledger entry and applies the `speak` transition to the winning loop so
the rest of the replay sees what a stored session would see. `GET /proactive` renders a no-script
form (session id, one loop per line, one observation per line, confidence and overlap thresholds)
and `POST /proactive` renders one row per step with status, reason, intention, score and digest
prefix plus the silence counts by reason; a blank loop or observation list, a threshold outside
[0, 1] and a refused session id (blank, email-shaped or credential-shaped) are 400 with the
reason named. `renderProactiveReplayFormPage` and `renderProactiveReplayPage` build the two
documents, and the studio navigation links to the page. The replay always runs with the switch on
and without `dueAt`, so `switch-off`, `expired`, `not-due` and `already-spoken` are not reachable
through it even though their counts are displayed.
