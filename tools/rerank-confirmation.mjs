#!/usr/bin/env node
/**
 * Two draws at one bar: what a second reading may do to a row, and what it may not.
 *
 * `S7` was registered on **one** paired dispatch (`PREREGISTRATION-RERANK-PAIR.md` §2), and on
 * 2026-12-12 it read **+0.50** against a bar of 3. A second, fresh draw read **+3.00** -- the bar
 * itself -- and `PREREGISTRATION-RERANK-OVERALL.md` §3 decision 2 answered it as a measured treatment
 * on the overall cohort while leaving adoption untaken. Both of those are in the record. What was not
 * in any machine-readable place was the one sentence that a reader needs: **the row still fails**,
 * because the two draws read 1.75 between them and because a bar is not a lottery that is replayed
 * until it lands.
 *
 * The failure this file exists to close is narrower than that, and it is the one that had a `pass` in
 * `evidence/longmemeval/rerank-stage.json` for four hours while the criterion row read `fail`. The
 * file's `confirmation.reading.verdict` is a **per-draw** verdict, computed by
 * `tools/rerank-stage-reading.mjs` from that draw alone; the row's criterion reads the primary draw's
 * delta. Two verdicts about two different objects, one of them nested under a key a skimming reader
 * does not see, and the nested one said the thing that was not true of the row.
 *
 * So the rule is asymmetric, and the asymmetry is the whole content of this tool:
 *
 *   - **a second draw can withdraw a pass.** If the primary draws `pass` and the confirmation draws
 *     `fail`, the row goes `fail`: the first draw was not reproducible, and a criterion that survives
 *     only on its first draw is a criterion that measured a draw.
 *   - **a second draw cannot grant one.** If the primary draws `fail`, the row stays `fail` however
 *     the confirmation lands. The registered remedy for an unresolved delta is **more repetitions**
 *     (`S1` re-read at four), not another draw of the same size; filling the cell with the better of
 *     two draws is the selection this campaign has already voided dispatches over.
 *
 * The pooled figure is reported beside the verdict rather than instead of it, because 1.75 is the
 * useful thing to know about the effect and `fail` is the useful thing to know about the row.
 *
 * Usage:
 *   node tools/rerank-confirmation.mjs --self-test
 *   node tools/rerank-confirmation.mjs --primary <reading.json> --confirmation <reading.json> [--out <json>]
 *   node tools/rerank-confirmation.mjs --check <rerank-stage.json>
 *
 * `--check` is the mode `pnpm check` runs: it recomputes the row's verdict from the two draws the
 * evidence file itself carries and exits 1 when the file's stored verdict is not that computation.
 * A guard that only ran this file's self-test would leave the artifact free to drift, which is the
 * shape of every defect this campaign has found in its own instruments.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { S7_THRESHOLD } from './rerank-stage-reading.mjs';
import { locate } from './workspace-root.mjs';

export class Refusal extends Error {}

const RULE =
  'a second draw at the same repetition count can withdraw a pass and cannot grant one; the ' +
  'registered remedy for an unresolved delta is more repetitions, not another draw';

const LABELS = ['primary', 'confirmation'];

/** What one draw's own numbers say, recomputed rather than trusted. */
function verdictOf(reading, label) {
  if (reading?.refused !== undefined) {
    throw new Refusal(
      `${label}: the reading refused (${reading.refused}). A draw that is not a measurement cannot ` +
        'confirm one, and it cannot be averaged with one either',
    );
  }
  const fallbacks = reading?.census?.fallbacks;
  if (!Number.isInteger(fallbacks)) {
    throw new Refusal(
      `${label}: the census carries no fallback count. \`S6\` is an invariant on that count, so a ` +
        'draw whose count is missing is unreadable rather than clean',
    );
  }
  const gained = reading?.delta?.multiSession;
  if (fallbacks > 0 || gained === null || gained === undefined) {
    return 'unreadable';
  }
  if (typeof gained !== 'number' || !Number.isFinite(gained)) {
    throw new Refusal(
      `${label}: \`delta.multiSession\` is ${JSON.stringify(gained)}, not a number`,
    );
  }
  const computed = gained >= S7_THRESHOLD ? 'pass' : 'fail';
  const stored = reading?.verdict?.S7;
  if (stored !== undefined && stored !== computed && stored !== 'unreadable') {
    throw new Refusal(
      `${label}: the reading stores \`verdict.S7 = ${JSON.stringify(stored)}\` and its own delta ` +
        `(${gained} against ${S7_THRESHOLD}) says \`${computed}\`. A stored verdict that does not ` +
        'follow from the numbers beside it is a transcribed opinion',
    );
  }
  return computed;
}

