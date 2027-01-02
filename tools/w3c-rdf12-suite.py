#!/usr/bin/env python3
"""W3C RDF 1.2 test-suite reading for the product-side RDF readers.

`tools/w3c-rdf-suite.py` answers the RDF 1.1 question: every positive, negative and eval case of
`rdf-turtle`, `rdf-trig`, `rdf-n-triples`, `rdf-n-quads` and `rdf-xml` through the built decoders,
with eval graphs compared to the manifest's expected result. This tool answers the RDF 1.2
question for the syntaxes the readers and writers accept the 1.2 surface of: `rdf-turtle`,
`rdf-trig`, `rdf-n-triples`, `rdf-n-quads` and `rdf-xml`, under `rdf/rdf12`.

- **decoding**: every positive, negative and eval case under each suite's `syntax/` and `eval/`
  manifest is fed to the matching `cortex-io` decoder through the built `dist`. A positive case
  passes when no hard (`decode-failed`/`signature-mismatch`) refusal is reported; a negative case
  passes when at least one refusal is reported; an eval case passes when it decodes without hard
  refusals and the reconstructed graph or dataset is isomorphic to the manifest's expected `.nt`
  or `.nq` result.
- **export**: every eval result file is converted by `cortex-playground`'s `convertUpload` into
  an export input and written by `cortex-io` as RDF 1.2 Turtle, TriG, N-Triples and N-Quads; each
  output is read back by the cortex-io decoder and must be isomorphic to the expected result. A
  graph without RDF 1.2 terms is written as RDF 1.1 bytes; a graph with them announces the
  version it needs and carries them in the four syntaxes. The section also counts how many result
  files carry triple terms and directional strings so the reading states what it exercised.
- **expected results**: the expected files themselves use the RDF 1.2 surface (`<<( s p o )>>`
  triple terms and `@lang--ltr` directions), which the `rdflib` 7.6 oracle cannot parse, so the
  comparison uses a small reader for the N-Triples/N-Quads 1.2 result grammar and an isomorphism
  search over blank-node colour refinement. Language tags compare case-insensitively and a
  directional literal carries `rdf:dirLangString`; a plain literal carries `xsd:string`.
- **canonicalisation**: the `c14n` manifests of the N-Triples and N-Quads suites (41 cases each,
  `TestNTriplesPositiveC14N`/`TestNQuadsPositiveC14N`) feed each input through the production
  upload path (`convertUpload`) and the `canonical` variant of the same two writers, and the
  produced text is compared byte for byte with the manifest's `-c14n` expected file.
- **not in scope**: the `rdf-semantics` directory is recorded as skipped, not scored. The reading
  is a measurement of the codecs' 1.2 surface, not a compliance claim.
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

from rdflib import Graph, Namespace, URIRef

REPO = Path(__file__).resolve().parents[1]
ARCHIVE = 'https://codeload.github.com/w3c/rdf-tests/tar.gz/refs/heads/main'
MANIFEST_BASE = 'https://w3c.github.io/rdf-tests/rdf/rdf12/'

MF = Namespace('http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#')
RDF = Namespace('http://www.w3.org/1999/02/22-rdf-syntax-ns#')
XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string'
RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString'
RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString'

#: `(suite directory, ingestion decoder)` for every RDF 1.2 syntax suite in scope.
SUITES = (
    ('rdf-turtle', 'turtle'),
    ('rdf-trig', 'trig'),
    ('rdf-n-triples', 'ntriples'),
    ('rdf-n-quads', 'nquads'),
    ('rdf-xml', 'rdfxml'),
)
#: The suites with a canonicalisation manifest, and the writer whose `canonical` variant scores it.
C14N_SUITES = (
    ('rdf-n-triples', 'ntriples'),
    ('rdf-n-quads', 'nquads'),
)
EXPORT_FORMATS = ('turtle', 'trig', 'ntriples', 'nquads')
EXPORT_BASE = 'http://example.invalid/base/'
FAILURE_SAMPLES = 5

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { nquadsAdapter, ntriplesAdapter, rdfxmlAdapter, trigAdapter, turtleAdapter } from './packages/cortex-io/dist/index.js';
import { convertUpload } from './packages/cortex-playground/dist/index.js';
import { exportKnowledge } from './packages/cortex-io/dist/index.js';

const adapters = { ntriples: ntriplesAdapter, nquads: nquadsAdapter, turtle: turtleAdapter, trig: trigAdapter, rdfxml: rdfxmlAdapter };
const FORMATS = ['turtle', 'trig', 'ntriples', 'nquads'];
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const decode = (jobs.decode ?? []).map((job) => {
  const bytes = job.text !== undefined ? new TextEncoder().encode(job.text) : new Uint8Array(readFileSync(job.path));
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
const c14n = await Promise.all(
  (jobs.c14n ?? []).map(async (job) => {
    const bytes = new Uint8Array(readFileSync(job.path));
    const reading = await convertUpload(job.path, bytes);
    if (!reading.ok) {
      return { id: job.id, error: reading.refusals.map((r) => `${r.reason}: ${r.detail}`).join('; ') };
    }
    if (reading.input.kind !== 'graph') return { id: job.id, error: `converted to ${reading.input.kind}` };
    try {
      const text = exportKnowledge(reading.input, job.format, { variant: 'canonical' }).text;
      return { id: job.id, text };
    } catch (error) {
      return { id: job.id, error: String(error && error.message ? error.message : error) };
    }
  }),
);
process.stdout.write(JSON.stringify({ decode, roundtrip, c14n }));
"""


