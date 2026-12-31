/**
 * Importing an ontology from an RDF or OWL upload: the triple labels the registry emits are mapped
 * onto the reasoning document, unsupported axioms and incomplete properties are counted rather
 * than hidden, and every refusal (undecodable syntax, partial decode, non-triple format, graph
 * without a class) is named. The tests also prove the mapped document is one the reasoner accepts
 * and that the import is deterministic across statement order and syntaxes.
 */
import { describe, expect, it } from 'vitest';

import { readOntologySource } from '../ontology-source.js';
import { reasonOntology } from '../reasoning.js';

const encoder = new TextEncoder();

const TURTLE = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Animals a owl:Ontology .
ex:Animal a owl:Class .
ex:Dog a owl:Class ; rdfs:subClassOf ex:Animal .
ex:Owner a owl:Class ; rdfs:subClassOf ex:Agent .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Animal ; rdfs:range xsd:string .
ex:hasPet a owl:ObjectProperty ; rdfs:domain ex:Owner ; rdfs:range ex:Dog .
ex:loose a owl:ObjectProperty ; rdfs:domain ex:Owner .
`;

const RDFXML = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
         xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
         xmlns:owl="http://www.w3.org/2002/07/owl#">
  <owl:Class rdf:about="http://example.org/Dog">
    <rdfs:subClassOf rdf:resource="http://example.org/Animal"/>
  </owl:Class>
  <owl:Class rdf:about="http://example.org/Animal"/>
</rdf:RDF>
`;

const JSONLD = JSON.stringify({
  '@context': {
    ex: 'http://example.org/',
    owl: 'http://www.w3.org/2002/07/owl#',
    rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  },
  '@graph': [
    { '@id': 'ex:Dog', '@type': 'owl:Class', 'rdfs:subClassOf': { '@id': 'ex:Animal' } },
    { '@id': 'ex:Animal', '@type': 'owl:Class' },
  ],
});

const FUNCTIONAL = `Prefix(:=<http://example.org/>)
Prefix(owl:=<http://www.w3.org/2002/07/owl#>)
Prefix(rdfs:=<http://www.w3.org/2000/01/rdf-schema#>)
Ontology(<http://example.org/animals>
 Declaration(Class(:Animal))
 Declaration(Class(:Dog))
 SubClassOf(:Dog :Animal)
 Declaration(ObjectProperty(:hasPet))
 ObjectPropertyDomain(:hasPet :Dog)
 ObjectPropertyRange(:hasPet :Animal)
)
`;

const NTRIlPLES = `<http://example.org/Dog> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://www.w3.org/2002/07/owl#Class> .
<http://example.org/Dog> <http://www.w3.org/2000/01/rdf-schema#subClassOf> <http://example.org/Animal> .
`;

