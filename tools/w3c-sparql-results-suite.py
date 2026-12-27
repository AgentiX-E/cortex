#!/usr/bin/env python3
"""W3C SPARQL results reading for the four SPARQL result input decoders.

The unit suite pins hand-picked vectors; the industry's own corpus is `w3c/rdf-tests`, whose
SPARQL 1.0/1.1/1.2 query-evaluation suites carry the expected result documents themselves:
`.srx` (SPARQL Results XML), `.srj` (SPARQL Results JSON), and the CSV/TSV result files. This
tool feeds every result document under `sparql/` to `cortex-io`'s four decoders through the built
`dist` and compares the decoded table with an independent reading of the same file:

- the **expected table** is computed with Python's standard library (`xml.etree`, `json`, `csv`
  and a small term reader for the TSV syntax), so it shares no code with the TypeScript decoders;
- every document that `rdflib` 7.6 can parse (it cannot represent RDF 1.2 triple terms) is also
  parsed with rdflib and the two readings are compared, which is the third-party oracle for the
  decoding itself;
- a refusal is a failure: every file in the corpus is a well-formed result document by
  construction.

The reading is a measurement, not a compliance claim: every failure cluster is reported with
counts and sample paths so the next round has its fix list. The suite is located through
`W3C_RDF_TESTS`, a `/tmp/rdf-tests*` extraction, a checkout inside `tools/`, or a tarball
download; when none is available the caller is told so by name.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import warnings
import xml.etree.ElementTree as ET
from decimal import Decimal, InvalidOperation
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
ARCHIVE = 'https://codeload.github.com/w3c/rdf-tests/tar.gz/refs/heads/main'
XSD = 'http://www.w3.org/2001/XMLSchema#'
XSD_STRING = XSD + 'string'
XML_LANG = '{http://www.w3.org/XML/1998/namespace}lang'

FORMAT_BY_EXTENSION = {'srx': 'srx', 'srj': 'srj', 'tsv': 'sparql-tsv', 'csv': 'sparql-csv'}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';

const registry = createBuiltinRegistry();
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const results = jobs.map((job) => {
  const resolved = registry.resolve(job.formatId, '1');
  if (!resolved.ok) {
    return { id: job.id, resolveFailure: resolved.refusal };
  }
  const bytes = new Uint8Array(readFileSync(job.path));
  const blob = { ref: { uri: job.uri, tenant: 'T', workspace: 'W' }, bytes };
  const outcome = resolved.value.decoder.decode(blob, { sourceHash: 'h', graph: 'g' });
  return {
    id: job.id,
    refusals: outcome.refusals.map((refusal) => ({ reason: refusal.reason, detail: refusal.detail })),
    chunks: outcome.chunks.map((chunk) => ({
      id: chunk.id,
      kind: chunk.kind,
      labels: chunk.labels ?? {},
      cells: chunk.cells ?? {},
      text: chunk.text,
    })),
  };
});
process.stdout.write(JSON.stringify(results));
"""


def locate_suite(explicit: str | None = None) -> Path | None:
    """Find a `w3c/rdf-tests` checkout: explicit, env, /tmp caches, repo fixture, then download."""
    candidates = [explicit, os.environ.get('W3C_RDF_TESTS')]
    for cached in sorted(Path(tempfile.gettempdir()).glob('rdf-tests*')):
        candidates.append(str(cached))
    for cached in sorted(Path(tempfile.gettempdir()).glob('w3c-rdf-tests-*')):
        candidates.append(str(cached))
    candidates.append(str(REPO / 'tools' / 'fixtures' / 'w3c-rdf-tests'))
    for candidate in candidates:
        if not candidate:
            continue
        root = Path(candidate)
        if (root / 'sparql').is_dir():
            return root
    cache = Path(tempfile.gettempdir()) / 'cortex-w3c-sparql-tests'
    if (cache / 'sparql').is_dir():
        return cache
    try:
        archive = Path(tempfile.gettempdir()) / 'cortex-w3c-rdf-tests.tar.gz'
        if not archive.is_file():
            with urllib.request.urlopen(ARCHIVE, timeout=30) as response:
                archive.write_bytes(response.read())
        extract = Path(tempfile.mkdtemp(prefix='w3c-rdf-tests-'))
        with tarfile.open(archive) as tar:
            tar.extractall(extract)
        roots = sorted(extract.glob('*/sparql'))
        if not roots:
            return None
        shutil.move(str(roots[0].parent), str(cache))
        return cache
    except Exception:
        return None


