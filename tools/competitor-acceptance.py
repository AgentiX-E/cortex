#!/usr/bin/env python3
"""Competitor acceptance: the W3C corpora read back by Jena, RDF4J, rdflib and pySHACL.

The repository's own suites answer "how does `cortex-io` behave on the industry suite?". This
tool answers the question those suites cannot ask themselves: **when `cortex-io` says a case is
valid (or invalid), or a shape graph conforms (or not), do the reference implementations agree?**

Four oracles, each the one named in the acceptance rules:

- **Apache Jena** `RDFParser` (batch JVM) for the five RDF 1.1 syntax suites and the four RDF 1.2
  syntax suites, Jena `ShaclValidator` for the SHACL Core 1.0 and 1.2 suites, and Jena
  `ResultSetMgr` for the SPARQL query result documents (`.srx`, `.srj`, `.csv`, `.tsv`);
- **Eclipse RDF4J** `Rio` parsers (batch JVM) for the same RDF 1.1 and RDF 1.2 syntax suites, and RDF4J
  `QueryResultIO` for the same SPARQL query result documents;
- **rdflib** (Python) for the same RDF 1.1 and RDF 1.2 syntax suites and the same query result
  documents;
- **pySHACL** (Python) for the SHACL Core 1.0 and 1.2 suites.

The SPARQL query results corpus under `sparql/` is the W3C suite's own expected-result documents:
every file is a well-formed result document by construction, so a refusal is the oracle refusing
valid input. RDF 1.2 additions (triple terms, directional language tags) are where the reference
implementations still differ, and the reading names how many each refuses.

The tool is a measurement, not a compliance claim. It prints, per suite and per oracle, how
many cases the oracle could be compared on, how many verdicts agree with `cortex-io`, and a
capped sample of disagreements with the oracle's own error text. A missing oracle is recorded as
`available: false` with the reason; it is never counted as agreement.

Availability (all optional, each recorded by name when absent):

    java              JAVA_HOME/bin/java or `java` on PATH (JDK 21 for Jena 6)
    JENA_HOME         a Jena distribution (default /tmp/apache-jena-6.4.0)
    RDF4J_CLASSPATH   directory of RDF4J Rio jars (default /tmp/rdf4j-jars)
    rdflib, pyshacl   Python packages (`import rdflib`, `import pyshacl`)

The W3C RDF corpus is located like `tools/w3c-rdf-suite.py` (W3C_RDF_TESTS, /tmp cache, or a
download); the SHACL corpora are the committed fixtures under `tools/fixtures/`.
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
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import url2pathname

import rdflib
from rdflib import Graph, Literal, URIRef
from rdflib.compare import isomorphic

REPO = Path(__file__).resolve().parent.parent
HERE = REPO / 'tools'
ARCHIVE = 'https://codeload.github.com/w3c/rdf-tests/tar.gz/refs/heads/main'
MANIFEST_BASE = 'https://w3c.github.io/rdf-tests/rdf/rdf11/'

SUITES = (
    ('rdf-turtle', 'turtle'),
    ('rdf-n-triples', 'ntriples'),
    ('rdf-n-quads', 'nquads'),
    ('rdf-trig', 'trig'),
    ('rdf-xml', 'rdfxml'),
)
RDF12_SUITES = (
    ('rdf-turtle', 'turtle'),
    ('rdf-trig', 'trig'),
    ('rdf-n-triples', 'ntriples'),
    ('rdf-n-quads', 'nquads'),
)
RDFLIB_FORMATS = {
    'turtle': 'turtle',
    'ntriples': 'nt',
    'nquads': 'nquads',
    'trig': 'trig',
    'rdfxml': 'xml',
}
SPARQL_RESULT_FORMATS = {'srx': 'srx', 'srj': 'srj', 'csv': 'sparql-csv', 'tsv': 'sparql-tsv'}
RDFLIB_RESULT_FORMATS = {'srx': 'xml', 'srj': 'json', 'csv': 'csv', 'tsv': 'tsv'}
SHACL_FIXTURES = {
    'core': REPO / 'tools' / 'fixtures' / 'shacl-core',
    'core12': REPO / 'tools' / 'fixtures' / 'shacl12-core',
}
SAMPLE_LIMIT = 12

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry, nquadsAdapter, ntriplesAdapter, rdfxmlAdapter, trigAdapter, turtleAdapter } from './packages/cortex-io/dist/index.js';
import { readConformanceSuite, readShapesGraph, validateShapes } from './packages/cortex-core/dist/ontology/index.js';

const adapters = { ntriples: ntriplesAdapter, nquads: nquadsAdapter, turtle: turtleAdapter, trig: trigAdapter, rdfxml: rdfxmlAdapter };
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const decode = (jobs.decode ?? []).map((job) => {
  const bytes = new Uint8Array(readFileSync(job.path));
  const outcome = adapters[job.format].decoder.decode(
    { ref: { uri: job.base, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  return { id: job.id, refusals: outcome.refusals.map((refusal) => refusal.reason) };
});
const shacl = (jobs.shacl ?? []).map((job) => {
  const manifest = JSON.parse(readFileSync(job.root + '/manifest.json', 'utf8'));
  const files = Object.keys(manifest.files).map((name) => {
    const rel = name.replace(/\.ttl$/, '');
    return { name: rel, text: readFileSync(job.root + '/nt/' + rel + '.nt', 'utf8') };
  });
  const suite = readConformanceSuite(files, { base: manifest.source.base });
  const cases = [];
  for (const testCase of suite.cases) {
    const shapesQuads = suite.graphs.get(testCase.shapes);
    const dataQuads = suite.graphs.get(testCase.data);
    if (shapesQuads === undefined || dataQuads === undefined) {
      cases.push({ id: testCase.id, conforms: null });
      continue;
    }
    const shapes = readShapesGraph(shapesQuads);
    const verdict = validateShapes(dataQuads, shapes, {});
    cases.push({ id: testCase.id, conforms: verdict.conforms });
  }
  return { suite: job.suite, cases };
});
const registry = createBuiltinRegistry();
const results = (jobs.results ?? []).map((job) => {
  const resolved = registry.resolve(job.formatId, '1');
  if (!resolved.ok) return { id: job.id, resolveFailure: resolved.refusal };
  const bytes = new Uint8Array(readFileSync(job.path));
  const outcome = resolved.value.decoder.decode(
    { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes },
    { sourceHash: 'h', graph: 'g' },
  );
  return { id: job.id, refusals: outcome.refusals.map((refusal) => refusal.reason) };
});
process.stdout.write(JSON.stringify({ decode, shacl, results }));
"""


