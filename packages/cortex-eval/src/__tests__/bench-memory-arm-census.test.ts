/**
 * The arm must record **why** the feature side abstained, not only that it did.
 *
 * ## The gap these tests close
 *
 * `CortexMemoryArmResult` carried a `delta` and nothing about its provenance. A
 * `-37.20pp` delta is consistent with at least three different mechanisms:
 *
 * 1. the write gate admitted nothing, so the arm answered from no evidence;
 * 2. the retrieval gate declined the evidence it had;
 * 3. the model was consulted and declined.
 *
 * `docs/PREREGISTRATION-CORTEX-MEMORY-ARM.md` §10.10 records the cost of that
 * ambiguity. Run `37313582403` armed `retrievalThreshold: 0.25`, abstention moved
 * `+46.40pp`, and the movement was written up as the retrieval gate closing on the
 * questions the baseline had answered. **The gate had never closed once.** At
 * `sourceTrust: 0.5` with `lastAccessedAt === createdAt` the value is the
 * constant `0.5`, so every threshold at or below it is always open; all `479`
 * abstentions were the model's. Nothing in the artifact or the log could
 * contradict the reading, so it stood until the gate was probed directly and the
 * mechanism was established by hand.
 *
 * The reference CLI's report already carries a census (`decisionReasons`). The
 * arm — the only place an arming change is ever *measured* — did not. These tests
 * require the arm to carry it.
 *
 * ## Why the assertions are about absence as well as presence
 *
 * The census is read as an optional capability of the feature system, because
 * `MemorySystem`'s conformant minimum is `{ name, answer }` and every test double
 * in this repo relies on that. So half of the contract is that a system without
 * the capability produces **no field at all** — not a zeroed one. A zeroed
 * default would be indistinguishable from a run that genuinely abstained nowhere,
 * which is precisely the shape that made §10.10's wrong reading possible.
 */
import { describe, expect, it, vi } from 'vitest';

import { runCortexMemoryArm } from '../bench-memory-arm.js';

import type { MemoryArmConfig } from '../report.js';
import { exactMatchScorer } from '../metrics.js';
import { DEFAULT_RELEVANCE_TOP_K } from '../relevance-index.js';
import type { Answer, BenchmarkDataset, MemorySystem } from '../types.js';

const GATE = {
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: null,
  sourceTrust: 0.5,
  confidenceSignal: 'none',
  promptContract: 'abstention',
  relevanceSignal: 'none',
  relevanceTopK: DEFAULT_RELEVANCE_TOP_K,
} as const;

function dataset(): BenchmarkDataset {
  return {
    name: 'fixture',
    questions: [
      { id: 'q1', capability: 'IE', question: 'Question one?', expected: 'one', context: [] },
    ],
  };
}

function constantSystem(name: string, answer: Answer): MemorySystem {
  return { name, answer: () => answer };
}

/**
 * Run the arm with `feature` on the feature side, and hand back the result.
 *
 * `gate` is typed as `MemoryArmConfig` rather than `typeof GATE` on purpose:
 * `GATE` is `as const`, so its `retrievalThreshold` is the literal `0` and the
 * inert-warning test -- which needs an armed gate -- would be a type error. The
 * widening is the fix, not a cast, so no test can pass a value the config type
 * does not accept.
 */
function run(feature: MemorySystem, gate: MemoryArmConfig = GATE) {
  return runCortexMemoryArm(dataset(), constantSystem('reference-pipeline', 'one'), feature, {
    runs: 1,
    scorer: exactMatchScorer,
    generatedAt: '1970-01-01T00:00:00.000Z',
    memoryArmConfig: { ...gate },
  });
}

