/**
 * Independent checks over a portability probe run. This module does not call a provider and does not
 * trust the runner's own classification: it re-derives the expected bucket from the twelve majority
 * verdicts and compares it with what the runner recorded, then replays the guard's downgrade chain.
 *
 * The product-facing criterion `P2` reads `violations` from the evidence this guards. A check that
 * only inspected the recorded bucket would pass a runner that wrote `as-measured` for every reader,
 * so the majority and the bucket are both recomputed here.
 */

import {
  CAPABILITY_PROBES,
  DegradationGuard,
  GUARD_TRIGGER,
  type Classification,
  type DegradationSignal,
  type PortabilityBucket,
} from './model-portability.js';
import type { ControlledGuardReplay } from './portability-replay.js';

export type ProbeTrial = {
  readonly id: string;
  readonly passed: boolean;
  readonly repeats: readonly boolean[];
};

type GuardDowngradeRecord = {
  readonly from: PortabilityBucket;
  readonly to: PortabilityBucket;
  readonly signal: string;
  readonly observed: number;
  readonly total: number;
};

export type GuardReplay = {
  readonly initialBucket: PortabilityBucket;
  readonly finalBucket: PortabilityBucket;
  readonly downgrades: readonly GuardDowngradeRecord[];
  readonly observations: number;
};

export type ProviderPortabilityEvidence = {
  readonly provider: string;
  readonly model: string;
  readonly budgetCny: number;
  readonly spentCny: number;
  readonly calls: number;
  readonly probes: readonly ProbeTrial[];
  readonly classification: Classification;
  readonly guardReplay: GuardReplay;
};

export type PortabilityEvidence = {
  readonly repeats: number;
  readonly providers: readonly ProviderPortabilityEvidence[];
  /** The offline replay through the one-way guard; see `portability-replay.ts`. */
  readonly controlledReplay: ControlledGuardReplay;
};

type VerificationResult = {
  readonly violations: number;
  readonly issues: readonly string[];
};

const SIGNALS: ReadonlySet<string> = new Set<DegradationSignal>([
  'parse-failed',
  'empty-completion',
  'abstention-unrecognised',
  'deadline-exceeded',
]);

const BUCKET_RANK: Readonly<Record<PortabilityBucket, number>> = {
  'as-measured': 0,
  guarded: 1,
  minimal: 2,
};

function majority(repeats: readonly boolean[]): boolean {
  return repeats.filter(Boolean).length > repeats.length / 2;
}

function expectedBucket(probes: readonly ProbeTrial[]): PortabilityBucket {
  const byId = new Map(probes.map((probe) => [probe.id, probe]));
  let anySoftFailed = false;
  for (const probe of CAPABILITY_PROBES) {
    const outcome = byId.get(probe.id);
    if (outcome === undefined || outcome.passed) continue;
    if (probe.mustPass) return 'minimal';
    anySoftFailed = true;
  }
  return anySoftFailed ? 'guarded' : 'as-measured';
}

