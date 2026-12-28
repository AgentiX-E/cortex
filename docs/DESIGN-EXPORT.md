# Export: values to exchange syntaxes, and one catalog for content negotiation

**Status:** round 186. The former `packages/cortex-export` is now the `src/export/` half of
`packages/cortex-io` (alongside the ingestion half at `src/ingestion/`), re-exported from the root
barrel and the `./export` subpath; the serialisers, catalog and negotiation described here are
unchanged. See `docs/DESIGN-CORTEX-IO.md` for the merge.

Recorded at round 185: `packages/cortex-export` is the second carrier package beside
`cortex-ingestion`: ingestion turns bytes into anchored chunks and ontology values, this package
turns those values back into text another tool can read. It exports twenty-one formats through one
entry (`exportKnowledge`), publishes the catalog it dispatches on (`exportMetadata`) and answers
HTTP content negotiation over that same catalog (`negotiate`). `cortex-playground` joins it with
`GET /api/export`, which serialises the capability map, and `POST /api/convert`, which ingests one
upload and exports the result. The W3C RDF 1.1 suite reading (`tools/w3c-rdf-suite.py`) reads every
eval result of the five suites back through six of these writers. The Chinese plan and its progress
record are in `cortex-docs` (`docs/PLAN-INGESTION-PLAYGROUND.md` §36–§40).

## 1. What this document decides

1. **A separate package, `cortex-export`.** Export is a writer: it takes a value and returns bytes.
   `cortex-core` already owns the `Term`/`Quad` value model (`@agentix-e/cortex-core/ontology`), the
   canonical ordering (`canonicalQuads`, `codePointCompare`) and the closed vocabularies (`RDF`,
   `XSD`, `OWL`, `SKOS`, `SHACL`). Putting serialisers in core would mix a pure kernel with a
   publication surface; putting them in the portal would make them unreachable to a CLI or host.
2. **One discriminated input instead of one function per syntax.** A request handler picks a format
   at request time and holds one input value; a discriminated union lets `exportKnowledge` refuse a
   mismatched pair with a named error instead of a cast, and lets `negotiate` filter the catalog by
   the input kind the caller actually has.
3. **One catalog is the only source of metadata.** Media type, extension, input kinds, variants,
   profile and description live in `src/catalog.ts`; the exporter registry, `negotiate` and
   `exportMetadata()` read it, so a server's `OPTIONS` handler cannot disagree with the writer.
4. **Zero runtime dependencies beyond core, and no parser.** Every renderer is a total function from
   values to strings — no clock, no network, no model — which is what lets a test pin the exact
   bytes and what keeps 100% statement/branch/function/line coverage on every executable file
   reachable. A dependency that parses half of RDF 1.1 and ships its own error matrix would move the
   coverage obligation out of this repository and into a vendor.
5. **The portal demonstrates the export path over real data.** The capability map is the first
   product consumer: the same tiles the page draws become RDF quads, and the same catalog the
   package publishes drives `GET /api/export`.

## 2. The contract

```
ExportInput = GraphInput | TableInput | SelectInput | AskInput | SkosInput | ShaclInput
            | OkfInput   | OboInput

exportKnowledge(input, format, { variant?, prefixes? }) : ExportArtifact
exportMetadata()                                        : readonly ExportFormatInfo[]
negotiate(accept, { kind?, variant? })                  : NegotiatedExport | undefined
parseAccept(header)                                     : readonly AcceptRange[]
```

- **Input kinds** — `graph` (RDF quads plus optional named graphs and prefixes), `table` (rectangular
  rows), `select` and `ask` (SPARQL results), `skos` (a concept scheme), `shacl` (node shapes),
  `okf` (an Open Knowledge Format bundle) and `obo` (terms and typedefs).
- **`ExportArtifact`** — the format, media type, extension, resolved variant, the entry path, the
  files keyed by relative path and the entry's text. Single-file formats carry one key; an OKF
  bundle carries `index.md` and one file per concept.
- **`ExportError`** — a thrown error with a closed `code`: `unsupported-format`, `unknown-variant`,
  `input-mismatch`, `invalid-input`, `unsupported-term`. Every refusal names the value it refused.
  The codes are a closed set so an HTTP handler can map them without matching messages; the portal
  maps unknown format, non-graph format, unknown variant and unacceptable `Accept` to 400/406.
