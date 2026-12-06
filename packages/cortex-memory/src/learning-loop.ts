/**
 * Product-side learning loop: the composition layer that closes issue #1's
 * `feedback -> credit -> calibration` chain inside cortex-memory (task 134).
 *
 * cortex-core supplies the three pure gaps -- `FeedbackLedger` (gap 1),
 * `eligibilityTrace` / `feedbackDelta` / `assignCredit` / `applyCredit` (gap 2),
 * and the abstention calibrator (gap 3) -- but a pure function has no product
 * caller and no state across questions. This class owns the small amount of
 * state the chain needs: read windows a host observed, post-hoc verdicts a host
 * reported, and the set of verdicts already settled. It is deliberately a
 * separate object injected into `CortexMemory` (see `CortexMemoryOptions.learning`)
 * rather than methods on that 3,900-line class: the default path stays byte-for-
 * byte identical to every published artifact, and a host that does not opt in
 * pays nothing.
 *
 * Orchestration defects this layer exists to prevent (a pure core function
 * cannot see them, which is why they are tested here):
 *   1. settling twice would apply the same credit twice and drift a value -- a
 *      settled-id set makes settlement idempotent;
 *   2. a verdict stamped before a read window must not retroactively capture
 *      that window -- only windows whose latest read is at or before the verdict
 *      time are eligible, so a future window can never be attributed;
 *   3. a verdict about m1 must not consume credit from a window that read only
 *      m2 -- the target memory must be present in the chosen window;
 *   4. with no labelled feedback there is no honest calibrator -- `calibrator()`
 *      returns undefined rather than a fabricated constant.
 */
import {
  FeedbackLedger,
  adoptionOf,
  applyCredit,
  assignCredit,
  eligibilityTrace,
  feedbackDelta,
  feedbackToCalibrationSamples,
  fitAbstentionCalibrator,
  scoreProvenance,
  type Adoption,
  type AdoptionInput,
  type AdoptionReason,
  type AppendOutcome,
  type Calibrator,
  type FeedbackCensus,
  type FeedbackEvent,
  type MemoryValue,
  type ReadEvent,
  type ScoreProvenance,
} from '@agentix-e/cortex-core';

export type LearningOptions = {
  /** Trace decay in [0, 1]; 0 keeps only the latest access. Default 0.9. */
  readonly lambda?: number;
  /** Extra per-step discount in [0, 1]. Default 1. */
  readonly gamma?: number;
  /** Symmetric bound on a single credit update. Default 1 (finite, positive). */
  readonly clamp?: number;
};

/** Verdict metadata a host supplies alongside an adoption reading (gap 1 bridge). */
type AdoptionVerdictInput = {
  /** Idempotency key for the resulting feedback event. */
  readonly id: string;
  /** The memory item the verdict is attributed to. */
  readonly memoryId: string;
  /** Caller-injected epoch millisecond for replay determinism. */
  readonly at: number;
  /** Adoption coverage at or above which the verdict is helpful. Default 0.5. */
  readonly threshold?: number;
  /**
   * The read-time utility the machine predicted, in [0, 1]. Forwarded to the
   * feedback event as `predictedScore` so calibration and TD credit stay on the
   * decision domain. Omitting it keeps the legacy behavior (adoption coverage
   * serves as both the post-hoc score and the prediction baseline).
   */
  readonly predictedScore?: number;
  /** Verdict strength in [0, 1]; omitted means 1. */
  readonly weight?: number;
  /** The consuming task that reported the verdict. */
  readonly taskId?: string;
};

/**
 * Map an adoption reading to a gap 1 feedback signal.
 *
 * `no-content-tokens` (nothing to attribute) and an empty turn list (no evidence
 * was shown) are neutral: emitting a misled verdict there would fabricate a
 * negative signal the host never observed. A turn list that WAS shown but did
 * not explain the answer is a genuine misled verdict — `reason` alone cannot
 * distinguish that case from an empty list, so `hadEvidence` carries the fact.
 */
function adoptionSignal(
  reason: AdoptionReason,
  score: number,
  hadEvidence: boolean,
  threshold: number,
): 'neutral' | 'helpful' | 'misled' {
  if (reason === 'no-content-tokens' || !hadEvidence) return 'neutral';
  // Zero coverage means the answer used NONE of the displayed evidence. That is
  // the strongest misled signal there is, regardless of threshold: a host that
  // configures threshold 0 must not convert "used nothing" into "helpful" and
  // push the memory's value to 1 on settle. `reason` alone cannot carry this --
  // 'no-evidence' also covers a turn list that was never shown, which the guard
  // above already mapped to neutral -- so the check is on the score itself.
  if (score <= 0) return 'misled';
  return score >= threshold ? 'helpful' : 'misled';
}

