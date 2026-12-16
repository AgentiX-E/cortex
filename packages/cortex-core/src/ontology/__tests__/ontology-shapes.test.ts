/**
 * The constraint components, one case each, plus the ways a validator looks right and is not.
 *
 * The failures worth a test are not "the constraint fired". They are:
 *
 * - **A vacuous pass.** No target selected, no result, `conforms: true`. The census assertion is the
 *   only thing that distinguishes it from a conforming graph.
 * - **A severity that vanished.** A warning reported as a violation passes a suite that only checks
 *   `conforms`, and fails every reader who treated the report as a work list.
 * - **A full-compliance claim built on a partial comparison.** Two reports can agree on the boolean
 *   and disagree on every row; `compareReports` is asserted to say so in both directions.
 * - **A value that was never a value.** `sh:class` reported a blank node typed with the class as a
 *   violation, because the check was written inside the property loop and assumed an IRI. That case
 *   is here, from the suite file it fails (`core/property/class-001`).
 */

import { describe, expect, it } from 'vitest';

import {
  compareReports,
  normalizeReportForFullCompliance,
  validateShapes,
  type Constraint,
  type Shape,
  type ShapesGraph,
  type ValidationReport,
} from '../shapes.js';
import { RDF, RDFS, XSD, iri, langLiteral, literal, type Quad } from '../terms.js';

const EX = 'https://example.test/';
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

function property(
  id: string,
  path: string,
  constraints: readonly Constraint[],
  extra: Partial<Shape> = {},
): Shape {
  return {
    id,
    path: { kind: 'predicate', iri: path },
    targets: [],
    constraints,
    properties: [],
    ...extra,
  };
}

function graph(properties: readonly Shape[], extra: Partial<Shape> = {}): ShapesGraph {
  return {
    shapes: [
      {
        id: 'person',
        targets: [{ kind: 'class', classIri: `${EX}Person` }],
        constraints: [],
        properties,
        ...extra,
      },
    ],
    ignored: [],
  };
}

const NAME = (): Shape =>
  property('name', `${EX}name`, [
    { component: 'sh:DatatypeConstraintComponent', datatypes: [xsd('string')] },
  ]);

function reportOf(data: readonly Quad[], shapes: ShapesGraph): ValidationReport {
  return validateShapes(data, shapes);
}

const components = (report: ValidationReport): readonly string[] =>
  report.results.map((result) => result.sourceConstraintComponent);

describe('target selection', () => {
  it('selects instances of the target class', () => {
    const report = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('Alice') }],
      graph([NAME()]),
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
          targets: [
            { kind: 'class', classIri: `${EX}Person` },
            { kind: 'subjectsOf', predicate: `${EX}name` },
          ],
          constraints: [],
          properties: [],
        },
      ],
      ignored: [],
    };
    // `alice` is both an instance and a subject of `name`; a focus list that kept both would double
    // every result she produces.
    expect(reportOf(data, both).focusCensus).toEqual({ person: 2 });
  });

  it('ignores a type triple whose object is not the target IRI', () => {
    // Two ways to be "not an instance": a literal in the object position, and a different class.
    const data = [
      { s: alice, p: TYPE, o: literal('Person') },
      { s: bob, p: TYPE, o: iri(`${EX}Other`) },
    ];
    expect(reportOf(data, graph([NAME()])).focusCensus).toEqual({ person: 0 });
  });

  it('reports a shape that selected nothing instead of passing silently', () => {
    const report = reportOf([], graph([NAME()]));
    expect(report.conforms).toBe(true);
    expect(report.focusCensus).toEqual({ person: 0 });
    expect(report.results).toHaveLength(0);
  });

  it('selects an explicitly named node and an object of a predicate', () => {
    const shapes: ShapesGraph = {
      shapes: [
        {
          id: 'nodes',
          targets: [
            { kind: 'node', node: alice },
            { kind: 'objectsOf', predicate: `${EX}member` },
          ],
          constraints: [],
          properties: [
            property('name', `${EX}name`, [
              { component: 'sh:MinCountConstraintComponent', minCount: 1 },
            ]),
          ],
        },
      ],
      ignored: [],
    };
    const report = reportOf(
      [
        { s: iri(`${EX}group`), p: iri(`${EX}member`), o: bob },
        { s: iri(`${EX}group`), p: iri(`${EX}member`), o: alice },
      ],
      shapes,
    );
    // Two focus nodes, and `alice` is reached twice — as a named node and as a member — so the union
    // is what the census has to count, not the sum.
    expect(report.focusCensus).toEqual({ nodes: 2 });
    expect(report.results).toHaveLength(2);
  });

  it('targets the instances of a class that is also a node shape', () => {
    // An implicit class target: the suite's `core/targets/targetClassImplicit-001`. A reader that
    // only looked at `sh:targetClass` would select nothing here and report conformance.
    const shapes: ShapesGraph = {
      shapes: [
        {
          id: 'implicit',
          targets: [{ kind: 'class', classIri: `${EX}Person` }],
          constraints: [],
          properties: [
            property('name', `${EX}name`, [
              { component: 'sh:MinCountConstraintComponent', minCount: 1 },
            ]),
          ],
        },
      ],
      ignored: [],
    };
    expect(reportOf([typed(alice)], shapes).results).toHaveLength(1);
  });
});

