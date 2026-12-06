#!/usr/bin/env node
/**
 * Zero-cost feasibility probe for issue #1's gate 2 (the reachability of a
 * calibrated retrieval decline) on a real archived ablation report.
 *
 * The effect experiment in PREREG-LEARNING-LOOP-EFFECT.md needs three gates.
 * Gate 2 wants `abstentionReasons.threshold > 0`: the calibrated retrieval
 * gate must actually decline a question. §236.117 wired the learning loop into
 * the harness and let reports carry a real `learningConfig`, but no run ever
 * proved that a fitted threshold can move a decision on clean, non-circular
 * data. This tool answers that question without a runner, model, or network:
 *
 *   - adoption labels come from the product's own `adoptionOf` (answer + turns,
 *     structurally never `correct`);
 *   - the read-time signal is `cortex-memory`'s `confidenceFromLength` (the
 *     only zero-cost signal the shipped arm can compute), scaled by the
 *     archived `sourceTrust`;
 *   - the calibrator is the product's own `fitAbstentionCalibrator`, fitted on
 *     the FNV-1a parity fit half only (held-out, PREREG §2.4);
 *   - a threshold T in (0, 0.5] is VALID only if it declines at least one
 *     measure-half question (gate 2) while losing at most two originally
 *     correct ones (criterion E3).
 *
 * A `--signal perfect` counterfactual replaces the read-time signal with the
 * adoption label itself. That MUST flip the verdict to reachable; otherwise
 * the tool would report "unreachable" for every input and prove nothing. The
 * counterfactual is flagged in the output so it can never be mistaken for the
 * clean result.
 *
 * Usage: node tools/learning-reachability.mjs <report.json> --json [--signal length|perfect]
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../packages/cortex-core/dist/index.js');
const confidence = require('../packages/cortex-memory/dist/confidence.js');

const { adoptionOf, fitAbstentionCalibrator } = core;
const { confidenceFromLength } = confidence;

const FUNCTIONS = {
  adoption: 'cortex-core/adoptionOf',
  calibrator: 'cortex-core/fitAbstentionCalibrator',
  confidence: 'cortex-memory/confidenceFromLength',
};

const ADOPT_THRESHOLD = 0.5;
const GATE_CEILING = 0.5; // matches tools/learning-loop-effect-reach.py
const E3_MAX_LOST_CORRECT = 2;
const THRESHOLD_STEP = 0.01;
const FIT_PARITY = 0;

/** FNV-1a 32-bit, identical to tools/heldout-split.mjs. */
export function hashId(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function readTimeSignal(turns, kind) {
  // Returns one scalar per question: the best memory utility the machine could
  // have seen at read time. `length` is the shipped zero-cost signal; `perfect`
  // is a counterfactual that leaks the verdict, used only to prove the probe
  // discriminates (it is flagged in the output).
  if (kind === 'perfect') return null; // filled by caller from adoption
  let best = 0;
  for (const turn of turns) {
    const confidenceValue = confidenceFromLength(turn);
    const utility = confidenceValue * 0.5 * (0.5 + 0.5 * 1); // sourceTrust 0.5, recency 1
    if (utility > best) best = utility;
  }
  return best;
}

function distinct(values) {
  return new Set(values.map((v) => v.toFixed(9))).size;
}

function auc(rows, key) {
  const pos = rows.filter((r) => r.adopted).map((r) => r[key]);
  const neg = rows.filter((r) => !r.adopted).map((r) => r[key]);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  let ties = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) wins++;
      else if (p === n) ties++;
    }
  }
  return (wins + 0.5 * ties) / (pos.length * neg.length);
}

/**
 * Derive the gate-2 feasibility verdict from a real archived report.
 * Exported so tests and other tools can call it without a subprocess.
 */