def locate_w3c_root(explicit: str | None = None) -> Path | None:
    """The same lookup order as `tools/w3c-rdf-suite.py`, so both tools measure one corpus."""
    candidates = [explicit, os.environ.get('W3C_RDF_TESTS'), '/tmp/rdf-tests-main',
                  str(REPO / 'tools' / 'fixtures' / 'w3c-rdf-tests')]
    for candidate in candidates:
        if not candidate:
            continue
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


def uri_path(uri: URIRef) -> Path:
    """The local path a `file:` manifest URI names."""
    return Path(url2pathname(urlparse(str(uri)).path))


def read_manifest(path: Path) -> list[dict]:
    """Every manifest entry as `{id, kind, type, path, uri}`; `kind` is positive/negative/eval."""
    mf = rdflib.namespace.Namespace('http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#')
    graph = Graph().parse(path, format='turtle')
    manifest = URIRef(path.resolve().as_uri())
    assumed = graph.value(manifest, mf.assumedTestBase)
    base = str(assumed) if assumed is not None else f'{MANIFEST_BASE}{path.parent.name}/'
    cases: list[dict] = []
    entries = graph.value(manifest, mf.entries)
    while entries is not None and entries != rdflib.RDF.nil:
        entry = graph.value(entries, rdflib.RDF.first)
        if entry is not None:
            type_name = str(graph.value(entry, rdflib.RDF.type) or '').rsplit('#', 1)[-1]
            if type_name.endswith('Eval'):
                kind = 'eval'
            elif type_name.endswith('PositiveSyntax'):
                kind = 'positive'
            elif type_name.endswith('NegativeSyntax'):
                kind = 'negative'
            else:
                entries = graph.value(entries, rdflib.RDF.rest)
                continue
            action = graph.value(entry, mf.action)
            action_path = uri_path(action)
            relative = action_path.relative_to(path.parent).as_posix()
            cases.append({
                'id': str(entry).rsplit('#', 1)[-1],
                'kind': kind,
                'type': type_name,
                'path': str(action_path),
                'uri': f'{base}{relative}',
            })
        entries = graph.value(entries, rdflib.RDF.rest)
    return cases


def verdict_from_refusals(reasons: list[str]) -> bool:
    """True when the decoder read the document as syntax-valid.

    `empty` is a syntax-valid outcome (a comment-only or whitespace document has no chunks); any
    other refusal is the decoder saying the document is not valid in the format.
    """
    return all(reason == 'empty' for reason in reasons)


def agreement(rows: list[dict]) -> dict:
    """Count agreement between `cortex` and `oracle` over rows `{id, cortex, oracle}`.

    Rows with `oracle is None` are the oracle declining to decide (a crash, a format it does not
    read) and are counted apart rather than as disagreement. When a row carries the suite's
    expected verdict (`expected`), the oracle's own distance from the suite is counted too: a
    disagreement on a negative case means the oracle accepted invalid input, while one on a
    positive case means one of the two parsers refused valid input.
    """
    compared = [row for row in rows if row['oracle'] is not None]
    disagree = [row for row in compared if row['cortex'] != row['oracle']]
    by_kind: dict[str, dict] = {}
    for row in compared:
        kind = row.get('kind', 'case')
        bucket = by_kind.setdefault(kind, {'compared': 0, 'agree': 0})
        bucket['compared'] += 1
        if row['cortex'] == row['oracle']:
            bucket['agree'] += 1
    expected = [row for row in compared if 'expected' in row]
    suite_agree = sum(1 for row in expected if row['oracle'] == row['expected'])
    return {
        'compared': len(compared),
        'agree': len(compared) - len(disagree),
        'disagree': len(disagree),
        'declined': len(rows) - len(compared),
        'byKind': by_kind,
        'suiteCaseCount': len(expected),
        'suiteAgree': suite_agree,
        'samples': [
            {'id': row['id'], 'kind': row.get('kind', ''), 'cortex': row['cortex'],
             'oracle': row['oracle'], 'detail': row.get('detail', '')}
            for row in disagree[:SAMPLE_LIMIT]
        ],
    }


