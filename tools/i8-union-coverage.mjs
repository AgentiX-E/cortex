#!/usr/bin/env node
/**
 * I8 stage one, third gate: does the union of the deterministic and the model-side candidate lists
 * clear the coverage bar -- and does it still fit the candidate-block budget?
 *
 *     node tools/i8-union-coverage.mjs --dataset data/longmemeval_s_cleaned.json \
 *         --gold tools/i8-item-gold.json --model tools/i8-model-candidates-v2.json \
 *         [--out tools/i8-union-coverage.json] [--json]
 *
 * ## Why a union, and what it is not
 *
 * The two extractors miss different questions: the deterministic one is a clause-span census that
 * returns every candidate it can cut from the gold sessions (44.9x the turns, 41.5% question-level
 * coverage), the model-side one returns four to eight semantically chosen phrases per question
 * (78.7% coverage at 4 candidates). Neither reaches 90% alone. This tool asks whether their union does.
 *
 * It is **a measurement and not a candidate generator**: the union has no selection rule yet, so a
 * union that covers 90% while carrying 1,082 candidates is a statement about the two lists, not a
 * verdict prompt that could be dispatched. Both halves of the gate are reported for that reason --
 * coverage without the block size is the same flattery the earlier gates refused, in reverse.
 *
 * ## The arithmetic
 *
 * `scoreCoverage` from `tools/item-coverage.mjs` -- one copy of the containment rule, the grounding
 * rule and the gate threshold. The deterministic half is `itemCandidatesByQuestion` from the same
 * module, not a copy of its loop. The candidate-block characters are the list as a verdict prompt
 * would carry it (`", "`-joined), the same measure the model-side gate used (`M4`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';

import { itemCandidatesByQuestion, median, scoreCoverage } from './item-coverage.mjs';

/** The thresholds, as registered: coverage is `M3`, the block budget is `M4`. */
export const UNION_GATE = {
  coverage: 0.9,
  medianCandidates: 32,
  medianCandidateChars: 1000,
};

/** The candidate block a verdict prompt would carry for one question. */
export function candidateBlockChars(candidates) {
  return candidates.join(', ').length;
}

/**
 * The median candidate-block size over the annotated questions of one candidate map.
 *
 * Read over the question ids the gold file annotates (the same 94 questions `scoreCoverage` reads),
 * and over the questions where the map has no entry as zero candidates rather than skipping them --
 * a missing list is the cheapest block, and dropping it from the median would price the block higher
 * than it prints.
 */
export function medianBlockChars(gold, candidatesById) {
  const ids = (gold.questions ?? []).map((question) => String(question.id));
  return median(ids.map((id) => candidateBlockChars(candidatesById.get(id) ?? [])));
}

/** One row of the table: coverage and the block budget beside it. */
export function unionRow(name, dataset, gold, candidatesById) {
  const scored = scoreCoverage(dataset, gold, candidatesById);
  const blockChars = medianBlockChars(gold, candidatesById);
  const coverageGate = scored.coverage >= UNION_GATE.coverage;
  const budgetGate =
    scored.medianCandidates <= UNION_GATE.medianCandidates && blockChars <= UNION_GATE.medianCandidateChars;
  return {
    name,
    covered: scored.covered,
    questions: scored.questions,
    coverage: scored.coverage,
    items: scored.items,
    itemCovered: scored.itemCovered,
    itemCoverage: scored.itemCoverage,
    medianCandidates: scored.medianCandidates,
    medianCandidateChars: blockChars,
    coverageGate,
    budgetGate,
    gate: coverageGate && budgetGate,
  };
}

/**
 * The three rows of the gate over one dataset, one gold file and one model-candidate file.
 *
 * Returned as an object so the tool's `--json` output and the test read the same structure; the rows
 * are computed on one copy of `scoreCoverage` each and the union is the concatenation of the two
 * lists, in that order, with no de-duplication -- a duplicate candidate costs characters and changes
 * no containment, and de-duplicating here would make the union's block size a property of this tool
 * rather than of the lists it unions.
 */
export function readUnionCoverage(dataset, gold, modelCandidates) {
  const deterministic = itemCandidatesByQuestion(dataset);
  const model = new Map(
    (modelCandidates.questions ?? []).map((question) => [String(question.id), question.items ?? []]),
  );
  const union = new Map();
  for (const id of deterministic.keys()) {
    union.set(String(id), [...(deterministic.get(id) ?? []), ...(model.get(String(id)) ?? [])]);
  }
  return {
    what: 'I8 stage one, third gate: the union of the deterministic and model-side candidate lists',
    tool: 'tools/i8-union-coverage.mjs',
    gold: 'i8-item-gold.json',
    model: 'i8-model-candidates-v2.json',
    thresholds: UNION_GATE,
    rows: [
      unionRow('deterministic', dataset, gold, deterministic),
      unionRow('model', dataset, gold, model),
      unionRow('union', dataset, gold, union),
    ],
  };
}

function parseArgs(argv) {
  const options = {
    dataset: 'data/longmemeval_s_cleaned.json',
    gold: 'tools/i8-item-gold.json',
    model: 'tools/i8-model-candidates-v2.json',
    out: null,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    const key = argument.replace(/^--/, '');
    if (!(key in options)) throw new Error(`unrecognised argument: ${argument}`);
    options[key] = argv[++index];
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dataset = JSON.parse(readFileSync(resolve(options.dataset), 'utf8'));
  const gold = JSON.parse(readFileSync(resolve(options.gold), 'utf8'));
  const model = JSON.parse(readFileSync(resolve(options.model), 'utf8'));
  const reading = readUnionCoverage(dataset, gold, model);
  if (options.out) writeFileSync(resolve(options.out), `${JSON.stringify(reading, null, 2)}\n`);
  if (options.json) {
    console.log(JSON.stringify(reading, null, 2));
    return;
  }
  for (const row of reading.rows) {
    console.log(
      `${row.name.padEnd(14)} covered ${row.covered}/${row.questions} (${(row.coverage * 100).toFixed(1)}%)  ` +
        `item ${row.itemCovered}/${row.items} (${(row.itemCoverage * 100).toFixed(1)}%)  ` +
        `medianCandidates ${row.medianCandidates}  medianChars ${row.medianCandidateChars}  gate ${row.gate ? 'pass' : 'fail'}`,
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
