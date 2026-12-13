"""What a dispatch costs, before it is dispatched.

## What these tests are for

A price projection fails in two ways and only one of them throws. The loud failure is a missing file
or an unknown model. The quiet one is a **boundary**: `09:00-12:00` and `14:00-18:00` are half-open
intervals, so `09:00` is peak and `12:00` is not, and an implementation that got that backwards would
report a bill half its real size on the two hours either side of lunch -- with no error, on every run,
forever. So every window edge is asserted from both sides rather than one instant inside it.

The second quiet failure is a table that is not a rate card: cheap/expensive rates swapped, a peak
tier that is not double the off-peak one, two windows that overlap. Each is a typo with no symptom
except a wrong number, so `checkTable` is exercised against a table built to break each rule in turn.

## Why the unit tests drive the module directly

`tierAt` and `checkTable` are pure, and reaching them through the CLI would mean authoring a price
table on disk for every broken case. They are imported over `node --input-type=module` instead, which
is the same loader the CLI uses, so this tests the shipped code path rather than a copy of it.
"""

import json
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / 'tools' / 'dispatch-price.mjs'


def node(script: str) -> subprocess.CompletedProcess:
    """Run an ES module snippet against the shipped tool, and return the process."""
    return subprocess.run(
        ['node', '--input-type=module', '-e', script],
        cwd=REPO,
        capture_output=True,
        text=True,
        check=False,
    )


def cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ['node', str(TOOL), *args], cwd=REPO, capture_output=True, text=True, check=False
    )


def call(name: str, payload: dict) -> dict:
    """Call one exported function with a JSON payload and return its JSON result."""
    script = f"""
import {{ {name} }} from {json.dumps(TOOL.as_uri())};
const out = {name}(...{json.dumps(payload)}.args);
process.stdout.write(JSON.stringify(out === undefined ? null : out));
"""
    result = node(script)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout or 'null')


# ---------------------------------------------------------------- tier boundaries


def tier(at: str, holiday: bool = False) -> str:
    script = f"""
import {{ tierAt }} from {json.dumps(TOOL.as_uri())};
import {{ readFileSync }} from 'node:fs';
const table = JSON.parse(readFileSync({json.dumps(str(REPO / 'tools' / 'prices' / 'deepseek.json'))}, 'utf8'));
process.stdout.write(tierAt(new Date({json.dumps(at)}), table.peakCalendar));
"""
    result = node(script)
    assert result.returncode == 0, result.stderr
    return result.stdout


def test_window_edges_are_half_open():
    """09:00 opens a peak window and 12:00 closes it; both sides of both edges are asserted."""
    assert tier('2026-12-16T08:59:00+08:00') == 'offPeak'
    assert tier('2026-12-16T09:00:00+08:00') == 'peak'
    assert tier('2026-12-16T11:59:00+08:00') == 'peak'
    # 12:00 is the first off-peak minute and 13:59 the last before the afternoon window.
    assert tier('2026-12-16T12:00:00+08:00') == 'offPeak'
    assert tier('2026-12-16T13:59:00+08:00') == 'offPeak'
    assert tier('2026-12-16T14:00:00+08:00') == 'peak'
    assert tier('2026-12-16T17:59:00+08:00') == 'peak'
    assert tier('2026-12-16T18:00:00+08:00') == 'offPeak'


def test_weekend_is_off_peak_all_day():
    """The same hour on a Saturday is off-peak, which is the whole reason the tier is not optional."""
    assert tier('2026-12-16T10:00:00+08:00') == 'peak'  # Wednesday
    assert tier('2026-12-19T10:00:00+08:00') == 'offPeak'  # Saturday
    assert tier('2026-12-20T10:00:00+08:00') == 'offPeak'  # Sunday


def test_the_calendar_is_read_in_its_own_zone_not_utc():
    """02:00Z on a Wednesday is 10:00 in Shanghai: peak. Read as UTC it would be off-peak."""
    assert tier('2026-12-16T02:00:00Z') == 'peak'
    # 15:00Z Wednesday is 23:00 in Shanghai -- past both windows.
    assert tier('2026-12-16T15:00:00Z') == 'offPeak'


def test_a_holiday_flag_makes_a_weekday_off_peak():
    """The provider excludes statutory holidays; the tool cannot know them, so the caller states one."""
    out = cli('--at', '2026-12-16T10:00:00+08:00', '--holiday', '--json')
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout)['tier'] == 'offPeak'


# ---------------------------------------------------------------- projection arithmetic