def find_java() -> str | None:
    for candidate in (os.environ.get('JAVA_HOME', '') and Path(os.environ['JAVA_HOME']) / 'bin' / 'java',
                      shutil.which('java')):
        if candidate and Path(candidate).is_file():
            return str(candidate)
    return None


def find_javac(java: str) -> str | None:
    javac = Path(java).with_name('javac')
    return str(javac) if javac.is_file() else shutil.which('javac')


def find_jena() -> tuple[str, Path] | None:
    candidates = [os.environ.get('JENA_HOME'), '/tmp/apache-jena-6.4.0']
    candidates += [str(p) for p in sorted(Path('/tmp').glob('apache-jena-*'), reverse=True)]
    for candidate in candidates:
        if candidate and (Path(candidate) / 'lib').is_dir():
            return candidate, Path(candidate) / 'lib'
    return None


def find_rdf4j() -> Path | None:
    candidates = [os.environ.get('RDF4J_CLASSPATH'), '/tmp/rdf4j-jars']
    for candidate in candidates:
        if candidate and Path(candidate).is_dir() and any(Path(candidate).glob('rdf4j-rio-*.jar')):
            return Path(candidate)
    return None


def compile_oracle(name: str, java: str, javac: str, classpath: str, out_dir: Path) -> Path | None:
    """Compile one Java oracle into `out_dir`; `None` when it cannot be compiled."""
    source = HERE / 'competitor-oracle' / f'{name}.java'
    target = out_dir / name
    target.mkdir(parents=True, exist_ok=True)
    done = subprocess.run(
        [javac, '-proc:none', '-cp', classpath, '-d', str(target), str(source)],
        capture_output=True, text=True,
    )
    return target if done.returncode == 0 else None


def run_java_oracle(java: str, classpath: str, oracle_class: str, jobs: list[tuple[str, str, str, str]]) -> dict:
    """Run a batch oracle: `jobs` are `(id, format, path, base)`; answer is `id -> {ok, detail}`."""
    payload = '\n'.join('\t'.join(job) for job in jobs) + '\n'
    done = subprocess.run(
        [java, '-cp', classpath, oracle_class],
        input=payload, capture_output=True, text=True,
    )
    if done.returncode != 0:
        raise RuntimeError(f'{oracle_class} exited {done.returncode}: {done.stderr[:400]}')
    result: dict[str, dict] = {}
    for line in done.stdout.splitlines():
        parts = line.split('\t', 2)
        if len(parts) < 2:
            continue
        ident, status = parts[0], parts[1]
        detail = parts[2] if len(parts) > 2 else ''
        if status == 'ok':
            result[ident] = {'ok': True, 'detail': ''}
        elif status == 'conforms-false':
            result[ident] = {'ok': False, 'detail': 'conforms=false'}
        else:
            result[ident] = {'ok': False, 'detail': detail}
    return result


def run_node(jobs: dict) -> dict:
    done = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        input=json.dumps(jobs), capture_output=True, text=True, cwd=str(REPO),
    )
    if done.returncode != 0:
        raise RuntimeError(f'node driver failed ({done.returncode}): {done.stderr[:2000]}')
    return json.loads(done.stdout)


def describe_error(error: Exception) -> str:
    """The error message with object addresses removed, so evidence is reproducible.

    lxml embeds `at 0x...` in element reprs, which would change on every run and turn a
    stable measurement into a diff.
    """
    return re.sub(r' at 0x[0-9a-fA-F]+', '', str(error))[:200]


def rdflib_accepts(path: str, fmt: str, base: str) -> tuple[bool, str]:
    """Parse one file with rdflib; accepted when rdflib raises nothing.

    rdflib reports some syntax errors as warnings and still returns a graph, so the verdict is
    "parsed without exception" rather than "printed no warning".
    """
    try:
        if fmt in ('trig', 'nquads'):
            dataset = rdflib.Dataset()
            dataset.parse(path, format=RDFLIB_FORMATS[fmt], publicID=base)
        else:
            Graph().parse(path, format=RDFLIB_FORMATS[fmt], publicID=base)
        return True, ''
    except Exception as error:  # the oracle's verdict is the exception
        return False, describe_error(error)


