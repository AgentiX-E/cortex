#!/usr/bin/env node
/**
 * The reranking stage's two readings, from the one pair that can produce them.
 *
 * ## Why `S6` and `S7` were `unrun` while the stage was already implemented
 *
 * `§13.115` registered the experiment, the arm carries the census, and the workflow has carried the
 * switch since the day the stage landed -- and the matrix still read `unrun` for both rows, because a
 * criterion with no instrument is not one row away from a reading. The census lives in
 * `memoryArmConfig.rerank.census` of the treatment artifact and the gain lives in the difference of
 * two artifacts' `ablation.featureCorrectByRun`, and neither is a field `acceptance.ts` can read: a
 * threshold of "≤ 0 fallbacks" over a counter that exists in one file and a delta that exists in none.
 *
 * So this file is the instrument. It reads a treatment artifact (stage on, 128-wide pool) and a
 * control artifact (stage off, the same pool) and writes the one document the two rows name,
 * `cortex-docs/evidence/longmemeval/rerank-stage.json`.
 *
 * ## What it refuses, and why every refusal is a sentence rather than a zero
 *
 * Four things make the pair unreadable, and each of them produces a `Refusal` with the reason:
 *
 * 1. **Populations that differ.** Two artifacts that disagree about `dataset`, `questionCount` or the
 *    set of question ids are not a pair. Intersecting them would let "500 questions" and "492
 *    questions" print the same table, which is the retraction `paired-delta-census.mjs` opens with.
 * 2. **Arm drift beyond the one variable.** Every top-level field of `memoryArmConfig` is compared and
 *    anything outside `rerank` is refused. `censusKeys` is exempt and named: it is the accounting
 *    surface, and a stage that adds counters necessarily changes it -- an exemption for a consequence
 *    is not an exemption for a knob.
 * 3. **A repetition count that differs between sides.** The reading is "the per-question mean of R
 *    repetitions"; two sides with different R are two rulers, and the wider one is cheaper to pass.
 * 4. **A treatment artifact with no census.** A stage that reports no counters has not been observed
 *    running, and `S6` would then be satisfied by the absence of the field it is phrased over.
 *
 * ## Why `fallbacks > 0` writes a census and refuses the delta
 *
 * `§13.115` registers `fallbacks > 0` as an **assembly failure**, not as evidence that reranking does
 * not help: `rerankHits` degrades to the retrieved order on a thrown request, a short reply or a
 * non-finite score, so an arm whose endpoint answered `401` five hundred times produces the same
 * accuracy as one whose cross-encoder agreed with the retriever every time. `S6` is the row that says
 * so and it is readable from the census alone. `S7` is not: its delta is only a reading when the stage
 * actually ran on every question, so the delta is written as `null` with `refused: 'fallbacks'` and
 * the matrix keeps `S7` `unrun` rather than publishing a number that measures a degraded arm.
 *
 * ## The unit of the delta, stated because two units are both plausible
 *
 * `delta.questions` is the sum over the cohort of `(treatment correct runs − control correct runs) / R`
 * -- the same unit `S8`'s `-3.75` was reported in, fractional questions summed over the cohort. It is
 * printed beside `perQuestionMean`, the same number divided by the cohort size, because `S7`'s
 * threshold is phrased over the cohort ("multi-session correct answers gained") and a reader checking
 * the arithmetic should not have to guess which division was taken.
 *
 * Usage:
 *
 *     node tools/rerank-stage-reading.mjs --treatment treat.json --control control.json [--out out.json]
 *     node tools/rerank-stage-reading.mjs --self-test
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A pair that cannot be read, with the reason it cannot. Never a silently smaller number. */
export class Refusal extends Error {}

/** Fields of `memoryArmConfig` that may differ between the two sides without being a second variable. */
const DECLARED_CONSEQUENCES = new Set(['rerank', 'censusKeys']);

