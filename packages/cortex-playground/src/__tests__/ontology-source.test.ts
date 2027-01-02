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
    expect(reading.ignored).toBe(1);
    expect(reading.droppedProperties).toBe(2);
    expect(reading.document.properties).toEqual([]);
    expect(reading.document.classes).toEqual([{ id: 'http://example.org/Dog' }]);
    expect(reading.individuals).toBe(1);
    expect(reading.document.individuals).toEqual([
      { id: 'http://example.org/rex', types: ['http://example.org/Dog'] },
    ]);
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

describe('readOntologySource class expressions', () => {
  const EXPRESSIONS = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:B a owl:Class .
ex:C a owl:Class .
ex:Parent a owl:Class .
ex:Pet a owl:Class ; owl:equivalentClass [ a owl:Class ; owl:intersectionOf ( ex:A ex:B ) ] ; rdfs:subClassOf ex:Parent .
ex:NotB a owl:Class ; owl:equivalentClass [ owl:complementOf ex:B ] .
ex:Nested a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:C [ owl:unionOf ( ex:A ex:B ) ] ) ] .
`;

  it('maps intersection, union and complement expressions onto the reasoning document', async () => {
    const reading = await readOntologySource('expressions.ttl', encoder.encode(EXPRESSIONS));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.formatId).toBe('turtle');
    expect(reading.triples).toBe(28);
    expect(reading.ignored).toBe(0);
    expect(reading.expressions).toBe(4);
    expect(reading.document.expressions).toEqual([
      {
        id: 'expr:complement(http://example.org/B)',
        kind: 'complement',
        of: ['http://example.org/B'],
        equivalentClass: ['http://example.org/NotB'],
      },
      {
        id: 'expr:intersection(expr:union(http://example.org/A, http://example.org/B), http://example.org/C)',
        kind: 'intersection',
        of: ['expr:union(http://example.org/A, http://example.org/B)', 'http://example.org/C'],
        equivalentClass: ['http://example.org/Nested'],
      },
      {
        id: 'expr:intersection(http://example.org/A, http://example.org/B)',
        kind: 'intersection',
        of: ['http://example.org/A', 'http://example.org/B'],
        equivalentClass: ['http://example.org/Pet'],
      },
      {
        id: 'expr:union(http://example.org/A, http://example.org/B)',
        kind: 'union',
        of: ['http://example.org/A', 'http://example.org/B'],
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.expressionCount).toBe(4);
    const byId = new Map(reasoning.classes.map((entry) => [entry.id, entry]));
    expect(byId.get('http://example.org/Pet')).toEqual({
      id: 'http://example.org/Pet',
      ancestors: ['http://example.org/A', 'http://example.org/B', 'http://example.org/Parent'],
      inherited: [],
      equivalents: [],
      definitions: ['(http://example.org/A ⊓ http://example.org/B)'],
    });
    expect(byId.get('http://example.org/Nested')?.definitions).toEqual([
      '((http://example.org/A ⊔ http://example.org/B) ⊓ http://example.org/C)',
    ]);
    expect(byId.get('http://example.org/NotB')?.definitions).toEqual(['¬http://example.org/B']);
    expect(reasoning.undeclared).toEqual([]);
  });

  it('gives the same expression document whatever the operand order and statement order', async () => {
    const forward = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
ex:A a owl:Class .
ex:B a owl:Class .
ex:Pet a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:A ex:B ) ] .
`;
    const reversed = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