describe("the second look's census is read defensively", () => {
  // Four payloads, four different reasons the field must be absent rather than zeroed. The reader is
  // optional on `MemorySystem`, so a throw, a `null`, a malformed counter and a missing method are all states
  // a conformant system can be in -- and each of them, summed, would publish a number the run never took.
  const cases: [string, unknown][] = [
    ['throws', new Error('no census here')],
    ['answers null', null],
    [
      'carries a float',
      { attempted: 1, queries: 1, refused: 0, empty: 0, unranked: 0, promoted: 0.5 },
    ],
    [
      'carries a negative',
      { attempted: 1, queries: 1, refused: 0, empty: 0, unranked: 0, promoted: -1 },
    ],
  ];

  for (const [what, payload] of cases) {
    it(`writes no field when the census ${what}`, async () => {
      const feature: MemorySystem = {
        name: 'second-look-double',
        answer: () => 'one',
        readerSearchCensus: () => {
          if (payload instanceof Error) throw payload;
          return payload;
        },
      } as MemorySystem;
      const report = await run(feature);
      // Only the absence is asserted here: this fixture's `GATE` predates the switch, and the arm records the
      // configuration it was handed rather than one it invents -- which is the same rule that makes
      // `readerSearch` meaningful on a real dispatch.
      expect(report.report.readerSearchCounts).toBeUndefined();
    });
  }

  it('sums the six counters when every one of them is an integer', async () => {
    const feature: MemorySystem = {
      name: 'second-look-double',
      answer: () => 'one',
      readerSearchCensus: () => ({
        attempted: 2,
        queries: 1,
        refused: 0,
        empty: 1,
        unranked: 0,
        promoted: 1,
      }),
    } as MemorySystem;
    const report = await run(feature);
    expect(report.report.readerSearchCounts).toEqual({
      attempted: 2,
      queries: 1,
      refused: 0,
      empty: 1,
      unranked: 0,
      promoted: 1,
    });
  });

  it('drops a census that predates the empty counter, rather than reading it as zero', async () => {
    // The five-counter shape is what every artifact up to run `45974552492` carries, and it is exactly the
    // payload whose `refused` conflated cut replies with declined ones. Summing it with `empty: 0` invented
    // would publish "no empty replies" for a run that had 242 of them -- which is the defect the split was
    // made to end, rebuilt at the boundary instead of inside `CortexMemory`.
    const feature: MemorySystem = {
      name: 'second-look-double',
      answer: () => 'one',
      readerSearchCensus: () => ({
        attempted: 2,
        queries: 0,
        refused: 2,
        unranked: 0,
        promoted: 0,
      }),
    } as MemorySystem;
    const report = await run(feature);
    expect(report.report.readerSearchCounts).toBeUndefined();
  });
});

/**
 * The same arm over two questions, so a per-question field has somewhere to differ.
 *
 * The sibling `run` uses a one-question dataset, where every per-question field has one value and an
 * implementation that reported a run-level number for every record would pass. A field that is supposed to
 * vary by question needs at least two questions to be falsifiable.
 */
function runTwo(feature: MemorySystem) {
  const two: BenchmarkDataset = {
    name: 'fixture',
    questions: [
      { id: 'q1', capability: 'IE', question: 'Question one?', expected: 'one', context: [] },
      { id: 'q2', capability: 'IE', question: 'Question two?', expected: 'one', context: [] },
    ],
  };
  return runCortexMemoryArm(two, constantSystem('reference-pipeline', 'one'), feature, {
    runs: 1,
    scorer: exactMatchScorer,
    generatedAt: '1970-01-01T00:00:00.000Z',
    memoryArmConfig: { ...GATE },
  });
}

/**
 * The docstring that was on `systemWithCensus`, restored with the function below.
 *
 * `MemorySystem`'s conformant minimum is `{ name, answer }`, so a system that
 * cannot attribute its abstentions must still be gradable -- which is why the
 * census is read as an optional capability rather than a required member.
 */
function systemWithCensus(payload: unknown, impl?: () => unknown): MemorySystem {
  return {
    name: 'cortex-memory',
    answer: () => 'one',
    abstentionReasons: impl ?? (() => payload),
  } as unknown as MemorySystem;
}

