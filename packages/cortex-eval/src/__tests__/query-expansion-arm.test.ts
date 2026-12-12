import { describe, expect, it } from 'vitest';
import {
  assertExpansionReachesRanking,
  assertReaderSearchReachesRanking,
  runCortexMemoryArm,
} from '../bench-memory-arm.js';
import { exactMatchScorer } from '../metrics.js';
import type { MemoryArmConfig } from '../report.js';
import type { Answer, BenchmarkDataset, MemorySystem } from '../types.js';

/**
 * A configuration carrying only what the receipt guard reads.
 *
 * Cast rather than built through `toMemoryArmConfig`, and the cast is the point: the guards' contract is
 * `MemoryArmConfig` in, refusal or silence out, and a test that spelled a full configuration would be
 * asserting that `toMemoryArmConfig` produces the fields as much as that the guard reads them. The fields
 * that are present are the ones the guards name, and a guard that started reading a third field would fail
 * here rather than pass on a fixture that happened to carry it.
 */
function config(overrides: Partial<MemoryArmConfig> = {}): MemoryArmConfig {
  return {
    threshold: 0,
    retrievalThreshold: 0,
    sessionBudget: null,
    sourceTrust: 0.5,
    confidenceSignal: 'none',
    promptContract: 'abstention',
    relevanceSignal: 'self-index',
    relevanceTopK: 64,
    ...overrides,
  };
}

/** A product-index bill, in the shape `CortexMemory.indexCost()` returns one. */
type Bill = NonNullable<MemoryArmConfig['selfIndex']>;

function bill(overrides: Partial<Bill> = {}): Bill {
  return {
    indexes: 121,
    turns: 5_000,
    embedCalls: 300,
    embedTexts: 6_000,
    memoHits: 4_000,
    reuse: true,
    rerankCalls: 0,
    rerankDegraded: 0,
    rerankPairs: 0,
    rerankChanged: 0,
    rerankClipped: 0,
    rerankChars: 0,
    rerankFailure: null,
    embedDegraded: 0,
    queries: 121,
    ...overrides,
  };
}

/**
 * A product-index bill **and** a second-look census, since the receipt reads both.
 *
 * One class rather than two doubles: the field the receipt compares is a ratio across the two payloads, and
 * a test that could supply one without the other would be able to construct a state the product cannot
 * produce.
 */
class SecondLookSystem implements MemorySystem {
  readonly name = 'second-look';
  readonly #bill: Bill | undefined;
  readonly #census: unknown;

  constructor(billPayload: Bill | undefined, census: unknown) {
    this.#bill = billPayload;
    this.#census = census;
  }

  async answer(): Promise<Answer> {
    return 'one';
  }

  indexCost(): unknown {
    return this.#bill;
  }

  readerSearchCensus(): unknown {
    return this.#census;
  }
}

/**
 * A census of a stage that fired on every question and wrote a query on all but three.
 *
 * `attempted: 121` with `queries: 118` is the shape of a real `MR` dispatch: the stage reaches every
 * multi-session question, and the model declines a few (`refused: 3`). The numbers are the ones the floor
 * below is computed from, so they are named rather than inlined.
 *
 * `empty: 0` is what a working stage writes and what run `45974552492` did not: it reached 242 questions,
 * wrote no query and came back with no usable line 242 times, because the decision call's `maxTokens` was
 * 32 under a reader that thinks before it answers.
 */
const SECOND_LOOK_CENSUS = {
  attempted: 121,
  queries: 118,
  refused: 3,
  empty: 0,
  unranked: 0,
  promoted: 1,
};

/**
 * The bill a **correct** run writes: 121 questions ranked, plus 118 more indexes for the queries it wrote.
 *
 * The bill is the feature side's alone -- `censusSourcesOf` answers the instances that answer questions, so
 * an archived reference-pair run reads `indexes: 500` over 500 questions, not 1,000.
 */
const FEATURE_BILL = bill({ indexes: 239, queries: 239 });

