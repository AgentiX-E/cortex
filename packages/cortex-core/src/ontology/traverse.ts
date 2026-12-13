/**
 * Multi-hop traversal that cannot take a hop the model does not license.
 *
 * ## The distinction this file exists to make
 *
 * A graph walk is trivial to write and trivially wrong, because the cheap version follows every
 * object property from every node and returns "related things" — which is what a search engine
 * already does, with a score attached. The claim in `O-24` is narrower and harder: at each hop the
 * **model** decides whether the hop is legal. A property may be followed from a class only when its
 * `domain` is that class or an ancestor of it, and it may land only on its `range`. A datatype
 * property is never a hop, and neither is an object property whose range is a class this document
 * does not declare — that edge leaves the model, and following it would turn a traversal into a crawl.
 *
 * So the output is not "everything reachable"; it is the set of classes reachable by a chain of
 * licensed property applications, each path naming the properties it took. A caller can then answer
 * "how is a customer connected to a shipment" with a chain the ontology agrees with, instead of with a
 * similarity score.
 *
 * ## Why a breadth-first spanning tree and not every path
 *
 * The number of paths in a graph with cycles is infinite, and the number of *simple* paths is
 * exponential. Neither is an artefact a caller can use. What a caller needs is one licensed reason per
 * reached class, and the shortest chain is the one that reads best and the one that costs least to
 * render. So the walk returns the first (shortest) path to each class and stops expanding that class
 * again — the visit set is the cycle guard and the path selector at once.
 *
 * Determinism follows from two things and needs both: properties are tried in code-point order of
 * `(property, range)`, and the queue is FIFO. A `Map`'s insertion order would be a function of the
 * document's authoring order, so a document with its property list reversed would report a different
 * spanning tree while describing the same model.
 *
 * ## Why the cap is explicit and why truncation is reported
 *
 * A hop cap with a default is a parameter nobody chose. `hopCap` is required, `0` is legal (and means
 * "the start and nothing else"), and when the cap is what stopped the walk the result says
 * `truncated: true`. A traversal that silently stopped at its bound reads exactly like a traversal
 * that found everything, which is the failure mode this repository has retracted twice at the
 * benchmark layer; the same discipline applies here.
 *
 * ## Why the census carries `refused`, `external` and `revisits`
 *
 * They are the three reasons a hop was not taken, and each of them is a statement about the model
 * rather than about the query: a datatype property on the class says the author expected a literal
 * there, an out-of-document range says the model is open at that point, and a revisit says the walk
 * closed a cycle. Without them, "nothing more was reachable" and "the model is too thin to say more"
 * are the same sentence.
 */

import { codePointCompare } from './terms.js';
import type { OntologyDocument } from './projection.js';

/** One licensed hop: the property applied and the class it landed on. */
type TraversalHop = {
  readonly property: string;
  readonly to: string;
};

/** One reason a class is reached: the start, the hops, and the class at the end. */
type TraversalPath = {
  readonly start: string;
  readonly hops: readonly TraversalHop[];
  readonly end: string;
};

/** Why a hop did not happen, counted by cause. */
type TraversalCensus = {
  /** Classes whose outgoing properties were examined. */
  readonly expanded: number;
  /** Datatype properties on an expanded class: a literal is not a class, so there is no hop. */
  readonly refused: number;
  /** Object properties whose range the document does not declare: the edge leaves the model. */
  readonly external: number;
  /** Hops whose target had already been reached, which is how a cycle shows up. */
  readonly revisits: number;
};

type TypedTraversal = {
  readonly start: string;
  readonly hopCap: number;
  /** The longest path returned. `0` when the start is the only class reached. */
  readonly depth: number;
  /** One path per reached class, in discovery order: shortest first, ties by property then range. */
  readonly paths: readonly TraversalPath[];
  /** True when a class at the cap still had a licensed hop to a class not yet reached. */
  readonly truncated: boolean;
  readonly census: TraversalCensus;
};

/** Why a traversal did not run. Two members, because there are two ways to be unable to start. */
type TraversalRefusal = 'unknown-start' | 'bad-hop-cap';

/** One sentence per refusal, which is the definition of the enum. */
export const TRAVERSAL_REFUSAL_MEANING: Readonly<Record<TraversalRefusal, string>> = Object.freeze({
  'unknown-start':
    'the class is not declared by the document, so no property domain can license a first hop',
  'bad-hop-cap':
    'the cap is not a non-negative integer, so the walk would either never happen or never stop',
});

/** Either the walk, or why it could not start. */
export type TraversalReading =
  | { readonly ok: true; readonly traversal: TypedTraversal }
  | { readonly ok: false; readonly reason: TraversalRefusal; readonly detail: string };

type TraversalRequest = {
  readonly start: string;
  readonly hopCap: number;
};

