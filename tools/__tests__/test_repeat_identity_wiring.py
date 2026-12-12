#!/usr/bin/env python3
"""One run's repetitions are checked by the run, at the moment it can still be refused.

## Why this file exists

`promptVariants` has been in the artifact for a long time and nothing in the pipeline read it. Two
dispatches (`R1c`, `R1d`) were voided *after* being paired, by a number a person found by opening the
JSON: 14 of 121 `MR` questions had sent two prompts across four passes, so "four passes, majority vote"
was a vote over two different questions. `tools/repeat-identity.mjs` prints that number in a second;
what it never had was a caller on a real artifact.

The chain this file holds together is short and entirely outside the type system:

    the arm writes `ablation.featurePromptVariants` and `questions[].promptVariants`
                 → the A/B workflow audits its own artifact
                 → `repeat-identity.mjs --require-one` exits 1 when a pass was not a repetition
                 → the job is red before the pair is registered

## What each check would catch, stated as the failure rather than the rule

| check | the failure it prevents |
| --- | --- |
| the audit step calls the tool on its own report | the arm has a gate and no caller: the defect is found by a person, twelve hours later, after the pair has been registered as a comparison |
| with `--require-one` | a moved prompt is printed as a reading and the run goes green, so the pair is registered anyway and the void is discovered while writing the document |
| only in the report branch | a run that died writes a partial record with no ablation vector; gating it reports "unmeasured" for a run whose real finding is that it did not finish |
| the audit's own exit code is captured | replacing the audit's exit code with the gate's loses which of the two spoke, and the reader fixes the wrong one |
| the gate's command is the self-tested file | the workflow calls a path that the guard does not exercise, so the wiring survives a rename that nothing else noticed |

## What it deliberately does not check

Whether this run's prompts SHOULD be identical. That is the arm's answer, produced by
`withProcessEmbeddingCache` in the constructor and by `D1`'s 121/121; asserting it here would make this
file fail for a result rather than for a defect.
"""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/benchmark-cortex-memory.yml'
PACKAGE = ROOT / 'package.json'
TOOL = ROOT / 'tools/repeat-identity.mjs'

STEP_NAME = 'Audit the artifact against itself'


def read(path: Path) -> str:
    return path.read_text(encoding='utf-8')


def audit_step() -> str:
    """The step's **executable** source, from its `- name:` to the next step at the same indent.

    Scoped rather than file-wide because four steps in this workflow read the same report path, and a
    file-wide search for `repeat-identity` would pass on a call placed in the spend step -- which runs
    with `continue-on-error` and could not refuse anything.

    Comments are dropped, and that is not tidiness: the steps in this file carry long prose headers that
    name the tools they call, and the trailing comment block of this step runs on into the leading block
    of the next one with no blank line between them. An assertion that read comments would pass on a step
    whose body was deleted and whose header still said what it used to do.
    """
    text = read(WORKFLOW)
    start = text.index(f'- name: {STEP_NAME}')
    rest = text[start + 1 :]
    end = re.search(r'\n      - name:', rest)
    block = text[start:] if end is None else rest[: end.start()]
    executable = [line for line in block.splitlines() if not line.lstrip().startswith('#')]
    return '\n'.join(executable)


def test_the_audit_step_calls_the_tool_on_its_own_report() -> None:
    """The gate and the artifact in one step, because the question is about one run.

    `prompt-identity.mjs` compares two artifacts and answers the pair's question; this one answers the
    run's, which is decidable before any control exists -- the same argument §13.107 makes for the audit
    step it now sits in.
    """
    block = audit_step()
    assert 'tools/repeat-identity.mjs' in block, (
        f'the `{STEP_NAME}` step never calls `tools/repeat-identity.mjs`. The artifact carries '
        '`promptVariants` and nothing reads it, so a run whose passes were not repetitions goes green '
        'and is registered as a pair; the 14 of 121 questions that voided `R1c` were found by hand.'
    )
    assert '"$report"' in block, (
        'the tool is called on something other than this run\'s report; the only artifact the step is '
        'allowed to gate on is the one it just audited'
    )


def test_the_gate_is_asked_for_explicitly() -> None:
    """`--require-one`, because the default is a reading.

    The tool's default exit code is 0 whatever it prints, which is right for an archived artifact and
    wrong here: a moved prompt is the reason a dispatch about to be paired is not a pair.
    """
    block = audit_step()
    assert re.search(r'node tools/repeat-identity\.mjs "\$report" --require-one', block), (
        'the step runs the tool without `--require-one`, so a moved prompt prints its sentence and the '
        'job stays green -- the reading exists and refuses nothing.'
    )