describe('the arm records the feature side abstention census', () => {
  it('carries the census through when the system exposes one', async () => {
    const census = { empty: 1, threshold: 2, llm: 3, answered: 494, failed: 5 };
    const result = await run(systemWithCensus(census));

    expect(result.abstentionReasons).toEqual(census);
  });

  it('renders the census into the Markdown, not only into the field', async () => {
    // The property §48.11.4 left open, and the reason it matters: a census in a
    // JSON field nobody renders leaves the Markdown reader with a delta and no
    // attribution -- which is the situation §10.10 was reached from. `retryFires`
    // was lost this exact way, twice.
    const census = { empty: 0, threshold: 0, llm: 479, answered: 21 };
    // The gate must be ARMED for the inert warning to be the right output, so the
    // fixture passes `retrievalThreshold: 0.25` -- the exact arming §10.10 shows
    // was inert. The default `GATE` has the identity threshold (`0`), where a zero
    // count is expected and the warning must stay silent.
    const result = await run(systemWithCensus(census), {
      ...GATE,
      retrievalThreshold: 0.25,
    });

    expect(result.markdown).toContain('Abstention reasons');
    expect(result.markdown).toMatch(/\|\s*`?llm`?\s*\|\s*479\s*\|/);
    expect(result.markdown).toContain('INERT');
  });

  it('keeps the Markdown census and the returned census in agreement', async () => {
    // The two must not be able to disagree, which is why the census is put into
    // the report before rendering rather than returned beside it. A disagreement
    // would be worse than an omission: the document and the field are both
    // evidence, and a reader cannot tell which one is wrong.
    const census = { empty: 7, threshold: 11, llm: 200, answered: 282, failed: 0 };
    const result = await run(systemWithCensus(census));

    expect(result.report.abstentionReasons).toEqual(census);
    expect(result.abstentionReasons).toEqual(census);
    expect(result.markdown).toMatch(/\|\s*`?threshold`?\s*\|\s*11\s*\|/);
    expect(result.markdown).toMatch(/\|\s*`?empty`?\s*\|\s*7\s*\|/);
  });

  it('calls the census once, at read time, rather than caching it at construction', async () => {
    // The count only means anything if it is read *after* the questions ran. A
    // snapshot taken when the system was built would report the state before the
    // arm -- all zeros -- which is exactly the reading that cannot distinguish
    // "no abstentions" from "not measured".
    const impl = vi.fn(() => ({ empty: 0, threshold: 0, llm: 1, answered: 0 }));
    const result = await run(systemWithCensus(undefined, impl));

    expect(impl).toHaveBeenCalled();
    expect(result.abstentionReasons).toEqual({
      empty: 0,
      threshold: 0,
      llm: 1,
      answered: 0,
      failed: 0,
    });
  });

  it('omits the field when the feature system has no census capability', async () => {
    // The conformant-minimum control. `constantSystem` is `{ name, answer }`,
    // which every other arm in this package uses, so this is the shape a
    // census-less run actually has.
    const result = await run(constantSystem('cortex-memory', 'one'));

    expect(result.abstentionReasons).toBeUndefined();
    expect('abstentionReasons' in result).toBe(false);
  });

  it('omits the field rather than fabricating one when the payload is malformed', async () => {
    // Present-but-wrong is worse than absent. A malformed payload that reached
    // the artifact would be indistinguishable from a real reading, and a reader
    // would draw a conclusion from it -- the failure mode §10.10 documents.
    const malformed: unknown[] = [
      { empty: 0, threshold: 0, llm: 0 }, // missing key
      { empty: 0, threshold: 0, llm: 0, answered: '4' }, // wrong type
      { empty: 0, threshold: 0, llm: 0, answered: -1 }, // negative
      { empty: 0, threshold: 0, llm: 0, answered: 1.5 }, // non-integer
      { empty: 0, threshold: 0, llm: 0, answered: Number.NaN }, // NaN
      { empty: 0, threshold: 0, llm: 0, answered: Number.POSITIVE_INFINITY }, // not finite
      { empty: 0, threshold: 0, llm: 0, answered: 0, failed: '4' }, // failed wrong type
      { empty: 0, threshold: 0, llm: 0, answered: 0, failed: -1 }, // failed negative
      { empty: 0, threshold: 0, llm: 0, answered: 0, failed: 1.5 }, // failed non-integer
      null,
      'not an object',
      42,
    ];

    for (const payload of malformed) {
      const result = await run(systemWithCensus(payload));
      expect(result.abstentionReasons).toBeUndefined();
    }
  });

  it('still returns the measured delta when the census read throws', async () => {
    // The endpoint is measured by the time the census is read, so a broken
    // optional capability must not discard the arm's actual result. Asserted
    // because the tempting implementation -- let the throw propagate -- would
    // turn a reporting bug into a lost run, and a run here costs about an hour.
    const result = await run(
      systemWithCensus(undefined, () => {
        throw new Error('census unavailable');
      }),
    );

    expect(result.abstentionReasons).toBeUndefined();
    expect(typeof result.delta).toBe('number');
    expect(result.report.feature.name).toBe('cortex-memory');
  });

  it('does not put the baseline side census in the feature field', async () => {
    // Both sides are `MemorySystem`s and either could expose the capability. The
    // field is about the feature, so reading it from the baseline would attribute
    // the feature's abstentions to the control's mechanism and invert the very
    // conclusion §10.10 had to retract.
    const baselineCensus = { empty: 99, threshold: 99, llm: 99, answered: 99 };
    const baseline = {
      name: 'reference-pipeline',
      answer: () => 'one',
      abstentionReasons: () => baselineCensus,
    } as unknown as MemorySystem;

    const result = await runCortexMemoryArm(
      dataset(),
      baseline,
      systemWithCensus({ empty: 0, threshold: 0, llm: 1, answered: 0 }),
      {
        runs: 1,
        scorer: exactMatchScorer,
        generatedAt: '1970-01-01T00:00:00.000Z',
        memoryArmConfig: { ...GATE },
      },
    );

    expect(result.abstentionReasons).toEqual({
      empty: 0,
      threshold: 0,
      llm: 1,
      answered: 0,
      failed: 0,
    });
  });
});

