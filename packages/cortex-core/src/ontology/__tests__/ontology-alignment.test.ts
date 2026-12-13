/**
 * Alignment candidates: a zone that proposes, and a check that refuses to merge quietly.
 *
 * The two capabilities share one module because they share one boundary: the moment a candidate becomes
 * a quad. `alignmentCrossOver` counts the candidates that cross that boundary before anyone decided
 * (a self-correspondence, an axiom already asserted, a dangling endpoint), and `checkAlignment` is the
 * only function that draws a quad from a candidate — into a merged copy, so that "what the documents
 * say" and "what the proposal says" never become one graph.
 *
 * The conservativity tests are the ones worth reading. A merge that derives `A ⊑ D` from `A ≡ B` and
 * `B ⊑ D` is not an extension of the source document; it rewrites it, and every count computed over the
 * merged model afterwards inherits the rewrite without a trace.
 */

import { describe, expect, it } from 'vitest';

import {
  ALIGNMENT_RELATION_MEANING,
  CROSSOVER_MEANING,
  PROPOSAL_REFUSAL_MEANING,
  alignmentAxiom,
  alignmentCrossOver,
  checkAlignment,
  proposeAlignments,
  type AlignmentZone,
} from '../learning/alignment.js';
import { OWL, RDFS, XSD, blankNode, iri, literal } from '../terms.js';
import type { OntologyDocument } from '../projection.js';

const S = 'http://s.example/onto#';
const T = 'http://t.example/onto#';

const source: OntologyDocument = {
  id: 'http://s.example/onto',
  classes: [
    { id: `${S}Person`, label: 'Person' },
    { id: `${S}Customer`, label: 'customer' },
    { id: `${S}Lone` },
  ],
  properties: [{ id: `${S}places`, kind: 'object', domain: `${S}Customer`, range: `${S}Person` }],
};

const target: OntologyDocument = {
  id: 'http://t.example/onto',
  classes: [
    { id: `${T}Person`, label: 'Person' },
    { id: `${T}Customer`, label: 'Customer' },
    { id: `${T}Unmatched`, label: 'Unmatched' },
  ],
  properties: [],
};

type AlignmentCandidate = AlignmentZone['candidates'][number];
type AlignmentRelation = AlignmentCandidate['relation'];

function zoneOf(candidates: readonly AlignmentCandidate[]): AlignmentZone {
  return { sourceId: source.id, targetId: target.id, candidates };
}

function candidate(
  from: string,
  to: string,
  relation: AlignmentRelation = 'same-as',
  id = `c:${from}->${to}`,
): AlignmentCandidate {
  return { id, source: from, target: to, relation, cue: 'label-exact' };
}

function proposals(): readonly AlignmentCandidate[] {
  const reading = proposeAlignments(source, target);
  if (!reading.ok) throw new Error(`expected a zone, got ${reading.reason}`);
  return reading.zone.candidates;
}

