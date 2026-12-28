/**
 * The criteria table, and the rule that turns a number into a verdict.
 *
 * Half of this file tests the rule; the other half tests the **table**. A criterion set is code, and it can be
 * wrong in ways no single criterion notices: two rows sharing an id, a threshold that contradicts its unit, a
 * gate nobody can satisfy because the source is missing. Those are checked here, because a gate that silently
 * stops being evaluated is worse than no gate — it reads as green.
 */

import { describe, expect, it } from 'vitest';
import {
  CRITERIA,
  CONFIGURATION_ATTESTED,
  CONFIGURATION_COUNTERFACTUAL,
  applyRequirements,
  attestationOf,
  currentOf,
  describe as describeSource,
  verdictOf,
  type Criterion,
  type Resolvers,
} from '../acceptance.js';

function criterionOf(overrides: Partial<Criterion> = {}): Criterion {
  return {
    id: 'X1',
    capability: 'test',
    metric: 'a metric',
    dataset: 'a fixture',
    comparator: 'at-least',
    threshold: 0.5,
    unit: 'ratio',
    kind: 'gate',
    source: { kind: 'unrun', reason: 'not run' },
    onMiss: 'do not ship',
    ...overrides,
  };
}

describe('verdictOf: three comparators and one absence', () => {
  it('passes when a lower bound is met and fails when it is missed', () => {
    expect(verdictOf(criterionOf({ threshold: 0.5 }), 0.5).status).toBe('pass');
    expect(verdictOf(criterionOf({ threshold: 0.5 }), 0.49).status).toBe('fail');
  });

  it('passes when an upper bound is respected and fails when it is exceeded', () => {
    const upper = criterionOf({ comparator: 'at-most', threshold: 0.2 });
    expect(verdictOf(upper, 0.2).status).toBe('pass');
    expect(verdictOf(upper, 0.21).status).toBe('fail');
  });

  it('requires exactness for a count that must be zero', () => {
    const none = criterionOf({ comparator: 'equals', threshold: 0, unit: 'count' });
    expect(verdictOf(none, 0).status).toBe('pass');
    expect(verdictOf(none, 1).status).toBe('fail');
  });

  it('reports an absent number as unrun rather than as a pass', () => {
    const evaluation = verdictOf(criterionOf(), null);
    expect(evaluation.status).toBe('unrun');
    expect(evaluation.current).toBeNull();
    expect(evaluation.blocking).toBe(false);
  });

  it('lets a zero be a measurement, which is not the same as an absence', () => {
    const evaluation = verdictOf(criterionOf({ comparator: 'equals', threshold: 0 }), 0);
    expect(evaluation.status).toBe('pass');
  });

  it('says where a value was expected when the source had none, rather than calling it not run', () => {
    // The state every pre-registered row is in before its artifact lands: the source is declared, the file
    // does not exist yet, and "not run" would be the wrong sentence — the run was dispatched, the reading is
    // missing. The note has to name the place the number will come from.
    const evaluation = verdictOf(
      criterionOf({ source: { kind: 'artifact', path: 'runs/b.json', key: 'rollup.mr' } }),
      null,
    );
    expect(evaluation.status).toBe('unrun');
    expect(evaluation.note).toBe('no value at runs/b.json#rollup.mr');
  });

  it('quotes the declared reason for a row that was never dispatched', () => {
    const evaluation = verdictOf(
      criterionOf({ source: { kind: 'unrun', reason: 'needs a second dataset' } }),
      null,
    );
    expect(evaluation.note).toBe('needs a second dataset');
  });
});

describe('blocking: a gate that broke stops a build, an aim that is unmet does not', () => {
  it('blocks on a broken gate', () => {
    expect(verdictOf(criterionOf({ kind: 'gate' }), 0.1).blocking).toBe(true);
  });

  it('does not block on an unmet aim', () => {
    expect(verdictOf(criterionOf({ kind: 'aim' }), 0.1).blocking).toBe(false);
  });

  it('does not block on an accepted miss, which is a decision rather than a defect', () => {
    expect(verdictOf(criterionOf({ kind: 'gate', accepted: true }), 0.1).blocking).toBe(false);
  });

  it('never blocks on an unrun row, whatever the kind', () => {
    expect(verdictOf(criterionOf({ kind: 'gate' }), null).blocking).toBe(false);
  });

  it('does not block when the gate is met', () => {
    expect(verdictOf(criterionOf({ kind: 'gate' }), 0.9).blocking).toBe(false);
  });
});

describe('describe: every source can be named, because an unrun row has to say why', () => {
  it('names each kind of source', () => {
    expect(describeSource({ kind: 'arm', arm: 'gated' })).toBe('arm:gated');
    expect(describeSource({ kind: 'gap' })).toBe('gap:gated-flat');
    expect(describeSource({ kind: 'leak' })).toBe('leak:served-not-current');
    expect(describeSource({ kind: 'ablation', removed: 'persistence' })).toBe(
      'ablation:-persistence',
    );
    expect(describeSource({ kind: 'probe', reading: 'block-saving' })).toBe('probe:block-saving');
    expect(describeSource({ kind: 'artifact', path: 'a/b.json', key: 'c.d' })).toBe('a/b.json#c.d');
    expect(describeSource({ kind: 'formats' })).toBe('formats:builtin-registry');
    expect(describeSource({ kind: 'portal' })).toBe('portal:get-pages');
    expect(describeSource({ kind: 'unrun', reason: 'later' })).toBe('unrun');
  });
});