describe('the arm carries per-question records into the artifact', () => {
  /**
   * The field three downstream readers were blocked on, and it was never filled.
   *
   * `AblationReport.questions` is a declared, documented optional field whose own
   * docstring names its consumers -- `tools/read-b7-criterion.mjs` cannot apply the
   * pre-registered criterion without it, `compareQuestionVectors` needs two aligned
   * correctness vectors, and a reader asking WHICH questions moved needs the ids.
   * None of them could run, because `bench-memory-arm.ts` never supplied the field.
   *
   * The value was already computed and then dropped one layer down:
   * `evaluateWithScorerDetailed` returns `{ metrics, correct }` and discards the
   * `answers` array `runBenchmark` produced. So the model's actual output for every
   * question existed during the run and was thrown away before anything could record
   * it -- the same shape as the `runs` defect, one layer lower.
   *
   * This matters to the current investigation specifically. §55.4 named reading the
   * abstention outputs as the cheapest next step, and the §12.5 artifact has no
   * `questions` field at all: 30 ABS questions declined and not one of the 30 outputs
   * survives. The fix is what makes that step possible.
   */

  it('writes a per-question record for every graded question', async () => {
    const result = await run(constantSystem('cortex-memory', 'one'));
    expect(result.report.questions).toHaveLength(1);
    expect(result.report.questions?.[0]?.questionId).toBe('q1');
  });

  it('records the answer the model actually produced, not just whether it scored', async () => {
    // The distinction the whole field exists for. A `correct` boolean cannot be read
    // for language, and the current question -- why did 30 ABS questions decline --
    // is a question about the model's TEXT. A record without `answer` would leave the
    // investigation exactly where it was.
    const result = await run(constantSystem('cortex-memory', 'Lisbon'));
    expect(result.report.questions?.[0]?.answer).toBe('Lisbon');
  });

  it('records an abstention as null rather than as a missing answer', async () => {
    // `null` is "the system abstained"; `undefined` is "nobody recorded an answer".
    // Conflating them reports a recording gap as reader behaviour, which the record
    // type's own docstring singles out.
    const result = await run(constantSystem('cortex-memory', null));
    const record = result.report.questions?.[0];
    expect(record?.answer).toBeNull();
  });

  it('records the question text and its gold, so a record is readable alone', async () => {
    const result = await run(constantSystem('cortex-memory', 'one'));
    const record = result.report.questions?.[0];
    expect(record?.question).toBe('Question one?');
    expect(record?.groundTruth).toBe('one');
    expect(record?.capability).toBe('IE');
  });

  it('agrees with the correctness vector the paired tables were built from', async () => {
    // The record list and `featureCorrect` describe one run, so a reader must not be
    // able to find them disagreeing. This is the alignment failure `buildQuestionRecords`
    // throws on, asserted at the artifact level where a reader would meet it.
    const result = await run(constantSystem('cortex-memory', 'one'));
    const records = result.report.questions ?? [];
    expect(records.map((q) => q.correct)).toEqual(
      result.report.ablation.featureCorrect.slice(0, records.length),
    );
  });

  it('keeps an abstention a value, not a hole, in the record it writes', async () => {
    // `null` is "the system abstained"; a missing `answer` is "nobody recorded
    // one". The record type's docstring draws that line and the criterion has a
    // branch for the first and none for the second, so an arm that wrote
    // `undefined` for an abstention would report the model's behaviour as a
    // recording gap -- inverting the finding a reader is looking for.
    const result = await run(constantSystem('cortex-memory', null));
    const record = result.report.questions?.[0];
    expect('answer' in (record ?? {})).toBe(true);
    expect(record?.answer).toBeNull();
  });

  it('records the gold question text and capability, so a record reads alone', async () => {
    // A record has to be interpretable without the dataset: §20 recorded an A/B whose
    // two arms differed by two questions and whose artifacts could not name them, and a
    // roster that carried only ids would leave a reader exactly as stuck.
    const result = await run(constantSystem('cortex-memory', 'one'));
    const record = result.report.questions?.[0];
    expect(record?.question).toBe('Question one?');
    expect(record?.groundTruth).toBe('one');
    expect(record?.capability).toBe('IE');
  });

  it('reports the evidence it did not collect as absent rather than as grounded', async () => {
    // `grounded` is a property of the retrieval trace, and this arm collects none.
    // `false` is the honest value and it is load-bearing: B7 excludes an ungrounded
    // question before clustering, so a fabricated `true` would admit a question no
    // trace supports into the criterion's target set. `turns` is empty for the same
    // reason -- an empty split is a statement, and it is the true one here.
    const result = await run(constantSystem('cortex-memory', 'one'));
    const record = result.report.questions?.[0];
    expect(record?.grounded).toBe(false);
    expect(record?.turns).toEqual([]);
  });
});

