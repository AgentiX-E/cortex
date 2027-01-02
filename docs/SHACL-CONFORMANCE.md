# SHACL Core conformance: the suite, the snapshot, and what it caught

This document exists because "supports SHACL" is not a claim a reader can check. The checkable form is
a pinned copy of the W3C test suite, a runner that executes every case in it, and a count of cases
that ran — printed next to the count that passed.

```
$ node tools/shacl-conformance.mjs
snapshot f8f2489a46b1  fixture 121 files  digest 512a8e3f4beba453
cases 98  runnable 98  partial 98/98  full 98/98  blocked 0
```

`--check` additionally compares those counts against `tools/shacl-conformance-baseline.json` and exits
non-zero on drift, which is how CI notices that a change moved the number.

## 1. The two levels, as the suite defines them

The suite's own procedure defines two:

- **Partial compliance** — the implementation produces the same boolean for `sh:conforms` that the
  expected report requires.
- **Full compliance** — the actual report is isomorphic to the expected graph, after the suite's
  normalisation: no nested `sh:details`, results as blank nodes, property-path structures cloned per
  result, every predicate outside the whitelist removed, and `sh:resultMessage` removed unless the
  expected graph contains that same message.

This repository reports both, because a validator can pass partial and fail full by finding the right
number of wrong things. The normalisation lives in `normalizeReportForFullCompliance` and the
message rule in `compareReports`; `docs/ONTOLOGY-KERNEL.md` §5 explains why the second of those has
to be asymmetric.

## 2. The snapshot, and why it is committed

`tools/shacl-core-snapshot.py` fetches `w3c/data-shapes@gh-pages`, converts the 121 Turtle files
under `data-shapes-test-suite/tests/core/` to N-Triples, and writes them under
`tools/fixtures/shacl-core/` with a SHA-256 per file and one digest over the set.

Three decisions in that tool are load-bearing:

- **A fixed base IRI.** Every document is parsed against
  `https://w3c.github.io/data-shapes/data-shapes-test-suite/tests/core/`, so `<>` resolves to a stable
  IRI and `sht:dataGraph <other-file>` resolves to `base + other-file`. Without it the fixture would
  embed the directory it happened to be built in.
- **Content-addressed blank nodes.** `rdflib` invents a fresh label per parse, so two conversions of
  one file produce the same graph in different bytes. Iterative neighbourhood hashing gives each
  blank node a label derived from the graph, which is what makes a committed hash mean "this graph".
- **Literals are not normalised.** `rdflib` repairs literals by default: `"none"^^xsd:boolean` comes
  back as `"false"^^xsd:boolean`. Half these files exist to test ill-formed literals, so the
  conversion sets `rdflib.NORMALIZE_LITERALS = False`. This was defect 12 below, and the fixture's
  own hash check could not have found it — the check verifies the converted bytes, not their
  equivalence to the source.

`--refresh` re-fetches; `--rebuild` re-converts the already-fetched sources without touching the
network. With no arguments the tool verifies the committed files against the manifest.

## 3. What the claim covers

| feature | state |
|---|---|
| constraint components | 28 of 28 in SHACL 1.0 Core, 12 SHACL 1.2 components, `sh:SPARQLConstraintComponent` and `sh:JSConstraintComponent` (42 total), listed in `IMPLEMENTED_COMPONENTS` |
| target selectors | `sh:targetNode`, `sh:targetClass`, `sh:targetSubjectsOf`, `sh:targetObjectsOf`, implicit class targets, `sh:targetWhere`, and `sh:target` with `sh:SPARQLTarget` / `sh:SPARQLTargetType` (§17) or `sh:JSTarget` / `sh:JSTargetType` over `JsPort` (§20) |
| property paths | all six constructors, with cycle-safe closures and a depth budget |
| `sh:severity` | any IRI, with the three well-known ones rendered by local name |
| `sh:message` | carried onto results, compared under the suite's asymmetric rule |
| result annotations | `sh:resultAnnotation` with `sh:annotationProperty` / `sh:annotationVarName` / `sh:annotationValue` on `sh:sparql` constraints and custom validators (§18) |
| JavaScript constraints | `sh:js` with `sh:jsFunctionName` / `sh:jsLibrary` / `sh:jsLibraryURL` over the host-injected `JsPort`, result mapping per SHACL-JS §6.3 (§19) |
| JavaScript constraint components | `sh:JSValidator` in a `sh:ConstraintComponent`'s `sh:validator` / `sh:nodeValidator` / `sh:propertyValidator` slot over the same `JsPort`: per value node with `this`/`value` and the component parameters, or once per focus node with `this`/`path` for a property shape's `sh:propertyValidator` (SHACL-JS §7.3, §22) |
| JavaScript rules | `sh:JSRule` with `sh:jsFunctionName` / `sh:jsLibrary` over the same `JsPort`, per focus node with `$this`, returning `[subject, predicate, object]` triples or `{subject, predicate, object}` members per SHACL-JS §9 (§21) |
| JavaScript functions | `sh:JSFunction` with `sh:parameter` in the SHACL-AF §5.2 order and an optional `sh:returnType`, declared on `ShapesGraph.jsFunctions` and invoked through `callJsFunction` over the same `JsPort`, with the §8.2 result conversion (§23) |
| SPARQL functions | `sh:SPARQLFunction` with one `sh:ask` or `sh:select`, `sh:parameter` in the SHACL-AF §5.2 order and an optional `sh:returnType`, declared on `ShapesGraph.sparqlFunctions` and invoked through `callSparqlFunction` over the `QueryPort`, with the §5.4 result reading (§24) |
| function expressions | a node expression that is one `ex:f ( ... )` triple whose predicate names a declared `sh:SPARQLFunction` or `sh:JSFunction`: the object is a well-formed SHACL list of node expressions and the call runs once per combination of argument nodes (SHACL-AF §6.4) over the same `QueryPort` / `JsPort` (§25) |
| legacy node expressions | the SHACL-AF 1.0 spelling of the seven node expression types beside the SHACL 1.2 `shnex:` library: `sh:this`, constant IRI/literal, `[ sh:path P ]` with an optional `sh:nodes`, `[ sh:filterShape S ; sh:nodes N ]`, `[ sh:intersection ( … ) ]` and `[ sh:union ( … ) ]` (§26) |
| `sh:deactivated` | honoured, and the shape still appears in the focus census |
| shapes read from RDF | `readShapesGraph`, which reports every uninterpreted `sh:` predicate it finds on a shape node, naming the shape |

Anything outside the implemented surface is counted as **blocked** rather than passed. The mechanism
is one census rather than a list of special cases: `fill` records every predicate it reads, and
`readShapesGraph` subtracts those from what each shape node states in the SHACL namespace. A
predicate in the difference is reported, per shape, as `sh:<predicate> (not interpreted) on <shape>`,
or with the requirement text a named family carries. Because the subtraction is computed from the
reads themselves, a constraint cannot be implemented without leaving the census, and the census
cannot claim a capability the code does not have.

- Every named family has left the census: `sh:expression` in round 219 with the SHACL 1.2
  node-expression library (§12); `sh:sparql`, `sh:rule` and `sh:entailment` in round 216 over the
  `QueryPort` contract and the RDFS closure (§9); `sh:target` in round 252 with the SPARQL custom
  targets (§17); `sh:resultAnnotation` in round 253 (§18); and `sh:js` in round 254 over the
  host-injected `JsPort` (§19). `UNREAD_FAMILIES` is empty since round 254, and an uninterpreted
  `sh:` predicate keeps the generic `(not interpreted)` wording. Since round 255 a custom target
  carrying `rdf:type sh:JSTarget` or an instance of a declared `sh:JSTargetType` is read and run
  over the same port (§20); a target with neither `rdf:type`, or with a type that is neither
  SPARQL-based nor JavaScript-based, is still reported under the type it names rather than dropped,
  and a rule with no supported rule type keeps its named problem. Since round 256 a `sh:JSRule`
  is read and run over the same port (§21), since round 257 a `sh:JSValidator` in a
  constraint component's validator slot is read and run over the same port (§22), and since
  round 258 a `sh:JSFunction` is read into `ShapesGraph.jsFunctions` and called through
  `callJsFunction` over that port (§23). Since round 259 a `sh:SPARQLFunction` is read into
  `ShapesGraph.sparqlFunctions` and called through `callSparqlFunction` over the `QueryPort`
  (§24), and since round 260 a node expression that calls a declared function of either kind
  reaches both contracts (§25). Since round 261 the SHACL-AF 1.0 spelling of the node expression
  types (`sh:this`, `sh:path` with `sh:nodes`, `sh:filterShape` with `sh:nodes`, `sh:intersection`,
  `sh:union`) is read beside the 1.2 library (§26).
- Nested `sh:details` — a result that contains results. The normalisation removes them, so a
  validator that emits them is not penalised, but this one does not emit them.
- Graph isomorphism for blank source shapes. A result's `sh:sourceShape` is compared by term key, and
  a blank shape compares as `_`. The row therefore cannot distinguish one blank shape from another;
  no case in the current suite needs it to.

### Oracle agreement is not conformance

The competitor cross-acceptance reports agreement with Jena and pySHACL as a separate number; it
is not this repository's conformance figure. On the SHACL 1.2 draft suite the suite's own expected
report is the authority: cortex matches it on all 173 cases (full 173/173), while Jena agrees on
149 and pySHACL on 127 of the 157 it compares (it declines 16 RDF 1.2 files). Two examples show
the direction: `misc/severity-004` expects `sh:conforms true` with a `sh:Debug` result (cortex
returns true; both oracles return false), and `node/uniqueValuesFor-001` expects `false` (cortex
returns false; both oracles return true because neither implements the 1.2 component). A lower
oracle agreement is therefore oracle lag, not a cortex gap.

## 4. The twelve defects the run found

Every entry names the case that catches it. The "silent direction" column is the part worth reading:
a validator that is wrong in the direction of *more* conformance cannot be found by looking at
passing tests.

| # | defect | silent direction | caught by |
|---|---|---|---|
| 1 | A shape reachable only by reference was dropped from the graph, so `conformsTo` found no shape and returned "conforms" | `sh:node`, `sh:not`, `sh:and`, `sh:or`, `sh:xone` and `sh:qualifiedValueShape` all became no-ops | `node/and-001`, `node/not-001`, `node/or-001`, `node/xone-001`, `property/node-001` |
| 2 | `sh:class` required an IRI value and compared `rdf:type` directly | a blank node typed with the class, and an instance of a subclass, were both violations | `property/class-001` |
| 3 | The full-compliance projection dropped `sh:sourceShape` | two reports naming different shapes compared equal | any case with two shapes failing the same path |
| 4 | `sh:minLength`, `sh:maxLength`, `sh:pattern` skipped blank nodes | three components were no-ops for every blank node value | `node/minLength-001`, `node/maxLength-001`, `node/pattern-001` |
| 5 | `sh:datatype` compared the datatype but not the lexical form, and the integer family skipped its range bounds | `"aldi"^^xsd:integer` and `"300"^^xsd:byte` both conformed | `property/datatype-ill-formed` |
| 6 | A boolean parameter accepted `"1"^^xsd:boolean` as `true` | `sh:uniqueLang "1"^^xsd:boolean` activated a constraint the suite says is inactive | `property/uniqueLang-002` |
| 7 | `sh:qualifiedValueShapesDisjoint` was read into the constraint and never used | the qualified count over-reported, so a violation disappeared | `property/qualifiedMinCountDisjoint-001` |
| 8 | `sh:inversePath` over a composite inner path returned the empty set | every such path silently selected no values | `path/path-complex-002` |
| 9 | Dates with and without a timezone were compared as if both were UTC | XSD's ordering is partial; the comparison invented an order | `node/minInclusive-003` |
| 10 | `sh:severity` was a closed union of three | a custom severity made the case unreadable rather than wrong | `misc/severity-002` |
| 11 | `sh:resultMessage` was not modelled at all | the case could not pass, only be excluded — which is why it is now a rule, not an exclusion | `misc/message-001` |
| 12 | The fixture's own converter normalised literals | the data graph under test was not the graph in the file | `property/or-datatypes-001` |

Two more were found by the unit tests rather than the suite, and both are recorded where they live:

- **`datatypeLocal` read a literal with the IRI helper.** The helper returns `undefined` for anything
  that is not an IRI, so every numeric comparison and every lexical check silently declined. The
  suite would have reported it as a hundred failures; the unit test reported it as one.
- **`oneOrMore` seeded its visited set with the start node**, which made a self-loop return the empty
  set instead of the start node. `core/path/path-oneOrMore-001` catches the cycle case; the unit test
  catches the self-loop that distinguishes it from `zeroOrMore`.

## 5. What the runner refuses to do

- **It does not filter before counting.** A case whose shapes graph names an unimplemented predicate
  is counted in `blocked` with the reason, and the reason list is aggregated so the largest entry is
  the next thing to implement. Filtering first would produce a percentage over a smaller problem.
- **It does not trust the fixture.** Every file's SHA-256 is checked against the manifest, and the
  digest over the set is checked against the baseline, before a single case runs.
- **It does not accept a declared exclusion.** `EXCUSED` exists and is empty: the one case that needed
  it now passes because the comparison rule was implemented instead. A map that is never empty is a
  place failures go to be forgotten, so the mechanism is kept visible and unused.

## 6. Re-running

```bash
pnpm build                          # the runner imports packages/cortex-core/dist
node tools/shacl-conformance.mjs    # print, exit 1 if a runnable case failed
node tools/shacl-conformance.mjs --check   # also compare against the baseline
node tools/shacl-conformance.mjs --suite core12 --drift  # SHACL 1.2 split, held steady
python3 tools/shacl-core-snapshot.py       # verify the committed fixture
python3 tools/shacl-core-snapshot.py --suite core12      # verify the SHACL 1.2 fixture
```

`--check` is wired into `pnpm check` as `guard:shacl`, so the reading below is a build gate rather
than a measurement someone remembers to take:

```
snapshot f8f2489a46b1  fixture 121 files  digest 512a8e3f4beba453
cases 98  runnable 98  partial 98/98  full 98/98  blocked 0
```

## 7. What a user reaches, and what they do not

The reading above is produced by a tool in this repository. A tool is not a product, and a capability
that exists only as a harness result is the defect `AUDIT-CODE-VS-DOCS.md` §6.1 records: four gates
shipped with zero production callers.

So the same reading is reachable through the shipped surface, in the direction a customer actually
has data for:

| The suite does | A user does | Same code |
| --- | --- | --- |
| reads `.nt` case files | `createShapesGate(text)` | `parseNTriples` → `readShapesGraph` |
| reads `sht:Validate` results | `gate.validate(quads)` | `validateShapes` |
| compares against the expected report | `gate.score(actual, expected)` on an `OntologyGate` | `compareReports` |
| counts a case it cannot read as blocked | `gate.ignored` | `ShapesGraph.ignored` |

The one row that has no product analogue is the first: a user's shapes graph does not arrive with a
manifest. Everything the reading depends on — the reader, the validator, the comparison rule, the
honesty mechanism — is the same code, which is why the number is a claim about the product and not
about a script.

One deliberate limit, stated so it is not discovered later: `createShapesGate` reads N-Triples and
not Turtle, because a prefix declaration is a parser and the fixture pipeline already converts.

The other gap is reported rather than documented away. `ignored` is exactly "a shape states this in
the SHACL namespace and no code path read it", computed from the reads; a shapes graph whose only
constraints are `sh:js` therefore reaches the caller as a non-empty `ignored` and a blocked case, not
as a graph that conforms to nothing. A `sh:sparql` constraint is not ignored: it runs through the
query port, and a validator called without one reports it in `ValidationReport.failures` with
`conforms false`, because the check was declared and could not execute. The four predicates the specification marks
informative (`sh:name`, `sh:description`, `sh:order`, `sh:group`) are excluded — `sh:defaultValue`
is read because 1.2 gives it value-node semantics —
because ignoring a label does not narrow a report — and a channel that fires on every
DASH-generated graph is a channel a caller learns to skip, which costs the cases that matter. The
census covers shape nodes only: a file that serves as both graphs contains instance triples in the
`sh:` namespace (`node/qualifiedValueShape-001` writes `ex:Observation1 sh:nodeShape …`), and those
are not statements about a shape.

## 8. The SHACL 1.2 Core snapshot, read as a split

The Data Shapes Working Group now keeps the 1.2 suite under
`w3c/data-shapes@gh-pages/shacl12-test-suite/tests/core/`. `tools/shacl-core-snapshot.py --suite core12`
snapshots it into `tools/fixtures/shacl12-core/` with the same guarantees as the 1.0 fixture (fixed
publication base, content-addressed blank nodes, unnormalised literals), and
`node tools/shacl-conformance.mjs --suite core12` runs it through the same reader and validator.

This is a **reading, not a conformance claim**, and the tool prints every part of the denominator:

```
suite core12  snapshot 6c5ff0401783  fixture 197 files  digest 2fbfd54ed00ab943
cases 173  runnable 173  partial 173/173  full 173/173  blocked 0
```

| part | count | meaning |
|---|---|---|
| source files | 197 | every `.ttl` under `shacl12-test-suite/tests/core/` |
| converted files | 197 | parsed and canonicalised to N-Triples (RDF 1.1 Turtle with `rdflib`, RDF 1.2 syntax with the `pyoxigraph` fallback) |
| unconvertible files | 0 | the ten files that use RDF 1.2 annotation syntax (`{\| … \|}`), triple terms (`<<( … )>>`) and directional language tags (`@ar--ltr`) now convert; the earlier 163-case reading omitted the ten cases those files declare |
| cases | 173 | `sht:Validate` entries discovered in the converted files (includes `sht:proposed` entries; the suite marks 11 of them so) |
| runnable | 173 | cases whose shapes graph uses no uninterpreted predicate |
| partial / full | 173 / 173 | `sh:conforms` matches / the report matches after the suite's normalisation |
| blocked | 0 | every converted case runs against an interpreted shapes graph |
| failed | 0 | runnable cases whose report differs |

The 32 cases that the previous reading recorded as blocked are now runnable and pass both partial
and full comparison. They cover the SHACL 1.2 additions: list constraints (`sh:minListLength`,
`sh:maxListLength`, `sh:memberShape`, `sh:uniqueMembers`), `sh:uniqueValuesFor`, `sh:rootClass`,
`sh:subsetOf`, `sh:targetWhere`, `sh:singleLine`, `sh:values`, `sh:someValue`, list-valued
`sh:datatype` and `sh:nodeKind`, and `sh:closed sh:ByTypes`.

The eight 1.2 deltas the first reading exposed are now implemented, each as a rule rather than a
special case for its fixture:

- `misc/severity-004`, `misc/severity-005` — `sh:Debug` and `sh:Trace` join `WELL_KNOWN_SEVERITIES`
  and never break conformance on their own, while `sh:Warning`, `sh:Info` and custom severities still
  do (`severity-001`, `severity-002` keep their 1.0 expectations).
- `validation-reports/conformance-disallows-001` — `validateShapes` takes an optional
  `conformanceDisallows` set; the suite reader parses it from the expected report and compares it as
  part of the partial verdict, so the parameter cannot be passed silently.
- `property/closed-001` — `sh:closed` iterates the shape's value nodes, so a property shape closes
  its targets rather than the focus node.
- `property/class-002` — `sh:class` accepts an RDF list, read as a disjunction of classes; a literal
  or a list with a non-IRI member is reported in `ignored` instead of dropped.
- `property/defaultValue-001` — `sh:defaultValue` supplies the sole value node when the path selects
  none, so `minCount` and range constraints apply to it.
- `targets/shape-001` — `sh:shape` in the data graph contributes focus nodes to the named shape.
- `targets/targetClassImplicit-002` — `sh:ShapeClass` is read as an implicit class target, including
  the subclass closure.
- `misc/condition-001` … `condition-011` — `sh:condition` gates a shape on the focus node's
  conformance to every named condition shape; a deactivated condition conforms, a condition that is
  also a class includes the node shapes of its `rdfs:subClassOf` ancestors, and a condition on a
  property shape checks the focus node rather than each value.

The 1.2 additions are implemented as constraint components rather than fixture special cases:
list constraints validate each value node as a SHACL list in the data graph (non-lists and malformed
or cyclic lists are violations), `sh:memberShape` checks every member, `sh:uniqueValuesFor` compares
exact value tuples across the shape's own targets while the focus may come from `sh:node`,
`sh:rootClass` follows the data graph's `rdfs:subClassOf` closure, `sh:subsetOf` compares against a
property path from the focus node, `sh:targetWhere` selects every data node conforming to the named
shape, `sh:values` adds constant node expressions to a property shape's value nodes, `sh:closed
sh:ByTypes` derives the allow-list with the specification's `collectProperties` algorithm over the
shapes graph plus `rdf:type`, `sh:someValue` requires at least one conforming value node, and
`sh:singleLine` rejects the four line-break characters for literals. Every accompanying malformed
parameter is reported in `ignored` rather than dropped.

RDF 1.2 terms and the reifier rules are implemented end to end in the product kernel rather than
reserved for the fixtures:

- `terms.ts` gains a `TripleTerm` kind (canonical key `T(<<subject predicate object>>)`) and a
  `direction` field on literals (`rdf:dirLangString`); `ntriples.ts` parses and serialises
  `<<( … )>>` and `@lang--ltr`/`@lang--rtl`.
- `sh:nodeKind` adds `sh:TripleTerm` (seven node kinds total; triple terms match only it).
- Reifier annotations (`S P O {| sh:message … |}`) are indexed from `rdf:reifies` triples: a
  `sh:message` or `sh:severity` on a reifier overrides the shape's value for that constraint, and
  `sh:deactivated true` removes that one constraint or `sh:property` link without deactivating the
  shape.
- `sh:reifierShape` / `sh:reificationRequired` (`sh:ReifierShapeConstraintComponent`, the 38th
  component): every reifier of `(focus, path, value)` must conform to the named shape, one result per
  non-conforming reifier, and a missing reifier fails when required.
- `sh:uniqueLang` keys directional tags by language plus direction (`ar--ltr` and `ar--rtl` differ).
- The converter tries `rdflib` first and falls back to `pyoxigraph` on RDF 1.2 Turtle; all 197 files
  convert and no file is recorded as unconvertible.

`--check` stays strict for the 1.0 suite; `--drift` holds the recorded 1.2 split steady and fails only
when the reading moves, so the known gaps are recorded as a baseline rather than gating the build.
The dispatch-only workflow `.github/workflows/ontology-conformance.yml` runs both snapshots and the
OWL 2 RL table tests on a runner with no model, no credential and no network (¥0).

## 9. SHACL-SPARQL, SHACL-AF rules and entailment (round 216)

`sh:sparql`, `sh:rule` and `sh:entailment` are implemented over the ports the ontology layer already
publishes (`QueryPort` in `query-port.ts`), so the SHACL surface stays independent of any query
engine and every check that cannot run is a named failure rather than a silent pass.

- **SPARQL-based constraints** (`sh:sparql` → `sh:SPARQLConstraintComponent`, the 39th component).
  `readShapesGraph` reads `sh:select`, `sh:message`, `sh:deactivated` and collects prefixes along
  `sh:prefixes` → `owl:imports*` → `sh:declare`; a conflicting or malformed prefix, a missing,
  repeated or non-literal `sh:select`, a query that uses `MINUS`, `SERVICE`, `VALUES`,
  `AS ?this`/`AS ?value`, `$shapesGraph` or `$currentShape`, and a `$PATH` outside a property shape
  are read-time problems that become failures at validation. `validateShapes(data, graph,
  { queryPort })` calls the port with `{ query, data, maxRows: 50000, bindings: { this } }`; a
  missing port, a refusal (`syntax`/`unsupported`/`limit`/`bindings`), a non-SELECT answer or a row
  with `?failure true` become entries of `ValidationReport.failures` and force `conforms` false.
  The §5.3.2 mapping binds `sh:focusNode` from `?this`, `sh:resultPath` from an IRI `?path` (else
  the property shape's path), `sh:value` from `?value`, `sh:resultMessage` from `?message` or the
  `{?var}`/`{$var}` template of `sh:message`, and `sh:sourceShape` from the constraint's shape.
  Three readings are recorded here because the specification leaves them open: a node shape without
  `?value` reports the focus node as its value and a property shape reports no value (the pySHACL
  reading of W3C issue #1529); `?severity` is not a bound variable, because §5.3.2 does not list
  one and severity comes from the constraint or the shape; `sh:ask` is not a constraint form of its
  own, because SHACL 1.0 defines `sh:SPARQLConstraint` with `sh:select` only — since round 218 it
  is read on custom `sh:SPARQLAskValidator` nodes (§11). `$PATH` is replaced with the SPARQL
  surface syntax of the shape's path (`renderSparqlPath` in `paths.ts`).
- **Rules** (`sh:rule` → `sh:SPARQLRule` with `sh:construct`, `sh:condition`, `sh:order`,
  `sh:deactivated`) run only under `sh:entailment sh:Rules`. Each pass groups the rules by order,
  runs a group against one snapshot so rules of the same order cannot see each other's output, and
  repeats until no triple is added or 32 passes have run; an unconverged run is a failure.
- **Entailment** (`sh:entailment` on any node of the shapes graph) accepts `Simple` (no inference),
  `RDFS` (`materializeRdfs` in `rdfs.ts`: the finite RDF Semantics rules `rdf1`, `rdfs2`–`rdfs13`
  over the data graph only, never the shapes graph) and `sh:Rules`; any other regime IRI is a
  failure naming the regime, as §1.5 requires.
- **Pre-bindings without an engine-side initial solution mapping.** The playground's Oxigraph port
  (`sparqlQueryPort` in `cortex-playground/src/node/sparql-engine.ts`) injects each binding as a
  marker quad in the `urn:cortex:prebound:` namespace plus a join pattern in every group graph
  pattern of the query (subqueries included, since appendix A replaces each pattern's body with a
  join against the pre-binding); the braces of a `{ SELECT ... }` subselect are skipped because the
  grammar does not allow a triple pattern beside it, and the subselect's own `WHERE` group carries
  the join. That works for IRI, blank node and literal terms in any engine whose `QueryPort`
  request takes a query string and data only, and it is covered by `shacl-sparql.test.ts`.
- `compareReports` treats `failures` as a difference row (`!failure|<message>`), so two reports that
  agree on `conforms` and on every result still differ when one could not execute a check.

## 10. The SHACL 1.0 SPARQL extension suite (round 217)

`tools/shacl-core-snapshot.py --suite sparql` snapshots the W3C SPARQL extension suite
(`data-shapes-test-suite/tests/sparql/`, 28 files, commit `1dcbcbdf7bb5`) into
`tools/fixtures/shacl-sparql`. Unlike the Core suite it needs an engine: `--suite sparql` in
`tools/shacl-conformance.mjs` passes the playground's built `sparqlQueryPort` (Oxigraph) as the
conformance reader's `queryPort`, so the reading is of the product's own binding rather than of a
test stub.

- **Reading**: cases 23, runnable **23**, partial **23/23**, full **22/23**, blocked 0, failed 1.
  The one failing case is `pre-binding/shapesGraph-001`, which asks for the optional
  `$shapesGraph`/`$currentShape` pre-bindings; the processor declines them by reporting a failure,
  which is what §5.3.1 requires of a processor that does not support them. The five cases that were
  blocked in round 217 — the four `component/` cases and `unsupported-sparql-006` — run since round
  218, when SHACL-SPARQL §6 custom constraint components were implemented (§11).
- **Expectations of failure.** The suite states seven cases with `mf:result sht:Failure`
  (`pre-binding-006` and `unsupported-sparql-001` to `-006`); all seven run and pass, including
  `unsupported-sparql-006`, which declares a custom component whose constraint form the processor
  refuses. The conformance reader
  reads `mf:result sht:Failure` as `expectsFailure` and counts the case runnable with the verdict "a
  failure was signalled", where a failure is a non-empty `ValidationReport.failures`. A processor
  that returned a report for those cases would fail them rather than pass them by accident.
- **Subquery pre-binding.** Appendix A requires every subquery to return the pre-bound variable
  `this`; `SELECT *` states no projection to check. `sparqlProblem` now refuses a subquery that
  does not name `this` (on the scrubbed query, so a `SELECT` inside a url or a comment is not a
  subquery), which is what makes `pre-binding-006` and `unsupported-sparql-003` signal a failure.
- **Pre-bindings in every group.** `injectBindings` in the playground's `sparql-engine.ts` used to
  inject the marker join only into the first `WHERE` group; `pre-binding-002` (UNION),
  `-003` (nested groups), `-005` (BGP plus FILTER) and `-007` (nested SELECT) showed that appendix
  A's replacement reaches every group graph pattern, so the join now goes into each group whose
  braces open a group graph pattern.
- **A constraint node that is its own shape.** `node/sparql-002` writes `sh:sparql <the shape>`,
  with `sh:select` and `sh:prefixes` on the shape node itself. `readSparqlConstraint` reads those
  predicates directly rather than through the shape's `read`, so the unread census used to name them;
  the shape now marks `select` and `prefixes` consumed when the constraint node is the shape.
- **Blocked cases count once.** A blocked case with several unread predicates is one blocked case
  whose reason joins the predicates, so `cases = runnable + blocked` holds on any shapes graph.
- The baseline `tools/shacl-sparql-conformance-baseline.json` records the split and `guard:shacl`
  runs the suite with `--drift`: a moved reading fails, and the one recorded unsupported case stays
  printed on every run.

## 11. SHACL-SPARQL custom constraint components (round 218)

Section 6 of SHACL-SPARQL lets a shapes graph declare its own constraint components:
`sh:ConstraintComponent` nodes with `sh:parameter` declarations and SPARQL validators. The reader
and validator in `shapes.ts` now implement that section, which is what moved the SPARQL extension
suite reading above to runnable 23 of 23.

- **Declaration.** `discoverCustomComponents` walks every node that is a SHACL instance of
  `sh:ConstraintComponent` (`rdfs:subClassOf*`, which the suite's `ex:SPARQLAskValidator
  rdfs:subClassOf sh:SPARQLAskValidator` case needs). Each `sh:parameter` is a node with an IRI
  `sh:path`; the parameter name is the local name after the last `#`, `/` or `:`, must match
  `[A-Za-z_][A-Za-z0-9_]*` and must not be one of `this`, `shapesGraph`, `currentShape`, `path`,
  `PATH` or `value`. `sh:optional` marks a parameter that may be absent, and a component needs at
  least one parameter, at least one of them non-optional. A parameter node is registered so the
  shape walk does not read its `sh:path` as a property shape; the parameter paths are added to the
  walk instead: every subject of a triple whose predicate is a parameter path (such as a shape
  supplying the parameter value) becomes a walk root, minus the parameter declaration nodes
  themselves, so a shape that only carries a component's parameter and declares no target is still
  read.
