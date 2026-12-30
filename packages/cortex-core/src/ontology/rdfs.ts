/**
 * RDFS entailment as a finite rule closure, for `sh:entailment <http://www.w3.org/ns/entailment/RDFS>`.
 *
 * ## Why a separate closure instead of `materializeRl`
 *
 * OWL 2 RL subsumes the RDFS rules but adds OWL axioms (`owl:equivalentClass`, `owl:sameAs`, ...)
 * that change which nodes are instances of a class. A shapes graph that declares the RDFS regime
 * asked for RDFS entailment, not OWL; using the RL closure would answer a different question and
 * could produce a violation the RDFS regime does not entail. This module therefore applies the RDFS
 * rule set on its own, and `sh:entailment` keeps the two regimes distinct.
 *
 * ## The rules
 *
 * The closure applies the RDFS entailment rules of the RDF Semantics specification that produce
 * finite ground triples over a finite graph: `rdf1`, `rdfs2`–`rdfs13`. The infinite axiomatic
 * generalization triples (for example every name being `rdfs:Resource` through the axiomatic
 * `rdfs:Resource rdfs:subClassOf rdfs:Resource` chain) are not generated wholesale; the rules below
 * already type every subject and non-literal object as `rdfs:Resource`, which is the part a SHACL
 * shape observes.
 *
 * ## Termination
 *
 * Every rule's head is built from terms already present in the graph or from the fixed RDF/RDFS
 * vocabulary, so the closure is finite. `maxIterations` bounds the work anyway: a caller that hands
 * in a graph whose closure needs more rounds gets `reachedFixpoint: false` and the caller decides
 * whether that is a failure.
 */

import { RDF, RDFS, iri, termKey, type Quad, type Term } from './terms.js';

/** The SPARQL 1.1 entailment regime IRI for RDFS. */
export const RDFS_ENTAILMENT = 'http://www.w3.org/ns/entailment/RDFS';

const RDF_TYPE = iri(`${RDF}type`);
const RDF_PROPERTY = iri(`${RDF}Property`);
const RDFS_RESOURCE = iri(`${RDFS}Resource`);
const RDFS_CLASS = iri(`${RDFS}Class`);
const RDFS_LITERAL = iri(`${RDFS}Literal`);
const RDFS_DATATYPE = iri(`${RDFS}Datatype`);
const RDFS_SUBCLASS = iri(`${RDFS}subClassOf`);
const RDFS_SUBPROPERTY = iri(`${RDFS}subPropertyOf`);
const RDFS_DOMAIN = iri(`${RDFS}domain`);
const RDFS_RANGE = iri(`${RDFS}range`);
const RDFS_CONTAINER_MEMBERSHIP = iri(`${RDFS}ContainerMembershipProperty`);
const RDFS_MEMBER = iri(`${RDFS}member`);

/** One closure: every input triple plus every entailed triple, and how much work it took. */
export type RdfsClosure = {
  /** Input triples followed by the inferred ones, in discovery order. */
  readonly quads: readonly Quad[];
  /** How many triples the rules added. */
  readonly inferred: number;
  /** Rounds of the rule loop that ran. */
  readonly iterations: number;
  /** False when the iteration cap stopped the loop before no rule fired. */
  readonly reachedFixpoint: boolean;
};

/** Options for {@link materializeRdfs}. */
export type RdfsOptions = {
  readonly maxIterations?: number;
};

const DEFAULT_MAX_ITERATIONS = 64;

function subjectOk(term: Term): boolean {
  return term.kind !== 'literal';
}

/**
 * Close `quads` under the RDFS rules.
 *
 * Deterministic: the input order is preserved, added triples follow rule order, and two calls on
 * the same input produce the same sequence byte for byte.
 */
