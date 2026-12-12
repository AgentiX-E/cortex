#!/usr/bin/env python3
"""Snapshot the W3C SHACL Core test suite as N-Triples, with content-addressed blank nodes.

## Why a snapshot and not a download at test time

A conformance number that changes because a git repository upstream changed is not a measurement of
this validator. The suite is fetched once, converted once, and committed; ``--check`` re-derives the
hashes of the committed files and fails if any of them changed, and ``--refresh`` is the only way to
move to a new snapshot, which is a reviewable diff rather than a silent drift.

## Why the conversion is not a formality

The suite is Turtle and this repository has no Turtle parser -- deliberately, because a Turtle parser
is larger than the ontology layer it would feed. So the conversion happens here, in Python, with
`rdflib`, and the committed artifact is N-Triples, which `packages/cortex-core/src/ontology/
ntriples.ts` parses exactly.

The conversion is done in this order, and each step is load-bearing:

1. Parse the Turtle into a graph.
2. Canonicalise blank-node labels by content, not by parse order. `rdflib` invents a fresh label per
   parse, so serialising the same file twice produces the same graph with different bytes. Two rounds
   of neighbourhood signatures give every blank node a label that is a function of the graph, which is
   what makes the committed hash mean "this graph" rather than "this run".
3. Sort the statement lines. N-Triples has no canonical order, and the parser sorts by term key
   anyway, but a committed file whose lines move around is a diff nobody can read.
4. Write one ``.nt`` per ``.ttl``, dropping only the directory manifests: a case file is its own
   manifest (``sht:dataGraph <>``), so the runner discovers cases by scanning, not by following
   ``mf:include``.

Run with no arguments to verify the committed snapshot. Run with ``--refresh`` to re-fetch.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import pathlib
import sys
import urllib.request
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:  # The runtime import is inside `rdflib()`; see the note there.
    from rdflib import BNode, Literal, URIRef

# `rdflib` is imported where it is used, not here. Three reasons, in order of how much they cost:
#
# 1. `tools/__tests__/test_tools_import_cleanly.py` imports every script in this directory from an
#    empty directory with no checkout, and it is right to: a module-level statement that can fail is a
#    script that cannot be tested on a runner. It failed on CI for exactly this import before the
#    accessor below existed.
# 2. The verification path -- no arguments -- does not parse RDF at all. It re-hashes the committed
#    `.nt` files and compares them with the manifest, so a user who only wants to check the fixture
#    does not need the dependency installed.
# 3. A missing optional dependency becomes an error message that names the install command, instead of
#    an import traceback at startup.
def rdflib() -> Any:
    """The `rdflib` module, with literal normalisation turned off."""
    try:
        import rdflib as module
    except ModuleNotFoundError as error:  # pragma: no cover - the message is the test
        raise SystemExit(
            "rdflib is required to convert the suite; install it with `pip install rdflib`"
        ) from error
    # Literals are the whole point of half these files, and `rdflib` normalises them by default: the
    # suite's `"none"^^xsd:boolean` -- deliberately not a boolean -- comes back as
    # `"false"^^xsd:boolean`, and the constraint it is written to exercise then has nothing to fail
    # on. The conversion has to be a re-serialisation, not a repair.
    module.NORMALIZE_LITERALS = False
    return module

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "tools" / "fixtures" / "shacl-core"
MANIFEST = FIXTURE / "manifest.json"

REPO = "w3c/data-shapes"
REF = "gh-pages"
PREFIX = "data-shapes-test-suite/tests/core/"
# The base IRI every document is parsed against. It is the suite's own publication address, not a
# scratch path, so `<>` in a case file resolves to a stable IRI and the fixture does not depend on
# where it was built. `sht:dataGraph <other-file>` then resolves to `base + "other-file"`, which is
# exactly how the runner maps a graph reference back to a committed `.nt` file.
BASE = "https://w3c.github.io/data-shapes/data-shapes-test-suite/tests/core/"
API = "https://api.github.com"


def token() -> str:
    value = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not value:
        raise SystemExit("GH_TOKEN is required to fetch the suite")
    return value


def get(url: str) -> Any:
    request = urllib.request.Request(
        url, headers={"Authorization": f"Bearer {token()}", "Accept": "application/vnd.github+json"}
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def sparql_escape(text: str) -> str:
    out = []
    for character in text:
        if character == "\\":
            out.append("\\\\")
        elif character == '"':
            out.append('\\"')
        elif character == "\n":
            out.append("\\n")
        elif character == "\r":
            out.append("\\r")
        elif character == "\t":
            out.append("\\t")
        else:
            out.append(character)
    return "".join(out)


def iri_text(term: URIRef) -> str:
    out = []
    for character in str(term):
        code = ord(character)
        if character in '<>"{}|^`\\' or code < 0x20:
            out.append(f"\\u{code:04X}" if code <= 0xFFFF else f"\\U{code:08X}")
        else:
            out.append(character)
    return "".join(out)


def term_raw(term: Any, labels: dict[BNode, str] | None) -> str:
    """One term as N-Triples, with blank nodes replaced by their canonical label."""
    module = rdflib()
    if isinstance(term, module.URIRef):
        return f"<{iri_text(term)}>"
    if isinstance(term, module.BNode):
        if labels is None:
            return "_:_"
        return f"_:{labels[term]}"
    if isinstance(term, module.Literal):
        body = f'"{sparql_escape(str(term))}"'
        if term.language:
            return f"{body}@{term.language.lower()}"
        datatype = term.datatype
        if datatype is None:
            return f"{body}^^<http://www.w3.org/2001/XMLSchema#string>"
        return f"{body}^^<{iri_text(datatype)}>"
    raise TypeError(f"unexpected term {term!r}")


def signatures(triples: list[tuple[Any, Any, Any]], rounds: int = 8) -> dict[BNode, str]:
    """Neighbourhood hashing: each round sees the previous round's labels of the neighbours.

    One round is not enough. Two blank nodes that differ only in what *their* neighbours point at are
    indistinguishable until the difference has propagated inwards, and one of these files has list
    nodes that need three rounds. Iterating to a fixed point costs microseconds on graphs this size,
    so the loop runs until the partition stops refining rather than to a constant somebody guessed.

    Two nodes that still collide are automorphic: every permutation of them produces the same set of
    statements, so the bytes are stable even though the labels are arbitrary. That is the reason the
    loop may stop with a collision instead of raising.
    """
    module = rdflib()
    nodes = sorted({node for triple in triples for node in triple if isinstance(node, module.BNode)}, key=str)

    def round_of(table: dict[BNode, str] | None) -> dict[BNode, str]:
        seen: dict[BNode, list[str]] = {node: [] for node in nodes}
        for subject, predicate, obj in triples:
            line = f"{term_raw(subject, table)} {term_raw(predicate, table)} {term_raw(obj, table)}"
            for node in (subject, obj):
                if isinstance(node, module.BNode):
                    seen[node].append(line)
        return {
            node: hashlib.sha256("\n".join(sorted(seen[node])).encode()).hexdigest() for node in nodes
        }

    current = round_of(None)
    for _ in range(rounds):
        following = round_of(current)
        if len(set(following.values())) == len(set(current.values())):
            return following
        current = following
    return current


def canonicalise(triples: list[tuple[Any, Any, Any]]) -> list[str]:
    hashed = signatures(triples)
    order = sorted(hashed, key=lambda node: (hashed[node], str(node)))
    labels: dict[BNode, str] = {}
    for index, node in enumerate(order):
        labels[node] = f"b{index}"
    # A remaining collision is an automorphic pair, and any assignment of labels to it yields the
    # same statement set; `signatures` explains why that keeps the bytes stable.
    lines = [f"{term_raw(s, labels)} {term_raw(p, labels)} {term_raw(o, labels)} ." for s, p, o in triples]
    return sorted(lines)


def convert(path: pathlib.Path, relative: str) -> tuple[str, int]:
    graph = rdflib().Graph()
    graph.parse(path, format="turtle", publicID=BASE + relative[: -len(".ttl")])
    lines = canonicalise(list(graph))
    text = "".join(f"{line}\n" for line in lines)
    return text, len(graph)


def fetch(ref: str | None) -> str:
    """Downloads every ``.ttl`` under the suite's core directory and returns the commit sha."""
    tree = get(f"{API}/repos/{REPO}/git/trees/{REF}?recursive=1")
    commit = get(f"{API}/repos/{REPO}/commits/{REF}")["sha"]
    blobs = [entry for entry in tree["tree"] if entry["type"] == "blob" and entry["path"].startswith(PREFIX)]
    for entry in blobs:
        relative = entry["path"][len(PREFIX) :]
        target = FIXTURE / "source" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = get(f"{API}/repos/{REPO}/git/blobs/{entry['sha']}")
        target.write_bytes(base64.b64decode(payload["content"]))
    return commit