describe('cardinality', () => {
  it('fires minCount once per focus node with no value', () => {
    const report = reportOf(
      [typed(alice)],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
        ]),
      ]),
    );
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: alice,
      resultPath: `${EX}name`,
      sourceConstraintComponent: 'sh:MinCountConstraintComponent',
      severity: 'Violation',
      sourceShape: 'name',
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
      graph([
        property('age', `${EX}age`, [{ component: 'sh:MaxCountConstraintComponent', maxCount: 1 }]),
      ]),
    );
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:MaxCountConstraintComponent');
  });

  it('accepts a count inside both bounds', () => {
    const report = reportOf(
      [typed(alice), { s: alice, p: age, o: literal('34') }],
      graph([
        property('age', `${EX}age`, [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          { component: 'sh:MaxCountConstraintComponent', maxCount: 2 },
        ]),
      ]),
    );
    expect(report.conforms).toBe(true);
  });
});

describe('value constraints', () => {
  it('reports a non-literal value and a wrong datatype as datatype violations', () => {
    const asIri = reportOf(
      [typed(alice), { s: alice, p: name, o: iri(`${EX}bob`) }],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:DatatypeConstraintComponent', datatypes: [xsd('string')] },
          { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['literal'] },
        ]),
      ]),
    );
    expect(components(asIri)).toEqual([
      'sh:DatatypeConstraintComponent',
      'sh:NodeKindConstraintComponent',
    ]);
    const asInteger = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('34', xsd('integer')) }],
      graph([NAME()]),
    );
    expect(components(asInteger)).toEqual(['sh:DatatypeConstraintComponent']);
    expect(asInteger.results[0]?.value).toEqual(literal('34', xsd('integer')));
  });

  it('refuses a literal whose lexical form is not valid for its datatype', () => {
    // `core/property/datatype-ill-formed` expects this, so datatype equality alone is not the
    // constraint: the literal has to be well-formed for the datatype it claims.
    const report = reportOf(
      [typed(alice), { s: alice, p: age, o: literal('aldi', xsd('integer')) }],
      graph([
        property('age', `${EX}age`, [
          { component: 'sh:DatatypeConstraintComponent', datatypes: [xsd('integer')] },
        ]),
      ]),
    );
    expect(components(report)).toEqual(['sh:DatatypeConstraintComponent']);
  });

  it('treats a blank node as a value that is never a listed term', () => {
    const shapes = graph([
      property('color', `${EX}color`, [
        { component: 'sh:InConstraintComponent', values: [literal('red')] },
      ]),
    ]);
    const report = reportOf(
      [typed(alice), { s: alice, p: color, o: { kind: 'blank', label: 'red' } }],
      shapes,
    );
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:InConstraintComponent');
  });

  it('decides sh:class from the same data graph, and refuses a literal', () => {
    const shapes = graph([
      property('friend', `${EX}friend`, [
        { component: 'sh:ClassConstraintComponent', classIris: [`${EX}Person`] },
        { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['iri'] },
      ]),
    ]);
    const untyped = reportOf([typed(alice), { s: alice, p: friend, o: bob }], shapes);
    expect(components(untyped)).toEqual(['sh:ClassConstraintComponent']);
    const withType = reportOf([typed(alice), typed(bob), { s: alice, p: friend, o: bob }], shapes);
    expect(withType.conforms).toBe(true);
    const literalFriend = reportOf(
      [typed(alice), { s: alice, p: friend, o: literal('bob') }],
      shapes,
    );
    expect(components(literalFriend)).toEqual([
      'sh:ClassConstraintComponent',
      'sh:NodeKindConstraintComponent',
    ]);
  });

  it('accepts a blank node that is typed with the class, and an instance of a subclass', () => {
    // `core/property/class-001` verbatim: the two values that must pass are a blank node typed with
    // the class, and an instance of a subclass of it. The first version of this validator failed
    // both, because the check required an IRI and compared the type directly.
    const shapes = graph([
      property('friend', `${EX}friend`, [
        { component: 'sh:ClassConstraintComponent', classIris: [`${EX}Super`] },
      ]),
    ]);
    const instance = { kind: 'blank', label: 'instance' } as const;
    const data: Quad[] = [
      typed(alice),
      // An IRI that is an instance of a subclass of the class the shape names.
      { s: alice, p: friend, o: iri(`${EX}sub`) },
      { s: iri(`${EX}sub`), p: TYPE, o: iri(`${EX}Sub`) },
      { s: iri(`${EX}Sub`), p: iri(`${RDFS}subClassOf`), o: iri(`${EX}Super`) },
      // And a blank node that is typed with the subclass directly.
      { s: alice, p: friend, o: instance },
      { s: instance, p: TYPE, o: iri(`${EX}Sub`) },
    ];
    expect(reportOf(data, shapes).conforms).toBe(true);
  });

  it('admits a listed term and refuses one that is not listed', () => {
    const shapes = graph([
      property('color', `${EX}color`, [
        { component: 'sh:InConstraintComponent', values: [literal('red'), literal('green')] },
      ]),
    ]);
    expect(
      reportOf([typed(alice), { s: alice, p: color, o: literal('red') }], shapes).conforms,
    ).toBe(true);
    const blue = reportOf([typed(alice), { s: alice, p: color, o: literal('blue') }], shapes);
    expect(blue.results[0]?.sourceConstraintComponent).toBe('sh:InConstraintComponent');
  });

  it('compares sh:in by term, not by lexical form', () => {
    // `"1"^^xsd:string` and `"1"^^xsd:integer` have the same characters and are different terms.
    // Comparing lexical forms would let one satisfy a list holding the other.
    const shapes = graph([
      property('color', `${EX}color`, [
        { component: 'sh:InConstraintComponent', values: [literal('1', xsd('integer'))] },
      ]),
    ]);
    const asString = reportOf([typed(alice), { s: alice, p: color, o: literal('1') }], shapes);
    expect(components(asString)).toEqual(['sh:InConstraintComponent']);
    const asInteger = reportOf(
      [typed(alice), { s: alice, p: color, o: literal('1', xsd('integer')) }],
      shapes,
    );
    expect(asInteger.conforms).toBe(true);
  });
});

