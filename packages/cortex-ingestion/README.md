# @agentix-e/cortex-ingestion

Anchored, format-agnostic extraction into `cortex-core`'s pure knowledge and ontology kernels.

Cortex separates two things that most pipelines fuse: deciding what a source _means_, and getting a
source into a shape a decision can be made about. This package is the second half. It decodes a
source's bytes into chunks with code-point spans, binds each chunk to a physical anchor (the source
digest, the graph, the file, the span), profiles tables from decoded row cells, and refuses — by
name — anything it will not hand on.

## What it does not do

It does not judge. No licensing, no admissibility, no contradiction resolution, no shape validation
happens here; those are pure functions in `@agentix-e/cortex-core` and `@agentix-e/cortex-core/ontology`.
A decoder that "cleans up" a value before anchoring it would make the evidence unreproducible, so
no decoder does.

## Install and use

```bash
pnpm add @agentix-e/cortex-ingestion @agentix-e/cortex-core
```

```ts
import { ingest } from '@agentix-e/cortex-ingestion';

declare function readBytes(uri: string): Promise<Uint8Array>;

const outcome = await ingest(
  { uri: 'lake/orders.csv', tenant: 'T', workspace: 'W' },
  { readSource: async (ref) => readBytes(ref.uri) },
);
if (outcome.ok) {
  const bundle = outcome.bundle; // chunks, anchors, table profile, refusals
  // hand bundle.chunks to cortex-core's kernels; every chunk carries { span, text, cells }
} else {
  console.error(outcome.refusals); // named reasons, never a throw
}
```

## Handing a bundle to the ontology kernels

`assembleLearning(bundle, config)` runs gate 1's document declaration and the ontology learning
chain in one call: `declareDocuments` → `extractCandidates` → `declareTypeSpace` / `typeClaims` →
`discoverEdges` → `cueProposal` → `admitLearning`. Every declaration is the caller's — stopwords,
the type space, the edge rules, and an optional external `proposal` — and a refusal names the stage
that produced it (`documents`, `candidates`, `types`, `rules`, `admission`) with the kernel's own
problem list or reason.

```ts
import { assembleLearning, ingest } from '@agentix-e/cortex-ingestion';
import type { EdgeRule, TermType } from '@agentix-e/cortex-core/ontology';

declare function readBytes(uri: string): Promise<Uint8Array>;

const types: readonly TermType[] = [
  { id: 'enzyme', label: 'Enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
];
const rules: readonly EdgeRule[] = [
  { id: 'is-kind-of', kind: 'subsumption', relation: 'rdfs:subClassOf', cues: ['is a kind of'] },
];

const outcome = await ingest(
  { uri: 'lake/enzymes.md', tenant: 'T', workspace: 'W' },
  { readSource: async (ref) => readBytes(ref.uri) },
);
if (outcome.ok) {
  const learned = assembleLearning(outcome.bundle, {
    candidates: { stopwords: ['is', 'a', 'kind', 'of'] },
    types,
    rules,
  });
  if (learned.ok) {
    // learned.learning.report.terms / .subsumption / .relations; fabricated is the literal 0
  } else {
    console.error(learned.refusal.stage, learned.refusal); // named stage, kernel reason
  }
}
```

The stopword list is a declaration, not a convenience: with `of` and `kind` left out, `kind of
protease` becomes a typed multi-word key that consumes the `is a kind of` cue, and the edge
silently disappears. Declare the vocabulary your corpus should be read with.

## Grounding terms and compiling the declared model

