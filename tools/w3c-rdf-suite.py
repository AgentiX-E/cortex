#!/usr/bin/env python3
"""W3C RDF 1.1 test-suite reading for the product-side RDF codecs.

The unit suites pin the bytes of hand-picked vectors and `test_export_interop.py` crosses the
production boundary with `rdflib`. Neither answers the question "how does the decoder or the
serialiser behave on the industry's own suite?". This tool reads the official `w3c/rdf-tests`
`rdf/rdf11` manifests and produces one JSON reading with two sections:

- **decoding**: every positive, negative and eval case of `rdf-turtle`, `rdf-n-triples`,
  `rdf-n-quads` and `rdf-trig` is fed to the matching `cortex-io` decoder through the built
  `dist`. A positive case passes when no `decode-failed` refusal is reported (an `empty` refusal on
  an empty or comment-only document is syntax-valid and counted separately); a negative case
  passes when at least one refusal is reported; an eval case passes when it decodes without hard
  refusals and the reconstructed graph (or dataset) is isomorphic to the manifest's expected result.
- **export**: every eval result file of all five suites (including `rdf-xml`) is converted by
  `cortex-playground`'s `convertUpload` into an export input and written as the six RDF syntaxes
  (`turtle`, `ntriples`, `nquads`, `trig`, `rdfxml`, `jsonld`), then each output is parsed back by
  `rdflib` and compared with the original graph.

The reading is a measurement, not a compliance claim: the decoders document a subset syntax, and
every failure cluster is reported with counts and example ids so the next round has its fix list.
The suite is located through `W3C_RDF_TESTS`, `/tmp/rdf-tests-main`, a checkout inside `tools/`,
or a tarball download; when none is available the caller is told so by name.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from collections import Counter
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import url2pathname

import rdflib
from rdflib import BNode, Dataset, Graph, Literal, Namespace, URIRef
from rdflib.compare import isomorphic, to_canonical_graph

REPO = Path(__file__).resolve().parents[1]
ARCHIVE = 'https://codeload.github.com/w3c/rdf-tests/tar.gz/refs/heads/main'
MANIFEST_BASE = 'https://w3c.github.io/rdf-tests/rdf/rdf11/'

MF = Namespace('http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#')
RDF = Namespace('http://www.w3.org/1999/02/22-rdf-syntax-ns#')
XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string'

#: `(suite directory, ingestion decoder)` for every RDF 1.1 syntax suite in `w3c/rdf-tests`.
SUITES = (
    ('rdf-turtle', 'turtle'),
    ('rdf-n-triples', 'ntriples'),
    ('rdf-n-quads', 'nquads'),
    ('rdf-trig', 'trig'),
    ('rdf-xml', 'rdfxml'),
)
EXPORT_FORMATS = ('turtle', 'ntriples', 'nquads', 'trig', 'rdfxml', 'jsonld')
DATASET_FORMATS = ('nquads', 'trig')
FAILURE_SAMPLES = 5

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { nquadsAdapter, ntriplesAdapter, rdfxmlAdapter, trigAdapter, turtleAdapter } from './packages/cortex-io/dist/index.js';
import { convertUpload } from './packages/cortex-playground/dist/index.js';
import { exportKnowledge } from './packages/cortex-io/dist/index.js';

const adapters = { ntriples: ntriplesAdapter, nquads: nquadsAdapter, turtle: turtleAdapter, trig: trigAdapter, rdfxml: rdfxmlAdapter };
const FORMATS = ['turtle', 'ntriples', 'nquads', 'trig', 'rdfxml', 'jsonld'];
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const decode = (jobs.decode ?? []).map((job) => {
  const bytes = new Uint8Array(readFileSync(job.path));
  const adapter = adapters[job.format];
  const outcome = adapter.decoder.decode(
    { ref: { uri: job.base, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  return {
    id: job.id,
    refusals: outcome.refusals.map((refusal) => ({ reason: refusal.reason, detail: refusal.detail })),
    labels: job.labels ? outcome.chunks.map((chunk) => chunk.labels ?? {}) : [],
  };
});
const roundtrip = await Promise.all(
  (jobs.roundtrip ?? []).map(async (job) => {
    const bytes = new Uint8Array(readFileSync(job.path));
    const reading = await convertUpload(job.path, bytes);
    const outputs = {};
    if (!reading.ok) {
      outputs.error = reading.refusals.map((r) => `${r.reason}: ${r.detail}`).join('; ');
    } else if (reading.input.kind !== 'graph') {
      outputs.error = `converted to ${reading.input.kind}`;
    } else {
      for (const format of FORMATS) {
        try {
          outputs[format] = exportKnowledge(reading.input, format).text;
        } catch (error) {
          outputs[format] = { error: String(error && error.message ? error.message : error) };
        }
      }
    }
    return { id: job.id, outputs };
  }),
);
process.stdout.write(JSON.stringify({ decode, roundtrip }));
"""


