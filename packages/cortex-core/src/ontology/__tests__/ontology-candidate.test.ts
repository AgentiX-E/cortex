/**
 * The candidate zone: a change that is visible to its author and to nobody else until a publication says so.
 *
 * `O-09` says "a candidate TBox cannot activate itself", and the only way to test that sentence is to
 * try every state a proposal can hold and assert that exactly one of them activates. A test that
 * covered `published` alone would pass for an implementation with `state !== 'rejected'`, which is
 * the mistake the row exists to catch.
 *
 * Two more properties are asserted because they are what makes the zone worth having:
 *
 * * **proposing changes nothing an ordinary read can see.** The asserted document is returned
 *   unchanged, class for class, before and after a proposal -- so "candidate" is a location, not a
 *   flag on a fact that a read path might forget to check.
 * * **a proposal is about a fingerprint, not an id.** If the candidate is edited after the review
 *   started, the approval is for bytes that no longer exist and activation must refuse.
 */

import { describe, expect, it } from 'vitest';

import { createProposal, decide, type Proposal } from '../approval.js';
import { activate, assertedView, openZone, propose, type CandidateZone } from '../candidate.js';
import type { OntologyDocument } from '../projection.js';

const ASSERTED: OntologyDocument = {
  id: 'https://example.test/kernel',
  classes: [{ id: 'https://example.test/Service', label: 'Service' }],
  properties: [],
};

const CANDIDATE: OntologyDocument = {
  id: 'https://example.test/kernel',
  classes: [
    { id: 'https://example.test/Service', label: 'Service' },
    { id: 'https://example.test/Tenant', label: 'Tenant' },
  ],
  properties: [],
};

const AT = '2026-12-13T10:00:00+08:00';

function proposalFor(zone: CandidateZone, id = 'c-1'): Proposal {
  const candidate = zone.candidates.find((entry) => entry.id === id);
  if (candidate === undefined) throw new Error(`no candidate ${id}`);
  return createProposal({
    id: `prop-${id}`,
    document: candidate.document,
    fingerprint: candidate.fingerprint,
  });
}

/** Drive a proposal to a state with the approval module, so the states are its states and not fakes. */
function inState(
  target: 'draft' | 'in-review' | 'approved' | 'published' | 'rejected' | 'withdrawn',
): Proposal {
  const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
  let proposal = proposalFor(zone);
  const step = (
    action: 'submit' | 'approve' | 'reject' | 'conclude' | 'publish' | 'withdraw',
  ): void => {
    const outcome = decide(proposal, { action, actor: 'reviewer', at: AT });
    expect(outcome.accepted, `${action} from ${proposal.state}`).toBe(true);
    proposal = outcome.proposal;
  };
  if (target === 'draft') return proposal;
  if (target === 'withdrawn') {
    step('withdraw');
    return proposal;
  }
  step('submit');
  if (target === 'in-review') return proposal;
  if (target === 'rejected') {
    step('reject');
    return proposal;
  }
  step('approve');
  step('conclude');
  if (target === 'approved') return proposal;
  step('publish');
  return proposal;
}

describe('isolation', () => {
  it('starts with no candidates and returns the asserted document unchanged', () => {
    const zone = openZone(ASSERTED);
    expect(zone.candidates).toEqual([]);
    expect(assertedView(zone)).toEqual(ASSERTED);
  });

  it('keeps a proposal out of every ordinary read', () => {
    const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
    expect(zone.candidates.map((entry) => entry.id)).toEqual(['c-1']);
    expect(assertedView(zone).classes.map((entry) => entry.id)).toEqual([
      'https://example.test/Service',
    ]);
    expect(JSON.stringify(assertedView(zone))).toBe(JSON.stringify(ASSERTED));
  });

  it('is deterministic: the same proposal twice is one candidate, and the order is by id', () => {
    const once = propose(openZone(ASSERTED), 'c-2', CANDIDATE);
    const twice = propose(propose(once, 'c-1', CANDIDATE), 'c-2', CANDIDATE);
    expect(twice.candidates.map((entry) => entry.id)).toEqual(['c-1', 'c-2']);
    // Re-proposing an id replaces it: a candidate is a draft, and a draft has one current version.
    const replaced = propose(openZone(ASSERTED), 'c-1', {
      ...CANDIDATE,
      id: 'https://example.test/other',
    });
    expect(replaced.candidates).toHaveLength(1);
    expect(replaced.candidates[0]?.document.id).toBe('https://example.test/other');
  });

  it('refuses a proposal with no id, because activation is by id', () => {
    expect(() => propose(openZone(ASSERTED), '  ', CANDIDATE)).toThrow(/needs an id/);
  });

  it('does not alias the asserted document it was opened with', () => {
    const zone = openZone(ASSERTED);
    expect(assertedView(zone)).not.toBe(ASSERTED);
  });
});

describe('activation (O-09)', () => {
  const states = ['draft', 'in-review', 'approved', 'published', 'rejected', 'withdrawn'] as const;

  it('activates from exactly one of the six states', () => {
    const accepted: string[] = [];
    for (const state of states) {
      const proposal = inState(state);
      const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
      const outcome = activate(zone, 'c-1', proposal);
      if (outcome.ok) accepted.push(state);
    }
    expect(accepted).toEqual(['published']);
  });

  it('reports the state it refused in, so "not yet" and "never" are distinguishable', () => {
    const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
    const outcome = activate(zone, 'c-1', inState('approved'));
    expect(outcome).toEqual({ ok: false, reason: 'not-published', state: 'approved' });
    const rejected = activate(zone, 'c-1', inState('rejected'));
    expect(rejected).toEqual({ ok: false, reason: 'not-published', state: 'rejected' });
  });

  it('refuses a proposal about bytes the candidate no longer has', () => {
    const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
    const published = inState('published');
    const edited = propose(zone, 'c-1', {
      ...CANDIDATE,
      classes: [...CANDIDATE.classes, { id: 'https://example.test/Late' }],
    });
    const outcome = activate(edited, 'c-1', published);
    expect(outcome).toMatchObject({ ok: false, reason: 'fingerprint-moved', state: 'published' });
  });

  it('refuses an unknown candidate', () => {
    expect(activate(openZone(ASSERTED), 'c-9', inState('published'))).toEqual({
      ok: false,
      reason: 'unknown-candidate',
      state: null,
    });
  });

  it('returns the published document, and only the published one', () => {
    const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
    const outcome = activate(zone, 'c-1', inState('published'));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.document.classes.map((entry) => entry.id)).toEqual([
      'https://example.test/Service',
      'https://example.test/Tenant',
    ]);
    // The zone still holds the asserted document: activation is a return value, not a mutation.
    expect(assertedView(zone)).toEqual(ASSERTED);
  });

  it('refuses a published proposal whose artefact is not the candidate', () => {
    // `activeDocument` is the only document a publication ever handed out; a proposal that published
    // something else must not activate this candidate by coincidence of state.
    const zone = propose(openZone(ASSERTED), 'c-1', CANDIDATE);
    const published = inState('published');
    const foreign: Proposal = {
      ...published,
      active: { ...published.active!, fingerprint: 'sha256:other' },
    };
    expect(activate(zone, 'c-1', foreign)).toMatchObject({
      ok: false,
      reason: 'fingerprint-moved',
    });
  });
});