ex:Pet a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:B ex:A ) ] .
ex:B a owl:Class .
ex:A a owl:Class .
`;
    const first = await readOntologySource('order.ttl', encoder.encode(forward));
    const second = await readOntologySource('order.ttl', encoder.encode(reversed));
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.ignored).toBe(0);
    expect(second.ignored).toBe(0);
    expect(first.document).toEqual(second.document);
    expect(first.document.expressions).toEqual([
      {
        id: 'expr:intersection(http://example.org/A, http://example.org/B)',
        kind: 'intersection',
        of: ['http://example.org/A', 'http://example.org/B'],
        equivalentClass: ['http://example.org/Pet'],
      },
    ]);
  });

  it('maps expressions from OWL Functional, RDF/XML and expression-side axioms', async () => {
    const functional = `Prefix(:=<http://example.org/>)
Prefix(owl:=<http://www.w3.org/2002/07/owl#>)
Ontology(<http://example.org/expr>
 Declaration(Class(:A))
 Declaration(Class(:B))
 Declaration(Class(:Pet))
 EquivalentClasses(:Pet ObjectIntersectionOf(:A :B))
 SubClassOf(:Pet ObjectUnionOf(:A :B))
)
`;
    const parsed = await readOntologySource('expressions.ofn', encoder.encode(functional));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.formatId).toBe('owl-functional');
    expect(parsed.ignored).toBe(0);
    expect(parsed.expressions).toBe(2);
    expect(parsed.document.classes).toEqual([
      { id: 'http://example.org/A' },
      { id: 'http://example.org/B' },
      {
        id: 'http://example.org/Pet',
        subClassOf: ['expr:union(http://example.org/A, http://example.org/B)'],
      },
    ]);
    expect(parsed.document.expressions).toEqual([
      {
        id: 'expr:intersection(http://example.org/A, http://example.org/B)',
        kind: 'intersection',
        of: ['http://example.org/A', 'http://example.org/B'],
        equivalentClass: ['http://example.org/Pet'],
      },
      {
        id: 'expr:union(http://example.org/A, http://example.org/B)',
        kind: 'union',
        of: ['http://example.org/A', 'http://example.org/B'],
      },
    ]);

    const rdfxml = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
         xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#"
         xmlns:owl="http://www.w3.org/2002/07/owl#">
  <owl:Class rdf:about="http://example.org/A"/>
  <owl:Class rdf:about="http://example.org/B"/>
  <owl:Class rdf:about="http://example.org/Pet">
    <owl:equivalentClass>
      <owl:Class>
        <owl:intersectionOf rdf:parseType="Collection">
          <owl:Class rdf:about="http://example.org/A"/>
          <owl:Class rdf:about="http://example.org/B"/>
        </owl:intersectionOf>
      </owl:Class>
    </owl:equivalentClass>
  </owl:Class>
</rdf:RDF>
`;
    const fromXml = await readOntologySource('expressions.rdf', encoder.encode(rdfxml));
    expect(fromXml.ok).toBe(true);
    if (!fromXml.ok) return;
    expect(fromXml.formatId).toBe('rdfxml');
    expect(fromXml.ignored).toBe(0);
    expect(fromXml.expressions).toBe(1);

    const expressionSide = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:B a owl:Class .
ex:Special a owl:Class .
[ a owl:Class ; owl:unionOf ( ex:A ex:B ) ; owl:equivalentClass ex:Special ; rdfs:subClassOf ex:A ] .
`;
    const axiom = await readOntologySource('axioms.ttl', encoder.encode(expressionSide));
    expect(axiom.ok).toBe(true);
    if (!axiom.ok) return;
    expect(axiom.ignored).toBe(0);
    expect(axiom.document.classes).toEqual([
      { id: 'http://example.org/A' },
      { id: 'http://example.org/B' },
      { id: 'http://example.org/Special' },
    ]);
    expect(axiom.document.expressions).toEqual([
      {
        id: 'expr:union(http://example.org/A, http://example.org/B)',
        kind: 'union',
        of: ['http://example.org/A', 'http://example.org/B'],
        equivalentClass: ['http://example.org/Special'],
        subClassOf: ['http://example.org/A'],
      },
    ]);
  });

  it('keeps looping lists, restriction operands and literal complements out of the document', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
ex:A a owl:Class .
ex:Broken a owl:Class ; owl:equivalentClass [ owl:intersectionOf _:loop ] .
_:loop rdf:first ex:A ; rdf:rest _:loop .
ex:WithRestr a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:A [ a owl:Restriction ] ) ] .
ex:NotLit a owl:Class ; owl:equivalentClass [ owl:complementOf "x" ] .
ex:A owl:disjointWith [ a owl:Restriction ] .
ex:Valid a owl:Class ; owl:equivalentClass [ owl:unionOf ( ex:A ) ] .
`;
    const reading = await readOntologySource('bad-expressions.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.expressions).toBe(1);
    expect(reading.ignored).toBeGreaterThan(0);
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/A' },
      { id: 'http://example.org/Broken' },
      { id: 'http://example.org/NotLit' },
      { id: 'http://example.org/Valid' },
      { id: 'http://example.org/WithRestr' },
    ]);
    expect(reading.document.expressions).toEqual([
      {
        id: 'expr:union(http://example.org/A)',
        kind: 'union',
        of: ['http://example.org/A'],
        equivalentClass: ['http://example.org/Valid'],
      },
    ]);
  });

  it('reads a complement of a nested expression and reasons over its definition', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
ex:A a owl:Class .
ex:B a owl:Class .
ex:NotUnion a owl:Class ; owl:equivalentClass [ owl:complementOf [ owl:unionOf ( ex:A ex:B ) ] ] .
`;
    const reading = await readOntologySource('nested.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(0);
    expect(reading.expressions).toBe(2);
    expect(reading.document.expressions).toEqual([
      {
        id: 'expr:complement(expr:union(http://example.org/A, http://example.org/B))',
        kind: 'complement',
        of: ['expr:union(http://example.org/A, http://example.org/B)'],
        equivalentClass: ['http://example.org/NotUnion'],
      },
      {
        id: 'expr:union(http://example.org/A, http://example.org/B)',
        kind: 'union',
        of: ['http://example.org/A', 'http://example.org/B'],
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(
      reasoning.classes.find((entry) => entry.id === 'http://example.org/NotUnion')?.definitions,
    ).toEqual(['¬(http://example.org/A ⊔ http://example.org/B)']);
  });
});

describe('readOntologySource property chains and individuals', () => {
  it('maps a property chain list and individual assertions onto the reasoning document', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Family a owl:Ontology .
ex:Person a owl:Class .
ex:Parent a owl:Class ; rdfs:subClassOf ex:Person .
ex:parentOf a owl:ObjectProperty ; rdfs:domain ex:Parent ; rdfs:range ex:Person ; rdfs:subPropertyOf ex:relativeOf .
ex:relativeOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:grandparentOf a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:propertyChainAxiom ( ex:parentOf ex:parentOf ) .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:alice a owl:NamedIndividual , ex:Parent ; ex:parentOf ex:bob ; ex:name "Alice" .
ex:bob a ex:Parent ; ex:parentOf ex:carol .
ex:carol a ex:Person .
`;
    const reading = await readOntologySource('family.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.individuals).toBe(3);
    expect(reading.expressions).toBe(0);
    expect(reading.droppedProperties).toBe(0);
    expect(reading.ignored).toBe(0);
    expect(reading.document).toEqual({
      id: 'http://example.org/Family',
      classes: [
        { id: 'http://example.org/Parent', subClassOf: ['http://example.org/Person'] },
        { id: 'http://example.org/Person' },
      ],
      properties: [
        {
          id: 'http://example.org/grandparentOf',
          kind: 'object',
          domain: 'http://example.org/Person',
          range: 'http://example.org/Person',
          chain: ['http://example.org/parentOf', 'http://example.org/parentOf'],
        },
        {
          id: 'http://example.org/name',
          kind: 'datatype',
          domain: 'http://example.org/Person',
          range: 'http://www.w3.org/2001/XMLSchema#string',
        },
        {
          id: 'http://example.org/parentOf',
          kind: 'object',
          domain: 'http://example.org/Parent',
          range: 'http://example.org/Person',
          subPropertyOf: ['http://example.org/relativeOf'],
        },
        {
          id: 'http://example.org/relativeOf',
          kind: 'object',
          domain: 'http://example.org/Person',
          range: 'http://example.org/Person',
        },
      ],
      individuals: [
        {
          id: 'http://example.org/alice',
          types: ['http://example.org/Parent'],
          facts: [{ property: 'http://example.org/parentOf', object: 'http://example.org/bob' }],
          literalFacts: [{ property: 'http://example.org/name', value: 'Alice' }],
        },
        {
          id: 'http://example.org/bob',
          types: ['http://example.org/Parent'],
          facts: [{ property: 'http://example.org/parentOf', object: 'http://example.org/carol' }],
        },
        { id: 'http://example.org/carol', types: ['http://example.org/Person'] },
      ],
    });
    const reasoning = reasonOntology(reading.document);
    const alice = reasoning.individuals.find((entry) => entry.id === 'http://example.org/alice');
    expect(alice?.types).toEqual(['http://example.org/Parent', 'http://example.org/Person']);
    expect(alice?.facts).toEqual([
      {
        property: 'http://example.org/grandparentOf',
        object: 'http://example.org/carol',
      },
      {
        property: 'http://example.org/parentOf',
        object: 'http://example.org/bob',
      },
      {
        property: 'http://example.org/relativeOf',
        object: 'http://example.org/bob',
      },
    ]);
    expect(alice?.inferredFacts).toEqual([
      {
        property: 'http://example.org/grandparentOf',
        object: 'http://example.org/carol',
      },
      {
        property: 'http://example.org/relativeOf',
        object: 'http://example.org/bob',
      },
    ]);
  });

  it('leaves dropped-property assertions, ambiguous chains and literal values in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:T a owl:Class .
ex:loose a owl:ObjectProperty ; rdfs:domain ex:T .
ex:p a owl:ObjectProperty ; rdfs:domain ex:T ; rdfs:range ex:T .
ex:q a owl:ObjectProperty ; rdfs:domain ex:T ; rdfs:range ex:T .
ex:r a owl:ObjectProperty ; rdfs:domain ex:T ; rdfs:range ex:T ;
  owl:propertyChainAxiom ( ex:p ex:q ) , ( ex:q ex:p ) .
ex:x a ex:T ; ex:p ex:y ; ex:loose ex:z ; ex:label "text" .
ex:y a owl:NamedIndividual .
`;
    const reading = await readOntologySource('mixed.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.droppedProperties).toBe(1);
    expect(reading.individuals).toBe(2);
    expect(reading.ignored).toBe(12);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/p',
        kind: 'object',
        domain: 'http://example.org/T',
        range: 'http://example.org/T',
      },
      {
        id: 'http://example.org/q',
        kind: 'object',
        domain: 'http://example.org/T',
        range: 'http://example.org/T',
      },
      {
        id: 'http://example.org/r',
        kind: 'object',
        domain: 'http://example.org/T',
        range: 'http://example.org/T',
      },
    ]);
    expect(reading.document.individuals).toEqual([
      {
        id: 'http://example.org/x',
        types: ['http://example.org/T'],
        facts: [{ property: 'http://example.org/p', object: 'http://example.org/y' }],
      },
      { id: 'http://example.org/y' },
    ]);
  });

  it('leaves malformed, ambiguous and dropped-property chains unread and skips class-to-class statements', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:B a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:q a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:dropped a owl:ObjectProperty ; rdfs:domain ex:A .
ex:data a owl:DatatypeProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:droppedChain a owl:ObjectProperty ; rdfs:domain ex:A ; owl:propertyChainAxiom ( ex:p ex:q ) .
ex:dataChain a owl:DatatypeProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom ( ex:p ex:q ) .
ex:single a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom ( ex:p ) .
ex:dangling a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom _:broken .
_:broken rdf:first ex:p .
ex:badMember a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom ( ex:p ex:data ) .
ex:badBlank a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom ( ex:p [ ] ) .
ex:badUnknown a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom ( ex:p ex:ghost ) .
ex:badDropped a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyChainAxiom ( ex:p ex:dropped ) .
[ ] owl:propertyChainAxiom ( ex:p ex:q ) .
ex:A ex:p ex:B .
ex:x ex:p ex:y , ex:z .
ex:y a ex:A .
ex:z a owl:NamedIndividual .
`;
    const reading = await readOntologySource('chains.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(81);
    expect(reading.ignored).toBe(41);
    expect(reading.document.properties.every((property) => property.chain === undefined)).toBe(
      true,
    );
    expect(reading.document.individuals).toEqual([
      {
        id: 'http://example.org/x',
        facts: [
          { property: 'http://example.org/p', object: 'http://example.org/y' },
          { property: 'http://example.org/p', object: 'http://example.org/z' },
        ],
      },
      { id: 'http://example.org/y', types: ['http://example.org/A'] },
      { id: 'http://example.org/z' },
    ]);
  });

  it('ignores operators on named subjects, a second operator, a non-expression complement and an undeclared type', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:B a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:NamedOp a owl:Class ; owl:intersectionOf ( ex:A ex:B ) .
ex:TwoOps a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:A ex:B ) ; owl:complementOf ex:A ] .
ex:ResC a owl:Class ; owl:equivalentClass [ owl:complementOf [ a owl:Restriction ; owl:onProperty ex:p ] ] .
ex:x a ex:UnknownClass .
`;
    const reading = await readOntologySource('shapes.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(25);
    expect(reading.ignored).toBe(10);
    expect(reading.expressions).toBe(1);
    expect(reading.individuals).toBe(0);
    expect(reading.document.expressions).toEqual([
      {
        id: 'expr:intersection(http://example.org/A, http://example.org/B)',
        kind: 'intersection',
        of: ['http://example.org/A', 'http://example.org/B'],
        equivalentClass: ['http://example.org/TwoOps'],
      },
    ]);
  });

  it('reads sameAs, differentFrom and AllDifferent lists into individual equality links', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:a a ex:A ; ex:p ex:b ; owl:sameAs ex:alice .
ex:alice a owl:NamedIndividual .
ex:b owl:differentFrom ex:carol .
_:ad a owl:AllDifferent ; owl:members ( ex:b ex:carol ex:dave ) .
_:ad2 a owl:AllDifferent ; owl:distinctMembers ( ex:dave ex:erin ) .
`;
    const reading = await readOntologySource('equality.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(23);
    expect(reading.ignored).toBe(0);
    expect(reading.individuals).toBe(6);
    expect(reading.document.individuals).toEqual([
      {
        id: 'http://example.org/a',
        types: ['http://example.org/A'],
        facts: [{ property: 'http://example.org/p', object: 'http://example.org/b' }],
        sameAs: ['http://example.org/alice'],
      },
      { id: 'http://example.org/alice', sameAs: ['http://example.org/a'] },
      {
        id: 'http://example.org/b',
        differentFrom: ['http://example.org/carol', 'http://example.org/dave'],
      },
      {
        id: 'http://example.org/carol',
        differentFrom: ['http://example.org/b', 'http://example.org/dave'],
      },
      {
        id: 'http://example.org/dave',
        differentFrom: [
          'http://example.org/b',
          'http://example.org/carol',
          'http://example.org/erin',
        ],
      },
      { id: 'http://example.org/erin', differentFrom: ['http://example.org/dave'] },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.equalityClashes).toEqual([]);
    const alice = reasoning.individuals.find((entry) => entry.id === 'http://example.org/alice')!;
    expect(alice.types).toEqual(['http://example.org/A']);
    expect(alice.inferredFacts).toEqual([
      { property: 'http://example.org/p', object: 'http://example.org/b' },
    ]);
    expect(alice.sameAs).toEqual(['http://example.org/a']);
    const bob = reasoning.individuals.find((entry) => entry.id === 'http://example.org/b')!;
    expect(bob.inferredTypes).toEqual(['http://example.org/A']);
    expect(bob.differentFrom).toEqual(['http://example.org/carol', 'http://example.org/dave']);
  });

  it('leaves entity, literal, class-member and malformed equality triples in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:x a owl:NamedIndividual .
ex:A owl:sameAs ex:x .
ex:x owl:sameAs "text" .
ex:x owl:sameAs ex:A .
ex:x owl:differentFrom ex:y .
_:bad a owl:AllDifferent ; owl:members ( ex:y ex:A ) .
_:one a owl:AllDifferent ; owl:members ( ex:y ) .
_:leak owl:members ( ex:x ex:y ) .
_:dang a owl:AllDifferent ; owl:members _:missing .
`;
    const reading = await readOntologySource('bad-equality.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(26);
    expect(reading.ignored).toBe(20);
    expect(reading.individuals).toBe(2);
    expect(reading.document.individuals).toEqual([
      { id: 'http://example.org/x', differentFrom: ['http://example.org/y'] },
      { id: 'http://example.org/y', differentFrom: ['http://example.org/x'] },
    ]);
  });
});

describe('readOntologySource property characteristics and class keys', () => {
  it('reads functional and inverse functional properties and a class key, and reasons over them', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class ; owl:hasKey ( ex:email ex:org ) .
ex:email a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Mail .
ex:org a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Org .
ex:handle a owl:ObjectProperty , owl:InverseFunctionalProperty ; rdfs:domain ex:Person ; rdfs:range ex:Token .
ex:owns a owl:ObjectProperty , owl:FunctionalProperty ; rdfs:domain ex:Person ; rdfs:range ex:Car .
ex:age a owl:DatatypeProperty , owl:FunctionalProperty ; rdfs:domain ex:Person ; rdfs:range xsd:integer .
ex:alice a ex:Person ; ex:email ex:m1 ; ex:org ex:o1 ; ex:handle ex:h1 .
ex:bob a ex:Person ; ex:email ex:m1 ; ex:org ex:o1 ; ex:handle ex:h2 .
`;
    const reading = await readOntologySource('keys.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(1);
    expect(reading.droppedProperties).toBe(0);
    expect(reading.document.classes).toEqual([
      {
        id: 'http://example.org/Person',
        hasKey: ['http://example.org/email', 'http://example.org/org'],
      },
    ]);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/age',
        kind: 'datatype',
        domain: 'http://example.org/Person',
        range: 'http://www.w3.org/2001/XMLSchema#integer',
      },
      {
        id: 'http://example.org/email',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Mail',
      },
      {
        id: 'http://example.org/handle',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Token',
        inverseFunctional: true,
      },
      {
        id: 'http://example.org/org',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Org',
      },
      {
        id: 'http://example.org/owns',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Car',
        functional: true,
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.inferredEqualities).toEqual([
      {
        rule: 'prp-key',
        via: 'http://example.org/Person',
        individuals: ['http://example.org/alice', 'http://example.org/bob'],
      },
    ]);
    const alice = reasoning.individuals.find((entry) => entry.id === 'http://example.org/alice')!;
    expect(alice.sameAs).toEqual(['http://example.org/bob']);
  });

  it('leaves malformed characteristic and key axioms in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:A a owl:Class ; owl:hasKey ( ex:p ) ; owl:hasKey ( ex:q ) .
ex:B a owl:Class ; owl:hasKey ( ex:d ) .
ex:C a owl:Class ; owl:hasKey () .
ex:D a owl:Class ; owl:hasKey _:missing .
_:node owl:hasKey ( ex:p ) .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:q a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:d a owl:DatatypeProperty , owl:FunctionalProperty ; rdfs:domain ex:B ; rdfs:range xsd:string .
ex:loose a owl:ObjectProperty , owl:FunctionalProperty ; rdfs:domain ex:A .
`;
    const reading = await readOntologySource('bad-keys.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.droppedProperties).toBe(1);
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/A' },
      { id: 'http://example.org/B' },
      { id: 'http://example.org/C' },
      { id: 'http://example.org/D' },
    ]);
    expect(reading.document.properties.map((property) => property.id)).toEqual([
      'http://example.org/d',
      'http://example.org/p',
      'http://example.org/q',
    ]);
    expect(reading.document.properties.every((property) => property.functional === undefined)).toBe(
      true,
    );
  });
});

describe('readOntologySource inverse properties and disjoint properties', () => {
  it('reads owl:inverseOf, owl:propertyDisjointWith and owl:AllDisjointProperties and reasons over them', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:Place a owl:Class .
ex:parent a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:inverseOf ex:child .
ex:child a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:friend a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:propertyDisjointWith ex:parent .
ex:near a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Place .
ex:far a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Place .
[] a owl:AllDisjointProperties ; owl:members ( ex:near ex:far ) .
ex:ann a ex:Person ; ex:parent ex:bob ; ex:friend ex:bob ; ex:near ex:park ; ex:far ex:park .
ex:bob a ex:Person .
ex:park a ex:Place .
`;
    const reading = await readOntologySource('inverse.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(0);
    expect(reading.droppedProperties).toBe(0);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/child',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        inverseOf: ['http://example.org/parent'],
      },
      {
        id: 'http://example.org/far',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Place',
        disjointWith: ['http://example.org/near'],
      },
      {
        id: 'http://example.org/friend',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        disjointWith: ['http://example.org/parent'],
      },
      {
        id: 'http://example.org/near',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Place',
        disjointWith: ['http://example.org/far'],
      },
      {
        id: 'http://example.org/parent',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        inverseOf: ['http://example.org/child'],
        disjointWith: ['http://example.org/friend'],
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.propertyClashes).toEqual([
      {
        properties: ['http://example.org/far', 'http://example.org/near'],
        individuals: ['http://example.org/ann', 'http://example.org/park'],
      },
      {
        properties: ['http://example.org/friend', 'http://example.org/parent'],
        individuals: ['http://example.org/ann', 'http://example.org/bob'],
      },
    ]);
    const bob = reasoning.individuals.find((entry) => entry.id === 'http://example.org/bob')!;
    expect(bob.facts).toEqual([
      { property: 'http://example.org/child', object: 'http://example.org/ann' },
    ]);
    expect(bob.inferredFacts).toEqual([
      { property: 'http://example.org/child', object: 'http://example.org/ann' },
    ]);
  });

  it('leaves malformed inverse, disjoint and AllDisjointProperties axioms in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:A a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:inverseOf ex:d .
ex:d a owl:DatatypeProperty ; rdfs:domain ex:A ; rdfs:range xsd:string ; owl:inverseOf ex:p .
ex:q a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A ; owl:propertyDisjointWith ex:missing .
ex:r a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
[] a owl:AllDisjointProperties ; owl:members ( ex:r ex:d ) .
[] a owl:AllDisjointProperties ; owl:members ( ex:r ) .
[] a owl:AllDisjointProperties ; owl:members _:missing .
[] owl:inverseOf ex:r .
ex:r owl:inverseOf "not-a-property" .
`;
    const reading = await readOntologySource('bad-inverse.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(17);
    expect(reading.document.properties.map((property) => property.id)).toEqual([
      'http://example.org/d',
      'http://example.org/p',
      'http://example.org/q',
      'http://example.org/r',
    ]);
    expect(
      reading.document.properties.every(
        (property) => property.inverseOf === undefined && property.disjointWith === undefined,
      ),
    ).toBe(true);
  });
});

describe('readOntologySource symmetric, transitive, asymmetric and irreflexive properties', () => {
  it('reads the four property characteristics from Turtle and reasons over them', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:parent a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:TransitiveProperty .
ex:friend a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:SymmetricProperty .
ex:enemy a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:AsymmetricProperty .
ex:strictSibling a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:IrreflexiveProperty .
ex:ann a ex:Person ; ex:parent ex:bob ; ex:friend ex:bob ; ex:enemy ex:bob ; ex:strictSibling ex:ann .
ex:bob a ex:Person ; ex:parent ex:cat ; ex:friend ex:cat ; ex:enemy ex:ann .
ex:cat a ex:Person ; ex:parent ex:dave .
ex:dave a ex:Person .
`;
    const reading = await readOntologySource('characteristics.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(0);
    expect(reading.droppedProperties).toBe(0);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/enemy',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        asymmetric: true,
      },
      {
        id: 'http://example.org/friend',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        symmetric: true,
      },
      {
        id: 'http://example.org/parent',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        transitive: true,
      },
      {
        id: 'http://example.org/strictSibling',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        irreflexive: true,
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.propertyViolations).toEqual([
      {
        property: 'http://example.org/enemy',
        rule: 'prp-asyp',
        individuals: ['http://example.org/ann', 'http://example.org/bob'],
      },
      {
        property: 'http://example.org/strictSibling',
        rule: 'prp-irp',
        individuals: ['http://example.org/ann', 'http://example.org/ann'],
      },
    ]);
    const ann = reasoning.individuals.find((entry) => entry.id === 'http://example.org/ann')!;
    const bob = reasoning.individuals.find((entry) => entry.id === 'http://example.org/bob')!;
    const cat = reasoning.individuals.find((entry) => entry.id === 'http://example.org/cat')!;
    expect(ann.facts).toContainEqual({
      property: 'http://example.org/parent',
      object: 'http://example.org/dave',
    });
    expect(bob.facts).toContainEqual({
      property: 'http://example.org/friend',
      object: 'http://example.org/ann',
    });
    expect(cat.facts).toContainEqual({
      property: 'http://example.org/friend',
      object: 'http://example.org/bob',
    });
  });

  it('leaves characteristics on a datatype property in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:label a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string ; a owl:SymmetricProperty , owl:TransitiveProperty , owl:AsymmetricProperty , owl:IrreflexiveProperty .
ex:knows a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:SymmetricProperty , owl:TransitiveProperty .
ex:cares a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; a owl:SymmetricProperty , owl:TransitiveProperty .
`;
    const reading = await readOntologySource('datatype-characteristics.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(4);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/cares',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        symmetric: true,
        transitive: true,
      },
      {
        id: 'http://example.org/knows',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        symmetric: true,
        transitive: true,
      },
      {
        id: 'http://example.org/label',
        kind: 'datatype',
        domain: 'http://example.org/Person',
        range: 'http://www.w3.org/2001/XMLSchema#string',
      },
    ]);
  });
});

describe('equivalent properties and negative assertions', () => {
  it('reads owl:equivalentProperty on both surviving ends and ignores other ends', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:equivalentProperty ex:q .
ex:q a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:loose a owl:ObjectProperty ; rdfs:domain ex:Person ; owl:equivalentProperty ex:p .
ex:d a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string ; owl:equivalentProperty ex:p .
ex:r a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person ; owl:equivalentProperty ex:d .
`;
    const reading = await readOntologySource('equivalent-properties.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(3);
    expect(reading.droppedProperties).toBe(1);
    expect(reading.document.properties).toEqual([
      {
        id: 'http://example.org/d',
        kind: 'datatype',
        domain: 'http://example.org/Person',
        range: 'http://www.w3.org/2001/XMLSchema#string',
      },
      {
        id: 'http://example.org/p',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        equivalentProperty: ['http://example.org/q'],
      },
      {
        id: 'http://example.org/q',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
        equivalentProperty: ['http://example.org/p'],
      },
      {
        id: 'http://example.org/r',
        kind: 'object',
        domain: 'http://example.org/Person',
        range: 'http://example.org/Person',
      },
    ]);
  });

  it('imports a negative property assertion and reports its contradiction', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:knows a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:alice a ex:Person ; ex:knows ex:bob .
ex:bob a ex:Person .
_:n a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows ; owl:targetIndividual ex:bob .
`;
    const reading = await readOntologySource('negative.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(0);
    expect(reading.document.negativeAssertions).toEqual([
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/knows',
        target: 'http://example.org/bob',
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.propertyViolations).toEqual([
      {
        property: 'http://example.org/knows',
        rule: 'prp-npa1',
        individuals: ['http://example.org/alice', 'http://example.org/bob'],
      },
    ]);
  });

  it('leaves malformed, literal-valued and duplicate negative assertions out of the document', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:knows a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:label a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:loose a owl:ObjectProperty .
ex:alice a ex:Person ; owl:sameAs ex:bob .
ex:bob a ex:Person .
_:bad a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows ; owl:targetValue "bob" .
_:datatype a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:label ; owl:targetIndividual ex:bob .
_:entity a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:Person ; owl:assertionProperty ex:knows ; owl:targetIndividual ex:bob .
_:partial a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows .
_:dropped a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:loose ; owl:targetIndividual ex:bob .
_:literal a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows ; owl:targetIndividual "bob" .
_:dup1 a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows ; owl:targetIndividual ex:bob .
_:dup2 a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows ; owl:targetIndividual ex:bob .
`;
    const reading = await readOntologySource('negative-mixed.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.document.negativeAssertions).toEqual([
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/knows',
        target: 'http://example.org/bob',
      },
    ]);
    expect(reading.ignored).toBe(23);
    expect(reading.droppedProperties).toBe(1);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.propertyViolations).toEqual([]);
    expect(reasoning.individuals.map((entry) => entry.id)).toEqual([
      'http://example.org/alice',
      'http://example.org/bob',
    ]);
  });
});

