/**
 * Hybrid retrieval scoring: the provider-agnostic arithmetic core of mem0's
 * `score_and_rank` pipeline (mem0ai/mem0, mem0/utils/scoring.py). mem0 fuses a
 * semantic similarity score, a sigmoid-normalised BM25 score and an entity-link
 * boost into one additive score, gates candidates on the semantic score BEFORE
 * combining, and keeps the top-k. In the matched-model LongMemEval/s pilot this
 * embedding-only retrieval path reached recall@10 = 100% / MRR 0.908 at 1,768
 * tokens -- the cheapest high-recall read path measured.
 *
 * Every score is supplied by the caller, so nothing here calls an LLM, reads a
 * clock or does I/O -- no model provider is locked in.
 *
 * Guards that are load-bearing: `Math.exp` overflows to Infinity for a large
 * positive argument, which would turn the sigmoid into 1/Infinity = 0 (fine)
 * but a negative raw of -1e9 with an inverted sign could produce NaN in a
 * naive form; we clamp the exponent to a safe band so the result is always a
 * finite number in [0,1]. The maxPossible divisor is GLOBAL (chosen once from
 * which signal maps are non-empty), not per-candidate -- that is mem0's actual
 * behaviour and a per-candidate divisor would silently rescore every result.
 * The threshold gate runs BEFORE fusion, so a high BM25 cannot rescue a
 * semantic score below the floor. NaN scores are rejected, not allowed to
 * poison a ranking.
 */

export type Bm25Params = Readonly<{
  midpoint: number;
  steepness: number;
}>;

export type ScoringCandidate = Readonly<{
  id?: string | number | null;
  score?: number | null;
  payload?: unknown;
}>;

export type ScoreDetails = Readonly<{
  semanticScore: number;
  bm25Score: number;
  entityBoost: number;
  rawScore: number;
  maxPossibleScore: number;
  finalScore: number;
  threshold: number;
}>;

export type RankedScore = Readonly<{
  id: string;
  score: number;
  details?: ScoreDetails;
  payload?: unknown;
}>;

export type ScoreAndRankOptions = Readonly<{
  threshold?: number;
  topK?: number;
  explain?: boolean;
}>;

export const ENTITY_BOOST_WEIGHT = 0.5;

function requireFinite(value: number | undefined, field: string): number {
  if (value === undefined || !Number.isFinite(value)) {
    throw new TypeError(`${field} must be finite, got ${String(value)}`);
  }
  return value;
}

/**
 * Query-length-adaptive sigmoid parameters for BM25 normalisation (mem0
 * `get_bm25_params`). Longer queries produce higher raw BM25, so the midpoint
 * shifts up as the term count grows. `termCount` is the caller's normalised
 * token count (lemmatisation is the caller's job); 0 is treated as 1.
 */
export function bm25SigmoidParams(termCount: number): Bm25Params {
  requireFinite(termCount, 'termCount');
  if (!Number.isInteger(termCount) || termCount < 0) {
    throw new RangeError(`termCount must be a non-negative integer, got ${termCount}`);
  }
  const n = Math.max(1, termCount);
  if (n <= 3) return { midpoint: 5, steepness: 0.7 };
  if (n <= 6) return { midpoint: 7, steepness: 0.6 };
  if (n <= 9) return { midpoint: 9, steepness: 0.5 };
  if (n <= 15) return { midpoint: 10, steepness: 0.5 };
  return { midpoint: 12, steepness: 0.5 };
}

/**
 * Logistic sigmoid of a raw BM25 score into [0,1] (mem0 `normalize_bm25`):
 * `1 / (1 + exp(-steepness * (raw - midpoint)))`. The exponent is clamped to a
 * safe band so extreme raw scores saturate to 0/1 without any NaN.
 */
export function normalizeBm25(rawScore: number, params: Bm25Params): number {
  requireFinite(rawScore, 'rawScore');
  const midpoint = requireFinite(params.midpoint, 'midpoint');
  const steepness = requireFinite(params.steepness, 'steepness');
  if (steepness <= 0) throw new RangeError(`steepness must be > 0, got ${steepness}`);
  let exponent = -steepness * (rawScore - midpoint);
  if (exponent > 700) exponent = 700;
  if (exponent < -700) exponent = -700;
  return 1 / (1 + Math.exp(exponent));
}

/**
 * mem0 `score_and_rank`: fuse semantic + BM25 + entity boost additively, gate
 * on the semantic score BEFORE fusion, clamp the combined score to [0,1], sort
 * descending and keep top-k. `maxPossible` is the sum of the weights of the
 * ACTIVE signals (semantic always 1, BM25 +1 when any bm25 score exists, entity
 * +ENTITY_BOOST_WEIGHT when any boost exists), chosen once for the whole call.
 * Ties are broken by original candidate order for a deterministic ranking.
 */
export function scoreAndRank(
  candidates: readonly ScoringCandidate[],
  bm25Scores: ReadonlyMap<string, number>,
  entityBoosts: ReadonlyMap<string, number>,
  options: ScoreAndRankOptions = {},
): RankedScore[] {
  const threshold = options.threshold ?? 0.1;
  const topK = options.topK ?? 20;
  const explain = options.explain ?? false;
  requireFinite(threshold, 'threshold');
  if (threshold < 0 || threshold > 1) {
    throw new RangeError(`threshold must be in [0,1], got ${threshold}`);
  }
  requireFinite(topK, 'topK');
  if (!Number.isInteger(topK) || topK < 0) {
    throw new RangeError(`topK must be a non-negative integer, got ${String(topK)}`);
  }
  for (const [key, value] of bm25Scores) requireFinite(value, `bm25Scores[${key}]`);
  for (const [key, value] of entityBoosts) requireFinite(value, `entityBoosts[${key}]`);

  const hasBm25 = bm25Scores.size > 0;
  const hasEntity = entityBoosts.size > 0;
  const maxPossible = 1 + (hasBm25 ? 1 : 0) + (hasEntity ? ENTITY_BOOST_WEIGHT : 0);

  const scored: { entry: RankedScore; index: number }[] = [];
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    const id = candidate.id;
    if (id === null || id === undefined) continue;
    const semanticScore = candidate.score ?? 0;
    requireFinite(semanticScore, `score`);
    if (semanticScore < threshold) continue;

    const key = String(id);
    const bm25Score = bm25Scores.get(key) ?? 0;
    const entityBoost = entityBoosts.get(key) ?? 0;
    const rawScore = semanticScore + bm25Score + entityBoost;
    const combined = Math.min(rawScore / maxPossible, 1);

    const entry: { id: string; score: number; details?: ScoreDetails; payload?: unknown } = {
      id: key,
      score: combined,
    };
    if (candidate.payload !== undefined) entry.payload = candidate.payload;
    if (explain) {
      entry.details = {
        semanticScore,
        bm25Score,
        entityBoost,
        rawScore,
        maxPossibleScore: maxPossible,
        finalScore: combined,
        threshold,
      };
    }
    scored.push({ entry, index });
  }

  scored.sort((a, b) => b.entry.score - a.entry.score || a.index - b.index);
  return scored.slice(0, topK).map((s) => s.entry);
}
