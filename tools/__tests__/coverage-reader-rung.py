"""In-process coverage driver for `tools/reader-rung.py`.

The tool is exercised by `test_reader_rung.py` through `subprocess`, so `coverage` cannot see it: a
child process is not traced unless every interpreter on the box opts in, and the interpreters here
disagree about which of `coverage` and `pytest` is installed. This driver imports the module by path
and calls `main()` directly for every branch the tests reach, so the statement and branch counts are
measured on the same code the tests assert against.
"""

import importlib.util
import json
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('reader_rung', REPO / 'tools' / 'reader-rung.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

tspec = importlib.util.spec_from_file_location('tr', REPO / 'tools' / '__tests__' / 'test_reader_rung.py')
tests = importlib.util.module_from_spec(tspec)
tspec.loader.exec_module(tests)

artifact, judge, with_judge = tests.artifact, tests.judge, tests.with_judge
TMP = Path(tempfile.mkdtemp())


def call(treatment, control, *extra):
    paths = []
    for name, document in (('treatment.json', treatment), ('control.json', control)):
        path = TMP / name
        path.write_text(json.dumps(document), encoding='utf-8')
        paths.append(str(path))
    try:
        return tool.main(['--treatment', paths[0], '--control', paths[1], *extra])
    except SystemExit as exit:
        return exit.code


cases = {}
cases['plain'] = call(artifact(correct_by_run=['1100']), artifact(correct_by_run=['1100']))
cases['json'] = call(artifact(correct_by_run=['1100']), artifact(correct_by_run=['1100']), '--json')
cases['fingerprint'] = call(artifact(correct_by_run=['1100'], fingerprint='a'),
                            artifact(correct_by_run=['1100'], fingerprint='b'))
cases['repetitions'] = call(artifact(correct_by_run=['1100', '1100']), artifact(correct_by_run=['1100']))
cases['judge-asymmetric'] = call(artifact(correct_by_run=['1100']),
                                 with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')))
cases['judge-moved'] = call(with_judge(artifact(correct_by_run=['1100']), judge('deepseek-v4-pro')),
                            with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')))
cases['judge-absent-flagged'] = call(artifact(correct_by_run=['1100']), artifact(correct_by_run=['1100']),
                                     '--require-pinned-judge')
cases['judge-unpinned-flagged'] = call(
    with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')),
    with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')), '--require-pinned-judge')
cases['judge-unpinned-flagged-json'] = call(
    with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')),
    with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')), '--require-pinned-judge', '--json')
cases['judge-pinned'] = call(
    with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat', 'pinned')),
    with_judge(artifact(correct_by_run=['1100']), judge('deepseek-chat')), '--require-pinned-judge')
cases['capability-empty'] = call(artifact(correct_by_run=['1100']), artifact(correct_by_run=['1100']),
                                 '--capability', 'TR')
cases['no-runs'] = call({'questions': [], 'datasetFingerprint': 'x'},
                        {'questions': [], 'datasetFingerprint': 'x'})
short = artifact(correct_by_run=['1100'])
short['ablation']['featureCorrectByRun'] = ['1']
cases['run-length'] = call(short, artifact(correct_by_run=['1100']))

wide = artifact(correct_by_run=['1' * 5])
narrow = artifact(correct_by_run=['1' * 4])
narrow['questions'] = wide['questions'][:4]
cases['dropped'] = call(narrow, wide, '--capability', 'MR')
cases['subset'] = call(narrow, wide, '--capability', 'MR', '--subset')

orphan = artifact(correct_by_run=['1100'])
orphan['questions'] = [{**orphan['questions'][0], 'questionId': 'q9'}] + orphan['questions'][1:]
cases['orphan'] = call(orphan, artifact(correct_by_run=['1100']))

digests = {f'q{i}': f'a{i}' for i in range(4)}
cases['identity-void'] = call(artifact(correct_by_run=['1100'], digests={**digests, 'q1': 'b'}),
                              artifact(correct_by_run=['1100'], digests=digests), '--require-identity')
cases['identity-void-json'] = call(artifact(correct_by_run=['1100'], digests={**digests, 'q1': 'b'}),
                                   artifact(correct_by_run=['1100'], digests=digests),
                                   '--require-identity', '--json')
# `46a3abf7`'s shape: one side carries no digest at all. Opaque is a capture gap, not a move.
cases['identity-opaque'] = call(artifact(correct_by_run=['1100'], digests={**digests, 'q1': None}),
                                artifact(correct_by_run=['1100'], digests=digests), '--require-identity')
cases['identity-opaque-json'] = call(
    artifact(correct_by_run=['1100'], digests={**digests, 'q1': None}),
    artifact(correct_by_run=['1100'], digests=digests), '--require-identity', '--json')

# The branches the test module reaches through the CLI and the driver had not yet: a judge block with
# no model (which is `None`, not a default), a discordant pair (the McNemar arithmetic rather than its
# zero-total short circuit), and two rosters that do not intersect at all.
cases['judge-no-model'] = call(
    with_judge(artifact(correct_by_run=['1100']), {'providerId': 'deepseek', 'source': 'pinned'}),
    with_judge(artifact(correct_by_run=['1100']), {'providerId': 'deepseek', 'source': 'reader'}))
cases['discordant'] = call(artifact(correct_by_run=['1110']), artifact(correct_by_run=['1100']), '--json')
left = artifact(correct_by_run=['1100'])
left['questions'] = [{**record, 'questionId': f'z{i}'} for i, record in enumerate(left['questions'])]
cases['no-intersection'] = call(left, artifact(correct_by_run=['1100']))

# `if __name__ == '__main__'` is a line no import reaches. `runpy` executes the module the way the
# shell does, in this process, so the guard is measured rather than excluded.
import runpy
saved = sys.argv
sys.argv = ['reader-rung.py']
try:
    runpy.run_path(str(REPO / 'tools' / 'reader-rung.py'), run_name='__main__')
except SystemExit:
    pass
finally:
    sys.argv = saved

for name, code in sorted(cases.items()):
    print(f'{name:26s} -> {code}')
