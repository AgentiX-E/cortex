#!/usr/bin/env python3
"""Structural read-back for the `clif` input decoding over a Common Logic corpus.

The `clif` reader decodes Common Logic (ISO/IEC 24707) documents in the CLIF and KIF dialects.
The corpus is a 132-file subset of the community COLORE ontology repository (CC-BY-SA-4.0, kept
with its licence headers) plus two constructed CLIF/KIF cases and two non-Common-Logic probes.
ISO/IEC 24707 publishes no official conformance test suite; this is a community corpus and the
evidence file says so. The script reads the corpus back through the built `cortex-io` registry
and checks it the way the other suites do:

1. **Reference corpus.** `tools/fixtures/clif/manifest.json` records each file's role, size,
   SHA-256 and source; every file is untouched from upstream apart from the directory path.
2. **Independent projection.** A Python S-expression reader parses every decoded document into
   the same canonical formula tree the adapter labels carry (terms v/n/s/l/a, formulas
   atom/eq/not/and/or/implies/iff/forall/exists, dialect rules, bound-variable collection and
   per-sentence failure recovery), and the chunk labels are compared as parsed JSON values.
3. **Chunk contract.** Every decoded document is checked for unique ids, in-bounds code-point
   spans, `text` equal to the source slice, non-decreasing span starts and parseable JSON labels.
4. **Refusal cases.** Four upstream files carry authoring errors that fail individual sentences
   and still decode the rest; two upstream files have unbalanced parentheses and fail the whole
   document. Each refusal is checked by count and named message.
5. **Detection matrix.** Every valid file is detected as `clif` by name (0.97) and by content
   (0.96); `clif` wins selection over the generic detectors; the probes and a sample of other
   suites' fixtures must not be claimed.

The reading is written to JSON so `tools/__tests__/test_clif_suite.py` can pin it against the
copy committed in `cortex-docs/evidence/clif.json`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
FIXTURES = REPO / 'tools' / 'fixtures' / 'clif'

INTEGER = re.compile(r'^[+-]?\d+$')
OPS = {
    'clif': {'and', 'or', 'not', 'if', 'iff', 'forall', 'exists', '='},
    'kif': {'and', 'or', 'not', '=>', '<=>', 'forall', 'exists', '='},
}
SPACE = {' ', '\t', '\n', '\r', '\f', '\ufeff'}

NODE_DRIVER = r"""
import { readFileSync } from 'node:fs';
import { createBuiltinRegistry } from './packages/cortex-io/dist/index.js';
const registry = createBuiltinRegistry();
const input = JSON.parse(readFileSync(0, 'utf8'));
const probeOf = (bytes, hint) =>
  registry
    .detectors()
    .map((detector) => ({ id: detector.id, result: detector.probe(bytes, hint) }))
    .filter((entry) => entry.result.ok)
    .map((entry) => ({
      id: entry.id,
      formatId: entry.result.formatId,
      confidence: entry.result.confidence,
    }));
