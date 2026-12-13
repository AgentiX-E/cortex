/**
 * Edges: only the words between two mentions can justify one, and the graph refuses what it cannot hold.
 *
 * Every held-edge reason in the enum occurs here, because a reason no fixture can reach is a refusal
 * nobody can repair. The two subsumption rules are the two directions a kind-of statement takes in
 * English: `X is a Y` puts the subject on the left and `X such as Y` puts it on the right.
 */

import { describe, expect, it } from 'vitest';

import { declareDocuments, type DocumentSet } from '../learning/documents.js';
import {
  HELD_EDGE_REASONS,
  HELD_EDGE_MEANING,
  discoverEdges,
  validateRules,
  type EdgeRule,
  type Subject,
  type TermGraph,
} from '../learning/edges.js';

const KIND_OF: EdgeRule = {
  id: 'kind-of',
  kind: 'subsumption',
  relation: 'rdfs:subClassOf',
  cues: ['is a'],
};

const RULES: readonly EdgeRule[] = [
  KIND_OF,
  { id: 'also-kind-of', kind: 'subsumption', relation: 'rdfs:subClassOf', cues: ['is an'] },
  {
    id: 'such-as',
    kind: 'subsumption',
    relation: 'rdfs:subClassOf',
    cues: ['such as'],
    direction: 'right-to-left',
  },
  {
    id: 'treats',
    kind: 'relation',
    relation: 'treats',
    cues: ['treats'],
    domain: 'Drug',
    range: 'Disease',
  },
];

const SUBJECTS: readonly Subject[] = [
  { key: 'kinase', type: 'Enzyme' },
  { key: 'enzyme', type: 'Protein' },
  { key: 'protein', type: 'Protein' },
  { key: 'protein kinase', type: 'Enzyme' },
  { key: 'aspirin', type: 'Drug' },
  { key: 'ibuprofen' },
  { key: 'inflammation', type: 'Disease' },
  { key: 'fever', type: 'Disease' },
  { key: 'alpha' },
  { key: 'beta' },
];

function declared(texts: readonly string[]): DocumentSet {
  const reading = declareDocuments(texts.map((text, at) => ({ id: `d${at + 1}`, text })));
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.documents;
}

function graph(
  texts: readonly string[],
  subjects: readonly Subject[] = SUBJECTS,
  rules: readonly EdgeRule[] = RULES,
): TermGraph {
  const reading = discoverEdges(declared(texts), subjects, rules);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.graph;
}

describe('validating the rules', () => {
  it('refuses a blank identifier, a repeated one, and a blank relation', () => {
    expect(validateRules([{ ...KIND_OF, id: ' ' } as EdgeRule])[0]?.problem).toBe('empty-id');
    expect(validateRules([KIND_OF, KIND_OF])[0]?.problem).toBe('duplicate-id');
    expect(validateRules([{ ...KIND_OF, relation: '' }])[0]?.problem).toBe('empty-relation');
  });

  it('refuses an unknown kind and an unknown direction', () => {
    const wrongKind = { ...KIND_OF, kind: 'similarity' } as unknown as EdgeRule;
    expect(validateRules([wrongKind])[0]?.problem).toBe('unknown-kind');
    expect(validateRules([{ ...KIND_OF, direction: 'sideways' as never }])[0]?.problem).toBe(
      'unknown-direction',
    );
  });

  it('refuses a rule with no cue, and one whose cue is blank', () => {
    expect(validateRules([{ ...KIND_OF, cues: [] }])[0]?.problem).toBe('empty-cues');
    const blank = validateRules([{ ...KIND_OF, cues: ['  '] }]);
    expect(blank[0]?.problem).toBe('empty-cue');
    expect(blank[0]?.detail).toContain('nothing between them');
  });

  it('accepts the three declared rules', () => {
    expect(validateRules(RULES)).toEqual([]);
  });

  it('refuses the whole graph when a rule is broken, naming the rule', () => {
    const reading = discoverEdges(declared(['kinase is a enzyme']), SUBJECTS, [
      { id: '  ', kind: 'subsumption', relation: 'rdfs:subClassOf', cues: ['is a'] },
    ]);
    expect(reading.ok).toBe(false);
    if (reading.ok) return;
    expect(reading.problems[0]?.path).toBe('$[0].id');
  });
});

