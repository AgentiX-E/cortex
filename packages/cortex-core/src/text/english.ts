/**
 * The English analyzer: `Porter` stemming and `Lucene`'s 33-word stop list, as one function over a text.
 *
 * ## Why this file exists next to a module that says it has no stemmer
 *
 * `documents.ts` states, and means, that the *tokeniser* knows no stopword list and no stemmer: what it
 * produces is a span a reader can count characters into, and a stem has no span. This file is the other
 * half of that sentence. Analysis is a property of a *retrieval arm*, not of a text: `BM25` over an
 * unstemmed corpus and `BM25` over a stemmed one are two arms with two scores, and until both exist
 * here, the difference between them — measured at `−6.9` nDCG@10 points on three `BEIR` datasets — is a
 * number this repository quoted from somebody else's harness instead of producing.
 *
 * So the analyzer is an argument to the index (`bm25Index(set, {}, 'english')`) and never a default.
 * The published readings were taken without it; a reading taken with it is a different arm and says so
 * in `LexicalIndex.analyzer`.
 *
 * ## Why this exact pair of operations
 *
 * `Pyserini`'s `BM25 flat` condition, which every anchor in `beir.ts` was read at, runs `Lucene`'s
 * `EnglishAnalyzer`: possessive stripping, lowercasing, that 33-word stop list, then `PorterStemmer`.
 * Implementing a *different* normalisation (an s-stripper, a lemmatiser, a Porter2) and then comparing
 * its score to the anchor would attribute the difference between two analyzers to "the analyzer",
 * which is the decomposition defect this campaign keeps finding in its own instruments. The residual
 * left after this file is the difference between this `Porter` and `Lucene`'s port of it — a much
 * smaller and much more specific claim.
 *
 * The stemmer is the 1980 definition, not an approximation of it. Its tests are the paper's own
 * appendix, one block per step, because the only falsifiable statement about a stemmer is "it produces
 * the published output", and a table of pairs invented alongside the implementation cannot make it.
 */

import { tokenise } from './tokenise.js';

/**
 * Which analysis an index was built with, and therefore which analysis a query must be read through.
 *
 * A union rather than a function so that the two arms are a closed set: an analyzer passed as a
 * callback makes every reading's provenance a printed function body, and makes "the query used the
 * same analysis as the index" a claim nothing checks. Here the index *is* the analyzer's record.
 */
export type AnalyzerName = 'none' | 'english';

/**
 * The 33 words `Lucene`'s `EnglishAnalyzer` removes, in its order.
 *
 * Not a curated list and not this repository's opinion: it is `EnglishAnalyzer.ENGLISH_STOP_WORDS_SET`,
 * copied so that a query of `the` and a query of `zinc` differ for the reason the anchored harness says
 * they differ. A shorter list would leave the arm looking better than it is on queries whose only
 * shared term is a function word, and a longer one would delete terms the anchor scores.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'for',
  'if',
  'in',
  'into',
  'is',
  'it',
  'no',
  'not',
  'of',
  'on',
  'or',
  'such',
  'that',
  'the',
  'their',
  'then',
  'there',
  'these',
  'they',
  'this',
  'to',
  'was',
  'will',
  'with',
]);

/** The two spellings of the English possessive apostrophe, both of which the tokeniser keeps inside a token. */
const POSSESSIVE = ["'s", '\u2019s'] as const;

/**
 * Remove a trailing English possessive from one token.
 *
 * `tokenise` keeps `Alzheimer's` as one token because splitting it would produce `alzheimer` and `s`,
 * and the second is not a word. Stripping the possessive is the analyzer's job for the same reason the
 * stop list is: it is a fact about English, and the tokeniser refuses to hold facts about language.
 *
 * Only the `'s` form is removed. A bare trailing apostrophe (`teachers'`) is already absent from the
 * token, because the tokeniser's run requires a letter after the apostrophe, so there is nothing left
 * to strip — a second rule for it would be a branch no token can enter.
 */
function stripPossessive(key: string): string {
  for (const suffix of POSSESSIVE) {
    if (key.endsWith(suffix)) return key.slice(0, -suffix.length);
  }
  return key;
}

