/**
 * The SHACL report graph: the report the validator returns written back as RDF.
 *
 * The tests check the two properties a consumer depends on: every field of a report survives the
 * trip (conformance, results, focus nodes, paths, values, severities, source shapes, messages,
 * annotation properties and declared conformance disallows), and a composite path serialises to
 * the form `readPath` reads back to the same rendering. Every refusal path is named: a path string
 * the renderer could not have produced and a shape id that is not a term key are errors, not
 * guesses.
 */

import { describe, expect, it } from 'vitest';

import {
  indexQuads,
  iri,
  literal,
  parseNTriples,
  readPath,
  readShapesGraph,
  renderPath,
  reportQuads,
  serializeNTriples,
  termKey,
  validateShapes,
  type Quad,
  type Term,
  type ValidationReport,
  type ValidationResult,
} from '../index.js';

const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const EX = 'https://example.test/';

const SHAPES_TEXT = [
  `<${EX}PersonShape> <${RDF}type> <${SH}NodeShape> .`,
  `<${EX}PersonShape> <${SH}targetClass> <${EX}Person> .`,
  `<${EX}PersonShape> <${SH}property> <${EX}NameProp> .`,
  `<${EX}NameProp> <${SH}path> <${EX}name> .`,
  `<${EX}NameProp> <${SH}minCount> "1"^^<${XSD}integer> .`,
  `<${EX}NameProp> <${SH}message> "every person needs a name" .`,
].join('\n');

const DATA_TEXT = `<${EX}bob> <${RDF}type> <${EX}Person> .`;

function objectsOf(quads: readonly Quad[], predicate: string): Term[] {
  return quads
    .filter((quad) => quad.p.kind === 'iri' && quad.p.value === predicate)
    .map((q) => q.o);
}

type ResultOverrides = Omit<Partial<ValidationResult>, 'resultPath'> & {
  readonly resultPath?: string | undefined;
};

function resultOf(overrides: ResultOverrides = {}): ValidationResult {
  const { resultPath, ...rest } = overrides;
  const path = 'resultPath' in overrides ? resultPath : `${EX}name`;
  return {
    focusNode: iri(`${EX}alice`),
    ...(path === undefined ? {} : { resultPath: path }),
    sourceConstraintComponent: 'sh:MinCountConstraintComponent',
    sourceShape: `I<${EX}NameProp>`,
    severity: 'Violation',
    ...rest,
  };
}

function reportOf(
  results: readonly ValidationResult[],
  extra: Partial<ValidationReport> = {},
): ValidationReport {
  return { conforms: results.length === 0, results, focusCensus: {}, ...extra };
}

