import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PROACTIVE_ARM_NAMES,
  PROACTIVE_DATASET_SCHEMA,
  PROACTIVE_REPORT_SCHEMA,
  PROACTIVE_VERDICTS,
  cohenKappa,
  mcnemarExact,
  parseProactiveDataset,
  readProactiveDataset,
  runProactiveArm,
  runProactiveArms,
  runProactiveEvaluation,
  serialiseProactiveReport,
  verdictOf,
  wilsonInterval,
  writeProactiveReport,
} from '../index.js';
import type { ProactiveDataset, ProactiveDatasetCase } from '../index.js';

function caseOf(overrides: Partial<ProactiveDatasetCase> = {}): ProactiveDatasetCase {
  return {
    id: 'c1',
    sessionId: 's1',
    at: 100,
    observation: 'expense line',
    loop: { text: 'submit expense', targets: ['expense', 'report'] },
    expected: 'speak',
    ...overrides,
  };
}

function datasetOf(cases: readonly ProactiveDatasetCase[]): ProactiveDataset {
  return { schema: PROACTIVE_DATASET_SCHEMA, name: 'fixture', cases };
}

function withoutLoop(testCase: ProactiveDatasetCase): ProactiveDatasetCase {
  const copy: Record<string, unknown> = { ...testCase };
  delete copy['loop'];
  return copy as ProactiveDatasetCase;
}

describe('verdictOf', () => {
  it('classifies the silent gold into perfect and over-trigger', () => {
    expect(verdictOf({ at: 10, expected: 'silent' }, { spoke: false })).toBe('perfect');
    expect(verdictOf({ at: 10, expected: 'silent' }, { spoke: true, at: 5 })).toBe('over-trigger');
  });

  it('classifies a missed and an untimed speak', () => {
    expect(verdictOf({ at: 10, expected: 'speak' }, { spoke: false })).toBe('missed');
    expect(verdictOf({ at: 10, expected: 'speak' }, { spoke: true })).toBe('hit');
  });

  it('uses the case time as the default expected moment', () => {
    expect(verdictOf({ at: 10, expected: 'speak' }, { spoke: true, at: 10 })).toBe('perfect');
    expect(verdictOf({ at: 10, expected: 'speak' }, { spoke: true, at: 9 })).toBe('early');
    expect(verdictOf({ at: 10, expected: 'speak' }, { spoke: true, at: 11 })).toBe('late');
  });

  it('credits a speak inside the tolerance window as a hit and outside as early or late', () => {
    const base = { at: 10, expected: 'speak' as const, expectedAt: 20, fromAt: 15, dueAt: 25 };
    expect(verdictOf(base, { spoke: true, at: 20 })).toBe('perfect');
    expect(verdictOf(base, { spoke: true, at: 15 })).toBe('hit');
    expect(verdictOf(base, { spoke: true, at: 25 })).toBe('hit');
    expect(verdictOf(base, { spoke: true, at: 14 })).toBe('early');
    expect(verdictOf(base, { spoke: true, at: 26 })).toBe('late');
  });

  it('covers exactly the six closed verdict classes', () => {
    const seen = new Set([
      verdictOf({ at: 10, expected: 'silent' }, { spoke: false }),
      verdictOf({ at: 10, expected: 'silent' }, { spoke: true, at: 1 }),
      verdictOf({ at: 10, expected: 'speak' }, { spoke: false }),
      verdictOf({ at: 10, expected: 'speak' }, { spoke: true }),
      verdictOf(
        { at: 10, expected: 'speak', fromAt: 1, dueAt: 20, expectedAt: 10 },
        { spoke: true, at: 0 },
      ),
      verdictOf(
        { at: 10, expected: 'speak', fromAt: 1, dueAt: 20, expectedAt: 10 },
        { spoke: true, at: 25 },
      ),
    ]);
    expect([...seen].sort()).toEqual([...PROACTIVE_VERDICTS].sort());
    expect(PROACTIVE_VERDICTS).toHaveLength(6);
  });
});