describe('readOntologySource literals and negative literal assertions', () => {
  it('reads datatype property literal facts and counts their triples as read', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:age a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:integer .
ex:alice a ex:Person ; ex:name "Alice" ; ex:name "Alice" ; ex:name "Alice"@EN ; ex:name "Alice"^^xsd:string ; ex:age 15 .
`;
    const reading = await readOntologySource('literals.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(0);
    expect(reading.document.individuals).toEqual([
      {
        id: 'http://example.org/alice',
        types: ['http://example.org/Person'],
        literalFacts: [
          {
            property: 'http://example.org/age',
            value: '15',
            datatype: 'http://www.w3.org/2001/XMLSchema#integer',
          },
          { property: 'http://example.org/name', value: 'Alice' },
          { property: 'http://example.org/name', value: 'Alice', language: 'en' },
        ],
      },
    ]);
  });

  it('leaves literal values on unusable subjects and properties in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:loose a owl:DatatypeProperty .
ex:knows a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:alice a ex:Person ; ex:knows "on-object" ; ex:loose "on-dropped" ; ex:unknown "on-undeclared" ; ex:name ex:bob .
_:blank ex:name "blank subject" .
ex:Person ex:name "class subject" .
`;
    const reading = await readOntologySource('mixed-literals.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.droppedProperties).toBe(1);
    expect(reading.ignored).toBe(6);
    expect(reading.document.individuals).toEqual([
      { id: 'http://example.org/alice', types: ['http://example.org/Person'] },
    ]);
  });

  it('imports a literal negative assertion and reports its contradiction', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:age a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:integer .
ex:alice a ex:Person ; ex:name "Alice" ; ex:age 15 .
_:n a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:name ; owl:targetValue "Alice" .
_:m a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:age ; owl:targetValue 15 .
`;
    const reading = await readOntologySource('literal-negatives.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(0);
    expect(reading.document.negativeLiteralAssertions).toEqual([
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/age',
        value: '15',
        datatype: 'http://www.w3.org/2001/XMLSchema#integer',
      },
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/name',
        value: 'Alice',
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.literalViolations).toEqual([
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/age',
        literal: '"15"^^<http://www.w3.org/2001/XMLSchema#integer>',
      },
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/name',
        literal: '"Alice"',
      },
    ]);
  });

  it('leaves malformed and duplicate literal negative assertions out of the document', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:Person a owl:Class .
ex:name a owl:DatatypeProperty ; rdfs:domain ex:Person ; rdfs:range xsd:string .
ex:knows a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:loose a owl:DatatypeProperty .
ex:alice a ex:Person .
ex:bob a ex:Person .
_:both a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:name ; owl:targetIndividual ex:bob ; owl:targetValue "Alice" .
_:neither a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:name .
_:iriValue a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:name ; owl:targetValue ex:bob .
_:object a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:knows ; owl:targetValue "Alice" .
_:dropped a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:loose ; owl:targetValue "Alice" .
_:entitySource a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:Person ; owl:assertionProperty ex:name ; owl:targetValue "Alice" .
_:dup1 a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:name ; owl:targetValue "Alice" .
_:dup2 a owl:NegativePropertyAssertion ; owl:sourceIndividual ex:alice ; owl:assertionProperty ex:name ; owl:targetValue "Alice" .
`;
    const reading = await readOntologySource('literal-negatives-mixed.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.droppedProperties).toBe(1);
    expect(reading.ignored).toBe(24);
    expect(reading.document.negativeLiteralAssertions).toEqual([
      {
        source: 'http://example.org/alice',
        property: 'http://example.org/name',
        value: 'Alice',
      },
    ]);
    expect(reading.document.negativeAssertions).toBeUndefined();
  });

  it('keeps owl:ReflexiveProperty in ignored even on a declared object property', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:knows a owl:ObjectProperty, owl:ReflexiveProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:alice a ex:Person ; ex:knows ex:bob .
ex:bob a ex:Person .
`;
    const reading = await readOntologySource('self-relation.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.ignored).toBe(1);
    const property = (reading.document.properties ?? []).find(
      (entry) => entry.id === 'http://example.org/knows',
    );
    expect(property).toEqual({
      id: 'http://example.org/knows',
      kind: 'object',
      domain: 'http://example.org/Person',
      range: 'http://example.org/Person',
    });
    expect(JSON.stringify(reading.document)).not.toContain('reflexive');
  });
});

describe('readOntologySource property restrictions', () => {
  const RESTRICTIONS = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:Child a owl:Class ; rdfs:subClassOf ex:Person .
ex:hasChild a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:hasValue a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:Parent a owl:Class ; owl:equivalentClass [ a owl:Restriction ; owl:onProperty ex:hasChild ; owl:someValuesFrom ex:Person ] .
ex:Safe a owl:Class ; rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:hasChild ; owl:allValuesFrom ex:Child ] .
ex:Fixed a owl:Class ; rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:hasValue ; owl:hasValue ex:ann ] .
ex:ann a ex:Person, ex:Safe ; ex:hasChild ex:bob .
ex:bob a ex:Child .
ex:carol a ex:Fixed .
`;

  it('imports hasValue, someValuesFrom and allValuesFrom restrictions and reasons over them', async () => {
    const reading = await readOntologySource('restrictions.ttl', encoder.encode(RESTRICTIONS));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(29);
    expect(reading.ignored).toBe(0);
    expect(reading.restrictions).toBe(3);
    expect(reading.document.restrictions).toEqual([
      {
        id: 'expr:allValuesFrom(http://example.org/hasChild, http://example.org/Child)',
        kind: 'allValuesFrom',
        onProperty: 'http://example.org/hasChild',
        onClass: 'http://example.org/Child',
      },
      {
        id: 'expr:hasValue(http://example.org/hasValue, http://example.org/ann)',
        kind: 'hasValue',
        onProperty: 'http://example.org/hasValue',
        value: 'http://example.org/ann',
      },
      {
        id: 'expr:someValuesFrom(http://example.org/hasChild, http://example.org/Person)',
        kind: 'someValuesFrom',
        onProperty: 'http://example.org/hasChild',
        onClass: 'http://example.org/Person',
        equivalentClass: ['http://example.org/Parent'],
      },
    ]);
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/Child', subClassOf: ['http://example.org/Person'] },
      {
        id: 'http://example.org/Fixed',
        subClassOf: ['expr:hasValue(http://example.org/hasValue, http://example.org/ann)'],
      },
      { id: 'http://example.org/Parent' },
      { id: 'http://example.org/Person' },
      {
        id: 'http://example.org/Safe',
        subClassOf: ['expr:allValuesFrom(http://example.org/hasChild, http://example.org/Child)'],
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.restrictionCount).toBe(3);
    expect(
      reasoning.classes.find((entry) => entry.id === 'http://example.org/Parent')?.definitions,
    ).toEqual(['∃http://example.org/hasChild.http://example.org/Person']);
    const byId = (id: string) =>
      reasoning.individuals.find((entry) => entry.id === `http://example.org/${id}`);
    expect(byId('ann')?.types).toEqual([
      'http://example.org/Parent',
      'http://example.org/Person',
      'http://example.org/Safe',
    ]);
    expect(byId('bob')?.types).toEqual(['http://example.org/Child', 'http://example.org/Person']);
    expect(byId('carol')?.types).toEqual(['http://example.org/Fixed', 'http://example.org/Person']);
    expect(byId('carol')?.facts).toEqual([
      { property: 'http://example.org/hasValue', object: 'http://example.org/ann' },
    ]);
    expect(byId('carol')?.inferredFacts).toEqual([
      { property: 'http://example.org/hasValue', object: 'http://example.org/ann' },
    ]);
  });

  it('nests restrictions and leaves malformed restriction nodes in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:A a owl:Class .
ex:C a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:loose a owl:ObjectProperty ; rdfs:domain ex:A .
ex:label a owl:DatatypeProperty ; rdfs:domain ex:A ; rdfs:range xsd:string .
ex:both a owl:ObjectProperty, owl:DatatypeProperty ; rdfs:domain ex:A, ex:C ; rdfs:range ex:A .
ex:ann a ex:A .
ex:Good a owl:Class ; rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom [ a owl:Restriction ; owl:onProperty ex:p ; owl:allValuesFrom ex:C ] ] .
ex:Nest a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:A [ a owl:Restriction ; owl:onProperty ex:p ; owl:hasValue ex:ann ] ) ] .
_:noProp a owl:Restriction ; owl:someValuesFrom ex:C .
_:multiProp a owl:Restriction ; owl:onProperty ex:p, ex:loose ; owl:someValuesFrom ex:C .
_:loose a owl:Restriction ; owl:onProperty ex:loose ; owl:someValuesFrom ex:C .
_:datatype a owl:Restriction ; owl:onProperty ex:label ; owl:someValuesFrom ex:C .
_:multiFill a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom ex:C ; owl:allValuesFrom ex:A .
_:litFill a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom "text" .
_:litValue a owl:Restriction ; owl:onProperty ex:p ; owl:hasValue "ann" .
_:classValue a owl:Restriction ; owl:onProperty ex:p ; owl:hasValue ex:A .
_:badBlank a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom _:plain .
_:plain a owl:Class .
_:loop a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom _:loop .
ex:oops a "text" .
`;
    const reading = await readOntologySource('nested-restrictions.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.restrictions).toBe(3);
    expect(reading.droppedProperties).toBe(2);
    expect(reading.ignored).toBe(34);
    expect(reading.document.restrictions).toEqual([
      {
        id: 'expr:allValuesFrom(http://example.org/p, http://example.org/C)',
        kind: 'allValuesFrom',
        onProperty: 'http://example.org/p',
        onClass: 'http://example.org/C',
      },
      {
        id: 'expr:hasValue(http://example.org/p, http://example.org/ann)',
        kind: 'hasValue',
        onProperty: 'http://example.org/p',
        value: 'http://example.org/ann',
      },
      {
        id: 'expr:someValuesFrom(http://example.org/p, expr:allValuesFrom(http://example.org/p, http://example.org/C))',
        kind: 'someValuesFrom',
        onProperty: 'http://example.org/p',
        onClass: 'expr:allValuesFrom(http://example.org/p, http://example.org/C)',
      },
    ]);
    expect(reading.document.classes).toEqual([
      { id: 'http://example.org/A' },
      { id: 'http://example.org/C' },
      {
        id: 'http://example.org/Good',
        subClassOf: [
          'expr:someValuesFrom(http://example.org/p, expr:allValuesFrom(http://example.org/p, http://example.org/C))',
        ],
      },
      { id: 'http://example.org/Nest' },
    ]);
    expect(reading.document.expressions).toEqual([
      {
        id: 'expr:intersection(expr:hasValue(http://example.org/p, http://example.org/ann), http://example.org/A)',
        kind: 'intersection',
        of: ['expr:hasValue(http://example.org/p, http://example.org/ann)', 'http://example.org/A'],
        equivalentClass: ['http://example.org/Nest'],
      },
    ]);
    expect(reading.document.individuals).toEqual([
      { id: 'http://example.org/ann', types: ['http://example.org/A'] },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.restrictionCount).toBe(3);
    expect(reasoning.expressionCount).toBe(1);
  });
  it('reads a shared restriction node once and keeps its own axiom, class type and label', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:A a owl:Class .
ex:C a owl:Class .
ex:Super a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:Sub a owl:Class ; rdfs:subClassOf _:shared .
ex:Dup a owl:Class ; owl:equivalentClass [ owl:intersectionOf ( ex:A _:shared _:shared ) ] .
_:shared a owl:Restriction, owl:Class ; owl:onProperty ex:p ; owl:someValuesFrom ex:C ; rdfs:subClassOf ex:Super ; rdfs:label "shared" .
`;
    const reading = await readOntologySource('shared-restriction.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.restrictions).toBe(1);
    expect(reading.expressions).toBe(1);
    expect(reading.document.restrictions).toEqual([
      {
        id: 'expr:someValuesFrom(http://example.org/p, http://example.org/C)',
        kind: 'someValuesFrom',
        onProperty: 'http://example.org/p',
        onClass: 'http://example.org/C',
        subClassOf: ['http://example.org/Super'],
      },
    ]);
    expect(reading.document.expressions).toEqual([
      {
        id: 'expr:intersection(expr:someValuesFrom(http://example.org/p, http://example.org/C), expr:someValuesFrom(http://example.org/p, http://example.org/C), http://example.org/A)',
        kind: 'intersection',
        of: [
          'expr:someValuesFrom(http://example.org/p, http://example.org/C)',
          'expr:someValuesFrom(http://example.org/p, http://example.org/C)',
          'http://example.org/A',
        ],
        equivalentClass: ['http://example.org/Dup'],
      },
    ]);
    expect(reading.ignored).toBe(1);
  });
});