def _escape_token(value: str) -> str:
    out = []
    for character in value:
        if character == '\\':
            out.append('\\\\')
        elif character == '"':
            out.append('\\"')
        elif character == '\n':
            out.append('\\n')
        elif character == '\r':
            out.append('\\r')
        elif character == '\t':
            out.append('\\t')
        elif character == '\b':
            out.append('\\b')
        elif character == '\f':
            out.append('\\f')
        else:
            out.append(character)
    return ''.join(out)


def canonical_token(term) -> str:
    """The canonical term text the decoders use for a triple-term cell."""
    kind = term[0]
    if kind == 'uri':
        return f'<{term[1]}>'
    if kind == 'bnode':
        return f'_:{term[1]}'
    if kind == 'literal':
        _, value, datatype, language, direction = term
        text = f'"{_escape_token(value)}"'
        if language is not None:
            text += f'@{language}'
            if direction is not None:
                text += f'--{direction}'
        elif datatype is not None:
            text += f'^^<{datatype}>'
        return text
    if kind == 'triple':
        _, subject, predicate, obj = term
        return f'<<( {canonical_token(subject)} {canonical_token(predicate)} {canonical_token(obj)} )>>'
    raise ValueError(f'unknown term kind {kind!r}')


def cell_token(term):
    """A term as the chunk shape spells it: (kind, cell, datatype, language, direction) or None."""
    if term is None:
        return None
    kind = term[0]
    if kind == 'uri':
        return ('uri', term[1], None, None, None)
    if kind == 'bnode':
        return ('bnode', f'_:{term[1]}', None, None, None)
    if kind == 'literal':
        _, value, datatype, language, direction = term
        return ('literal', value, datatype, language, direction)
    if kind == 'triple':
        return ('triple', canonical_token(term), None, None, None)
    raise ValueError(f'unknown term kind {kind!r}')


def _local(tag: str) -> str:
    return tag.rsplit('}', 1)[-1]


def _xml_term(element):
    name = _local(element.tag)
    if name == 'uri':
        return ('uri', (element.text or '').strip())
    if name == 'bnode':
        return ('bnode', (element.text or '').strip())
    if name == 'literal':
        language = element.attrib.get(XML_LANG, element.attrib.get('xml:lang'))
        datatype = element.attrib.get('datatype')
        direction = element.attrib.get('its:dir')
        if direction is None:
            for key, value in element.attrib.items():
                if _local(key) == 'dir':
                    direction = value
        if direction is None:
            direction = None
        return ('literal', element.text or '', datatype, language, direction)
    if name == 'triple':
        parts = {_local(child.tag): child for child in element}
        return (
            'triple',
            _xml_wrapped_term(parts['subject']),
            _xml_wrapped_term(parts['predicate']),
            _xml_wrapped_term(parts['object']),
        )
    raise ValueError(f'unexpected term element <{name}>')


def _xml_wrapped_term(wrapper):
    children = list(wrapper)
    if len(children) != 1:
        raise ValueError(f'<{_local(wrapper.tag)}> carries {len(children)} term elements')
    return _xml_term(children[0])


def expected_srx(text: str):
    """Parse one SPARQL Results XML document with ElementTree into the expected table."""
    root = ET.fromstring(text)
    if _local(root.tag) != 'sparql':
        raise ValueError('root is not <sparql>')
    head = next(child for child in root if _local(child.tag) == 'head')
    variables = [child.attrib['name'] for child in head if _local(child.tag) == 'variable']
    boolean = next((child for child in root if _local(child.tag) == 'boolean'), None)
    if boolean is not None:
        return {'kind': 'ask', 'vars': variables, 'rows': None, 'boolean': (boolean.text or '').strip() == 'true'}
    results = next(child for child in root if _local(child.tag) == 'results')
    rows = []
    for result in results:
        bindings = {}
        for binding in result:
            name = binding.attrib['name']
            bindings[name] = _xml_term(list(binding)[0])
        rows.append([cell_token(bindings.get(variable)) for variable in variables])
    return {'kind': 'select', 'vars': variables, 'rows': rows}


def _json_term(node):
    kind = node['type']
    if kind == 'uri':
        return ('uri', node['value'])
    if kind == 'bnode':
        return ('bnode', node['value'])
    if kind == 'literal':
        return ('literal', node['value'], node.get('datatype'), node.get('xml:lang'), node.get('its:dir'))
    if kind == 'triple':
        value = node['value']
        return (
            'triple',
            _json_term(value['subject']),
            _json_term(value['predicate']),
            _json_term(value['object']),
        )
    raise ValueError(f'unknown JSON term type {kind!r}')


