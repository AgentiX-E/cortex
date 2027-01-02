# @agentix-e/cortex-io

Anchored, format-agnostic extraction into `cortex-core`'s pure knowledge and ontology kernels.

Cortex separates two things that most pipelines fuse: deciding what a source _means_, and getting a
source into a shape a decision can be made about. This package is the second half. It decodes a
source's bytes into chunks with code-point spans, binds each chunk to a physical anchor (the source
digest, the graph, the file, the span), profiles tables from decoded row cells, and refuses — by
name — anything it will not hand on. The other direction lives in the same package: serialisers
from Cortex values back into twenty-one exchange syntaxes, covered in
**Serialising knowledge back to exchange syntaxes** below.

## What it does not do

It does not judge. No licensing, no admissibility, no contradiction resolution, no shape validation
happens here; those are pure functions in `@agentix-e/cortex-core` and `@agentix-e/cortex-core/ontology`.
A decoder that "cleans up" a value before anchoring it would make the evidence unreproducible, so
no decoder does.

## Install and use

```bash
pnpm add @agentix-e/cortex-io @agentix-e/cortex-core
```

```ts
import { ingest } from '@agentix-e/cortex-io';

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
import { assembleLearning, ingest } from '@agentix-e/cortex-io';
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
} from '@agentix-e/cortex-io';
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
} from '@agentix-e/cortex-io';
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
} from '@agentix-e/cortex-io';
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
} from '@agentix-e/cortex-io';
import type {
  CertificateEvidence,
  ConsistencyOutcome,
  ShapeCheckOutcome,
} from '@agentix-e/cortex-io';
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
| `turtle`     | one per triple (`symbol`)                 | —                                        | Turtle 1.1: `@prefix`/`@base` and case-insensitive SPARQL `PREFIX`/`BASE`, RFC 3986 reference resolution, Unicode prefixed names with `%XX` and `\` escapes, `a`, `;`, `,`, blank nodes, `[]` and `[ predicateObjectList ]` property lists, `( … )` collections, `"""…"""`/`'''…'''` long strings, `^^` datatypes, language tags, numeric/boolean literals and IRIREF escapes checked against forbidden characters; labels carry the resolved `subject`, `predicate`, `object`, `objectKind` and optional `objectDatatype` / `objectLanguage`; malformed statements refused by name |
| `ntriples`   | one per statement line (`symbol`)         | —                                        | `<iri>`, `_:label`, `"literal"` with `@lang`/`^^<datatype>`, optional whitespace between terms, internal dots in blank labels, `\u`/`\U` escapes; relative IRI, literal or non-IRI predicate, missing dot, trailing content and graph labels refused by name (`at line N`) |
| `nquads`     | one per statement line (`symbol`)         | —                                        | the N-Triples grammar plus an optional `<iri>` or `_:label` graph label recorded as `graph` / `graphKind` labels; a literal graph label refused by name |
| `trig`       | one per triple (`symbol`)                 | —                                        | the Turtle subset plus `GRAPH label { … }`, `label { … }` and `[] { … }` blocks (`graph` / `graphKind` labels), `GRAPH` without a label refused, unclosed block refused at the opening brace, trailing `;` before `}` accepted |
| `rdfxml`     | one per triple (`symbol`)                 | —                                        | RDF/XML 1.1: node and property elements, typed nodes, property attributes, `rdf:about`/`rdf:ID`/`rdf:nodeID`, `rdf:parseType` Resource/Collection/Literal, `rdf:li` numbering, `rdf:ID` reification, `xml:base`/`xml:lang` scoping and namespace inheritance; labels carry the resolved `subject`, `predicate`, `object`, `objectKind` and optional `objectDatatype` / `objectLanguage`; XML and RDF/XML syntax violations refused by name |
| `jsonld`     | one per RDF quad (`symbol`)               | —                                        | JSON-LD 1.1: context processing (remote contexts through `documents`, `@import`, `@protected`, scoped contexts, every container mapping), expansion (`@value`/`@language`/`@type`/`@list`/`@set`/`@reverse`/`@graph`/`@included`/`@nest`/`@json`), node-map generation and RDF desugaring (lists, i18n datatype or compound-literal direction, RFC 8785 `@json`, generalized RDF on request); labels carry `subject`, `predicate`, `object`, `objectKind` and optional `objectDatatype` / `objectLanguage` / `graph`; specification error codes refused as `jsonld: <code>: …` |
| `rdfa`      | one per triple (`symbol`)                 | —                                        | RDFa 1.1 across HTML4/HTML5/XHTML1/XHTML5/XML/SVG: core + XHTML1 initial contexts, `@prefix`/`@xmlns:`/`@vocab`, CURIE/term/IRI resolution, the §7.5 processing sequence with incomplete triples and `@inlist` lists, `@role` → `xhv:role`, `<base>`/`xml:base`, HTML `@datetime`/`data`/`meter`/`rdf:HTML`, XML/HTML literals; labels carry `subject`, `predicate`, `object`, `objectKind` and optional `objectDatatype` / `objectLanguage`; malformed XML refused, no triples `empty` |
| `owl-functional` | one per mapped triple (`symbol`)    | —                                        | OWL 2 Functional-Style Syntax: `Prefix(name:=<IRI>)`, `Ontology(...)`/`Import`, `#` comments, string escapes, `^^datatype`/`@lang`, overridable built-in prefixes, tolerant leading `|` in `SubClassOf(| …)`; the W3C OWL 2 Mapping to RDF Graphs turns each axiom into triples (declarations, class and property axioms, class expressions, data ranges and facet restrictions, annotations through `owl:Axiom` reification, split symmetric axioms, negative assertions and n-ary groups); labels carry `subject`, `predicate`, `object`, `objectKind` and optional `objectDatatype` / `objectLanguage`; syntax errors refused as `owl-functional: … at offset N`, empty source `empty` |
| `owl-xml`    | one per mapped triple (`symbol`)          | —                                        | OWL 2 XML Serialization: every `xsd:anyURI` resolved against the XML Base (inherited `xml:base`), `abbreviatedIRI` only for declared `Prefix`, entity elements carrying exactly one IRI/abbreviatedIRI and no children, `<Literal>` with `xml:lang` or `datatypeIRI` but not both, `FacetRestriction` facet spellings, `<Import>` resolved against the base, root `Ontology` in the OWL namespace; same mapping, chunk contract and labels as `owl-functional`; errors refused as `owl-xml: …` |
| `skos`       | one per concept scheme (`block`), one per collection or concept (`symbol`) | `skosElement`/`schemeIri` or `collectionIri`/`conceptIri`; literal fields and relations as sorted `text@language` / IRI lists; scheme `title`/`description`/`topConcept`/`conceptCount`; collection `prefLabel`/`member`/`ordered`; concept `deprecated` | SKOS over positioned Turtle: scheme/collection/concept classification by type and concept predicate, SKOS Reference entailments (`broader`/`narrower`, symmetric `related` and match relations, `hasTopConcept`/`topConceptOf`, `topConceptOf` into `inScheme`, `member` into `memberOf`), SKOS-XL `literalForm` labels, cycle-safe `memberList` expansion; empty source, no triples or no units `empty`, tokenizer failure refuses the source, statements refused individually with prefix `skos:` |
| `shacl`      | one per shape (`symbol`) | `shaclElement`/`shapeId`/`shapeKind` plus one label per SHACL predicate by local name (values sorted, `@language` literals, lists as `( item … )`, blank nodes by parser label) | W3C SHACL over the same positioned Turtle reader: every subject stating a SHACL predicate or typed `sh:NodeShape`/`sh:PropertyShape`; validation-report predicates and the SHACL 1.2 `sh:shape` data annotation excluded; `sh:path` or `sh:PropertyShape` → property shape, `sh:NodeShape` → node shape, disagreement reported as `both`; unknown SHACL predicates carried verbatim; empty source, no triples or no shapes `empty`, prefix `shacl:` |
| `r2rml` | one `symbol` chunk per TriplesMap | `r2rmlElement`/`triplesMapId`, `logicalTable`/`subject`/`predicateObjectMaps` as compact JSON plus optional `subjectClass`/`subjectGraphs`/`r2rmlBase` | R2RML mapping documents (W3C Recommendation 2012-09-27) over the positioned Turtle reader, which now returns its effective base IRI: logical table (`rr:tableName` or `rr:sqlQuery` with `rr:sqlVersion`), term maps (`rr:constant`/`rr:column`/`rr:template` with `rr:termType`/`rr:language`/`rr:datatype`/`rr:inverseExpression`), classes, graph maps, predicate-object maps with referencing object maps and join conditions; structurally invalid maps refused `r2rml: …`; content 0.96, `.r2rml.ttl`/`.r2rml` hint 0.97; plain Turtle, manifests and direct-mapping graphs stay `turtle` |
| `okf`        | one `block` concept chunk (the frontmatter span), one per `sources[]` entry (`symbol`), one `block` per body region (`preamble`/`section-M`) | concept: `okfElement`/`okfType`/`trustTier` plus optional `title`/`description`/`resource`/`tags`/`status`/`supersededBy`/`staleAfter`/`generatedBy`/`generatedAt`/`verifiedBy`/`verifiedAt`/`runtime`/`parameters`/`computation`/`executorResource`/`executorReceipt`/`attesterResource`/`usageFrom`/`usageTo`; source: `sourceIndex`/`sourceResource` plus optional `sourceId`/`sourceTitle`/`sourceAuthor`/`sourceUsageCount`/`sourceLastModified`/`sourceUsageFrom`/`sourceUsageTo`; region: `region`/`link` or `heading`/`level`/`links` | Open Knowledge Format v0.3 over the extended YAML reader (single-line flow collections, plain scalars folded across continuation lines): frontmatter must open on the first line and close at the next `---` as a YAML mapping with a non-blank `type`; §11.2 scalar-as-list coercion for `tags`/`sources`/`verified`/`parameters` (`tags` never split on commas); §5 provenance, trust tier (`unverified`/`machine-confirmed`/`human-reviewed`), lifecycle, timestamp (RFC 3339 date or offset date-time) and source (`resource` required) projection; body split into `preamble` and `# … ######` sections with `[text](target)` link targets (fragments dropped, images and reference-style links excluded); a source entry missing its `resource` is refused individually and the others kept; `index.md`/`log.md` and files without the OKF frontmatter are not claimed (content 0.97, `.okf.md` hint 0.98) |
| `rif` | one `symbol` chunk for the directive block (`rifElement=directives`), one per accepted sentence (`rifElement=rule` or `fact`) | directives: `rifSyntax`, `rifPrefixes`/`rifImports` as compact JSON, optional `rifBase`; sentence: `rifIndex`/`rifQuantifier`/`rifVariables`/`rifSyntax`, `rifHead`/`rifBody` or `rifFormula` as compact JSON | RIF Core (W3C Recommendation 2013-02-05) in both concrete syntaxes — a positioned Presentation Syntax lexer and parser, and RIF/XML over `parseXml` with internal DTD entity declarations (`&rif;`/`&xs;`/`&rdf;`) — projecting one canonical formula tree; implicit RIF-DTB §2.2.2 prefixes (`xs`/`rdf`/`rif`/`func`/`pred`), repeated declaration and reserved prefix rebinding refused, `Base` resolution, safeness and free-variable checks against the §6.1 binding patterns; `.rifps`/`.rifxml`/`.rif` hint 0.97, RIF root bound to the RIF namespace or `Document(` after comments 0.96; test metadata XML stays `xml` |
| `swrl` | one `symbol` chunk per accepted rule (`swrlElement=rule`) | `swrlIndex`, `swrlSyntax` (`xml`/`rdf`/`presentation`), `swrlHead`/`swrlBody` as compact JSON atom arrays, optional `swrlVariables` (space-separated) and `swrlName` | SWRL (W3C Member Submission 2004-05-21) in its three concrete syntaxes: XML (`swrlx:Ontology` with `ruleml:imp`, `_body`/`_head` and `ruleml:_rlab/@href` rule names), RDF (`swrl:Imp`, `swrl:ClassAtom`, `IndividualPropertyAtom`, `DatavaluedPropertyAtom`, `SameIndividualAtom`, `DifferentIndividualsAtom`, `BuiltinAtom`, `swrl:Variable`) over RDF/XML or Turtle, and the human-readable syntax (`a ∧ b -> c`, `→`/`⇒`); one canonical atom tree (`class`/`range`/`object`/`data`/`same`/`different`/`builtin`), safeness (`unsafe variable ?x`) and empty-head (`unsafe rule: no head atom`) checks, named refusals (`swrl: …`) keeping the other rules; `.swrl`/`.swrlx` hint 0.97, content 0.96; test metadata, OWL documents and plain RDF/XML stay theirs |
| `xtm` | one `block` for the topic map root (`topicMap`), one `symbol` per `<topic>` (`topic-N`) and per `<association>` (`association-N`) | `xtmElement`, `xtmVersion`, optional `xtmId`; `xtmItemIdentities`/`xtmMergeMaps`/`xtmSubjectIdentifiers`/`xtmSubjectLocators`/`xtmTypes`/`xtmNames`/`xtmOccurrences`/`xtmRoles`/`xtmScope` as compact JSON, optional `xtmIndex` | Topic Maps XML 2.0/2.1 (ISO/IEC 13250-3) over the positioned XML reader: `topicMap@version` (`2.0`/`2.1`), document-level `itemIdentity`/`mergeMap`/`reifier`, XTM 2.0 `topic@id` with `#fragment` topic references against XTM 2.1 `subjectIdentifierRef`/`subjectLocatorRef`/`reifier` elements, names with variants, occurrences (`resourceRef`/`resourceData`, `xsd:string` default, `xsd:anyURI` resolved against the document IRI, `xsd:anyType` refused), associations and roles, ID and `reifier` uniqueness, item-identifier conflicts refused and equivalent statements folded; `.xtm` hint 0.97, content 0.96; XTM 1.0 and plain XML stay theirs |
| `clif` | one `block` for the CLIF/KIF text header, one `block` per `cl-module`, one `symbol` per sentence | `clifElement`/`clifSyntax`, optional `clifName`, `clifImports` (JSON array), `clifModule`, `clifIndex`, `clifFormula` (typed JSON formula tree), optional `clifVariables` | Common Logic (ISO/IEC 24707) in CLIF and KIF concrete syntaxes: `cl-text`, top-level and module `cl-imports`/`cl-comment`/`cl-module`, the CLIF formula operators `and`/`or`/`not`/`if`/`iff`/`forall`/`exists`/`=` and KIF `=>`/`<=>`, variables `?x`, typed bindings, names, strings, integers, function applications and nullary atoms; `;` line and `/* */` block comments; every failure names its code point, a bad sentence is refused while the rest of the document is kept, and unbalanced parentheses or a bad text/module header refuse the document; `.clif`/`.kif` hint 0.97, content 0.96; plain S-expressions and other Lisp text stay theirs |
| `biopax` | one `symbol` per typed BioPAX entity (`entity-N`) | — | BioPAX (Biological Pathway Exchange, OWL DL ontologies serialised as RDF/XML or Turtle): Level 3 and Level 2 classes typed in the `biopax-level3.owl#` / `biopax-level2.owl#` namespaces, Level 2 classes and properties upgraded by name through Paxtools' published mappings (`catalysisDirection` enumeration literals normalised too) while unmapped names keep their source spelling; every statement about a subject is one entity chunk with `biopaxElement=entity`, `biopaxClass` (sorted class list), `biopaxIri`, `biopaxLevel` (`2` or `3`) and one label per property (sorted, comma-joined values; literals keep `@language`); RDF/XML read through the shared RDF/XML evaluator and Turtle through the shared Turtle reader, with code-point spans; relative IRIs resolve against the source URI or the deterministic synthetic base `https://cortex-e.invalid/biopax/document`; `.biopax.owl`/`.biopax.rdf`/`.biopax.ttl`/`.bp.owl` hint 0.97, content 0.96 (bound prefix plus BioPAX class element, or Turtle vocabulary term); Level 1, plain OWL/RDF and non-BioPAX Turtle stay theirs |
| `ruleml` | one `block` per `<act>` wrapper (`act-N`) and per performative (`performative-N`), one `symbol` per accepted top-level formula (`formula-N`) | block: `rulemlElement` (`act`/`performative`), optional `rulemlPerformative`/`rulemlMapClosure`/`rulemlActIndex`; formula: `rulemlElement` (`formula`), `rulemlIndex`, `rulemlKind`, `rulemlPerformative`, `rulemlFormula` (compact JSON), optional `rulemlVariables` (space-separated), `rulemlMapClosure`, `rulemlActIndex`, `rulemlName` | Deliberation RuleML 1.0-family (`http://ruleml.org/spec`): `<RuleML>` with `<act>` wrappers and `<Assert>`/`<Retract>`/`<Query>`/`<Rulebase>` performatives over the core formula grammar (`<Atom>`, `<Implies>`, `<Equivalent>`, `<And>`, `<Or>`, `<Forall>`, `<Exists>`, `<Neg>`/`<Naf>`, `<Equal>`, `<Expr>`) and term grammar (`<Var>`, `<Ind>`, `<Data>`, `<Skolem>`, `<repo>`/`<resl>`, `<Fun>`, `<slot>`), resolved prefix-aware so any prefix or the default namespace works; each formula is canonicalised (an `op` edge or direct `<Rel>`, `if`/`then` or positional implication, `left`/`right` or positional equation, `declare` or bare quantifier variables produce one tree) and anchored on its source element; `<meta>`/`<oid>`/`<degree>`/`<Reify>`/`<Subsumes>`/`<Abduce>` and grammar-breaking constructs are refused by name (`ruleml: …`) while the other formulas still decode; a malformed document, wrong root or wrong namespace is refused whole; `.ruleml` hint 0.97, content 0.96 (root `<RuleML>` in the RuleML namespace); 0.91 (SWRL XML) and other XML stay theirs |
| `wikitext` | one `block` per heading-delimited section (`preamble` or `section-N`), one `symbol` per link (`link-N`), template invocation (`template-N`) and table (`table-N`) | section: `heading`/`level` or `region: preamble`; link: `wikitextElement=link`, `wikitextLinkKind`, `wikitextTarget`, optional `wikitextLabel`/`wikitextFragment`; template: `wikitextElement=template`, `wikitextTemplate`, `wikitextArguments` (compact JSON), `wikitextArgumentCount`; table: `wikitextElement=table`, `wikitextRows`, `wikitextCells`, optional `wikitextCaption` | MediaWiki wikitext: comments, `<nowiki>`, `<pre>` and `<code>` regions masked to spaces with every offset kept; sections split on 2-6 `=` heading lines (a preamble before the first heading); internal links (`[[Page]]`, labelled and fragment targets), external links (`[https://… label]`, `<url>`, bare URLs), `{{template}}` invocations with positional and named arguments and brace-and-pipe table blocks counted by rows and cells; an unclosed comment, literal tag, table, template or link, an empty template name or an empty link target is refused by name (`wikitext: …`) while the rest of the page still decodes; `.wiki`, `.wikitext`, `.mediawiki` and `.wt` hint 0.97, content 0.94 (a heading line, or two of an internal link, a template and a table) |
| `dsn` | one `block` per INI section header (`section-N`), one `symbol` per descriptor parameter (`param-N`) | section: `dsnElement=section`, `dsnSection`; parameter: `dsnElement=parameter`, `dsnForm` (`uri`/`string`/`ini`), `dsnKey`, `dsnCategory` (`driver`/`location`/`database`/`credential`/`option`), `dsnValue` or `dsnSecret=present`, optional `dsnSection` | Data-source descriptors in three forms: a connection URI (`postgresql://`, `jdbc:postgresql://`, `mongodb+srv://`, `redis://`, `sqlite:///…`, IPv6 hosts and query parameters), a `;`-separated connection string (`Server=…;Database=…`, `{}`/`''`/`""` quoting) and an ODBC `.dsn`/`odbc.ini` section file (`[section]`, `key=value`, `;`/`#` comments); a key is normalised by stripping spaces, underscores and hyphens and lower-casing, and a credential key (`password`, `passwd`, `pwd`, `secret`, `token`, `apikey`, `accesskey`, `privatekey`, `passphrase`, `credential`, `accountkey`, `saslpassword`) becomes `dsnSecret=present` with no value and a span over the key token only (for a URI userinfo password, the `:` separator), so a secret never enters a chunk's text, labels, id or refusal detail; a segment without `=`, an empty key, an unclosed quote or brace, an empty section name and a malformed port are refused by name (`dsn: …`) while the other parameters still decode, and a document naming no recognised descriptor (or an unsupported URI scheme, `not a data source descriptor`, `URI has neither a host nor a database path`) is refused whole; `.dsn`, `.odbc.ini` and `odbc.ini` hint 0.97, content 0.95 |
| `codegraph`  | one per node and per edge (`symbol`), one `block` for the header | — | Neutral code-graph envelope v1 (`schemaVersion: 1`): optional header (`generatedBy`/`language`/`repo`/`revision`/`generatedAt`), `nodes[]` and `edges[]`; one anchored chunk per source object (`text === slice`), labels carry `graphElement` (`header`/`node`/`edge`), node identity/kind/location/signature/doc or edge endpoints/kind/`resolution`/`confidence`/`resolvedBy`/`callSite*`, plus `repo`/`revision`; document defects refused as `codegraph: …`, bad units refused individually, empty source or no units `empty` |
| `agent-trace` | one per span (`row`), one `block` header for JSON documents | `ordinal`/`traceId`/`spanId`/`parentSpanId`/`operation`/`status`/`durationMs` | OpenTelemetry GenAI spans in OTLP JSON (`resourceSpans[].scopeSpans[].spans[]`), neutral envelope v1 (`traceId` + `spans[]`) or flat JSONL; header counts spans/traces/errors/orphans, sums tokens, spans wall-clock duration and reports `contentOmitted`; content attributes (`gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.tool.call.arguments`, `input.value`, …) are counted but never copied into labels or cells; every unit is `contentLevel=metadata` with the raw span text anchored by its span; missing parents set `orphan=true`; document defects and unparsable lines refused as `agent-trace: …`, bad spans refused individually |
| `obo`        | one per `[Term]`/`[Typedef]`/`[Instance]` stanza (`symbol`), one `block` for the header | stanza tag → raw value | OBO Flat File 1.4: `!` comments, quoted `def`/`synonym` values, `is_a`, `relationship`, `is_obsolete` lifted into labels; unknown stanza, missing/duplicate `id`, unterminated quote or line without a colon refused by name (`at line N`) |
| `obo-graphs` | one per graph (`block`), one per node and edge (`symbol`) | — | OBO Graphs JSON and YAML over a block-subset YAML reader (`src/ingestion/text/yaml.ts`: block mappings/sequences, plain and quoted scalars with the YAML 1.2 escapes and folded multi-line quotes, single-line flow collections (nested, quoted items, trailing commas, empty collections), plain scalars folded across deeper-indented continuation lines, comments, `---`; no anchors/aliases/block scalars) and one positioned document reader: labels carry `oboGraphsElement` (`graph`/`node`/`edge`), `graphId`/`nodeId`/`sub`/`pred`/`obj`, `nodeType`/`propertyType`, graph `nodeCount`/`edgeCount`, and the meta projection (`version`, `deprecated`, `definition`, `synonyms`, `xrefs`, `comment`, `subset`, `basicPropertyValues`); a malformed graph, node or edge is refused individually as `obo-graphs: graph N node M: …` |
| `srx`        | one `block` for the `<head>` variables, one per `<result>` row (`row`) | variable name → term value (column order broken by `binding` name; later variables appended) | W3C SPARQL 1.1 Query Results XML: `<sparql>` root with namespace, `<head>`/`<variable>`/`<link>`, `<boolean>` for `ASK`, `<result>`/`<binding>` with `<uri>`, `<bnode>`, `<literal>` (`xml:lang`, `datatype`, RDF 1.2 `its:dir`) and nested `<triple>` (RDF 1.2 triple terms, printed `<<( s p o )>>`); `labels["<var>.kind"]` = `uri`/`bnode`/`literal`/`triple` plus `.datatype`/`.language`/`.direction`; unbound cells are empty strings; malformed XML or structure refused as `srx: <detail>` |
| `srj`        | one `block` for `head.vars`, one per `results.bindings` entry (`row`) | variable name → term value | W3C SPARQL 1.1 Query Results JSON: `head.vars`/`links`, `boolean` for `ASK`, `results.bindings` terms `{type: uri|bnode|literal|triple, value, "xml:lang", datatype, direction, subject, predicate, object}`; same chunk contract and `.kind`/`.datatype`/`.language`/`.direction` labels as `srx`; `links` are ignored; malformed JSON or structure refused as `srj: <detail>` |
| `sparql-csv` | one `block` for the header line, one per data line (`row`) | variable name → raw cell value | SPARQL 1.1 CSV results: an unquoted header naming the variables, RFC 4180 quoting in cells, no term-type labels (CSV carries none); blanks are empty strings; a wrong-width line or unclosed quote is refused per line; a generic `.csv` file is not claimed without a format hint (content confidence 0.65, header-only or plain tables decline) |
| `sparql-tsv` | one `block` for the `?var` header line, one per data line (`row`) | variable name → canonical term text | SPARQL 1.1 TSV results: header names start with `?` or `$`, cells are TSV-escaped SPARQL terms (`<iri>`, `_:bnode`, `"literal"` with `^^<dt>`/`@lang`/`--dir`, numeric/boolean shorthand), typed `labels["<var>.kind"]` and `.datatype`/`.language`/`.direction` like `srx`; per-line refusals name the column and the offending term |

