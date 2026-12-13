/**
 * Candidate terms, counted and ranked, with the bound that makes the count checkable.
 *
 * ## What a candidate is allowed to be
 *
 * A candidate is a run of one to four adjacent tokens that never crosses a sentence boundary, whose
 * first and last token are not declared stopwords, and every token of which contains a letter. The
 * boundary rules are the whole of the linguistic knowledge in this file and they are deliberately
 * *lossy*: they can only remove a candidate, never invent one. A rule that could invent would need a
 * claim about language that this layer cannot check, and the failure it produces — a term that is not
 * in the corpus — is the one failure a learning pipeline must not be able to make.
 *
 * ## Why the ranking is not a metric
 *
 * `salience` orders the review queue. It is `count × ln(1 + documents / documentFrequency) ×
 * cohesion`: three defensible factors multiplied because each one is wrong alone. Raw frequency
 * prefers `the`, document frequency prefers a word that appears once in every document, and cohesion
 * prefers any two words that never appear apart. None of that makes the product a score — extraction
 * F1 is computed against a gold standard by a harness that has one (`LLMs4OL`). What this module can
 * prove offline is arithmetic: the counts, the divisors, the ordering, each pinned by a fixture whose
 * numbers were worked out by hand.
 *
 * ## Why cohesion is mutual information and not a language model
 *
 * Two tokens that always occur together carry information about each other, and `ln(P(ab) / (P(a)P(b)))`
 * is exactly how much. A three-word run uses the mean over its two adjacent pairs rather than the
 * joint product, because the joint term grows with length and would rank every long n-gram below every
 * short one for arithmetic reasons rather than textual ones. The units are nats and the threshold is
 * the caller's; a negative value is legal, because words that avoid each other are a fact about the
 * text and not an error.
 */

import { codePointCompare } from '../terms.js';
import {
  isWord,
  segment,
  type DocumentSet,
  type Segment,
  type SourceDocument,
  type Token,
} from './documents.js';

/** Everything the caller declares about what a term looks like. Nothing here is inferred. */
export type CandidateOptions = {
  /** Words that may not begin or end a candidate. Required: an absent list is a different claim. */
  readonly stopwords: readonly string[];
  /** Minimum occurrences. Default 2 — a term seen once is a mention, not yet a term. */
  readonly minCount?: number;
  /** Longest run, in tokens. Default 3. */
  readonly maxWords?: number;
  /** Minimum cohesion in nats for a multi-word candidate. Default 1.5. Unigrams are exempt. */
  readonly minCohesion?: number;
};

/** The ceiling on `maxWords`, exported because a reader of a count needs to know the cap. */
export const MAX_CANDIDATE_WORDS = 4;

/** One candidate, with the arithmetic that ranked it and the span that locates it. */
export type TermCandidate = {
  /** Comparison form: lowercased, single-spaced. This is the identity of the candidate. */
  readonly key: string;
  /** The spelling that occurred most often, which is what a reviewer sees. */
  readonly form: string;
  /** Every spelling seen, sorted, so a reviewer sees the variation the key folded away. */
  readonly forms: readonly string[];
  /** Tokens in the candidate. */
  readonly words: number;
  /** Occurrences. */
  readonly count: number;
  /** Distinct documents containing it. */
  readonly documents: number;
  /** Mean pointwise mutual information over adjacent pairs, in nats. `1` for a single token. */
  readonly cohesion: number;
  /** `count × ln(1 + documents / documentFrequency) × cohesion`. A queue order, not a score. */
  readonly salience: number;
  /** Where the first occurrence sits, so the candidate can be re-read from the corpus. */
  readonly span: { readonly docId: string; readonly start: number; readonly end: number };
};

/** Why a candidate reading produced nothing. */
export type CandidateRefusal = 'invalid-options';

/** Either the ranked candidates, or the one option that made the run impossible. */
export type CandidateReading =
  | {
      readonly ok: true;
      readonly candidates: readonly TermCandidate[];
      readonly considered: number;
    }
  | { readonly ok: false; readonly reason: CandidateRefusal; readonly detail: string };

/** One sentence per refusal, so a message is never free text. */
export const CANDIDATE_REFUSAL_MEANING: Readonly<Record<CandidateRefusal, string>> = Object.freeze({
  'invalid-options':
    'an option is outside the range this module can count with, so every number it produced would be about a run nobody asked for',
});

