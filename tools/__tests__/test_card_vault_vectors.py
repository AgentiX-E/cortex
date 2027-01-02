"""Tests for tools/card-vault-vectors.mjs and the published card-vault contract.

## What this file protects

`docs/CARD-VAULT-CONTRACT.md` is the page an integrator reads before building a browser-side card
vault on the published packages, and `docs/card-vault-vectors.json` is its executable half: the
exact inputs and expected observations for admission, refusal, edit, forget and ontology
compilation. Two failures would make both silently useless:

  * a vector that no longer matches the build, which the tool must report by vector name and step
    rather than as a green run that checked nothing;
  * a gap in the file -- an unknown op, a missing expectation, or a whole category dropped -- which
    would make the published contract smaller while the runner still printed ok.

Every test below mutates a copy of the real vectors or the real page and asserts that the failure
is named. The positive control is the real run.
"""

from __future__ import annotations

import copy
import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'card-vault-vectors.mjs'
MANUAL_TOOL = REPO / 'tools' / 'manual-examples.mjs'
PAGE = REPO / 'docs' / 'CARD-VAULT-CONTRACT.md'
VECTORS = REPO / 'docs' / 'card-vault-vectors.json'
REQUIRED = ['admission', 'refusal', 'edit', 'forget', 'ontology']


def run(*args: str, timeout: int = 180) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ['node', str(TOOL), *args],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def load() -> dict:
    return json.loads(VECTORS.read_text(encoding='utf8'))


def written(tmp_path: Path, document: dict) -> Path:
    target = tmp_path / 'vectors.json'
    target.write_text(json.dumps(document), encoding='utf8')
    return target


def test_the_real_vectors_pass_and_cover_every_required_category() -> None:
    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'card-vault vectors ok -- 12 vector(s), 5 required categories, 0 failed' in result.stdout
    document = load()
    assert document['contract'] == 'docs/CARD-VAULT-CONTRACT.md'
    assert document['revision'] == 1
    names = [vector['name'] for vector in document['vectors']]
    assert len(names) == len(set(names)) == 12
    categories = {vector['category'] for vector in document['vectors']}
    assert set(REQUIRED) <= categories
    for vector in document['vectors']:
        assert vector['steps'], f'{vector["name"]} has no steps'


def test_a_wrong_expectation_fails_and_names_the_vector_step_and_path(tmp_path: Path) -> None:
    document = load()
    first = document['vectors'][0]
    assert first['name'] == 'admission-deferred-opens-a-proposed-card'
    first['steps'][1]['expect']['card']['state'] = 'accepted'
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'admission-deferred-opens-a-proposed-card step 1 (open)' in result.stderr
    assert '$.card.state: expected "accepted", got "proposed"' in result.stderr
    assert 'card-vault vectors FAILED (1 problem(s), 11 passed)' in result.stderr


def test_an_error_expectation_may_name_a_message_substring(tmp_path: Path) -> None:
    document = load()
    # The dismiss vector's accept step expects a TriageError whose message names the dismissal.
    vector = next(v for v in document['vectors'] if v['name'] == 'dismiss-is-terminal-and-idempotent')
    accept_step = next(step for step in vector['steps'] if step['op'] == 'accept')
    accept_step['expect']['error']['messageIncludes'] = 'a sentence the message never carries'
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'dismiss-is-terminal-and-idempotent step 4 (accept)' in result.stderr
    assert 'messageIncludes: expected message to include' in result.stderr


def test_an_unknown_op_is_refused(tmp_path: Path) -> None:
    document = load()
    document['vectors'][0]['steps'].append(
        {'op': 'teleport', 'args': {}, 'expect': {'ok': True}}
    )
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'unknown op "teleport"' in result.stderr
    assert 'card-vault vectors FAILED' in result.stderr


def test_a_dropped_category_is_refused(tmp_path: Path) -> None:
    document = load()
    document['vectors'] = [v for v in document['vectors'] if v['category'] != 'forget']
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'required category forget is not covered' in result.stderr


def test_a_missing_expectation_or_an_empty_vector_is_refused(tmp_path: Path) -> None:
    document = load()
    del document['vectors'][0]['steps'][0]['expect']
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'missing expect object' in result.stderr

    document = load()
    document['vectors'][0]['steps'] = []
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'no steps' in result.stderr


def test_a_duplicate_vector_name_is_refused(tmp_path: Path) -> None:
    document = load()
    document['vectors'].append(copy.deepcopy(document['vectors'][0]))
    result = run('--vectors', str(written(tmp_path, document)))
    assert result.returncode == 1
    assert 'duplicate name' in result.stderr


