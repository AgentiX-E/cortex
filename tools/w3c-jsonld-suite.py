#!/usr/bin/env python3
"""W3C JSON-LD 1.1 `toRdf` test-suite reading for the JSON-LD input decoder.

The unit suite pins hand-picked vectors; the industry's own suite is `w3c/json-ld-api`'s
`tests/toRdf-manifest.jsonld`, 468 cases that exercise expansion, context processing and the
RDF desugaring of JSON-LD 1.1. This tool feeds every case to `cortex-io`'s `jsonld` decoder
through the built `dist` and reports one reading:

- **positive evaluation**: the decoded quads, rebuilt from chunk labels, must be dataset-isomorphic
  to the manifest's expected `.nq` result (compared with `rdflib`, including named graphs);
- **negative evaluation**: the decoder must refuse with a `decode-failed` naming the manifest's
  `expectErrorCode`;
- **positive syntax**: the document must parse without a syntax refusal.

Remote contexts (`@context` URLs, `@import`, self-referencing documents) are served from the suite
directory through the decoder's host-injected `documents` map, keyed by the URL the spec would
fetch, exactly as a conformance server would.

The reading is a measurement, not a compliance claim: every failure cluster is reported with
counts and sample ids so the next round has its fix list. The suite is located through
`W3C_JSONLD_TESTS`, `/tmp/jld/json-ld-api-main`, a checkout inside `tools/`, or a tarball download;
when none is available the caller is told so by name.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import itertools
import urllib.request
from collections import Counter
from pathlib import Path
from urllib.parse import urljoin

import rdflib
from rdflib import Dataset

REPO = Path(__file__).resolve().parents[1]
ARCHIVE = 'https://codeload.github.com/w3c/json-ld-api/tar.gz/refs/heads/main'
MANIFEST = Path('tests') / 'toRdf-manifest.jsonld'
FAILURE_SAMPLES = 5

KINDS = {
    'jld:PositiveEvaluationTest': 'positive',
    'jld:NegativeEvaluationTest': 'negative',
    'jld:PositiveSyntaxTest': 'syntax',
}

JSONLD_REF = re.compile(r'"([^"\s]+\.jsonld)"')

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { decodeJsonLd } from './packages/cortex-io/dist/index.js';

const jobs = JSON.parse(readFileSync(0, 'utf8'));
const results = jobs.map((job) => {
  const bytes = new Uint8Array(readFileSync(job.path));
  const blob = { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes };
  const outcome = decodeJsonLd(blob, job.options ?? {});
  return {
    id: job.id,
    refusals: outcome.refusals.map((refusal) => ({ reason: refusal.reason, detail: refusal.detail })),
    labels: job.labels ? outcome.chunks.map((chunk) => chunk.labels ?? {}) : [],
  };
});
process.stdout.write(JSON.stringify(results));
"""


def _suite_module():
    """Load the RDF suite tool for its shared `rdflib` comparison helpers."""
    path = Path(__file__).with_name('w3c-rdf-suite.py')
    spec = importlib.util.spec_from_file_location('tool_w3c_rdf_suite', path)
    if spec is None or spec.loader is None:  # pragma: no cover - import machinery guarantee
        raise RuntimeError('cannot load the RDF suite helpers')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def locate_suite(explicit: str | None = None) -> Path | None:
    """Find a `w3c/json-ld-api` checkout: explicit, env, /tmp cache, repo fixture, then download."""
    candidates = [explicit, os.environ.get('W3C_JSONLD_TESTS'), '/tmp/jld/json-ld-api-main']
    candidates.append(str(REPO / 'tools' / 'fixtures' / 'w3c-json-ld-api'))
    for candidate in candidates:
        if candidate:
            root = Path(candidate)
            if (root / MANIFEST).is_file():
                return root
    cache = Path(tempfile.gettempdir()) / 'cortex-w3c-jsonld-tests'
    if (cache / MANIFEST).is_file():
        return cache
    try:
        archive = Path(tempfile.gettempdir()) / 'cortex-w3c-jsonld-tests.tar.gz'
        if not archive.is_file():
            with urllib.request.urlopen(ARCHIVE, timeout=20) as response:
                archive.write_bytes(response.read())
        extract = Path(tempfile.mkdtemp(prefix='w3c-json-ld-api-'))
        with tarfile.open(archive) as tar:
            tar.extractall(extract)
        roots = sorted(extract.glob('*/tests/toRdf-manifest.jsonld'))
        if not roots:
            return None
        shutil.move(str(roots[0].parent.parent), str(cache))
        return cache
    except Exception:
        return None


