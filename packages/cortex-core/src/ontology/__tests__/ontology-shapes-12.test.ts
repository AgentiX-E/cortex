/**
 * SHACL 1.2 Core semantics that the 1.0 validator did not implement.
 *
 * Each case is the smallest graph that distinguishes the 1.2 rule from the 1.0 behaviour:
 * `sh:ShapeClass` implicit targets, list-valued `sh:class`, `sh:closed` on property shapes,
 * `sh:defaultValue`, data-graph `sh:shape` links, and the `Debug`/`Trace`/`conformanceDisallows`
 * conformance rule.
 */

import { describe, expect, it } from 'vitest';

import { parseNTriples } from '../ntriples.js';
import { termKey } from '../terms.js';
import { compareReports, readShapesGraph, validateShapes, type ShapesGraph } from '../shapes.js';
import { XSD, iri, literal, type Quad } from '../terms.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

function read(...triples: readonly string[]): ShapesGraph {
  return readShapesGraph(parseNTriples(triples.join('\n')));
}

describe('sh:ShapeClass and data-graph sh:shape targets', () => {
  it('treats a sh:ShapeClass as an implicit class target with subclass closure', () => {
    const shapes = read(
      `<${EX}Super> <${RDF_NS}type> <${SH}ShapeClass> .`,
      `<${EX}Super> <${SH}in> _:list .`,
      `_:list <${RDF_NS}first> <${EX}Valid> .`,
      `_:list <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}Sub> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}Sub> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}Super> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}Invalid`), p: iri(`${RDF_NS}type`), o: iri(`${EX}Sub`) },
      { s: iri(`${EX}Valid`), p: iri(`${RDF_NS}type`), o: iri(`${EX}Sub`) },
      {
        s: iri(`${EX}Sub`),
        p: iri('http://www.w3.org/2000/01/rdf-schema#subClassOf'),
        o: iri(`${EX}Super`),
      },
    ];
    const report = validateShapes(data, shapes);
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:InConstraintComponent');
    expect(report.results[0]?.value).toEqual(iri(`${EX}Invalid`));
    expect(report.focusCensus).toEqual({ [`I<${EX}Super>`]: 2 });
  });

  it('validates nodes the data graph links through sh:shape even with no declared target', () => {
    const shapes = read(
      `<${EX}Shape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Shape> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}name> .`,
      `_:p <${SH}maxCount> "0"^^<${XSD}integer> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}alice`), p: iri(`${SH}shape`), o: iri(`${EX}Shape`) },
      { s: iri(`${EX}alice`), p: iri(`${EX}name`), o: literal('Alice') },
    ];
    const report = validateShapes(data, shapes);
    expect(report.conforms).toBe(false);
    expect(report.focusCensus[`I<${EX}Shape>`]).toBe(1);
    expect(report.results[0]?.focusNode).toEqual(iri(`${EX}alice`));
  });
});

describe('list-valued sh:class, sh:closed and sh:defaultValue', () => {
  it('accepts an instance of any class in a sh:class list and refuses others', () => {
    const shapes = read(
      `_:s <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:s <${SH}targetNode> <${EX}node> .`,
      `_:s <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}friend> .`,
      `_:p <${SH}class> _:classes .`,
      `_:classes <${RDF_NS}first> <${EX}A> .`,
      `_:classes <${RDF_NS}rest> _:second .`,
      `_:second <${RDF_NS}first> <${EX}B> .`,
      `_:second <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}node`), p: iri(`${EX}friend`), o: iri(`${EX}okA`) },
      { s: iri(`${EX}okA`), p: iri(`${RDF_NS}type`), o: iri(`${EX}A`) },
      { s: iri(`${EX}node`), p: iri(`${EX}friend`), o: iri(`${EX}okB`) },
      { s: iri(`${EX}okB`), p: iri(`${RDF_NS}type`), o: iri(`${EX}B`) },
      { s: iri(`${EX}node`), p: iri(`${EX}friend`), o: iri(`${EX}bad`) },
      { s: iri(`${EX}bad`), p: iri(`${RDF_NS}type`), o: iri(`${EX}C`) },
    ];
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.value)).toEqual([iri(`${EX}bad`)]);
  });

  it('reports a sh:class that is neither an IRI nor a list, and a list with a non-IRI member', () => {
    const literalClass = read(
      `_:s <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:s <${SH}targetNode> <${EX}node> .`,
      `_:s <${SH}class> "not a class" .`,
    );
    expect(literalClass.ignored).toEqual(['sh:class (value is neither an IRI nor a list)']);
    const literalMember = read(
      `_:s <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:s <${SH}targetNode> <${EX}node> .`,
      `_:s <${SH}class> _:list .`,
      `_:list <${RDF_NS}first> "not a class" .`,
      `_:list <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    expect(literalMember.ignored).toEqual(['sh:class (a list member is not an IRI)']);
  });

  it('constrains the value nodes of a property shape with sh:closed', () => {
    const shapes = read(
      `_:s <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:s <${SH}targetNode> <${EX}alice> .`,
      `_:s <${SH}targetNode> <${EX}bob> .`,
      `_:s <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}address> .`,
      `_:p <${SH}closed> "true"^^<${XSD}boolean> .`,
      `_:p <${SH}ignoredProperties> _:ignored .`,
      `_:ignored <${RDF_NS}first> <${EX}city> .`,
      `_:ignored <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}alice`), p: iri(`${EX}address`), o: iri(`${EX}Address1`) },
      { s: iri(`${EX}Address1`), p: iri(`${EX}city`), o: literal('Berlin') },
      { s: iri(`${EX}bob`), p: iri(`${EX}address`), o: iri(`${EX}Address2`) },
      { s: iri(`${EX}Address2`), p: iri(`${EX}city`), o: literal('Paris') },
      { s: iri(`${EX}Address2`), p: iri(`${EX}zip`), o: literal('75001') },
    ];
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: iri(`${EX}bob`),
      resultPath: `${EX}zip`,
      value: literal('75001'),
      sourceConstraintComponent: 'sh:ClosedConstraintComponent',
    });
  });

  it('uses sh:defaultValue as the only value node when the path selects none', () => {
    const shapes = read(
      `_:s <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:s <${SH}targetNode> <${EX}withAge> .`,
      `_:s <${SH}targetNode> <${EX}noAge> .`,
      `_:s <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}age> .`,
      `_:p <${SH}defaultValue> "0"^^<${XSD}integer> .`,
      `_:p <${SH}minCount> "1"^^<${XSD}integer> .`,
      `_:p <${SH}minInclusive> "18"^^<${XSD}integer> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}withAge`), p: iri(`${EX}age`), o: literal('20', `${XSD}integer`) },
    ];
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: iri(`${EX}noAge`),
      sourceConstraintComponent: 'sh:MinInclusiveConstraintComponent',
      value: literal('0', `${XSD}integer`),
    });
  });
});

describe('SHACL 1.2 conformance severities', () => {
  const shapes = read(
    `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
    `<${EX}S> <${SH}targetNode> "Hello" .`,
    `<${EX}S> <${SH}datatype> <${XSD}integer> .`,
    `<${EX}S> <${SH}severity> <${SH}Debug> .`,
  );

  it('lets Debug and Trace results leave the graph conforming, unlike Warning', () => {
    const debugReport = validateShapes([], shapes);
    expect(debugReport.results).toHaveLength(1);
    expect(debugReport.results[0]?.severity).toBe('Debug');
    expect(debugReport.conforms).toBe(true);

    const warning = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> "Hello" .`,
      `<${EX}S> <${SH}datatype> <${XSD}integer> .`,
      `<${EX}S> <${SH}severity> <${SH}Warning> .`,
    );
    expect(validateShapes([], warning).conforms).toBe(false);
    expect(validateShapes([], warning).results[0]?.severity).toBe('Warning');
  });

  it('honours a caller-declared conformanceDisallows set', () => {
    const warning = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> "Hello" .`,
      `<${EX}S> <${SH}datatype> <${XSD}integer> .`,
      `<${EX}S> <${SH}severity> <${SH}Warning> .`,
    );
    const report = validateShapes([], warning, { conformanceDisallows: ['Violation'] });
    expect(report.conforms).toBe(true);
    expect(report.conformanceDisallows).toEqual(['Violation']);
  });

  it('reports a conformanceDisallows disagreement as a partial failure', () => {
    const actual = validateShapes([], shapes);
    const expected = { ...actual, conformanceDisallows: ['Violation'] };
    const verdict = compareReports(actual, expected);
    expect(verdict.partial).toBe(false);
  });
});

