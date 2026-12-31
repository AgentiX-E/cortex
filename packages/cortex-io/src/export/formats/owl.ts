/**
 * OWL 2 structural syntaxes: Functional Syntax, OWL/XML and Manchester Syntax.
 *
 * All three read one extracted model so that the three documents cannot disagree about which
 * axioms exist. The model is a deliberate subset of OWL 2: ontology IRI, imports, annotations on
 * the ontology and on entities, class declarations with subclass / equivalence / disjointness,
 * object, datatype and annotation properties with subproperty, domain, range and characteristics,
 * and named individuals with their types. Restrictions and class expressions carried by blank
 * nodes stay in the RDF graph — this writer states the subset it writes instead of dropping an
 * axiom silently into a different meaning.
 *
 * Every IRI is written in full (`<iri>` in Functional and Manchester, `IRI="…"` in OWL/XML), so no
 * prefix declaration can change what a document means. Namespace prefixes are a Turtle concern.
 */

import {
  OWL,
  RDF,
  RDFS,
  canonicalQuads,
  codePointCompare,
  type Quad,
  type Term,
} from '@agentix-e/cortex-core/ontology';
import type { Exporter, ExportInput } from '../model.js';
import { asGraph } from '../guards.js';
import { escapeString, flatTerm } from '../terms.js';
import { xmlEscape } from '../xml.js';

const RDF_TYPE = `${RDF}type`;
const RDFS_LABEL = `${RDFS}label`;
const RDFS_COMMENT = `${RDFS}comment`;
const RDFS_SUBCLASS = `${RDFS}subClassOf`;
const RDFS_SUBPROPERTY = `${RDFS}subPropertyOf`;
const RDFS_DOMAIN = `${RDFS}domain`;
const RDFS_RANGE = `${RDFS}range`;
const OWL_CLASS = `${OWL}Class`;
const OWL_OBJECT_PROPERTY = `${OWL}ObjectProperty`;
const OWL_DATATYPE_PROPERTY = `${OWL}DatatypeProperty`;
const OWL_ANNOTATION_PROPERTY = `${OWL}AnnotationProperty`;
const OWL_ONTOLOGY = `${OWL}Ontology`;
const OWL_NAMED_INDIVIDUAL = `${OWL}NamedIndividual`;
const OWL_EQUIVALENT_CLASS = `${OWL}equivalentClass`;
const OWL_DISJOINT_WITH = `${OWL}disjointWith`;
const OWL_IMPORTS = `${OWL}imports`;
const OWL_VERSION_INFO = `${OWL}versionInfo`;
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

/** The keywords Manchester and the axiom names share; the IRI is the rdf:type that declares each. */
export type Characteristic =
  | 'Functional'
  | 'InverseFunctional'
  | 'Transitive'
  | 'Symmetric'
  | 'Asymmetric'
  | 'Reflexive'
  | 'Irreflexive';

/** Property characteristics in the order the syntaxes name them, with their IRI and keyword. */
const CHARACTERISTICS: readonly { readonly iri: string; readonly keyword: Characteristic }[] = [
  { iri: `${OWL}FunctionalProperty`, keyword: 'Functional' },
  { iri: `${OWL}InverseFunctionalProperty`, keyword: 'InverseFunctional' },
  { iri: `${OWL}TransitiveProperty`, keyword: 'Transitive' },
  { iri: `${OWL}SymmetricProperty`, keyword: 'Symmetric' },
  { iri: `${OWL}AsymmetricProperty`, keyword: 'Asymmetric' },
  { iri: `${OWL}ReflexiveProperty`, keyword: 'Reflexive' },
  { iri: `${OWL}IrreflexiveProperty`, keyword: 'Irreflexive' },
];

const META_TYPES = new Set<string>([
  OWL_CLASS,
  OWL_OBJECT_PROPERTY,
  OWL_DATATYPE_PROPERTY,
  OWL_ANNOTATION_PROPERTY,
  OWL_ONTOLOGY,
  OWL_NAMED_INDIVIDUAL,
  ...CHARACTERISTICS.map((entry) => entry.iri),
]);

