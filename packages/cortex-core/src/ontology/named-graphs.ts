/**
 * Folding named-graph quads onto the kernel's triple model, with an auditable policy.
 *
 * The kernel's `Quad` has no graph component by construction (`terms.ts`): a named-graph store is a
 * store, and this layer is values. A host that already holds quads in named graphs — a default graph
 * and an inferred graph are the ordinary pair — therefore has to fold them at the boundary before
 * anything here can validate or close over them. Doing that fold in the host is where it goes wrong:
 * a `{...quad}` spread silently drops the graph name, the provenance of how many quads came from
 * which graph is gone, and a caller that meant to refuse an unexpected graph cannot.
 *
 * This module is the folding seam. It never renames or drops a graph silently: every call returns
 * the per-graph census and the fingerprints of what it produced, and `refuse` turns the presence of
 * any non-default graph into a named refusal instead of a fold. The policy is the caller's, the
 * provenance is returned to the caller, and no state is kept between calls.
 *
 * Folding is set semantics on the default graph, as RDF graph merge defines it: identical triples
 * arriving from two graphs collapse to one triple, while `counts` still reports the quads each graph
 * contributed. That distinction is the reason both fields exist — the output is canonical, the
 * provenance is not destroyed by the canonicalisation.
 */

import {
  canonicalQuads,
  codePointCompare,
  fingerprintQuads,
  termKey,
  type Quad,
  type Term,
} from './terms.js';

/**
 * The provenance label for a quad with no graph component (or a `null` one).
 *
 * `@default` cannot collide with a `termKey`: those begin with `I<`, `L"` or `B_:`. An IRI whose
 * value happened to be the literal text `@default` is still keyed as `I<@default>`.
 */
export const DEFAULT_GRAPH_KEY = '@default';

/** How a caller wants non-default graph components treated. */
export type FoldPolicy = 'default-graph' | 'refuse';

/**
 * A quad as a host may hold it: the kernel triple plus an optional graph component.
 *
 * `g` absent or `null` means the default graph. An `Iri`, `BlankNode` or `Literal` term is folded
 * or refused by its canonical `termKey`. The property is optional rather than required so a plain
 * kernel `Quad` is accepted unchanged.
 */
export type GraphQuad = {
  readonly s: Term;
  readonly p: Term;
  readonly o: Term;
  readonly g?: Term | null;
};

/**
 * What the fold did, for a caller to keep alongside the value.
 *
 * `graphs` is sorted by `codePointCompare`; `counts` keys are inserted in that same order and
 * frozen; `fingerprint` is `fingerprintQuads` over the folded triples, so two folds producing the
 * same triple set have the same fingerprint regardless of input order or graph provenance.
 */
export type FoldProvenance = {
  readonly policy: FoldPolicy;
  readonly graphs: readonly string[];
  readonly counts: Readonly<Record<string, number>>;
  readonly fingerprint: string;
};

/** The result of folding: either the triples with provenance, or a named refusal. */
export type FoldReading =
  | {
      readonly refused: true;
      readonly reason: string;
      readonly graphs: readonly string[];
    }
  | {
      readonly refused: false;
      readonly triples: readonly Quad[];
      readonly provenance: FoldProvenance;
    };

/** The refusal reason when `refuse` meets a graph component that is not the default graph. */
export const NAMED_GRAPH_REFUSAL_REASON = 'non-default named graph present';

/**
 * Fold the input quads onto the default graph under `policy`.
 *
 * `default-graph` merges every graph into one canonical triple set and reports the provenance.
 * `refuse` returns the same reading when every quad is in the default graph and a named refusal
 * when any non-default graph is present. The policy is echoed in `provenance.policy` so a reading
 * cannot be mistaken for the other mode.
 */
export function foldNamedGraphs(
  quads: readonly GraphQuad[],
  policy: FoldPolicy = 'default-graph',
): FoldReading {
  const counts = new Map<string, number>();
  for (const quad of quads) {
    const graph = quad.g === undefined || quad.g === null ? DEFAULT_GRAPH_KEY : termKey(quad.g);
    counts.set(graph, (counts.get(graph) ?? 0) + 1);
  }
  const graphs = Object.freeze([...counts.keys()].sort(codePointCompare));

  if (policy === 'refuse' && graphs.some((graph) => graph !== DEFAULT_GRAPH_KEY)) {
    return Object.freeze({
      refused: true as const,
      reason: NAMED_GRAPH_REFUSAL_REASON,
      graphs,
    });
  }

  const triples = Object.freeze(
    canonicalQuads(quads.map(({ s, p, o }) => ({ s, p, o }))),
  ) as readonly Quad[];

  const ordered: Record<string, number> = {};
  for (const graph of graphs) ordered[graph] = counts.get(graph) as number;

  const provenance: FoldProvenance = Object.freeze({
    policy,
    graphs,
    counts: Object.freeze(ordered),
    fingerprint: fingerprintQuads(triples),
  });

  return Object.freeze({ refused: false as const, triples, provenance });
}
