#!/usr/bin/env node
/**
 * The memory-card vault, in a real Chromium, across a real restart and a real server sync.
 *
 * ## What this probe adds to the Node suite
 *
 * `card-vault.test.ts` pins the vault's semantics against an in-memory backend: queueing, refusals,
 * which row is written. It cannot say that the row is still there after the browser process that
 * wrote it is gone, and it cannot say that the browser replica and the portal server converge. This
 * probe runs the built packages in Chromium twice on one profile and one origin:
 *
 *   - the first launch opens `openBrowserStorage({ tiers: ['idb'] })`, writes two cards into the
 *     vault and forgets one;
 *   - the browser is closed -- not the page reloaded -- and a second launch opens a fresh tier on
 *     the same origin;
 *   - the page reads the vault back, asks the portal server (running over the same origin from
 *     `createPlaygroundHandler` and a card file) to create a card of its own, merges both sides
 *     through `vault.sync` and through `POST /api/cards/sync`, and the probe requires the two
 *     snapshots to end equal and the `/cards` page to render them.
 *
 * ## Why the page and the API share one origin
 *
 * IndexedDB and `Storage` rows are per origin, and the vault's `sync` receives a `CardReplica` the
 * page fetched with `fetch('/api/cards')`. Serving the page and the API from one server keeps the
 * origin one value, which is the same reason the storage suite mounts its page and bundle on one
 * origin. The bundle is an esbuild output of the built `dist/`, so the probe measures what ships.
 *
 * ## Usage
 *
 *   node test/browser/cards-probe.mjs
 *   CORTEX_CHROME=/path/to/chrome node test/browser/cards-probe.mjs
 *   CORTEX_RESULTS_CARDS=/tmp/fresh-cards-run.json node test/browser/cards-probe.mjs
 *   node test/browser/cards-probe.mjs --check \
 *     --committed packages/cortex-playground/test/browser/cards-run.json \
 *     --fresh /tmp/fresh-cards-run.json
 *
 * `--check` does not launch a browser: it compares the check list, order and summary of a fresh
 * reading against the committed one, so the CI job that re-runs the probe also proves the committed
 * evidence still describes this tree. Readiness flags (`survivesRestart`, `converged`) are compared
 * as well; the ephemeral origin port and the esbuild byte count are not.
 */
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findChrome, launch, waitReady } from '../../../cortex-storage/test/browser/cdp.mjs';
import { createPlaygroundHandler, openCardFile, openQueueFile } from '../../dist/node/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, '..', '..');
const RESULTS = process.env.CORTEX_RESULTS_CARDS ?? join(HERE, 'cards-run.json');

const PLAYGROUND_ENTRY = join(PACKAGE, 'dist', 'index.js');
const STORAGE_ENTRY = resolve(PACKAGE, '..', 'cortex-storage', 'dist', 'browser', 'opfs.js');

const ENTRY = [
  `export { openCardVault } from ${JSON.stringify(PLAYGROUND_ENTRY)};`,
  `export { openBrowserStorage } from ${JSON.stringify(STORAGE_ENTRY)};`,
  '',
].join('\n');

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value !== undefined && !value.startsWith('--') ? value : undefined;
}

function readReading(path, label) {
  if (path === undefined) throw new Error(`--${label} is required with --check`);
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read the ${label} reading at ${path}: ${error.message}`);
  }
}

/** Compare two readings by check names, order and outcome; return problems, empty when they agree. */
function compareReadings(committed, fresh) {
  const problems = [];
  const committedChecks = Array.isArray(committed.checks) ? committed.checks : null;
  const freshChecks = Array.isArray(fresh.checks) ? fresh.checks : null;
  if (committedChecks === null || freshChecks === null) return ['a reading has no checks array'];
  if (committedChecks.length !== freshChecks.length) {
    problems.push(
      `the committed reading has ${committedChecks.length} checks and this run has ${freshChecks.length}`,
    );
  }
  const length = Math.min(committedChecks.length, freshChecks.length);
  for (let index = 0; index < length; index += 1) {
    if (committedChecks[index].name !== freshChecks[index].name) {
      problems.push(
        `check ${index + 1} is "${committedChecks[index].name}" in the committed reading and ` +
          `"${freshChecks[index].name}" in this run`,
      );
    }
    if (committedChecks[index].ok !== true) {
      problems.push(`committed check "${committedChecks[index].name}" did not pass`);
    }
    if (freshChecks[index].ok !== true) {
      problems.push(`this run's check "${freshChecks[index].name}" did not pass`);
    }
  }
  for (const [label, reading] of [
    ['the committed reading', committed],
    ['this run', fresh],
  ]) {
    const summary = reading.summary;
    if (summary?.failed !== 0) problems.push(`${label} records ${summary?.failed} failed checks`);
    if (summary?.survivesRestart !== true) {
      problems.push(`${label} does not record that the cards survived the restart`);
    }
    if (summary?.converged !== true) {
      problems.push(`${label} does not record that the replicas converged`);
    }
  }
  return problems;
}

function checkMode() {
  try {
    const committedPath = arg('committed');
    const freshPath = arg('fresh');
    const committed = readReading(committedPath, 'committed');
    const fresh = readReading(freshPath, 'fresh');
    const problems = compareReadings(committed, fresh);
    for (const problem of problems) console.log(`FAIL  ${problem}`);
    if (problems.length > 0) {
      process.exitCode = 1;
      return;
    }
    const count = committed.checks.length;
    console.log(
      `ok    ${freshPath} agrees with ${committedPath}: ${count} checks in the same order, ` +
        'all passed, restart and convergence recorded on both sides',
    );
  } catch (error) {
    console.log(`FAIL  ${error.message}`);
    process.exitCode = 1;
  }
}