def expected_srj(text: str):
    """Parse one SPARQL Results JSON document with `json` into the expected table."""
    document = json.loads(text)
    variables = list(document['head'].get('vars', []))
    if 'boolean' in document:
        return {'kind': 'ask', 'vars': variables, 'rows': None, 'boolean': bool(document['boolean'])}
    rows = []
    for binding in document['results']['bindings']:
        rows.append(
            [cell_token(_json_term(binding[name])) if name in binding else None for name in variables]
        )
    return {'kind': 'select', 'vars': variables, 'rows': rows}


_TSV_ESCAPES = {'t': '\t', 'b': '\b', 'n': '\n', 'r': '\r', 'f': '\f', '"': '"', "'": "'", '\\': '\\'}


def _hex_escape(token: str, at: int, digits: int) -> str:
    body = token[at : at + digits]
    if len(body) != digits or any(c not in '0123456789abcdefABCDEF' for c in body):
        raise ValueError('invalid unicode escape')
    code = int(body, 16)
    if code > 0x10FFFF or 0xD800 <= code <= 0xDFFF:
        raise ValueError('invalid unicode escape')
    return chr(code)


def _tsv_iri(token: str, start: int):
    value = []
    index = start + 1
    forbidden = set('<>"{}|^`')
    while index < len(token):
        ch = token[index]
        if ch == '>':
            return ''.join(value), index + 1
        if ch == '\\':
            marker = token[index + 1 : index + 2]
            if marker == 'u':
                value.append(_hex_escape(token, index + 2, 4))
                index += 6
                continue
            if marker == 'U':
                value.append(_hex_escape(token, index + 2, 8))
                index += 10
                continue
            raise ValueError('only unicode escapes are allowed in an IRI')
        if ord(ch) <= 0x20 or ord(ch) == 0x7F or ch in forbidden:
            raise ValueError(f'character {ch!r} is not allowed in an IRI')
        value.append(ch)
        index += 1
    raise ValueError('unterminated IRI')


def parse_tsv_term(token: str):
    """Parse one SPARQL TSV term token into the shared term tuple."""
    if token.startswith('<'):
        value, next_index = _tsv_iri(token, 0)
        if next_index != len(token):
            raise ValueError('trailing content after an IRI')
        return ('uri', value)
    if token.startswith('_:'):
        label = token[2:]
        if not label or label.endswith('.'):
            raise ValueError('invalid blank node label')
        if not all(c.isalnum() or c in '_.-' for c in label):
            raise ValueError('invalid blank node label')
        return ('bnode', label)
    if token.startswith('"'):
        out = []
        index = 1
        while index < len(token):
            ch = token[index]
            if ch == '"':
                rest = token[index + 1 :]
                value = ''.join(out)
                if rest == '':
                    return ('literal', value, None, None, None)
                if rest.startswith('@'):
                    body = rest[1:]
                    direction = None
                    if '--' in body:
                        body, _, direction = body.partition('--')
                        if direction not in ('ltr', 'rtl'):
                            raise ValueError(f'unexpected text direction {direction!r}')
                    if not body:
                        raise ValueError('empty language tag')
                    return ('literal', value, None, body, direction)
                if rest.startswith('^^<'):
                    datatype, next_index = _tsv_iri(rest, 2)
                    if next_index != len(rest):
                        raise ValueError('trailing content after a datatype')
                    return ('literal', value, datatype, None, None)
                raise ValueError(f'unexpected literal suffix {rest!r}')
            if ch == '\\':
                marker = token[index + 1 : index + 2]
                if marker in ('u', 'U'):
                    digits = 4 if marker == 'u' else 8
                    out.append(_hex_escape(token, index + 2, digits))
                    index += 2 + digits
                    continue
                if marker not in _TSV_ESCAPES:
                    raise ValueError(f'unknown string escape \\{marker}')
                out.append(_TSV_ESCAPES[marker])
                index += 2
                continue
            out.append(ch)
            index += 1
        raise ValueError('unterminated string literal')
    if token in ('true', 'false'):
        return ('literal', token, XSD + 'boolean', None, None)
    if any(c in token for c in 'eE') and any(c in token for c in '0123456789'):
        return ('literal', token, XSD + 'double', None, None)
    if '.' in token and _numberish(token):
        return ('literal', token, XSD + 'decimal', None, None)
    if _numberish(token):
        return ('literal', token, XSD + 'integer', None, None)
    raise ValueError(f'invalid term {token!r}')


