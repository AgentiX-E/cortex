/**
 * The scale instrument: deterministic generators, the conjunctive evaluator over `QuadIndex`, and
 * the least-squares arithmetic the R² gate reads. Timings belong to the runner tool, not here.
 */

import { describe, expect, it } from 'vitest';

import {
  codePointCompare,
  indexQuads,
  iri,
  literal,
  type Quad,
} from '@agentix-e/cortex-core/ontology';

import {
  LUBM_COURSES_PER_DEPARTMENT,
  LUBM_DEPARTMENTS_PER_UNIVERSITY,
  LUBM_PROFESSORS_PER_DEPARTMENT,
  LUBM_SHAPED_QUERIES,
  LUBM_STUDENTS_PER_DEPARTMENT,
  WATDIV_OFFERS_PER_BLOCK,
  WATDIV_PRODUCTS_PER_BLOCK,
  WATDIV_RETAILERS_PER_BLOCK,
  WATDIV_REVIEWS_PER_BLOCK,
  WATDIV_SHAPED_QUERIES,
  WATDIV_USERS_PER_BLOCK,
  answerQueries,
  answerQuery,
  answersEqual,
  generateLubmShaped,
  generateWatDivShaped,
  linearFit,
  queryPredicates,
  querySliceReading,
  type ConjunctiveQuery,
} from '../ontology-scale.js';

const EX = 'http://example.test/';
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';

function q(quads: Quad[]): Quad[] {
  return quads;
}

function triple(s: string, p: string, o: string): Quad {
  return { s: iri(`${EX}${s}`), p: iri(`${EX}${p}`), o: iri(`${EX}${o}`) };
}

describe('generateLubmShaped', () => {
  it('rejects non-positive or non-integer unit counts', () => {
    expect(() => generateLubmShaped(0)).toThrow(RangeError);
    expect(() => generateLubmShaped(-2)).toThrow(RangeError);
    expect(() => generateLubmShaped(1.5)).toThrow(RangeError);
  });

  it('is deterministic and linear in universities', () => {
    const one = generateLubmShaped(1);
    const again = generateLubmShaped(1);
    const two = generateLubmShaped(2);
    expect(one.family).toBe('lubm');
    expect(one.units).toBe(1);
    expect(one.quads.length).toBe(again.quads.length);
    expect(one.quads).toEqual(again.quads);
    expect(two.quads.length).toBe(one.quads.length * 2);
    expect(Object.isFrozen(one)).toBe(true);
    expect(Object.isFrozen(one.quads)).toBe(true);
  });

  it('emits the department, faculty, course and student structure', () => {
    const dataset = generateLubmShaped(1);
    const predicates = new Set(
      dataset.quads.map((quad) => (quad.p.kind === 'iri' ? quad.p.value : '')),
    );
    expect(predicates.has(RDF_TYPE)).toBe(true);
    for (const suffix of [
      'subOrganizationOf',
      'worksFor',
      'teacherOf',
      'takesCourse',
      'memberOf',
      'name',
      'emailAddress',
      'graduateDegreeFrom',
      'undergraduateDegreeFrom',
      'teachingAssistantOf',
    ]) {
      expect(predicates.has(`http://swat.cse.lehigh.edu/onto/univ-bench.owl#${suffix}`)).toBe(true);
    }
    // Every course is taught exactly once: professors * 2 === courses.
    expect(LUBM_PROFESSORS_PER_DEPARTMENT * 2).toBe(LUBM_COURSES_PER_DEPARTMENT);
    const taught = dataset.quads.filter(
      (quad) => quad.p.kind === 'iri' && quad.p.value.endsWith('#teacherOf'),
    );
    expect(taught.length).toBe(
      LUBM_DEPARTMENTS_PER_UNIVERSITY * LUBM_PROFESSORS_PER_DEPARTMENT * 2,
    );
    // Students split evenly between graduate and undergraduate, and every fourth student is a TA.
    const students = LUBM_DEPARTMENTS_PER_UNIVERSITY * LUBM_STUDENTS_PER_DEPARTMENT;
    const types = dataset.quads.filter(
      (quad) =>
        quad.p.kind === 'iri' &&
        quad.p.value.endsWith('#type') &&
        quad.o.kind === 'iri' &&
        (quad.o.value.endsWith('GraduateStudent') || quad.o.value.endsWith('UndergraduateStudent')),
    );
    expect(types.length).toBe(students);
    const tas = dataset.quads.filter(
      (quad) => quad.p.kind === 'iri' && quad.p.value.endsWith('#teachingAssistantOf'),
    );
    expect(tas.length).toBe(
      LUBM_DEPARTMENTS_PER_UNIVERSITY * Math.ceil(LUBM_STUDENTS_PER_DEPARTMENT / 4),
    );
  });

  it('answers all fourteen shaped queries non-trivially', () => {
    const index = indexQuads(generateLubmShaped(1).quads);
    expect(LUBM_SHAPED_QUERIES).toHaveLength(14);
    for (const answer of answerQueries(index, LUBM_SHAPED_QUERIES)) {
      expect(answer.rows).toBeGreaterThan(0);
      expect(answer.digest).toMatch(/^[0-9a-f]{64}$/);
    }
  }, 30000);
});