/**
 * The five counters the stage adds to the product's bill.
 *
 * `selfIndex` is the product's own census and it is where the counters live on a `self-index` arm, so the two
 * sides necessarily differ there -- and only there. Comparing the whole record would refuse every honest pair;
 * ignoring it would let two runs that embedded different corpora pass as one variable apart. So the rerank
 * counters are stripped before the comparison and every other field of the bill is still compared.
 */
const RERANK_COUNTERS = [
  'rerankCalls',
  'rerankPairs',
  'rerankDegraded',
  'rerankChanged',
  'rerankClipped',
  'rerankChars',
];

/**
 * The bill's count fields, which two honest runs of one arm necessarily disagree on.
 *
 * `selfIndex` mixes two kinds of number: the **shape** of the run (`indexes`, `turns`, `reuse`,
 * `embedDegraded`, `queries` -- one index per question, that many turns, one query each) and what those
 * indexes **happened to cost**. The cost half is a function of the store's state when the run started: a
 * warm cache embeds fewer texts and reports more memo hits, and neither is a configuration. Pair
 * `48790866579`/`48909071621` is the case in point -- `embedTexts` 317,885 against 329,377 and
 * `memoHits` 52,853 against 41,361, on the same corpus, the same arm and the same fingerprints.
 *
 * The rerank counters join them for the same reason one level down: they are what the stage did, not what
 * it was asked to do. What is left -- the shape -- still has to agree, and the corpus is guarded
 * separately and more strongly by `datasetFingerprint`. The embedding counts used to be the proxy for
 * "same corpus"; a proxy that a cache state can move is not a guard, and the fingerprint is exact.
 */
const BILL_COUNTERS = [
  'embedCalls',
  'embedTexts',
  'memoHits',
  'rerankCalls',
  'rerankPairs',
  'rerankDegraded',
  'rerankChanged',
  'rerankClipped',
  'rerankChars',
];

/** The arm with the bill's count fields removed, so what remains is the configuration and the shape. */
function comparableArm(config = {}) {
  const { censusKeys, selfIndex, ...rest } = config;
  if (selfIndex === undefined) return rest;
  const bill = { ...selfIndex };
  for (const counter of BILL_COUNTERS) delete bill[counter];
  // A bill that carried nothing but counters states nothing about the configuration, so it is dropped
  // rather than compared as `{}` against an absent field.
  return Object.keys(bill).length === 0 ? rest : { ...rest, selfIndex: bill };
}

/** The capability the threshold in `S7` is phrased over. */
const TREATMENT_CAPABILITY = 'MR';

/**
 * `S6`: fallbacks must be zero. `S7`: multi-session correct answers gained.
 *
 * `S7_THRESHOLD` is exported because a second draw has to be read against the **same** bar, and
 * `tools/rerank-confirmation.mjs` reads it from here rather than carrying a copy: two files holding
 * the number is how a bar gets lowered by the file that is easier to edit.
 */
const S6_THRESHOLD = 0;
export const S7_THRESHOLD = 3;

/** `S7`'s second condition: no capability may fall by more than this within the same pair. */
const S7_CAPABILITY_FLOOR = 2;

const identified = (report) => {
  const revision = report.revision ?? {};
  return { runId: revision.runId ?? null, sha: revision.sha ?? null };
};

/**
 * The arm's configuration, from either shape a report arrives in.
 *
 * The full artifact carries `memoryArmConfig`; the projection the workflow publishes as
 * `benchmark-readout-summary.json` carries the same object under `config`, because that file describes one
 * arm and not the harness's own settings. Reading one name made the cheap artifact unreadable, which is how
 * a two-vector reading came to need 118 MB of transcripts.
 */
const armOf = (report) => report.memoryArmConfig ?? report.config ?? {};

