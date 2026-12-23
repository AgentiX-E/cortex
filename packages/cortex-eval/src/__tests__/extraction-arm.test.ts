/**
 * The arm had a mechanism and no dispatch.
 *
 * `PREREGISTRATION-EXTRACTION.md` was written before the product could carry it: it said
 * `Blocked on: extraction` for one round because `assembleMemory` had no such key, and its §2 named the
 * treatment as `assembleMemory({ extraction: { propose, promptVersion } })`. The product has that key now
 * (`d357e0d4`: `atom.ts`, `cache.ts`, `extraction.ts`, the ninth erasure surface, ledger rows 37 and 38).
 * What it does not have is a way for a **dispatch** to turn it on, which is the same gap `superseded-arm`
 * records one axis over:
 *
 *     workflow env → cortex-eval reader → CortexMemoryArmOptions → run-ablation constructor
 *                  → CortexMemory → prompt bytes → artifact
 *
 * This file covers the middle of that chain, and the last link -- the D1 meter the registration makes the
 * arm's own guard -- because a mechanism whose fidelity is read by a script over a reviewed page is a
 * mechanism nobody measured on a run.
 *
 * ## Why `extraction` is a named value rather than a boolean
 *
 * The field's grammar is `none | atoms`, and only because `none` is the state every archived artifact was
 * printed under: an artifact that spelled nothing would make "ran the control" and "predates the field" the
 * same bytes, which is the defect every always-present field in `MemoryArmConfig` exists to prevent. A
 * boolean would have to spell the control as absence and would then not be able to say it.
 *
 * ## Why the D1 reading arrives through a reader rather than through the system
 *
 * `CortexMemory.extractionCensus()` exists, but the arm builds **one instance per worker** and the pipeline
 * is one object shared by all of them, so reading the accessor off each instance and summing -- the shape
 * every other census here uses -- would multiply one pipeline's counts by the worker count. `41773546221`
 * published exactly that error in the other direction (`census-unit`). The pipeline is the caller's, so the
 * caller hands the arm a reader for it, which is the same argument `toMemoryArmConfig`'s `embedding` and
 * `reader` parameters record.
 */
import { describe, expect, it } from 'vitest';

import { exactMatchScorer } from '../metrics.js';
import {
  cortextMemoryArmOptions,
  runCortexMemoryArm,
  toMemoryArmConfig,
} from '../bench-memory-arm.js';
import { formatAblationReport, type AblationReport, type MemoryArmConfig } from '../report.js';

import type { BenchmarkDataset, ExtractionCensusReading, MemorySystem } from '../types.js';

/** The arm switched on, which is the state every dispatch to `benchmark-cortex-memory.yml` is in. */
const ARM_ON = { CORTEX_MEMORY: '1' } as const;

/** The identity configuration, so a report can be built without naming a single mechanism. */
const GATE: MemoryArmConfig = {
  threshold: 0,
  retrievalThreshold: 0,
  sessionBudget: null,
  sourceTrust: 0.5,
  confidenceSignal: 'none',
  promptContract: 'abstention',
  relevanceSignal: 'none',
  relevanceTopK: 64,
};

/** One pipeline's census, in the shape `ExtractionPipeline.census()` returns. */
const CENSUS = {
  turns: 40,
  calls: 30,
  failed: { provider: 1, malformed: 0 },
  withoutAtoms: 5,
  atoms: 120,
  verbatim: 20,
  verbatimShare: 0.16666666666666666,
  // One name-bearing turn of two: the exhibit's shape, at the size of a census rather than of a question.
  entityRetention: { tokens: 24, retained: 17, share: 17 / 24 },
  refused: { empty: 0, unattested: 2 },
  cache: { hits: 10, misses: 30, drifted: 0, evicted: 0, entries: 30 },
} as const;

function dataset(): BenchmarkDataset {
  return {
    name: 'fixture',
    questions: [
      { id: 'q0', capability: 'IE', question: 'What did she buy?', expected: 'one', context: [] },
    ],
  };
}

/**
 * A real A/B through `runCortexMemoryArm`.
 *
 * The report is the printer's input and a dozen aggregates are read from it, so a fixture invented here
 * would be a second description of that record that drifts from the first.
 */
