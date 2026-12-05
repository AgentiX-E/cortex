/**
 * Deterministic, host-observed adoption signal (issue #1 gate 3).
 *
 * ## Why this exists
 *
 * The learning loop's gate 3 needs a post-hoc score the consuming host actually
 * observed, one that is neither a self-reported string nor the evaluator's
 * `correct` verdict. MERIT (arXiv:2609.05441) measured that a reader acts on a
 * correctly retrieved value only ~55% of the time: retrieval quality and adoption
 * are different quantities. TIDE (arXiv:2609.37544) showed that a retrieved item
 * which did not change the decision earns no credit. This module is the
 * product-side observation those findings call for, computable with no model and
 * no network from data the host already holds: the answer it produced and the
 * turns it was given to produce it.
 *
 * ## The circularity guard is structural
 *
 * {@link AdoptionInput} accepts ONLY `answer` and `turns`. There is no
 * `groundTruth`, no `correct`, no score label. A caller cannot smuggle the
 * evaluator's verdict into the signal, because there is no field to put it in --
 * so the result can never be "the answer was scored correct, therefore the memory
 * was adopted". Fitting a calibrator on such a signal and testing accuracy is not
 * the circular argument PREREG-LEARNING-LOOP-EFFECT.md §2.1 rejects.
 *
 * ## What the score means
 *
 * Content tokens are letters/digits (Unicode), lowercased, with a stopword list
 * removed and length > 2. A single retrieved turn's coverage is how many of the
 * answer's content tokens appear in that turn on word boundaries. `score` is the
 * BEST single-turn coverage: one turn explaining the whole answer is adoption;
 * tokens scattered across turns with no single explainer are not (the reader may
 * have synthesised them from its own knowledge). Numeric tokens use exact
 * word-boundary equality so `42` is not borrowed from `142`.
 *
 * The function is pure, deterministic and never mutates its inputs. Every reason
 * string is a fact about the inputs, so a caller can distinguish "no answer
 * content" from "no evidence" from a genuine low-adoption reading rather than
 * reading a fabricated zero.
 */

/** The only inputs: what the reader produced and what it was given. */
export type AdoptionInput = {
  /** The host's answer text after the task. No ground truth is accepted. */
  readonly answer: string;
  /** The retrieved turns the reader was shown, in delivered order. */
  readonly turns: readonly string[];
};

/** Why the score has the value it has, so a zero is never ambiguous. */
export type AdoptionReason = 'adopted' | 'partial' | 'no-evidence' | 'no-content-tokens';

/** The host-observed adoption reading. */
export type Adoption = {
  /** Best single-turn coverage of the answer's content tokens, in [0, 1]. */
  readonly score: number;
  /** Number of retrieved turns covering at least one answer content token. */
  readonly matchedTurns: number;
  /**
   * Index of the turn that best explains the answer, or -1 when none does.
   * The host maps this to a memory id when it records the verdict; -1 means the
   * answer is unattributed, so no credit should be assigned.
   */
  readonly bestTurnIndex: number;
  /** Distinct answer tokens covered by the best turn, in answer order. */
  readonly coveredTokens: readonly string[];
  /** All answer content tokens, in answer order, de-duplicated. */
  readonly answerTokens: readonly string[];
  readonly reason: AdoptionReason;
};

/**
 * Tokens that carry no evidence about which memory was used. Kept deliberately
 * small and generic: the point is grammatical filler, not domain vocabulary, so
 * a content word in any subject area stays attributable.
 */
const STOPWORDS = new Set(
  (
    'a an the of in on at to for from with by is are was were be been being it its ' +
    'this that these those i you he she they we my your his her their our me him ' +
    'them us as and or but if then than so not no do does did have has had can ' +
    'could would should will may might must about into over under again further ' +
    'once there here when where why how all any both each few more most other ' +
    'some such only own same too very just don now name one two three what which ' +
    'who whom whose while during before after above below up down out off'
  ).split(' '),
);

const TOKEN_RE = /[^\W_]+/gu;

/** Distinct content tokens of a text, in first-appearance order. */
function contentTokens(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of text.toLowerCase().match(TOKEN_RE) ?? []) {
    // Pure numbers are content (an answer "42" must be attributable), so the
    // length floor applies only to alphabetic tokens. Stopwords and duplicates
    // are dropped for every token.
    const numeric = /^\d+$/.test(match);
    if ((!numeric && match.length <= 2) || STOPWORDS.has(match) || seen.has(match)) continue;
    seen.add(match);
    result.push(match);
  }
  return result;
}

/** Word-boundary presence of a token in a lowercased haystack. */
function containsToken(lowerHaystack: string, token: string): boolean {
  let index = lowerHaystack.indexOf(token);
  while (index !== -1) {
    // charAt(-1) is already the empty string, so the former `index === 0 ? ''`
    // branch was dead: both arms produced the same leading boundary. Removed
    // rather than retained for a test that could not distinguish the two.
    const before = lowerHaystack.charAt(index - 1);
    const after = lowerHaystack.charAt(index + token.length);
    const leftOk = before === '' || !/[\p{L}\p{N}]/u.test(before);
    const rightOk = after === '' || !/[\p{L}\p{N}]/u.test(after);
    if (leftOk && rightOk) return true;
    index = lowerHaystack.indexOf(token, index + 1);
  }
  return false;
}

/**
 * Compute the host-observed adoption of retrieved turns by the produced answer.
 *
 * Pure and total: any string inputs produce a reading; malformed or empty inputs
 * are reported with an explicit reason rather than an exception or a fabricated
 * score. See the module header for the meaning of `score` and the circularity
 * guard.
 */
export function adoptionOf(input: AdoptionInput): Adoption {
  const answerTokens = contentTokens(input.answer ?? '');
  if (answerTokens.length === 0) {
    return {
      score: 0,
      matchedTurns: 0,
      bestTurnIndex: -1,
      coveredTokens: [],
      answerTokens: [],
      reason: 'no-content-tokens',
    };
  }

  const turns = input.turns ?? [];
  if (turns.length === 0) {
    return {
      score: 0,
      matchedTurns: 0,
      bestTurnIndex: -1,
      coveredTokens: [],
      answerTokens,
      reason: 'no-evidence',
    };
  }

  const lowered = turns.map((turn) => String(turn ?? '').toLowerCase());
  let bestScore = 0;
  let bestCovered: string[] = [];
  let bestTurnIndex = -1;
  let matchedTurns = 0;

  for (let index = 0; index < lowered.length; index += 1) {
    const haystack = lowered[index] ?? '';
    const covered = answerTokens.filter((token) => containsToken(haystack, token));
    if (covered.length > 0) matchedTurns += 1;
    const score = covered.length / answerTokens.length;
    // Strict `>` keeps the first best turn on a tie, so attribution is a
    // function of the inputs and not of iteration accident.
    if (score > bestScore) {
      bestScore = score;
      bestCovered = covered;
      bestTurnIndex = index;
    }
  }

  const reason: AdoptionReason =
    bestScore >= 1 ? 'adopted' : bestScore > 0 ? 'partial' : 'no-evidence';
  return {
    score: bestScore,
    matchedTurns,
    bestTurnIndex,
    coveredTokens: bestCovered,
    answerTokens,
    reason,
  };
}
