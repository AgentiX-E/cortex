#!/usr/bin/env node
/**
 * Build the playground's interactive single-file app: capability map, upload reading and the
 * approval pause/resume card, all in one static page with no network permission.
 *
 *     node tools/playground-app.mjs              # print the page to stdout
 *     node tools/playground-app.mjs --out FILE   # write it and report the readings
 *
 * The page is assembled from the same package functions the standalone portal page uses: the
 * capability map is `renderComponent(capabilityMapComponent(tiles))`, the stylesheet is
 * `PORTAL_STYLE`, and the script is the package's own compiled modules bundled for the browser by
 * esbuild. The Content Security Policy names the script by its SHA-256 digest, so the page runs
 * exactly the bundle this tool built and nothing else: no inline handler, no external origin and
 * no `unsafe-inline` script. A file read happens in `file.arrayBuffer()` inside the tab; the page
 * has no way to send it anywhere.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ledgerRows } from './playground-page.mjs';
import {
  PORTAL_STYLE,
  capabilityMapComponent,
  capabilityTiles,
  escapeHtml,
  renderComponent,
} from '../packages/cortex-playground/dist/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const LEDGER = join(REPO, 'docs', 'PRODUCT-CAPABILITY-LEDGER.md');

/**
 * The browser entry, bundled against the compiled package. It is glue only: every decision it
 * shows comes from the tested module functions it imports, so the page has no second rule set.
 */
const CLIENT_SOURCE = `
import {
  EMPTY_APPROVAL_STATE,
  applyApproval,
  escapeHtml,
  foldRun,
  interruptsOf,
  pauseForApproval,
  readUpload,
  renderComponent,
  resumeDecision,
  signApproval,
  uploadComponent,
  validateResume,
} from './packages/cortex-playground/dist/index.js';

const DEMO_KEY = 'portal-demo-key';
const DEMO_HASH = '0'.repeat(64);

function showError(target, message) {
  target.innerHTML = '<p class="pg-error">' + escapeHtml(message) + '</p>';
}

async function handleUpload(input, target) {
  const file = input.files && input.files[0];
  if (!file) {
    target.innerHTML = '';
    return;
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const reading = await readUpload(file.name, bytes);
    const view = renderComponent(uploadComponent(reading));
    target.innerHTML = view.ok
      ? view.html + '<p class="pg-file">' + escapeHtml(reading.fileName) + '</p>'
      : '<p class="pg-error">the extraction view was refused</p>';
  } catch (error) {
    showError(target, error instanceof Error ? error.message : String(error));
  }
}

function handleDecision(decision, target) {
  const events = pauseForApproval({
    threadId: 'portal-thread',
    runId: 'portal-run-1',
    state: { changeSetHash: DEMO_HASH },
    prompt: {
      id: 'portal-approval-1',
      changeSetHash: DEMO_HASH,
      reason: 'portal demo change set',
    },
  });
  const folded = foldRun(events);
  if (!folded.ok) {
    showError(target, 'the run did not fold');
    return;
  }
  const paused = { threadId: folded.threadId, interrupts: interruptsOf(folded) };
  const resumed = validateResume(
    {
      threadId: 'portal-thread',
      resume: [
        {
          interruptId: 'portal-approval-1',
          status: 'resolved',
          payload: { approved: decision === 'approve' },
        },
      ],
    },
    paused,
    new Date().toISOString(),
  );
  if (!resumed.ok) {
    showError(target, 'the resume was refused');
    return;
  }
  const mapped = resumeDecision(resumed.entries[0]);
  const token = signApproval(
    {
      id: 'portal-approval-1',
      changeSetHash: DEMO_HASH,
      actor: 'portal-visitor',
      at: '2026-12-26T00:00:00Z',
      reason: 'portal demo change set',
      decision: mapped,
    },
    DEMO_KEY,
  );
  const first = applyApproval(EMPTY_APPROVAL_STATE, token, DEMO_KEY);
  if (!first.ok) {
    showError(target, 'the approval was refused');
    return;
  }
  const second = applyApproval(first.state, token, DEMO_KEY);
  const replay = second.ok && second.replay;
  const view = renderComponent({
    kind: 'panel',
    props: { title: 'Approval decision' },
    children: [
      {
        kind: 'badge',
        props: {
          text: 'decision: ' + String(mapped),
          tone: mapped === 'approve' ? 'product' : 'gap',
        },
      },
      { kind: 'badge', props: { text: 'replay: ' + String(replay), tone: 'instrument' } },
    ],
  });
  if (!view.ok) {
    showError(target, 'the decision view was refused');
    return;
  }
  target.innerHTML = view.html;
}

const input = document.getElementById('upload-input');
const uploadResult = document.getElementById('upload-result');
if (input && uploadResult) {
  input.addEventListener('change', () => {
    void handleUpload(input, uploadResult);
  });
}
for (const decision of ['approve', 'deny']) {
  const button = document.getElementById(decision);
  const hitlResult = document.getElementById('hitl-result');
  if (button && hitlResult) {
    button.addEventListener('click', () => handleDecision(decision, hitlResult));
  }
}
`;

