#!/usr/bin/env python3
"""Convert the DISO-OAEI 2026 Task 1 data into the JSON fixture the harness consumes.

The official distribution (`city-artificial-intelligence/diso-oaei`) ships OWL ontologies and
OAEI Alignment RDF references (a repaired `R+` for the headline, an unrepaired `R` for the
secondary reading). The kernel's ontology layer reads `OntologyDocument` values, not RDF/XML, and
deliberately has no XML parser of its own, so this script is the one boundary that uses `rdflib`,
lazily, through the Conference converter's `extract_ontology`: the same extraction, the same
incomplete-property rule and the same canonical ordering apply to both tracks.

The reference parser is the DISO task's own rule, not the Conference one: only equivalence cells
are scored (subsumption cells are ignored), a cell without a `<relation>` element defaults to `=`
as in the organisers' `score_global.py`, and duplicate cells collapse before scoring. Both
references are carried for every pair, including the three JC3IEDM pairs where they are equal, so
a report never has to infer which pair was repaired.

Nothing is persisted as a repository fixture: the workflow fetches the public data into a
temporary directory and runs this converter there, so the licence of the data stays with DISO.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path
from typing import Any

# The six Task 1 pairs: id, source ontology, target ontology.
PAIRS = (
    ("thinkhome-brick", "thinkhome", "brick"),
    ("brick-smartenv", "brick", "smartenv"),
    ("city-brick", "city", "brick"),
    ("jc3iedm-mio", "jc3iedm", "mio"),
    ("jc3iedm-brick", "jc3iedm", "brick"),
    ("jc3iedm-facility", "jc3iedm", "facility"),
)

# The ontologies the six pairs touch, sorted so the converter's output is canonical.
ONTOLOGY_NAMES = tuple(sorted({name for _, source, target in PAIRS for name in (source, target)}))

# The relation values the official scorer treats as equivalence.
EQUIVALENCE = {"=", "==", "≡", "equivalence"}

_CELL = re.compile(r"<Cell\b[^>]*>(.*?)</Cell>", re.DOTALL)
_ENTITY1 = re.compile(r"""<entity1[^>]*\bresource=["']([^"']+)["']""")
_ENTITY2 = re.compile(r"""<entity2[^>]*\bresource=["']([^"']+)["']""")
_RELATION = re.compile(r"<relation>\s*([^<]*?)\s*</relation>")


def _conference_converter() -> Any:
    """Load `tools/oaei-prepare.py` for its tested `extract_ontology`."""
    path = Path(__file__).with_name("oaei-prepare.py")
    spec = importlib.util.spec_from_file_location("tool_oaei_prepare_for_diso", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"cannot load the Conference converter from {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def parse_equivalence_reference(path: Path) -> list[dict[str, str]]:
    """Read the equivalence cells of one OAEI Alignment RDF, deduplicated and sorted.

    A cell whose relation is anything other than equivalence is dropped, and a missing relation
    defaults to `=` (the organisers' scorer does the same). A cell lacking either endpoint is a
    malformed file and is refused by name rather than silently skipped.
    """
    text = path.read_text(encoding="utf-8")
    pairs: set[tuple[str, str]] = set()
    for block in _CELL.findall(text):
        left = _ENTITY1.search(block)
        right = _ENTITY2.search(block)
        if left is None or right is None:
            raise SystemExit(f"{path.name}: a Cell lacks entity1 or entity2")
        relation_match = _RELATION.search(block)
        relation = "=" if relation_match is None else relation_match.group(1).strip()
        if relation not in EQUIVALENCE:
            continue
        pairs.add((left.group(1), right.group(1)))
    return [{"source": source, "target": target} for source, target in sorted(pairs)]


def build(ontologies_dir: Path, rplus_dir: Path, rapprox_dir: Path) -> dict[str, Any]:
    """Convert seven ontologies and six pairs with both references into the fixture payload."""
    converter = _conference_converter()
    ontologies = {
        name: converter.extract_ontology(ontologies_dir, name) for name in ONTOLOGY_NAMES
    }
    cases: list[dict[str, Any]] = []
    for pair_id, source, target in sorted(PAIRS):
        rplus_path = rplus_dir / f"{pair_id}.silver.rdf"
        rapprox_path = rapprox_dir / f"{pair_id}.silver.unrepaired.rdf"
        for path in (rplus_path, rapprox_path):
            if not path.is_file():
                raise SystemExit(f"missing reference file {path}")
        cases.append(
            {
                "id": pair_id,
                "source": source,
                "target": target,
                "rplus": parse_equivalence_reference(rplus_path),
                "rapprox": parse_equivalence_reference(rapprox_path),
            }
        )
    return {"ontologies": ontologies, "cases": cases}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--ontologies",
        required=True,
        type=Path,
        help="directory holding the seven DISO *.owl ontologies",
    )
    parser.add_argument(
        "--rplus",
        required=True,
        type=Path,
        help="directory holding the repaired references <pair>.silver.rdf",
    )
    parser.add_argument(
        "--rapprox",
        required=True,
        type=Path,
        help="directory holding the unrepaired references <pair>.silver.unrepaired.rdf",
    )
    parser.add_argument("--out", required=True, type=Path, help="path for the canonical JSON fixture")
    args = parser.parse_args(argv)
    payload = build(args.ontologies, args.rplus, args.rapprox)
    args.out.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(
        f"diso fixture: {len(payload['ontologies'])} ontologies, {len(payload['cases'])} cases, "
        f"{sum(len(case['rplus']) for case in payload['cases'])} rplus pairs, "
        f"{sum(len(case['rapprox']) for case in payload['cases'])} rapprox pairs"
    )


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:  # pragma: no cover
        sys.exit(130)
