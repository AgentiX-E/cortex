/**
 * Admission: a term is what the corpus can reproduce, and an edge into a held term is an edge into nothing.
 *
 * The span checks are the product of this module, so each is asserted against a real proposal shape
 * rather than a synthetic one: the fabricated term here is `BRCA3`, a real gene family, given a span
 * that reads `kinase`. A pipeline that checked the shape of the claim rather than re-reading the span
 * would admit it, and every join through it would be a lie no later check could localise.
 */

import { describe, expect, it } from 'vitest';

import { declareDocuments, type DocumentSet } from '../learning/documents.js';
import { discoverEdges, type EdgeRule, type TermGraph } from '../learning/edges.js';
import { assignTypes, declareTypeSpace, type TypeSpace } from '../learning/typing.js';
import { extractCandidates } from '../learning/candidates.js';
import {
  LEARN_REASONS,
  LEARN_REASON_MEANING,
  admitLearning,
  cueProposal,
  termId,
  type LearnReason,
  type LearningContext,
  type LearningReport,
} from '../learning/admission.js';

const TEXT = 'kinase is a enzyme. aspirin treats inflammation.';
const RULES: readonly EdgeRule[] = [
  { id: 'kind-of', kind: 'subsumption', relation: 'rdfs:subClassOf', cues: ['is a'] },
  {
    id: 'treats',
    kind: 'relation',
    relation: 'treats',
    cues: ['treats'],
    domain: 'Drug',
    range: 'Disease',
  },
];
const TYPES = [
  { id: 'Enzyme', label: 'enzyme', cues: [{ kind: 'suffix', text: 'ase' }] },
  { id: 'Protein', label: 'protein', cues: [{ kind: 'head', text: 'protein' }] },
  { id: 'Drug', label: 'drug', cues: [{ kind: 'suffix', text: 'prin' }] },
  { id: 'Disease', label: 'disease', cues: [{ kind: 'suffix', text: 'ation' }] },
];

function documents(): DocumentSet {
  const reading = declareDocuments([{ id: 'd1', text: TEXT }]);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.documents;
}

function space(): TypeSpace {
  const reading = declareTypeSpace(TYPES);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.space;
}

const SUBJECTS = [
  { key: 'kinase', type: 'Enzyme' },
  { key: 'enzyme', type: 'Protein' },
  { key: 'aspirin', type: 'Drug' },
  { key: 'inflammation', type: 'Disease' },
];

function graph(subjects = SUBJECTS): TermGraph {
  const reading = discoverEdges(documents(), subjects, RULES);
  if (!reading.ok) throw new Error(JSON.stringify(reading.problems));
  return reading.graph;
}

function context(withGraph: TermGraph = graph()): LearningContext {
  return { documents: documents(), typeSpace: space(), graph: withGraph };
}

function report(proposal: unknown, ctx: LearningContext = context()): LearningReport {
  const reading = admitLearning(proposal, ctx);
  if (!reading.ok) throw new Error(reading.detail);
  return reading.report;
}

const KINASE = {
  key: 'kinase',
  form: 'kinase',
  type: 'Enzyme',
  span: { docId: 'd1', start: 0, end: 6 },
};
const ENZYME = { key: 'enzyme', type: 'Protein', span: { docId: 'd1', start: 12, end: 18 } };
const ASPIRIN = { key: 'aspirin', type: 'Drug', span: { docId: 'd1', start: 20, end: 27 } };
const INFLAMMATION = {
  key: 'inflammation',
  type: 'Disease',
  span: { docId: 'd1', start: 35, end: 47 },
};

