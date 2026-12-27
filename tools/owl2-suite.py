#!/usr/bin/env python3
"""W3C OWL 2 test-suite reading for the `cortex-io` OWL Functional-Style decoder.

The unit tests pin hand-written vectors; this tool answers "how does the decoder do on the
industry's own suite?". It reads the official OWL 2 test-suite manifest
(`https://www.w3.org/2009/11/owl-test/all.rdf`) and compares, through `rdflib`:

- every test case carrying an `fsPremiseOntology`, `fsConclusionOntology` or
  `fsNonConclusionOntology` literal is fed to the built `owl-functional` decoder through
  `createBuiltinRegistry().resolve('owl-functional', '1')`;
- when the same case carries the matching `rdfXml*Ontology` literal, the decoded graph must be
  isomorphic to that RDF/XML graph. The suite's RDF/XML files are serializations written by the
  OWL API, so two serialization artifacts are normalised on both sides before comparing:
  `rdf:type rdf:List` assertions inside collection nodes (not produced by the normative mapping)
  and `owl:distinctMembers` on `owl:AllDifferent` (Table 1 of "OWL 2 Mapping to RDF Graphs" emits
  `owl:members` for `DifferentIndividuals` of arity above two; the legacy predicate stays
  accepted by the RDF-based semantics);
- when a case has no RDF/XML counterpart the document is still decoded and counted under
  `parseOnly`, so the parse denominator is the whole manifest rather than only the compared rows.

A handful of shipped cases disagree with their own RDF/XML oracle for reasons in the test data
rather than in the decoder. Each is listed in `KNOWN_SUITE_DEFECTS` with the concrete defect, so
`failed` stays the count of unexplained mismatches (target: zero) and the suite defect trail stays
auditable.

The manifest is located through `--manifest`, `W3C_OWL2_TESTS`, `/tmp/owl-all.rdf`, a fixture in
`tools/fixtures`, or a download; when none is available the caller is told so by name.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from collections import Counter
from pathlib import Path

import rdflib
from rdflib import BNode, Graph, Literal, Namespace, URIRef
from rdflib.compare import isomorphic

REPO = Path(__file__).resolve().parents[1]
ARCHIVE = 'https://www.w3.org/2009/11/owl-test/all.rdf'
REFERENCE = 'https://www.w3.org/2009/11/owl-test/'

NS_TEST = Namespace('http://www.w3.org/2007/OWL/testOntology#')
NS_RDF = Namespace('http://www.w3.org/1999/02/22-rdf-syntax-ns#')
NS_OWL = Namespace('http://www.w3.org/2002/07/owl#')

#: Ontology literal properties of a test case, in the order they are reported.
KINDS = (
    ('premise', NS_TEST.fsPremiseOntology, NS_TEST.rdfXmlPremiseOntology),
    ('conclusion', NS_TEST.fsConclusionOntology, NS_TEST.rdfXmlConclusionOntology),
    ('nonconclusion', NS_TEST.fsNonConclusionOntology, NS_TEST.rdfXmlNonConclusionOntology),
)

#: Shipped cases whose FS literal and RDF/XML literal disagree, keyed `id/kind`.
KNOWN_SUITE_DEFECTS = {
    'New-2DFeature-2DKeys-2D007/premise': 'rdfXmlPremiseOntology omits SubClassOf(:Man :Person) stated by fsPremiseOntology',
    'New-2DFeature-2DKeys-2D007/nonconclusion': 'rdfXmlNonConclusionOntology adds Declaration(Class(:Man)) absent from fsNonConclusionOntology',
    'New-2DFeature-2DObjectPropertyChain-2D001/conclusion': 'rdfXmlConclusionOntology omits Declaration(ObjectProperty(:hasAunt)) stated by fsConclusionOntology',
    'New-2DFeature-2DObjectQCR-2D001/premise': 'rdfXmlPremiseOntology states owl:differentFrom with its two individuals in reverse order',
    'New-2DFeature-2DRational-2D002/premise': 'rdfXmlPremiseOntology list terminator is rdf-syntax-ns# instead of rdf-syntax-ns#nil',
    'New-2DFeature-2DRational-2D003/premise': 'rdfXmlPremiseOntology list terminator is rdf-syntax-ns# instead of rdf-syntax-ns#nil',
    'FS2RDF-2Dliterals-2Dar/premise': 'rdfXmlPremiseOntology embeds an unescaped rdf:XMLLiteral that rdflib cannot parse',
}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const encoder = new TextEncoder();
const out = jobs.map((job) => {
  const resolved = registry.resolve(job.formatId, '1');
  if (!resolved.ok) return { key: job.key, resolveFailure: resolved.refusal };
  const blob = { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes: encoder.encode(job.text) };
  const outcome = resolved.value.decoder.decode(blob, { sourceHash: 'h', graph: 'g' });
  return {
    key: job.key,
    refusals: outcome.refusals.map((r) => ({ reason: r.reason, detail: r.detail })),
    labels: outcome.chunks.map((chunk) => chunk.labels ?? {}),
  };
});
process.stdout.write(JSON.stringify(out));
"""


