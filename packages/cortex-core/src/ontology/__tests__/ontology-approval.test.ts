/**
 * The approval process, tested as the six guarantees it claims rather than as a happy path.
 *
 * The happy path here is four lines: submit, approve, approve, publish. A test suite built on it
 * would pass for an implementation with no terminal rejection, no quorum and no shadow retention --
 * because none of those are visible on the path. So each case below is written against one of the
 * capability rows (`O-45`..`O-50`), in the order the rows state them, and the exhaustive-table case
 * iterates the table itself rather than listing the pairs someone remembered to list.
 *
 * Two properties are asserted that no row names, because they are what makes the log useful rather
 * than merely present: **the input proposal is never mutated** (every function here is a value
 * function, and an in-place `state` assignment would make a replay of the same log diverge from the
 * first run), and **the same event twice produces byte-identical output** (a `Date.now()` anywhere
 * in this module would break that, and the breakage would only appear on a clock boundary).
 */

import { describe, expect, it } from 'vitest';

import {
  PROPOSAL_ACTIONS,
  PROPOSAL_STATES,
  TRANSITIONS,
  activeDocument,
  auditLog,
  createProposal,
  decide,
  type ApprovalPolicy,
  type OntologyDocument,
  type Proposal,
  type ProposalEvent,
  type ProposalState,
} from '../approval.js';

const DOCUMENT: OntologyDocument = {
  id: 'https://example.test/kernel',
  classes: [{ id: 'https://example.test/Service', label: 'Service' }],
  properties: [],
};

const AT = '2026-12-13T10:00:00+08:00';

function fresh(id = 'p-1'): Proposal {
  return createProposal({ id, document: DOCUMENT, fingerprint: 'sha256:abc' });
}

/** Apply a sequence of events, returning the final proposal. Throws if any is refused. */
function run(
  proposal: Proposal,
  events: readonly ProposalEvent[],
  policy: ApprovalPolicy = {},
): Proposal {
  let current = proposal;
  for (const event of events) {
    const outcome = decide(current, event, policy);
    expect(outcome.accepted, `${event.action} was refused: ${outcome.decision.reason ?? ''}`).toBe(
      true,
    );
    current = outcome.proposal;
  }
  return current;
}

const ev = (action: ProposalEvent['action'], actor = 'lambertyan', at = AT): ProposalEvent => ({
  action,
  actor,
  at,
});

describe('createProposal', () => {
  it('starts in draft with no approvals, no log and no artefact', () => {
    const proposal = fresh();
    expect(proposal.state).toBe('draft');
    expect(proposal.approvals).toEqual([]);
    expect(proposal.history).toEqual([]);
    expect(proposal.active).toBeNull();
    expect(proposal.shadow).toBeNull();
  });

  it('refuses an empty id, because the id is the key of its own log', () => {
    expect(() =>
      createProposal({ id: '  ', document: DOCUMENT, fingerprint: 'sha256:abc' }),
    ).toThrow(/needs an id/);
  });

  it('refuses an empty fingerprint, because a decision about unnamed content is a decision about nothing', () => {
    expect(() => createProposal({ id: 'p-1', document: DOCUMENT, fingerprint: '' })).toThrow(
      /needs a fingerprint/,
    );
  });
});

