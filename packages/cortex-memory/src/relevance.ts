/**
 * Query-term relevance: the signal that makes session selection a statement about the question.
 *
 * ## The measurement this repairs
 *
 * `selectSessionBudget` ranks sessions by `bestValue`, the highest `turn.value` in each. That is a correct
 * ranking rule, and with the values admission actually produces it is **not a ranking at all**. A turn's value
 * is `confidence * sourceTrust * (0.5 + 0.5 * recency)`, admission stamps `lastAccessedAt = createdAt = now`,
 * so `recency = exp(0) = 1` for every turn of one admission, and with `sourceTrust` at its default `0.5` and
 * no `confidenceFor` supplied every admitted turn carries exactly `0.5`. Measured directly on the synthetic
 * set (24 turns, one question): `distinct values: [0.5]`, `bestValue: 0.5` for all 24 sessions.
 *
 * So `bestValue` ties across the board and the sort falls through to its tie-break, `session.index` — arrival
 * order. A budget then keeps whichever sessions arrived first. The multi-session route was measured at
 * `all-gold 8.3%` while covering at least one gold turn for 91.7% of questions, which is exactly that shape:
 * the store holds the evidence and the selection spends the budget on the wrong sessions.
 *
 * ## Why this lives here, and why it is not `confidenceFor`
 *
 * `confidence.ts` records the alternative it rejected: word overlap with the question "is a better quality
 * proxy", but `AdmissionOptions.confidenceFor` is `(turn) => number` with no question in scope, so an overlap
 * signal would have to widen that signature or close over the question. Both are real, and the reason to
 * refuse them is that a mechanism verified through a signal reaching outside its own interface is not
 * verified.
 *
 * This module takes the third option that was not available then: the question enters at the **session
 * budget**, where ranking by session already happens and where the question is already a parameter of the
 * enclosing call. Nothing closes over anything — `lexicalRelevance(question, turn)` is a pure function of its
 * two arguments, the same discipline `PromptOptions.relevanceFor` follows.
 *
 * ## What makes the signal admissible
 *
 * The four criteria are `confidence.ts`'s, and they are the same criteria because they are properties of a
 * measurement rather than of one callback:
 *
 * 1. **deterministic** — same pair, same value, on every run and machine;
 * 2. **content-only** — a function of the two strings, never of an ordinal or a clock;
 * 3. **I/O-free and model-free** — no embedding, no LLM. That is what lets `cortex-memory` keep its
 *    `cortex-core`-only dependency, and it is why the adapter that uses this signal declares
 *    `build: 'none'` rather than `'embedding'`;
 * 4. **bounded and non-degenerate** — in `[0, 1]`, and not constant over a real context.
 *
 * ## The two terms, and why it is not one
 *
 * Coverage — the share of the question's content terms present in the turn — is the term that finds evidence.
 * On its own it has a known failure: a long turn mentioning every word of the question scores as well as the
 * one turn that states the answer, and multi-session questions are precisely the ones whose contexts contain
 * long turns.
 *
 * Order — the share of the question's adjacent term pairs that appear adjacent in the turn, in the same order
 * — is the term that separates those two. It is weak on its own (a turn that repeats one pair scores `1`), and
 * it is not weak as a tie-break, which is the only role the weight gives it.
 *
 * The weights are `0.85 / 0.15` and they are a **decision, not a fit**: coverage dominates because it is the
 * term with a defensible reading ("this turn mentions what was asked"), and order is a bonus that cannot
 * promote a turn mentioning nothing. A fitted weight would need a tuning corpus, and a corpus is the thing
 * whose answers this signal must not encode.
 */

import {
  analyseEnglish,
  createTokenizer,
  type AnalyzerName,
  type Tokenizer,
  type TokenizerToken,
} from '@agentix-e/cortex-core';

/**
 * Words removed before matching.
 *
 * Function words only — articles, copulas, prepositions, pronouns, auxiliaries. Question words (`when`,
 * `where`, `how many`, `first`, `last`) and numerals are **kept**: they are the discriminating content of
 * temporal and counting questions, and dropping them is the classic way a lexical signal becomes blind to a
 * whole capability. `confidence.ts`'s `completeness` family is exactly the one that would suffer.
 *
 * Deliberately a small literal set rather than a corpus-derived list. A list fitted to a benchmark's term
 * distribution is a list that encodes the benchmark.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'but',
  'by',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'him',
  'his',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'me',
  'my',
  'of',
  'on',
  'or',
  'our',
  'she',
  'so',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'to',
  'was',
  'we',
  'were',
  'what',
  'which',
  'while',
  'who',
  'whom',
  'will',
  'with',
  'would',
  'you',
  'your',
]);

/**
 * How much of the score comes from term coverage.
 *
 * Stated as its own constant so the complementary weight is not a second literal that can disagree with it.
 */
