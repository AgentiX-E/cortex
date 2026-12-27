/**
 * OWL 2 Functional-Style Syntax reader: text to the structural model.
 *
 * ## What the reader accepts
 *
 * The grammar of the OWL 2 Structural Specification §2: `Prefix` declarations with abbreviated
 * IRIs, `Ontology( [iri [versionIri]] Import(...)* Annotation(...)* axiom* )`, every axiom and
 * every class expression, data range and object property expression, axiom annotations and
 * nested annotation annotations. The four predefined prefixes (`owl`, `rdf`, `rdfs`, `xsd`) are
 * in scope until a `Prefix` declaration replaces them, as the W3C `FS2RDF-no-builtin-prefixes`
 * case requires.
 *
 * Two practical extensions cover the files OWL tooling writes: `#` starts a line comment outside
 * literals and IRIs (the OWL API emits section comments in generated documents), and relative
 * IRIs or prefix IRIs are resolved against the document IRI when one is known.
 *
 * ## What is refused
 *
 * Anything the grammar does not produce is a named `OwlSyntaxError`: unbalanced parentheses, an
 * unknown or misplaced keyword, an undeclared prefix, a relative IRI with no base, a malformed
 * literal or language tag, a non-integer cardinality, a relative `Prefix` IRI, trailing content
 * after the ontology, and every arity the specification fixes (at least two class expressions in
 * `EquivalentClasses`, at least one data property in `DataSomeValuesFrom`, and so on).
 */

