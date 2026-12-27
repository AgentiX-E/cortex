/**
 * OWL 2 XML Serialization reader: a positioned XML tree plus the prefix/base context to the same
 * structural model the Functional-Style reader produces.
 *
 * ## What the reader accepts
 *
 * The element vocabulary of the OWL 2 XML Syntax schema (root `Ontology` in the OWL namespace,
 * `Prefix`, `Import`, every axiom, class expression, data range, object property expression and
 * annotation), `IRI`/`abbreviatedIRI` attribute pairs, `nodeID` anonymous individuals,
 * `xml:base` inheritance, `xsd:anyURI` resolution of IRI-valued attributes and text, `xml:lang`
 * on literals, and nested `Annotation` children wherever axiom annotations are allowed.
 *
 * ## What is refused
 *
 * A root outside the OWL namespace, an element outside the schema, an entity element with both
 * or neither of `IRI`/`abbreviatedIRI`, an undeclared prefix, a `Prefix` element without
 * `name`/`IRI`, a non-text child inside a text-valued element, non-whitespace text between
 * elements, a bad `cardinality` or missing `nodeID`, both `xml:lang` and `datatypeIRI` on one
 * literal, wrong argument counts and wrong argument element names are all `OwlSyntaxError`.
 */

import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';
import { isXmlText, type XmlElement } from '../text/xml.js';
import { OWL_NS, RDF_NS, RDFS_NS, XSD_NS } from './rdf.js';
import { OwlSyntaxError } from './types.js';
import type {
  OwlAnnotatedAxiom,
  OwlAnnotation,
  OwlAnnotationSubject,
  OwlAnnotationValue,
  OwlAxiom,
  OwlCharacteristic,
  OwlClassExpression,
  OwlDataRange,
  OwlDocument,
  OwlEntityKind,
  OwlIndividual,
  OwlLiteral,
  OwlObjectProperty,
} from './types.js';

type NamespaceScope = ReadonlyMap<string, string>;

const DEFAULT_PREFIXES: readonly (readonly [string, string])[] = [
  ['owl', OWL_NS],
  ['rdf', RDF_NS],
  ['rdfs', RDFS_NS],
  ['xsd', XSD_NS],
];

const ENTITY_KINDS: readonly OwlEntityKind[] = [
  'Class',
  'Datatype',
  'ObjectProperty',
  'DataProperty',
  'AnnotationProperty',
  'NamedIndividual',
];

const CHARACTERISTIC_ELEMENTS: Readonly<Record<string, OwlCharacteristic>> = {
  FunctionalObjectProperty: 'Functional',
  InverseFunctionalObjectProperty: 'InverseFunctional',
  ReflexiveObjectProperty: 'Reflexive',
  IrreflexiveObjectProperty: 'Irreflexive',
  SymmetricObjectProperty: 'Symmetric',
  AsymmetricObjectProperty: 'Asymmetric',
  TransitiveObjectProperty: 'Transitive',
};

function attrValue(element: XmlElement, name: string): string | undefined {
  const found = element.attrs.find((attr: { name: string; value: string }) => attr.name === name);
  return found?.value;
}

function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function elementChildren(element: XmlElement): XmlElement[] {
  const children: XmlElement[] = [];
  for (const child of element.children) {
    if (isXmlText(child)) {
      if (child.value.trim() !== '') {
        throw new OwlSyntaxError(
          `unexpected text inside <${element.name}>: "${child.value.trim().slice(0, 24)}"`,
          child.start,
        );
      }
      continue;
    }
    children.push(child);
  }
  return children;
}

function textOnly(element: XmlElement): string {
  let text = '';
  for (const child of element.children) {
    if (!isXmlText(child)) {
      throw new OwlSyntaxError(`<${element.name}> must contain text only`, child.start);
    }
    text += child.value;
  }
  return text;
}

class OwlXmlReader {
  private readonly prefixes = new Map<string, string>(DEFAULT_PREFIXES);

  constructor(
    private readonly root: XmlElement,
    private readonly baseUri: string | undefined,
  ) {}

  private fail(message: string, at: number): never {
    throw new OwlSyntaxError(message, at);
  }

  private extendScope(parent: NamespaceScope, element: XmlElement): NamespaceScope {
    let scope: Map<string, string> | undefined;
    for (const attr of element.attrs) {
      if (attr.name === 'xmlns') {
        scope ??= new Map(parent);
        scope.set('', attr.value);
      } else if (attr.name.startsWith('xmlns:')) {
        scope ??= new Map(parent);
        scope.set(attr.name.slice('xmlns:'.length), attr.value);
      }
    }
    return scope ?? parent;
  }

