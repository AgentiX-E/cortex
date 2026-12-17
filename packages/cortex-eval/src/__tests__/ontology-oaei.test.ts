/**
 * The OAEI Conference scorer: micro arithmetic, the variant filter, and the two logical criteria.
 *
 * The fixture documents are hand-built so every expected count is worked through by hand; the
 * end-to-end converter is exercised by the dispatch workflow instead of a committed data fixture.
 */

import { describe, expect, it } from 'vitest';

import {
  extendAlignmentZone,
  proposeAlignments,
  proposePropertyAlignments,
  type AlignmentZone,
  type OntologyDocument,
} from '@agentix-e/cortex-core/ontology';

import {
  filterReference,
  scoreOaeiCase,
  scoreOaeiDataset,
  scorePrediction,
  scoreSubmission,
  scoreSubmittedAlignment,
  selectSubmittedPairs,
  type OaeiCaseInput,
  type OaeiDataset,
  type OaeiEntityKinds,
} from '../ontology-oaei.js';

const S = 'http://s.example/onto#';
const T = 'http://t.example/onto#';

function kinds(classes: readonly string[], properties: readonly string[] = []): OaeiEntityKinds {
  return { classes: new Set(classes), properties: new Set(properties) };
}

const sourceDoc: OntologyDocument = {
  id: 'http://s.example/onto',
  classes: [
    { id: `${S}Person`, label: 'Person' },
    { id: `${S}Paper`, label: 'Paper' },
    { id: `${S}Lone` },
  ],
  properties: [],
};

const targetDoc: OntologyDocument = {
  id: 'http://t.example/onto',
  classes: [
    { id: `${T}Person`, label: 'Person' },
    { id: `${T}Paper`, label: 'Paper' },
    { id: `${T}Wide`, label: 'Wide', subClassOf: [`${S}Lone`] },
    { id: `${T}Extra`, label: 'Extra' },
  ],
  properties: [],
};

function caseOf(overrides: Partial<OaeiCaseInput> = {}): OaeiCaseInput {
  return {
    id: 's-t',
    source: sourceDoc,
    target: targetDoc,
    sourceEntities: kinds(
      sourceDoc.classes.map((entry) => entry.id),
      [`${S}rel`],
    ),
    targetEntities: kinds(
      targetDoc.classes.map((entry) => entry.id),
      [`${T}rel`],
    ),
    disjointness: [],
    reference: [
      [`${S}Person`, `${T}Person`],
      [`${S}Paper`, `${T}Paper`],
    ],
    ...overrides,
  };
}

describe('the reference filter', () => {
  const source = kinds([`${S}Person`, `${S}Paper`], [`${S}rel`]);
  const target = kinds([`${T}Person`, `${T}Paper`], [`${T}rel`]);
  const owlThing = 'http://www.w3.org/2002/07/owl#Thing';

  it('keeps only class pairs for M1, property pairs for M2 and both for M3', () => {
    const reference: readonly (readonly [string, string])[] = [
      [`${S}Person`, `${T}Person`],
      [`${S}rel`, `${T}rel`],
      [`${S}instance`, `${T}Person`],
      [`${S}Person`, owlThing],
      [`${S}Person`, `${T}Person`],
    ];
    expect(filterReference(reference, 'M1', source, target)).toEqual([
      { source: `${S}Person`, target: `${T}Person` },
    ]);
    expect(filterReference(reference, 'M2', source, target)).toEqual([
      { source: `${S}rel`, target: `${T}rel` },
    ]);
    expect(filterReference(reference, 'M3', source, target)).toEqual([
      { source: `${S}Person`, target: `${T}Person` },
      { source: `${S}rel`, target: `${T}rel` },
    ]);
  });

  it('applies the filter to both endpoints and sorts by source then target', () => {
    const reference: readonly (readonly [string, string])[] = [
      [`${S}Paper`, `${T}Paper`],
      [`${S}Person`, `${T}Paper`],
      [`${S}Person`, `${T}Person`],
      [`${S}Person`, `${T}Ghost`],
    ];
    expect(filterReference(reference, 'M3', source, target)).toEqual([
      { source: `${S}Paper`, target: `${T}Paper` },
      { source: `${S}Person`, target: `${T}Paper` },
      { source: `${S}Person`, target: `${T}Person` },
    ]);
  });
});