def _uri_path(uri: URIRef) -> Path:
    return Path(url2pathname(urlparse(str(uri)).path))


def read_manifest(path: Path) -> list[dict]:
    """Read one manifest into flat cases: `{id, kind, action, result, base}`."""
    graph = Graph().parse(path, format='turtle')
    manifest = URIRef(path.resolve().as_uri())
    assumed = graph.value(manifest, MF.assumedTestBase)
    base = str(assumed) if assumed is not None else f'{MANIFEST_BASE}{path.parent.name}/'
    cases: list[dict] = []
    node = graph.value(manifest, MF.entries)
    while node is not None and node != RDF.nil:
        entry = graph.value(node, RDF.first)
        if entry is not None:
            type_name = str(graph.value(entry, RDF.type) or '').rsplit('#', 1)[-1]
            if type_name.endswith('Eval'):
                kind = 'eval'
            elif type_name.endswith('PositiveSyntax'):
                kind = 'positive'
            elif type_name.endswith('NegativeSyntax'):
                kind = 'negative'
            else:
                raise ValueError(f'unknown test type {type_name!r} for {entry}')
            action = graph.value(entry, MF.action)
            result = graph.value(entry, MF.result)
            action_path = _uri_path(action) if isinstance(action, URIRef) else None
            relative = (
                action_path.relative_to(path.parent).as_posix() if action_path is not None else None
            )
            cases.append(
                {
                    # The fragment is unique in a manifest; two Turtle/TriG cases share an mf:name.
                    'id': str(entry).rsplit('#', 1)[-1],
                    'name': str(graph.value(entry, MF.name) or str(entry).rsplit('#', 1)[-1]),
                    'kind': kind,
                    'type': type_name,
                    'action': str(action),
                    'actionPath': str(action_path) if action_path is not None else None,
                    # RFC 3986: the document's base is its own retrieval IRI, not its directory.
                    'uri': f'{base}{relative}' if relative is not None else base,
                    'resultPath': str(_uri_path(result)) if isinstance(result, URIRef) else None,
                    'base': base,
                }
            )
        node = graph.value(node, RDF.rest)
    return cases


def locate_suite(explicit: str | None = None) -> Path | None:
    """Find a `w3c/rdf-tests` checkout: explicit, env, /tmp cache, repo fixture, then download."""
    candidates = [explicit, os.environ.get('W3C_RDF_TESTS'), '/tmp/rdf-tests-main']
    candidates.append(str(REPO / 'tools' / 'fixtures' / 'w3c-rdf-tests'))
    for candidate in candidates:
        if candidate:
            root = Path(candidate)
            if (root / 'rdf' / 'rdf11' / 'rdf-turtle' / 'manifest.ttl').is_file():
                return root
    cache = Path(tempfile.gettempdir()) / 'cortex-w3c-rdf-tests'
    if (cache / 'rdf' / 'rdf11' / 'rdf-turtle' / 'manifest.ttl').is_file():
        return cache
    try:
        archive = Path(tempfile.gettempdir()) / 'cortex-w3c-rdf-tests.tar.gz'
        if not archive.is_file():
            with urllib.request.urlopen(ARCHIVE, timeout=20) as response:
                archive.write_bytes(response.read())
        extract = Path(tempfile.mkdtemp(prefix='w3c-rdf-tests-'))
        with tarfile.open(archive) as tar:
            tar.extractall(extract)
        roots = sorted(extract.glob('*/rdf/rdf11/rdf-turtle/manifest.ttl'))
        if not roots:
            return None
        shutil.move(str(roots[0].parents[3]), str(cache))
        return cache
    except Exception:
        return None


