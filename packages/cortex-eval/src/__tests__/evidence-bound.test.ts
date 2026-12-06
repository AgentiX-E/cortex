/**
 * The evidence a record carries must be a bounded measurement, and a reduction
 * must never read as an absence.
 *
 * ## What went wrong, and why these tests exist
 *
 * Run `38003036421` completed all four runs of all five hundred questions and
 * then died writing the JSON:
 *
 *     RangeError: Invalid string length
 *         at JSON.stringify
 *
 * A complete measurement was destroyed by a serialization limit, and the run's
 * artifact could not distinguish "measured and could not be written" from
 * "never measured". The cause is that the memory arm carries the evidence
 * unbounded, and it carries it twice -- once in
 * `ablation.featureRetrievedContexts`, once as `questions[].turns[].text`.
 *
 * These tests pin the repair, not the incident: `evidenceTurns` and
 * `evidenceChars` are always present and never reduced, `turns` may be reduced
 * only with a marker that is distinguishable from genuine absence, and the
 * three states must not render identically.
 *
 * Zero mocks: every case builds real records from real evidence strings.
 */

import { describe, expect, it } from 'vitest';
import {
  boundRetrievedContexts,
  buildQuestionRecords,
  evidenceReductionOf,
  REDUCED_TURNS_MARKER,
  type QuestionRecordInput,
} from '../question-record.js';

/**
 * The size the joined form would have had.
 *
 * `evidenceChars` measures characters of evidence, and that number is the same on
 * either unit -- the units plus the separators between them. Computed here once so a
 * fixture that changes `retrieved` cannot leave `admitted` describing a different
 * context from the one the record carries.
 */
function joinedLength(units: readonly string[]): number {
  return units.reduce((total, unit) => total + unit.length, 0) + Math.max(0, units.length - 1);
}

/**
 * An input with sane defaults, so each test states only what it is about.
 *
 * The offer is derived from the retrieved context rather than fixed, because in a
 * fixture nothing sits between admission and the record -- a test that overrides
 * `retrieved` is describing a different question, not a budget cut. An explicit
 * `admittedTurns` in `overrides` still wins, which is how the tests about a budget
 * say so.
 */
function input(overrides: Partial<QuestionRecordInput> = {}): QuestionRecordInput {
  const retrieved = overrides.retrieved ?? ['first turn', 'second turn'];
  return {
    questionId: 'q1',
    question: 'what did the user say?',
    capability: 'IE',
    groundTruth: 'a fact',
    answer: 'a fact',
    correct: true,
    grounded: false,
    retrieved,
    admitted: {
      turns: retrieved.filter((unit) => unit.trim().length > 0).length,
      chars: joinedLength(retrieved),
    },
    // `null` for all three, because this fixture is a system that reports none. They are required on the
    // input type so that a producer cannot leave one out by accident; a test that is about one states it.
    route: null,
    roleCensus: null,
    turnWindowCensus: null,
    searchCensus: null,
    // No dataset annotation in this fixture, so coverage is unmeasurable rather
    // than measured as zero -- the absent state `goldOverlapOf` returns for `[]`.
    goldOverlap: null,
    // No ranking is consulted by this fixture, so the room's composition is
    // unmeasurable for the same reason and in the same way.
    windowComposition: null,
    ...overrides,
  };
}

describe('evidenceTurns and evidenceChars are unconditional', () => {
  it('reports the turn count and size for a record carried in full', () => {
    const [record] = buildQuestionRecords([input()]);

    expect(record!.evidenceTurns).toBe(2);
    // 'first turn' + '\n' + 'second turn'
    expect(record!.evidenceChars).toBe('first turn\nsecond turn'.length);
  });

  it('reports zero turns and zero chars when the reader was shown nothing', () => {
    const [record] = buildQuestionRecords([input({ retrieved: [] })]);

    expect(record!.turns).toEqual([]);
    expect(record!.evidenceTurns).toBe(0);
    expect(record!.evidenceChars).toBe(0);
  });

  it('counts units rather than blank ones, matching what turns carries', () => {
    // `toTurns` drops blanks, so a count that included them would disagree with the
    // array beside it. The empty strings here are what a capture reports for the blank
    // lines of a rendered context, which is how this state arises in practice.
    const [record] = buildQuestionRecords([input({ retrieved: ['a', '', '', 'b'] })]);

    expect(record!.turns).toHaveLength(2);
    expect(record!.evidenceTurns).toBe(2);
    expect(record!.evidenceChars).toBe('a\n\n\nb'.length);
  });

  it('never reduces evidenceTurns, even when turns is truncated', () => {
    const retrieved = Array.from({ length: 50 }, (_, i) => `turn ${i}`);
    const [record] = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 3,
    });

    expect(record!.evidenceTurns).toBe(50);
    expect(record!.turns.length).toBeLessThan(50);
  });

  it('never reduces evidenceChars, even when turns is truncated', () => {
    const retrieved = Array.from({ length: 50 }, (_, i) => `turn ${i}`);
    const [record] = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 3,
    });

    expect(record!.evidenceChars).toBe(joinedLength(retrieved));
  });
});