describe('the correspondence score', () => {
  const a = { source: `${S}A`, target: `${T}A` };
  const b = { source: `${S}B`, target: `${T}B` };
  const c = { source: `${S}C`, target: `${T}C` };

  it('computes precision, recall and the three beta measures from counts', () => {
    const score = scorePrediction([a, b, c], [a, b]);
    expect(score).toMatchObject({ tp: 2, fp: 1, fn: 0, predicted: 3, reference: 2 });
    expect(score.precision).toBeCloseTo(2 / 3, 12);
    expect(score.recall).toBe(1);
    expect(score.f1).toBeCloseTo(0.8, 12);
    expect(score.f2).toBeCloseTo(10 / 11, 12);
    expect(score.f05).toBeCloseTo(5 / 7, 12);
  });

  it('reports zeros rather than NaN when both sides or one side is empty', () => {
    expect(scorePrediction([], [])).toMatchObject({
      tp: 0,
      fp: 0,
      fn: 0,
      precision: 0,
      recall: 0,
      f1: 0,
      f2: 0,
      f05: 0,
    });
    expect(scorePrediction([a], [])).toMatchObject({ tp: 0, fp: 1, fn: 0, precision: 0 });
    expect(scorePrediction([], [a])).toMatchObject({ tp: 0, fp: 0, fn: 1, recall: 0 });
  });

  it('deduplicates both sides before counting', () => {
    expect(scorePrediction([a, a], [a, a])).toMatchObject({ tp: 1, fp: 0, fn: 0 });
  });
});

describe('scoring one pair', () => {
  it('scores a perfect lexical match and reports a conservative merge', () => {
    const result = scoreOaeiCase(caseOf(), 'M1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result).toMatchObject({
      id: 's-t',
      variant: 'M1',
      source: sourceDoc.id,
      target: targetDoc.id,
      tp: 2,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      f1: 1,
    });
    expect(result.logical).toEqual({
      violations: 0,
      conservative: true,
      leakedCount: 0,
      added: result.logical.added,
    });
  });

  it('returns a named refusal when the two documents share an identifier', () => {
    const result = scoreOaeiCase(caseOf({ target: { ...targetDoc, id: sourceDoc.id } }), 'M1');
    expect(result).toEqual({ ok: false, id: 's-t', reason: 'same-document' });
  });

  it('counts a candidate that merges classes declared disjoint', () => {
    const result = scoreOaeiCase(
      caseOf({
        disjointness: [[`${S}Person`, `${T}Person`]],
      }),
      'M1',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.logical.violations).toBe(1);
  });

  it('scores a caller-supplied zone and refuses one naming other documents', () => {
    const base = proposeAlignments(sourceDoc, targetDoc);
    if (!base.ok) throw new Error('expected a lexical zone');
    const extended = extendAlignmentZone(sourceDoc, targetDoc, base.zone, [
      { source: `${S}Lone`, target: `${T}Wide` },
    ]);
    if (!extended.ok) throw new Error('expected the extension to be admitted');
    const result = scoreOaeiCase(
      caseOf({
        reference: [
          [`${S}Person`, `${T}Person`],
          [`${S}Paper`, `${T}Paper`],
          [`${S}Lone`, `${T}Wide`],
        ],
      }),
      'M1',
      extended.zone,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result).toMatchObject({ predicted: 3, tp: 3, fp: 0, fn: 0 });
    const mismatched = scoreOaeiCase(caseOf(), 'M1', {
      sourceId: sourceDoc.id,
      targetId: 'http://other.example/onto',
      candidates: [],
    });
    expect(mismatched).toEqual({ ok: false, id: 's-t', reason: 'zone-mismatch' });
  });

  it('reports a non-conservative merge when the target widens a source class', () => {
    const widening: OntologyDocument = {
      id: 'http://t2.example/onto',
      classes: [{ id: `${T}Wide`, label: 'Person', subClassOf: [`${S}Lone`] }],
      properties: [],
    };
    const result = scoreOaeiCase(
      caseOf({
        target: widening,
        targetEntities: kinds([`${T}Wide`]),
        reference: [[`${S}Person`, `${T}Wide`]],
      }),
      'M1',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.logical.conservative).toBe(false);
    expect(result.logical.leakedCount).toBeGreaterThan(0);
  });
});