const COVERAGE_WEIGHT = 0.85;

/**
 * The key two terms are compared on: the surface word itself, or its English stem.
 *
 * ## Why this is a parameter and not a tokeniser of its own
 *
 * Because "does this turn mention what was asked" is asked by four modules -- the ranker, the postings, the
 * excerpt window and the resolution form -- and a second tokeniser would let them answer it differently. The
 * index and the query agree by construction only if they are read through the same function, which is the
 * same argument {@link TermWeight} carries one level up: a name cannot disagree with itself, and two
 * implementations of one name can.
 *
 * ## Why the surface form is kept and only the key moves
 *
 * `ContentToken.at` is an offset into the **original** string, and both consumers of that offset -- the excerpt
 * window and the resolution form -- cut the original characters. A stem is not a substring (`studies` stems to
 * `studi`), so rewriting the token would make every window unplaceable. The token therefore keeps the surface
 * offsets and carries the key; a caller that wants characters reads `at`, and a caller that wants matches reads
 * `term`.
 *
 * ## Why the default is the surface form
 *
 * Because it is what every archived artifact was produced under. `none` returns the term unchanged, so the
 * default path is not "the same arithmetic" but the same value, and a run that spelled nothing cannot differ
 * from one that predates the option. The measured price of the other value is on the BEIR arm
 * (`docs/MEASURE-LEXICAL-FLOOR.md`); whether it transfers to a question-against-turn coverage score is a
 * question this file does not answer, which is why the option exists rather than the default.
 *
 * A term the English analysis drops entirely -- its own stop list contains the surface word -- keys to the
 * empty string, and {@link contentTokens} drops it. That cannot happen for a word this module's
 * {@link STOPWORDS} already removed, and it is spelled out because `analyseEnglish('the')` returning `[]` is
 * a fact about the other module's list rather than about this one's.
 */
function matchKey(analysis: AnalyzerName, term: string): string {
  if (analysis === 'none') return term;
  const stems = analyseEnglish(term);
  return stems.length === 0 ? '' : (stems[0] as string);
}

/**
 * The tokenizer every consumer of this module now reads through.
 *
 * Resolved once per process: the identity it reports (`id`, `version`, `degraded`) is the identity of the
 * tokens that were produced, and resolving per call could let one process split one question two ways if
 * the runtime were stubbed between calls. Its CJK half is the repair this module's history asks for --
 * before it, `[a-z0-9]+` returned no term for any Chinese sentence, `SearchIndex`'s lexical arm scored
 * R@1 1/120 on Chinese questions and `planEvidenceRoom` answered `unsignalled` 120/120.
 */
const TOKENIZER: Tokenizer = createTokenizer();

/**
 * CJK function words removed before matching.
 *
 * The counterpart of {@link STOPWORDS} for Chinese: particles, pronouns, copulas, prepositions,
 * conjunctions and classifiers. Kept as small and literal as the English list for the same reason -- a
 * list fitted to a corpus encodes that corpus. A single-character CJK term is **not** dropped by length
 * the way Latin single letters are: `猫` is a word, where `s` is the tail of a contraction.
 */
const CJK_STOPWORDS: ReadonlySet<string> = new Set([
  '的',
  '了',
  '在',
  '是在',
  '我的',
  '你的',
  '他的',
  '她的',
  '它的',
  '我们',
  '你们',
  '他们',
  '她们',
  '它们',
  '咱们',
  '是',
  '我',
  '你',
  '他',
  '她',
  '它',
  '们',
  '这',
  '那',
  '吗',
  '呢',
  '吧',
  '啊',
  '呀',
  '哦',
  '嗯',
  '和',
  '与',
  '及',
  '或',
  '而',
  '但',
  '把',
  '被',
  '让',
  '给',
  '从',
  '向',
  '对',
  '于',
  '为',
  '以',
  '之',
  '其',
  '所',
  '者',
  '就',
  '也',
  '都',
  '不',
  '没',
  '有',
  '去',
  '来',
  '到',
  '得',
  '着',
  '过',
  '个',
]);