def _uri_path(uri: URIRef) -> Path:
    return Path(url2pathname(urlparse(str(uri)).path))


def locate_suite(explicit: str | None = None) -> Path | None:
    """Find a `w3c/rdf-tests` checkout that carries the `rdf12` suites."""
    candidates = [explicit, os.environ.get('W3C_RDF_TESTS'), '/tmp/rdf-tests-main']
    candidates.append(str(REPO / 'tools' / 'fixtures' / 'w3c-rdf-tests'))
    for candidate in candidates:
        if candidate:
            root = Path(candidate)
            if (root / 'rdf' / 'rdf12' / 'rdf-turtle' / 'manifest.ttl').is_file():
                return root
    cache = Path(tempfile.gettempdir()) / 'cortex-w3c-rdf-tests'
    if (cache / 'rdf' / 'rdf12' / 'rdf-turtle' / 'manifest.ttl').is_file():
        return cache
    try:
        archive = Path(tempfile.gettempdir()) / 'cortex-w3c-rdf-tests.tar.gz'
        if not archive.is_file():
            with urllib.request.urlopen(ARCHIVE, timeout=20) as response:
                archive.write_bytes(response.read())
        extract = Path(tempfile.mkdtemp(prefix='w3c-rdf-tests-'))
        with tarfile.open(archive) as tar:
            tar.extractall(extract)
        roots = sorted(extract.glob('*/rdf/rdf12/rdf-turtle/manifest.ttl'))
        if not roots:
            return None
        shutil.move(str(roots[0].parents[3]), str(cache))
        return cache
    except Exception:
        return None


def read_manifest_entries(path: Path) -> list[dict]:
    """Read one manifest's `mf:entries` into flat cases; unknown test types are kept aside."""
    graph = Graph().parse(path, format='turtle')
    manifest = next(graph.subjects(RDF.type, MF.Manifest), None)
    if manifest is None:
        return []
    assumed = graph.value(manifest, MF.assumedTestBase)
    base = str(assumed) if assumed is not None else f'{MANIFEST_BASE}{path.parent.parent.name}/'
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
            elif type_name.endswith('PositiveC14N'):
                kind = 'c14n'
            else:
                kind = None
            action = graph.value(entry, MF.action)
            result = graph.value(entry, MF.result)
            action_path = _uri_path(action) if isinstance(action, URIRef) else None
            relative = (
                action_path.relative_to(path.parent).as_posix() if action_path is not None else None
            )
            cases.append(
                {
                    'id': str(entry).rsplit('#', 1)[-1],
                    'name': str(graph.value(entry, MF.name) or str(entry).rsplit('#', 1)[-1]),
                    'kind': kind,
                    'type': type_name,
                    'action': str(action),
                    'actionPath': str(action_path) if action_path is not None else None,
                    'uri': f'{base}{relative}' if relative is not None else base,
                    'resultPath': str(_uri_path(result)) if isinstance(result, URIRef) else None,
                    'base': base,
                }
            )
        node = graph.value(node, RDF.rest)
    return cases


def suite_manifests(root: Path, suite: str) -> tuple[list[Path], list[str]]:
    """The suite's included manifests in scope, plus the `mf:include` targets skipped by name."""
    top = Graph().parse(root / 'rdf' / 'rdf12' / suite / 'manifest.ttl', format='turtle')
    manifest = next(top.subjects(RDF.type, MF.Manifest), None)
    included: list[Path] = []
    skipped: list[str] = []
    node = None if manifest is None else top.value(manifest, MF.include)
    while node is not None and node != RDF.nil:
        part = top.value(node, RDF.first)
        if part is not None:
            target = _uri_path(part)
            if target.is_file() and target.parent.name in ('syntax', 'eval'):
                included.append(target)
            else:
                skipped.append(target.parent.name)
        node = top.value(node, RDF.rest)
    return sorted(included), sorted(skipped)