describe('a reduction is marked and cannot read as absence', () => {
  it('appends a marker naming how many turns were dropped', () => {
    const retrieved = Array.from({ length: 10 }, (_, i) => `turn ${i}`);
    const [record] = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 2,
    });

    expect(record!.turns).toHaveLength(3);
    expect(record!.turns[2]!.text).toContain(REDUCED_TURNS_MARKER);
    // The marker states the true count, so a reader can tell how much is missing.
    expect(record!.turns[2]!.text).toContain('10');
    expect(record!.turns[2]!.text).toContain('8');
  });

  it('does not mark a record that fits inside the bound', () => {
    const retrieved = ['a', 'b', 'c'];
    const [record] = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 3,
    });

    expect(record!.turns).toHaveLength(3);
    expect(record!.turns.some((t) => t.text.includes(REDUCED_TURNS_MARKER))).toBe(false);
  });

  it('does not mark a record whose reader was shown nothing', () => {
    const [record] = buildQuestionRecords([input({ retrieved: [] })], undefined, undefined, {
      maxTurnsPerRecord: 3,
    });

    expect(record!.turns).toEqual([]);
  });

  it('does not mark a record when no bound is given', () => {
    const retrieved = Array.from({ length: 100 }, (_, i) => `turn ${i}`);
    const [record] = buildQuestionRecords([input({ retrieved })]);

    expect(record!.turns).toHaveLength(100);
    expect(record!.turns.some((t) => t.text.includes(REDUCED_TURNS_MARKER))).toBe(false);
  });
});

describe('the three states are distinguishable', () => {
  const retrieved = Array.from({ length: 10 }, (_, i) => `turn ${i}`);

  it('separates "shown nothing" from "shown and reduced"', () => {
    const [nothing] = buildQuestionRecords([input({ retrieved: [] })]);
    const [reduced] = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 2,
    });

    expect(nothing!.evidenceTurns).toBe(0);
    expect(reduced!.evidenceTurns).toBe(10);
    expect(reduced!.turns.length).toBeGreaterThan(nothing!.turns.length);
  });

  it('separates "carried in full" from "shown and reduced"', () => {
    const [full] = buildQuestionRecords([
      input({ retrieved: Array.from({ length: 3 }, (_, i) => `turn ${i}`) }),
    ]);
    const [reduced] = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 2,
    });

    // `turns.length === evidenceTurns` exactly when nothing was dropped.
    expect(full!.turns.length).toBe(full!.evidenceTurns);
    expect(reduced!.turns.length).not.toBe(reduced!.evidenceTurns);
  });

  it('separates "shown nothing" from "carried in full"', () => {
    const [nothing] = buildQuestionRecords([input({ retrieved: [] })]);
    const [full] = buildQuestionRecords([input({ retrieved: ['a'] })]);

    expect(nothing!.evidenceTurns).toBe(0);
    expect(full!.evidenceTurns).toBe(1);
    expect(nothing!.turns).toEqual([]);
    expect(full!.turns).toHaveLength(1);
  });
});

describe('a context line that looks like a marker is not read as one', () => {
  it('reports no reduction when the last turn only resembles a marker', () => {
    // A caller's own text can begin with `[evidence reduced:`. If that were taken for
    // the bound's own disclosure, a record nobody reduced would report a reduction
    // with counts the text happened to contain -- and the manifest would be a fact
    // about the dataset rather than about the bound. The parse is anchored on the
    // numbers, so a lookalike with no readable counts is not a marker.
    const retrieved = ['a', '[evidence reduced: many of them turns not carried]'];
    const records = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 9,
    });

    expect(records[0]!.turns.at(-1)!.text).toContain(REDUCED_TURNS_MARKER);
    expect(evidenceReductionOf(records)).toBeNull();
  });
});

