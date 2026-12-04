#!/usr/bin/env node
/**
 * Thin per-question probe for the combined-ceiling audit. It reuses the product's OWN
 * classifiers -- it copies none of them:
 *
 *   - answer-shape-audit.mjs  -> isPreference / deliveryBand (C-cards render reach)
 *   - product dist reply-repair -> planReplyRepair (commitment re-ask reach)
 *
 * It reads one report and prints, for each question, which read-side axis could in
 * principle touch it. Write/retrieve-side reaches (MR ledger, KU slot, undelivered gold)
 * are computed on the Python side, which owns those classifiers. Keeping this file a pure
 * adapter is deliberate: a second copy of a classifier would drift from the product.
 *
 * Usage: node tools/combined-ceiling-probe.mjs <report.json>
 *   -> JSON: { questions: [{ questionId, correct, axes: [...] }] }
 *
 * No model, no network, no clock.
 */

import { readFileSync } from 'node:fs';
import { deliveryBand, isPreference } from './answer-shape-audit.mjs';
import { planReplyRepair } from '../packages/cortex-memory/dist/reply-repair.js';

function main(argv) {
  const reportPath = argv.find((a) => !a.startsWith('--'));
  if (!reportPath) {
    console.error('usage: combined-ceiling-probe.mjs <report.json>');
    process.exitCode = 2;
    return;
  }
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (err) {
    console.error(`cannot read report: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  const questions = Array.isArray(report.questions) ? report.questions : [];
  const out = [];
  for (const q of questions) {
    const axes = [];
    if (q.correct === true) {
      out.push({ questionId: q.questionId, correct: true, axes });
      continue;
    }
    // C-cards render can only touch a preference wrong whose gold is FULLY delivered.
    if (isPreference(q) && deliveryBand(q) === 'full') axes.push('shape');
    // commitment re-ask plans a repair only for prose refusals (bare-decline excluded).
    const raw = q.rawOutput ?? '';
    if (planReplyRepair(raw, 'commitment').kind === 'commitment') axes.push('commitment');
    out.push({ questionId: q.questionId, correct: false, axes });
  }
  process.stdout.write(JSON.stringify({ questions: out }));
}

main(process.argv.slice(2));