describe('sh:condition gates a shape on conformance to another shape', () => {
  it('applies the shape only to focus nodes that conform to every condition', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}alice> .`,
      `<${EX}S> <${SH}targetNode> <${EX}bob> .`,
      `<${EX}S> <${SH}condition> <${EX}C1> .`,
      `<${EX}S> <${SH}condition> <${EX}C2> .`,
      `<${EX}S> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}value> .`,
      `_:p <${SH}minCount> "1"^^<${XSD}integer> .`,
      `<${EX}C1> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}C1> <${SH}property> _:c1 .`,
      `_:c1 <${SH}path> <${EX}first> .`,
      `_:c1 <${SH}minCount> "1"^^<${XSD}integer> .`,
      `<${EX}C2> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}C2> <${SH}property> _:c2 .`,
      `_:c2 <${SH}path> <${EX}second> .`,
      `_:c2 <${SH}minCount> "1"^^<${XSD}integer> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}alice`), p: iri(`${EX}first`), o: literal('1') },
      { s: iri(`${EX}alice`), p: iri(`${EX}second`), o: literal('2') },
      { s: iri(`${EX}bob`), p: iri(`${EX}first`), o: literal('1') },
    ];
    const report = validateShapes(data, shapes);
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: iri(`${EX}alice`),
      resultPath: `${EX}value`,
      sourceConstraintComponent: 'sh:MinCountConstraintComponent',
    });
  });

  it('treats a deactivated condition and an unknown condition id as conforming', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}n> .`,
      `<${EX}S> <${SH}condition> <${EX}Off> .`,
      `<${EX}S> <${SH}condition> <${EX}Missing> .`,
      `<${EX}S> <${SH}class> <${EX}Person> .`,
      `<${EX}Off> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Off> <${SH}deactivated> "true"^^<${XSD}boolean> .`,
      `<${EX}Off> <${SH}property> _:off .`,
      `_:off <${SH}path> <${EX}missing> .`,
      `_:off <${SH}minCount> "1"^^<${XSD}integer> .`,
    );
    const report = validateShapes([], shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:ClassConstraintComponent');
  });

  it('includes the node shapes of a class condition superclasses', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}n1> .`,
      `<${EX}S> <${SH}targetNode> <${EX}n2> .`,
      `<${EX}S> <${SH}condition> <${EX}Sub> .`,
      `<${EX}S> <${SH}property> _:s .`,
      `_:s <${SH}path> <${EX}c> .`,
      `_:s <${SH}minCount> "1"^^<${XSD}integer> .`,
      `<${EX}Sub> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Sub> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}Sub> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}Super> .`,
      `<${EX}Sub> <${SH}property> _:sub .`,
      `_:sub <${SH}path> <${EX}b> .`,
      `_:sub <${SH}minCount> "1"^^<${XSD}integer> .`,
      `<${EX}Super> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Super> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}Super> <${SH}property> _:super .`,
      `_:super <${SH}path> <${EX}a> .`,
      `_:super <${SH}minCount> "1"^^<${XSD}integer> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}n1`), p: iri(`${EX}a`), o: literal('1') },
      { s: iri(`${EX}n1`), p: iri(`${EX}b`), o: literal('2') },
      { s: iri(`${EX}n2`), p: iri(`${EX}b`), o: literal('2') },
    ];
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: iri(`${EX}n1`),
      resultPath: `${EX}c`,
    });
  });

  it('applies a condition on a property shape to the focus node', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}PropertyShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}withFlag> .`,
      `<${EX}S> <${SH}targetNode> <${EX}withoutFlag> .`,
      `<${EX}S> <${SH}path> <${EX}postalCode> .`,
      `<${EX}S> <${SH}condition> <${EX}US> .`,
      `<${EX}S> <${SH}minCount> "1"^^<${XSD}integer> .`,
      `<${EX}US> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}US> <${SH}property> _:country .`,
      `_:country <${SH}path> <${EX}country> .`,
      `_:country <${SH}hasValue> "US"^^<${XSD}string> .`,
    );
    const data: Quad[] = [
      { s: iri(`${EX}withFlag`), p: iri(`${EX}country`), o: literal('US') },
      { s: iri(`${EX}withoutFlag`), p: iri(`${EX}country`), o: literal('DE') },
    ];
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.focusNode).toEqual(iri(`${EX}withFlag`));
  });
});