describe('a record with no offer contributes nothing measurable to the manifest', () => {
  it('sums the offer over the records that can report it, and reports the bound separately', () => {
    // The absent arm: a system with no `lastAdmittedEvidence`. `charsMeasured` cannot
    // include an offer nobody reported, and the bound's effect does not depend on it --
    // `droppedTurns` comes from the markers. Both statements are asserted, because a
    // sum that quietly treated absent as zero would look identical here and wrong on a
    // mixed set.
    const retrieved = Array.from({ length: 10 }, (_, i) => `turn ${i}`);
    const records = buildQuestionRecords(
      [input({ retrieved, admitted: null })],
      undefined,
      undefined,
      {
        maxTurnsPerRecord: 2,
      },
    );

    const reduction = evidenceReductionOf(records)!;
    expect(reduction).not.toBeNull();
    expect(reduction.charsMeasured).toBe(0);
    expect(reduction.droppedTurns).toBe(8);
    expect(reduction.turnsCarried).toBe(2);
    expect(reduction.turnsMeasured).toBe(10);
  });
});

describe('evidenceReductionOf reports what the bound did', () => {
  it('is null when no record was reduced', () => {
    const records = buildQuestionRecords([input(), input({ questionId: 'q2' })]);

    expect(evidenceReductionOf(records)).toBeNull();
  });

  it('is null for an empty record list', () => {
    expect(evidenceReductionOf([])).toBeNull();
  });

  it('names the reduced records and the totals', () => {
    const retrieved = Array.from({ length: 10 }, (_, i) => `turn ${i}`);
    const records = buildQuestionRecords(
      [input({ retrieved }), input({ questionId: 'q2', retrieved: ['a'] })],
      undefined,
      undefined,
      { maxTurnsPerRecord: 2 },
    );

    const reduction = evidenceReductionOf(records);

    expect(reduction).not.toBeNull();
    expect(reduction!.reducedQuestionIds).toEqual(['q1']);
    // Real turns only: two for q1 and one for q2. The marker discloses the reduction
    // and is not evidence, so counting it here would report the bound as having
    // carried one more turn than it did.
    expect(reduction!.turnsCarried).toBe(3);
    expect(reduction!.turnsMeasured).toBe(11);
    expect(reduction!.droppedTurns).toBe(8);
    expect(reduction!.maxTurnsPerRecord).toBe(2);
  });

  it('posts a marker count consistent with the manifest, without the reader subtracting', () => {
    // The invariant is carried + dropped === measured, and `droppedTurns` states the
    // middle term directly. It used to be recoverable only as
    // `turnsMeasured - turnsCarried + 1`, where the `+ 1` corrected for the marker
    // being counted as a turn -- an arithmetic a reader had to reproduce, and one that
    // stopped being true the moment `turnsCarried` excluded the marker.
    const retrieved = Array.from({ length: 10 }, (_, i) => `turn ${i}`);
    const records = buildQuestionRecords([input({ retrieved })], undefined, undefined, {
      maxTurnsPerRecord: 2,
    });
    const reduction = evidenceReductionOf(records)!;

    expect(reduction.turnsCarried + reduction.droppedTurns).toBe(reduction.turnsMeasured);
    expect(records[0]!.turns.at(-1)!.text).toContain(String(reduction.droppedTurns));
  });
});

describe('the bound is a record-level bound, applied per record', () => {
  it('applies the bound independently to each record', () => {
    const long = Array.from({ length: 10 }, (_, i) => `turn ${i}`);
    const records = buildQuestionRecords(
      [
        input({ retrieved: long }),
        input({ questionId: 'q2', retrieved: ['short'] }),
        input({ questionId: 'q3', retrieved: long }),
      ],
      undefined,
      undefined,
      { maxTurnsPerRecord: 2 },
    );

    expect(records[0]!.turns).toHaveLength(3);
    expect(records[1]!.turns).toHaveLength(1);
    expect(records[2]!.turns).toHaveLength(3);
  });

  it('rejects a bound below one, which would carry no turn at all', () => {
    expect(() =>
      buildQuestionRecords([input()], undefined, undefined, { maxTurnsPerRecord: 0 }),
    ).toThrow(/maxTurnsPerRecord/);
  });
});

