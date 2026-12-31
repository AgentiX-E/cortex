/**
 * Import an ontology from an RDF or OWL upload into the document shape {@link reasonOntology}
 * reasons over.
 *
 * ## Why the upload is decoded by the registry first
 *
 * `cortex-io` already turns every ontology syntax it reads (Turtle, TriG, N-Triples, N-Quads,
 * RDF/XML, JSON-LD, RDFa, OWL Functional, OWL/XML) into the same triple-shaped chunk: a `symbol`
 * chunk whose labels name a resolved subject, predicate and object. Reading the ontology from those
 * labels rather than parsing the syntaxes again means the portal inherits the registry's decoders,
 * their refusals and their format ids, and a syntax the registry learns later becomes importable
 * without touching this file.
 *
 * ## What the mapping takes and what it reports
 *
 * The document holds `classes` (`{id, subClassOf, equivalentClass, disjointWith}`) and `properties`
 * (`{id, kind, domain, range, subPropertyOf}`) — the subset `reasonOntology` computes over. The
 * mapping reads seven axiom shapes: `rdf:type owl:Class` / `rdf:type rdfs:Class` declares a class,
 * a named `rdfs:subClassOf` states a parent (and declares its subject, since RDFS gives a subclass
 * axiom a class subject), a named `owl:equivalentClass` states a symmetric equivalence (both
 * directions are written, because OWL's axiom is symmetric while the document lists one class per
 * entry), a named `owl:disjointWith` states a symmetric disjointness, `rdf:type
 * owl:ObjectProperty` / `rdf:type owl:DatatypeProperty` declares a property, a named
 * `rdfs:subPropertyOf` states a property parent, and a named `rdfs:domain` / `rdfs:range` states a
 * property's ends. An `rdf:type owl:Ontology` subject names the document; without one the document
 * is named after the file stem. Every other triple — labels, comments, blank-node restrictions,
 * class expressions, `owl:AllDisjointClasses` lists — is counted in `ignored`, never silently
 * dropped. A property that does not end with exactly one domain and one range cannot be written as
 * a `ReasoningProperty`, so it is left out of the document and counted in `droppedProperties`; the
 * page prints both counts so an incomplete model is never presented as a complete one.
 *
 * ## What is refused by name
 *
 * A source the registry refuses keeps its refusals; a source whose decode carried per-unit refusals
 * is refused with them rather than mapped from a partial graph; a decoded upload with no
 * triple-shaped chunk is `no-triples`; a graph that declares no class is `no-classes`. The reading
 * is deterministic: class, parent and property lists are sorted by code point, so two uploads that
 * state the same axioms in different orders produce the same document.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

import { readChunks } from './chunks.js';
import type { ChunkRow } from './chunks.js';
import type { UploadRefusal } from './upload.js';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS_SUBCLASS = 'http://www.w3.org/2000/01/rdf-schema#subClassOf';
const RDFS_DOMAIN = 'http://www.w3.org/2000/01/rdf-schema#domain';
const RDFS_RANGE = 'http://www.w3.org/2000/01/rdf-schema#range';
const RDFS_CLASS = 'http://www.w3.org/2000/01/rdf-schema#Class';
const RDFS_SUBPROPERTY = 'http://www.w3.org/2000/01/rdf-schema#subPropertyOf';
const OWL_NAMESPACE = 'http://www.w3.org/2002/07/owl#';
const OWL_CLASS = `${OWL_NAMESPACE}Class`;
const OWL_ONTOLOGY = `${OWL_NAMESPACE}Ontology`;
const OWL_OBJECT_PROPERTY = `${OWL_NAMESPACE}ObjectProperty`;
const OWL_DATATYPE_PROPERTY = `${OWL_NAMESPACE}DatatypeProperty`;
const OWL_EQUIVALENT_CLASS = `${OWL_NAMESPACE}equivalentClass`;
const OWL_DISJOINT_WITH = `${OWL_NAMESPACE}disjointWith`;

/** One triple as the decoded chunk labels carry it. */
type Triple = {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly objectKind: string;
};

