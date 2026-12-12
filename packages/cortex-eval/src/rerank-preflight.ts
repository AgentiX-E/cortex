/**
 * One request, before the run, to learn whether the cross-encoder will serve this arm at all.
 *
 * ## The dispatch this exists for
 *
 * `48951944700` ran four repetitions of the reranking arm and degraded on **2,000 of 2,000** scoring
 * calls. The artifact said so, the gate refused it, and nothing anywhere said why: `429` reads as a
 * condition to wait out, `{"code":"1113"}` reads as an account with no credit, and the two want opposite
 * repairs. The run cost about two hours and its only product was a count, which is the same trade the
 * embedding preflight was written to end -- and the reason this file is a near-copy of it.
 *
 * ## Why the shape of the request matters
 *
 * Two failures are possible and they are not the same failure. A key that cannot call `/rerank` at all
 * fails a one-document request; an endpoint that refuses the *pool* this arm is configured to send fails a
 * request of `maxDocuments x maxDocumentChars`. A preflight that only sent one short text would pass the
 * second and license a two-hour run that degrades on every call, so the check sends the widest request the
 * arm's own bounds declare whenever the caller supplies them.
 *
 * The wide request is deliberately the declared bound rather than the observed mean. `48951944700` sent
 * 46,397 characters per call, and a check that reproduced that number would be a check that agrees with
 * the run it is supposed to gate. The bound is the number above it.
 *
 * ## Why the verdict is returned instead of thrown
 *
 * Same argument as `preflightEmbedding`'s: a refusal is a condition to act on and a crash is a defect to
 * fix, and routing both through one handler loses which is which. The caller prints the provider's words
 * and stops.
 *
 * ## What it deliberately does not do
 *
 * It does not retry. The retry ladder belongs to the calls the run will make; a check that retried would
 * reintroduce the latency it exists to avoid, and a key that needs eight backoffs to answer one request is
 * a key the run will exhaust.
 */
import type { RerankPair, RerankScoreFn } from '@agentix-e/cortex-core';

/** What the preflight observed. */
export type RerankPreflight = {
  /** True when the endpoint scored every pair it was sent, at the widest shape the bounds declared. */
  readonly ok: boolean;
  /** Pairs the check sent: `2`, or `2 + maxDocuments` when bounds were supplied. */
  readonly pairs: number;
  /** Scores that came back, `0` when the call threw. */
  readonly scored: number;
  /**
   * The provider's own words, verbatim, when it refused; `''` on success.
   *
   * Verbatim for the reason `EmbeddingPreflight.message` gives: `429 Too Many Requests —
   * {"error":{"code":"1113"}}` is a rate limit to the first half of the string and an empty account to the
   * second, and summarising to "the provider refused" keeps the fact and loses the remedy.
   */
  readonly message: string;
};

/**
 * The two pairs every check sends.
 *
 * Two rather than one, because a scorer that answers with a single score for two pairs is the one failure
 * mode that arrives with a healthy endpoint and a 200: it is a length mismatch, not an exception, and a
 * check with one pair could not see it. The texts are constants so two dispatches' verdicts are
 * comparable -- a check whose input was the first question would make its answer a function of the dataset.
 */
const PREFLIGHT_PAIRS: readonly RerankPair[] = [
  { question: 'cortex preflight', candidateId: '0', text: 'cortex preflight' },
  { question: 'cortex preflight', candidateId: '1', text: 'an unrelated sentence' },
];

/**
 * How wide the pool check is, relative to the arm's declared bounds.
 *
 * The numbers are the arm's own, so the check sends exactly what the run will send at its widest. Padding
 * rather than prose: the endpoint counts characters, and a document of `maxDocumentChars` filled with a
 * repeated token is the shape of the longest turn the run can clip to.
 */
const PREFLIGHT_PAD = 'turn ';