describe("the second look's receipt and its census on the artifact", () => {
  // The control side of a `reader` pair: the same product with the stage off. Only the feature instance is
  // read for the config block, the bill and the census, so this double's job is to be the other side of the
  // pair rather than to contribute a number.
  const control = (): MemorySystem =>
    new SecondLookSystem(bill({ indexes: 121, queries: 121 }), null);
  // Built here rather than reused from the suite below: that one is scoped to its own `describe`, and a
  // module-level fixture shared by two blocks would let a change to the other block's roster move this one's.
  const fixture: BenchmarkDataset = {
    name: 'fixture',
    questions: [0, 1, 2].map((index) => ({
      id: `q${index}`,
      capability: 'IE',
      question: `Question ${index}?`,
      expected: 'one',
      context: [],
    })),
  };
  const runWith = (
    overrides: Partial<MemoryArmConfig>,
    system: MemorySystem,
    baseline: MemorySystem = control(),
  ) =>
    runCortexMemoryArm(fixture, baseline, system, {
      runs: 1,
      scorer: exactMatchScorer,
      generatedAt: '1970-01-01T00:00:00.000Z',
      memoryArmConfig: { ...config(), ...overrides },
    });

  it('carries the six counters at the top level and the switch inside the config block', async () => {
    // Two places on purpose, and the split is the claim: the switch is configuration (so `--registration` and
    // the shard merge compare it), the counters are what happened (so they may differ between jobs that read
    // different corpora). Run `45543010618` is what a census inside the config block costs -- eight shards,
    // every job green, and a merge that refused the population.
    const { report } = await runWith(
      { readerSearch: true },
      new SecondLookSystem(FEATURE_BILL, SECOND_LOOK_CENSUS),
    );
    expect(report.memoryArmConfig?.readerSearch).toBe(true);
    expect(report.readerSearchCounts).toEqual(SECOND_LOOK_CENSUS);
  });

  it('writes no census for a system that does not carry the stage', async () => {
    // The absence rule: `{name, answer}` is the conformant minimum, and a zeroed census there would make
    // "this build has no second look" and "the second look reached nothing" the same row -- the shape that
    // made §10.10's wrong reading possible.
    const { report } = await runWith({ readerSearch: false }, {
      name: 'plain',
      answer: () => 'one',
    } as MemorySystem);
    expect(report.readerSearchCounts).toBeUndefined();
    expect(report.memoryArmConfig?.readerSearch).toBe(false);
  });

  it('refuses a census whose counters are not all non-negative integers', async () => {
    // A malformed payload is dropped rather than summed: a census with one float would otherwise be added
    // into an artifact that still looks like a measurement.
    const { report } = await runWith(
      { readerSearch: true },
      new SecondLookSystem(FEATURE_BILL, { ...SECOND_LOOK_CENSUS, promoted: 1.5 }),
    );
    expect(report.readerSearchCounts).toBeUndefined();
  });

  it('accepts the bill a correct run writes, at the floor and no lower', async () => {
    // 121 reached + 118 queries = 239, and the run built 239. This is the case the previous receipt
    // **refused**: it read `queries > indexes`, which is the expansion ratio, and under a second look the two
    // counts rise together -- so a correct run had `queries === indexes` and threw. The equality here is the
    // point: one index per reached question plus one per written query is exactly what the mechanism costs,
    // and a floor set one below it would pass the control.
    const { report } = await runWith(
      { readerSearch: true },
      new SecondLookSystem(FEATURE_BILL, SECOND_LOOK_CENSUS),
    );
    expect(report.readerSearchCounts).toEqual(SECOND_LOOK_CENSUS);
  });

  it('refuses a run that built one index per question', async () => {
    // The control wearing the treatment's name: 121 indexes against a floor of 239, so 118 queries were
    // written and never ranked. This is the defect the receipt exists for, and under the old ratio it was
    // indistinguishable from the correct run above -- both had `queries === indexes`.
    await expect(
      runWith(
        { readerSearch: true },
        new SecondLookSystem(bill({ indexes: 121, queries: 121 }), SECOND_LOOK_CENSUS),
      ),
    ).rejects.toThrow(/second look never reached a ranking/u);
  });

  it('says nothing about a system that carries no census, and counts one query in the singular', async () => {
    // Two arms of the same guard, and both are states a conformant system can be in. The first is a build
    // that answers `readerSearchCensus()` with nothing at all while the config block claims the switch: the
    // receipt has no counters to check, and inventing zeroes would be the defect the absence rule forbids.
    await expect(
      runWith({ readerSearch: true }, {
        name: 'no-census',
        answer: () => 'one',
        indexCost: () => FEATURE_BILL,
      } as MemorySystem),
    ).resolves.toBeDefined();
    // The second is the message's own arithmetic: one query written, one index built, floor two. A message
    // that said "1 queries" is the kind of defect a reader notices only when it is the line they are reading.
    await expect(
      runWith(
        { readerSearch: true },
        new SecondLookSystem(bill({ indexes: 1, queries: 1 }), {
          attempted: 1,
          queries: 1,
          refused: 0,
          empty: 0,
          unranked: 0,
          promoted: 0,
        }),
      ),
    ).rejects.toThrow(/wrote 1 query over 1 question/u);
  });

  it('accepts a stage that fired and wrote nothing, and says nothing about a run with no bill', async () => {
    // `queries: 0` is the stage reaching every question and the model declining every time. It is a finding,
    // not a defect: the receipt returns before it computes a floor, and `refused` is the counter that reports
    // it. The second half is the reference pairing -- a reference pipeline reports no index cost at all, so
    // `indexCostAcross` answers no bill and the receipt has nothing to read.
    await expect(
      runWith(
        { readerSearch: true },
        new SecondLookSystem(bill({ indexes: 121 }), {
          ...SECOND_LOOK_CENSUS,
          queries: 0,
          refused: 121,
        }),
      ),
    ).resolves.toBeDefined();
    await expect(
      runWith({ readerSearch: true }, new SecondLookSystem(FEATURE_BILL, SECOND_LOOK_CENSUS), {
        name: 'reference-pipeline',
        answer: () => 'one',
      } as MemorySystem),
    ).resolves.toBeDefined();
  });
});

