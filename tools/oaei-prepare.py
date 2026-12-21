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
from collections.abc import Iterable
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


def label_rank(literal: Any) -> tuple[int, str]:
    """Sort key for one `rdfs:label` literal: English first, then untagged, then other languages.

    The DISO ontologies carry `@es` and `@en` labels on the same class (`Diafragma` / `Diaphragm`),
    and sorting the raw strings alphabetically made the Spanish string the display label the
    lexical proposer reads. The track is scored in English, so an English literal leads; untagged
    literals follow because they are language-neutral; every other language keeps text order so
    the output stays canonical. A missing or regional tag (`en-GB`) ranks as English.
    """
    language = (literal.language or "").strip().lower()
    if language == "en" or language.startswith("en-"):
        rank = 0
    elif language == "":
        rank = 1
    else:
        rank = 2
    return (rank, literal_text(literal))


def preferred_labels(literals: Iterable[Any]) -> list[str]:
    """The labels of one entity in the preferred order: English first, then untagged, then text."""
    return [text for _, text in sorted(label_rank(label) for label in literals)]


def preferred_note(literals: Iterable[Any]) -> str | None:
    """The first preferred definition, whitespace collapsed; blank literals are skipped."""
    for literal in sorted(literals, key=label_rank):
        text = re.sub(r"\s+", " ", literal_text(literal)).strip()
        if text != "":
            return text
    return None


def extract_ontology(
    data_dir: Path, name: str, *, include_notes: bool = False, include_aliases: bool = False
) -> dict[str, Any]:
    module = rdflib()
    graph = module.Graph()
    graph.parse(find_ontology_file(data_dir, name))
    definition_predicate = module.URIRef("http://www.w3.org/2004/02/skos/core#definition")
    alt_label_predicate = module.URIRef("http://www.w3.org/2004/02/skos/core#altLabel")

    classes: list[dict[str, Any]] = []
    class_aliases: dict[str, list[str]] = {}
    class_ids = sorted(
        str(subject)
        for subject in set(graph.subjects(module.RDF.type, module.OWL.Class))
        if isinstance(subject, module.URIRef)
    )
    for class_id in class_ids:
        node = module.URIRef(class_id)
        labels = preferred_labels(
            label for label in graph.objects(node, module.RDFS.label) if isinstance(label, module.Literal)
        )
        parents = sorted(
            str(parent)
            for parent in graph.objects(node, module.RDFS.subClassOf)
            if isinstance(parent, module.URIRef)
        )
        entry: dict[str, Any] = {"id": class_id}
        if labels:
            entry["label"] = labels[0]
        if include_aliases:
            primary = labels[0] if labels else None
            aliases = sorted(
                {
                    text
                    for value in graph.objects(node, alt_label_predicate)
                    if isinstance(value, module.Literal)
                    for text in (str(value).strip(),)
                    if text != "" and text != primary
                }
            )
            if aliases:
                class_aliases[class_id] = aliases
        if parents:
            entry["subClassOf"] = parents
        if include_notes:
            note = None
            for predicate in (definition_predicate, module.RDFS.comment):
                note = preferred_note(
                    literal
                    for literal in graph.objects(node, predicate)
                    if isinstance(literal, module.Literal)
                )
                if note is not None:
                    break
            if note is not None:
                entry["note"] = note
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
    #
    # `propertyMeta` keeps what every declared property does carry -- its kind and preferred label --
    # including the properties the document cannot hold. The DISO property extension reads it so a
    # label-normalised pair can be proposed for an ontology whose properties omit domain or range.
    property_meta: dict[str, dict[str, str]] = {}
    property_entries: list[dict[str, Any]] = []
    for property_id in properties:
        node = module.URIRef(property_id)
        kind = 'object' if (node, module.RDF.type, module.OWL.ObjectProperty) in graph else 'datatype'
        labels = preferred_labels(
            label for label in graph.objects(node, module.RDFS.label) if isinstance(label, module.Literal)
        )
        meta_entry: dict[str, str] = {"kind": kind}
        if labels:
            meta_entry["label"] = labels[0]
        property_meta[property_id] = meta_entry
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

    extracted: dict[str, Any] = {
        "document": {"id": f"http://{name}", "classes": classes, "properties": property_entries},
        "classes": class_ids,
        "properties": properties,
        "propertyMeta": property_meta,
        "disjointness": [list(pair) for pair in disjoint_pairs],
    }
    if include_aliases and class_aliases:
        extracted["classAliases"] = class_aliases
    return extracted


def parse_reference(path: Path) -> list[list[str]]:
    """Read entity1/entity2 pairs in order; see the module note for why this is not XML parsing."""
    text = path.read_text(encoding="utf-8")
    left = re.findall(r"""<entity1[^>]*rdf:resource=["']([^"']+)["']""", text)
    right = re.findall(r"""<entity2[^>]*rdf:resource=["']([^"']+)["']""", text)
    if len(left) != len(right):
        raise SystemExit(f"{path.name}: {len(left)} entity1 against {len(right)} entity2")
    return sorted({(a, b) for a, b in zip(left, right)})


