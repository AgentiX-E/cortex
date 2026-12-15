#!/usr/bin/env node
/**
 * OAEI Conference track harness: score the kernel's alignment zone against a crisp reference.
 *
 * The heavy lifting — conversion of OWL/RDF-XML into `OntologyDocument` values and reference pairs —
 * is `tools/oaei-prepare.py`, because the kernel has no XML parser. This tool reads the converted
 * JSON, calls the tested scorer in `packages/cortex-eval/dist/ontology-oaei.js`, and prints both a
 * readable summary and an optional JSON report.
 *
 * It is deliberately model-free: 0 LLM calls, 0 embeddings and 0 CNY. The workflow that invokes it
 * is dispatch-only, so no benchmark runs on every commit.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const VARIANTS = new Set(['M1', 'M2', 'M3']);

function usage() {
  console.error(
    'usage: node tools/oaei-conference.mjs --input <cases.json> [--variant M1|M2|M3] [--label ra1] [--out report.json]',
  );
}

function parseArgs(argv) {
  const options = { input: null, variant: 'M1', label: 'unspecified', out: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--input' || arg === '--variant' || arg === '--label' || arg === '--out') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      index += 1;
      options[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (options.input === null) throw new Error('--input is required');
  if (!VARIANTS.has(options.variant)) {
    throw new Error(`--variant must be one of M1, M2, M3 (got ${JSON.stringify(options.variant)})`);
  }
  return options;
}

function format(value) {
  return Number(value).toFixed(4);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const modulePath = join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-oaei.js');
  let scorer;
  try {
    scorer = await import(pathToFileURL(modulePath).href);
  } catch (error) {
    throw new Error(`cannot load ${modulePath}; run \`pnpm build\` first: ${error.message}`);
  }
  const dataset = JSON.parse(readFileSync(options.input, 'utf8'));
  if (!Array.isArray(dataset.cases) || dataset.cases.length === 0) {
    throw new Error(`${options.input} has no cases`);
  }
  const report = scorer.scoreOaeiDataset(dataset, options.variant);
  const meta = { reference: options.label, variant: options.variant };
  console.log(
    `oaei conference: reference=${meta.reference} variant=${meta.variant} cases=${report.totals.cases} scored=${report.totals.scored} refused=${report.totals.refused}`,
  );
  for (const row of report.cases) {
    if (!row.ok) {
      console.log(`  ${row.id}: refused (${row.reason})`);
      continue;
    }
    console.log(
      `  ${row.id}: ref=${row.reference} pred=${row.predicted} tp=${row.tp} fp=${row.fp} fn=${row.fn} P=${format(row.precision)} R=${format(row.recall)} F1=${format(row.f1)} logical(violations=${row.logical.violations}, conservative=${row.logical.conservative})`,
    );
  }
  console.log(
    `micro: P=${format(report.micro.precision)} R=${format(report.micro.recall)} F1=${format(report.micro.f1)} F2=${format(report.micro.f2)} F0.5=${format(report.micro.f05)} (tp=${report.micro.tp} fp=${report.micro.fp} fn=${report.micro.fn})`,
  );
  console.log(
    `logical: consistencyViolations=${report.totals.consistencyViolations} nonConservativeCases=${report.totals.nonConservativeCases} leakedEntailments=${report.totals.leakedEntailments} addedEntailments=${report.totals.addedEntailments}`,
  );
  if (options.out !== null) {
    writeFileSync(
      options.out,
      `${JSON.stringify({ tool: 'tools/oaei-conference.mjs', meta, report }, null, 2)}\n`,
      'utf8',
    );
    console.log(`wrote ${options.out}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