type Resolved = {
  readonly stopwords: ReadonlySet<string>;
  readonly minCount: number;
  readonly maxWords: number;
  readonly minCohesion: number;
};

function resolveOptions(options: CandidateOptions): Resolved | { readonly detail: string } {
  const minCount = options.minCount ?? 2;
  const maxWords = options.maxWords ?? 3;
  const minCohesion = options.minCohesion ?? 1.5;
  if (!Number.isInteger(minCount) || minCount < 1) {
    return { detail: `minCount: expected an integer of at least 1, found ${minCount}` };
  }
  if (!Number.isInteger(maxWords) || maxWords < 1 || maxWords > MAX_CANDIDATE_WORDS) {
    return {
      detail: `maxWords: expected an integer from 1 to ${MAX_CANDIDATE_WORDS}, found ${maxWords}`,
    };
  }
  if (!Number.isFinite(minCohesion)) {
    return { detail: `minCohesion: expected a finite number, found ${minCohesion}` };
  }
  const stopwords = new Set<string>();
  for (const word of options.stopwords) stopwords.add(word.trim().toLowerCase());
  return { stopwords, minCount, maxWords, minCohesion };
}

type MutableCandidate = {
  readonly key: string;
  readonly words: readonly string[];
  count: number;
  readonly documents: Set<string>;
  readonly forms: Map<string, number>;
  readonly firstDoc: string;
  readonly firstStart: number;
  readonly firstEnd: number;
};

type Tally = {
  readonly unigrams: Map<string, number>;
  readonly bigrams: Map<string, number>;
  readonly candidates: Map<string, MutableCandidate>;
};

/**
 * Whether a run of tokens may be a candidate.
 *
 * Both edges are checked because a fragment is produced at either end: `the protein` is what happens
 * when a left boundary is missed, `protein of` when a right one is. Interior stopwords are allowed —
 * `activation of protein` is a real term shape in biomedical text — so the rule removes fragments
 * without removing phrases.
 */
function admissible(words: readonly Token[], stopwords: ReadonlySet<string>): boolean {
  // `slice` rather than indexing: a run of one token has the same word at both ends and no reader
  // has to reason about an index that may be out of range.
  const keys = words.map((word) => word.key);
  const ends = [...keys.slice(0, 1), ...keys.slice(-1)];
  if (ends.some((key) => stopwords.has(key))) return false;
  return words.every(isWord);
}

/** The extent of a run, reduced rather than indexed so no position can be out of range. */
function spanOf(words: readonly Token[]): { readonly start: number; readonly end: number } {
  return words.reduce(
    (one, word) => ({ start: Math.min(one.start, word.start), end: Math.max(one.end, word.end) }),
    { start: Number.POSITIVE_INFINITY, end: Number.NEGATIVE_INFINITY },
  );
}

function record(
  tally: Tally,
  words: readonly string[],
  docId: string,
  span: { readonly start: number; readonly end: number },
  form: string,
): void {
  const key = words.join(' ');
  const existing = tally.candidates.get(key);
  if (existing === undefined) {
    tally.candidates.set(key, {
      key,
      words,
      count: 1,
      documents: new Set([docId]),
      forms: new Map([[form, 1]]),
      firstDoc: docId,
      firstStart: span.start,
      firstEnd: span.end,
    });
    return;
  }
  existing.count += 1;
  existing.documents.add(docId);
  existing.forms.set(form, (existing.forms.get(form) ?? 0) + 1);
}

/** The spelling that occurred most often; ties broken by code point so two runs agree. */
function dominantForm(forms: ReadonlyMap<string, number>): string {
  let best = '';
  let bestCount = -1;
  for (const [form, count] of forms) {
    if (count > bestCount || (count === bestCount && codePointCompare(form, best) < 0)) {
      best = form;
      bestCount = count;
    }
  }
  return best;
}

/** A count that was never recorded contributes nothing, which is what a missing key means here. */
function countIn(counts: ReadonlyMap<string, number>, key: string): number {
  return counts.get(key) ?? 0;
}