describe('assertReaderSearchReachesRanking', () => {
  it('refuses a second look beside a signal that ranks no turn', () => {
    // The stage reads the first pass, and `relevanceSignal=none` produces none: `#secondLook` answers
    // `undefined` before it consults the model, so `readerSearchCounts.attempted` would be zero and the
    // artifact would publish the control's reading under the treatment's name. The refusal is the same
    // shape as the expansion's, one stage later, and it is here for the same reason: `bench/**` is outside
    // coverage, so a check written there is a check no test can enter.
    expect(() => assertReaderSearchReachesRanking('none', true)).toThrow(/ranks no turn/);
  });

  it('allows every signal that does rank, and the control on any signal', () => {
    for (const signal of [
      'retrieval',
      'retrieval-hybrid',
      'retrieval-anchored',
      'retrieval-session',
      'self-index',
    ]) {
      expect(() => assertReaderSearchReachesRanking(signal, true)).not.toThrow();
    }
    // The control: every archived artifact, and the arm of every dispatch that names nothing.
    expect(() => assertReaderSearchReachesRanking('none', undefined)).not.toThrow();
    expect(() => assertReaderSearchReachesRanking('none', false)).not.toThrow();
  });
});

describe('assertExpansionReachesRanking', () => {
  it('refuses an expansion beside a signal that compares no query against a turn', () => {
    // `relevanceSignal=none` means the budget buys the turns that arrived: no query is ever scored, so the
    // phrases would be written, counted in `queryExpansionCounts`, and read by nothing. That is §10.10's
    // shape -- a recorded configuration that never reaches the decision it names -- and the artifact would
    // be internally consistent, which is what makes it worth refusing rather than documenting.
    expect(() => assertExpansionReachesRanking('none', 'llm')).toThrow(/compares no query/);
  });

  it('allows both routes that can receive the phrases', () => {
    // The two routes are different implementations of one idea: `retrieval*` builds its index in the
    // harness and reads `RelevanceCase.queries`, `self-index` builds it in the product and reads
    // `SearchIndexOptions.queryPlan`. A guard that allowed one and refused the other would be a
    // restriction on the experiment rather than a check on it.
    for (const signal of [
      'retrieval',
      'retrieval-hybrid',
      'retrieval-anchored',
      'retrieval-session',
    ]) {
      expect(() => assertExpansionReachesRanking(signal, 'llm')).not.toThrow();
    }
    expect(() => assertExpansionReachesRanking('self-index', 'llm')).not.toThrow();
    // The shipped arm of every archived run, which writes no phrases at all.
    expect(() => assertExpansionReachesRanking('none', undefined)).not.toThrow();
    expect(() => assertExpansionReachesRanking('none', '')).not.toThrow();
    expect(() => assertExpansionReachesRanking('none', 'none')).not.toThrow();
    // `window` reorders the delivered set inside the renderer, so it needs no ranked pool and is not
    // this guard's business -- a run may dispatch it with `relevanceSignal=none`.
    expect(() => assertExpansionReachesRanking('none', 'window')).not.toThrow();
  });
});

