/**
 * A controlled, offline replay of the one-way degradation guard.
 *
 * The live probe runs observed no failure signals, so their `guardReplay` chains are empty: a
 * deployment that never fails shows the guard idling, not the guard stepping down. This replay
 * closes that gap without a provider call. It feeds the real `DegradationGuard` a fixed signal
 * script through both persistence windows and records the chain the guard itself produced; the
 * verifier re-runs the guard over the recorded signals and compares.
 *
 * The script is a sequence of `null` (no signal) and named signals. Four windows of 20 calls:
 * three `parse-failed` in the first (consecutive 1), three `empty-completion` in the second
 * (consecutive 2 -> `as-measured` to `guarded`, dominant signal `empty-completion`), three
 * `deadline-exceeded` in the third (consecutive 1), and three more in the fourth (consecutive 2 ->
 * `guarded` to `minimal`). The two normal calls close each window so the counts exercise the
 * trigger at its boundary rather than on a full window of failures.
 */
import {
  DegradationGuard,
  type DegradationSignal,
  type Downgrade,
  type PortabilityBucket,
} from './model-portability.js';

/** A serialisable guard chain: `null` is `undefined` (a call with no observable signal). */
export type ControlledGuardReplay = {
  readonly initialBucket: PortabilityBucket;
  readonly signals: readonly (DegradationSignal | null)[];
  readonly finalBucket: PortabilityBucket;
  readonly downgrades: readonly Downgrade[];
  readonly observations: number;
};

function windowOf(signal: DegradationSignal): (DegradationSignal | null)[] {
  return [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    signal,
    signal,
    signal,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ];
}

const CONTROLLED_SIGNALS: readonly (DegradationSignal | null)[] = [
  ...windowOf('parse-failed'),
  ...windowOf('empty-completion'),
  ...windowOf('deadline-exceeded'),
  ...windowOf('deadline-exceeded'),
];

/** Run the real guard over the fixed script and return the chain it produced. */
export function controlledGuardReplay(
  initialBucket: PortabilityBucket = 'as-measured',
): ControlledGuardReplay {
  const guard = new DegradationGuard(initialBucket);
  for (const signal of CONTROLLED_SIGNALS) guard.observe(signal ?? undefined);
  return {
    initialBucket,
    signals: CONTROLLED_SIGNALS,
    finalBucket: guard.bucket,
    downgrades: guard.downgrades,
    observations: CONTROLLED_SIGNALS.length,
  };
}
