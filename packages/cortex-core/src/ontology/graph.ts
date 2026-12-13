/**
 * The graph, as a projection that can be thrown away.
 *
 * ## What this module is for
 *
 * `O-25` says the product has one append-only stream and that the projection is discardable. That
 * sentence is only true if there is a projection whose *only* writer is the stream, and until this
 * file existed there was not: `compileOntology` projects a document into quads, and nothing projected
 * a *sequence* of changes into a graph that a caller could then drop and rebuild. The claim was
 * architectural and unexercised — which is the same failure this repository has already recorded for
 * four gates that shipped with no production caller.
 *
 * So a `GraphProjection` here is a value: a signature, the canonical quads, and a census of what the
 * log did. It has no `put`, no `close`, no transaction and no identity. Discarding it costs nothing and
 * rebuilding it from the log must reproduce the signature exactly, which is the property the
 * capability is written as (`O-30`: "discard and rebuild produces an equal signature").
 *
 * ## Why the log is operations and not a list of quads
 *
 * Because retraction exists. A log of assertions can only grow a graph, and a memory that cannot
 * forget is not the product this repository ships. The alternative — a tombstone quad, `_:t rdf:type
 * crx:Retracted` — was rejected because it makes absence a *second* representation: two facts about
 * the graph (the assertion and the tombstone) that can disagree, and nothing that decides which one a
 * reader believes. An operation is a change to the graph, and the last operation on a quad wins, so
 * there is exactly one place a quad's presence is decided.
 *
 * ## Why the signature is over the graph and not over the log
 *
 * Two logs describe the same graph when they assert the same quads in a different order, and when one
 * of them re-asserts a quad that is already present. A signature computed over the log would call
 * those two graphs different while every reader of the graph would see the same thing, and the
 * difference would surface as a failing fingerprint with no visible cause — the reason a store's
 * double rebuild produced two signatures in `docs/ONTOLOGY-KERNEL.md`. The signature is
 * `fingerprintQuads(canonicalQuads(present))`, which is a function of the set and of nothing else.
 *
 * ## Why the census counts redundant operations
 *
 * A retract of a quad that was never asserted and an assert of one that is already there are the two
 * ways a log can look busy while changing nothing. Counting them is what makes "the projection
 * changed" checkable instead of assumed, and it is cheap insurance against a writer that re-asserts
 * its whole working set every turn and pays for a rebuild that cannot matter.
 *
 * ## Page boundaries cannot matter
 *
 * `extendProjection` folds a page onto a projection, so a caller may replay a long log in pages. The
 * property that must hold is that folding every page gives the same signature, the same size and the
 * same census as one pass over the whole log, for *every* split point. A test asserts it at every
 * split point rather than at one, because the interesting bug (a census that is not carried across
 * the boundary, or a retract that removes a quad the page did not assert) only appears at one.
 */

import { canonicalQuads, fingerprintQuads, quadKey, type Quad } from './terms.js';

/** The two things a log can say about a quad. */
type GraphOpKind = 'assert' | 'retract';

/** One sentence per kind, which is the definition of the enum. */
export const GRAPH_OP_MEANING: Readonly<Record<GraphOpKind, string>> = Object.freeze({
  assert: 'the quad is in the graph from this point in the log',
  retract: 'the quad is not in the graph from this point in the log',
});

/** One entry of the log: a kind and the quad it applies to. */
export type GraphOp = {
  readonly op: GraphOpKind;
  readonly quad: Quad;
};

/** What the log did, counted rather than estimated. */
type GraphCensus = {
  /** Operations that added a quad. */
  readonly asserted: number;
  /** Operations that removed a quad. */
  readonly retracted: number;
  /** Operations that changed nothing: an assert of a present quad, a retract of an absent one. */
  readonly redundant: number;
};

/** A graph, as a value. Nothing in it is a handle, a cursor or a connection. */
type GraphProjection = {
  /** SHA-256 over the canonical quads. Equal signatures mean the same graph, independent of the log. */
  readonly signature: string;
  /** The quads, canonical: sorted by `quadKey`, no duplicates. */
  readonly quads: readonly Quad[];
  readonly size: number;
  /** How many operations were folded into this projection, including across pages. */
  readonly applied: number;
  readonly census: GraphCensus;
};

/** The mutable state a fold carries. Never leaves this module: `snapshot` turns it into a value. */
type Fold = {
  readonly present: Map<string, Quad>;
  readonly applied: number;
  readonly census: GraphCensus;
};

function emptyFold(): Fold {
  return {
    present: new Map(),
    applied: 0,
    census: { asserted: 0, retracted: 0, redundant: 0 },
  };
}

/** The state a projection describes, so a page can be folded onto it without a second source of truth. */
function foldOf(projection: GraphProjection): Fold {
  const present = new Map<string, Quad>();
  for (const quad of projection.quads) present.set(quadKey(quad), quad);
  return { present, applied: projection.applied, census: projection.census };
}

function applyOps(state: Fold, ops: readonly GraphOp[]): Fold {
  const present = new Map(state.present);
  let asserted = state.census.asserted;
  let retracted = state.census.retracted;
  let redundant = state.census.redundant;
  for (const entry of ops) {
    const key = quadKey(entry.quad);
    if (entry.op === 'assert') {
      if (present.has(key)) {
        redundant += 1;
      } else {
        present.set(key, entry.quad);
        asserted += 1;
      }
    } else if (present.delete(key)) {
      retracted += 1;
    } else {
      redundant += 1;
    }
  }
  return {
    present,
    applied: state.applied + ops.length,
    census: { asserted, retracted, redundant },
  };
}

function snapshot(state: Fold): GraphProjection {
  const quads = canonicalQuads([...state.present.values()]);
  return Object.freeze({
    signature: fingerprintQuads(quads),
    quads: Object.freeze(quads),
    size: quads.length,
    applied: state.applied,
    census: Object.freeze(state.census),
  });
}

/**
 * The graph a log describes.
 *
 * Total: an empty log is the empty graph, and every operation either changes the set or is counted as
 * redundant. There is no input for which this throws, because a caller replaying a log it did not
 * write cannot be asked to pre-validate it and a projection that refused half a log would be a second
 * opinion about what the stream said.
 */
export function projectGraph(ops: readonly GraphOp[]): GraphProjection {
  return snapshot(applyOps(emptyFold(), ops));
}

/**
 * The projection a further page of the log produces.
 *
 * The base is read back into fold state from its own canonical quads rather than trusted: a projection
 * is a value, so a caller may have built it any way it likes, and the only claim this function needs
 * from it is "these quads are present, and this is what the log did so far".
 */
export function extendProjection(base: GraphProjection, ops: readonly GraphOp[]): GraphProjection {
  return snapshot(applyOps(foldOf(base), ops));
}

/**
 * Whether two projections describe the same graph.
 *
 * The size is compared as well as the signature. Two different graphs colliding on SHA-256 is the one
 * case where the signature alone would call them equal, and comparing the size costs a number
 * comparison while removing the case from the caller's reasoning.
 */
export function sameProjection(left: GraphProjection, right: GraphProjection): boolean {
  return left.signature === right.signature && left.size === right.size;
}
