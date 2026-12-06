#!/usr/bin/env node
/**
 * Deterministic held-out split for issue #1's paired effect experiment (zero cost).
 *
 * PREREG-LEARNING-LOOP-EFFECT.md §2.1 rejects fitting a calibrator on the same
 * answers used to measure the paired delta: the fitted threshold would reward
 * turns that already explained those answers, so the delta would be
 * contaminated by an in-sample leak. The fix is a held-out split -- fit the
 * calibrator on one half of the roster, measure the paired delta on the
 * disjoint other half.
 *
 * This tool produces that split and proves its invariants from a real archived
 * artifact, with no runner, model, embedding or network. The split key is the
 * `questionId`, hashed with FNV-1a, NOT the row index: reordering the roster may
 * not move a question across the fit/measure boundary, or a re-run would fit on
 * questions it had already measured. The parity is a deterministic property of
 * the id, so any host -- harness or product -- reconstructs the identical split.
 *
 * Every adoption reading is recomputed by the real compiled `adoptionOf` from
 * @agentix-e/cortex-core, so this tool cannot drift from the product signal. The
 * verdict is derived from adoption ALONE (`helpful == adopted`), never from the
 * evaluator's `correct`; `correct` is used only to report orthogonality, never
 * to label feedback.
 *
 * Usage: node tools/heldout-split.mjs <artifact.json> [--json]
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { adoptionOf } from '../packages/cortex-core/dist/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_ARTIFACT = resolve(ROOT, 'tools', 'adoption-census-fixture.json');

/** Adoption at or above this coverage counts as "the reader used the memory". */
export const ADOPT_THRESHOLD = 0.5;
/** Which parity of the hash lands in the fit half. */
export const FIT_PARITY = 0;

/** FNV-1a, 32-bit: stable across Node versions and platforms. */
export function hashId(id) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The disjoint fit/measure split, keyed by questionId. */
export function heldoutSplit(artifact) {
  const questions = artifact.questions ?? [];
  const contexts = artifact.ablation?.featureRetrievedContexts ?? [];
  const fit = [];
  const measure = [];
  const rows = new Map();

  for (let i = 0; i < questions.length; i += 1) {
    const question = questions[i];
    const id = String(question.questionId ?? `q${i}`);
    const turns = contexts[i] ?? [];
    const answer = question.answer ?? '';
    const adoption = adoptionOf({ answer, turns });
    const adopted = adoption.score >= ADOPT_THRESHOLD;
    const correct = question.correct === true;

    const cells = {
      adoptedCorrect: adopted && correct ? 1 : 0,
      adoptedWrong: adopted && !correct ? 1 : 0,
      notAdoptedCorrect: !adopted && correct ? 1 : 0,
      notAdoptedWrong: !adopted && !correct ? 1 : 0,
    };
    const signal = adopted ? 'helpful' : 'misled';
    rows.set(id, { cells, signal, adoption: adoption.score });

    const parity = hashId(id) & 1;
    (parity === FIT_PARITY ? fit : measure).push(id);
  }

  fit.sort();
  measure.sort();

  const halfCensus = (ids) => {
    const cells = {
      adoptedCorrect: 0,
      adoptedWrong: 0,
      notAdoptedCorrect: 0,
      notAdoptedWrong: 0,
    };
    const signalClasses = { helpful: 0, misled: 0 };
    for (const id of ids) {
      const row = rows.get(id);
      if (row === undefined) continue;
      cells.adoptedCorrect += row.cells.adoptedCorrect;
      cells.adoptedWrong += row.cells.adoptedWrong;
      cells.notAdoptedCorrect += row.cells.notAdoptedCorrect;
      cells.notAdoptedWrong += row.cells.notAdoptedWrong;
      signalClasses[row.signal] += 1;
    }
    const adopted = cells.adoptedCorrect + cells.adoptedWrong;
    const correctCount = cells.adoptedCorrect + cells.notAdoptedCorrect;
    return {
      cells,
      signalClasses,
      orthogonal: cells.adoptedWrong > 0 || cells.notAdoptedCorrect > 0,
      // A calibrator needs both Platt classes to fit a non-degenerate boundary.
      fittable: signalClasses.helpful > 0 && signalClasses.misled > 0,
      // Stated as a data relation so the tool cannot lie with a label string:
      // helpful is exactly the adopted count, never the correct count.
      verdictIsAdoption: signalClasses.helpful === adopted && adopted !== correctCount,
    };
  };

  const fitHalf = halfCensus(fit);
  const measureHalf = halfCensus(measure);

  return {
    artifact: artifact.dataset ?? null,
    questionCount: questions.length,
    splitKey: 'questionId',
    hash: 'FNV-1a-32',
    fitParity: FIT_PARITY,
    fit,
    measure,
    disjoint: fit.every((id) => !measure.includes(id)),
    halves: { fit: fitHalf, measure: measureHalf },
  };
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const pathArg = args.find((arg) => !arg.startsWith('--'));
  const path = pathArg ? resolve(process.cwd(), pathArg) : DEFAULT_ARTIFACT;
  const artifact = JSON.parse(readFileSync(path, 'utf8'));
  const split = heldoutSplit(artifact);
  if (json) {
    process.stdout.write(`${JSON.stringify(split, null, 2)}\n`);
    return;
  }
  process.stdout.write(`held-out split -- ${path}\n`);
  process.stdout.write(`  split key:      ${split.splitKey} (${split.hash})\n`);
  process.stdout.write(`  questions:      ${split.questionCount}\n`);
  process.stdout.write(`  fit:            ${split.fit.length} [${split.fit.join(', ')}]\n`);
  process.stdout.write(`  measure:        ${split.measure.length} [${split.measure.join(', ')}]\n`);
  process.stdout.write(`  disjoint:       ${split.disjoint}\n`);
  for (const half of ['fit', 'measure']) {
    const h = split.halves[half];
    process.stdout.write(
      `  ${half} fittable:  ${h.fittable} (helpful=${h.signalClasses.helpful} ` +
        `misled=${h.signalClasses.misled}, orthogonal=${h.orthogonal})\n`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