async function buildBundle(outdir) {
  const result = await build({
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    sourcemap: false,
    splitting: false,
    metafile: true,
    logLevel: 'silent',
    stdin: { contents: ENTRY, resolveDir: PACKAGE, loader: 'js' },
    outfile: join(outdir, 'main.js'),
  });
  return {
    bytes: Object.values(result.metafile.outputs)[0].bytes,
    inputs: Object.keys(result.metafile.inputs).length,
  };
}

function startHarness(handler, outdir) {
  const html = readFileSync(join(HERE, 'cards-page.html'));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/') || url.pathname === '/cards') {
      handler(req, res);
      return;
    }
    if (url.pathname === '/bundle/main.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
      res.end(readFileSync(join(outdir, 'main.js')));
      return;
    }
    if (url.pathname === '/cards.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });
  return new Promise((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolveListen({
        server,
        origin: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

async function main() {
  if (process.argv.includes('--check')) {
    checkMode();
    return;
  }
  const chrome = findChrome();
  if (chrome === undefined) {
    // Not a silent skip: without a browser this suite has measured nothing, and saying so is the
    // only honest outcome. The exit status is what a CI job reads.
    console.error('no Chromium found: set CORTEX_CHROME to one, or install playwright browsers');
    process.exitCode = 2;
    return;
  }

  const outdir = mkdtempSync(join(tmpdir(), 'cortex-cards-bundle-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'cortex-cards-state-'));
  const profile = mkdtempSync(join(tmpdir(), 'cortex-cards-profile-'));
  const debugPort = 9500 + Math.floor(Math.random() * 400);
  let built;
  try {
    built = await buildBundle(outdir);
  } catch (error) {
    console.error(`could not bundle the built packages: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const handler = createPlaygroundHandler({
    tiles: [],
    approvalKey: 'cards-probe-approval-key',
    store: openQueueFile(join(stateDir, 'queue.json')),
    cards: openCardFile(join(stateDir, 'cards.json'), 'server'),
  });
  const { server, origin } = await startHarness(handler, outdir);

  /** Launch on the shared profile, navigate to the suite page, wait for its module to evaluate. */
  const open = async () => {
    const launched = await launch({ chrome, profile, port: debugPort });
    try {
      await launched.connection.send('Page.navigate', { url: `${origin}/cards.html` });
      await waitReady(launched.connection);
    } catch (error) {
      await launched.close();
      throw error;
    }
    return {
      evaluate: (expression) => launched.connection.evaluate(expression),
      close: () => launched.close(),
    };
  };

  const phases = {};
  try {
    const first = await open();
    try {
      phases.write = await first.evaluate(`__run(${JSON.stringify({ mode: 'write' })})`);
    } finally {
      await first.close();
    }

    const second = await open();
    try {
      phases.read = await second.evaluate(
        `__run(${JSON.stringify({
          mode: 'read',
          expectedIds: phases.write.facts.ids,
        })})`,
      );
    } finally {
      await second.close();
    }
  } catch (error) {
    console.error(`cards probe failed before its checks ran: ${error.message}`);
    process.exitCode = 1;
  } finally {
    server.close();
    rmSync(outdir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
    // Best effort, and explicitly so: a temporary directory that outlives the run is harmless, while
    // a cleanup error here would replace the suite's actual result with a filesystem error.
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.error(
        `note: could not remove the temporary profile ${profile}: ${error.code ?? error}`,
      );
    }
  }

  if (phases.write === undefined || phases.read === undefined) {
    return;
  }

  const survivesRestart =
    JSON.stringify(phases.read.facts?.afterRestart?.ids) ===
      JSON.stringify(phases.write.facts.ids) &&
    phases.read.facts?.afterRestart?.text === phases.write.facts.text;
  const checks = [
    ...(phases.write.checks ?? []),
    ...(phases.read.checks ?? []),
    {
      name: 'the same cards are read back after the browser restarted',
      ok: survivesRestart,
      detail: null,
    },
  ];
  const failures = checks.filter((check) => !check.ok);
  const converged = checks.some(
    (check) => check.name === 'server and client converge on the same cards' && check.ok,
  );
  const report = {
    chrome,
    origin,
    built,
    phases,
    checks,
    failures,
    summary: {
      checks: checks.length,
      passed: checks.length - failures.length,
      failed: failures.length,
      survivesRestart,
      converged,
    },
    note:
      'One run, two Chromium launches on one profile and one origin. The page drives the esbuild ' +
      'bundle of the built packages over the IndexedDB tier; the portal server answers /api/cards ' +
      'from a card file in a temporary directory. Durability is the second launch reading what the ' +
      'first wrote; convergence is the browser and server snapshots ending equal.',
  };

  mkdirSync(dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(
    `cards probe: ${report.summary.checks} checks, ${report.summary.passed} passed, ` +
      `${report.summary.failed} failed (tier ${phases.write.facts?.tier}, ` +
      `${built.inputs} inputs, ${built.bytes} bytes)`,
  );
  for (const failure of failures) {
    console.error(`FAIL ${failure.name}${failure.detail === null ? '' : `: ${failure.detail}`}`);
  }
  process.exitCode = failures.length === 0 ? 0 : 1;
}

await main();
