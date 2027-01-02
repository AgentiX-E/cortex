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
 * is named after the file stem.
 *
 * ## Disjointness lists
 *
 * OWL's `AllDisjointClasses` axiom is written as a node of type `owl:AllDisjointClasses` with an
 * `owl:members` RDF list, the way RDF/XML and Turtle state `DisjointClasses(:A :B :C)` (OWL
 * Functional already lowers to pairwise `owl:disjointWith`). A list whose `rdf:first`/`rdf:rest`
 * chain reaches `rdf:nil` is walked in order and every pair of named class members becomes a
 * symmetric `owl:disjointWith` statement, so the reasoner reports the same contradictions it
 * reports for the pairwise form; the triples that made up a resolved list count as read rather
 * than ignored. A member that is not a named class (a class expression), a list that dangles or
 * loops, and every other anonymous node stay out of the document, and the triples of an
 * unresolved list stay counted in `ignored`. Every other triple — labels, comments, blank-node
 * restrictions, class expressions — is counted in `ignored`,
 * never silently dropped. A property that does not end with exactly one domain and one range
 * cannot be written as a `ReasoningProperty`, so it is left out of the document and counted in
 * `droppedProperties`; the page prints both counts so an incomplete model is never presented as a
 * complete one.
 *
 * ## Class expressions
 *
 * OWL's class expressions are anonymous nodes built from `owl:intersectionOf`, `owl:unionOf` and
 * `owl:complementOf`. A blank node carrying one of those predicates is read as an expression: the
 * intersection and union forms walk their `rdf:first`/`rdf:rest` list to `rdf:nil`, taking each
 * named member as its IRI and each blank member as a nested expression, and the complement form
 * takes its single operand. An expression is identified structurally (`expr:intersection(A, B)`
 * with sorted operands, `expr:union(…)`, `expr:complement(A)`), so two uploads that state the same
 * expression through different blank-node labels produce the same document. A named class
 * `owl:equivalentClass` an expression writes the expression's id into the class's
 * `equivalentClass`, an expression `rdfs:subClassOf` a named class writes it into the
 * expression's `subClassOf`, and an expression `owl:equivalentClass` a named class writes the
 * class into the expression's `equivalentClass`; the reasoner derives the closure and prints the
 * rendered expression as the class's definition. The triples that built a resolved expression
 * (its type, its operator, and its list links) count as read rather than ignored; an expression
 * whose list dangles or loops, whose operand is a blank node that is not itself an expression, or
 * whose operand is a complement of a literal stays out of the document and its triples stay
 * counted in `ignored`.
 *
 * ## Individuals, property chains and equality
 *
 * An individual is a named resource that is not a class, property or class expression. `rdf:type
 * owl:NamedIndividual` declares one, `rdf:type <declared class>` asserts a type, and a triple whose
 * predicate is a surviving object property with both ends named asserts a fact and declares both
 * ends. A property chain (`owl:propertyChainAxiom`) is read for a surviving object property whose
 * list resolves to `rdf:nil` with at least two surviving object property members; a property that
 * states more than one chain is left unread. `owl:sameAs` and `owl:differentFrom` between two
 * named individuals are written on both entries; an `owl:AllDifferent` node whose `owl:members` or
 * `owl:distinctMembers` list resolves to `rdf:nil` with at least two named individual members is
 * expanded to pairwise `differentFrom`, the way OWL's mapping writes `DifferentIndividuals` of
 * more than two members. The triples that made up a resolved equality list count as read rather
 * than ignored.
 *
 * ## Property characteristics and class keys
 *
 * `rdf:type owl:FunctionalProperty`, `owl:InverseFunctionalProperty`, `owl:SymmetricProperty`,
 * `owl:TransitiveProperty`, `owl:AsymmetricProperty` and `owl:IrreflexiveProperty` set the
 * matching flag on a surviving object property; on a datatype property they are left in `ignored`,
 * because the reasoner reads these six characteristics only for object properties.
 * `rdf:type owl:ReflexiveProperty` is not an OWL 2 RL axiom at all (OWL 2 Profiles §4.2.5
 * disallows reflexive properties, and Table 5 has no rule for one), so it stays in `ignored` on
 * every property and the document has no `reflexive` flag. `owl:hasKey` on a named class with a
 * list of surviving object properties is read as the class's key; a class with more than one key
 * axiom, an empty list or a list naming a non-object property is left in `ignored`, and a resolved
 * key list's triples count as read rather than ignored.
 *
 * ## Inverse properties and disjoint properties
 *
 * `owl:inverseOf` and `owl:propertyDisjointWith` between two surviving object properties are read
 * on both ends, because both axioms are symmetric; a triple naming a datatype property, a dropped
 * property or a non-property stays in `ignored`. `owl:AllDisjointProperties` is the list form of
 * `owl:propertyDisjointWith` (OWL 2 RL `prp-adp`): a node of type `owl:AllDisjointProperties` whose
 * `owl:members` list resolves to `rdf:nil` with at least two surviving object property members
 * expands to pairwise `disjointWith` statements; a class member, a datatype member, a single-member
 * list and an unresolved list stay out of the document and their triples stay counted in `ignored`.
 *
 * ## Equivalent properties and negative property assertions
 *
 * `owl:equivalentProperty` between two surviving object properties is read on both ends, the same
 * symmetric reading `owl:inverseOf` gets (`prp-eqp1`, `prp-eqp2`); a triple naming a datatype
 * property, a dropped property or a non-property stays in `ignored`. An
 * `owl:NegativePropertyAssertion` node whose `owl:sourceIndividual` and `owl:assertionProperty`
 * name a non-entity resource and a surviving property is read as a denial: with
 * `owl:targetIndividual` (`prp-npa1`) the target names a second non-entity resource, the property
 * is a surviving object property, the denial is written into `negativeAssertions` and both
 * individuals are declared; with `owl:targetValue` (`prp-npa2`) the target is a literal, the
 * property is a surviving datatype property, the denial is written into
 * `negativeLiteralAssertions` and only the source individual is declared. A resolved node counts
 * its four structural triples as read; a node with both targets, neither target, a missing
 * component, an entity end, a non-literal target value or a property of the wrong kind stays out
 * of the document and its triples stay counted in `ignored`.
 *
 * ## Property restrictions and class enumerations
 *
 * A blank node carrying `owl:onProperty` beside exactly one filler is an `owl:Restriction`:
 * `owl:hasValue` names an individual, `owl:someValuesFrom` and `owl:allValuesFrom` name a class
 * (a named class, a nested expression or another restriction), and `owl:maxCardinality` /
 * `owl:maxQualifiedCardinality` carry the literal `0` or `1` (the qualified form also names a
 * class with `owl:onClass`). The restriction is identified structurally (`expr:hasValue(p, a)`,
 * `expr:someValuesFrom(p, C)`, `expr:allValuesFrom(p, C)`, `expr:maxCardinality(p, 0)`,
 * `expr:maxQualifiedCardinality(p, C, 1)`), its property must be a surviving object property, and
 * its structural triples (`rdf:type owl:Restriction` or `owl:Class`, `owl:onProperty`, `owl:onClass`
 * and the filler predicate) count as read; a doubled or missing property, a literal intended as a
 * class, a cardinality other than 0 or 1, a class-valued `hasValue` and a blank filler that is no
 * expression stay out of the document and counted in `ignored`. A `hasValue` individual and an
 * enumerated member are declared as individuals. A named class carrying `owl:oneOf` with a
 * resolved list of named individuals writes the list as the class's `oneOf` (cls-oo), counts its
 * list triples as read and declares every member; a blank node `owl:oneOf`, an entity member and
 * a class with more than one enumeration stay in `ignored`.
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
const RDF_FIRST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#first';
const RDF_REST = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#rest';
const RDF_NIL = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#nil';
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
const OWL_ALL_DISJOINT_CLASSES = `${OWL_NAMESPACE}AllDisjointClasses`;
const OWL_MEMBERS = `${OWL_NAMESPACE}members`;
const OWL_INTERSECTION_OF = `${OWL_NAMESPACE}intersectionOf`;
const OWL_UNION_OF = `${OWL_NAMESPACE}unionOf`;
const OWL_COMPLEMENT_OF = `${OWL_NAMESPACE}complementOf`;
const OWL_PROPERTY_CHAIN_AXIOM = `${OWL_NAMESPACE}propertyChainAxiom`;
const OWL_NAMED_INDIVIDUAL = `${OWL_NAMESPACE}NamedIndividual`;
const OWL_SAME_AS = `${OWL_NAMESPACE}sameAs`;
const OWL_DIFFERENT_FROM = `${OWL_NAMESPACE}differentFrom`;
const OWL_ALL_DIFFERENT = `${OWL_NAMESPACE}AllDifferent`;
const OWL_DISTINCT_MEMBERS = `${OWL_NAMESPACE}distinctMembers`;
const OWL_FUNCTIONAL_PROPERTY = `${OWL_NAMESPACE}FunctionalProperty`;
const OWL_INVERSE_FUNCTIONAL_PROPERTY = `${OWL_NAMESPACE}InverseFunctionalProperty`;
const OWL_SYMMETRIC_PROPERTY = `${OWL_NAMESPACE}SymmetricProperty`;
const OWL_TRANSITIVE_PROPERTY = `${OWL_NAMESPACE}TransitiveProperty`;
const OWL_ASYMMETRIC_PROPERTY = `${OWL_NAMESPACE}AsymmetricProperty`;
const OWL_IRREFLEXIVE_PROPERTY = `${OWL_NAMESPACE}IrreflexiveProperty`;
const OWL_HAS_KEY = `${OWL_NAMESPACE}hasKey`;
const OWL_INVERSE_OF = `${OWL_NAMESPACE}inverseOf`;
const OWL_PROPERTY_DISJOINT_WITH = `${OWL_NAMESPACE}propertyDisjointWith`;
const OWL_ALL_DISJOINT_PROPERTIES = `${OWL_NAMESPACE}AllDisjointProperties`;
const OWL_EQUIVALENT_PROPERTY = `${OWL_NAMESPACE}equivalentProperty`;
const OWL_NEGATIVE_PROPERTY_ASSERTION = `${OWL_NAMESPACE}NegativePropertyAssertion`;
const OWL_SOURCE_INDIVIDUAL = `${OWL_NAMESPACE}sourceIndividual`;
const OWL_ASSERTION_PROPERTY = `${OWL_NAMESPACE}assertionProperty`;
const OWL_TARGET_INDIVIDUAL = `${OWL_NAMESPACE}targetIndividual`;
const OWL_TARGET_VALUE = `${OWL_NAMESPACE}targetValue`;
const OWL_RESTRICTION = `${OWL_NAMESPACE}Restriction`;
const OWL_ON_PROPERTY = `${OWL_NAMESPACE}onProperty`;
const OWL_HAS_VALUE = `${OWL_NAMESPACE}hasValue`;
const OWL_SOME_VALUES_FROM = `${OWL_NAMESPACE}someValuesFrom`;
const OWL_ALL_VALUES_FROM = `${OWL_NAMESPACE}allValuesFrom`;
const OWL_MAX_CARDINALITY = `${OWL_NAMESPACE}maxCardinality`;
const OWL_MAX_QUALIFIED_CARDINALITY = `${OWL_NAMESPACE}maxQualifiedCardinality`;
const OWL_ON_CLASS = `${OWL_NAMESPACE}onClass`;
const OWL_ONE_OF = `${OWL_NAMESPACE}oneOf`;