describe('admitting a term the corpus reproduces', () => {
  it('admits it with a content-addressed identifier and the span it named', () => {
    const admitted = report({ terms: [KINASE, ENZYME] });
    expect(admitted.terms.map((one) => [one.key, one.type])).toEqual([
      ['enzyme', 'Protein'],
      ['kinase', 'Enzyme'],
    ]);
    expect(admitted.terms[1]?.id).toBe(termId('kinase'));
    expect(admitted.terms[1]?.id).toMatch(/^TERM:[0-9a-f]{12}$/);
    expect(admitted.terms[1]?.span).toEqual({ docId: 'd1', start: 0, end: 6 });
    expect(admitted.terms[0]?.form).toBe('enzyme');
  });

  it('admits a surface whose case differs, because case is a spelling difference', () => {
    const admitted = report({
      terms: [{ key: 'KINASE', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } }],
    });
    expect(admitted.terms[0]?.key).toBe('kinase');
    expect(admitted.terms[0]?.form).toBe('KINASE');
  });

  it('keeps the edges whose endpoints both entered, in both families', () => {
    const admitted = report({ terms: [KINASE, ENZYME, ASPIRIN, INFLAMMATION] });
    expect(admitted.subsumption.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'kinase->enzyme',
    ]);
    expect(admitted.relations.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'aspirin->inflammation',
    ]);
    expect(admitted.dropped).toHaveLength(0);
  });

  it('reports the same fingerprint for two runs of one proposal', () => {
    expect(report({ terms: [KINASE, ENZYME, ASPIRIN, INFLAMMATION] }).fingerprint).toBe(
      report({ terms: [INFLAMMATION, ASPIRIN, ENZYME, KINASE] }).fingerprint,
    );
  });

  it('says a fabrication count of zero, which is a consequence of the path and not a measurement', () => {
    const admitted = report({ terms: [KINASE] });
    expect(admitted.fabricated).toBe(0);
    expect(admitted.total).toBe(1);
  });
});

describe('holding a claim the corpus does not support', () => {
  const cases: readonly {
    readonly name: string;
    readonly claim: unknown;
    readonly says: string;
  }[] = [
    { name: 'not a record', claim: null, says: 'not-a-term' },
    {
      name: 'a key that is not a string',
      claim: { key: 4, type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } },
      says: 'blank-key',
    },
    { name: 'a blank key', claim: { key: '  ', type: 'Enzyme' }, says: 'blank-key' },
    {
      name: 'a span whose document is not a string',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 4, start: 0, end: 6 } },
      says: 'not-a-term',
    },
    {
      name: 'a span whose start is not a number',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: '0', end: 6 } },
      says: 'not-a-term',
    },
    {
      name: 'a span whose start is not a whole number',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 1.5, end: 6 } },
      says: 'not-a-term',
    },
    {
      name: 'a span whose end is not a number',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 0, end: '6' } },
      says: 'not-a-term',
    },
    {
      name: 'a span that is not a span',
      claim: { key: 'kinase', type: 'Enzyme', span: 4 },
      says: 'not-a-term',
    },
    {
      name: 'a document the corpus does not hold',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd9', start: 0, end: 6 } },
      says: 'unknown-document',
    },
    {
      name: 'a span past the end of the document',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 99 } },
      says: 'span-outside-document',
    },
    {
      name: 'a span that runs backwards',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 6, end: 6 } },
      says: 'span-outside-document',
    },
    {
      name: 'a span that starts before the document',
      claim: { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: -2, end: 6 } },
      says: 'span-outside-document',
    },
    {
      name: 'a term the span does not reproduce',
      claim: { key: 'BRCA3', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } },
      says: 'span-does-not-reproduce-key',
    },
    {
      name: 'a type outside the space',
      claim: { key: 'kinase', type: 'Kinase', span: { docId: 'd1', start: 0, end: 6 } },
      says: 'unknown-type',
    },
    {
      name: 'a type that is not a string',
      claim: { key: 'kinase', type: 3, span: { docId: 'd1', start: 0, end: 6 } },
      says: 'unknown-type',
    },
    {
      name: 'no type at all',
      claim: { key: 'kinase', span: { docId: 'd1', start: 0, end: 6 } },
      says: 'untyped',
    },
  ];

  it.each(cases)('holds $name with its reason', ({ claim, says }) => {
    const held = report({ terms: [claim] });
    expect(held.terms).toHaveLength(0);
    expect(held.held[0]?.reason).toBe(says);
    expect(held.held[0]?.detail.length).toBeGreaterThan(10);
  });

  it('names the identifier it refused and the one that already holds the key', () => {
    const unknownType = report({
      terms: [{ key: 'kinase', type: 'Kinase', span: { docId: 'd1', start: 0, end: 6 } }],
    });
    expect(unknownType.held[0]?.candidates).toEqual(['Kinase']);
    const unknownDocument = report({
      terms: [{ key: 'kinase', type: 'Enzyme', span: { docId: 'd9', start: 0, end: 6 } }],
    });
    expect(unknownDocument.held[0]?.candidates).toEqual(['d9']);
    const duplicate = report({ terms: [KINASE, { ...KINASE }] });
    expect(duplicate.held[0]?.reason).toBe('duplicate-key');
    expect(duplicate.held[0]?.candidates).toEqual([termId('kinase')]);
  });

  it('reaches every reason in the enum across the fixtures above plus a duplicate', () => {
    const reasons = new Set(
      [
        ...cases.map((one) => report({ terms: [one.claim] }).held[0]?.reason),
        report({ terms: [KINASE, { ...KINASE }] }).held[0]?.reason,
      ].filter((one): one is LearnReason => one !== undefined),
    );
    expect([...reasons].sort()).toEqual([...LEARN_REASONS].sort());
    for (const reason of LEARN_REASONS) {
      expect(LEARN_REASON_MEANING[reason].length).toBeGreaterThan(20);
    }
  });

  it('accounts for every claim: admitted plus held equals the input', () => {
    const mixed = report({
      terms: [
        KINASE,
        null,
        { key: 'BRCA3', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } },
      ],
    });
    expect(mixed.total).toBe(3);
    expect(mixed.terms.length + mixed.held.length).toBe(3);
  });
});

