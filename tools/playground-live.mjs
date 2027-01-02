#!/usr/bin/env node
/**
 * Build the playground's live dual-store page: memory cards in the browser's IndexedDB vault,
 * synced with a running playground server through `POST /api/cards/sync`.
 *
 *     node tools/playground-live.mjs --out portal-live.html
 *
 * The page is the browser half of the card protocol as a human can use it: add a card, forget a
 * card, press "Sync with server", and watch the browser replica and the server replica converge.
 * "Import file" picks any file the built decoders read: the bytes are decoded in this browser into
 * chunks (`readChunks`), each chunk is mapped to a deterministic card (`chunkCards`) and written to
 * the vault, so the shortest product loop — a file in, memory cards out, no server round trip — is
 * closed without a byte leaving the page. "Ask the memory" runs the package's extractive answerer
 * (`askKnowledge`) over the live cards the page holds, answering with a cited sentence; a
 * forgotten card is filtered out before the answer is computed, so it is neither read nor cited.
 * Nothing on the page decides anything — every card rule comes from the package's own compiled
 * modules (`openCardVault`, `syncCardVault`, `cardSyncTransport`, `webLockPort`, `readChunks`,
 * `chunkCards`), bundled for the browser by esbuild, and every merge is performed by the server's
 * `/api/cards/sync` route and re-merged in the vault.
 *
 * The Content Security Policy pins the inlined script by its SHA-256 digest and permits the network
 * only to the page's own origin (`connect-src 'self'`): the page cannot talk to another origin, and
 * it only runs the bundle this tool built. Serve it from the playground server's origin — `node
 * tools/playground-server.mjs --live portal-live.html` serves it at `/live` — so IndexedDB rows and
 * `/api/cards/sync` share one origin.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PORTAL_STYLE, escapeHtml } from '../packages/cortex-playground/dist/index.js';

/**
 * The browser entry, bundled against the compiled packages. It is glue only: the vault, the sync
 * client and the transport are the tested module functions, so the page has no second rule set.
 */