def parse_manifest(path: Path) -> list[dict]:
    """Read the suite manifest into one row per ontology literal, in case-id order."""
    graph = Graph().parse(path, format='xml')
    rows: list[dict] = []
    for case in set(graph.subjects(NS_RDF.type, NS_TEST.TestCase)):
        ident = str(case).rsplit('/', 1)[-1]
        for kind, fs_property, ref_property in KINDS:
            fs_value = graph.value(case, fs_property)
            if fs_value is None:
                continue
            ref_value = graph.value(case, ref_property)
            rows.append(
                {
                    'id': ident,
                    'kind': kind,
                    'key': f'{ident}/{kind}',
                    'fs': str(fs_value),
                    'rdfXml': None if ref_value is None else str(ref_value),
                }
            )
    rows.sort(key=lambda row: row['key'])
    return rows


def locate_manifest(explicit: str | None = None) -> Path | None:
    """Find the OWL 2 test-suite manifest: explicit, env, /tmp, fixture, then download."""
    candidates = [
        explicit,
        os.environ.get('W3C_OWL2_TESTS'),
        '/tmp/owl-all.rdf',
        str(REPO / 'tools' / 'fixtures' / 'owl2-suite' / 'all.rdf'),
    ]
    for candidate in candidates:
        if candidate:
            path = Path(candidate)
            if path.is_file():
                return path
    cache = Path(tempfile.gettempdir()) / 'cortex-w3c-owl2-suite' / 'all.rdf'
    if cache.is_file():
        return cache
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(ARCHIVE, timeout=30) as response:
            cache.write_bytes(response.read())
        return cache
    except Exception:
        return None


def object_of(labels: dict) -> URIRef | BNode | Literal:
    kind = labels.get('objectKind')
    value = labels.get('object', '')
    if kind == 'iri':
        return URIRef(value)
    if kind == 'blank':
        return BNode(value[2:] if value.startswith('_:') else value)
    datatype = labels.get('objectDatatype')
    if datatype is not None:
        return Literal(value, datatype=URIRef(datatype))
    language = labels.get('objectLanguage')
    if language is not None:
        return Literal(value, lang=language)
    return Literal(value)


def subject_of(text: str) -> URIRef | BNode:
    if text.startswith('_:'):
        return BNode(text[2:])
    return URIRef(text)


def graph_of_labels(labels_list: list[dict], *, normalize: bool = True) -> Graph:
    """Build an `rdflib` graph from decoder labels; `normalize=False` keeps literal lexical forms."""
    previous = rdflib.NORMALIZE_LITERALS
    rdflib.NORMALIZE_LITERALS = normalize
    try:
        graph = Graph()
        for labels in labels_list:
            graph.add(
                (
                    subject_of(labels['subject']),
                    URIRef(labels['predicate']),
                    object_of(labels),
                )
            )
        return graph
    finally:
        rdflib.NORMALIZE_LITERALS = previous


def normalise_serialization_artifacts(graph: Graph) -> None:
    """Drop OWL API serialization artifacts that the normative RDF mapping does not state."""
    for triple in list(graph.triples((None, NS_RDF.type, NS_RDF.List))):
        graph.remove(triple)
    for subject, _, items in list(graph.triples((None, NS_OWL.distinctMembers, None))):
        graph.remove((subject, NS_OWL.distinctMembers, items))
        graph.add((subject, NS_OWL.members, items))


def reference_graph(text: str) -> Graph | None:
    graph = Graph()
    try:
        graph.parse(data=text, format='xml')
    except Exception:
        return None
    normalise_serialization_artifacts(graph)
    return graph


def check_case(row: dict, decoded: dict) -> tuple[str, str]:
    """Verdict for one decoded ontology literal: `pass`, `parse`, `defect`, or `fail`."""
    if 'resolveFailure' in decoded or any(
        refusal['reason'] == 'decode-failed' for refusal in decoded.get('refusals', [])
    ):
        return 'fail', 'decode-failed'
    if row['rdfXml'] is None:
        return 'parse', 'no-rdf-reference'
    reference = reference_graph(row['rdfXml'])
    if reference is None:
        if row['key'] in KNOWN_SUITE_DEFECTS:
            return 'defect', 'reference-parse-error'
        return 'fail', 'reference-parse-error'
    for normalize in (True, False):
        ours = graph_of_labels(decoded['labels'], normalize=normalize)
        normalise_serialization_artifacts(ours)
        if isomorphic(ours, reference):
            return 'pass', 'ok'
    if row['key'] in KNOWN_SUITE_DEFECTS:
        return 'defect', 'known-suite-defect'
    return 'fail', 'graph-diff'


def run_node(rows: list[dict]) -> dict[str, dict]:
    jobs = [
        {
            'key': row['key'],
            'formatId': 'owl-functional',
            'uri': f"https://www.w3.org/2009/11/owl-test/{row['key']}.ofn",
            'text': row['fs'],
        }
        for row in rows
    ]
    done = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=json.dumps(jobs),
        capture_output=True,
        text=True,
        timeout=600,
    )
    if done.returncode != 0:
        raise RuntimeError(f'node driver failed ({done.returncode}): {done.stderr[:2000]}')
    return {row['key']: row for row in json.loads(done.stdout)}


