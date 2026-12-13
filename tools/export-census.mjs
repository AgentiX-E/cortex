#!/usr/bin/env node
/**
 * The caller census, as a command.
 *
 * Reports every exported symbol in `packages/<pkg>/src/**` that no non-test,
 * non-barrel source file references. Such a symbol cannot be doing any work in
 * production: nothing calls it. See `packages/cortex-core/src/export-census.ts`
 * for why this measurement exists and what it deliberately does not claim.
 *
 * Usage:
 *   node tools/export-census.mjs            # report orphans, exit 0
 *   node tools/export-census.mjs --check    # fail on any orphan not in the baseline
 *   node tools/export-census.mjs --json     # machine-readable, for the record
 *
 * The `--check` mode compares against `tools/export-census-baseline.json`. That
 * baseline is a debt ledger, not an allowlist: it records orphans that existed
 * when the gate was introduced and that the roadmap has not yet adjudicated.
 * The gate's job is to stop NEW orphans from appearing silently, which is the
 * defect that let B7's annotation producer ship with no callers.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  censusPackage,
  buildCensusReport,
  listOrphans,
  listReferencedLocally,
  listUnreferenced,
} from '../packages/cortex-core/dist/export-census.js';

const HERE = dirname(fileURLToPath(import.meta.url));
/**
 * The tree this script measures.
 *
 * `EXPORT_CENSUS_ROOT` exists for one reason: the gate's own regression tests have to inject an
 * orphan to prove that `--check` reports it, and injecting into the checkout they are running in
 * makes the suite a writer of the tree it is asserting about. That is not a theoretical hazard.
 *
 *   - Two vitest instances on one checkout (a package run beside a full `pnpm check`, which is what
 *     a developer does while waiting) interleave the write and the restore, and the loser's bytes
 *     survive. The orphan then sits in a source file until somebody runs `git status`.
 *   - A timeout or a `SIGKILL` skips `finally` entirely, so the injected export stays. The gate
 *     that is supposed to catch orphans then reports one, in the file the harness picked.
 *   - The failure is silent in the direction that matters: the next run's baseline mismatch is
 *     attributed to the ledger, not to the harness.
 *
 * With a root, an injection test builds a throwaway tree, points the script at it, and the checkout
 * is read-only for the whole suite. The script's own behaviour does not branch on which tree it is
 * given: it walks `packages/` and `tools/` under it either way.
 */
const ROOT_OVERRIDE = process.env.EXPORT_CENSUS_ROOT;
const REPO_ROOT =
  ROOT_OVERRIDE === undefined || ROOT_OVERRIDE === ''
    ? resolve(HERE, '..')
    : resolve(ROOT_OVERRIDE);
/**
 * The ledger, which follows the measured tree.
 *
 * Under an override the baseline is read from `<root>/tools/export-census-baseline.json`, so a
 * fixture can seed the backlog it wants to test against. Reading the real ledger while measuring a
 * fixture tree would compare a three-symbol tree to a 141 KB record of this repository, and every
 * orphan in the fixture would be "new" for the wrong reason.
 */
const BASELINE_PATH =
  ROOT_OVERRIDE === undefined || ROOT_OVERRIDE === ''
    ? join(HERE, 'export-census-baseline.json')
    : join(REPO_ROOT, 'tools', 'export-census-baseline.json');

/** Recursively collects files under `dir`, skipping build output and deps. */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * Reads every source file the census should consider: each package's `src` tree
 * for declarations, plus every other production entry point as a caller.
 *
 * The tool scripts import from the packages' `dist` output, so they are
 * production consumers of the exported API. Without them the census reports its
 * own public surface as orphaned.
 *
 * `packages/<pkg>/bench/**` was the original blind spot, and it is a large one.
 * `packages/cortex-eval/bench/run.ts` is the benchmark's actual entry point --
 * over a thousand lines that name the export surface directly -- and it was read
 * by NEITHER the `src` walk nor the `tools` walk, because it sits between them in
 * the layout. Measured when this was found: 41 exports were reported as orphans
 * whose only production caller is that file, including `createLlmFromEnv`,
 * `createRerankerFromEnv`, `sampleInstances`, and eight `run*Ablation` functions.
 *
 * A gate that reports live entry-point calls as dead is worse than no gate: it
 * teaches its readers that the list can be ignored, which is the one outcome a
 * debt ledger cannot survive. The walk below is therefore over the whole
 * workspace, with build output and dependencies excluded, rather than over a
 * hand-listed pair of directories.
 */
