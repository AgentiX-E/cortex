/**
 * Knowledge questions: a deterministic, extractive answer over the passages a portal holds.
 *
 * ## What this is and what it deliberately is not
 *
 * The portal answers a question by finding the passages a person already extracted, ranking them by
 * how often the question's terms occur in them, and returning one sentence of the best passage as
 * the answer with the passage ids as citations. There is no model call and no generation: the
 * answer is a substring of the source, so a person can check it by reading the passage it cites,
 * and the same question over the same passages always returns the same answer. This is the classic
 * extractive retrieval shape (term-frequency ranking with a sentence selection step) — the floor a
 * portal can offer while the LLM proposer path is still unwired, and the citation discipline that
 * path will have to keep when it lands.
 *
 * ## Ranking and tie-breaking
 *
 * Tokens are lowercase alphanumeric runs; question words shorter than {@link QA_MIN_TERM_LENGTH}
 * characters or in the closed stop-word list are dropped and the rest are deduplicated in order of
 * first appearance. A passage's score is the sum over the question's terms of how many times the
 * term occurs in the passage; passages with a zero score are not hits. Hits sort by score
 * descending and, on a tie, keep passage order — so the order is a total order on the input and
 * never depends on sort stability. Only the first {@link QA_MAX_HITS} hits are returned and only
 * the first {@link QA_MAX_CITATIONS} of them are cited.
 *
 * ## Argument checking
 *
 * A malformed call is a programming error and throws; a well-formed question that matches nothing
 * is an outcome (`no-match`) with a null answer. The split matters because the HTTP layer maps
 * body shape to 400 and a legitimate "not found" to 200.
 */

/** One piece of extracted text a question may be answered from. */
export type Passage = {
  readonly id: string;
  readonly text: string;
};

/** One ranked passage: its score and the question terms it carries. */
export type QaHit = {
  readonly id: string;
  readonly score: number;
  readonly matched: readonly string[];
};

/** How a question ended: answered, or the named reason there is no answer. */
export type QaOutcome = 'answered' | 'empty-question' | 'no-terms' | 'no-passages' | 'no-match';

/** The answer to one question: the cited sentence, the citations and the ranked hits. */
export type QaAnswer = {
  readonly question: string;
  readonly terms: readonly string[];
  readonly outcome: QaOutcome;
  readonly answer: string | null;
  readonly citations: readonly string[];
  readonly hits: readonly QaHit[];
};

/** The shortest token that can be a question term. */
export const QA_MIN_TERM_LENGTH = 2;

/** The most ranked hits an answer reports. */
export const QA_MAX_HITS = 5;

/** The most passage ids an answer cites. */
export const QA_MAX_CITATIONS = 3;

/** Function words that carry no retrieval signal; closed on purpose so the list can be tested. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'did',
  'do',
  'does',
  'for',
  'from',
  'has',
  'have',
  'how',
  'in',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'with',
]);

const TOKEN = /[a-z0-9]+/g;

/** Every lowercase alphanumeric token of a text, in order. */
function tokensOf(text: string): string[] {
  return text.toLowerCase().match(TOKEN) ?? [];
}

/** Count how many times a token occurs in a token list. */
function occurrences(tokens: readonly string[], term: string): number {
  let count = 0;
  for (const token of tokens) if (token === term) count += 1;
  return count;
}

/** The question's distinct terms, in order of first appearance. */
function termsOf(question: string): readonly string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of tokensOf(question)) {
    if (token.length < QA_MIN_TERM_LENGTH || STOP_WORDS.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    terms.push(token);
  }
  return terms;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkPassages(passages: unknown): readonly Passage[] {
  if (!Array.isArray(passages)) throw new Error('askKnowledge needs passages as an array');
  for (const passage of passages) {
    if (
      !isRecord(passage) ||
      typeof passage['id'] !== 'string' ||
      passage['id'].trim() === '' ||
      typeof passage['text'] !== 'string'
    ) {
      throw new Error('askKnowledge needs every passage to carry a non-blank id and string text');
    }
  }
  return passages as readonly Passage[];
}

/** Rank passages for the question terms; stable on ties, zero-score passages dropped. */
function rankPassages(terms: readonly string[], passages: readonly Passage[]): readonly QaHit[] {
  const hits: {
    readonly id: string;
    readonly score: number;
    readonly matched: readonly string[];
    readonly order: number;
  }[] = [];
  for (const [order, passage] of passages.entries()) {
    const tokens = tokensOf(passage.text);
    let score = 0;
    const matched: string[] = [];
    for (const term of terms) {
      const count = occurrences(tokens, term);
      if (count === 0) continue;
      score += count;
      matched.push(term);
    }
    if (score > 0) hits.push({ id: passage.id, score, matched, order });
  }
  hits.sort((left, right) => right.score - left.score || left.order - right.order);
  return hits.slice(0, QA_MAX_HITS).map(({ id, score, matched }) => ({ id, score, matched }));
}

/** Pick the sentence of the top passage that carries the most question-term occurrences. */
function bestSentence(text: string, terms: readonly string[]): string {
  let best = '';
  let bestScore = -1;
  for (const raw of text.split(/(?<=[.!?])\s+|\n+/)) {
    const sentence = raw.trim();
    if (sentence === '') continue;
    const tokens = tokensOf(sentence);
    let score = 0;
    for (const term of terms) score += occurrences(tokens, term);
    if (score > bestScore) {
      best = sentence;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Answer a question from passages: rank, cite, and extract one sentence.
 *
 * Throws when the question is not a string or when a passage is not an object with a non-blank
 * string id and a string text; returns an outcome for every well-formed call.
 */
export function askKnowledge(question: string, passages: readonly Passage[]): QaAnswer {
  if (typeof question !== 'string') throw new Error('askKnowledge needs the question as a string');
  const checked = checkPassages(passages);
  const terms = termsOf(question);
  const none = (outcome: QaOutcome, hits: readonly QaHit[] = []): QaAnswer =>
    Object.freeze({
      question,
      terms,
      outcome,
      answer: null,
      citations: Object.freeze([]),
      hits,
    });
  if (question.trim() === '') return none('empty-question');
  if (terms.length === 0) return none('no-terms');
  if (checked.length === 0) return none('no-passages');
  const hits = rankPassages(terms, checked);
  if (hits.length === 0) return none('no-match');
  const top = hits[0] as QaHit;
  const passage = checked.find((one) => one.id === top.id) as Passage;
  const answer = bestSentence(passage.text, terms);
  return Object.freeze({
    question,
    terms,
    outcome: 'answered',
    answer,
    citations: Object.freeze(hits.slice(0, QA_MAX_CITATIONS).map((hit) => hit.id)),
    hits: Object.freeze(hits),
  });
}