def rdflib_accepts_result(path: str, ext: str) -> tuple[bool, str]:
    """Parse one SPARQL query result document with rdflib; accepted when nothing raises.

    A SELECT result is consumed to the end so a parser lazily rejecting a term is judged on the
    whole document; an ASK result has no rows to walk. rdflib 7.6 does not read RDF 1.2 triple
    terms or directional language tags, so those documents are refusals by the oracle, not by the
    corpus.
    """
    try:
        with open(path, 'rb') as handle:
            result = rdflib.query.Result.parse(handle, format=RDFLIB_RESULT_FORMATS[ext])
        if result.type == 'SELECT':
            for _ in result:
                pass
        return True, ''
    except Exception as error:  # the oracle's verdict is the exception
        return False, describe_error(error)


def oracle_versions(java: str | None) -> dict:
    versions: dict = {}
    rdflib_version = rdflib.__version__
    versions['rdflib'] = {'available': True, 'version': rdflib_version}
    try:
        import pyshacl
        versions['pyshacl'] = {'available': True, 'version': pyshacl.__version__}
    except Exception as error:
        versions['pyshacl'] = {'available': False, 'reason': str(error)[:120]}
    jena = find_jena()
    if java and jena:
        done = subprocess.run([java, '-version'], capture_output=True, text=True)
        java_version = (done.stderr or done.stdout).splitlines()[0] if (done.stderr or done.stdout) else ''
        versions['jena'] = {'available': True, 'home': jena[0],
                            'version': read_jena_version(jena[0], java), 'java': java_version}
    else:
        versions['jena'] = {'available': False, 'reason': 'JENA_HOME or a JDK is missing'}
    rdf4j = find_rdf4j()
    if java and rdf4j:
        versions['rdf4j'] = {'available': True, 'jars': str(rdf4j),
                             'version': read_rdf4j_version(rdf4j)}
    else:
        versions['rdf4j'] = {'available': False, 'reason': 'RDF4J_CLASSPATH or a JDK is missing'}
    return versions


def read_jena_version(home: str, java: str) -> str:
    """The Jena version the JVM actually loads, not a string from a file."""
    try:
        done = subprocess.run(
            [java, '-cp', f'{home}/lib/*', 'riotcmd.riot', '--version'],
            capture_output=True, text=True, timeout=60,
        )
        first = (done.stdout or done.stderr).strip().splitlines()[0]
        match = re.search(r'version\s+(\S+)', first)
        return match.group(1) if match else first[:80]
    except Exception:
        return 'unknown'


def read_rdf4j_version(jars: Path) -> str:
    names = sorted(path.name for path in jars.glob('rdf4j-rio-api-*.jar'))
    if not names:
        return 'unknown'
    match = re.search(r'rdf4j-rio-api-(.+)\.jar', names[0])
    return match.group(1) if match else 'unknown'


def run_rdf(root: Path, oracle_state: dict) -> dict:
    """The five RDF 1.1 syntax suites through cortex-io and every available parser oracle."""
    jobs = []
    index: dict[str, dict] = {}
    cases_by_suite: dict[str, list[dict]] = {}
    for suite, fmt in SUITES:
        cases = read_manifest(root / 'rdf' / 'rdf11' / suite / 'manifest.ttl')
        cases_by_suite[suite] = cases
        for case in cases:
            key = f'{suite}:{case["id"]}'
            index[key] = case
            jobs.append({'id': key, 'format': fmt, 'path': case['path'], 'base': case['uri']})
    decode = {row['id']: row for row in run_node({'decode': jobs})['decode']}

    oracle_rows: dict[str, dict[str, dict]] = {'rdflib': {}, 'jena': {}, 'rdf4j': {}}
    suite_fmt = {suite: fmt for suite, fmt in SUITES}
    for key, case in index.items():
        suite = key.split(':', 1)[0]
        fmt = suite_fmt[suite]
        accepted, detail = rdflib_accepts(case['path'], fmt, case['uri'])
        oracle_rows['rdflib'][key] = {'accepted': accepted, 'detail': detail}

    batch = [(key, suite_fmt[key.split(':', 1)[0]], case['path'], case['uri'])
             for key, case in index.items()]
    for oracle, available, java, classpath, klass in oracle_state['java_oracles']:
        if not available:
            continue
        answers = run_java_oracle(java, classpath, klass, batch)
        for key in index:
            answer = answers.get(key)
            oracle_rows[oracle][key] = (
                {'accepted': answer['ok'], 'detail': answer['detail']} if answer is not None
                else {'accepted': None, 'detail': 'no answer'}
            )

    suites: dict[str, dict] = {}
    for suite, fmt in SUITES:
        suite_rows: dict[str, list[dict]] = {name: [] for name in ('rdflib', 'jena', 'rdf4j')}
        for case in cases_by_suite[suite]:
            key = f'{suite}:{case["id"]}'
            cortex = verdict_from_refusals(decode[key]['refusals'])
            for oracle in suite_rows:
                answer = oracle_rows[oracle][key]
                suite_rows[oracle].append({
                    'id': case['id'], 'kind': case['kind'],
                    'expected': case['kind'] != 'negative',
                    'cortex': cortex, 'oracle': answer['accepted'],
                    'detail': answer['detail'],
                })
        suite_cases = cases_by_suite[suite]
        suites[suite] = {
            'format': fmt,
            'cases': len(suite_cases),
            'cortexAccepted': sum(1 for case in suite_cases
                                  if verdict_from_refusals(decode[f'{suite}:{case["id"]}']['refusals'])),
            'cortexSuiteAgree': sum(
                1 for case in suite_cases
                if verdict_from_refusals(decode[f'{suite}:{case["id"]}']['refusals'])
                == (case['kind'] != 'negative')
            ),
            'oracles': {oracle: agreement(rows) for oracle, rows in suite_rows.items()},
        }
    return {'suites': suites}