/**
 * `Porter`'s stemmer, over one lowercase word.
 *
 * ## How the code is shaped, and why
 *
 * The algorithm is a sequence of suffix rules, each guarded by a *measure* `m` — the number of times the
 * stem so far runs vowel-then-consonant. It is written here with `stem` and the two cursors `k` (the last
 * index the algorithm still considers) and `j` (the last index of the stem a rule left behind), which is
 * how the paper states it, because the alternative — a regex per rule — cannot express `m`, and the
 * rules without `m` are the ones that produce `hop` from `hopping` and `hiss` from `hissing`.
 *
 * `charAt` is used for every read: it returns `''` outside the word rather than `undefined`, which makes
 * "the character before the first one" a value that matches no suffix instead of a branch that has to be
 * guarded. `stem` is never truncated until the end; `k` is the end, and the returned slice is `k + 1`
 * characters, which is exactly the paper's `b[0..k]`.
 */
function stemOf(word: string): string {
  // The paper's first line. `m` over a word with no stem to measure is zero, and every rule below is a
  // statement about the part before a suffix, so there is nothing here to decide.
  if (word.length < 3) return word;
  let stem = word;
  let k = word.length - 1;
  let j = 0;

  const consonant = (index: number): boolean => {
    const char = stem.charAt(index);
    if (char === 'a' || char === 'e' || char === 'i' || char === 'o' || char === 'u') return false;
    // `y` is a consonant at the start of a word and a vowel after one. This single line is the whole
    // reason `sky` stays `sky` while `happy` becomes `happi`.
    if (char === 'y') return index === 0 ? true : !consonant(index - 1);
    return true;
  };

  /** `m`: the number of vowel-then-consonant runs in the stem `0…j`. */
  const measure = (): number => {
    let count = 0;
    let index = 0;
    while (index <= j && consonant(index)) index += 1;
    while (index <= j) {
      while (index <= j && !consonant(index)) index += 1;
      if (index > j) return count;
      count += 1;
      while (index <= j && consonant(index)) index += 1;
    }
    return count;
  };

  /** Whether the stem `0…j` contains a vowel at all, which is what `-ed` and `-ing` removal requires. */
  const vowelInStem = (): boolean => {
    for (let index = 0; index <= j; index += 1) if (!consonant(index)) return true;
    return false;
  };

  /** Two equal consonants ending at `index`; the pair that `hopping -> hop` removes one of. */
  const doubleConsonant = (index: number): boolean =>
    stem.charAt(index) === stem.charAt(index - 1) && consonant(index);

  /** A consonant-vowel-consonant run ending at `index`, and not ending in `w`, `x` or `y`. */
  const cvc = (index: number): boolean => {
    if (index < 2 || !consonant(index) || consonant(index - 1) || !consonant(index - 2))
      return false;
    const char = stem.charAt(index);
    return char !== 'w' && char !== 'x' && char !== 'y';
  };

  /**
   * Whether the word ends with `suffix`, and if so where the stem ends.
   *
   * On success `j` becomes the last index of the stem, which is why this is not a predicate: the rule
   * that fires needs both answers and computing the stem end twice is how the two answers disagree.
   */
  const ends = (suffix: string): boolean => {
    const start = k - suffix.length + 1;
    if (start < 0) return false;
    for (let offset = 0; offset < suffix.length; offset += 1) {
      if (stem.charAt(start + offset) !== suffix.charAt(offset)) return false;
    }
    j = start - 1;
    return true;
  };

  /** Replace everything after `j` with `suffix`. */
  const setTo = (suffix: string): void => {
    stem = stem.slice(0, j + 1) + suffix;
    k = j + suffix.length;
  };

  /** Replace everything after `j` with `suffix`, but only if the stem has measure above zero. */
  const replaceIfMeasured = (suffix: string): void => {
    if (measure() > 0) setTo(suffix);
  };

  // Step 1a: plurals, tested longest first, because the shortest rule would turn `sses` into `sse` and
  // no later step repairs it. The two branches that do not replace a suffix move `k` instead of
  // calling `setTo`, which is the paper's own distinction: nothing is substituted, so `j` is untouched.
  if (stem.charAt(k) === 's') {
    if (ends('sses')) k -= 2;
    else if (ends('ies')) setTo('i');
    else if (stem.charAt(k - 1) !== 's') k -= 1;
  }

  // Step 1b: `-eed` is removed only over a measured stem, while `-ed` and `-ing` are removed whenever
  // the stem still holds a vowel — `sing` has no vowel before `ing`, and removing it would leave `s`.
  if (ends('eed')) {
    replaceIfMeasured('ee');
  } else if ((ends('ed') || ends('ing')) && vowelInStem()) {
    k = j;
    if (ends('at')) setTo('ate');
    else if (ends('bl')) setTo('ble');
    else if (ends('iz')) setTo('ize');
    else if (doubleConsonant(k)) {
      k -= 1;
      // `-ll`, `-ss` and `-zz` are kept: `fall`, `hiss` and `fizz` are words and `fal`, `his`, `fiz`
      // are not. Every other doubled consonant loses one letter, so `hopping` becomes `hop`.
      const char = stem.charAt(k);
      if (char === 'l' || char === 's' || char === 'z') k += 1;
    } else if (measure() === 1 && cvc(k)) {
      setTo('e');
    }
  }

  // Step 1c: a final `y` after a consonant becomes `i`, which is what makes `happy` and `happi` one term.
  if (ends('y') && vowelInStem()) stem = stem.slice(0, k) + 'i' + stem.slice(k + 1);

  // Step 2: derivational suffixes, dispatched on the letter before the suffix. The switch is the paper's:
  // a suffix can only be reached from one penultimate letter, so this is an index and not a decision.
  switch (stem.charAt(k - 1)) {
    case 'a':
      if (ends('ational')) replaceIfMeasured('ate');
      else if (ends('tional')) replaceIfMeasured('tion');
      break;
    case 'c':
      if (ends('enci')) replaceIfMeasured('ence');
      else if (ends('anci')) replaceIfMeasured('ance');
      break;
    case 'e':
      if (ends('izer')) replaceIfMeasured('ize');
      break;
    case 'l':
      if (ends('bli')) replaceIfMeasured('ble');
      else if (ends('alli')) replaceIfMeasured('al');
      else if (ends('entli')) replaceIfMeasured('ent');
      else if (ends('eli')) replaceIfMeasured('e');
      else if (ends('ousli')) replaceIfMeasured('ous');
      break;
    case 'o':
      if (ends('ization')) replaceIfMeasured('ize');
      else if (ends('ation')) replaceIfMeasured('ate');
      else if (ends('ator')) replaceIfMeasured('ate');
      break;
    case 's':
      if (ends('alism')) replaceIfMeasured('al');
      else if (ends('iveness')) replaceIfMeasured('ive');
      else if (ends('fulness')) replaceIfMeasured('ful');
      else if (ends('ousness')) replaceIfMeasured('ous');
      break;
    case 't':
      if (ends('aliti')) replaceIfMeasured('al');
      else if (ends('iviti')) replaceIfMeasured('ive');
      else if (ends('biliti')) replaceIfMeasured('ble');
      break;
    case 'g':
      if (ends('logi')) replaceIfMeasured('log');
      break;
    // A penultimate letter no rule names is not an omission: the paper defines the set, and a word
    // reaching here has no step-2 suffix.
    default:
      break;
  }

  // Step 3. Dispatched on the **last** letter, unlike steps 2 and 4: every suffix here ends in `e`, `i`,
  // `l` or `s`, so the last letter is the index. Dispatching on the penultimate one instead is silent —
  // `formative` never enters the `e` case, and the word then loses `ative` to step 4's `ate` rule or not
  // at all, which is a wrong stem that only a table can see.
  switch (stem.charAt(k)) {
    case 'e':
      if (ends('icate')) replaceIfMeasured('ic');
      else if (ends('ative')) replaceIfMeasured('');
      else if (ends('alize')) replaceIfMeasured('al');
      break;
    case 'i':
      if (ends('iciti')) replaceIfMeasured('ic');
      break;
    case 'l':
      if (ends('ical')) replaceIfMeasured('ic');
      else if (ends('ful')) replaceIfMeasured('');
      break;
    case 's':
      if (ends('ness')) replaceIfMeasured('');
      break;
    default:
      break;
  }

  // Step 4: the longest matching suffix is removed, and only over a stem of measure above one.
  //
  // A word with no step-4 suffix is not finished here. `Porter`'s C reference returns from the whole
  // function on that path, which loses step 5 — `agree` keeps a final `e` it should drop, and `hopeful`
  // reaches `hope` only because nobody notices. Steps are separate in `Lucene`'s port for exactly this
  // reason, so this block records whether a suffix matched instead of leaving early.
  let matched = false;
  switch (stem.charAt(k - 1)) {
    case 'a':
      matched = ends('al');
      break;
    case 'c':
      matched = ends('ance') || ends('ence');
      break;
    case 'e':
      matched = ends('er');
      break;
    case 'i':
      matched = ends('ic');
      break;
    case 'l':
      matched = ends('able') || ends('ible');
      break;
    case 'n':
      matched = ends('ant') || ends('ement') || ends('ment') || ends('ent');
      break;
    case 'o':
      // `-ion` is only a suffix after `s` or `t`: `adoption` keeps nothing, `lion` keeps everything.
      matched = ends('ion') && j >= 0 && (stem.charAt(j) === 's' || stem.charAt(j) === 't');
      if (!matched) matched = ends('ou');
      break;
    case 's':
      matched = ends('ism');
      break;
    case 't':
      matched = ends('ate') || ends('iti');
      break;
    case 'u':
      matched = ends('ous');
      break;
    case 'v':
      matched = ends('ive');
      break;
    case 'z':
      matched = ends('ize');
      break;
    default:
      break;
  }
  // The stem has to measure above **one**, not above zero. This is the most consequential constant in
  // the algorithm: at `> 0`, `feudalism` reaches `feud`, `hopeful` reaches `hope` and `electrical` loses
  // its `ric`; at `> 1` they stop where the paper says they stop. The test table caught this, which is
  // the reason that table is the paper's and not this file's.
  if (matched && measure() > 1) k = j;

  // Step 5 works over the whole remaining stem rather than over the part a rule left behind, which is a
  // line and not a detail: `measure` reads `j`, and `j` is still pointing at the stem of whatever step 4
  // matched even when that step removed nothing.
  j = k;
  // Step 5a: a final `e` goes when the stem is measured above one, or when removing it leaves a
  // consonant-vowel-consonant run that wants its `e` back (`rate` keeps it, `cease` does not).
  if (stem.charAt(k) === 'e') {
    const size = measure();
    if (size > 1 || (size === 1 && !cvc(k - 1))) k -= 1;
  }
  // Step 5b: a final doubled `l` loses one letter only over a stem of measure above one, so `controll`
  // becomes `control` and `roll` stays `roll`.
  if (stem.charAt(k) === 'l' && doubleConsonant(k) && measure() > 1) k -= 1;

  return stem.slice(0, k + 1);
}