/** Reads one side's correctness matrix, refusing the shapes that would make a pairing meaningless. */
function correctnessMatrix(report, side) {
  const questions = report.questions ?? report.roster;
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Refusal(`${side}: no questions[] -- nothing to pair`);
  }
  const runs = report.ablation?.featureCorrectByRun;
  if (!Array.isArray(runs) || runs.length === 0) {
    throw new Refusal(`${side}: no ablation.featureCorrectByRun -- no per-run correctness`);
  }
  // Two shapes are the same vector: `cortex-eval` writes `featureCorrectByRun` as a list of `'0'`/`'1'`
  // strings -- one character per question -- and the projection the workflow publishes carries them
  // verbatim. `[true, false]`-style arrays are accepted too, because a shape accepted by one reader and
  // refused by another is the two-copies defect with a serialiser in the middle.
  const vectors = runs.map((run) => (typeof run === 'string' ? run.split('') : run));
  for (const [index, run] of vectors.entries()) {
    if (!Array.isArray(run) || run.length !== questions.length) {
      throw new Refusal(
        `${side}: run ${index} covers ${Array.isArray(run) ? run.length : 'no'} outcomes for ` +
          `${questions.length} questions -- the vectors are not aligned with questions[]`,
      );
    }
  }
  return { questions, runs: vectors };
}

/** The arm fields that differ, in a stable order, so the refusal can name them. */
function differingArmFields(treatment, control) {
  const left = comparableArm(armOf(treatment));
  const right = comparableArm(armOf(control));
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].filter((key) => JSON.stringify(left[key]) !== JSON.stringify(right[key])).sort();
}

/**
 * The one census the two instruments can produce, from whichever of them ran.
 *
 * `memoryArmConfig.rerank.census` is written by the **harness** index, which builds the pool when the signal
 * is `retrieval-anchored`. A `self-index` arm has no harness index at all: the product builds one per
 * question and reports the same five counters on `selfIndex`, the bill the report already carries. Reading
 * only the first source made the smoke `48774999372` say "the index did not report what it did" while five
 * of its counters sat in the same file -- a configured stage reported as unmeasured, which is the state this
 * tool must be able to tell from a stage that never ran.
 *
 * Both sources are counts of the same events and neither is synthesised: `rerankCalls` is questions,
 * `rerankPairs` is pairs, `rerankDegraded` is fallbacks, plus `changed` and `clipped`. The `source` travels
 * with the numbers so a reader can see which instrument produced them.
 */
function censusOf(treatment) {
  const rerank = armOf(treatment).rerank;
  if (rerank === undefined || rerank.provider === 'none') {
    throw new Refusal(
      'treatment: memoryArmConfig.rerank is absent or provider=none -- this artifact is not a ' +
        'treatment, so no census could describe a stage that did not run',
    );
  }
  if (rerank.census !== undefined) return { ...rerank.census, source: 'harness-index' };
  const bill = armOf(treatment).selfIndex;
  // `rerankCalls: 0` on a product that built indexes is an arm whose pool never reached the stage, which is
  // not a census of the stage: reporting five zeros would be the fabrication `fallbacks: 0` already invites.
  if (bill !== undefined && bill.rerankCalls > 0) {
    return {
      calls: bill.rerankCalls,
      pairs: bill.rerankPairs,
      fallbacks: bill.rerankDegraded,
      changed: bill.rerankChanged,
      clipped: bill.rerankClipped,
      source: 'product-index',
    };
  }
  throw new Refusal(
    'treatment: no rerank census on either instrument -- `memoryArmConfig.rerank.census` is absent and ' +
      '`memoryArmConfig.selfIndex` reports no rerank call. A stage that reports no counters has not been ' +
      'observed running, and S6 would be satisfied by the missing field',
  );
}

/**
 * The paired reading of one cohort.
 *
 * `delta` is reported in questions: a question answered on `k` of `R` runs contributes `k / R`.
 */
