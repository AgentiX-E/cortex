#!/usr/bin/env python3
"""RDF 1.2 competitor reading: canonical N-Triples/N-Quads and RDF/XML 1.2 graphs.

`tools/w3c-rdf12-suite.py` scores `cortex-io` on the W3C RDF 1.2 suits (269/269 decoded,
348/348 round trips, 82/82 `c14n`). `tools/competitor-acceptance.py` compares syntax
acceptance with Jena, RDF4J and rdflib. This tool closes the gap both leave open: **graph-level
competitor readings on the RDF 1.2 surface**, measured with the same expected files.

- **c14n**: for each of the 82 `c14n` cases (41 rdf-n-triples, 41 rdf-n-quads) the competitor
  reads the input with its own parser and writes the same syntax; the produced bytes are
  compared with the manifest's expected canonical document. Two readings are recorded:
  `exact` (byte for byte) and `normalised` (one trailing newline difference tolerated, because
  rdflib's N-Quads dataset serialiser appends a newline its N-Triples serialiser does not).
- **rdfxml12**: for the 29 eval inputs under `rdf/rdf12/rdf-xml/eval` the competitor parses the
  RDF/XML 1.2 document and writes N-Triples; those bytes are read by the RDF 1.2 result reader
  in `tools/w3c-rdf12-suite.py` (triple terms and directional literals included) and compared
  with the manifest's expected `.nt` graph by blank-node isomorphism. The two negative syntax
  inputs are recorded by whether the competitor rejects them.

Trust boundary: the reading is a measurement of fixed oracle versions, not a compliance claim.
RDF4J 5.3.3 does not read the RDF 1.2 surface (102/180 syntax acceptance, round 269) and is
recorded as unavailable for this reading rather than counted.

    python3 tools/rdf12-competitors.py --suite /tmp/cortex-w3c-rdf-tests
    python3 tools/rdf12-competitors.py --suite /tmp/cortex-w3c-rdf-tests \\
        --write ../cortex-docs/evidence/rdf12-competitors.json

Availability (each recorded by name when absent): a JDK (`JAVA_HOME` or `java` on PATH), a
Jena distribution (`JENA_HOME` or `/tmp/apache-jena-*`), `rdflib`.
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
import tempfile
import time
from pathlib import Path

import rdflib
from rdflib import Dataset, Graph

REPO = Path(__file__).resolve().parents[1]
HERE = REPO / 'tools'
ORACLE_SOURCE = HERE / 'competitor-oracle'
W3C_TOOL = HERE / 'w3c-rdf12-suite.py'
SAMPLE_LIMIT = 5

C14N_SUITES = (
    ('rdf-n-triples', 'ntriples', 'nt'),
    ('rdf-n-quads', 'nquads', 'nq'),
)
RDFLIB_FORMATS = {'ntriples': 'nt', 'nquads': 'nquads', 'rdfxml': 'xml'}


def _load_w3c_tool():
    spec = importlib.util.spec_from_file_location('tool_w3c_rdf12_suite_for_competitors', W3C_TOOL)
    if spec is None or spec.loader is None:
        raise RuntimeError(f'cannot load {W3C_TOOL}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def java_major(java: str) -> int:
    """The JDK feature release of one `java` binary, or 0 when it cannot be read."""
    try:
        done = subprocess.run([java, '-version'], capture_output=True, text=True)
        match = re.search(r'version "?(\d+)', done.stderr or done.stdout)
        return int(match.group(1)) if match else 0
    except Exception:
        return 0


def find_java() -> str | None:
    """Jena 6 needs JDK 21, so a JDK 21+ binary wins over whatever `java` is on PATH."""
    candidates: list[Path] = []
    if os.environ.get('JAVA_HOME'):
        candidates.append(Path(os.environ['JAVA_HOME']) / 'bin' / 'java')
    candidates += sorted(Path('/tmp').glob('jdk*/bin/java'))
    which = shutil.which('java')
    if which:
        candidates.append(Path(which))
    usable = [str(path) for path in candidates if path.is_file()]
    for candidate in usable:
        if java_major(candidate) >= 21:
            return candidate
    return usable[0] if usable else None


def find_javac(java: str) -> str | None:
    javac = Path(java).with_name('javac')
    return str(javac) if javac.is_file() else shutil.which('javac')


def find_jena() -> tuple[str, Path] | None:
    candidates = [os.environ.get('JENA_HOME'), '/tmp/apache-jena-6.4.0']
    candidates += [str(path) for path in sorted(Path('/tmp').glob('apache-jena-*'), reverse=True)]
    for candidate in candidates:
        if candidate and (Path(candidate) / 'lib').is_dir():
            return candidate, Path(candidate) / 'lib'
    return None


def oracle_versions(java: str | None) -> dict:
    """The oracle block recorded in the evidence; a missing oracle says why."""
    versions: dict = {'rdflib': {'available': True, 'version': rdflib.__version__}}
    jena = find_jena()
    if java and jena and find_javac(java):
        done = subprocess.run([java, '-version'], capture_output=True, text=True)
        first = (done.stderr or done.stdout).splitlines()[0] if (done.stderr or done.stdout) else ''
        versions['jena'] = {
            'available': True,
            'home': jena[0],
            'version': read_jena_version(jena[0], java),
            'java': first,
        }
    else:
        versions['jena'] = {'available': False, 'reason': 'JENA_HOME or a JDK is missing'}
    versions['rdf4j'] = {
        'available': False,
        'reason': 'RDF4J 5.3.3 does not read the RDF 1.2 surface (102/180 syntax acceptance)',
    }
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


def compile_oracle(java: str, javac: str, jena_home: str, out_dir: Path) -> Path | None:
    """Compile `Rdf12Oracle.java`; `None` when it cannot be compiled."""
    source = ORACLE_SOURCE / 'Rdf12Oracle.java'
    if not source.is_file():
        return None
    target = out_dir / 'Rdf12Oracle'
    target.mkdir(parents=True, exist_ok=True)
    done = subprocess.run(
        [javac, '-proc:none', '-cp', f'{jena_home}/lib/*', '-d', str(target), str(source)],
        capture_output=True, text=True,
    )
    return target if done.returncode == 0 else None


def run_java_jobs(java: str, classpath: str, jobs: list[dict]) -> dict:
    """Run one batch JVM; `jobs` are `{id, mode, format, path, base}`.

    Answers `id -> {ok: True, bytes: bytes}` or `{ok: False, detail: str}`. A JVM failure is a
    measurement failure and raises: a batch that dies half-way must not read as an oracle that
    refused every case.
    """
    payload = '\n'.join(
        '\t'.join([job['id'], job['mode'], job['format'], job['path'], job['base']]) for job in jobs
    ) + '\n'
    done = subprocess.run(
        [java, '-cp', classpath, 'Rdf12Oracle'],
        input=payload, capture_output=True, text=True,
    )
    if done.returncode != 0:
        raise RuntimeError(f'Rdf12Oracle exited {done.returncode}: {done.stderr[:400]}')
    import base64

    result: dict[str, dict] = {}
    for line in done.stdout.splitlines():
        parts = line.split('\t', 2)
        if len(parts) < 2:
            continue
        ident, status = parts[0], parts[1]
        detail = parts[2] if len(parts) > 2 else ''
        if status == 'ok':
            result[ident] = {'ok': True, 'bytes': base64.b64decode(detail)}
        else:
            result[ident] = {'ok': False, 'detail': detail[:200]}
    return result


def normalised_bytes(output: bytes) -> bytes:
    """`output` with exactly one trailing LF, for the tolerated-newline reading."""
    return output.rstrip(b'\n') + b'\n'


def score_c14n(cases: list[dict], produced: dict) -> dict:
    """Exact and tolerated-newline byte comparison per suite, plus capped samples."""
    suites: dict = {}
    samples: list[dict] = []
    for suite, _decoder, _ext in C14N_SUITES:
        subset = [case for case in cases if case['suite'] == suite]
        row = {'cases': len(subset), 'parsed': 0, 'exact': 0, 'normalised': 0}
        for case in subset:
            expected = Path(case['resultPath']).read_bytes()
            got = produced.get(case['key'])
            if got is None or not got.get('ok'):
                if len(samples) < SAMPLE_LIMIT:
                    samples.append({
                        'id': case['key'],
                        'kind': 'parse-error',
                        'detail': (got or {}).get('detail', 'no output')[:120],
                    })
                continue
            row['parsed'] += 1
            output = got['bytes']
            if output == expected:
                row['exact'] += 1
                row['normalised'] += 1
            elif normalised_bytes(output) == expected:
                row['normalised'] += 1
                if len(samples) < SAMPLE_LIMIT:
                    samples.append({'id': case['key'], 'kind': 'trailing-newline', 'detail': ''})
            elif len(samples) < SAMPLE_LIMIT:
                samples.append({'id': case['key'], 'kind': 'text-diff', 'detail': ''})
        suites[suite] = row
    return {
        'cases': len(cases),
        'parsed': sum(row['parsed'] for row in suites.values()),
        'exact': sum(row['exact'] for row in suites.values()),
        'normalised': sum(row['normalised'] for row in suites.values()),
        'bySuite': suites,
        'samples': samples,
    }


def rdflib_c14n_jobs(cases: list[dict]) -> dict:
    """Parse and re-serialise every c14n input with rdflib's N-Triples/N-Quads support."""
    produced: dict = {}
    for case in cases:
        format = 'nquads' if case['decoder'] == 'nquads' else 'nt'
        try:
            graph = Dataset() if format == 'nquads' else Graph()
            graph.parse(case['actionPath'], format=RDFLIB_FORMATS[case['decoder']])
            text = graph.serialize(format=format) or ''
            produced[case['key']] = {'ok': True, 'bytes': text.encode('utf-8')}
        except Exception as error:
            produced[case['key']] = {
                'ok': False,
                'detail': re.sub(r' at 0x[0-9a-fA-F]+', '', str(error))[:200],
            }
    return produced