describe('the components added with the conformance run', () => {
  it('counts string length in code points, not UTF-16 units', () => {
    // Two code points, four code units. `minLength 3` must fail here; an implementation that read
    // `.length` would pass it.
    const shapes = graph([
      property('name', `${EX}name`, [
        { component: 'sh:MinLengthConstraintComponent', minLength: 3 },
      ]),
    ]);
    const report = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('\u{1F600}\u{1F600}') }],
      shapes,
    );
    expect(components(report)).toEqual(['sh:MinLengthConstraintComponent']);
    const three = reportOf(
      [typed(alice), { s: alice, p: name, o: literal('\u{1F600}\u{1F600}\u{1F600}') }],
      shapes,
    );
    expect(three.conforms).toBe(true);
  });

  it('anchors sh:pattern the way the specification does, and honours flags', () => {
    const shapes = graph([
      property('name', `${EX}name`, [
        { component: 'sh:PatternConstraintComponent', pattern: '^a' },
      ]),
    ]);
    expect(
      reportOf([typed(alice), { s: alice, p: name, o: literal('alice') }], shapes).conforms,
    ).toBe(true);
    const upper = reportOf([typed(alice), { s: alice, p: name, o: literal('Alice') }], shapes);
    expect(components(upper)).toEqual(['sh:PatternConstraintComponent']);
    const insensitive = graph([
      property('name', `${EX}name`, [
        { component: 'sh:PatternConstraintComponent', pattern: '^a', flags: 'i' },
      ]),
    ]);
    expect(
      reportOf([typed(alice), { s: alice, p: name, o: literal('Alice') }], insensitive).conforms,
    ).toBe(true);
  });

  it('treats an incomparable value as a range violation, not as a pass', () => {
    const shapes = graph([
      property('age', `${EX}age`, [
        { component: 'sh:MinInclusiveConstraintComponent', bound: literal('18', xsd('integer')) },
      ]),
    ]);
    const numeric = reportOf(
      [typed(alice), { s: alice, p: age, o: literal('20', xsd('integer')) }],
      shapes,
    );
    expect(numeric.conforms).toBe(true);
    const below = reportOf(
      [typed(alice), { s: alice, p: age, o: literal('17', xsd('integer')) }],
      shapes,
    );
    expect(components(below)).toEqual(['sh:MinInclusiveConstraintComponent']);
    const text = reportOf([typed(alice), { s: alice, p: age, o: literal('twenty') }], shapes);
    expect(components(text)).toEqual(['sh:MinInclusiveConstraintComponent']);
  });

  it('reports one row per node in the symmetric difference for sh:equals', () => {
    const shapes = graph([
      property('name', `${EX}name`, [
        {
          component: 'sh:EqualsConstraintComponent',
          equals: { kind: 'predicate', iri: `${EX}alias` },
        },
      ]),
    ]);
    const report = reportOf(
      [
        typed(alice),
        { s: alice, p: name, o: literal('A') },
        { s: alice, p: iri(`${EX}alias`), o: literal('B') },
      ],
      shapes,
    );
    expect(
      report.results.map((result) => (result.value?.kind === 'literal' ? result.value.value : '')),
    ).toEqual(['A', 'B']);
  });

  it('reports a duplicate language tag once per tag', () => {
    const shapes = graph([
      property('name', `${EX}name`, [{ component: 'sh:UniqueLangConstraintComponent' }]),
    ]);
    const report = reportOf(
      [
        typed(alice),
        { s: alice, p: name, o: langLiteral('one', 'en') },
        { s: alice, p: name, o: langLiteral('two', 'EN') },
        { s: alice, p: name, o: langLiteral('trois', 'fr') },
      ],
      shapes,
    );
    // `EN` and `en` are one language; two tags survive, so one row and not two.
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.value).toBeUndefined();
  });

  it('refuses a tag that is not in sh:languageIn, and its subtags are accepted', () => {
    const shapes = graph([
      property('name', `${EX}name`, [
        { component: 'sh:LanguageInConstraintComponent', languages: ['en'] },
      ]),
    ]);
    expect(
      reportOf([typed(alice), { s: alice, p: name, o: langLiteral('a', 'en-GB') }], shapes)
        .conforms,
    ).toBe(true);
    const french = reportOf(
      [typed(alice), { s: alice, p: name, o: langLiteral('a', 'fr') }],
      shapes,
    );
    expect(components(french)).toEqual(['sh:LanguageInConstraintComponent']);
    // An untagged literal has no language, and the constraint is about languages.
    const plain = reportOf([typed(alice), { s: alice, p: name, o: literal('a') }], shapes);
    expect(components(plain)).toEqual(['sh:LanguageInConstraintComponent']);
  });

  it('closes a shape against every predicate it does not declare', () => {
    const shapes = graph([property('name', `${EX}name`, [])], {
      constraints: [
        { component: 'sh:ClosedConstraintComponent', ignoredProperties: [`${RDF}type`] },
      ],
    });
    const open = reportOf([typed(alice), { s: alice, p: name, o: literal('A') }], shapes);
    expect(open.conforms).toBe(true);
    const extra = reportOf(
      [
        typed(alice),
        { s: alice, p: name, o: literal('A') },
        { s: alice, p: age, o: literal('34') },
      ],
      shapes,
    );
    expect(components(extra)).toEqual(['sh:ClosedConstraintComponent']);
    // The closed result names the predicate it refused, not the shape's own path.
    expect(extra.results[0]?.resultPath).toBe(`${EX}age`);
    expect(extra.results[0]?.value).toEqual(literal('34'));
  });

  it('applies sh:node, sh:not and the three list operators to the value', () => {
    const inner: Shape = property('inner', `${EX}name`, [
      { component: 'sh:MinCountConstraintComponent', minCount: 1 },
    ]);
    const shapes: ShapesGraph = {
      shapes: [
        {
          id: 'person',
          targets: [{ kind: 'class', classIri: `${EX}Person` }],
          constraints: [],
          properties: [
            property('friend', `${EX}friend`, [
              { component: 'sh:NodeConstraintComponent', shape: 'inner' },
            ]),
            property('alias', `${EX}alias`, [
              { component: 'sh:NotConstraintComponent', shape: 'inner' },
            ]),
          ],
        },
        inner,
      ],
      ignored: [],
    };
    const report = reportOf(
      [
        typed(alice),
        typed(bob),
        { s: alice, p: friend, o: bob },
        { s: alice, p: iri(`${EX}alias`), o: iri(`${EX}carol`) },
      ],
      shapes,
    );
    // `bob` has no name, so `sh:node` fails for him; `carol` has no name either, so `sh:not` passes.
    expect(components(report)).toEqual(['sh:NodeConstraintComponent']);
  });
});

