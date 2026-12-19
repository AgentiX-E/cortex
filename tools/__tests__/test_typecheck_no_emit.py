"""A typecheck that emits rewrites the tarball a later `publish` would pack.

## The defect this file is for

`tsconfig.base.json` turns on `composite`, `declaration`, `declarationMap` and `sourceMap`, and each
package's `tsconfig.json` points `outDir` at `dist` and includes `src` -- tests included. `build`
compiles through `tsconfig.build.json`, which excludes `__tests__`, turns `declarationMap` off and
turns `inlineSources` on. So the same directory has two compilers with two different intents:

  * `pnpm build` writes the artifact `install-smoke.mjs` checks: `dist` only, no tests, self-contained
    source maps;
  * `pnpm typecheck` is meant to read the same sources and write nothing.

`cortex-eval`'s `typecheck` ran `tsc -p tsconfig.json` without `--noEmit`. Running `pnpm check` ran
`build` first, then `guard:install` (clean, because the pollution had not happened yet), then `lint`
and `typecheck` -- and the typecheck wrote `dist/__tests__/*.test.js`, `*.d.ts.map` and maps without
`inlineSources` back into the directory `pnpm pack` reads. Twenty minutes later the next
`node tools/install-smoke.mjs` reported 3 shipped test files, 3 declaration maps without source and 3
maps with 0 of 1 sources carried inline on `cortex-eval`, and **zero findings during `pnpm check`**
because the guard had run before the polluter.

Two fixes, and this file keeps both:

  1. every `tsc -p <config>` a `typecheck` script runs must be non-emitting -- either `--noEmit` on the
     command line or `noEmit: true` in the config (or a config it extends). A package whose bench
     project needs fresh declarations for its own published name runs its own `pnpm build` first (the
     canonical `rm -rf dist` + `tsconfig.build.json` emit) and then checks with `--noEmit`;
  2. `pnpm check` runs `lint` and `typecheck` **before** the packaging gates, so a future emitter is
     caught by `guard:install` inside the same check rather than by the next developer who packs.
"""

from __future__ import annotations

import json
import re
import shlex
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
PACKAGES = sorted((REPO / 'packages').glob('*/package.json'))


def _load_config(path: Path) -> dict:
    """One tsconfig, with `extends` resolved into a single `compilerOptions` dict."""
    own = json.loads(path.read_text(encoding='utf-8'))
    options: dict = {}
    extends = own.get('extends')
    if isinstance(extends, str):
        parent = (path.parent / extends).resolve()
        if parent.suffix == '':
            parent = parent.with_suffix('.json')
        options.update(_load_config(parent))
    options.update(own.get('compilerOptions', {}))
    return options


def emitting_commands(script: str, package_dir: Path) -> list[str]:
    """The parts of a `typecheck` script that would write to disk if run."""
    emitting: list[str] = []
    for part in (piece.strip() for piece in script.split('&&')):
        if not part:
            continue
        try:
            argv = shlex.split(part)
        except ValueError:
            emitting.append(part)
            continue
        if not argv or Path(argv[0]).name not in {'tsc', 'npx'}:
            continue
        if argv[0].endswith('npx') and (len(argv) < 2 or argv[1] != 'tsc'):
            continue
        if '--noEmit' in argv:
            continue
        if '-b' in argv or '--build' in argv:
            emitting.append(part)
            continue
        if '-p' in argv or '--project' in argv:
            at = argv.index('-p') if '-p' in argv else argv.index('--project')
            config = Path(argv[at + 1])
            if not config.is_absolute():
                config = package_dir / config
            if config.suffix == '':
                config = config.with_suffix('.json')
            options = _load_config(config)
            if options.get('noEmit') is not True:
                emitting.append(part)
            continue
        # A bare `tsc` reads ./tsconfig.json.
        options = _load_config(package_dir / 'tsconfig.json')
        if options.get('noEmit') is not True:
            emitting.append(part)
    return emitting


def test_every_package_typecheck_is_non_emitting() -> None:
    assert PACKAGES, 'no packages found'
    offenders: list[str] = []
    for path in PACKAGES:
        package = json.loads(path.read_text(encoding='utf-8'))
        script = package.get('scripts', {}).get('typecheck')
        assert isinstance(script, str) and script, f'{path.parent.name}: no typecheck script'
        for command in emitting_commands(script, path.parent):
            offenders.append(f'{path.parent.name}: `{command}` writes into dist and would repack tests')
    assert offenders == [], '\n'.join(offenders)


def test_check_runs_typecheck_before_the_packaging_gates() -> None:
    check = json.loads((REPO / 'package.json').read_text(encoding='utf-8'))['scripts']['check']
    typecheck_at = check.find('pnpm typecheck')
    assert typecheck_at != -1, 'check no longer runs pnpm typecheck'
    for gate in ('pnpm guard:install', 'pnpm guard:bundle', 'pnpm guard:publish-metadata'):
        gate_at = check.find(gate)
        assert gate_at != -1, f'check no longer runs {gate}'
        assert typecheck_at < gate_at, (
            f'{gate} runs before pnpm typecheck in check: an emitting typecheck would pollute dist '
            'after the gate that reads it has already passed'
        )


def test_the_detector_fails_on_an_emitting_script(tmp_path: Path) -> None:
    """The checker has to be able to say yes before its no means anything."""
    (tmp_path / 'tsconfig.json').write_text(json.dumps({'compilerOptions': {'outDir': 'dist'}}), encoding='utf-8')
    assert emitting_commands('tsc -p tsconfig.json', tmp_path) == ['tsc -p tsconfig.json']
    assert emitting_commands('tsc -p tsconfig.json --noEmit', tmp_path) == []
    (tmp_path / 'bench.json').write_text(json.dumps({'compilerOptions': {'noEmit': True}}), encoding='utf-8')
    assert emitting_commands('tsc -p tsconfig.json --noEmit && tsc -p bench.json', tmp_path) == []
    assert emitting_commands('tsc -p tsconfig.json && tsc -p bench.json', tmp_path) == ['tsc -p tsconfig.json']

    (tmp_path / 'quiet.json').write_text(json.dumps({'compilerOptions': {'noEmit': True}}), encoding='utf-8')
    assert emitting_commands('tsc -p quiet.json', tmp_path) == []

    (tmp_path / 'extends.json').write_text(json.dumps({'extends': './quiet.json'}), encoding='utf-8')
    assert emitting_commands('tsc -p extends.json', tmp_path) == []

    assert emitting_commands('tsc --build tsconfig.json', tmp_path) == ['tsc --build tsconfig.json']


def test_the_check_order_assertion_is_not_vacuous() -> None:
    """A reordered script must fail the ordering assertion; restated so a typo in the find() is visible."""
    good = 'pnpm build && pnpm typecheck && pnpm guard:install'
    bad = 'pnpm build && pnpm guard:install && pnpm typecheck'
    assert good.find('pnpm typecheck') < good.find('pnpm guard:install')
    assert not (bad.find('pnpm typecheck') < bad.find('pnpm guard:install'))
    assert re.search(r'pnpm (lint|typecheck)', good)