def rdflib_graph_jobs(eval_cases: list[dict], negative_cases: list[dict]) -> tuple[dict, dict]:
    """Parse each RDF/XML 1.2 eval and negative input with rdflib's RDF/XML parser."""
    produced: dict = {}
    for case in eval_cases:
        try:
            graph = Graph()
            graph.parse(case['actionPath'], format='xml')
            text = graph.serialize(format='nt') or ''
            produced[case['id']] = {'ok': True, 'bytes': text.encode('utf-8')}
        except Exception as error:
            produced[case['id']] = {
                'ok': False,
                'detail': re.sub(r' at 0x[0-9a-fA-F]+', '', str(error))[:200],
            }
    rejected = {'cases': len(negative_cases), 'rejected': 0}
    for case in negative_cases:
        try:
            Graph().parse(case['actionPath'], format='xml')
        except Exception:
            rejected['rejected'] += 1
    return produced, rejected


def score_rdfxml12(eval_cases: list[dict], produced: dict, rejected: dict, w3c) -> dict:
    """Graph-level comparison of each competitor output with the expected N-Triples result."""
    parsed = 0
    isomorphic = 0
    samples: list[dict] = []
    with tempfile.TemporaryDirectory(prefix='rdf12-competitors-') as tmp:
        tmp_path = Path(tmp)
        for case in eval_cases:
            got = produced.get(case['id'])
            if got is None or not got.get('ok'):
                if len(samples) < SAMPLE_LIMIT:
                    samples.append({
                        'id': case['id'],
                        'kind': 'parse-error',
                        'detail': (got or {}).get('detail', 'no output')[:120],
                    })
                continue
            parsed += 1
            out_path = tmp_path / f'{case["id"]}.nt'
            out_path.write_bytes(got['bytes'])
            try:
                left = w3c.parse_result_file(out_path, False)
                right = w3c.parse_result_file(Path(case['resultPath']), False)
                if w3c.quads_isomorphic(left, right):
                    isomorphic += 1
                    continue
                kind = 'not-isomorphic'
            except Exception as error:
                kind = f'unreadable-output ({type(error).__name__})'
            if len(samples) < SAMPLE_LIMIT:
                samples.append({'id': case['id'], 'kind': kind, 'detail': ''})
    return {
        'cases': len(eval_cases),
        'parsed': parsed,
        'isomorphic': isomorphic,
        'negativeSyntax': rejected,
        'samples': samples,
    }