describe('scoring a dataset', () => {
  const ontology = (
    document: OntologyDocument,
    classes: readonly string[],
    properties: readonly string[] = [],
    disjointness: readonly (readonly [string, string])[] = [],
  ) => ({ document, classes, properties, disjointness });

  const dataset: OaeiDataset = {
    ontologies: {
      source: ontology(
        sourceDoc,
        sourceDoc.classes.map((entry) => entry.id),
        [`${S}rel`],
      ),
      target: ontology(
        targetDoc,
        targetDoc.classes.map((entry) => entry.id),
        [`${T}rel`],
      ),
      wide: ontology(
        {
          id: 'http://t2.example/onto',
          classes: [{ id: `${T}Wide`, label: 'Person', subClassOf: [`${S}Lone`] }],
          properties: [],
        },
        [`${T}Wide`],
      ),
    },
    cases: [
      {
        id: 'source-target',
        source: 'source',
        target: 'target',
        reference: [
          [`${S}Person`, `${T}Person`],
          [`${S}Paper`, `${T}Paper`],
          [`${S}Paper`, `${T}Extra`],
        ],
      },
      {
        id: 'source-wide',
        source: 'source',
        target: 'wide',
        reference: [[`${S}Person`, `${T}Wide`]],
      },
      {
        id: 'self-self',
        source: 'source',
        target: 'source',
        reference: [],
      },
    ],
  };

  // The full suite runs one isolate worker per test file; on a loaded runner this scoring test can
  // wait past the 5 s default before its first assertion, so give it a bounded 30 s ceiling.
  it('aggregates micro counts, lists refusals and keeps cases and scored separate', () => {
    const report = scoreOaeiDataset(dataset, 'M1');
    expect(report.referenceVariant).toBe('M1');
    expect(report.cases).toHaveLength(3);
    expect(report.refused).toEqual([{ id: 'self-self', reason: 'same-document' }]);
    expect(report.totals).toMatchObject({
      cases: 3,
      scored: 2,
      refused: 1,
      consistencyViolations: 0,
      nonConservativeCases: 1,
    });
    expect(report.micro).toMatchObject({ tp: 3, fp: 0, fn: 1, precision: 1, recall: 3 / 4 });
  }, 30000);

  it('reads a caller-supplied zone map instead of recomputing the lexical proposal', () => {
    const sourceOntology = dataset.ontologies['source'];
    const targetOntology = dataset.ontologies['target'];
    if (sourceOntology === undefined || targetOntology === undefined) {
      throw new Error('expected the fixture to declare both source and target ontologies');
    }
    const from = sourceOntology.document;
    const to = targetOntology.document;
    const base = proposeAlignments(from, to);
    if (!base.ok) throw new Error('expected a lexical zone');
    const extended = extendAlignmentZone(from, to, base.zone, [
      { source: `${S}Lone`, target: `${T}Extra` },
    ]);
    if (!extended.ok) throw new Error('expected the extension to be admitted');
    const report = scoreOaeiDataset(dataset, 'M1', new Map([['source-target', extended.zone]]));
    expect(report.micro).toMatchObject({ tp: 3, fp: 1, fn: 1 });
    expect(report.cases[2]).toMatchObject({ ok: true, predicted: 1, tp: 1 });
  });

  it('refuses a case that names an ontology missing from the dataset', () => {
    const broken: OaeiDataset = {
      ontologies: dataset.ontologies,
      cases: [{ id: 'missing', source: 'source', target: 'nope', reference: [] }],
    };
    expect(() => scoreOaeiDataset(broken, 'M1')).toThrow(
      'OAEI case missing names an ontology missing from the dataset: source / nope',
    );
  });
});

