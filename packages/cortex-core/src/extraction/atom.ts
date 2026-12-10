/**
 * Where an atom came from: the offsets that make it citable, and the one bit that makes `D1` a reading.
 *
 * ## Why a projection rather than an index
 *
 * `distillationOf` already answers "is this atom a verbatim run" over a whole card, as a census: it takes
 * the source and a list of strings and counts. That was the right instrument while the question was
 * *how much does this round distil*. It is the wrong shape for a prompt, because a renderer needs, per
 * atom, the two offsets that place it in the turn — and a census that has to be re-run to recover them is
 * a second derivation of the same answer.
 *
 * So `projectAtoms` returns atoms that carry their span, and `verbatimShare` is a one-line fold over
 * them. `D1` is then read from the product's own atoms rather than from an offline script over a
 * reviewed page, which is the difference between a criterion and a report.
 *
 * ## What the offsets point at, when the atom is not a slice
 *
 * A distilled atom is not a substring, so it has no run to point at. The span it carries is the **window
 * of the turn it draws on**: the smallest range covering every content word of the atom that the turn
 * attests. That is a real citation — it says which passage this atom came from, and it erases with the
 * turn — and it is deliberately not presented as the atom's own text. `verbatim` is the bit that tells
 * the two apart, and a reader who conflates them is reading a span as a quote.
 *
 * ## What is refused
 *
 * An atom with nothing attested in its turn cannot be placed anywhere, and an atom placed at an
 * invented offset is a hallucination with a receipt. It is refused and counted, never placed at `0`.
 * Two refusals, because they have two causes: `empty` is a shape defect (nothing to place), and
 * `unattested` is a grounding defect (this atom's words are not in this turn). The second cannot
 * normally arrive — `contentGrounded` runs before this in the only pipeline that exists — and it is
 * checked anyway, because the pipeline that will call this next is a different one.
 */

/** One statement, placed in the turn it was derived from. */
export type Atom = {
  /** The text the reader is given. Rewritten, so it is not necessarily a substring of the turn. */
  readonly text: string;
  /** Offset of the span in the turn, inclusive. A code-unit index, like every other offset here. */
  readonly start: number;
  /** Offset one past the span. Half-open, so `source.slice(start, end)` is the cited text. */
  readonly end: number;
  /**
   * Whether the atom's text is a contiguous run of the turn.
   *
   * `true` means the atom is a slice: the passage it cites *is* what the reader is shown, and the
   * mechanism has done nothing but choose a window. That is the thing `D1` bounds at 45%, and the reason
   * a renderer reports this rather than recomputing it.
   */
  readonly verbatim: boolean;
};

/** Why an atom could not be placed. Counted rather than asserted, so a silent loss stays visible. */
export type AtomRefusal = 'empty' | 'unattested';

export type AtomProjection = {
  readonly atoms: readonly Atom[];
  /** Refusals in the order they arrived, so a census can say which cause bound. */
  readonly refused: readonly AtomRefusal[];
};

/**
 * A short atom is not a statement. The threshold matches `TriageProposer`'s own two-token gate: an atom
 * under it is refused one layer up, and re-stating the rule here keeps this module total rather than
 * dependent on the caller having run that gate.
 */
const MIN_TOKENS = 2;

/** The stem length `firstAttestedAt` uses, and for the same reason: four characters survive inflection. */
const STEM = 4;

/**
 * Place every atom of one turn.
 *
 * Input order is preserved: a prompt that reorders atoms between the words a person said is a prompt
 * whose evidence cannot be re-read against the transcript. Duplicates are not removed here — the
 * proposer already refuses them, and a dedupe at this layer would hide a proposer regression.
 */
