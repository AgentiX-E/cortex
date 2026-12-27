#!/usr/bin/env python3
"""Export interop: the RDF, SPARQL-result, OKF and OBO documents `cortex-export` writes are read
back by foreign implementations.

The vitest suites pin the exact bytes of every serialiser against inputs built in JavaScript.
This test crosses both producer and consumer boundaries: Node writes each artefact from the built
packages, then:

- `rdflib` parses Turtle, N-Triples, RDF/XML, JSON-LD, TriG and N-Quads and compares each graph
  to a graph built here from the same triples with `rdflib.compare.isomorphic`;
- `rdflib`'s four SPARQL 1.1 result parsers read JSON, XML, CSV and TSV (and ASK JSON/XML);
- `yaml` reads the OKF frontmatter and checks the bundle contract (version, type, links);
- `obonet` reads the OBO flat file, including its Typedef frame, and checks nodes and edges;
- the `cortex-ingestion` Turtle decoder reads the exported Turtle back and its resolved labels
  form a graph isomorphic to the one `rdflib` parses from the same text.

The last test is the round trip between the two product-side packages: exporter -> bytes ->
decoder, with `rdflib` as the independent oracle in the middle.
"""

from __future__ import annotations

import csv
import json
import subprocess
from io import StringIO
from pathlib import Path

import obonet
import pytest
import yaml
from rdflib import BNode, Dataset, Graph, Literal, URIRef
from rdflib.compare import isomorphic
from rdflib.namespace import RDF, XSD
from rdflib.plugins.sparql.results.csvresults import CSVResultParser
from rdflib.plugins.sparql.results.jsonresults import JSONResultParser
from rdflib.plugins.sparql.results.tsvresults import TSVResultParser
from rdflib.plugins.sparql.results.xmlresults import XMLResultParser

REPO = Path(__file__).resolve().parents[2]
EX = "http://example.org/"