export type ReadWindow = {
  readonly id: string;
  readonly reads: readonly ReadEvent[];
  /** Largest injected clock among the reads; the window's attribution edge. */
  readonly latestAt: number;
};

export type SettlementReport = {
  /** Verdicts newly attributed this call. */
  readonly processed: number;
  /** Verdicts skipped because they were already settled. */
  readonly alreadySettled: number;
  /** Verdicts with no eligible read window. */
  readonly unattributable: number;
  /** Memory values written. */
  readonly applied: number;
  /** Writes clamped to the [0, 1] value scale. */
  readonly clamped: number;
  /** Credits for ids no longer present in the store. */
  readonly skipped: number;
};

export type LearningCensus = {
  readonly windows: number;
  readonly feedback: FeedbackCensus;
  readonly settled: number;
  /** Verdicts with a helpful/misled label usable for calibration. */
  readonly calibrationLabels: number;
};

function requireUnit(name: string, value: number | undefined, fallback: number): number {
  const result = value === undefined ? fallback : value;
  if (!Number.isFinite(result) || result < 0 || result > 1) {
    throw new Error(`learning: ${name} must be a finite number in [0, 1]`);
  }
  return result;
}

/**
 * Owns the learning state for one memory instance. Pure of LLM/embedding calls:
 * everything here is arithmetic on values the host already holds.
 */
export class MemoryLearningLoop {
  readonly #ledger = new FeedbackLedger();
  readonly #windows = new Map<string, ReadWindow>();
  readonly #settled = new Set<string>();
  readonly #lambda: number;
  readonly #gamma: number;
  readonly #clamp: number;

  constructor(options: LearningOptions = {}) {
    this.#lambda = requireUnit('lambda', options.lambda, 0.9);
    this.#gamma = requireUnit('gamma', options.gamma, 1);
    const clamp = options.clamp === undefined ? 1 : options.clamp;
    if (!Number.isFinite(clamp) || clamp <= 0) {
      throw new Error('learning: clamp must be a finite positive number');
    }
    this.#clamp = clamp;
  }

  /**
   * Record the read window that produced an answer. `id` is an idempotency key:
   * a replayed observation with the same id is refused, not doubled.
   */
  observeRead(id: string, reads: readonly ReadEvent[]): void {
    if (!id || id.trim().length === 0) {
      throw new Error('learning: window id must be a non-empty string');
    }
    if (this.#windows.has(id)) {
      throw new Error(`learning: duplicate read-window id ${JSON.stringify(id)}`);
    }
    if (reads.length === 0) {
      throw new Error('learning: read window must be non-empty');
    }
    let latestAt = -Infinity;
    for (const r of reads) {
      if (!Number.isFinite(r.at)) {
        throw new Error('learning: read at must be a finite epoch millisecond');
      }
      latestAt = Math.max(latestAt, r.at);
    }
    this.#windows.set(id, { id, reads: [...reads], latestAt });
  }

  /** A defensive snapshot of one window, or undefined if the id is unknown. */
  readWindow(id: string): ReadWindow | undefined {
    const w = this.#windows.get(id);
    if (w === undefined) return undefined;
    return Object.freeze({ ...w, reads: [...w.reads] });
  }

  /** Ingest a post-hoc verdict through gap 1's validated, append-only ledger. */
  recordFeedback(event: FeedbackEvent): AppendOutcome {
    return this.#ledger.tryAppend(event);
  }

