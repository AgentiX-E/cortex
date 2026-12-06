#!/usr/bin/env node
/**
 * Census of numeric questions in a benchmark artifact: which shape each one is, how it failed, and
 * whether the evidence needed to answer it was delivered at all.
 *
 *     node tools/numeric-census.mjs --report <report.json> [--json]
 *     node tools/numeric-census.mjs --self-test
 *
 * ## Why this exists
 *
 * `04-execution-tracking-report.md` §236.123 proposed a "third numeric axis" from a hand count of one
 * artifact: five refused questions, four of them claimed to be `direct-value`/`relational`, from which
 * it followed that a shape-aware contract would recover three of the five and cross Synap on MR. The
 * count was made by eye, against a four-class vocabulary the product does not have, and three of the
 * five are `enumeration` under the classifier the arm actually ships (`classifyAggregationKind`,
 * re-exported here rather than reimplemented, because two classifiers is how a reach report comes to
 * describe the dispatcher).
 *
 * This tool makes that census mechanical and repeatable: one row per numeric question, the shape the
 * shipped classifier gives it, the verdict the artifact recorded, and the two facts a reader needs
 * before proposing a repair -- was the gold delivered (`carried/total`, never inferred from text) and
 * is the gold's own literal present in the delivered window.
 *
 * ## What it will not claim
 *
 * A shape-aware prompt cannot recover a value whose operand was never delivered. So the tool reports
 * the population each candidate repair could reach, and refuses to print a "recoverable" count that is
 * larger than the questions where the needed text was in front of the reader:
 *
 *   - `N1` -- refused questions by shape. A repair aimed at `derivation` reaches only the derivation
 *     ones, and the number is the ceiling of that repair, not a forecast.
 *   - `N2` -- of the refused questions, the ones whose gold literal appears **in the turns the gold
 *     annotation named**. This is the upper bound of any contract that asks the reader to quote rather
 *     than compute. It is counted over the annotation and not over the window, because a literal
 *     anywhere in a 48,000-character window is a fact about the window's length. `d905b33f` is the
 *     case: its `20%` is a jeans discount code, and the book's evidence is `$30` and `$24`, which is a
 *     computation.
 *   - `N3` -- of the wrong questions with full gold delivery, the ones that are `enumeration`. These are
 *     the reader-side residue: the evidence was there, the reader counted or summed it wrong, so the
 *     repair is a counting contract and not a retrieval one.
 *
 * ## Delivery is `carried/total`, never the text of `goldTurns`
 *
 * `MEASURE-TWO-WITNESSES` recorded a defect where `goldTurns` -- documented as "every gold turn,
 * delivered or not" -- was read as the delivered set. A record with `carried: 0` and a populated
 * `goldTurns` must read `absent`. The literal search runs twice, and the two answers are kept apart:
 * `literalDelivered` asks the window the reader was shown, `literalInGoldTurns` asks the annotation.
 * Only the second is a ceiling on a quotation repair; the first is a diagnostic that a long window can
 * satisfy for a reason unrelated to the question.
 *
 * No model, no embedding, no network, no clock: given a report this tool is byte-identical forever.
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { classifyAggregationKind } from '../packages/cortex-eval/dist/index.js';

/** Numbers with an optional unit, as golds write them: `$3,750`, `20%`, `5 days`, `1,998`. */
const NUMERIC = /\d/;

/**
 * Whether `needle` appears in `haystack` with digit boundaries on both sides.
 *
 * Both sides are stripped of `$` and thousands separators first, so `$3,750` finds `3750` in
 * `I raised $3750`, and `1,998` finds `1998`. The boundary check is what keeps a gold of `3` from
 * matching the `3` inside `350` or `3750` -- the failure a naive `includes` makes on every short gold.
 */
export function literalIn(haystack, needle) {
  const plain = (text) => text.replace(/[$,\u00a0]/g, '');
  const target = plain(needle).trim();
  if (target.length === 0) return false;
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A digit or letter adjacent to the literal is part of a larger token, so it does not count.
  const bounded = new RegExp(`(?<![\\w.])${escaped}(?![\\w])`, 'i');
  return bounded.test(plain(haystack));
}

/**
 * The value phrases a gold answer offers, for a quote to satisfy any of them.
 *
 * Golds are not all one number: `5 days. 6 days (including the last day) is also acceptable.` gives two
 * acceptable answers inside a sentence, and `I viewed four properties ...` spells its number in words
 * and offers none. Matching the whole sentence against a window would fail every multi-value gold, so
 * this extracts the value phrases -- a number with an optional sign, unit or thousands separator -- and
 * the literal test runs per phrase.
 */
export function goldAlternatives(gold) {
  const VALUE = /[$]?\d[\d,]*(?:\.\d+)?\s*(?:%|days?|hours?|weeks?|months?|years?|minutes?|seconds?|miles?|km|dollars?|times?|pages?)?/g;
  const found = String(gold).match(VALUE) ?? [];
  return [...new Set(found.map((value) => value.trim()).filter((value) => NUMERIC.test(value)))];
}

