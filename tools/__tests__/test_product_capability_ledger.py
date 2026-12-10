"""The product capability ledger's contract, proved by mutation on a throwaway tree.

Every failure this tool can report is a claim about a state of the code, so every
test here builds the state, runs the tool, and asserts the failure names it. A gate
whose failures cannot be reproduced on demand is a gate nobody trusts after the
first red.

The tree is a fixture rather than the checkout, for the reason `EXPORT_CENSUS_ROOT`
documents: injecting a defect into the tree the suite is asserting about makes the
suite a writer of its own subject.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

TOOL = Path(__file__).resolve().parents[1] / 'product-capability-ledger.mjs'

# The smallest tree that exercises every state: a product package whose entry is
# `memory.ts`, the harness, and a tool.
BASE_FILES = {
    'packages/cortex-memory/src/memory.ts': (
        "import { decideWrite } from './admission.js';\n"
        'export class CortexMemory { run() { return decideWrite(); } }\n'
    ),
    'packages/cortex-memory/src/admission.ts': 'export function decideWrite() { return 1; }\n',
    'packages/cortex-memory/src/disclosure/session.ts': (
        'export class DisclosureSession { }\n'
        'export function usedOnlyBySession() { return 1; }\n'
    ),
    'packages/cortex-memory/src/dead.ts': 'export function neverCalled() { return 1; }\n',
    'packages/cortex-eval/src/bench.ts': (
        "import { decideWrite } from '@agentix-e/cortex-memory';\n"
        'export const scored = decideWrite();\n'
    ),
    'tools/demo.mjs': "import '../packages/cortex-memory/dist/memory.js';\n",
}


def row(**overrides: object) -> dict:
    """One declaration row, with the fields the ledger requires."""
    base = {
        'id': 1,
        'capability': 'write value gate',
        'expect': 'product',
        'symbol': 'decideWrite',
        'site': 'packages/cortex-memory/src/admission.ts',
        'd3': 'declared: reads the product state',
    }
    base.update(overrides)
    return base


def declarations(*rows: dict, boundary: list[dict] | None = None) -> dict:
    return {'capabilities': list(rows), 'boundary': boundary or []}


def build(root: Path, files: dict[str, str], decl: dict) -> Path:
    """Write the fixture tree and its declarations, and return the tree root."""
    for path, text in files.items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding='utf-8')
    (root / 'tools').mkdir(parents=True, exist_ok=True)
    (root / 'tools/product-capability-declarations.json').write_text(
        json.dumps(decl, indent=2), encoding='utf-8'
    )
    return root


def run(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    env['CAPABILITY_LEDGER_ROOT'] = str(root)
    # The tool spawns the census, which reads its own root from the environment.
    env.pop('EXPORT_CENSUS_ROOT', None)
    return subprocess.run(
        ['node', str(TOOL), *args],
        capture_output=True,
        text=True,
        env=env,
        cwd=str(root),
        check=False,
    )


def ledger(root: Path, files: dict[str, str], decl: dict, *args: str):
    """Build the tree, regenerate the document, then run the requested command.

    The document is written first because `--check` compares it: a tree with no
    ledger on disk fails for a reason that has nothing to do with what these tests
    are asking about. The one test that cares about the missing document builds its
    own tree.
    """
    run(build(root, files, decl), '--write')
    return run(root, *args)


def test_a_product_row_with_a_caller_passes(tmp_path: Path) -> None:
    result = ledger(tmp_path, BASE_FILES, declarations(row()), '--check')
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'the record and the code agree' in result.stdout


def test_a_product_row_whose_caller_disappears_fails_and_says_blocked(tmp_path: Path) -> None:
    """Mutation 1. The claim is `product`; the code has no reference from the entry.

    This is the direction that matters most: a published capability just became
    unreachable, and the ledger has to notice without anybody editing a row.
    """
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/memory.ts'] = 'export class CortexMemory { }\n'
    result = ledger(tmp_path, files, declarations(row()), '--check')
    assert result.returncode == 1
    assert 'row 1' in result.stderr
    assert 'derived blocked' in result.stderr
    assert 'wire a product caller' in result.stderr


def test_a_row_behind_a_gate_passes_only_while_the_gate_exists(tmp_path: Path) -> None:
    gated = (
        "import { decideWrite } from './admission.js';\n"
        'export class CortexMemory {\n'
        "  run() { if (this.options.reviewPass === 'tally') return decideWrite(); }\n"
        '}\n'
    )
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/memory.ts'] = gated
    decl = declarations(row(gate="this.options.reviewPass === 'tally'"))
    ok = ledger(tmp_path / 'green', files, decl, '--check')
    assert ok.returncode == 0, ok.stdout + ok.stderr

    stripped = dict(files)
    stripped['packages/cortex-memory/src/memory.ts'] = gated.replace(
        "if (this.options.reviewPass === 'tally') ", ''
    )
    red = ledger(tmp_path / 'red', stripped, decl, '--check')
    assert red.returncode == 1
    assert 'gate not found in product source' in red.stderr


def test_a_declaring_file_that_imports_the_instrument_fails_with_the_specifier(
    tmp_path: Path,
) -> None:
    """D2 is a claim that can fail the build, not a column of ticks.

    A product capability whose declaring file imports the harness is reachable by a
    customer only if the harness is installed. The message names the specifier,
    because "isolation failed" is not something a reader can act on.
    """
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/admission.ts'] = (
        "import { judged } from '@agentix-e/cortex-eval';\n"
        'export function decideWrite() { return judged; }\n'
    )
    result = ledger(tmp_path, files, declarations(row()), '--check')
    assert result.returncode == 1
    assert 'reaches the instrument' in result.stderr
    assert '@agentix-e/cortex-eval' in result.stderr

    # The state stays `product` -- the product calls it -- so the failure is
    # attributed to the isolation fact rather than to reachability. One finding,
    # one cause.
    document = (tmp_path / 'docs/PRODUCT-CAPABILITY-LEDGER.md').read_text(encoding='utf-8')
    row_line = next(line for line in document.splitlines() if line.startswith('| 1 |'))
    assert row_line.count('✗') == 1


def test_a_gap_row_closes_when_its_token_appears(tmp_path: Path) -> None:
    """Mutation 3, in the form this repository can express: a gap is falsifiable."""
    decl = declarations(
        row(
            id=5,
            capability='inline superseded rendering',
            expect='gap',
            symbol=None,
            site=None,
            absent='renderSupersededInline',
            reason='Named as the fix for the knowledge-update failures and absent from the product.',
        )
    )
    green = ledger(tmp_path / 'green', BASE_FILES, decl, '--check')
    assert green.returncode == 0, green.stdout + green.stderr

    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/conflict.ts'] = 'export function renderSupersededInline() {}\n'
    red = ledger(tmp_path / 'red', files, decl, '--check')
    assert red.returncode == 1
    assert 'the gap closed' in red.stderr


def test_a_non_product_row_without_a_reason_is_refused(tmp_path: Path) -> None:
    result = ledger(tmp_path, BASE_FILES, declarations(row(expect='product-blocked', reason='')), '--check')
    assert result.returncode == 1
    assert 'needs a reason of at least 20 characters' in result.stderr


def test_a_placeholder_reason_is_refused(tmp_path: Path) -> None:
    for index, placeholder in enumerate(('TBD', 'n/a', 'todo', 'later')):
        decl = declarations(row(expect='product-blocked', reason=placeholder))
        result = ledger(tmp_path / str(index), BASE_FILES, decl, '--check')
        assert result.returncode == 1, placeholder
        assert 'needs a reason' in result.stderr


def test_a_blocked_row_with_an_unreachable_caller_stays_blocked(tmp_path: Path) -> None:
    """The `CardQueue` shape, as a unit.

    `usedOnlyBySession` is called by `DisclosureSession`, which nothing constructs.
    A one-hop caller count says "product"; reachability says "blocked". The audit's
    row for the disclosure boundary depended on which of those the tool meant.
    """
    decl = declarations(
        row(
            id=15,
            capability='disclosure boundary',
            expect='product-blocked',
            symbol='usedOnlyBySession',
            site='packages/cortex-memory/src/disclosure/session.ts',
            reason='Reached only through a class the product never constructs.',
        )
    )
    result = ledger(tmp_path, BASE_FILES, decl, '--check')
    assert result.returncode == 0, result.stdout + result.stderr


def test_a_barrel_does_not_make_its_exports_reachable(tmp_path: Path) -> None:
    """A re-export is not a call: the census's oldest rule, applied to reachability."""
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/index.ts'] = "export * from './dead.js';\n"
    decl = declarations(
        row(
            id=99,
            capability='a symbol only a barrel names',
            expect='product-blocked',
            symbol='neverCalled',
            site='packages/cortex-memory/src/dead.ts',
            reason='Exported through the barrel and never called by anything.',
        )
    )
    result = ledger(tmp_path, files, decl, '--check')
    assert result.returncode == 0, result.stdout + result.stderr