# --- The expected-result grammar (N-Triples 1.2 / N-Quads 1.2) --------------------------------

RDF_1_2_ESCAPES = {
    't': '\t',
    'b': '\b',
    'n': '\n',
    'r': '\r',
    'f': '\f',
    '"': '"',
    "'": "'",
    '\\': '\\',
}


class ResultSyntaxError(ValueError):
    """The expected-result file is not well formed."""


class ResultReader:
    """A small reader for the N-Triples/N-Quads 1.2 result grammar, including triple terms."""

    def __init__(self, text: str):
        self.text = text
        self.at = 0

    def skip(self) -> None:
        while self.at < len(self.text) and self.text[self.at] in ' \t':
            self.at += 1

    def escape(self) -> str:
        marker = self.text[self.at + 1 : self.at + 2]
        if marker in ('u', 'U'):
            length = 4 if marker == 'u' else 8
            digits = self.text[self.at + 2 : self.at + 2 + length]
            self.at += 2 + length
            return chr(int(digits, 16))
        if marker in RDF_1_2_ESCAPES:
            self.at += 2
            return RDF_1_2_ESCAPES[marker]
        raise ResultSyntaxError(f'bad escape at {self.at}')

    def iri(self) -> str:
        self.at += 1
        value = ''
        while self.at < len(self.text) and self.text[self.at] != '>':
            if self.text[self.at] == '\\':
                value += self.escape()
            else:
                value += self.text[self.at]
                self.at += 1
        if self.at >= len(self.text):
            raise ResultSyntaxError('unterminated IRI')
        self.at += 1
        return value

    def term(self, allow_triple: bool = True) -> tuple:
        self.skip()
        if self.text.startswith('<<(', self.at):
            if not allow_triple:
                raise ResultSyntaxError(f'triple term not allowed at {self.at}')
            self.at += 3
            subject = self.term(False)
            predicate = self.term(False)
            obj = self.term()
            self.skip()
            if not self.text.startswith(')>>', self.at):
                raise ResultSyntaxError(f'missing )>> at {self.at}')
            self.at += 3
            return ('T', subject, predicate, obj)
        ch = self.text[self.at : self.at + 1]
        if ch == '<':
            return ('I', self.iri())
        if self.text.startswith('_:', self.at):
            self.at += 2
            start = self.at
            while self.at < len(self.text) and (
                self.text[self.at].isalnum() or self.text[self.at] in '_.-'
            ):
                self.at += 1
            return ('B', self.text[start : self.at])
        if ch == '"':
            self.at += 1
            value = ''
            while self.at < len(self.text) and self.text[self.at] != '"':
                if self.text[self.at] == '\\':
                    value += self.escape()
                else:
                    value += self.text[self.at]
                    self.at += 1
            if self.at >= len(self.text):
                raise ResultSyntaxError('unterminated literal')
            self.at += 1
            return self.literal_tail(value)
        raise ResultSyntaxError(f'unexpected character {ch!r} at {self.at}')

    def literal_tail(self, value: str) -> tuple:
        if self.text.startswith('@', self.at):
            self.at += 1
            start = self.at
            while self.at < len(self.text) and re.match(r'[A-Za-z0-9-]', self.text[self.at]):
                self.at += 1
            raw = self.text[start : self.at]
            direction = ''
            language = raw
            if '--' in raw:
                language, direction = raw.split('--', 1)
            if direction:
                datatype = RDF_DIR_LANG_STRING
            else:
                datatype = RDF_LANG_STRING
            return ('L', value, datatype, language.lower(), direction)
        if self.text.startswith('^^', self.at):
            self.at += 2
            if self.text[self.at : self.at + 1] != '<':
                raise ResultSyntaxError(f'expected a datatype IRI at {self.at}')
            datatype = self.iri()
            return ('L', value, datatype, '', '')
        return ('L', value, XSD_STRING, '', '')


def parse_result_file(path: Path, dataset: bool) -> list[tuple]:
    """Read an expected `.nt` or `.nq` result into comparable quads (graph `None` when absent)."""
    quads: list[tuple] = []
    for raw_line in path.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#'):
            continue
        reader = ResultReader(line)
        subject = reader.term()
        predicate = reader.term(False)
        obj = reader.term()
        reader.skip()
        graph = None
        if reader.text[reader.at : reader.at + 1] != '.':
            if not dataset:
                raise ResultSyntaxError('graph term in a triple result')
            graph = reader.term(False)
            reader.skip()
        if reader.text[reader.at : reader.at + 1] != '.':
            raise ResultSyntaxError(f'missing dot at {reader.at}')
        reader.at += 1
        tail = reader.text[reader.at :].strip()
        if tail and not tail.startswith('#'):
            raise ResultSyntaxError('trailing content after dot')
        quads.append((subject, predicate, obj, graph))
    return quads