function pairedDelta(treatmentSide, controlSide, repetitions) {
  const controlByIndex = new Map(
    controlSide.questions.map((question, index) => [question.questionId, index]),
  );
  const byCapability = new Map();
  let total = 0;
  let count = 0;
  for (const [index, question] of treatmentSide.questions.entries()) {
    const other = controlByIndex.get(question.questionId);
    if (other === undefined) {
      throw new Refusal(`question ${question.questionId} is in the treatment and not the control`);
    }
    let treatmentCorrect = 0;
    let controlCorrect = 0;
    for (const run of treatmentSide.runs) {
      if (run[index] === '1') treatmentCorrect += 1;
    }
    for (const run of controlSide.runs) {
      if (run[other] === '1') controlCorrect += 1;
    }
    const difference = (treatmentCorrect - controlCorrect) / repetitions;
    total += difference;
    count += 1;
    const bucket = byCapability.get(question.capability) ?? { delta: 0, questions: 0 };
    bucket.delta += difference;
    bucket.questions += 1;
    byCapability.set(question.capability, bucket);
  }
  const capabilities = {};
  for (const [capability, bucket] of [...byCapability.entries()].sort()) {
    capabilities[capability] = {
      questions: bucket.questions,
      deltaQuestions: Number(bucket.delta.toFixed(4)),
      perQuestionMean: Number((bucket.delta / bucket.questions).toFixed(4)),
    };
  }
  return {
    questions: count,
    deltaQuestions: Number(total.toFixed(4)),
    perQuestionMean: Number((total / count).toFixed(4)),
    byCapability: capabilities,
  };
}

/**
 * The reading, or a refusal.
 *
 * @param {object} treatment the artifact of the arm with the stage on
 * @param {object} control the artifact of the same arm with the stage off
 */
export function readPair(treatment, control) {
  if (treatment.dataset !== control.dataset) {
    throw new Refusal(`dataset differs: ${treatment.dataset} against ${control.dataset}`);
  }
  if (treatment.questionCount !== control.questionCount) {
    throw new Refusal(
      `questionCount differs: ${treatment.questionCount} against ${control.questionCount}`,
    );
  }
  // The corpus, exactly rather than by proxy. Two artifacts that were handed different corpora are not a
  // pair even when their counts agree, and the embedding bill can no longer be asked to say so: it moves
  // with the cache. Absent on both is not a refusal -- an artifact that predates the field says nothing --
  // but one side present and the other absent is, because then nothing establishes that they met.
  const leftPrint = treatment.datasetFingerprint;
  const rightPrint = control.datasetFingerprint;
  if (leftPrint !== rightPrint && (leftPrint !== undefined || rightPrint !== undefined)) {
    throw new Refusal(
      `datasetFingerprint differs: ${leftPrint ?? '(absent)'} against ${rightPrint ?? '(absent)'}. ` +
        'The embedding counts cannot stand in for this: they move with the store, so two runs over the ' +
        'same corpus disagree there and two runs over different corpora can agree.',
    );
  }
  const drift = differingArmFields(treatment, control).filter(
    (field) => !DECLARED_CONSEQUENCES.has(field),
  );
  if (drift.length > 0) {
    throw new Refusal(
      `memoryArmConfig differs in ${drift.join(', ')} besides rerank -- two variables move at once`,
    );
  }
  const treatmentSide = correctnessMatrix(treatment, 'treatment');
  const controlSide = correctnessMatrix(control, 'control');
  const repetitions = treatmentSide.runs.length;
  if (controlSide.runs.length !== repetitions) {
    throw new Refusal(
      `repetitions differ: ${repetitions} against ${controlSide.runs.length}. The reading is the ` +
        'per-question mean of R runs, and two different R are two rulers',
    );
  }
  const census = censusOf(treatment);
  const poolWidth = armOf(treatment).relevanceTopK ?? null;
  const controlWidth = armOf(control).relevanceTopK ?? null;
  if (poolWidth !== controlWidth) {
    throw new Refusal(
      `pool width differs: ${poolWidth} against ${controlWidth} -- §13.115 registers the same ` +
        'width on both sides, so the only thing that moves is the stage',
    );
  }
  const delta = pairedDelta(treatmentSide, controlSide, repetitions);
  const degraded = census.fallbacks > S6_THRESHOLD;
  const multiSession = delta.byCapability[TREATMENT_CAPABILITY] ?? null;
  // `S7`'s `onMiss` adds a second condition: "no capability may fall by more than 2 within the same
  // pair", because a stage that buys three multi-session questions and loses three temporal ones has
  // moved the order without improving the answer.
  const fallen = Object.entries(delta.byCapability)
    .filter(([, bucket]) => bucket.deltaQuestions < -S7_CAPABILITY_FLOOR)
    .map(([capability]) => capability);
  return {
    generatedAt: new Date().toISOString(),
    dataset: treatment.dataset,
    // From the field the artifact states rather than from the roster's length: the projection publishes both,
    // and a reader comparing two artifacts should see the count each one *declares*.
    questionCount: treatment.questionCount ?? treatmentSide.questions.length,
    pairing: {
      treatment: identified(treatment),
      control: identified(control),
      repetitions,
      poolWidth,
      departures: ['rerank'],
    },
    census: {
      calls: census.calls,
      pairs: census.pairs,
      fallbacks: census.fallbacks,
      changed: census.changed,
      clipped: census.clipped,
      source: census.source,
    },
    delta: degraded
      ? { multiSession: null, overall: null, perQuestionMean: null, questions: 0, byCapability: {} }
      : {
          multiSession: multiSession === null ? null : multiSession.deltaQuestions,
          overall: delta.deltaQuestions,
          perQuestionMean: delta.perQuestionMean,
          questions: delta.questions,
          byCapability: delta.byCapability,
        },
    ...(degraded
      ? {
          refused:
            `${census.fallbacks} rerank replies were discarded, so the stage did not run on every ` +
            'question. §13.115 registers that as an assembly failure, not as a null result: the ' +
            'delta would measure a degraded arm, and S7 stays unrun until the stage runs clean',
        }
      : {}),
    verdict: {
      S6: census.fallbacks <= S6_THRESHOLD ? 'pass' : 'fail',
      S7:
        degraded || multiSession === null || fallen.length > 0
          ? degraded || multiSession === null
            ? 'unreadable'
            : 'fail'
          : multiSession.deltaQuestions >= S7_THRESHOLD
            ? 'pass'
            : 'fail',
      ...(fallen.length > 0 ? { S7fallenCapabilities: fallen } : {}),
    },
  };
}