`html` chunks keep the raw inner markup their span names, so the evidence can be re-read; the words
a reader sees come from `visibleText`:

```ts
import { htmlAdapter, visibleText } from '@agentix-e/cortex-io';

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
import { emlAdapter, xmlAdapter } from '@agentix-e/cortex-io';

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
import { docxAdapter } from '@agentix-e/cortex-io';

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
import { xlsxAdapter } from '@agentix-e/cortex-io';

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
import { pdfAdapter } from '@agentix-e/cortex-io';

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
import { parquetAdapter } from '@agentix-e/cortex-io';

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
import { sqlAdapter } from '@agentix-e/cortex-io';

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

`turtle` reads Turtle 1.1 into one `symbol` chunk per triple, anchored to the exact code points
that stated it: `@prefix`/`PREFIX` maps a prefixed name to its IRI, `@base`/`BASE` resolves a
relative IRI reference through RFC 3986 §5.2, `a` is `rdf:type`, `;` starts another predicate of the
same subject, `,` another object of the same predicate, `[]` is a fresh blank node, `[ … ]` is a
property list usable as subject, object or statement, `( … )` is an `rdf:first`/`rdf:rest` list and
`"""…"""`/`'''…'''` quote long strings; the chunk's labels carry the resolved `subject`,
`predicate`, `object`, `objectKind` (`iri`, `blank` or `literal`) plus `objectDatatype` /
`objectLanguage` for typed and language-tagged literals. A failing statement is refused as a unit
and decoding resumes after its `.`; a tokenizer failure refuses the whole source because no later
offset can be trusted. `ntriples`/`nquads` share a line scanner with optional whitespace, `trig`
adds graph wrappers (`GRAPH label { … }`, `label { … }`, `[] { … }`), `rdfxml` reads RDF/XML 1.1
(node and property elements, property attributes, `rdf:parseType`, `rdf:li` numbering, reification,
`xml:base`/`xml:lang` scoping), `jsonld` reads JSON-LD 1.1 through context processing, expansion and
node-map-to-RDF projection (anchored to the JSON member that stated each quad, with `decodeJsonLd`
exposing `base`, `processingMode`, injected `documents`, `expandContext`, `rdfDirection` and
`produceGeneralizedRdf`), `rdfa` evaluates RDFa 1.1 across HTML4/HTML5/XHTML1/XHTML5/XML/SVG (core
and XHTML1 initial contexts, `@prefix`/`@xmlns:`/`@vocab`, CURIE/term/IRI resolution, the §7.5
processing sequence with incomplete triples and `@inlist` lists, `@role` → `xhv:role`,
`<base>`/`xml:base`, HTML `@datetime` inference and `<data>`/`<meter>` `@value`, `rdf:HTML`,
XML/HTML literals) anchored to the element that stated each triple, `obo` reads OBO 1.4 stanzas,
and `obo-graphs` reads OBO Graphs JSON and YAML (graphs, nodes and edges as anchored chunks with
the meta projection as labels, malformed units refused individually with the `obo-graphs:` prefix);
`codegraph` reads the neutral code-graph envelope v1 (nodes and edges as anchored `symbol` chunks),
`agent-trace` reads OTel GenAI spans as `row` chunks from OTLP JSON, the neutral envelope or JSONL
with metadata-only labels; `skos` and `shacl` share the positioned Turtle reader with `turtle`/`trig` (so blank-node labels and spans agree): `skos` projects concept schemes (`block`), collections and concepts (`symbol`) with the SKOS Reference entailments, SKOS-XL labels and `memberList` membership; `shacl` projects every shape (`symbol`) with its kind and SHACL parameters, list values expanded and report nodes and `sh:shape` data annotations excluded; both detectors require the namespace bound and a term used in syntax (comments and literals masked) on tokenizable Turtle with no graph block; `r2rml` reads R2RML mapping documents on the same Turtle reader: one `symbol` chunk per TriplesMap with the logical table, subject map, classes, graph maps and predicate-object maps (including referencing object maps and joins) as compact JSON labels, a structural problem refused `r2rml: …` while the valid maps of the document are kept, `.r2rml.ttl`/`.r2rml` 0.97 and mapping content 0.96, so plain Turtle stays `turtle`; `okf` reads Open Knowledge Format v0.3 concept documents over `src/ingestion/text/okf.ts` and the extended YAML reader: one `block` concept chunk for the frontmatter, one `symbol` per `sources[]` entry and one `block` per body region (`preamble`/`section-M`, with heading level and link targets); a document without a first-line frontmatter or a non-blank `type` is refused by name, `index.md`/`log.md` are left to `markdown`; `rif` reads RIF Core rules in Presentation Syntax and RIF/XML (see the table), refusing a repeated or rebound prefix, an undeclared prefix, an unsafe rule and a free variable by name (`rif: …`); `swrl` reads SWRL rules in the XML, RDF and human-readable concrete syntaxes (see the table), refusing an unsafe rule, an empty head and an unsupported class description by name (`swrl: …`) while keeping the other rules, with the rule name resolved against the base IRI; `xtm` reads Topic Maps XML 2.0/2.1 (see the table), refusing an unsupported version, a 2.0 topic without `id`, a `#`-less topic reference, an item-identifier conflict and a non-strict variant scope by name (`xtm: …`) while folding equivalent statements and checking `reifier` uniqueness; `clif` reads Common Logic (CLIF and KIF, see the table), refusing each malformed sentence by name with its code point while keeping the rest of the document, and refusing unbalanced parentheses or a malformed text/module header as a whole document (`clif: …`); `biopax` reads BioPAX pathway documents in RDF/XML or Turtle (see the table), projecting one anchored chunk per typed entity with its Level 3 class names (Level 2 names upgraded through the Paxtools mappings), IRI, level and property labels, with unmapped terms kept verbatim, a synthetic base for relative IRIs on portal uploads, and malformed RDF/XML/Turtle refused by name (`biopax: …`); `ruleml` reads Deliberation RuleML 1.0-family documents (see the table), projecting one `block` per `act`/performative and one `symbol` per accepted formula with a canonical typed formula tree in `rulemlFormula`, resolving namespaces prefix-aware, refusing annotations outside the core grammar and grammar-breaking constructs by name (`ruleml: …`) while keeping the other formulas, and refusing a malformed or wrong-namespace document whole; `wikitext` reads MediaWiki wikitext (see the table), projecting one `block` per heading-delimited section (a `preamble` region before the first heading, `section-N` with `heading`/`level` for the rest), one `symbol` per link, template invocation and table with `wikitextElement` labels and their fields in compact JSON, masking comments and `<nowiki>`/`<pre>`/`<code>` regions to spaces with offsets kept before any structural scan, and refusing a malformed construct by name (`wikitext: …`) while the rest of the page still decodes (a page with no structure is refused `empty`); `dsn` reads data-source descriptors (see the table), projecting one `block` per INI section and one `symbol` per parameter with `dsnForm`, `dsnKey`, `dsnCategory` and either `dsnValue` or `dsnSecret=present`, keeping every credential value out of the chunk stream; `owl-functional` parses the OWL 2 Functional-Style Syntax and `owl-xml` the OWL 2 XML Serialization into one shared structural model, and both map it through the W3C OWL 2 Mapping to RDF Graphs into one anchored `symbol` chunk per triple (span = the axiom that stated it); the four SPARQL 1.1 result syntaxes
(`srx` XML, `srj` JSON, `sparql-csv`, `sparql-tsv`) share one chunk contract over a
positioned XML tree (`src/ingestion/text/xml.ts`): a `block` header with `variables`, one `row` chunk
per result with `cells[var]` and per-cell `<var>.kind` (`uri`, `bnode`, `literal`, `triple`) plus
optional `.datatype`/`.language`/`.direction` labels, triple terms as `<<( s p o )>>`; `ntriples`,
`nquads`, `trig`, `rdfxml`, `jsonld`, `rdfa`, `obo`, `obo-graphs`, `owl-functional`, `owl-xml`,
`codegraph`, `agent-trace`, `shacl`, `skos`, `r2rml`, `okf`, `rif`, `swrl`, `xtm`, `clif`, `biopax`, `ruleml`, `wikitext`, `dsn`, `srx`, `srj`, `sparql-csv` and `sparql-tsv` are
exported next to `turtle` as
`ntriplesAdapter`, `nquadsAdapter`, `trigAdapter`, `rdfxmlAdapter`, `jsonldAdapter`, `rdfaAdapter`,
`oboAdapter`, `oboGraphsAdapter`, `owlFunctionalAdapter`, `owlXmlAdapter`, `codegraphAdapter`,
`agentTraceAdapter`, `shaclAdapter`, `skosAdapter`, `r2rmlAdapter`, `okfAdapter`, `rifAdapter`, `swrlAdapter`, `xtmAdapter`, `clifAdapter`, `biopaxAdapter`, `rulemlAdapter`, `wikitextAdapter`, `dsnAdapter`, `srxAdapter`, `srjAdapter`,
`sparqlCsvAdapter` and `sparqlTsvAdapter`:

```ts
import { turtleAdapter } from '@agentix-e/cortex-io';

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

---

## Serialising knowledge back to exchange syntaxes

The same package writes Cortex values back into twenty-one exchange syntaxes and negotiates which
syntax an HTTP `Accept` header asks for. Every input is a plain discriminated value and every
renderer is a total function from values to strings — no clock, no I/O, no model — so a caller can
assert an exporter on its exact bytes and a negotiator without starting a server.

### Install and use

```bash
pnpm add @agentix-e/cortex-io
```

```ts
import { exportKnowledge, exportMetadata, negotiate } from '@agentix-e/cortex-io';
import type { GraphInput } from '@agentix-e/cortex-io';

const graph: GraphInput = {
  kind: 'graph',
  prefixes: { ex: 'https://cortex.local/vocab#' },
  quads: [
    {
      s: { kind: 'iri', value: 'https://cortex.local/capability/qa' },
      p: { kind: 'iri', value: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type' },
      o: { kind: 'iri', value: 'https://cortex.local/vocab#Capability' },
    },
  ],
};

const turtle = exportKnowledge(graph, 'turtle');
console.log(turtle.mediaType, turtle.entry, turtle.text);

const negotiated = negotiate('text/turtle;q=0.9, application/n-triples;q=0.4', { kind: 'graph' });
if (negotiated !== undefined) console.log(negotiated.format, negotiated.variant);

const formats = exportMetadata().map((row) => row.format);
console.log(formats.length);
```

### Formats

Twenty-one formats are exported. Every row carries the media type, extension, accepted input kinds and
variants, and `exportMetadata()` returns the same table a host renders in an `OPTIONS` handler or a
CLI `--list`:

| Format | Media type | Extension | Input kind | Variants |
|---|---|---|---|---|
| `turtle` | `text/turtle` | `.ttl` | `graph` | `compact`, `full` |
| `ntriples` | `application/n-triples` | `.nt` | `graph` | `standard`, `canonical` |
| `nquads` | `application/n-quads` | `.nq` | `graph` | `standard`, `canonical` |
| `trig` | `application/trig` | `.trig` | `graph` | `compact`, `full` |
| `rdfxml` | `application/rdf+xml` | `.rdf` | `graph` | `standard` |
| `jsonld` | `application/ld+json` | `.jsonld` | `graph` | `expanded` |
| `owl-functional` | `text/owl-functional` | `.ofn` | `graph` | `standard` |
| `owl-xml` | `application/owl+xml` | `.owl` | `graph` | `standard` |
| `manchester` | `text/owl-manchester` | `.omn` | `graph` | `standard` |
| `skos` | `text/turtle` (profile `…/skos/core#`) | `.ttl` | `skos` | `standard` |
| `shacl` | `text/turtle` (profile `…/ns/shacl#`) | `.ttl` | `shacl` | `standard` |
| `sparql-json` | `application/sparql-results+json` | `.srj` | `select`, `ask` | `standard` |
| `sparql-xml` | `application/sparql-results+xml` | `.srx` | `select`, `ask` | `standard` |
| `sparql-csv` | `text/csv` | `.csv` | `select` | `standard` |
| `sparql-tsv` | `text/tab-separated-values` | `.tsv` | `select` | `standard` |
| `csv` | `text/csv` | `.csv` | `table` | `standard` |
| `tsv` | `text/tab-separated-values` | `.tsv` | `table` | `standard` |
| `okf` | `text/markdown` | `.md` | `okf` | `standard` |
| `obo` | `text/obo` | `.obo` | `obo` | `standard` |
| `obo-graphs-json` | `application/json` | `.json` | `obo` | `standard` |
| `obo-graphs-yaml` | `application/yaml` | `.yaml` | `obo` | `standard` |

Multi-file formats (OKF bundles) return `files` keyed by relative path, the `entry` path and the
entry text in `text`; `exportKnowledge` resolves the default variant (`compact` for Turtle and TriG,
`expanded` for JSON-LD) before dispatch and refuses an unknown format or variant by name.

### Content negotiation

`negotiate(accept, { kind, variant })` reads an HTTP `Accept` header (RFC 9110) and picks one catalog
row, or returns `undefined` so the caller can send a default or a 406. It is pure and works on the
same catalog `exportMetadata()` publishes:

1. A candidate is eligible when its `inputKinds` contains the caller's `kind`, which separates
   `text/csv` (table rows) from `text/csv` (SPARQL results) and `text/turtle` (Turtle graph) from
   the SKOS and SHACL profiles.
2. A media range matches by type and subtype, with `*` wildcards; a `profile` parameter (RFC 6906)
   matches the candidate's profile, and a range without one does not match a profiled candidate
   unless the range is `*/*`.
3. Among matching ranges the highest `q` wins, then the highest specificity (type, subtype,
   profile); `q=0` excludes a range and an unparseable `q` is treated as zero.
4. Between candidates the same order applies with catalog order as the final tie-break, so the
   choice is deterministic.

`parseAccept` is exported separately for a caller that wants the parsed ranges.

### Refusals

A renderer that cannot write the input throws `ExportError` with a closed `code`:

| Code | Trigger |
|---|---|
| `unsupported-format` | `exportKnowledge` was given a name outside the catalog |
| `unknown-variant` | the format has no such variant |
| `input-mismatch` | the format does not read the input's `kind` |
| `invalid-input` | a value the syntax cannot represent (a newline in an OBO tag, a path escaping an OKF bundle, a literal RDF/XML subject, …) |
| `unsupported-term` | a graph term the syntax cannot carry (an RDF-star triple term, a literal predicate) |

### What each writer covers

- **RDF 1.1 / 1.2** — Turtle (prefix compaction, `a` / numeric / boolean shorthand, predicate and
  object lists; `compact` writes used prefixes and a base, `full` writes full IRIs), N-Triples,
  N-Quads, TriG (default graph plus one block per named graph; a blank-node graph name is written
  `_:label` in N-Quads and `_:label { … }` in TriG), RDF/XML (striped node elements, generated
  namespace declarations, a raw carriage return written `&#13;`) and JSON-LD 1.1 expanded (`@id` /
  `@type` / `@value` / `@language` / `@graph`). The Turtle, TriG, N-Triples and N-Quads writers
  also write the RDF 1.2 surface: a graph with triple terms announces `@version "1.2" .` (Turtle,
  TriG) or a first `VERSION "1.2"` line (N-Triples, N-Quads), one with only directional literals
  announces `1.2-basic`, and a graph with neither is byte-for-byte RDF 1.1. Triple terms print
  `<<( s p o )>>` (nested allowed; subject must be an IRI or blank node), directional literals
  `"v"@lang--dir` requiring `rdf:dirLangString`, and a triple term in subject position is refused
  by name in all four syntaxes. N-Triples and N-Quads also offer a `canonical` variant: the W3C
  RDF 1.2 canonical form with no `VERSION` line, `xsd:string` omitted, lower-case tags and
  directions, ECHAR short escapes plus uppercase-hex `\uXXXX` for the canonical C0/DEL/noncharacter/
  lone-surrogate ranges, IRIREF-forbidden characters escaped, one space between terms, and the
  caller's statement order kept (no sorting or deduplication; the canonical form fixes spelling,
  not order). RDF/XML, JSON-LD and the non-RDF writers remain RDF 1.1-only and
  refuse RDF 1.2 terms with `unsupported-term`.