/** A class and the path that reached it, which is what the queue carries. */
type Frontier = {
  readonly cls: string;
  readonly hops: readonly TraversalHop[];
};

/**
 * The classes a class is, transitively, a subclass of — itself included.
 *
 * Cycles are tolerated rather than rejected: a document with `A subClassOf B` and `B subClassOf A`
 * is a defect in the document, and refusing to traverse it would turn a modelling mistake into a
 * traversal outage. The visit set makes the closure terminate; the property this function owes its
 * caller is "every ancestor reachable by a stated edge", which is still well defined.
 */
function ancestorsOf(document: OntologyDocument, start: string): ReadonlySet<string> {
  const parents = new Map<string, readonly string[]>();
  for (const entry of document.classes) parents.set(entry.id, entry.subClassOf ?? []);
  const seen = new Set<string>([start]);
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const parent of parents.get(current) ?? []) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      stack.push(parent);
    }
  }
  return seen;
}

export function traverseTyped(
  document: OntologyDocument,
  request: TraversalRequest,
): TraversalReading {
  const { start, hopCap } = request;
  if (!Number.isInteger(hopCap) || hopCap < 0) {
    return {
      ok: false,
      reason: 'bad-hop-cap',
      detail: `hopCap ${String(hopCap)} is not a non-negative integer. ${TRAVERSAL_REFUSAL_MEANING['bad-hop-cap']}`,
    };
  }
  const declared = new Set(document.classes.map((entry) => entry.id));
  if (!declared.has(start)) {
    return {
      ok: false,
      reason: 'unknown-start',
      detail: `${JSON.stringify(start)} is not a declared class. ${TRAVERSAL_REFUSAL_MEANING['unknown-start']}`,
    };
  }

  const ancestors = new Map<string, ReadonlySet<string>>();
  const ancestorsOfClass = (cls: string): ReadonlySet<string> => {
    const held = ancestors.get(cls);
    if (held !== undefined) return held;
    const computed = ancestorsOf(document, cls);
    ancestors.set(cls, computed);
    return computed;
  };

  const objectProperties = document.properties.filter((property) => property.kind === 'object');
  const datatypeProperties = document.properties.filter((property) => property.kind === 'datatype');

  /** The licensed hops out of a class, in the one order the walk may use. */
  const hopsFrom = (
    cls: string,
  ): readonly { property: string; to: string; external: boolean }[] => {
    const inherited = ancestorsOfClass(cls);
    const licensed = objectProperties
      .filter((property) => inherited.has(property.domain))
      .map((property) => ({
        property: property.id,
        to: property.range,
        external: !declared.has(property.range),
      }));
    return [...licensed].sort(
      (left, right) =>
        codePointCompare(left.property, right.property) || codePointCompare(left.to, right.to),
    );
  };

  const reached = new Set<string>([start]);
  const paths: TraversalPath[] = [];
  let expanded = 0;
  let refused = 0;
  let external = 0;
  let revisits = 0;
  let truncated = false;
  let frontier: Frontier[] = [{ cls: start, hops: [] }];

  for (let depth = 1; depth <= hopCap; depth += 1) {
    const next: Frontier[] = [];
    for (const node of frontier) {
      expanded += 1;
      refused += datatypeProperties.filter((property) =>
        ancestorsOfClass(node.cls).has(property.domain),
      ).length;
      for (const hop of hopsFrom(node.cls)) {
        if (hop.external) {
          external += 1;
          continue;
        }
        if (reached.has(hop.to)) {
          revisits += 1;
          continue;
        }
        reached.add(hop.to);
        const hops = [...node.hops, { property: hop.property, to: hop.to }];
        paths.push({ start, hops: Object.freeze(hops), end: hop.to });
        next.push({ cls: hop.to, hops });
      }
    }
    if (depth === hopCap) {
      // Only now is "there is more" knowable: every class the walk could reach at this depth has
      // been reached, so an unvisited target is a target the cap withheld.
      truncated = next.some((node) =>
        hopsFrom(node.cls).some((hop) => !hop.external && !reached.has(hop.to)),
      );
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  // A cap of zero never enters the loop, so "the cap withheld something" has to be asked of the start
  // directly. Without this branch a traversal that returned nothing would report `truncated: false`,
  // which is the opposite of what a caller passing `hopCap: 0` needs to know.
  if (hopCap === 0) {
    truncated = hopsFrom(start).some((hop) => !hop.external);
  }

  const depth = paths.reduce((deepest, path) => Math.max(deepest, path.hops.length), 0);
  return {
    ok: true,
    traversal: {
      start,
      hopCap,
      depth,
      paths: Object.freeze(paths),
      truncated,
      census: { expanded, refused, external, revisits },
    },
  };
}