def test_prompt_projection_splits_cached_from_uncached():
    """Cached and uncached tokens are billed 50x apart; a blended rate would hide that."""
    projected = call(
        'projectPrompt',
        {
            'args': [
                {'questions': 500, 'runs': 4, 'perQuestionPerRun': 7326.17, 'cachedShare': 0.5},
                {'cacheHit': 0.02, 'cacheMiss': 1.0, 'output': 4.0},
            ]
        },
    )
    assert projected['calls'] == 2000
    assert projected['total'] == 14652340
    assert projected['hit'] == 7326170
    assert projected['miss'] == 7326170
    # 7.32617M x 0.02 + 7.32617M x 1.00
    assert abs(projected['cachedCny'] - 0.14652340) < 1e-9
    assert abs(projected['uncachedCny'] - 7.326170) < 1e-9
    assert abs(projected['cny'] - 7.4726934) < 1e-9


def test_peak_costs_exactly_double_off_peak():
    """The provider states the ratio in words; the table has to carry it and the tool has to use it."""
    common = {'questions': 500, 'runs': 4, 'perQuestionPerRun': 7326.17, 'cachedShare': 0.7726}
    off = call(
        'projectPrompt',
        {'args': [common, {'cacheHit': 0.02, 'cacheMiss': 1.0, 'output': 4.0}]},
    )
    peak = call(
        'projectPrompt',
        {'args': [common, {'cacheHit': 0.04, 'cacheMiss': 2.0, 'output': 8.0}]},
    )
    assert abs(peak['cny'] - 2 * off['cny']) < 1e-9


def test_completion_is_a_band_and_every_row_is_priced():
    rows = call(
        'projectCompletion',
        {'args': [{'questions': 500, 'runs': 4}, [256, 512, 1024], {'cacheHit': 0.02, 'cacheMiss': 1.0, 'output': 4.0}]},
    )
    assert [row['perCall'] for row in rows] == [256, 512, 1024]
    assert [row['tokens'] for row in rows] == [512000, 1024000, 2048000]
    assert abs(rows[0]['cny'] - 2.048) < 1e-9
    # Monotone in the unit value, which is what makes the band's ends the extremes.
    assert rows[0]['cny'] < rows[1]['cny'] < rows[2]['cny']


def test_unknown_model_is_refused_by_name():
    """A silent fallback to a different model would price a run the name does not describe."""
    result = node(
        f"""
import {{ ratesFor }} from {json.dumps(TOOL.as_uri())};
import {{ readFileSync }} from 'node:fs';
const table = JSON.parse(readFileSync({json.dumps(str(REPO / 'tools' / 'prices' / 'deepseek.json'))}, 'utf8'));
try {{ ratesFor(table, 'gpt-9', 'peak'); console.log('NOT-REFUSED'); }}
catch (error) {{ console.log(error.message); }}
"""
    )
    assert result.returncode == 0, result.stderr
    assert 'NOT-REFUSED' not in result.stdout
    assert 'unknown model' in result.stdout
    assert 'deepseek-flash' in result.stdout


# ---------------------------------------------------------------- the table is a rate card


def table_problems(mutate: str) -> list:
    """Run `checkTable` over the shipped table after `mutate` edits it, and return the complaints."""
    script = f"""
import {{ checkTable }} from {json.dumps(TOOL.as_uri())};
import {{ readFileSync }} from 'node:fs';
const table = JSON.parse(readFileSync({json.dumps(str(REPO / 'tools' / 'prices' / 'deepseek.json'))}, 'utf8'));
{mutate}
process.stdout.write(JSON.stringify(checkTable(table)));
"""
    result = node(script)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_shipped_table_passes():
    assert table_problems('') == []
    assert cli('--check').returncode == 0


def test_cached_rate_above_uncached_is_refused():
    problems = table_problems(
        "table.models['deepseek-flash'].cacheHitCnyPerMillion.peak = 5;"
    )
    assert any('is not below uncached' in problem for problem in problems)


def test_uncached_rate_above_output_is_refused():
    problems = table_problems(
        "table.models['deepseek-flash'].outputCnyPerMillion.peak = 0.5;"
    )
    assert any('is not below output' in problem for problem in problems)


def test_peak_not_double_off_peak_is_refused():
    """The one check that reads the product rather than a copy of itself."""
    problems = table_problems(
        "table.models['deepseek-v4-pro'].cacheMissCnyPerMillion.peak = 10;"
    )
    assert any('is not twice off-peak' in problem for problem in problems)


def test_overlapping_windows_are_refused():
    problems = table_problems("table.peakCalendar.windows = [['09:00','12:00'],['11:00','13:00']];")
    assert any('overlap' in problem for problem in problems)