function readAllSources() {
  const packagesDir = join(REPO_ROOT, 'packages');
  const packageNames = readdirSync(packagesDir);
  const fromPackages = packageNames.flatMap((packageName) =>
    walk(join(packagesDir, packageName))
      .filter((path) => /\.(ts|tsx|mjs)$/.test(path))
      // Any `__tests__` directory, at any depth. The previous test matched only
      // `src/__tests__/`, so a package that nests its tests under a subsystem
      // (`src/ontology/__tests__/`, `src/ontology/__tests__/fixtures/`) had every
      // file in them counted as a public export -- and a test fixture is the one
      // thing in the tree that no product code may import.
      .filter((path) => !`${sep}${path}${sep}`.includes(`${sep}__tests__${sep}`))
      .map((path) => ({ path: relative(REPO_ROOT, path), text: readFileSync(path, 'utf8') })),
  );
  const fromTools = walk(join(REPO_ROOT, 'tools'))
    .filter((path) => /\.mjs$/.test(path))
    .map((path) => ({ path: relative(REPO_ROOT, path), text: readFileSync(path, 'utf8') }));
  return [...fromPackages, ...fromTools];
}

/**
 * Censuses each package, but searches for callers repository-wide.
 *
 * The whole file list goes to every `censusPackage` call, because a symbol
 * exported by one package is regularly called by another across the workspace
 * boundary. Scoping the search to the declaring package would report every
 * cross-package use as an orphan.
 */
function readSources() {
  const all = readAllSources();
  const packageNames = [
    ...new Set(
      all
        .filter((file) => file.path.startsWith('packages/'))
        .map((file) => file.path.split('/')[1]),
    ),
  ].sort();
  return packageNames.map((packageName) => censusPackage(packageName, all));
}