def test_the_gate_runs_only_where_there_is_a_report_to_read() -> None:
    """After the partial branch, which exits on its own.

    A failure writes `benchmark-cortex-memory-partial.json`, and that record has no `ablation` block,
    so the tool would answer `unmeasured` and the step would be red for a run whose actual finding --
    that it did not finish -- is the audit's to report.
    """
    block = audit_step()
    partial = block.index('--partial "$partial"')
    gate = block.index('tools/repeat-identity.mjs')
    assert partial < gate, (
        'the gate runs before the partial branch, so a run that died is reported as an unmeasured '
        'repetition instead of as a run that did not finish'
    )


def test_both_codes_are_reported_and_either_one_fails_the_step() -> None:
    """The audit's exit code is captured rather than overwritten.

    An artifact that contradicts itself and an arm that did not repeat itself are two findings with two
    sentences. A step that ends on the gate's exit code reports one of them and hides the other, and the
    next dispatch is spent on the wrong one.
    """
    block = audit_step()
    assert re.search(r'audit=\$\?', block), (
        'the audit\'s exit code is not captured, so the step can only end on the gate\'s code'
    )
    assert re.search(r'repeat=\$\?', block), (
        'the gate\'s exit code is not captured, so a failure under `set -e` ends the script before the '
        'summary names which check spoke'
    )
    failure = re.search(r'if \[ "\$audit" -ne 0 \].*?\n', block)
    assert failure is not None and '"$repeat" -ne 0' in failure.group(0), (
        'the step does not fail on both codes: one of the two findings can be green while the other is '
        'red, which is how a reader concludes the artifact was fine'
    )


def test_the_gated_command_is_the_file_the_guard_self_tests() -> None:
    """Two mentions of one path, in two files, with no type between them.

    `guard:repeat-identity` runs `--self-test` on `tools/repeat-identity.mjs`, and this step runs the
    same path on an artifact. A rename that updates one and not the other leaves a workflow calling a
    file that does not exist -- which fails loudly, once, on a run that cost two hours.
    """
    package = read(PACKAGE)
    assert 'node tools/repeat-identity.mjs --self-test' in package, (
        'the guard does not self-test this tool, so the assertions the workflow relies on are untested'
    )
    assert TOOL.is_file(), 'the workflow calls a path that does not exist'

    block = audit_step()
    called = set(re.findall(r'node (tools/[\w.-]+\.mjs)', block))
    assert 'tools/repeat-identity.mjs' in called, (
        'the step calls other `node tools/*.mjs` programs but not this one'
    )
    assert 'node tools/repeat-identity.mjs --self-test' in package, (
        'the path the workflow calls is not the path the guard self-tests'
    )


def test_the_movement_cap_is_passed_and_is_the_smallest_bar_the_pair_is_judged_by() -> None:
    """`--moved-cap 2`, because a moved prompt under a hosted cross-encoder is the stage's property.

    `48917346674` moved 1 of 500 prompts where its own first extraction moved none, and the arm's order is
    decided by Zhipu `/rerank` -- a hosted model whose logits are not bit-reproducible across calls. Without
    the cap the gate fails that run for a property of the model; with a cap the workflow has to state the bar,
    which is the registered `not below -2` on any capability. Two is therefore the first count that could
    overturn a reading, and a step that passed a larger number would tolerate movement the pair cannot absorb.
    """
    block = audit_step()
    match = re.search(r'--moved-cap (\d+)', block)
    assert match is not None, (
        'the step does not pass `--moved-cap`, so the gate refuses every arm whose order comes from a hosted '
        'model -- which is the arm this campaign is currently measuring'
    )
    assert match.group(1) == '2', (
        f'the cap is {match.group(1)!r}; the smallest registered bar this pair is judged by is 2 questions '
        '(-2 on any capability), so any larger number tolerates movement that can overturn a reading'
    )


def test_the_gate_is_only_asked_for_when_it_was_declared_in_the_step() -> None:
    """The tool is asked for `--require-one` and the cap together, never the cap alone.

    The cap is an arithmetic exemption from a gate; a cap with the gate off would be an option that changes
    nothing, and its presence would read as if a bar had been declared for a reading nobody checked.
    """
    block = audit_step()
    line = next(line for line in block.splitlines() if 'tools/repeat-identity.mjs' in line)
    assert '--require-one' in line and '--moved-cap' in line, line


def test_a_tolerated_movement_is_printed_and_not_summarised_as_clean() -> None:
    """Three states in the summary, because an exit code cannot carry the middle one.

    A tolerated movement exits 0, so a summary that branched on the code would print "one prompt per
    question" over a run that moved one -- the sentence a reader would quote when the pair is later
    questioned. The tool's own reading is printed first for the same reason: the named questions are the
    only record of which question's vote was over two different prompts.
    """
    block = audit_step()
    assert re.search(r'printf .*"\$identity"', block), (
        'the tool\'s output is captured but never printed, so the moved questions reach no log'
    )
    assert 'tolerated=1' in block, (
        'the summary has no state for a tolerated movement, so it reports the run as clean'
    )
    assert block.count('echo \'**') >= 3, 'the summary does not distinguish the three states'