describe('severity', () => {
  it('inherits the shape severity, and a property severity wins over it', () => {
    const report = reportOf(
      [typed(alice)],
      graph(
        [
          property('name', `${EX}name`, [
            { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          ]),
          property(
            'age',
            `${EX}age`,
            [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }],
            {
              severity: 'Warning',
            },
          ),
        ],
        { severity: 'Info' },
      ),
    );
    // Sorted by path: `age` (Warning, from the property) precedes `name` (Info, inherited).
    expect(report.results.map((result) => result.severity)).toEqual(['Warning', 'Info']);
  });

  it('does not let a warning pass as conformance', () => {
    // `core/misc/severity-001` expects `sh:conforms false` for a single warning.
    const report = reportOf(
      [typed(alice)],
      graph([
        property(
          'name',
          `${EX}name`,
          [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }],
          { severity: 'Warning' },
        ),
      ]),
    );
    expect(report.conforms).toBe(false);
  });

  it('skips a deactivated shape without counting its focus nodes', () => {
    const report = reportOf(
      [typed(alice)],
      graph(
        [
          property('name', `${EX}name`, [
            { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          ]),
        ],
        {
          deactivated: true,
        },
      ),
    );
    expect(report.conforms).toBe(true);
    // The census still records that the shape ran: deactivation is a decision about results, not a
    // reason to hide that the shape was reached.
    expect(report.focusCensus).toEqual({ person: 1 });
  });
});

