/**
 * Ontology evolution as a value: a patch, its refusals, and a merge that cannot move a lock.
 *
 * ## The question this module answers
 *
 * An agent that learns changes the ontology it reasons with. The dangerous part is not the change;
 * it is that a change is *authored against a version*, and the version is almost never the one the
 * change lands on. Between reading the document and writing the patch, another proposal can publish.
 * A patch applied to a base it was not written against does not fail loudly -- it applies, silently
 * re-adding a class someone deleted or reverting a label someone fixed -- and the next validation
 * run reports the damage against whichever change came second.
 *
 * So an `OntologyPatch` carries the **fingerprint of the document it was authored against**, and
 * `applyPatch` refuses when the document's fingerprint is not that one. Two authors on one base is
 * therefore a refusal for the second, not a merge: `approval.ts` owns the merge, because a merge is a
 * decision and a decision has voters and a log.
 *
 * ## Five guarantees, and the failure each is aimed at
 *
 * | row | guarantee | failure it prevents |
 * | --- | --- | --- |
 * | `O-10` | a patch on another base is refused with a reason code | silent re-application of a stale proposal |
 * | `O-74` | a patch may only touch the blocks it is scoped to | a "rename this class" patch that also drops a property |
 * | `O-76` | a locked entity is byte-identical after any merge | an agent editing the definition a human pinned |
 * | `O-77` | a changed source fingerprint marks a draft stale | publishing a draft learned from a corpus that moved |
 * | `O-79` | a non-empty diff cannot apply unconfirmed | an agent applying what a reviewer never saw |
 *
 * ## The check order, and why it is asserted
 *
 * base → confirmation → scope → applicability → result validity. Each earlier check makes the later
 * one's message wrong if it is skipped: telling an operator to confirm a diff computed against a
 * document they do not have is worse than telling them the base moved. `ontology-patch.test.ts`
 * asserts the precedence with a patch that fails two checks at once.
 *
 * ## Why the result is validated rather than the ops
 *
 * An op list can be individually legal and jointly broken: remove the range class, then repoint the
 * property at it. Each op names an entity that exists at the moment it runs. Only the *result* can be
 * asked whether every object property still names a class that the document has -- which matters
 * because `compileOntology` drops such a property from the shapes with no error, and a dropped shape
 * is a constraint that stops being checked while every test still passes.
 */

import { canonicalJson } from './canonical.js';
import {
  compileOntology,
  type OntologyClass,
  type OntologyDocument,
  type OntologyProperty,
} from './projection.js';
import { codePointCompare } from './terms.js';

/** One change to a document. The same union is the diff vocabulary and the patch vocabulary. */
export type OntologyChange =
  | { readonly kind: 'class-added'; readonly class: OntologyClass }
  | { readonly kind: 'class-removed'; readonly id: string }
  | { readonly kind: 'class-relabelled'; readonly id: string; readonly label: string | null }
  | { readonly kind: 'superclass-set'; readonly id: string; readonly subClassOf: readonly string[] }
  | { readonly kind: 'property-added'; readonly property: OntologyProperty }
  | { readonly kind: 'property-removed'; readonly id: string }
  | { readonly kind: 'property-replaced'; readonly property: OntologyProperty };

/**
 * A patch. `base` is the fingerprint of the document the author was reading.
 *
 * It is a fingerprint and not a document id on purpose: an id says which model, and says nothing
 * about which version of it, which is the only question the check needs to answer.
 */
export type OntologyPatch = {
  readonly id: string;
  readonly base: string;
  readonly ops: readonly OntologyChange[];
};

/** The blocks a patch may touch. Empty means nothing may be touched, not everything. */
export type PatchScope = { readonly blocks: readonly string[] };

/** Why a patch did not apply. Closed, so a caller cannot match on prose. */
export type PatchRefusal =
  | 'base-mismatch'
  | 'id-mismatch'
  | 'confirmation-required'
  | 'block-outside-scope'
  | 'duplicate-entity'
  | 'unknown-entity'
  | 'dangling-reference';

type PatchFailure = {
  readonly ok: false;
  readonly reason: PatchRefusal;
  /** Names the entity, field or fingerprint that decided it. A refusal with no subject is a shrug. */
  readonly detail: string;
  /** The block the refusal is about, when it is about one. */
  readonly block: string | null;
};

type PatchSuccess = {
  readonly ok: true;
  readonly document: OntologyDocument;
  /** The result's fingerprint. A caller that keeps the patch's base instead would refuse its own next patch. */
  readonly fingerprint: string;
  /** Every block the patch named, sorted and deduplicated. */
  readonly touched: readonly string[];
};

