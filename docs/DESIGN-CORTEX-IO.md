# Cortex IO: one exchange package, two directions, one contract

**Status:** round 203. `@agentix-e/cortex-io` replaces the two carrier packages `cortex-ingestion`
and `cortex-export`, which are deleted: `packages/cortex-io/src/ingestion/` holds the decoders and
the SPI, `packages/cortex-io/src/export/` holds the serialisers and the negotiation table, and the
root barrel re-exports both. The public symbols are unchanged; the only contract change is the
specifier a consumer imports from. Round 187 completed the RDF 1.1 syntax set on the ingestion
side: `turtle` and `trig` read the full W3C grammar (long strings, property lists, collections,
Unicode prefixed names, percent and `\` escapes, RFC 3986 base resolution) and `rdfxml` reads
RDF/XML 1.1, with shared IRI resolution in `src/ingestion/text/iri.ts`; the five RDF 1.1 syntax
suites read 993/993. Round 188 adds the twentieth built-in decoder, `jsonld`: JSON-LD 1.1 context
processing, expansion, node-map generation and RDF desugaring over a positioned RFC 8259 reader
(`src/ingestion/text/json.ts`), with the W3C `w3c/json-ld-api` `toRdf` suite reading **468/468**.
Round 189 adds the next four decoders — the four SPARQL 1.1 result syntaxes `srx`,
`srj`, `sparql-csv` and `sparql-tsv` — over a positioned XML tree reader
(`src/ingestion/text/xml.ts`) and one shared result-to-chunk contract
(`src/ingestion/adapters/structured/sparql-results.ts`); the W3C `w3c/rdf-tests` result suite reads
**527/527** (465 srx, 55 srj, 4 csv, 3 tsv) and rdflib 7.6's own result parsers agree on 472/472
documents they can parse (51 skipped: RDF 1.2 triple terms), 0 diverged. Round 190 adds the
twenty-fifth built-in decoder, `rdfa`: RDFa 1.1 over the positioned XML tree across the HTML4,
HTML5, XHTML1, XHTML5, XML and SVG host languages, with the W3C RDFa 1.1 suite reading
**1,117/1,119** (1,111 direct, 6 suite-defect ASK fallbacks; 1,157 instances in scope and 2
html5lib-tree limitations recorded). Round 191 adds the twenty-sixth and twenty-seventh built-in
decoders, `owl-functional` (OWL 2 Functional-Style Syntax) and `owl-xml` (OWL 2 XML Serialization):
both parse into one shared structural model (`src/ingestion/owl/types.ts`) and map it through the
W3C OWL 2 Mapping to RDF Graphs (`src/ingestion/owl/rdf.ts`) into one anchored `symbol` chunk per
triple; the W3C OWL 2 test suite reads **103/103** Functional-Style literals decoded and **70/77**
RDF/XML counterparts isomorphic with 7 named suite defects and 0 unexplained failures. The same
round publishes the design analysis for the two derived-knowledge inputs still on the template,
CodeGraph and agent behaviour traces (`docs/DESIGN-CODEGRAPH-AND-AGENT-TRACES.md`). Round 192 adds
the twenty-eighth and twenty-ninth built-in decoders, `codegraph` (neutral code-graph envelope v1)
and `agent-trace` (OpenTelemetry GenAI OTLP JSON, neutral trace envelope v1 and flat JSONL spans):
code-graph nodes and edges become anchored `symbol` chunks and trace spans become `row` chunks with
metadata-only labels (`contentLevel=metadata`; content attributes are counted in `contentOmitted`
and never copied); neither format has an official conformance suite, so acceptance rests on
third-party fixtures (`@colbymchenry/codegraph@1.6.7` export and OpenTelemetry JS SDK OTLP JSON)
plus structural read-back — **3 fixtures, 29 chunks, 0 refusals, 0 span-contract violations,
isomorphic** (`tools/derived-inputs-suite.py`, `evidence/derived-inputs.json`). Round 193 adds the
thirtieth and thirty-first built-in decoders, `shacl` (W3C SHACL shapes) and `skos` (SKOS
vocabularies), over a shared positioned Turtle reader (`src/ingestion/rdf/turtle.ts`), a SKOS
reader with the SKOS Reference entailments (`src/ingestion/rdf/skos.ts`), a SHACL shapes reader
(`src/ingestion/rdf/shacl.ts`) and shared vocabulary probes (`src/ingestion/rdf/vocabulary.ts`):
concept schemes, collections and concepts become anchored chunks (scheme `block`, collection and
concept `symbol`, with SKOS-XL labels, `memberList` membership and `member`/`inScheme`/`topConceptOf`
entailments), and every SHACL shape becomes one anchored `symbol` chunk carrying its kind and
constraint parameters with list expansion. Acceptance reads W3C `data-shapes` SHACL core fixtures
(**121 files, 99 with shapes, 355 chunks, 0 violations, 99/99 detected, rdflib 176 named shapes /
328 values / 0 mismatches**) and SHACL 1.2 core fixtures (**197 files, 197 parsed, 174 with shapes,
552 chunks, 0 violations, 174/174 detected, rdflib 301/553 / 0 mismatches**; the 10 RDF 1.2
triple-term files parse since round 269 and rdflib 7.6 skips them), plus 8 Skosmos test vocabularies (**351 chunks, 336 concepts,
10 schemes, 5 collections, 0 violations, 8/8 detected, exact statement counts against rdflib**) —
`tools/skos-shacl-suite.py`, `evidence/skos-shacl.json`. Round 194 adds the thirty-second built-in
decoder, `obo-graphs` (OBO Graphs JSON and YAML): a block-subset YAML reader
(`src/ingestion/text/yaml.ts`) feeding one positioned document reader
(`src/ingestion/derived/obographs.ts`) in which graphs, nodes and edges become anchored chunks with
the meta projection as labels; the same round corrects the `obo-graphs-json`/`obo-graphs-yaml`
exporters to write the official edge subject key `sub` instead of `subj`. Acceptance reads the
seven official geneontology/obographs JSON/YAML example pairs (**14 files, 3,076 chunks, 0
refusals, 0 span-contract violations, 7/7 pairs label-equal, 14/14 detected, 1,538 anchored JSON
objects, `sub` present and `subj` absent, export→decode round trip clean**) —
`tools/obographs-suite.py`, `evidence/obographs.json`. Round 195 adds the thirty-third
built-in decoder, `okf` (Open Knowledge Format v0.3 concepts): the YAML reader gains one-line
flow sequences and mappings (`[…]`, `{…}`, nested, with quoted items) and plain scalars that fold
across consecutive deeper-indented lines, and `src/ingestion/text/okf.ts` reads the frontmatter
(a closed set of required and optional families: `type` required; `title`, `description`,
`resource`, `tags`, `status`, `superseded_by`, `stale_after`, `generated`, `verified` and the
§5.3 `trustTier` computation, `usage_window`, `runtime`, `parameters`, `computation`, `executor`,
`attester`), one `source-N` symbol per `sources[]` entry anchored to its YAML node, and the body's
heading sections with their inline link targets; `index.md`/`log.md` (no `type`) stay Markdown.
Acceptance reads the official corpus — the four bundles of
open-knowledge-format/open-knowledge-format plus the `okf-v0.3-reference` bundle, **86 files (59
concepts, 27 index/log)**, **316 chunks**, 0 refusals on concepts, 59/59 isomorphic to an
independent PyYAML/CommonMark projection, 59/59 detected as `okf` at 0.97 by content and 0.98
under a `.okf.md` hint, 27/27 non-concepts named Markdown by file name, 86/86 sha256 matched,
export→decode round trip label-equal with 0 refusals — `tools/okf-suite.py`,
`evidence/okf.json`. Round 196 adds the thirty-fourth built-in decoder, `r2rml` (R2RML mapping
documents, W3C Recommendation 2012-09-27): the positioned Turtle reader now returns its effective
base IRI, `src/ingestion/rdf/r2rml.ts` projects every TriplesMap (logical table, subject map,
classes, graph maps and predicate-object maps with referencing objects and joins) into one `symbol`
chunk, and the W3C RDB2RDF R2RML test-case mappings read back as 63 mapping documents (57 decoded,
6 structurally refused by name), 69 triple maps, 0 span-contract violations, 57/57 label-equal to an
independent rdflib projection, with 4 of 50 official materialisation cases lifted by the portal to
exactly the expected triples (§4, §6). Round 197 adds the thirty-fifth built-in decoder, `rif`
(RIF Core rules, W3C Recommendation 2013-02-05): `src/ingestion/rules/rif.ts` reads both concrete
syntaxes — a positioned Presentation Syntax lexer and recursive-descent parser and a RIF/XML
front-end over `parseXml` with internal DTD entity declarations (`&rif;`, `&xs;`, `&rdf;`) — into
one canonical formula tree, checks safeness and free variables against the §6.1 binding patterns,
and `src/ingestion/adapters/text/rif.ts` emits one `symbol` chunk for the directive block and one
per sentence; the W3C RIF Working Group Core v1.22 test corpus reads back as 245 files (80
`.rif`, 80 `.rifps`), 77 RIF/XML documents and 54 Presentation Syntax files (47 documents and 33 bare fragments)
projecting to the same sentences as an independent ElementTree oracle (21 bare fragments composed
in the sibling premise's prefix scope), the 3 NegativeSyntaxTest inputs refused by name in both syntaxes, 2 upstream XML
authoring quirks recorded by name, 0 span-contract violations and 160/160 hint detection (§4, §6). Round 198 adds
the thirty-sixth built-in decoder, `swrl` (SWRL: A Semantic Web Rule Language Combining OWL and RuleML,
W3C Member Submission 2004-05-21): `src/ingestion/rules/swrl.ts` reads the three concrete syntaxes —
XML `swrlx:Ontology` rules, RDF `swrl:Imp` graphs over RDF/XML or Turtle, and the human-readable
`a ∧ b -> c` form — into one canonical atom tree over shared term kinds (variable, individual,
literal), checks safeness (`unsafe variable ?x`) and an empty head, and `src/ingestion/adapters/structured/swrl.ts`
emits one `symbol` chunk per accepted rule; the 9 official submission files plus 20 constructed cases
and 3 probes read back as 21 decoded files and 25 rules with 0 span-contract violations, the 3
syntaxes consistent, 32/32 detected, 12 refusals by name and 0 non-SWRL claims among 80 probes (§4, §6).
Round 199 adds the thirty-seventh built-in decoder, `xtm` (Topic Maps XML 2.0/2.1,
ISO/IEC 13250-3): `src/ingestion/topicmaps/xtm.ts` reads both versions over the positioned XML
tree — document-level `itemIdentity`/`mergeMap`/`reifier`, XTM 2.0 `topic@id` and `#fragment`
references against XTM 2.1 `subjectIdentifierRef`/`subjectLocatorRef`/`reifier` elements, names
with variants, occurrences (`resourceRef`/`resourceData`, `xsd:string` default, `xsd:anyURI`
resolved against the document IRI, `xsd:anyType` refused), associations and roles — validates
item-identifier conflicts, topic identity unions, `reifier` uniqueness and strict variant scopes,
folds equivalent statements, and `src/ingestion/adapters/structured/xtm.ts` emits the `topicmap`
block, one `symbol` per topic and per association; the `heuer/cxtm` corpus reads back as 176
fixture files (161 valid, 13 invalid, 2 probes) with 161/161 oracle-equal documents, 13/13
refusals by name and 0 span-contract violations (§4, §6). Round 200 adds the thirty-eighth
built-in decoder, `clif` (Common Logic, ISO/IEC 24707, in the CLIF and KIF concrete syntaxes):
`src/ingestion/clauses/common-logic.ts` tokenises and parses S-expressions with code-point spans,
reads `cl-text`, `cl-module`, `cl-imports` and `cl-comment` headers, supports the CLIF operators
`and`/`or`/`not`/`if`/`iff`/`forall`/`exists`/`=` and the KIF spellings `=>`/`<=>`, typed
bindings, names, strings, integers, function applications and nullary atoms, refuses each malformed
sentence by name with its real code point while keeping the rest of the document, and refuses
unbalanced parentheses or a malformed top-level header as a document-level failure;
`src/ingestion/adapters/structured/clif.ts` emits the text header, module blocks and one `symbol`
per sentence with the typed JSON formula tree; the 132-file COLORE corpus plus 2 constructed cases
and 2 probes read back as 136 fixture files (132 decoded, 496 sentences, 8 sentence refusals, 2
invalid documents, 2 probes) with 132/132 oracle-equal documents, 6/6 refusal files matching, 0
span/id/order/label violations, 132/132 name and content detection and 0 of 80 non-CLIF probes
claimed (§4, §6). Round 201 adds the thirty-ninth built-in decoder, `biopax` (BioPAX pathway
exchange, an OWL DL ontology serialised as RDF/XML or Turtle): `src/ingestion/rdf/biopax.ts`
projects every subject typed by a Level 3 or Level 2 BioPAX class into one entity with its
canonical class names (Level 2 names upgraded through Paxtools' published mappings), sharing
level, sorted property labels and `@language` literals, and
`src/ingestion/adapters/structured/biopax.ts` reuses the RDF/XML evaluator and Turtle reader to
emit one `entity-N` symbol anchored to the statements about that subject; the 36-file fixture set
(26 MIT-licensed upstream validator examples, 2 Turtle paths and 8 probes) reads back as 28 valid
documents, 1,387 entities, 0 refusals, 28/28 `rdflib` oracle equality and 0 of 108 non-BioPAX
probes claimed (§4, §6). Round 202 adds the fortieth built-in decoder, `ruleml` (Deliberation RuleML XML): `src/ingestion/rules/ruleml.ts` parses a `<RuleML>` document in the `http://ruleml.org/spec` namespace prefix-aware into one canonical formula tree per top-level formula (performatives, `act` wrappers, implications, equivalences, quantifiers, negations, equations, atoms and every term variant), refusing annotations outside the core grammar and grammar-breaking constructs by name while the other formulas decode, and `src/ingestion/adapters/structured/ruleml.ts` emits one `act-N`/`performative-N` block per wrapper and one `formula-N` symbol per accepted formula; the 14-file fixture set (8 examples from the `RuleML/deliberation-ruleml` 1.03 branch, 2 constructed documents and 4 probes) reads back as 10 valid documents, 14 blocks, 41 formulas, 7 named refusals, 10/10 Python `ElementTree` oracle equality and 0 of 104 non-RuleML probes claimed (§4, §6). Round 203 adds the forty-first and forty-second built-in decoders, `wikitext` (MediaWiki wikitext) and `dsn` (data-source descriptors): `src/ingestion/text/wikitext.ts` reads a page's heading-delimited sections, internal and external links, nested templates, tables and list-item count over comments and literal regions masked to spaces with every offset kept, and `src/ingestion/adapters/text/wikitext.ts` emits one `block` per section and one `symbol` per link, template and table; `src/ingestion/text/dsn.ts` reads connection URIs, connection strings and ODBC `.dsn`/`odbc.ini` files into one flat parameter list with a fixed category, never copying a credential value (a secret carries `secret: true`, `dsnSecret=present` and a span over the key token only), and `src/ingestion/adapters/text/dsn.ts` emits one `block` per INI section and one `symbol` per parameter. The wikitext suite (16 MediaWiki `parserTests.txt` inputs at tag 1.43.0, 13 constructed documents, 9 probes) reads back as 29 valid documents, 40 sections, 22 links, 11 templates, 7 tables, 16 list items, 8 named refusals, 29/29 Python oracle equality and 0 of 109 non-wikitext probes claimed; the DSN suite (16 constructed descriptors, 10 probes) reads back as 16 valid descriptors, 3 sections, 53 parameters, 5 withheld secrets, 0 secret leaks, 16/16 oracle equality and 0 of 110 non-DSN probes claimed (§4, §6).

## 1. Why one package instead of two

The two halves had grown into one contract with two ends. A decoder produces a `GraphInput` or
`TableInput` the serialisers accept, the content-negotiation catalog names input kinds the
ingestion side knows how to read, and the playground imports both directions on the same routes
(`POST /api/upload`, `POST /api/convert`, `GET /api/export`). Keeping them in separate packages
made every round touch two manifests, two lockfile entries, two install-smoke legs and two
coverage rows for a single dependency edge: both depended on `@agentix-e/cortex-core` and on
nothing else. One package with two internal barrels keeps the boundary that matters — bytes to
chunks on one side, values to text on the other, neither judging semantics — without duplicating
the packaging surface.

What did not merge is the reviewer's ability to see the two directions apart: the direction
barrels stay separate modules (`src/ingestion/index.ts`, `src/export/index.ts`) and are exported as
subpaths (`@agentix-e/cortex-io/ingestion`, `@agentix-e/cortex-io/export`). A host that only
ingests can import the ingestion subpath and pay for only that closure.

## 2. Layout

| Path | Role |
|---|---|
| `src/index.ts` | Root barrel: `export *` of both directions |
| `src/ingestion/index.ts` | Decoding direction: SPI types, registry, adapters, anchors, assembly, catalogue |
| `src/ingestion/spi/contracts.ts` | The SPI contract: `FormatId`, `Capability`, `SourceRef`/`SourceBlob`, `Span`, `NormalisedChunk`, `ProbeResult`, `Refusal`/`RefusalReason`, `Decoder`, `FormatDetector`, `IngestionPorts` |
| `src/ingestion/registry/` | `createRegistry` (validation and collision rules) and `createBuiltinRegistry` (the forty-two built-ins) |
| `src/ingestion/adapters/` | The forty-two built-in decoders |
| `src/ingestion/rdf/` | The shared positioned Turtle reader, the R2RML mapping reader, the SKOS vocabulary reader with entailments, the SHACL shapes reader, the BioPAX entity projection and the shared vocabulary probes for both domain projections |
| `src/ingestion/rules/` | The rule readers: the RIF Core reader (Presentation Syntax lexer and parser, RIF/XML front-end, canonical formula tree, safeness and free-variable checks) and the SWRL reader (XML, RDF and human-readable syntaxes over one canonical atom tree, safeness and class-description checks) and the RuleML reader (prefix-aware XML, canonical formula trees, named grammar checks) |
| `src/ingestion/topicmaps/` | The XTM reader: positioned XML tree over XTM 2.0/2.1, identity unions (item identifiers, subject identifiers, subject locators), names/variants/occurrences/associations, statement-signature folding and reifier/scope checks |
| `src/ingestion/clauses/` | The Common Logic reader: positioned S-expression tokenizer and parser, CLIF/KIF dialect detection, `cl-text`/`cl-module`/`cl-imports`/`cl-comment` headers, typed bindings, formula and term trees, variable collection and named per-sentence refusals with code points |
| `src/ingestion/derived/` | Positioned readers for the derived inputs: shared JSON value helpers, the CodeGraph envelope reader, the agent-trace JSON/OTLP/JSONL reader and the OBO Graphs document reader |
| `src/ingestion/owl/` | The shared OWL 2 structural model, Functional-Style and XML serialization parsers, and the OWL 2 Mapping to RDF Graphs mapper |
| `src/ingestion/text/` | Shared readers: code-point indexing, markup scanning, RFC 3986 IRI resolution, the positioned XML tree reader, the positioned RFC 8259 JSON reader, the block-subset YAML reader, the OKF v0.3 concept reader, the MediaWiki wikitext reader and the DSN descriptor reader |
| `src/ingestion/assembly/` | The gates: learning, grounding, ontology, consistency, closure, shapes, query, certificate |
| `src/export/index.ts` | Serialising direction: model, catalog, negotiation, writers |
| `src/export/formats/` | The writers behind `exportKnowledge` |
| `src/export/catalog.ts` | The single table of twenty-one formats (media type, extension, input kinds, variants) |

## 3. The contract a new source format implements

A host adds a format by calling `createRegistry([...])` with its own adapter; built-ins go through
the same entry with the same validation and collision rules, so a host adapter has no privilege a
built-in lacks. An adapter declares:

1. `formatId` (any string; built-ins are `csv`, `jsonl`, `markdown`, `transcript`, `tsv`, `html`,
   `xml`, `eml`, `docx`, `xlsx`, `pdf`, `parquet`, `sql`, `turtle`, `ntriples`, `nquads`, `trig`,
   `rdfxml`, `jsonld`, `rdfa`, `obo`, `obo-graphs`, `owl-functional`, `owl-xml`, `codegraph`, `agent-trace`, `shacl`, `skos`, `r2rml`, `okf`, `rif`, `swrl`, `xtm`, `clif`, `biopax`, `ruleml`, `wikitext`, `dsn`, `srx`, `srj`, `sparql-csv`, `sparql-tsv`), `kind`, and `capabilities` from the closed set (`streaming`, `span-addressable`,
   `stable-row-id`, `incremental-cursor`, `bitemporal-columns`, `qualified-names`);
2. detection through `ProbeResult` (`formatId`, `version`, `encoding`, `confidence`) or a signature,
   so a host can choose a path without sniffing bytes itself;
3. a `decode(blob, context)` returning chunks whose `text` is exactly the code-point slice named
   by `span`, or a `Refusal` naming one of the closed reasons — data problems are never throws.

The export half mirrors the same shape: `exportMetadata()` publishes the catalog a host renders in
`OPTIONS`, `exportKnowledge(input, format, options)` is a total function from a discriminated input
to text, and every refusal is an `ExportError` with a closed `code`.

## 4. Format coverage today

**Input — forty-two built-in formats.** Twenty-five input families are in scope for the product
roadmap: `Turtle` (`.ttl`), `N-Triples` (`.nt`), `N-Quads` (`.nq`), `TriG` (`.trig`), `RDF/XML`,
`JSON-LD`, `RDFa`, OWL 2 Functional Syntax (`.ofn`), OWL/XML, OBO Flat File (`.obo`), OBO Graphs
JSON/YAML, SKOS, SPARQL Query Results (JSON/XML/CSV/TSV), SHACL, RIF/SWRL, R2RML, Common Logic
(CLIF/KIF), Topic Maps (XTM), RuleML, BioPAX, plus the corpus carriers DSN, Wiki, CodeGraph, plan
traces and Open Knowledge Format. Twenty-three are implemented as graph/ontology/derived/rule decoders
(`turtle`, `ntriples`, `nquads`, `trig`, `rdfxml`, `jsonld`, `rdfa`, `obo`, `obo-graphs`,
`owl-functional`, `owl-xml`, `codegraph`, `agent-trace`, `shacl`, `skos`, `r2rml`, `okf`, `rif`, `swrl`, `xtm`, `clif`, `biopax`, `ruleml`), four as SPARQL
1.1 result decoders (`srx`, `srj`, `sparql-csv`, `sparql-tsv`), two as page and descriptor readers
(`wikitext`, `dsn`), and thirteen general corpus
formats (`csv`, `tsv`, `jsonl`, `markdown`, `transcript`, `html`, `xml`, `eml`, `docx`, `xlsx`,
`pdf`, `parquet`, `sql`) cover the table and document side — forty-two built-in decoders in
total. The two derived-knowledge families,
CodeGraph and agent behaviour traces, ship as `codegraph` and `agent-trace`; their meaning and
boundaries remain documented in `docs/DESIGN-CODEGRAPH-AND-AGENT-TRACES.md`.

**JSON-LD input.** `jsonld` expands a JSON-LD 1.1 document against local, remote and scoped contexts
and projects it to RDF quads, then normalises those quads onto the same positioned-chunk contract as
the other graph decoders: each chunk is one quad whose `span` anchors the source member it came
from and whose `text` is the code-point slice under that span, with `labels` carrying
`subject`/`predicate`/`object`/`objectKind`, optional `objectDatatype`/`objectLanguage`, and `graph`
for named graphs. `@list` becomes an RDF collection, `@reverse` becomes an inverted quad, blank
nodes are issued through the shared issuer, and a malformed document is a `decode-failed` refusal
whose detail starts with `jsonld: <code>: <message>`. The expansion reuses the positioned RFC 8259
reader in `src/ingestion/text/json.ts` rather than a vendored parser, and the reader is judged
against the W3C `w3c/json-ld-api` `toRdf` suite at 468/468 (346 positive, 106 negative, 16 syntax).

**RDFa input.** `rdfa` evaluates RDFa 1.1 over the same positioned XML tree: the core initial
context (46 prefixes plus the `describedby`/`license`/`role` terms) and the 25 XHTML1 terms; `@prefix`,
deprecated `@xmlns:` and `@vocab`; CURIE/term/IRI resolution with the fixed XHTML default prefix and
ignored `_` prefixes; the RDFa Core 1.1 §7.5 depth-first sequence (`@about`/`@resource`/`@href`/
`@src`, `@property`/`@rel`/`@rev`, `@typeof`, incomplete triples, `@inlist` lists, `@role` to
`xhv:role`); HTML+RDFa's HTML4/HTML5/XHTML5 extensions (default document and head/body subjects,
`<base>`, `@datetime` datatype inference, `<data>`/`<meter>` `@value`, `rdf:HTML`, `xml:lang` over
`@lang`) and the SVG/XML `xml:base` rules. The host is chosen from the extension and then from the
DOCTYPE or root element; one triple becomes one `symbol` chunk anchored to the element that stated
it, with `subject`/`predicate`/`object`/`objectKind` and optional `objectDatatype`/`objectLanguage`
labels. Malformed XML and an empty result are `decode-failed` and `empty`; an unresolvable CURIE or
a relative reference with no base is skipped as the specification requires. `tools/rdfa-suite.py`
reads the W3C RDFa 1.1 suite (`evidence/rdfa-suite.json`): 1,157 instances in scope across
`rdfa1.1`, `rdfa1.1-lite` and `rdfa1.1-role` (388 optional RDFa 1.0, processor-graph and
vocabulary-expansion instances excluded by name); 38 `rdfagraph=processor` / `vocab_expansion=true`
query-param instances are excluded from pure graph comparison, leaving 1,119 — **1,117 pass** (1,111
by direct graph isomorphism and 6 through the suite's own ASK query for six suite defects) and the
last two (`html5-invalid/0295`, `xhtml5-invalid/0295`) are recorded as `knownLimitations` because
their expected graphs follow html5lib's HTML5 tree construction over invalid markup.

**SPARQL results input.** The four SPARQL 1.1 Query Results syntaxes (`srx` W3C XML, `srj` W3C
JSON, `sparql-csv`, `sparql-tsv`) share one result-to-chunk contract in
`src/ingestion/adapters/structured/sparql-results.ts`: a `block` header chunk whose label
`variables` is the `head` variable list in order, and one `row` chunk per solution with
`cells[var]` equal to the canonical term text and per-cell labels `<var>.kind` (`uri`, `bnode`,
`literal`, `triple`) plus `.datatype`/`.language`/`.direction` where the syntax carries them; an
unbound variable is an empty cell with no kind label, an `ASK` result is a single row with
`cells.boolean` and `labels["boolean.kind"]`, and an RDF 1.2 triple term is printed canonically as
`<<( s p o )>>`. `srx` parses a positioned XML tree (`src/ingestion/text/xml.ts`, shared with the
plain-`xml` leaf reader) so a binding's span anchors its element and its `text` is the slice under
that span; `srj` reads the same positions from the JSON reader's offsets; `sparql-csv` performs no
term decoding (CSV carries no term types) and claims a document only on a format hint (0.99) or
when every cell looks like a term (content confidence 0.65, below generic CSV so a plain `.csv`
table is never stolen); `sparql-tsv` parses the SPARQL term grammar (IRI, blank node, quoted
literal with datatype/language/direction, numeric and boolean shorthand) and refuses per line by
column. A malformed document or term is a `decode-failed` refusal naming the line, column or XML
stack; nothing throws. The suite `tools/w3c-sparql-results-suite.py` reads all 527 result documents
under `w3c/rdf-tests`' `sparql/` and cross-checks every document rdflib 7.6 can parse with rdflib's
own result tables.

**OWL 2 syntax input.** `owl-functional` and `owl-xml` share one structural model
(`src/ingestion/owl/types.ts`: documents, 40+ axiom kinds, class expressions, data ranges,
properties, individuals, annotations). The Functional-Style parser handles `Prefix(name:=<IRI>)`,
`Ontology([iri [viri]] Import* (.))`, `#` comments, string escapes, `^^datatype`/`@lang`,
overridable built-in prefixes (`owl`, `rdf`, `rdfs`, `xsd`), a tolerant leading `|` in
`SubClassOf(| …)` and bare-IRI data ranges in `DataSomeValuesFrom`/`DataAllValuesFrom`. The XML
parser reads the positioned XML tree: every `xsd:anyURI` resolves against the XML Base (inherited
`xml:base`), `abbreviatedIRI` requires a `Prefix` declared in the document, entity elements carry
exactly one IRI or abbreviated IRI and must be empty, `<Literal>` takes `xml:lang` or
`datatypeIRI` but not both, `FacetRestriction` accepts a prefixed, absolute or abbreviated facet,
`<Import>` resolves against the base, and the root must be `Ontology` in the OWL namespace. Both
feed one mapping (`src/ingestion/owl/rdf.ts`) that implements the W3C OWL 2 Mapping to RDF Graphs:
the Table 1 main triples, §2.3.1 `owl:Axiom` reification (`annotatedSource`/`annotatedProperty`/
`annotatedTarget`) for annotated axioms, §2.3.2 splitting of symmetric axioms with the annotation
repeated on every pair, §2.3.3 annotations attached directly to the blank node of
`NegativePropertyAssertion` and n-ary `AllDisjoint*`/`AllDifferent`, `owl:onProperties` lists,
`rdf:PlainLiteral` split into datatype plus `@lang`, `xsd:nonNegativeInteger` cardinalities,
`hasSelf "true"^^xsd:boolean`, one list node per facet, and `ObjectInverseOf` flipping in
`ObjectPropertyAssertion`. Each mapped triple becomes one `symbol` chunk anchored to the axiom or
ontology header that stated it, with `subject`/`predicate`/`object`/`objectKind` and optional
`objectDatatype`/`objectLanguage`. Syntax errors are `decode-failed` prefixed `owl-functional:` or
`owl-xml:` with the offset; an empty source is `empty`. `tools/owl2-suite.py` reads the W3C OWL 2
test-suite manifest (`evidence/owl2-suite.json`): all 103 Functional-Style literals decode and,
for the 77 cases carrying an RDF/XML counterpart, 70 are graph-isomorphic, 7 are named
`KNOWN_SUITE_DEFECTS` (mismatches inside the suite's own RDF/XML oracle or a literal rdflib cannot
parse) and 0 fail; the 26 cases without a counterpart are parsed only.

**CodeGraph and agent-trace input.** `codegraph` reads the neutral code-graph envelope v1:
`schemaVersion: 1`, optional header fields (`generatedBy`, `language`, `repo`, `revision`,
`generatedAt`) and `nodes[]`/`edges[]` carrying stable ids, qualified names, kinds, locations,
signatures/docs, edge `source`/`target`/`kind`, `resolution` (`exact` or `heuristic`), `confidence`,
`resolvedBy` and an optional call site. Document-level defects (non-object root, unsupported
`schemaVersion`, non-array `nodes`/`edges`, duplicate node id, `endLine` before `startLine`, wrong
field types) are `decode-failed` prefixed `codegraph:`; a bad node or edge becomes its own refusal
while the remaining units decode. The adapter emits one `block` header plus one `symbol` chunk per
node and per edge, each chunk spanning the source object exactly (`text === slice`), with
`graphElement` (`header`/`node`/`edge`) and typed labels (`symbolId`, `qualifiedName`, `kind`,
`language`, `file`, line/column ranges, `signature`, `doc`; edges add `source`, `target`, `kind`,
`resolution`, `confidence`, `resolvedBy`, `callSiteFile`/`callSiteStartLine`/`callSiteStartColumn`),
plus `repo`/`revision` on every unit. Detection is extension hint `.codegraph.json`/`.cg.json` or a
content check requiring `schemaVersion` with `nodes` and `edges` (0.93, above trigger 0.90).

`agent-trace` reads OpenTelemetry GenAI spans in three shapes through one reader: OTLP JSON
(`resourceSpans[].scopeSpans[].spans[]` with typed attribute values, nanosecond string timestamps
and `status.code` 0/1/2), the neutral trace envelope v1 (`traceId`, optional `conversationId`,
`agent`, `startedAt`, `outcome`, `spans[]` with plain attribute objects and string status) and flat
JSONL (one span per non-blank line). Spans become `row` chunks whose `cells` carry `ordinal`,
`traceId`, `spanId`, `parentSpanId`, `operation`, `status` and `durationMs`; `labels` carry
`traceElement=span`, `contentLevel=metadata`, name, operation, status and optional model, agent,
tool, error type, token counts, duration and `orphan=true` when a named parent is absent from the
span set. JSON documents also emit a `trace-header` `block` counting spans, traces, errors and
orphans, summing tokens and wall-clock duration, and counting omitted content attributes; the
content attributes themselves (`gen_ai.input.messages`, `gen_ai.output.messages`,
`gen_ai.tool.call.arguments`, `input.value`, …) are never copied into labels or cells, and their
count is reported as `contentOmitted`. The raw span text stays addressable through the chunk
span. Document defects and unparsable lines are refused `agent-trace: …`; a bad span is refused
individually; an empty source or no spans is `empty`. Detection is extension hint 0.96
(`.agent-trace.json`/`.agent-trace.jsonl`/`.trace.json`/`.trace.jsonl`), JSONL content 0.96
(beating the generic `jsonl` detector at 0.70) or JSON/OTLP content 0.93. `tools/derived-inputs-suite.py`
decodes the three third-party fixtures and reads them back isomerically.

**SKOS and SHACL input.** The two SKOS/SHACL domain projections share one positioned Turtle
reader (`src/ingestion/rdf/turtle.ts`) with the `turtle` and `trig` decoders, so blank-node labels
and code-point spans agree across all four formats. `skos` reads concept schemes (`block` chunk:
`schemeIri`, optional `title`/`description`/`topConcept`, `conceptCount`), collections (`symbol`:
`collectionIri`, optional `prefLabel`/`member`/`ordered`) and concepts (`symbol`: `conceptIri`,
literal fields `prefLabel`/`altLabel`/`hiddenLabel`/`definition`/`scopeNote`/`notation` with
`text@language` keys, relations `broader`/`narrower`/`related`/`exactMatch`/`closeMatch`/
`broadMatch`/`narrowMatch`/`relatedMatch`/`inScheme`/`topConceptOf`/`memberOf`, `deprecated`),
applying the SKOS Reference entailments (`broader`/`narrower` inverses, symmetric `related` and
match properties, `topConceptOf`/`hasTopConcept` inverses, `topConceptOf` into `inScheme`,
`member` into `memberOf`), merging SKOS-XL label forms and expanding `memberList` (`rdf:first`/
`rdf:rest`). `shacl` reads every subject stating a SHACL shape predicate (excluding the
validation-report half and the SHACL 1.2 `sh:shape` data annotation) as one `symbol` chunk with
`shapeId`, `shapeKind` (`node`/`property`/`both` from `sh:NodeShape`/`sh:PropertyShape`/`sh:path`)
and one label per SHACL predicate by local name, values sorted and joined (`@language` on tagged
literals, lists expanded as `( item … )`, blank nodes by parser label). Both detectors require the
namespace bound to a prefix and a term used in syntax (comments and string literals masked out) on
tokenizable Turtle with no TriG graph block; hints `.skos`/`.skos.ttl` and `.shacl`/`.shacl.ttl`
score 0.97, content 0.96, and `shacl` wins an equal-confidence tie by registration order.
`tools/skos-shacl-suite.py` verifies SKOS against rdflib over 8 Skosmos test vocabularies
(**351 chunks, 336 concepts, 10 schemes, 5 collections, 0 violations, 8/8 detected, statement
counts exact**, including `yso.ttl` 284 chunks / 14,087 statements) and SHACL against W3C
`data-shapes` fixtures cross-checked with rdflib and the Turtle-decoder projection (core 121 files
/ 99 with shapes / 355 chunks / 99 detected / 0 violations / 176 named shapes / 328 values / 0
mismatches; SHACL 1.2 core 197 files / 197 parsed / 174 with shapes / 552 chunks / 174 detected /
0 violations / 301 named shapes / 553 values / 0 mismatches, rdflib 7.6 skipping the 10 RDF 1.2
triple-term files);
the reading is `cortex-docs/evidence/skos-shacl.json`.

**OBO Graphs input.** `obo-graphs` reads the OBO Graphs JSON serialization and its YAML projection
over one positioned document reader (`src/ingestion/derived/obographs.ts`) and a block-subset YAML
reader (`src/ingestion/text/yaml.ts`: block mappings and sequences, one-line flow sequences and
mappings with nested and quoted items, plain scalars with folded continuation lines and quoted
scalars with the YAML 1.2 escape set and folded multi-line quotes, comments, `---`, CRLF; block
scalars, anchors and aliases are refused by name). The document reader carries graphs,
nodes (`id`, `lbl`, `type` in `CLASS`/`INDIVIDUAL`/`PROPERTY`, `propertyType` in
`ANNOTATION`/`OBJECT`/`DATA`) and edges (`sub`, `pred`, `obj`) with their UTF-16 spans, and projects
each one as an anchored chunk: graph `block` (`graphId`, `lbl`, `nodeCount`, `edgeCount`), node
`symbol` (`nodeId`, `lbl`, `nodeType`, `propertyType`) and edge `symbol` (`sub`, `pred`, `obj`),
each with the meta fields as labels (`version`, `deprecated`, `definition`, `synonyms`, `xrefs`,
`comment`, `subset`, `basicPropertyValues`). A malformed graph, node or edge is a `decode-failed`
refusal prefixed `obo-graphs:` that does not hide the other units. The detector scores hint
`.obo.json`/`.obo.yaml`/`.obo.yml`/`.graphs.*` at 0.96 and the `"graphs"`/`"nodes"` JSON or
`graphs:` YAML shape at 0.94 (JSON wins the tie against `trig`'s 0.90 by higher confidence). The
same round fixes the export side: `obo-graphs-json` and `obo-graphs-yaml` now write the edge
subject as `sub`, the key the official OBO Graphs schema and every official example use, where
they wrote `subj` and so produced documents a conforming reader could not read. Acceptance reads
the seven official geneontology/obographs JSON/YAML example pairs (`abox`, `basic`,
`equivNodeSetTest`, `logicalDefinitionTest`, `nucleus`, `obsoletion_example`, `ro`): 14 files,
3,076 chunks, 0 refusals, 0 span-contract violations, labels equal to an independent Python
projection (`readback` 3,076/3,076, 1,538 anchored JSON objects parse back to their source
objects), 7/7 JSON/YAML pairs label-equal, 14/14 detected, exporter `edgesUseSubKey=true` and
`edgesHaveNoSubjKey=true`, `yamlMatchesJson=true` and the exported documents decode back to the
same labels; the 44 MB `hp.json`/`hp.yaml` pair was validated out of tree and is not committed
(`tools/obographs-suite.py`, `evidence/obographs.json`).

**OKF input.** `okf` reads Open Knowledge Format v0.3 concept documents (§4, §5): a Markdown file
whose first line is `---`, whose frontmatter ends at the next `---` and parses as a YAML mapping,
and whose only always-required key is `type`. `src/ingestion/text/okf.ts` projects the frontmatter
to the specification's names — `okfType`, `title`, `description`, `resource`, `tags` (a scalar is
one tag and is never split at commas), `status`, `supersededBy`, `staleAfter`, `generatedBy`/
`generatedAt`, `verifiedBy`/`verifiedAt`, the computed `trustTier` (§5.3: an event is current when
its `at` is at or after `generated.at`, or when `generated` is absent; `human:` actor →
`human-reviewed`, other actor → `machine-confirmed`, no current event → `unverified`), `runtime`,
`parameters`, `computation`, `executorResource`/`executorReceipt`, `attesterResource` and
`usageFrom`/`usageTo`; `null`, an empty string and an empty list are the same as an absent key
(§11.2). Each `sources[]` entry with a non-blank `resource` becomes its own `symbol` chunk
(`source-N`, anchored to its YAML node, carrying `sourceIndex` and `sourceResource` plus the
optional identity/provenance labels); an entry without one is a named `decode-failed` refusal that
keeps the ordinal of the entries after it. Body sections follow the Markdown adapter's heading rule
and carry the targets of inline `[text](target)` links with the fragment removed (images and
reference-style links are not included). A frontmatter with no `type` (`index.md`, `log.md`) keeps
the Markdown adapter. The detector scores `.okf.md`/`.okf` at 0.98 and a closed frontmatter mapping
with a non-blank `type` at 0.97 (above Markdown's `.md` hint 0.95); `tools/okf-suite.py` reads the
official corpus (86 files / 86/86 sha256 matched): 59 concepts decode with **316 chunks (59
concept, 68 source, 189 section), 0 refusals, 0 span-contract violations, 59/59 labels equal to an
independent PyYAML/CommonMark projection**, 59/59 detected as `okf` at 0.97 by content and 0.98
under `.okf.md`, the 27 `index.md`/`log.md` files refused by the okf decoder and named Markdown by
file name (0 okf claims), no synthetic plain Markdown or typeless frontmatter claimed, and the
`exportKnowledge(…, 'okf')` round trip returns the model's labels (2 concepts, 4 files, 0
refusals; `evidence/okf.json`).

**R2RML input.** `r2rml` reads an R2RML mapping document (W3C Recommendation 2012-09-27): each
TriplesMap becomes one `symbol` chunk whose `labels` carry `r2rmlElement`, `triplesMapId`,
`logicalTable` (compact JSON: `kind` `tableName`|`sqlQuery`, `value`, optional `sqlVersion`),
`subject` (a term map: `kind` `constant-iri`|`constant-literal`|`column`|`template`, `value`, optional
`termType`, `language`, `datatype`, `inverseExpression`), optional `subjectClass` and `subjectGraphs`,
`predicateObjectMaps` (JSON array of `{predicates, objects, graphs}`, each entry a term map or a
reference `{ref, joins: [{child, parent}]}`, sorted and deduplicated by canonical JSON) and, when the
document leaves a base IRI in force, `r2rmlBase` (`readTurtle` now returns the effective `@base`/`BASE`
IRI in its result). `src/ingestion/rdf/r2rml.ts` refuses a map with no or several logical tables, no
subject map or a literal subject, a term map with no or contradictory source, an unknown term type, a
non-IRI graph or predicate, a blank-node constant or object, a non-IRI SQL version, an invalid
language tag, a predicate-object map without predicate or object and a join condition without child or
parent — every refusal is `decode-failed` and prefixed `r2rml:` — while keeping the valid maps of a
document that states an invalid one. A map is a TriplesMap when it states `rr:logicalTable` or is
typed `rr:TriplesMap`; the detector scores `.r2rml.ttl`/`.r2rml` at 0.97 and content at 0.96 (namespace
bound and a mapping term in syntax with no TriG graph block), so plain Turtle and the W3C suite's
manifests and direct-mapping graphs stay `turtle`. Acceptance reads the mapping half of the W3C
RDB2RDF R2RML test cases (26 databases, 189 files, 63 mapping documents): 57 documents decode to
**69 triple maps / 139 predicate-object maps / 69 chunks** with 0 span-contract violations and 57/57
label sets equal to an independent rdflib projection, the 6 structurally invalid negative mappings are
refused by name, the 7 schema/SQL/data-level negatives decode as well-formed documents, 63/63 are
detected by content at 0.96 and by `.r2rml.ttl` name at 0.97, 0 non-mapping or synthetic probes are
claimed, and 189/189 files match their sha256. The portal's `materializeR2rml` lifts the official
cases whose `create.sql` loads into SQLite with character columns only and whose maps use no
unsupported feature: **4 matched** of 50 cases, 46 skipped (43 databases with non-character columns;
3 cases whose maps are skipped: 2 `sqlQuery`, 1 graph map, 1 blank-node term map) — `tools/r2rml-suite.py`,
`evidence/r2rml.json`.

**RIF input.** `rif` reads RIF Core rules (W3C Recommendation 2013-02-05) in both concrete
syntaxes into one canonical formula tree. The Presentation Syntax front-end (`src/ingestion/rules/rif.ts`)
is a positioned lexer and recursive-descent parser for `Document`/`Prefix`/`Base`/`Import`/`Group`,
`Forall`/`Exists`, `head :- body`, `And`/`Or`/`External`, atoms, frames, `List`, `Member` and the
term forms (IRI, prefixed name, `_local`, `?variable`, typed/language-tagged literal, number,
`(* … *)` comments); the RIF/XML front-end reuses `parseXml` (now taking the internal DTD entity
declarations the official files carry for `&rif;`, `&xs;` and `&rdf;`) and projects `<Document>`
and bare formula roots onto the same tree, so the two syntaxes compare sentence-for-sentence. The
reader supplies the five implicit RIF-DTB §2.2.2 prefixes (`xs`, `rdf`, `rif`, `func`, `pred`),
refuses a repeated prefix declaration, a reserved prefix rebound to another IRI and an undeclared
prefix by name, resolves relative IRIs against `Base`, and checks safeness and free variables
against the §6.1 binding patterns (`pred:iri-string` `(b,u)`/`(u,b)`, `pred:list-contains` `(b,u)`,
least fixed point over conjunctions, each branch bound for a disjunction). A failed parse is a
`decode-failed` refusal prefixed `rif:`. `src/ingestion/adapters/text/rif.ts` emits one `symbol`
chunk for the directive block (`rifElement=directives`, `rifSyntax`, `rifPrefixes`/`rifImports`
compact JSON, optional `rifBase`) and one `symbol` chunk per accepted sentence (`rifElement=rule`
or `fact`, `rifIndex`, `rifQuantifier`, optional `rifVariables`, `rifSyntax`, and `rifHead`/
`rifBody` or `rifFormula` as compact JSON). The detector scores `.rifps`/`.rifxml`/`.rif` at 0.97,
a RIF root element bound to the RIF namespace (literally or through `&rif;`) or a Presentation
Syntax `Document(` after comments at 0.96, while the W3C test metadata (test vocabulary) stays XML.
Acceptance reads the W3C RIF Working Group Core v1.22 test corpus (245 files, 245/245 sha256): 77
RIF/XML documents decode with **78 sentence chunks, 0 span-contract violations and 77/77 sentence
sets equal to an independent ElementTree oracle** (11 import-only documents decode to a directives
chunk with 20 `Import` records and no sentence, 33 bare formula roots included), 54 Presentation
Syntax files decode directly and **21 bare conclusion fragments** are read in the sibling
premise's directive scope and match the RIF/XML oracle (2 fragment files whose prefixes no sibling
declares are refused with `undeclared prefix`), the 3 NegativeSyntaxTest inputs are refused by
name in both syntaxes (`rule 1 is not safe: …`, `rule 1 has a free variable ?price`), 160/160
corpus files are detected by hint 0.97 and 160/160 under `.rifxml` and by format hint, 127/160 by
content (documents 124, fragments 3), 0/85 metadata/import/version files and 0/4 negative probes
claimed, 2/2 positive probes (a Presentation document after a leading comment, a bare RIF/XML
formula root) detected at 0.96, and two upstream XML authoring quirks (five decimal literals typed
`xs:integer` in `Builtins_Time-premise.rif`, two double-encoded strings in
`Builtins_String-premise.rif`) are recorded by name — `tools/rif-suite.py`, `evidence/rif.json`.

**SWRL input.** `swrl` reads SWRL rules (W3C Member Submission 2004-05-21) in all three concrete
syntaxes into one canonical atom tree (`src/ingestion/rules/swrl.ts`). The XML syntax builds the tree
from `swrlx:Ontology` / `ruleml:imp` (`ruleml:_body`, `ruleml:_head`, `ruleml:_rlab/@href` rule names,
`swrlx:classAtom`, `datarangeAtom`, `individualPropertyAtom`, `datavaluedPropertyAtom`,
`sameIndividualAtom`, `differentIndividualsAtom`, `builtinAtom`, with `owlx:Class`/`owlx:Datatype`
names and `swrlx:iObject`/`dObject` terms including `owlx:DataValue` datatype/language checks) over
`parseXml` with internal DTD entities (`&swrl;`, `&rdf;`, `&ruleml;`); the RDF syntax reuses
`readRdfXmlTriples` (now exported from `rdfxml.ts`, sharing DTD entity scanning through
`text/xml.ts`'s `dtdEntities` with the RIF reader) and the positioned Turtle reader, reading
`swrl:Imp` with `swrl:body`/`swrl:head` as RDF lists (`rdf:parseType="Collection"` or explicit
`rdf:first`/`rdf:rest`/`rdf:nil`), the six atom classes (`ClassAtom`, `IndividualPropertyAtom`,
`DatavaluedPropertyAtom`, `SameIndividualAtom`, `DifferentIndividualsAtom`, `BuiltinAtom`), variables
as `rdf:type swrl:Variable` nodes and rule names as the non-blank `swrl:Imp` node IRI; the
human-readable syntax is a positioned lexer and recursive-descent parser for `a1 ∧ … -> c1`
(also `→`/`⇒` and `&`), `<IRI>` class/property atoms, `swrlb:` built-ins, `sameAs`/`differentFrom`,
`?variable` terms and string, language-tagged, typed, numeric and boolean literals. Atoms are
`class`/`range`/`object`/`data`/`same`/`different`/`builtin`; terms are variable (`v`), individual
(`i`) or literal (`d`, datatype plus optional language); the human-readable syntax does not separate
object from data properties, so the reader treats an atom whose second argument is a literal as a
data atom and any other second argument as an object atom, and it accepts only `<IRI>` or `swrlb:`
atom names (a bare name is refused by name). A rule whose head is empty is refused (`unsafe rule: no
head atom`), a head variable absent from the body is refused (`unsafe variable ?x`), a class
description other than a named class or datatype is refused (`unsupported class description …`),
and each refused rule is kept apart from the accepted ones. `src/ingestion/adapters/structured/swrl.ts`
emits one `symbol` chunk per accepted rule (`swrlElement=rule`, `swrlIndex`, `swrlSyntax`,
`swrlHead`/`swrlBody` as compact JSON atom arrays, optional `swrlVariables` and `swrlName`). The
detector scores `.swrl`/`.swrlx` at 0.97 and content at 0.96: a `swrlx` ontology, a SWRL `Imp` graph
in RDF/XML or Turtle, or a human-readable rule with an arrow and an atom (parenthesised arguments,
`swrlb:` built-in or an `<IRI>(` call) outside XML/Turtle/Turtle-document exclusions. Acceptance
reads the 9 official submission files (6 `.swrlx`, 3 `.owl`), 20 constructed cases and 3 probes: 21
files decode to 25 rules and 94 atoms (class 23, range 1, object 45, data 15, same 3, different 3,
builtin 4), 151 variables, 3 individuals and 10 literals, 0
span-contract violations, 21/21 oracle-equal and 32/32 detected, 12 refusals by name including the
three upstream examples that use an unsupported class description or violate safeness, 3 syntaxes
consistent and 0 non-SWRL claims among 80 probes — `tools/swrl-suite.py`, `evidence/swrl.json`.

**XTM input.** `xtm` reads Topic Maps XML 2.0/2.1 (ISO/IEC 13250-3) over the positioned XML tree
(`src/ingestion/topicmaps/xtm.ts`). The root `topicMap` requires a `version` of `2.0` or `2.1`,
optional `reifier`/`itemIdentity` children and `mergeMap` children before any topic or association;
a `mergeMap` is recorded by href and never loaded. In XTM 2.0 a topic must carry an `id` (an XML
ID) and a topic reference `href` must include a `#` fragment; XTM 2.1 adds the
`subjectIdentifierRef`, `subjectLocatorRef` and `reifier` elements, and a topic has exactly one of
the four identity forms (`id`, item identifier, subject identifier, subject locator). Topics carry
names (each with an optional type, scope and variants), occurrences (`resourceRef` or
`resourceData`, the datatype defaulting to `xsd:string`, `xsd:anyURI` resolved against the document
IRI and `xsd:anyType` refused), types (`instanceOf`) and scopes; associations carry types, scope
and roles. Topics are unified by item identifiers, ids, subject identifiers and subject locators
(union-find), item identifiers shared across kinds are refused (`item identifier "…" is shared by
a topic map and a topic`), `reifier` names must be unique over the folded statements, a variant
scope must be a strict superset of its name scope, equivalent names/variants/occurrences/roles/
associations fold by signature, and every structural defect is refused as `xtm: …` rather than
thrown. `src/ingestion/adapters/structured/xtm.ts` emits the `topicmap` block (the root open tag)
and one `symbol` chunk per topic (`topic-N`) and per association (`association-N`) sorted by span
start, with `xtmElement`, `xtmVersion`, optional `xtmId`/`xtmIndex` and the compact JSON lists
`xtmItemIdentities`, `xtmMergeMaps`, `xtmSubjectIdentifiers`, `xtmSubjectLocators`, `xtmTypes`,
`xtmNames`, `xtmOccurrences`, `xtmRoles`, `xtmScope`. The detector scores a `.xtm` hint at 0.97 and
the XTM namespace declaration on a `topicMap` root at 0.96; XTM 1.0 (another namespace) and plain
XML stay theirs. Acceptance reads the `heuer/cxtm` corpus — 176 files (161 valid, 13 invalid, 2
probes): 161/161 valid documents decode to 146 topics and 46 associations (57 names, 24 variants,
25 occurrences, 74 roles, 36 subject identifiers, 11 subject locators, 32 item identities, 13
merge maps) with 0 span/id/order/label violations and 161/161 equal to an independent ElementTree
oracle, 13/13 invalid documents refused by name, 176/176 SHA-256 matched, 161/161 detected by
content and 149 by name hint (the 12 extensionless `.sub` documents carry no hint), and 0 of 82
non-XTM probes claimed — `tools/xtm-suite.py`, `evidence/xtm.json`. Known limits: no full TMDM
merge (`mergeMap` is not loaded), no `xsd:anyType`, no CXTM canonical numbering and no XTM 1.0.

**Common Logic input.** `clif` reads Common Logic (ISO/IEC 24707) in the CLIF and KIF concrete
syntaxes (`src/ingestion/clauses/common-logic.ts`). A positioned S-expression reader handles `;`
line comments, `/* … */` block comments, single- and double-quoted strings (including the raw
string token) and code-point starts for every form; dialect detection looks for CLIF markers before
KIF markers, and a file whose syntax is not explicit is read in the detected dialect. The top level
accepts `cl-text` with an optional name and body, `cl-module`, `cl-imports` (recorded, never
fetched), `cl-comment` and bare sentences. CLIF formulas use `and`/`or`/`not`/`if`/`iff`/`forall`/
`exists`/`=` and KIF uses `=>`/`<=>`; terms are variables `?x`, names, strings, integers, function
applications and zero-arity atoms, with typed bindings `(x Class)` in quantifiers. `readClif`
returns `{ status, syntax, … }` with a typed formula tree and collected variables per sentence; a
malformed sentence is refused with a named failure carrying its real code point while the remaining
sentences decode, and an unbalanced parenthesis list or a malformed text/module header fails the
document. `src/ingestion/adapters/structured/clif.ts` emits the `text` block for the text header,
one `module-N` block per module and one `sentence-N` symbol per sentence sorted by span start, with
`clifElement`, `clifSyntax`, optional `clifName`/`clifImports`/`clifModule`, `clifIndex`,
`clifFormula` (JSON) and optional `clifVariables`; a `.clif`/`.kif` hint or content detection
scores 0.97/0.96 and plain S-expression text stays other formats. Acceptance reads a 132-file
subset of the community `gruninger/colore` corpus plus constructed KIF/module cases and 2 probes —
136 fixture files (sha256 136/136): 128 valid documents and 4 partial documents decode to 496
sentences with 132/132 equal to an independent Python S-expression/formula oracle, 8 sentence
refusals across those 4 files match the expected names (6/6 refusal files), 2 upstream
unbalanced-parenthesis files refuse the document, 0 span/id/order/label violations, 132/132
detected by name and content with `clif` winning the tie, and 0 of 80 non-CLIF probes claimed —
`tools/clif-suite.py`, `evidence/clif.json`. Known limits: ISO/IEC 24707 publishes no official
conformance suite and the corpus is a community ontology repository; KIF, strings, modules and
typed variables are constructed fixtures; imports are recorded and not resolved.


**BioPAX input.** `biopax` reads BioPAX pathway documents — Biological Pathway Exchange, an OWL DL
ontology serialised as RDF/XML and, in practice, Turtle (`src/ingestion/rdf/biopax.ts`). A subject
becomes an entity only when typed by a class in the Level 3 namespace
(`http://www.biopax.org/release/biopax-level3.owl#`) or the Level 2 namespace
(`http://www.biopax.org/release/biopax-level2.owl#`); a subject that only appears as the object of
a property is a reference and a subject with BioPAX predicates but no BioPAX type is not projected.
Level 2 class and property names are upgraded by name through Paxtools' published
`classesmap.properties` and `propsmap.properties` tables (participants map to `PhysicalEntity`, and
the Level 2 `DIRECTION` literals `PHYSIOL-LEFT-TO-RIGHT`/`IRREVERSIBLE-LEFT-TO-RIGHT`/`L-R` and
their right-to-left spellings normalise on `catalysisDirection` only), while an unmapped term keeps
its source spelling instead of being guessed. Literals keep a language tag as `text@language`,
datatypes are not spelled, and class names, property names and property values are sorted by code
unit and deduplicated. XML input runs through the shared RDF/XML evaluator with its code-unit spans
converted to code points, Turtle input through the shared Turtle reader; a relative IRI resolves
against the source URI or, on a portal upload without an absolute URI, against the fixed synthetic
base `https://cortex-e.invalid/biopax/document`. `src/ingestion/adapters/structured/biopax.ts`
emits one `symbol` chunk per typed entity (`entity-N`) whose span covers every statement about that
subject, labelled `biopaxElement=entity`, `biopaxClass` (sorted canonical classes), `biopaxIri`,
`biopaxLevel` (`2`/`3`) and one label per canonical property name holding its sorted comma-joined
values; the detector scores `.biopax.owl`/`.biopax.rdf`/`.biopax.ttl`/`.bp.owl` at 0.97 and content
at 0.96 (a bound namespace plus a BioPAX class element in XML, or a bound namespace plus a BioPAX
class term in Turtle), above the generic RDF/XML and Turtle hints so a BioPAX `.owl` keeps its own
decoder; Level 1, plain OWL/RDF and non-BioPAX Turtle stay theirs. Acceptance reads 36 fixture files
(26 `.owl` examples from the MIT-licensed `BioPAX/validator` repository at commit `9c4dae68`, two
Turtle paths and eight probes): 28 valid documents decode to **1,387 entities** (1,379 from the
validator examples, 8 from Turtle; 1,190 Level 2 and 197 Level 3 across 3 Level 2 documents; 1,387
class assignments, 3,154 property labels, largest file 1,133 entities) with 0 refusals, 0
span/id/order/label violations, 28/28 equal to an independent `rdflib` projection, 28/28 detected
by content and file-name hint, and 0 of 108 non-BioPAX probes claimed — `tools/biopax-suite.py`,
`evidence/biopax.json`. Known limits: BioPAX publishes no conformance test suite and the fixtures
are the upstream validator examples; the Level 2 upgrade is by name and does not rebuild
participant/stoichiometry models; Level 1 is not claimed; `owl:imports` is recorded and not fetched;
semantic validator rules are not run; Turtle fixtures are constructed; relative IRIs use the fixed
synthetic base.

**RuleML input.** `ruleml` reads Deliberation RuleML 1.0-family documents in their XML syntax (`RuleML` root in `http://ruleml.org/spec`; `src/ingestion/rules/ruleml.ts`). Namespaces are resolved prefix-aware, so the default namespace, any bound prefix and mixed prefixes project the same; a document whose root is not `<RuleML>` or is outside the RuleML namespace is refused whole, as is malformed XML (internal DTD entities are expanded from the document itself, no external DTD or schema is fetched). The core grammar is claimed: `<act>` wrappers and `<Assert>`/`<Retract>`/`<Query>`/`<Rulebase>` performatives over `<Atom>`, `<Implies>`, `<Equivalent>`, `<And>`, `<Or>`, `<Forall>`, `<Exists>`, `<Neg>`/`<Naf>`, `<Equal>` and `<Expr>`, with terms `<Var>`, `<Ind>`, `<Data>`, `<Skolem>`, `<repo>`/`<resl>`, `<Fun>` and `<slot>`; annotations and extensions outside the core (`<meta>`, `<oid>`, `<degree>`, `<Reify>`, `<Subsumes>`, `<Abduce>`) and grammar-breaking constructs (an implication missing an edge, a quantifier without variables, a rest variable without a `<Var>`, …) are refused by name (`ruleml: …`) while the remaining formulas still decode. Each accepted formula is canonicalised — an `op` edge or direct `<Rel>`, `if`/`then` or positional implication, `left`/`right` or positional equation, a `declare` wrapper or bare quantifier variable produce one tree — and anchored on its source element; variable names are collected from the bindings and the body. `src/ingestion/adapters/structured/ruleml.ts` emits one `block` chunk per `act` wrapper (`act-N`) and per performative (`performative-N`), with `rulemlElement`, optional `rulemlPerformative`/`rulemlMapClosure`/`rulemlActIndex`, and one `symbol` chunk per accepted formula (`formula-N`) labelled `rulemlElement=formula`, `rulemlIndex`, `rulemlKind`, `rulemlPerformative`, the compact JSON `rulemlFormula` and optional `rulemlVariables`/`rulemlMapClosure`/`rulemlActIndex`/`rulemlName`; `.ruleml` hints at 0.97 and content at 0.96 (root `<RuleML>` in the RuleML namespace), so legacy 0.91, SWRL XML (`ruleml:imp`) and other XML stay theirs. Acceptance reads 14 fixture files (8 examples from the `RuleML/deliberation-ruleml` branch `1.03` at commit `aba0edfff41f98231879cdc2a161fa6112ecaba0`, 2 constructed documents and 4 probes): 10 valid documents decode to **14 blocks and 41 formulas** with 7 named refusals (46 variables, 10 formula kinds), 0 span/id/order/label violations, 10/10 equal to an independent Python `ElementTree` oracle, 10/10 detected by content and by `.ruleml` file name, and 0 of 104 non-RuleML probes claimed — `tools/ruleml-suite.py`, `evidence/ruleml.json`. Known limits: RuleML publishes grammars and examples, not one conformance suite, and the upstream repository has no standalone `LICENSE` file (its XSD/XSLT headers carry the RuleML Specification License 1.0, disclosed in `tools/fixtures/ruleml/LICENSE.txt`); only the core grammar is claimed and two official examples take the partial path (one `<meta>` annotation, one nameless `<Skolem/>`); legacy 0.91 is not claimed; the reader projects formulas and never runs a reasoner.

**Wikitext input.** `wikitext` reads MediaWiki wikitext (`src/ingestion/text/wikitext.ts`): before any structural scan, comments (`<!-- … -->`) and the content of the literal extension tags `<nowiki>`, `<pre>` and `<code>` are masked to spaces with every offset kept, so a heading, link, template or table written inside one is never read as structure; a malformed comment or an unclosed literal tag is refused by name (`unclosed comment`, `unclosed nowiki`, …) and its text stays masked to the end of the document. The structural scan then reads `== Heading ==` lines (2-6 equal signs on both sides) as section boundaries (a preamble region before the first heading, `section-N` with `heading`/`level` after it), internal links (`[[Target|label]]`, `[[Target#fragment]]`), external links (`[https://… label]`, `<url>`, bare URLs), nested `{{template|arg}}` invocations with positional and named arguments, `{| … |}` tables counted by rows and cells with their first caption, and list items counted per document (`listItems`); a structurally malformed construct (`unclosed table`, `unclosed template`, `unclosed link`, `empty template name`, `empty link target`) is refused by name while the rest of the page still decodes. `src/ingestion/adapters/text/wikitext.ts` emits one `block` per section (`preamble` or `section-N`, labels `heading`/`level` or `region: preamble`) and one `symbol` per link (`link-N`: `wikitextElement=link`, `wikitextLinkKind`, `wikitextTarget`, optional `wikitextLabel`/`wikitextFragment`), template (`template-N`: `wikitextTemplate`, compact JSON `wikitextArguments`, `wikitextArgumentCount`) and table (`table-N`: `wikitextRows`, `wikitextCells`, optional `wikitextCaption`), sorted by `span.start`; `.wiki`, `.wikitext`, `.mediawiki` and `.wt` hint at 0.97 and content at 0.94 (a heading line, or two of `[[ ]]`, `{{ }}` and `{|`+`|}`), so XML, HTML, JSON, Markdown and plain prose stay theirs, and a page with no structure at all is refused `empty`. Acceptance reads 38 fixture files (16 inputs from the MediaWiki `parserTests.txt` at tag `1.43.0`, commit `8216997f`, sha256 `d2311ce3…`, 13 constructed documents and 9 probes; the upstream GPL-2.0-or-later licence is disclosed in `tools/fixtures/wikitext/LICENSE.txt`): the 29 valid documents decode to **40 sections, 22 links, 11 templates, 7 tables, 16 list items and 8 named refusals**, 0 span/id/order/label violations, 29/29 equal to an independent Python oracle, 8/29 content-detected, 29/29 file-name winners and hinted, and 0 of 109 non-wikitext probes claimed — `tools/wikitext-suite.py`, `evidence/wikitext.json`. Known limits: templates are not expanded and parser functions and extension tags are not evaluated, table rows and cells are counted by row and separator lines rather than parsed as HTML, links keep their source text without entity or percent-decoding, and list-only pages are recognised by file name, not by content.

**DSN input.** `dsn` reads data-source descriptors in the three forms this repository claims (`src/ingestion/text/dsn.ts`): a connection URI (`postgresql://user:secret@host:5432/db?sslmode=require`, `jdbc:postgresql://…`, `mongodb+srv://…`, IPv6 hosts, query parameters), a `;`-separated connection string (`Server=…;Database=…`, with `{braced}`, `'single-quoted'` and `"double-quoted"` values that may contain separators) and an ODBC `.dsn`/`odbc.ini` section file (`[section]`, `key=value`, `;` and `#` comment lines). Every parameter is normalised to `{ key, category, value?, secret, section? }` with a fixed category (`driver`, `location`, `database`, `credential`, `option`); a credential key (`password`, `passwd`, `pwd`, `secret`, `token`, `apikey`, `accesskey`, `privatekey`, `passphrase`, `credential`, `accountkey`, `saslpassword`) is never copied out: the parameter carries `secret: true` and no value, and its span anchors the key token only (for a URI userinfo password, the `:` separator). A missing `=`, an empty key, an unclosed quote or brace, an empty section name and a malformed port are refused by name (`dsn: …`) while the other parameters still decode; a document that is not a descriptor (`not a data source descriptor`), carries an unsupported URI scheme, or has neither a host nor a database path is refused whole. `src/ingestion/adapters/text/dsn.ts` emits one `block` per INI section (`section-N`, `dsnElement=section`, `dsnSection`) and one `symbol` per parameter (`param-N`, `dsnElement=parameter`, `dsnForm`, `dsnKey`, `dsnCategory`, `dsnValue` or `dsnSecret=present`, optional `dsnSection`), sorted by `span.start`, and never emits a chunk whose text, labels, id or refusal detail contains a secret; `.dsn`, `.odbc.ini` and `odbc.ini` hint at 0.97 and content at 0.95 (a known-scheme URI, an INI file with an ODBC/DSN section or a recognised data-source key, or a connection string with at least one recognised identifier-shaped key), so generic `key=value` config, generic INI sections, web URLs and SQL stay theirs. Acceptance reads 26 fixture files (16 constructed descriptors in the three forms and 10 probes; the Microsoft ODBC and PostgreSQL libpq documents the descriptor shapes follow are disclosed in `tools/fixtures/dsn/LICENSE.txt`): the 16 valid descriptors decode to **3 sections, 53 parameters and 5 withheld secrets** with 0 secret leaks, 16/16 equal to an independent Python oracle, 12/16 content-detected, 16/16 file-name winners and hinted, and 0 of 110 non-DSN probes claimed — `tools/dsn-suite.py`, `evidence/dsn.json`. Known limits: the reader never resolves, validates or connects to a data source, the credential key list is a fixed normalised-name pattern rather than a schema per driver, non-ASCII or quoted secrets are withheld by position rather than decoded, and the three claimed forms are a subset of the driver-specific connection syntaxes in the wild.

**Output — twenty-one formats.** RDF 1.1 Turtle, N-Triples, N-Quads, TriG, RDF/XML and JSON-LD;
OWL 2 Functional, OWL/XML and Manchester; SKOS and SHACL as profiled Turtle; SPARQL results JSON,
XML, CSV and TSV; tabular CSV and TSV; OKF v0.3 bundles with trust signals and `log.md`; OBO Flat
File 1.4, OBO Graphs JSON and OBO Graphs YAML. From round 270 the Turtle, TriG, N-Triples and
N-Quads writers also carry the RDF 1.2 surface: a graph whose terms need it announces the minimal
version (`@version "1.2" .` / `VERSION "1.2"`, `1.2-basic` when only directional strings appear),
triple terms print `<<( s p o )>>` (nested allowed), directional literals `"v"@lang--dir` with the
`rdf:dirLangString` datatype, and a triple term in subject position is refused by name in all four
syntaxes. A graph with no RDF 1.2 term is byte-for-byte the RDF 1.1 output; RDF/XML, JSON-LD, OWL,
SKOS, SHACL and the SPARQL result writers remain RDF 1.1-only and refuse a triple term or
directional string through `flatTerm` (`unsupported-term`). The RDF/XML reader reads the RDF 1.2
XML surface as well: `rdf:version` (`1.1`, `1.2`, `1.2-basic`) inherited per element, the ITS
`its:dir`/`its:version` attributes consumed under a 1.2 announcement to turn language literals
into `rdf:dirLangString`, `rdf:annotation`/`rdf:annotationNodeID` reifiers (`reifier rdf:reifies
<<( s p o )>>` beside the assertion, independent of `rdf:ID` reification), `rdf:parseType="Triple"`
(two negative cases and 29 eval cases), and `rdf:parseType="Literal"` now emits the Exclusive XML
Canonicalization lexical form of its content (empty elements expanded, visibly utilized namespaces
declared once per subtree, attributes sorted by namespace IRI then local name, text and attribute
escaping) instead of the raw source slice.

From round 271 the `ntriples` and `nquads` exporters add a `canonical` variant beside `standard`
(W3C RDF 1.2 N-Triples/N-Quads §3 canonical form): no `VERSION` line, `xsd:string` omitted,
lower-case language tags and directions, seven ECHAR escapes plus uppercase-hex `\uXXXX` for
`U+0000`–`U+0007`, VT, `U+000E`–`U+001F`, DEL, `U+FFFE`, `U+FFFF` and lone surrogates, IRIREF
forbidden characters escaped, one U+0020 between terms, and the caller's statement order without
sorting or deduplication (the canonical form fixes spelling, not order). Both variants are
declared on the catalog row, so `exportKnowledge(input, 'ntriples', { variant: 'canonical' })`,
`POST /convert` and the batch convert form reach it through the existing `variant` field. The
N-Triples/N-Quads reader also skips horizontal white space between a literal and its `@lang` tag
or `^^` datatype marker.

## 5. Self-built versus npm dependencies

Every decoder and every serialiser is self-built; the package has exactly one runtime dependency,
`@agentix-e/cortex-core`. The decision is not NIH:

1. **The anchor invariant is not exportable from a parser library.** Every decoded chunk must carry
   a code-point `span` into the decoded text with `text === slice(source, span)`, enforced at the
   boundary. General parsers hand back an AST without source offsets in code points.
2. **Refusals are a typed surface.** A host has to tell "two lines refused: unclosed quote at 37"
   from "decoded"; parser libraries throw, and mapping their errors onto a closed reason vocabulary
   would still leave the exact case unknown.
3. **Coverage and determinism.** The vitest per-file gate holds every source file at 95% on four
   dimensions; third-party parser code is neither measured by that gate nor deterministic across
   versions.
4. **What npm is used for**: only as a dev-time oracle outside the runtime. `rdflib` 7.6, `PyYAML`,
   `obonet` and the official W3C `rdf-tests` suite judge the emitted text in
   `tools/__tests__/test_export_interop.py` and `tools/w3c-rdf-suite.py`; the official W3C
   `json-ld-api` `toRdf` suite in `tools/w3c-jsonld-suite.py` judges JSON-LD input, and the
   `w3c/rdf-tests` SPARQL results suite in `tools/w3c-sparql-results-suite.py` judges the four
   result decoders, the official W3C RDFa 1.1 test suite in `tools/rdfa-suite.py` judges the RDFa
   decoder, the W3C OWL 2 test suite in `tools/owl2-suite.py` judges the Functional-Style and
   XML decoders against the OWL API's RDF/XML serialisations, and `tools/derived-inputs-suite.py`
   reads back the `codegraph` and `agent-trace` decoders against fixtures produced by
   `@colbymchenry/codegraph` and the OpenTelemetry JS SDK plus an independent Python parse of the
   source, `rdflib` judges the SKOS projection and SHACL statements over the W3C `data-shapes` and
   Skosmos fixtures in `tools/skos-shacl-suite.py`, and `PyYAML` parses the official
   geneontology/obographs JSON/YAML example pairs in `tools/obographs-suite.py` so the YAML
   reader's output is compared value by value against an independent YAML implementation, and
   `PyYAML` plus a CommonMark section/link scan project the 59 official OKF concept documents in
   `tools/okf-suite.py` independently of the `okf` decoder, and `rdflib` parses and projects the 63
W3C R2RML mapping documents in `tools/r2rml-suite.py` independently of the `r2rml` reader, and
`tools/swrl-suite.py` projects the 9 official SWRL files and 20 constructed cases with an independent
Python `ElementTree` projection, and `tools/xtm-suite.py` projects the 161 valid `heuer/cxtm`
documents with an independent `ElementTree` oracle (an external corpus, not a W3C suite; no npm
XTM parser is added, so `xtm` is self-built like the rest of the package), and
`tools/clif-suite.py` proves the Common Logic reader against an independent Python
S-expression/formula oracle over the 132-file COLORE subset (no npm Common Logic parser is added), and
`tools/biopax-suite.py` proves the BioPAX reader against an independent `rdflib` parse and projection
over the 36 fixtures (no npm BioPAX parser or wrapper is added), and `tools/ruleml-suite.py` proves the RuleML reader against an independent Python `ElementTree` projection over the 14 fixtures (no npm RuleML parser is added), and `tools/wikitext-suite.py` proves the wikitext reader against an independent Python projection over the 38 fixtures (no npm wikitext parser is added: the registry packages are single-purpose grammars or formatters without spans or refusals), and `tools/dsn-suite.py` proves the DSN reader against an independent Python oracle over the 26 fixtures (no npm DSN parser is added: the published parsers are single-dialect and carry neither spans nor a withhold contract). They never ship.

If a future syntax (for example full SPARQL 1.1 evaluation) demands a mature engine, the route is an
injected port the host supplies, not a runtime dependency added to this package — the same pattern
`cortex-ai` uses for model providers.

## 6. Evidence gates

- `packages/cortex-io` — 118 source files, 1,179 tests in 79 test files, 95/95/95/95 per-file
  coverage or better on every gated file (package mean 99.84/99.56/100.00/99.90), 100/100/100/100
  on the RDF/XML reader (`adapters/structured/rdfxml.ts`, including the RDF 1.2 surface and the
  XML literal canonicaliser), the JSON-LD reader, the XML tree
  reader, the five SPARQL result modules, the six RDFa modules, the five OWL 2 modules, the five
  derived-input modules, the six RDF/SKOS/SHACL modules, the three OBO Graphs modules, the three
  OKF modules, the four rule modules, the two Common Logic modules, the two BioPAX modules, the two
  wikitext modules and the two DSN modules (`text/xml.ts`, `adapters/structured/sparql-results.ts`, `srx.ts`, `srj.ts`,
  `sparql-csv.ts`, `sparql-tsv.ts`, `rdfa/{types,context,curie,evaluate,literal}.ts`,
  `adapters/structured/rdfa.ts`, `owl/{types,rdf,functional,owlxml}.ts`,
  `adapters/structured/owl.ts`, `derived/{support,codegraph,trace,obographs}.ts`,
  `adapters/structured/{codegraph,agent-trace,obo-graphs}.ts`,
  `ingestion/rdf/{turtle,skos,shacl,vocabulary}.ts`, `adapters/structured/{skos,r2rml,shacl,okf,swrl,xtm,ruleml}.ts`,
  `ingestion/rules/{swrl,ruleml}.ts`, `ingestion/topicmaps/xtm.ts`, `ingestion/clauses/common-logic.ts`,
  `ingestion/rdf/biopax.ts`, `adapters/structured/biopax.ts`, `text/{yaml,okf}.ts`,
  `text/{wikitext,dsn}.ts` and `adapters/text/{wikitext,dsn}.ts`; `ingestion/rdf/r2rml.ts` at 99.4/97.43/100/100, the uncovered branches
  defensive checks unreachable after the earlier refusals fire).
- W3C RDF 1.1 suite (`tools/w3c-rdf-suite.py`): decoding 993/993 across the five decoders (turtle
  313, n-triples 70, n-quads 87, trig 357, rdf-xml 166), export round-trip 2,460/2,484 with zero
  failures (every remaining refusal is XML 1.0 input it cannot carry: 18 C0-control literals and
  the one empty graph the portal refuses as an upload).
- W3C RDF 1.2 suite (`tools/w3c-rdf12-suite.py`): **269/269** across the five syntax suites the
  readers accept the 1.2 surface of (rdf-turtle 109/109, rdf-trig 64/64, rdf-n-triples 34/34,
  rdf-n-quads 31/31, rdf-xml 31/31 = 29 eval + 2 negative), with the expected `.nt`/`.nq` results
  read by a small N-Triples/N-Quads 1.2 reader and compared by blank-node isomorphism that sees
  triple terms and blank graph names. The two `c14n` manifests score **82/82** (rdf-n-triples
  41/41, rdf-n-quads 41/41): each expected canonical document is compared byte for byte with the
  output of `convertUpload` followed by the `canonical` variant; the reader's horizontal white
  space tolerance (`"Alice" @en`, `"2"  ^^  <…>`) closed the only decoding gap the manifests
  exposed. The same tool rounds every eval result (87 files: 80 triple-term, 4 directional, 3 plain) through
  `convertUpload` and the four RDF 1.2 writers and reads the output back: **348/348** round trips,
  one `refused: empty` per syntax for the zero-triple `rdf12-xml-tt-01` expected result (the upload
  path refuses a zero-byte file and the empty graph has nothing to write), zero failures; the
  committed reading is `cortex-docs/evidence/w3c-rdf12-suite.json`; `tools/__tests__/test_w3c_rdf12.py`
  carries 11 cases.
- RDF 1.2 competitor graph reading (`tools/rdf12-competitors.py`): the same expected files
  measured through Jena 6.4.0 and rdflib 7.6.0 instead of `cortex-io`. On the 82 `c14n` inputs
  Jena reads 82/82 and writes **64/82** byte-exact (rdf-n-triples 31/41, rdf-n-quads 33/41),
  rdflib parses 66/82 and writes **44/82** byte-exact after a trailing-newline tolerance
  (rdf-n-triples 20/41, rdf-n-quads 24/41; 0/41 exact in N-Quads). On the 29 RDF/XML 1.2 eval
  inputs Jena parses 29/29 with **27/29** graphs isomorphic to the expected result (two differ:
  `rdf12-xml-dir-02` writes `"bar"@en--ltr` where the suite expects `"bar"@en`, and
  `rdf12-xml-tt-01` writes one triple where the suite expects an empty graph) and rejects both
  negative syntax inputs; rdflib parses 23/29 with **2/29** isomorphic and accepts both negative
  inputs. `cortex-io` scores 82/82 and 29/29 on the same files. RDF4J 5.3.3 is recorded as unable
  to read the RDF 1.2 surface and not scored; the committed reading is
  `cortex-docs/evidence/rdf12-competitors.json`; `tools/__tests__/test_rdf12_competitors.py`
  carries 7 cases (6 offline and 1 opt-in live run).
- W3C RDF 1.2 syntax acceptance (`tools/competitor-acceptance.py`, `rdf12` section): **180/180**
  positive and negative syntax cases accepted/refused as the suite expects through the built
  decoders, beside Jena 6.4.0 **166/180**, RDF4J 5.3.3 **102/180** and rdflib 7.6.0 **80/180**;
  the committed reading is `cortex-docs/evidence/competitor-acceptance.json`.
- W3C JSON-LD 1.1 `toRdf` suite (`tools/w3c-jsonld-suite.py`): 468/468 (346 positive, 106
  negative, 16 syntax); the committed reading is `cortex-docs/evidence/w3c-jsonld-suite.json`.
- W3C SPARQL results suite (`tools/w3c-sparql-results-suite.py`): **527/527** across the four
  result decoders (srx 465, srj 55, sparql-csv 4, sparql-tsv 3), rdflib 7.6 agreeing on 472/472
  documents of the 523 it can parse (51 skipped: RDF 1.2 triple terms), 0 diverged; the committed
  reading is `cortex-docs/evidence/w3c-sparql-results-suite.json`.
- W3C SPARQL results acceptance (`tools/competitor-acceptance.py`, `sparqlResults` section):
  **527/527** through the built registry (`createBuiltinRegistry().resolve(formatId, '1')`), beside
  Jena 6.4.0 **527/527**, RDF4J 5.3.3 **523/527** (four `sparql12` JSON results carrying `its:dir`
  refused with `Unexpected field name: its:dir`) and rdflib 7.6.0 **507/527** (18 JSON and 2 XML
  triple-term documents refused); the committed reading is
  `cortex-docs/evidence/competitor-acceptance.json`.
- W3C RDFa 1.1 suite (`tools/rdfa-suite.py`): **1,117/1,119** (rdfa1.1 903/905, rdfa1.1-lite
  187/187, rdfa1.1-role 27/27; 1,111 direct + 6 ASK fallbacks for suite defects; 2 html5lib-tree
  limitations recorded), 388 optional instances excluded by name, 38 query-param variants excluded
  from the pure graph comparison; the committed reading is `cortex-docs/evidence/rdfa-suite.json`.
- W3C OWL 2 suite (`tools/owl2-suite.py`): **103/103** Functional-Style literals decoded (83
  premise, 18 conclusion, 2 nonconclusion, 0 refused) and **70/77** RDF/XML counterparts
  isomorphic, 7 named suite defects, 0 failed (26 cases parsed only); the committed reading is
  `cortex-docs/evidence/owl2-suite.json`.
- Derived-input read-back (`tools/derived-inputs-suite.py`, committed as
  `evidence/derived-inputs.json` in `cortex-docs`): 3 third-party fixtures — `codegraph-sample.json`
  (7 nodes, 12 edges, 20 chunks, provenance `@colbymchenry/codegraph@1.6.7`), the OTel OTLP JSON
  trace (4 spans, 5 chunks, duration 1.04 ms, 2 content attributes omitted) and its JSONL projection
  (4 rows, 4 chunks) — decode with **29 chunks, 0 refusals, 0 span-contract violations**, and every
  label/cell set reconstructs its source (isomorphic; OTLP and JSONL span labels are identical).
  `test_derived_inputs.py` (17 tests) pins the reading and its helper rules.
- SKOS and SHACL read-back (`tools/skos-shacl-suite.py`, committed as `evidence/skos-shacl.json` in
  `cortex-docs`): **SKOS** — 8 Skosmos test vocabularies (336 concepts, 10 schemes, 5 collections,
  351 chunks, 0 refusals, 0 span-contract violations), read-back **True**, statement match
  100% (`yso.ttl` 14,087/14,087), detected 8/8 at 0.96 over `turtle` 0.95; **SHACL** — W3C
  `data-shapes` core **121/121** parsed (99 with shapes, 22 empty, 355 chunks, 0 refusals,
  0 violations, 0 missed, 0 empty-after-detection, rdflib 176/176 shapes, 328 values, 0 mismatches)
  and the 1.2 core **197/197** parsed (174 with shapes, 23 empty, 552 chunks, 0 refusals,
  0 violations, 0 missed, 0 empty-after-detection; rdflib 7.6 skips the 10 RDF 1.2 triple-term
  files, leaving 301/301 shapes and 553 values compared with 0 mismatches).
  `test_skos_shacl_suite.py` (15 tests) pins the
  helpers and the reading.
- OBO Graphs read-back (`tools/obographs-suite.py`, committed as `evidence/obographs.json` in
  `cortex-docs`): 7 official geneontology/obographs example pairs (14 files) decode with **3,076
  chunks, 0 refusals, 0 span-contract violations**, labels equal to an independent projection
  (`unitsMatched == unitsExpected`, 1,538 anchored JSON objects parse back to their source
  objects), 7/7 pairs label-equal, 14/14 detected as `obo-graphs` at 0.94 (JSON runners-up `trig`
  0.90, YAML none); the exporter check confirms `sub` on every edge, no `subj`, YAML equal to
  JSON, and an export→decode round trip of 6 chunks with 0 refusals and matching labels.
  `test_obographs_suite.py` (11 tests) pins the helpers and the reading.
- OKF v0.3 read-back (`tools/okf-suite.py`, committed as `evidence/okf.json` in `cortex-docs`):
  86 official files (59 concepts, 27 index/log) from the four specification bundles and the
  reference bundle; the 59 concepts decode with **316 chunks (59 concept, 68 source, 189
  section), 0 refusals, 0 span-contract violations**, labels equal to an independent
  PyYAML/CommonMark projection (59/59 isomorphic), 59/59 detected as `okf` at 0.97 by content and
  0.98 under `.okf.md`, the 27 non-concepts refused by the okf decoder and named Markdown
  (27/27), 0 okf claims on non-concepts or synthetic plain Markdown, 86/86 sha256 matched; the
  exporter round trip produces 4 files (2 concepts, `index.md`, `log.md`), 0 refusals and labels
  equal to the model's projection, with `index.md`/`log.md` detected as Markdown.
  `test_okf_suite.py` (15 tests) pins the reading and the mutation matrix.
- R2RML read-back (`tools/r2rml-suite.py`, committed as `evidence/r2rml.json` in `cortex-docs`):
  189 W3C RDB2RDF R2RML test-case files (26 databases, 63 mapping documents, 50 expected outputs,
  26 manifests, 24 direct-mapping graphs); the 57 well-formed mapping documents decode with **69
  triple maps, 139 predicate-object maps, 69 chunks, 0 span-contract violations**, 57/57 label sets
  equal to the independent rdflib projection, the 6 structurally invalid negatives refused by name
  (`refusals` 7) and the 7 document-level negatives decoded, 63/63 detected as `r2rml` at 0.96 by
  content and 0.97 by `.r2rml.ttl` name, 0 r2rml claims among the 50 non-mapping files and 5
  synthetic probes, 189/189 sha256 matched; the portal's materialiser matches **4** of 50 official
  cases exactly (46 skipped: 43 databases with non-character columns and 3 cases with skipped maps —
  2 `sqlQuery`, 1 graph map, 1 blank-node term map). `test_r2rml_suite.py` (13 tests) pins the
  helpers and the reading.
- SWRL read-back (`tools/swrl-suite.py`, committed as `evidence/swrl.json` in `cortex-docs`): the
  9 official W3C submission files (6 `.swrlx`, 3 `.owl`), 20 constructed cases and 3 probes, 32/32
  sha256 matched; 21 files decode to **25 rules, 0 span-contract violations**, 21/21 oracle-equal,
  3/3 syntax groups, 9/9 named rules, 12 refusals by name (three upstream examples included), 3/3
  syntaxes consistent, 32/32 detected (31 name hints, 31 content, 31 claimed by `swrl`), 0 non-SWRL
  claims among 80 probes, 2/2 positive probes and 0 order/id/label mismatches.
  `tools/__tests__/test_swrl_suite.py` (13 tests) pins the helpers, the oracle and the reading.
- XTM read-back (`tools/xtm-suite.py`, committed as `evidence/xtm.json` in `cortex-docs`): the
  `heuer/cxtm` corpus, 176 files (161 valid, 13 invalid, 2 probes), 176/176 sha256 matched; the 161
  valid documents decode to **146 topics and 46 associations (57 names, 24 variants, 25
  occurrences, 74 roles, 36 subject identifiers, 11 subject locators, 32 item identities, 13 merge
  maps)**, 0 span/id/order/label violations, 161/161 oracle-equal, the 13 invalid documents refused
  by name (13/13), 161/161 detected by content and 149 by name hint (12 extensionless `.sub`
  documents have none), 161/161 claimed by `xtm`, 0 non-XTM claims among 82 probes.
  `tools/__tests__/test_xtm_suite.py` (8 tests) pins the helpers, the oracle and the reading.
- Common Logic read-back (`tools/clif-suite.py`, committed as `evidence/clif.json` in
  `cortex-docs`): 136 fixture files (132 valid/partial from a 132-file COLORE subset plus 2 cases
  and 2 probes), 136/136 sha256 matched; the 132 decoded documents carry **496 sentences** (1
  module, 228 imports, 1,256 variables, 1,255 bindings of which 10 typed; formulas 1,475 atom, 219
  equality, 293 not, 418 and, 46 or, 275 implies, 85 iff, 362 forall, 298 exists; terms 2,942
  variable, 1,651 name, 72 string, 11 integer, 180 application), 0 span/id/order/label violations,
  132/132 oracle-equal, the 8 sentence refusals match all 6 expected refusal files (4 partial
  documents keep their accepted sentences, 2 invalid documents refuse the whole document),
  132/132 detected by name and content with `clif` winning 132/132 ties, and 0 of 80 non-CLIF
  probes claimed. `tools/__tests__/test_clif_suite.py` (11 tests) pins the helpers, the oracle,
  the reading and the evidence consistency.
- BioPAX read-back (`tools/biopax-suite.py`, committed as `evidence/biopax.json` in
  `cortex-docs`): 36 fixture files (26 upstream validator `.owl`, 2 Turtle and 8 probes), 36/36
  sha256 matched; the 28 valid documents carry **1,387 entities** (1,379 validator + 8 Turtle;
  1,190 Level 2 and 197 Level 3 across 3 Level 2 files; 1,387 class assignments, 3,154 property
  labels; largest file 1,133 entities), 0 refusals, 0 span/id/order/label violations, 28/28
  `rdflib` oracle-equal, 28/28 content-detected, 28/28 file-name winners and hinted, and 0 of 108
  non-BioPAX probes claimed. `tools/__tests__/test_biopax_suite.py` (8 tests) pins the helpers, the
  oracle, the reading and the evidence consistency.
- RuleML read-back (`tools/ruleml-suite.py`, committed as `evidence/ruleml.json` in
  `cortex-docs`): 14 fixture files (8 upstream examples from `RuleML/deliberation-ruleml` branch
  `1.03` at commit `aba0edff`, 2 constructed documents and 4 probes), 14/14 sha256 matched; the 10
  valid documents carry **14 blocks and 41 formulas** with 7 named refusals (0 span/id/order/label
  violations), 10/10 `ElementTree` oracle-equal, 10/10 detected by content and by `.ruleml` file
  name, and 0 of 104 non-RuleML probes claimed; 46 variables and 10 formula kinds across the
  corpus. `tools/__tests__/test_ruleml_suite.py` (8 tests) pins the helpers, the oracle, the
  reading and the evidence consistency.
- Wikitext read-back (`tools/wikitext-suite.py`, committed as `evidence/wikitext.json` in
  `cortex-docs`): 38 fixture files (16 inputs from the MediaWiki `parserTests.txt` at tag `1.43.0`,
  commit `8216997f`, 13 constructed documents and 9 probes), 38/38 sha256 matched; the 29 valid
  documents carry **40 sections, 22 links, 11 templates, 7 tables, 16 list items and 8 named
  refusals** with 0 span/id/order/label violations, 29/29 equal to an independent Python oracle,
  8/29 content-detected, 29/29 file-name winners and hinted, and 0 of 109 non-wikitext probes
  claimed; 30 official chunks and 50 constructed chunks, 7 failures.
  `tools/__tests__/test_wikitext_suite.py` (11 tests) pins the helpers, the oracle, the reading
  and the evidence consistency.
- DSN read-back (`tools/dsn-suite.py`, committed as `evidence/dsn.json` in `cortex-docs`): 26
  fixture files (16 constructed descriptors and 10 probes; the upstream carries no conformance
  suite), 26/26 sha256 matched; the 16 valid descriptors carry **3 sections, 53 parameters and 5
  withheld secrets** with 0 secret leaks, 16/16 equal to an independent Python oracle, 12/16
  content-detected, 16/16 file-name winners and hinted, and 0 of 110 non-DSN probes claimed; the
  16 documents decode in 7 uri, 4 string and 2 ini forms with 3 failed documents and 12 named
  refusals. `tools/__tests__/test_dsn_suite.py` (11 tests) pins the helpers, the oracle, the
  reading and the evidence consistency.
- `tools/__tests__/test_export_interop.py` (15 tests) and the four decoder interop fixtures compare
  against rdflib, PyYAML and obonet rather than against this package's own expectations.
- `entry-guard`: all three entries (`src/index.ts`, `src/ingestion/index.ts`, `src/export/index.ts`)
  are portable closures with no `node:` builtin; round 203 readings — `src/index.ts` 118 files,
  1,288,135 B (1,257 KiB) against 1,356 KiB (rebudgeted after the wikitext and DSN
  readers), `src/ingestion/index.ts` 97 files, 1,166,206 B (1,138 KiB) against 1,176 KiB, and
  the playground root entry 42 files, 411,255 B (401 KiB) against 433 KiB (rebudgeted by the same
  rule after the Wikitext and DSN pages); `src/node/index.ts` is a control entry and carries no
  budget.
- `install-smoke`: the tarball installs and carries no tests (`cortex-io` 357 files, 939 KiB;
  `cortex-playground` 147 files, 313 KiB; 7 packages, 1,578 files, 6,303 KiB).

## 7. What the merge changed outside the package

- `cortex-playground` depends on one package (`@agentix-e/cortex-io`) and its `tsconfig.json`
  references it once; the source imports are unchanged except for the specifier.
- `tools/`: `entry-guard.mjs` guards all three entries; `install-smoke.mjs` packs seven packages;
  `w3c-rdf-suite.py`, `cortex-ingest.mjs` and the interop fixtures import from the built
  `cortex-io` entry; the export-census baseline is regenerated with `cortex-io/` paths and
  1,361 orphans in 34 groups (round 194: 1,370 orphans after the OBO Graphs additions, with
  `JsonMember` and `UploadRefusal` retired by their new callers; round 195: 1,378 orphans after
  the OKF decoder and portal surface, with `YamlSyntaxError` retired and the ingestion
  verification record renamed `OkfVerificationRecord` so it no longer shares a census identity
  with the export model's `OkfVerification`; round 196: 1,388 orphans after the R2RML reader's
  `R2rmlMapping` and the portal's nine R2RML surface names; round 197: 1,400 orphans after the
  RIF reader and portal surface; round 198: 1,411 orphans after the SWRL reader and portal
  surface; round 199: 1,422 orphans after the XTM reader and portal surface; round 200: 1,432
  orphans after the Common Logic reader and portal surface; round 201: 1,440 orphans after the
  BioPAX reader and portal surface; round 202: 1,466 orphans after the RuleML reader and portal
  surface; round 203: 1,477 orphans after the Wikitext and DSN readers and portal surface, in 34 groups); the coverage baseline
  re-keys the moved files and exempts the new root barrel.
- `packages/cortex-ingestion` and `packages/cortex-export` no longer exist in the tree. Historical
  design documents keep their package names: `docs/DESIGN-INGESTION-AND-PLAYGROUND.md` and
  `docs/DESIGN-EXPORT.md` describe the two halves, which now live at `src/ingestion/` and
  `src/export/`.
