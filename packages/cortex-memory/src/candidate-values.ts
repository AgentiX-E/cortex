/**
 * Candidate values: the identity rule that makes two mentions one value, and the dedupe that keeps
 * every distinct value.
 *
 * ## The mechanism this is the first stage of
 *
 * `docs/07-sota-v4-review-and-plan.md` §I8 routes the multi-session enumeration failure through
 * three stages: *value-preserving dedupe* (this file), a stable tie-break, and a candidate-set
 * verdict prompt. The second stage's reading, on the plan's own arithmetic, requires a dispatch --
 * so the deterministic stage is built and measured offline first, because a mechanism whose
 * extraction misses its anchors cannot be rescued by a reader prompt.
 *
 * ## What "value-preserving" means here, and what it refuses
 *
 * **Preserving** is the whole claim: two mentions that normalise to the same key are one value, and
 * two mentions that do not are never merged. The failure the alternative buys is the one §13.204
 * names in its own examples (`0a995998` merged the same boots into one item and answered 1 against a
 * gold of 3, while `6d550036` dropped one of two qualifying mentions): a dedupe that is allowed to
 * guess at similarity can only move both directions at once, and it cannot be audited from the
 * artifact. So the key is a *normalisation*, not a similarity score, and it touches only:
 *
 * - outer whitespace, and runs of inner whitespace collapsed to one space;
 * - matching outer double or single quotes (a list mention is often printed quoted);
 * - trailing sentence punctuation (`.`, `,`, `;`, `:`, `!`, `?`) that a reply puts after a value;
 * - case, because the same value stated as `Three` and `three` is the same value.
 *
 * It deliberately does **not** fold whitespace inside a hyphenated or dotted token, strip
 * punctuation from the middle (`3.5` and `35` are different values), map spelled-out numbers to
 * digits, or apply any stemmer. Each of those is a second hypothesis about sameness, and adding a
 * hypothesis to a stage whose whole purpose is to be deterministic is how the stage stops being
 * one.
 *
 * ## Why the first spelling is kept, and why every id is kept
 *
 * The representative `value` is the first spelling seen, so a reader is shown the sentence's own
 * words rather than a lower-cased key. The `ids` list keeps every occurrence that collapsed into
 * the group, in arrival order, so "the dedupe was value-preserving" is a property a reader can
 * check per group rather than a claim about the code: every id the input carried appears in exactly
 * one group, and no id is invented.
 *
 * ## Why no sort is called here
 *
 * A `Map` iterates in insertion order, so the groups are ordered by first arrival and that order is
 * a pure function of the input. Calling `.sort` with a key comparator would be more code and not
 * more deterministic: a comparator over a total order is unnecessary, and a comparator with a
 * tie-break is the exact place an unstable sort can be reintroduced by accident. Arrival order is
 * the tie-break the rest of this package already uses (`orderableRelevance`, `rankedCandidates`).
 *
 * ## A type that is not exported
 *
 * `CandidateValue` is the return element of an exported function and has no importer outside this
 * package -- `tools/export-census.mjs` reports a type export with no importing caller as an orphan
 * (`tools/export-census.mjs --check` is the gate). A caller that needs to name the shape has
 * `ReturnType<typeof groupCandidateValues>[number]`, which is the same ruling `timeline.ts` applies
 * to `TimelineSpan`.
 */

/** One distinct candidate value: its normalised key, the first spelling, and every occurrence id. */
type CandidateValue = {
  /** The normalised identity two mentions must share to be one value. */
  readonly key: string;
  /** The first spelling seen for this key, whitespace-collapsed but not case-folded. */
  readonly value: string;
  /** Every occurrence id that collapsed into this group, in arrival order. */
  readonly ids: readonly string[];
};

/**
 * The identity of a candidate value.
 *
 * Exported because the coverage instrument measures against the same key the grouping uses: a
 * second normalisation in the instrument would make the reading describe a different dedupe.
 */
export function candidateValueKey(value: string): string {
  const collapsed = value.trim().replace(/\s+/g, ' ');
  // Punctuation is stripped before and after the quote pass: a reply writes `"Spitfire".`, where the
  // period sits outside the closing quote, and a quote pass that only looked at the last character
  // would leave the quote in place.
  const bare = trimTrailingRun(collapsed, '.,;:!?').trim();
  const unquoted = trimSurroundingQuoteRuns(bare).trim();
  return trimTrailingRun(unquoted, '.,;:!?').trim().toLowerCase();
}

/** Trim a trailing run without the quadratic backtracking of `[class]+$`. */
function trimTrailingRun(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text[end - 1] as string)) end -= 1;
  return text.slice(0, end);
}

/** Remove leading and trailing runs of opening/closing quotation marks. */
function trimSurroundingQuoteRuns(text: string): string {
  const opening = `"'\u2018\u201c`;
  const closing = `"'\u2019\u201d`;
  let start = 0;
  while (start < text.length && opening.includes(text[start] as string)) start += 1;
  let end = text.length;
  while (end > start && closing.includes(text[end - 1] as string)) end -= 1;
  return text.slice(start, end);
}

/**
 * Group occurrences by value key, preserving every distinct value and every occurrence id.
 *
 * The input is occurrence-shaped rather than string-shaped because "value-preserving" is only
 * checkable when each mention carries the identity of where it came from: a return value of
 * distinct strings would drop the fact that two mentions collapsed and leave a reader unable to
 * audit which turns the dedupe touched.
 */
export function groupCandidateValues(
  occurrences: readonly { readonly id: string; readonly value: string }[],
): readonly CandidateValue[] {
  const groups = new Map<string, { key: string; value: string; ids: string[] }>();
  for (const occurrence of occurrences) {
    const key = candidateValueKey(occurrence.value);
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, {
        key,
        value: occurrence.value.trim().replace(/\s+/g, ' '),
        ids: [occurrence.id],
      });
    } else {
      existing.ids.push(occurrence.id);
    }
  }
  return [...groups.values()].map((group) => ({
    key: group.key,
    value: group.value,
    ids: Object.freeze([...group.ids]),
  }));
}