async function runWith(options: {
  readonly extraction?: string;
  readonly census?: () => unknown;
}): Promise<AblationReport> {
  const system = (name: string): MemorySystem => ({ name, answer: () => 'one' });
  const result = await runCortexMemoryArm(
    dataset(),
    system('reference-pipeline'),
    system('cortex-memory'),
    {
      runs: 1,
      scorer: exactMatchScorer,
      generatedAt: '1970-01-01T00:00:00.000Z',
      memoryArmConfig: {
        ...GATE,
        ...(options.extraction === undefined ? {} : { extraction: options.extraction }),
      },
      // Cast rather than typed, and deliberately: two tests below hand a payload the type forbids
      // (`turns: -1`, a string, a bare number) because that is what a JavaScript caller can do and what the
      // arm's field-by-field validation exists to survive. Typing the fixture would delete the test.
      ...(options.census === undefined
        ? {}
        : { extractionCensus: options.census as () => ExtractionCensusReading }),
    },
  );
  return result.report;
}

describe('the arm can be dispatched to print atoms instead of turns', () => {
  it('reads its own variable, and an unset variable is the state every artifact was printed under', () => {
    expect(cortextMemoryArmOptions({ ...ARM_ON }).extraction).toBe('none');
    expect(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: 'none' }).extraction,
    ).toBe('none');
    // Blank is the same state: GitHub substitutes the empty string for an unset `workflow_dispatch` input,
    // and `Number('')`/`''` read as configured would make the control unreachable from a dispatch.
    expect(cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: '  ' }).extraction).toBe(
      'none',
    );
  });

  it('accepts the treatment by name', () => {
    expect(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: 'atoms' }).extraction,
    ).toBe('atoms');
  });

  it('rejects a name the product cannot apply instead of defaulting to the control', () => {
    // The failure this prevents is the expensive one: a dispatch that asked for atoms and silently printed
    // turns would publish the registered arm's own accuracy as the extraction path's price, and the
    // registration's revert rule would then delete the option on a dispatch that never exercised it.
    for (const bad of ['true', '1', 'on', 'ATOMS', 'atom', 'turn']) {
      expect(() => cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: bad })).toThrow(
        /CORTEX_MEMORY_EXTRACTION must be one of/,
      );
    }
  });

  it('records the state on a disabled arm as none, not as the variable', () => {
    // A disabled arm renders no prompt, so no atom was printed. Reading the variable here would put a
    // treatment on the record of a run that never assembled one.
    const disabled = cortextMemoryArmOptions({ CORTEX_MEMORY_EXTRACTION: 'atoms' });
    expect(disabled.enabled).toBe(false);
    expect(disabled.extraction).toBe('none');
    expect(toMemoryArmConfig(disabled).extraction).toBe('none');
  });
});

describe('the artifact says which rendering ran, on every run', () => {
  it('projects the value, so "ran the control" and "predates the field" are different bytes', () => {
    expect(toMemoryArmConfig(cortextMemoryArmOptions({ ...ARM_ON })).extraction).toBe('none');
    expect(
      toMemoryArmConfig(cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: 'atoms' }))
        .extraction,
    ).toBe('atoms');
  });

  it('prints the value on the line a human reads, for every run including the control', async () => {
    expect(
      formatAblationReport(await runWith({ extraction: 'atoms', census: () => CENSUS })),
    ).toContain('extraction=atoms');
    // `none` is printed rather than omitted, for the reason every always-present field here is: the control
    // ran, and a reader deciding whether two artifacts are comparable has to see that on the line.
    expect(formatAblationReport(await runWith({ extraction: 'none' }))).toContain(
      'extraction=none',
    );
  });
});

