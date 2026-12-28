"""The SWRL read-back suite and the helpers that compute it.

`tools/swrl-suite.py` decodes the W3C SWRL submission examples and the authored cases in all
three concrete syntaxes with the built `cortex-io` registry, compares the projection labels
against independent XML/RDF oracles, checks the safeness and refusal cases, the chunk contract
and the detection matrix over every fixture plus non-SWRL probes. The helper tests run
everywhere; the live reading is skipped by name when the built packages are unavailable, while
the committed reading in `cortex-docs/evidence/swrl.json` is always asserted.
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
SCRIPT = REPO / 'tools' / 'swrl-suite.py'
FIXTURES = REPO / 'tools' / 'fixtures' / 'swrl'

DOCS_ROOTS = (REPO / 'cortex-docs', REPO.parent / 'cortex-docs')
DOCS = next((root for root in DOCS_ROOTS if root.is_dir()), DOCS_ROOTS[-1])
COMMITTED = DOCS / 'evidence' / 'swrl.json'

SWRL = 'http://www.w3.org/2003/11/swrl#'
SWRLX = 'http://www.w3.org/2003/11/swrlx'
RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
XSD = 'http://www.w3.org/2001/XMLSchema#'

NS = (
    f'xmlns:swrlx="{SWRLX}" xmlns:ruleml="http://www.ruleml.org/0.91/xsd" '
    'xmlns:owlx="http://www.w3.org/2003/05/owl-xml"'
)

TOTALS = {
    'fixtures': 32,
    'w3c': 9,
    'cases': 20,
    'probes': 3,
    'sha256Matches': 32,
    'decodedFiles': 21,
    'receivedRules': 25,
    'refusals': 12,
    'documentFailures': 2,
    'oracleChecks': 21,
    'oracleEqual': 21,
    'oracleMismatches': 0,
    'syntaxGroupChecks': 3,
    'syntaxGroupEqual': 3,
    'presentationChecks': 1,
    'presentationEqual': 1,
    'namedChecks': 9,
    'namedEqual': 9,
    'upstreamLimitFiles': 3,
    'upstreamLimitMismatches': 0,
    'spanViolations': 0,
    'idViolations': 0,
    'orderViolations': 0,
    'labelViolations': 0,
    'nameHintDetected': 31,
    'contentDetected': 31,
    'noHintClaimedBySwrl': 31,
    'winnerSwrl': 31,
    'winnerMismatches': 0,
    'nonSwrlClaims': 0,
    'probeCount': 80,
    'positiveProbeDetected': 2,
    'positiveProbeMismatches': 0,
}

TOKENS = {
    'rules': 25,
    'classAtoms': 23,
    'rangeAtoms': 1,
    'objectAtoms': 45,
    'dataAtoms': 15,
    'sameAtoms': 3,
    'differentAtoms': 3,
    'builtinAtoms': 4,
    'variables': 151,
    'individuals': 3,
    'literals': 10,
}

UPSTREAM = {
    'w3c/example5.1-4.swrlx': 'unsupported class description <ObjectRestriction>',
    'w3c/example5.1-5.swrlx': 'unsafe variable ?inches',
    'w3c/example6.1-3.owl': 'unsupported class description in a swrl:ClassAtom',
}


def _load():
    spec = importlib.util.spec_from_file_location('tool_swrl_suite', SCRIPT)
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


def _xml(body: str, head: str | None = None) -> str:
    if head is None:
        head = (
            '<swrlx:classAtom><owlx:Class owlx:name="urn:D"/>'
            '<ruleml:var>x</ruleml:var></swrlx:classAtom>'
        )
    return (
        f'<swrlx:Ontology {NS}><ruleml:imp><ruleml:_body>{body}</ruleml:_body>'
        f'<ruleml:_head>{head}</ruleml:_head></ruleml:imp></swrlx:Ontology>'
    )


def test_fixture_manifest_matches_files() -> None:
    manifest = json.loads((FIXTURES / 'manifest.json').read_text(encoding='utf-8'))
    files = manifest['files']
    assert len(files) == 32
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
    assert len([p for p in listed if p.startswith('w3c/')]) == 9
    assert len([p for p in listed if p.startswith('cases/')]) == 20
    assert len([p for p in listed if p.startswith('probes/')]) == 3
    assert isinstance(manifest['source'], str) and 'SWRL' in manifest['source']
    assert len(manifest['official']) == 9


def test_local_and_attr_helpers() -> None:
    module = _load()
    assert module.local('{http://www.w3.org/2003/11/swrlb#}add') == 'add'
    assert module.local('ClassAtom') == 'ClassAtom'
    assert module.local('var') == 'var'

    elem = module.ET.fromstring(
        f'<Class xmlns:owlx="urn:owl" foo="1" owlx:name="urn:C"><!-- note -->x<child/>y</Class>'
    )
    assert module.attr(elem, 'name') == 'urn:C'
    assert module.attr(elem, 'foo') == '1'
    assert module.attr(elem, 'missing') is None
    assert module.text_of(elem) == 'xy'
    assert len(module.children(elem)) == 1


def test_xml_value_helpers() -> None:
    module = _load()
    var = module.ET.fromstring('<var> x </var>')
    assert module.xml_var(var) == {'t': 'v', 'n': 'x'}
    with pytest.raises(module.OracleReject, match='needs a variable name'):
        module.xml_var(module.ET.fromstring('<var> </var>'))

    individual = module.ET.fromstring('<Individual name="urn:a"/>')
    assert module.xml_iobject(individual) == {'t': 'i', 'v': 'urn:a'}
    with pytest.raises(module.OracleReject, match='needs a name attribute'):
        module.xml_iobject(module.ET.fromstring('<Individual/>'))
    with pytest.raises(module.OracleReject, match='unsupported SWRL i-object'):
        module.xml_iobject(module.ET.fromstring('<other/>'))

    assert module.xml_datavalue(
        module.ET.fromstring('<DataValue datatype="urn:int">4</DataValue>')
    ) == {'t': 'd', 'v': '4', 'd': 'urn:int'}
    assert module.xml_datavalue(
        module.ET.fromstring('<DataValue lang="en">hi</DataValue>')
    ) == {'t': 'd', 'v': 'hi', 'd': f'{RDF}langString', 'l': 'en'}
    assert module.xml_datavalue(module.ET.fromstring('<DataValue>plain</DataValue>')) == {
        't': 'd',
        'v': 'plain',
        'd': f'{XSD}string',
    }
    with pytest.raises(module.OracleReject, match='cannot carry both'):
        module.xml_datavalue(
            module.ET.fromstring('<DataValue datatype="urn:int" lang="en">4</DataValue>')
        )

    assert module.xml_dobject(module.ET.fromstring('<var>x</var>')) == {'t': 'v', 'n': 'x'}
    with pytest.raises(module.OracleReject, match='unsupported SWRL data object'):
        module.xml_dobject(module.ET.fromstring('<other/>'))

    with pytest.raises(module.OracleReject, match='needs two arguments'):
        module.xml_pair(module.ET.fromstring('<atom><one/></atom>'), 'atom')


def test_xml_atom_helpers() -> None:
    module = _load()
    atom = module.xml_atom(
        module.ET.fromstring(
            f'<classAtom xmlns:owlx="urn:owl"><Class name="urn:C"/><var>x</var></classAtom>'
        )
    )
    assert atom == {
        'a': 'class',
        'c': 'urn:C',
        'x': {'t': 'v', 'n': 'x'},
    }
    with pytest.raises(module.OracleReject, match='unsupported class description'):
        module.xml_atom(
            module.ET.fromstring('<classAtom><Restriction/><var>x</var></classAtom>')
        )
    with pytest.raises(module.OracleReject, match='needs a name attribute'):
        module.xml_atom(module.ET.fromstring('<classAtom><Class/><var>x</var></classAtom>'))

    data = module.xml_atom(
        module.ET.fromstring(
            '<datavaluedPropertyAtom property="urn:p"><var>x</var>'
            '<DataValue datatype="urn:int">1</DataValue></datavaluedPropertyAtom>'
        )
    )
    assert data == {
        'a': 'data',
        'p': 'urn:p',
        'x': {'t': 'v', 'n': 'x'},
        'y': {'t': 'd', 'v': '1', 'd': 'urn:int'},
    }
    object_atom = module.xml_atom(
        module.ET.fromstring(
            '<individualPropertyAtom property="urn:p"><var>x</var>'
            '<Individual name="urn:a"/></individualPropertyAtom>'
        )
    )
    assert object_atom['a'] == 'object'
    assert object_atom['y'] == {'t': 'i', 'v': 'urn:a'}
    with pytest.raises(module.OracleReject, match='needs a property attribute'):
        module.xml_atom(
            module.ET.fromstring(
                '<individualPropertyAtom><var>x</var><var>y</var></individualPropertyAtom>'
            )
        )

    same = module.xml_atom(
        module.ET.fromstring(
            '<sameIndividualAtom><var>x</var><Individual name="urn:a"/></sameIndividualAtom>'
        )
    )
    assert same == {'a': 'same', 'args': [{'t': 'v', 'n': 'x'}, {'t': 'i', 'v': 'urn:a'}]}
    with pytest.raises(module.OracleReject, match='at least two arguments'):
        module.xml_atom(
            module.ET.fromstring('<differentIndividualsAtom><var>x</var></differentIndividualsAtom>')
        )

    builtin = module.xml_atom(
        module.ET.fromstring(
            '<builtinAtom builtin="urn:b"><var>x</var><DataValue>1</DataValue></builtinAtom>'
        )
    )
    assert builtin['a'] == 'builtin'
    assert builtin['args'][1]['d'] == f'{XSD}string'
    with pytest.raises(module.OracleReject, match='needs a builtin attribute'):
        module.xml_atom(module.ET.fromstring('<builtinAtom><var>x</var></builtinAtom>'))
    with pytest.raises(module.OracleReject, match='at least one argument'):
        module.xml_atom(module.ET.fromstring('<builtinAtom builtin="urn:b"/>'))
    with pytest.raises(module.OracleReject, match='unsupported SWRL atom'):
        module.xml_atom(module.ET.fromstring('<unknownAtom/>'))


def test_atom_variables_and_finalize() -> None:
    module = _load()
    class_atom = {'a': 'class', 'c': 'urn:C', 'x': {'t': 'v', 'n': 'x'}}
    assert module.atom_variables(class_atom) == ['x']
    assert module.atom_variables({'a': 'range', 'c': 'urn:D', 'x': {'t': 'd', 'v': '1', 'd': 'urn:int'}}) == []
    assert module.atom_variables({'a': 'object', 'p': 'urn:p', 'x': {'t': 'v', 'n': 'x'}, 'y': {'t': 'v', 'n': 'y'}}) == ['x', 'y']
    assert module.atom_variables({'a': 'same', 'args': [{'t': 'v', 'n': 'x'}, {'t': 'i', 'v': 'urn:a'}]}) == ['x']
    assert module.atom_variables({'a': 'builtin', 'b': 'urn:b', 'args': [{'t': 'v', 'n': 'n'}]}) == ['n']

    ok = {'a': 'class', 'c': 'urn:D', 'x': {'t': 'v', 'n': 'x'}}
    raw = [
        {'body': [class_atom], 'head': [ok]},
        {'body': [class_atom], 'head': []},
        {'body': [class_atom], 'head': [{'a': 'class', 'c': 'urn:D', 'x': {'t': 'v', 'n': 'y'}}]},
        {'body': [], 'head': [ok]},
    ]
    rules, failures = module.finalize(raw, ['initial'])
    assert rules == [{'body': [class_atom], 'head': [ok], 'variables': ['x']}]
    assert failures == [
        'initial',
        'unsafe rule: no head atom',
        'unsafe variable ?y',
        'unsafe variable ?x',
    ]


def test_oracle_xml_projects_and_continues_after_refusals() -> None:
    module = _load()
    bad_rule = (
        '<ruleml:imp><ruleml:_body><swrlx:weirdAtom/></ruleml:_body>'
        f'<ruleml:_head><swrlx:classAtom><owlx:Class owlx:name="urn:D"/>'
        '<ruleml:var>x</ruleml:var></swrlx:classAtom></ruleml:_head></ruleml:imp>'
    )
    good_rule = (
        '<ruleml:imp><ruleml:_body><swrlx:classAtom><owlx:Class owlx:name="urn:C"/>'
        '<ruleml:var>x</ruleml:var></swrlx:classAtom></ruleml:_body>'
        '<ruleml:_head><swrlx:classAtom><owlx:Class owlx:name="urn:D"/>'
        '<ruleml:var>x</ruleml:var></swrlx:classAtom></ruleml:_head></ruleml:imp>'
    )
    text = f'<swrlx:Ontology {NS}>{bad_rule}{good_rule}</swrlx:Ontology>'
    projected = module.oracle_xml(text)
    assert projected['rules'] == [
        {
            'head': [{'a': 'class', 'c': 'urn:D', 'x': {'t': 'v', 'n': 'x'}}],
            'body': [{'a': 'class', 'c': 'urn:C', 'x': {'t': 'v', 'n': 'x'}}],
            'variables': ['x'],
        }
    ]
    assert projected['failures'] == ['unsupported SWRL atom <weirdAtom>']

    wrong_root = module.oracle_xml(f'<Ontology xmlns:swrlx="{SWRLX}"/>'.replace('Ontology', 'foo'))
    assert wrong_root == {'failure': 'root element is <foo>, not <Ontology>'}

    missing_body = module.oracle_xml(
        f'<swrlx:Ontology {NS}><ruleml:imp><ruleml:_head/></ruleml:imp></swrlx:Ontology>'
    )
    assert missing_body['failures'] == ['<imp> needs a <_body> child']

    unsafe = module.oracle_xml(
        _xml(
            '',
            '<swrlx:classAtom><owlx:Class owlx:name="urn:E"/>'
            '<ruleml:var>y</ruleml:var></swrlx:classAtom>',
        )
    )
    assert unsafe['rules'] == []
    assert unsafe['failures'] == ['unsafe variable ?y']


def test_rdf_projection_projects_and_refuses() -> None:
    module = _load()
    text = f'''<rdf:RDF xmlns:rdf="{RDF}" xmlns:swrl="{SWRL}">
  <swrl:Variable rdf:ID="x"/>
  <swrl:Imp>
    <swrl:body>
      <swrl:ClassAtom>
        <swrl:classPredicate rdf:resource="#Person"/>
        <swrl:argument1 rdf:resource="#x"/>
      </swrl:ClassAtom>
      <swrl:IndividualPropertyAtom>
        <swrl:propertyPredicate rdf:resource="#parentOf"/>
        <swrl:argument1 rdf:resource="#x"/>
        <swrl:argument2 rdf:resource="#bob"/>
      </swrl:IndividualPropertyAtom>
      <swrl:SameIndividualAtom>
        <swrl:argument1 rdf:resource="#x"/>
        <swrl:argument2 rdf:resource="#bob"/>
      </swrl:SameIndividualAtom>
    </swrl:body>
    <swrl:head>
      <swrl:ClassAtom>
        <swrl:classPredicate rdf:resource="#Adult"/>
        <swrl:argument1 rdf:resource="#x"/>
      </swrl:ClassAtom>
    </swrl:head>
  </swrl:Imp>
</rdf:RDF>'''
    projected = module.rdf_projection(text, 'http://example.org/base')
    assert projected['failures'] == []
    (rule,) = projected['rules']
    assert rule['variables'] == ['x']
    assert rule['body'][0] == {
        'a': 'class',
        'c': '#Person',
        'x': {'t': 'v', 'n': 'x'},
    }
    assert rule['body'][1] == {
        'a': 'object',
        'p': '#parentOf',
        'x': {'t': 'v', 'n': 'x'},
        'y': {'t': 'i', 'v': 'http://example.org/base#bob'},
    }
    assert rule['body'][2] == {
        'a': 'same',
        'args': [{'t': 'v', 'n': 'x'}, {'t': 'i', 'v': 'http://example.org/base#bob'}],
    }

    bad = f'''<rdf:RDF xmlns:rdf="{RDF}" xmlns:swrl="{SWRL}">
  <swrl:Imp>
    <swrl:body><swrl:ClassAtom><swrl:argument1 rdf:resource="urn:a"/></swrl:ClassAtom></swrl:body>
    <swrl:head/>
  </swrl:Imp>
  <swrl:Imp>
    <swrl:body>
      <swrl:ClassAtom>
        <swrl:classPredicate><owl:Class xmlns:owl="http://www.w3.org/2002/07/owl"/></swrl:classPredicate>
        <swrl:argument1 rdf:resource="urn:a"/>
      </swrl:ClassAtom>
    </swrl:body>
    <swrl:head/>
  </swrl:Imp>
  <swrl:Imp>
    <swrl:body><swrl:unknownAtom/></swrl:body>
    <swrl:head/>
  </swrl:Imp>
</rdf:RDF>'''
    failures = module.rdf_projection(bad, 'http://example.org/base')['failures']
    assert any('needs a classPredicate property' in item for item in failures)
    assert any('unsupported class description' in item for item in failures)
    assert any('unsupported SWRL atom' in item for item in failures)


def test_rule_from_labels_and_chunk_violations() -> None:
    module = _load()
    labels = {
        'swrlHead': json.dumps([{'a': 'class'}]),
        'swrlBody': json.dumps([{'a': 'class'}]),
        'swrlVariables': 'x n',
    }
    assert module.rule_from_labels(labels) == {
        'head': [{'a': 'class'}],
        'body': [{'a': 'class'}],
        'variables': ['x', 'n'],
    }
    assert module.rule_from_labels({}) == {'head': [], 'body': [], 'variables': []}

    text = 'abcdef'
    good = [
        {'id': 'one', 'span': {'start': 0, 'end': 2}, 'text': 'ab', 'labels': {'swrlHead': '[]', 'swrlBody': '[]'}},
        {'id': 'two', 'span': {'start': 3, 'end': 5}, 'text': 'de', 'labels': {'swrlHead': '[]', 'swrlBody': '[]'}},
    ]
    assert module.chunk_violations(text, good) == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}

    bad = [
        {'id': 'one', 'span': {'start': 0, 'end': 2}, 'text': 'zz', 'labels': {'swrlHead': '{'}},
        {'id': 'one', 'span': {'start': -1, 'end': 1}, 'text': 'x', 'labels': {}},
        {'id': 'three', 'span': {'start': 2, 'end': 99}, 'text': 'cd', 'labels': {'swrlBody': 'not json'}},
    ]
    violations = module.chunk_violations(text, bad)
    assert violations['span'] == 3
    assert violations['ids'] == 1
    assert violations['order'] == 1
    assert violations['labels'] == 2


def test_passed_requires_every_claim() -> None:
    module = _load()
    assert module.passed(_reading()) is True
    for key, value in TOTALS.items():
        if key in ('probeCount', 'noHintClaimedBySwrl'):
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
        'fixtures 32 (w3c 9, cases 20, probes 3): sha256 matches 32/32'
    )
    assert 'decoded files 21, rules 25, refusals 12, document failures 2' in text
    assert (
        'oracle equal 21/21, syntax groups 3/3, presentation expected 1/1, named rules 9/9, '
        'upstream limits 3 (mismatches 0)'
    ) in text
    assert 'span violations 0, id 0, order 0, labels 0' in text
    assert (
        'detection: name hint 31, content 31, swrl wins 31 (mismatches 0), non-swrl claims 0 of 80, '
        'positive probes 2/2 (mismatches 0)'
    ) in text
    assert 'atoms: class 23, range 1, object 45, data 15, same 3, different 3, builtin 4' in text
    assert 'terms: variables 151, individuals 3, literals 10' in text
    assert text.endswith('verdict: pass')
    broken = copy.deepcopy(_reading())
    broken['totals']['refusals'] = 0
    assert module.render(broken).endswith('verdict: fail')


def test_non_swrl_samples_are_borrowed_from_other_suites() -> None:
    module = _load()
    samples = module.non_swrl_samples()
    assert len(samples) == 80
    assert all(0 < len(data) <= 60000 for _, data in samples)
    prefixes = {name.split('/', 1)[0] for name, _ in samples}
    assert prefixes <= {'rif', 'skos', 'r2rml', 'obo-graphs', 'okf'}
    assert 'swrl' not in prefixes


@pytest.fixture(scope='module')
def reading():
    if not (REPO / 'packages' / 'cortex-io' / 'dist' / 'index.js').is_file():
        pytest.skip('built cortex-io is not available')
    return _load().build_reading()


def test_live_reading_matches_the_committed_claims(reading: dict) -> None:
    assert reading['totals'] == TOTALS
    assert reading['tokens'] == TOKENS
    records = reading['records']
    assert len(records) == 32
    assert [record['path'] for record in records if record.get('oracleMismatch')] == []
    assert all(
        record['violations'] == {'span': 0, 'ids': 0, 'order': 0, 'labels': 0}
        for record in records
    )
    upstream = reading['upstreamLimits']
    assert upstream == UPSTREAM
    for path, expected in UPSTREAM.items():
        record = next(entry for entry in records if entry['path'] == path)
        assert any(expected in detail for detail in record['refusals']), path
    plain = next(entry for entry in records if entry['path'] == 'probes/plain.txt')
    assert plain['detected'] is False
    assert plain['chunks'] == 0
    assert len(reading['nonSwrlSample']) == 80
    assert len(reading['knownLimits']) == 5
    assert 'no conformance test suite' in reading['knownLimits'][0]


def test_committed_evidence_records_the_reading() -> None:
    if not COMMITTED.is_file():
        pytest.skip(f'{COMMITTED} is not in this checkout')
    evidence = json.loads(COMMITTED.read_text(encoding='utf-8'))
    assert evidence['totals'] == TOTALS
    assert evidence['tokens'] == TOKENS
    assert len(evidence['records']) == 32
    assert evidence['upstreamLimits'] == UPSTREAM
    assert len(evidence['nonSwrlSample']) == 80
    assert len(evidence['knownLimits']) == 5