- **The package is pure and portable.** `tools/entry-guard.mjs` walks the root entry as a portable
  closure: 20 files, 109,507 bytes of source, one bare specifier (`@agentix-e/cortex-core/ontology`)
  and no `node:` builtin.

## 3. The format matrix

Twenty-one formats, in catalog (and negotiation tie-break) order:

| format | media type | extension | input kind(s) | variants | notes |
|---|---|---|---|---|---|
| `turtle` | `text/turtle` | `.ttl` | `graph` | `compact`, `full` | RDF 1.1 Turtle; `compact` writes used prefixes and `a`/numeric/boolean shorthand, `full` writes full IRIs |
| `ntriples` | `application/n-triples` | `.nt` | `graph` | `standard` | RDF 1.1 N-Triples, one triple per line, full IRIs, rounded-trip safe escaping |
| `nquads` | `application/n-quads` | `.nq` | `graph` | `standard` | N-Triples lines with the graph name last for named graphs; a `_:label` graph name is written as a blank node |
| `trig` | `application/trig` | `.trig` | `graph` | `compact`, `full` | default graph block plus one `<graph> { … }` or `_:label { … }` block per named graph |
| `rdfxml` | `application/rdf+xml` | `.rdf` | `graph` | `standard` | RDF 1.1 XML: striped node elements, predicate NCName constraint, `rdf:datatype` written as a full IRI, a carriage return escaped as `&#13;` so XML line-end normalisation cannot change a literal |
| `jsonld` | `application/ld+json` | `.jsonld` | `graph` | `expanded` | JSON-LD 1.1 expanded form; named graphs under `@graph` |
| `owl-functional` | `text/owl-functional` | `.ofn` | `graph` | `standard` | OWL 2 Functional-Style Syntax over the extracted OWL subset |
| `owl-xml` | `application/owl+xml` | `.owl` | `graph` | `standard` | OWL 2 XML Serialization, `IRI="…"` in full |
| `manchester` | `text/owl-manchester` | `.omn` | `graph` | `standard` | OWL 2 Manchester Syntax frames |
| `skos` | `text/turtle` (profile `skos`) | `.ttl` | `skos` | `standard` | concept scheme as Turtle under RFC 6906 profile |
| `shacl` | `text/turtle` (profile `shacl`) | `.ttl` | `shacl` | `standard` | node shapes as Turtle under RFC 6906 profile |
| `sparql-json` | `application/sparql-results+json` | `.srj` | `select`, `ask` | `standard` | SPARQL 1.1 Query Results JSON |
| `sparql-xml` | `application/sparql-results+xml` | `.srx` | `select`, `ask` | `standard` | SPARQL Query Results XML (`http://www.w3.org/2005/sparql-results#`) |
| `sparql-csv` | `text/csv` | `.csv` | `select` | `standard` | lossy by specification: terms printed without their kind, header without `?`, CRLF |
| `sparql-tsv` | `text/tab-separated-values` | `.tsv` | `select` | `standard` | header with `?`, Turtle term syntax, LF |
| `csv` | `text/csv` | `.csv` | `table` | `standard` | RFC 4180 CSV, CRLF, quoted fields |
| `tsv` | `text/tab-separated-values` | `.tsv` | `table` | `standard` | escaped tab-separated rows |
| `okf` | `text/markdown` | `.md` | `okf` | `standard` | Open Knowledge Format v0.3 bundle (`index.md` + `concepts/<slug>.md` + optional `log.md`), with the full trust signals listed below |
| `obo` | `text/obo` | `.obo` | `obo` | `standard` | OBO Flat File Format 1.4 (`[Term]` / `[Typedef]` frames) |
| `obo-graphs-json` | `application/json` | `.json` | `obo` | `standard` | OBO Graphs basic JSON (nodes, edges, `meta.basicPropertyValues`) |
| `obo-graphs-yaml` | `application/yaml` | `.yaml` | `obo` | `standard` | the same OBO Graphs basic model as block-style YAML (PyYAML `safe_load` reads it back to the JSON value tree) |

Writers state their subsets at the top of their module rather than approximating:

- **RDF 1.1.** Turtle accepts quads whose terms are IRI, literal or blank node; an RDF-star triple
  term is refused with `unsupported-term`, and a literal subject/predicate with `invalid-input`.
  RDF/XML assigns generated namespace prefixes (`ns1`, `ns2`, …) when a predicate's local name is not
  an NCName and reuses a generated prefix for the same namespace. JSON-LD is expanded form only —
  it does not write `@context`, compact IRIs or inferred types.
