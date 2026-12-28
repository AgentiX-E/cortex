"""The RIF Core read-back suite and the helpers that compute it.

`tools/rif-suite.py` decodes the W3C RIF Core v1.22 test corpus (RIF/XML and Presentation
Syntax) with the built `cortex-io` registry, compares the projection labels against an
independent ElementTree oracle, checks the safeness and refusal cases, the chunk contract and
the detection matrix over every fixture, metadata/import file and synthetic probe. The helper
tests run everywhere; the live reading is skipped by name when the built packages are
unavailable, while the committed reading in `cortex-docs/evidence/rif.json` is always asserted.
"""

from __future__ import annotations

import copy
import importlib.util
import json
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / 'tools' / 'rif-suite.py'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'rif.json'

RIF = 'http://www.w3.org/2007/rif#'
XSD = 'http://www.w3.org/2001/XMLSchema#'
RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'

TOTALS = {
    'fixtures': 245,
    'sha256Matches': 245,
    'xmlFiles': 80,
    'presentationFiles': 80,
    'xmlDecoded': 77,
    'xmlImportOnly': 11,
    'xmlRefusedNegative': 3,
    'xmlBareRoots': 33,
    'xmlSentenceChunks': 78,
    'xmlSentencesEqual': 77,
    'xmlItemsEqual': 77,
    'xmlSpanViolations': 0,
    'presentationDocuments': 47,
    'presentationFragments': 33,
    'presentationDecoded': 54,
    'presentationMended': 21,
    'presentationMendedEqual': 21,
    'presentationUndeclared': 2,
    'presentationRefusedNegative': 3,
    'presentationDirectiveChecks': 65,
    'presentationDirectiveMismatches': 0,
    'presentationSpanViolations': 0,
    'negativeCases': 3,
    'negativeRefusedBothSyntaxes': 3,
    'quirkMismatches': 0,
    'upstreamQuirkFiles': 2,
    'contentDetected': 127,
    'contentDetectedDocuments': 124,
    'contentDetectedFragments': 3,
    'nameHintDetected': 160,
    'rifxmlExtensionDetected': 160,
    'formatHintDetected': 160,
    'nonRifClaims': 0,
    'syntheticClaims': 0,
    'positiveProbeDetected': 2,
    'positiveProbeMismatches': 0,
    'refusals': 29,
}

TOKENS = {
    'constants': 1044,
    'variables': 81,
    'lists': 37,
    'calls': 132,
    'atoms': 66,
    'externalFormulas': 167,
    'frames': 33,
    'equalities': 97,
    'members': 2,
    'conjunctions': 18,
    'disjunctions': 0,
    'implications': 0,
    'quantifiedFormulas': 0,
    'rules': 30,
    'facts': 48,
    'quantifiedSentences': 20,
}

KINDS = {'xml': 80, 'presentation': 80, 'metadata': 46, 'import': 38, 'version': 1}


