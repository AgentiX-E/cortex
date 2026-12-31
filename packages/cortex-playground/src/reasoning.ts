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
 * ## The three OWL axioms read on top of the tree
 *
 * Three OWL 2 axioms make the answer richer without making the module a reasoner:
 *
 * 1. `equivalentClass` between named classes merges them into one class for every calculation —
 *    they share ancestors, inherited properties and disjointness — while `equivalents` names the
 *    other members of the group so the merge is visible rather than silent. A merge is not a cycle:
 *    the cycle predicate runs on the quotient graph of groups, so two equivalent classes that each
 *    state no parents are not reported as a loop while their parents' parents are.
 * 2. `subPropertyOf` between properties narrows the domain licence rather than widening it: using
 *    a sub-property entails using every super-property (OWL 2 RL `prp-spo1`), so a class inherits
 *    a property only when the property's own domain and every declared super-property domain hold
 *    for that class — the stated domain of the property and every stated domain above it are all
 *    in the class's closure. The transitive super-property list is reported as `superProperties`,
 *    so a reader can see which statements produced the licence.
 * 3. `disjointWith` between named classes contradicts any class whose closure (itself, its
 *    equivalent group and its ancestors) contains both ends — an unsatisfiable class. A disjoint
 *    class with itself is the same rule with both ends equal.
 *
 * ## How the warnings are drawn
 *
 * A subclass cycle (`A subClassOf B`, `B subClassOf A`) is a modelling defect, not a reason to
 * refuse the document: every class on a cycle reaches itself through its parents, which is exactly
 * the predicate reported in `cyclic` while the closure still terminates. A class that states
 * itself as its own parent (`A subClassOf A`) is reported the same way even though the quotient
 * edge is dropped from the ancestor walk. A reference to a class the document does not declare
 * (`subClassOf`, `equivalentClass`, `disjointWith`, a property `domain`, an object property's
 * `range`) is recorded in `undeclared` — the model is open at that point, and a view that hid it
 * would present an incomplete model as a complete one. Datatype property ranges are XSD datatypes,
 * not classes, so they are never counted as undeclared class references.
 *
 * ## Determinism
 *
 * Classes and properties are sorted by code point, and so are every ancestor list, inherited
 * property list, equivalent list, super-property list and warning list, so the same document
 * always produces the same reading regardless of the order the classes, parents or axioms were
 * written in. Equivalence groups take the smallest code point as their root, which makes every
 * group-derived answer independent of which class was named first. `links` is the number of
 * closure edges (the sum of every class's ancestor count), including the edges contributed by a
 * cycle.
 */

import { codePointCompare } from '@agentix-e/cortex-core/ontology';

/** One class with its inferred ancestors, inherited properties and equivalent classes. */
export type ReasoningClass = {
  readonly id: string;
  /** Transitive `subClassOf` ancestors, excluding the class and its equivalent group. */
  readonly ancestors: readonly string[];
  /** Property ids whose domain is the class or one of its ancestors, sorted by code point. */
  readonly inherited: readonly string[];
  /** The other declared or referenced classes equivalent to this one, sorted by code point. */
  readonly equivalents: readonly string[];
};

/** One property as the reasoning reading carries it, with its transitive super-properties. */
export type ReasoningProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
  /** Transitive `subPropertyOf` ancestors, excluding the property itself, sorted by code point. */
  readonly superProperties: readonly string[];
};

/** One unsatisfiable class: both ends of a `disjointWith` pair lie inside its closure. */
export type ReasoningContradiction = {
  readonly class: string;
  /** The two disjoint classes, sorted by code point; both equal for a self-disjoint class. */
  readonly disjoint: readonly [string, string];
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
  /** Unsatisfiable classes and the disjoint pair that makes them so, sorted by class then pair. */
  readonly contradictions: readonly ReasoningContradiction[];
  /** The number of closure edges: the sum of every class's ancestor count. */
  readonly links: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Read an optional list of non-blank ids; the field's own name and noun go into the refusal. */
function checkIdList(value: unknown, field: string, noun: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => !isNonBlankString(item))) {
    throw new Error(`reasonOntology needs ${field} to be an array of non-blank ${noun} ids`);
  }
  return value as readonly string[];
}

type CheckedClass = {
  readonly id: string;
  readonly parents: readonly string[];
  readonly equivalents: readonly string[];
  readonly disjoint: readonly string[];
};

function checkClass(raw: unknown): CheckedClass {
  if (!isRecord(raw) || !isNonBlankString(raw['id'])) {
    throw new Error('reasonOntology needs every class to carry a non-blank id');
  }
  return {
    id: raw['id'],
    parents: checkIdList(raw['subClassOf'], 'subClassOf', 'class'),
    equivalents: checkIdList(raw['equivalentClass'], 'equivalentClass', 'class'),
    disjoint: checkIdList(raw['disjointWith'], 'disjointWith', 'class'),
  };
}