/** Mean adjacent-pair PMI for a run, in nats. A single-token run has no pair and scores `1`. */
function cohesionOf(words: readonly string[], tally: Tally, tokens: number): number {
  if (words.length === 1) return 1;
  let sum = 0;
  let pairs = 0;
  let previous: string | undefined;
  for (const word of words) {
    if (previous !== undefined) {
      const together = countIn(tally.bigrams, `${previous} ${word}`);
      const leftCount = countIn(tally.unigrams, previous);
      const rightCount = countIn(tally.unigrams, word);
      sum += Math.log((together * tokens) / (leftCount * rightCount));
      pairs += 1;
    }
    previous = word;
  }
  return sum / pairs;
}

/** Every token of every segment, counted once, plus the adjacent pairs cohesion needs. */
function tallyOf(set: DocumentSet): {
  readonly tally: Tally;
  readonly parts: readonly {
    readonly document: SourceDocument;
    readonly segments: readonly Segment[];
  }[];
} {
  const tally: Tally = { unigrams: new Map(), bigrams: new Map(), candidates: new Map() };
  const parts: { document: SourceDocument; segments: readonly Segment[] }[] = [];
  for (const document of set.documents) {
    const segments = segment(document.text);
    parts.push({ document, segments });
    for (const part of segments) {
      for (const [at, token] of part.tokens.entries()) {
        tally.unigrams.set(token.key, (tally.unigrams.get(token.key) ?? 0) + 1);
        const next = part.tokens[at + 1];
        if (next !== undefined) {
          const bigram = `${token.key} ${next.key}`;
          tally.bigrams.set(bigram, (tally.bigrams.get(bigram) ?? 0) + 1);
        }
      }
    }
  }
  return { tally, parts };
}

/**
 * Extract and rank the candidates of a corpus.
 *
 * `considered` is the number of distinct runs the boundary rules let through before `minCount` and
 * `minCohesion` were applied, which is the only way a caller can tell "my threshold removed nine
 * hundred things" from "my tokeniser found nothing".
 */
export function extractCandidates(set: DocumentSet, options: CandidateOptions): CandidateReading {
  const resolved = resolveOptions(options);
  if (!('stopwords' in resolved)) {
    return {
      ok: false,
      reason: 'invalid-options',
      detail: `${resolved.detail}. ${CANDIDATE_REFUSAL_MEANING['invalid-options']}`,
    };
  }
  const { tally, parts } = tallyOf(set);
  for (const { document, segments } of parts) {
    for (const part of segments) {
      for (let at = 0; at < part.tokens.length; at += 1) {
        for (let words = 1; words <= resolved.maxWords; words += 1) {
          const run = part.tokens.slice(at, at + words);
          // A run shorter than `words` is the end of the segment: longer runs are only shorter.
          if (run.length < words) break;
          if (!admissible(run, resolved.stopwords)) continue;
          const span = spanOf(run);
          record(
            tally,
            run.map((token) => token.key),
            document.id,
            span,
            run.map((token) => token.surface).join(' '),
          );
        }
      }
    }
  }
  const documents = set.documents.length;
  const candidates: TermCandidate[] = [];
  for (const one of tally.candidates.values()) {
    if (one.count < resolved.minCount) continue;
    const cohesion = cohesionOf(one.words, tally, set.tokens);
    // The floor is a *phrase* floor: a single token scores `1` by definition and has no pair to be
    // cohesive with, so applying the threshold to it would remove every unigram in the corpus at the
    // default and leave an empty candidate list that looks like a tokeniser failure.
    if (one.words.length > 1 && cohesion < resolved.minCohesion) continue;
    candidates.push(
      Object.freeze({
        key: one.key,
        form: dominantForm(one.forms),
        forms: Object.freeze([...one.forms.keys()].sort(codePointCompare)),
        words: one.words.length,
        count: one.count,
        documents: one.documents.size,
        cohesion,
        salience: one.count * Math.log1p(documents / one.documents.size) * cohesion,
        span: Object.freeze({ docId: one.firstDoc, start: one.firstStart, end: one.firstEnd }),
      }),
    );
  }
  candidates.sort(
    (left, right) => right.salience - left.salience || codePointCompare(left.key, right.key),
  );
  return { ok: true, candidates: Object.freeze(candidates), considered: tally.candidates.size };
}
