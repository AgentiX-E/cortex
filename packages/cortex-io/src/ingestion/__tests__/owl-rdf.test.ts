/**
 * The OWL 2 "Mapping to RDF Graphs" mapper: every Table 1 row, the reification rules of §2.3 and
 * the literal/blank-node conventions, exercised through parsed documents.
 */
import { describe, expect, it } from 'vitest';
import { parseFunctional } from '../owl/functional.js';
import { mapDocument } from '../owl/rdf.js';
import type { OwlTerm, OwlTriple } from '../owl/types.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function term(value: OwlTerm): string {
  if (value.kind === 'iri') return `<${value.value}>`;
  if (value.kind === 'blank') return value.value;
  const suffix =
    value.language !== undefined
      ? `@${value.language}`
      : value.datatype !== undefined
        ? `^^<${value.datatype}>`
        : '';
  return `"${value.value}"${suffix}`;
}

function line(triple: OwlTriple): string {
  return `${term(triple.subject)} ${triple.predicate} ${term(triple.object)}`;
}

const PREFIXES = 'Prefix(:=<http://ex/>)\n';

function documentOf(body: string, header = '<http://ex/o>'): OwlTriple[] {
  return mapDocument(parseFunctional(`${PREFIXES}Ontology(${header}\n${body}\n)`, undefined));
}

function lines(body: string, header = '<http://ex/o>'): string[] {
  return documentOf(body, header).map(line);
}

const O = (predicate: string, object: string) => `<http://ex/o> ${predicate} ${object}`;

