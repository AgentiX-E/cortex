#!/usr/bin/env node
/**
 * Render the playground's capability-map page from the committed capability ledger.
 *
 *     node tools/playground-page.mjs              # print the page to stdout
 *     node tools/playground-page.mjs --out FILE   # write it and report the tile count
 *
 * The page is the package's `renderPortalPage` over `capabilityTiles`: one badge per ledger row,
 * its tone the ledger state, one panel titled "Cortex capability map". Nothing is recomputed here —
 * the ledger is the authority for every verdict, and the script refuses (exit 1) if the table
 * carries a row the parser cannot read.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { capabilityTiles, renderPortalPage } from '../packages/cortex-playground/dist/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const LEDGER = join(REPO, 'docs', 'PRODUCT-CAPABILITY-LEDGER.md');

/** Parse the numbered ledger table: ten cells per row, the first an integer index. */
export function ledgerRows(markdown) {
  const rows = [];
  for (const line of markdown.split('\n')) {
    if (!/^\|\s*\d+\s*\|/.test(line)) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cells.length !== 10) {
      throw new Error(`ledger row has ${String(cells.length)} cells, expected 10: ${line.slice(0, 80)}`);
    }
    rows.push({
      index: Number(cells[0]),
      capability: cells[1],
      claim: cells[2],
      state: cells[3],
      d1: cells[4],
      d2: cells[5],
      d3: cells[6],
      d4: cells[7],
      callers: cells[8],
      site: cells[9],
    });
  }
  return rows;
}

function main(argv) {
  const at = argv.indexOf('--out');
  const out = at === -1 ? undefined : argv[at + 1];
  if (at !== -1 && (out === undefined || out.startsWith('--'))) {
    process.stderr.write('usage: node tools/playground-page.mjs [--out FILE]\n');
    return 2;
  }
  const rows = ledgerRows(readFileSync(LEDGER, 'utf8'));
  const tiles = capabilityTiles(rows);
  const html = renderPortalPage({
    title: 'Cortex playground — capability map',
    tiles,
    notes: [
      `Rendered from docs/PRODUCT-CAPABILITY-LEDGER.md: ${String(tiles.length)} ledger rows, ${String(
        tiles.filter((tile) => tile.gated).length,
      )} gated.`,
    ],
  });
  if (out === undefined) {
    process.stdout.write(html);
  } else {
    writeFileSync(resolve(out), html, 'utf8');
    process.stdout.write(`wrote ${out} (${String(tiles.length)} tiles)\n`);
  }
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv.slice(2));
}