- **OWL 2.** The three syntaxes read one extracted model so they cannot disagree: ontology IRI and
  imports, entity declarations, `SubClassOf` / `EquivalentClasses` / `DisjointClasses`, object,
  datatype and annotation properties with subproperty, domain, range and the seven characteristics,
  annotations on the ontology and entities, and named individuals with their types. Every IRI is
  written in full so no prefix can change the meaning. Restrictions and class expressions carried by
  blank nodes stay in the RDF graph — the writer states the subset instead of dropping an axiom into
  a different meaning; a non-IRI object of `rdfs:subClassOf` is skipped by the extractor.
- **SKOS** writes `skos:ConceptScheme`, `skos:inScheme`, `prefLabel` / `altLabel` / `notation` /
  `definition` / `broader` / `related` with the optional scheme language. **SHACL** writes
  `sh:NodeShape` with `sh:targetClass` or `sh:targetNode`, optional `sh:nodeKind` and
  `sh:property` constraints (`sh:path`, `sh:name`, `sh:datatype`, `sh:class`, `sh:nodeKind`,
  `sh:minCount`, `sh:maxCount`, `sh:pattern`). Neither is a validator: conformance checking is
  `cortex-core`'s, not this writer's.
- **SPARQL results.** JSON and XML carry a language-tagged literal with only `xml:lang` (no
  `datatype`) and omit `datatype` for `xsd:string`, matching the specification's result formats;
  XML escapes quotes and text. CSV is lossy by specification and the catalog says so; TSV keeps the
  Turtle term syntax and escapes tab/LF/CR.
- **OKF v0.3.** `index.md` carries `okf_version: "0.3"` and optional bundle `title` /
  `description` / `license` plus one Markdown link per concept; each concept file under
  `concepts/` carries frontmatter with a non-empty `type` (the one field OKF requires), optional
  `title` / `description` / `tags` / `resource`, and the manifest's trust signals in fixed order:
  `sources` as a mapping list (`resource` required; optional `id`, `title`, `author`,
  `usage_count`, `last_modified`), `usage_window: { from, to }`, `generated: { by, at? }`,
  `verified: [{ by, at }]` (one event is written as a single mapping), `status:
  draft|stable|deprecated`, `superseded_by` and `stale_after`. Empty `sources` or `verified` lists
  are omitted; an empty `resource`, an invalid status, an invalid timestamp, a `usage_window`
  without either bound, a path escaping the bundle and a `log` group without date or entries are
  refused with `invalid-input`. `OkfInput.bundle.log` writes `log.md` (no frontmatter, `##
  YYYY-MM-DD` newest first, one `* …` line per entry). A slug that is not a safe relative path
  (`..`, backslash, leading `.`) or repeated is refused with `invalid-input`.
- **OBO.** Flat File 1.4 header (`format-version: 1.4`, optional `data-version`, `ontology`) and
  blank-line separated `[Term]` / `[Typedef]` frames with `id`, `name`, `namespace`, `def`,
  `synonym … EXACT []`, `is_a`, `relationship` and `is_obsolete: true`; a newline inside a value is
  refused because it would start a new tag line. OBO Graphs JSON writes one graph with a node per
  term/typedef, `is_a` / relationship edges written with the official edge model `sub` / `pred` /
  `obj` (round 194 corrected the earlier `subj` key, which the official OBO Graphs schema and every
  official example do not name and no conforming reader accepted), `meta.basicPropertyValues`
  carrying definition, namespace, synonyms and `owl:deprecated` for obsolete entities. The
  expressive OWL-axiom level of OBO Graphs is not derived.

## 4. Content negotiation

`negotiate(accept, { kind, variant })` is a pure function over the same catalog:

1. **Eligibility by kind.** A candidate row must contain the caller's `kind` when one is given. This
   separates `text/csv` (table export vs SPARQL CSV) and `text/tsv` (table vs SPARQL TSV) without
   inventing fake media types.
2. **Profile matching (RFC 6906).** A range's `profile` parameter must equal the row's profile (SKOS
   or SHACL, both `text/turtle`). A range without a profile does not match a profiled candidate
   unless the range is a full wildcard `*/*`, so `Accept: text/turtle` chooses the plain Turtle
   writer rather than one of the profiled views.
