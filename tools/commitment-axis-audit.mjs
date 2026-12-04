#!/usr/bin/env node
/**
 * Reading-side commitment feasibility gate (`replyRepair=commitment`, §13.334).
 *
 * ## What this exists to decide, without spending a runner
 *
 * The commitment axis re-asks a reply that is a prose refusal. It was dispatched three times
 * and rejected each time:
 *
 *   - E3 (`42539923976`): 15 of 15 prose refusals converted, headline inside the draw spread;
 *   - `43051879550`: 91.35% overall against a registered >= 92.0% gate;
 *   - the same-room pair `42791109966`: +0.25 points, McNemar p = 0.607.
 *
 * The registration (§13.358.6) reads "not adopted" and explicitly owes no fourth dispatch.
 * This tool recomputes that verdict from any report, offline, with no model call: a repair
 * that changes no evidence can at most flip its WRONG targets, so its lift upper bound is
 * `(wrong commitment targets) / N` percentage points. When that bound is below the harness's
 * own resolution, no readout could ever distinguish the repair from noise.
 *
 * ## The three defects this gate pins down
 *
 *   - **purity is not lift.** `reply-shape-census.mjs` prints "worth dispatching" when every
 *     target is wrong (100% purity). E3 proved 100% conversion with no headline movement. The
 *     verdict therefore compares LIFT against resolution, never purity. Purity is reported
 *     beside lift so the reader can see both and not confuse them.
 *   - **population size is not failure count (§13.333).** A target that is already correct
 *     cannot move up. The lift numerator is the WRONG target count, never the population; a
 *     bare decline (ABS, 30/30 correct) contributes zero failures.
 *   - **bare-decline is not a commitment target.** The product classifier routes the ABS
 *     token to `bare-decline`, which `planReplyRepair(raw, 'commitment')` never plans to
 *     repair. Targets come from the product's own classifier and planner, not a copy here.
 *
 * ## Resolution is an external, sourced input
 *
 * The harness spans 0.90 points across three dispatches of one configuration (§13.336.1:
 * 91.95 / 91.65 / 91.05). That number cannot be derived from a single report; the tool
 * defaults to it and prints its provenance beside the verdict, like the oracle gain in
 * `answer-shape-audit.mjs`. A difference at or below the resolution is not a price.
 *
 * No model, no embedding, no network, no clock: given a report it is byte-identical forever.
 *
 * ## Usage
 *
 *   node tools/commitment-axis-audit.mjs --report <report.json> [--json]
 *        [--question-count <n>] [--resolution <points>]
 *   node tools/commitment-axis-audit.mjs --self-test
 */

import { readFileSync } from 'node:fs';
import { classifyReply, planReplyRepair } from '../packages/cortex-memory/dist/reply-repair.js';

/** Harness draw spread, in percentage points, from §13.336.1 (three draws of one config). */
const DEFAULT_RESOLUTION = 0.9;
const RESOLUTION_SOURCE =
  'PREREGISTRATION-CORTEX-MEMORY-ARM.md §13.336.1 (91.95/91.65/91.05, span 0.90 points)';

/**
 * Count the commitment axis's target population from a report, using the PRODUCT's classifier
 * and planner (not a copy). A target is a reply for which `planReplyRepair(raw, 'commitment')`
 * plans a `commitment` repair -- exactly the prose refusals. bare-decline (ABS) and committed
 * answers are counted separately so they cannot be mistaken for targets.
 *
 * `correct` is read from the record, not recomputed: it is the judge's verdict the report's
 * accuracy is built from. A target that is correct cannot move up (§13.333).
 *
 * @param {Record<string, any>[]} questions
 */
export function commitmentCensus(questions) {
  const rows = Array.isArray(questions) ? questions : [];
  let population = 0;
  let wrong = 0;
  let bareDeclines = 0;
  let bareDeclinesWrong = 0;
  for (const question of rows) {
    const raw = question?.rawOutput ?? null;
    const kind = classifyReply(raw);
    if (kind === 'bare-decline') {
      bareDeclines += 1;
      if (question.correct !== true) bareDeclinesWrong += 1;
    }
    const plan = planReplyRepair(raw, 'commitment');
    if (plan.kind === 'commitment') {
      population += 1;
      if (question.correct !== true) wrong += 1;
    }
  }
  return { population, wrong, bareDeclines, bareDeclinesWrong };
}

/**
 * Upper bound on headline movement, in percentage points, from flipping WRONG targets only.
 * The numerator is the wrong count, never the population (§13.333); a correct target is fixed.
 *
 * @param {number} wrongTargets
 * @param {number} questionCount
 */
export function liftCeilingPoints(wrongTargets, questionCount) {
  if (!Number.isFinite(questionCount) || questionCount <= 0) return 0;
  if (!Number.isFinite(wrongTargets) || wrongTargets <= 0) return 0;
  return (100 * wrongTargets) / questionCount;
}

/**
 * Audit the commitment axis against the harness's own resolution.
 *
 * purity  = wrong / population -- the share of targets that are actually losses; reported to
 *           be distinguished from lift, because E3 showed 100% purity with zero movement.
 * lift    = wrong / N -- the most the headline can move even at 100% conversion.
 * verdict = 'open' only when lift EXCEEDS resolution; at or below it, no readout could tell
 *           the repair from one more draw of the same configuration.
 *
 * @param {Record<string, any>} report
 * @param {{questionCount?: number, resolution?: number}} options
 */
