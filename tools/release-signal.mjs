#!/usr/bin/env node
/**
 * The publishability signal of `01-product-whitepaper.md` §6.18.3, computed rather than written.
 *
 * ## The defect this file exists for
 *
 * "Publishable" was defined in three clauses — every gate passes, no product-face criterion is
 * `unrun`, and every missed aim names an action — and every round then wrote "publishable: no" or
 * "publishable: yes" by hand. A hand-written verdict drifts from the matrix it summarises: round
 * 236.338's tracking entry said `C2`/`M1`/`P1` were unrun while `node tools/acceptance-check.mjs`
 * printed `C2 48.7% pass` and `M1 4.3pp pass` and listed only `P1` as unrun. Nothing failed, because
 * the sentence had no reader.
 *
 * This file gives the sentence a reader. It reads the acceptance matrix's own JSON and evaluates
 * the three clauses mechanically, so the signal a round reports is the one the matrix supports and
 * a criterion that changes state changes the signal without anyone editing prose.
 *
 * ## What each clause is derived from
 *
 * 1. **Every gate passes** — every row with `kind === 'gate'` has `status === 'pass'`. A gate that
 *    is `fail`, `unrun`, `stale` or `void` blocks: a gate is a number already reached, and its
 *    absence is not a pass.
 * 2. **The product face has no unrun** — the nine rows §6.18.3 names as the product face
 *    (`S1`/`S3`/`S4`/`C1`/`C2`/`B1`/`B2`/`M1`/`P2`) all carry a computed value. `unrun`, `stale`
 *    and `void` are all missing; a missing id is also missing, so deleting a row cannot turn the
 *    clause green. An aim that is present and below its threshold is a reading, not a hole, and
 *    belongs to clause 3 instead.
 * 3. **Every aim miss carries an action** — every row with `kind === 'aim'` and `status === 'fail'`
 *    has a non-empty `onMiss` sentence that is not a placeholder (`tbd`, `todo`, `none`, ...). The
 *    action's *quality* is a human judgement; the clause can only check that the matrix does not
 *    ship a miss with no sentence at all, and the tool says that rather than pretending otherwise.
 *
 * The three clauses are reported separately so a `no` names which one blocked it and which rows
 * to dispatch. The exit code is 0 when publishable and 1 when not, which is what makes it usable
 * as a release precondition rather than a status line.
 *
 *     node tools/release-signal.mjs
 *     node tools/release-signal.mjs --json
 *     node tools/release-signal.mjs --from /tmp/acceptance.json
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

/**
 * The product-face rows named by `01-product-whitepaper.md` §6.18.3.
 *
 * Kept as the document's literal list rather than inferred from a `capability` string, because the
 * definition is a product decision (an eval-side instrument like `D1` does not block a release) and
 * an inferred one would move whenever a description was reworded.
 */
export const PRODUCT_FACE = Object.freeze(['S1', 'S3', 'S4', 'C1', 'C2', 'B1', 'B2', 'M1', 'P2']);

/** Statuses that mean the criterion has no usable number. `stale` and `void` are missing, not zero. */
export const MISSING_STATUSES = Object.freeze(new Set(['unrun', 'stale', 'void']));

/** Sentences that are not an action. Compared case-insensitively after trimming. */
const PLACEHOLDER_ACTION = /^(|-|n\/a|none|tbd|todo|pending|unknown)\.?$/i;

/**
 * Evaluate the three clauses over one acceptance-matrix JSON document.
 *
 * Pure over its input so the tests can feed it synthetic matrices without a build or a documents
 * checkout, and so the rule is readable in one place.
 */
