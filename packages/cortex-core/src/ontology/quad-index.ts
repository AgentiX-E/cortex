/**
 * The index that replaces the graph database.
 *
 * ## The question this module answers
 *
 * "If there is no store, how does a rule engine find the quads it needs?" The answer is the one a
 * query planner would give: by an index, rebuilt from the value on demand. The difference between
 * this and a store is that the index has no lifetime — it is created from an immutable quad array,
 * used, and dropped. There is no cache to invalidate, no transaction to commit, no replica to lag,
 * and no way for two readers to see different graphs.
 *
 * ## Why three maps and not one
 *
 * A rule body is a conjunction of patterns, and the cost of a join is decided by which pattern is
 * evaluated first: the smallest candidate set drives the loop. Keeping subject, predicate and object
 * postings separate makes "the smallest" computable in O(1) rather than by scanning. A single
 * `subject -> quads` map would force every rule with a bound predicate and object to scan a
 * subject's whole neighbourhood, which in this product is the common case — an ontology projection
 * puts dozens of quads on one class IRI.
 *
 * ## Determinism
 *
 * Every posting list is built from `canonicalQuads`, so the candidates arrive sorted and the result
 * of a match is a subsequence of a canonical order. A rule engine that iterated a `Map`'s insertion
 * order would derive the same *set* and serialise it differently, and the difference would show up
 * as a failing fingerprint with no visible cause.
 */

import { canonicalQuads, type Quad, type Term, termKey, codePointCompare } from './terms.js';

/**
 * A conjunction of term constraints.
 *
 * Absent fields are unconstrained. There is deliberately no `graph` field: named graphs are a store
 * feature, and the layer has one implicit graph.
 */
export type QuadPattern = {
  readonly s?: Term;
  readonly p?: Term;
  readonly o?: Term;
};

/** A read-only view over an immutable quad array, with postings for the three positions. */
export type QuadIndex = {
  /** Number of distinct quads. Duplicates in the input are collapsed, not counted. */
  readonly size: number;
  /** The canonical quads, in canonical order. */
  readonly quads: readonly Quad[];
  /** Every quad matching all declared constraints, in canonical order. */
  match(pattern: QuadPattern): readonly Quad[];
  /** Objects of `(subject, predicate)`, in canonical order. */
  objectsOf(subject: Term, predicate: Term): readonly Term[];
  /** Subjects of any quad with `(predicate, object)`, in canonical order. */
  subjectsOf(predicate: Term, object: Term): readonly Term[];
  /** Whether the quad is present. */
  has(quad: Quad): boolean;
};

function postings(quads: readonly Quad[], pick: (quad: Quad) => Term): Map<string, number[]> {
  const map = new Map<string, number[]>();
  quads.forEach((quad, at) => {
    const key = termKey(pick(quad));
    const bucket = map.get(key);
    if (bucket === undefined) map.set(key, [at]);
    else bucket.push(at);
  });
  return map;
}

/**
 * Builds an index over `quads`.
 *
 * The input is canonicalised first, so `indexQuads(a.concat(b))` and `indexQuads(b.concat(a))` are
 * the same index — a property a test asserts directly, because it is the property that makes a
 * derived closure independent of the order its premises were discovered in.
 */
export function indexQuads(quads: readonly Quad[]): QuadIndex {
  const ordered = canonicalQuads(quads);
  const bySubject = postings(ordered, (quad) => quad.s);
  const byPredicate = postings(ordered, (quad) => quad.p);
  const byObject = postings(ordered, (quad) => quad.o);
  const keys = new Set(
    ordered.map((quad) => `${termKey(quad.s)} ${termKey(quad.p)} ${termKey(quad.o)}`),
  );

  const candidates = (pattern: QuadPattern): readonly number[] | null => {
    const declared: (readonly number[])[] = [];
    if (pattern.s !== undefined) declared.push(bySubject.get(termKey(pattern.s)) ?? []);
    if (pattern.p !== undefined) declared.push(byPredicate.get(termKey(pattern.p)) ?? []);
    if (pattern.o !== undefined) declared.push(byObject.get(termKey(pattern.o)) ?? []);
    if (declared.length === 0) return null;
    let smallest = declared[0] as readonly number[];
    for (const list of declared) if (list.length < smallest.length) smallest = list;
    return smallest;
  };

  return {
    size: ordered.length,
    quads: ordered,
    match(pattern: QuadPattern): readonly Quad[] {
      const pool = candidates(pattern);
      const source = pool === null ? ordered.map((_, at) => at) : pool;
      const out: Quad[] = [];
      for (const at of source) {
        const quad = ordered[at] as Quad;
        if (pattern.s !== undefined && termKey(pattern.s) !== termKey(quad.s)) continue;
        if (pattern.p !== undefined && termKey(pattern.p) !== termKey(quad.p)) continue;
        if (pattern.o !== undefined && termKey(pattern.o) !== termKey(quad.o)) continue;
        out.push(quad);
      }
      return out;
    },
    objectsOf(subject: Term, predicate: Term): readonly Term[] {
      const objects = ordered
        .filter(
          (quad) => termKey(quad.s) === termKey(subject) && termKey(quad.p) === termKey(predicate),
        )
        .map((quad) => quad.o);
      return [...objects].sort((a, b) => codePointCompare(termKey(a), termKey(b)));
    },
    subjectsOf(predicate: Term, object: Term): readonly Term[] {
      const subjects = ordered
        .filter(
          (quad) => termKey(quad.p) === termKey(predicate) && termKey(quad.o) === termKey(object),
        )
        .map((quad) => quad.s);
      return [...subjects].sort((a, b) => codePointCompare(termKey(a), termKey(b)));
    },
    has(quad: Quad): boolean {
      return keys.has(`${termKey(quad.s)} ${termKey(quad.p)} ${termKey(quad.o)}`);
    },
  };
}