describe('the expansion receipt is refused at the writer', () => {
  // The assertion itself is not exported: it is called once, from inside `runCortexMemoryArm`, and the
  // export census is right that a name used only by its own module is not a public symbol. The tests
  // therefore drive the **public path**, which is also the stronger statement -- they assert that a run
  // whose bill contradicts its configuration throws before an artifact exists, not that a function does.
  const expanded = { questions: 121, phrases: 480, refused: 2 };

  function dataset(questions: number): BenchmarkDataset {
    return {
      name: 'fixture',
      questions: Array.from({ length: questions }, (_, index) => ({
        id: `q${index}`,
        capability: 'IE',
        question: `Question ${index}?`,
        expected: 'one',
        context: [],
      })),
    };
  }

  /** A system that answers and reports a product-index bill, in the shape `CortexMemory` reports one. */
  class CostSystem implements MemorySystem {
    readonly name = 'cost';
    readonly #payload: Bill | undefined;

    constructor(payload: Bill | undefined) {
      this.#payload = payload;
    }

    async answer(): Promise<Answer> {
      return 'one';
    }

    indexCost(): unknown {
      return this.#payload;
    }
  }

  const BASELINE: MemorySystem = { name: 'reference-pipeline', answer: () => 'one' };

  function run(overrides: Partial<MemoryArmConfig>, feature: MemorySystem) {
    return runCortexMemoryArm(dataset(3), BASELINE, feature, {
      runs: 1,
      scorer: exactMatchScorer,
      generatedAt: '1970-01-01T00:00:00.000Z',
      memoryArmConfig: { ...config(), ...overrides },
    });
  }

  function runWithBill(overrides: Partial<MemoryArmConfig>, payload: Bill | undefined) {
    return run(overrides, new CostSystem(payload));
  }

  it('accepts a run whose index issued more queries than retrievals', async () => {
    // The one receipt: the product's own bill. `queries > indexes` is the plan having acted on at least
    // one question, and it is a count the index wrote rather than a count the harness predicted.
    await expect(
      runWithBill({ queryExpansionCounts: expanded }, bill({ queries: 400 })),
    ).resolves.toBeDefined();
  });

  it('refuses a run that produced phrases and issued one query per retrieval', async () => {
    // This is the defect the round closes: `self-index` reads the plan, not the cases, so before the plan
    // existed every `queryExpansion=llm` dispatch of the registered arm was a control. The run must fail
    // rather than write an artifact whose accuracy is the bare question's under a treatment's name.
    await expect(
      runWithBill({ queryExpansionCounts: expanded }, bill({ queries: 121 })),
    ).rejects.toThrow(/reached no ranking/);
  });

  it('says nothing when the configuration names no expansion', async () => {
    // A control run has no counts, and `undefined` is that state rather than a zeroed object -- the same
    // rule `toMemoryArmConfig` follows, and the reason "ran the control" and "predates the field" are not
    // the same bytes.
    await expect(runWithBill({}, bill({ queries: 121 }))).resolves.toBeDefined();
  });

  it('says nothing when the model produced nothing to reach', async () => {
    // Every phrase refused is a legitimate run: the question keeps its bare query, the accuracy is the
    // control's, and the field that says so is `refused`. Failing here would blame the wiring for the
    // model's answer, which is the mistake §13.97's parser was written to keep separable.
    await expect(
      runWithBill(
        { queryExpansionCounts: { questions: 121, phrases: 0, refused: 121 } },
        bill({ queries: 121 }),
      ),
    ).resolves.toBeDefined();
  });

  it('says nothing when the product reports no bill at all', async () => {
    // Two shapes reach this, and they are one shape in the artifact: a system with no `indexCost()`
    // capability, which is every non-product system, and a product run whose index never existed -- a
    // corpus that admitted no turns. `indexCostAcross` publishes `selfIndex` only when something was
    // built, so a bill of zeros cannot arrive as zeros, and there is deliberately no branch for it: a
    // guard for a state no caller can produce is a branch no test can reach either.
    //
    // A refusal here would fail a legitimate run on a fact about the admission gate rather than about the
    // arm, which is the mistake this receipt exists to avoid making.
    await expect(
      run({ queryExpansionCounts: expanded }, { name: 'no-cost', answer: () => 'one' }),
    ).resolves.toBeDefined();
    await expect(
      runWithBill({ queryExpansionCounts: expanded }, bill({ indexes: 0, queries: 0, turns: 0 })),
    ).resolves.toBeDefined();
  });

  it('names one query in the singular, because the message is read rather than parsed', async () => {
    // The refusal's sentence is the whole record of what went wrong, since the artifact is the thing that
    // was not written. A reader deciding whether the plan failed or the dispatch was misspelled is
    // reading exactly this line, and `1 queries` would be a small wrongness in the one place with no
    // other evidence.
    await expect(
      runWithBill({ queryExpansionCounts: expanded }, bill({ queries: 1 })),
    ).rejects.toThrow(/1 query for/);
  });
});