export type OwlAnnotation = {
  readonly predicate: string;
  readonly value: string;
  readonly language?: string;
  readonly datatype?: string;
};

export type OwlPropertyKind = 'ObjectProperty' | 'DatatypeProperty' | 'AnnotationProperty';

export type OwlClass = {
  readonly iri: string;
  readonly annotations: readonly OwlAnnotation[];
  readonly subClassOf: readonly string[];
  readonly equivalentClass: readonly string[];
  readonly disjointWith: readonly string[];
};

export type OwlProperty = {
  readonly iri: string;
  readonly kind: OwlPropertyKind;
  readonly annotations: readonly OwlAnnotation[];
  readonly subPropertyOf: readonly string[];
  readonly domain: readonly string[];
  readonly range: readonly string[];
  readonly characteristics: readonly Characteristic[];
};

export type OwlIndividual = {
  readonly iri: string;
  readonly annotations: readonly OwlAnnotation[];
  readonly types: readonly string[];
};

export type OwlModel = {
  readonly ontology?: string;
  readonly ontologyAnnotations: readonly OwlAnnotation[];
  readonly imports: readonly string[];
  readonly classes: readonly OwlClass[];
  readonly properties: readonly OwlProperty[];
  readonly individuals: readonly OwlIndividual[];
};

type TermIndex = Map<string, Map<string, Term[]>>;

function indexQuads(quads: readonly Quad[]): TermIndex {
  const index: TermIndex = new Map();
  for (const quad of quads) {
    const subject = quad.s.kind === 'iri' ? quad.s.value : undefined;
    if (subject === undefined) continue;
    const predicate = quad.p.kind === 'iri' ? quad.p.value : undefined;
    if (predicate === undefined) continue;
    let predicates = index.get(subject);
    if (predicates === undefined) {
      predicates = new Map();
      index.set(subject, predicates);
    }
    let objects = predicates.get(predicate);
    if (objects === undefined) {
      objects = [];
      predicates.set(predicate, objects);
    }
    objects.push(quad.o);
  }
  return index;
}

function iriObjects(index: TermIndex, subject: string, predicate: string): string[] {
  const objects = index.get(subject)?.get(predicate);
  if (objects === undefined) return [];
  const out: string[] = [];
  for (const object of objects) {
    if (object.kind === 'iri') out.push(object.value);
  }
  return out;
}

function annotationsOf(
  predicates: ReadonlyMap<string, Term[]>,
  withVersion: boolean,
): OwlAnnotation[] {
  const allowed = new Set([RDFS_LABEL, RDFS_COMMENT]);
  if (withVersion) allowed.add(OWL_VERSION_INFO);
  const out: OwlAnnotation[] = [];
  for (const [predicate, objects] of predicates) {
    if (!allowed.has(predicate)) continue;
    for (const object of objects) {
      if (object.kind !== 'literal') continue;
      out.push({
        predicate,
        value: object.value,
        ...(object.language === undefined ? {} : { language: object.language }),
        ...(object.datatype === XSD_STRING ? {} : { datatype: object.datatype }),
      });
    }
  }
  return out;
}

