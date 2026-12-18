/**
 * What one question's retrieval reported, in the shape an artifact can hold.
 *
 * ## Why this is a projection of `SearchCensus` and not the census itself
 *
 * `SearchCensus` is the product's per-index reading and carries two fields that are statements about a
 * **run** rather than about a question: `embedCalls` and `embedTexts` count batches and texts across every
 * search the index ever performed, and `embedFailure` holds the provider's message from the most recent
 * failure. Copying them per question would put the same bill in 500 rows and invite a reader to sum it, which
 * is the defect `IndexCost` exists to prevent -- a per-question record is not a place a total belongs.
 *
 * What is left is what a reader needs to separate the repairs:
 *
 *   - `pool` says whether the search returned anything. Zero is a retrieval that ran and found nothing;
 *     a positive pool the delivery ignored is a selection that discarded the ranking. Run `46416614554`
 *     could not tell those apart on `46a3abf7` -- 204 delivered turns, `offered: 0`, 56,883 characters of
 *     arrival order -- and the two have opposite repairs.
 *   - `k` is the width the search was allowed to fill, so two artifacts whose pools both read 64 are
 *     distinguishable when one was offered 64 and the other 256.
 *   - `candidates` is the channel depth the fusion read before taking its head of width `k`. Absent on
 *     artifacts that predate the option; for the rerank reading (`candidates: 100`, `k: 30`) `k` alone
 *     would make it read like a 30-wide search, which ranks different turns.
 *   - `turns` and `terms` are the corpus the index held: a zero pool over three turns is an index that
 *     scored almost nothing, and the same pool over four hundred is an index that found nothing to score.
 *   - `queries` separates a plan that expanded from one that fell back, which rank the same turns.
 *   - `rerankCalls` beside `rerankDegraded` separates a reranker that agreed from one that returned its
 *     input because it threw.
 *   - `embedDegraded` says whether the vector channel ranked at all, and `channels` names what did.
 *
 * ## Why `pool` is required here and nullable in the census
 *
 * The census's `null` means "this index has not searched yet", which is the **absence** of a finding. A
 * per-question record exists only for a question that was answered, so a census with no search behind it is
 * not a record with a null pool -- it is no record, and the field is omitted entirely. Keeping `null` here
 * would put "no retrieval" and "a retrieval that found nothing" in one column, which is the distinction the
 * product's docblock was written to protect.
 *
 * ## Why a malformed payload is refused whole
 *
 * Every field is checked before any is written. An artifact carrying eight good counters beside a negative
 * `pool` would look like a measurement of a retrieval that nothing measured, and the reader has no way to
 * see which row lied. Same rule as `readerSearchOf` in `bench-memory-arm.ts`, and the same reason: the
 * object arrives from a public accessor, so the check has to live where the value enters the artifact.
 */
export type SearchCensusRecord = {
  /** Turns the index held for this question. */
  readonly turns: number;
  /** Distinct content terms the index held. */
  readonly terms: number;
  /** Queries the most recent search issued. */
  readonly queries: number;
  /** Hits the most recent search returned. `0` is a search that ran and found nothing. */
  readonly pool: number;
  /** The width that search was allowed to fill. */
  readonly k: number;
  /** The channel depth the fusion read, when the payload reports it. */
  readonly candidates?: number;
  readonly rerankCalls: number;
  readonly rerankDegraded: number;
  readonly embedDegraded: number;
  /** The channels that ranked, at least one. */
  readonly channels: readonly string[];
};

/** The counters, in the order a reader receives them. Every one is a non-negative integer. */
const COUNTERS = [
  'turns',
  'terms',
  'queries',
  'pool',
  'k',
  'rerankCalls',
  'rerankDegraded',
  'embedDegraded',
] as const;

/**
 * The projection, or `null` when the payload is not a census this record can trust.
 *
 * `null` rather than a partial object, and `null` rather than a thrown error: the accessor is optional and
 * its absence is an ordinary configuration, so a caller has to be able to say "nothing to record" without
 * distinguishing "no accessor" from "an accessor that answered nonsense". Both reach the artifact as the
 * same absent field, which is correct -- neither is a statement about a retrieval.
 */
export function searchCensusRecordOf(payload: unknown): SearchCensusRecord | null {
  if (payload === null || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  for (const key of COUNTERS) {
    const value = record[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return null;
  }
  const candidates = record['candidates'];
  if (
    candidates !== undefined &&
    (typeof candidates !== 'number' || !Number.isInteger(candidates) || candidates < 0)
  ) {
    return null;
  }
  const channels = record['channels'];
  if (!Array.isArray(channels) || channels.length === 0) return null;
  for (const channel of channels) {
    if (typeof channel !== 'string' || channel.length === 0) return null;
  }
  return {
    turns: record['turns'] as number,
    terms: record['terms'] as number,
    queries: record['queries'] as number,
    pool: record['pool'] as number,
    k: record['k'] as number,
    ...(candidates === undefined ? {} : { candidates: candidates as number }),
    rerankCalls: record['rerankCalls'] as number,
    rerankDegraded: record['rerankDegraded'] as number,
    embedDegraded: record['embedDegraded'] as number,
    channels: [...(channels as string[])],
  };
}
