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
 * ## Why one arm may move a prompt and still be a repetition
 *
 * `48917346674` — the reranking arm's confirmation extraction — moved **1 of 500** prompts where its own first
 * extraction (`48790866579`) moved none. The arm's evidence order is decided by a hosted cross-encoder
 * (Zhipu `/rerank`), and a hosted model's logits are not bit-reproducible across calls: batched differently,
 * it returns a score that differs in the last places, two candidates swap, and the reader is handed the same
 * passages in a different order. The treated prompt is therefore a random variable at the 0.2% level, and a
 * gate that reads any movement as self-contradiction reports a property of the stage as a defect of the arm.
 *
 * The repair is arithmetic, not a widened bar. A moved prompt can shift a percentage-point reading by exactly
 * one question — `100 / total` pp — so the question the gate has to answer is whether the movement alone can
 * overturn the smallest bar the pair is judged by. `--moved-cap N` states that bar in questions, and the
 * *workflow* states it because only the workflow knows which registration the dispatch belongs to. Movement is
 * then tolerated only when **every capability's** moved count is below it (the bars are per capability, so the
 * total is not the unit they are stated in), and only for an arm whose artifact records an off-process order
 * stage. An arm with no reranker — or one that reranks in this process on fixed weights — fails on any
 * movement at all, because it promised there would be none.
 *
 * ## Usage
 *
 *     node tools/repeat-identity.mjs <artifact.json> [--capability MR] [--require-one] [--moved-cap N] [--json]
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
 * Where the arm's evidence order comes from, read off the artifact.
 *
 * `remote` is the only property that licenses the movement exemption below, and it is read from `host`
 * rather than from the provider name: the artifact's own type says a local cross-encoder carries `host: null`,
 * so "off-process" and "a host answered" are one fact. A stage whose host was not recorded is **not** remote —
 * fail closed, because an exemption nobody can read off the artifact is a hole in the gate, and the arm that
 * would exploit it is the one whose artifact lost the field.
 */
export function orderSource(report) {
  const arm = report?.memoryArmConfig ?? report?.config;
  const rerank = arm?.rerank;
  const provider = typeof rerank?.provider === 'string' ? rerank.provider : 'none';
  if (provider === 'none') return { provider: 'none', host: null, remote: false };
  const host = typeof rerank?.host === 'string' && rerank.host !== '' ? rerank.host : null;
  return { provider, host, remote: host !== null };
}

/**
 * Read one artifact's repetitions.
 *
 * The four tallies are disjoint and exhaustive over the questions the artifact names: `one` pass cost one
 * prompt, `moved` cost more than one, `opaque` is `null` (the prompt was not always exposed), `unmeasured` is
 * a record the vector did not reach. Splitting `opaque` from `moved` matters because the two license opposite
 * actions: a moved prompt is a defect in the arm, an opaque one is a gap in the capture.
 *
 * `movedByCapability` is the form the gate needs and `moved` is the form a log needs: the bars this campaign
 * judges pairs by are per capability, so a count summed over five capabilities cannot be compared to any of
 * them. `boundPp` is what one moved question is worth on a percentage-point reading, which is the only number
 * that turns "1 of 500 moved" into a statement about a measurement.
 */