/** How the artifact recorded the answer: a value, a refusal, or nothing at all. */
export function verdictOf(question) {
  const answer = question.answer;
  const raw = String(question.rawOutput ?? '');
  if (answer === null || answer === undefined || String(answer).trim() === '') {
    return /INSUFFICIENT_EVIDENCE|insufficient evidence/i.test(raw) ? 'refused' : 'empty';
  }
  if (/INSUFFICIENT_EVIDENCE/i.test(String(answer))) return 'refused';
  return 'answered';
}

/** Delivery of the gold evidence, as the product's own aggregate reports it. */
export function coverageOf(question) {
  const overlap = question.goldOverlap ?? {};
  const total = overlap.total;
  const carried = overlap.carried;
  if (typeof total !== 'number' || total === 0) return 'unknown';
  if (typeof carried !== 'number') return 'unknown';
  if (carried === 0) return 'absent';
  return carried === total ? 'full' : 'partial';
}

/**
 * The delivered window, as the reader saw it, with each turn's timestamp prefix removed.
 *
 * The prefix is `[2023/05/27 (Sat) 11:16] user:`. Leaving it in makes every small gold find a home:
 * `a1cc6108`'s gold is `11` and the window is full of `11:16`, so a boundary test passes on a clock
 * reading. A timestamp is not evidence about the user's age, and the strip is what keeps `N2` from
 * counting clocks as answers. A question whose gold IS a time is below this tool's resolution and is
 * reported as `literal=false` rather than guessed at.
 */
function deliveredText(question) {
  const turns = question.turns ?? [];
  return turns
    .map((turn) => (typeof turn === 'string' ? turn : turn.text ?? ''))
    .map((text) => text.replace(/^\[[^\]]*\]\s*/, ''))
    .join('\n');
}

/**
 * The turns the gold annotation named, with the same timestamp strip.
 *
 * This is the **second** delivery witness, and it is deliberately not the first. `coverage` reads
 * `carried/total` because `goldTurns` lists every annotated turn whether or not it was delivered --
 * `MEASURE-TWO-WITNESSES` recorded that. Here the annotation is used for the one question it can
 * answer: *did the evidence the annotation names itself carry the gold literal?* A refusal there is
 * a quotation question, because the reader had a sentence stating the answer and declined anyway.
 */
function goldTurnText(question) {
  const turns = question.goldOverlap?.goldTurns ?? [];
  return turns
    .map((turn) => (typeof turn === 'string' ? turn : turn.text ?? ''))
    .map((text) => text.replace(/^\[[^\]]*\]\s*/, ''))
    .join('\n');
}

/** One row per numeric question. */
export function censusRow(question) {
  const gold = String(question.groundTruth ?? '');
  const delivered = deliveredText(question);
  const deliveredGoldTurns = goldTurnText(question);
  const alternatives = goldAlternatives(gold);
  return {
    questionId: question.questionId,
    capability: question.capability,
    shape: classifyAggregationKind(question.question ?? ''),
    verdict: verdictOf(question),
    correct: question.correct === true,
    coverage: coverageOf(question),
    gold,
    literalDelivered: alternatives.some((alternative) => literalIn(delivered, alternative)),
    literalInGoldTurns: alternatives.some((alternative) => literalIn(deliveredGoldTurns, alternative)),
  };
}

/**
 * The three populations, counted from rows.
 *
 * Each is a ceiling for one candidate repair and is printed with the population it is a count of, so a
 * reader cannot read `N1` as a forecast. `N3` deliberately counts only `full` coverage: a wrong answer
 * whose gold was cut is a retrieval finding, and adding it to a counting contract's ceiling is the
 * arithmetic §236.123 got wrong.
 *
 * `N2` reads `literalInGoldTurns` and not `literalDelivered`. The first version of this tool read the
 * window, and `d905b33f` made that reading false: its `20%` is a jeans discount code three sessions
 * away from the book, so the window said "delivered" for a question whose evidence had to be computed.
 * Under the correct reading `N2` is **0**: none of the six refusals is a quotation question, which is
 * what §236.124 found by reading each one.
 */
export function populationsOf(rows) {
  const numeric = rows.filter((row) => NUMERIC.test(row.gold));
  const wrong = numeric.filter((row) => !row.correct);
  const refused = wrong.filter((row) => row.verdict === 'refused');
  return {
    numeric: numeric.length,
    wrong: wrong.length,
    refused: refused.length,
    N1: refused.filter((row) => row.shape === 'derivation').length,
    N2: refused.filter((row) => row.literalInGoldTurns).length,
    N3: wrong.filter((row) => row.shape === 'enumeration' && row.coverage === 'full').length,
  };
}