describe('the arm records what the recovery pass did', () => {
  /** A system carrying the recovery census, on the same optional-capability rule as the other one. */
  function systemWithRecovery(payload: unknown, impl?: () => unknown): MemorySystem {
    return {
      name: 'cortex-memory',
      answer: () => 'one',
      recoveryCensus: impl ?? (() => payload),
    } as unknown as MemorySystem;
  }

  it('carries the two counts through, and renders them', async () => {
    // The counts exist because a pass that fired and converted nothing and a pass that never fired
    // look identical in any percentage and mean opposite things: the first says the reader cannot
    // answer from its own list, the second says the population was never reached.
    const result = await run(systemWithRecovery({ attempted: 15, answered: 6 }));

    expect(result.report.recovery).toEqual({ attempted: 15, answered: 6 });
    expect(result.markdown).toContain('## Abstention recovery');
    expect(result.markdown).toMatch(/\|\s*15\s*\|\s*6\s*\|\s*40\.0%\s*\|/);
  });

  it('renders zero attempts as not-applicable rather than as a share of nothing', async () => {
    const result = await run(systemWithRecovery({ attempted: 0, answered: 0 }));

    expect(result.markdown).toMatch(/\|\s*0\s*\|\s*0\s*\|\s*n\/a\s*\|/);
  });

  it('marks which question the pass reached, not only how many times it ran', async () => {
    // §13.145.6: the two counts above are the whole run's, so an ask registered against the population the
    // pass reaches could not name it. The trace is the census difference around **one** answer, and this
    // fixture advances it only on the second question -- so an implementation that read the final count, or
    // that reported "attempted" for every question after the first, marks `q1` too and fails here.
    const census = { attempted: 0, answered: 0 };
    let served = 0;
    const feature = {
      name: 'cortex-memory',
      answer: () => {
        served += 1;
        if (served > 1) {
          census.attempted += 1;
          census.answered += 1;
        }
        return 'one';
      },
      recoveryCensus: () => ({ ...census }),
    } as unknown as MemorySystem;

    const result = await runTwo(feature);

    // Counts, not flags (§13.262): `0` is a measured zero on the question the pass did not reach and
    // `1` is one consultation on the question it did.
    expect(result.report.questions?.map((record) => record.recoveryConsultations)).toEqual([0, 1]);
    expect(result.report.questions?.map((record) => record.recoveryAnswers)).toEqual([0, 1]);
  });

  it('records a retry that fired and declined again as attempted without answered', async () => {
    // The two halves are separate statements, and collapsing them would lose the one that says the mechanism
    // ran -- which is the difference between "the pass never reached this question" and "the pass reached it
    // and the reader declined again".
    const census = { attempted: 0, answered: 0 };
    const feature = {
      name: 'cortex-memory',
      answer: () => {
        census.attempted += 1;
        return 'one';
      },
      recoveryCensus: () => ({ ...census }),
    } as unknown as MemorySystem;

    const result = await run(feature);

    expect(result.report.questions?.[0]?.recoveryConsultations).toBe(1);
    expect(result.report.questions?.[0]?.recoveryAnswers).toBe(0);
  });

  it('writes neither field for a system that cannot be traced', async () => {
    // Absent rather than false, because `false` would say the mechanism did not fire on a run where the
    // instrument that would have known does not exist -- and `--treated` would classify it as untouched.
    const result = await run(constantSystem('cortex-memory', 'one'));

    const record = result.report.questions?.[0];
    expect(record === undefined ? false : 'recoveryConsultations' in record).toBe(false);
    expect(record === undefined ? false : 'recoveryAnswers' in record).toBe(false);
  });

  it('omits the section for a system that does not carry the pass', async () => {
    // `constantSystem` has no `recoveryCensus`, which is the state every archived run is in. The
    // section must not appear, because an absent capability and a zero tally are different claims.
    const result = await run(constantSystem('cortex-memory', 'one'));

    expect(result.report.recovery).toBeUndefined();
    expect(result.markdown).not.toContain('## Abstention recovery');
  });

  it('discards a payload that is not two whole non-negative counts', async () => {
    // `NaN` in a table renders as an observation. The same rule `abstentionReasonsOf` follows.
    const result = await run(systemWithRecovery({ attempted: Number.NaN, answered: 6 }));
    expect(result.report.recovery).toBeUndefined();
  });

  it('discards a payload that is not an object at all', async () => {
    // The accessor is optional and duck-typed, so its return value is `unknown`: a string or a number reaching the
    // reader is a build whose accessor answers something else, and reading a field off it would throw a TypeError
    // out of a benchmark. `null` is the interesting one, because `typeof null === 'object'`.
    for (const payload of [null, 'attempted', 15]) {
      const result = await run(systemWithRecovery(payload));
      expect(result.report.recovery, JSON.stringify(payload)).toBeUndefined();
    }
  });

  it('treats a throwing accessor as absent rather than failing the run', async () => {
    const result = await run(
      systemWithRecovery(null, () => {
        throw new Error('broken');
      }),
    );
    expect(result.report.recovery).toBeUndefined();
    expect(result.report.questions).toHaveLength(1);
    // §13.146: the per-question trace reads the same accessor, so the same rule has to reach the record. The
    // first version of that trace propagated the throw and turned this test into a stack trace -- the guard
    // belongs on both readers or on neither.
    expect('recoveryConsultations' in (result.report.questions?.[0] ?? {})).toBe(false);
    expect('recoveryAnswers' in (result.report.questions?.[0] ?? {})).toBe(false);
  });
});