/** One class in the imported document, with its stated parents sorted by code point. */
type ImportedClass = {
  readonly id: string;
  readonly subClassOf?: readonly string[];
  readonly equivalentClass?: readonly string[];
  readonly disjointWith?: readonly string[];
};

/** One property in the imported document, with the single domain and range the reasoner reads. */
type ImportedProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
  readonly subPropertyOf?: readonly string[];
};

/** The document the reasoner reasons over, as the import produces it. */
type ImportedOntology = {
  readonly id: string;
  readonly classes: readonly ImportedClass[];
  readonly properties: readonly ImportedProperty[];
};

/** What the page prints about an import: the format it decoded as and what the mapping saw. */
export type OntologySourceSummary = {
  readonly formatId: string;
  readonly triples: number;
  readonly ignored: number;
  readonly droppedProperties: number;
};

/** One imported upload: the document and its summary, or the refusals that stopped the mapping. */
type OntologyImport =
  | ({
      readonly ok: true;
      readonly document: ImportedOntology;
    } & OntologySourceSummary)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

function labelOf(row: ChunkRow, key: string): string | undefined {
  for (const field of row.labels) {
    if (field.key === key) return field.value;
  }
  return undefined;
}

/** The triple a chunk carries, or `null` when its labels do not name subject, predicate and object. */
function tripleOf(row: ChunkRow): Triple | null {
  const subject = labelOf(row, 'subject');
  const predicate = labelOf(row, 'predicate');
  const object = labelOf(row, 'object');
  const objectKind = labelOf(row, 'objectKind') ?? '';
  if (subject === undefined || predicate === undefined || object === undefined) return null;
  return { subject, predicate, object, objectKind };
}

/** Whether a term names a resource: non-blank and not a blank-node label. */
function isNamed(term: string): boolean {
  return term !== '' && !term.startsWith('_:');
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  const values = map.get(key);
  if (values === undefined) map.set(key, new Set([value]));
  else values.add(value);
}