- **Validator selection.** A node shape uses `sh:nodeValidator` when present and falls back to
  `sh:validator`; a property shape uses `sh:propertyValidator` when present and falls back to
  `sh:validator`. `sh:validator` is read as a `sh:SPARQLAskValidator` (`sh:ask`), the two
  specialised validators as `sh:SPARQLSelectValidator` (`sh:select`). A component with no
  applicable validator is ignored, as §6.2.3 requires. Where a declaration repeats a validator
  predicate, the first in code point order is used, so the choice does not depend on graph order.
- **Evaluation.** An ASK validator runs once per value node with `?value`, `?this` and every
  parameter pre-bound; a false answer is one result, with `sh:value` set to that value node. A
  SELECT validator runs once with `?this` and every parameter pre-bound (`$PATH` replaced by the
  property shape's path, refused with a failure on a node shape as for `sh:sparql`), and each row
  maps through the same §5.3.2 rules as `sh:sparql`: `?this`, an IRI `?path`, `?value` (falling
  back to the focus node on a node shape), `?message`, or the validator's `sh:message` template.
  `sh:labelTemplate` is informative and not read.
- **Failures are never silent.** A malformed declaration (missing or literal `sh:path`, invalid or
  duplicate parameter name, all-optional or absent parameters), a validator that is not a node, is
  not of the expected validator class, has no single literal `sh:ask`/`sh:select`, or declares a
  bad prefix is carried as a component `problem`; a shape that binds the component reports a failure
  naming the component and the problem instead of passing. A component whose required parameter the
  shape does not supply does not apply to that shape. At validation time a missing query port, a
  refused query or an answer of the wrong form is a failure, exactly as for `sh:sparql`.
- **Read census.** `sh:parameter`, `sh:validator`, `sh:nodeValidator`, `sh:propertyValidator`,
  `sh:ask` and `sh:optional` are read on the component node, not on a shape; component nodes are
  not shape roots, so the shape census never reports them. `sh:ConstraintComponent` instances that
  appear only as `rdf:type` objects are skipped when the object is not an IRI.
- **Baseline.** `tools/shacl-sparql-conformance-baseline.json` now records `runnable 23, partial 23,
  full 22, blocked 0, failed 1`; `--drift` confirms the reading holds, with only
  `pre-binding/shapesGraph-001` failing for the documented reason.

## 12. SHACL 1.2 node expressions (round 219)

The draft's node-expression library (`shnex:` in
`http://www.w3.org/ns/shacl-node-expr#`) turns a shape's value nodes into an expression: constants,
lists, `var`, `pathValues`, `exists`, `if`, `distinct`, `intersection`, `concat`, `remove`,
`filterShape`, `limit`, `offset`, `orderBy`, `flatMap`, `findFirst`, `matchAll`, `count`, `min`,
`max`, `sum`, `instancesOf`, `nodesMatching`, `conformsToShape` and `arg`, plus the two constraint
components `sh:expression` and `sh:nodeByExpression` and `sh:values` on a property shape.

- **Reading and evaluation.** `node-expr.ts` owns the reader (`readNodeExpression`) and evaluator
  (`evaluateNodeExpression`), taking a `NodeExprHost` for the two validator callbacks
  (`conforms(shapeId, node)` and `valuesForPath(pathIri, focus)`). `shapes.ts` supplies the host from
  its validation context and exports `evaluateStandaloneNodeExpression` for a suite driver and a
  product surface. A blank node is only a well-formed expression when it states the properties its
  function defines and nothing else: an extra predicate, a repeated parameter or a non-constant list
  member is a named `problem`, not an ignored triple. A function this build does not implement
  (the `sparql:` list-parameter functions and custom `sh:bodyExpression` functions) returns a
  *blocked* outcome naming the function, so the suite counts it as blocked rather than failed.
- **Failure is a value.** Section 3.3's third outcome sits beside "zero nodes" and "one or more
  nodes": `count [ instancesOf 42 ]` is a failure, never `0`. Nested failures propagate unchanged
  through every combinator, and the missing-focus cases (`var "focusNode"`, untargeted `pathValues`,
  advanced sequences without `shnex:nodes`) fail with a named reason.
- **Constraint components.** `sh:ExpressionConstraintComponent` evaluates `sh:expression` once per
  value node with `focusNode` in scope and `value` bound to that node; anything but the single
  `true` literal is a result carrying the value. `sh:NodeByExpressionConstraintComponent` evaluates
  per value node with that node as focus; every output node must name a well-formed shape in the
  shapes graph, else a failure, and a non-conforming value is a result. `sh:values` accepts any
  expression and its output joins the path-selected value nodes before constraints run; an
  `sh:values` evaluation failure is recorded in `ValidationReport.failures`.
- **Shape roots.** A shape referenced only from a node expression (`filterShape`, `findFirst`,
  `matchAll`, `nodesMatching`) is added to the shapes-graph walk roots, so a shape with no target
  and no `rdf:type` still exists for `conforms` to find.
- **Reading (round 219)**: the official `shacl12-test-suite/tests/node-expr/` snapshot (119 files,
  commit `1dcbcbdf7bb5`, digest `8ed6817c6607a398`) then read cases 284, runnable 149, partial
  149/149, full 149/149, blocked 135, failed 0; the 135 blocked cases were the `sparql:`
  list-parameter function suite (~80) and the custom `sh:bodyExpression` named/list-parameter
  functions. Round 220 implemented both families and the reading is now the full 284 (§13).
- **Tests.** `ontology-node-expr.test.ts` (30 tests) covers the syntax table, the failure
  propagation of every combinator, `compareNodeValues`' SPARQL total order, integer/decimal/double
  sum arithmetic, the `valuesForPath` closure and the two constraint components through
  `validateShapes`.

## 13. SPARQL functions and custom node expression functions (round 220)

Section 5 of the node-expression draft maps a blank node `[ sparql:<name> ( ... ) ]` to a SPARQL
function over evaluated argument values, and section 6 lets a shapes graph declare its own
`sh:NamedParameterExpressionFunction` and `sh:ListParameterExpressionFunction` with a
`sh:bodyExpression`. Both are now read and evaluated; the official node-expression snapshot reads
`cases 284, runnable 284, partial 284/284, full 284/284, blocked 0, failed 0`.

- **SPARQL function library (§5).** `packages/cortex-core/src/ontology/sparql-functions.ts` holds the
  eager functions — numeric (`abs`, `ceil`, `floor`, `round`, `plus`, `subtract`, `multiply`,
  `divide`, `unary-minus`, `unary-plus`), string (`concat`, `contains`, `encode-for-uri`, `lcase`,
  `ucase`, `langMatches`, `regex`, `replace`, `str`, `strafter`, `strbefore`, `strdt`, `strends`,
  `strlang`, `strlangdir`, `strlen`, `strstarts`, `substr`), date (`now`, `year`, `month`, `day`,
  `hours`, `minutes`, `seconds`, `timezone`, `tz`), and term/boolean/hash/nondeterministic ones
  (`bnode`, `datatype`, `equals`, `greater-than`, `greater-than-or-equal`, `hasLang`, `hasLangdir`,
  `iri`, `isBlank`, `isIRI`, `isLiteral`, `isNumeric`, `isTriple`, `isURI`, `lang`, `langdir`,
  `less-than`, `less-than-or-equal`, `logical-not`, `md5`, `sha1`, `sha256`, `sha384`, `sha512`,
  `not-equals`, `object`, `predicate`, `rand`, `sameTerm`, `sameValue`, `struuid`, `subject`,
  `triple`, `uri`, `uuid`). Numeric promotion keeps exact decimal arithmetic as a scaled BigInt so
  `divide 84 2` is `"42.0"^^xsd:decimal` and `ceil 3.2` is `"4.0"^^xsd:decimal`; a float or double
  operand switches to IEEE double. The digests are computed in-package (`hashes.ts` for MD5, SHA-1,
  SHA-384 and SHA-512 beside the existing SHA-256) so the browser bundle gains no platform surface.
  Argument counts are checked in one table; a name outside the table is not a SPARQL function.
- **Error and unbound precedence (§5).** Each argument produces one value, an unbound value (zero
  output nodes) or a SPARQL error (an evaluation failure or more than one output node). For an eager
  function an error in any argument precedes an unbound argument regardless of order, and a function
  with an unbound argument and no error produces no output nodes. The five functions that observe
  unboundness are applied in `node-expr.ts`: `sparql:bound` answers false for unbound, true for bound
  and fails on an error; `sparql:coalesce` walks arguments in order, skipping unbound and error
  values, stops at the first bound value, and fails when nothing is bound; `sparql:if` evaluates the
  condition and only the selected branch, failing when the condition is unbound or not boolean and
  when the selected branch is unbound or fails; `sparql:logical-and` and `sparql:logical-or` follow
  the SPARQL truth tables, so `false` decides AND and `true` decides OR even beside an error or
  unbound argument. A `blocked` argument propagates as blocked (an honest implementation boundary, not
  a SPARQL error).
- **Custom functions (§6).** `readNodeExprFunctions(index)` reads every IRI typed as
  `sh:NamedParameterExpressionFunction` or `sh:ListParameterExpressionFunction` (including a
  `rdfs:subClassOf` to the base class only) with a single `sh:bodyExpression`; built-in vocabulary
  declarations have no body and stay outside the table. A named-parameter call is a blank node whose
  predicates are parameter paths with at least one key parameter, each value a node expression kept
  raw in the argument scope; `shnex:arg <iri>` evaluates that expression with an empty scope and the
  call's focus node, so nested expressions and multi-valued arguments work while caller variables do
  not leak in. A list-parameter call is a single-predicate blank node whose object is an RDF list
  (`()`, `( ... )` with a list expression member allowed) or the single-argument shorthand; arguments
  are evaluated in the caller's scope and before the body, more than one output node per argument is
  a failure, an empty argument with no failure returns the empty list without running the body, and
  the body's output must be at most one node. `shnex:arg <integer>` returns the pre-evaluated node.
  Globals use `sh:bodyExpression`; `node-expr.ts` calls the body parser once per function with a
  recursion guard so a self-referential definition is a named failure rather than unbounded recursion.
- **Non-deterministic functions and the source.** `sparql:now`, `sparql:rand`, `sparql:uuid`,
  `sparql:struuid` and `sparql:bnode` are not functions of their arguments, and the ontology layer
  reads no clock and no random source (`tools/ontology-independence.mjs` refuses both). They take
  their answers from a `SparqlSource` (`now`, `random()`, `uuid()`, `blank()`).
  `deterministicSparqlSource()` is the default: time frozen at the Unix epoch, a fixed-seed
  sequence for values and UUID-shaped tokens, and a counter for blank labels, one source per
  validation, so the same data and shapes answer the same report on every run. `now` is a single
  value for the whole evaluation (SPARQL NOW is constant within a query execution).
  `NodeExprHost.source`, `ValidationOptions.source` and `NodeExpressionRequest.source` let a host
  inject a wall-clock or real-entropy source without the kernel reading one itself.
- **Wiring and shape roots.** `shapes.ts` computes the function table once from the shapes index and
  threads it through `fill` for `sh:values`, `sh:expression` and `sh:nodeByExpression`, and through
  `evaluateStandaloneNodeExpression`; the shapes graph's `sh:bodyExpression` declarations are not
  shapes. `sh:parameter` bindings on component shapes stay as before; custom function parameter nodes
  are not shape roots.
- **Tests and gates.** `ontology-sparql-functions.test.ts` (18 tests) covers every eager function,
  its promotion/error branches, all comparison and date components, hashing, the injected source
  and the reproducible deterministic sequence; `ontology-node-expr-functions.test.ts` (19 tests)
  covers SPARQL parse forms, unbound/error precedence, every lazy branch, source injection at the
  node-expression and validation entry points, custom named/list declarations, optional and
  multi-valued arguments, empty-scope `shnex:arg`, malformed/repeated/recursive definitions, and
  `sh:values` validation integration; `ontology-hashes.test.ts` (3 tests) checks the four added
  digests against RFC/NIST vectors and `node:crypto`. `tools/shacl-node-expr-conformance-baseline.json`
  pins the full 284/284 reading under `guard:shacl`.

## 14. SHACL 1.2 inference rules (round 221)

The inference-rules draft defines how a shapes graph derives triples from a data graph before or
during evaluation: `sh:SPARQLRule` and `sh:TripleRule` nodes linked from shapes by `sh:rule` or
standing alone as global rules, scheduled by `sh:layer`, `sh:order` and `sh:runOnce`, grouped into
`sh:RuleSet`s and run under `sh:entailment`. The official
`shacl12-test-suite/tests/inference-rules/` snapshot (59 files including the nested `rdfs/`
subsuite, commit `1dcbcbdf7bb5`, digest `c8f79094352491dd`) now reads cases 49, runnable 40,
partial 40/40, full 40/40, blocked 9, failed 0.

