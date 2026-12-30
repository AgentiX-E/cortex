#!/usr/bin/env node
/**
 * The W3C SHACL Core suite, run against this repository's validator.
 *
 * ## What this answers that a unit test cannot
 *
 * A unit test says "the constraint I wrote fires on the case I wrote". This says "of the suite's 98
 * cases, how many did this validator actually run, and of those, how many did it get exactly right" —
 * and it says how many it did *not* run and why. That third number is the one worth having: a
 * conformance claim built on the cases an implementation happens to support is not a claim, and the
 * only way to keep it honest is to print the denominator with its exclusions attached.
 *
 * ## What this file is not
 *
 * It is not the reader. Reading the suite — resolving `sht:dataGraph` to a fixture file, parsing an
 * expected report, deciding that a case is blocked — lives in
 * `packages/cortex-core/src/ontology/conformance.ts` and is exercised by a unit test over the same
 * fixture. It used to live here, and the cost of that was measurable: the repository claimed 98/98
 * conformance while the 1,000 lines of reader the claim depended on sat at 45% coverage, because no
 * test could reach code that imported `dist/` from a tool.
 *
 * What remains here is the only thing a tool should own: the filesystem, the baseline comparison and
 * the printing.
 *
 * ## Two levels, because the suite defines two
 *
 * *Partial* compares `sh:conforms`. *Full* compares every field of every result: focus node, result
 * path, component, source shape, severity and value. A validator can pass partial and fail full by
 * finding the right number of wrong things, which is why both are printed.
 *
 * ## Exit code
 *
 * Non-zero when a case that *was* runnable failed. Blocked cases do not fail the build — but they are
 * printed on every run, because a list that only appears in a report is a list that stops being read.
 *
 * `--suite core12` selects the SHACL 1.2 Core fixture instead of the 1.0 one; `--suite sparql`
 * selects the SHACL 1.0 SPARQL extension suite, whose `sh:sparql` and `sh:rule` cases run through
 * the playground's `sparqlQueryPort` (Oxigraph) because the core layer has no engine of its own.
 * `--check` compares the reading against the recorded baseline and fails on any drift, then fails on
 * runnable failures; `--drift` compares the same way but returns after the comparison, because a
 * suite that records known unsupported cases has a reading to hold steady rather than a gate to
 * pass. The SPARQL suite is recorded with `--drift`: one case (`shapesGraph-001`) asks for the
 * optional `$shapesGraph`/`$currentShape` pre-bindings, which this processor declines by reporting
 * a failure, as section 5.3.1 of the specification requires of a processor that does not support
 * them; the other runnable cases are expected to pass and the baseline pins the split.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

// Two suites, two committed fixtures, two recorded baselines. The default stays SHACL 1.0 so that
// every caller that predates the 1.2 snapshot keeps measuring the same fixture; the 1.2 suite is
// asked for by name, and its baseline is a separate file so a reading on one can never overwrite
// the other.
const SUITES = {
  core: {
    fixture: join(HERE, 'fixtures', 'shacl-core'),
    baseline: join(HERE, 'shacl-conformance-baseline.json'),
  },
  core12: {
    fixture: join(HERE, 'fixtures', 'shacl12-core'),
    baseline: join(HERE, 'shacl12-conformance-baseline.json'),
  },
  sparql: {
    fixture: join(HERE, 'fixtures', 'shacl-sparql'),
    baseline: join(HERE, 'shacl-sparql-conformance-baseline.json'),
  },
  nodeexpr: {
    fixture: join(HERE, 'fixtures', 'shacl12-node-expr'),
    baseline: join(HERE, 'shacl-node-expr-conformance-baseline.json'),
  },
  rules: {
    fixture: join(HERE, 'fixtures', 'shacl12-inference-rules'),
    baseline: join(HERE, 'shacl-inference-rules-conformance-baseline.json'),
  },
};

function suiteName() {
  const args = process.argv.slice(2);
  const index = args.indexOf('--suite');
  if (index === -1) return 'core';
  const name = args[index + 1];
  if (!(name in SUITES)) {
    throw new Error(`unknown suite ${name}; expected one of ${Object.keys(SUITES).join(', ')}`);
  }
  return name;
}

async function load() {
  const entry = join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js');
  if (!existsSync(entry)) {
    throw new Error(`${entry} is missing; run \`pnpm build\` first`);
  }
  return import(pathToFileURL(entry).href);
}

/**
 * Every converted file's SHA-256 against the manifest.
 *
 * Before a single case runs, because a suite that has drifted from its manifest measures a
 * validator against a question nobody asked. This is a tool's job: it is the one step that needs
 * the filesystem rather than the graph.
 */
function verify(manifest, FIXTURE) {
  const problems = [];
  for (const [name, record] of Object.entries(manifest.files)) {
    const path = join(FIXTURE, 'nt', name.replace(/\.ttl$/, '.nt'));
    if (!existsSync(path)) {
      problems.push(`${name}: no converted file`);
      continue;
    }
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (digest !== record.nt) {
      problems.push(
        `${name}: sha256 ${digest.slice(0, 12)} does not match the recorded ${record.nt.slice(0, 12)}`,
      );
    }
  }
  return problems;
}