/**
 * Analyse a text into the terms a `BM25` arm indexes and queries with.
 *
 * Four operations, in `Lucene`'s order, and the order is load-bearing at exactly one point: the stop
 * list runs *before* the stemmer, so `was` is removed rather than stemmed to `wa` and kept. The
 * returned array is in text order, one term per surviving token, with repetitions preserved — the
 * index counts term frequencies, and a function that returned a set could not be counted by it.
 *
 * ## Why a hyphenated token becomes several terms here
 *
 * `tokenise` keeps `SARS-CoV-2` and `T-cell` as one token because a span reader must point at the
 * characters it saw; `Lucene`'s `StandardTokenizer`, which the `BEIR` anchor runs, treats every
 * hyphen as a boundary and emits `sars`, `cov`, `2` separately. Both sides of a `BM25` comparison
 * have to agree on the token, and the corpus whose vocabulary is dominated by hyphenated compounds —
 * `TREC-COVID` — is the one where the difference showed up as a named residual. Splitting at the
 * analyzer boundary keeps the span-preserving tokeniser intact while indexing the same terms the
 * anchor indexes. Possessives are stripped from each part after the split, matching the filter
 * order in `Lucene`'s chain.
 */
export function analyseEnglish(text: string): readonly string[] {
  const terms: string[] = [];
  for (const token of tokenise(text)) {
    for (const part of token.key.split('-')) {
      const bare = stripPossessive(part);
      if (STOPWORDS.has(bare)) continue;
      terms.push(stemOf(bare));
    }
  }
  return Object.freeze(terms);
}