/**
 * One document of exactly `chars` characters, or as close as whole padding units allow.
 *
 * No guard for `chars <= 0`, because the only caller reaches it after establishing that
 * `maxDocumentChars` is a positive integer. `repeat(0)` is `''` anyway, so a caller that broke that
 * contract would produce an empty document rather than throw -- and a branch no input can enter is the
 * shape this repository removes instead of keeping as insurance.
 */
function documentOf(chars: number): string {
  const unit = PREFLIGHT_PAD.length;
  return PREFLIGHT_PAD.repeat(Math.ceil(chars / unit)).slice(0, chars);
}

/** The declared wire limits the pool check reproduces; absent means the pool check is skipped. */
export type RerankPreflightBounds = {
  readonly maxDocuments: number;
  readonly maxDocumentChars: number;
};

/**
 * Ask the cross-encoder to score a fixed pair, and — when bounds are supplied — a full pool.
 *
 * The wide check runs only after the narrow one passes, so a refusal names the smaller of the two
 * conditions that failed. Reversing them would report a 401 as "the endpoint refuses this pool", which
 * sends the reader to the wrong file.
 */
export async function preflightRerank(
  score: RerankScoreFn,
  bounds?: RerankPreflightBounds,
): Promise<RerankPreflight> {
  const narrow = await ask(score, PREFLIGHT_PAIRS);
  if (!narrow.ok) return narrow;
  if (bounds === undefined) return narrow;
  if (!Number.isInteger(bounds.maxDocuments) || bounds.maxDocuments <= 0) return narrow;
  if (!Number.isInteger(bounds.maxDocumentChars) || bounds.maxDocumentChars <= 0) return narrow;

  const wide: readonly RerankPair[] = Array.from({ length: bounds.maxDocuments }, (_, at) => ({
    question: 'cortex preflight',
    candidateId: String(at),
    text: documentOf(bounds.maxDocumentChars),
  }));
  const pool = await ask(score, wide);
  // Both counters are the sum of the two requests, on success and on failure alike: the verdict describes
  // this check's whole traffic, and a reader comparing `pairs` with `scored` is asking how much of it the
  // endpoint answered. The first version of this line carried `pairs` and left `pool.scored` in place, which
  // reported ten pairs asked and eight answered on a check that had answered all ten.
  if (pool.ok) {
    return { ...pool, pairs: narrow.pairs + pool.pairs, scored: narrow.scored + pool.scored };
  }
  // The sentence has to say which of the two requests was refused. "The endpoint refused" is true of both
  // and tells the reader nothing about whether to shrink the pool or to top up the account.
  return {
    ...pool,
    pairs: narrow.pairs + pool.pairs,
    scored: narrow.scored + pool.scored,
    message:
      `the endpoint scored the two-pair request and refused this arm's declared pool ` +
      `(${String(bounds.maxDocuments)} x ${String(bounds.maxDocumentChars)} characters): ${pool.message}`,
  };
}

/** One request, scored or refused. */
async function ask(score: RerankScoreFn, pairs: readonly RerankPair[]): Promise<RerankPreflight> {
  let scores: readonly number[];
  try {
    scores = await score(pairs);
  } catch (error) {
    return {
      ok: false,
      pairs: pairs.length,
      scored: 0,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  if (!Array.isArray(scores)) {
    return {
      ok: false,
      pairs: pairs.length,
      scored: 0,
      message: 'the endpoint answered with something that is not a list of scores',
    };
  }
  if (scores.length !== pairs.length) {
    return {
      ok: false,
      pairs: pairs.length,
      scored: scores.length,
      message: `the endpoint scored ${String(scores.length)} of ${String(pairs.length)} pair(s)`,
    };
  }
  for (const value of scores) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return {
        ok: false,
        pairs: pairs.length,
        scored: scores.length,
        message: 'the endpoint answered with a non-finite score',
      };
    }
  }
  return { ok: true, pairs: pairs.length, scored: scores.length, message: '' };
}
