/**
 * Downstream feedback ingestion (issue #1, gap 1).
 *
 * The triage queue curates writes at admission time, but nothing until this
 * module carried a *post-hoc* signal from the task that consumed a memory back
 * to the store: "this item helped" / "this item misled". Without such a signal
 * gap 2 (credit assignment) has no input and gap 3 (abstention calibration) has
 * no labels. This is the append-only event that starts that chain.
 *
 * Every field that can silently corrupt a downstream value is validated at the
 * boundary rather than assumed: a NaN weight would turn a memory's credit into
 * NaN and stick there through every later update (the same class of defect as
 * §236.70-73), and a duplicate delivery would overwrite the first verdict in a
 * naive `Map.set`. Both are refused here, loudly, so the ledger can only hold
 * honest signal.
 *
 * The module is additive: it introduces no caller-facing change to the value
 * layer. `feedbackToCalibrationSamples` and `fitFeedbackCalibrator` give gap 1
 * a direct, testable bridge to the calibration built in gap 3, so the two ends
 * of the issue's chain are connected even before full TD(lambda) credit exists.
 */
import { fitAbstentionCalibrator, type Calibrator } from '../value/calibration.js';
import type { CalibrationSample, FitOptions } from '../math/platt.js';

/** The consumer's post-hoc verdict on a memory it read. */
export type FeedbackSignal = 'helpful' | 'misled' | 'neutral';

/**
 * One immutable feedback event. `score` is the utility the reader actually saw
 * (so it can label a calibration sample); `weight` is the strength of the
 * verdict in [0, 1]; `at` is the caller's injected epoch millisecond, never a
 * `Date.now()` read, for replay determinism.
 */
export type FeedbackEvent = {
  /** Stable idempotency key; a redelivery with the same id is a duplicate. */
  readonly id: string;
  /** The memory item the signal is about. */
  readonly memoryId: string;
  readonly signal: FeedbackSignal;
  /**
   * Post-hoc observation, in [0, 1]: the utility the consuming host actually
   * observed after the task (e.g. adoption coverage). This is the provenance
   * axis -- compared against `ReadEvent.score` to prove an external signal
   * entered the chain. New hosts should also supply `predictedScore`; when it
   * is absent, legacy behavior uses this field for calibration and TD credit.
   */
  readonly score: number;
  /**
   * The read-time utility the machine predicted, in [0, 1]: the same domain as
   * the value `decideRetrievalCalibrated` scores at decision time. Platt
   * calibration fits on this axis and the TD error uses it as its baseline, so
   * fitting and deciding stay on the same scale. Optional for backward
   * compatibility; `feedbackToCalibrationSamples` and `feedbackDelta` fall back
   * to `score` when it is absent.
   */
  readonly predictedScore?: number;
  /** Verdict strength in [0, 1]; omitted means 1. */
  readonly weight?: number;
  readonly at: number;
  /** Provenance: the consuming task that reported the verdict. */
  readonly taskId?: string;
};

/** A stored, normalised event: weight is always present and finite. */
type StoredFeedback = FeedbackEvent & { readonly weight: number };

/** Distinguishable so `tryAppend` can report a duplicate without string matching. */
class DuplicateFeedbackError extends Error {
  constructor(id: string) {
    super(`feedback: duplicate event id ${JSON.stringify(id)}`);
    this.name = 'DuplicateFeedbackError';
  }
}

function requireNonEmpty(value: string | undefined, name: string): void {
  if (!value || value.trim().length === 0) {
    throw new Error(`feedback: ${name} must be a non-empty string`);
  }
}

/** An optional read-time utility must obey the same [0, 1] contract as score. */
function validatePredictedScore(value: number | undefined): void {
  if (value === undefined) return;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`feedback: predictedScore must be a finite number in [0, 1]`);
  }
}

/** Validate and normalise an event, throwing with the offending field named. */
function normalise(raw: FeedbackEvent): StoredFeedback {
  requireNonEmpty(raw.id, 'id');
  requireNonEmpty(raw.memoryId, 'memoryId');
  if (raw.signal !== 'helpful' && raw.signal !== 'misled' && raw.signal !== 'neutral') {
    throw new Error(`feedback: signal must be helpful | misled | neutral`);
  }
  if (!Number.isFinite(raw.score) || raw.score < 0 || raw.score > 1) {
    throw new Error(`feedback: score must be a finite number in [0, 1]`);
  }
  validatePredictedScore(raw.predictedScore);
  const weight = raw.weight === undefined ? 1 : raw.weight;
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
    throw new Error(`feedback: weight must be a finite number in [0, 1]`);
  }
  if (!Number.isFinite(raw.at)) {
    throw new Error(`feedback: at must be a finite epoch millisecond`);
  }
  if (raw.taskId !== undefined && raw.taskId.trim().length === 0) {
    throw new Error(`feedback: taskId must be a non-empty string when provided`);
  }
  return Object.freeze({ ...raw, weight }) as StoredFeedback;
}

/**
 * Validate a single event for the host-facing projections. `normalise` already
 * guards every event entering the ledger, but `aggregateCredit` and
 * `feedbackToCalibrationSamples` are barrel-exported pure functions that accept
 * a public `FeedbackEvent[]` directly. A host can build such an array from JSON
 * or deserialisation, bypassing the ledger; TypeScript cannot exclude NaN at
 * runtime, so an unvalidated weight would silently become a NaN credit that
 * sticks through every later value update -- the exact failure this module
 * exists to prevent (see the defect-class section above), already guarded in
 * gap 2's `feedbackDelta`. These projections must agree with that discipline.
 */