/** One triple as the decoded chunk labels carry it; a literal object carries its tag if any. */
type Triple = {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly objectKind: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** One class in the imported document, with its stated parents sorted by code point. */
type ImportedClass = {
  readonly id: string;
  readonly subClassOf?: readonly string[];
  readonly equivalentClass?: readonly string[];
  readonly disjointWith?: readonly string[];
  readonly hasKey?: readonly string[];
  readonly oneOf?: readonly string[];
};

/** One property in the imported document, with the single domain and range the reasoner reads. */
type ImportedProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
  readonly subPropertyOf?: readonly string[];
  readonly chain?: readonly string[];
  readonly functional?: boolean;
  readonly inverseFunctional?: boolean;
  readonly symmetric?: boolean;
  readonly transitive?: boolean;
  readonly asymmetric?: boolean;
  readonly irreflexive?: boolean;
  readonly inverseOf?: readonly string[];
  readonly disjointWith?: readonly string[];
  readonly equivalentProperty?: readonly string[];
};

/** One negative object property assertion the imported document denies (prp-npa1). */
type ImportedNegativeAssertion = {
  readonly source: string;
  readonly property: string;
  readonly target: string;
};

/** One literal term in the imported document: lexical form plus its datatype or language tag. */
type ImportedLiteralTerm = {
  readonly value: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** One literal fact of a datatype property in the imported document. */
type ImportedLiteralFact = {
  readonly property: string;
  readonly value: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** One negative datatype property assertion the imported document denies (prp-npa2). */
type ImportedNegativeLiteralAssertion = {
  readonly source: string;
  readonly property: string;
  readonly value: string;
  readonly datatype?: string;
  readonly language?: string;
};

/** One class expression in the imported document, with its structural id and operands. */
type ImportedExpression = {
  readonly id: string;
  readonly kind: 'intersection' | 'union' | 'complement';
  readonly of: readonly string[];
  readonly subClassOf?: readonly string[];
  readonly equivalentClass?: readonly string[];
};

/** One property restriction in the imported document (`owl:Restriction`). */
type ImportedRestriction = {
  readonly id: string;
  readonly kind:
    'hasValue' | 'someValuesFrom' | 'allValuesFrom' | 'maxCardinality' | 'maxQualifiedCardinality';
  readonly onProperty: string;
  readonly value?: string;
  readonly onClass?: string;
  readonly cardinality?: 0 | 1;
  readonly subClassOf?: readonly string[];
  readonly equivalentClass?: readonly string[];
};

/** One individual in the imported document: its named types, object and literal facts, links. */
type ImportedIndividual = {
  readonly id: string;
  readonly types?: readonly string[];
  readonly facts?: readonly { readonly property: string; readonly object: string }[];
  readonly literalFacts?: readonly ImportedLiteralFact[];
  readonly sameAs?: readonly string[];
  readonly differentFrom?: readonly string[];
};

/** The document the reasoner reasons over, as the import produces it. */
type ImportedOntology = {
  readonly id: string;
  readonly classes: readonly ImportedClass[];
  readonly expressions?: readonly ImportedExpression[];
  readonly restrictions?: readonly ImportedRestriction[];
  readonly properties: readonly ImportedProperty[];
  readonly individuals?: readonly ImportedIndividual[];
  readonly negativeAssertions?: readonly ImportedNegativeAssertion[];
  readonly negativeLiteralAssertions?: readonly ImportedNegativeLiteralAssertion[];
};

/** What the page prints about an import: the format it decoded as and what the mapping saw. */
export type OntologySourceSummary = {
  readonly formatId: string;
  readonly triples: number;
  readonly ignored: number;
  readonly droppedProperties: number;
  readonly expressions: number;
  readonly restrictions: number;
  readonly individuals: number;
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
  const datatype = labelOf(row, 'objectDatatype');
  const language = labelOf(row, 'objectLanguage');
  return {
    subject,
    predicate,
    object,
    objectKind,
    ...(datatype === undefined ? {} : { datatype }),
    ...(language === undefined ? {} : { language }),
  };
}

/** The plain literal datatype: an absent datatype and this IRI name the same term. */
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

/**
 * The literal term of one triple: lexical form, lower-cased language tag or datatype IRI, with
 * `xsd:string` and a missing datatype treated as the same default.
 */
function literalTermOf(triple: Triple): ImportedLiteralTerm {
  const datatype =
    triple.datatype === undefined || triple.datatype === XSD_STRING ? undefined : triple.datatype;
  return {
    value: triple.object,
    ...(datatype === undefined ? {} : { datatype }),
    ...(triple.language === undefined ? {} : { language: triple.language.toLowerCase() }),
  };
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

/** One resolved RDF list: the members in order and the list nodes that carried them. */
type ResolvedList = {
  readonly members: readonly string[];
  readonly nodes: readonly string[];
};

/**
 * Walk an RDF list from `head` to `rdf:nil`. Returns `null` when a node lacks a first or rest
 * link or the chain loops back on itself, so a malformed list is never expanded from partial
 * links.
 */
function resolveList(
  head: string,
  firstOf: ReadonlyMap<string, string>,
  restOf: ReadonlyMap<string, string>,
): ResolvedList | null {
  const members: string[] = [];
  const nodes: string[] = [];
  let node = head;
  while (node !== RDF_NIL) {
    if (nodes.includes(node)) return null;
    const member = firstOf.get(node);
    const rest = restOf.get(node);
    if (member === undefined || rest === undefined) return null;
    nodes.push(node);
    members.push(member);
    node = rest;
  }
  return { members, nodes };
}

/** Whether a triple belonged to a resolved disjointness list and was read by it. */
function isDisjointListTriple(
  triple: Triple,
  listNodes: ReadonlySet<string>,
  nodeType: string,
): boolean {
  if (!listNodes.has(triple.subject)) return false;
  if (
    triple.predicate === RDF_FIRST ||
    triple.predicate === RDF_REST ||
    triple.predicate === OWL_MEMBERS
  ) {
    return true;
  }
  return triple.predicate === RDF_TYPE && triple.object === nodeType;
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
  // Index the rdf:first / rdf:rest links and the nodes typed owl:AllDisjointClasses, then expand
  // each owl:members list that resolves to rdf:nil into pairwise owl:disjointWith statements.
  const firstOf = new Map<string, string>();
  const restOf = new Map<string, string>();
  const allDisjointNodes = new Set<string>();
  for (const triple of triples) {
    if (triple.predicate === RDF_FIRST) firstOf.set(triple.subject, triple.object);
    else if (triple.predicate === RDF_REST) restOf.set(triple.subject, triple.object);
    else if (triple.predicate === RDF_TYPE && triple.object === OWL_ALL_DISJOINT_CLASSES) {
      allDisjointNodes.add(triple.subject);
    }
  }
  const listNodes = new Set<string>();
  for (const triple of triples) {
    if (triple.predicate !== OWL_MEMBERS || !allDisjointNodes.has(triple.subject)) continue;
    const list = resolveList(triple.object, firstOf, restOf);
    if (list === null) continue;
    listNodes.add(triple.subject);
    for (const node of list.nodes) listNodes.add(node);
    const named = list.members.filter(isNamed);
    for (const [index, first] of named.entries()) {
      for (const second of named.slice(index + 1)) {
        addTo(disjoints, first, second);
        addTo(disjoints, second, first);
      }
    }
  }
  // The properties a restriction may name: a declared object property with one domain and one
  // range, the same survivor rule the document applies below. Restrictions are built with the
  // class expressions, before the classification pass that computes `survivingProperties`, so the
  // rule is evaluated here from the same syntactic shapes (first property declaration wins, a
  // domain or range that is not one named IRI does not count).
  const preliminaryKinds = new Map<string, string>();
  const preliminaryDomains = new Map<string, Set<string>>();
  const preliminaryRanges = new Map<string, Set<string>>();
  const preliminaryClasses = new Set<string>();
  for (const triple of triples) {
    if (!isNamed(triple.subject)) continue;
    if (triple.predicate === RDF_TYPE && triple.objectKind === 'iri') {
      if (triple.object === OWL_CLASS || triple.object === RDFS_CLASS) {
        preliminaryClasses.add(triple.subject);
      } else if (triple.object === OWL_OBJECT_PROPERTY || triple.object === OWL_DATATYPE_PROPERTY) {
        if (!preliminaryKinds.has(triple.subject)) {
          preliminaryKinds.set(triple.subject, triple.object);
        }
      }
    } else if (
      triple.predicate === RDFS_SUBCLASS ||
      triple.predicate === OWL_EQUIVALENT_CLASS ||
      triple.predicate === OWL_DISJOINT_WITH
    ) {
      preliminaryClasses.add(triple.subject);
    } else if (
      (triple.predicate === RDFS_DOMAIN || triple.predicate === RDFS_RANGE) &&
      triple.objectKind === 'iri' &&
      isNamed(triple.object)
    ) {
      addTo(
        triple.predicate === RDFS_DOMAIN ? preliminaryDomains : preliminaryRanges,
        triple.subject,
        triple.object,
      );
    }
  }
  const usableRestrictionProperties = new Set<string>();
  for (const [id, kind] of preliminaryKinds) {
    if (
      kind === OWL_OBJECT_PROPERTY &&
      preliminaryDomains.get(id)?.size === 1 &&
      preliminaryRanges.get(id)?.size === 1
    ) {
      usableRestrictionProperties.add(id);
    }
  }
  // Read the anonymous class expressions: a blank node carrying one operator predicate, or one
  // carrying `owl:onProperty` beside a filler predicate (an `owl:Restriction`). Each is evaluated
  // bottom-up so a nested operand has its structural id before its parent does.
  const expressionDecl = new Map<
    string,
    {
      readonly kind: 'intersection' | 'union' | 'complement';
      readonly term: string;
      readonly termKind: string;
    }
  >();
  for (const triple of triples) {
    if (
      triple.predicate !== OWL_INTERSECTION_OF &&
      triple.predicate !== OWL_UNION_OF &&
      triple.predicate !== OWL_COMPLEMENT_OF
    ) {
      continue;
    }
    if (isNamed(triple.subject) || expressionDecl.has(triple.subject)) continue;
    const kind =
      triple.predicate === OWL_INTERSECTION_OF
        ? 'intersection'
        : triple.predicate === OWL_UNION_OF
          ? 'union'
          : 'complement';
    expressionDecl.set(triple.subject, { kind, term: triple.object, termKind: triple.objectKind });
  }
  type Filler = {
    readonly kind: 'hasValue' | 'someValuesFrom' | 'allValuesFrom';
    readonly term: string;
    readonly termKind: string;
  };
  type CardinalityDecl = {
    readonly kind: 'maxCardinality' | 'maxQualifiedCardinality';
    readonly term: string;
    readonly termKind: string;
  };
  type RestrictionDecl = {
    readonly onProperties: { readonly term: string; readonly termKind: string }[];
    readonly fillers: Filler[];
    readonly cardinalities: CardinalityDecl[];
    readonly onClasses: { readonly term: string; readonly termKind: string }[];
  };
  const fillerKindByPredicate = new Map<string, Filler['kind']>([
    [OWL_HAS_VALUE, 'hasValue'],
    [OWL_SOME_VALUES_FROM, 'someValuesFrom'],
    [OWL_ALL_VALUES_FROM, 'allValuesFrom'],
  ]);
  const cardinalityKindByPredicate = new Map<string, CardinalityDecl['kind']>([
    [OWL_MAX_CARDINALITY, 'maxCardinality'],
    [OWL_MAX_QUALIFIED_CARDINALITY, 'maxQualifiedCardinality'],
  ]);
  const restrictionDecl = new Map<string, RestrictionDecl>();
  for (const triple of triples) {
    if (isNamed(triple.subject)) continue;
    const fillerKind = fillerKindByPredicate.get(triple.predicate);
    const cardinalityKind = cardinalityKindByPredicate.get(triple.predicate);
    const structural =
      triple.predicate === OWL_ON_PROPERTY ||
      triple.predicate === OWL_ON_CLASS ||
      fillerKind !== undefined ||
      cardinalityKind !== undefined;
    if (!structural) continue;
    let decl = restrictionDecl.get(triple.subject);
    if (decl === undefined) {
      decl = { onProperties: [], fillers: [], cardinalities: [], onClasses: [] };
      restrictionDecl.set(triple.subject, decl);
    }
    if (triple.predicate === OWL_ON_PROPERTY) {
      decl.onProperties.push({ term: triple.object, termKind: triple.objectKind });
    } else if (triple.predicate === OWL_ON_CLASS) {
      decl.onClasses.push({ term: triple.object, termKind: triple.objectKind });
    } else if (cardinalityKind !== undefined) {
      decl.cardinalities.push({
        kind: cardinalityKind,
        term: triple.object,
        termKind: triple.objectKind,
      });
    } else {
      // Every structural triple that is neither a property, a class nor a cardinality is a filler.
      decl.fillers.push({
        kind: fillerKind as Filler['kind'],
        term: triple.object,
        termKind: triple.objectKind,
      });
    }
  }
  type BuiltExpression = {
    readonly id: string;
    readonly kind: 'intersection' | 'union' | 'complement';
    readonly of: readonly string[];
  };
  type BuiltRestriction = {
    readonly id: string;
    readonly kind:
      | 'hasValue'
      | 'someValuesFrom'
      | 'allValuesFrom'
      | 'maxCardinality'
      | 'maxQualifiedCardinality';
    readonly onProperty: string;
    /** The individual for hasValue, the class operand for the other qualified kinds; empty for maxCardinality. */
    readonly operand: string;
    readonly cardinality?: 0 | 1;
  };
  type BuiltTerm = BuiltExpression | BuiltRestriction;
  const builtByNode = new Map<string, BuiltExpression>();
  const builtRestrictionByNode = new Map<string, BuiltRestriction>();
  const usedExpressionNodes = new Set<string>();
  const usedRestrictionNodes = new Set<string>();
  const usedExpressionListNodes = new Set<string>();
  const evaluating = new Set<string>();
  /** The class term an `onClass` or `some`/`all` filler names: a named class or a built term id. */
  function classOperand(term: string, termKind: string): string | undefined {
    if (termKind === 'literal') return undefined;
    if (isNamed(term)) return term;
    const inner = buildTerm(term);
    return inner === null ? undefined : inner.id;
  }
  const buildTerm = (node: string): BuiltTerm | null => {
    const cachedExpression = builtByNode.get(node);
    if (cachedExpression !== undefined) return cachedExpression;
    const cachedRestriction = builtRestrictionByNode.get(node);
    if (cachedRestriction !== undefined) return cachedRestriction;
    if (evaluating.has(node)) return null;
    const restriction = restrictionDecl.get(node);
    if (restriction !== undefined && !expressionDecl.has(node)) {
      evaluating.add(node);
      let built: BuiltRestriction | null = null;
      const onProperty = restriction.onProperties[0];
      if (
        restriction.onProperties.length === 1 &&
        onProperty !== undefined &&
        onProperty.termKind === 'iri' &&
        usableRestrictionProperties.has(onProperty.term)
      ) {
        const property = onProperty.term;
        const filler = restriction.fillers[0];
        if (
          restriction.fillers.length === 1 &&
          filler !== undefined &&
          restriction.cardinalities.length === 0 &&
          restriction.onClasses.length === 0
        ) {
          let operand: string | undefined;
          if (filler.kind === 'hasValue') {
            if (
              filler.termKind === 'iri' &&
              isNamed(filler.term) &&
              !preliminaryClasses.has(filler.term) &&
              !preliminaryKinds.has(filler.term)
            ) {
              operand = filler.term;
            }
          } else {
            operand = classOperand(filler.term, filler.termKind);
          }
          if (operand !== undefined) {
            built = {
              id: `expr:${filler.kind}(${property}, ${operand})`,
              kind: filler.kind,
              onProperty: property,
              operand,
            };
          }
        } else {
          const cardinality = restriction.cardinalities[0];
          if (
            restriction.fillers.length === 0 &&
            restriction.cardinalities.length === 1 &&
            cardinality !== undefined &&
            cardinality.termKind === 'literal' &&
            (cardinality.term === '0' || cardinality.term === '1')
          ) {
            const count = cardinality.term === '0' ? 0 : 1;
            if (cardinality.kind === 'maxCardinality') {
              if (restriction.onClasses.length === 0) {
                built = {
                  id: `expr:maxCardinality(${property}, ${count})`,
                  kind: 'maxCardinality',
                  onProperty: property,
                  operand: '',
                  cardinality: count,
                };
              }
            } else {
              const onClass = restriction.onClasses[0];
              if (restriction.onClasses.length === 1 && onClass !== undefined) {
                const operand = classOperand(onClass.term, onClass.termKind);
                if (operand !== undefined) {
                  built = {
                    id: `expr:maxQualifiedCardinality(${property}, ${operand}, ${count})`,
                    kind: 'maxQualifiedCardinality',
                    onProperty: property,
                    operand,
                    cardinality: count,
                  };
                }
              }
            }
          }
        }
      }
      evaluating.delete(node);
      if (built !== null) {
        builtRestrictionByNode.set(node, built);
        usedRestrictionNodes.add(node);
      }
      return built;
    }
    const decl = expressionDecl.get(node);
    if (decl === undefined) return null;
    evaluating.add(node);
    let built: BuiltExpression | null = null;
    if (decl.kind === 'complement') {
      if (decl.termKind === 'literal') {
        built = null;
      } else if (isNamed(decl.term)) {
        built = { id: `expr:complement(${decl.term})`, kind: 'complement', of: [decl.term] };
      } else {
        const inner = buildTerm(decl.term);
        if (inner !== null) {
          built = {
            id: `expr:complement(${inner.id})`,
            kind: 'complement',
            of: [inner.id],
          };
        }
      }
    } else {
      const list = resolveList(decl.term, firstOf, restOf);
      if (list !== null && list.members.length > 0) {
        const operands: string[] = [];
        let valid = true;
        for (const member of list.members) {
          if (isNamed(member)) {
            operands.push(member);
            continue;
          }
          const inner = buildTerm(member);
          if (inner === null) {
            valid = false;
            break;
          }
          operands.push(inner.id);
        }
        if (valid) {
          operands.sort(codePointCompare);
          built = {
            id: `expr:${decl.kind}(${operands.join(', ')})`,
            kind: decl.kind,
            of: operands,
          };
          for (const listNode of list.nodes) usedExpressionListNodes.add(listNode);
        }
      }
    }
    evaluating.delete(node);
    if (built !== null) {
      builtByNode.set(node, built);
      usedExpressionNodes.add(node);
    }
    return built;
  };
  for (const node of [...new Set([...expressionDecl.keys(), ...restrictionDecl.keys()])].sort(
    codePointCompare,
  )) {
    buildTerm(node);
  }
  /** Resolve a triple term to its id: a named IRI as-is, a blank expression node to its id. */
  const termNode = (term: string): { readonly id: string; readonly expression: boolean } | null => {
    if (isNamed(term)) return { id: term, expression: false };
    const termId = builtByNode.get(term)?.id ?? builtRestrictionByNode.get(term)?.id;
    return termId === undefined ? null : { id: termId, expression: true };
  };
  const expressionParents = new Map<string, Set<string>>();
  const expressionEquivalents = new Map<string, Set<string>>();
  const expressionTripleKey = (triple: Triple): string =>
    `${triple.subject}\u0000${triple.predicate}\u0000${triple.object}`;
  const consumedExpressionTriples = new Set<string>();
  for (const triple of triples) {
    if (
      usedExpressionNodes.has(triple.subject) &&
      ((triple.predicate === RDF_TYPE && triple.object === OWL_CLASS) ||
        triple.predicate === OWL_INTERSECTION_OF ||
        triple.predicate === OWL_UNION_OF ||
        triple.predicate === OWL_COMPLEMENT_OF)
    ) {
      consumedExpressionTriples.add(expressionTripleKey(triple));
    }
    if (
      usedRestrictionNodes.has(triple.subject) &&
      ((triple.predicate === RDF_TYPE &&
        (triple.object === OWL_RESTRICTION || triple.object === OWL_CLASS)) ||
        triple.predicate === OWL_ON_PROPERTY ||
        triple.predicate === OWL_ON_CLASS ||
        triple.predicate === OWL_HAS_VALUE ||
        triple.predicate === OWL_SOME_VALUES_FROM ||
        triple.predicate === OWL_ALL_VALUES_FROM ||
        triple.predicate === OWL_MAX_CARDINALITY ||
        triple.predicate === OWL_MAX_QUALIFIED_CARDINALITY)
    ) {
      consumedExpressionTriples.add(expressionTripleKey(triple));
    }
    if (
      usedExpressionListNodes.has(triple.subject) &&
      (triple.predicate === RDF_FIRST || triple.predicate === RDF_REST)
    ) {
      consumedExpressionTriples.add(expressionTripleKey(triple));
    }
  }
  const consumed = new Set<number>();
  for (const [index, triple] of triples.entries()) {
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
      (triple.objectKind === 'iri' || triple.objectKind === 'blank')
    ) {
      const subject = termNode(triple.subject);
      const object = termNode(triple.object);
      if (subject !== null && object !== null) {
        if (subject.expression) {
          addTo(expressionParents, subject.id, object.id);
        } else {
          classIds.add(subject.id);
          addTo(parents, subject.id, object.id);
        }
        supported = true;
      }
    } else if (
      triple.predicate === OWL_EQUIVALENT_CLASS &&
      (triple.objectKind === 'iri' || triple.objectKind === 'blank')
    ) {
      const subject = termNode(triple.subject);
      const object = termNode(triple.object);
      if (subject !== null && object !== null) {
        if (!subject.expression && !object.expression) {
          classIds.add(subject.id);
          addTo(equivalents, subject.id, object.id);
          addTo(equivalents, object.id, subject.id);
          supported = true;
        } else {
          if (!subject.expression) classIds.add(subject.id);
          const expressionSide = subject.expression ? subject : object;
          const otherSide = subject.expression ? object : subject;
          addTo(expressionEquivalents, expressionSide.id, otherSide.id);
          supported = true;
        }
      }
    } else if (
      triple.predicate === OWL_DISJOINT_WITH &&
      (triple.objectKind === 'iri' || triple.objectKind === 'blank')
    ) {
      const subject = termNode(triple.subject);
      const object = termNode(triple.object);
      if (subject !== null && object !== null && !subject.expression && !object.expression) {
        classIds.add(subject.id);
        addTo(disjoints, subject.id, object.id);
        addTo(disjoints, object.id, subject.id);
        supported = true;
      }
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
    if (supported) consumed.add(index);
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
  // Properties the document shape can carry: a single declared domain and a single declared
  // range. Chains and assertions are read only for these; everything else stays counted ignored.
  const survivingProperties = new Set<string>();
  let droppedProperties = 0;
  for (const id of [...propertyKinds.keys()].sort(codePointCompare)) {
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
    survivingProperties.add(id);
  }
  // Property chains: `p owl:propertyChainAxiom ( p1 p2 ... )` is read for a surviving object
  // property whose list resolves to rdf:nil with at least two named surviving object properties.
  // A property carrying more than one chain axiom is left unread rather than picking one of them.
  type ChainCandidate = {
    readonly index: number;
    readonly members: readonly string[];
    readonly nodes: readonly string[];
  };
  const chainCandidates = new Map<string, ChainCandidate[]>();
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== OWL_PROPERTY_CHAIN_AXIOM) continue;
    if (!isNamed(triple.subject) || propertyKinds.get(triple.subject) !== 'object') continue;
    if (!survivingProperties.has(triple.subject)) continue;
    const list = resolveList(triple.object, firstOf, restOf);
    if (list === null || list.members.length < 2) continue;
    const valid = list.members.every(
      (member) =>
        isNamed(member) &&
        propertyKinds.get(member) === 'object' &&
        survivingProperties.has(member),
    );
    if (!valid) continue;
    const candidate: ChainCandidate = {
      index,
      members: [...list.members],
      nodes: list.nodes,
    };
    const existing = chainCandidates.get(triple.subject);
    if (existing === undefined) chainCandidates.set(triple.subject, [candidate]);
    else existing.push(candidate);
  }
  const chains = new Map<string, readonly string[]>();
  const chainListNodes = new Set<string>();
  for (const [propertyId, candidates] of chainCandidates) {
    if (candidates.length !== 1) continue;
    const candidate = candidates[0] as ChainCandidate;
    chains.set(propertyId, candidate.members);
    consumed.add(candidate.index);
    for (const node of candidate.nodes) chainListNodes.add(node);
  }
  // Property characteristics: the OWL property types are read on a surviving object property; on
  // a datatype property they stay in `ignored`.
  type Characteristic =
    'functional' | 'inverseFunctional' | 'symmetric' | 'transitive' | 'asymmetric' | 'irreflexive';
  const characteristicByType = new Map<string, Characteristic>([
    [OWL_FUNCTIONAL_PROPERTY, 'functional'],
    [OWL_INVERSE_FUNCTIONAL_PROPERTY, 'inverseFunctional'],
    [OWL_SYMMETRIC_PROPERTY, 'symmetric'],
    [OWL_TRANSITIVE_PROPERTY, 'transitive'],
    [OWL_ASYMMETRIC_PROPERTY, 'asymmetric'],
    [OWL_IRREFLEXIVE_PROPERTY, 'irreflexive'],
  ]);
  const characteristics: {
    readonly index: number;
    readonly property: string;
    readonly characteristic: Characteristic;
  }[] = [];
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== RDF_TYPE || triple.objectKind !== 'iri') continue;
    if (!isNamed(triple.subject)) continue;
    const characteristic = characteristicByType.get(triple.object);
    if (characteristic !== undefined) {
      characteristics.push({ index, property: triple.subject, characteristic });
    }
  }
  const propertyCharacteristics = new Map<Characteristic, Set<string>>();
  for (const entry of characteristics) {
    if (propertyKinds.get(entry.property) !== 'object') continue;
    if (!survivingProperties.has(entry.property)) continue;
    let set = propertyCharacteristics.get(entry.characteristic);
    if (set === undefined) {
      set = new Set();
      propertyCharacteristics.set(entry.characteristic, set);
    }
    set.add(entry.property);
    consumed.add(entry.index);
  }
  const hasCharacteristic = (characteristic: Characteristic, id: string): boolean =>
    propertyCharacteristics.get(characteristic)?.has(id) ?? false;
  // Class keys: `c owl:hasKey ( p1 ... pn )` on a named class with surviving object property
  // members; a class with more than one key axiom or an unusable list leaves the triples ignored.
  type KeyCandidate = {
    readonly index: number;
    readonly members: readonly string[];
    readonly nodes: readonly string[];
  };
  const keyCandidates = new Map<string, KeyCandidate[]>();
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== OWL_HAS_KEY) continue;
    if (!isNamed(triple.subject) || !classIds.has(triple.subject)) continue;
    const list = resolveList(triple.object, firstOf, restOf);
    if (list === null || list.members.length === 0) continue;
    const valid = list.members.every(
      (member) =>
        isNamed(member) &&
        propertyKinds.get(member) === 'object' &&
        survivingProperties.has(member),
    );
    if (!valid) continue;
    const candidate: KeyCandidate = {
      index,
      members: [...list.members].sort(codePointCompare),
      nodes: list.nodes,
    };
    const existing = keyCandidates.get(triple.subject);
    if (existing === undefined) keyCandidates.set(triple.subject, [candidate]);
    else existing.push(candidate);
  }
  const keys = new Map<string, readonly string[]>();
  const keyListNodes = new Set<string>();
  for (const [classId, candidates] of keyCandidates) {
    if (candidates.length !== 1) continue;
    const candidate = candidates[0] as KeyCandidate;
    keys.set(classId, candidate.members);
    consumed.add(candidate.index);
    for (const node of candidate.nodes) keyListNodes.add(node);
  }
  // Inverse and disjoint properties: `owl:inverseOf` and `owl:propertyDisjointWith` are symmetric
  // between two surviving object properties and are written on both ends; an
  // `owl:AllDisjointProperties` node with an `owl:members` list of at least two surviving object
  // property members expands to pairwise `disjointWith` statements, the reading `prp-adp` states.
  const inverseProperties = new Map<string, Set<string>>();
  const disjointProperties = new Map<string, Set<string>>();
  const equivalentProperties = new Map<string, Set<string>>();
  for (const [index, triple] of triples.entries()) {
    if (
      triple.predicate !== OWL_INVERSE_OF &&
      triple.predicate !== OWL_PROPERTY_DISJOINT_WITH &&
      triple.predicate !== OWL_EQUIVALENT_PROPERTY
    ) {
      continue;
    }
    if (triple.objectKind !== 'iri' || !isNamed(triple.subject) || !isNamed(triple.object)) {
      continue;
    }
    const survives =
      propertyKinds.get(triple.subject) === 'object' &&
      propertyKinds.get(triple.object) === 'object' &&
      survivingProperties.has(triple.subject) &&
      survivingProperties.has(triple.object);
    if (!survives) continue;
    const target =
      triple.predicate === OWL_INVERSE_OF
        ? inverseProperties
        : triple.predicate === OWL_PROPERTY_DISJOINT_WITH
          ? disjointProperties
          : equivalentProperties;
    addTo(target, triple.subject, triple.object);
    addTo(target, triple.object, triple.subject);
    consumed.add(index);
  }
  const allDisjointPropertyNodes = new Set<string>();
  for (const triple of triples) {
    if (triple.predicate === RDF_TYPE && triple.object === OWL_ALL_DISJOINT_PROPERTIES) {
      allDisjointPropertyNodes.add(triple.subject);
    }
  }
  const propertyDisjointListNodes = new Set<string>();
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== OWL_MEMBERS || !allDisjointPropertyNodes.has(triple.subject)) continue;
    const list = resolveList(triple.object, firstOf, restOf);
    if (list === null || list.members.length < 2) continue;
    const valid = list.members.every(
      (member) =>
        isNamed(member) &&
        propertyKinds.get(member) === 'object' &&
        survivingProperties.has(member),
    );
    if (!valid) continue;
    consumed.add(index);
    propertyDisjointListNodes.add(triple.subject);
    for (const node of list.nodes) propertyDisjointListNodes.add(node);
    for (const [position, first] of list.members.entries()) {
      for (const second of list.members.slice(position + 1)) {
        addTo(disjointProperties, first, second);
        addTo(disjointProperties, second, first);
      }
    }
  }
  const expressionById = new Map<string, BuiltExpression>();
  for (const built of builtByNode.values()) expressionById.set(built.id, built);
  const restrictionById = new Map<string, BuiltRestriction>();
  for (const built of builtRestrictionByNode.values()) restrictionById.set(built.id, built);
  // Individuals: named resources that are not classes, properties, class expressions or
  // restrictions.
  type IndividualDraft = {
    readonly types: Set<string>;
    readonly facts: Map<string, Set<string>>;
    readonly literalFacts: Map<string, ImportedLiteralFact>;
    readonly sameAs: Set<string>;
    readonly differentFrom: Set<string>;
  };
  const individualsById = new Map<string, IndividualDraft>();
  const individualOf = (id: string): IndividualDraft => {
    let entry = individualsById.get(id);
    if (entry === undefined) {
      entry = {
        types: new Set(),
        facts: new Map(),
        literalFacts: new Map(),
        sameAs: new Set(),
        differentFrom: new Set(),
      };
      individualsById.set(id, entry);
    }
    return entry;
  };
  const isEntity = (term: string): boolean =>
    !isNamed(term) ||
    classIds.has(term) ||
    propertyKinds.has(term) ||
    expressionById.has(term) ||
    restrictionById.has(term);
  // Class enumerations: `c owl:oneOf ( a ... )` on a named class with a resolved list of at
  // least one named individual gives the class each member as a type (cls-oo). A blank node, an
  // unresolved list, an entity member and a class with more than one enumeration stay in ignored.
  type OneOfCandidate = {
    readonly index: number;
    readonly members: readonly string[];
    readonly nodes: readonly string[];
  };
  const oneOfCandidates = new Map<string, OneOfCandidate[]>();
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== OWL_ONE_OF) continue;
    if (!isNamed(triple.subject) || !classIds.has(triple.subject)) continue;
    const list = resolveList(triple.object, firstOf, restOf);
    if (list === null || list.members.length === 0) continue;
    if (!list.members.every((member) => !isEntity(member))) continue;
    const candidate: OneOfCandidate = {
      index,
      members: [...new Set(list.members)].sort(codePointCompare),
      nodes: list.nodes,
    };
    const existing = oneOfCandidates.get(triple.subject);
    if (existing === undefined) oneOfCandidates.set(triple.subject, [candidate]);
    else existing.push(candidate);
  }
  const oneOfByClass = new Map<string, readonly string[]>();
  const oneOfListNodes = new Set<string>();
  const oneOfMembers = new Set<string>();
  for (const [classId, candidates] of oneOfCandidates) {
    if (candidates.length !== 1) continue;
    const candidate = candidates[0] as OneOfCandidate;
    oneOfByClass.set(classId, candidate.members);
    consumed.add(candidate.index);
    for (const node of candidate.nodes) oneOfListNodes.add(node);
    for (const member of candidate.members) oneOfMembers.add(member);
  }
  for (const member of oneOfMembers) individualOf(member);
  const classes: ImportedClass[] = [...classIds].sort(codePointCompare).map((id) => {
    const stated = parents.get(id);
    const equivalent = equivalents.get(id);
    const disjoint = disjoints.get(id);
    const key = keys.get(id);
    const oneOf = oneOfByClass.get(id);
    return {
      id,
      ...(stated === undefined ? {} : { subClassOf: [...stated].sort(codePointCompare) }),
      ...(equivalent === undefined
        ? {}
        : { equivalentClass: [...equivalent].sort(codePointCompare) }),
      ...(disjoint === undefined ? {} : { disjointWith: [...disjoint].sort(codePointCompare) }),
      ...(key === undefined ? {} : { hasKey: key }),
      ...(oneOf === undefined ? {} : { oneOf }),
    };
  });
  const expressions: ImportedExpression[] = [...expressionById.values()]
    .sort((left, right) => codePointCompare(left.id, right.id))
    .map((built) => {
      const stated = expressionParents.get(built.id);
      const equivalent = expressionEquivalents.get(built.id);
      return {
        id: built.id,
        kind: built.kind,
        of: built.of,
        ...(stated === undefined ? {} : { subClassOf: [...stated].sort(codePointCompare) }),
        ...(equivalent === undefined
          ? {}
          : { equivalentClass: [...equivalent].sort(codePointCompare) }),
      };
    });
  const restrictions: ImportedRestriction[] = [...restrictionById.values()]
    .sort((left, right) => codePointCompare(left.id, right.id))
    .map((built) => {
      const stated = expressionParents.get(built.id);
      const equivalent = expressionEquivalents.get(built.id);
      return {
        id: built.id,
        kind: built.kind,
        onProperty: built.onProperty,
        ...(built.kind === 'hasValue'
          ? { value: built.operand }
          : built.kind === 'maxCardinality'
            ? {}
            : { onClass: built.operand }),
        ...(built.cardinality === undefined ? {} : { cardinality: built.cardinality }),
        ...(stated === undefined ? {} : { subClassOf: [...stated].sort(codePointCompare) }),
        ...(equivalent === undefined
          ? {}
          : { equivalentClass: [...equivalent].sort(codePointCompare) }),
      };
    });
  const properties: ImportedProperty[] = [];
  for (const id of [...propertyKinds.keys()].sort(codePointCompare)) {
    if (!survivingProperties.has(id)) continue;
    const kind = propertyKinds.get(id) as 'object' | 'datatype';
    const declaredDomains = domains.get(id) as Set<string>;
    const declaredRanges = ranges.get(id) as Set<string>;
    const supers = superProperties.get(id);
    const chain = chains.get(id);
    const inverseOf = inverseProperties.get(id);
    const disjointWith = disjointProperties.get(id);
    const equivalentProperty = equivalentProperties.get(id);
    properties.push({
      id,
      kind,
      domain: declaredDomains.values().next().value as string,
      range: declaredRanges.values().next().value as string,
      ...(supers === undefined ? {} : { subPropertyOf: [...supers].sort(codePointCompare) }),
      ...(chain === undefined ? {} : { chain }),
      ...(hasCharacteristic('functional', id) ? { functional: true } : {}),
      ...(hasCharacteristic('inverseFunctional', id) ? { inverseFunctional: true } : {}),
      ...(hasCharacteristic('symmetric', id) ? { symmetric: true } : {}),
      ...(hasCharacteristic('transitive', id) ? { transitive: true } : {}),
      ...(hasCharacteristic('asymmetric', id) ? { asymmetric: true } : {}),
      ...(hasCharacteristic('irreflexive', id) ? { irreflexive: true } : {}),
      ...(inverseOf === undefined ? {} : { inverseOf: [...inverseOf].sort(codePointCompare) }),
      ...(disjointWith === undefined
        ? {}
        : { disjointWith: [...disjointWith].sort(codePointCompare) }),
      ...(equivalentProperty === undefined
        ? {}
        : { equivalentProperty: [...equivalentProperty].sort(codePointCompare) }),
    });
  }
  // Individuals: named resources that are not classes, properties or class expressions. An
  // `rdf:type owl:NamedIndividual` declares one, `rdf:type <declared class>` asserts a type, a
  // triple whose predicate is a surviving object property with both ends named asserts a fact and
  // declares both ends, and a triple whose predicate is a surviving datatype property and whose
  // object is a literal asserts a literal fact (read below). Assertions on dropped properties and
  // every other triple stay out of the document and stay counted in `ignored`.
  for (const [index, triple] of triples.entries()) {
    if (consumed.has(index)) continue;
    if (triple.predicate !== RDF_TYPE || triple.objectKind !== 'iri') continue;
    if (!isNamed(triple.subject) || isEntity(triple.subject)) continue;
    if (triple.object === OWL_NAMED_INDIVIDUAL) {
      individualOf(triple.subject);
      consumed.add(index);
    } else if (classIds.has(triple.object)) {
      individualOf(triple.subject).types.add(triple.object);
      consumed.add(index);
    }
  }
  for (const [index, triple] of triples.entries()) {
    if (consumed.has(index)) continue;
    if (triple.objectKind !== 'iri') continue;
    if (!isNamed(triple.subject) || !isNamed(triple.object)) continue;
    if (propertyKinds.get(triple.predicate) !== 'object') continue;
    if (!survivingProperties.has(triple.predicate)) continue;
    if (isEntity(triple.subject) || isEntity(triple.object)) continue;
    const subject = individualOf(triple.subject);
    individualOf(triple.object);
    let objects = subject.facts.get(triple.predicate);
    if (objects === undefined) {
      objects = new Set();
      subject.facts.set(triple.predicate, objects);
    }
    objects.add(triple.object);
    consumed.add(index);
  }
  // Literal-valued assertions: a triple whose object is a literal, whose predicate is a surviving
  // datatype property and whose subject is a named resource that is not an entity asserts a
  // datatype property value (`literalFacts`, read for `prp-npa2` and `prp-dom`) and declares the
  // subject individual. Literal values on other predicates, entity subjects and blank subjects
  // stay out of the document and stay counted in `ignored`.
  for (const [index, triple] of triples.entries()) {
    if (consumed.has(index)) continue;
    if (triple.objectKind !== 'literal') continue;
    if (!isNamed(triple.subject) || isEntity(triple.subject)) continue;
    if (propertyKinds.get(triple.predicate) !== 'datatype') continue;
    if (!survivingProperties.has(triple.predicate)) continue;
    const subject = individualOf(triple.subject);
    const literal = literalTermOf(triple);
    const key = `${triple.predicate}\u0000${literal.value}\u0000${literal.datatype ?? ''}\u0000${literal.language ?? ''}`;
    if (!subject.literalFacts.has(key)) {
      subject.literalFacts.set(key, { property: triple.predicate, ...literal });
    }
    consumed.add(index);
  }
  // Equality between two named individuals: `owl:sameAs` and `owl:differentFrom` are symmetric,
  // so both entries carry the link; a literal or entity end stays out of the document.
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== OWL_SAME_AS && triple.predicate !== OWL_DIFFERENT_FROM) continue;
    if (triple.objectKind !== 'iri') continue;
    if (isEntity(triple.subject) || isEntity(triple.object)) continue;
    const subject = individualOf(triple.subject);
    const object = individualOf(triple.object);
    if (triple.predicate === OWL_SAME_AS) {
      subject.sameAs.add(triple.object);
      object.sameAs.add(triple.subject);
    } else {
      subject.differentFrom.add(triple.object);
      object.differentFrom.add(triple.subject);
    }
    consumed.add(index);
  }
  // `owl:AllDifferent`: an `owl:members` or `owl:distinctMembers` list of at least two named
  // individuals expands to pairwise `differentFrom`; an unresolved list or one with an entity
  // member stays out of the document and its triples stay counted in `ignored`.
  const allDifferentNodes = new Set<string>();
  for (const triple of triples) {
    if (triple.predicate === RDF_TYPE && triple.object === OWL_ALL_DIFFERENT) {
      allDifferentNodes.add(triple.subject);
    }
  }
  const allDifferentUsed = new Set<string>();
  const allDifferentListIndices = new Set<number>();
  const allDifferentListNodes = new Set<string>();
  const allDifferentLists: string[][] = [];
  for (const [index, triple] of triples.entries()) {
    if (triple.predicate !== OWL_MEMBERS && triple.predicate !== OWL_DISTINCT_MEMBERS) continue;
    if (!allDifferentNodes.has(triple.subject)) continue;
    const list = resolveList(triple.object, firstOf, restOf);
    if (list === null || list.members.length < 2) continue;
    if (!list.members.every((member) => isNamed(member) && !isEntity(member))) continue;
    allDifferentUsed.add(triple.subject);
    allDifferentListIndices.add(index);
    for (const node of list.nodes) allDifferentListNodes.add(node);
    allDifferentLists.push([...list.members]);
  }
  for (const members of allDifferentLists) {
    for (const member of members) individualOf(member);
    for (const [position, first] of members.entries()) {
      for (const second of members.slice(position + 1)) {
        individualOf(first).differentFrom.add(second);
        individualOf(second).differentFrom.add(first);
      }
    }
  }
  for (const index of allDifferentListIndices) consumed.add(index);
  for (const [index, triple] of triples.entries()) {
    if (
      allDifferentUsed.has(triple.subject) &&
      triple.predicate === RDF_TYPE &&
      triple.object === OWL_ALL_DIFFERENT
    ) {
      consumed.add(index);
    } else if (
      allDifferentListNodes.has(triple.subject) &&
      (triple.predicate === RDF_FIRST || triple.predicate === RDF_REST)
    ) {
      consumed.add(index);
    }
  }
  // Negative property assertions: an `owl:NegativePropertyAssertion` node naming a source
  // individual, a surviving property and either a target individual (`prp-npa1`) or a target
  // literal (`owl:targetValue`, `prp-npa2`) denies that assertion; an object target declares both
  // individuals, a literal target declares the source. A node with both targets, a missing
  // component, an entity end, a non-literal target value or a property of the wrong kind stays
  // out of the document and its triples stay counted in `ignored`.
  const negativeNodes = new Set<string>();
  for (const triple of triples) {
    if (triple.predicate === RDF_TYPE && triple.object === OWL_NEGATIVE_PROPERTY_ASSERTION) {
      negativeNodes.add(triple.subject);
    }
  }
  type NegativeDraft = {
    source?: string;
    property?: string;
    target?: string;
    literal?: ImportedLiteralTerm;
    hasTargetIndividual: boolean;
    hasTargetValue: boolean;
    readonly indices: number[];
  };
  const negativeDrafts = new Map<string, NegativeDraft>();
  for (const node of [...negativeNodes].sort(codePointCompare)) {
    negativeDrafts.set(node, {
      hasTargetIndividual: false,
      hasTargetValue: false,
      indices: [],
    });
  }
  for (const [index, triple] of triples.entries()) {
    if (!negativeNodes.has(triple.subject)) continue;
    const structural =
      triple.predicate === OWL_SOURCE_INDIVIDUAL ||
      triple.predicate === OWL_ASSERTION_PROPERTY ||
      triple.predicate === OWL_TARGET_INDIVIDUAL ||
      triple.predicate === OWL_TARGET_VALUE ||
      (triple.predicate === RDF_TYPE && triple.object === OWL_NEGATIVE_PROPERTY_ASSERTION);
    if (!structural) continue;
    const draft = negativeDrafts.get(triple.subject) as NegativeDraft;
    draft.indices.push(index);
    if (triple.predicate === RDF_TYPE) continue;
    if (triple.predicate === OWL_TARGET_VALUE) {
      draft.hasTargetValue = true;
      if (triple.objectKind === 'literal') draft.literal = literalTermOf(triple);
      continue;
    }
    if (triple.predicate === OWL_TARGET_INDIVIDUAL) {
      draft.hasTargetIndividual = true;
      if (triple.objectKind === 'iri' && isNamed(triple.object)) draft.target = triple.object;
      continue;
    }
    if (triple.objectKind !== 'iri' || !isNamed(triple.object)) continue;
    if (triple.predicate === OWL_SOURCE_INDIVIDUAL) draft.source = triple.object;
    else draft.property = triple.object;
  }
  const negativeAssertions: ImportedNegativeAssertion[] = [];
  const negativeKeys = new Set<string>();
  const negativeLiteralAssertions: ImportedNegativeLiteralAssertion[] = [];
  const negativeLiteralKeys = new Set<string>();
  for (const draft of negativeDrafts.values()) {
    if (draft.source === undefined || draft.property === undefined) continue;
    if (draft.hasTargetIndividual === draft.hasTargetValue) continue;
    if (draft.hasTargetIndividual) {
      if (draft.target === undefined) continue;
      if (propertyKinds.get(draft.property) !== 'object') continue;
      if (!survivingProperties.has(draft.property)) continue;
      if (isEntity(draft.source) || isEntity(draft.target)) continue;
      for (const index of draft.indices) consumed.add(index);
      individualOf(draft.source);
      individualOf(draft.target);
      const key = `${draft.source}\u0000${draft.property}\u0000${draft.target}`;
      if (negativeKeys.has(key)) continue;
      negativeKeys.add(key);
      negativeAssertions.push({
        source: draft.source,
        property: draft.property,
        target: draft.target,
      });
      continue;
    }
    if (draft.literal === undefined) continue;
    if (propertyKinds.get(draft.property) !== 'datatype') continue;
    if (!survivingProperties.has(draft.property)) continue;
    if (isEntity(draft.source)) continue;
    for (const index of draft.indices) consumed.add(index);
    individualOf(draft.source);
    const key = `${draft.source}\u0000${draft.property}\u0000${draft.literal.value}\u0000${draft.literal.datatype ?? ''}\u0000${draft.literal.language ?? ''}`;
    if (negativeLiteralKeys.has(key)) continue;
    negativeLiteralKeys.add(key);
    negativeLiteralAssertions.push({
      source: draft.source,
      property: draft.property,
      ...draft.literal,
    });
  }
  negativeAssertions.sort(
    (left, right) =>
      codePointCompare(left.source, right.source) ||
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.target, right.target),
  );
  negativeLiteralAssertions.sort(
    (left, right) =>
      codePointCompare(left.source, right.source) ||
      codePointCompare(left.property, right.property) ||
      codePointCompare(left.value, right.value) ||
      codePointCompare(left.datatype ?? '', right.datatype ?? '') ||
      codePointCompare(left.language ?? '', right.language ?? ''),
  );
  // A hasValue restriction declares the individual it names, exactly as a fact or a type does.
  for (const restriction of restrictions) {
    if (restriction.kind === 'hasValue' && restriction.value !== undefined) {
      individualOf(restriction.value);
    }
  }
  const individuals: ImportedIndividual[] = [...individualsById.keys()]
    .sort(codePointCompare)
    .map((id) => {
      const entry = individualsById.get(id) as IndividualDraft;
      const facts: { readonly property: string; readonly object: string }[] = [];
      for (const property of [...entry.facts.keys()].sort(codePointCompare)) {
        for (const object of [...(entry.facts.get(property) as Set<string>)].sort(
          codePointCompare,
        )) {
          facts.push({ property, object });
        }
      }
      const literalFacts = [...entry.literalFacts.values()].sort(
        (left, right) =>
          codePointCompare(left.property, right.property) ||
          codePointCompare(left.value, right.value) ||
          codePointCompare(left.datatype ?? '', right.datatype ?? '') ||
          codePointCompare(left.language ?? '', right.language ?? ''),
      );
      return {
        id,
        ...(entry.types.size === 0 ? {} : { types: [...entry.types].sort(codePointCompare) }),
        ...(facts.length === 0 ? {} : { facts }),
        ...(literalFacts.length === 0 ? {} : { literalFacts }),
        ...(entry.sameAs.size === 0 ? {} : { sameAs: [...entry.sameAs].sort(codePointCompare) }),
        ...(entry.differentFrom.size === 0
          ? {}
          : { differentFrom: [...entry.differentFrom].sort(codePointCompare) }),
      };
    });
  let ignored = 0;
  for (const [index, triple] of triples.entries()) {
    if (consumed.has(index)) continue;
    if (isDisjointListTriple(triple, listNodes, OWL_ALL_DISJOINT_CLASSES)) continue;
    if (isDisjointListTriple(triple, propertyDisjointListNodes, OWL_ALL_DISJOINT_PROPERTIES)) {
      continue;
    }
    if (consumedExpressionTriples.has(expressionTripleKey(triple))) continue;
    if (
      chainListNodes.has(triple.subject) &&
      (triple.predicate === RDF_FIRST || triple.predicate === RDF_REST)
    ) {
      continue;
    }
    if (
      keyListNodes.has(triple.subject) &&
      (triple.predicate === RDF_FIRST || triple.predicate === RDF_REST)
    ) {
      continue;
    }
    if (
      oneOfListNodes.has(triple.subject) &&
      (triple.predicate === RDF_FIRST || triple.predicate === RDF_REST)
    ) {
      continue;
    }
    ignored += 1;
  }
  return {
    ok: true,
    formatId: chunks.formatId,
    triples: triples.length,
    ignored,
    droppedProperties,
    expressions: expressions.length,
    restrictions: restrictions.length,
    individuals: individuals.length,
    document: {
      id: ontologyIdOf(ontologyIri, fileName),
      classes,
      ...(expressions.length === 0 ? {} : { expressions }),
      ...(restrictions.length === 0 ? {} : { restrictions }),
      properties,
      ...(individuals.length === 0 ? {} : { individuals }),
      ...(negativeAssertions.length === 0 ? {} : { negativeAssertions }),
      ...(negativeLiteralAssertions.length === 0 ? {} : { negativeLiteralAssertions }),
    },
  };
}