_CELL = re.compile(r"<Cell\b[^>]*>(.*?)</Cell>", re.DOTALL)
_ENTITY1 = re.compile(r"""<entity1[^>]*rdf:resource=["']([^"']+)["']""")
_ENTITY2 = re.compile(r"""<entity2[^>]*rdf:resource=["']([^"']+)["']""")
_RELATION = re.compile(r"<relation>\s*([^<]*?)\s*</relation>")


def entity_lookup(ontology: dict[str, Any]) -> dict[str, list[str]]:
    """Map lowercased entity ids of one ontology to every declared spelling.

    Published submissions mix namespace casing (`http://confof#` against `http://confOf#`). The
    ontology itself can hold two entities differing only by case (sigkdd declares `Award` and
    `award`), so the lookup keeps the list: an exact spelling resolves first, and a folded reference
    that matches more than one declared entity is refused instead of guessing.
    """
    lookup: dict[str, list[str]] = {}
    for entity_id in [*ontology["classes"], *ontology["properties"]]:
        lookup.setdefault(entity_id.lower(), []).append(entity_id)
    return {key: sorted(values) for key, values in lookup.items()}


def parse_submission(
    path: Path, source: dict[str, list[str]], target: dict[str, list[str]]
) -> list[list[str]]:
    """Read one submitted alignment file into sorted declared entity pairs.

    Equivalence cells whose endpoints are declared on both sides are kept; other relations and
    endpoints naming entities the ontology never declares (for example a synthetic `#root`) are
    dropped because the variant scorer could not place them in either alphabet.
    """

    def resolve(value: str, lookup: dict[str, list[str]]) -> str | None:
        candidates = lookup.get(value.lower())
        if not candidates:
            return None
        if value in candidates:
            return value
        if len(candidates) == 1:
            return candidates[0]
        raise SystemExit(f"{path.name}: ambiguous entity reference {value} -> {candidates}")

    text = path.read_text(encoding="utf-8")
    pairs: set[tuple[str, str]] = set()
    for block in _CELL.findall(text):
        left_match = _ENTITY1.search(block)
        right_match = _ENTITY2.search(block)
        if left_match is None or right_match is None:
            raise SystemExit(f"{path.name}: a Cell lacks entity1 or entity2")
        relation = _RELATION.search(block)
        if relation is not None and relation.group(1) != "=":
            continue
        left = resolve(left_match.group(1), source)
        right = resolve(right_match.group(1), target)
        if left is None or right is None:
            continue
        pairs.add((left, right))
    return [list(pair) for pair in sorted(pairs)]


def collect_submissions(
    directory: Path, ontologies: dict[str, dict[str, Any]], cases: list[dict[str, Any]]
) -> dict[str, dict[str, list[list[str]]]]:
    """Read every `{System}-{case-id}.rdf` file in a submissions directory.

    The case id is matched case-insensitively as a suffix of the file stem so the system prefix may
    contain any spelling; an unrecognised file is an error rather than a silent omission, because a
    missing system would otherwise leave the ranking without the row it exists to compare.
    """
    lookups = {name: entity_lookup(ontology) for name, ontology in ontologies.items()}
    ordered_cases = sorted(cases, key=lambda case: len(case["id"]), reverse=True)
    collected: dict[str, dict[str, list[list[str]]]] = {}
    for path in sorted(directory.glob("*.rdf")):
        stem = path.stem
        matched = next(
            (case for case in ordered_cases if stem.lower().endswith("-" + case["id"].lower())),
            None,
        )
        if matched is None:
            raise SystemExit(f"unrecognised submission file {path.name}")
        system = stem[: len(stem) - len(matched["id"]) - 1]
        if not system:
            raise SystemExit(f"submission file {path.name} has no system prefix")
        source = lookups[matched["source"]]
        target = lookups[matched["target"]]
        pairs = parse_submission(path, source, target)
        cases_of_system = collected.setdefault(system, {})
        if matched["id"] in cases_of_system:
            raise SystemExit(f"system {system} submits {matched['id']} twice")
        cases_of_system[matched["id"]] = pairs
    if not collected:
        raise SystemExit(f"no submissions found in {directory}")
    return {system: dict(sorted(cases_of_system.items())) for system, cases_of_system in sorted(collected.items())}


def build(data_dir: Path, submissions_dir: Path | None = None) -> dict[str, Any]:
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
    cases = sorted(cases, key=lambda case: case["id"])
    payload: dict[str, Any] = {"ontologies": ontologies, "cases": cases}
    if submissions_dir is not None:
        payload["submissions"] = collect_submissions(submissions_dir, ontologies, cases)
    return payload


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path, help="directory holding *.owl and *.rdf")
    parser.add_argument("--out", required=True, type=Path, help="path for the canonical JSON output")
    parser.add_argument(
        "--submissions",
        type=Path,
        default=None,
        help="optional directory of {System}-{case-id}.rdf competitor alignments to include",
    )
    args = parser.parse_args()
    payload = build(args.data, args.submissions)
    args.out.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(
        f"oaei fixture: {len(payload['ontologies'])} ontologies, "
        f"{len(payload['cases'])} cases, "
        f"{sum(len(case['reference']) for case in payload['cases'])} reference mappings"
        + (
            f", {len(payload['submissions'])} submitted systems"
            if "submissions" in payload
            else ""
        )
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:  # pragma: no cover
        sys.exit(130)