def read_rdf12_syntax(root: Path, suite: str) -> list[dict]:
    """The positive and negative syntax cases of one RDF 1.2 suite's `syntax/` manifest.

    The RDF 1.2 top manifest names its parts through `mf:include` and hangs the entries off a
    manifest node that carries `rdf:type mf:Manifest` without being `<>`; the syntax manifest is
    the part acceptance compares, because a positive case must parse and a negative case must not.
    """
    mf = rdflib.namespace.Namespace('http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#')
    top_path = root / 'rdf' / 'rdf12' / suite / 'manifest.ttl'
    top = Graph().parse(top_path, format='turtle')
    manifest = next(top.subjects(rdflib.RDF.type, mf.Manifest), None)
    parts: list[Path] = []
    node = None if manifest is None else top.value(manifest, mf.include)
    while node is not None and node != rdflib.RDF.nil:
        part = top.value(node, rdflib.RDF.first)
        if part is not None:
            path = uri_path(part)
            if path.is_file() and path.parent.name == 'syntax':
                parts.append(path)
        node = top.value(node, rdflib.RDF.rest)
    cases: list[dict] = []
    for path in sorted(parts):
        graph = Graph().parse(path, format='turtle')
        manifest = next(graph.subjects(rdflib.RDF.type, mf.Manifest), None)
        if manifest is None:
            continue
        assumed = graph.value(manifest, mf.assumedTestBase)
        base = str(assumed) if assumed is not None else f'{MANIFEST_BASE}{suite}/syntax/'
        entries = graph.value(manifest, mf.entries)
        while entries is not None and entries != rdflib.RDF.nil:
            entry = graph.value(entries, rdflib.RDF.first)
            if entry is not None:
                type_name = str(graph.value(entry, rdflib.RDF.type) or '').rsplit('#', 1)[-1]
                if type_name.endswith('PositiveSyntax'):
                    kind = 'positive'
                elif type_name.endswith('NegativeSyntax'):
                    kind = 'negative'
                else:
                    entries = graph.value(entries, rdflib.RDF.rest)
                    continue
                action = graph.value(entry, mf.action)
                action_path = uri_path(action)
                relative = action_path.relative_to(path.parent).as_posix()
                cases.append({
                    'id': str(entry).rsplit('#', 1)[-1],
                    'kind': kind,
                    'type': type_name,
                    'path': str(action_path),
                    'uri': f'{base}{relative}',
                })
            entries = graph.value(entries, rdflib.RDF.rest)
    return cases


def run_rdf12(root: Path, oracle_state: dict) -> dict:
    """The four RDF 1.2 syntax suites through cortex-io and every available parser oracle.

    Only acceptance is compared: cortex-io reads every positive case and refuses every negative
    case, and each oracle's verdict is set against the suite's expected verdict as well as against
    cortex-io, so the reading shows both implementations' distance from RDF 1.2.
    """
    jobs = []
    index: dict[str, dict] = {}
    cases_by_suite: dict[str, list[dict]] = {}
    for suite, fmt in RDF12_SUITES:
        cases = read_rdf12_syntax(root, suite)
        cases_by_suite[suite] = cases
        for case in cases:
            key = f'{suite}:{case["id"]}'
            index[key] = case
            jobs.append({'id': key, 'format': fmt, 'path': case['path'], 'base': case['uri']})
    decode = {row['id']: row for row in run_node({'decode': jobs})['decode']}

    oracle_rows: dict[str, dict[str, dict]] = {'rdflib': {}, 'jena': {}, 'rdf4j': {}}
    suite_fmt = {suite: fmt for suite, fmt in RDF12_SUITES}
    for key, case in index.items():
        suite = key.split(':', 1)[0]
        accepted, detail = rdflib_accepts(case['path'], suite_fmt[suite], case['uri'])
        oracle_rows['rdflib'][key] = {'accepted': accepted, 'detail': detail}
    batch = [(key, suite_fmt[key.split(':', 1)[0]], case['path'], case['uri'])
             for key, case in index.items()]
    for oracle, available, java, classpath, klass in oracle_state['java_oracles']:
        if not available:
            continue
        answers = run_java_oracle(java, classpath, klass, batch)
        for key in index:
            answer = answers.get(key)
            oracle_rows[oracle][key] = (
                {'accepted': answer['ok'], 'detail': answer['detail']} if answer is not None
                else {'accepted': None, 'detail': 'no answer'}
            )

    suites: dict[str, dict] = {}
    for suite, fmt in RDF12_SUITES:
        suite_rows: dict[str, list[dict]] = {name: [] for name in ('rdflib', 'jena', 'rdf4j')}
        for case in cases_by_suite[suite]:
            key = f'{suite}:{case["id"]}'
            cortex = verdict_from_refusals(decode[key]['refusals'])
            for name in suite_rows:
                answer = oracle_rows[name][key]
                suite_rows[name].append({
                    'id': case['id'], 'kind': case['kind'],
                    'expected': case['kind'] != 'negative',
                    'cortex': cortex, 'oracle': answer['accepted'],
                    'detail': answer['detail'],
                })
        suites[suite] = {
            'format': fmt,
            'cases': len(cases_by_suite[suite]),
            'cortexSuiteAgree': sum(
                1 for case in cases_by_suite[suite]
                if verdict_from_refusals(decode[f'{suite}:{case["id"]}']['refusals'])
                == (case['kind'] != 'negative')
            ),
            'oracles': {name: agreement(rows) for name, rows in suite_rows.items()},
        }
    return {'source': f'{root}/rdf/rdf12', 'oracles': {'rdflib': {'available': True, 'version': rdflib.__version__}}, 'suites': suites}