def read_cases(root: Path) -> tuple[list[dict], str]:
    """Read the manifest into flat cases; returns `(cases, baseIri)`."""
    manifest = json.loads((root / MANIFEST).read_text(encoding='utf-8'))
    base_iri = manifest.get('baseIri', 'https://w3c.github.io/json-ld-api/tests/')
    cases: list[dict] = []
    for entry in manifest['sequence']:
        kinds = entry['@type']
        kind = next((KINDS[kind] for kind in kinds if kind in KINDS), None)
        if kind is None:
            raise ValueError(f'unknown test type {kinds!r} for {entry["@id"]}')
        cases.append(
            {
                'id': entry['@id'].lstrip('#'),
                'name': entry.get('name', entry['@id']),
                'kind': kind,
                'input': entry['input'],
                'inputPath': root / 'tests' / entry['input'],
                'expect': entry.get('expect'),
                'expectPath': root / 'tests' / entry['expect'] if entry.get('expect') else None,
                'errorCode': entry.get('expectErrorCode'),
                'option': entry.get('option', {}),
            }
        )
    return cases, base_iri


def collect_documents(
    first_url: str, first_text: str, root: Path, base_iri: str
) -> dict[str, str]:
    """Follow every `.jsonld` string in a document and return the URL-to-text context map."""
    documents: dict[str, str] = {}
    pending: list[tuple[str, str]] = [(first_url, first_text)]
    while pending:
        url, text = pending.pop()
        for raw in JSONLD_REF.findall(text):
            if '://' in raw or not raw.endswith('.jsonld'):
                continue
            target = urljoin(url, raw)
            if target in documents:
                continue
            relative = target[len(base_iri):] if target.startswith(base_iri) else None
            path = root / 'tests' / relative if relative else None
            if path is None or not path.is_file():
                continue
            content = path.read_text(encoding='utf-8')
            documents[target] = content
            pending.append((target, content))
    return documents


def build_jobs(root: Path, cases: list[dict], base_iri: str) -> list[dict]:
    """One driver job per case, carrying the spec options and any remote context documents."""
    jobs: list[dict] = []
    for case in cases:
        option = case['option']
        input_url = base_iri + case['input']
        text = case['inputPath'].read_text(encoding='utf-8')
        mode = option.get('processingMode')
        if mode is None:
            mode = 'json-ld-1.0' if option.get('specVersion') == 'json-ld-1.0' else 'json-ld-1.1'
        options: dict = {'processingMode': mode}
        options['base'] = option.get('base', input_url)
        if 'rdfDirection' in option:
            options['rdfDirection'] = option['rdfDirection']
        if option.get('produceGeneralizedRdf'):
            options['produceGeneralizedRdf'] = True
        if 'expandContext' in option:
            context_path = root / 'tests' / option['expandContext']
            options['expandContext'] = json.loads(context_path.read_text(encoding='utf-8'))
        documents = collect_documents(input_url, text, root, base_iri)
        if documents:
            options['documents'] = documents
        jobs.append(
            {
                'id': case['id'],
                'path': str(case['inputPath']),
                'uri': input_url,
                'options': options,
                'labels': case['kind'] in ('positive', 'negative'),
            }
        )
    return jobs


def run_node(jobs: list[dict]) -> dict[str, dict]:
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
    return {row['id']: row for row in json.loads(done.stdout)}


def check_eval(case: dict, labels: list[dict], helpers) -> tuple[bool, str]:
    """Compare a positive evaluation's decoded quads with the manifest's expected dataset."""
    try:
        expected = Dataset().parse(str(case['expectPath']), format='nquads')
        actual = helpers.dataset_of_labels(labels)
        if helpers.datasets_isomorphic(expected, actual):
            return True, 'ok'
        return False, 'dataset-diff'
    except Exception as error:
        return False, f'oracle-error: {str(error)[:100]}'


XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string'


def _decode_nq_string(raw: str) -> str:
    """Decode the escapes of an N-Quads string literal."""
    out: list[str] = []
    index = 0
    escapes = {'t': '\t', 'n': '\n', 'r': '\r', 'b': '\b', 'f': '\f', '"': '"', '\\': '\\'}
    while index < len(raw):
        ch = raw[index]
        if ch != '\\':
            out.append(ch)
            index += 1
            continue
        nxt = raw[index + 1]
        if nxt == 'u':
            out.append(chr(int(raw[index + 2:index + 6], 16)))
            index += 6
        elif nxt == 'U':
            out.append(chr(int(raw[index + 2:index + 10], 16)))
            index += 10
        else:
            out.append(escapes.get(nxt, nxt))
            index += 2
    return ''.join(out)


