#!/usr/bin/env node
/**
 * Did one arm's passes send one prompt per question?
 *
 * ## The reading this exists for
 *
 * `prompt-identity.mjs` compares **two artifacts**, and that is the question a pair is about: did the
 * treatment move the prompt? This file asks the other one, about **one** artifact: did the arm send the same
 * prompt twice when it said it was repeating itself?
 *
 * `47795560434` answered no on 14 of 121 `MR` questions — two distinct prompts across four passes — and its
 * same-commit control `47815613441` on 7. The shipped 500-question arm `45760081761` answered no on 14 of 500
 * over **two** passes, and `S16` on 15 of 500 over four. Every one of those was read by hand out of
 * `promptVariants`, after the pair had already been registered as a comparison; two dispatches (`R1c`, `R1d`)
 * were voided by the number that this file prints in a second.
 *
 * A repetition that is not a repetition changes what "four passes, majority vote" means, which is the basis of
 * every paired reading in this campaign — so this is checked on the artifact itself and before any pair is
 * formed, not inferred afterwards from a cross-arm difference.
 *
 * ## Why `promptVariants` and not a second comparison of texts
 *
 * The per-question field is the count of **distinct** prompts that question cost across the run's passes, and
 * it is folded by `ablation.ts` from every pass's digest rather than from the first. Recomputing it here would
 * need all four texts (12 MB an artifact) to answer what one integer already answers. `null` is its own value:
 * a question whose prompt the system did not always expose, which is not the same as one prompt.
 *
 * ## Why the gate is opt-in
 *
 * The default is a reading, not an exit code: an archived run with 14 moved questions is still an artifact
 * worth reading, and a tool that refused to print its numbers would lose the reason it exists. `--require-one`
 * turns it into the gate — for a dispatch that is about to be paired, where a moved prompt voids the pair.
 *
 * ## Usage
 *
 *     node tools/repeat-identity.mjs <artifact.json> [--capability MR] [--require-one] [--json]
 *     node tools/repeat-identity.mjs --self-test
 */

import { readFileSync } from 'node:fs';

/**
 * The per-question variant count, or `undefined` when this artifact does not carry the field.
 *
 * Two sources because the two artifacts in the archive disagree about where it lives: the arm writes it per
 * question (`questions[].promptVariants`) and the ablation's reduction writes it as one vector
 * (`ablation.featurePromptVariants`). A reader that knew only one of them would call an older artifact
 * unmeasured when it is readable, or read a question's count off the wrong question.
 */
export function variantCounts(report) {
  const perQuestion = Array.isArray(report?.questions) ? report.questions : undefined;
  const vector = report?.ablation?.featurePromptVariants;
  if (Array.isArray(vector) && perQuestion !== undefined && vector.length === perQuestion.length) {
    return perQuestion.map((record, index) => ({
      questionId: record?.questionId ?? `#${String(index)}`,
      capability: record?.capability ?? null,
      variants: vector[index],
    }));
  }
  if (perQuestion === undefined) return undefined;
  if (!perQuestion.some((record) => record?.promptVariants !== undefined)) return undefined;
  return perQuestion.map((record, index) => ({
    questionId: record?.questionId ?? `#${String(index)}`,
    capability: record?.capability ?? null,
    variants: record?.promptVariants,
  }));
}

/**
 * Read one artifact's repetitions.
 *
 * The four tallies are disjoint and exhaustive over the questions the artifact names: `one` pass cost one
 * prompt, `moved` cost more than one, `opaque` is `null` (the prompt was not always exposed), `unmeasured` is
 * a record the vector did not reach. Splitting `opaque` from `moved` matters because the two license opposite
 * actions: a moved prompt is a defect in the arm, an opaque one is a gap in the capture.
 */
export function repeatIdentity(report, options = {}) {
  const counts = variantCounts(report);
  if (counts === undefined) {
    return {
      measured: false,
      total: 0,
      one: 0,
      moved: [],
      opaque: [],
      capability: options.capability ?? null,
    };
  }
  const scope = options.capability;
  const scoped =
    scope === undefined || scope === null
      ? counts
      : counts.filter((entry) => entry.capability === scope);
  const moved = scoped.filter((entry) => typeof entry.variants === 'number' && entry.variants > 1);
  const opaque = scoped.filter((entry) => entry.variants === null);
  const one = scoped.filter((entry) => entry.variants === 1).length;
  return {
    measured: true,
    total: scoped.length,
    one,
    moved,
    opaque,
    capability: scope ?? null,
  };
}