describe('the arm records what the bare-decline retry did', () => {
  /**
   * The same optional-capability rule as `recoveryCensus`, a different treatment.
   *
   * `reviewPass: 'bare'` asks a second time, without the abstention token in the prompt, when the first answer was
   * the token and nothing else. Run `40522788515` ran it over all five hundred questions and its artifact reported
   * `reviewPass=bare` beside an accuracy identical to the control — and nothing in the artifact said whether the
   * pass had fired twenty-one times and converted none, or had never fired. Those are different findings: the
   * first closes the mechanism, the second says the switch was inert. The census is what separates them.
   */
  function systemWithBareRetry(payload: unknown, impl?: () => unknown): MemorySystem {
    return {
      name: 'cortex-memory',
      answer: () => 'one',
      bareRetryCensus: impl ?? (() => payload),
    } as unknown as MemorySystem;
  }

  it('carries the two counts through, and renders them', async () => {
    const result = await run(systemWithBareRetry({ attempted: 21, answered: 4 }));

    expect(result.report.bareRetry).toEqual({ attempted: 21, answered: 4 });
    expect(result.markdown).toContain('## Bare-decline retry');
    expect(result.markdown).toMatch(/\|\s*21\s*\|\s*4\s*\|\s*19\.0%\s*\|/);
  });

  it('renders zero attempts as not-applicable rather than as a share of nothing', async () => {
    const result = await run(systemWithBareRetry({ attempted: 0, answered: 0 }));

    expect(result.markdown).toMatch(/\|\s*0\s*\|\s*0\s*\|\s*n\/a\s*\|/);
    // A pass that was configured and never fired is the case this whole census exists for, so the section has to
    // appear with a zero in it rather than be omitted as uninteresting.
    expect(result.markdown).toContain('## Bare-decline retry');
  });

  it('omits the section for a system that does not carry the pass', async () => {
    const result = await run(constantSystem('cortex-memory', 'one'));

    expect(result.report.bareRetry).toBeUndefined();
    expect(result.markdown).not.toContain('## Bare-decline retry');
  });

  it('discards a payload that is not two whole non-negative counts', async () => {
    const result = await run(systemWithBareRetry({ attempted: Number.NaN, answered: 4 }));
    expect(result.report.bareRetry).toBeUndefined();
  });

  it('discards a negative count rather than publishing it', async () => {
    const result = await run(systemWithBareRetry({ attempted: -1, answered: 4 }));
    expect(result.report.bareRetry).toBeUndefined();
  });

  it('discards a payload that is not an object at all', async () => {
    for (const payload of [null, 'attempted', 21]) {
      const result = await run(systemWithBareRetry(payload));
      expect(result.report.bareRetry, JSON.stringify(payload)).toBeUndefined();
    }
  });

  it('treats a throwing accessor as absent rather than failing the run', async () => {
    const result = await run(
      systemWithBareRetry(null, () => {
        throw new Error('broken');
      }),
    );
    expect(result.report.bareRetry).toBeUndefined();
    expect(result.report.questions).toHaveLength(1);
  });

  it('keeps the two censuses apart when a system carries both passports', async () => {
    // A system may carry the recovery pass and the bare pass at once -- they answer different questions about a
    // decline. One field holding both would let a reader attribute a conversion to the wrong treatment.
    const both = {
      name: 'cortex-memory',
      answer: () => 'one',
      recoveryCensus: () => ({ attempted: 9, answered: 3 }),
      bareRetryCensus: () => ({ attempted: 21, answered: 4 }),
    } as unknown as MemorySystem;

    const result = await run(both);

    expect(result.report.recovery).toEqual({ attempted: 9, answered: 3 });
    expect(result.report.bareRetry).toEqual({ attempted: 21, answered: 4 });
  });
});