describe('readOntologySource cardinality restrictions and class enumerations', () => {
  const CARDINALITY = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
ex:Person a owl:Class .
ex:Color a owl:Class ; owl:oneOf ( ex:red ex:green ) .
ex:hasFriend a owl:ObjectProperty ; rdfs:domain ex:Person ; rdfs:range ex:Person .
ex:Only a owl:Class ; owl:equivalentClass [ a owl:Restriction ; owl:onProperty ex:hasFriend ; owl:maxCardinality 1 ] .
ex:Limit a owl:Class ; rdfs:subClassOf [ a owl:Restriction ; owl:onProperty ex:hasFriend ; owl:maxQualifiedCardinality 0 ; owl:onClass ex:Person ] .
ex:ann a ex:Person, ex:Only ; ex:hasFriend ex:bob, ex:carol .
ex:bob a ex:Person .
ex:carol a ex:Person .
ex:red a ex:Color .
`;

  it('imports maxCardinality, maxQualifiedCardinality and owl:oneOf and reasons over them', async () => {
    const reading = await readOntologySource('cardinality.ttl', encoder.encode(CARDINALITY));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(28);
    expect(reading.ignored).toBe(0);
    expect(reading.restrictions).toBe(2);
    expect(reading.document.classes).toEqual([
      {
        id: 'http://example.org/Color',
        oneOf: ['http://example.org/green', 'http://example.org/red'],
      },
      {
        id: 'http://example.org/Limit',
        subClassOf: [
          'expr:maxQualifiedCardinality(http://example.org/hasFriend, http://example.org/Person, 0)',
        ],
      },
      { id: 'http://example.org/Only' },
      { id: 'http://example.org/Person' },
    ]);
    expect(reading.document.restrictions).toEqual([
      {
        id: 'expr:maxCardinality(http://example.org/hasFriend, 1)',
        kind: 'maxCardinality',
        onProperty: 'http://example.org/hasFriend',
        cardinality: 1,
        equivalentClass: ['http://example.org/Only'],
      },
      {
        id: 'expr:maxQualifiedCardinality(http://example.org/hasFriend, http://example.org/Person, 0)',
        kind: 'maxQualifiedCardinality',
        onProperty: 'http://example.org/hasFriend',
        onClass: 'http://example.org/Person',
        cardinality: 0,
      },
    ]);
    const reasoning = reasonOntology(reading.document);
    expect(reasoning.restrictionCount).toBe(2);
    expect(
      reasoning.classes.find((entry) => entry.id === 'http://example.org/Color')?.definitions,
    ).toEqual(['{http://example.org/green, http://example.org/red}']);
    expect(
      reasoning.classes.find((entry) => entry.id === 'http://example.org/Only')?.definitions,
    ).toEqual(['≤1 http://example.org/hasFriend']);
    expect(reasoning.inferredEqualities).toEqual([
      {
        rule: 'cls-maxc2',
        via: 'expr:maxCardinality(http://example.org/hasFriend, 1)',
        individuals: ['http://example.org/bob', 'http://example.org/carol'],
      },
    ]);
    const byId = (id: string) =>
      reasoning.individuals.find((entry) => entry.id === `http://example.org/${id}`);
    expect(byId('green')?.types).toEqual(['http://example.org/Color']);
    expect(byId('bob')?.sameAs).toEqual(['http://example.org/carol']);
  });

  it('leaves malformed cardinality restrictions and enumerations in ignored', async () => {
    const text = `@prefix ex: <http://example.org/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
ex:A a owl:Class .
ex:C a owl:Class .
ex:p a owl:ObjectProperty ; rdfs:domain ex:A ; rdfs:range ex:A .
ex:loose a owl:ObjectProperty ; rdfs:domain ex:A .
ex:label a owl:DatatypeProperty ; rdfs:domain ex:A ; rdfs:range xsd:string .
_:twoProp a owl:Restriction ; owl:onProperty ex:p, ex:C ; owl:maxCardinality 1 .
_:blankProp a owl:Restriction ; owl:onProperty _:target ; owl:maxCardinality 1 .
_:looseNode a owl:Restriction ; owl:onProperty ex:loose ; owl:maxCardinality 1 .
_:mixedFiller a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom ex:C ; owl:maxCardinality 1 .
_:mixedClass a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom ex:C ; owl:onClass ex:C .
_:classOnly a owl:Restriction ; owl:onProperty ex:p ; owl:onClass ex:C .
_:twoCount a owl:Restriction ; owl:onProperty ex:p ; owl:maxCardinality 0, 1 .
_:iriCount a owl:Restriction ; owl:onProperty ex:p ; owl:maxCardinality ex:C .
_:twoVal a owl:Restriction ; owl:onProperty ex:p ; owl:maxCardinality 2 .
_:maxWithClass a owl:Restriction ; owl:onProperty ex:p ; owl:maxCardinality 1 ; owl:onClass ex:C .
_:qcNoClass a owl:Restriction ; owl:onProperty ex:p ; owl:maxQualifiedCardinality 1 .
_:qcLit a owl:Restriction ; owl:onProperty ex:p ; owl:maxQualifiedCardinality 1 ; owl:onClass "0" .
_:qcBlank a owl:Restriction ; owl:onProperty ex:p ; owl:maxQualifiedCardinality 1 ; owl:onClass _:unknown .
_:qcNest a owl:Restriction ; owl:onProperty ex:p ; owl:maxQualifiedCardinality 0 ; owl:onClass _:inner .
_:inner a owl:Restriction ; owl:onProperty ex:p ; owl:someValuesFrom ex:C .
_:blankOne owl:oneOf ( ex:m1 ex:m2 ) .
ex:inst owl:oneOf ( ex:m1 ex:m2 ) .
ex:EnumEntity a owl:Class ; owl:oneOf ( ex:C ) .
ex:EnumBad a owl:Class ; owl:oneOf _:dangling .
ex:EnumEmpty a owl:Class ; owl:oneOf ( ) .
ex:EnumDup a owl:Class ; owl:oneOf ( ex:a2 ) ; owl:oneOf ( ex:b2 ) .
ex:Enum a owl:Class ; owl:oneOf ( ex:m1 ex:m2 ex:m1 ) .
ex:EnumTwo a owl:Class ; owl:oneOf _:l1 .
_:l1 rdf:first ex:m3 ; rdf:rest rdf:nil ; a rdf:List .
`;
    const reading = await readOntologySource('bad-cardinality.ttl', encoder.encode(text));
    expect(reading.ok).toBe(true);
    if (!reading.ok) return;
    expect(reading.triples).toBe(101);
    expect(reading.ignored).toBe(68);
    expect(reading.droppedProperties).toBe(1);
    expect(reading.restrictions).toBe(2);
    expect(reading.document.restrictions).toEqual([
      {
        id: 'expr:maxQualifiedCardinality(http://example.org/p, expr:someValuesFrom(http://example.org/p, http://example.org/C), 0)',
        kind: 'maxQualifiedCardinality',
        onProperty: 'http://example.org/p',
        onClass: 'expr:someValuesFrom(http://example.org/p, http://example.org/C)',
        cardinality: 0,
      },
      {
        id: 'expr:someValuesFrom(http://example.org/p, http://example.org/C)',
        kind: 'someValuesFrom',
        onProperty: 'http://example.org/p',
        onClass: 'http://example.org/C',
      },
    ]);
    expect(reading.document.classes.filter((entry) => entry.oneOf !== undefined)).toEqual([
      { id: 'http://example.org/Enum', oneOf: ['http://example.org/m1', 'http://example.org/m2'] },
      { id: 'http://example.org/EnumTwo', oneOf: ['http://example.org/m3'] },
    ]);
    expect(reading.document.individuals?.map((entry) => entry.id)).toEqual([
      'http://example.org/m1',
      'http://example.org/m2',
      'http://example.org/m3',
    ]);
  });
});
