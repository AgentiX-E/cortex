import { describe, expect, it } from 'vitest';
import { CAPABILITY_PROBES, type Classification } from '../model-portability.js';
import { controlledGuardReplay } from '../portability-replay.js';
import {
  verifyPortabilityEvidence,
  type GuardReplay,
  type PortabilityEvidence,
  type ProbeTrial,
  type ProviderPortabilityEvidence,
} from '../portability-verification.js';

const allPass = (): ProbeTrial[] =>
  CAPABILITY_PROBES.map((probe) => ({
    id: probe.id,
    passed: true,
    repeats: [true, true, true, true, true],
  }));

const classification = (
  overrides: Partial<Extract<Classification, { kind: 'verified' }>> = {},
): Classification => ({
  kind: 'verified',
  bucket: 'as-measured',
  blocking: [],
  soft: [],
  ...overrides,
});

const replay: GuardReplay = {
  initialBucket: 'as-measured',
  finalBucket: 'as-measured',
  downgrades: [],
  observations: 60,
};

const provider = (
  overrides: Partial<ProviderPortabilityEvidence> = {},
): ProviderPortabilityEvidence => ({
  provider: 'deepseek',
  model: 'deepseek-chat',
  budgetCny: 20,
  spentCny: 1.5,
  calls: 65,
  probes: allPass(),
  classification: classification(),
  guardReplay: replay,
  ...overrides,
});

const evidence = (overrides: Partial<PortabilityEvidence> = {}): PortabilityEvidence => ({
  repeats: 5,
  providers: [provider()],
  controlledReplay: controlledGuardReplay(),
  ...overrides,
});

const failing = (id: string): ProbeTrial => ({
  id,
  passed: false,
  repeats: [false, false, false, false, false],
});