def build() -> dict[str, Any]:
    source_root = FIXTURE / "source"
    files: dict[str, Any] = {}
    for ttl in sorted(source_root.rglob("*.ttl")):
        relative = ttl.relative_to(source_root).as_posix()
        text, size = convert(ttl, relative)
        target = FIXTURE / "nt" / relative.replace(".ttl", ".nt")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        files[relative] = {
            "statements": size,
            "blob": hashlib.sha1(ttl.read_bytes()).hexdigest(),
            "nt": hashlib.sha256(text.encode()).hexdigest(),
        }
    digest = hashlib.sha256(
        "\n".join(f"{name}\t{entry['nt']}" for name, entry in sorted(files.items())).encode()
    ).hexdigest()
    return {"files": files, "digest": digest}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="re-fetch the suite and rewrite the fixture")
    parser.add_argument(
        "--rebuild",
        action="store_true",
        help="re-convert the already-fetched sources without touching the network",
    )
    args = parser.parse_args(argv)

    if args.rebuild:
        manifest = build()
        previous = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {}
        manifest["source"] = previous.get("source", {})
        manifest["converted"] = {"tool": "tools/shacl-core-snapshot.py", "rdflib": __import__("rdflib").__version__}
        MANIFEST.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        print(f"wrote {len(manifest['files'])} files, digest {manifest['digest'][:16]}")
        return 0

    if args.refresh:
        commit = fetch(None)
        manifest = build()
        manifest["source"] = {
            "repository": REPO,
            "ref": REF,
            "commit": commit,
            "directory": PREFIX.rstrip("/"),
        }
        manifest["converted"] = {"tool": "tools/shacl-core-snapshot.py", "rdflib": __import__("rdflib").__version__}
        manifest["source"]["base"] = BASE
        MANIFEST.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        print(f"wrote {len(manifest['files'])} files, digest {manifest['digest'][:16]}")
        return 0

    if not MANIFEST.exists():
        raise SystemExit(f"{MANIFEST} is missing; run with --refresh")
    manifest = json.loads(MANIFEST.read_text())
    problems = []
    for name, entry in manifest["files"].items():
        target = FIXTURE / "nt" / name.replace(".ttl", ".nt")
        if not target.exists():
            problems.append(f"{name}: missing converted file")
            continue
        actual = hashlib.sha256(target.read_bytes()).hexdigest()
        if actual != entry["nt"]:
            problems.append(f"{name}: sha256 {actual[:12]} does not match the recorded {entry['nt'][:12]}")
    digest = hashlib.sha256(
        "\n".join(f"{name}\t{entry['nt']}" for name, entry in sorted(manifest["files"].items())).encode()
    ).hexdigest()
    if digest != manifest["digest"]:
        problems.append(f"digest {digest[:12]} does not match the recorded {manifest['digest'][:12]}")
    if problems:
        print("\n".join(problems), file=sys.stderr)
        return 1
    print(f"{len(manifest['files'])} files, digest {manifest['digest'][:16]}, snapshot {manifest['source']['commit'][:12]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