# --- Labels to comparable quads ---------------------------------------------------------------


def _literal_tuple(value: str, datatype: str | None, language: str | None, direction: str | None) -> tuple:
    if language is not None:
        direction_text = direction or ''
        datatype_text = RDF_DIR_LANG_STRING if direction_text else RDF_LANG_STRING
        return ('L', value, datatype_text, language.lower(), direction_text)
    return ('L', value, datatype or XSD_STRING, '', '')


def _denormalise_term_label(term: dict) -> tuple:
    kind = term.get('kind')
    if kind == 'iri':
        return ('I', term['text'])
    if kind == 'blank':
        text = term['text']
        return ('B', text[2:] if text.startswith('_:') else text)
    if kind == 'literal':
        return _literal_tuple(
            term['text'], term.get('datatype'), term.get('language'), term.get('direction')
        )
    if kind == 'triple':
        triple = term['triple']
        return (
            'T',
            _denormalise_term_label(triple['subject']),
            _denormalise_term_label(triple['predicate']),
            _denormalise_term_label(triple['object']),
        )
    raise ValueError(f'unknown labelled term kind {kind!r}')


def _object_tuple(labels: dict) -> tuple:
    kind = labels.get('objectKind')
    value = labels.get('object', '')
    if kind == 'iri':
        return ('I', value)
    if kind == 'blank':
        return ('B', value[2:] if value.startswith('_:') else value)
    if kind == 'triple':
        return _denormalise_term_label(
            {'kind': 'triple', 'triple': json.loads(labels['objectTriple'])}
        )
    if kind == 'literal':
        return _literal_tuple(
            value,
            labels.get('objectDatatype'),
            labels.get('objectLanguage'),
            labels.get('objectDirection'),
        )
    raise ValueError(f'unknown object kind {kind!r}')


def quads_of_labels(labels_list: list[dict]) -> list[tuple]:
    """Rebuild the decoded quads from chunk labels, with a `None` graph for default-graph chunks."""
    quads: list[tuple] = []
    for labels in labels_list:
        subject_text = labels['subject']
        subject = (
            ('B', subject_text[2:])
            if subject_text.startswith('_:')
            else ('I', subject_text)
        )
        predicate = ('I', labels['predicate'])
        obj = _object_tuple(labels)
        graph = None
        if 'graph' in labels:
            graph_text = labels['graph']
            if labels.get('graphKind') == 'blank' or graph_text.startswith('_:'):
                graph = ('B', graph_text[2:] if graph_text.startswith('_:') else graph_text)
            else:
                graph = ('I', graph_text)
        quads.append((subject, predicate, obj, graph))
    return quads


# --- Isomorphism over blank nodes (triple terms included) ------------------------------------


def _bnode_names(term: tuple, out: set[str]) -> None:
    if term[0] == 'B':
        out.add(term[1])
    elif term[0] == 'T':
        for part in term[1:]:
            _bnode_names(part, out)


def collect_bnodes(quads: list[tuple]) -> set[str]:
    found: set[str] = set()
    for subject, predicate, obj, graph in quads:
        _bnode_names(subject, found)
        _bnode_names(obj, found)
        if graph is not None:
            _bnode_names(graph, found)
    return found


def _pattern(term: tuple, target: str, colors: dict[str, int]) -> tuple:
    if term[0] == 'B':
        name = term[1]
        if name == target:
            return ('SELF',)
        return ('B', colors.get(name, -1))
    if term[0] == 'T':
        return ('T',) + tuple(_pattern(part, target, colors) for part in term[1:])
    return term


