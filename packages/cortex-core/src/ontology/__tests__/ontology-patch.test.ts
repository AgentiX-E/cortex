/**
 * Evolution as a value: a patch, the conflict that refuses it, and the merge that cannot move a lock.
 *
 * The five rows this file tests (`O-10`, `O-74`, `O-76`, `O-77`, `O-79`) have one shape in common:
 * each is a guarantee about what **cannot** happen. A patch cannot apply to a base it was not
 * authored against; a patch cannot reach outside the blocks it is scoped to; a merge cannot alter a
 * locked entity; a draft cannot read as fresh after its source moved; a non-empty diff cannot apply
 * without a confirmation. A happy-path test would pass for an implementation that has none of them,
 * because on the happy path they are all invisible. So every case below is the refusal, and the
 * acceptance criterion is the reason code.
 *
 * The check order is asserted explicitly rather than left to the reader. A patch that is both
 * mis-based and unconfirmed must report `base-mismatch`: reporting the confirmation first would tell
 * an operator to confirm a diff that describes a document they do not have.
 */

import { describe, expect, it } from 'vitest';

import { compileOntology, type OntologyDocument } from '../projection.js';
import {
  applyPatch,
  diffDocuments,
  draftState,
  mergeDraft,
  touchBlocks,
  type OntologyDraft,
  type OntologyPatch,
} from '../patch.js';

const BASE: OntologyDocument = {
  id: 'https://example.test/kernel',
  classes: [
    { id: 'https://example.test/Service', label: 'Service' },
    { id: 'https://example.test/Host', label: 'Host' },
  ],
  properties: [
    {
      id: 'https://example.test/runsOn',
      kind: 'object',
      domain: 'https://example.test/Service',
      range: 'https://example.test/Host',
    },
  ],
};

const BASE_FINGERPRINT = compileOntology(BASE).fingerprint;

function patchOf(ops: OntologyPatch['ops'], base = BASE_FINGERPRINT): OntologyPatch {
  return { id: 'p-1', base, ops };
}

describe('base identity (O-10)', () => {
  it('refuses a patch authored against another document, with a reason code', () => {
    const result = applyPatch(
      BASE,
      patchOf([{ kind: 'class-removed', id: 'https://example.test/Host' }], 'sha256:other'),
    );
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ reason: 'base-mismatch', block: null });
    if (!result.ok) expect(result.detail).toContain('sha256:other');
  });

  it('refuses the second of two patches authored against the same base', () => {
    // This is the conflict a concurrent edit produces, and it is the reason the base is a
    // fingerprint rather than a document id: both authors had a real document, and only one of them
    // still has the document the patch describes.
    const first = patchOf([{ kind: 'class-added', class: { id: 'https://example.test/Tenant' } }]);
    const second = patchOf([
      { kind: 'class-relabelled', id: 'https://example.test/Host', label: 'Machine' },
    ]);
    const applied = applyPatch(BASE, first, { confirmed: true });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const conflict = applyPatch(applied.document, second, { confirmed: true });
    expect(conflict).toEqual({
      ok: false,
      reason: 'base-mismatch',
      detail: expect.stringContaining('the patch was authored against'),
      block: null,
    });
  });

  it('reports the base before anything else, even when the patch is also unconfirmed', () => {
    const result = applyPatch(
      BASE,
      patchOf([{ kind: 'class-removed', id: 'https://example.test/Host' }], 'nope'),
      {
        confirmed: false,
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('base-mismatch');
  });
});

describe('confirmation (O-79)', () => {
  it('refuses a non-empty diff applied without confirmation', () => {
    const result = applyPatch(
      BASE,
      patchOf([{ kind: 'class-added', class: { id: 'https://example.test/Tenant' } }]),
    );
    expect(result).toEqual({
      ok: false,
      reason: 'confirmation-required',
      detail: expect.stringContaining('1 change'),
      block: null,
    });
  });

  it('applies an empty patch without confirmation, because there is no diff to confirm', () => {
    const result = applyPatch(BASE, patchOf([]));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.touched).toEqual([]);
  });

  it('applies a confirmed patch and reports what it touched', () => {
    const result = applyPatch(
      BASE,
      patchOf([
        { kind: 'class-added', class: { id: 'https://example.test/Tenant', label: 'Tenant' } },
      ]),
      { confirmed: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.touched).toEqual(['class:https://example.test/Tenant']);
    expect(result.document.classes.map((entry) => entry.id)).toEqual([
      'https://example.test/Host',
      'https://example.test/Service',
      'https://example.test/Tenant',
    ]);
    // The fingerprint is the result's, not the patch's: a caller that stored the patch's base as
    // "the current version" would refuse its own next patch.
    expect(result.fingerprint).toBe(compileOntology(result.document).fingerprint);
    expect(result.fingerprint).not.toBe(BASE_FINGERPRINT);
  });

  it('is order-insensitive only where the document is: the same ops in two orders give one result', () => {
    const add: OntologyPatch['ops'] = [
      { kind: 'class-added', class: { id: 'https://example.test/A' } },
      { kind: 'class-added', class: { id: 'https://example.test/B' } },
    ];
    const forward = applyPatch(BASE, patchOf(add), { confirmed: true });
    const backward = applyPatch(BASE, patchOf([...add].reverse()), { confirmed: true });
    expect(forward.ok && backward.ok).toBe(true);
    if (!forward.ok || !backward.ok) return;
    expect(forward.fingerprint).toBe(backward.fingerprint);
  });
});