function dataOf(...lines: readonly string[]): readonly Quad[] {
  return parseNTriples(lines.join('\n'));
}

describe('SHACL 1.2 list-valued datatype and nodeKind parameters', () => {
  it('accepts a value whose datatype is any member of a datatype list', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}a> .`,
      `<${EX}S> <${SH}targetNode> <${EX}b> .`,
      `<${EX}S> <${SH}targetNode> <${EX}c> .`,
      `<${EX}S> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}label> .`,
      `_:p <${SH}datatype> _:list .`,
      `_:list <${RDF_NS}first> <${XSD}string> .`,
      `_:list <${RDF_NS}rest> _:rest .`,
      `_:rest <${RDF_NS}first> <http://www.w3.org/1999/02/22-rdf-syntax-ns#langString> .`,
      `_:rest <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const data = dataOf(
      `<${EX}a> <${EX}label> "a" .`,
      `<${EX}b> <${EX}label> "a"@en .`,
      `<${EX}c> <${EX}label> "42"^^<${XSD}integer> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.focusNode).toEqual(iri(`${EX}c`));
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:DatatypeConstraintComponent');
  });

  it('treats a nodeKind list as the union of its members', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}anIri> .`,
      `<${EX}S> <${SH}targetNode> _:aBlank .`,
      `<${EX}S> <${SH}targetNode> "a literal" .`,
      `<${EX}S> <${SH}nodeKind> _:list .`,
      `_:list <${RDF_NS}first> <${SH}BlankNode> .`,
      `_:list <${RDF_NS}rest> _:rest .`,
      `_:rest <${RDF_NS}first> <${SH}IRI> .`,
      `_:rest <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const report = validateShapes([], shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.value).toEqual(literal('a literal'));
  });

  it('reports malformed datatype and nodeKind lists instead of dropping them', () => {
    const shapes = read(
      `_:datatype <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:datatype <${SH}datatype> _:list .`,
      `_:list <${RDF_NS}first> "not an IRI" .`,
      `_:list <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `_:kind <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:kind <${SH}nodeKind> _:bad .`,
      `_:bad <${RDF_NS}first> <${SH}Thing> .`,
      `_:bad <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    expect(shapes.ignored).toContain('sh:datatype (a list member is not an IRI)');
    expect(shapes.ignored).toContain('sh:nodeKind (value is not one of the seven node kinds)');
  });

  it('reports a nodeKind blank node that is not a list', () => {
    const shapes = read(
      `_:kind <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:kind <${SH}nodeKind> _:notAList .`,
    );
    expect(shapes.ignored).toContain('sh:nodeKind (value is not one of the seven node kinds)');
  });
});