def test_a_new_instrument_only_export_fails_the_boundary(tmp_path: Path) -> None:
    """The red the audit asked for: adding a mechanism to the harness side."""
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/memory.ts'] = 'export class CortexMemory { }\n'
    files['tools/demo.mjs'] = (
        "import { decideWrite } from '../packages/cortex-memory/dist/admission.js';\n"
        'decideWrite();\n'
    )
    decl = declarations(row(expect='product-blocked', reason='Reached only by a tool, for now.'))
    result = ledger(tmp_path, files, decl, '--check')
    assert result.returncode == 1
    assert 'is a product export called only by the instrument' in result.stderr
    assert '`decideWrite`' in result.stderr


def test_a_recorded_boundary_entry_that_is_reachable_again_is_refused(tmp_path: Path) -> None:
    boundary = [
        {
            'category': 'moved-into-the-product',
            'rationale': 'Recorded while the harness was the only caller; the product calls it now.',
            'symbols': ['decideWrite'],
        }
    ]
    result = ledger(tmp_path, BASE_FILES, declarations(row(), boundary=boundary), '--check')
    assert result.returncode == 1
    assert 'recorded as instrument-only but is not' in result.stderr


def test_the_document_must_match_and_write_regenerates_it(tmp_path: Path) -> None:
    root = build(tmp_path, BASE_FILES, declarations(row()))
    missing = run(root, '--check')
    assert missing.returncode == 1
    assert 'does not exist' in missing.stderr

    written = run(root, '--write')
    assert written.returncode == 0, written.stdout + written.stderr
    document = root / 'docs/PRODUCT-CAPABILITY-LEDGER.md'
    assert 'Generated by tools/product-capability-ledger.mjs' in document.read_text(encoding='utf-8')

    assert run(root, '--check').returncode == 0

    # Drift: the code changes, nobody regenerates. The caller list is part of the
    # document, so a second caller is enough -- the row's state does not have to
    # change for the record to be stale.
    (root / 'packages/cortex-memory/src/second.ts').write_text(
        "import { decideWrite } from './admission.js';\nexport const also = decideWrite();\n",
        encoding='utf-8',
    )
    drifted = run(root, '--check')
    assert drifted.returncode == 1
    assert 'is not what the ledger renders' in drifted.stderr