- **Rules graph.** `readShapesGraph` publishes global rules as `ShapesGraph.rules` and `sh:RuleSet`
  declarations as `ShapesGraph.ruleSets` (`hasRule`, transitive `includesRuleSet`, a
  `sh:ruleProcessor` recorded as a set problem). A rule node is read from `sh:rule` objects and from
  `rdf:type sh:SPARQLRule|sh:TripleRule` subjects no shape links; those nodes are removed from the
  shape-root walk so their `sh:construct`/`sh:prefixes`/`sh:predicate` triples are interpreted
  instead of being reported unread. `sh:condition` shares one closure helper with shapes: a condition
  that is a shape and a class expands to its `rdfs:subClassOf` superclass shapes as well. Prefixes
  declared by a `sh:ShapesGraph` or `sh:RulesGraph` node (`sh:declare`) are visible to every rule.
- **Triple rules.** Each of `sh:subject`/`sh:predicate`/`sh:object` is at most one node expression;
  a missing position defaults to the current focus node's singleton list (empty for a global rule),
  and the rule infers every well-formed cross-product combination (IRI/blank subject, IRI
  predicate). An expression evaluation failure or block is a rule failure; more than one value for a
  position is a rule problem.
- **Schedule.** Rules are grouped by `sh:layer` (ascending numeric, decimals included) and within a
  layer by `sh:order` (ascending). All rules of one order read one snapshot, and their inferred
  triples merge only after the group ran; later orders in the same iteration see them. `sh:runOnce`
  rules execute once per focus node before the iterating loop, so a rule that mints a blank node
  cannot grow forever; iterating rules repeat until no new triple appears, bounded at 32 passes with
  a named failure. Focus nodes of a shape rule are the target nodes of every non-deactivated shape
  linking it, deduplicated, filtered by every `sh:condition`; a deactivated shape or rule is skipped.
  The base graph is never modified: `executeRules(data, shapes, options)` returns `{ inferred,
  failures }`, and `validateShapes` appends the inferred triples before validation under
  `sh:entailment sh:RulesEntailment` or a named `sh:RuleSet` (naming both runs every rule).
- **Conformance reading.** `sht:Infer` entries are read with three `mf:result` forms: an RDF list of
  triple lists (empty list included), `sht:Failure` (any rule failure satisfies it) and an IRI naming
  another fixture file whose quads are the expected triples. Inferred graphs are compared as sets up
  to a bijection of blank-node labels, so a rule that mints a chain head or link is judged by graph
  shape rather than by label; triple terms are compared recursively. A case that uses a construct
  this build does not implement is blocked with the construct named, not counted passed or failed:
  4 `sh:SPARQLRuleTemplate` cases, 3 `sh:expectedPredicate` cases, 1 `urn:graph:base` named-graph
  case and 1 `sh:tempTriple` case.
- **Engine identity.** The playground's `sparqlQueryPort` now adds quads to Oxigraph through
  `store.add` rather than an N-Triples text round trip, because `store.load` scopes blank nodes to
  the parse and mints fresh labels: a blank node handed back into the next rule iteration would
  lose its identity and a fixpoint-seeking rule would never converge. The `run-once-blank-node-feed`
  case is the regression that pins this.
- **Tests and gates.** `ontology-rules.test.ts` (23 tests) covers triple-rule cross-products and
  ill-formed combinations, defaults, expression failures, layers/orders/same-order snapshots,
  `runOnce`, focus dedupe and condition superclasses, global rules, implicit prefixes, rule-set
  selection and transitive includes, rule processors, refused/non-CONSTRUCT queries, the fixpoint
  bound, `validateShapes` entailment regimes, and the `sht:Infer` reader including blank-node
  isomorphism, triple terms, result files and every blocked family. `tools/shacl-inference-rules-
  conformance-baseline.json` pins the 40/40 reading under `guard:shacl`; the core `./ontology`
  bundle moves 98,752 → 100,985 B gzip (+2,233 B).

## 15. SHACL 1.2 inference rules complete (round 222)

The remaining four inference-rules families are implemented; the official `inference-rules` snapshot
(59 files, `1dcbcbdf7bb5`, digest `c8f79094352491dd`) now reads **cases 49, runnable 49, partial
49/49, full 49/49, blocked 0, failed 0** (was 40/40 with 9 blocked).

- **`sh:expectedPredicate` (§3.8).** A layer's expected predicates are the union of every
  non-deactivated rule's `sh:expectedPredicate` IRIs. Before the layer's first iteration, for every
  non-deactivated property shape whose path is a simple predicate in that set, the value nodes its
  `sh:values` expressions add — plus `sh:defaultValue` when the focus has no value nodes in the
  evaluation graph and no `sh:values` output — become `(f, p, v)` triples in the inference graph.
  They are computed once per layer from the evaluation graph and removed at the end of the layer
  unless a rule of the layer also inferred the same triple. A failing or blocked `sh:values`
  expression is reported by name.
- **`sh:tempTriple` (§7).** After all layers, every triple whose reifier carries both
  `rdf:reifies <<( s p o )>>` and `sh:tempTriple true` is removed from the inference graph together
  with the reifier's annotations; all temporary triples are identified before any deletion, and a
  reifier without the marker (or with a non-triple-term `rdf:reifies` value) is left alone.
- **`sh:SPARQLRuleTemplate` (§12).** Templates are classes (`rdf:type sh:SPARQLRuleTemplate`,
  `rdfs:subClassOf sh:Rule`) with exactly one `sh:construct`, optional `sh:prefixes` and
  `sh:parameter` declarations (`sh:path`, `sh:optional`). A rule instance is a SHACL instance of a
  template or of one of its `rdfs:subClassOf` subclasses; parameter values are pre-bound as
  variables named after the parameter path's local name, an absent optional parameter stays unbound,
  and a missing non-optional parameter fails the rule with its name. A malformed template
  declaration (no literal construct, a forbidden query clause, an invalid prefix or parameter) fails
  every instance with the template's problem. Parameter declaration nodes are excluded from the
  shape roots so their `sh:path` is not read as a property shape.
- **`urn:graph:base` (§11.1).** `QueryRequest` gained an optional `base` graph. `executeRules`
  passes the untouched base graph alongside the evaluation snapshot; the playground binding loads it
  into the named graph `urn:graph:base` of the Oxigraph dataset, so the default graph is the
  evaluation graph and `GRAPH <urn:graph:base>` answers over assertions alone. A binding that omits
  `base` leaves that named graph empty.
- **Annotation.** `sh:unit` (SHACL 1.2 Core §8.5) is now an informative predicate: it describes
  rendering, no validation result depends on it, and a shape carrying one is fully interpreted.
- **Tests and gates.** `ontology-rules.test.ts` grows 23 → 40 tests (derived triples and their
  cleanup, rule-inferred survival, layer scoping with an expression, `sh:values` failure, deactivated
  and non-predicate skips, temporary triples with shared reifiers, template parameters / optional /
  missing / subclass / global instance / malformed declarations, `base` pass-through, `sh:unit`);
  `shacl-sparql.test.ts` adds the `urn:graph:base` binding cases. The rules baseline moves
  40/40/9-blocked → 49/49/0. `shapes.ts` coverage 98.79 statements / 96.35 branches /
  98.01 functions / 99.82 lines; `conformance.ts` 100 / 96.15 / 100 / 100 (the blocked-family
  scanner is gone). Core `./ontology` bundle 100,985 → 101,976 B gzip; ontology closure 62 files /
  1,108,760 B (budget 1,128 KiB).

## 16. Rule derivation tracing (round 223)

`executeRules(data, shapes, { trace: true })` returns a `RuleTrace` on `RuleExecution.trace`. It is
an observation of the same execution and changes no conforming outcome: the five suites still read
core 98/98, core12 173/173, sparql 23/23 (full 22), nodeexpr 284/284 and rules 49/49 runnable with
0 blocked and 0 failed.

- **`applications`** — one `RuleTraceEntry` per rule and focus node per pass, in execution order:
  the rule term key, kind, layer, order, `pass` (the 0-based fixpoint iteration index, or `null` for
  a `sh:runOnce` rule), `once`, the focus node (`null` for a global rule) and `added`, the triples
  that application was the first to contribute to the inference graph. A triple claimed by an
  earlier application of the same order is never attributed twice, and an application that failed
  or was refused is recorded with an empty `added`.
- **`layers`** — the layers executed, in ascending order.
- **`derived`** — the triples the `sh:expectedPredicate` shapes derived, in derivation order,
  whether or not a rule of the layer inferred them too and they survived the end-of-layer deletion.
- **`temporary`** — the triples the `sh:tempTriple` reifiers removed at the end, with the reifier's
  annotations.
- Without `trace: true` the field is absent and the execution records no entries, so a caller that
  does not trace sees the same result object it did before the trace existed.

`ontology-rules.test.ts` grows 40 → 45 tests (trace absent by default and empty with no runnable
rule; layer/order/pass/focus attribution with once and iterating rules and a duplicated triple;
derived triples recorded; temporary triples and reifier annotations recorded; a failed application
and a global rule with no focus). `shapes.ts` coverage 98.91 statements / 96.39 branches /
99 functions / 99.82 lines; core 2,921 tests in 122 files.

## 17. SHACL-AF custom targets (round 252)

`sh:target` is now read as W3C SHACL Advanced Features §3 describes. Its value is a node, either a
`sh:SPARQLTarget` (one literal `sh:select`, prefixes folded from `sh:prefixes`) or an instance of a
`sh:SPARQLTargetType` class (parameters declared through `sh:parameter` / `sh:path` / `sh:optional`
and inherited along the `rdfs:subClassOf` closure). Parameter values are pre-bound as variables in
the same `QueryPort` call the `sh:sparql` constraints use, and the `?this` bindings of the result
become the focus nodes.

- **Declaration.** A literal or triple-term target value is ignored as `value is not a node`; a
  target node with no `rdf:type` is ignored as `custom target has no rdf:type`; a node that carries
  a type which is neither `sh:SPARQLTarget` nor a declared target type is ignored naming the types
  it carries. A target type declares a literal `sh:select`, optional prefixes and parameters whose
  `sh:path` must be an IRI whose local name is a valid SPARQL variable; a missing or repeated path,
  an invalid variable name, two parameters sharing a name, a malformed select, a broken prefix and
  a forbidden query clause are read-time problems that become validation failures naming the
  declaration.
- **Parameters.** Each parameter takes at most one value; a repeated value or a blank-node value is
  a problem on the target; a missing required parameter skips the target (no focus nodes and no
  failure, the SHACL-AF reading); a missing optional parameter stays unbound and is not passed to
  the port. A parameterless target type runs with no `bindings` field.
- **Evaluation.** `targetNodes` calls the port with the query, the data graph and
  `SHACL_SPARQL_MAX_ROWS`; a missing port, a refused query, a non-SELECT answer and a row without
  `?this` each become a `ValidationReport.failures` entry naming the shape and force `conforms`
  false. Focus nodes from all rows are deduplicated and sorted like every other target.
- **Roots.** Target nodes and parameter nodes are removed from the shape roots so their
  `sh:select` and `sh:path` statements are not read as property shapes.
- **Census.** `UNREAD_FAMILIES` now names one family, `sh:js`. `cortex-memory`'s
  `ontologySupport().unreadFamilies` and its gate assertion list the same single name.
- **Playground.** The `/validate` route binds Oxigraph's `sparqlQueryPort`, so both target forms
  run end to end there; `shacl-sparql.test.ts` covers a `sh:SPARQLTarget` and a parameterised
  `sh:SPARQLTargetType` over it.
- **Tests.** `ontology-sparql.test.ts` grows 42 → 50 (focus selection with prefix folding and the
  data graph, parameter pre-binding through a subclass target type with an optional parameter, a
  parameterless type with duplicated sorted rows, a skipped target missing a required parameter,
  malformed and unsupported target declarations, malformed target-type parameters/selects/prefixes/
  queries, repeated and blank parameter values, and the missing-port / refusal / non-SELECT /
  no-`?this` failures); `ontology-shapes-reader.test.ts` moves `sh:target` out of `unimplemented`
  and into the `INTERPRETED` lock table; `shacl-sparql.test.ts` grows 19 → 21. Core is 2,970 tests
  in 124 files, playground 1,104 tests in 86 files. `shapes.ts` coverage is 98.88 statements /
  96.51 branches / 98.57 functions / 99.83 lines on the core package run. The five suite readings
  are unchanged: core 98/98, core12 173/173, sparql 23/23 (full 22), nodeexpr 284/284, rules 49/49,
  each with 0 blocked.

## 18. SHACL-AF annotation properties (round 253)

`sh:resultAnnotation` is read from the subject of a `sh:select` triple — a `sh:sparql` constraint
node or a `sh:SPARQLSelectValidator` / `sh:SPARQLAskValidator` validator node — and copied onto each
validation result the query produces. The rules are the ones W3C SHACL-AF §4 states and the SHACL
1.2 SPARQL draft restates under "Annotation Properties", where support is optional and a processor
that supports it must follow those rules.

- **Declaration.** Each annotation node has exactly one IRI `sh:annotationProperty`, at most one
  `sh:annotationVarName` (an `xsd:string` literal), and any number of `sh:annotationValue` terms
  kept as the constant defaults. The variable name defaults to the local name of the annotation
  property (after the last `#` or `/`) when `sh:annotationVarName` is absent. A literal or
  triple-term `sh:resultAnnotation`, a missing or repeated `sh:annotationProperty`, a non-IRI
  property, a second `sh:annotationVarName`, a non-string or non-variable name and an annotation
  property with no usable local name are read-time problems that become validation failures naming
  the constraint or validator.
- **Application.** For each solution row the result copies the binding of the annotation's
  variable into the annotation property; when that variable is unbound, every `sh:annotationValue`
  default is used instead (`sh:annotationValue` is a default, not an alternative to the variable).
  A custom ASK validator has one outcome rather than a result set, and the annotations are read
  from the pre-bound bindings that query ran with. Rows are deduplicated and ordered by property
  then term, so two reports agree regardless of declaration order.
- **Where they surface.** `ValidationResult.annotations` carries the rows; `reportQuads` writes
  each one as a triple on the result's blank node and folds them into that node's content-addressed
  label, so two results that differ only in annotations stay two nodes. The portal shows them on
  the result row and counts them in the validation summary. The suite's comparison projection
  ignores them, because no W3C suite carries an annotation.