3. **Quality and specificity.** Each candidate takes the best matching range by `q`, then by
   specificity (concrete type 4, concrete subtype 2, profile 1). `q=0` excludes a range; an
   unparseable `q` becomes `0`; a malformed media range (no slash or an empty side) is dropped
   rather than guessed. Quoted parameter values are unquoted; unknown parameters are ignored.
4. **Determinism.** Candidates compare by `q`, then specificity, with catalog order as the final
   tie-break. `negotiate` returns `undefined` when nothing matches so the caller chooses between a
   default and 406; `variant` is returned as given for the caller to validate.

An empty or absent `Accept` is the caller's policy, not the negotiator's: the playground route
passes `*/*` when the header is absent, so a plain `GET /api/export` answers `text/turtle` by
catalog order. The route validates the chosen row's `inputKinds` and the `variant` before rendering
and answers named 400/406 problems rather than a partial document.

## 5. External evidence and interoperability

The package's own suite is 7 test files / 107 tests at 100% on statements, branches, functions and
lines for every executable file (the barrel has nothing to execute). Independent verification is
`tools/__tests__/test_export_interop.py` (15 tests), which drives the built dist entry through a Node
script and reads its output with other projects' parsers:

| Artifact | Independent reader | Assertion |
|---|---|---|
| Turtle, N-Triples, RDF/XML, JSON-LD | rdflib 7.6 `Graph.parse` | `rdflib.compare.isomorphic` against the reference 7-triple graph (IRI object, plain literal, typed literal, language-tagged literal, blank node, blank-node property) |
| TriG, N-Quads | rdflib 7.6 `Dataset.parse` | default graph and both named graphs (`g1`, `g2`) isomorphic to expected |
| SPARQL JSON / XML (SELECT + ASK) | rdflib `jsonresults` / `xmlresults` result parsers | 4 rows × 6 variables, datatype/language/unbound carried, ASK false |
| SPARQL TSV / CSV | `csv.reader` | TSV preserves terms and unbound cells; CSV is lossy as the spec states |
| OKF bundle | PyYAML (`yaml.safe_load` on each frontmatter) | `okf_version: "0.3"`, bundle metadata, each concept's non-empty `type`, index links, `log.md`, and every trust field (`sources` mapping, `usage_window`, `generated`, `verified`, `status`, `stale_after`) |
| OBO flat file | obonet 1.4 `read_obo` | nodes `GO:0000001` / `GO:0000002`, edges `is_a` / `part_of`, obsolete typedef |
| OBO Graphs YAML | PyYAML `safe_load` | equals `obo-graphs-json`'s parsed value tree; every edge carries `sub` and no edge carries `subj` |
| N-Triples / TriG / OBO export → ingestion | `cortex-ingestion`'s `ntriples`, `trig`, `obo` and `turtle` decoders | the decoded chunks carry labels and zero refusals |

`obonet>=1.4,<2` was added to `tools/requirements-dev.txt` for that test.

### 5.1 The W3C RDF 1.1 suite reading

`tools/w3c-rdf-suite.py` reads `w3c/rdf-tests` `rdf/rdf11` (414 expected `.nt`/`.nq` results across
the five syntax suites `rdf-turtle`, `rdf-trig`, `rdf-xml`, `rdf-n-triples` and `rdf-n-quads`), feeds each through `cortex-playground`'s `convertUpload` into
this package, writes the six RDF syntaxes and parses each back with `rdflib` to compare against the
original graph (default graph isomorphic; IRI-named graphs by name; blank-named graphs as canonical
content). Reading at round 185 (also `cortex-docs/evidence/w3c-rdf-suite.json`):

| writer | passed | refused by name | failed |
|---|---|---|---|
| `turtle`, `ntriples`, `nquads`, `trig`, `jsonld` | 413 / 414 | 1 (empty graph: `convertUpload` refuses a source with no triples) | 0 |
| `rdfxml` | 387 / 414 | 27 (8 predicate IRIs whose local part is not an NCName, 18 C0 controls XML 1.0 cannot carry, 1 empty graph) | 0 |

The refusals are the named limits of XML 1.0 and of the ingest contract, not round-trip errors. What
is **not** claimed: this is not a writer conformance suite for RDF/XML input (there is no RDF/XML
decoder yet) and JSON-LD is only expanded; the SPARQL 1.1 and OWL 2 suites are not run against the
writers.