/** Rows grouped for the printed table: shape × verdict. */
export function shapeVerdictTable(rows) {
  const table = new Map();
  for (const row of rows.filter((entry) => NUMERIC.test(entry.gold))) {
    const key = `${row.shape}/${row.correct ? 'correct' : row.verdict}`;
    table.set(key, (table.get(key) ?? 0) + 1);
  }
  return [...table.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function selfTest() {
  const assert = (condition, message) => {
    if (!condition) throw new Error(`self-test: ${message}`);
  };
  // A digit inside a longer token is not the literal: this is `46a3abf7`'s failure.
  assert(!literalIn('at 2023/05/20 08:23 user: hi', '3'), 'digit boundary');
  assert(literalIn('I raised $3,750 for charity', '$3,750'), 'currency normalization');
  assert(literalIn('we ran 1,998 metres', '1998'), 'thousands separator');
  assert(literalIn('got it for $24 after a discount', '24'), 'bare number');
  assert(!literalIn('the sale was 3% off', '30%'), 'percent must match with its sign');
  // Alternatives are split, and a parenthetical is not an alternative.
  assert(
    goldAlternatives('5 days. 6 days (including the last day) is also acceptable.').length === 2,
    'gold alternatives',
  );
  // Verdicts.
  assert(verdictOf({ answer: null, rawOutput: 'x INSUFFICIENT_EVIDENCE' }) === 'refused', 'refused');
  assert(verdictOf({ answer: '7', rawOutput: 'x' }) === 'answered', 'answered');
  assert(verdictOf({ answer: '', rawOutput: 'nothing' }) === 'empty', 'empty');
  // Coverage: `carried: 0` is absent even with a populated annotation.
  assert(
    coverageOf({ goldOverlap: { carried: 0, total: 18, goldTurns: ['a'] } }) === 'absent',
    'absent',
  );
  assert(coverageOf({ goldOverlap: { carried: 3, total: 3 } }) === 'full', 'full');
  assert(coverageOf({}) === 'unknown', 'unknown');
  // Populations count from rows, and N3 needs full delivery. N2 reads the annotation, not the window:
  // the row below carries `literalDelivered: true` and `literalInGoldTurns: false` on purpose, which is
  // `d905b33f` -- a literal in the window, no literal in the gold turns, so not a quotation question.
  const rows = [
    {
      gold: '11',
      correct: false,
      verdict: 'refused',
      shape: 'derivation',
      coverage: 'partial',
      literalDelivered: true,
      literalInGoldTurns: false,
    },
    {
      gold: '2',
      correct: false,
      verdict: 'answered',
      shape: 'enumeration',
      coverage: 'full',
      literalDelivered: true,
      literalInGoldTurns: false,
    },
    {
      gold: 'no number',
      correct: true,
      verdict: 'answered',
      shape: 'enumeration',
      coverage: 'full',
      literalDelivered: false,
      literalInGoldTurns: false,
    },
  ];
  const populations = populationsOf(rows);
  assert(populations.numeric === 2, 'numeric count');
  assert(populations.N1 === 1, 'N1');
  assert(populations.N2 === 0, 'N2');
  assert(populations.N3 === 1, 'N3');
  process.stdout.write('numeric-census self-test: ok\n');
}

function main(argv) {
  if (argv.includes('--self-test')) {
    selfTest();
    return 0;
  }
  const at = argv.indexOf('--report');
  if (at === -1 || argv[at + 1] === undefined) {
    process.stderr.write('usage: node tools/numeric-census.mjs --report <report.json> [--json]\n');
    return 2;
  }
  const report = JSON.parse(readFileSync(argv[at + 1], 'utf8'));
  const questions = report.questions ?? [];
  const rows = questions.map(censusRow);
  const populations = populationsOf(rows);
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ rows, populations }, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`numeric questions: ${populations.numeric}  wrong: ${populations.wrong}  refused: ${populations.refused}\n`);
  for (const [key, count] of shapeVerdictTable(rows)) {
    process.stdout.write(`  ${key.padEnd(24)} ${String(count).padStart(4)}\n`);
  }
  process.stdout.write(
    `\nN1 derivation among refused: ${populations.N1}\n` +
      `N2 refused with the gold literal in the gold turns: ${populations.N2}\n` +
      `N3 enumeration wrong with full gold delivery: ${populations.N3}\n`,
  );
  for (const row of rows.filter((entry) => !entry.correct && NUMERIC.test(entry.gold))) {
    process.stdout.write(
      `\n  ${row.questionId}  ${row.shape}  ${row.verdict}  coverage=${row.coverage}  literal=${row.literalDelivered}  inGold=${row.literalInGoldTurns}  gold=${row.gold}\n`,
    );
  }
  return 0;
}

// Guarded so the pure functions above can be imported without a run: an unguarded call would print the
// usage line and exit 2 on every `import`, and the shape of that bug is a reader who trusts the exit code.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
