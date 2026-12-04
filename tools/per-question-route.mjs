#!/usr/bin/env node
/**
 * Per-question route reachability instrument.
 *
 * ## What this measures, and why it exists
 *
 * ContextStream (96.8% on LongMemEval-S) reports that its reader selects the answering
 * strategy from the question TEXT and never reads the dataset's type label. Cortex routes
 * by capability (`MR`/`TR`/`ABS`/...), which the harness reads from a gold label the product
 * does not have. Before spending a paired runner to replicate that mechanism, this tool
 * answers the cheaper question: **how far can a route be inferred from the text alone?**
 *
 * It is deliberately a LOWER-BOUND instrument. It uses only explicit, human-readable
 * lexical markers (elapsed/order phrases for the temporal route) and refuses to guess
 * everywhere else. A refusal is the honest answer for the four capabilities whose text
 * is indistinguishable: `ABS` in particular is the property "the gold has no answer",
 * which is not a property of the question string at all.
 *
 * No model, no embedding, no network, no clock: given the same report it is byte-identical
 * forever. The readout is a feasibility ceiling for a per-question router, not an accuracy
 * result and not a product change.
 *
 * ## Usage
 *
 *   node tools/per-question-route.mjs --report <report.json> [--json]
 *   node tools/per-question-route.mjs --self-test
 */

import { readFileSync } from 'node:fs';

/**
 * The single capability with a text-only signal: elapsed time and event ordering.
 *
 * Bounded on purpose. `\b` word edges and a 60-char window between "between" and "and"
 * keep a single marker from firing on ordinary enumerations ("how many days I spent on
 * camping trips" is MR, not TR). Every alternative is a phrase a reader would recognise
 * as asking for elapsed/ordered reasoning rather than a listed count.
 */
const TEMPORAL_MARKER =
  /\b(passed between|how long ago|how many (?:days|weeks|months|years) (?:ago|since|passed)|from first to last|in the order from|between .{0,60}? and)\b/i;

/**
 * Infer a capability route from question text alone, or `null` when no honest marker exists.
 *
 * `null` is not "IE" and not "flat": it is the instrument declining, which is the only
 * correct output for ABS (no gold answer), MR/KU (evidence-distribution properties) and
 * plain IE. Returning a default here would manufacture the label the product lacks.
 */
export function inferRouteFromText(question) {
  const text = String(question);
  if (TEMPORAL_MARKER.test(text)) return 'TR';
  return null;
}

/**
 * Score the instrument over a report's questions.
 *
 * A prediction is counted only when the instrument spoke. `covered` is how many questions
 * it spoke on; `precision` is how many of those were right; `absInferred` must stay 0 —
 * if it ever moves, the ABS-decline contract is broken and the tool refuses the reading.
 *
 * `infer` is injectable only so the ABS guard can be tested honestly: a test passes an
 * inferrer that misroutes an ABS question and requires the throw. Production always uses
 * the text-only default; no caller passes a different one.
 */
export function scoreRouteReach(questions, infer = inferRouteFromText) {
  let covered = 0;
  let correct = 0;
  let absInferred = 0;
  const confusion = {};
  for (const q of questions) {
    const predicted = infer(q.question);
    if (predicted === null) continue;
    covered++;
    const gold = q.capability;
    if (predicted === gold) correct++;
    else confusion[`${predicted}->${gold}`] = (confusion[`${predicted}->${gold}`] ?? 0) + 1;
    if (gold === 'ABS') absInferred++;
  }
  if (absInferred !== 0) {
    throw new Error(
      `per-question route instrument inferred ABS on ${absInferred} questions; ABS is ` +
        'the absence of a gold answer and cannot be read from question text',
    );
  }
  const total = questions.length;
  return {
    total,
    covered,
    uncovered: total - covered,
    coverage: total === 0 ? 0 : covered / total,
    correct,
    precision: covered === 0 ? 0 : correct / covered,
    absInferred,
    confusion,
  };
}

