/**
 * The OWL 2 XML Serialization reader: namespaces, xml:base, prefixes, literals, every element of
 * the schema, and the refusal paths for malformed or misplaced elements.
 */
import { describe, expect, it } from 'vitest';
import { parseOwlXml } from '../owl/owlxml.js';
import { OwlSyntaxError } from '../owl/types.js';
import { parseXml } from '../text/xml.js';

const OWL = 'http://www.w3.org/2002/07/owl#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

function parseRoot(markup: string, base?: string) {
  return parseOwlXml(parseXml(markup), base);
}

function failsRoot(markup: string, pattern: RegExp, base?: string): void {
  expect(() => parseRoot(markup, base)).toThrow(OwlSyntaxError);
  expect(() => parseRoot(markup, base)).toThrow(pattern);
}

function rootOf(body: string, attrs = '', base?: string) {
  return parseRoot(`<Ontology xmlns="${OWL}" ${attrs}>${body}</Ontology>`, base);
}

function fails(body: string, pattern: RegExp, attrs = '', base?: string): void {
  expect(() => rootOf(body, attrs, base)).toThrow(OwlSyntaxError);
  expect(() => rootOf(body, attrs, base)).toThrow(pattern);
}

function failsP(body: string, pattern: RegExp): void {
  fails(`${PREFIXES}${body}`, pattern);
}

const PREFIXES =
  '<Prefix name="ex" IRI="http://ex/"/>' +
  '<Prefix name="xsd" IRI="http://www.w3.org/2001/XMLSchema#"/>' +
  '<Prefix name="rdfs" IRI="http://www.w3.org/2000/01/rdf-schema#"/>';

function axioms(body: string, attrs = '') {
  return rootOf(PREFIXES + body, attrs).axioms;
}

function first(body: string, attrs = '') {
  const parsed = axioms(body, attrs);
  expect(parsed).toHaveLength(1);
  return parsed[0]!.axiom;
}