- **OWL 2** — Functional Syntax, OWL/XML and Manchester Syntax share one extracted model: ontology
  IRI and imports, entity declarations, subclass / equivalence / disjointness, property
  subproperties, domains, ranges and the seven characteristics, annotations and named individuals.
  Every IRI is written in full so a prefix cannot change the meaning. Restrictions and class
  expressions on blank nodes stay in the RDF graph rather than being dropped into a different
  meaning.
- **SKOS and SHACL** — written as Turtle under their RFC 6906 profiles; a concept scheme with
  labels, notations, definitions, broader and related links, and SHACL node shapes with targets,
  node kinds and property constraints.
- **SPARQL 1.1 Query Results** — JSON and XML for SELECT and ASK (a language-tagged literal carries
  only `xml:lang`; `xsd:string` omits `datatype`), CSV (header without `?`, CRLF, lossy by
  specification) and TSV (header with `?`, Turtle terms, LF).
- **Tabular** — RFC 4180 CSV with CRLF and TSV with escaped cells; a row with the wrong cell count
  is refused rather than padded.
- **Open Knowledge Format v0.3** — `index.md` with `okf_version: "0.3"` and bundle metadata plus one
  Markdown file per concept under `concepts/`, every non-index file carrying YAML frontmatter with a
  non-empty `type` and the trust signals (`sources`, `usage_window`, `generated`, `verified`,
  `status`, `superseded_by`, `stale_after`), plus a `log.md` entry; slugs that could escape the
  bundle are refused.
