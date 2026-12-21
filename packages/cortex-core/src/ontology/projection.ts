/**
 * A declarative ontology, and the three projections that make it usable.
 *
 * ## The direction of the arrow
 *
 * A model becomes RDF; RDF never becomes the model. `compileOntology` is the only constructor, and
 * every projection is a function of it. This is what keeps "the ontology" from becoming a second
 * source of truth: the document is the value, and OWL, SHACL and JSON-LD are three renderings of
 * it that can be regenerated at any moment. There is no import path that reads a graph back into
 * the model, because that would make the graph load-bearing and reintroduce the store this layer
 * exists to avoid.
 *
 * ## Why the three projections are not one
 *
 * They answer different questions and are consumed by different readers:
 *
 * - **OWL** states what is true (a class is a class, a property has a domain and a range) for a
 *   reasoner or another ontology tool.
 * - **SHACL** states what must hold of an instance (at least one value, a datatype, a class) for a
 *   validator. It is a *closed* statement about data, which OWL deliberately is not.
 * - **JSON-LD** states what a JavaScript consumer can read without an RDF library, which matters
 *   because this package is browser-safe and a consumer that only renders a class list should not
 *   pay for a graph model.
 *
 * Emitting only OWL would leave the write gate with nothing to check; emitting only SHACL would
 * lose subsumption; emitting only JSON-LD would make the product's own model unexportable to the
 * standards tools a customer already has.
 *
 * ## Determinism
 *
 * Input order is discarded at the door: classes and properties are sorted by IRI in `compileOntology`
 * and every emitter walks that order. Blank nodes are content-addressed (`blankFrom`) rather than
 * counter-numbered, so two compilations of the same document are byte-identical, which is the
 * property the round-trip test asserts and the property a fingerprint needs in order to mean
 * anything.
 */

import {
  OWL,
  RDF,
  RDFS,
  SH,
  XSD,
  blankFrom,
  canonicalQuads,
  codePointCompare,
  fingerprintQuads,
  iri,
  literal,
  type Quad,
} from './terms.js';
import type { Constraint, Shape, ShapesGraph } from './shapes.js';
import { predicatePath } from './paths.js';

/** A class in the model. `subClassOf` is by IRI and may name a class outside the document. */
export type OntologyClass = {
  readonly id: string;
  readonly label?: string;
  readonly subClassOf?: readonly string[];
  /**
   * A short definition or comment the converter read from the source ontology. It is display
   * evidence for matchers, not an axiom: the projection emits no quad for it, so two documents
   * that differ only in `note` compile to the same graph and keep the same fingerprint.
   */
  readonly note?: string;
};

/** A property. `datatype` is an XSD IRI for `datatype` properties; `range` is a class IRI. */
export type OntologyProperty = {
  readonly id: string;
  readonly kind: 'datatype' | 'object';
  /** Human-readable label, when the source ontology declares one. */
  readonly label?: string;
  readonly domain: string;
  readonly range: string;
  /** At least one value required on every instance of `domain`. Projected to `sh:minCount 1`. */
  readonly required?: boolean;
  /** Maximum values. Projected to `sh:maxCount`. */
  readonly maxCount?: number;
};

/**
 * The XSD datatypes a `datatype` property's `range` may name.
 *
 * One closed set, declared here and read by the kernel's DL recheck, so the document's statement of
 * a data range and the compiler gate cannot drift apart. Every member is an absolute XSD 1.1
 * datatype IRI the layer can print, validate or reason over.
 */
export const XSD_RANGES: ReadonlySet<string> = new Set(
  [
    'string',
    'boolean',
    'decimal',
    'integer',
    'nonNegativeInteger',
    'nonPositiveInteger',
    'positiveInteger',
    'negativeInteger',
    'byte',
    'short',
    'int',
    'long',
    'unsignedByte',
    'unsignedShort',
    'unsignedInt',
    'unsignedLong',
    'double',
    'float',
    'dateTime',
    'dateTimeStamp',
    'date',
    'time',
    'gYear',
    'gYearMonth',
    'gMonth',
    'gMonthDay',
    'gDay',
    'duration',
    'yearMonthDuration',
    'dayTimeDuration',
    'anyURI',
    'language',
    'normalizedString',
    'token',
    'Name',
    'NCName',
    'NMTOKEN',
    'hexBinary',
    'base64Binary',
    'QName',
    'NOTATION',
  ].map((local) => `${XSD}${local}`),
);

