#!/usr/bin/env python3
"""Acceptance-coverage audit for the forty-two input formats and twenty-one export formats.

The question this answers is not "does the decoder work" -- each format's suite already answers
that -- but "what independent evidence stands behind each format". For every format the built
`cortex-io` registry lists, the audit records the basis its acceptance rests on:

- `w3c-suite`: an official W3C test suite or manifest read through the format;
- `third-party-corpus`: an upstream corpus or fixtures carrying an independent oracle;
- `third-party-fixture`: a document produced by a foreign implementation (SDK serialiser, real
  index export) and read back structurally;
- `competitor-oracle`: a second implementation (`rdflib`, `Jena`, `RDF4J`, `pySHACL`) judged
  against the suite's own expected result;
- `independent-interop`: a foreign writer's bytes decoded (or foreign reader parsing what
  `cortex-io` wrote);
- `in-repo-tests`: only this repository's own fixtures and expectations.

A format with only `in-repo-tests` is a gap: its acceptance is self-referential. The audit names
those gaps explicitly in `totals.inputGaps` / `totals.exportGaps` instead of averaging them into a
coverage percentage, and it fails when the registry adds or renames a format without a recorded
basis or when a recorded evidence file / tool test no longer exists.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DEFAULT_EVIDENCE = next(
    (root / 'evidence' for root in DOCS_ROOTS if (root / 'evidence').is_dir()),
    DOCS_ROOTS[-1] / 'evidence',
)

NODE_DRIVER = r"""
import { createBuiltinRegistry, exportMetadata } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
process.stdout.write(JSON.stringify({
  inputs: registry.capabilities().map((row) => row.formatId),
  exports: exportMetadata().map((row) => row.format),
}));
"""

KIND_MEANING = {
    'w3c-suite': 'official W3C test suite or manifest read through the format',
    'third-party-corpus': 'upstream corpus/fixtures with an independent oracle',
    'third-party-fixture': 'document produced by a foreign implementation and read back structurally',
    'competitor-oracle': 'second implementation judged against the suite expectation',
    'independent-interop': 'foreign writer bytes decoded, or foreign reader parsing the export',
    'in-repo-tests': "only this repository's own fixtures and expectations",
}

# kind, evidence file in cortex-docs/evidence, or test path in this repository
Basis = tuple[str, str | None, str | None]


def _e(kind: str, evidence: str) -> Basis:
    return (kind, evidence, None)


def _t(kind: str, test: str) -> Basis:
    return (kind, None, test)


def _r() -> Basis:
    return ('in-repo-tests', None, None)


INPUT_BASIS: dict[str, tuple[Basis, ...]] = {
    'agent-trace': (_e('third-party-fixture', 'derived-inputs.json'),),
    'biopax': (_e('third-party-corpus', 'biopax.json'),),
    'clif': (_e('third-party-corpus', 'clif.json'),),
    'codegraph': (_e('third-party-fixture', 'derived-inputs.json'),),
    'csv': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'docx': (_t('independent-interop', 'tools/__tests__/test_docx_interop.py'),),
    'dsn': (_e('third-party-corpus', 'dsn.json'),),
    'eml': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'html': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'jsonl': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'jsonld': (_e('w3c-suite', 'w3c-jsonld-suite.json'),),
    'markdown': (_t('third-party-corpus', 'tools/__tests__/test_input_interop.py'),),
    'nquads': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _e('competitor-oracle', 'competitor-acceptance.json'),
    ),
    'ntriples': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _e('competitor-oracle', 'competitor-acceptance.json'),
    ),
    'obo': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'obo-graphs': (_e('third-party-corpus', 'obographs.json'),),
    'okf': (_e('third-party-corpus', 'okf.json'),),
    'owl-functional': (_e('w3c-suite', 'owl2-suite.json'),),
    'owl-xml': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'parquet': (_t('independent-interop', 'tools/__tests__/test_parquet_interop.py'),),
    'pdf': (_t('independent-interop', 'tools/__tests__/test_pdf_interop.py'),),
    'r2rml': (_e('third-party-corpus', 'r2rml.json'),),
    'rdfa': (_e('w3c-suite', 'rdfa-suite.json'),),
    'rdfxml': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _e('competitor-oracle', 'competitor-acceptance.json'),
    ),
    'rif': (_e('third-party-corpus', 'rif.json'),),
    'ruleml': (_e('third-party-corpus', 'ruleml.json'),),
    'shacl': (
        _e('w3c-suite', 'skos-shacl.json'),
        _t('w3c-suite', 'tools/__tests__/test_shacl_snapshot_suites.py'),
        _e('competitor-oracle', 'competitor-acceptance.json'),
    ),
    'skos': (_e('third-party-corpus', 'skos-shacl.json'),),
    'sparql-csv': (_e('w3c-suite', 'w3c-sparql-results-suite.json'),),
    'sparql-tsv': (_e('w3c-suite', 'w3c-sparql-results-suite.json'),),
    'sql': (_t('independent-interop', 'tools/__tests__/test_sql_interop.py'),),
    'srj': (_e('w3c-suite', 'w3c-sparql-results-suite.json'),),
    'srx': (_e('w3c-suite', 'w3c-sparql-results-suite.json'),),
    'swrl': (_e('third-party-corpus', 'swrl.json'),),
    'transcript': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'trig': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _e('competitor-oracle', 'competitor-acceptance.json'),
    ),
    'tsv': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'turtle': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _e('competitor-oracle', 'competitor-acceptance.json'),
    ),
    'wikitext': (_e('third-party-corpus', 'wikitext.json'),),
    'xlsx': (_t('independent-interop', 'tools/__tests__/test_xlsx_interop.py'),),
    'xml': (_t('independent-interop', 'tools/__tests__/test_input_interop.py'),),
    'xtm': (_e('third-party-corpus', 'xtm.json'),),
}

EXPORT_BASIS: dict[str, tuple[Basis, ...]] = {
    'turtle': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _t('independent-interop', 'tools/__tests__/test_export_interop.py'),
    ),
    'ntriples': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _t('independent-interop', 'tools/__tests__/test_export_interop.py'),
    ),
    'nquads': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _t('independent-interop', 'tools/__tests__/test_export_interop.py'),
    ),
    'trig': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _t('independent-interop', 'tools/__tests__/test_export_interop.py'),
    ),
    'rdfxml': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _t('independent-interop', 'tools/__tests__/test_export_interop.py'),
    ),
    'jsonld': (
        _e('w3c-suite', 'w3c-rdf-suite.json'),
        _t('independent-interop', 'tools/__tests__/test_export_interop.py'),
    ),
    'owl-functional': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'owl-xml': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'manchester': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'skos': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'shacl': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'sparql-json': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
    'sparql-xml': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
    'sparql-csv': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
    'sparql-tsv': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
    'csv': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'tsv': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'okf': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
    'obo': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
    'obo-graphs-json': (
        _e('independent-interop', 'export-acceptance.json'),
        _t('independent-interop', 'tools/__tests__/test_export_oracle.py'),
    ),
    'obo-graphs-yaml': (_t('independent-interop', 'tools/__tests__/test_export_interop.py'),),
}


def registry_formats() -> dict[str, list[str]]:
    """Ask the built registry which input and export formats it publishes."""
    done = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )
    if done.returncode != 0:
        raise RuntimeError(f'the registry driver failed: {done.stderr.strip()}')
    payload = json.loads(done.stdout)
    return {'inputs': payload['inputs'], 'exports': payload['exports']}


def _rows(formats: list[str], table: dict[str, tuple[Basis, ...]]) -> list[dict]:
    missing = [fmt for fmt in formats if fmt not in table]
    unknown = sorted(set(table) - set(formats))
    if missing or unknown:
        raise KeyError(f'format basis mismatch: missing {missing}, unknown {unknown}')
    rows = []
    for fmt in formats:
        entries = []
        for kind, evidence, test in table[fmt]:
            if kind not in KIND_MEANING:
                raise KeyError(f'unknown basis kind {kind!r} for {fmt}')
            entry: dict[str, str] = {'kind': kind}
            if evidence is not None:
                entry['evidence'] = evidence
            if test is not None:
                entry['test'] = test
            entries.append(entry)
        rows.append(
            {
                'format': fmt,
                'external': any(kind != 'in-repo-tests' for kind, _, _ in table[fmt]),
                'basis': entries,
            }
        )
    return rows


def missing_sources(reading: dict, evidence_dir: Path | None) -> list[str]:
    """Return every basis reference that does not resolve to a file on disk."""
    missing: list[str] = []
    for section in ('inputs', 'exports'):
        for row in reading[section]:
            for entry in row['basis']:
                evidence = entry.get('evidence')
                if evidence is not None and evidence_dir is not None:
                    if not (evidence_dir / evidence).is_file():
                        missing.append(f'evidence/{evidence}')
                test = entry.get('test')
                if test is not None and not (REPO / test).is_file():
                    missing.append(test)
    return missing


def build_reading(evidence_dir: Path | None = None) -> dict:
    """Build the whole audit reading from the registry and the curated basis tables."""
    formats = registry_formats()
    inputs = _rows(formats['inputs'], INPUT_BASIS)
    exports = _rows(formats['exports'], EXPORT_BASIS)
    reading = {
        'generatedBy': 'tools/io-spectrum-audit.py',
        'kinds': KIND_MEANING,
        'inputs': inputs,
        'exports': exports,
        'totals': {
            'inputs': len(inputs),
            'inputsExternal': sum(1 for row in inputs if row['external']),
            'inputGaps': [row['format'] for row in inputs if not row['external']],
            'exports': len(exports),
            'exportsExternal': sum(1 for row in exports if row['external']),
            'exportGaps': [row['format'] for row in exports if not row['external']],
        },
    }
    missing = missing_sources(reading, evidence_dir)
    if missing:
        raise FileNotFoundError(f'basis references missing files: {missing}')
    return reading


def render(reading: dict) -> str:
    return json.dumps(reading, indent=2, sort_keys=True) + '\n'


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--evidence-dir', type=Path, default=DEFAULT_EVIDENCE)
    parser.add_argument('--out', type=Path)
    parser.add_argument('--check', type=Path)
    args = parser.parse_args(argv)
    evidence_dir = args.evidence_dir if args.evidence_dir.is_dir() else None
    reading = build_reading(evidence_dir)
    text = render(reading)
    if args.check is not None:
        if not args.check.is_file():
            print(f'missing committed reading: {args.check}', file=sys.stderr)
            return 1
        if args.check.read_text() != text:
            print(f'reading drift: {args.check} does not match the registry', file=sys.stderr)
            return 1
        print('matches')
        return 0
    if args.out is not None:
        args.out.write_text(text)
        print(f'wrote {args.out}')
        return 0
    sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