export type PatchResult = PatchSuccess | PatchFailure;

export type ApplyOptions = {
  readonly scope?: PatchScope;
  /** Must be `true` for a non-empty patch. Defaults to `false`, so the safe call is the short one. */
  readonly confirmed?: boolean;
};

function fail(reason: PatchRefusal, detail: string, block: string | null = null): PatchFailure {
  return { ok: false, reason, detail, block };
}

/** The block a change names: its subject, with its kind as the namespace. */
function blockOf(change: OntologyChange): string {
  switch (change.kind) {
    case 'class-added':
      return `class:${change.class.id}`;
    case 'property-added':
    case 'property-replaced':
      return `property:${change.property.id}`;
    case 'class-removed':
    case 'class-relabelled':
    case 'superclass-set':
      return `class:${change.id}`;
    case 'property-removed':
      return `property:${change.id}`;
  }
}

/** Every block a patch names, sorted by code point and deduplicated. */
export function touchBlocks(ops: readonly OntologyChange[]): readonly string[] {
  return [...new Set(ops.map(blockOf))].sort(codePointCompare);
}

/** The fingerprint of a document, computed the only way a fingerprint is computed here. */
function fingerprintOf(document: OntologyDocument): string {
  return compileOntology(document).fingerprint;
}

function sortedProperties(document: OntologyDocument): readonly OntologyProperty[] {
  return [...document.properties].sort((a, b) => codePointCompare(a.id, b.id));
}

/** A copy of an entry without one key, so a field this module does not know about survives an edit. */
function without<T extends object>(entry: T, key: keyof T): T {
  const copy = { ...entry } as Record<string, unknown>;
  delete copy[key as string];
  return copy as T;
}

function parentsOf(entry: OntologyClass): readonly string[] {
  return entry.subClassOf ?? [];
}

function sameParents(a: OntologyClass, b: OntologyClass): boolean {
  const left = [...parentsOf(a)].sort(codePointCompare);
  const right = [...parentsOf(b)].sort(codePointCompare);
  return canonicalJson(left) === canonicalJson(right);
}

function sameProperty(a: OntologyProperty, b: OntologyProperty): boolean {
  return (
    a.kind === b.kind &&
    a.domain === b.domain &&
    a.range === b.range &&
    (a.required ?? false) === (b.required ?? false) &&
    (a.maxCount ?? null) === (b.maxCount ?? null)
  );
}

/**
 * What changed between two documents, in a fixed order.
 *
 * Order is stated rather than inherited from map iteration: removed classes, added classes, then
 * relabels and superclass sets, then the same four groups for properties, each ordered by IRI. A
 * reviewer reads a diff top to bottom and a diff whose order depends on insertion order reads
 * differently on two machines.
 */
export function diffDocuments(
  from: OntologyDocument,
  to: OntologyDocument,
): readonly OntologyChange[] {
  const changes: OntologyChange[] = [];
  const beforeClasses = new Map(from.classes.map((entry) => [entry.id, entry]));
  const afterClasses = new Map(to.classes.map((entry) => [entry.id, entry]));
  const beforeProperties = new Map(from.properties.map((entry) => [entry.id, entry]));
  const afterProperties = new Map(to.properties.map((entry) => [entry.id, entry]));

  for (const id of [...beforeClasses.keys()].sort(codePointCompare)) {
    if (!afterClasses.has(id)) changes.push({ kind: 'class-removed', id });
  }
  for (const id of [...afterClasses.keys()].sort(codePointCompare)) {
    if (!beforeClasses.has(id)) changes.push({ kind: 'class-added', class: afterClasses.get(id)! });
  }
  for (const id of [...beforeClasses.keys()].sort(codePointCompare)) {
    const before = beforeClasses.get(id)!;
    const after = afterClasses.get(id);
    if (after === undefined) continue;
    if ((before.label ?? null) !== (after.label ?? null)) {
      changes.push({ kind: 'class-relabelled', id, label: after.label ?? null });
    }
  }
  for (const id of [...beforeClasses.keys()].sort(codePointCompare)) {
    const before = beforeClasses.get(id)!;
    const after = afterClasses.get(id);
    if (after === undefined) continue;
    if (!sameParents(before, after)) {
      changes.push({ kind: 'superclass-set', id, subClassOf: parentsOf(after) });
    }
  }
  for (const id of [...beforeProperties.keys()].sort(codePointCompare)) {
    if (!afterProperties.has(id)) changes.push({ kind: 'property-removed', id });
  }
  for (const id of [...afterProperties.keys()].sort(codePointCompare)) {
    if (!beforeProperties.has(id))
      changes.push({ kind: 'property-added', property: afterProperties.get(id)! });
  }
  for (const id of [...beforeProperties.keys()].sort(codePointCompare)) {
    const before = beforeProperties.get(id)!;
    const after = afterProperties.get(id);
    if (after !== undefined && !sameProperty(before, after)) {
      changes.push({ kind: 'property-replaced', property: after });
    }
  }
  return changes;
}