- **OBO** — Flat File 1.4 (header, `[Term]` and `[Typedef]` frames with `id`, `name`, `namespace`,
  `def`, `synonym`, `is_a`, `relationship`, `is_obsolete`), OBO Graphs basic JSON (nodes, edges and
  `meta.basicPropertyValues`) and the same graph as a YAML block document (`obo-graphs-yaml`); the
  expressive OWL-axiom level of OBO Graphs is not derived here. Every edge is written with the
  official edge-subject key `sub` (`sub`/`pred`/`obj`), the key the OBO Graphs schema and every
  official example use — round 194 corrected the earlier `subj` key, which no conforming reader
  understood — and the two exported documents decode back through `obo-graphs` to the same labels.

### Interoperability evidence

`tools/__tests__/test_export_interop.py` checks the dist entry against independent parsers rather
than against this package's own tests: rdflib 7.6 parses the Turtle, N-Triples, RDF/XML and JSON-LD
documents and compares each to the reference graph with `isomorphic`, loads TriG and N-Quads into a
dataset (default graph and two named graphs), and parses the SPARQL JSON, XML, CSV and TSV results
with its own result parsers (including a language literal and an unbound cell); PyYAML reads the
OKF frontmatter; obonet reads the OBO flat file; PyYAML reads the OBO Graphs YAML; and the Turtle
export is fed back through the ingestion side's `turtleAdapter` (the suite also round-trips
N-Triples, N-Quads, TriG, RDF/XML and JSON-LD through the matching decoders) and compared
isomorphic to the original graph. `tools/w3c-rdf-suite.py` additionally writes the W3C RDF 1.1
suite reading (`evidence/w3c-rdf-suite.json` in `cortex-docs`): the five syntax suites read
993/993 through the decoders (Turtle 313, N-Triples 70, N-Quads 87, TriG 357, RDF/XML 166), and the
export round trip over 414 eval inputs × six syntaxes passes 413 per format for
Turtle/N-Triples/N-Quads/TriG/JSON-LD (one empty graph refused) and 395 for RDF/XML (19 refused:
18 literals carrying XML 1.0 C0 controls and one empty graph), 0 failed. Predicate IRIs split at the
last `#`, `/` or `:` whose suffix is an NCName, so URN predicates such as `urn:ex:p` are written as
a generated prefix plus local name instead of being refused. The Turtle/TriG and
N-Triples/N-Quads readers also accept the RDF 1.2 surface syntax: triple terms `<<( s p o )>>`,
reified triples `<< s p o ~ r >>`, annotation blocks `{| po |}`, directional language tags
`@en--ltr`, and the `VERSION "1.2"` / `@version` declarations (triple terms and directions only as
objects in N-Triples/N-Quads; reified triples and annotations only in Turtle/TriG). A chunk whose
object is a triple term carries `objectKind: "triple"` with `objectTriple` holding the JSON label of
the three positions (`{subject, predicate, object}`, each `{kind, text, datatype?, language?,
direction?, triple?}`) and `object` holding its canonical `<<( s p o )>>` spelling; a directional
literal carries `objectDirection: "ltr" | "rtl"` beside `objectDatatype`
`http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString`. `tools/w3c-rdf12-suite.py` reads the
W3C `rdf/rdf12` suites (`evidence/w3c-rdf12-suite.json`): **269/269** — rdf-turtle 109/109
(positive 41, negative 36, eval 32), rdf-trig 64/64 (24, 14, 26), rdf-n-triples 34/34 (8, 26),
rdf-n-quads 31/31 (7, 24), rdf-xml 31/31 (2 negative, 29 eval); the expected results are parsed by
the tool's own N-Triples/N-Quads 1.2 reader (rdflib 7.6 cannot read triple terms) and compared by
blank-node isomorphism over triple terms and blank graph names. The same tool round-trips all 87
eval results through `convertUpload` and the four RDF 1.2 writers: **348/348** (87 × turtle, trig,
ntriples, nquads; 80 triple-term, 4 directional, 3 plain inputs; one `refused: empty` per syntax
for the empty `rdf12-xml-tt-01` result). The RDF/XML reader also reads the RDF 1.2 XML surface
(`rdf:version`, `its:dir`/`its:version`, `rdf:annotation`/`rdf:annotationNodeID`,
`rdf:parseType="Triple"`) and canonicalises `rdf:parseType="Literal"` content as Exclusive XML
Canonicalization. The two `c14n` manifests are scored through `convertUpload` and the `canonical`
variant and compared byte for byte: **82/82** (rdf-n-triples 41/41, rdf-n-quads 41/41); the reader
skips horizontal white space between a literal and its language tag or `^^` datatype marker.
`tools/rdf12-competitors.py` measures the same expected files through the reference
implementations: on `c14n` Jena 6.4.0 writes 64/82 byte-exact and rdflib 7.6.0 44/82 (66/82
parsed); on the 29 RDF/XML 1.2 eval inputs Jena is isomorphic on 27/29 and rdflib on 2/29 (23/29
parsed), with Jena rejecting both negative inputs and rdflib accepting both
(`evidence/rdf12-competitors.json`); `tools/__tests__/test_rdf12_competitors.py` carries 7 cases.
`tools/__tests__/test_w3c_rdf12.py` carries 11 cases. The four syntax suites are also judged on acceptance by
`tools/competitor-acceptance.py` (`rdf12` in `evidence/competitor-acceptance.json`): **180/180**
syntax cases match the suite's expectation, beside Jena 6.4.0 166/180, RDF4J 5.3.3 102/180 and
rdflib 7.6.0 80/180. `tools/w3c-jsonld-suite.py` reads
`w3c/json-ld-api`'s `toRdf-manifest.jsonld` (`evidence/w3c-jsonld-suite.json`): the `jsonld` decoder
passes **468/468** — 346 positive evaluations, 106 negative evaluations matched by specification
error code, 16 positive syntax tests — measured through the built dist entry.
`tools/w3c-sparql-results-suite.py` reads every result document under `w3c/rdf-tests`' `sparql/`
(`evidence/w3c-sparql-results-suite.json`): **527/527** through the four decoders (`srx` 465,
`srj` 55, `sparql-csv` 4, `sparql-tsv` 3), and rdflib 7.6's own result parsers agree with a
third-party table on 472/472 documents they can parse (51 skipped: RDF 1.2 triple terms rdflib
refuses), 0 diverged. The same corpus is judged on acceptance by `tools/competitor-acceptance.py`
(`sparqlResults` in `evidence/competitor-acceptance.json`): **527/527** accepted through
`createBuiltinRegistry().resolve(formatId, '1').decoder.decode`, beside Jena 6.4.0 527/527
(`ResultSetMgr.read` with `RS_XML`/`RS_JSON`/`RS_CSV`/`RS_TSV`), RDF4J 5.3.3 523/527 (refusing the
four `sparql12` JSON results that carry `its:dir`) and rdflib 7.6.0 507/527 (refusing 18 JSON and
2 XML documents with RDF 1.2 triple terms). `tools/rdfa-suite.py` reads the W3C RDFa 1.1 suite
(`evidence/rdfa-suite.json` in `cortex-docs`): **1,117/1,119** — 1,111 direct graph isomorphisms
plus 6 ASK fallbacks for six suite defects, 1,157 instances in scope (388 optional RDFa 1.0,
processor-graph and vocabulary-expansion instances excluded by name), 38 query-param variants
excluded from the pure graph comparison and 2 `knownLimitations` (`html5-invalid/0295`,
`xhtml5-invalid/0295`) that follow html5lib's HTML5 tree construction over invalid markup.
`tools/owl2-suite.py` reads the W3C OWL 2 test-suite manifest (`evidence/owl2-suite.json`):
all **103/103** Functional-Style ontology literals decode (83 premise, 18 conclusion,
2 nonconclusion; 0 refused), and all **77** cases carrying a matching RDF/XML counterpart
compare isomorphic — **70 passed, 7 named `KNOWN_SUITE_DEFECTS`, 0 failed** (premise 55/60,
conclusion 14/15, nonconclusion 1/2; 26 cases without a counterpart are parsed only). The
OWL API serialisation artifacts are normalised on both sides (`rdf:type rdf:List` collection
typing dropped; `owl:distinctMembers` rewritten to `owl:members`, which the normative mapping
emits for `DifferentIndividuals` of arity above two). Neither derived input has an official
conformance suite, so `tools/derived-inputs-suite.py` replaces one with third-party fixtures — a
code graph exported from a real `@colbymchenry/codegraph@1.6.7` index by
`tools/codegraph-export.py`, and an OTel trace serialised by the OpenTelemetry JS SDK's
`JsonTraceSerializer` plus a flat JSONL projection — and structural read-back of the decoded
chunks against an independent parse: **3 fixtures, 29 chunks, 0 refusals, 0 span-contract
violations, isomorphic** (`evidence/derived-inputs.json` in `cortex-docs`). The OTLP and JSONL
forms produce identical span labels; content attributes are counted as `contentOmitted` (2 in the
OTLP fixture) and never appear in labels or cells. `tools/skos-shacl-suite.py` judges the two domain
projections: 8 Skosmos test vocabularies decode to **351 chunks, 336 concepts, 10 schemes, 5
collections, 0 span-contract violations, 8/8 detected**, with statement counts and every projected
label checked against `rdflib` (`evidence/skos-shacl.json`); the W3C `data-shapes` SHACL suites
decode core at **121 files / 99 with shapes / 355 chunks / 99 detected / 0 violations** with
`rdflib` agreeing on 176 named shapes and 328 values (0 mismatches), and SHACL 1.2 core at **197
files / 197 parsed / 174 with shapes / 552 chunks / 174 detected / 0 violations** (301 named
shapes / 553 values / 0 mismatches; the 10 RDF 1.2 triple-term files parse since round 269 and
rdflib 7.6 skips them). `tools/obographs-suite.py`
reads the seven official geneontology/obographs JSON/YAML example pairs: **14 files, 3,076 chunks,
0 refusals, 0 span-contract violations**, labels equal to an independent Python projection
(3,076/3,076; 1,538 anchored JSON objects parse back to their source objects), 7/7 pairs
label-equal, 14/14 detected as `obo-graphs` at 0.94, the exporter writes `sub` and no `subj`, YAML
equals JSON, and the exported pair decodes back to the same labels (`evidence/obographs.json` in
`cortex-docs`); PyYAML parses the YAML examples so the block reader is compared value by value
against an independent YAML implementation. `tools/okf-suite.py` reads the 86 official OKF v0.3 bundle documents (4 published bundles
plus the `okf-v0-3-reference` bundle; 59 concepts, 27 `index.md`/`log.md`): **316 chunks (59
concept, 68 source, 189 section), 0 concept refusals, 0 span-contract violations**, 59/59
concept documents label-equal to an independent PyYAML projection (which uses only the null
implicit resolver so all scalars stay strings), 59/59 detected as `okf` (0.97 content, 0.98
`.okf.md`), 27/27 non-concept files still detected as `markdown` and never by `okf`, 86/86
SHA-256 matches, and the exporter's 4 files round trip with equal labels and 0 refusals
(`evidence/okf.json` in `cortex-docs`); the known limits are the YAML subset (no anchors, aliases,
block scalars or multi-line flow collections), blank lines inside folded plain scalars collapsing
to one space, inline links only, no clock-based staleness, and no Attested Computation fields in
the export model. `tools/r2rml-suite.py` reads the mapping half of the W3C RDB2RDF R2RML test
cases (189 files, 26 databases, 63 mapping documents): **57 documents decode to 69 triple maps,
139 predicate-object maps and 69 chunks with 0 span-contract violations**, 57/57 label sets equal
to an independent rdflib projection, 6 structurally invalid negative mappings refused by name and
7 document-level negatives decoded, 63/63 detected as `r2rml` (0.96 content, 0.97 `.r2rml.ttl`
name), no r2rml claim on the 50 non-mapping files or 5 synthetic probes, 189/189 SHA-256 matches
(`evidence/r2rml.json` in `cortex-docs`); the known limits are that the reader projects mapping
documents without executing SQL, RML (CSV/JSON/XML logical sources) is outside the format,
repeated terms are deduplicated and sorted, a referencing object map is read as written, and the
portal's materialiser lifts only the character-column subset (4 of 50 official cases, 46 skipped
with reason). `tools/rif-suite.py` reads the W3C RIF Working Group Core v1.22 test corpus (245 files,
80 `.rif` RIF/XML and 80 `.rifps` Presentation Syntax, 245/245 SHA-256 matches): 77 RIF/XML
documents decode with 78 sentence chunks, 0 span-contract violations and 77/77 sentence sets equal
to an independent ElementTree oracle (11 import-only documents with 20 `Import` records, 33 bare
formula roots); 54 Presentation documents decode and 21 bare fragments composed in the sibling
premise directive scope match the oracle, 2 fragments whose prefixes no sibling declares are
refused `undeclared prefix`; the 3 NegativeSyntaxTest inputs are refused by name in both syntaxes;
160/160 corpus files detected by hint 0.97, 160/160 under `.rifxml`, 127/160 by content, 0/85
metadata/import/version files and 0/4 negative probes claimed, 2/2 positive probes at 0.96; the
two upstream XML quirks (decimal literals typed `xs:integer` in `Builtins_Time-premise.rif`,
double-encoded strings in `Builtins_String-premise.rif`) are recorded by name
(`evidence/rif.json` in `cortex-docs`); the known limits are the Core fragment scope (no rule
execution, no `Import` resolution or entailment, no RIF-BLD/PRD/FLD constructs, no SWRL
translation) and that the official archive is a 2010-generated revision (v1.22) of the 2013 suite.
`tools/swrl-suite.py` reads the W3C SWRL submission's 9 official files (6 `.swrlx` XML and 3
`.owl` RDF, sha256 32/32 with the 20 constructed cases and 3 probes): 21 files decode to 25 rules
with 0 span-contract violations and 32/32 detected, 12 rules refused by name (including the
three upstream examples whose class description is unsupported or whose rule is itself unsafe),
3 syntaxes consistent across XML / RDF / presentation, 0 non-SWRL claims among 80 probes
(`evidence/swrl.json` in `cortex-docs`); the known limits are the Member Submission having no
W3C conformance suite, named classes and datatypes only (no OWL class-description expressions),
no rule execution or DL-safe reasoning, no `SWRL-FOL`, and the human-readable syntax's
data/object property ambiguity resolved by the second argument being a literal.
`tools/xtm-suite.py` reads the `heuer/cxtm` Topic Maps XML conformance corpus (176 fixture files:
161 valid, 13 invalid, 2 probes; sha256 176/176): the 161 valid documents decode to 146 topics and 46
associations with 0 span/id/order/label violations and 161/161 equal to an independent ElementTree
oracle (57 names, 24 variants, 25 occurrences, 74 roles, 36 subject identifiers, 11 subject
locators, 32 item identities, 13 merge maps); the 13 invalid documents are refused by name (13/13),
161 valid documents detected by content, 149 by name hint (the 12 extensionless `.sub` documents
have none), 161 claimed by `xtm`, and 0 of 82 non-XTM probes claimed (`evidence/xtm.json` in
`cortex-docs`); the known limits are that the suite is not a W3C conformance test set, the reader
does not implement the full TMDM merge (mergeMap is recorded, not loaded, and no external document
is fetched), `xsd:anyType` is refused, CXTM canonical numbering is not compared, and XTM 1.0 is not
supported (its namespace sends a file to `xml`).
`tools/wikitext-suite.py` reads the wikitext corpus (38 fixture files: 16 inputs from the MediaWiki `parserTests.txt` at tag `1.43.0`, 13 constructed documents and 9 probes; sha256 38/38, with the upstream GPL-2.0-or-later licence and tag/commit disclosed in `tools/fixtures/wikitext/LICENSE.txt`): the 29 valid documents decode to **40 sections, 22 links, 11 templates, 7 tables, 16 list items and 8 refusals** with 0 span/id/order/label violations, 29/29 equal to an independent Python oracle, 8/29 detected by content, 29/29 by the file-name hint (0 mismatches) and 0 of 109 non-wikitext probes claimed (`evidence/wikitext.json` in `cortex-docs`). The suite is not a MediaWiki parser conformance test -- templates are not expanded, parser functions and extension tags are not evaluated, table rows and cells are counted by row and separator lines rather than parsed as HTML, links keep their source text rather than resolving entities or percent-encoding, and a list-only page is recognised by its file name, not by content.
`tools/dsn-suite.py` reads the DSN corpus (26 fixture files: 16 constructed descriptors in the three forms and 10 probes; sha256 26/26, with the Microsoft ODBC and PostgreSQL libpq references disclosed in `tools/fixtures/dsn/LICENSE.txt`): the 16 valid descriptors decode to **3 sections, 53 parameters and 5 secrets** with 0 refusal leaks and 0 secret values in any chunk, 16/16 equal to an independent Python oracle, 12/16 detected by content, 16/16 by the file-name hint (0 mismatches) and 0 of 110 non-DSN probes claimed (`evidence/dsn.json` in `cortex-docs`). The suite is not an ODBC conformance test -- it reads the three descriptor shapes this repository claims, never resolves or connects to a data source, and refuses what it cannot classify rather than guessing.
`tools/ruleml-suite.py` reads the Deliberation RuleML corpus (14 fixture files: 8 upstream examples
from `RuleML/deliberation-ruleml` branch `1.03` at commit `aba0edff`, 2 constructed documents and 4
probes; sha256 14/14): the 10 valid documents decode to 14 blocks, 41 formulas and 7 named refusals
with 0 span/id/order/label violations and 10/10 equal to an independent Python `ElementTree` oracle,
10/10 detected by content and by the `.ruleml` name hint (0 mismatches) and 0 of 104 non-RuleML
probes claimed (`evidence/ruleml.json` in `cortex-docs`). The upstream repository carries no standalone
`LICENSE` file; its XSD/XSLT headers declare the RuleML Specification License 1.0 (RSL1.0), disclosed in
`tools/fixtures/ruleml/LICENSE.txt`; RuleML publishes grammars and examples rather than one conformance
suite, only the core formula grammar is claimed (`meta`/`oid`/`degree`/`Reify`/`Subsumes`/`Abduce` and
grammar-breaking constructs are refused by name while the remaining formulas decode, the partial path
the official `datalog.ruleml` and `folog.ruleml` examples exercise), legacy 0.91 is not claimed and no
external DTD or schema is fetched.
`tools/biopax-suite.py` reads the BioPAX corpus (36 fixture files: 26 upstream validator `.owl`
examples, 2 Turtle paths and 8 probes; sha256 36/36): the 28 valid documents decode to **1,387
entities** (1,379 from the validator examples and 8 from the Turtle fixtures; 1,190 Level 2 and 197
Level 3 across 3 Level 2 documents; 1,387 class assignments and 3,154 property labels, largest file
1,133 entities) with 0 refusals, 0 span/id/order/label violations, 28/28 equal to an independent
`rdflib` projection, 28/28 detected by content and by the `.biopax*`/`.bp` file-name hint, and 0 of
108 non-BioPAX probes claimed (`evidence/biopax.json` in `cortex-docs`). The upstream fixtures are the
MIT-licensed `BioPAX/validator` repository (commit `9c4dae68`); BioPAX publishes no conformance test
suite, the Level 2 upgrade is by name and does not rebuild participant/stoichiometry models, `owl:imports`
is recorded and not fetched, semantic validator rules are not run, Turtle fixtures are constructed,
and relative IRIs use the fixed synthetic base.
`tools/clif-suite.py` reads the Common Logic corpus (136 fixture files: 132 valid or
partially valid, 2 invalid, 2 probes; sha256 136/136): the 132 decoded documents carry 496 sentences
with 0 span/id/order/label violations and 132/132 equal to an independent Python S-expression oracle,
the 8 sentence refusals match the expected names (6/6 refusal files), 132/132 are detected by name
hint and content, `clif` wins a 132/132 detection tie, and 0 of 80 non-CLIF probes are claimed
(`evidence/clif.json` in `cortex-docs`); the corpus is a 132-file subset of the community
gruninger/colore ontology repository (CC-BY-SA-4.0), not an ISO conformance suite — ISO/IEC 24707
publishes none — the KIF dialect, strings, modules and typed variables are constructed fixtures,
`cl-imports` is recorded and not fetched, and the four upstream authoring-error files (8 refusals)
and two unbalanced-parenthesis files are kept and disclosed as corpus defects.