describe('reportQuads', () => {
  it('writes a conforming report with the conformance flag and no results', () => {
    const quads = reportQuads(reportOf([]));
    expect(objectsOf(quads, `${SH}conforms`)).toEqual([
      { kind: 'literal', value: 'true', datatype: `${XSD}boolean` },
    ]);
    expect(objectsOf(quads, `${SH}result`)).toEqual([]);
    expect(quads.filter((q) => q.p.kind === 'iri' && q.p.value === `${RDF}type`)).toHaveLength(1);
    expect(objectsOf(quads, `${RDF}type`)).toEqual([iri(`${SH}ValidationReport`)]);
  });

  it('round-trips a validator report through N-Triples without losing a field', () => {
    const report = validateShapes(
      parseNTriples(DATA_TEXT),
      readShapesGraph(parseNTriples(SHAPES_TEXT)),
    );
    expect(report.results).toHaveLength(1);
    const quads = reportQuads(report);
    expect(parseNTriples(serializeNTriples(quads))).toEqual(quads);
    expect(objectsOf(quads, `${SH}conforms`)).toEqual([
      { kind: 'literal', value: 'false', datatype: `${XSD}boolean` },
    ]);
    const result = objectsOf(quads, `${SH}result`)[0] as Term;
    const index = indexQuads(quads);
    const single = (predicate: string): Term | undefined =>
      index.objectsOf(result, iri(predicate))[0];
    expect(single(`${RDF}type`)).toEqual(iri(`${SH}ValidationResult`));
    expect(single(`${SH}focusNode`)).toEqual(iri(`${EX}bob`));
    expect(single(`${SH}resultPath`)).toEqual(iri(`${EX}name`));
    expect(single(`${SH}resultSeverity`)).toEqual(iri(`${SH}Violation`));
    expect(single(`${SH}sourceConstraintComponent`)).toEqual(
      iri(`${SH}MinCountConstraintComponent`),
    );
    expect(single(`${SH}sourceShape`)).toEqual(iri(`${EX}NameProp`));
    expect(single(`${SH}resultMessage`)).toEqual(
      literal('every person needs a name', `${XSD}string`),
    );
  });

  it('writes values, blank source shapes, custom severities and declared disallows', () => {
    const report = reportOf(
      [
        resultOf({
          value: literal('Al', `${XSD}string`),
          severity: `${EX}Critical`,
          sourceShape: 'B_:shape0',
          message: 'too short',
        }),
        resultOf({ resultPath: undefined, value: iri(`${EX}other`) }),
      ],
      { conformanceDisallows: ['Warning', `${EX}Critical`] },
    );
    const quads = reportQuads(report);
    expect(objectsOf(quads, `${SH}conformanceDisallows`)).toEqual([
      iri(`${SH}Warning`),
      iri(`${EX}Critical`),
    ]);
    expect(objectsOf(quads, `${SH}value`)).toEqual(
      expect.arrayContaining([literal('Al', `${XSD}string`), iri(`${EX}other`)]),
    );
    expect(objectsOf(quads, `${SH}value`)).toHaveLength(2);
    expect(objectsOf(quads, `${SH}resultSeverity`)).toEqual(
      expect.arrayContaining([iri(`${EX}Critical`), iri(`${SH}Violation`)]),
    );
    expect(objectsOf(quads, `${SH}resultSeverity`)).toHaveLength(2);
    expect(objectsOf(quads, `${SH}sourceShape`)).toContainEqual({
      kind: 'blank',
      label: 'shape0',
    });
    expect(objectsOf(quads, `${SH}resultPath`)).toHaveLength(1);
    expect(objectsOf(quads, `${SH}resultMessage`)).toEqual([literal('too short', `${XSD}string`)]);
  });

  it('serialises every path form to the shape readPath reads back to the same rendering', () => {
    const paths = [
      `${EX}name`,
      `(inverse ${EX}parent)`,
      `(sequence ${EX}a ${EX}b)`,
      `(alternative ${EX}a (inverse ${EX}b))`,
      `(zeroOrMore (sequence ${EX}a ${EX}b))`,
      `(oneOrMore ${EX}a)`,
      `(zeroOrOne (alternative ${EX}a ${EX}b))`,
    ];
    for (const path of paths) {
      const quads = reportQuads(reportOf([resultOf({ resultPath: path })]));
      const result = objectsOf(quads, `${SH}result`)[0] as Term;
      const pathTerm = indexQuads(quads).objectsOf(result, iri(`${SH}resultPath`))[0] as Term;
      const read = readPath(indexQuads(quads), pathTerm);
      if ('issue' in read) throw new Error(`path "${path}" did not read back`);
      expect(renderPath(read.path)).toBe(path);
    }
  });

  it('serialises the same report to the same graph on every call', () => {
    const report = reportOf([resultOf({ message: 'same' }), resultOf({ resultPath: undefined })]);
    expect(reportQuads(report)).toEqual(reportQuads(report));
  });

  it('refuses a resultPath the renderer could not have produced', () => {
    const bad = [
      '',
      `${EX}a ${EX}b`,
      '(unknown x)',
      '(inverse)',
      '(inverse x',
      '(inverse x y)',
      '(sequence)',
      '(sequence',
      ')',
      '(',
      '()',
    ];
    for (const path of bad) {
      expect(() => reportQuads(reportOf([resultOf({ resultPath: path })]))).toThrow(
        `reportQuads: resultPath "${path}" is not a rendered property path`,
      );
    }
  });

  it('refuses a sourceShape that is not a term key', () => {
    expect(() =>
      reportQuads(reportOf([resultOf({ sourceShape: 'http://example.test/not-a-key' })])),
    ).toThrow('reportQuads needs a shape term key, got "http://example.test/not-a-key"');
  });

  it('writes annotation properties onto the result node they annotate', () => {
    const quads = reportQuads(
      reportOf([
        resultOf({
          annotations: [
            { property: `${EX}time`, value: literal('2026-01-01') },
            { property: `${EX}note`, value: iri(`${EX}n1`) },
          ],
        }),
      ]),
    );
    const result = quads.find(
      (quad) =>
        quad.p.kind === 'iri' &&
        quad.p.value === `${RDF}type` &&
        quad.o.kind === 'iri' &&
        quad.o.value === `${SH}ValidationResult`,
    );
    expect(result).toBeDefined();
    if (result === undefined) return;
    expect(objectsOf(quads, `${EX}time`)).toEqual([literal('2026-01-01')]);
    expect(objectsOf(quads, `${EX}note`)).toEqual([iri(`${EX}n1`)]);
    const carried = quads.filter(
      (quad) => quad.p.kind === 'iri' && quad.p.value === `${EX}time` && quad.s.kind === 'blank',
    );
    expect(carried.map((quad) => termKey(quad.s))).toEqual([termKey(result.s)]);
  });

  it('keeps two results apart when annotations are the only difference', () => {
    const quads = reportQuads(
      reportOf([
        resultOf({ annotations: [{ property: `${EX}time`, value: literal('1') }] }),
        resultOf({ annotations: [{ property: `${EX}time`, value: literal('2') }] }),
      ]),
    );
    const annotated = quads.filter((quad) => quad.p.kind === 'iri' && quad.p.value === `${EX}time`);
    expect(annotated).toHaveLength(2);
    expect(new Set(annotated.map((quad) => termKey(quad.s))).size).toBe(2);
    expect(objectsOf(quads, `${EX}time`).map(termKey).sort()).toEqual(
      [literal('1'), literal('2')].map(termKey).sort(),
    );
  });

  it('writes no annotation triple when a result carries none', () => {
    const quads = reportQuads(reportOf([resultOf()]));
    expect(objectsOf(quads, `${EX}time`)).toEqual([]);
  });
});
