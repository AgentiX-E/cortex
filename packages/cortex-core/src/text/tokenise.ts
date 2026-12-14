/**
 * The shared tokeniser: runs of letters and digits with code-point offsets.
 *
 * ## Why this lives outside `ontology/`
 *
 * Two layers need the same token: the ontology learning arm, which localises every term to a span it
 * can re-read, and the memory package's lexical channel, which matches question terms against a turn.
 * The tokeniser has no I/O, no clock and no environment -- it is a pure function of a string -- so
 * its home is a shared text module rather than inside either consumer. The ontology layer imports it
 * through the guard's pinned edge so it keeps one implementation, and the memory package never reaches
 * the ontology layer at all.
 *
 * ## What it refuses to know
 *
 * No stopword list, no stemmer, no part-of-speech model, no language. Those are claims about language,
 * and a tokeniser that applied them would decide what a term is where the caller can no longer see
 * the decision. Offsets are code points, not UTF-16 units: `"\u{1D49C}"` is one character and two
 * units, so a span reported in units points at the wrong place in any document containing an astral
 * character.
 */

/** One token: the spelling that appeared, its comparison form, and where it sits. */
export type Token = {
  readonly surface: string;
  readonly key: string;
  /** Code-point offset of the first character. */
  readonly start: number;
  /** Code-point offset one past the last character. */
  readonly end: number;
};

/**
 * A token is a run of letters and digits, optionally joined by an internal hyphen or apostrophe.
 *
 * `T-cell`, `Alzheimer's` and `p53` are one token each, because splitting them produces fragments no
 * reader would call a term. The hyphen is only internal: a trailing one separates.
 */
const TOKEN_RUN = /[\p{L}\p{N}]+(?:[-'\u2019][\p{L}\p{N}]+)*/gu;

/** A letter, which is what separates a word from a number nobody would call a term. */
const HAS_LETTER = /\p{L}/u;

/** The comparison form: trimmed, inner runs collapsed, lowercased without a locale. */
export function normaliseSurface(text: string): string {
  return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** The number of code points in a text, which is the unit every offset here is expressed in. */
export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/**
 * Walk the matches once, measuring the gaps and the matches as it goes.
 *
 * Both `tokenise` and `segment` need the same two things — the token and the characters before it — and
 * the walk is the only place that knows which is which. Measuring rather than indexing also keeps the
 * whole pass linear: an offset table would make each gap a lookup, but building it, and materialising a
 * code-point array per slice, is what turns one pass over a paper into a quadratic one.
 */
export function* walk(text: string): Generator<{ readonly token: Token; readonly gap: string }> {
  let consumed = 0;
  let offset = 0;
  for (const match of text.matchAll(TOKEN_RUN)) {
    const at = match.index;
    const gap = text.slice(consumed, at);
    offset += countCodePoints(gap);
    consumed = at + match[0].length;
    const width = countCodePoints(match[0]);
    yield {
      token: Object.freeze({
        surface: match[0],
        key: normaliseSurface(match[0]),
        start: offset,
        end: offset + width,
      }),
      gap,
    };
    offset += width;
  }
}

/**
 * Every token in a text, with code-point offsets.
 *
 * A token with no letter in it is kept rather than dropped: `p53` has letters, `2024` does not, and
 * whether a year is a term is a question for the caller's filters, not for the tokeniser. Dropping it
 * here would make "the tokeniser saw it" unanswerable.
 */
export function tokenise(text: string): readonly Token[] {
  const tokens: Token[] = [];
  for (const step of walk(text)) tokens.push(step.token);
  return Object.freeze(tokens);
}

/** Whether a token can carry a term: it has to contain a letter. */
export function isWord(token: Token): boolean {
  return HAS_LETTER.test(token.surface);
}