  private namespaceOf(element: XmlElement, scope: NamespaceScope): string | undefined {
    const colon = element.name.indexOf(':');
    const prefix = colon === -1 ? '' : element.name.slice(0, colon);
    return scope.get(prefix);
  }

  private checkOwl(element: XmlElement, scope: NamespaceScope): string {
    if (this.namespaceOf(element, scope) !== OWL_NS) {
      this.fail(`element <${element.name}> is not in the OWL namespace`, element.start);
    }
    return localName(element.name);
  }

  private baseFor(element: XmlElement, inherited: string | undefined): string | undefined {
    const value = attrValue(element, 'xml:base');
    if (value === undefined) return inherited;
    if (isAbsoluteIri(value)) return value;
    return inherited === undefined ? undefined : resolveIriReference(inherited, value);
  }

  private resolveIri(value: string, base: string | undefined, at: number): string {
    if (isAbsoluteIri(value)) return value;
    if (base === undefined) this.fail(`relative IRI "${value}" has no base IRI`, at);
    return resolveIriReference(base, value);
  }

  private expandAbbreviated(value: string, base: string | undefined, at: number): string {
    const colon = value.indexOf(':');
    if (colon === -1) this.fail(`"${value}" is not an abbreviated IRI (no prefix)`, at);
    const prefix = value.slice(0, colon);
    const local = value.slice(colon + 1);
    const namespace = this.prefixes.get(prefix);
    if (namespace === undefined) this.fail(`undeclared prefix "${prefix}"`, at);
    return this.resolveIri(namespace + local, base, at);
  }

  private facetIri(value: string, base: string | undefined, at: number): string {
    const colon = value.indexOf(':');
    if (colon !== -1) {
      const prefix = value.slice(0, colon);
      const namespace = this.prefixes.get(prefix);
      if (namespace !== undefined) {
        return this.resolveIri(namespace + value.slice(colon + 1), base, at);
      }
    }
    if (value.includes('://')) return this.resolveIri(value, base, at);
    return this.expandAbbreviated(value, base, at);
  }

  /** The IRI of an element that names one entity through an `IRI` or `abbreviatedIRI` attribute. */
  private entityIri(element: XmlElement, base: string | undefined): string {
    if (elementChildren(element).length !== 0) {
      this.fail(`<${element.name}> must be empty`, element.start);
    }
    const iri = attrValue(element, 'IRI');
    const abbreviated = attrValue(element, 'abbreviatedIRI');
    if (iri !== undefined && abbreviated !== undefined) {
      this.fail(`<${element.name}> carries both IRI and abbreviatedIRI`, element.start);
    }
    if (iri !== undefined) return this.resolveIri(iri, base, element.start);
    if (abbreviated !== undefined) {
      return this.expandAbbreviated(abbreviated, base, element.start);
    }
    return this.fail(`<${element.name}> needs an IRI or abbreviatedIRI attribute`, element.start);
  }

  private iriElementText(element: XmlElement, base: string | undefined): string {
    const text = textOnly(element).trim();
    if (text === '') this.fail(`<${element.name}> is empty`, element.start);
    return this.resolveIri(text, base, element.start);
  }

  private parseLiteral(element: XmlElement, base: string | undefined): OwlLiteral {
    const datatype = attrValue(element, 'datatypeIRI');
    const language = attrValue(element, 'xml:lang');
    if (datatype !== undefined && language !== undefined) {
      this.fail('a Literal cannot carry both xml:lang and datatypeIRI', element.start);
    }
    const lexical = textOnly(element);
    if (language !== undefined) return { lexical, language };
    if (datatype !== undefined)
      return { lexical, datatype: this.resolveIri(datatype, base, element.start) };
    return { lexical };
  }

  private parseAnonymousIndividual(element: XmlElement): string {
    const id = attrValue(element, 'nodeID');
    if (id === undefined || id.trim() === '') {
      this.fail('AnonymousIndividual needs a nodeID attribute', element.start);
    }
    return id;
  }

