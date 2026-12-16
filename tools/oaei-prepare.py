#!/usr/bin/env python3
"""Convert the OAEI Conference track data into the JSON fixture the harness consumes.

The OAEI distribution is RDF/XML (OWL ontologies and the Alignment-API reference files).
The kernel's ontology layer reads `OntologyDocument` values, not RDF/XML, and deliberately
has no XML parser of its own. This script is the one boundary that uses `rdflib`, lazily:

- it extracts classes, labels, direct `rdfs:subClassOf` edges, properties and
  `owl:disjointWith` pairs into a deterministic JSON value;
- it reads the reference-alignment files with a small regex over their `<entity1>` /
  `<entity2>` cells, because several published reference files are not well-formed XML
  (`<map>` opened around `<onto1>`), and a re-serialisation would either fail or repair
  bytes this harness is not entitled to repair;
- it emits references for every pair of the seven OntoFarm ontologies the track scores.

Nothing is persisted as a repository fixture: the workflow fetches the public archives
into a temporary directory and runs this converter there, so the licence of the data
stays with OAEI. The output is canonical (sorted keys and lists), so a re-download of the
same archives produces byte-identical JSON.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

# The seven OntoFarm ontologies the crisp Conference track scores (21 unordered pairs).
ONTOLOGIES = ("cmt", "conference", "confof", "edas", "ekaw", "iasted", "sigkdd")


def rdflib() -> Any:
    """Import rdflib lazily, with the same error message the SHACL snapshot script uses."""
    try:
        import rdflib as module
    except ModuleNotFoundError as error:  # pragma: no cover - the message is the test
        raise SystemExit(
            "rdflib is required to prepare the OAEI fixture; install it with `pip install rdflib`"
        ) from error
    return module


def find_ontology_file(data_dir: Path, name: str) -> Path:
    """Locate one ontology file case-insensitively (the archive mixes cmt and Conference.owl)."""
    wanted = f"{name}.owl"
    candidates = sorted(
        path for path in data_dir.iterdir() if path.is_file() and path.name.lower() == wanted
    )
    if not candidates:
        raise SystemExit(f"OAEI data is missing {wanted} in {data_dir}")
    return candidates[0]


def literal_text(literal: Any) -> str:
    """The text of an RDF literal, with language tags ignored deterministically."""
    return str(literal)


def extract_ontology(data_dir: Path, name: str) -> dict[str, Any]:
    module = rdflib()
    graph = module.Graph()
    graph.parse(find_ontology_file(data_dir, name))

    classes: list[dict[str, Any]] = []
    class_ids = sorted(
        str(subject)
        for subject in set(graph.subjects(module.RDF.type, module.OWL.Class))
        if isinstance(subject, module.URIRef)
    )
    for class_id in class_ids:
        node = module.URIRef(class_id)
        labels = sorted(
            literal_text(label)
            for label in graph.objects(node, module.RDFS.label)
            if isinstance(label, module.Literal)
        )
        parents = sorted(
            str(parent)
            for parent in graph.objects(node, module.RDFS.subClassOf)
            if isinstance(parent, module.URIRef)
        )
        entry: dict[str, Any] = {"id": class_id}
        if labels:
            entry["label"] = labels[0]
        if parents:
            entry["subClassOf"] = parents
        classes.append(entry)

    properties = sorted(
        {
            str(subject)
            for kind in (module.OWL.ObjectProperty, module.OWL.DatatypeProperty)
            for subject in graph.subjects(module.RDF.type, kind)
            if isinstance(subject, module.URIRef)
        }
    )
    # The kernel's document model states a domain and a range for every property. Properties that
    # omit either remain in the reference alphabet above (so scoring can count them) but stay out of
    # the document, where a guessed domain or range would become a false axiom.
    property_entries: list[dict[str, Any]] = []
    for property_id in properties:
        node = module.URIRef(property_id)
        kind = 'object' if (node, module.RDF.type, module.OWL.ObjectProperty) in graph else 'datatype'
        domain = next(
            (str(o) for o in graph.objects(node, module.RDFS.domain) if isinstance(o, module.URIRef)),
            None,
        )
        range_iri = next(
            (str(o) for o in graph.objects(node, module.RDFS.range) if isinstance(o, module.URIRef)),
            None,
        )
        if domain is None or range_iri is None:
            continue
        labels = sorted(
            literal_text(label)
            for label in graph.objects(node, module.RDFS.label)
            if isinstance(label, module.Literal)
        )
        entry: dict[str, Any] = {
            "id": property_id,
            "kind": kind,
            "domain": domain,
            "range": range_iri,
        }
        if labels:
            entry["label"] = labels[0]
        property_entries.append(entry)

    disjoint_pairs: list[list[str]] = []
    for subject, obj in graph.subject_objects(module.OWL.disjointWith):
        if isinstance(subject, module.URIRef) and isinstance(obj, module.URIRef):
            left, right = sorted((str(subject), str(obj)))
            disjoint_pairs.append([left, right])
    disjoint_pairs = sorted({tuple(pair) for pair in disjoint_pairs})

    return {
        "document": {"id": f"http://{name}", "classes": classes, "properties": property_entries},
        "classes": class_ids,
        "properties": properties,
        "disjointness": [list(pair) for pair in disjoint_pairs],
    }


def parse_reference(path: Path) -> list[list[str]]:
    """Read entity1/entity2 pairs in order; see the module note for why this is not XML parsing."""
    text = path.read_text(encoding="utf-8")
    left = re.findall(r"""<entity1[^>]*rdf:resource=["']([^"']+)["']""", text)
    right = re.findall(r"""<entity2[^>]*rdf:resource=["']([^"']+)["']""", text)
    if len(left) != len(right):
        raise SystemExit(f"{path.name}: {len(left)} entity1 against {len(right)} entity2")
    return sorted({(a, b) for a, b in zip(left, right)})


def build(data_dir: Path) -> dict[str, Any]:
    ontologies = {name: extract_ontology(data_dir, name) for name in ONTOLOGIES}
    cases: list[dict[str, Any]] = []
    for path in sorted(data_dir.glob("*.rdf")):
        parts = path.stem.split("-")
        if len(parts) != 2:
            continue
        source, target = (part.lower() for part in parts)
        if source not in ontologies or target not in ontologies:
            continue
        reference = parse_reference(path)
        cases.append(
            {
                "id": path.stem,
                "source": source,
                "target": target,
                "reference": [list(pair) for pair in reference],
            }
        )
    if len(cases) != 21:
        raise SystemExit(f"expected 21 OAEI Conference pairs, found {len(cases)}")
    return {"ontologies": ontologies, "cases": sorted(cases, key=lambda case: case["id"])}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path, help="directory holding *.owl and *.rdf")
    parser.add_argument("--out", required=True, type=Path, help="path for the canonical JSON output")
    args = parser.parse_args()
    payload = build(args.data)
    args.out.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(
        f"oaei fixture: {len(payload['ontologies'])} ontologies, "
        f"{len(payload['cases'])} cases, "
        f"{sum(len(case['reference']) for case in payload['cases'])} reference mappings"
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:  # pragma: no cover
        sys.exit(130)
