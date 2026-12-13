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

import { canonicalQuads, type Quad, type Term, termKey } from './terms.js';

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

  /**
   * The postings a bound subject and predicate select, or `null` when the subject is unknown.
   *
   * `objectsOf` and `subjectsOf` used to filter the whole array. That was correct and was the defect
   * this index exists to avoid: the module comment says the point of the postings is that a rule with
   * a bound predicate does not scan a subject's neighbourhood, and the two convenience reads then
   * scanned *everything*. On the ontology projections this layer is sized for — dozens of quads per
   * class over a few thousand — that is a full pass per hop in a traversal that takes one per class.
   */
  const withSubject = (subject: Term, predicate: Term): readonly Quad[] => {
    const bucket = bySubject.get(termKey(subject));
    if (bucket === undefined) return [];
    const pKey = termKey(predicate);
    const out: Quad[] = [];
    for (const at of bucket) {
      const quad = ordered[at] as Quad;
      if (termKey(quad.p) === pKey) out.push(quad);
    }
    return out;
  };

  return {
    size: ordered.length,
    quads: ordered,
    match(pattern: QuadPattern): readonly Quad[] {
      const pool = candidates(pattern);
      const source = pool === null ? ordered.map((_, at) => at) : pool;
      // The pattern's keys are computed once. Recomputing `termKey(pattern.s)` inside the loop was a
      // string rebuilt per candidate, which on a rule body over a thousand-quad graph is the cost the
      // index was written to remove.
      const s = pattern.s === undefined ? null : termKey(pattern.s);
      const p = pattern.p === undefined ? null : termKey(pattern.p);
      const o = pattern.o === undefined ? null : termKey(pattern.o);
      const out: Quad[] = [];
      for (const at of source) {
        const quad = ordered[at] as Quad;
        if (s !== null && s !== termKey(quad.s)) continue;
        if (p !== null && p !== termKey(quad.p)) continue;
        if (o !== null && o !== termKey(quad.o)) continue;
        out.push(quad);
      }
      return out;
    },
    objectsOf(subject: Term, predicate: Term): readonly Term[] {
      // No re-sort: `ordered` is canonical, so for a fixed subject and predicate the subsequence is
      // already in object order (the quad key compares subject, then predicate, then object).
      return withSubject(subject, predicate).map((quad) => quad.o);
    },
    subjectsOf(predicate: Term, object: Term): readonly Term[] {
      const oKey = termKey(object);
      const bucket = byPredicate.get(termKey(predicate)) ?? [];
      const subjects: Term[] = [];
      for (const at of bucket) {
        const quad = ordered[at] as Quad;
        if (termKey(quad.o) === oKey) subjects.push(quad.s);
      }
      return subjects;
    },
    has(quad: Quad): boolean {
      return keys.has(`${termKey(quad.s)} ${termKey(quad.p)} ${termKey(quad.o)}`);
    },
  };
}
