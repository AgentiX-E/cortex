/**
 * The six components, one case each, plus the three ways a validator looks right and is not.
 *
 * The failures worth a test are not "the constraint fired". They are:
 *
 * - **A vacuous pass.** No target selected, no result, `conforms: true`. The census assertion is the
 *   only thing that distinguishes it from a conforming graph.
 * - **A severity that vanished.** A warning reported as a violation passes a suite that only checks
 *   `conforms`, and fails every reader who treated the report as a work list.
 * - **A full-compliance claim built on a partial comparison.** Two reports can agree on the boolean
 *   and disagree on every row; `compareReports` is asserted to say so in both directions.
 */

import { describe, expect, it } from 'vitest';

import {
  compareReports,
  normalizeReportForFullCompliance,
  validateShapes,
  type NodeShape,
  type PropertyShape,
  type ShapesGraph,
  type ValidationReport,
} from '../shapes.js';
import { RDF, XSD, iri, literal, type Quad } from '../terms.js';

const EX = 'https://example.test/';
/** Local helper: the library has no `xsd()` shortcut, so the tests spell the datatype out too. */
const xsd = (local: string): string => `${XSD}${local}`;
const TYPE = iri(`${RDF}type`);
const person = iri(`${EX}Person`);
const alice = iri(`${EX}alice`);
const bob = iri(`${EX}bob`);
const name = iri(`${EX}name`);
const age = iri(`${EX}age`);
const friend = iri(`${EX}friend`);
const color = iri(`${EX}color`);

const typed = (who: typeof alice, cls = person): Quad => ({ s: who, p: TYPE, o: cls });

const NAME_STRING: PropertyShape = {
  path: `${EX}name`,
  minCount: 1,
  datatype: xsd('string'),
  nodeKind: 'literal',
};

function graph(properties: readonly PropertyShape[], extra: Partial<NodeShape> = {}): ShapesGraph {
  return { shapes: [{ id: 'person', targetClass: `${EX}Person`, properties, ...extra }] };
}

function reportOf(data: readonly Quad[], shapes: ShapesGraph): ValidationReport {
  return validateShapes(data, shapes);
}

describe('target selection', () => {
  it('selects instances of the target class', () => {
    const report = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('Alice') }],
      graph([NAME_STRING]),
    );
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    expect(report.focusCensus).toEqual({ person: 1 });
  });

  it('selects subjects of a predicate, and collapses a node selected twice', () => {
    const data = [
      typed(alice),
      { s: alice, p: name, o: literal('Alice') },
      { s: bob, p: name, o: literal('Bob') },
    ];
    const both: ShapesGraph = {
      shapes: [
        {
          id: 'person',
          targetClass: `${EX}Person`,
          targetSubjectsOf: `${EX}name`,
          properties: [],
        },
      ],
    };
    // `alice` is both an instance and a subject of `name`; a focus list that kept both would double
    // every result she produces.
    expect(reportOf(data, both).focusCensus).toEqual({ person: 2 });
  });

  it('ignores a type triple whose object is not the target IRI', () => {
    // Two ways to be "not an instance": a literal in the object position, and a different class.
    // Both must be skipped rather than selected, which is the pair of predicates inside the target
    // scan that a naive `match({p: rdf:type})` would treat as a hit.
    const data = [
      { s: alice, p: TYPE, o: literal('Person') },
      { s: bob, p: TYPE, o: iri(`${EX}Other`) },
    ];
    expect(reportOf(data, graph([NAME_STRING])).focusCensus).toEqual({ person: 0 });
  });

  it('reports a shape that selected nothing instead of passing silently', () => {
    const report = reportOf([], graph([NAME_STRING]));
    expect(report.conforms).toBe(true);
    expect(report.focusCensus).toEqual({ person: 0 });
    // The distinction the census exists for: conforming, and nothing was checked.
    expect(report.results).toHaveLength(0);
  });
});