describe('the D1 meter is read from the run, not from a reviewed page', () => {
  it('publishes the pipeline’s census, with the share recomputed rather than copied', async () => {
    // Recomputed from the two counts for the reason `voteCountsAcross` sums and then judges: a share that
    // arrived as a field of its own could disagree with the numbers printed beside it, and a reader would
    // then have to guess which of them was the reading.
    const report = await runWith({ extraction: 'atoms', census: () => CENSUS });
    expect(report.extraction).toEqual({
      turns: 40,
      calls: 30,
      atoms: 120,
      verbatim: 20,
      // 20 / 120, and it is `D1`'s numerator and denominator: the registration's bar is 45%.
      verbatimShare: 20 / 120,
      // Recomputed from the pair, not copied: a share that arrived on its own could disagree with the counts
      // printed beside it, and the count is the one a reader can reproduce.
      entityRetention: { tokens: 24, retained: 17, share: 17 / 24 },
      withoutAtoms: 5,
      failed: { provider: 1, malformed: 0 },
      refused: { empty: 0, unattested: 2 },
      cache: { hits: 10, misses: 30, drifted: 0, evicted: 0 },
    });
  });

  it('says "no atom was produced" rather than zero when the pipeline printed nothing', async () => {
    // `null` and `0` are different findings: `0` is a proposer that answered with slices on every atom, which
    // is the worst possible fidelity, and `null` is a run that produced no atom at all. A share of zero would
    // clear the 45% bar for the wrong reason.
    const report = await runWith({
      extraction: 'atoms',
      census: () => ({ ...CENSUS, atoms: 0, verbatim: 0, verbatimShare: null }),
    });
    expect(report.extraction?.verbatimShare).toBeNull();
  });

  it('publishes nothing when the run carried no pipeline', async () => {
    // Absence rather than a zeroed record: `atoms: 0` on a control run is the shape that makes a mechanism
    // look administered and inert, which is `§10.10`'s error one axis over.
    const report = await runWith({ extraction: 'none' });
    expect(report.extraction).toBeUndefined();
    expect('extraction' in report).toBe(false);
    expect(formatAblationReport(report)).toContain('extraction=none');
  });

  it('refuses an artifact that claims atoms the pipeline never printed', async () => {
    // The receipt, in the shape `assertIndexEmbeddingReached` has: the config says the run printed atoms and
    // the reader says there is no pipeline. Only one of the two statements can be true, and the artifact must
    // not be written while both are.
    await expect(runWith({ extraction: 'atoms' })).rejects.toThrow(/extraction/);
  });

  it('refuses a control artifact whose pipeline made calls', async () => {
    // The mirror: a `none` arm whose pipeline was asked about thirty sentences is the treatment wearing the
    // control's name, and every other field of the artifact would agree with the label.
    await expect(runWith({ extraction: 'none', census: () => CENSUS })).rejects.toThrow(
      /extraction/,
    );
  });
  it('refuses a control artifact whose pipeline published atoms without spending a call', async () => {
    // The second half of the receipt, and not a restatement of the first: a memoised pipeline can publish
    // atoms with `calls: 0` (every sentence was a hit), so a check that short-circuited on `calls` alone
    // would pass a control arm that printed statements it never asked for. The two counters answer different
    // questions -- what was paid for, and what was printed -- and either one is enough to contradict `none`.
    await expect(
      runWith({ extraction: 'none', census: () => ({ ...CENSUS, calls: 0, atoms: 5 }) }),
    ).rejects.toThrow(/extraction/);
  });
});