import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';
import { OWL_NS, RDF_NS, RDFS_NS, XSD_NS } from './rdf.js';
import { OwlSyntaxError } from './types.js';
import type {
  OwlAnnotatedAxiom,
  OwlAnnotation,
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

const BUILT_IN_PREFIXES: readonly (readonly [string, string])[] = [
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

/** Characteristic keywords mapped to the characteristic they assert. */
const CHARACTERISTIC_KEYWORDS: Readonly<Record<string, OwlCharacteristic>> = {
  FunctionalObjectProperty: 'Functional',
  InverseFunctionalObjectProperty: 'InverseFunctional',
  ReflexiveObjectProperty: 'Reflexive',
  IrreflexiveObjectProperty: 'Irreflexive',
  SymmetricObjectProperty: 'Symmetric',
  AsymmetricObjectProperty: 'Asymmetric',
  TransitiveObjectProperty: 'Transitive',
};

/** Data range keywords: a bare IRI is the only other data range form, so these are unambiguous. */
const DATA_RANGE_KEYWORDS = new Set([
  'DataIntersectionOf',
  'DataUnionOf',
  'DataComplementOf',
  'DataOneOf',
  'DatatypeRestriction',
]);

function isNameChar(ch: string): boolean {
  return (
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= 'a' && ch <= 'z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '_' ||
    ch === '-' ||
    ch === '.'
  );
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

class FunctionalParser {
  private position = 0;
  private readonly prefixes = new Map<string, string>(BUILT_IN_PREFIXES);

  constructor(
    private readonly text: string,
    private readonly base: string | undefined,
  ) {}

  private fail(message: string, offset = this.position): never {
    throw new OwlSyntaxError(message, offset);
  }

  private charAt(index = this.position): string {
    return this.text.charAt(index);
  }

  /** Skip whitespace and `#` line comments up to the next significant character. */
  private skipSpace(): void {
    const length = this.text.length;
    for (;;) {
      while (this.position < length) {
        const ch = this.charAt();
        if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
          this.position += 1;
        } else {
          break;
        }
      }
      if (this.charAt() !== '#') return;
      const newline = this.text.indexOf('\n', this.position);
      this.position = newline === -1 ? length : newline + 1;
    }
  }

  /** The identifier at the cursor when it starts with an upper-case letter, else undefined. */
  private peekKeyword(): string | undefined {
    this.skipSpace();
    const start = this.position;
    const first = this.charAt(start);
    if (first < 'A' || first > 'Z') return undefined;
    let index = start + 1;
    while (index < this.text.length && isNameChar(this.charAt(index))) index += 1;
    // A colon makes the token a prefixed name (`Ex:thing`), not a keyword.
    if (this.charAt(index) === ':') return undefined;
    return this.text.slice(start, index);
  }

  private expectKeyword(word: string): void {
    if (this.peekKeyword() !== word) this.fail(`expected "${word}"`);
    this.position += word.length;
  }

  private expectChar(ch: string): void {
    this.skipSpace();
    if (this.charAt() !== ch) {
      const found = this.position < this.text.length ? `"${this.charAt()}"` : 'end of input';
      this.fail(`expected "${ch}" but found ${found}`);
    }
    this.position += 1;
  }

  private resolveIri(value: string, at: number): string {
    if (isAbsoluteIri(value)) return value;
    if (this.base === undefined) this.fail(`relative IRI "${value}" has no base IRI`, at);
    return resolveIriReference(this.base, value);
  }

  /** Read an IRI: either `<absolute or relative IRI>` or a prefixed name. */
  private readIri(): string {
    this.skipSpace();
    const start = this.position;
    if (this.charAt(start) === '<') {
      const close = this.text.indexOf('>', start + 1);
      if (close === -1) this.fail('unterminated IRI', start);
      const value = this.text.slice(start + 1, close);
      if (value === '') this.fail('empty IRI', start);
      if (/[\s<"]/.test(value)) this.fail(`invalid IRI "<${value}>"`, start);
      this.position = close + 1;
      return this.resolveIri(value, start);
    }
    return this.readPrefixedName();
  }

  private readPrefixedName(): string {
    const start = this.position;
    let index = start;
    while (index < this.text.length && isNameChar(this.charAt(index))) index += 1;
    if (this.charAt(index) !== ':') this.fail('expected an IRI or a prefixed name', start);
    const prefix = this.text.slice(start, index);
    index += 1;
    const localStart = index;
    while (index < this.text.length && isNameChar(this.charAt(index))) index += 1;
    const local = this.text.slice(localStart, index);
    const namespace = this.prefixes.get(prefix);
    if (namespace === undefined) this.fail(`undeclared prefix "${prefix}"`, start);
    this.position = index;
    return this.resolveIri(namespace + local, start);
  }

  private readAnonymousId(): string {
    const start = this.position;
    let index = start + 2;
    while (index < this.text.length && isNameChar(this.charAt(index))) index += 1;
    const label = this.text.slice(start + 2, index);
    if (label === '') this.fail('anonymous individual needs a label', start);
    this.position = index;
    return label;
  }

  private parsePrefixDeclaration(): void {
    this.expectKeyword('Prefix');
    this.expectChar('(');
    this.skipSpace();
    const nameStart = this.position;
    let index = nameStart;
    while (index < this.text.length && isNameChar(this.charAt(index))) index += 1;
    if (this.charAt(index) !== ':') this.fail('expected a prefix name followed by ":"', nameStart);
    const name = this.text.slice(nameStart, index);
    this.position = index + 1;
    this.expectChar('=');
    this.skipSpace();
    if (this.charAt() !== '<') this.fail('a Prefix IRI must be written in <...>');
    const iri = this.readIri();
    this.expectChar(')');
    this.prefixes.set(name, iri);
  }

  private parseLiteral(): OwlLiteral {
    this.skipSpace();
    const start = this.position;
    if (this.charAt() !== '"') this.fail('expected a quoted literal', start);
    this.position += 1;
    let lexical = '';
    for (;;) {
      if (this.position >= this.text.length) this.fail('unterminated literal', start);
      const ch = this.charAt();
      if (ch === '"') {
        this.position += 1;
        break;
      }
      if (ch === '\\') {
        const escaped = this.charAt(this.position + 1);
        if (escaped === '\\' || escaped === '"') lexical += escaped;
        else if (escaped === 'n') lexical += '\n';
        else if (escaped === 'r') lexical += '\r';
        else if (escaped === 't') lexical += '\t';
        else this.fail(`invalid escape "\\${escaped}"`, this.position);
        this.position += 2;
      } else {
        lexical += ch;
        this.position += 1;
      }
    }
    if (this.text.startsWith('^^', this.position)) {
      this.position += 2;
      const datatype = this.readIri();
      return { lexical, datatype };
    }
    if (this.charAt() === '@') {
      this.position += 1;
      const tagStart = this.position;
      let index = tagStart;
      while (index < this.text.length) {
        const ch = this.charAt(index);
        if ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || isDigit(ch) || ch === '-') {
          index += 1;
        } else {
          break;
        }
      }
      const tag = this.text.slice(tagStart, index);
      if (!/^[A-Za-z]+(-[A-Za-z0-9]+)*$/.test(tag)) {
        this.fail(`invalid language tag "${tag}"`, tagStart);
      }
      this.position = index;
      return { lexical, language: tag };
    }
    return { lexical };
  }

  private parseNonNegativeInteger(): number {
    this.skipSpace();
    const start = this.position;
    let index = start;
    while (index < this.text.length && isDigit(this.charAt(index))) index += 1;
    if (index === start) this.fail('expected a non-negative integer', start);
    const digits = this.text.slice(start, index);
    this.position = index;
    return Number(digits);
  }

  private parseAnnotationValue(): OwlAnnotationValue {
    this.skipSpace();
    const ch = this.charAt();
    if (ch === '"') return { kind: 'literal', literal: this.parseLiteral() };
    if (this.text.startsWith('_:', this.position)) {
      return { kind: 'anonymous', id: this.readAnonymousId() };
    }
    return { kind: 'iri', value: this.readIri() };
  }

  private parseAnnotation(): OwlAnnotation {
    this.expectKeyword('Annotation');
    this.expectChar('(');
    const annotations: OwlAnnotation[] = [];
    while (this.peekKeyword() === 'Annotation') annotations.push(this.parseAnnotation());
    const property = this.readIri();
    const value = this.parseAnnotationValue();
    this.expectChar(')');
    return { property, value, annotations };
  }

  private parseAnnotations(): OwlAnnotation[] {
    const annotations: OwlAnnotation[] = [];
    while (this.peekKeyword() === 'Annotation') annotations.push(this.parseAnnotation());
    return annotations;
  }

  private parseIndividual(): OwlIndividual {
    this.skipSpace();
    if (this.text.startsWith('_:', this.position)) {
      return { kind: 'anonymous', id: this.readAnonymousId() };
    }
    return { kind: 'named', iri: this.readIri() };
  }

  private parseObjectProperty(): OwlObjectProperty {
    if (this.peekKeyword() === 'ObjectInverseOf') {
      this.expectKeyword('ObjectInverseOf');
      this.expectChar('(');
      const property = this.parseObjectProperty();
      this.expectChar(')');
      return { kind: 'inverse', property };
    }
    return { kind: 'property', iri: this.readIri() };
  }

  /** Arguments of a construct up to its closing parenthesis, with a minimum arity check. */
  private parseMany<T>(min: number, label: string, parse: () => T): T[] {
    const items: T[] = [];
    for (;;) {
      this.skipSpace();
      if (this.charAt() === ')') break;
      if (this.position >= this.text.length) this.fail(`unterminated ${label}`);
      items.push(parse());
    }
    if (items.length < min) {
      this.fail(`${label} needs at least ${min} argument(s), found ${items.length}`);
    }
    return items;
  }

  private parseDataRange(): OwlDataRange {
    const keyword = this.peekKeyword();
    switch (keyword) {
      case 'DataIntersectionOf':
      case 'DataUnionOf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const items = this.parseMany(2, keyword, () => this.parseDataRange());
        this.expectChar(')');
        return { kind: keyword === 'DataIntersectionOf' ? 'intersection' : 'union', items };
      }
      case 'DataComplementOf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const item = this.parseDataRange();
        this.expectChar(')');
        return { kind: 'complement', item };
      }
      case 'DataOneOf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const literals = this.parseMany(1, keyword, () => this.parseLiteral());
        this.expectChar(')');
        return { kind: 'oneOf', literals };
      }
      case 'DatatypeRestriction': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const datatype = this.readIri();
        const facets: { facet: string; literal: OwlLiteral }[] = [];
        for (;;) {
          this.skipSpace();
          if (this.charAt() === ')') break;
          const facet = this.readIri();
          const literal = this.parseLiteral();
          facets.push({ facet, literal });
        }
        this.expectChar(')');
        if (facets.length === 0) this.fail('DatatypeRestriction needs at least one facet');
        return { kind: 'restriction', datatype, facets };
      }
      default:
        return { kind: 'datatype', iri: this.readIri() };
    }
  }

  private parseClassExpression(): OwlClassExpression {
    const keyword = this.peekKeyword();
    switch (keyword) {
      case 'ObjectIntersectionOf':
      case 'ObjectUnionOf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const items = this.parseMany(2, keyword, () => this.parseClassExpression());
        this.expectChar(')');
        return { kind: keyword === 'ObjectIntersectionOf' ? 'intersection' : 'union', items };
      }
      case 'ObjectComplementOf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const item = this.parseClassExpression();
        this.expectChar(')');
        return { kind: 'complement', item };
      }
      case 'ObjectOneOf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const individuals = this.parseMany(1, keyword, () => this.parseIndividual());
        this.expectChar(')');
        return { kind: 'oneOf', individuals };
      }
      case 'ObjectSomeValuesFrom':
      case 'ObjectAllValuesFrom': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const property = this.parseObjectProperty();
        const filler = this.parseClassExpression();
        this.expectChar(')');
        return {
          kind: keyword === 'ObjectSomeValuesFrom' ? 'someValuesFrom' : 'allValuesFrom',
          property,
          filler,
        };
      }
      case 'ObjectHasValue': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const property = this.parseObjectProperty();
        const individual = this.parseIndividual();
        this.expectChar(')');
        return { kind: 'hasValue', property, individual };
      }
      case 'ObjectHasSelf': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const property = this.parseObjectProperty();
        this.expectChar(')');
        return { kind: 'hasSelf', property };
      }
      case 'ObjectMinCardinality':
      case 'ObjectMaxCardinality':
      case 'ObjectExactCardinality': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const value = this.parseNonNegativeInteger();
        const property = this.parseObjectProperty();
        this.skipSpace();
        const filler = this.charAt() === ')' ? undefined : this.parseClassExpression();
        this.expectChar(')');
        const cardinality =
          keyword === 'ObjectMinCardinality'
            ? 'min'
            : keyword === 'ObjectMaxCardinality'
              ? 'max'
              : 'exact';
        return {
          kind: 'cardinality',
          cardinality,
          value,
          property,
          ...(filler === undefined ? {} : { filler }),
        };
      }
      case 'DataSomeValuesFrom':
      case 'DataAllValuesFrom': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const properties: string[] = [];
        let range: OwlDataRange | undefined;
        for (;;) {
          this.skipSpace();
          if (this.charAt() === ')') break;
          const next = this.peekKeyword();
          if (next !== undefined && DATA_RANGE_KEYWORDS.has(next)) {
            range = this.parseDataRange();
            break;
          }
          const iri = this.readIri();
          this.skipSpace();
          if (this.charAt() === ')') {
            range = { kind: 'datatype', iri };
            break;
          }
          properties.push(iri);
        }
        this.expectChar(')');
        if (range === undefined) this.fail(`${keyword} needs a data range`);
        if (properties.length === 0) this.fail(`${keyword} needs at least one data property`);
        return {
          kind: keyword === 'DataSomeValuesFrom' ? 'dataSomeValuesFrom' : 'dataAllValuesFrom',
          properties,
          range,
        };
      }
      case 'DataHasValue': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const property = this.readIri();
        const literal = this.parseLiteral();
        this.expectChar(')');
        return { kind: 'dataHasValue', property, literal };
      }
      case 'DataMinCardinality':
      case 'DataMaxCardinality':
      case 'DataExactCardinality': {
        this.expectKeyword(keyword);
        this.expectChar('(');
        const value = this.parseNonNegativeInteger();
        const property = this.readIri();
        this.skipSpace();
        const range = this.charAt() === ')' ? undefined : this.parseDataRange();
        this.expectChar(')');
        const cardinality =
          keyword === 'DataMinCardinality'
            ? 'min'
            : keyword === 'DataMaxCardinality'
              ? 'max'
              : 'exact';
        return {
          kind: 'dataCardinality',
          cardinality,
          value,
          property,
          ...(range === undefined ? {} : { range }),
        };
      }
      default:
        return { kind: 'class', iri: this.readIri() };
    }
  }

  private parseAxiomBody(keyword: string): OwlAxiom {
    switch (keyword) {
      case 'Declaration': {
        const entity = this.peekKeyword();
        if (entity === undefined || !ENTITY_KINDS.includes(entity as OwlEntityKind)) {
          this.fail(
            'Declaration needs Class, Datatype, ObjectProperty, DataProperty, AnnotationProperty or NamedIndividual',
          );
        }
        this.expectKeyword(entity);
        this.expectChar('(');
        const iri = this.readIri();
        this.expectChar(')');
        return { kind: 'declaration', entity: entity as OwlEntityKind, iri };
      }
      case 'SubClassOf': {
        const sub = this.parseClassExpression();
        const sup = this.parseClassExpression();
        return { kind: 'subClassOf', sub, sup };
      }
      case 'EquivalentClasses':
      case 'DisjointClasses': {
        const items = this.parseMany(2, keyword, () => this.parseClassExpression());
        return {
          kind: keyword === 'EquivalentClasses' ? 'equivalentClasses' : 'disjointClasses',
          items,
        };
      }
      case 'DisjointUnion': {
        const iri = this.readIri();
        const items = this.parseMany(2, keyword, () => this.parseClassExpression());
        return { kind: 'disjointUnion', iri, items };
      }
      case 'SubObjectPropertyOf': {
        let sub: OwlObjectProperty | { readonly chain: readonly OwlObjectProperty[] };
        if (this.peekKeyword() === 'ObjectPropertyChain') {
          this.expectKeyword('ObjectPropertyChain');
          this.expectChar('(');
          const chain = this.parseMany(2, 'ObjectPropertyChain', () => this.parseObjectProperty());
          this.expectChar(')');
          sub = { chain };
        } else {
          sub = this.parseObjectProperty();
        }
        const sup = this.parseObjectProperty();
        return { kind: 'subObjectPropertyOf', sub, sup };
      }
      case 'EquivalentObjectProperties':
      case 'DisjointObjectProperties': {
        const items = this.parseMany(2, keyword, () => this.parseObjectProperty());
        return {
          kind:
            keyword === 'EquivalentObjectProperties'
              ? 'equivalentObjectProperties'
              : 'disjointObjectProperties',
          items,
        };
      }
      case 'InverseObjectProperties': {
        const left = this.parseObjectProperty();
        const right = this.parseObjectProperty();
        return { kind: 'inverseObjectProperties', left, right };
      }
      case 'ObjectPropertyDomain':
      case 'ObjectPropertyRange': {
        const property = this.parseObjectProperty();
        const expression = this.parseClassExpression();
        return keyword === 'ObjectPropertyDomain'
          ? { kind: 'objectPropertyDomain', property, domain: expression }
          : { kind: 'objectPropertyRange', property, range: expression };
      }
      case 'FunctionalObjectProperty':
      case 'InverseFunctionalObjectProperty':
      case 'ReflexiveObjectProperty':
      case 'IrreflexiveObjectProperty':
      case 'SymmetricObjectProperty':
      case 'AsymmetricObjectProperty':
      case 'TransitiveObjectProperty': {
        const property = this.parseObjectProperty();
        return {
          kind: 'objectPropertyCharacteristic',
          characteristic: CHARACTERISTIC_KEYWORDS[keyword] as OwlCharacteristic,
          property,
        };
      }
      case 'SubDataPropertyOf': {
        const sub = this.readIri();
        const sup = this.readIri();
        return { kind: 'subDataPropertyOf', sub, sup };
      }
      case 'EquivalentDataProperties':
      case 'DisjointDataProperties': {
        const items = this.parseMany(2, keyword, () => this.readIri());
        return {
          kind:
            keyword === 'EquivalentDataProperties'
              ? 'equivalentDataProperties'
              : 'disjointDataProperties',
          items,
        };
      }
      case 'DataPropertyDomain': {
        const property = this.readIri();
        const domain = this.parseClassExpression();
        return { kind: 'dataPropertyDomain', property, domain };
      }
      case 'DataPropertyRange': {
        const property = this.readIri();
        const range = this.parseDataRange();
        return { kind: 'dataPropertyRange', property, range };
      }
      case 'FunctionalDataProperty':
        return { kind: 'functionalDataProperty', property: this.readIri() };
      case 'DatatypeDefinition': {
        const datatype = this.readIri();
        const range = this.parseDataRange();
        return { kind: 'datatypeDefinition', datatype, range };
      }
      case 'HasKey': {
        const cls = this.parseClassExpression();
        this.expectChar('(');
        const objectProperties: OwlObjectProperty[] = [];
        for (;;) {
          this.skipSpace();
          if (this.charAt() === ')') break;
          objectProperties.push(this.parseObjectProperty());
        }
        this.expectChar(')');
        this.expectChar('(');
        const dataProperties: string[] = [];
        for (;;) {
          this.skipSpace();
          if (this.charAt() === ')') break;
          dataProperties.push(this.readIri());
        }
        this.expectChar(')');
        return { kind: 'hasKey', cls, objectProperties, dataProperties };
      }
      case 'SameIndividual':
      case 'DifferentIndividuals': {
        const individuals = this.parseMany(2, keyword, () => this.parseIndividual());
        return {
          kind: keyword === 'SameIndividual' ? 'sameIndividual' : 'differentIndividuals',
          individuals,
        };
      }
      case 'ClassAssertion': {
        const cls = this.parseClassExpression();
        const individual = this.parseIndividual();
        return { kind: 'classAssertion', cls, individual };
      }
      case 'ObjectPropertyAssertion':
      case 'NegativeObjectPropertyAssertion': {
        const property = this.parseObjectProperty();
        const source = this.parseIndividual();
        const target = this.parseIndividual();
        return {
          kind:
            keyword === 'ObjectPropertyAssertion'
              ? 'objectPropertyAssertion'
              : 'negativeObjectPropertyAssertion',
          property,
          source,
          target,
        };
      }
      case 'DataPropertyAssertion':
      case 'NegativeDataPropertyAssertion': {
        const property = this.readIri();
        const source = this.parseIndividual();
        const literal = this.parseLiteral();
        return {
          kind:
            keyword === 'DataPropertyAssertion'
              ? 'dataPropertyAssertion'
              : 'negativeDataPropertyAssertion',
          property,
          source,
          literal,
        };
      }
      case 'AnnotationAssertion': {
        const property = this.readIri();
        this.skipSpace();
        const subject = this.text.startsWith('_:', this.position)
          ? { kind: 'anonymous' as const, id: this.readAnonymousId() }
          : { kind: 'iri' as const, value: this.readIri() };
        const value = this.parseAnnotationValue();
        return { kind: 'annotationAssertion', property, subject, value };
      }
      case 'SubAnnotationPropertyOf': {
        const sub = this.readIri();
        const sup = this.readIri();
        return { kind: 'subAnnotationPropertyOf', sub, sup };
      }
      case 'AnnotationPropertyDomain': {
        const property = this.readIri();
        const domain = this.readIri();
        return { kind: 'annotationPropertyDomain', property, domain };
      }
      case 'AnnotationPropertyRange': {
        const property = this.readIri();
        const range = this.readIri();
        return { kind: 'annotationPropertyRange', property, range };
      }
      default:
        return this.fail(`unknown axiom "${keyword}"`);
    }
  }

  private parseAxiom(): OwlAnnotatedAxiom {
    this.skipSpace();
    const start = this.position;
    const keyword = this.peekKeyword();
    if (keyword === undefined) this.fail('expected an axiom');
    this.expectKeyword(keyword);
    this.expectChar('(');
    const annotations = this.parseAnnotations();
    const axiom = this.parseAxiomBody(keyword);
    this.expectChar(')');
    return { annotations, axiom, span: { start, end: this.position } };
  }

  parseDocument(): OwlDocument {
    while (this.peekKeyword() === 'Prefix') this.parsePrefixDeclaration();
    this.skipSpace();
    const ontologyAt = this.position;
    this.expectKeyword('Ontology');
    this.expectChar('(');
    const headerSpan = { start: ontologyAt, end: this.position };
    let ontologyIri: string | undefined;
    let versionIri: string | undefined;
    if (this.peekIsIri()) {
      ontologyIri = this.readIri();
      if (this.peekIsIri()) versionIri = this.readIri();
    }
    const imports: string[] = [];
    const annotations: OwlAnnotation[] = [];
    const axioms: OwlAnnotatedAxiom[] = [];
    for (;;) {
      this.skipSpace();
      if (this.position >= this.text.length) this.fail('unterminated Ontology(...)');
      if (this.charAt() === ')') {
        this.position += 1;
        break;
      }
      const keyword = this.peekKeyword();
      if (keyword === 'Import') {
        this.expectKeyword('Import');
        this.expectChar('(');
        imports.push(this.readIri());
        this.expectChar(')');
      } else if (keyword === 'Annotation') {
        annotations.push(this.parseAnnotation());
      } else {
        axioms.push(this.parseAxiom());
      }
    }
    this.skipSpace();
    if (this.position < this.text.length) this.fail('unexpected content after the ontology');
    return {
      ...(ontologyIri === undefined ? {} : { ontologyIri }),
      ...(versionIri === undefined ? {} : { versionIri }),
      imports,
      annotations,
      axioms,
      headerSpan,
    };
  }

  /** Whether the next token is an IRI at all (the ontology header allows an abbreviated one). */
  private peekIsIri(): boolean {
    this.skipSpace();
    if (this.charAt() === '<') return true;
    let index = this.position;
    while (index < this.text.length && isNameChar(this.charAt(index))) index += 1;
    return this.charAt(index) === ':';
  }
}

/** Parse one OWL 2 Functional-Style document into the structural model. */
export function parseFunctional(text: string, base: string | undefined): OwlDocument {
  return new FunctionalParser(text, base).parseDocument();
}