describe('cardinality', () => {
  it('fires minCount once per focus node with no value', () => {
    const report = reportOf([typed(alice)], graph([NAME_STRING]));
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: alice,
      resultPath: `${EX}name`,
      sourceConstraintComponent: 'sh:MinCountConstraintComponent',
      severity: 'Violation',
    });
    // A minCount result carries no value: there is nothing to point at.
    expect(report.results[0]?.value).toBeUndefined();
  });

  it('fires maxCount once when the count is exceeded, not once per extra value', () => {
    const report = reportOf(
      [
        typed(alice),
        { s: alice, p: age, o: literal('34') },
        { s: alice, p: age, o: literal('35') },
      ],
      graph([{ path: `${EX}age`, maxCount: 1 }]),
    );
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:MaxCountConstraintComponent');
  });

  it('accepts a count inside both bounds', () => {
    const report = reportOf(
      [typed(alice), { s: alice, p: age, o: literal('34') }],
      graph([{ path: `${EX}age`, minCount: 1, maxCount: 2 }]),
    );
    expect(report.conforms).toBe(true);
  });
});

describe('value constraints', () => {
  it('reports a non-literal value and a wrong datatype as datatype violations', () => {
    const asIri = reportOf(
      [typed(alice), { s: alice, p: name, o: iri(`${EX}bob`) }],
      graph([NAME_STRING]),
    );
    expect(asIri.results.map((result) => result.sourceConstraintComponent)).toEqual([
      'sh:DatatypeConstraintComponent',
      'sh:NodeKindConstraintComponent',
    ]);
    const asInteger = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('34', xsd('integer')) }],
      graph([NAME_STRING]),
    );
    expect(asInteger.results.map((result) => result.sourceConstraintComponent)).toEqual([
      'sh:DatatypeConstraintComponent',
    ]);
    expect(asInteger.results[0]?.value).toEqual(literal('34', xsd('integer')));
  });

  it('treats a blank node as a value that is never a listed lexical form', () => {
    const shapes = graph([{ path: `${EX}color`, in: ['red'] }]);
    const report = reportOf(
      [typed(alice), { s: alice, p: color, o: { kind: 'blank', label: 'red' } }],
      shapes,
    );
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:InConstraintComponent');
  });

  it('decides sh:class from the same data graph, and refuses a literal', () => {
    const shapes = graph([{ path: `${EX}friend`, classIri: `${EX}Person`, nodeKind: 'iri' }]);
    const untyped = reportOf([typed(alice), { s: alice, p: friend, o: bob }], shapes);
    expect(untyped.results.map((result) => result.sourceConstraintComponent)).toEqual([
      'sh:ClassConstraintComponent',
    ]);
    const withType = reportOf([typed(alice), typed(bob), { s: alice, p: friend, o: bob }], shapes);
    expect(withType.conforms).toBe(true);
    const literalFriend = reportOf(
      [typed(alice), { s: alice, p: friend, o: literal('bob') }],
      shapes,
    );
    expect(literalFriend.results.map((result) => result.sourceConstraintComponent)).toEqual([
      'sh:ClassConstraintComponent',
      'sh:NodeKindConstraintComponent',
    ]);
  });

  it('admits a listed lexical value and refuses one that is not listed', () => {
    const shapes = graph([{ path: `${EX}color`, in: ['red', 'green'] }]);
    expect(
      reportOf([typed(alice), { s: alice, p: color, o: literal('red') }], shapes).conforms,
    ).toBe(true);
    const blue = reportOf([typed(alice), { s: alice, p: color, o: literal('blue') }], shapes);
    expect(blue.results[0]?.sourceConstraintComponent).toBe('sh:InConstraintComponent');
    // A blank node is compared by its label, so it cannot sneak past an IRI-shaped list.
    const blanked = reportOf(
      [typed(alice), { s: alice, p: color, o: { kind: 'blank', label: 'red' } }],
      shapes,
    );
    expect(blanked.results[0]?.sourceConstraintComponent).toBe('sh:InConstraintComponent');
  });
});