describe('boundRetrievedContexts keeps the second evidence copy in step', () => {
  /**
   * ## Why the evidence has to be bound twice
   *
   * The arm persists the same evidence in two places: `questions[].turns[].text`
   * and `ablation.featureRetrievedContexts`. §69 registered a bound for the first
   * and left the second alone, and run `38044858147` measured the consequence --
   * a **258 MB** artifact whose records were down to seventeen turns each while
   * 256 MB of it was the untruncated second copy. The artifact survived only
   * because 253 MB happens to sit below V8's 537 MB string limit; a larger
   * dataset puts it back over.
   *
   * A reduction that reaches one copy and not the other is therefore not a
   * cosmetic defect: it is a bound that does not bound, and the two copies
   * disagree about what the reader was shown.
   */
  it('returns the input array itself when no bound is given', () => {
    // Identity, not equality: unbounded is the pre-existing behaviour, and a
    // caller that passes no bound must get exactly its own data back rather
    // than a copy that merely compares equal.
    const contexts = [['a', 'b'], null, ['c']];
    expect(boundRetrievedContexts(contexts, undefined)).toBe(contexts);
  });

  it('bounds each context into exactly the turns the matching record carries', () => {
    // The invariant, stated as an equality between the two copies rather than as
    // a size assertion: whatever the reader is shown per the record must be what
    // the ablation vector says they were shown. Sizes would pass for a bound that
    // truncated the two copies differently.
    const contexts = [['t0', 't1', 't2', 't3', 't4'], ['x0', 'x1'], ['only']];
    const bound = { maxTurnsPerRecord: 2 };
    const bounded = boundRetrievedContexts(contexts, bound);
    const records = buildQuestionRecords(
      contexts.map((retrieved, i) => input({ questionId: `q${i}`, retrieved })),
      undefined,
      undefined,
      bound,
    );

    for (let i = 0; i < contexts.length; i++) {
      expect(bounded[i]).toEqual(records[i]!.turns.map((turn) => turn.text));
    }
  });

  it('preserves null as null, which is not the same fact as empty', () => {
    // `null` is "no reader was consulted"; `[]` is "a reader was consulted and shown
    // nothing". The records keep the distinction (`retrievedContexts[i] ?? []`
    // collapses it only at the point of record construction, where the shape forces
    // it), so collapsing it in the persisted vector would erase it in the one place it
    // is still expressible.
    const bounded = boundRetrievedContexts([null, []], { maxTurnsPerRecord: 2 });
    expect(bounded[0]).toBeNull();
    expect(bounded[1]).toEqual([]);
  });

  it('carries the marker so a bounded copy cannot read as a short one', () => {
    // The same disclosure the record's `turns` carries, for the same reason: a
    // reader holding only this vector must be able to tell "shown three turns"
    // from "shown one of three".
    const bounded = boundRetrievedContexts([['t0', 't1', 't2']], { maxTurnsPerRecord: 1 });
    expect(bounded[0]).toHaveLength(2);
    // The marker is the LAST unit, so a reader who reads in order meets the disclosure
    // after the evidence it qualifies rather than before it.
    expect(bounded[0]![1]).toContain(REDUCED_TURNS_MARKER);
    expect(bounded[0]![1]).toContain('2 of 3 turns not carried');
  });

  it('drops blank units exactly as the record builder does', () => {
    // `toTurns` drops blanks before counting, so a bound applied to a different
    // numbering of the same units would keep a different prefix. Both copies go
    // through the one function that owns the rule.
    const bounded = boundRetrievedContexts([['a', '', 'b', '', 'c']], { maxTurnsPerRecord: 1 });
    expect(bounded[0]).toEqual(['a', `${REDUCED_TURNS_MARKER} 2 of 3 turns not carried]`]);
  });

  it('rejects a bound below one for the same reason the builder does', () => {
    expect(() => boundRetrievedContexts([['a']], { maxTurnsPerRecord: 0 })).toThrow(
      /maxTurnsPerRecord/,
    );
  });
});

describe('a bound must not drop what it does not reduce', () => {
  it('carries the route and the census through a truncated record', () => {
    // The reduction rebuilds every record through `buildQuestionRecords`, and `featureConfig` and `promptChars`
    // were each dropped by a rebuild that did not list them. These two are required on the input type so that
    // the reducer cannot forget them -- but the compiler is satisfied by `record.route ?? null`, so the
    // assertion has to be behavioural: a reduced artifact that lost its route would send the next audit back to
    // `capability`, which is the inference these fields exist to end.
    const retrieved = Array.from({ length: 10 }, (_, i) => `turn ${i}`);
    const census = { counts: { user: 10 }, unclassified: 0, total: 10 };
    const [record] = buildQuestionRecords(
      [input({ retrieved, route: 'multi-session', roleCensus: census })],
      undefined,
      undefined,
      { maxTurnsPerRecord: 2 },
    );

    expect(record!.turns.length).toBeLessThan(10);
    expect(record!.route).toBe('multi-session');
    // The census is **not** reduced: it counted the delivery before the bound, and the bound is an artifact
    // setting applied after the run. Reducing it would change what the artifact says the model read, which is
    // the reduction's one job not to do.
    expect(record!.roleCensus).toEqual(census);
  });
});
