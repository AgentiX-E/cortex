# Ingestion and playground: extraction as a carrier, judgement in the kernel, a portal over both

**Status:** the planned slices landed through round 185; round 186 merged `cortex-ingestion` and
`cortex-export` into one exchange package, `@agentix-e/cortex-io` (`packages/cortex-io/src/ingestion/`
and `packages/cortex-io/src/export/`), with the same public symbols on its root barrel and on the
`./ingestion` and `./export` subpaths. The ingestion and portal slices below are unchanged in content;
references to `cortex-ingestion` name that directory. See `docs/DESIGN-CORTEX-IO.md`. Round 187: the five RDF 1.1 syntax decoders read the full W3C suite (993/993), including the new `rdfxml` decoder (§4, §12). Round 188: `jsonld` joins the built-in decoders and reads the W3C JSON-LD 1.1 `toRdf` suite at 468/468 (§4, §12). Round 189: the four SPARQL 1.1 result decoders (`srx`, `srj`, `sparql-csv`, `sparql-tsv`) join the registry and read the W3C result suite at 527/527, and the playground gains a no-script studio page (`GET /studio`, multipart `POST /upload` and `POST /convert`) over a new multipart reader (§4, §12). Round 190: the RDFa 1.1 decoder (`rdfa`) joins the registry and reads the W3C RDFa 1.1 suite at 1,117/1,119, and the playground adds `GET /api/formats` plus the built-in input-formats list on the studio page (§4, §7, §12). Round 191: the OWL 2 Functional-Style and XML Serialization decoders (`owl-functional`, `owl-xml`) join the registry over one shared structural model and the W3C OWL 2 Mapping to RDF Graphs; the W3C OWL 2 suite reads 103/103 Functional literals decoded and 70/77 RDF/XML counterparts isomorphic with 7 named suite defects and 0 failed (§4, §12). Round 192: the two derived inputs join the registry — `codegraph` (neutral code-graph envelope v1) and `agent-trace` (OTel GenAI OTLP JSON, neutral envelope v1 and flat JSONL) — and the read-back suite decodes 3 third-party fixtures with 29 chunks, 0 refusals and 0 span-contract violations (§4, §12). Round 193: the SKOS and SHACL domain projections join the registry as `skos` and `shacl` over a shared positioned Turtle reader, and `tools/skos-shacl-suite.py` reads 8 Skosmos vocabularies plus the W3C SHACL core and SHACL 1.2 core suites (§4, §12). Round 194: the OBO Graphs decoder `obo-graphs` joins the registry over a block-subset YAML reader and a positioned document reader, `tools/obographs-suite.py` reads the seven official geneontology/obographs JSON/YAML example pairs, and the playground gains SKOS vocabulary and SHACL shape inspection pages and routes (§4, §7.10, §13). Round 195: the Open Knowledge Format input decoder `okf` joins the registry over an extended YAML reader (single-line flow collections, folded plain scalars across lines) and reads the 86 official OKF v0.3 bundle documents (59 concepts, 27 index/log files) with 316 chunks, 0 concept refusals and 59/59 isomorphic labels, and the playground gains an OKF concept inspection page and routes (§4, §7.11, §14). Round 196: the R2RML mapping decoder `r2rml` joins the registry over the positioned Turtle reader, reads the W3C RDB2RDF R2RML test-case mappings (63 documents: 57 decoded, 6 structurally refused by name, 69 triple maps, 57/57 label-equal to an independent rdflib projection), and the playground gains an R2RML mapping page with a CSV table-to-graph lift and their routes (§4, §7.12, §16). Round 197: the RIF Core rule decoder `rif` joins the registry over a positioned Presentation Syntax reader and a RIF/XML front-end (internal DTD entities), reads the W3C RIF Core v1.22 test corpus (245 files: 77 RIF/XML and 54 Presentation files, including 21 fragments composed in the sibling premise's scope, projecting equal to an independent ElementTree oracle, 3 NegativeSyntaxTest inputs refused by name in both syntaxes, 160/160 hint detection), and the playground gains a RIF rules inspection page and their routes (§4, §7.13, §17). Round 198: the SWRL rule decoder `swrl` joins the registry over the XML, RDF and human-readable concrete syntaxes (W3C Member Submission 2004-05-21), reads the 9 official submission files plus 20 constructed cases and 3 probes (21 decoded, 25 rules, 12 refusals by name, 3 syntaxes consistent, 0 non-SWRL claims), and the playground gains a SWRL rules inspection page and their routes (§4, §7.14, §18). Round 199: the XTM topic-map decoder `xtm` joins the registry over the positioned XML tree (Topic Maps XML 2.0/2.1, ISO/IEC 13250-3: identity unions, item-identifier conflicts, reifier uniqueness, strict variant scopes, folded equivalent statements), reads the `heuer/cxtm` corpus (176 files: 161 valid, 13 invalid, 2 probes; 161/161 oracle-equal, 13/13 refusals by name, 0 span/id/order/label violations) and the playground gains an XTM topic-map inspection page and their routes (§4, §7.15, §19). Round 200: the Common Logic decoder `clif` joins the registry over a positioned S-expression reader for CLIF and KIF (ISO/IEC 24707: `cl-text`/`cl-module`/`cl-imports`/`cl-comment`, CLIF and KIF operators, typed bindings, strings, integers, function applications), reads the 132-file COLORE subset plus 2 cases and 2 probes (136 files: 132 decoded, 496 sentences, 8 sentence refusals, 132/132 oracle-equal, 0 span/id/order/label violations), and the playground gains a Common Logic inspection page and their routes (§4, §7.16, §20). Round 201: the BioPAX pathway decoder `biopax` joins the registry over the shared RDF/XML evaluator and Turtle reader (Level 3 and Level 2 classes, Paxtools name mappings, entity chunks anchored to statements about the subject), reads 36 fixture files (26 upstream validator examples, 2 Turtle paths and 8 probes: 28 decoded, 1,387 entities, 0 refusals, 28/28 `rdflib` oracle-equal, 0 span/id/order/label violations, 0/108 non-BioPAX claims), and the playground gains a BioPAX pathway inspection page and their routes (§4, §7.17, §21). Round 202: the RuleML rule decoder `ruleml` joins the registry over a prefix-aware XML reader (Deliberation RuleML 1.0 family in `http://ruleml.org/spec`: `act`/performative blocks, one canonical formula tree per accepted formula, named grammar refusals while the rest of the document decodes), reads 14 fixture files (8 examples from `RuleML/deliberation-ruleml` 1.03, 2 constructed documents and 4 probes: 14 blocks, 41 formulas, 7 named refusals, 10/10 ElementTree oracle-equal, 0 span/id/order/label violations, 10/10 content and hint detection, 0/104 non-RuleML claims), and the playground gains a RuleML rules inspection page and their routes (§4, §7.18, §22). Round 203: the two remaining template families join the registry — `wikitext` (MediaWiki wikitext: masked comments and literal regions, heading sections, internal and external links, nested templates, tables and list-item count) and `dsn` (connection URIs, connection strings and ODBC `.dsn`/`odbc.ini` files, one block per INI section and one symbol per parameter, every credential value withheld from the chunk stream) — completing 24 of 24 template families and 42 built-in input formats; the wikitext suite (16 MediaWiki `parserTests.txt` inputs at tag 1.43.0, 13 constructed documents, 9 probes) reads 40 sections, 22 links, 11 templates, 7 tables, 16 list items and 8 refusals with 29/29 Python oracle equality, the DSN suite (16 constructed descriptors, 10 probes) reads 3 sections, 53 parameters, 5 withheld secrets and 0 secret leaks with 16/16 oracle equality, and the playground gains Wikitext and DSN inspection pages and their routes (§4, §7.19, §7.20, §23). Round 169: `@agentix-e/cortex-ingestion` exists as
a package — the SPI (`src/spi/contracts.ts`), the adapter registry (`src/registry/`), the first four
built-in decoders (`csv`, `jsonl`, `markdown`, `transcript`), physical anchors
(`src/anchors/anchor.ts`), the physical catalogue (`src/catalog/catalog.ts`) and `ingest`
(`src/ingest.ts`). Rounds 170–174: the assembly layer (`src/assembly/`) wires the six gates to the
kernel — learning, grounding, declared ontology, consistency, closure, shapes, query and the gate 6
certificate with the four-level ladder (§6.1–§6.5). Round 175: `@agentix-e/cortex-playground` lands
its first slice — closed component catalogue, ledger capability map, idempotent approval tokens and
a standalone portal page (§7.1), closing E6. Round 176: `tsv` and `html` join the built-in decoders
(§4, six formats through one `createDelimitedAdapter` for the tabular pair) and the AG-UI run
surface lands in `cortex-playground` — event fold, atomic JSON Patch state, approval interrupt and
resume check (§7.2). Round 177: the upload reading lands (`readUpload`, `uploadComponent`,
`renderUploadPage`), and `tools/playground-app.mjs` builds an interactive single-file portal app
whose script is pinned by its SHA-256 digest in the Content Security Policy (§7.3). Round 178: the
durable approval queue and its HTTP/SSE server land on the `./node` subpath (§7.4), and `xml` / `eml`
join the built-in decoders (§4). Round 179: `docx` joins the decoders over a pure zip/inflate layer
(§4), and memory cards with their dual-store merge protocol and card routes land in the portal (§7.5).
Round 180: the extractive knowledge question lands in the portal (§7.6) and `xlsx` joins the built-in
decoders (§4). Round 181: the ontology reasoning view lands in the portal (§7.7) and `pdf` joins the
built-in decoders (§4). Round 182: the browser card vault lands in the portal (§7.8) with a real
Chromium probe across a restart and a server sync, closing E11, and `parquet` joins the built-in
decoders (§4). Round 183: the cross-tab card vault lock lands in the portal (§7.8) closing E12, and
`sql` joins the built-in decoders (§4). Round 184: `@agentix-e/cortex-export` lands its first
slice — twenty serialisers (RDF 1.1, OWL 2 three syntaxes, SKOS, SHACL, SPARQL results four formats,
CSV/TSV, OKF v0.3, OBO 1.4 and OBO Graphs JSON), the export catalog and RFC 9110/6906 content
negotiation (`docs/DESIGN-EXPORT.md`); `turtle` joins the built-in decoders (§4); and the portal
serves `GET /api/export` over the capability map (§10).
The Chinese plan and its progress table are in `cortex-docs` (`docs/PLAN-INGESTION-PLAYGROUND.md`).

## 1. What this document decides

Cortex already owns a dense set of **pure judgement functions**: ontology learning and compilation
under `@agentix-e/cortex-core/ontology`, and knowledge / memory semantics under
`@agentix-e/cortex-core` (facts, edges, assumptions, revision, contradiction, bitemporal queries,
consolidation). What it did not own was the part between a source and those functions: turning
bytes of an arbitrary format into declared input, with anchors a reader can re-check.

Five decisions, taken from the reference plan and recorded here in the repository they govern:

1. **A new package, `cortex-ingestion`, is the execution carrier.** Format decoding, anchor binding,
   candidate pipeline assembly, cross-source orchestration and gated assembly live there. The judgement
   functions themselves stay in `cortex-core`; ingestion imports them and does not reimplement them.
2. **Every candidate carries a physical anchor or it is not a candidate.** A term, fact, mapping,
   metric or constraint without a source digest and a span into the source cannot reach `verified`.
3. **Ingestion never decides semantics.** It may decode, anchor, profile and assemble; it may not
   license a type, resolve a contradiction or approve a change. An LLM may propose inside ingestion
   only as marked `draft`, never as a gate.
4. **`cortex-playground` is a portal, not a second judge.** Every button calls a read-only service or
   an approval API; nothing in the browser is a release gate.
5. **We replicate a competitor's breadth and exceed it in depth.** Replication covers the carrier;
   the depth is what the kernel + certificate chain already provide (replayable certificates, paired
   statistical gates, non-leaking extrapolation, bitemporal and revision-driven erasable memory).

**When this work is not warranted.** If a deployment serves one stable source and never meets
conflicting schemas, wrong joins or definition disagreements, a light semantic manifest is enough. The
full chain exists for multi-source, heterogeneous, evolving knowledge.

## 2. Where the boundary sits

| Layer                       | Owns                                                                                                                                                      | Does not own                                                          |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `cortex-ingestion`          | decode bytes → normalised chunks with spans; bind anchors; profile columns; assemble candidates; run gates 1–2 plumbing; orchestrate                      | semantic verdicts; storage of record; prompts; network                |
| `cortex-core` (`/ontology`) | candidates, typing, edges, admission, grounding, catalogue compilation, model, metrics, firewall, RL materialisation, SHACL report, approval, certificate | decoding, I/O, clocks                                                 |
| `cortex-core` (root)        | knowledge & memory kernels: atoms, units, facts, edges, assumptions, bitemporal, contradiction, consolidation, triage, credit                             | anything format-specific                                              |
| `cortex-playground`         | uploads, run status, evidence-first Q&A, reasoning views, memory timeline, card approval, capability map                                                  | any judgement; any number not produced by the scorer or a certificate |

The one-way dependency rule: `playground → (read-only services of) ingestion → core`. Nothing below
imports anything above it.

## 3. The SPI, as implemented

`packages/cortex-ingestion/src/spi/contracts.ts` holds the whole surface. Five primitives:

| Primitive                       | Shape in code                                                                       | Rule                                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `SourceRef` / `SourceConnector` | `{ uri, kind, tenant, workspace, corpus, collection, cursor }`; `open(ref, cursor)` | the only I/O is injected: `IngestionPorts.readSource`; connectors are optional paging, not a second read path |
| `FormatDetector`                | `probe(bytes, hint) → ProbeResult`                                                  | refuses by name (`empty`, `signature-mismatch`); a probe is pure over bytes and hint                          |
| `Decoder`                       | `decode(blob, ctx) → DecodeOutcome { chunks, refusals }`                            | emits only spans, blocks, rows, turns, cells and labels — never a semantic verdict                            |
| `KernelBinding`                 | `{ category, assembly, functions }`                                                 | a manifest naming which kernel judges the category; the registry stores it and reports it in `capabilities()` |
| `TelemetrySink`                 | `record(TelemetryEvent)`                                                            | `probe` / `decode` / `refusal` events; no text, no payload                                                    |

**Registry verbs.** `register` refuses a key that already exists (`duplicate-format`); `override`
replaces a named key and refuses when there is nothing to replace (`unknown-format`); `resolve` without
a version refuses an ambiguous format (`ambiguous-format`) rather than guessing the newest;
`detectors()` and `capabilities()` are sorted deterministically. A host adapter and a built-in go
through identical validation.

**Refusal vocabulary** (closed): `empty`, `no-detector`, `signature-mismatch`, `invalid-entry`,
`duplicate-format`, `ambiguous-format`, `unknown-format`, `decode-failed`, `duplicate-chunk-id`,
`span-text-mismatch`, `read-failed`. Data problems never throw.

**Detection.** Every detector probes; the highest confidence wins; ties go to the earlier
registration (which `capabilities()` order makes readable). This is why a two-line
`user: …` transcript is a transcript at 0.75 rather than a two-column CSV at 0.7.

## 4. Built-in decoders

| Format       | Chunk unit                                                 | Cells                                            | Refuses                                                                           |
| ------------ | ---------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| `markdown`   | heading-delimited section; leading text kept as `preamble` | —                                                | blank document (`empty`)                                                          |
| `csv`        | header block + one row per data line                       | header → value                                   | unclosed quote; row whose field count differs from the header (never padded)      |
| `tsv`        | header block + one row per data line                       | header → value                                   | same rules as `csv`, tab delimiter                                                |
| `jsonl`      | one chunk per object line                                  | scalars; nested values as JSON text; null → `''` | invalid JSON line; non-object line, by line number                                |
| `transcript` | one turn per line                                          | —                                                | a line outside the closed role vocabulary (`user`, `assistant`, `system`, `tool`) |
| `html`       | one innermost block element; inner markup kept as text     | —                                                | unclosed/mismatched element, unterminated tag/comment/script (by tag)             |
| `xml`        | one leaf element; raw inner text kept, `tag` and `path` labels | —                                            | text outside the root, more than one root, unclosed/mismatched/unterminated markup (by tag or code point) |
| `eml`        | folded header block + one block per `text/plain` or `text/html` part | —                                    | malformed header line, non-identity transfer encoding, non-text part, malformed multipart boundary (by part/line) |
| `docx`       | one block per non-blank paragraph of `word/document.xml`   | —                                                | non-zip, missing part, corrupt stream, unsupported method, unterminated paragraph or run (named) |
| `xlsx`       | one row per non-empty row of sheet 1                       | column letters (`A`, `B`, …)                     | non-zip, missing worksheet, corrupt part, unterminated row/cell/value, out-of-range shared-string index, non-A1 reference (named) |
| `pdf`        | one block per page that carries text (`role: page`, `page` label) | —                                         | non-PDF header, encryption, unresolved reference, malformed object/stream/dictionary/CMap/filter (decode-failed); page tree with a cycle or missing page; no text at all (`empty`) |
| `parquet`    | one row per row-group row (`role: row`, `id: row-N`) | column name → printed value                | missing `PAR1` magic; nested, repeated or INT96 columns; external column files; non-PLAIN dictionary pages; Data Page V2; unsupported encoding or codec; malformed Thrift, RLE, Snappy or gzip (named) |
| `sql`        | one chunk per statement (`symbol` for `CREATE`, `block` for `COMMENT ON`) | `CREATE TABLE`: column name → declaration text; view: name, query (and columns); index: name, table, columns, unique; enum: name, values; comment: target, comment | unsupported statement (`INSERT`, `SELECT`, `ALTER`, `DROP`, …) and every malformed statement, refused by name while other statements still decode |
| `turtle`     | one `symbol` chunk per triple | — | Turtle 1.1: `@prefix`/`@base` and case-insensitive SPARQL `PREFIX`/`BASE`, RFC 3986 reference resolution, IRIREF with `\u`/`\U` escapes, Unicode prefixed names with `%XX` and `\` escapes, `a`, `;`, `,`, blank node labels, `[]` and `[ predicateObjectList ]` property lists, `( … )` collections, `"""…"""`/`'''…'''` long strings, `^^` datatypes, language tags, numeric and boolean literals, base seeded from `ref.uri`; malformed statements refused by name |
| `ntriples`   | one `symbol` chunk per statement line | — | `<iri>`, `_:label`, `"literal"` with `@lang`/`^^<datatype>`, optional whitespace, `\u`/`\U` escapes; relative IRI, literal or non-IRI predicate, missing dot, trailing content, graph label refused by name (`at line N`) |
| `nquads`     | one `symbol` chunk per statement line | — | the N-Triples grammar plus an optional `<iri>`/`_:label` graph label (`graph`, `graphKind` labels); a literal graph label refused by name |
| `trig`       | one `symbol` chunk per triple | — | the Turtle subset plus `GRAPH label { … }`, `label { … }` and `[] { … }` blocks (`graph`, `graphKind` labels), `GRAPH` with no label refused, unclosed block refused at the opening brace |
| `obo`        | one `symbol` chunk per `[Term]`/`[Typedef]`/`[Instance]` stanza, one `block` for the header | stanza tag → raw value | unknown stanza, missing/duplicate `id`, unterminated quote, non-quoted `def`/`synonym`, targetless `relationship`, line without a colon (`at line N`) |
| `obo-graphs` | one `block` graph chunk, one `symbol` chunk per node and per edge | graph: `oboGraphsElement`/`nodeCount`/`edgeCount`/optional `graphId`/`lbl`; node: `nodeId`/optional `lbl`/`nodeType`/`propertyType`; edge: `sub`/`pred`/`obj`; all three: meta labels `version`/`deprecated`/`definition`/`synonyms`/`xrefs`/`comment`/`subset`/`basicPropertyValues` | OBO Graphs JSON and its YAML projection over a block-subset YAML reader (`src/ingestion/text/yaml.ts`: block mappings and sequences, plain and quoted scalars, YAML 1.2 escapes, folded multi-line quotes, comments, `---`; flow collections only when empty, anchors/aliases/block scalars refused by name); graph or root defects refuse as `obo-graphs: …`, a bad graph, node or edge refuses individually (`obo-graphs: graph N node M: …`) without hiding the other units; empty source, empty `graphs` without refusals or an empty YAML document `empty` |
| `rdfxml`     | one `symbol` chunk per triple | — | RDF/XML 1.1 plus the RDF 1.2 XML surface: node and property elements, typed nodes, property attributes, `rdf:about`/`rdf:ID`/`rdf:nodeID`, `rdf:parseType` Resource/Collection/Literal/Triple, `rdf:li` numbering, `rdf:ID` reification, `xml:base`/`xml:lang` scoping, namespace inheritance; `rdf:version` (`1.1`/`1.2`/`1.2-basic`), ITS `its:dir`/`its:version` consumed under 1.2 for `rdf:dirLangString`, `rdf:annotation`/`rdf:annotationNodeID` (`rdf:reifies <<( s p o )>>`), `rdf:parseType="Triple"` (ignored without a 1.2 version); `rdf:parseType="Literal"` writes the Exclusive XML Canonicalization lexical form of its content (expanded empty elements, visibly utilized namespaces rendered once per subtree, sorted attributes, text/attribute escaping); XML and RDF/XML syntax violations refused by name |
| `jsonld`     | one `symbol` chunk per RDF quad projected from the expanded document | `subject`/`predicate`/`object`/`objectKind` (+ `objectDatatype`/`objectLanguage`/`graph` when present) | JSON-LD 1.1 expansion and to-RDF: local/remote/scoped contexts, `@base`/`@vocab`/`@import`/`@version`/`@propagate`, containers (`@list`/`@set`/`@index`/`@id`/`@type`/`@graph`/`@language`/`@direction`/`@nest`), `@reverse`, `@json`, `@included`, `@value`/`@language`/`@type`/`@index`/`@direction`; ill-formed documents, context and value-shape violations refused by name (`jsonld: <code>: …`) |
| `rdfa`       | one `symbol` chunk per triple | `subject`/`predicate`/`object`/`objectKind` (+ `objectDatatype`/`objectLanguage` when present) | RDFa 1.1 over HTML4/HTML5/XHTML1/XHTML5/XML/SVG: core + XHTML1 initial contexts, `@prefix`/`@xmlns:`/`@vocab`, CURIE/term/IRI resolution, the §7.5 processing sequence, incomplete triples, `@inlist` lists, `@role` → `xhv:role`, `<base>`/`xml:base`, HTML `@datetime`/`data`/`meter`/`rdf:HTML`, XML/HTML literals; malformed XML refused (`decode-failed`), unresolvable references skipped, no triples `empty` |
| `owl-functional` | one `symbol` chunk per mapped triple | `subject`/`predicate`/`object`/`objectKind` (+ `objectDatatype`/`objectLanguage` when present) | OWL 2 Functional-Style Syntax: `Prefix(name:=<IRI>)`, `Ontology(...)`/`Import`, `#` comments, escapes, `^^`/`@lang`, overridable built-in prefixes, tolerant `SubClassOf(| …)`; W3C OWL 2 Mapping to RDF Graphs (Table 1, `owl:Axiom` annotations, split symmetric axioms, negative assertions, n-ary groups, facet lists); syntax error refused `owl-functional: … at offset N`, empty source `empty` |
| `owl-xml`    | one `symbol` chunk per mapped triple | same labels as `owl-functional` | OWL 2 XML Serialization: `xsd:anyURI` against inherited XML Base, `abbreviatedIRI` only for declared `Prefix`, entity elements with one IRI/abbreviatedIRI and no children, `Literal` language XOR datatype, `FacetRestriction` spellings, `<Import>` base-resolved, root `Ontology` in the OWL namespace; same mapping and chunk contract; errors refused `owl-xml: …` |
| `skos` | one `block` per concept scheme, one `symbol` per collection or concept | `skosElement`/`schemeIri` or `collectionIri`/`conceptIri`; literals `prefLabel`/`altLabel`/`hiddenLabel`/`definition`/`scopeNote`/`notation` as `text@language` lists; relations `broader`/`narrower`/`related`/`exactMatch`/`closeMatch`/`broadMatch`/`narrowMatch`/`relatedMatch`/`inScheme`/`topConceptOf`/`memberOf`; `deprecated`; scheme `title`/`description`/`topConcept`/`conceptCount`; collection `prefLabel`/`member`/`ordered` | SKOS over positioned Turtle: `skos:ConceptScheme`/`Collection`/`OrderedCollection`/`Concept` classification (typed or by concept predicate), SKOS Reference entailments (inverse `broader`/`narrower`, symmetric `related` and match properties, `hasTopConcept`/`topConceptOf` inverses, `topConceptOf` into `inScheme`, `member` into `memberOf`), SKOS-XL `literalForm` labels, `memberList` expansion with cycle-safe rdf list walking, `owl:deprecated "true"`; empty source, no triples or no units `empty`; tokenizer failures refuse the source, bad statements refuse individually, prefix `skos:` |
| `shacl` | one `symbol` chunk per shape | `shaclElement`/`shapeId`/`shapeKind`, one label per SHACL predicate by local name (values sorted, `text@language`, lists as `( item … )`) | W3C SHACL over the same positioned Turtle reader: every subject stating a SHACL predicate or typed `sh:NodeShape`/`sh:PropertyShape`, excluding validation-report predicates and the SHACL 1.2 `sh:shape` data annotation; `sh:path` or `sh:PropertyShape` makes a property shape, a `sh:NodeShape` type makes a node shape, contradictions reported as `both`; unknown SHACL predicates and extensions carried verbatim; empty source, no triples or no shapes `empty`; prefix `shacl:` |
| `r2rml` | one `symbol` chunk per TriplesMap | `r2rmlElement`/`triplesMapId`, `logicalTable`/`subject`/`predicateObjectMaps` as compact JSON, optional `subjectClass`/`subjectGraphs`/`r2rmlBase` | R2RML (W3C Recommendation 2012-09-27) over the positioned Turtle reader: `rr:tableName` or `rr:sqlQuery` with `rr:sqlVersion`, term maps (`rr:constant`/`rr:column`/`rr:template` with `rr:termType`/`rr:language`/`rr:datatype`/`rr:inverseExpression`), classes, graph maps, predicate-object maps with referencing object maps and join conditions; structurally invalid maps refused `r2rml: …`; content 0.96, `.r2rml.ttl`/`.r2rml` hint 0.97; plain Turtle, manifests and direct-mapping graphs stay `turtle` |
| `okf` | one `block` concept chunk (the frontmatter span), one `symbol` chunk per `sources[]` entry, one `block` per body region (`preamble` or `section-M`) | concept: `okfElement`/`okfType`/`trustTier` + optional `title`/`description`/`resource`/`tags`/`status`/`supersededBy`/`staleAfter`/`generatedBy`/`generatedAt`/`verifiedBy`/`verifiedAt`/`runtime`/`parameters`/`computation`/`executorResource`/`executorReceipt`/`attesterResource`/`usageFrom`/`usageTo`; source: `sourceIndex`/`sourceResource` + optional `sourceId`/`sourceTitle`/`sourceAuthor`/`sourceUsageCount`/`sourceLastModified`/`sourceUsageFrom`/`sourceUsageTo`; region: `region`/`link` or `heading`/`level`/`links` | OKF v0.3 frontmatter (first-line `---`, next `---`, YAML mapping, `type` required, duplicate keys refused) over `src/ingestion/text/yaml.ts` (single-line flow collections now supported, plain scalars fold across deeper-indented continuation lines); §5 provenance/trust/lifecycle fields, §11.2 scalar-as-list coercion for `tags`/`sources`/`verified`/`parameters` (`tags` never split on commas), RFC 3339 date or offset date-time timestamps, trust tier `unverified`/`machine-confirmed`/`human-reviewed`, `sources[]` entries missing a `resource` refused individually and kept in ordinal order; body split into `preamble` and `# … ######` sections with `[text](target)` link targets (fragments dropped, images and reference-style links excluded); `index.md`/`log.md` and any file without an OKF frontmatter concept are not claimed (`okf` content 0.97, `.okf.md` hint 0.98) |
| `rif` | one `symbol` chunk for the directive block (`rifElement=directives`) and one per accepted sentence (`rifElement=rule` or `fact`) | directives: `rifSyntax`, `rifPrefixes`/`rifImports` as compact JSON, optional `rifBase`; sentence: `rifIndex`, `rifQuantifier`, optional `rifVariables`, `rifSyntax`, `rifHead`/`rifBody` (rule) or `rifFormula` (fact) as compact JSON | RIF Core (W3C Recommendation 2013-02-05) in both concrete syntaxes: Presentation Syntax (positioned lexer and recursive-descent parser) and RIF/XML over `parseXml` with internal DTD entity declarations (`&rif;`/`&xs;`/`&rdf;`), one canonical formula tree for both; implicit RIF-DTB §2.2.2 prefixes (`xs`/`rdf`/`rif`/`func`/`pred`), repeated declaration and reserved prefix rebinding refused, `Base` resolution, safeness and free-variable checks against the §6.1 binding patterns (`pred:iri-string` `(b,u)`/`(u,b)`, `pred:list-contains` `(b,u)`); `.rifps`/`.rifxml`/`.rif` hint 0.97, RIF root bound to the RIF namespace or a Presentation `Document(` after comments 0.96; test metadata XML, RDF and Turtle files stay theirs |
| `swrl` | one `symbol` chunk per accepted rule (`swrlElement=rule`) | `swrlIndex`, `swrlSyntax` (`xml`/`rdf`/`presentation`), `swrlHead`/`swrlBody` as compact JSON atom arrays, optional `swrlVariables` (space-separated) and `swrlName` | SWRL (W3C Member Submission 2004-05-21) in its three concrete syntaxes: XML (`swrlx:Ontology`, `ruleml:imp`, `_body`/`_head`, `_rlab/@href` rule names, `classAtom`/`datarangeAtom`/`individualPropertyAtom`/`datavaluedPropertyAtom`/`sameIndividualAtom`/`differentIndividualsAtom`/`builtinAtom`), RDF (`swrl:Imp`, the six atom classes, `swrl:Variable`, `rdf:parseType="Collection"` or explicit `swrl:AtomList`) over RDF/XML or Turtle, and the human-readable syntax (`a ∧ b -> c`, `→`/`⇒`, `?x`, `<IRI>`, `swrlb:`, literals); one canonical atom tree (`class`/`range`/`object`/`data`/`same`/`different`/`builtin`), safeness (`unsafe variable ?x`) and empty-head refusals, unsupported class descriptions refused by name while other rules are kept, rule names resolved against the base IRI, no document block; `.swrl`/`.swrlx` hint 0.97, content 0.96; test metadata, OWL documents and plain RDF/XML stay theirs |
| `xtm` | one `block` for the topic map root (`topicMap`), one `symbol` per `<topic>` (`topic-N`) and per `<association>` (`association-N`) | `xtmElement`, `xtmVersion`, optional `xtmId`; `xtmItemIdentities`/`xtmMergeMaps`/`xtmSubjectIdentifiers`/`xtmSubjectLocators`/`xtmTypes`/`xtmNames`/`xtmOccurrences`/`xtmRoles`/`xtmScope` as compact JSON, optional `xtmIndex` | Topic Maps XML 2.0/2.1 (ISO/IEC 13250-3) over the positioned XML reader: `topicMap@version` (`2.0`/`2.1`), document-level `itemIdentity`/`mergeMap`/`reifier` (mergeMap recorded, not loaded), XTM 2.0 `topic@id` with `#fragment` topic references against XTM 2.1 `subjectIdentifierRef`/`subjectLocatorRef`/`reifier` elements, names with variants, occurrences (`resourceRef`/`resourceData`, `xsd:string` default, `xsd:anyURI` resolved against the document IRI, `xsd:anyType` refused), associations and roles; ID and `reifier` uniqueness, item-identifier conflicts refused (`item identifier "…" is shared by …`), equivalent statements folded, variant scope required to be a strict superset of its name scope; `.xtm` hint 0.97, content 0.96; XTM 1.0 (another namespace) and plain XML stay theirs |
| `clif` | one `block` for the CLIF/KIF text header, one `block` per `cl-module`, one `symbol` per sentence | `clifElement`/`clifSyntax`, optional `clifName`, `clifImports` (JSON array), `clifModule`, `clifIndex`, `clifFormula` (typed JSON formula tree), optional `clifVariables` | Common Logic (ISO/IEC 24707) in CLIF and KIF: `cl-text`, top-level and module `cl-imports`/`cl-comment`/`cl-module`, CLIF `and`/`or`/`not`/`if`/`iff`/`forall`/`exists`/`=` and KIF `=>`/`<=>`, variables `?x`, typed bindings, names, strings, integers, function applications and nullary atoms; `;` line and `/* */` block comments; per-sentence refusal with its real code point while keeping the other sentences, document refusal for unbalanced parentheses or a malformed text/module header; `.clif`/`.kif` hint 0.97, content 0.96; plain S-expressions stay theirs |
| `biopax` | one `symbol` per typed BioPAX entity (`entity-N`) | — | BioPAX (Biological Pathway Exchange, OWL DL ontologies serialised as RDF/XML or Turtle): Level 3 and Level 2 classes in the `biopax-level3.owl#` / `biopax-level2.owl#` namespaces, Level 2 classes and properties upgraded by name through Paxtools' mappings (`catalysisDirection` enumeration literals normalised) while unmapped terms keep their source spelling; every statement about a subject is one entity chunk with `biopaxElement=entity`, `biopaxClass` (sorted classes), `biopaxIri`, `biopaxLevel` (`2`/`3`) and one label per property (sorted, comma-joined values; literals keep `@language`); RDF/XML through the shared evaluator with code-point spans and Turtle through the shared reader; relative IRIs against the source URI or the deterministic synthetic base `https://cortex-e.invalid/biopax/document`; `.biopax.owl`/`.biopax.rdf`/`.biopax.ttl`/`.bp.owl` hint 0.97, content 0.96; Level 1, plain OWL/RDF and non-BioPAX Turtle stay theirs |
| `ruleml` | one `block` per `<act>` wrapper (`act-N`) and per performative (`performative-N`), one `symbol` per accepted top-level formula (`formula-N`) | block: `rulemlElement` (`act`/`performative`), optional `rulemlPerformative`/`rulemlMapClosure`/`rulemlActIndex`; formula: `rulemlElement` (`formula`), `rulemlIndex`, `rulemlKind`, `rulemlPerformative`, `rulemlFormula` (compact JSON), optional `rulemlVariables` (space-separated), `rulemlMapClosure`, `rulemlActIndex`, `rulemlName` | Deliberation RuleML 1.0-family (`http://ruleml.org/spec`): `<RuleML>` with `<act>` wrappers and `<Assert>`/`<Retract>`/`<Query>`/`<Rulebase>` performatives over the core formula grammar (`<Atom>`, `<Implies>`, `<Equivalent>`, `<And>`, `<Or>`, `<Forall>`, `<Exists>`, `<Neg>`/`<Naf>`, `<Equal>`, `<Expr>`) and term grammar (`<Var>`, `<Ind>`, `<Data>`, `<Skolem>`, `<repo>`/`<resl>`, `<Fun>`, `<slot>`), resolved prefix-aware so any prefix or the default namespace works; each formula is canonicalised (an `op` edge or direct `<Rel>`, `if`/`then` or positional implication, `left`/`right` or positional equation, `declare` or bare quantifier variables produce one tree) and anchored on its source element; `<meta>`/`<oid>`/`<degree>`/`<Reify>`/`<Subsumes>`/`<Abduce>` and grammar-breaking constructs are refused by name (`ruleml: …`) while the other formulas still decode; a malformed document, wrong root or wrong namespace is refused whole; `.ruleml` hint 0.97, content 0.96 (root `<RuleML>` in the RuleML namespace); 0.91 (SWRL XML) and other XML stay theirs |
| `wikitext` | one `block` per heading-delimited section (`preamble` or `section-N`), one `symbol` per link (`link-N`), template invocation (`template-N`) and table (`table-N`) | — | unclosed comment, literal tag, table, template or link and empty template name or link target, by name while the rest of the page decodes; a page with no structure (`empty`) |
| `dsn` | one `block` per INI section header (`section-N`), one `symbol` per descriptor parameter (`param-N`) | parameter labels `dsnForm`/`dsnKey`/`dsnCategory`/`dsnValue` or `dsnSecret=present`; a secret value never enters a chunk | by name: missing `=`, empty key, unclosed quote or brace, empty section name, malformed port; whole document: `not a data source descriptor`, unsupported URI scheme, no host or database path |
| `codegraph` | one `symbol` chunk per node and per edge, one `block` for the header | node: `symbolId`/`qualifiedName`/`kind`/`language`/`file`/line and column ranges/`signature`/`doc`; edge: `source`/`target`/`kind`/`resolution`/`confidence`/`resolvedBy`/`callSite*` | Neutral code-graph envelope v1 (`schemaVersion: 1`): optional header (`generatedBy`/`language`/`repo`/`revision`/`generatedAt`), `nodes[]` and `edges[]`; document defects (non-object root, unsupported `schemaVersion`, non-array `nodes`/`edges`, duplicate id, `endLine` before `startLine`, wrong field types) refused `codegraph: …`; a bad node/edge refused individually; success labels carry `graphElement` (`header`/`node`/`edge`) and `repo`/`revision`; empty source or no units `empty` |
| `agent-trace` | one `row` per span, one `block` header for JSON documents | `ordinal`/`traceId`/`spanId`/`parentSpanId`/`operation`/`status`/`durationMs` | OpenTelemetry GenAI spans in OTLP JSON (`resourceSpans[].scopeSpans[].spans[]`), neutral envelope v1 (`traceId` + `spans[]`) or flat JSONL (one span per line); header counts spans/traces/errors/orphans, sums tokens, spans wall-clock duration and reports `contentOmitted`; a `parentSpanId` absent from the span set sets `orphan=true`; content attributes (`gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.tool.call.arguments`, `input.value`, …) are never copied into labels/cells, only counted; every unit is `contentLevel=metadata` and keeps raw span text as the anchored slice; document defects and unparsable lines refused `agent-trace: …`, bad spans refused individually; empty source or no spans `empty` |
| `srx`        | one `block` for the `<head>` variables, one `row` chunk per `<result>` | variable name → term text; per-cell `<var>.kind` (`uri`/`bnode`/`literal`/`triple`) + `.datatype`/`.language`/`.direction` | W3C SPARQL 1.1 XML results: `<sparql>` root, `<head>`/`<variable>`/`<link>`, `<boolean>` for `ASK`, `<binding>` with `<uri>`/`<bnode>`/`<literal>`/nested `<triple>` (RDF 1.2, printed `<<( s p o )>>`); malformed XML or structure refused as `srx: <detail>` (unclosed element named from the stack) |
| `srj`        | one `block` for `head.vars`, one `row` chunk per `results.bindings` entry | same shape and labels as `srx` | W3C SPARQL 1.1 JSON results: `head.vars`/`links`, `boolean` for `ASK`, terms `{type: uri|bnode|literal|triple, value, "xml:lang", datatype, direction, subject, predicate, object}`; malformed JSON or structure refused as `srj: <detail>` (`missing binding "x".value`, `binding "x".subject must be an object`) |
| `sparql-csv` | one `block` for the header line, one `row` chunk per data line | variable name → raw cell text (no kind labels: CSV carries no term types) | SPARQL 1.1 CSV results: header names without `?`/`$`, RFC 4180 quoting, blank cells empty; wrong-width line or unclosed quote refused per line; content confidence 0.65 so a generic `.csv` table is not claimed (format hint 0.99) |
| `sparql-tsv` | one `block` for the `?var` header line, one `row` chunk per data line | variable name → canonical term text; per-cell `<var>.kind` + `.datatype`/`.language`/`.direction` | SPARQL 1.1 TSV results: `?`/`$` header names, TSV-escaped SPARQL terms (IRI, `_:bnode`, quoted literal with `^^<dt>`/`@lang`/`--dir`, numeric and boolean shorthand); per-line refusal names the column and the offending term |

`xtm` reads Topic Maps XML over the positioned XML tree (`src/ingestion/text/xml.ts`): the root requires a
`version` of `2.0` or `2.1`; topics are unified by item identifier, id, subject identifier and
subject locator (union-find) and the four identity forms are validated per version (XTM 2.0 needs an
XML `id` and `#fragment` references; 2.1 adds the `subjectIdentifierRef`/`subjectLocatorRef`/`reifier`
elements and allows exactly one identity); names with variants, occurrences with
`resourceRef`/`resourceData`, types, scopes, associations and roles are validated and folded by
statement signature, `reifier` names must be unique after folding, and an item identifier shared
across kinds or a variant scope that is not a strict superset of its name's scope is refined by name
(`xtm: …`). The chunk contract follows the ordered source: the `topicmap` block covers the root open
tag and the `topic-N`/`association-N` symbols are sorted by span start.
`clif` reads Common Logic (ISO/IEC 24707) in CLIF and KIF over a positioned S-expression tokenizer
and recursive-descent parser (`src/ingestion/clauses/common-logic.ts`): `;` line comments, `/* */`
block comments, single- and double-quoted strings (with the raw-string token) and an exact code-point
start for every form; a top level of `cl-text`, `cl-module`, `cl-imports`, `cl-comment` and bare
sentences; CLIF `and`/`or`/`not`/`if`/`iff`/`forall`/`exists`/`=` and KIF `=>`/`<=>`; variables
`?x`, typed bindings `(x Class)`, names, strings, integers, function applications and nullary atoms.
CLIF markers are tested before KIF markers when a document does not settle its dialect. A malformed
sentence is refused with a named failure carrying its real code point while the rest of the document
decodes; unbalanced parentheses or a malformed text/module header fail the whole document
(`clif: …`). The adapter emits the text block, one `module-N` block per `cl-module` and one
`sentence-N` symbol per sentence sorted by span start, with `clifElement`, `clifSyntax`, optional
`clifName`/`clifImports`/`clifModule`, `clifIndex`, `clifFormula` (JSON) and optional
`clifVariables`; `.clif`/`.kif` hint 0.97 and content 0.96.

`biopax` reads BioPAX pathway documents (Biological Pathway Exchange — an OWL DL ontology
serialised as RDF/XML, and in practice Turtle) over the shared RDF/XML evaluator and Turtle reader
(`src/ingestion/rdf/biopax.ts`): a subject becomes an entity only when typed by a Level 3 or
Level 2 BioPAX class; Level 2 class and property names are upgraded through Paxtools' published
mapping tables (participants to `PhysicalEntity`, the Level 2 `DIRECTION` enumeration literals on
`catalysisDirection` only) and an unmapped name keeps its source spelling; class names, property
names and values are sorted and deduplicated, literals keep `text@language`, and RDF/XML
code-unit spans are converted to code points. Relative IRIs resolve against the source URI or the
fixed synthetic base `https://cortex-e.invalid/biopax/document` for portal uploads. The adapter
emits one `entity-N` symbol per typed entity whose span covers every statement about that subject,
with `biopaxElement`, `biopaxClass`, `biopaxIri`, `biopaxLevel` and one label per canonical
property; `.biopax.owl`/`.biopax.rdf`/`.biopax.ttl`/`.bp.owl` hint 0.97 and content 0.96 (bound
namespace plus a BioPAX class element in XML, or a BioPAX class term in Turtle), above the generic
RDF/XML and Turtle hints.

`ruleml` reads Deliberation RuleML 1.0-family documents in their XML syntax (`RuleML` root in `http://ruleml.org/spec`, `src/ingestion/rules/ruleml.ts`). Namespaces are resolved prefix-aware so any prefix or the default namespace works; a document whose root is not `<RuleML>` or is outside the RuleML namespace is refused whole, as is malformed XML (internal DTD entities are expanded from the document itself, no external DTD or schema is fetched). The core grammar is claimed — `<act>` wrappers and `<Assert>`/`<Retract>`/`<Query>`/`<Rulebase>` performatives over `<Atom>`, `<Implies>`, `<Equivalent>`, `<And>`, `<Or>`, `<Forall>`, `<Exists>`, `<Neg>`/`<Naf>`, `<Equal>` and `<Expr>`, with `<Var>`, `<Ind>`, `<Data>`, `<Skolem>`, `<repo>`/`<resl>`, `<Fun>` and `<slot>` terms. Each accepted formula is canonicalised (an `op` edge or direct `<Rel>`, `if`/`then` or positional implication, `left`/`right` or positional equation, a `declare` wrapper or bare quantifier variable produce one tree) and anchored on its source element; annotations outside the core (`<meta>`, `<oid>`, `<degree>`, `<Reify>`, `<Subsumes>`, `<Abduce>`) and grammar-breaking constructs are refused by name (`ruleml: …`) while the remaining formulas still decode. The adapter emits one `block` chunk per `act` wrapper (`act-N`) and per performative (`performative-N`) plus one `symbol` chunk per accepted formula (`formula-N`), labelled with `rulemlElement`, `rulemlPerformative`, `rulemlIndex`, `rulemlKind`, `rulemlFormula` (compact JSON) and optional `rulemlMapClosure`/`rulemlActIndex`/`rulemlVariables`/`rulemlName`; `.ruleml` hints at 0.97 and content at 0.96 (root `<RuleML>` in the RuleML namespace), so legacy 0.91 and other XML stay theirs.

`wikitext` reads MediaWiki wikitext (`src/ingestion/text/wikitext.ts`). Comments (`<!-- … -->`) and the content of the literal extension tags `<nowiki>`, `<pre>` and `<code>` are masked to spaces before any structural scan with every offset kept, so markup written inside one is never read as structure; a malformed comment or unclosed literal tag is refused by name and stays masked to the end of the document. The scan then reads 2-6 `=` heading lines as section boundaries (a preamble region before the first heading), internal links (`[[Target|label]]`, `[[Target#fragment]]`), external links (`[https://… label]`, `<url>`, bare URLs), nested `{{template|arg}}` invocations with positional and named arguments, `{| … |}` tables counted by rows and cells with their first caption, and list items counted per document (`listItems`). A malformed construct (`unclosed table`, `unclosed template`, `unclosed link`, `empty template name`, `empty link target`) is refused by name while the rest of the page still decodes; a page with no section, link, template or table in its file is refused `empty`. The adapter emits one `block` per section (`preamble` or `section-N`, labels `heading`/`level` or `region: preamble`) and one `symbol` per link, template and table sorted by `span.start`, labelled `wikitextElement` plus its fields (`wikitextLinkKind`/`wikitextTarget`/optional `wikitextLabel`/`wikitextFragment`; `wikitextTemplate`, compact JSON `wikitextArguments`, `wikitextArgumentCount`; `wikitextRows`/`wikitextCells`/optional `wikitextCaption`); `.wiki`, `.wikitext`, `.mediawiki` and `.wt` hint at 0.97 and content at 0.94 (a heading line, or two of `[[ ]]`, `{{ }}` and `{|`+`|}`), so XML, HTML, JSON, Markdown and plain prose stay theirs. Acceptance reads 38 fixture files (16 inputs from the MediaWiki `parserTests.txt` at tag `1.43.0`, commit `8216997f`, 13 constructed documents and 9 probes; the upstream GPL-2.0-or-later licence is disclosed in `tools/fixtures/wikitext/LICENSE.txt`): 29 valid documents decode to **40 sections, 22 links, 11 templates, 7 tables, 16 list items and 8 named refusals**, with 0 span/id/order/label violations, 29/29 Python oracle-equal, 8/29 content-detected, 29/29 file-name winners and hinted, and 0 of 109 non-wikitext probes claimed (`tools/wikitext-suite.py`, `evidence/wikitext.json`). The reader never expands a template or parser function, never builds HTML, counts table rows and cells by row and separator lines, and keeps link text as written without entity or percent-decoding.

`dsn` reads data-source descriptors (`src/ingestion/text/dsn.ts`): a connection URI (including `jdbc:` and `mongodb+srv:`, IPv6 hosts and query parameters), a `;`-separated connection string with `{}`/`''`/`""` quoting, and an ODBC `.dsn`/`odbc.ini` section file. Every parameter is normalised to `{ key, category, value?, secret, section? }` with one of five categories (`driver`, `location`, `database`, `credential`, `option`); a credential key is never copied out — the parameter carries `secret: true` and no value and its span anchors the key token only (the `:` separator for a URI userinfo password). A structurally malformed parameter is refused by name while the rest still decode; a document that is not a descriptor, names an unsupported URI scheme, or has neither a host nor a database path is refused whole. The adapter emits one `block` per INI section (`section-N`, `dsnElement=section`, `dsnSection`) and one `symbol` per parameter (`param-N`, `dsnElement=parameter`, `dsnForm`, `dsnKey`, `dsnCategory`, `dsnValue` or `dsnSecret=present`, optional `dsnSection`) sorted by `span.start`, and never emits a chunk whose text, labels, id or refusal detail contains a secret; `.dsn`, `.odbc.ini` and `odbc.ini` hint at 0.97 and content at 0.95 (a known-scheme URI, an INI file with an ODBC/DSN section or a recognised data-source key, or a connection string with at least one recognised identifier-shaped key). Acceptance reads 26 fixture files (16 constructed descriptors and 10 probes; no upstream conformance suite exists, and the Microsoft ODBC and PostgreSQL libpq references are disclosed in `tools/fixtures/dsn/LICENSE.txt`): 16 valid descriptors decode to **3 sections, 53 parameters and 5 withheld secrets** with 0 secret leaks, 16/16 Python oracle-equal, 12/16 content-detected, 16/16 file-name winners and hinted, and 0 of 110 non-DSN probes claimed (`tools/dsn-suite.py`, `evidence/dsn.json`).

`csv` and `tsv` are one implementation (`createDelimitedAdapter`): the format is a declaration of
name, delimiter and extensions. `html` keeps the raw inner markup as the chunk's text because the
span must address it; `visibleText` is the separate step that removes tags and decodes entities for
a reader, so the anchored evidence and the words shown are not confused. `html` and `xml` share
`src/text/markup.ts` for the code-point index and the quote-aware tag end, so the two decoders agree
on where a span starts. `xml` is deliberately not an XML processor: it checks element structure and
markup termination (one root, matched tags, terminated comments, CDATA, processing instructions and
declarations including an internal DTD subset) and reports leaf elements with `tag` and `path`
labels; attributes, entities, namespaces and mixed content around child elements are not parsed,
and there is no DTD, schema or external-entity access. `eml` decodes the identity transfer encodings
only (`7bit`, `8bit`, `binary`), one multipart level, and `text/plain` / `text/html` parts; a
quoted-printable or base64 part, a non-text part or a malformed boundary is a named refusal.

`docx` sits on `src/archive/`: a pure RFC 1951 raw inflate (`inflate.ts`: stored, fixed and dynamic
Huffman blocks; over-subscribed trees, invalid codes, length/distance out of range, truncated
streams and output over `MAX_INFLATED_BYTES` = 16 MiB are named refusals) and a ZIP central-directory
reader (`zip.ts`: one-disk, no encryption, no ZIP64, at most 1,024 entries, stored or deflate only,
every header and payload bounds-checked). The decoder reads only `word/document.xml`, joins each
paragraph's `w:t` runs with `w:tab` / `w:br`, decodes the five predefined entities and numeric
character references (unknown ones stay as written), and emits each non-blank paragraph as a block
labelled `role: paragraph`, with spans over the paragraphs joined by LF. Headers, footers, comments,
tracked deletions, styles, numbering and table structure are not read; the archive and inflate
layers take bytes and return values, so no `node:zlib` or I/O enters the package.

`xlsx` reuses both layers and the same tag-end rule: it reads `xl/worksheets/sheet1.xml` and, when
present, `xl/sharedStrings.xml`, and emits one `row` chunk per non-empty row with cells keyed by
column letters sorted by column number (`AA` after `Z`) and text equal to the values joined by tabs,
so the decoded projection is the row lines joined by LF and every span addresses it. Shared strings
concatenate their `<t>` runs, inline strings come from `<is>`, booleans print as `true` / `false`,
other cells contribute their cached `<v>` (a formula contributes its cached value and is not
evaluated), dates stay their serial numbers because number formats are not read, and only the first
worksheet is decoded — other sheets, styles, merged cells and the relationship map are not read.
Malformed archives, a missing worksheet, unterminated row/cell/value elements, out-of-range
shared-string indices and cell references that are not A1-style are named `decode-failed` refusals;
a sheet with no cell values is `empty`.

`pdf` is the eleventh decoder and the first one with a document model rather than a single XML part
(ISO 32000-1). It scans `N G obj … endobj` objects (a body inside a stream payload is not parsed),
expands `/Type /ObjStm` object streams (a top-level object wins over its packed copy), takes the page
tree from a `/Pages` root that has no `/Parent` — the lowest-numbered one when several exist, or the
lowest-numbered `/Type /Page` object when no root is reachable — and walks `/Kids` with a `seen` set
so a cyclic tree refuses instead of looping. Each page's `/Contents` (one reference or an array) is
decoded through its `/Filter` chain in order: `ASCII85Decode` (`z` zero group, `~>` terminator, a short
final group padded with `84`) and `FlateDecode` (zlib header checked, then the package's own pure
`inflateRaw`); any other filter is refused by name and an empty chain is refused. The content-stream
tokenizer reads literal strings (nested parentheses, backslash escapes, up to three octal digits and
line continuation) and hex strings (whitespace skipped, an odd nibble padded with `0`), and skips
names, numbers, arrays, inline dictionaries and comments. Text operators are interpreted as a state
machine: `BT`/`ET`, `Tf` (font selection), `Td`/`TD`/`Tm`/`T*`, `Tj`, `TJ` (an adjustment of 200 or
more thousandths of an em becomes a space), `'` and `"`. Codes map to text through the selected
font's `/ToUnicode` CMap (`begincodespacerange`, `beginbfchar`, `beginbfrange` with scalar and array
targets, expansion capped at `CMAP_MAX_RANGE` = 512 entries per range, code widths tried shortest
first, unmapped codes skipped); a font without a CMap falls back to Latin-1. A page yields at most one
`block` chunk labelled `role: page`, with `id: page-N` and spans over the pages joined by LF; an
empty page emits nothing, a document with no text is `empty` (`pdf has no extractable text`), and
`/Encrypt` or any structural fault is a named `decode-failed`. Not read: font programs (a CID glyph
without `/ToUnicode` is opaque), ligatures and hyphenation, geometric reordering (columns follow the
content stream), annotations, forms and filters other than the two above.

`parquet` is the twelfth decoder. It reads a file whose `PAR1` magic opens and closes it: the
trailing footer length bounds a Thrift Compact `FileMetaData` struct (ceiling 64 MiB), where unknown
fields are skipped by compact type and only the flat schema, row groups and column-chunk page
offsets are taken. A schema is accepted only when it is flat: the root's child count equals the leaf
count, every leaf is `REQUIRED` or `OPTIONAL` with a name, and the physical type is one of
`BOOLEAN`, `INT32`, `INT64`, `FLOAT`, `DOUBLE`, `BYTE_ARRAY` or `FIXED_LEN_BYTE_ARRAY`; nested groups,
`REPEATED` columns, `INT96` and unknown types refuse by name. Column chunks must carry metadata,
match their schema column name and physical type, declare the row group's row count as their value
count and live in the same file. Pages are read in offset order from the first dictionary or data
page: `INDEX_PAGE` is skipped, `DATA_PAGE_V2` is refused, a `DICTIONARY_PAGE` must use `PLAIN` and
fills the chunk's dictionary, and each `DATA_PAGE` (V1) is decompressed whole before an optional
column's definition levels (a four-byte little-endian length prefix followed by the RLE/bit-packed
hybrid at bit width 1) and its values are decoded. Value encodings are `PLAIN` (little-endian
fixed-width numbers, four-byte length-prefixed byte arrays, fixed-length bytes, LSB-first packed
booleans) and `RLE_DICTIONARY` / `PLAIN_DICTIONARY` (one bit-width byte, then the hybrid stream of
dictionary indexes); the hybrid reader handles RLE runs and bit-packed groups, truncates a group to
the declared count and ignores its padding bits. Codecs are `UNCOMPRESSED`, `SNAPPY` (a pure
snappy block decoder: varint length, literal and copy tags of all three widths with bounds checks)
and `GZIP` (header magic, method, optional fields and CRC flag checked, then the package's own raw
inflate and the ISIZE trailer checked against the declared size); every other codec refuses by
name. Rows print as `name=value` pairs joined by tabs in schema order (`null` for an undefined
value), one `row` chunk per row with `role: row`, `id: row-N` and spans over the rows joined by
LF; a file with no rows is `empty` (`parquet has no rows`). Not read: nested or repeated schemas,
`INT96`, Data Page V2, codecs besides the three above, statistics or bloom filters, column indexes
and encryption, and dictionary fallback inside a column (a chunk keeps one dictionary page in front
of its data pages). Every structural fault is a `decode-failed` refusal prefixed `parquet: `.

`sql` is the thirteenth decoder: a flat reader for SQL DDL, not an SQL engine. Its tokenizer works on
code points and yields words (`[A-Za-z_$]` start, `[A-Za-z0-9_$]` or above ASCII continue), numbers,
punctuation `( ) , ; .`, `--` line comments and `/* */` block comments (an unterminated block comment
is refused by code point), single-quoted strings with `''` escapes, and the three quoted-identifier
forms `"…"`, `` `…` `` and `[…]` with their doubled closing characters (`""`, `` `` ``, `]]`); an
unterminated string or identifier refuses by code point. Statements split on a top-level `;`, and
each is parsed and judged on its own: a malformed or unsupported statement becomes a named
`decode-failed` refusal (`sql: …`) while later statements still emit chunks. `CREATE [OR REPLACE]
[TEMP|TEMPORARY] TABLE [IF NOT EXISTS] [schema.]name ( … )` emits a `symbol` chunk per table with
`labels { role: table, name, columns, schema?, temporary?, primaryKey?, unique?, references?,
indexes? }` and one cell per column (column name → the exact declaration text); column definitions
carry their type up to the first constraint keyword and the table constraints (`PRIMARY KEY`,
`UNIQUE [KEY|INDEX]`, `FOREIGN KEY … REFERENCES`, `CHECK`, `KEY`/`INDEX`, `CONSTRAINT name …`) are
collected into the labels, with `REFERENCES` recorded as `column -> table(columns)` and inline
`KEY`/`INDEX` as `name(columns)` or `columns`. `CREATE VIEW … AS <query>` records the name, the raw
query and an optional column list; `CREATE [UNIQUE] INDEX [CONCURRENTLY] … ON table (cols) [WHERE]`
records name, table, columns and `unique`; `CREATE TYPE … AS ENUM (…)` records the value list.
`COMMENT ON TABLE|COLUMN|VIEW|INDEX <target> IS '<text>'` emits a `block` chunk whose `labels`
carry the normalized target (`table:app.users`, `column:app.users.email`) and whose cell is the
unescaped comment text. Ids are prefixed by object kind (`table-`, `view-`, `index-`, `type-`,
`comment-`) and de-duplicated with a `-2`, `-3` suffix. Not read: `ALTER`, `DROP`, `INSERT`,
`SELECT` and every other statement; `CREATE TABLE … AS` or `LIKE`; table options after the closing
parenthesis; type parameters, defaults and generated expressions beyond the constraint keywords;
and `CREATE TYPE` forms other than `AS ENUM`. SQLite is the interoperability witness:
`test_sql_interop.py` runs the same schema through `sqlite3` and the CLI and compares table names,
columns, index and view names.

`turtle` is the fourteenth decoder: a Turtle 1.1 subset kept on code points, one `symbol` chunk per
triple. The tokenizer handles comments, IRIREF (with `\u`/`\U` escapes checked for range and
surrogates, and a decoded character that an IRI forbids refused by code point), prefixed names
(internal `.` and `:` allowed, a trailing `.` is not part of the local name, a `-`-leading local
part refused by code point), blank node labels (internal dots allowed, the trailing dot of a
statement is a terminator), short strings with escapes, language tags, `^^` datatypes, numeric
literals classified as `xsd:integer`/`xsd:decimal`/`xsd:double`, booleans, `a`, `@prefix`/`@base`
and the case-insensitive SPARQL-style `PREFIX`/`BASE`, and the punctuation `. ; , [ ] ( )`. Prefix
maps resolve each prefixed name; a relative IRI resolves against the last `@base` by simple prefix
replacement (a base path other than a trailing replacement, an absolute-path IRI and a relative IRI
without a base are refused by name); the base is seeded from the source `ref.uri` when it is an
absolute IRI (the retrieval IRI, per the W3C test suite). A statement becomes one chunk per
predicate-object pair with `labels { subject, predicate, object, objectKind?, objectDatatype?,
objectLanguage? }` — `objectKind` is `iri`, `blank` or `literal`, and the span covers the subject
through the object for the first triple of a block, the predicate through the object after `;`, and
the object alone after `,`, with `text` equal to the code-point slice. A failing statement is
refused as a unit (`decode-failed 'turtle: …'`) and decoding resumes after its `.`; a tokenizer
failure refuses the whole source; a source with no triples is `empty`. Not supported and refused by
name: long strings (`"""`/`'''`), `[ … ]` property lists (only the empty `[]` anonymous node is
accepted), collections `( … )`, a literal subject, an unknown prefix and malformed escapes. RDF
semantics beyond the surface — blank node identity across documents, language-tag normalisation,
datatype validation and full RFC 3986 base resolution — stay in `cortex-core`. Measured by
`turtle.test.ts` (15 tests) and `test_export_interop.py`, which feeds a Turtle export from
`cortex-export` back through the decoder and compares the rebuilt graph to rdflib's parse of the
same document; rdflib also parses the export itself and asserts isomorphism.

`ntriples` and `nquads` are the fifteenth and sixteenth decoders: the line-oriented RDF 1.1
statement syntax, one `symbol` chunk per statement line anchored to that line. A shared scanner
(knowing no prefixes, numbers, booleans or `a`) reads `<iri>`, `_:label`, `"literal"` with
`@lang`/`^^<datatype>`, escapes decoded with `\u`/`\U` range checks and an IRI-forbidden decoded
character refused by code point; whitespace between terms is optional (the suite's
`minimal_whitespace` writes `<s><p><o>.`), a blank node label may carry internal dots with the
trailing dot acting as the terminator, and a line without a terminating dot, trailing content after
it, a relative IRI, a literal or non-IRI predicate, a graph label in N-Triples or a literal graph
label is a named `decode-failed` refusal (`ntriples: … at line N`, `nquads: … at line N`). `nquads`
adds the optional graph label (`<iri>` or `_:label`) before the dot and records it in the chunk
labels (`graph`, `graphKind`); one `symbol` chunk per substantive line, ids `triple-N`, labels
`{ subject, predicate, object, objectKind?, objectDatatype?, objectLanguage?, graph?, graphKind? }`.
A document with no substantive lines is `empty`. Measured by `rdf.test.ts` (11 tests) and the W3C
suite reading below.

`trig` is the seventeenth decoder: TriG 1.1, the Turtle grammar with graph wrappers. A document is
triples in the default graph plus named blocks — `GRAPH label { … }` (`label` an IRI, prefixed name,
blank node label or `[]` anonymous node), `label { … }` and `[] { … }` — where `GRAPH` may only
carry an explicit label (`GRAPH { … }` is refused by name, as the specification requires). Each
triple chunk carries `graph`/`graphKind` when it came from a wrapper, ids are `triple-N`, a block
closes on `}` with the last statement's `.` optional, a trailing `;` before `}` is legal, and an
unclosed block is refused at the opening brace's code point. Directives, prefixes, base seeding from
`ref.uri` and the rest of the Turtle subset are shared with `turtle`. Measured by `trig.test.ts`
(8 tests) and the W3C suite reading.

`obo` is the eighteenth decoder: OBO Flat File 1.4, one `symbol` chunk per `[Term]`/`[Typedef]`/
`[Instance]` stanza plus one `block` chunk for the header, each anchored to the lines that stated
it. The header's `tag: value` lines become one `block` chunk (labels `ontology?`, `formatVersion?`,
`dataVersion?`); inside a stanza each tag is kept in `cells` and the identity and edges are lifted
into labels (`role`, `id`, `name?`, `namespace?`, `definition?`, `synonyms?`, `isA?`,
`relationships?`, `obsolete?`), ids `<role>-<id>`. A `!` comment outside quotes is dropped, quoted
values honour `\"`/`\\`, and an unknown stanza, missing or duplicate `id`, unterminated quoted
value, non-quoted `def`/`synonym`, targetless `relationship` or line without a colon is a
`decode-failed` refusal named `obo: … at line N`. `property_value`, `xref`, `subset`, `alt_id`,
`replaced_by` and `consider` are preserved in cells without semantics, and no OWL mapping is
attempted. Measured by `obo.test.ts` (8 tests) and `test_export_interop.py` through obonet.

Round 187 closed the RDF 1.1 syntax set. The `turtle` decoder now reads the full grammar the W3C
suite exercises — `"""`/`'''` long strings (three quotes close, a fourth stays an illegal
character), `[ predicateObjectList ]` property lists as subject, object or standalone statement,
`( … )` collections desugared to `rdf:first`/`rdf:rest`/`rdf:nil`, the complete `PN_CHARS_BASE`/
`PN_CHARS` classes with `PN_LOCAL_ESC` and `%XX` in prefixed names, numeric scanning for
`INTEGER`/`DECIMAL`/`DOUBLE` forms, and RFC 3986 §5.2 reference resolution shared through
`src/ingestion/text/iri.ts` (`splitIri`, `removeDotSegments`, `mergePath`, `resolveAgainst`,
`composeIri`). `trig` inherits the same grammar inside graph blocks. A new `rdfxml` decoder reads
RDF/XML 1.1 over a self-built XML tree (`parseXml` with comments, declaration, CDATA, processing
instructions, entities and namespace/`xml:base`/`xml:lang` scoping): node elements (`rdf:Description`
or a typed class element), property elements with `rdf:resource`/`rdf:nodeID`/`rdf:datatype`,
nested node elements and property attributes, `rdf:parseType` `Resource`/`Collection`/`Literal`,
`rdf:li` numbering, `rdf:ID` reification and duplicate-ID detection by resolved IRI, and the
forbidden node/property/attribute name lists. RDF/XML is registered as `rdfxmlAdapter` after `trig`
and exported from the barrel. The W3C RDF 1.1 suite reads 993/993 across the five syntaxes
(`rdf-turtle` 313, `rdf-n-triples` 70, `rdf-n-quads` 87, `rdf-trig` 357, `rdf-xml` 166).

Round 188 adds the twentieth built-in decoder, `jsonld`: JSON-LD 1.1 expansion over the positioned
RFC 8259 reader in `src/ingestion/text/json.ts` (so every member keeps its UTF-16 origin and the
quad's span is the member that produced it), local, remote (`loader` through `IngestionPorts`) and
scoped contexts with `@base`/`@vocab`/`@language`/`@direction`/`@version`/`@propagate`/`@import`,
all containers (`@list`, `@set`, `@index`, `@id`, `@type`, `@graph`, `@language`, `@direction`,
`@nest`), `@reverse` (including a reverse term inside an `@reverse` container, which comes back
positive), `@json` literals, `@included`, and the `@value`/`@type`/`@language`/`@index`/`@direction`
shapes; `expand` → `toRdf` projects expanded nodes to quads (RDF collections for `@list`, blank
nodes through the shared issuer, `i18n-datatype` for `@direction`, the 1.1 well-formed-IRI and
language-tag filter, and drop-not-fail for ill-typed literals), and the adapter turns each quad into
one `symbol` chunk with `subject`/`predicate`/`object`/`objectKind` and optional
`objectDatatype`/`objectLanguage`/`graph` labels, anchored to the member that carried it. A
malformed document is a `decode-failed` refusal whose detail begins `jsonld: <code>: <message>`; a
document that expands to no quad is `empty`. Registered as `jsonldAdapter` after `rdfxml` and
exported from the barrel together with `decodeJsonLd` and its options. The W3C JSON-LD 1.1 `toRdf`
suite reads 468/468 (346 positive, 106 negative, 16 syntax) through `tools/w3c-jsonld-suite.py`, with
the reading committed at `cortex-docs/evidence/w3c-jsonld-suite.json`.

Round 189 adds the four SPARQL 1.1 Query Results decoders, `srx`, `srj`, `sparql-csv` and
`sparql-tsv`. They share one result-to-chunk contract in
`src/ingestion/adapters/structured/sparql-results.ts`: a `block` header chunk whose label
`variables` is the `head` variable list in order, one `row` chunk per solution with `cells[var]`
equal to the canonical term text, per-cell labels `<var>.kind` (`uri`, `bnode`, `literal`,
`triple`) and `.datatype`/`.language`/`.direction` where the syntax carries them, an unbound
variable as an empty cell with no kind label, and an `ASK` result as a single row with
`cells.boolean` and `labels["boolean.kind"]`. An RDF 1.2 triple term is printed canonically as
`<<( s p o )>>` (nested to any depth). `srx` reads a positioned XML tree — the new shared reader
`src/ingestion/text/xml.ts`, also used by the plain `xml` leaf reader — so each chunk's `span`
anchors the element that produced it and `text` is the code-point slice under that span; `srj`
derives the same spans from the positioned JSON reader; `sparql-csv` performs no term decoding and
claims a document on a format hint (0.99) or when every cell looks like a term (content confidence
0.65, below the generic `csv` decoder's 0.7), so a plain `.csv` table is never stolen;
`sparql-tsv` parses the SPARQL term grammar and refuses per line by column
(`sparql-tsv: line 2 column 1: invalid term "abc"`). Registered as `srxAdapter`, `srjAdapter`,
`sparqlCsvAdapter` and `sparqlTsvAdapter` after `jsonld`, exported from the barrel.
`tools/w3c-sparql-results-suite.py` reads every result document under `w3c/rdf-tests`' `sparql/`
and passes **527/527** (465 `srx`, 55 `srj`, 4 `sparql-csv`, 3 `sparql-tsv`), while rdflib 7.6's own
result parsers agree with a third-party table on 472/472 documents they can parse (51 skipped:
RDF 1.2 triple terms rdflib refuses), 0 diverged; the reading is committed at
`cortex-docs/evidence/w3c-sparql-results-suite.json`.

Round 190 adds the twenty-fifth built-in decoder, `rdfa`: RDFa 1.1 over the positioned XML
tree (`src/ingestion/text/xml.ts`) across the HTML4, HTML5, XHTML1, XHTML5, XML and SVG host
languages. The evaluator in `src/ingestion/rdfa/` holds the core initial context (46 prefixes and
`describedby`/`license`/`role`) and the 25 XHTML1 terms (`context.ts`), CURIE/term/IRI resolution
with the fixed XHTML default prefix and ignored `_` prefixes (`curie.ts`), the depth-first §7.5
processing sequence — `@about`/`@resource`/`@href`/`@src`, `@property`/`@rel`/`@rev`, `@typeof`,
incomplete triples, `@inlist` lists and `@role` → `xhv:role` — plus HTML+RDFa's default head/body
subjects, `<base>`, `@datetime` datatype inference, `<data>`/`<meter>` `@value`, `rdf:HTML`,
`xml:lang` priority and the SVG/XML `xml:base` rule (`evaluate.ts`), and XML/HTML literal
construction with namespace declarations sorted onto top-level elements (`literal.ts`). The adapter
chooses the host language from the extension and then the DOCTYPE or root element, emits one `symbol`
chunk per triple anchored to the element that stated it with `subject`/`predicate`/`object`/
`objectKind` and optional `objectDatatype`/`objectLanguage` labels, refuses malformed XML as
`decode-failed` and an empty result as `empty`, and lets the evaluator skip unresolvable references
as the specification requires. `tools/rdfa-suite.py` reads 1,157 in-scope instances across
`rdfa1.1`, `rdfa1.1-lite` and `rdfa1.1-role` (388 optional RDFa 1.0, processor-graph and
vocabulary-expansion instances excluded by name); after excluding 38 query-param instances from the
pure graph comparison, **1,117/1,119 pass** — 1,111 by direct graph isomorphism and 6 through the
suite's own ASK query for six suite defects — with the remaining two (`html5-invalid/0295`,
`xhtml5-invalid/0295`) recorded as `knownLimitations` because their expected graphs follow
html5lib's HTML5 tree construction over invalid markup; the reading is committed at
`cortex-docs/evidence/rdfa-suite.json`.

Every chunk's `text` is the exact code-point substring its `span` names. `checkSpanText` enforces
`span.end - span.start === codePointLength(text)` at the ingest boundary, and `ingest` refuses a
chunk that breaks it (`span-text-mismatch`).

## 5. Anchors and the physical catalogue

- **Source digest.** `sourceHash(bytes) = sha256Hex(hexOf(bytes))`: hex is injective, so this is a
  content digest of the bytes and needs no new export on `cortex-core`'s gated barrel.
- **Anchor.** `{ sourceHash, graph, file?, span? }`, with `span` serialised `start:end` so the anchor
  is a plain JSON value that survives a ledger or a download.
- **Physical catalogue only.** `profileTable` reports per column: kind (`empty` / `numeric` /
  `boolean` / `date` / `text`), nulls, distinct count, order statistics where they exist, and the top
  three values. A column mixing kinds falls back to `text`; nothing about meaning is inferred.

## 6. Gates and certification (next steps, mapped to kernel functions)

The six gates are assembly, not new logic: each one calls kernel functions and records
`produced` / `refused`.

| Gate          | Calls                                                                                                               | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 parse       | `declareDocuments`, `compileOntology`, `foldNamedGraphs`                                                            | wired: decode, span check and `declareDocuments` (`declareChunkDocuments`); `compileOntology` (`compileDeclaredOntology`); `foldNamedGraphs` (`foldDeclaredQuads`, policy required)                                                                                                                                                                                                                                                                                  |
| 2 consistency | `checkFact`, `checkEdge`, `buildKnowledgeUnit`, `licensedEdgeTypes`                                                 | wired: `assembleConsistency` (per-element findings first, unit reading on a clean set; policy required; `licensedEdgeTypes` reached through `checkEdge`)                                                                                                                                                                                                                                                                                                             |
| 3 closure     | `materializeRl`, `diffDocuments`, `fingerprintQuads`                                                                | wired: `materializeDeclaredClosure` (guarded, `onTruncated` required, seed + closure fingerprints); `diffDeclaredDocuments` (both compiled fingerprints)                                                                                                                                                                                                                                                                                                             |
| 4 shapes      | `validateShapes` (+ W3C SHACL core suite as the conformance measure)                                                | wired: `assembleShapeCheck` (`readShapesGraph` then `validateShapes`, `onUnreadShapes` required, focus census kept, `conformanceDisallows` passed through)                                                                                                                                                                                                                                                                                                           |
| 5 query       | `compileMetric`, `chooseTier`, `planAnswer`, `admitOperation`                                                       | wired: `compileDeclaredMetric`, `chooseDeclaredTier`, `admitDeclaredOperation` and `assembleAnswerPlan` (kernel values returned verbatim; the escalation rule stays in `planAnswer`)                                                                                                                                                                                                                                                                                 |
| 6 certificate | `createProposal`, `decide`, `signEvidence`, `verifyEvidence`, `admitPairedGate`, `verifyLedger`, `certification.ts` | wired (round 174): `assemblePairedGate` (`readPairs` then `admitPairedGate`); `assembleProposal` / `decideDeclaredProposal` (`createProposal` / `decide`, `quorum` required as a non-negative integer); `certificateBindingsOf` / `sealCertificate` / `verifyCertificate` (nine scope bindings, `signEvidence` over canonical JSON); kernel `startCertification` / `applyCertification` / `attestCertification` / `certificationPayload` carry the four-level ladder |

The four-level certification ladder (`draft → verified → certified → deprecated`) was added to the
kernel in round 174 as `ontology/certification.ts`; the approval state machines
(`createProposal`/`decide`, `startPublish`/`applyPublishDecision`) were already there. Round 174
wired both through the ingestion release path — the ladder as a pure kernel state machine, the
certificate as nine fail-closed scope bindings sealed with HMAC-SHA256 (see §6.5).

### 6.1 The learning chain, as wired in round 170

`assembleLearning(bundle, config)` runs the ontology learning arm in reading order and stops at the
first stage that refuses, naming the stage:

| Stage        | Kernel call                                                                     | Refusal carries             |
| ------------ | ------------------------------------------------------------------------------- | --------------------------- |
| `documents`  | `declareDocuments` over `bundle.chunks` (`id`, `text`)                          | `DocumentProblem[]`         |
| `candidates` | `extractCandidates` with the caller's `CandidateOptions`                        | `CandidateRefusal` + detail |
| `types`      | `declareTypeSpace` over the caller's declaration                                | `TypeProblem[]`             |
| `typing`     | `typeClaims` (cues alone; keys only)                                            | — (held per term)           |
| `rules`      | `discoverEdges` over typed subjects and the caller's `EdgeRule[]`               | `EdgeProblem[]`             |
| `admission`  | `cueProposal` (zero-token arm) or the caller's `proposal`, then `admitLearning` | `'not-a-proposal'` + detail |

Every declaration is data the caller writes: stopwords, type cues and edge rules have no default
here, and `admitLearning` re-reads every span from the declared chunks — a claim whose span does not
reproduce its key is held with `span-does-not-reproduce-key`, which the assembly suite demonstrates
by passing an external proposal that points at the wrong offset.

One trap the suite records: the caller's stopword list decides whether a multi-word candidate can
consume a cue phrase. With `of` and `kind` left out, `kind of protease` becomes a typed key ending in
`ase`; the mention reader then matches that three-word run instead of `protease`, the words between
two mentions are no longer `is a kind of`, and the `kinase → protease` edge silently disappears.
The kernel is right in both readings — the declaration was the difference — so the assembly test
declares `['is', 'a', 'kind', 'of']` and states why.

The CLI runs the same chain: `node tools/cortex-ingest.mjs <uri> --learn config.json`, where the
JSON file is `{ candidates, types, rules, proposal? }`. Nothing is defaulted by the tool; a missing
file or a refused stage exits 1 with the named reason.

### 6.2 Gate 1's declared side and the grounding chain, as wired in round 171

Gate 1 has two more calls beside reading the corpus, and both are seams here rather than logic:

- `compileDeclaredOntology(document)` passes the caller's `OntologyDocument` to `compileOntology`:
  one class shape per class, property constraints for properties whose domain is that class (a
  property whose domain names a class outside the document contributes no shape), and a fingerprint
  over the OWL and SHACL projections that is independent of input order. No runtime validation is
  added here — the kernel's projection is the only authority on the model.
- `foldDeclaredQuads(quads, policy)` passes host-held graph quads to `foldNamedGraphs`. The policy
  is a **required** argument: the kernel defaults to `default-graph`, and repeating that default at
  the seam would let a host silently fold a named graph — the failure `refuse` exists to expose.
  Graph components are reported by canonical term key (`@default`, `I<urn:…>`); identical triples
  from two graphs collapse to one while `counts` keeps both.

**The grounding chain.** `assembleGrounding(declaration, mentions)` runs `declareIds` and then
`groundMentions`, stopping at the first step that refuses and naming it: `ids` carries the kernel's
`IdProblem[]` (a duplicate identifier or empty label is a broken vocabulary, not an unknown term),
`mentions` the `not-a-list` reason. `termMentions(report)` reads a `LearningReport`'s admitted
terms' `form` — the spelling the corpus carried, not the folded key — so the grounding report's
`index` is the index in `report.terms` and every surface comes back byte for byte. `fabricated` is
the kernel's literal `0`, and an ambiguous label is held with every candidate identifier named;
SPIRES reports identifier accuracy with a fabricated-identifier count of zero on the same premise
(98/100 GO identifiers with GPT-3.5-turbo through ontology grounding against 3/100 from direct
prompting; Caufield et al., 2024).

The CLI's declared flags: `--ontology document.json`, `--fold quads.json [--policy P]`, and
`--ground ids.json` (requires `--learn`, because a mention is only evidence once a term has been
admitted). A refused grounding stage exits 1 with the named refusal; an unreadable declaration file
or a document the kernel cannot iterate exits 1 with a host error; usage errors exit 2.

### 6.3 Gate 2 consistency and gate 3 closure, as wired in round 172

**Gate 2 is one assembly over a declared knowledge unit.** `assembleConsistency(input)` asks the
kernel about every element first — `checkFact` per fact, `checkEdge` per edge against the frame and
the fact map — and returns every finding with the element id attached, the kernel's own
`FactProblem` or `EdgeProblem` inside. Only when both lists are empty does `buildKnowledgeUnit`
run: it is the authority on what no single element can know — two facts under one id, a fact whose
words are not grounded in the frame, a borrowing that was not recorded, and a sentence marker that
neither a fact scoped nor an edge licensed — and keeping it on the clean path preserves its own
precedence (duplicates before facts before edges) instead of re-deriving one here. Reporting every
element finding rather than the first is what makes the gate a reviewer's tool: a twelve-fact card
fails once, not twelve times, and the refusal lists name the fact or edge a person can point at.

`policy` is a required argument: `strict` refuses an unrepresented marker, `record` keeps it in
`unresolved` as the migration reading. A report that does not name its reading cannot be compared
against another report. A host reading JSON must refuse any third value, because the kernel tests
`policy === 'strict'` and any other string would behave like `record` — a typo must not fail open;
the CLI rejects a declaration whose `policy` is neither. `licensedEdgeTypes` is reached through
`checkEdge`, whose `unlicensed-type` detail already spells the connective and the types that class
licenses; a wrapper here would be a second spelling of the same table.

**Gate 3 is two seams.** `materializeDeclaredClosure(quads, options)` runs `materializeRlGuarded`
with `onTruncated` required: `report` keeps a closure whose quadratic `dt-diff` rule compared only
a prefix of the pairs (visible in `datatypePairs.truncated`), `refuse` returns the kernel's named
reason (`datatypePairLimit reached before all pairs were compared`) rather than a complete-looking
closure. The outcome carries the seed fingerprint (`fingerprintQuads(quads)`) beside
`closure.fingerprint`, so "asserted different" and "entailed different" stay separable in a later
diff. `diffDeclaredDocuments(from, to)` returns `diffDocuments`' fixed-order change list with both
compiled fingerprints from `compileDeclaredOntology`, so a diff names the same versions a compiled
model does.

**External frame.** On the closure side the conformance measure is the W3C OWL 2 material: the test
archive (`all.rdf`, 2009-11-18) holds 489 cases, and the working group's results summary lists 355
approved plus 19 extra-credit cases with 70 approved in the RL species
(<https://www.w3.org/2007/OWL/wiki/Test_results>); Schneider and Mainzer's OWL 2 RL/RDF conformance
suite is the larger corpus at more than 700 cases (2009). On the consistency side the literature is
a warning about model judges rather than an endorsement: Regino and Dos Reis (2025) evaluate LLMs
on four RDF triple validation tasks — class and property alignment, URI standardisation, semantic
consistency and syntactic correctness — and report domain generalisation and semantic drift as open
problems needing human-in-the-loop intervention; Kim et al. (2026) note that judge-style triple
deletion buys precision at the cost of coverage; Kumar et al. (2025) read LLM-generated triples on
three axes (semantic plausibility, ontology-grounded type compatibility, structural importance).
The deterministic gate is the cheapest of those readings and the only one whose verdict reproduces
byte for byte.

### 6.4 Gate 4 shapes and gate 5 query, as wired in round 173

**Gate 4 keeps the reader's unread list visible.** `assembleShapeCheck(data, shapes, options)`
calls `readShapesGraph` and then `validateShapes`. `onUnreadShapes` is required: `report` returns
the kernel's `ValidationReport` with `unread` beside it, `refuse` returns a named refusal instead of
a `conforms` that covers less than the shapes graph declared. The distinction is the gate's harder
question — a DASH-generated shapes graph with `sh:name` beside a real constraint is a complete
validation, while a graph whose only constraint is `sh:js` is an empty one — so the caller
names its reading, as it does for truncation in gate 3. The report is the kernel's value verbatim:
`focusCensus` travels with the boolean (`conforms` over zero focus nodes is not a pass), and
`conformanceDisallows` is forwarded without being re-applied here.

The conformance measure is the committed W3C SHACL snapshots, run by `node
tools/shacl-conformance.mjs --check` (and `--suite core12 --check`):

| Suite                          | Fixture   | Cases | Runnable | Partial | Full    | Blocked |
| ------------------------------ | --------- | ----- | -------- | ------- | ------- | ------- |
| W3C SHACL 1.0 core             | 121 files | 98    | 98       | 98/98   | 98/98   | 0       |
| W3C SHACL 1.2 core             | 197 files | 173   | 173      | 173/173 | 173/173 | 0       |
| W3C SHACL 1.2 node expressions | 119 files | 284   | 149      | 149/149 | 149/149 | 135     |

The official implementation report's 121 tests include SHACL-SPARQL cases. Gate 4 binds no query
port, so a `sh:sparql` constraint is reported in `ValidationReport.failures` (and `conforms` is
false) rather than in `unread`; the unread families are `sh:js` and `sh:target` (superseded in
round 252: `sh:target` is read as SPARQL custom targets and the unread family is `sh:js` alone,
§57),
which are refused under `refuse` and listed as `unread` under `report`, never counted as a pass
(`sh:expression` left that list in round 219 with the node-expression library). The
playground validation page passes its Oxigraph `QueryPort`, so `sh:sparql`, `sh:rule` and
`sh:entailment` run end to end there and the failures are printed as a `Failed checks` section. On the 98 core Validate cases the reading is full
report equality, not only the `sh:conforms` boolean, which is the stricter column: the report's own
table has TopBraid and dotNetRDF at 121/121, pySHACL at 119/121, shaclex and Corese at 98/121 and
RDFUnit at 82/121 across that wider 121-test suite
(<https://w3c.github.io/data-shapes/data-shapes-test-suite/>). The next benchmark beyond the
synthetic suite is ERA-SHACL-Benchmark (Martínez-Sarmiento et al., Semantic Web Journal, 2025),
whose 44 unit tests and 275 shapes over real data found engines that pass the W3C synthetic suite
still failing `sh:disjoint` and SPARQL constraints.

**Gate 5 returns the kernel's four verdicts verbatim.** `compileDeclaredMetric`,
`chooseDeclaredTier`, `admitDeclaredOperation` and `assembleAnswerPlan` forward to `compileMetric`,
`chooseTier`, `admitOperation` and `planAnswer`; their results are `MetricCompilation`,
`TierChoice`, `OperationDecision` and `AnswerPlan` unchanged, because re-wrapping them would make a
second spelling of every refusal. The three single calls exist so each gate can be measured on its
own; the plan is the one place the escalation rule lives — a denied or uncompilable metric is a
refusal (`denied`, `metric-uncompilable`) and is never an invitation to try a cheaper tier for the
same actor. A compiled metric carries bound parameters, a row bound of 1,000 and the literal
`modelCalls: 0`.

**External frame for the query gate.** The enterprise text-to-SQL record is the reason the governed
metric and structured tiers exist ahead of the agent. Spider 2.0 (Lei et al., ICLR 2025,
arXiv:2411.07763) has 632 real workflow problems; the same o1-preview agent solved 21.3% of them
against 91.2% on Spider 1.0 and 73.0% on BIRD. BIRD (Li et al., NeurIPS 2023) has 12,751
question–SQL pairs over 95 databases with a human baseline of 92.96% execution accuracy. On the
data.world insurance benchmark (Sequeda et al., 2023) GPT-4 zero-shot over the raw schema answered
16% correctly against 54% when the questions were read over a knowledge-graph representation. The
tier ladder encodes those findings: a declared metric answers with no model call, a fully resolved
vocabulary answers with a structured read, and only a question with unresolved words reaches the
agent.

**CLI.** `--shapes data.json shapes.json [--on-unread-shapes report|refuse]` runs gate 4 and
reports `conforms`, the result count, the focus census and `unread`; `--query query.json` runs gate 5
over a declaration of `catalog`, `vocabulary`, `metrics`, `policy`, `actor`, `question` and an
optional `operation`, reporting the per-metric compilations, the tier choice, the operation
decision and the plan. Both are gate readings placed in the summary, so a refusal is reported with
exit 0; usage errors (`--on-unread-shapes` without `--shapes`, an unknown reading, a missing path)
exit 2.

### 6.5 Gate 6 certificate and the four-level ladder, as wired in round 174

**The ladder is a kernel state machine, not an ingestion convention.** `ontology/certification.ts`
defines `draft → verified → certified → deprecated` as an exhaustive frozen transition table
(`CERTIFICATION_TRANSITIONS`; `draft` can `verify`, `verified` can `certify` or `deprecate`,
`certified` can only `deprecate`, `deprecated` is terminal). Every function is pure: there is no
clock, the time is carried by the event (`at`), and every attempt — including a refusal — is
appended to the record's `history`, so a rejected `certify` stays visible and does not erase the
anchors or gates already recorded. `verify` requires at least one valid physical anchor (a 64-hex
lowercase `sourceHash` and a `span` of the form `start:end` with `end > start`; malformed, missing
and leaky anchors are named `malformed-anchor` / `missing-anchor`); `certify` requires at least one
named gate, all of them passing, and a valid signature, with each gap refused by name
(`gates-open`, `unsigned`, `no-key`, `signature-invalid`); `deprecate` requires a non-blank
`reason`. The signed attestation is domain-separated — `{kind:'certification', id, fingerprint,
anchors, gates}` — so a certification signature can never be replayed as an approval token.

**The certificate binds nine things, and refuses in order when any is unsatisfied.**
`CERTIFICATE_BINDINGS = ['tenant', 'workspace', 'source', 'document', 'closure', 'consistency',
'shapes', 'gate', 'ledger']` (`assembly/certificate.ts`). `certificateBindingsOf` is fail-closed
and staged: `scope` (non-blank tenant/workspace, valid source digest), then `consistency` (the
kernel outcome accepted), `shapes` (accepted, nothing unread, `conforms` true), `gate` (paired gate
accepted), `ledger` (`verifyLedger` holds). Each refusal carries its stage and detail, never a
default. Passing bindings are the digest of the thing it names: `document` is the gate 1 compiled
fingerprint, `closure` is `fingerprintQuads(closureSeed)`, `consistency` / `shapes` / `gate` are
`sha256Hex(canonicalJson(outcome))`, and `ledger` is the ledger head — nine independent witnesses,
not a copy of the report.

**Sealing and checking are separate calls.** `sealCertificate(bindings, key)` signs
`{version: 1, bindings}` through `signEvidence` (HMAC-SHA256 over `canonicalJson`, constant-time
compare) and returns a frozen `Certificate`; `verifyCertificate(certificate, key, expected?)` is an
independent checker that re-derives nothing from shared state and reports problems from a closed
set: `malformed`, `unsupported-version`, `missing-binding`, `signature-mismatch`,
`binding-mismatch` (with the expected and found value). A mutated binding, a missing binding, a
wrong key and an unsupported version are each refused by name, and `expected` lets a caller pin any
subset of the nine bindings at verification time.

**Pairing and approval sit beside the certificate.** `assemblePairedGate(input, options)` is one
exit for `readPairs` then `admitPairedGate` (exact McNemar plus paired bootstrap; the verdict or
its problems travel verbatim). `assembleProposal(input)` compiles the declared ontology and uses
its fingerprint for `createProposal`; `decideDeclaredProposal(proposal, event, policy)` wraps
`decide`, and requires `policy.quorum` to be a non-negative integer instead of inheriting the
kernel's zero default — an unguarded publish path is a refusal here.

**Key discipline in the CLI.** `--certification steps.json --key-env VAR`,
`--certify evidence.json --key-env VAR` and
`--check-certificate certificate.json --key-env VAR [--expect bindings.json]` read the signing key
only from the named environment variable at the moment of use; the key is never printed, echoed or
written. A gate reading without `--key-env`, a `--key-env` with no gate 6 reading, and `--expect`
without `--check-certificate` are usage errors (exit 2); a missing environment variable is exit 1;
gate readings — including a named refusal — exit 0. `--certify` assembles the evidence from
`unit`, `shapes`, `pairs` and `ledger` (or `ledgerEntries`), seals the certificate and verifies it
immediately before printing both.

**External frame.** The receipt vocabulary comes from IETF SCITT (Signed Statements of
Authenticity and Transparency; CBOR `COSE_Sign1` receipts, Merkle inclusion proofs, append-only
transparency logs) and from RFC 9334 (RATS, the remote-attestation architecture of attester,
verifier and relying party). Microsoft Azure Confidential Ledger is the production example of a
signed, append-only transparency ledger. RATS is also the reason `at` is carried by the event:
the architecture separates attestation evidence from freshness, and a verifier that does not check
freshness accepts a replay — this build makes that boundary explicit (the evidence is the ledger
head and the signed bindings; freshness must be supplied by the caller's expected bindings, not
assumed from a timestamp). In knowledge-graph construction, SSKG Hub (The Web Conference 2025)
extracts triples from GRI/SASB/TCFD PDFs provenance-first (document id, page, sentence fingerprint)
and routes them through Expert and Meta-Expert review to a final Certified verdict; in its IFRS S2
case 73 raw triples lost 32.88% in expert review and 49 remained in the Certified KG. That
human-audit attrition is the same shape as the deterministic gate refusal here: the certificate is
only as good as the provenance it binds, and an auditable refusal is preferable to a silent merge.
Two recent patent filings (CN121981286A, agent content provenance with a ZK inference proof;
CN122550202B, knowledge-graph WORM tamper-evidence) describe the same product direction but are
not benchmarks and are recorded only as landscape, not as evidence.

## 7. `cortex-playground`: portal over ingestion and the kernel

**Position.** A human-facing workbench with four responsibilities: extraction portal (upload, task
status, named refusals), knowledge Q&A (sentence-level evidence, explicit abstention), ontology
reasoning (closure, SHACL, hierarchy, bridges, four-layer diff), and visualisation / HITL (concept
graph, timeline, plan board, approval queue).

**Contract.**

- Every displayed number equals the scorer's or the certificate's field. No client-side recomputation.
- Generative UI is restricted to a closed component catalogue validated on the server
  (`validateComponent` over `COMPONENT_CATALOGUE`); injected components are refused by name; the
  emitted page carries a denying Content Security Policy and no script.
- Interaction uses AG-UI events (streaming, interrupts, shared state), payloads use OpenUI Lang /
  A2UI shapes; MCP exposes the twelve read-only tools; writes go through a separate scope with an
  idempotency key, a two-step confirmation and a signed approval token
  (`signEvidence` over `{changeSetHash, actor, at, reason, decision}`).
- Local-first: the browser holds private rows (OPFS/IndexedDB), shared rows are promoted explicitly;
  a second tab either refuses (`BrowserStorageBusy`) or degrades visibly.
- Refusals are a feature: a user can create a wrong input (unanchored fact, out-of-scope action,
  duplicated id) and must see the named refusal, not a silent fallback.

**Non-goals** (recorded so the boundary is not eroded): the portal never certifies, never computes a
score, and never hides a blocked or gap capability behind animation.

### 7.1 The portal's first slice, as wired in round 175

`packages/cortex-playground` is the package and four pure modules carry the slice; `tools/playground-page.mjs`
renders the capability-map page from the committed ledger.

**A closed component catalogue.** `components.ts` declares four kinds — `panel` (`title`, children),
`metric` (`label`, `value`), `badge` (`text`, `tone` ∈ `product`/`instrument`/`blocked`/`gap`) and
`action` (`id`, `label`, `enabled`) — with every prop required. `validateComponent` collects every
refusal in one verdict from a closed list: `not-an-object`, `unknown-kind`, `unexpected-prop`,
`missing-prop`, `bad-prop-type`, `unsafe-text`, `bad-enum`, `children-not-allowed`, `too-deep`
(four levels) and `too-many-nodes` (64). `renderComponent` returns the refusals and no HTML when the
tree fails, and otherwise emits script-free HTML with every interpolation escaped by `escapeHtml`.
`renderPortalPage` wraps the map in a standalone `<!doctype html>` document whose only policy is
`default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`; a tile whose
label fails validation aborts the page instead of being printed around.

**The capability map is the ledger, copied.** `capabilityTile` maps one
`docs/PRODUCT-CAPABILITY-LEDGER.md` row to one tile: `id` is `cap-<index>`, `label` the row's
capability, `state` and `gated` from the state cell, `checks` the four tick cells and `site` the
row's site. `capabilityMapComponent` turns tiles into the `panel` + `badge` tree, so the rendered
tile is the same fact as the ledger row. `capability-map.test.ts` parses the committed 44-row table
and asserts every tile field equals its row; `tools/playground-page.mjs` prints that page and
`tools/__tests__/test_playground_page.py` asserts 44 badges for 44 ledger rows and exit 2 on a
missing `--out` value.

**Approvals are signed, pure and idempotent once.** `approval.ts` seals an `approval`-tagged
`{id, changeSetHash, actor, at, reason, decision}` payload with `signEvidence` (HMAC-SHA256 over
canonical JSON, constant-time compare inside `verifyEvidence`). `verifyApprovalToken` reports shape
problems before touching the signature and refuses with `malformed`, `missing-field`,
`bad-decision` or `bad-signature`. `applyApproval` returns a new frozen state; re-applying a token
whose canonical payload digest is already recorded returns `replay: true` with the very same state
object, and a different payload under an already-recorded id is refused as `conflict`.

**External frame for the portal slice.** AG-UI 1.0 defines the run lifecycle the portal will speak:
`RUN_STARTED`, `STATE_SNAPSHOT` (a wholesale replace), `STATE_DELTA` (an RFC 6902 patch),
`RUN_FINISHED` with `outcome: { type: "interrupt", interrupts: [...] }` or `RUN_ERROR`, and a resume
by starting a new run whose input carries a `resume` array addressing every open interrupt; its
state page warns that state events are remote writes an application MUST validate before rendering.
A2UI v0.9.1 keeps the same posture with JSONL messages (`surfaceUpdate`, `dataModelUpdate`,
`beginRendering`, `deleteSurface`, `userAction`), a flat adjacency-list component buffer and a
client catalogue an agent may not exceed. OpenUI Lang is the compact line-oriented variant
(`identifier = Expression`, `root` first, streaming-first, unknown components reported as
correctable errors, up to 67% fewer tokens than JSON). MCP Apps (SEP-1865) adds the sandbox side:
`ui://` resources rendered in a permission-restricted iframe with a default-deny CSP and JSON-RPC
over `postMessage`. This slice implements the server-side catalogue, the ledger-faithful map and the
idempotent approval state; the AG-UI transport, upload portal, Q&A and reasoning surfaces remain
the next slices.

**Round 217: OpenUI Lang read through the catalogue.** `packages/cortex-playground/src/openui.ts`
implements the OpenUI Lang reader described above: one assignment per line (`id = Component(...)`,
`root` naming the entry), case-insensitive catalogue kinds, string/boolean/`children=[...]` prop
values, forward references resolved after the whole program is read, and a problem channel that
carries the line for syntax errors (`expected an assignment "id = Component(...)"`, duplicate id,
unterminated argument list, non-`name=value` argument, non-list `children`, duplicate prop,
unreadable literal, missing root, unknown reference, children cycle) and line 0 for the catalogue's
own refusals (`unknown-kind`, `missing-prop`, `unexpected-prop`, `bad-prop-type`, `bad-enum`,
`unsafe-text`, `children-not-allowed`, `too-deep`, `too-many-nodes`). A program with any problem
renders no HTML. `GET /openui` is the form (pre-filled with `OPENUI_EXAMPLE`), `POST /openui` the
result page, and the studio navigation links it.

**Round 218: custom constraint components and per-file progress streams.** Two slices land together.
`shapes.ts` implements SHACL-SPARQL §6: `sh:ConstraintComponent` declarations are discovered before
the shape walk (`discoverCustomComponents`), each `sh:parameter` contributes a named variable from
its IRI `sh:path` (local name checked against the reserved words, optional when `sh:optional`), and
each shape that supplies every mandatory parameter gets a `sh:CustomConstraintComponent` constraint
whose validator is chosen by §6.2.3 — `sh:nodeValidator` for node shapes, `sh:propertyValidator` for
property shapes, `sh:validator` as fallback. An ASK validator runs once per value node with
`?value`, `?this` and every parameter pre-bound; a SELECT validator runs once per focus with
`?this` and the parameters pre-bound and `$PATH` substituted on property shapes. Every malformed
declaration (bad or duplicate parameter name, missing path, all-optional or absent parameters,
validator that is not a node or not of the expected class, no single literal query, bad prefix) is a
component `problem` that becomes a failure rather than a silent pass; a component whose parameter
the shape does not bind does not apply. The official SPARQL extension suite reading moves to
runnable 23 of 23 (partial 23/23, full 22/23, only `pre-binding/shapesGraph-001` fails for the
declined optional `$shapesGraph` pre-binding). On the portal side the three batch readers take an
`onProgress` callback (one `start` and one `done` event per file), and the six batch routes answer
`Accept: text/event-stream` requests as a per-file SSE stream ending in one `complete` frame that
carries the reading; archive and format exports are refused beside a stream, and plain requests are
unchanged.

**Round 219: SHACL 1.2 node expressions.** `packages/cortex-core/src/ontology/node-expr.ts` adds
the `shnex:` library: a syntax reader (`readNodeExpression`) for the 23 built-in `shnex:` functions
and both constraint components `sh:expression` / `sh:nodeByExpression`, an evaluator
(`evaluateNodeExpression`) over a `NodeExprHost` that holds the data index and the two validator
callbacks, and `compareNodeValues` (SPARQL's total order over unbound, blank, IRI and literal, with
numeric/date/boolean/lexical comparison). Failures are values: every combinator propagates a nested
`{ok:false,failure}` unchanged, and an unimplemented function (the `sparql:` list-parameter family
and custom `sh:bodyExpression` functions) returns a named `blocked` outcome so the official suite
counts it blocked rather than failed. `shapes.ts` wires `sh:expression` (per value node, with
`focusNode` in scope and `value` bound) and `sh:nodeByExpression` (each output node must be a
well-formed shape), lets `sh:values` accept any expression whose output joins the path-selected
value nodes, collects shapes referenced only from `filterShape`/`findFirst`/`matchAll`/
`nodesMatching` into the shapes-graph roots, and exports `evaluateStandaloneNodeExpression`.
The official node-expression suite snapshot (`shacl12-test-suite/tests/node-expr/`, 119 files,
commit `1dcbcbdf7bb5`, digest `8ed6817c6607a398`) reads cases 284, runnable 149, partial 149/149,
full 149/149, blocked 135, failed 0; the blocked cases are the `sparql:` function expressions and
the custom named/list-parameter functions, recorded function-by-function in the baseline. Reading a
blank node with an extra or repeated property, a non-IRI predicate, a malformed list or a
non-constant list member is a named `problem`, not an ignored triple. The core `./ontology` bundle
moves 85,148 → 90,237 B gzip (+5,089 B) for the new module and its reader; the reader's unit suite
is `ontology-node-expr.test.ts` (30 tests). Superseded `sh:expression` from the unread census, so
`UNREAD_FAMILIES` now names only `sh:js` and `sh:target` (superseded in round 252: `sh:target`
left the census, leaving `sh:js` alone, §57).

**Round 220: SHACL 1.2 SPARQL function and custom node expression functions.**
`packages/cortex-core/src/ontology/sparql-functions.ts` adds the §5 eager SPARQL function library
(numeric, string, date, term/boolean/hash and nondeterministic functions) with exact scaled-BigInt
decimal arithmetic, SPARQL promotion, one arity table and error handling by a value; `hashes.ts`
adds MD5, SHA-1, SHA-384 and SHA-512 beside the existing in-package SHA-256 so the browser bundle
keeps no platform dependency. The nondeterministic functions read a `SparqlSource` (`now`,
`random`, `uuid`, `blank`) passed by the caller: the ontology layer reads no clock and no random
source (`tools/ontology-independence.mjs` refuses both), one `deterministicSparqlSource()` per
validation (frozen at the Unix epoch, fixed-seed sequence, counter for blank labels) keeps reports
reproducible, and a host that wants the wall clock injects its own through `NodeExprHost.source`,
`ValidationOptions.source` or `NodeExpressionRequest.source`. `node-expr.ts` implements the §5
argument semantics (one node is a value, more than one or a failure is an error, zero is unbound and
loses to an error; the five unbound-tolerant functions `bound`, `coalesce`, `if`, `logical-and`,
`logical-or` run lazily), the §6 custom named-parameter and list-parameter functions
(`readNodeExprFunctions` reads `sh:bodyExpression` declarations, including `rdfs:subClassOf`-only
ones, with a recursion guard; `shnex:arg` resolves IRI keys as raw expressions with an empty scope
and integer keys as evaluated nodes). `shapes.ts` threads the function table and the per-validation
source through shape filling and standalone evaluation. The official node-expression suite snapshot
now reads cases 284, runnable 284, partial 284/284, full 284/284, blocked 0, failed 0 (up from
runnable 149/blocked 135). The core `./ontology` bundle moves 90,237 → 98,752 B gzip (+8,515 B) and
the guarded ontology closure 60 files/1,013,743 B → 62 files/1,069,929 B (budget 995 → 1,128 KiB by
the same 1.08 headroom rule). New tests: `ontology-sparql-functions.test.ts` (18),
`ontology-node-expr-functions.test.ts` (19) and `ontology-hashes.test.ts` (3). The ten new exports
are referenced by production callers, so the export census has no new orphans; the orphan
baseline's total exports move 3,754 → 3,764 and withCaller 2,229 → 2,239, with line locations
shifted by the added lines.

**Round 221: SHACL 1.2 inference rules.** `packages/cortex-core/src/ontology/shapes.ts` now
executes the inference-rules draft. `executeRules(data, shapes, options)` returns the inferred
triples and the rule failures without mutating the data graph, scheduling rules by `sh:layer`,
`sh:order` (one snapshot per order group, merged after the group) and `sh:runOnce` (once per focus
node before the fixpoint loop, 32-pass bound reported by name). `sh:TripleRule` evaluates
`sh:subject`/`sh:predicate`/`sh:object` node expressions per focus node and infers every well-formed
cross-product, skipping literal subjects and non-IRI predicates; `sh:SPARQLRule` runs its
`sh:construct` through the injected query port with `$this` pre-bound or unbound for a global rule.
Rules come from `sh:rule` links or stand alone as global rules; focus nodes are deduplicated across
owner shapes, deactivated shapes/rules are skipped, and `sh:condition` expands through
`rdfs:subClassOf` shape classes. `sh:RuleSet` declarations (`sh:hasRule`, transitive
`sh:includesRuleSet`, `sh:ruleProcessor` as a named problem) plus `sh:entailment
sh:RulesEntailment`/rule-set IRIs are wired into `validateShapes`, which validates against the
evaluation graph (base ∪ inferred). Prefixes declared on a `sh:ShapesGraph`/`sh:RulesGraph` node are
visible to every rule. The conformance reader learned `sht:Infer`: list, empty-list, `sht:Failure`
and result-file expectations, blank-node isomorphism with backtracking, recursive triple terms, and
named blocked reasons for the four unimplemented families (`sh:SPARQLRuleTemplate`,
`sh:expectedPredicate`, `sh:tempTriple`, `urn:graph:base`). The official inference-rules snapshot
(59 files including the `rdfs/` subsuite, commit `1dcbcbdf7bb5`, digest `c8f79094352491dd`) reads
cases 49, runnable 40, partial 40/40, full 40/40, blocked 9, failed 0. The playground `QueryPort`
binding now loads quads with `store.add` so blank-node labels survive the round trip, which the
`run-once-blank-node-feed` chain case requires. The core `./ontology` bundle moves 98,752 → 100,985
B gzip (+2,233 B) and the guarded ontology closure reads 62 files / 1,096,610 B against the
1,128 KiB budget; the export census moves to 3,770 exports / 2,240 with a caller / 1,530 orphans in
34 groups, with the five new types (`RuleExecution`, `RuleExecutionOptions`, `RuleSet`, `InferCase`,
`InferredTriple`) recorded in `ontology-public-surface` as published surface. New tests:
`ontology-rules.test.ts` (23).

**Round 222: SHACL 1.2 inference rules complete.** The four remaining families of the draft are
implemented so the official inference-rules snapshot reads 49 runnable, 49/49 partial and full,
0 blocked, 0 failed. `executeRules` computes `sh:expectedPredicate` derived triples once per layer
from `sh:values` / `sh:defaultValue` of property shapes with that predicate path, deletes them at
the end of the layer unless a rule also inferred them, and removes `sh:tempTriple` reified triples
and their annotations at the end of the inference process. `readShapesGraph` discovers
`sh:SPARQLRuleTemplate` declarations (parameters, optionality, prefixes, construct), pre-binds
parameter values into template-instance rules and fails a missing required parameter or a malformed
template by name. `QueryRequest` gained an optional `base` graph: `executeRules` passes the base
graph next to the evaluation snapshot and the playground binding loads it as the named graph
`urn:graph:base`, so the default graph is base ∪ inferences and `GRAPH <urn:graph:base>` sees
assertions only. `sh:unit` is treated as the SHACL 1.2 Core §8.5 annotation it is. The rules
baseline moves to 49/49/0 blocked; `ontology-rules.test.ts` grows 23 → 40 tests and
`shacl-sparql.test.ts` covers the named graph. The core `./ontology` bundle moves 100,985 →
101,976 B gzip and the guarded ontology closure reads 62 files / 1,108,760 B against the 1,128 KiB
budget; the export census is unchanged (3,770 exports / 2,240 with a caller / 1,530 orphans in 34
groups).

**Round 223: SHACL 1.2 inference debugging in the portal.** `executeRules` gained an opt-in
`trace` (`RuleTrace`, `RuleTraceEntry`): `applications` (rule, kind, layer, order, `pass` or `null`
for `sh:runOnce`, `once`, focus or `null` for a global rule, and the triples that application was the
first to add), the `derived` and `temporary` triples and the executed `layers`. `cortex-playground`
adds `src/inference.ts` (`readInference`, the pure `inferenceOf` half, `keyText` and the
`InferenceReading` view), `src/inference-view.ts` (`inferenceComponent`), `renderInferencePage` and
`renderInferenceFormPage`, the `GET`/`POST /infer` routes (HTML derivation page, `format=json`
attachment, `POST /api/infer` for JSON) and a studio link. Both uploads are decoded through the
validation page's RDF syntax table and folded with its graph mapping, so a shapes upload is read as a
shapes graph and a non-graph upload is refused by name. The page lists the rules (layer, order,
run-once, conditions, expected predicates, problem), the failed checks, the applications of the
trace, the inferred triples, the derived and temporary triples and the unread shape predicates.
`ontology-rules.test.ts` grows 40 → 45 tests, the playground adds `inference.test.ts` (10),
`inference-view.test.ts` (7) and `inference-routes.test.ts` (6) for 824 tests in 75 files; the core
`./ontology` bundle moves 101,976 → 102,375 B gzip (+1,390, 1.38% against the 2% tolerance) and the
guarded ontology closure reads 62 files / 1,112,967 B against the 1,128 KiB budget; the export census
moves to 3,783 exports / 2,251 with a caller / 1,532 orphans in 34 groups (two trace types and two
inference helpers recorded in their groups' rationales).

**Round 224: derivation diagram and carried edit history.** The `/infer` page now draws the rule
derivation as a server-rendered SVG (`src/inference-svg.ts`, `inferenceDiagramOf`): one connected
row per rule application — rule local name, layer·order·pass (or `once`), focus node (or `global`)
and the first triple the application added (with a `+N` suffix, or `none` for a no-op pass). At most
16 rows are drawn and both the diagram and its caption state the cap; the caption also carries the
inferred/derived/temporary counts, failed checks and unread shape predicates, and every source
term is escaped before it enters the markup. The graph editor is no longer limited to a single
diff: the page carries a hidden `history` JSON field, `graphEditHistoryOf` validates it
(`MAX_GRAPH_HISTORY` = 20 steps; malformed JSON, wrong shape, invalid sizes and a non-triple change
list are refused by name), each changed edit appends one `GraphEditStep` (before/after sizes plus
removed and added triples), a no-op edit appends nothing, a changed edit at the cap is refused as
`history-full`, and the page renders the session timeline above the current diff. `readGraphEdit`,
`graphEditOf` and `graphEditTextOf` take an optional fourth argument for the carried history; the
JSON API returns it unchanged. The playground reaches 837 tests in 76 files for 12,802 tests in 699
files across the repository; `inference-svg.ts` and `graph-edit.ts` read 100/100/100/100 on all four
coverage dimensions, `coverage:gate` gates 517 files (30 exempt, 0 ratcheted); the export census
moves to 3,789 exports / 2,254 with a caller / 1,535 orphans in 34 groups (three new names recorded
in `playground-surface`); the guarded playground entries read 58 files / 641,553 B for the root and
68 files / 763,428 B for `./node`; the release candidate evidence is re-emitted (playground 213
files / 2,386,140 B / `ea0865c73682…`, publishable).

**Round 225: memory-card workspace, merge preview and browser sync client.** The `/cards` page is
no longer read-only: it is a script-free workspace with a write form (`action=write`, `id`, `text`,
`tags` split on commas and whitespace), one forget form per live card (`action=forget` with a hidden
id) and a merge-preview upload form, and it prints the outcome of the last action — a notice
(`Saved card "…".`, `Forgot card "…".`, `Card "…" was already forgotten.`) or the named problems
that refused it. `POST /cards` reads the multipart form (trimmed fields, unknown parts ignored),
refuses a non-multipart body and an action other than `write`/`forget` as 400, and answers 422 with
the re-rendered workspace page and the `putCard`/`forgetCard` problems by name. `POST /cards/merge`
takes one uploaded replica JSON, parses it with `parseCardReplicaText`, refuses a malformed replica
and a replica naming the server's own id (422 workspace page) and otherwise renders
`renderCardMergePage(merge, fileName)`: the report panel (`cardMergeComponent`), the three id lists,
every conflict with its resolution, winner stamp and both sides (`forgotten` for a tombstone) and
the converged cards — nothing is written. `src/card-sync.ts` is the browser half of the exchange:
`syncCardVault(vault, transport)` reads the vault replica, sends it out, validates the answer with
`parseCardSyncAnswer` (an object with a `server` and a `client` card replica, the client naming this
vault, the server a distinct replica; each violation is a named error) and merges the answered
server replica back through the vault's queued `sync`, and `cardSyncTransport(fetcher,
url = '/api/cards/sync')` builds a fetch-shaped transport that names a non-2xx answer by status and
body message and refuses a non-JSON 2xx body. The studio navigation now links `/cards` and
`/sparql`. The playground reaches 856 tests in 77 files for 12,821 tests in 700 files across the
repository; `card-sync.ts` and `cards-view.ts` read 100/100/100/100 on all four coverage dimensions,
`coverage:gate` gates 518 files (30 exempt, 0 ratcheted); the export census moves to 3,801 exports
/ 2,260 with a caller / 1,541 orphans in 34 groups (nine new names recorded in `playground-surface`);
the guarded playground entries read 59 files / 655,209 B for the root and 68 files / 774,967 B for
`./node`; the release candidate evidence is re-emitted (playground 216 files / 2,438,462 B /
`7d9295ac28f8…`, publishable).

### 7.2 The portal's run surface, as wired in round 176

`packages/cortex-playground/src/agui.ts` is the AG-UI 1.0 half of the earlier slice, still pure and
key-free. It covers four things and leaves transport to the host.

**Event fold.** `foldRun` checks the stream the specification defines: `RUN_STARTED` first with a
`threadId` and `runId`; `STEP_STARTED`/`STEP_FINISHED` paired one at a time; `STATE_SNAPSHOT`
replaces the state wholesale and `MESSAGES_SNAPSHOT` replaces messages (never merged);
`STATE_DELTA` is applied atomically through `applyJsonPatch` (RFC 6902 `add`, `replace`, `remove`
with strict array indices, `-` append, `~0`/`~1` pointer escapes and a copy-on-write input); exactly
one terminal `RUN_FINISHED`/`RUN_ERROR` last, naming the run that started. An interrupt outcome
needs a non-empty `interrupts` array with non-blank unique ids and a `STATE_SNAPSHOT` earlier in the
run, which is the specification's "snapshot the state the resume needs before finishing" rule. A
violation is one named kind with its event index (`not-an-array`, `empty-run`, `bad-event`,
`run-order`, `step-order`, `bad-patch`, `bad-interrupt`, `after-terminal`).

**Approval interrupt.** `approvalInterrupt({id, changeSetHash, reason})` builds an interrupt with
reason `cortex:approval` (the `<framework>:<name>` form), a message naming the first 12 hex of the
change set, `metadata.changeSetHash`, and the `{type: object, properties: {approved: boolean},
required: [approved]}` response schema. Optional `expiresAt` is ISO-8601. `pauseForApproval` emits
`RUN_STARTED`, `STATE_SNAPSHOT` and the interrupting `RUN_FINISHED`, so the stream is exactly what
`foldRun` accepts as a paused run.

**Resume check.** `validateResume(input, paused, nowIso)` enforces the contract's rules before any
decision is acted on: same thread, a non-empty `resume` array, each entry with a known interrupt id
once, `resolved`/`cancelled` status, no payload on `cancelled`, `{approved: boolean}` on a resolved
approval, and expiry enforced at or after `expiresAt` (an unparseable expiry is treated as stale).
Every open interrupt must be answered. Refusals are named (`not-an-input`, `not-paused`,
`wrong-thread`, `missing-resume`, `bad-entry`, `unknown-interrupt`, `duplicate-interrupt`,
`unexpected-payload`, `bad-payload`, `expired`, `uncovered-interrupt`). `resumeDecision` maps
`approved` to `approve`/`deny` and a cancelled answer to `undefined`; the caller that holds the key
then seals the token with `signApproval` and applies it with `applyApproval`. Signing keys never
enter the protocol module.

**What this is not.** No transport, no renderer, no storage. The HTTP/SSE binding, the approval card
and the upload portal stay open; the external reference is the AG-UI 1.0 event and interrupt
specification cited in §7.1, not a benchmark result.

### 7.3 Upload readings and the single-file app, as wired in round 177

**Upload reading.** `packages/cortex-playground/src/upload.ts` depends on
`@agentix-e/cortex-ingestion` (workspace dependency, the package's first) and exposes three things.
`readUpload(fileName, bytes)` calls `ingest` with the built-in registry and the bytes as the read
port; an `ok` outcome becomes a flat reading — `formatId`, `formatVersion`, `sourceHash`, chunk and
anchor counts, `kinds` (chunk kind counts in SPI order), an optional `table` summary (`rows`,
`columns`, `columnKinds` in catalogue order) and the refusals — and a failed outcome becomes
`{ ok: false, fileName, refusals }`. A blank file name or a non-`Uint8Array` body throws; a source
that does not decode is an outcome. Chunk text never enters the reading or its view: a component
tree is where untrusted text would become markup, so `uploadComponent` names only counts, built-in
format ids and closed-vocabulary reasons (metric `format`/`chunks`/`anchors`, badges `block ×1`,
`numeric column ×2`, `refused: decode-failed`, `no refusals`). `renderUploadPage` draws that tree
through the same catalogue and the same denying CSP as `renderPortalPage`, and throws rather than
printing around a refused view when a hand-built reading carries markup in a format id.

**The single-file app.** `node tools/playground-app.mjs [--out FILE]` prints (or writes) one static
page: the ledger capability map (44 badges, rendered server-side so the page still reads without
script), an upload card that reads a chosen file in the tab with `file.arrayBuffer()` and shows the
extraction panel, and an approval card whose Approve/Deny buttons run `pauseForApproval` → `foldRun`
→ `validateResume` → `resumeDecision` → `signApproval` → `applyApproval` twice and show
`decision: approve|deny` with `replay: true`. The script is the package's own compiled modules
bundled for the browser by esbuild (minified, no `node:` specifier, ~38 KB) and inlined; the CSP is
`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-<digest>'; base-uri 'none';
form-action 'none'`, where the digest is the base64 SHA-256 of the exact script text. The page has
no network permission at all; the demo HMAC key is a literal in the page and the page says so — a
deployment signs on the host. The tool refuses a bundle that contains `</script`.

**External references (cited as the frame, not as a benchmark).** CSP hash sources: the digest is
over the exact UTF-8 text between the tags (whitespace counts), base64 not hex, `sha256`/`sha384`/
`sha512`, a hash or nonce in a directive makes `'unsafe-inline'` ignored, and static inline code is
the case a build-time hash fits — which is why the digest is computed from the minified bytes in the
same run that embeds them. File API: `<input type="file">` FileList, `File.arrayBuffer()`, and the
File System Access API / OPFS for browser-side persistence; the privacy argument for local decoding
(an in-tab converter that never uploads, e.g. pprmnt) is the same one this page makes by having no
`connect-src` in the first place.

**What this is not.** The single page has no server, transport or persistence across reloads
(§7.4 adds the server and the durable queue), and no Q&A or ontology reasoning view. The upload
portal's browser path starts here for the eight built-in text formats; PDF and binary decoders
wait on the decoder width in §4.

### 7.4 The durable queue and the HTTP/SSE server, as wired in round 178

**The pure queue.** `packages/cortex-playground/src/queue.ts` is the package's seventh executable
module and its first state machine: a frozen `ApprovalQueue` carrying version 1, entries in
admission order and the applied `ApprovalState` beside them. `emptyQueue()` opens it;
`enqueueApproval(queue, ask)` validates a pending ask — required non-blank fields, a 64-hex
`changeSetHash`, an `expiresAt` that parses as an instant, a unique `interruptId` — and appends a
frozen entry; `resolveApproval(queue, resolution, key)` seals the decision with `signApproval`,
applies it with `applyApproval` and moves the entry to `resolved` with its decision and
`resolvedAt`. Repeating the same decision on a resolved entry returns `replay: true` with the very
same queue object; the opposite decision is a `decision-conflict`, and a state that already records
the id with a different payload is an `approval-conflict`. `parseQueue` / `serialiseQueue` are the
file text: a malformed version, entry or record is named by index instead of being read as an empty
queue, because a store that silently forgets approvals is worse than one that refuses to open.
`pendingApprovals` is the filter a client uses for the to-do list. Expiry stays where the protocol
layer put it (`validateResume` owns the `expiresAt` rule), so this module enforces shape,
uniqueness and idempotency only.

**The Node entry.** `@agentix-e/cortex-playground/node` is a second subpath export; the root stays
portable and reaches no `node:` builtin, which `tools/entry-guard.mjs` now guards beside a control
entry that expects `./node` to reach `node:http`. `openQueueFile(path)` reads a missing file as the
empty queue and writes through `<file>.tmp` plus `renameSync`, so an interrupted write leaves either
the previous queue or the next one, never half of one.

**The HTTP surface.** `createPlaygroundHandler({ tiles, approvalKey, store, cards?, auth?, limits?,
now? })` returns a `node:http` handler; `startPlaygroundServer(options)` listens on it (port 0 and
`127.0.0.1` by default) and returns `{ url, port, close }`. When `auth` is supplied every route is
behind an HTTP Basic gate (round 205, §7.25) whose credentials may carry scopes and a tenant
(round 206, §7.26), `limits` adds a per-caller rate limit (§7.28), and a non-loopback host without
`auth` is refused at start. Routes:

| route | effect |
| --- | --- |
| `GET /` | the capability-map page (`renderPortalPage`, denying CSP) |
| `GET /api/capabilities` | `{ tiles }` |
| `GET /api/formats` | `{ formats }`: built-in registry `capabilities()` rows (42 input formats with version, capabilities, detector/connector/binding flags) |
| `POST /api/upload?name=…` | body bytes → `readUpload(name, bytes)` → `{ reading }`; a missing or blank name is 400 |
| `POST /api/chunks?name=…` | body bytes → `readChunks(name, bytes)` → `{ reading }`; a missing or blank name is a named 400 (`chunks needs a non-blank name query parameter`) |
| `POST /api/batch` | multipart form (one or more `file` parts) → `readBatch` → `{ batch }`; a non-multipart body, a part without a filename, an empty batch and a batch past 12 files are named 400s |
| `POST /api/batch-convert` | multipart form (one or more `file` parts, `format` and optional `variant`, optional `archive` field) → `batchConvert` → `{ batchConvert }`, or one stored ZIP archive when `archive=zip` is asked by query flag or form field; a non-multipart body, a part without a filename, an empty batch, a batch past 12 files, a missing format, an unknown format, an undeclared variant and a non-`zip` archive value are named 400s, and an archived batch with nothing converted is a 422 |
| `POST /api/batch-validate` | multipart form (one `shapes` file and one or more `data` files) → `readValidationBatch` → `{ batchValidation }`; a non-multipart body, a part without a filename, a duplicate `shapes` part, a missing `shapes` file, no `data` file and more than 12 data files are named 400s |
| `POST /api/graph-edit` | the same graph editor form → `readGraphEdit` / `graphEditTextOf` → `{ edit }`; a non-multipart body, a duplicate file part, neither a file nor a graph field, a non-positive row number and an unknown format are named 400s |
| `GET /proposals` | the no-script proposal page (`renderProposalsPage`): the closed summary, the ask form when a proposer port is configured (or the note that none is) and one entry per proposal with an approve/deny form whose `answer` textarea and `citations` field are prefilled for an edit while it is pending; a `read`-only credential sees the note that recording needs `decide` instead of the form |
| `POST /proposals` | multipart form (`question` and one `file` upload whose chunks become passages) → `readChunks` → `askKnowledge` → the host-injected `LlmProposer` → `proposalOf` citation check → `putProposal` → `enqueueApproval`; HTML page; 503 without a proposer, 422 on a refused upload, an unmatched question or a refused reply, 502 when the proposer throws, 409 on a taken id or an existing queue ask |
| `POST /proposals/<id>/decisions` | multipart decision form (`decision`, `actor`, optional `answer` and comma-separated `citations`) → `decideProposalBook` with the edit → `resolveApproval` → `putCard` on approval (the amended text when an amendment was recorded); HTML page; requires the `decide` scope; 404 for an unknown proposal, 400 for bad fields, an edit shape or an edit on a denial, 409 for a conflict, an uncited or unknown-citation edit, or a refused queue ask / card |
| `GET /api/proposals` | `{ book }`: the tenant's whole proposal book |
| `POST /api/proposals` | the same proposal form → `{ proposal, replay }` |
| `POST /api/proposals/<id>/decisions` | JSON `{ decision, actor, answer?, citations? }` → `{ proposal, replay, card? }`; requires the `decide` scope |
| `GET /api/approvals` | `{ entries }` from the store |
| `POST /api/approvals` | body ask → `enqueueApproval` → store write → pause run events as SSE |
| `POST /api/approvals/:id/decisions` | body `{ decision, actor, reason }` → `validateResume` for a pending entry → `resolveApproval` (seal, apply, persist) → resumed run events as SSE; requires the `decide` scope |
| `GET /studio` | the no-script studio page (`renderStudioPage`): a strict CSP, one multipart upload form and one multipart convert form whose format `<select>` is built from `exportMetadata()`, plus a no-script list of the 42 built-in input formats |
| `POST /upload` | multipart form (one `file` part) → `readUpload` → HTML extraction page; a blank part renders the same refusal as `POST /api/upload` |
| `GET /chunks` | the no-script universal chunk inspector form page (`renderChunksFormPage`, `form-action 'self'`) |
| `POST /chunks` | multipart form (one `file` part) → `readChunks` → HTML chunk list (`renderChunksPage`) |
| `GET /batch` | the no-script batch upload form page (`renderBatchFormPage`, `form-action 'self'`, one multi-file `file` input) |
| `POST /batch` | multipart form (one or more `file` parts) → `readBatch` → HTML batch list (`renderBatchPage`) |
| `GET /batch-convert` | the no-script batch convert form page (`renderBatchConvertFormPage`, `form-action 'self'`, one multi-file `file` input, a `format` select built from `exportMetadata()` and an optional `variant` field) |
| `POST /batch-convert` | multipart form (one or more `file` parts, `format`, optional `variant`, optional `archive` checkbox) → `batchConvert` → HTML batch conversion page (`renderBatchConvertPage`); each artifact prints in a details block truncated to 2,000 characters; `archive=zip` by form field or query flag answers `application/zip` (`batch-<format>.zip`) instead, and an all-refused batch answers 422 |
| `GET /batch-validate` | the no-script batch validation form page (`renderBatchValidationFormPage`, `form-action 'self'`, one `shapes` input and one multi-file `data` input) |
| `POST /batch-validate` | multipart form (one `shapes` file and one or more `data` files) → `readValidationBatch` → HTML batch validation page (`renderBatchValidationPage`) |
| `GET /graph-edit` | the no-script graph editor upload form page (`renderGraphEditFormPage`, `form-action 'self'`, one `file` input) |
| `POST /graph-edit` | multipart form (one `file` upload or a `graph` carrier field, repeated `remove` row numbers, an `add` N-Triples textarea and an optional `format`) → `readGraphEdit` / `graphEditTextOf` → HTML editor/result page (`renderGraphEditPage`); `format=turtle` answers `graph-edit.ttl` (422 on a refused edit) |
| `GET /rdf12` | the no-script RDF 1.2 workbench form page (`renderRdf12FormPage`, `form-action 'self'`, one `file` input) |
| `POST /rdf12` | multipart form (one `file` part) → `rdf12ReadingOf` → HTML RDF 1.2 workbench page (`renderRdf12Page`): the closed summary (format, statement count, term counts, required version, six exports), the distinct triple-term and directional-literal spellings and every export document in a `<pre>` block; a refused or non-graph upload renders the refusal list instead |
| `POST /convert` | multipart form (`file`, optional `format`, `variant`) → `convertUpload` → the export artifact inline, or a 422 HTML refusal page (`renderStudioErrorPage`) for a refusal, unknown format, wrong input kind or wrong variant |
| `GET /vocabulary` | the no-script SKOS vocabulary form page (`renderVocabularyFormPage`, `form-action 'self'`) |
| `POST /vocabulary` | multipart form (one `file` part) → `readVocabulary` → HTML vocabulary page (`renderVocabularyPage`) |
| `GET /shapes` | the no-script SHACL shapes form page (`renderShapesFormPage`, `form-action 'self'`) |
| `POST /shapes` | multipart form (one `file` part) → `readShapes` → HTML shapes page (`renderShapesPage`) |
| `GET /r2rml` | the no-script R2RML mapping form page (`renderR2rmlFormPage`, `form-action 'self'`): one mapping `file` upload and an optional repeated `tables` CSV upload |
| `POST /r2rml` | multipart form (`file`, optional repeated `tables` CSV files) → `readR2rml`, and when tables are given `readR2rmlTables` + `materializeR2rml` → HTML R2RML mapping page (`renderR2rmlPage`) |
| `GET /okf` | the no-script OKF concept form page (`renderOkfFormPage`, `form-action 'self'`) |
| `POST /okf` | multipart form (one `file` part) → `readOkf` → HTML OKF concept page (`renderOkfPage`) |
| `GET /rif` | the no-script RIF rules form page (`renderRifFormPage`, `form-action 'self'`) |
| `POST /rif` | multipart form (one `file` part) → `readRif` → HTML RIF rules page (`renderRifPage`) |
| `GET /swrl` | the no-script SWRL rules form page (`renderSwrlFormPage`, `form-action 'self'`) |
| `POST /swrl` | multipart form (one `file` part) → `readSwrl` → HTML SWRL rules page (`renderSwrlPage`) |
| `GET /xtm` | the no-script XTM topic-map form page (`renderXtmFormPage`, `form-action 'self'`) |
| `POST /xtm` | multipart form (one `file` part) → `readXtm` → HTML XTM topic-map page (`renderXtmPage`) |
| `GET /clif` | the no-script Common Logic form page (`renderClifFormPage`, `form-action 'self'`) |
| `POST /clif` | multipart form (one `file` part) → `readClif` → HTML Common Logic page (`renderClifPage`) |
| `GET /biopax` | the no-script BioPAX pathway form page (`renderBiopaxFormPage`, `form-action 'self'`) |
| `POST /biopax` | multipart form (one `file` part) → `readBiopax` → HTML BioPAX pathway page (`renderBiopaxPage`) |
| `POST /api/vocabulary?name=…` | body bytes → `readVocabulary(name, bytes)` → `{ vocabulary }`; a missing or blank name is 400 |
| `POST /api/shapes?name=…` | body bytes → `readShapes(name, bytes)` → `{ shapes }`; a missing or blank name is 400 |
| `POST /api/r2rml?name=…` | body bytes → `readR2rml(name, bytes)` → `{ r2rml }`; a missing or blank name is 400 (`r2rml needs a non-blank name query parameter`) |
| `POST /api/okf?name=…` | body bytes → `readOkf(name, bytes)` → `{ okf }`; a missing or blank name is 400 (`okf needs a non-blank name query parameter`) |
| `POST /api/rif?name=…` | body bytes → `readRif(name, bytes)` → `{ rif }`; a missing or blank name is 400 (`rif needs a non-blank name query parameter`) |
| `POST /api/swrl?name=…` | body bytes → `readSwrl(name, bytes)` → `{ swrl }`; a missing or blank name is 400 (`swrl needs a non-blank name query parameter`) |
| `POST /api/xtm?name=…` | body bytes → `readXtm(name, bytes)` → `{ xtm }`; a missing or blank name is 400 (`xtm needs a non-blank name query parameter`) |
| `POST /api/clif?name=…` | body bytes → `readClif(name, bytes)` → `{ clif }`; a missing or blank name is 400 (`clif needs a non-blank name query parameter`) |
| `POST /api/biopax?name=…` | body bytes → `readBiopax(name, bytes)` → `{ biopax }`; a missing or blank name is 400 (`biopax needs a non-blank name query parameter`) |
| `GET /ruleml` | the no-script RuleML rules form page (`renderRulemlFormPage`, `form-action 'self'`) |
| `POST /ruleml` | multipart form (one `file` part) → `readRuleml` → HTML RuleML rules page (`renderRulemlPage`) |
| `POST /api/ruleml?name=…` | body bytes → `readRuleml(name, bytes)` → `{ ruleml }`; a missing or blank name is 400 (`ruleml needs a non-blank name query parameter`) |
| `GET /wikitext` | the no-script Wikitext form page (`renderWikitextFormPage`, `form-action 'self'`) |
| `POST /wikitext` | multipart form (one `file` part) → `readWikitext` → HTML Wikitext page (`renderWikitextPage`) |
| `GET /dsn` | the no-script DSN descriptor form page (`renderDsnFormPage`, `form-action 'self'`) |
| `POST /dsn` | multipart form (one `file` part) → `readDsn` → HTML DSN descriptor page (`renderDsnPage`) |
| `POST /api/wikitext?name=…` | body bytes → `readWikitext(name, bytes)` → `{ wikitext }`; a missing or blank name is 400 (`wikitext needs a non-blank name query parameter`) |
| `POST /api/dsn?name=…` | body bytes → `readDsn(name, bytes)` → `{ dsn }`; a missing or blank name is 400 (`dsn needs a non-blank name query parameter`) |
| `GET /validate` | the no-script SHACL validation form page (`renderValidationFormPage`, `form-action 'self'`, two file inputs `shapes` and `data`) |
| `POST /validate` | multipart form (one `shapes` file, one `data` file and an optional `format` field) → `readValidation` → HTML validation report page (`renderValidationPage`); `format=json` answers `validation-report.json`, `format=turtle`/`jsonld` answer the kernel-serialised report as `validation-report.ttl` / `validation-report.jsonld` (422 on a refused upload) |
| `POST /api/validate` | multipart form (one `shapes` file and one `data` file) → `readValidation` → `{ validation }`; a missing filename, a duplicate part, a missing part or a non-multipart body is a named 400 |

Both approval routes answer `content-type: text/event-stream`, with one `data: <event>` line per
event, LF framing and the response closed after the terminal event — the framing of the AG-UI HTTP
+ SSE binding. The pause stream is `pauseForApproval`'s three events (`RUN_STARTED`,
`STATE_SNAPSHOT`, `RUN_FINISHED` with the `cortex:approval` interrupt); the decision stream is a new
run (`RUN_STARTED`, `STEP_STARTED` / `STEP_FINISHED` `record-approval`, `STATE_SNAPSHOT` carrying
`decision`, `replay` and the applied count, `RUN_FINISHED` success) whose `runId` is
`<runId>-resume`. A pending decision is checked through `validateResume` against the reconstructed
paused run, so an expired ask is `410`; a resolved entry skips the expiry gate so a retry of the same
decision is still a `replay`, while the other decision is `409`. The inputs are the portal's own
domain objects, not a full `RunAgentInput`: the portal runs no model, so `messages` and `tools` have
nothing to say here. The body is capped at `MAX_BODY_BYTES` (1 MiB, `413`); malformed JSON and
failed field checks are `400` JSON with no stream; an unreadable queue file is `500`. The queue is
written before the response streams, so a crash between write and reply leaves the caller a retry
that is a replay rather than a second record.

**The tool.** `node tools/playground-server.mjs [--port N] [--queue FILE]` reads the ledger into
tiles, opens the queue (default `.cortex-playground/queue.json` under the working directory, listed
in `.gitignore`), takes the signing key from `CORTEX_APPROVAL_KEY` or a demo key the banner names,
prints `playground listening on http://127.0.0.1:PORT (…)` and closes on SIGINT/SIGTERM. Usage
errors exit 2.

**External references (cited as the frame, not as a benchmark).** AG-UI 1.0 HTTP + SSE binding: a
POST carries the run input, the reply is `text/event-stream`, each `data` payload is exactly one
protocol event as JSON, LF framing, consumers ignore `event:` / `id:` / `retry:` and tolerate
comments, the response closes after the terminal event, input rejected before a run starts is an
HTTP status with no stream while a failure after the stream opens travels as `RUN_ERROR`, and the
binding has no stream resumption (a broken stream is a new run with a new `runId`). Durable
human-in-the-loop patterns (LangGraph interrupts and durable execution): a checkpoint keyed by
`thread_id` keeps the interrupted state, a resume is a new command on the same thread, and the
resumed node re-runs from its start — so its side effects have to be idempotent. This module applies
the same rule to the approval record: the queue file is the checkpoint, the interrupt id is the
thread pointer, and a repeated decision is a replay rather than a second record.

**What this is still not (updated round 238).** No tenant isolation on the routes beyond the opt-in
HTTP Basic gate of round 205, no streaming before a run's terminal event, no browser-side persistence
of the approval queue (the in-tab app keeps its demo state in memory), and no corpus-level document
version filter (a superseded document in an upload is ranked like any other chunk). The question
form `/qa` answers over a decoded corpus in one step: a `corpus` part goes through `readChunks` and
every non-blank chunk is cited as `chunk:<chunk id>`, alongside pasted and file passages. The
ontology-reasoning form `/reasoning` takes an `ontology` file in any RDF/OWL syntax the registry
decodes (Turtle, N-Triples, N-Quads, TriG, RDF/XML, JSON-LD, RDFa, OWL Functional, OWL/XML) and maps
the decoded triples onto the same document `reasonOntology` reads — including named
`owl:equivalentClass`, `owl:disjointWith` and `rdfs:subPropertyOf` — printing an import summary
(format, triples, ignored, dropped properties); it still does not reason over blank-node class
expressions, restrictions or property characteristics — those axioms are counted as `ignored`
rather than interpreted. The JSON routes `POST /api/qa` and `POST /api/reasoning` are unchanged,
and the live page of round 234 runs `askKnowledge` in the browser over its own cards. The in-tab
card replica is persisted to IndexedDB on the live page (`GET /live`, round 233), while the
standalone `./node` card store persists the server replica and the in-tab app still keeps cards in
memory.

### 7.5 Memory cards and the dual-store sync, as wired in round 179

**Card model.** `src/cards.ts` declares a `MemoryCard` as `{ id, text, tags, createdAt, updatedAt,
stamp: { counter, replica }, seen: { replica: counter }, deleted }` inside a versioned replica
snapshot `{ version: 1, replica, cards }` (cards sorted by id). `putCard` creates or replaces a live
card, keeping `createdAt` and bumping the replica's logical counter into `seen`; `forgetCard` replaces
a live card with a tombstone that scrubs `text` to `''` and `tags` to `[]` and keeps the lineage, and
a repeated forget returns the same replica object with `replay: true`. `parseCardReplica` /
`parseCardReplicaText` validate a snapshot field by field (a deleted card that still carries text or
tags is refused; duplicate ids, bad stamps, bad vectors and non-ISO instants are named), and
`serialiseCardReplica` prints stable JSON with sorted vector keys.

**Merge.** `mergeCardReplicas(local, remote)` is a state-based CRDT merge over two replicas with
different names: identical content joins the two version vectors and stamps; a card whose `seen`
vector strictly dominates the other side's (every entry at least as large, one larger) wins; anything
else is concurrent and reported in `conflicts` with both sides, the winning stamp and the resolution
name. A concurrent tombstone beats a concurrent edit (`delete-wins`, the remove-wins rule CRDT sets
use), two live edits resolve by the larger `(counter, replica)` stamp (`newer-stamp`), and a corrupt
pair sharing one stamp resolves by canonical content order (`content-order`) so both sides still
converge symmetrically. The report names ids `appliedToLocal`, `appliedToRemote`, `inSync` and the
conflicts; merging already converged replicas reports every id in sync and changes nothing.

**View and page.** `cardsComponent` is a closed-catalogue panel (replica name, cards, active,
forgotten counts) and never carries card text, which may hold markup characters; `renderCardsPage`
prints the escaped texts and tags outside the tree (the same position `renderUploadPage` gives a file
name), shows tombstones as `forgotten`, and refuses a summary the catalogue rejects.

**Transport.** The `./node` subpath adds `openCardFile(file, replica)` (missing file = empty replica,
malformed file throws by name, atomic write through the shared `writeTextAtomic`), and
`createPlaygroundHandler` / `startPlaygroundServer` gain an optional `cards` store. With one wired the
routes are `GET /cards` (page), `GET /api/cards`, `POST /api/cards` (draft → 400 with the named
problems), `POST /api/cards/forget` (unknown id 404, bad body 400, replay reported) and
`POST /api/cards/sync` (the browser's replica snapshot is parsed, merged into the server replica,
persisted, and both converged snapshots are returned with the report; malformed snapshot 400,
reusing the server's replica id 400). Without a card store none of these routes exists (404).
`tools/playground-server.mjs` gained `--cards FILE` (default `.cortex-playground/cards.json`).

**External references (frame, not benchmark).** CRDT state-based replication, version vectors and
tombstones (Shapiro et al., *Conflict-Free Replicated Data Types*; the CRDT glossary's remove-wins
set); local-first sync between a browser replica and a server (Kleppmann et al., *Local-first
software*; *Automerge*). The merge is deliberately a small per-card register with remove-wins rather
than a general text CRDT: notes synchronise whole-card.

**What this is still not.** No browser persistence binding (the browser replica is the host's
responsibility this round), no card-to-memory linking (`cortex-memory` records), no server auth; the
snapshot format is not shared with `cortex-storage` rows.

### 7.6 Knowledge questions, as wired in round 180

**What it does.** `src/qa.ts` answers a question from passages a person already extracted.
Tokens are lowercase alphanumeric runs; question tokens shorter than `QA_MIN_TERM_LENGTH` (2) or in
a closed stop-word list are dropped and the rest deduplicated in first-appearance order. A
passage's score is the sum over the question's terms of how often each occurs in the passage;
zero-score passages are not hits; hits sort by score descending and keep passage order on a tie, so
the order is total and independent of sort stability. At most `QA_MAX_HITS` (5) hits are returned
and the first `QA_MAX_CITATIONS` (3) are cited. The answer is the sentence of the top passage with
the most term occurrences (sentences split after `.`, `!`, `?` or on newlines), so the answer is
always a substring of a cited passage and the same question over the same passages always returns
the same answer. `empty-question`, `no-terms`, `no-passages` and `no-match` are named outcomes with
a null answer; a malformed call (a non-string question, a passage without a non-blank id or string
text) throws, which the HTTP layer maps to 400.

**What this is and is not.** It is extractive retrieval with a sentence-selection step — the
classic closed-domain question-answering floor (term-frequency ranking plus answer extraction, cf.
the TREC QA track's answer-extraction task and BM25-style term scoring). It makes no model call, so
the LLM proposer path stays unwired; when it lands, the citation discipline here is the shape it
must keep. It does not search the web, does not store passages (the caller supplies them from an
extraction), and does not reason over an ontology.

**View and page.** `qaComponent` is a closed panel with the term, hit and citation counts and an
outcome badge (`answered` in the product tone, otherwise the outcome name in the gap tone) and
never carries the question or answer text; `renderQaPage` prints the escaped question, the escaped
answer (or "No passage matched the question.") and the ranked hits with escaped ids, scores and
matched terms. `POST /api/qa` takes `{ question, passages: [{ id, text }] }` and answers
`{ answer }`, refusing a non-object body, a non-string question, a non-array passages field and any
passage without a non-blank id and string text with 400 and a named message.

**Round 239 extension: the evidence panel.** When the passages are supplied (`renderQaPage(answer,
corpus?, passages?)`, which `POST /qa` does from the same list it answered over), the page prints
an `Evidence` section between the citations and the hits: the text of the passage named by the
first citation with the answer sentence cut out of it and wrapped in
`<mark class="pg-evidence-mark">`, the surrounding text escaped on its own. Because the answer is a
substring of the top passage by construction, the mark is an offset into the passage text
(`indexOf`) rather than a second selection — no second ranking exists that could disagree with the
cited one. The section is omitted, not drawn around a guess, when there is no answer, no passage
list was passed, the first citation names no passage, or the sentence is not found in that passage.

**External references (frame, not benchmark).** Extractive question answering and answer
sentence selection (TREC QA track; Hirschman et al., *Natural Language Question Answering: The View
from Here*); term-frequency retrieval scoring (BM25 family); the AG-UI binding for the transport
shape already recorded in §7.4.

**What this is still not.** No generative answer, no paraphrase or synonym handling (an inflected
form is a different token), no ontology reasoning view, no cross-passage synthesis, no ranking
learned from feedback, no server-side passage store: the caller posts the passages with each
question.


### 7.7 Ontology reasoning, as wired in round 181

**What it does.** `src/reasoning.ts` reads an ontology document a person authored — `{ id, classes:
[{ id, subClassOf? }], properties: [{ id, kind: 'object' | 'datatype', domain, range }] }` — and
computes the closure a reader asks for: each class's `ancestors` (the transitive closure of
`subClassOf`, excluding the class itself, tolerating cycles and reporting their members in `cyclic`),
each class's `inherited` properties (a property whose `domain` is the class or one of its ancestors),
`links` (the sum of ancestor counts over classes) and `undeclared` — every class named by a
`subClassOf`, a `domain` or an object property's `range` that no class declares. A `datatype` range is
an XSD type name rather than a class reference and is not reported. Every list is sorted by code point
so the output does not depend on input order, and a malformed document (non-object, blank or duplicate
ids, a non-array `classes`/`properties`/`subClassOf`, a kind other than `object`/`datatype`, a missing
domain or range) throws a named error which the route maps to 400.

**What this is and is not.** It is a small deterministic RDFS-style closure view — subclass closure,
property inheritance and open-model warnings — the vocabulary a classification view shows; it calls
no external reasoner, does no OWL RL rule materialisation (that stays in `cortex-core/ontology`) and
resolves no individuals. It is the portal's first reader of a model, not an authority on it: the
kernel's `traverseTyped` still decides which property hops are licensed.

**View and page.** `reasoningComponent` is a closed panel with the ontology id and the class,
property, link and undeclared counts, and a `cyclic` (gap) or `closed` (product) badge — never class
names. `renderReasoningPage` prints the panel, a warning paragraph for a subclass cycle and for
undeclared references when present, the classes with their ancestors and inherited properties, and
the properties with kind, domain and range, escaped outside the component tree; a refused component
throws `portal refused the reasoning view: …`. `POST /api/reasoning` takes `{ document }` and answers
`{ reasoning }`; a non-object body or a refused document is 400 with the named message.

**External references (frame, not benchmark).** RDFS 1.1 subclass closure and property domain/range
semantics (W3C); OWL 2 RL; Protégé's classification view as the interface reference. None is a
conformance suite here.

**What this is still not.** No OWL DL reasoner call, no cardinality checks, no blank-node class
expressions or restrictions, no property characteristics, no individuals, no explanation trace of
why a link was derived, and no page for a host's own ontology beyond the JSON route.

**Round 238 extension: equivalence, property hierarchy and disjointness.** Three OWL axioms are
read on top of the tree without becoming a reasoner. `equivalentClass` between named classes
merges them into one group for every calculation — shared ancestors, inherited properties and
disjointness — while `equivalents` names the other group members so the merge is visible. A merge
is not a cycle: the cycle predicate runs on the quotient graph of groups, a group-internal
`subClassOf` edge is dropped from the ancestor walk, and only a self-parent (`A subClassOf A`) or a
path between groups is reported in `cyclic`. `subPropertyOf` narrows the domain licence rather than
widening it: using a sub-property entails using every super-property (OWL 2 RL `prp-spo1`), so a
class inherits a property only when the property's own domain and every declared super-property
domain hold for that class; the transitive super-property chain is reported as `superProperties`.
`disjointWith` between named classes contradicts any class whose closure (itself, its equivalent
group and its ancestors) contains both ends, reported in `contradictions` as `{ class, disjoint }`
with the pair sorted by code point. `undeclared` additionally counts classes referenced only by an
`equivalentClass` or `disjointWith`. The summary panel now carries `equivalents` (unordered pairs
counted once) and `contradictions` metrics and a `contradicted` (gap) or `consistent` (product)
badge beside the cycle badge; the page prints `≡` equivalents per class, `⊑` super-properties per
property and escaped contradiction lines. On the import side `owl:equivalentClass`, `owl:disjointWith`
and `rdfs:subPropertyOf` between named IRIs are mapped (the two symmetric axioms are written in both
directions, because the document lists one class per entry); class expressions stay counted in
`ignored`.

**Round 239 extension: `owl:AllDisjointClasses` lists.** RDF/XML and Turtle state
`DisjointClasses(:A :B :C)` as a node of type `owl:AllDisjointClasses` with an `owl:members` RDF
list rather than as pairwise `owl:disjointWith` (OWL Functional lowers to the pairwise form
itself). The import now walks an `owl:members` list from its head to `rdf:nil` through the decoded
`rdf:first` / `rdf:rest` triples and turns every pair of named class members into a symmetric
`owl:disjointWith` statement, so the reasoner reports the same contradictions for both
serialisations without a new rule in `reasoning.ts`. A list that resolves is accounted as read (its
type, `owl:members` and link triples leave `ignored`); a list that dangles, loops, or names a
class expression as a member, and every `owl:AllDisjointProperties` list, stays ignored; a member
named only inside a list counts as undeclared like the object of a `disjointWith` axiom. The
mapping is still deterministic and syntax-independent: the same axioms in Turtle and RDF/XML
produce the same document.

### 7.8 Browser card vault and the persistence probe, as wired in rounds 182–183

**What it does.** `src/card-vault.ts` binds one replica of the §7.5 card model to an asynchronous
key-value port. `openCardVault({ backend, replica, now?, table? })` returns a `CardVault` whose
`read` loads the stored snapshot, `put` creates or replaces a live card, `forget` writes a tombstone
and `sync` merges a remote snapshot and writes the local side back. The backend is structural —
`get<T>(table, key)` and `put(table, key, value)` — so a `cortex-storage` `Storage` satisfies it
without the root entry importing that package, and the root stays free of `node:*` and of the
browser tier's bundle. One replica is one row: table `playground` (`CARD_VAULT_TABLE`) unless the
host names another, key `cards:<replica>`, value the exact text `serialiseCardReplica` produced. A
missing row reads as an empty replica; a row that is not text, whose text does not parse or whose
parsed replica name is another replica's is refused by name rather than merged or adopted. The four
options are validated up front by name (`openCardVault needs a backend with get and put`,
`openCardVault needs a non-blank table name`, `openCardVault needs a clock function`, and the
replica id rule of `emptyCardReplica`).

**Why writes are queued, and why a page queue is not enough.** `put`, `forget` and `sync` are
read-modify-write over one row, so two writes started from the same page would read the same
snapshot and the second would erase the first. The vault runs every operation on a promise chain: a
failure settles its caller's promise without stalling the chain, and a read queued behind a write
sees the write. A refused write or a replayed forget does not call `put` at all, so a retried
request cannot rewrite a tombstone. The chain is per vault instance (one page), so round 183 adds
an optional cross-tab lock. `CardVaultOptions.lock` is a `CardVaultLock` — `(name, task) =>
Promise<T>` — and `webLockPort(navigator.locks)` adapts a Web Locks `LockManager` (structural
`request(name, { mode: 'exclusive' }, callback)`; anything else is refused with `webLockPort needs a
lock manager with request`). The lock name is the row, not the page:
`cortex-card-vault:<table>:<replica>`. Each queued operation calls the lock port around its body, so
a second tab of the same origin waits for the first tab's write and then reads it; a rejected lock
settles that caller's promise without poisoning the queue. Without `lock` the vault behaves exactly
as round 182 did (validated by name when `lock` is not a function: `openCardVault needs a lock
function`).

**Real-browser probe.** `test/browser/cards-probe.mjs` bundles the built root entries (the
playground `openCardVault` and `webLockPort`, `cortex-storage`'s browser `openBrowserStorage`) with
esbuild, serves a small page and the playground handler's `/api/*` and `/cards` routes from one
origin, and drives real Chromium over the DevTools protocol in three launches. The write phase opens
IndexedDB (`tiers: ['idb']`), stores two cards through the vault and forgets one; the browser is
then closed. The read phase opens the same profile again, reads the live card's text and the
scrubbed tombstone back, adds a card through the server's `POST /api/cards`, then `vault.sync`s the
server replica and posts the converged client replica to `POST /api/cards/sync`, asserting that both
sides and the server file hold the same cards, that the local readback equals the server's answer
and that the `/cards` page renders both texts and the `forgotten` state. The third launch opens two
tabs of the page in one browser and runs an ablation: a `BroadcastChannel` barrier (hidden tabs have
their timers throttled, so the probe synchronises on messages rather than delays) makes both tabs
read and write the same replication slot concurrently — without a lock only the winner survives
(one of two concurrent writes is lost inside the single IndexedDB tier both tabs share), with
`webLockPort(navigator.locks)` both survive, and a locked forget racing a locked put keeps the
tombstone and the new card. The probe records 22 named checks in `test/browser/cards-run.json`,
including the flag `serialised`; `pnpm test:browser` runs it after the storage and memory probes, and
the CI browser job redirects the fresh report through `CORTEX_RESULTS_CARDS` so a run never
overwrites the committed evidence and compares the reading on `serialised`.

**External references (frame, not benchmark).** W3C IndexedDB 3.0 (transaction auto-commit and
`versionchange`), the WHATWG File System standard and the W3C Web Locks API (single-writer queues;
`request` releases when the callback's promise settles; exclusive mode; lock names are per-origin),
`navigator.storage.estimate` / `persist`, the WPT IndexedDB suite, and local-first practice in
PouchDB, Automerge, Fireproof and Actual (Dexie serialises IndexedDB transactions but cannot stop
two tabs' read-modify-write from losing an update). The probe is the repository's own evidence, not
a WPT pass.

**What this is still not.** No cross-device transport beyond the HTTP sync route, no service-worker
background sync, no encryption at rest, no lock timeout, `steal` or liveness query (`webLockPort`
uses only the exclusive request form, relies on the browser to release a closed tab's lock), and no
linking of cards to `cortex-memory` records.

### 7.9 Upload-to-export conversion, as wired in round 185

**What it does.** `src/transfer.ts` answers "can I take that uploaded knowledge elsewhere?"
without a second parser: `convertUpload(fileName, bytes)` runs the same `ingest` the upload
reading uses, then `toExportInput(chunks)` maps the decoded chunks to `cortex-export`'s
discriminated input. Row chunks with cells become a `TableInput` (columns in first-seen order, a
missing cell an empty string); symbol chunks whose labels carry `subject`, `predicate` and `object`
become a `GraphInput`, rebuilding blank nodes and typed/tagged literals as core `Term`s and keeping
a `graph` label as a named graph (so a TriG upload round-trips its graph names); a mix of table and
graph chunks, or any chunk shape that is neither, is refused with the portal's own
`not-representable` rather than guessed into a shape it is not. An ingestion refusal is passed
through with its reason and detail; a blank name or a non-`Uint8Array` body throws (the same
contract as `readUpload`). The module is pure apart from the `ingest` call.

**Route and navigation.** `POST /api/convert?name=` takes the raw file bytes (the same 1 MiB body
cap), negotiates the export format from `?format=` or the `Accept` header, and answers with the
`cortex-export` artifact: `content-type`, `content-disposition: inline; filename="converted.<ext>"`,
`x-cortex-export-format`, `x-cortex-export-variant` and `x-cortex-export-source` (the decoder
format id). A missing or blank name, an unknown format, a format that does not accept the converted
input kind, an unknown or wrong variant answer 400; an ingestion or `not-representable` refusal 422
with the joined reasons; a `Accept` no format matches 406; a missing `Accept` header is treated as
`*/*` (the `req.headers.accept ?? '*/*'` default). The portal page's `<nav class="pg-export">`
lists one `/api/export?format=<fmt>` link per graph-input format from `exportMetadata()`.

**Studio page (round 189).** A browser without script still needs a way to read and convert a
file, so `GET /studio` serves a static page under a strict CSP
(`default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'`): one
`enctype="multipart/form-data"` form posting to `/upload` and one posting to `/convert`, with the
format `<select>` listing every format from `exportMetadata()` plus an `auto` first option (the
first format for the input kind) and an optional `variant` field. `POST /upload` and `POST /convert`
read the multipart body through `src/node/multipart.ts` (`parseMultipart`): a boundary form read
from the `content-type` parameter (quoted or not, at most 70 characters), latin1 slicing that
preserves bytes exactly, `Content-Disposition` `name`/`filename` parameters with quoted-string
unescaping, and named refusals for every malformed shape (missing boundary, preamble, missing
closing boundary, missing CRLF around a part, malformed header, missing or non-`form-data`
disposition, missing name); malformed input is a 400, a missing `file` field or a file without a
filename is a 400, more than one file field is a 400. A refused conversion (empty file, unknown
format, kind mismatch, unknown variant, unmatched `Accept`) answers 422 with
`renderStudioErrorPage(detail)` — the detail escaped and a link back to `/studio` — rather than the
JSON error used by the `/api/*` routes; a successful conversion answers the same artifact headers as
`POST /api/convert`, with a missing `format` negotiated from `Accept` and a blank `format` treated as
`*/*`.

Round 190 gives the same page and API the extraction side's capability list: `GET /api/formats`
returns the built-in registry's `capabilities()` rows (all 34 input formats with version,
capabilities and detector/connector/binding flags), and `renderStudioPage` prints the 34 input
format ids as a no-script list between the upload and convert forms. Both read the same registry
`ingest` resolves against, so a format added to the built-in table appears in the API, the page and
the CLI without a second manifest; values are escaped like every other interpolation on the page.

**External frame (cited as the frame, not a benchmark).** The same export catalogue as
`docs/DESIGN-EXPORT.md` (§2 negotiation, §3 formats); HTTP content negotiation per RFC 9110
(`Accept`, `q`, `406`). **What this is still not.** No conversion between output formats beyond
re-reading the uploaded source, no table-to-graph lifting, no multi-file batch conversion, no
client-side conversion in the single-file app.

### 7.10 SKOS vocabulary and SHACL shape inspection, as wired in round 194

**What it does.** The portal now projects what the `skos` and `shacl` decoders already label into
two inspection views, over one shared reader: `src/structured.ts` (`readStructured(operation,
fileName, bytes, workspace)`) runs `ingest` over the built-in registry and keeps the labelled
chunks and refusals, with the same blank-name and non-`Uint8Array` argument checks `readUpload`
makes. `src/vocabulary.ts` (`vocabularyOf(chunks)`) projects the `skosElement` labels into schemes
(`schemeIri`, optional `title`/`description`, `topConcept` list, `conceptCount`), collections
(`collectionIri`, optional `prefLabel`, `member` list, `ordered`) and concepts (`conceptIri`, the
six literal fields `prefLabel`/`altLabel`/`hiddenLabel`/`definition`/`scopeNote`/`notation`, the
eleven relations `broader`/`narrower`/`related`/`exactMatch`/`closeMatch`/`broadMatch`/`narrowMatch`/
`relatedMatch`/`inScheme`/`topConceptOf`/`memberOf`, `deprecated`), sorted by IRI; IRIs and relation
targets split on the adapter's `", "` join, literal labels keep the adapter's joined projection
as one string, chunks without `skosElement` count in `otherChunks`, and a missing IRI, non-integer
`conceptCount`, unknown `skosElement` or duplicate IRI throws a named error. `readVocabulary(fileName,
bytes)` wraps that projection and turns an ingest refusal into `{ok: false, refusals}`. `src/shapes.ts`
does the same for `shaclElement=shape`: `shapesOf(chunks)` gives each shape its `id`, `kind`
(`node`/`property`/`both`) and `parameters` sorted by name (`ShapeParameter` values split on the
adapter's join), counting unlabelled chunks in `otherChunks`, and throws on an unknown element, a
missing or duplicate id or an unknown kind; `readShapes` wraps it. The two view modules
`src/vocabulary-view.ts` (`vocabularyComponent`: format, scheme/collection/concept/other-chunk
counts, deprecated-concept badge, refusal badges) and `src/shapes-view.ts` (`shapesComponent`: format,
shape counts by kind, deactivated shapes, parameter count, refusal badges) draw closed summary trees
that carry no IRIs, labels or values; `renderVocabularyPage` and `renderShapesPage` in `portal.ts`
print the lists with `escapeHtml` outside the tree and show refusal details (`reason: detail`) under
the empty or refused states. Neither view evaluates SHACL constraints or re-runs SKOS entailment:
they show what the decoder projected.

**Routes and navigation.** `GET /vocabulary` and `GET /shapes` render the no-script form pages
(`renderVocabularyFormPage` / `renderShapesFormPage`, `STUDIO_CSP` with `form-action 'self'`), and
in `renderStudioPage()` the navigation links to both. `POST /vocabulary` and `POST /shapes` read a
multipart upload through `readStudioForm`/`requireUploadFile` and answer the rendered page; `POST
/api/vocabulary?name=` and `POST /api/shapes?name=` take raw bytes (the same 1 MiB cap as the other
API routes) and answer `{ vocabulary }` / `{ shapes }`, a missing or blank `name` a named 400. A
file that decodes to no SKOS element or no shape is still an accepted reading (`ok: true`) whose
page says nothing was found and whose `otherChunks` counts what the decoder did produce.

**External frame (cited as the frame, not a benchmark).** The SKOS Reference (SKOS schemes,
collections and semantic relations) and W3C SHACL (node shapes, property shapes and constraint
parameters) as already projected by `cortex-io`'s `skos` and `shacl` decoders and evidenced in
`cortex-docs/evidence/skos-shacl.json`. **What this is still not.** No interactive concept tree or
graph, no SHACL validation execution or report, no schema-driven editing, no authentication or
multi-tenant isolation on the routes, no batch upload; the studio forms submit one file at a time.

### 7.11 OKF concept inspection, as wired in round 195

**What it does.** `src/okf.ts` projects the `okf` decoder labels into one reading. `okfOf(chunks)`
returns `{ concept?, sources, sections, otherChunks }`: the concept carries `type`, `trustTier`
(one of `unverified`, `machine-confirmed`, `human-reviewed`), `title`, `description`, `resource`,
`tags`, `status`, `supersededBy`, `staleAfter`, `generatedBy`, `generatedAt`, optional `runtime`,
`parameters`, `computation`, `executorResource`, `executorReceipt`, `attesterResource`, the
`usageFrom`/`usageTo` window and the `verified[{by, at}]` events (paired by index); each source
keeps its numeric `index`, `resource` and any of `id`/`title`/`author`/`usageCount`/
`lastModified`/`usageFrom`/`usageTo` and is sorted by index; each section keeps an optional
`heading`, `level` (1–6) and the `links` string list, with the preamble as a heading-less section.
`okfOf` throws named errors for a missing `okfType`, an unknown trust tier, mismatched
`verifiedBy`/`verifiedAt` counts, a missing or non-numeric `sourceIndex`, a missing
`sourceResource`, duplicate concept, source index or preamble, an unknown `okfElement`, an unknown
section `region` or a non-integer/blank heading level. `readOkf(fileName, bytes)` wraps
`readStructured(..., 'okf')`, keeps partial refusals (an entry missing its resource refuses that
source without hiding the others) and reports a refused document as `{ ok: false, refusals }`.
The view module `src/okf-view.ts` (`okfComponent`) draws a closed summary tree of format, concept
type, trust tier, source/section/link/other-chunk counts and badges (`no concept`, `unverified
trust`, `refused`, `no refusals`) without carrying values; `renderOkfPage` in `portal.ts` prints
the concept card (title/type/trust tier, description, tag chips, status, resource, usage window,
generator, verifier list, stale-after, superseded-by, runtime/parameters/computation and the
executor/attester resources), the source list with detail lines, the section list with link counts
and the refusal list with `escapeHtml`, and says `No OKF concept was decoded.` for a file the
decoder accepted without a concept.

**Routes and navigation.** `GET /okf` renders the no-script form page (`renderOkfFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /okf` reads a
multipart upload through `readStudioForm`/`requireUploadFile` and answers the rendered page;
`POST /api/okf?name=` takes raw bytes (1 MiB cap) and answers `{ okf }`, with a missing or blank
`name` a named 400 (`okf needs a non-blank name query parameter`).

**External frame (cited as the frame, not a benchmark).** The Open Knowledge Format v0.3
specification (Apache-2.0, `open-knowledge-format/open-knowledge-format` `SPEC.md`) and its four
published bundles plus the `okf-v0-3-reference` bundle, read back by `tools/okf-suite.py` and
committed as `cortex-docs/evidence/okf.json`. **What this is still not.** No staleness evaluation
against a clock (only the `staleAfter` field is shown), no interactive concept/source graph, no
attestation or executor verification, no editing, no tenant isolation (the opt-in HTTP Basic gate arrived in round 205) on
the routes, and the export model does not yet carry the Attested Computation fields.

### 7.12 R2RML mapping inspection, as wired in round 196

**What it does.** `src/r2rml.ts` projects the `r2rml` decoder labels into one reading. `r2rmlOf(chunks)`
returns `{ triplesMaps, otherChunks, base? }`: each triple map carries its `id`, `logicalTable`
(`tableName` or `sqlQuery`, optional `sqlVersion`), `subject` term map, classes, graph maps and
predicate-object maps (predicates and objects as term maps or references with `ref` and join pairs,
graphs), and `r2rmlOf` throws named errors for a missing or malformed field, an unknown element,
term-map kind, term type or logical-table kind, a duplicate triples map id and a conflicting
`r2rmlBase`. `readR2rml(fileName, bytes)` wraps `readStructured(..., 'r2rml')` and returns
`{ ok: true, fileName, formatId, ...projection, refusals }` or `{ ok: false, fileName, refusals }`.
`readR2rmlTables(uploads)` reads each uploaded CSV through the registry's `csv` decoder (any other
format is refused as `unsupported-format`), takes the table name from the file base name without
`.csv` and returns `{ tables, refusals }` with each table's string rows.

`materializeR2rml(reading, tables)` lifts a reading to N-Triples-shaped statements: a `sqlQuery`
map, graph maps, referencing objects, blank-node term maps, a missing table and a relative IRI
term map with no base are each skipped with a named reason (recorded per triples map in
`skipped`); every row evaluates the subject (skipped when the value is missing), adds an `rdf:type`
per class and the cartesian product of predicates and objects (skipping a rule whose predicate or
object has no value), deduplicates and sorts the triples. Term generation follows the R2RML
Recommendation §11.2: a column value in an IRI position that is already an absolute IRI is
returned unchanged, otherwise the base IRI is concatenated with the value as a string (not RFC
3986 §5.2 resolution, as §4 requires); a template in an IRI position percent-encodes each `{column}`
value against the RFC 3987 `iunreserved` set, and literals escape `\\`, `"`, newline, CR and tab
and carry their language tag or datatype.

The view module `src/r2rml-view.ts` (`r2rmlComponent`) draws the closed summary of format, triple
maps, predicate-object maps, referencing objects, graph maps, SQL queries, other chunks and, with a
lift, triple and skipped-map counts, with `no triple maps`, `sql query`, `lift refused`, `no
tables`, `lifted`, `refused` and `lifted/no refusals` badges. `renderR2rmlPage` in `portal.ts`
prints each triples map card (logical table, subject, classes, graphs and the escaped
predicate-object map list), the base IRI, the refusal list, the lifted triples and the skipped maps
with their reasons, or `No R2RML triple map was decoded.` for an accepted document with no map.

**Routes and navigation.** `GET /r2rml` renders the no-script form page (`renderR2rmlFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /r2rml` reads
a multipart mapping `file` plus optional repeated `tables` uploads (a tables part without a filename
is a named 400, an unreadable CSV a named 400 with the table refusal) and answers the rendered page
with the lift when tables were supplied. `POST /api/r2rml?name=` takes raw bytes (1 MiB cap) and
answers `{ r2rml }`, with a missing or blank `name` a named 400 (`r2rml needs a non-blank name query
parameter`).

**External frame (cited as the frame, not a benchmark).** The W3C R2RML Recommendation (2012-09-27)
and the W3C RDB2RDF R2RML and Direct Mapping test cases, read back by `tools/r2rml-suite.py` and
committed as `cortex-docs/evidence/r2rml.json` (189 files, 63 mapping documents, 4 of 50 official
materialisation cases lifted to exactly the mapped triples). **What this is still not.** No SQL
execution (`rr:sqlQuery` is read and skipped by the lift), no graph-map, blank-node or referencing
object-map materialisation, no R2RML-to-RML extension (CSV/JSON/XML logical sources are RML, not
R2RML), no interactive mapping editor, no tenant isolation on the routes (the opt-in HTTP Basic gate arrived in round 205).

### 7.13 RIF rules inspection, as wired in round 197

**What it does.** `src/rif.ts` projects the `rif` decoder labels into one reading. `rifOf(chunks)`
returns `{ syntax?, prefixes, base?, imports, sentences, otherChunks }`: the directive chunk carries
the prefixes, base IRI and imports, each accepted sentence carries its index, element, quantifier,
variables and its rule head/body or fact formula parsed from compact JSON into the canonical formula
tree (terms `v`/`c`/`l`/`call`; formulas `atom`/`ext`/`frame`/`eq`/`member`/`and`/`or`/`implies`/
`forall`/`exists`). `rifOf` validates every tree with exact keys and throws named errors for a
malformed label or tree, an unknown element, term or formula kind, quantifier, syntax or sentence
index, mixed syntaxes, a duplicate directive chunk or sentence index, and a rule/fact carrying the
other element's formula labels; foreign chunks are counted in `otherChunks`. `readRif(fileName,
bytes)` wraps `readStructured(..., 'rif')` and returns `{ ok: true, fileName, formatId, ...projection,
refusals }` or `{ ok: false, fileName, refusals }`.

The view module `src/rif-view.ts` (`rifComponent`) draws the closed summary of format, syntax,
prefix, import, sentence, rule, fact, quantified-sentence and other-chunk counts with syntax,
`no sentences`, `no quantifiers`, quantified, imports, `refused` and `no refusals` badges (source
text never enters the tree). `renderRifPage` in `portal.ts` prints the prefix table, base IRI and
import list, one card per rule (index, quantifier and variables, pretty-printed head and body) and
one card per fact (quantifier, variables and pretty-printed formula), with terms printed as
`<iri>`, `_local`, JSON-quoted strings, bare numeric literals, `"text"@lang`, `"text"^^<datatype>`,
`List(…)` and `op(args)` and formulas as `Atom(args)`, `External(…)`, `obj[key -> value]`, `l = r`,
`o # c`, `And(…)`/`Or(…)`, `(h :- b)` and `Forall`/`Exists ?v (…)`; every value is escaped, with
`No RIF sentence was decoded.` for an import-only or empty accepted reading and `The file did not
decode.` plus its refusals for a refused upload.

**Routes and navigation.** `GET /rif` renders the no-script form page (`renderRifFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /rif` reads a
multipart `file` upload and answers the rendered page. `POST /api/rif?name=` takes raw bytes
(1 MiB cap) and answers `{ rif }`, with a missing or blank `name` a named 400 (`rif needs a
non-blank name query parameter`).

**External frame (cited as the frame, not a benchmark).** The W3C RIF Core Dialect Recommendation
(2013-02-05), the RIF-BLD Presentation Syntax and the RIF-DTB §2.2 symbols, and the W3C RIF Working
Group Test Cases Core v1.22 archive, read back by `tools/rif-suite.py` and committed as
`cortex-docs/evidence/rif.json` (245 files, 80 `.rif`, 80 `.rifps`). **What this is still not.** No
rule execution, no `Import` resolution or entailment checking, no RIF-BLD/PRD/FLD constructs outside
Core, no SWRL translation, no rule editor, no tenant isolation on the routes (the opt-in HTTP Basic gate arrived in round 205).

### 7.14 SWRL rules inspection, as wired in round 198

**What it does.** `src/swrl.ts` projects the `swrl` decoder labels into one reading. `swrlOf(chunks)`
returns `{ syntax?, rules, otherChunks }`: each accepted rule carries its index, syntax, variables
(names without `?`), optional name, head and body, with the compact JSON atom labels parsed into a
typed atom tree. Terms are a variable `v`, an individual `i` or a literal `d` (lexical form, datatype
IRI and optional language tag); atoms are `class` `{ c, x }`, `range` `{ c, x }`, `object` `{ p, x, y }`,
`data` `{ p, x, y }`, `same`/`different` `{ args }` and `builtin` `{ b, args }`. `swrlOf` validates
every tree with exact keys and throws named errors for a malformed label or tree, an unknown
`swrlElement` or `swrlSyntax`, mixed syntaxes, an invalid or duplicate rule index, an empty head,
duplicate variables and an atom argument of the wrong term kind (`class`/`object` need variable or
individual, `range`/`data` need the literal in the second position, `same`/`different` need at least
two arguments, `builtin` needs at least one); chunks without `swrlElement` are counted in
`otherChunks`. `readSwrl(fileName, bytes)` wraps `readStructured(..., 'swrl')` and returns
`{ ok: true, fileName, formatId, ...projection, refusals }` or `{ ok: false, fileName, refusals }`.

The view module `src/swrl-view.ts` (`swrlComponent`) draws the closed summary of format, syntax,
rule, atom, named-rule and other-chunk counts with syntax, `no rules` or `N rules`, `N named` and
`refused`/`no refusals` badges (source text never enters the tree). `renderSwrlPage` in `portal.ts`
prints one card per rule (index, name and variables, head and body) with atoms rendered as
`<class>(?x)`, `<property>(?x, ?y)`, `sameAs(…)`, `differentFrom(…)`, `<builtin>(…)` and terms as
`?name`, `<iri>` or literals (`"text"@lang`, JSON-quoted plain strings, bare numeric/boolean
literals, `"text"^^<datatype>`); atoms in a conjunction are joined with `∧`; every value is escaped,
with `No SWRL rule was decoded.` for an accepted reading without rules and `The file did not decode.`
plus its refusals for a refused upload.

**Routes and navigation.** `GET /swrl` renders the no-script form page (`renderSwrlFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /swrl` reads a
multipart `file` upload and answers the rendered page. `POST /api/swrl?name=` takes raw bytes (1 MiB
cap) and answers `{ swrl }`, with a missing or blank `name` a named 400 (`swrl needs a non-blank
name query parameter`).

**External frame (cited as the frame, not a benchmark).** The W3C Member Submission *SWRL: A
Semantic Web Rule Language Combining OWL and RuleML* (2004-05-21), its XML, RDF and human-readable
concrete syntaxes, and the 9 official example files plus 20 constructed cases and 3 probes read back
by `tools/swrl-suite.py` and committed as `cortex-docs/evidence/swrl.json`. **What this is still
not.** No W3C conformance suite exists for SWRL (Member Submission level); no rule execution or
DL-safe reasoning, no OWL class-description expressions as atom predicates (named classes and
datatypes only, unsupported descriptions refused by name), no SWRL-FOL, no reasoner integration, no
rule editor, and no tenant isolation on the routes (the opt-in HTTP Basic gate arrived in round 205).

### 7.15 XTM topic maps inspection, as wired in round 199

**What it does.** `src/xtm.ts` projects the `xtm` decoder labels into one reading. `xtmOf(chunks)`
returns `{ version?, itemIdentities, mergeMaps, topics, associations, otherChunks }`: each topic
carries its ordinal, optional id, item identities, subject identifiers, subject locators, types,
names (value, optional type and scope, variants with their value, datatype and scope) and
occurrences (value, datatype, optional type and scope); each association carries its ordinal,
types, scope and roles (types and player). References are `{ k: 'topic' | 'si' | 'sl', v }` so a
label can name a topic either by its `topic-N` index, by a subject identifier or by a subject
locator. `xtmOf` validates every shape with exact keys and throws named errors for a malformed
label, an unknown reference kind, an unknown version, a duplicate `topicMap` chunk, an unknown or
duplicate `topic`/`association` index, and a construct with a blank required field; chunks without
`xtmElement` are counted in `otherChunks`. `readXtm(fileName, bytes)` wraps
`readStructured(..., 'xtm')` and returns `{ ok: true, fileName, formatId, ...projection, refusals }`
or `{ ok: false, fileName, refusals }`.

The view module `src/xtm-view.ts` (`xtmComponent`) draws the closed summary of format, version,
topic, association, name, occurrence, role and other-chunk counts with version, `no topics` or
`N topics`, `N associations` and `refused`/`no refusals` badges. `renderXtmPage` in `portal.ts`
prints a topic-map card (document item identities and merge maps) and one card per topic (id,
identities, subject identifiers/locators, types, names with variants, occurrences) and per
association (types, scope, roles as `types → player`); every value is escaped, with
`No topic was decoded.` / `No association was decoded.` for an accepted reading without them and
`The file did not decode.` plus its refusals for a refused upload. The page shows the topic map as
written: it does not merge maps, load external documents, compute CXTM or run a topic-map engine.

**Routes and navigation.** `GET /xtm` renders the no-script form page (`renderXtmFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /xtm` reads a
multipart `file` upload and answers the rendered page. `POST /api/xtm?name=` takes raw bytes (1 MiB
cap) and answers `{ xtm }`, with a missing or blank `name` a named 400 (`xtm needs a non-blank name
query parameter`).

**External frame (cited as the frame, not a benchmark).** ISO/IEC 13250-3 (Topic Maps — XML
Syntax) and the XTM 2.0/2.1 specifications, read back by `tools/xtm-suite.py` over the
`heuer/cxtm` corpus and committed as `cortex-docs/evidence/xtm.json`. **What this is still not.**
The corpus is a community conformance set, not a W3C test suite; the reader does not implement the
full TMDM merge (`mergeMap` is recorded only), does not fetch external documents, refuses
`xsd:anyType`, does not compare CXTM canonical forms, supports no XTM 1.0, and offers no
topic-map editor, query engine or server authentication.

### 7.16 Common Logic inspection, as wired in round 200

**What it does.** `src/clif.ts` projects the `clif` decoder labels into one reading. `clifOf(chunks)`
returns `{ syntax, name?, imports, modules, sentences, otherChunks }`: each module carries its name,
imports and ordinal; each sentence carries its ordinal, optional module name, formula tree and
variables. The formula tree has explicit members for `atom`, `eq`, `not`, `and`, `or`, `implies`,
`iff`, `forall` and `exists`, with terms of kind variable/name/string/integer/application and typed
bindings. `clifOf` validates exact keys and throws named errors for a malformed label, a blank
formula, a quantifier with no bindings, disagreeing syntax labels, duplicate text/module/sentence
indices and unknown kinds; chunks without `clifElement` are counted in `otherChunks`. `readClif`
wraps `readStructured(..., 'clif')` and returns `{ ok: true, fileName, formatId, ...projection,
refusals }` or `{ ok: false, fileName, refusals }`.

The view module `src/clif-view.ts` (`clifComponent`) draws the closed summary of format, syntax,
module, sentence, variable and other-chunk counts with syntax, sentences/modules and
`refused`/`no refusals` badges. `renderClifPage` in `portal.ts` prints the text declaration and
imports, each module with its imports, and one card per sentence with its formula as an
S-expression (`?x` variables, quoted strings, parenthesised applications and atoms, typed
quantifier bindings), every value escaped, with `No sentence was decoded.` and
`The file did not decode.` plus refusals. The component refusal is rendered as
`portal refused the clif view: …`.

**Routes and navigation.** `GET /clif` renders the no-script form page (`renderClifFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /clif` reads a
multipart `file` upload and answers the rendered page. `POST /api/clif?name=` takes raw bytes (1 MiB
cap) and answers `{ clif }`, with a missing or blank `name` a named 400 (`clif needs a non-blank
name query parameter`).

**External frame (cited as the frame, not a benchmark).** ISO/IEC 24707 Common Logic, read back by
`tools/clif-suite.py` over a 132-file subset of the community gruninger/colore corpus plus 2
constructed cases and 2 probes and committed as `cortex-docs/evidence/clif.json`. **What this is
still not.** ISO/IEC 24707 publishes no official conformance suite; the corpus is a community
ontology repository, not a standard test set; `cl-imports` is recorded and never fetched; there is
no theorem prover, model checker or S-expression editor on the page.

### 7.17 BioPAX pathway inspection, as wired in round 201

**What it does.** `src/biopax.ts` projects the `biopax` decoder labels into one reading.
`biopaxOf(chunks)` returns `{ entities, otherChunks }`: each entity carries a one-based ordinal,
its IRI, sharing level `2` or `3`, sorted class names and sorted property labels (`term`, `value`).
`biopaxOf` validates the element tag, the class list, the level, IRI uniqueness and every property
value, throwing named errors for a malformed or unknown label, a blank class or property name, a
duplicate entity IRI or a non-string value; chunks without `biopaxElement` are counted in
`otherChunks`. A property value stays whole because the adapter's comma-joined encoding cannot be
split back losslessly when a literal contains a comma. `readBiopax` wraps
`readStructured(..., 'biopax')` and returns `{ ok: true, fileName, formatId, ...projection,
refusals }` or `{ ok: false, fileName, refusals }`.

The view module `src/biopax-view.ts` (`biopaxComponent`) draws the closed summary of format,
entity, class, Level 2, Level 3, property and other-chunk counts with entity and level badges.
`renderBiopaxPage` in `portal.ts` prints one card per entity with its IRI, classes, level and every
property row, every value escaped, with `No BioPAX entity was decoded.` and
`The file did not decode.` plus refusals. The component refusal is rendered as
`portal refused the biopax view: …`.

**Routes and navigation.** `GET /biopax` renders the no-script form page (`renderBiopaxFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /biopax` reads
a multipart `file` upload and answers the rendered page. `POST /api/biopax?name=` takes raw bytes
(1 MiB cap) and answers `{ biopax }`, with a missing or blank `name` a named 400 (`biopax needs a
non-blank name query parameter`).

**External frame (cited as the frame, not a benchmark).** BioPAX (Level 3 ontology and the
MIT-licensed `BioPAX/validator` examples), read back by `tools/biopax-suite.py` over 36 fixture
files (26 upstream validator examples, 2 Turtle paths, 8 probes) with an independent `rdflib` parse
and projection and committed as `cortex-docs/evidence/biopax.json`. **What this is still not.**
BioPAX publishes no conformance test suite; the Level 2 upgrade is by name and does not rebuild
participant or stoichiometry models; Level 1 is not claimed; `owl:imports` is recorded and never
fetched; semantic validator rules are not run; the page offers no pathway graph visualisation or
pathway execution.

### 7.18 RuleML rule inspection, as wired in round 202

**What it does.** `src/ruleml.ts` projects the `ruleml` decoder labels into one reading.
`rulemlOf(chunks)` returns `{ blocks, formulas, otherChunks }`: each block carries its element
(`act` or `performative`), optional performative, map closure and act index; each formula carries a
one-based ordinal, kind, introducing performative, optional name, map closure, act index, sorted
variable names and the canonical formula tree (atoms, implications, equivalences, conjunctions and
disjunctions, quantifiers, negations and equations over variable, individual, data, Skolem,
rest-variable and expression terms). `rulemlOf` validates the element tag, index, kind,
performative and every formula and term shape, throwing named errors for a malformed label, an
unknown element, performative or kind, a disagreeing `rulemlKind`, a duplicate formula index or
variable name and a malformed formula JSON; chunks without a `rulemlElement` label are counted as
`otherChunks`. `readRuleml` wraps `readStructured(..., 'ruleml')` and returns `{ ok: true, fileName,
formatId, ...projection, refusals }` or `{ ok: false, fileName, refusals }`.

The view module `src/ruleml-view.ts` (`rulemlComponent`) draws the closed summary of format, block,
formula, variable and other-chunk counts, the performatives present and formula, block and refusal
badges. `renderRulemlPage` in `portal.ts` prints one card per formula with its kind, performative,
optional name, map closure, act index, variables and the canonical formula as an S-expression,
every value escaped, with `No RuleML formula was decoded.` and `The file did not decode.` plus
refusals. The component refusal is rendered as `portal refused the ruleml view: …`.

**Routes and navigation.** `GET /ruleml` renders the no-script form page (`renderRulemlFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /ruleml` reads
a multipart `file` upload and answers the rendered page. `POST /api/ruleml?name=` takes raw bytes
(1 MiB cap) and answers `{ ruleml }`, with a missing or blank `name` a named 400 (`ruleml needs a
non-blank name query parameter`).

**External frame (cited as the frame, not a benchmark).** Deliberation RuleML 1.0 family
(`RuleML/deliberation-ruleml` branch `1.03` at commit `aba0edfff41f98231879cdc2a161fa6112ecaba0`),
read back by `tools/ruleml-suite.py` over 14 fixture files (8 upstream examples, 2 constructed
documents, 4 probes) with an independent Python `ElementTree` projection and committed as
`cortex-docs/evidence/ruleml.json`. **What this is still not.** RuleML publishes grammars and
examples rather than one conformance suite; the upstream repository has no standalone `LICENSE`
file (its XSD/XSLT headers carry the RuleML Specification License 1.0, disclosed in
`tools/fixtures/ruleml/LICENSE.txt`); only the core formula grammar is claimed (`meta`, `oid`,
`degree`, `Reify`, `Subsumes`, `Abduce` and grammar-breaking constructs are refused by name, and two
official examples take that partial path); legacy 0.91 is not claimed; the page offers no RuleML
reasoner, theorem prover or inference view.

### 7.19 Wikitext page inspection, as wired in round 203

**What it does.** `src/wikitext.ts` projects the `wikitext` decoder labels into one reading.
`wikitextOf(chunks)` returns `{ sections, links, templates, tables, otherChunks }`: each section
carries its kind (`preamble` with ordinal 0, or `heading` with ordinal, heading and level), each
link its kind (`internal`/`external`), target, optional label and fragment, each template its name
and argument list (named or positional) with the count the label states, and each table its row
and cell counts and optional caption. `wikitextOf` validates every element tag, section id and
heading, link kind and target, template argument shape and argument count, table counts and
caption, rejecting a malformed or disagreeing label and a duplicate ordinal with a named
`wikitextOf received …` error; chunks without a `wikitextElement`, `heading`, `level` or `region`
label are counted as `otherChunks`. `readWikitext` wraps `readStructured(..., 'wikitext')` and
returns `{ ok: true, fileName, formatId, sections, links, templates, tables, otherChunks,
refusals }` or `{ ok: false, fileName, refusals }`.

**The view.** The view module `src/wikitext-view.ts` (`wikitextComponent`) draws the closed summary
of format, sections, links, templates, tables and other chunks, with an element badge per present
kind and the refusal badges; the portal renders one card per section with its heading or `Preamble`
marker, one row per link with its target, label and fragment, one card per template with its
arguments and one row per table with its counts and caption, every value escaped, with `No
Wikitext section was decoded.` and `The file did not decode.` plus refusals. The component
refusal is rendered as `portal refused the wikitext view: …`.

**Routes and navigation.** `GET /wikitext` renders the no-script form page (`renderWikitextFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /wikitext`
reads a multipart `file` upload and answers the rendered page. `POST /api/wikitext?name=` takes raw
bytes (1 MiB cap) and answers `{ wikitext }`, with a missing or blank `name` a named 400
(`wikitext needs a non-blank name query parameter`).

**External frame (cited as the frame, not a benchmark).** MediaWiki `parserTests.txt` at tag
`1.43.0` (commit `8216997ffcc956a610635f07044fb9a3b5dda9d9`, sha256 `d2311ce3…`, GPL-2.0-or-later,
disclosed in `tools/fixtures/wikitext/LICENSE.txt`), read back by `tools/wikitext-suite.py` over
38 fixture files (16 official inputs, 13 constructed documents, 9 probes) with an independent
Python projection and committed as `cortex-docs/evidence/wikitext.json`. **What this is still
not.** The suite is not a MediaWiki parser conformance test — templates are not expanded, parser
functions and extension tags are not evaluated, tables are counted by row and separator lines
rather than parsed as HTML, links are not entity- or percent-decoded, and a list-only page is
recognised by file name rather than content; the page offers no HTML rendering or template
expansion.

### 7.20 DSN descriptor inspection, as wired in round 203

**What it does.** `src/dsn.ts` projects the `dsn` decoder labels into one reading. `dsnOf(chunks)`
returns `{ sections, parameters, otherChunks }`: each section carries its name and ordinal, each
parameter its form (`uri`/`string`/`ini`), key, category (`driver`/`location`/`database`/
`credential`/`option`), optional section and either its value or `secret: true` with no value at
all. `dsnOf` validates the element tag, section and parameter ordinals, the form, key, category
and secret marker, rejecting an unknown form or category, a `dsnSecret` that is not `present`, a
secret parameter outside the credential category, a parameter carrying both markers and a
non-credential parameter without a value, with named `dsnOf received …` errors; chunks without a
`dsnElement` label are counted as `otherChunks`. `readDsn` wraps `readStructured(..., 'dsn')` and
returns `{ ok: true, fileName, formatId, sections, parameters, otherChunks, refusals }` or
`{ ok: false, fileName, refusals }`.

**The view.** The view module `src/dsn-view.ts` (`dsnComponent`) draws the closed summary of
format, sections, parameters, credentials withheld and other chunks, with the present form badges
(`uri`, `string`, `ini`) and the refusal badges; the portal renders one card per parameter with its
form, key, category, section and either its value or `present (withheld)` for a secret, every
value escaped, with `No DSN parameter was decoded.` and `The file did not decode.` plus refusals.
The component refusal is rendered as `portal refused the dsn view: …`.

**Routes and navigation.** `GET /dsn` renders the no-script form page (`renderDsnFormPage`,
`STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()` links to it. `POST /dsn` reads a
multipart `file` upload and answers the rendered page. `POST /api/dsn?name=` takes raw bytes
(1 MiB cap) and answers `{ dsn }`, with a missing or blank `name` a named 400 (`dsn needs a
non-blank name query parameter`). No credential value appears in the HTML or the JSON: a secret
parameter has no value field at all.

**External frame (cited as the frame, not a benchmark).** The descriptor shapes follow the
Microsoft ODBC DSN documentation and the PostgreSQL libpq connection-string reference (disclosed
in `tools/fixtures/dsn/LICENSE.txt`); no upstream conformance suite exists, and
`tools/dsn-suite.py` reads 26 fixture files (16 constructed descriptors in the three forms and 10
probes) with an independent Python oracle, committed as `cortex-docs/evidence/dsn.json`. **What
this is still not.** The reader never resolves, validates or connects to a data source, the
credential key list is a fixed normalised-name pattern rather than a per-driver schema, non-ASCII
or quoted secrets are withheld by position rather than decoded, and the three claimed forms are a
subset of the driver-specific connection syntaxes in the wild; the page does not probe a data
source or show connection diagnostics.

### 7.21 Server-side SVG primitives and the SKOS concept tree, as wired in round 204

**Why the drawings are server-rendered.** The portal is script-free by contract — every page is
one static document under a denying Content Security Policy — so a diagram cannot be a client-side
graph library, a canvas or a layout engine. Three diagrams (the SKOS concept tree, the XTM topic
map, the SHACL validation report) are therefore generated on the server as static SVG. That keeps
the contract and adds two properties a browser renderer does not have: the same reading always
produces byte-identical markup, and the picture is present in the page source a reader or a test
can inspect. No layout package was added: `dagre@0.8.5`, `@dagrejs/dagre@3.1.5`,
`d3-hierarchy@3.1.3` and `elkjs@0.12.2` were measured (sizes, ESM packaging, determinism of their
coordinate output) and all four were rejected in favour of ~1,100 lines of layout code that is
deterministic by construction.

**Shared primitives.** `src/svg.ts` holds only the parts that would otherwise be copied three
times: `numberText(value)` (finite only, at most one decimal place, throws
`svg coordinates must be finite, received …` instead of writing `NaN`), `fitText(text, width)` (a
fixed 6.4-unit average glyph advance, truncation at code-point boundaries with a trailing `…`),
`localName(iri)` and `svgDocument(options)` (the `<svg role="img" aria-labelledby="…-title …-desc"
focusable="false" class="pg-svg" viewBox="0 0 W H">` frame with `<title>` and `<desc>`; the id must
match `/^[a-z][a-z0-9-]*$/` and the dimensions must be positive). Every interpolated value passes
`escapeHtml`; the emitted markup has no script, no event handler, no external reference and no
`href`. Each node group also carries its own `<title>` with the untruncated text, the way visual
graphs give a hover reading.

**The SKOS concept tree.** `src/vocabulary-svg.ts` (`vocabularyTreeSvg`, `MAX_TREE_CONCEPTS = 48`)
lays out one indented row per concept in label order (preferred label, then notation, then the IRI
local name, ties broken by IRI), 18 units per level, 22 per row, a 200×16 node box, an elbow edge
from the parent row to a child, and a `pg-svg-node-deprecated` class on a deprecated concept. Concepts
with no resolved broader parent are the roots; a concept with a resolved parent is never a root
even when its label sorts before the parent's, and a second pass then places whatever the first
pass could not reach (cycles and subtrees of cycles) so nothing is silently dropped. Self-referencing
broaders are counted in `skippedLinks`, missing broader targets in `unresolvedParents`, a concept
with more than one resolvable broader is placed under the first and its other links counted, and a
duplicate broader link is ignored. The view carries `placed`, `total`, `truncated`, `roots`,
`maxDepth`, `skippedLinks`, `unresolvedParents` and a caption that states every shortfall; a
refused upload or a vocabulary with no concepts returns `undefined` and the page prints no figure.
The vocabulary page now draws the figure above its concept cards, with the caption as its
`<figcaption>`.

### 7.22 The XTM topic map as a server-rendered SVG, as wired in round 204

`src/xtm-svg.ts` (`xtmMapSvg`, `MAX_MAP_TOPICS = 24`, `MAX_MAP_ASSOCIATIONS = 24`) draws a topic
map as topics on an ellipse (`WIDTH = 640`, `HEIGHT = 420`, centre 320/200, radii 232/156), one
diamond of radius 7 per association at the centroid of the players it resolved to, an edge from
the diamond to each player with the role type at 58% of the edge, and the association type on the
diamond. Topic properties (names, occurrences, variants) stay in the cards below the picture.
The ring uses a literal table of 24 unit-circle points 15° apart instead of `Math.cos`: a cosine
differs in the last bit between JavaScript runtimes and a byte-identical reading cannot rest on
that; `n` topics take every `24 / n`-th slot. A player resolves by topic id, subject identifier
or subject locator against the placed topics; an unresolved role is counted in `unresolvedRoles`
and not drawn, and an association with no resolved player is skipped. A topic's display label
falls back name → id → si → sl → `topic N`. Caps, skips and unresolved roles are stated in the
caption and the description; a refused upload or an empty topic map returns `undefined`. The XTM
page draws the figure with its caption above the topic cards.

### 7.23 SHACL validation page and report drawing, as wired in round 204

**Decoding both uploads through the RDF syntax table only.** `src/validation.ts` does not use the
`shacl` decoder: an upload that is a SHACL shapes graph in Turtle is detected as `shacl` and
projected into shape chunks, not triples, while a validator needs the quads. `RDF_REGISTRY` holds
the seven RDF syntax adapters (Turtle, TriG, N-Triples, N-Quads, RDF/XML, JSON-LD, RDFa), and
`readValidation(shapes, data)` decodes each upload through it, folds each chunk list back to a
graph with `toExportInput` and hands the pair to the kernel's `readShapesGraph` / `validateShapes`
(`cortex-core/ontology`). A blank name or a non-`Uint8Array` body throws; an upload the syntax table
refuses keeps its refusal prefixed `shapes: ` or `data: ` with the file name; chunks that fold to a
table or to nothing become `shapes-not-a-graph` / `data-not-a-graph`. The validation itself cannot
refuse: the kernel returns a report for every pair of graphs. `validationOf(shapes, data)` is the
pure half for already-decoded inputs.

**The reading.** `{ ok: true, shapesFileName, dataFileName, shapesFormat, dataFormat, shapeCount,
ignored, conforms, results, focusCensus }` — the kernel's verdict and `sh:result` list unchanged,
each result projected to display strings with `termText` (IRI verbatim, blank node `_:label`,
literal `"value"` plus `@lang` or `^^datatype` with no suffix for `xsd:string`, triple term
`<< s p o >>`), plus `focusCensus` sorted by code point. `ignored` keeps the `sh:` predicates the
shapes graph declared that this build does not interpret, and the page prints them under
`Unread shape predicates` so a report over the readable part is never presented as complete.

**The report drawing.** `src/validation-svg.ts` (`validationReportSvg`, `MAX_REPORT_RESULTS = 20`)
draws one row per result: three columns (focus node 150 wide at x=12, `component · severity` 268
wide at x=204, source shape 154 wide at x=514), connectors between them, the result cell coloured
by severity (`Violation` / `Warning` / `Info`, any other severity neutral) while the kernel's
`conforms` verdict is printed unchanged. Row height 36, box height 22, top at y=44; a zero-result
report draws the verdict in a 92-high frame; beyond 20 results the height is
`44 + 20 × 36 + 12 + 18 = 794` and a final line states “showing the first N of M result(s)”. The
row `<title>` is `focus | component | severity | shape`, and the caption and description state
result, focus-node and unread-predicate counts. `src/validation-view.ts` (`validationComponent`)
is the closed summary tree: formats, shape and result counts, focus-node count, unread-predicate
count, a `conforms` or `N result(s)` badge and one badge per refusal; source text (focus nodes,
paths, values, shape ids, messages) never enters the tree and is escaped at the page.

**Routes and navigation.** `GET /validate` renders the no-script two-file form page
(`renderValidationFormPage`, `STUDIO_CSP` with `form-action 'self'`), and `renderStudioPage()`
links to it. `POST /validate` reads a multipart form with exactly one `shapes` part and one `data`
part and answers the rendered page; `POST /api/validate` reads the same form and answers
`{ validation }`. A non-multipart body, a part without a filename, a duplicated part or a missing
part is a named 400 (`multipart/form-data refused: …`, `the "shapes" field needs a filename`,
`the form carries more than one "shapes" part`, `validation needs both a "shapes" file and a "data"
file`). Unrelated form fields are ignored.

**External frame (cited as the frame, not a benchmark).** The report shape is the W3C SHACL core
validation report (`sh:conforms`, `sh:result`, `sh:focusNode`, `sh:resultPath`, `sh:value`,
`sh:sourceConstraintComponent`, `sh:resultSeverity`, `sh:sourceShape`, `sh:resultMessage`), and
the accessible-document pattern is the W3C WAI inline-SVG tutorial (`role="img"` plus
`aria-labelledby` pointing at `<title>` and `<desc>`). The validator itself is the kernel's,
already read against the W3C SHACL core and SHACL 1.2 core suites in round 193; this page adds
no new validation semantics. **What this is still not.** The page validates one pair of graphs per
request with no persistence, no SHACL-SPARQL or SHACL-AF support beyond what the kernel reports
as `ignored`, no per-severity filtering and no downloadable report (Turtle/JSON-LD export of the
report); the drawing shows the first 20 results and a count of the rest rather than paginating.

### 7.24 Universal chunk inspector, as wired in round 205

**What it is.** One page that shows the unified chunk contract for any of the 42 built-in input
formats: `src/chunks.ts` (`readChunks`, `previewChunkText`, `chunksComponent`,
`MAX_CHUNK_ROWS = 200`, `CHUNK_TEXT_PREVIEW = 160`) decodes an upload through the full registry and
returns `{ ok: true, fileName, formatId, formatVersion, sourceHash, anchors, chunks, refusals }` or
`{ ok: false, fileName, refusals }`; a blank name or a non-`Uint8Array` body throws with the public
function's name, the same split `readUpload` makes. Each `ChunkRow` carries the chunk's id, kind,
span (`start`–`end`, code points), full text, and its labels and cells flattened to `{ key, value }`
pairs sorted by key in the reading, so two readings of one source compare equal and the page order
is stable. `previewChunkText` cuts at a code-point boundary with a trailing `…` and gives `''` for a
non-positive limit.

**The page.** `renderChunksPage` draws the closed summary (`chunksComponent`: format, chunk count,
anchor count, one badge per chunk kind present, refusal badges, or a single `refused` badge) and
then up to `MAX_CHUNK_ROWS` rows: id, kind, span, a shortened `<pre>` text preview, a label line and
a cell line, every value `escapeHtml`-escaped; chunk text and label values never enter the component
tree. Past the cap the page states `showing the first N of M chunk(s).`; a refused upload prints
`The file did not decode.` plus the refusals, an accepted decode with no chunk prints `No chunk was
decoded.`, and a partial decode still lists its refusals under the rows. `renderChunksFormPage` is
the no-script multipart form; `renderStudioPage` links to `/chunks`. The routes are `GET`/`POST
/chunks` and `POST /api/chunks?name=` (raw bytes, 1 MiB body cap, `{ reading }`, blank name 400
`chunks needs a non-blank name query parameter`).

**What this is still not.** The page shows the source's own chunk text (a local tool reading the
uploaded file), does not paginate beyond the 200-row drawing cap, does not diff two readings and
does not let a reader edit a chunk; it is a read-only view of what `cortex-io` emitted.

### 7.25 Portal authentication, as wired in round 205

**Why Basic.** The portal is script-free: a browser submits forms and cannot attach a bearer token,
while a token in a query string would land in history, proxy logs and `Referer`. HTTP Basic is the
credential a browser sends on its own after a `401` challenge, and the same header is what an API
client sets, so one check covers pages and JSON routes. `src/node/auth.ts` declares
`PortalCredential { user, password }`, `PortalAuth { realm?, credentials }`,
`DEFAULT_PORTAL_REALM = 'cortex-playground'`, `authorizePortal(auth, header)`,
`portalChallenge(auth)` and `assertPortalBinding(host, auth)`.

**The check.** `authorizePortal` accepts only `Basic` with a base64 `user:password` payload (the
scheme compared case-insensitively), refuses a missing header, another scheme, malformed payloads,
an empty user and an empty password, and compares HMAC-SHA256 digests (per-process key) with `timingSafeEqual` across
every configured credential before deciding, so neither the password length nor the first differing
byte leaks and a wrong password and an unknown user give the same refusal. `portalChallenge`
returns `Basic realm="…", charset="UTF-8"`, naming the configured realm with `"` and `\` stripped
and the default when it is absent or blank.

**Wiring and the binding rule.** `PlaygroundServerOptions.auth` is optional; when present the
handler answers `401` with the challenge and `{ error: 'authentication required' }` before dispatch,
for every route. When absent the loopback development portal stays open, but `startPlaygroundServer`
calls `assertPortalBinding`: only `127.0.0.1`, `::1` and `localhost` are allowed without `auth`, and
any other host throws `refusing to bind <host> without portal auth: configure auth or bind a
loopback address` before a socket is created.

**What this is still not.** The two coarse scopes and the tenant label of round 206 (§7.26) and
the opt-in rate limit of §7.28 arrived later; there are still no per-route permissions, no
per-tenant storage, no session expiry and no TLS terminator in the server (put it behind a proxy
that speaks HTTPS when it leaves the host).

### 7.26 Scoped credentials and tenant marking, as wired in round 206

**Scopes.** `PortalCredential` gains two optional fields. `scopes` is a list of `'read'` and
`'write'`; a credential without it (or with an empty list) carries both, exposed as
`DEFAULT_PORTAL_SCOPES`. The server asks `authenticatePortal(auth, header)` for the caller's
`PortalIdentity { user, tenant, scopes }` instead of a bare boolean; `authorizePortal` stays as the
boolean form and `hasPortalScope(identity, scope)` answers membership. After the 401 gate the
handler checks one scope per request: `GET` and `HEAD` need `read`, every other method needs
`write`, and a credential lacking it is answered `403` with
`{ error: 'the credential lacks the "write" scope' }` (or `"read"`). A scoped credential is
therefore admitted to the pages it may read without being able to post a form or call an API, and
the reverse.

**Tenant marking.** The portal never stored a tenant of its own: every reader passed the literal
`portal` as `SourceRef.tenant`. A credential may now declare `tenant`; `identityOf` trims it,
falls back to the credential's user name when it is absent or blank, and the handler resolves the
request tenant through `portalTenant(identity?.tenant)` (`src/tenant.ts`; absent or blank reads as
`PORTAL_TENANT = 'portal'`). Every reader takes an optional trailing `tenant` argument
(`readUpload`, `readChunks`, `convertUpload`, `readValidation`, `readBatch`, `readStructured` and
the thirteen format readers that call it) and every route passes the resolved tenant, so the
`SourceRef` handed to `cortex-io` carries the authenticated caller's label from the first read to
the last. The accepted readings (`UploadAccepted`, `ChunksAccepted`, the accepted
`ValidationReading` and `ConvertReading`, and `StructuredReading`) carry the resolved `tenant`, so
the label is visible on the JSON routes and in the component summaries without the page having to
re-derive it. Why the credential's own tenant by default instead of sharing `portal`: two users
configured on one server would otherwise write one tenant's label into every `SourceRef`, and the
default being the user name makes the common case isolated without configuration.

**What this is still not.** The scopes are two coarse halves, not per-route permissions; the
tenant marks the `SourceRef` only — the portal still keeps no per-tenant storage, approval queue
or card store, and the card and approval records carry no tenant field yet.

### 7.27 Batch uploads, as wired in round 206

**What it is.** `src/batch.ts` (`readBatch`, `batchComponent`, `MAX_BATCH_FILES = 12`) answers
the question a directory of files asks: which of these decode? It runs `readUpload` over each
upload in order with the resolved tenant and keeps every per-file reading unchanged — a refused
file still names its refusal and a decoded file still reports format, chunks, anchors and optional
table shape — and adds only the collection counts (`accepted`, `refused`, `chunks`) and the
tenant. An empty batch or one past the cap throws (`readBatch needs at least one file`,
`readBatch accepts at most 12 files`), so a caller that bypasses the route meets the same rule.

**The page and routes.** `renderBatchPage` draws the closed summary (tenant, files, accepted,
refused, chunks, one badge per file position naming the format or `refused`; file names and
refusal details stay out of the component tree) and one `<li class="pg-batch-file">` per file with
the escaped name, index, verdict badge, format, `chunks · anchors`, the `rows×columns` table shape
when the file produced one, and the refusal list. `renderBatchFormPage` is the no-script form
(`<input type="file" name="file" multiple required>`), the studio links to `/batch`, and the routes
are `GET`/`POST /batch` plus `POST /api/batch` (multipart `file` parts, other parts ignored). A
non-multipart body, a part without a filename, a body with no `file` part and a body past twelve
files are each a named 400. The request body cap (1 MiB) applies to the whole multipart body as
it does to every route.

**What this is still not.** The batch reading is a list of independent readings: it does not
merge the files, does not accept per-file metadata and does not paginate (the cap bounds the page
at twelve rows). Converting the batch to one export format and validating many data graphs
against one shapes graph are the separate routes of §7.35.

### 7.28 Request rate limiting, as wired in round 206

`src/node/limits.ts` exports `createRateLimiter(limits, now?)`: a per-key fixed window over
`{ requests, windowMs }`. The first `requests` calls inside a window are admitted, each answer
carrying the remaining budget; the next answers `{ allowed: false, remaining: 0,
retryAfterSeconds }` with the whole seconds until the caller's own window ends (never zero), and
the window slides from the caller's first request rather than a wall-clock boundary so a burst
near a minute edge is not charged to two slices. A non-positive or non-integer count and a
non-positive or non-finite window throw at construction rather than admitting or refusing
everything. `PlaygroundServerOptions.limits` installs one limiter per handler; the key is the
authenticated user, or `anonymous` when no gate is configured, and a refused request is answered
`429` with a `Retry-After` header and `{ error: 'rate limit exceeded' }`. Why a fixed window:
the budget is predictable to a person and costs one map entry per caller with no timer; a token
bucket would smooth bursts but its refill rate is harder to explain in one sentence on an error
page.

**What this is still not.** The limit is per credential and in memory, so it resets on restart
and is not shared between two server processes; there is no per-route cost weighting and no
concurrency limit on long uploads.

### 7.29 Validation report download, as wired in round 206

`POST /validate` now reads an optional `format` field from its multipart body (rendered as an
`Answer` select on the form page: `html` default, `json` download). `format=json` answers the
same reading the JSON API returns, wrapped as `{ validation }`, with
`Content-Type: application/json; charset=utf-8` and
`Content-Disposition: attachment; filename="validation-report.json"`, so a script-free page can
hand a person a report file; any other value renders the HTML report page as before. The download
is the portal's own reading, not an RDF re-serialisation: the kernel's `sh:sourceShape` and
`sh:resultPath` are internal keys (`I<…>` / rendered path) and a faithful Turtle report would need
the kernel's terms, which is deferred to a kernel-side report serialiser rather than guessed from
display strings here. Round 207 adds that serialiser (`reportQuads`) and wires `format=turtle` and
`format=jsonld` downloads through it (§7.31).

### 7.30 Tenant-level card and approval queue storage, as wired in round 207

The approval queue and the memory-card store are files on disk, and until round 207 every
credential wrote to the same file: a scoped credential's `tenant` marked each ingestion's
`SourceRef` but did not separate the durable stores. `src/node/tenant-file.ts` adds
`tenantFile(file, tenant)`: the `portal` tenant (and a blank tenant) keeps the configured path
unchanged, and any other tenant maps to `${file}.${base64url(tenant)}.json`. The encoding is
injective over the tenant label and base64url is safe on every filesystem (no separators, no case
folding), so two tenants cannot collide and no tenant label can escape the directory. `QueueStore`
and `CardStore` gain `forTenant(tenant)`, which delegates to the same `openQueueFile` /
`openCardFile` over the mapped path; the server resolves `portalTenant(identity?.tenant)` once per
request and uses `queueStore.forTenant(tenant)` and `cardStore?.forTenant(tenant)` for every card
and approval route, so a decision on another tenant's ask is a 404 as it would be for an unknown
ask. The open server without `auth` stays on the configured file. `tenant-isolation.test.ts` drives
two credentials (alice/acme, bob/globex) over one server and checks that each sees only its own
cards and queued asks and that a cross-tenant decision answers 404.

**What this is still not.** Tenant files are separate JSON files beside the configured path, not a
tenant column inside one store, and there is no quota or cleanup per tenant; the upload and
reading routes keep the tenant as a label only, because they persist nothing.

### 7.31 SHACL report RDF serialisation and download, as wired in round 207

**The kernel serialiser.** `cortex-core/src/ontology/report-rdf.ts` adds
`reportQuads(report: ValidationReport): readonly Quad[]`, the inverse of `projectReport`: it writes
the `ValidationReport` back as a SHACL report graph. A `sh:ValidationReport` node (a content-
addressed blank node over `conforms`, the violation count, the result count and the result nodes)
carries `rdf:type sh:ValidationReport`, `sh:conforms` as an `xsd:boolean` literal and, when set,
`sh:conformanceDisallows` mapped through `WELL_KNOWN_SEVERITIES` to the `sh:` namespace (a custom
IRI is kept verbatim). Each result is its own content-addressed blank node with
`rdf:type sh:ValidationResult`, `sh:focusNode`, optional `sh:resultPath`, optional `sh:value`,
`sh:resultSeverity`, `sh:sourceConstraintComponent` (`${SH}${component.slice(3)}`), `sh:sourceShape`
and optional `sh:resultMessage` as an `xsd:string` literal; `focusCensus` is not written (it is a
portal reading, not part of the report). The output is sorted through `canonicalQuads`, so equal
reports serialise to equal bytes. `sh:sourceShape` is written from the stored shape term key
(`I<iri>` → `iri(...)`, `B_:label` → `blankNode(label)`, anything else throws
`reportQuads needs a shape term key, got "…"`). `sh:resultPath` is parsed back from the rendered
path string (`renderPath` output) with `tokenizePath` / `parsePathAt`: a predicate becomes an IRI,
`inverse`/`zeroOrMore`/`oneOrMore`/`zeroOrOne` a blank node with `sh:<kind>Path`, `sequence` an
`rdf:List` (`rdf:first`/`rdf:rest`/`rdf:nil`), `alternative` a blank node with
`sh:alternativePath`; an unparseable string throws
`reportQuads: resultPath "<x>" is not a rendered property path`. Every blank node is content-
addressed, so the round trip through `parseRdf` of the kernel's own output is byte-stable.
`ontology-report-rdf.test.ts` checks a conforming report, a real `validateShapes` report read back
through N-Triples, values, blank source shapes, custom severities, `conformanceDisallows` and
messages, all seven path forms, determinism, eleven unparseable paths and a non-key source shape.

**The download.** `src/validation.ts` adds `VALIDATION_REPORT_FORMATS` (`turtle`, `jsonld`),
`ValidationReportFormat` and `ValidationReportExport` (ok: `{ tenant, format, fileName, mediaType,
text }`; refused: `{ shapesFileName, dataFileName, refusals }`). `validationReportOf(shapes, data,
format, tenant?)` is the pure projection (it throws `readValidationReport needs format turtle or
jsonld` on an unknown format and refuses a non-graph input with `shapes-not-a-graph` /
`data-not-a-graph`); `readValidationReport(shapes, data, format, tenant?)` validates the format and
both uploads, runs `validationRun`, builds a `GraphInput` over `reportQuads(report)` with the `sh`,
`rdf` and `xsd` prefixes, and exports through the portal's existing `exportKnowledge` to
`validation-report.ttl` (`text/turtle`) or `validation-report.jsonld` (`application/ld+json`).
`POST /validate` reads `format` from the multipart body: `json` keeps the round-206 attachment,
`turtle`/`jsonld` answer 200 with the report's media type, a `Content-Disposition: attachment`
filename and `x-cortex-export-format`, and a refused upload answers 422 with the named refusals; the
form page's `Answer` select lists all four answers. `validation.test.ts` and
`validation-routes.test.ts` cover both formats, the refusals, the thrown format error and the route
headers.

**What this is still not.** The report is serialised only in Turtle and JSON-LD (the portal's two
RDF exporters), not RDF/XML or N-Quads; there is no SPARQL endpoint and no persisted report history.

### 7.32 Stateless graph editor, as wired in round 208

The portal is script-free, so an editor cannot keep an uploaded graph in a browser variable between
two requests. It carries the graph instead: `src/graph-edit.ts` folds the decoded chunks with
`toExportInput` (a non-graph upload is refused `graph-not-a-graph`), canonicalises the quads with
`canonicalQuads`, validates every 1-based `remove` row against `1..before` (`row-out-of-range`),
parses the `add` textarea with the kernel's `parseNTriples` (`add-triple-invalid` on a bad line),
and computes the canonical set difference over `quadKey`: `before`, `after`, `unchanged`,
`removed`, `added`, numbered `rows` of the result and the result graph as N-Triples
(`resultText`). `graphEditOf` is the pure projection over one decoded input, `graphEditTextOf`
reads the N-Triples carrier the page posts back (`graph-invalid` on unparseable text), and
`readGraphEdit` decodes one RDF upload through the same seven-syntax registry the validation page
uses (Turtle, TriG, N-Triples, N-Quads, RDF/XML, JSON-LD, RDFa) and applies the edit. A blank name
or a non-`Uint8Array` body throws; everything a user can get wrong is a refusal reading.

`renderGraphEditPage` prints the closed summary component (`graphEditComponent`: format, before,
after, removed, added, unchanged, an `edited` / `no change` badge and a `no refusals` or refusal
badges, no triple text in the tree), the removed and added lists of the last edit, and a no-script
form over the result graph: one checkbox per numbered row (`MAX_GRAPH_ROWS = 200` rows drawn, with
the count left out stated), an `add` textarea, a hidden `graph` field holding `resultText` and an
`Answer` select (`html` result page or `turtle` download). Posting the form applies the next edit
to that carrier, so edits compose without server state; `format=turtle` exports the result through
`exportKnowledge` as `graph-edit.ttl` (`text/turtle`, `Content-Disposition: attachment`,
`x-cortex-export-format`), answering 422 when the edit is refused. `GET /graph-edit`,
`POST /graph-edit` and `POST /api/graph-edit` (`{ edit }`) are wired in the server; the studio
navigation links to `/graph-edit`. Every 400 path of the form reader is named: a non-multipart
body, a duplicate `file` part, a `file` part without a filename, neither a `file` nor a `graph`
field, a `remove` value that is not a positive integer, and a `format` other than `html`/`turtle`.

**What this is still not.** The editor works on triples only (no RDF-star triple terms are
authored, though parsed ones round-trip), has no blank-node relabelling, no named-graph selector
(TriG graph labels are folded by the export transfer), no undo history and no persistence; the
result is downloaded or carried forward in the form, never stored.

### 7.33 Host-injected proposer port and human decision over proposals, as wired in round 209

The portal still makes no model call of its own: a host that wants a model-proposed answer injects
one function, `LlmProposer = (request: ProposalRequest) => Promise<ProposalReply>`, into the server
options. `src/proposal.ts` holds the port type and the pure book over what the port returned:
`proposalOf(question, reply, offeredIds)` refuses a non-object reply, a blank or non-string answer
and a non-array / non-string citations list as `bad-reply`, an empty citation list as `uncited`
and a citation that was not among the offered passage ids as `unknown-citation`, dedupes repeated
citations keeping first occurrence and derives the id from the question and answer
(`proposalId` = `proposal-` plus 16 hex of the canonical JSON digest). `decideProposal` /
`decideProposalBook` record a human `approve` or `deny` with actor and instant, replay the same
decision and refuse the opposite one as `decision-conflict`; `proposalCard` names the memory card
an approval stands for (the question, the answer, `proposal` and `cited:<id>` tags) and
`proposalDigest` is the 64-hex digest the approval token is signed over. `serialiseProposalBook` /
`parseProposalBook` round-trip the book and check the derived id, so a hand-edited answer cannot
slip in under an id an approval already references. `proposalComponent` is the closed summary
(counts plus one badge per proposal id and status, no question or answer text).

`POST /proposals` turns an upload into passages with positional ids (`passage-1` … from the
`readChunks` rows), ranks them with `askKnowledge`, hands only the ranked hits to the proposer
(so a reply can only cite passages the reader already chose), checks the reply and admits the
proposal; on first admission it opens an approval ask whose `interruptId` is the proposal id and
whose `changeSetHash` is `proposalDigest`, so the existing queue, its decisions and the AG-UI
resume contract cover the proposal unchanged. `POST /proposals/<id>/decisions` and the JSON twin
compute every transition before the first write: the proposal decision, the queue resolution and —
only on approval — the card write; a refusal writes nothing. `GET /proposals` prints the form and
each proposal's escaped text with an approve/deny form while it is pending. Proposals, like cards
and the queue, live in a per-tenant file (`openProposalFile` + `forTenant`).

**What this is still not.** The proposer port is not wired to a provider in this repository (no
SDK, no key, no base URL here), there is no proposal expiry and no history of superseded edits
beyond the single recorded amendment.

### 7.34 Review authority and approval-with-amendment, as wired in round 210

A decision over a proposal is a separate authority, not a side effect of being able to upload:
`PortalScope` gains `decide` beside `read` and `write`. The decision routes (`POST
/api/approvals/<id>/decisions`, `POST /proposals/<id>/decisions`, `POST
/api/proposals/<id>/decisions`) require `decide`; every other non-`GET` route still requires
`write`; a credential without `scopes` carries all three. `GET /proposals` still needs only
`read`, and `renderProposalsPage(book, hasProposer, canDecide = true)` prints the decision form
only when `canDecide`, else the note that recording a decision needs the `decide` scope.

The review is no longer two-way. `proposalOf` stores the `offered` passage set on the proposal
(book version 2, so an amended citation can be checked against the same evidence universe) and
`decideProposal(proposal, decision, actor, at, edit?)` accepts an `edit` of `answer` and/or
`citations`. An edit is validated in the transition: an unknown field or non-string answer /
citations is `bad-field`, an empty citation list is `uncited`, a citation outside `offered` is
`unknown-citation`, and a changed edit on `deny` is `bad-field`. An approval whose edit differs
from the proposal records an immutable `amendment` — `{ answer, citations, editedBy, editedAt,
digest }` with `digest = amendmentDigest(answer, citations)` — beside the original answer and
citations. The id and `proposalDigest` remain the ones derived from the original proposal, so the
queue's `changeSetHash` is still the proposal as asked; `effectiveAnswer` /
`effectiveCitations` read the amended pair, `proposalCard` writes the amended text with an
`amended` tag, and a replay of the same decision must repeat the same effective content (a bare
approve of an amended approval, or another answer, is a `decision-conflict`). `parseProposalBook`
validates `offered` (unique, citations ⊆ offered), the amendment (only on an approved proposal,
its digest and its difference from the original), and refuses a repeated amended citation. The
summary tree counts `amended`.

The multipart decision form reads optional `answer` (trimmed) and `citations` (comma-separated,
trimmed, empty pieces dropped) parts; the JSON twin reads `answer` and `citations` beside
`decision` and `actor`; a form naming neither field is a plain decision. `decide` maps
`bad-field` to 400, `unknown-proposal` to 404, and everything else (conflict, `uncited`,
`unknown-citation`) to 409, writing nothing on a refusal. Finally the rate limiter gains a port:
`PlaygroundServerOptions.limiter` is a host-injected `RateLimiter` that replaces the per-process
limiter built from `limits`, so a multi-process host can pass a limiter over shared state and
keep one budget across its processes; the portal ships no shared backend.

### 7.35 Batch convert and batch validation, as wired in round 211

`src/batch.ts` gains `batchConvert(files, format, { variant?, tenant? })`: the requested format
and variant are resolved once against the `cortex-io` export catalog (an unknown format or an
undeclared variant throws, and the server maps both to named 400s before any file is read), each
file goes through the same `convertUpload` `/convert` uses and then `exportKnowledge`, and the
reading carries one `BatchConvertFile` per file (artifact text, extension, media type, variant,
source and target format, kind and byte count, or the converter's own refusals) plus `converted`,
`refused` and total `bytes`. A file that converted to a table cannot pass as a graph export: it
gets one `input-kind` refusal naming the format, its accepted kinds and the converted kind.
`batchConvertComponent` is the closed summary (counts, bytes and one badge per file position
`file N: source → target` or `refused`); `renderBatchConvertPage` prints the summary and one row
per file, each artifact inside a `<details>` block cut at `MAX_CONVERT_PREVIEW = 2000`
characters with a note; `renderBatchConvertFormPage` is the no-script form whose `format` select
is built from `exportMetadata()`. Routes: `GET`/`POST /batch-convert` and `POST
/api/batch-convert` (the batch reader's 400s plus `batch convert needs a "format" field`, `format
"…" is not exported by cortex-io` and `format "…" has no variant "…"`).

`src/validation.ts` gains `readValidationBatch(shapes, data, tenant?)` and the pure
`validationBatchOf(shapes, data, tenant?)`: the shapes upload is decoded once, each data upload is
decoded on its own, and `runBatchValidation` folds the shapes graph once (`foldGraph`, shared with
`validationRun`) and then either keeps a decode-failed entry as a refused file or folds and
validates the data graph against that shape graph. A shapes upload that cannot be decoded fails
the whole batch with the mapped `shapes:` refusals; a shapes input that does not fold to a graph
fails with `shapes-not-a-graph`. The reading carries the shapes format and count, `ignored`, the
per-file entries (`conforms`, `results`, sorted `focusCensus`, or `refusals`) and the totals
`conformed`, `refused` and `results`; an empty data list, more than 12 data files or a bad upload
shape throws. `batchValidationComponent` draws the closed summary with one badge per data file
position (`conforms`, `N result(s)` or `refused`); `renderBatchValidationPage` prints the
summary, one row per file with its verdict, decoded format and the results in a `<details>`
block, or the refusal list when the shapes upload failed the batch. Routes: `GET`/`POST
/batch-validate` and `POST /api/batch-validate`; the form reader refuses a non-multipart body, a
part without a filename, a duplicate `shapes` part, a missing `shapes` file, no `data` file and
more than 12 data files by name.

**What this is still not.** The batch pages do not stream progress per file. The converted
artifacts leave as one stored ZIP since round 213 (§7.37), and the validated reports fold into one
merged SHACL report since round 214 (§7.39).

### 7.36 Approval amendment over the AG-UI resume payload and proposal expiry, as wired in round 212

The AG-UI 1.0 interrupt contract lets a resumed run answer an open ask with a payload the ask's
`responseSchema` describes, and the approve-with-edits pattern (LangGraph's `edit` / `update`
resume value, open-ui's editable approval) puts the edited content inside that payload rather
than in a second channel. `src/agui.ts` therefore widens the resolved payload to an optional
`amendment: { answer?: string; citations?: string[] }` (`ResumeAmendment`): `APPROVAL_RESPONSE_SCHEMA`
names it beside `approved` without requiring it, `readAmendment` refuses the shape errors
(`bad-amendment`: non-object, unexpected field, neither field, blank answer, non-array citations,
blank citation), and a denial that carries an amendment is refused by name (`a denial cannot
carry an amendment`) because the approve-with-edits contract expresses refusal in `approved`.
`resumeAmendment(entry)` returns the edit off a resolved entry (and `undefined` for a cancelled
one) for the caller that records the decision; `PROPOSAL_BOOK_VERSION` is 3.

`src/proposal.ts` completes the expiry half: `Proposal.expiresAt` is an optional ISO-8601
instant set through `proposalOf(question, reply, offeredIds, { expiresAt })`, and
`decideProposal` refuses a decision at or after that instant with `expired` after the replay
branch, so a decision recorded before the expiry still replays. `putProposal` compares the
proposal without its expiry (`withoutExpiry`), so a re-ask that only moves the expiry replays
the first admission and keeps the first instant; `parseProposalBook` checks the field is a
parseable instant. `PlaygroundServerOptions.proposalTtlMs` (positive finite milliseconds, checked
at handler construction) stamps both the proposal and its approval ask with the same instant;
the approval decision route maps `expired` to 410 and `GET /proposals` prints `Expires at …`,
adds `— expired` once the instant has passed and replaces the decision form with a note.

`POST /api/approvals/<id>/decisions` now validates a pending ask through `validateResume` against
the queued entry's own interrupt (`approvalInterrupt`), mapping a refused problem to 410 for
`expired` and 400 for the rest (`resume refused: <kind>: <detail>`), then reads the edit with
`resumeAmendment`. When the entry is bound to a proposal (`threadId` is `proposal:<interruptId>`
and both a proposal book and a card store are configured) the route delegates to the proposal
decision instead of `resolveApproval`: the edit is written into the proposal book, the approval
is resolved and the card (on approval) carries the amended text, and the resumed run's
`STATE_SNAPSHOT` echoes the recorded amendment beside the decision, replay and applied count.
An amendment on an approval that is not bound to a proposal is refused as 409 `amendment
refused: the approval is not bound to a proposal`; the unbound path keeps the previous event
bytes unchanged.

**What this is still not.** Amendments do not keep a revision history (the book holds one
immutable amendment per proposal), the protocol layer still never signs or sends events, and
`proposalTtlMs` is one TTL for every proposal rather than a per-request deadline.

### 7.37 Batch archive, as wired in round 213

A directory of files converted to one format leaves as one download through
`batchConvertArchive(reading)` in `src/batch.ts`: only converted files join the archive, in batch
order, and each member is named from the uploaded file's base name (directory parts dropped,
lowercase Windows separators included) with the export's own extension, so `dir/a.txt` exported as
Turtle becomes `a.ttl`; colliding names are numbered `a-2.ttl`, `a-3.ttl`; a reading with nothing
converted throws `batchConvertArchive needs at least one converted file`, which the route maps to
422 `the batch has no converted file to archive`. `src/zip.ts` holds the writer,
`zipStore(entries)`: a store-method ZIP (method 0, no deflate) because the exported text is
already bounded by the request body cap and the portal ships no compressor; per-member CRC-32 over
a 256-entry table, UTF-8 names with general-purpose flag bit 11, one fixed DOS timestamp
(1980-01-01 00:00, `0x0021`), caller order, and `content-length`-sized buffers, so the same reading
produces the same bytes and a test can pin both structure and determinism. Limits are named: at
most 65,535 entries, non-empty unique names, names up to 65,535 UTF-8 bytes
(`zipStore writes at most 65535 entries`, `zipStore needs a non-empty member name`,
`zipStore needs unique member names; "…" repeats`, `zipStore member name is longer than 65535 bytes`).

The flag is read the same way on both convert routes: `?archive=zip` on the query wins, otherwise
the form's `archive` part (`''` or `zip`; the studio form renders a checkbox), any other value is
400 `archive must be "zip"`, and the JSON route's non-archive path stays `{ batchConvert }`. The
archive response is 200 with `content-type: application/zip`, `content-disposition: attachment;
filename="batch-<format>.zip"`, `content-length`, `x-cortex-export-format` and
`x-cortex-export-variant`. `batchConvertArchive` and `zipStore` are exported from the package root
and from `./node`.

### 7.38 The competitor cross-acceptance for `cortex-io`, as wired in round 213

`tools/competitor-acceptance.py` (with `tools/competitor-oracle/JenaOracle.java` and
`RioOracle.java`) places `cortex-io` beside the four reference implementations of the two
languages it decodes and validates: **Apache Jena 6.4.0**, **Eclipse RDF4J 5.3.3**, **rdflib
7.6.0** for the W3C RDF 1.1 corpus (993 cases across Turtle, N-Triples, N-Quads, TriG and
RDF/XML) and **pySHACL 0.40.2** plus Jena's `ShaclValidator` for the SHACL Core 1.0 (98 cases)
and 1.2 (173 cases) fixtures. Every case is judged by the same rule on every side: an accepted
document has no refusal other than `empty`, a negative case is expected to be refused, and an
oracle that declines to answer (pySHACL on SHACL 1.2 constructs it does not implement) is counted
as `declined` rather than as a disagreement. The Java oracles run one JVM per corpus behind a
line protocol (`<id>\t<format>\t<path>\t<base>`) so the batch is seconds rather than one process
per file; the tool locates its environment through `JAVA_HOME`, `JENA_HOME`
(`/tmp/apache-jena-6.4.0` by default), `RDF4J_CLASSPATH` (`/tmp/rdf4j-jars`), rdflib and pyshacl,
and reads the W3C corpus from the same cache `tools/w3c-rdf-suite.py` uses.

The reading, recorded in `cortex-docs/evidence/competitor-acceptance.json` and pinned by
`tools/__tests__/test_competitor_acceptance.py` (with `CORTEX_COMPETITOR_LIVE=1` re-running the
live comparison), is that `cortex-io` agrees with the suite's own expectation on **993 of 993
RDF cases** and that the disagreements between the oracles and the suite sit almost entirely on
**negative** cases: the oracles are more permissive than the suite and accept documents the suite
(and `cortex-io`) refuse — rdflib on `turtle-syntax-bad-uri-*`, `numeric-escape-*` and
`bnode-*`; Jena on `turtle-syntax-bad-uri-escape-01..04`, `struct-08/11` and RDF/XML
`rdfms-*-error*`; RDF4J on Turtle and TriG negatives. Positive and eval cases agree on every
suite but one: rdflib refuses the legal N-Triples `minimal_whitespace` line
(`<http://example/p><http://example/o>.`). On SHACL Core 1.0 both oracles answer 98 of 98; on 1.2
Jena is compared on all 173 and agrees on 149, pySHACL is compared on 157 (16 declined) and agrees
on 127, with the disagreements clustering on RDF 1.2 features (`sh:condition`, `sh:severity`,
`maxListLength`, `memberShape`, `rootClass`, `subsetOf`, `deactivated`). The design consequence is
recorded rather than acted on: `cortex-io` matches the suite where the suite speaks, and the
remaining gap is one of *version* of the SHACL language, not of decoding behaviour.

Round 268 adds the third corpus to the same tool: `tools/competitor-acceptance.py` now emits a
`sparqlResults` section over the 527 result documents under `w3c/rdf-tests`' `sparql/` directory
(465 srx, 55 srj, 4 csv, 3 tsv — every one a positive instance), judged by each oracle's own native
result parser: Jena's `ResultSetMgr.read(InputStream, ResultSetLang)` (`RS_XML`, `RS_JSON`,
`RS_CSV`, `RS_TSV`, with a `readBoolean` fallback), RDF4J's `QueryResultIO` tuple and boolean
parsers through the new `tools/competitor-oracle/RioResultsOracle.java`, and rdflib's
`query.Result.parse(handle, format=...)` (`srx->xml`, `srj->json`, SELECT rows consumed to the
end). `cortex-io` accepts **527/527** documents through the built registry
(`createBuiltinRegistry().resolve(formatId, '1').decoder.decode`); Jena 6.4.0 also accepts 527/527;
RDF4J 5.3.3 accepts 523/527, refusing the four `sparql12` JSON results carrying `its:dir`
(`triple-on-str-literals.srj`, `lang-basedir/concat.srj`, `lang-basedir/langdir-literal.srj`,
`lang-basedir/strlangdir.srj`, reported as `Unexpected field name: its:dir`); rdflib 7.6.0 accepts
507/527, refusing the 18 JSON and 2 XML documents with RDF 1.2 triple terms (`unknown binding type
... triple`). The oracle's exception text is normalised before it enters the evidence
(`describe_error` strips ` at 0x...` lxml element addresses and clips to 200 characters) so the
committed reading is reproducible byte for byte under the live rerun.

Round 269 adds the RDF 1.2 syntax suites to the same tool. `tools/competitor-acceptance.py` now
emits an `rdf12` section over the positive and negative syntax cases of `rdf-turtle` (77),
`rdf-trig` (38), `rdf-n-triples` (34) and `rdf-n-quads` (31) under `w3c/rdf-tests`' `rdf/rdf12`
directory — 180 cases whose top manifest hangs off `mf:include` and carries `mf:Manifest` on a
named node rather than `<>`. `cortex-io` reads 180/180 as the suite expects (accept every
positive, refuse every negative). The reference parsers are behind: Jena 6.4.0 agrees on 166/180
(it accepts five malformed `@lang--dir` tags and two malformed IRIs), RDF4J 5.3.3 on 102/180 (it
does not read triple terms) and rdflib 7.6.0 on 80/180 (neither triple terms nor directions).
`tools/w3c-rdf12-suite.py` reads the full 238 cases of the same four suites (adding the eval
cases): 238/238, with triple terms, reified triples, annotations and directional tags decoded
into chunks (`objectKind: "triple"`, `objectTriple`, `objectDirection`) and the expected `.nt`/`.nq`
results compared through a small N-Triples/N-Quads 1.2 reader and a blank-node isomorphism that
sees triple terms and blank graph names. The `c14n` manifests and the `rdf-xml` suite are recorded
as skipped, not scored.

Round 270 adds RDF 1.2 output and the `rdf-xml` suite to the same measurements.
`cortex-io/src/export/terms.ts` adds `rdf12VersionOf(quads)` (returns `'1.2'` when a triple term is
present, `'1.2-basic'` when only directional literals are, `undefined` otherwise) and
`checkSubjectTerm` (a triple term is refused in subject position by name in all four syntaxes); the
Turtle, TriG, N-Triples and N-Quads writers emit `@version "…" .` (Turtle/TriG, before the
`@prefix` lines) or a leading `VERSION "…"` line (N-Triples/N-Quads) only when a graph needs the
RDF 1.2 surface, print triple terms `<<( s p o )>>` (nested allowed, subject must be an IRI or
blank node), directional literals `"v"@lang--dir` (requires a language and
`rdf:dirLangString`), and keep RDF 1.1 graphs byte-for-byte unchanged; RDF/XML, JSON-LD, OWL,
SKOS, SHACL and the SPARQL result writers stay RDF 1.1-only and refuse RDF 1.2 terms through
`flatTerm`. `src/ingestion/adapters/structured/rdfxml.ts` reads the RDF 1.2 XML surface
(`rdf:version` inheritance, ITS `its:dir`/`its:version` under a 1.2 announcement,
`rdf:annotation`/`rdf:annotationNodeID` reifiers beside the statement, `rdf:parseType="Triple"`
honoured only under 1.2) and replaces the raw-slice XML literal lexical form with Exclusive XML
Canonicalization (`xmlLiteralLexical`: empty elements expanded, visibly utilized namespaces
declared once per subtree, attributes sorted by namespace IRI then local name, text and attribute
escaping, line-ending normalisation). `tools/w3c-rdf12-suite.py` now scores **269/269** decoding
(rdf-xml 31/31 = 29 eval + 2 negative; `c14n` still skipped) and **348/348** export round trips
over the 87 eval results × four syntaxes (80 triple-term, 4 directional, 3 plain inputs; one
`refused: empty` per syntax for the zero-triple `rdf12-xml-tt-01` expected result, which the
upload path refuses by name), reading each produced document back through the decoder and
comparing by the same isomorphism; the expected-result and default-graph rules match the RDF 1.1
export reading (triple syntaxes compare the default graph, N-Triples/N-Quads carry named graphs).
Jena 6.4.0's `riot` was checked on the `rdf-xml` suite while diagnosing `parseType="Triple"`: it
rejects a property element written directly under `parseType="Triple"` (`rdf:resource not allowed
as attribute here`) and the W3C suite writes a `<rdf:Description>` node element there, which is
what `cortex-io` requires as well (one node element, exactly one triple). The `rdf-xml` eval
result exposed two real gaps that the round fixed: XMLLiteral lexical form was the raw source slice
(`<br />`) rather than the canonical form the suite expects (`<br></br>`), and the canonical
writer initially sorted an unprefixed attribute as if it lived in the default namespace; both are
now covered by tests and 100/100/100/100 coverage on `rdfxml.ts`.

Round 271 makes the canonical N-Triples/N-Quads form a first-class export variant and adds the
RDF 1.2 workbench page. `cortex-io/src/export/terms.ts` adds `canonicalTerm` (the single term
speller) with module-private `escapeCanonicalLiteral` and `canonicalIriRef` helpers:
`xsd:string` is omitted, language tags and the `--ltr`/`--rtl` direction are lower-cased, literals
use the seven ECHAR short escapes plus uppercase-hex `\u` for `U+0000`–`U+0007`, VT,
`U+000E`–`U+001F`, DEL, `U+FFFE`, `U+FFFF` and lone surrogates, IRIs escape every IRIREF-forbidden
character, and triple terms recurse as `<<( s p o )>>`. The `ntriples`/`nquads` exporters keep the
standard variant and add `variant: 'canonical'` (catalog `variants: ['standard', 'canonical']`):
no `VERSION` line, a single U+0020 between terms, the caller's statement order without sorting or
deduplication (the canonical form fixes spelling, not statement order), default graph first in
N-Quads then named graphs in the order given; `POST /convert`, `POST /api/export` and the batch
convert form accept `variant=canonical` through the existing variant field. The N-Triples/N-Quads
reader now skips horizontal white space between a literal and its `@lang` tag or `^^` datatype
marker (the suite's `extra_whitespace-03/04` cases). `tools/w3c-rdf12-suite.py` scores the two
`c14n` manifests: **82/82** (rdf-n-triples 41/41, rdf-n-quads 41/41), decoded through
`convertUpload` and compared byte for byte with the expected canonical documents; decoding stays
269/269 and the export round trip 348/348, and the RDF 1.1 reading stays 993/993 and 2,460/2,484.
The playground adds `src/rdf12.ts` (`rdf12ReadingOf`: `convertUpload`, graph-only, term surface
collection through `canonicalTerm`, `rdf12VersionOf`, six exports including the two canonical
variants), `src/rdf12-view.ts` (`rdf12Component`: a closed panel with counts, required version and
presence badges, or the refusal badges) and the `/rdf12` form and reading pages in `portal.ts`,
wired in `node/server.ts` with the studio navigation link; source text (term spellings and export
documents) stays outside the component tree and is escaped by the page. Sixteen new tests
(`rdf12.test.ts` 6, `rdf12-view.test.ts` 6, `rdf12-routes.test.ts` 4) cover the reading, the view
and the routes.

Round 272 closes the RDF 1.2 competitor loop and adds a standard-versus-canonical diff to the
workbench. `tools/competitor-oracle/Rdf12Oracle.java` is the Jena half of the new
`tools/rdf12-competitors.py`: one batch JVM reads `canonical` jobs (N-Triples/N-Quads re-written
by Jena's own writers) and `graph` jobs (RDF/XML parsed and written as N-Triples), each answer a
base64 payload on one tab-separated line so the Python side compares bytes. The tool reuses
`tools/w3c-rdf12-suite.py`'s corpus lookup, `c14n_cases`, result reader and blank-node
isomorphism: on the 82 `c14n` inputs Jena reads 82/82 and writes 64/82 byte-exact (rdf-n-triples
31/41, rdf-n-quads 33/41), rdflib parses 66/82 and writes 44/82 byte-exact after a
trailing-newline tolerance (rdf-n-triples 20/41, rdf-n-quads 24/41; 0/41 exact in N-Quads); on
the 29 RDF/XML 1.2 eval inputs Jena parses 29/29 and is isomorphic to the expected graph on
27/29 (differences: `rdf12-xml-dir-02` writes `"bar"@en--ltr` where the suite expects
`"bar"@en`, and `rdf12-xml-tt-01` writes one triple where the suite expects an empty graph) and
rejects both negative syntax inputs, while rdflib parses 23/29, is isomorphic on 2/29 and
accepts both negative inputs. The reading is `cortex-docs/evidence/rdf12-competitors.json`; RDF4J
5.3.3 is recorded as unavailable for RDF 1.2 and not scored; `tools/__tests__/test_rdf12_competitors.py` carries 7 cases (6 offline and 1 opt-in live run). The workbench
reading (`rdf12.ts`) now carries `diffs`: for N-Triples and N-Quads a line-multiset comparison of
the standard and canonical exports (`standardLines`, `canonicalLines`, `sharedLines`,
`onlyStandard`/`onlyCanonical` each `{count, sample}` capped at five distinct lines in code-point
order), computed from the same export texts the page prints; `rdf12-view.ts` reports the two
counts as `differences <format>` metrics and `portal.ts` renders a `Standard versus canonical`
table plus the escaped sample lines each spelling alone carries. Five new playground tests
(`rdf12.test.ts` 3, `rdf12-view.test.ts` 2) plus route assertions cover the diff.

### 7.39 Batch validation merged report, as wired in round 214

A validated batch leaves as one SHACL report through `mergedValidationReportOf(reading, format)`
in `src/validation.ts`. Each `BatchValidationFile` now keeps the kernel's own `report` beside the
display projection; the merge writes one `sh:ValidationReport` whose `sh:conforms` is true only
when every validated file conformed and whose `sh:result` carries every file's results. Each
file's report is written by `reportQuads` and its blank-node labels are prefixed per file
(`f0-`, `f1-`, ...) before merging, because those labels are content-derived: two files with the
same violation would otherwise collapse into one result node. Every result node names its upload
through `cortex:dataFile` (`https://agentix-e.github.io/cortex/ns#dataFile`), so a reader can
still attribute a finding without splitting the report. A batch whose shapes graph was refused, or
where no data file was validated, answers `{ ok: false, reason: 'shapes-refused' |
'no-validated-file' }` rather than an empty graph; the route maps both to 422 `batch validation
report refused: …`.

`POST /batch-validate` reads an optional `format` part: `turtle` or `jsonld` answers the merged
report as a download (`batch-validation-report.ttl` / `.jsonld`, the exporter's media type,
`x-cortex-export-format`), `json` answers the reading as `batch-validation.json`, an empty or absent field renders
the page and any other value is 400 `format must be "json", "turtle" or "jsonld"`. The form
renders a `format` select with those four choices. `POST /api/batch-validate` is unchanged
(`{ batchValidation }`, now carrying each file's `report`).

The release candidate is frozen beside it: `tools/release-candidate.mjs` packs the seven packages
with `pnpm pack`, unpacks each tarball and records a canonical content digest (SHA-256 over the
sorted `path\0file-sha256` lines, the packed `package.json` key-sorted first) plus file count and
unpacked byte size, and writes the manifest to
`cortex-docs/evidence/release-candidate-0.1.0.json` beside the release signal; `--check`
re-derives the manifest and fails on one moved file, a version change, a missing package or a red
signal. The digest is over the unpacked content and not the `.tgz` because `pnpm pack` writes the
rewritten workspace-dependency keys of `cortex-memory` in an order that varied between two packs
of the same tree (1,257,593 vs 1,257,592 bytes, same 207 files). `--self-test` holds twelve
comparison assertions and `tools/__tests__/test_release_candidate.py` runs them plus a `--check`
of the committed manifest and a drift mutation. `docs/RELEASE-CANDIDATE.md` describes the freeze.

### 7.40 The query port, the embedded engine, terminal-host providers and the batch archive, as wired in round 215

`cortex-core` now declares a `QueryPort` in `ontology/query-port.ts`: one synchronous call over a
value graph (`{ query, data, maxRows? }`) returning `select` rows, an `ask` boolean or `construct`
quads, or a closed refusal (`syntax`, `unsupported`, `limit`). The contract carries no engine; it is
the seam a host binds.

`cortex-playground` is a terminal host, so it binds the seam itself. The Node entry depends on
`oxigraph` (one package, no transitive dependencies, WASM) and exposes `sparqlOverText`: the data
graph text is parsed into core quads, the query is answered through the port, and any term outside
the core model is refused rather than stringified (RDF 1.2 triple terms are projected as core
triple terms). The workbench is `GET`/`POST /sparql` (a no-script form and a table/ASK/CONSTRUCT
result page) and `POST /api/sparql` (JSON `{ query, data?, format?, maxRows? }`); `format` is
`turtle`, `ntriples`, `nquads` or `trig`. The browser entry imports none of this.

The same host builds its own model proposer when `DEEPSEEK_API_KEY` is set: `createDefaultProposer`
reads `DEEPSEEK_API_KEY`, optional `DEEPSEEK_MODEL` and `DEEPSEEK_BASE_URL`, and calls
`cortex-ai`'s OpenAI-compatible client with the ranked passages and any conversation history,
requiring one JSON object `{ answer, citations }`. `POST /api/ask` is the multi-turn route: it
accepts `{ question, passages, history? }`, ranks the passages, asks the configured proposer and
checks the reply through `proposalOf` (an unknown citation or an uncited answer is refused 422);
it returns `{ ask: { question, answer, citations, history } }` with the new turns appended. The
empty `env: {}` option pins the no-provider path for tests; a configured proposer stays injectable.

Batch validation now also answers `format=zip`: `batch-validation-report.zip` is a stored
deterministic archive of `batch-validation-report.ttl`, `batch-validation-report.jsonld` and
`batch-validation.json` (refused 422 when no data file validated or the shapes graph was refused,
same rule as the merged RDF report).

## 8. What we deliberately do not replicate

1. Product shells of competitors (four subsystems, nine client adapters, deployment orchestration).
2. `Skill` as a governed entity — the boundary is a predicate, not an object.
3. TrustGraph's ontology JSON as internal truth: internal model stays RDF/SHACL/bitemporal; their
   format appears only at an exchange boundary.
4. A general SQL / `list_tables` tool face for agents.
5. An LLM relevance score as a gate.
6. One-shot full RAG of all three kinds: extraction first, retrieval routes wired by workload.

## 9. Acceptance gates for the next slices

| Gate                | Criterion                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1 SPI conformance  | built-in and host adapter go through the same `resolve → probe → decode → anchor` path; a refusal is named for each malformed input                        |
| E2 anchor invariant | every emitted chunk satisfies `span.end - span.start === codePointLength(text)`; source digest is equal for equal bytes and different for one flipped byte |
| E3 boundary         | `cortex-ingestion` imports no clock, no socket and no `node:*` built-in; `node tools/entry-guard.mjs` stays green                                          |
| E4 gates            | six gates independently runnable; each refusal reason observed at least once by a test that breaks the gate on purpose                                     |
| E5 certificate      | a mutated certificate is refused by the independent checker; nine scope bindings checked                                                                   |
| E6 playground       | injected component refused; a capacity-map tile equals the ledger row; approval token replay is idempotent                                                 |
| E7 transport        | every approval route answers with AG-UI SSE frames that fold into a paused or successful run; a pending ask and its decision survive a process restart; a replayed decision leaves the applied state unchanged |
| E8 memory cards     | two replicas converge symmetrically; a concurrent edit is reported as a conflict; a concurrent forget wins and scrubs text; a card survives a sync and a server restart; the page escapes markup |
| E9 knowledge question | a question ranks the passages that carry its terms, cites at most three ids, answers with a substring of the top passage, and reports empty, termless and unmatched questions as named outcomes; the page escapes markup and the route answers 200 or 400 by shape |
| E10 ontology reasoning | a class lists every `subClassOf` ancestor and the closure tolerates cycles; inherited properties are those whose domain is the class or an ancestor; class names referenced by `subClassOf`, `domain` or an object `range` but not declared are reported while datatype ranges are not; malformed documents throw and the route maps them to 400; the page escapes markup |
| E11 card vault | one replica is one canonical text row; a missing row reads as empty; put, forget and sync go through the card protocol; a refused or replayed operation writes nothing and same-page concurrent writes serialise; a real browser restarts with the card and its tombstone intact and converges with a server replica over `POST /api/cards/sync`; a non-text, unreadable or wrongly named row is refused by name |
| E12 cross-tab lock | every vault operation runs inside the row-named lock (`cortex-card-vault:<table>:<replica>`); `webLockPort` refuses a non-manager by name and adapts an exclusive `request`; two vaults on one backend lose a write without a lock and keep both with one; a rejected lock settles its caller without stalling the queue; in one real Chromium instance two tabs without a lock lose one of two concurrent writes and two tabs with the lock keep both, while a locked forget racing a locked put keeps the tombstone and the new card |

R169 closes E1–E3 for the four built-in formats; round 174 closes E4 (six gates wired, every
refusal stage observed by a test that breaks the gate) and E5 (mutated, missing and wrong-key
certificates refused by the independent checker; nine scope bindings checked). Round 175 closes E6
for the portal's first slice: an injected component is refused by `components.test.ts`, a
capacity-map tile equals its ledger row by `capability-map.test.ts`, and an approval replay returns
the same state object by `approval.test.ts`. Round 176 does not add a gate: it widens §4 to six
built-in formats (`tsv`, `html`) and wires the §7.2 run surface, measured by `html.test.ts`,
`tsv.test.ts` and `agui.test.ts`. Round 177 does not add a gate either: upload readings are measured
by `upload.test.ts` and the app by `tools/__tests__/test_playground_app.py`, which runs the built
bundle against a fake DOM. Round 178 adds and closes E7: `server.test.ts` folds every streamed run
over a real socket, drives expiry, conflict and replay, and restarts the store over the same file;
`test_playground_server.py` repeats pause, process restart and decision across two processes. Round
179 adds and closes E8: `cards.test.ts` checks symmetric convergence, every conflict resolution and
tombstone scrubbing, `cards-view.test.ts` the escaped page, `card-store.test.ts` atomic persistence,
`server.test.ts` the card routes and sync, and `test_playground_server.py` a browser replica synced
across a server restart. Round 180 adds and closes E9: `qa.test.ts` checks the ranking, the tie
order, the hit and citation caps, the sentence choice, every outcome and the argument errors,
`qa-view.test.ts` the closed summary and the escaped page, and `server.test.ts` the `POST /api/qa`
route with its 200 answers and 400 shapes. Round 181 adds and closes E10: `reasoning.test.ts` checks
the closure, the diamond, cycles (including a self-loop), undeclared references, empty and malformed
documents, `reasoning-view.test.ts` the closed summary, the escaped page, the warnings and a refused
component, and `server.test.ts` the `POST /api/reasoning` route with its 200 model and 400 shapes;
the `pdf` decoder is measured by `pdf.test.ts` (33 tests) and `test_pdf_interop.py`, which ingests a
two-page reportlab PDF with a filter chain and a ToUnicode CMap and refuses a text-free page as
`empty`. Round 182 adds and closes E11: `card-vault.test.ts` (18 tests) checks option validation,
the canonical text row, empty and corrupt rows, wrong-name refusal, non-writing refusals and
replays, the serialising queue and the ordering of a queued read behind a write; the Chromium probe
`test/browser/cards-probe.mjs` (17 named checks across two browser processes) checks IndexedDB
persistence across a restart, server sync convergence and the `/cards` page. The `parquet` decoder
is measured by `parquet.test.ts` (28 tests) and `test_parquet_interop.py` (four pyarrow-written
files: uncompressed PLAIN, Snappy with a dictionary and nulls, gzip across several row groups, and
a file without its footer trailer refused). Round 183 adds and closes E12: `card-vault.test.ts` (25
tests) checks the lock port's refusals, the exclusive call and the row-named lock around every
operation, the lost-update ablation over a delayed backend with and without a lock, the queue's
survival after a rejected lock and a synchronous read sharing the lock, and the Chromium probe's
two-tab ablation raises its report to 22 named checks (`serialised` true). The `sql` decoder is
measured by `sql.test.ts` (27 tests) and `test_sql_interop.py`, which runs one schema through
SQLite and the CLI and compares tables, columns, index and view names, ingests a file with `COMMENT
ON` statements, refuses an `INSERT` without hiding the table before it and refuses a malformed
constraint by name. The remaining portal surface (server authentication) stays open; the extractive
question is the portal's floor until the LLM proposer path is wired.

## 10. Status after round 184

- Packages: `packages/cortex-ingestion` — 310 tests / 27 files, 100% on every executable file
  (fourteen built-in decoders; the `turtle` decoder added this round, `turtle.test.ts` 12);
  `cortex-core` — 114 files / 2,731 tests, kernel manifest 73 guaranteed exports and 124 capability
  rows. `packages/cortex-export` — 99 tests / 7 files, 100% on statements, branches, functions
  and lines for every executable module (`terms`, `rdf`, `owl`, `vocab`, `results`, `documents`,
  `registry`; the barrel `index.ts` is nothing-to-execute); twenty formats and the negotiation
  catalog, with `docs/DESIGN-EXPORT.md` as its design. `packages/cortex-playground` — 211 tests /
  17 files (`server.test.ts` 26, the four export-route tests added this round; the approval tests
  pin their clock at `2026-12-26T12:00:00Z` so an expiry that passed on the wall clock cannot fail
  a decision that is meant to be valid; `reasoning.test.ts` 10, `reasoning-view.test.ts` 6,
  `qa.test.ts` 9, `qa-view.test.ts` 5, `cards.test.ts` 20, `cards-view.test.ts` 4,
  `card-store.test.ts` 5, `queue.test.ts` 24, `store.test.ts` 5, `upload.test.ts` 13,
  `agui.test.ts` 16, `approval.test.ts` 16, `capability-map.test.ts` 6, `components.test.ts` 18,
  `card-vault.test.ts` 25, `portal.test.ts` 3), 100% on statements, branches, functions and lines
  for all executable modules; the two barrels `index.ts` and `src/node/index.ts` are recorded as
  nothing-to-execute.
- Transport: `@agentix-e/cortex-playground/node` (a Node-only subpath, guarded as a control entry by
  `entry-guard.mjs`; the root entry stays portable) exposes `openQueueFile`, `openCardFile`,
  `capabilityGraph`, `createPlaygroundHandler` and `startPlaygroundServer`. The HTTP routes are
  `GET /`, `GET /api/capabilities`, `GET /api/export` (the capability map as an exported document:
  `?format=` or `Accept` negotiation, `?variant=`), `POST /api/upload?name=`, `POST /api/qa`,
  `POST /api/reasoning`, `GET /api/approvals`, `POST /api/approvals` (pause, SSE),
  `POST /api/approvals/:id/decisions` (resume, SSE) and, when a card store is wired, `GET /cards`,
  `GET /api/cards`, `POST /api/cards`, `POST /api/cards/forget` and `POST /api/cards/sync`; bodies
  cap at 1 MiB; approval and card files are written through `<file>.tmp` + rename (`node/io.ts`)
  and parsed back with named errors. `capabilityGraph(tiles)` writes one `cx:Capability`
  (`https://cortex.local/capability/<id>`) per tile with `rdf:type`, `rdfs:label`, `cx:state`,
  `cx:gated`, `cx:d1`–`cx:d4` and `cx:site`; the export route answers `content-type`,
  `content-disposition`, `x-cortex-export-format` and `x-cortex-export-variant`, and refuses an
  unknown format, a non-graph format, an unknown variant (400) or an unacceptable `Accept` (406)
  by name.
- Ontology reasoning: `reasoning.ts` computes each class's `subClassOf` ancestors (iterative walk
  with a `seen` set, cycles reported in `cyclic` and not counted as self-ancestry), inherited
  properties whose `domain` is the class or an ancestor, the `links` total and the `undeclared`
  class references (datatype ranges excluded); sorted by code point so the result is order-free.
  `reasoningComponent` is the closed summary (ontology id, four counts and a `cyclic` / `closed`
  badge) and `renderReasoningPage` prints the escaped classes, ancestors, inherited properties,
  properties and warnings; `POST /api/reasoning` maps a non-object body or a refused document to 400
  and answers 200 with the reasoning.
- Knowledge questions: `qa.ts` ranks the passages a person extracted by how often each question
  term occurs (stop words and one-character tokens dropped, terms deduplicated in first-appearance
  order, ties keep passage order), caps hits at 5 and citations at 3, and answers with the sentence
  of the top passage that carries the most term occurrences — always a substring of a cited
  passage, with `empty-question`, `no-terms`, `no-passages` and `no-match` as named outcomes.
  `qaComponent` is the closed summary (counts and an outcome badge) and `renderQaPage` prints the
  escaped question, answer and hits; `POST /api/qa` maps a malformed body to 400 and answers 200
  otherwise.
- Memory cards: `cards.ts` is a state-based CRDT over `{ version: 1, replica, cards }` snapshots —
  each card carries a `(counter, replica)` stamp and a `seen` version vector; `mergeCardReplicas`
  joins identical content, lets a strictly dominating vector win, and settles concurrent conflicts by
  remove-wins (`delete-wins`), larger stamp (`newer-stamp`) or canonical content order
  (`content-order`), reporting `appliedToLocal`, `appliedToRemote`, `inSync` and `conflicts`;
  `POST /api/cards/sync` persists the merge on the server and returns both converged snapshots.
  `cardsComponent` is the closed-catalogue summary (never card text) and `renderCardsPage` prints the
  escaped cards and tombstones.
- Browser card vault: `card-vault.ts` binds a replica to a structural `{ get, put }` backend as one
  canonical text row (`playground` / `cards:<replica>`, or the host's table), refuses non-text,
  unreadable and wrongly named rows by name, validates its options by name, writes nothing on a
  refused or replayed operation, and serialises read-modify-write calls on a per-vault promise
  chain. An optional `lock` (`CardVaultLock`, adapted from `navigator.locks` by `webLockPort`) wraps
  each queued operation in the exclusive row lock `cortex-card-vault:<table>:<replica>`, so a second
  tab of the same origin waits and reads the first tab's write. The Chromium probe
  `test/browser/cards-probe.mjs` bundles the built entries and drives one IndexedDB profile in three
  launches: a live card and a scrubbed tombstone survive a restart and converge with the server
  replica through `POST /api/cards/sync`; then two tabs in one browser run an unlocked and a locked
  concurrent write and a locked forget racing a locked put over a `BroadcastChannel` barrier; its
  report is `test/browser/cards-run.json` (22 checks, `serialised: true`, compared on `--check`).
- Tools: `node tools/playground-page.mjs [--out FILE]` prints (or writes) the standalone capability
  map page; `node tools/playground-app.mjs [--out FILE]` builds the interactive single-file app
  (44 tiles, ~38 KB hash-pinned script); `node tools/playground-server.mjs [--port N] [--queue FILE]
  [--cards FILE]` serves the portal, the approval queue and the card replica over HTTP/SSE on
  `127.0.0.1`; each usage error exits 2. All are covered by pytest, the app also by running its
  bundle against a fake DOM and the server by cross-process pause / restart / decision and a browser
  replica sync that survives a restart in `test_playground_server.py`. `pnpm test:browser` runs the
  storage, memory and playground browser probes; the playground probe writes the committed
  `cards-run.json` unless `CORTEX_RESULTS_CARDS` redirects it (as the CI browser job does) and its
  `--check` compares `serialised` alongside the restart and convergence flags.
- Conformance readings: W3C SHACL 1.0 core 98/98 partial and full, SHACL 1.2 core 173/173 partial
  and full, blocked 0; gate 6 has no external suite and is measured by `certificate.test.ts`.
  The portal has no external UI or QA benchmark; its measure is the E6–E12 tests plus the 207-test
  suite, and the external references (AG-UI 1.0 HTTP+SSE binding, durable HITL interrupts, A2UI
  v0.9.1, OpenUI Lang, MCP Apps SEP-1865, CSP hash sources, File API, state-based CRDTs and version
  vectors, local-first sync, RFC 1951 and ECMA-376, ISO 32000-1, the Apache Parquet format and RDFS
  1.1, the TREC QA track, IndexedDB 3.0, the WHATWG File System standard and the W3C Web Locks API,
  the PostgreSQL `CREATE TABLE` grammar as the SQL DDL reference and sqlparser-rs's `Statement`
  model) are cited in §7.1–§7.8 as the frame, not as a conformance claim. `test_docx_interop.py` and
  `test_xlsx_interop.py` exercise the two OOXML decoders against real packages built by Python's
  `zipfile`, `test_pdf_interop.py` runs the CLI over a two-page reportlab PDF (ASCII85 + Flate
  content streams and a ToUnicode CMap) and over a text-free page,
  `test_parquet_interop.py` runs it over four pyarrow-written files (uncompressed PLAIN, Snappy
  with dictionaries and nulls, gzip across several row groups, and a truncated footer refused by
  name), and `test_sql_interop.py` runs one DDL schema through SQLite and the CLI and compares the
  tables, columns, index and view names, and `test_export_interop.py` reads the twenty-format
  export through rdflib (graph isomorphism for four RDF syntaxes, datasets for TriG/N-Quads,
  result parsers for SPARQL JSON/XML/CSV/TSV), PyYAML (OKF frontmatter) and obonet (OBO flat
  file), then feeds the Turtle export back through `turtleAdapter` for an isomorphic round-trip.
- Export census: the published export, playground and ingestion names are the `export-surface`,
  `playground-surface` and `ingestion-*` debt groups; the totals are 1,345 orphans in 34 groups
  (48 new names in the new `export-surface` group — the export value types and per-format
  renderers — plus `capabilityGraph` in `playground-surface`; `cortex-core: BlankNode` left the
  list because the export package imports it); every new runtime export has a caller in the suite,
  a package README example, a tool, or its recorded rationale.
- Gates: `manual:check` 12 pages / 110 examples; `install-smoke` 8 packages / 1,311 files / 5,506
  KiB (export 63 files 81 KiB, ingestion 111 files 242 KiB, playground 63 files 135 KiB);
  coverage gate 401 files on four dimensions (28 exempt, 0 ratcheted); capability ledger 44 rows,
  0 gap; `pnpm check` exit 0.
- Not yet: cross-device transport, encryption at rest and linking cards to `cortex-memory` records
  (the browser vault persists one replica locally, locks one row across tabs and syncs over HTTP);
  a lock timeout, `steal` or liveness query on the Web Locks port; authentication or multi-tenant
  isolation on the server; resumable streams (a dropped SSE stream is re-run under a new run id,
  per AG-UI); the LLM proposer path and generative answers; decoders beyond the fourteen built-in
  formats (DSN, Wiki, CodeGraph, plan traces), SQL statements other than `CREATE`/`COMMENT ON`
  (ALTER, DROP, SELECT, CTAS, PL/pgSQL bodies), Parquet nested schemas, repeated columns, Data Page
  V2, INT96 and codecs beyond UNCOMPRESSED/SNAPPY/GZIP, PDF font programs, geometric
  reading-order reconstruction and further stream filters, and non-identity transfer encodings in
  `eml`; stemming and cross-passage synthesis for questions; an OWL RL rule engine or external
  reasoner behind the reasoning view.

## 11. Status after round 185

- Packages: `packages/cortex-ingestion` — 340 tests / 30 files, 100% on every executable file
  (eighteen built-in decoders: `turtle` 15 tests, `ntriples`+`nquads` 11 in `rdf.test.ts`, `trig` 8,
  `obo` 8 added this round; the SPI surface is unchanged and the four new adapters register through
  the same `createRegistry` path as a host adapter); `cortex-core` — 114 files / 2,733 tests (two
  tests added for the caller-census preparation cache and its non-ASCII fallback);
  `packages/cortex-export` — 107 tests / 7 files, 100% on statements, branches, functions and lines
  (`terms`, `rdf`, `owl`, `vocab`, `results`, `documents`, `registry`; the barrel `index.ts` is
  nothing-to-execute); twenty-one formats and the negotiation catalog, with `docs/DESIGN-EXPORT.md`
  as its design. `packages/cortex-playground` — 224 tests / 18 files (`transfer.test.ts` 8,
  `server.test.ts` 33, the missing-`Accept` convert test added this round), 100% on statements,
  branches, functions and lines for all executable modules; the two barrels are recorded as
  nothing-to-execute.
- Decoders added: `ntriples`/`nquads` (RDF 1.1 line grammar: optional whitespace, internal dots in
  blank labels, escape-decoded IRI character check, graph label recorded as `graph`/`graphKind`);
  `turtle` gained case-insensitive SPARQL directives, prefixed names with internal `.`/`:`,
  blank-node internal dots, a base seeded from an absolute `ref.uri`, IRI escape checks and a
  trailing `;` before `}`; `trig` adds `GRAPH label { … }`, `label { … }` and `[] { … }` blocks,
  refuses `GRAPH { … }` and unclosed blocks, and seeds the base from `ref.uri`; `obo` reads OBO
  Flat File 1.4 stanzas and the header block with named refusals.
- Export added: `obo-graphs-yaml` (a YAML block renderer next to `obo-graphs-json`), blank-node
  graph names in N-Quads (`_:label`) and TriG (`_:label { … }`), XML `&#13;` for a raw carriage
  return, OKF v0.3 trust signals (`sources`, `usage_window`, `generated`, `verified`, `status`,
  `superseded_by`, `stale_after`) and a `log.md` entry — twenty-one formats in total.
- W3C RDF 1.1 suite reading (`tools/w3c-rdf-suite.py`, committed as `evidence/w3c-rdf-suite.json`
  in `cortex-docs`): decoding 676/827 across the four syntaxes — `rdf-n-triples` 70/70 (41
  positive / 29 negative), `rdf-n-quads` 87/87 (53/34), `rdf-turtle` 239/313 (58/74 positive,
  94/94 negative, 87/145 eval), `rdf-trig` 280/357 (74/99 positive, 115/115 negative, 91/143 eval).
  The remaining Turtle failures are named clusters: `only an empty [] blank node is supported`
  (property lists), `long strings are not supported`, `collections are not supported`, a prefixed
  name character (`unexpected character "…"`), `expected a subject` and `absolute-path IRI`.
  Export round-trip over the 414 eval input files × six syntaxes: `turtle`, `ntriples`, `nquads`,
  `trig` and `jsonld` each 413 passed / 1 refused (the empty graph), 0 failed; `rdfxml` 387 passed
  / 27 refused (8 IRIs that are not NCNames, 18 C0 control characters, 1 empty graph), 0 failed;
  2452/2484 overall. The suite is a reading, not a claim of full W3C conformance: long strings,
  property lists, collections, `@base` path resolution and `owl:sameAs`/datatype canonicalisation
  stay named gaps.
- Tool surface: `POST /api/convert?name=` converts an uploaded file through `ingest → toExportInput
  → exportKnowledge` with `?format=`/`Accept` negotiation, `x-cortex-export-source` and named
  400/406/422 refusals; the portal page carries `<nav class="pg-export">` with one link per
  graph-input export format.
- CI regression fixed: the first push failed `Verify library` on the 30 s timeout of the first
  census subprocess in `export-census-gate.test.ts` (run `52073786735`). Root cause: `countCallers`
  tested every symbol against every file with a fresh whole-word regex (~3,000 × ~500 texts), and
  the CLI called it once per package, stripping and index-building the same files eight times; one
  census took 29 s locally and crossed 30 s on the CI runner. `cortex-core/src/export-census.ts` now
  indexes tokens per file once and memoises that preparation per file-list identity (a name outside
  `[A-Za-z0-9_$]` keeps the pattern scan), taking the census to 5.6 s (29 s before) with identical
  output apart from declaration line numbers; the census gate file's 24 tests had taken 365 s on CI
  before the change and take 77 s locally after it.
- Security follow-up: CodeQL alert #52 `js/polynomial-redos` on `turtle.ts`'s `base.replace(/#.*$/,
  '')` (a base IRI full of `#`) was replaced by an `indexOf('#')` slice — linear time, same result —
  with a `<#frag>` assertion (a base without a fragment) added to `turtle.test.ts`.
- Gates: `manual:check` 12 pages / 110 examples; `install-smoke` 8 packages / 1,320 files / 5,549
  KiB (export 63 files 89 KiB, ingestion 117 files 267 KiB, playground 66 files 142 KiB);
  coverage gate 404 files on four dimensions (28 exempt, 0 ratcheted); export census 1,353 known
  orphans in 34 groups; docs crosscheck 82/83 (1 skipped); capability ledger 44 rows, 0 gap;
  `pnpm check` exit 0.
- Not yet: long strings, `[ … ]` property lists, collections `( … )`, full RFC 3986 base resolution
  and prefixed-name character coverage in Turtle/TriG; RDF/XML, RDFa, OWL Functional, OWL/XML,
  SKOS, SPARQL results, SHACL, RIF/SWRL, R2RML, Common Logic/KIF, Topic Maps XTM, RuleML, BioPAX
  and OBO Graphs input decoders; DSN, Wiki, CodeGraph and plan-trace decoders; upload-to-export
  conversion beyond re-reading the uploaded source and table-to-graph lifting; server
  authentication and multi-tenant isolation; the LLM proposer path and generative answers.

## 12. Status after round 188

- Packages: `cortex-io` — 67 gated source files, 590 tests (483 ingestion / 107 export) in 44 test
  files, per-file coverage ≥95 on all four dimensions (package mean 99.89/99.58/100.00/99.91);
  new `src/ingestion/jsonld/` (`types.ts`, `context.ts`, `expand.ts`, `tordf.ts`) and
  `adapters/structured/jsonld.ts` over the new positioned reader `src/ingestion/text/json.ts`;
  `jsonldAdapter` registered in `registry/builtin.ts` and exported from `src/ingestion/index.ts`
  with `decodeJsonLd`; 119 new tests in six files (`json-text` 8, `jsonld-types` 6,
  `jsonld-context` 40, `jsonld-expand` 35, `jsonld-tordf` 16, `jsonld` 14); whole tree 11,482 tests
  in 601 files across seven packages.
- W3C JSON-LD 1.1 `toRdf` suite reading (`tools/w3c-jsonld-suite.py`, committed as
  `evidence/w3c-jsonld-suite.json` in `cortex-docs`): **468/468** — 346 positive evaluations, 106
  negative evaluations matched by specification error code, 16 positive syntax tests; reading
  recorded through the built entry, `test_w3c_jsonld.py` (12 tests) pins the evidence file; W3C
  RDF 1.1 decoding 993/993 and export round-trip 2,452/2,484 unchanged.
- Gates: `coverage:gate` 412 files on four dimensions (29 exempt, 0 ratcheted); export census
  1,361 known orphans in 34 groups (no new orphans); `install-smoke` 7 packages / 1,344 files /
  5,657 KiB (`cortex-io` 204 files, 465 KiB); `manual:check` 11 pages / 110 examples; `docs:crosscheck`
  82/83 (1 skipped); `test:tools` 4,703 passed / 50 skipped / 331 subtests; `pnpm check` exit 0.
- Not yet: RDFa, OWL Functional, OWL/XML, SKOS, SPARQL results, SHACL, RIF/SWRL, R2RML, Common
  Logic/KIF, Topic Maps XTM, RuleML, BioPAX and OBO Graphs input decoders; DSN, Wiki, CodeGraph and
  plan-trace decoders; upload-to-export conversion beyond re-reading the uploaded source and
  table-to-graph lifting; server authentication and multi-tenant isolation; the LLM proposer path
  and generative answers.

## 12. Status after round 189

- Packages: `cortex-io` — 73 gated source files, 631 tests (524 ingestion / 107 export) in 49 test
  files, per-file coverage ≥95 on all four dimensions, the new `src/ingestion/text/xml.ts`,
  `adapters/structured/sparql-results.ts`, `srx.ts`, `srj.ts`, `sparql-csv.ts` and `sparql-tsv.ts`
  at 100/100/100/100; 41 new tests in five files (`srx` 8, `srj` 8, `sparql-csv` 7, `sparql-tsv` 9,
  `sparql-results` 9); the four adapters registered after `jsonld` and exported from
  `src/ingestion/index.ts`. `cortex-playground` — 245 tests (21 more) in 21 test files, the new
  `src/studio.ts` and `src/node/multipart.ts` at 100/100/100/100, the three new server routes
  (`GET /studio`, multipart `POST /upload`, multipart `POST /convert`) 100×4; whole tree 11,544
  tests in 609 files across seven packages.
- W3C SPARQL results reading (`tools/w3c-sparql-results-suite.py`, committed as
  `evidence/w3c-sparql-results-suite.json` in `cortex-docs`): **527/527** — 465 `srx`, 55 `srj`,
  4 `sparql-csv`, 3 `sparql-tsv`; rdflib 7.6 agrees on 472/472 documents of the 523 it can parse
  (51 skipped: RDF 1.2 triple terms), 0 diverged; `test_w3c_sparql_results.py` (12 tests) pins the
  evidence. W3C RDF 1.1 993/993, W3C JSON-LD 468/468 and the export round trip 2,452/2,484 are
  unchanged.
- Gates: `coverage:gate` 420 files on four dimensions (29 exempt, 0 ratcheted); export census
  3,166 exports / 1,804 with caller / 1,362 orphans in 34 groups (three new orphans — `XmlText`,
  `STUDIO_CSP`, `StudioPageOptions` — recorded with reasons); `entry-guard` budgets 682 KiB
  (`src/index.ts`) and 554 KiB (`src/ingestion/index.ts`); `install-smoke` 7 packages / 1,368
  files / 5,698 KiB (`cortex-io` 222 files, 494 KiB); `manual:check` 11 pages / 110 examples;
  `docs:crosscheck` 82/83 (1 skipped, 409 documents); `test:tools` 4,716 passed / 50 skipped /
  331 subtests; `pnpm check` exit 0.
- Not yet: RDFa, OWL Functional, OWL/XML, SKOS, SHACL, RIF/SWRL, R2RML, Common Logic/KIF, Topic
  Maps XTM, RuleML, BioPAX and OBO Graphs input decoders; DSN, Wiki, CodeGraph and plan-trace
  decoders; upload-to-export conversion beyond re-reading the uploaded source and table-to-graph
  lifting; server authentication and multi-tenant isolation; the LLM proposer path and generative
  answers.


## 12. Status after round 190

- Packages: `cortex-io` — 79 source files, 688 tests (581 ingestion / 107 export) in 54 test files,
  per-file coverage ≥95 on all four dimensions (package mean 99.91/99.64/100.00/99.92), the new
  `src/ingestion/rdfa/{types,context,curie,evaluate,literal}.ts` and
  `src/ingestion/adapters/structured/rdfa.ts` at 100/100/100/100; 56 new tests in five files
  (`rdfa-context` 2, `rdfa-curie` 10, `rdfa-evaluate` 27, `rdfa-literal` 8, `rdfa` 9);
  `rdfaAdapter` registered after `jsonld` and exported from `src/ingestion/index.ts`.
  `cortex-playground` — 248 tests (3 more) in 21 test files, `GET /api/formats` and the studio
  input-formats list covered in `server.test.ts`, `studio.test.ts` and `studio-server.test.ts`;
  whole tree 11,604 tests in 614 files across seven packages.
- W3C RDFa 1.1 suite reading (`tools/rdfa-suite.py`, committed as `evidence/rdfa-suite.json` in
  `cortex-docs`): **1,117/1,119** — `rdfa1.1` 903/905, `rdfa1.1-lite` 187/187, `rdfa1.1-role`
  27/27; 1,111 direct graph isomorphisms plus 6 ASK fallbacks for six suite defects; 1,157 in-scope
  instances, 388 optional RDFa 1.0/processor-graph/vocabulary-expansion instances excluded by name
  and 38 query-param variants excluded from the graph comparison; 2 `knownLimitations`
  (`html5-invalid/0295`, `xhtml5-invalid/0295`) follow html5lib tree construction. `test_rdfa_suite.py`
  (11 tests) pins the evidence; W3C RDF 1.1 993/993, JSON-LD 468/468 and SPARQL results 527/527 are
  unchanged.
- Security follow-up: GitHub code scanning raised `js/polynomial-redos` #53 and `js/redos` #54 on
  `looksLikeSrx`'s repeated comment group in `srx.ts`, and `js/polynomial-redos` #55 on
  `isXhtml1`'s doctype regexp in `rdfa.ts`; the SRX prolog is now walked by a linear `prologEnd`
  scan (optional declaration, then comments; unclosed returns -1) with a `charAt` word-boundary
  test, and the XHTML+RDFa 1.1 doctype is found by a linear `hasXhtml1Doctype` scan over
  `<!DOCTYPE ...>` declarations (`srx.test.ts` 9 tests, `rdfa.test.ts` 9 tests, both files still
  100/100/100/100).
- Gates: `coverage:gate` 426 files on four dimensions (29 exempt, 0 ratcheted); export census 3,202
  exports / 1,840 with caller / 1,362 orphans in 34 groups (detectHost recorded, XmlText gains a
  caller); `entry-guard` budgets 743 KiB (`src/index.ts`) and 614 KiB (`src/ingestion/index.ts`);
  `install-smoke` 7 packages / 1,386 files / 5,742 KiB (`cortex-io` 240 files, 537 KiB);
  `manual:check` 11 pages / 110 examples; `docs:crosscheck` 82/83 (1 skipped, 409 documents);
  `test:tools` 4,728 passed / 50 skipped / 331 subtests; `pnpm check` exit 0.
- Not yet: OWL Functional Syntax, OWL/XML, SKOS, SHACL, RIF/SWRL, R2RML, Common Logic/KIF, Topic
  Maps XTM, RuleML, BioPAX, OBO Graphs JSON/YAML input, OKF and DSN/Wiki/CodeGraph/plan-trace input
  decoders; server authentication and multi-tenant isolation; table-to-graph lifting and batch
  conversion; the LLM proposer path and generative answers.

## 12. Status after round 191

- Packages: `cortex-io` — 84 source files, 753 tests (646 ingestion / 107 export) in 58 test files,
  per-file coverage ≥95 on all four dimensions (package mean 99.92/99.68/100.00/99.93), the new
  `src/ingestion/owl/{types,rdf,functional,owlxml}.ts` and
  `src/ingestion/adapters/structured/owl.ts` at 100/100/100/100; 65 new tests in four files
  (`owl-functional` 17, `owl-rdf` 15, `owl-xml` 20, `owl-adapter` 13); `owlFunctionalAdapter` and
  `owlXmlAdapter` registered after `rdfxml` and exported from `src/ingestion/index.ts`.
  `cortex-playground` — 248 tests in 21 test files, `/api/formats` and `/studio` assertions
  extended to 27 formats (`owl-functional`, `owl-xml`); whole tree 11,669 tests in 618 files across
  seven packages.
- W3C OWL 2 suite reading (`tools/owl2-suite.py`, committed as `evidence/owl2-suite.json` in
  `cortex-docs`): **103/103** Functional-Style literals decoded (83 premise, 18 conclusion, 2
  nonconclusion; 0 refused) and **70/77** RDF/XML counterparts isomorphic — premise 55/60,
  conclusion 14/15, nonconclusion 1/2 — with 7 named `KNOWN_SUITE_DEFECTS` and 0 failed; the 26
  cases without an RDF/XML counterpart are parsed only. OWL API serialisation artifacts are
  normalised on both sides (`rdf:type rdf:List` dropped; `owl:distinctMembers` rewritten to
  `owl:members`). `test_owl2_suite.py` (9 tests) pins the evidence; W3C RDF 1.1 993/993, JSON-LD
  468/468, SPARQL results 527/527 and RDFa 1,117/1,119 are unchanged.
- Analysis: `docs/DESIGN-CODEGRAPH-AND-AGENT-TRACES.md` (English) and
  `cortex-docs/docs/ANALYSIS-CODEGRAPH-AND-AGENT-TRACES.md` (Chinese) define what CodeGraph
  (static structural code graph: entities, relations, call sites, resolution confidence, revisions)
  and agent behaviour traces (OTel GenAI `invoke_agent`/`chat`/`execute_tool`/`retrieval` span
  trees, metadata-only by default) mean, why the memory layer needs them, their vendor-neutral
  envelopes v1 (`codegraph` / `agent-trace`), and why they come after suite-backed syntax formats.
- Gates: `coverage:gate` 431 files on four dimensions (29 exempt, 0 ratcheted); export census 3,228
  exports / 1,867 with caller / 1,361 orphans in 34 groups (`XmlText` gains a caller, baseline
  rebuilt); `entry-guard` budgets 867 KiB (`src/index.ts`) and 737 KiB (`src/ingestion/index.ts`);
  `install-smoke` 7 packages / 1,401 files / 5,804 KiB (`cortex-io` 255 files, 599 KiB);
  `manual:check` 11 pages / 110 examples; `docs:crosscheck` 82/83 (1 skipped, 409 documents);
  `test:tools` 4,738 passed / 50 skipped / 331 subtests; `pnpm check` exit 0.
- Not yet: SKOS, SHACL, RIF/SWRL, R2RML, Common Logic/KIF, Topic Maps XTM, RuleML, BioPAX, OBO
  Graphs JSON/YAML input, OKF and DSN/Wiki/CodeGraph/plan-trace input decoders (14 of the 24
  template families remain); server authentication and multi-tenant isolation; table-to-graph
  lifting and batch conversion; the LLM proposer path and generative answers.

## 12. Status after round 192

- Packages: `cortex-io` — 89 source files, 794 tests (687 ingestion / 107 export) in 61 test files,
  per-file coverage ≥95 on all four dimensions (package mean 99.93/99.71/100.00/99.94), the five new
  modules (`derived/{support,codegraph,trace}.ts`, `adapters/structured/{codegraph,agent-trace}.ts`)
  at 100/100/100/100; 41 new tests in three files (`derived-support` 4, `codegraph` 16,
  `agent-trace` 21); `codegraphAdapter` and `agentTraceAdapter` registered after `owl-xml` as the
  28th and 29th built-in formats and exported from `src/ingestion/index.ts`; the three derived
  readers stay module-private where only tests named them (`parseTrace` is the public entry).
  `cortex-playground` — 248 tests in 21 test files, `/api/formats` and `/studio` assertions extended
  to 29 formats (`codegraph` with `qualified-names`, `agent-trace` with `stable-row-id`); whole tree
  11,710 tests in 621 files across seven packages.
- Derived-input read-back (`tools/derived-inputs-suite.py`, committed as
  `evidence/derived-inputs.json` in `cortex-docs`): **3 fixtures, 29 chunks, 0 refusals, 0
  span-contract violations, isomorphic** — `codegraph-sample.json` (7 nodes, 12 edges, 19 anchored
  source objects, provenance `@colbymchenry/codegraph@1.6.7`, repo `cortex-codegraph-fixture`,
  revision `8dd6a80`; detected at 0.93 over `trig` 0.90), `agent-trace-sample.otlp.json` (4 spans,
  4 rows + 1 header, duration 1.04 ms, 2 content attributes omitted, provenance
  `cortex-agent-demo` / `cortex-demo-agent@1.0.0`; detected at 0.93) and
  `agent-trace-sample.jsonl` (4 rows, no header; detected at 0.96 over `trig` 0.90 and `jsonl`
  0.70); OTLP and JSONL span labels are identical. `test_derived_inputs.py` (17 tests) pins the
  helpers and the reading; no official conformance suite exists for either format, so third-party
  fixtures plus structural read-back replace one. W3C RDF 1.1 993/993, JSON-LD 468/468, SPARQL
  results 527/527, RDFa 1,117/1,119 and OWL 2 103/103 (70/77) are unchanged.
- Gates: `coverage:gate` 436 files on four dimensions (29 exempt, 0 ratcheted); export census 3,244
  exports / 1,883 with caller / 1,361 orphans in 34 groups (baseline rebuilt, no new orphans); `entry-guard` budgets
  867 KiB (`src/index.ts`) and 737 KiB (`src/ingestion/index.ts`); `install-smoke` 7 packages /
  1,416 files / 5,843 KiB (`cortex-io` 270 files, 639 KiB); `manual:check` 11 pages / 110 examples;
  `test:tools` 4,757 passed / 50 skipped / 331 subtests; `pnpm check` pending after documentation
  sync.
- Not yet: OBO Graphs JSON/YAML input, SKOS, SHACL, RIF/SWRL, R2RML, Common Logic/KIF, Topic Maps
  XTM, RuleML, BioPAX, OKF, DSN and Wiki input decoders (12 of the 24 template families remain);
  an explicit content opt-in for trace bodies (metadata-only is the implemented default); exporters
  besides the `@colbymchenry/codegraph` SQLite helper and OTel OTLP/JSONL; server authentication and
  multi-tenant isolation; table-to-graph lifting, batch conversion and the LLM proposer path.

## 13. Status after round 193

- Packages: `cortex-io` — 95 source files, 829 tests (722 ingestion / 107 export) in 64 test files,
  per-file coverage ≥95 on all four dimensions (package mean 99.92/99.71/100.00/99.93), the six new
  modules (`ingestion/rdf/{turtle,skos,shacl,vocabulary}.ts`,
  `ingestion/adapters/structured/{skos,shacl}.ts`) at 100/100/100/100; 35 new tests in three files
  (`skos` 16, `shacl` 14, `vocabulary` 5); `shaclAdapter` and `skosAdapter` registered after
  `agentTraceAdapter` as the 30th and 31st built-in formats and exported from
  `src/ingestion/index.ts`; the token types, `TurtleRead`, `ShaclKind`, `ShaclParam`,
  `SkosVocabulary` and `vocabularyPrefixes` stay module-private (no new orphans in the census).
  `cortex-playground` — 248 tests in 21 test files, `/api/formats` and `/studio` assertions extended
  to 31 formats (`shacl` and `skos` with `span-addressable` + `streaming`); whole tree 11,745 tests in
  624 files across seven packages.
- SKOS and SHACL read-back (`tools/skos-shacl-suite.py`, committed as `evidence/skos-shacl.json` in
  `cortex-docs`): SKOS 8 Skosmos vocabularies — 336 concepts, 10 schemes, 5 collections, 351 chunks,
  0 refusals, 0 span-contract violations, read-back True, statement match 100% (yso 14,087/14,087),
  detected 8/8 at 0.96 over `turtle` 0.95; SHACL W3C `data-shapes` core 121/121 parsed (99 with
  shapes, 22 empty, 355 chunks, 0 refusals, 0 violations, 0 missed, 0 empty-after-detection, rdflib
  176/176 shapes, 328 values, 0 mismatches) and the 1.2 core 187/197 parsed (10 RDF 1.2 files
  unparsed, 164 with shapes, 23 empty, 524 chunks, 0 refusals, 0 violations, 0 missed,
  0 empty-after-detection, rdflib 301/301 shapes, 553 values, 0 mismatches).
  `test_skos_shacl_suite.py` (15 tests) pins the reading and the helpers.
- Gates: export census 3,269 exports / 1,908 with caller / 1,361 orphans in 34 groups (no new
  orphans); `entry-guard` budgets 976 KiB (`src/index.ts`) and 847 KiB
  (`src/ingestion/index.ts`) against measured 925,965 B / 804,034 B; `install-smoke` 7 packages /
  1,434 files / 5,883 KiB (`cortex-io` 288 files, 679 KiB); `manual:check` 11 pages / 110 examples;
  `docs:crosscheck` 82/83 (1 skipped, 411 documents); `test:tools` 4,773 passed / 50 skipped / 331
  subtests; `guard:shacl` recorded readings hold for core and core12; `coverage:gate` 442 files on four
  dimensions (29 exempt, 0 ratcheted); `pnpm check` exit 0.
- Not yet: OBO Graphs JSON/YAML input, RIF/SWRL, R2RML, Common Logic/KIF, Topic Maps XTM, RuleML,
  BioPAX, OKF, DSN and Wiki input decoders (10 of the 24 template families remain); dedicated SKOS
  concept-tree and SHACL shape visualisation in the portal; trace-body opt-in; server
  authentication and multi-tenant isolation; table-to-graph lifting, batch conversion and the LLM
  proposer path.

## 14. Status after round 194

- Packages: `cortex-io` — 98 source files, 864 tests (757 ingestion / 107 export) in 66 test files,
  per-file coverage ≥95 on all four dimensions (package mean 99.93/99.73/100.00/99.94), the three
  new modules (`text/yaml.ts`, `derived/obographs.ts`, `adapters/structured/obo-graphs.ts`) at
  100/100/100/100; 35 new tests in two files (`yaml` 15, `obographs` 20); `oboGraphsAdapter`
  registered after `oboAdapter` as the 32nd built-in format and exported from
  `src/ingestion/index.ts`; the exporter fix writes the edge subject key `sub` in `obo.ts` (was
  `subj`), with `documents.test.ts` and `tools/__tests__/test_export_interop.py` updated to assert
  the official key. `cortex-playground` — 286 tests in 25 test files (38 new tests in four new files
  `vocabulary`, `shapes`, `vocabulary-view`, `shapes-view` plus the extended studio and route
  suites), `/api/formats` and the studio format list at 32; every playground source file stays at
  100/100/100/100. Whole tree 11,818 tests in 630 files across seven packages (+73 tests, +6 files).
- OBO Graphs read-back (`tools/obographs-suite.py`, committed as `evidence/obographs.json` in
  `cortex-docs`): 7 official geneontology/obographs pairs (14 files) decode with 3,076 chunks
  (`abox` 47, `basic` 15, `equivNodeSetTest` 25, `logicalDefinitionTest` 15, `nucleus` 64,
  `obsoletion_example` 11, `ro` 1,361), 0 refusals, 0 span-contract violations, labels equal to
  the independent projection (3,076/3,076, 1,538 anchored JSON objects parse back to their source
  objects), 7/7 pairs label-equal, 14/14 detected as `obo-graphs` at 0.94 (JSON runners-up `trig`
  0.90, YAML none); exporter `edgesUseSubKey=true`, `edgesHaveNoSubjKey=true`, `yamlMatchesJson=true`,
  round trip 6 chunks / 0 refusals / matching labels; `test_obographs_suite.py` (11 tests) pins the
  reading and the helpers; the 44 MB `hp.json`/`hp.yaml` pair was validated out of tree and is not
  committed.
- Gates: export census 3,303 exports / 1,933 with caller / 1,370 orphans in 34 groups (baseline
  rebuilt; `JsonMember` and `UploadRefusal` retired by their new callers, 11 new orphans recorded
  with reasons); `entry-guard` budgets 1,011 KiB (`src/index.ts`) and 883 KiB
  (`src/ingestion/index.ts`) against measured 959,808 B (98 files) / 837,879 B (77 files);
  `install-smoke` 7 packages / 1,458 files / 5,926 KiB (`cortex-io` 297 files, 702 KiB;
  `cortex-playground` 87 files, 174 KiB); `coverage:gate` 450 files on four dimensions (29 exempt,
  0 ratcheted); `manual:check` 11 pages / 111 examples; `docs:crosscheck` 82/83 (1 skipped, 411
  documents); `test:tools` 4,785 passed / 50 skipped / 331 subtests; `guard:shacl` recorded readings
  hold for core and core12; `pnpm check` pending after documentation sync.
- Not yet: RIF/SWRL, R2RML, Common Logic/KIF, Topic Maps XTM, RuleML, BioPAX, OKF, DSN and Wiki
  input decoders (9 of the 24 template families remain); interactive concept-tree and SHACL
  validation report views in the portal; trace-body opt-in; server authentication and multi-tenant
  isolation; table-to-graph lifting, batch conversion and the LLM proposer path.

## 15. Status after round 195

- Packages: `cortex-io` — 100 source files, 892 tests (785 ingestion / 107 export) in 67 test
  files, per-file coverage ≥95 on all four dimensions (package mean 99.93/99.74/100.00/99.94), the
  new modules (`text/okf.ts`, `adapters/text/okf.ts`) and the extended `text/yaml.ts` at
  100/100/100/100; 27 new tests in two files (`okf.test.ts` 22, `yaml.test.ts` 20); `okfAdapter`
  registered after `skosAdapter` as the 33rd built-in format and exported from
  `src/ingestion/index.ts`; `yaml.ts` now parses single-line flow collections and folds plain
  scalars across deeper-indented continuation lines (empty lines skipped, folded to one space).
  `cortex-playground` — 308 tests in 27 test files (22 new tests in two new files `okf`,
  `okf-view` plus the extended studio and route suites), `/api/formats` and the studio format list
  at 33; every playground source file stays at 100/100/100/100. Whole tree 11,868 tests in 633
  files across seven packages (+50 tests, +3 files).
- OKF read-back (`tools/okf-suite.py`, committed as `evidence/okf.json` in `cortex-docs`): 86
  official OKF v0.3 bundle documents (4 bundles plus the reference bundle; 59 concepts, 27
  `index.md`/`log.md` files; sha256 86/86) decode with 316 chunks (59 concept, 68 source, 189
  section), 0 concept refusals, 0 span-contract violations, 59/59 isomorphic label sets against an
  independent PyYAML projection, 59/59 detected as `okf` at 0.97 by content and 0.98 by `.okf.md`
  name, 27/27 non-concept files still claimed by `markdown` and never by `okf`, 0 synthetic
  `okf` claims; exporter `exportKnowledge(..., 'okf')` produces 4 files (2 concept documents,
  index, log) with equal labels on round trip, 0 refusals, index carrying `okfVersion` and no
  `type`, log without frontmatter, both read back as `markdown`; `test_okf_suite.py` (15 tests)
  pins the reading and the helpers.
- Gates: export census 3,327 exports / 1,949 with caller / 1,378 orphans in 34 groups (baseline
  rebuilt; `OkfOutcome`, `OkfTrustTier`, `OkfVerificationRecord`, `linkTargetsOf`, `readOkfBytes`,
  `trustTierOf`, `OkfProjection`, `OkfVerifiedEvent`, `okfOf` recorded with reasons,
  `YamlSyntaxError` retired; the ingestion record type carries the `Record` suffix so it does not
  share the census identity of the export model's `OkfVerification`); `entry-guard` budgets 1,049 KiB (`src/index.ts`) and 921 KiB
  (`src/ingestion/index.ts`) against measured 996,519 B (100 files) / 874,590 B (79 files);
  `install-smoke` 7 packages / 1,470 files / 5,969 KiB (`cortex-io` 303 files, 729 KiB;
  `cortex-playground` 93 files, 191 KiB); `coverage:gate` 454 files on four dimensions (29 exempt,
  0 ratcheted); `manual:check` 11 pages / 111 examples; `docs:crosscheck` 82/83 (1 skipped, 411
  documents); `test:tools` 4,801 passed / 50 skipped / 331 subtests; `guard:shacl` recorded
  readings hold for core and core12; `pnpm check` exit 0 end to end.
- Not yet: RIF/SWRL, R2RML, Common Logic/KIF, Topic Maps XTM, RuleML, BioPAX, DSN and Wiki input
  decoders (8 of the 24 template families remain); interactive concept-tree and SHACL validation
  report views in the portal; trace-body opt-in; server authentication and multi-tenant isolation;
  table-to-graph lifting, batch conversion and the LLM proposer path.

## 16. Status after round 196

- Packages: `cortex-io` — 102 source files, 902 tests (795 ingestion / 107 export) in 68 test
  files, per-file coverage ≥95 on all four dimensions (package mean 99.93/99.71/100.00/99.94), the
  new modules (`rdf/r2rml.ts` 99.4/97.43/100/100, `adapters/structured/r2rml.ts` 100/100/100/100)
  and `rdf/turtle.ts` (now returning its effective base IRI) at 100/100/100/100; 10 new tests in
  `r2rml.test.ts`; `r2rmlAdapter` registered after `skosAdapter` as the 34th built-in format and
  exported from `src/ingestion/index.ts`; `isAbsoluteIri` and `resolveIriReference` exported from
  the ingestion barrel. `cortex-playground` — 332 tests in 29 test files (24 new tests in two new
  files `r2rml`, `r2rml-view` plus the extended studio and route suites), `/api/formats` and the
  studio format list at 34; `r2rml-view.ts` at 100/100/100/100 and `r2rml.ts` at 99.14/97.22/100/100
  (unreachable defensive branches after the lift blockers fire), every other file at 100/100/100/100.
  Whole tree 11,902 tests in 636 files across seven packages (+34 tests, +3 files).
- R2RML read-back (`tools/r2rml-suite.py`, committed as `evidence/r2rml.json` in `cortex-docs`):
  189 W3C RDB2RDF R2RML test-case files (26 databases, 63 mapping documents, 50 expected outputs,
  26 manifests, 24 direct-mapping graphs; sha256 189/189) decode 57 well-formed mapping documents
  with 69 triple maps, 139 predicate-object maps, 69 chunks, 0 span-contract violations and 57/57
  label sets equal to an independent rdflib projection; the 6 structurally invalid negative
  mappings are refused by name (7 refusals) and the 7 document-level negatives decode as documents;
  63/63 detected as `r2rml` at 0.96 by content and 0.97 by `.r2rml.ttl` name, 0 r2rml claims among
  the 50 non-mapping files and 5 synthetic probes; the portal materialiser matches 4 of 50 official
  cases exactly (46 skipped: 43 databases with non-character columns, 2 `sqlQuery` maps, 1 graph
  map, 1 blank-node term map); `test_r2rml_suite.py` (13 tests) pins the helpers and the reading.
- Gates: export census 3,360 exports / 1,972 with caller / 1,388 orphans in 34 groups (baseline
  rebuilt; `R2rmlMapping` and the nine portal R2RML surface names recorded with reasons);
  `entry-guard` budgets 1,074 KiB (`src/index.ts`) and 946 KiB (`src/ingestion/index.ts`) against
  measured 1,018,980 B (102 files) / 897,051 B (81 files); `install-smoke` 7 packages / 1,482
  files / 6,007 KiB (`cortex-io` 309 files, 744 KiB; `cortex-playground` 99 files, 214 KiB);
  `coverage:gate` 458 files on four dimensions (29 exempt, 0 ratcheted); `manual:check` 11 pages /
  111 examples; `docs:crosscheck` 82/83 (1 skipped, 411 documents); `test:tools` 4,815 passed / 50 skipped / 331 subtests;
  `guard:shacl` recorded readings hold for core and core12; `pnpm check` exit 0.
- Not yet: RIF/SWRL, Common Logic/KIF, Topic Maps XTM, RuleML, BioPAX, DSN and Wiki input decoders
  (7 of the 24 template families remain); interactive concept-tree and SHACL validation report
  views in the portal; trace-body opt-in; server authentication and multi-tenant isolation; full
  table-to-graph lifting (only the character-column R2RML subset without `sqlQuery`, graph maps,
  referencing objects or blank-node maps), batch conversion and the LLM proposer path.

## 17. Status after round 197

- Packages: `cortex-io` — 104 source files, 937 tests in 69 test files (package mean
  99.93/99.72/100.00/99.94), the new modules (`rules/rif.ts`, `adapters/text/rif.ts`) at
  100/100/100/100; 33 new tests in `rif.test.ts` plus the built-in format count in `okf.test.ts`
  and the shared-XML cases in `xml.test.ts`; `rifAdapter` registered after `okfAdapter` as the
  35th built-in format and exported from `src/ingestion/index.ts` with the reader (`readRif`,
  `startsRifPresentation`, `startsRifXml`). `cortex-playground` — 354 tests in 31 test files
  (+22 tests, +2 files: `rif.test.ts` 10 tests, `rif-view.test.ts` 8 tests, studio and route
  suites 4), `/api/formats` and the studio format list at 35; `rif.ts` and `rif-view.ts` at
  100/100/100/100, package mean 99.92/99.79/100.00/100.00. Whole tree 11,959 tests in 639 files
  across seven packages (+57 tests, +3 files).
- RIF read-back (`tools/rif-suite.py`, committed as `evidence/rif.json` in `cortex-docs`): 245
  W3C RIF Core v1.22 suite files (80 XML, 80 Presentation Syntax, 85 other; sha256 245/245). XML
  decodes 77 documents (11 import-only, 33 bare roots) with 77/77 sentence sets equal to the
  oracle and 3 negatives refused by name; Presentation reads 47 documents and 33 bare fragments: 54 files
  decode directly, 21 bare fragments are mended inside an enclosing `Document(Group(...))` and
  all 21 equal the oracle, 2 are refused for an undeclared prefix, and the same 3 negatives
  are refused in both syntaxes. The decoded corpus holds 30 rules, 48 facts and 20 quantified sentences, 0 span
  violations, 0 directive mismatches, 2 upstream XML quirk files recorded by name and 0 other
  mismatches; detection: 127 by content (124 documents, 3 fragments), 160 by name hint, 160 by
  `.rifxml`, 160 by format hint, 0 non-RIF claims among 85 other files, 0 synthetic claims, 2/2
  positive probes (commented Presentation, bare XML formula root) detected at 0.96, 29 refusals;
  `test_rif_suite.py` (17 tests) pins the helpers, the option matrix and the reading.
- Portal: `GET`/`POST /rif` delegates to `src/rif.ts` (`readRif`, pure `rifOf`) and renders
  `src/rif-view.ts` plus the portal page: summary metrics, prefix table, base IRI, imports,
  Rules and Facts cards whose formula text prints the portable RIF form, refusal list and the
  no-sentence state; `POST /api/rif?name=` answers the JSON reading and refuses a blank name
  with 400. Unsafe documents (`free variable ?x`) are refused, not rendered.
- Gates: export census 3,389 exports / 1,989 with caller / 1,400 orphans in 34 groups (baseline
  rebuilt; `RifTerm`, `RifFormula`, `RifPair`, `RifPrefix`, `RifImport`, `RifQuantifier`,
  `RifSyntax`, `RifPairView`, `RifRuleView`, `RifFactView`, `RifProjection` and `rifOf` recorded
  with reasons; `XSD_NS` and `RDF_NS` made module-private); `entry-guard` budgets 1,129 KiB
  (`src/index.ts`) and 1,001 KiB (`src/ingestion/index.ts`) against measured 1,071,688 B (104
  files) / 949,759 B (83 files); `install-smoke` 7 packages / 1,494 files / 6,063 KiB
  (`cortex-io` 315 files, 781 KiB; `cortex-playground` 105 files, 232 KiB); `coverage:gate` 462
  files on four dimensions (29 exempt, 0 ratcheted); `manual:check` 11 pages / 111 examples;
  `docs:crosscheck` 82/83 (1 skipped, 411 documents); `test:tools` 4,833 passed / 50 skipped /
  331 subtests; `guard:shacl` recorded readings hold for core and core12; `pnpm check` exit 0.
- Not yet: SWRL, Common Logic/KIF, Topic Maps XTM, RuleML, BioPAX, DSN and Wiki input decoders
  (the RIF/SWRL family is half done: RIF Core landed, SWRL did not); RIF rule execution, import
  resolution and entailment (the reader records imports without fetching them), RIF-BLD/PRD/FLD;
  interactive concept-tree and SHACL validation report views in the portal; trace-body opt-in;
  server authentication and multi-tenant isolation; batch conversion and the LLM proposer path.

## 18. Status after round 198

- Packages: `cortex-io` — 106 source files, 971 tests in 70 test files (package mean
  99.93/99.74/100.00/99.94), the new modules (`rules/swrl.ts`, `adapters/structured/swrl.ts`) at
  100/100/100/100; 34 new tests in `swrl.test.ts` plus the built-in format count in `okf.test.ts`
  and `rif.test.ts`; `swrlAdapter` registered after `rifAdapter` as the 36th built-in format and
  exported from `src/ingestion/index.ts` with the reader (`readSwrl`, `startsSwrlXml`,
  `looksLikeSwrlRdf`, `startsSwrlPresentation`). `cortex-playground` — 375 tests in 33 test files
  (+21 tests, +2 files: `swrl.test.ts` 10, `swrl-view.test.ts` 7, studio and route suites 4),
  `/api/formats` and the studio format list at 36; `swrl.ts` and `swrl-view.ts` at
  100/100/100/100, package mean 99.93/99.81/100.00/100.00. Whole tree 12,014 tests in 642 files
  across seven packages (+55 tests, +3 files).
- SWRL read-back (`tools/swrl-suite.py`, committed as `evidence/swrl.json` in `cortex-docs`): 32
  fixture files (9 official submission files, 20 constructed cases, 3 probes; sha256 32/32). 21
  files decode to 25 rules with 94 atoms (class 23, range 1, object 45, data 15, same 3, different
  3, builtin 4), 151 variables, 3 individuals and 10 literals, 0 span violations, 21/21 equal to an
  independent ElementTree oracle, 3/3 syntax groups equal, 1/1 presentation expectation, 9/9 named
  rules, 12 refusals by name (three upstream examples included: `example5.1-4.swrlx` unsupported
  class description, `example5.1-5.swrlx` unsafe variable, `example6.1-3.owl` unsupported class
  description), 2 document failures; detection: 31 name hints, 31 content, 31 claimed by `swrl`,
  0 non-SWRL claims among 80 probes, 2/2 positive probes, 0 mismatches. `test_swrl_suite.py` (13
  tests) pins the helpers, option matrix and reading.
- Portal: `GET`/`POST /swrl` delegates to `src/swrl.ts` (`readSwrl`, pure `swrlOf`) and renders
  `src/swrl-view.ts` plus the portal page: summary panel, one card per rule with name, variables,
  head and body atoms in portable text, refusal list and the no-rule state; `POST /api/swrl?name=`
  answers the JSON reading and refuses a blank name with 400. Refused documents are refused, not
  rendered.
- Gates: export census 3,418 exports / 2,007 with caller / 1,411 orphans in 34 groups (baseline
  rebuilt; `SwrlVar`, `SwrlInd`, `SwrlLit`, `SwrlObject`, `SwrlAtom`, `SwrlRead`, `SwrlSyntax`,
  `SwrlVarView`, `SwrlIndView`, `SwrlProjection` and `swrlOf` recorded with reasons);
  `entry-guard` budgets 1,175 KiB (`src/index.ts`) and 1,046 KiB (`src/ingestion/index.ts`)
  against measured 1,114,331 B (106 files) / 992,402 B (85 files); `coverage:gate` 466 files on
  four dimensions (29 exempt, 0 ratcheted); `manual:check` 11 pages / 111 examples;
  `docs:crosscheck` 82/83 (1 skipped, 411 documents); `guard:shacl` recorded readings hold for core
  and core12; `pnpm check` exit 0.
- Not yet: Common Logic (CLIF)/KIF, Topic Maps XTM, RuleML, BioPAX, DSN and Wiki input decoders;
  SWRL rule execution and DL-safe reasoning, OWL class-description expressions in SWRL atoms and
  SWRL-FOL; RIF rule execution and import resolution; interactive concept-tree and SHACL validation
  report views in the portal; trace-body opt-in; server authentication and multi-tenant isolation;
  batch conversion and the LLM proposer path.

## 19. Status after round 199

- Packages: `cortex-io` — 108 source files, 1,004 tests in 71 test files (package mean
  99.93/99.75/100.00/99.95), the new modules (`topicmaps/xtm.ts`, `adapters/structured/xtm.ts`) at
  100/100/100/100; 33 new tests in `xtm.test.ts` plus the built-in format count in `okf.test.ts`,
  `rif.test.ts` and `swrl.test.ts`; `xtmAdapter` registered after `swrlAdapter` as the 37th
  built-in format and exported from `src/ingestion/index.ts` with the reader (`readXtm`,
  `looksLikeXtm`). `cortex-playground` — 395 tests in 35 test files (+20 tests, +2 files:
  `xtm.test.ts` 9, `xtm-view.test.ts` 7, studio and route suites 4), `/api/formats` and the studio
  format list at 37; `xtm.ts`, `xtm-view.ts`, `portal.ts`, `studio.ts` and `node/server.ts` at
  100/100/100/100, package mean 99.93/99.82/100.00/100.00. Whole tree 12,067 tests in 645 files
  across seven packages (+53 tests, +3 files).
- XTM read-back (`tools/xtm-suite.py`, committed as `evidence/xtm.json` in `cortex-docs`): 176
  fixture files (161 valid, 13 invalid, 2 probes), 176/176 SHA-256 matched. The 161 valid
  documents decode to 146 topics and 46 associations (57 names, 24 variants, 25 occurrences, 74
  roles, 36 subject identifiers, 11 subject locators, 32 item identities, 13 merge maps), 0
  span/id/order/label violations, 161/161 equal to an independent ElementTree oracle, the 13
  invalid documents refused by name (13/13), 161/161 detected by content and 149 by name hint (12
  extensionless `.sub` documents), 161/161 claimed by `xtm`, 0 non-XTM claims among 82 probes.
  `test_xtm_suite.py` (8 tests) pins the helpers, the oracle and the reading.
- Portal: `GET`/`POST /xtm` delegates to `src/xtm.ts` (`readXtm`, pure `xtmOf`) and renders
  `src/xtm-view.ts` plus the portal page: summary panel, one card per topic with names, variants,
  occurrences, identities, types and one card per association with roles as `types → player`,
  refusal list and the empty states; `POST /api/xtm?name=` answers the JSON reading and refuses a
  blank name with 400. Refused documents are refused, not rendered.
- Gates: export census 3,447 exports / 2,025 with caller / 1,422 orphans in 34 groups (baseline
  rebuilt; `XtmName`, `XtmOccurrence`, `XtmRef`, `XtmRefKind`, `XtmRole`, `XtmVariant`,
  `XtmVersion`, `XtmProjection`, `XtmRefKindView`, `XtmVersionView` and `xtmOf` recorded with
  reasons); `entry-guard` budgets 1,216 KiB (`src/index.ts`), 1,087 KiB (`src/ingestion/index.ts`)
  and 329 KiB (`cortex-playground/src/index.ts`) against measured 1,153,786 B (108 files) /
  1,031,857 B (87 files) / 312,479 B (32 files); `coverage:gate` 470 files on four dimensions (29
  exempt, 0 ratcheted); `manual:check` 11 pages / 111 examples / 3 contract tables (93/93);
  `docs:crosscheck` 82/83 (1 skipped, 411 documents); `test:tools` 4,856 passed / 50 skipped /
  331 subtests; `install-smoke` 7 packages / 1,518 files / 6,145 KiB (`cortex-io` 327 files /
  838 KiB, `cortex-playground` 117 files / 256 KiB); `pnpm check` exit 0.
- Not yet: Common Logic (CLIF)/KIF, RuleML, BioPAX, DSN and Wiki input decoders; full TMDM merge
  and XTM 1.0 for `xtm`; SWRL rule execution and DL-safe reasoning; RIF rule execution and import
  resolution; interactive concept-tree and SHACL validation report views in the portal; trace-body
  opt-in; server authentication and multi-tenant isolation; batch conversion and the LLM proposer
  path.

## 20. Status after round 200

- Packages: `cortex-io` — 110 source files, 1,030 tests in 72 test files (package mean
  99.93/99.75/100.00/99.95), the new modules (`clauses/common-logic.ts`,
  `adapters/structured/clif.ts`) at 100/100/100/100; 26 new tests in `clif.test.ts` plus the
  built-in format count in `okf.test.ts`, `rif.test.ts`, `swrl.test.ts` and `xtm.test.ts`;
  `clifAdapter` registered after `xtmAdapter` as the 38th built-in format and exported from
  `src/ingestion/index.ts` with the reader (`readClif`, `looksLikeClif`). `cortex-playground` —
  415 tests in 37 test files (+20 tests, +2 files: `clif.test.ts` 8, `clif-view.test.ts` 8, studio
  and route suites 4), `/api/formats` and the studio format list at 38; `clif.ts`, `clif-view.ts`,
  `portal.ts`, `studio.ts` and `node/server.ts` at 100/100/100/100, package mean
  99.94/99.83/100.00/100.00. Whole tree 12,113 tests in 648 files across seven packages (+46 tests,
  +3 files).
- Common Logic read-back (`tools/clif-suite.py`, committed as `evidence/clif.json` in
  `cortex-docs`): 136 fixture files (132 decoded from COLORE plus 2 cases, 2 invalid documents, 2
  probes), 136/136 SHA-256 matched. The 132 decoded documents carry 496 sentences (1 module, 228
  imports, 1,256 variables, 1,255 bindings of which 10 typed; 1,475 atom, 219 equality, 293 not,
  418 and, 46 or, 275 implies, 85 iff, 362 forall and 298 exists formulas; 2,942 variable, 1,651
  name, 72 string, 11 integer and 180 application terms), 0 span/id/order/label violations,
  132/132 equal to an independent Python S-expression/formula oracle, 8 sentence refusals across
  4 partial documents (6/6 expected refusal files matched, the accepted sentences retained), the 2
  invalid documents refused by name, 132/132 detected by name and content with `clif` winning every
  tie, and 0 non-CLIF claims among 80 probes. `test_clif_suite.py` (11 tests) pins the helpers, the
  oracle and the reading.
- Portal: `GET`/`POST /clif` delegates to `src/clif.ts` (`readClif`, pure `clifOf`) and renders
  `src/clif-view.ts` plus the portal page: summary panel, text/module cards, sentence cards with
  S-expression formulas, refusal list and empty states; `POST /api/clif?name=` answers the JSON
  reading and refuses a blank name with 400.
- Acceptance matrix: two surface rows added — `F1` reads 38 distinct built-in input formats from the
  built registry and `U1` reads 11 portal GET pages answering 200 from the built repository, both
  computed at check time (not hand-typed). Matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 1,432 orphans in 34 groups (baseline rebuilt with the `Clif*` types, the
  portal projection/component names and the route recorded); `entry-guard` holds the round-199
  budgets against 1,184,963 B / 110 files (`cortex-io/src/index.ts`), 1,063,034 B / 89 files
  (`ingestion/index.ts`) and 335,680 B / 34 files (`cortex-playground/src/index.ts`);
  `coverage:gate` passes; `docs:crosscheck` 84/85 (1 skipped, 411 documents); `test:tools` 4,868 passed / 50 skipped / 331 subtests and `pnpm check` exit 0.
- Not yet: RuleML, BioPAX, DSN and Wiki input decoders; portal interactive concept-tree and SHACL
  validation report views; server authentication and multi-tenant isolation; batch conversion and
  the LLM proposer path; a theorem prover or import resolution for Common Logic.

## 21. Status after round 201

- Packages: `cortex-io` — 112 source files, 1,046 tests in 73 test files (package mean
  99.93/99.75/100.00/99.95), the new modules (`rdf/biopax.ts`, `adapters/structured/biopax.ts`) at
  100/100/100/100; 16 new tests in `biopax.test.ts` plus the built-in format count advanced from 38
  to 39 in `okf.test.ts`, `rif.test.ts`, `swrl.test.ts`, `xtm.test.ts` and `clif.test.ts`;
  `biopaxAdapter` registered after `clifAdapter` as the 39th built-in format and exported from the
  package barrel with `readBiopax`, `biopaxLevelOf`, `looksLikeBiopaxXml`, `looksLikeBiopaxTurtle`,
  the Level constants and the model types; `cortex-playground` — 434 tests in 39 test files (package
  mean 99.94/99.83/100.00/100.00), new modules `biopax.ts` and `biopax-view.ts` at
  100/100/100/100; 19 new tests across `biopax.test.ts` (8), `biopax-view.test.ts` (7) and the
  studio/route suites (4); `/api/formats` and the studio format list at 39; `biopax.ts`,
  `biopax-view.ts`, `portal.ts`, `studio.ts`, `node/server.ts` and `index.ts` export the new
  surface.
- BioPAX read-back (`tools/biopax-suite.py`, committed as `evidence/biopax.json` in `cortex-docs`):
  36 fixture files (26 `.owl` from `BioPAX/validator` at commit `9c4dae68`, 2 Turtle paths, 8
  probes), 36/36 sha256 matched; 28 valid documents decode to **1,387 entities** (1,379 validator,
  8 Turtle; 1,190 Level 2 and 197 Level 3 across 3 Level 2 files; 1,387 class assignments, 3,154
  property labels; largest file 1,133 entities) with 0 refusals and 0 span/id/order/label
  violations, 28/28 `rdflib` oracle-equal, 28/28 content-detected, 28/28 file-name winners and
  hinted, and 0 of 108 non-BioPAX probes claimed. `tools/__tests__/test_biopax_suite.py` (8 tests)
  pins the helpers, the oracle and the reading.
- Portal: `GET`/`POST /biopax` delegates to `src/biopax.ts` (`readBiopax`, pure `biopaxOf`) and
  renders `src/biopax-view.ts` plus the portal page: summary panel, one card per entity with IRI,
  classes, level and property rows, refusal list and empty states; `POST /api/biopax?name=` answers
  the JSON reading and refuses a blank name with 400; the studio navigation links to `/biopax`.
- Acceptance matrix: `F1` threshold advanced to 39 distinct built-in input formats and `U1` to 12
  portal GET pages; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 1,440 orphans in 34 groups (baseline rebuilt with the `Biopax*` types, the
  projection/component names and the route recorded); `entry-guard` holds `cortex-io/src/index.ts`
  at 112 files / 1,206,924 B and `ingestion/index.ts` at 91 files / 1,084,995 B, and rebudgets the
  playground root entry to 367 KiB after its 36 files / 348,366 B reading; `install-smoke` 7
  packages 1,542 files / 6,210 KiB; `coverage:gate` passes; `docs:crosscheck` and `pnpm check` are
  the closing gates.
- Not yet: RuleML, DSN and Wiki input decoders (21 of the 24 template families are complete);
  portal interactive concept-tree and SHACL validation report views; server authentication and
  multi-tenant isolation; batch conversion and the LLM proposer path; a pathway graph view or
  semantic validator for BioPAX.

## 22. Status after round 202

- Packages: `cortex-io` — 114 source files, 1,069 tests in 74 test files (package mean
  99.94/99.76/100.00/99.95), the new modules (`rules/ruleml.ts`, `adapters/structured/ruleml.ts`)
  at 100/100/100/100; 23 new tests in `ruleml.test.ts` plus the built-in format count advanced from
  39 to 40 in the adapters that assert the registry size; `rulemlAdapter` registered after
  `biopaxAdapter` as the 40th built-in format and exported from the package barrel with
  `readRuleml`, `looksLikeRuleml`, `RULEML_NS`, `RULEML_LEGACY_NS` and the model types;
  `cortex-playground` — 454 tests in 41 test files (package mean 99.94/99.85/100.00/100.00), new
  modules `ruleml.ts` and `ruleml-view.ts` at 100/100/100/100; 20 new tests across `ruleml.test.ts`
  (9), `ruleml-view.test.ts` (7) and the studio/route suites (4); `/api/formats` and the studio
  format list at 40; `ruleml.ts`, `ruleml-view.ts`, `portal.ts`, `studio.ts`, `node/server.ts` and
  `index.ts` export the new surface.
- RuleML read-back (`tools/ruleml-suite.py`, committed as `evidence/ruleml.json` in
  `cortex-docs`): 14 fixture files (8 examples from `RuleML/deliberation-ruleml` 1.03 at commit
  `aba0edff`, 2 constructed documents and 4 probes), 14/14 sha256 matched; 10 valid documents decode
  to **14 blocks and 41 formulas** (46 variables, 10 formula kinds) with 7 named refusals and 0
  span/id/order/label violations, 10/10 `ElementTree` oracle-equal, 10/10 content-detected, 10/10
  file-name winners and hinted, and 0 of 104 non-RuleML probes claimed.
  `tools/__tests__/test_ruleml_suite.py` (8 tests) pins the helpers, the oracle and the reading.
- Portal: `GET`/`POST /ruleml` delegates to `src/ruleml.ts` (`readRuleml`, pure `rulemlOf`) and
  renders `src/ruleml-view.ts` plus the portal page: summary panel, one card per formula with its
  kind, performative, context, variables and S-expression text, refusal list and empty states;
  `POST /api/ruleml?name=` answers the JSON reading and refuses a blank name with 400; the studio
  navigation links to `/ruleml`.
- Acceptance matrix: `F1` threshold advanced to 40 distinct built-in input formats and `U1` to 13
  portal GET pages; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 1,466 orphans in 34 groups (baseline rebuilt with the `Ruleml*` types, the
  projection/component names and the route recorded); `entry-guard` holds `cortex-io/src/index.ts`
  at 114 files / 1,237,437 B and `ingestion/index.ts` at 93 files / 1,115,508 B against 1,176 KiB,
  and rebudgets the playground root entry to 396 KiB after its 38 files / 376,437 B reading;
  `install-smoke` 7 packages 1,554 files / 6,246 KiB; `coverage:gate` passes 482 files on four
  dimensions; `docs:crosscheck` and `pnpm check` are the closing gates.

## 23. Status after round 203

- Packages: `cortex-io` — 118 source files, 1,108 tests in 76 test files (package mean
  99.94/99.77/100.00/99.95), the four new modules (`text/wikitext.ts`, `adapters/text/wikitext.ts`,
  `text/dsn.ts`, `adapters/text/dsn.ts`) at 100/100/100/100; 39 new tests across `wikitext.test.ts`
  and `dsn.test.ts` plus the built-in format count advanced from 40 to 42 in the adapters that
  assert the registry size; `wikitextAdapter` and `dsnAdapter` registered after `rulemlAdapter` as
  the 41st and 42nd built-in formats and exported from the package barrel with `readWikitext`,
  `looksLikeWikitext`, `readDsn`, `looksLikeDsn` and the model types; `cortex-playground` — 492
  tests in 45 test files (package mean 99.95/99.86/100.00/100.00), new modules `wikitext.ts`,
  `wikitext-view.ts`, `dsn.ts` and `dsn-view.ts` at 100/100/100/100; 38 new tests across the four
  new suites and the studio/route suites; `/api/formats` and the studio format list at 42;
  `wikitext.ts`, `wikitext-view.ts`, `dsn.ts`, `dsn-view.ts`, `portal.ts`, `studio.ts`,
  `node/server.ts` and `index.ts` export the new surface.
- Wikitext read-back (`tools/wikitext-suite.py`, committed as `evidence/wikitext.json` in
  `cortex-docs`): 38 fixture files (16 inputs from the MediaWiki `parserTests.txt` at tag `1.43.0`,
  commit `8216997f`, 13 constructed documents and 9 probes), 38/38 sha256 matched; 29 valid
  documents decode to **40 sections, 22 links, 11 templates, 7 tables, 16 list items and 8 named
  refusals** with 0 span/id/order/label violations, 29/29 oracle-equal, 8/29 content-detected,
  29/29 file-name winners and hinted, and 0 of 109 non-wikitext probes claimed.
  `tools/__tests__/test_wikitext_suite.py` (11 tests) pins the helpers, the oracle and the reading.
- DSN read-back (`tools/dsn-suite.py`, committed as `evidence/dsn.json` in `cortex-docs`): 26
  fixture files (16 constructed descriptors and 10 probes), 26/26 sha256 matched; 16 valid
  descriptors decode to **3 sections, 53 parameters and 5 withheld secrets** with 0 secret leaks,
  16/16 oracle-equal, 12/16 content-detected, 16/16 file-name winners and hinted, and 0 of 110
  non-DSN probes claimed. `tools/__tests__/test_dsn_suite.py` (11 tests) pins the helpers, the
  oracle and the reading.
- Portal: `GET`/`POST /wikitext` and `GET`/`POST /dsn` delegate to `src/wikitext.ts` / `src/dsn.ts`
  and render `src/wikitext-view.ts` / `src/dsn-view.ts` plus the portal pages (summary panel, one
  card per section/parameter, refusal list and empty states); `POST /api/wikitext?name=` and
  `POST /api/dsn?name=` answer the JSON readings and refuse a blank name with 400; a DSN secret is
  shown as `present (withheld)` and omitted from the JSON; the studio navigation links to
  `/wikitext` and `/dsn`.
- Acceptance matrix: `F1` threshold advanced to 42 distinct built-in input formats (24 of 24
  template families) and `U1` to 15 portal GET pages; matrix 49 rows: 43 pass / 3 aim / 2 accept /
  1 unrun.
- Gates: export census 1,477 orphans in 34 groups (baseline rebuilt with the six `cortex-io` and
  five `cortex-playground` new names recorded); `entry-guard` holds `cortex-io/src/index.ts` at
  118 files / 1,288,135 B against 1,356 KiB and `ingestion/index.ts` at 97 files / 1,166,206 B
  against 1,176 KiB, and rebudgets the playground root entry to 433 KiB after its 42 files /
  411,255 B reading; `install-smoke` 7 packages 1,578 files / 6,303 KiB; `coverage:gate` passes on
  four dimensions; `docs:crosscheck` and `pnpm check` are the closing gates.

## 24. Status after round 204

- Packages: `cortex-playground` — 542 tests in 52 test files (package mean
  99.96/99.87/100.00/100.00), the six new modules (`svg.ts`, `vocabulary-svg.ts`, `xtm-svg.ts`,
  `validation.ts`, `validation-view.ts`, `validation-svg.ts`) all at 100/100/100/100; 50 new tests
  across `svg.test.ts`, `vocabulary-svg.test.ts`, `xtm-svg.test.ts`, `validation.test.ts`,
  `validation-view.test.ts`, `validation-svg.test.ts` and `validation-routes.test.ts`, plus the
  vocabulary and XTM view suites extended for the figure and caption; `svg.ts`,
  `vocabulary-svg.ts`, `xtm-svg.ts`, `validation.ts`, `validation-view.ts` and
  `validation-svg.ts` exported from the package barrel; `cortex-io` unchanged at 118 source files
  and 1,108 tests in 76 test files; repository total 12,318 tests in 667 test files.
- Three server-side SVG drawings: the SKOS concept tree on the vocabulary page (`MAX_TREE_CONCEPTS
  = 48`, root detection fixed so a child whose label sorts before its parent's is never a root),
  the XTM topic map on the topic-map page (`MAX_MAP_TOPICS = 24`, `MAX_MAP_ASSOCIATIONS = 24`, a
  literal 24-slot unit-circle table instead of `Math.cos`), and the SHACL report on the new
  validation page (`MAX_REPORT_RESULTS = 20`); all three share `svg.ts` (`numberText`, `fitText`,
  `localName`, `svgDocument`), the W3C WAI `role="img"` + `aria-labelledby` frame, and the
  no-script, no-event-handler, no-`href` safety rule.
- SHACL validation: `src/validation.ts` decodes both uploads through the seven-adapter
  `RDF_REGISTRY` only, folds them with `toExportInput`, and returns the kernel's
  `readShapesGraph` / `validateShapes` report verbatim with `termText` display strings, sorted
  `focusCensus` and the `ignored` predicate list; `GET`/`POST /validate` and `POST /api/validate`
  are wired with named 400s for a non-multipart body, a missing filename, a duplicate part and a
  missing part; the studio navigation links to `/validate`.
- Acceptance matrix: `U1` threshold advanced to 16 portal GET pages (all 16 answer 200);
  `F1` stays 42 built-in input formats (24 of 24 template families); matrix 49 rows: 43 pass /
  3 aim / 2 accept / 1 unrun.
- Gates: export census 1,488 orphans in 34 groups (twelve new playground names recorded:
  `MAX_MAP_ASSOCIATIONS`, `MAX_MAP_TOPICS`, `MAX_REPORT_RESULTS`, `MAX_TREE_CONCEPTS`,
  `SvgDocumentOptions`, `ValidationInput`, `ValidationReportView`, `ValidationUpload`,
  `VocabularyTreeView`, `XtmMapView`, `termText`, `validationOf`); `entry-guard` holds the
  playground root entry at 48 files / 462,678 B against 487 KiB (rebudgeted from 433 KiB by the
  1.08 rule); `coverage:gate` passes on four dimensions; `docs:crosscheck` and `pnpm check` are
  the closing gates.

## 25. Status after round 205

- Packages: `cortex-playground` — 573 tests in 56 test files (package mean 99.96/99.88/100.00/100.00
  over its 54 gated files), new modules `chunks.ts` and `node/auth.ts` at 100/100/100/100; 31 new tests across
  `chunks.test.ts` (9), `chunks-view.test.ts` (7), `chunks-routes.test.ts` (6) and `auth.test.ts`
  (9); `chunks.*` exported from the root barrel, `authorizePortal`/`portalChallenge`/
  `assertPortalBinding`/`PortalAuth`/`PortalCredential`/`DEFAULT_PORTAL_REALM` from `./node`;
  `cortex-io` unchanged at 118 source files and 1,108 tests in 76 test files; repository total
  12,349 tests in 671 test files.
- Universal chunk inspector: one server-rendered page for all 42 built-in formats showing each
  chunk's id, kind, span, code-point-shortened text preview and sorted label/cell pairs, capped at
  200 drawn rows with the count of the rest stated; `GET`/`POST /chunks` and `POST /api/chunks?name=`
  wired; studio navigation links to `/chunks`.
- Portal authentication: an optional HTTP Basic gate on every route with constant-time digest
  comparison, a `WWW-Authenticate` challenge, and a start-up refusal to bind a non-loopback host
  without `auth`; the loopback default stays open.
- Acceptance matrix: `U1` threshold advanced to 17 portal GET pages (all 17 answer 200); `F1` stays
  42 built-in input formats; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,621 exports / 2,129 with a caller / 1,492 orphans in 34 groups (four new
  playground names recorded: `ChunksAccepted`, `ChunksRefused`, `DEFAULT_PORTAL_REALM`,
  `PortalCredential`); `entry-guard` holds the playground root entry at 49 files / 473,625 B
  against 487 KiB and the `./node` entry at 54 files / 515,080 B; `install-smoke` 7 packages 1,596
  files / 6,351 KiB (playground 165 files / 360 KiB); `coverage:gate` passes on four dimensions
  (498 files); `docs:crosscheck` and `pnpm check` are the closing gates.

## 26. Status after round 206

- Packages: `cortex-playground` — 599 tests in 61 test files (package mean
  99.95/99.87/100.00/100.00), new modules `tenant.ts`, `batch.ts` and `node/limits.ts` and the
  changed `node/auth.ts`, `node/server.ts`, `portal.ts`, `studio.ts`, `upload.ts`, `chunks.ts`,
  `transfer.ts`, `validation.ts` all at 100/100/100/100; 26 new tests across `tenant.test.ts` (4),
  `batch.test.ts` (4), `batch-view.test.ts` (4), `batch-routes.test.ts` (4), `limits.test.ts` (5),
  `auth.test.ts` (+4) and `validation-routes.test.ts` (+1), plus fixtures carrying the new
  `tenant` field in `chunks-view.test.ts`, `chunks.test.ts`, `upload.test.ts`,
  `validation.test.ts`, `validation-svg.test.ts` and `validation-view.test.ts`; `cortex-io`
  unchanged at 118 source files and 1,108 tests in 76 test files.
- Scoped credentials and tenant marking: `PortalCredential` carries optional `scopes` and
  `tenant`, `authenticatePortal` resolves `{ user, tenant, scopes }`, a missing scope answers 403,
  and `portalTenant` threads the credential's tenant through every reader into `SourceRef.tenant`;
  accepted readings carry the resolved `tenant`.
- Batch uploads: `readBatch`/`batchComponent`/`renderBatchPage`/`renderBatchFormPage`, `GET`/`POST
  /batch` and `POST /api/batch` with four named 400s and `MAX_BATCH_FILES = 12`.
- Rate limits: `createRateLimiter` fixed-window limiter, `PlaygroundServerOptions.limits`, 429
  with `Retry-After`, keyed by user or the anonymous bucket.
- Validation report download: `format=json` field on `POST /validate` answers the reading as
  `validation-report.json`; the form page shows an `Answer` select.
- Acceptance matrix: `U1` threshold advanced to 18 portal GET pages (all 18 answer 200); `F1`
  stays 42 built-in input formats; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,639 exports / 2,141 with a non-test caller / 1,498 orphans in 34 groups
  (six new playground names recorded: `DEFAULT_PORTAL_SCOPES`, `PORTAL_TENANT`, `PortalIdentity`,
  `RateLimitVerdict`, `RateLimiter`, and `authorizePortal` whose production caller moved to
  `authenticatePortal`); `entry-guard` holds the playground root entry at 51 files / 483,238 B
  against 487 KiB and the `./node` entry at 57 files / 534,470 B; `install-smoke` 7 packages 1,611
  files / 6,378 KiB (playground 180 files / 387 KiB); `coverage:gate` passes on four dimensions;
  `docs:crosscheck` and `pnpm check` are the closing gates.

## 27. Status after round 207

- Packages: `cortex-core` — 2,740 tests in 115 test files; new module
  `src/ontology/report-rdf.ts` (`reportQuads`, 100/100/100/100) and its test file
  `ontology-report-rdf.test.ts` (7 tests), plus the `reportQuads` export in
  `src/ontology/index.ts`. `cortex-playground` — 608 tests in 62 test files (package mean
  100.00/99.95/100.00/100.00 over 58 statement-bearing files; the only branch gap is
  `r2rml.ts` 140/144), new modules `src/node/tenant-file.ts` (`tenantFile`) and the extended
  `src/validation.ts` (`validationRun`, `validationReportOf`, `readValidationReport`,
  `VALIDATION_REPORT_FORMATS`), `src/node/store.ts` / `card-store.ts` (`forTenant`) and
  `src/node/server.ts` all at 100/100/100/100; new tests: `tenant-isolation.test.ts` (2),
  `validation.test.ts` (+4), `validation-routes.test.ts` (+1), `store.test.ts` (+1),
  `card-store.test.ts` (+1); `cortex-io` unchanged at 118 source files and 1,108 tests in 76
  test files.
- Kernel report serialiser: `reportQuads(report)` writes `sh:ValidationReport` and one
  `sh:ValidationResult` blank node per result with `sh:conforms` (`xsd:boolean`),
  `sh:conformanceDisallows`, `sh:focusNode`, `sh:resultPath` (all seven path forms via
  `tokenizePath`/`parsePathAt` and `rdf:List` for sequences), `sh:value`,
  `sh:resultSeverity`, `sh:sourceConstraintComponent`, `sh:sourceShape` (from the stored shape
  term key) and `sh:resultMessage` (`xsd:string`), canonically sorted; `focusCensus` is not
  written; an unparseable path or non-key source shape throws by name.
- Report download: `POST /validate` reads `format` — `json` keeps `validation-report.json`,
  `turtle` and `jsonld` export `reportQuads` through `exportKnowledge` as
  `validation-report.ttl` (`text/turtle`) / `validation-report.jsonld` (`application/ld+json`)
  with `Content-Disposition` and `x-cortex-export-format`, a refused upload answers 422; the
  form page's `Answer` select lists all four answers.
- Tenant-level storage isolation: `tenantFile(file, tenant)` maps a non-`portal` tenant to
  `${file}.${base64url(tenant)}.json`; `QueueStore.forTenant` and `CardStore.forTenant` open
  that file; the server resolves the tenant once per request, so cards and approval queues are
  per tenant and a cross-tenant decision answers 404 (`tenant-isolation.test.ts`).
- Acceptance matrix: `U1` stays 18 portal GET pages, `F1` stays 42 built-in input formats;
  matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,646 exports / 2,145 with a non-test caller / 1,501 orphans in 34
  groups (four new playground names recorded: `VALIDATION_REPORT_FORMATS`,
  `ValidationReportFormat`, `ValidationReportExport`, `validationReportOf`); `entry-guard` holds
  the playground root entry at 51 files / 488,079 B against 487 KiB and the `./node` entry at
  58 files / 542,305 B; `install-smoke` 7 packages 1,617 files / 6,393 KiB (playground 183 files
  / 394 KiB); `coverage:gate` passes on four dimensions (503 files gated, 29 exempt);
  `docs:crosscheck` and `pnpm check` are the closing gates.

## 28. Status after round 208

- Packages: `cortex-playground` — 630 tests in 64 test files; new module `src/graph-edit.ts`
  (`MAX_GRAPH_ROWS`, `graphEditOf`, `graphEditTextOf`, `readGraphEdit`, `graphEditComponent`) at
  100/100/100/100 and `src/node/server.ts` at 100/100/100/100; new tests
  `graph-edit.test.ts` (13) and `graph-edit-routes.test.ts` (9); `cortex-core` unchanged at 2,740
  tests in 115 files; `cortex-io` unchanged at 1,108 tests in 76 files.
- Stateless graph editor: `readGraphEdit` decodes an RDF upload through the seven-syntax registry,
  validates 1-based `remove` rows, parses N-Triples additions with `parseNTriples`, and reports
  the canonical diff (`before`, `after`, `unchanged`, `removed`, `added`, numbered `rows`) plus
  the N-Triples carrier `resultText`; `graphEditTextOf` applies an edit to the carrier posted back
  by the page. Routes `GET`/`POST /graph-edit` and `POST /api/graph-edit` (`{ edit }`), with
  `format=turtle` answering `graph-edit.ttl` (422 on a refused edit) and the studio navigation
  linking `/graph-edit`.
- Acceptance matrix: `U1` advanced to 19 portal GET pages (19/19 answer 200, `/graph-edit` added
  to `tools/portal-coverage.mjs`); `F1` stays 42 built-in input formats; matrix 49 rows: 43 pass /
  3 aim / 2 accept / 1 unrun.
- E0 correction: `cortex-docs/docs/ANALYSIS-E0-MR-RERANK-OFFLINE.md` now records that the naive
  deterministic counting/summing guard was already measured and refuted (`mr-plan-refuted.md`:
  COUNT -14, SUM -28), so the paid arm is withheld and the budget is not spent on a refuted
  direction; the residual MR failure is semantic enumeration, not arithmetic.
- Gates: export census 3,659 exports / 2,156 with a non-test caller / 1,503 orphans in 34 groups
  (`termText` retired because `graph-edit.ts` calls it; three new names recorded: `GraphEditInput`,
  `GraphEditUpload`, `graphEditOf`); `entry-guard` holds the playground root entry at 52 files /
  504,125 B against 531 KiB (re-based by the 1.08 rule) and the `./node` entry at 59 files /
  562,424 B; `install-smoke` 7 packages 1,620 files / 6,406 KiB (playground 186 files / 407 KiB); `coverage:gate` passes on four
  dimensions; `docs:crosscheck` and `pnpm check` are the closing gates.


## 29. Status after round 209

- Packages: `cortex-playground` — 659 tests in 67 test files; new module `src/proposal.ts`
  (`proposalOf`, `decideProposal`, `decideProposalBook`, `putProposal`, `proposalCard`,
  `proposalDigest`, `proposalId`, `serialiseProposalBook`, `parseProposalBook`,
  `proposalComponent`) at 100/100/100/100 and `src/node/proposal-store.ts` (`openProposalFile`)
  at 100/100/100/100; `src/node/server.ts` at 100/100/100/100 and `src/portal.ts` at
  99.44/99.09/98.81/99.38 (the only gaps are the unreachable component-refusal throws); new
  tests `proposal.test.ts` (15), `proposal-routes.test.ts` (11) and `proposal-store.test.ts` (3);
  `cortex-core` unchanged at 2,740 tests in 115 files; `cortex-io` unchanged at 1,108 tests in
  76 files.
- Host-injected proposer port and proposals: `LlmProposer` in the server options; `proposalOf`
  enforces the citation discipline (`bad-reply`, `uncited`, `unknown-citation`); `decideProposal`
  / `decideProposalBook` replay the same decision and refuse the opposite one; `proposalCard`
  names the card an approval writes; `proposalDigest` signs the queue ask; `parseProposalBook`
  checks the derived id. Routes `GET`/`POST /proposals`, `POST /proposals/<id>/decisions`,
  `GET`/`POST /api/proposals`, `POST /api/proposals/<id>/decisions`; the studio navigation links
  `/proposals`.
- Acceptance matrix: `U1` advanced to 20 portal GET pages (20/20 answer 200, `/proposals` added
  to `tools/portal-coverage.mjs` with a proposal store); `F1` stays 42 built-in input formats;
  matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,689 exports / 2,173 with a non-test caller / 1,516 orphans in 34 groups
  (fifteen new playground names recorded: the proposal module's vocabulary and pure transition);
  `entry-guard` holds the playground root entry at 53 files / 526,573 B against 531 KiB and the
  `./node` entry at 61 files / 597,578 B; `install-smoke` 7 packages 1,626 files / 6,428 KiB
  (playground 192 files / 429 KiB); `coverage:gate` passes on four dimensions; `docs:crosscheck`
  and `pnpm check` are the closing gates.

## 30. Status after round 210

- Packages: `cortex-playground` — 676 tests in 67 test files; `src/proposal.ts` at
  100/100/100/100, `src/node/server.ts`, `src/node/auth.ts` and `src/node/limits.ts` at
  100/100/100/100; `src/portal.ts` at 99.44/99.28/98.83/99.39 (the only gaps are the unreachable
  component-refusal throws); new tests: `proposal.test.ts` 15 → 24, `proposal-routes.test.ts`
  11 → 17, `auth.test.ts` +1 and `limits.test.ts` +1; `cortex-core` unchanged at 2,740 tests in
  115 files; `cortex-io` unchanged at 1,108 tests in 76 files.
- Review authority: `PortalScope` gains `decide`; the decision routes require it and the proposal
  page prints the decision form only for a credential that holds it.
- Approval with amendment: `Proposal.offered` (book version 2), `decideProposal(..., edit?)`,
  `ProposalAmendment` with `amendmentDigest`, `effectiveAnswer` / `effectiveCitations`, an
  `amended` card tag, the `amended` summary metric, and the prefilled `answer` / `citations`
  form fields plus the JSON twin; `parseProposalBook` validates the offered set and the
  amendment.
- Host-injected limiter port: `PlaygroundServerOptions.limiter` replaces the per-process limiter
  built from `limits`.
- Acceptance matrix: `U1` stays 20 portal GET pages, `F1` stays 42 built-in input formats;
  matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,694 exports / 2,176 with a non-test caller / 1,518 orphans in 34 groups
  (three new playground names recorded: `ProposalAmendment`, `ProposalEdit`, `amendmentDigest`);
  `entry-guard` holds the playground root entry at 53 files / 539,681 B against 531 KiB and the
  `./node` entry at 61 files / 613,994 B; `install-smoke` 7 packages 1,626 files / 6,440 KiB
  (playground 192 files / 441 KiB); `coverage:gate` passes on four dimensions;
  `docs:crosscheck` and `pnpm check` are the closing gates.

## 31. Status after round 211

- Packages: `cortex-playground` — 705 tests in 67 test files; `src/batch.ts`, `src/validation.ts`,
  `src/validation-view.ts`, `src/studio.ts` and `src/node/server.ts` at 100/100/100/100;
  `src/portal.ts` at 99.46/99.30/98.87/99.41 (the only gaps are the pre-existing unreachable
  component-refusal throws on the graph-edit and proposal pages); new tests: `batch.test.ts`
  +5, `batch-view.test.ts` +4, `batch-routes.test.ts` +4, `validation.test.ts` +6,
  `validation-view.test.ts` +6, `validation-routes.test.ts` +5; `cortex-core` unchanged at 2,740
  tests in 115 files; `cortex-io` unchanged at 1,108 tests in 76 files.
- Batch convert: `batchConvert` / `batchConvertComponent` in `src/batch.ts`,
  `renderBatchConvertPage` and `renderBatchConvertFormPage`, `GET`/`POST /batch-convert` and
  `POST /api/batch-convert`; `MAX_BATCH_FILES = 12` cap, per-file refusals, `input-kind` refusal
  for a table-to-graph request, 2,000-character artifact preview in the page.
- Batch validation: `readValidationBatch` / `validationBatchOf` and `runBatchValidation` with the
  shared `foldGraph` in `src/validation.ts`, `batchValidationComponent` in
  `src/validation-view.ts`, `renderBatchValidationPage` and `renderBatchValidationFormPage`,
  `GET`/`POST /batch-validate` and `POST /api/batch-validate`; shapes decoded once, per-file
  refusals, totals `conformed` / `refused` / `results`, sorted focus census per file.
- Acceptance matrix: `U1` advanced to 22 portal GET pages (22/22 answer 200, `/batch-convert`
  and `/batch-validate` added to `tools/portal-coverage.mjs`); `F1` stays 42 built-in input
  formats; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,707 exports / 2,190 with a non-test caller / 1,517 orphans in 34 groups
  (one new playground name recorded: `validationBatchOf`, the pure half `readValidationBatch`
  delegates to); `entry-guard` holds the playground root entry at 53 files / 562,384 B against
  592 KiB and the `./node` entry at 61 files / 642,234 B; `install-smoke` 7 packages 1,626 files
  / 6,455 KiB (playground 192 files / 456 KiB); `coverage:gate` passes on four dimensions;
  `docs:crosscheck` and `pnpm check` are the closing gates.

## 32. Status after round 212

- Packages: `cortex-playground` — 721 tests in 67 test files; `src/agui.ts`, `src/proposal.ts` and
  `src/node/server.ts` at 100/100/100/100; `src/portal.ts` at 99.46/99.31/98.87/99.41 (the only
  gaps are the pre-existing unreachable component-refusal throws on the graph-edit and proposal
  pages); new tests: `agui.test.ts` +3, `proposal.test.ts` +6, `proposal-routes.test.ts` +7;
  `cortex-core` unchanged at 2,740 tests in 115 files; `cortex-io` unchanged at 1,108 tests in 76
  files; whole repo 12,504 tests in 683 files.
- AG-UI amendment: `ResumeAmendment` (`answer?` / `citations?`) on the resolved `ResolvedResume`
  branch, optional `amendment` in `APPROVAL_RESPONSE_SCHEMA`, `readAmendment` shape refusals as
  `bad-amendment` (including a denial that carries one), and `resumeAmendment(entry)` to read the
  edit back.
- Proposal expiry: `Proposal.expiresAt`, `expired` problem, `PROPOSAL_BOOK_VERSION` 3,
  `withoutExpiry` replay comparison (a re-ask that only moves the expiry replays the first
  admission), `parseProposalBook` validation; `PlaygroundServerOptions.proposalTtlMs` stamps both
  the proposal and its approval ask, `decide` maps `expired` to 410, and the proposals page prints
  `Expires at …` / `— expired` and withholds the decision form once passed.
- Approval decision route: a proposal-bound entry (`threadId` is `proposal:<interruptId>`) with a
  proposal book and card store delegates to the proposal decision after `validateResume`
  (`resume refused: …`, 410 for expired) and echoes the recorded `amendment` in the resumed
  `STATE_SNAPSHOT`; an unbound approval carrying an amendment answers 409 and keeps the previous
  event bytes.
- Acceptance matrix: `U1` stays 22 portal GET pages (22/22 answer 200); `F1` stays 42 built-in
  input formats; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,709 exports / 2,193 with a non-test caller / 1,516 orphans in 34 groups
  (one new playground name recorded: `ResumeAmendment`, the payload shape of the optional
  `amendment` field); `entry-guard` holds the playground root entry at 53 files / 569,465 B
  against 592 KiB and the `./node` entry at 61 files / 652,820 B; `install-smoke` 7 packages
  1,626 files / 6,463 KiB (playground 192 files / 464 KiB); `coverage:gate` passes on 506 files
  over four dimensions (29 exempt, 0 ratcheted; playground 61 files 99.90/99.80/99.78/99.92);
  `docs:crosscheck` 84 of 85 markers (1 skipped, 412 documents) and `pnpm check` are the closing
  gates.

## 33. Status after round 213

- Packages: `cortex-playground` — 732 tests in 68 test files; `src/zip.ts`, `src/batch.ts`,
  `src/studio.ts` and `src/node/server.ts` at 100/100/100/100; `src/portal.ts` at
  99.46/99.31/98.87/99.41 (the only gaps are the pre-existing unreachable component-refusal
  throws on the graph-edit and proposal pages); new tests: `zip.test.ts` 4, `batch.test.ts` +3,
  `batch-routes.test.ts` +4, `batch-view.test.ts` +1 assertion; `cortex-core` unchanged at 2,740
  tests in 115 files; `cortex-io` unchanged at 1,108 tests in 76 files; whole repo 12,515 tests
  in 684 files.
- Batch archive: `zipStore` / `ArchiveEntry` in `src/zip.ts` (store-only, CRC-32, fixed DOS
  timestamp, UTF-8 flag, deterministic bytes, named limits); `batchConvertArchive` in
  `src/batch.ts` (converted files only, directory parts dropped, export extension, `-2`/`-3`
  collisions, throws when nothing converted); `archive=zip` (query or form) on `POST
  /batch-convert` and `POST /api/batch-convert` answers 200 `application/zip` with
  `batch-<format>.zip`, `content-length`, `x-cortex-export-format` and `x-cortex-export-variant`;
  any other value is 400 `archive must be "zip"`, an all-refused batch is 422; the studio form
  carries the checkbox.
- Competitor acceptance: `tools/competitor-acceptance.py` with `tools/competitor-oracle/`
  (`JenaOracle.java`, `RioOracle.java`, `RioResultsOracle.java`) and
  `tools/__tests__/test_competitor_acceptance.py` (9 cases, one live under
  `CORTEX_COMPETITOR_LIVE=1`); `cortex-io` agrees with the W3C RDF 1.1 suite on 993/993 cases;
  agreement against suite expectation — rdflib 887/993, Jena 960/993, RDF4J 960/993; SPARQL query
  results corpus — cortex-io 527/527, Jena 527/527, RDF4J 523/527, rdflib 507/527; SHACL Core 1.0
  98/98 for both pySHACL and Jena, 1.2 Jena 149/173 and pySHACL 127/157 (16 declined); evidence in
  `cortex-docs/evidence/competitor-acceptance.json`.
- Acceptance matrix: `U1` stays 22 portal GET pages (22/22 answer 200); `F1` stays 42 built-in
  input formats; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,712 exports / 2,196 with a non-test caller / 1,516 orphans in 34 groups
  (no new orphan; the baseline was rebuilt for the new totals and line shifts); `entry-guard`
  holds the playground root entry at 54 files / 576,558 B against 592 KiB and the `./node` entry
  at 62 files / 661,637 B; `install-smoke` 7 packages 1,629 files / 6,470 KiB (playground 195
  files / 471 KiB); `coverage:gate` passes on 507 files over four dimensions (29 exempt, 0
  ratcheted; playground 62 files 99.90/99.80/99.78/99.93); `docs:crosscheck` 84 of 85 markers
  (1 skipped, 412 documents) and `pnpm check` are the closing gates.

## 34. Status after round 214

- Packages: `cortex-playground` — 740 tests in 68 test files; `src/validation.ts`,
  `src/node/server.ts` and `src/studio.ts` at 100/100/100/100; `src/portal.ts` stays
  99.46/99.31/98.87/99.41; `cortex-core` 2,740 tests in 115 files; `cortex-io` 1,108 tests in 76
  files; whole repo 12,523 tests in 684 files.
- Batch validation merged report: `BatchValidationFile` keeps the kernel `report`;
  `mergedValidationReportOf(reading, format)` writes one `sh:ValidationReport` (`sh:conforms` only
  when every validated file conformed, per-file blank-node prefixes `f<i>-`, every result tagged
  `cortex:dataFile`, `{ ok: false, reason }` for a refused shapes graph or a batch with no
  validated file). `POST /batch-validate` reads `format` (`turtle`/`jsonld`/`json` download, empty
  renders the page, anything else 400 `format must be "json", "turtle" or "jsonld"`); the form
  carries a `format` select; 422 `batch validation report refused: …` when nothing can be written.
- Release candidate: `tools/release-candidate.mjs` (schema `cortex-release-candidate/1`) packs the
  seven packages, unpacks each tarball and records a canonical content digest (sorted `path` +
  `sha256` lines, the packed `package.json` key-sorted first), file count and unpacked byte size
  beside the release signal; evidence in `cortex-docs/evidence/release-candidate-0.1.0.json`;
  `tools/__tests__/test_release_candidate.py` 4 tests; `--self-test` 12 assertions. Finding: the
  `.tgz` bytes are not deterministic — `pnpm pack` writes the rewritten workspace-dependency keys
  of `cortex-memory` in varying order (1,257,593 vs 1,257,592 B in two consecutive packs of the
  same tree, the same 207 files) — hence the digest is over the unpacked content.
- Acceptance matrix: `U1` stays 22 portal GET pages (22/22 answer 200); `F1` stays 42 built-in
  input formats; matrix 49 rows: 43 pass / 3 aim / 2 accept / 1 unrun.
- Gates: export census 3,714 exports / 2,198 with a non-test caller / 1,516 orphans in 34 groups
  (+2/+2/+0, baseline rebuilt for the new totals and line shifts); `entry-guard` holds the
  playground root entry at 54 files / 582,658 B against 592 KiB and the `./node` entry at 62 files
  / 669,323 B; `install-smoke` 7 packages 1,629 files / 6,476 KiB (playground 195 files / 477
  KiB); `coverage:gate` passes on 507 files over four dimensions (29 exempt, 0 ratcheted;
  playground 62 files 99.90/99.80/99.78/99.93); `docs:crosscheck` 84 of 85 markers (1 skipped, 413
  documents) and `pnpm check` are the closing gates.


## 35. Status after round 215

- `cortex-playground`: 754 tests / 69 files; new `sparql-engine.ts` coverage 99.16/97.14/100/100,
  `providers.ts` 100×4. Workbench, `/api/sparql`, multi-turn `/api/ask`, default DeepSeek proposer
  from env and the batch ZIP archive are wired; the 0.1.0 release candidate evidence is re-emitted.
- Whole repository: 12,537 tests / 685 files; export census 3,729 exports / 2,213 with caller /
  1,516 orphaned in 34 groups; `entry-guard` root 589,072 B (≤ 592 KiB cap) and `./node` 697,964 B.
- `pnpm check` exits 0 across every gate. `query-port.ts` is a type-only module and is recorded in
  the coverage baseline as `nothing-to-execute` (30 exempt files), so the gate reads its 0/0 as a
  declaration rather than as 100% coverage. The capability ledger shrinks its boundary from 69 to
  68: `OpenAICompatibleLLM` now has a product caller in `cortex-playground`'s default provider, so
  the instrument-only record was removed and the boundary table regenerated.
- SHACL Core conformance is unchanged: W3C SHACL 1.0 98/98 full, SHACL 1.2 173/173 full.

## 36. Status after round 231

- `cortex-playground` gains the memory consolidation workbench: `src/consolidation.ts`
  (`consolidationOf`, `readConsolidation`, `ConsolidationMemoryRow`, `ConsolidationEdgeRow`,
  `ConsolidationReading`) validates a snapshot JSON field by field with 14 named refusal reasons
  (structure, then memory entries, then accesses; the detail carries the offending path), calls
  core's `consolidate()` once and reads the store and graph back. `src/consolidation-view.ts`
  (`consolidationComponent`) is the closed summary tree; `src/consolidation-svg.ts`
  (`consolidationDiagramOf`, `MAX_CONSOLIDATION_ROWS` = 16, `ConsolidationDiagramView`) draws the
  four-column before/after retrievability bars with clamped bar widths, an empty after bar and
  `forgotten` verdict for a forgotten memory, and a caption carrying the full counts and the cap.
  `renderConsolidatePage` / `renderConsolidateFormPage`, `GET`/`POST /consolidate` (`format=json`
  answers a `consolidate.json` attachment), `POST /api/consolidate?name=` and a studio link wire
  the page.
- `cortex-io` full-spectrum audit: `tools/io-spectrum-audit.py` classifies every built input
  format and every export format by the kind of acceptance evidence behind it (`w3c-suite`,
  `third-party-corpus`, `third-party-fixture`, `competitor-oracle`, `independent-interop`,
  `in-repo-tests`), validates that the referenced evidence and test files exist, and writes
  `cortex-docs/evidence/io-spectrum.json`: 42 inputs (32 with external evidence, 10 gaps) and 21
  exports (13 with external evidence, 8 gaps). `tools/__tests__/test_io_spectrum_audit.py` guards
  the committed numbers, the gap lists, the missing-source check and `--check` drift.
- Readings: `cortex-playground` 909 tests in 82 files; whole repository 13,006 tests in 716 files;
  `coverage:gate` 533 files over four dimensions (31 exempt, 0 ratcheted; playground 74 files
  99.84/99.57/99.65/99.88); export census 3,897 exports / 2,327 with a non-test caller / 1,570
  orphans in 36 groups (three new names recorded in `playground-surface`); `entry-guard` holds the
  playground root at 64 files / 710,196 B and the `./node` entry at 73 files / 831,345 B;
  `install-smoke` 8 packages 1,716 files / 6,807 KiB (playground 231 files / 598 KiB);
  `manual:check` 12 pages / 114 examples; `docs:crosscheck` 84 of 85 markers (415 documents);
  release-candidate evidence re-emitted and matching (8 packages, 31 gates, publishable;
  playground 231 files / 2,609,432 B / `a2f5ec7c25d4…`).
- SOTA position unchanged: `S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%,
  `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656. Round cost ¥0 (cumulative
  ¥1,090.109243).

## 37. Status after round 232

- `cortex-io` full-spectrum gaps closed: `tools/export-oracle.py` checks the eight export formats
  against independent readers (`evidence/export-acceptance.json` in `cortex-docs`) and
  `tools/__tests__/test_input_interop.py` supplies foreign-producer bytes for the ten input
  formats; `evidence/io-spectrum.json` now reads 42 inputs / 42 with an external basis and 21
  exports / 21 with an external basis, both gap lists empty.
- Export oracle: OWL API 5.5.0 parses the Functional-Style, OWL/XML and Manchester exports of the
  reference ontology and returns the same 21-axiom summary for all three; rdflib 7.6 finds the SKOS
  export isomorphic (15 triples); pySHACL 0.40.2 accepts a conforming graph and reports two named
  violations (`email`, `name`) on a violating one; Python `csv` reads the CSV export (5×3, CRLF);
  an independent unescaper reads the TSV escape sequences; and the OBO Graphs JSON passes the
  official Draft-4 schema (`tools/fixtures/obographs-schema/obographs-schema.json`, sha256
  `7a47a7fc…`). `tools/owlapi-oracle/OWLOracle.java` is the in-repo oracle, compiled against OWL
  API 5.5.0 and its 37-jar closure through `OWLAPI_LIBS`; `tools/__tests__/test_export_oracle.py`
  has 9 tests (7 always on, 2 live under `CORTEX_OWLAPI_LIVE=1`).
- Real defects found and fixed: (1) the Functional-Style and OWL/XML OWL writers used
  `DatatypeProperty` / `<DatatypeProperty>` instead of the OWL 2 keyword `DataProperty` /
  `<DataProperty>`; (2) OWL/XML filled annotation-property domains with `<Class>` instead of
  `<IRI>`; (3) the Manchester writer wrote `Annotations:` for predicates it never declared as
  `AnnotationProperty`, which OWL API rejects — all three syntaxes now declare used-but-undeclared
  annotation predicates; (4) the Markdown adapter ignored Setext headings, treated indented and
  closed ATX headings inconsistently and saw `#` inside fenced code as headings — ATX/Setext/fence
  rules follow CommonMark 0.31.2, measured on its 652-example corpus (645 agreed in round 232;
  round 233 replaced the line scanner with a container model and all 652 now agree — see section
  38); (5) the TSV adapter applied CSV quoting instead of TSV backslash escaping, corrupting
  quoted cells and not reversing the exporter's escapes — `DelimitedFormat.quoting` now selects the
  parser and `unescapeTsvField` reverses `\t`, `\n`, `\r`, `\\`.
- Gates: `tools` pytest 4,945 passed / 54 skipped / 331 subtests; `cortex-io` 1,120 tests in 77
  files (whole repository 13,009 tests in 716 files); `owl.ts`, `markdown.ts`, `delimited.ts` at
  100/100/100/100; `coverage:gate` 533 files over four dimensions (31 exempt, 0 ratcheted); export
  census unchanged at 3,897 exports / 2,327 with a non-test caller / 1,570 orphans in 36 groups;
  `entry-guard` holds the playground root at 64 files / 710,196 B and `./node` at 73 files /
  831,345 B; `bundle-guard` 0 increment; `install-smoke` 8 packages 1,716 files / 6,814 KiB
  (`cortex-io` 360 files / 949 KiB); `manual:check` 12 pages / 114 examples; release-candidate
  evidence re-emitted and matching (8 packages, 31 gates, publishable; `cortex-io` 360 files /
  4,049,607 B / `48d498dddd18…`).
- SOTA position unchanged: `S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%,
  `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656. Round cost ¥0 (cumulative
  ¥1,090.109243).

## 38. Status after round 233

- `cortex-io` Markdown now models container blocks: `packages/cortex-io/src/ingestion/adapters/text/markdown.ts`
  was rewritten around a cursor carrying a four-column tab stop and an explicit stack of block-quote
  and list-item containers, so the section builder knows which markers stay open, which lines are
  lazy continuations, and which indentation is still structural. On the CommonMark 0.31.2
  652-example corpus (`tools/fixtures/commonmark/spec.json`) every example now agrees — the
  mismatch list is empty, closing the seven headings inside block quotes or list items pinned in
  round 232.
- Markdown rules the container model encodes: a block-quote marker is `>` with an optional space
  or tab; a list item is `- + *` or one to nine digits plus `.` or `)` followed by a space, tab or
  end of line; one to four columns after the marker set the content indent and five or more make
  the item an indented code block; a tab is a four-column tab stop; paragraphs are interrupted by
  block quotes, thematic breaks, fences, ATX headings and list items that are non-empty (and, when
  ordered, start at 1), while an open sibling list item may continue with an empty item or any
  start number; a lazy continuation line never becomes a Setext underline, and four columns of
  indentation after any container are indented code rather than a Setext underline.
  `adapters.test.ts` has 26 tests (headings inside quotes and items, tabbed markers, nested
  containers, list and ordered-list interruption, fenced code inside items, four-column
  indentation), `markdown.ts` is at 100/100/100/100 and `test_input_interop.py` asserts the
  mismatch list is empty.
- `cortex-playground` gained a live dual-store page. `tools/playground-live.mjs --out FILE`
  bundles the built `openCardVault`/`syncCardVault`/`cardSyncTransport`/`webLockPort` surface and
  `openBrowserStorage` into one IIFE through esbuild 0.28.2, inlines it in a single `<script>`,
  pins it with a SHA-256 CSP (`default-src 'none'; style-src 'unsafe-inline';
  script-src 'sha256-…'; connect-src 'self'; base-uri 'none'; form-action 'none'`) and refuses a
  bundle that contains `</script`. The page opens the IndexedDB tier, keeps cards in a vault with
  `navigator.locks`, adds and forgets cards, and syncs with `POST /api/cards/sync`.
  `tools/playground-server.mjs --live FILE` serves that page at `GET /live` on the same origin as
  the card API, and `packages/cortex-playground/test/browser/live-probe.mjs` drives it in real
  Chromium across two launches on one profile: 7 checks pass (`tier` idb, add before sync stays
  local, sync reports applied cards, the card survives a restart, a server-written card arrives on
  the next sync, forgetting scrubs both stores after sync, both sides end equal), recording
  `test/browser/live-run.json` (7 checks, `persistsAcrossRestart: true`, `converged: true`; page
  151,097 B, script 143,919 B, SHA-256 `v+1gKgBIIIfhS6gH+r8mJUmRb76dwLCFcf2dpd/fDZs=`). CI runs
  the probe fresh and compares it with the committed reading.
- Gates: `tools` pytest 4,948 passed / 54 skipped / 331 subtests; `cortex-io` 1,123 tests in 77
  files (whole repository 13,012 tests in 716 files); `coverage:gate` 533 files over four
  dimensions (31 exempt, 0 ratcheted); export census 3,897 exports / 2,328 with a non-test caller
  / 1,569 orphans in 36 groups (`createPlaygroundHandler` left the ledger when
  `tools/playground-server.mjs` began importing it); `entry-guard` holds the playground root at 64
  files / 710,196 B and `./node` at 73 files / 831,345 B; `bundle-guard` 0 increment;
  `install-smoke` 8 packages 1,716 files / 6,820 KiB (`cortex-io` 360 files / 956 KiB);
  `manual:check` 12 pages / 114 examples; release-candidate evidence re-emitted and matching
  (8 packages, 31 gates, publishable; `cortex-io` 360 files / 4,076,654 B /
  `1c4ecc039bdd…`, `cortex-playground` 231 files / 2,611,128 B / `c163816f4c2a…`).
- SOTA position unchanged: `S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%,
  `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656. Round cost ¥0 (cumulative
  ¥1,090.109243).

## 39. Status after round 234

- The live dual-store page (`tools/playground-live.mjs`) gained an "Ask the memory" panel: a
  question form that runs the built `askKnowledge` over the live cards the IndexedDB vault holds,
  prints the answer sentence and lists the cited card ids. Tombstones are filtered out before the
  question is computed, so a forgotten card is neither read nor cited; the question answers from
  the converged view after Sync, which means a card written on the server answers the next
  question first once it has been merged.
- `packages/cortex-playground/test/browser/live-probe.mjs` now records 10 checks across the same
  two Chromium launches on one profile and one origin: the seven of round 233 plus
  (a) asking the page about the restarted local card answers `browser note alpha` with citations
  `['live-a']`, (b) after the server card arrives on sync, "which server note?" answers
  `server note beta` and cites `server-b` first (the local card still matches `note` and is the
  second citation), and (c) after the local card is forgotten and synced, "browser alpha" has
  outcome `no-match`, a null answer and no citations. The committed reading
  `test/browser/live-run.json` records 10 checks, 10 passed, `persistsAcrossRestart: true`,
  `converged: true`; page 154,123 B, script 146,407 B, SHA-256 `dxnH3wgJuh/hzLo+g4l5JwICyHndeDuMqNoz+NR2mKI=`.
  `test_playground_live.py` asserts the new controls (`ask-form`, `ask-question`, `ask`, `answer`,
  `citations`) and the "Ask the memory" heading beside the single pinned script.
- The outdated "no Q&A or ontology-reasoning view yet" sentence of §7.4 was corrected: the
  `POST /api/qa` route and the `qaComponent`/`reasonOntology` component families exist, the live
  page now answers in the browser, and what is still open is a portal route that serves a question
  form over uploaded passages and a portal route for the reasoning component.

## 40. Status after round 235

- The portal now serves the two page routes the library and the JSON API already backed.
  `GET /qa` is the no-script question form (`question`, `passages`, optional text `file`) and
  `POST /qa` answers with `renderQaPage(askKnowledge(question, passages))`: a pasted line starting
  with `id: ` (letters, digits, dash, underscore) names its passage, other non-blank pasted lines
  are numbered `pasted-N` by line position and non-blank file lines are numbered `file-N`; pasted
  passages come before file passages, a blank question is a 400 naming the field and an empty
  passage source is the page's `no-passages` outcome. `GET /reasoning` is the no-script ontology
  reasoning form (JSON `document` box, optional JSON `file`) and `POST /reasoning` answers with
  `renderReasoningPage(reasonOntology(document))`; pasted text wins over the file, and malformed
  JSON or a document the reasoner rejects is a 400 naming the problem. The studio navigation links
  both pages, and an empty file input (browser sends a blank filename) is treated as absent.
- `packages/cortex-playground/src/__tests__/qa-reasoning-routes.test.ts` holds 7 tests over a real
  socket (forms and studio links, named and numbered pasted lines, uploaded file, no-passages and
  blank-question paths, pasted and uploaded ontology documents, the four reasoning refusals and the
  duplicate file field); the package is 916 tests in 83 files. Export census: 3,899 exports, 2,332
  with a non-test caller, 1,567 orphans in 36 groups — `renderQaPage` and `renderReasoningPage`
  gained callers in `server.ts` and left the ledger while `renderQaFormPage` and
  `renderReasoningFormPage` are called from declaration, so `playground-surface` falls from 213 to
  211 declaration sites. Release-candidate evidence re-emitted and matching (8 packages, 31 gates,
  publishable; `cortex-playground` 231 files / 2,634,178 B / `609dd63672e8…`; `cortex-io`
  unchanged at 360 files / 4,076,654 B / `1c4ecc039bdd…`).
- `tools/corpus-read-census.mjs` measures the `assemble` and `stored` pair in alternating order
  inside each repetition: two separate `fastest` passes inverted `stored >= assemble` by 2.2% in
  the full suite (1860.5 ms stored against 1902.61 ms assemble) because the stored pass inherited a
  warmer JIT from the assembly pass; the paired estimator takes both minima from the same machine
  state while still timing the public `askStored()` method rather than deriving a sum.

## 41. Status after round 236

- The question page now reads a corpus in any format the built-in registry decodes. `GET /qa` gained
  an optional `corpus` file input beside the text `file`; on `POST /qa` a `corpus` part is decoded by
  `readChunks` (the same call the chunk inspector makes) and every non-blank chunk becomes one
  passage with its trimmed text and the id `chunk:<chunk id>`, so a Markdown section, a CSV row or a
  Turtle triple is cited by the unit the decoder emitted. Passage order is pasted lines, then the
  passage file, then the corpus chunks, so a tied term-frequency score still keeps the earlier
  input. A corpus the registry refuses is a 400 naming the refusals (`the corpus did not decode:
  reason: detail`); a repeated `corpus` part is a 400 like a repeated `file`; an empty file input
  stays absent.
- `renderQaPage(answer, corpus?)` draws the decoded corpus reading (`chunksComponent`: format,
  chunks, anchors, kind badges, refusals) above the question, prints an explicit `Citations:` line
  and names `no-passages` in its own sentence ("No passage was offered for this question.") rather
  than the no-match wording. Question, answer and passage ids stay escaped text; only counts enter
  the component tree. `qa-reasoning-routes.test.ts` is 11 tests (Markdown corpus cited as
  `chunk:section-0` with the corpus panel, CSV and Turtle corpora, pasted passage ahead of a tied
  chunk passage, refused and repeated corpus) and `qa-view.test.ts` is 7 tests (citations line,
  no-passages sentence, corpus panel drawn before the question, refused corpus view); the package
  is 922 tests in 83 files.
- Gates: export census 3,899 exports / 2,332 with a non-test caller / 1,567 orphans in 36 groups
  (no new export, no caller change); release-candidate evidence re-emitted and matching (8
  packages, 31 gates, publishable; `cortex-playground` 231 files / 2,644,704 B / `887f2e71702cc…`;
  `cortex-io` unchanged at 360 files / 4,076,654 B / `1c4ecc039bdd…`). SOTA position unchanged
  (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 /
  Maximem 7,400, DISO `R+` 0.9656). Round cost ¥0 (cumulative ¥1,090.109243).

## 42. Status after round 237

- The ontology reasoning page now imports an RDF/OWL upload. `GET /reasoning` gained an optional
  `ontology` file input beside the JSON `document` box and JSON `file`; on `POST /reasoning` an
  `ontology` part goes through `readChunks` (the registry's own decoders, no syntax-specific
  branch) and `readOntologySource` maps every decoded chunk whose labels name a resolved subject,
  predicate and object onto the reasoning document: `rdf:type owl:Class` / `rdf:type rdfs:Class`
  declares a class, a named `rdfs:subClassOf` states a parent and declares its subject,
  `rdf:type owl:ObjectProperty` / `rdf:type owl:DatatypeProperty` declares a property and a named
  `rdfs:domain` / `rdfs:range` states its ends. An `owl:Ontology` subject names the document,
  otherwise the file stem does. Turtle, N-Triples, N-Quads, TriG, RDF/XML, JSON-LD, RDFa, OWL
  Functional and OWL/XML therefore reach the reasoner through one mapping.
- `renderReasoningPage(reasoning, source?)` draws an `Imported ontology` panel (format, triples,
  ignored, dropped properties) before the reasoning summary. `ignored` counts every triple outside
  the declaration subset (labels, individuals, blank-node restrictions, equivalences); a property
  that does not end with exactly one domain and one range is left out of the document and counted
  in `droppedProperties`, so both counts are printed instead of hiding the gap. Refusals are named:
  a source the registry refuses keeps its refusals, a decode with per-unit refusals is refused
  rather than mapped from a partial graph (`decode-failed`), a decoded upload with no triple-shaped
  chunk is `no-triples` and a graph with no class is `no-classes`; a JSON document and an ontology
  file in one post are a 400 (`not both`) and a repeated `ontology` part is a 400.
- Tests: `ontology-source.test.ts` (new, 8 tests: Turtle mapping and reasoner acceptance, file-stem
  document id, path stripping, no-extension name, JSON-LD/N-Triples/OWL Functional syntaxes,
  statement-order determinism, ignored axioms and dropped properties, refusals) with 100% statement,
  branch, function and line coverage of the module; `qa-reasoning-routes.test.ts` is 14 tests
  (Turtle upload with summary panel and class/property/warning output, OWL Functional and RDF/XML
  through the same field, ambiguous/repeated/undecodable/non-triple/classless refusals) and
  `reasoning-view.test.ts` is 8 tests (summary panel order, refused summary view); the package is
  935 tests in 84 files (+13 tests, +1 file).
- Gates: export census 3,901 exports / 2,334 with a non-test caller / 1,567 orphans in 36 groups —
  `readOntologySource` and `OntologySourceSummary` carry callers while the document and reading
  types stay module-private, so no orphan is added. Release-candidate evidence re-emitted and
  matching (8 packages, 31 gates, publishable; `cortex-playground` 234 files / 2,685,950 B /
  `3175297e6da2a…`; `cortex-io` unchanged at 360 files / 4,076,654 B / `1c4ecc039bdd…`). SOTA position
  unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep
  4,400 / Maximem 7,400, DISO `R+` 0.9656). Round cost ¥0 (cumulative ¥1,090.109243).
- `tools/corpus-read-census.mjs` now times every reading in process CPU milliseconds
  (`process.cpuUsage`) instead of wall time. The decomposition clause `stored >= assemble` is an identity
  of work, yet the full suite inverted it a second time (1845.21 ms stored against 1986.82 ms assemble)
  because scheduler preemption on a busy host adds wall time to whichever arm catches the spike; CPU time
  excludes other processes, and the standalone reading is read 347.4 ms / assemble 1854.9 ms / stored
  2564.36 ms / ratio 0.19x with the ordering holding by a wide margin. Alternating the pair inside each
  repetition stays.
- Full gate: `pnpm check` exit 0 (17m20s); 13,038 tests in 718 files (core 2,962/124,
  io 1,123/77, ai 529/30, memory 2,629/189, eval 4,652/198, storage 195/15, playground 935/84,
  otel 13/1); tools pytest 4,948 passed / 54 skipped / 331 subtests; `coverage:gate` 534 files on
  4 dimensions, 31 exempt, 0 ratcheted; `guard:entry` and `guard:bundle` all `+0`; `guard:install`
  8 packages, 1,719 files, 6,837 KiB (playground 234 / 616 KiB, io 360 / 956 KiB); `manual:check`
  12 pages / 114 examples / 97/97 contract options / 24 specifiers; `docs:crosscheck` 84 of 85 with
  1 skipped over 415 documents.

## 43. Status after round 238

- The reasoning reading now evaluates three more OWL 2 axioms. Named `owl:equivalentClass` merges
  classes into an equivalence group with a union-find whose root is the smallest code point, so
  the grouping does not depend on statement order; every member shares the group's ancestors, its
  inherited properties and its disjointness, and each class lists the other members in
  `equivalents`. A merge is not reported as a cycle: cycle detection runs on the quotient graph of
  groups, so only `A subClassOf A` or a group-to-group path back to the same group is `cyclic`.
- `rdfs:subPropertyOf` is read in the direction OWL 2 RL gives it (`prp-spo1`): using a
  sub-property entails each declared super-property, so a sub-property tightens rather than widens
  domain admission. A class inherits a property when the property's own domain and every declared
  super-property's domain are in the class closure; `superProperties` reports the transitive chain
  above each property (never the property itself).
- `owl:disjointWith` is symmetric, de-duplicated and ordered by code point; a class whose closure
  (itself, its equivalence group and every ancestor) holds both ends of a pair is unsatisfiable and
  is listed in `contradictions` as `{ class, disjoint: [first, second] }`; a class disjoint with
  itself reports the same id twice.
- `ontology-source.ts` maps the three axioms from decoded chunks: named `owl:equivalentClass` and
  `owl:disjointWith` are written on both subjects because the document holds one record per class,
  and `rdfs:subPropertyOf` is written on the sub-property. Class expressions,
  `owl:AllDisjointClasses` lists and blank-node restrictions stay in `ignored`; a class referenced
  only by `equivalentClass` or `disjointWith` counts as undeclared like a missing parent or domain.
- `reasoningComponent` reports seven metrics — ontology, classes, properties, links, undeclared,
  equivalents (unordered pairs counted once) and contradictions — and two badges, `cyclic|closed`
  and `contradicted|consistent`; `renderReasoningPage` lists each contradiction in red (`X is both A
  and B`, or `X is disjoint with itself`) and prints `≡` equivalents and `⊑` super-properties beside
  each class and property.
- Tests: `reasoning.test.ts` 10→16 tests (equivalence grouping with shared ancestors and inherited
  properties, quotient-graph cycle detection, sub-property tightening with a four-deep chain,
  disjoint contradictions including self-disjointness, reversed/duplicate/undeclared references and
  five refusal messages), `reasoning-view.test.ts` 8→10, `ontology-source.test.ts` 8→9 (the three
  axioms mapped and reasoned over: 15 triples, nothing ignored, nothing dropped),
  `qa-reasoning-routes.test.ts` 14→15 (an ontology upload shows `≡`, `⊑`, a contradiction line and
  the `contradicted` badge, with no script tag) and `server.test.ts` carries the two new fields;
  `reasoning.ts` is at 100% statement, branch, function and line coverage. The package is 945 tests
  in 84 files (+10 tests, same file count), 13,048 in 718 files across the workspace.
- Gates: export census 3,902 exports / 2,336 with a non-test caller / 1,566 orphans in 36 groups —
  `ReasoningContradiction` is a new read export and `ReasoningClass` gained a caller in
  `reasoning-view.ts`, so the `playground-surface` group falls from 211 to 210 declaration sites and
  no orphan is added. Release-candidate evidence re-emitted and matching (8 packages, 31 gates,
  publishable; `cortex-playground` 234 files / 2,730,925 B / `9078448a44fe8f…`; `cortex-io`
  unchanged at 360 files / 4,076,654 B / `1c4ecc039bdd…`). `guard:entry` crossed its recorded
  budget (65 files, 742,123 B = 724.7 KiB against the 715 KiB recorded in round 233), re-derived by
  the same 1.08 rule to 782 KiB. A second full-suite run then failed the corpus read census with
  `stored` 1800.91 ms against `assemble` 1801.62 ms: process CPU time had removed the host
  contention, but the two arms still started their samples on different heaps (the stored arm
  allocates the whole transcript before the answer), so the collector's work landed unevenly.
  `tools/corpus-read-census.mjs` now runs a full collection before every timed sample and samples
  the decomposition pair five times instead of three; `test_corpus_read_census.py` passes in 110 s.
  Full gate: `pnpm check` exit 0 (13m28s); 13,048 tests in 718 files (core 2,962/124,
  io 1,123/77, ai 529/30, memory 2,629/189, eval 4,652/198, storage 195/15, playground 945/84,
  otel 13/1); tools pytest 4,948 passed / 54 skipped / 331 subtests; `coverage:gate` 534 files on
  4 dimensions, 31 exempt, 0 ratcheted (playground 75 files at 99.79/99.45/99.66/99.87);
  `guard:bundle` every bundle `+0`; `guard:install` 8 packages, 1,719 files, 6,847 KiB
  (playground 234 / 626 KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples /
  97/97 contract options / 24 specifiers; `corpus:census` read 323.38 ms / assemble 1926.15 ms /
  stored 2310.24 ms / ratio 0.17x; `docs:crosscheck` 84 of 85 with 1 skipped over 415 documents.
  SOTA position unchanged (`S1` 94.55%
  vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400,
  DISO `R+` 0.9656). Round cost ¥0 (cumulative ¥1,090.109243).

## 44. Status after round 239

- An `ontology-source.ts` import now expands OWL's n-ary disjointness axiom: a node typed
  `owl:AllDisjointClasses` with an `owl:members` RDF list (the W3C OWL 2 mapping to RDF graphs
  writes it that way for `DisjointClasses` over more than two classes; the reverse mapping accepts
  any list of at least two) is walked through the decoded `rdf:first` / `rdf:rest` triples from its
  head to `rdf:nil`, and every pair of named class members becomes a symmetric `owl:disjointWith`
  statement. The reasoner needs no new rule: contradictions come from the same `disjointWith` pairs
  the pairwise serialisation produces, and the same axioms in Turtle and RDF/XML import to the same
  document.
- A list that resolves is accounted as read — its `rdf:type owl:AllDisjointClasses`, `owl:members`
  and `rdf:first` / `rdf:rest` triples leave `ignored`. A list that dangles (a node without a
  `first` or `rest` link), a list whose chain loops back on itself, a member that is not a named
  class (a class expression), every triple outside a resolved list, and `owl:AllDisjointProperties`
  lists stay counted in `ignored`. Two private helpers carry the work — `resolveList` (walks or
  returns null) and `isDisjointListTriple` (recognises the read triples) — so the exported surface
  of the module does not grow.
- `renderQaPage(answer, corpus?, passages?)` prints an `Evidence` section between the citations and
  the hits: the text of the passage named by the first citation with the answer sentence cut out by
  `indexOf` and wrapped in `<mark class="pg-evidence-mark">`, the surrounding text escaped on its
  own. The section is omitted when there is no answer, no passage list, no passage under the first
  citation, or the sentence is not found in the passage. `POST /qa` passes the same passage list it
  answered over; `/api/qa` is unchanged and still answers `{ answer }` without passage text.
- Tests: `ontology-source.test.ts` 9→11 tests (an `owl:AllDisjointClasses` list in Turtle carries
  the same document and contradictions as the pairwise form and as the RDF/XML list, 11 triples and
  nothing ignored; a dangling list, a looping list and an anonymous member stay ignored, with the
  consumed triples accounted exactly) and `qa-view.test.ts` 7→8 (the marked sentence with escaped
  surrounding text, panel ordering, and four omission cases); route assertions on `/qa` check the
  panel for pasted passages and for a corpus chunk. `ontology-source.ts` is at 100% on all four
  coverage dimensions. The package is 948 tests in 84 files (+3 tests, same file count), 13,051 in
  718 files across the workspace.
- Gates: export census unchanged at 3,902 exports / 2,336 with a non-test caller / 1,566 orphans in
  36 groups (`--check` passes with no new orphan); release-candidate evidence re-emitted and
  matching (8 packages, 31 gates, publishable; `cortex-playground` 234 files / 2,747,129 B /
  `8fa73089461eaa…`; `cortex-io` unchanged at 360 files / 4,076,654 B / `1c4ecc039bdd…`).
  Full gate: `pnpm check` exit 0 (13m22s); 13,051 tests in 718 files (core 2,962/124,
  io 1,123/77, ai 529/30, memory 2,629/189, eval 4,652/198, storage 195/15, playground 948/84,
  otel 13/1); tools pytest 4,948 passed / 54 skipped / 331 subtests; `coverage:gate` 534 files on
  4 dimensions, 31 exempt, 0 ratcheted (playground 75 files at 99.79/99.44/99.65/99.87);
  `guard:bundle` every bundle `+0`; `guard:install` 8 packages, 1,719 files, 6,851 KiB
  (playground 234 / 630 KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples /
  97/97 contract options / 24 specifiers; `corpus:census` read 297.27 ms / assemble 1927.45 ms /
  stored 2177.85 ms / ratio 0.15x; `docs:crosscheck` 84 of 85 with 1 skipped over 415 documents.
  SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1`
  5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656). Round cost ¥0 (cumulative ¥1,090.109243).

## 45. Status after round 240

- The memory consolidation workbench gains a **schedule arm**: a snapshot carrying `steps` (a
  non-empty array of `{ now, accesses? }` batches at non-decreasing times) instead of `now` runs
  the kernel once per step on the same store and graph, so a memory forgotten at one step is
  absent from every later step. `consolidationScheduleOf` / `readConsolidationSchedule` in
  `src/consolidation.ts` return each step's `now`, `accessCount`, `applied`, `skipped`, `retained`,
  `forgotten`, `decayedEdges`, its deduplicated `edges` weighted after that step's decay and the
  per-memory before/after rows of that step, plus the reading's `survived`, `everForgotten`,
  `totalAccesses`, `skippedAccesses` and `survivors`. An access naming a memory an earlier step
  already forgot is skipped by the kernel; the reading reports it as `skipped` instead of hiding
  it. Validation is the snapshot's field-by-field reader (refactored into private `readMemories`,
  `readOptions`, `parseJsonObject` and an `at`-path `readAccess` so both arms share one
  implementation) plus `invalid-steps`, `invalid-step`, `invalid-step-time`,
  `non-monotonic-step-time` and `invalid-step-accesses`; access details read `steps[i].accesses[j]`.
  `isConsolidationSchedule(bytes)` tells the uploads apart by the presence of a `steps` property
  only, so a malformed `steps` is refused by name by the schedule reader.
- `consolidationScheduleComponent` in `src/consolidation-view.ts` is the closed summary tree (ten
  metrics and the `all retained` / `N forgotten` badge). `src/consolidation-schedule-svg.ts`
  (`consolidationScheduleDiagramOf`, `MAX_SCHEDULE_STEPS` = 24,
  `ConsolidationScheduleDiagramView`) draws the survivor curve: one column per step on a track of
  the initial memory count, a retained bar, a red cap with a `-k` label for the memories that step
  forgot, a `+Xd` day offset under the column and a per-step `<title>`; at most 24 columns with the
  caption stating the omission, and empty tracks (no division) for a snapshot without memories.
  `renderConsolidateSchedulePage` in `src/portal.ts` prints the summary, the figure, one block per
  step with its meta line, memory rows and edge rows, and the survivor list (or the refusals).
  `POST /consolidate` sends an upload carrying `steps` to the schedule reading (HTML page, or a
  `consolidate-schedule.json` attachment with `format=json`) and `POST /api/consolidate?name=`
  answers `{ schedule }`; the form page notes the schedule upload.
- Tests: `consolidation.test.ts` 16→23 (two steps evolving one store with a skipped access, explicit
  threshold and decay off, malformed and non-object documents, structural refusals before entries,
  every malformed step/access at its own path, byte decoding and the upload sniffer),
  `consolidation-view.test.ts` 7→13, new `consolidation-schedule-svg.test.ts` 4 tests (columns,
  caps, truncation, the zero-memory guard) and `consolidation-routes.test.ts` 7→11 (HTML page,
  JSON attachment, refused schedule, API route). `consolidation.ts`,
  `consolidation-view.ts` and `consolidation-schedule-svg.ts` are at 100% on all four coverage
  dimensions. The package is 969 tests in 85 files (+21 tests, +1 file), 13,072 in 719 files across
  the workspace.
- Gates: export census 3,912 exports / 2,343 with a non-test caller / 1,569 orphans in 36 groups
  (`playground-surface` 210→213 declaration sites, three new orphans recorded in the ledger
  rationale: `consolidationScheduleOf`, `MAX_SCHEDULE_STEPS`, `ConsolidationScheduleDiagramView`;
  `--check` passes); release-candidate evidence re-emitted and matching (8 packages, 31 gates,
  publishable; `cortex-playground` 237 files / 2,821,665 B / `04ab540912089a…`; `cortex-io`
  unchanged at 360 files / 4,076,654 B / `1c4ecc039bdd…`). Full gate: `pnpm check` exit 0 (13m16s); 13,072 tests in 719 files (core 2,962/124,
  io 1,123/77, ai 529/30, memory 2,629/189, eval 4,652/198, storage 195/15, playground 969/85,
  otel 13/1); tools pytest 4,948 passed / 54 skipped / 331 subtests; `coverage:gate` 535 files on
  4 dimensions, 31 exempt, 0 ratcheted (playground 76 files at 99.78/99.42/99.58/99.85);
  `guard:bundle` every bundle `+0`; `guard:install` 8 packages, 1,722 files, 6,866 KiB
  (playground 237 / 645 KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples /
  97/97 contract options / 24 specifiers; `corpus:census` read 347.37 ms / assemble 1946.04 ms /
  stored 2198.43 ms / ratio 0.18x; `docs:crosscheck` 84 of 85 with 1 skipped over 415 documents.
  SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1`
  5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656). Round cost ¥0 (cumulative ¥1,090.109243).

## 46. Status after round 241

- Knowledge questions gain **document-version filtering**. `Passage` carries an optional
  `version?: string`; `filterPassagesByVersion(passages, version)` in `src/qa.ts` keeps only the
  passages whose `version` equals the trimmed request, returns `{ passages, filter }` with
  `QaVersionFilter = { version, offered, kept }`, refuses a blank or non-string version with
  `filterPassagesByVersion needs a non-blank version`, and checks the passages first so a malformed
  passage fails with the checker's own message. A passage without a version never matches (the portal
  does not cite a source whose version is unknown). The filter runs once upstream of `askKnowledge`,
  so the answer, the citation list and the evidence panel read the same kept list.
- `renderQaPage(answer, corpus?, passages?, version?)` prints a `Version filter:` line
  (`N of M passages kept`) between the corpus reading and the question, and shows
  `No passage carries version …` when the filter kept nothing, in place of the generic no-passage
  wording. `renderQaFormPage` adds the `version` and `corpus_version` text boxes and documents the
  `id@version: text` (pasted passage) and `@version: text` (passage file line) spellings; a file line
  keeps its `file-N` id and carries the version on that line. `POST /qa` applies the form's `version`
  and stamps every decoded corpus chunk with `corpus_version` before filtering.
- `POST /api/qa` accepts an optional `version`; with it the response is `{ answer, filter }`, without
  it the shape stays `{ answer }`. `POST /api/ask` filters the offered passages before the proposer
  reads them, so a filtered-out passage is neither read nor cited. A blank JSON `version` is 400
  `version must be a non-blank string`; a passage whose `version` is present but not a non-blank
  string is 400 `each passage version must be a non-blank string when present`. `index.ts` exports
  `filterPassagesByVersion` and `QaVersionFilter`.
- Tests: `qa.test.ts` 9→12, `qa-view.test.ts` 8→9, `qa-reasoning-routes.test.ts` 15→17,
  `server.test.ts` 35→37 (the `sparql.test.ts` count stays 13 with the `/api/ask` and `badBodies` cases
  extended). `qa.ts` is at 100% on all four coverage dimensions. The package is 977 tests in 85 files
  (+8 tests), 13,080 in 719 files across the workspace.
- Gates: export census 3,914 exports / 2,345 with a non-test caller / 1,569 orphans in 36 groups
  (`playground-surface` unchanged at 213; both new exports have callers; the baseline was rebuilt with
  `tools/rebuild-export-census-baseline.py` for the two added exports and the shifted `qa.ts` lines);
  release-candidate evidence re-emitted and matching (8 packages, 31 gates, publishable;
  `cortex-playground` 237 files / 2,839,285 B / `5460904698ea…`; `cortex-io` unchanged at 360 files /
  4,076,654 B / `1c4ecc039bdd…`; `cortex-core` unchanged at 396 / 5,231,451 B / `7bf4edf65cc5c4…`).
  Full gate: `pnpm check` exit 0 (13m12s); 13,080 tests in 719 files (core 2,962/124, io 1,123/77,
  ai 529/30, memory 2,629/189, eval 4,652/198, storage 195/15, playground 977/85, otel 13/1); tools
  pytest 4,948 passed / 54 skipped / 331 subtests; `coverage:gate` 535 files on 4 dimensions, 31
  exempt, 0 ratcheted (playground 76 files at 99.77/99.42/99.58/99.84); `guard:bundle` every bundle
  `+0`; `guard:install` 8 packages, 1,722 files, 6,871 KiB (playground 237 / 649 KiB, io 360 / 956
  KiB); `manual:check` 12 pages / 114 examples / 97/97 contract options / 24 specifiers;
  `corpus:census` read 306.36 ms / assemble 1985.63 ms / stored 2196.13 ms / ratio 0.15x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents.
- The single confirmation dispatch for the registered `S1` arm (`PREREGISTRATION-R241-CONFIRM.md`,
  run `52992665808`, head `e144da4b`, no arm variables, empty departures, `--budget 25`, projection
  ¥13.23) is in flight; its readback belongs to round 241's follow-up commit and does not change this
  section's product status. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05%
  vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656). Round cost pending the
  run's published bill (cumulative ¥1,090.109243 before it).

## 47. Status after round 242

Round 242 extends the ontology portal with OWL class expressions — intersection, union and
complement — end to end: import, closure and rendering. No dependency was added, no export was
added, and no paid run was dispatched; the single confirmation run from round 241 was read back.

- **Document shape.** `reasonOntology` accepts an optional `expressions` array. Each entry is
  `{ id, kind: 'intersection' | 'union' | 'complement', of, subClassOf?, equivalentClass? }`; `of`
  is a non-empty list of named class ids or other expression ids, a complement carries exactly one
  operand, and every id must be non-blank and unique. An expression id may not equal a class id and
  `disjointWith` may not name an expression; both are named errors. Existing documents without
  `expressions` keep their exact reading shape plus `expressionCount: 0` on the reasoning result.
- **Closure and rules.** The subsumption graph is built over named equivalence groups and
  expression nodes in one map, then closed under transitivity and the sound OWL 2 RL rules:
  `cls-int2` (an intersection is below each operand), `cls-int1` (every class above all operands is
  above the intersection), `cls-uni` (each operand is below the union) and union elimination (a
  class above every operand is above the union). `equivalentClass` between a class and an
  expression is a two-way edge; the expression is never merged into the named equivalence group,
  and the class's `definitions` lists the rendered expression (`(A ⊓ B)`, `(A ⊔ B)`, `¬A`,
  recursively with operands sorted by code point). A complement is read through disjointness: any
  class whose closure reaches the complement node becomes disjoint with the negated named class, so
  a class also below that class is reported in `contradictions`; a complement whose operand is
  another expression derives no named disjoint pair and is carried only for its definition. A
  malformed expression is refused by name; an unused expression is accepted, an operand that names
  no declared class is reported in `undeclared`. The cycle predicate still runs only on the stated
  named-parent quotient graph, so expression-derived edges never report a cycle.
- **Import.** `readOntologySource` recognises blank nodes carrying `owl:intersectionOf`,
  `owl:unionOf` (RDF list walked to `rdf:nil`) or `owl:complementOf` (one operand), builds nested
  expressions bottom-up and gives them structural ids (`expr:intersection(A, B)`, sorted operands;
  `expr:union(A, B)`; `expr:complement(A)`) so the document does not depend on blank-node labels or
  operand order. Equivalent lines are written on the expression side: an expression
  `owl:equivalentClass` a class, or a class `owl:equivalentClass` an expression, both write the
  class id into the expression's `equivalentClass` (the reasoner reads the definition from there),
  and an expression `rdfs:subClassOf` a class writes it into the expression's `subClassOf`. The triples that built a resolved expression count as read (off
  `ignored`); a looping or dangling list, a blank operand that is not an expression (a restriction)
  and a complement of a literal stay out of the document and stay counted in `ignored`. The summary
  gains an `expressions` count printed on the page.
- **View.** `reasoningComponent` gains an `expressions` metric; `renderReasoningPage` prints each
  class's definitions as a `pg-definition` span after its inherited properties, every string
  escaped. `Imported ontology` prints `expressions` next to `ignored` and `dropped properties`.
- **Readback of the round-241 confirmation run.** Run `52992665808` (head `e144da4b`, no arm
  variables, empty departures, `--budget 25`) finished `success` with every step green: feature
  pooled 94.80% (1,896/2,000; per repetition 95.20 / 94.60 / 94.40 / 95.00; 95% Wilson CI
  [92.96%, 96.75%]), first-repetition `MR` 90.91% (110/121), `KU` 98.61%, `IE` 95.33%, `TR` 96.06%,
  `ABS` 100%, `C1` 5,948.09 (11,896,176 prompt tokens / 2,000), judge source reader, no 429s and no
  departures. Criteria C1-b to C4-b all pass; the single confirmation does not replace the
  registered arm (published `S1` remains 94.55%). Published bill for the full run ¥10.214576
  (feature 8.028262 + baseline 1.778438 + judge 0.407877); cumulative guard ¥1,100.323819.
- **Tests.** `reasoning.test.ts` 24→25 (intersection both directions, union and union elimination,
  complement disjointness, nested complement definition only, nested rendering, definition-derived
  ancestor without a cycle, undeclared operand and unused expression, malformed expressions by name,
  class/expression wiring and expression parent/equivalence/domain references), `ontology-source.test.ts`
  15→16 (Turtle import with nested expressions and definitions, order independence, OWL Functional,
  RDF/XML and expression-side axioms, malformed lists/restrictions/literal complements stay ignored,
  nested complement import), `reasoning-view.test.ts` 10→11 (expression metric, definitions and
  escaping, source summary expressions metric), `qa-reasoning-routes.test.ts` 17→18 (uploaded Turtle
  with an intersection definition). `reasoning.ts` is at 100% on all four coverage dimensions and
  `ontology-source.ts` at 99.62 / 99.09 / 100 / 100. The package is 993 tests in 85 files (+16
  tests); the full workspace is 13,096 tests in 719 files (core 2,962/124, io 1,123/77, ai 529/30,
  memory 2,629/189, eval 4,652/198, storage 195/15, playground 993/85, otel 13/1); tools pytest
  4,948 passed / 54 skipped / 331 subtests.
- **Gates.** Export census unchanged at 3,914 exports / 2,345 with a non-test caller / 1,569 orphans
  in 36 groups (`playground-surface` 213; no new export, no baseline rebuild). Release-candidate
  evidence re-emitted and matching: 8 packages, 31 gates, publishable; `cortex-playground` 237
  files / 2,903,394 B / `62732b82f1698957…`; `cortex-io` unchanged at 360 / 4,076,654 B /
  `1c4ecc039bdd…`; `cortex-core` unchanged at 396 / 5,231,451 B / `7bf4edf65cc5c4…`. Full
  `pnpm check` exit 0; `coverage:gate` 535 files on 4 dimensions, 31 exempt, 0 ratcheted;
  `guard:bundle` every bundle `+0`; `guard:install` 8 packages, 1,722 files, 6,884 KiB (playground
  237 / 663 KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples / 97/97 contract options /
  24 specifiers; `corpus:census` read 300.59 ms / assemble 1955.36 ms / stored 2124.23 ms / ratio
  0.15x; `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. SOTA position unchanged (`S1` 94.55% vs
  Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO
  `R+` 0.9656).

## 48. Status after round 243

Round 243 adds a server-rendered class hierarchy drawing to the ontology reasoning page. No
dependency was added, no export gained a caller beyond the diagram entry point, and no paid run was
dispatched; round cost ¥0.

- **The drawing.** `reasoningDiagramOf(reasoning)` in `src/reasoning-svg.ts` projects a reading
  into an indented-tree SVG, or `undefined` when the reading declares no class. The portal prints
  it as a `pg-figure` between the reasoning summary and the contradiction and class lists, the same
  placement the vocabulary tree has on the SKOS page. The drawing is server-rendered like the other
  portal diagrams: no script, no layout engine, deterministic markup.
- **Cover parents from the closure.** `ReasoningClass.ancestors` is the transitive closure; drawing
  every pair would place one class at every level below each root. A class is drawn one indent
  below each ancestor `p` for which no other declared ancestor `q` of the class has `p` as its own
  ancestor. A class with several direct parents (a diamond) is placed once, under the first parent
  the traversal reaches, and every later parent edge to it is counted in `skippedLinks` and stated
  in the caption. An ancestor naming a class the reading does not verify is counted in
  `undeclaredAncestors` and left off the picture; an equivalent class is not a parent, so the
  equivalence list stays on the text list. A subclass cycle has no root, so its first class in
  order starts a tree of its own and the closing link is counted as skipped.
- **Marks.** A class named in `contradictions` is drawn with `pg-svg-node-contradicted` (the CSS
  rule after `pg-svg-node` overrides the fill and stroke, the way `pg-svg-node-deprecated` does). A
  class's rendered `definitions` (round 242) stay on the node's `<title>` tooltip. Both the id and
  the definition reach the markup through `escapeHtml`.
- **Determinism and caps.** Roots, siblings and rows are ordered by local name and then by id (code
  point order). At most `MAX_HIERARCHY_CLASSES` = 48 classes are placed; the caption and the `<desc>`
  state placed/total, roots, depth, any omitted classes, skipped parent links, undeclared ancestor
  references and marked contradicted classes. The SVG carries `role="img"`, a `<title>` and a
  `<desc>` wired by `aria-labelledby`, like the other drawings.
- **Tests.** New `reasoning-svg.test.ts` with 12 tests: the chain indent and elbow edge, the diamond
  cover with a skipped link and a sibling sort, undeclared ancestors (including an undeclared class
  between two declared ones), contradicted marking, the definition on the tooltip, a two-class
  cycle, same-local-name ordering by id, escaping, the 48-class cap and a second-pass cap over
  independent cycles, the empty reading, and the figure on the reasoning page with its CSS rule.
  `reasoning-svg.ts` is at 100% on all four coverage dimensions (statements, branches, functions,
  lines). The package is 1,005 tests in 86 files (+12 tests); the full workspace is
  13,108 tests in 720 files (core 2,962/124, io 1,123/77, ai 529/30,
  memory 2,629/189, eval 4,652/198, storage 195/15, playground 1,005/86, otel 13/1).
- **Gates.** Export census: 3 overloads of the new module's surface add two recorded orphans
  (`MAX_HIERARCHY_CLASSES`, `ReasoningDiagramView` — the positions `MAX_TREE_CONCEPTS` and
  `VocabularyTreeView` occupy) and one export with a caller (`reasoningDiagramOf`, called by
  `renderReasoningPage`); totals 3,917 exports / 2,346 with a caller / 1,571 orphans in 36 groups
  (`playground-surface` 213→215), baseline rebuilt with a round-243 sentence in the rationale.
  Release-candidate evidence re-emitted and matching: 8 packages, 31 gates, publishable;
  `cortex-playground` 240 files / 2,932,575 B / `417d26149d332f10…`; `cortex-io` and `cortex-core` unchanged.
  Full `pnpm check` exit 0 in 13m08s; `coverage:gate` 536 files × 4 dimensions, 31 exempt, 0
  ratcheted (playground 77 files stat 99.78 / branch 99.40 / func 99.59 / line 99.86); `guard:install` 8 packages, 1,725 files, 6,891 KiB (playground
  240 / 670 KiB, io 360 / 956 KiB);
  `manual:check` 12 pages / 114 examples / 97/97 contract options / 24 specifiers; `corpus:census` read 301.01 ms / assemble 1918.99 ms / stored 2117.03 ms / ratio 0.16x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents. The first `pnpm check` run of the
  round stopped at `guard:entry`: the portable root entry reached 67 files / 804,473 B (785.6 KiB)
  against the 782 KiB recorded at round 238, so the budget moved to 848 KiB by the same 1.08 rule
  with the arithmetic in the guard's comment; the second run is the one that passed. SOTA position unchanged (`S1` 94.55% vs
  Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO
  `R+` 0.9656); round cost ¥0, cumulative confirmed spend ¥1,100.323819.

## 49. Status after round 244

Round 244 extends the ontology reasoning reading with named individuals and property chains: the
declared ABox subset an OWL 2 RL reader can replay — type closure, domain and range typing,
super-properties and `prp-spo2` chain composition. No dependency was added, no export became an
orphan, and no paid run was dispatched; round cost ¥0.

- **Document shape.** `reasonOntology` accepts an optional `individuals` array; each entry is
  `{ id, types?, facts? }` where `types` is a list of class ids and `facts` is a list of
  `{ property, object }` over declared object properties and declared individuals. An object
  property may carry `chain`: an ordered list of at least two declared object properties. Named
  errors: a chain shorter than two members, a chain on a datatype property, a chain member that
  names no declared object property, an individual id that is also a class id or a property id, a
  duplicate individual id, a type naming an expression, a fact on a non-object property and a fact
  naming an undeclared individual. A type naming an undeclared class stays legal and joins
  `undeclared`; the result always carries `individuals` and `individualContradictions` (empty lists
  when the document states no individuals), so existing readings keep their fields plus two empty
  ones.
- **Rules.** Facts are closed under `superProperties` (`prp-spo1`) and under every stated chain
  (`prp-spo2`: `x -p₁-> … -pₙ-> z` derives `(x, p, z)`), iterated to a fixpoint so a derived fact or
  a derived super-property can feed another chain; `walkChain` walks one chain left to right over
  the fact store. A chain keeps its stated order (the one field in the reading that is not sorted,
  because composition is ordered). Types start from the asserted types closed under the class
  subsumption already computed (equivalence groups, named ancestors, class-expression rules), then
  every fact types its subject with the closure of the property's domain and its object with the
  closure of the range (`prp-dom`, `prp-rng`). Each individual prints `types` (asserted plus
  inferred, sorted), `inferredTypes` (the derived members), `facts` (sorted by property then object)
  and `inferredFacts`; an individual holding both ends of a disjoint pair is listed in
  `individualContradictions` with that pair, separate from the class-level `contradictions`.
- **View.** The reasoning panel gains an `individuals` metric and the `contradicted` badge now
  also fires on an individual clash; the imported-ontology panel gains `individuals`. The property
  list prints a `chain` span (`∘ p₁ p₂ …`); each individual prints its asserted `pg-types`, its
  `pg-inferred-types` (`⊨ …`), its `pg-facts` and its `pg-inferred-facts`; an individual clash is a
  `pg-individual-contradiction` line (`is both A and B`, or `is disjoint with itself`). Every model
  name is escaped; a reading without individuals prints none of these nodes.
- **Import.** `readOntologySource` maps `owl:propertyChainAxiom` lists on a declared object
  property to that property's `chain` (stated order; unresolved lists, a list under two members, a
  datatype member, a member that is not a surviving object property, a chain on a dropped property
  and a property carrying more than one chain axiom stay in `ignored`). Individuals come from
  `rdf:type owl:NamedIndividual`, `rdf:type <declared class>` and any triple whose predicate is a
  surviving object property with both ends named and neither a class, a property nor an expression;
  literal-valued assertions, assertions on dropped properties and class-to-class statements stay in
  `ignored`. `ignored` is now the complement of a consumed-triple set, so the later chain and
  individual passes take part in the same exact count; an existing Turtle fixture with
  `ex:rex a ex:Dog` moved one triple from `ignored` to a typed individual, which is the intended
  reading. The summary gains an `individuals` count.
- **Tests.** `reasoning.test.ts` 25→34 (chain composition, super-property and domain/range typing,
  chain over a derived super-property with an expression domain, stated chain order, a
  self-referencing chain closure, individual contradictions, an undeclared type, an empty chain and
  duplicate facts, and named refusals for every malformed chain, individual, type and fact),
  `ontology-source.test.ts` 16→20 (Turtle family import with chain and individuals, dropped-property
  assertions and ambiguous chains and literals in `ignored`, rejected chain shapes and
  class-to-class statements, operators on named subjects and non-expression complements),
  `reasoning-view.test.ts` 11→15 (asserted and inferred types and facts, individual contradiction
  lines and badge, self-disjoint line with no empty list, imported individual count),
  `qa-reasoning-routes.test.ts` 18→19 (uploaded Turtle with a chain rendered on the page). The
  package is 1,023 tests in 86 files (+18); `reasoning.ts` is 100/100/100/100 and
  `ontology-source.ts` 100/100/100/100 on the package run.
- **Gates.** Export census: the three new reasoning types (`ReasoningFact`, `ReasoningIndividual`,
  `ReasoningIndividualContradiction`) are read by `portal.ts`, so all three have a non-test caller
  and the orphan count is unchanged; totals 3,920 exports / 2,349 with a caller / 1,571 orphans in
  36 groups (`playground-surface` stays at 215), baseline rebuilt with a round-244 sentence in the
  rationale. Release-candidate evidence re-emitted and matching: 8 packages, 31 gates, publishable;
  `cortex-playground` 240 files / 3,006,371 B / `ff3d04a8f4ac0fbb…`; `cortex-io` and `cortex-core`
  unchanged. Full `pnpm check` exit 0 in 13m00s; `coverage:gate` 536 files × 4 dimensions, 31 exempt, 0
  ratcheted (playground 77 files stat 99.79 / branch 99.45 / func 99.60 / line 99.86); tools pytest
  4,948 passed / 54 skipped / 331 subtests; `guard:entry` all entries hold (the playground portable
  entry is 67 files / 829,258 B, inside the 848 KiB budget); `guard:bundle` every package `+0`;
  `guard:install` 8 packages, 1,725 files, 6,906 KiB (playground 240 / 685 KiB, io 360 / 956 KiB);
  `manual:check` 12 pages / 114 examples / 97/97 contract options / 24 specifiers; `corpus:census`
  read 296.69 / assemble 1898.15 / stored 2108.42 ms / ratio 0.16x; `docs:crosscheck` 84 of 85 with 1
  skipped over 416 documents; `format` passes. SOTA position
  unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep
  4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed spend ¥1,100.323819.


## 50. Status after round 245

- **Document shape.** An individual may now carry `sameAs` and `differentFrom` lists of declared
  individual ids. Both fields are optional; each entry must name a declared individual or the
  document is refused by name (`reasonOntology needs the sameAs of individual "a" to be individual
  ids`, `… to name a declared individual, not "ghost"`, and the same pair for `differentFrom`). An
  individual's `sameAs` and `differentFrom` lists appear on the reading only when non-empty; the
  reading gains `equalityClashes` (always present, empty when no pair clashes), so existing
  readings keep their fields plus one empty list.
- **Rules.** Equality between named individuals is the OWL 2 RL Table 4 subset over one document:
  `sameAs` merges its individuals transitively into groups rooted at the smallest id (`eq-sym`,
  `eq-trans`, with the reflexive self case a no-op), and every member of a group carries the
  group's types and facts (`eq-rep-s`, `eq-rep-o`). Facts are stored over the group roots, so
  super-properties and property chains run once per group and an object that is a group member is
  expanded to every member of its group on output. `differentFrom` is symmetric and carried across
  the groups: a stated pair whose two individuals share a `sameAs` group — including an individual
  stated different from itself — is reported in `equalityClashes` with the stated pair sorted
  (`eq-diff1`) rather than refused; every other stated pair becomes a group difference and each
  individual's `differentFrom` names every member of the other group. `eq-rep-p` is not read
  (property equality is not a field this document carries).
- **Import.** `owl:sameAs` and `owl:differentFrom` between two named non-entity resources are
  written on both entries and register both ends as individuals; a class, property, expression or
  literal end stays in `ignored`. An `owl:AllDifferent` node's `owl:members` or `owl:distinctMembers`
  list that resolves to `rdf:nil` with at least two named non-entity members expands to pairwise
  `differentFrom` and registers its members; the type triple, the list triple and the list nodes of
  a resolved list count as read, while a one-member list, a class member, a dangling list and a list
  on a node not typed `owl:AllDifferent` stay in `ignored`. The file-header comment of
  `ontology-source.ts` now documents property chains, individuals and equality together.
- **View.** The reasoning panel gains a `clashes` metric (after `contradictions`) and the
  `contradicted` badge also fires on an equality clash; each individual prints `pg-same-as` (`≡ …`)
  and `pg-different-from` (`≠ …`) spans right after its id; an equality clash is a
  `pg-equality-clash` line (`is different from itself`, or `are stated both the same and
  different`). Everything is escaped and a reading without links prints none of these nodes.
- **Tests.** `reasoning.test.ts` 34→40 (shared types/facts across a `sameAs` group and group
  differences, clash besides a self-difference, transitive group rooted at the smallest id with
  both merge directions, chains over group roots and object-group expansion, duplicate group
  difference and root-ordered pair, five named refusals for `sameAs`/`differentFrom`),
  `ontology-source.test.ts` 20→22 (Turtle `sameAs`/`differentFrom`/`AllDifferent` with `ignored`
  0 and the reasoning readback, invalid entity/literal/class-member/one-member/leaked/dangling
  equality triples in `ignored`), `reasoning-view.test.ts` 15→16 (same-as and different-from spans,
  the two clash sentences, `clashes` metric and badge, escaped ids), `qa-reasoning-routes.test.ts`
  19→20 (uploaded Turtle with `sameAs` and `AllDifferent`). The package is 1,033 tests in 86 files
  (+10); `reasoning.ts`, `ontology-source.ts` and `reasoning-view.ts` are 100/100/100/100 on the
  package run.
- **Gates.** Export census: `ReasoningEqualityClash` is declared in `src/reasoning.ts` and read by
  `portal.ts`, so it has a non-test caller; totals 3,921 exports / 2,350 with a caller / 1,571
  orphans in 36 groups (`playground-surface` stays at 215), baseline rebuilt with a round-245
  sentence in the rationale. Release-candidate evidence re-emitted after prettier and build and
  matching: 8 packages, 31 gates, publishable; `cortex-playground` 240 files / 3,049,087 B /
  `bf7c9063d6dfa1c6…`; `cortex-io` and `cortex-core` unchanged. Full `pnpm check` exit 0 in 13m19s;
  `coverage:gate` 536 files × 4 dimensions, 31 exempt, 0 ratcheted (playground 77 files stat 99.80 /
  branch 99.46 / func 99.60 / line 99.86); tools pytest 4,948 passed / 54 skipped / 331 subtests;
  `guard:entry` all entries hold (the playground portable entry is 67 files / 843,287 B, inside the
  848 KiB budget); `guard:bundle` every package `+0`; `guard:install` 8 packages, 1,725 files,
  6,914 KiB (playground 240 / 693 KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples /
  97/97 contract options / 24 specifiers; `corpus:census` read 299.05 / assemble 1939.54 / stored
  2164.67 ms / ratio 0.15x; `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format`
  passes. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog
  92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative
  confirmed spend ¥1,100.323819.


## 51. Status after round 246

- **Document shape.** An object property may now carry `functional: true` and/or
  `inverseFunctional: true`; a class may carry `hasKey`, a list of declared object property ids
  (sorted by code point). `ReasoningProperty` gains `functional?` / `inverseFunctional?` (present
  only when true) and `ReasoningClass` gains `hasKey?` (present only when non-empty). The reading
  gains `inferredEqualities`, always present and empty when no rule merged anything, as
  `{ rule: 'prp-fp' | 'prp-ifp' | 'prp-key', via, individuals: [first, second] }` sorted by rule,
  via and pair. A non-boolean flag, either flag on a datatype property and a `hasKey` member that
  names no declared object property are each a named error.
- **Rules.** Three OWL 2 RL Table 5 rules derive equality and feed the same `sameAs` groups:
  `prp-fp` merges the values of one subject of a functional property, `prp-ifp` merges the
  subjects of one value of an inverse functional property, and `prp-key` merges two members of a
  class that share a value for every key property (a member with no value for a key property is
  skipped; a member with several key values matches on each tuple). Each merge that changes a
  group is recorded in `inferredEqualities`; the group table, the fact store (super-properties and
  chains) and the type closures are rebuilt after any round that merged two groups, so a merge
  that completes a chain, a key or another rule reaches its own conclusion.
  `equalityClashes` / `groupDifferences` are computed after the loop over the final groups, so a
  stated `differentFrom` whose two ends a derived equality merged lands in `equalityClashes`
  (`eq-diff1`).
- **Import.** `rdf:type owl:FunctionalProperty` and `rdf:type owl:InverseFunctionalProperty` set
  the matching flag on a surviving object property; on a datatype property or a dropped property
  the triple stays in `ignored`. `owl:hasKey` on a named class with a non-empty list of surviving
  object properties becomes the class's `hasKey` (members sorted); a class with more than one key
  axiom, an empty or dangling list, a list on a non-class node, or a member that is not a
  surviving object property stays in `ignored`, while the triples of a resolved key list count as
  read.
- **View.** The reasoning panel gains an `equalities` metric (after `clashes`); each class prints
  `pg-has-key` (`key p1, p2`), each property `pg-functional` / `pg-inverse-functional`, and a new
  `pg-inferred-equalities` list prints one `pg-inferred-equality` line per derived pair
  (`a and b are the same by prp-fp on p`). Everything is escaped and a reading without keys,
  flags or derived equalities prints none of these nodes.
- **Tests.** `reasoning.test.ts` 40→50 (functional merge, inverse functional merge, key with a
  shared tuple and a skipped member, iteration until a derived merge lets a second rule fire plus
  the clash it causes, a repeated pair from two subjects on both rules, a repeated key tuple, sort
  order of derived equalities, false flags and empty keys), `ontology-source.test.ts` 22→24
  (Turtle functional / inverse functional / hasKey import and reasoning readback with the
  datatype functional triple in `ignored`; malformed key and flag triples in `ignored`),
  `reasoning-view.test.ts` 16→17 (key, flags and derived equality lines with escaped ids),
  `qa-reasoning-routes.test.ts` 20→21 (uploaded Turtle with a functional property and a key). The
  package is 1,047 tests in 86 files (+14); `reasoning.ts`, `ontology-source.ts` and
  `reasoning-view.ts` are 100/100/100/100 on the package run (`portal.ts` unchanged at its
  existing 99.00 / 98.58 / 98.40 / 99.02).
- **Gates.** Export census: `ReasoningInferredEquality` is declared in `src/reasoning.ts` and
  consumed by `portal.ts`, so it has a non-test caller; totals 3,922 exports / 2,351 with a caller
  / 1,571 orphans in 36 groups (`playground-surface` stays at 215), baseline rebuilt with a
  round-246 sentence in the rationale. Release-candidate evidence re-emitted after prettier and
  build and matching: 8 packages, 31 gates, publishable; `cortex-playground` 240 files /
  3,094,020 B / `d939726b14245005…`; `cortex-io` and `cortex-core` unchanged. Full `pnpm check`
  exit 0 in 13m02s after one repair: prettier had been run over the census baseline, which broke
  the generator's own `indent=1` serialisation and the first run failed
  `test_the_serialiser_reproduces_the_committed_ledger_byte_for_byte`; re-running
  `rebuild-export-census-baseline.py` restored the byte-for-byte form (prettier's `format` gate
  only covers `**/*.ts`). Readings from the green run: `coverage:gate` 536 files × 4 dimensions,
  31 exempt, 0 ratcheted (playground 77 files stat 99.80 / branch 99.46 / func 99.60 / line
  99.86); tools pytest 4,948 passed / 54 skipped / 331 subtests; `guard:entry` all entries hold
  (the playground portable entry is 67 files / 858,339 B, inside the 848 KiB budget); `guard:bundle`
  every package `+0`; `guard:install` 8 packages, 1,725 files, 6,922 KiB (playground 240 / 701
  KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples / 97/97 contract options / 24
  specifiers; `corpus:census` read 324.81 / assemble 1883.3 / stored 2131.1 ms / ratio 0.17x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. SOTA position
  unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep
  4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed spend
  ¥1,100.323819.

## 52. Status after round 247

- **Document shape.** An object property may now carry `inverseOf` and `disjointWith`, each a list
  of declared object property ids. `ReasoningProperty` gains `inverseOf?` / `disjointWith?`
  (present only when non-empty, symmetric and sorted by code point) and the reading gains
  `propertyClashes`, always present and empty when no assertion is carried by two disjoint
  properties, as `{ properties: [first, second], individuals: [subject, object] }` with the
  properties sorted and the shared assertion's subject then object kept in that order (both are
  `sameAs` group roots). An `inverseOf` or `disjointWith` entry on a datatype property or one that
  names no declared object property is a named error.
- **Rules.** `inverseOf` reads `prp-inv1` and `prp-inv2` (OWL 2 Profiles §4.3 Table 5): an
  assertion `(x, p, y)` entails `(y, q, x)` for each inverse `q`, and the reverse facts join the
  same inner fixpoint as super-properties and chains, so they also feed `prp-spo1`, `prp-spo2` and
  the domain and range types; a self-inverse property reverses its own assertions. `disjointWith`
  reads `prp-pdw`: an assertion `(x, p, y)` and an assertion `(x, q, y)` for two disjoint
  properties (including a self-disjoint property) is reported in `propertyClashes` rather than
  refused; the pair is directional, so `(x, p, y)` with `(y, q, x)` is not a clash. Both links are
  made symmetric in the reading, so a one-sided document lists each end on the other.
- **Import.** `owl:inverseOf` and `owl:propertyDisjointWith` between two surviving object
  properties are written on both ends; a triple naming a datatype property, a dropped property or
  a non-property stays in `ignored`. An `owl:AllDisjointProperties` node whose `owl:members` list
  resolves to `rdf:nil` with at least two surviving object property members expands to pairwise
  `disjointWith` statements (`prp-adp`), with the resolved list triples counted as read; a class or
  datatype member, a one-member list, a dangling list and a list on a node not typed
  `owl:AllDisjointProperties` stay in `ignored`.
- **View.** Each property prints `pg-inverse-of` (`inverse p1, p2`) and `pg-disjoint-with`
  (`disjoint q1, q2`), a new `pg-property-clashes` list prints one `pg-property-clash` line per
  clash (`a and b are related by both p and q, which are disjoint properties` / `relate by p,
  which is disjoint with itself`), the summary panel gains a `property clashes` metric after
  `equalities` and its `contradicted` badge also fires on a property clash. Everything is escaped
  and a reading without these fields prints none of these nodes.
- **Correction.** `cortex-core`'s `sh:targetSubjectsOf` and `sh:targetObjectsOf` were already
  implemented and covered by the SHACL 1.2 core suite (173/173 cases, `guard:shacl --suite
  core12`); the round-246 note that listed them as missing was wrong. `sh:target` and `sh:js`
  remain absent (superseded in round 252: `sh:target` is implemented as SPARQL custom targets,
  leaving `sh:js` alone, §57).
- **Tests.** `reasoning.test.ts` 50→59 (inverse reversal on both directions and symmetric links,
  chain closure through an inverse fact, self-inverse, disjoint clash on one ordered pair with the
  reverse left alone, self-disjoint property, clash across merged groups, no-clash shapes, four-key
  sort order, nine named refusals), `ontology-source.test.ts` 24→26 (Turtle `owl:inverseOf` /
  `owl:propertyDisjointWith` / `owl:AllDisjointProperties` import and reasoning readback with
  `ignored` 0; malformed axioms in `ignored`), `reasoning-view.test.ts` 17→18 (links, both clash
  sentences, metric and badge, escaped ids), `qa-reasoning-routes.test.ts` 21→22 (uploaded Turtle
  with inverse and disjoint properties). The package is 1,060 tests in 86 files (+13); the whole
  tree is 13,163 tests in 720 files. `reasoning.ts`, `ontology-source.ts` and `reasoning-view.ts`
  are 100/100/100/100 on the package run (`portal.ts` unchanged at its existing 99.00 / 98.58 /
  98.40 / 99.02).
- **Gates.** Export census: `ReasoningPropertyClash` is declared in `src/reasoning.ts` and
  consumed by `portal.ts`, so it has a non-test caller; totals 3,923 exports / 2,352 with a caller
  / 1,571 orphans in 36 groups (`playground-surface` stays at 215), baseline rebuilt with a
  round-247 sentence in the rationale. Release-candidate evidence re-emitted after prettier and
  build and matching: 8 packages, 31 gates, publishable; `cortex-playground` 240 files /
  3,134,046 B / `a1d59389949b4fb6…`; `cortex-io` and `cortex-core` unchanged. The portable root
  entry grows to 871,553 B (851.1 KiB), so the budget is re-derived by the 1.08 rule to 919 KiB
  (851.1 × 1.08 = 919.2) with the arithmetic recorded in `tools/entry-guard.mjs`. Full
  `pnpm check` exit 0 in 12m57s on the first run. Readings: `coverage:gate` 536 files × 4
  dimensions, 31 exempt, 0 ratcheted (playground 77 files stat 99.79 / branch 99.45 / func 99.60 /
  line 99.85); tools pytest 4,948 passed / 54 skipped / 331 subtests; `guard:entry` all entries
  hold (playground portable entry 67 files / 871,553 B inside 919 KiB); `guard:bundle` every
  package `+0`; `guard:install` 8 packages, 1,725 files, 6,929 KiB (playground 240 / 708 KiB, io
  360 / 956 KiB); `manual:check` 12 pages / 114 examples / 97/97 contract options / 24 specifiers;
  `corpus:census` read 283.53 / assemble 1777.89 / stored 2026.27 ms / ratio 0.16x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. SOTA position
  unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep
  4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed spend
  ¥1,100.323819.

## 53. Status after round 248

- **Document shape.** An object property may carry `symmetric`, `transitive`, `asymmetric` and
  `irreflexive` boolean flags (absent when false; a non-boolean value or any of them on a datatype
  property is a named error). `ReasoningProperty` gains the four optional true flags, and the
  reading gains `propertyViolations`, always present and empty when no assertion violates an
  asymmetric or irreflexive property, as `{ property, rule: 'prp-asyp' | 'prp-irp', individuals }`
  sorted by property, rule then pair.
- **Rules.** `symmetric: true` reads `prp-symp` and `transitive: true` reads `prp-trp` (W3C OWL 2
  Profiles §4.3 Table 5): a symmetric assertion entails its reverse and a transitive property
  chains `(x, p, y)` with `(y, p, z)` into `(x, p, z)`, both closed to a fixpoint in the same inner
  loop as super-properties, chains and inverses, so the new facts also feed `prp-spo1`, `prp-spo2`
  and the domain and range types. `asymmetric: true` reads `prp-asyp` and `irreflexive: true` reads
  `prp-irp`; both are inconsistency rules reported rather than refused: an asymmetric property
  asserted in both directions (a self-loop counts as both) once as the unordered pair sorted by
  code point, an irreflexive property asserted on itself as `[x, x]`, and a self-loop of a property
  that is both reported under each rule. Violations are read on the `sameAs` group roots of the
  closed fact store.
- **Import.** `rdf:type owl:SymmetricProperty`, `owl:TransitiveProperty`, `owl:AsymmetricProperty`
  and `owl:IrreflexiveProperty` set the matching flag on a surviving object property and count as
  read; on a datatype property or a dropped property the triple stays in `ignored`. All six
  characteristics are read through one `Characteristic` table. `owl:ReflexiveProperty` has no
  Table 5 rule and is not read.
- **View.** Each property prints `pg-symmetric` (`symmetric`), `pg-transitive` (`transitive`),
  `pg-asymmetric` (`asymmetric`) and `pg-irreflexive` (`irreflexive`) markers, a new
  `pg-property-violations` list prints one `pg-property-violation` line per violation (`a and b
  are related by p in both directions, which is asymmetric` / `a and a are related by p, which is
  irreflexive`), the summary panel gains a `property violations` metric after `property clashes`
  and its `contradicted` badge also fires on a violation. Everything is escaped and a reading
  without these fields prints none of these nodes.
- **Tests.** `reasoning.test.ts` 59→67 (symmetric and transitive closure, propagation to a
  super-property and transitive related closure with domain and range types, asymmetric both
  directions plus a self-loop and a single quiet direction, irreflexive self-loop, both rules on
  one property with the sort order, symmetric plus asymmetric clash, false flags read as absent,
  eight named refusals), `ontology-source.test.ts` 26→28 (Turtle `owl:SymmetricProperty`,
  `owl:TransitiveProperty`, `owl:AsymmetricProperty` and `owl:IrreflexiveProperty` import and
  reasoning readback with `ignored` 0; characteristics on a datatype property left in `ignored`,
  including a second object property for the same characteristic), `reasoning-view.test.ts` 18→19
  (four markers, both violation sentences, metric and badge, escaped ids),
  `qa-reasoning-routes.test.ts` 22→23 (uploaded Turtle with the four characteristics). The package
  is 1,072 tests in 86 files (+12); the whole tree is 13,175 tests in 720 files. `reasoning.ts`,
  `ontology-source.ts` and `reasoning-view.ts` are 100/100/100/100 on the package run (`portal.ts`
  unchanged at 99.00 / 98.58 / 98.40 / 99.02).
- **Gates.** Export census: `ReasoningPropertyViolation` is declared in `src/reasoning.ts` and
  consumed by `portal.ts`, so it has a non-test caller; totals 3,924 exports / 2,354 with a caller
  / 1,570 orphans in 36 groups (`playground-surface` stays at 215), baseline rebuilt with a
  round-248 sentence in the rationale. Release-candidate evidence re-emitted after prettier and
  build and matching: 8 packages, 31 gates, publishable; `cortex-playground` 240 files /
  3,164,266 B / `af03d119a342a646…`; `cortex-io` and `cortex-core` unchanged. The portable root
  entry is 882,022 B inside the 919 KiB budget, so no budget change. Full `pnpm check` exit 0 in
  13m00s on the first run. Readings: `coverage:gate` 536 files × 4 dimensions, 31 exempt, 0
  ratcheted (playground 77 files stat 99.81 / branch 99.48 / func 99.61 / line 99.87); tools
  pytest 4,948 passed / 54 skipped / 331 subtests; `guard:entry` all entries hold; `guard:bundle`
  every package `+0`; `guard:install` 8 packages, 1,725 files, 6,934 KiB (playground 240 / 713
  KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples / 97/97 contract options / 24
  specifiers; `corpus:census` read 302.34 / assemble 1833.28 / stored 2051.03 ms / ratio 0.16x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. SOTA position
  unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep
  4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed spend
  ¥1,100.323819.

## 54. Status after round 249

- **Document shape.** An object property may carry `equivalentProperty` (a list of declared object
  property ids, symmetric on output, absent when empty); a document may carry
  `negativeAssertions: [{ source, property, target }]` (absent when empty). A property with an
  `equivalentProperty` on a datatype property or naming no declared object property, a negative
  assertion whose property is not a declared object property or whose ends name no declared
  individuals, a non-array `negativeAssertions` and an entry without non-blank ids are named
  errors. The reading gains `negativeAssertions`, always present, deduplicated and sorted by
  source, property then target.
- **Rules.** `equivalentProperty` reads `prp-eqp1` and `prp-eqp2` (W3C OWL 2 Profiles §4.3 Table
  5): `(x, p, y)` entails `(x, q, y)` for every equivalent `q`, the link table is symmetric so a
  one-sided statement works both ways, and the copied facts join the same inner fixpoint as
  super-properties, chains, inverses, the four characteristics and the negative checks.
  `negativeAssertions` reads `prp-npa1`: when the closed fact store relates the source's and the
  target's `sameAs` group roots by the property — stated, merged, inherited or copied through an
  equivalent property — the denial is reported in `propertyViolations` as
  `{ property, rule: 'prp-npa1', individuals: [source, target] }`; a denial whose pair is absent
  reports nothing. `prp-npa2` (`owl:targetValue`) is not read because literal values are not part
  of the document.
- **Import.** `owl:equivalentProperty` between two surviving object properties is read on both
  ends and counts as read; a triple naming a datatype property, a dropped property or a
  non-property stays in `ignored`. An `owl:NegativePropertyAssertion` node whose
  `owl:sourceIndividual`, `owl:assertionProperty` and `owl:targetIndividual` name two non-entity
  resources and one surviving object property becomes a `negativeAssertions` entry, declares both
  individuals and counts its four structural triples as read; a node with `owl:targetValue`, a
  missing component, an entity end or a non-object property stays out of the document and its
  triples stay in `ignored`. With `prp-eqp1/2` and `prp-npa1` read, the portal reasoning page
  covers 18 of the 20 Table 5 property rules (`prp-ap` is a tautology; `prp-npa2` is the literal
  denial not represented here).
- **View.** Each property prints an `equivalent …` marker `pg-equivalent-property` after the
  inverse and disjoint markers, the summary panel gains a `negative assertions`
  metric after `property violations` and its `contradicted` badge already fires on the new
  violation, a `pg-negative-assertions` list prints one `pg-negative-assertion` line per stated
  denial (`source property target is denied`), and the `pg-property-violation` line reads `a and
  b are related by p, which a negative property assertion denies`. Everything is escaped and a
  reading without these fields prints none of these nodes.
- **Tests.** `reasoning.test.ts` 67→74 (equivalence copies both directions, feeds a
  super-property and reports inferred facts; self-equivalence stays legal; three named refusals;
  denial contradicted by a stated fact, through an equivalent property and on `sameAs` group
  roots with a quiet absent pair; five malformed-negative refusals), `ontology-source.test.ts`
  28→31 (Turtle `owl:equivalentProperty` bilateral import with dropped, datatype and non-object
  ends in `ignored` = 3; valid `owl:NegativePropertyAssertion` import and `prp-npa1` readback with
  `ignored` = 0; mixed fixture with `owl:targetValue`, datatype property, entity end, missing
  target, literal target, dropped property and duplicate nodes leaving one deduplicated entry and
  `ignored` = 23), `reasoning-view.test.ts` 19→20 (metric, contradiction badge, equivalent marker,
  both denial lines and escaped ids), `qa-reasoning-routes.test.ts` 23→24 (uploaded Turtle with
  equivalent properties and two negative assertions, one contradicted). The package is 1,084
  tests in 86 files (+12); the whole tree is 13,187 tests in 720 files. `reasoning.ts`,
  `ontology-source.ts` and `reasoning-view.ts` are 100/100/100/100 on the package run (`portal.ts`
  at 99.03 / 98.63 / 98.44 / 99.05).
- **Gates.** Export census: `ReasoningNegativeAssertion` is declared in `src/reasoning.ts` and
  consumed by `portal.ts`, so it has a non-test caller; totals 3,925 exports / 2,355 with a caller
  / 1,570 orphans in 36 groups (`playground-surface` stays at 215), baseline rebuilt with a
  round-249 sentence in the rationale. Release-candidate evidence re-emitted after prettier and
  build and matching: 8 packages, 31 gates, publishable; `cortex-playground` 240 files /
  3,203,178 B / `b9b1b78557db7c40…`; `cortex-io` and `cortex-core` unchanged. The portable root
  entry is 895,040 B inside the 919 KiB budget, so no budget change. Full `pnpm check` exit 0 in
  13m13s on the first run. Readings: `coverage:gate` 536 files × 4 dimensions, 31 exempt, 0
  ratcheted (playground 77 files stat 99.81 / branch 99.49 / func 99.61 / line 99.87); tools
  pytest 4,948 passed / 54 skipped / 331 subtests in 488.42s; `guard:entry` all entries hold;
  `guard:bundle` every package `+0`; `guard:install` 8 packages, 1,725 files, 6,941 KiB
  (playground 240 / 720 KiB, io 360 / 956 KiB); `manual:check` 12 pages / 114 examples / 97/97
  contract options / 24 specifiers; `corpus:census` read 314.23 / assemble 2044.06 / stored
  2165.24 ms / ratio 0.15x; `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents;
  `format` passes. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs
  MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0,
  cumulative confirmed spend ¥1,100.323819.

## 55. Status after round 250

- **Document shape.** A document may carry `restrictions: [{ id, kind: 'hasValue' | 'someValuesFrom' |
  'allValuesFrom', onProperty, value?, onClass?, subClassOf?, equivalentClass? }]` (absent when empty).
  `hasValue` names a declared individual in `value`; `someValuesFrom` and `allValuesFrom` name a
  non-blank class operand in `onClass` (a named class, a class expression or another restriction);
  `onProperty` must be a declared object property and `id` must not repeat a class or an expression
  id. Malformed entries and out-of-range ends are named errors. A restriction id is an anonymous
  class term: it joins `sup`, `nodeOf`, `referenced`, the definition renderer and the `disjointWith`
  refusal alongside the expressions, so a class may list it in `subClassOf`/`equivalentClass` and a
  filler may itself be a restriction. The reading gains `restrictionCount`, always present.
- **Rules.** W3C OWL 2 Profiles §4.3 Table 6 "The Semantics of Classes": `cls-hv1`
  (`(u, rdf:type, R)` with `R = hasValue(p, a)` entails `(u, p, a)`), `cls-hv2` (a stated
  `(u, p, a)` gives `u` the type `R`), `cls-svf1` (a `someValuesFrom(p, C)` holder with a `p` value
  typed `C`), `cls-svf2` (`someValuesFrom(p, owl:Thing)` holds for any `p` value), and `cls-avf` (a
  holder of `allValuesFrom(p, C)` gives each `p` value the type `C`). `owl:Thing` is an implicit
  top class: it is never written into `types` and `allValuesFrom(p, owl:Thing)` adds nothing. Type
  closure (`closeTypes`) runs to a fixpoint over the fact store (asserted types plus `sup`, domain
  and range, then the four type rules), and the outer `rulesGrowth` loop re-runs the fact closure
  whenever `cls-hv1` adds a fact, so derived facts feed super-properties, chains, inverses,
  characteristics, equivalent properties and every consistency check, and derived types feed
  disjointness, equalities, keys, negative assertions and asymmetries. `cls-maxc1`/`cls-maxc2`,
  `cls-maxqc1..4` and `cls-oo` are not read.
- **Import.** A blank node carrying `owl:onProperty` and exactly one of `owl:hasValue`,
  `owl:someValuesFrom` or `owl:allValuesFrom` becomes a restriction with the structural id
  `expr:hasValue(p, a)` / `expr:someValuesFrom(p, C)` / `expr:allValuesFrom(p, C)`; fillers may be
  named class IRIs or nested expression/restriction blank nodes. `onProperty` must be a declared
  object property with a single domain and a single range, decided by a syntax pre-scan before any
  expression is built (`usableRestrictionProperties`); a `hasValue` filler must be a named IRI that
  is neither a declared class nor a declared property, and it is declared as an individual. The
  structural triples (`rdf:type` `owl:Restriction` or `owl:Class`, `owl:onProperty`, the filler
  predicate) count as read; a missing or doubled property, a doubled or literal filler, a datatype
  or dropped property, a class-valued `hasValue`, a non-expression blank filler and a self-loop
  stay in `ignored`. The document gains `restrictions` and the summary gains a `restrictions`
  count; `isEntity` recognises restriction ids.
- **View.** The reasoning summary gains a `restrictions` metric after `expressions`, the ontology
  source panel gains the same metric in the same position, and class definitions render `∃p.C`,
  `∀p.C` and `∃p.{a}` through the existing escaped `pg-definition` renderer. A document without
  restrictions prints none of these nodes.
- **Tests.** `reasoning.test.ts` 74→78 (hasValue deriving a fact, a type and the `cls-hv2` direction,
  some/all with `owl:Thing`, nested fillers and the cyclic definition `∃p.∃p.R1`, quiet properties
  adding no fact, ten named refusals, restriction wiring into classes, equivalence, subsumption,
  duplicates and `undeclared` ends), `ontology-source.test.ts` 31→34 (Turtle with three
  restrictions, a nested/malformed fixture with self-loop and literal filler leaving `ignored` = 34,
  a shared `owl:Restriction, owl:Class` node), `reasoning-view.test.ts` 20→21 (both metrics and
  escaped definitions), `qa-reasoning-routes.test.ts` 24→25 (uploaded Turtle with two restrictions
  and an inferred fact). The package is 1,093 tests in 86 files (+9); the whole tree is 13,196
  tests in 720 files. `reasoning.ts`, `ontology-source.ts` and `reasoning-view.ts` are
  100/100/100/100 on the package run (`portal.ts` 99.03 / 98.63 / 98.44 / 99.05).
- **Gates.** Export census: 3,925 exports / 2,355 with a caller / 1,570 orphans in 36 groups
  (`playground-surface` stays at 215), baseline rationale gains the round-250 sentence. Release
  candidate re-emitted after prettier and build and matching: 8 packages, 31 gates, publishable;
  `cortex-playground` 240 files / 3,264,405 B / `3606711277b2f5d8…`; `cortex-io` and `cortex-core`
  unchanged. The portable root entry is 914,893 B inside the 919 KiB budget (941,056 B), so no
  budget change. Full `pnpm check` exit 0 in 13m36s on the first run. Readings: `coverage:gate` 536
  files × 4 dimensions, 31 exempt, 0 ratcheted (playground 77 files stat 99.81 / branch 99.5 /
  func 99.61 / line 99.87); tools pytest 4,948 passed / 54 skipped / 331 subtests in 499.28s;
  `guard:entry` all entries hold; `guard:bundle` every package `+0`; `guard:install` 8 packages,
  1,725 files, 6,952 KiB (playground 240 / 731 KiB, io 360 / 956 KiB); `manual:check` 12 pages /
  114 examples / 97/97 contract options / 24 specifiers; `corpus:census` read 291.04 / assemble
  1924.14 / stored 2069.47 ms / ratio 0.15x; `docs:crosscheck` 84 of 85 with 1 skipped over 416
  documents; `format` passes. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR`
  89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost
  ¥0, cumulative confirmed spend ¥1,100.323819.

## 56. Status after round 251

- **Document shape.** `restrictions[].kind` now reads all five property-restriction kinds:
  `hasValue`, `someValuesFrom`, `allValuesFrom`, `maxCardinality` and
  `maxQualifiedCardinality`. The two cardinality kinds carry `cardinality: 0 | 1`;
  `maxCardinality` takes no `onClass` (it reads the top class internally, the same semantics as
  the qualified form with `owl:Thing`), while `maxQualifiedCardinality` requires a non-blank
  `onClass` (a named class, an expression id, another restriction id or `owl:Thing`). A
  cardinality missing or outside `0`/`1` and a qualified restriction without `onClass` are named
  refusals, and the kind refusal names all five kinds. A class entry may carry `oneOf`, a list of
  declared individual ids deduplicated and sorted by code point; a member naming no declared
  individual is a named refusal. `renderExpression` renders `owl:Thing`, `≤0 p`, `≤1 p` and
  `≤1 p.C`, and each class's definition text appends `{a, b}` for its enumeration.
- **Rules.** The remaining seven rules of W3C OWL 2 Profiles §4.3 Table 6. `cls-maxc1`
  (unqualified), `cls-maxqc1` (qualified, the value belongs to the filler) and `cls-maxqc2`
  (`owl:Thing`) report every refused value in `cardinalityClashes` as `{ restriction, rule,
  property, individual, value }`, sorted by restriction, individual then value; the reading is
  always present and marks the model `contradicted`. `cls-maxc2`, `cls-maxqc3` and `cls-maxqc4`
  equate the values of a one-cardinality restriction inside the outer `rulesGrowth` loop after
  `prp-key`, through the same `recordMerge` path as the property equality rules, so the derived
  pair lands in `inferredEqualities` with `rule` extended to these three names and `via` set to
  the restriction id, and the merged groups rebuild facts and types until no further equality
  appears; a derived equality that contradicts a stated `differentFrom` reaches `equalityClashes`.
  `cls-oo` types every member of a class's `oneOf` with that class inside `closeTypes`, so the
  derived type feeds domain/range, disjointness, keys, cardinalities and negative assertions like
  any other type. The restriction loop skips the two cardinality kinds, and `owl:Thing` is never
  written into reported `types`.
- **Import.** New constants `OWL_MAX_CARDINALITY`, `OWL_MAX_QUALIFIED_CARDINALITY`,
  `OWL_ON_CLASS` and `OWL_ONE_OF`. A restriction node carrying `owl:onProperty` beside
  `owl:maxCardinality` or `owl:maxQualifiedCardinality` reads the cardinality literal as `0` or
  `1` (structured as `objectKind: 'literal'`, literal-integer datatype in this registry), becoming
  the structural id `expr:maxCardinality(p, 0)` or `expr:maxQualifiedCardinality(p, C, 1)`; a
  literal or non-`0`/`1` cardinality, an `owl:onClass` beside `maxCardinality`, missing or doubled
  `owl:onClass` beside `maxQualifiedCardinality`, and a class that resolves to a literal stay in
  `ignored`. `owl:onClass` and the cardinality predicate count as read. The class-operand helper
  accepts a named class, a blank nested expression or restriction, and `owl:Thing`. An
  `owl:oneOf` RDF list on a declared named class whose resolved, non-empty list holds only named
  non-entity resources becomes that class's `oneOf` (single candidate per class), declares every
  member as an individual and counts the list triples as read; an undeclared or blank subject, a
  second candidate, an empty/dangling/looping list and an entity member stay in `ignored`. The
  individual-declaration block now runs before the classes are built so enumerated members exist
  when classes are assembled. File-header documentation gained the restriction-and-enumeration
  section.
- **View.** `reasoning-view.ts` inserts the `cardinality clashes` metric between `property
  violations` and `negative assertions`, and `contradicted` now also fires on a non-empty
  `cardinalityClashes`. `portal.ts` carries `pg-cardinality-clashes` / `pg-cardinality-clash`
  rows sorted like the reading, with the two sentences (`cls-maxqc1` names the filler class, the
  other two name the property), after property violations and before negative assertions, and
  renders definitions `≤n p`, `≤n p.C` and `{a, b}` escaped through `pg-definition`. The public
  barrel exports `ReasoningCardinalityClash`.
- **Tests.** `reasoning.test.ts` 78→83 (one-cardinality equality for `cls-maxc2`, `cls-maxqc3` and
  `cls-maxqc4` with a same-property second restriction, a single-value holder and a holder with no
  facts; zero-cardinality clashes `cls-maxc1`, `cls-maxqc1` and `cls-maxqc2` sorted; `cls-oo`
  typing, contradiction, enumeration render and an undirected class; nested cardinality operand;
  four named refusals), `ontology-source.test.ts` 34→36 (Turtle with two restrictions and a
  `Color` enumeration, and a malformed fixture with blank/mixed/doubled cardinality nodes,
  qualified-without-class, nested qualified restriction, enumerated classes, an entity member, a
  duplicate candidate and an empty list, `ignored` exact), `reasoning-view.test.ts` 21→22 (both
  metric positions and an escaped clash/equality/enumeration page) and `qa-reasoning-routes.test.ts`
  25→26 (uploaded Turtle with two restrictions and an enumeration, clash and equality lines, no
  raw `<script`). The package is 1,102 tests in 86 files (+9); the whole tree is 13,205 tests in
  720 files. `reasoning.ts`, `ontology-source.ts` and `reasoning-view.ts` are 100/100/100/100 on
  the package run (`portal.ts` 99.03 / 98.63 / 98.44 / 99.05).
- **Gates.** Export census: 3,926 exports / 2,356 with a caller / 1,570 orphans in 36 groups
  (`playground-surface` stays at 215 declaration sites; the new `ReasoningCardinalityClash` is
  consumed by `portal.ts`), baseline rationale gains the round-251 sentence. Release candidate
  re-emitted after prettier and build and matching: 8 packages, 31 gates, publishable;
  `cortex-playground` 240 files / 3,318,354 B / `231dd5f76fe87eaf…`; `cortex-io` and `cortex-core`
  unchanged. The portable root entry is 933,480 B inside the 919 KiB budget (941,056 B), so no
  budget change. Full `pnpm check` exit 0 in 13m11s on the first run. Readings: `coverage:gate`
  536 files × 4 dimensions, 31 exempt, 0 ratcheted (playground 77 files stat 99.82 / branch 99.52 /
  func 99.61 / line 99.87); tools pytest 4,948 passed / 54 skipped / 331 subtests in 497.27s;
  `guard:entry` all entries hold; `guard:bundle` every package `+0`; `guard:install` 8 packages,
  1,725 files, 6,962 KiB; `guard:assemble` 46 fields, 40 forwarded, 6 explained, 0 open;
  `guard:browser` 24 checks identical; `manual:check` 12 pages / 114 examples / 97/97 contract
  options / 24 specifiers; `corpus:census` read 343.97 / assemble 2003.57 / stored 2161.02 ms /
  ratio 0.17x; `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. SOTA
  position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947
  vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed spend
  ¥1,100.323819.

## 57. Status after round 252

- **Document shape.** `ShapeTarget` gains a `sparql` member: `{ kind: 'sparql', query, bindings?,
  problem? }`. `readShapesGraph` reads `sh:target` values as W3C SHACL-AF §3 custom targets. A
  literal or triple-term value is ignored as `value is not a node`; a target node with no
  `rdf:type` is ignored as `custom target has no rdf:type`; a node typed by something other than
  `sh:SPARQLTarget` or a declared `sh:SPARQLTargetType` is ignored naming its types. A
  `sh:SPARQLTarget` takes exactly one literal `sh:select`; a `sh:SPARQLTargetType` adds
  `sh:parameter` nodes whose `sh:path` is an IRI with a valid variable local name and an optional
  `sh:optional`, inherited along the `rdfs:subClassOf` closure. Prefixes are folded from
  `sh:prefixes` into `PREFIX` lines, forbidden query clauses (`MINUS`, `SERVICE`, `VALUES`,
  `AS ?this`, `$shapesGraph`, `$currentShape`) are refused, and malformed declarations become
  read-time `problem`s on the target. Parameter values are pre-bound into the `QueryPort` request;
  a repeated or blank-node value is a problem, a missing required parameter skips the target with
  no focus nodes and no failure, a missing optional parameter stays unbound and is omitted from
  `bindings`, and a parameterless target type runs with no `bindings` field. Target nodes and
  parameter nodes are removed from the shape roots so their `sh:select`/`sh:path` statements are
  not read as property shapes.
- **Evaluation.** `targetNodes` calls the bound port with the target query, the data graph and
  `SHACL_SPARQL_MAX_ROWS`; rows bind `?this` as focus nodes, deduplicated and sorted. A missing
  port, a refusal (code and detail), an answer that is not SELECT and a row without `?this` each
  become a `ValidationReport.failures` entry naming the shape and force `conforms` false.
- **Census.** `UNREAD_FAMILIES` collapses to one family, `sh:js` (JavaScript-based constraints are
  not implemented); `sh:target` left the census in this round. `cortex-memory`'s
  `ontologySupport().unreadFamilies` and its gate test now name the single family.
- **Import-free, no new dependency.** The feature runs over the existing `QueryPort` contract, so
  the portable entry size is unchanged at 933,480 B inside the 919 KiB budget (941,056 B).
- **Tests.** `ontology-sparql.test.ts` 42 → 50 (eight custom-target cases: focus selection with
  prefix folding and the data graph; parameter pre-binding through a subclass target type with an
  optional parameter; a parameterless type with duplicated sorted rows; a skipped target missing a
  required parameter; malformed and unsupported target declarations; malformed target-type
  parameters/selects/prefixes/queries; repeated and blank parameter values; and the missing-port /
  refusal / non-SELECT / no-`?this` failures). `ontology-shapes-reader.test.ts` moves `sh:target`
  from `unimplemented` into the `INTERPRETED` lock table and updates the per-shape counts;
  `ontology-gate.test.ts` expects `['sh:js']`; `shacl-sparql.test.ts` 19 → 21 (a
  `sh:SPARQLTarget` and a parameterised `sh:SPARQLTargetType` over the playground Oxigraph port).
  Core is 2,970 tests in 124 files; playground 1,104 tests in 86 files. `shapes.ts` coverage
  98.88 statements / 96.51 branches / 98.57 functions / 99.83 lines on the core package run; the
  five SHACL suite readings hold: core 98/98, core12 173/173, sparql 23/23 (full 22), nodeexpr
  284/284, rules 49/49, all with 0 blocked.
- **Gates.** Export census: 3,926 exports / 2,356 with a caller / 1,570 orphans in 36 groups
  (`ontology-public-surface` declaration sites unchanged; only `shapes.ts` line numbers moved),
  baseline rationale gains the round-252 sentence. Release candidate re-emitted after prettier and
  build and matching: 8 packages, 31 gates, publishable; `cortex-core` 396 files / 5,260,604 B /
  `947beb97311a500f…`; `cortex-playground` 240 files / 3,318,490 B / `f116b9fc463a63d3…`;
  `cortex-io` unchanged in source and re-emitted at 360 files / 4,076,654 B. The portable root
  entry is 933,480 B inside the 919 KiB budget (941,056 B), so no budget change; the core
  `./ontology` browser bundle moves 102,375 → 103,220 B gzip (+845) and the recorded baseline was
  updated with `--write`. Full `pnpm check` exit 0 in 14m10s on the first run. Readings:
  `coverage:gate` 536 files × 4 dimensions, 31 exempt, 0 ratcheted (core 121 files stat 99.60 /
  branch 98.52 / func 99.77 / line 99.87; playground 77 files stat 99.82 / branch 99.52 / func
  99.61 / line 99.87); tools pytest 4,948 passed / 54 skipped / 331 subtests in 533.15s;
  `guard:entry` all entries hold; `guard:bundle` every other subpath `+0`; `guard:install` 8
  packages, 1,725 files, 6,967 KiB; `guard:assemble` 46 fields, 40 forwarded, 6 explained, 0 open;
  `guard:browser` 24 checks identical; `manual:check` 12 pages / 114 examples / 97/97 contract
  options / 24 specifiers; `corpus:census` read 366.6 / assemble 2275.21 / stored 2449.49 ms /
  ratio 0.16x; `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes; the
  whole tree is 13,215 tests in 720 files. SOTA position unchanged (`S1` 94.55% vs Maximem Synap
  95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656);
  round cost ¥0, cumulative confirmed spend ¥1,100.323819.

## 58. Status after round 253

- **Document shape.** `SparqlConstraint` and `CustomValidator` carry `annotations?`: the
  `sh:resultAnnotation` rows read off the node that owns the `sh:select` triple (SHACL-AF §4,
  restated by the SHACL 1.2 SPARQL draft as optional support). Each row keeps the annotation
  property IRI, the SPARQL variable name and the sorted `sh:annotationValue` defaults;
  `ValidationResult` carries the materialised pairs as `annotations?`. The two helper types stay
  module-private, so the public surface gains no exported name.
- **Syntax rules.** Each annotation node has exactly one IRI `sh:annotationProperty`, at most one
  `sh:annotationVarName` as an `xsd:string` literal, and any number of `sh:annotationValue`
  terms. The variable name defaults to the local name of the annotation property after the last
  `#` or `/`. A literal or triple-term `sh:resultAnnotation`, a missing / repeated / non-IRI
  property, a second variable name, a non-string or non-variable name and a property with no usable
  local name each become a named read-time problem on the constraint or validator, which
  `validateShapes` reports in `failures` with `conforms` false.
- **Application.** For every solution row the result copies the binding of the declared variable,
  or every `sh:annotationValue` default when that variable is unbound (`sh:annotationValue` is a
  default, not an alternative to the variable). A custom ASK validator has one outcome rather than
  a result set, and reads its annotations from the pre-bound bindings its query ran with. Rows are
  deduplicated and ordered by property then term. The suite comparison projection ignores them,
  because no W3C suite carries an annotation.
- **Report graph and portal.** `reportQuads` writes every annotation as a triple on the result's
  blank node and folds the pairs into that node's content-addressed label (two results that differ
  only in annotations stay two nodes; a report without annotations gets the same labels as
  before). The portal prints the rows on the result item, text through `termText`, and the summary
  gains a `result annotations` metric when any result carries one.
- **Census.** A shape that is its own `sh:sparql` constraint records `sh:resultAnnotation` as
  interpreted, so the unread census keeps naming `sh:js` alone.
- **Tests.** `ontology-sparql.test.ts` 50 → 57 (bound variable plus sorted defaults; `#` and `/`
  local-name defaults; absent and repeated declarations; eight malformed annotations; a custom
  SELECT validator reading a pre-bound parameter; a custom ASK validator; a self-referencing
  constraint); `ontology-report-rdf.test.ts` 7 → 10 (annotation triples, two results apart by
  annotation alone, no triple when none); `shacl-sparql.test.ts` 21 → 23 (Oxigraph end to end and
  the exported report graph); `validation-view.test.ts` 17 → 19 (summary metric and escaped row).
  Core is 2,980 tests in 124 files, playground 1,108 tests in 86 files. `shapes.ts` coverage
  98.86 statements / 96.61 branches / 98.61 functions / 99.83 lines; `report-rdf.ts` 100 across
  the board; the five SHACL suite readings hold (core 98/98, core12 173/173, sparql 23/23 full 22,
  nodeexpr 284/284, rules 49/49, blocked 0).
- **Gates.** Export census unchanged at 3,926 exports / 2,356 with a caller / 1,570 orphans, no new
  orphan; release candidate re-emitted and matching (8 packages, 31 gates, publishable):
  `cortex-core` 396 files / 5,279,287 B / `b88cf7440c2f2590842d…`, `cortex-playground` 240 files /
  3,321,546 B / `4d874a373bb33e7f83b0…`, `cortex-io` 360 files / 4,076,654 B unchanged. Portable
  root entry 933,480 → 934,469 B inside the 919 KiB budget (941,056 B), so no budget change; core
  `./ontology` browser bundle 103,220 → 103,869 B gzip (+649) and the recorded baseline moved with
  `--write`. Full `pnpm check` exit 0 in 17m58s: `coverage:gate` 536 files × 4 dimensions, 31
  exempt, 0 ratcheted (core 121 files 99.59 / 98.53 / 99.77 / 99.87; playground 77 files 99.82 /
  99.52 / 99.61 / 99.87); tools pytest 4,948 passed / 54 skipped / 331 subtests in 658.61s;
  `guard:entry` all entries hold; `guard:bundle` every subpath `+0`; `guard:install` 8 packages,
  1,725 files, 6,971 KiB; `guard:assemble` 46 fields, 40 forwarded, 6 explained, 0 open;
  `guard:browser` 24 checks identical; `manual:check` 12 pages / 114 examples / 97/97 options /
  24 specifiers; `corpus:census` read 474.99 / assemble 2776.88 / stored 3087.57 ms / ratio 0.17x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes; whole tree 13,229
  tests in 720 files. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs
  MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0,
  cumulative confirmed spend ¥1,100.323819.

## 59. Status after round 254

- **Port.** `src/ontology/js-port.ts` publishes the SHACL-JS execution contract beside `QueryPort`:
  a `JsRequest` (`functionName`, `libraries` in execution order, `bindings` without the `$` sigil), a
  closed `JsResult` tree (boolean, string, object with `message`/`value`/`path`, array, other) and a
  `JsOutcome` that is either that tree or a refusal (`library`, `function`, `exception`,
  `unsupported`). The core still executes no JavaScript; a browser or Node host binds a `JsPort`.
- **Reading.** `sh:js` values are read by `readJsConstraint`: exactly one `sh:jsFunctionName` as a
  non-empty `xsd:string` literal, at least one `sh:jsLibrary`, `sh:jsLibraryURL` values typed
  `xsd:anyURI` or `xsd:string` (the note's syntax rule names `anyURI` while its own §6.1 example
  writes a plain literal). The library closure is flattened dependency-first with each URL once and
  a cycle is a named problem. `sh:message` on the constraint node and `sh:deactivated true` are
  honoured; a literal `sh:js` value is the `sh:js (value is not a node)` ignored row.
- **Evaluation.** `evaluateJs` calls the port once per focus node and value node with `{ this, value }`
  and maps the result by SHACL-JS §6.3: `false` is a violation on the value node, a string is a
  message, an object may carry `message` / `value` / a named-node `path` (node shapes only), an array
  contributes its members recursively, and anything else conforms. A missing port, a refusal and a
  malformed declaration are named `failures` with `conforms false`.
- **Census.** `IMPLEMENTED_COMPONENTS` grows 41 → 42 (`sh:JSConstraintComponent`) and
  `UNREAD_FAMILIES` becomes empty; the portal's `ontologySupport().unreadFamilies` is `[]`, while an
  uninterpreted `sh:` predicate keeps the generic `(not interpreted)` line in `ignored`.
- **Portal.** `/validate` reads a `sh:js` constraint; with no port bound the reading carries the
  named failure `sh:js on <shape> was not evaluated: no JavaScript port is bound` (the browser page
  stays script-free), and a malformed `sh:js` node is a named failure rather than an unread predicate.
- **Tests and gates.** Core 2,994 tests in 125 files (2,980 → +14: `ontology-js.test.ts` 12 new cases
  with a real `new Function` evaluator plus the updated reader and conformance fixtures);
  playground 1,108 → 1,110 (`validation.test.ts` 25 → 27); whole tree 13,229 → 13,245 in 721 files
  (counting the unchanged suites); `shapes.ts` coverage 98.91 / 96.55 / 98.65 / 99.84 and the package
  aggregate 121 files 99.59 / 98.50 / 99.77 / 99.87. The five SHACL suite readings hold (core 98/98,
  core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49, all blocked 0); export census
  3,930 / 2,358 / 1,572 in 36 groups (two new port types recorded in the baseline rationale); the
  capability ledger records 184 modules reached and 150 named by no row (183/149 → +1 for `js-port.ts`);
  `guard:entry` all entries hold (core `./ontology` closure 62 → 63 files, 1,123,621 → 1,143,569 B;
  playground portable root 67 files / 934,469 B ≤ 941,056 B); `guard:bundle` every subpath `+0` after
  the core `./ontology` baseline moved 103,869 → 104,507 B gzip (+638, +0.61%); `guard:install` 8
  packages, 1,728 files, 6,980 KiB; `guard:assemble` 46 fields, 40 forwarded, 6 explained, 0 open;
  `guard:browser` 24 checks identical; `manual:check` 12 pages / 114 examples / 97/97 options /
  24 specifiers; `corpus:census` read 402.14 / assemble 2720.96 / stored 3039.43 ms / ratio 0.15x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. `pnpm check` exits 0
  (13m17s plus 4m33s for the tail after the ledger was regenerated: `docs/PRODUCT-CAPABILITY-LEDGER.md`
  was the one gate that failed on the first pass, because a new reachable module moves the reported
  module census). SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog
  92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative
  confirmed spend ¥1,100.323819.

## 60. Status after round 255

- **Port.** `JsRequest` adds `purpose: 'constraint' | 'target'` and `data` — the `$data` data graph
  as quads — and `JsResult` adds `{ kind: 'nodes'; nodes: readonly Term[] }`. The same host-bound
  `JsPort` now serves SHACL-JS §6 constraints and §10 custom targets; no JavaScript runtime enters
  the core or the browser bundle.
- **Reading.** `readJsExecutable` is the executable grammar shared by `sh:js`, `sh:JSTarget` and
  `sh:JSTargetType` (one non-empty `xsd:string` `sh:jsFunctionName`, at least one `sh:jsLibrary`,
  dependency-first deduplicated URL closure, cycle as a named problem). `readTargetParameters` is
  shared by `sh:SPARQLTargetType` and `sh:JSTargetType` (`sh:parameter` / IRI `sh:path` /
  `sh:optional`); `discoverTargetTypes` collects both classes and inherits through
  `rdfs:subClassOf`; `readCustomTarget` reads a `sh:target` node typed `sh:JSTarget` (it runs its
  own executable) or an instance of a declared JS target type (it runs the type's executable with
  the instance's parameter values). An untyped target, or one whose type is neither SPARQL-based
  nor JavaScript-based, keeps its `ignored` census line with the updated wording `is not
  SPARQL-based or JavaScript-based`.
- **Evaluation.** `targetNodes` calls the port with `purpose: 'target'`, the parameter bindings
  sorted by name (JS targets accept blank node parameter values; SPARQL targets still refuse
  them) and the data graph, and turns the returned `nodes` into focus nodes deduplicated by term
  key. A missing required parameter skips the target (SHACL-AF §3.2, no failure); a repeated
  parameter, a malformed declaration or type, a missing port, a refusal and a result that is not a
  node list are named failures with `conforms false`. A constraint call that returns `nodes` is
  refused with `sh:js on <shape> returned a node list for a constraint call`.
- **Portal.** `/validate` reads a JS custom target; with no `JsPort` bound it reports the named
  failure `sh:target on <shape> was not evaluated: no JavaScript port is bound` (the browser page
  stays script-free). `sh:JSRule`, `sh:JSFunction` and `sh:JSValidator` remain unimplemented.
- **Tests and gates.** Core **3,005 tests in 125 files** (2,994 → +11: `ontology-js.test.ts`
  12 → 21, `ontology-shapes-reader.test.ts` 112 → 114, `ontology-sparql.test.ts` message
  updated); playground **1,111 tests in 86 files** (1,110 → +1); whole tree **13,257 in 721 files**
  (counting unchanged suites). `shapes.ts` coverage **98.93 / 96.68 / 98.23 / 99.84**, core
  aggregate 121 files **99.60 / 98.51 / 99.72 / 99.87**. Five SHACL suite readings hold (core
  98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49, blocked 0); export
  census unchanged at 3,930 / 2,358 / 1,572 in 36 groups; capability ledger unchanged at 184
  reached / 150 named by none. `guard:entry` holds (core `./ontology` closure 63 files,
  1,143,569 → 1,150,782 B; playground portable root 67 files / 934,469 B ≤ 941,056 B);
  `guard:bundle` every subpath `+0` after the core `./ontology` baseline moved 104,507 → 104,780 B
  gzip (+273, +0.26%); `guard:install` 8 packages, 1,728 files, 6,984 KiB; `guard:assemble` 46
  fields / 40 forwarded / 6 explained / 0 open; `guard:browser` 24 checks; `manual:check` 12
  pages / 114 examples / 97/97 options / 24 specifiers; `corpus:census` read 454.39 / assemble
  2,907.44 / stored 3,255.06 ms / ratio 0.16x; `docs:crosscheck` 84 of 85 with 1 skipped over 416
  documents; `format` passes. `pnpm check` exits 0 on the first pass (17m52s); tools pytest 4,948
  passed / 54 skipped / 331 subtests (651.90s). SOTA position unchanged (`S1` 94.55% vs Maximem
  Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+`
  0.9656); round cost ¥0, cumulative confirmed spend ¥1,100.323819.

## 61. Status after round 256

- **Port.** `JsRequest.purpose` is now `'constraint' | 'target' | 'rule'` and `JsResult` gains the
  closed `{ kind: 'triples'; triples: readonly (readonly [Term, Term, Term])[] }`. The same
  host-bound `JsPort` serves SHACL-JS §6 constraints, §10 custom targets and §9 rules; no JavaScript
  runtime enters the core or the browser bundle.
- **Reading.** A rule node typed `sh:JSRule` is read with the shared `readJsExecutable` (exactly one
  non-empty `xsd:string` `sh:jsFunctionName`, at least one `sh:jsLibrary`, dependency-first
  deduplicated closure, cycle as a named problem) into `ShaclRule.kind: 'js'` with `functionName`
  and `libraries`. A node typed both `sh:JSRule` and another supported rule type is refused with
  `the rule has more than one rule type`. `sh:JSRule` joins the root-exclusion and global-rule type
  sets, so a rule node never becomes a shape and a global JavaScript rule is read into
  `ShapesGraph.rules`.
- **Evaluation.** `executeRules` calls the port per focus node with `purpose: 'rule'`,
  `bindings: { this: focus }` and `data` set to the order group's snapshot; a global rule runs once
  with `bindings: {}`. The returned `triples` become inferred quads through the existing layer,
  `sh:order`, `sh:runOnce`, `sh:condition`, rule-set and fixpoint schedule, so a rule returning an
  already-derived triple converges on the next pass; `RuleTraceEntry.kind` is `'js'`.
- **Failures.** No port, a refusal, a non-`triples` result, and a returned member whose subject is
  not an IRI or blank node or whose predicate is not an IRI are named failures; an invalid member
  fails the whole application so no partial triples are inferred. A constraint call that returns a
  triple list is refused with `sh:js on <shape> returned a triple list for a constraint call`.
  `validateShapes` passes its `jsPort` into `executeRules`, so `sh:entailment sh:Rules` runs
  JavaScript rules before validation.
- **Portal.** The inference page reads a `sh:JSRule` with `kind: js`; the portal binds no `JsPort`,
  so the rule reports `sh:rule on <shape> was not executed: no JavaScript port is bound`. The page
  stays script-free. `sh:JSFunction` and `sh:JSValidator` (SHACL-JS §7–§8) remain unimplemented.
- **Tests and gates.** Core **3,016 tests in 125 files** (3,005 → +11: `ontology-js.test.ts`
  21 → 31, `ontology-shapes-reader.test.ts` 114 → 115); playground **1,112 in 86 files**
  (1,111 → +1); whole tree **13,269 in 721 files**. `shapes.ts` coverage
  **98.94 / 96.73 / 98.23 / 99.84**, core aggregate 121 files **99.60 / 98.52 / 99.72 / 99.87**;
  `coverage:gate` 536 files × 4 dimensions / 32 exempt / 0 ratcheted. Five SHACL suite readings hold
  (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49, blocked 0);
  export census unchanged at 3,930 / 2,358 / 1,572 in 36 groups; capability ledger unchanged at
  184 reached / 150 named by none. `guard:entry` holds (core `./ontology` closure 63 files,
  1,150,782 → 1,155,064 B; playground portable root 67 files / 934,476 B ≤ 941,056 B);
  `guard:bundle` every subpath `+0` after the core `./ontology` baseline moved 104,780 →
  105,021 B gzip (+241, +0.23%, noted as "The sixth move"); `guard:install` 8 packages, 1,728
  files, 6,986 KiB; `guard:assemble` 46 fields / 40 forwarded / 6 explained / 0 open;
  `guard:browser` 24 checks; `manual:check` 12 pages / 114 examples / 97/97 options / 24
  specifiers; `corpus:census` 373.92 / 2,165.98 / 2,404.82 ms / 0.17x; `docs:crosscheck` 84 of 85
  with 1 skipped over 416 documents; `format` passes. `pnpm check` exits 0 on the first pass;
  tools pytest 4,948 passed / 54 skipped / 331 subtests (523.78s). `shapes.ts` +81/−4,
  `js-port.ts` +23/−10; `cortex-io` untouched. SOTA position unchanged (`S1` 94.55% vs Maximem
  Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+`
  0.9656); round cost ¥0, cumulative confirmed spend ¥1,100.323819.

## 62. Status after round 257

- **Port.** `JsRequest` and `JsResult` are unchanged: a `sh:JSValidator` call is a `constraint`
  call, with the component parameters bound by local name beside `this` and `value`, or `this`
  and `path` for §7.3's path mapping. No JavaScript runtime enters the core or the browser
  bundle; the port contract's header now names §7 beside §6, §9 and §10.
- **Reading.** A component's `sh:validator`, `sh:nodeValidator` or `sh:propertyValidator` node is
  read by its declared class: SPARQL validators as before, a SHACL instance of `sh:JSValidator`
  through the shared `readJsExecutable` (messages naming `the JavaScript validator`) into
  `CustomValidator.form: 'js'` with `functionName`, `libraries` and an optional `sh:message`
  template. A node typed with both classes stays SPARQL; one with neither keeps the existing
  `the validator is not a SPARQL ASK/SELECT validator` problem. A validator node never becomes a
  shape and adds no `ignored` entry.
- **Evaluation.** `evaluateCustomJs` calls the port once per value node with `{ this, value,
  ...parameters }`, or — when a property shape's chosen validator is the component's
  `sh:propertyValidator` — once per focus node with `{ this, path, ...parameters }`, the §7.3
  condition recorded on the constraint as `customPath` from the shape's `sh:path` term. Results
  come from the single private `mapJsResult` the `sh:js` constraint now also calls, carry the
  component IRI as `sh:sourceConstraintComponent`, and take the validator's `sh:message` template
  (placeholders filled from the call's bindings) before the shape's own message. One component may
  serve a SPARQL validator in one slot and a JavaScript validator in another, per §7.2.
- **Failures.** No port, a refusal, and a node list or triple list returned to a validator call
  are named failures `sh:custom constraint <component> on <shape> …`; a malformed declaration
  keeps the existing `sh:custom constraint <component> on <shape>: <problem>` form. The kernel
  never turns an unrun JavaScript validator into conformance.
- **Portal.** A component whose chosen validator is a `sh:JSValidator` reports
  `sh:custom constraint <component> on <shape> was not evaluated: no JavaScript port is bound`
  when no `JsPort` is bound (the page stays script-free). `sh:JSFunction` (SHACL-JS §8) remains
  unimplemented.
- **Tests and gates.** Core **3,025 tests in 125 files** (3,016 → +9: `ontology-js.test.ts`
  31 → 40, whose `scriptedPort` now binds by parameter name as §5 requires); playground
  **1,112 in 86 files** unchanged; whole tree **13,278 in 721 files**. `shapes.ts` coverage
  **98.96 / 96.79 / 98.28 / 99.85**, core aggregate 121 files **99.59 / 98.52 / 99.71 / 99.87**;
  `coverage:gate` 536 files × 4 dimensions / 32 exempt / 0 ratcheted. Five SHACL suite readings hold
  (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49, blocked 0);
  export census unchanged at 3,930 / 2,358 / 1,572 in 36 groups; capability ledger unchanged at
  184 reached / 150 named by none. `guard:entry` holds with the core `./ontology` budget re-derived
  from the 1.08 rule (closure 63 files, 1,155,064 → 1,163,208 B; budget 1,128 → 1,226 KiB);
  playground portable root 67 files / 934,476 B ≤ 941,056 B; `guard:bundle` every subpath `+0`
  after the core `./ontology` baseline moved 105,021 → **105,377 B gzip (+356, +0.34%)** and the
  header gained "The seventh move: SHACL-JS constraint components, round 257". The release
  candidate was re-emitted and matches in one `--check` (8 packages, 31 gates, publishable):
  `cortex-core` **399 files / 5,363,994 B / `36aee5ac56d4…`** (was 5,344,355 B),
  `cortex-playground` **240 / 3,322,446 B / `e4a5f9a9b202…`** (was 3,322,259 B; its README is
  packed), `cortex-io` **360 / 4,076,654 B / `1c4ecc039bdd…`** unchanged. `guard:install` 8
  packages, 1,728 files, 6,990 KiB; `guard:assemble` 46 fields / 40 forwarded / 6 explained / 0
  open; `guard:browser` 24 checks; `manual:check` 12 pages / 114 examples / 97/97 options / 24
  specifiers; `corpus:census` read 299.13 / assemble 1,995.62 / stored 2,115.96 ms / ratio 0.15x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes. `pnpm check` exits
  0 on the first pass (13m18s); tools pytest 4,948 passed / 54 skipped / 331 subtests (500.43s).
  `shapes.ts` +225/−43, `js-port.ts` +20/−14, `ontology-js.test.ts` +292/−2; `cortex-io` untouched.
  SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%,
  `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed
  spend ¥1,100.323819.

## 63. Status after round 258

- **Port.** `JsRequest.purpose` gains `'function'` — the fifth purpose on the same port — with the
  function's arguments bound by local name and `$data` as the data graph; `$shapes` stays unbound,
  as SHACL-JS §8.2 says. `JsResult` gains two leaves: `term` (an object representing an RDF node)
  and `number` (a JavaScript Number that the §8.2 cast turns into a literal). No JavaScript runtime
  and no SPARQL engine enter the core or the browser bundle; a host registers its function through
  the call contract.
- **Reading.** Every IRI SHACL instance of `sh:JSFunction` (`classClosure`, so through
  `rdfs:subClassOf` too) is read into `ShapesGraph.jsFunctions` in IRI order, absent when the graph
  declares none: the shared `readJsExecutable` half (exactly one non-empty `xsd:string`
  `sh:jsFunctionName`, at least one `sh:jsLibrary`, the dependency-first URL closure, cycles
  refused), the `sh:parameter` list in the SHACL-AF §5.2 order (ascending `sh:order` with 0 for an
  unspecified value when any parameter states one, otherwise ascending local name, ties broken by
  local name), `sh:optional true` and an optional single IRI `sh:returnType`. A blank node instance
  declares no function and is named in `ignored` (`sh:JSFunction (a blank node declares no
  function)`). Every parameter node — of a blank instance too — is removed from the shape roots:
  a parameter carries `sh:path`, and the §8.1 example had been read as one stray property shape.
  A malformed piece becomes the function's first `problem` and the function stays in the table.
- **Evaluation.** `callJsFunction(functions, id, args, { jsPort, data })` is the contract a host
  binds: `args` are positional in the declaration's order, bound by parameter local name, with
  `purpose: 'function'`, the function name, the library closure and `data`. Fewer arguments than
  the mandatory parameters answers `{ ok: true, kind: 'none' }` without calling the port (SHACL-AF
  §5.2: "returns no result node"); an optional parameter that is omitted is simply absent from the
  bindings; more arguments than the declaration has is a named failure.
- **Results.** `jsFunctionTerm` applies the six §8.2 rules: String → `xsd:string` literal; an RDF
  node object → returned as it is; Boolean → `xsd:boolean` literal; Number → the `sh:returnType`
  datatype when its lexical space accepts the value and otherwise `xsd:decimal`; anything else
  (a non-node object, an array, a node list, a triple list) → no result. "Can be converted to a
  well-formed literal" is the same `wellFormed` `sh:datatype` uses, so `4.5` into `xsd:integer`,
  `300` into `xsd:byte`, `INF`/`NaN` into any non-float datatype and a return type outside the XSD
  numeric family all fall to `xsd:decimal`; pySHACL builds the literal without checking it, which
  `docs/SHACL-CONFORMANCE.md` §23 records as a deliberate divergence.
- **Failures.** Five named details — undeclared IRI, a declaration with a `problem`, too many
  arguments, no port (`was not called: no JavaScript port is bound`) and a port refusal — plus the
  mirrored refusals: a `term` or `number` handed to a constraint call is `returned a node|a number
  for a constraint call`, beside the existing node-list and triple-list refusals.
- **Portal.** Unchanged: the page binds no `JsPort`, so it evaluates no `sh:JSFunction`
  (functions are declared for a host SPARQL engine, not run by the validator), and it stays
  script-free.
- **Tests and gates.** Core **3,038 tests in 125 files** (3,025 → +13, all in
  `ontology-js.test.ts`, 40 → 53, whose `scriptedPort` now answers the `function` purpose);
  playground **1,112 in 86 files** unchanged; whole tree **13,291 in 721 files** (counting
  unchanged suites). `shapes.ts` coverage **99.01 / 96.80 / 98.37 / 99.85**, core aggregate 121
  files **99.60 / 98.50 / 99.71 / 99.87**; `coverage:gate` 536 files × 4 dimensions / 32 exempt /
  0 ratcheted. Five SHACL suite readings hold (core 98/98, core12 173/173, sparql 23/23 full 22,
  nodeexpr 284/284, rules 49/49, blocked 0); export census 3,935 / 2,358 / 1,577 in 36 groups (the
  five new exports `JsFunction`, `JsFunctionParameter`, `JsFunctionOutcome`,
  `JsFunctionCallOptions` and `callJsFunction` recorded beside `JsOutcome`); capability ledger
  unchanged at 184 reached / 150 named by none. `guard:entry` holds with the core `./ontology`
  budget re-derived from the 1.08 rule (closure 63 files, 1,163,208 → 1,179,293 B; budget
  1,226 → 1,243 KiB); playground portable root 67 files / 934,476 B ≤ 941,056 B; `guard:bundle`
  every subpath `+0` after the core `./ontology` baseline moved 105,377 → **106,364 B gzip
  (+987, +0.94%)** and the header gained "The eighth move: SHACL-JS functions, round 258". The
  release candidate was re-emitted and matches in one `--check` (8 packages, 31 gates,
  publishable): `cortex-core` **399 files / 5,407,307 B / `0209e5a7997d…`** (was 5,363,994 B),
  `cortex-playground` **240 / 3,322,446 B / `e4a5f9a9b202…`** unchanged, `cortex-io` **360 /
  4,076,654 B / `1c4ecc039bdd…`** unchanged. `guard:install` 8 packages, 1,728 files, 6,999 KiB;
  `guard:assemble` 46 fields / 40 forwarded / 6 explained / 0 open; `guard:browser` 24 checks;
  `manual:check` 12 pages / 114 examples / 97/97 options / 24 specifiers; `corpus:census` read
  289.18 / assemble 1,788.82 / stored 2,125.35 ms / ratio 0.16x; `docs:crosscheck` 84 of 85 with 1
  skipped over 416 documents; `format` passes; `pnpm check` exits 0 on the first pass (13m10s).
  `shapes.ts` +335/−2, `js-port.ts` +36/−22,
  `ontology-js.test.ts` +413/−0, `ontology/index.ts` +5; `cortex-io` untouched. SOTA position
  unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep
  4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative confirmed spend
  ¥1,100.323819.

## 64. Status after round 259

- **Port.** `QueryPort` is unchanged: a `sh:SPARQLFunction` call is one `QueryRequest` with the
  arguments pre-bound in `bindings` (keyed by parameter local name, without the `$` sigil), exactly
  the field `sh:sparql` constraints already use for `$this`. No SPARQL engine and no JavaScript
  runtime enter the core or the browser bundle; a host registers the function in its own engine or
  calls it through `callSparqlFunction`.
- **Reading.** Every IRI SHACL instance of `sh:SPARQLFunction` (`classClosure`, so through
  `rdfs:subClassOf` too) is read into `ShapesGraph.sparqlFunctions` in IRI order, absent when the
  graph declares none: exactly one of `sh:ask` or `sh:select` (a string literal), the `sh:prefixes`
  / `sh:declare` prefix lines prepended through the shared `prefixDeclarations` path, the
  `sparqlProblem` gate, a `SELECT *` projection refused by name (§5.4 forbids it), the
  `sh:parameter` list in the SHACL-AF §5.2 order (the reader the JavaScript function uses is now
  one shared `readFunctionParameters`, and the `sh:returnType` reader one shared
  `readFunctionReturnType`), and the optional single IRI `sh:returnType`, which §5.3 makes
  documentation for this language. A blank node instance declares no function and is named in
  `ignored` (`sh:SPARQLFunction (a blank node declares no function)`); every parameter node is
  removed from the shape roots. A malformed piece becomes the first `problem` and the function
  stays in the table. The declaration discovery is one shared `discoverFunctionDeclarations` for
  both function classes.
- **Evaluation.** `callSparqlFunction(functions, id, args, { queryPort, data })` is the contract a
  host binds: `args` positional in the declaration's order, each pre-bound to the `$name` variable
  of its parameter per §5.4. Fewer arguments than the mandatory parameters answers
  `{ ok: true, kind: 'none' }` without calling the engine (SHACL-AF §5.2); more arguments than the
  declaration has is a named failure.
- **Results.** An ASK function answers the boolean as an `xsd:boolean` literal; a SELECT function
  answers the binding of its single result variable in the first solution row. The term is the one
  the engine bound: nothing re-casts it to `sh:returnType`, which §5.3 makes documentation for a
  SPARQL function. A `SELECT *` is refused at reading; an answer with zero or several result
  variables is refused at the call.
- **Failures.** Six named details — undeclared IRI, a declaration with a `problem`, too many
  arguments, no port (`was not called: no SPARQL query port is bound`), a port refusal, and a
  wrong-shaped answer (an ASK declaration answered by SELECT or the reverse, a SELECT answer with
  zero or several variables, a result variable the first solution leaves unbound — §5.4's "SPARQL
  error", kept a failure rather than `none`).
- **Portal.** Unchanged: the page binds no `JsPort` and evaluates no function declaration; a
  `sh:SPARQLFunction` is a declaration for a host engine, not a validation check.
- **Tests and gates.** Core **3,049 tests in 126 files** (3,038 → +11, a new
  `ontology-sparql-declarations.test.ts`); playground **1,112 in 86 files** unchanged; whole tree
  **13,302 in 722 files** (counting unchanged suites). `shapes.ts` coverage **99.04 / 96.90 / 98.44
  / 99.86** (all four dimensions up from 99.01 / 96.80 / 98.37 / 99.85), core aggregate **99.60 /
  98.51 / 99.72 / 99.87**; `coverage:gate` 536 files × 4 dimensions / 32 exempt / 0 ratcheted.
  Five SHACL suite readings hold (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr
  284/284, rules 49/49, blocked 0); export census 3,939 / 2,358 / 1,581 in 36 groups (the four new
  exports `SparqlFunction`, `SparqlFunctionOutcome`, `SparqlFunctionCallOptions` and
  `callSparqlFunction` recorded beside the `callJsFunction` family); capability ledger unchanged at
  184 reached / 150 named by none. `guard:entry` holds with the core `./ontology` budget re-derived
  from the 1.08 rule (closure 63 files, 1,179,293 → 1,191,011 B; budget 1,243 → 1,256 KiB);
  playground portable root 67 files / 934,476 B ≤ 941,056 B; `guard:bundle` every subpath `+0`
  after the core `./ontology` baseline moved 106,364 → **107,067 B gzip (+703, +0.66%)** and the
  header gained "The ninth move: SHACL-AF SPARQL functions, round 259". The release candidate was
  re-emitted and matches in one `--check` (8 packages, 31 gates, publishable): `cortex-core` **399
  files / 5,438,150 B / `5916b66cf7d650e6659952f8100b978bb9b24501b5017a111273043b1d60dcc6`** (was 5,407,307 B), `cortex-playground` **240 / 3,322,446
  B / `e4a5f9a9b202…`** unchanged, `cortex-io` **360 / 4,076,654 B / `1c4ecc039bdd…`** unchanged.
  `guard:install` 8 packages, 1,728 files, 7,004 KiB; `guard:assemble` 46 fields / 40
  forwarded / 6 explained / 0 open; `guard:browser` 24 checks; `manual:check` 12 pages / 114
  examples / 97/97 options / 24 specifiers; `corpus:census` read 302.28 / assemble 2,016.33 / stored 2,182.16 ms / ratio 0.15x; `docs:crosscheck` 84 of 85
  with 1 skipped over 416 documents; `format` passes; `pnpm check` exits 0 on the first pass
  (13m36s); pytest 4,948 passed / 54 skipped / 331 subtests (508.79s).
  `shapes.ts` +332/−47, `ontology/index.ts` +4, `ontology-sparql-declarations.test.ts` new (11
  cases); `cortex-io` untouched. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR`
  89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost
  ¥0, cumulative confirmed spend ¥1,100.323819.

## 65. Status after round 260

- **Port.** Unchanged: a SHACL-AF §6.4 function expression calls a declared `sh:SPARQLFunction`
  or `sh:JSFunction` through the same `QueryPort` / `JsPort` and the same `callSparqlFunction` /
  `callJsFunction` contracts the direct callers use. Neither a SPARQL engine nor a JavaScript
  runtime enters the core or the browser bundle; the declaration tables and the evaluator stay
  pure, and a host that binds no port sees the existing no-port failure.
- **Reading.** `readNodeExpression` takes a fourth argument, the set of function IRIs the shapes
  graph declares (`declaredFunctionIds(sparqlFunctions, jsFunctions)`), and every caller passes it:
  `fill`'s `sh:values` / `sh:expression` / `sh:nodeByExpression`, `readRule`'s
  `sh:subject` / `sh:predicate` / `sh:object`, the global rules and
  `evaluateStandaloneNodeExpression`. A single-predicate blank node whose predicate is in that set
  parses its object as a SHACL list (`rdf:nil` is a zero-argument call); a non-list, a literal
  object and a node with `rdf:first` and no `rdf:rest` are all reported as
  `the arguments of the function call <iri> are not a well-formed SHACL list` and no port is
  called. The SHACL 1.2 single-argument shorthand is not accepted, because §6.4 names a list.
  A predicate that is not a declared function keeps the existing `blocked` wording
  (`the node expression function <iri> is not implemented`).
- **Evaluation.** The new AST kind is `{ kind: 'shaclFunction', functionIri, args }`; the host
  gains `callFunction?(functionIri, args)`. Each argument is evaluated first (a failure or block
  travels up unchanged), an argument that yields no node holds its position as `undefined` rather
  than being dropped, the evaluator takes the Cartesian product of the argument node sets, calls
  the function once per combination and de-duplicates result nodes by `termKey` in first-seen
  order. A host without `callFunction` fails by name
  (`the function expression <iri> was not evaluated: the host binds no SHACL function`).
- **Contracts.** `Context` now carries `sparqlFunctions` and `jsFunctions`;
  `callFunctionExpression` looks the IRI up in both tables: a double declaration is
  `the function <iri> is declared both as a SPARQL function and as a JavaScript function`, no
  declaration is `the SHACL function <iri> is not declared in the shapes graph`, and a hit is
  forwarded to `callSparqlFunction` or `callJsFunction` (`term` → one node, `none` → none,
  failure → the named failure). Both contracts now take `readonly (Term | undefined)[]` and read
  a missing argument by position (`parameters.some((p, i) => !p.optional && args[i] === undefined)`)
  instead of by count, which also closes the old hole where an optional parameter in front of a
  missing mandatory one passed the `args.length < mandatory` check.
- **Wiring.** `validateShapes`, both `executeRules` paths (the `sh:values` derivation and every
  rule iteration) and `evaluateStandaloneNodeExpression` build the context with the shapes
  graph's two declaration tables; the rules path now passes `options.jsPort` (it was `undefined`
  before), and `NodeExpressionRequest` gained `jsPort` so the standalone entry is symmetric with
  `queryPort`.
- **Portal.** Unchanged: the page binds no `JsPort` and no `QueryPort` for functions, so a §6.4
  call from a playground expression reports the no-port failure; a declared function is still
  read, never executed by the page.
- **Tests and gates.** Core **3,069 tests in 127 files** (3,049 → +20, a new
  `ontology-function-expressions.test.ts`); playground **1,112 in 86 files** unchanged; whole
  tree **13,322 in 723 files**. `node-expr.ts` coverage **99.19 / 97.29 / 100 / 99.56**,
  `shapes.ts` **99.05 / 96.95 / 98.47 / 99.86** (up from 99.04 / 96.90 / 98.44 / 99.86), core
  aggregate **99.60 / 98.52 / 99.72 / 99.87**; `coverage:gate` 536 files × 4 dimensions / 32
  exempt / 0 ratcheted. Five SHACL suite readings hold (core 98/98, core12 173/173, sparql 23/23
  full 22, nodeexpr 284/284, rules 49/49, blocked 0); export census **3,939 / 2,358 / 1,581 in
  36 groups** with no new orphan — the only movement is `callSparqlFunction` and
  `callJsFunction` moving from `unreferenced` to `referenced-locally` (1,355 → 1,357 and
  226 → 224) because the evaluator calls them; capability ledger unchanged at 184 reached / 150
  named by none. `guard:entry` holds with the core `./ontology` budget re-derived from the 1.08
  rule (closure 63 files, 1,191,011 → 1,200,344 B; budget 1,256 → 1,265 KiB); playground portable
  root 67 files / 934,476 B ≤ 941,056 B; `guard:bundle` every subpath `+0` after the core
  `./ontology` baseline moved 107,067 → **107,549 B gzip (+482, +0.45%)** and the header gained
  "The tenth move: SHACL-AF function expressions, round 260". The release candidate was re-emitted
  and matches in one `--check` (8 packages, 31 gates, publishable): `cortex-core` **399 files /
  5,462,161 B / `039bdd9bcc758b40e60dec45b3f9c11550ea4e010db44d02ec1e531f6fe7f2fa`** (was 5,438,150 B),
  `cortex-playground` **240 / 3,322,446 B / `e4a5f9a9b202…`** unchanged, `cortex-io` **360 /
  4,076,654 B / `1c4ecc039bdd…`** unchanged. `guard:install` 8 packages, 1,728 files, 7,010 KiB;
  `guard:assemble` 46 fields / 40 forwarded / 6 explained / 0 open; `guard:browser` 24 checks;
  `manual:check` 12 pages / 114 examples / 97/97 options / 24 specifiers; `corpus:census` read
  290.42 / assemble 1,871.53 / stored 2,100.95 ms / ratio 0.16x; `docs:crosscheck` 84 of 85
  with 1 skipped over 416 documents; `format` passes after `prettier --write` on the two
  changed files; `pnpm check` then exits 0 in 13m25s; pytest 4,948 passed / 54 skipped / 331
  subtests (496.32s).
  `shapes.ts` +135/−25, `node-expr.ts` +76/−2, `ontology-function-expressions.test.ts` new (20
  cases, 756 lines); `cortex-io` untouched. SOTA position unchanged (`S1` 94.55% vs Maximem Synap
  95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656);
  round cost ¥0, cumulative confirmed spend ¥1,100.323819.

## 66. Status after round 261

- **Reading, not a new evaluator.** The SHACL-AF 1.0 spelling of the seven node expression types
  (`sh:this`, a constant IRI or literal, `[ ex:f ( … ) ]`, `[ sh:path P ]` with an optional
  `sh:nodes`, `[ sh:filterShape S ; sh:nodes N ]`, `[ sh:intersection ( … ) ]`,
  `[ sh:union ( … ) ]`) now reads beside the SHACL 1.2 `shnex:` library. Each legacy form maps to
  the AST kind that already means it — `sh:this` to `var "focusNode"`, the path to `pathValues`,
  the path with `sh:nodes` to `distinct(flatMap(pathValues(P), N))`, the filter shape to
  `filterShape`, the intersection to `intersection` and the union to `distinct(concat(…))` — so no
  AST kind, no host callback, no signature and no export changed. A blank node reaches the legacy
  rules only when no 1.2 keyword claimed it; the legacy syntax is read as strictly as the 1.2 one
  (an extra or repeated predicate is a named problem, `sh:intersection` and `sh:union` need at
  least two members as §6.6/§6.7 say, a malformed path or non-list is a named problem).
- **A guard the reader was missing.** SHACL-AF §6 forbids a node expression from containing itself;
  `_:e shnex:limit 1 ; shnex:nodes _:e` used to overflow the call stack with a `RangeError`.
  `ReadContext.visiting` now tracks the blank nodes on the reading path and answers the problem
  `the node expression <termKey> is recursive`; a sibling reusing the same subexpression still
  reads, because the node leaves the set when its own read returns.
- **Portal.** Unchanged: the page binds no port and runs no script, so a legacy expression in a
  playground validation reaches the host callbacks the same way a 1.2 one does; `cortex-io`
  unchanged (42/42 input, 21/21 export).
- **Tests and gates.** Core **3,080 tests in 128 files** (3,069 → +11, a new
  `ontology-node-expr-legacy.test.ts`); playground **1,112 in 86 files** unchanged; whole tree
  **13,333 in 724 files**. `node-expr.ts` coverage **99.23 / 97.42 / 100 / 99.58** (up from
  99.19 / 97.29 / 100 / 99.56), `shapes.ts` unchanged at 99.05 / 96.95 / 98.47 / 99.86, core
  aggregate **99.60 / 98.53 / 99.72 / 99.87**; `coverage:gate` 536 files × 4 dimensions / 32
  exempt / 0 ratcheted. The five SHACL suite readings hold (core 98/98, core12 173/173, sparql
  23/23 full 22, nodeexpr 284/284, rules 49/49, blocked 0); export census **3,939 / 2,358 / 1,581
  in 36 groups** with no export added (the new reader is internal, so no baseline rebuild was
  needed); capability ledger 184 reached / 150 named by none. `guard:entry` holds with the core
  `./ontology` budget re-derived from the 1.08 rule (closure 63 files, 1,200,344 → 1,204,719 B;
  budget 1,265 → 1,270 KiB); playground portable root 67 files / 934,476 B ≤ 941,056 B;
  `guard:bundle` every subpath `+0` after the core `./ontology` baseline moved 107,549 →
  **107,837 B gzip (+288, +0.27%)** and the header gained "The eleventh move: SHACL-AF 1.0 legacy
  node expressions, round 261". The release candidate was re-emitted and matches in one `--check`
  (8 packages, 31 gates, publishable): `cortex-core` 399 files / 5,474,195 B / `a9cbba0ac03d…`; `cortex-playground` 240 files /
  3,322,446 B unchanged; `cortex-io` 360 files / 4,076,654 B unchanged. `guard:install` 8 packages,
  1,728 files, 7,010 KiB; `guard:assemble` 46 fields / 40 forwarded / 6 explained / 0 open;
  `guard:browser` 24 checks; `manual:check` 12 pages / 114 examples / 97/97 options / 24
  specifiers; `corpus:census` 290.42 / assemble 1,871.53 / stored 2,100.95 ms / ratio 0.16x;
  `docs:crosscheck` 84 of 85 with 1 skipped over 416 documents; `format` passes; `pnpm check`
  exits 0 in 12m51s; pytest 4,948 passed / 54 skipped / 331 subtests.
  `node-expr.ts` +94/−4 lines, `ontology-node-expr-legacy.test.ts` new (11 cases); `cortex-io`
  untouched. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog
  92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative
  confirmed spend ¥1,100.323819.

## 67. Status after round 262

- **The host runtime the portal was missing.** Rounds 254–260 taught `cortex-core` the five
  SHACL-JS mechanisms (constraint, target, rule, function and a §6.4 function expression) over the
  `JsPort` contract, and the portal bound no port: every `sh:js` reached `/api/validate` as
  `no JavaScript port is bound`. Round 262 adds the Node edge's reference runtime,
  `packages/cortex-playground/src/node/js-port.ts` (465 lines, `createNodeJsPort`,
  `NodeJsPortOptions`, `DEFAULT_JS_TIMEOUT_MS = 1000`), and the wiring that lets every portal entry
  point carry a `jsPort` to the kernel. `node:vm` is imported only there; the browser bundle and
  `cortex-core` stay runtime-free, and a host with its own sandbox passes it the same way
  (`startPlaygroundServer({ jsPort })`).
- **The sandbox.** Each call creates a fresh `vm` context holding only ECMAScript built-ins plus
  `TermFactory`, `$data`, `$shapes` (`undefined`, as §4 requires of a JavaScript-based function)
  and `SHACL`; there is no `process`, `require`, `fetch`, `Buffer` or `console`, and no state
  survives between calls. `timeoutMs` (1,000 ms by default) covers both loading the script closure
  and invoking the function; a spinning script is answered with `code: 'exception'` and the detail
  `the script timed out after <n> ms`. Script text is never fetched and never read from disk: every
  `sh:jsLibraryURL` must be registered by the host in the `libraries` record, and an unregistered
  URL (including a prototype key such as `toString`) is refused with `code: 'library'`.
- **The API mapped.** §3 term objects are frozen plain objects with the note's fields and the four
  predicates, `equals` comparing by the core term key; `TermFactory.namedNode/blankNode/literal`
  with the §3.3 defaults (`xsd:string`, `rdf:langString` for a language tag, minted blank ids
  `jsc1`, `jsc2`, … per call); `$data.find(s, p, o)` as a synchronous iterator whose `next()`
  answers `null` after the last triple and throws after `close()`, and whose filter argument must
  be a term object or `null`. `SHACL.nodeConformsToShape` is present and throws — the contract
  carries no shapes graph, and a silent `false` would be a wrong answer rather than a refusal. A
  triple term (RDF 1.2) has no §3 term object: a binding is refused with `code: 'unsupported'`, and
  one inside `$data` surfaces as an `exception` when a `find` result would need it. Results map onto
  the closed `JsResult` tree the kernel already reads (`nodes` for a target array, `triples` for a
  rule array of three-element arrays or `{ subject, predicate, object }` records, `other` for a
  malformed one).
- **Against pySHACL 0.40.2.** Its `pyshacl/extras/js/` runs scripts on `pyduktape2` behind a
  JavaScript shim; `sh:jsLibraryURL` is fetched with `urllib` when it is `http(s)` and opened from
  disk otherwise; there is no timeout and no sandbox; `$shapes` is not unbound for functions;
  `SHACL.nodeConformsToShape` is absent. On a machine without `pyduktape2`, `validate(...,
js=True)` prints a stderr line and answers `Conforms: True` for a graph that violates a `sh:js`
  constraint — a declared check that did not run reads as conformity. Cortex answers a missing
  port, an unregistered library, an undefined function, a non-identifier name, a malformed binding
  or a throwing script with a named failure on the result, never a pass (§27 of
  `docs/SHACL-CONFORMANCE.md`, appendix TT of cortex-docs).
- **Wiring.** `validation.ts` (`validationOf`, `readValidation`, `validationReportOf`,
  `readValidationReport`, `validationBatchOf`, `readValidationBatch` and the batch runner) and
  `inference.ts` (`inferenceOf`, `readInference`) take an optional `jsPort` after `queryPort` and
  forward it to `validateShapes`/`executeRules`; `validationBatchOf`/`readValidationBatch` place
  `jsPort` before `onProgress`, so `onProgress` moves from fifth to sixth position and the two
  call sites in `batch-stream.test.ts` pass the extra placeholder. `PlaygroundServerOptions` gains
  `jsPort?: JsPort`, threaded through all thirteen handlers that reach the kernel; `node/index.ts`
  exports `createNodeJsPort`, `NodeJsPortOptions` and `DEFAULT_JS_TIMEOUT_MS`. With no port bound
  the portal answers as before (`sh:js on <shape> was not evaluated: no JavaScript port is
bound`).
- **Tests and gates.** Playground **1,133 tests in 87 files** (1,112 → +21, a new
  `node-js-port.test.ts`, 776 lines): the §3 API, the five purposes and their result trees, the
  refusals and the sandbox boundary (unregistered URL and `toString`, non-identifier, undefined and
  non-function names, a triple-term binding, a throwing library, a 25 ms timeout,
  `nodeConformsToShape`, absent `process`/`require`/`console`, a counter that resets between
  calls), the portal readings over an injected port (a `sh:js` violation with its exact result
  record, a passing adult, a batch reading, a `sh:rule` inferring `ex:area "56"`), and the server
  over a bound port. Coverage: `js-port.ts` **98.85 / 97.95 / 97.36 / 100**, `validation.ts`
  **99.46 / 97.89 / 100 / 100**, `inference.ts` **100 / 97.56 / 100 / 100**, `server.ts`
  **99.63 / 98.81 / 98.92 / 99.84**, playground aggregate **99.79 / 99.48 / 99.55 / 99.87**.
  `guard:entry` holds with the portable root at 67 files / **934,945 B** (≤ 941,056 B; the control
  entry that names `node:vm` is 77 files / 1,087,232 B); `guard:bundle` every subpath `+0`;
  export census **3,942 / 2,360 / 1,582 in 36 groups** after the baseline note was extended (the
  three new names are recorded orphans; `JsOutcome` and `JsRequest` are no longer orphans);
  `coverage:gate` **537 files × 4 dimensions / 32 exempt / 0 ratcheted** (537 because `js-port.ts`
  joins the gated set; playground 78 files, 99.80 / 99.48 / 99.55 / 99.88); `guard:install` 8
  packages, **1,731 files, 7,028 KiB**; `guard:neutrality` 6,617 files / 0 hits; whole tree
  **13,354 tests in 725 files**, pytest **4,948 passed / 54 skipped / 331 subtests**;
  `manual:check` 12 pages / 115 examples / 97/97 options / 24 specifiers; `docs:crosscheck` 84 of 85
  over 416 documents; `pnpm check` exits 0 in **17m35s**. The
  release candidate was re-emitted and matches in one `--check` (8 packages, 31 gates,
  publishable): `cortex-playground` 240 → **243 files**, 3,322,446 → **3,382,325 B**, digest
  `e4a5f9a9b202…` → `e231d69777ed…`; the other seven packages unchanged (`cortex-core` 399 files /
  5,474,195 B, `cortex-io` 360 files / 4,076,654 B). SOTA position unchanged (`S1` 94.55% vs
  Maximem Synap 95.6%, `MR` 89.05% vs MemCog 92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO
  `R+` 0.9656); round cost ¥0, cumulative confirmed spend ¥1,100.323819.

## 68. Status after round 263

- **The validation-time half of SHACL-JS.** Round 262 gave the portal a runtime and left `$shapes`
  unbound and `SHACL.nodeConformsToShape` throwing. Round 263 binds both through the `JsPort`
  contract: `JsRequest` gains `shapes?: readonly Quad[]` (the shapes graph for §3.3.2, present on
  validation-time calls when the caller hands the quads to the kernel and never on a `function`
  call, which §8.2 defines as having no `$shapes`) and `conformsToShape?: (node, shape) => boolean`
  (§3.4, present on every call a validation makes — constraint, custom validator, target, rule and
  a `sh:JSFunction` reached from a node expression). `cortex-core` still runs no JavaScript.
- **Where the quads enter.** `validateShapes` and `executeRules` accept `shapesQuads?`;
  `evaluateStandaloneNodeExpression` passes its `request.shapes`; the conformance driver and the
  portal hand the quads they read. `conformanceOf` turns the callback into a nested validation
  over the same graphs: an unknown shape throws `SHACL.nodeConformsToShape: <termKey> is not a
  shape in this shapes graph`, nesting past **32** throws `SHACL.nodeConformsToShape was nested
  more than 32 deep`, and a nested validation's failures join the outer report through the shared
  failures list.
- **The sandbox.** `$shapes` is `graphOf(request.shapes)` for a validation-time call that carries
  the quads and `undefined` for a function call or a request without them. `SHACL` is built per
  request: `nodeConformsToShape` requires two term objects and answers through the kernel callback,
  throwing the round-262 sentence when no callback is present. `node:vm` is still imported only in
  `src/node/js-port.ts`; the browser page binds no port.
- **Portal wiring.** `validation.ts` (single and batch runs) and `inference.ts` hand `shapesQuads`
  to the kernel at all three sites, so an uploaded shapes graph is what `sh:js` and `sh:JSRule`
  read as `$shapes`.
- **Tests and gates.** `ontology-js-shapes-binding.test.ts` (9 cases) and
  `node-js-port-shapes.test.ts` (7 cases) exercise real scripts in both the core harness and the
  `vm` sandbox, plus three portal readings over uploaded Turtle; three existing request assertions
  record `conformsToShape`. `cortex-core` **129 files / 3,089 tests** (3,080 → +9),
  `cortex-playground` **88 files / 1,140 tests** (1,133 → +7). Coverage: `shapes.ts`
  **99.05 / 96.93 / 98.48 / 99.86**, `js-port.ts` **98.9 / 98.08 / 97.43 / 100**, `validation.ts`
  **99.46 / 97.89 / 100 / 100**, `inference.ts` **100 / 97.56 / 100 / 100**, playground aggregate
  **99.79 / 99.48 / 99.55 / 99.87**; `coverage:gate` **537 files × 4 dimensions / 32 exempt / 0
  ratcheted**. `guard:entry`: playground portable root 67 files / **935,058 B** (≤ 941,056 B),
  control entry 77 files / 1,089,072 B, core `./ontology` 63 files / 1,211,263 B (budget 1,270
  KiB); `guard:bundle` core `./ontology` **108,081 B** gzip (+244, within allowance), every other
  subpath `+0`; `guard:install` 8 packages / **1,731 files / 7,032 KiB**; `guard:neutrality`
  **6,619 files / 0 hits**; export census **3,942 / 2,360 / 1,582 in 36 groups** unchanged (no new
  exported names; `export-census --check` passes without a baseline edit); `manual:check` 12 pages /
  115 examples / 97/97 options / 24 specifiers; `docs:crosscheck` 84 of 85 over 416 documents;
  whole tree **13,370 tests in 727 files**, pytest **4,948 passed / 54 skipped / 331 subtests**;
  `pnpm check` exits 0 in **17m48s**.
  Release candidate re-emitted and matching: 8 packages, 31 gates, publishable; `cortex-core` 399
  files / 5,474,195 → **5,488,817 B** (`a9cbba0ac03d…` → `00f8fe025092…`), `cortex-playground`
  243 files / 3,382,325 → **3,387,614 B** (`e231d69777ed…` → `43c3e50466d2…`), the other six
  unchanged. SOTA position unchanged (`S1` 94.55% vs Maximem Synap 95.6%, `MR` 89.05% vs MemCog
  92.48%, `C1` 5,947 vs Zep 4,400 / Maximem 7,400, DISO `R+` 0.9656); round cost ¥0, cumulative
  confirmed spend ¥1,100.323819.

## 69. Status after round 264

**The portal CLI binds the reference SHACL-JS runtime.** `tools/playground-server.mjs` now creates
`createNodeJsPort({ libraries })` at startup (default timeout, not exposed as a flag), so the portal
a person starts from the CLI runs the uploaded SHACL-JS declarations instead of answering
`no JavaScript port is bound` on every `sh:js`, `sh:JSTarget`, `sh:JSValidator` and `sh:JSRule`.

- **Library registration.** `--js-library URL=PATH` (repeatable) is the only way a script enters
  the runtime: `URL` is the exact `sh:jsLibraryURL` literal (split at the first `=`), `PATH` is a
  UTF-8 file read once at startup, and the table is keyed by URL. The CLI never fetches a URL and
  never opens a path named inside an upload — pySHACL 0.40.2's `loader.py` does both through
  `urllib` and `open()`, which on a portal accepting user uploads is an SSRF and a local-file read
  surface. An entry with no `=`, an empty URL or path, a URL registered twice (`--js-library <url>
  is registered twice`) or an unreadable file (the `ENOENT` text is kept) exits 2 with the reason
  and the usage line.
- **Readings.** The banner names the runtime and the script count (`js port: reference runtime (N
  library scripts)`, singular for one). With `https://example.test/validate.js` registered, a
  multipart `POST /api/validate` of a `sh:js` age constraint over `ex:alice ex:age 15` answers
  `conforms: false`, no `failures`, and one `sh:JSConstraintComponent` result carrying `message
  "age must be at least 18"`, `path https://example.test/age` and the literal value; the same
  upload against a server started without the flag answers `sh:js on
  I<https://example.test/AgeShape> was refused (library): no script is registered for
  https://example.test/validate.js`. `--live` starts the live page's server with the same port.
- **Tests.** `tools/__tests__/test_playground_server.py` gains two cases (real CLI over a real
  socket: the bound reading and the unregistered-URL refusal in one case; the six bad-argument
  shapes in the other) and two new entries in the usage table (`--js-library`, `--js-library
  --nope`). No package source changed: `cortex-core` and `cortex-playground` stay at 129 / 3,089
  and 88 / 1,140; `cortex-io` unchanged (42 inputs, 21 exports). The release candidate was
  re-emitted (the playground README grew by 1,196 bytes): `cortex-playground` 243 files /
  3,387,614 → **3,388,810 B** (`43c3e50466d2…` → `54e3556369bb…`), the other seven packages
  byte-identical.

## 70. Status after round 265

**The live page closes the browser loop: file in, cards out, no server round trip.** The page built
by `tools/playground-live.mjs` gains an "Import file" form (`#import-form`, `#import-file`,
`#import`, `#import-status`): the script reads the picked file with `File.arrayBuffer()`, calls the
package's `readChunks(fileName, bytes)` (the same 42-format decoder the chunk inspector uses), maps
the reading with `chunkCards(reading)` and writes one `vault.put({ id, text, tags })` per draft.
The mapping lives in `packages/cortex-playground/src/chunks.ts` so the page stays glue: id
`chunk-<first 8 alphanumeric sourceHash characters>-<1-based chunk position>`, text
`chunk.text.trim()` (blank chunks skipped and counted), tags the ordered distinct non-blank entries
of `extracted`, the format id and the chunk kind, at most `MAX_CHUNK_CARDS` = 200 cards with
`limited` stating the cut; a refused reading writes nothing and the status line says
`refused: <reasons>`, a finished import says `imported N of M chunks` plus any skipped/limited
counts. The policy is unchanged (`default-src 'none'; connect-src 'self'`, script pinned by its
SHA-256): the bytes never leave the browser until the person presses Sync. The inlined script grows
from 146,407 to 432,398 bytes because `readChunks` pulls in the built-in decoders; the page is
442,078 bytes.

- **Literal facts and `prp-npa2` (OWL 2 RL Table 5 at 19/20 executable rules).** The reasoning
  document accepts `individuals[].literalFacts` (`{ property, value, datatype?, language? }`) and
  `negativeLiteralAssertions` (`{ source, property, value, datatype?, language? }`), with RDF 1.1
  term equality (lexical form, datatype defaulting to `xsd:string` or `rdf:langString` with a
  lowercase language tag) and canonical terms `"lex"`, `"lex"@lang`, `"lex"^^<datatype>` escaped per
  N-Triples. Literal facts close on each `sameAs` group root, inherit along datatype-property
  `subPropertyOf` (`prp-spo1`) and type their subject with the datatype domain (`prp-dom`); they
  take no part in object chains, inverses or characteristics, and `prp-rng` derives no type because
  a literal is not an individual. A denial contradicted by the closed store is reported in
  `literalViolations` (`{ source, property, literal }`, sorted and deduplicated) and every declared
  denial is echoed in `negativeLiteralAssertions`; individuals gain optional `literalFacts` and
  `inferredLiteralFacts`. The component summary adds `literal facts` (the literal lines the
  individual list carries) and `literal violations` and `negative literal assertions` metrics, the
  `contradicted` badge now includes a literal violation, and the reasoning page prints
  `pg-literal-facts` / `pg-inferred-literal-facts` beside the individual and
  `pg-literal-violations` / `pg-negative-literal-assertions` lists. Every malformed input is a named
  `reasonOntology needs …` refusal.
- **Ontology import.** A literal triple becomes a `literalFacts` entry exactly when its predicate is
  a surviving datatype property and its subject a named non-entity resource (the triple counts as
  read); literals on object or dropped properties, undeclared predicates, blank-node or entity
  subjects stay in `ignored`. An `owl:NegativePropertyAssertion` node splits cleanly into the object
  form (`owl:targetIndividual` + surviving object property → `negativeAssertions`) and the literal
  form (`owl:targetValue` + surviving datatype property → `negativeLiteralAssertions`, four
  structural triples read, the source individual declared); a node carrying both target kinds or
  neither, an entity source, a kind mismatch or a missing component stays in `ignored`.
- **Reflexive properties are out of OWL 2 RL.** W3C《OWL 2 Profiles》§4.2.5 disallows reflexive
  properties and Table 5 has no rule for them, so the document keeps no `reflexive` flag and the
  import leaves `rdf:type owl:ReflexiveProperty` in `ignored` even on a declared object property; a
  test locks the reading, the attribute object and the serialised document, so this is recorded as
  a boundary of the profile rather than a missing capability.
- **Tests and gates.** `chunkCards` gains four cases in `chunks.test.ts`; the reasoning suite gains
  literal closure, denial and refusal cases plus the import, render and reflexive cases; the
  playground package is at 88 files / 1,153 tests with every dimension of every file at or above
  95% (`reasoning.ts` at 100% on all four). `test/browser/live-probe.mjs` drives
  `DOM.setFileInputFiles` over a temporary Turtle file in real Chromium and records 14 checks
  (`built.scriptBytes` 432,398, `persistsAcrossRestart: true`, `converged: true`) in the committed
  `test/browser/live-run.json`; `tools/__tests__/test_playground_live.py` asserts the new form DOM
  and copy. The export census baseline moves to 3,948 exports, 2,364 with a caller and 1,584
  orphans (1,359 referenced locally, 225 unreferenced), playground group at 220 declaration sites,
  with a round-265 rationale sentence for `chunkCards`, `MAX_CHUNK_CARDS` and `ChunkCardDrafts`. No
  `cortex-core` or `cortex-io` source changed (42 inputs / 21 exports unchanged), zero new
  dependencies, zero spend. The release candidate was re-emitted: `cortex-playground` 243 files /
  3,388,810 → 3,472,234 B (`54e3556369bb…` → `d15754a7c1b2…`), the other seven packages
  byte-identical.

## 71. Status after round 266

Issue #9 (`Proactive memory profile and session continuity`) landed as C1–C9. The contract design
lives in `docs/DESIGN-PROACTIVE-MEMORY.md`; this section records the delivered surface, where it
lives, and the gate readings that moved.

- **Pure half (`cortex-core`, zero I/O).** `src/proactive/types.ts` closes the intention statuses
  (`open/armed/spoken/dismissed/resolved/expired/superseded`), the silence reasons
  (`switch-off/no-open-loop/expired/not-due/already-spoken/low-overlap/low-confidence`), the three
  schema strings (`operon.proactive.decision/1`, `operon.proactive.open-loop/1`,
  `operon.proactive.observation/1`), the six table-name constants and the value types.
  `src/proactive/digest.ts` gives `normalizeProactiveText`/`textDigest`/`proactiveDigest`;
  `src/proactive/lifecycle.ts` gives `initialState`/`transition`/`transitionOutcome`/`isTerminal`
  (an illegal transition keeps the state and reports why); `src/proactive/gate.ts` gives the
  four-level switch (`resolveProactiveSwitch`, `CORTEX_PROACTIVE`/`CORTEX_SESSION`, ten spellings,
  `ProactiveConfigError` on anything else) and `scoreOverlap`/`proactiveOverlap` (stopword filtering,
  whole-word Latin matches, substring matches for CJK, default threshold 0.4);
  `src/proactive/decision.ts` gives `decideProactive` in the fixed cascade
  `switch-off → no-open-loop → expired → not-due → already-spoken → low-overlap → low-confidence →
  speak`, sorting by id so ties and replays are byte-identical. `src/session/types.ts` adds
  `SessionScope`, the `cortex.session.summary/1` and `cortex.skill.provenance/1` schemas,
  `ENVIRONMENT_KEY_PATTERN` (`/^[0-9a-f]{64}$/`), `SessionScopeError`;
  `src/session/session-summary.ts` adds the recomputable extractive `summarizeSession` (digest over
  the turns, opening/latest-closing/promise-cue sentences, bounded by `summaryChars` with the two
  ends kept on overflow); `src/session/session-scope.ts` adds `scopeFilter`/`scopeDegrade`; `src/session/types.ts` also adds
  `normalizeSessionId` (trim, then refuse a blank, email-shaped or credential-shaped id so a session
  key never carries an address or a token), applied at the session and proactive store boundaries. Every
  new module is scanned by a source test that refuses `node:*`, `process.env`, `Date.now` and
  `Math.random`.
- **Stores (`cortex-memory`).** `src/proactive/` adds `open-loop-store` (dedupe by session and
  digest, order-preserving target union, earlier `dueAt`, lifecycle-checked `resolve`/`supersede`),
  `observation-log` (digest dedupe, window pruning), `spoken-ledger` (echo suppression keys),
  `proactive-store`/`proactive-memory` (write-behind view: `consult`/`speak`/`resolve`/`addOpenLoop`/
  `census`, zero reads when the switch is off, `speak` promotes through `admitTurns`),
  `session-provider`; `src/session/` adds `session-registry` (`session.registry`, `session.turn`
  keyed by `turnId`, `session.summary`), `turns` (`admittedTurnsOf`), `session-window`
  (`ingest` strictly increasing ordinals with named conflict errors, compression past `recentTurns`,
  budgeted `context` over `selectTurnsWithinBudget`, `beforeTurn`), `cross-session`
  (`recall` over the three scopes with named degradation, `carryOver`), and `skill-provenance`
  (`rememberArtifact` validating `environmentKey`, `recordSkillOutcome`, `skillTraces`, `artifacts`
  filtered by skill and environment). `ProactiveStoreError`/`SessionStoreError` are closed error
  types; missing tables raise before any read or write; `ensureTables` writes the schema marker.
- **Playground view.** `src/session-view.ts` adds the read-only session and proactive panel
  (`sessionListComponent`, `sessionSummaryComponent`, `proactiveStateComponent`,
  `sessionViewComponent`) built from the existing `metric`/`badge` catalogue, with safe ids and
  digests, closed status counts, a degraded badge and evidence metrics; it holds no decision logic.
- **Evaluation (`cortex-eval`).** `src/proactive/` adds `verdict.ts` (the closed six verdicts:
  `perfect/hit/early/late/missed/over-trigger`), `stats.ts` (`mcnemarExact`, `wilsonInterval`,
  `cohenKappa` over the existing exact statistics), `arms.ts` (the `off`/`on` arms and
  `cortex.proactive.dataset/1`), `run.ts` (`parseProactiveDataset` with named errors,
  `runProactiveEvaluation` producing `cortex.proactive.report/1` with per-arm Wilson intervals,
  per-case records and the paired comparison, plus deterministic read/serialise/write helpers).
  `src/session/arms.ts` adds `session-off`/`session-on`/`cross-session-on` and their report;
  `src/adapters/` adds six format converters (`locomo`, `longmemeval`, `membench`, `memorybench`,
  `memoryagentbench`, `beam`) that only translate a dataset and delegate answering to the injected
  port. `src/e2e-registry.json` records 22 entries across L0–L5 and
  `tools/audit-e2e-registry.mjs` audits schema, uniqueness, layer coverage, the command shape and
  on-disk package/test paths.
- **Tests and gates.** 20 new test files bring the four touched packages to `cortex-core` 137 files
  / 3,164 tests, `cortex-memory` 197 / 2,724, `cortex-eval` 201 / 4,711, `cortex-playground` 89 /
  1,166; every new source file clears 95% on statements, branches, functions and lines, and
  `coverage:gate` reports 572 files gated on four dimensions, 32 exempt, 0 ratcheted (the four
  nested barrel files were folded into their package roots rather than exempted). The export census
  baseline was rebuilt with a new `proactive-continuity-api` group and a rationale paragraph:
  4,145 exports, 2,446 with a caller, 1,699 orphans (1,445 local + 254 unreferenced) across 37
  groups. `bundle-guard` re-baselined the `cortex-core` root barrel 62,943 → 66,245 B gzip
  (+3,302, +5.25%) and `./ontology` 107,837 → 108,081 (+244), with the reason recorded in the tool;
  `entry-guard` raised the `cortex-memory` entry budget 1,643 → 1,786 KiB for 83 files /
  1,695,520 B and measured `cortex-playground` at 68 files / 971,300 B inside its 1,016 KiB budget;
  `install-smoke` packs 8 packages, 1,836 files, 7,176 KiB; `manual:check` stays at 12 pages / 115
  examples / 97 of 97 / 24; `docs:crosscheck` 84 of 85 markers over 417 documents. The release
  candidate was re-emitted: `cortex-core` 423 files / 5,600,399 B (`363a448a4c57…`),
  `cortex-eval` 390 / 8,007,100 (`f01115a15fe9…`), `cortex-memory` 258 / 4,390,454
  (`1987af2497de…`), `cortex-playground` 246 / 3,495,149 (`0217979a839e…`); `otel`, `storage`,
  `ai` and `io` are byte-identical.
- **Neutrality gate.** The contributor lexicon forbids a consumer product name in this repository,
  while issue #9 fixes the three provider-boundary schema strings with that prefix. The gate
  therefore masks exactly those three contract tokens before scanning (built from fragments like
  the lexicon itself) and still fires on the bare word anywhere else; its self-test asserts both
  directions.
- **Boundaries.** No public memory benchmark was run in this round; the adapters translate
  datasets and the report is only exercised on fixtures, so no accuracy claim is made here. The
  `dueAt` reading (a loop is `expired` once `now >= dueAt`, `not-due` only for a future `dueAt`)
  follows the issue text and is recorded in `docs/DESIGN-PROACTIVE-MEMORY.md` as an open contract
  question rather than silently reinterpreted. No model was called, no dependency was added, no
  npm package was published, and the round cost ¥0.

## 72. Status after round 267

- **RDF/XML qualified names.** The RDF/XML serialiser now splits a predicate or datatype IRI at
  the last `#`, `/` or `:` whose suffix is an XML NCName, walking backwards until a valid split is
  found (`src/export/formats/rdfxml.ts`). URN predicates such as `urn:ex:p` therefore serialise as
  a generated prefix over `urn:ex:` instead of being refused, which is the fallback Jena's
  `SplitIRI` applies for XML names; an IRI whose every candidate suffix is not an NCName (a space,
  a leading digit, a trailing separator) is still refused by name. The W3C RDF 1.1 reading was
  re-taken: decoding 993/993, export round trip **2,460/2,484** with zero failures (RDF/XML
  395/414, 19 refused: 18 literals carrying XML 1.0 C0 controls and the one empty graph the portal
  refuses as an upload). The committed reading is `cortex-docs/evidence/w3c-rdf-suite.json`.
- **`dueAt` adjudication (Option A).** Issue #9's open contract question is settled in favour of
  Option A with no contract change: `dueAt` stays a TTL (expiry) stamp, reminder timing is
  host-scheduled, and a host using `dueAt` must expire the loop itself because `consult` is pure
  and `carryOver` keeps every open or armed loop. `docs/DESIGN-PROACTIVE-MEMORY.md` records the
  decision and its consequences.
- **Portal proactive replay.** `packages/cortex-playground/src/proactive-replay.ts` adds
  `replayProactive`, a pure function that runs `decideProactive` step by step over a script of open
  loops and observations, applying the same bookkeeping as a real raising (spoken ledger entry plus
  the `speak` transition) so later steps see what a stored session would see. `GET /proactive`
  renders a no-script form (session id, one loop per line, one observation per line, confidence
  and overlap thresholds); `POST /proactive` parses the multipart form — refusing a blank loop or
  observation list, a threshold outside [0, 1] and a session id that is blank, email-shaped or
  credential-shaped by name — and renders one row per step (status, reason, intention, score,
  digest prefix) with the silence counts by reason. The studio navigation links to the page. The
  replay always runs with the switch on and creates loops without `dueAt`, so `switch-off`,
  `expired`, `not-due` and `already-spoken` are reachable in the cascade contract but not through
  this replay; the page reports every reason's count so a zero is visible rather than hidden.
- **Tests and gates.** `cortex-playground` carries 91 files / 1,175 tests (two new files, 9 new
  cases); `cortex-io` stays at 77 files / 1,123 tests; `proactive-replay.ts` is at 100% on all four
  dimensions. The export census baseline was rebuilt for the six new exports: 4,151 exports, 2,451
  with a caller, 1,700 orphans (1,446 local + 254 unreferenced) across 37 groups, with
  `ProactiveReplayInput` recorded in `proactive-continuity-api` and `transition` leaving the
  boundary group of the capability ledger because the replay now calls it. `install-smoke` packs
  8 packages / 1,839 files / 7,186 KiB; the release candidate was re-emitted with `cortex-io`
  360 files / 4,079,022 B (`40d046142f70…`) and `cortex-playground` 249 files / 3,527,829 B
  (`d4e85a741a51…`), the other six packages byte-identical.
- **Boundaries.** No model was called, no dependency was added, no npm package was published and
  the round cost ¥0. The replay shows what the pure cascade decides for the thresholds it is
  given; it is not an evaluation arm and reports no accuracy figure.

## 73. Status after round 268

- **SPARQL query results corpus, four-oracle acceptance.** `tools/competitor-acceptance.py` grows a
  `sparqlResults` section over the 527 result documents of `w3c/rdf-tests`' `sparql/` directory (465
  srx, 55 srj, 4 csv, 3 tsv), judged by each oracle's own native result parser: Jena
  `ResultSetMgr.read` (`ResultSetLang` `RS_XML`/`RS_JSON`/`RS_CSV`/`RS_TSV` with a `readBoolean`
  fallback), RDF4J `QueryResultIO` tuple and boolean parsers through the new
  `tools/competitor-oracle/RioResultsOracle.java`, and rdflib `query.Result.parse`. `cortex-io`
  accepts **527/527** through the built registry; Jena 6.4.0 accepts 527/527; RDF4J 5.3.3 accepts
  523/527 (four `sparql12` JSON results carrying `its:dir` refused with `Unexpected field name:
  its:dir`); rdflib 7.6.0 accepts 507/527 (18 JSON and 2 XML documents with RDF 1.2 triple terms
  refused). Oracle exception text is normalised (`describe_error` strips ` at 0x...` lxml element
  addresses, clips to 200 characters), so the live rerun reproduces the committed evidence byte for
  byte; `tools/__tests__/test_competitor_acceptance.py` now carries 9 cases and asserts the
  committed samples carry no object addresses.
- **Portal session panel.** `packages/cortex-playground/src/session-panel.ts` adds
  `readSessionPanel` (line parsing for `role | text` turns, `status | text` loops and
  `session id | ordinal | score` evidence; named 1-based refusals returned as values;
  `summarizeSession` recomputes the extractive summary and digest). `portal.ts` adds
  `renderSessionsFormPage` and `renderSessionsPage` (session list panel, combined continuity view,
  recomputed summary text with full digest; both rendered through `renderComponent`), and the
  playground server wires `GET/POST /sessions` with 400s for every malformed input; the studio
  navigation links to it. The route is the first caller of `sessionListComponent` and
  `sessionViewComponent`, so those two names plus `SessionEvidenceView` and `SummaryTurn` left the
  export ledger.
- **Tests and gates.** `cortex-playground` carries 93 files / 1,185 tests (two new files, 10 new
  cases); `session-panel.ts` is at 100% on all four dimensions; the workspace stands at 13,644 tests
  in 751 files. The export census baseline was rebuilt: 4,157 exports, 2,459 with a caller, 1,698
  orphans (1,446 local + 252 unreferenced) across 37 groups, the two new `SessionPanelInput` and
  `SessionPanelResult` types recorded in `proactive-continuity-api`. `install-smoke` packs 8 packages
  / 1,842 files / 7,193 KiB; the release candidate was re-emitted with `cortex-playground` 252 files
  / 3,561,902 B (`295c9a884768…`) and `cortex-io` 360 files / 4,079,519 B
  (`8a72c601f48c…`), the other six packages byte-identical. `tools/portal-coverage.mjs` now probes
  `/sparql`, `/proactive` and `/sessions` as well: 25/25 portal GET pages answer 200 (`U1` reading
  22 -> 25 against a threshold of 22).
- **Boundaries.** No model was called, no dependency was added, no npm package was published and
  the round cost ¥0. The session panel renders a recomputed summary; it is not an evaluation arm
  and reports no accuracy figure.

## 74. Status after round 269

- **RDF 1.2 surface syntax.** The shared Turtle/TriG reader (`src/ingestion/rdf/turtle.ts`) and the
  N-Triples/N-Quads reader (`src/ingestion/adapters/structured/rdf.ts`) accept triple terms
  `<<( s p o )>>` (object position only in N-Triples/N-Quads, nested terms allowed),
  reified triples `<< s p o ~ r >>` and annotation blocks `{| po |}` (Turtle/TriG only; rejected
  with named messages elsewhere), directional language tags `@en--ltr` / `@en--rtl`, and the
  `VERSION "1.2"` / `@version "1.2" .` declarations (case-sensitive `@version`, single-line
  double-quoted specifier; a malformed VERSION line is refused on its own line).
  `src/ingestion/rdf/term-label.ts` is the one spelling module: `formatTermText` (canonical
  `<<( s p o )>>`, literal with tag/direction/datatype), `readLanguageTag` (subtag length <= 8,
  first subtag alphabetic, `--` only `ltr`/`rtl`) and `tripleLabelJson`. A chunk whose object is a
  triple term carries `objectKind: "triple"`, `object` as the canonical spelling and `objectTriple`
  as the JSON label `{subject, predicate, object}` (each term `{kind, text, datatype?, language?,
  direction?, triple?}`); a directional literal carries `objectDirection` with datatype
  `rdf:dirLangString`. `rdf:langString` and `rdf:dirLangString` are refused after `^^`; unpaired
  surrogates are refused in the tokenizer.
- **Suites.** New `tools/w3c-rdf12-suite.py` reads the four `rdf/rdf12` syntax suites the readers
  cover: **238/238** — rdf-turtle 109/109 (positive 41, negative 36, eval 32), rdf-trig 64/64
  (24, 14, 26), rdf-n-triples 34/34 (8, 26), rdf-n-quads 31/31 (7, 24). Expected `.nt`/`.nq`
  results use RDF 1.2 syntax, which rdflib 7.6 cannot parse, so the tool carries a small
  N-Triples/N-Quads 1.2 result reader and a blank-node isomorphism search (monotone colour
  refinement, interchangeable-first ordering, mapped-quad consistency pruning) that sees blank
  nodes inside triple terms and blank graph names; graphs are compared as sets. `c14n` and
  `rdf-xml` are recorded as skipped, not scored. Evidence `cortex-docs/evidence/w3c-rdf12-suite.json`;
  `tools/__tests__/test_w3c_rdf12.py` carries 9 cases.
- **Competitor acceptance.** `tools/competitor-acceptance.py` gains an `rdf12` section over the 180
  positive and negative syntax cases of the same four suites (77 + 38 + 34 + 31):
  `cortex-io` **180/180**, Jena 6.4.0 **166/180** (all 14 disagreements are negative cases it
  accepts: malformed `@lang--dir` tags and malformed IRIs), RDF4J 5.3.3 **102/180** (no triple
  term/direction reading before 6.0.0) and rdflib 7.6.0 **80/180**. `test_competitor_acceptance.py`
  adds the committed-reading and manifest helper cases.
- **Playground.** `src/transfer.ts` rebuilds RDF 1.2 labels into core `Term`s: nested triple terms
  via `termFromLabelRecord`/`tripleTermFrom`, directional literals with the `rdf:dirLangString`
  datatype, explicit datatypes kept even beside a tag; malformed JSON, a non-IRI predicate, an
  invalid direction or a direction without a language is `not-representable`. `transfer.test.ts`
  adds three cases including an end-to-end Turtle 1.2 upload.
- **Side effect.** The ten SHACL 1.2 fixture files that use RDF 1.2 triple terms now parse:
  `skos-shacl-suite.py` reads 197/197 parsed, 174 with shapes, 552 chunks, 174 detected, 0
  violations; rdflib 7.6 skips those 10 files and still compares 301 shapes / 553 values with 0
  mismatches. Evidence and tests updated.
- **Gates.** `cortex-io` 79 files / 1,155 tests (+32); `cortex-playground` 93 / 1,188 (+3); the
  workspace stands at 13,679 tests in 753 files; `tools` pytest 4,965 passed / 54 skipped / 331
  subtests; `coverage:gate` 575 files over four dimensions (32 exempt, 0 ratcheted; io
  99.84/99.55/100.00/99.90, playground 99.70/99.17/99.43/99.83); export census 4,162 exports /
  2,462 with a caller / 1,700 orphans (1,448 local + 252 unreferenced) across 37 groups, the two
  new type names `RdfTermLabel` and `RdfTripleLabel` recorded in `ingestion-spi-surface`;
  `entry-guard` io ingestion closure 1,208,624 B (1,180.3 KiB), budget re-derived 1,176 -> 1,274
  KiB by the 1.08 rule; `install-smoke` 8 packages / 1,845 files / 7,209 KiB; release candidate
  re-emitted and matching (`cortex-io` 363 files / 4,149,616 B / `1dc48d4c6483…`,
  `cortex-playground` 252 / 3,571,129 / `bac82678e024…`, six packages byte-identical);
  `manual:check` 12 pages / 115 examples; `docs:crosscheck` 84 of 85 (1 skipped, 417 documents).
- **Boundaries.** No model was called, no dependency was added, no npm package was published and
  the round cost ¥0. RDF 1.2 export is deliberately out of scope: the RDF 1.1 writers still
  refuse triple terms and directional literals rather than dropping them.



## 75. Status after round 270

- **RDF 1.2 export.** The four RDF writers (`turtle`, `trig`, `ntriples`, `nquads`) write the RDF
  1.2 surface: minimal version declaration (`1.2` for triple terms, `1.2-basic` for directional
  literals only, none for RDF 1.1 graphs, which stay byte-for-byte unchanged), triple terms
  `<<( s p o )>>` with nested terms and IRI/blank subjects, directional literals `"v"@lang--dir`
  requiring `rdf:dirLangString`, and a named `unsupported-term` refusal for a triple term in
  subject position or a directional literal without a language/datatype. Catalog descriptions
  mention the 1.2 surface. RDF/XML, JSON-LD, OWL, SKOS, SHACL and SPARQL result outputs remain
  RDF 1.1-only.
- **RDF 1.2 XML syntax.** `src/ingestion/adapters/structured/rdfxml.ts` reads `rdf:version`
  (`1.1`/`1.2`/`1.2-basic`, inherited, refused otherwise), consumes ITS `its:dir`/`its:version`
  under a 1.2 announcement (turning language literals into `rdf:dirLangString`, resetting on empty
  `xml:lang`, refusing unknown `its:dir`), adds `rdf:reifies` triples for `rdf:annotation` (IRI
  reifier) and `rdf:annotationNodeID` (blank reifier) beside and independent of `rdf:ID`
  reification, reads `rdf:parseType="Triple"` (ignored without a version announcement; requires
  one node element describing exactly one triple; refuses combination with ID/annotation and
  non-empty text), and canonicalises `rdf:parseType="Literal"` content as Exclusive XML
  Canonicalization (empty elements expanded, visibly utilized namespaces declared once per
  subtree, attributes sorted by namespace IRI then local name, text/attribute escaping, CR/CRLF
  normalised). Unit tests grew by 13 cases and `rdfxml.ts` reports 100/100/100/100.
- **Suites.** `tools/w3c-rdf12-suite.py` now reads the `rdf-xml` suite (`rdf/rdf12/rdf-xml/eval`):
  decoding **269/269** — rdf-turtle 109/109, rdf-trig 64/64, rdf-n-triples 34/34, rdf-n-quads
  31/31, rdf-xml 31/31 (2 negative, 29 eval); `c14n` still recorded as skipped. Export round trip:
  **348/348** over 87 eval results × turtle/trig/ntriples/nquads (80 triple-term, 4 directional, 3
  plain; one `refused: empty` per syntax for the empty `rdf12-xml-tt-01` result). Evidence
  `cortex-docs/evidence/w3c-rdf12-suite.json` rewritten; `test_w3c_rdf12.py` updated to 10 cases
  with `rdf-xml` totals, export totals/features and a `_feature_flags` helper case.
- **Gates.** `cortex-io` 79 files / 1,179 tests; `cortex-playground` 93 / 1,188 (one merge report
  test updated for the RDF 1.2 Turtle writer); `tools` pytest 4,966 passed / 54 skipped / 331
  subtests; `coverage:gate` 575 files over four dimensions (32 exempt, 0 ratcheted; io
  99.84/99.56/100.00/99.90, playground 99.70/99.17/99.43/99.83); export census 4,165 exports /
  2,468 with a caller / 1,697 orphans (1,445 local + 252 unreferenced) across 37 groups with no new
  orphans beyond the baseline; `entry-guard` io ingestion closure 1,220,500 B within its 1,274
  KiB budget; `install-smoke` 8 packages / 1,845 files / 7,222 KiB; release candidate re-emitted
  and matching (`cortex-io` 363 files / 4,205,109 B / `80c3336af590…`, `cortex-playground`
  unchanged / `bac82678e024…`, six packages byte-identical); `manual:check` 12 pages / 115
  examples; `docs:crosscheck` 84 of 85 (1 skipped, 417 documents).
- **Boundaries.** No model was called, no dependency was added, no npm package was published and
  the round cost ¥0. `rdf-xml` has no `syntax/` manifest in the suite (only eval and negative
  cases), so competitor acceptance keeps its four-suite 180-case syntax scope; the `c14n` manifest
  remains out of scope; `rdf:parseType="Triple"` accepts one node element child (the suite's form
  and the one Jena 6.4.0 accepts), not a bare property element child.

## 76. Status after round 271

- **Canonical N-Triples/N-Quads.** `ntriples` and `nquads` carry two variants: `standard` (the
  round-270 RDF 1.2 writer: minimal `VERSION`, sorted and deduplicated statements, `xsd:string`
  datatype spelled out) and `canonical` (W3C RDF 1.2 N-Triples/N-Quads §3 canonical form: no
  `VERSION` line, `xsd:string` omitted, lower-case language tags and directions, seven ECHAR
  escapes, uppercase-hex `\uXXXX` for `U+0000`–`U+0007`, VT, `U+000E`–`U+001F`, DEL, `U+FFFE`,
  `U+FFFF` and lone surrogates, IRIREF-forbidden characters escaped, one U+0020 between terms,
  caller order without sorting or deduplication, trailing LF). `canonicalTerm` in
  `cortex-io/src/export/terms.ts` is the single speller; `escapeCanonicalLiteral` and
  `canonicalIriRef` are module-private; `canonicalNTriplesDocument`/`canonicalNQuadsDocument` are
  module-private exporters. The catalog lists the variant on both formats, so the convert form,
  `POST /convert` and `POST /api/export` reach it through the existing `variant` field.
- **Reader.** The N-Triples/N-Quads reader skips horizontal white space between a literal and its
  `@lang` tag or `^^` datatype marker; this closed the only c14n decoding gap
  (`extra_whitespace-03/04` in both suites) with no RDF 1.1 change.
- **Suites.** `tools/w3c-rdf12-suite.py` scores `c14n`: **82/82** — rdf-n-triples 41/41,
  rdf-n-quads 41/41, expected documents compared byte for byte after `convertUpload` and the
  canonical variant. Decoding stays **269/269**, export round trips **348/348**, the RDF 1.1
  suite 993/993 and 2,460/2,484, and `test_w3c_rdf12.py` carries **11** cases; evidence
  `cortex-docs/evidence/w3c-rdf12-suite.json` rewritten with the `c14n` section.
- **Playground.** The RDF 1.2 workbench (`/rdf12`) shows the decoded surface (format, statement
  count, distinct triple terms and directional literals, minimum version), and six exports
  (turtle, trig, ntriples, nquads, canonical ntriples, canonical nquads) each with its variant
  and length; a refused or non-graph upload renders the refusal list; the studio navigation links
  to it. `rdf12.test.ts` 6, `rdf12-view.test.ts` 6, `rdf12-routes.test.ts` 4 — 16 new cases.
- **Gates.** `cortex-io` 79 files / 1,191 tests; `cortex-playground` 96 / 1,204; workspace 13,731
  tests in 756 files; `tools` pytest 4,967 passed / 54 skipped / 331 subtests; `coverage:gate`
  577 files over four dimensions (32 exempt, 0 ratcheted; io 99.85/99.56/100.00/99.90,
  playground 99.70/99.18/99.44/99.83; `terms.ts`, `ntriples.ts`, `rdf12.ts` and `rdf12-view.ts`
  at 100/100/100/100); export census 4,175 exports / 2,478 with a caller / 1,697 orphans (1,445
  local + 252 unreferenced) across 37 groups with no new orphan beyond the baseline; release
  candidate re-emitted and matching (`cortex-io` 363 files / 4,225,905 B / `b185460253ff…`,
  `cortex-playground` 258 files / 3,607,254 B / `974038aebb29…`, six packages byte-identical);
  `entry-guard` io ingestion closure 1,220,859 B within its 1,274 KiB budget; `install-smoke`
  8 packages / 1,851 files / 7,236 KiB; `manual:check` 12 pages / 115 examples; `docs:crosscheck`
  84 of 85 (1 skipped, 417 documents); `pnpm check` exit 0 in 13 m 36 s.
- **Boundaries.** No model was called, no dependency was added, no npm package was published and
  the round cost ¥0. The canonical variant is a spelling variant of the existing `ntriples` and
  `nquads` formats, not a new media type; the standard variant keeps sorting and deduplication,
  the canonical variant deliberately preserves statement order because the canonical form does not
  order statements and the suite's multi-line expected files keep their input order.

## 77. Status after round 272

- **Competitor reading.** `tools/rdf12-competitors.py` + `tools/competitor-oracle/Rdf12Oracle.java`
  (one batch JVM, base64 bytes per job) measure the same expected files through Jena 6.4.0 and
  rdflib 7.6.0; `tools/__tests__/test_rdf12_competitors.py` has 7 cases (6 offline and 1 opt-in
  live run). `c14n` (82 cases): `cortex-io` 82/82; Jena parses 82/82 and writes 64/82 byte-exact
  (rdf-n-triples 31/41, rdf-n-quads 33/41); rdflib parses 66/82, writes 20/82 exact and 44/82
  with one trailing newline tolerated (rdf-n-triples 20/41, rdf-n-quads 24/41). `rdfxml12` (29
  eval inputs): `cortex-io` 29/29 isomorphic; Jena parses 29/29 and is isomorphic on 27/29
  (`rdf12-xml-dir-02` writes `"bar"@en--ltr` where the suite expects `"bar"@en`, and
  `rdf12-xml-tt-01` writes one triple where the suite expects an empty graph), rejecting both
  negative inputs; rdflib parses 23/29 with 2/29 isomorphic, accepting both negative inputs.
  RDF4J 5.3.3 is recorded unavailable for the RDF 1.2 surface. Evidence:
  `cortex-docs/evidence/rdf12-competitors.json`.
- **Workbench diff.** `rdf12.ts` carries `diffs`: for N-Triples and N-Quads a line-multiset
  comparison of the standard and canonical exports (`standardLines`, `canonicalLines`,
  `sharedLines`, `onlyStandard`/`onlyCanonical` each `{count, sample}`, samples capped at five
  lines in code-point order); `rdf12-view.ts` adds two `differences <format>` metrics and
  `portal.ts` renders the `Standard versus canonical` table plus escaped sample lines.
  `rdf12.test.ts` 9, `rdf12-view.test.ts` 8, `rdf12-routes.test.ts` 4.
- **Gates.** `cortex-playground` 96 files / 1,209 tests (+5); `cortex-io` 79 / 1,191; workspace
  13,736 tests in 756 files; `tools` pytest 4,973 passed / 55 skipped / 331 subtests;
  `coverage:gate` 577 files, 32 exempt, 0 ratcheted (io 99.85/99.56/100.00/99.90, playground
  99.71/99.18/99.44/99.83; `rdf12.ts` and `rdf12-view.ts` 100/100/100/100); export census 4,176
  exports / 2,479 with a caller / 1,697 orphans (1,445 + 252) across 37 groups with no new orphan
  (`Rdf12LineDiff` has a caller; baseline note Round 272); release candidate matching (`cortex-io`
  363 files / 4,226,352 B / `a5e5c02ca2c5…`, `cortex-playground` 258 files / 3,623,793 B /
  `756ea5dd88f2…`, six packages byte-identical); `guard:entry` playground portable 1,011,849 B
  within budget and io ingestion closure 1,220,859 B; `install-smoke` 8 packages / 1,851 files /
  7,240 KiB; `manual:check` 12 pages / 115 examples; `docs:crosscheck` 84/85 (1 skipped, 417
  documents); `format` clean; `pnpm check` exit 0 in 13 m 19 s (the first run failed only
  `test_release_candidate.py` because two READMEs changed after the emit).
- **Boundaries.** No model was called, no dependency was added, no npm package was published and
  the round cost ¥0; `cortex-io` source is unchanged.