const CLIENT_SOURCE = `
import {
  askKnowledge,
  chunkCards,
  openCardVault,
  readChunks,
  syncCardVault,
  cardSyncTransport,
  webLockPort,
} from './packages/cortex-playground/dist/index.js';
import { openBrowserStorage } from './packages/cortex-storage/dist/browser/opfs.js';

const DB = 'cortex-playground-live';

const list = document.getElementById('cards');
const status = document.getElementById('status');
const report = document.getElementById('report');
const form = document.getElementById('card-form');
const idInput = document.getElementById('card-id');
const textInput = document.getElementById('card-text');
const tagsInput = document.getElementById('card-tags');
const syncButton = document.getElementById('sync');
const askForm = document.getElementById('ask-form');
const askInput = document.getElementById('ask-question');
const answer = document.getElementById('answer');
const citations = document.getElementById('citations');
const importForm = document.getElementById('import-form');
const importInput = document.getElementById('import-file');
const importStatus = document.getElementById('import-status');

let vault;
let current = { cards: [] };

function showStatus(text) {
  status.textContent = text;
}

function showImportStatus(text) {
  importStatus.textContent = text;
}

function render(replica) {
  current = replica;
  list.textContent = '';
  for (const card of replica.cards) {
    const item = document.createElement('li');
    if (card.deleted === true) {
      item.className = 'pg-forgotten';
      item.textContent = card.id + ' (forgotten)';
    } else {
      const tags = card.tags.length === 0 ? '' : ' [' + card.tags.join(', ') + ']';
      const label = document.createElement('span');
      label.textContent = card.id + ': ' + card.text + tags;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset['cardId'] = card.id;
      button.textContent = 'Forget';
      button.addEventListener('click', () => {
        void forget(card.id);
      });
      item.appendChild(label);
      item.appendChild(button);
    }
    list.appendChild(item);
  }
  window.__liveReplica = replica;
}

async function refresh() {
  const replica = await vault.read();
  render(replica);
  return replica;
}

async function add(id, text, tags) {
  const outcome = await vault.put({ id: id, text: text, tags: tags });
  if (outcome.ok !== true) {
    showStatus('refused: ' + outcome.problems.map((problem) => problem.kind).join(', '));
    return;
  }
  showStatus('Saved card "' + id + '".');
  await refresh();
}

async function importFile(file) {
  if (!file) {
    showImportStatus('refused: no file selected');
    return;
  }
  let reading;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    reading = await readChunks(file.name, bytes);
  } catch (error) {
    showImportStatus('refused: ' + (error && error.message ? error.message : String(error)));
    return;
  }
  if (reading.ok !== true) {
    showImportStatus('refused: ' + reading.refusals.map((refusal) => refusal.reason).join(', '));
    return;
  }
  const drafts = chunkCards(reading);
  let written = 0;
  let refused = 0;
  for (const card of drafts.cards) {
    const outcome = await vault.put({ id: card.id, text: card.text, tags: card.tags });
    if (outcome.ok === true) written += 1;
    else refused += 1;
  }
  const notes = [];
  if (drafts.blank > 0) notes.push(drafts.blank + ' blank skipped');
  if (written < drafts.cards.length) notes.push(refused + ' refused');
  if (drafts.limited) notes.push('limited to ' + drafts.cards.length + ' cards');
  const suffix = notes.length === 0 ? '' : ', ' + notes.join(', ');
  showImportStatus('imported ' + written + ' of ' + drafts.total + ' chunks' + suffix);
  window.__imported = { written: written, total: drafts.total, blank: drafts.blank };
  await refresh();
}

async function forget(id) {
  const outcome = await vault.forget(id);
  if (outcome.ok !== true) {
    showStatus('refused: ' + outcome.problems.map((problem) => problem.kind).join(', '));
    return;
  }
  showStatus(
    outcome.replay === true
      ? 'Card "' + id + '" was already forgotten.'
      : 'Forgot card "' + id + '".',
  );
  await refresh();
}

async function sync() {
  const synced = await syncCardVault(vault, cardSyncTransport(fetch, '/api/cards/sync'));
  report.textContent =
    'applied to local ' + synced.report.appliedToLocal.length +
    ', applied to server ' + synced.report.appliedToRemote.length +
    ', conflicts ' + synced.report.conflicts.length +
    ', server cards ' + synced.server.cards.length;
  showStatus('Synced with the server.');
  await refresh();
  window.__synced = (window.__synced ?? 0) + 1;
}

function ask(question) {
  const passages = current.cards
    .filter((card) => card.deleted !== true)
    .map((card) => ({ id: card.id, text: card.text }));
  const result = askKnowledge(question, passages);
  answer.textContent =
    result.outcome === 'answered' && result.answer !== null
      ? result.answer
      : 'No answer (' + result.outcome + ').';
  citations.textContent =
    result.citations.length === 0 ? '' : 'Citations: ' + result.citations.join(', ');
  window.__lastAnswer = result;
  window.__asked = (window.__asked ?? 0) + 1;
}

async function start() {
  const opened = await openBrowserStorage({
    tiers: ['idb'],
    idbDatabaseName: DB,
    onSecondTab: 'allow',
  });
  document.body.dataset['tier'] = opened.tier;
  vault = openCardVault({
    backend: opened.storage,
    replica: 'browser',
    lock: webLockPort(navigator.locks),
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const id = idInput.value.trim();
    const text = textInput.value;
    const tags = tagsInput.value
      .split(/[,\\s]+/)
      .filter((tag) => tag !== '');
    void add(id, text, tags);
  });
  syncButton.addEventListener('click', () => {
    void sync().catch((error) => {
      showStatus('sync failed: ' + (error && error.message ? error.message : String(error)));
    });
  });
  askForm.addEventListener('submit', (event) => {
    event.preventDefault();
    ask(askInput.value);
  });
  importForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const files = importInput.files;
    void importFile(files && files.length > 0 ? files[0] : undefined);
  });
  await refresh();
  window.__ready = true;
}

void start().catch((error) => {
  showStatus('the demo failed to start: ' + (error && error.message ? error.message : String(error)));
  window.__ready = true;
});
`;

const LIVE_STYLE =
  PORTAL_STYLE +
  '.pg-live{display:grid;gap:1rem;max-width:52rem;margin:1.5rem 0}' +
  '.pg-live form{display:flex;flex-wrap:wrap;gap:0.5rem;align-items:flex-end}' +
  '.pg-live label{display:grid;gap:0.25rem;font-size:0.9rem}' +
  '.pg-live input{padding:0.35rem 0.5rem;border:1px solid #d0d7de;border-radius:6px}' +
  '.pg-live button{padding:0.35rem 0.7rem;border:1px solid #d0d7de;border-radius:6px;background:#f6f8fa;cursor:pointer}' +
  '.pg-live ul{list-style:none;padding:0;display:grid;gap:0.4rem}' +
  '.pg-live li{display:flex;gap:0.6rem;align-items:center;border:1px solid #d0d7de;border-radius:6px;padding:0.4rem 0.6rem}' +
  '.pg-forgotten{color:#57606a;font-style:italic}' +
  '.pg-message{color:#57606a}' +
  '.pg-answer{font-weight:600}';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function buildBundle(esbuild) {
  const result = await esbuild.build({
    stdin: { contents: CLIENT_SOURCE, resolveDir: REPO, sourcefile: 'playground-live.js' },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    logLevel: 'silent',
  });
  const output = result.outputFiles[0];
  if (output === undefined) throw new Error('esbuild produced no script');
  const text = output.text;
  if (text.includes('</script')) {
    throw new Error('the bundle contains a closing script tag and cannot be inlined');
  }
  return text;
}