def _load():
    spec = importlib.util.spec_from_file_location('tool_rif_suite', SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


def _iri(value: str) -> str:
    return value.replace('RIF', RIF).replace('XSD', XSD).replace('RDF', RDF)


def test_json_text_and_local_text_of_elements() -> None:
    module = _load()
    assert module.json_text({'kind': 'atom', 'a': []}) == '{"kind":"atom","a":[]}'
    assert module.json_text({'value': 'é'}) == '{"value":"é"}'
    assert module.local('{http://www.w3.org/2007/rif#}Document') == 'Document'
    assert module.local('rif:Frame') == 'Frame'
    assert module.local('Atom') == 'Atom'

    root = module.ET.fromstring(
        '<Frame xmlns="' + RIF + '">left<!-- note --><slot>right</slot>tail</Frame>'
    )
    assert module.text_of(root) == 'lefttail'
    children = module.elements(root)
    assert [module.local(child.tag) for child in children] == ['slot']
    assert module.local(module.required(root, 'slot', 'Frame').tag) == 'slot'
    assert module.named(root, 'missing') is None
    with pytest.raises(ValueError, match=r'<Frame> needs a <missing> child'):
        module.required(root, 'missing', 'Frame')


def test_xml_term_projects_constants_variables_lists_and_calls() -> None:
    module = _load()
    term = module.ET.fromstring(
        '<Const xmlns="' + RIF + '" type="' + XSD + 'integer">42</Const>'
    )
    assert module.xml_term(term) == {'t': 'c', 'v': '42', 'd': XSD + 'integer'}
    variable = module.ET.fromstring('<Var xmlns="' + RIF + '"> x </Var>')
    assert module.xml_term(variable) == {'t': 'v', 'n': 'x'}
    items = module.ET.fromstring(
        '<List xmlns="' + RIF + '"><items>'
        '<Const type="' + RIF + 'local">a</Const>'
        '<Var>x</Var>'
        '</items></List>'
    )
    assert module.xml_term(items) == {
        't': 'l',
        'i': [
            {'t': 'c', 'v': 'a', 'd': RIF + 'local'},
            {'t': 'v', 'n': 'x'},
        ],
    }
    call = module.ET.fromstring(
        '<Expr xmlns="' + RIF + '">'
        '<op><Const type="' + RIF + 'local">fn</Const></op>'
        '<args><Const type="' + XSD + 'integer">1</Const><Var>x</Var></args>'
        '</Expr>'
    )
    assert module.xml_call(call) == {
        'op': {'t': 'c', 'v': 'fn', 'd': RIF + 'local'},
        'a': [
            {'t': 'c', 'v': '1', 'd': XSD + 'integer'},
            {'t': 'v', 'n': 'x'},
        ],
    }
    unary = module.ET.fromstring(
        '<External xmlns="' + RIF + '"><content>'
        '<Expr><op><Const type="' + RIF + 'local">now</Const></op></Expr>'
        '</content></External>'
    )
    assert module.xml_term(unary) == {
        't': 'call',
        'op': {'t': 'c', 'v': 'now', 'd': RIF + 'local'},
        'a': [],
    }


def test_xml_term_and_formula_refuse_malformed_elements_by_name() -> None:
    module = _load()
    term_cases = [
        ('<Const xmlns="' + RIF + '">1</Const>', '<Const> needs a type attribute'),
        ('<Whatever xmlns="' + RIF + '"/>', 'unsupported RIF term element <Whatever>'),
        ('<List xmlns="' + RIF + '"/>', '<List> needs a <items> child'),
        (
            '<List xmlns="' + RIF + '"><items><Leaf/></items></List>',
            'unsupported RIF term element <Leaf>',
        ),
        (
            '<Frame xmlns="' + RIF + '"><object><Var>x</Var></object>'
            '<slot><Const type="' + RIF + 'local">p</Const></slot></Frame>',
            'unsupported RIF term element <Frame>',
        ),
    ]
    for text, expected in term_cases:
        with pytest.raises(ValueError, match=expected):
            module.xml_term(module.ET.fromstring(text))

    formula_cases = [
        (
            '<Frame xmlns="' + RIF + '"><object><Var>x</Var></object>'
            '<slot><Const type="' + RIF + 'local">p</Const></slot></Frame>',
            '<slot> needs a key and a value',
        ),
        (
            '<formula xmlns="' + RIF + '"/>',
            '<formula> needs a formula child',
        ),
        (
            '<Forall xmlns="' + RIF + '"><formula/></Forall>',
            '<formula> of <Forall> needs a child',
        ),
        ('<Forall xmlns="' + RIF + '"/>', '<Forall> needs a <formula> child'),
        (
            '<Forall xmlns="' + RIF + '"><formula><Implies>'
            '<then><Atom><op><Const type="' + RIF + 'local">p</Const></op></Atom></then>'
            '</Implies></formula></Forall>',
            '<Implies> needs a <if> child',
        ),
        (
            '<Implies xmlns="' + RIF + '"><then><Whatever/></then>'
            '<if><Atom><op><Const type="' + RIF + 'local">p</Const></op></Atom></if></Implies>',
            'unsupported RIF formula element <Whatever>',
        ),
        (
            '<Equal xmlns="' + RIF + '"/>',
            '<Equal> needs a <left> child',
        ),
        (
            '<Implies xmlns="' + RIF + '"><then></then><if>'
            '<Atom><op><Const type="' + RIF + 'local">p</Const></op></Atom>'
            '</if></Implies>',
            '<then> of <Implies> needs a child',
        ),
        (
            '<Meta xmlns="' + RIF + '"/>',
            'unsupported RIF formula element <Meta>',
        ),
    ]
    for text, expected in formula_cases:
        with pytest.raises(ValueError, match=expected):
            module.xml_formula(module.ET.fromstring(text))


def test_oracle_projects_document_imports_and_quantified_sentences() -> None:
    module = _load()
    document = (
        '<Document xmlns="' + RIF + '">'
        '<directive>'
        '<Import><location> http://ex/a </location>'
        '<profile>http://ex/p</profile></Import>'
        '<Import><location>http://ex/b</location></Import>'
        '<Prefix><name>ex</name><IRI>http://ex/#</IRI></Prefix>'
        '</directive>'
        '<payload><Group>'
        '<sentence><Forall>'
        '<declare><Var>x</Var></declare>'
        '<formula><Implies>'
        '<if><And>'
        '<meta><Const type="' + RIF + 'local">m</Const></meta>'
        '<Atom><op><Const type="' + RIF + 'local">q</Const></op>'
        '<args><Var>x</Var></args></Atom>'
        '<External><content><Expr>'
        '<op><Const type="' + RIF + 'local">fn</Const></op>'
        '<args><Const type="' + XSD + 'integer">1</Const>'
        '<List><items><Const type="' + RIF + 'string">a</Const></items></List></args>'
        '</Expr></content></External>'
        '</And></if>'
        '<then><Frame><object><Var>x</Var></object>'
        '<slot><Const type="' + RIF + 'local">p</Const>'
        '<Const type="' + RIF + 'local">1</Const></slot>'
        '<slot><Const type="' + RIF + 'local">r</Const>'
        '<Const type="' + RDF + 'PlainLiteral">hi@en</Const></slot>'
        '</Frame></then>'
        '</Implies></formula>'
        '</Forall></sentence>'
        '<sentence><Exists>'
        '<declare><Var>y</Var></declare>'
        '<formula><Or>'
        '<formula><Equal><left><Var>y</Var></left>'
        '<right><Const type="' + XSD + 'integer">2</Const></right></Equal></formula>'
        '<formula><Member><instance><Const type="' + RIF + 'local">c</Const></instance>'
        '<class><Const type="' + RIF + 'local">C</Const></class></Member></formula>'
        '</Or></formula>'
        '</Exists></sentence>'
        '<sentence><Atom><op><Const type="' + RIF + 'local">p</Const></op>'
        '<args><Const type="' + RIF + 'local">a</Const></args></Atom></sentence>'
        '<sentence><External><content><Expr>'
        '<op><Const type="' + RIF + 'local">f</Const></op>'
        '</Expr></content></External></sentence>'
        '<sentence/>'
        '</Group></payload>'
        '</Document>'
    )
    with pytest.raises(ValueError, match='<sentence> needs a formula'):
        module.oracle(document)

    trimmed = document.replace('<sentence/>', '')
    imports, sentences = module.oracle(trimmed)
    assert imports == [
        {'location': 'http://ex/a', 'profile': 'http://ex/p'},
        {'location': 'http://ex/b'},
    ]
    assert len(sentences) == 4
    rule = sentences[0]
    assert rule == {
        'element': 'rule',
        'quantifier': 'forall',
        'variables': ['x'],
        'head': {
            'k': 'frame',
            'o': {'t': 'v', 'n': 'x'},
            's': [
                [
                    {'t': 'c', 'v': 'p', 'd': RIF + 'local'},
                    {'t': 'c', 'v': '1', 'd': RIF + 'local'},
                ],
                [
                    {'t': 'c', 'v': 'r', 'd': RIF + 'local'},
                    {'t': 'c', 'v': 'hi@en', 'd': RDF + 'PlainLiteral'},
                ],
            ],
        },
        'body': {
            'k': 'and',
            'p': [
                {
                    'k': 'atom',
                    'op': {'t': 'c', 'v': 'q', 'd': RIF + 'local'},
                    'a': [{'t': 'v', 'n': 'x'}],
                },
                {
                    'k': 'ext',
                    'op': {'t': 'c', 'v': 'fn', 'd': RIF + 'local'},
                    'a': [
                        {'t': 'c', 'v': '1', 'd': XSD + 'integer'},
                        {
                            't': 'l',
                            'i': [{'t': 'c', 'v': 'a', 'd': RIF + 'string'}],
                        },
                    ],
                },
            ],
        },
    }
    assert sentences[1] == {
        'element': 'fact',
        'quantifier': 'exists',
        'variables': ['y'],
        'formula': {
            'k': 'or',
            'p': [
                {
                    'k': 'eq',
                    'l': {'t': 'v', 'n': 'y'},
                    'r': {'t': 'c', 'v': '2', 'd': XSD + 'integer'},
                },
                {
                    'k': 'member',
                    'o': {'t': 'c', 'v': 'c', 'd': RIF + 'local'},
                    'c': {'t': 'c', 'v': 'C', 'd': RIF + 'local'},
                },
            ],
        },
    }
    assert sentences[2] == {
        'element': 'fact',
        'quantifier': 'none',
        'variables': [],
        'formula': {
            'k': 'atom',
            'op': {'t': 'c', 'v': 'p', 'd': RIF + 'local'},
            'a': [{'t': 'c', 'v': 'a', 'd': RIF + 'local'}],
        },
    }
    assert sentences[3] == {
        'element': 'fact',
        'quantifier': 'none',
        'variables': [],
        'formula': {
            'k': 'ext',
            'op': {'t': 'c', 'v': 'f', 'd': RIF + 'local'},
            'a': [],
        },
    }


def test_oracle_accepts_bare_roots_and_unquantified_rules() -> None:
    module = _load()
    bare = (
        '<Atom xmlns="' + RIF + '"><op><Const type="' + RIF + 'local">p</Const></op>'
        '<args><Const type="' + RIF + 'local">1</Const></args></Atom>'
    )
    imports, sentences = module.oracle(bare)
    assert imports == []
    assert sentences == [
        {
            'element': 'fact',
            'quantifier': 'none',
            'variables': [],
            'formula': {
                'k': 'atom',
                'op': {'t': 'c', 'v': 'p', 'd': RIF + 'local'},
                'a': [{'t': 'c', 'v': '1', 'd': RIF + 'local'}],
            },
        }
    ]
    rule = (
        '<Implies xmlns="' + RIF + '">'
        '<if><Atom><op><Const type="' + RIF + 'local">q</Const></op></Atom></if>'
        '<then><Atom><op><Const type="' + RIF + 'local">p</Const></op></Atom></then>'
        '</Implies>'
    )
    _, rule_sentences = module.oracle(rule)
    assert rule_sentences[0]['element'] == 'rule'
    assert rule_sentences[0]['quantifier'] == 'none'
    assert rule_sentences[0]['variables'] == []
    assert rule_sentences[0]['head']['op']['v'] == 'p'
    assert rule_sentences[0]['body']['op']['v'] == 'q'
    with pytest.raises(ValueError, match=r'<Import> needs a <location>'):
        module.oracle(
            '<Document xmlns="' + RIF + '"><directive><Import><profile>'
            '<Const type="' + RIF + 'local">p</Const></profile></Import></directive>'
            '<payload/></Document>'
        )
    assert module.oracle(
        '<Document xmlns="' + RIF + '"><payload/><payload><Group/></payload></Document>'
    ) == ([], [])


def test_quantified_sentences_and_unsupported_formula_elements() -> None:
    module = _load()
    cases = [
        (
            '<Document xmlns="' + RIF + '"><payload><Group><sentence>'
            '<Forall><declare><Var>x</Var></declare>'
            '<formula><Atom><op><Const type="' + RIF + 'local">p</Const></op>'
            '<args><Var>x</Var></args></Atom></formula>'
            '</Forall></sentence></Group></payload></Document>',
            None,
        ),
        (
            '<Forall xmlns="' + RIF + '"><declare><Var>x</Var></declare>'
            '<formula><Atom><op><Const type="' + RIF + 'local">p</Const></op>'
            '<args><Var>x</Var></args></Atom></formula></Forall>',
            None,
        ),
    ]
    for text, _ in cases:
        _, sentences = module.oracle(text)
        assert sentences[0]['quantifier'] == 'forall'
        assert sentences[0]['variables'] == ['x']
    with pytest.raises(ValueError, match='<Exists> needs a <formula> child'):
        module.oracle('<Exists xmlns="' + RIF + '"/>')
    with pytest.raises(ValueError, match='unsupported RIF formula element <Quant>'):       
        module.oracle('<Quant xmlns="' + RIF + '"/>')


def test_ps_directives_projects_prefixes_base_and_imports() -> None:
    module = _load()
    text = (
        'Document(\n'
        '  Prefix(ex <http://example.org/example#>)\n'
        '  Prefix(xs <http://www.w3.org/2001/XMLSchema#>)\n'
        '  Base(<http://example.org/dir/>)\n'
        '  Import(<http://example.org/a> <http://www.w3.org/ns/entailment/OWL-Direct>)\n'
        '  Import(<http://example.org/b>)\n'
        '  Group())\n'
    )
    assert module.ps_directives(text) == (
        [
            {'name': 'ex', 'iri': 'http://example.org/example#'},
            {'name': 'xs', 'iri': 'http://www.w3.org/2001/XMLSchema#'},
        ],
        'http://example.org/dir/',
        [
            {'location': 'http://example.org/a', 'profile': 'http://www.w3.org/ns/entailment/OWL-Direct'},
            {'location': 'http://example.org/b'},
        ],
    )
    assert module.ps_directives('Document(Group())') == ([], None, [])


def test_document_inner_balances_parentheses_quotes_and_comments() -> None:
    module = _load()
    assert (
        module.document_inner('Document(Prefix(ex <http://e/>) Group(ex:p("a)b") (* ) *) ex:q(1)))')
        == 'Prefix(ex <http://e/>) Group(ex:p("a)b") (* ) *) ex:q(1))'
    )
    assert module.document_inner('Prefix(ex <http://e/>) Group()') is None
    assert module.document_inner('Document(Group()') is None
    assert module.document_inner('Document((* open') is None
    assert module.document_inner('Document("open') is None
    assert module.document_inner('Document("esc\\"aped")') == '"esc\\"aped"'


def test_document_open_end_scans_linearly_past_comments() -> None:
    module = _load()
    assert module.document_open_end('Document(Group())') == len('Document(')
    assert module.document_open_end(
        '  (* a *) (* b *) Document\n (Group())'
    ) == len('  (* a *) (* b *) Document\n (')
    assert module.document_open_end('Prefix(ex <http://e/>) Document(Group())') is None
    assert module.document_open_end('(* never closed') is None
    assert module.document_open_end('Document') is None
    assert module.document_open_end('Document (x)') == len('Document (')
    probe = '(*' * 20000
    started = time.monotonic()
    assert module.document_open_end(probe) is None
    assert time.monotonic() - started < 1.0


def test_compose_fragment_reuses_group_premises_and_import_only_premises() -> None:
    module = _load()
    grouped = 'Document(\n Prefix(ex <http://e/#>)\n Group(\n ex:p(1)\n )\n)\n'
    assert module.compose_fragment(grouped, 'ex:q(2)') == (
        'Document(\n\n Prefix(ex <http://e/#>)\n \nGroup(\nex:q(2)\n))\n'
    )
    import_only = (
        'Document(\n'
        '    Import(<http://example.org/import> <http://www.w3.org/ns/entailment/Simple>)\n'
        ' )\n'
    )
    assert module.compose_fragment(import_only, 'ex:a # ex:D') == (
        'Document(\n\n'
        '    Import(<http://example.org/import> <http://www.w3.org/ns/entailment/Simple>)\n'
        ' \nGroup(\nex:a # ex:D\n))\n'
    )
    assert module.compose_fragment('Prefix(ex <http://e/>)', 'ex:q(1)') is None


def test_sentence_from_labels_round_trips_rules_facts_and_quantifiers() -> None:
    module = _load()
    head = {'k': 'atom', 'op': {'t': 'c', 'v': 'p', 'd': 'rif:local'}, 'a': []}
    body = {'k': 'and', 'p': []}
    formula = {'k': 'eq', 'l': {'t': 'v', 'n': 'x'}, 'r': {'t': 'c', 'v': '1', 'd': 'xs:integer'}}
    labels = {
        'rifElement': 'rule',
        'rifQuantifier': 'forall',
        'rifVariables': 'x y',
        'rifHead': module.json_text(head),
        'rifBody': module.json_text(body),
    }
    assert module.sentence_from_labels(labels) == {
        'element': 'rule',
        'quantifier': 'forall',
        'variables': ['x', 'y'],
        'head': head,
        'body': body,
    }
    fact = {
        'rifElement': 'fact',
        'rifQuantifier': 'none',
        'rifFormula': module.json_text(formula),
    }
    assert module.sentence_from_labels(fact) == {
        'element': 'fact',
        'quantifier': 'none',
        'variables': [],
        'formula': formula,
    }


def test_chunk_contract_counts_each_span_violation() -> None:
    module = _load()
    text = 'abcdef'
    good = [
        {'id': 'sentence-1', 'span': {'start': 0, 'end': 3}, 'text': 'abc'},
        {'id': 'sentence-2', 'span': {'start': 3, 'end': 6}, 'text': 'def'},
    ]
    assert module.chunk_contract(text, good) == 0
    assert module.chunk_contract(text, []) == 0
    assert module.chunk_contract(text, [{'id': 'a', 'span': {'start': 0, 'end': 2}, 'text': 'ab'}]) == 0
    cases = [
        [{'id': 'a', 'span': {'start': -1, 'end': 2}, 'text': 'ab'}],
        [{'id': 'a', 'span': {'start': 0, 'end': 7}, 'text': 'abcdefg'}],
        [{'id': 'a', 'span': {'start': 4, 'end': 2}, 'text': ''}],
        [{'id': 'a', 'span': {'start': '0', 'end': 2}, 'text': 'ab'}],
        [
            {'id': 'a', 'span': {'start': 0, 'end': 2}, 'text': 'ab'},
            {'id': 'b', 'span': {'start': 3, 'end': 5}, 'text': 'zz'},
        ],
        [
            {'id': 'a', 'span': {'start': 0, 'end': 4}, 'text': 'abcd'},
            {'id': 'b', 'span': {'start': 2, 'end': 4}, 'text': 'cd'},
        ],
        [
            {'id': 'a', 'span': {'start': 0, 'end': 2}, 'text': 'ab'},
            {'id': 'a', 'span': {'start': 2, 'end': 4}, 'text': 'cd'},
        ],
    ]
    for chunks in cases:
        assert module.chunk_contract(text, chunks) >= 1
    duplicate = cases[-1]
    assert module.chunk_contract(text, duplicate) == 1


def test_detection_of_reports_content_name_extension_and_hint_hits() -> None:
    module = _load()
    probes = {
        'noHint': [
            {'id': 'rdfxml-detector', 'formatId': 'rdfxml', 'confidence': 0.9},
            {'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.96},
        ],
        'fileName': [{'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.97}],
        'rifxmlHint': [{'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.97}],
        'formatHint': [],
    }
    assert module.detection_of(probes) == {
        'byContent': True,
        'contentConfidence': 0.96,
        'byName': True,
        'nameConfidence': 0.97,
        'byRifxmlExtension': True,
        'byFormatHint': False,
        'noHint': [
            {'id': 'rdfxml-detector', 'formatId': 'rdfxml', 'confidence': 0.9},
            {'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.96},
        ],
        'fileName': [{'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.97}],
    }
    empty = {'noHint': [], 'fileName': [], 'rifxmlHint': [], 'formatHint': []}
    assert module.detection_of(empty) == {
        'byContent': False,
        'contentConfidence': None,
        'byName': False,
        'nameConfidence': None,
        'byRifxmlExtension': False,
        'byFormatHint': False,
        'noHint': [],
        'fileName': [],
    }
    assert module.formats_of([{'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.5}]) == [
        {'id': 'rif-detector', 'formatId': 'rif', 'confidence': 0.5}
    ]


def _passing_reading() -> dict:
    return {
        'totals': dict(TOTALS),
        'presentation': [
            {
                'path': 'Approved/PositiveEntailmentTest/Example/Example-premise.rifps',
                'document': True,
                'sentencesEqual': True,
                'directivesEqual': True,
            },
            {
                'path': 'Approved/NegativeSyntaxTest/Core_NonSafeness/Core_NonSafeness-input.rifps',
                'negative': True,
                'sentencesEqual': False,
            },
            {
                'path': 'Approved/PositiveEntailmentTest/Nested/Nested-conclusion.rifps',
                'fragment': True,
                'mended': True,
                'sentencesEqual': True,
            },
            {
                'path': 'Approved/PositiveEntailmentTest/Open/Open-conclusion.rifps',
                'fragment': True,
                'directFailure': 'rif: undeclared prefix "ex"',
            },
        ],
    }


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_passing_reading()) is True

    for key, value in TOTALS.items():
        reading = _passing_reading()
        reading['totals'][key] = value + 1
        assert module.passed(reading) is False, key

    derived = {
        'xmlSentencesEqual': TOTALS['xmlDecoded'] - 1,
        'xmlItemsEqual': TOTALS['xmlDecoded'] - 1,
        'presentationMendedEqual': TOTALS['presentationMended'] - 1,
    }
    for key, value in derived.items():
        reading = _passing_reading()
        reading['totals'][key] = value
        assert module.passed(reading) is False, key

    record_mutations = {
        'sentencesEqual': False,
        'directivesEqual': False,
    }
    for key, value in record_mutations.items():
        reading = _passing_reading()
        reading['presentation'][0][key] = value
        assert module.passed(reading) is False, key

    quirk = _passing_reading()
    quirk['presentation'][0]['path'] = (
        'Approved/PositiveEntailmentTest/Builtins_Time/Builtins_Time-premise.rifps'
    )
    quirk['presentation'][0]['sentencesEqual'] = False
    assert module.passed(quirk) is True

    skipped = _passing_reading()
    skipped['presentation'][1]['directivesEqual'] = False
    assert module.passed(skipped) is True

    missing = _passing_reading()
    del missing['totals']['refusals']
    with pytest.raises(KeyError):
        module.passed(missing)


def test_render_prints_each_section_and_the_verdict() -> None:
    module = _load()
    reading = _passing_reading()
    text = module.render(reading)
    assert text.startswith(
        'fixtures 245 (xml 80, presentation 80): sha256 matches 245/245'
    )
    assert 'xml: decoded 77 (import-only 11, bare roots 33), negative refused 3, sentences equal 77/77' in text
    assert (
        'presentation: documents 47, fragments 33, decoded 54, mended 21 (equal 21), '
        'undeclared 2, negative refused 3'
    ) in text
    assert 'negative both syntaxes 3/3, upstream quirk files 2, other mismatches 0' in text
    assert 'span violations xml 0, presentation 0, directive mismatches 0' in text
    assert (
        'detection: content 127 (documents 124, fragments 3), name hint 160, .rifxml extension 160, '
        'format hint 160'
    ) in text
    assert (
        'non-rif claims 0, synthetic claims 0, positive probes 2/2 (mismatches 0), refusals 29'
    ) in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(reading)
    broken['totals']['refusals'] = 1
    assert module.render(broken).endswith('verdict: fail')


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_decodes_the_w3c_rif_core_corpus(reading: dict) -> None:
    assert reading['generatedBy'] == 'tools/rif-suite.py'
    assert reading['decoder'] == 'rif'
    assert reading['fixtures'] == {'total': 245, 'kinds': KINDS}
    assert reading['totals'] == TOTALS
    assert reading['tokens'] == TOKENS
    assert len(reading['xml']) == 80
    assert len(reading['presentation']) == 80
    assert len(reading['nonRif']) == 85
    assert [entry['name'] for entry in reading['synthetic']] == [
        'metadataXml',
        'foreignDocumentXml',
        'plainPsFragment',
        'plainText',
    ]
    assert all(entry['claimedByRif'] is False for entry in reading['synthetic'])
    assert [entry['name'] for entry in reading['positive']] == [
        'commentedPresentation',
        'bareXmlFormulaRoot',
    ]
    assert all(entry['contentConfidence'] == 0.96 for entry in reading['positive'])
    negative_xml = [entry for entry in reading['xml'] if entry.get('negative')]
    assert len(negative_xml) == 3
    assert all(entry['refusedAsExpected'] for entry in negative_xml)
    negative_ps = [entry for entry in reading['presentation'] if entry.get('negative')]
    assert len(negative_ps) == 3
    assert all(entry['refusedAsExpected'] for entry in negative_ps)
    undeclared = [
        entry['path']
        for entry in reading['presentation']
        if entry.get('directFailure') and not entry.get('mended')
    ]
    assert undeclared == [
        'Approved/NegativeEntailmentTest/RDF_Combination_SubClass/'
        'RDF_Combination_SubClass-nonconclusion.rifps',
        'Approved/PositiveEntailmentTest/RDF_Combination_SubClass_2/'
        'RDF_Combination_SubClass_2-conclusion.rifps',
    ]
    quirks = [entry for entry in reading['presentation'] if entry.get('upstreamQuirk')]
    assert sorted(entry['path'] for entry in quirks) == [
        'Approved/PositiveEntailmentTest/Builtins_String/Builtins_String-premise.rifps',
        'Approved/PositiveEntailmentTest/Builtins_Time/Builtins_Time-premise.rifps',
    ]
    assert len(reading['invariants']) == 9
    assert len(reading['knownLimits']) == 6


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['generatedBy'] == 'tools/rif-suite.py'
    assert evidence['decoder'] == 'rif'
    assert evidence['source']['name'] == 'W3C RIF Working Group Test Cases (Core v1.22)'
    assert evidence['source']['specification'] == (
        'RIF Core Dialect (W3C Recommendation 2013-02-05)'
    )
    assert evidence['source']['license'] == 'W3C Document License'
    assert evidence['source']['version'] == '1.22'
    assert evidence['fixtures'] == {'total': 245, 'kinds': KINDS}
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['xml']) == 80
    assert len(evidence['presentation']) == 80
    assert len(evidence['nonRif']) == 85
    assert len(evidence['invariants']) == 9
    assert len(evidence['knownLimits']) == 6