def rdfxml12_cases(root: Path, w3c) -> tuple[list[dict], list[dict]]:
    """The 29 eval inputs and the 2 negative syntax inputs of the rdf-xml 1.2 manifest."""
    eval_cases: list[dict] = []
    negative_cases: list[dict] = []
    for manifest in w3c.suite_manifests(root, 'rdf-xml')[0]:
        for entry in w3c.read_manifest_entries(manifest):
            if entry['kind'] == 'eval':
                eval_cases.append(entry)
            elif entry['kind'] == 'negative':
                negative_cases.append(entry)
    return eval_cases, negative_cases


def measure(root: Path, w3c) -> dict:
    """Run the competitors on one corpus checkout and return the evidence document."""
    java = find_java()
    versions = oracle_versions(java)
    cases = w3c.c14n_cases(root)
    eval_cases, negative_cases = rdfxml12_cases(root, w3c)

    document: dict = {
        'generated': time.strftime('%Y-%m-%d', time.gmtime()),
        'sources': {
            'w3c': 'w3c/rdf-tests rdf/rdf12',
            'reference': 'https://github.com/w3c/rdf-tests/tree/main/rdf/rdf12',
            'note': (
                'c14n: competitor input re-written by the competitor, compared byte for byte '
                'with the expected canonical document (exact, plus one tolerated trailing LF); '
                'rdfxml12: 29 eval inputs parsed by the competitor, written as N-Triples, '
                'parsed with tools/w3c-rdf12-suite.py and compared with the expected graph by '
                'blank-node isomorphism; the 2 negative syntax inputs are recorded by rejection.'
            ),
        },
        'oracles': versions,
        'c14n': {'cases': len(cases), 'oracles': {}},
        'rdfxml12': {
            'cases': len(eval_cases),
            'negativeSyntaxCases': len(negative_cases),
            'oracles': {},
        },
    }

    rdflib_c14n = rdflib_c14n_jobs(cases)
    document['c14n']['oracles']['rdflib'] = score_c14n(cases, rdflib_c14n)
    rdflib_graphs, rdflib_rejected = rdflib_graph_jobs(eval_cases, negative_cases)
    document['rdfxml12']['oracles']['rdflib'] = score_rdfxml12(
        eval_cases, rdflib_graphs, rdflib_rejected, w3c
    )

    jena = find_jena()
    if java and jena:
        javac = find_javac(java)
        compiled = None
        if javac:
            with tempfile.TemporaryDirectory(prefix='rdf12-oracle-') as classes:
                compiled = compile_oracle(java, javac, jena[0], Path(classes))
                if compiled is not None:
                    classpath = f'{compiled}:{jena[0]}/lib/*'
                    canonical_jobs = [
                        {
                            'id': case['key'],
                            'mode': 'canonical',
                            'format': case['decoder'],
                            'path': case['actionPath'],
                            'base': case['base'],
                        }
                        for case in cases
                    ]
                    graph_jobs = [
                        {
                            'id': case['id'],
                            'mode': 'graph',
                            'format': 'rdfxml',
                            'path': case['actionPath'],
                            'base': case['base'],
                        }
                        for case in eval_cases
                    ]
                    produced = run_java_jobs(java, classpath, canonical_jobs + graph_jobs)
                    c14n_produced = {key: value for key, value in produced.items()
                                     if key.startswith('rdf-n-')}
                    graph_produced = {key: value for key, value in produced.items()
                                      if not key.startswith('rdf-n-')}
                    document['c14n']['oracles']['jena'] = score_c14n(cases, c14n_produced)
                    rejected = {'cases': len(negative_cases), 'rejected': 0}
                    for case in negative_cases:
                        got = produced.get(case['id'])
                        if got is None or not got.get('ok'):
                            rejected['rejected'] += 1
                    document['rdfxml12']['oracles']['jena'] = score_rdfxml12(
                        eval_cases, graph_produced, rejected, w3c
                    )
        if 'jena' not in document['c14n']['oracles']:
            reason = {'parse-error': 'Rdf12Oracle did not compile'}
            document['c14n']['oracles']['jena'] = {'cases': len(cases), 'reason': reason['parse-error']}
            document['rdfxml12']['oracles']['jena'] = {
                'cases': len(eval_cases), 'reason': reason['parse-error'],
            }
    return document


