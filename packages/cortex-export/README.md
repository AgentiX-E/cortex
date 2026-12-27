# @agentix-e/cortex-export

Serialisers from Cortex values to exchange syntaxes, plus the content-negotiation table a server
reads before it renders anything.

Extraction turns bytes into spans and ontology values; this package turns those values back into
text another tool can read. It is the other half of `@agentix-e/cortex-ingestion`: every input is a
plain discriminated value and every renderer is a total function from values to strings — no clock,
no I/O, no model — so a caller can assert an exporter on its exact bytes and a negotiator without
starting a server.

## Install and use

```bash
pnpm add @agentix-e/cortex-export
```

```ts
import { exportKnowledge, exportMetadata, negotiate } from '@agentix-e/cortex-export';
import type { GraphInput } from '@agentix-e/cortex-export';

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

## Formats

Twenty-one formats are exported. Every row carries the media type, extension, accepted input kinds and
variants, and `exportMetadata()` returns the same table a host renders in an `OPTIONS` handler or a
CLI `--list`:

| Format | Media type | Extension | Input kind | Variants |
|---|---|---|---|---|
| `turtle` | `text/turtle` | `.ttl` | `graph` | `compact`, `full` |
| `ntriples` | `application/n-triples` | `.nt` | `graph` | `standard` |
| `nquads` | `application/n-quads` | `.nq` | `graph` | `standard` |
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

## Content negotiation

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

## Refusals

A renderer that cannot write the input throws `ExportError` with a closed `code`:

| Code | Trigger |
|---|---|
| `unsupported-format` | `exportKnowledge` was given a name outside the catalog |
| `unknown-variant` | the format has no such variant |
| `input-mismatch` | the format does not read the input's `kind` |
| `invalid-input` | a value the syntax cannot represent (a newline in an OBO tag, a path escaping an OKF bundle, a literal RDF/XML subject, …) |
| `unsupported-term` | a graph term the syntax cannot carry (an RDF-star triple term, a literal predicate) |

## What each writer covers

- **RDF 1.1** — Turtle (prefix compaction, `a` / numeric / boolean shorthand, predicate and object
  lists; `compact` writes used prefixes and a base, `full` writes full IRIs), N-Triples, N-Quads,
  TriG (default graph plus one block per named graph; a blank-node graph name is written `_:label`
  in N-Quads and `_:label { … }` in TriG), RDF/XML (striped node elements, generated namespace
  declarations, a raw carriage return written `&#13;`) and JSON-LD 1.1 expanded (`@id` / `@type` /
  `@value` / `@language` / `@graph`).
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
  expressive OWL-axiom level of OBO Graphs is not derived here.

## Interoperability evidence

`tools/__tests__/test_export_interop.py` checks the dist entry against independent parsers rather
than against this package's own tests: rdflib 7.6 parses the Turtle, N-Triples, RDF/XML and JSON-LD
documents and compares each to the reference graph with `isomorphic`, loads TriG and N-Quads into a
dataset (default graph and two named graphs), and parses the SPARQL JSON, XML, CSV and TSV results
with its own result parsers (including a language literal and an unbound cell); PyYAML reads the
OKF frontmatter; obonet reads the OBO flat file; PyYAML reads the OBO Graphs YAML; and the Turtle
export is fed back through `cortex-ingestion`'s `turtleAdapter` (the suite also round-trips
N-Triples, N-Quads, TriG, RDF/XML and JSON-LD through the matching decoders) and compared
isomorphic to the original graph. `tools/w3c-rdf-suite.py` additionally writes the W3C RDF 1.1
suite reading (`evidence/w3c-rdf-suite.json` in `cortex-docs`): 414 eval inputs × six syntaxes,
413 passed per format for Turtle/N-Triples/N-Quads/TriG/JSON-LD (one empty graph refused) and 387
passed for RDF/XML (27 refused: non-NCName IRIs, C0 controls, one empty graph), 0 failed.

## Boundaries

This package is a writer, not a validator or a reasoner: it does not check SHACL conformance, expand
JSON-LD contexts, execute SPARQL, or decide which OWL axioms make a consistent ontology. A graph
that carries constructs its target syntax cannot express is refused with a named error where the
writer knows it cannot be represented faithfully, and the OWL writers state their subset in
`src/formats/owl.ts` rather than approximating it.