def test_strict_refuses_any_row_that_is_not_product(tmp_path: Path) -> None:
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/memory.ts'] = 'export class CortexMemory { }\n'
    decl = declarations(row(expect='product-blocked', reason='Not reachable yet, by construction.'))
    result = ledger(tmp_path, files, decl, '--check', '--strict')
    assert result.returncode == 1
    assert '--strict: row 1' in result.stderr


def test_a_declaration_naming_a_site_that_does_not_exist_is_a_refusal(tmp_path: Path) -> None:
    """Exit 2, not 1: the tool could not form an opinion, which is not a finding."""
    decl = declarations(row(site='packages/cortex-memory/src/absent.ts'))
    result = ledger(tmp_path, BASE_FILES, decl, '--check')
    assert result.returncode == 2
    assert 'names a site that does not exist' in result.stderr


def test_an_unknown_claim_is_reported_rather_than_ignored(tmp_path: Path) -> None:
    result = ledger(tmp_path, BASE_FILES, declarations(row(expect='probably-fine')), '--check')
    assert result.returncode == 1
    assert 'is not a claim this ledger knows' in result.stderr


def test_the_json_payload_carries_the_state_and_the_problems(tmp_path: Path) -> None:
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/memory.ts'] = 'export class CortexMemory { }\n'
    result = ledger(tmp_path, files, declarations(row()), '--json')
    payload = json.loads(result.stdout)
    assert payload['rows'][0]['state'] == 'blocked'
    assert payload['rows'][0]['problems']
    assert payload['counts']['blocked'] == 1