/** The stable identity of an orphan, used to match it against the baseline. */
function orphanKey(line) {
  // `pkg: name (file:line)` -> `pkg: name`, so that moving the declaration to a
  // different line does not make a known orphan look brand new.
  const match = /^([^:]+): ([^(]+) \(/.exec(line);
  return match === null ? line : `${match[1]}: ${match[2]}`;
}

/**
 * The orphans not covered by the recorded baseline -- the only set `--check` refuses.
 *
 * Kept separate from rendering so both output modes enforce the identical verdict. A check whose
 * result depended on `--json` would let a caller silence the gate by asking for machine-readable
 * output, which is exactly what the flag combination used to do.
 */
function freshOrphans(orphans) {
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  const known = new Set(baseline.knownOrphans.map(orphanKey));
  return orphans.filter((line) => !known.has(orphanKey(line)));
}

/** Render the gate verdict through `write`, returning the exit status. */
function writeVerdict(fresh, write) {
  if (fresh.length === 0) {
    write('\nno new orphans beyond the recorded baseline\n');
    return 0;
  }
  write(`\n${fresh.length} NEW orphan(s) not in the baseline:\n`);
  for (const line of fresh) write(`  ${line}\n`);
  write(
    '\nA new orphan is an export nothing calls. Either wire it to a caller, ' +
      'delete it, or add it to tools/export-census-baseline.json with a reason ' +
      'and a roadmap reference.\n',
  );
  return 1;
}

function main() {
  const argv = process.argv.slice(2);
  const check = argv.includes('--check');
  const json = argv.includes('--json');

  const report = buildCensusReport(readSources());
  const orphans = listOrphans(report);
  const referencedLocally = listReferencedLocally(report);
  const unreferenced = listUnreferenced(report);

  if (json) {
    // `orphans` keeps its exact shape and meaning: it is the union the gate
    // reconciles against the baseline, and `rebuild-export-census-baseline.py`
    // reads it. The split is additive so no existing consumer changes behavior.
    process.stdout.write(
      `${JSON.stringify({ report, orphans, referencedLocally, unreferenced }, null, 2)}\n`,
    );
    // `--json` selects a format, not a policy. When `--check` is also present the gate still runs;
    // its verdict goes to stderr so stdout stays parseable for the machine consumers that asked for
    // JSON. Returning here unconditionally used to let the flag silence the gate.
    if (check) {
      return writeVerdict(freshOrphans(orphans), (line) => process.stderr.write(line));
    }
    return 0;
  }

  process.stdout.write(
    `export census: ${report.totalSymbols} exported symbols, ` +
      `${report.totalSymbols - report.orphanCount} with a non-test caller, ` +
      `${report.orphanCount} orphaned ` +
      `(${report.referencedLocallyCount} used only in their own file, ` +
      `${report.unreferencedCount} referenced nowhere)\n`,
  );
  // Printed because it is the number the boundary argument never had, and it is
  // deliberately not part of the orphan count: these symbols are reached on every
  // benchmark run by code the customer does not install. Reported, not gated --
  // the gate for a claimed capability is `tools/capability-ledger.mjs`, which can
  // say which capability a symbol was supposed to serve.
  //
  // Two numbers, because only one of them is a breach: a symbol the harness
  // declares and the harness calls is the harness working, while a symbol the
  // *product* declares and only the harness calls is a capability that exists for
  // the measurement.
  process.stdout.write(
    `  boundary: ${report.productInstrumentOnlyCount} product export(s) are called ONLY by the ` +
      `instrument (tools/** or packages/cortex-eval/**); ` +
      `${report.instrumentOnlyCount - report.productInstrumentOnlyCount} more instrument ` +
      `internals are called only by the instrument, which is the instrument working\n`,
  );

  if (orphans.length === 0) {
    process.stdout.write('no orphans: every exported symbol has a non-test caller\n');
    return 0;
  }

  process.stdout.write(
    `\n${referencedLocally.length} orphaned export(s) still used inside their own file ` +
      `(the \`export\` keyword is unnecessary; the code is not):\n`,
  );
  for (const line of referencedLocally) process.stdout.write(`  ${line}\n`);

  process.stdout.write(
    `\n${unreferenced.length} orphaned export(s) referenced nowhere at all ` +
      `(dead-code candidates; nothing mentions them outside their own declaration):\n`,
  );
  for (const line of unreferenced) process.stdout.write(`  ${line}\n`);

  if (!check) {
    process.stdout.write('\n(report only; pass --check to enforce)\n');
    return 0;
  }

  return writeVerdict(freshOrphans(orphans), (line) => process.stdout.write(line));
}

// The exit code is set, not forced, and the difference is not cosmetic.
//
// This was `process.exit(main())`. That call terminates the process without
// waiting for stdout to drain, and stdout is asynchronous whenever it is a pipe.
// So any run whose output exceeded the pipe buffer -- on Linux, one page or 64KiB
// depending on how the reader drains it -- was cut off mid-write:
//
//   $ node tools/export-census.mjs --json > f   # 172475 bytes
//   $ node tools/export-census.mjs --json | cat # 131072 bytes, last line truncated
//   $ node tools/export-census.mjs --json | wc  #  65536 bytes
//
// The `--json` payload is malformed as a result, and `--check` could lose the
// very line naming the new orphan, so the gate would print a truncated report
// and still be read as "no new orphans". CI pipes this output through `tee`,
// which is how the defect surfaced, but the defect is here and not in the pipe:
// an unpiped terminal writes synchronously and hides it.
//
// Setting `process.exitCode` lets Node exit on its own once the write queue is
// drained, which it does with the same status the old code passed to `exit`.
// It is the last statement in the file for that reason: nothing may run after it
// that assumes the process is already gone.
process.exitCode = main();