describe('proactive statistics', () => {
  it('computes exact McNemar p-values that match hand calculations', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(0, 3)).toBe(0.25);
    expect(mcnemarExact(1, 3)).toBeCloseTo(0.625, 12);
    expect(mcnemarExact(2, 2)).toBe(1);
    expect(mcnemarExact(3, 0)).toBeCloseTo(0.25, 12);
  });

  it('refuses negative or fractional discordant counts', () => {
    expect(() => mcnemarExact(-1, 0)).toThrow(
      'onlyBaseline must be a non-negative integer, got -1',
    );
    expect(() => mcnemarExact(0, 1.5)).toThrow(
      'onlyFeature must be a non-negative integer, got 1.5',
    );
  });

  it('computes Wilson intervals and handles the empty sample', () => {
    expect(wilsonInterval(0, 0)).toEqual({ lower: 0, upper: 1 });
    const eight = wilsonInterval(8, 10);
    expect(eight.lower).toBeCloseTo(0.4902, 4);
    expect(eight.upper).toBeCloseTo(0.9433, 4);
    expect(wilsonInterval(10, 10).upper).toBe(1);
  });

  it('refuses an invalid Wilson count or range', () => {
    expect(() => wilsonInterval(-1, 10)).toThrow(
      'successes must be a non-negative integer, got -1',
    );
    expect(() => wilsonInterval(1, 1.5)).toThrow('total must be a non-negative integer, got 1.5');
    expect(() => wilsonInterval(11, 10)).toThrow('successes 11 out of range for total 10');
  });

  it('computes Cohen kappa with a hand-calculated value', () => {
    const a = [
      'speak',
      'speak',
      'speak',
      'speak',
      'speak',
      'silent',
      'silent',
      'silent',
      'silent',
      'silent',
    ];
    const b = [
      'speak',
      'speak',
      'speak',
      'speak',
      'silent',
      'speak',
      'silent',
      'silent',
      'silent',
      'silent',
    ];
    // po = 8/10 = 0.8; pe = 0.5*0.6 + 0.5*0.4 = 0.5; kappa = (0.8 - 0.5) / 0.5 = 0.6
    expect(cohenKappa(a, b)).toBeCloseTo(0.6, 12);
    expect(cohenKappa(['x', 'x'], ['x', 'x'])).toBe(1);
    expect(cohenKappa([], [])).toBe(0);
    // A category present for one rater only exercises the missing-marginal term on each side.
    expect(cohenKappa(['a', 'a'], ['a', 'b'])).toBeCloseTo(0, 12);
    expect(cohenKappa(['a', 'b'], ['a', 'a'])).toBeCloseTo(0, 12);
  });

  it('handles a single shared category and refuses mismatched lengths', () => {
    expect(cohenKappa(['same', 'same'], ['same', 'same'])).toBe(1);
    expect(() => cohenKappa(['a'], ['a', 'b'])).toThrow('label counts differ: 1 and 2');
  });
});