const APP_STYLE =
  PORTAL_STYLE +
  '.pg-app{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(18rem,1fr));margin:1.5rem 0}' +
  '.pg-card{border:1px solid #d0d7de;border-radius:8px;padding:1rem}' +
  '.pg-card h2{margin-top:0;font-size:1.1rem}' +
  '.pg-lead{color:#57606a}' +
  '.pg-error{color:#b42318}';

async function buildBundle(esbuild) {
  const result = await esbuild.build({
    stdin: { contents: CLIENT_SOURCE, resolveDir: REPO, sourcefile: 'playground-client.js' },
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

async function renderApp() {
  const esbuild = await import('esbuild');
  const rows = ledgerRows(readFileSync(LEDGER, 'utf8'));
  const tiles = capabilityTiles(rows);
  const map = renderComponent(capabilityMapComponent(tiles));
  if (!map.ok) {
    throw new Error(
      `the capability map was refused: ${map.refusals.map((refusal) => refusal.path).join(', ')}`,
    );
  }
  const bundle = await buildBundle(esbuild);
  const hash = createHash('sha256').update(bundle, 'utf8').digest('base64');
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; " +
    `script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`;
  const gated = tiles.filter((tile) => tile.gated).length;
  const note = escapeHtml(
    `Rendered from docs/PRODUCT-CAPABILITY-LEDGER.md: ${String(tiles.length)} ledger rows, ` +
      `${String(gated)} gated. Script: ${String(bundle.length)} bytes, SHA-256 ${hash}.`,
  );
  const html =
    '<!doctype html>\n' +
    '<html lang="en">\n' +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">\n` +
    '<title>Cortex playground</title>\n' +
    `<style>${APP_STYLE}</style>\n` +
    '</head>\n' +
    '<body>\n' +
    '<main class="pg-portal">\n' +
    '<h1>Cortex playground</h1>\n' +
    '<p class="pg-lead">A local portal over cortex-ingestion, the closed component catalogue and ' +
    'the approval token. Files are read in this tab; the page has no network permission.</p>\n' +
    '<section class="pg-app" id="portal-app">\n' +
    '<section class="pg-card" id="upload-card">\n' +
    '<h2>Upload a file</h2>\n' +
    '<p>Decoded in this tab by the built-in cortex-ingestion decoders: csv, tsv, jsonl, markdown, ' +
    'transcript, html.</p>\n' +
    '<input id="upload-input" type="file">\n' +
    '<div id="upload-result" class="pg-result"></div>\n' +
    '</section>\n' +
    '<section class="pg-card" id="hitl-card">\n' +
    '<h2>Human approval</h2>\n' +
    '<p>Pause for approval through the AG-UI run fold, answer the interrupt, check the resume and ' +
    'record the decision once. The demo key lives in this page; a deployment signs on the host.</p>\n' +
    '<button id="approve" type="button">Approve</button>\n' +
    '<button id="deny" type="button">Deny</button>\n' +
    '<div id="hitl-result" class="pg-result"></div>\n' +
    '</section>\n' +
    '</section>\n' +
    `<section class="pg-map">${map.html}</section>\n` +
    `<aside class="pg-notes"><ul><li>${note}</li></ul></aside>\n` +
    '</main>\n' +
    `<script>${bundle}</script>\n` +
    '</body>\n' +
    '</html>\n';
  return { html, tiles: tiles.length, scriptBytes: bundle.length };
}

async function main(argv) {
  const at = argv.indexOf('--out');
  const out = at === -1 ? undefined : argv[at + 1];
  if (at !== -1 && (out === undefined || out.startsWith('--'))) {
    process.stderr.write('usage: node tools/playground-app.mjs [--out FILE]\n');
    return 2;
  }
  const page = await renderApp();
  if (out === undefined) {
    process.stdout.write(page.html);
  } else {
    writeFileSync(resolve(out), page.html, 'utf8');
    process.stdout.write(
      `wrote ${out} (${String(page.tiles)} tiles, ${String(page.scriptBytes)} script bytes)\n`,
    );
  }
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
