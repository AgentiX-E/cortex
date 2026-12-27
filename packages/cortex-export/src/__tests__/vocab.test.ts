import { describe, expect, it } from 'vitest';
import { exportKnowledge, ExportError, type ShaclInput, type SkosInput } from '../index.js';

const EX = 'http://example.org/';
const SKOS = 'http://www.w3.org/2004/02/skos/core#';
const SH = 'http://www.w3.org/ns/shacl#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

describe('SKOS export', () => {
  const scheme: SkosInput = {
    kind: 'skos',
    language: 'EN',
    scheme: { iri: `${EX}scheme`, title: 'Topics', description: 'A small scheme' },
    concepts: [
      {
        iri: `${EX}animals`,
        prefLabel: 'Animals',
        altLabels: ['Fauna'],
        notation: '01',
        definition: 'Living creatures',
        related: [`${EX}plants`],
      },
      { iri: `${EX}cats`, prefLabel: 'Cats', broader: [`${EX}animals`] },
    ],
  };

  it('writes a scheme, concepts, labels and broader relations as compact Turtle', () => {
    const artifact = exportKnowledge(scheme, 'skos');
    expect(artifact.mediaType).toBe('text/turtle');
    expect(artifact.extension).toBe('ttl');
    const text = artifact.text;
    expect(text).toContain('@prefix skos: <http://www.w3.org/2004/02/skos/core#> .');
    expect(text).toContain(`<${EX}scheme> a skos:ConceptScheme`);
    expect(text).toContain('skos:prefLabel "Topics"@en');
    expect(text).toContain('skos:definition "A small scheme"@en');
    expect(text).toContain(`skos:hasTopConcept <${EX}animals>`);
    expect(text).not.toContain(`skos:hasTopConcept <${EX}cats>`);
    expect(text).toContain(`<${EX}animals> a skos:Concept`);
    expect(text).toContain(`skos:inScheme <${EX}scheme>`);
    expect(text).toContain('skos:altLabel "Fauna"@en');
    expect(text).toContain('skos:notation "01"');
    expect(text).toContain('skos:related <http://example.org/plants>');
    expect(text).toContain(`<${EX}cats> a skos:Concept`);
    expect(text).toContain(`skos:broader <${EX}animals>`);
  });

  it('writes plain literals when no language is given and a bare scheme when fields are absent', () => {
    const artifact = exportKnowledge(
      {
        kind: 'skos',
        scheme: { iri: `${EX}s` },
        concepts: [{ iri: `${EX}c`, prefLabel: 'Cat' }],
      },
      'skos',
    );
    expect(artifact.text).toContain('skos:prefLabel "Cat"');
    expect(artifact.text).not.toContain('skos:prefLabel "Cat"@');
    expect(artifact.text).not.toContain('skos:definition');
    expect(artifact.text).toContain(`skos:hasTopConcept <${EX}c>`);
  });

  it('refuses a non-skos input', () => {
    expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'skos')).toThrow(
      'the skos exporter reads a skos input, got "table"',
    );
    try {
      exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'skos');
    } catch (error) {
      expect((error as ExportError).code).toBe('input-mismatch');
    }
  });
});

describe('SHACL export', () => {
  const shapes: ShaclInput = {
    kind: 'shacl',
    shapes: [
      {
        iri: `${EX}PersonShape`,
        targetClass: `${EX}Person`,
        nodeKind: 'BlankNodeOrIRI',
        properties: [
          {
            path: `${EX}name`,
            name: 'name',
            datatype: `${XSD}string`,
            nodeKind: 'Literal',
            minCount: 1,
            maxCount: 1,
            pattern: '^[A-Z].*',
          },
          { path: `${EX}friend`, classIri: `${EX}Person`, minCount: 0 },
        ],
      },
      { iri: `${EX}NodeShape`, targetNode: `${EX}alice` },
    ],
  };

  it('writes node shapes, targets, property constraints and skips a zero minCount', () => {
    const artifact = exportKnowledge(shapes, 'shacl');
    expect(artifact.mediaType).toBe('text/turtle');
    const text = artifact.text;
    expect(text).toContain('@prefix sh: <http://www.w3.org/ns/shacl#> .');
    expect(text).toContain(`<${EX}PersonShape> a sh:NodeShape`);
    expect(text).toContain(`sh:targetClass <${EX}Person>`);
    expect(text).toContain(`sh:targetNode <${EX}alice>`);
    expect(text).toContain('sh:nodeKind sh:BlankNodeOrIRI');
    expect(text).toContain('sh:nodeKind sh:Literal');
    expect(text).toContain('sh:datatype xsd:string');
    expect(text).toContain('sh:class <http://example.org/Person>');
    expect(text).toContain('sh:minCount 1');
    expect(text).toContain('sh:maxCount 1');
    expect(text).toContain('sh:pattern "^[A-Z].*"');
    expect(text).toContain('sh:name "name"');
    expect(text).toContain(`sh:path <${EX}name>`);
    expect(text.match(/sh:minCount/g)).toHaveLength(1);
  });

  it('writes a shape without properties and without targets', () => {
    const artifact = exportKnowledge({ kind: 'shacl', shapes: [{ iri: `${EX}Bare` }] }, 'shacl');
    expect(artifact.text).toContain(`<${EX}Bare> a sh:NodeShape .`);
    expect(artifact.text).not.toContain('sh:property');
  });

  it('refuses a non-shacl input', () => {
    expect(() => exportKnowledge({ kind: 'graph', quads: [] }, 'shacl')).toThrow(
      'the shacl exporter reads a shacl input, got "graph"',
    );
    expect(() => exportKnowledge({ kind: 'graph', quads: [] }, 'shacl')).toThrow(ExportError);
  });
});

describe('SKOS vocabulary prefix', () => {
  it('is the W3C SKOS namespace', () => {
    expect(SKOS).toBe('http://www.w3.org/2004/02/skos/core#');
    expect(SH).toBe('http://www.w3.org/ns/shacl#');
  });
});