def collect_result_files(root: Path) -> list[Path]:
    """Every SPARQL query result document under `sparql/`, in path order."""
    sparql = root / 'sparql'
    if not sparql.is_dir():
        return []
    return [
        path for path in sorted(sparql.rglob('*'))
        if path.is_file() and path.suffix.lstrip('.').lower() in SPARQL_RESULT_FORMATS
    ]


def run_sparql_results(root: Path, oracle_state: dict) -> dict:
    """The W3C SPARQL query result corpus through cortex-io and every available result parser.

    Every file is a positive case: the suite ships the result documents themselves, so the
    expected verdict is `accepted` and a refusal is that implementation refusing valid input.
    """
    files = collect_result_files(root)
    jobs = []
    keys: dict[str, Path] = {}
    for path in files:
        ext = path.suffix.lstrip('.').lower()
        key = str(path.relative_to(root))
        keys[key] = path
        jobs.append({
            'id': key, 'path': str(path), 'formatId': SPARQL_RESULT_FORMATS[ext], 'uri': path.as_uri(),
        })
    answers = {row['id']: row for row in run_node({'results': jobs})['results']} if jobs else {}

    accepted: dict[str, dict[str, dict]] = {'rdflib': {}, 'jena': {}, 'rdf4j': {}}
    for key, path in keys.items():
        ext = path.suffix.lstrip('.').lower()
        verdict, detail = rdflib_accepts_result(str(path), ext)
        accepted['rdflib'][key] = {'accepted': verdict, 'detail': detail}

    java = oracle_state.get('java')
    states = oracle_state['versions']
    jena_ok = bool(states.get('jena', {}).get('available'))
    rdf4j_ok = bool(oracle_state.get('rdf4j_results')) and bool(states.get('rdf4j', {}).get('available'))
    batch = [
        (key, f'results-{path.suffix.lstrip(".").lower()}', str(path), '-')
        for key, path in keys.items()
    ]
    if jena_ok and java and batch:
        jena_answers = run_java_oracle(java, oracle_state['jena_classpath'], 'JenaOracle', batch)
        for key in keys:
            answer = jena_answers.get(key)
            accepted['jena'][key] = (
                {'accepted': answer['ok'], 'detail': answer['detail']} if answer is not None
                else {'accepted': None, 'detail': 'no answer'}
            )
    if rdf4j_ok and java and batch:
        rdf4j_answers = run_java_oracle(
            java, oracle_state['rdf4j_results_classpath'], 'RioResultsOracle', batch)
        for key in keys:
            answer = rdf4j_answers.get(key)
            accepted['rdf4j'][key] = (
                {'accepted': answer['ok'], 'detail': answer['detail']} if answer is not None
                else {'accepted': None, 'detail': 'no answer'}
            )

    available = {
        'rdflib': {'available': True, 'version': rdflib.__version__},
        'jena': {'available': jena_ok},
        'rdf4j': {'available': rdf4j_ok},
    }
    if not rdf4j_ok:
        available['rdf4j']['reason'] = (
            'rdf4j-queryresultio jars are not in the RDF4J classpath'
            if states.get('rdf4j', {}).get('available') else 'RDF4J or a JDK is missing'
        )
    if not jena_ok:
        available['jena']['reason'] = 'JENA_HOME or a JDK is missing'

    suites: dict[str, dict] = {}
    for ext in ('srx', 'srj', 'csv', 'tsv'):
        members = [key for key, path in keys.items() if path.suffix.lstrip('.').lower() == ext]
        if not members:
            continue
        cortex: dict[str, bool] = {}
        for key in members:
            entry = answers.get(key)
            cortex[key] = (
                entry is not None and 'resolveFailure' not in entry
                and verdict_from_refusals(entry['refusals'])
            )
        oracle_names = [name for name in ('rdflib', 'jena', 'rdf4j') if available[name]['available']]
        suite_oracles: dict[str, dict] = {}
        for name in oracle_names:
            rows = []
            for key in members:
                answer = accepted[name].get(key, {'accepted': None, 'detail': 'no answer'})
                rows.append({
                    'id': key, 'kind': 'positive', 'expected': True,
                    'cortex': cortex[key], 'oracle': answer['accepted'],
                    'detail': answer['detail'],
                })
            suite_oracles[name] = agreement(rows)
        suites[ext] = {
            'format': SPARQL_RESULT_FORMATS[ext],
            'cases': len(members),
            'cortexAccepted': sum(1 for key in members if cortex[key]),
            'cortexSuiteAgree': sum(1 for key in members if cortex[key]),
            'oracles': suite_oracles,
        }
    return {
        'source': str(root / 'sparql'),
        'reference': 'https://github.com/w3c/rdf-tests/tree/main/sparql',
        'oracles': available,
        'suites': suites,
    }