describe('generateWatDivShaped', () => {
  it('rejects non-positive or non-integer block counts', () => {
    expect(() => generateWatDivShaped(0)).toThrow(RangeError);
    expect(() => generateWatDivShaped(2.5)).toThrow(RangeError);
  });

  it('is deterministic and linear in blocks', () => {
    const one = generateWatDivShaped(1);
    const two = generateWatDivShaped(2);
    expect(one.family).toBe('watdiv');
    expect(two.quads.length).toBe(one.quads.length * 2);
    expect(generateWatDivShaped(1).quads).toEqual(one.quads);
  });

  it('emits every WatDiv entity class and answers all five shaped queries', () => {
    const dataset = generateWatDivShaped(1);
    const index = indexQuads(dataset.quads);
    const answer = answerQueries(index, WATDIV_SHAPED_QUERIES);
    expect(WATDIV_SHAPED_QUERIES).toHaveLength(5);
    for (const entry of answer) expect(entry.rows).toBeGreaterThan(0);
    // Sanity: per-block entity counts are what the constants say.
    const count = (local: string): number =>
      dataset.quads.filter((quad) => quad.p.kind === 'iri' && quad.p.value.endsWith(local)).length;
    expect(count('#friendOf')).toBe(WATDIV_USERS_PER_BLOCK);
    expect(count('#offerFor')).toBe(WATDIV_OFFERS_PER_BLOCK);
    expect(count('#reviewFor')).toBe(WATDIV_REVIEWS_PER_BLOCK);
    expect(count('#offerFor') + count('#seller')).toBeGreaterThanOrEqual(
      WATDIV_RETAILERS_PER_BLOCK,
    );
    expect(dataset.quads.length).toBeGreaterThan(
      WATDIV_PRODUCTS_PER_BLOCK + WATDIV_USERS_PER_BLOCK,
    );
  });
});