describe('owl-xml document', () => {
  it('reads the root element with prefixed and default OWL namespaces', () => {
    const parsed = parseRoot(
      `<owl:Ontology xmlns:owl="${OWL}" ontologyIRI="http://ex/o" versionIRI="http://ex/v"><owl:Declaration><owl:Class IRI="http://ex/A"/></owl:Declaration></owl:Ontology>`,
    );
    expect(parsed.ontologyIri).toBe('http://ex/o');
    expect(parsed.versionIri).toBe('http://ex/v');
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://ex/A',
    });
  });

  it('refuses a root that is not an OWL Ontology element', () => {
    failsRoot('<Other xmlns="http://www.w3.org/2002/07/owl#"/>', /root element must be <Ontology>/);
    failsRoot('<Ontology xmlns="http://example.org/"/>', /root element must be <Ontology>/);
    failsRoot('<Ontology/>', /root element must be <Ontology>/);
  });

  it('reads the header: ontology and version IRIs, empty IRIs, imports and annotations', () => {
    const parsed = rootOf(
      '<Import>http://ex/imported</Import><Annotation><AnnotationProperty abbreviatedIRI="rdfs:comment"/><Literal>top</Literal></Annotation><Declaration><Class IRI="http://ex/A"/></Declaration>',
      'ontologyIRI="http://base.example/onto" versionIRI="http://base.example/v1"',
      'http://base.example/doc',
    );
    expect(parsed.ontologyIri).toBe('http://base.example/onto');
    expect(parsed.versionIri).toBe('http://base.example/v1');
    expect(parsed.imports).toEqual(['http://ex/imported']);
    expect(parsed.annotations).toEqual([
      {
        property: `${RDFS}comment`,
        value: { kind: 'literal', literal: { lexical: 'top' } },
        annotations: [],
      },
    ]);
    const empty = rootOf(
      '<Declaration><Class IRI="http://ex/A"/></Declaration>',
      'ontologyIRI="" versionIRI=""',
    );
    expect(empty.ontologyIri).toBeUndefined();
    expect(empty.versionIri).toBeUndefined();
    const relative = rootOf(
      '<Declaration><Class IRI="http://ex/A"/></Declaration>',
      'ontologyIRI="onto" versionIRI="v1"',
      'http://base.example/doc',
    );
    expect(relative.ontologyIri).toBe('http://base.example/onto');
    expect(relative.versionIri).toBe('http://base.example/v1');
  });

  it('resolves xml:base inheritance and refuses relative IRIs without a base', () => {
    const parsed = rootOf(
      '<Declaration><Class IRI="#A"/></Declaration>',
      'xml:base="http://inherited.example/dir/"',
    );
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://inherited.example/dir/#A',
    });
    const nested = rootOf(
      '<Declaration xml:base="sub/"><Class IRI="A"/></Declaration>',
      'xml:base="http://top.example/dir/"',
    );
    expect(nested.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://top.example/dir/sub/A',
    });
    fails('<Declaration><Class IRI="A"/></Declaration>', /relative IRI "A" has no base IRI/);
    fails(
      '<Declaration><Class IRI="A"/></Declaration>',
      /relative IRI "A" has no base IRI/,
      'xml:base="relative/"',
    );
    expect(
      rootOf('<Declaration><Class IRI="A"/></Declaration>', '', 'http://doc.example/x').axioms[0]!
        .axiom,
    ).toEqual({ kind: 'declaration', entity: 'Class', iri: 'http://doc.example/A' });
  });

  it('declares document-scoped prefixes and reads their abbreviated IRIs', () => {
    const parsed = rootOf(
      `${PREFIXES}<Declaration><Class abbreviatedIRI="ex:A"/></Declaration><Import>http://ex/other</Import>`,
    );
    expect(parsed.imports).toEqual(['http://ex/other']);
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://ex/A',
    });
    expect(
      rootOf('<Declaration><Class abbreviatedIRI="xsd:string"/></Declaration>').axioms[0]!.axiom,
    ).toEqual({ kind: 'declaration', entity: 'Class', iri: `${XSD}string` });
    fails(
      `${PREFIXES}<Declaration><Class abbreviatedIRI="nope:A"/></Declaration>`,
      /undeclared prefix "nope"/,
    );
    fails(
      `${PREFIXES}<Declaration><Class abbreviatedIRI="WithoutColon"/></Declaration>`,
      /not an abbreviated IRI/,
    );
    fails(
      '<Prefix name="ex"/><Declaration><Class IRI="http://ex/A"/></Declaration>',
      /Prefix needs both a name and an IRI/,
    );
    fails(
      '<Prefix IRI="http://ex/"/><Declaration><Class IRI="http://ex/A"/></Declaration>',
      /Prefix needs both a name and an IRI/,
    );
    fails(
      '<Prefix name="ex" IRI="relative/"/><Declaration><Class abbreviatedIRI="ex:A"/></Declaration>',
      /relative IRI "relative\/" has no base IRI/,
    );
  });

  it('reads imports and skips Prefix elements, and refuses an empty import', () => {
    const parsed = rootOf(`${PREFIXES}<Import> http://ex/other </Import>`);
    expect(parsed.imports).toEqual(['http://ex/other']);
    fails('<Import>  </Import>', /<Import> is empty/);
    fails('<Import><Nested/></Import>', /must contain text only|not in the OWL namespace/);
  });

  it('treats xml:lang as a filter and whitespace-only text as padding', () => {
    const parsed = rootOf(`  <Declaration>\n    <Class IRI="http://ex/A"/>\n  </Declaration>\n`);
    expect(parsed.axioms).toHaveLength(1);
    fails('stray text<Declaration><Class IRI="http://ex/A"/></Declaration>', /unexpected text/);
    fails(
      '<Declaration><Class IRI="http://ex/A">text</Class></Declaration>',
      /unexpected text inside <Class>/,
    );
    fails(
      '<Declaration><Class IRI="http://ex/A"><Datatype abbreviatedIRI="xsd:int"/></Class></Declaration>',
      /<Class> must be empty/,
    );
  });

  it('reads every entity element with IRI or abbreviatedIRI and refuses both or neither', () => {
    const kinds: [string, string][] = [
      ['Class', 'Class'],
      ['Datatype', 'Datatype'],
      ['ObjectProperty', 'ObjectProperty'],
      ['DataProperty', 'DataProperty'],
      ['AnnotationProperty', 'AnnotationProperty'],
      ['NamedIndividual', 'NamedIndividual'],
    ];
    for (const [element, entity] of kinds) {
      expect(first(`<Declaration><${element} IRI="http://ex/X"/></Declaration>`)).toEqual({
        kind: 'declaration',
        entity,
        iri: 'http://ex/X',
      });
    }
    fails(
      '<Declaration><Class IRI="http://ex/A" abbreviatedIRI="ex:A"/></Declaration>',
      /carries both IRI and abbreviatedIRI/,
    );
    fails('<Declaration><Class/></Declaration>', /needs an IRI or abbreviatedIRI/);
  });

  it('reads literals with xml:lang or datatypeIRI, and refuses both', () => {
    const literal = (body: string) =>
      first(
        `<AnnotationAssertion><AnnotationProperty IRI="${RDFS}label"/><IRI>http://ex/a</IRI>${body}</AnnotationAssertion>`,
      );
    expect(literal('<Literal xml:lang="en">hello</Literal>')).toMatchObject({
      value: { kind: 'literal', literal: { lexical: 'hello', language: 'en' } },
    });
    expect(
      literal('<Literal datatypeIRI="http://www.w3.org/2001/XMLSchema#string">5</Literal>'),
    ).toMatchObject({
      value: { kind: 'literal', literal: { lexical: '5', datatype: `${XSD}string` } },
    });
    expect(literal('<Literal>plain</Literal>')).toMatchObject({
      value: { kind: 'literal', literal: { lexical: 'plain' } },
    });
    fails(
      `<AnnotationAssertion><AnnotationProperty IRI="${RDFS}label"/><IRI>http://ex/a</IRI><Literal xml:lang="en" datatypeIRI="${XSD}string">x</Literal></AnnotationAssertion>`,
      /cannot carry both xml:lang and datatypeIRI/,
    );
    fails(
      `<AnnotationAssertion><AnnotationProperty IRI="${RDFS}label"/><IRI>http://ex/a</IRI><Literal datatypeIRI="rel">x</Literal></AnnotationAssertion>`,
      /relative IRI "rel" has no base IRI/,
    );
    fails(
      `<AnnotationAssertion><AnnotationProperty IRI="${RDFS}label"/><IRI>http://ex/a</IRI><Literal><Class/></Literal></AnnotationAssertion>`,
      /must contain text only/,
    );
  });

  it('reads anonymous individuals and refuses a missing nodeID', () => {
    expect(
      first(
        '<ClassAssertion><Class IRI="http://ex/A"/><AnonymousIndividual nodeID="n1"/></ClassAssertion>',
      ),
    ).toEqual({
      kind: 'classAssertion',
      cls: { kind: 'class', iri: 'http://ex/A' },
      individual: { kind: 'anonymous', id: 'n1' },
    });
    fails(
      '<ClassAssertion><Class IRI="http://ex/A"/><AnonymousIndividual/></ClassAssertion>',
      /AnonymousIndividual needs a nodeID/,
    );
    fails(
      '<ClassAssertion><Class IRI="http://ex/A"/><AnonymousIndividual nodeID=" "/></ClassAssertion>',
      /AnonymousIndividual needs a nodeID/,
    );
    fails(
      '<ClassAssertion><Class IRI="http://ex/A"/><DataProperty IRI="http://ex/p"/></ClassAssertion>',
      /is not an individual/,
    );
  });

  it('reads annotation assertions with IRI, abbreviated IRI, anonymous individual and literal values', () => {
    const assertion = (subject: string, value: string) =>
      first(
        `<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/>${subject}${value}</AnnotationAssertion>`,
      );
    expect(assertion('<IRI>http://ex/a</IRI>', '<IRI>http://ex/b</IRI>')).toEqual({
      kind: 'annotationAssertion',
      property: `${RDFS}label`,
      subject: { kind: 'iri', value: 'http://ex/a' },
      value: { kind: 'iri', value: 'http://ex/b' },
    });
    expect(
      assertion('<IRI>http://ex/a</IRI>', '<AbbreviatedIRI> ex:b </AbbreviatedIRI>'),
    ).toMatchObject({
      value: { kind: 'iri', value: 'http://ex/b' },
    });
    expect(
      assertion('<AbbreviatedIRI> ex:a </AbbreviatedIRI>', '<AnonymousIndividual nodeID="v"/>'),
    ).toMatchObject({
      subject: { kind: 'iri', value: 'http://ex/a' },
      value: { kind: 'anonymous', id: 'v' },
    });
    expect(assertion('<AnonymousIndividual nodeID="s"/>', '<Literal>x</Literal>')).toMatchObject({
      subject: { kind: 'anonymous', id: 's' },
      value: { kind: 'literal', literal: { lexical: 'x' } },
    });
    fails(
      '<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/><Class IRI="http://ex/a"/><Literal>x</Literal></AnnotationAssertion>',
      /is not an annotation subject/,
    );
    fails(
      '<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/><IRI>http://ex/a</IRI><Class IRI="http://ex/b"/></AnnotationAssertion>',
      /is not an annotation value/,
    );
    fails(
      `<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/><IRI></IRI><Literal>x</Literal></AnnotationAssertion>`,
      /<IRI> is empty/,
    );
    fails(
      `<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/><AbbreviatedIRI>nope:A</AbbreviatedIRI><Literal>x</Literal></AnnotationAssertion>`,
      /undeclared prefix "nope"/,
    );
    fails(
      '<AnnotationAssertion><Class IRI="http://ex/p"/><IRI>http://ex/a</IRI><Literal>x</Literal></AnnotationAssertion>',
      /expected <AnnotationProperty>/,
    );
  });

  it('reads annotations with nested annotation children', () => {
    const annotated = first(
      `<SubClassOf><Annotation><Annotation><AnnotationProperty abbreviatedIRI="rdfs:comment"/><Literal>inner</Literal></Annotation><AnnotationProperty abbreviatedIRI="rdfs:label"/><Literal>outer</Literal></Annotation><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></SubClassOf>`,
    );
    expect(annotated).toEqual({
      kind: 'subClassOf',
      sub: { kind: 'class', iri: 'http://ex/A' },
      sup: { kind: 'class', iri: 'http://ex/B' },
    });
    const entry = axioms(
      `<SubClassOf><Annotation><Annotation><AnnotationProperty abbreviatedIRI="rdfs:comment"/><Literal>inner</Literal></Annotation><AnnotationProperty abbreviatedIRI="rdfs:label"/><Literal>outer</Literal></Annotation><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></SubClassOf>`,
    )[0]!;
    expect(entry.annotations[0]).toMatchObject({
      property: `${RDFS}label`,
      value: { kind: 'literal', literal: { lexical: 'outer' } },
    });
    expect(entry.annotations[0]!.annotations[0]).toMatchObject({
      property: `${RDFS}comment`,
      value: { kind: 'literal', literal: { lexical: 'inner' } },
    });
    fails(
      '<SubClassOf><Annotation><AnnotationProperty abbreviatedIRI="rdfs:label"/></Annotation><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></SubClassOf>',
      /Annotation needs a property and one value/,
    );
    fails(
      '<SubClassOf><Annotation><Class IRI="http://ex/A"/><Literal>x</Literal></Annotation><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></SubClassOf>',
      /expected <AnnotationProperty>/,
    );
  });

  it('reads every class expression construct', () => {
    const expression = (body: string) => {
      const parsed = first(`<SubClassOf>${body}<Class IRI="http://ex/Top"/></SubClassOf>`);
      return parsed.kind === 'subClassOf' ? parsed.sub : undefined;
    };
    expect(expression('<Class abbreviatedIRI="ex:A"/>')).toEqual({
      kind: 'class',
      iri: 'http://ex/A',
    });
    expect(
      expression(
        '<ObjectIntersectionOf><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></ObjectIntersectionOf>',
      ),
    ).toMatchObject({ kind: 'intersection' });
    expect(
      expression(
        '<ObjectUnionOf><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></ObjectUnionOf>',
      ),
    ).toMatchObject({ kind: 'union' });
    expect(
      expression('<ObjectComplementOf><Class IRI="http://ex/A"/></ObjectComplementOf>'),
    ).toMatchObject({ kind: 'complement' });
    expect(
      expression(
        '<ObjectOneOf><NamedIndividual abbreviatedIRI="ex:a"/><AnonymousIndividual nodeID="n"/></ObjectOneOf>',
      ),
    ).toMatchObject({ kind: 'oneOf' });
    expect(
      expression(
        '<ObjectSomeValuesFrom><ObjectProperty abbreviatedIRI="ex:p"/><Class IRI="http://ex/A"/></ObjectSomeValuesFrom>',
      ),
    ).toMatchObject({ kind: 'someValuesFrom' });
    expect(
      expression(
        '<ObjectAllValuesFrom><ObjectInverseOf><ObjectProperty abbreviatedIRI="ex:p"/></ObjectInverseOf><Class IRI="http://ex/A"/></ObjectAllValuesFrom>',
      ),
    ).toMatchObject({ kind: 'allValuesFrom' });
    expect(
      expression(
        '<ObjectHasValue><ObjectProperty abbreviatedIRI="ex:p"/><NamedIndividual abbreviatedIRI="ex:a"/></ObjectHasValue>',
      ),
    ).toMatchObject({ kind: 'hasValue' });
    expect(
      expression('<ObjectHasSelf><ObjectProperty abbreviatedIRI="ex:p"/></ObjectHasSelf>'),
    ).toMatchObject({ kind: 'hasSelf' });
    expect(
      expression(
        '<ObjectMinCardinality cardinality="2"><ObjectProperty abbreviatedIRI="ex:p"/></ObjectMinCardinality>',
      ),
    ).toMatchObject({ kind: 'cardinality', cardinality: 'min', value: 2 });
    expect(
      expression(
        '<ObjectMaxCardinality cardinality="3"><ObjectProperty abbreviatedIRI="ex:p"/><Class IRI="http://ex/A"/></ObjectMaxCardinality>',
      ),
    ).toMatchObject({
      kind: 'cardinality',
      cardinality: 'max',
      value: 3,
      filler: { kind: 'class' },
    });
    expect(
      expression(
        '<ObjectExactCardinality cardinality="0"><ObjectProperty abbreviatedIRI="ex:p"/></ObjectExactCardinality>',
      ),
    ).toMatchObject({ kind: 'cardinality', cardinality: 'exact', value: 0 });
    expect(
      expression(
        '<DataSomeValuesFrom><DataProperty abbreviatedIRI="ex:d"/><Datatype abbreviatedIRI="xsd:integer"/></DataSomeValuesFrom>',
      ),
    ).toEqual({
      kind: 'dataSomeValuesFrom',
      properties: ['http://ex/d'],
      range: { kind: 'datatype', iri: `${XSD}integer` },
    });
    expect(
      expression(
        '<DataAllValuesFrom><DataProperty abbreviatedIRI="ex:d"/><DataProperty abbreviatedIRI="ex:e"/><Datatype abbreviatedIRI="xsd:integer"/></DataAllValuesFrom>',
      ),
    ).toEqual({
      kind: 'dataAllValuesFrom',
      properties: ['http://ex/d', 'http://ex/e'],
      range: { kind: 'datatype', iri: `${XSD}integer` },
    });
    expect(
      expression(
        '<DataHasValue><DataProperty abbreviatedIRI="ex:d"/><Literal xml:lang="en">v</Literal></DataHasValue>',
      ),
    ).toMatchObject({ kind: 'dataHasValue', literal: { lexical: 'v', language: 'en' } });
    expect(
      expression(
        '<DataMinCardinality cardinality="1"><DataProperty abbreviatedIRI="ex:d"/></DataMinCardinality>',
      ),
    ).toMatchObject({ kind: 'dataCardinality', cardinality: 'min', value: 1 });
    expect(
      expression(
        '<DataMaxCardinality cardinality="2"><DataProperty abbreviatedIRI="ex:d"/><Datatype abbreviatedIRI="xsd:int"/></DataMaxCardinality>',
      ),
    ).toMatchObject({
      kind: 'dataCardinality',
      cardinality: 'max',
      value: 2,
      range: { kind: 'datatype' },
    });
    expect(
      expression(
        '<DataExactCardinality cardinality="1"><DataProperty abbreviatedIRI="ex:d"/><Datatype abbreviatedIRI="xsd:int"/></DataExactCardinality>',
      ),
    ).toMatchObject({
      kind: 'dataCardinality',
      cardinality: 'exact',
      value: 1,
      range: { kind: 'datatype' },
    });
  });

  it('refuses malformed class expressions', () => {
    const check = (expr: string, pattern: RegExp) =>
      failsP(`<SubClassOf>${expr}<Class IRI="http://ex/T"/></SubClassOf>`, pattern);
    const bad: [string, RegExp][] = [
      [
        '<ObjectIntersectionOf><Class IRI="http://ex/A"/></ObjectIntersectionOf>',
        /at least two class expressions/,
      ],
      [
        '<ObjectUnionOf><Class IRI="http://ex/A"/></ObjectUnionOf>',
        /at least two class expressions/,
      ],
      ['<ObjectComplementOf/>', /exactly one class expression/],
      [
        '<ObjectComplementOf><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></ObjectComplementOf>',
        /exactly one class expression/,
      ],
      ['<ObjectOneOf/>', /at least one individual/],
      [
        '<ObjectSomeValuesFrom><Class IRI="http://ex/A"/></ObjectSomeValuesFrom>',
        /needs a property and a class expression/,
      ],
      [
        '<ObjectAllValuesFrom><ObjectProperty abbreviatedIRI="ex:p"/></ObjectAllValuesFrom>',
        /needs a property and a class expression/,
      ],
      [
        '<ObjectHasValue><ObjectProperty abbreviatedIRI="ex:p"/></ObjectHasValue>',
        /needs a property and an individual/,
      ],
      ['<ObjectHasSelf/>', /exactly one property/],
      [
        '<ObjectMinCardinality><ObjectProperty abbreviatedIRI="ex:p"/></ObjectMinCardinality>',
        /non-negative integer cardinality/,
      ],
      [
        '<ObjectMinCardinality cardinality="-1"><ObjectProperty abbreviatedIRI="ex:p"/></ObjectMinCardinality>',
        /non-negative integer cardinality/,
      ],
      [
        '<ObjectMinCardinality cardinality="1"/>',
        /needs a property and at most one class expression/,
      ],
      [
        '<ObjectMaxCardinality cardinality="1"><ObjectProperty abbreviatedIRI="ex:p"/><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></ObjectMaxCardinality>',
        /needs a property and at most one class expression/,
      ],
      [
        '<DataSomeValuesFrom><Datatype abbreviatedIRI="xsd:int"/></DataSomeValuesFrom>',
        /at least one data property/,
      ],
      ['<DataSomeValuesFrom/>', /at least one data property/],
      [
        '<DataAllValuesFrom><DataProperty abbreviatedIRI="ex:d"/><Datatype abbreviatedIRI="xsd:int"/><Datatype abbreviatedIRI="xsd:int"/></DataAllValuesFrom>',
        /exactly one data range/,
      ],
      [
        '<DataHasValue><DataProperty abbreviatedIRI="ex:d"/></DataHasValue>',
        /needs a data property and a literal/,
      ],
      [
        '<DataHasValue><Class IRI="http://ex/A"/><Literal>x</Literal></DataHasValue>',
        /expected <DataProperty>/,
      ],
      [
        '<DataHasValue><DataProperty abbreviatedIRI="ex:d"/><Datatype abbreviatedIRI="xsd:int"/></DataHasValue>',
        /expected <Literal>/,
      ],
      [
        '<DataMinCardinality cardinality="x"><DataProperty abbreviatedIRI="ex:d"/></DataMinCardinality>',
        /non-negative integer cardinality/,
      ],
      ['<DataMinCardinality cardinality="1"/>', /needs a data property and at most one data range/],
      [
        '<DataExactCardinality cardinality="1"><DataProperty abbreviatedIRI="ex:d"/><Datatype abbreviatedIRI="xsd:int"/><Datatype abbreviatedIRI="xsd:int"/></DataExactCardinality>',
        /needs a data property and at most one data range/,
      ],
      [
        '<DataMaxCardinality cardinality="1"><Class IRI="http://ex/A"/></DataMaxCardinality>',
        /expected <DataProperty>/,
      ],
      ['<DataProperty abbreviatedIRI="ex:d"/>', /is not a class expression/],
      [
        '<ObjectSomeValuesFrom><ObjectInverseOf/><Class IRI="http://ex/A"/></ObjectSomeValuesFrom>',
        /ObjectInverseOf needs exactly one property expression/,
      ],
      [
        '<ObjectSomeValuesFrom><DataProperty abbreviatedIRI="ex:d"/><Class IRI="http://ex/A"/></ObjectSomeValuesFrom>',
        /is not an object property expression/,
      ],
    ];
    for (const [expr, pattern] of bad) check(expr, pattern);
  });

  it('reads every data range construct', () => {
    const range = (body: string) =>
      first(`<DataPropertyRange><DataProperty abbreviatedIRI="ex:d"/>${body}</DataPropertyRange>`);
    expect(range('<Datatype abbreviatedIRI="xsd:integer"/>')).toMatchObject({
      kind: 'dataPropertyRange',
      range: { kind: 'datatype', iri: `${XSD}integer` },
    });
    expect(
      range(
        '<DataIntersectionOf><Datatype abbreviatedIRI="xsd:int"/><Datatype abbreviatedIRI="xsd:long"/></DataIntersectionOf>',
      ),
    ).toMatchObject({ range: { kind: 'intersection' } });
    expect(
      range(
        '<DataUnionOf><Datatype abbreviatedIRI="xsd:int"/><Datatype abbreviatedIRI="xsd:long"/></DataUnionOf>',
      ),
    ).toMatchObject({ range: { kind: 'union' } });
    expect(
      range('<DataComplementOf><Datatype abbreviatedIRI="xsd:int"/></DataComplementOf>'),
    ).toMatchObject({ range: { kind: 'complement' } });
    expect(range('<DataOneOf><Literal>x</Literal></DataOneOf>')).toMatchObject({
      range: { kind: 'oneOf', literals: [{ lexical: 'x' }] },
    });
    expect(
      range(
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:integer"/><FacetRestriction facet="xsd:minInclusive"><Literal datatypeIRI="http://www.w3.org/2001/XMLSchema#integer">1</Literal></FacetRestriction><FacetRestriction facet="http://www.w3.org/2001/XMLSchema#maxInclusive"><Literal datatypeIRI="http://www.w3.org/2001/XMLSchema#integer">9</Literal></FacetRestriction></DatatypeRestriction>',
      ),
    ).toEqual({
      kind: 'dataPropertyRange',
      property: 'http://ex/d',
      range: {
        kind: 'restriction',
        datatype: `${XSD}integer`,
        facets: [
          {
            facet: `${XSD}minInclusive`,
            literal: { lexical: '1', datatype: `${XSD}integer` },
          },
          {
            facet: `${XSD}maxInclusive`,
            literal: { lexical: '9', datatype: `${XSD}integer` },
          },
        ],
      },
    });
  });

  it('refuses malformed data ranges and facets', () => {
    const range = (body: string, pattern: RegExp) =>
      failsP(
        `<DataPropertyRange><DataProperty abbreviatedIRI="ex:d"/>${body}</DataPropertyRange>`,
        pattern,
      );
    const bad: [string, RegExp][] = [
      ['<Datatype/>', /needs an IRI or abbreviatedIRI/],
      [
        '<DataIntersectionOf><Datatype abbreviatedIRI="xsd:int"/></DataIntersectionOf>',
        /at least two data ranges/,
      ],
      [
        '<DataUnionOf><Datatype abbreviatedIRI="xsd:int"/></DataUnionOf>',
        /at least two data ranges/,
      ],
      ['<DataComplementOf/>', /exactly one data range/],
      ['<DataOneOf/>', /at least one literal/],
      ['<DataOneOf><Class IRI="http://ex/A"/></DataOneOf>', /is not a Literal/],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/></DatatypeRestriction>',
        /needs a datatype and at least one facet/,
      ],
      [
        '<DatatypeRestriction><Class IRI="http://ex/A"/><FacetRestriction facet="xsd:minInclusive"><Literal/></FacetRestriction></DatatypeRestriction>',
        /is not a Datatype/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><Class IRI="http://ex/A"/></DatatypeRestriction>',
        /is not a FacetRestriction/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><FacetRestriction><Literal/></FacetRestriction></DatatypeRestriction>',
        /FacetRestriction needs a facet attribute/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><FacetRestriction facet="xsd:minInclusive"/></DatatypeRestriction>',
        /FacetRestriction needs one Literal/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><FacetRestriction facet="xsd:minInclusive"><Datatype abbreviatedIRI="xsd:int"/></FacetRestriction></DatatypeRestriction>',
        /is not a Literal/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><FacetRestriction facet="bad"><Literal/></FacetRestriction></DatatypeRestriction>',
        /not an abbreviated IRI/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><FacetRestriction facet="x:y"><Literal/></FacetRestriction></DatatypeRestriction>',
        /undeclared prefix "x"/,
      ],
      [
        '<DatatypeRestriction><Datatype abbreviatedIRI="xsd:int"/><FacetRestriction facet="bare"><Literal/></FacetRestriction></DatatypeRestriction>',
        /not an abbreviated IRI/,
      ],
      ['<Class IRI="http://ex/A"/>', /is not a data range/],
      ['<Other xmlns="http://example.org/"/>', /not in the OWL namespace/],
    ];
    for (const [body, pattern] of bad) range(body, pattern);
  });

  it('reads every axiom element', () => {
    const cases: [string, string][] = [
      ['<Declaration><Class IRI="http://ex/A"/></Declaration>', 'declaration'],
      [
        '<SubClassOf><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></SubClassOf>',
        'subClassOf',
      ],
      [
        '<EquivalentClasses><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></EquivalentClasses>',
        'equivalentClasses',
      ],
      [
        '<DisjointClasses><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></DisjointClasses>',
        'disjointClasses',
      ],
      [
        '<DisjointUnion><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/><Class IRI="http://ex/C"/></DisjointUnion>',
        'disjointUnion',
      ],
      [
        '<SubObjectPropertyOf><ObjectProperty abbreviatedIRI="ex:p"/><ObjectProperty abbreviatedIRI="ex:q"/></SubObjectPropertyOf>',
        'subObjectPropertyOf',
      ],
      [
        '<SubObjectPropertyOf><ObjectPropertyChain><ObjectProperty abbreviatedIRI="ex:p"/><ObjectProperty abbreviatedIRI="ex:q"/></ObjectPropertyChain><ObjectProperty abbreviatedIRI="ex:r"/></SubObjectPropertyOf>',
        'subObjectPropertyOf',
      ],
      [
        '<EquivalentObjectProperties><ObjectProperty abbreviatedIRI="ex:p"/><ObjectProperty abbreviatedIRI="ex:q"/></EquivalentObjectProperties>',
        'equivalentObjectProperties',
      ],
      [
        '<DisjointObjectProperties><ObjectProperty abbreviatedIRI="ex:p"/><ObjectProperty abbreviatedIRI="ex:q"/></DisjointObjectProperties>',
        'disjointObjectProperties',
      ],
      [
        '<InverseObjectProperties><ObjectProperty abbreviatedIRI="ex:p"/><ObjectProperty abbreviatedIRI="ex:q"/></InverseObjectProperties>',
        'inverseObjectProperties',
      ],
      [
        '<ObjectPropertyDomain><ObjectProperty abbreviatedIRI="ex:p"/><Class IRI="http://ex/A"/></ObjectPropertyDomain>',
        'objectPropertyDomain',
      ],
      [
        '<ObjectPropertyRange><ObjectProperty abbreviatedIRI="ex:p"/><Class IRI="http://ex/A"/></ObjectPropertyRange>',
        'objectPropertyRange',
      ],
      [
        '<FunctionalObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></FunctionalObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<InverseFunctionalObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></InverseFunctionalObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<ReflexiveObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></ReflexiveObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<IrreflexiveObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></IrreflexiveObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<SymmetricObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></SymmetricObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<AsymmetricObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></AsymmetricObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<TransitiveObjectProperty><ObjectProperty abbreviatedIRI="ex:p"/></TransitiveObjectProperty>',
        'objectPropertyCharacteristic',
      ],
      [
        '<SubDataPropertyOf><DataProperty abbreviatedIRI="ex:p"/><DataProperty abbreviatedIRI="ex:q"/></SubDataPropertyOf>',
        'subDataPropertyOf',
      ],
      [
        '<EquivalentDataProperties><DataProperty abbreviatedIRI="ex:p"/><DataProperty abbreviatedIRI="ex:q"/></EquivalentDataProperties>',
        'equivalentDataProperties',
      ],
      [
        '<DisjointDataProperties><DataProperty abbreviatedIRI="ex:p"/><DataProperty abbreviatedIRI="ex:q"/></DisjointDataProperties>',
        'disjointDataProperties',
      ],
      [
        '<DataPropertyDomain><DataProperty abbreviatedIRI="ex:p"/><Class IRI="http://ex/A"/></DataPropertyDomain>',
        'dataPropertyDomain',
      ],
      [
        '<DataPropertyRange><DataProperty abbreviatedIRI="ex:p"/><Datatype abbreviatedIRI="xsd:integer"/></DataPropertyRange>',
        'dataPropertyRange',
      ],
      [
        '<FunctionalDataProperty><DataProperty abbreviatedIRI="ex:p"/></FunctionalDataProperty>',
        'functionalDataProperty',
      ],
      [
        '<DatatypeDefinition><Datatype abbreviatedIRI="ex:D"/><Datatype abbreviatedIRI="xsd:integer"/></DatatypeDefinition>',
        'datatypeDefinition',
      ],
      [
        '<HasKey><Class IRI="http://ex/A"/><ObjectProperty abbreviatedIRI="ex:p"/><DataProperty abbreviatedIRI="ex:d"/></HasKey>',
        'hasKey',
      ],
      [
        '<SameIndividual><NamedIndividual abbreviatedIRI="ex:a"/><NamedIndividual abbreviatedIRI="ex:b"/></SameIndividual>',
        'sameIndividual',
      ],
      [
        '<DifferentIndividuals><NamedIndividual abbreviatedIRI="ex:a"/><NamedIndividual abbreviatedIRI="ex:b"/></DifferentIndividuals>',
        'differentIndividuals',
      ],
      [
        '<ClassAssertion><Class IRI="http://ex/A"/><NamedIndividual abbreviatedIRI="ex:a"/></ClassAssertion>',
        'classAssertion',
      ],
      [
        '<ObjectPropertyAssertion><ObjectProperty abbreviatedIRI="ex:p"/><NamedIndividual abbreviatedIRI="ex:a"/><NamedIndividual abbreviatedIRI="ex:b"/></ObjectPropertyAssertion>',
        'objectPropertyAssertion',
      ],
      [
        '<NegativeObjectPropertyAssertion><ObjectProperty abbreviatedIRI="ex:p"/><NamedIndividual abbreviatedIRI="ex:a"/><NamedIndividual abbreviatedIRI="ex:b"/></NegativeObjectPropertyAssertion>',
        'negativeObjectPropertyAssertion',
      ],
      [
        '<DataPropertyAssertion><DataProperty abbreviatedIRI="ex:d"/><NamedIndividual abbreviatedIRI="ex:a"/><Literal>v</Literal></DataPropertyAssertion>',
        'dataPropertyAssertion',
      ],
      [
        '<NegativeDataPropertyAssertion><DataProperty abbreviatedIRI="ex:d"/><NamedIndividual abbreviatedIRI="ex:a"/><Literal>v</Literal></NegativeDataPropertyAssertion>',
        'negativeDataPropertyAssertion',
      ],
      [
        '<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/><IRI>http://ex/a</IRI><Literal>x</Literal></AnnotationAssertion>',
        'annotationAssertion',
      ],
      [
        '<SubAnnotationPropertyOf><AnnotationProperty abbreviatedIRI="rdfs:label"/><AnnotationProperty abbreviatedIRI="rdfs:seeAlso"/></SubAnnotationPropertyOf>',
        'subAnnotationPropertyOf',
      ],
      [
        '<AnnotationPropertyDomain><AnnotationProperty abbreviatedIRI="rdfs:seeAlso"/><IRI>http://ex/d</IRI></AnnotationPropertyDomain>',
        'annotationPropertyDomain',
      ],
      [
        '<AnnotationPropertyRange><AnnotationProperty abbreviatedIRI="rdfs:seeAlso"/><AbbreviatedIRI>ex:r</AbbreviatedIRI></AnnotationPropertyRange>',
        'annotationPropertyRange',
      ],
    ];
    for (const [body, kind] of cases) {
      expect(first(body).kind).toBe(kind);
    }
    expect(
      first(
        '<HasKey><Class IRI="http://ex/A"/><ObjectProperty abbreviatedIRI="ex:p"/><DataProperty abbreviatedIRI="ex:d"/></HasKey>',
      ),
    ).toEqual({
      kind: 'hasKey',
      cls: { kind: 'class', iri: 'http://ex/A' },
      objectProperties: [{ kind: 'property', iri: 'http://ex/p' }],
      dataProperties: ['http://ex/d'],
    });
    expect(
      first(
        '<SubObjectPropertyOf><ObjectPropertyChain><ObjectProperty abbreviatedIRI="ex:p"/><ObjectProperty abbreviatedIRI="ex:q"/></ObjectPropertyChain><ObjectProperty abbreviatedIRI="ex:r"/></SubObjectPropertyOf>',
      ),
    ).toEqual({
      kind: 'subObjectPropertyOf',
      sub: {
        chain: [
          { kind: 'property', iri: 'http://ex/p' },
          { kind: 'property', iri: 'http://ex/q' },
        ],
      },
      sup: { kind: 'property', iri: 'http://ex/r' },
    });
  });

  it('refuses malformed axioms by element, argument count and argument type', () => {
    const bad: [string, RegExp][] = [
      ['<NotAnAxiom/>', /is not an OWL axiom/],
      [
        '<Declaration><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></Declaration>',
        /Declaration needs 1 argument/,
      ],
      ['<Declaration><ObjectPropertyChain/></Declaration>', /is not a declaration entity/],
      ['<SubClassOf><Class IRI="http://ex/A"/></SubClassOf>', /SubClassOf needs 2 argument/],
      [
        '<EquivalentClasses><Class IRI="http://ex/A"/></EquivalentClasses>',
        /EquivalentClasses needs at least two class expressions/,
      ],
      [
        '<DisjointClasses><Class IRI="http://ex/A"/></DisjointClasses>',
        /DisjointClasses needs at least two class expressions/,
      ],
      [
        '<DisjointUnion><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></DisjointUnion>',
        /DisjointUnion needs a class and at least two/,
      ],
      [
        '<DisjointUnion><NamedIndividual abbreviatedIRI="ex:a"/><Class IRI="http://ex/B"/><Class IRI="http://ex/C"/></DisjointUnion>',
        /expected <Class>/,
      ],
      [
        '<SubObjectPropertyOf><ObjectProperty abbreviatedIRI="ex:p"/></SubObjectPropertyOf>',
        /SubObjectPropertyOf needs 2 argument/,
      ],
      [
        '<SubObjectPropertyOf><ObjectPropertyChain><ObjectProperty abbreviatedIRI="ex:p"/></ObjectPropertyChain><ObjectProperty abbreviatedIRI="ex:r"/></SubObjectPropertyOf>',
        /ObjectPropertyChain needs at least two properties/,
      ],
      [
        '<EquivalentObjectProperties><ObjectProperty abbreviatedIRI="ex:p"/></EquivalentObjectProperties>',
        /needs at least two property expressions/,
      ],
      [
        '<DisjointObjectProperties><ObjectProperty abbreviatedIRI="ex:p"/></DisjointObjectProperties>',
        /needs at least two property expressions/,
      ],
      [
        '<InverseObjectProperties><ObjectProperty abbreviatedIRI="ex:p"/></InverseObjectProperties>',
        /InverseObjectProperties needs 2 argument/,
      ],
      [
        '<ObjectPropertyDomain><ObjectProperty abbreviatedIRI="ex:p"/></ObjectPropertyDomain>',
        /ObjectPropertyDomain needs 2 argument/,
      ],
      [
        '<ObjectPropertyRange><ObjectProperty abbreviatedIRI="ex:p"/></ObjectPropertyRange>',
        /ObjectPropertyRange needs 2 argument/,
      ],
      ['<FunctionalObjectProperty/>', /FunctionalObjectProperty needs 1 argument/],
      [
        '<SubDataPropertyOf><DataProperty abbreviatedIRI="ex:p"/></SubDataPropertyOf>',
        /SubDataPropertyOf needs 2 argument/,
      ],
      [
        '<EquivalentDataProperties><DataProperty abbreviatedIRI="ex:p"/></EquivalentDataProperties>',
        /needs at least two data properties/,
      ],
      [
        '<DisjointDataProperties><DataProperty abbreviatedIRI="ex:p"/></DisjointDataProperties>',
        /needs at least two data properties/,
      ],
      [
        '<DataPropertyDomain><Class IRI="http://ex/A"/><Class IRI="http://ex/B"/></DataPropertyDomain>',
        /expected <DataProperty>/,
      ],
      [
        '<DataPropertyRange><DataProperty abbreviatedIRI="ex:p"/></DataPropertyRange>',
        /DataPropertyRange needs 2 argument/,
      ],
      [
        '<FunctionalDataProperty><Class IRI="http://ex/A"/></FunctionalDataProperty>',
        /expected <DataProperty>/,
      ],
      [
        '<DatatypeDefinition><Datatype abbreviatedIRI="ex:D"/></DatatypeDefinition>',
        /DatatypeDefinition needs 2 argument/,
      ],
      [
        '<DatatypeDefinition><Class IRI="http://ex/A"/><Datatype abbreviatedIRI="xsd:int"/></DatatypeDefinition>',
        /expected <Datatype>/,
      ],
      ['<HasKey/>', /HasKey needs a class expression/],
      [
        '<SameIndividual><NamedIndividual abbreviatedIRI="ex:a"/></SameIndividual>',
        /SameIndividual needs at least two individuals/,
      ],
      [
        '<DifferentIndividuals><NamedIndividual abbreviatedIRI="ex:a"/></DifferentIndividuals>',
        /DifferentIndividuals needs at least two individuals/,
      ],
      [
        '<ClassAssertion><Class IRI="http://ex/A"/></ClassAssertion>',
        /ClassAssertion needs 2 argument/,
      ],
      [
        '<ObjectPropertyAssertion><ObjectProperty abbreviatedIRI="ex:p"/></ObjectPropertyAssertion>',
        /ObjectPropertyAssertion needs 3 argument/,
      ],
      [
        '<NegativeObjectPropertyAssertion><ObjectProperty abbreviatedIRI="ex:p"/></NegativeObjectPropertyAssertion>',
        /NegativeObjectPropertyAssertion needs 3 argument/,
      ],
      [
        '<DataPropertyAssertion><DataProperty abbreviatedIRI="ex:d"/><NamedIndividual abbreviatedIRI="ex:a"/></DataPropertyAssertion>',
        /DataPropertyAssertion needs 3 argument/,
      ],
      [
        '<DataPropertyAssertion><DataProperty abbreviatedIRI="ex:d"/><NamedIndividual abbreviatedIRI="ex:a"/><IRI>http://ex/v</IRI></DataPropertyAssertion>',
        /expected <Literal>/,
      ],
      [
        '<NegativeDataPropertyAssertion><DataProperty abbreviatedIRI="ex:d"/><NamedIndividual abbreviatedIRI="ex:a"/></NegativeDataPropertyAssertion>',
        /NegativeDataPropertyAssertion needs 3 argument/,
      ],
      [
        '<AnnotationAssertion><AnnotationProperty abbreviatedIRI="rdfs:label"/></AnnotationAssertion>',
        /AnnotationAssertion needs 3 argument/,
      ],
      [
        '<SubAnnotationPropertyOf><AnnotationProperty abbreviatedIRI="rdfs:label"/></SubAnnotationPropertyOf>',
        /SubAnnotationPropertyOf needs 2 argument/,
      ],
      [
        '<SubAnnotationPropertyOf><Class IRI="http://ex/A"/><AnnotationProperty abbreviatedIRI="rdfs:label"/></SubAnnotationPropertyOf>',
        /expected <AnnotationProperty>/,
      ],
      [
        '<AnnotationPropertyDomain><AnnotationProperty abbreviatedIRI="rdfs:seeAlso"/></AnnotationPropertyDomain>',
        /AnnotationPropertyDomain needs 2 argument/,
      ],
      [
        '<AnnotationPropertyRange><AnnotationProperty abbreviatedIRI="rdfs:seeAlso"/></AnnotationPropertyRange>',
        /AnnotationPropertyRange needs 2 argument/,
      ],
    ];
    for (const [body, pattern] of bad) {
      expect(() => first(body)).toThrow(OwlSyntaxError);
      expect(() => first(body)).toThrow(pattern);
    }
  });

  it('handles nested namespace declarations and elements outside the OWL namespace', () => {
    fails('<Other xmlns="http://example.org/"/>', /not in the OWL namespace/, '');
    const parsed = rootOf(
      '<Declaration xmlns:alt="http://www.w3.org/2002/07/owl#"><alt:Class xmlns="http://www.w3.org/2002/07/owl#" IRI="http://ex/A"/></Declaration>',
    );
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'declaration',
      entity: 'Class',
      iri: 'http://ex/A',
    });
    fails(
      '<Declaration><Class xmlns="http://example.org/" IRI="http://ex/A"/></Declaration>',
      /not in the OWL namespace/,
    );
    fails(
      '<Declaration><res:Class xmlns:res="http://example.org/" IRI="http://ex/A"/></Declaration>',
      /not in the OWL namespace/,
    );
    fails(
      '<Declaration><missing:Class IRI="http://ex/A"/></Declaration>',
      /not in the OWL namespace/,
    );
  });

  it('applies xml:base and namespace scope on nested annotation and value elements', () => {
    const parsed = rootOf(
      '<AnnotationAssertion xml:base="http://inner.example/"><AnnotationProperty abbreviatedIRI="rdfs:label"/><IRI>A</IRI><Literal datatypeIRI="dt">1</Literal></AnnotationAssertion>',
      'xml:base="http://outer.example/dir/"',
    );
    expect(parsed.axioms[0]!.axiom).toEqual({
      kind: 'annotationAssertion',
      property: `${RDFS}label`,
      subject: { kind: 'iri', value: 'http://inner.example/A' },
      value: { kind: 'literal', literal: { lexical: '1', datatype: 'http://inner.example/dt' } },
    });
  });
});