export type OntologyDocument = {
  readonly id: string;
  readonly classes: readonly OntologyClass[];
  readonly properties: readonly OntologyProperty[];
};

export type CompiledOntology = {
  readonly document: OntologyDocument;
  readonly shapes: ShapesGraph;
  readonly fingerprint: string;
};

function sortDocument(document: OntologyDocument): OntologyDocument {
  const classes = [...document.classes]
    .map((entry) => ({
      ...entry,
      ...(entry.subClassOf === undefined
        ? {}
        : { subClassOf: [...entry.subClassOf].sort(codePointCompare) }),
    }))
    .sort((a, b) => codePointCompare(a.id, b.id));
  const properties = [...document.properties].sort((a, b) => codePointCompare(a.id, b.id));
  return { id: document.id, classes, properties };
}

/**
 * Compiles the document into shapes and a fingerprint.
 *
 * The shape for a class carries one property constraint per property whose `domain` is that class.
 * A property whose domain names a class outside the document contributes nothing: a shape with no
 * target is a check that never runs, and silently emitting one would inflate the component count
 * without checking anything.
 */
export function compileOntology(document: OntologyDocument): CompiledOntology {
  const ordered = sortDocument(document);
  const shapes: Shape[] = ordered.classes.map((entry) => {
    const properties: Shape[] = ordered.properties
      .filter((property) => property.domain === entry.id)
      .map((property) => {
        const constraints: Constraint[] = [];
        if (property.required === true) {
          constraints.push({ component: 'sh:MinCountConstraintComponent', minCount: 1 });
        }
        if (property.maxCount !== undefined) {
          constraints.push({
            component: 'sh:MaxCountConstraintComponent',
            maxCount: property.maxCount,
          });
        }
        if (property.kind === 'datatype') {
          constraints.push({
            component: 'sh:DatatypeConstraintComponent',
            datatypes: [property.range],
          });
          constraints.push({ component: 'sh:NodeKindConstraintComponent', nodeKinds: ['literal'] });
        } else {
          constraints.push({
            component: 'sh:ClassConstraintComponent',
            classIris: [property.range],
          });
          constraints.push({ component: 'sh:NodeKindConstraintComponent', nodeKinds: ['iri'] });
        }
        return {
          id: `${entry.id}#${property.id}#shape`,
          path: predicatePath(property.id),
          targets: [],
          constraints,
          conditions: [],
          properties: [],
        };
      });
    return {
      id: `${entry.id}#shape`,
      targets: [{ kind: 'class', classIri: entry.id }],
      constraints: [],
      conditions: [],
      properties,
    };
  });
  const compiled = { document: ordered, shapes: { shapes, ignored: [] } };
  return {
    ...compiled,
    fingerprint: fingerprintQuads([...exportOWL(ordered), ...exportSHACL(ordered)]),
  };
}

/** OWL projection: the model's TBox as quads, in canonical order. */
export function exportOWL(document: OntologyDocument): readonly Quad[] {
  const ordered = sortDocument(document);
  const quads: Quad[] = [];
  for (const entry of ordered.classes) {
    const subject = iri(entry.id);
    quads.push({ s: subject, p: iri(`${RDF}type`), o: iri(`${OWL}Class`) });
    if (entry.label !== undefined) {
      quads.push({ s: subject, p: iri(`${RDFS}label`), o: literal(entry.label) });
    }
    for (const parent of entry.subClassOf ?? []) {
      quads.push({ s: subject, p: iri(`${RDFS}subClassOf`), o: iri(parent) });
    }
  }
  for (const property of ordered.properties) {
    const subject = iri(property.id);
    quads.push({
      s: subject,
      p: iri(`${RDF}type`),
      o: iri(property.kind === 'datatype' ? `${OWL}DatatypeProperty` : `${OWL}ObjectProperty`),
    });
    if (property.label !== undefined) {
      quads.push({ s: subject, p: iri(`${RDFS}label`), o: literal(property.label) });
    }
    quads.push({ s: subject, p: iri(`${RDFS}domain`), o: iri(property.domain) });
    quads.push({ s: subject, p: iri(`${RDFS}range`), o: iri(property.range) });
  }
  return canonicalQuads(quads);
}