def term_of(text: str) -> URIRef | BNode:
    return BNode(text[2:]) if text.startswith('_:') else URIRef(text)


def object_of(labels: dict) -> URIRef | BNode | Literal:
    kind = labels.get('objectKind')
    value = labels.get('object', '')
    if kind == 'iri':
        return URIRef(value)
    if kind == 'blank':
        return BNode(value[2:]) if value.startswith('_:') else BNode(value)
    if 'objectDatatype' in labels and labels['objectDatatype'] != XSD_STRING:
        return Literal(value, datatype=URIRef(labels['objectDatatype']))
    if 'objectLanguage' in labels:
        return Literal(value, lang=labels['objectLanguage'])
    return Literal(value)


def graph_of_labels(labels_list: list[dict]) -> Graph:
    graph = Graph()
    for labels in labels_list:
        obj = object_of(labels)
        graph.add((term_of(labels['subject']), URIRef(labels['predicate']), obj))
    return graph


def dataset_of_labels(labels_list: list[dict]) -> Dataset:
    dataset = Dataset()
    for labels in labels_list:
        triple = (term_of(labels['subject']), URIRef(labels['predicate']), object_of(labels))
        name = labels.get('graph')
        if name is None:
            dataset.add(triple)
        else:
            dataset.graph(term_of(name)).add(triple)
    return dataset


def _graph_of_dataset(dataset: Dataset) -> dict[URIRef | BNode | None, Graph]:
    graphs: dict[URIRef | BNode | None, Graph] = {}
    default = dataset.default_graph.identifier
    for s, p, o, g in dataset.quads((None, None, None, None)):
        key = None if g == default else g
        bucket = graphs.setdefault(key, Graph())
        bucket.add((s, p, o))
    return graphs


def _canonical(graph: Graph) -> str:
    canonical = to_canonical_graph(graph).serialize(format='nt')
    return '\n'.join(sorted(line for line in canonical.splitlines() if line.strip()))


def datasets_isomorphic(left: Dataset, right: Dataset) -> bool:
    """Compare two datasets: default graph, IRI-named graphs by name, blank-named graphs by content.

    `Dataset.isomorphic` in rdflib 7.6 raises on a four-term quad stream, so the comparison splits
    the quads per graph. A graph named by an IRI is a constant and must match by name; a blank
    node graph name has no identity across documents, so those graphs are compared as the multiset
    of their canonical contents. Blank nodes shared between two graphs are canonicalised per graph,
    which is the one place this reading is weaker than full dataset isomorphism.
    """
    left_graphs = _graph_of_dataset(left)
    right_graphs = _graph_of_dataset(right)
    empty = Graph()
    if not isomorphic(left_graphs.get(None, empty), right_graphs.get(None, empty)):
        return False
    left_iris = {key: graph for key, graph in left_graphs.items() if isinstance(key, URIRef)}
    right_iris = {key: graph for key, graph in right_graphs.items() if isinstance(key, URIRef)}
    if set(left_iris) != set(right_iris):
        return False
    if not all(isomorphic(left_iris[key], right_iris[key]) for key in left_iris):
        return False
    left_blank = sorted(_canonical(graph) for key, graph in left_graphs.items() if isinstance(key, BNode))
    right_blank = sorted(
        _canonical(graph) for key, graph in right_graphs.items() if isinstance(key, BNode)
    )
    return left_blank == right_blank