export function audit(report, options = {}) {
  const questions = Array.isArray(report?.questions) ? report.questions : [];
  const questionCount = options.questionCount ?? questions.length;
  const resolution = options.resolution ?? DEFAULT_RESOLUTION;
  const census = commitmentCensus(questions);
  const lift = liftCeilingPoints(census.wrong, questionCount);
  const purity = census.population > 0 ? census.wrong / census.population : 0;
  const detectable = lift > resolution;
  return {
    questionCount,
    commitment: census,
    purity,
    liftCeilingPoints: lift,
    resolutionPoints: resolution,
    resolutionSource: RESOLUTION_SOURCE,
    detectable,
    verdict: detectable ? 'open' : 'closed',
  };
}

/** Human-readable table, beside the JSON twin. */
function renderTable(result) {
  const c = result.commitment;
  return [
    `questions                       ${result.questionCount}`,
    `commitment population           ${c.population}`,
    `commitment wrong                ${c.wrong}`,
    `  purity (wrong/population)     ${result.purity.toFixed(4)}`,
    `  bare-decline (excluded)       ${c.bareDeclines} (wrong ${c.bareDeclinesWrong})`,
    `lift ceiling (points)           ${result.liftCeilingPoints.toFixed(4)}`,
    `harness resolution (points)     ${result.resolutionPoints.toFixed(4)}`,
    `  resolution provenance: ${result.resolutionSource}`,
    `detectable (lift > resolution)  ${result.detectable}`,
    '',
    `verdict: ${result.verdict}`,
  ].join('\n');
}

function usage() {
  return (
    'usage: commitment-axis-audit.mjs --report <report.json> [--json]\n' +
    '         [--question-count <n>] [--resolution <points>]\n' +
    '       commitment-axis-audit.mjs --self-test\n'
  );
}

/**
 * In-process assertions. Each mutation of the census/lift/gate must break at least one.
 *
 * @returns {number} exit code
 */
function selfTest() {
  let checks = 0;
  const eq = (a, b, label) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      throw new Error(`self-test ${label}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
    }
    checks += 1;
  };
  const prose = (correct) => ({
    questionId: `prose-${correct}`,
    rawOutput: 'Not specified in the evidence',
    correct,
  });
  const bare = (correct) => ({ questionId: `abs-${correct}`, rawOutput: 'INSUFFICIENT_EVIDENCE', correct });
  const ok = (correct) => ({ questionId: `ok-${correct}`, rawOutput: 'Answer: 42', correct });

  // product classifier routes each shape to its own kind
  const census = commitmentCensus([prose(false), prose(true), bare(false), ok(false)]);
  eq(census.population, 2, 'population-prose-only');
  eq(census.wrong, 1, 'wrong-excludes-correct-target');
  eq(census.bareDeclines, 1, 'bare-counted-separately');
  eq(census.bareDeclinesWrong, 1, 'bare-wrong-tracked');

  // lift numerator is wrong, not population (§13.333)
  eq(liftCeilingPoints(2, 500), 0.4, 'lift-2-of-500');
  eq(liftCeilingPoints(1, 100), 1, 'lift-1-of-100');
  eq(liftCeilingPoints(0, 500), 0, 'lift-zero');
  eq(liftCeilingPoints(2, 0), 0, 'lift-zero-count');
  eq(liftCeilingPoints(-1, 500), 0, 'lift-negative');

  // purity is not lift: 100% purity at 2/500 is still closed
  const pure = audit({ questions: [prose(false), prose(false)] }, { questionCount: 500 });
  eq(pure.purity, 1, 'purity-one');
  eq(pure.liftCeilingPoints, 0.4, 'lift-under-resolution');
  eq(pure.detectable, false, 'not-detectable');
  eq(pure.verdict, 'closed', 'verdict-closed-despite-purity');

  // boundary: lift == resolution is closed (strict >), just above is open
  const at = audit({ questions: [prose(false), prose(false)] }, { questionCount: 500, resolution: 0.4 });
  eq(at.detectable, false, 'boundary-at');
  eq(at.verdict, 'closed', 'boundary-verdict-closed');
  const above = audit({ questions: [prose(false), prose(false)] }, { questionCount: 500, resolution: 0.3 });
  eq(above.detectable, true, 'boundary-above');
  eq(above.verdict, 'open', 'verdict-open');

  // bare-decline population never becomes commitment population
  const onlyBare = audit({ questions: [bare(false), bare(false)] });
  eq(onlyBare.commitment.population, 0, 'bare-not-target');
  eq(onlyBare.commitment.bareDeclines, 2, 'bare-population');
  eq(onlyBare.verdict, 'closed', 'bare-verdict-closed');

  // empty / missing raw
  const empty = audit({ questions: [] });
  eq(empty.commitment, { population: 0, wrong: 0, bareDeclines: 0, bareDeclinesWrong: 0 }, 'empty-census');
  eq(empty.purity, 0, 'empty-purity');
  eq(empty.verdict, 'closed', 'empty-verdict');
  const missing = audit({ questions: [{ questionId: 'x', correct: false }, { questionId: 'y', rawOutput: null, correct: false }] });
  eq(missing.commitment.population, 0, 'missing-raw-not-target');

  process.stdout.write(`self-test ok: ${checks} assertions\n`);
  return 0;
}

function numberArg(argv, flag) {
  const at = argv.indexOf(flag);
  if (at === -1) return undefined;
  const value = Number(argv[at + 1]);
  if (!Number.isFinite(value)) throw new Error(`${flag} needs a finite number`);
  return value;
}

function main(argv) {
  if (argv.includes('--self-test')) return selfTest();
  const reportAt = argv.indexOf('--report');
  if (reportAt === -1 || argv[reportAt + 1] === undefined) {
    process.stderr.write(usage());
    return 2;
  }
  const report = JSON.parse(readFileSync(argv[reportAt + 1], 'utf8'));
  const result = audit(report, {
    questionCount: numberArg(argv, '--question-count'),
    resolution: numberArg(argv, '--resolution'),
  });
  process.stdout.write(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n` : `${renderTable(result)}\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