`tools/export-oracle.py` exercises the exporters against independent readers for the eight formats
the spectrum audit previously recorded as self-referential (`evidence/export-acceptance.json` in
`cortex-docs`): OWL API 5.5.0 parses the Functional-Style, OWL/XML and Manchester exports of one
reference ontology and reports the same 21-axiom summary for all three (3 classes, 1 object
property, 1 data property, 3 annotation properties, 1 individual, 1 subclass, 1 disjoint, 3
annotation assertions, 1 functional object property, 1 functional data property, 1 object
domain/range, 1 data domain/range, 1 class assertion); rdflib 7.6 finds the SKOS Turtle export
isomorphic to the expected 15-triple graph; pySHACL 0.40.2 accepts a conforming data graph and
reports the two named violations (`email`, `name`) for a violating one; Python's `csv` reads the CSV
export (5 rows, 3 columns, CRLF); an independent TSV unescaper round-trips tab, newline and
backslash cells; and the OBO Graphs JSON validates against the official `obographs-schema.json`
(Draft-4, 3 nodes, 2 edges). Building this oracle exposed three real export defects, all fixed: the
Functional-Style and OWL/XML writers emitted `DatatypeProperty` / `<DatatypeProperty>` where OWL 2
uses `DataProperty` / `<DataProperty>`, the OWL/XML writer filled annotation-property domains with
`<Class>` instead of `<IRI>`, and the Manchester writer did not declare annotation predicates used
in `Annotations:` lines (OWL API requires an `AnnotationProperty:` declaration), so all three
syntaxes now emit declarations for used-but-undeclared annotation predicates.
`tools/owlapi-oracle/OWLOracle.java` is the in-repo oracle (compiled against OWL API 5.5.0 and its
37-jar dependency closure, located through `OWLAPI_LIBS`); `tools/__tests__/test_export_oracle.py`
has 9 tests (7 always on, 2 live under `CORTEX_OWLAPI_LIVE=1`).