/** A minimal artifact, so the self-test carries no fixture files. */
function artifact({
  capabilitySequence,
  outcomes,
  rerank,
  topK = 128,
  runId = '1',
  dataset = 'longmemeval',
  selfIndex,
}) {
  const questions = capabilitySequence.map((capability, index) => ({
    questionId: `q${index}`,
    capability,
  }));
  return {
    dataset,
    questionCount: questions.length,
    revision: { runId, sha: `sha-${runId}` },
    memoryArmConfig: {
      relevanceTopK: topK,
      rerank,
      censusKeys: ['admission'],
      ...(selfIndex === undefined ? {} : { selfIndex }),
    },
    questions,
    ablation: { featureCorrectByRun: outcomes },
  };
}

const census = (overrides = {}) => ({
  calls: 5,
  pairs: 640,
  fallbacks: 0,
  changed: 4,
  clipped: 0,
  ...overrides,
});

function selfTest() {
  const errors = [];
  let assertions = 0;
  const check = (label, condition) => {
    assertions += 1;
    if (!condition) errors.push(label);
  };
  const refusal = (label, run) => {
    assertions += 1;
    try {
      run();
      errors.push(`${label}: expected a refusal, got a reading`);
    } catch (error) {
      if (!(error instanceof Refusal)) errors.push(`${label}: wrong error ${error}`);
    }
  };

  const capabilities = ['MR', 'MR', 'TR', 'IE'];
  const stageOn = { provider: 'openai', model: 'rerank', census: census() };
  const stageOff = { provider: 'none' };

  // A clean pair. Treatment counts are q0=2/2, q1=1/2, q2=1/2, q3=2/2; control is q0=1/2, q1=1/2,
  // q2=2/2, q3=2/2 -- so MR gains half a question, TR loses half, and the total is level.
  const treatment = artifact({
    capabilitySequence: capabilities,
    outcomes: [
      ['1', '1', '0', '1'],
      ['1', '0', '1', '1'],
    ],
    rerank: stageOn,
  });
  const control = artifact({
    capabilitySequence: capabilities,
    outcomes: [
      ['0', '1', '1', '1'],
      ['1', '0', '1', '1'],
    ],
    rerank: stageOff,
  });
  const reading = readPair(treatment, control);
  check('delta.multiSession is 0.5', reading.delta.multiSession === 0.5);
  check('delta.overall is level', reading.delta.overall === 0);
  check('delta.questions counts the cohort', reading.delta.questions === 4);
  check('MR per-question mean', reading.delta.byCapability.MR.perQuestionMean === 0.25);
  check('TR delta is negative', reading.delta.byCapability.TR.deltaQuestions === -0.5);
  check('census is copied', reading.census.changed === 4 && reading.census.fallbacks === 0);
  check('S6 passes on zero fallbacks', reading.verdict.S6 === 'pass');
  check('S7 fails below the threshold', reading.verdict.S7 === 'fail');
  check('departures name the one variable', reading.pairing.departures.join() === 'rerank');
  check('pool width is carried', reading.pairing.poolWidth === 128);
  check('no refusal on a clean pair', reading.refused === undefined);

  // A pair that clears `S7`: four MR questions, all four gained a whole run each.
  const gained = readPair(
    artifact({
      capabilitySequence: ['MR', 'MR', 'MR', 'MR'],
      outcomes: [['1', '1', '1', '1']],
      rerank: stageOn,
    }),
    artifact({
      capabilitySequence: ['MR', 'MR', 'MR', 'MR'],
      outcomes: [['0', '0', '0', '0']],
      rerank: stageOff,
    }),
  );
  check('four gained questions read as 4', gained.delta.multiSession === 4);
  check('S7 passes at four', gained.verdict.S7 === 'pass');

  // `S7`'s second condition: a stage that buys the cohort and loses another capability by more than
  // two fails the row even with `multiSession` above the threshold.
  const traded = readPair(
    artifact({
      capabilitySequence: ['MR', 'MR', 'TR', 'TR'],
      outcomes: [['1', '1', '0', '0']],
      rerank: stageOn,
    }),
    artifact({
      capabilitySequence: ['MR', 'MR', 'TR', 'TR'],
      outcomes: [['0', '0', '1', '1']],
      rerank: stageOff,
    }),
  );
  check('a two-question loss is inside the floor', traded.verdict.S7 === 'fail');
  check(
    'the traded pair names no fallen capability',
    traded.verdict.S7fallenCapabilities === undefined,
  );
  const threeLost = readPair(
    artifact({
      capabilitySequence: ['MR', 'MR', 'TR', 'TR', 'TR'],
      outcomes: [['1', '1', '0', '0', '0']],
      rerank: stageOn,
    }),
    artifact({
      capabilitySequence: ['MR', 'MR', 'TR', 'TR', 'TR'],
      outcomes: [['0', '0', '1', '1', '1']],
      rerank: stageOff,
    }),
  );
  check(
    'a three-question loss names the capability',
    threeLost.verdict.S7fallenCapabilities?.join() === 'TR',
  );

  // Fallbacks: the census is still written, the delta is refused, S6 fails.
  const degraded = readPair(
    artifact({
      capabilitySequence: capabilities,
      outcomes: treatment.ablation.featureCorrectByRun,
      rerank: { ...stageOn, census: census({ fallbacks: 2 }) },
    }),
    control,
  );
  check('degraded writes the census', degraded.census.fallbacks === 2);
  check('degraded refuses the delta', degraded.delta.multiSession === null);
  check('degraded says why', typeof degraded.refused === 'string' && degraded.refused.length > 0);
  check('degraded S6 fails', degraded.verdict.S6 === 'fail');
  check('degraded S7 is unreadable', degraded.verdict.S7 === 'unreadable');

  refusal('dataset mismatch', () => readPair({ ...treatment, dataset: 'locomo' }, control));
  refusal('questionCount mismatch', () => readPair({ ...treatment, questionCount: 9 }, control));
  refusal('drift in a second knob', () =>
    readPair(
      { ...treatment, memoryArmConfig: { ...treatment.memoryArmConfig, ask: 'verbatim' } },
      control,
    ),
  );
  refusal('repetitions differ', () =>
    readPair(
      treatment,
      artifact({
        capabilitySequence: capabilities,
        outcomes: [['1', '0', '1', '1']],
        rerank: stageOff,
      }),
    ),
  );
  refusal('pool width differs', () =>
    readPair(treatment, {
      ...control,
      memoryArmConfig: { ...control.memoryArmConfig, relevanceTopK: 256 },
    }),
  );
  // The product's own bill, which is where the counters live on a `self-index` arm: no harness index wrote
  // `rerank.census`, and the stage still ran five times over a 128-wide pool.
  const fromBill = readPair(
    artifact({
      capabilitySequence: capabilities,
      outcomes: treatment.ablation.featureCorrectByRun,
      rerank: { provider: 'openai-compatible', model: 'rerank' },
      selfIndex: {
        rerankCalls: 5,
        rerankPairs: 640,
        rerankDegraded: 0,
        rerankChanged: 4,
        rerankClipped: 1,
      },
    }),
    control,
  );
  check('reads a census the product wrote', fromBill.census.calls === 5);
  check('names the instrument', fromBill.census.source === 'product-index');
  check('carries the pairs', fromBill.census.pairs === 640);
  check('the harness source is named too', reading.census.source === 'harness-index');

  // A product that built indexes and never reached the stage is not a census of the stage.
  refusal('a product index that never reranked', () =>
    readPair(
      artifact({
        capabilitySequence: capabilities,
        outcomes: treatment.ablation.featureCorrectByRun,
        rerank: { provider: 'openai-compatible', model: 'rerank' },
        selfIndex: {
          rerankCalls: 0,
          rerankPairs: 0,
          rerankDegraded: 0,
          rerankChanged: 0,
          rerankClipped: 0,
        },
      }),
      control,
    ),
  );

  refusal('no census on the treatment', () =>
    readPair(
      artifact({
        capabilitySequence: capabilities,
        outcomes: treatment.ablation.featureCorrectByRun,
        rerank: { provider: 'openai', model: 'rerank' },
      }),
      control,
    ),
  );
  refusal('a control with no stage is not a treatment', () =>
    readPair(
      artifact({
        capabilitySequence: capabilities,
        outcomes: treatment.ablation.featureCorrectByRun,
        rerank: stageOff,
      }),
      control,
    ),
  );
  // The projection the workflow publishes is a *different shape* for the same two readings: `config`
  // instead of `memoryArmConfig`, `roster` instead of `questions`, and no transcripts. Reading it is the
  // difference between a pair costing 118 MB and costing 600 KB, and the two must produce one number --
  // a projection that answered differently would be a second instrument.
  const slim = (report) => {
    const { questions, memoryArmConfig, ...rest } = report;
    return { ...rest, config: memoryArmConfig, roster: questions };
  };
  const projected = readPair(slim(treatment), slim(control));
  check(
    'the published projection reads the same pair as the full artifact',
    projected.delta.multiSession === reading.delta.multiSession &&
      projected.delta.overall === reading.delta.overall &&
      projected.census.calls === reading.census.calls &&
      projected.census.source === reading.census.source &&
      projected.pairing.poolWidth === reading.pairing.poolWidth,
  );

  // The two shapes the artifact and the projection use for one vector: `'0101'` (what `cortex-eval`
  // writes) and `['0','1','0','1']` (what a JSON round trip produces). A reader that accepted one and
  // refused the other would make the same pair readable or unreadable depending on who serialised it.
  const stringVectors = {
    ...treatment,
    ablation: {
      featureCorrectByRun: treatment.ablation.featureCorrectByRun.map((run) => run.join('')),
    },
  };
  check(
    'a run vector written as a string reads as the same vector',
    readPair(stringVectors, control).delta.overall === reading.delta.overall,
  );

  // The bill's count fields move with the store, not with the arm: pair `48790866579`/`48909071621` had
  // `embedTexts` 317,885 against 329,377 and `memoHits` 52,853 against 41,361 on one corpus and one arm.
  // The shape fields still have to agree, and the corpus is guarded by the fingerprint below.
  const driftedBill = {
    ...treatment,
    memoryArmConfig: {
      ...treatment.memoryArmConfig,
      selfIndex: {
        indexes: 500,
        turns: 371_040,
        reuse: true,
        embedDegraded: 0,
        queries: 500,
        embedTexts: 317_885,
      },
    },
  };
  const otherBill = {
    ...control,
    memoryArmConfig: {
      ...control.memoryArmConfig,
      selfIndex: {
        indexes: 500,
        turns: 371_040,
        reuse: true,
        embedDegraded: 0,
        queries: 500,
        embedTexts: 329_377,
      },
    },
  };
  check(
    'a bill that differs only in what the cache charged is not a second variable',
    readPair(driftedBill, otherBill).delta.overall === reading.delta.overall,
  );
  refusal('a bill whose shape differs is still a refusal', () =>
    readPair(driftedBill, {
      ...otherBill,
      memoryArmConfig: {
        ...otherBill.memoryArmConfig,
        selfIndex: { ...otherBill.memoryArmConfig.selfIndex, indexes: 501 },
      },
    }),
  );

  // The corpus, exactly. The embedding counts used to stand in for this and they cannot: a cache moves
  // them on one corpus and two corpora can agree on them.
  refusal('two fingerprints are two corpora', () =>
    readPair(
      { ...treatment, datasetFingerprint: 'sha256:a' },
      { ...control, datasetFingerprint: 'sha256:b' },
    ),
  );
  check(
    'an artifact without a fingerprint is not refused for the absence',
    readPair({ ...treatment }, { ...control }) !== null,
  );

  refusal('no per-run correctness', () => readPair({ ...treatment, ablation: {} }, control));
  refusal('an empty question list', () =>
    readPair({ ...treatment, questions: [], ablation: { featureCorrectByRun: [] } }, control),
  );
  refusal('a run vector shorter than the cohort', () =>
    readPair(
      {
        ...treatment,
        ablation: {
          featureCorrectByRun: [
            ['1', '1'],
            ['1', '0'],
          ],
        },
      },
      control,
    ),
  );

  if (errors.length > 0) {
    console.error(`rerank-stage-reading self-test FAILED\n  ${errors.join('\n  ')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`rerank-stage-reading self-test: ${assertions} assertions, all passed`);
}

const invokedDirectly =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    selfTest();
  } else {
    const value = (name) => {
      const at = args.indexOf(name);
      return at === -1 ? undefined : args[at + 1];
    };
    const treatmentPath = value('--treatment');
    const controlPath = value('--control');
    if (treatmentPath === undefined || controlPath === undefined) {
      console.error(
        'usage: node tools/rerank-stage-reading.mjs --treatment <json> --control <json> ' +
          '[--out <json>] | --self-test',
      );
      process.exitCode = 2;
    } else {
      try {
        const reading = readPair(
          JSON.parse(readFileSync(treatmentPath, 'utf8')),
          JSON.parse(readFileSync(controlPath, 'utf8')),
        );
        const out = value('--out');
        if (out === undefined) {
          console.log(JSON.stringify(reading, null, 2));
        } else {
          writeFileSync(out, `${JSON.stringify(reading, null, 2)}\n`);
          console.log(`written: ${out}`);
          console.log(`S6 ${reading.verdict.S6} / S7 ${reading.verdict.S7}`);
          if (reading.refused !== undefined) console.log(`refused: ${reading.refused}`);
        }
      } catch (error) {
        if (error instanceof Refusal) {
          console.error(`refused: ${error.message}`);
          process.exitCode = 1;
        } else {
          throw error;
        }
      }
    }
  }
}