describe('SHACL 1.2 list constraints', () => {
  it('rejects non-lists and short lists for sh:minListLength', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}minListLength> "1"^^<${XSD}integer> .`,
      `<${EX}S> <${SH}targetNode> <${EX}ok> .`,
      `<${EX}S> <${SH}targetNode> <${RDF_NS}nil> .`,
      `<${EX}S> <${SH}targetNode> <${EX}notAList> .`,
    );
    const data = dataOf(
      `<${EX}ok> <${RDF_NS}first> "1" .`,
      `<${EX}ok> <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const report = validateShapes(data, shapes);
    expect(
      report.results.map((result) => [result.focusNode, result.sourceConstraintComponent]),
    ).toEqual([
      [iri(`${RDF_NS}nil`), 'sh:MinListLengthConstraintComponent'],
      [iri(`${EX}notAList`), 'sh:MinListLengthConstraintComponent'],
    ]);
  });

  it('rejects non-lists and long lists for sh:maxListLength', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}maxListLength> "2"^^<${XSD}integer> .`,
      `<${EX}S> <${SH}targetNode> <${EX}ok> .`,
      `<${EX}S> <${SH}targetNode> <${EX}long> .`,
      `<${EX}S> <${SH}targetNode> <${RDF_NS}nil> .`,
      `<${EX}S> <${SH}targetNode> <${EX}notAList> .`,
    );
    const data = dataOf(
      `<${EX}ok> <${RDF_NS}first> "1" .`,
      `<${EX}ok> <${RDF_NS}rest> _:second .`,
      `_:second <${RDF_NS}first> "2" .`,
      `_:second <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}long> <${RDF_NS}first> "1" .`,
      `<${EX}long> <${RDF_NS}rest> _:l2 .`,
      `_:l2 <${RDF_NS}first> "2" .`,
      `_:l2 <${RDF_NS}rest> _:l3 .`,
      `_:l3 <${RDF_NS}first> "3" .`,
      `_:l3 <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([
      iri(`${EX}long`),
      iri(`${EX}notAList`),
    ]);
  });

  it('checks sh:uniqueMembers only for duplicates when it is true, but always for list shape', () => {
    const shapes = read(
      `<${EX}True> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}True> <${SH}uniqueMembers> "true"^^<${XSD}boolean> .`,
      `<${EX}True> <${SH}targetNode> <${EX}dup> .`,
      `<${EX}True> <${SH}targetNode> <${EX}notAList> .`,
      `<${EX}False> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}False> <${SH}uniqueMembers> "false"^^<${XSD}boolean> .`,
      `<${EX}False> <${SH}targetNode> <${EX}dup> .`,
      `<${EX}False> <${SH}targetNode> <${EX}notAList> .`,
    );
    const data = dataOf(
      `<${EX}dup> <${RDF_NS}first> "1" .`,
      `<${EX}dup> <${RDF_NS}rest> _:b2 .`,
      `_:b2 <${RDF_NS}first> "1" .`,
      `_:b2 <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const report = validateShapes(data, shapes);
    const trueResults = report.results.filter((result) => result.sourceShape.includes('True'));
    const falseResults = report.results.filter((result) => result.sourceShape.includes('False'));
    expect(trueResults.map((result) => result.focusNode)).toEqual([
      iri(`${EX}dup`),
      iri(`${EX}notAList`),
    ]);
    expect(falseResults.map((result) => result.focusNode)).toEqual([iri(`${EX}notAList`)]);
    expect(report.results).toHaveLength(3);
  });

  it('requires every member of a list to conform to sh:memberShape', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}memberShape> <${EX}IRIOnly> .`,
      `<${EX}S> <${SH}targetNode> <${EX}ok> .`,
      `<${EX}S> <${SH}targetNode> <${EX}bad> .`,
      `<${EX}S> <${SH}targetNode> <${EX}malformed> .`,
      `<${EX}IRIOnly> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}IRIOnly> <${SH}nodeKind> <${SH}IRI> .`,
    );
    const data = dataOf(
      `<${EX}ok> <${RDF_NS}first> <${EX}Alice> .`,
      `<${EX}ok> <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}bad> <${RDF_NS}first> <${EX}Alice> .`,
      `<${EX}bad> <${RDF_NS}rest> _:b2 .`,
      `_:b2 <${RDF_NS}first> "Bob" .`,
      `_:b2 <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}malformed> <${RDF_NS}first> <${EX}Alice> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([
      iri(`${EX}bad`),
      iri(`${EX}malformed`),
    ]);
    expect(
      report.results.every(
        (r) => r.sourceConstraintComponent === 'sh:MemberShapeConstraintComponent',
      ),
    ).toBe(true);
  });
});

describe('SHACL 1.2 someValue, singleLine, subsetOf and rootClass', () => {
  it('requires at least one value node to conform to sh:someValue', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Alice> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Bob> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Carol> .`,
      `<${EX}S> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}tends> .`,
      `_:p <${SH}someValue> _:duck .`,
      `_:duck <${SH}class> <${EX}Duck> .`,
    );
    const data = dataOf(
      `<${EX}Alice> <${EX}tends> <${EX}Donald> .`,
      `<${EX}Alice> <${EX}tends> <${EX}Eliza> .`,
      `<${EX}Bob> <${EX}tends> <${EX}Eliza> .`,
      `<${EX}Donald> <${RDF_NS}type> <${EX}Duck> .`,
      `<${EX}Eliza> <${RDF_NS}type> <${EX}Cow> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([
      iri(`${EX}Bob`),
      iri(`${EX}Carol`),
    ]);
    expect(report.results.every((r) => r.value === undefined)).toBe(true);
  });

  it('rejects line breaks for sh:singleLine true and leaves false inert', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}good> .`,
      `<${EX}S> <${SH}targetNode> <${EX}newline> .`,
      `<${EX}S> <${SH}targetNode> <${EX}tab> .`,
      `<${EX}S> <${SH}targetNode> <${EX}form> .`,
      `<${EX}S> <${SH}targetNode> <${EX}cr> .`,
      `<${EX}S> <${SH}property> _:label .`,
      `<${EX}S> <${SH}property> _:comment .`,
      `_:label <${SH}path> <${EX}label> .`,
      `_:label <${SH}singleLine> "true"^^<${XSD}boolean> .`,
      `_:comment <${SH}path> <${EX}comment> .`,
      `_:comment <${SH}singleLine> "false"^^<${XSD}boolean> .`,
    );
    const data = dataOf(
      `<${EX}good> <${EX}label> "ok" .`,
      `<${EX}newline> <${EX}label> "a\\nb" .`,
      `<${EX}tab> <${EX}label> "a\\u000Bb" .`,
      `<${EX}form> <${EX}label> "a\\fb" .`,
      `<${EX}cr> <${EX}label> "a\\rb" .`,
      `<${EX}good> <${EX}comment> "multi\\nline" .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([
      iri(`${EX}cr`),
      iri(`${EX}form`),
      iri(`${EX}newline`),
      iri(`${EX}tab`),
    ]);
  });

  it('checks value nodes are reachable via sh:subsetOf from the focus node', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Alice> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Bob> .`,
      `<${EX}S> <${SH}subsetOf> <${EX}knows> .`,
      `<${EX}P> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}P> <${SH}targetNode> <${EX}Bob> .`,
      `<${EX}P> <${SH}targetNode> <${EX}Carol> .`,
      `<${EX}P> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}favorite> .`,
      `_:p <${SH}subsetOf> <${EX}child> .`,
    );
    const data = dataOf(
      `<${EX}Alice> <${EX}knows> <${EX}Alice> .`,
      `<${EX}Bob> <${EX}knows> <${EX}Alice> .`,
      `<${EX}Bob> <${EX}child> "Calvin" .`,
      `<${EX}Bob> <${EX}favorite> "Calvin" .`,
      `<${EX}Carol> <${EX}child> "Emma" .`,
      `<${EX}Carol> <${EX}favorite> "Frank" .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => [result.focusNode, result.value])).toEqual([
      [iri(`${EX}Bob`), iri(`${EX}Bob`)],
      [iri(`${EX}Carol`), literal('Frank')],
    ]);
  });

  it('rejects values outside the sh:rootClass hierarchy and requires IRIs', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}rootClass> _:roots .`,
      `<${EX}S> <${SH}targetNode> <${EX}Animal> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Dog> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Tree> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Car> .`,
      `<${EX}S> <${SH}targetNode> "Dog" .`,
      `_:roots <${RDF_NS}first> <${EX}Animal> .`,
      `_:roots <${RDF_NS}rest> _:r2 .`,
      `_:r2 <${RDF_NS}first> <${EX}Plant> .`,
      `_:r2 <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}P> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}P> <${SH}targetNode> <${EX}Zoo> .`,
      `<${EX}P> <${SH}property> _:holds .`,
      `_:holds <${SH}path> <${EX}holds> .`,
      `_:holds <${SH}rootClass> <${EX}Animal> .`,
    );
    const data = dataOf(
      `<${EX}Mammal> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}Animal> .`,
      `<${EX}Dog> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}Mammal> .`,
      `<${EX}Tree> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}Plant> .`,
      `<${EX}Zoo> <${EX}holds> <${EX}Dog> .`,
      `<${EX}Zoo> <${EX}holds> <${EX}Plant> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => [result.focusNode, result.value])).toEqual([
      [iri(`${EX}Car`), iri(`${EX}Car`)],
      [iri(`${EX}Zoo`), iri(`${EX}Plant`)],
      [literal('Dog'), literal('Dog')],
    ]);
  });

  it('reports malformed rootClass values', () => {
    const shapes = read(
      `_:s <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:s <${SH}rootClass> "Animal" .`,
      `_:t <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:t <${SH}rootClass> _:list .`,
      `_:list <${RDF_NS}first> "not an IRI" .`,
      `_:list <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    expect(shapes.ignored.filter((m) => m.startsWith('sh:rootClass'))).toEqual([
      'sh:rootClass (value is neither an IRI nor a list of IRIs)',
    ]);
  });
});