def test_an_unreadable_file_is_a_failure_not_a_pass(tmp_path: Path) -> None:
    result = run('--vectors', str(tmp_path / 'missing.json'))
    assert result.returncode == 1
    assert 'card-vault vectors FAILED: cannot read' in result.stderr


def test_the_contract_page_covers_every_requested_area() -> None:
    text = PAGE.read_text(encoding='utf8')
    assert 'docs/card-vault-vectors.json' in text or 'card-vault-vectors.json' in text
    required = {
        'package surface': 'The exports map of each package is closed.',
        'card lifecycle': '### 3.1 Normative transition table',
        'proposed-only operations': 'Which operations are legal only from `proposed`',
        'credential withholding': 'retention: \'never\'',
        'refused edit': 'never stored anywhere',
        'erasure': 'ERASURE_TOKEN',
        'tombstone': 'tombstone',
        'ontology shape': '### 7.1 Input shape',
        'ontology validation': 'checkDl',
        'ontology document argument': 'Passing the',
        'event history': '## 8. Time travel',
        'event digest': 'Digest recipe',
        'federated routing': 'queryAcross',
        'custom backend': 'Custom backend contract',
        'compare-and-set': 'no compare-and-set',
        'retention boundary': '## 10. Retention boundary',
        'failure table': '## 11. Failure and refusal reference',
        'conformance vectors': '## 12. Conformance vectors',
        'versioning': '## 13. Versioning and compatibility',
    }
    missing = [name for name, needle in required.items() if needle.lower() not in text.lower()]
    assert not missing, f'the contract page is missing: {missing}'
    for name in ('erase-permanently', 'queryAcross', 'scopeOf', 'decayAt', 'compileOntology', 'toJSONLD'):
        assert name in text, f'the contract page never names {name}'
    # Every vector module name is published; the page links the file that holds them.
    assert 'node tools/card-vault-vectors.mjs' in text


def test_the_page_has_executable_examples_for_the_three_contract_claims() -> None:
    text = PAGE.read_text(encoding='utf8')
    fences = text.split('```ts')[1:]
    assert len(fences) >= 8, f'the page has {len(fences)} ts fence(s)'
    bodies = [fence.split('```', 1)[0] for fence in fences]
    assert any('writer.admit(' in body for body in bodies)
    assert any('queue.forget(' in body for body in bodies)
    assert any('compileOntology(' in body for body in bodies)


def test_the_contract_page_is_in_the_compiled_default_set() -> None:
    tool = MANUAL_TOOL.read_text(encoding='utf8')
    assert 'docs/CARD-VAULT-CONTRACT.md' in tool
    result = subprocess.run(
        ['node', str(MANUAL_TOOL)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'manual:check ok -- 12 page(s)' in result.stdout
    # 78 before the ontology subpath recipe in the manual and its README example, 80 after;
    # 81 with the asset-directory recipe in section 6.14.3; 85 with the four opt-in layer recipes
    # (session summaries, L3 trace, model summariser and the L2 scene navigation); 86 with the
    # cortex-ingestion README example, which is also the tenth page the compiler walks (round 169);
    # 87 with the cortex-ingestion assembly example added in round 170; 88 with the grounding and
    # gate-1 declaration example added in round 171; 89 with the gate-2 consistency and gate-3
    # closure example added in round 172; 90 with the gate-4 shape check and gate-5 answer plan
    # example added in round 173; 91 with the gate-6 certificate example added in round 174;
    # 95 with the cortex-playground README examples (the eleventh page, round 175), the html visibleText
    # example in the cortex-ingestion README (round 176) and the uploadComponent example (round 177);
    # 97 with the xml/eml example in the cortex-ingestion README and the durable queue / Node server
    # example in the cortex-playground README (round 178); 99 with the docx example in the
    # cortex-ingestion README and the memory card / dual-store sync example in the
    # cortex-playground README (round 179); 103 with the pdf example in the cortex-ingestion README
    # and the ontology reasoning example in the cortex-playground README (round 181); 105 with the
    # parquet example in the cortex-ingestion README and the browser card vault example in the
    # cortex-playground README (round 182); 107 with the sql example in the cortex-ingestion README
    # and the locked card vault example in the cortex-playground README (round 183); 110 with the
    # cortex-export README example (the twelfth page), the turtle example in the cortex-ingestion
    # README and the capability export example in the cortex-playground README (round 184);
    # 111 with the SKOS vocabulary and SHACL shapes inspection example in the cortex-playground
    # README (round 194); 112 with the merge-preview and browser sync client examples added to the
    # same README (round 225); 114 with the telemetry/context-augmenter example added to §6.1.5 of
    # the manual in round 227; 115 with the SHACL-JS runtime / JsPort binding example added to the
    # cortex-playground README in round 262.
    assert '115 example(s) compiled' in result.stdout