function ontologyIdOf(ontologyIri: string | undefined, fileName: string): string {
  if (ontologyIri !== undefined) return ontologyIri;
  const base = fileName.split(/[\\/]/).pop() as string;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * Read one ontology upload through the built-in decoders and map its triples onto the reasoning
 * document. A source the registry refuses, a decode with per-unit refusals, a graph with no triple
 * and a graph that declares no class are each a refused reading with the reason named.
 */
export async function readOntologySource(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<OntologyImport> {
  const chunks = await readChunks(fileName, bytes, tenant);
  if (!chunks.ok) return { ok: false, fileName, refusals: chunks.refusals };
  if (chunks.refusals.length > 0) {
    return { ok: false, fileName, refusals: chunks.refusals };
  }
  const triples: Triple[] = [];
  for (const row of chunks.chunks) {
    const triple = tripleOf(row);
    if (triple !== null) triples.push(triple);
  }
  if (triples.length === 0) {
    return {
      ok: false,
      fileName,
      refusals: [
        {
          reason: 'no-triples',
          detail: `the upload decoded as ${chunks.formatId} but none of its chunks carries a subject, predicate and object label`,
        },
      ],
    };
  }
  let ontologyIri: string | undefined;
  const classIds = new Set<string>();
  const parents = new Map<string, Set<string>>();
  const equivalents = new Map<string, Set<string>>();
  const disjoints = new Map<string, Set<string>>();
  const superProperties = new Map<string, Set<string>>();
  const propertyKinds = new Map<string, 'object' | 'datatype'>();
  const domains = new Map<string, Set<string>>();
  const ranges = new Map<string, Set<string>>();
  let ignored = 0;
  for (const triple of triples) {
    let supported = false;
    if (triple.predicate === RDF_TYPE && triple.objectKind === 'iri') {
      if (
        isNamed(triple.subject) &&
        (triple.object === OWL_CLASS || triple.object === RDFS_CLASS)
      ) {
        classIds.add(triple.subject);
        supported = true;
      } else if (isNamed(triple.subject) && triple.object === OWL_ONTOLOGY) {
        if (ontologyIri === undefined) ontologyIri = triple.subject;
        supported = true;
      } else if (
        isNamed(triple.subject) &&
        (triple.object === OWL_OBJECT_PROPERTY || triple.object === OWL_DATATYPE_PROPERTY)
      ) {
        const kind = triple.object === OWL_OBJECT_PROPERTY ? 'object' : 'datatype';
        const existing = propertyKinds.get(triple.subject);
        if (existing === undefined) {
          propertyKinds.set(triple.subject, kind);
          supported = true;
        } else if (existing === kind) {
          supported = true;
        }
      }
    } else if (
      triple.predicate === RDFS_SUBCLASS &&
      triple.objectKind === 'iri' &&
      isNamed(triple.subject) &&
      isNamed(triple.object)
    ) {
      classIds.add(triple.subject);
      addTo(parents, triple.subject, triple.object);
      supported = true;
    } else if (
      triple.predicate === OWL_EQUIVALENT_CLASS &&
      triple.objectKind === 'iri' &&
      isNamed(triple.subject) &&
      isNamed(triple.object)
    ) {
      classIds.add(triple.subject);
      addTo(equivalents, triple.subject, triple.object);
      addTo(equivalents, triple.object, triple.subject);
      supported = true;
    } else if (
      triple.predicate === OWL_DISJOINT_WITH &&
      triple.objectKind === 'iri' &&
      isNamed(triple.subject) &&
      isNamed(triple.object)
    ) {
      classIds.add(triple.subject);
      addTo(disjoints, triple.subject, triple.object);
      addTo(disjoints, triple.object, triple.subject);
      supported = true;
    } else if (
      triple.predicate === RDFS_SUBPROPERTY &&
      triple.objectKind === 'iri' &&
      isNamed(triple.subject) &&
      isNamed(triple.object)
    ) {
      addTo(superProperties, triple.subject, triple.object);
      supported = true;
    } else if (
      (triple.predicate === RDFS_DOMAIN || triple.predicate === RDFS_RANGE) &&
      triple.objectKind === 'iri' &&
      isNamed(triple.subject) &&
      isNamed(triple.object)
    ) {
      addTo(triple.predicate === RDFS_DOMAIN ? domains : ranges, triple.subject, triple.object);
      supported = true;
    }
    if (!supported) ignored += 1;
  }
  if (classIds.size === 0) {
    return {
      ok: false,
      fileName,
      refusals: [
        {
          reason: 'no-classes',
          detail:
            'the graph declares no class with rdf:type owl:Class, rdf:type rdfs:Class or rdfs:subClassOf',
        },
      ],
    };
  }
  const classes: ImportedClass[] = [...classIds].sort(codePointCompare).map((id) => {
    const stated = parents.get(id);
    const equivalent = equivalents.get(id);
    const disjoint = disjoints.get(id);
    return {
      id,
      ...(stated === undefined ? {} : { subClassOf: [...stated].sort(codePointCompare) }),
      ...(equivalent === undefined
        ? {}
        : { equivalentClass: [...equivalent].sort(codePointCompare) }),
      ...(disjoint === undefined ? {} : { disjointWith: [...disjoint].sort(codePointCompare) }),
    };
  });
  const properties: ImportedProperty[] = [];
  let droppedProperties = 0;
  for (const id of [...propertyKinds.keys()].sort(codePointCompare)) {
    const kind = propertyKinds.get(id) as 'object' | 'datatype';
    const declaredDomains = domains.get(id);
    const declaredRanges = ranges.get(id);
    if (
      declaredDomains === undefined ||
      declaredDomains.size !== 1 ||
      declaredRanges === undefined ||
      declaredRanges.size !== 1
    ) {
      droppedProperties += 1;
      continue;
    }
    const supers = superProperties.get(id);
    properties.push({
      id,
      kind,
      domain: declaredDomains.values().next().value as string,
      range: declaredRanges.values().next().value as string,
      ...(supers === undefined ? {} : { subPropertyOf: [...supers].sort(codePointCompare) }),
    });
  }
  return {
    ok: true,
    formatId: chunks.formatId,
    triples: triples.length,
    ignored,
    droppedProperties,
    document: {
      id: ontologyIdOf(ontologyIri, fileName),
      classes,
      properties,
    },
  };
}