/**
 * Apply a patch, refusing rather than repairing.
 *
 * The five checks run in the documented order. Nothing here mutates its inputs: the working maps are
 * copies, which is what lets a caller hold the old document across a refusal.
 */
export function applyPatch(
  document: OntologyDocument,
  patch: OntologyPatch,
  options: ApplyOptions = {},
): PatchResult {
  const fingerprint = fingerprintOf(document);
  if (patch.base !== fingerprint) {
    return fail(
      'base-mismatch',
      `the patch was authored against ${patch.base}; this document is ${fingerprint}`,
    );
  }
  if (patch.ops.length > 0 && options.confirmed !== true) {
    const count = patch.ops.length;
    return fail(
      'confirmation-required',
      `the patch is ${count} change${count === 1 ? '' : 's'}; a diff nobody read cannot apply`,
    );
  }
  const touched = touchBlocks(patch.ops);
  if (options.scope !== undefined) {
    const allowed = new Set(options.scope.blocks);
    for (const block of touched) {
      if (!allowed.has(block)) {
        return fail(
          'block-outside-scope',
          `the patch touches ${block}, which is outside its scope`,
          block,
        );
      }
    }
  }
  const classes = new Map(document.classes.map((entry) => [entry.id, entry]));
  const properties = new Map(document.properties.map((entry) => [entry.id, entry]));
  for (const change of patch.ops) {
    switch (change.kind) {
      case 'class-added':
        if (classes.has(change.class.id)) {
          return fail('duplicate-entity', `${change.class.id} already exists`, blockOf(change));
        }
        classes.set(change.class.id, change.class);
        break;
      case 'class-removed':
        if (!classes.has(change.id)) {
          return fail('unknown-entity', `${change.id} does not exist`, blockOf(change));
        }
        classes.delete(change.id);
        break;
      case 'class-relabelled': {
        const existing = classes.get(change.id);
        if (existing === undefined) {
          return fail('unknown-entity', `${change.id} does not exist`, blockOf(change));
        }
        classes.set(
          change.id,
          change.label === null ? without(existing, 'label') : { ...existing, label: change.label },
        );
        break;
      }
      case 'superclass-set': {
        const existing = classes.get(change.id);
        if (existing === undefined) {
          return fail('unknown-entity', `${change.id} does not exist`, blockOf(change));
        }
        const ordered = [...change.subClassOf].sort(codePointCompare);
        // The key is omitted rather than set to `undefined` when the list is empty: an own property
        // whose value is `undefined` is invisible to `JSON.stringify` and fatal to `canonicalJson`,
        // so the document would fingerprint one way and refuse to be signed another.
        classes.set(
          change.id,
          ordered.length === 0
            ? without(existing, 'subClassOf')
            : { ...existing, subClassOf: ordered },
        );
        break;
      }
      case 'property-added':
        if (properties.has(change.property.id)) {
          return fail('duplicate-entity', `${change.property.id} already exists`, blockOf(change));
        }
        properties.set(change.property.id, change.property);
        break;
      case 'property-removed':
        if (!properties.has(change.id)) {
          return fail('unknown-entity', `${change.id} does not exist`, blockOf(change));
        }
        properties.delete(change.id);
        break;
      case 'property-replaced':
        if (!properties.has(change.property.id)) {
          return fail('unknown-entity', `${change.property.id} does not exist`, blockOf(change));
        }
        properties.set(change.property.id, change.property);
        break;
    }
  }
  const next: OntologyDocument = {
    id: document.id,
    classes: [...classes.values()].sort((a, b) => codePointCompare(a.id, b.id)),
    properties: [...properties.values()].sort((a, b) => codePointCompare(a.id, b.id)),
  };
  const dangling = danglingReference(next);
  if (dangling !== null) return fail('dangling-reference', dangling, null);
  return { ok: true, document: next, fingerprint: fingerprintOf(next), touched };
}

/**
 * The first property the compiler would silently drop, described.
 *
 * `domain` must be a class in the document or the property contributes no shape at all; `range` must
 * be a class only for an object property, because a datatype property's range is a datatype IRI.
 * `subClassOf` is deliberately not checked: the type documents it as possibly naming a class outside
 * the document, and an upper ontology is a legitimate parent.
 */