type CheckedProperty = {
  readonly id: string;
  readonly kind: 'object' | 'datatype';
  readonly domain: string;
  readonly range: string;
  readonly parents: readonly string[];
};

function checkProperty(raw: unknown): CheckedProperty {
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
  return {
    id: raw['id'],
    kind,
    domain,
    range,
    parents: checkIdList(raw['subPropertyOf'], 'subPropertyOf', 'property'),
  };
}

/**
 * The equivalence partition of every class id the document mentions, declared or referenced.
 *
 * The union-find keeps the smallest code point as a group's root: the representative is then a
 * function of the set of ids, not of the order the axioms were read in. Members carry every id
 * that took part, including referenced classes that were never declared, because a referenced id
 * in an equivalence group is a class reference the reading has to report.
 */
function equivalenceGroups(classes: readonly CheckedClass[]): {
  readonly groupOf: (id: string) => string;
  readonly members: ReadonlyMap<string, readonly string[]>;
} {
  const parent = new Map<string, string>();
  const node = (id: string): void => {
    if (!parent.has(id)) parent.set(id, id);
  };
  const find = (id: string): string => {
    node(id);
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    let cursor = id;
    while (cursor !== root) {
      const next = parent.get(cursor) as string;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a === b) return;
    if (codePointCompare(a, b) <= 0) parent.set(b, a);
    else parent.set(a, b);
  };
  for (const entry of classes) {
    node(entry.id);
    for (const parentId of entry.parents) node(parentId);
    for (const equivalent of entry.equivalents) {
      node(equivalent);
      union(entry.id, equivalent);
    }
  }
  const members = new Map<string, string[]>();
  for (const id of parent.keys()) {
    const root = find(id);
    const list = members.get(root);
    if (list === undefined) members.set(root, [id]);
    else list.push(id);
  }
  for (const list of members.values()) list.sort(codePointCompare);
  return { groupOf: find, members };
}