export function projectAtoms(source: string, texts: readonly string[]): AtomProjection {
  const folded = fold(source);
  const atoms: Atom[] = [];
  const refused: AtomRefusal[] = [];

  for (const raw of texts) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    const needle = fold(text);
    if (needle.text === '' || tokens(needle.text).length < MIN_TOKENS) {
      refused.push('empty');
      continue;
    }

    const run = folded.text.indexOf(needle.text);
    if (run >= 0) {
      atoms.push({
        text,
        // The span the reader can check by slicing: the atom's own bytes, at the offset they sit at.
        start: folded.at[run] as number,
        end: (folded.at[run + needle.text.length - 1] as number) + 1,
        verbatim: true,
      });
      continue;
    }

    const window = spanOf(needle.text, folded.text);
    if (window === undefined) {
      refused.push('unattested');
      continue;
    }
    atoms.push({
      text,
      start: folded.at[window.start] as number,
      end: (folded.at[window.end - 1] as number) + 1,
      verbatim: false,
    });
  }

  return { atoms, refused };
}

/**
 * The share of atoms that are slices, or `null` for an empty list.
 *
 * `null` rather than `0`: a turn that produced no atoms has no share, and a share of zero would be
 * quoted as "this arm distilled everything" by anyone reading the census without its denominator. The
 * same distinction `distillationOf`'s `timeKept` makes with `null`.
 */
export function verbatimShare(atoms: readonly Atom[]): number | null {
  if (atoms.length === 0) return null;
  return atoms.filter((atom) => atom.verbatim).length / atoms.length;
}

/**
 * The characters a corpus and a model spell differently, folded to one form.
 *
 * This is `proposer.ts`'s `normalise` reduced to the substitutions that are **one code point for one**, which
 * is the constraint a fold with an offset map has and a string comparison does not: a mapping that changes
 * length shifts every offset after it. Whitespace is handled by the loop rather than here, because it is the
 * one substitution that is many-to-one.
 */
const TYPOGRAPHIC: Readonly<Record<string, string>> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u02bc': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u2212': '-',
};

/**
 * A source and the same text folded, with a map back to the offsets a caller slices with.
 *
 * Folding is the minimum that makes "the same words" true across a turn and its atoms: case, the
 * typographic quotes a corpus uses, and whitespace runs. It does not touch punctuation, because
 * `source.slice(start, end)` has to read as the cited text and a span that ends mid-word would not.
 */
function fold(source: string): { readonly text: string; readonly at: readonly number[] } {
  const out: string[] = [];
  const at: number[] = [];
  /** Where the whitespace run being collapsed started, so the folded space maps to a real offset. */
  let spaceAt = -1;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] as string;
    if (char.trim() === '') {
      if (out.length > 0 && spaceAt < 0) spaceAt = index;
      continue;
    }
    if (spaceAt >= 0) {
      out.push(' ');
      at.push(spaceAt);
      spaceAt = -1;
    }
    const replaced = TYPOGRAPHIC[char] ?? char;
    const lower = replaced.toLowerCase();
    // A lowercase mapping that changes length (`İ` -> two code points) would misalign the map by one and
    // silently shift every span after it, so such a character is kept as written. Folding is an
    // optimisation for matching; correctness of the offsets is not negotiable for it.
    out.push(lower.length === replaced.length ? lower : replaced);
    at.push(index);
  }
  return { text: out.join(''), at };
}

/**
 * The smallest range of `folded` covering every content word of the atom that the turn attests.
 *
 * `undefined` when it attests none, which is the one case that must not become a span at `0`: a
 * citation that points at the start of the turn is indistinguishable from a correct one.
 */
function spanOf(
  atom: string,
  folded: string,
): { readonly start: number; readonly end: number } | undefined {
  let start = Number.POSITIVE_INFINITY;
  let end = -1;
  for (const word of tokens(atom)) {
    if (word.length < STEM) continue;
    const found = folded.indexOf(word.slice(0, STEM));
    if (found < 0) continue;
    if (found < start) start = found;
    // The stem matched; the word may be longer (`photos` matched by `phot`), and a span that stopped at the
    // stem would cite "phot" as the passage -- a word the turn does not contain.
    let tail = found + STEM;
    while (tail < folded.length && /[a-z'\u2019-]/.test(folded[tail] as string)) tail += 1;
    if (tail > end) end = tail;
  }
  return end < 0 ? undefined : { start, end };
}

/** Words as a reader counts them: a run of letters and apostrophes, not a split on spaces. */
function tokens(text: string): string[] {
  return text.match(/[a-z][a-z'\u2019-]*/g) ?? [];
}