def _numberish(token: str) -> bool:
    body = token[1:] if token[:1] in '+-' else token
    return bool(body) and all(c in '0123456789.' for c in body)


def expected_tsv(text: str):
    lines = [line for line in text.splitlines() if line.strip() != '']
    variables = [field[1:] for field in lines[0].split('\t')]
    rows = []
    for line in lines[1:]:
        fields = line.split('\t')
        rows.append([None if field == '' else cell_token(parse_tsv_term(field)) for field in fields])
    return {'kind': 'select', 'vars': variables, 'rows': rows}


def expected_csv(text: str):
    lines = [line for line in text.splitlines() if line.strip() != '']
    reader = csv.reader(io.StringIO('\n'.join(lines)))
    parsed = list(reader)
    variables = [field.strip() for field in parsed[0]]
    return {'kind': 'select', 'vars': variables, 'rows': parsed[1:]}


def expected_table(path: Path):
    text = path.read_text(encoding='utf-8')
    suffix = path.suffix.lstrip('.')
    if suffix == 'srx':
        return expected_srx(text)
    if suffix == 'srj':
        return expected_srj(text)
    if suffix == 'tsv':
        return expected_tsv(text)
    if suffix == 'csv':
        return expected_csv(text)
    raise ValueError(f'unknown result file extension {suffix!r}')


def decoded_table(chunks) -> dict:
    """Read the chunk shape back into the comparison table."""
    head = next(chunk for chunk in chunks if chunk['kind'] == 'block')
    variables = json.loads(head['labels']['variables'])
    rows_chunks = [chunk for chunk in chunks if chunk['kind'] == 'row']
    if rows_chunks and 'boolean.kind' in rows_chunks[0]['labels']:
        if len(rows_chunks) != 1:
            raise ValueError('an ASK result must decode to one boolean row')
        return {
            'kind': 'ask',
            'vars': variables,
            'rows': None,
            'boolean': rows_chunks[0]['cells']['boolean'] == 'true',
        }
    rows = []
    for chunk in rows_chunks:
        cells = chunk['cells']
        labels = chunk['labels']
        row = []
        for variable in variables:
            kind = labels.get(f'{variable}.kind')
            if kind is None:
                if cells.get(variable, '') != '':
                    raise ValueError(f'unbound variable {variable} carries a cell')
                row.append(None)
            elif kind in ('uri', 'bnode', 'triple'):
                row.append((kind, cells[variable], None, None, None))
            elif kind == 'literal':
                row.append(
                    (
                        'literal',
                        cells[variable],
                        labels.get(f'{variable}.datatype'),
                        labels.get(f'{variable}.language'),
                        labels.get(f'{variable}.direction'),
                    )
                )
            else:
                raise ValueError(f'unknown kind {kind!r}')
        rows.append(row)
    return {'kind': 'select', 'vars': variables, 'rows': rows}


def decoded_csv(chunks) -> dict:
    """Read the CSV result chunk shape: variables from the header, raw cell strings per row."""
    head = next(chunk for chunk in chunks if chunk['kind'] == 'block')
    variables = json.loads(head['labels']['variables'])
    rows = [
        [chunk['cells'].get(variable, '') for variable in variables]
        for chunk in chunks
        if chunk['kind'] == 'row'
    ]
    return {'kind': 'select', 'vars': variables, 'rows': rows}


def compare_tables(expected: dict, actual: dict) -> str | None:
    if expected['kind'] != actual['kind']:
        return f"kind {actual['kind']} != {expected['kind']}"
    if expected['kind'] == 'ask':
        if bool(expected['boolean']) != bool(actual['boolean']):
            return f"boolean {actual['boolean']} != {expected['boolean']}"
        return None
    if expected['vars'] != actual['vars']:
        return f"vars {actual['vars']} != {expected['vars']}"
    if len(expected['rows']) != len(actual['rows']):
        return f"row count {len(actual['rows'])} != {len(expected['rows'])}"
    for index, (want, got) in enumerate(zip(expected['rows'], actual['rows'])):
        if want != got:
            return f'row {index + 1}: {got!r} != {want!r}'
    return None


_RDFLIB_PARSERS = {}


