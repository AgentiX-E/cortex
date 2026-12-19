/**
 * Fixed-slot recurrent archive (the RecMem-style compression component).
 *
 * ## What this is, and what it is not
 *
 * A streaming compressor that turns an arbitrarily long sequence of unit ids into a
 * **constant-size** state: `slots × dimensions` floats plus a ring of the most recent
 * `recentCapacity` ids. The state size and the decoder token count do not depend on how
 * many units have been observed, which is the architectural guarantee RecMem relies on
 * (arXiv:2611.17921 §3). It is exposed as an opt-in building block: nothing in the
 * default read path constructs one, so enabling it cannot change any archived answer.
 *
 * The update follows the paper's slot-wise forget gate over a mask-aware segment mean:
 *
 *   mean   = count(unit) / length                       (segment embedding)
 *   g_j    = sigmoid(W_g[j] · mean - gateBias)          (one scalar per slot)
 *   M_j   <- g_j * M_j + (1 - g_j) * prod_j(mean)
 *   M_j   <- M_j * min(1, normCap / ||M_j||_2)           (per-slot norm projection)
 *
 * `W_g` is a deterministic sinusoidal projection. The paper trains it; a library cannot
 * assume a training loop, so the default projection is fixed and the projection can be
 * replaced through {@link RecurrentArchiveOptions.gateWeights} by a caller that has one.
 * A padding-only segment (empty array) is a no-op, as in the paper.
 *
 * ## Why unit ids and not embeddings
 *
 * The core package is zero-I/O and model-agnostic: an embedding is a provider's output,
 * while a unit id is the discrete symbol the rest of this package already uses for
 * tokens. Callers that hold embeddings can discretise or use the gateWeights hook; the
 * state arithmetic is identical either way.
 */

/** Options for {@link RecurrentArchive}. All fields are optional and validated. */
export type RecurrentArchiveOptions = {
  /** Number of memory slots. Positive integer; default 16. */
  readonly slots?: number;
  /** Dimensionality of a slot vector (also the number of distinct unit ids). Default 20. */
  readonly dimensions?: number;
  /** Recent-suffix capacity in units. Non-negative integer; default 200. */
  readonly recentCapacity?: number;
  /** Norm radius each slot is projected into. Finite and positive; default 10. */
  readonly normCap?: number;
  /** Bias subtracted inside the gate sigmoid. Finite; default 0.5. */
  readonly gateBias?: number;
  /** Weight of the slot read in {@link RecurrentArchive.logits}. Finite >= 0; default 4. */
  readonly slotWeight?: number;
  /** Weight of the recent-suffix counts in {@link RecurrentArchive.logits}. Finite >= 0; default 0.25. */
  readonly recentWeight?: number;
  /**
   * Optional gate projection `W_g[i][d]`, shape `slots × dimensions`. When omitted the
   * deterministic sinusoidal projection is used. Supplied values must be finite and match
   * the configured shape.
   */
  readonly gateWeights?: readonly (readonly number[])[];
};

/** Operator precedence the archive enforces without a caller having to remember it. */
const ENTROPY_OFFSET = 1.7;
const ENTROPY_STEP = 0.31;

function positiveInteger(name: string, value: number, fallback: number): number {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error(`archive: ${name} must be a positive integer`);
  }
  return resolved;
}

function nonNegativeInteger(name: string, value: number, fallback: number): number {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isInteger(resolved) || resolved < 0) {
    throw new Error(`archive: ${name} must be a non-negative integer`);
  }
  return resolved;
}

function finiteNumber(name: string, value: number, fallback: number): number {
  const resolved = value === undefined ? fallback : value;
  if (!Number.isFinite(resolved)) {
    throw new Error(`archive: ${name} must be a finite number`);
  }
  return resolved;
}

function nonNegative(name: string, value: number, fallback: number): number {
  const resolved = finiteNumber(name, value, fallback);
  if (resolved < 0) {
    throw new Error(`archive: ${name} must be >= 0`);
  }
  return resolved;
}