function danglingReference(document: OntologyDocument): string | null {
  const classes = new Set(document.classes.map((entry) => entry.id));
  for (const property of sortedProperties(document)) {
    if (!classes.has(property.domain)) {
      return `${property.id} has domain ${property.domain}, which is not a class in this document`;
    }
    if (property.kind === 'object' && !classes.has(property.range)) {
      return `${property.id} has range ${property.range}, which is not a class in this document`;
    }
  }
  return null;
}

/** A draft, and the source it was learned from. */
export type OntologyDraft = {
  readonly id: string;
  readonly sourceFingerprint: string;
  readonly document: OntologyDocument;
};

export type DraftState =
  | { readonly state: 'fresh' }
  | { readonly state: 'stale'; readonly was: string; readonly now: string };

/** Whether a draft still describes the source it was learned from (`O-77`). */
export function draftState(draft: OntologyDraft, currentSourceFingerprint: string): DraftState {
  if (draft.sourceFingerprint === currentSourceFingerprint) return { state: 'fresh' };
  return { state: 'stale', was: draft.sourceFingerprint, now: currentSourceFingerprint };
}

export type MergeResult =
  | { readonly ok: true; readonly document: OntologyDocument; readonly locked: readonly string[] }
  | PatchFailure;

export type MergeOptions = { readonly locked?: readonly string[] };

/**
 * Merge a draft over a base, keeping every locked entity exactly as the base has it (`O-76`).
 *
 * A lock is an override, not a veto: the merge still lands every unlocked change, which is what makes
 * it useful. An unlocked entity the draft deleted stays deleted, because a merge that cannot delete
 * cannot reflect a correction.
 *
 * A lock naming an entity the base does not have is refused rather than ignored. It would protect
 * nothing, and the operator who set it would believe otherwise -- the same defect as a gate that
 * passes because it was never wired.
 */
export function mergeDraft(
  base: OntologyDocument,
  draft: OntologyDocument,
  options: MergeOptions = {},
): MergeResult {
  if (draft.id !== base.id) {
    // Two model identities, one merged result. Merging them would produce a document that carries
    // the base's id and the draft's classes: a fingerprint nobody can attribute to either model.
    return fail('id-mismatch', `the draft is ${draft.id} and the base is ${base.id}`, null);
  }
  const locked = [...new Set(options.locked ?? [])].sort(codePointCompare);
  const baseClasses = new Map(base.classes.map((entry) => [entry.id, entry]));
  const baseProperties = new Map(base.properties.map((entry) => [entry.id, entry]));
  for (const id of locked) {
    if (!baseClasses.has(id) && !baseProperties.has(id)) {
      // `block` is null and not guessed: the namespace of the lock is exactly what is unknown,
      // because the entity is absent from both documents.
      return fail(
        'unknown-entity',
        `${id} is locked but exists in neither document, so the lock protects nothing`,
        null,
      );
    }
  }
  const lockedSet = new Set(locked);
  const classes = new Map<string, OntologyClass>();
  const drafts = new Map(draft.classes.map((entry) => [entry.id, entry]));
  for (const [id, entry] of drafts) {
    const pinned = lockedSet.has(id) ? baseClasses.get(id) : undefined;
    // A lock pins the base's version; a namespace mismatch leaves nothing to pin, and the draft's
    // version is what the merge has to work with.
    classes.set(id, pinned ?? entry);
  }
  // A lock outlives the draft: an entity the draft dropped is restored when it is locked, because a
  // pin that a later edit could delete is not a pin.
  for (const id of locked) {
    const pinned = baseClasses.get(id);
    if (pinned !== undefined && !classes.has(id)) classes.set(id, pinned);
  }
  const properties = new Map<string, OntologyProperty>();
  const draftProperties = new Map(draft.properties.map((entry) => [entry.id, entry]));
  for (const [id, entry] of draftProperties) {
    const pinned = lockedSet.has(id) ? baseProperties.get(id) : undefined;
    properties.set(id, pinned ?? entry);
  }
  for (const id of locked) {
    const pinned = baseProperties.get(id);
    if (pinned !== undefined && !properties.has(id)) properties.set(id, pinned);
  }
  return {
    ok: true,
    document: {
      id: base.id,
      classes: [...classes.values()].sort((a, b) => codePointCompare(a.id, b.id)),
      properties: [...properties.values()].sort((a, b) => codePointCompare(a.id, b.id)),
    },
    locked,
  };
}
