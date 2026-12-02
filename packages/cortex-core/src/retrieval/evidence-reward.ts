/**
 * Evidence-grounded retrieval reward and the GRPO group-relative advantage,
 * the provider-agnostic arithmetic core of HORMA (Hsu et al., arXiv:2606.11680,
 * 2026). HORMA trains a lightweight retrieval agent with an auxiliary reward
 * that measures overlap between the retrieved context C_t and the task's
 * ground-truth evidence E, decoupled from downstream answer quality:
 *
 *     J(C_t, E) = |C_t INTERSECT E| / |C_t UNION E|                (eq. 7)
 *
 * This is the exact, side-effect-free part: the caller supplies already
 * normalised evidence units (fact ids, hashes, claims), so the module needs no
 * LLM, no clock and no network. It is the reward a deployment uses to score a
 * retriever offline or to train one, not a claim about Cortex's published
 * accuracy -- no result here is mixed into the 93.40% headline.
 *
 * Guards that are load-bearing: when C and E are both empty the union is zero
 * and |C∩E|/|C∪E| is 0/0 -- a naive division yields NaN that then survives every
 * comparison. We define the vacuous match as J=1 (nothing required, nothing
 * retrieved: no miss and no noise). Precision/recall divide by |C|/|E| and need
 * the same vacuous treatment. GRPO divides by the group standard deviation,
 * which is zero when all rewards tie; an epsilon floor collapses that case to
 * zero advantage instead of Infinity.
 */

export type RetrievalReward = Readonly<{
  /** J(C,E) in [0,1]; 1 when both sets are empty (vacuous match). */
  jaccard: number;
  /** |C∩E|/|C| in [0,1]; 1 when C is empty (no retrieved noise). */
  precision: number;
  /** |C∩E|/|E| in [0,1]; 1 when E is empty (nothing required). */
  recall: number;
  /** |C∩E|. */
  intersection: number;
  /** |C∪E|. */
  union: number;
}>;

export type StopState = Readonly<{
  /** Current evidence recall in [0,1]. */
  coverage: number;
  /** Jaccard delta from the most recent select action. */
  marginalGain: number;
  /** Number of select actions taken so far. */
  selectsUsed: number;
}>;

export type StopPolicy = Readonly<{
  /** coverage >= this => sufficient evidence, in [0,1]. */
  sufficiency: number;
  /** marginalGain <= this => diminishing returns, stop selecting. */
  minMarginalGain: number;
  /** selectsUsed >= this => selection budget exhausted. */
  maxSelects: number;
}>;

export type StopDecision = Readonly<{
  done: boolean;
  reason: 'sufficient' | 'diminishing-returns' | 'budget-exhausted' | 'continue';
}>;

function requireFinite(value: number | undefined, field: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new TypeError(`${field} must be finite, got ${String(value)}`);
  }
  return value;
}

/**
 * Evidence-grounded retrieval reward (eq. 7). Intersect the two caller-supplied
 * unit sets and report Jaccard overlap plus its precision/recall decomposition.
 * Vacuous cases are resolved explicitly: both empty => perfect match (J=1);
 * empty C with non-empty E => no retrieved noise (P=1) but all evidence missed
 * (R=0); non-empty C with empty E => perfect vacuous coverage (R=1) but all
 * retrieved units are noise (P=0). Never divides by zero.
 */
export function evidenceRetrievalReward(
  retrieved: ReadonlySet<string>,
  evidence: ReadonlySet<string>,
): RetrievalReward {
  let intersection = 0;
  for (const unit of retrieved) if (evidence.has(unit)) intersection++;
  const union = retrieved.size + evidence.size - intersection;

  const jaccard = union === 0 ? 1 : intersection / union;
  const precision = retrieved.size === 0 ? 1 : intersection / retrieved.size;
  const recall = evidence.size === 0 ? 1 : intersection / evidence.size;
  return { jaccard, precision, recall, intersection, union };
}

/**
 * Marginal Jaccard gain from one `select`: J(C∪{candidate}, E) - J(C, E).
 * Positive when the candidate is new evidence; negative when it is irrelevant
 * (adds union without adding intersection); exactly zero when already present,
 * so duplicate selects carry no reward. The retrieved set is never mutated.
 */
export function marginalRetrievalReward(
  retrieved: ReadonlySet<string>,
  candidate: string,
  evidence: ReadonlySet<string>,
): number {
  const before = evidenceRetrievalReward(retrieved, evidence).jaccard;
  if (retrieved.has(candidate)) return 0;
  const augmented = new Set(retrieved);
  augmented.add(candidate);
  const after = evidenceRetrievalReward(augmented, evidence).jaccard;
  return after - before;
}

/**
 * The `done` decision for HORMA's select/done action space: stop once evidence
 * is sufficient, once the last select stopped paying, or once the selection
 * budget is spent. Precedence is sufficient > diminishing > budget > continue,
 * so a sufficient result is never mislabelled as a budget cap. Conditions use
 * inclusive boundaries (>= sufficiency, <= minMarginalGain, >= maxSelects).
 */
export function retrievalStopDecision(state: StopState, policy: StopPolicy): StopDecision {
  const coverage = requireFinite(state.coverage, 'coverage');
  const marginalGain = requireFinite(state.marginalGain, 'marginalGain');
  const selectsUsed = requireFinite(state.selectsUsed, 'selectsUsed');
  const sufficiency = requireFinite(policy.sufficiency, 'sufficiency');
  const minMarginalGain = requireFinite(policy.minMarginalGain, 'minMarginalGain');
  const maxSelects = requireFinite(policy.maxSelects, 'maxSelects');
  if (coverage < 0 || coverage > 1) {
    throw new RangeError(`coverage must be in [0,1], got ${coverage}`);
  }
  if (sufficiency < 0 || sufficiency > 1) {
    throw new RangeError(`sufficiency must be in [0,1], got ${sufficiency}`);
  }

  if (coverage >= sufficiency) return { done: true, reason: 'sufficient' };
  if (marginalGain <= minMarginalGain) return { done: true, reason: 'diminishing-returns' };
  if (selectsUsed >= maxSelects) return { done: true, reason: 'budget-exhausted' };
  return { done: false, reason: 'continue' };
}

/**
 * GRPO group-relative advantage (Shao et al., DeepSeekMath): A_i = (r_i - mean)
 * / (std + epsilon) over the group, using the population standard deviation.
 * A single-member group and a zero-variance group both collapse to zero rather
 * than Infinity/NaN thanks to the epsilon floor. The caller may shrink epsilon
 * to recover the analytic value when std > 0.
 */
export function groupRelativeAdvantage(rewards: readonly number[], epsilon = 1e-6): number[] {
  requireFinite(epsilon, 'epsilon');
  if (epsilon <= 0) throw new RangeError(`epsilon must be > 0, got ${epsilon}`);
  if (rewards.length === 0) return [];

  let sum = 0;
  for (const reward of rewards) sum += requireFinite(reward, 'reward');
  const mean = sum / rewards.length;
  let sqSum = 0;
  for (const reward of rewards) sqSum += (reward - mean) ** 2;
  const std = Math.sqrt(sqSum / rewards.length);
  return rewards.map((reward) => (reward - mean) / (std + epsilon));
}