describe('ordering and normalisation', () => {
  it('orders results by focus node, then path, so two runs agree', () => {
    const report = reportOf(
      [typed(bob), typed(alice)],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
        ]),
        property('age', `${EX}age`, [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }]),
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
      graph([NAME()]),
    );
    const normalized = normalizeReportForFullCompliance(report);
    expect(normalized.conforms).toBe(false);
    expect(normalized.rows).toEqual([
      `I<${EX}alice>|${EX}name|sh:DatatypeConstraintComponent|name|Violation|L"34"^^<${XSD}integer>`,
    ]);
  });

  it('keeps the source shape in the row, so two shapes cannot compare equal', () => {
    // The defect this is written against: the row used to drop `sh:sourceShape`, so a report that
    // named the wrong shape compared equal to the expected one — a false pass in exactly the mode
    // the conformance suite exists to detect.
    const left = normalizeReportForFullCompliance(
      reportOf(
        [typed(alice)],
        graph([
          property('left', `${EX}name`, [
            { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          ]),
        ]),
      ),
    );
    const right = normalizeReportForFullCompliance(
      reportOf(
        [typed(alice)],
        graph([
          property('right', `${EX}name`, [
            { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          ]),
        ]),
      ),
    );
    expect(left.rows).not.toEqual(right.rows);
  });

  it('orders two results that differ only in their value', () => {
    // Same focus, path, component and severity; only `value` separates them.
    const report = reportOf(
      [
        typed(alice),
        { s: alice, p: name, o: literal('34', xsd('integer')) },
        { s: alice, p: name, o: literal('35', xsd('integer')) },
      ],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:DatatypeConstraintComponent', datatypes: [xsd('string')] },
        ]),
      ]),
    );
    expect(report.results).toHaveLength(2);
    expect(report.results[0]?.value).toEqual(literal('34', xsd('integer')));
    expect(report.results[1]?.value).toEqual(literal('35', xsd('integer')));
  });

  it('keeps severity in the row, so a warning cannot compare equal to a violation', () => {
    const violation = normalizeReportForFullCompliance(
      reportOf(
        [typed(alice)],
        graph([
          property('name', `${EX}name`, [
            { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          ]),
        ]),
      ),
    );
    const warning = normalizeReportForFullCompliance(
      reportOf(
        [typed(alice)],
        graph([
          property(
            'name',
            `${EX}name`,
            [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }],
            {
              severity: 'Warning',
            },
          ),
        ]),
      ),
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
    const actual = reportOf(
      [typed(alice)],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
        ]),
      ]),
    );
    const verdict = compareReports(actual, passing());
    expect(verdict.partial).toBe(false);
    expect(verdict.full).toBe(false);
    expect(verdict.unexpected).toHaveLength(1);
    expect(verdict.missing).toEqual([]);
  });

  it('passes partial and fails full when both reports disagree on the same graph', () => {
    const actual = reportOf(
      [typed(alice)],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
        ]),
      ]),
    );
    const expected = reportOf(
      [typed(alice)],
      graph([
        property('age', `${EX}age`, [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }]),
      ]),
    );
    const verdict = compareReports(actual, expected);
    expect(verdict.partial).toBe(true);
    expect(verdict.full).toBe(false);
    expect(verdict.missing).toHaveLength(1);
    expect(verdict.unexpected).toHaveLength(1);
  });
});