def _rdflib_parser(suffix: str):
    if not _RDFLIB_PARSERS:
        import logging

        from rdflib.plugins.sparql.results.csvresults import CSVResultParser
        from rdflib.plugins.sparql.results.jsonresults import JSONResultParser
        from rdflib.plugins.sparql.results.tsvresults import TSVResultParser
        from rdflib.plugins.sparql.results.xmlresults import XMLResultParser

        # rdflib logs a traceback for ill-typed lexical forms (the suite exercises `"xyz"^^xsd:integer`);
        # those literals are still usable terms and the warning drowns the reading on stderr.
        logging.getLogger('rdflib').setLevel(logging.CRITICAL)
        _RDFLIB_PARSERS.update(
            srx=XMLResultParser,
            srj=JSONResultParser,
            csv=CSVResultParser,
            tsv=TSVResultParser,
        )
    return _RDFLIB_PARSERS[suffix]()


def _rdflib_table(path: Path) -> dict:
    from rdflib.term import BNode, Literal, URIRef

    parser = _rdflib_parser(path.suffix.lstrip('.'))
    with path.open('rb') as handle, warnings.catch_warnings():
        warnings.simplefilter('ignore')
        result = parser.parse(handle)
    variables = [str(variable) for variable in result.vars]
    if result.type == 'ASK':
        return {'kind': 'ask', 'vars': variables, 'rows': None, 'boolean': bool(result.askAnswer)}
    rows = []
    for binding in result.bindings:
        row = []
        for variable in result.vars:
            term = binding.get(variable)
            if term is None:
                term = binding.get(str(variable))
            if term is None:
                row.append(None)
                continue
            if isinstance(term, URIRef):
                row.append(('uri', str(term), None, None, None))
            elif isinstance(term, BNode):
                row.append(('bnode', '_:' + str(term), None, None, None))
            elif isinstance(term, Literal):
                datatype = str(term.datatype) if term.datatype is not None else None
                language = str(term.language) if term.language is not None else None
                row.append(('literal', str(term), datatype, language, None))
            else:
                raise ValueError(f'unsupported rdflib term {term!r}')
        rows.append(row)
    return {'kind': 'select', 'vars': [str(v) for v in result.vars], 'rows': rows}


def _normalise_literal(term):
    """Normalise a literal tuple so numeric value equality and rdflib quirks survive.

    Two readings of the same document may differ in lexical form while denoting the same literal:
    rdflib normalises `xsd:float`/`xsd:double`/`xsd:decimal`/`xsd:integer` values and rewrites
    `Z` timezone designators. Comparing by value for numeric types and by canonical timezone for
    date/dateTime keeps the oracle an oracle for the term identity, not for the spelling of the
    lexical form.
    """
    if term is None or term[0] != 'literal':
        return term
    _, value, datatype, language, _direction = term
    if datatype == XSD_STRING:
        datatype = None
    if datatype == XSD + 'integer':
        try:
            return ('literal', ('num', int(value)), datatype, language, None)
        except ValueError:
            pass
    if datatype == XSD + 'decimal':
        try:
            return ('literal', ('num', Decimal(value)), datatype, language, None)
        except InvalidOperation:
            pass
    if datatype == XSD + 'double':
        try:
            return ('literal', _number(float(value)), datatype, language, None)
        except ValueError:
            pass
    if datatype == XSD + 'float':
        try:
            return ('literal', _number(float(value)), datatype, language, None)
        except ValueError:
            pass
    if datatype == XSD + 'boolean':
        return ('literal', ('bool', value in ('true', '1')), datatype, language, None)
    if datatype == XSD + 'dayTimeDuration' and value in ('PT0S', 'P0D'):
        value = 'P0D'
    if datatype == XSD + 'dateTime':
        if value.endswith('Z'):
            value = value[:-1] + '+00:00'
    elif datatype == XSD + 'date':
        if value.endswith('Z'):
            value = value[:-1]
    return ('literal', value, datatype, language, None)


def _number(value: float):
    if math.isnan(value):
        return 'nan'
    return value


def _normalise_table(table: dict) -> dict:
    if table['kind'] == 'ask':
        return table
    rows = [[_normalise_literal(term) for term in row] for row in table['rows']]
    return {'kind': 'select', 'vars': table['vars'], 'rows': rows}


