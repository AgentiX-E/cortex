"""The Common Logic read-back suite and the helpers that compute it.

`tools/clif-suite.py` decodes the COLORE + constructed Common Logic corpus with the built
`cortex-io` registry, compares the chunk-label projection against an independent Python
S-expression oracle, checks the refusal cases, the chunk contract and the detection matrix over
every fixture plus non-CLIF probes. The helper tests run everywhere; the live reading is skipped
by name when the built packages are unavailable, while the committed reading in
`cortex-docs/evidence/clif.json` is always asserted.
"""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'clif-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'clif'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'clif.json'

TOTALS = {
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
    'nonClifProbeCount': 80,
}

TOKENS = {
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


def _load():
    spec = importlib.util.spec_from_file_location('tool_clif_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def _reading() -> dict[str, object]:
    return {'totals': dict(TOTALS), 'tokens': dict(TOKENS)}


def test_fixture_manifest_matches_files() -> None:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    files = manifest['files']
    assert len(files) == 136
    listed = {entry['path']: entry for entry in files}
    on_disk = sorted(
        path.relative_to(FIXTURES).as_posix()
        for path in FIXTURES.rglob('*')
        if path.is_file() and path.name != 'manifest.json'
    )
    assert sorted(listed) == on_disk
    for rel, entry in listed.items():
        data = (FIXTURES / rel).read_bytes()
        assert entry['bytes'] == len(data), rel
        assert entry['sha256'] == hashlib.sha256(data).hexdigest(), rel
    assert len(manifest['valid']) == 128
    assert len(manifest['partial']) == 4
    assert len(manifest['invalid']) == 2
    assert manifest['probes'] == ['probes/plain.txt', 'probes/lisp.txt']
    assert set(manifest['expectedRefusals']) == set(manifest['partial']) | set(manifest['invalid'])
    assert 'CC-BY-SA-4.0' in manifest['license']
    assert manifest['colore']['fullTreeFiles'] == 3118
    assert manifest['colore']['sampled'] == 132
    assert 'ISO' in manifest['source'] and 'no ISO conformance suite' in manifest['source']


def test_tokenizer_and_sexp_reader() -> None:
    module = _load()
    chars = list('; line\n(a "x\\n\\"y\\"" \'z\' -7) /* block */ (b)')
    tokens = module.tokenize(chars)
    assert [token['kind'] for token in tokens] == [
        'l', 'a', 's', 's', 'a', 'r', 'l', 'a', 'r',
    ]
    assert tokens[2]['value'] == 'x\n"y"'
    assert tokens[3]['value'] == 'z'
    top = module.parse_sexp(tokens)
    assert len(top) == 2
    assert [item['kind'] for item in top[0]['items']] == ['atom', 'atom', 'atom', 'atom']
    with pytest.raises(module.OracleReject, match='unexpected'):
        module.tokenize(list(')'))
        module.parse_sexp(module.tokenize(list(')')))
    with pytest.raises(module.OracleReject, match='unclosed'):
        module.parse_sexp(module.tokenize(list('(a')))
    with pytest.raises(module.OracleReject, match='unterminated block comment'):
        module.tokenize(list('/* open'))
    with pytest.raises(module.OracleReject, match='unterminated string'):
        module.tokenize(list('"open'))
    with pytest.raises(module.OracleReject, match='invalid escape'):
        module.tokenize(list('"a\\q"'))


def test_dialect_detection_matches_the_reader_rules() -> None:
    module = _load()

    def detect(text: str) -> str:
        return module.detect_syntax(module.tokenize(list(text)))

    assert detect('(cl-text T (P a))') == 'clif'
    assert detect('(forall (x) (if (P x) (Q x)))') == 'clif'
    assert detect('(forall (?x) (=> (P ?x) (Q ?x)))') == 'kif'
    assert detect('(<=> (P a) (Q a))') == 'kif'
    assert detect('(P a)') == 'clif'
    assert detect('(P ?x)') == 'kif'
    assert detect('(P ?)') == 'clif'


def test_formula_and_term_oracle() -> None:
    module = _load()

    def document(text: str) -> dict[str, object]:
        return module.oracle_document(text)

    projected = document('(forall ((x Cat)) (if (and (P ?y) (Q "s")) (= (f x) 7)))')
    assert projected['syntax'] == 'clif'
    sentence = projected['sentences'][0]
    assert sentence['ordinal'] == 1
    assert sentence['variables'] == ['x', 'y']
    formula = sentence['formula']
    assert formula['k'] == 'forall'
    assert formula['v'] == [{'n': 'x', 'c': {'t': 'n', 'v': 'Cat'}}]
    assert formula['f']['k'] == 'implies'
    assert formula['f']['a']['k'] == 'and'
    assert formula['f']['a']['f'][0] == {
        'k': 'atom',
        'p': {'t': 'n', 'v': 'P'},
        'a': [{'t': 'v', 'n': 'y'}],
    }
    assert formula['f']['a']['f'][1]['a'] == [{'t': 's', 'v': 's'}]
    assert formula['f']['b'] == {
        'k': 'eq',
        'l': {'t': 'a', 'f': {'t': 'n', 'v': 'f'}, 'a': [{'t': 'v', 'n': 'x'}]},
        'r': {'t': 'l', 'v': '7'},
    }

    assert document('(P a)')['sentences'][0]['formula'] == {
        'k': 'atom',
        'p': {'t': 'n', 'v': 'P'},
        'a': [{'t': 'n', 'v': 'a'}],
    }
    assert document('(and)')['sentences'][0]['formula'] == {'k': 'and', 'f': []}
    assert document('(not (rain))')['sentences'][0]['formula'] == {
        'k': 'not',
        'f': {'k': 'atom', 'p': {'t': 'n', 'v': 'rain'}, 'a': []},
    }
    assert document('(<=> (P a) (Q a))')['syntax'] == 'kif'
    assert document('(=> (P a) (Q a))')['sentences'][0]['formula']['k'] == 'implies'


def test_document_structure_and_failure_recovery() -> None:
    module = _load()
    text = (
        '(cl-text T (cl-imports base.clif) (cl-comment \'note\') '
        '(cl-module m (cl-imports mod.clif) (P ?)) (Q a))'
    )
    projected = module.oracle_document(text)
    assert projected['syntax'] == 'clif'
    assert projected['name'] == 'T'
    assert projected['imports'] == ['base.clif']
    assert projected['modules'] == [{'name': 'm', 'imports': ['mod.clif']}]
    assert projected['failures'] == 1
    assert [sentence['ordinal'] for sentence in projected['sentences']] == [1]
    assert projected['sentences'][0]['formula']['p']['v'] == 'Q'

    assert module.oracle_document('  ; only a comment\n') == {'empty': True}
    assert module.oracle_document('atom') == {'failure': 'top-level form must be a list'}
    assert module.oracle_document('(cl-text A) (cl-text B)') == {
        'failure': 'document carries more than one cl-text'
    }
    assert module.oracle_document('(cl-text A (cl-text B))') == {
        'failure': 'cl-text cannot be nested'
    }
    assert module.oracle_document('(cl-module a (cl-module b))') == {
        'failure': 'a cl-module cannot be nested in another cl-module'
    }
    with pytest.raises(module.OracleReject, match='unclosed'):
        module.oracle_document('(P a) (A')
    failed = module.oracle_document('(P a) (not a) (Q b)')
    assert failed['failures'] == 1
    assert len(failed['sentences']) == 2
    assert module.oracle_document('(if a b)')['failures'] == 1
    assert module.oracle_document('(if a b)', 'kif')['failures'] == 1
    assert module.oracle_document('(=> a b)', 'clif')['failures'] == 1
    assert module.oracle_document('(forall (x x) (P x))')['failures'] == 1
    assert module.oracle_document('(exists (x))')['failures'] == 1


def test_projection_from_chunks_and_violations() -> None:
    module = _load()
    chunks = [
        {
            'id': 'text',
            'span': {'start': 0, 'end': 10},
            'text': '(cl-text T',
            'labels': {
                'clifElement': 'text',
                'clifSyntax': 'clif',
                'clifName': 'T',
                'clifImports': json.dumps(['base.clif']),
            },
        },
        {
            'id': 'module-1',
            'span': {'start': 10, 'end': 20},
            'text': '(cl-module',
            'labels': {
                'clifElement': 'module',
                'clifSyntax': 'clif',
                'clifName': 'm',
                'clifImports': json.dumps(['mod.clif']),
            },
        },
        {
            'id': 'sentence-1',
            'span': {'start': 20, 'end': 24},
            'text': '(P a',
            'labels': {
                'clifElement': 'sentence',
                'clifIndex': '1',
                'clifSyntax': 'clif',
                'clifFormula': json.dumps(
                    {'k': 'atom', 'p': {'t': 'n', 'v': 'P'}, 'a': [{'t': 'n', 'v': 'a'}]}
                ),
                'clifVariables': 'a b',
                'clifModule': 'm',
            },
        },
        {'id': 'other', 'span': {'start': 24, 'end': 25}, 'text': ')', 'labels': {}},
    ]
    projected = module.projection_from_chunks(chunks)
    assert projected['syntax'] == 'clif'
    assert projected['name'] == 'T'
    assert projected['imports'] == ['base.clif']
    assert projected['modules'] == [{'name': 'm', 'imports': ['mod.clif']}]
    assert projected['sentences'] == [
        {
            'ordinal': 1,
            'module': 'm',
            'variables': ['a', 'b'],
            'formula': {'k': 'atom', 'p': {'t': 'n', 'v': 'P'}, 'a': [{'t': 'n', 'v': 'a'}]},
        }
    ]
    assert projected['failures'] == 0
    text = '(cl-text T(cl-module(P a)'
    assert module.chunk_violations(text, chunks) == {
        'span': 0,
        'ids': 0,
        'order': 0,
        'labels': 0,
    }
    assert module.chunk_violations(text[:-1], chunks)['span'] == 1

    bad = [
        {
            'id': 'one',
            'span': {'start': 0, 'end': 2},
            'text': 'zz',
            'labels': {'clifImports': '{'},
        },
        {
            'id': 'one',
            'span': {'start': 1, 'end': 0},
            'text': 'x',
            'labels': {},
        },
        {
            'id': 'three',
            'span': {'start': 0, 'end': 99},
            'text': 'cd',
            'labels': {'clifFormula': 'not json'},
        },
    ]
    assert module.chunk_violations('abcdef', bad) == {
        'span': 3,
        'ids': 1,
        'order': 1,
        'labels': 2,
    }
    assert module.projection_from_chunks([]) == {
        'syntax': None,
        'imports': [],
        'modules': [],
        'sentences': [],
        'failures': 0,
    }


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_reading()) is True
    for key, value in TOTALS.items():
        if key == 'nonClifProbeCount':
            continue
        reading = _reading()
        reading['totals'][key] = int(value) + 1
        assert module.passed(reading) is False, key
    for key, value in TOKENS.items():
        reading = _reading()
        reading['tokens'][key] = int(value) + 1
        assert module.passed(reading) is False, key
    missing = _reading()
    del missing['totals']['oracleEqual']
    with pytest.raises(KeyError):
        module.passed(missing)


def test_render_prints_each_line_and_the_verdict() -> None:
    module = _load()
    text = module.render(_reading())
    assert text.startswith(
        'fixtures 136 (valid 128, partial 4, invalid 2, probes 2): sha256 matches 136/136'
    )
    assert 'decoded files 132, sentences 496, refusals 8' in text
    assert 'oracle equal 132/132, refusals matched 6/6' in text
    assert 'span violations 0, id 0, order 0, labels 0' in text
    assert (
        'detection: name 132, content 132, clif wins 132 (mismatches 0), non-clif claims 0 of 80'
    ) in text
    assert (
        'tokens: modules 1, imports 228, variables 1256, bindings 1255 (typed 10), terms '
        'v/n/s/l/a 2942/1651/72/11/180'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['oracleEqual'] = 131
    assert module.render(broken).endswith('verdict: fail')


def test_non_clif_samples_include_the_probes() -> None:
    module = _load()
    samples = module.non_clif_samples()
    assert len(samples) == 80
    assert all(0 < len(data) <= 60000 for _, data in samples)
    names = [name for name, _ in samples]
    assert names[:2] == ['probes/plain.txt', 'probes/lisp.txt']
    prefixes = {name.split('/', 1)[0] for name in names[2:]}
    assert prefixes <= {'rif', 'swrl', 'xtm', 'skos', 'r2rml', 'okf', 'shacl'}


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_matches_the_committed_claims(reading: dict) -> None:
    assert reading['totals'] == TOTALS
    assert reading['tokens'] == TOKENS
    records = reading['records']
    assert len(records) == 136
    assert [record['path'] for record in records if record.get('oracleMismatch')] == []
    assert [record['path'] for record in records if record.get('refusalMismatch')] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    assert reading['manifest']['expectedRefusals'] == manifest['expectedRefusals']
    for path, expected in manifest['expectedRefusals'].items():
        record = next(entry for entry in records if entry['path'] == path)
        assert record['refusals']
        assert all(
            any(part in refusal for refusal in record['refusals']) for part in expected
        ), path
        if path in manifest['invalid']:
            assert record['chunks'] == 0
        else:
            assert record['chunks'] > 0
    for path in ('probes/plain.txt', 'probes/lisp.txt'):
        record = next(entry for entry in records if entry['path'] == path)
        assert record['detected'] is False
        assert record['fileNameHint'] is False
        assert record['chunks'] == 0
    assert len(reading['nonClifSample']) == 80
    assert len(reading['knownLimits']) == 6
    assert 'no official conformance test suite' in reading['knownLimits'][0]


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 136
    assert len(evidence['nonClifSample']) == 80
    assert len(evidence['knownLimits']) == 6