def build_reading(manifest: Path) -> dict:
    rows = parse_manifest(manifest)
    decoded_rows = run_node(rows)
    outcomes: dict[str, str] = {}
    reasons: dict[str, str] = {}
    defects: list[dict] = []
    failures: dict[str, dict] = {}
    for row in rows:
        outcome, reason = check_case(row, decoded_rows[row['key']])
        outcomes[row['key']] = outcome
        reasons[row['key']] = reason
        if outcome == 'defect':
            defects.append(
                {'key': row['key'], 'reason': reason, 'detail': KNOWN_SUITE_DEFECTS[row['key']]}
            )
        if outcome == 'fail':
            bucket = failures.setdefault(reason, {'count': 0, 'samples': []})
            bucket['count'] += 1
            if len(bucket['samples']) < 5:
                bucket['samples'].append(row['key'])
    compared = [row for row in rows if row['rdfXml'] is not None]
    by_kind = {}
    for kind, _, _ in KINDS:
        bucket = [row for row in rows if row['kind'] == kind]
        compared_bucket = [row for row in bucket if row['rdfXml'] is not None]
        by_kind[kind] = {
            'total': len(bucket),
            'withReference': len(compared_bucket),
            'passed': sum(1 for row in compared_bucket if outcomes[row['key']] == 'pass'),
            'knownDefects': sum(1 for row in compared_bucket if outcomes[row['key']] == 'defect'),
            'parsedNoReference': sum(1 for row in bucket if outcomes[row['key']] == 'parse'),
        }
    passed = sum(1 for outcome in outcomes.values() if outcome == 'pass')
    return {
        'source': 'w3c/owl2-test OWL 2 test suite manifest (all.rdf)',
        'reference': REFERENCE,
        'decoder': 'owl-functional',
        'scope': {
            'ontologyLiterals': len(rows),
            'compared': len(compared),
            'parseOnly': len(rows) - len(compared),
            'kinds': list(kind for kind, _, _ in KINDS),
        },
        'total': len(compared),
        'passed': passed,
        'failed': len(compared) - passed - len(defects),
        'knownSuiteDefects': {'count': len(defects), 'cases': sorted(defects, key=lambda d: d['key'])},
        'parseOnly': {
            'total': len(rows) - len(compared),
            'decoded': sum(1 for outcome in outcomes.values() if outcome != 'fail'),
            'refused': sum(1 for outcome in outcomes.values() if outcome == 'fail'),
        },
        'byKind': by_kind,
        'failures': failures,
        'normalisation': [
            'rdf:type rdf:List assertions dropped from both graphs (OWL API serialization artifact)',
            'owl:distinctMembers on owl:AllDifferent rewritten to owl:members before comparing',
        ],
    }


def render(reading: dict) -> str:
    lines = ['W3C OWL 2 suite reading (cortex-io owl-functional decoder vs RDF/XML oracles)']
    lines.append(
        f'  compared {reading["passed"]}/{reading["total"]} '
        f'(known suite defects {reading["knownSuiteDefects"]["count"]}, '
        f'failed {reading["failed"]})'
    )
    lines.append(
        f'  parsed {reading["parseOnly"]["decoded"]}/{reading["scope"]["ontologyLiterals"]} '
        f'ontology literals; parse-only rows {reading["parseOnly"]["total"]}'
    )
    for kind, row in reading['byKind'].items():
        lines.append(
            f'  {kind:<14} total {row["total"]:>4} '
            f'compared {row["withReference"]:>3} passed {row["passed"]:>3} '
            f'defects {row["knownDefects"]:>2}'
        )
    for defect in reading['knownSuiteDefects']['cases']:
        lines.append(f'  suite defect {defect["key"]}: {defect["detail"]}')
    for reason, cluster in reading['failures'].items():
        lines.append(f'  fail {reason}: {cluster["count"]} ({", ".join(cluster["samples"])})')
    return '\n'.join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--manifest', help='path to the OWL 2 test-suite manifest (all.rdf)')
    parser.add_argument('--write', help='write the reading JSON to this path')
    parser.add_argument('--json', action='store_true', help='print the reading JSON instead of text')
    args = parser.parse_args(argv)
    manifest = locate_manifest(args.manifest)
    if manifest is None:
        print(
            'the W3C OWL 2 test-suite manifest is not available: set W3C_OWL2_TESTS, place it at '
            '/tmp/owl-all.rdf or allow the download from w3.org',
            file=sys.stderr,
        )
        return 2
    reading = build_reading(manifest)
    text = json.dumps(reading, indent=2, sort_keys=True) + '\n'
    if args.write:
        Path(args.write).write_text(text, encoding='utf-8')
    if args.json:
        sys.stdout.write(text)
    else:
        print(render(reading))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