describe('reading an edge from the words between two mentions', () => {
  it('puts the subject on the left for `is a`', () => {
    const built = graph(['kinase is a enzyme']);
    expect(built.subsumption).toHaveLength(1);
    const edge = built.subsumption[0];
    expect(edge?.from).toBe('kinase');
    expect(edge?.to).toBe('enzyme');
    expect(edge?.rule).toBe('kind-of');
    expect(edge?.relation).toBe('rdfs:subClassOf');
    expect(edge?.cue).toBe('is a');
    expect(edge?.docId).toBe('d1');
    expect(edge?.span).toEqual({ start: 0, end: 18 });
    expect(edge?.count).toBe(1);
  });

  it('puts the subject on the right for `such as`', () => {
    const edge = graph(['enzyme such as kinase']).subsumption[0];
    expect(edge?.from).toBe('kinase');
    expect(edge?.to).toBe('enzyme');
    expect(edge?.rule).toBe('such-as');
    expect(edge?.cue).toBe('such as');
  });

  it('reads a second rule that states the same relation in other words', () => {
    const edge = graph(['kinase is an enzyme']).subsumption[0];
    expect(edge?.cue).toBe('is an');
    expect(edge?.rule).toBe('also-kind-of');
  });

  it('raises the count when a second sentence says the same thing', () => {
    const built = graph(['kinase is a enzyme. kinase is a enzyme.']);
    expect(built.subsumption).toHaveLength(1);
    expect(built.subsumption[0]?.count).toBe(2);
  });

  it('does not produce an edge when the words between are not a declared cue', () => {
    expect(graph(['kinase resembles enzyme']).subsumption).toHaveLength(0);
    expect(graph(['kinase resembles enzyme']).held).toHaveLength(0);
  });

  it('takes the longest declared term at each offset', () => {
    const built = graph(['protein kinase is a enzyme']);
    expect(built.subsumption.map((edge) => [edge.from, edge.to])).toEqual([
      ['protein kinase', 'enzyme'],
    ]);
  });

  it('does not re-read the tail of a match as a second mention', () => {
    // `protein kinase` consumes both tokens, so no `kinase` mention exists to pair with `enzyme`.
    expect(graph(['protein kinase is a enzyme']).subsumption).toHaveLength(1);
  });

  it('reads a relation edge and its signature', () => {
    const built = graph(['aspirin treats inflammation']);
    expect(built.relations).toHaveLength(1);
    expect(built.relations[0]?.relation).toBe('treats');
    expect(built.subsumption).toHaveLength(0);
  });

  it('orders two edges from one subject by their objects', () => {
    const built = graph(['aspirin treats inflammation. aspirin treats fever.']);
    expect(built.relations.map((edge) => edge.to)).toEqual(['fever', 'inflammation']);
  });

  it('keeps two rules that agree on one edge as two edges', () => {
    const built = graph(['kinase is a enzyme. kinase is an enzyme.']);
    expect(built.subsumption.map((edge) => edge.rule)).toEqual(['also-kind-of', 'kind-of']);
  });

  it('orders the edges and the nodes, so two runs agree', () => {
    const built = graph(['kinase is a enzyme. enzyme is a protein. aspirin treats inflammation']);
    expect(built.subsumption.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'enzyme->protein',
      'kinase->enzyme',
    ]);
    expect([...built.nodes].sort()).toEqual([...built.nodes]);
  });
});

describe('what the graph refuses to hold', () => {
  it('holds a second parent, and keeps the first statement', () => {
    const built = graph(['kinase is a enzyme. kinase is a protein.']);
    expect(built.subsumption.map((edge) => edge.to)).toEqual(['enzyme']);
    expect(built.held).toHaveLength(1);
    expect(built.held[0]?.reason).toBe('second-parent');
    expect(built.held[0]?.edge.to).toBe('protein');
    expect(built.held[0]?.detail).toContain('d1');
  });

  it('holds the edge that would close a cycle', () => {
    const built = graph(['alpha such as beta. beta such as alpha.']);
    expect(built.subsumption.map((edge) => `${edge.from}->${edge.to}`)).toEqual(['beta->alpha']);
    expect(built.held[0]?.reason).toBe('would-create-cycle');
  });

  it('holds an edge whose subject is not the declared domain', () => {
    const built = graph(['kinase treats inflammation']);
    expect(built.relations).toHaveLength(0);
    expect(built.held[0]?.reason).toBe('domain-violation');
  });

  it('holds an edge whose object is not the declared range', () => {
    const built = graph(['aspirin treats kinase']);
    expect(built.held[0]?.reason).toBe('range-violation');
  });

  it('holds an edge whose endpoint carries no type at all', () => {
    const built = graph(['ibuprofen treats inflammation']);
    expect(built.relations).toHaveLength(0);
    expect(built.held[0]?.reason).toBe('untyped-endpoint');
  });

  it('holds an untyped object as an endpoint, not only an untyped subject', () => {
    const built = graph(['aspirin treats ibuprofen']);
    expect(built.held[0]?.reason).toBe('untyped-endpoint');
    expect(built.held[0]?.edge.to).toBe('ibuprofen');
  });

  it('reaches every reason in the enum, which is what makes the vocabulary complete', () => {
    const seen = new Set(
      [
        'kinase is a enzyme. kinase is a protein.',
        'alpha such as beta. beta such as alpha.',
        'kinase treats inflammation',
        'aspirin treats kinase',
        'aspirin treats ibuprofen',
      ].flatMap((text) => graph([text]).held.map((one) => one.reason)),
    );
    expect([...seen].sort()).toEqual([...HELD_EDGE_REASONS].sort());
    for (const reason of HELD_EDGE_REASONS)
      expect(HELD_EDGE_MEANING[reason].length).toBeGreaterThan(20);
  });
});