`assembleGrounding(ids, mentions)` runs the grounding chain: `declareIds` over the caller's closed
identifier set, then `groundMentions` over the mention batch. A refusal names the step that refused
(`ids` carries the kernel's `IdProblem[]`, `mentions` the `not-a-list` reason). `termMentions(report)`
reads a `LearningReport`'s admitted terms as surfaces — the spellings the corpus carried, not the
folded keys — so the report's `index` is the index in `report.terms` and every surface comes back
byte for byte. `fabricated` is the kernel's literal `0`, and an ambiguous label is held with every
candidate identifier named, never guessed.

The other two gate 1 calls are seams here too: `compileDeclaredOntology(document)` compiles a
declared `OntologyDocument` into class shapes and a fingerprint (order-independent), and
`foldDeclaredQuads(quads, policy)` folds host-held graph quads into one canonical triple set with
its per-graph provenance, or refuses any non-default graph under `'refuse'`. The policy is a
required argument: folding a named graph silently is the failure the `refuse` policy exists to make
visible.

```ts
import {
  assembleGrounding,
  compileDeclaredOntology,
  foldDeclaredQuads,
  termMentions,
} from '@agentix-e/cortex-ingestion';
import type { LearningReport, OntologyDocument } from '@agentix-e/cortex-core/ontology';

declare const report: LearningReport;

const model: OntologyDocument = {
  id: 'urn:onto:enzyme',
  classes: [{ id: 'urn:onto:Enzyme', label: 'Enzyme' }],
  properties: [
    {
      id: 'urn:onto:mass',
      kind: 'datatype',
      domain: 'urn:onto:Enzyme',
      range: 'http://www.w3.org/2001/XMLSchema#double',
      maxCount: 1,
    },
  ],
};
const compiled = compileDeclaredOntology(model); // compiled.shapes.shapes, compiled.fingerprint

const grounded = assembleGrounding(
  [{ id: 'urn:enzyme:kinase', label: 'kinase', aliases: ['kinase domain'] }],
  termMentions(report),
);
if (grounded.ok) {
  // grounded.grounding.report.grounded / .held; fabricated is the literal 0
} else {
  console.error(grounded.refusal.stage, grounded.refusal); // 'ids' or 'mentions'
}

const folded = foldDeclaredQuads([], 'refuse'); // reading.refused ? reading.reason : reading.provenance
```

## Checking a unit and closing quads

Gate 2 and gate 3 are seams here too, and both hand every verdict to the kernel.

`assembleConsistency(input)` checks a declared `KnowledgeFrame` with its facts and edges fact by
fact (`checkFact`), edge by edge (`checkEdge`), and then as one unit (`buildKnowledgeUnit`). The
element pass reports **every** finding in one answer — the kernel's own problem attached to the id
of the element that produced it — so a reviewer fixes a twelve-fact card once instead of twelve
times. The unit reading runs only when both element lists are empty; it is the authority on what
no single element can know: duplicate ids, a fact not grounded in its frame, an unrecorded
borrowing, and a marker the sentence stated that neither a fact scoped nor an edge licensed.
`policy` is a required argument (`strict` refuses a lost marker, `record` returns it in
`unresolved`): a report that does not name its reading cannot be compared. `checkEdge` reads the
kernel's licence table itself, so `licensedEdgeTypes` is reached through it rather than wrapped.

`materializeDeclaredClosure(quads, options)` materialises the OWL 2 RL fixpoint and keeps the seed
fingerprint beside the closure fingerprint, so "asserted different" and "entailed different" are
two separate readings. `onTruncated` is required: `report` keeps a closure whose quadratic datatype
rule compared only a prefix of the pairs (visible in `datatypePairs.truncated`), `refuse` returns
the kernel's named reason instead. `diffDeclaredDocuments(from, to)` diffs two declared
`OntologyDocument`s in the kernel's fixed order and reports both compiled fingerprints, computed
through `compileDeclaredOntology` so a diff names the same versions a compiled model does.

```ts
import {
  assembleConsistency,
  diffDeclaredDocuments,
  materializeDeclaredClosure,
} from '@agentix-e/cortex-ingestion';
import type { KnowledgeEdge, KnowledgeFact, KnowledgeFrame } from '@agentix-e/cortex-core';
import type { OntologyDocument, Quad } from '@agentix-e/cortex-core/ontology';

declare const frame: KnowledgeFrame;
declare const facts: readonly KnowledgeFact[];
declare const edges: readonly KnowledgeEdge[];

const checked = assembleConsistency({ frame, facts, edges, policy: 'strict' });
if (checked.ok) {
  // checked.unit.facts / .edges / .unresolved (empty under strict)
} else {
  console.error(checked.refusal.facts, checked.refusal.edges, checked.refusal.unit);
}

declare const quads: readonly Quad[];
const closed = materializeDeclaredClosure(quads, { onTruncated: 'refuse' });
if (closed.ok) {
  // closed.assembly.seedFingerprint and closed.assembly.closure.fingerprint
} else {
  console.error(closed.reason); // named truncation refusal, never a silent partial closure
}

declare const before: OntologyDocument;
declare const after: OntologyDocument;
const diff = diffDeclaredDocuments(before, after); // diff.from, diff.to, diff.changes
```

## Checking shapes and planning answers

Gate 4 and gate 5 follow the same rule: the kernel decides and the seam keeps the reading visible.

`assembleShapeCheck(data, shapes, options)` reads the shapes graph and validates the data against
it. `onUnreadShapes` is required: `report` returns the report with the predicates the reader did
not interpret in `unread`, `refuse` returns a named refusal instead of a `conforms` that covers less
than the graph declared. The report is the kernel's `ValidationReport` verbatim, so `focusCensus`
travels with the boolean and `conformanceDisallows` narrows conformance without rewriting the
findings.

`compileDeclaredMetric`, `chooseDeclaredTier`, `admitDeclaredOperation` and `assembleAnswerPlan`
return the kernel's own `MetricCompilation`, `TierChoice`, `OperationDecision` and `AnswerPlan`
unchanged. The three single calls let a gate run and be measured on its own; the plan is the one
place the escalation rule lives — a denied or uncompilable metric is refused and is never an
invitation to try a cheaper tier for the same actor.

```ts
import {
  admitDeclaredOperation,
  assembleAnswerPlan,
  assembleShapeCheck,
  chooseDeclaredTier,
  compileDeclaredMetric,
} from '@agentix-e/cortex-ingestion';
import type {
  Actor,
  CatalogSnapshot,
  CompilationCapability,
  CompiledModel,
  Grant,
  MetricDefinition,
  Question,
  Quad,
} from '@agentix-e/cortex-core/ontology';

declare const data: readonly Quad[];
declare const shapes: readonly Quad[];
const checked = assembleShapeCheck(data, shapes, { onUnreadShapes: 'refuse' });
if (checked.ok) {
  // checked.assembly.report.conforms / .results / .focusCensus; checked.assembly.unread
} else {
  console.error(checked.reason); // the unread shape predicates, named
}

declare const definition: MetricDefinition;
declare const snapshot: CatalogSnapshot;
declare const model: CompiledModel;
declare const capability: CompilationCapability;
declare const question: Question;
declare const policy: readonly Grant[];
declare const actor: Actor;

const compiled = compileDeclaredMetric(definition, snapshot, model); // ok ? artefact : refusal
const tier = chooseDeclaredTier(question, capability); // metric | structured | agentic | no-tier
const decision = admitDeclaredOperation(policy, actor, 'orders', 'aggregate');
const plan = assembleAnswerPlan({ question, capability, snapshot, policy, actor });
// plan.ok ? tier plus artefact / relations / unresolved : named refusal (denied, metric-uncompilable, no-tier)
```

## Sealing a certificate and checking it

Gate 6 closes the chain. `assembleProposal({ id, document })` creates the kernel proposal whose
fingerprint is the **compiled** fingerprint of the declared document (so an approval cannot close
over bytes nobody compiled), and `decideDeclaredProposal` applies one event under a policy whose
`quorum` is required — zero must be written down rather than inherited from a default.
`assemblePairedGate` parses a declared pair list with `readPairs` and asks the kernel's paired gate
for the verdict in one answer. `certificateBindingsOf(evidence)` refuses any reading that did not
pass (consistency findings, an unread or non-conforming shapes graph, a paired verdict that did
not accept, a ledger whose chain does not verify) and otherwise derives the **nine scope bindings**
— tenant, workspace, source, document, closure, consistency, shapes, gate, ledger — each a digest
or content address. `sealCertificate(bindings, key)` signs `{version, bindings}` with
`signEvidence`; `verifyCertificate(certificate, key, expected?)` is the independent checker: it
takes `unknown`, checks all nine bindings, reports every missing binding, verifies the signature
and compares any expected bindings by name.

```ts
import {
  assemblePairedGate,
  assembleProposal,
  certificateBindingsOf,
  decideDeclaredProposal,
  sealCertificate,
  verifyCertificate,
} from '@agentix-e/cortex-ingestion';
import type {
  CertificateEvidence,
  ConsistencyOutcome,
  ShapeCheckOutcome,
} from '@agentix-e/cortex-ingestion';
import type {
  AuditLedger,
  OntologyDocument,
  PairedVerdict,
  Quad,
} from '@agentix-e/cortex-core/ontology';

declare const document: OntologyDocument;
const proposal = assembleProposal({ id: 'p-1', document }); // proposal.fingerprint = compiled fingerprint
const submitted = decideDeclaredProposal(
  proposal.proposal,
  { action: 'submit', actor: 'ada', at: '2026-12-26T18:00:00+08:00' },
  { quorum: 1 },
);

declare const pairs: unknown;
const gate = assemblePairedGate(pairs); // gate.ok ? gate.verdict : gate.problems

declare const consistency: ConsistencyOutcome;
declare const shapes: ShapeCheckOutcome;
declare const verdict: PairedVerdict;
declare const ledger: AuditLedger;
declare const seed: readonly Quad[];
const evidence: CertificateEvidence = {
  tenant: 'acme',
  workspace: 'insights',
  sourceHash: '0'.repeat(64),
  document,
  closureSeed: seed,
  consistency,
  shapes,
  gate: verdict,
  ledger,
};
const bound = certificateBindingsOf(evidence);
if (bound.ok) {
  const certificate = sealCertificate(bound.bindings, 'host-key');
  const checked = verifyCertificate(certificate, 'host-key', { tenant: 'acme' });
  // checked.ok ? checked.bindings : checked.problems
  void submitted;
  void gate;
}
```

## Built-in formats

| format       | chunk unit                                | cells                                    | notes                                                   |
| ------------ | ----------------------------------------- | ---------------------------------------- | ------------------------------------------------------- |
| `markdown`   | heading-delimited section (preamble kept) | —                                        | heading and level are labels                            |
| `csv`        | header + one per row                      | header → value                           | a row with the wrong field count is refused, not padded |
| `tsv`        | header + one per row                      | header → value                           | tab-delimited; same row rules as `csv`                  |
| `jsonl`      | one per object line                       | flat scalars; nested values as JSON text | an invalid line is refused by line number               |
| `transcript` | one per `role: text` turn                 | —                                        | role from the closed vocabulary is a label              |
| `html`       | one innermost block element               | —                                        | raw inner markup; `tag` (and `level` for headings) labels, `visibleText` for words |
| `xml`        | one leaf element (raw inner text)         | —                                        | `tag` and element `path` labels; one root, matched and terminated markup enforced |
| `eml`        | header block + one per text part          | —                                        | folded headers as `role: headers`; `text/plain` / `text/html` parts as `role: body`; other encodings or parts refused |
| `docx`       | one per non-blank paragraph               | —                                        | `role: paragraph`; spans address the paragraphs joined by LF; stored or deflate parts, 1,024-entry/16 MiB ceilings, no macros or styles |
| `xlsx`       | one per non-empty row of sheet 1          | column letters (`A`, `B`, …)            | `role: row`, `sheet: sheet1`; shared strings, inline strings, booleans and cached `<v>` values; first worksheet only, no styles or formulas |
| `pdf`        | one per page that carries text (`role: page`, `page: N`) | —                           | `%PDF-` header, object scan and object streams, page-tree order, `ASCII85Decode` / `FlateDecode` chains, text operators with `ToUnicode` CMap (Latin-1 fallback); encrypted, malformed or text-free documents refused (the last as `empty`) |
| `parquet`    | one per row (`role: row`, `id: row-N`)    | column name → printed value (`null` for undefined) | `PAR1` magic, Thrift Compact footer, flat schema, `PLAIN` and dictionary values, `UNCOMPRESSED` / `SNAPPY` / `GZIP`; nested, repeated or `INT96` columns, Data Page V2 and other codecs refused by name |
| `sql`        | one per statement (`symbol` for `CREATE`, `block` for `COMMENT ON`) | `CREATE TABLE`: column name → declaration text; view: name, query; index: name, table, columns, unique; enum: name, values; comment: target, comment | SQL DDL (`CREATE TABLE` / `VIEW` / `INDEX` / `TYPE … AS ENUM`, `COMMENT ON`); quoted identifiers, `--` and `/* */` comments; unsupported (`INSERT`, `SELECT`, `ALTER`, `DROP`, …) or malformed statements refused by name per statement |
| `turtle`     | one per triple (`symbol`)                 | —                                        | `@prefix`/`@base` and case-insensitive SPARQL `PREFIX`/`BASE`, IRIREF escapes checked against forbidden characters, prefixed names with internal `.`/`:`, `a`, `;`, `,`, blank nodes (internal dots) and empty `[]`, short strings, `^^` datatypes, language tags, numeric/boolean literals, a base seeded from an absolute source URI; labels carry the resolved `subject`, `predicate`, `object`, `objectKind` and optional `objectDatatype` / `objectLanguage`; long strings, collections, property lists and malformed statements refused by name |
| `ntriples`   | one per statement line (`symbol`)         | —                                        | `<iri>`, `_:label`, `"literal"` with `@lang`/`^^<datatype>`, optional whitespace between terms, internal dots in blank labels, `\u`/`\U` escapes; relative IRI, literal or non-IRI predicate, missing dot, trailing content and graph labels refused by name (`at line N`) |
| `nquads`     | one per statement line (`symbol`)         | —                                        | the N-Triples grammar plus an optional `<iri>` or `_:label` graph label recorded as `graph` / `graphKind` labels; a literal graph label refused by name |
| `trig`       | one per triple (`symbol`)                 | —                                        | the Turtle subset plus `GRAPH label { … }`, `label { … }` and `[] { … }` blocks (`graph` / `graphKind` labels), `GRAPH` without a label refused, unclosed block refused at the opening brace, trailing `;` before `}` accepted |
| `obo`        | one per `[Term]`/`[Typedef]`/`[Instance]` stanza (`symbol`), one `block` for the header | stanza tag → raw value | OBO Flat File 1.4: `!` comments, quoted `def`/`synonym` values, `is_a`, `relationship`, `is_obsolete` lifted into labels; unknown stanza, missing/duplicate `id`, unterminated quote or line without a colon refused by name (`at line N`) |

`html` chunks keep the raw inner markup their span names, so the evidence can be re-read; the words
a reader sees come from `visibleText`:

```ts
import { htmlAdapter, visibleText } from '@agentix-e/cortex-ingestion';

const chunk = {
  id: 'p-1',
  kind: 'block' as const,
  span: { start: 3, end: 26 },
  text: 'Hello <em>world</em>',
  labels: { tag: 'p' },
};
const words = visibleText(chunk.text);
void htmlAdapter;
void words;
```

`xml` reports each innermost element as a chunk with `tag` and `path` labels (`catalog/book/title`),
and `eml` reports the folded header block plus every `text/plain` or `text/html` part, with the part
number for multipart messages; both keep the raw slice their span addresses and refuse malformed
markup, a non-identity transfer encoding or a non-text part by name:

```ts
import { emlAdapter, xmlAdapter } from '@agentix-e/cortex-ingestion';

const bytes = new TextEncoder().encode('<catalog><book><title>Atlas</title></book></catalog>');
const xml = xmlAdapter.decoder?.decode(
  { ref: { uri: 'catalog.xml', tenant: 'T', workspace: 'W' }, bytes },
  { sourceHash: 'h', graph: 'g' },
);
const path = xml?.chunks[0]?.labels?.['path'];
void path;
void emlAdapter;
```

`docx` reads `word/document.xml` out of an OOXML zip: the package carries its own raw-inflate and
central-directory reader (pure functions, no `node:zlib`, so the same decoder runs in a browser),
concatenates each paragraph's `w:t` runs with `w:tab`/`w:br`, decodes XML character references and
reports every non-blank paragraph as one block with a `role: paragraph` label. Headers, footers,
comments, tracked deletions, styles and numbering are not read; an entry other than stored or
deflate, a missing part, a corrupt stream or a declared size that disagrees with the inflated bytes
is refused by name:

```ts
import { docxAdapter } from '@agentix-e/cortex-ingestion';

declare const docxBytes: Uint8Array;

const report = docxAdapter.decoder?.decode(
  { ref: { uri: 'report.docx', tenant: 'T', workspace: 'W' }, bytes: docxBytes },
  { sourceHash: 'h', graph: 'g' },
);
const role = report?.chunks[0]?.labels?.['role'];
void role;
```

`xlsx` reads the first worksheet (`xl/worksheets/sheet1.xml`) and `xl/sharedStrings.xml` out of the
same bounded zip reader: every non-empty row becomes one `row` chunk whose cells are keyed by their
column letters (sorted by column number, so `AA` follows `Z`) and whose text is the cell values
joined by tabs; the decoded projection is those lines joined by LF, which is what the spans
address. Rich shared strings concatenate their runs, inline strings are read from `<is>`, booleans
print as `true`/`false`, dates stay their serial numbers (number formats are not read) and other
worksheets, styles and formulas are not interpreted — a formula cell contributes its cached value.
Malformed archives, a missing worksheet part, unterminated elements, out-of-range shared-string
indices and cell references that are not A1-style are refused by name:

```ts
import { xlsxAdapter } from '@agentix-e/cortex-ingestion';

declare const xlsxBytes: Uint8Array;

const book = xlsxAdapter.decoder?.decode(
  { ref: { uri: 'table.xlsx', tenant: 'T', workspace: 'W' }, bytes: xlsxBytes },
  { sourceHash: 'h', graph: 'g' },
);
const firstRow = book?.chunks[0]?.cells?.['A'];
void firstRow;
```

`pdf` scans the object bodies of a PDF (including `/Type /ObjStm` object streams), takes the pages
in page-tree order, applies each page's `/Filter` chain (`ASCII85Decode`, `FlateDecode`) and
interprets the content-stream text operators (`BT`/`ET`/`Tf`/`Td`/`TD`/`Tm`/`T*`/`Tj`/`TJ`/`'`/`"`)
with literal and hex strings. Glyph codes map through the selected font's `/ToUnicode` CMap
(`begincodespacerange`, `beginbfchar`, `beginbfrange`), falling back to Latin-1; a `TJ` adjustment of
200 or more thousandths of an em prints a space. Every page with text becomes one `block` chunk with
`role: page` and its page number, so spans address the pages joined by LF. Encryption, an unresolved
reference, an unsupported filter, a malformed dictionary, stream or CMap and a cyclic page tree are
refused by name; a document with no text is `empty`:

```ts
import { pdfAdapter } from '@agentix-e/cortex-ingestion';

declare const pdfBytes: Uint8Array;

const pages = pdfAdapter.decoder?.decode(
  { ref: { uri: 'report.pdf', tenant: 'T', workspace: 'W' }, bytes: pdfBytes },
  { sourceHash: 'h', graph: 'g' },
);
const firstPage = pages?.chunks[0]?.labels?.['page'];
void firstPage;
```

`parquet` reads a flat Parquet file: the Thrift Compact footer gives the schema, row groups and
column-chunk offsets, and each column's pages are decompressed (`UNCOMPRESSED`, pure-JS `SNAPPY` or
`GZIP` on the package's own raw inflate) and decoded as `PLAIN` or dictionary values, with RLE
definition levels for optional columns. Every row becomes one `row` chunk whose cells map column
names to printed values and whose text joins `name=value` pairs with tabs; nested or repeated
columns, `INT96`, Data Page V2 and every malformed footer, page or compressed block are refused by
name:

```ts
import { parquetAdapter } from '@agentix-e/cortex-ingestion';

declare const parquetBytes: Uint8Array;

const rows = parquetAdapter.decoder?.decode(
  { ref: { uri: 'table.parquet', tenant: 'T', workspace: 'W' }, bytes: parquetBytes },
  { sourceHash: 'h', graph: 'g' },
);
const firstCell = rows?.chunks[0]?.cells?.['name'];
void firstCell;
```

`sql` reads flat SQL DDL, one chunk per statement: `CREATE TABLE` becomes a `symbol` chunk whose
`labels` carry the table role, qualified name, column list and the collected `primaryKey`, `unique`,
`references` and `indexes`, and whose `cells` map each column name to its exact declaration text;
`CREATE VIEW` / `CREATE INDEX` / `CREATE TYPE … AS ENUM` become `symbol` chunks with their query,
index or value list; `COMMENT ON TABLE|COLUMN|VIEW|INDEX` becomes a `block` chunk. A statement that
is malformed or not DDL is refused by name (`sql: …`) without hiding the other statements in the
file:

```ts
import { sqlAdapter } from '@agentix-e/cortex-ingestion';

const ddl = sqlAdapter.decoder?.decode(
  {
    ref: { uri: 'schema.sql', tenant: 'T', workspace: 'W' },
    bytes: new TextEncoder().encode('CREATE TABLE users (id INT PRIMARY KEY, email TEXT NOT NULL);'),
  },
  { sourceHash: 'h', graph: 'g' },
);
const table = ddl?.chunks[0]?.labels?.['name'];
void table;
```

`turtle` reads a Turtle 1.1 subset into one `symbol` chunk per triple, anchored to the exact code
points that stated it: `@prefix`/`PREFIX` maps a prefixed name to its IRI, `a` is `rdf:type`,
`;` starts another predicate of the same subject, `,` another object of the same predicate, and the
chunk's labels carry the resolved `subject`, `predicate`, `object`, `objectKind` (`iri`, `blank` or
`literal`) plus `objectDatatype` / `objectLanguage` for typed and language-tagged literals. Empty
`[]` is a fresh blank node; `()`, `[ … ]` property lists, `"""…"""` long strings and relative
paths beyond simple base prefixing are refused by name. A failing statement is refused as a unit and
decoding resumes after its `.`; a tokenizer failure refuses the whole source because no later offset
can be trusted. `ntriples`/`nquads` share a line scanner with optional whitespace, `trig` adds
graph wrappers (`GRAPH label { … }`, `label { … }`, `[] { … }`) and `obo` reads OBO 1.4 stanzas;
`ntriples`, `nquads`, `trig` and `obo` are exported next to `turtle` as `ntriplesAdapter`,
`nquadsAdapter`, `trigAdapter` and `oboAdapter`:

```ts
import { turtleAdapter } from '@agentix-e/cortex-ingestion';

const ttl = turtleAdapter.decoder?.decode(
  {
    ref: { uri: 'catalog.ttl', tenant: 'T', workspace: 'W' },
    bytes: new TextEncoder().encode(
      '@prefix ex: <http://example.org/> .\nex:enzyme a ex:Class ; ex:label "kinase"@en .\n',
    ),
  },
  { sourceHash: 'h', graph: 'g' },
);
const kind = ttl?.chunks[0]?.labels?.['objectKind'];
void kind;
```

## Adapters as a contract

`createRegistry()` holds adapters by `(formatId, version)`; `register` refuses a collision, `override`
replaces a named entry, `resolve` refuses an unknown or ambiguous request. A host adapter goes
through the same validation and the same `ingest` path as a built-in one.

## Refusals

Data problems never throw. Every non-value exit is `{ reason, detail }` with `reason` from a closed
vocabulary (`empty`, `no-detector`, `signature-mismatch`, `decode-failed`, `duplicate-chunk-id`,
`span-text-mismatch`, `read-failed`, `invalid-entry`, `duplicate-format`, `ambiguous-format`,
`unknown-format`).