function pairingOf(reading) {
  return {
    repetitions: reading?.pairing?.repetitions,
    poolWidth: reading?.pairing?.poolWidth,
    departures: [...(reading?.pairing?.departures ?? [])].sort().join(','),
    questions: reading?.delta?.questions,
  };
}

function runsOf(reading) {
  return [reading?.pairing?.treatment?.runId, reading?.pairing?.control?.runId].filter(
    (id) => id !== undefined && id !== null,
  );
}

/**
 * The row's verdict from two draws of one registration.
 *
 * Refusals are the substance here: a confirmation read against a different bar, pool width,
 * repetition count or cohort is not a second draw of the same thing, and averaging two rulers is how
 * a delta acquires a precision it does not have.
 */
export function confirm(primary, confirmation) {
  const readings = [primary, confirmation];
  const verdicts = readings.map((reading, index) => verdictOf(reading, LABELS[index]));
  const pairings = readings.map(pairingOf);

  for (let index = 1; index < pairings.length; index += 1) {
    for (const key of Object.keys(pairings[0])) {
      if (pairings[index][key] !== pairings[0][key]) {
        throw new Refusal(
          `the two draws are not one registration: \`${key}\` reads ` +
            `${JSON.stringify(pairings[0][key])} in the primary and ` +
            `${JSON.stringify(pairings[index][key])} in the confirmation`,
        );
      }
    }
  }

  const runs = runsOf(primary);
  for (const id of runsOf(confirmation)) {
    if (runs.includes(id)) {
      throw new Refusal(
        `run ${id} appears in both draws. A pair that reads its own control is one draw under two ` +
          'names, and the agreement it produces is a tautology',
      );
    }
  }

  const unreadable = verdicts.indexOf('unreadable');
  if (unreadable !== -1) {
    throw new Refusal(
      `${LABELS[unreadable]}: the stage degraded on at least one question, so the draw is an ` +
        'assembly failure rather than a reading (§13.115). Fix the call and re-dispatch',
    );
  }

  const [prim, again] = readings.map((reading) => reading.delta.multiSession);
  const overall = readings.map((reading) => reading.delta.overall);
  const pooled = {
    multiSession: (prim + again) / 2,
    overall: (overall[0] + overall[1]) / 2,
    spread: Math.abs(prim - again),
  };

  const rowVerdict = verdicts[0] === 'pass' && verdicts[1] === 'pass' ? 'pass' : 'fail';
  let why;
  if (rowVerdict === 'pass') {
    why =
      `both draws clear ${S7_THRESHOLD}: ${prim} and ${again}. A pass that reproduces on a fresh ` +
      'extraction is the row answering the question it registered';
  } else if (verdicts[0] === 'pass') {
    why =
      `the primary cleared ${S7_THRESHOLD} at ${prim} and the confirmation read ${again}. A pass ` +
      'that does not reproduce is withdrawn: the criterion measured a draw';
  } else {
    why =
      `the primary read ${prim} against ${S7_THRESHOLD}` +
      (verdicts[1] === 'pass'
        ? `, and the confirmation landed exactly on the bar at ${again}. Two draws that straddle ` +
          `the bar average ${pooled.multiSession}, so the effect is not resolved -- and a second ` +
          'draw that lands on a bar does not turn a fail into a pass, because the registered unit ' +
          'is one pair and the registered remedy for an unresolved delta is four repetitions'
        : ` and the confirmation read ${again}, so both draws agree the stage does not buy the ` +
          'questions the bar names');
  }

  return {
    schema: 'cortex-rerank-confirmation/1',
    bar: { multiSession: S7_THRESHOLD },
    draws: LABELS.map((label, index) => ({
      label,
      runs: runsOf(readings[index]),
      multiSession: readings[index].delta.multiSession,
      overall: readings[index].delta.overall,
      verdict: verdicts[index],
    })),
    pooled,
    rowVerdict,
    rule: RULE,
    why,
  };
}