NODE_ARTIFACTS = r"""
import { iri, literal } from './packages/cortex-core/dist/ontology/index.js';
import { exportKnowledge, exportMetadata, negotiate } from './packages/cortex-export/dist/index.js';
import { ntriplesAdapter, oboAdapter, trigAdapter, turtleAdapter } from './packages/cortex-ingestion/dist/index.js';

const EX = 'http://example.org/';
const blank = (label) => ({ kind: 'blank', label });
const lang = (value, language) => ({
  kind: 'literal',
  value,
  datatype: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString',
  language,
});
const quads = [
  { s: iri(EX + 'alice'), p: iri('http://www.w3.org/1999/02/22-rdf-syntax-ns#type'), o: iri(EX + 'Person') },
  { s: iri(EX + 'alice'), p: iri(EX + 'name'), o: literal('Alice') },
  { s: iri(EX + 'alice'), p: iri(EX + 'age'), o: literal('30', 'http://www.w3.org/2001/XMLSchema#integer') },
  { s: iri(EX + 'alice'), p: iri(EX + 'knows'), o: iri(EX + 'bob') },
  { s: iri(EX + 'alice'), p: iri(EX + 'note'), o: lang('bonjour', 'fr') },
  { s: iri(EX + 'alice'), p: iri(EX + 'addr'), o: blank('b0') },
  { s: blank('b0'), p: iri(EX + 'city'), o: literal('Paris') },
];
const graph = { kind: 'graph', quads, prefixes: { ex: EX } };
const graphs = [
  { name: EX + 'g2', quads: [{ s: iri(EX + 'q'), p: iri(EX + 'p'), o: literal('z') }] },
  { name: EX + 'g1', quads: [{ s: iri(EX + 'x'), p: iri(EX + 'p'), o: literal('y') }] },
];
const dataset = { kind: 'graph', quads, graphs, prefixes: { ex: EX } };
const select = {
  kind: 'select',
  variables: ['who', 'age', 'tag'],
  rows: [
    {
      who: iri(EX + 'alice'),
      age: literal('30', 'http://www.w3.org/2001/XMLSchema#integer'),
      tag: lang('hi', 'en'),
    },
    { who: blank('b0'), age: literal('1,5'), tag: literal('a "quote", ok') },
    { who: iri(EX + 'bob') },
    {},
  ],
};
const ask = { kind: 'ask', boolean: false };
const okf = exportKnowledge(
  {
    kind: 'okf',
    bundle: {
      title: 'Cortex Notes',
      description: 'What the portal learned',
      license: 'MIT',
      concepts: [
        {
          slug: 'metrics/mrr',
          type: 'metric',
          title: 'Monthly Recurring Revenue',
          description: 'Recurring revenue',
          tags: ['finance', 'mrr'],
          resource: 'https://example.com/resources/mrr',
          sources: [
            {
              resource: 'https://example.com/mrr',
              id: 'finance-docs',
              title: 'Finance docs',
              author: 'team:finance',
              usageCount: 12,
              lastModified: '2026-05-30T00:00:00Z',
            },
          ],
          usageWindow: { from: '2026-06-01T00:00:00Z', to: '2026-06-30T00:00:00Z' },
          generated: { by: 'reference_agent/deepseek-chat', at: '2026-06-20T22:53:05Z' },
          verified: [{ by: 'human:ahormati', at: '2026-06-25T09:00:00Z' }],
          status: 'stable',
          staleAfter: '2026-09-23T00:00:00Z',
          body: '# MRR\n\nDefinition here.\n',
        },
        { slug: 'playbooks/qbr', type: 'playbook', body: 'Run the quarterly review.' },
      ],
      log: [{ date: '2026-05-22', entries: ['**Creation**: Established the bundle.'] }],
    },
  },
  'okf',
);
const oboDocument = {
  ontology: 'go',
  dataVersion: '2026-12-27',
  terms: [
    {
      id: 'GO:0000001',
      name: 'mitochondrion inheritance',
      namespace: 'biological_process',
      definition: 'The distribution of "mitochondria"',
      synonyms: ['mitochondrial inheritance'],
      isA: ['GO:0048308'],
      relationships: [{ type: 'part_of', target: 'GO:0007005' }],
    },
    { id: 'GO:0000002', name: 'obsolete thing', obsolete: true },
  ],
  typedefs: [{ id: 'part_of', name: 'part of' }],
};
const turtle = exportKnowledge(graph, 'turtle').text;
const readWith = (adapter, name, text) =>
  adapter.decoder.decode(
    { ref: { uri: name, tenant: 'T', workspace: 'W' }, bytes: new TextEncoder().encode(text) },
    { sourceHash: 'h', graph: 'g' },
  );
const decodeRoundtrip = {};
const decodeTargets = [
  ['ntriples', ntriplesAdapter, 'x.nt', exportKnowledge(graph, 'ntriples').text],
  ['trig', trigAdapter, 'x.trig', exportKnowledge(dataset, 'trig').text],
  ['obo', oboAdapter, 'x.obo', exportKnowledge({ kind: 'obo', document: oboDocument }, 'obo').text],
];
for (const [name, adapter, file, text] of decodeTargets) {
  const outcome = readWith(adapter, file, text);
  decodeRoundtrip[name] = { chunks: outcome.chunks.length, refusals: outcome.refusals.length };
}
const decoded = turtleAdapter.decoder.decode(
  {
    ref: { uri: 'roundtrip.ttl', tenant: 'T', workspace: 'W' },
    bytes: new TextEncoder().encode(turtle),
  },
  { sourceHash: 'h', graph: 'g' },
);
console.log(
  JSON.stringify({
    graph: {
      turtle,
      ntriples: exportKnowledge(graph, 'ntriples').text,
      rdfxml: exportKnowledge(graph, 'rdfxml').text,
      jsonld: exportKnowledge(graph, 'jsonld').text,
    },
    dataset: {
      trig: exportKnowledge(dataset, 'trig').text,
      nquads: exportKnowledge(dataset, 'nquads').text,
    },
    sparql: {
      json: exportKnowledge(select, 'sparql-json').text,
      xml: exportKnowledge(select, 'sparql-xml').text,
      csv: exportKnowledge(select, 'sparql-csv').text,
      tsv: exportKnowledge(select, 'sparql-tsv').text,
      askJson: exportKnowledge(ask, 'sparql-json').text,
      askXml: exportKnowledge(ask, 'sparql-xml').text,
    },
    okf: { files: okf.files, entry: okf.entry },
    obo: exportKnowledge({ kind: 'obo', document: oboDocument }, 'obo').text,
    oboGraphs: JSON.parse(exportKnowledge({ kind: 'obo', document: oboDocument }, 'obo-graphs-json').text),
    oboGraphsYaml: exportKnowledge({ kind: 'obo', document: oboDocument }, 'obo-graphs-yaml').text,
    decodeRoundtrip,
    roundtrip: { turtle, labels: decoded.chunks.map((chunk) => chunk.labels), refusals: decoded.refusals },
    metadata: exportMetadata(),
    negotiated: negotiate('text/turtle', { kind: 'graph' }),
  }),
);
"""


