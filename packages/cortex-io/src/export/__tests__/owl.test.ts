import { describe, expect, it } from 'vitest';
import { iri, literal, type Quad, type Term } from '@agentix-e/cortex-core/ontology';
import { exportKnowledge, ExportError } from '../index.js';
import {
  extractOwlModel,
  renderOwlFunctional,
  renderOwlManchester,
  renderOwlXml,
} from '../formats/owl.js';

const EX = 'http://example.org/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

const t = (name: string): Term => iri(name.startsWith('http') ? name : `${EX}${name}`);
const rdfType = `${RDF}type`;

const graph: Quad[] = [
  { s: t('onto'), p: iri(rdfType), o: iri(`${OWL}Ontology`) },
  { s: t('onto'), p: iri(`${OWL}imports`), o: iri('http://other.org/o') },
  { s: t('onto'), p: iri(`${RDFS}label`), o: literal('Example ontology') },
  { s: t('onto'), p: iri(`${OWL}versionInfo`), o: literal('1.0') },
  { s: t('Animal'), p: iri(rdfType), o: iri(`${OWL}Class`) },
  { s: t('Animal'), p: iri(`${RDFS}label`), o: literal('Animal') },
  { s: t('Animal'), p: iri(`${RDFS}comment`), o: literal('42', `${XSD}integer`) },
  { s: t('Animal'), p: iri(`${RDFS}label`), o: t('not-a-literal') },
  { s: t('Cat'), p: iri(rdfType), o: iri(`${OWL}Class`) },
  { s: t('Cat'), p: iri(`${RDFS}subClassOf`), o: t('Animal') },
  { s: t('Cat'), p: iri(`${RDFS}subClassOf`), o: t('Living') },
  { s: t('Cat'), p: iri(`${OWL}equivalentClass`), o: t('Kitten') },
  { s: t('Cat'), p: iri(`${OWL}disjointWith`), o: t('Dog') },
  { s: t('Dog'), p: iri(rdfType), o: iri(`${OWL}Class`) },
  { s: t('Dog'), p: iri(`${OWL}disjointWith`), o: t('Cat') },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}ObjectProperty`) },
  { s: t('hasPart'), p: iri(`${RDFS}label`), o: literal('has part') },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}FunctionalProperty`) },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}InverseFunctionalProperty`) },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}TransitiveProperty`) },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}SymmetricProperty`) },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}AsymmetricProperty`) },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}ReflexiveProperty`) },
  { s: t('hasPart'), p: iri(rdfType), o: iri(`${OWL}IrreflexiveProperty`) },
  { s: t('hasPart'), p: iri(`${RDFS}subPropertyOf`), o: t('related') },
  { s: t('hasPart'), p: iri(`${RDFS}domain`), o: t('Animal') },
  { s: t('hasPart'), p: iri(`${RDFS}domain`), o: t('Living') },
  { s: t('hasPart'), p: iri(`${RDFS}range`), o: t('Animal') },
  { s: t('age'), p: iri(rdfType), o: iri(`${OWL}DatatypeProperty`) },
  { s: t('age'), p: iri(rdfType), o: iri(`${OWL}FunctionalProperty`) },
  { s: t('age'), p: iri(`${RDFS}range`), o: iri(`${XSD}integer`) },
  { s: t('note'), p: iri(rdfType), o: iri(`${OWL}AnnotationProperty`) },
  { s: t('note'), p: iri(`${RDFS}subPropertyOf`), o: t('label') },
  { s: t('note'), p: iri(`${RDFS}domain`), o: t('Thing') },
  { s: t('note'), p: iri(`${RDFS}range`), o: t('Text') },
  { s: t('mystery'), p: iri(rdfType), o: iri(`${OWL}FunctionalProperty`) },
  { s: t('lonely'), p: iri(`${RDFS}label`), o: literal('no type') },
  { s: t('thing'), p: iri(rdfType), o: iri(`${OWL}NamedIndividual`) },
  { s: t('felix'), p: iri(rdfType), o: t('Cat') },
  {
    s: t('felix'),
    p: iri(`${RDFS}label`),
    o: { kind: 'literal', value: 'Felix', datatype: `${RDF}langString`, language: 'en' },
  },
  { s: { kind: 'blank', label: 'b0' }, p: t('p'), o: literal('blank subject ignored') },
  { s: t('weird'), p: literal('literal predicate ignored'), o: literal('x') },
];

describe('OWL extraction', () => {
  const model = extractOwlModel(graph);

  it('extracts ontology, imports, classes, properties and individuals', () => {
    expect(model.ontology).toBe(`${EX}onto`);
    expect(model.imports).toEqual(['http://other.org/o']);
    expect(model.classes.map((entry) => entry.iri)).toEqual([
      `${EX}Animal`,
      `${EX}Cat`,
      `${EX}Dog`,
    ]);
    expect(model.properties.map((entry) => [entry.iri, entry.kind, entry.characteristics])).toEqual(
      [
        [`${EX}age`, 'DatatypeProperty', ['Functional']],
        [
          `${EX}hasPart`,
          'ObjectProperty',
          [
            'Functional',
            'InverseFunctional',
            'Transitive',
            'Symmetric',
            'Asymmetric',
            'Reflexive',
            'Irreflexive',
          ],
        ],
        [`${EX}note`, 'AnnotationProperty', []],
      ],
    );
    expect(model.individuals.map((entry) => [entry.iri, entry.types])).toEqual([
      [`${EX}felix`, [`${EX}Cat`]],
      [`${EX}thing`, []],
    ]);
    expect(model.classes[0]?.annotations).toEqual([
      { predicate: `${RDFS}comment`, value: '42', datatype: `${XSD}integer` },
      { predicate: `${RDFS}label`, value: 'Animal' },
    ]);
    expect(model.ontologyAnnotations).toEqual([
      { predicate: `${RDFS}label`, value: 'Example ontology' },
      { predicate: `${OWL}versionInfo`, value: '1.0' },
    ]);
  });

  it('handles a graph with no ontology declaration and ignores unrelated subjects', () => {
    const withoutOntology = extractOwlModel([
      { s: t('A'), p: iri(rdfType), o: iri(`${OWL}Class`) },
    ]);
    expect(withoutOntology.ontology).toBeUndefined();
    expect(withoutOntology.imports).toEqual([]);
    expect(withoutOntology.ontologyAnnotations).toEqual([]);
    expect(withoutOntology.individuals).toEqual([]);
    expect(extractOwlModel([])).toEqual({
      ontologyAnnotations: [],
      imports: [],
      classes: [],
      properties: [],
      individuals: [],
    });
  });

  it('skips non-IRI class references and writes a property frame without a range', () => {
    const model = extractOwlModel([
      { s: t('A'), p: iri(rdfType), o: iri(`${OWL}Class`) },
      { s: t('A'), p: iri(`${RDFS}subClassOf`), o: literal('not an IRI') },
      { s: t('p'), p: iri(rdfType), o: iri(`${OWL}ObjectProperty`) },
    ]);
    expect(model.classes[0]?.subClassOf).toEqual([]);
    const text = renderOwlManchester(model);
    expect(text).toContain(`ObjectProperty: <${EX}p>`);
    expect(text).not.toContain('Range:');
  });

  it('refuses triple terms and directional literals when extracting', () => {
    const triple: Term = {
      kind: 'triple',
      subject: t('a'),
      predicate: iri(`${EX}p`),
      object: t('b'),
    };
    expect(() => extractOwlModel([{ s: t('a'), p: t('p'), o: triple }])).toThrow(
      'triple terms are not written by the owl exporter',
    );
    const directed: Term = {
      kind: 'literal',
      value: 'x',
      datatype: `${RDF}langString`,
      language: 'ar',
      direction: 'rtl',
    };
    expect(() => extractOwlModel([{ s: t('a'), p: t('p'), o: directed }])).toThrow(
      'directional language literals',
    );
  });
});

describe('OWL Functional-Style rendering', () => {
  const model = extractOwlModel(graph);

  it('writes declarations, annotations, class axioms, property axioms and assertions', () => {
    const text = renderOwlFunctional(model);
    expect(text.startsWith(`Ontology(<${EX}onto>\n`)).toBe(true);
    expect(text).toContain('  Import(<http://other.org/o>)');
    expect(text).toContain(
      '  Annotation(<http://www.w3.org/2000/01/rdf-schema#label> "Example ontology")',
    );
    expect(text).toContain(`  Annotation(<${OWL}versionInfo> "1.0")`);
    expect(text).toContain(`  Declaration(Class(<${EX}Animal>))`);
    expect(text).toContain(
      `  AnnotationAssertion(<${RDFS}comment> <${EX}Animal> "42"^^<${XSD}integer>)`,
    );
    expect(text).toContain(`  SubClassOf(<${EX}Cat> <${EX}Animal>)`);
    expect(text).toContain(`  SubClassOf(<${EX}Cat> <${EX}Living>)`);
    expect(text).toContain(`  EquivalentClasses(<${EX}Cat> <${EX}Kitten>)`);
    expect(text.split('\n').filter((line) => line.includes('DisjointClasses')).length).toBe(1);
    expect(text).toContain(`  Declaration(ObjectProperty(<${EX}hasPart>))`);
    expect(text).toContain(`  SubObjectPropertyOf(<${EX}hasPart> <${EX}related>)`);
    expect(text).toContain(`  ObjectPropertyDomain(<${EX}hasPart> <${EX}Animal>)`);
    expect(text).toContain(`  ObjectPropertyDomain(<${EX}hasPart> <${EX}Living>)`);
    expect(text).toContain(`  ObjectPropertyRange(<${EX}hasPart> <${EX}Animal>)`);
    expect(text).toContain(`  FunctionalObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  InverseFunctionalObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  TransitiveObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  SymmetricObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  AsymmetricObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  ReflexiveObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  IrreflexiveObjectProperty(<${EX}hasPart>)`);
    expect(text).toContain(`  Declaration(AnnotationProperty(<${RDFS}comment>))`);
    expect(text).toContain(`  Declaration(AnnotationProperty(<${RDFS}label>))`);
    expect(text).toContain(`  Declaration(AnnotationProperty(<${OWL}versionInfo>))`);
    expect(text).toContain(`  Declaration(DataProperty(<${EX}age>))`);
    expect(text).not.toContain('Declaration(DatatypeProperty');
    expect(text).toContain(`  DataPropertyRange(<${EX}age> <${XSD}integer>)`);
    expect(text).toContain(`  FunctionalDataProperty(<${EX}age>)`);
    expect(text).toContain(`  Declaration(AnnotationProperty(<${EX}note>))`);
    expect(text).toContain(`  SubAnnotationPropertyOf(<${EX}note> <${EX}label>)`);
    expect(text).toContain(`  AnnotationPropertyDomain(<${EX}note> <${EX}Thing>)`);
    expect(text).toContain(`  AnnotationPropertyRange(<${EX}note> <${EX}Text>)`);
    expect(text).toContain(`  Declaration(NamedIndividual(<${EX}felix>))`);
    expect(text).toContain(`  AnnotationAssertion(<${RDFS}label> <${EX}felix> "Felix"@en)`);
    expect(text).toContain(`  ClassAssertion(<${EX}Cat> <${EX}felix>)`);
    expect(text).toContain(`  Declaration(NamedIndividual(<${EX}thing>))`);
    expect(text).not.toContain('mystery');
    expect(text).not.toContain('lonely');
  });

  it('writes an anonymous ontology and an empty ontology body', () => {
    expect(renderOwlFunctional(extractOwlModel([]))).toBe('Ontology()\n');
    const anonymous = renderOwlFunctional(
      extractOwlModel([{ s: t('A'), p: iri(rdfType), o: iri(`${OWL}Class`) }]),
    );
    expect(anonymous.startsWith('Ontology(\n')).toBe(true);
    expect(anonymous).toContain(`Declaration(Class(<${EX}A>))`);
  });
});

describe('OWL/XML rendering', () => {
  const model = extractOwlModel(graph);

  it('writes every axiom as an OWL/XML element with full IRIs', () => {
    const text = renderOwlXml(model);
    expect(text.startsWith('<?xml version="1.0" encoding="utf-8"?>\n')).toBe(true);
    expect(text).toContain(`<Ontology xmlns="${OWL}" ontologyIRI="${EX}onto">`);
    expect(text).toContain('  <Import>http://other.org/o</Import>');
    expect(text).toContain(
      `<AnnotationProperty IRI="${RDFS}label"/><Literal>Example ontology</Literal>`,
    );
    expect(text).toContain(
      '<Literal datatypeIRI="http://www.w3.org/2001/XMLSchema#integer">42</Literal>',
    );
    expect(text).toContain(
      `<SubClassOf><Class IRI="${EX}Cat"/><Class IRI="${EX}Animal"/></SubClassOf>`,
    );
    expect(text).toContain(
      `<EquivalentClasses><Class IRI="${EX}Cat"/><Class IRI="${EX}Kitten"/></EquivalentClasses>`,
    );
    expect(text.split('\n').filter((line) => line.includes('DisjointClasses')).length).toBe(1);
    expect(text).toContain(
      `<SubObjectPropertyOf><ObjectProperty IRI="${EX}hasPart"/><ObjectProperty IRI="${EX}related"/></SubObjectPropertyOf>`,
    );
    expect(text).toContain(
      `<ObjectPropertyDomain><ObjectProperty IRI="${EX}hasPart"/><Class IRI="${EX}Animal"/></ObjectPropertyDomain>`,
    );
    expect(text).toContain(
      `<ObjectPropertyRange><ObjectProperty IRI="${EX}hasPart"/><Class IRI="${EX}Animal"/></ObjectPropertyRange>`,
    );
    expect(text).toContain(
      `<FunctionalObjectProperty><ObjectProperty IRI="${EX}hasPart"/></FunctionalObjectProperty>`,
    );
    expect(text).toContain(
      `<TransitiveObjectProperty><ObjectProperty IRI="${EX}hasPart"/></TransitiveObjectProperty>`,
    );
    expect(text).toContain(`<Declaration><AnnotationProperty IRI="${RDFS}label"/></Declaration>`);
    expect(text).toContain(`<Declaration><DataProperty IRI="${EX}age"/></Declaration>`);
    expect(text).toContain(
      `<DataPropertyRange><DataProperty IRI="${EX}age"/><Datatype IRI="${XSD}integer"/></DataPropertyRange>`,
    );
    expect(text).toContain(
      `<FunctionalDataProperty><DataProperty IRI="${EX}age"/></FunctionalDataProperty>`,
    );
    expect(text).not.toContain('DatatypeProperty');
    expect(text).toContain(`<Declaration><AnnotationProperty IRI="${EX}note"/></Declaration>`);
    expect(text).toContain(
      `<SubAnnotationPropertyOf><AnnotationProperty IRI="${EX}note"/><AnnotationProperty IRI="${EX}label"/></SubAnnotationPropertyOf>`,
    );
    expect(text).toContain(
      `<AnnotationPropertyDomain><AnnotationProperty IRI="${EX}note"/><IRI>${EX}Thing</IRI></AnnotationPropertyDomain>`,
    );
    expect(text).toContain(
      `<AnnotationPropertyRange><AnnotationProperty IRI="${EX}note"/><IRI>${EX}Text</IRI></AnnotationPropertyRange>`,
    );
    expect(text).toContain(`<Literal xml:lang="en">Felix</Literal>`);
    expect(text).toContain(
      `<ClassAssertion><Class IRI="${EX}Cat"/><NamedIndividual IRI="${EX}felix"/></ClassAssertion>`,
    );
    expect(text.endsWith('</Ontology>\n')).toBe(true);
  });

  it('writes an anonymous ontology element for a graph without one', () => {
    expect(renderOwlXml(extractOwlModel([]))).toBe(
      `<?xml version="1.0" encoding="utf-8"?>\n<Ontology xmlns="${OWL}">\n</Ontology>\n`,
    );
  });
});

describe('Manchester rendering', () => {
  const model = extractOwlModel(graph);

  it('writes ontology header and frames with annotations and axioms', () => {
    const text = renderOwlManchester(model);
    expect(text).toContain(`Ontology: <${EX}onto>`);
    expect(text).toContain('  Import: <http://other.org/o>');
    expect(text).toContain(
      `  Annotations: <${RDFS}label> "Example ontology", <${OWL}versionInfo> "1.0"`,
    );
    expect(text).toContain(
      `Class: <${EX}Animal>\n  Annotations: <${RDFS}comment> "42"^^<${XSD}integer>, <${RDFS}label> "Animal"`,
    );
    expect(text).toContain(`Class: <${EX}Cat>\n  SubClassOf: <${EX}Animal>, <${EX}Living>`);
    expect(text).toContain(`  EquivalentTo: <${EX}Kitten>`);
    expect(text).toContain(`  DisjointWith: <${EX}Dog>`);
    expect(text).toContain(`Class: <${EX}Dog>\n  DisjointWith: <${EX}Cat>`);
    expect(text).toContain(
      `ObjectProperty: <${EX}hasPart>\n  Annotations: <${RDFS}label> "has part"\n  Characteristics: Functional, InverseFunctional, Transitive, Symmetric, Asymmetric, Reflexive, Irreflexive`,
    );
    expect(text).toContain(`  SubPropertyOf: <${EX}related>`);
    expect(text).toContain(`  Domain: <${EX}Animal>, <${EX}Living>`);
    expect(text).toContain(`  Range: <${EX}Animal>`);
    expect(text).toContain(
      `DataProperty: <${EX}age>\n  Characteristics: Functional\n  Range: <${XSD}integer>`,
    );
    expect(text).toContain(`AnnotationProperty: <${EX}note>`);
    expect(text).toContain(`AnnotationProperty: <${RDFS}label>`);
    expect(text).toContain(`AnnotationProperty: <${OWL}versionInfo>`);
    expect(text).toContain(
      `Individual: <${EX}felix>\n  Annotations: <${RDFS}label> "Felix"@en\n  Types: <${EX}Cat>`,
    );
    expect(text).toContain(`Individual: <${EX}thing>`);
    expect(text).not.toContain('mystery');
  });

  it('writes an anonymous ontology and a frame with no rows for an empty model', () => {
    expect(renderOwlManchester(extractOwlModel([]))).toBe('Ontology:\n');
  });
});

describe('OWL exporters', () => {
  it('dispatch through exportKnowledge with the right entries', () => {
    expect(exportKnowledge({ kind: 'graph', quads: graph }, 'owl-functional').entry).toBe(
      'output.ofn',
    );
    expect(exportKnowledge({ kind: 'graph', quads: graph }, 'owl-xml').entry).toBe('output.owl');
    expect(exportKnowledge({ kind: 'graph', quads: graph }, 'manchester').entry).toBe('output.omn');
  });

  it('refuse a non-graph input for each of the three', () => {
    for (const format of ['owl-functional', 'owl-xml', 'manchester'] as const) {
      expect(() => exportKnowledge({ kind: 'table', columns: [], rows: [] }, format)).toThrow(
        `the owl exporter reads a graph input`,
      );
    }
    expect(() =>
      exportKnowledge({ kind: 'table', columns: [], rows: [] }, 'owl-functional'),
    ).toThrow(ExportError);
  });
});