describe('proposing', () => {
  it('refuses two documents that share one identifier', () => {
    const reading = proposeAlignments(source, { ...target, id: source.id });
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.reason).toBe('same-document');
    expect(reading.detail).toContain(PROPOSAL_REFUSAL_MEANING['same-document']);
  });

  it('matches an exactly equal label and says so', () => {
    const person = proposals().find((one) => one.source === `${S}Person`);
    expect(person?.target).toBe(`${T}Person`);
    expect(person?.cue).toBe('label-exact');
    expect(person?.relation).toBe('same-as');
  });

  it('matches a label that differs only by case, and records the weaker cue', () => {
    const customer = proposals().find((one) => one.source === `${S}Customer`);
    expect(customer?.target).toBe(`${T}Customer`);
    expect(customer?.cue).toBe('label-folded');
  });

  it('falls back to the local name when a class has no label', () => {
    const lone = proposals().find((one) => one.source === `${S}Lone`);
    expect(lone).toBeUndefined();
    const byName = proposeAlignments(source, {
      id: 'http://u.example/onto',
      classes: [{ id: 'http://u.example/onto#Lone' }],
      properties: [],
    });
    expect(byName.ok).toBe(true);
    if (!byName.ok) return;
    expect(byName.zone.candidates.map((one) => one.target)).toEqual(['http://u.example/onto#Lone']);
  });

  it('proposes nothing for a label that names two classes on one side', () => {
    const ambiguous: OntologyDocument = {
      id: target.id,
      classes: [
        { id: `${T}Person`, label: 'Person' },
        { id: `${T}PersonAgain`, label: 'person' },
        { id: `${T}Customer`, label: 'Customer' },
      ],
      properties: [],
    };
    const reading = proposeAlignments(source, ambiguous);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.zone.candidates.map((one) => one.source)).toEqual([`${S}Customer`]);
  });

  it('falls back to the last path segment when an identifier has no fragment', () => {
    const slashy: OntologyDocument = {
      id: 'http://slash.example/onto',
      classes: [{ id: 'http://slash.example/onto/Term' }],
      properties: [],
    };
    const other: OntologyDocument = {
      id: 'http://other.example/onto',
      classes: [{ id: 'http://other.example/onto/Term' }],
      properties: [],
    };
    const reading = proposeAlignments(slashy, other);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.zone.candidates.map((one) => one.target)).toEqual([
      'http://other.example/onto/Term',
    ]);
  });

  it('proposes nothing for a class whose label is empty', () => {
    const blank: OntologyDocument = {
      id: 'http://blank.example/onto',
      classes: [
        { id: 'http://blank.example/onto#Nameless', label: '' },
        { id: 'http://blank.example/onto#Person', label: 'Person' },
      ],
      properties: [],
    };
    const reading = proposeAlignments(source, blank);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.zone.candidates.map((one) => one.source)).toEqual([`${S}Person`]);
  });

  it('does not propose a class the two documents already share', () => {
    const shared: OntologyDocument = {
      id: 'http://v.example/onto',
      classes: [{ id: `${S}Person`, label: 'Person' }],
      properties: [],
    };
    const reading = proposeAlignments(source, shared);
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.zone.candidates).toEqual([]);
  });

  it('sorts the candidates and freezes the zone', () => {
    const candidates = proposals();
    const keys = candidates.map((one) => one.source);
    expect(keys).toEqual([...keys].sort());
    const reading = proposeAlignments(source, target);
    expect(reading.ok && Object.isFrozen(reading.zone.candidates)).toBe(true);
  });

  it('gives a candidate a content-addressed identifier that two runs agree on', () => {
    const first = proposals();
    const second = proposals();
    expect(second.map((one) => one.id)).toEqual(first.map((one) => one.id));
    expect(new Set(first.map((one) => one.id)).size).toBe(first.length);
  });

  it('leaves both documents exactly as they were', () => {
    const before = JSON.stringify([source, target]);
    proposeAlignments(source, target);
    expect(JSON.stringify([source, target])).toBe(before);
  });
});

