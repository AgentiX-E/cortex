/**
 * Shared value types for the OWL 2 readers.
 *
 * OWL 2 has three syntaxes that describe the same structural model: Functional-Style Syntax, the
 * XML serialization and RDF graphs. Both parsers in this folder (`functional.ts` and `owlxml.ts`)
 * produce the structural model defined here with a source span per axiom, and `rdf.ts` maps that
 * model to RDF triples following the W3C "Mapping to RDF Graphs" tables. Keeping one model means
 * the two syntaxes cannot disagree about which triples an axiom yields.
 *
 * Every construct is a closed discriminated union: a parser that cannot name a construct refuses
 * the document instead of guessing an approximation.
 */

/** A source range in UTF-16 offsets into the decoded text. */
export type SourceSpan = {
  readonly start: number;
  readonly end: number;
};

/** An RDF term as the mapping produces it: an IRI, a labelled blank node, or a literal. */
export type OwlTerm = {
  readonly kind: 'iri' | 'blank' | 'literal';
  readonly value: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** One mapped triple and the range of the axiom or header that stated it. */
export type OwlTriple = {
  readonly start: number;
  readonly end: number;
  readonly subject: OwlTerm;
  readonly predicate: string;
  readonly object: OwlTerm;
};

/** A literal as written in either syntax: lexical form plus at most one of datatype or language. */
export type OwlLiteral = {
  readonly lexical: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** The value of an annotation: a named resource, an anonymous individual, or a literal. */
export type OwlAnnotationValue =
  | { readonly kind: 'iri'; readonly value: string }
  | { readonly kind: 'anonymous'; readonly id: string }
  | { readonly kind: 'literal'; readonly literal: OwlLiteral };

/** One annotation, optionally annotated itself (nested annotations are legal). */
export type OwlAnnotation = {
  readonly property: string;
  readonly value: OwlAnnotationValue;
  readonly annotations: readonly OwlAnnotation[];
};

/** A subject or object that is either named by IRI or anonymous (`_:id` / `nodeID`). */
export type OwlIndividual =
  | { readonly kind: 'named'; readonly iri: string }
  | { readonly kind: 'anonymous'; readonly id: string };

/** An object property expression: a named property or an inverse of another expression. */
export type OwlObjectProperty =
  | { readonly kind: 'property'; readonly iri: string }
  | { readonly kind: 'inverse'; readonly property: OwlObjectProperty };

/** A data range expression. */
export type OwlDataRange =
  | { readonly kind: 'datatype'; readonly iri: string }
  | { readonly kind: 'intersection'; readonly items: readonly OwlDataRange[] }
  | { readonly kind: 'union'; readonly items: readonly OwlDataRange[] }
  | { readonly kind: 'complement'; readonly item: OwlDataRange }
  | { readonly kind: 'oneOf'; readonly literals: readonly OwlLiteral[] }
  | {
      readonly kind: 'restriction';
      readonly datatype: string;
      readonly facets: readonly { readonly facet: string; readonly literal: OwlLiteral }[];
    };

/** The cardinality kind shared by the six cardinality class expressions. */
type OwlCardinalityKind = 'min' | 'max' | 'exact';

/** A class expression. */
export type OwlClassExpression =
  | { readonly kind: 'class'; readonly iri: string }
  | { readonly kind: 'intersection'; readonly items: readonly OwlClassExpression[] }
  | { readonly kind: 'union'; readonly items: readonly OwlClassExpression[] }
  | { readonly kind: 'complement'; readonly item: OwlClassExpression }
  | { readonly kind: 'oneOf'; readonly individuals: readonly OwlIndividual[] }
  | {
      readonly kind: 'someValuesFrom';
      readonly property: OwlObjectProperty;
      readonly filler: OwlClassExpression;
    }
  | {
      readonly kind: 'allValuesFrom';
      readonly property: OwlObjectProperty;
      readonly filler: OwlClassExpression;
    }
  | {
      readonly kind: 'hasValue';
      readonly property: OwlObjectProperty;
      readonly individual: OwlIndividual;
    }
  | { readonly kind: 'hasSelf'; readonly property: OwlObjectProperty }
  | {
      readonly kind: 'cardinality';
      readonly cardinality: OwlCardinalityKind;
      readonly value: number;
      readonly property: OwlObjectProperty;
      readonly filler?: OwlClassExpression;
    }
  | {
      readonly kind: 'dataSomeValuesFrom';
      readonly properties: readonly string[];
      readonly range: OwlDataRange;
    }
  | {
      readonly kind: 'dataAllValuesFrom';
      readonly properties: readonly string[];
      readonly range: OwlDataRange;
    }
  | { readonly kind: 'dataHasValue'; readonly property: string; readonly literal: OwlLiteral }
  | {
      readonly kind: 'dataCardinality';
      readonly cardinality: OwlCardinalityKind;
      readonly value: number;
      readonly property: string;
      readonly range?: OwlDataRange;
    };

/** The seven object property characteristics. */
export type OwlCharacteristic =
  | 'Functional'
  | 'InverseFunctional'
  | 'Reflexive'
  | 'Irreflexive'
  | 'Symmetric'
  | 'Asymmetric'
  | 'Transitive';

/** The entity kinds a Declaration names. */
export type OwlEntityKind =
  | 'Class'
  | 'Datatype'
  | 'ObjectProperty'
  | 'DataProperty'
  | 'AnnotationProperty'
  | 'NamedIndividual';

/** A subject of an annotation assertion: a named resource or an anonymous individual. */
export type OwlAnnotationSubject =
  | { readonly kind: 'iri'; readonly value: string }
  | { readonly kind: 'anonymous'; readonly id: string };

/** One OWL 2 axiom in the structural model. */
export type OwlAxiom =
  | { readonly kind: 'declaration'; readonly entity: OwlEntityKind; readonly iri: string }
  | {
      readonly kind: 'subClassOf';
      readonly sub: OwlClassExpression;
      readonly sup: OwlClassExpression;
    }
  | { readonly kind: 'equivalentClasses'; readonly items: readonly OwlClassExpression[] }
  | { readonly kind: 'disjointClasses'; readonly items: readonly OwlClassExpression[] }
  | {
      readonly kind: 'disjointUnion';
      readonly iri: string;
      readonly items: readonly OwlClassExpression[];
    }
  | {
      readonly kind: 'subObjectPropertyOf';
      readonly sub: OwlObjectProperty | { readonly chain: readonly OwlObjectProperty[] };
      readonly sup: OwlObjectProperty;
    }
  | { readonly kind: 'equivalentObjectProperties'; readonly items: readonly OwlObjectProperty[] }
  | { readonly kind: 'disjointObjectProperties'; readonly items: readonly OwlObjectProperty[] }
  | {
      readonly kind: 'inverseObjectProperties';
      readonly left: OwlObjectProperty;
      readonly right: OwlObjectProperty;
    }
  | {
      readonly kind: 'objectPropertyDomain';
      readonly property: OwlObjectProperty;
      readonly domain: OwlClassExpression;
    }
  | {
      readonly kind: 'objectPropertyRange';
      readonly property: OwlObjectProperty;
      readonly range: OwlClassExpression;
    }
  | {
      readonly kind: 'objectPropertyCharacteristic';
      readonly characteristic: OwlCharacteristic;
      readonly property: OwlObjectProperty;
    }
  | { readonly kind: 'subDataPropertyOf'; readonly sub: string; readonly sup: string }
  | { readonly kind: 'equivalentDataProperties'; readonly items: readonly string[] }
  | { readonly kind: 'disjointDataProperties'; readonly items: readonly string[] }
  | {
      readonly kind: 'dataPropertyDomain';
      readonly property: string;
      readonly domain: OwlClassExpression;
    }
  | { readonly kind: 'dataPropertyRange'; readonly property: string; readonly range: OwlDataRange }
  | { readonly kind: 'functionalDataProperty'; readonly property: string }
  | { readonly kind: 'datatypeDefinition'; readonly datatype: string; readonly range: OwlDataRange }
  | {
      readonly kind: 'hasKey';
      readonly cls: OwlClassExpression;
      readonly objectProperties: readonly OwlObjectProperty[];
      readonly dataProperties: readonly string[];
    }
  | { readonly kind: 'sameIndividual'; readonly individuals: readonly OwlIndividual[] }
  | { readonly kind: 'differentIndividuals'; readonly individuals: readonly OwlIndividual[] }
  | {
      readonly kind: 'classAssertion';
      readonly cls: OwlClassExpression;
      readonly individual: OwlIndividual;
    }
  | {
      readonly kind: 'objectPropertyAssertion';
      readonly property: OwlObjectProperty;
      readonly source: OwlIndividual;
      readonly target: OwlIndividual;
    }
  | {
      readonly kind: 'negativeObjectPropertyAssertion';
      readonly property: OwlObjectProperty;
      readonly source: OwlIndividual;
      readonly target: OwlIndividual;
    }
  | {
      readonly kind: 'dataPropertyAssertion';
      readonly property: string;
      readonly source: OwlIndividual;
      readonly literal: OwlLiteral;
    }
  | {
      readonly kind: 'negativeDataPropertyAssertion';
      readonly property: string;
      readonly source: OwlIndividual;
      readonly literal: OwlLiteral;
    }
  | {
      readonly kind: 'annotationAssertion';
      readonly property: string;
      readonly subject: OwlAnnotationSubject;
      readonly value: OwlAnnotationValue;
    }
  | { readonly kind: 'subAnnotationPropertyOf'; readonly sub: string; readonly sup: string }
  | {
      readonly kind: 'annotationPropertyDomain';
      readonly property: string;
      readonly domain: string;
    }
  | { readonly kind: 'annotationPropertyRange'; readonly property: string; readonly range: string };

/** An axiom with its annotations and the span of the construct that stated it. */
export type OwlAnnotatedAxiom = {
  readonly annotations: readonly OwlAnnotation[];
  readonly axiom: OwlAxiom;
  readonly span: SourceSpan;
};

/** One parsed ontology document: header plus axioms, every axiom carrying its source span. */
export type OwlDocument = {
  readonly ontologyIri?: string;
  readonly versionIri?: string;
  readonly imports: readonly string[];
  readonly annotations: readonly OwlAnnotation[];
  readonly axioms: readonly OwlAnnotatedAxiom[];
  /** The span of the `Ontology(...)` header that states the ontology-level triples. */
  readonly headerSpan: SourceSpan;
};

/** A refusal raised by either parser with a message naming what was wrong and where. */
export class OwlSyntaxError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(offset < 0 ? message : `${message} at offset ${offset}`);
    this.name = 'OwlSyntaxError';
    this.offset = offset;
  }
}