class TestRegisteredArmReach:
    """Does the arm that produced the published number actually reach this?

    The ledger's instrument column is where that question is answered, and two of its nine answers were
    wrong in opposite directions until round 144: row 17 called itself "the 91.05%" when the registered
    arm's ranking is the product's own module, and row 18 claimed every published number included it when
    the configuration it named had not been the registered one since `S9`. `--check` could not see either,
    because `reason` is prose.

    The field these tests exercise is the fix's whole value: a per-row answer that has to be **given**, and
    that fails the build when it names a configuration path the registered arm does not have.
    """

    def instrument(self, **overrides: object) -> dict:
        base = {
            'id': 7,
            'capability': 'an instrument',
            'expect': 'instrument',
            'symbol': 'scored',
            'site': 'packages/cortex-eval/src/bench.ts',
            'd3': 'declared: reads the harness',
            'reason': 'It exists for the measurement, and this sentence is long enough to pass the length rule.',
        }
        base.update(overrides)
        return base

    def arm(self, root: Path, **config: object) -> None:
        """The registered dispatch's record, as the reach claims are resolved against."""
        target = root / 'tools/arm-config-baseline.json'
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({'memoryArmConfig': config}, indent=2), encoding='utf-8')

    def test_a_row_that_does_not_answer_the_question_is_refused(self, tmp_path):
        # The field is required rather than optional. An optional one would be filled on the row a reader
        # happens to be editing and left off the eight they are not, which is exactly the state the prose
        # was in.
        root = build(tmp_path, BASE_FILES, declarations(self.instrument()))
        self.arm(root, queryExpansion='none')
        result = run(root)
        assert result.returncode == 1, result.stdout
        assert 'does not say whether the registered arm reaches it' in result.stderr
        assert 'registeredArmReach' in result.stderr

    def test_a_claim_that_names_a_configuration_path_the_arm_lacks_is_refused(self, tmp_path):
        # A path that resolves to nothing is a claim about a field the dispatch does not have: the shape of
        # a typo, and of a configuration that was renamed under a row that was not re-read.
        root = build(tmp_path, BASE_FILES, declarations(self.instrument(
            registeredArmReach={'configPath': 'noSuchKnob', 'value': 'on'},
        )))
        self.arm(root, queryExpansion='none')
        result = run(root)
        assert result.returncode == 1, result.stdout
        assert 'noSuchKnob' in result.stderr
        assert 'does not carry' in result.stderr

    def test_a_conditional_row_the_baseline_does_not_satisfy_reports_inactive(self, tmp_path):
        # `inactive` rather than a failure, because a mechanism registered off is legitimate -- it is the
        # state `query_expansion` is in. What would not be legitimate is leaving a reader to assume the arm
        # is running it, which is why the count is printed.
        root = build(tmp_path, BASE_FILES, declarations(self.instrument(
            registeredArmReach={'configPath': 'queryExpansion', 'value': 'llm'},
        )))
        self.arm(root, queryExpansion='none')
        result = run(root)
        assert result.returncode == 0, result.stderr
        assert '1 conditional (0 active in the registered arm, 1 waiting for a knob)' in result.stdout

    def test_a_conditional_row_the_baseline_satisfies_reports_active(self, tmp_path):
        # The other half of the same reading, and it has to be able to differ: a count that printed the same
        # string for both states would be a row of decoration.
        root = build(tmp_path, BASE_FILES, declarations(self.instrument(
            registeredArmReach={'configPath': 'queryExpansion', 'value': 'llm'},
        )))
        self.arm(root, queryExpansion='llm')
        result = run(root)
        assert result.returncode == 0, result.stderr
        assert '1 conditional (1 active in the registered arm, 0 waiting for a knob)' in result.stdout

    def test_an_unknown_reach_value_is_refused_rather_than_read_as_absent(self, tmp_path):
        root = build(tmp_path, BASE_FILES, declarations(self.instrument(registeredArmReach='sometimes')))
        self.arm(root, queryExpansion='none')
        result = run(root)
        assert result.returncode == 1, result.stdout
        assert 'unknown' in result.stderr


