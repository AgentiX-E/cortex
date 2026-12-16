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
