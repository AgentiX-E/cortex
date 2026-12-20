#!/usr/bin/env node
/**
 * MemoryAgentBench FactConsolidation instrument (L4).
 *
 * Reads the JSON export of the Conflict_Resolution split (`tools/mab-prepare.py` writes it from
 * the HuggingFace parquet), scores every question with the deterministic newest-serial
 * consolidation and its oldest-serial control from `packages/cortex-eval/dist/memory-agent-bench.js`,
 * and prints per-row and pooled exact match / F1. No model is called and nothing is billed.
 *
 * Usage:
 *   node tools/memory-agent-bench.mjs --input conflict-resolution.json [--out report.json]
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);

function usage() {
  console.error('usage: node tools/memory-agent-bench.mjs --input <rows.json> [--out <report.json>]');
}

function parseArgs(argv) {
  const args = { input: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input') args.input = argv[++i] ?? null;
    else if (arg === '--out') args.out = argv[++i] ?? null;
    else {
      usage();
      process.exit(2);
    }
  }
  if (args.input === null) {
    usage();
    process.exit(2);
  }
  return args;
}

function validateRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('input must be a non-empty JSON array of rows');
  }
  return rows.map((row, index) => {
    if (
      typeof row !== 'object' ||
      row === null ||
      typeof row.source !== 'string' ||
      typeof row.context !== 'string' ||
      !Array.isArray(row.questions) ||
      !Array.isArray(row.answers) ||
      row.questions.length !== row.answers.length
    ) {
      throw new Error(`row ${index} is not { source, context, questions[], answers[] }`);
    }
    return {
      source: row.source,
      context: row.context,
      questions: row.questions.map(String),
      answers: row.answers.map((answer) =>
        Array.isArray(answer) ? answer.map(String) : [String(answer)],
      ),
    };
  });
}

function pct(value) {
  return `${(value * 100).toFixed(2)}%`;
}

function printAggregate(label, aggregate) {
  console.log(
    `${label}: exact=${pct(aggregate.accuracy)} (${aggregate.exact}/${aggregate.questions}) ` +
      `f1=${aggregate.meanF1.toFixed(4)} substring=${pct(aggregate.substringAccuracy)}`,
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const modulePath = join(REPO, 'packages/cortex-eval/dist/memory-agent-bench.js');
  const instrument = await import(pathToFileURL(modulePath).href);
  const rows = validateRows(JSON.parse(readFileSync(args.input, 'utf8')));
  const report = instrument.scoreMabDataset(rows);
  for (const row of report.newest.rows) {
    console.log(
      `  ${row.source}: exact=${row.exact}/${row.total} f1=${row.f1.toFixed(4)} ` +
        `substring=${row.substring}/${row.total} parsed=${row.parsedFacts}/${row.totalFacts} ` +
        `misses(no-entity=${row.noEntity} no-cue=${row.noCue} no-path=${row.noPath})`,
    );
  }
  printAggregate('newest sh', report.newest.sh);
  printAggregate('newest mh', report.newest.mh);
  printAggregate('newest all', report.newest.overall);
  printAggregate('oldest sh', report.oldest.sh);
  printAggregate('oldest mh', report.oldest.mh);
  printAggregate('oldest all', report.oldest.overall);
  const payload = {
    tool: 'memory-agent-bench',
    input: args.input,
    meta: {
      rows: rows.length,
      questions: report.newest.overall.questions,
      modelCalls: 0,
      costCny: 0,
    },
    report,
  };
  if (args.out !== null) {
    writeFileSync(args.out, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`wrote ${args.out}`);
  }
}

main().catch((error) => {
  console.error(`memory-agent-bench: ${error.message}`);
  process.exit(1);
});