describe('a census the arm cannot read is discarded, not coerced', () => {
  /**
   * The payload is a shape on the **product's** public API, and this is the arm's only defence against a
   * version of it that moved. Every case below is a real way for a half-built or half-renamed census to
   * arrive: `null` is the accessor's "no pipeline", a bare number is a wrong call, and a fractional or
   * negative count is arithmetic that will render as an observation.
   *
   * The runs name `none` on purpose. On a `none` arm the assertion has nothing to contradict, so what is
   * under test is the reader rather than the receipt: a payload the arm cannot read must produce **no
   * field at all**, because a half-read census is an artifact that looks measured.
   */
  it('publishes no field for a payload that is not the census', async () => {
    const payloads: unknown[] = [
      null,
      42,
      'census',
      { ...CENSUS, turns: -1 },
      { ...CENSUS, atoms: 1.5 },
      { ...CENSUS, calls: 'thirty' },
      { ...CENSUS, failed: null },
      { ...CENSUS, refused: { empty: 0 } },
      { ...CENSUS, cache: { hits: 10 } },
      // The retention pair, in the three ways a payload can fail it. `retained > tokens` is the one worth
      // naming: the recogniser counts distinct names in a turn and asks how many the atoms still carry, so the
      // retained set is a subset by construction, and a payload that says otherwise is a reader or a pipeline
      // disagreeing with itself. A share printed from it (141%) is worse than a missing field, because nobody
      // can reproduce it.
      { ...CENSUS, entityRetention: null },
      { ...CENSUS, entityRetention: { tokens: 10, retained: 14, share: 1.4 } },
      { ...CENSUS, entityRetention: { tokens: 10 } },
      { turns: 1 },
    ];
    for (const payload of payloads) {
      const report = await runWith({ extraction: 'none', census: () => payload });
      expect({ payload, field: report.extraction }).toEqual({ payload, field: undefined });
    }
  });

  it('treats a reader that throws as a broken capability rather than a failed run', async () => {
    // The rule every other census reader here follows (`recoveryOf`, `readerSearchOf`): an accessor that
    // throws is an instrument that is not there. Sending the run to an exception would lose 500 answers to a
    // reporting defect, which is the trade `402`-class failures already charge too much for.
    const report = await runWith({
      extraction: 'none',
      census: () => {
        throw new Error('census unavailable');
      },
    });
    expect(report.extraction).toBeUndefined();
  });

  it('still refuses the artifact when the claim stands and the payload is unreadable', async () => {
    // The two rules composed, and the composition is the interesting case: a `atoms` run whose census cannot
    // be read has no bill, so the label is unsupported. It must fail rather than publish `extraction: atoms`
    // with no meter beside it -- `D1` would then be missing on the one artifact the registration asked for.
    await expect(runWith({ extraction: 'atoms', census: () => ({ turns: -1 }) })).rejects.toThrow(
      /extraction/,
    );
  });
});

describe('a run that dies still reports what the proposer cost', () => {
  /**
   * `48575420551` asked the proposer 48,928 times, printed atoms for 96 of 150 questions, and left a failure
   * record whose only surviving number was the bill. The census existed in the process the whole time -- the
   * pipeline is built by the arm's caller and reaches the arm as a reader -- and nothing carried it out.
   *
   * Both tests below are end-to-end through `runCortexMemoryArm` with a system that throws on its second
   * question, because the carrier is one line inside a `catch` and a unit test of that line would prove the
   * line rather than the wiring. The pair is the contract: a treatment attaches its census, a control that
   * had no pipeline attaches nothing at all.
   */
  const CENSUS = {
    turns: 4_032,
    calls: 4_032,
    atoms: 9_180,
    verbatim: 3_211,
    verbatimShare: 3_211 / 9_180,
    entityRetention: { tokens: 12_400, retained: 9_680, share: 9_680 / 12_400 },
    withoutAtoms: 411,
    failed: { provider: 0, malformed: 0 },
    refused: { empty: 3, unattested: 17 },
    cache: { hits: 0, misses: 4_032, drifted: 0, evicted: 0 },
  };

  /** Two questions, so the run has one answer before the failure and a partial is worth writing. */
  function twoQuestions(): BenchmarkDataset {
    return {
      name: 'fixture-two',
      questions: [
        { id: 'q0', capability: 'IE', question: 'What did she buy?', expected: 'one', context: [] },
        { id: 'q1', capability: 'IE', question: 'What did he buy?', expected: 'one', context: [] },
      ],
    };
  }

  /** Answers once, then dies the way the provider killed `48575420551`. */
  function diesOnTheSecondQuestion(): MemorySystem {
    let seen = 0;
    return {
      name: 'cortex-memory',
      answer: async () => {
        seen += 1;
        if (seen > 1) throw new Error('LLM request failed: 402 Payment Required');
        return 'one';
      },
    };
  }

  it('carries the census on the partial the runner attached', async () => {
    const error = await runCortexMemoryArm(
      twoQuestions(),
      { name: 'reference-pipeline', answer: () => 'one' },
      diesOnTheSecondQuestion(),
      {
        runs: 1,
        scorer: exactMatchScorer,
        generatedAt: '1970-01-01T00:00:00.000Z',
        memoryArmConfig: { ...GATE, extraction: 'atoms' },
        extractionCensus: () => CENSUS,
      },
    ).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(Error);
    const partial = (error as { partial?: { extraction?: unknown; reached?: number } }).partial;
    // The premise: a partial exists at all. Without it there is nothing to carry a census on, and this
    // test would pass on a build whose failure path had stopped writing one.
    expect(partial).toBeDefined();
    expect(partial?.extraction).toEqual(CENSUS);
  });

  it('leaves a control arm without the field, because it never had a pipeline', async () => {
    // `calls: 0` on a run that held no proposer would read as a mechanism administered and idle rather than
    // as one that was never built, which is the distinction `verbatimShare: null` keeps on the success path.
    const error = await runCortexMemoryArm(
      twoQuestions(),
      { name: 'reference-pipeline', answer: () => 'one' },
      diesOnTheSecondQuestion(),
      {
        runs: 1,
        scorer: exactMatchScorer,
        generatedAt: '1970-01-01T00:00:00.000Z',
        memoryArmConfig: { ...GATE, extraction: 'none' },
      },
    ).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    const partial = (error as { partial?: { extraction?: unknown } }).partial;
    expect(partial).toBeDefined();
    expect(partial !== undefined && 'extraction' in partial).toBe(false);
  });
});

