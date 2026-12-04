#!/usr/bin/env node
/**
 * Answer/evidence-shape feasibility gate for C-cards (`03-execution-plan.md` §14.118.1).
 *
 * ## What this exists to decide, before a runner is spent
 *
 * C-cards is the last architecture candidate on the answer-shape axis — the 37–93x prompt
 * contract gap in `MEASURE-COMPETITOR-PAIRING.md` §6, where the competitor hands its reader
 * write-time fact cards and this arm hands it raw transcript turns. C-cards proposes to
 * reformat the SAME delivered turns into dated cards, changing no retrieval, no window,
 * no content, no contract, no reader. Its two registered criteria are:
 *
 *   - criterion 1: full-roster net >= +6 questions;
 *   - criterion 2: >= 3 of 5 preference questions converted.
 *
 * A deterministic render adds no information. So neither criterion can exceed a bound set
 * by the information already present. This tool measures both bounds without a model call:
 *
 *   - criterion 2's bound is the count of preference WRONG answers whose gold was FULLY
 *     delivered. A render can reformat turns that were sent; it cannot conjure a gold turn
 *     the window cut. Partial/absent deliveries are therefore unreachable by construction.
 *   - criterion 1's bound is the oracle gain (`MEASURE-ORACLE-CEILING.md` §7.1): supplying
 *     perfect gold sessions scored +5 questions. A render that keeps the same evidence
 *     cannot beat a perfect-information condition, so a threshold above that is unreachable.
 *
 * The oracle gain is an external, sourced input (default 5), not a number this report can
 * produce; the tool prints its provenance beside the verdict so the claim stays checkable.
 *
 * ## Delivery is decided from carried/total, NEVER from goldTurns text
 *
 * `MEASURE-TWO-WITNESSES` records the defect where `goldOverlap.goldTurns` was read as the
 * delivered set even though `question-record.ts` writes it as "the text of every gold turn,
 * delivered or not". A cut turn is still in that array. This tool uses only the product's
 * own aggregate `carried`/`total`; a missing or zero-total overlap is `unknown`, never `full`.
 *
 * No model, no embedding, no network, no clock: given a report it is byte-identical forever.
 *
 * ## Usage
 *
 *   node tools/answer-shape-audit.mjs --report <report.json> [--json]
 *        [--oracle-gain <n>] [--criterion1-threshold <n>] [--criterion2-threshold <n>]
 *   node tools/answer-shape-audit.mjs --self-test
 */

import { readFileSync } from 'node:fs';

/** Gold substring the preference-route prereg uses to identify the population. */
const PREFERENCE_MARKER = /would prefer/i;

/** Default registered thresholds. Criterion 1 is +6, criterion 2 is 3 of 5 (§14.118.1). */
const DEFAULT_C1 = 6;
const DEFAULT_C2 = 3;
/** Oracle gain from `MEASURE-ORACLE-CEILING.md` §7.1 (C - S = 5 questions, band 1). */
const DEFAULT_ORACLE_GAIN = 5;
const ORACLE_SOURCE = 'MEASURE-ORACLE-CEILING.md §7.1 (run 42500867182 vs 42500412709, C-S=5)';

/**
 * Delivery band of one question's gold, from the product's own carried/total aggregate.
 *
 * 'full'    — total > 0 and every gold turn was carried: a render can reach this question.
 * 'partial' — some but not all gold turns were carried: the missing turn cannot be rendered.
 * 'absent'  — total > 0 and none were carried.
 * 'unknown' — overlap missing, or total <= 0: nothing was measured, and defaulting to full
 *             would manufacture a ceiling. Never counted as reachable.
 *
 * `goldTurns` text is deliberately ignored — see the module docblock.
 *
 * @param {Record<string, any>} question
 * @returns {'full'|'partial'|'absent'|'unknown'}
 */
export function deliveryBand(question) {
  const overlap = question?.goldOverlap;
  if (!overlap) return 'unknown';
  const { carried, total } = overlap;
  if (!Number.isFinite(carried) || !Number.isFinite(total) || total <= 0) return 'unknown';
  if (carried >= total) return 'full';
  if (carried > 0) return 'partial';
  return 'absent';
}

/**
 * Whether a question belongs to the preference population, by the same gold test the
 * `PREREGISTRATION-PREFERENCE-ROUTE.md` uses. Case-insensitive on purpose.
 *
 * @param {Record<string, any>} question
 * @returns {boolean}
 */
export function isPreference(question) {
  return PREFERENCE_MARKER.test(String(question?.groundTruth ?? ''));
}

/**
 * Audit a report against C-cards' two criteria, without any model call.
 *
 * The render ceiling is the number of preference WRONG answers at 'full' delivery. The
 * criterion-2 verdict is reachable iff that ceiling meets the threshold. The criterion-1
 * verdict is reachable iff its threshold does not exceed the sourced oracle gain. The arm
 * is 'closed' only when BOTH criteria are unreachable.
 *
 * @param {Record<string, any>} report
 * @param {{oracleGain?: number, criterion1?: number, criterion2?: number}} options
 */