describe('variant selection on the prediction side', () => {
  const withProperties: OntologyDocument = {
    id: 'http://with-properties.example/onto',
    classes: [{ id: `${S}Person`, label: 'Person' }],
    properties: [
      {
        id: `${S}knows`,
        kind: 'object',
        domain: `${S}Person`,
        range: `${S}Person`,
        label: 'knows',
      },
    ],
  };
  const targetWithProperties: OntologyDocument = {
    id: 'http://target-properties.example/onto',
    classes: [{ id: `${T}Person`, label: 'Person' }],
    properties: [
      {
        id: `${T}knows`,
        kind: 'object',
        domain: `${T}Person`,
        range: `${T}Person`,
        label: 'knows',
      },
    ],
  };
  const combined = (): AlignmentZone => {
    const classes = proposeAlignments(withProperties, targetWithProperties);
    if (!classes.ok) throw new Error('expected a class zone');
    const properties = proposePropertyAlignments(
      withProperties,
      targetWithProperties,
      classes.zone,
    );
    if (!properties.ok) throw new Error('expected a property zone');
    return {
      sourceId: withProperties.id,
      targetId: targetWithProperties.id,
      candidates: [...classes.zone.candidates, ...properties.zone.candidates],
    };
  };
  const caseWithProperties = (): OaeiCaseInput =>
    caseOf({
      source: withProperties,
      target: targetWithProperties,
      sourceEntities: kinds([`${S}Person`], [`${S}knows`]),
      targetEntities: kinds([`${T}Person`], [`${T}knows`]),
      reference: [
        [`${S}Person`, `${T}Person`],
        [`${S}knows`, `${T}knows`],
      ],
    });

  it('scores only the variant alphabet from a combined zone', () => {
    const input = caseWithProperties();
    const zone = combined();
    expect(scoreOaeiCase(input, 'M1', zone)).toMatchObject({
      ok: true,
      predicted: 1,
      reference: 1,
      tp: 1,
      fp: 0,
      fn: 0,
    });
    expect(scoreOaeiCase(input, 'M2', zone)).toMatchObject({
      ok: true,
      predicted: 1,
      reference: 1,
      tp: 1,
      fp: 0,
      fn: 0,
    });
    expect(scoreOaeiCase(input, 'M3', zone)).toMatchObject({
      ok: true,
      predicted: 2,
      reference: 2,
      tp: 2,
      fp: 0,
      fn: 0,
    });
  });

  it('treats a class-only lexical proposal as zero predictions on M2', () => {
    const input = caseWithProperties();
    expect(scoreOaeiCase(input, 'M2')).toMatchObject({
      ok: true,
      predicted: 0,
      reference: 1,
      tp: 0,
      fp: 0,
      fn: 1,
      f1: 0,
    });
    expect(scoreOaeiCase(input, 'M3')).toMatchObject({
      ok: true,
      predicted: 1,
      reference: 2,
      tp: 1,
      fp: 0,
      fn: 1,
    });
  });
});