/**
 * The reply-contract repair's census (§13.334).
 *
 * The same contract as the three censuses above, plus one property none of them has: this payload has **parts**.
 * The two kinds act on disjoint reply shapes -- a refusal in prose and a list of quotations -- and the registration
 * that asks for the repair names those populations separately, so a tally that carried only the totals would let a
 * reader credit one kind with the other's conversions. The malformed-payload cases therefore include the case where
 * the totals are whole and the parts are not.
 */
describe('the arm records the reply-contract repair census', () => {
  const CENSUS = {
    attempted: 12,
    answered: 5,
    commitment: { attempted: 6, answered: 3, questions: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'] },
    // The second kind, `MEASURE-COMPETITOR-PAIRING.md` section 4: a transcript written back, told apart from the
    // quotations by this product's own stamp rather than by being a list.
    echo: { attempted: 3, answered: 1, questions: ['q7', 'q8', 'q9'] },
    shape: { attempted: 3, answered: 1, questions: ['q10', 'q11', 'q12'] },
  };

  function systemWithReplyRepair(payload: unknown, impl?: () => unknown): MemorySystem {
    return {
      name: 'cortex-memory',
      answer: () => 'one',
      replyRepairCensus: impl ?? (() => payload),
    } as unknown as MemorySystem;
  }

  it('carries every kind through, and renders each as its own row', async () => {
    const result = await run(systemWithReplyRepair(CENSUS));

    expect(result.report.replyRepair).toEqual(CENSUS);
    expect(result.markdown).toContain('## Reply-contract repair');
    expect(result.markdown).toMatch(/\|\s*commitment\s*\|[^|]*\|\s*6\s*\|\s*3\s*\|\s*50\.0%\s*\|/);
    expect(result.markdown).toMatch(/\|\s*echo\s*\|[^|]*\|\s*3\s*\|\s*1\s*\|\s*33\.3%\s*\|/);
    expect(result.markdown).toMatch(/\|\s*shape\s*\|[^|]*\|\s*3\s*\|\s*1\s*\|\s*33\.3%\s*\|/);
  });

  it('renders a kind that never fired as not-applicable rather than as a share of nothing', async () => {
    // The state of a run that administers `both` on a corpus where only one shape occurs: the row has to
    // appear with a zero in it, because "the repair was configured and this half never fired" is a finding.
    const result = await run(
      systemWithReplyRepair({
        attempted: 2,
        answered: 1,
        commitment: { attempted: 2, answered: 1, questions: ['a', 'b'] },
        echo: { attempted: 0, answered: 0, questions: [] },
        shape: { attempted: 0, answered: 0, questions: [] },
      }),
    );
    expect(result.markdown).toMatch(/\|\s*shape\s*\|[^|]*\|\s*0\s*\|\s*0\s*\|\s*n\/a\s*\|/);
  });

  it('names the questions each kind reached, not only how many it reached', async () => {
    // §13.358. `E3.2` is a criterion about a set -- the non-targets reproduce their mask, so the targets have to
    // be nameable. Run `42791109966` matched its control's room and was still unscorable, because `attempted: 6`
    // does not say which six.
    const result = await run(systemWithReplyRepair(CENSUS));

    expect(result.report.replyRepair?.commitment.questions).toEqual([
      'q1',
      'q2',
      'q3',
      'q4',
      'q5',
      'q6',
    ]);
    expect(result.report.replyRepair?.echo.questions).toEqual(['q7', 'q8', 'q9']);
    expect(result.report.replyRepair?.shape.questions).toEqual(['q10', 'q11', 'q12']);
  });

  it('refuses a census that predates the populations rather than reading it as an empty set', async () => {
    // The two readings a missing array could be given are opposite: "the repair fired on nothing" is a licence,
    // and "this artifact cannot say" is the truth. A zeroed array would be the first, so the whole census is
    // refused -- the same rule that refuses a malformed count, and the reason this cannot be `.questions ?? []`.
    const predates = {
      attempted: 9,
      answered: 4,
      commitment: { attempted: 6, answered: 3 },
      shape: { attempted: 3, answered: 1 },
    };
    const result = await run(systemWithReplyRepair(predates));

    expect(result.report.replyRepair).toBeUndefined();
    expect(result.markdown).not.toContain('## Reply-contract repair');
  });

  it('refuses a population that is not a list of strings', async () => {
    for (const questions of ['q1', [1, 2], [null], { q1: true }]) {
      const result = await run(
        systemWithReplyRepair({
          ...CENSUS,
          commitment: { attempted: 6, answered: 3, questions },
        }),
      );
      expect(result.report.replyRepair, JSON.stringify(questions)).toBeUndefined();
    }
  });

  it('omits the section for a system that does not carry the repair', async () => {
    const result = await run(constantSystem('cortex-memory', 'one'));

    expect(result.report.replyRepair).toBeUndefined();
    expect(result.markdown).not.toContain('## Reply-contract repair');
  });

  it('discards a payload whose total is not a whole non-negative count', async () => {
    for (const payload of [
      { ...CENSUS, attempted: Number.NaN },
      { ...CENSUS, answered: -1 },
      { ...CENSUS, attempted: 1.5 },
    ]) {
      const result = await run(systemWithReplyRepair(payload));
      expect(result.report.replyRepair, JSON.stringify(payload.attempted)).toBeUndefined();
    }
  });

  it('discards a payload whose parts are missing or malformed', async () => {
    // A total without its parts is the shape the type exists to prevent: a reader could then credit a
    // conversion to a treatment that never fired.
    const { shape: _shape, ...withoutShape } = CENSUS;
    const malformed = [
      withoutShape,
      { ...CENSUS, shape: { attempted: 3 } },
      { ...CENSUS, commitment: { attempted: -6, answered: 3, questions: [] } },
      { ...CENSUS, shape: null },
      { attempted: 9, answered: 4 },
    ];
    for (const payload of malformed) {
      const result = await run(systemWithReplyRepair(payload));
      expect(result.report.replyRepair, JSON.stringify(payload)).toBeUndefined();
    }
  });

  it('treats a throwing accessor as absent rather than failing the run', async () => {
    const result = await run(
      systemWithReplyRepair(null, () => {
        throw new Error('broken');
      }),
    );
    expect(result.report.replyRepair).toBeUndefined();
    expect(result.report.questions).toHaveLength(1);
  });

  it('treats a null payload as absent', async () => {
    // The accessor exists and answers `null`, which is what a build without the repair reports (§13.268). Publishing
    // a zeroed census there would claim a mechanism that ran and found nothing.
    const result = await run(systemWithReplyRepair(null));
    expect(result.report.replyRepair).toBeUndefined();
    expect(result.markdown).not.toContain('## Reply-contract repair');
  });

  it('keeps the repair census apart from the bare retry', async () => {
    // The two act on reply shapes that cannot overlap, and one field holding both would let a reader
    // attribute a conversion to the wrong treatment -- the ambiguity every census in this file removes.
    const both = {
      name: 'cortex-memory',
      answer: () => 'one',
      bareRetryCensus: () => ({ attempted: 21, answered: 4 }),
      replyRepairCensus: () => CENSUS,
    } as unknown as MemorySystem;

    const result = await run(both);

    expect(result.report.bareRetry).toEqual({ attempted: 21, answered: 4 });
    expect(result.report.replyRepair).toEqual(CENSUS);
  });
});

describe('the arm records what the membership audit did', () => {
  // The audit is the fourth census and the only one whose second field is not a subset of the first: it is handed an
  // answer that already exists, so "came back with an answer" is true of every consultation it makes and `changed`
  // is what a reader needs. These two cases are the reader's floor, not the mechanism's: a build that answers with
  // the wrong shape must be read as "no audit" rather than as a zero that renders as a measured agreement.
  function systemWithAudit(payload: unknown): MemorySystem {
    return {
      name: 'cortex-memory',
      answer: () => 'one',
      auditCensus: () => payload,
    } as unknown as MemorySystem;
  }

  it('carries the two counts through, and renders them', async () => {
    const result = await run(systemWithAudit({ attempted: 480, changed: 12 }));

    expect(result.report.audit).toEqual({ attempted: 480, changed: 12 });
    expect(result.markdown).toContain('## Membership audit (`reviewPass: audit`)');
  });

  it('discards a count that is not a whole non-negative number', async () => {
    for (const payload of [
      { attempted: 480, changed: -1 },
      { attempted: 480, changed: 1.5 },
      { attempted: 480 },
      { attempted: 480, changed: '12' },
    ]) {
      const result = await run(systemWithAudit(payload));
      expect(result.report.audit, JSON.stringify(payload)).toBeUndefined();
    }
  });
});
