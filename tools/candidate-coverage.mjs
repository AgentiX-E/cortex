#!/usr/bin/env node
/**
 * I8 stage one, offline: does a deterministic candidate extractor cover the gold anchors on the
 * 94 enumeration questions?
 *
 *     node tools/candidate-coverage.mjs --dataset data/longmemeval_s_cleaned.json [--out <file>] [--json]
 *
 * ## Why this gate exists before any dispatch
 *
 * `docs/07-sota-v4-review-and-plan.md` §I8 registers the candidate-set verdict as a two-stage
 * mechanism and puts a hard gate on the first stage: the extractor has to cover the gold anchors on
 * **at least 90% of the 94 enumeration questions** before a single token is spent on the verdict
 * prompt. The gate is offline by construction -- the check is a containment test over strings that
 * are already in the dataset -- so it costs nothing and can be re-run on every change to the
 * extractor. The falsifier is explicit: below 90%, the anchor is repaired first and the mechanism
 * does not enter the benchmark.
 *
 * ## What the extractor is, and what it is not
 *
 * It is a **deterministic value extractor**, no model and no embedding: numerals (with an optional
 * currency sign, thousands separators, decimal part and a small unit whitelist), quoted spans, and
 * capitalised name spans minus a small stop list. Its candidate values are then collapsed by the
 * product's own `groupCandidateValues` -- value-preserving, so every distinct value survives and
 * only equal keys merge. The extractor is deliberately the simplest thing that could be the first
 * stage: a more elaborate rule would make a reading of "the mechanism works" a reading about a
 * hand-tuned parser instead.
 *
 * It is **not** an item extractor. The plan's failure mode for multi-session enumeration is a
 * list-then-count where the list is the whole of the treatment (`AUDIT-MR-ENUMERATION.md` §1), and
 * the anchors in most of this dataset are **derived** counts and sums that no value in the
 * evidence states literally. A reading below 90% is therefore informative in two directions: it
 * says this value-shaped extractor cannot be the first stage, and it names whether the miss is a
 * derived gold (a count/sum) or a genuinely absent mention.
 *
 * ## What is reported, and why both numbers
 *
 * `coverage` alone would let a permissive extractor pass by returning every token in the corpus;
 * `compression` (median distinct candidates over median offered turns) alone would let a selective
 * extractor pass by returning nothing. `§236.130` already learned this on the same axis: a
 * keyword-only candidate filter compressed 40x and lost the true event, and adding "contains a
 * number" restored recall and destroyed compression. Both numbers are printed together so neither
 * can be quoted without the other.
 *
 * ## What this does not do
 *
 * No model, no network, no clock: the reading is a pure function of the dataset file and the
 * extractor, so re-running it reproduces the JSON byte for byte. It does not read an artifact and
 * does not measure accuracy -- it only answers whether candidate extraction is even capable of
 * containing the gold anchor on this question population.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path, { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  candidateValueKey,
  classifyQuestionShape,
  groupCandidateValues,
} from '../packages/cortex-memory/dist/index.js';

/** A numeral, optionally signed by `$` and optionally followed by one unit the dataset uses. */
const NUMERAL =
  /[$]?[0-9][0-9,]*(?:\.[0-9]+)?(?:\s*(?:hours?|days?|weeks?|months?|years?|minutes?|pages?|times?|%))?/g;

/** A quoted span long enough to be a name rather than an empty pair. */
const QUOTED = /["\u201c]([^"\u201d]{2,80})["\u201d]/g;

/** A capitalised phrase; English sentence-initial function words are dropped after the match. */
const PROPER = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)\b/g;

/**
 * Words that begin a sentence or a clause rather than naming an item.
 *
 * Kept small on purpose: every extra entry is a rule about the language rather than about the
 * measurement, and the only entries here are ones that produced a false anchor on the first run.
 */
const NON_ITEM_HEADS = new Set([
  'I',
  'The',
  'A',
  'An',
  'In',
  'On',
  'At',
  'My',
  'It',
  'We',
  'They',
  'This',
  'That',
  'There',
  'For',
  'To',
  'Of',
  'And',
  'But',
  'So',
  'If',
  'When',
  'What',
  'How',
  'Which',
  'Who',
  'Where',
  'Why',
  'After',
  'Before',
  'Also',
  'Then',
  'Now',
]);