export function materializeRdfs(quads: readonly Quad[], options: RdfsOptions = {}): RdfsClosure {
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const out: Quad[] = [];
  const seen = new Set<string>();
  const add = (s: Term, p: Term, o: Term): boolean => {
    if (!subjectOk(s)) return false;
    const key = `${termKey(s)}\u0000${termKey(p)}\u0000${termKey(o)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    out.push({ s, p, o });
    return true;
  };
  for (const quad of quads) add(quad.s, quad.p, quad.o);
  const initial = out.length;
  let iterations = 0;
  let reachedFixpoint = true;
  for (;;) {
    if (iterations >= maxIterations) {
      reachedFixpoint = false;
      break;
    }
    iterations += 1;
    // Snapshot the facts this round reasons over. A rule's head only joins the next round's
    // snapshot, which is what makes the round's result independent of rule order.
    const snapshot = out.slice();
    let grew = false;
    const subclasses: Array<readonly [Term, Term]> = [];
    const subproperties: Array<readonly [Term, Term]> = [];
    const domains: Array<readonly [Term, Term]> = [];
    const ranges: Array<readonly [Term, Term]> = [];
    for (const q of snapshot) {
      if (q.p.kind !== 'iri') continue;
      const p = q.p.value;
      if (p === RDFS_SUBCLASS.value) {
        subclasses.push([q.s, q.o]);
      } else if (p === RDFS_SUBPROPERTY.value) {
        subproperties.push([q.s, q.o]);
      } else if (p === RDFS_DOMAIN.value) {
        domains.push([q.s, q.o]);
      } else if (p === RDFS_RANGE.value) {
        ranges.push([q.s, q.o]);
      }
      // rdf1: every predicate is a property.
      if (add(q.p, RDF_TYPE, RDF_PROPERTY)) grew = true;
      // rdfs4a / rdfs4b: every subject and non-literal object is a resource.
      if (add(q.s, RDF_TYPE, RDFS_RESOURCE)) grew = true;
      if (q.o.kind !== 'literal' && add(q.o, RDF_TYPE, RDFS_RESOURCE)) grew = true;
    }
    // rdfs2 / rdfs3: domain and range type their subjects and objects.
    for (const [property, classTerm] of domains) {
      if (property.kind !== 'iri' || classTerm.kind === 'literal') continue;
      for (const q of snapshot) {
        if (q.p.kind === 'iri' && q.p.value === property.value) {
          if (add(q.s, RDF_TYPE, classTerm)) grew = true;
        }
      }
    }
    for (const [property, classTerm] of ranges) {
      if (property.kind !== 'iri' || classTerm.kind === 'literal') continue;
      for (const q of snapshot) {
        if (q.p.kind === 'iri' && q.p.value === property.value && q.o.kind !== 'literal') {
          if (add(q.o, RDF_TYPE, classTerm)) grew = true;
        }
      }
    }
    // rdfs5 / rdfs11: subPropertyOf and subClassOf are transitive.
    for (const [a, b] of subproperties) {
      if (a.kind === 'literal' || b.kind === 'literal') continue;
      for (const [c, d] of subproperties) {
        if (c.kind !== 'literal' && termKey(c) === termKey(b)) {
          if (add(a, RDFS_SUBPROPERTY, d)) grew = true;
        }
      }
    }
    for (const [a, b] of subclasses) {
      if (a.kind === 'literal' || b.kind === 'literal') continue;
      for (const [c, d] of subclasses) {
        if (c.kind !== 'literal' && termKey(c) === termKey(b)) {
          if (add(a, RDFS_SUBCLASS, d)) grew = true;
        }
      }
    }
    // rdfs6 / rdfs10: reflexivity of subPropertyOf and subClassOf; rdfs12 / rdfs13: container
    // membership properties and datatypes.
    for (const q of snapshot) {
      if (q.p.kind !== 'iri' || q.p.value !== RDF_TYPE.value || q.o.kind !== 'iri') continue;
      if (q.o.value === RDF_PROPERTY.value) {
        if (add(q.s, RDFS_SUBPROPERTY, q.s)) grew = true;
      } else if (q.o.value === RDFS_CLASS.value) {
        if (add(q.s, RDFS_SUBCLASS, q.s)) grew = true;
      } else if (q.o.value === RDFS_CONTAINER_MEMBERSHIP.value) {
        if (add(q.s, RDFS_SUBPROPERTY, RDFS_MEMBER)) grew = true;
      } else if (q.o.value === RDFS_DATATYPE.value) {
        if (add(q.s, RDFS_SUBCLASS, RDFS_LITERAL)) grew = true;
      }
    }
    // rdfs7: subPropertyOf propagates triples.
    for (const [a, b] of subproperties) {
      if (a.kind !== 'iri' || b.kind === 'literal') continue;
      for (const q of snapshot) {
        if (q.p.kind === 'iri' && q.p.value === a.value) {
          if (add(q.s, b, q.o)) grew = true;
        }
      }
    }
    // rdfs9: subClassOf propagates types.
    for (const [a, b] of subclasses) {
      if (a.kind !== 'iri' || b.kind === 'literal') continue;
      for (const q of snapshot) {
        if (
          q.p.kind === 'iri' &&
          q.p.value === RDF_TYPE.value &&
          q.o.kind === 'iri' &&
          q.o.value === a.value
        ) {
          if (add(q.s, RDF_TYPE, b)) grew = true;
        }
      }
    }
    if (!grew) break;
  }
  return {
    quads: out,
    inferred: out.length - initial,
    iterations,
    reachedFixpoint,
  };
}