/** The sinusoidal default gate projection for a `slots × dimensions` shape. */
function defaultGateWeights(slots: number, dimensions: number): number[][] {
  const rows: number[][] = [];
  for (let slot = 0; slot < slots; slot += 1) {
    const row: number[] = [];
    for (let dim = 0; dim < dimensions; dim += 1) {
      row.push(Math.sin((slot + 1) * ENTROPY_OFFSET + (dim + 1) * ENTROPY_STEP));
    }
    rows.push(row);
  }
  return rows;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Fixed-slot recurrent memory with a slot-wise forget gate. */
export class RecurrentArchive {
  readonly #slots: number;
  readonly #dimensions: number;
  readonly #recentCapacity: number;
  readonly #normCap: number;
  readonly #gateBias: number;
  readonly #slotWeight: number;
  readonly #recentWeight: number;
  readonly #gateWeights: readonly (readonly number[])[];
  #matrix: number[][];
  #recent: number[] = [];
  #updates = 0;

  constructor(options: RecurrentArchiveOptions = {}) {
    this.#slots = positiveInteger('slots', options.slots as number, 16);
    this.#dimensions = positiveInteger('dimensions', options.dimensions as number, 20);
    this.#recentCapacity = nonNegativeInteger(
      'recentCapacity',
      options.recentCapacity as number,
      200,
    );
    this.#normCap = finiteNumber('normCap', options.normCap as number, 10);
    if (this.#normCap <= 0) {
      throw new Error('archive: normCap must be > 0');
    }
    this.#gateBias = finiteNumber('gateBias', options.gateBias as number, 0.5);
    this.#slotWeight = nonNegative('slotWeight', options.slotWeight as number, 4);
    this.#recentWeight = nonNegative('recentWeight', options.recentWeight as number, 0.25);
    if (options.gateWeights === undefined) {
      this.#gateWeights = defaultGateWeights(this.#slots, this.#dimensions);
    } else {
      if (options.gateWeights.length !== this.#slots) {
        throw new Error('archive: gateWeights must have one row per slot');
      }
      for (const row of options.gateWeights) {
        if (row.length !== this.#dimensions) {
          throw new Error('archive: gateWeights row must have one entry per dimension');
        }
        for (const value of row) {
          if (!Number.isFinite(value)) {
            throw new Error('archive: gateWeights entries must be finite');
          }
        }
      }
      this.#gateWeights = options.gateWeights;
    }
    this.#matrix = Array.from({ length: this.#slots }, () =>
      new Array<number>(this.#dimensions).fill(0),
    );
  }

  get slotCount(): number {
    return this.#slots;
  }

  get dimensions(): number {
    return this.#dimensions;
  }

  get recentCapacity(): number {
    return this.#recentCapacity;
  }

  get updateCount(): number {
    return this.#updates;
  }

  /** Validates a unit id against the configured alphabet. */
  #requireUnit(unit: number): void {
    if (!Number.isInteger(unit) || unit < 0 || unit >= this.#dimensions) {
      throw new Error(`archive: unit ${String(unit)} is outside [0, ${this.#dimensions - 1}]`);
    }
  }

  /**
   * Fold one segment into the slot matrix. Returns `false` for a padding-only
   * (empty) segment, which is a no-op by construction; `true` when state moved.
   */
  update(segment: readonly number[]): boolean {
    if (segment.length === 0) return false;
    const mean = new Array<number>(this.#dimensions).fill(0);
    for (const unit of segment) {
      this.#requireUnit(unit);
      const slot = mean[unit] as number;
      mean[unit] = slot + 1 / segment.length;
    }
    const next = new Array<number>(this.#dimensions).fill(0);
    for (let slot = 0; slot < this.#slots; slot += 1) {
      const weights = this.#gateWeights[slot] as readonly number[];
      let z = 0;
      for (let dim = 0; dim < this.#dimensions; dim += 1) {
        z += (weights[dim] as number) * (mean[dim] as number);
      }
      const gate = sigmoid(z - this.#gateBias);
      const row = this.#matrix[slot] as number[];
      let norm = 0;
      for (let dim = 0; dim < this.#dimensions; dim += 1) {
        const blended = gate * (row[dim] as number) + (1 - gate) * (mean[dim] as number);
        next[dim] = blended;
        norm += blended * blended;
      }
      const magnitude = Math.sqrt(norm);
      const scale = magnitude > this.#normCap ? this.#normCap / magnitude : 1;
      for (let dim = 0; dim < this.#dimensions; dim += 1) {
        row[dim] = (next[dim] as number) * scale;
      }
    }
    this.#updates += 1;
    return true;
  }

  /** Replace the recent suffix with the last `recentCapacity` units of `units`. */
  pushRecent(units: readonly number[]): void {
    for (const unit of units) this.#requireUnit(unit);
    if (this.#recentCapacity === 0) {
      this.#recent = [];
      return;
    }
    this.#recent = units.slice(Math.max(0, units.length - this.#recentCapacity));
  }

  /** The recent suffix, as a copy so a caller cannot mutate internal state. */
  recentSuffix(): readonly number[] {
    return [...this.#recent];
  }

  /** The slot matrix, as a deep copy. */
  slots(): readonly (readonly number[])[] {
    return this.#matrix.map((row) => [...row]);
  }

  /**
   * Topic logits for a query unit: slots near the query are weighted by
   * `exp(2 · M_j[query])`, and the recent suffix contributes its counts at
   * `recentWeight`. `slotWeight` scales the slot read relative to the suffix.
   */
  logits(queryUnit: number): number[] {
    this.#requireUnit(queryUnit);
    const out = new Array<number>(this.#dimensions).fill(0);
    for (let slot = 0; slot < this.#slots; slot += 1) {
      const row = this.#matrix[slot] as number[];
      const weight = this.#slotWeight * Math.exp(2 * (row[queryUnit] as number));
      for (let dim = 0; dim < this.#dimensions; dim += 1) {
        const current = out[dim] as number;
        out[dim] = current + weight * (row[dim] as number);
      }
    }
    for (const unit of this.#recent) {
      const current = out[unit] as number;
      out[unit] = current + this.#recentWeight;
    }
    return out;
  }

  /** Bytes a serialized state occupies: slots, recent suffix and a 16-byte header. */
  stateBytes(): number {
    return this.#slots * this.#dimensions * 4 + this.#recentCapacity * 4 + 16;
  }

  /** Decoder context length this archive consumes: one token per slot plus the suffix. */
  decoderTokens(): number {
    return this.#slots + this.#recentCapacity;
  }

  /** A deep copy, including the gate projection and the recent suffix. */
  clone(): RecurrentArchive {
    const copy = new RecurrentArchive({
      slots: this.#slots,
      dimensions: this.#dimensions,
      recentCapacity: this.#recentCapacity,
      normCap: this.#normCap,
      gateBias: this.#gateBias,
      slotWeight: this.#slotWeight,
      recentWeight: this.#recentWeight,
      gateWeights: this.#gateWeights,
    });
    copy.#matrix = this.#matrix.map((row) => [...row]);
    copy.#recent = [...this.#recent];
    copy.#updates = this.#updates;
    return copy;
  }

  /** Clear all slots, the suffix and the update counter. */
  reset(): void {
    this.#matrix = Array.from({ length: this.#slots }, () =>
      new Array<number>(this.#dimensions).fill(0),
    );
    this.#recent = [];
    this.#updates = 0;
  }

  /**
   * Blend this state with another state of the same shape: `M <- (1-γ)M + γ·other`.
   * The alignment step of stream-consistency; `gamma` must be in [0, 1].
   */
  blendWith(other: RecurrentArchive, gamma: number): void {
    if (other.#slots !== this.#slots || other.#dimensions !== this.#dimensions) {
      throw new Error('archive: blendWith requires an archive of the same shape');
    }
    if (!Number.isFinite(gamma) || gamma < 0 || gamma > 1) {
      throw new Error('archive: blend gamma must be a finite number in [0, 1]');
    }
    for (let slot = 0; slot < this.#slots; slot += 1) {
      const mine = this.#matrix[slot] as number[];
      const theirs = other.#matrix[slot] as number[];
      for (let dim = 0; dim < this.#dimensions; dim += 1) {
        mine[dim] = (1 - gamma) * (mine[dim] as number) + gamma * (theirs[dim] as number);
      }
    }
  }
}