  /**
   * Product-side adoption bridge (issue #1 gate 3, the eval→product last mile).
   *
   * A host that has just produced an answer and knows the turns shown to its
   * reader calls this instead of hand-building a `FeedbackEvent`. The loop
   * computes the deterministic adoption from `answer`/`turns`, maps it to a
   * validated signal, and records it through the same gap 1 ledger. The verdict
   * is a function of adoption ONLY: `AdoptionVerdictInput` has no `correct` or
   * ground-truth field, so the evaluator's label cannot enter the chain (the
   * circular argument `PREREG-LEARNING-LOOP-EFFECT.md` §2.1 rejects).
   *
   * Returns the `Adoption` so the host can attribute credit to the memory at
   * `bestTurnIndex`; a negative index means the answer was unattributed and a
   * neutral verdict carries no credit. A non-finite or out-of-range threshold
   * is rejected rather than silently defaulting.
   */
  recordAdoption(input: AdoptionInput, verdict: AdoptionVerdictInput): Adoption {
    const threshold = verdict.threshold === undefined ? 0.5 : verdict.threshold;
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      throw new Error('learning: adoption threshold must be a finite number in [0, 1]');
    }
    if (
      verdict.predictedScore !== undefined &&
      (!Number.isFinite(verdict.predictedScore) ||
        verdict.predictedScore < 0 ||
        verdict.predictedScore > 1)
    ) {
      throw new Error('learning: predictedScore must be a finite number in [0, 1]');
    }
    const adoption = adoptionOf(input);
    const signal = adoptionSignal(
      adoption.reason,
      adoption.score,
      input.turns.length > 0,
      threshold,
    );
    this.#ledger.tryAppend({
      id: verdict.id,
      memoryId: verdict.memoryId,
      signal,
      score: adoption.score,
      at: verdict.at,
      // The read-time prediction is the calibration/TD axis; adoption.score is
      // the post-hoc observation for provenance. Forwarding an explicit
      // undefined is forbidden by exactOptionalPropertyTypes, so omit it.
      ...(verdict.predictedScore === undefined ? {} : { predictedScore: verdict.predictedScore }),
      ...(verdict.weight === undefined ? {} : { weight: verdict.weight }),
      ...(verdict.taskId === undefined ? {} : { taskId: verdict.taskId }),
    });
    return adoption;
  }

  /**
   * Attribute every unsettled verdict to its read window and write the credit
   * into a caller-owned store. Idempotent: a verdict already settled is skipped
   * so a repeated call cannot drift a value.
   */
  settle(store: Map<string, MemoryValue>): SettlementReport {
    let processed = 0;
    let alreadySettled = 0;
    let unattributable = 0;
    let applied = 0;
    let clamped = 0;
    let skipped = 0;

    for (const event of this.#ledger.events()) {
      if (this.#settled.has(event.id)) {
        alreadySettled++;
        continue;
      }
      const window = this.#eligibleWindow(event);
      if (window === undefined) {
        unattributable++;
        // Leave the verdict pending, NOT permanently consumed. Arrival order is
        // not time order: a host may report the verdict before its read window
        // is flushed. #eligibleWindow already refuses any window whose latestAt
        // is after the verdict, so keeping this pending can never retroactively
        // capture a future window -- it only lets a time-valid window that is
        // registered later be attributed on a subsequent settle. Permanently
        // settling here would silently drop that credit (the root cause fixed
        // by the arrival-order regression test).
        continue;
      }
      // `#eligibleWindow` already required the target memory to be in the
      // window's reads, so the trace is guaranteed to contain it -- no second
      // membership check here (an unreachable branch would cost a test that
      // cannot enter it; §57.6).
      const trace = eligibilityTrace(window.reads, {
        lambda: this.#lambda,
        gamma: this.#gamma,
      });
      const credit = assignCredit(trace, feedbackDelta(event), { clamp: this.#clamp });
      const result = applyCredit(store, new Map(credit));
      applied += result.applied;
      clamped += result.clamped;
      skipped += result.skipped;
      processed++;
      this.#settled.add(event.id);
    }

    return { processed, alreadySettled, unattributable, applied, clamped, skipped };
  }

  /**
   * The most recent window whose latest read is at or before the verdict and
   * which actually read the verdict's memory. Time order, not arrival order.
   */
  #eligibleWindow(event: FeedbackEvent): ReadWindow | undefined {
    let best: ReadWindow | undefined;
    for (const window of this.#windows.values()) {
      if (window.latestAt > event.at) continue;
      if (!window.reads.some((r) => r.memoryId === event.memoryId)) continue;
      if (best === undefined || window.latestAt > best.latestAt) best = window;
    }
    return best;
  }

  /**
   * Fit the gap 3 abstention calibrator from labelled verdicts. Returns
   * undefined when no helpful/misled verdict exists -- no fabricated boundary.
   */
  calibrator(): Calibrator | undefined {
    const samples = feedbackToCalibrationSamples(this.#ledger.events());
    if (samples.length === 0) return undefined;
    return fitAbstentionCalibrator(samples);
  }

  /** Observable state for a host that reports what the loop did. */
  census(): LearningCensus {
    const feedback = this.#ledger.census();
    const labels = feedback.helpful + feedback.misled;
    return {
      windows: this.#windows.size,
      feedback,
      settled: this.#settled.size,
      calibrationLabels: labels,
    };
  }

  /**
   * Verifiable score provenance (issue #1 gate 3, host side).
   *
   * This is the one object in the product that can answer "did the host inject
   * a real post-hoc observation, or did it feed back the decision-time prior?"
   * without trusting a self-report: it owns both halves of the fact -- the
   * read-time utilities in `#windows` and the reported post-hoc scores in
   * `#ledger`. A runner that writes `scoreSource: "host-observed"` into a report
   * proves nothing; a loop whose labelled feedback actually diverges from what
   * the reader saw does. See `scoreProvenance` in cortex-core for the rule.
   *
   * Pure with respect to state: derives the census from current snapshots and
   * mutates nothing, so a host can call it before authorizing a paid run.
   */
  scoreProvenance(): ScoreProvenance {
    const reads: ReadEvent[] = [];
    for (const window of this.#windows.values()) reads.push(...window.reads);
    return scoreProvenance(this.#ledger.events(), reads);
  }
}