export async function renderLive() {
  const esbuild = await import('esbuild');
  const bundle = await buildBundle(esbuild);
  const hash = createHash('sha256').update(bundle, 'utf8').digest('base64');
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; " +
    `script-src 'sha256-${hash}'; connect-src 'self'; base-uri 'none'; form-action 'none'`;
  const note = escapeHtml(
    `Script: ${String(bundle.length)} bytes, SHA-256 ${hash}. ` +
      'Cards live in the IndexedDB vault of this browser; Import decodes a file into cards inside ' +
      'the page, Sync merges them with the portal server, and Ask answers a question from the ' +
      'cards the page currently holds.',
  );
  const html =
    '<!doctype html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">\n` +
    '<title>Cortex playground — dual-store memory cards</title>\n' +
    `<style>${LIVE_STYLE}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    '<main class="pg-portal pg-live">\n' +
    '<h1>Dual-store memory cards</h1>\n' +
    '<p class="pg-message">This page keeps one card replica in this browser (IndexedDB) and ' +
    'syncs it with the portal server at <code>/api/cards/sync</code>. Add a card, forget a card, ' +
    'then press Sync: both replicas merge deterministically and the server answers with the ' +
    'converged view.</p>\n' +
    '<form id="card-form">\n' +
    '<label>id <input id="card-id" name="id" required></label>\n' +
    '<label>text <input id="card-text" name="text" required></label>\n' +
    '<label>tags <input id="card-tags" name="tags" placeholder="a, b"></label>\n' +
    '<button id="add" type="submit">Add card</button>\n' +
    '</form>\n' +
    '<p id="status" class="pg-message"></p>\n' +
    '<ul id="cards"></ul>\n' +
    '<p><button id="sync" type="button">Sync with server</button></p>\n' +
    '<p id="report" class="pg-message"></p>\n' +
    '<h2>Import a file into cards</h2>\n' +
    '<p class="pg-message">Pick any file the built decoders read. Its bytes are decoded in this ' +
    'browser: every chunk becomes a card whose id is <code>chunk-&lt;hash&gt;-&lt;n&gt;</code> ' +
    'with the tags <code>extracted</code>, the format and the chunk kind, at most 200 cards per ' +
    'import. Nothing leaves the browser until you press Sync.</p>\n' +
    '<form id="import-form">\n' +
    '<label>file <input id="import-file" type="file" name="file" required></label>\n' +
    '<button id="import" type="submit">Import file</button>\n' +
    '</form>\n' +
    '<p id="import-status" class="pg-message"></p>\n' +
    '<h2>Ask the memory</h2>\n' +
    '<p class="pg-message">Ask runs the built extractive answerer over the live cards in this ' +
    'browser, so the answer is a sentence of a cited card: a forgotten card is neither read nor ' +
    'cited.</p>\n' +
    '<form id="ask-form">\n' +
    '<label>question <input id="ask-question" name="question" required></label>\n' +
    '<button id="ask" type="submit">Ask</button>\n' +
    '</form>\n' +
    '<p id="answer" class="pg-answer"></p>\n' +
    '<p id="citations" class="pg-message"></p>\n' +
    '<p class="pg-message"><a href="/cards">Server card workspace</a></p>\n' +
    `<p class="pg-message">${note}</p>\n` +
    '</main>\n' +
    `<script>${bundle}</script>\n` +
    '</body>\n' +
    '</html>\n';
  return { html, scriptBytes: bundle.length, hash };
}

async function main(argv) {
  const at = argv.indexOf('--out');
  const out = at === -1 ? undefined : argv[at + 1];
  if (out === undefined || out.startsWith('--')) {
    process.stderr.write('usage: node tools/playground-live.mjs --out FILE\n');
    return 2;
  }
  const page = await renderLive();
  writeFileSync(resolve(out), page.html, 'utf8');
  process.stdout.write(
    `wrote ${out} (${String(page.scriptBytes)} script bytes, SHA-256 ${page.hash})\n`,
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
