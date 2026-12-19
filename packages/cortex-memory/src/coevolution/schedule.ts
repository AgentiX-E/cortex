/**
 * Alternating freeze schedule for co-evolution (CoEvo-Mem §3.5).
 *
 * The two learning processes — the route router and the memory bank — share the
 * exposure set as a coupling interface. Updating both on the same trajectory is
 * a moving target for both; the paper alternates whole phases with one side
 * frozen. This class only owns the phase clock. Time is an argument (`record(at)`),
 * never a wall-clock read, so a replay with the same timestamps produces the same
 * phase sequence.
 */

/** Which side of the loop is active for a query. */
export type CoevolutionPhase = 'router' | 'memory';

/** Options for {@link AlternatingSchedule}. */
export type AlternatingScheduleOptions = {
  /** Queries per phase. Positive integer; default 40. */
  readonly phaseLength?: number;
  /** First phase. Default `router` (a history-initialised router matches the paper). */
  readonly initial?: CoevolutionPhase;
};

/** Observable counters for one schedule. */
export type AlternatingScheduleCensus = {
  readonly phase: CoevolutionPhase;
  readonly phaseLength: number;
  readonly steps: number;
  readonly switches: number;
};

/** Strictly alternating router/memory phase clock. */
export class AlternatingSchedule {
  readonly #phaseLength: number;
  readonly #initial: CoevolutionPhase;
  #phase: CoevolutionPhase;
  #steps = 0;
  #switches = 0;
  #lastAt: number | undefined;

  constructor(options: AlternatingScheduleOptions = {}) {
    const phaseLength = options.phaseLength === undefined ? 40 : options.phaseLength;
    if (!Number.isInteger(phaseLength) || phaseLength <= 0) {
      throw new Error('coevolution: phaseLength must be a positive integer');
    }
    const initial = options.initial === undefined ? 'router' : options.initial;
    if (initial !== 'router' && initial !== 'memory') {
      throw new Error('coevolution: initial phase must be router | memory');
    }
    this.#phaseLength = phaseLength;
    this.#initial = initial;
    this.#phase = initial;
  }

  /** The phase the next `record` call will return. */
  phase(): CoevolutionPhase {
    return this.#phase;
  }

  /**
   * Advance by one query at injected epoch `at` and return the phase that applies
   * to it. Timestamps must be finite and non-decreasing; a replay of the same
   * timestamps produces the same sequence of phases.
   */
  record(at: number): CoevolutionPhase {
    if (!Number.isFinite(at)) {
      throw new Error('coevolution: schedule time must be a finite epoch millisecond');
    }
    if (this.#lastAt !== undefined && at < this.#lastAt) {
      throw new Error('coevolution: schedule time must be non-decreasing');
    }
    if (this.#steps > 0 && this.#steps % this.#phaseLength === 0) {
      this.#phase = this.#phase === 'router' ? 'memory' : 'router';
      this.#switches += 1;
    }
    this.#steps += 1;
    this.#lastAt = at;
    return this.#phase;
  }

  /** Reset to the initial phase with an empty clock. */
  reset(): void {
    this.#phase = this.#initial;
    this.#steps = 0;
    this.#switches = 0;
    this.#lastAt = undefined;
  }

  census(): AlternatingScheduleCensus {
    return {
      phase: this.#phase,
      phaseLength: this.#phaseLength,
      steps: this.#steps,
      switches: this.#switches,
    };
  }
}
