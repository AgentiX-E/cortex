/**
 * Structural model to RDF: the W3C "OWL 2 Mapping to RDF Graphs" tables applied to one parsed
 * document.
 *
 * ## What is implemented
 *
 * Every row of Table 1 is present: axioms, class expressions, data ranges, property expressions,
 * annotations and the `TANN` table, plus §2.3's three annotation schemes — a main triple gets an
 * `owl:Axiom` reification node, axioms that translate to a chain of pairs reify every pair, and
 * axioms already represented by a blank node (`NegativePropertyAssertion`, n-ary `AllDifferent`,
 * `AllDisjointClasses`, `AllDisjointProperties`) carry the annotation on that node. `Declaration`
 * maps to the `rdf:type` triple of the entity kind.
 *
 * ## What the mapper does not decide
 *
 * The mapper trusts the structural model: arities were checked by the parser that produced it.
 * Blank nodes are minted in document order, so a document's triples come out in a deterministic
 * order and two runs over one input produce the same output.
 */

import type {
  OwlAnnotatedAxiom,
  OwlAnnotation,
  OwlAnnotationValue,
  OwlCharacteristic,
  OwlClassExpression,
  OwlDataRange,
  OwlDocument,
  OwlEntityKind,
  OwlIndividual,
  OwlLiteral,
  OwlObjectProperty,
  OwlTerm,
  OwlTriple,
  SourceSpan,
} from './types.js';

export const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const RDFS_NS = 'http://www.w3.org/2000/01/rdf-schema#';
export const OWL_NS = 'http://www.w3.org/2002/07/owl#';
export const XSD_NS = 'http://www.w3.org/2001/XMLSchema#';

const RDF_TYPE = `${RDF_NS}type`;
const RDF_FIRST = `${RDF_NS}first`;
const RDF_REST = `${RDF_NS}rest`;
const RDF_NIL = `${RDF_NS}nil`;
const RDF_PLAIN_LITERAL = `${RDF_NS}PlainLiteral`;

const RDFS_SUBCLASS = `${RDFS_NS}subClassOf`;
const RDFS_SUBPROPERTY = `${RDFS_NS}subPropertyOf`;
const RDFS_DOMAIN = `${RDFS_NS}domain`;
const RDFS_RANGE = `${RDFS_NS}range`;
const RDFS_DATATYPE = `${RDFS_NS}Datatype`;

