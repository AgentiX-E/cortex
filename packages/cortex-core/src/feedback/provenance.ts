/**
 * Verifiable provenance for a feedback score (issue #1 gate 3).
 *
 * ## The defect this module closes
 *
 * The pre-dispatch reach gate used to authorize a paid effect experiment from a
 * SELF-REPORTED string (`scoreSource: "host-observed"`). A caller could write that
 * string while its calibration score remained the fixed decision-time prior
 * `confidence * sourceTrust * recency`. Fitting and deciding on the same utility
 * is circular: the calibrator cannot move a decision on the data it fitted on,
 * so the effect is structurally zero. A gate that confirms a claim instead of a
 * fact is decorative -- the same class of defect §10.10 paid a round for with an
 * inert `retrievalThreshold`.
 *
 * ## The discriminator, derived from data the caller cannot assert by fiat
 *
 * A read window already carries, per memory, the utility the reader saw at
 * decision time (`ReadEvent.score`). A post-hoc verdict carries the utility the
 * host observed after the task (`FeedbackEvent.score`). Comparing them gives a
 * fact, not a claim:
 *
 * - A labelled verdict whose score equals EVERY read-time score of that memory
 *   is circular -- the host fed the prior back unchanged. It makes no decision
 *   movable and is not counted as divergent.
 * - A labelled verdict whose score differs from AT LEAST ONE read-time score of
 *   that memory proves an external observation (adoption, task outcome, a
 *   correction) entered the chain. That is exactly the signal TIDE
 *   (arXiv:2609.37544) calls credit-worthy: a retrieved item that did not change
 *   the decision earns no credit; only divergence is real signal.
 *
 * The result is a conservative census. `source` is `'host-observed'` only when at
 * least one labelled verdict diverged; otherwise it is `'fixed-prior'` (all
 * comparable verdicts matched) or `'unverifiable'` (no labels, or no read to
 * compare). A host cannot promote its own claim: it must supply a feedback score
 * that actually differs from what the machine decided on.
 *
 * Pure: no clock, no network, no mutation. Every field is derived from the two
 * frozen input arrays, so the same inputs always yield the same census.
 */
import type { ReadEvent } from '../credit/eligibility.js';
import type { FeedbackEvent } from './ingest.js';

/** An honest, caller-independent verdict on where a feedback score came from. */
export type ScoreProvenance = {
  /** Labelled verdicts (helpful | misled); neutral has no calibration label. */
  readonly labelled: number;
  /** Labelled verdicts whose memory appears in at least one read event. */
  readonly comparable: number;
  /** Comparable verdicts whose score differs from at least one read-time score. */
  readonly divergent: number;
  /** Labelled verdicts whose memory never appears in any read event. */
  readonly unmatched: number;
  /** The only honest source classification, derived from the counts above. */
  readonly source: 'host-observed' | 'fixed-prior' | 'unverifiable';
};

/**
 * Classify feedback-score provenance by comparing post-hoc scores against the
 * read-time utilities of the same memories.
 *
 * Pairing is by `memoryId`: a verdict is `comparable` when at least one read
 * event names the same memory, irrespective of clock (arrival order is not time
 * order -- the ledger documents why a later-arriving window can still be valid).
 * `divergent` counts a verdict whose score differs from ANY of that memory's
 * read scores, using `Object.is` so `-0`/`+0` and `NaN` cannot masquerade as an
 * equality -- though the ledger validates feedback scores into [0, 1], a host
 * can call this pure function directly on deserialised data.
 */
export function scoreProvenance(
  feedback: readonly FeedbackEvent[],
  reads: readonly ReadEvent[],
): ScoreProvenance {
  const scoresByMemory = new Map<string, number[]>();
  for (const read of reads) {
    const group = scoresByMemory.get(read.memoryId);
    if (group === undefined) scoresByMemory.set(read.memoryId, [read.score]);
    else group.push(read.score);
  }

  let labelled = 0;
  let comparable = 0;
  let divergent = 0;
  let unmatched = 0;

  for (const event of feedback) {
    if (event.signal === 'neutral') continue;
    labelled += 1;
    const readScores = scoresByMemory.get(event.memoryId);
    if (readScores === undefined || readScores.length === 0) {
      unmatched += 1;
      continue;
    }
    comparable += 1;
    if (readScores.some((score) => !Object.is(score, event.score))) divergent += 1;
  }

  const source: ScoreProvenance['source'] =
    divergent > 0 ? 'host-observed' : comparable > 0 ? 'fixed-prior' : 'unverifiable';

  return { labelled, comparable, divergent, unmatched, source };
}