describe('O-45 the transition table is exhaustive', () => {
  it('names every state and every action, with no gap standing in for a forbidden transition', () => {
    // The property is not "the transitions we wanted are there". It is that a forbidden transition
    // and an unconsidered transition are different values: `null` versus a missing key.
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...PROPOSAL_STATES].sort());
    for (const state of PROPOSAL_STATES) {
      expect(Object.keys(TRANSITIONS[state]).sort(), state).toEqual([...PROPOSAL_ACTIONS].sort());
      for (const action of PROPOSAL_ACTIONS) {
        const target: ProposalState | null | undefined = TRANSITIONS[state][action];
        expect(
          target === null || (target !== undefined && PROPOSAL_STATES.includes(target)),
          `${state} + ${action}`,
        ).toBe(true);
      }
    }
  });

  it('reaches every state through some action, so the table has no unreachable row', () => {
    const reached = new Set<ProposalState>(['draft']);
    for (const state of PROPOSAL_STATES) {
      for (const action of PROPOSAL_ACTIONS) {
        const target: ProposalState | null | undefined = TRANSITIONS[state][action];
        if (target !== null && target !== undefined) reached.add(target);
      }
    }
    expect([...reached].sort()).toEqual([...PROPOSAL_STATES].sort());
  });

  it('agrees with the table for every pair, accepted or refused', () => {
    // Drive the implementation through all thirty pairs and compare each verdict with the table.
    // A hand-written list of allowed moves could disagree with the table; this cannot.
    for (const state of PROPOSAL_STATES) {
      for (const action of PROPOSAL_ACTIONS) {
        let proposal = fresh(`p-${state}-${action}`);
        proposal = drive(proposal, state);
        const outcome = decide(proposal, ev(action), { quorum: 0 });
        const expected: ProposalState | null | undefined = TRANSITIONS[state][action];
        expect(outcome.accepted, `${state} + ${action}`).toBe(
          expected !== null && expected !== undefined,
        );
        if (outcome.accepted) expect(outcome.proposal.state).toBe(expected);
      }
    }
  });
});

/** Move a proposal to `state` by the shortest legal path, so the table can be driven from every row. */
function drive(proposal: Proposal, state: ProposalState): Proposal {
  switch (state) {
    case 'draft':
      return proposal;
    case 'in-review':
      return run(proposal, [ev('submit')]);
    case 'approved':
      return run(proposal, [ev('submit'), ev('approve'), ev('conclude')]);
    case 'published':
      return run(proposal, [ev('submit'), ev('approve'), ev('conclude'), ev('publish')]);
    case 'rejected':
      return run(proposal, [ev('submit'), ev('reject')]);
    case 'withdrawn':
      return run(proposal, [ev('withdraw')]);
  }
}

describe('O-46 a failed attempt still leaves a record', () => {
  it('logs a refusal with its reason and does not move the state', () => {
    const proposal = fresh();
    const outcome = decide(proposal, ev('publish'), { quorum: 0 });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('undefined-transition');
    expect(outcome.proposal.state).toBe('draft');
    expect(outcome.proposal.history).toHaveLength(1);
    expect(outcome.proposal.history[0]?.to).toBeNull();
  });

  it('keeps the log dense from one across acceptances and refusals alike', () => {
    let proposal = fresh();
    proposal = decide(proposal, ev('publish'), { quorum: 0 }).proposal; // refused
    proposal = decide(proposal, ev('submit')).proposal; // accepted
    proposal = decide(proposal, ev('publish'), { quorum: 0 }).proposal; // refused
    proposal = decide(proposal, ev('approve')).proposal; // accepted
    expect(proposal.history.map((entry) => entry.sequence)).toEqual([1, 2, 3, 4]);
    expect(auditLog(proposal).dense).toBe(true);
    expect(auditLog(proposal).appendOnly).toBe(true);
    expect(auditLog(proposal).refusals).toEqual(['undefined-transition', 'undefined-transition']);
  });
});

describe('O-47 rejection is terminal', () => {
  it('refuses every action after a rejection, naming that reason rather than a generic one', () => {
    const rejected = drive(fresh(), 'rejected');
    for (const action of PROPOSAL_ACTIONS) {
      const outcome = decide(rejected, ev(action), { quorum: 0 });
      expect(outcome.accepted, action).toBe(false);
      expect(outcome.decision.reason, action).toBe('terminal-rejection');
    }
  });

  it('cannot be approved after rejection, which is the guarantee and not a consequence', () => {
    const rejected = drive(fresh(), 'rejected');
    const outcome = decide(rejected, ev('approve'));
    expect(outcome.accepted).toBe(false);
    expect(outcome.proposal.approvals).toEqual([]);
  });
});

