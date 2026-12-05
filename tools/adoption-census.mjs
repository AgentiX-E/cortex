#!/usr/bin/env node
/**
 * Zero-cost feasibility census for the host-observed adoption signal (issue #1 gate 3).
 *
 * Reads a archived benchmark artifact and asks two questions that can be answered
 * WITHOUT a runner, a model, or a network call:
 *
 *   1. Is adoption orthogonal to `correct`? If adoption were just the evaluator's
 *      verdict relabelled, the two off-diagonal cells (adopted-but-wrong,
 *      not-adopted-but-correct) would be empty and using adoption as post-hoc
 *      feedback would be circular. Non-empty off-diagonals prove the signal is a
 *      different quantity (MERIT arXiv:2609.05441).
 *
 *   2. Can adoption drive the verifiable provenance gate? Feeding the adoption
 *      score as the post-hoc `FeedbackEvent.score` and an independently computed
 *      read-time utility as `ReadEvent.score` into `scoreProvenance` must yield
 *      `divergent > 0` and `source: host-observed` -- the state that authorizes
 *      the paired effect experiment. The verdict signal is derived from adoption
 *      itself (adopted -> helpful), NEVER from `correct`, so no evaluator label
 *      enters the feedback chain.
 *
 * Every number here is recomputed from the artifact by the real compiled
 * `adoptionOf` and `scoreProvenance` from @agentix-e/cortex-core, so the census
 * cannot drift from the product implementation.
 *
 * Usage: node tools/adoption-census.mjs [artifact.json] [--json]
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { adoptionOf, scoreProvenance } from '../packages/cortex-core/dist/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_ARTIFACT = resolve(
  ROOT,
  'packages/cortex-memory/benchmark-cortex-memory-ablation-report.json',
);

/** Adoption at or above this coverage counts as "the reader used the memory". */
export const ADOPT_THRESHOLD = 0.5;
/** Read-time utility proxy: delivered evidence turns over the full roster (45). */
const FULL_ROSTER = 45;

export function adoptionCensus(artifact) {
  const questions = artifact.questions ?? [];
  const contexts = artifact.ablation?.featureRetrievedContexts ?? [];

  const cells = {
    adoptedCorrect: 0,
    adoptedWrong: 0,
    notAdoptedCorrect: 0,
    notAdoptedWrong: 0,
  };
  const feedback = [];
  const reads = [];
  let scoreSum = 0;

  for (let i = 0; i < questions.length; i += 1) {
    const question = questions[i];
    const turns = contexts[i] ?? [];
    const answer = question.answer ?? '';
    const adoption = adoptionOf({ answer, turns });
    const adopted = adoption.score >= ADOPT_THRESHOLD;
    scoreSum += adoption.score;

    const offDiagonal =
      (adopted && !question.correct ? 'adoptedWrong' : null) ??
      (!adopted && question.correct ? 'notAdoptedCorrect' : null);
    if (offDiagonal !== null) cells[offDiagonal] += 1;
    else if (adopted && question.correct) cells.adoptedCorrect += 1;
    else cells.notAdoptedWrong += 1;

    const memoryId = `q${i}`;
    // Non-circular: the verdict comes from adoption, not from the evaluator's
    // `correct`. The two off-diagonal cells are measured separately above only
    // to PROVE orthogonality; they never enter the feedback chain.
    feedback.push({
      id: `f${i}`,
      memoryId,
      signal: adopted ? 'helpful' : 'misled',
      score: adoption.score,
      at: 2,
    });
    reads.push({
      memoryId,
      at: 1,
      score: Math.min(1, turns.length / FULL_ROSTER),
    });
  }

  const provenance = scoreProvenance(feedback, reads);
  const helpful = feedback.filter((event) => event.signal === 'helpful').length;
  const misled = feedback.filter((event) => event.signal === 'misled').length;

  return {
    artifact: artifact.dataset ?? null,
    questionCount: questions.length,
    cells,
    orthogonal:
      cells.adoptedWrong > 0 || cells.notAdoptedCorrect > 0,
    offDiagonal: cells.adoptedWrong + cells.notAdoptedCorrect,
    meanAdoption: questions.length > 0 ? scoreSum / questions.length : 0,
    signalClasses: { helpful, misled },
    provenance,
    // `correct` is read ONLY for the orthogonality proof, never for feedback.
    verdictSource: 'adoption (not evaluator correct)',
  };
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const pathArg = args.find((arg) => !arg.startsWith('--'));
  const path = pathArg ? resolve(process.cwd(), pathArg) : DEFAULT_ARTIFACT;
  const artifact = JSON.parse(readFileSync(path, 'utf8'));
  const census = adoptionCensus(artifact);
  if (json) {
    process.stdout.write(`${JSON.stringify(census, null, 2)}\n`);
    return;
  }
  process.stdout.write(`adoption census -- ${path}\n`);
  process.stdout.write(`  questions:      ${census.questionCount}\n`);
  process.stdout.write(`  mean adoption:  ${census.meanAdoption.toFixed(3)}\n`);
  process.stdout.write(`  cells:          adopt+correct=${census.cells.adoptedCorrect} ` +
    `adopt+wrong=${census.cells.adoptedWrong} ` +
    `no-adopt+correct=${census.cells.notAdoptedCorrect} ` +
    `no-adopt+wrong=${census.cells.notAdoptedWrong}\n`);
  process.stdout.write(`  off-diagonal:   ${census.offDiagonal} (orthogonal: ${census.orthogonal})\n`);
  process.stdout.write(`  signal classes: helpful=${census.signalClasses.helpful} ` +
    `misled=${census.signalClasses.misled}\n`);
  process.stdout.write(`  provenance:     ${census.provenance.source} ` +
    `(divergent=${census.provenance.divergent}/${census.provenance.comparable})\n`);
  process.stdout.write(`  verdict source: ${census.verdictSource}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