/** Whether a token is a CJK ideograph term, and so follows the Chinese stop list rather than the Latin one. */
function isCjkToken(token: TokenizerToken): boolean {
  return /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}]/u.test(token.term);
}

/**
 * Split a string into matchable terms, in order.
 *
 * Latin tokens are maximal runs of `[a-z0-9]` after lowercasing through the shared tokenizer contract, so
 * `alice's` becomes `alice` and `s`, apostrophes don't join words that were never joined, and hyphenated
 * compounds become their parts. Digits survive: a date, a price and a count are content, and a tokeniser that
 * drops them makes every temporal and counting question look like an empty question. This half is unchanged
 * from the regex it replaces: every archived reading of the signal is a reading of these terms.
 *
 * CJK runs are segmented into words by the same tokenizer (`Intl.Segmenter` when the runtime has it, a
 * deterministic bigram fallback otherwise). `length >= 2` still drops the single letters the Latin split
 * produces (`s`, `t`, `d`); CJK single-character terms are kept unless they are in `CJK_STOPWORDS`, because
 * a single CJK character can be a whole word.
 *
 * Returns duplicates. Coverage needs the distinct set and order needs the sequence, and building one from the
 * other would make the two terms read the same input differently.
 *
 * Exported because `retrieval/search-index.ts` builds its postings over the same terms, and because
 * `excerpt.ts` asks the same question of a turn's **title case** text -- a turn is full of `I` and `The`, and a
 * cut placed by rules looser than the ranker's would remove the turn the ranker chose. Two tokenisers would be
 * two definitions of "the question mentions this", and an index whose candidate set disagrees with the scorer
 * that ranks it can drop the one turn the scorer would have ranked first -- a difference that surfaces as a
 * slightly worse ranking rather than as a defect.
 *
 * Defined as {@link contentTokens}' terms rather than as its own split, so the two cannot drift: a tokeniser
 * change that reached one and not the other is the shape of defect this repository keeps finding.
 */
export function contentTerms(text: string, analysis: AnalyzerName = 'none'): string[] {
  return contentTokens(text, analysis).map((token) => token.term);
}

/**
 * One matchable term and where it sits in the string it came from.
 *
 * The offset is the reason this exists next to {@link contentTerms} rather than inside it: the excerpt rule in
 * `excerpt.ts` has to place a **window** around a match, and a list of terms with no positions cannot say where
 * the window goes. Deriving those positions with a second tokeniser would give the repository two definitions of
 * "the question mentions this word" -- one for ranking, one for cutting -- and a cut placed by a different rule
 * than the ranking is a cut that can remove the turn the ranking chose.
 *
 * Offsets are UTF-16 code-unit indices from the shared tokenizer over the **original** string, because a split
 * of a lowercased copy loses them: `text.toLowerCase().split(...)` cannot report where each piece began. They
 * agree with the legacy regex on every Latin input a corpus holds -- both lowercase before comparing, both
 * treat `alice's` as `alice` and `s`, both keep digits -- and `contentTerms` is defined as this function's
 * terms so they cannot drift apart.
 */
export function contentTokens(text: string, analysis: AnalyzerName = 'none'): ContentToken[] {
  const out: ContentToken[] = [];
  for (const token of TOKENIZER.tokens(text)) {
    // CJK terms follow the Chinese stop list and are never stemmed: `analyseEnglish` is a Latin stemmer, and
    // running it over a Chinese word would key a term by rules written for another script.
    if (isCjkToken(token)) {
      if (!CJK_STOPWORDS.has(token.term)) out.push({ term: token.term, at: token.at });
      continue;
    }
    // The length and stop-word tests read the **surface** word, and the key is derived after them. The list
    // above is a list of surface words, so testing a stem against it would apply it to words it never named --
    // in whichever direction the stemmer happened to move them -- and a stop-word rule that fires on a word
    // nobody wrote is a rule about a different word.
    if (token.term.length >= 2 && !STOPWORDS.has(token.term)) {
      const term = matchKey(analysis, token.term);
      if (term !== '') out.push({ term, at: token.at });
    }
  }
  return out;
}

/** A content term, and the index of its first character in the text it was read from. */
export type ContentToken = {
  readonly term: string;
  readonly at: number;
};