describe('scoring submitted alignments', () => {
  const source = kinds([`${S}Person`, `${S}Paper`], [`${S}rel`]);
  const target = kinds([`${T}Person`, `${T}Paper`, `${T}Extra`], [`${T}rel`]);
  const owlThing = 'http://www.w3.org/2002/07/owl#Thing';
  const ontology = (
    document: OntologyDocument,
    classes: readonly string[],
    properties: readonly string[] = [],
  ) => ({ document, classes, properties, disjointness: [] });
  const dataset: OaeiDataset = {
    ontologies: {
      source: ontology(
        sourceDoc,
        sourceDoc.classes.map((entry) => entry.id),
        [`${S}rel`],
      ),
      target: ontology(
        targetDoc,
        targetDoc.classes.map((entry) => entry.id),
        [`${T}rel`],
      ),
    },
    cases: [
      {
        id: 'z-source-target',
        source: 'source',
        target: 'target',
        reference: [
          [`${S}Person`, `${T}Person`],
          [`${S}Paper`, `${T}Paper`],
          [`${S}rel`, `${T}rel`],
        ],
      },
      {
        id: 'a-source-target',
        source: 'source',
        target: 'target',
        reference: [[`${S}Person`, `${T}Person`]],
      },
    ],
  };

  it('filters a submission by variant, declared entities and owl:Thing, then deduplicates', () => {
    const pairs: readonly (readonly [string, string])[] = [
      [`${S}Paper`, `${T}Paper`],
      [`${S}Person`, `${T}Person`],
      [`${S}Person`, `${T}Person`],
      [`${S}rel`, `${T}rel`],
      [`${S}rel`, `${T}Person`],
      [`${S}Ghost`, `${T}Person`],
      [`${S}Person`, owlThing],
    ];
    expect(selectSubmittedPairs(pairs, 'M1', source, target)).toEqual([
      { source: `${S}Paper`, target: `${T}Paper` },
      { source: `${S}Person`, target: `${T}Person` },
    ]);
    expect(selectSubmittedPairs(pairs, 'M2', source, target)).toEqual([
      { source: `${S}rel`, target: `${T}rel` },
    ]);
    expect(selectSubmittedPairs(pairs, 'M3', source, target)).toEqual([
      { source: `${S}Paper`, target: `${T}Paper` },
      { source: `${S}Person`, target: `${T}Person` },
      { source: `${S}rel`, target: `${T}rel` },
    ]);
  });

  it('scores one submitted list after both prediction and reference filters', () => {
    const reference: readonly (readonly [string, string])[] = [
      [`${S}Person`, `${T}Person`],
      [`${S}Paper`, `${T}Paper`],
      [`${S}rel`, `${T}rel`],
    ];
    const pairs: readonly (readonly [string, string])[] = [
      [`${S}Person`, `${T}Person`],
      [`${S}Paper`, `${T}Paper`],
      [`${S}Paper`, `${T}Extra`],
      [`${S}rel`, `${T}rel`],
    ];
    expect(scoreSubmittedAlignment(pairs, reference, 'M1', source, target)).toMatchObject({
      predicted: 3,
      reference: 2,
      tp: 2,
      fp: 1,
      fn: 0,
    });
    expect(scoreSubmittedAlignment(pairs, reference, 'M2', source, target)).toMatchObject({
      predicted: 1,
      reference: 1,
      tp: 1,
      fp: 0,
      fn: 0,
    });
    expect(scoreSubmittedAlignment(pairs, reference, 'M3', source, target)).toMatchObject({
      predicted: 4,
      reference: 3,
      tp: 3,
      fp: 1,
      fn: 0,
    });
  });

  it('aggregates a submission, refuses a missing case and ignores extra case keys', () => {
    const report = scoreSubmission(dataset, 'M3', 'ALIN', {
      'z-source-target': [
        [`${S}Person`, `${T}Person`],
        [`${S}Paper`, `${T}Paper`],
        [`${S}rel`, `${T}rel`],
      ],
      'not-a-case': [[`${S}Person`, `${T}Person`]],
    });
    expect(report.system).toBe('ALIN');
    expect(report.referenceVariant).toBe('M3');
    expect(report.cases.map((entry) => entry.id)).toEqual([
      'a-source-target',
      'z-source-target',
    ]);
    expect(report.refused).toEqual([{ id: 'a-source-target', reason: 'missing-submission' }]);
    expect(report.totals).toEqual({ cases: 2, scored: 1, refused: 1 });
    expect(report.micro).toMatchObject({ tp: 3, fp: 0, fn: 0, precision: 1, recall: 1 });
    expect(report.cases[0]).toMatchObject({ ok: false, reason: 'missing-submission' });
    expect(report.cases[1]).toMatchObject({
      ok: true,
      id: 'z-source-target',
      variant: 'M3',
      source: sourceDoc.id,
      target: targetDoc.id,
      tp: 3,
    });
  });
});