/**
 * SHACL projection: one node shape per class, one property shape per property of that class.
 *
 * `sh:minCount 0` is never emitted. A zero minimum is the absence of a constraint, and emitting it
 * would make every instance produce a result object in an engine that treats it as present — the
 * "checks that cannot fail" failure mode, one layer up from a benchmark over zero questions.
 */
export function exportSHACL(document: OntologyDocument): readonly Quad[] {
  const ordered = sortDocument(document);
  const quads: Quad[] = [];
  for (const entry of ordered.classes) {
    const shape = iri(`${SH}NodeShape/${entry.id}`);
    quads.push({ s: shape, p: iri(`${RDF}type`), o: iri(`${SH}NodeShape`) });
    quads.push({ s: shape, p: iri(`${SH}targetClass`), o: iri(entry.id) });
    for (const property of ordered.properties) {
      if (property.domain !== entry.id) continue;
      const node = blankFrom('property', entry.id, property.id);
      quads.push({ s: shape, p: iri(`${SH}property`), o: node });
      quads.push({ s: node, p: iri(`${SH}path`), o: iri(property.id) });
      if (property.required === true) {
        quads.push({
          s: node,
          p: iri(`${SH}minCount`),
          o: literal('1', `${XSD}integer`),
        });
      }
      if (property.maxCount !== undefined) {
        quads.push({
          s: node,
          p: iri(`${SH}maxCount`),
          o: literal(String(property.maxCount), `${XSD}integer`),
        });
      }
      if (property.kind === 'datatype') {
        quads.push({ s: node, p: iri(`${SH}datatype`), o: iri(property.range) });
      } else {
        quads.push({ s: node, p: iri(`${SH}class`), o: iri(property.range) });
      }
    }
  }
  return canonicalQuads(quads);
}

/** A JSON-LD rendering a consumer can read without an RDF library. */
export type JsonLdClass = {
  readonly '@id': string;
  readonly '@type': 'owl:Class';
  readonly label?: string;
  readonly subClassOf?: readonly string[];
  readonly properties: readonly {
    readonly '@id': string;
    readonly '@type': 'owl:DatatypeProperty' | 'owl:ObjectProperty';
    readonly label?: string;
    readonly domain: string;
    readonly range: string;
  }[];
};

export function toJSONLD(document: OntologyDocument): readonly JsonLdClass[] {
  const ordered = sortDocument(document);
  return ordered.classes.map((entry) => {
    const properties = ordered.properties
      .filter((property) => property.domain === entry.id)
      .map((property) => ({
        '@id': property.id,
        '@type': (property.kind === 'datatype' ? 'owl:DatatypeProperty' : 'owl:ObjectProperty') as
          'owl:DatatypeProperty' | 'owl:ObjectProperty',
        ...(property.label === undefined ? {} : { label: property.label }),
        domain: property.domain,
        range: property.range,
      }));
    return {
      '@id': entry.id,
      '@type': 'owl:Class' as const,
      ...(entry.label === undefined ? {} : { label: entry.label }),
      ...(entry.subClassOf === undefined ? {} : { subClassOf: [...entry.subClassOf] }),
      properties,
    };
  });
}

/**
 * Whether two compilations of the same document agree on every projection.
 *
 * Stated as a function rather than left to a test helper, because the round-trip property is part of
 * the product's contract: a caller that caches a projection needs to know that regenerating it
 * cannot change it.
 */
export function projectionsAgree(document: OntologyDocument): boolean {
  const first = compileOntology(document);
  const reversed: OntologyDocument = {
    id: document.id,
    classes: [...document.classes].reverse(),
    properties: [...document.properties].reverse(),
  };
  const second = compileOntology(reversed);
  return (
    first.fingerprint === second.fingerprint &&
    fingerprintQuads(exportSHACL(reversed)) === fingerprintQuads(exportSHACL(document)) &&
    fingerprintQuads(exportOWL(reversed)) === fingerprintQuads(exportOWL(document))
  );
}