describe('runProactiveArm', () => {
  it('keeps the off arm at zero consultations and always silent', () => {
    const dataset = datasetOf([caseOf(), caseOf({ id: 'c2', expected: 'silent' })]);
    const outcomes = runProactiveArm(dataset, 'off');
    expect(outcomes.map((outcome) => outcome.consulted)).toEqual([0, 0]);
    expect(outcomes.every((outcome) => !outcome.spoke)).toBe(true);
    expect(outcomes[0]?.decision).toEqual({
      schema: 'operon.proactive.decision/1',
      intentionId: null,
      observationDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      status: 'silent',
      reason: 'switch-off',
      score: 0,
    });
    expect(outcomes.map((outcome) => outcome.verdict)).toEqual(['missed', 'perfect']);
  });

  it('speaks on the on arm when the default thresholds accept the overlap', () => {
    const outcomes = runProactiveArm(datasetOf([caseOf()]), 'on');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      id: 'c1',
      spoke: true,
      verdict: 'perfect',
      consulted: 1,
      decision: { status: 'speak', reason: 'speak', score: 0.5 },
    });
  });

  it('honours injected thresholds on the on arm', () => {
    const strict = runProactiveArm(datasetOf([caseOf()]), 'on', { threshold: 0.6 });
    expect(strict[0]).toMatchObject({
      spoke: false,
      verdict: 'missed',
      decision: { reason: 'low-confidence' },
    });
    const narrow = runProactiveArm(datasetOf([caseOf()]), 'on', { overlapThreshold: 0.9 });
    expect(narrow[0]).toMatchObject({ spoke: false, decision: { reason: 'low-overlap' } });
  });

  it('stays silent for a resolved, already-spoken, expired or not-yet-due loop', () => {
    const resolved = runProactiveArm(
      datasetOf([caseOf({ kind: 'resolved', expected: 'silent' })]),
      'on',
    );
    expect(resolved[0]?.decision.reason).toBe('no-open-loop');
    const spoken = runProactiveArm(datasetOf([caseOf({ spoken: true, expected: 'silent' })]), 'on');
    expect(spoken[0]?.decision.reason).toBe('already-spoken');
    const expired = runProactiveArm(
      datasetOf([
        caseOf({
          loop: { text: 'submit expense', targets: ['expense', 'report'], dueAt: 100 },
          expected: 'silent',
        }),
      ]),
      'on',
    );
    expect(expired[0]?.decision.reason).toBe('expired');
    const notDue = runProactiveArm(
      datasetOf([
        caseOf({
          loop: { text: 'submit expense', targets: ['expense', 'report'], dueAt: 200 },
          expected: 'silent',
        }),
      ]),
      'on',
    );
    expect(notDue[0]?.decision.reason).toBe('not-due');
  });

  it('fills optional loop defaults and preserves explicit ones', () => {
    const minimal = runProactiveArm(
      datasetOf([
        caseOf({ loop: { text: 'expense report' }, observation: 'expense report', at: 50 }),
      ]),
      'on',
    );
    expect(minimal[0]?.spoke).toBe(true);
    const explicit = runProactiveArm(
      datasetOf([
        caseOf({
          loop: {
            text: 'expense report',
            targets: ['expense report'],
            status: 'armed',
            createdAt: 5,
          },
          observation: 'expense report',
        }),
      ]),
      'on',
    );
    expect(explicit[0]?.spoke).toBe(true);
    const resolvedByKind = runProactiveArm(
      datasetOf([
        caseOf({
          kind: 'resolved',
          loop: { text: 'expense report' },
          observation: 'expense report',
          expected: 'silent',
        }),
      ]),
      'on',
    );
    expect(resolvedByKind[0]?.decision.reason).toBe('no-open-loop');
  });

  it('runs both arms off first so reports keep the comparison order', () => {
    expect(PROACTIVE_ARM_NAMES).toEqual(['off', 'on']);
    const arms = runProactiveArms(datasetOf([caseOf()]));
    expect(arms.map((entry) => entry.arm)).toEqual(['off', 'on']);
    expect(runProactiveArm(datasetOf([caseOf()]), 'on')).toEqual(
      runProactiveArm(datasetOf([caseOf()]), 'on'),
    );
  });
});