describe('readOntologySource', () => {
  it('maps a Turtle ontology onto the reasoning document and counts the dropped property', async () => {
    const reading = await readOntologySource('animals.ttl', encoder.encode(TURTLE));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('turtle');
    expect(reading.triples).toBe(14);
    expect(reading.ignored).toBe(0);
    expect(reading.droppedProperties).toBe(1);
    expect(reading.document).toEqual({
      id: 'http://example.org/Animals',
      classes: [
        { id: 'http://example.org/Animal' },
        { id: 'http://example.org/Dog', subClassOf: ['http://example.org/Animal'] },
        { id: 'http://example.org/Owner', subClassOf: ['http://example.org/Agent'] },
      ],
      properties: [
        {
          id: 'http://example.org/hasPet',
          kind: 'object',
          domain: 'http://example.org/Owner',
          range: 'http://example.org/Dog',
        },
        {
          id: 'http://example.org/name',
          kind: 'datatype',
          domain: 'http://example.org/Animal',
          range: 'http://www.w3.org/2001/XMLSchema#string',
        },
      ],
    });
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.undeclared).toEqual(['http://example.org/Agent']);
    expect(reasoning.classes.find((entry) => entry.id === 'http://example.org/Dog')).toEqual({
      id: 'http://example.org/Dog',
      ancestors: ['http://example.org/Animal'],
      inherited: ['http://example.org/name'],
      equivalents: [],
    });
  });

  it('names a document without an owl:Ontology subject after the file stem', async () => {
    const reading = await readOntologySource('/tmp/vocab/animals.owl', encoder.encode(RDFXML));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('rdfxml');
    expect(reading.document.id).toBe('animals');
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/Animal' },
      { id: 'http://example.org/Dog', subClassOf: ['http://example.org/Animal'] },
    ]);
  });

  it('names a document after the whole file name when it has no extension', async () => {
    const reading = await readOntologySource(
      'animals',
      encoder.encode(
        `@prefix ex: <http://example.org/> .\n@prefix owl: <http://www.w3.org/2002/07/owl#> .\nex:Animal a owl:Class .\n`,
      ),
    );
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('turtle');
    expect(reading.document.id).toBe('animals');
  });

  it('reads every triple syntax the registry decodes without a syntax-specific branch', async () => {
    const cases = [
      ['animals.jsonld', JSONLD, 'jsonld'],
      ['animals.ofn', FUNCTIONAL, 'owl-functional'],
      ['animals.nt', NTRIlPLES, 'ntriples'],
    ] as const;
    for (const [fileName, text, formatId] of cases) {
      const reading = await readOntologySource(fileName, encoder.encode(text));
      expect(reading.ok).toBe(true);
      if (!reading.ok) continue;
      expect(reading.formatId).toBe(formatId);
      expect(reading.document.classes.map((entry) => entry.id)).toContain('http://example.org/Dog');
    }
  });

  it('sorts classes and parents so statement order does not change the document', async () => {
    const forward = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Dog a owl:Class ; rdfs:subClassOf ex:Animal, ex:Agent .
ex:Animal a owl:Class .
`;
    const reversed = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Animal a owl:Class .
ex:Dog a owl:Class ; rdfs:subClassOf ex:Agent, ex:Animal .
`;
    const first = await readOntologySource('same.ttl', encoder.encode(forward));
    const second = await readOntologySource('same.ttl', encoder.encode(reversed));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.document).toEqual(second.document);
    expect(first.document.classes).toEqual([
      { id: 'http://example.org/Animal' },
      {
        id: 'http://example.org/Dog',
        subClassOf: ['http://example.org/Agent', 'http://example.org/Animal'],
      },
    ]);
  });

  it('counts ignored axioms and properties without exactly one domain and range', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Dog a owl:Class ; rdfs:label "Dog" .
ex:rex a ex:Dog .
ex:two a owl:ObjectProperty ; rdfs:domain ex:Dog, ex:Cat ; rdfs:range ex:Dog .
ex:bare a owl:DatatypeProperty .
`;
    const reading = await readOntologySource('counted.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(2);
    expect(reading.droppedProperties).toBe(2);
    expect(reading.document.properties).toEqual([]);
    expect(reading.document.classes).toEqual([{ id: 'http://example.org/Dog' }]);
  });

  it('counts the axiom forms the mapping refuses to guess at', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:First a owl:Ontology .
ex:Second a owl:Ontology .
ex:Legacy a rdfs:Class .
ex:hasName a owl:DatatypeProperty .
ex:hasName a owl:DatatypeProperty .
ex:hasName a owl:ObjectProperty .
ex:hasName rdfs:domain ex:Legacy ; rdfs:range ex:Legacy .
ex:Bad a "literal" .
[ a owl:Class ] rdfs:subClassOf ex:Legacy .
ex:Dog a owl:Class ; rdfs:subClassOf [ a owl:Restriction ] .
ex:owner a owl:ObjectProperty ; rdfs:domain [ ] ; rdfs:range ex:Dog .
`;
    const reading = await readOntologySource('forms.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.document.id).toBe('http://example.org/First');
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/Dog' },
      { id: 'http://example.org/Legacy' },
    ]);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/hasName',
        kind: 'datatype',
        domain: 'http://example.org/Legacy',
        range: 'http://example.org/Legacy',
      },
    ]);
    expect(reading.droppedProperties).toBe(1);
    expect(reading.ignored).toBeGreaterThan(0);
  });

  it('maps equivalentClass, disjointWith and subPropertyOf onto the document and reasoner', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:Human a owl:Class ; owl:equivalentClass ex:Person .
ex:Alien a owl:Class ; owl:disjointWith ex:Human ; rdfs:subClassOf ex:Being, ex:Person .
ex:Being a owl:Class .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:fullName a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string ; rdfs:subPropertyOf ex:name .
`;
    const reading = await readOntologySource('axioms.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(15);
    expect(reading.ignored).toBe(0);
    expect(reading.droppedProperties).toBe(0);
    expect(reading.document).toEqual({
      id: 'axioms',
      classes: [
        {
          id: 'http://example.org/Alien',
          subClassOf: ['http://example.org/Being', 'http://example.org/Person'],
          disjointWith: ['http://example.org/Human'],
        },
        { id: 'http://example.org/Being' },
        {
          id: 'http://example.org/Human',
          equivalentClass: ['http://example.org/Person'],
          disjointWith: ['http://example.org/Alien'],
        },
        { id: 'http://example.org/Person', equivalentClass: ['http://example.org/Human'] },
      ],
      properties: [
        {
          id: 'http://example.org/fullName',
          kind: 'datatype',
          domain: 'http://example.org/Person',
          range: 'http://www.w3.org/2001/XMLSchema#string',
          subPropertyOf: ['http://example.org/name'],
        },
        {
          id: 'http://example.org/name',
          kind: 'datatype',
          domain: 'http://example.org/Person',
          range: 'http://www.w3.org/2001/XMLSchema#string',
        },
      ],
    });
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.contradictions).toEqual([
      {
        class: 'http://example.org/Alien',
        disjoint: ['http://example.org/Alien', 'http://example.org/Human'],
      },
    ]);
    expect(reasoning.classes.find((entry) => entry.id === 'http://example.org/Alien')).toEqual({
      id: 'http://example.org/Alien',
      ancestors: [
        'http://example.org/Being',
        'http://example.org/Human',
        'http://example.org/Person',
      ],
      inherited: ['http://example.org/fullName', 'http://example.org/name'],
      equivalents: [],
    });
    expect(
      reasoning.properties.find((property) => property.id === 'http://example.org/fullName')
        ?.superProperties,
    ).toEqual(['http://example.org/name']);
  });

  it('expands an owl:AllDisjointClasses list into pairwise disjointness and the same contradictions', async () => {
    const turtle = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Animal a owl:Class .
ex:Plant a owl:Class .
ex:Hybrid a owl:Class ; rdfs:subClassOf ex:Plant, ex:Animal .
[ a owl:AllDisjointClasses ; owl:members ( ex:Plant ex:Animal ) ] .
`;
    const reading = await readOntologySource('disjoint.ttl', encoder.encode(turtle));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(11);
    expect(reading.ignored).toBe(0);
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/Animal', disjointWith: ['http://example.org/Plant'] },
      {
        id: 'http://example.org/Hybrid',
        subClassOf: ['http://example.org/Animal', 'http://example.org/Plant'],
      },
      { id: 'http://example.org/Plant', disjointWith: ['http://example.org/Animal'] },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.contradictions).toEqual([
      {
        class: 'http://example.org/Hybrid',
        disjoint: ['http://example.org/Animal', 'http://example.org/Plant'],
      },
    ]);

    const rdfxml = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
         xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
         xmlns:owl="http://www.w3.org/2002/07/owl#">
  <owl:Class rdf:about="http://example.org/Animal"/>
  <owl:Class rdf:about="http://example.org/Plant"/>
  <owl:Class rdf:about="http://example.org/Hybrid">
    <rdfs:subClassOf rdf:resource="http://example.org/Animal"/>
    <rdfs:subClassOf rdf:resource="http://example.org/Plant"/>
  </owl:Class>
  <owl:AllDisjointClasses>
    <owl:members rdf:parseType="Collection">
      <owl:Class rdf:about="http://example.org/Animal"/>
      <owl:Class rdf:about="http://example.org/Plant"/>
    </owl:members>
  </owl:AllDisjointClasses>