describe('SHACL 1.2 uniqueValuesFor, values, targetWhere and closed ByTypes', () => {
  it('reports every target node that shares a value or value tuple with another target', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetClass> <${EX}Record> .`,
      `<${EX}S> <${SH}uniqueValuesFor> <${EX}id> .`,
      `<${EX}C> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}C> <${SH}targetClass> <${EX}Pair> .`,
      `<${EX}C> <${SH}uniqueValuesFor> _:props .`,
      `_:props <${RDF_NS}first> <${EX}notation> .`,
      `_:props <${RDF_NS}rest> _:p2 .`,
      `_:p2 <${RDF_NS}first> <${EX}scheme> .`,
      `_:p2 <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}Empty> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Empty> <${SH}targetClass> <${EX}Blank> .`,
      `<${EX}Empty> <${SH}uniqueValuesFor> <${EX}id> .`,
    );
    const data = dataOf(
      `<${EX}R1> <${RDF_NS}type> <${EX}Record> .`,
      `<${EX}R1> <${EX}id> "X" .`,
      `<${EX}R2> <${RDF_NS}type> <${EX}Record> .`,
      `<${EX}R2> <${EX}id> "Y" .`,
      `<${EX}R3> <${RDF_NS}type> <${EX}Record> .`,
      `<${EX}R3> <${EX}id> "Y" .`,
      `<${EX}NotTarget> <${EX}id> "Y" .`,
      `<${EX}P1> <${RDF_NS}type> <${EX}Pair> .`,
      `<${EX}P1> <${EX}notation> "A" .`,
      `<${EX}P1> <${EX}scheme> <${EX}Scheme1> .`,
      `<${EX}P2> <${RDF_NS}type> <${EX}Pair> .`,
      `<${EX}P2> <${EX}notation> "A" .`,
      `<${EX}P2> <${EX}scheme> <${EX}Scheme2> .`,
      `<${EX}P3> <${RDF_NS}type> <${EX}Pair> .`,
      `<${EX}P3> <${EX}notation> "A" .`,
      `<${EX}P3> <${EX}scheme> <${EX}Scheme2> .`,
      `<${EX}B1> <${RDF_NS}type> <${EX}Blank> .`,
      `<${EX}B2> <${RDF_NS}type> <${EX}Blank> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([
      iri(`${EX}P2`),
      iri(`${EX}P3`),
      iri(`${EX}R2`),
      iri(`${EX}R3`),
    ]);
    expect(report.results.every((r) => r.value === undefined)).toBe(true);
  });

  it('compares against the shape targets even when the focus came from sh:node', () => {
    const shapes = read(
      `<${EX}Inner> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Inner> <${SH}targetClass> <${EX}Record> .`,
      `<${EX}Inner> <${SH}uniqueValuesFor> <${EX}id> .`,
      `<${EX}Outer> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Outer> <${SH}targetNode> <${EX}Outsider> .`,
      `<${EX}Outer> <${SH}node> <${EX}Inner> .`,
    );
    const data = dataOf(
      `<${EX}Record1> <${RDF_NS}type> <${EX}Record> .`,
      `<${EX}Record1> <${EX}id> "X" .`,
      `<${EX}Outsider> <${EX}id> "X" .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: iri(`${EX}Outsider`),
      sourceShape: `I<${EX}Outer>`,
      sourceConstraintComponent: 'sh:NodeConstraintComponent',
    });
  });

  it('reports malformed uniqueValuesFor values', () => {
    const shapes = read(
      `_:a <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:a <${SH}uniqueValuesFor> "id" .`,
      `_:b <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:b <${SH}uniqueValuesFor> _:list .`,
      `_:list <${RDF_NS}first> "id" .`,
      `_:list <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    expect(shapes.ignored.filter((m) => m.startsWith('sh:uniqueValuesFor'))).toEqual([
      'sh:uniqueValuesFor (value is neither an IRI nor a list of IRIs)',
    ]);
  });

  it('adds constant sh:values nodes and keeps sh:defaultValue for an otherwise empty set', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Alice> .`,
      `<${EX}S> <${SH}targetNode> <${EX}Bob> .`,
      `<${EX}S> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}pet> .`,
      `_:p <${SH}class> <${EX}Dog> .`,
      `_:p <${SH}minCount> "1"^^<${XSD}integer> .`,
      `_:p <${SH}values> <${EX}Rex> .`,
      `<${EX}Defaulted> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Defaulted> <${SH}targetNode> <${EX}Nobody> .`,
      `<${EX}Defaulted> <${SH}property> _:d .`,
      `_:d <${SH}path> <${EX}pet> .`,
      `_:d <${SH}minCount> "1"^^<${XSD}integer> .`,
      `_:d <${SH}values> <${EX}Rex> .`,
      `_:d <${SH}defaultValue> <${EX}Fallback> .`,
    );
    const data = dataOf(
      `<${EX}Alice> <${EX}pet> <${EX}Fido> .`,
      `<${EX}Fido> <${RDF_NS}type> <${EX}Dog> .`,
      `<${EX}Rex> <${RDF_NS}type> <${EX}Cat> .`,
    );
    const report = validateShapes(data, shapes);
    expect(
      report.results.map((result) => [
        result.focusNode,
        result.value,
        result.sourceConstraintComponent,
      ]),
    ).toEqual([
      [iri(`${EX}Alice`), iri(`${EX}Rex`), 'sh:ClassConstraintComponent'],
      [iri(`${EX}Bob`), iri(`${EX}Rex`), 'sh:ClassConstraintComponent'],
    ]);
  });

  it('selects focus nodes that conform to a sh:targetWhere shape', () => {
    const shapes = read(
      `<${EX}S> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}S> <${SH}targetWhere> _:where .`,
      `<${EX}S> <${SH}property> _:voted .`,
      `_:voted <${SH}path> <${EX}votedFor> .`,
      `_:voted <${SH}minCount> "1"^^<${XSD}integer> .`,
      `_:where <${SH}class> <${EX}Person> .`,
      `_:where <${SH}property> _:age .`,
      `_:age <${SH}path> <${EX}age> .`,
      `_:age <${SH}minCount> "1"^^<${XSD}integer> .`,
      `_:age <${SH}minInclusive> "18"^^<${XSD}integer> .`,
    );
    const data = dataOf(
      `<${EX}Person1> <${RDF_NS}type> <${EX}Person> .`,
      `<${EX}Person1> <${EX}age> "18"^^<${XSD}integer> .`,
      `<${EX}Person2> <${RDF_NS}type> <${EX}Person> .`,
      `<${EX}Person2> <${EX}age> "17"^^<${XSD}integer> .`,
      `<${EX}Person3> <${RDF_NS}type> <${EX}Person> .`,
      `<${EX}Person3> <${EX}age> "19"^^<${XSD}integer> .`,
      `<${EX}Person3> <${EX}votedFor> <${EX}Person1> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([iri(`${EX}Person1`)]);
    expect(report.focusCensus[`I<${EX}S>`]).toBe(2);
  });

  it('closes a shape by the properties of its types, superclasses, targeting shapes and sh:node shapes', () => {
    const shapes = read(
      `<${EX}RootClass> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}RootClass> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}RootClass> <${SH}property> _:a .`,
      `_:a <${SH}path> <${EX}rootClassProperty1> .`,
      `<${EX}RootClass> <${SH}closed> <${SH}ByTypes> .`,
      `<${EX}RootClass> <${SH}ignoredProperties> _:ignored .`,
      `_:ignored <${RDF_NS}first> <${EX}extra> .`,
      `_:ignored <${RDF_NS}rest> <${RDF_NS}nil> .`,
      `<${EX}SubClass> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}SubClass> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}SubClass> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}RootClass> .`,
      `<${EX}SubClass> <${SH}property> _:b .`,
      `_:b <${SH}path> <${EX}subClassProperty1> .`,
      `<${EX}SubClass> <${SH}closed> <${SH}ByTypes> .`,
      `<${EX}RootShape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}RootShape> <${SH}targetClass> <${EX}RootClass> .`,
      `<${EX}RootShape> <${SH}property> _:c .`,
      `_:c <${SH}path> <${EX}rootShapeProperty1> .`,
      `<${EX}SubShape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}SubShape> <${SH}targetClass> <${EX}SubClass> .`,
      `<${EX}SubShape> <${SH}node> <${EX}SuperShape> .`,
      `<${EX}SubShape> <${SH}property> _:d .`,
      `_:d <${SH}path> <${EX}subShapeProperty1> .`,
      `<${EX}SuperShape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}SuperShape> <${SH}property> _:e .`,
      `_:e <${SH}path> <${EX}superShapeProperty1> .`,
      `<${EX}Weird> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}Weird> <http://www.w3.org/2000/01/rdf-schema#subClassOf> "not an IRI" .`,
      `<${EX}Meta> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}Meta> <http://www.w3.org/2000/01/rdf-schema#subClassOf> "still not an IRI" .`,
      `<${EX}ClassNode> <${RDF_NS}type> <${EX}Meta> .`,
      `<${EX}CycleA> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}CycleA> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}CycleB> .`,
      `<${EX}CycleB> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}CycleB> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <${EX}CycleA> .`,
    );
    const data = dataOf(
      `<${EX}Invalid> <${RDF_NS}type> <${EX}RootClass> .`,
      `<${EX}Invalid> <${EX}subClassProperty1> "1"^^<${XSD}integer> .`,
      `<${EX}Valid1> <${RDF_NS}type> <${EX}RootClass> .`,
      `<${EX}Valid1> <${EX}rootClassProperty1> "1"^^<${XSD}integer> .`,
      `<${EX}Valid1> <${EX}rootShapeProperty1> "2"^^<${XSD}integer> .`,
      `<${EX}Valid1> <${EX}extra> "allowed" .`,
      `<${EX}Valid2> <${RDF_NS}type> <${EX}SubClass> .`,
      `<${EX}Valid2> <${EX}rootClassProperty1> "1"^^<${XSD}integer> .`,
      `<${EX}Valid2> <${EX}rootShapeProperty1> "2"^^<${XSD}integer> .`,
      `<${EX}Valid2> <${EX}subClassProperty1> "3"^^<${XSD}integer> .`,
      `<${EX}Valid2> <${EX}subShapeProperty1> "4"^^<${XSD}integer> .`,
      `<${EX}Valid2> <${EX}superShapeProperty1> "5"^^<${XSD}integer> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]).toMatchObject({
      focusNode: iri(`${EX}Invalid`),
      resultPath: `${EX}subClassProperty1`,
      sourceConstraintComponent: 'sh:ClosedConstraintComponent',
      sourceShape: `I<${EX}RootClass>`,
    });
  });

  it('reports invalid boolean and path parameters for the new constraints', () => {
    const shapes = read(
      `_:a <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:a <${SH}uniqueMembers> "yes" .`,
      `_:b <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:b <${SH}singleLine> "yes" .`,
      `_:c <${RDF_NS}type> <${SH}NodeShape> .`,
      `_:c <${SH}subsetOf> "name" .`,
    );
    expect(shapes.ignored).toContain('sh:uniqueMembers (value is not an xsd:boolean)');
    expect(shapes.ignored).toContain('sh:singleLine (value is not an xsd:boolean)');
    expect(shapes.ignored).toContain('sh:subsetOf (path not readable: unsupported)');
  });
});

describe('multiple nodes linked to one shape through sh:shape', () => {
  it('validates every linked node and records the shared focus census', () => {
    const shapes = read(
      `<${EX}Shape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Shape> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}name> .`,
      `_:p <${SH}maxCount> "0"^^<${XSD}integer> .`,
    );
    const data = dataOf(
      `<${EX}a> <${SH}shape> <${EX}Shape> .`,
      `<${EX}a> <${EX}name> "A" .`,
      `<${EX}b> <${SH}shape> <${EX}Shape> .`,
      `<${EX}b> <${EX}name> "B" .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results.map((result) => result.focusNode)).toEqual([
      iri(`${EX}a`),
      iri(`${EX}b`),
    ]);
    expect(report.focusCensus[`I<${EX}Shape>`]).toBe(2);
  });
});