/** Every candidate value a text states, in reading order, with an id that locates it. */
function valuesIn(text, idPrefix) {
  const found = [];
  const push = (value, at) => {
    const key = candidateValueKey(value);
    if (key.length === 0) return;
    found.push({ id: `${idPrefix}:${at}:${found.length}`, value });
  };
  for (const match of text.matchAll(NUMERAL)) push(match[0], 'num');
  for (const match of text.matchAll(QUOTED)) push(match[1], 'q');
  for (const match of text.matchAll(PROPER)) {
    if (!NON_ITEM_HEADS.has(match[1])) push(match[1], 'name');
  }
  return found;
}

/** A median that keeps the sample size beside it, because an even count has no single middle. */
function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The reading over one dataset object.
 *
 * Split out of `main` so the test can drive the same function on a miniature dataset without
 * spawning a process or writing a temporal file: the thing worth testing is the arithmetic, not the
 * CLI's argument parsing.
 */
export function readCoverage(dataset) {
  const multiSession = dataset.filter(
    (entry) => entry.question_type === 'multi-session' && !String(entry.question_id).endsWith('_abs'),
  );
  const enumeration = multiSession.filter(
    (entry) => classifyQuestionShape(entry.question) === 'enumeration',
  );

  const perQuestion = [];
  for (const entry of enumeration) {
    const goldIds = new Set(entry.answer_session_ids);
    const occurrences = [];
    let turns = 0;
    for (let index = 0; index < entry.haystack_sessions.length; index += 1) {
      if (!goldIds.has(entry.haystack_session_ids[index])) continue;
      const session = entry.haystack_sessions[index];
      for (let turn = 0; turn < session.length; turn += 1) {
        turns += 1;
        const text = String(session[turn].content);
        occurrences.push(...valuesIn(text, `${entry.haystack_session_ids[index]}:${turn}`));
      }
    }
    const groups = groupCandidateValues(occurrences);
    const keys = new Set(groups.map((group) => group.key));
    const anchors = valuesIn(String(entry.answer), 'gold');
    const anchorKeys = [...new Set(anchors.map((anchor) => candidateValueKey(anchor.value)))];
    const missing = anchorKeys.filter((key) => !keys.has(key));
    perQuestion.push({
      id: entry.question_id,
      anchors: anchorKeys.length,
      missing: missing.length,
      covered: anchorKeys.length > 0 && missing.length === 0,
      candidates: groups.length,
      turns,
    });
  }

  const covered = perQuestion.filter((row) => row.covered).length;
  const anchorTotal = perQuestion.reduce((sum, row) => sum + row.anchors, 0);
  const anchorHit = perQuestion.reduce((sum, row) => sum + (row.anchors - row.missing), 0);
  const questionCount = perQuestion.length;
  const coverage = questionCount === 0 ? 0 : covered / questionCount;
  const anchorCoverage = anchorTotal === 0 ? 0 : anchorHit / anchorTotal;
  const medianCandidates = median(perQuestion.map((row) => row.candidates));
  const medianTurns = median(perQuestion.map((row) => row.turns));
  return {
    questions: questionCount,
    covered,
    coverage,
    anchorTotal,
    anchorHit,
    anchorCoverage,
    medianCandidates,
    medianTurns,
    compression: medianTurns === 0 ? 0 : medianCandidates / medianTurns,
    gate: coverage >= 0.9,
    misses: perQuestion
      .filter((row) => !row.covered)
      .map((row) => ({ id: row.id, anchors: row.anchors, missing: row.missing })),
  };
}

function parseArgs(argv) {
  const options = {
    dataset: 'data/longmemeval_s_cleaned.json',
    out: null,
    json: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dataset') options.dataset = argv[++index];
    else if (arg.startsWith('--dataset=')) options.dataset = arg.slice('--dataset='.length);
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--json') options.json = true;
    else throw new Error(`unknown argument ${JSON.stringify(arg)}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const dataset = JSON.parse(readFileSync(options.dataset, 'utf8'));
  const reading = {
    what: 'Candidate-extractor coverage on the 94 enumeration questions of LongMemEval-S (MR, non-abstention)',
    tool: 'tools/candidate-coverage.mjs',
    dataset: path.basename(options.dataset),
    ...readCoverage(dataset),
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
      `anchors          : ${reading.anchorHit}/${reading.anchorTotal} (${(reading.anchorCoverage * 100).toFixed(1)}%)`,
      `median candidates: ${reading.medianCandidates} over ${reading.medianTurns} turns (${reading.compression.toFixed(2)})`,
      `gate (>=90%)     : ${reading.gate ? 'pass' : 'fail — repair the anchor first, do not enter the benchmark'}`,
    ].join('\n') + '\n',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
