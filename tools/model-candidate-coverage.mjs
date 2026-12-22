#!/usr/bin/env node
/**
 * I8 stage one, second gate: does the model-side candidate extractor clear the pre-registered gate?
 *
 *     node tools/model-candidate-coverage.mjs --dataset data/longmemeval_s_cleaned.json \
 *         --gold tools/i8-item-gold.json --candidates tools/i8-model-candidates.json \
 *         [--out tools/model-candidate-coverage-reading.json] [--json]
 *
 * ## What it reads
 *
 * `tools/i8-model-candidates.json` (produced by `tools/i8-model-candidates.mjs`, pre-registered in
 * `docs/PREREGISTRATION-I8-MODEL-CANDIDATES.md`) and the gold item names from
 * `tools/i8-item-gold.json`. The containment rule is `scoreCoverage` in `tools/item-coverage.mjs` --
 * the same function the deterministic gate used -- so the two candidate generators are compared on one
 * copy of "what counts as covered".
 *
 * ## The five gates, fixed before the dispatch
 *
 * | gate | reading | threshold |
 * | --- | --- | --- |
 * | M1 | parse rate over the 94 questions | >= 95% and 94 records |
 * | M2 | replies over the 32-item cap | <= 5% |
 * | M3 | question-level coverage of grounded gold items | >= 90% |
 * | M4 | candidate block size: median items <= 32 and median characters <= 1,000 | both |
 * | M5 | completion and budget: complete, failed 0, stopped 0, spent <= budget | all |
 *
 * M4 is the compression half of the gate, printed beside coverage for the same reason the earlier gates
 * printed both: a list that returns everything covers everything, and a list that returns nothing is
 * maximally compressed. The characters are the candidate block as a verdict prompt would carry it
 * (`", "`-joined), not the raw reply.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path, { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { median, scoreCoverage } from './item-coverage.mjs';

/** The thresholds, as registered. Exported so the tests assert the same numbers the gate uses. */
export const MODEL_GATE = {
  minParseRate: 0.95,
  maxOverCapRate: 0.05,
  minCoverage: 0.9,
  maxMedianCandidates: 32,
  maxMedianCandidateChars: 1000,
};

/**
 * The reading over one dataset, one gold file and one candidate file.
 *
 * Split out of `main` so a test can drive the arithmetic on a miniature corpus. `complete` is read
 * from `meta`, not inferred: a file that stopped on its budget must not be scored as a full run even
 * when the questions it did answer look fine.
 */
export function readModelCoverage(dataset, gold, candidates) {
  const questions = Array.isArray(candidates.questions) ? candidates.questions : [];
  const meta = candidates.meta ?? {};
  const byId = new Map(questions.map((question) => [String(question.id), question]));
  const candidatesById = new Map(
    questions.map((question) => [
      String(question.id),
      question.parseOk ? (question.items ?? []).map((item) => String(item)) : [],
    ]),
  );
  const scored = scoreCoverage(dataset, gold, candidatesById);
  const total = questions.length;
  const parsed = questions.filter((question) => question.parseOk === true).length;
  const overCap = questions.filter((question) => question.overCap === true).length;
  const itemCounts = questions.map((question) => (question.parseOk ? (question.items ?? []).length : 0));
  const chars = questions.map((question) =>
    question.parseOk
      ? (question.candidateChars ?? (question.items ?? []).join(', ').length)
      : 0,
  );
  // Questions the gold file enumerates but the candidate file never answered count as missing records:
  // a partial run cannot pass M1 on the strength of the questions it happened to answer.
  const goldQuestions = Array.isArray(gold.questions) ? gold.questions.length : total;
  const recordsComplete = total === goldQuestions && scored.questions === goldQuestions && byId.size === total;
  const parseRate = total === 0 ? 0 : parsed / total;
  const overCapRate = total === 0 ? 0 : overCap / total;
  const medianCandidates = median(itemCounts);
  const medianCandidateChars = median(chars);
  const budget = typeof meta.budgetCny === 'number' ? meta.budgetCny : 0;
  const spent = typeof meta.spentCny === 'number' ? meta.spentCny : 0;
  const criteria = {
    M1: recordsComplete && parseRate >= MODEL_GATE.minParseRate,
    M2: overCapRate <= MODEL_GATE.maxOverCapRate,
    M3: scored.coverage >= MODEL_GATE.minCoverage,
    M4:
      medianCandidates <= MODEL_GATE.maxMedianCandidates &&
      medianCandidateChars <= MODEL_GATE.maxMedianCandidateChars,
    M5:
      meta.complete === true &&
      meta.failedCalls === 0 &&
      meta.budgetStopped === 0 &&
      spent <= budget,
  };
  return {
    what: 'Model-side candidate coverage against the annotated gold item names on the 94 enumeration questions of LongMemEval-S (MR, non-abstention)',
    tool: 'tools/model-candidate-coverage.mjs',
    goldRun: gold.runId ?? gold.meta?.runId ?? null,
    candidatesRun: candidates.runId ?? meta.runId ?? null,
    model: meta.model ?? null,
    ...scored,
    parsed,
    parseRate,
    overCap,
    overCapRate,
    medianCandidateChars,
    criteria,
    gate: Object.values(criteria).every(Boolean),
  };
}

function parseArgs(argv) {
  const options = {
    dataset: 'data/longmemeval_s_cleaned.json',
    gold: 'tools/i8-item-gold.json',
    candidates: 'tools/i8-model-candidates.json',
    out: null,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dataset') options.dataset = argv[++index];
    else if (arg === '--gold') options.gold = argv[++index];
    else if (arg === '--candidates') options.candidates = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--json') options.json = true;
    else throw new Error(`unknown argument ${JSON.stringify(arg)}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dataset = JSON.parse(readFileSync(options.dataset, 'utf8'));
  const gold = JSON.parse(readFileSync(options.gold, 'utf8'));
  const candidates = JSON.parse(readFileSync(options.candidates, 'utf8'));
  const reading = {
    ...readModelCoverage(dataset, gold, candidates),
    dataset: path.basename(options.dataset),
    gold: path.basename(options.gold),
    candidates: path.basename(options.candidates),
  };
  if (options.out !== null) writeFileSync(options.out, `${JSON.stringify(reading, null, 2)}\n`);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(reading, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    [
      `questions        : ${reading.questions}`,
      `covered          : ${reading.covered} (${(reading.coverage * 100).toFixed(1)}%)`,
      `items            : ${reading.itemCovered}/${reading.items} (${(reading.itemCoverage * 100).toFixed(1)}%)`,
      `parse / over cap : ${(reading.parseRate * 100).toFixed(1)}% / ${(reading.overCapRate * 100).toFixed(1)}%`,
      `median candidates: ${reading.medianCandidates} (chars ${reading.medianCandidateChars}) over ${reading.medianTurns} turns (${reading.compression.toFixed(2)})`,
      `criteria         : ${Object.entries(reading.criteria)
        .map(([name, passed]) => `${name}=${passed ? 'pass' : 'fail'}`)
        .join(' ')}`,
      `gate             : ${reading.gate ? 'pass — register I8 stage two separately' : 'fail — gate stays closed'}`,
    ].join('\n') + '\n',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