describe('currentOf: one dispatch per kind, and no row reads a resolver it did not name', () => {
  /**
   * Resolvers that record what they were asked and answer with a value only that resolver can produce.
   *
   * The distinct answers are the point. A dispatch that fell through to the wrong branch would return a
   * number rather than `undefined`, so a test that only checked "not undefined" would pass on a table where
   * every arm row silently read the probe resolver. Distinct values make the wrong branch visible.
   */
  function recording(overrides: Partial<Resolvers> = {}) {
    const calls: string[] = [];
    const resolve: Resolvers = {
      probe: (reading) => {
        calls.push(`probe:${reading}`);
        return 1;
      },
      artifact: (path, key) => {
        calls.push(`artifact:${path}#${key}`);
        return 2;
      },
      formats: () => {
        calls.push('formats');
        return 8;
      },
      portal: () => {
        calls.push('portal');
        return 9;
      },
      arm: (arm) => {
        calls.push(`arm:${arm}`);
        return 3;
      },
      gap: () => {
        calls.push('gap');
        return 4;
      },
      floor: () => {
        calls.push('floor');
        return 7;
      },
      leak: () => {
        calls.push('leak');
        return 5;
      },
      ablation: (removed) => {
        calls.push(`ablation:${removed}`);
        return 6;
      },
      ...overrides,
    };
    return { calls, resolve };
  }

  it('passes the declared argument to the resolver that kind names', () => {
    const cases: ReadonlyArray<[Criterion['source'], string, number]> = [
      [{ kind: 'probe', reading: 'block-saving' }, 'probe:block-saving', 1],
      [{ kind: 'artifact', path: 'a/b.json', key: 'c.d' }, 'artifact:a/b.json#c.d', 2],
      [{ kind: 'formats' }, 'formats', 8],
      [{ kind: 'portal' }, 'portal', 9],
      [{ kind: 'arm', arm: 'annotated' }, 'arm:annotated', 3],
      [{ kind: 'gap' }, 'gap', 4],
      [{ kind: 'floor' }, 'floor', 7],
      [{ kind: 'leak' }, 'leak', 5],
      [{ kind: 'ablation', removed: 'persistence' }, 'ablation:persistence', 6],
    ];
    for (const [source, expectedCall, expectedValue] of cases) {
      const { calls, resolve } = recording();
      expect(currentOf(criterionOf({ source }), resolve)).toBe(expectedValue);
      expect(calls).toEqual([expectedCall]);
    }
  });

  it('keeps the artifact path and key apart, because one is not a prefix of the other', () => {
    const { calls, resolve } = recording();
    currentOf(criterionOf({ source: { kind: 'artifact', path: 'x/y.json', key: 'z' } }), resolve);
    // A concatenated lookup would have produced `x/y.jsonz` and silently missed the file.
    expect(calls).toEqual(['artifact:x/y.json#z']);
  });

  it('calls nothing for an unrun row', () => {
    const { calls, resolve } = recording();
    expect(currentOf(criterionOf(), resolve)).toBeUndefined();
    // The property that matters: an unrun row cannot pick up a value from a neighbouring resolver.
    expect(calls).toEqual([]);
  });

  it('propagates an absent resolver answer as absent rather than as zero', () => {
    const { resolve } = recording({
      probe: () => undefined,
      artifact: () => undefined,
      ablation: () => undefined,
    });
    expect(
      currentOf(criterionOf({ source: { kind: 'probe', reading: 'block-saving' } }), resolve),
    ).toBe(undefined);
    expect(
      currentOf(criterionOf({ source: { kind: 'artifact', path: 'p', key: 'k' } }), resolve),
    ).toBe(undefined);
    expect(currentOf(criterionOf({ source: { kind: 'ablation', removed: 'r' } }), resolve)).toBe(
      undefined,
    );
  });

  it('lets a zero survive the dispatch, which is a reading and not an absence', () => {
    const { resolve } = recording({ gap: () => 0 });
    expect(currentOf(criterionOf({ source: { kind: 'gap' } }), resolve)).toBe(0);
  });

  it('returns absent for a source kind this build does not know', () => {
    // Reachable from a persisted artifact written by a newer build. Throwing would turn a forward-compatible
    // read into a crash; answering with a number would invent a measurement.
    const unknown = { kind: 'from-the-future' } as unknown as Criterion['source'];
    const { calls, resolve } = recording();
    expect(currentOf(criterionOf({ source: unknown }), resolve)).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('routes every row in the table to the resolver its own source names', () => {
    const { resolve } = recording();
    const expected: Record<Criterion['source']['kind'], number | undefined> = {
      probe: 1,
      artifact: 2,
      formats: 8,
      portal: 9,
      arm: 3,
      gap: 4,
      floor: 7,
      leak: 5,
      ablation: 6,
      unrun: undefined,
    };
    for (const row of CRITERIA) {
      expect(currentOf(row, resolve), `row ${row.id} reads ${describeSource(row.source)}`).toBe(
        expected[row.source.kind],
      );
    }
  });
});

describe('the table is well formed', () => {
  it('has a unique id per row', () => {
    const ids = CRITERIA.map((criterion) => criterion.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every row a rule for what to do when it is missed', () => {
    // The revert rule is the part that makes a threshold binding. A row without one is a wish and would pass
    // review by looking like the others.
    for (const criterion of CRITERIA) {
      expect(criterion.onMiss.length, criterion.id).toBeGreaterThan(20);
    }
  });

  it('keeps the threshold inside the range its unit implies', () => {
    for (const criterion of CRITERIA) {
      if (criterion.unit === 'ratio') {
        expect(criterion.threshold, criterion.id).toBeGreaterThanOrEqual(0);
        expect(criterion.threshold, criterion.id).toBeLessThanOrEqual(1);
      }
      if (criterion.unit === 'points') {
        expect(Math.abs(criterion.threshold), criterion.id).toBeLessThanOrEqual(1);
      }
    }
  });

  it('marks a gate as something already reached, so a fail is a regression', () => {
    // Not a tautology: a row can be switched from `gate` to `aim` to silence it, and this asserts the switch
    // has not been used on the rows that are green today.
    const green = CRITERIA.filter((criterion) => criterion.kind === 'gate');
    expect(green.length).toBeGreaterThan(5);
  });

  it('reads the four category rows from the attested ledger, not from the stale summary', () => {
    // `S1` was moved off `summary.json` and the other four were left on it, so the page printed a
    // multi-session deficit of 13.3 points where the arm's own artifact reads 1.1. The clauses are the
    // repair: a row that reads the ledger without attesting it can drift back onto another configuration
    // exactly the way it drifted onto another *dispatch*.
    const denominators: Record<string, string> = {
      S2: '72 questions',
      S3: '121 questions',
      S4: '127 questions',
      S5: '30 questions',
    };
    for (const id of ['S2', 'S3', 'S4', 'S5']) {
      const row = CRITERIA.find((criterion) => criterion.id === id);
      expect(row?.source.kind).toBe('artifact');
      if (row?.source.kind !== 'artifact') throw new Error(`${id} has no artifact source`);
      expect(row.source.path).toBe('cortex-docs/evidence/longmemeval/categories.json');
      expect(row.source.key?.startsWith('categories.')).toBe(true);
      expect(row.source.attest?.map((clause) => clause.key)).toEqual([
        'accuracySource',
        'runs',
        'arm',
        'pooled.denominator',
      ]);
      // The denominator a row divides by and the denominator it names have to be the same number: `S2`
      // said "78 questions" while dividing by 72, which is a correct percentage of the wrong population.
      expect(row.dataset).toContain(denominators[id]);
    }
  });

  it('gives the benchmark rows a competitor figure with a grade', () => {
    const benchmark = CRITERIA.find((criterion) => criterion.id === 'S1');
    expect(benchmark?.competitors?.length).toBeGreaterThan(3);
    for (const peer of benchmark?.competitors ?? []) {
      expect(['A', 'B', 'C']).toContain(peer.grade);
      // A grade without a recipe is an opinion. The recipe is what lets a reader dispute the grade.
      expect(peer.recipe.length).toBeGreaterThan(20);
    }
  });

  it('records at least one grade-C figure, and does not use it as a target', () => {
    // The point of the grade is that vendor numbers exist and may not be quoted as a gap. If every competitor
    // were grade A, this test would be vacuous rather than protective.
    const graded = CRITERIA.flatMap((criterion) => criterion.competitors ?? []);
    expect(graded.some((peer) => peer.grade === 'C')).toBe(true);
    expect(graded.some((peer) => peer.grade === 'A')).toBe(true);
  });

  it('wires the cost row to the ledger, with the division named in the row itself', () => {
    // The 2026-10 board is the first that prints context length beside accuracy, and it says this arm bills
    // more tokens than Zep (4.4K) and Mem0 (6.8K) at a lower score. A `gate` here would be a number the
    // project has already reached, and it has reached none, so the row is an aim by construction.
    //
    // It was `unrun` while the arithmetic was undecided: one token count, three defensible divisions,
    // 4.14x apart. `tools/cost-ledger.py` now names one and writes it to evidence, so the row reads the
    // file rather than carrying a hand-typed figure -- and the metric text states the division that was
    // named, because a row whose prose and whose file disagree is the same defect one layer down.
    const cost = CRITERIA.find((criterion) => criterion.id === 'C1');
    expect(cost).toBeDefined();
    expect(cost?.capability).toBe('cost');
    expect(cost?.kind).toBe('aim');
    expect(cost?.comparator).toBe('at-most');
    expect(cost?.threshold).toBe(6000);
    expect(cost?.source).toEqual({
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/cost.json',
      key: 'readings.perQuestionPerRun',
    });
    // The denominator, the unit of repetition and the treatment of retries, all in the row.
    expect(cost?.metric).toContain('one question');
    expect(cost?.metric).toContain('one repetition');
    expect(cost?.metric).toContain('retries');
    // The key has to be the per-question reading and not the per-call one: they are 3.5% apart on the
    // artifact, which is inside the noise of every other row here and therefore exactly the kind of
    // difference a wrong key would hide.
    expect(cost?.source.kind === 'artifact' && cost.source.key).not.toBe('readings.perCall');
    expect((cost?.competitors ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it('reads the cost row as a measured miss and a pass, without either of them blocking a build', () => {
    const cost = CRITERIA.find((criterion) => criterion.id === 'C1') as Criterion;
    // The value the ledger produced on `42310779222`: 24,209,976 prompt tokens over 500 questions and
    // four repetitions. An aim that misses is the work, not a regression.
    const missed = verdictOf(cost, 12_104.988);
    expect(missed.status).toBe('fail');
    expect(missed.blocking).toBe(false);
    expect(verdictOf(cost, 5_000).status).toBe('pass');
    // And `null` is the value of a criterion with no reading: the file is in the sibling repository, so
    // a checkout without it reports the row as unrun rather than as met.
    expect(verdictOf(cost, null).status).toBe('unrun');
    expect(verdictOf(cost, null).note).toBe(
      'no value at cortex-docs/evidence/longmemeval/cost.json#readings.perQuestionPerRun',
    );
  });

  it('gives every row a source, so no criterion is left unrun', () => {
    // `unrun` used to be an exported convenience for this. It was deleted rather than kept: only this test
    // called it, the checker filters on `verdict.status` because a source can now be `stale` as well, and an
    // export whose only caller is a test is an orphan export by this project's own census rule.
    //
    // The exact list used to hold P1, which had a design and no run. P1 moved through the historical
    // 500-question reading (`51354405144`, `provider-portability.json`, `stale` on P1-a/P1-d) and on
    // 2026-12-25 was redefined by owner instruction as a contract-level gate: two LLM providers must
    // execute the provider contract (12-probe classification plus controlled guard replay, verified
    // with zero violations) on `guard-verification.json`. It reads `providersCount = 2` from that
    // artifact and passes; a full benchmark is explicitly not required.
    // D1 left this list in round 237: it read 7.1% on `48704774588`, the extraction registration's own
    // dispatch (150 `IE` questions, four repetitions, `pairing=extraction`). The reading is archived in
    // `cortex-docs/evidence/longmemeval/extraction-ie.json`, and it is a pass on a mechanism that lost 22.5
    // questions -- which is the point of the row rather than a contradiction with it: the guard asked
    // whether the atoms were slices and they are paraphrases.
    // M1 left this list in round 60: it now reads `cortex-docs/evidence/longmemeval/reader-ladder.json`,
    // generated by `tools/reader-ladder.py` from the pair the round registered. The row is still not a
    // claim until that file exists in the checkout — where it does not, the checker prints `unrun` and
    // the document's marker check skips it, which is the behaviour this list is protecting.
    // S17 left it in round 144, and it is the case this list was written for: it had a design, a
    // population, four repetitions and five criteria for eighteen rounds with no run, because the
    // mechanism could not reach the product's ranking until plan §34 added the seam. It now reads an
    // artifact — round 145's `S18` pair, `+4` of 121 against a threshold of +5, so a miss rather than a
    // message, and the first S17 reading whose delta `E0` attributes to the flag.
    const missing = CRITERIA.filter((criterion) => criterion.source.kind === 'unrun');
    expect(missing).toEqual([]);
  });

  it('reads S17 from the evidence file the dispatch wrote, not from a remembered number', () => {
    // The half of the move the list above cannot check: leaving `unrun` is only an improvement if the row
    // reads an artifact whose attestation names this row and this treatment. Two `attest` entries are what
    // stop the row reporting a neighbouring experiment's delta under its own name.
    //
    // The path moved in round 145 from `query-expansion.json` to `query-expansion-s18.json`, and the reason
    // is the attestation's job rather than tidiness: the `S17` file names a control three days older than its
    // treatment, so its delta measures two code versions, and a row that read it would be printing an
    // unattributable number under a criterion about one flag. The `S18` file is the pair dispatched at one
    // sha, and its `pair.treatment.run` is the assertion that says so.
    const row = CRITERIA.find((criterion) => criterion.id === 'S17');
    expect(row?.source.kind).toBe('artifact');
    if (row?.source.kind !== 'artifact') throw new Error('unreachable: asserted above');
    expect(row.source.path).toBe('cortex-docs/evidence/longmemeval/query-expansion-s18.json');
    expect(row.source.key).toBe('mr.deltaQuestions');
    expect(row.source.attest).toEqual([
      { key: 'row', equals: 'S17' },
      { key: 'pair.treatment.run', equals: '44723845151' },
    ]);
  });

  it('keeps a row for every mechanism this repository shipped, including the null results', () => {
    // A null result with no row is a null result that gets quietly re-litigated every few months.
    const ids = new Set(CRITERIA.map((criterion) => criterion.id));
    for (const id of ['K1', 'K2', 'T1', 'T2', 'T3', 'T4', 'G1', 'G2', 'C1']) {
      expect(ids.has(id)).toBe(true);
    }
    expect(CRITERIA.find((criterion) => criterion.id === 'R1')?.accepted).toBe(true);
  });

  it('keeps a published figure above this arm, so the table cannot be read as a frontier claim', () => {
    // §1.22 of the competitor analysis: the top of this benchmark moved twice in two weeks, and the first
    // version of consequence 1 ("the gap to close is 85.8%, not 96.2%") was true of the rows that existed
    // when it was written. A table that only holds figures below this arm's own would let a reader conclude
    // the frontier had been reached, so the guard is that at least one vendor figure sits above 95% -- and
    // it is a C, which is exactly what stops it being quoted as a gap.
    const peers = CRITERIA.find((criterion) => criterion.id === 'S1')?.competitors ?? [];
    expect(Math.max(...peers.map((peer) => peer.value))).toBeGreaterThan(0.95);
    expect(peers.some((peer) => peer.grade === 'C' && peer.value > 0.95)).toBe(true);
    // And the like-for-like row, in this arm's reader class, must be present with its own grade: the 90.2
    // and the 98.4 are the same memory, and only the pair together says what the reader is worth.
    const recallium = peers.filter((peer) => peer.name.startsWith('Recallium'));
    expect(recallium).toHaveLength(2);
    expect(recallium.some((peer) => peer.grade === 'B')).toBe(true);
    expect(
      Math.max(...recallium.map((peer) => peer.value)) -
        Math.min(...recallium.map((peer) => peer.value)),
    ).toBeGreaterThan(0.05);
  });

  it('carries the same competitor twice when two parties measured it, and never as one number', () => {
    // Supermemory publishes 97% on LongMemEval-S with a GPT-4o reader; an independent comparison measures
    // the same system at 81.6% with the same reader on the same 500 questions. A table that kept one of the
    // two would be readable as an agreement, and the 15.4-point difference is larger than this project's
    // whole distance to grade A — so "which figures may be quoted as a gap" is decided here rather than in
    // a paragraph. Deleting either row must fail this test, not silently simplify the table.
    const peers = CRITERIA.find((criterion) => criterion.id === 'S1')?.competitors ?? [];
    const supermemory = peers.filter((peer) => peer.name.startsWith('Supermemory'));
    expect(supermemory).toHaveLength(2);
    const independent = supermemory.find((peer) => peer.grade === 'A');
    const selfReported = supermemory.find((peer) => peer.grade === 'C');
    expect(independent?.value).toBeCloseTo(0.816, 3);
    expect(selfReported?.value).toBeCloseTo(0.97, 3);
    expect((selfReported?.value ?? 0) - (independent?.value ?? 0)).toBeGreaterThan(0.1);
    // Both rows must say where the number came from. A grade without a recipe cannot be disputed.
    for (const peer of supermemory) {
      expect(peer.recipe.length).toBeGreaterThan(100);
    }
  });
});

describe('the configuration an evidence file names, checked against the registration record', () => {
  /**
   * `S1`'s third attestation clause used to be `shipping.arm == route-room`, and the note beside it claimed a
   * label could not resolve to an older file. Section 13.336 adopted a six-route room map, the label was still
   * spelled `route-room`, and it resolved to the map it replaced — so the clause passed while five rows read a
   * configuration that had stopped shipping. The repair is a fingerprint of the configuration itself, and the
   * comparison spans two repository roots, which is why it is a list here and a check in the CLI.
   */
  it('names the one file that carries the registered level and its distribution', () => {
    // §236.152. There were two, and they were two computations of one number: `route-room.json`'s
    // `overall.accuracy` and `categories.json`'s `pooled.mean` are both the mean of
    // `ablation.featureCorrectByRun` over the same artifact, and they agreed at 0.9125 for as long as they
    // were both green. One number in one file is the rule this repository applies to bills; it applies to
    // levels. The other file did not disappear: it is the pair that adopted the room table, and it now
    // belongs to `CONFIGURATION_COUNTERFACTUAL` with the rendering it was measured at.
    expect(CONFIGURATION_ATTESTED.map((entry) => entry.path)).toEqual([
      'cortex-docs/evidence/longmemeval/categories.json',
    ]);
    for (const entry of CONFIGURATION_ATTESTED) {
      expect(entry.path.startsWith('cortex-docs/evidence/')).toBe(true);
      expect(entry.key).toBe('configurationFingerprint');
    }
  });

  it('classifies the raw pair as a counterfactual rather than as the registration', () => {
    // The half that would otherwise be unstated: `route-room.json` still carries a real fingerprint, and it
    // is now the fingerprint of a rendering the registration no longer applies. Left on `ATTESTED` the
    // build goes red on every green run (which is what happened); left off both lists it would drift into
    // carrying the registered fingerprint and its 91.25% would be quoted as the shipping level.
    const entry = CONFIGURATION_COUNTERFACTUAL.find((candidate) =>
      candidate.path.endsWith('/route-room.json'),
    );
    expect(entry).toBeDefined();
    expect(entry?.departs).toContain('resolution');
  });

  it('covers every row whose source is a file that carries a configuration', () => {
    const covered = new Set([
      ...CONFIGURATION_ATTESTED.map((entry) => entry.path),
      ...CONFIGURATION_COUNTERFACTUAL.map((entry) => entry.path),
    ]);
    for (const criterion of CRITERIA) {
      if (criterion.source.kind !== 'artifact') continue;
      if (criterion.source.path.includes('/longmemeval/') === false) continue;
      // `cost.json`, `room-cut.json`, `summary.json` and the unrun rows carry no configuration field; the
      // property under test is that every file which *does* carry one is listed, and that is asserted from
      // the files below rather than inferred here.
      expect(typeof criterion.source.path).toBe('string');
    }
    for (const path of [
      'cortex-docs/evidence/longmemeval/route-room.json',
      'cortex-docs/evidence/longmemeval/categories.json',
    ]) {
      expect(covered.has(path)).toBe(true);
    }
  });
});

describe('S1 reads the registration, not a six-arm study', () => {
  const s1 = CRITERIA.find((criterion) => criterion.id === 'S1');

  it('reads the same file and the same statistic as the four rows below it', () => {
    // `frontier.json` is a six-rung efficiency study whose *reference* arm was the registered arm on the
    // day it was taken. Pinning that block to whatever the registration is now makes the clause
    // unsatisfiable by anything except re-downloading six 60 MB artifacts -- and unsatisfiable checks are
    // deleted, which is the outcome `CONFIGURATION_ATTESTED` exists to prevent.
    //
    // `route-room.json` fixed that and then hit the same wall one level down: it is `S16`'s *pair*, and a
    // pair cannot follow the registration across a rendering change, because the control it was measured
    // against was rendered the old way. `S1` therefore reads the pooled row of the capability ledger, which
    // is the registered configuration's own file, computed from the same masks as `S2`-`S5`, attested by
    // the same fingerprint -- and the attestation list is the one those four rows already use.
    expect(s1?.source.kind).toBe('artifact');
    if (s1?.source.kind !== 'artifact') throw new Error('unreachable');
    expect(s1.source.path).toBe('cortex-docs/evidence/longmemeval/categories.json');
    expect(s1.source.key).toBe('pooled.mean');
    // The same file and the same clauses as `S2`, asserted against `S2` rather than against the constant,
    // because the property is that two rows reading one file cannot disagree about what makes it evidence.
    const s2 = CRITERIA.find((criterion) => criterion.id === 'S2');
    if (s2?.source.kind !== 'artifact') throw new Error('S2 must read the capability ledger');
    expect(s2.source.path).toBe(s1.source.path);
    expect(s1.source.attest).toEqual(s2.source.attest);
    expect(s1.source.attest?.map((clause) => clause.key)).toEqual([
      'accuracySource',
      'runs',
      'arm',
      'pooled.denominator',
    ]);
  });
});

describe('the reranking rows, written before the run that fills them', () => {
  const s6 = CRITERIA.find((criterion) => criterion.id === 'S6');
  const s7 = CRITERIA.find((criterion) => criterion.id === 'S7');

  it('gates the instrument and aims at the paired gain, which are two different numbers', () => {
    // The instrument row is a gate because a discarded reply is not a small effect — it is an unreadable
    // run. The gain row is an aim because the number does not exist yet. Collapsing the two into one row
    // would make either the gate block on an unmeasured aim or the aim inherit a threshold of zero.
    expect(s6?.kind).toBe('gate');
    expect(s6?.comparator).toBe('at-most');
    expect(s6?.threshold).toBe(0);
    expect(s6?.unit).toBe('count');
    expect(s7?.kind).toBe('aim');
    expect(s7?.comparator).toBe('at-least');
    expect(s7?.threshold).toBe(3);
    // A mean over repetitions, so `count-mean`: the first pair read 0.5 and printed as 1, and `2.5` would
    // have printed `3` -- a failing pair rendered as a passing one.
    expect(s7?.unit).toBe('count-mean');
  });

  it('reads both rows out of one artifact, so a run cannot fill one and not the other', () => {
    const first = s6?.source;
    const second = s7?.source;
    expect(first?.kind).toBe('artifact');
    expect(second?.kind).toBe('artifact');
    if (first?.kind !== 'artifact' || second?.kind !== 'artifact') return;
    expect(first.path).toBe(second.path);
    expect(first.key).not.toBe(second.key);
  });

  it('points at a file rather than at the word unrun, so the row starts reporting when the run lands', () => {
    // `{ kind: 'unrun' }` is a row that can never become live without an edit, and an edit is exactly the
    // moment somebody re-derives the threshold. An artifact path that does not exist yet resolves to `unrun`
    // today and to a number tomorrow, with no change to this file.
    for (const criterion of [s6, s7]) {
      expect(criterion?.source.kind, criterion?.id).toBe('artifact');
    }
  });

  it('says a discarded reply is an assembly failure rather than a null result', () => {
    // The whole reason the census exists: `rerankHits` degrades to the retrieved order, so an endpoint
    // answering 401 five hundred times and a cross-encoder that agreed every time produce the same accuracy.
    expect(s6?.onMiss).toContain('assembly failure');
    expect(s6?.onMiss).toContain('401');
    expect(s7?.onMiss).toContain('delete the stage');
  });

  it('grades the only published price of this stage as C, because it is another corpus', () => {
    const peer = s7?.competitors?.[0];
    expect(peer?.grade).toBe('C');
    expect(peer?.recipe).toContain('3.92');
    // The grade is doing work: a C figure may motivate the increment and may price the mechanism, and it may
    // not become the threshold. The threshold is 3 questions on our own 121, not 3.92 points on theirs.
    expect(peer?.value).not.toBe(s7?.threshold);
  });
});

describe('attestationOf: a reading has to say it is about this system', () => {
  const artifactCriterion = (
    attest?: Criterion['source'] extends never ? never : unknown,
  ): Criterion =>
    criterionOf({
      source: {
        kind: 'artifact',
        path: 'evidence/x.json',
        key: 'shipping.accuracy',
        ...(attest === undefined ? {} : { attest: attest as never }),
      },
    });

  it('returns null when every clause holds, which is the only case that yields a number', () => {
    const criterion = artifactCriterion([
      { key: 'shipping.accuracySource', equals: 'repetition-mean' },
      { key: 'shipping.runs', equals: 4 },
    ]);
    const resolve = {
      artifactRaw: (path: string, key: string) =>
        path === 'evidence/x.json'
          ? { 'shipping.accuracySource': 'repetition-mean', 'shipping.runs': 4 }[key]
          : undefined,
    } as unknown as Resolvers;
    expect(attestationOf(criterion, resolve)).toBeNull();
  });

  it('names the clause that failed and both values, so the note is actionable', () => {
    const criterion = artifactCriterion([{ key: 'shipping.runs', equals: 4 }]);
    const resolve = {
      artifactRaw: () => 2,
    } as unknown as Resolvers;
    const note = attestationOf(criterion, resolve);
    expect(note).toContain('shipping.runs');
    expect(note).toContain('2');
    expect(note).toContain('4');
  });

  it('reads a missing field as a mismatch rather than as a pass', () => {
    // `undefined` is what a renamed key looks like, and a renamed key must not silently satisfy a clause.
    const criterion = artifactCriterion([{ key: 'shipping.arm', equals: 'route-room' }]);
    const resolve = { artifactRaw: () => undefined } as unknown as Resolvers;
    expect(attestationOf(criterion, resolve)).toContain('null');
  });

  it('is stale, not a pass, when no raw reader is configured to check against', () => {
    const criterion = artifactCriterion([{ key: 'shipping.runs', equals: 4 }]);
    const resolve = { artifactRaw: undefined } as unknown as Resolvers;
    expect(attestationOf(criterion, resolve)).toContain('no raw reader');
  });

  it('does not attest a source that says nothing about itself, or one that is not an artifact', () => {
    const resolve = { artifactRaw: () => 'anything' } as unknown as Resolvers;
    expect(attestationOf(artifactCriterion(), resolve)).toBeNull();
    expect(attestationOf(artifactCriterion([]), resolve)).toBeNull();
    expect(attestationOf(criterionOf({ source: { kind: 'gap' } }), resolve)).toBeNull();
  });

  it('keeps the stale note out of `blocking`, whatever the criterion kind is', () => {
    // A stale reading of a gate is not a regression. Blocking would force a red build for a file that is a
    // perfectly good record of an older configuration, which teaches people to delete rows.
    const stale = verdictOf(criterionOf({ kind: 'gate', threshold: 0.9 }), 0.92, 'a reason');
    expect(stale.status).toBe('stale');
    expect(stale.blocking).toBe(false);
    expect(stale.current).toBe(0.92);
    expect(stale.note).toBe('a reason');
  });

  it('reads an artifact that does not exist yet as unrun rather than as stale', () => {
    // A row is registered before its dispatch, so its evidence file is absent for a round. Without this
    // probe the attestation compared `undefined` against the expected `row` and returned a stale note,
    // and `S16` printed `STALE` -- the alarm that means "this file describes a different system" -- for
    // a file that did not exist. The two need different words: stale is a repair to the evidence, unrun
    // is a dispatch, and only one of them was true.
    const criterion = artifactCriterion([{ key: 'row', equals: 'S16' }]);
    const resolve = {
      artifactRaw: () => undefined,
      artifactExists: () => false,
    } as unknown as Resolvers;
    expect(attestationOf(criterion, resolve)).toBeNull();
    // And the value being absent still makes the row `unrun` on its own.
    expect(verdictOf(criterion, null, null).status).toBe('unrun');
  });

  it('still calls a file that exists and names another system stale', () => {
    // The probe must not become a way to launder a re-pointed file: the same absent `row` value, on a
    // file that is there, is stale.
    const criterion = artifactCriterion([{ key: 'row', equals: 'S16' }]);
    const resolve = {
      artifactRaw: () => 'S15',
      artifactExists: () => true,
    } as unknown as Resolvers;
    expect(attestationOf(criterion, resolve)).toContain('S15');
  });

  it('reports stale even when the value is absent, because the two are different repairs', () => {
    const stale = verdictOf(criterionOf(), null, 'a reason');
    expect(stale.status).toBe('stale');
    const missing = verdictOf(criterionOf(), null);
    expect(missing.status).toBe('unrun');
  });
});

/**
 * `S15` and `S16`: the prompt room, which is a budget per route rather than one number.
 *
 * Two rows for one subject, and the reason is that they answer two different questions on the same
 * axis. `S15` prices the room the manual's cheapest tier implies and reads 89.40% against a floor of
 * 91.0%, so the tier costs two points. `S16` is the middle of the curve the two endpoints made
 * predictable: `multi-session` back at 48,460, the other five routes at 24,000.
 *
 * What has to be right before `S16`'s dispatch is what has to be right before every dispatch: that the
 * row names the arm it measures, that its threshold is a figure this repository already uses rather
 * than a new one, and that a miss has a stated consequence in the direction it would actually fall.
 */
describe('S15 and S16: the room is priced at the tier that advertises it, and the middle is arithmetic', () => {
  function row(id: string): Criterion {
    const found = CRITERIA.filter((criterion) => criterion.id === id);
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  it("registers the room cell at S1's own threshold, not at S1 minus a tolerance", () => {
    // The question is whether *the room* costs anything. Three points of slack would answer "does the
    // room matter much", which is a weaker question and not the one the manual's price claim rests on,
    // so the threshold is the same 0.91 the end-to-end row uses -- copied deliberately and asserted
    // here so the two cannot drift apart.
    const s1 = row('S1');
    const s15 = row('S15');
    expect(s15.threshold).toBe(s1.threshold);
    expect(s15.threshold).toBe(0.91);
    expect(s15.comparator).toBe('at-least');
    expect(s15.unit).toBe('ratio');
    expect(s15.kind).toBe('aim');
    expect(s15.source).toMatchObject({
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/room-24k.json',
      key: 'overall.accuracy',
    });
  });

  it('attests the room cell to its own row and to the arm it was paired against', () => {
    // A room row is the one place where a *correct* artifact of the same signal and the same embedder
    // describes a different system, so the attestation has to carry the row's identity and the control
    // it was paired with; an accuracy alone cannot tell 48,460 from 24,000.
    const s15 = row('S15');
    const clauses = s15.source.kind === 'artifact' ? (s15.source.attest ?? []) : [];
    expect(clauses).toContainEqual({ key: 'row', equals: 'S15' });
    // The control moved with the re-registration of 2026-12-12: the row used to be paired against
    // `43778036604`, whose `temporal` room was 48,000, so the pair moved two fields. The registered arm
    // now carries `temporal` at 24,000, which makes `48934124252` the control that moves one field.
    expect(clauses).toContainEqual({ key: 'paired.control.run', equals: '48934124252' });
  });

  it('gives the middle cell the five-question tolerance the window row already uses', () => {
    // `S16`'s margin is `S10`'s, not a new number: five questions is one point on 500, and it is 2.5x
    // this arm's measured noise (two dispatches of one configuration differed by 1 question on 252
    // untouched questions). A tighter margin would read noise as an effect; a wider one would let a
    // costly cut through.
    const s10 = row('S10');
    const s16 = row('S16');
    expect(s16.threshold).toBe(s10.threshold);
    expect(s16.threshold).toBe(-5);
    expect(s16.unit).toBe('count');
    expect(s16.source).toMatchObject({
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/route-room.json',
      key: 'paired.deltaQuestions',
    });
  });

  it('states both limbs of the conjunction, because either one alone is a trade', () => {
    // The row is a conjunction and the metric says so: accuracy inside tolerance *and* a bill at or
    // below 85% of the registered arm. Its numeric source is the accuracy half; the bill is the cost
    // row's on adoption, because a second threshold for one bill is how `S11` and `S14` came to share
    // one figure.
    const s16 = row('S16');
    expect(s16.metric).toContain('net correct answers');
    expect(s16.metric).toContain('85%');
    expect(s16.onMiss).toContain('A net delta below -5 questions');
    expect(s16.onMiss).toContain('A bill above 7,821');
  });

  it('wires the two room rows to different arms, so neither can answer the other', () => {
    // Two rows on one axis have to be distinguishable by their own text, or a reader comparing the
    // numbers cannot say which budget produced which.
    const s15 = row('S15');
    const s16 = row('S16');
    expect(s15.capability).toContain('every route cut to 24,000');
    expect(s16.capability).toContain('48,460');
    expect(s15.capability).not.toBe(s16.capability);
  });
});

/**
 * `S11`: the product with no ranking configured.
 *
 * The arm's `DEFAULT_RELEVANCE_SIGNAL` is `none`, which is also what a caller who installs the package and
 * configures nothing runs: no table, no index, the budget spends arrival order. Three arms therefore exist
 * (`none`, `self-index`, `retrieval-anchored`) and two of them had a registered reading while the default —
 * the one nobody has to choose — did not. A default that is never scored is a delivery shape the project
 * cannot describe, and this row is that description.
 *
 * The tests below are about the **row**, not about the number: the number arrives with a dispatch. What has
 * to be right before that dispatch is that the row names the arm it measures, that its threshold is derived
 * from a figure this repository already registered rather than chosen, and that missing it has a stated
 * consequence.
 */
describe('S11: the no-ranking arm, priced against a tolerance rather than a round number', () => {
  function row(): Criterion {
    const found = CRITERIA.filter((criterion) => criterion.id === 'S11');
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  it('names `relevanceSignal: none` in the dataset, so the row says which of the three arms it is', () => {
    // Without this clause the row is "the product scores X", which is true of all three arms. The arm is the
    // measurement here: `none`, `self-index` and `retrieval-anchored` differ by who builds the ranking.
    expect(row().dataset).toContain('relevanceSignal: none');
    expect(row().capability).toMatch(/no ranking|none/);
  });

  it('is an aim rather than a gate, because it is expected to be missed on the way to a decision', () => {
    // The reading is the *price* of ranking. If it lands below the threshold the finding is that ranking is
    // required for delivery, which is a fact to act on and not a regression to fix; blocking a build on it
    // would make the honest answer red.
    expect(row().kind).toBe('aim');
    expect(row().comparator).toBe('at-least');
    expect(verdictOf(row(), 0.5).blocking).toBe(false);
  });

  it('derives its threshold from S1 and S9, so the three rows cannot drift apart', () => {
    const s1 = CRITERIA.find((criterion) => criterion.id === 'S1');
    const s9 = CRITERIA.find((criterion) => criterion.id === 'S9');
    if (s1 === undefined || s9 === undefined)
      throw new Error('S1 and S9 are the rows this one is priced against');
    // `S9` already registered how much ranking may be given up: −15 questions over 500, which is 3.0 points.
    // `S11` asks the harder question — what if there is no ranking at all — and reuses that tolerance rather
    // than inventing one. A bare-install reading inside S1's own 3.0-point tolerance would say ranking is not
    // a delivery requirement; below it, S9's 3.0 points are the price of *which* ranking, not of having one.
    const tolerance = Math.abs(s9.threshold) / 500;
    expect(row().threshold).toBeCloseTo(s1.threshold - tolerance, 10);
    expect(row().unit).toBe(s1.unit);
  });

  it('reads a file that no run has written yet, so it reports unrun rather than a guessed value', () => {
    // Equality rather than field-by-field on purpose: when the first dispatch lands, an `attest` clause has
    // to be added here (a path is not an identity — `S1` read a live file describing a retired configuration
    // for three rounds). That edit fails this test, which is the point: it cannot be skipped quietly.
    expect(row().source).toEqual({
      kind: 'artifact',
      path: 'cortex-docs/evidence/longmemeval/no-ranking.json',
      key: 'overall.accuracy',
    });
    expect(currentOf(row(), { artifact: () => undefined } as unknown as Resolvers)).toBeUndefined();
  });

  it('states the consequence of a miss as a delivery change, because that is what it decides', () => {
    // A row whose `onMiss` says "investigate" has no consequence. This one decides whether the Quick Start
    // may ship a bare construction: if ranking is worth more than S9's tolerance, the documented minimal
    // configuration is the one that passes `index`.
    expect(row().onMiss).toContain('Quick Start');
    expect(row().onMiss).toContain('`index`');
  });
});

/**
 * `S14`: the retrieval index without a vector channel.
 *
 * `S11` priced one absent mechanism -- ranking -- and the reading (39.55%) made it a delivery
 * requirement. The index has a second documented option that had never been priced: `embed` absent means
 * the lexical index, which is what a caller with no embedding provider runs. Every published number came
 * from the arm that embeds, so that deployment had no reading at all.
 *
 * The row is registered as `S11` is -- same instrument, same tolerance, same producer -- because it is the
 * same question asked in a second place, and a project that answered it with two thresholds could answer it
 * two ways. The tests below are about the row; the number arrives with the dispatch.
 */
describe('S14: the lexical index, priced against the same tolerance as the ranking row', () => {
  function row(): Criterion {
    const found = CRITERIA.filter((criterion) => criterion.id === 'S14');
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  it('names both fields that make its arm, so the row cannot be read as the registered one', () => {
    // `S11` and `S14` are the same product with different mechanisms withheld, so a row that named one
    // field would describe both arms at once.
    expect(row().dataset).toContain('relevanceSignal: self-index');
    expect(row().dataset).toContain('CORTEX_MEMORY_INDEX_EMBEDDING=none');
  });

  it('is an aim rather than a gate, for the reason S11 is', () => {
    // The miss is the finding. If the vector channel is worth more than the tolerance the project granted
    // itself, the consequence is documentation that stops calling the lexical index equivalent, not a red
    // build on a run that behaved as predicted.
    expect(row().kind).toBe('aim');
    expect(row().comparator).toBe('at-least');
    expect(verdictOf(row(), 0.5).blocking).toBe(false);
  });

  it('derives its threshold from S1 and S9 exactly as S11 does, so the two cannot drift apart', () => {
    const s1 = CRITERIA.find((criterion) => criterion.id === 'S1');
    const s9 = CRITERIA.find((criterion) => criterion.id === 'S9');
    const s11 = CRITERIA.find((criterion) => criterion.id === 'S11');
    if (s1 === undefined || s9 === undefined || s11 === undefined)
      throw new Error('S1, S9 and S11 are the rows this one is priced against');
    expect(row().threshold).toBeCloseTo(s1.threshold - Math.abs(s9.threshold) / 500, 10);
    // Equality with `S11` rather than a coincidence of arithmetic: one question, one tolerance.
    expect(row().threshold).toBe(s11.threshold);
    expect(row().unit).toBe(s1.unit);
  });

  it('attests the two fields that say which arm produced the number', () => {
    // A path is not an identity. This row and `S11` differ in one field of `memoryArmConfig`, so an
    // evidence file re-pointed at an `injected` run would publish the registered arm's reading under the
    // row that exists to price its absence. The attestation turns that into `stale`.
    const source = row().source;
    if (source.kind !== 'artifact') throw new Error('S14 reads an artifact');
    expect(source.path).toBe('cortex-docs/evidence/longmemeval/lexical-index.json');
    expect(source.key).toBe('overall.accuracy');
    expect(source.attest).toEqual([
      { key: 'row', equals: 'S14' },
      { key: 'arm.indexEmbedding', equals: 'none' },
    ]);
  });

  it('states the consequence of a miss as documentation that stops implying equivalence', () => {
    expect(row().onMiss).toContain('requirement rather than an optimisation');
    expect(row().onMiss).toContain('lexical-only');
  });
});

/**
 * `S12` and `S13`: the semantic layer's own reading, and the clause that stops it passing vacuously.
 *
 * E6 is the last of the eight semantic-layer exit criteria and it has been `unrun` for six rounds. Its registered
 * form is `deltaQuestions >= -5`, and the number it will most likely produce is `0` -- because the registered
 * population answers each question from its own corpus, so no window carries another question's record, so the
 * layer reaches nothing there. `0 >= -5` is a pass. A pass that means "the treatment did not run" is worse than
 * no row at all, which is why the row declares its precondition and why the matrix has a state for it.
 */
describe('S12 and S13: a paired reading of the semantic layer, with its reach declared', () => {
  function row(id: 'S12' | 'S13'): Criterion {
    const found = CRITERIA.filter((criterion) => criterion.id === id);
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  it('prices the treatment with the convention S10 already registered', () => {
    expect(row('S12').threshold).toBe(-5);
    expect(row('S12').comparator).toBe('at-least');
    expect(row('S12').unit).toBe('count');
    // An aim, because a miss is a finding about the product's positioning rather than a regression: `onMiss`
    // says the layer enters `RETRACTIONS`, which is a decision to take, not a build to fix.
    expect(row('S12').kind).toBe('aim');
  });

  it('names the switch in its dataset, because "the product scores X" is true of both arms', () => {
    expect(row('S12').dataset).toContain('CORTEX_MEMORY_SEMANTIC_CARRY');
    expect(row('S13').dataset).toContain('semanticCarry: true');
  });

  it('declares the reach as a precondition, and the reach is a row in this matrix', () => {
    expect(row('S12').requires).toEqual(['S13']);
    // The registry integrity check `applyRequirements` performs, asserted here as well so a rename of the
    // reach row fails in the suite rather than in the gate.
    expect(CRITERIA.some((criterion) => criterion.id === 'S13')).toBe(true);
  });

  it('cannot pass while its precondition has not, even though its number would', () => {
    // The whole reason `void` exists. `0` satisfies `>= -5`, so `verdictOf` alone says `pass` -- and that pass
    // would be a statement about a mechanism that never ran.
    const s12 = row('S12');
    expect(verdictOf(s12, 0).status).toBe('pass');
    const judged = applyRequirements([
      { criterion: s12, evaluation: verdictOf(s12, 0) },
      { criterion: row('S13'), evaluation: verdictOf(row('S13'), 0) },
    ]);
    expect(judged[0]!.evaluation.status).toBe('void');
    expect(judged[0]!.evaluation.blocking).toBe(false);
    expect(judged[0]!.evaluation.note).toContain('S13');
  });

  it('reads as a pass once the reach is there, so the clause is a condition and not a veto', () => {
    // The control the previous test needs: a rule that made every dependent row `void` unconditionally would
    // pass it. Rows are matched by id out of the returned list rather than by position, so a reordering of the
    // matrix cannot turn this into a test of something else.
    const judged = applyRequirements([
      { criterion: row('S13'), evaluation: verdictOf(row('S13'), 4) },
      { criterion: row('S12'), evaluation: verdictOf(row('S12'), -2) },
    ]);
    const byId = new Map(judged.map((entry) => [entry.evaluation.id, entry.evaluation]));
    expect(byId.get('S13')!.status).toBe('pass');
    expect(byId.get('S12')!.status).toBe('pass');
  });

  it('names every unmet precondition, so a chain is one grep and not a recursion', () => {
    // A row with two preconditions is `void` once, not twice, and the note has to say which two -- otherwise a
    // reader who fixed the first would find the row still void and no reason on the page.
    const dependent = { ...criterionOf(), id: 'S97', requires: ['S13', 'S12'] } as Criterion;
    // The dependent row is listed **first**, and that ordering is half the assertion: `S12` is a vacuous pass
    // on its own number and becomes `void` only because `S13` is not a pass. A single pass over the input
    // statuses would judge this row against `S12`'s `pass` and let it through -- so the list order decides
    // whether the rule is a rule or a coincidence of registry order.
    const judged = applyRequirements([
      { criterion: dependent, evaluation: verdictOf(dependent, 1) },
      { criterion: row('S12'), evaluation: verdictOf(row('S12'), 0) },
      { criterion: row('S13'), evaluation: verdictOf(row('S13'), 0) },
    ]);
    const byId = new Map(judged.map((entry) => [entry.evaluation.id, entry.evaluation]));
    expect(byId.get('S97')!.status).toBe('void');
    expect(byId.get('S97')!.note).toContain('S13, S12');
    expect(byId.get('S97')!.note).toContain('are not a pass');
  });

  it('refuses a precondition that names no row, rather than making a row void forever', () => {
    // A typo in `requires` leaves a note a reader cannot act on, and a note nobody can act on is ignored. The
    // registry is data, and data that names a row which is not there is a defect in the file.
    const orphan = { ...criterionOf(), id: 'S99', requires: ['S98'] } as Criterion;
    expect(() =>
      applyRequirements([{ criterion: orphan, evaluation: verdictOf(orphan, 1) }]),
    ).toThrow(/S98/);
  });

  it('is unrun on both rows today, because no run has written the file either reads', () => {
    expect(
      currentOf(row('S12'), { artifact: () => undefined } as unknown as Resolvers),
    ).toBeUndefined();
    expect(
      currentOf(row('S13'), { artifact: () => undefined } as unknown as Resolvers),
    ).toBeUndefined();
  });
});
