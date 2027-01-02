#!/usr/bin/env node
/**
 * The live dual-store page, in a real Chromium: a human-facing page that keeps a card replica in
 * IndexedDB and syncs it with a running playground server over `POST /api/cards/sync`.
 *
 * ## What this probe adds to the Node suite
 *
 * `server.test.ts` proves the card routes and `card-sync.test.ts` proves the sync client, both
 * against an in-memory backend and a fake fetch. Neither can say that a page a person opens runs
 * the built bundle, that its IndexedDB row survives the browser process closing, or that pressing
 * "Sync with server" leaves the tab and the server holding the same cards. This probe builds the
 * page with `tools/playground-live.mjs`, serves it from the same origin as the playground handler,
 * drives the real controls in Chromium, and checks the browser and server replicas after each step.
 *
 * ## Why the page and the API share one origin
 *
 * IndexedDB is per origin and the page's CSP allows the network only to its own origin
 * (`connect-src 'self'`), so the harness serves the page and delegates `/api/*` to
 * `createPlaygroundHandler` on one port. The page is the tool's output, script pinned by its
 * SHA-256 digest in the Content Security Policy, so the probe measures what ships.
 *
 * ## Usage
 *
 *   node test/browser/live-probe.mjs
 *   CORTEX_CHROME=/path/to/chrome node test/browser/live-probe.mjs
 *   CORTEX_RESULTS_LIVE=/tmp/fresh-live-run.json node test/browser/live-probe.mjs
 *   node test/browser/live-probe.mjs --check \
 *     --committed packages/cortex-playground/test/browser/live-run.json \
 *     --fresh /tmp/fresh-live-run.json
 *
 * `--check` does not launch a browser: it compares the check list, order and summary of a fresh
 * reading against the committed one, so the CI job that re-runs the probe also proves the committed
 * evidence still describes this tree.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findChrome, launch, sleep, waitReady } from '../../../cortex-storage/test/browser/cdp.mjs';
import { chunkCards, readChunks } from '../../dist/index.js';
import { createPlaygroundHandler, openCardFile, openQueueFile } from '../../dist/node/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, '..', '..');
const REPO = resolve(PACKAGE, '..', '..');
const TOOL = join(REPO, 'tools', 'playground-live.mjs');
const RESULTS = process.env.CORTEX_RESULTS_LIVE ?? join(HERE, 'live-run.json');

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
    if (summary?.persistsAcrossRestart !== true) {
      problems.push(`${label} does not record that the vault survived the browser restart`);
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
        'all passed, persistence and convergence recorded on both sides',
    );
  } catch (error) {
    console.log(`FAIL  ${error.message}`);
    process.exitCode = 1;
  }
}

/** A compact, comparable view of a replica: id, text, forgotten and tags per card, sorted by id. */
function cardsOf(replica) {
  return [...replica.cards]
    .map((card) => ({
      id: card.id,
      text: card.deleted === true ? '' : card.text,
      forgotten: card.deleted === true,
      tags: card.deleted === true ? [] : [...card.tags],
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

function startHarness(html, handler) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/') || url.pathname === '/cards') {
      handler(req, res);
      return;
    }
    if (url.pathname === '/live' || url.pathname === '/') {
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
      resolveListen({ server, origin: `http://127.0.0.1:${address.port}` });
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
    console.error('no Chromium found: set CORTEX_CHROME to one, or install playwright browsers');
    process.exitCode = 2;
    return;
  }

  const workdir = mkdtempSync(join(tmpdir(), 'cortex-live-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'cortex-live-state-'));
  const profile = mkdtempSync(join(tmpdir(), 'cortex-live-profile-'));
  const debugPort = 9500 + Math.floor(Math.random() * 400);
  const pageFile = join(workdir, 'live.html');
  let built;
  try {
    const output = execFileSync(process.execPath, [TOOL, '--out', pageFile], {
      cwd: REPO,
      encoding: 'utf8',
    });
    const match = /\((\d+) script bytes, SHA-256 ([^)]+)\)/.exec(output);
    built = {
      scriptBytes: match === null ? null : Number(match[1]),
      hash: match === null ? null : match[2],
      pageBytes: readFileSync(pageFile).byteLength,
    };
  } catch (error) {
    console.error(`could not build the live page: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  const html = readFileSync(pageFile, 'utf8');
  const handler = createPlaygroundHandler({
    tiles: [],
    approvalKey: 'live-probe-approval-key',
    store: openQueueFile(join(stateDir, 'queue.json')),
    cards: openCardFile(join(stateDir, 'cards.json'), 'server'),
  });
  const { server, origin } = await startHarness(html, handler);
  const serverCards = async () => {
    const response = await fetch(`${origin}/api/cards`);
    const body = await response.json();
    return cardsOf(body.replica);
  };

  /** Poll an expression in the page until it is truthy. */
  const waitFor = async (connection, expression, label) => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const value = await connection.evaluate(expression).catch(() => false);
      if (value === true) return;
      await sleep(100);
    }
    const text = await connection.evaluate('document.body.innerText').catch(() => '');
    const status = await connection
      .evaluate("document.getElementById('status')?.textContent ?? ''")
      .catch(() => '');
    throw new Error(
      `timed out waiting for ${label}: status ${JSON.stringify(status)}; page ${JSON.stringify(text).slice(0, 300)}`,
    );
  };

  const open = async () => {
    const launched = await launch({ chrome, profile, port: debugPort });
    try {
      await launched.connection.send('Page.navigate', { url: `${origin}/live` });
      await waitReady(launched.connection);
    } catch (error) {
      await launched.close();
      throw error;
    }
    return {
      evaluate: (expression) => launched.connection.evaluate(expression),
      send: (method, params) => launched.connection.send(method, params),
      waitFor: (expression, label) => waitFor(launched.connection, expression, label),
      close: () => launched.close(),
    };
  };

  const checks = [];
  const facts = { tier: null, firstLocal: null, serverBeforeSync: null, finalLocal: null };
  let persistsAcrossRestart = false;
  let converged = false;
  try {
    // ---- first launch: add a card locally, see it stays local, sync it ------------------------
    const first = await open();
    try {
      facts.tier = await first.evaluate("document.body.dataset['tier'] ?? null");
      const initialCount = await first.evaluate(
        "document.getElementById('cards').children.length",
      );
      await first.evaluate(`(() => {
        document.getElementById('card-id').value = 'live-a';
        document.getElementById('card-text').value = 'browser note alpha';
        document.getElementById('card-tags').value = 'live, probe';
        document.getElementById('add').click();
        return true;
      })()`);
      await first.waitFor(
        "document.getElementById('cards').textContent.includes('live-a')",
        'the added card in the list',
      );
      const local = await first.evaluate('window.__liveReplica');
      const serverBefore = await serverCards();
      facts.firstLocal = cardsOf(local);
      facts.serverBeforeSync = serverBefore;
      checks.push({
        name: 'the page opens the IndexedDB tier and starts from an empty card list',
        ok: facts.tier === 'idb' && initialCount === 0,
        detail: JSON.stringify({ tier: facts.tier, initialCount }),
      });
      checks.push({
        name: 'a card added in the page is held by the local vault and not yet on the server',
        ok:
          JSON.stringify(cardsOf(local)) ===
            JSON.stringify([
              { id: 'live-a', text: 'browser note alpha', forgotten: false, tags: ['live', 'probe'] },
            ]) && serverBefore.length === 0,
        detail: JSON.stringify({ local: facts.firstLocal, server: serverBefore }),
      });
      await first.evaluate("document.getElementById('sync').click()");
      await first.waitFor(
        "document.getElementById('report').textContent.startsWith('applied ')",
        'the sync report',
      );
      await first.waitFor(
        "window.__liveReplica.cards.some((card) => card.id === 'live-a')",
        'the synced card in the vault',
      );
      const report = await first.evaluate("document.getElementById('report').textContent");
      const serverAfter = await serverCards();
      checks.push({
        name: 'syncing sends the card to the server and reports the applied card',
        ok:
          /^applied to local \d+, applied to server \d+, conflicts \d+, server cards \d+$/.test(
            report,
          ) &&
          JSON.stringify(serverAfter) === JSON.stringify(facts.firstLocal),
        detail: JSON.stringify({ report, server: serverAfter }),
      });
    } finally {
      await first.close();
    }

    // ---- second launch on the same profile: the row survived the browser process ------------
    const second = await open();
    try {
      const ids = await second.evaluate("window.__liveReplica.cards.map((card) => card.id)");
      facts.afterRestart = ids;
      persistsAcrossRestart = JSON.stringify(ids) === JSON.stringify(['live-a']);
      checks.push({
        name: 'the local vault still holds the card after the browser restarted',
        ok: persistsAcrossRestart,
        detail: JSON.stringify({ ids }),
      });

      // Ask the page about the card it holds: the answer is a cited sentence of that card.
      const ask = async (connection, question, label) => {
        const before = await connection.evaluate('window.__asked ?? 0');
        await connection.evaluate(`(() => {
          document.getElementById('ask-question').value = ${JSON.stringify(question)};
          document.getElementById('ask').click();
          return true;
        })()`);
        await connection.waitFor(
          `(window.__asked ?? 0) > ${String(before)}`,
          label,
        );
        return connection.evaluate('window.__lastAnswer');
      };
      const localAnswer = await ask(second, 'which browser note?', 'the answer about the local card');
      facts.localAnswer = localAnswer;
      checks.push({
        name: 'asking the page answers from the local card and cites its id',
        ok:
          localAnswer?.outcome === 'answered' &&
          localAnswer?.answer === 'browser note alpha' &&
          JSON.stringify(localAnswer?.citations) === JSON.stringify(['live-a']),
        detail: JSON.stringify(localAnswer),
      });

      // ---- import a file in the browser: chunks become deterministic local cards --------------
      const importedFile = join(workdir, 'imported.ttl');
      const importedText = `@prefix ex: <http://example.org/> .
ex:alice a ex:Person ; ex:name "Alice" .
`;
      writeFileSync(importedFile, importedText, 'utf8');
      const reading = await readChunks('imported.ttl', new TextEncoder().encode(importedText));
      const drafts = chunkCards(reading);
      const expectedCards = drafts.cards
        .map((card) => ({
          id: card.id,
          text: card.text,
          forgotten: false,
          tags: [...card.tags],
        }))
        .sort((left, right) => left.id.localeCompare(right.id));
      const nameCard = drafts.cards.find((card) => card.text.includes('ex:name'));
      const localBeforeImport = cardsOf(await second.evaluate('window.__liveReplica'));
      const serverBeforeImport = await serverCards();
      const noChunkCardBefore =
        !localBeforeImport.some((card) => card.id.startsWith('chunk-')) &&
        !serverBeforeImport.some((card) => card.id.startsWith('chunk-'));
      const documentNode = await second.send('DOM.getDocument', { depth: 1 });
      const fileInput = await second.send('DOM.querySelector', {
        nodeId: documentNode.root.nodeId,
        selector: '#import-file',
      });
      await second.send('DOM.setFileInputFiles', {
        files: [importedFile],
        nodeId: fileInput.nodeId,
      });
      await second.evaluate("document.getElementById('import').click()");
      await second.waitFor(
        "document.getElementById('import-status').textContent.startsWith('imported ')",
        'the import status',
      );
      const importStatus = await second.evaluate(
        "document.getElementById('import-status').textContent",
      );
      const localAfterImport = cardsOf(await second.evaluate('window.__liveReplica'));
      const importedLocal = localAfterImport.filter((card) => card.id.startsWith('chunk-'));
      const serverAfterImport = await serverCards();
      facts.imported = { status: importStatus, cards: importedLocal };
      checks.push({
        name: 'importing a file in the browser writes its chunks as deterministic cards',
        ok:
          noChunkCardBefore &&
          importStatus === `imported ${String(expectedCards.length)} of ${String(drafts.total)} chunks` &&
          JSON.stringify(importedLocal) === JSON.stringify(expectedCards),
        detail: JSON.stringify({ importStatus, expectedCards, importedLocal }),
      });
      checks.push({
        name: 'importing a file leaves the server replica unchanged until Sync is pressed',
        ok: JSON.stringify(serverAfterImport) === JSON.stringify(serverBeforeImport),
        detail: JSON.stringify({ serverBefore: serverBeforeImport, serverAfter: serverAfterImport }),
      });

      // The imported cards are local memory the page can answer from before any sync happens.
      const importedAnswer = await ask(
        second,
        'which name',
        'the answer about the imported card',
      );
      facts.importedAnswer = importedAnswer;
      checks.push({
        name: 'asking about an imported card answers from it and cites its id',
        ok:
          importedAnswer?.outcome === 'answered' &&
          importedAnswer?.answer === 'ex:name "Alice"' &&
          Array.isArray(importedAnswer?.citations) &&
          nameCard !== undefined &&
          importedAnswer.citations[0] === nameCard.id,
        detail: JSON.stringify(importedAnswer),
      });

      // Sync sends the imported cards to the server; both replicas end holding them.
      const syncedBeforeImport = await second.evaluate('window.__synced ?? 0');
      await second.evaluate("document.getElementById('sync').click()");
      await second.waitFor(
        `(window.__synced ?? 0) > ${String(syncedBeforeImport)}`,
        'the sync after the import to finish',
      );
      const localAfterImportSync = cardsOf(await second.evaluate('window.__liveReplica'));
      const serverAfterImportSync = await serverCards();
      checks.push({
        name: 'syncing after the import leaves the browser and the server holding the same imported cards',
        ok:
          JSON.stringify(localAfterImportSync) === JSON.stringify(serverAfterImportSync) &&
          JSON.stringify(
            localAfterImportSync.filter((card) => card.id.startsWith('chunk-')),
          ) === JSON.stringify(expectedCards),
        detail: JSON.stringify({
          local: localAfterImportSync,
          server: serverAfterImportSync,
        }),
      });

      // A card written by the server arrives in the browser on the next sync.
      const posted = await fetch(`${origin}/api/cards`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'server-b', text: 'server note beta', tags: ['server'] }),
      });
      const beforeSync = await second.evaluate(
        "window.__liveReplica.cards.some((card) => card.id === 'server-b')",
      );
      await second.evaluate("document.getElementById('sync').click()");
      await second.waitFor(
        "window.__liveReplica.cards.some((card) => card.id === 'server-b')",
        'the server card in the browser vault',
      );
      const localAfterPull = cardsOf(await second.evaluate('window.__liveReplica'));
      const serverAfterPull = await serverCards();
      checks.push({
        name: 'a card written on the server reaches the browser on the next sync',
        ok:
          posted.ok &&
          beforeSync === false &&
          localAfterPull.some((entry) => entry.id === 'server-b') &&
          JSON.stringify(localAfterPull) === JSON.stringify(serverAfterPull),
        detail: JSON.stringify({ beforeSync, local: localAfterPull }),
      });

      // The server card that arrived on sync is now part of what the page can answer from.
      const serverAnswer = await ask(second, 'which server note?', 'the answer about the server card');
      facts.serverAnswer = serverAnswer;
      checks.push({
        name: 'a question about the synced server card is answered and cites it first',
        ok:
          serverAnswer?.outcome === 'answered' &&
          serverAnswer?.answer === 'server note beta' &&
          Array.isArray(serverAnswer?.citations) &&
          serverAnswer.citations[0] === 'server-b',
        detail: JSON.stringify(serverAnswer),
      });

      // Forget a card in the page: the tombstone scrubs the text locally, and sync removes the
      // text on the server too.
      const clicked = await second.evaluate(`(() => {
        const button = document.querySelector('#cards button[data-card-id="live-a"]');
        if (button === null) return false;
        button.click();
        return true;
      })()`);
      await second.waitFor(
        "document.getElementById('cards').textContent.includes('live-a (forgotten)')",
        'the forgotten marker',
      );
      const forgottenLocal = cardsOf(await second.evaluate('window.__liveReplica'));
      const syncedBefore = await second.evaluate('window.__synced ?? 0');
      await second.evaluate("document.getElementById('sync').click()");
      await second.waitFor(
        `(window.__synced ?? 0) > ${String(syncedBefore)}`,
        'the sync after forgetting to finish',
      );
      const finalLocal = cardsOf(await second.evaluate('window.__liveReplica'));
      const finalServer = await serverCards();
      facts.finalLocal = finalLocal;
      facts.finalServer = finalServer;
      checks.push({
        name: 'forgetting in the page scrubs the local text and the server text after sync',
        ok:
          clicked === true &&
          JSON.stringify(forgottenLocal.find((entry) => entry.id === 'live-a')) ===
            JSON.stringify({ id: 'live-a', text: '', forgotten: true, tags: [] }) &&
          JSON.stringify(finalServer.find((entry) => entry.id === 'live-a')) ===
            JSON.stringify({ id: 'live-a', text: '', forgotten: true, tags: [] }) &&
          JSON.stringify(finalServer.find((entry) => entry.id === 'server-b')) ===
            JSON.stringify({
              id: 'server-b',
              text: 'server note beta',
              forgotten: false,
              tags: ['server'],
            }),
        detail: JSON.stringify({ local: finalLocal, server: finalServer }),
      });

      // A forgotten card is filtered out before the question is answered, so it cannot be cited.
      const forgottenAnswer = await ask(second, 'browser alpha', 'the answer after forgetting');
      facts.forgottenAnswer = forgottenAnswer;
      checks.push({
        name: 'a forgotten card is no longer cited by a question',
        ok:
          forgottenAnswer?.outcome === 'no-match' &&
          forgottenAnswer?.answer === null &&
          Array.isArray(forgottenAnswer?.citations) &&
          forgottenAnswer.citations.length === 0,
        detail: JSON.stringify(forgottenAnswer),
      });
      converged = JSON.stringify(finalLocal) === JSON.stringify(finalServer);
      checks.push({
        name: 'the browser and the server end with the same cards',
        ok: converged,
        detail: JSON.stringify({ local: finalLocal, server: finalServer }),
      });
    } finally {
      await second.close();
    }
  } catch (error) {
    console.error(`live probe failed before its checks ran: ${error.message}`);
    process.exitCode = 1;
  } finally {
    server.close();
    rmSync(workdir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.error(
        `note: could not remove the temporary profile ${profile}: ${error.code ?? error}`,
      );
    }
  }

  if (checks.length === 0) return;
  const failures = checks.filter((check) => !check.ok);
  const report = {
    chrome,
    origin,
    built,
    facts,
    checks,
    failures,
    summary: {
      checks: checks.length,
      passed: checks.length - failures.length,
      failed: failures.length,
      persistsAcrossRestart,
      converged,
    },
    note:
      'One run, two Chromium launches on one profile and one origin. The page is built by ' +
      'tools/playground-live.mjs from the built packages and served by the same HTTP server that ' +
      'mounts createPlaygroundHandler, so IndexedDB and POST /api/cards/sync share one origin. ' +
      'Persistence is the second launch reading the row the first wrote; convergence is the ' +
      'browser and server replicas ending equal after the forgotten card is synced.',
  };
  mkdirSync(dirname(RESULTS), { recursive: true });
  writeFileSync(RESULTS, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  for (const check of checks) {
    console.log(`${check.ok ? 'ok  ' : 'FAIL'}  ${check.name}`);
  }
  console.log(
    `${String(report.summary.passed)}/${String(report.summary.checks)} checks passed ` +
      `(persistsAcrossRestart: ${String(persistsAcrossRestart)}, converged: ${String(converged)})`,
  );
  if (failures.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});