describe('owl rdf mapping', () => {
  it('maps the ontology header: type, version, imports and annotations', () => {
    const triples = lines(
      'Annotation(rdfs:comment "top")\nDeclaration(Class(:A))',
      '<http://ex/o> <http://ex/v> Import(<http://ex/m>)',
    );
    expect(triples.slice(0, 4)).toEqual([
      O(`${RDF}type`, `<${OWL}Ontology>`),
      O(`${OWL}versionIRI`, '<http://ex/v>'),
      O(`${OWL}imports`, `<http://ex/m>`),
      O(`${RDFS}comment`, '"top"'),
    ]);
  });

  it('mints a blank ontology node when the header names no IRI and spans it on the header', () => {
    const parsed = parseFunctional('Ontology( Declaration(Class(<http://ex/A>)))', undefined);
    const triples = mapDocument(parsed);
    expect(line(triples[0]!)).toBe(`_:b1 ${RDF}type <${OWL}Ontology>`);
    expect(triples[0]).toMatchObject({
      start: parsed.headerSpan.start,
      end: parsed.headerSpan.end,
    });
  });

  it('maps declarations for every entity kind', () => {
    const linesOf = lines(
      [
        'Declaration(Class(:A))',
        'Declaration(Datatype(:D))',
        'Declaration(ObjectProperty(:op))',
        'Declaration(DataProperty(:dp))',
        'Declaration(AnnotationProperty(:ap))',
        'Declaration(NamedIndividual(:i))',
      ].join('\n'),
    ).slice(1);
    expect(linesOf).toEqual([
      `<http://ex/A> ${RDF}type <${OWL}Class>`,
      `<http://ex/D> ${RDF}type <${RDFS}Datatype>`,
      `<http://ex/op> ${RDF}type <${OWL}ObjectProperty>`,
      `<http://ex/dp> ${RDF}type <${OWL}DatatypeProperty>`,
      `<http://ex/ap> ${RDF}type <${OWL}AnnotationProperty>`,
      `<http://ex/i> ${RDF}type <${OWL}NamedIndividual>`,
    ]);
  });

  it('reifies an annotated main triple on an owl:Axiom node, including nested annotations', () => {
    expect(
      lines(
        'SubClassOf(Annotation(Annotation(rdfs:comment "inner") rdfs:label "outer") :A :B)',
      ).slice(1),
    ).toEqual([
      `<http://ex/A> ${RDFS}subClassOf <http://ex/B>`,
      `_:b1 ${RDF}type <${OWL}Axiom>`,
      `_:b1 ${OWL}annotatedSource <http://ex/A>`,
      `_:b1 ${OWL}annotatedProperty <${RDFS}subClassOf>`,
      `_:b1 ${OWL}annotatedTarget <http://ex/B>`,
      `_:b1 ${RDFS}label "outer"`,
      `_:b2 ${RDF}type <${OWL}Annotation>`,
      `_:b2 ${OWL}annotatedSource _:b1`,
      `_:b2 ${OWL}annotatedProperty <${RDFS}label>`,
      `_:b2 ${OWL}annotatedTarget "outer"`,
      `_:b2 ${RDFS}comment "inner"`,
    ]);
  });

  it('chains pairs for symmetric axioms and reifies every pair when annotated', () => {
    const triples = lines('EquivalentClasses(Annotation(rdfs:comment "c") :A :B :C)').slice(1);
    expect(triples).toEqual([
      `<http://ex/A> ${OWL}equivalentClass <http://ex/B>`,
      `_:b1 ${RDF}type <${OWL}Axiom>`,
      `_:b1 ${OWL}annotatedSource <http://ex/A>`,
      `_:b1 ${OWL}annotatedProperty <${OWL}equivalentClass>`,
      `_:b1 ${OWL}annotatedTarget <http://ex/B>`,
      `_:b1 ${RDFS}comment "c"`,
      `<http://ex/B> ${OWL}equivalentClass <http://ex/C>`,
      `_:b2 ${RDF}type <${OWL}Axiom>`,
      `_:b2 ${OWL}annotatedSource <http://ex/B>`,
      `_:b2 ${OWL}annotatedProperty <${OWL}equivalentClass>`,
      `_:b2 ${OWL}annotatedTarget <http://ex/C>`,
      `_:b2 ${RDFS}comment "c"`,
    ]);
  });

  it('maps binary and n-ary disjointness families', () => {
    expect(lines('DisjointClasses(:A :B)').slice(1)).toEqual([
      `<http://ex/A> ${OWL}disjointWith <http://ex/B>`,
    ]);
    expect(lines('DisjointClasses(Annotation(rdfs:comment "c") :A :B :C)').slice(1)).toEqual([
      `_:b1 ${RDF}type <${OWL}AllDisjointClasses>`,
      `_:b2 ${RDF}first <http://ex/A>`,
      `_:b2 ${RDF}rest _:b3`,
      `_:b3 ${RDF}first <http://ex/B>`,
      `_:b3 ${RDF}rest _:b4`,
      `_:b4 ${RDF}first <http://ex/C>`,
      `_:b4 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}members _:b2`,
      `_:b1 ${RDFS}comment "c"`,
    ]);
    expect(lines('DisjointObjectProperties(:p :q)').slice(1)).toEqual([
      `<http://ex/p> ${OWL}propertyDisjointWith <http://ex/q>`,
    ]);
    expect(lines('DisjointObjectProperties(:p :q :r)').slice(1)).toContain(
      `_:b1 ${OWL}members _:b2`,
    );
    expect(lines('DisjointObjectProperties(:p :q :r)').slice(1)[0]).toBe(
      `_:b1 ${RDF}type <${OWL}AllDisjointProperties>`,
    );
    expect(lines('DisjointDataProperties(:p :q)').slice(1)).toEqual([
      `<http://ex/p> ${OWL}propertyDisjointWith <http://ex/q>`,
    ]);
    expect(lines('DisjointDataProperties(:p :q :r)').slice(1)[0]).toBe(
      `_:b1 ${RDF}type <${OWL}AllDisjointProperties>`,
    );
  });

  it('maps disjoint unions, property chains, sub-properties and inverses', () => {
    expect(lines('DisjointUnion(:A :B :C)').slice(1)).toEqual([
      `_:b1 ${RDF}first <http://ex/B>`,
      `_:b1 ${RDF}rest _:b2`,
      `_:b2 ${RDF}first <http://ex/C>`,
      `_:b2 ${RDF}rest <${RDF}nil>`,
      `<http://ex/A> ${OWL}disjointUnionOf _:b1`,
    ]);
    expect(
      lines('SubObjectPropertyOf(ObjectPropertyChain(:hasMother :hasSister) :hasAunt)').slice(1),
    ).toEqual([
      `_:b1 ${RDF}first <http://ex/hasMother>`,
      `_:b1 ${RDF}rest _:b2`,
      `_:b2 ${RDF}first <http://ex/hasSister>`,
      `_:b2 ${RDF}rest <${RDF}nil>`,
      `<http://ex/hasAunt> ${OWL}propertyChainAxiom _:b1`,
    ]);
    expect(lines('SubObjectPropertyOf(:p :q)').slice(1)).toEqual([
      `<http://ex/p> ${RDFS}subPropertyOf <http://ex/q>`,
    ]);
    expect(lines('SubObjectPropertyOf(ObjectInverseOf(:p) :q)').slice(1)).toEqual([
      `_:b1 ${OWL}inverseOf <http://ex/p>`,
      `_:b1 ${RDFS}subPropertyOf <http://ex/q>`,
    ]);
    expect(lines('InverseObjectProperties(Annotation(rdfs:comment "c") :p :q)').slice(1)[0]).toBe(
      `<http://ex/p> ${OWL}inverseOf <http://ex/q>`,
    );
    expect(lines('InverseObjectProperties(:p :q)').slice(1)).toEqual([
      `<http://ex/p> ${OWL}inverseOf <http://ex/q>`,
    ]);
    expect(lines('EquivalentObjectProperties(:p :q :r)').slice(1)).toEqual([
      `<http://ex/p> ${OWL}equivalentProperty <http://ex/q>`,
      `<http://ex/q> ${OWL}equivalentProperty <http://ex/r>`,
    ]);
    expect(lines('EquivalentDataProperties(:p :q :r)').slice(1)).toEqual([
      `<http://ex/p> ${OWL}equivalentProperty <http://ex/q>`,
      `<http://ex/q> ${OWL}equivalentProperty <http://ex/r>`,
    ]);
  });

  it('maps domains, ranges, characteristics and datatype definitions', () => {
    expect(lines('ObjectPropertyDomain(:p :A)').slice(1)).toEqual([
      `<http://ex/p> ${RDFS}domain <http://ex/A>`,
    ]);
    expect(lines('ObjectPropertyRange(:p :A)').slice(1)).toEqual([
      `<http://ex/p> ${RDFS}range <http://ex/A>`,
    ]);
    expect(lines('DataPropertyDomain(:p :A)').slice(1)).toEqual([
      `<http://ex/p> ${RDFS}domain <http://ex/A>`,
    ]);
    expect(lines('DataPropertyRange(:p xsd:integer)').slice(1)).toEqual([
      `<http://ex/p> ${RDFS}range <${XSD}integer>`,
    ]);
    expect(lines('SubDataPropertyOf(:p :q)').slice(1)).toEqual([
      `<http://ex/p> ${RDFS}subPropertyOf <http://ex/q>`,
    ]);
    expect(lines('FunctionalDataProperty(:p)').slice(1)).toEqual([
      `<http://ex/p> ${RDF}type <${OWL}FunctionalProperty>`,
    ]);
    expect(lines('DatatypeDefinition(:D xsd:integer)').slice(1)).toEqual([
      `<http://ex/D> ${OWL}equivalentClass <${XSD}integer>`,
    ]);
    const characteristics: [string, string][] = [
      ['FunctionalObjectProperty', 'FunctionalProperty'],
      ['InverseFunctionalObjectProperty', 'InverseFunctionalProperty'],
      ['ReflexiveObjectProperty', 'ReflexiveProperty'],
      ['IrreflexiveObjectProperty', 'IrreflexiveProperty'],
      ['SymmetricObjectProperty', 'SymmetricProperty'],
      ['AsymmetricObjectProperty', 'AsymmetricProperty'],
      ['TransitiveObjectProperty', 'TransitiveProperty'],
    ];
    for (const [keyword, type] of characteristics) {
      expect(lines(`${keyword}(:p)`).slice(1)).toEqual([
        `<http://ex/p> ${RDF}type <${OWL}${type}>`,
      ]);
    }
  });

  it('maps keys as one list with object properties before data properties', () => {
    expect(lines('HasKey(:A () ())').slice(1)).toEqual([`<http://ex/A> ${OWL}hasKey <${RDF}nil>`]);
    expect(lines('HasKey(:A (:p ObjectInverseOf(:q)) (:d))').slice(1)).toEqual([
      `_:b1 ${OWL}inverseOf <http://ex/q>`,
      `_:b2 ${RDF}first <http://ex/p>`,
      `_:b2 ${RDF}rest _:b3`,
      `_:b3 ${RDF}first _:b1`,
      `_:b3 ${RDF}rest _:b4`,
      `_:b4 ${RDF}first <http://ex/d>`,
      `_:b4 ${RDF}rest <${RDF}nil>`,
      `<http://ex/A> ${OWL}hasKey _:b2`,
    ]);
  });

  it('maps individual axioms and assertions, flipping inverse property assertions', () => {
    expect(lines('SameIndividual(:a :b)').slice(1)).toEqual([
      `<http://ex/a> ${OWL}sameAs <http://ex/b>`,
    ]);
    expect(lines('SameIndividual(_:x _:x)').slice(1)).toEqual([`_:a1 ${OWL}sameAs _:a1`]);
    expect(lines('SameIndividual(:a :b :c)').slice(1)).toEqual([
      `<http://ex/a> ${OWL}sameAs <http://ex/b>`,
      `<http://ex/b> ${OWL}sameAs <http://ex/c>`,
    ]);
    expect(lines('DifferentIndividuals(:a :b)').slice(1)).toEqual([
      `<http://ex/a> ${OWL}differentFrom <http://ex/b>`,
    ]);
    expect(lines('DifferentIndividuals(:a :b :c)').slice(1)).toContain(`_:b1 ${OWL}members _:b2`);
    expect(lines('DifferentIndividuals(:a :b :c)').slice(1)[0]).toBe(
      `_:b1 ${RDF}type <${OWL}AllDifferent>`,
    );
    expect(lines('ClassAssertion(:A :a)').slice(1)).toEqual([
      `<http://ex/a> ${RDF}type <http://ex/A>`,
    ]);
    expect(lines('ClassAssertion(:A _:x)').slice(1)).toEqual([`_:a1 ${RDF}type <http://ex/A>`]);
    expect(lines('ObjectPropertyAssertion(:p :a :b)').slice(1)).toEqual([
      `<http://ex/a> http://ex/p <http://ex/b>`,
    ]);
    expect(lines('ObjectPropertyAssertion(ObjectInverseOf(:p) :a :b)').slice(1)).toEqual([
      `<http://ex/b> http://ex/p <http://ex/a>`,
    ]);
    expect(
      lines('ObjectPropertyAssertion(ObjectInverseOf(ObjectInverseOf(:p)) :a :b)').slice(1),
    ).toEqual([`<http://ex/a> http://ex/p <http://ex/b>`]);
    expect(lines('DataPropertyAssertion(:dp :a "v")').slice(1)).toEqual([
      `<http://ex/a> http://ex/dp "v"`,
    ]);
  });

  it('maps negative assertions onto one node with annotations attached to it', () => {
    expect(
      lines(
        'NegativeObjectPropertyAssertion(Annotation(rdfs:comment "c") ObjectInverseOf(:p) :a :b)',
      ).slice(1),
    ).toEqual([
      `_:b1 ${OWL}inverseOf <http://ex/p>`,
      `_:b2 ${RDF}type <${OWL}NegativePropertyAssertion>`,
      `_:b2 ${OWL}sourceIndividual <http://ex/a>`,
      `_:b2 ${OWL}assertionProperty _:b1`,
      `_:b2 ${OWL}targetIndividual <http://ex/b>`,
      `_:b2 ${RDFS}comment "c"`,
    ]);
    expect(lines('NegativeDataPropertyAssertion(:dp :a "v"@en)').slice(1)).toEqual([
      `_:b1 ${RDF}type <${OWL}NegativePropertyAssertion>`,
      `_:b1 ${OWL}sourceIndividual <http://ex/a>`,
      `_:b1 ${OWL}assertionProperty <http://ex/dp>`,
      `_:b1 ${OWL}targetValue "v"@en`,
    ]);
  });

  it('maps annotation assertions, subjects, values and annotation property axioms', () => {
    expect(lines('AnnotationAssertion(rdfs:label :a "T")').slice(1)).toEqual([
      `<http://ex/a> ${RDFS}label "T"`,
    ]);
    expect(lines('AnnotationAssertion(rdfs:label _:x _:y)').slice(1)).toEqual([
      `_:a1 ${RDFS}label _:a2`,
    ]);
    expect(lines('AnnotationAssertion(rdfs:seeAlso :a :b)').slice(1)).toEqual([
      `<http://ex/a> ${RDFS}seeAlso <http://ex/b>`,
    ]);
    expect(
      lines('AnnotationAssertion(Annotation(rdfs:comment "c") rdfs:label :a "T")').slice(1),
    ).toEqual([
      `<http://ex/a> ${RDFS}label "T"`,
      `_:b1 ${RDF}type <${OWL}Axiom>`,
      `_:b1 ${OWL}annotatedSource <http://ex/a>`,
      `_:b1 ${OWL}annotatedProperty <${RDFS}label>`,
      `_:b1 ${OWL}annotatedTarget "T"`,
      `_:b1 ${RDFS}comment "c"`,
    ]);
    expect(lines('SubAnnotationPropertyOf(rdfs:label :ap)').slice(1)).toEqual([
      `<${RDFS}label> ${RDFS}subPropertyOf <http://ex/ap>`,
    ]);
    expect(lines('AnnotationPropertyDomain(:ap <http://ex/d>)').slice(1)).toEqual([
      `<http://ex/ap> ${RDFS}domain <http://ex/d>`,
    ]);
    expect(lines('AnnotationPropertyRange(:ap <http://ex/r>)').slice(1)).toEqual([
      `<http://ex/ap> ${RDFS}range <http://ex/r>`,
    ]);
  });

  it('decodes literals: language tags, plain literal language suffixes and datatypes', () => {
    const object = (literal: string) =>
      lines(`DataPropertyAssertion(:dp :a ${literal})`).slice(1)[0]!.split(' ').slice(2).join(' ');
    expect(object('"v"@en')).toBe('"v"@en');
    expect(object('"v"^^rdf:PlainLiteral')).toBe('"v"');
    expect(object('"v@en-US"^^rdf:PlainLiteral')).toBe('"v"@en-US');
    expect(object('"@en"^^rdf:PlainLiteral')).toBe('"@en"');
    expect(object('"v@bad!"^^rdf:PlainLiteral')).toBe('"v@bad!"');
    expect(object('"5"^^xsd:integer')).toBe(`"5"^^<${XSD}integer>`);
  });

  it('maps every class expression construct', () => {
    const expression = (expr: string) => lines(`SubClassOf(${expr} :Top)`).slice(1);
    expect(expression('ObjectIntersectionOf(:A :B)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Class>`,
      `_:b2 ${RDF}first <http://ex/A>`,
      `_:b2 ${RDF}rest _:b3`,
      `_:b3 ${RDF}first <http://ex/B>`,
      `_:b3 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}intersectionOf _:b2`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectUnionOf(:A :B)')).toContain(`_:b1 ${OWL}unionOf _:b2`);
    expect(expression('ObjectComplementOf(:A)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Class>`,
      `_:b1 ${OWL}complementOf <http://ex/A>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectOneOf(:a _:x)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Class>`,
      `_:b3 ${RDF}first <http://ex/a>`,
      `_:b3 ${RDF}rest _:b4`,
      `_:b4 ${RDF}first _:a2`,
      `_:b4 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}oneOf _:b3`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectSomeValuesFrom(:p :A)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/p>`,
      `_:b1 ${OWL}someValuesFrom <http://ex/A>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectAllValuesFrom(ObjectInverseOf(:p) :A)').slice(0, 4)).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b2 ${OWL}inverseOf <http://ex/p>`,
      `_:b1 ${OWL}onProperty _:b2`,
      `_:b1 ${OWL}allValuesFrom <http://ex/A>`,
    ]);
    expect(expression('ObjectHasValue(:p :a)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/p>`,
      `_:b1 ${OWL}hasValue <http://ex/a>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectHasSelf(:p)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/p>`,
      `_:b1 ${OWL}hasSelf "true"^^<${XSD}boolean>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectMinCardinality(2 :p)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/p>`,
      `_:b1 ${OWL}minCardinality "2"^^<${XSD}nonNegativeInteger>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectMaxCardinality(1 :p :A)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/p>`,
      `_:b1 ${OWL}maxQualifiedCardinality "1"^^<${XSD}nonNegativeInteger>`,
      `_:b1 ${OWL}onClass <http://ex/A>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('ObjectExactCardinality(0 :p :A)').slice(2, 4)).toEqual([
      `_:b1 ${OWL}qualifiedCardinality "0"^^<${XSD}nonNegativeInteger>`,
      `_:b1 ${OWL}onClass <http://ex/A>`,
    ]);
    expect(expression('DataSomeValuesFrom(:d xsd:integer)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/d>`,
      `_:b1 ${OWL}someValuesFrom <${XSD}integer>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('DataAllValuesFrom(:d :e xsd:integer)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b2 ${RDF}first <http://ex/d>`,
      `_:b2 ${RDF}rest _:b3`,
      `_:b3 ${RDF}first <http://ex/e>`,
      `_:b3 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}onProperties _:b2`,
      `_:b1 ${OWL}allValuesFrom <${XSD}integer>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('DataHasValue(:d "v")')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/d>`,
      `_:b1 ${OWL}hasValue "v"`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('DataMinCardinality(2 :d)')).toEqual([
      `_:b1 ${RDF}type <${OWL}Restriction>`,
      `_:b1 ${OWL}onProperty <http://ex/d>`,
      `_:b1 ${OWL}minCardinality "2"^^<${XSD}nonNegativeInteger>`,
      `_:b1 ${RDFS}subClassOf <http://ex/Top>`,
    ]);
    expect(expression('DataMaxCardinality(2 :d xsd:int)').slice(2, 4)).toEqual([
      `_:b1 ${OWL}maxQualifiedCardinality "2"^^<${XSD}nonNegativeInteger>`,
      `_:b1 ${OWL}onDataRange <${XSD}int>`,
    ]);
    expect(expression('DataExactCardinality(2 :d xsd:int)').slice(2, 4)).toEqual([
      `_:b1 ${OWL}qualifiedCardinality "2"^^<${XSD}nonNegativeInteger>`,
      `_:b1 ${OWL}onDataRange <${XSD}int>`,
    ]);
  });

  it('maps every data range construct', () => {
    const range = (expr: string) => lines(`DataPropertyRange(:dp ${expr})`).slice(1);
    expect(range('DataIntersectionOf(xsd:int xsd:long)')).toEqual([
      `_:b1 ${RDF}type <${RDFS}Datatype>`,
      `_:b2 ${RDF}first <${XSD}int>`,
      `_:b2 ${RDF}rest _:b3`,
      `_:b3 ${RDF}first <${XSD}long>`,
      `_:b3 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}intersectionOf _:b2`,
      `<http://ex/dp> ${RDFS}range _:b1`,
    ]);
    expect(range('DataUnionOf(xsd:int xsd:long)')).toContain(`_:b1 ${OWL}unionOf _:b2`);
    expect(range('DataComplementOf(xsd:int)')).toEqual([
      `_:b1 ${RDF}type <${RDFS}Datatype>`,
      `_:b1 ${OWL}datatypeComplementOf <${XSD}int>`,
      `<http://ex/dp> ${RDFS}range _:b1`,
    ]);
    expect(range('DataOneOf("1"^^xsd:int "2"^^xsd:int)')).toEqual([
      `_:b1 ${RDF}type <${RDFS}Datatype>`,
      `_:b2 ${RDF}first "1"^^<${XSD}int>`,
      `_:b2 ${RDF}rest _:b3`,
      `_:b3 ${RDF}first "2"^^<${XSD}int>`,
      `_:b3 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}oneOf _:b2`,
      `<http://ex/dp> ${RDFS}range _:b1`,
    ]);
    expect(range('DatatypeRestriction(xsd:int xsd:minInclusive "0"^^xsd:int)')).toEqual([
      `_:b1 ${RDF}type <${RDFS}Datatype>`,
      `_:b1 ${OWL}onDatatype <${XSD}int>`,
      `_:b2 ${XSD}minInclusive "0"^^<${XSD}int>`,
      `_:b3 ${RDF}first _:b2`,
      `_:b3 ${RDF}rest <${RDF}nil>`,
      `_:b1 ${OWL}withRestrictions _:b3`,
      `<http://ex/dp> ${RDFS}range _:b1`,
    ]);
    expect(range('xsd:integer')).toEqual([`<http://ex/dp> ${RDFS}range <${XSD}integer>`]);
  });
});
