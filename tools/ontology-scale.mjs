#!/usr/bin/env node
/**
 * The LUBM-shaped and WatDiv-shaped scale reading, measured against the built kernel.
 *
 * ## What this answers that a unit test cannot
 *
 * A unit test says the generator and the query evaluator are deterministic on a small graph. This
 * says what happens as the graph grows: the index build and the fourteen-query workload stay
 * linear in the quad count — the least-squares R² over four sizes is at least 0.95 — and the
 * answers over the full graph equal the answers over the query-relevant partition slice and over
 * the reassembled graph. Both halves are needed: a curve alone can be linear because it computes
 * the wrong thing, and an answer check alone says nothing about scaling.
 *
 * ## Why this is dispatch-only
 *
 * No model, no embedding, no credential, no download: the shaped generators are deterministic and
 * local, and the reading costs 0 CNY. It runs on the runner (`ontology-scale.yml`) and is printed
 * with its label, because the data is synthetic and shaped like LUBM/WatDiv rather than produced
 * by UBA or by the official WatDiv generator. The published UBA reference counts (LUBM1 82,415,
 * LUBM5 2,224,750 triples) are context, not this reading's triple counts.
 *
 * ## Two gates
 *
 * `--check` compares the deterministic fields (quad counts, per-query row counts and digests)
 * against `tools/ontology-scale-baseline.json` and fails on any drift; then it fails if any
 * answer-equivalence comparison is false or if any linear R² falls below 0.95. `--write`
 * rewrites the deterministic fields only — timings are printed, never stored, because a stored
 * millisecond is a number that changes with the machine.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const BASELINE = join(HERE, 'ontology-scale-baseline.json');

/** The sizes measured for each family, in units of universities or blocks. */
const LUBM_UNITS = [1, 2, 4, 8];
const WATDIV_UNITS = [2, 4, 8, 16];

/** The R² floor the scale gate requires on every measured curve. */
const R2_FLOOR = 0.95;

async function loadCore() {
  const entry = join(REPO, 'packages', 'cortex-core', 'dist', 'ontology', 'index.js');
  if (!existsSync(entry)) throw new Error(`${entry} is missing; run \`pnpm build\` first`);
  return import(pathToFileURL(entry).href);
}

async function loadScale() {
  const entry = join(REPO, 'packages', 'cortex-eval', 'dist', 'ontology-scale.js');
  if (!existsSync(entry)) throw new Error(`${entry} is missing; run \`pnpm build\` first`);
  return import(pathToFileURL(entry).href);
}

