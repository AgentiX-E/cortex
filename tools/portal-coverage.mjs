#!/usr/bin/env node
/**
 * Count the portal pages the built `cortex-playground` server answers `200` on `GET`.
 *
 *     node tools/portal-coverage.mjs [--json]
 *
 * Starts the server on an ephemeral port over a temporary queue and card store, requests each documented
 * GET page, and prints how many returned `200`. A page that renders but has no route is not counted: the
 * measurement is a response, not an export. The caller is `tools/acceptance-check.mjs` (and the same
 * helper is wired into `tools/docs-crosscheck.mjs` through `tools/surface-coverage.mjs`).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import {
  openCardFile,
  openProposalFile,
  openQueueFile,
  startPlaygroundServer,
} from '../packages/cortex-playground/dist/node/index.js';

/** The portal's documented GET pages, in navigation order. POST-only routes are exercised by tests. */
export const PORTAL_PAGES = Object.freeze([
  '/',
  '/studio',
  '/vocabulary',
  '/shapes',
  '/okf',
  '/r2rml',
  '/rif',
  '/swrl',
  '/xtm',
  '/clif',
  '/biopax',
  '/ruleml',
  '/wikitext',
  '/dsn',
  '/validate',
  '/chunks',
  '/batch',
  '/batch-convert',
  '/batch-validate',
  '/graph-edit',
  '/cards',
  '/proposals',
  '/sparql',
  '/proactive',
  '/sessions',
]);

const TILE = {
  id: 'cap-1',
  label: 'portal coverage probe',
  state: 'product',
  gated: false,
  checks: { d1: true, d2: true, d3: true, d4: true },
  site: 'packages/cortex-playground/src/node/server.ts',
};

async function measure() {
  const root = mkdtempSync(join(tmpdir(), 'cortex-portal-coverage-'));
  const server = await startPlaygroundServer({
    tiles: [TILE],
    approvalKey: 'portal-coverage-key',
    store: openQueueFile(join(root, 'queue.json')),
    cards: openCardFile(join(root, 'cards.json')),
    proposals: openProposalFile(join(root, 'proposals.json')),
  });
  try {
    const pages = [];
    for (const route of PORTAL_PAGES) {
      const response = await fetch(`${server.url}${route}`);
      await response.arrayBuffer();
      pages.push({ route, status: response.status });
    }
    const ok = pages.filter((page) => page.status === 200).length;
    return { ok, total: PORTAL_PAGES.length, pages };
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const asJson = process.argv.includes('--json');
const reading = await measure();
if (asJson) {
  process.stdout.write(`${JSON.stringify(reading)}\n`);
} else {
  process.stdout.write(`portal coverage: ${reading.ok}/${reading.total} pages answer 200\n`);
  for (const page of reading.pages) {
    process.stdout.write(`  ${String(page.status).padEnd(4)}${page.route}\n`);
  }
}
process.exitCode = reading.ok === reading.total ? 0 : 1;