const OWL_ONTOLOGY = `${OWL_NS}Ontology`;
const OWL_CLASS = `${OWL_NS}Class`;
const OWL_OBJECT_PROPERTY = `${OWL_NS}ObjectProperty`;
const OWL_DATATYPE_PROPERTY = `${OWL_NS}DatatypeProperty`;
const OWL_ANNOTATION_PROPERTY = `${OWL_NS}AnnotationProperty`;
const OWL_NAMED_INDIVIDUAL = `${OWL_NS}NamedIndividual`;
const OWL_AXIOM = `${OWL_NS}Axiom`;
const OWL_ANNOTATION = `${OWL_NS}Annotation`;
const OWL_ANNOTATED_SOURCE = `${OWL_NS}annotatedSource`;
const OWL_ANNOTATED_PROPERTY = `${OWL_NS}annotatedProperty`;
const OWL_ANNOTATED_TARGET = `${OWL_NS}annotatedTarget`;
const OWL_IMPORTS = `${OWL_NS}imports`;
const OWL_VERSION_IRI = `${OWL_NS}versionIRI`;
const OWL_RESTRICTION = `${OWL_NS}Restriction`;
const OWL_ON_PROPERTY = `${OWL_NS}onProperty`;
const OWL_ON_PROPERTIES = `${OWL_NS}onProperties`;
const OWL_SOME_VALUES_FROM = `${OWL_NS}someValuesFrom`;
const OWL_ALL_VALUES_FROM = `${OWL_NS}allValuesFrom`;
const OWL_HAS_VALUE = `${OWL_NS}hasValue`;
const OWL_HAS_SELF = `${OWL_NS}hasSelf`;
const OWL_ON_CLASS = `${OWL_NS}onClass`;
const OWL_ON_DATA_RANGE = `${OWL_NS}onDataRange`;
const OWL_INTERSECTION_OF = `${OWL_NS}intersectionOf`;
const OWL_UNION_OF = `${OWL_NS}unionOf`;
const OWL_COMPLEMENT_OF = `${OWL_NS}complementOf`;
const OWL_DATATYPE_COMPLEMENT_OF = `${OWL_NS}datatypeComplementOf`;
const OWL_ONE_OF = `${OWL_NS}oneOf`;
const OWL_ON_DATATYPE = `${OWL_NS}onDatatype`;
const OWL_WITH_RESTRICTIONS = `${OWL_NS}withRestrictions`;
const OWL_INVERSE_OF = `${OWL_NS}inverseOf`;
const OWL_EQUIVALENT_CLASS = `${OWL_NS}equivalentClass`;
const OWL_DISJOINT_WITH = `${OWL_NS}disjointWith`;
const OWL_DISJOINT_UNION_OF = `${OWL_NS}disjointUnionOf`;
const OWL_ALL_DISJOINT_CLASSES = `${OWL_NS}AllDisjointClasses`;
const OWL_ALL_DISJOINT_PROPERTIES = `${OWL_NS}AllDisjointProperties`;
const OWL_ALL_DIFFERENT = `${OWL_NS}AllDifferent`;
const OWL_MEMBERS = `${OWL_NS}members`;
const OWL_HAS_KEY = `${OWL_NS}hasKey`;
const OWL_EQUIVALENT_PROPERTY = `${OWL_NS}equivalentProperty`;
const OWL_PROPERTY_DISJOINT_WITH = `${OWL_NS}propertyDisjointWith`;
const OWL_PROPERTY_CHAIN_AXIOM = `${OWL_NS}propertyChainAxiom`;
const OWL_SAME_AS = `${OWL_NS}sameAs`;
const OWL_DIFFERENT_FROM = `${OWL_NS}differentFrom`;
const OWL_NEGATIVE_PROPERTY_ASSERTION = `${OWL_NS}NegativePropertyAssertion`;
const OWL_SOURCE_INDIVIDUAL = `${OWL_NS}sourceIndividual`;
const OWL_ASSERTION_PROPERTY = `${OWL_NS}assertionProperty`;
const OWL_TARGET_INDIVIDUAL = `${OWL_NS}targetIndividual`;
const OWL_TARGET_VALUE = `${OWL_NS}targetValue`;
const OWL_FUNCTIONAL_PROPERTY = `${OWL_NS}FunctionalProperty`;

const XSD_NON_NEGATIVE_INTEGER = `${XSD_NS}nonNegativeInteger`;
const XSD_BOOLEAN = `${XSD_NS}boolean`;

/** Cardinality kind to its unqualified and qualified predicate. */
const CARDINALITY_PREDICATES: Readonly<Record<'min' | 'max' | 'exact', readonly [string, string]>> =
  {
    min: [`${OWL_NS}minCardinality`, `${OWL_NS}minQualifiedCardinality`],
    max: [`${OWL_NS}maxCardinality`, `${OWL_NS}maxQualifiedCardinality`],
    exact: [`${OWL_NS}cardinality`, `${OWL_NS}qualifiedCardinality`],
  };

/** Declaration entity kind to the class it asserts. */
const DECLARATION_TYPES: Readonly<Record<OwlEntityKind, string>> = {
  Class: OWL_CLASS,
  Datatype: RDFS_DATATYPE,
  ObjectProperty: OWL_OBJECT_PROPERTY,
  DataProperty: OWL_DATATYPE_PROPERTY,
  AnnotationProperty: OWL_ANNOTATION_PROPERTY,
  NamedIndividual: OWL_NAMED_INDIVIDUAL,
};

/** Characteristic name to the `owl:` class it asserts. */
const CHARACTERISTIC_TYPES: Readonly<Record<OwlCharacteristic, string>> = {
  Functional: OWL_FUNCTIONAL_PROPERTY,
  InverseFunctional: `${OWL_NS}InverseFunctionalProperty`,
  Reflexive: `${OWL_NS}ReflexiveProperty`,
  Irreflexive: `${OWL_NS}IrreflexiveProperty`,
  Symmetric: `${OWL_NS}SymmetricProperty`,
  Asymmetric: `${OWL_NS}AsymmetricProperty`,
  Transitive: `${OWL_NS}TransitiveProperty`,
};

