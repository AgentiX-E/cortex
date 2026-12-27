# Export: values to exchange syntaxes, and one catalog for content negotiation

**Status:** round 184. `packages/cortex-export` is the second carrier package beside
`cortex-ingestion`: ingestion turns bytes into anchored chunks and ontology values, this package
turns those values back into text another tool can read. It exports twenty formats through one
entry (`exportKnowledge`), publishes the catalog it dispatches on (`exportMetadata`) and answers
HTTP content negotiation over that same catalog (`negotiate`). `cortex-playground` joins it with
`GET /api/export`, which serialises the capability map. The Chinese plan and its progress record
are in `cortex-docs` (`docs/PLAN-INGESTION-PLAYGROUND.md` §36–§38).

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

Twenty formats, in catalog (and negotiation tie-break) order:

| format | media type | extension | input kind(s) | variants | notes |
|---|---|---|---|---|---|
| `turtle` | `text/turtle` | `.ttl` | `graph` | `compact`, `full` | RDF 1.1 Turtle; `compact` writes used prefixes and `a`/numeric/boolean shorthand, `full` writes full IRIs |
| `ntriples` | `application/n-triples` | `.nt` | `graph` | `standard` | RDF 1.1 N-Triples, one triple per line, full IRIs, rounded-trip safe escaping |
| `nquads` | `application/n-quads` | `.nq` | `graph` | `standard` | N-Triples lines with the graph name last for named graphs |
| `trig` | `application/trig` | `.trig` | `graph` | `compact`, `full` | default graph block plus one `<graph> { … }` block per named graph |
| `rdfxml` | `application/rdf+xml` | `.rdf` | `graph` | `standard` | RDF 1.1 XML: striped node elements, predicate NCName constraint, `rdf:datatype` written as a full IRI |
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
| `okf` | `text/markdown` | `.md` | `okf` | `standard` | Open Knowledge Format v0.3 bundle (`index.md` + `concepts/<slug>.md`) |
| `obo` | `text/obo` | `.obo` | `obo` | `standard` | OBO Flat File Format 1.4 (`[Term]` / `[Typedef]` frames) |
| `obo-graphs-json` | `application/json` | `.json` | `obo` | `standard` | OBO Graphs basic JSON (nodes, edges, `meta.basicPropertyValues`) |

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
  `title` / `description` / `tags` / `sources`, and the Markdown body. A slug that is not a safe
  relative path (`..`, backslash, leading `.`) or repeated is refused with `invalid-input`. The
  writer emits no `log.md`.
- **OBO.** Flat File 1.4 header (`format-version: 1.4`, optional `data-version`, `ontology`) and
  blank-line separated `[Term]` / `[Typedef]` frames with `id`, `name`, `namespace`, `def`,
  `synonym … EXACT []`, `is_a`, `relationship` and `is_obsolete: true`; a newline inside a value is
  refused because it would start a new tag line. OBO Graphs JSON writes one graph with a node per
  term/typedef, `is_a` / relationship edges, `meta.basicPropertyValues` carrying definition,
  namespace, synonyms and `owl:deprecated` for obsolete entities. The expressive OWL-axiom level of
  OBO Graphs is not derived.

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

The package's own suite is 7 test files / 99 tests at 100% on statements, branches, functions and
lines for every executable file (the barrel has nothing to execute). Independent verification is
`tools/__tests__/test_export_interop.py` (13 tests), which drives the built dist entry through a Node
script and reads its output with other projects' parsers:

| Artifact | Independent reader | Assertion |
|---|---|---|
| Turtle, N-Triples, RDF/XML, JSON-LD | rdflib 7.6 `Graph.parse` | `rdflib.compare.isomorphic` against the reference 7-triple graph (IRI object, plain literal, typed literal, language-tagged literal, blank node, blank-node property) |
| TriG, N-Quads | rdflib 7.6 `Dataset.parse` | default graph and both named graphs (`g1`, `g2`) isomorphic to expected |
| SPARQL JSON / XML (SELECT + ASK) | rdflib `jsonresults` / `xmlresults` result parsers | 4 rows × 6 variables, datatype/language/unbound carried, ASK false |
| SPARQL TSV / CSV | `csv.reader` | TSV preserves terms and unbound cells; CSV is lossy as the spec states |
| OKF bundle | PyYAML (`yaml.safe_load` on each frontmatter) | `okf_version: "0.3"`, bundle metadata, each concept's non-empty `type`, index links |
| OBO flat file | obonet 1.4 `read_obo` | nodes `GO:0000001` / `GO:0000002`, edges `is_a` / `part_of`, obsolete typedef |
| Turtle export → ingestion | `cortex-ingestion`'s `turtleAdapter` | labels rebuild the graph and it is isomorphic to the parsed Turtle document |

`obonet>=1.4,<2` was added to `tools/requirements-dev.txt` for that test. What is **not** claimed:
the W3C RDF 1.1, JSON-LD 1.1, SPARQL 1.1 or OWL 2 test suites are not run against the writers; the
interop test is a representative vector plus isomorphism against independent parsers, not
conformance-suite coverage.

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

## 8. Status after round 184

- `cortex-export`: 20 formats, 99 tests / 7 files, 100×4; `install-smoke` packs it (8 packages,
  1,311 files, 5,506 KiB; export 63 files, 81 KiB) and `entry-guard` guards its root as portable.
- `cortex-ingestion`: `turtle` is the fourteenth built-in decoder (310 tests / 27 files, 100×4).
- `cortex-playground`: `GET /api/export` and `capabilityGraph` added (211 tests / 17 files, 100×4).
- Not yet: W3C/JSON-LD/OWL conformance suites; JSON-LD compact/context forms; OWL restrictions and
  class expressions in the three structural syntaxes; OBO qualifiers, alt ids, xrefs, `log.md` for
  OKF; OBO Graphs YAML and expressive level; RDF 1.2 triple-term syntax; Turtle lists and nested
  blank-node property lists (refused by name); other ontology decoders in `cortex-ingestion`
  (N-Triples, N-Quads, TriG, RDF/XML, JSON-LD, RDFa, OWL, OBO, SKOS, SHACL, SPARQL results,
  R2RML, RIF/SWRL, Topic Maps, RuleML, BioPAX, Common Logic); an export viewer in the portal.