export function repeatIdentity(report, options = {}) {
  const counts = variantCounts(report);
  if (counts === undefined) {
    return {
      measured: false,
      total: 0,
      one: 0,
      moved: [],
      movedByCapability: {},
      boundPp: 0,
      opaque: [],
      order: orderSource(report),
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
  const movedByCapability = {};
  for (const entry of moved) {
    const capability = entry.capability ?? 'unknown';
    movedByCapability[capability] = (movedByCapability[capability] ?? 0) + 1;
  }
  return {
    measured: true,
    total: scoped.length,
    one,
    moved,
    movedByCapability,
    boundPp: scoped.length === 0 ? 0 : (moved.length * 100) / scoped.length,
    opaque,
    order: orderSource(report),
    capability: scope ?? null,
  };
}

/** Whether this movement is one the pair can absorb; see the header for why the unit is a capability. */
export function tolerableMovement(reading, movedCap) {
  if (typeof movedCap !== 'number' || movedCap <= 0) return false;
  if (!reading.order.remote) return false;
  for (const count of Object.values(reading.movedByCapability)) {
    if (count >= movedCap) return false;
  }
  return true;
}

/** The sentence a log line and a terminal both read. */
export function renderRepeatIdentity(reading, options = {}) {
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
    const perCapability = Object.entries(reading.movedByCapability)
      .map(([capability, count]) => `${capability} ${String(count)}`)
      .join(', ');
    lines.push(
      `  bound: ${String(reading.moved.length)} of ${String(reading.total)} = at most ` +
        `${reading.boundPp.toFixed(2)} pp on any percentage-point reading; moved by capability: ${perCapability}`,
    );
    if (tolerableMovement(reading, options.movedCap)) {
      lines.push(
        `  stage: the order is decided off-process by ${reading.order.provider} at ` +
          `${String(reading.order.host)}, whose scores are not bit-reproducible across calls -- a moved prompt ` +
          `is what that stage does, and ${String(options.movedCap)} per capability is the smallest bar this ` +
          'pair is judged by, so the movement alone cannot overturn it',
      );
      // A `::warning::` rather than a silent pass, because the runner's summary is where a tolerated
      // movement is read by a human: its output is the same sentence on a terminal, where the prefix is a
      // no-op.
      lines.push(
        `::warning::repeat identity tolerated ${String(reading.moved.length)} moved prompt(s) from an ` +
          `off-process order stage (${reading.order.provider}); see the bound above`,
      );
    }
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
  if (reading.moved.length === 0) return 0;
  if (options.requireOne !== true) return 0;
  return tolerableMovement(reading, options.movedCap) ? 0 : 1;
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

  // A hosted cross-encoder's artifact: the stage's identity, and the one case where movement is the
  // stage's property rather than the arm's contradiction. See the header for the measurement.
  const remoteArtifact = {
    memoryArmConfig: {
      rerank: { provider: 'openai-compatible', model: 'rerank', host: 'open.bigmodel.cn' },
    },
    questions: [
      { questionId: 'a', capability: 'TR', promptVariants: 2 },
      { questionId: 'b', capability: 'TR', promptVariants: 1 },
    ],
  };
  const remoteRead = repeatIdentity(remoteArtifact);
  assert(remoteRead.order.remote === true, 'a host is what makes an order stage off-process');
  assert(remoteRead.order.host === 'open.bigmodel.cn', 'the host is named');
  assert(remoteRead.boundPp === 50, 'one moved question of two is fifty points, not one');
  assert(
    repeatVerdict(remoteRead, { requireOne: true }) === 1,
    'without a cap, a moved prompt still voids the pair -- the exemption is arithmetic, not a default',
  );
  assert(
    repeatVerdict(remoteRead, { requireOne: true, movedCap: 2 }) === 0,
    'a moved count below the bar the pair is judged by is tolerable',
  );
  assert(
    repeatVerdict(remoteRead, { requireOne: true, movedCap: 1 }) === 1,
    'a moved count at the bar is not: it alone could overturn the reading',
  );
  assert(
    renderRepeatIdentity(remoteRead, { movedCap: 2 }).includes('::warning::'),
    'a tolerated movement is announced, not swallowed',
  );
  assert(
    renderRepeatIdentity(remoteRead, { movedCap: 2 }).includes('50.00 pp'),
    'the bound is printed',
  );
  assert(
    renderRepeatIdentity(remoteRead, { movedCap: 1 }).includes('::warning::') === false,
    'an intolerable movement is not announced as tolerated',
  );
  assert(
    repeatVerdict(remoteRead, { movedCap: 2 }) === 0,
    'a cap without the gate is still a reading',
  );

  // `local` runs the cross-encoder here on fixed weights, and `host: null` is the identity that says so.
  const localArtifact = {
    memoryArmConfig: { rerank: { provider: 'local', model: 'ms-marco', host: null } },
    questions: [{ questionId: 'a', capability: 'TR', promptVariants: 2 }],
  };
  const localRead = repeatIdentity(localArtifact);
  assert(localRead.order.remote === false, 'a local stage is not off-process');
  assert(
    repeatVerdict(localRead, { requireOne: true, movedCap: 99 }) === 1,
    'a deterministic stage earns no exemption at any cap',
  );

  const noStage = repeatIdentity({
    config: { rerank: { provider: 'none' } },
    questions: [{ questionId: 'a', capability: 'TR', promptVariants: 2 }],
  });
  assert(noStage.order.provider === 'none', 'the control names no stage');
  assert(noStage.order.host === null, 'the control has no host');
  assert(
    repeatVerdict(noStage, { requireOne: true, movedCap: 99 }) === 1,
    'an arm with no stage fails on any movement',
  );

  // An artifact that lost the host, or never had one: fail closed. The provider name alone is a claim
  // about which backend ran, not about where it ran.
  const hostless = repeatIdentity({
    memoryArmConfig: { rerank: { provider: 'openai-compatible', model: 'rerank' } },
    questions: [{ questionId: 'a', capability: 'TR', promptVariants: 2 }],
  });
  assert(hostless.order.remote === false, 'a stage with no recorded host is not remote');
  assert(
    repeatVerdict(hostless, { requireOne: true, movedCap: 99 }) === 1,
    'an unrecorded host fails closed',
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
  const positional = args.filter(
    (arg) => !arg.startsWith('--') && arg !== flag('--capability') && arg !== flag('--moved-cap'),
  );
  if (positional.length !== 1) {
    process.stderr.write(
      'usage: node tools/repeat-identity.mjs <artifact.json> [--capability MR] [--require-one] ' +
        '[--moved-cap N] [--json] | --self-test\n',
    );
    process.exitCode = 2;
  } else {
    const [path] = positional;
    const capability = flag('--capability');
    const rawCap = flag('--moved-cap');
    // A cap that is not a positive integer is refused rather than coerced: `--moved-cap 0` would read as
    // "no movement is tolerable", which is the strict gate under a flag that looks like a tolerance, and a
    // non-numeric value would silently disable the arithmetic that is the whole point of the option.
    let movedCap;
    if (rawCap !== undefined) {
      movedCap = Number(rawCap);
      if (!Number.isInteger(movedCap) || movedCap < 1) {
        process.stderr.write(`--moved-cap "${rawCap}" must be a positive integer (a bar, in questions)\n`);
        process.exitCode = 2;
        process.exit();
      }
    }
    const reading = repeatIdentity(JSON.parse(readFileSync(path, 'utf8')), {
      ...(capability === undefined ? {} : { capability }),
    });
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(reading, null, 2)}\n`);
    } else {
      process.stdout.write(`${renderRepeatIdentity(reading, { movedCap })}\n`);
    }
    process.exitCode = repeatVerdict(reading, {
      requireOne: args.includes('--require-one'),
      movedCap,
    });
  }
}