def _node_reading(root: Path, jobs: list[dict]) -> dict[str, dict]:
    completed = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=str(REPO),
        input=json.dumps(jobs),
        capture_output=True,
        text=True,
        timeout=600,
    )
    if completed.returncode != 0:
        raise RuntimeError(f'node driver failed: {completed.stderr[-2000:]}')
    readings = {}
    for entry in json.loads(completed.stdout):
        readings[entry['id']] = entry
    return readings


def collect_files(root: Path) -> list[Path]:
    sparql = root / 'sparql'
    files = [
        path
        for path in sorted(sparql.rglob('*'))
        if path.is_file() and path.suffix.lstrip('.') in FORMAT_BY_EXTENSION
    ]
    return files


def reading(root: Path) -> dict:
    files = collect_files(root)
    jobs = [
        {
            'id': str(path.relative_to(root)),
            'path': str(path),
            'formatId': FORMAT_BY_EXTENSION[path.suffix.lstrip('.')],
            'uri': '/'.join(path.relative_to(root).parts),
        }
        for path in files
    ]
    outputs = _node_reading(root, jobs)
    by_format: dict[str, dict] = {}
    failures: list[dict] = []
    passed = 0
    rdflib_checked = 0
    rdflib_agreed = 0
    rdflib_skipped = 0
    rdflib_diverged: list[str] = []
    for path, job in zip(files, jobs):
        suffix = path.suffix.lstrip('.')
        bucket = by_format.setdefault(suffix, {'total': 0, 'passed': 0})
        bucket['total'] += 1
        expected = expected_table(path)
        entry = outputs[job['id']]
        if 'resolveFailure' in entry:
            failures.append({'path': job['id'], 'reason': 'resolve', 'detail': str(entry['resolveFailure'])})
            continue
        if entry['refusals']:
            failures.append({'path': job['id'], 'reason': 'refused', 'detail': entry['refusals'][0]['detail']})
            continue
        try:
            actual = decoded_csv(entry['chunks']) if suffix == 'csv' else decoded_table(entry['chunks'])
            mismatch = compare_tables(expected, actual)
        except Exception as error:  # noqa: BLE001 - a malformed reading is a failure, not a crash
            mismatch = str(error)
        if mismatch is not None:
            failures.append({'path': job['id'], 'reason': 'mismatch', 'detail': mismatch})
            continue
        bucket['passed'] += 1
        passed += 1
        if suffix == 'csv':
            continue
        try:
            reference = _rdflib_table(path)
        except Exception:  # noqa: BLE001 - rdflib cannot represent RDF 1.2 triple terms
            rdflib_skipped += 1
            continue
        rdflib_checked += 1
        if _normalise_table(reference) == _normalise_table(actual):
            rdflib_agreed += 1
        else:
            rdflib_diverged.append(job['id'])
    return {
        'source': 'w3c/rdf-tests sparql results',
        'reference': 'https://github.com/w3c/rdf-tests/tree/main/sparql',
        'total': len(files),
        'passed': passed,
        'byFormat': by_format,
        'failures': failures,
        'rdflib': {
            'checked': rdflib_checked,
            'agreed': rdflib_agreed,
            'skipped': rdflib_skipped,
            'diverged': rdflib_diverged,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--suite', help='path to a w3c/rdf-tests checkout')
    parser.add_argument('--json', action='store_true', help='print the reading as JSON')
    parser.add_argument('--out', help='write the reading as JSON to this path')
    args = parser.parse_args()
    root = locate_suite(args.suite)
    if root is None:
        print('w3c/rdf-tests suite not found: set W3C_RDF_TESTS or pass --suite', file=sys.stderr)
        return 2
    result = reading(root)
    if args.out:
        Path(args.out).write_text(json.dumps(result, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    if args.json:
        print(json.dumps(result, indent=2, sort_keys=True))
    else:
        print(f"w3c/rdf-tests sparql results: {result['passed']}/{result['total']} passed")
        for suffix, bucket in sorted(result['byFormat'].items()):
            print(f"  {suffix}: {bucket['passed']}/{bucket['total']}")
        rdflib_block = result['rdflib']
        print(
            f"  rdflib cross-check: {rdflib_block['agreed']}/{rdflib_block['checked']}"
            f" agreed, {rdflib_block['skipped']} skipped, {len(rdflib_block['diverged'])} diverged"
        )
        for failure in result['failures'][:10]:
            print(f"  FAIL {failure['path']}: {failure['detail'][:200]}")
    return 0 if result['passed'] == result['total'] and not result['rdflib']['diverged'] else 1


if __name__ == '__main__':
    sys.exit(main())