export function audit(report, options = {}) {
  const oracleGain = options.oracleGain ?? DEFAULT_ORACLE_GAIN;
  const c1 = options.criterion1 ?? DEFAULT_C1;
  const c2 = options.criterion2 ?? DEFAULT_C2;
  const questions = Array.isArray(report?.questions) ? report.questions : [];

  const delivery = { full: 0, partial: 0, absent: 0, unknown: 0 };
  let population = 0;
  let wrong = 0;
  let renderCeiling = 0;

  for (const question of questions) {
    if (!isPreference(question)) continue;
    population += 1;
    if (question.correct !== false) continue;
    wrong += 1;
    const band = deliveryBand(question);
    delivery[band] += 1;
    if (band === 'full') renderCeiling += 1;
  }

  const criterion1 = {
    threshold: c1,
    oracleGain,
    reachable: c1 <= oracleGain,
  };
  const criterion2 = {
    threshold: c2,
    ceiling: renderCeiling,
    reachable: renderCeiling >= c2,
  };
  const verdict = criterion1.reachable || criterion2.reachable ? 'open' : 'closed';

  return {
    questionCount: questions.length,
    preference: { population, wrong },
    delivery,
    renderCeiling,
    criterion1,
    criterion2,
    oracleGain,
    oracleSource: ORACLE_SOURCE,
    verdict,
  };
}

/** Human-readable table. Kept beside the JSON twin so a reader can see the binding bound. */
function renderTable(result) {
  const d = result.delivery;
  return [
    `questions                    ${result.questionCount}`,
    `preference population        ${result.preference.population}`,
    `preference wrong             ${result.preference.wrong}`,
    `  full delivery              ${d.full}`,
    `  partial delivery           ${d.partial}`,
    `  absent delivery            ${d.absent}`,
    `  unknown                    ${d.unknown}`,
    `render ceiling               ${result.renderCeiling}`,
    '',
    `criterion 1  threshold ${result.criterion1.threshold}  oracle ${result.criterion1.oracleGain}` +
      `  reachable ${result.criterion1.reachable}`,
    `  oracle provenance: ${result.oracleSource}`,
    `criterion 2  threshold ${result.criterion2.threshold}  ceiling ${result.criterion2.ceiling}` +
      `  reachable ${result.criterion2.reachable}`,
    '',
    `verdict: ${result.verdict}`,
  ].join('\n');
}

function usage() {
  return (
    'usage: answer-shape-audit.mjs --report <report.json> [--json]\n' +
    '         [--oracle-gain <n>] [--criterion1-threshold <n>] [--criterion2-threshold <n>]\n' +
    '       answer-shape-audit.mjs --self-test\n'
  );
}

/**
 * In-process assertions. Each mutation of the delivery/gate logic must break at least one.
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
  const prefQ = (id, correct, carried, total, goldTurns = true) => ({
    questionId: id,
    groundTruth: 'The user would prefer tea.',
    correct,
    goldOverlap:
      carried === null
        ? undefined
        : { carried, total, ...(goldTurns ? { goldTurns: ['the gold text'] } : {}) },
  });

  eq(deliveryBand(prefQ('a', false, 3, 3)), 'full', 'full');
  eq(deliveryBand(prefQ('a', false, 1, 3)), 'partial', 'partial');
  eq(deliveryBand(prefQ('a', false, 0, 3)), 'absent', 'absent');
  eq(deliveryBand(prefQ('a', false, 0, 2, true)), 'absent', 'text-is-not-delivery');
  eq(deliveryBand(prefQ('a', false, null, null)), 'unknown', 'missing-overlap');
  eq(deliveryBand(prefQ('a', false, 0, 0)), 'unknown', 'zero-total');
  eq(isPreference({ groundTruth: 'I WOULD PREFER this' }), true, 'pref-case');
  eq(isPreference({ groundTruth: 'Business Administration' }), false, 'pref-negative');

  const single = audit({ questions: [prefQ('a', false, 1, 1)] });
  eq(single.delivery, { full: 1, partial: 0, absent: 0, unknown: 0 }, 'one-full');
  eq(single.renderCeiling, 1, 'ceiling-one');
  eq(single.criterion2, { threshold: 3, ceiling: 1, reachable: false }, 'c2-unreachable');
  eq(single.verdict, 'closed', 'verdict-closed');

  const at = audit({ questions: [prefQ('a', false, 1, 1)] }, { oracleGain: 6 });
  const under = audit({ questions: [prefQ('a', false, 1, 1)] }, { oracleGain: 5 });
  eq(at.criterion1.reachable, true, 'c1-boundary-at');
  eq(under.criterion1.reachable, false, 'c1-boundary-under');

  const three = audit({ questions: [0, 1, 2].map((i) => prefQ(`p${i}`, false, 2, 2)) });
  eq(three.criterion2.reachable, true, 'c2-reachable');
  eq(three.verdict, 'open', 'verdict-open');

  const overrode = audit({ questions: [prefQ('a', false, 1, 1)] }, { criterion2: 1 });
  eq(overrode.criterion2.reachable, true, 'threshold-overridable');

  const empty = audit({ questions: [] });
  eq(empty.preference, { population: 0, wrong: 0 }, 'empty-population');
  eq(empty.renderCeiling, 0, 'empty-ceiling');
  eq(empty.verdict, 'closed', 'empty-verdict');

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
    oracleGain: numberArg(argv, '--oracle-gain'),
    criterion1: numberArg(argv, '--criterion1-threshold'),
    criterion2: numberArg(argv, '--criterion2-threshold'),
  });
  process.stdout.write(`${argv.includes('--json') ? JSON.stringify(result, null, 2) : renderTable(result)}\n`);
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
