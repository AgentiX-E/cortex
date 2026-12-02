/**
 * LLM-as-reranker adapter (roadmap measure B1, provider-agnostic path).
 *
 * Why a third adapter, when `rerank.ts` already ships an OpenAI-compatible
 * `/rerank` client and a local cross-encoder:
 *
 *  - The `/rerank` convention is a *vendor surface*. Cohere, Jina and Voyage
 *    expose it; DeepSeek does not — it publishes no dedicated reranking model
 *    and no `/rerank` endpoint, only chat completions.
 *  - The cross-encoder is the offline escape hatch and needs no provider at all,
 *    but it needs a downloaded model, which CI runners do not have by default.
 *
 * Neither covers the case this adapter exists for: a provider whose chat endpoint
 * is already configured and whose credential is already present. Routing
 * reranking through the same `LLM` abstraction the judge and the answerer use
 * means that credential is reused rather than duplicated as a second secret, and
 * that reranking inherits the provider's retry/backoff and timeout policy for
 * free instead of reimplementing it.
 *
 * Granularity is listwise — one completion per distinct question, returning a
 * JSON array of scores. Per-pair scoring would cost `questions x candidates`
 * calls, and the widest candidate pool is precisely the configuration the B1
 * A/B must test, so per-pair is the one design that cannot afford its own
 * experiment.
 *
 * Failure semantics are strict by design. A bucket that cannot be parsed
 * contributes no scores at all, leaving the returned array short; `rerankHits`
 * in cortex-core reads a short array as a failure and returns the input order.
 * Padding a failed bucket with a middling constant would instead reorder the
 * candidates on invented data — turning a provider hiccup into an apparent
 * experimental result.
 */

import type { RerankPair, RerankScoreFn } from '@agentix-e/cortex-core';
import type { LLM } from '@agentix-e/cortex-core';

export type LLMRerankerOptions = {
  /** The scoring model. Reusing the pipeline's `LLM` is the point of this adapter. */
  llm: LLM;
  /**
   * Prefix for each numbered candidate. Defaults to `Candidate`; overridable so a
   * caller can match a provider's preferred phrasing without forking the parser.
   */
  candidateLabel?: string;
};

/**
 * Build the listwise scoring prompt.
 *
 * Candidates are numbered explicitly rather than listed as a bullet sequence: the
 * reply is a positional array, so the model must be able to see which number each
 * score refers to. The JSON requirement is stated because the parser enforces it —
 * free-text scores are rejected rather than guessed at.
 */
export function buildListwiseRerankPrompt(
  question: string,
  candidates: readonly string[],
  candidateLabel = 'Candidate',
): string {
  const lines = candidates.map((text, index) => `${candidateLabel} ${index}: ${text}`);
  return [
    'You are scoring how well each passage answers the question.',
    'Score every passage independently from 0.0 (irrelevant) to 1.0 (directly answers it).',
    '',
    `Question: ${question}`,
    '',
    ...lines,
    '',
    `Reply with a JSON array of exactly ${candidates.length} numbers, in the order shown.`,
    'Output the array only — no prose, no keys, no code fence.',
  ].join('\n');
}

/**
 * Every bracket-balanced top-level array in `text`, in order, with its bounds.
 *
 * A first-`[` to last-`]` slice is only an array when the reply carries exactly one.
 * A reasoning model restates the requested shape while it thinks and then emits
 * its decision; the slice then spans both arrays and the prose between them and
 * parses as nothing. Counting depth finds each array separately. A score array
 * holds numbers, so a `]` cannot occur inside a string value and there is no
 * string state to track here (unlike the object scanners in `json.ts`). The
 * bounds are returned so the object-member guards below can inspect the exact
 * text around the chosen array rather than the whole reply.
 */
function arraySlices(text: string): { text: string; start: number; end: number }[] {
  const slices: { text: string; start: number; end: number }[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '[') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === ']' && depth > 0) {
      depth -= 1;
      if (depth === 0) {
        slices.push({ text: text.slice(start, i + 1), start, end: i });
        start = -1;
      }
    }
  }
  return slices;
}

/**
 * Whether `text` contains a `}` that closes no `{` opened in that same text.
 *
 * An unmatched closing brace is the signature of a keyed payload whose opening
 * brace was lost to truncation (`{"scores": [...]}` arriving as `[...]}`). A
 * *matched* brace, by contrast, belongs to a complete object in the prose — a
 * reasoning model that states the vector and then explains its choice with
 * `{"draft": 1}` must not have its correct ranking discarded as a fallback.
 * Scanning the balance separates the two; a plain `includes('}')` cannot.
 */
function hasUnmatchedClosingBrace(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      if (depth === 0) return true;
      depth -= 1;
    }
  }
  return false;
}

/**
 * Net object nesting depth at `position`: how many `{` opened before it are still
 * unclosed. A depth above zero means the text at `position` sits *inside* a JSON
 * object, so a `[` there begins an object member rather than the ordered vector
 * the prompt asked for. Braces that were already closed are decoration, not
 * containment — a reasoning model routinely echoes `{"scores": [...]}` while
 * thinking and then emits the real vector once the object is closed.
 *
 * An unmatched `}` (depth already zero) is left at zero rather than going
 * negative: the closing-side guard below handles a stray trailing brace on its
 * own terms, and a negative depth would only hide it.
 */
function objectDepthAt(text: string, position: number): number {
  let depth = 0;
  for (let i = 0; i < position; i += 1) {
    const ch = text[i]!;
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
    }
  }
  return depth;
}