def _refine(left: list[tuple], right: list[tuple]) -> tuple[dict[str, int], dict[str, int]]:
    """Joint colour refinement over both blank-node sets so classes can be compared.

    A colour is the pair of the previous colour and the sorted profile of every quad the node
    appears in, with the node itself marked `SELF` and the other blank nodes spelled by their
    previous colour. Including the previous colour makes refinement monotone, so the partition
    only splits and the loop terminates once the colours stop changing. Both sides are numbered
    in one pass, so two blank nodes with equal profiles always receive equal colours.
    """
    left_bnodes = collect_bnodes(left)
    right_bnodes = collect_bnodes(right)
    colors_left = {name: 0 for name in left_bnodes}
    colors_right = {name: 0 for name in right_bnodes}

    def profile(quads: list[tuple], name: str, colors: dict[str, int]) -> tuple[str, ...]:
        entries = []
        for subject, predicate, obj, graph in quads:
            entries.append(
                repr(
                    (
                        _pattern(subject, name, colors),
                        _pattern(predicate, name, colors),
                        _pattern(obj, name, colors),
                        None if graph is None else _pattern(graph, name, colors),
                    )
                )
            )
        return tuple(sorted(entries))

    while True:
        rows: list[tuple[int, tuple[str, ...], str, str]] = []
        for name in left_bnodes:
            rows.append((colors_left[name], profile(left, name, colors_left), 'L', name))
        for name in right_bnodes:
            rows.append((colors_right[name], profile(right, name, colors_right), 'R', name))
        rows.sort(key=lambda item: (item[0], item[1], item[2], item[3]))
        next_left: dict[str, int] = {}
        next_right: dict[str, int] = {}
        previous: tuple[int, tuple[str, ...]] | None = None
        current = -1
        for old, signature, side, name in rows:
            key = (old, signature)
            if key != previous:
                current += 1
                previous = key
            if side == 'L':
                next_left[name] = current
            else:
                next_right[name] = current
        if next_left == colors_left and next_right == colors_right:
            return next_left, next_right
        colors_left, colors_right = next_left, next_right


def _substitute(term: tuple, mapping: dict[str, str]) -> tuple:
    if term[0] == 'B':
        return ('B', mapping.get(term[1], term[1]))
    if term[0] == 'T':
        return ('T',) + tuple(_substitute(part, mapping) for part in term[1:])
    return term


def quads_isomorphic(left: list[tuple], right: list[tuple]) -> bool:
    """True when a blank-node bijection maps one quad set onto the other.

    Blank nodes inside triple terms and blank graph labels participate in the bijection; IRIs and
    literals (with datatype, language tag and direction) must match exactly.
    """
    left = list(set(left))
    right = list(set(right))
    if len(left) != len(right):
        return False
    left_bnodes = collect_bnodes(left)
    right_bnodes = collect_bnodes(right)
    if len(left_bnodes) != len(right_bnodes):
        return False
    if not left_bnodes:
        return sorted(left) == sorted(right)
    colors_left, colors_right = _refine(left, right)
    left_classes = Counter(colors_left.values())
    right_classes = Counter(colors_right.values())
    if left_classes != right_classes:
        return False
    right_by_color: dict[int, list[str]] = {}
    for name, color in colors_right.items():
        right_by_color.setdefault(color, []).append(name)
    order = sorted(left_bnodes, key=lambda name: (len(right_by_color.get(colors_left[name], [])), colors_left[name], name))
    mapping: dict[str, str] = {}
    used: set[str] = set()
    right_set = set(right)
    quad_bnodes = []
    for quad in left:
        names = set()
        for part in quad:
            if part is not None:
                _bnode_names(part, names)
        quad_bnodes.append(names)

    def mapped_quad(quad: tuple, mapping_now: dict[str, str]) -> tuple:
        s, p, o, g = quad
        return (
            _substitute(s, mapping_now),
            _substitute(p, mapping_now),
            _substitute(o, mapping_now),
            None if g is None else _substitute(g, mapping_now),
        )

    def consistent() -> bool:
        for quad, names in zip(left, quad_bnodes):
            if names <= mapping.keys():
                if mapped_quad(quad, mapping) not in right_set:
                    return False
        return True

    def search(index: int) -> bool:
        if index == len(order):
            return sorted(mapped_quad(q, mapping) for q in left) == sorted(right_set)
        name = order[index]
        color = colors_left[name]
        for candidate in right_by_color.get(color, []):
            if candidate in used:
                continue
            mapping[name] = candidate
            used.add(candidate)
            if consistent() and search(index + 1):
                return True
            used.discard(candidate)
            del mapping[name]
        return False

    return search(0)


# --- Reading the suite ------------------------------------------------------------------------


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


def cluster_of(refusal: dict) -> str:
    """One failure bucket per refusal shape: drop the offset and the quoted token."""
    detail = re.sub(r' at (?:code point|line) \d+$', '', refusal['detail'])
    detail = re.sub(r'"[^"]*"', '"…"', detail)
    return f'{refusal["reason"]}: {detail}'


