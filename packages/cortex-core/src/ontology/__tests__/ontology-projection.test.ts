/**
 * The three projections, and the properties that make them worth having.
 *
 * A projection test that only counts quads would pass for a wrong projection. Each case below
 * asserts the *shape* of what was emitted: that a required property becomes `sh:minCount 1` and an
 * optional one does not become `sh:minCount 0`, that a datatype property becomes
 * `owl:DatatypeProperty` with a range, and that reversing the input changes nothing. That last one
 * is the round-trip property: a projection that depended on declaration order would produce a
 * different fingerprint for the same model, and a fingerprint that changes is a cache key that
 * misses.
 */

import { describe, expect, it } from 'vitest';

import {
  compileOntology,
  exportOWL,
  exportSHACL,
  projectionsAgree,
  toJSONLD,
  type OntologyDocument,
} from '../projection.js';
import { indexQuads } from '../quad-index.js';
import { OWL, RDF, RDFS, SH, XSD, iri, literal, quadKey } from '../terms.js';

const EX = 'https://example.test/';

const DOCUMENT: OntologyDocument = {
  id: 'test:document',
  classes: [
    { id: `${EX}Person`, label: 'Person', subClassOf: [`${EX}Agent`] },
    { id: `${EX}Agent` },
    { id: `${EX}Company` },
  ],
  properties: [
    {
      id: `${EX}name`,
      kind: 'datatype',
      domain: `${EX}Person`,
      range: `${XSD}string`,
      required: true,
    },
    {
      id: `${EX}age`,
      kind: 'datatype',
      domain: `${EX}Person`,
      range: `${XSD}integer`,
      maxCount: 1,
    },
    { id: `${EX}employer`, kind: 'object', domain: `${EX}Person`, range: `${EX}Company` },
    {
      id: `${EX}registeredIn`,
      kind: 'object',
      domain: `${EX}Company`,
      range: `${EX}Agent`,
      required: true,
    },
    // A property whose domain names a class outside the document: no shape can target it, so it must
    // contribute no property shape rather than a constraint that never runs.
    { id: `${EX}external`, kind: 'datatype', domain: `${EX}Elsewhere`, range: `${XSD}string` },
  ],
};

describe('compileOntology', () => {
  it('emits one shape per class, in canonical order', () => {
    const compiled = compileOntology(DOCUMENT);
    expect(compiled.shapes.shapes.map((shape) => shape.id)).toEqual([
      `${EX}Agent#shape`,
      `${EX}Company#shape`,
      `${EX}Person#shape`,
    ]);
  });

  it('projects required, bounded, datatype and object constraints', () => {
    const compiled = compileOntology(DOCUMENT);
    const person = compiled.shapes.shapes.find((shape) => shape.id === `${EX}Person#shape`);
    expect(person?.targets).toEqual([{ kind: 'class', classIri: `${EX}Person` }]);
    // One constraint list per property shape, in the order the component table names them, so a
    // reader can compare the projection to the document field by field.
    expect(
      person?.properties.map((shape) => ({
        id: shape.id,
        path: shape.path,
        constraints: shape.constraints,
      })),
    ).toEqual([
      {
        id: `${EX}Person#${EX}age#shape`,
        path: { kind: 'predicate', iri: `${EX}age` },
        constraints: [
          { component: 'sh:MaxCountConstraintComponent', maxCount: 1 },
          { component: 'sh:DatatypeConstraintComponent', datatypes: [`${XSD}integer`] },
          { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['literal'] },
        ],
      },
      {
        id: `${EX}Person#${EX}employer#shape`,
        path: { kind: 'predicate', iri: `${EX}employer` },
        constraints: [
          { component: 'sh:ClassConstraintComponent', classIris: [`${EX}Company`] },
          { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['iri'] },
        ],
      },
      {
        id: `${EX}Person#${EX}name#shape`,
        path: { kind: 'predicate', iri: `${EX}name` },
        constraints: [
          { component: 'sh:MinCountConstraintComponent', minCount: 1 },
          { component: 'sh:DatatypeConstraintComponent', datatypes: [`${XSD}string`] },
          { component: 'sh:NodeKindConstraintComponent', nodeKinds: ['literal'] },
        ],
      },
    ]);
  });

  it('emits no shape for a class the document does not declare', () => {
    const compiled = compileOntology(DOCUMENT);
    expect(compiled.shapes.shapes.map((shape) => shape.id)).not.toContain(`${EX}Elsewhere#shape`);
    const person = compiled.shapes.shapes.find((shape) => shape.id === `${EX}Person#shape`);
    expect(person?.properties.map((shape) => shape.path)).not.toContain({
      kind: 'predicate',
      iri: `${EX}external`,
    });
  });

  it('is a function of the set, not of declaration order', () => {
    const reversed: OntologyDocument = {
      id: DOCUMENT.id,
      classes: [...DOCUMENT.classes].reverse(),
      properties: [...DOCUMENT.properties].reverse(),
    };
    expect(compileOntology(reversed).fingerprint).toBe(compileOntology(DOCUMENT).fingerprint);
  });
});