def run_node(jobs: dict) -> dict:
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
    return json.loads(done.stdout)


def _summary(cases: list[dict], verdicts: dict[str, tuple[bool, str]]) -> dict:
    """Collapse one test-kind bucket into totals plus failure clusters with sample ids."""
    passed = [case['id'] for case in cases if verdicts[case['id']][0]]
    failures = [case for case in cases if not verdicts[case['id']][0]]
    clusters: dict[str, dict] = {}
    for case in failures:
        reason = verdicts[case['id']][1]
        bucket = clusters.setdefault(reason, {'count': 0, 'samples': []})
        bucket['count'] += 1
        if len(bucket['samples']) < FAILURE_SAMPLES:
            bucket['samples'].append(case['id'])
    return {
        'total': len(cases),
        'passed': len(passed),
        'failed': len(failures),
        'failures': clusters,
    }


def read_decoding(root: Path) -> dict:
    manifests = {
        suite: read_manifest(root / 'rdf' / 'rdf11' / suite / 'manifest.ttl')
        for suite, decoder in SUITES
        if decoder is not None
    }
    decode_jobs = []
    case_index: dict[str, tuple[str, str, dict]] = {}
    for suite, decoder in SUITES:
        if decoder is None:
            continue
        for case in manifests[suite]:
            decode_jobs.append(
                {
                    'id': f'{suite}:{case["id"]}',
                    'format': decoder,
                    'path': case['actionPath'],
                    'base': case['uri'],
                    'labels': case['kind'] == 'eval',
                }
            )
            case_index[f'{suite}:{case["id"]}'] = (suite, decoder, case)
    outcome = run_node({'decode': decode_jobs})
    decoded = {row['id']: row for row in outcome['decode']}

    results: dict[str, dict] = {}
    for suite, decoder in SUITES:
        if decoder is None:
            continue
        cases = manifests[suite]
        by_kind: dict[str, list[dict]] = {'positive': [], 'negative': [], 'eval': []}
        verdicts: dict[str, tuple[bool, str]] = {}
        empty_accepted = 0
        for case in cases:
            by_kind[case['kind']].append(case)
            key = f'{suite}:{case["id"]}'
            row = decoded[key]
            reasons = [refusal['reason'] for refusal in row['refusals']]
            if case['kind'] == 'positive':
                hard = [
                    cluster_of(refusal)
                    for refusal in row['refusals']
                    if refusal['reason'] != 'empty'
                ]
                if reasons == ['empty']:
                    empty_accepted += 1
                verdicts[case['id']] = (not hard, ' | '.join(sorted(set(hard))) or 'ok')
            elif case['kind'] == 'negative':
                verdicts[case['id']] = (bool(reasons), 'accepted')
            else:
                hard = [
                    cluster_of(refusal)
                    for refusal in row['refusals']
                    if refusal['reason'] != 'empty'
                ]
                if hard:
                    verdicts[case['id']] = (False, ' | '.join(sorted(set(hard))))
                    continue
                if case['resultPath'] is None:
                    verdicts[case['id']] = (False, 'no-expected-result')
                    continue
                verdict, reason = check_eval(case, row['labels'], decoder)
                verdicts[case['id']] = (verdict, reason)
        buckets = {
            kind: _summary(kind_cases, verdicts) for kind, kind_cases in by_kind.items()
        }
        results[suite] = {
            'format': decoder,
            'total': len(cases),
            'passed': sum(1 for verdict, _ in verdicts.values() if verdict),
            'emptyAsValidSyntax': empty_accepted,
            'positive': buckets['positive'],
            'negative': buckets['negative'],
            'eval': buckets['eval'],
        }
    return results


def cluster_of(refusal: dict) -> str:
    """One failure bucket per refusal shape: drop the offset and the quoted token."""
    detail = re.sub(r' at (?:code point|line) \d+$', '', refusal['detail'])
    detail = re.sub(r'"[^"]*"', '"…"', detail)
    return f'{refusal["reason"]}: {detail}'