describe('O-48 and O-49 withdrawal reverts the pointer and keeps the shadow', () => {
  it('publishes an artefact and retains the one it replaced', () => {
    const first = run(fresh('p-1'), [ev('submit'), ev('approve'), ev('conclude'), ev('publish')]);
    expect(first.active?.fingerprint).toBe('sha256:abc');
    expect(first.shadow).toBeNull();

    // A second publication of the same proposal cannot happen (published has no publish edge), so
    // the shadow case needs a second proposal publishing over the first. Model that the way the
    // product does: the second proposal carries the first as its shadow.
    const second = {
      ...run(fresh('p-2'), [ev('submit'), ev('approve'), ev('conclude'), ev('publish')]),
      shadow: first.active,
    };
    const withdrawn = run(second, [ev('withdraw')]);
    expect(withdrawn.active?.proposalId).toBe('p-1');
    expect(withdrawn.shadow).toBeNull();
    expect(withdrawn.document).toBe(second.document);
  });

  it('leaves every published document readable after a withdrawal', () => {
    const published = run(fresh(), [ev('submit'), ev('approve'), ev('conclude'), ev('publish')]);
    const kept = published.active;
    const withdrawn = run(published, [ev('withdraw')]);
    expect(withdrawn.state).toBe('withdrawn');
    // Nothing is deleted: the artefact that was active is the same object a replay can read.
    expect(kept?.document).toBe(DOCUMENT);
    expect(withdrawn.document).toBe(DOCUMENT);
  });

  it('returns no active document once withdrawn, because a withdrawn TBox is not a weaker truth', () => {
    const published = run(fresh(), [ev('submit'), ev('approve'), ev('conclude'), ev('publish')]);
    expect(activeDocument(published)).toBe(DOCUMENT);
    expect(activeDocument(run(published, [ev('withdraw')]))).toBeNull();
    expect(activeDocument(fresh())).toBeNull();
  });
});

describe('O-50 quorum and lease', () => {
  it('refuses to conclude below quorum', () => {
    const reviewing = run(fresh(), [ev('submit'), ev('approve', 'a')]);
    const outcome = decide(reviewing, ev('conclude'), { quorum: 2 });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('quorum-not-met');
    expect(outcome.proposal.state).toBe('in-review');
  });

  it('checks quorum again at publish, because a reachable state must be guarded where it is used', () => {
    // An `approved` proposal with one vote can exist if the policy tightened after the vote. The
    // publish edge must not trust the earlier check.
    const approved = run(fresh(), [ev('submit'), ev('approve', 'a'), ev('conclude')]);
    const thinner: Proposal = { ...approved, approvals: ['a'] };
    const outcome = decide(thinner, ev('publish', 'a'), { quorum: 2 });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('quorum-not-met');
  });

  it('counts people rather than clicks, so a repeated approval is refused', () => {
    const approved = run(fresh(), [ev('submit'), ev('approve', 'a')]);
    const again = decide(approved, ev('approve', 'a'));
    expect(again.accepted).toBe(false);
    expect(again.decision.reason).toBe('duplicate-approval');
    expect(again.proposal.approvals).toEqual(['a']);
  });

  it('orders approvals by code point, so the log does not depend on arrival order', () => {
    const approved = run(fresh(), [
      ev('submit'),
      ev('approve', 'zoe'),
      ev('approve', 'Ada'),
      ev('approve', 'élodie'),
    ]);
    expect(approved.approvals).toEqual(['Ada', 'zoe', 'élodie']);
  });

  it('refuses a live lease held by someone else', () => {
    const approved = run(
      fresh(),
      [ev('submit'), ev('approve', 'a'), ev('approve', 'b'), ev('conclude')],
      { quorum: 2 },
    );
    const outcome = decide(approved, ev('publish', 'a'), {
      quorum: 2,
      lease: { holder: 'other-runner', expiresAt: '2026-12-13T11:00:00+08:00' },
    });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('lease-held-elsewhere');
  });

  it('publishes under a live lease held by the caller, and under an expired one held by anyone', () => {
    const approved = run(
      fresh(),
      [ev('submit'), ev('approve', 'a'), ev('approve', 'b'), ev('conclude')],
      { quorum: 2 },
    );
    const own = decide(approved, ev('publish', 'a'), {
      quorum: 2,
      lease: { holder: 'a', expiresAt: '2026-12-13T11:00:00+08:00' },
    });
    expect(own.accepted).toBe(true);

    const expired = decide(approved, ev('publish', 'a'), {
      quorum: 2,
      lease: { holder: 'other-runner', expiresAt: '2026-12-13T09:00:00+08:00' },
    });
    expect(expired.accepted).toBe(true);
  });

  it('refuses a lease whose stamps carry no offset, rather than reading them in the host zone', () => {
    // `Date.parse('2026-12-13T11:00:00')` is the host's local time, so the same lease would be live
    // in UTC and expired in UTC+8. The answer must not depend on where the gate ran.
    const approved = run(fresh(), [ev('submit'), ev('approve', 'a'), ev('conclude')], {
      quorum: 1,
    });
    const outcome = decide(approved, ev('publish', 'a'), {
      quorum: 1,
      lease: { holder: 'a', expiresAt: '2026-12-13T11:00:00' },
    });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('lease-incomparable');
  });
});