def _summary(cases: list[dict], verdicts: dict[str, tuple[bool, str]]) -> dict:
    passed = [case['id'] for case in cases if verdicts[case['id']][0]]
    failures = [case for case in cases if not verdicts[case['id']][0]]
    clusters: dict[str, dict] = {}
    for case in failures:
        reason = verdicts[case['id']][1]
        bucket = clusters.setdefault(reason, {'count': 0, 'samples': []})
        bucket['count'] += 1
        if len(bucket['samples']) < FAILURE_SAMPLES:
            bucket['samples'].append(case['id'])
    return {'total': len(cases), 'passed': len(passed), 'failed': len(failures), 'failures': clusters}


def read_decoding(root: Path) -> dict:
    suite_cases: dict[str, list[dict]] = {}
    skipped: dict[str, list[str]] = {}
    for suite, _decoder in SUITES:
        manifests, skipped_parts = suite_manifests(root, suite)
        # The c14n manifests are read by `read_c14n`, so they are not an unread part here.
        skipped[suite] = [
            part
            for part in skipped_parts
            if not (part == 'c14n' and suite in {name for name, _ in C14N_SUITES})
        ]
        cases: list[dict] = []
        for manifest in manifests:
            cases.extend(entry for entry in read_manifest_entries(manifest) if entry['kind'] is not None)
        suite_cases[suite] = cases

    decode_jobs = []
    for suite, decoder in SUITES:
        for case in suite_cases[suite]:
            decode_jobs.append(
                {
                    'id': f'{suite}:{case["id"]}',
                    'format': decoder,
                    'path': case['actionPath'],
                    'base': case['uri'],
                    'labels': case['kind'] == 'eval',
                }
            )
    outcome = run_node({'decode': decode_jobs})
    decoded = {row['id']: row for row in outcome['decode']}

    results: dict[str, dict] = {}
    for suite, decoder in SUITES:
        cases = suite_cases[suite]
        dataset = decoder in ('nquads', 'trig')
        by_kind: dict[str, list[dict]] = {'positive': [], 'negative': [], 'eval': []}
        verdicts: dict[str, tuple[bool, str]] = {}
        empty_accepted = 0
        for case in cases:
            by_kind[case['kind']].append(case)
            row = decoded[f'{suite}:{case["id"]}']
            reasons = [refusal['reason'] for refusal in row['refusals']]
            hard = [
                cluster_of(refusal)
                for refusal in row['refusals']
                if refusal['reason'] not in ('empty',)
            ]
            if case['kind'] == 'positive':
                if reasons == ['empty']:
                    empty_accepted += 1
                verdicts[case['id']] = (not hard, ' | '.join(sorted(set(hard))) or 'ok')
            elif case['kind'] == 'negative':
                verdicts[case['id']] = (bool(reasons), 'accepted')
            else:
                if hard:
                    verdicts[case['id']] = (False, ' | '.join(sorted(set(hard))))
                    continue
                if case['resultPath'] is None:
                    verdicts[case['id']] = (False, 'no-expected-result')
                    continue
                try:
                    expected = parse_result_file(Path(case['resultPath']), dataset)
                    actual = quads_of_labels(row['labels'])
                    verdicts[case['id']] = (quads_isomorphic(actual, expected), 'graph-diff')
                except Exception as error:  # pragma: no cover - recorded, not raised
                    verdicts[case['id']] = (False, f'oracle-error: {str(error)[:120]}')
        buckets = {kind: _summary(kind_cases, verdicts) for kind, kind_cases in by_kind.items()}
        results[suite] = {
            'format': decoder,
            'total': len(cases),
            'passed': sum(buckets[kind]['passed'] for kind in ('positive', 'negative', 'eval')),
            'emptyAsValidSyntax': empty_accepted,
            'skipped': skipped[suite],
            'positive': buckets['positive'],
            'negative': buckets['negative'],
            'eval': buckets['eval'],
        }
    return results


def _feature_flags(quads: list[tuple]) -> tuple[bool, bool]:
    """Whether a graph carries a triple term, a directional string, both or neither."""
    triple = False
    directional = False

    def visit(term: tuple) -> None:
        nonlocal triple, directional
        if term[0] == 'T':
            triple = True
            for part in term[1:]:
                visit(part)
        elif term[0] == 'L' and term[4]:
            directional = True

    for subject, _predicate, obj, _graph in quads:
        visit(subject)
        visit(obj)
    return triple, directional


def eval_cases(root: Path) -> list[dict]:
    """Every eval case with an expected result across the suites, in manifest order."""
    cases: list[dict] = []
    for suite, decoder in SUITES:
        manifests, _ = suite_manifests(root, suite)
        for manifest in manifests:
            for entry in read_manifest_entries(manifest):
                if entry['kind'] == 'eval' and entry['resultPath'] is not None:
                    cases.append(
                        {
                            **entry,
                            'suite': suite,
                            'decoder': decoder,
                            'key': f'{suite}:{entry["id"]}',
                        }
                    )
    return cases