def check_eval(case: dict, labels_list: list[dict], decoder: str) -> tuple[bool, str]:
    """Compare a decoded eval case with its expected result through `rdflib`."""
    try:
        if decoder in ('turtle', 'ntriples', 'rdfxml'):
            expected = Graph().parse(case['resultPath'], format='nt')
            actual = graph_of_labels(labels_list)
            return (isomorphic(expected, actual), 'graph-diff')
        expected = Dataset().parse(case['resultPath'], format='nquads')
        actual = dataset_of_labels(labels_list)
        return (datasets_isomorphic(expected, actual), 'dataset-diff')
    except Exception as error:  # pragma: no cover - recorded, not raised
        return False, f'oracle-error: {str(error)[:120]}'


def read_export(root: Path) -> dict:
    enable_literal_normalisation()
    cases = []
    for suite, _ in SUITES:
        for case in read_manifest(root / 'rdf' / 'rdf11' / suite / 'manifest.ttl'):
            if case['kind'] == 'eval' and case['resultPath']:
                cases.append({**case, 'suite': suite, 'id': f'{suite}:{case["id"]}'})
    outcome = run_node(
        {'roundtrip': [{'id': case['id'], 'path': case['resultPath']} for case in cases]}
    )
    outputs = {row['id']: row['outputs'] for row in outcome['roundtrip']}

    by_format: dict[str, dict] = {}
    by_suite: dict[str, dict] = {}
    failures: dict[str, dict[str, dict]] = {}
    for case in cases:
        suite = case['suite']
        suite_row = by_suite.setdefault(suite, {'total': 0, 'formats': {}})
        suite_row['total'] += 1
        formats = suite_row['formats']
        try:
            if case['resultPath'].endswith('.nq'):
                original_graph = Dataset().parse(case['resultPath'], format='nquads')
                original_dataset = original_graph
                original_plain = original_graph.default_graph
            else:
                original_graph = Graph().parse(case['resultPath'], format='nt')
                original_plain = original_graph
                original_dataset = Dataset()
                for s, p, o in original_graph:
                    original_dataset.add((s, p, o))
        except Exception as error:  # pragma: no cover - recorded, not raised
            for fmt in EXPORT_FORMATS:
                record(by_format, fmt, False, f'oracle-error: {str(error)[:80]}')
                formats[fmt] = 'oracle-error'
                note(failures, fmt, f'oracle-error', case['id'])
            continue
        for fmt in EXPORT_FORMATS:
            produced = outputs.get(case['id'], {})
            text = produced.get(fmt)
            if not isinstance(text, str):
                reason = text.get('error', 'no-output') if isinstance(text, dict) else produced.get('error', 'no-output')
                record(by_format, fmt, False, reason, refused=True)
                formats[fmt] = f'refused: {reason}'
                note(failures, fmt, f'refused: {reason}', case['id'])
                continue
            try:
                if fmt in DATASET_FORMATS:
                    parsed = Dataset().parse(data=text, format='trig' if fmt == 'trig' else 'nquads')
                    ok = datasets_isomorphic(original_dataset, parsed)
                else:
                    parsed = Graph().parse(
                        data=text,
                        format={
                            'turtle': 'turtle',
                            'ntriples': 'nt',
                            'rdfxml': 'xml',
                            'jsonld': 'json-ld',
                        }[fmt],
                    )
                    ok = isomorphic(original_plain, parsed)
                reason = 'ok' if ok else 'roundtrip-diff'
            except Exception as error:  # pragma: no cover - recorded, not raised
                ok = False
                reason = f'parse-error: {str(error)[:80]}'
            record(by_format, fmt, ok, reason)
            formats[fmt] = reason
            if not ok:
                note(failures, fmt, reason, case['id'])
    return {
        'cases': len(cases),
        'byFormat': by_format,
        'bySuite': by_suite,
        'failures': failures,
    }