/** The sentence a log line and a terminal both read. */
export function renderRepeatIdentity(reading) {
  const scope = reading.capability === null ? 'all capabilities' : reading.capability;
  if (!reading.measured) {
    return `repeat identity (${scope}): not recorded in this artifact -- the run predates the field, so nothing can be said about whether its passes were repetitions`;
  }
  const lines = [
    `repeat identity (${scope}): ${String(reading.one)}/${String(reading.total)} question(s) sent one prompt across every pass`,
  ];
  if (reading.moved.length > 0) {
    lines.push(
      `  **moved**: ${String(reading.moved.length)} question(s) sent more than one prompt -- ` +
        reading.moved.map((entry) => `${entry.questionId}(${String(entry.variants)})`).join(', '),
    );
  }
  if (reading.opaque.length > 0) {
    lines.push(
      `  opaque: ${String(reading.opaque.length)} question(s) whose prompt the system did not always expose ` +
        `-- ${reading.opaque.map((entry) => entry.questionId).join(', ')}`,
    );
  }
  return lines.join('\n');
}

/** Does this reading license a paired dispatch? */
export function repeatVerdict(reading, options = {}) {
  if (!reading.measured) return options.requireOne === true ? 3 : 0;
  if (reading.moved.length > 0) return options.requireOne === true ? 1 : 0;
  return 0;
}

function selfTest() {
  let checks = 0;
  const assert = (condition, message) => {
    checks += 1;
    if (!condition) throw new Error(`self-test: ${message}`);
  };

  const clean = {
    questions: [
      { questionId: 'a', capability: 'MR', promptVariants: 1 },
      { questionId: 'b', capability: 'MR', promptVariants: 1 },
    ],
    ablation: { featurePromptVariants: [1, 1] },
  };
  const read = repeatIdentity(clean);
  assert(read.measured === true, 'a vector of ones is a measurement');
  assert(read.one === 2 && read.total === 2, 'both questions count as one prompt');
  assert(read.moved.length === 0, 'nothing moved');
  assert(repeatVerdict(read, { requireOne: true }) === 0, 'a clean artifact passes the gate');
  assert(renderRepeatIdentity(read).includes('2/2'), 'the ratio is printed');

  // A vector that disagrees with the roster is not a reading: the vector is positional and a short one would
  // attribute the last question's count to the wrong question. The per-question field is the fallback.
  const disagreeing = {
    questions: [
      { questionId: 'a', capability: 'MR', promptVariants: 1 },
      { questionId: 'b', capability: 'MR', promptVariants: 2 },
    ],
    ablation: { featurePromptVariants: [1] },
  };
  const fallback = repeatIdentity(disagreeing);
  assert(
    fallback.measured === true,
    'the per-question field covers a vector that does not fit the roster',
  );
  assert(
    fallback.moved.length === 1 && fallback.moved[0].questionId === 'b',
    'the moved question is named',
  );
  assert(repeatVerdict(fallback, { requireOne: true }) === 1, 'a moved prompt fails the gate');
  assert(repeatVerdict(fallback) === 0, 'without the gate the reading is still printed');
  assert(renderRepeatIdentity(fallback).includes('b(2)'), 'the count is printed beside the id');

  const opaque = {
    questions: [
      { questionId: 'a', capability: 'MR', promptVariants: 1 },
      { questionId: 'b', capability: 'MR', promptVariants: null },
    ],
  };
  const opaqueRead = repeatIdentity(opaque);
  assert(
    opaqueRead.opaque.length === 1 && opaqueRead.moved.length === 0,
    'null is opaque, not moved',
  );
  assert(repeatVerdict(opaqueRead, { requireOne: true }) === 0, 'opaque does not fail the gate');

  const ancient = { questions: [{ questionId: 'a', capability: 'MR' }] };
  const unmeasured = repeatIdentity(ancient);
  assert(unmeasured.measured === false, 'an artifact without the field is unmeasured');
  assert(
    repeatVerdict(unmeasured, { requireOne: true }) === 3,
    'a gate on an unmeasured artifact is void',
  );
  assert(renderRepeatIdentity(unmeasured).includes('not recorded'), 'the absence is stated');

  const scoped = repeatIdentity(
    {
      questions: [
        { questionId: 'a', capability: 'MR', promptVariants: 2 },
        { questionId: 'b', capability: 'IE', promptVariants: 1 },
      ],
    },
    { capability: 'IE' },
  );
  assert(
    scoped.total === 1 && scoped.moved.length === 0,
    'a capability scope narrows the population',
  );

  process.stdout.write(`repeat-identity self-test: ${String(checks)} checks passed\n`);
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  selfTest();
} else {
  const flag = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const positional = args.filter((arg) => !arg.startsWith('--') && arg !== flag('--capability'));
  if (positional.length !== 1) {
    process.stderr.write(
      'usage: node tools/repeat-identity.mjs <artifact.json> [--capability MR] [--require-one] [--json] ' +
        '| --self-test\n',
    );
    process.exitCode = 2;
  } else {
    const [path] = positional;
    const capability = flag('--capability');
    const reading = repeatIdentity(JSON.parse(readFileSync(path, 'utf8')), {
      ...(capability === undefined ? {} : { capability }),
    });
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(reading, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderRepeatIdentity(reading)}\n`);
    }
    process.exitCode = repeatVerdict(reading, { requireOne: args.includes('--require-one') });
  }
}