- **Census.** A shape that is its own `sh:sparql` constraint (`sh:sparql <this shape>`) records
  `sh:resultAnnotation` as interpreted, so the unread census keeps reporting only `sh:js`.
- **Tests.** `ontology-sparql.test.ts` grows 50 → 57 (a bound variable with a sorted default pair,
  the `#` and `/` local-name defaults, absent and duplicated declarations, eight malformed
  annotations, a custom SELECT validator reading a pre-bound parameter, a custom ASK validator,
  and a self-referencing constraint); `ontology-report-rdf.test.ts` grows 7 → 10 (annotation
  triples on the result node, two results apart by annotation alone, and no triple when none is
  carried); `shacl-sparql.test.ts` grows 21 → 23 (Oxigraph end to end and the exported report
  graph); `validation-view.test.ts` grows 17 → 19 (the summary metric and the escaped result row);
  `ontology-shapes-reader.test.ts`'s lock tables are unchanged. Core is 2,980 tests in 124 files,
  playground 1,108 tests in 86 files.

## 19. SHACL-JS constraints over an injected port (round 254)

`sh:js` is read as a SHACL-JS §6 constraint component. The core does not execute JavaScript: like
`sh:sparql` over `QueryPort`, the contract is published as `src/ontology/js-port.ts` and a host binds
a `JsPort` at its own edge. The request carries the function name (`sh:jsFunctionName`), the script
URLs of the `sh:jsLibrary` closure in execution order, and the bindings `{ this, value }`; the answer
is a closed result tree (§6.3: boolean, string, object with `message`/`value`/`path`, an array, or
`other`) or a refusal with a closed code (`library`, `function`, `exception`, `unsupported`).

- **Declaration.** `sh:js` takes a node (a literal is counted as `sh:js (value is not a node)` in
  `ignored`). The node has exactly one `sh:jsFunctionName` as an `xsd:string` literal (non-empty
  after trimming) and at least one `sh:jsLibrary`; each library node's `sh:jsLibraryURL` values are
  literals typed `xsd:anyURI` or `xsd:string` — the syntax rule names `anyURI`, while the note's own
  §6.1 example writes a plain literal, so both are read. The library closure is flattened
  dependency-first with each URL once, and a dependency cycle is a named problem because the note
  requires a cycle to be reported as a failure. `sh:message` on the constraint node and
  `sh:deactivated true` are honoured; an optional `a sh:JSConstraint` type is not required.
- **Evaluation.** For each focus node and each value node the port is called with `{ this, value }`.
  A missing port, a refusal, an exception and a malformed declaration are named failures in
  `ValidationReport.failures` with `conforms false`; a check that was declared and could not run
  never reads as conformance.
- **Results.** `false` is a violation on the value node carrying the constraint message or the
  shape's; a string is a message on the value node; an object may carry its own `message`, `value`
  and — for a node shape only — a named-node `path`; an array contributes each member; anything else
  conforms. All results name `sh:JSConstraintComponent`.
- **Census.** `IMPLEMENTED_COMPONENTS` grows 41 → 42 and `UNREAD_FAMILIES` is empty. The five suite
  readings are unchanged (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules
  49/49): the W3C SHACL 1.0 suite carries no `sh:js` case, so this family's evidence is the unit
  suite and the spec clauses above rather than a suite score.
- **Tests.** `ontology-js.test.ts` adds 12 cases over a real `new Function` evaluator (no mock):
  `false`/`true`, string messages, object fields and the node-shape-only path, arrays, per-value
  calls on a property shape, message fallback, missing port / refusal / exception, a missing
  function, a non-result return, nine malformed declarations and the dependency-first library
  flattening, and `sh:deactivated`.

## 20. SHACL-JS custom targets over the injected port (round 255)

`sh:JSTarget` and `sh:JSTargetType` are read as SHACL-JS §10 custom targets over the same host
`JsPort` §19 introduced. The port now carries a purpose: a constraint call and a target call share
one function signature, and the answer is checked against the purpose so a node list cannot be read
as a constraint result or a boolean as a target.

- **Declaration.** A `sh:target` node typed `sh:JSTarget` runs its own executable (SHACL-JS §10.1);
  a node that is an instance of a class typed `sh:JSTargetType` runs that class's executable
  (§10.2), and a subclass inherits through `rdfs:subClassOf` the way a SPARQL target type does.
  The executable syntax is §19's: exactly one non-empty `xsd:string` `sh:jsFunctionName` (a missing,
  repeated or non-string name is a named problem), at least one `sh:jsLibrary` whose closure is
  flattened dependency-first with each URL once, each URL an `xsd:anyURI` or `xsd:string` literal,
  and a dependency cycle a named problem. Target-type parameters are `sh:parameter` nodes with an
  IRI `sh:path` naming a valid variable and an optional `sh:optional true`; the instance's values on
  the parameter path are bound by local name. A missing required parameter leaves the target
  contributing no focus nodes — the SHACL-AF §3.2 rule, not a failure — while a repeated parameter
  value, a malformed declaration or a malformed type is a named problem that becomes a failure. A JS
  target may bind a blank node parameter: a SPARQL target refuses one because a blank node cannot be
  a variable binding, while a JavaScript argument can be any term.
- **Evaluation.** The call carries `purpose: 'target'`, the function name, the flattened libraries,
  the bound parameters (sorted by name, only those present) and `data`, the data graph quads — the
  note's `$data`, which a target needs because it selects from the graph rather than from one focus
  node. It returns `nodes`, a list of RDF terms; one call selects all focus nodes for one target.
  A missing port, a refusal, an exception, a returned non-list result (a boolean, string, object,
  array or `other`) and a malformed declaration are failures in `ValidationReport.failures` with
  `conforms false`: a target that could not run never reads as an empty focus set. A constraint call
  that returns a node list is refused with its own named failure, so the two purposes cannot be
  confused in either direction.
- **Focus nodes.** Returned terms join the shape's other target selectors, deduplicated and sorted
  by term key, so a target that returns the same node twice does not double-report it and the focus
  order does not depend on the script. The kernel does not silently filter the returned terms by
  node kind: the port is the host's code and a literal it returns is a reported focus node rather
  than a dropped one (pySHACL filters to `URIRef`; that is a host choice, not a kernel rule).
- **Reading.** A `sh:JSTarget` value is read as a target instead of reported under the unsupported
  type message; an untyped target, or one whose type is neither SPARQL-based nor JavaScript-based,
  keeps the `ignored` census entry `sh:target (custom target type … is not SPARQL-based or
  JavaScript-based) on <shape>`. `sh:JSTarget` and `sh:JSTargetType` do not add an unread family
  (`UNREAD_FAMILIES` stays empty); `sh:JSRule` was added in round 256 (§21), `sh:JSValidator`
  in round 257 (§22) and `sh:JSFunction` in round 258 (§23).
- **Tests.** `ontology-js.test.ts` grows 12 → 21: a `sh:JSTarget` returning a node, the `purpose` and
  `data` the port receives, a `sh:JSTargetType` parameter binding, a `subClassOf` target type, a
  skipped required parameter, an absent optional parameter and a blank node parameter, a repeated
  parameter, three malformed declarations, a missing port, a refusal, a boolean result and a
  constraint call returning a node list. `ontology-shapes-reader.test.ts` grows 112 → 114: the
  `INTERPRETED` lock table gains a `sh:JSTarget` entry and a target-type census case proves the
  parameter nodes do not become property shapes. `ontology-sparql.test.ts` keeps 57 with the
  unsupported-type message updated; `validation.test.ts` grows 27 → 28 (a portal validation with a
  `sh:JSTarget` and no port reports the named failure). The five W3C suite readings are unchanged
  (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49): no W3C suite
  carries a `sh:JSTarget` case, so the evidence is the spec clauses, the pySHACL 0.40.2 source
  (`pyshacl/extras/js/target.py`, `shape.py`, `target.py`) and the unit suite.

## 21. SHACL-JS JavaScript rules over the injected port (round 256)

`sh:JSRule` (SHACL-JS §9) is the third executable family the host `JsPort` serves, after the §6
constraint and the §10 target. A rule names a function and a library closure in the same executable
grammar as the other two, runs once per focus node with the focus node as the function's only
argument, and infers the triples the function returns.

- **Declaration.** A rule node typed `sh:JSRule` is read with the shared executable reader: exactly
  one non-empty `xsd:string` `sh:jsFunctionName`, at least one `sh:jsLibrary`, the dependency-first
  deduplicated URL closure and a cycle refused as a named problem, with the messages naming `the
  JavaScript rule` / `sh:JSRule`. A rule node typed `sh:JSRule` beside `sh:SPARQLRule` or
  `sh:TripleRule` is refused with `the rule has more than one rule type` (pySHACL raises for the same
  conflict) instead of one type winning by check order. A `sh:JSRule` node is a rule, never a shape,
  and a global one (typed `sh:JSRule` with no `sh:rule` link) is read into `ShapesGraph.rules` the
  way a global `sh:SPARQLRule`/`sh:TripleRule` is.
- **Evaluation.** For each focus node the port is called with `purpose: 'rule'`, `functionName`,
  `libraries`, `bindings: { this: focus }` (§9.2: the focus node is the function's first and only
  argument) and `data`, the snapshot of the `sh:order` group being evaluated — the same snapshot a
  SPARQL rule of the same order sees. A global JavaScript rule runs once with `bindings: {}`, the
  JavaScript counterpart of the unbound `$this` a global SPARQL rule receives. The host maps both
  §9.2 member shapes — a three-element array `[s, p, o]` and an object `{subject, predicate,
  object}` — into the closed `triples` result; the kernel schedules the rule through the existing
  layer, `sh:order`, `sh:runOnce`, `sh:condition`, rule-set and fixpoint machinery, so a rule that
  returns a triple it already derived converges on the next pass.
- **Results.** Each member becomes one quad `(subject, predicate, object)`, deduplicated against
  the evaluation graph and the other applications of the order group as any inferred triple is;
  `RuleTraceEntry.kind` is `js` for such an application. An empty array infers nothing and fails
  nothing.
- **Failures.** A missing port is `sh:rule on <shape> was not executed: no JavaScript port is
  bound`; a refusal is `sh:rule on <shape> was refused (<code>): <detail>`; a result that is not
  `triples` is `sh:rule on <shape> returned a <kind> JavaScript result rather than a triple list` —
  §9 states the array case and is silent on the others, and the engine chooses the strict reading
  used for every executable: a rule that ran and produced the wrong thing is named rather than
  silently read as deriving nothing. A returned member whose subject is neither an IRI nor a blank
  node, or whose predicate is not an IRI, is named the same way and fails the whole application
  (no partial output, like a refused SPARQL rule). A constraint or target call that returns a
  `triples` result is refused by name as well.
- **Entailment.** `validateShapes` passes its `jsPort` into the rules execution, so a shape graph
  under `sh:entailment sh:Rules` runs its JavaScript rules before validation; a caller that binds
  no port (the conformance runner, the playground inference page) gets the named no-port failure
  for each such rule.
- **Tests.** `ontology-js.test.ts` grows 21 → 31: the returned triples and the exact request
  (`purpose: 'rule'`, `bindings: { this }`, `data`), the trace kind, the object member form, an
  empty array, a global rule, two malformed declarations, the rule-type conflict, a missing port,
  a refusal, a boolean result, a `nodes` result, an invalid subject and an invalid predicate (no
  partial output), a rule under `sh:entailment sh:Rules` with and without a port, and a triple list
  returned to a constraint call. `ontology-shapes-reader.test.ts` grows 114 → 115 (a `sh:JSRule` is
  read as a rule and not listed as a shape); `cortex-playground` `inference.test.ts` grows 10 → 11
  (a `sh:JSRule` reads with `kind: js` and reports the no-port failure). The five W3C suite readings
  are unchanged (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49):
  no W3C suite carries a `sh:JSRule` case, so the evidence is the §9 text, the pySHACL 0.40.2
  source (`pyshacl/extras/js/rules.py`, `rules/__init__.py`) and the unit suite.

## 22. SHACL-JS custom constraint components over the injected port (round 257)

`sh:JSValidator` (SHACL-JS §7) turns a `sh:ConstraintComponent`'s validator slot into a JavaScript
call over the same host `JsPort`. It is the fourth executable family the port serves, and the one
that feeds the §6.3 result tree through the custom-component machinery rather than the `sh:js`
constraint. It was the fourth of the five SHACL-JS mechanisms — §6 constraints, §7 components,
§9 rules and §10 targets — to land; §8 `sh:JSFunction` followed in round 258 (§23).

- **Declaration.** A component's `sh:validator`, `sh:nodeValidator` and `sh:propertyValidator` node
  is read by its declared class: a SPARQL validator keeps the existing `sh:ask` / `sh:select`
  reading, and a node that is a SHACL instance of `sh:JSValidator` is read with the shared
  JavaScript executable reader (exactly one non-empty `xsd:string` `sh:jsFunctionName`, at least
  one `sh:jsLibrary`, the dependency-first URL closure, cycles refused) with the messages naming
  `the JavaScript validator` / `sh:JSValidator`. A node typed with both a SPARQL validator class
  and `sh:JSValidator` stays SPARQL, so an existing graph's reading is never re-routed. A node that
  is neither keeps the existing `the validator is not a SPARQL ASK/SELECT validator` problem. One
  component may declare a SPARQL validator in one slot and a JavaScript validator in another, as
  §7.2 allows; each shape picks its slot by §6.2.3 as before, so the two engines serve different
  shapes of the same component (pySHACL raises on a mix; that is an implementation limit, not a
  spec rule). A `sh:JSValidator` node is never a shape and adds no `ignored` entry.
- **Evaluation.** The chosen validator runs with `purpose: 'constraint'` and the component's
  parameter bindings by local name. Two mappings, both from §7.3: for a property shape whose
  chosen validator is the component's `sh:propertyValidator`, the call is made once per focus node
  with `{ this, path, ...parameters }`, where `path` is the shape's `sh:path` term — the test for
  that mode is the exact §7.3 condition, recorded on the constraint as `customPath` when the
  property validator is selected; otherwise the call is made once per value node with
  `{ this, value, ...parameters }`. A node shape's single value node is the focus node itself, as
  everywhere in SHACL. Component parameters are the existing custom-component ones: a missing
  required parameter leaves the component inapplicable, `sh:optional true` may be absent, and the
  reserved names (`this`, `value`, `path`, `PATH`, `shapesGraph`, `currentShape`) are refused as
  parameter names.