describe('the value discipline', () => {
  it('never mutates the proposal it was given', () => {
    const before = fresh();
    const snapshot = JSON.stringify(before);
    decide(before, ev('submit'));
    decide(before, ev('publish'), { quorum: 0 });
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it('produces identical output for identical input, with no clock inside', () => {
    const once = JSON.stringify(decide(run(fresh(), [ev('submit')]), ev('approve'), { quorum: 1 }));
    const twice = JSON.stringify(
      decide(run(fresh(), [ev('submit')]), ev('approve'), { quorum: 1 }),
    );
    expect(once).toBe(twice);
  });

  it('replays a log to the same state, which is what makes the log the record', () => {
    const events = [
      ev('submit'),
      ev('approve', 'a'),
      ev('approve', 'a'),
      ev('approve', 'b'),
      ev('conclude'),
      ev('publish', 'b'),
    ];
    let proposal = fresh();
    for (const event of events) proposal = decide(proposal, event, { quorum: 2 }).proposal;
    expect(proposal.state).toBe('published');

    let replayed = fresh();
    for (const event of events) replayed = decide(replayed, event, { quorum: 2 }).proposal;
    expect(JSON.stringify(replayed)).toBe(JSON.stringify(proposal));
    expect(auditLog(replayed)).toEqual(auditLog(proposal));
  });
});

describe('auditLog reads the log the way an operator reads it', () => {
  it('reports a spliced log as not append-only, because that is the defect it exists to find', () => {
    // A log whose entries do not chain is a log somebody edited. The audit must say so rather than
    // report "dense" and stop, which is why the two properties are separate booleans.
    const published = run(fresh(), [ev('submit'), ev('approve'), ev('conclude'), ev('publish')]);
    const spliced: Proposal = {
      ...published,
      history: [
        published.history[0]!,
        published.history[2]!,
        published.history[1]!,
        published.history[3]!,
      ],
    };
    const audit = auditLog(spliced);
    expect(audit.appendOnly).toBe(false);
    expect(audit.dense).toBe(false);
  });

  it('calls a renumbered log not dense while leaving it append-only', () => {
    const published = run(fresh(), [ev('submit'), ev('approve'), ev('conclude')]);
    const renumbered: Proposal = {
      ...published,
      history: published.history.map((entry, index) => ({ ...entry, sequence: index + 10 })),
    };
    const audit = auditLog(renumbered);
    expect(audit.dense).toBe(false);
    expect(audit.appendOnly).toBe(true);
  });

  it('refuses a lease stamp that carries a zone but is not a date', () => {
    // `2026-13-45T00:00:00Z` has an offset and is not a date. Reading it as "expired" would publish
    // under a lease nobody can reason about, so it is incomparable like the unzoned case.
    const approved = run(fresh(), [ev('submit'), ev('approve', 'a'), ev('conclude')], {
      quorum: 1,
    });
    const outcome = decide(approved, ev('publish', 'a'), {
      quorum: 1,
      lease: { holder: 'a', expiresAt: '2026-13-45T00:00:00Z' },
    });
    expect(outcome.accepted).toBe(false);
    expect(outcome.decision.reason).toBe('lease-incomparable');
  });
});