export function analyzeReachability(artifact, options = {}) {
  const signalKind = options.signal === 'perfect' ? 'perfect' : 'length';
  const counterfactual = signalKind === 'perfect';
  const questions = artifact.questions ?? [];
  const contexts = artifact.ablation?.featureRetrievedContexts ?? [];
  const rows = [];
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const turns = contexts[i] ?? [];
    if (turns.length === 0) continue;
    const answer = q.answer ?? '';
    const adoption = adoptionOf({ answer, turns });
    const adopted = adoption.score >= ADOPT_THRESHOLD;
    const signal =
      signalKind === 'perfect'
        ? (adopted ? 1 : 0)
        : readTimeSignal(turns, 'length');
    rows.push({
      id: q.questionId,
      correct: q.correct === true,
      adopted,
      signal,
      parity: hashId(q.questionId) & 1,
    });
  }

  const fit = rows.filter((r) => r.parity === FIT_PARITY);
  const measure = rows.filter((r) => r.parity !== FIT_PARITY);
  const classCensus = (rs) => {
    const helpful = rs.filter((r) => r.adopted).length;
    const misled = rs.length - helpful;
    return {
      ids: rs.map((r) => r.id),
      count: rs.length,
      helpful,
      misled,
      fittable: helpful > 0 && misled > 0,
    };
  };
  const halves = { fit: classCensus(fit), measure: classCensus(measure) };

  // Fit on the fit half only (PREREG §2.4: no fit on the measure half).
  const samples = fit.map((r) => ({ score: r.signal, label: r.adopted }));
  const calibrator = fitAbstentionCalibrator(samples);
  const measured = measure.map((r) => ({ ...r, p: calibrator(r.signal) }));
  const probs = measured.map((r) => r.p);
  const calInfo = {
    fitSamples: samples.length,
    measureDistinct: distinct(probs),
    measureMin: probs.length ? Math.min(...probs) : 0,
    measureMax: probs.length ? Math.max(...probs) : 0,
    signalAucOnAdoption: Number(auc(rows, 'signal').toFixed(4)),
  };

  // Scan thresholds in (0, 0.5]. retrieve iff calibrated P >= T; a question
  // declines when P < T. Valid cut needs gate 2 (decline > 0) and E3
  // (lost correct <= 2).
  let validCut = null;
  let scanned = 0;
  for (let T = THRESHOLD_STEP; T <= GATE_CEILING + 1e-9; T += THRESHOLD_STEP) {
    scanned++;
    const t = Number(T.toFixed(4));
    const declined = measured.filter((r) => r.p < t);
    const lostCorrect = declined.filter((r) => r.correct).length;
    if (declined.length > 0 && lostCorrect <= E3_MAX_LOST_CORRECT) {
      validCut = {
        threshold: t,
        declined: declined.length,
        declinedWrong: declined.filter((r) => !r.correct).length,
        lostCorrect,
      };
      break;
    }
  }

  const verdict = validCut === null ? 'unreachable' : 'reachable';
  let reason;
  if (validCut !== null) {
    reason = 'separating-cut-exists';
  } else if (calInfo.measureDistinct === 1) {
    reason = 'calibrator-constant';
  } else if (calInfo.signalAucOnAdoption <= 0.55) {
    reason = 'no-separating-signal';
  } else {
    reason = 'no-valid-threshold';
  }

  return {
    artifact: artifact.dataset ?? null,
    questionCount: questions.length,
    usedRows: rows.length,
    signal: signalKind,
    counterfactual,
    functions: FUNCTIONS,
    splitKey: 'questionId',
    hash: 'FNV-1a-32',
    halves,
    calibrator: calInfo,
    thresholdScan: {
      interval: '(0, 0.5]',
      step: THRESHOLD_STEP,
      scanned,
      e3MaxLostCorrect: E3_MAX_LOST_CORRECT,
      validCut,
    },
    verdict,
    reason,
  };
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const sigIndex = args.indexOf('--signal');
  const signal = sigIndex >= 0 ? args[sigIndex + 1] : undefined;
  const pathArg = args.find((a) => !a.startsWith('--') && a !== signal);
  if (!pathArg) {
    process.stderr.write('usage: learning-reachability.mjs <report.json> --json [--signal length|perfect]\n');
    process.exit(2);
  }
  const artifact = JSON.parse(readFileSync(resolve(process.cwd(), pathArg), 'utf8'));
  const result = analyzeReachability(artifact, { signal });
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  process.stdout.write(`learning reachability probe\n`);
  process.stdout.write(`  rows:            ${result.usedRows} / ${result.questionCount}\n`);
  process.stdout.write(`  fit / measure:   ${halvesLabel(result.halves)}\n`);
  process.stdout.write(`  calibrator:      measureDistinct=${result.calibrator.measureDistinct} ` +
    `range=[${result.calibrator.measureMin.toFixed(4)}, ${result.calibrator.measureMax.toFixed(4)}] ` +
    `signalAuc=${result.calibrator.signalAucOnAdoption}\n`);
  process.stdout.write(`  threshold scan:  ${result.thresholdScan.scanned} cuts, valid=${result.thresholdScan.validCut ? JSON.stringify(result.thresholdScan.validCut) : 'none'}\n`);
  process.stdout.write(`  signal:          ${result.signal}${result.counterfactual ? ' (COUNTERFACTUAL)' : ''}\n`);
  process.stdout.write(`  VERDICT:         ${result.verdict.toUpperCase()} (${result.reason})\n`);
}

function halvesLabel(halves) {
  return `${halves.fit.count}/${halves.measure.count} ` +
    `(fit ${halves.fit.helpful}:${halves.fit.misled}, measure ${halves.measure.helpful}:${halves.measure.misled})`;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main();
}
