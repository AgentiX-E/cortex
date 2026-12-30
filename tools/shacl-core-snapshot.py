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

def oxigraph() -> Any:
    """The `pyoxigraph` module, for RDF 1.2 Turtle that `rdflib` cannot parse.

    RDF 1.2 adds triple terms `<<( s p o )>>`, annotation syntax `{| ... |}` and directional
    language tags `@lang--ltr`. `rdflib 7.x` rejects all three, so the converter falls back to
    `pyoxigraph`, whose Turtle parser implements RDF 1.2. Imported lazily for the same reasons as
    `rdflib`: the verification path parses nothing and a clean runner without it must still be able
    to print usage.
    """
    try:
        import pyoxigraph as module
    except ModuleNotFoundError as error:  # pragma: no cover - the message is the test
        raise RuntimeError(
            "pyoxigraph is required to convert RDF 1.2 Turtle; install it with `pip install pyoxigraph`"
        ) from error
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
    # The SHACL 1.0 SPARQL extension suite: `sh:sparql` constraints, pre-binding restrictions and the
    # custom constraint components built on `sh:validator`. It lives beside the core suite, shares
    # its publication conventions, and is a third fixture because its reading needs a query port
    # rather than a different converter.
    "sparql": {
        "prefix": "data-shapes-test-suite/tests/sparql/",
        "base": "https://w3c.github.io/data-shapes/data-shapes-test-suite/tests/sparql/",
        "fixture": "shacl-sparql",
    },
    # The SHACL 1.2 node-expression suite: `sht:EvalNodeExpr` entries that evaluate a `shnex:` or
    # `sparql:` expression and compare the output node list, plus the `sh:expression` and
    # `sh:nodeByExpression` validation cases. It is a fourth fixture because its cases are read by
    # a different runner branch, not because its files convert differently.
    "nodeexpr": {
        "prefix": "shacl12-test-suite/tests/node-expr/",
        "base": "https://w3c.github.io/data-shapes/shacl12-test-suite/tests/node-expr/",
        "fixture": "shacl12-node-expr",
    },
    # The SHACL 1.2 inference-rules suite: `sht:Infer` entries that execute a shapes graph's rules
    # (`sh:SPARQLRule`, `sh:TripleRule`, rule sets, layers) and compare the inferred triples, plus
    # `sht:Validate` entries that check `sh:entailment` with `sh:RulesEntailment` or a rule set.
    "rules": {
        "prefix": "shacl12-test-suite/tests/inference-rules/",
        "base": "https://w3c.github.io/data-shapes/shacl12-test-suite/tests/inference-rules/",
        "fixture": "shacl12-inference-rules",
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


XSD_STRING = "http://www.w3.org/2001/XMLSchema#string"
RDF_DIR_LANG_STRING = "http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString"


def iri_text(value: str) -> str:
    out = []
    for character in value:
        code = ord(character)
        if character in '<>"{}|^`\\' or code < 0x20:
            out.append(f"\\u{code:04X}" if code <= 0xFFFF else f"\\U{code:08X}")
        else:
            out.append(character)
    return "".join(out)


# A term is a tuple so rdflib and pyoxigraph terms canonicalise through one code path:
#   ('iri', value)
#   ('blank', document-local label)
#   ('literal', lexical, datatype or None, language or None, direction or None)
#   ('triple', subject, predicate, object)
def from_rdflib_term(term: Any) -> tuple[Any, ...]:
    module = rdflib()
    if isinstance(term, module.URIRef):
        return ("iri", str(term))
    if isinstance(term, module.BNode):
        return ("blank", str(term))
    if isinstance(term, module.Literal):
        datatype = None if term.datatype is None else str(term.datatype)
        language = None if term.language is None else term.language.lower()
        return ("literal", str(term), datatype, language, None)
    raise TypeError(f"unexpected term {term!r}")


def from_ox_term(module: Any, term: Any) -> tuple[Any, ...]:
    if isinstance(term, module.NamedNode):
        return ("iri", str(term.value))
    if isinstance(term, module.BlankNode):
        return ("blank", str(term.value))
    if isinstance(term, module.Triple):
        return (
            "triple",
            from_ox_term(module, term.subject),
            from_ox_term(module, term.predicate),
            from_ox_term(module, term.object),
        )
    if isinstance(term, module.Literal):
        value = str(term.value)
        language = getattr(term, "language", None)
        direction = getattr(term, "direction", None)
        if direction is not None:
            return ("literal", value, RDF_DIR_LANG_STRING, language.lower() if language else None, str(direction).lower())
        if language is not None:
            return ("literal", value, None, language.lower(), None)
        datatype = getattr(term, "datatype", None)
        return ("literal", value, None if datatype is None else str(datatype.value), None, None)
    raise TypeError(f"unexpected term {term!r}")


def term_raw(term: tuple[Any, ...], labels: dict[str, str] | None) -> str:
    """One term as N-Triples (RDF 1.2 for triple terms and directional language tags)."""
    kind = term[0]
    if kind == "iri":
        return f"<{iri_text(term[1])}>"
    if kind == "blank":
        if labels is None:
            return "_:_"
        return f"_:{labels[term[1]]}"
    if kind == "literal":
        _, value, datatype, language, direction = term
        body = f'"{sparql_escape(value)}"'
        if language:
            suffix = f"--{direction}" if direction else ""
            return f"{body}@{language.lower()}{suffix}"
        if datatype is None:
            return f"{body}^^<{XSD_STRING}>"
        return f"{body}^^<{iri_text(datatype)}>"
    if kind == "triple":
        return (
            f"<<( {term_raw(term[1], labels)} {term_raw(term[2], labels)} "
            f"{term_raw(term[3], labels)} )>>"
        )
    raise TypeError(f"unexpected term {term!r}")


def blank_keys(term: tuple[Any, ...], into: set[str]) -> None:
    if term[0] == "blank":
        into.add(term[1])
    elif term[0] == "triple":
        blank_keys(term[1], into)
        blank_keys(term[2], into)
        blank_keys(term[3], into)


def signatures(triples: list[tuple[Any, ...]], rounds: int = 8) -> dict[str, str]:
    """Neighbourhood hashing: each round sees the previous round's labels of the neighbours.

    One round is not enough. Two blank nodes that differ only in what *their* neighbours point at are
    indistinguishable until the difference has propagated inwards, and one of these files has list
    nodes that need three rounds. Iterating to a fixed point costs microseconds on graphs this size,
    so the loop runs until the partition stops refining rather than to a constant somebody guessed.

    Two nodes that still collide are automorphic: every permutation of them produces the same set of
    statements, so the bytes are stable even though the labels are arbitrary. That is the reason the
    loop may stop with a collision instead of raising.
    """
    nodes: set[str] = set()
    for triple in triples:
        for term in triple:
            blank_keys(term, nodes)
    ordered = sorted(nodes)

    def note(term: tuple[Any, ...], line: str, seen: dict[str, list[str]]) -> None:
        if term[0] == "blank":
            seen[term[1]].append(line)
        elif term[0] == "triple":
            note(term[1], line, seen)
            note(term[2], line, seen)
            note(term[3], line, seen)

    def round_of(table: dict[str, str] | None) -> dict[str, str]:
        seen: dict[str, list[str]] = {node: [] for node in ordered}
        for subject, predicate, obj in triples:
            line = f"{term_raw(subject, table)} {term_raw(predicate, table)} {term_raw(obj, table)}"
            note(subject, line, seen)
            note(obj, line, seen)
        return {
            node: hashlib.sha256("\n".join(sorted(seen[node])).encode()).hexdigest() for node in ordered
        }

    current = round_of(None)
    for _ in range(rounds):
        following = round_of(current)
        if len(set(following.values())) == len(set(current.values())):
            return following
        current = following
    return current


def canonicalise(triples: list[tuple[Any, ...]]) -> list[str]:
    hashed = signatures(triples)
    order = sorted(hashed, key=lambda node: (hashed[node], str(node)))
    labels = {node: f"b{index}" for index, node in enumerate(order)}
    # A remaining collision is an automorphic pair, and any assignment of labels to it yields the
    # same statement set; `signatures` explains why that keeps the bytes stable.
    lines = [f"{term_raw(s, labels)} {term_raw(p, labels)} {term_raw(o, labels)} ." for s, p, o in triples]
    return sorted(lines)


def convert_rdf12(path: pathlib.Path, public: str) -> list[tuple[Any, ...]]:
    """Parse RDF 1.2 Turtle (triple terms, annotations, directional tags) with pyoxigraph."""
    module = oxigraph()
    store = module.Store()
    store.load(path.read_bytes(), module.RdfFormat.TURTLE, base_iri=public)
    return [
        tuple(from_ox_term(module, term) for term in (quad.subject, quad.predicate, quad.object))
        for quad in store
    ]


def convert(path: pathlib.Path, relative: str, base: str) -> tuple[str, int]:
    public = base + relative[: -len(".ttl")]
    try:
        graph = rdflib().Graph()
        graph.parse(path, format="turtle", publicID=public)
        triples = [tuple(from_rdflib_term(term) for term in triple) for triple in graph]
        size = len(graph)
    except Exception as error:
        # RDF 1.2 syntax is the known reason rdflib refuses a file; a file that is genuinely broken
        # fails in pyoxigraph too, and the original error is then the one reported.
        try:
            triples = convert_rdf12(path, public)
        except Exception:
            raise error from None
        size = len(triples)
    lines = canonicalise(triples)
    text = "".join(f"{line}\n" for line in lines)
    return text, size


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


def converter_versions() -> dict[str, str]:
    """The parsers used for this snapshot, recorded in the manifest.

    `pyoxigraph` is listed only when installed because it is the fallback for RDF 1.2 syntax; the
    187 RDF 1.1 files are still converted by `rdflib` alone.
    """
    versions = {"tool": "tools/shacl-core-snapshot.py", "rdflib": __import__("rdflib").__version__}
    try:
        import pyoxigraph
    except ModuleNotFoundError:  # pragma: no cover - present in the dev toolchain
        return versions
    return {**versions, "pyoxigraph": pyoxigraph.__version__}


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
        manifest["converted"] = converter_versions()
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
        manifest["converted"] = converter_versions()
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
