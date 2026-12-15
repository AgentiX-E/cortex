/**
 * Splitting a quad set by predicate, with a census the caller can audit.
 *
 * A host that keeps an incremental closure needs to bound the work a changed set implies. The
 * boundary it wants to draw is by predicate: the triples whose predicate is in the rule-relevant
 * set, and the rest. Drawing that boundary in the host is where it drifts from the rule bodies — a
 * predicate list copied out of a document stops matching the table the closure actually reads, and
 * a partition that drops quads without saying how many becomes a silent loss of the input.
 *
 * This module provides the split as a pure value and states what it is: a *dirty-set boundary*.
 * It is not a licence to evaluate the closure on `relevant` alone, because a rule can cross the
 * boundary through a chain of premises; the only claims made here are losslessness (the two slices
 * together are the input, multiplicity included) and that the relevant slice is a subset of the
 * input. Whether a derived set computed from only the relevant slice is sound is a question for an
 * oracle, and the caller's oracle is the whole closure.
 *
 * The census counts the relevant slice by predicate; its keys are inserted in `codePointCompare`
 * order so a serialised census is a function of its content rather than of insertion order.
 */

import { codePointCompare, quadKey, termKey, type Quad, type Term } from './terms.js';

/** A deterministic partition of quads: two disjoint slices and the per-predicate census. */
export type PredicatePartition = {
  readonly relevant: readonly Quad[];
  readonly irrelevant: readonly Quad[];
  readonly census: Readonly<Record<string, number>>;
};

/**
 * The key a predicate is matched under.
 *
 * An IRI predicate is keyed by its absolute IRI, which is what a caller's predicate set names; a
 * non-IRI predicate (not legal RDF for a predicate, but representable in this model) falls back to
 * its canonical `termKey` so it cannot collide with an IRI whose value happens to be the same text.
 */
function predicateKey(predicate: Term): string {
  return predicate.kind === 'iri' ? predicate.value : termKey(predicate);
}

function compareQuads(a: Quad, b: Quad): number {
  return codePointCompare(quadKey(a), quadKey(b));
}

/**
 * Partition `quads` by whether the predicate is in `predicateSet`.
 *
 * Every input quad appears in exactly one slice, duplicates included; both slices are sorted by the
 * canonical quad key so a reordered input yields the same reading. `census` reports how many quads
 * of the relevant slice carry each predicate, and is frozen. `predicateSet` is not copied or
 * remembered: it is read once for this call.
 */
export function partitionByPredicate(
  quads: readonly Quad[],
  predicateSet: ReadonlySet<string>,
): PredicatePartition {
  const relevant: Quad[] = [];
  const irrelevant: Quad[] = [];
  const counts = new Map<string, number>();
  for (const quad of quads) {
    const key = predicateKey(quad.p);
    if (predicateSet.has(key)) {
      relevant.push(quad);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    } else {
      irrelevant.push(quad);
    }
  }
  relevant.sort(compareQuads);
  irrelevant.sort(compareQuads);

  const ordered: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(codePointCompare)) {
    ordered[key] = counts.get(key) as number;
  }

  return Object.freeze({
    relevant: Object.freeze(relevant),
    irrelevant: Object.freeze(irrelevant),
    census: Object.freeze(ordered),
  });
}