/**
 * Extract a numeric array of exactly `expected` entries from a model reply.
 *
 * The tolerant part is *locating* the array: models wrap JSON in prose or a code
 * fence often enough that rejecting those would waste calls for no benefit, and
 * a reasoning model may echo an example array before its conclusion. The
 * intolerant part is *accepting* it: length and finiteness are enforced exactly,
 * because a padded or truncated score vector cannot be told apart from a real
 * ranking and would silently reorder the candidates.
 *
 * An object-wrapped array (`{"scores": [...]}`) is rejected even though it
 * contains a well-formed array of the right length. A keyed payload carries no
 * positional guarantee — the model grouped the scores under a name of its own
 * choosing rather than answering with the ordered vector the prompt specified,
 * so the array-position-to-candidate mapping is no longer reliable.
 */
export function parseListwiseScores(reply: string, expected: number): number[] | null {
  if (expected === 0) {
    return [];
  }
  const candidates = arraySlices(reply);
  // Last parseable array wins: reasoning precedes the conclusion, so an echoed
  // example earlier in the reply is superseded by the vector the model settled on.
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const candidate = candidates[i]!;
    // The array must not be a value inside an open object: a keyed payload carries
    // no positional guarantee. What matters is *containment* — an unclosed `{` before
    // this `[` — not the mere presence of a brace anywhere in the prefix. A reasoning
    // model closes its example object before emitting the conclusion; treating that
    // closed brace as containment discarded the real vector and read as a rerank no-op.
    if (objectDepthAt(reply, candidate.start) > 0) {
      continue;
    }
    // Same argument for the closing side, but scoped to an UNMATCHED `}`: a
    // complete object in the trailing prose (`... {"draft": 1}`) closes its own
    // opening brace and is decoration, not evidence this array is a keyed payload.
    // Only a `}` that closes nothing — the opening brace lost to truncation —
    // makes the array a suspected object member. A plain `includes('}')` here
    // discarded a correct conclusion vector whenever the explanation mentioned
    // any JSON object, and the A/B read that fallback as "reranking does not help".
    if (hasUnmatchedClosingBrace(reply.slice(candidate.end + 1))) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate.text);
    } catch {
      // An array that does not parse is an aside; keep looking backwards.
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length !== expected) {
      continue;
    }
    const scores: number[] = [];
    let finite = true;
    for (const entry of parsed) {
      if (typeof entry !== 'number' || !Number.isFinite(entry)) {
        finite = false;
        break;
      }
      scores.push(entry);
    }
    if (finite) {
      return scores;
    }
  }
  return null;
}

export class LLMReranker {
  private readonly options: LLMRerankerOptions;

  /**
   * Buckets whose reply could not be parsed. Cumulative across invocations because
   * the retrieval pipeline calls `score` once per turn, so a per-call counter would
   * report only the last turn's health.
   */
  private fallbacks = 0;

  /** Buckets attempted. Paired with `fallbackCount` to give a ratio, not just a count. */
  private buckets = 0;

  constructor(options: LLMRerankerOptions) {
    this.options = options;
  }

  /**
   * Buckets abandoned because their reply did not parse as a positional score array.
   *
   * Exposed because a fallback is otherwise invisible: when every bucket fails,
   * `score` returns an empty array, `rerankHits` returns the input order, and the
   * A/B arm reports the same accuracy as its baseline — `0.00pp`, which reads as
   * "reranking does not help". The real cause is that reranking never ran, and
   * without this counter those two outcomes are the same output.
   */
  get fallbackCount(): number {
    return this.fallbacks;
  }

  /** Buckets attempted, so `fallbackCount / bucketCount` is the provider's failure rate. */
  get bucketCount(): number {
    return this.buckets;
  }

  /** `RerankScoreFn`: scores in the order the pairs were supplied. */
  readonly score: RerankScoreFn = async (pairs) => {
    if (pairs.length === 0) {
      return [];
    }

    // One call per distinct question. The retrieval use supplies a single question
    // per invocation, but the interface does not require that, so a caller mixing
    // questions still gets correct alignment.
    const byQuestion = new Map<string, { positions: number[]; pairs: RerankPair[] }>();
    pairs.forEach((pair, position) => {
      let bucket = byQuestion.get(pair.question);
      if (bucket === undefined) {
        bucket = { positions: [], pairs: [] };
        byQuestion.set(pair.question, bucket);
      }
      bucket.positions.push(position);
      bucket.pairs.push(pair);
    });

    // Deliberately sparse: a failed bucket leaves holes rather than padding, and the
    // holes are compacted away with the positions that produced them, so the array
    // the caller receives is short and unambiguous.
    const scored: { position: number; score: number }[] = [];
    for (const [question, bucket] of byQuestion) {
      this.buckets += 1;
      const texts = bucket.pairs.map((pair) => pair.text);
      const prompt = buildListwiseRerankPrompt(
        question,
        texts,
        this.options.candidateLabel ?? 'Candidate',
      );
      const reply = await this.options.llm.complete(prompt, { temperature: 0 });
      const parsed = parseListwiseScores(reply, texts.length);
      if (parsed === null) {
        this.fallbacks += 1;
        continue;
      }
      bucket.positions.forEach((position, i) => {
        scored.push({ position, score: parsed[i]! });
      });
    }

    scored.sort((a, b) => a.position - b.position);
    return scored.map((entry) => entry.score);
  };
}