const resolved = registry.resolve('clif', '1');
if (!resolved.ok) throw new Error(resolved.refusal.detail);
const decode = resolved.value.decoder;
const results = input.jobs.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  const outcome = job.decode
    ? decode.decode({ ref: { uri: job.base, tenant: 'T', workspace: 'W' }, bytes })
    : null;
  return {
    name: job.name,
    noHint: job.decode ? probeOf(bytes, {}) : [],
    fileName: job.decode ? probeOf(bytes, { fileName: job.fileName }) : [],
    chunks: outcome
      ? outcome.chunks.map((chunk) => ({
          id: chunk.id,
          span: chunk.span,
          text: chunk.text,
          labels: chunk.labels ?? {},
        }))
      : null,
    refusals: outcome ? outcome.refusals : null,
  };
});
const probes = input.probes.map((job) => {
  const bytes = new TextEncoder().encode(job.text);
  return {
    name: job.name,
    noHint: probeOf(bytes, {}),
    fileName: probeOf(bytes, { fileName: job.fileName }),
  };
});
process.stdout.write(JSON.stringify({ results, probes }));
"""


class OracleReject(Exception):
    pass


class DocumentReject(Exception):
    pass


def reject(message: str) -> None:
    raise OracleReject(message)


def doc_reject(message: str) -> None:
    raise DocumentReject(message)


def is_space(ch: str) -> bool:
    return ch in SPACE


def is_symbol_char(ch: str) -> bool:
    return ch not in SPACE and ch not in '()"\';'


def tokenize(chars: list[str]) -> list[dict[str, object]]:
    tokens: list[dict[str, object]] = []
    at = 0
    n = len(chars)
    while at < n:
        while at < n and is_space(chars[at]):
            at += 1
        if at < n and chars[at] == ';':
            while at < n and chars[at] != '\n':
                at += 1
            continue
        if at + 1 < n and chars[at] == '/' and chars[at + 1] == '*':
            end = -1
            probe = at + 2
            while probe + 1 < n:
                if chars[probe] == '*' and chars[probe + 1] == '/':
                    end = probe + 2
                    break
                probe += 1
            if end == -1:
                reject(f'unterminated block comment at code point {at}')
            at = end
            continue
        if at >= n:
            break
        ch = chars[at]
        if ch == '(':
            tokens.append({'kind': 'l', 'start': at, 'end': at + 1})
            at += 1
            continue
        if ch == ')':
            tokens.append({'kind': 'r', 'start': at, 'end': at + 1})
            at += 1
            continue
        if ch in '"\'':
            quote = ch
            end = at + 1
            value = ''
            while end < n and chars[end] != quote:
                cur = chars[end]
                if cur == '\\':
                    nxt = chars[end + 1] if end + 1 < n else ''
                    if nxt == quote or nxt == '\\':
                        value += nxt
                    elif nxt == 'n':
                        value += '\n'
                    elif nxt == 't':
                        value += '\t'
                    elif nxt == 'r':
                        value += '\r'
                    else:
                        reject(f'invalid escape "\\{nxt}" in string at code point {end}')
                    end += 2
                    continue
                value += cur
                end += 1
            if end >= n:
                reject(f'unterminated string at code point {at}')
            tokens.append(
                {'kind': 's', 'value': value, 'start': at, 'end': end + 1}
            )
            at = end + 1
            continue
        start = at
        while at < n and is_symbol_char(chars[at]):
            at += 1
        tokens.append({'kind': 'a', 'value': ''.join(chars[start:at]), 'start': start, 'end': at})
    return tokens


def parse_sexp(tokens: list[dict[str, object]]) -> list[dict[str, object]]:
    top: list[dict[str, object]] = []
    stack: list[dict[str, object]] = []
    for token in tokens:
        kind = token['kind']
        if kind == 'l':
            stack.append({'items': [], 'start': int(token['start'])})
        elif kind == 'r':
            if not stack:
                reject(f'unexpected ")" at code point {token["start"]}')
            opened = stack.pop()
            node = {
                'kind': 'list',
                'items': opened['items'],
                'start': opened['start'],
                'end': int(token['end']),
            }
            if stack:
                stack[-1]['items'].append(node)  # type: ignore[union-attr]
            else:
                top.append(node)
        else:
            leaf = {
                'kind': 'atom',
                'value': token['value'],
                'string': kind == 's',
                'start': token['start'],
                'end': token['end'],
            }
            if stack:
                stack[-1]['items'].append(leaf)  # type: ignore[union-attr]
            else:
                top.append(leaf)
    if stack:
        reject(f'unclosed "(" opened at code point {stack[-1]["start"]}')
    return top


def detect_syntax(tokens: list[dict[str, object]]) -> str:
    for token in tokens:
        if token['kind'] != 'a':
            continue
        if token['value'] in ('cl-text', 'cl-module', 'cl-imports', 'cl-comment', 'if', 'iff'):
            return 'clif'
    for token in tokens:
        if token['kind'] != 'a':
            continue
        value = str(token['value'])
        if value in ('=>', '<=>'):
            return 'kif'
        if value.startswith('?') and len(value) > 1:
            return 'kif'
    return 'clif'


# ---------------------------------------------------------------- canonical formula oracle


def fail_at(message: str) -> None:
    reject(message)


def variable_name(text: str) -> str:
    if not text.startswith('?'):
        return text
    if text == '?':
        fail_at('"?" needs a variable name')
    return text[1:]


def parse_term(sexp: dict[str, object], bound: set[str]) -> dict[str, object]:
    if sexp['kind'] == 'atom':
        value = str(sexp['value'])
        if sexp['string']:
            return {'t': 's', 'v': value}
        if value.startswith('?'):
            return {'t': 'v', 'n': variable_name(value)}
        if value in bound:
            return {'t': 'v', 'n': value}
        if INTEGER.match(value):
            return {'t': 'l', 'v': value}
        return {'t': 'n', 'v': value}
    items = sexp['items']
    if not items:
        fail_at('an empty form cannot be a term')
    head = items[0]
    if head['kind'] != 'atom':
        fail_at('a function application needs a name in function position')
    name = {'t': 's', 'v': head['value']} if head['string'] else {'t': 'n', 'v': head['value']}
    return {'t': 'a', 'f': name, 'a': [parse_term(item, bound) for item in items[1:]]}


def parse_bindings(sexp: dict[str, object], bound: set[str]) -> list[dict[str, object]]:
    if sexp['kind'] != 'list':
        fail_at('quantifier needs a variable list')
    items = sexp['items']
    if not items:
        fail_at('quantifier needs at least one variable')
    bindings: list[dict[str, object]] = []
    seen: set[str] = set()
    for item in items:
        if item['kind'] == 'atom':
            if item['value'] == '...':
                continue
            if item['string']:
                fail_at('a variable name must be a name')
            name = variable_name(str(item['value']))
            if name in seen:
                fail_at(f'variable "{name}" is bound twice in one quantifier')
            seen.add(name)
            bindings.append({'n': name})
            continue
        sub = item['items']
        if len(sub) != 2:
            fail_at(f'typed variable needs exactly 2 parts, found {len(sub)}')
        head = sub[0]
        if head['kind'] != 'atom' or head['string']:
            fail_at('typed variable needs a name and a class')
        name = variable_name(str(head['value']))
        if name in seen:
            fail_at(f'variable "{name}" is bound twice in one quantifier')
        seen.add(name)
        bindings.append({'n': name, 'c': parse_term(sub[1], bound)})
    if not bindings:
        fail_at('quantifier needs at least one variable')
    return bindings


def parse_formula(sexp: dict[str, object], syntax: str, bound: set[str]) -> dict[str, object]:
    if sexp['kind'] != 'list':
        fail_at('a sentence must be a parenthesised form')
    items = sexp['items']
    if not items:
        fail_at('an empty form cannot be a sentence')
    head = items[0]
    args = items[1:]
    if head['kind'] == 'atom' and not head['string']:
        operator = str(head['value'])
        ops = OPS[syntax]
        other = (OPS['kif'] if syntax == 'clif' else OPS['clif']) - ops
        if operator in other:
            fail_at(f'operator "{operator}" is foreign syntax')
        if operator in ops:
            if operator == 'not':
                if len(args) != 1:
                    fail_at('not needs exactly 1 argument')
                return {'k': 'not', 'f': parse_formula(args[0], syntax, bound)}
            if operator in ('and', 'or'):
                return {'k': operator, 'f': [parse_formula(arg, syntax, bound) for arg in args]}
            if operator == '=':
                if len(args) != 2:
                    fail_at('= needs exactly 2 arguments')
                return {
                    'k': 'eq',
                    'l': parse_term(args[0], bound),
                    'r': parse_term(args[1], bound),
                }
            if operator in ('if', '=>', 'iff', '<=>'):
                connective = 'implies' if operator in ('if', '=>') else 'iff'
                if len(args) != 2:
                    fail_at(f'{operator} needs exactly 2 arguments')
                return {
                    'k': connective,
                    'a': parse_formula(args[0], syntax, bound),
                    'b': parse_formula(args[1], syntax, bound),
                }
            if len(args) != 2:
                fail_at(f'{operator} needs a variable list and a body, found {len(args)} arguments')
            bindings = parse_bindings(args[0], bound)
            names = set(bound)
            for binding in bindings:
                names.add(str(binding['n']))
            inner = parse_formula(args[1], syntax, names)
            return {'k': operator, 'v': bindings, 'f': inner}
    if head['kind'] == 'list':
        fail_at('a predicate must be a name or a string, found a form')
    predicate = {'t': 's', 'v': head['value']} if head['string'] else {'t': 'n', 'v': head['value']}
    return {
        'k': 'atom',
        'p': predicate,
        'a': [parse_term(arg, bound) for arg in args],
    }


def collect_term_variables(term: dict[str, object], out: list[str], seen: set[str]) -> None:
    if term['t'] == 'v':
        name = str(term['n'])
        if name not in seen:
            seen.add(name)
            out.append(name)
        return
    if term['t'] == 'a':
        collect_term_variables(term['f'], out, seen)  # type: ignore[arg-type]
        for arg in term['a']:  # type: ignore[union-attr]
            collect_term_variables(arg, out, seen)


def collect_variables(formula: dict[str, object], out: list[str], seen: set[str]) -> None:
    kind = formula['k']
    if kind == 'atom':
        collect_term_variables(formula['p'], out, seen)  # type: ignore[arg-type]
        for arg in formula['a']:  # type: ignore[union-attr]
            collect_term_variables(arg, out, seen)
        return
    if kind == 'eq':
        collect_term_variables(formula['l'], out, seen)  # type: ignore[arg-type]
        collect_term_variables(formula['r'], out, seen)  # type: ignore[arg-type]
        return
    if kind == 'not':
        collect_variables(formula['f'], out, seen)  # type: ignore[arg-type]
        return
    if kind in ('and', 'or'):
        for item in formula['f']:  # type: ignore[union-attr]
            collect_variables(item, out, seen)
        return
    if kind in ('implies', 'iff'):
        collect_variables(formula['a'], out, seen)  # type: ignore[arg-type]
        collect_variables(formula['b'], out, seen)  # type: ignore[arg-type]
        return
    if kind in ('forall', 'exists'):
        for binding in formula['v']:  # type: ignore[union-attr]
            name = str(binding['n'])
            if name not in seen:
                seen.add(name)
                out.append(name)
            if 'c' in binding:
                collect_term_variables(binding['c'], out, seen)
        collect_variables(formula['f'], out, seen)  # type: ignore[arg-type]


def atom_text(sexp: dict[str, object]) -> str:
    if sexp['kind'] != 'atom':
        fail_at('expected a name or a string, found a list')
    if sexp['value'] == '':
        fail_at('name must not be empty')
    return str(sexp['value'])


def parse_sentence(
    sexp: dict[str, object], syntax: str, module: str | None, ordinal: int
) -> dict[str, object]:
    formula = parse_formula(sexp, syntax, set())
    variables: list[str] = []
    collect_variables(formula, variables, set())
    sentence: dict[str, object] = {'ordinal': ordinal, 'variables': variables, 'formula': formula}
    if module is not None:
        sentence['module'] = module
    return sentence


class DocumentState:
    def __init__(self, syntax: str) -> None:
        self.syntax = syntax
        self.name: str | None = None
        self.imports: list[dict[str, object]] = []
        self.modules: list[dict[str, object]] = []
        self.sentences: list[dict[str, object]] = []
        self.failures = 0
        self.text_seen = False

    def consume(
        self, sexp: dict[str, object], module: str | None, inside_text: bool
    ) -> None:
        if sexp['kind'] != 'list':
            try:
                sentence = parse_sentence(sexp, self.syntax, module, len(self.sentences) + 1)
            except OracleReject:
                self.failures += 1
                return
            self.sentences.append(sentence)
            return
        items = sexp['items']
        head = None
        if items and items[0]['kind'] == 'atom' and not items[0]['string']:
            head = items[0]['value']
        if head == 'cl-text':
            if inside_text or module is not None:
                doc_reject('cl-text cannot be nested')
            try:
                self.parse_text(sexp)
            except OracleReject:
                self.failures += 1
            return
        if head == 'cl-module':
            if module is not None:
                doc_reject('a cl-module cannot be nested in another cl-module')
            try:
                self.parse_module(sexp)
            except OracleReject:
                self.failures += 1
            return
        if head == 'cl-imports':
            try:
                args = items[1:]
                if len(args) != 1:
                    fail_at('cl-imports needs exactly 1 argument')
                href = atom_text(args[0])
                self.imports.append({'href': href, 'module': module})
            except OracleReject:
                self.failures += 1
            return
        if head == 'cl-comment':
            try:
                args = items[1:]
                if len(args) != 1:
                    fail_at('cl-comment needs exactly 1 argument')
                arg = args[0]
                if arg['kind'] != 'atom' or arg['value'] == '':
                    fail_at('cl-comment argument must be a name or a string')
            except OracleReject:
                self.failures += 1
            return
        try:
            sentence = parse_sentence(sexp, self.syntax, module, len(self.sentences) + 1)
        except OracleReject:
            self.failures += 1
            return
        self.sentences.append(sentence)

    def parse_text(self, sexp: dict[str, object]) -> None:
        if self.text_seen:
            doc_reject('document carries more than one cl-text')
        self.text_seen = True
        items = sexp['items']
        cursor = 1
        if len(items) > cursor and items[cursor]['kind'] == 'atom':
            self.name = atom_text(items[cursor])
            cursor += 1
        for child in items[cursor:]:
            self.consume(child, None, True)

    def parse_module(self, sexp: dict[str, object]) -> None:
        items = sexp['items']
        if len(items) < 2:
            fail_at('cl-module needs a name')
        name = atom_text(items[1])
        self.modules.append({'name': name})
        for child in items[2:]:
            self.consume(child, name, True)

    def projection(self) -> dict[str, object]:
        document: dict[str, object] = {
            'syntax': self.syntax,
            'imports': [entry['href'] for entry in self.imports if entry['module'] is None],
            'modules': [
                {
                    'name': module['name'],
                    'imports': [
                        entry['href'] for entry in self.imports if entry['module'] == module['name']
                    ],
                }
                for module in self.modules
            ],
            'sentences': self.sentences,
            'failures': self.failures,
        }
        if self.name is not None:
            document['name'] = self.name
        return document


def oracle_document(text: str, syntax: str | None = None) -> dict[str, object]:
    chars = list(text)
    tokens = tokenize(chars)
    if not tokens:
        return {'empty': True}
    dialect = syntax or detect_syntax(tokens)
    top = parse_sexp(tokens)
    state = DocumentState(dialect)
    try:
        for form in top:
            if form['kind'] != 'list':
                return {'failure': 'top-level form must be a list'}
            state.consume(form, None, False)
    except DocumentReject as exc:
        return {'failure': str(exc)}
    return state.projection()


# ---------------------------------------------------------------- reading assembly


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def parse_labels(chunk: dict[str, object]) -> dict[str, str]:
    labels = chunk.get('labels') or {}
    return {str(key): str(value) for key, value in labels.items()}  # type: ignore[union-attr]


def projection_from_chunks(chunks: list[dict[str, object]]) -> dict[str, object]:
    document: dict[str, object] = {
        'syntax': None,
        'imports': [],
        'modules': [],
        'sentences': [],
        'failures': 0,
    }
    for chunk in chunks:
        labels = parse_labels(chunk)
        element = labels.get('clifElement')
        if element is None:
            continue
        if document['syntax'] is None:
            document['syntax'] = labels.get('clifSyntax')
        if element == 'text':
            if 'clifName' in labels:
                document['name'] = labels['clifName']
            if 'clifImports' in labels:
                document['imports'] = json.loads(labels['clifImports'])
        elif element == 'module':
            module: dict[str, object] = {'name': labels.get('clifName')}
            module['imports'] = (
                json.loads(labels['clifImports']) if 'clifImports' in labels else []
            )
            document['modules'].append(module)  # type: ignore[union-attr]
        elif element == 'sentence':
            sentence: dict[str, object] = {
                'ordinal': int(labels.get('clifIndex', '0')),
                'variables': labels.get('clifVariables', '').split()
                if labels.get('clifVariables', '').strip() != ''
                else [],
                'formula': json.loads(labels.get('clifFormula', 'null')),
            }
            if 'clifModule' in labels:
                sentence['module'] = labels['clifModule']
            document['sentences'].append(sentence)  # type: ignore[union-attr]
    return document


def non_clif_samples() -> list[tuple[str, bytes]]:
    """Borrow small fixtures from other suites plus the probes to test false claims."""
    samples: list[tuple[str, bytes]] = []
    for rel in ('probes/plain.txt', 'probes/lisp.txt'):
        samples.append((rel, (FIXTURES / rel).read_bytes()))
    for suite in ('rif', 'swrl', 'xtm', 'skos', 'r2rml', 'okf', 'shacl'):
        base = REPO / 'tools' / 'fixtures' / suite
        if not base.exists():
            continue
        for path in sorted(base.rglob('*')):
            if not path.is_file() or path.name == 'manifest.json':
                continue
            if path.suffix.lower() not in (
                '.rif',
                '.swrl',
                '.swrlx',
                '.ttl',
                '.rdf',
                '.xml',
                '.json',
                '.txt',
                '.md',
                '.xtm',
            ):
                continue
            data = path.read_bytes()
            if 0 < len(data) <= 60000:
                samples.append((f'{suite}/{path.relative_to(base).as_posix()}', data))
            if len(samples) >= 80:
                break
        if len(samples) >= 80:
            break
    return samples[:80]


def run_node(jobs: list[dict[str, object]], probes: list[tuple[str, bytes]]) -> dict[str, object]:
    probe_jobs = [
        {
            'name': name,
            'fileName': name.rsplit('/', 1)[-1],
            'text': data.decode('utf-8', errors='replace'),
        }
        for name, data in probes
    ]
    payload = json.dumps({'jobs': jobs, 'probes': probe_jobs})
    completed = subprocess.run(
        ['node', '--input-type=module', '-e', NODE_DRIVER],
        cwd=REPO,
        input=payload,
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError(f'node driver failed: {completed.stderr[-2000:]}')
    return json.loads(completed.stdout)


JSON_LABEL_KEYS = ('clifFormula', 'clifImports')


def chunk_violations(text: str, chunks: list[dict[str, object]]) -> dict[str, int]:
    violations = {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
    chars = list(text)
    seen: set[str] = set()
    previous_start = -1
    for chunk in chunks:
        identifier = str(chunk['id'])
        if identifier in seen:
            violations['ids'] += 1
        seen.add(identifier)
        span = chunk['span']
        start = int(span['start'])  # type: ignore[index]
        end = int(span['end'])  # type: ignore[index]
        if start < 0 or end < start or end > len(chars) or ''.join(chars[start:end]) != chunk['text']:
            violations['span'] += 1
        if start < previous_start:
            violations['order'] += 1
        previous_start = start
        labels = chunk['labels']  # type: ignore[assignment]
        try:
            for key in JSON_LABEL_KEYS:
                if key in labels:  # type: ignore[operator]
                    json.loads(labels[key])  # type: ignore[index,arg-type]
        except json.JSONDecodeError:
            violations['labels'] += 1
    return violations


def count_tokens(document: dict[str, object], tokens: dict[str, int]) -> None:
    for sentence in document['sentences']:  # type: ignore[union-attr]
        tokens['sentences'] += 1
        tokens['variables'] += len(sentence['variables'])
        count_formula(sentence['formula'], tokens)
    tokens['modules'] += len(document['modules'])  # type: ignore[arg-type]
    tokens['imports'] += len(document['imports'])  # type: ignore[arg-type]
    for module in document['modules']:  # type: ignore[union-attr]
        tokens['imports'] += len(module['imports'])


def count_term(term: dict[str, object], tokens: dict[str, int]) -> None:
    kind = term['t']
    tokens[f'terms_{kind}'] += 1
    if kind == 'a':
        count_term(term['f'], tokens)  # type: ignore[arg-type]
        for arg in term['a']:  # type: ignore[union-attr]
            count_term(arg, tokens)


def count_formula(formula: dict[str, object], tokens: dict[str, int]) -> None:
    kind = formula['k']
    tokens[f'formulas_{kind}'] += 1
    if kind == 'atom':
        count_term(formula['p'], tokens)  # type: ignore[arg-type]
        for arg in formula['a']:  # type: ignore[union-attr]
            count_term(arg, tokens)
    elif kind == 'eq':
        count_term(formula['l'], tokens)  # type: ignore[arg-type]
        count_term(formula['r'], tokens)  # type: ignore[arg-type]
    elif kind == 'not':
        count_formula(formula['f'], tokens)  # type: ignore[arg-type]
    elif kind in ('and', 'or'):
        for item in formula['f']:  # type: ignore[union-attr]
            count_formula(item, tokens)
    elif kind in ('implies', 'iff'):
        count_formula(formula['a'], tokens)  # type: ignore[arg-type]
        count_formula(formula['b'], tokens)  # type: ignore[arg-type]
    elif kind in ('forall', 'exists'):
        for binding in formula['v']:  # type: ignore[union-attr]
            tokens['bindings'] += 1
            if 'c' in binding:
                tokens['typed_bindings'] += 1
                count_term(binding['c'], tokens)
        count_formula(formula['f'], tokens)  # type: ignore[arg-type]


def build_reading() -> dict[str, object]:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    files = {entry['path']: entry for entry in manifest['files']}
    valid_paths = list(manifest['valid'])
    partial_paths = list(manifest['partial'])
    invalid_paths = list(manifest['invalid'])
    probe_paths = list(manifest['probes'])
    expected_refusals_map = dict(manifest['expectedRefusals'])
    roles: dict[str, str] = {}
    for path in valid_paths:
        roles[path] = 'valid'
    for path in partial_paths:
        roles[path] = 'partial'
    for path in invalid_paths:
        roles[path] = 'invalid'
    for path in probe_paths:
        roles[path] = 'probe'
    paths = list(files)
    texts: dict[str, str] = {}
    jobs: list[dict[str, object]] = []
    for rel in paths:
        texts[rel] = (FIXTURES / rel).read_text(encoding='utf-8-sig')
        jobs.append(
            {
                'name': rel,
                'text': texts[rel],
                'fileName': rel.rsplit('/', 1)[-1],
                'base': f'https://example.org/clif/{rel}',
                'decode': True,
            }
        )
    samples = non_clif_samples()
    payload = run_node(jobs, samples)
    results = {item['name']: item for item in payload['results']}

    totals: dict[str, int] = {
        'fixtures': len(paths),
        'valid': len(valid_paths),
        'partial': len(partial_paths),
        'invalid': len(invalid_paths),
        'probes': len(probe_paths),
        'sha256Matches': sum(
            1
            for rel in paths
            if sha256_hex((FIXTURES / rel).read_bytes()) == files[rel]['sha256']
        ),
        'decodedFiles': 0,
        'receivedSentences': 0,
        'refusals': 0,
        'oracleChecks': 0,
        'oracleEqual': 0,
        'oracleMismatches': 0,
        'refusalChecks': 0,
        'refusalMatches': 0,
        'spanViolations': 0,
        'idViolations': 0,
        'orderViolations': 0,
        'labelViolations': 0,
        'nameDetected': 0,
        'contentDetected': 0,
        'winnerClif': 0,
        'winnerMismatches': 0,
        'nonClifClaims': 0,
        'nonClifProbeCount': len(samples),
    }
    tokens: dict[str, int] = {}
    for key in ('sentences', 'modules', 'imports', 'variables', 'bindings', 'typed_bindings'):
        tokens[key] = 0
    for kind in ('atom', 'eq', 'not', 'and', 'or', 'implies', 'iff', 'forall', 'exists'):
        tokens[f'formulas_{kind}'] = 0
    for kind in ('v', 'n', 's', 'l', 'a'):
        tokens[f'terms_{kind}'] = 0
    records: list[dict[str, object]] = []

    for rel in paths:
        role = roles[rel]
        if role == 'probe':
            continue
        item = results[rel]
        chunks = item['chunks'] or []
        refusals = item['refusals'] or []
        violations = chunk_violations(texts[rel], chunks)
        totals['spanViolations'] += violations['span']
        totals['idViolations'] += violations['ids']
        totals['orderViolations'] += violations['order']
        totals['labelViolations'] += violations['labels']
        no_hint = item['noHint']
        file_hint = item['fileName']
        clif_no_hint = next((p for p in no_hint if p['formatId'] == 'clif'), None)
        clif_file_hint = next((p for p in file_hint if p['formatId'] == 'clif'), None)
        detail = [str(refusal['detail']) for refusal in refusals]
        record: dict[str, object] = {
            'path': rel,
            'role': role,
            'chunks': len(chunks),
            'refusals': detail,
            'violations': violations,
        }
        if role in ('valid', 'partial'):
            if clif_file_hint is not None and clif_file_hint['confidence'] == 0.97:
                totals['nameDetected'] += 1
            if clif_no_hint is not None and clif_no_hint['confidence'] == 0.96:
                totals['contentDetected'] += 1
            probes = no_hint if clif_no_hint is not None else file_hint
            winner = None
            for probe in probes:
                if winner is None or probe['confidence'] > winner['confidence']:
                    winner = probe
            ok_winner = winner is not None and winner['formatId'] == 'clif'
            totals['winnerClif'] += 1 if ok_winner else 0
            totals['winnerMismatches'] += 0 if ok_winner else 1
        if chunks:
            totals['decodedFiles'] += 1
        totals['refusals'] += len(refusals)
        for refusal in refusals:
            if refusal['reason'] != 'decode-failed' or not str(refusal['detail']).startswith('clif: '):
                record['refusalShapeMismatch'] = True

        if role in ('valid', 'partial'):
            projected = projection_from_chunks(chunks)
            totals['oracleChecks'] += 1
            totals['receivedSentences'] += len(projected['sentences'])  # type: ignore[arg-type]
            count_tokens(projected, tokens)
            try:
                oracle = oracle_document(texts[rel])
            except OracleReject as exc:
                oracle = {'failure': str(exc)}
            oracle_failures = oracle.get('failures', 0)
            comparable = {key: value for key, value in oracle.items() if key != 'failures'}
            chunk_projection = {
                key: value for key, value in projected.items() if key != 'failures'
            }
            if comparable == chunk_projection and oracle_failures == len(refusals):
                totals['oracleEqual'] += 1
            else:
                totals['oracleMismatches'] += 1
                record['oracleMismatch'] = {
                    'oracle': oracle,
                    'projected': projected,
                }

        expected_refusals = list(expected_refusals_map.get(rel, []))
        if expected_refusals:
            totals['refusalChecks'] += 1
            actual_details = detail
            matched = (
                len(actual_details) == len(expected_refusals)
                and all(
                    expected in actual for expected, actual in zip(expected_refusals, actual_details)
                )
                and all(detail.startswith('clif: ') for detail in actual_details)
            )
            if role == 'invalid':
                matched = matched and not chunks
            if role == 'partial':
                matched = matched and bool(chunks)
            if matched:
                totals['refusalMatches'] += 1
            else:
                record['refusalMismatch'] = {
                    'expected': expected_refusals,
                    'refusals': actual_details,
                }
        records.append(record)

    for rel in probe_paths:
        item = results[rel]
        clif_no_hint = next((p for p in item['noHint'] if p['formatId'] == 'clif'), None)
        clif_file_hint = next((p for p in item['fileName'] if p['formatId'] == 'clif'), None)
        records.append(
            {
                'path': rel,
                'role': 'probe',
                'chunks': 0,
                'refusals': [],
                'detected': clif_no_hint is not None,
                'fileNameHint': clif_file_hint is not None,
                'violations': {'span': 0, 'ids': 0, 'order': 0, 'labels': 0},
            }
        )

    for item in payload['probes']:
        for key in ('noHint', 'fileName'):
            if any(p['formatId'] == 'clif' for p in item[key]):
                totals['nonClifClaims'] += 1

    reading: dict[str, object] = {
        'totals': totals,
        'tokens': tokens,
        'records': records,
        'manifest': manifest,
        'nonClifSample': [name for name, _ in samples],
        'knownLimits': [
            'ISO/IEC 24707 publishes no official conformance test suite; the CLIF corpus is a 132-file subset of gruninger/colore (CC-BY-SA-4.0), a community ontology repository.',
            'The KIF dialect and the string, module and typed-variable cases are constructed fixtures, not upstream corpus files.',
            'cl-imports is recorded, not fetched: an imported theory is a separate source.',
            'The corpus carries no KIF files and no cl-module headers; both are exercised by cases/.',
            'Four sampled COLORE files carry upstream authoring errors (duplicate binding, a three-argument forall, two bodyless exists and two higher-order predicates); they are kept as partial-refusal evidence and the reader accepts the remaining sentences.',
            'Two sampled COLORE files have unbalanced parentheses upstream; the reader refuses the whole document by name.',
        ],
    }
    return reading


def passed(reading: dict[str, object]) -> bool:
    totals = reading['totals']
    expected = {
        'fixtures': 136,
        'valid': 128,
        'partial': 4,
        'invalid': 2,
        'probes': 2,
        'sha256Matches': 136,
        'decodedFiles': 132,
        'receivedSentences': 496,
        'refusals': 8,
        'oracleChecks': 132,
        'oracleEqual': 132,
        'oracleMismatches': 0,
        'refusalChecks': 6,
        'refusalMatches': 6,
        'spanViolations': 0,
        'idViolations': 0,
        'orderViolations': 0,
        'labelViolations': 0,
        'nameDetected': 132,
        'contentDetected': 132,
        'winnerClif': 132,
        'winnerMismatches': 0,
        'nonClifClaims': 0,
    }
    for key, value in expected.items():
        if totals[key] != value:
            return False
    tokens = reading['tokens']
    expected_tokens = {
        'sentences': 496,
        'modules': 1,
        'imports': 228,
        'variables': 1256,
        'bindings': 1255,
        'typed_bindings': 10,
        'formulas_atom': 1475,
        'formulas_eq': 219,
        'formulas_not': 293,
        'formulas_and': 418,
        'formulas_or': 46,
        'formulas_implies': 275,
        'formulas_iff': 85,
        'formulas_forall': 362,
        'formulas_exists': 298,
        'terms_v': 2942,
        'terms_n': 1651,
        'terms_s': 72,
        'terms_l': 11,
        'terms_a': 180,
    }
    for key, value in expected_tokens.items():
        if tokens[key] != value:
            return False
    return True


def render(reading: dict[str, object]) -> str:
    totals = reading['totals']
    tokens = reading['tokens']
    lines = [
        (
            f"fixtures {totals['fixtures']} (valid {totals['valid']}, partial {totals['partial']}, "
            f"invalid {totals['invalid']}, probes {totals['probes']}): sha256 matches "
            f"{totals['sha256Matches']}/{totals['fixtures']}"
        ),
        (
            f"decoded files {totals['decodedFiles']}, sentences {totals['receivedSentences']}, "
            f"refusals {totals['refusals']}"
        ),
        (
            f"oracle equal {totals['oracleEqual']}/{totals['oracleChecks']}, refusals matched "
            f"{totals['refusalMatches']}/{totals['refusalChecks']}"
        ),
        (
            f"span violations {totals['spanViolations']}, id {totals['idViolations']}, order "
            f"{totals['orderViolations']}, labels {totals['labelViolations']}"
        ),
        (
            f"detection: name {totals['nameDetected']}, content {totals['contentDetected']}, clif "
            f"wins {totals['winnerClif']} (mismatches {totals['winnerMismatches']}), non-clif claims "
            f"{totals['nonClifClaims']} of {totals['nonClifProbeCount']}"
        ),
        (
            f"tokens: modules {tokens['modules']}, imports {tokens['imports']}, variables "
            f"{tokens['variables']}, bindings {tokens['bindings']} (typed "
            f"{tokens['typed_bindings']}), terms v/n/s/l/a {tokens['terms_v']}/"
            f"{tokens['terms_n']}/{tokens['terms_s']}/{tokens['terms_l']}/{tokens['terms_a']}"
        ),
        f"verdict: {'pass' if passed(reading) else 'fail'}",
    ]
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description='Common Logic (CLIF/KIF) read-back suite')
    parser.add_argument('--write', metavar='PATH', help='write the reading JSON to PATH')
    parser.add_argument('--json', action='store_true', help='print the reading JSON')
    args = parser.parse_args()
    reading = build_reading()
    if args.json:
        print(json.dumps(reading, indent=1, ensure_ascii=False))
    else:
        print(render(reading))
    if args.write:
        out = Path(args.write)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(reading, indent=1, ensure_ascii=False) + '\n', encoding='utf-8')
    return 0 if passed(reading) else 1


if __name__ == '__main__':
    sys.exit(main())