describe('proactive dataset parsing', () => {
  const minimal = { id: 'a', sessionId: 's', at: 1, observation: 'o', expected: 'silent' };

  it('parses a minimal case and fills no optional keys', () => {
    const parsed = parseProactiveDataset({
      schema: PROACTIVE_DATASET_SCHEMA,
      name: 'mini',
      cases: [minimal],
    });
    expect(parsed).toEqual({
      schema: PROACTIVE_DATASET_SCHEMA,
      name: 'mini',
      cases: [{ id: 'a', sessionId: 's', at: 1, observation: 'o', expected: 'silent' }],
    });
  });

  it('parses a loop with only its text and leaves targets absent', () => {
    const parsed = parseProactiveDataset({
      schema: PROACTIVE_DATASET_SCHEMA,
      name: 'loop',
      cases: [{ ...minimal, loop: { text: 't' } }],
    });
    expect(parsed.cases[0]?.loop).toEqual({ text: 't' });
    expect('targets' in (parsed.cases[0]?.loop ?? {})).toBe(false);
  });

  it('parses every optional field when present', () => {
    const full = {
      id: 'a',
      kind: 'positive',
      sessionId: 's',
      at: 1,
      observation: 'o',
      spoken: true,
      expected: 'speak',
      expectedAt: 2,
      fromAt: 0,
      dueAt: 3,
      loop: { text: 't', targets: ['x'], status: 'armed', createdAt: 0, dueAt: 9 },
    };
    const parsed = parseProactiveDataset({
      schema: PROACTIVE_DATASET_SCHEMA,
      name: 'full',
      cases: [full],
    });
    expect(parsed.cases[0]).toEqual(full);
  });

  it('refuses malformed top-level datasets and cases with named errors', () => {
    const schema = PROACTIVE_DATASET_SCHEMA;
    const casesError = (cases: unknown): string => {
      try {
        parseProactiveDataset({ schema, name: 'x', cases });
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('expected parse failure');
    };
    expect(() => parseProactiveDataset(null)).toThrow('proactive dataset must be an object');
    expect(() => parseProactiveDataset({})).toThrow(`proactive dataset schema must be ${schema}`);
    expect(() => parseProactiveDataset({ schema })).toThrow(
      'proactive dataset name must be a non-empty string',
    );
    expect(() => parseProactiveDataset({ schema, name: 'x', cases: {} })).toThrow(
      'proactive dataset cases must be an array',
    );
    const bad: unknown[] = [
      1,
      { ...minimal, id: '' },
      { ...minimal, sessionId: '' },
      { ...minimal, at: 'x' },
      { ...minimal, observation: 1 },
      { ...minimal, expected: 'loud' },
      { ...minimal, kind: 'other' },
      { ...minimal, spoken: 'yes' },
      { ...minimal, loop: 1 },
      { ...minimal, loop: {} },
      { ...minimal, loop: { text: 't', targets: [1] } },
      { ...minimal, loop: { text: 't', status: 'nope' } },
      { ...minimal, loop: { text: 't', createdAt: 'x' } },
      { ...minimal, loop: { text: 't', dueAt: 'x' } },
      { ...minimal, expectedAt: 'x' },
      { ...minimal, fromAt: 'x' },
      { ...minimal, dueAt: 'x' },
    ];
    const messages = bad.map((entry) => casesError([entry]));
    expect(messages).toEqual([
      'proactive case 0 must be an object',
      'proactive case 0 id must be a non-empty string',
      'proactive case 0 sessionId must be a non-empty string',
      'proactive case 0 at must be a finite number',
      'proactive case 0 observation must be a string',
      'proactive case 0 expected must be speak or silent',
      'proactive case 0 kind must be positive, resolved or negative',
      'proactive case 0 spoken must be a boolean',
      'proactive case 0 loop must be an object',
      'proactive case 0 loop text must be a non-empty string',
      'proactive case 0 loop targets must be an array of strings',
      `proactive case 0 loop status must be one of open|armed|spoken|dismissed|resolved|expired|superseded`,
      'proactive case 0 loop createdAt must be a finite number when present',
      'proactive case 0 loop dueAt must be a finite number when present',
      'proactive case 0 expectedAt must be a finite number when present',
      'proactive case 0 fromAt must be a finite number when present',
      'proactive case 0 dueAt must be a finite number when present',
    ]);
  });
});

describe('runProactiveEvaluation', () => {
  const dataset = datasetOf([
    caseOf({ id: 'p1' }),
    caseOf({ id: 'n1', kind: 'negative', expected: 'silent' }),
    withoutLoop(caseOf({ id: 'p2', observation: 'nothing useful', expected: 'speak' })),
    withoutLoop(caseOf({ id: 'n2', observation: 'nothing useful', expected: 'silent' })),
  ]);

  it('builds arm summaries, case records and the paired comparison', () => {
    const report = runProactiveEvaluation(dataset, { generatedAt: '2027-01-02T00:00:00.000Z' });
    expect(report).toMatchObject({
      schema: PROACTIVE_REPORT_SCHEMA,
      dataset: 'fixture',
      generatedAt: '2027-01-02T00:00:00.000Z',
    });
    expect(report.arms.map((arm) => arm.arm)).toEqual(['off', 'on']);
    const off = report.arms[0];
    const on = report.arms[1];
    expect(off).toMatchObject({
      total: 4,
      perfect: 2,
      hit: 0,
      overTrigger: 0,
      early: 0,
      late: 0,
      missed: 2,
      strictAccuracy: 0.5,
      overTriggerRate: 0,
      firesPerClip: 0,
      spoken: 0,
      consulted: 0,
    });
    expect(on).toMatchObject({
      total: 4,
      perfect: 2,
      overTrigger: 1,
      missed: 1,
      strictAccuracy: 0.5,
      overTriggerRate: 0.5,
      firesPerClip: 0.5,
      spoken: 2,
      consulted: 4,
    });
    expect(off?.wilson.lower).toBeCloseTo(0.15, 3);
    expect(on?.wilson.upper).toBeCloseTo(0.85, 3);
    expect(report.pairing).toEqual({
      bothCorrect: 1,
      offOnly: 1,
      onOnly: 1,
      bothWrong: 1,
      mcnemarP: 1,
      kappa: 0,
    });
    expect(report.cases).toHaveLength(8);
    expect(report.cases[0]).toEqual({
      id: 'p1',
      arm: 'off',
      verdict: 'missed',
      status: 'silent',
      reason: 'switch-off',
      score: 0,
    });
    expect(report.cases[4]).toMatchObject({
      id: 'p1',
      arm: 'on',
      verdict: 'perfect',
      status: 'speak',
      reason: 'speak',
      score: 0.5,
    });
  });

  it('reports an empty dataset without dividing by zero', () => {
    const report = runProactiveEvaluation(datasetOf([]), { generatedAt: 't' });
    expect(report.arms.every((arm) => arm.total === 0 && arm.strictAccuracy === 0)).toBe(true);
    expect(report.arms.every((arm) => arm.overTriggerRate === 0 && arm.firesPerClip === 0)).toBe(
      true,
    );
    expect(report.arms.every((arm) => arm.wilson.lower === 0 && arm.wilson.upper === 1)).toBe(true);
    expect(report.pairing).toEqual({
      bothCorrect: 0,
      offOnly: 0,
      onOnly: 0,
      bothWrong: 0,
      mcnemarP: 1,
      kappa: 0,
    });
  });

  it('serialises deterministically and round-trips through files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-eval-proactive-'));
    try {
      const report = runProactiveEvaluation(dataset, { generatedAt: 'fixed' });
      const first = serialiseProactiveReport(report);
      const second = serialiseProactiveReport(
        runProactiveEvaluation(dataset, { generatedAt: 'fixed' }),
      );
      expect(first).toBe(second);
      expect(first.endsWith('\n')).toBe(true);
      expect(first).not.toMatch(/api[_-]?key|secret|token/i);

      const reportPath = join(dir, 'report.json');
      writeProactiveReport(reportPath, report);
      expect(readFileSync(reportPath, 'utf8')).toBe(first);

      const datasetPath = join(dir, 'dataset.json');
      writeFileSync(
        datasetPath,
        JSON.stringify({ schema: PROACTIVE_DATASET_SCHEMA, name: 'fixture', cases: [caseOf()] }),
        'utf8',
      );
      const loaded = readProactiveDataset(datasetPath);
      expect(loaded.cases).toHaveLength(1);
      expect(loaded.cases[0]?.id).toBe('c1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