- **Results.** The answer is mapped by the same §6.3 function the `sh:js` constraint uses: an array
  contributes each member recursively, `false` and a string report on the call's value node, an
  object reports the value it names and overrides the result path only on a node shape and only
  with an IRI, `true` and `other` report nothing. Each result cites the component IRI as
  `sh:sourceConstraintComponent` and the shape as `sh:sourceShape`. Under the §7.3 path mapping
  there is no value node: results carry no `sh:value` unless the returned object names one, and
  `sh:resultPath` is the shape's path (pySHACL substitutes the focus node for the value and adds
  `path` to value-mode property-shape calls; the kernel follows the note's mapping literally).
- **Messages.** A returned message (string result or object `message`) wins; otherwise the
  validator's `sh:message` is a template whose `{$name}` / `{?name}` placeholders are filled from
  the call's bindings — the §7.1 example `Value has more than {$maxLength} characters` — and a
  missing or non-literal validator message falls back to the shape's `sh:message`.
- **Failures.** A missing port is `sh:custom constraint <component> on <shape> was not evaluated:
  no JavaScript port is bound`; a refusal is `… was refused (<code>): <detail>`; a node list or
  triple list returned to a validator call is `… returned a node list|triple list for a constraint
  call`; a malformed declaration keeps the existing `sh:custom constraint <component> on <shape>:
  <problem>` form (`the JavaScript validator has no sh:jsFunctionName`, …). None of them can read
  as conformance.
- **Tests.** `ontology-js.test.ts` grows 31 → 40: its `scriptedPort` now matches a function's
  parameters to bindings by `$name` as §5 requires (previously positional), and the new
  `JavaScript constraint components (SHACL-JS §7)` group covers a node-shaped `sh:validator` with a
  parameter and a `{$maxLength}` template, a property shape's value-mode calls, a
  `sh:propertyValidator` path-mode call with the `sh:path` term bound and no value node, a
  `sh:nodeValidator` returning an object and a string in an array, the shape-message fallback and
  an object-message override, two malformed declarations, a missing port, a refusal, a node list
  and a triple list result, and one component serving a JavaScript `sh:validator` and a SPARQL
  `sh:propertyValidator` side by side. The five W3C suite readings are unchanged (core 98/98,
  core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49): no W3C suite carries a
  `sh:JSValidator` case, so the evidence is the §7 text, the pySHACL 0.40.2 source
  (`pyshacl/extras/js/constraint_component.py`, `constraints/constraint_component.py`) and the unit
  suite.

## 23. SHACL-JS JavaScript functions over the injected port (round 258)

`sh:JSFunction` (SHACL-JS §8) is the fifth and last executable family the host `JsPort` serves.
Unlike the constraint, target, rule and validator it is not invoked by the engine during
validation: it is a declaration of a function a host's SPARQL engine can call, so the kernel reads
the declaration, orders its parameters and exposes one call contract — `callJsFunction` — that
applies the §8.2 result conversion. With this the five SHACL-JS mechanisms (§6, §7, §8, §9, §10)
are all implemented, each over the same injected port.

- **Declaration.** Every SHACL instance of `sh:JSFunction` that is an IRI — including one that is
  an instance through `rdfs:subClassOf`, the same `classClosure` every other declaration uses —
  is read into `ShapesGraph.jsFunctions`, in IRI order; absent when the graph declares none. The
  executable half is shared with the other three executable families: exactly one non-empty
  `xsd:string` `sh:jsFunctionName`, at least one `sh:jsLibrary`, the dependency-first deduplicated
  URL closure and a cycle refused, with messages naming `the JavaScript function <iri>` /
  `sh:JSFunction`. §8.2 ("Each … `sh:JSFunction` … that is an IRI declares one function")
  excludes blank nodes: a blank node instance declares no function and is counted so the reader
  reports `sh:JSFunction (a blank node declares no function)` in `ignored` instead of dropping it
  silently. Parameters are read from `sh:parameter` exactly as a constraint component's are:
  each parameter node's single `sh:path` IRI names the `$binding` (`parameterName`, which refutes
  the reserved variables `this`, `value`, `path`, `PATH`, `shapesGraph`, `currentShape`), and
  `sh:optional true` marks a parameter that may be absent (SHACL-AF §5.2). Ordering follows
  SHACL-AF §5.2: when any parameter states `sh:order` the whole list sorts by ascending numeric
  `sh:order` with an unspecified value counted as 0, otherwise by ascending local name; a tie on
  `sh:order` breaks by local name, so the order is total and independent of graph order (pySHACL's
  `get_params_in_order` requires every parameter to carry `sh:order` before it sorts by it; the
  note says "if any", and the kernel follows the note). `sh:returnType` is read as a single IRI
  that guides the §8.2 cast of a Number. A malformed piece — no or repeated function name, no
  library, a cycle, a parameter that is not a node, a parameter without one IRI `sh:path`, a
  non-variable name, two parameters with the same name, a non-numeric or repeated `sh:order`, more
  than one `sh:returnType` or a non-IRI one — becomes the first such reason in the function's
  `problem`; the function stays in the table with it, the way a malformed target or rule does.
- **Reading.** A `sh:parameter` declaration node carries `sh:path`, so an earlier reader that only
  excluded component parameter nodes could have read it as a property shape: on the §8.1 example
  the reader produced one stray property shape `_…` with `sh:DatatypeConstraintComponent`. Every
  `sh:parameter` node of a `sh:JSFunction` (IRI or blank node instance) is now removed from the
  shape roots, so the §8.1 example reads with `shapes: []` and `ignored: []`.
- **Evaluation.** `callJsFunction(functions, id, args, { jsPort, data })` is the contract a host
  binds its engine to. `args` are positional in the parameter order above; each supplied argument
  is bound by the parameter's local name (`{ number: 4 }` for §8.1's `square($number)`), `data` is
  bound to `$data`, and `$shapes` stays unbound — §8.2 states that `$data` is available and
  `$shapes` is not defined for a function. The call carries `purpose: 'function'`, the function
  name and the library closure. Fewer arguments than the mandatory parameters answers
  `{ ok: true, kind: 'none' }` without calling the port, which is SHACL-AF §5.2's "If a function
  gets invoked without all its mandatory parameters then it returns no result node"; more
  arguments than the declaration has is a named failure (a positional call cannot be a valid call
  to the function). An optional parameter that is not supplied is simply absent from the bindings.
- **Results.** The §8.2 conversion has six rules and `jsFunctionTerm` applies them in order: a
  String becomes an `xsd:string` literal; an Object representing an RDF node (`term`) is returned
  as it is; a Boolean becomes an `xsd:boolean` literal; a Number is cast to `sh:returnType` when
  that datatype's lexical space accepts the value's lexical form and otherwise to `xsd:decimal`;
  anything else — an object that is not a node, an array, a node list, a triple list — returns no
  result. A non-finite Number is spelled the XSD way (`INF`, `-INF`, `NaN`), which `xsd:float` and
  `xsd:double` accept and the other numeric datatypes reject, so such a value with no
  `float`/`double` return type falls to `xsd:decimal`, is not well-formed there, and returns no
  result. "Can be converted to a well-formed literal" is judged by the same `wellFormed` that
  `sh:datatype` uses (`DATATYPE_LEXICAL` and `DATATYPE_BOUNDS`), so `300` with `sh:returnType
  xsd:byte` falls to `xsd:decimal` and `4` with `xsd:integer` stays `"4"^^xsd:integer`; a
  `sh:returnType` outside the XSD numeric family (`xsd:string`, `ex:Widget`) never casts a Number
  and falls to `xsd:decimal` too. pySHACL (`build_results_as_shacl_function`) builds
  `Literal(str(res), datatype=return_type, normalize=False)` for an int/float without checking the
  lexical form; the kernel follows the note's "well-formed" condition instead, a deliberate
  divergence recorded here rather than an accident.
- **Failures.** An undeclared IRI is `the JavaScript function <id> is not declared in the shapes
  graph`; a declaration with a `problem` is **not called with that problem** (`the JavaScript
  function <id> was not called: <problem>`); too many arguments is `was called with <n> arguments
  but declares <m>`; a missing port is `was not called: no JavaScript port is bound`; a refusal is
  `was refused (<code>): <detail>`. All five are `{ ok: false, detail }` rather than silent
  `none`, because SHACL-JS §8.2 reserves "return no result" for the conversion, not for a call
  that could not run. The mirror of the port's `function` purpose holds on the other side too: a
  `term` or `number` result handed to a constraint call is a named failure (`returned a node|a
  number for a constraint call`), beside the existing node-list and triple-list refusals.
- **Host integration.** The layer embeds no SPARQL engine and no JavaScript runtime, so nothing
  here registers a function: `readShapesGraph` yields `jsFunctions`, `callJsFunction` answers
  `ex:square(4)` for the host's function registry (pySHACL registers the function IRI into
  Oxigraph as a custom function whose body builds the same `SHACLJSContext` with
  `shapes_graph=None`), and the host's `JsPort` for `purpose: 'function'` maps a JavaScript
  `number` to `{ kind: 'number', value }` and an RDF node object to `{ kind: 'term', term }`.
  `QueryPort` is unchanged: a host that wants `ex:square` inside SPARQL `BIND` calls
  `callJsFunction` from its own registry, the same split `validateShapes` and `executeRules` use
  for constraints and rules.
- **Tests.** `ontology-js.test.ts` grows 40 → 53 (thirteen cases in a `JavaScript functions
  (SHACL-JS §8)` group): the §8.1 declaration read with no shapes and no ignored entry, parameter
  ordering by name and by `sh:order` with a zero default, two declarations in IRI order with both
  parameter lists kept out of the shapes, a real `new Function` body for `square($number)` and its
  exact request (`purpose: 'function'`, `bindings: { number }`, `data`), the `xsd:decimal`
  fallback for a value or return type the cast does not accept (`4.5`, no return type, `xsd:string`,
  `ex:Widget`, `300` into `xsd:byte`), `INF` and `NaN` accepted only by float and double, String
  and Boolean and RDF-node results, no result for an array, a non-node object and `null`, a
  missing mandatory parameter answering `none` without a call and an extra argument answering a
  failure, an undeclared function, a missing port and a refusal, ten malformed declarations, a
  blank node instance reported in `ignored`, and the two new cross-purpose refusals for a
  constraint call. The five W3C suite readings are unchanged (core 98/98, core12 173/173, sparql
  23/23 full 22, nodeexpr 284/284, rules 49/49): no W3C suite carries a `sh:JSFunction` case, so
  the evidence is the §8 text, SHACL-AF §5.2/§5.3, the pySHACL 0.40.2 source
  (`pyshacl/extras/js/function.py`, `shacl_function.py`, `js_executable.py`, `context.py`) and the
  unit suite.

## 24. SHACL-AF SPARQL-based functions over the injected query port (round 259)

`sh:SPARQLFunction` (SHACL-AF §5.4) is the SPARQL counterpart of the §8 JavaScript function and the
second function declaration the reader exposes. Like its JavaScript sibling it is not run by the
validator: the kernel reads the declaration and offers one call contract, `callSparqlFunction`,
that evaluates the declared query through the host's `QueryPort` with the arguments pre-bound.