/** Extract the OWL subset the structural syntaxes write from an RDF graph. */
export function extractOwlModel(quads: readonly Quad[]): OwlModel {
  const ordered = canonicalQuads(quads);
  for (const quad of ordered) {
    flatTerm(quad.s, 'owl');
    flatTerm(quad.p, 'owl');
    flatTerm(quad.o, 'owl');
  }
  const index = indexQuads(ordered);
  const subjects = [...index.keys()].sort(codePointCompare);

  let ontology: string | undefined;
  for (const subject of subjects) {
    if (iriObjects(index, subject, RDF_TYPE).includes(OWL_ONTOLOGY)) {
      ontology = subject;
      break;
    }
  }

  const classIris = new Set<string>();
  const propertyIris = new Set<string>();
  const forEachSubject = (visit: (subject: string, types: string[]) => void): void => {
    for (const subject of subjects) visit(subject, iriObjects(index, subject, RDF_TYPE));
  };

  forEachSubject((subject, types) => {
    if (types.includes(OWL_CLASS)) classIris.add(subject);
    if (
      types.includes(OWL_OBJECT_PROPERTY) ||
      types.includes(OWL_DATATYPE_PROPERTY) ||
      types.includes(OWL_ANNOTATION_PROPERTY)
    ) {
      propertyIris.add(subject);
    }
  });

  const classes: OwlClass[] = [];
  const properties: OwlProperty[] = [];
  const individuals: OwlIndividual[] = [];

  forEachSubject((subject, types) => {
    if (classIris.has(subject)) {
      classes.push({
        iri: subject,
        annotations: annotationsOf(index.get(subject) as ReadonlyMap<string, Term[]>, false),
        subClassOf: iriObjects(index, subject, RDFS_SUBCLASS),
        equivalentClass: iriObjects(index, subject, OWL_EQUIVALENT_CLASS),
        disjointWith: iriObjects(index, subject, OWL_DISJOINT_WITH),
      });
      return;
    }
    const kind: OwlPropertyKind | undefined = types.includes(OWL_OBJECT_PROPERTY)
      ? 'ObjectProperty'
      : types.includes(OWL_DATATYPE_PROPERTY)
        ? 'DatatypeProperty'
        : types.includes(OWL_ANNOTATION_PROPERTY)
          ? 'AnnotationProperty'
          : undefined;
    if (kind !== undefined) {
      properties.push({
        iri: subject,
        kind,
        annotations: annotationsOf(index.get(subject) as ReadonlyMap<string, Term[]>, false),
        subPropertyOf: iriObjects(index, subject, RDFS_SUBPROPERTY),
        domain: iriObjects(index, subject, RDFS_DOMAIN),
        range: iriObjects(index, subject, RDFS_RANGE),
        characteristics: CHARACTERISTICS.filter((entry) => types.includes(entry.iri)).map(
          (entry) => entry.keyword,
        ),
      });
      return;
    }
    if (subject === ontology) return;
    const individualTypes = types.filter((type) => !META_TYPES.has(type));
    if (individualTypes.length === 0 && !types.includes(OWL_NAMED_INDIVIDUAL)) return;
    individuals.push({
      iri: subject,
      annotations: annotationsOf(index.get(subject) as ReadonlyMap<string, Term[]>, false),
      types: individualTypes,
    });
  });

  const ontologySubject = ontology;
  const imports =
    ontologySubject === undefined ? [] : iriObjects(index, ontologySubject, OWL_IMPORTS);
  return {
    ...(ontologySubject === undefined ? {} : { ontology: ontologySubject }),
    ontologyAnnotations:
      ontologySubject === undefined
        ? []
        : annotationsOf(index.get(ontologySubject) as ReadonlyMap<string, Term[]>, true),
    imports,
    classes,
    properties,
    individuals,
  };
}

// ---------------------------------------------------------------------------------------------
// Functional-Style Syntax
// ---------------------------------------------------------------------------------------------

function functionalLiteral(annotation: OwlAnnotation): string {
  const quoted = `"${escapeString(annotation.value)}"`;
  if (annotation.language !== undefined) return `${quoted}@${annotation.language}`;
  if (annotation.datatype !== undefined) return `${quoted}^^<${annotation.datatype}>`;
  return quoted;
}

function functionalAnnotation(annotation: OwlAnnotation, subject?: string): string {
  const body = `<${annotation.predicate}> ${subject === undefined ? '' : `<${subject}> `}${functionalLiteral(annotation)}`;
  return subject === undefined ? `Annotation(${body})` : `AnnotationAssertion(${body})`;
}

const SUB_PROPERTY_AXIOM: Record<OwlPropertyKind, string> = {
  ObjectProperty: 'SubObjectPropertyOf',
  DatatypeProperty: 'SubDataPropertyOf',
  AnnotationProperty: 'SubAnnotationPropertyOf',
};

