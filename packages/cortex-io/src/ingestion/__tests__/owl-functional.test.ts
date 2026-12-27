/**
 * The OWL 2 Functional-Style reader: prefixes, IRIs, literals, every class expression, data
 * range and axiom, annotations, and the refusal paths that keep it total over malformed text.
 */
import { describe, expect, it } from 'vitest';
import { parseFunctional } from '../owl/functional.js';
import { OwlSyntaxError } from '../owl/types.js';

const BASE = 'http://base.example/doc';
const PREFIXES = 'Prefix(:=<http://ex/>)\nPrefix(ex:=<http://ex/>)\n';

function doc(body: string, base: string | undefined = BASE) {
  return parseFunctional(`${PREFIXES}Ontology(<http://ex/o>\n${body}\n)`, base);
}

function firstAxiom(body: string) {
  const parsed = doc(body);
  expect(parsed.axioms).toHaveLength(1);
  return parsed.axioms[0]!.axiom;
}

function fails(source: string, message: RegExp, base: string | null = BASE): void {
  const resolved = base === null ? undefined : base;
  expect(() => parseFunctional(source, resolved)).toThrow(OwlSyntaxError);
  expect(() => parseFunctional(source, resolved)).toThrow(message);
}

describe('owl-functional document', () => {
  it('formats a syntax error with its offset when that offset is meaningful', () => {
    expect(new OwlSyntaxError('bad token', 3).message).toBe('bad token at offset 3');
    expect(new OwlSyntaxError('bad token', -1).message).toBe('bad token');
    expect(new OwlSyntaxError('bad token', 3).name).toBe('OwlSyntaxError');
    expect(new OwlSyntaxError('bad token', 3).offset).toBe(3);
  });

  it('reads prefix declarations, comments, the header, imports and ontology annotations', () => {
    const text = [
      '# leading comment',
      'Prefix(:=<http://ex/>)',
      'Prefix(foo:=<http://foo.example/>)',
      'Prefix(xsd:=<http://override.example/>)',
      'Ontology(<http://ex/o> <http://ex/o-v1>',
      '  Import(<http://ex/other>)',
      '  # annotation comment',
      '  Annotation(rdfs:comment "An ontology")',
      '  Declaration(Class(xsd:Thing))',
      '  Declaration(Class(foo:Bar))',
      ')',
      '# trailing comment without newline',
    ].join('\n');
    const parsed = parseFunctional(text, undefined);
    expect(parsed.ontologyIri).toBe('http://ex/o');
    expect(parsed.versionIri).toBe('http://ex/o-v1');
    expect(parsed.imports).toEqual(['http://ex/other']);
    expect(parsed.annotations).toEqual([
      {
        property: 'http://www.w3.org/2000/01/rdf-schema#comment',
        value: { kind: 'literal', literal: { lexical: 'An ontology' } },
        annotations: [],
      },
    ]);
    expect(parsed.axioms.map((entry) => entry.axiom)).toEqual([
      { kind: 'declaration', entity: 'Class', iri: 'http://override.example/Thing' },
      { kind: 'declaration', entity: 'Class', iri: 'http://foo.example/Bar' },
    ]);
    expect(parsed.headerSpan).toMatchObject({ start: text.indexOf('Ontology') });
  });

  it('accepts an ontology header with no IRI, with only an IRI, and with abbreviated IRIs', () => {
    expect(parseFunctional('Ontology()', undefined)).toMatchObject({
      imports: [],
      annotations: [],
      axioms: [],
    });
    const abbreviated = parseFunctional('Prefix(:=<http://ex/>)Ontology(:o :v)', undefined);
    expect(abbreviated.ontologyIri).toBe('http://ex/o');
    expect(abbreviated.versionIri).toBe('http://ex/v');
    const onlyIri = parseFunctional('Ontology(<http://ex/o>)', undefined);
    expect(onlyIri.ontologyIri).toBe('http://ex/o');
    expect(onlyIri.versionIri).toBeUndefined();
  });

  it('resolves relative IRIs against the base and refuses them without one', () => {
    const parsed = parseFunctional('Ontology(<doc> Declaration(Class(<Child>)))', BASE);
    expect(parsed.ontologyIri).toBe('http://base.example/doc');
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://base.example/Child',
    });
    fails('Ontology(<doc>)', /relative IRI "doc" has no base IRI/, null);
  });

  it('skips comments between every token and at end of input', () => {
    const parsed = parseFunctional(
      'Prefix(:=<http://ex/>)# c\nOntology( # c\n<http://ex/o>\nDeclaration( # c\nClass( # c\n:D # c\n) # c\n) # c\n) # end',
      undefined,
    );
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://ex/D',
    });
  });

  it('records a span covering the axiom text', () => {
    const text = `${PREFIXES}Ontology(\n  Declaration(Class(:A))\n)`;
    const parsed = parseFunctional(text, undefined);
    const span = parsed.axioms[0]!.span;
    expect(text.slice(span.start, span.end)).toBe('Declaration(Class(:A))');
  });

  it('refuses every malformed header shape', () => {
    fails('Ontology(', /unterminated Ontology/);
    fails('Ontology() extra', /unexpected content after the ontology/);
    fails('Ontology( Declaration(Class(<http://ex/A>))', /unterminated Ontology/);
    fails('Prefix(:=<http://ex/> Ontology()', /expected "\)"/);
    fails('Prefix(:=<http://a/>', /expected "\)" but found end of input/);
    fails('NotOntology()', /expected "Ontology"/);
    fails('Ontology( 123 )', /expected an axiom/);
    fails('Ontology( Unknown(:A) )', /unknown axiom "Unknown"/);
  });

  it('refuses malformed prefix declarations and IRIs', () => {
    fails('Prefix(x <http://a/>)Ontology()', /expected a prefix name followed by ":"/);
    fails('Prefix(x:=http://a/)Ontology()', /a Prefix IRI must be written in <\.\.\.>/);
    fails('Prefix(:=<http://a> Ontology()', /expected "\)"/);
    fails('Prefix(:=<http://a)Ontology()', /unterminated IRI/);
    fails('Prefix(:=<> )Ontology()', /empty IRI/);
    fails('Prefix(:=<http://a b/>)Ontology()', /invalid IRI/);
    fails('Ontology( Declaration(Class(nope:A)))', /undeclared prefix "nope"/);
    fails('Ontology( Declaration(Class(plain)))', /expected an IRI or a prefixed name/);
  });

  it('refuses malformed literals, datatypes and language tags', () => {
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyAssertion(:p :i 1))',
      /expected a quoted literal/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyAssertion(:p :i "abc))',
      /unterminated literal/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyAssertion(:p :i "a\\qb"))',
      /invalid escape "\\q"/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyAssertion(:p :i "x"@))',
      /invalid language tag/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyAssertion(:p :i "x"@en-))',
      /invalid language tag/,
    );
  });

  it('decodes all string escapes and both literal decorations', () => {
    const annotated = firstAxiom(
      'AnnotationAssertion(rdfs:label :a "line\\ncr\\rtab\\tquote\\"slash\\\\end")',
    );
    expect(annotated).toEqual({
      kind: 'annotationAssertion',
      property: 'http://www.w3.org/2000/01/rdf-schema#label',
      subject: { kind: 'iri', value: 'http://ex/a' },
      value: {
        kind: 'literal',
        literal: { lexical: 'line\ncr\rtab\tquote"slash\\end' },
      },
    });
    const typed = doc('AnnotationAssertion(rdfs:label :a "5"^^xsd:integer)').axioms[0]!.axiom;
    expect(typed).toMatchObject({
      kind: 'annotationAssertion',
      value: {
        kind: 'literal',
        literal: { lexical: '5', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
      },
    });
    const tagged = doc('AnnotationAssertion(rdfs:label :a "bonjour"@fr-CA)').axioms[0]!.axiom;
    expect(tagged).toMatchObject({
      kind: 'annotationAssertion',
      value: { kind: 'literal', literal: { lexical: 'bonjour', language: 'fr-CA' } },
    });
  });

  it('reads anonymous individuals and annotation subjects', () => {
    expect(firstAxiom('ClassAssertion(:A _:b1)')).toEqual({
      kind: 'classAssertion',
      cls: { kind: 'class', iri: 'http://ex/A' },
      individual: { kind: 'anonymous', id: 'b1' },
    });
    expect(firstAxiom('AnnotationAssertion(rdfs:comment _:n "note")')).toMatchObject({
      subject: { kind: 'anonymous', id: 'n' },
    });
    expect(firstAxiom('AnnotationAssertion(rdfs:comment :a _:v)')).toMatchObject({
      value: { kind: 'anonymous', id: 'v' },
    });
    expect(firstAxiom('AnnotationAssertion(rdfs:seeAlso :a :b)')).toEqual({
      kind: 'annotationAssertion',
      property: 'http://www.w3.org/2000/01/rdf-schema#seeAlso',
      subject: { kind: 'iri', value: 'http://ex/a' },
      value: { kind: 'iri', value: 'http://ex/b' },
    });
    fails(
      'Prefix(:=<http://ex/>)Ontology(ClassAssertion(:A _:))',
      /anonymous individual needs a label/,
    );
    fails('Prefix(:=<http://ex/>)Ontology(ClassAssertion(:A :b :c))', /expected "\)"/);
  });

  it('parses every axiom family', () => {
    const cases: [string, string][] = [
      ['Declaration(Class(:A))', 'declaration'],
      ['Declaration(Datatype(:D))', 'declaration'],
      ['Declaration(ObjectProperty(:op))', 'declaration'],
      ['Declaration(DataProperty(:dp))', 'declaration'],
      ['Declaration(AnnotationProperty(:ap))', 'declaration'],
      ['Declaration(NamedIndividual(:i))', 'declaration'],
      ['SubClassOf(:A :B)', 'subClassOf'],
      ['EquivalentClasses(:A :B :C)', 'equivalentClasses'],
      ['DisjointClasses(:A :B)', 'disjointClasses'],
      ['DisjointUnion(:A :B :C)', 'disjointUnion'],
      ['SubObjectPropertyOf(:p :q)', 'subObjectPropertyOf'],
      ['SubObjectPropertyOf(ObjectPropertyChain(:p :q) :r)', 'subObjectPropertyOf'],
      ['EquivalentObjectProperties(:p :q)', 'equivalentObjectProperties'],
      ['DisjointObjectProperties(:p :q :r)', 'disjointObjectProperties'],
      ['InverseObjectProperties(:p :q)', 'inverseObjectProperties'],
      ['ObjectPropertyDomain(:p :A)', 'objectPropertyDomain'],
      ['ObjectPropertyRange(:p :A)', 'objectPropertyRange'],
      ['FunctionalObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['InverseFunctionalObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['ReflexiveObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['IrreflexiveObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['SymmetricObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['AsymmetricObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['TransitiveObjectProperty(:p)', 'objectPropertyCharacteristic'],
      ['SubDataPropertyOf(:p :q)', 'subDataPropertyOf'],
      ['EquivalentDataProperties(:p :q)', 'equivalentDataProperties'],
      ['DisjointDataProperties(:p :q :r)', 'disjointDataProperties'],
      ['DataPropertyDomain(:p :A)', 'dataPropertyDomain'],
      ['DataPropertyRange(:p xsd:integer)', 'dataPropertyRange'],
      ['FunctionalDataProperty(:p)', 'functionalDataProperty'],
      ['DatatypeDefinition(:D DataOneOf("1"^^xsd:integer))', 'datatypeDefinition'],
      ['HasKey(:A (:p) (:q))', 'hasKey'],
      ['HasKey(:A () ())', 'hasKey'],
      ['SameIndividual(:a :b)', 'sameIndividual'],
      ['DifferentIndividuals(:a :b :c)', 'differentIndividuals'],
      ['ClassAssertion(:A :a)', 'classAssertion'],
      ['ObjectPropertyAssertion(:p :a :b)', 'objectPropertyAssertion'],
      ['NegativeObjectPropertyAssertion(:p :a :b)', 'negativeObjectPropertyAssertion'],
      ['DataPropertyAssertion(:p :a "v")', 'dataPropertyAssertion'],
      ['NegativeDataPropertyAssertion(:p :a "v"^^xsd:string)', 'negativeDataPropertyAssertion'],
      ['AnnotationAssertion(rdfs:label :a "x")', 'annotationAssertion'],
      ['SubAnnotationPropertyOf(rdfs:label :ap)', 'subAnnotationPropertyOf'],
      ['AnnotationPropertyDomain(rdfs:seeAlso <http://ex/d>)', 'annotationPropertyDomain'],
      ['AnnotationPropertyRange(rdfs:seeAlso <http://ex/r>)', 'annotationPropertyRange'],
    ];
    for (const [body, kind] of cases) {
      expect(firstAxiom(body).kind).toBe(kind);
    }
  });

  it('fills the fields of the structural axioms', () => {
    expect(firstAxiom('HasKey(:A (:p ObjectInverseOf(:inv)) (:d))')).toEqual({
      kind: 'hasKey',
      cls: { kind: 'class', iri: 'http://ex/A' },
      objectProperties: [
        { kind: 'property', iri: 'http://ex/p' },
        { kind: 'inverse', property: { kind: 'property', iri: 'http://ex/inv' } },
      ],
      dataProperties: ['http://ex/d'],
    });
    expect(firstAxiom('ObjectPropertyAssertion(ObjectInverseOf(:p) :a :b)')).toMatchObject({
      property: { kind: 'inverse', property: { kind: 'property', iri: 'http://ex/p' } },
    });
    expect(firstAxiom('SubObjectPropertyOf(ObjectPropertyChain(:p :q) :r)')).toEqual({
      kind: 'subObjectPropertyOf',
      sub: {
        chain: [
          { kind: 'property', iri: 'http://ex/p' },
          { kind: 'property', iri: 'http://ex/q' },
        ],
      },
      sup: { kind: 'property', iri: 'http://ex/r' },
    });
    expect(firstAxiom('DisjointUnion(:A :B :C)')).toMatchObject({
      iri: 'http://ex/A',
      items: [
        { kind: 'class', iri: 'http://ex/B' },
        { kind: 'class', iri: 'http://ex/C' },
      ],
    });
  });

  it('reads every class expression with and without a filler', () => {
    const expression = (body: string) => {
      const parsed = firstAxiom(`SubClassOf(${body} :Top)`);
      expect(parsed.kind).toBe('subClassOf');
      return parsed.kind === 'subClassOf' ? parsed.sub : undefined;
    };
    expect(expression('ObjectIntersectionOf(:A :B)')).toMatchObject({ kind: 'intersection' });
    expect(expression('ObjectUnionOf(:A :B)')).toMatchObject({ kind: 'union' });
    expect(expression('ObjectComplementOf(:A)')).toMatchObject({ kind: 'complement' });
    expect(expression('ObjectOneOf(:a :b)')).toMatchObject({ kind: 'oneOf' });
    expect(expression('ObjectSomeValuesFrom(:p :A)')).toMatchObject({ kind: 'someValuesFrom' });
    expect(expression('ObjectAllValuesFrom(:p :A)')).toMatchObject({ kind: 'allValuesFrom' });
    expect(expression('ObjectHasValue(:p :a)')).toMatchObject({ kind: 'hasValue' });
    expect(expression('ObjectHasSelf(:p)')).toMatchObject({ kind: 'hasSelf' });
    expect(expression('ObjectMinCardinality(2 :p)')).toMatchObject({
      kind: 'cardinality',
      cardinality: 'min',
      value: 2,
    });
    expect(expression('ObjectMaxCardinality(3 :p :A)')).toMatchObject({
      kind: 'cardinality',
      cardinality: 'max',
      value: 3,
      filler: { kind: 'class', iri: 'http://ex/A' },
    });
    expect(expression('ObjectExactCardinality(0 :p)')).toMatchObject({
      kind: 'cardinality',
      cardinality: 'exact',
      value: 0,
    });
    expect(expression('DataSomeValuesFrom(:d xsd:integer)')).toEqual({
      kind: 'dataSomeValuesFrom',
      properties: ['http://ex/d'],
      range: { kind: 'datatype', iri: 'http://www.w3.org/2001/XMLSchema#integer' },
    });
    expect(expression('DataAllValuesFrom(:d :e DataOneOf("a"))')).toEqual({
      kind: 'dataAllValuesFrom',
      properties: ['http://ex/d', 'http://ex/e'],
      range: { kind: 'oneOf', literals: [{ lexical: 'a' }] },
    });
    expect(expression('DataHasValue(:d "v"@en)')).toMatchObject({
      kind: 'dataHasValue',
      property: 'http://ex/d',
      literal: { lexical: 'v', language: 'en' },
    });
    expect(expression('DataMinCardinality(1 :d)')).toMatchObject({
      kind: 'dataCardinality',
      cardinality: 'min',
      value: 1,
      property: 'http://ex/d',
    });
    expect(expression('DataMaxCardinality(2 :d xsd:integer)')).toMatchObject({
      kind: 'dataCardinality',
      cardinality: 'max',
      value: 2,
      range: { kind: 'datatype', iri: 'http://www.w3.org/2001/XMLSchema#integer' },
    });
    expect(expression('DataExactCardinality(1 :d DataUnionOf(xsd:int xsd:long))')).toMatchObject({
      kind: 'dataCardinality',
      cardinality: 'exact',
      range: { kind: 'union' },
    });
    expect(expression('ex:Qualified')).toEqual({ kind: 'class', iri: 'http://ex/Qualified' });
    expect(
      parseFunctional('Prefix(Ex:=<http://upper/>)Ontology(SubClassOf(Ex:A Ex:B))', undefined)
        .axioms[0]!.axiom,
    ).toEqual({
      kind: 'subClassOf',
      sub: { kind: 'class', iri: 'http://upper/A' },
      sup: { kind: 'class', iri: 'http://upper/B' },
    });
  });

  it('reads every data range form', () => {
    const range = (body: string) => {
      const parsed = firstAxiom(`DataPropertyRange(:p ${body})`);
      expect(parsed.kind).toBe('dataPropertyRange');
      return parsed.kind === 'dataPropertyRange' ? parsed.range : undefined;
    };
    expect(range('xsd:string')).toEqual({
      kind: 'datatype',
      iri: 'http://www.w3.org/2001/XMLSchema#string',
    });
    expect(range('DataIntersectionOf(xsd:int xsd:long)')).toMatchObject({ kind: 'intersection' });
    expect(range('DataUnionOf(xsd:int xsd:long)')).toMatchObject({ kind: 'union' });
    expect(range('DataComplementOf(xsd:int)')).toMatchObject({ kind: 'complement' });
    expect(range('DataOneOf("a" "b"^^xsd:string)')).toMatchObject({ kind: 'oneOf' });
    expect(
      range(
        'DatatypeRestriction(xsd:integer xsd:minInclusive "1"^^xsd:integer xsd:maxInclusive "9"^^xsd:integer)',
      ),
    ).toEqual({
      kind: 'restriction',
      datatype: 'http://www.w3.org/2001/XMLSchema#integer',
      facets: [
        {
          facet: 'http://www.w3.org/2001/XMLSchema#minInclusive',
          literal: { lexical: '1', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
        },
        {
          facet: 'http://www.w3.org/2001/XMLSchema#maxInclusive',
          literal: { lexical: '9', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
        },
      ],
    });
  });

  it('reads axiom annotations and nested annotations', () => {
    const annotated = firstAxiom(
      'SubClassOf(Annotation(Annotation(rdfs:comment "inner") rdfs:label "outer") :A :B)',
    );
    expect(annotated).toMatchObject({
      kind: 'subClassOf',
      sub: { kind: 'class', iri: 'http://ex/A' },
      sup: { kind: 'class', iri: 'http://ex/B' },
    });
    const entry = doc(
      'SubClassOf(Annotation(Annotation(rdfs:comment "inner") rdfs:label "outer") :A :B)',
    ).axioms[0]!;
    expect(entry.annotations).toEqual([
      {
        property: 'http://www.w3.org/2000/01/rdf-schema#label',
        value: { kind: 'literal', literal: { lexical: 'outer' } },
        annotations: [
          {
            property: 'http://www.w3.org/2000/01/rdf-schema#comment',
            value: { kind: 'literal', literal: { lexical: 'inner' } },
            annotations: [],
          },
        ],
      },
    ]);
    expect(firstAxiom('Declaration(Annotation(rdfs:comment "decl") Class(:A))')).toMatchObject({
      kind: 'declaration',
      iri: 'http://ex/A',
    });
  });

  it('refuses arity and shape violations with a located syntax error', () => {
    fails('Prefix(:=<http://ex/>)Ontology(EquivalentClasses(:A))', /needs at least 2 argument/);
    fails('Prefix(:=<http://ex/>)Ontology(DisjointUnion(:A :B))', /needs at least 2 argument/);
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubClassOf(ObjectIntersectionOf(:A) :B))',
      /needs at least 2 argument/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubClassOf(:A DataSomeValuesFrom(:d DataUnionOf(xsd:int))))',
      /needs at least 2 argument/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyRange(:p DataOneOf()))',
      /needs at least 1 argument/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(DataPropertyRange(:p DatatypeRestriction(xsd:int)))',
      /needs at least one facet/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubClassOf(:A DataSomeValuesFrom()))',
      /needs a data range/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubClassOf(:A DataSomeValuesFrom(:d)))',
      /needs at least one data property/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubClassOf(:A DataSomeValuesFrom(DataOneOf("1"))))',
      /needs at least one data property/,
    );
    fails('Prefix(:=<http://ex/>)Ontology(Declaration(:A))', /Declaration needs/);
    fails('Prefix(:=<http://ex/>)Ontology(Declaration(Thing(:A)))', /Declaration needs/);
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubObjectPropertyOf(ObjectPropertyChain(:p) :q))',
      /ObjectPropertyChain needs at least 2 argument/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(EquivalentClasses(:A :B',
      /unterminated EquivalentClasses/,
    );
    fails(
      'Prefix(:=<http://ex/>)Ontology(SubClassOf(ObjectMinCardinality(:p) :A))',
      /expected a non-negative integer/,
    );
  });
});
