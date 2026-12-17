#!/usr/bin/env node
/**
 * OAEI Conference competitor readout: score the published submissions on the same reference.
 *
 * The OAEI 2025 results page publishes the seven systems' alignment files in
 * `conference-track-2025.zip` and distributes the `ra1` reference alignment from the track data
 * page. This tool reads the fixture `tools/oaei-prepare.py` writes with `--submissions`, scores
 * every system with the same `scoreSubmission` function the cortex harness uses, and prints the
 * micro precision, recall and F1 per system for each variant (M1 classes, M2 properties, M3 both).
 *
 * The label is the reference the fixture was converted from. A reading against `ra1` is an
 * instrument reading and is not the official `rar2-M3` table; every row keeps the label so the two
 * are never conflated. The workflow is dispatch-only and calls no model: 0 CNY per run.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const ALL_VARIANTS = ['M1', 'M2', 'M3'];

function usage() {
  console.error(
    'usage: node tools/oaei-competitors.mjs --input <cases.json> [--label ra1] [--variants M1,M2,M3] [--out report.json]',
  );
}

function parseArgs(argv) {
  const options = { input: null, label: 'unspecified', variants: ALL_VARIANTS, out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--input' || arg === '--label' || arg === '--variants' || arg === '--out') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        console.error(`${arg} needs a value`);
        process.exit(1);
      }
      if (arg === '--input') options.input = value;
      else if (arg === '--label') options.label = value;
      else if (arg === '--out') options.out = value;
      else {
        options.variants = value.split(',').map((item) => item.trim());
        if (
          options.variants.length === 0 ||
          options.variants.some((item) => !ALL_VARIANTS.includes(item)) ||
          new Set(options.variants).size !== options.variants.length
        ) {
          console.error('--variants must list distinct M1, M2 or M3 entries');
          process.exit(1);
        }
      }
      index += 1;
      continue;
    }
    console.error(`unknown argument ${arg}`);
    process.exit(1);
  }
  if (options.input === null) {
    console.error('--input is required');
    process.exit(1);
  }
  return options;
}

function format(value) {
  return Number(value).toFixed(4);
}

async function loadScorer() {
  const path = join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-oaei.js');
  return import(pathToFileURL(path).href);
}

function compareSystems(left, right) {
  if (right.micro.f1 !== left.micro.f1) return right.micro.f1 - left.micro.f1;
  if (right.micro.precision !== left.micro.precision) {
    return right.micro.precision - left.micro.precision;
  }
  if (right.micro.recall !== left.micro.recall) return right.micro.recall - left.micro.recall;
  return left.system < right.system ? -1 : left.system > right.system ? 1 : 0;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const fixture = JSON.parse(readFileSync(options.input, 'utf8'));
  if (fixture.submissions === undefined || typeof fixture.submissions !== 'object') {
    console.error('input fixture has no submissions; run tools/oaei-prepare.py with --submissions');
    process.exit(1);
  }
  const scorer = await loadScorer();
  const systems = Object.keys(fixture.submissions).sort();
  if (systems.length === 0) {
    console.error('input fixture lists no submitted systems');
    process.exit(1);
  }
  const meta = { reference: options.label, variants: options.variants };
  console.log(
    `oaei competitors: reference=${meta.reference} variants=${meta.variants.join(',')} systems=${systems.length}`,
  );
  const variants = {};
  for (const variant of options.variants) {
    const rows = systems.map((system) => {
      const report = scorer.scoreSubmission(
        fixture,
        variant,
        system,
        fixture.submissions[system],
      );
      return { system, micro: report.micro, totals: report.totals };
    });
    rows.sort(compareSystems);
    variants[variant] = { systems: rows, ranking: rows.map((row) => row.system) };
    console.log(`variant=${variant}`);
    for (const row of rows) {
      console.log(
        `  ${row.system}: P=${format(row.micro.precision)} R=${format(row.micro.recall)} F1=${format(row.micro.f1)} F2=${format(row.micro.f2)} F0.5=${format(row.micro.f05)} (tp=${row.micro.tp} fp=${row.micro.fp} fn=${row.micro.fn} predicted=${row.micro.predicted} reference=${row.micro.reference} scored=${row.totals.scored}/${row.totals.cases})`,
      );
    }
  }
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify({ tool: 'tools/oaei-competitors.mjs', meta, variants }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