def render(document: dict) -> str:
    lines = ['RDF 1.2 competitor reading (oracles: Jena, rdflib)']
    for name, version in document['oracles'].items():
        if version.get('available'):
            lines.append(f'  oracle {name:<7} {version.get("version", "")}')
        else:
            lines.append(f'  oracle {name:<7} unavailable: {version.get("reason", "")}')
    c14n = document['c14n']
    lines.append(f'  c14n ({c14n["cases"]} cases; exact / normalised bytes):')
    for oracle, row in c14n['oracles'].items():
        if 'exact' not in row:
            lines.append(f'    {oracle:<7} {row.get("reason", "not scored")}')
            continue
        parts = []
        for suite, suite_row in row['bySuite'].items():
            parts.append(f'{suite} {suite_row["exact"]}/{suite_row["cases"]}')
        lines.append(
            f'    {oracle:<7} parsed {row["parsed"]}/{row["cases"]}  exact {row["exact"]}'
            f'  normalised {row["normalised"]}  ({"; ".join(parts)})'
        )
    graphs = document['rdfxml12']
    lines.append(f'  rdfxml12 ({graphs["cases"]} eval inputs; graph isomorphism):')
    for oracle, row in graphs['oracles'].items():
        if 'isomorphic' not in row:
            lines.append(f'    {oracle:<7} {row.get("reason", "not scored")}')
            continue
        rejected = row.get('negativeSyntax', {'cases': 0, 'rejected': 0})
        lines.append(
            f'    {oracle:<7} parsed {row["parsed"]}/{row["cases"]}  isomorphic '
            f'{row["isomorphic"]}/{row["cases"]}  negative rejected '
            f'{rejected["rejected"]}/{rejected["cases"]}'
        )
        for sample in row.get('samples', [])[:2]:
            lines.append(f'      sample {sample["id"]}: {sample["kind"]}')
    return '\n'.join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--suite', help='a w3c/rdf-tests checkout (default: locate or download)')
    parser.add_argument('--write', help='write the evidence document to this path')
    parser.add_argument('--json', action='store_true', help='print the document instead of the summary')
    args = parser.parse_args(argv)
    w3c = _load_w3c_tool()
    root = w3c.locate_suite(args.suite)
    if root is None:
        print('the w3c/rdf-tests corpus is not available', file=sys.stderr)
        return 1
    document = measure(Path(root), w3c)
    if args.write:
        Path(args.write).write_text(
            json.dumps(document, indent=2, sort_keys=True) + '\n', encoding='utf-8'
        )
    if args.json:
        print(json.dumps(document, indent=2, sort_keys=True))
    else:
        print(render(document))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