def shacl_case_graphs(fixture: Path, base: str, case_id: str) -> tuple[Path, Path]:
    """The `(data, shapes)` files a case names in its `sht:Validate` action.

    A case file is not always self-contained: the action's `sht:dataGraph` and `sht:shapesGraph`
    may point at sibling files, and the RDF graph inside the case file is the case declaration
    plus the expected report rather than the data to validate. Reading the declaration is
    therefore the only way an external oracle asks the same question the suite asks.

    The declaration is read textually from the converted NTriples fixture because neither the
    original Turtle nor the converted NTriples is rdflib-parseable in the SHACL 1.2 suite (RDF
    1.2 triple-term syntax), and the converted file already resolved every graph IRI against
    `base`.
    """
    source = fixture / 'source'
    default = source / f'{case_id}.ttl'
    converted = fixture / 'nt' / f'{case_id}.nt'
    if not converted.is_file():
        return default, default
    text = converted.read_text(encoding='utf-8')
    found: dict[str, str] = {}
    for key in ('dataGraph', 'shapesGraph'):
        match = re.search(rf'<http://www\.w3\.org/ns/shacl-test#{key}> <([^>]+)>', text)
        if match:
            found[key] = match.group(1)

    def resolve(iri: str | None) -> Path:
        if iri is None or not iri.startswith(base):
            return default
        relative = iri[len(base):]
        # The conversion names a graph by its suite IRI without the `.ttl` suffix (`<>` becomes
        # `.../node/and-001`); a sibling file named in the action keeps its suffix.
        path = source / (relative if relative.endswith('.ttl') else f'{relative}.ttl')
        return path if path.is_file() else default

    data = resolve(found.get('dataGraph'))
    shapes = resolve(found['shapesGraph']) if 'shapesGraph' in found else data
    return data, shapes


def run_shacl(oracle_state: dict) -> dict:
    """The two SHACL Core fixtures: cortex-core's validator against pySHACL and Jena."""
    roots = [{'suite': name, 'root': str(root)} for name, root in SHACL_FIXTURES.items() if root.is_dir()]
    answers = run_node({'shacl': roots})['shacl']
    py_available = oracle_state['versions']['pyshacl']['available']
    jena_state = oracle_state['versions']['jena']
    result: dict[str, dict] = {}
    for root_job, suite in zip(roots, answers):
        name = root_job['suite']
        fixture = Path(root_job['root'])
        source = fixture / 'source'
        cortex = {case['id']: case['conforms'] for case in suite['cases']}
        rows = {oracle: [] for oracle in ('pyshacl', 'jena') if oracle != 'jena' or jena_state['available']}
        manifest = json.loads((fixture / 'manifest.json').read_text())
        graphs = {case['id']: shacl_case_graphs(fixture, manifest['source']['base'], case['id'])
                  for case in suite['cases']}
        if py_available:
            import pyshacl
            for case in suite['cases']:
                data_path, shapes_path = graphs[case['id']]
                if not data_path.is_file():
                    rows['pyshacl'].append({'id': case['id'], 'cortex': cortex[case['id']],
                                            'oracle': None, 'detail': 'no source file'})
                    continue
                try:
                    conforms, _, _ = pyshacl.validate(
                        data_graph=str(data_path), shacl_graph=str(shapes_path),
                        advanced=False, inference=None, abort_on_first=False,
                    )
                    rows['pyshacl'].append({'id': case['id'], 'cortex': cortex[case['id']],
                                            'oracle': bool(conforms), 'detail': ''})
                except Exception as error:  # the oracle declined this case
                    rows['pyshacl'].append({'id': case['id'], 'cortex': cortex[case['id']],
                                            'oracle': None, 'detail': str(error)[:160]})
        if jena_state['available']:
            java = oracle_state['java']
            classpath = oracle_state['jena_classpath']
            batch = [(case['id'], 'shacl', str(graphs[case['id']][0]), str(graphs[case['id']][1]))
                     for case in suite['cases']]
            answers_jena = run_java_oracle(java, classpath, 'JenaOracle', batch)
            for case in suite['cases']:
                answer = answers_jena.get(case['id'])
                rows['jena'].append({
                    'id': case['id'], 'cortex': cortex[case['id']],
                    'oracle': (None if answer is None else answer['ok']),
                    'detail': '' if answer is None else answer['detail'],
                })
        manifest = json.loads((fixture / 'manifest.json').read_text())
        result[name] = {
            'snapshot': manifest['source']['commit'][:12],
            'fixtureFiles': len(manifest['files']),
            'cases': len(suite['cases']),
            'cortexConforms': sum(1 for value in cortex.values() if value is True),
            'oracles': {oracle: agreement(rows[oracle]) for oracle in rows},
        }
    return result


