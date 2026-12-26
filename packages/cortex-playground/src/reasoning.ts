/**
 * Ontology reasoning: the subclass closure, inherited properties and model warnings a portal shows.
 *
 * ## What this is and what it deliberately is not
 *
 * A portal over a knowledge graph has to answer three structural questions a reader can check by
 * hand: what is this class a subclass of, which properties apply to it, and where does the model
 * contradict itself or point outside itself. This module answers exactly those three from a single
 * ontology document and nothing else — no external reasoner, no model call, no clock. Under the
 * RDFS reading (RDFS 1.1 §3.4) `subClassOf` is transitive, so a class's ancestors are the
 * transitive closure of its stated parents, itself excluded; a property's `domain` licenses its use
 * on that class or any ancestor of it (the same licence `cortex-core`'s `traverseTyped` enforces at
 * a hop), so a class inherits the properties declared for its ancestors.
 *
 * ## How the three warnings are drawn
 *
 * A subclass cycle (`A subClassOf B`, `B subClassOf A`) is a modelling defect, not a reason to
 * refuse the document: every class on a cycle reaches itself through its parents, which is exactly
 * the predicate reported in `cyclic` while the closure still terminates. A reference to a class the
 * document does not declare (`subClassOf`, a property `domain`, an object property's `range`) is
 * recorded in `undeclared` — the model is open at that point, and a view that hid it would present
 * an incomplete model as a complete one. Datatype property ranges are XSD datatypes, not classes, so
 * they are never counted as undeclared class references.
 *
 * ## Determinism
 *
 * Classes and properties are sorted by code point, and so are every ancestor list, inherited
 * property list and warning list, so the same document always produces the same reading regardless
 * of the order the classes or parents were written in. `links` is the number of closure edges
 * (the sum of every class's ancestor count), including the edges contributed by a cycle.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

/** One class with its inferred ancestors and the properties it inherits. */
export type ReasoningClass = {
  readonly id: string;
  /** Transitive `subClassOf` ancestors, excluding the class itself, sorted by code point. */
  readonly ancestors: readonly string[];
  /** Property ids whose domain is the class or one of its ancestors, sorted by code point. */
  readonly inherited: readonly string[];
};

/** One property as the reasoning reading carries it, copied from the document. */
export type ReasoningProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
};

/** The reasoning reading of one ontology document. */
export type OntologyReasoning = {
  readonly id: string;
  /** Every declared class, sorted by code point. */
  readonly classes: readonly ReasoningClass[];
  /** Every declared property, sorted by code point. */
  readonly properties: readonly ReasoningProperty[];
  /** Referenced class ids the document does not declare, sorted by code point. */
  readonly undeclared: readonly string[];
  /** Classes that reach themselves through `subClassOf`, sorted by code point. */
  readonly cyclic: readonly string[];
  /** The number of closure edges: the sum of every class's ancestor count. */
  readonly links: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

type CheckedClass = { readonly id: string; readonly parents: readonly string[] };

function checkClass(raw: unknown): CheckedClass {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every class to carry a non-blank id');
  }
  const rawParents = raw['subClassOf'];
  if (rawParents === undefined) return { id: raw['id'], parents: [] };
  if (!Array.isArray(rawParents) || rawParents.some((parent) => !isNonBlankString(parent))) {
    throw new Error('reasonOntology needs subClassOf to be an array of non-blank class ids');
  }
  return { id: raw['id'], parents: rawParents as readonly string[] };
}

function checkProperty(raw: unknown): ReasoningProperty {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every property to carry a non-blank id');
  }
  const kind = raw['kind'];
  if (kind !== 'object' && kind !== 'datatype') {
    throw new Error('reasonOntology needs every property kind to be object or datatype');
  }
  const domain = raw['domain'];
  const range = raw['range'];
  if (!isNonBlankString(domain) || !isNonBlankString(range)) {
    throw new Error('reasonOntology needs every property to carry a non-blank domain and range');
  }
  return Object.freeze({ id: raw['id'], kind, domain, range });
}

/**
 * Reason over one ontology document: subclass closure, inherited properties and model warnings.
 *
 * Throws a named error for a malformed document (wrong shapes, blank ids, unknown property kind,
 * duplicate class or property id); a well-formed document always produces a reading, including one
 * with cycles or undeclared references, which are reported rather than refused.
 */
export function reasonOntology(document: unknown): OntologyReasoning {
  if (!isRecord(document)) {
    throw new Error('reasonOntology needs an ontology document object');
  }
  const id = document['id'];
  if (!isNonBlankString(id)) {
    throw new Error('reasonOntology needs the ontology id as a non-blank string');
  }
  const rawClasses = document['classes'];
  if (!Array.isArray(rawClasses)) throw new Error('reasonOntology needs classes as an array');
  const rawProperties = document['properties'];
  if (!Array.isArray(rawProperties)) throw new Error('reasonOntology needs properties as an array');

  const declared = new Set<string>();
  const parentsOf = new Map<string, readonly string[]>();
  for (const raw of rawClasses) {
    const checked = checkClass(raw);
    if (declared.has(checked.id)) {
      throw new Error(`reasonOntology received duplicate class id "${checked.id}"`);
    }
    declared.add(checked.id);
    parentsOf.set(checked.id, checked.parents);
  }

  const propertyIds = new Set<string>();
  const properties: ReasoningProperty[] = [];
  for (const raw of rawProperties) {
    const property = checkProperty(raw);
    if (propertyIds.has(property.id)) {
      throw new Error(`reasonOntology received duplicate property id "${property.id}"`);
    }
    propertyIds.add(property.id);
    properties.push(property);
  }
  properties.sort((left, right) => codePointCompare(left.id, right.id));

  const cyclic = new Set<string>();

  /** Every ancestor of a declared class, self excluded; records the class when it reaches itself. */
  const ancestorsOf = (start: string): ReadonlySet<string> => {
    const seen = new Set<string>();
    const stack = [...(parentsOf.get(start) as readonly string[])];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      if (current === start) {
        cyclic.add(start);
        continue;
      }
      if (seen.has(current)) continue;
      seen.add(current);
      for (const parent of parentsOf.get(current) ?? []) stack.push(parent);
    }
    return seen;
  };

  const classes: ReasoningClass[] = [...declared].sort(codePointCompare).map((classId) => {
    const ancestors = ancestorsOf(classId);
    const inherited = properties
      .filter((property) => property.domain === classId || ancestors.has(property.domain))
      .map((property) => property.id);
    return Object.freeze({
      id: classId,
      ancestors: Object.freeze([...ancestors].sort(codePointCompare)),
      inherited: Object.freeze(inherited),
    });
  });

  const referenced = new Set<string>();
  for (const entry of classes) {
    for (const ancestor of entry.ancestors) {
      if (!declared.has(ancestor)) referenced.add(ancestor);
    }
  }
  for (const property of properties) {
    if (!declared.has(property.domain)) referenced.add(property.domain);
    if (property.kind === 'object' && !declared.has(property.range)) referenced.add(property.range);
  }

  const links = classes.reduce((total, entry) => total + entry.ancestors.length, 0);
  return Object.freeze({
    id,
    classes: Object.freeze(classes),
    properties: Object.freeze(properties),
    undeclared: Object.freeze([...referenced].sort(codePointCompare)),
    cyclic: Object.freeze([...cyclic].sort(codePointCompare)),
    links,
  });
}