def _parse_nq_term(text: str, index: int):
    """Parse one N-Quads term, returning `(term, next_index)`."""
    ch = text[index]
    if ch == '<':
        end = text.index('>', index)
        return ('iri', text[index + 1:end]), end + 1
    if text.startswith('_:', index):
        end = index + 2
        while end < len(text) and not text[end].isspace() and text[end] != '.':
            end += 1
        return ('blank', text[index:end]), end
    assert ch == '"', f'bad term at {index}: {text!r}'
    end = index + 1
    while True:
        end = text.index('"', end)
        backslashes = 0
        probe = end - 1
        while probe > index and text[probe] == '\\':
            backslashes += 1
            probe -= 1
        if backslashes % 2 == 0:
            break
        end += 1
    lexical = _decode_nq_string(text[index + 1:end])
    cursor = end + 1
    language = None
    datatype = None
    if cursor < len(text) and text[cursor] == '@':
        start = cursor + 1
        cursor = start
        while cursor < len(text) and not text[cursor].isspace():
            cursor += 1
        language = text[start:cursor]
    elif text.startswith('^^', cursor):
        close = text.index('>', cursor + 3)
        datatype = text[cursor + 3:close]
        cursor = close + 1
    if datatype == XSD_STRING:
        datatype = None
    return ('literal', lexical, datatype, language), cursor


def parse_nquads(text: str) -> list[tuple]:
    """Parse N-Quads text, including generalised quads whose predicate is a blank node."""
    quads: list[tuple] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        terms = []
        cursor = 0
        while True:
            while cursor < len(line) and line[cursor] == ' ':
                cursor += 1
            if cursor >= len(line):
                break
            if line[cursor] == '.' and (cursor + 1 >= len(line) or line[cursor + 1] == ' '):
                break
            term, cursor = _parse_nq_term(line, cursor)
            terms.append(term)
        if len(terms) == 3:
            terms.append(None)
        quads.append(tuple(terms))
    return quads


def _labels_to_quads(labels: list[dict]) -> list[tuple]:
    def term(text: str) -> tuple:
        return ('blank', text) if text.startswith('_:') else ('iri', text)

    quads: list[tuple] = []
    for label in labels:
        kind = label['objectKind']
        if kind == 'literal':
            datatype = label.get('objectDatatype')
            if datatype == XSD_STRING:
                datatype = None
            obj = ('literal', label['object'], datatype, label.get('objectLanguage'))
        else:
            obj = term(label['object'])
        graph = term(label['graph']) if 'graph' in label else None
        quads.append((term(label['subject']), term(label['predicate']), obj, graph))
    return quads


def _same_generalized(left: list[tuple], right: list[tuple]) -> bool:
    """Decide generalised-dataset equality by trying every blank-node relabelling."""
    def collect(quads):
        names = set()
        for quad in quads:
            for term in quad:
                if term is not None and term[0] == 'blank':
                    names.add(term[1])
        return sorted(names)

    def relabel(quads, mapping):
        def one(term):
            if term[0] == 'blank':
                return ('blank', mapping.get(term[1], term[1]))
            return term

        return sorted(
            tuple(None if term is None else one(term) for term in quad) for quad in quads
        )

    left_blanks = collect(left)
    right_blanks = collect(right)
    if len(left_blanks) != len(right_blanks):
        return False
    target = relabel(right, {})
    for permutation in itertools.permutations(left_blanks):
        mapping = dict(zip(right_blanks, permutation))
        if relabel(right, {k: v for k, v in mapping.items()}) == sorted(left) or relabel(left, {v: k for k, v in mapping.items()}) == target:
            return True
    return False


def check_generalized_eval(case: dict, labels: list[dict]) -> tuple[bool, str]:
    try:
        expected = parse_nquads(Path(case['expectPath']).read_text(encoding='utf-8'))
    except Exception as error:
        return False, f'oracle-error: {str(error)[:100]}'
    actual = _labels_to_quads(labels)
    return (_same_generalized(actual, expected), 'dataset-diff')

