/**
 * The report port: one shared row key, two accounts stated rather than equated.
 *
 * The projection is checked against the kernel's own normalised comparison rows, so "shared key
 * space" is an assertion over real validator output rather than a claim in a comment. `focusCount`
 * is the number of checks executed and `scannedCount` is the number of shapes that ran; neither is
 * the host's symbol count, and `accountsNotEquated` is the literal that says so. The lift direction
 * resolves shape keys against a real `ShapesGraph` and names keys the graph does not declare.
 */

import { describe, expect, it } from 'vitest';

import {
  liftReport,
  normalizeReportForFullCompliance,
  parseNTriples,
  projectReport,
  readShapesGraph,
  shapeKeyForRow,
  termKey,
  validateShapes,
  violationRowKey,
  type HostReport,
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
  `<${EX}ShortShape> <${RDF}type> <${SH}NodeShape> .`,
  `<${EX}ShortShape> <${SH}targetNode> <${EX}alice> .`,
  `<${EX}ShortShape> <${SH}property> <${EX}ShortProp> .`,
  `<${EX}ShortProp> <${SH}path> <${EX}name> .`,
  `<${EX}ShortProp> <${SH}minLength> "5"^^<${XSD}integer> .`,
].join('\n');

const DATA_TEXT = [
  `<${EX}bob> <${RDF}type> <${EX}Person> .`,
  `<${EX}alice> <${EX}name> "Al" .`,
].join('\n');

const shapesGraph = readShapesGraph(parseNTriples(SHAPES_TEXT));
const report = validateShapes(parseNTriples(DATA_TEXT), shapesGraph);

describe('projectReport', () => {
  it('projects the same row key space the W3C comparison uses', () => {
    const projected = projectReport(report);
    expect(report.results).toHaveLength(2);
    expect(projected.violations).toHaveLength(2);
    expect(projected.violations.map(violationRowKey)).toEqual(
      normalizeReportForFullCompliance(report).rows,
    );
    expect(projected.conforms).toBe(false);
    expect(projected.accountsNotEquated).toBe(true);
  });

  it('keeps every result field, including path, value and message', () => {
    const projected = projectReport(report);
    const named = projected.violations.find((v) => v.shape === shapeKeyForRow(`I<${EX}NameProp>`));
    expect(named).toBeDefined();
    if (named === undefined) return;
    expect(named.focusNode).toBe(termKey({ kind: 'iri', value: `${EX}bob` }));
    expect(named.component).toBe('sh:MinCountConstraintComponent');
    expect(named.path).toBe(`${EX}name`);
    expect(named.severity).toBe('Violation');
    expect(named.value).toBe('');
    expect(named.message).toBe('every person needs a name');
  });

  it('states focusCount and scannedCount from the census, and freezes the projection', () => {
    const projected = projectReport(report);
    expect(Object.keys(report.focusCensus).sort()).toEqual(
      [`I<${EX}PersonShape>`, `I<${EX}ShortShape>`].sort(),
    );
    expect(projected.focusCount).toBe(2);
    expect(projected.scannedCount).toBe(2);
    expect(Object.isFrozen(projected)).toBe(true);
    expect(Object.isFrozen(projected.violations)).toBe(true);
    expect(Object.isFrozen(projected.violations[0])).toBe(true);
  });

  it('projects a conforming report with empty violations but the same census', () => {
    const conforming = validateShapes(
      parseNTriples(
        `<${EX}bob> <${RDF}type> <${EX}Person> .\n<${EX}bob> <${EX}name> "Robert" .\n<${EX}alice> <${EX}name> "Alicia" .`,
      ),
      shapesGraph,
    );
    expect(conforming.conforms).toBe(true);
    const projected = projectReport(conforming);
    expect(projected.conforms).toBe(true);
    expect(projected.violations).toEqual([]);
    expect(projected.focusCount).toBe(2);
    expect(projected.scannedCount).toBe(2);
  });

  it('maps a hand-built node-shape result with no path or value, and an empty report', () => {
    const nodeResult = {
      conforms: false,
      results: [
        {
          focusNode: { kind: 'iri' as const, value: `${EX}carol` },
          sourceConstraintComponent: 'sh:NodeKindConstraintComponent' as const,
          sourceShape: 'I<https://example.test/CarolShape>',
          severity: 'Violation',
        },
      ],
      focusCensus: {},
    };
    const projected = projectReport(nodeResult);
    expect(projected.violations).toEqual([
      {
        focusNode: `I<${EX}carol>`,
        path: '',
        component: 'sh:NodeKindConstraintComponent',
        shape: 'I<https://example.test/CarolShape>',
        severity: 'Violation',
        value: '',
        message: '',
      },
    ]);
    expect(projected.focusCount).toBe(0);
    expect(projected.scannedCount).toBe(0);

    const empty = projectReport({ conforms: true, results: [], focusCensus: {} });
    expect(empty.violations).toEqual([]);
    expect(empty.focusCount).toBe(0);
    expect(empty.scannedCount).toBe(0);
  });

  it('orders violations by row key so a shuffled result list projects identically', () => {
    const projected = projectReport(report);
    const shuffled = projectReport({ ...report, results: [...report.results].reverse() });
    expect(shuffled).toEqual(projected);
  });
});

describe('liftReport', () => {
  it('recovers focus and shape keys declared by the shapes graph', () => {
    const lifted = liftReport(projectReport(report), shapesGraph);
    expect(lifted.conforms).toBe(false);
    expect(lifted.resultCount).toBe(2);
    expect(lifted.focusKeys).toEqual([`I<${EX}alice>`, `I<${EX}bob>`]);
    expect(lifted.shapeKeys).toEqual([`I<${EX}NameProp>`, `I<${EX}ShortProp>`].sort());
    expect(lifted.unknownShapes).toEqual([]);
    expect(Object.isFrozen(lifted)).toBe(true);
    expect(Object.isFrozen(lifted.focusKeys)).toBe(true);
  });

  it('names shapes the graph does not declare as unknown', () => {
    const projected = projectReport(report);
    const host: HostReport = {
      ...projected,
      violations: [
        ...projected.violations,
        {
          focusNode: 'I<https://example.test/ghost>',
          path: '',
          component: 'sh:MinCountConstraintComponent',
          shape: `I<${EX}GhostShape>`,
          severity: 'Violation',
          value: '',
          message: '',
        },
      ],
    };
    const lifted = liftReport(host, shapesGraph);
    expect(lifted.resultCount).toBe(3);
    expect(lifted.unknownShapes).toEqual([`I<${EX}GhostShape>`]);
    expect(lifted.shapeKeys).not.toContain(`I<${EX}GhostShape>`);
    expect(lifted.focusKeys).toContain('I<https://example.test/ghost>');
  });
});
