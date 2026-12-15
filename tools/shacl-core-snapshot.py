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
import urllib.error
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

REPO = "w3c/data-shapes"
REF = "gh-pages"
API = "https://api.github.com"

# Two suites, one converter. `core` is the SHACL 1.0 Core suite that the published 98/98 reading
# was taken on; `core12` is the SHACL 1.2 Core suite that the Data Shapes Working Group now
# maintains under its own directory. Each suite has its own publication base IRI, which is what
# makes `<>` and `sht:dataGraph <other-file>` resolve to the files of that suite and not to a
# scratch path, and its own committed fixture directory, so the 1.0 reading cannot be replaced by a
# 1.2 refresh by accident.
SUITES: dict[str, dict[str, str]] = {
    "core": {
        "prefix": "data-shapes-test-suite/tests/core/",
        "base": "https://w3c.github.io/data-shapes/data-shapes-test-suite/tests/core/",
        "fixture": "shacl-core",
    },
    "core12": {
        "prefix": "shacl12-test-suite/tests/core/",
        "base": "https://w3c.github.io/data-shapes/shacl12-test-suite/tests/core/",
        "fixture": "shacl12-core",
    },
}
DEFAULT_SUITE = "core"


def token() -> str:
    value = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not value:
        raise SystemExit("GH_TOKEN is required to fetch the suite")
    return value


def get(url: str) -> Any:
    # The tree call for a large repository can be cut short by a proxy, which surfaces as
    # IncompleteRead rather than an HTTP status. Retrying the identical request is safe because GET
    # is read-only; a hard HTTP error is not retried.
    import time

    request = urllib.request.Request(
        url, headers={"Authorization": f"Bearer {token()}", "Accept": "application/vnd.github+json"}
    )
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                return json.load(response)
        except (urllib.error.HTTPError, ValueError):
            raise
        except Exception:
            if attempt == 4:
                raise
            time.sleep(2 * (attempt + 1))
    raise SystemExit(f"exhausted retries for {url}")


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


def convert(path: pathlib.Path, relative: str, base: str) -> tuple[str, int]:
    graph = rdflib().Graph()
    graph.parse(path, format="turtle", publicID=base + relative[: -len(".ttl")])
    lines = canonicalise(list(graph))
    text = "".join(f"{line}\n" for line in lines)
    return text, len(graph)


def fetch(ref: str | None, prefix: str, fixture: pathlib.Path) -> str:
    """Downloads every ``.ttl`` under the suite's core directory and returns the commit sha."""
    tree = get(f"{API}/repos/{REPO}/git/trees/{REF}?recursive=1")
    commit = get(f"{API}/repos/{REPO}/commits/{REF}")["sha"]
    blobs = [entry for entry in tree["tree"] if entry["type"] == "blob" and entry["path"].startswith(prefix)]
    if not blobs:
        raise SystemExit(f"no files under {prefix} in {REPO}@{REF}")
    for entry in blobs:
        relative = entry["path"][len(prefix) :]
        target = fixture / "source" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = get(f"{API}/repos/{REPO}/git/blobs/{entry['sha']}")
        target.write_bytes(base64.b64decode(payload["content"]))
    return commit


def build(fixture: pathlib.Path, base: str) -> dict[str, Any]:
    source_root = fixture / "source"
    files: dict[str, Any] = {}
    unconvertible: dict[str, Any] = {}
    for ttl in sorted(source_root.rglob("*.ttl")):
        relative = ttl.relative_to(source_root).as_posix()
        try:
            text, size = convert(ttl, relative, base)
        except Exception as error:  # reported, never silently skipped
            unconvertible[relative] = {
                "blob": hashlib.sha1(ttl.read_bytes()).hexdigest(),
                "error": str(error).splitlines()[0][:160],
            }
            continue
        target = fixture / "nt" / relative.replace(".ttl", ".nt")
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
    result: dict[str, Any] = {"files": files, "digest": digest}
    if unconvertible:
        result["unconvertible"] = unconvertible
    return result


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--suite",
        choices=sorted(SUITES),
        default=DEFAULT_SUITE,
        help="which W3C suite to snapshot (core: SHACL 1.0 Core, core12: SHACL 1.2 Core)",
    )
    parser.add_argument("--refresh", action="store_true", help="re-fetch the suite and rewrite the fixture")
    parser.add_argument(
        "--rebuild",
        action="store_true",
        help="re-convert the already-fetched sources without touching the network",
    )
    args = parser.parse_args(argv)
    suite = SUITES[args.suite]
    fixture = ROOT / "tools" / "fixtures" / suite["fixture"]
    manifest_path = fixture / "manifest.json"
    prefix = suite["prefix"]
    base = suite["base"]

    if args.rebuild:
        manifest = build(fixture, base)
        previous = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
        manifest["source"] = previous.get("source", {})
        manifest["converted"] = {"tool": "tools/shacl-core-snapshot.py", "rdflib": __import__("rdflib").__version__}
        manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        print(f"wrote {len(manifest['files'])} files, digest {manifest['digest'][:16]}")
        return 0

    if args.refresh:
        commit = fetch(None, prefix, fixture)
        manifest = build(fixture, base)
        manifest["source"] = {
            "repository": REPO,
            "ref": REF,
            "commit": commit,
            "directory": prefix.rstrip("/"),
            "base": base,
            "suite": args.suite,
        }
        manifest["converted"] = {"tool": "tools/shacl-core-snapshot.py", "rdflib": __import__("rdflib").__version__}
        manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True) + "\n", encoding="utf-8")
        print(f"wrote {len(manifest['files'])} files, digest {manifest['digest'][:16]}")
        return 0

    if not manifest_path.exists():
        raise SystemExit(f"{manifest_path} is missing; run with --refresh")
    manifest = json.loads(manifest_path.read_text())
    problems = []
    for name, entry in manifest["files"].items():
        target = fixture / "nt" / name.replace(".ttl", ".nt")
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
    unconvertible = manifest.get("unconvertible", {})
    suffix = f", {len(unconvertible)} not converted (see manifest)" if unconvertible else ""
    print(
        f"{args.suite}: {len(manifest['files'])} files, digest {manifest['digest'][:16]}, "
        f"snapshot {manifest['source']['commit'][:12]}{suffix}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
