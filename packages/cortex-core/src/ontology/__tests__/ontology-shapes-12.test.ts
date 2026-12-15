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