const DOMAIN_AXIOM: Record<OwlPropertyKind, string> = {
  ObjectProperty: 'ObjectPropertyDomain',
  DatatypeProperty: 'DataPropertyDomain',
  AnnotationProperty: 'AnnotationPropertyDomain',
};

const RANGE_AXIOM: Record<OwlPropertyKind, string> = {
  ObjectProperty: 'ObjectPropertyRange',
  DatatypeProperty: 'DataPropertyRange',
  AnnotationProperty: 'AnnotationPropertyRange',
};

/**
 * The keyword each property kind takes in Functional Syntax and OWL/XML. The RDF type that
 * declares a data property is `owl:DatatypeProperty`, but the structural syntaxes name it
 * `DataProperty`; writing the RDF type name there produces documents OWL API rejects.
 */
const PROPERTY_KEYWORD: Record<OwlPropertyKind, string> = {
  ObjectProperty: 'ObjectProperty',
  DatatypeProperty: 'DataProperty',
  AnnotationProperty: 'AnnotationProperty',
};

/** Annotation predicates the model uses that no property of kind AnnotationProperty declares. */
function undeclaredAnnotationPredicates(model: OwlModel): string[] {
  const declared = new Set(
    model.properties
      .filter((entry) => entry.kind === 'AnnotationProperty')
      .map((entry) => entry.iri),
  );
  const used = new Set<string>();
  const record = (annotations: readonly OwlAnnotation[]): void => {
    for (const annotation of annotations) used.add(annotation.predicate);
  };
  record(model.ontologyAnnotations);
  for (const entry of model.classes) record(entry.annotations);
  for (const entry of model.properties) record(entry.annotations);
  for (const entry of model.individuals) record(entry.annotations);
  return [...used].filter((iri) => !declared.has(iri)).sort(codePointCompare);
}

const CHARACTERISTIC_AXIOM: Record<Characteristic, string> = {
  Functional: 'FunctionalObjectProperty',
  InverseFunctional: 'InverseFunctionalObjectProperty',
  Transitive: 'TransitiveObjectProperty',
  Symmetric: 'SymmetricObjectProperty',
  Asymmetric: 'AsymmetricObjectProperty',
  Reflexive: 'ReflexiveObjectProperty',
  Irreflexive: 'IrreflexiveObjectProperty',
};

/** The OWL 2 Functional-Style Syntax document for an extracted model. */
export function renderOwlFunctional(model: OwlModel): string {
  const body: string[] = [];
  for (const imported of model.imports) body.push(`  Import(<${imported}>)`);
  for (const annotation of model.ontologyAnnotations)
    body.push(`  ${functionalAnnotation(annotation)}`);
  for (const predicate of undeclaredAnnotationPredicates(model)) {
    body.push(`  Declaration(AnnotationProperty(<${predicate}>))`);
  }

  const disjointSeen = new Set<string>();
  for (const entry of model.classes) {
    body.push(`  Declaration(Class(<${entry.iri}>))`);
    for (const annotation of entry.annotations)
      body.push(`  ${functionalAnnotation(annotation, entry.iri)}`);
    for (const parent of entry.subClassOf) body.push(`  SubClassOf(<${entry.iri}> <${parent}>)`);
    for (const equivalent of entry.equivalentClass) {
      body.push(`  EquivalentClasses(<${entry.iri}> <${equivalent}>)`);
    }
    for (const disjoint of entry.disjointWith) {
      const key = [entry.iri, disjoint].sort(codePointCompare).join('\u0000');
      if (disjointSeen.has(key)) continue;
      disjointSeen.add(key);
      body.push(`  DisjointClasses(<${entry.iri}> <${disjoint}>)`);
    }
  }
  for (const entry of model.properties) {
    body.push(`  Declaration(${PROPERTY_KEYWORD[entry.kind]}(<${entry.iri}>))`);
    for (const annotation of entry.annotations)
      body.push(`  ${functionalAnnotation(annotation, entry.iri)}`);
    for (const parent of entry.subPropertyOf) {
      body.push(`  ${SUB_PROPERTY_AXIOM[entry.kind]}(<${entry.iri}> <${parent}>)`);
    }
    for (const domain of entry.domain)
      body.push(`  ${DOMAIN_AXIOM[entry.kind]}(<${entry.iri}> <${domain}>)`);
    for (const range of entry.range)
      body.push(`  ${RANGE_AXIOM[entry.kind]}(<${entry.iri}> <${range}>)`);
    for (const characteristic of entry.characteristics) {
      const axiom =
        entry.kind === 'DatatypeProperty'
          ? 'FunctionalDataProperty'
          : CHARACTERISTIC_AXIOM[characteristic];
      body.push(`  ${axiom}(<${entry.iri}>)`);
    }
  }
  for (const entry of model.individuals) {
    body.push(`  Declaration(NamedIndividual(<${entry.iri}>))`);
    for (const annotation of entry.annotations)
      body.push(`  ${functionalAnnotation(annotation, entry.iri)}`);
    for (const type of entry.types) body.push(`  ClassAssertion(<${type}> <${entry.iri}>)`);
  }

  const header = model.ontology === undefined ? 'Ontology(' : `Ontology(<${model.ontology}>`;
  const text = body.length === 0 ? `${header})` : `${header}\n${body.join('\n')}\n)`;
  return `${text}\n`;
}