def test_an_entry_s_own_declaration_is_reachable_and_an_inner_file_s_is_not(tmp_path: Path) -> None:
    """The two directions of "a declaration is not a reference", where the exception is the entry.

    `CortexMemory` is declared in `memory.ts`, which is an entry, and nothing in the tree mentions it
    -- the fixture's only reference is its own `export class` line. It is reachable because an entry
    is where a customer's code starts: the customer writes `import { CortexMemory }` and that is the
    whole proof. `usedOnlyBySession` is the mirror case and stays blocked: it is declared in a file
    nobody starts from.

    This pair is why the rule is "an entry's own declarations" rather than "any file's own
    declarations". The second rule would make every orphan in the tree reachable, which is the shape
    the first run of this walk produced for `DisclosureSession`.
    """
    files = dict(BASE_FILES)
    decl = declarations(
        row(id=1, symbol='CortexMemory', site='packages/cortex-memory/src/memory.ts'),
        row(
            id=2,
            capability='unused helper',
            expect='product-blocked',
            symbol='usedOnlyBySession',
            site='packages/cortex-memory/src/disclosure/session.ts',
            reason='nothing outside its own file mentions it; the row is debt, not a surface',
        ),
    )
    result = ledger(tmp_path, files, decl, '--check')
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'the record and the code agree' in result.stdout


def test_a_non_entry_module_is_not_reachable_by_declaring_itself(tmp_path: Path) -> None:
    """The unchanged half, asserted so the exception cannot widen into the rule.

    The file has to be one the walk *visits*, or the test says nothing: `dead.ts` is imported by
    nobody, so it never enters the queue and a widened exception would leave it blocked for the
    wrong reason. The first version of this test used exactly that file and passed a mutation that
    made every file's own declaration reachable. `admission.ts` is imported by the entry, so it is
    visited, and its second export is mentioned nowhere -- which is the state the rule is about.
    """
    files = dict(BASE_FILES)
    files['packages/cortex-memory/src/admission.ts'] = (
        'export function decideWrite() { return 1; }\n'
        'export function unusedSibling() { return 2; }\n'
    )
    decl = declarations(
        row(
            id=1,
            capability='unused sibling',
            expect='product-blocked',
            symbol='unusedSibling',
            site='packages/cortex-memory/src/admission.ts',
            reason='the file is visited through the entry and nothing names this export',
        )
    )
    result = ledger(tmp_path, files, decl, '--check')
    assert result.returncode == 0, result.stdout + result.stderr
    assert 'the record and the code agree' in result.stdout