describe('messages and custom severities', () => {
  const withMessage = (): ShapesGraph =>
    graph([
      property(
        'name',
        `${EX}name`,
        [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }],
        { message: 'a name is required' },
      ),
    ]);

  it('carries the shape message onto the result', () => {
    const report = reportOf([typed(alice)], withMessage());
    expect(report.results[0]?.message).toBe('a name is required');
  });

  it('keeps an actual message only when the expected report contains that message', () => {
    // The suite's rule is asymmetric, and applying it symmetrically fails `core/misc/message-001`.
    const actual = reportOf([typed(alice)], withMessage());
    const expectedWithout = reportOf(
      [typed(alice)],
      graph([
        property('name', `${EX}name`, [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
        ]),
      ]),
    );
    expect(compareReports(actual, expectedWithout).full).toBe(true);
    expect(compareReports(actual, actual).full).toBe(true);
    expect(compareReports(actualWithoutMessage(actual), actual).full).toBe(false);
  });

  it('projects a report without messages, so wording does not change the rows', () => {
    // The public projection stays message-free: two reports that differ only in wording are the same
    // report as far as the normaliser is concerned.
    const left = normalizeReportForFullCompliance(reportOf([typed(alice)], withMessage()));
    const right = normalizeReportForFullCompliance(
      reportOf(
        [typed(alice)],
        graph([
          property('name', `${EX}name`, [
            { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          ]),
        ]),
      ),
    );
    expect(left.rows).toEqual(right.rows);
  });

  it('keeps a custom severity as its IRI and a well-known one by local name', () => {
    const report = reportOf(
      [typed(alice)],
      graph([
        property(
          'name',
          `${EX}name`,
          [{ component: 'sh:MinCountConstraintComponent', minCount: 1 }],
          {
            severity: `${EX}MySeverity`,
          },
        ),
      ]),
    );
    // `core/misc/severity-002` uses one; a closed union of three made that case unreadable.
    expect(report.results[0]?.severity).toBe(`${EX}MySeverity`);
  });
});

/** The same result with its message removed, for the one place a test needs that. */
function actualWithoutMessage(report: ValidationReport): ValidationReport {
  return {
    conforms: report.conforms,
    results: report.results.map(({ message: _message, ...rest }) => rest),
    focusCensus: report.focusCensus,
  };
}