function verifyProvider(
  provider: ProviderPortabilityEvidence,
  repeats: number,
  issues: string[],
): void {
  const label = `${provider.provider}/${provider.model}`;
  if (!Number.isFinite(provider.spentCny) || provider.spentCny > provider.budgetCny + 1e-9) {
    issues.push(
      `${label}: spent ${String(provider.spentCny)} CNY against a ${String(provider.budgetCny)} CNY cap`,
    );
  }
  const ids = provider.probes.map((probe) => probe.id);
  const expectedIds = CAPABILITY_PROBES.map((probe) => probe.id);
  if (ids.length !== expectedIds.length || expectedIds.some((id) => !ids.includes(id))) {
    issues.push(`${label}: probe ids do not cover the twelve registered probes`);
  }
  if (new Set(ids).size !== ids.length) {
    issues.push(`${label}: a probe id is reported twice`);
  }
  let expectedCalls = 0;
  for (const trial of provider.probes) {
    const probe = CAPABILITY_PROBES.find((candidate) => candidate.id === trial.id);
    if (probe === undefined) continue;
    if (trial.repeats.length !== repeats) {
      issues.push(`${label}/${trial.id}: ${trial.repeats.length} repeats against ${repeats}`);
    }
    if (trial.passed !== majority(trial.repeats)) {
      issues.push(
        `${label}/${trial.id}: passed=${String(trial.passed)} disagrees with its repeats`,
      );
    }
    expectedCalls += trial.repeats.length * (trial.id === 'sample-repeat' ? 2 : 1);
  }
  if (!Number.isInteger(provider.calls) || provider.calls < expectedCalls) {
    issues.push(
      `${label}: calls=${String(provider.calls)} is below the ${expectedCalls} repetitions`,
    );
  }

  if (provider.classification.kind !== 'verified') {
    issues.push(`${label}: classification is unverified`);
    return;
  }
  const expected = expectedBucket(provider.probes);
  if (provider.classification.bucket !== expected) {
    issues.push(
      `${label}: classification bucket ${provider.classification.bucket} disagrees with the ` +
        `verdicts (${expected})`,
    );
  }
  const byId = new Map(provider.probes.map((probe) => [probe.id, probe]));
  const blocking = CAPABILITY_PROBES.filter(
    (probe) => probe.mustPass && byId.get(probe.id)?.passed === false,
  ).map((probe) => probe.id);
  const soft = CAPABILITY_PROBES.filter(
    (probe) => !probe.mustPass && byId.get(probe.id)?.passed === false,
  ).map((probe) => probe.id);
  if (JSON.stringify([...provider.classification.blocking]) !== JSON.stringify(blocking)) {
    issues.push(`${label}: blocking list disagrees with the must-pass failures`);
  }
  if (JSON.stringify([...provider.classification.soft]) !== JSON.stringify(soft)) {
    issues.push(`${label}: soft list disagrees with the soft failures`);
  }

  const replay = provider.guardReplay;
  if (replay.initialBucket !== provider.classification.bucket) {
    issues.push(`${label}: guard started at ${replay.initialBucket}, not the classified bucket`);
  }
  if (!Number.isInteger(replay.observations) || replay.observations < 0) {
    issues.push(`${label}: guard observations is not a count`);
  }
  let current: PortabilityBucket = replay.initialBucket;
  for (const downgrade of replay.downgrades) {
    if (downgrade.from !== current) {
      issues.push(`${label}: guard downgrade from ${downgrade.from} does not follow ${current}`);
    }
    if (BUCKET_RANK[downgrade.to] !== BUCKET_RANK[current] + 1) {
      issues.push(`${label}: guard moved ${current} to ${downgrade.to} in one step`);
    }
    if (
      downgrade.total < GUARD_TRIGGER ||
      downgrade.observed < 0 ||
      downgrade.observed > downgrade.total
    ) {
      issues.push(`${label}: guard downgrade counts are not consistent`);
    }
    if (downgrade.signal === '') {
      issues.push(`${label}: guard downgrade names no signal`);
    }
    current = downgrade.to;
  }
  if (replay.finalBucket !== current) {
    issues.push(
      `${label}: guard final bucket ${replay.finalBucket} is not the chain's end (${current})`,
    );
  }
}

/**
 * Replay the controlled guard evidence through the real guard and compare.
 *
 * A controlled replay that ends where it started demonstrates no downgrade, which is the property
 * P2's guard claim actually needs; an edited chain or signal sequence is caught by re-running the
 * guard rather than trusting the recorded fields.
 */
function verifyControlledReplay(replay: ControlledGuardReplay | undefined, issues: string[]): void {
  if (replay === undefined || !Array.isArray(replay.signals)) {
    issues.push('controlled guard replay is missing or has no signal sequence');
    return;
  }
  if (!(replay.initialBucket in BUCKET_RANK)) {
    issues.push(
      `controlled guard replay starts at an unknown bucket ${String(replay.initialBucket)}`,
    );
    return;
  }
  const guard = new DegradationGuard(replay.initialBucket);
  for (const signal of replay.signals) {
    if (signal !== null && !SIGNALS.has(signal)) {
      issues.push(`controlled guard replay names an unknown signal ${String(signal)}`);
      return;
    }
    guard.observe(signal ?? undefined);
  }
  if (replay.observations !== replay.signals.length) {
    issues.push(
      `controlled guard replay claims ${String(replay.observations)} observations for ` +
        `${replay.signals.length} signals`,
    );
  }
  if (replay.downgrades.length === 0) {
    issues.push('controlled guard replay demonstrates no downgrade');
  }
  if (replay.finalBucket !== guard.bucket) {
    issues.push(
      `controlled guard replay ends at ${String(replay.finalBucket)}, not ${guard.bucket}`,
    );
  }
  if (JSON.stringify(replay.downgrades) !== JSON.stringify(guard.downgrades)) {
    issues.push('controlled guard replay chain disagrees with the guard replayed over its signals');
  }
}

/** Recompute every verdict that P2 relies on; `violations` is the criterion's value. */
export function verifyPortabilityEvidence(evidence: PortabilityEvidence): VerificationResult {
  const issues: string[] = [];
  if (!Number.isInteger(evidence.repeats) || evidence.repeats < 1 || evidence.repeats % 2 === 0) {
    issues.push(`repeats must be a positive odd integer, received ${String(evidence.repeats)}`);
  }
  if (evidence.providers.length === 0) {
    issues.push('evidence names no provider');
  }
  verifyControlledReplay(evidence.controlledReplay, issues);
  const names = new Set<string>();
  for (const provider of evidence.providers) {
    const name = `${provider.provider}/${provider.model}`;
    if (names.has(name)) issues.push(`${name}: provider reported twice`);
    names.add(name);
    verifyProvider(provider, evidence.repeats, issues);
  }
  return { violations: issues.length, issues };
}