describe('answerQuery', () => {
  const quads = q([
    triple('a', 'p', 'b'),
    triple('a', 'p', 'c'),
    triple('b', 'p', 'c'),
    triple('c', 'q', 'a'),
    { s: iri(`${EX}a`), p: iri(`${EX}name`), o: literal('alpha') },
  ]);
  const index = indexQuads(quads);

  it('joins patterns over bound variables and projects sorted unique rows', () => {
    const query: ConjunctiveQuery = {
      name: 'chain',
      select: ['x', 'z'],
      patterns: [
        {
          subject: { kind: 'var', name: 'x' },
          predicate: { kind: 'constant', term: iri(`${EX}p`) },
          object: { kind: 'var', name: 'y' },
        },
        {
          subject: { kind: 'var', name: 'y' },
          predicate: { kind: 'constant', term: iri(`${EX}p`) },
          object: { kind: 'var', name: 'z' },
        },
      ],
    };
    const answer = answerQuery(index, query);
    expect(answer.name).toBe('chain');
    expect(answer.rows).toBe(1);
    // Same query answered twice is byte-identical.
    expect(answerQuery(index, query)).toEqual(answer);
  });

  it('filters repeated variables within one pattern consistently', () => {
    const query: ConjunctiveQuery = {
      name: 'self',
      select: ['x'],
      patterns: [
        {
          subject: { kind: 'var', name: 'x' },
          predicate: { kind: 'constant', term: iri(`${EX}p`) },
          object: { kind: 'var', name: 'x' },
        },
      ],
    };
    expect(answerQuery(index, query).rows).toBe(0);
    // A pattern where the repeated variable does match.
    const selfQuads = indexQuads([triple('a', 'p', 'a'), triple('b', 'p', 'a')]);
    expect(answerQuery(selfQuads, query).rows).toBe(1);
  });

  it('binds an object literal and allows a constant subject', () => {
    const query: ConjunctiveQuery = {
      name: 'name',
      select: ['n'],
      patterns: [
        {
          subject: { kind: 'constant', term: iri(`${EX}a`) },
          predicate: { kind: 'constant', term: iri(`${EX}name`) },
          object: { kind: 'var', name: 'n' },
        },
      ],
    };
    expect(answerQuery(index, query).rows).toBe(1);
  });

  it('rejects a variable predicate and an unbound selected variable', () => {
    const variablePredicate: ConjunctiveQuery = {
      name: 'bad-predicate',
      select: ['x'],
      patterns: [
        {
          subject: { kind: 'var', name: 'x' },
          predicate: { kind: 'var', name: 'p' },
          object: { kind: 'var', name: 'y' },
        },
      ],
    };
    expect(() => answerQuery(index, variablePredicate)).toThrow(/predicate must be a constant/);

    const unboundSelect: ConjunctiveQuery = {
      name: 'unbound',
      select: ['missing'],
      patterns: [
        {
          subject: { kind: 'var', name: 'x' },
          predicate: { kind: 'constant', term: iri(`${EX}p`) },
          object: { kind: 'var', name: 'y' },
        },
      ],
    };
    expect(() => answerQuery(index, unboundSelect)).toThrow(
      /selected variable \?missing is unbound/,
    );
  });

  it('evaluates an empty pattern list as one empty binding, and a query with no projection over it', () => {
    const empty: ConjunctiveQuery = { name: 'empty', select: [], patterns: [] };
    const answer = answerQuery(index, empty);
    expect(answer.rows).toBe(1);
    expect(answer.digest).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('queryPredicates and answersEqual', () => {
  it('collects IRI predicate constants only', () => {
    const queries: ConjunctiveQuery[] = [
      {
        name: 'mix',
        select: ['x'],
        patterns: [
          {
            subject: { kind: 'var', name: 'x' },
            predicate: { kind: 'constant', term: iri(`${EX}p`) },
            object: { kind: 'var', name: 'y' },
          },
          {
            subject: { kind: 'var', name: 'x' },
            predicate: { kind: 'constant', term: literal('p') },
            object: { kind: 'var', name: 'y' },
          },
          {
            subject: { kind: 'var', name: 'x' },
            predicate: { kind: 'var', name: 'v' },
            object: { kind: 'var', name: 'y' },
          },
        ],
      },
    ];
    const predicates = queryPredicates(queries);
    expect([...predicates]).toEqual([`${EX}p`]);
  });

  it('compares answer lists by length, name, rows and digest', () => {
    const a = answerQueries(indexQuads(generateWatDivShaped(1).quads), WATDIV_SHAPED_QUERIES);
    const b = [...a];
    expect(answersEqual(a, b)).toBe(true);
    expect(answersEqual(a, a.slice(0, -1))).toBe(false);
    const altered = a.map((answer, at) =>
      at === 0 ? { ...answer, rows: answer.rows + 1 } : answer,
    );
    expect(answersEqual(a, altered)).toBe(false);
    const renamed = a.map((answer, at) => (at === 0 ? { ...answer, name: 'other' } : answer));
    expect(answersEqual(a, renamed)).toBe(false);
  });
});

describe('querySliceReading', () => {
  it('answers identically over the full graph, the query-relevant slice and the reassembly', () => {
    for (const [dataset, queries] of [
      [generateLubmShaped(1), LUBM_SHAPED_QUERIES],
      [generateWatDivShaped(1), WATDIV_SHAPED_QUERIES],
    ] as const) {
      const reading = querySliceReading(dataset, queries);
      expect(answersEqual(reading.full, reading.relevantOnly)).toBe(true);
      expect(answersEqual(reading.full, reading.reassembled)).toBe(true);
    }
  }, 30000);
});

describe('linearFit', () => {
  it('recovers a perfect line and an exact R² of 1', () => {
    const fit = linearFit([
      { x: 1, y: 3 },
      { x: 2, y: 5 },
      { x: 3, y: 7 },
    ]);
    expect(fit.slope).toBeCloseTo(2, 12);
    expect(fit.intercept).toBeCloseTo(1, 12);
    expect(fit.r2).toBeCloseTo(1, 12);
    expect(Object.isFrozen(fit)).toBe(true);
  });

  it('reports R² below one for noisy points', () => {
    const fit = linearFit([
      { x: 1, y: 1 },
      { x: 2, y: 3 },
      { x: 3, y: 2 },
    ]);
    expect(fit.r2).toBeGreaterThan(0);
    expect(fit.r2).toBeLessThan(1);
  });

  it('treats a flat output as a perfect fit', () => {
    const fit = linearFit([
      { x: 1, y: 4 },
      { x: 3, y: 4 },
    ]);
    expect(fit.slope).toBe(0);
    expect(fit.intercept).toBe(4);
    expect(fit.r2).toBe(1);
  });

  it('rejects too few points or a single distinct x', () => {
    expect(() => linearFit([])).toThrow(RangeError);
    expect(() => linearFit([{ x: 1, y: 2 }])).toThrow(RangeError);
    expect(() =>
      linearFit([
        { x: 2, y: 1 },
        { x: 2, y: 3 },
      ]),
    ).toThrow(RangeError);
  });
});

describe('deterministic row ordering', () => {
  it('sorts projected rows by code point rather than insertion order', () => {
    const rows = ['b', 'a', 'B'].sort(codePointCompare);
    expect(rows).toEqual(['B', 'a', 'b']);
  });
});