describe('block scope (O-74)', () => {
  it('refuses a patch that reaches outside the blocks it is scoped to', () => {
    const result = applyPatch(
      BASE,
      patchOf([
        { kind: 'class-added', class: { id: 'https://example.test/Tenant' } },
        { kind: 'property-removed', id: 'https://example.test/runsOn' },
      ]),
      { confirmed: true, scope: { blocks: ['class:https://example.test/Tenant'] } },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('block-outside-scope');
      // The block is named: "outside its scope" without naming which block is a message an operator
      // cannot act on.
      expect(result.block).toBe('property:https://example.test/runsOn');
    }
  });

  it('treats an empty scope as nothing may be touched, rather than everything', () => {
    const result = applyPatch(
      BASE,
      patchOf([{ kind: 'class-removed', id: 'https://example.test/Host' }]),
      {
        confirmed: true,
        scope: { blocks: [] },
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('block-outside-scope');
  });

  it('derives the touched blocks from the ops, sorted and deduplicated', () => {
    expect(
      touchBlocks([
        { kind: 'class-relabelled', id: 'b', label: 'B' },
        { kind: 'class-relabelled', id: 'a', label: 'A' },
        { kind: 'class-relabelled', id: 'b', label: 'B2' },
        { kind: 'property-removed', id: 'p' },
      ]),
    ).toEqual(['class:a', 'class:b', 'property:p']);
  });
});

describe('applicability', () => {
  it('refuses adding an entity that exists, instead of silently replacing it', () => {
    const result = applyPatch(
      BASE,
      patchOf([
        { kind: 'class-added', class: { id: 'https://example.test/Host', label: 'Other' } },
      ]),
      { confirmed: true },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('duplicate-entity');
      expect(result.block).toBe('class:https://example.test/Host');
    }
  });

  it('refuses removing or changing an entity that does not exist', () => {
    for (const op of [
      { kind: 'class-removed', id: 'https://example.test/absent' },
      { kind: 'class-relabelled', id: 'https://example.test/absent', label: 'x' },
      { kind: 'superclass-set', id: 'https://example.test/absent', subClassOf: [] },
      { kind: 'property-removed', id: 'https://example.test/absent' },
      {
        kind: 'property-replaced',
        property: {
          id: 'https://example.test/absent',
          kind: 'object',
          domain: 'https://example.test/Service',
          range: 'https://example.test/Host',
        },
      },
    ] as const) {
      const result = applyPatch(BASE, patchOf([op]), { confirmed: true });
      expect(result.ok, op.kind).toBe(false);
      if (!result.ok) expect(result.reason).toBe('unknown-entity');
    }
  });

  it('refuses a result whose property would be dropped by the compiler', () => {
    // `compileOntology` only emits a shape for a property whose `domain` names a class it has; a
    // property pointing at a class that is not there would disappear from the shapes with no error.
    const result = applyPatch(
      BASE,
      patchOf([
        { kind: 'class-removed', id: 'https://example.test/Host' },
        {
          kind: 'property-replaced',
          property: {
            id: 'https://example.test/runsOn',
            kind: 'object',
            domain: 'https://example.test/Service',
            range: 'https://example.test/Host',
          },
        },
      ]),
      { confirmed: true },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('dangling-reference');
      expect(result.detail).toContain('https://example.test/Host');
    }
  });

  it('allows a superclass outside the document, because the type says it may be outside', () => {
    // `OntologyClass.subClassOf` is documented as "by IRI and may name a class outside the document":
    // an upper ontology is a legitimate target. Refusing it would make the module stricter than the
    // model it patches.
    const result = applyPatch(
      BASE,
      patchOf([
        {
          kind: 'superclass-set',
          id: 'https://example.test/Service',
          subClassOf: ['https://schema.org/Thing'],
        },
      ]),
      { confirmed: true },
    );
    expect(result.ok).toBe(true);
  });
});

describe('diff (O-79) and the merge that keeps a lock (O-76)', () => {
  it('finds every kind of change, and nothing where the documents agree', () => {
    const changed: OntologyDocument = {
      id: BASE.id,
      classes: [
        { id: 'https://example.test/Service', label: 'Service' },
        { id: 'https://example.test/Tenant', label: 'Tenant' },
      ],
      properties: [
        {
          id: 'https://example.test/runsOn',
          kind: 'object',
          domain: 'https://example.test/Service',
          range: 'https://example.test/Service',
        },
        {
          id: 'https://example.test/count',
          kind: 'datatype',
          domain: 'https://example.test/Tenant',
          range: 'http://www.w3.org/2001/XMLSchema#integer',
        },
      ],
    };
    expect(diffDocuments(BASE, BASE)).toEqual([]);
    expect(diffDocuments(BASE, changed)).toEqual([
      { kind: 'class-removed', id: 'https://example.test/Host' },
      { kind: 'class-added', class: { id: 'https://example.test/Tenant', label: 'Tenant' } },
      { kind: 'property-added', property: changed.properties[1] },
      { kind: 'property-replaced', property: changed.properties[0] },
    ]);
  });

  it('keeps a locked entity byte-identical through a merge that changes it', () => {
    const draft: OntologyDocument = {
      id: BASE.id,
      classes: [
        { id: 'https://example.test/Service', label: 'Service (renamed by the agent)' },
        { id: 'https://example.test/Host', label: 'Host (renamed by the agent)' },
        { id: 'https://example.test/Tenant', label: 'Tenant' },
      ],
      properties: BASE.properties,
    };
    const merged = mergeDraft(BASE, draft, { locked: ['https://example.test/Service'] });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.locked).toEqual(['https://example.test/Service']);
    expect(
      merged.document.classes.find((entry) => entry.id === 'https://example.test/Service'),
    ).toEqual({ id: 'https://example.test/Service', label: 'Service' });
    // The unlocked change did land, so "locked" is a property of one entity and not a refusal to merge.
    expect(
      merged.document.classes.find((entry) => entry.id === 'https://example.test/Host'),
    ).toEqual({
      id: 'https://example.test/Host',
      label: 'Host (renamed by the agent)',
    });
    expect(merged.document.classes.map((entry) => entry.id)).toContain(
      'https://example.test/Tenant',
    );
  });

  it('refuses a lock on an entity that does not exist, because it protects nothing', () => {
    const merged = mergeDraft(BASE, BASE, { locked: ['https://example.test/ghost'] });
    expect(merged).toEqual({
      ok: false,
      reason: 'unknown-entity',
      detail: expect.stringContaining('protects nothing'),
      // Not guessed as a class: the namespace is exactly what is unknown when the entity is absent.
      block: null,
    });
  });
});

describe('staleness (O-77)', () => {
  const draft: OntologyDraft = { id: 'd-1', sourceFingerprint: 'sha256:corpus-1', document: BASE };

  it('reads as fresh while the source fingerprint is the one it was learned from', () => {
    expect(draftState(draft, 'sha256:corpus-1')).toEqual({ state: 'fresh' });
  });

  it('marks it stale when the source moved, naming both fingerprints', () => {
    expect(draftState(draft, 'sha256:corpus-2')).toEqual({
      state: 'stale',
      was: 'sha256:corpus-1',
      now: 'sha256:corpus-2',
    });
  });
});

describe('the fields an edit does not name', () => {
  it('keeps every other field when a label is removed', () => {
    // The defect this catches: rebuilding the entry from the fields the operation mentions, which
    // silently drops anything the type grows later. `subClassOf` stands in for that field here.
    const withParent: OntologyDocument = {
      id: BASE.id,
      classes: [
        {
          id: 'https://example.test/Service',
          label: 'Service',
          subClassOf: ['https://schema.org/Thing'],
        },
        { id: 'https://example.test/Host', label: 'Host' },
      ],
      properties: [],
    };
    const result = applyPatch(
      withParent,
      patchOf(
        [{ kind: 'class-relabelled', id: 'https://example.test/Service', label: null }],
        compileOntology(withParent).fingerprint,
      ),
      { confirmed: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.document.classes.find((entry) => entry.id === 'https://example.test/Service'),
    ).toEqual({
      id: 'https://example.test/Service',
      subClassOf: ['https://schema.org/Thing'],
    });
  });

  it('keeps the label when the superclass list is cleared, and omits the empty key', () => {
    const withParent: OntologyDocument = {
      id: BASE.id,
      classes: [
        {
          id: 'https://example.test/Service',
          label: 'Service',
          subClassOf: ['https://schema.org/Thing'],
        },
      ],
      properties: [],
    };
    const result = applyPatch(
      withParent,
      patchOf(
        [{ kind: 'superclass-set', id: 'https://example.test/Service', subClassOf: [] }],
        compileOntology(withParent).fingerprint,
      ),
      { confirmed: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const entry = result.document.classes[0]!;
    expect(entry).toEqual({ id: 'https://example.test/Service', label: 'Service' });
    // An own `subClassOf: undefined` would be invisible to a fingerprint and fatal to a signature.
    expect(Object.keys(entry)).toEqual(['id', 'label']);
  });

  it('refuses a property that already exists', () => {
    const result = applyPatch(
      BASE,
      patchOf([
        {
          kind: 'property-added',
          property: { ...BASE.properties[0]!, range: 'https://example.test/Host' },
        },
      ]),
      { confirmed: true },
    );
    expect(result).toEqual({
      ok: false,
      reason: 'duplicate-entity',
      detail: expect.stringContaining('already exists'),
      block: 'property:https://example.test/runsOn',
    });
  });

  it('sees a label appearing where there was none, and one disappearing', () => {
    const bare: OntologyDocument = {
      id: BASE.id,
      classes: [{ id: 'https://example.test/Service' }],
      properties: [],
    };
    const labelled: OntologyDocument = {
      id: BASE.id,
      classes: [{ id: 'https://example.test/Service', label: 'Service' }],
      properties: [],
    };
    expect(diffDocuments(bare, labelled)).toEqual([
      { kind: 'class-relabelled', id: 'https://example.test/Service', label: 'Service' },
    ]);
    expect(diffDocuments(labelled, bare)).toEqual([
      { kind: 'class-relabelled', id: 'https://example.test/Service', label: null },
    ]);
  });
});

describe('the merge that follows the draft (O-76)', () => {
  it('honours a deletion, because a merge that cannot delete cannot correct anything', () => {
    const draft: OntologyDocument = { id: BASE.id, classes: [BASE.classes[0]!], properties: [] };
    const merged = mergeDraft(BASE, draft, {});
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.document.classes.map((entry) => entry.id)).toEqual([
      'https://example.test/Service',
    ]);
    expect(merged.document.properties).toEqual([]);
  });

  it('restores a locked entity the draft dropped, because a pin outlives the draft', () => {
    const draft: OntologyDocument = { id: BASE.id, classes: [BASE.classes[0]!], properties: [] };
    const merged = mergeDraft(BASE, draft, { locked: ['https://example.test/Host'] });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.document.classes.map((entry) => entry.id)).toEqual([
      'https://example.test/Host',
      'https://example.test/Service',
    ]);
  });

  it('pins a property as well as a class, and reports both locks sorted', () => {
    const draft: OntologyDocument = {
      id: BASE.id,
      classes: BASE.classes,
      properties: [{ ...BASE.properties[0]!, maxCount: 9 }],
    };
    const merged = mergeDraft(BASE, draft, {
      locked: ['https://example.test/runsOn', 'https://example.test/Service'],
    });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.locked).toEqual(['https://example.test/Service', 'https://example.test/runsOn']);
    expect(merged.document.properties[0]?.maxCount).toBeUndefined();
  });

  it('refuses a draft for a different model, instead of merging two identities into one', () => {
    const merged = mergeDraft(BASE, { ...BASE, id: 'https://example.test/other' }, {});
    expect(merged).toEqual({
      ok: false,
      reason: 'id-mismatch',
      detail: expect.stringContaining('https://example.test/other'),
      block: null,
    });
  });

  it('is idempotent when nothing is locked and the draft is the base', () => {
    const merged = mergeDraft(BASE, BASE, {});
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(compileOntology(merged.document).fingerprint).toBe(BASE_FINGERPRINT);
  });
});

describe('the paths a single-op patch never reaches', () => {
  it('replaces a label rather than removing it', () => {
    const result = applyPatch(
      BASE,
      patchOf([{ kind: 'class-relabelled', id: 'https://example.test/Host', label: 'Machine' }]),
      { confirmed: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      result.document.classes.find((entry) => entry.id === 'https://example.test/Host')?.label,
    ).toBe('Machine');
  });

  it('pluralises the change count, so a reader is told how much they are confirming', () => {
    const result = applyPatch(
      BASE,
      patchOf([
        { kind: 'class-relabelled', id: 'https://example.test/Host', label: 'Machine' },
        { kind: 'class-relabelled', id: 'https://example.test/Service', label: 'Workload' },
      ]),
    );
    expect(result).toMatchObject({ ok: false, reason: 'confirmation-required' });
    if (!result.ok) expect(result.detail).toContain('2 changes');
  });

  it('sees a property added and a property removed in one diff', () => {
    const after: OntologyDocument = {
      id: BASE.id,
      classes: BASE.classes,
      properties: [
        {
          id: 'https://example.test/count',
          kind: 'datatype',
          domain: 'https://example.test/Service',
          range: 'http://www.w3.org/2001/XMLSchema#integer',
        },
      ],
    };
    expect(diffDocuments(BASE, after)).toEqual([
      { kind: 'property-removed', id: 'https://example.test/runsOn' },
      { kind: 'property-added', property: after.properties[0] },
    ]);
  });

  it('sorts more than one property when validating the result', () => {
    // The validator walks the properties in order, so the comparator only runs on a document with two:
    // a single-property fixture leaves the sort unexercised and the ordering unproven.
    const result = applyPatch(
      BASE,
      patchOf([
        {
          kind: 'property-added',
          property: {
            id: 'https://example.test/count',
            kind: 'datatype',
            domain: 'https://example.test/Service',
            range: 'http://www.w3.org/2001/XMLSchema#integer',
          },
        },
      ]),
      { confirmed: true },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.properties.map((entry) => entry.id)).toEqual([
      'https://example.test/count',
      'https://example.test/runsOn',
    ]);
  });

  it('restores a locked property the draft dropped', () => {
    const draft: OntologyDocument = { id: BASE.id, classes: BASE.classes, properties: [] };
    const merged = mergeDraft(BASE, draft, { locked: ['https://example.test/runsOn'] });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.document.properties.map((entry) => entry.id)).toEqual([
      'https://example.test/runsOn',
    ]);
  });
});

describe('removal and multi-property merge', () => {
  it('removes a property, which is the only path that makes the document smaller', () => {
    const result = applyPatch(
      BASE,
      patchOf([{ kind: 'property-removed', id: 'https://example.test/runsOn' }]),
      {
        confirmed: true,
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.properties).toEqual([]);
    expect(result.document.classes.map((entry) => entry.id)).toEqual([
      'https://example.test/Host',
      'https://example.test/Service',
    ]);
  });

  it('orders a merged document with more than one property', () => {
    const twoProperties: OntologyDocument = {
      ...BASE,
      properties: [
        ...BASE.properties,
        {
          id: 'https://example.test/count',
          kind: 'datatype',
          domain: 'https://example.test/Service',
          range: 'http://www.w3.org/2001/XMLSchema#integer',
        },
      ],
    };
    const merged = mergeDraft(twoProperties, twoProperties, {
      locked: ['https://example.test/count'],
    });
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.document.properties.map((entry) => entry.id)).toEqual([
      'https://example.test/count',
      'https://example.test/runsOn',
    ]);
  });
});

describe('the two refusals left', () => {
  it('sees a superclass list change as its own change, not as a relabel', () => {
    const withParent: OntologyDocument = {
      ...BASE,
      classes: [
        { id: 'https://example.test/Service', subClassOf: ['https://schema.org/Thing'] },
        { id: 'https://example.test/Host' },
      ],
    };
    const bare: OntologyDocument = {
      ...BASE,
      classes: BASE.classes.map((entry) => ({ id: entry.id })),
    };
    expect(diffDocuments(bare, withParent)).toContainEqual({
      kind: 'superclass-set',
      id: 'https://example.test/Service',
      subClassOf: ['https://schema.org/Thing'],
    });
  });

  it('names a property whose domain is not a class, which is the half a range check cannot see', () => {
    const result = applyPatch(
      BASE,
      patchOf([
        {
          kind: 'property-replaced',
          property: {
            id: 'https://example.test/runsOn',
            kind: 'object',
            domain: 'https://example.test/ghost',
            range: 'https://example.test/Host',
          },
        },
      ]),
      { confirmed: true },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('dangling-reference');
      expect(result.detail).toContain('domain');
    }
  });
});