describe('verifyPortabilityEvidence', () => {
  it('reports zero violations for a coherent two-provider run', () => {
    const result = verifyPortabilityEvidence(
      evidence({
        providers: [provider(), provider({ provider: 'zhipu', model: 'glm-4.6' })],
      }),
    );
    expect(result).toEqual({ violations: 0, issues: [] });
  });

  it('rejects an invalid repeat count and an empty provider list', () => {
    expect(verifyPortabilityEvidence(evidence({ repeats: 4 })).issues[0]).toMatch(/odd integer/);
    expect(verifyPortabilityEvidence(evidence({ repeats: 0 })).issues[0]).toMatch(/odd integer/);
    expect(verifyPortabilityEvidence(evidence({ providers: [] })).issues).toEqual([
      'evidence names no provider',
    ]);
  });

  it('rejects a provider reported twice', () => {
    const result = verifyPortabilityEvidence(
      evidence({ providers: [provider(), provider({ spentCny: 1 })] }),
    );
    expect(result.issues).toContain('deepseek/deepseek-chat: provider reported twice');
  });

  it('flags overspend, a missing or duplicate probe id, short calls and repeat disagreements', () => {
    const probes = allPass().map((trial) =>
      trial.id === 'answer-round-trip'
        ? { ...trial, passed: false, repeats: [true, true, false] }
        : trial,
    );
    const result = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({
            spentCny: 21,
            calls: 10,
            probes: [
              ...probes,
              { id: 'answer-round-trip', passed: true, repeats: [true, true, true, true, true] },
            ],
          }),
        ],
      }),
    );
    expect(result.issues.some((issue) => issue.includes('spent 21'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('probe ids do not cover'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('reported twice'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('repeats against 5'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('below the'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('disagrees with its repeats'))).toBe(true);
  });

  it('flags an unverified classification and stops there for that provider', () => {
    const result = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({ classification: { kind: 'unverified', missing: ['abstain-token'] } }),
        ],
      }),
    );
    expect(result.issues).toContain('deepseek/deepseek-chat: classification is unverified');
  });

  it('recomputes the bucket: a must-pass failure is minimal and soft failures are guarded', () => {
    const mustPassProbe = CAPABILITY_PROBES.find((probe) => probe.mustPass)!;
    const softProbe = CAPABILITY_PROBES.find((probe) => !probe.mustPass)!;
    const minimal = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({
            probes: allPass().map((trial) =>
              trial.id === mustPassProbe.id ? failing(trial.id) : trial,
            ),
            classification: classification({ bucket: 'guarded', blocking: [mustPassProbe.id] }),
          }),
        ],
      }),
    );
    expect(
      minimal.issues.some((issue) => issue.includes('classification bucket guarded disagrees')),
    ).toBe(true);

    const guarded = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({
            probes: allPass().map((trial) =>
              trial.id === softProbe.id ? failing(trial.id) : trial,
            ),
            classification: classification({ bucket: 'guarded', soft: [softProbe.id] }),
            guardReplay: { ...replay, initialBucket: 'guarded', finalBucket: 'guarded' },
          }),
        ],
      }),
    );
    expect(guarded.violations).toBe(0);

    const consistentMinimal = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({
            probes: allPass().map((trial) =>
              trial.id === mustPassProbe.id ? failing(trial.id) : trial,
            ),
            classification: classification({ bucket: 'minimal', blocking: [mustPassProbe.id] }),
            guardReplay: { ...replay, initialBucket: 'minimal', finalBucket: 'minimal' },
          }),
        ],
      }),
    );
    expect(consistentMinimal.violations).toBe(0);
  });

  it('flags blocking and soft lists that disagree with the probe verdicts', () => {
    const mustPassProbe = CAPABILITY_PROBES.find((probe) => probe.mustPass)!;
    const result = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({
            probes: allPass().map((trial) =>
              trial.id === mustPassProbe.id ? failing(trial.id) : trial,
            ),
            classification: classification({ bucket: 'minimal', blocking: [], soft: ['wrong'] }),
            guardReplay: { ...replay, initialBucket: 'minimal', finalBucket: 'minimal' },
          }),
        ],
      }),
    );
    expect(result.issues.some((issue) => issue.includes('blocking list disagrees'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('soft list disagrees'))).toBe(true);
  });

  it('rejects a guard replay whose chain starts elsewhere, skips a bucket, crosses counts or ends wrong', () => {
    const badReplay: GuardReplay = {
      initialBucket: 'guarded',
      finalBucket: 'as-measured',
      observations: -1,
      downgrades: [
        { from: 'as-measured', to: 'minimal', signal: '', observed: 5, total: 2 },
        { from: 'guarded', to: 'guarded', signal: 'parse-failed', observed: 9, total: 4 },
      ],
    };
    const result = verifyPortabilityEvidence(
      evidence({ providers: [provider({ guardReplay: badReplay })] }),
    );
    expect(result.issues.some((issue) => issue.includes('guard started at guarded'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('guard observations is not a count'))).toBe(
      true,
    );
    expect(result.issues.some((issue) => issue.includes('does not follow'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('in one step'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('counts are not consistent'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('names no signal'))).toBe(true);
    expect(result.issues.some((issue) => issue.includes('is not the chain'))).toBe(true);
  });

  it('accepts a one-step downgrade chain that ends where it says', () => {
    const result = verifyPortabilityEvidence(
      evidence({
        providers: [
          provider({
            guardReplay: {
              initialBucket: 'as-measured',
              finalBucket: 'guarded',
              observations: 60,
              downgrades: [
                {
                  from: 'as-measured',
                  to: 'guarded',
                  signal: 'parse-failed',
                  observed: 4,
                  total: 4,
                },
              ],
            },
          }),
        ],
      }),
    );
    expect(result.violations).toBe(0);
  });

  it('recomputes the controlled guard replay and rejects a tampered chain', () => {
    const base = controlledGuardReplay();
    const tampered = {
      ...base,
      downgrades: base.downgrades.map((downgrade) => ({ ...downgrade, observed: 99 })),
    };
    const result = verifyPortabilityEvidence(evidence({ controlledReplay: tampered }));
    expect(result.violations).toBe(1);
    expect(result.issues[0]).toMatch(/chain disagrees/);
  });

  it('rejects a controlled replay that shows no downgrade at all', () => {
    const base = controlledGuardReplay();
    const signals = base.signals.map(() => null);
    const result = verifyPortabilityEvidence(
      evidence({
        controlledReplay: {
          initialBucket: 'as-measured',
          signals,
          finalBucket: 'as-measured',
          downgrades: [],
          observations: signals.length,
        },
      }),
    );
    expect(result.issues).toContain('controlled guard replay demonstrates no downgrade');
  });

  it('rejects a controlled replay with an unknown signal, wrong count or wrong start', () => {
    const base = controlledGuardReplay();
    const unknown = verifyPortabilityEvidence(
      evidence({
        controlledReplay: {
          ...base,
          signals: ['bogus' as never],
          observations: 1,
          downgrades: [],
          finalBucket: 'as-measured',
        },
      }),
    );
    expect(unknown.issues.some((issue) => issue.includes('unknown signal'))).toBe(true);

    const count = verifyPortabilityEvidence(
      evidence({ controlledReplay: { ...base, observations: 1 } }),
    );
    expect(count.issues.some((issue) => issue.includes('observations'))).toBe(true);

    const start = verifyPortabilityEvidence(
      evidence({ controlledReplay: { ...base, initialBucket: 'bogus' as never } }),
    );
    expect(start.issues.some((issue) => issue.includes('unknown bucket'))).toBe(true);

    const missing = verifyPortabilityEvidence(evidence({ controlledReplay: undefined as never }));
    expect(missing.issues.some((issue) => issue.includes('is missing'))).toBe(true);
  });
});