def oracle_state() -> dict:
    """Locate oracles once; `java_oracles` is `(name, available, java, classpath, class)`."""
    java = find_java()
    versions = oracle_versions(java)
    state: dict = {'java': java, 'versions': versions, 'java_oracles': []}
    if java:
        javac = find_javac(java)
        classes = Path(tempfile.mkdtemp(prefix='cortex-competitor-oracle-'))
        jena = find_jena()
        if jena and javac:
            classpath = f'{classes / "JenaOracle"}:{jena[0]}/lib/*'
            compiled = compile_oracle('JenaOracle', java, javac, f'{jena[0]}/lib/*', classes)
            if compiled:
                state['java_oracles'].append(('jena', True, java, classpath, 'JenaOracle'))
                state['jena_classpath'] = classpath
        rdf4j = find_rdf4j()
        if rdf4j and javac:
            classpath = f'{classes / "RioOracle"}:{rdf4j}/*'
            compiled = compile_oracle('RioOracle', java, javac, f'{rdf4j}/*', classes)
            if compiled:
                state['java_oracles'].append(('rdf4j', True, java, classpath, 'RioOracle'))
            results_classpath = f'{classes / "RioResultsOracle"}:{rdf4j}/*'
            results_compiled = compile_oracle(
                'RioResultsOracle', java, javac, f'{rdf4j}/*', classes)
            if results_compiled:
                state['rdf4j_results'] = True
                state['rdf4j_results_classpath'] = results_classpath
    return state


def build(root: Path | None) -> dict:
    """Run the measurement and return the evidence document."""
    state = oracle_state()
    document: dict = {
        'generated': time.strftime('%Y-%m-%d', time.gmtime()),
        'oracles': state['versions'],
    }
    if root is not None:
        document['rdf'] = {'source': str(root), **run_rdf(root, state)}
        document['rdf12'] = run_rdf12(root, state)
        document['sparqlResults'] = run_sparql_results(root, state)
    document['shacl'] = run_shacl(state)
    return document


def summarise(document: dict) -> str:
    lines = ['competitor acceptance']
    for name, version in document.get('oracles', {}).items():
        if version.get('available'):
            lines.append(f'  oracle {name:<8} {version.get("version", "")}')
        else:
            lines.append(f'  oracle {name:<8} unavailable: {version.get("reason", "")}')
    for name, suite in document.get('rdf', {}).get('suites', {}).items():
        parts = []
        for oracle, counts in suite['oracles'].items():
            parts.append(f'{oracle} {counts["agree"]}/{counts["compared"]}')
        lines.append(f'  {name:<14} cases {suite["cases"]:>3}  ' + '  '.join(parts))
    for name, suite in document.get('rdf12', {}).get('suites', {}).items():
        parts = []
        for oracle, counts in suite['oracles'].items():
            parts.append(f'{oracle} {counts["agree"]}/{counts["compared"]}')
        lines.append(
            f'  rdf12/{name:<12} cases {suite["cases"]:>3}  cortex {suite["cortexSuiteAgree"]}  ' + '  '.join(parts)
        )
    for name, suite in document.get('sparqlResults', {}).get('suites', {}).items():
        parts = []
        for oracle, counts in suite['oracles'].items():
            parts.append(f'{oracle} {counts["agree"]}/{counts["compared"]}')
        lines.append(f'  results-{name:<6} cases {suite["cases"]:>3}  ' + '  '.join(parts))
    for name, suite in document.get('shacl', {}).items():
        parts = []
        for oracle, counts in suite['oracles'].items():
            parts.append(f'{oracle} {counts["agree"]}/{counts["compared"]}')
        lines.append(f'  shacl-{name:<8} cases {suite["cases"]:>3}  ' + '  '.join(parts))
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--w3c-root', help='a w3c/rdf-tests checkout (default: locate or download)')
    parser.add_argument('--out', help='write the evidence JSON here')
    parser.add_argument('--json', action='store_true', help='print the evidence JSON instead of the summary')
    args = parser.parse_args()
    root = locate_w3c_root(args.w3c_root)
    document = build(root)
    if args.out:
        Path(args.out).write_text(json.dumps(document, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    if args.json:
        print(json.dumps(document, indent=1, ensure_ascii=False))
    else:
        print(summarise(document))
    return 0


if __name__ == '__main__':
    sys.exit(main())