def read_export(root: Path) -> dict:
    """Round-trip every eval result through `convertUpload` and the four RDF 1.2 writers.

    The input to each export is the expected `.nt`/`.nq` result read by `cortex-playground`'s
    upload path (the production ingestion boundary), the writers are the four RDF syntaxes that
    carry RDF 1.2 terms, and the produced text is read back by `cortex-io`'s decoder and compared
    to the expected quads by the same isomorphism the decoding section uses.
    """
    cases = eval_cases(root)
    outcome = run_node(
        {'roundtrip': [{'id': case['key'], 'path': case['resultPath']} for case in cases]}
    )
    outputs = {row['id']: row['outputs'] for row in outcome['roundtrip']}
    features = Counter()
    expected: dict[str, list[tuple]] = {}
    expected_errors: dict[str, str] = {}
    decode_jobs = []
    refused_cases: set[str] = set()
    refused_reasons: dict[str, str] = {}
    refusal_counts = Counter()
    for case in cases:
        key = case['key']
        dataset = case['decoder'] in ('nquads', 'trig')
        try:
            quads = parse_result_file(Path(case['resultPath']), dataset)
        except Exception as error:  # pragma: no cover - recorded, not raised
            expected_errors[key] = f'oracle-error: {str(error)[:120]}'
            continue
        expected[key] = quads
        triple, directional = _feature_flags(quads)
        if triple:
            features['tripleTerms'] += 1
        if directional:
            features['directions'] += 1
        if not triple and not directional:
            features['plain'] += 1
        produced = outputs.get(key, {})
        for fmt in EXPORT_FORMATS:
            text = produced.get(fmt)
            if not isinstance(text, str):
                reason = (
                    text.get('error', 'no-output')
                    if isinstance(text, dict)
                    else produced.get('error', 'no-output')
                )
                reason = f'refused: {reason}'
                refusal_counts[fmt] += 1
                refused_cases.add(f'{key}|{fmt}')
                refused_reasons[f'{key}|{fmt}'] = reason
                continue
            decode_jobs.append(
                {
                    'id': f'{key}|{fmt}',
                    'format': fmt,
                    'text': text,
                    'base': EXPORT_BASE,
                    'labels': True,
                }
            )
    decoded = {row['id']: row for row in run_node({'decode': decode_jobs})['decode']}

    by_format: dict[str, dict] = {}
    case_ids = [{'id': case['key']} for case in cases]
    for fmt in EXPORT_FORMATS:
        verdicts: dict[str, tuple[bool, str]] = {}
        dataset_format = fmt in ('trig', 'nquads')
        for case in cases:
            key = case['key']
            if key in expected_errors:
                verdicts[key] = (False, expected_errors[key])
                continue
            if f'{key}|{fmt}' in refused_cases:
                reason = refused_reasons[f'{key}|{fmt}']
                # An empty expected graph is an empty document: the upload path refuses a
                # zero-byte file by name and there is nothing to write, so that refusal is the
                # right outcome for an empty result.
                if not expected[key] and reason.startswith('refused: empty:'):
                    verdicts[key] = (True, 'empty')
                else:
                    verdicts[key] = (False, reason)
                continue
            row = decoded.get(f'{key}|{fmt}')
            if row is None:
                verdicts[key] = (False, 'no-output')
                continue
            hard = [
                cluster_of(refusal)
                for refusal in row['refusals']
                if refusal['reason'] not in ('empty',)
            ]
            if hard:
                verdicts[key] = (False, ' | '.join(sorted(set(hard))))
                continue
            try:
                actual = quads_of_labels(row['labels'])
                # A triple syntax carries the default graph only; a dataset syntax carries the
                # named graphs too (the same comparison the RDF 1.1 export reading makes).
                wanted = (
                    expected[key]
                    if dataset_format
                    else [quad for quad in expected[key] if quad[3] is None]
                )
                verdicts[key] = (quads_isomorphic(actual, wanted), 'graph-diff')
            except Exception as error:  # pragma: no cover - recorded, not raised
                verdicts[key] = (False, f'oracle-error: {str(error)[:120]}')
        summary = _summary(case_ids, verdicts)
        summary['refused'] = refusal_counts[fmt]
        by_format[fmt] = summary
    total = len(cases) * len(EXPORT_FORMATS)
    passed = sum(row['passed'] for row in by_format.values())
    return {
        'cases': len(cases),
        'formats': list(EXPORT_FORMATS),
        'features': {
            'tripleTerms': features.get('tripleTerms', 0),
            'directions': features.get('directions', 0),
            'plain': features.get('plain', 0),
        },
        'byFormat': by_format,
    }