## 6. Why not a dependency

The considered alternatives were the JavaScript RDF stack (`n3`, `jsonld`, `@rdfjs/*`), Python-side
generators (rdflib) and OBO tooling (`obographs`, `ROBOT`). Each does more than this package should
depend on: full parsers with their own error matrices and, in a runtime path, megabytes a browser
portal would pay for. The repository's engineering constraint is the deciding factor — every
executable file is held at 100% statement/branch/function/line coverage, and a vendored parser's
branch matrix cannot be satisfied from a writing subset without either declaring debt or lowering
the floor. Writing the subset here keeps refusals named and the bytes deterministic; the dependency
question is answered on the evidence side instead, with rdflib and obonet as test-only witnesses.
If a later round needs JSON-LD context compaction or full OWL structural mapping, that is a named
addition with its own format row, not a silent swap of the writer.

## 7. Playground integration

`capabilityGraph(tiles)` in `packages/cortex-playground/src/node/server.ts` projects each capability
tile into one `cx:Capability` resource (`https://cortex.local/capability/<id>`):
`rdf:type`, `rdfs:label`, `cx:state`, `cx:gated`, `cx:d1`–`cx:d4`, `cx:site`, with `cx:` = `https://cortex.local/vocab#`.
`GET /api/export` serves that graph: `?format=` picks a row from `exportMetadata()`, `?variant=`
validates against the row, and without `?format=` the `Accept` header is negotiated for `kind:
'graph'`. The response carries `content-type`, `content-disposition: inline; filename="…"`,
`x-cortex-export-format` and `x-cortex-export-variant`. Unknown format, a format that does not read a
graph (e.g. `sparql-json` or `okf`), an unknown variant and an unacceptable `Accept` are named
400/406 problems. The root entry stays portable; the export dependency is on the Node subpath.

`POST /api/convert?name=<file>[&format=…][&variant=…]` closes the upload-to-export loop:
`convertUpload` (in `src/transfer.ts`) runs one upload through `ingest`, maps the chunks to an
export input (`row` chunks with cells → `TableInput`; `symbol` chunks with `subject`, `predicate`,
`object`, `objectKind` labels → `GraphInput`, a `graph` label becoming a named graph) and refuses
anything that is neither by name (`not-representable`; ingest refusals keep their own reason). The
route validates the format against `kind`, negotiates the `Accept` header when `format` is absent,
defaults the variant to the row's first and answers `x-cortex-export-source` (the detected format)
beside the export headers; a missing `name`, unknown format, kind mismatch or unknown variant is 400,
no matching `Accept` 406, and a refused upload 422. The portal page links the graph exports beneath
its navigation (`<nav class="pg-export">`).

## 8. Status after round 185

- `cortex-export`: 21 formats (`obo-graphs-yaml` added), OKF v0.3 trust signals and `log.md`,
  blank-node graph names written as `_:label` in N-Quads/TriG, carriage return escaped in RDF/XML,
  107 tests / 7 files, 100×4; `test_export_interop.py` 15 tests; W3C suite reading 413/414 passed
  per RDF syntax and 387 passed / 27 named refusals for RDF/XML (§5.1).
- `cortex-ingestion`: four more decoders (`ntriples`, `nquads`, `trig`, `obo`; 18 built-in formats;
  340 tests / 30 files, 100×4). The W3C reading is 70/70 N-Triples, 87/87 N-Quads, 239/313 Turtle
  and 280/357 TriG; every negative syntax case passes on all four suites. Remaining Turtle/TriG
  eval failures are the documented unsupported subsets (long strings, property lists `[ … ]`,
  collections `( … )`, prefixed-name escapes, absolute-path IRIs, full RFC 3986 resolution).
- `cortex-playground`: `convertUpload`/`toExportInput`, `POST /api/convert`, portal export links
  (224 tests / 18 files, 100×4).
- Not yet: Turtle/TriG long strings, blank-node property lists, collections, PN_LOCAL escapes and
  full RFC 3986 base resolution; RDF/XML, JSON-LD, RDFa, OWL, SKOS, SHACL, SPARQL-result decoders;
  JSON-LD compact/context forms; OWL restrictions and class expressions in the three structural
  syntaxes; OBO qualifiers, alt ids, xrefs and the expressive level; RDF 1.2 triple-term syntax;
  an export viewer UI in the portal; SPARQL 1.1 and OWL 2 conformance suites.