- **Declaration.** Every IRI SHACL instance of `sh:SPARQLFunction` (through `classClosure`, so a
  subclass counts) is read into `ShapesGraph.sparqlFunctions` in IRI order, absent when the graph
  declares none. §5.4 restricts the class to IRIs ("SHACL instances of `sh:SPARQLFunction` that are
  IRIs in a shapes graph are called SPARQL-based functions"), so a blank node instance declares no
  function and is reported as `sh:SPARQLFunction (a blank node declares no function)` in `ignored`;
  its `sh:parameter` nodes — like an IRI declaration's — are removed from the shape roots, because
  they carry `sh:path` and would otherwise be read as property shapes. The declaration carries
  exactly one of `sh:ask` or `sh:select` (zero or more than one is a named problem), the value is a
  string literal, and the query text gets the `sh:prefixes` / `sh:declare` prefix lines prepended
  through the same `prefixDeclarations` path every SHACL query uses. The query is checked by the
  same `sparqlProblem` gate as `sh:sparql` (no `MINUS`, `SERVICE`, `VALUES`, `$shapesGraph` or
  `$currentShape`), and a `SELECT *` projection — which §5.4 forbids ("SELECT queries return
  exactly one result variable and do not use the `SELECT *` syntax") — is a fourth check
  (`the sh:select of the SPARQL function <iri> uses SELECT *`). Parameters use the SHACL-AF §5.2
  rule the JavaScript function uses: ascending `sh:order` with a 0 default when any parameter
  states one, otherwise ascending local name, ties broken by local name; `sh:optional true` may be
  absent; a repeated name, a missing path, a non-variable path and a bad `sh:order` are named
  problems. `sh:returnType` is read as at most one IRI; §5.3 makes it documentation for this
  language ("may serve for documentation purposes only"), so it is recorded and never casts a
  result. A malformed piece becomes the function's first `problem` and the function stays in the
  table.
- **Evaluation.** `callSparqlFunction(functions, id, args, { queryPort, data })` is the contract a
  host binds. `args` are positional in the declaration's order and each argument is pre-bound by
  the parameter's local name — §5.4: "the value for the parameter declared as `ex:op1` is
  pre-bound to the SPARQL variable `$op1`, etc." — so the port receives `{ query, data, bindings }`
  with bindings without the sigil. Fewer arguments than the mandatory parameters answers
  `{ ok: true, kind: 'none' }` without calling the engine, SHACL-AF §5.2's "returns no result
  node"; more arguments than the declaration has is a named failure, because a positional call
  cannot be a valid call to the function.
- **Results.** An ASK declaration answers the boolean of the answer as an `xsd:boolean` literal
  (`§5.4`: "For ASK queries, the function's return value is the result of the ASK query execution,
  i.e. `true` or `false`"). A SELECT declaration answers the binding of its single result variable
  in the first solution row (`§5.4`: "the binding of the (single) result variable of the first
  solution in the result set. Since all other bindings will be ignored, such SELECT queries should
  only return at most one solution"). The literal is returned as the engine bound it: the kernel
  does not re-cast it to `sh:returnType`, which §5.3 makes documentation for a SPARQL function.
- **Failures.** Six named details: an undeclared IRI (`the SPARQL function <id> is not declared in
  the shapes graph`), a declaration with a `problem` (`was not called: <problem>`), too many
  arguments (`was called with <n> arguments but declares <m>`), no port (`was not called: no SPARQL
  query port is bound`), a refusal (`was refused (<code>): <detail>`) and a wrong-shaped answer —
  an ASK declaration answered by SELECT or the reverse, a SELECT answer with zero or several
  result variables, and a result variable the first solution leaves unbound (`did not bind its
  result variable <name>`, which §5.4 calls "a SPARQL error" rather than a no-result). None of the
  six reads as `none`, which §5.2 reserves for a call that omits a mandatory parameter.
- **Host integration.** No SPARQL engine lives in the core, so nothing registers a function: the
  host installs `ex:multiply` in its own engine (pySHACL registers the function IRI in Oxigraph as
  a custom function that evaluates the same `sh:select`), and can evaluate a declared function
  through `callSparqlFunction` with its `QueryPort`. `QueryPort` is unchanged — pre-binding is the
  `bindings` field `sh:sparql` constraints already use. Node-expression function expressions
  (§6.4) called only the built-in function library until round 260; a `sh:SPARQLFunction` or
  `sh:JSFunction` is not itself a node expression function, but a §6.4 call to a declared one is
  now evaluated through the same two contracts (§25).
- **Tests.** `ontology-sparql-declarations.test.ts` is new with eleven cases: the §5.1 declaration
  read with no shapes and no ignored entry, parameter ordering by name and by `sh:order` with a
  zero default, prefix lines prepended to the query, two declarations in IRI order with both
  parameter lists kept out of the shapes, an ASK function's boolean literal and the exact request
  (`bindings: { op1 }`), a SELECT function answering the first solution, a missing mandatory
  parameter answering `none` without a call and an optional one bound only when supplied, an
  undeclared function, a missing port and a refusal, eleven malformed declarations (no query, both
  queries, two selects, a non-literal query, `SELECT *`, `SELECT DISTINCT *`, `MINUS`, two return
  types, a non-IRI return type, a repeated parameter name and a bad prefix declaration), wrong-kind
  answers, two result variables and an unbound or empty result, and a blank node declaration
  reported in `ignored`. The five W3C suite readings are unchanged (core 98/98, core12 173/173,
  sparql 23/23 full 22, nodeexpr 284/284, rules 49/49): no W3C suite carries a `sh:SPARQLFunction`
  case, so the evidence is the SHACL-AF §5.2–§5.4 text, the pySHACL 0.40.2 source
  (`pyshacl/extras/js/function.py`, `shacl_function.py`) and the unit suite.

## 25. SHACL-AF function expressions over the declared functions (round 260)

SHACL-AF §6.4 makes a blank node a function expression when it "does not fulfill any of the syntax
rules of the other node expression types" and consists of exactly one triple `T` whose object is a
well-formed SHACL list of well-formed node expressions and whose predicate is the IRI of a declared
SHACL function. That call is now read and evaluated, against the same `sh:SPARQLFunction` and
`sh:JSFunction` declarations §23 and §24 read. The syntax is the SHACL-AF 1.0 one: the SHACL 1.2
Node Expressions draft spells the same idea in the `shnex:` library and adds a single-argument
shorthand, which this reader does not accept, because §6.4's own rule names a list-valued triple —
`[ ex:f 4 ]` is reported as an ill-formed argument list rather than guessed at.

- **Reading.** `readNodeExpression` takes a fourth argument, the set of SHACL function IRIs the
  shapes graph declares (`declaredFunctionIds(sparqlFunctions, jsFunctions)`), and reaches it from
  every place a node expression can appear: shape constraints (`sh:expression`,
  `sh:values`, `sh:nodeByExpression`, a rule's `sh:subject`/`sh:predicate`/`sh:object`), global
  rules, and the standalone entry point. A single-predicate blank node whose predicate is in that
  set parses its object as a SHACL list; a non-list, a literal and a node with `rdf:first` but no
  `rdf:rest` are all reported as `the arguments of the function call <iri> are not a well-formed
  SHACL list` and no function is called. A predicate that is not a declared function keeps the
  existing `blocked` wording (`the node expression function <iri> is not implemented`): an unknown
  IRI is not a new error class.
- **Evaluation.** Every argument is evaluated first. A failed or blocked argument is returned
  unchanged, so the failure surfaces where it was raised. An argument that yields no node
  occupies its position as `undefined` rather than being dropped — the position of the remaining
  arguments is what the call contract reads, and dropping an empty optional in the middle would
  shift the parameters after it. The evaluator then takes the Cartesian product of the argument
  node sets and calls the function once per combination (SHACL-AF §6.4: "the function is called
  for each combination of argument nodes"), collects the result nodes and de-duplicates them by
  `termKey` in first-seen order.
- **The call contract.** `callFunctionExpression(context, functionIri, args)` finds the IRI in
  `Context.sparqlFunctions` / `Context.jsFunctions`. Declared as both is a named failure — `the
  function <iri> is declared both as a SPARQL function and as a JavaScript function` — because the
  two declarations would carry different queries; declared as neither is `the SHACL function <iri>
  is not declared in the shapes graph`. Otherwise the call is forwarded verbatim to
  `callSparqlFunction` or `callJsFunction` with the context's `QueryPort` / `JsPort` and the
  indexed data quads, so a §6.4 call and a direct host call are the same evaluation.
- **Missing and optional arguments.** Both contracts take `readonly (Term | undefined)[]` now. A
  parameter is missing when its position is `undefined` or absent; if it is not `sh:optional true`
  the call answers `{ ok: true, kind: 'none' }` without reaching the port — SHACL-AF §5.2's "returns
  no result node" — and an optional parameter in that position is simply left out of the
  `bindings`. This is positional rather than counted from the end, so it also repairs the earlier
  check `args.length < mandatory`, which let a call with an optional parameter first and its
  mandatory neighbour absent through to the port.
- **Wiring.** `validateShapes` and both `executeRules` paths (`sh:values` derivation and every
  rule iteration) build a context carrying the shapes graph's function declarations; the rules
  path now passes `options.jsPort` (it previously passed `undefined`), so a `sh:JSFunction` call
  from a rule's function expression reaches the host's port. `evaluateStandaloneNodeExpression`
  accepts `jsPort` on its request for the same reason. A host that binds no `callFunction` on
  `NodeExprHost` still fails by name (`the function expression <iri> was not evaluated: the host
  binds no SHACL function`) rather than silently answering nothing.
- **Limits.** The SHACL 1.2 single-argument shorthand (`[ ex:f 4 ]`) is still refused; the SHACL
  playground binds no port, so a playground expression that calls a SPARQL or JS function reports
  the no-port failure; `cortex-io` is unchanged. The SHACL-AF 1.0 spelling of the other node
  expression forms is no longer a limit: round 261 reads it (§26).
- **Tests.** `ontology-function-expressions.test.ts` is new with twenty cases: a two-argument
  `shnex:pathValues` call into `sh:SPARQLFunction` with the exact port request, the read keeping
  the declaration on the graph and out of `shapes`/`ignored`, a zero-argument ASK (`rdf:nil`
  object) and constant arguments, three malformed argument lists (an IRI, a literal, a `rdf:first`
  without `rdf:rest`), an undeclared predicate staying `blocked`, a declaration with a `problem`, a
  port-less SPARQL call and a port-less JS call, a `sh:JSFunction` call with the exact JS request
  (`purpose: 'function'`, `library`, `bindings`, empty `data`), a 2×2 argument product making four
  calls and yielding three distinct nodes, a mandatory argument with no nodes answering with no
  call, an optional empty argument in the middle of a call leaving the positions after it intact, a
  failed argument and a blocked argument travelling up with no call, three arguments for a
  two-parameter declaration, a double declaration naming the ambiguity, `sh:values` +
  `sh:minInclusive` validation through a function call, a `sh:expression` with a `sh:ask` function,
  a `sh:TripleRule` object calling a function (one call per fixpoint pass), the positional
  missing-argument reading for both contracts, a hand-built AST with no `callFunction` host, and a
  hand-built shapes graph with no declaration table. Coverage of the two changed files is
  `node-expr.ts` 99.19 / 97.29 / 100 / 99.56 and `shapes.ts` 99.05 / 96.95 / 98.47 / 99.86
  (statements / branches / functions / lines), and the five W3C suite readings are unchanged
  (core 98/98, core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49): no W3C suite
  carries a §6.4 call to a declared `sh:SPARQLFunction` or `sh:JSFunction`, so the evidence is the
  SHACL-AF §6.4 text, the pySHACL 0.40.2 source (`nodes_from_node_expression`,
  `pyshacl/extras/js/function.py`) and the unit suite.

## 26. SHACL-AF 1.0 legacy node expressions and a reading-cycle guard (round 261)

The SHACL-AF 1.0 Working Group Note wrote the seven node expression types in the `sh:` namespace
(`sh:this`, `sh:path`, `sh:filterShape` with `sh:nodes`, `sh:intersection`, `sh:union`); the SHACL
1.2 Node Expressions draft rewrote them as the `shnex:` library §12 already reads. Round 261 reads
the 1.0 spelling as well, so a shapes graph written by a 1.0 engine — pySHACL and TopBraid both
speak it — evaluates here too. The two vocabularies live in different namespaces, so a blank node
reaches the legacy rules only when no 1.2 keyword claimed it; when both spellings appear on one
blank node, the 1.2 branch reports the `sh:` predicate as an extra property.

- **Reading.** The legacy syntax is enforced as strictly as the 1.2 syntax: `allow` refuses extra
  and repeated predicates (`a path expression states <iri>`, `an intersection expression states
  <iri>`), and each form reports its own problem — `sh:union is not a well-formed SHACL list`,
  `a union expression needs at least two members` (§6.6/§6.7 say "at least two members"; pySHACL
  accepts a one-member list), `sh:path is not a well-formed SHACL property path`,
  `a filter shape expression needs sh:filterShape and sh:nodes`, `sh:filterShape is not a shape`.
- **No new AST kind.** Every legacy form reads to the expression that already means it:
  - `sh:this` is the focus node expression (§6.1), the same `var "focusNode"` node
    `shnex:var "focusNode"` reads to, and it is excluded from the constant terms (§6.2 excludes it
    by name: every other IRI and literal is still a constant).
  - `[ sh:path P ]` is a `pathValues` over the property path `P` from the focus node, with the
    `sh:values` derived values of that path included, exactly as the 1.2 spelling reads.
  - `[ sh:path P ; sh:nodes N ]` is the values of `P` from **every** node `N` produces (§6.5:
    "all nodes produced by N"): `distinct(flatMap(pathValues(P), N))`. The 1.2 `shnex:focusNode`
    parameter takes one node, so the multi-start reading is a flat map over the start nodes,
    de-duplicated because the result is a set. pySHACL 0.40.2 ignores `sh:nodes` here
    (`nodes_from_node_expression` starts only from the focus node; a fixture with two `sh:children`
    labels answers `[]`), so this reading is more faithful to the note than its reference code.
  - `[ sh:filterShape S ; sh:nodes N ]` reads as the `filterShape` of §12 (with `readShapeReference`
    on `S`). pySHACL 0.40.2 reaches its filter-shape branch only with `# pragma: no cover` and
    raises `AttributeError: 'RdfLibDataGraph' object has no attribute 'sparql_mode'`.
  - `[ sh:intersection ( … ) ]` reads as `intersection`; `[ sh:union ( … ) ]` reads as
    `distinct(concat(…))`, because §6.7 produces the set of nodes in any result set while the 1.2
    `shnex:concat` keeps order and repeats.
- **Reading-cycle guard.** SHACL-AF §6 forbids a node expression from containing itself as a nested
  expression, and the reader had no guard: `_:e shnex:limit 1 ; shnex:nodes _:e` overflowed the
  call stack (`RangeError: Maximum call stack size exceeded`) instead of failing as a value.
  `ReadContext.visiting` now holds the blank nodes on the current reading path; a nested reference
  to one is the problem `the node expression <termKey> is recursive`. A sibling that reuses the
  same subexpression is a DAG, not a cycle, and still reads.
- **Wiring.** None: the change is inside `node-expr.ts`. `readNodeExpression` keeps its signature,
  and every existing caller — the shape walk, rules, the standalone entry point — reaches the
  legacy forms without changes. A legacy `sh:path` blank node is also read by the shapes walk as
  an implicit property shape (any blank node with `sh:path` is one); it carries no constraint and no
  target, so it imposes nothing.
- **Tests.** `ontology-node-expr-legacy.test.ts` is new with eleven cases: `sh:this` against the
  constant terms (including the no-focus failure), a legacy path with sequence and inverse paths,
  `sh:nodes` over two start nodes with a shared label answered once, a filter-shape expression
  through the shape graph, intersection and a union with set semantics (and `sh:this` as a union
  member), the two vocabularies nested in each other, every named problem above (single-member
  lists, a non-list, a literal path, an unknown path form, an extra predicate on path, filter shape
  and union, a missing `sh:nodes`, a literal `filterShape`, both forms on one node, a repeated
  `sh:union`), the cycle guard on both spellings plus a shared sibling that must still read,
  `sh:expression` with `[ sh:path ex:flag ]` as a validation constraint (false and missing fail,
  true passes), the SHACL-AF §6.4 example as a `sh:TripleRule` object over a `sh:SPARQLFunction`
  with two legacy path arguments (one call per fixpoint pass), and the implicit property shape a
  legacy expression leaves behind. Coverage: `node-expr.ts` **99.23 / 97.42 / 100 / 99.58**
  (statements / branches / functions / lines, up from 99.19 / 97.29 / 100 / 99.56), `shapes.ts`
  unchanged at 99.05 / 96.95 / 98.47 / 99.86. The five W3C suite readings are unchanged (core 98/98,
  core12 173/173, sparql 23/23 full 22, nodeexpr 284/284, rules 49/49, blocked 0): no W3C suite
  carries a legacy-spelling node expression, so the evidence is the SHACL-AF §6 text, the pySHACL
  0.40.2 source and the runs recorded in cortex-docs, plus this unit suite.

## 27. A host runtime for SHACL-JS over a Node `vm` context (round 262)

Rounds 253–258 gave `cortex-core` the five SHACL-JS mechanisms — constraint, target, rule, function
and a §6.4 function expression — behind one contract, `JsPort` (`packages/cortex-core/src/ontology/
js-port.ts`). The kernel decides what a shapes graph says and never executes JavaScript; a host
binds a port or the shapes graph's `sh:js` is reported as not evaluated. Until this round the
portal bound no port, so a `sh:js` constraint reached `/api/validate` as
`no JavaScript port is bound`. Round 262 adds the Node edge's reference runtime,
`packages/cortex-playground/src/node/js-port.ts` (`createNodeJsPort`), and the wiring that lets
every portal entry point pass a `jsPort` through to the kernel.

- **Where the runtime lives, and where it does not.** The runtime is a Node module under the
  playground's `node` entry: `node:vm` is imported only there, the browser bundle imports nothing
  from it, and `cortex-core` stays runtime-free. A host that prefers its own sandbox — a worker
  thread, a separate process, a remote service — implements the same `JsPort` contract and passes
  `startPlaygroundServer({ jsPort })`; nothing else in the portal changes.
- **The sandbox.** Each call creates a fresh `vm` context holding only ECMAScript built-ins plus
  the SHACL-JS API (`TermFactory`, `$data`, `$shapes`, `SHACL`). There is no `process`, `require`,
  `fetch`, `Buffer` or `console`, and no state survives between calls because the context is never
  reused. A wall-clock budget (`timeoutMs`, `DEFAULT_JS_TIMEOUT_MS = 1000`) covers both loading
  the library closure and invoking the function; a script that spins is interrupted and answered
  with `code: 'exception'` and the detail `the script timed out after <n> ms`.
  `node:vm` is documented as not a security boundary against hostile code in the same process, so
  this port never takes script text from the uploaded shapes graph: every `sh:jsLibraryURL` must
  be registered by the host in the `libraries` record, and an unregistered URL — including a
  prototype key such as `toString` — is refused with `code: 'library'`. It never fetches a URL and
  never opens a file.
- **§3 terms.** Each term becomes a frozen plain object with the note's fields — `uri` for a named
  node, `id` for a blank node, `lex`/`language`/`datatype` for a literal (`language` is `''` when
  the literal carries no tag; `datatype` is a named-node object) — and the four predicates
  `isURI()`, `isBlankNode()`, `isLiteral()`, `equals(other)`. `equals` compares by the core term
  key, so a term built by `TermFactory` equals the same term that came out of `$data`.
  `Triple` carries `subject`/`predicate`/`object` and `equals`. A directional language tag
  (`rdf:dirLangString`) has no separate §3 field; its `language` is spelled the way RDF 1.2 spells
  it (`ar--ltr`) so the direction is not lost.
- **§3.3 `TermFactory`.** `namedNode(uri)`; `blankNode(id?)` where a missing id is minted as
  `jsc1`, `jsc2`, … per call; `literal(lex, languageOrDatatype?)` where the second argument is a
  non-empty language tag (datatype `rdf:langString`) or a named-node object (the datatype) and an
  absent one gives `xsd:string`. Every malformed call is an `exception` with a named message
  rather than a coerced term.
- **§3.2 `Graph.find(s, p, o)`.** Filters `request.data`; an absent argument or `null` is a
  wildcard, anything else that is not a term object throws `Graph.find needs a term object or null
as <role>`. The result is a synchronous iterator — `next()` gives a `Triple` or `null` once
  exhausted, and `next()` after `close()` throws `the iterator is closed`.
- **§4 `$shapes` and `SHACL.nodeConformsToShape`.** `$shapes` is `undefined`, as §4 requires of a
  JavaScript-based function (pySHACL leaves it bound). §3.4's global is present and throws
  `SHACL.nodeConformsToShape is not available through this port`: the contract carries no shapes
  graph and no callback into the kernel, and a silent `false` would be a wrong answer rather than
  a refusal.
- **Triple terms.** A triple term (RDF 1.2) has no SHACL-JS term object in §3. Bound to a
  function it is refused with `code: 'unsupported'` before the script runs; inside `$data` it
  surfaces as an `exception` (`a triple term has no SHACL-JS term object`) when a `find` result
  would need to present it. Nothing is invented to fill the gap.
- **Result mapping.** The port answers the closed `JsResult` tree the kernel already reads:
  a `constraint` answer maps `boolean`/`string`/`number`/term/`object`/`other` as §5 says; a
  `target` answer must be an array and becomes `nodes` (a non-array is a `boolean` answer, a bad
  member makes the whole answer `other`); a `rule` array becomes `triples`, each member a
  three-element array or a `{ subject, predicate, object }` record; a `function` answer keeps
  numbers, terms, booleans and arrays. Function parameters are read from the function's parameter
  list and bound by name (`$name` ↔ binding key `name`), an unbound parameter receives `undefined`,
  and a default value in the source does not shadow a missing binding.
- **Comparison with pySHACL 0.40.2.** Its `pyshacl/extras/js/` runs scripts on `pyduktape2`
  (Duktape) behind a JavaScript shim (`NamedNode`, `BlankNode`, `Literal`, `Triangle`,
  `TermFactory`, `Graph`, `Iterator`). `sh:jsLibraryURL` is fetched through `urllib` when it is
  `http(s)` and opened from disk otherwise; there is no timeout and no sandbox; `$shapes` is not
  set to `undefined`; `SHACL.nodeConformsToShape` is absent from the shim. And when `pyduktape2` is
  not installed, `validate(..., js=True)` prints `Extra "js" is not satisfied because requirement
pyduktape2 is not installed` to stderr and answers `Conforms: True` — a declared check that did
  not run reads as conformity. Cortex answers the opposite way: a missing port, an unregistered
  library, an undefined function, a non-identifier name, a malformed binding or a script that
  throws is a named failure on the result, never a pass.
- **Wiring.** `validation.ts` (`validationOf`, `readValidation`, `validationReportOf`,
  `readValidationReport`, `validationBatchOf`, `readValidationBatch` and the batch runner) and
  `inference.ts` (`inferenceOf`, `readInference`) take an optional `jsPort` and forward it to
  `validateShapes` / `executeRules`; `validationBatchOf`/`readValidationBatch` keep their fifth
  positional `onProgress` by placing `jsPort` before it. `PlaygroundServerOptions` gains
  `jsPort?: JsPort`, threaded through all thirteen handlers that reach the kernel.
  `node/index.ts` exports `createNodeJsPort`, `NodeJsPortOptions` and `DEFAULT_JS_TIMEOUT_MS`.
  With no port bound the portal's behaviour is unchanged: every `sh:js` reports
  `… was not evaluated: no JavaScript port is bound`.
- **Tests.** `node-js-port.test.ts` is new with twenty-one cases in five groups: the §3 API
  (three term kinds, `TermFactory` defaults and cross-object `equals`, seven malformed factory
  calls, `$data.find` filtering and exhaustion, the closed iterator, a non-term filter and a triple
  term inside `$data`); the five purposes and their result trees (including a bad rule member and a
  non-array target); refusals and the sandbox boundary (an unregistered URL and `toString`, a
  non-identifier, an undefined and a non-function name, a triple-term binding, a throwing library,
  a 25 ms timeout, `nodeConformsToShape`, absent `process`/`require`/`console`, a counter that
  resets between calls, an empty parameter list and an arrow function); the portal readings over an
  injected port (`readValidation` with no port reports the failure and no result, with the port it
  reports `conforms: false` and the exact violation `{ focus, path, value, component:
'sh:JSConstraintComponent', severity: 'Violation', sourceShape, message }`, an adult passes, the
  batch reading conforms zero files; a `sh:rule` on a JavaScript rule infers `ex:area "56"` and
  names the rule); and the server over a bound port (`/api/validate` with and without `jsPort`).
  Playground **1,133 tests in 87 files** (1,112 → +21). Coverage: `js-port.ts`
  **98.85 / 97.95 / 97.36 / 100**, `validation.ts` **99.46 / 97.89 / 100 / 100**,
  `inference.ts` **100 / 97.56 / 100 / 100**, `server.ts` **99.63 / 98.81 / 98.92 / 99.84**,
  playground aggregate **99.79 / 99.48 / 99.55 / 99.87**. `guard:entry` holds: the portable root
  is 67 files / **934,945 B** (≤ 941,056 B; `node:vm` is reachable only from the control entry,
  77 files), `guard:bundle` every subpath `+0`, `export-census --check` passes after the baseline
  note was extended (export census 3,942 / 2,360 / 1,582 in 36 groups; the three new names are
  recorded orphans).

## 28. The shapes graph and `SHACL.nodeConformsToShape` at validation time (round 263)

Round 262 bound `$shapes` to `undefined` "as §4 requires of a JavaScript-based function" — a
misreading: §4 is about the RDF vocabulary; it is §8.2 that makes `$shapes` undefined, and only
during a JavaScript-based function. §3.3.2 says that during a validation process `$shapes` points
at the Graph object of the shapes graph, and §3.4 says a processor must provide
`SHACL.nodeConformsToShape(node, shape)`, returning `true` iff `node` conforms to `shape`, because
constraint components such as `sh:NotConstraintComponent` need to spawn a nested validation. Round
263 supplies both, without `cortex-core` executing JavaScript or knowing what a runtime does with
the terms.

- **The contract (`packages/cortex-core/src/ontology/js-port.ts`).** `JsRequest` gains two optional
  fields: `shapes?: readonly Quad[]` — the shapes graph the validation is reading, present for a
  `constraint`, `target` or `rule` call when the caller handed the shapes quads to the kernel, and
  never for a `function` call (§8.2); and `conformsToShape?: (node: Term, shape: Term) => boolean`
  — the §3.4 entry point, present on every call a validation makes: `sh:js` constraints, custom
  `sh:JSValidator` calls, `sh:JSTarget`/`sh:JSTargetType` targets, `sh:JSRule` rules, and a
  `sh:JSFunction` invoked from a node expression during a validation. A standalone `callJsFunction`
  has no validation behind it, so it carries neither unless the caller passes `conformsToShape`;
  `JsFunctionCallOptions` accepts one for exactly that.
- **Where the shapes quads come from.** `validateShapes` and `executeRules` take a new
  `shapesQuads?: readonly Quad[]` option. A `ShapesGraph` value carries the compiled shapes, not
  the triples they were read from, so the caller that read the graph — the portal, the conformance
  driver, a host — hands the quads to the same call; `evaluateStandaloneNodeExpression` passes its
  `request.shapes` straight through. Without the option the request has no `shapes` field and a
  host binds no `$shapes`; `SHACL.nodeConformsToShape` still works, because the compiled shapes are
  in the context either way.
- **The entry point (`conformanceOf` in `shapes.ts`).** The callback turns the `shape` term into its
  key, looks the shape up, and runs a nested validation of `node` against it over the same shapes
  and data graphs, answering `true` when the nested report has no results. A shape the graph does
  not contain throws `SHACL.nodeConformsToShape: <termKey> is not a shape in this shapes graph`:
  "not a shape" and "violates it" are different answers and `false` would invent a violation.
  Nesting is counted on the context (`conformance: { depth }`, one object per validation run, shared
  by every context view `nodeExprHost` spreads); past `MAX_CONFORMS_TO_SHAPE_DEPTH = 32` the
  callback throws `SHACL.nodeConformsToShape was nested more than 32 deep`, so a shape whose
  `sh:js` constraint validates the same pair again is a named refusal rather than a stack overflow.
  Failures the nested validation records join the outer report through the shared failures list: a
  check that could not run stays visible after the boolean answer.
- **The sandbox (`packages/cortex-playground/src/node/js-port.ts`).** `$shapes` is
  `graphOf(request.shapes)` for a validation-time call that carries the quads, `undefined` for
  `purpose: 'function'` (§8.2) and for a request whose shapes the caller did not supply. `SHACL`
  is built per request: `nodeConformsToShape(node, shape)` refuses when `request.conformsToShape` is
  absent — the same `not available through this port` sentence as round 262 — and otherwise
  requires both arguments to be §3 term objects (`needs a term object as its node` /
  `as its shape`) before answering through the callback. The host still never evaluates a shape;
  the kernel does, outside the sandbox, and the throw from either refusal reaches the report as a
  named `exception` failure.
- **The portal.** `validation.ts` and `inference.ts` hand `shapesQuads` to all three kernel call
  sites (`validateShapes` in the single and batch runs, `executeRules` in the rules run), so an
  uploaded shapes graph is what a `sh:js` constraint or a `sh:JSRule` sees as `$shapes`, and the
  scope of a nested `nodeConformsToShape` is the uploaded shapes graph with the uploaded data.
- **Tests.** A new core file `ontology-js-shapes-binding.test.ts` (9 cases, real JavaScript over
  `new Function`) covers: `$shapes` bound only when `shapesQuads` is passed and the named
  `(exception)` refusal when a script reads it unbound; `$shapes` `undefined` for a `sh:JSFunction`
  with no `conformsToShape` on a standalone call; a nested validation answering per focus node
  (`alice` conforms, `bob` reports the exact `sh:JSConstraintComponent` result); a missing shape
  throwing its named sentence; a nested validation's `sh:sparql` failure joining the outer report;
  the 32-deep chain throwing after 33 port calls; and target, `sh:JSValidator` and `sh:JSRule`
  requests each carrying the shapes quads and the entry point. Three existing request assertions
  were updated to record `conformsToShape: expect.any(Function)` on validation-time calls. A new
  playground file `node-js-port-shapes.test.ts` (7 cases) covers the sandbox directly (`$shapes`
  for a constraint, `undefined` for a function, the missing-callback sentence, both argument
  refusals) and the portal readings over uploaded Turtle: the nested result per person, a
  conforming graph, the recursion refusal (`… was refused (exception): Error:
  SHACL.nodeConformsToShape was nested more than 32 deep`), and a `sh:JSRule` that reads
  `$shapes`. `cortex-core` **129 files / 3,089 cases** (3,080 → +9), `shapes.ts` coverage
  **99.05 / 96.93 / 98.48 / 99.86**; `cortex-playground` **88 files / 1,140 cases** (1,133 → +7),
  `js-port.ts` **98.9 / 98.08 / 97.43 / 100**, aggregate **99.79 / 99.48 / 99.55 / 99.87**.
- **Against pySHACL 0.40.2.** Its `pyduktape2` shim leaves `$shapes` bound for JavaScript-based
  functions (violating §8.2) and provides no `SHACL.nodeConformsToShape` at all (grep 0 hits), so a
  constraint that needs a nested validation cannot run. Cortex now satisfies §3.3.2, §3.4 and §8.2:
  `$shapes` is the shapes graph during validation, undefined for functions, and the §3.4 entry
  point works through a kernel callback whose shape lookup and nesting bound are the kernel's, not
  the sandbox's.
- **Round 264 — the CLI binds the runtime.** `tools/playground-server.mjs` creates the reference
  runtime at startup (`createNodeJsPort({ libraries })`) and registers script text only through
  repeatable `--js-library URL=PATH` flags (keyed by the exact `sh:jsLibraryURL` literal, read
  once from a UTF-8 file); an unregistered URL is refused with `no script is registered for <url>`
  and a malformed entry exits 2 with a named reason. The portal hence runs uploaded `sh:js`,
  `sh:JSTarget`, `sh:JSValidator` and `sh:JSRule` from the CLI instead of reporting `no JavaScript
  port is bound`; it never fetches a URL or opens an upload-named path, unlike pySHACL's loader.