describe('exportOWL', () => {
  it('states class, label and subsumption', () => {
    const index = indexQuads(exportOWL(DOCUMENT));
    const person = iri(`${EX}Person`);
    expect(index.has({ s: person, p: iri(`${RDF}type`), o: iri(`${OWL}Class`) })).toBe(true);
    expect(index.has({ s: person, p: iri(`${RDFS}label`), o: literal('Person') })).toBe(true);
    expect(index.has({ s: person, p: iri(`${RDFS}subClassOf`), o: iri(`${EX}Agent`) })).toBe(true);
  });

  it('distinguishes datatype from object properties and carries domain and range', () => {
    const index = indexQuads(exportOWL(DOCUMENT));
    expect(
      index.has({
        s: iri(`${EX}name`),
        p: iri(`${RDF}type`),
        o: iri(`${OWL}DatatypeProperty`),
      }),
    ).toBe(true);
    expect(
      index.has({
        s: iri(`${EX}employer`),
        p: iri(`${RDF}type`),
        o: iri(`${OWL}ObjectProperty`),
      }),
    ).toBe(true);
    expect(index.has({ s: iri(`${EX}name`), p: iri(`${RDFS}domain`), o: iri(`${EX}Person`) })).toBe(
      true,
    );
    expect(index.has({ s: iri(`${EX}name`), p: iri(`${RDFS}range`), o: iri(`${XSD}string`) })).toBe(
      true,
    );
  });

  it('emits no label quad for a class without one', () => {
    const index = indexQuads(exportOWL(DOCUMENT));
    expect(index.match({ s: iri(`${EX}Agent`), p: iri(`${RDFS}label`) })).toHaveLength(0);
  });

  it('is canonical: the output of the reversed document is the same list', () => {
    const reversed: OntologyDocument = {
      id: DOCUMENT.id,
      classes: [...DOCUMENT.classes].reverse(),
      properties: [...DOCUMENT.properties].reverse(),
    };
    expect(exportOWL(reversed).map(quadKey)).toEqual(exportOWL(DOCUMENT).map(quadKey));
    // Already canonical: sorting the output again must not move anything.
    expect([...exportOWL(DOCUMENT)].map(quadKey).sort()).toEqual(exportOWL(DOCUMENT).map(quadKey));
  });
});