export function evaluateReleaseSignal(rows) {
  if (!Array.isArray(rows)) {
    throw new Error(
      'release signal expects the JSON array `tools/acceptance-check.mjs --json` prints',
    );
  }
  const byId = new Map();
  for (const row of rows) {
    if (typeof row?.id !== 'string') throw new Error('an acceptance row carries no string id');
    byId.set(row.id, row);
  }

  const gateRows = rows.filter((row) => row.kind === 'gate');
  const failingGates = gateRows.filter((row) => row.status !== 'pass');
  const gatesPass = {
    ok: failingGates.length === 0,
    gates: gateRows.length,
    failing: failingGates.map((row) => row.id),
  };

  // A missing id is a blocker rather than a skip: the clause names nine rows and a matrix that does
  // not carry one cannot certify that row.
  const productRows = PRODUCT_FACE.map((id) => byId.get(id) ?? null);
  const missingProduct = PRODUCT_FACE.filter((id, index) => {
    const row = productRows[index];
    return row === null || MISSING_STATUSES.has(row.status);
  }).map((id) => {
    const row = byId.get(id);
    return row === undefined ? `${id} (absent from the matrix)` : `${id} (${row.status})`;
  });
  const productRead = {
    ok: missingProduct.length === 0,
    missing: missingProduct,
    rows: PRODUCT_FACE,
  };

  const aimMisses = rows.filter((row) => row.kind === 'aim' && row.status === 'fail');
  const withoutAction = aimMisses.filter((row) => {
    const sentence = typeof row.onMiss === 'string' ? row.onMiss.trim() : '';
    return PLACEHOLDER_ACTION.test(sentence);
  });
  const aimAction = {
    ok: withoutAction.length === 0,
    misses: aimMisses.map((row) => row.id),
    missingAction: withoutAction.map((row) => row.id),
  };

  const blockers = [];
  if (!gatesPass.ok) blockers.push(...failingGates.map((row) => `${row.id} (gate ${row.status})`));
  blockers.push(...missingProduct);
  blockers.push(...withoutAction.map((row) => `${row.id} (aim miss without an action)`));

  return {
    publishable: blockers.length === 0,
    clauses: {
      gatesPass,
      productRead,
      aimAction,
    },
    blockers,
  };
}

function readMatrix(argv) {
  const at = argv.indexOf('--from');
  if (at !== -1) {
    const file = argv[at + 1];
    if (file === undefined) throw new Error('--from needs a path to an acceptance JSON document');
    return JSON.parse(readFileSync(file, 'utf8'));
  }
  const run = spawnSync(process.execPath, [join(HERE, 'acceptance-check.mjs'), '--json'], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  // `acceptance-check` exits non-zero when a gate is below threshold and still prints the JSON; a
  // signal that aborted on that exit code would be silent exactly when a `no` matters most.
  let rows;
  try {
    rows = JSON.parse(run.stdout ?? '');
  } catch {
    throw new Error(
      `acceptance-check did not print JSON (exit ${String(run.status)}): ${String(run.stderr ?? '')
        .trim()
        .slice(-400)}`,
    );
  }
  return rows;
}

function render(signal) {
  const verdict = signal.publishable ? 'YES' : 'NO';
  const mark = (ok) => (ok ? 'PASS' : 'FAIL');
  const { gatesPass, productRead, aimAction } = signal.clauses;
  const lines = [
    `release signal — publishable: ${verdict}`,
    `  clause 1  every gate passes                 ${mark(gatesPass.ok)}  ` +
      `${gatesPass.gates - gatesPass.failing.length}/${gatesPass.gates} gate(s) pass` +
      (gatesPass.failing.length === 0 ? '' : `; failing: ${gatesPass.failing.join(', ')}`),
    `  clause 2  product-face criteria have values ${mark(productRead.ok)}  ` +
      (productRead.missing.length === 0
        ? `${productRead.rows.length}/${productRead.rows.length} product-face row(s) carry a value`
        : `missing: ${productRead.missing.join(', ')}`),
    `  clause 3  every aim miss carries an action  ${mark(aimAction.ok)}  ` +
      `${aimAction.misses.length} aim miss(es), ${aimAction.missingAction.length} without an on-miss sentence`,
  ];
  if (signal.blockers.length > 0) {
    lines.push(`blocked by: ${signal.blockers.join('; ')}`);
  }
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(
      'usage: node tools/release-signal.mjs [--json] [--from <acceptance.json>]\n',
    );
    return 0;
  }
  let signal;
  try {
    signal = evaluateReleaseSignal(readMatrix(argv));
  } catch (error) {
    process.stderr.write(
      `release-signal: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(signal, null, 2)}\n`);
  } else {
    process.stdout.write(render(signal));
  }
  return signal.publishable ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
