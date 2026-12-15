/**
 * A content-addressed cache key for reading a shapes graph, with the cache owned by the caller.
 *
 * Reading a shapes graph is deterministic and pure but not free: every call re-reads the quad list
 * into shape nodes, property paths and constraints. A host that validates many data sets against
 * the same shapes asset parses the same quads on every call. The cache belongs at that host, not
 * inside the kernel: this layer holds no state across calls by construction, and a module-level
 * `Map` would make one caller's memory a budget another caller pays for.
 *
 * What the kernel owes the host is a *key*. `fingerprintQuads` over the shapes triples is that key:
 * it is derived from the canonical quad set, so a reordered copy of the same shapes file hits the
 * same entry and a single edited shape misses it. `readShapesGraph` stays the one compiler; this
 * module adds no second reading path and no cache of its own. `readShapesGraphCached` is the
 * convenience form for a caller that would otherwise write the `get`/`compile`/`set` sequence three
 * times; the `Map` passed in is the caller's, and nothing else is remembered.
 */

import { fingerprintQuads, type Quad } from './terms.js';
import { readShapesGraph, type ShapesGraph } from './shapes.js';

/** One entry in a caller-owned shapes cache: the compiled graph and the key it was filed under. */
export type ShapesCacheEntry = {
  readonly graph: ShapesGraph;
  readonly fingerprint: string;
};

/** What a caller hands in as its cache boundary. A caller may keep any number of these. */
export type ShapesCache = Map<string, ShapesCacheEntry>;

/** The result of a cached read, with `hit` saying which path produced the graph. */
export type CachedShapesReading = {
  readonly graph: ShapesGraph;
  readonly fingerprint: string;
  readonly hit: boolean;
};

/**
 * The cache key for a shapes graph's quads.
 *
 * Ordered and duplicate-insensitive by construction, because it is `fingerprintQuads`; a caller
 * that wants to inspect the key rather than store it gets the same string every time for the same
 * shape set.
 */
export function shapesCacheKey(triples: readonly Quad[]): string {
  return fingerprintQuads(triples);
}

/**
 * Read a shapes graph through a caller-owned cache.
 *
 * On a miss the graph is compiled with `readShapesGraph` and filed under its fingerprint; on a hit
 * the stored graph is returned and the compiler is not called. The input order is discarded by the
 * key, so a reordered copy of the same shapes quads is a hit. The returned reading is frozen; the
 * map is mutated only by adding the entry on a miss, which is the caller's own cache boundary.
 */
export function readShapesGraphCached(
  cache: ShapesCache,
  triples: readonly Quad[],
): CachedShapesReading {
  const fingerprint = shapesCacheKey(triples);
  const found = cache.get(fingerprint);
  if (found !== undefined) {
    return Object.freeze({ graph: found.graph, fingerprint, hit: true });
  }
  const graph = readShapesGraph(triples);
  cache.set(fingerprint, Object.freeze({ graph, fingerprint }));
  return Object.freeze({ graph, fingerprint, hit: false });
}