/**
 * The coverage question, which is the same rendering with a different question asked of it.
 *
 * `PREREGISTRATION-EXTRACTION.md` §6 dispatched the admission question and read 0.79 atoms per turn, 35.6%
 * of the names kept and −12.17 points of `IE`. `PREREGISTRATION-EXTRACTION-V2.md` §2 dispatches the
 * coverage question as a third value of the same variable, because the thing that changed is *what the
 * prompt asks* and not *what the renderer prints*: the reader still sees atoms, so a second variable would
 * let an artifact say `atoms` with a prompt nobody sent.
 *
 * The tests here are the arm's half of that claim -- the grammar, the record, and the receipt that holds the
 * label to the census. The product's half is `cortex-core/src/triage/__tests__/coverage-prompt.test.ts`
 * (the template, its version, and the gates that do not fork with it).
 */
describe('the arm can be dispatched to ask the coverage question', () => {
  it('accepts the third value by name and rejects the names around it', () => {
    expect(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: 'atoms-coverage' }).extraction,
    ).toBe('atoms-coverage');
    // `/coverage`, `coverage` and `coverage-atoms` are the three misspellings a person writes; each one is
    // refused rather than defaulted, because a dispatch that silently became the control publishes the
    // control's accuracy under the treatment's name.
    for (const bad of ['coverage', 'atoms/coverage', 'coverage-atoms', 'exhaustive']) {
      expect(() => cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: bad })).toThrow(
        /CORTEX_MEMORY_EXTRACTION must be one of/,
      );
    }
  });

  it('records and prints the question on the artifact, so two atom runs are distinguishable', () => {
    const config = toMemoryArmConfig(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: 'atoms-coverage' }),
    );
    expect(config.extraction).toBe('atoms-coverage');
  });

  it('records the beside-the-turn rendering under its own label', () => {
    const config = toMemoryArmConfig(
      cortextMemoryArmOptions({ ...ARM_ON, CORTEX_MEMORY_EXTRACTION: 'atoms-alongside' }),
    );
    expect(config.extraction).toBe('atoms-alongside');
  });

  it('holds atoms-alongside to the coverage question, since it prints that question’s atoms', async () => {
    const report = await runWith({
      extraction: 'atoms-alongside',
      census: () => ({ ...CENSUS, promptVersion: 'extraction-proposer/v1' }),
    });
    expect(report.extraction?.promptVersion).toBe('extraction-proposer/v1');
    await expect(
      runWith({
        extraction: 'atoms-alongside',
        census: () => ({ ...CENSUS, promptVersion: 'triage-proposer/v4' }),
      }),
    ).rejects.toThrow(/label names one question and the run asked another/);
  });

  it('prints the value on the line a human reads', async () => {
    expect(
      formatAblationReport(
        await runWith({
          extraction: 'atoms-coverage',
          census: () => ({ ...CENSUS, promptVersion: 'extraction-proposer/v1' }),
        }),
      ),
    ).toContain('extraction=atoms-coverage');
  });

  it('reads the pipeline’s own question and publishes it', async () => {
    const report = await runWith({
      extraction: 'atoms-coverage',
      census: () => ({ ...CENSUS, promptVersion: 'extraction-proposer/v1' }),
    });
    expect(report.extraction?.promptVersion).toBe('extraction-proposer/v1');
    // And absence stays absent: the artifacts written before the field existed made no claim, and a default
    // would manufacture one for them.
    expect(
      (await runWith({ extraction: 'atoms', census: () => CENSUS })).extraction,
    ).not.toHaveProperty('promptVersion');
  });

  it('refuses a label that names one question and a census that names the other', async () => {
    // The defect this closes is the one no local test can reach: the harness builds the proposer and the
    // pipeline in a function that needs a dataset, a pool and a key, so a template chosen wrongly there is
    // invisible to every gate. Filed under coverage, answered by triage, and the registration would read the
    // admission question's −12 points as the coverage question's result.
    await expect(
      runWith({
        extraction: 'atoms-coverage',
        census: () => ({ ...CENSUS, promptVersion: 'triage-proposer/v4' }),
      }),
    ).rejects.toThrow(/label names one question and the run asked another/);
    await expect(
      runWith({
        extraction: 'atoms',
        census: () => ({ ...CENSUS, promptVersion: 'extraction-proposer/v1' }),
      }),
    ).rejects.toThrow(/label names one question and the run asked another/);
  });

  it('refuses an artifact with no label and a pipeline that ran, because the two contradict', async () => {
    // The archive case: an artifact written before `extraction` was a field, carrying counts from a pipeline.
    // `none` would be a claim the run printed turns, and `undefined` is a claim the field did not exist -- the
    // counts say a third thing, so the record is refused rather than read as the closest of the two.
    await expect(runWith({ census: () => CENSUS })).rejects.toThrow(/<absent>/);
  });

  it('refuses a label it has no question for, rather than passing it through unchecked', async () => {
    // The fourth direction, and the one that keeps this receipt from being a receipt for two labels only: an
    // artifact saying `atoms-coverage-v2` would otherwise be written with every check silently skipped, and
    // the reader comparing it with `atoms` would have nothing to compare but the string.
    await expect(
      runWith({
        extraction: 'atoms-coverage-v2',
        census: () => ({ ...CENSUS, promptVersion: 'extraction-proposer/v1' }),
      }),
    ).rejects.toThrow(/knows no question by that name/);
  });

  it('tolerates a census with no question on it, because the archive is full of them', async () => {
    // `atoms` artifacts from `48704774588` and `48728455590` carry no `promptVersion`. Refusing them would
    // make every reading this campaign has taken unreadable by the code that took it.
    const report = await runWith({ extraction: 'atoms-coverage', census: () => CENSUS });
    expect(report.extraction?.atoms).toBe(120);
  });

  it('holds its prompt-family table to the versions the product actually stamps', async () => {
    // Duplicated constants with a test holding them, which is the pattern `test_session_clock_wiring.py` uses
    // across the Python boundary: the arm imports the product type-only, so it cannot ask `cortex-core` what
    // its versions start with. A rename there has to break something here.
    // Read off the templates rather than their version constants: the export census refuses a name nothing
    // outside its module calls, so `COVERAGE_TEMPLATE.version` **is** the only spelling of that string the
    // package offers -- which makes it the right subject here as well as the available one.
    const { COVERAGE_TEMPLATE, PROPOSER_PROMPT_VERSION } = await import('@agentix-e/cortex-core');
    const COVERAGE_PROMPT_VERSION = COVERAGE_TEMPLATE.version;
    await expect(
      runWith({
        extraction: 'atoms-coverage',
        census: () => ({ ...CENSUS, promptVersion: `${COVERAGE_PROMPT_VERSION}` }),
      }),
    ).resolves.toBeDefined();
    await expect(
      runWith({
        extraction: 'atoms',
        census: () => ({ ...CENSUS, promptVersion: `${PROPOSER_PROMPT_VERSION}` }),
      }),
    ).resolves.toBeDefined();
  });
});