def c14n_cases(root: Path) -> list[dict]:
    """Every canonicalisation case of the two N-Triples/N-Quads c14n manifests."""
    cases: list[dict] = []
    for suite, decoder in C14N_SUITES:
        manifest = root / 'rdf' / 'rdf12' / suite / 'c14n' / 'manifest.ttl'
        if not manifest.is_file():
            continue
        for entry in read_manifest_entries(manifest):
            if entry['kind'] != 'c14n' or entry['resultPath'] is None:
                continue
            cases.append(
                {
                    **entry,
                    'suite': suite,
                    'decoder': decoder,
                    'key': f'{suite}:{entry["id"]}',
                }
            )
    return cases


def read_c14n(root: Path) -> dict:
    """Score canonical N-Triples/N-Quads: upload path in, canonical variant out, byte-exact compare."""
    cases = c14n_cases(root)
    outcome = run_node(
        {
            'c14n': [
                {'id': case['key'], 'format': case['decoder'], 'path': case['actionPath']}
                for case in cases
            ]
        }
    )
    produced = {row['id']: row for row in outcome['c14n']}
    verdicts: dict[str, tuple[bool, str]] = {}
    by_suite: dict[str, list[dict]] = {}
    for case in cases:
        by_suite.setdefault(case['suite'], []).append({'id': case['key']})
        row = produced.get(case['key'])
        if row is None:
            verdicts[case['key']] = (False, 'no-output')
            continue
        if 'error' in row:
            verdicts[case['key']] = (False, str(row['error'])[:120])
            continue
        expected = Path(case['resultPath']).read_text(encoding='utf-8')
        verdicts[case['key']] = (row.get('text') == expected, 'text-diff')
    suites = {suite: _summary(rows, verdicts) for suite, rows in by_suite.items()}
    return {
        'cases': len(cases),
        'passed': sum(row['passed'] for row in suites.values()),
        'bySuite': suites,
    }


def build_reading(root: Path) -> dict:
    decoding = read_decoding(root)
    export = read_export(root)
    c14n = read_c14n(root)
    cases = sum(row['total'] for row in decoding.values())
    passed = sum(row['passed'] for row in decoding.values())
    export_total = export['cases'] * len(export['formats'])
    export_passed = sum(row['passed'] for row in export['byFormat'].values())
    return {
        'source': 'w3c/rdf-tests rdf/rdf12',
        'reference': 'https://github.com/w3c/rdf-tests/tree/main/rdf/rdf12',
        'decoding': decoding,
        'export': export,
        'c14n': c14n,
        'totals': {
            'decode': {'cases': cases, 'passed': passed},
            'export': {'cases': export_total, 'passed': export_passed},
            'c14n': {'cases': c14n['cases'], 'passed': c14n['passed']},
        },
    }


def render(reading: dict) -> str:
    lines = ['W3C RDF 1.2 suite reading (decoding: cortex-io, export: cortex-io writers)']
    for suite, row in reading['decoding'].items():
        lines.append(
            f'  {suite:<15} {row["passed"]:>3}/{row["total"]:<3} '
            f'positive {row["positive"]["passed"]}/{row["positive"]["total"]}  '
            f'negative {row["negative"]["passed"]}/{row["negative"]["total"]}  '
            f'eval {row["eval"]["passed"]}/{row["eval"]["total"]}'
        )
    totals = reading['totals']['decode']
    lines.append(f'  totals: decode {totals["passed"]}/{totals["cases"]}')
    export = reading['export']
    lines.append(
        f'  export ({export["cases"]} eval results x {len(export["formats"])} syntaxes: '
        f'triple terms {export["features"]["tripleTerms"]}, directional strings '
        f'{export["features"]["directions"]}, plain {export["features"]["plain"]})'
    )
    for fmt, row in export['byFormat'].items():
        lines.append(f'    {fmt:<10} {row["passed"]}/{row["total"]}  refused {row["refused"]}')
    export_totals = reading['totals']['export']
    lines.append(f'  totals: export {export_totals["passed"]}/{export_totals["cases"]}')
    c14n = reading['c14n']
    lines.append(f'  canonical N-Triples/N-Quads ({c14n["passed"]}/{c14n["cases"]}):')
    for suite, row in c14n['bySuite'].items():
        lines.append(f'    {suite:<15} {row["passed"]}/{row["total"]}')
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