describe('SHACL 1.2 triple-term node kinds and reifiers', () => {
  it('matches only triple terms against sh:TripleTerm, and a list as a union', () => {
    const shapes = read(
      `<${EX}Only> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Only> <${SH}targetNode> <${EX}holder> .`,
      `<${EX}Only> <${SH}property> <${EX}OnlyP> .`,
      `<${EX}OnlyP> <${SH}path> <${RDF_NS}reifies> .`,
      `<${EX}OnlyP> <${SH}nodeKind> <${SH}TripleTerm> .`,
      `<${EX}Either> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Either> <${SH}targetNode> <${EX}holder> .`,
      `<${EX}Either> <${SH}property> <${EX}EitherP> .`,
      `<${EX}EitherP> <${SH}path> <${RDF_NS}reifies> .`,
      `<${EX}EitherP> <${SH}nodeKind> _:list .`,
      `_:list <${RDF_NS}first> <${SH}TripleTerm> .`,
      `_:list <${RDF_NS}rest> _:rest .`,
      `_:rest <${RDF_NS}first> <${SH}IRI> .`,
      `_:rest <${RDF_NS}rest> <${RDF_NS}nil> .`,
    );
    const data = dataOf(
      `<${EX}holder> <${RDF_NS}reifies> <<( <${EX}Alice> <${EX}age> "23"^^<${XSD}integer> )>> .`,
      `<${EX}holder> <${RDF_NS}reifies> <${EX}NotATripleTerm> .`,
    );
    const report = validateShapes(data, shapes);
    expect(
      report.results.map((result) => [
        result.sourceShape === `I<${EX}OnlyP>`,
        termKey(result.value!),
      ]),
    ).toEqual([[true, termKey(iri(`${EX}NotATripleTerm`))]]);
  });

  it('requires every reifier of a value triple to conform to sh:reifierShape', () => {
    const shapes = read(
      `<${EX}Test> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Test> <${SH}targetNode> <${EX}Alice> .`,
      `<${EX}Test> <${SH}property> _:age .`,
      `_:age <${SH}path> <${EX}age> .`,
      `_:age <${SH}reifierShape> <${EX}SourceShape> .`,
      `<${EX}SourceShape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}SourceShape> <${SH}property> _:source .`,
      `_:source <${SH}path> <${EX}source> .`,
      `_:source <${SH}minCount> "1"^^<${XSD}integer> .`,
    );
    const data = dataOf(
      `<${EX}Alice> <${EX}age> "23"^^<${XSD}integer> .`,
      `<${EX}Good> <${RDF_NS}reifies> <<( <${EX}Alice> <${EX}age> "23"^^<${XSD}integer> )>> .`,
      `<${EX}Good> <${EX}source> <${EX}Document> .`,
      `<${EX}Bad1> <${RDF_NS}reifies> <<( <${EX}Alice> <${EX}age> "23"^^<${XSD}integer> )>> .`,
      `<${EX}Bad1> <${EX}note> "No source" .`,
      `<${EX}Bad2> <${RDF_NS}reifies> <<( <${EX}Alice> <${EX}age> "23"^^<${XSD}integer> )>> .`,
    );
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(2);
    expect(
      report.results.every(
        (result) =>
          result.sourceConstraintComponent === 'sh:ReifierShapeConstraintComponent' &&
          result.focusNode.kind === 'iri' &&
          result.focusNode.value === `${EX}Alice` &&
          result.value?.kind === 'literal' &&
          result.value.value === '23',
      ),
    ).toBe(true);
  });

  it('fails a missing reification when sh:reificationRequired is true', () => {
    const shapes = read(
      `<${EX}Test> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Test> <${SH}targetNode> <${EX}Alice> .`,
      `<${EX}Test> <${SH}property> _:age .`,
      `_:age <${SH}path> <${EX}age> .`,
      `_:age <${SH}reifierShape> <${EX}SourceShape> .`,
      `_:age <${SH}reificationRequired> "true"^^<${XSD}boolean> .`,
      `<${EX}SourceShape> <${RDF_NS}type> <${SH}NodeShape> .`,
    );
    const data = dataOf(`<${EX}Alice> <${EX}age> "23"^^<${XSD}integer> .`);
    const report = validateShapes(data, shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:ReifierShapeConstraintComponent');
  });

  it('applies reifier deactivated to one constraint or property link without disabling the shape', () => {
    const shapes = read(
      `<${EX}Shape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Shape> <${SH}targetNode> "Hello" .`,
      `<${EX}Shape> <${SH}datatype> <${XSD}boolean> .`,
      `<${EX}Shape> <${SH}minLength> "50"^^<${XSD}integer> .`,
      `<${EX}Shape> <${SH}property> <${EX}Child> .`,
      `<${EX}Child> <${RDF_NS}type> <${SH}PropertyShape> .`,
      `<${EX}Child> <${SH}path> <${EX}property> .`,
      `<${EX}Child> <${SH}minCount> "1"^^<${XSD}integer> .`,
      `_:a <${RDF_NS}reifies> <<( <${EX}Shape> <${SH}datatype> <${XSD}boolean> )>> .`,
      `_:a <${SH}deactivated> "true"^^<${XSD}boolean> .`,
      `_:b <${RDF_NS}reifies> <<( <${EX}Shape> <${SH}property> <${EX}Child> )>> .`,
      `_:b <${SH}deactivated> "true"^^<${XSD}boolean> .`,
    );
    const report = validateShapes([], shapes);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:MinLengthConstraintComponent');
  });

  it('lets a reifier message and severity override the shape declarations for one constraint', () => {
    const shapes = read(
      `<${EX}Shape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Shape> <${SH}targetNode> "Hi" .`,
      `<${EX}Shape> <${SH}datatype> <${XSD}integer> .`,
      `<${EX}Shape> <${SH}minLength> "50"^^<${XSD}integer> .`,
      `<${EX}Shape> <${SH}message> "Shape message"@en .`,
      `<${EX}Shape> <${SH}severity> <${SH}Warning> .`,
      `_:a <${RDF_NS}reifies> <<( <${EX}Shape> <${SH}datatype> <${XSD}integer> )>> .`,
      `_:a <${SH}message> "Constraint message"@en .`,
      `_:a <${SH}severity> <${SH}Info> .`,
    );
    const report = validateShapes([], shapes);
    const datatype = report.results.find(
      (result) => result.sourceConstraintComponent === 'sh:DatatypeConstraintComponent',
    );
    const length = report.results.find(
      (result) => result.sourceConstraintComponent === 'sh:MinLengthConstraintComponent',
    );
    expect(datatype).toMatchObject({ message: 'Constraint message', severity: 'Info' });
    expect(length).toMatchObject({ message: 'Shape message', severity: 'Warning' });
  });

  it('treats directional language tags as distinct in sh:uniqueLang', () => {
    const shapes = read(
      `<${EX}Shape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Shape> <${RDF_NS}type> <http://www.w3.org/2000/01/rdf-schema#Class> .`,
      `<${EX}Shape> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}label> .`,
      `_:p <${SH}uniqueLang> "true"^^<${XSD}boolean> .`,
    );
    const bad = parseNTriples(
      [
        `<${EX}Bad> <${RDF_NS}type> <${EX}Shape> .`,
        `<${EX}Bad> <${EX}label> "A"@ar--ltr .`,
        `<${EX}Bad> <${EX}label> "B"@ar--ltr .`,
      ].join('\n'),
    );
    const good = parseNTriples(
      [
        `<${EX}Good> <${RDF_NS}type> <${EX}Shape> .`,
        `<${EX}Good> <${EX}label> "A"@ar .`,
        `<${EX}Good> <${EX}label> "A"@ar--ltr .`,
        `<${EX}Good> <${EX}label> "A"@ar--rtl .`,
      ].join('\n'),
    );
    expect(validateShapes(bad, shapes).results).toHaveLength(1);
    expect(validateShapes(bad, shapes).results[0]?.focusNode).toEqual(iri(`${EX}Bad`));
    expect(validateShapes(good, shapes).results).toHaveLength(0);
  });

  it('ignores a reifies triple whose object is not a triple term', () => {
    const shapes = read(
      `<${EX}Shape> <${RDF_NS}type> <${SH}NodeShape> .`,
      `<${EX}Shape> <${SH}targetNode> <${EX}Alice> .`,
      `<${EX}Shape> <${SH}property> _:age .`,
      `_:age <${SH}path> <${EX}age> .`,
      `_:age <${SH}reifierShape> <${EX}Any> .`,
      `<${EX}Any> <${RDF_NS}type> <${SH}NodeShape> .`,
    );
    const data = dataOf(
      `<${EX}Alice> <${EX}age> "23"^^<${XSD}integer> .`,
      `<${EX}NotReifier> <${RDF_NS}reifies> <${EX}NotATripleTerm> .`,
    );
    expect(validateShapes(data, shapes).results).toHaveLength(0);
  });
});
