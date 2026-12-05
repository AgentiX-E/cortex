#!/usr/bin/env node
/**
 * Thin per-question adapter for the write-path-slot feasibility gate. It reuses the product's
 * OWN KU stale classifier — `ku-stale-census.mjs`'s `census()` — and copies none of it:
 *
 *   - the stale-twin / undelivered / wrong-value split is the one `MEASURE-KU-STALE.md` reads;
 *   - the Python tool owns the gate arithmetic (population vs registered threshold), and this
 *     file only reports what the product classifier saw in each window.
 *
 * Keeping this file a pure adapter is deliberate: a second copy of the classifier would drift
 * from the product and the gate would then measure a mechanism the product does not ship.
 *
 * Usage: node tools/write-path-slot-probe.mjs <report.json>
 *   -> JSON: the census() object for capability KU.
 *
 * No model, no network, no clock.
 */

import { readFileSync } from 'node:fs';
import { census } from './ku-stale-census.mjs';

function main(argv) {
  const reportPath = argv.find((a) => !a.startsWith('--'));
  if (!reportPath) {
    console.error('usage: write-path-slot-probe.mjs <report.json>');
    process.exitCode = 2;
    return;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (err) {
    console.error(`cannot read report: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  process.stdout.write(JSON.stringify(census(report, 'KU')));
}

main(process.argv.slice(2));