describe('the lexical arm proposes through the same door', () => {
  function proposal() {
    const extracted = extractCandidates(documents(), {
      stopwords: ['is', 'a'],
      minCount: 1,
      minCohesion: 0,
    });
    if (!extracted.ok) throw new Error(extracted.detail);
    const typed = assignTypes(
      space(),
      extracted.candidates.map((one) => ({ key: one.key })),
    );
    if (!typed.ok) throw new Error(typed.detail);
    return {
      extracted,
      typed: typed.report,
      proposal: cueProposal(extracted.candidates, typed.report),
    };
  }

  it('turns every cue-typed candidate into a claim carrying the span it was found at', () => {
    const { proposal: claims, typed } = proposal();
    const kinase = claims.terms.find((one) => (one as { key?: string }).key === 'kinase') as
      { key: string; type: string; span: unknown } | undefined;
    expect(kinase?.type).toBe('Enzyme');
    expect(kinase?.span).toEqual({ docId: 'd1', start: 0, end: 6 });
    expect(claims.terms).toHaveLength(typed.typed.length);
  });

  it('leaves out a candidate the cues could not type, because a claim needs a type', () => {
    const { proposal: claims, typed } = proposal();
    const typedKeys = new Set(typed.typed.map((one) => one.key));
    expect(claims.terms).toHaveLength(typedKeys.size);
    for (const claim of claims.terms) {
      expect(typedKeys.has((claim as { key: string }).key)).toBe(true);
    }
  });

  it('is admitted by the same gate, with nothing fabricated', () => {
    const { proposal: claims } = proposal();
    const admitted = report(claims);
    expect(admitted.total).toBe(claims.terms.length);
    expect(admitted.held).toHaveLength(0);
    expect(admitted.fabricated).toBe(0);
    expect(admitted.terms.map((one) => one.key)).toContain('kinase');
    // Every claim the arm made is a term the corpus contains, so nothing is held and nothing is
    // invented: the arm that could fabricate least is also the one that proves the door works.
    expect(admitted.terms.every((one) => one.type.length > 0)).toBe(true);
  });
});

describe('an edge into a term that did not enter', () => {
  it('is dropped, and reported rather than counted', () => {
    // The graph still states kinase → enzyme; the proposal admits only kinase.
    const admitted = report({ terms: [KINASE] });
    expect(admitted.subsumption).toHaveLength(0);
    expect(admitted.dropped).toHaveLength(2);
    expect(admitted.dropped[0]?.reason).toBe('endpoint-not-admitted');
    expect(admitted.dropped.map((one) => one.edge.to)).toEqual(['enzyme', 'inflammation']);
  });

  it('distinguishes a graph with no edges from a graph whose edges were dropped', () => {
    const noEdges = graph([{ key: 'kinase', type: 'Enzyme' }]);
    const admitted = report({ terms: [KINASE] }, context(noEdges));
    expect(admitted.subsumption).toHaveLength(0);
    expect(admitted.dropped).toHaveLength(0);
  });

  it('drops nothing when the graph is empty', () => {
    const admitted = report(
      { terms: [KINASE] },
      {
        documents: documents(),
        typeSpace: space(),
        graph: { nodes: ['kinase'], subsumption: [], relations: [], held: [] },
      },
    );
    expect(admitted.dropped).toHaveLength(0);
  });
});