class TestModuleCensus:
    """What the ledger does not name, so that its completeness claim has a denominator.

    The ledger's completeness sentence counted rows against rows: "24 of 33 capabilities are
    reachable". That is true and unbounded -- the tree can grow a mechanism with no row and the
    fraction does not move, because the denominator is the list of things somebody already wrote
    down. `packages/cortex-memory/src/reader-search.ts` is the case: a shipped mechanism behind
    `readerSearch`, wired through `assemble.ts`, named by no row, and invisible to every check here.

    So the tool counts the modules the entry reaches and reports how many of them a row names. It is
    a report and not a gate on purpose: `math/kahan.ts` is reached and no row names it, and that is a
    true statement about a two-function module rather than a defect to be edited away. What the
    number buys is that the sentence above can say what it does not cover.
    """

    def test_the_census_counts_a_module_no_row_names(self, tmp_path: Path) -> None:
        files = dict(BASE_FILES)
        files['packages/cortex-memory/src/memory.ts'] = (
            "import { decideWrite } from './admission.js';\n"
            "import { digest } from './reader.js';\n"
            'export class CortexMemory { run() { return decideWrite() + digest(); } }\n'
        )
        files['packages/cortex-memory/src/reader.ts'] = 'export function digest() { return 2; }\n'
        result = ledger(tmp_path, files, declarations(row()), '--check')
        assert result.returncode == 0, result.stdout + result.stderr
        assert 'module census: 2 reached' in result.stdout
        assert '1 named by a row' in result.stdout
        assert '1 named by none' in result.stdout
        # The count is not enough on its own: the module has to be the one that is unnamed.
        document = (tmp_path / 'docs/PRODUCT-CAPABILITY-LEDGER.md').read_text(encoding='utf-8')
        assert '`packages/cortex-memory/src/reader.ts`' in document

    def test_two_rows_in_one_module_count_the_module_once(self, tmp_path: Path) -> None:
        """`sites`, not `rows`: the denominator is modules, so a second row must not shrink it."""
        files = dict(BASE_FILES)
        files['packages/cortex-memory/src/admission.ts'] = (
            'export function decideWrite() { return 1; }\n'
            'export function decideSecond() { return 2; }\n'
        )
        files['packages/cortex-memory/src/memory.ts'] = (
            "import { decideWrite, decideSecond } from './admission.js';\n"
            'export class CortexMemory { run() { return decideWrite() + decideSecond(); } }\n'
        )
        decl = declarations(
            row(),
            row(
                id=2,
                capability='second write gate',
                symbol='decideSecond',
                site='packages/cortex-memory/src/admission.ts',
            ),
        )
        result = ledger(tmp_path, files, decl, '--check')
        assert result.returncode == 0, result.stdout + result.stderr
        assert 'module census: 1 reached' in result.stdout
        assert '1 named by a row' in result.stdout
        assert '0 named by none' in result.stdout

    def test_a_loaded_but_unreferenced_module_is_not_in_the_denominator(self, tmp_path: Path) -> None:
        """Reached means a reference to a symbol it declares, not "the file was imported".

        The distinction is the walk's own: an import makes the *file* load and leaves its symbols
        unreachable until something names them. A module nobody names is not a capability the
        product offers, so counting it would inflate the denominator with code no question reaches.
        """
        files = dict(BASE_FILES)
        files['packages/cortex-memory/src/memory.ts'] = (
            "import './silent.js';\n"
            "import { decideWrite } from './admission.js';\n"
            'export class CortexMemory { run() { return decideWrite(); } }\n'
        )
        files['packages/cortex-memory/src/silent.ts'] = 'export function unusedHelper() { return 3; }\n'
        result = ledger(tmp_path, files, declarations(row()), '--check')
        assert result.returncode == 0, result.stdout + result.stderr
        assert 'module census: 1 reached' in result.stdout
        assert '0 named by none' in result.stdout

    def test_the_composition_root_and_a_test_module_are_outside_the_denominator(self, tmp_path: Path) -> None:
        """Two exclusions with two reasons, and only one of them is this file's to make.

        `memory.ts` is the surface: a customer starts there and what they get is the class, so listing
        it as unnamed would put the entry at the head of every list. The test helper is excluded
        upstream -- `tools/export-census.mjs` drops `src/__tests__/` before the index exists -- so the
        assertion pins the property rather than a filter here, which is why it stays green when that
        filter is deleted.
        """
        files = dict(BASE_FILES)
        files['packages/cortex-memory/src/__tests__/helper.ts'] = (
            'export function testOnlyHelper() { return 4; }\n'
        )
        files['packages/cortex-memory/src/memory.ts'] = (
            "import { decideWrite } from './admission.js';\n"
            "import { testOnlyHelper } from './__tests__/helper.js';\n"
            'export class CortexMemory { run() { return decideWrite() + testOnlyHelper(); } }\n'
        )
        result = ledger(tmp_path, files, declarations(row()), '--check')
        assert result.returncode == 0, result.stdout + result.stderr
        assert 'module census: 1 reached' in result.stdout
        assert '0 named by none' in result.stdout