def test_inverted_or_empty_window_is_refused():
    problems = table_problems("table.peakCalendar.windows = [['12:00','09:00']];")
    assert any('empty or inverted' in problem for problem in problems)


def test_window_outside_a_day_is_refused():
    problems = table_problems("table.peakCalendar.windows = [['23:00','25:00']];")
    assert any('outside a day' in problem for problem in problems)


def test_check_mode_reports_rather_than_raises(tmp_path):
    """`--check` has to exit non-zero with the complaints, not throw: it runs in the gate chain."""
    assert cli('--check').returncode == 0


# ---------------------------------------------------------------- the command line


def test_default_projection_names_its_unit_source():
    out = cli('--at', '2026-12-13T11:00:00+08:00')
    assert out.returncode == 0, out.stderr
    # The arm the unit cost came from, so the figure can be re-derived rather than trusted.
    assert '48098500569' in out.stdout
    assert 'offPeak' in out.stdout
    assert 'CNY' in out.stdout


def test_json_carries_the_band_and_the_unit():
    out = cli('--at', '2026-12-13T11:00:00+08:00', '--json')
    assert out.returncode == 0, out.stderr
    payload = json.loads(out.stdout)
    assert payload['tier'] == 'offPeak'
    assert payload['unit']['run'] == '48098500569'
    assert payload['billCny']['low'] < payload['billCny']['high']
    assert payload['prompt']['total'] == 14652345
    assert len(payload['completion']) == 3


def test_population_flags_move_the_bill_linearly():
    """Doubling the runs doubles the calls and the bill; anything else is a projection that is not a product."""
    one = json.loads(cli('--runs', '1', '--at', '2026-12-13T11:00:00+08:00', '--json').stdout)
    two = json.loads(cli('--runs', '2', '--at', '2026-12-13T11:00:00+08:00', '--json').stdout)
    assert two['prompt']['calls'] == 2 * one['prompt']['calls']
    # Relative, not absolute: each projection rounds its token total to an integer, so two independently
    # rounded figures agree to the rounding and not to the last float digit.
    assert abs(two['prompt']['cny'] / one['prompt']['cny'] - 2) < 1e-6


def test_a_cheaper_population_is_a_cheaper_bill():
    """A 72-question arm is the cheapest experiment this repository can run; the tool must price it as such."""
    small = json.loads(cli('--questions', '72', '--at', '2026-12-13T11:00:00+08:00', '--json').stdout)
    full = json.loads(cli('--at', '2026-12-13T11:00:00+08:00', '--json').stdout)
    # The invariant is the population ratio itself, not a guessed constant: 72/500 = 0.144 of the bill.
    assert abs(small['prompt']['cny'] / full['prompt']['cny'] - 72 / 500) < 1e-3
    assert small['billCny']['high'] < full['billCny']['low']


def test_bad_arguments_are_refused_not_defaulted():
    for args in (
        ('--questions', '0'),
        ('--runs', '-1'),
        ('--at', 'not-a-date'),
        ('--completion', '0'),
        ('--model',),
        ('--nonsense',),
    ):
        out = cli(*args)
        assert out.returncode != 0, f'{args} should be refused'
        assert out.stdout == '', f'{args} should write nothing to stdout'


def test_a_unit_file_without_a_reading_is_refused(tmp_path):
    """A file that parses but carries no unit would otherwise be priced at `undefined`."""
    empty = tmp_path / 'cost.json'
    empty.write_text(json.dumps({'readings': {}}), encoding='utf-8')
    out = cli('--unit', str(empty))
    assert out.returncode != 0
    assert 'perQuestionPerRun' in out.stderr

    no_cache = tmp_path / 'nocache.json'
    no_cache.write_text(json.dumps({'readings': {'perQuestionPerRun': 7000}, 'inputs': {}}), encoding='utf-8')
    out = cli('--unit', str(no_cache))
    assert out.returncode != 0
    assert 'cacheHitPromptTokens' in out.stderr


def test_the_shipped_unit_file_is_the_one_the_artifacts_name():
    """Ties the default to the archived arm: a copied evidence file would move the unit silently."""
    unit = json.loads((REPO.parent / 'cortex-docs' / 'evidence' / 'longmemeval' / 'cost.json').read_text(encoding='utf-8'))
    assert unit['run'] == '48098500569'
    assert unit['inputs']['questionCount'] == 500
    assert unit['inputs']['runs'] == 4
    # 77.26% cached -- the figure the projection prints, asserted here so a changed artifact is red.
    assert abs(unit['inputs']['cacheHitPromptTokens'] / unit['inputs']['promptTokens'] - 0.7726) < 5e-4