@pytest.fixture(scope="module")
def artifacts() -> dict:
    result = subprocess.run(
        ["node", "--input-type=module", "-e", NODE_ARTIFACTS],
        cwd=str(REPO),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def expected_graph() -> Graph:
    graph = Graph()
    alice = URIRef(EX + "alice")
    b0 = BNode("b0")
    graph.add((alice, RDF.type, URIRef(EX + "Person")))
    graph.add((alice, URIRef(EX + "name"), Literal("Alice")))
    graph.add((alice, URIRef(EX + "age"), Literal("30", datatype=XSD.integer)))
    graph.add((alice, URIRef(EX + "knows"), URIRef(EX + "bob")))
    graph.add((alice, URIRef(EX + "note"), Literal("bonjour", lang="fr")))
    graph.add((alice, URIRef(EX + "addr"), b0))
    graph.add((b0, URIRef(EX + "city"), Literal("Paris")))
    return graph


@pytest.mark.parametrize(
    ("key", "rdf_format"),
    [
        ("turtle", "turtle"),
        ("ntriples", "nt"),
        ("rdfxml", "xml"),
        ("jsonld", "json-ld"),
    ],
)
def test_rdf_syntaxes_are_isomorphic_to_reference_graph(artifacts: dict, key: str, rdf_format: str) -> None:
    parsed = Graph().parse(data=artifacts["graph"][key], format=rdf_format)
    assert len(parsed) == 7
    assert isomorphic(parsed, expected_graph())


@pytest.mark.parametrize(
    ("key", "rdf_format"),
    [("trig", "trig"), ("nquads", "nquads")],
)
def test_named_graphs_roundtrip_through_trig_and_nquads(
    artifacts: dict, key: str, rdf_format: str
) -> None:
    dataset = Dataset().parse(data=artifacts["dataset"][key], format=rdf_format)
    assert isomorphic(dataset.default_graph, expected_graph())
    g1 = dataset.graph(URIRef(EX + "g1"))
    g2 = dataset.graph(URIRef(EX + "g2"))
    expected_g1 = Graph()
    expected_g1.add((URIRef(EX + "x"), URIRef(EX + "p"), Literal("y")))
    expected_g2 = Graph()
    expected_g2.add((URIRef(EX + "q"), URIRef(EX + "p"), Literal("z")))
    assert isomorphic(g1, expected_g1)
    assert isomorphic(g2, expected_g2)


def rows_of(parsed) -> list[dict[str, object]]:
    return [{str(name): cell for name, cell in binding.items()} for binding in parsed.bindings]


def test_sparql_json_and_xml_results_roundtrip_through_rdflib(artifacts: dict) -> None:
    for key, parser in [("json", JSONResultParser), ("xml", XMLResultParser)]:
        parsed = parser().parse(StringIO(artifacts["sparql"][key]))
        assert parsed.type == "SELECT"
        assert [str(var) for var in parsed.vars] == ["who", "age", "tag"]
        rows = rows_of(parsed)
        assert len(rows) == 4
        assert rows[0]["who"] == URIRef(EX + "alice")
        assert isinstance(rows[0]["age"], Literal)
        assert rows[0]["age"].datatype == XSD.integer
        assert rows[0]["tag"] == Literal("hi", lang="en")
        assert rows[1]["who"] == BNode("b0")
        assert rows[1]["age"] == Literal("1,5")
        assert rows[1]["tag"] == Literal('a "quote", ok')
        assert rows[2] == {"who": URIRef(EX + "bob")}
        assert rows[3] == {}
    for key, parser in [("askJson", JSONResultParser), ("askXml", XMLResultParser)]:
        parsed = parser().parse(StringIO(artifacts["sparql"][key]))
        assert parsed.type == "ASK"
        assert parsed.askAnswer is False


def test_sparql_tsv_preserves_terms_and_csv_is_lossy_by_specification(artifacts: dict) -> None:
    tsv = TSVResultParser().parse(StringIO(artifacts["sparql"]["tsv"]))
    assert tsv.type == "SELECT"
    assert [str(var) for var in tsv.vars] == ["who", "age", "tag"]
    rows = rows_of(tsv)
    assert rows[0]["age"] == Literal("30", datatype=XSD.integer)
    assert rows[0]["tag"] == Literal("hi", lang="en")
    assert rows[1]["who"] == BNode("b0")
    assert rows[3] == {}

    csv_text = artifacts["sparql"]["csv"]
    parsed_csv = CSVResultParser().parse(StringIO(csv_text))
    assert parsed_csv.type == "SELECT"
    assert len(parsed_csv.bindings) == 4
    raw_rows = list(csv.reader(StringIO(csv_text)))
    assert raw_rows[0] == ["who", "age", "tag"]
    assert raw_rows[1] == [EX + "alice", "30", "hi"]
    assert raw_rows[2] == ["_:b0", "1,5", 'a "quote", ok']
    assert raw_rows[3] == [EX + "bob", "", ""]
    assert raw_rows[4] == ["", "", ""]


def frontmatter(text: str) -> dict:
    parts = text.split("---\n")
    assert parts[0] == "" and len(parts) >= 3
    return yaml.safe_load(parts[1])


def test_okf_bundle_contract_index_and_typed_concepts(artifacts: dict) -> None:
    files = artifacts["okf"]["files"]
    assert artifacts["okf"]["entry"] == "index.md"
    assert set(files) == {
        "index.md",
        "concepts/metrics/mrr.md",
        "concepts/playbooks/qbr.md",
        "log.md",
    }
    index = frontmatter(files["index.md"])
    assert index["okf_version"] == "0.3"
    assert index["title"] == "Cortex Notes"
    assert index["description"] == "What the portal learned"
    assert index["license"] == "MIT"
    assert "[Monthly Recurring Revenue](concepts/metrics/mrr.md)" in files["index.md"]
    mrr = frontmatter(files["concepts/metrics/mrr.md"])
    assert mrr == {
        "type": "metric",
        "title": "Monthly Recurring Revenue",
        "description": "Recurring revenue",
        "resource": "https://example.com/resources/mrr",
        "sources": [
            {
                "resource": "https://example.com/mrr",
                "id": "finance-docs",
                "title": "Finance docs",
                "author": "team:finance",
                "usage_count": 12,
                "last_modified": "2026-05-30T00:00:00Z",
            }
        ],
        "usage_window": {
            "from": "2026-06-01T00:00:00Z",
            "to": "2026-06-30T00:00:00Z",
        },
        "generated": {"by": "reference_agent/deepseek-chat", "at": "2026-06-20T22:53:05Z"},
        "verified": [{"by": "human:ahormati", "at": "2026-06-25T09:00:00Z"}],
        "status": "stable",
        "stale_after": "2026-09-23T00:00:00Z",
        "tags": ["finance", "mrr"],
    }
    assert files["log.md"].startswith("# Directory Update Log\n")
    assert "## 2026-05-22" in files["log.md"]
    assert "* **Creation**: Established the bundle." in files["log.md"]
    assert "# Monthly Recurring Revenue" in files["concepts/metrics/mrr.md"]
    assert "Definition here." in files["concepts/metrics/mrr.md"]
    qbr = frontmatter(files["concepts/playbooks/qbr.md"])
    assert qbr == {"type": "playbook"}
    assert "Run the quarterly review." in files["concepts/playbooks/qbr.md"]


def test_obo_flat_file_parses_with_obonet(artifacts: dict, tmp_path: Path) -> None:
    path = tmp_path / "go.obo"
    path.write_text(artifacts["obo"], encoding="utf-8")
    assert artifacts["obo"].splitlines()[0] == "format-version: 1.4"
    graph = obonet.read_obo(str(path), ignore_obsolete=False)
    assert graph.nodes["GO:0000001"]["name"] == "mitochondrion inheritance"
    assert graph.nodes["GO:0000001"]["namespace"] == "biological_process"
    assert graph.nodes["GO:0000002"]["name"] == "obsolete thing"
    assert graph.edges["GO:0000001", "GO:0048308", "is_a"] == {}
    assert graph.edges["GO:0000001", "GO:0007005", "part_of"] == {}


def test_obo_graphs_yaml_matches_json(artifacts: dict) -> None:
    assert yaml.safe_load(artifacts["oboGraphsYaml"]) == artifacts["oboGraphs"]


def test_ingestion_decoders_read_back_the_exported_documents(artifacts: dict) -> None:
    roundtrip = artifacts["decodeRoundtrip"]
    assert roundtrip["ntriples"] == {"chunks": 7, "refusals": 0}
    assert roundtrip["trig"] == {"chunks": 9, "refusals": 0}
    assert roundtrip["obo"] == {"chunks": 4, "refusals": 0}


def test_obo_graphs_json_structure(artifacts: dict) -> None:
    document = artifacts["oboGraphs"]
    assert len(document["graphs"]) == 1
    graph = document["graphs"][0]
    assert graph["id"] == "http://purl.obolibrary.org/obo/go.owl"
    assert graph["meta"] == {"version": "2026-12-27"}
    nodes = {node["id"]: node for node in graph["nodes"]}
    assert nodes["GO:0000001"]["type"] == "CLASS"
    assert nodes["GO:0000001"]["lbl"] == "mitochondrion inheritance"
    assert nodes["GO:0000002"]["meta"]["basicPropertyValues"] == [
        {"pred": "http://www.w3.org/2002/07/owl#deprecated", "val": "true"}
    ]
    assert nodes["part_of"] == {"id": "part_of", "lbl": "part of", "type": "PROPERTY"}
    assert graph["edges"] == [
        {"subj": "GO:0000001", "pred": "is_a", "obj": "GO:0048308"},
        {"subj": "GO:0000001", "pred": "part_of", "obj": "GO:0007005"},
    ]


def graph_from_labels(labels: list[dict]) -> Graph:
    graph = Graph()
    for entry in labels:
        subject = BNode(entry["subject"][2:]) if entry["subject"].startswith("_:") else URIRef(entry["subject"])
        kind = entry["objectKind"]
        if kind == "iri":
            obj = URIRef(entry["object"])
        elif kind == "blank":
            obj = BNode(entry["object"][2:])
        else:
            if "objectDatatype" in entry:
                obj = Literal(entry["object"], datatype=URIRef(entry["objectDatatype"]))
            elif "objectLanguage" in entry:
                obj = Literal(entry["object"], lang=entry["objectLanguage"])
            else:
                obj = Literal(entry["object"])
        graph.add((subject, URIRef(entry["predicate"]), obj))
    return graph


def test_turtle_export_decodes_back_through_ingestion(artifacts: dict) -> None:
    roundtrip = artifacts["roundtrip"]
    assert roundtrip["refusals"] == []
    assert len(roundtrip["labels"]) == 7
    decoded_graph = graph_from_labels(roundtrip["labels"])
    parsed = Graph().parse(data=roundtrip["turtle"], format="turtle")
    assert len(decoded_graph) == len(parsed) == 7
    assert isomorphic(decoded_graph, parsed)


def test_export_metadata_and_content_negotiation(artifacts: dict) -> None:
    metadata = artifacts["metadata"]
    assert len(metadata) == 21
    assert {row["format"] for row in metadata} == {
        "turtle",
        "ntriples",
        "nquads",
        "trig",
        "rdfxml",
        "jsonld",
        "owl-functional",
        "owl-xml",
        "manchester",
        "skos",
        "shacl",
        "sparql-json",
        "sparql-xml",
        "sparql-csv",
        "sparql-tsv",
        "csv",
        "tsv",
        "okf",
        "obo",
        "obo-graphs-json",
        "obo-graphs-yaml",
    }
    for row in metadata:
        assert row["mediaType"] and row["extension"] and row["inputKinds"] and row["variants"]
    by_format = {row["format"]: row for row in metadata}
    assert by_format["sparql-json"]["mediaType"] == "application/sparql-results+json"
    assert by_format["okf"]["mediaType"] == "text/markdown"
    assert by_format["obo"]["mediaType"] == "text/obo"
    assert artifacts["negotiated"] == {
        "format": "turtle",
        "mediaType": "text/turtle",
        "variant": "compact",
        "q": 1,
    }