def record(table: dict, fmt: str, ok: bool, reason: str, refused: bool = False) -> None:
    row = table.setdefault(fmt, {'total': 0, 'passed': 0, 'refused': 0, 'failed': 0})
    row['total'] += 1
    if ok:
        row['passed'] += 1
    elif refused:
        row['refused'] += 1
    else:
        row['failed'] += 1


def note(failures: dict, fmt: str, reason: str, case_id: str) -> None:
    key = reason.split(': ', 1)[0] if len(reason) > 80 else reason
    bucket = failures.setdefault(fmt, {}).setdefault(key, {'count': 0, 'samples': []})
    bucket['count'] += 1
    if len(bucket['samples']) < FAILURE_SAMPLES:
        bucket['samples'].append(case_id)


def enable_literal_normalisation() -> None:
    """Keep `rdflib`'s literal normalisation on while reading the suite.

    `tools/shacl-core-snapshot.py` turns the process-global `NORMALIZE_LITERALS` flag off so its
    re-serialisation keeps `"none"^^xsd:boolean` intact. That flag is global, so a full pytest run
    that imports that tool first would hand this script unnormalised literals; the suite compares
    lexical forms under rdflib's defaults, so restore them before every reading.
    """
    rdflib.NORMALIZE_LITERALS = True


def build_reading(root: Path) -> dict:
    enable_literal_normalisation()
    decoding = read_decoding(root)
    export = read_export(root)
    decode_total = sum(row['total'] for row in decoding.values())
    decode_passed = sum(row['passed'] for row in decoding.values())
    export_total = export['cases'] * len(EXPORT_FORMATS)
    export_passed = sum(row['passed'] for row in export['byFormat'].values())
    return {
        'source': 'w3c/rdf-tests rdf/rdf11',
        'reference': 'https://github.com/w3c/rdf-tests/tree/main/rdf/rdf11',
        'decoding': decoding,
        'export': export,
        'totals': {
            'decode': {'cases': decode_total, 'passed': decode_passed},
            'export': {'cases': export_total, 'passed': export_passed},
        },
    }


def render(reading: dict) -> str:
    lines = ['W3C RDF 1.1 suite reading (decoding: cortex-io, export: rdflib round-trip)']
    for suite, row in reading['decoding'].items():
        lines.append(
            f'  {suite:<14} {row["passed"]:>3}/{row["total"]:<3} '
            f'positive {row["positive"]["passed"]}/{row["positive"]["total"]}  '
            f'negative {row["negative"]["passed"]}/{row["negative"]["total"]}  '
            f'eval {row["eval"]["passed"]}/{row["eval"]["total"]}'
        )
    export = reading['export']
    lines.append(f'  export (.nt/.nq results, {export["cases"]} files x {len(EXPORT_FORMATS)} syntaxes)')
    for fmt, row in export['byFormat'].items():
        lines.append(
            f'    {fmt:<9} {row["passed"]:>3}/{row["total"]:<3} '
            f'refused {row["refused"]:>3} failed {row["failed"]:>3}'
        )
    lines.append(
        f'  totals: decode {reading["totals"]["decode"]["passed"]}/'
        f'{reading["totals"]["decode"]["cases"]}, export '
        f'{reading["totals"]["export"]["passed"]}/{reading["totals"]["export"]["cases"]}'
    )
    return '\n'.join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--suite', help='path to a w3c/rdf-tests checkout')
    parser.add_argument('--write', help='write the reading JSON to this path')
    parser.add_argument('--json', action='store_true', help='print the reading JSON instead of text')
    args = parser.parse_args(argv)
    root = locate_suite(args.suite)
    if root is None:
        print(
            'w3c/rdf-tests is not available: set W3C_RDF_TESTS, place a checkout at '
            '/tmp/rdf-tests-main or allow the tarball download from GitHub',
            file=sys.stderr,
        )
        return 2
    reading = build_reading(root)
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