function iri(value: string): OwlTerm {
  return { kind: 'iri', value };
}

function literalOf(value: string, datatype?: string, language?: string): OwlTerm {
  return {
    kind: 'literal',
    value,
    ...(datatype === undefined ? {} : { datatype }),
    ...(language === undefined ? {} : { language }),
  };
}

/**
 * Map one literal. `rdf:PlainLiteral` is the pre-RDF-1.1 encoding of an optional language tag:
 * the lexical form carries `@lang` at its end and the mapping turns it into a language-tagged
 * literal, or a plain literal when no tag is present.
 */
function literalTerm(literal: OwlLiteral): OwlTerm {
  if (literal.language !== undefined) {
    return literalOf(literal.lexical, undefined, literal.language);
  }
  if (literal.datatype === RDF_PLAIN_LITERAL) {
    const at = literal.lexical.lastIndexOf('@');
    if (at > 0) {
      const tag = literal.lexical.slice(at + 1);
      if (/^[A-Za-z]+(-[A-Za-z0-9]+)*$/.test(tag)) {
        return literalOf(literal.lexical.slice(0, at), undefined, tag);
      }
    }
    return literalOf(literal.lexical);
  }
  return literalOf(literal.lexical, literal.datatype);
}

/** One document being mapped: the triple list, blank node source and anonymous-individual map. */
class Mapper {
  private readonly triples: OwlTriple[] = [];
  private counter = 0;
  private readonly anonymous = new Map<string, OwlTerm>();

  fresh(): OwlTerm {
    this.counter += 1;
    return { kind: 'blank', value: `_:b${this.counter}` };
  }

  anon(id: string): OwlTerm {
    const existing = this.anonymous.get(id);
    if (existing !== undefined) return existing;
    this.counter += 1;
    const term: OwlTerm = { kind: 'blank', value: `_:a${this.counter}` };
    this.anonymous.set(id, term);
    return term;
  }

  add(subject: OwlTerm, predicate: string, object: OwlTerm, span: SourceSpan): void {
    this.triples.push({ start: span.start, end: span.end, subject, predicate, object });
  }

  list(items: readonly OwlTerm[], span: SourceSpan): OwlTerm {
    if (items.length === 0) return iri(RDF_NIL);
    const nodes: OwlTerm[] = items.map(() => this.fresh());
    for (let index = 0; index < items.length; index += 1) {
      const node = nodes[index] as OwlTerm;
      this.add(node, RDF_FIRST, items[index] as OwlTerm, span);
      const rest = index + 1 < items.length ? (nodes[index + 1] as OwlTerm) : iri(RDF_NIL);
      this.add(node, RDF_REST, rest, span);
    }
    return nodes[0] as OwlTerm;
  }

  /** Emit a main triple, reifying it on an `owl:Axiom` node when the axiom carries annotations. */
  main(
    subject: OwlTerm,
    predicate: string,
    object: OwlTerm,
    annotations: readonly OwlAnnotation[],
    span: SourceSpan,
  ): void {
    this.add(subject, predicate, object, span);
    if (annotations.length === 0) return;
    const node = this.fresh();
    this.add(node, RDF_TYPE, iri(OWL_AXIOM), span);
    this.add(node, OWL_ANNOTATED_SOURCE, subject, span);
    this.add(node, OWL_ANNOTATED_PROPERTY, iri(predicate), span);
    this.add(node, OWL_ANNOTATED_TARGET, object, span);
    for (const annotation of annotations) this.tann(annotation, node, span);
  }

  /** Attach one annotation to `target`, reifying nested annotations on an `owl:Annotation`. */
  tann(annotation: OwlAnnotation, target: OwlTerm, span: SourceSpan): void {
    const value = this.annotationValue(annotation.value);
    this.add(target, annotation.property, value, span);
    if (annotation.annotations.length === 0) return;
    const node = this.fresh();
    this.add(node, RDF_TYPE, iri(OWL_ANNOTATION), span);
    this.add(node, OWL_ANNOTATED_SOURCE, target, span);
    this.add(node, OWL_ANNOTATED_PROPERTY, iri(annotation.property), span);
    this.add(node, OWL_ANNOTATED_TARGET, value, span);
    for (const inner of annotation.annotations) this.tann(inner, node, span);
  }

