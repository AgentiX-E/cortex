/**
 * Gated residual router over a caller-supplied route prior (CoEvo-Mem §3.2).
 *
 * The frozen LLM (or any heuristic) supplies a prior `p0` over channels; this
 * class learns only a per-key residual logit `θ`:
 *
 *   π = softmax(log p0 + θ)
 *
 * with three guards that the synthetic ablation showed matter:
 *
 *   1. **Score-function update** — retrieval is discrete, so the update uses
 *      `advantage · (1{sampled = c} - π_c)` with an EMA baseline instead of a gradient.
 *   2. **KL projection** — `KL(π ‖ p0) <= klBound` is enforced by scaling θ whenever a
 *      step would leave the ball, so the residual can never drift into a different
 *      router than the prior it corrects.
 *   3. **Confidence gate** — an update is skipped when the prior is already confident
 *      and the advantage is below `advantageFloor`; this is where an unconditional
 *      online learner was observed to be harmful.
 *
 * All inputs are validated and all randomness (the sampled channel) is supplied by
 * the caller, so the router is deterministic under replay.
 */
import { kullbackLeibler, softmaxDistribution } from '@agentix-e/cortex-core';

/** Options for {@link GatedResidualRouter}. */
export type GatedResidualRouterOptions = {
  /** Number of channels. Integer >= 2; default 3. */
  readonly channels?: number;
  /** Score-function step size. Finite > 0; default 0.8. */
  readonly learningRate?: number;
  /** KL ball radius around the prior. Finite > 0; default 0.35. */
  readonly klBound?: number;
  /** EMA retention for the reward baseline in (0, 1]; default 0.9. */
  readonly emaRetention?: number;
  /** Prior max probability below which the gate is open regardless of advantage; default 1. */
  readonly confidenceFloor?: number;
  /** Absolute advantage at or above which the gate is open; default 0. */
  readonly advantageFloor?: number;
  /** Weight of the policy mean in the mixed retrieval weights; default 0.3. */
  readonly meanMix?: number;
  /** Initial reward baseline in [0, 1]; default 0.5. */
  readonly initialBaseline?: number;
};

/** What one update decided. */
export type RouterUpdate = {
  readonly updated: boolean;
  readonly reason: 'updated' | 'kl-projected' | 'gate-closed';
  readonly probabilities: readonly number[];
  readonly kl: number;
};

/** Observable counters for the router. */
export type RouterCensus = {
  readonly updates: number;
  readonly skipped: number;
  readonly projected: number;
  readonly keys: number;
  readonly lastKl: number;
};

function requirePrior(prior: readonly number[], channels: number): number[] {
  if (prior.length !== channels) {
    throw new Error(`coevolution: prior must have ${channels} entries`);
  }
  let total = 0;
  for (const value of prior) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error('coevolution: prior entries must be finite and >= 0');
    }
    total += value;
  }
  if (total <= 0) {
    throw new Error('coevolution: prior must have positive mass');
  }
  return prior.map((value) => value / total);
}

/** Per-key residual logit router with KL projection and a confidence gate. */
export class GatedResidualRouter {
  readonly #channels: number;
  readonly #learningRate: number;
  readonly #klBound: number;
  readonly #emaRetention: number;
  readonly #confidenceFloor: number;
  readonly #advantageFloor: number;
  readonly #meanMix: number;
  readonly #initialBaseline: number;
  readonly #rows = new Map<string, number[]>();
  readonly #baselines = new Map<string, number>();
  #updates = 0;
  #skipped = 0;
  #projected = 0;
  #lastKl = 0;

  constructor(options: GatedResidualRouterOptions = {}) {
    const channels = options.channels === undefined ? 3 : options.channels;
    if (!Number.isInteger(channels) || channels < 2) {
      throw new Error('coevolution: channels must be an integer >= 2');
    }
    this.#channels = channels;
    const learningRate = options.learningRate === undefined ? 0.8 : options.learningRate;
    if (!Number.isFinite(learningRate) || learningRate <= 0) {
      throw new Error('coevolution: learningRate must be a finite positive number');
    }
    this.#learningRate = learningRate;
    const klBound = options.klBound === undefined ? 0.35 : options.klBound;
    if (!Number.isFinite(klBound) || klBound <= 0) {
      throw new Error('coevolution: klBound must be a finite positive number');
    }
    this.#klBound = klBound;
    const emaRetention = options.emaRetention === undefined ? 0.9 : options.emaRetention;
    if (!Number.isFinite(emaRetention) || emaRetention <= 0 || emaRetention > 1) {
      throw new Error('coevolution: emaRetention must be in (0, 1]');
    }
    this.#emaRetention = emaRetention;
    const confidenceFloor = options.confidenceFloor === undefined ? 1 : options.confidenceFloor;
    if (!Number.isFinite(confidenceFloor) || confidenceFloor <= 0 || confidenceFloor > 1) {
      throw new Error('coevolution: confidenceFloor must be in (0, 1]');
    }
    this.#confidenceFloor = confidenceFloor;
    const advantageFloor = options.advantageFloor === undefined ? 0 : options.advantageFloor;
    if (!Number.isFinite(advantageFloor) || advantageFloor < 0) {
      throw new Error('coevolution: advantageFloor must be finite and >= 0');
    }
    this.#advantageFloor = advantageFloor;
    const meanMix = options.meanMix === undefined ? 0.3 : options.meanMix;
    if (!Number.isFinite(meanMix) || meanMix <= 0 || meanMix > 1) {
      throw new Error('coevolution: meanMix must be in (0, 1]');
    }
    this.#meanMix = meanMix;
    const initialBaseline = options.initialBaseline === undefined ? 0.5 : options.initialBaseline;
    if (!Number.isFinite(initialBaseline) || initialBaseline < 0 || initialBaseline > 1) {
      throw new Error('coevolution: initialBaseline must be in [0, 1]');
    }
    this.#initialBaseline = initialBaseline;
  }