function stableAnswers(answers) {
  const out = {};
  for (const answer of answers) out[answer.name] = { rows: answer.rows, digest: answer.digest };
  return out;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildReading(dataset, core, scale, queries) {
  const quads = dataset.quads;
  let indexMs = Number.POSITIVE_INFINITY;
  let index;
  for (let repeat = 0; repeat < 2; repeat += 1) {
    const started = performance.now();
    index = core.indexQuads(quads);
    const elapsed = performance.now() - started;
    if (elapsed < indexMs) indexMs = elapsed;
  }
  let queryMs = Number.POSITIVE_INFINITY;
  let answers;
  for (let repeat = 0; repeat < 2; repeat += 1) {
    const started = performance.now();
    answers = scale.answerQueries(index, queries);
    const elapsed = performance.now() - started;
    if (elapsed < queryMs) queryMs = elapsed;
  }
  return {
    quads: quads.length,
    units: dataset.units,
    indexMs,
    queryMs,
    answers: stableAnswers(answers),
  };
}

function measureFamily(family, unitsList, core, scale) {
  const queries = family === 'lubm' ? scale.LUBM_SHAPED_QUERIES : scale.WATDIV_SHAPED_QUERIES;
  const generator = family === 'lubm' ? scale.generateLubmShaped : scale.generateWatDivShaped;
  const rows = unitsList.map((units) => buildReading(generator(units), core, scale, queries));
  const indexFit = scale.linearFit(rows.map((row) => ({ x: row.quads, y: row.indexMs })));
  const queryFit = scale.linearFit(rows.map((row) => ({ x: row.quads, y: row.queryMs })));
  // The answer-equivalence check builds three indexes and runs the workload three times, so it is
  // measured on the smallest size: it answers "do the slices preserve the answers", not "how fast
  // is a slice", which the index curve already covers.
  const smallest = rows[0];
  const started = performance.now();
  const slice = scale.querySliceReading(generator(unitsList[0]), queries);
  const sliceMs = performance.now() - started;
  const equivalent =
    scale.answersEqual(slice.full, slice.relevantOnly) &&
    scale.answersEqual(slice.full, slice.reassembled) &&
    scale.answersEqual(
      slice.full,
      scale.answerQueries(core.indexQuads(generator(unitsList[0]).quads), queries),
    );
  return { rows, indexFit, queryFit, sliceMs, equivalent, smallest };
}

function printFamily(name, reading) {
  console.log(`\n${name} (synthetic ${name.toUpperCase()}-shaped; not official generator output)`);
  console.log('  units   quads  index ms  query ms');
  for (const row of reading.rows) {
    console.log(
      `  ${String(row.units).padStart(5)} ${String(row.quads).padStart(7)} ${row.indexMs
        .toFixed(1)
        .padStart(9)} ${row.queryMs.toFixed(1).padStart(9)}`,
    );
  }
  console.log(
    `  R2 index ${reading.indexFit.r2.toFixed(4)}  query ${reading.queryFit.r2.toFixed(4)}`,
  );
  console.log(
    `  slice equivalence on ${reading.smallest.units} unit(s): ${
      reading.equivalent ? 'yes' : 'NO'
    } (${reading.sliceMs.toFixed(1)} ms for full + relevant + reassembled)`,
  );
}

function deterministicRecord(name, reading) {
  return {
    family: name,
    units: reading.rows.map((row) => row.units),
    quadCounts: reading.rows.map((row) => row.quads),
    answers: reading.rows.map((row) => row.answers),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const check = args.includes('--check');
  const core = await loadCore();
  const scale = await loadScale();

  const lubm = measureFamily('lubm', LUBM_UNITS, core, scale);
  const watdiv = measureFamily('watdiv', WATDIV_UNITS, core, scale);
  printFamily('lubm', lubm);
  printFamily('watdiv', watdiv);

  const record = {
    generator: 'ontology-scale-shape-v1',
    label:
      'synthetic LUBM-shaped and WatDiv-shaped generators; timings on the runner; R2 gate reads the measured curve',
    lubm: deterministicRecord('lubm', lubm),
    watdiv: deterministicRecord('watdiv', watdiv),
  };
  if (write) {
    writeFileSync(BASELINE, `${JSON.stringify(record, null, 2)}\n`);
    console.log(`\nwrote ${BASELINE}`);
  }
  if (check) {
    if (!existsSync(BASELINE)) throw new Error(`${BASELINE} is missing; run with --write first`);
    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
    let failures = 0;
    if (!sameJson(baseline.lubm, record.lubm)) {
      console.error('lubm deterministic reading drifted from the baseline');
      failures += 1;
    }
    if (!sameJson(baseline.watdiv, record.watdiv)) {
      console.error('watdiv deterministic reading drifted from the baseline');
      failures += 1;
    }
    for (const [name, reading] of [
      ['lubm', lubm],
      ['watdiv', watdiv],
    ]) {
      if (!reading.equivalent) {
        console.error(`${name}: query answers differ across full / relevant / reassembled graphs`);
        failures += 1;
      }
      for (const [curve, fit] of [
        ['index', reading.indexFit],
        ['query', reading.queryFit],
      ]) {
        if (fit.r2 < R2_FLOOR) {
          console.error(`${name}: ${curve} R2 ${fit.r2.toFixed(4)} below ${R2_FLOOR}`);
          failures += 1;
        }
      }
    }
    if (failures > 0) process.exit(1);
    console.log('\nscale reading holds: answers equivalent, R2 >= 0.95');
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