// ---------------------------------------------------------------------------------------------
// OWL/XML
// ---------------------------------------------------------------------------------------------

function owlXmlLiteral(annotation: OwlAnnotation): string {
  const text = xmlEscape(annotation.value);
  if (annotation.language !== undefined)
    return `<Literal xml:lang="${xmlEscape(annotation.language)}">${text}</Literal>`;
  if (annotation.datatype !== undefined) {
    return `<Literal datatypeIRI="${xmlEscape(annotation.datatype)}">${text}</Literal>`;
  }
  return `<Literal>${text}</Literal>`;
}

function element(name: string, attribute: string, value: string): string {
  return `<${name} ${attribute}="${xmlEscape(value)}"/>`;
}

/** The OWL 2 XML Serialization document for an extracted model. */
export function renderOwlXml(model: OwlModel): string {
  const lines: string[] = [];
  const ontologyAttribute =
    model.ontology === undefined ? '' : ` ontologyIRI="${xmlEscape(model.ontology)}"`;
  lines.push(`<Ontology xmlns="${OWL}"${ontologyAttribute}>`);
  for (const imported of model.imports) lines.push(`  <Import>${xmlEscape(imported)}</Import>`);
  for (const annotation of model.ontologyAnnotations) {
    lines.push(
      `  <Annotation>${element('AnnotationProperty', 'IRI', annotation.predicate)}${owlXmlLiteral(annotation)}</Annotation>`,
    );
  }
  for (const predicate of undeclaredAnnotationPredicates(model)) {
    lines.push(`  <Declaration>${element('AnnotationProperty', 'IRI', predicate)}</Declaration>`);
  }

  const disjointSeen = new Set<string>();
  for (const entry of model.classes) {
    lines.push(`  <Declaration>${element('Class', 'IRI', entry.iri)}</Declaration>`);
    for (const annotation of entry.annotations) {
      lines.push(
        `  <AnnotationAssertion>${element('AnnotationProperty', 'IRI', annotation.predicate)}<IRI>${xmlEscape(entry.iri)}</IRI>${owlXmlLiteral(annotation)}</AnnotationAssertion>`,
      );
    }
    for (const parent of entry.subClassOf) {
      lines.push(
        `  <SubClassOf>${element('Class', 'IRI', entry.iri)}${element('Class', 'IRI', parent)}</SubClassOf>`,
      );
    }
    for (const equivalent of entry.equivalentClass) {
      lines.push(
        `  <EquivalentClasses>${element('Class', 'IRI', entry.iri)}${element('Class', 'IRI', equivalent)}</EquivalentClasses>`,
      );
    }
    for (const disjoint of entry.disjointWith) {
      const key = [entry.iri, disjoint].sort(codePointCompare).join('\u0000');
      if (disjointSeen.has(key)) continue;
      disjointSeen.add(key);
      lines.push(
        `  <DisjointClasses>${element('Class', 'IRI', entry.iri)}${element('Class', 'IRI', disjoint)}</DisjointClasses>`,
      );
    }
  }
  for (const entry of model.properties) {
    const propertyName = PROPERTY_KEYWORD[entry.kind];
    lines.push(`  <Declaration>${element(propertyName, 'IRI', entry.iri)}</Declaration>`);
    for (const annotation of entry.annotations) {
      lines.push(
        `  <AnnotationAssertion>${element('AnnotationProperty', 'IRI', annotation.predicate)}<IRI>${xmlEscape(entry.iri)}</IRI>${owlXmlLiteral(annotation)}</AnnotationAssertion>`,
      );
    }
    for (const parent of entry.subPropertyOf) {
      lines.push(
        `  <${SUB_PROPERTY_AXIOM[entry.kind]}>${element(propertyName, 'IRI', entry.iri)}${element(propertyName, 'IRI', parent)}</${SUB_PROPERTY_AXIOM[entry.kind]}>`,
      );
    }
    const filler = (name: string, iri: string): string =>
      name === 'IRI' ? `<IRI>${xmlEscape(iri)}</IRI>` : element(name, 'IRI', iri);
    const domainName = entry.kind === 'AnnotationProperty' ? 'IRI' : 'Class';
    const rangeName =
      entry.kind === 'DatatypeProperty'
        ? 'Datatype'
        : entry.kind === 'AnnotationProperty'
          ? 'IRI'
          : 'Class';
    for (const domain of entry.domain) {
      lines.push(
        `  <${DOMAIN_AXIOM[entry.kind]}>${element(propertyName, 'IRI', entry.iri)}${filler(domainName, domain)}</${DOMAIN_AXIOM[entry.kind]}>`,
      );
    }
    for (const range of entry.range) {
      lines.push(
        `  <${RANGE_AXIOM[entry.kind]}>${element(propertyName, 'IRI', entry.iri)}${filler(rangeName, range)}</${RANGE_AXIOM[entry.kind]}>`,
      );
    }
    for (const characteristic of entry.characteristics) {
      const axiom =
        entry.kind === 'DatatypeProperty'
          ? 'FunctionalDataProperty'
          : CHARACTERISTIC_AXIOM[characteristic];
      lines.push(`  <${axiom}>${element(propertyName, 'IRI', entry.iri)}</${axiom}>`);
    }
  }
  for (const entry of model.individuals) {
    lines.push(`  <Declaration>${element('NamedIndividual', 'IRI', entry.iri)}</Declaration>`);
    for (const annotation of entry.annotations) {
      lines.push(
        `  <AnnotationAssertion>${element('AnnotationProperty', 'IRI', annotation.predicate)}<IRI>${xmlEscape(entry.iri)}</IRI>${owlXmlLiteral(annotation)}</AnnotationAssertion>`,
      );
    }
    for (const type of entry.types) {
      lines.push(
        `  <ClassAssertion>${element('Class', 'IRI', type)}${element('NamedIndividual', 'IRI', entry.iri)}</ClassAssertion>`,
      );
    }
  }
  lines.push('</Ontology>');
  return `<?xml version="1.0" encoding="utf-8"?>\n${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// Manchester Syntax
// ---------------------------------------------------------------------------------------------

function manchesterLiteral(annotation: OwlAnnotation): string {
  const quoted = `"${escapeString(annotation.value)}"`;
  if (annotation.language !== undefined) return `${quoted}@${annotation.language}`;
  if (annotation.datatype !== undefined) return `${quoted}^^<${annotation.datatype}>`;
  return quoted;
}

function manchesterAnnotations(annotations: readonly OwlAnnotation[]): string | undefined {
  if (annotations.length === 0) return undefined;
  return annotations
    .map((annotation) => `<${annotation.predicate}> ${manchesterLiteral(annotation)}`)
    .join(', ');
}

/** The OWL 2 Manchester Syntax document for an extracted model. */
export function renderOwlManchester(model: OwlModel): string {
  const lines: string[] = [];
  lines.push(model.ontology === undefined ? 'Ontology:' : `Ontology: <${model.ontology}>`);
  for (const imported of model.imports) lines.push(`  Import: <${imported}>`);
  const ontologyAnnotations = manchesterAnnotations(model.ontologyAnnotations);
  if (ontologyAnnotations !== undefined) lines.push(`  Annotations: ${ontologyAnnotations}`);
  for (const predicate of undeclaredAnnotationPredicates(model)) {
    lines.push('');
    lines.push(`AnnotationProperty: <${predicate}>`);
  }

  const frame = (keyword: string, iri: string, rows: readonly string[]): void => {
    lines.push('');
    lines.push(`${keyword}: <${iri}>`);
    for (const row of rows) lines.push(`  ${row}`);
  };

  for (const entry of model.classes) {
    const rows: string[] = [];
    const annotations = manchesterAnnotations(entry.annotations);
    if (annotations !== undefined) rows.push(`Annotations: ${annotations}`);
    if (entry.subClassOf.length > 0)
      rows.push(`SubClassOf: ${entry.subClassOf.map((v) => `<${v}>`).join(', ')}`);
    if (entry.equivalentClass.length > 0)
      rows.push(`EquivalentTo: ${entry.equivalentClass.map((v) => `<${v}>`).join(', ')}`);
    if (entry.disjointWith.length > 0)
      rows.push(`DisjointWith: ${entry.disjointWith.map((v) => `<${v}>`).join(', ')}`);
    frame('Class', entry.iri, rows);
  }
  for (const entry of model.properties) {
    const rows: string[] = [];
    const annotations = manchesterAnnotations(entry.annotations);
    if (annotations !== undefined) rows.push(`Annotations: ${annotations}`);
    if (entry.characteristics.length > 0)
      rows.push(`Characteristics: ${entry.characteristics.join(', ')}`);
    if (entry.subPropertyOf.length > 0)
      rows.push(`SubPropertyOf: ${entry.subPropertyOf.map((v) => `<${v}>`).join(', ')}`);
    if (entry.domain.length > 0)
      rows.push(`Domain: ${entry.domain.map((v) => `<${v}>`).join(', ')}`);
    if (entry.range.length > 0) rows.push(`Range: ${entry.range.map((v) => `<${v}>`).join(', ')}`);
    frame(PROPERTY_KEYWORD[entry.kind], entry.iri, rows);
  }
  for (const entry of model.individuals) {
    const rows: string[] = [];
    const annotations = manchesterAnnotations(entry.annotations);
    if (annotations !== undefined) rows.push(`Annotations: ${annotations}`);
    if (entry.types.length > 0) rows.push(`Types: ${entry.types.map((v) => `<${v}>`).join(', ')}`);
    frame('Individual', entry.iri, rows);
  }
  return `${lines.join('\n')}\n`;
}

function owlFrom(input: ExportInput): OwlModel {
  return extractOwlModel(asGraph(input, 'owl').quads);
}

export const owlFunctionalExporter: Exporter = {
  format: 'owl-functional',
  render(input) {
    const text = renderOwlFunctional(owlFrom(input));
    return { files: { 'output.ofn': text }, entry: 'output.ofn', text };
  },
};

export const owlXmlExporter: Exporter = {
  format: 'owl-xml',
  render(input) {
    const text = renderOwlXml(owlFrom(input));
    return { files: { 'output.owl': text }, entry: 'output.owl', text };
  },
};

export const manchesterExporter: Exporter = {
  format: 'manchester',
  render(input) {
    const text = renderOwlManchester(owlFrom(input));
    return { files: { 'output.omn': text }, entry: 'output.omn', text };
  },
};