  #row(key: string): number[] {
    let row = this.#rows.get(key);
    if (row === undefined) {
      row = new Array<number>(this.#channels).fill(0);
      this.#rows.set(key, row);
    }
    return row;
  }

  #baseline(key: string): number {
    return this.#baselines.get(key) ?? this.#initialBaseline;
  }

  /** Policy probabilities for `prior` under the key's learned residual. */
  probabilities(prior: readonly number[], key = 'global'): number[] {
    if (key.trim().length === 0) {
      throw new Error('coevolution: router key must be a non-empty string');
    }
    const base = requirePrior(prior, this.#channels);
    const row = this.#row(key);
    const logits = base.map((value, index) => Math.log(value) + (row[index] as number));
    return softmaxDistribution(logits);
  }

  /** Mixed retrieval weights: `(1 - meanMix) * onehot(sampled) + meanMix * π`. */
  weights(prior: readonly number[], key: string, sampled: number): readonly number[] {
    if (!Number.isInteger(sampled) || sampled < 0 || sampled >= this.#channels) {
      throw new Error(
        `coevolution: sampled channel must be an integer in [0, ${this.#channels - 1}]`,
      );
    }
    const probabilities = this.probabilities(prior, key);
    return probabilities.map(
      (probability, index) =>
        this.#meanMix * probability + (index === sampled ? 1 - this.#meanMix : 0),
    );
  }

  /** One score-function step with the EMA baseline, KL projection and gate. */
  update(input: {
    readonly prior: readonly number[];
    readonly key?: string;
    readonly sampled: number;
    readonly reward: number;
  }): RouterUpdate {
    const key = input.key === undefined ? 'global' : input.key;
    if (!Number.isInteger(input.sampled) || input.sampled < 0 || input.sampled >= this.#channels) {
      throw new Error(
        `coevolution: sampled channel must be an integer in [0, ${this.#channels - 1}]`,
      );
    }
    if (!Number.isFinite(input.reward) || input.reward < 0 || input.reward > 1) {
      throw new Error('coevolution: reward must be a finite number in [0, 1]');
    }
    const base = requirePrior(input.prior, this.#channels);
    const row = this.#row(key);
    const logits = base.map((value, index) => Math.log(value) + (row[index] as number));
    const probabilities = softmaxDistribution(logits);
    const baseline = this.#baseline(key);
    const advantage = input.reward - baseline;
    this.#baselines.set(
      key,
      this.#emaRetention * baseline + (1 - this.#emaRetention) * input.reward,
    );
    const confident = Math.max(...base) >= this.#confidenceFloor;
    const gateOpen = !confident || Math.abs(advantage) >= this.#advantageFloor;
    if (!gateOpen) {
      this.#skipped += 1;
      return { updated: false, reason: 'gate-closed', probabilities, kl: this.#lastKl };
    }
    const candidate = row.map((theta, index) => {
      const gradient = (index === input.sampled ? 1 : 0) - (probabilities[index] as number);
      return theta + this.#learningRate * advantage * gradient;
    });
    const candidateLogits = base.map(
      (value, index) => Math.log(value) + (candidate[index] as number),
    );
    const candidateProbabilities = softmaxDistribution(candidateLogits);
    const kl = kullbackLeibler(candidateProbabilities, base);
    let reason: RouterUpdate['reason'] = 'updated';
    let next = candidate;
    if (kl > this.#klBound) {
      const scale = Math.sqrt(this.#klBound / kl);
      next = candidate.map((theta) => theta * scale);
      reason = 'kl-projected';
      this.#projected += 1;
    }
    for (let index = 0; index < this.#channels; index += 1) {
      row[index] = next[index] as number;
    }
    this.#updates += 1;
    this.#lastKl = kl;
    const updatedLogits = base.map((value, index) => Math.log(value) + (row[index] as number));
    return {
      updated: true,
      reason,
      probabilities: softmaxDistribution(updatedLogits),
      kl,
    };
  }

  census(): RouterCensus {
    return {
      updates: this.#updates,
      skipped: this.#skipped,
      projected: this.#projected,
      keys: this.#rows.size,
      lastKl: this.#lastKl,
    };
  }
}