function selfTest() {
  const checks = [
    ['elapsed-days marker infers TR', inferRouteFromText('How many days passed between my visit and the concert?') === 'TR'],
    ['how-long-ago marker infers TR', inferRouteFromText('How long ago did I meet my aunt?') === 'TR'],
    ['first-to-last ordering infers TR', inferRouteFromText('Which three events happened in the order from first to last?') === 'TR'],
    ['plain extraction declines', inferRouteFromText('What degree did I graduate with?') === null],
    ['an ABS-looking extraction declines (no label leak)', inferRouteFromText('What is the name of my hamster?') === null],
    ['a count that is not elapsed declines', inferRouteFromText('How many days did I spend on camping trips this year?') === null],
    ['an enumeration with a nearby name declines', inferRouteFromText('How many books did I read with Ann and Bob?') === null],
    [
      'score counts coverage and precision over real labels',
      (() => {
        const r = scoreRouteReach([
          { question: 'How many days passed between A and B?', capability: 'TR' },
          { question: 'What is my degree?', capability: 'IE' },
        ]);
        return r.total === 2 && r.covered === 1 && r.correct === 1 && r.precision === 1;
      })(),
    ],
    [
      'score records a misroute in the confusion map',
      scoreRouteReach([{ question: 'How long ago did it happen?', capability: 'MR' }]).confusion['TR->MR'] === 1,
    ],
    [
      'score refuses a reading that inferred ABS',
      (() => {
        let threw = false;
        try {
          scoreRouteReach([{ question: 'What is the name of my hamster?', capability: 'ABS' }], () => 'TR');
        } catch (err) {
          threw = /inferred ABS/.test(String(err));
        }
        return threw;
      })(),
    ],
    [
      'score reports full coverage when the inferrer speaks on every question',
      (() => {
        const r = scoreRouteReach(
          [
            { question: 'a', capability: 'TR' },
            { question: 'b', capability: 'TR' },
          ],
          () => 'TR',
        );
        return r.covered === 2 && r.uncovered === 0 && r.coverage === 1;
      })(),
    ],
    [
      'score reports partial coverage as a fraction of ALL questions',
      (() => {
        const r = scoreRouteReach(
          [
            { question: 'How long ago did it happen?', capability: 'TR' },
            { question: 'What is my degree?', capability: 'IE' },
          ],
          inferRouteFromText,
        );
        return r.covered === 1 && r.total === 2 && r.coverage === 0.5 && r.uncovered === 1;
      })(),
    ],
    [
      'score handles an empty report without dividing by zero',
      (() => {
        const r = scoreRouteReach([]);
        return r.total === 0 && r.coverage === 0 && r.precision === 0;
      })(),
    ],
  ];
  let failed = 0;
  for (const [name, ok] of checks) {
    if (!ok) {
      failed++;
      console.error(`FAIL ${name}`);
    }
  }
  console.log(`self-test: ${checks.length - failed}/${checks.length} passed`);
  process.exitCode = failed === 0 ? 0 : 1;
}

function readReport(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function main(argv) {
  const args = new Map();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) args.set(argv[i].slice(2), argv[i + 1]?.startsWith('--') ? true : argv[i + 1]);
  }
  if (args.has('self-test')) {
    selfTest();
    return;
  }
  const reportPath = args.get('report');
  if (!reportPath) {
    console.error('usage: per-question-route.mjs --report <report.json> [--json] | --self-test');
    process.exitCode = 2;
    return;
  }
  const report = readReport(reportPath);
  const questions = Array.isArray(report.questions) ? report.questions : [];
  const result = scoreRouteReach(questions);
  if (args.has('json')) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  console.log(`per-question route reach (text-only, lower bound)`);
  console.log(`questions: ${result.total}`);
  console.log(`text-only route signal: ${result.covered}/${result.total} (${pct(result.coverage)})`);
  console.log(`no text-only signal (incl. all ABS): ${result.uncovered}/${result.total} (${pct(1 - result.coverage)})`);
  console.log(`precision on covered: ${result.correct}/${result.covered} (${pct(result.precision)})`);
  console.log(`ABS inferred: ${result.absInferred} (must be 0)`);
  const mis = Object.entries(result.confusion)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ');
  console.log(`misroutes: ${mis || 'none'}`);
}

main(process.argv.slice(2));