async function main() {
  const suite = suiteName();
  const FIXTURE = SUITES[suite].fixture;
  const BASELINE = SUITES[suite].baseline;
  const onto = await load();
  if (!existsSync(join(FIXTURE, 'manifest.json'))) {
    throw new Error(
      `${FIXTURE}/manifest.json is missing; run tools/shacl-core-snapshot.py --suite ${suite} --refresh`,
    );
  }
  const manifest = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
  const problems = verify(manifest, FIXTURE);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    throw new Error(
      'the committed fixture does not match its manifest; re-run tools/shacl-core-snapshot.py',
    );
  }

  const files = Object.keys(manifest.files).map((name) => {
    const relative = name.replace(/\.ttl$/, '');
    return { name: relative, text: readFileSync(join(FIXTURE, 'nt', `${relative}.nt`), 'utf8') };
  });

  const options = { base: manifest.source.base };
  if (suite === 'sparql' || suite === 'rules') {
    // The SPARQL suite needs a query port. The core package stays engine-free by contract, so the
    // binding comes from the playground's built Oxigraph adapter -- the same one the portal
    // validates with, which is what makes this a reading of the product rather than of a test stub.
    const engineEntry = join(
      REPO,
      'packages',
      'cortex-playground',
      'dist',
      'node',
      'sparql-engine.js',
    );
    if (!existsSync(engineEntry)) {
      throw new Error(`${engineEntry} is missing; run \`pnpm build\` first`);
    }
    const engine = await import(pathToFileURL(engineEntry).href);
    options.queryPort = engine.sparqlQueryPort;
  }
  const reading = onto.runConformanceSuite(files, options);
  const failures = reading.outcomes.filter(
    (outcome) => outcome.kind === 'ran' && (!outcome.verdict.partial || !outcome.verdict.full),
  );

  const blockedBy = new Map();
  for (const outcome of reading.outcomes) {
    if (outcome.kind !== 'blocked') continue;
    blockedBy.set(outcome.reason, (blockedBy.get(outcome.reason) ?? 0) + 1);
  }

  const summary = {
    suite,
    snapshot: manifest.source.commit.slice(0, 12),
    digest: manifest.digest.slice(0, 16),
    files: Object.keys(manifest.files).length,
    cases: reading.cases,
    runnable: reading.runnable,
    partial: reading.partial,
    full: reading.full,
    blocked: reading.blocked,
    failed: failures.length,
  };
  if (manifest.unconvertible !== undefined)
    summary.unconvertible = Object.keys(manifest.unconvertible).length;

  console.log(
    `suite ${suite}  snapshot ${summary.snapshot}  fixture ${summary.files} files  digest ${summary.digest}`,
  );
  console.log(
    `cases ${summary.cases}  runnable ${summary.runnable}  partial ${summary.partial}/${summary.runnable}  full ${summary.full}/${summary.runnable}  blocked ${summary.blocked}`,
  );

  if (blockedBy.size > 0) {
    console.log('\nblocked by:');
    for (const [reason, count] of [...blockedBy.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(count).padStart(3)}  ${reason}`);
    }
  }

  if (failures.length > 0) {
    console.log('\nfailed:');
    for (const failure of failures) {
      console.log(
        `  ${failure.id}  partial=${failure.verdict.partial} full=${failure.verdict.full}`,
      );
      for (const row of failure.verdict.missing.slice(0, 4)) console.log(`    missing    ${row}`);
      for (const row of failure.verdict.unexpected.slice(0, 4))
        console.log(`    unexpected ${row}`);
    }
  }

  const args = new Set(process.argv.slice(2));
  if (args.has('--json')) {
    console.log(
      `\n${JSON.stringify(
        {
          ...summary,
          blockedBy: Object.fromEntries(blockedBy),
          failures: failures.map((failure) => failure.id),
        },
        null,
        1,
      )}`,
    );
  }
  if (args.has('--check') || args.has('--drift')) {
    if (!existsSync(BASELINE)) throw new Error(`${BASELINE} is missing`);
    const recorded = JSON.parse(readFileSync(BASELINE, 'utf8'));
    const drifted = Object.keys(summary).filter((key) => recorded[key] !== summary[key]);
    if (drifted.length > 0) {
      console.error(
        `\nthe recorded reading disagrees: ${drifted
          .map((key) => `${key} ${recorded[key]} -> ${summary[key]}`)
          .join(', ')}`,
      );
      process.exitCode = 1;
      return;
    }
    console.log('the recorded reading still holds');
    // `--drift` asks only whether the reading moved: a suite with recorded unsupported cases is a
    // known reading, not a gate, and failing on those cases would make it impossible to record
    // the split at all. `--check` keeps the strict behaviour for the suite that is expected to be
    // fully conformant.
    if (args.has('--drift')) return;
  }

  if (failures.length > 0) process.exitCode = 1;
}

await main();