def check_negative(case: dict, refusals: list[dict]) -> tuple[bool, str]:
    code = case['errorCode']
    for refusal in refusals:
        if refusal['reason'] != 'decode-failed':
            continue
        if refusal['detail'].startswith(f'jsonld: {code}:'):
            return True, 'ok'
    if not refusals:
        return False, f'accepted: expected {code}'
    detail = refusals[0]['detail']
    return False, f'wrong-refusal: {detail[:80]}'


def check_syntax(refusals: list[dict]) -> tuple[bool, str]:
    if not refusals:
        return True, 'ok'
    if all(refusal['reason'] == 'empty' for refusal in refusals):
        return True, 'ok'
    return False, f'refused: {refusals[0]["detail"][:80]}'


def _cluster(reason: str, cases: list[dict], verdicts: dict[str, tuple[bool, str]]) -> dict:
    failures = [case for case in cases if not verdicts[case['id']][0]]
    clusters: dict[str, dict] = {}
    for case in failures:
        bucket = clusters.setdefault(verdicts[case['id']][1], {'count': 0, 'samples': []})
        bucket['count'] += 1
        if len(bucket['samples']) < FAILURE_SAMPLES:
            bucket['samples'].append(case['id'])
    passed = len(cases) - len(failures)
    return {'total': len(cases), 'passed': passed, 'failed': len(failures), 'failures': clusters}


def build_reading(root: Path) -> dict:
    rdflib.NORMALIZE_LITERALS = True
    helpers = _suite_module()
    cases, base_iri = read_cases(root)
    rows = run_node(build_jobs(root, cases, base_iri))
    verdicts: dict[str, tuple[bool, str]] = {}
    for case in cases:
        row = rows[case['id']]
        if case['kind'] == 'positive':
            hard = [refusal for refusal in row['refusals'] if refusal['reason'] != 'empty']
            if hard:
                detail = hard[0]
                verdicts[case['id']] = (False, f'{detail["reason"]}: {detail["detail"][:80]}')
                continue
            labels = [] if row['refusals'] else row['labels']
            if case['option'].get('produceGeneralizedRdf'):
                verdicts[case['id']] = check_generalized_eval(case, labels)
            else:
                verdicts[case['id']] = check_eval(case, labels, helpers)
        elif case['kind'] == 'negative':
            verdicts[case['id']] = check_negative(case, row['refusals'])
        else:
            verdicts[case['id']] = check_syntax(row['refusals'])
    by_kind: dict[str, list[dict]] = {'positive': [], 'negative': [], 'syntax': []}
    for case in cases:
        by_kind[case['kind']].append(case)
    sections = {
        kind: _cluster('', kind_cases, verdicts) for kind, kind_cases in by_kind.items()
    }
    passed = sum(1 for case in cases if verdicts[case['id']][0])
    option_counts = Counter(
        key for case in cases for key in case['option'] if key != 'specVersion'
    )
    return {
        'source': 'w3c/json-ld-api toRdf',
        'reference': 'https://github.com/w3c/json-ld-api/tree/main/tests',
        'total': len(cases),
        'passed': passed,
        'positive': sections['positive'],
        'negative': sections['negative'],
        'syntax': sections['syntax'],
        'optionCounts': dict(sorted(option_counts.items())),
    }


def render(reading: dict) -> str:
    lines = ['W3C JSON-LD 1.1 toRdf suite reading (cortex-io jsonld decoder)']
    for kind in ('positive', 'negative', 'syntax'):
        row = reading[kind]
        lines.append(f'  {kind:<9} {row["passed"]:>3}/{row["total"]:<3} failed {row["failed"]}')
    lines.append(f'  total     {reading["passed"]:>3}/{reading["total"]:<3}')
    for kind in ('positive', 'negative', 'syntax'):
        for reason, bucket in sorted(reading[kind]['failures'].items()):
            lines.append(f'    [{kind}] {bucket["count"]:>3} {reason}  {bucket["samples"]}')
    return '\n'.join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--suite', help='path to a w3c/json-ld-api checkout')
    parser.add_argument('--write', help='write the reading JSON to this path')
    parser.add_argument('--json', action='store_true', help='print the reading JSON instead of text')
    args = parser.parse_args(argv)
    root = locate_suite(args.suite)
    if root is None:
        print(
            'w3c/json-ld-api is not available: set W3C_JSONLD_TESTS, place a checkout at '
            '/tmp/jld/json-ld-api-main or allow the tarball download from GitHub',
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