  annotationValue(value: OwlAnnotationValue): OwlTerm {
    if (value.kind === 'iri') return iri(value.value);
    if (value.kind === 'anonymous') return this.anon(value.id);
    return literalTerm(value.literal);
  }

  individual(individual: OwlIndividual): OwlTerm {
    return individual.kind === 'named' ? iri(individual.iri) : this.anon(individual.id);
  }

  objectProperty(property: OwlObjectProperty, span: SourceSpan): OwlTerm {
    if (property.kind === 'property') return iri(property.iri);
    const node = this.fresh();
    this.add(node, OWL_INVERSE_OF, this.objectProperty(property.property, span), span);
    return node;
  }

  classExpression(expression: OwlClassExpression, span: SourceSpan): OwlTerm {
    switch (expression.kind) {
      case 'class':
        return iri(expression.iri);
      case 'intersection':
      case 'union': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_CLASS), span);
        const predicate = expression.kind === 'intersection' ? OWL_INTERSECTION_OF : OWL_UNION_OF;
        const items = expression.items.map((item) => this.classExpression(item, span));
        this.add(node, predicate, this.list(items, span), span);
        return node;
      }
      case 'complement': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_CLASS), span);
        this.add(node, OWL_COMPLEMENT_OF, this.classExpression(expression.item, span), span);
        return node;
      }
      case 'oneOf': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_CLASS), span);
        const items = expression.individuals.map((individual) => this.individual(individual));
        this.add(node, OWL_ONE_OF, this.list(items, span), span);
        return node;
      }
      case 'someValuesFrom':
      case 'allValuesFrom': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.add(node, OWL_ON_PROPERTY, this.objectProperty(expression.property, span), span);
        const predicate =
          expression.kind === 'someValuesFrom' ? OWL_SOME_VALUES_FROM : OWL_ALL_VALUES_FROM;
        this.add(node, predicate, this.classExpression(expression.filler, span), span);
        return node;
      }
      case 'hasValue': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.add(node, OWL_ON_PROPERTY, this.objectProperty(expression.property, span), span);
        this.add(node, OWL_HAS_VALUE, this.individual(expression.individual), span);
        return node;
      }
      case 'hasSelf': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.add(node, OWL_ON_PROPERTY, this.objectProperty(expression.property, span), span);
        this.add(node, OWL_HAS_SELF, literalOf('true', XSD_BOOLEAN), span);
        return node;
      }
      case 'cardinality': {
        const [unqualified, qualified] = CARDINALITY_PREDICATES[expression.cardinality];
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.add(node, OWL_ON_PROPERTY, this.objectProperty(expression.property, span), span);
        const count = literalOf(String(expression.value), XSD_NON_NEGATIVE_INTEGER);
        if (expression.filler === undefined) {
          this.add(node, unqualified, count, span);
        } else {
          this.add(node, qualified, count, span);
          this.add(node, OWL_ON_CLASS, this.classExpression(expression.filler, span), span);
        }
        return node;
      }
      case 'dataSomeValuesFrom':
      case 'dataAllValuesFrom': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.addProperties(node, expression.properties, span);
        const predicate =
          expression.kind === 'dataSomeValuesFrom' ? OWL_SOME_VALUES_FROM : OWL_ALL_VALUES_FROM;
        this.add(node, predicate, this.dataRange(expression.range, span), span);
        return node;
      }
      case 'dataHasValue': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.add(node, OWL_ON_PROPERTY, iri(expression.property), span);
        this.add(node, OWL_HAS_VALUE, literalTerm(expression.literal), span);
        return node;
      }
      case 'dataCardinality': {
        const [unqualified, qualified] = CARDINALITY_PREDICATES[expression.cardinality];
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(OWL_RESTRICTION), span);
        this.add(node, OWL_ON_PROPERTY, iri(expression.property), span);
        const count = literalOf(String(expression.value), XSD_NON_NEGATIVE_INTEGER);
        if (expression.range === undefined) {
          this.add(node, unqualified, count, span);
        } else {
          this.add(node, qualified, count, span);
          this.add(node, OWL_ON_DATA_RANGE, this.dataRange(expression.range, span), span);
        }
        return node;
      }
    }
  }

  /** One data property is `owl:onProperty`; two or more are an `owl:onProperties` list. */
  addProperties(node: OwlTerm, properties: readonly string[], span: SourceSpan): void {
    if (properties.length === 1) {
      this.add(node, OWL_ON_PROPERTY, iri(properties[0] as string), span);
      return;
    }
    const items = properties.map((property) => iri(property));
    this.add(node, OWL_ON_PROPERTIES, this.list(items, span), span);
  }

  dataRange(range: OwlDataRange, span: SourceSpan): OwlTerm {
    switch (range.kind) {
      case 'datatype':
        return iri(range.iri);
      case 'intersection':
      case 'union': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(RDFS_DATATYPE), span);
        const predicate = range.kind === 'intersection' ? OWL_INTERSECTION_OF : OWL_UNION_OF;
        const items = range.items.map((item) => this.dataRange(item, span));
        this.add(node, predicate, this.list(items, span), span);
        return node;
      }
      case 'complement': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(RDFS_DATATYPE), span);
        this.add(node, OWL_DATATYPE_COMPLEMENT_OF, this.dataRange(range.item, span), span);
        return node;
      }
      case 'oneOf': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(RDFS_DATATYPE), span);
        const items = range.literals.map((literal) => literalTerm(literal));
        this.add(node, OWL_ONE_OF, this.list(items, span), span);
        return node;
      }
      case 'restriction': {
        const node = this.fresh();
        this.add(node, RDF_TYPE, iri(RDFS_DATATYPE), span);
        this.add(node, OWL_ON_DATATYPE, iri(range.datatype), span);
        const facets = range.facets.map((facet) => {
          const holder = this.fresh();
          this.add(holder, facet.facet, literalTerm(facet.literal), span);
          return holder;
        });
        this.add(node, OWL_WITH_RESTRICTIONS, this.list(facets, span), span);
        return node;
      }
    }
  }

  /** An n-ary group: `owl:AllDisjointClasses`, `owl:AllDisjointProperties` or `owl:AllDifferent`. */
  memberGroup(
    items: readonly OwlTerm[],
    type: string,
    annotations: readonly OwlAnnotation[],
    span: SourceSpan,
  ): void {
    const node = this.fresh();
    this.add(node, RDF_TYPE, iri(type), span);
    this.add(node, OWL_MEMBERS, this.list(items, span), span);
    for (const annotation of annotations) this.tann(annotation, node, span);
  }

  pairChain(
    terms: readonly OwlTerm[],
    predicate: string,
    annotations: readonly OwlAnnotation[],
    span: SourceSpan,
  ): void {
    for (let index = 0; index + 1 < terms.length; index += 1) {
      this.main(terms[index] as OwlTerm, predicate, terms[index + 1] as OwlTerm, annotations, span);
    }
  }

  negativeAssertion(
    source: OwlTerm,
    property: OwlTerm,
    target: OwlTerm,
    targetPredicate: string,
    annotations: readonly OwlAnnotation[],
    span: SourceSpan,
  ): void {
    const node = this.fresh();
    this.add(node, RDF_TYPE, iri(OWL_NEGATIVE_PROPERTY_ASSERTION), span);
    this.add(node, OWL_SOURCE_INDIVIDUAL, source, span);
    this.add(node, OWL_ASSERTION_PROPERTY, property, span);
    this.add(node, targetPredicate, target, span);
    for (const annotation of annotations) this.tann(annotation, node, span);
  }

  mapAxiom(annotated: OwlAnnotatedAxiom): void {
    const { axiom, annotations, span } = annotated;
    switch (axiom.kind) {
      case 'declaration':
        this.main(
          iri(axiom.iri),
          RDF_TYPE,
          iri(DECLARATION_TYPES[axiom.entity]),
          annotations,
          span,
        );
        break;
      case 'subClassOf':
        this.main(
          this.classExpression(axiom.sub, span),
          RDFS_SUBCLASS,
          this.classExpression(axiom.sup, span),
          annotations,
          span,
        );
        break;
      case 'equivalentClasses': {
        const terms = axiom.items.map((item) => this.classExpression(item, span));
        this.pairChain(terms, OWL_EQUIVALENT_CLASS, annotations, span);
        break;
      }
      case 'disjointClasses': {
        const terms = axiom.items.map((item) => this.classExpression(item, span));
        if (terms.length === 2) {
          this.main(terms[0] as OwlTerm, OWL_DISJOINT_WITH, terms[1] as OwlTerm, annotations, span);
        } else {
          this.memberGroup(terms, OWL_ALL_DISJOINT_CLASSES, annotations, span);
        }
        break;
      }
      case 'disjointUnion': {
        const terms = axiom.items.map((item) => this.classExpression(item, span));
        this.main(iri(axiom.iri), OWL_DISJOINT_UNION_OF, this.list(terms, span), annotations, span);
        break;
      }
      case 'subObjectPropertyOf': {
        if ('chain' in axiom.sub) {
          const parts = axiom.sub.chain.map((part) => this.objectProperty(part, span));
          this.main(
            this.objectProperty(axiom.sup, span),
            OWL_PROPERTY_CHAIN_AXIOM,
            this.list(parts, span),
            annotations,
            span,
          );
        } else {
          this.main(
            this.objectProperty(axiom.sub, span),
            RDFS_SUBPROPERTY,
            this.objectProperty(axiom.sup, span),
            annotations,
            span,
          );
        }
        break;
      }
      case 'equivalentObjectProperties': {
        const terms = axiom.items.map((item) => this.objectProperty(item, span));
        this.pairChain(terms, OWL_EQUIVALENT_PROPERTY, annotations, span);
        break;
      }
      case 'disjointObjectProperties': {
        const terms = axiom.items.map((item) => this.objectProperty(item, span));
        if (terms.length === 2) {
          this.main(
            terms[0] as OwlTerm,
            OWL_PROPERTY_DISJOINT_WITH,
            terms[1] as OwlTerm,
            annotations,
            span,
          );
        } else {
          this.memberGroup(terms, OWL_ALL_DISJOINT_PROPERTIES, annotations, span);
        }
        break;
      }
      case 'inverseObjectProperties':
        this.main(
          this.objectProperty(axiom.left, span),
          OWL_INVERSE_OF,
          this.objectProperty(axiom.right, span),
          annotations,
          span,
        );
        break;
      case 'objectPropertyDomain':
        this.main(
          this.objectProperty(axiom.property, span),
          RDFS_DOMAIN,
          this.classExpression(axiom.domain, span),
          annotations,
          span,
        );
        break;
      case 'objectPropertyRange':
        this.main(
          this.objectProperty(axiom.property, span),
          RDFS_RANGE,
          this.classExpression(axiom.range, span),
          annotations,
          span,
        );
        break;
      case 'objectPropertyCharacteristic':
        this.main(
          this.objectProperty(axiom.property, span),
          RDF_TYPE,
          iri(CHARACTERISTIC_TYPES[axiom.characteristic]),
          annotations,
          span,
        );
        break;
      case 'subDataPropertyOf':
        this.main(iri(axiom.sub), RDFS_SUBPROPERTY, iri(axiom.sup), annotations, span);
        break;
      case 'equivalentDataProperties':
        this.pairChain(
          axiom.items.map((item) => iri(item)),
          OWL_EQUIVALENT_PROPERTY,
          annotations,
          span,
        );
        break;
      case 'disjointDataProperties': {
        const terms = axiom.items.map((item) => iri(item));
        if (terms.length === 2) {
          this.main(
            terms[0] as OwlTerm,
            OWL_PROPERTY_DISJOINT_WITH,
            terms[1] as OwlTerm,
            annotations,
            span,
          );
        } else {
          this.memberGroup(terms, OWL_ALL_DISJOINT_PROPERTIES, annotations, span);
        }
        break;
      }
      case 'dataPropertyDomain':
        this.main(
          iri(axiom.property),
          RDFS_DOMAIN,
          this.classExpression(axiom.domain, span),
          annotations,
          span,
        );
        break;
      case 'dataPropertyRange':
        this.main(
          iri(axiom.property),
          RDFS_RANGE,
          this.dataRange(axiom.range, span),
          annotations,
          span,
        );
        break;
      case 'functionalDataProperty':
        this.main(iri(axiom.property), RDF_TYPE, iri(OWL_FUNCTIONAL_PROPERTY), annotations, span);
        break;
      case 'datatypeDefinition':
        this.main(
          iri(axiom.datatype),
          OWL_EQUIVALENT_CLASS,
          this.dataRange(axiom.range, span),
          annotations,
          span,
        );
        break;
      case 'hasKey': {
        const properties = [
          ...axiom.objectProperties.map((property) => this.objectProperty(property, span)),
          ...axiom.dataProperties.map((property) => iri(property)),
        ];
        this.main(
          this.classExpression(axiom.cls, span),
          OWL_HAS_KEY,
          this.list(properties, span),
          annotations,
          span,
        );
        break;
      }
      case 'sameIndividual':
        this.pairChain(
          axiom.individuals.map((individual) => this.individual(individual)),
          OWL_SAME_AS,
          annotations,
          span,
        );
        break;
      case 'differentIndividuals': {
        const terms = axiom.individuals.map((individual) => this.individual(individual));
        if (terms.length === 2) {
          this.main(
            terms[0] as OwlTerm,
            OWL_DIFFERENT_FROM,
            terms[1] as OwlTerm,
            annotations,
            span,
          );
        } else {
          this.memberGroup(terms, OWL_ALL_DIFFERENT, annotations, span);
        }
        break;
      }
      case 'classAssertion':
        this.main(
          this.individual(axiom.individual),
          RDF_TYPE,
          this.classExpression(axiom.cls, span),
          annotations,
          span,
        );
        break;
      case 'objectPropertyAssertion': {
        const source = this.individual(axiom.source);
        const target = this.individual(axiom.target);
        let property = axiom.property;
        let reversed = false;
        while (property.kind === 'inverse') {
          property = property.property;
          reversed = !reversed;
        }
        if (reversed) {
          this.main(target, property.iri, source, annotations, span);
        } else {
          this.main(source, property.iri, target, annotations, span);
        }
        break;
      }
      case 'negativeObjectPropertyAssertion':
        this.negativeAssertion(
          this.individual(axiom.source),
          this.objectProperty(axiom.property, span),
          this.individual(axiom.target),
          OWL_TARGET_INDIVIDUAL,
          annotations,
          span,
        );
        break;
      case 'dataPropertyAssertion':
        this.main(
          this.individual(axiom.source),
          axiom.property,
          literalTerm(axiom.literal),
          annotations,
          span,
        );
        break;
      case 'negativeDataPropertyAssertion':
        this.negativeAssertion(
          this.individual(axiom.source),
          iri(axiom.property),
          literalTerm(axiom.literal),
          OWL_TARGET_VALUE,
          annotations,
          span,
        );
        break;
      case 'annotationAssertion':
        this.main(
          axiom.subject.kind === 'iri' ? iri(axiom.subject.value) : this.anon(axiom.subject.id),
          axiom.property,
          this.annotationValue(axiom.value),
          annotations,
          span,
        );
        break;
      case 'subAnnotationPropertyOf':
        this.main(iri(axiom.sub), RDFS_SUBPROPERTY, iri(axiom.sup), annotations, span);
        break;
      case 'annotationPropertyDomain':
        this.main(iri(axiom.property), RDFS_DOMAIN, iri(axiom.domain), annotations, span);
        break;
      case 'annotationPropertyRange':
        this.main(iri(axiom.property), RDFS_RANGE, iri(axiom.range), annotations, span);
        break;
    }
  }

  mapDocument(document: OwlDocument): OwlTriple[] {
    const headerSpan = document.headerSpan;
    const ontology = document.ontologyIri === undefined ? this.fresh() : iri(document.ontologyIri);
    this.add(ontology, RDF_TYPE, iri(OWL_ONTOLOGY), headerSpan);
    if (document.versionIri !== undefined) {
      this.add(ontology, OWL_VERSION_IRI, iri(document.versionIri), headerSpan);
    }
    for (const imported of document.imports) {
      this.add(ontology, OWL_IMPORTS, iri(imported), headerSpan);
    }
    for (const annotation of document.annotations) this.tann(annotation, ontology, headerSpan);
    for (const axiom of document.axioms) this.mapAxiom(axiom);
    return this.triples;
  }
}

/** Map one parsed document to RDF triples. */
export function mapDocument(document: OwlDocument): OwlTriple[] {
  return new Mapper().mapDocument(document);
}
