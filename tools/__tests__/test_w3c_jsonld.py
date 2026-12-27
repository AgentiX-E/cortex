"""The W3C JSON-LD 1.1 toRdf suite reading and the helpers that compute it.

`tools/w3c-jsonld-suite.py` feeds all 468 cases of `w3c/json-ld-api`'s `toRdf-manifest.jsonld` through
`cortex-io`'s built `jsonld` decoder and compares the result against the manifest. The helper tests
(N-Quads parsing for generalised RDF, dataset comparison, refusal matching) need no suite and run
everywhere; the live reading skips by name when the suite is not reachable, while the committed
reading in `cortex-docs/evidence/w3c-jsonld-suite.json` is always asserted.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'w3c-jsonld-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'w3c-jsonld-suite.json'


def _load():
    spec = importlib.util.spec_from_file_location('tool_w3c_jsonld_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


@pytest.fixture(scope='module')
def reading():
    module = _load()
    root = module.locate_suite()
    if root is None:
        pytest.skip('w3c/json-ld-api is not available: set W3C_JSONLD_TESTS or allow the download')
    return module.build_reading(root)


def test_decode_nq_string_handles_short_and_unicode_escapes() -> None:
    module = _load()
    assert module._decode_nq_string(r'a\tb\nc\"d\\e') == 'a\tb\nc"d\\e'
    assert module._decode_nq_string(r'\u0041\U0001F600') == 'A😀'


def test_parse_nquads_reads_generalised_quads_and_literals() -> None:
    module = _load()
    text = (
        '<http://x/s> <http://x/p> "plain" .\n'
        '<http://x/s> <http://x/p> "escaped\\t\\"q\\"\\u0041" .\n'
        '<http://x/s> <http://x/p> "hi"@en <http://x/g> .\n'
        '<http://x/s> <http://x/p> "7"^^<http://www.w3.org/2001/XMLSchema#integer> .\n'
        '_:s _:p "blank predicate" _:g .\n'
        '\n'
    )
    quads = module.parse_nquads(text)
    assert quads == [
        (
            ('iri', 'http://x/s'),
            ('iri', 'http://x/p'),
            ('literal', 'plain', None, None),
            None,
        ),
        (
            ('iri', 'http://x/s'),
            ('iri', 'http://x/p'),
            ('literal', 'escaped\t"q"A', None, None),
            None,
        ),
        (
            ('iri', 'http://x/s'),
            ('iri', 'http://x/p'),
            ('literal', 'hi', None, 'en'),
            ('iri', 'http://x/g'),
        ),
        (
            ('iri', 'http://x/s'),
            ('iri', 'http://x/p'),
            ('literal', '7', 'http://www.w3.org/2001/XMLSchema#integer', None),
            None,
        ),
        (
            ('blank', '_:s'),
            ('blank', '_:p'),
            ('literal', 'blank predicate', None, None),
            ('blank', '_:g'),
        ),
    ]


def test_parse_nquads_rejects_a_bad_term() -> None:
    module = _load()
    with pytest.raises(AssertionError):
        module.parse_nquads('not-a-term <http://x/p> <http://x/o> .\n')


def test_labels_convert_to_the_same_quad_tuples_as_nquads() -> None:
    module = _load()
    labels = [
        {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'plain', 'objectKind': 'literal'},
        {
            'subject': '_:s',
            'predicate': 'http://x/p',
            'object': '7',
            'objectKind': 'literal',
            'objectDatatype': 'http://www.w3.org/2001/XMLSchema#integer',
        },
        {
            'subject': 'http://x/s',
            'predicate': 'http://x/p',
            'object': 'bonjour',
            'objectKind': 'literal',
            'objectLanguage': 'fr',
            'graph': 'http://x/g',
        },
        {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': '_:o', 'objectKind': 'blank'},
    ]
    assert module._labels_to_quads(labels) == [
        (('iri', 'http://x/s'), ('iri', 'http://x/p'), ('literal', 'plain', None, None), None),
        (
            ('blank', '_:s'),
            ('iri', 'http://x/p'),
            ('literal', '7', 'http://www.w3.org/2001/XMLSchema#integer', None),
            None,
        ),
        (
            ('iri', 'http://x/s'),
            ('iri', 'http://x/p'),
            ('literal', 'bonjour', None, 'fr'),
            ('iri', 'http://x/g'),
        ),
        (('iri', 'http://x/s'), ('iri', 'http://x/p'), ('blank', '_:o'), None),
    ]


def test_same_generalized_compares_blank_node_relabellings() -> None:
    module = _load()
    left = module.parse_nquads('_:a _:p "x" .\n_:a <http://x/q> _:b .\n')
    right = module.parse_nquads('_:g _:pred "x" .\n_:g <http://x/q> _:o .\n')
    assert module._same_generalized(left, right)
    renamed_predicate = module.parse_nquads('_:g <http://x/pred> "x" .\n_:g <http://x/q> _:o .\n')
    assert not module._same_generalized(left, renamed_predicate)
    extra_blank = module.parse_nquads(
        '_:g _:pred "x" .\n_:g <http://x/q> _:o .\n_:g <http://x/q> _:o2 .\n'
    )
    assert not module._same_generalized(left, extra_blank)


def test_check_negative_matches_the_specification_error_code() -> None:
    module = _load()
    case = {'errorCode': 'invalid IRI mapping'}
    assert module.check_negative(
        case, [{'reason': 'decode-failed', 'detail': 'jsonld: invalid IRI mapping: bad'}]
    ) == (True, 'ok')
    ok, why = module.check_negative(case, [])
    assert not ok and why == 'accepted: expected invalid IRI mapping'
    ok, why = module.check_negative(
        case, [{'reason': 'decode-failed', 'detail': 'jsonld: invalid term definition: bad'}]
    )
    assert not ok and why.startswith('wrong-refusal:')
    ok, why = module.check_negative(case, [{'reason': 'empty', 'detail': 'nothing'}])
    assert not ok and why == 'wrong-refusal: nothing'


def test_check_syntax_accepts_ok_and_empty_only() -> None:
    module = _load()
    assert module.check_syntax([]) == (True, 'ok')
    assert module.check_syntax([{'reason': 'empty', 'detail': 'jsonld source has no triples'}]) == (
        True,
        'ok',
    )
    ok, why = module.check_syntax(
        [{'reason': 'decode-failed', 'detail': 'jsonld: invalid JSON: bad'}]
    )
    assert not ok and why.startswith('refused:')


def test_check_generalized_eval_reads_a_generalized_oracle(tmp_path: Path) -> None:
    module = _load()
    oracle = tmp_path / 'expected.nq'
    oracle.write_text('_:x _:pred "v" .\n', encoding='utf-8')
    case = {'expectPath': oracle}
    labels = [
        {
            'subject': '_:s',
            'predicate': '_:p',
            'object': 'v',
            'objectKind': 'literal',
        }
    ]
    assert module.check_generalized_eval(case, labels) == (True, 'dataset-diff')
    wrong = [dict(labels[0], object='other')]
    assert module.check_generalized_eval(case, wrong) == (False, 'dataset-diff')
    oracle.write_text('this is not n-quads\n', encoding='utf-8')
    ok, why = module.check_generalized_eval(case, labels)
    assert not ok and why.startswith('oracle-error:')


def test_check_eval_compares_datasets_with_rdflib(tmp_path: Path) -> None:
    module = _load()
    helpers = module._suite_module()
    oracle = tmp_path / 'expected.nq'
    oracle.write_text('<http://x/s> <http://x/p> "v" .\n', encoding='utf-8')
    case = {'expectPath': oracle}
    labels = [
        {'subject': 'http://x/s', 'predicate': 'http://x/p', 'object': 'v', 'objectKind': 'literal'}
    ]
    assert module.check_eval(case, labels, helpers) == (True, 'ok')
    assert module.check_eval(case, [dict(labels[0], object='other')], helpers) == (
        False,
        'dataset-diff',
    )
    oracle.write_text('not a dataset\n', encoding='utf-8')
    ok, why = module.check_eval(case, labels, helpers)
    assert not ok and why.startswith('oracle-error:')


def test_suite_reading_reaches_every_case(reading: dict) -> None:
    assert reading['total'] == 468
    assert reading['passed'] == 468
    assert reading['positive']['total'] == 346
    assert reading['positive']['passed'] == 346
    assert reading['negative']['total'] == 106
    assert reading['negative']['passed'] == 106
    assert reading['syntax']['total'] == 16
    assert reading['syntax']['passed'] == 16
    for kind in ('positive', 'negative', 'syntax'):
        assert reading[kind]['failures'] == {}, kind


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['source'] == 'w3c/json-ld-api toRdf'
    assert evidence['reference'] == 'https://github.com/w3c/json-ld-api/tree/main/tests'
    assert evidence['total'] == 468
    assert evidence['passed'] == 468
    assert evidence['positive'] == {'total': 346, 'passed': 346, 'failed': 0, 'failures': {}}
    assert evidence['negative'] == {'total': 106, 'passed': 106, 'failed': 0, 'failures': {}}
    assert evidence['syntax'] == {'total': 16, 'passed': 16, 'failed': 0, 'failures': {}}


def test_committed_evidence_agrees_with_a_live_reading(reading: dict) -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    for kind in ('positive', 'negative', 'syntax'):
        assert reading[kind]['passed'] == evidence[kind]['passed'], kind
        assert reading[kind]['total'] == evidence[kind]['total'], kind