function validateProjectionEvent(raw: FeedbackEvent): void {
  requireNonEmpty(raw.id, 'id');
  requireNonEmpty(raw.memoryId, 'memoryId');
  if (raw.signal !== 'helpful' && raw.signal !== 'misled' && raw.signal !== 'neutral') {
    throw new Error(`feedback: signal must be helpful | misled | neutral`);
  }
  if (!Number.isFinite(raw.score) || raw.score < 0 || raw.score > 1) {
    throw new Error(`feedback: score must be a finite number in [0, 1]`);
  }
  validatePredictedScore(raw.predictedScore);
  const weight = raw.weight === undefined ? 1 : raw.weight;
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) {
    throw new Error(`feedback: weight must be a finite number in [0, 1]`);
  }
  if (!Number.isFinite(raw.at)) {
    throw new Error(`feedback: at must be a finite epoch millisecond`);
  }
}

export type AppendOutcome =
  | { readonly ok: true; readonly event: StoredFeedback }
  | {
      readonly ok: false;
      readonly reason: 'duplicate' | 'invalid';
      readonly detail: string;
    };

export type FeedbackCensus = {
  accepted: number;
  duplicates: number;
  invalid: number;
  helpful: number;
  misled: number;
  neutral: number;
};

/** An append-only, validated store of post-hoc signals. */
export class FeedbackLedger {
  readonly #byId = new Map<string, StoredFeedback>();
  readonly #byMemory = new Map<string, StoredFeedback[]>();
  readonly #ordered: StoredFeedback[] = [];
  #duplicates = 0;
  #invalid = 0;

  /** Append a validated event. Throws on malformed input or a duplicate id. */
  append(raw: FeedbackEvent): StoredFeedback {
    const event = normalise(raw);
    if (this.#byId.has(event.id)) {
      throw new DuplicateFeedbackError(event.id);
    }
    this.#byId.set(event.id, event);
    let group = this.#byMemory.get(event.memoryId);
    if (group === undefined) {
      group = [];
      this.#byMemory.set(event.memoryId, group);
    }
    group.push(event);
    this.#ordered.push(event);
    return event;
  }

  /** Append without throwing: untrusted streams get a reason and a census bump. */
  tryAppend(raw: FeedbackEvent): AppendOutcome {
    try {
      return { ok: true, event: this.append(raw) };
    } catch (error) {
      const duplicate = error instanceof DuplicateFeedbackError;
      if (duplicate) this.#duplicates++;
      else this.#invalid++;
      return {
        ok: false,
        reason: duplicate ? 'duplicate' : 'invalid',
        // append() only ever throws Error instances (normalise / duplicate), so
        // the narrowing is total and there is no non-Error fallback branch.
        detail: (error as Error).message,
      };
    }
  }

  byId(id: string): FeedbackEvent | undefined {
    return this.#byId.get(id);
  }

  /** A defensive snapshot: mutating the returned array cannot change the store. */
  byMemory(memoryId: string): readonly FeedbackEvent[] {
    const group = this.#byMemory.get(memoryId);
    return group === undefined ? [] : [...group];
  }

  /** A defensive snapshot of every event in append order. */
  events(): readonly FeedbackEvent[] {
    return [...this.#ordered];
  }

  get size(): number {
    return this.#ordered.length;
  }

  census(): FeedbackCensus {
    let helpful = 0;
    let misled = 0;
    let neutral = 0;
    for (const event of this.#ordered) {
      if (event.signal === 'helpful') helpful++;
      else if (event.signal === 'misled') misled++;
      else neutral++;
    }
    return {
      accepted: this.#ordered.length,
      duplicates: this.#duplicates,
      invalid: this.#invalid,
      helpful,
      misled,
      neutral,
    };
  }
}

/** Signed, weighted credit: helpful adds, misled subtracts, neutral is inert. */
export function aggregateCredit(events: readonly FeedbackEvent[]): Map<string, number> {
  const credit = new Map<string, number>();
  for (const event of events) {
    validateProjectionEvent(event);
    const weight = event.weight ?? 1;
    const signed = event.signal === 'helpful' ? weight : event.signal === 'misled' ? -weight : 0;
    credit.set(event.memoryId, (credit.get(event.memoryId) ?? 0) + signed);
  }
  return credit;
}

/**
 * Project helpful/misled into labelled calibration samples; neutral has no label.
 *
 * The sample's x-axis is the read-time utility (`predictedScore` when the host
 * supplies one, else the legacy `score`), because that is the same domain the
 * decision path feeds to `decideRetrievalCalibrated`. Fitting on the post-hoc
 * `score` while deciding on read-time utility would put the two ends of the
 * calibrator on different axes and silently invalidate the fitted boundary.
 */
export function feedbackToCalibrationSamples(
  events: readonly FeedbackEvent[],
): CalibrationSample[] {
  const samples: CalibrationSample[] = [];
  for (const event of events) {
    validateProjectionEvent(event);
    if (event.signal === 'neutral') continue;
    const axis = event.predictedScore ?? event.score;
    samples.push({ score: axis, label: event.signal === 'helpful' });
  }
  return samples;
}

/** Fit the gap 3 abstention calibrator straight from labelled feedback. */
export function fitFeedbackCalibrator(
  events: readonly FeedbackEvent[],
  options?: FitOptions,
): Calibrator {
  return fitAbstentionCalibrator(feedbackToCalibrationSamples(events), options);
}