describe('severity', () => {
  it('inherits the shape severity, and a property severity wins over it', () => {
    const report = reportOf(
      [typed(alice)],
      graph(
        [
          { path: `${EX}name`, minCount: 1 },
          { path: `${EX}age`, minCount: 1, severity: 'Warning' },
        ],
        { severity: 'Info' },
      ),
    );
    // Sorted by path: `age` (Warning, from the property) precedes `name` (Info, inherited).
    expect(report.results.map((result) => result.severity)).toEqual(['Warning', 'Info']);
  });
});

describe('ordering and normalisation', () => {
  it('orders results by focus node, then path, so two runs agree', () => {
    const report = reportOf(
      [typed(bob), typed(alice)],
      graph([
        { path: `${EX}name`, minCount: 1 },
        { path: `${EX}age`, minCount: 1 },
      ]),
    );
    const focuses = report.results.map((result) =>
      result.focusNode.kind === 'iri' ? result.focusNode.value : '',
    );
    expect(focuses).toEqual([`${EX}alice`, `${EX}alice`, `${EX}bob`, `${EX}bob`]);
    expect(report.results.map((result) => result.resultPath)).toEqual([
      `${EX}age`,
      `${EX}name`,
      `${EX}age`,
      `${EX}name`,
    ]);
  });

  it('projects a report onto canonical rows carrying only whitelisted fields', () => {
    const report = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('34', xsd('integer')) }],
      graph([NAME_STRING]),
    );
    const normalized = normalizeReportForFullCompliance(report);
    expect(normalized.conforms).toBe(false);
    expect(normalized.rows).toEqual([
      `I<${EX}alice>|${EX}name|sh:DatatypeConstraintComponent|Violation|L"34"^^<${XSD}integer>`,
    ]);
  });

  it('orders two results that differ only in their value', () => {
    // Same focus, path, component and severity; only `value` separates them. Without this case the
    // comparator's last clause is never reached, and two results could sort in either order.
    const report = reportOf(
      [
        typed(alice),
        { s: alice, p: name, o: literal('34', xsd('integer')) },
        { s: alice, p: name, o: literal('35', xsd('integer')) },
      ],
      graph([{ path: `${EX}name`, datatype: xsd('string') }]),
    );
    expect(report.results).toHaveLength(2);
    expect(report.results[0]?.value).toEqual(literal('34', xsd('integer')));
    expect(report.results[1]?.value).toEqual(literal('35', xsd('integer')));
  });

  it('keeps severity in the row, so a warning cannot compare equal to a violation', () => {
    const violation = normalizeReportForFullCompliance(
      reportOf([typed(alice)], graph([{ path: `${EX}name`, minCount: 1 }])),
    );
    const warning = normalizeReportForFullCompliance(
      reportOf([typed(alice)], graph([{ path: `${EX}name`, minCount: 1, severity: 'Warning' }])),
    );
    expect(violation.rows[0]).not.toBe(warning.rows[0]);
  });
});

describe('compliance verdicts', () => {
  const passing = (): ValidationReport => ({ conforms: true, results: [], focusCensus: {} });

  it('agrees on both levels when the reports are equal', () => {
    const verdict = compareReports(passing(), passing());
    expect(verdict).toEqual({ partial: true, full: true, missing: [], unexpected: [] });
  });

  it('fails full while passing partial when an extra result was produced', () => {
    const actual = reportOf([typed(alice)], graph([{ path: `${EX}name`, minCount: 1 }]));
    const verdict = compareReports(actual, passing());
    expect(verdict.partial).toBe(false);
    expect(verdict.full).toBe(false);
    expect(verdict.unexpected).toHaveLength(1);
    expect(verdict.missing).toEqual([]);
  });

  it('passes partial and fails full when both reports disagree on the same graph', () => {
    const actual = reportOf([typed(alice)], graph([{ path: `${EX}name`, minCount: 1 }]));
    const expected = reportOf([typed(alice)], graph([{ path: `${EX}age`, minCount: 1 }]));
    const verdict = compareReports(actual, expected);
    expect(verdict.partial).toBe(true);
    expect(verdict.full).toBe(false);
    expect(verdict.missing).toHaveLength(1);
    expect(verdict.unexpected).toHaveLength(1);
  });
});