describe('cross-over between the zone and the asserted graph', () => {
  it('reports zero for a fresh proposal', () => {
    const crossing = alignmentCrossOver(source, target, zoneOf(proposals()));
    expect(crossing.crossover).toBe(0);
    expect(crossing.redundant).toBe(0);
    expect(crossing.dangling).toBe(0);
    expect(crossing.witnesses).toEqual([]);
  });

  it('reports a source endpoint the source document does not declare', () => {
    const crossing = alignmentCrossOver(
      source,
      target,
      zoneOf([candidate(`${S}Ghost`, `${T}Person`)]),
    );
    expect(crossing.dangling).toBe(1);
    expect(crossing.crossover).toBe(1);
    expect(crossing.witnesses[0]?.kind).toBe('dangling');
    expect(crossing.witnesses[0]?.detail).toContain(CROSSOVER_MEANING.dangling);
    expect(crossing.witnesses[0]?.detail).toContain(source.id);
  });

  it('reports a target endpoint the target document does not declare', () => {
    const crossing = alignmentCrossOver(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Ghost`)]),
    );
    expect(crossing.dangling).toBe(1);
    expect(crossing.witnesses[0]?.detail).toContain(target.id);
  });

  it('reports a correspondence a class makes with itself', () => {
    const crossing = alignmentCrossOver(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${S}Person`)]),
    );
    // The endpoint is not a target class, so it is dangling before it is a self-correspondence: the
    // classification order is stated, and an endpoint that does not exist is the first defect.
    expect(crossing.dangling).toBe(1);
    const same: OntologyDocument = {
      id: 'http://w.example/onto',
      classes: [{ id: `${S}Person`, label: 'Person' }],
      properties: [],
    };
    const self = alignmentCrossOver(
      source,
      { ...same, id: 'http://w.example/other' },
      zoneOf([candidate(`${S}Person`, `${S}Person`)]),
    );
    expect(self.dangling).toBe(0);
    expect(self.redundant).toBe(1);
    expect(self.witnesses[0]?.kind).toBe('self-correspondence');
  });

  it('reports an axiom the asserted graphs already state', () => {
    const bridge: OntologyDocument = {
      id: source.id,
      classes: [{ id: `${S}Person`, label: 'Person', subClassOf: [`${T}Customer`] }],
      properties: [],
    };
    const crossing = alignmentCrossOver(
      bridge,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Customer`, 'source-under-target')]),
    );
    expect(crossing.redundant).toBe(1);
    expect(crossing.witnesses[0]?.kind).toBe('already-stated');
    expect(crossing.witnesses[0]?.detail).toContain(CROSSOVER_MEANING['already-stated']);
  });

  it('counts candidates rather than conditions', () => {
    const crossing = alignmentCrossOver(
      source,
      target,
      zoneOf([candidate(`${S}Ghost`, `${T}Ghost`), candidate(`${S}Person`, `${T}Person`)]),
    );
    expect(crossing.crossover).toBe(1);
    expect(crossing.witnesses).toHaveLength(1);
  });
});

describe('the axiom a candidate proposes', () => {
  it('states an equivalence for same-as and a subsumption for the two directed relations', () => {
    const same = alignmentAxiom(candidate(`${S}Person`, `${T}Person`));
    expect(same).toEqual({
      s: iri(`${S}Person`),
      p: iri(`${OWL}equivalentClass`),
      o: iri(`${T}Person`),
    });
    const under = alignmentAxiom(candidate(`${S}Person`, `${T}Person`, 'source-under-target'));
    expect(under.p).toEqual(iri(`${RDFS}subClassOf`));
    expect(under.s).toEqual(iri(`${S}Person`));
    const over = alignmentAxiom(candidate(`${S}Person`, `${T}Person`, 'target-under-source'));
    expect(over.s).toEqual(iri(`${T}Person`));
    expect(over.o).toEqual(iri(`${S}Person`));
    expect(Object.keys(ALIGNMENT_RELATION_MEANING)).toEqual([
      'same-as',
      'source-under-target',
      'target-under-source',
    ]);
  });
});

describe('the logical criteria', () => {
  it('reports a merge that is conservative, and the entailments the merge bought', () => {
    const alignment = checkAlignment(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
    );
    expect(alignment.candidates).toBe(1);
    expect(alignment.violations).toEqual([]);
    expect(alignment.conservative).toBe(true);
    expect(alignment.leakedCount).toBe(0);
    expect(alignment.added).toBeGreaterThan(0);
  });

  it('reports a merge that rewrites the source, and names the entailment', () => {
    // `B ⊑ D` in the target and `A ≡ B` from the zone together derive `A ⊑ D`, which speaks only about
    // the source's own classes and which the source cannot derive.
    const widening: OntologyDocument = {
      id: 'http://t2.example/onto',
      classes: [{ id: `${T}Wide`, subClassOf: [`${S}Lone`] }],
      properties: [],
    };
    const alignment = checkAlignment(
      source,
      widening,
      zoneOf([candidate(`${S}Person`, `${T}Wide`)]),
    );
    expect(alignment.conservative).toBe(false);
    // Two entailments, and the second is the one a single-quad check would miss: the schema rule that
    // reads a range off the class hierarchy carries the same rewiring onto the property, so the merge
    // also says `places rdfs:range Lone`. A criterion that counted only the subsumption would report a
    // smaller number for the same defect.
    expect(alignment.leakedCount).toBe(2);
    expect(alignment.leaked[0]).toContain('source:');
    expect(alignment.leaked[0]).toContain(`${S}Person`);
    expect(alignment.leaked[0]).toContain(`${S}Lone`);
    expect(alignment.leaked[1]).toContain(`${S}places`);
  });

  it('caps the leaked list while keeping the count', () => {
    const widening: OntologyDocument = {
      id: 'http://t2.example/onto',
      classes: [{ id: `${T}Wide`, subClassOf: [`${S}Lone`] }],
      properties: [],
    };
    const alignment = checkAlignment(
      source,
      widening,
      zoneOf([candidate(`${S}Person`, `${T}Wide`)]),
      {
        examples: 0,
      },
    );
    expect(alignment.leaked).toEqual([]);
    expect(alignment.leakedCount).toBe(2);
    expect(alignment.truncated).toBe(true);
    expect(alignment.conservative).toBe(false);
  });

  it('reports a candidate that empties a class the graph declares disjoint', () => {
    const alignment = checkAlignment(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
      {
        asserted: [{ s: iri(`${S}Person`), p: iri(`${OWL}disjointWith`), o: iri(`${T}Person`) }],
      },
    );
    expect(alignment.violations).toHaveLength(1);
    expect(alignment.violations[0]?.kind).toBe('emptied-class');
    expect(alignment.violations[0]?.candidate).toBe(`c:${S}Person->${T}Person`);
    expect(alignment.violations[0]?.detail).toContain(`${S}Person`);
  });

  it('empties the target class for a relation that subsumes the target', () => {
    const alignment = checkAlignment(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`, 'target-under-source')]),
      {
        asserted: [{ s: iri(`${T}Person`), p: iri(`${OWL}disjointWith`), o: iri(`${S}Person`) }],
      },
    );
    expect(alignment.violations[0]?.detail).toContain(`${T}Person`);
  });

  it('reports an inconsistency the closure finds over the caller\u2019s graph', () => {
    const alignment = checkAlignment(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
      {
        asserted: [
          { s: iri('http://ex/x'), p: iri(`${OWL}sameAs`), o: iri('http://ex/y') },
          { s: iri('http://ex/x'), p: iri(`${OWL}differentFrom`), o: iri('http://ex/y') },
        ],
      },
    );
    const inconsistent = alignment.violations.filter((one) => one.kind === 'inconsistent');
    // One contradiction, several witnesses: the rule fires once per premise pair it can reach it
    // through, and every one of them names its premises. Collapsing them to one would throw away the
    // only evidence a reader has for why the merge is refused.
    expect(inconsistent.length).toBeGreaterThanOrEqual(1);
    for (const one of inconsistent) {
      expect(one.candidate).toBeNull();
      expect(one.detail).toContain('eq-diff1');
    }
  });

  it('counts no candidates and no violations for an empty zone', () => {
    const alignment = checkAlignment(source, target, zoneOf([]));
    expect(alignment.candidates).toBe(0);
    expect(alignment.violations).toEqual([]);
    expect(alignment.conservative).toBe(true);
    expect(alignment.added).toBe(0);
  });

  it('refuses to attribute a class expression to either side', () => {
    const alignment = checkAlignment(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
      {
        // A blank superclass of the target class. The merge derives `Person subClassOf _:expr`, whose
        // subject is the source's and whose object is a class expression defined somewhere this checker
        // cannot see; attributing it to the source would be a claim about code that is not here.
        asserted: [{ s: iri(`${T}Person`), p: iri(`${RDFS}subClassOf`), o: blankNode('expr') }],
      },
    );
    expect(alignment.leakedCount).toBe(0);
    expect(alignment.conservative).toBe(true);
  });

  it('reports a leak into the target vocabulary, not only into the source', () => {
    const extending: OntologyDocument = {
      id: source.id,
      classes: [{ id: `${S}Person`, subClassOf: [`${T}Unmatched`] }],
      properties: [],
    };
    const alignment = checkAlignment(
      extending,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
    );
    expect(alignment.conservative).toBe(false);
    expect(alignment.leaked.some((one) => one.startsWith('target:'))).toBe(true);
  });

  it('refuses to read a quadruple that is not about a resource as a model statement', () => {
    const alignment = checkAlignment(
      source,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
      {
        asserted: [
          // A blank object names a class expression defined elsewhere, a literal predicate is not a
          // predicate, and a literal object of `owl:disjointWith` names no class. None of the three is
          // an entailment about either model, so none of them may be counted as one.
          { s: iri(`${S}Person`), p: iri(`${RDFS}subClassOf`), o: blankNode('b1') },
          { s: iri(`${S}Person`), p: literal('not-a-predicate'), o: literal('x') },
          { s: iri(`${S}Person`), p: iri(`${OWL}disjointWith`), o: literal('x') },
        ],
      },
    );
    expect(alignment.leakedCount).toBe(0);
    expect(alignment.violations).toEqual([]);
  });

  it('leaves both documents exactly as they were', () => {
    const before = JSON.stringify([source, target]);
    checkAlignment(source, target, zoneOf([candidate(`${S}Person`, `${T}Person`)]), {
      asserted: [{ s: iri(`${S}Person`), p: iri(`${OWL}disjointWith`), o: iri(`${T}Person`) }],
    });
    expect(JSON.stringify([source, target])).toBe(before);
  });

  it('counts a value of the source\u2019s own data property as a statement about the source', () => {
    const withData: OntologyDocument = {
      id: source.id,
      classes: [{ id: `${S}Person`, label: 'Person' }],
      properties: [
        { id: `${S}nickname`, kind: 'datatype', domain: `${S}Person`, range: `${XSD}string` },
      ],
    };
    const alignment = checkAlignment(
      withData,
      target,
      zoneOf([candidate(`${S}Person`, `${T}Person`)]),
      {
        asserted: [
          { s: iri(`${S}Person`), p: iri(`${S}nickname`), o: literal('a person, by the caller') },
        ],
      },
    );
    // Nothing leaks, and the reason is attribution rather than tolerance: the quad is in the merge
    // *without* the alignment, so the alignment did not put it there. A criterion that compared against
    // the source document alone would report a leak here and blame the proposal for the caller's data —
    // and would report a different number for the same proposal on a caller with more instances.
    expect(alignment.leakedCount).toBe(0);
  });
});