  private parseIndividual(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlIndividual {
    const local = this.checkOwl(element, scope);
    if (local === 'NamedIndividual') return { kind: 'named', iri: this.entityIri(element, base) };
    if (local === 'AnonymousIndividual')
      return { kind: 'anonymous', id: this.parseAnonymousIndividual(element) };
    return this.fail(`<${element.name}> is not an individual`, element.start);
  }

  private parseObjectProperty(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlObjectProperty {
    const local = this.checkOwl(element, scope);
    if (local === 'ObjectProperty') return { kind: 'property', iri: this.entityIri(element, base) };
    if (local === 'ObjectInverseOf') {
      const children = elementChildren(element);
      if (children.length !== 1) {
        this.fail('ObjectInverseOf needs exactly one property expression', element.start);
      }
      const inner = children[0] as XmlElement;
      const innerScope = this.extendScope(scope, inner);
      const innerBase = this.baseFor(inner, base);
      return { kind: 'inverse', property: this.parseObjectProperty(inner, innerScope, innerBase) };
    }
    return this.fail(`<${element.name}> is not an object property expression`, element.start);
  }

  private parseDataRange(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlDataRange {
    const local = this.checkOwl(element, scope);
    switch (local) {
      case 'Datatype':
        return { kind: 'datatype', iri: this.entityIri(element, base) };
      case 'DataIntersectionOf':
      case 'DataUnionOf': {
        const children = elementChildren(element);
        const items = children.map((child) =>
          this.parseDataRange(child, this.extendScope(scope, child), this.baseFor(child, base)),
        );
        if (items.length < 2) this.fail(`${local} needs at least two data ranges`, element.start);
        return { kind: local === 'DataIntersectionOf' ? 'intersection' : 'union', items };
      }
      case 'DataComplementOf': {
        const children = elementChildren(element);
        if (children.length !== 1)
          this.fail('DataComplementOf needs exactly one data range', element.start);
        const child = children[0] as XmlElement;
        return {
          kind: 'complement',
          item: this.parseDataRange(
            child,
            this.extendScope(scope, child),
            this.baseFor(child, base),
          ),
        };
      }
      case 'DataOneOf': {
        const children = elementChildren(element);
        if (children.length === 0) this.fail('DataOneOf needs at least one literal', element.start);
        const literals = children.map((child) => {
          const childScope = this.extendScope(scope, child);
          const childBase = this.baseFor(child, base);
          this.checkOwl(child, childScope);
          if (localName(child.name) !== 'Literal') {
            this.fail(`<${child.name}> is not a Literal`, child.start);
          }
          return this.parseLiteral(child, childBase);
        });
        return { kind: 'oneOf', literals };
      }
      case 'DatatypeRestriction': {
        const children = elementChildren(element);
        if (children.length < 2) {
          this.fail('DatatypeRestriction needs a datatype and at least one facet', element.start);
        }
        const datatypeChild = children[0] as XmlElement;
        const datatypeScope = this.extendScope(scope, datatypeChild);
        if (this.checkOwl(datatypeChild, datatypeScope) !== 'Datatype') {
          this.fail(`<${datatypeChild.name}> is not a Datatype`, datatypeChild.start);
        }
        const datatype = this.entityIri(datatypeChild, this.baseFor(datatypeChild, base));
        const facets = children.slice(1).map((facetChild) => {
          const facetScope = this.extendScope(scope, facetChild);
          this.checkOwl(facetChild, facetScope);
          if (localName(facetChild.name) !== 'FacetRestriction') {
            this.fail(`<${facetChild.name}> is not a FacetRestriction`, facetChild.start);
          }
          const facet = attrValue(facetChild, 'facet');
          if (facet === undefined)
            this.fail('FacetRestriction needs a facet attribute', facetChild.start);
          const facetBase = this.baseFor(facetChild, base);
          const parts = elementChildren(facetChild);
          if (parts.length !== 1) this.fail('FacetRestriction needs one Literal', facetChild.start);
          const literalChild = parts[0] as XmlElement;
          this.checkOwl(literalChild, this.extendScope(facetScope, literalChild));
          if (localName(literalChild.name) !== 'Literal') {
            this.fail(`<${literalChild.name}> is not a Literal`, literalChild.start);
          }
          return {
            facet: this.facetIri(facet, facetBase, facetChild.start),
            literal: this.parseLiteral(literalChild, this.baseFor(literalChild, facetBase)),
          };
        });
        return { kind: 'restriction', datatype, facets };
      }
      default:
        return this.fail(`<${element.name}> is not a data range`, element.start);
    }
  }

  private parseClassExpression(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlClassExpression {
    const local = this.checkOwl(element, scope);
    const childArgs = (): {
      element: XmlElement;
      scope: NamespaceScope;
      base: string | undefined;
    }[] =>
      elementChildren(element).map((child) => ({
        element: child,
        scope: this.extendScope(scope, child),
        base: this.baseFor(child, base),
      }));
    switch (local) {
      case 'Class':
        return { kind: 'class', iri: this.entityIri(element, base) };
      case 'ObjectIntersectionOf':
      case 'ObjectUnionOf': {
        const args = childArgs();
        const items = args.map((arg) =>
          this.parseClassExpression(arg.element, arg.scope, arg.base),
        );
        if (items.length < 2)
          this.fail(`${local} needs at least two class expressions`, element.start);
        return { kind: local === 'ObjectIntersectionOf' ? 'intersection' : 'union', items };
      }
      case 'ObjectComplementOf': {
        const args = childArgs();
        if (args.length !== 1)
          this.fail('ObjectComplementOf needs exactly one class expression', element.start);
        const only = args[0] as (typeof args)[number];
        return {
          kind: 'complement',
          item: this.parseClassExpression(only.element, only.scope, only.base),
        };
      }
      case 'ObjectOneOf': {
        const args = childArgs();
        if (args.length === 0)
          this.fail('ObjectOneOf needs at least one individual', element.start);
        return {
          kind: 'oneOf',
          individuals: args.map((arg) => this.parseIndividual(arg.element, arg.scope, arg.base)),
        };
      }
      case 'ObjectSomeValuesFrom':
      case 'ObjectAllValuesFrom': {
        const args = childArgs();
        if (args.length !== 2)
          this.fail(`${local} needs a property and a class expression`, element.start);
        const property = this.parseObjectProperty(args[0]!.element, args[0]!.scope, args[0]!.base);
        const filler = this.parseClassExpression(args[1]!.element, args[1]!.scope, args[1]!.base);
        return {
          kind: local === 'ObjectSomeValuesFrom' ? 'someValuesFrom' : 'allValuesFrom',
          property,
          filler,
        };
      }
      case 'ObjectHasValue': {
        const args = childArgs();
        if (args.length !== 2)
          this.fail('ObjectHasValue needs a property and an individual', element.start);
        return {
          kind: 'hasValue',
          property: this.parseObjectProperty(args[0]!.element, args[0]!.scope, args[0]!.base),
          individual: this.parseIndividual(args[1]!.element, args[1]!.scope, args[1]!.base),
        };
      }
      case 'ObjectHasSelf': {
        const args = childArgs();
        if (args.length !== 1) this.fail('ObjectHasSelf needs exactly one property', element.start);
        return {
          kind: 'hasSelf',
          property: this.parseObjectProperty(args[0]!.element, args[0]!.scope, args[0]!.base),
        };
      }
      case 'ObjectMinCardinality':
      case 'ObjectMaxCardinality':
      case 'ObjectExactCardinality': {
        const cardinality = this.cardinalityAttr(element);
        const args = childArgs();
        if (args.length < 1 || args.length > 2) {
          this.fail(`${local} needs a property and at most one class expression`, element.start);
        }
        const property = this.parseObjectProperty(args[0]!.element, args[0]!.scope, args[0]!.base);
        const filler =
          args.length === 2
            ? this.parseClassExpression(args[1]!.element, args[1]!.scope, args[1]!.base)
            : undefined;
        return {
          kind: 'cardinality',
          cardinality:
            local === 'ObjectMinCardinality'
              ? 'min'
              : local === 'ObjectMaxCardinality'
                ? 'max'
                : 'exact',
          value: cardinality,
          property,
          ...(filler === undefined ? {} : { filler }),
        };
      }
      case 'DataSomeValuesFrom':
      case 'DataAllValuesFrom': {
        const args = childArgs();
        const properties: string[] = [];
        let rangeIndex = 0;
        for (let index = 0; index < args.length; index += 1) {
          const arg = args[index]!;
          const name = this.checkOwl(arg.element, arg.scope);
          if (name === 'DataProperty') {
            properties.push(this.entityIri(arg.element, arg.base));
            rangeIndex = index + 1;
            continue;
          }
          rangeIndex = index;
          break;
        }
        if (properties.length === 0)
          this.fail(`${local} needs at least one data property`, element.start);
        if (args.length !== rangeIndex + 1)
          this.fail(`${local} needs exactly one data range`, element.start);
        const rangeArg = args[rangeIndex]!;
        return {
          kind: local === 'DataSomeValuesFrom' ? 'dataSomeValuesFrom' : 'dataAllValuesFrom',
          properties,
          range: this.parseDataRange(rangeArg.element, rangeArg.scope, rangeArg.base),
        };
      }
      case 'DataHasValue': {
        const args = childArgs();
        if (args.length !== 2)
          this.fail('DataHasValue needs a data property and a literal', element.start);
        const propertyArg = args[0]!;
        this.requireElement(propertyArg.element, propertyArg.scope, 'DataProperty');
        const literalArg = args[1]!;
        this.requireElement(literalArg.element, literalArg.scope, 'Literal');
        return {
          kind: 'dataHasValue',
          property: this.entityIri(propertyArg.element, propertyArg.base),
          literal: this.parseLiteral(literalArg.element, literalArg.base),
        };
      }
      case 'DataMinCardinality':
      case 'DataMaxCardinality':
      case 'DataExactCardinality': {
        const cardinality = this.cardinalityAttr(element);
        const args = childArgs();
        if (args.length < 1 || args.length > 2) {
          this.fail(`${local} needs a data property and at most one data range`, element.start);
        }
        const propertyArg = args[0]!;
        this.requireElement(propertyArg.element, propertyArg.scope, 'DataProperty');
        const range =
          args.length === 2
            ? this.parseDataRange(args[1]!.element, args[1]!.scope, args[1]!.base)
            : undefined;
        return {
          kind: 'dataCardinality',
          cardinality:
            local === 'DataMinCardinality'
              ? 'min'
              : local === 'DataMaxCardinality'
                ? 'max'
                : 'exact',
          value: cardinality,
          property: this.entityIri(propertyArg.element, propertyArg.base),
          ...(range === undefined ? {} : { range }),
        };
      }
      default:
        return this.fail(`<${element.name}> is not a class expression`, element.start);
    }
  }

  private requireElement(element: XmlElement, scope: NamespaceScope, expected: string): void {
    const local = this.checkOwl(element, scope);
    if (local !== expected)
      this.fail(`expected <${expected}> but found <${element.name}>`, element.start);
  }

  private cardinalityAttr(element: XmlElement): number {
    const value = attrValue(element, 'cardinality');
    if (value === undefined || !/^[0-9]+$/.test(value)) {
      this.fail(
        `<${element.name}> needs a non-negative integer cardinality attribute`,
        element.start,
      );
    }
    return Number(value);
  }

  private parseAnnotation(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlAnnotation {
    const children = elementChildren(element);
    let index = 0;
    const annotations: OwlAnnotation[] = [];
    while (index < children.length) {
      const child = children[index] as XmlElement;
      const childScope = this.extendScope(scope, child);
      this.checkOwl(child, childScope);
      if (localName(child.name) !== 'Annotation') break;
      annotations.push(this.parseAnnotation(child, childScope, this.baseFor(child, base)));
      index += 1;
    }
    if (children.length !== index + 2) {
      this.fail(
        'Annotation needs a property and one value after its nested annotations',
        element.start,
      );
    }
    const propertyChild = children[index] as XmlElement;
    const propertyScope = this.extendScope(scope, propertyChild);
    this.requireElement(propertyChild, propertyScope, 'AnnotationProperty');
    const property = this.entityIri(propertyChild, this.baseFor(propertyChild, base));
    const valueChild = children[index + 1] as XmlElement;
    const value = this.parseAnnotationValue(
      valueChild,
      this.extendScope(scope, valueChild),
      this.baseFor(valueChild, base),
    );
    return { property, value, annotations };
  }

  private parseAnnotationValue(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlAnnotationValue {
    const local = this.checkOwl(element, scope);
    if (local === 'IRI') return { kind: 'iri', value: this.iriElementText(element, base) };
    if (local === 'AbbreviatedIRI') {
      return {
        kind: 'iri',
        value: this.expandAbbreviated(textOnly(element).trim(), base, element.start),
      };
    }
    if (local === 'AnonymousIndividual')
      return { kind: 'anonymous', id: this.parseAnonymousIndividual(element) };
    if (local === 'Literal') return { kind: 'literal', literal: this.parseLiteral(element, base) };
    return this.fail(`<${element.name}> is not an annotation value`, element.start);
  }

  private parseAnnotationSubject(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlAnnotationSubject {
    const local = this.checkOwl(element, scope);
    if (local === 'IRI') return { kind: 'iri', value: this.iriElementText(element, base) };
    if (local === 'AbbreviatedIRI') {
      return {
        kind: 'iri',
        value: this.expandAbbreviated(textOnly(element).trim(), base, element.start),
      };
    }
    if (local === 'AnonymousIndividual')
      return { kind: 'anonymous', id: this.parseAnonymousIndividual(element) };
    return this.fail(`<${element.name}> is not an annotation subject`, element.start);
  }

  private dataPropertyArg(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): string {
    this.requireElement(element, scope, 'DataProperty');
    return this.entityIri(element, base);
  }

  private parseAxiom(
    element: XmlElement,
    scope: NamespaceScope,
    base: string | undefined,
  ): OwlAnnotatedAxiom {
    const local = this.checkOwl(element, scope);
    const children = elementChildren(element);
    const args: { element: XmlElement; scope: NamespaceScope; base: string | undefined }[] = [];
    const annotations: OwlAnnotation[] = [];
    let parsingAnnotations = true;
    for (const child of children) {
      const childScope = this.extendScope(scope, child);
      const childBase = this.baseFor(child, base);
      const childLocal = this.checkOwl(child, childScope);
      if (parsingAnnotations && childLocal === 'Annotation') {
        annotations.push(this.parseAnnotation(child, childScope, childBase));
        continue;
      }
      parsingAnnotations = false;
      args.push({ element: child, scope: childScope, base: childBase });
    }
    const expectCount = (count: number, label: string): void => {
      if (args.length !== count) {
        this.fail(`${label} needs ${count} argument(s), found ${args.length}`, element.start);
      }
    };
    const classAt = (index: number): OwlClassExpression => {
      const arg = args[index] as (typeof args)[number];
      return this.parseClassExpression(arg.element, arg.scope, arg.base);
    };
    const propertyAt = (index: number): OwlObjectProperty => {
      const arg = args[index] as (typeof args)[number];
      return this.parseObjectProperty(arg.element, arg.scope, arg.base);
    };
    const individualAt = (index: number): OwlIndividual => {
      const arg = args[index] as (typeof args)[number];
      return this.parseIndividual(arg.element, arg.scope, arg.base);
    };
    const span = { start: element.start, end: element.end };
    const finish = (axiom: OwlAxiom): OwlAnnotatedAxiom => ({ annotations, axiom, span });
    switch (local) {
      case 'Declaration': {
        expectCount(1, local);
        const arg = args[0]!;
        const entity = this.checkOwl(arg.element, arg.scope);
        if (!ENTITY_KINDS.includes(entity as OwlEntityKind)) {
          this.fail(`<${arg.element.name}> is not a declaration entity`, arg.element.start);
        }
        return finish({
          kind: 'declaration',
          entity: entity as OwlEntityKind,
          iri: this.entityIri(arg.element, arg.base),
        });
      }
      case 'SubClassOf':
        expectCount(2, local);
        return finish({ kind: 'subClassOf', sub: classAt(0), sup: classAt(1) });
      case 'EquivalentClasses':
      case 'DisjointClasses': {
        if (args.length < 2)
          this.fail(`${local} needs at least two class expressions`, element.start);
        const items = args.map((arg) =>
          this.parseClassExpression(arg.element, arg.scope, arg.base),
        );
        return finish({
          kind: local === 'EquivalentClasses' ? 'equivalentClasses' : 'disjointClasses',
          items,
        });
      }
      case 'DisjointUnion': {
        if (args.length < 3)
          this.fail(
            'DisjointUnion needs a class and at least two class expressions',
            element.start,
          );
        const first = args[0]!;
        this.requireElement(first.element, first.scope, 'Class');
        const iri = this.entityIri(first.element, first.base);
        const items = args
          .slice(1)
          .map((arg) => this.parseClassExpression(arg.element, arg.scope, arg.base));
        return finish({ kind: 'disjointUnion', iri, items });
      }
      case 'SubObjectPropertyOf': {
        expectCount(2, local);
        const subArg = args[0]!;
        let sub: OwlObjectProperty | { readonly chain: readonly OwlObjectProperty[] };
        if (this.checkOwl(subArg.element, subArg.scope) === 'ObjectPropertyChain') {
          const chainArgs = elementChildren(subArg.element);
          if (chainArgs.length < 2)
            this.fail('ObjectPropertyChain needs at least two properties', subArg.element.start);
          sub = {
            chain: chainArgs.map((child) =>
              this.parseObjectProperty(
                child,
                this.extendScope(subArg.scope, child),
                this.baseFor(child, subArg.base),
              ),
            ),
          };
        } else {
          sub = this.parseObjectProperty(subArg.element, subArg.scope, subArg.base);
        }
        return finish({ kind: 'subObjectPropertyOf', sub, sup: propertyAt(1) });
      }
      case 'EquivalentObjectProperties':
      case 'DisjointObjectProperties': {
        if (args.length < 2)
          this.fail(`${local} needs at least two property expressions`, element.start);
        const items = args.map((arg) => this.parseObjectProperty(arg.element, arg.scope, arg.base));
        return finish({
          kind:
            local === 'EquivalentObjectProperties'
              ? 'equivalentObjectProperties'
              : 'disjointObjectProperties',
          items,
        });
      }
      case 'InverseObjectProperties': {
        expectCount(2, local);
        return finish({
          kind: 'inverseObjectProperties',
          left: propertyAt(0),
          right: propertyAt(1),
        });
      }
      case 'ObjectPropertyDomain':
      case 'ObjectPropertyRange':
        expectCount(2, local);
        return finish(
          local === 'ObjectPropertyDomain'
            ? { kind: 'objectPropertyDomain', property: propertyAt(0), domain: classAt(1) }
            : { kind: 'objectPropertyRange', property: propertyAt(0), range: classAt(1) },
        );
      case 'FunctionalObjectProperty':
      case 'InverseFunctionalObjectProperty':
      case 'ReflexiveObjectProperty':
      case 'IrreflexiveObjectProperty':
      case 'SymmetricObjectProperty':
      case 'AsymmetricObjectProperty':
      case 'TransitiveObjectProperty':
        expectCount(1, local);
        return finish({
          kind: 'objectPropertyCharacteristic',
          characteristic: CHARACTERISTIC_ELEMENTS[local] as OwlCharacteristic,
          property: propertyAt(0),
        });
      case 'SubDataPropertyOf':
        expectCount(2, local);
        return finish({
          kind: 'subDataPropertyOf',
          sub: this.dataPropertyArg(args[0]!.element, args[0]!.scope, args[0]!.base),
          sup: this.dataPropertyArg(args[1]!.element, args[1]!.scope, args[1]!.base),
        });
      case 'EquivalentDataProperties':
      case 'DisjointDataProperties': {
        if (args.length < 2)
          this.fail(`${local} needs at least two data properties`, element.start);
        const items = args.map((arg) => this.dataPropertyArg(arg.element, arg.scope, arg.base));
        return finish({
          kind:
            local === 'EquivalentDataProperties'
              ? 'equivalentDataProperties'
              : 'disjointDataProperties',
          items,
        });
      }
      case 'DataPropertyDomain':
        expectCount(2, local);
        return finish({
          kind: 'dataPropertyDomain',
          property: this.dataPropertyArg(args[0]!.element, args[0]!.scope, args[0]!.base),
          domain: classAt(1),
        });
      case 'DataPropertyRange':
        expectCount(2, local);
        return finish({
          kind: 'dataPropertyRange',
          property: this.dataPropertyArg(args[0]!.element, args[0]!.scope, args[0]!.base),
          range: this.parseDataRange(args[1]!.element, args[1]!.scope, args[1]!.base),
        });
      case 'FunctionalDataProperty':
        expectCount(1, local);
        return finish({
          kind: 'functionalDataProperty',
          property: this.dataPropertyArg(args[0]!.element, args[0]!.scope, args[0]!.base),
        });
      case 'DatatypeDefinition': {
        expectCount(2, local);
        this.requireElement(args[0]!.element, args[0]!.scope, 'Datatype');
        return finish({
          kind: 'datatypeDefinition',
          datatype: this.entityIri(args[0]!.element, args[0]!.base),
          range: this.parseDataRange(args[1]!.element, args[1]!.scope, args[1]!.base),
        });
      }
      case 'HasKey': {
        if (args.length === 0) this.fail('HasKey needs a class expression', element.start);
        const cls = classAt(0);
        const objectProperties: OwlObjectProperty[] = [];
        const dataProperties: string[] = [];
        for (const arg of args.slice(1)) {
          const name = this.checkOwl(arg.element, arg.scope);
          if (name === 'DataProperty') {
            dataProperties.push(this.entityIri(arg.element, arg.base));
          } else {
            objectProperties.push(this.parseObjectProperty(arg.element, arg.scope, arg.base));
          }
        }
        return finish({ kind: 'hasKey', cls, objectProperties, dataProperties });
      }
      case 'SameIndividual':
      case 'DifferentIndividuals': {
        if (args.length < 2) this.fail(`${local} needs at least two individuals`, element.start);
        const individuals = args.map((arg) =>
          this.parseIndividual(arg.element, arg.scope, arg.base),
        );
        return finish({
          kind: local === 'SameIndividual' ? 'sameIndividual' : 'differentIndividuals',
          individuals,
        });
      }
      case 'ClassAssertion':
        expectCount(2, local);
        return finish({ kind: 'classAssertion', cls: classAt(0), individual: individualAt(1) });
      case 'ObjectPropertyAssertion':
      case 'NegativeObjectPropertyAssertion':
        expectCount(3, local);
        return finish({
          kind:
            local === 'ObjectPropertyAssertion'
              ? 'objectPropertyAssertion'
              : 'negativeObjectPropertyAssertion',
          property: propertyAt(0),
          source: individualAt(1),
          target: individualAt(2),
        });
      case 'DataPropertyAssertion':
      case 'NegativeDataPropertyAssertion': {
        expectCount(3, local);
        const literalArg = args[2]!;
        this.requireElement(literalArg.element, literalArg.scope, 'Literal');
        return finish({
          kind:
            local === 'DataPropertyAssertion'
              ? 'dataPropertyAssertion'
              : 'negativeDataPropertyAssertion',
          property: this.dataPropertyArg(args[0]!.element, args[0]!.scope, args[0]!.base),
          source: individualAt(1),
          literal: this.parseLiteral(literalArg.element, literalArg.base),
        });
      }
      case 'AnnotationAssertion': {
        expectCount(3, local);
        const propertyArg = args[0]!;
        this.requireElement(propertyArg.element, propertyArg.scope, 'AnnotationProperty');
        return finish({
          kind: 'annotationAssertion',
          property: this.entityIri(propertyArg.element, propertyArg.base),
          subject: this.parseAnnotationSubject(args[1]!.element, args[1]!.scope, args[1]!.base),
          value: this.parseAnnotationValue(args[2]!.element, args[2]!.scope, args[2]!.base),
        });
      }
      case 'SubAnnotationPropertyOf':
        expectCount(2, local);
        this.requireElement(args[0]!.element, args[0]!.scope, 'AnnotationProperty');
        this.requireElement(args[1]!.element, args[1]!.scope, 'AnnotationProperty');
        return finish({
          kind: 'subAnnotationPropertyOf',
          sub: this.entityIri(args[0]!.element, args[0]!.base),
          sup: this.entityIri(args[1]!.element, args[1]!.base),
        });
      case 'AnnotationPropertyDomain':
      case 'AnnotationPropertyRange': {
        expectCount(2, local);
        this.requireElement(args[0]!.element, args[0]!.scope, 'AnnotationProperty');
        const valueArg = args[1]!;
        const valueName = this.checkOwl(valueArg.element, valueArg.scope);
        const value =
          valueName === 'IRI'
            ? this.iriElementText(valueArg.element, valueArg.base)
            : this.expandAbbreviated(
                textOnly(valueArg.element).trim(),
                valueArg.base,
                valueArg.element.start,
              );
        return finish(
          local === 'AnnotationPropertyDomain'
            ? {
                kind: 'annotationPropertyDomain',
                property: this.entityIri(args[0]!.element, args[0]!.base),
                domain: value,
              }
            : {
                kind: 'annotationPropertyRange',
                property: this.entityIri(args[0]!.element, args[0]!.base),
                range: value,
              },
        );
      }
      default:
        return this.fail(`<${element.name}> is not an OWL axiom`, element.start);
    }
  }

  parse(): OwlDocument {
    const rootScope = this.extendScope(new Map(), this.root);
    const rootBase = this.baseFor(this.root, this.baseUri);
    if (
      localName(this.root.name) !== 'Ontology' ||
      this.namespaceOf(this.root, rootScope) !== OWL_NS
    ) {
      this.fail('the root element must be <Ontology> in the OWL namespace', this.root.start);
    }
    const ontologyIri = attrValue(this.root, 'ontologyIRI');
    const versionIri = attrValue(this.root, 'versionIRI');
    const children = elementChildren(this.root);
    // Prefix declarations are document-scoped: read all of them before any abbreviated IRI is used.
    for (const child of children) {
      const childScope = this.extendScope(rootScope, child);
      if (this.namespaceOf(child, childScope) !== OWL_NS) continue;
      if (localName(child.name) !== 'Prefix') continue;
      const name = attrValue(child, 'name');
      const iri = attrValue(child, 'IRI');
      if (name === undefined || iri === undefined) {
        this.fail('Prefix needs both a name and an IRI attribute', child.start);
      }
      this.prefixes.set(name, this.resolveIri(iri, this.baseFor(child, rootBase), child.start));
    }
    const imports: string[] = [];
    const annotations: OwlAnnotation[] = [];
    const axioms: OwlAnnotatedAxiom[] = [];
    for (const child of children) {
      const childScope = this.extendScope(rootScope, child);
      const childBase = this.baseFor(child, rootBase);
      const local = this.checkOwl(child, childScope);
      if (local === 'Prefix') continue;
      if (local === 'Import') {
        const text = textOnly(child).trim();
        if (text === '') this.fail('<Import> is empty', child.start);
        imports.push(this.resolveIri(text, childBase, child.start));
        continue;
      }
      if (local === 'Annotation') {
        annotations.push(this.parseAnnotation(child, childScope, childBase));
        continue;
      }
      axioms.push(this.parseAxiom(child, childScope, childBase));
    }
    return {
      ...(ontologyIri === undefined || ontologyIri === ''
        ? {}
        : { ontologyIri: this.resolveIri(ontologyIri, rootBase, this.root.start) }),
      ...(versionIri === undefined || versionIri === ''
        ? {}
        : { versionIri: this.resolveIri(versionIri, rootBase, this.root.start) }),
      imports,
      annotations,
      axioms,
      headerSpan: { start: this.root.start, end: this.root.openEnd },
    };
  }
}

/** Parse one OWL 2 XML serialization document from its positioned root element. */
export function parseOwlXml(root: XmlElement, baseUri: string | undefined): OwlDocument {
  return new OwlXmlReader(root, baseUri).parse();
}