/**
 * Reason over one ontology document: subclass closure, inherited properties, equivalent classes,
 * disjoint contradictions and model warnings.
 *
 * Throws a named error for a malformed document (wrong shapes, blank ids, unknown property kind,
 * duplicate class or property id); a well-formed document always produces a reading, including one
 * with cycles, contradictions or undeclared references, which are reported rather than refused.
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
  const checkedClasses: CheckedClass[] = [];
  for (const raw of rawClasses) {
    const checked = checkClass(raw);
    if (declared.has(checked.id)) {
      throw new Error(`reasonOntology received duplicate class id "${checked.id}"`);
    }
    declared.add(checked.id);
    checkedClasses.push(checked);
  }

  const checkedById = new Map<string, CheckedProperty>();
  for (const raw of rawProperties) {
    const property = checkProperty(raw);
    if (checkedById.has(property.id)) {
      throw new Error(`reasonOntology received duplicate property id "${property.id}"`);
    }
    checkedById.set(property.id, property);
  }

  // Equivalence groups: every class-level answer is computed on groups, never on a raw id.
  const { groupOf, members } = equivalenceGroups(checkedClasses);
  const parentsOfGroup = new Map<string, Set<string>>();
  const selfParent = new Set<string>();
  for (const entry of checkedClasses) {
    const group = groupOf(entry.id);
    for (const parentId of entry.parents) {
      if (parentId === entry.id) selfParent.add(entry.id);
      const parentGroup = groupOf(parentId);
      if (parentGroup === group) continue;
      const set = parentsOfGroup.get(group);
      if (set === undefined) parentsOfGroup.set(group, new Set([parentGroup]));
      else set.add(parentGroup);
    }
  }

  /**
   * The members of one group: every id that took part registered a group, so a group that came
   * from the partition is never absent and the lookup needs no fallback.
   */
  const membersOfGroup = (group: string): readonly string[] =>
    members.get(group) as readonly string[];

  /** Every member of every group reachable from `start`, excluding the start group itself. */
  const ancestorsOfGroup = (start: string): ReadonlySet<string> => {
    const seen = new Set<string>([start]);
    const found = new Set<string>();
    const stack = [...(parentsOfGroup.get(start) ?? [])];
    while (stack.length > 0) {
      const group = stack.pop() as string;
      if (seen.has(group)) continue;
      seen.add(group);
      for (const member of membersOfGroup(group)) found.add(member);
      for (const parent of parentsOfGroup.get(group) ?? []) stack.push(parent);
    }
    return found;
  };

  /** Whether the quotient graph has a path of length at least one from `start` back to itself. */
  const groupIsCyclic = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(parentsOfGroup.get(start) ?? [])];
    while (stack.length > 0) {
      const group = stack.pop() as string;
      if (group === start) return true;
      if (seen.has(group)) continue;
      seen.add(group);
      for (const parent of parentsOfGroup.get(group) ?? []) stack.push(parent);
    }
    return false;
  };

  /** Transitive `subPropertyOf` closure of one property, itself excluded. */
  const superPropertiesOf = (propertyId: string): ReadonlySet<string> => {
    const seen = new Set<string>();
    const stack = [...(checkedById.get(propertyId) as CheckedProperty).parents];
    while (stack.length > 0) {
      const parent = stack.pop() as string;
      if (seen.has(parent)) continue;
      seen.add(parent);
      for (const next of checkedById.get(parent)?.parents ?? []) stack.push(next);
    }
    seen.delete(propertyId);
    return seen;
  };

  const properties: ReasoningProperty[] = [...checkedById.values()]
    .sort((left, right) => codePointCompare(left.id, right.id))
    .map((property) =>
      Object.freeze({
        id: property.id,
        kind: property.kind,
        domain: property.domain,
        range: property.range,
        superProperties: Object.freeze([...superPropertiesOf(property.id)].sort(codePointCompare)),
      }),
    );

  const sortedClasses = [...checkedClasses].sort((left, right) =>
    codePointCompare(left.id, right.id),
  );
  const cyclic: string[] = [];
  /** The closure of one declared class: itself, its equivalent group and every ancestor. */
  const closures = new Map<string, ReadonlySet<string>>();
  for (const entry of sortedClasses) {
    const group = groupOf(entry.id);
    if (groupIsCyclic(group) || selfParent.has(entry.id)) cyclic.push(entry.id);
    const closure = new Set<string>(membersOfGroup(group));
    for (const ancestor of ancestorsOfGroup(group)) closure.add(ancestor);
    closures.set(entry.id, closure);
  }

  const classes: ReasoningClass[] = sortedClasses.map((entry) => {
    const closure = closures.get(entry.id) as ReadonlySet<string>;
    const ancestors = [...ancestorsOfGroup(groupOf(entry.id))].sort(codePointCompare);
    const equivalents = [...membersOfGroup(groupOf(entry.id))]
      .filter((member) => member !== entry.id)
      .sort(codePointCompare);
    const inherited = properties
      .filter((property) => {
        if (!closure.has(property.domain)) return false;
        return property.superProperties.every((superId) => {
          const parent = checkedById.get(superId);
          return parent === undefined || closure.has(parent.domain);
        });
      })
      .map((property) => property.id);
    return Object.freeze({
      id: entry.id,
      ancestors: Object.freeze(ancestors),
      inherited: Object.freeze(inherited),
      equivalents: Object.freeze(equivalents),
    });
  });

  const referenced = new Set<string>();
  for (const entry of sortedClasses) {
    for (const member of membersOfGroup(groupOf(entry.id))) {
      if (member !== entry.id && !declared.has(member)) referenced.add(member);
    }
    for (const ancestor of ancestorsOfGroup(groupOf(entry.id))) {
      if (!declared.has(ancestor)) referenced.add(ancestor);
    }
    for (const other of entry.disjoint) {
      if (!declared.has(other)) referenced.add(other);
    }
  }
  for (const property of properties) {
    if (!declared.has(property.domain)) referenced.add(property.domain);
    if (property.kind === 'object' && !declared.has(property.range)) {
      referenced.add(property.range);
    }
  }

  const disjointPairs: [string, string][] = [];
  const seenPairs = new Set<string>();
  for (const entry of sortedClasses) {
    for (const other of entry.disjoint) {
      const [first, second] =
        codePointCompare(entry.id, other) <= 0 ? [entry.id, other] : [other, entry.id];
      const key = `${first}\u0000${second}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      disjointPairs.push([first, second]);
    }
  }
  disjointPairs.sort(
    (left, right) => codePointCompare(left[0], right[0]) || codePointCompare(left[1], right[1]),
  );
  const contradictions: ReasoningContradiction[] = [];
  for (const entry of sortedClasses) {
    const closure = closures.get(entry.id) as ReadonlySet<string>;
    for (const [first, second] of disjointPairs) {
      if (closure.has(first) && closure.has(second)) {
        contradictions.push(
          Object.freeze({
            class: entry.id,
            disjoint: Object.freeze([first, second]) as readonly [string, string],
          }),
        );
      }
    }
  }

  const links = classes.reduce((total, entry) => total + entry.ancestors.length, 0);
  return Object.freeze({
    id,
    classes: Object.freeze(classes),
    properties: Object.freeze(properties),
    undeclared: Object.freeze([...referenced].sort(codePointCompare)),
    cyclic: Object.freeze(cyclic.sort(codePointCompare)),
    contradictions: Object.freeze(contradictions),
    links,
  });
}