describe('a context with declared rules re-reads edges for the admitted set', () => {
  it('gives a term the lexical graph never typed its corpus edge, with nothing dropped', () => {
    // The initial graph knows only `kinase`, so it cannot contain kinase -> enzyme. The proposal
    // admits both terms; with the rules present admission runs the same edge search over the
    // admitted set and recovers the sentence's edge.
    const sparse = context(graph([{ key: 'kinase', type: 'Enzyme' }]));
    const reading = admitLearning(
      { terms: [KINASE, ENZYME] },
      {
        documents: sparse.documents,
        typeSpace: sparse.typeSpace,
        graph: sparse.graph,
        rules: RULES,
      },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.report.subsumption.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'kinase->enzyme',
    ]);
    expect(reading.report.relations).toHaveLength(0);
    expect(reading.report.dropped).toHaveLength(0);
  });

  it('still withholds an edge whose second endpoint was held', () => {
    const reading = admitLearning(
      { terms: [KINASE] },
      { documents: documents(), typeSpace: space(), graph: graph(), rules: RULES },
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.report.subsumption).toHaveLength(0);
    expect(reading.report.relations).toHaveLength(0);
    expect(reading.report.held).toHaveLength(0);
  });
});

describe('a proposal that is not a proposal', () => {
  it('refuses a value that is not a record, and one without a terms list', () => {
    const notRecord = admitLearning('kinase', context());
    expect(notRecord.ok).toBe(false);
    if (!notRecord.ok) {
      expect(notRecord.reason).toBe('not-a-proposal');
      expect(notRecord.detail).toContain('a record');
    }
    const noTerms = admitLearning({ terms: 'kinase' }, context());
    expect(noTerms.ok).toBe(false);
    if (!noTerms.ok) expect(noTerms.detail).toContain('$.terms');
  });

  it('says what a proposal that is a list is, rather than printing it', () => {
    const list = admitLearning([], context());
    expect(list.ok).toBe(false);
    if (!list.ok) expect(list.detail).toContain('a list');
  });

  it('refuses an empty terms value, and admits an empty list as a run that found nothing', () => {
    const empty = admitLearning({}, context());
    expect(empty.ok).toBe(false);
    const nothing = report({ terms: [] });
    expect(nothing.terms).toHaveLength(0);
    expect(nothing.total).toBe(0);
    expect(nothing.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a proposal that carries relation claims', () => {
  const EXTRA_RULES: readonly EdgeRule[] = [
    ...RULES,
    { id: 'related', kind: 'relation', relation: 'related-to', cues: ['relates to'] },
  ];

  function relationContext(text: string, types: unknown[], rules: readonly EdgeRule[]) {
    const declared = declareDocuments([{ id: 'd1', text }]);
    if (!declared.ok) throw new Error(JSON.stringify(declared.problems));
    const typed = declareTypeSpace(types);
    if (!typed.ok) throw new Error(JSON.stringify(typed.problems));
    return {
      documents: declared.documents,
      typeSpace: typed.space,
      graph: { nodes: [], subsumption: [], relations: [], held: [] },
      rules,
    } satisfies LearningContext;
  }

  const RELATION_TEXT = 'aspirin may inflammation';
  const RELATION_TYPES = [
    { id: 'Drug', label: 'drug', cues: [{ kind: 'suffix', text: 'prin' }] },
    { id: 'Disease', label: 'disease', cues: [{ kind: 'suffix', text: 'ation' }] },
  ];
  const RELATION_TERMS = [
    { key: 'aspirin', type: 'Drug', span: { docId: 'd1', start: 0, end: 7 } },
    { key: 'inflammation', type: 'Disease', span: { docId: 'd1', start: 12, end: 24 } },
  ];

  it('grounds a proposed relation on the window between two admitted mentions', () => {
    // The passage never says "treats", so no cue rule fires; the proposal's relation enters only
    // because both endpoints were admitted with spans and the window between them re-reads.
    const reading = report(
      {
        terms: RELATION_TERMS,
        edges: [{ from: 'aspirin', relation: 'treats', to: 'inflammation' }],
      },
      relationContext(RELATION_TEXT, RELATION_TYPES, EXTRA_RULES),
    );
    expect(reading.held).toHaveLength(0);
    expect(reading.heldEdges).toHaveLength(0);
    expect(reading.relations).toHaveLength(1);
    expect(reading.relations[0]).toMatchObject({
      from: 'aspirin',
      to: 'inflammation',
      relation: 'treats',
      rule: 'treats',
      cue: 'may',
      docId: 'd1',
      span: { start: 0, end: 24 },
      count: 1,
      origin: 'proposal',
    });
  });

  it('admits a proposed subsumption edge the cues did not match, tagged as a proposal', () => {
    const text = 'kinase may enzyme';
    const reading = report(
      {
        terms: [
          { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } },
          { key: 'enzyme', type: 'Protein', span: { docId: 'd1', start: 11, end: 17 } },
        ],
        edges: [{ from: 'kinase', relation: 'rdfs:subClassOf', to: 'enzyme' }],
      },
      relationContext(text, TYPES, RULES),
    );
    expect(reading.heldEdges).toHaveLength(0);
    expect(reading.subsumption).toHaveLength(1);
    expect(reading.subsumption[0]).toMatchObject({
      from: 'kinase',
      to: 'enzyme',
      origin: 'proposal',
      cue: 'may',
      rule: 'kind-of',
    });
  });

  it('accepts a rule with no signature and reads a window whose mentions run right to left', () => {
    const reading = report(
      {
        terms: RELATION_TERMS,
        edges: [{ from: 'inflammation', relation: 'related-to', to: 'aspirin' }],
      },
      relationContext(RELATION_TEXT, RELATION_TYPES, EXTRA_RULES),
    );
    expect(reading.heldEdges).toHaveLength(0);
    expect(reading.relations.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'inflammation->aspirin',
    ]);
    expect(reading.relations[0]?.cue).toBe('may');
    expect(reading.relations[0]?.span).toEqual({ start: 0, end: 24 });
  });

  it('keeps a cue edge untagged and holds a proposal that repeats it', () => {
    const admitted = report(
      {
        terms: [KINASE, ENZYME],
        edges: [{ from: 'kinase', relation: 'rdfs:subClassOf', to: 'enzyme' }],
      },
      { documents: documents(), typeSpace: space(), graph: graph(), rules: RULES },
    );
    expect(admitted.subsumption).toHaveLength(1);
    expect(admitted.subsumption[0]?.origin).toBeUndefined();
    expect(admitted.heldEdges.map((one) => one.reason)).toEqual(['duplicate-edge']);
  });

  it('holds every relation refusal with its reason, in input order', () => {
    const admitted = report(
      {
        terms: [KINASE, ENZYME, ASPIRIN, INFLAMMATION],
        edges: [
          null,
          { from: 'kinase', relation: 'causes', to: 'enzyme' },
          { from: 'kinase', relation: 'rdfs:subClassOf', to: 'ghost' },
          { from: 'ghost', relation: 'rdfs:subClassOf', to: 'kinase' },
          { from: 'kinase', relation: 'rdfs:subClassOf', to: 'enzyme' },
          { from: 'kinase', relation: 'rdfs:subClassOf', to: 'aspirin' },
          { from: 'enzyme', relation: 'rdfs:subClassOf', to: 'kinase' },
          { from: 'enzyme', relation: 'treats', to: 'inflammation' },
          { from: 'aspirin', relation: 'treats', to: 'enzyme' },
        ],
      },
      { documents: documents(), typeSpace: space(), graph: graph(), rules: EXTRA_RULES },
    );
    expect(admitted.heldEdges.map((one) => one.reason)).toEqual([
      'not-an-edge',
      'undeclared-relation',
      'endpoint-not-admitted',
      'endpoint-not-admitted',
      'duplicate-edge',
      'second-parent',
      'would-create-cycle',
      'domain-violation',
      'range-violation',
    ]);
    for (const held of admitted.heldEdges) {
      expect(held.detail).toContain(held.reason === 'not-an-edge' ? 'from, relation and to' : '');
    }
    expect(admitted.heldEdges[1]?.detail).toContain('3 declared rules');
    expect(admitted.heldEdges[2]?.detail).toContain('ghost');
    expect(admitted.heldEdges[5]?.detail).toContain('already has parent enzyme');
  });

  it('holds claims that are malformed, or unevidenced across documents, adjacency or overlap', () => {
    const malformed = admitLearning(
      {
        terms: [],
        edges: [
          { from: 1, relation: 'x', to: 'y' },
          { from: 'a', relation: '  ', to: 'b' },
          { from: ' ', relation: 'x', to: 'b' },
        ],
      },
      context(),
    );
    expect(malformed.ok).toBe(true);
    if (malformed.ok) {
      expect(malformed.report.heldEdges.map((one) => one.reason)).toEqual([
        'not-an-edge',
        'not-an-edge',
        'not-an-edge',
      ]);
    }

    const twoDocs = declareDocuments([
      { id: 'm1', text: 'kinase alpha' },
      { id: 'm2', text: 'enzyme beta' },
    ]);
    if (!twoDocs.ok) throw new Error(JSON.stringify(twoDocs.problems));
    const cross = report(
      {
        terms: [
          { key: 'kinase', type: 'Enzyme', span: { docId: 'm1', start: 0, end: 6 } },
          { key: 'enzyme', type: 'Protein', span: { docId: 'm2', start: 0, end: 6 } },
        ],
        edges: [{ from: 'kinase', relation: 'rdfs:subClassOf', to: 'enzyme' }],
      },
      { documents: twoDocs.documents, typeSpace: space(), graph: graph(), rules: RULES },
    );
    expect(cross.heldEdges.map((one) => one.reason)).toEqual(['unevidenced']);
    expect(cross.heldEdges[0]?.detail).toContain('different documents');

    const adjacent = relationContext('kinaseenzyme', TYPES, RULES);
    const blank = report(
      {
        terms: [
          { key: 'kinase', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 6 } },
          { key: 'enzyme', type: 'Protein', span: { docId: 'd1', start: 6, end: 12 } },
        ],
        edges: [{ from: 'kinase', relation: 'rdfs:subClassOf', to: 'enzyme' }],
      },
      adjacent,
    );
    expect(blank.heldEdges.map((one) => one.reason)).toEqual(['unevidenced']);

    const overlapping = relationContext('alpha beta', TYPES, RULES);
    const nested = report(
      {
        terms: [
          { key: 'alpha beta', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 10 } },
          { key: 'alpha', type: 'Enzyme', span: { docId: 'd1', start: 0, end: 5 } },
        ],
        edges: [{ from: 'alpha beta', relation: 'rdfs:subClassOf', to: 'alpha' }],
      },
      overlapping,
    );
    expect(nested.heldEdges.map((one) => one.reason)).toEqual(['unevidenced']);
  });

  it('holds every proposed relation when the context declares no rules', () => {
    const admitted = report({
      terms: [KINASE, ENZYME],
      edges: [{ from: 'kinase', relation: 'rdfs:subClassOf', to: 'enzyme' }],
    });
    expect(admitted.heldEdges.map((one) => one.reason)).toEqual(['undeclared-relation']);
    expect(admitted.subsumption.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'kinase->enzyme',
    ]);
  });

  it('refuses an edges value that is not a list', () => {
    const refused = admitLearning({ terms: [], edges: {} }, context());
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.detail).toContain('$.edges');
      expect(refused.detail).toContain('a list');
    }
  });

  it('sorts accepted proposal edges with the cue edges deterministically', () => {
    const text = 'aspirin may enzyme may inflammation';
    const terms = [
      { key: 'aspirin', type: 'Drug', span: { docId: 'd1', start: 0, end: 7 } },
      { key: 'enzyme', type: 'Protein', span: { docId: 'd1', start: 12, end: 18 } },
      { key: 'inflammation', type: 'Disease', span: { docId: 'd1', start: 23, end: 35 } },
    ];
    const admitted = report(
      {
        terms,
        edges: [
          { from: 'enzyme', relation: 'related-to', to: 'inflammation' },
          { from: 'aspirin', relation: 'related-to', to: 'inflammation' },
          { from: 'aspirin', relation: 'related-to', to: 'enzyme' },
        ],
      },
      relationContext(text, TYPES, EXTRA_RULES),
    );
    expect(admitted.heldEdges).toHaveLength(0);
    expect(admitted.relations.map((edge) => `${edge.from}->${edge.to}`)).toEqual([
      'aspirin->enzyme',
      'aspirin->inflammation',
      'enzyme->inflammation',
    ]);
  });
});