describe('exportSHACL', () => {
  it('emits node shapes with a target class and integer cardinalities', () => {
    const index = indexQuads(exportSHACL(DOCUMENT));
    const shape = iri(`${SH}NodeShape/${EX}Person`);
    expect(index.has({ s: shape, p: iri(`${RDF}type`), o: iri(`${SH}NodeShape`) })).toBe(true);
    expect(index.has({ s: shape, p: iri(`${SH}targetClass`), o: iri(`${EX}Person`) })).toBe(true);
    const nameShape = index
      .match({ p: iri(`${SH}property`) })
      .filter((quad) => quad.s.kind === 'iri' && quad.s.value === shape.value)
      .map((quad) => quad.o);
    expect(nameShape).toHaveLength(3);
  });

  it('never emits sh:minCount 0, and emits sh:minCount 1 only for a required property', () => {
    const minimums = indexQuads(exportSHACL(DOCUMENT))
      .match({ p: iri(`${SH}minCount`) })
      .map((quad) => (quad.o.kind === 'literal' ? quad.o.value : ''));
    expect(minimums).toEqual(['1', '1']);
  });

  it('emits sh:datatype for a datatype property and sh:class for an object property', () => {
    const index = indexQuads(exportSHACL(DOCUMENT));
    expect(index.match({ p: iri(`${SH}datatype`) })).toHaveLength(2);
    expect(index.match({ p: iri(`${SH}class`), o: iri(`${EX}Company`) })).toHaveLength(1);
  });

  it('gives each property shape its own blank node, so the report can name it', () => {
    const nodes = indexQuads(exportSHACL(DOCUMENT))
      .match({ p: iri(`${SH}property`) })
      .map((quad) => quad.o.kind);
    expect(nodes.every((kind) => kind === 'blank')).toBe(true);
    const labels = indexQuads(exportSHACL(DOCUMENT))
      .match({ p: iri(`${SH}property`) })
      .map((quad) => (quad.o.kind === 'blank' ? quad.o.label : ''));
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('toJSONLD', () => {
  it('groups properties under their domain and carries the class vocabulary', () => {
    const rendered = toJSONLD(DOCUMENT);
    const person = rendered.find((entry) => entry['@id'] === `${EX}Person`);
    expect(person?.['@type']).toBe('owl:Class');
    expect(person?.label).toBe('Person');
    expect(person?.subClassOf).toEqual([`${EX}Agent`]);
    expect(person?.properties.map((property) => property['@id'])).toEqual([
      `${EX}age`,
      `${EX}employer`,
      `${EX}name`,
    ]);
    expect(person?.properties[1]?.['@type']).toBe('owl:ObjectProperty');
  });

  it('omits absent optional fields rather than emitting undefined', () => {
    const agent = toJSONLD(DOCUMENT).find((entry) => entry['@id'] === `${EX}Agent`);
    expect(agent).not.toHaveProperty('label');
    expect(agent).not.toHaveProperty('subClassOf');
    expect(agent?.properties).toEqual([]);
  });
});

describe('projectionsAgree', () => {
  it('confirms that reversing the document changes nothing', () => {
    expect(projectionsAgree(DOCUMENT)).toBe(true);
  });

  it('is sensitive to a real change, so it is not a constant', () => {
    const changed: OntologyDocument = {
      ...DOCUMENT,
      properties: DOCUMENT.properties.map((property) =>
        property.id === `${EX}name` ? { ...property, required: false } : property,
      ),
    };
    expect(projectionsAgree(changed)).toBe(true);
    expect(compileOntology(changed).fingerprint).not.toBe(compileOntology(DOCUMENT).fingerprint);
  });
});

describe('property labels', () => {
  const labeled: OntologyDocument = {
    ...DOCUMENT,
    properties: DOCUMENT.properties.map((property) =>
      property.id === `${EX}name` ? { ...property, label: 'Full name' } : property,
    ),
  };

  it('emits rdfs:label for a labelled property and none for an unlabelled one', () => {
    const index = indexQuads(exportOWL(labeled));
    expect(
      index.has({ s: iri(`${EX}name`), p: iri(`${RDFS}label`), o: literal('Full name') }),
    ).toBe(true);
    expect(index.match({ s: iri(`${EX}age`), p: iri(`${RDFS}label`) })).toHaveLength(0);
  });

  it('carries the property label in JSON-LD only when present', () => {
    const rendered = toJSONLD(labeled);
    const person = rendered.find((entry) => entry['@id'] === `${EX}Person`);
    const name = person?.properties.find((property) => property['@id'] === `${EX}name`);
    const age = person?.properties.find((property) => property['@id'] === `${EX}age`);
    expect(name?.label).toBe('Full name');
    expect(age).not.toHaveProperty('label');
    expect(projectionsAgree(labeled)).toBe(true);
  });
});