/**
 * What one query term is worth, for a scorer that knows more about it than its spelling.
 *
 * ## Why this is a parameter and not a second scorer
 *
 * Because coverage counting every term as one is a **defect with a size**, and the size is measured. On the
 * twenty-one questions of `S14` that delivered no gold turn, twenty carried a gold turn the scorer had ranked
 * above zero and then lost to a distractor repeating the question's generic words:
 *
 * ```
 * Q: "How many bikes do I own?"             gold 0.425  matched bikes, how
 *                                          deliv 0.637  matched how, many, own  (the noun is absent)
 * Q: "Suggest some activities ... commute"  gold 0.386  matched commute, during, some
 *                                          deliv 0.693  matched activities, can, suggest, some, during
 * ```
 *
 * Three matched function-ish words beat one matched noun because coverage divides by term **count**. The
 * discriminating term is exactly the rare one, and rarity is a property of a corpus rather than of the pair —
 * which is why the weight is a parameter here and the constant below is `1` for every term.
 *
 * `lexicalRelevance(q, t)` is therefore still the corpus-free definition: a caller with no corpus, including
 * `PromptOptions.relevanceFor`, gets the behaviour every archived artifact was produced under. An index has a
 * corpus and passes a weight derived from it (`SearchIndexOptions.lexicalWeighting`).
 */
export type TermWeight = (term: string) => number;

/**
 * How relevant `turn` is to `question`, in `[0, 1]`.
 *
 * `0` when the question carries no content terms, because there is nothing to match and a non-zero value
 * would be a score for a question that was never asked. `0` is also what a turn sharing no term scores, and
 * those two cases are genuinely the same answer: no evidence.
 *
 * A question that repeats a term is counted once for coverage — `set` semantics, because a question asking
 * "when when" is one question — and every occurrence for order, because adjacency is positional.
 *
 * `weight` values the terms; absent means every term is worth `1`, which is the flat coverage this function
 * has always computed — and, because the sum of `n` ones is exactly `n`, the same floating-point result.
 *
 * `analysis` decides what two words are compared **as**, and its default keeps this function's published
 * value: `none` compares surface words, which is every archived reading of this signal. `english` compares
 * stems, so `bikes` reaches `bike` and `studies` reaches `studi`; the coverage denominator is the count of
 * distinct question **keys**, so a question naming both forms of one word asks one thing. The axis exists
 * because the BEIR arm priced stemming for documents and queries (`docs/MEASURE-LEXICAL-FLOOR.md`), and a
 * price measured on nDCG over long documents is not a price for a coverage score over turns — the transfer is
 * the question, so the value is a parameter rather than a new default.
 */
export function lexicalRelevance(
  question: string,
  turn: string,
  weight?: TermWeight,
  analysis: AnalyzerName = 'none',
): number {
  const asked = contentTerms(question, analysis);
  if (asked.length === 0) return 0;

  const wanted = [...new Set(asked)];
  const seen = new Set(contentTerms(turn, analysis));

  let covered = 0;
  let available = 0;
  for (const term of wanted) {
    const worth = weight === undefined ? 1 : weight(term);
    available += worth;
    if (seen.has(term)) covered += worth;
  }
  // A weight function that values every term at zero says the question names nothing discriminating, which
  // is the same statement as "no content terms" and is answered the same way. It cannot arise from the
  // index's own weighting -- the smoothed inverse document frequency is strictly positive -- but a caller
  // may pass any function, and `0 / 0` here would be `NaN` reaching a sort.
  const coverage = available === 0 ? 0 : covered / available;

  // Adjacency over the distinct sequence: a question that repeats a term should not have its order score
  // diluted by the repetition, and the pairs that matter are the pairs it asks in.
  const presented = contentTerms(turn, analysis);
  const adjacent = new Set<string>();
  for (let index = 0; index + 1 < presented.length; index += 1) {
    adjacent.add(`${presented[index]} ${presented[index + 1]}`);
  }

  let pairs = 0;
  let hit = 0;
  for (let index = 0; index + 1 < wanted.length; index += 1) {
    pairs += 1;
    if (adjacent.has(`${wanted[index]} ${wanted[index + 1]}`)) hit += 1;
  }
  // A one-term question has no pairs, and `hit / pairs` would be `0/0`. The order term is then taken to be the
  // coverage term, so the score is exactly `coverage` and never above it: a question that could not express an
  // order must not be scored as though it had expressed one. Reporting `0` instead would sink every
  // single-term question below every two-term one for a reason that is about the question's length, not the
  // turn's content.
  const order = pairs === 0 ? coverage : hit / pairs;

  return COVERAGE_WEIGHT * coverage + (1 - COVERAGE_WEIGHT) * order;
}