</rdf:RDF>
`;
    const same = await readOntologySource('disjoint.rdf', encoder.encode(rdfxml));
    expect(same.ok).toBe(true);
    if (!same.ok) return;
    expect(same.ignored).toBe(0);
    expect(same.document).toEqual(reading.document);
  });

  it('keeps dangling, looping and anonymous disjointness lists out of the document', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
ex:A a owl:Class .
ex:B a owl:Class .
_:loop a owl:AllDisjointClasses ; owl:members _:node .
_:node rdf:first ex:A ; rdf:rest _:node .
_:dangling a owl:AllDisjointClasses ; owl:members _:broken .
_:broken rdf:first ex:B .
`;
    const reading = await readOntologySource('broken-lists.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(9);
    expect(reading.ignored).toBe(7);
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/A' },
      { id: 'http://example.org/B' },
    ]);

    const mixed = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
[ a owl:AllDisjointClasses, owl:NamedIndividual ; rdfs:label "pair" ;
  owl:members ( ex:A [ a owl:Restriction ] ) ] .
`;
    const partial = await readOntologySource('mixed.ttl', encoder.encode(mixed));
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.ignored).toBe(3);
    expect(partial.document.classes).toEqual([{ id: 'http://example.org/A' }]);
  });

  it('refuses an undecodable format, a partial decode, a non-triple upload and a classless graph', async () => {
    const unknown = await readOntologySource('notes.txt', encoder.encode('hello'));
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.refusals[0]?.reason).toBe('no-detector');

    const partial = await readOntologySource(
      'broken.ttl',
      encoder.encode(
        `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
ex:A a owl:Class .
ex:B ex:c .
ex:D a owl:Class .
`,
      ),
    );
    expect(partial.ok).toBe(false);
    if (partial.ok) return;
    expect(partial.refusals).toEqual([
      { reason: 'decode-failed', detail: 'turtle: expected an object at code point 113' },
    ]);

    const markdown = await readOntologySource(
      'notes.md',
      encoder.encode('# Notes\n\nNo triples here.\n'),
    );
    expect(markdown.ok).toBe(false);
    if (markdown.ok) return;
    expect(markdown.refusals[0]?.reason).toBe('no-triples');
    expect(markdown.refusals[0]?.detail).toContain('decoded as markdown');

    const classless = await readOntologySource(
      'data.ttl',
      encoder.encode(
        `@prefix ex: <http://example.org/> .\n@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\nex:a rdfs:label "alpha" .\n`,
      ),
    );
    expect(classless.ok).toBe(false);
    if (classless.ok) return;
    expect(classless.refusals[0]?.reason).toBe('no-classes');
  });
});