/** A reading, small enough to keep the self-test free of fixtures. */
function reading({
  runId = '1',
  controlId = '2',
  multiSession = 0.5,
  overall = 7,
  fallbacks = 0,
  repetitions = 2,
  poolWidth = 128,
  questions = 500,
  verdict,
}) {
  return {
    pairing: {
      treatment: { runId, sha: 'a'.repeat(40) },
      control: { runId: controlId, sha: 'a'.repeat(40) },
      repetitions,
      poolWidth,
      departures: ['rerank'],
    },
    census: { calls: questions * repetitions, pairs: 128 * questions * repetitions, fallbacks },
    delta: { multiSession, overall, perQuestionMean: overall / questions, questions },
    verdict: { S6: fallbacks === 0 ? 'pass' : 'fail', S7: verdict },
  };
}

function selfTest() {
  let assertions = 0;
  const errors = [];
  const check = (name, condition) => {
    assertions += 1;
    if (!condition) errors.push(name);
  };
  const refuses = (name, run) => {
    assertions += 1;
    try {
      run();
      errors.push(`${name} (no refusal)`);
    } catch (error) {
      if (!(error instanceof Refusal)) errors.push(`${name} (threw ${error?.name})`);
    }
  };

  const both = confirm(
    reading({ multiSession: 3.5, overall: 9 }),
    reading({ runId: '3', controlId: '4', multiSession: 4, overall: 10 }),
  );
  check('two passes clear the row', both.rowVerdict === 'pass');
  check('the bar is read from the reading tool', both.bar.multiSession === 3);

  // The case this tool was written for: 0.5 then exactly 3.0.
  const straddle = confirm(
    reading({ multiSession: 0.5, overall: 7, verdict: 'fail' }),
    reading({ runId: '3', controlId: '4', multiSession: 3, overall: 10.5, verdict: 'pass' }),
  );
  check('a confirmation on the bar does not grant a pass', straddle.rowVerdict === 'fail');
  check('the pooled delta is the mean of the draws', straddle.pooled.multiSession === 1.75);
  check('the spread is reported beside the mean', straddle.pooled.spread === 2.5);
  check(
    'the second draw is named as the near miss',
    /landed exactly on the bar/.test(straddle.why),
  );

  const withdraw = confirm(
    reading({ multiSession: 4, overall: 9, verdict: 'pass' }),
    reading({ runId: '3', controlId: '4', multiSession: 1, overall: 3, verdict: 'fail' }),
  );
  check('a confirmation that fails withdraws a pass', withdraw.rowVerdict === 'fail');
  check('the withdrawal says the criterion measured a draw', /measured a draw/.test(withdraw.why));

  refuses('a degraded draw is an assembly failure', () =>
    confirm(reading({ fallbacks: 1 }), reading({ runId: '3', controlId: '4' })),
  );
  refuses('two repetition counts are two rulers', () =>
    confirm(reading({}), reading({ runId: '3', controlId: '4', repetitions: 4 })),
  );
  refuses('two pool widths are two rulers', () =>
    confirm(reading({}), reading({ runId: '3', controlId: '4', poolWidth: 256 })),
  );
  refuses('two cohorts are two rulers', () =>
    confirm(reading({}), reading({ runId: '3', controlId: '4', questions: 400 })),
  );
  refuses('a draw cannot confirm itself', () => confirm(reading({}), reading({ controlId: '2' })));
  refuses('a stored verdict that contradicts its delta is a transcription', () =>
    confirm(
      reading({ multiSession: 0.5, verdict: 'pass' }),
      reading({ runId: '3', controlId: '4' }),
    ),
  );

  if (errors.length > 0) {
    console.error(`rerank-confirmation self-test FAILED\n  ${errors.join('\n  ')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`rerank-confirmation self-test: ${assertions} assertions, all passed`);
}

/**
 * Write the row's verdict into the evidence file, from the two draws the file already carries.
 *
 * The alternative -- typing `rowVerdict` into the file by hand -- is the defect this tool was written
 * for: a field a reader quotes and no instrument derives. `--check` reads it back through the same
 * function, so the file cannot say one thing while the rule says another.
 */
function applyInto(path) {
  const file = JSON.parse(readFileSync(path, 'utf8'));
  const computed = confirm(
    { pairing: file.pairing, census: file.census, delta: file.delta, verdict: file.verdict },
    file.confirmation?.reading,
  );
  file.confirmation = {
    ...file.confirmation,
    rowVerdict: computed.rowVerdict,
    pooled: computed.pooled,
    rule: computed.rule,
  };
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`${path}: rowVerdict ${computed.rowVerdict}, pooled ${computed.pooled.multiSession}`);
}

/** The evidence file's own two draws, read back through the rule. */
function checkFile(target) {
  const path = existsSync(target) ? target : locate(target);
  if (path === undefined) {
    // Two absences, two answers. A file missing from a documents repository that is present is a
    // defect; a documents repository that is not in this checkout at all is an environment, and
    // reporting the second as the first is how `S8` spent three rounds `unrun` behind a wrong root.
    if (locate('cortex-docs/docs') === undefined) {
      console.log(`skipped: no cortex-docs checkout, so ${target} is not here to read`);
      return;
    }
    console.error(`${target} is not in the documents repository this checkout resolves to`);
    process.exitCode = 1;
    return;
  }
  const file = JSON.parse(readFileSync(path, 'utf8'));
  const primary = {
    pairing: file.pairing,
    census: file.census,
    delta: file.delta,
    verdict: file.verdict,
  };
  const confirmation = file.confirmation?.reading;
  if (confirmation === undefined) {
    console.error(
      `${path} carries no \`confirmation.reading\`, so there is no second draw to read`,
    );
    process.exitCode = 1;
    return;
  }
  let computed;
  try {
    computed = confirm(primary, confirmation);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`${path}: refused -- ${error.message}`);
    process.exitCode = 1;
    return;
  }
  const stored = file.confirmation.rowVerdict;
  if (stored === undefined) {
    console.error(
      `${path}: \`confirmation.rowVerdict\` is absent, and its absence is not a pass. The two ` +
        `draws read ${computed.pooled.multiSession} between them, which makes the row ` +
        `\`${computed.rowVerdict}\``,
    );
    process.exitCode = 1;
    return;
  }
  if (stored !== computed.rowVerdict) {
    console.error(
      `${path}: \`confirmation.rowVerdict\` reads \`${stored}\` and the rule reads ` +
        `\`${computed.rowVerdict}\` -- ${computed.why}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `rerank-confirmation: S7 ${stored} (draws ${computed.draws
      .map((draw) => draw.multiSession)
      .join(' / ')}, pooled ${computed.pooled.multiSession})`,
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const value = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  if (args.includes('--self-test')) {
    selfTest();
  } else if (value('--check') !== undefined) {
    checkFile(value('--check'));
  } else if (value('--apply') !== undefined) {
    try {
      applyInto(value('--apply'));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      console.error(`refused: ${error.message}`);
      process.exitCode = 1;
    }
  } else {
    const primaryPath = value('--primary');
    const confirmationPath = value('--confirmation');
    if (primaryPath === undefined || confirmationPath === undefined) {
      console.error(
        'usage: node tools/rerank-confirmation.mjs --self-test | --check <stage.json> | ' +
          '--primary <json> --confirmation <json> [--out <json>]',
      );
      process.exitCode = 2;
    } else {
      try {
        const merged = confirm(
          JSON.parse(readFileSync(primaryPath, 'utf8')),
          JSON.parse(readFileSync(confirmationPath, 'utf8')),
        );
        const out = value('--out');
        if (out === undefined) {
          console.log(JSON.stringify(merged, null, 2));
        } else {
          writeFileSync(out, `${JSON.stringify(merged, null, 2)}\n`);
          console.log(`written: ${out}`);
        }
        console.log(`row S7 ${merged.rowVerdict} (${merged.why})`);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        console.error(`refused: ${error.message}`);
        process.exitCode = 1;
      }
    }
  }
}