`tools/__tests__/test_input_interop.py` supplies foreign-producer bytes for the ten input formats
the audit previously recorded as in-repo only: Python `csv`, `tsv`, `email`, `json` and
`ElementTree` plus python-markdown write CSV, TSV, EML, JSONL, XML and HTML documents that decode
to the expected cells and blocks; OBO text matches the obonet writer, a transcript carries four
roles, and OWL API writes an OWL/XML document for the opt-in live check. Markdown is measured
against the 652-example CommonMark 0.31.2 specification corpus (`tools/fixtures/commonmark/spec.json`,
sha256 `d431b29d…`, CC-BY-SA-4.0): all 652 cases agree and the mismatch list is asserted empty. The
Markdown adapter models block-quote and list-item containers on every line before deciding whether
what is left is a heading, so ATX and Setext headings inside `> # Foo`, `- # Foo` and `- Bar` /
`  ---` are placed where CommonMark places them, and a lazily continued paragraph line cannot
become a Setext underline (`> foo` / `bar` / `===` stays paragraph text). It implements CommonMark
ATX headings (0–3 indent, optional closing `#` run, empty headings) and Setext headings, applies
the list-interrupts-paragraph rules (non-empty item; ordered list only when starting at 1),
recognises tabs as four-column tab stops and indented code as four columns from the container
content, and ignores heading markers inside fenced code blocks (including a fence opened inside a
list item and backtick info strings containing a backtick). The TSV adapter now follows TSV rather than CSV quoting: fields are split on the tab and
only `\t`, `\n`, `\r` and `\\` are backslash-escaped (`\x` for any other `x` stays literal), matching
the exporter and making export-to-read round trips lossless. `tools/io-spectrum-audit.py` now
records an external basis for all 42 inputs and all 21 exports — `inputsExternal` 42,
`exportsExternal` 21, both gap lists empty (`evidence/io-spectrum.json`).

### Boundaries

This package is a writer, not a validator or a reasoner: its writers do not expand JSON-LD
contexts, check SHACL conformance, execute SPARQL, or decide which OWL axioms make a consistent
ontology; the JSON-LD reader expands contexts and projects quads but leaves entailment and blank
node identity across documents to `cortex-core`. A graph
that carries constructs its target syntax cannot express is refused with a named error where the
writer knows it cannot be represented faithfully, and the OWL writers state their subset in
`src/formats/owl.ts` rather than approximating it.
