/**
 * The decision process an ontology change goes through, as a value.
 *
 * ## Why a change to an ontology is not a write
 *
 * A memory write changes what the system recalls. An ontology change changes *what counts as
 * correct* -- the shapes every later fact is validated against, the classes the gate admits. Two
 * consequences follow, and both are the reason this file exists rather than an `approve()` method
 * somewhere:
 *
 * 1. **The change has to be reversible without having been destructive.** If publishing a TBox can
 *    only be undone by re-deriving it, then a bad publication is unrecoverable in practice, and the
 *    only safe policy is to never publish automatically -- which is the same as having no learning.
 *    So a publication keeps the artefact it replaced, and withdrawal moves a pointer rather than
 *    deleting a row.
 * 2. **The decision has to be auditable including its refusals.** A log that records only the
 *    transitions that happened cannot answer "why is this still in review", which is the question
 *    an operator actually asks. Every attempt writes a record, whether or not it moved the state.
 *
 * ## Why the module is pure
 *
 * `docs/ONTOLOGY-KERNEL.md` §4 makes determinism load-bearing: the same 5-event projection rebuilt
 * twice produced two signatures once, because one pass went through a second connection. A decision
 * log has the same failure mode in a worse place -- a timestamp read from the clock makes the log
 * unreplayable, and a lease compared against "now" makes a publication depend on the machine that
 * asked. So `at` arrives in the event, the lease's expiry is compared against that same `at`, and
 * `decide` is a total function from (proposal, event, policy) to (proposal, record).
 *
 * ## The two mechanics that are easy to get wrong
 *
 * * **A repeated approval is not a second vote.** `approvals` is a set of actors, deduplicated and
 *   canonically ordered. Counting list entries instead would let one actor reach a quorum of three
 *   by clicking three times, which is the failure mode a quorum exists to prevent.
 * * **A lease with no zone is incomparable, not expired.** `shapes.ts` already paid for this one:
 *   `Date.parse('2026-12-13T10:00:00')` reads the string in the *host's* zone, so the same lease
 *   would be live in UTC and expired in UTC+8. A `DateTime` without an offset is refused with its
 *   own reason code rather than guessed.
 */

import { codePointCompare } from './terms.js';
import type { OntologyDocument } from './projection.js';

/**
 * Re-exported because a `Proposal` carries one: a consumer of the approval surface should not have
 * to reach into the projection module to name the thing the proposal proposes.
 */
export type { OntologyDocument } from './projection.js';

/**
 * The six states a proposal can hold.
 *
 * `rejected` and `withdrawn` are terminal and deliberately have no outgoing edge. A rejected
 * proposal that could be re-submitted in place would make `O-47` unprovable -- the guarantee is
 * that rejection ends this proposal, and a new attempt is a new proposal with a new identity.
 */
export type ProposalState =
  'draft' | 'in-review' | 'approved' | 'published' | 'rejected' | 'withdrawn';

/**
 * The six actions. Every (state, action) pair has an entry in `TRANSITIONS`, defined or not.
 *
 * `conclude` exists because `approve` cannot both collect a vote and decide the outcome. In a review
 * with three reviewers, the first two approvals are votes and the third is the decision; an action
 * that did both would have to report "accepted but the state did not move" for the first two, which
 * is a third outcome for a two-outcome API. So `approve` records a vote (a self-edge on
 * `in-review`), `conclude` turns votes into a verdict, and `quorum` is the threshold `conclude` is
 * held to -- checked again at `publish`, because a state that can be reached must be able to be
 * checked where it is used.
 */
export type ProposalAction = 'submit' | 'approve' | 'reject' | 'conclude' | 'publish' | 'withdraw';

/**
 * Why an attempt did not move the state. A closed set, so a caller cannot match on prose and a
 * reader cannot be told "denied" without being told which of these it was.
 */
export type RefusalReason =
  | 'undefined-transition'
  | 'terminal-rejection'
  | 'quorum-not-met'
  | 'lease-held-elsewhere'
  | 'lease-incomparable'
  | 'duplicate-approval';

/** One line of the decision log. Written for refusals too (`O-46`). */
export type Decision = {
  readonly sequence: number;
  readonly proposalId: string;
  readonly from: ProposalState;
  readonly action: ProposalAction;
  readonly to: ProposalState | null;
  readonly at: string;
  readonly actor: string;
  readonly reason: RefusalReason | null;
};

/** A published artefact, retained so a withdrawal can point back at it (`O-48`, `O-49`). */
export type PublishedArtefact = {
  readonly proposalId: string;
  readonly fingerprint: string;
  readonly document: OntologyDocument;
  readonly publishedAt: string;
};

/** The proposal. Immutable; `decide` returns a new one. */
export type Proposal = {
  readonly id: string;
  readonly document: OntologyDocument;
  readonly fingerprint: string;
  readonly state: ProposalState;
  /** Actors who have approved, deduplicated and in code-point order. */
  readonly approvals: readonly string[];
  readonly history: readonly Decision[];
  /** The artefact this proposal published, once it has published. */
  readonly active: PublishedArtefact | null;
  /** The artefact `active` replaced, retained for replay. Never deleted. */
  readonly shadow: PublishedArtefact | null;
};

/** An attempt to move a proposal. `at` is the only clock, and it is supplied. */
export type ProposalEvent = {
  readonly action: ProposalAction;
  readonly actor: string;
  readonly at: string;
};

/** The rules a publication is held to. Both are optional, and both default to "no constraint". */
export type ApprovalPolicy = {
  /** Distinct approvals required before `publish`. Zero means unguarded, and is allowed. */
  readonly quorum?: number;
  /** A lease a caller may present. Publishing under a foreign live lease is refused. */
  readonly lease?: { readonly holder: string; readonly expiresAt: string } | null;
};

/** The outcome. `accepted: false` still carries a proposal -- the one with the record appended. */
export type ProposalDecision =
  | { readonly accepted: true; readonly proposal: Proposal; readonly decision: Decision }
  | { readonly accepted: false; readonly proposal: Proposal; readonly decision: Decision };

/**
 * The exhaustive transition table.
 *
 * Every state is a key, and every action a state does not accept is spelled `null` rather than
 * omitted. That is what makes `O-45` checkable: "no undefined transition in the exhaustive table"
 * cannot be verified against a `Partial` whose gaps are invisible, because a missing key and a
 * forbidden transition are the same lookup result. Here they are different values.
 */
export const TRANSITIONS: Readonly<
  Record<ProposalState, Readonly<Record<ProposalAction, ProposalState | null>>>
> = Object.freeze({
  draft: Object.freeze({
    submit: 'in-review',
    approve: null,
    reject: null,
    conclude: null,
    publish: null,
    withdraw: 'withdrawn',
  }),
  'in-review': Object.freeze({
    submit: null,
    approve: 'in-review',
    reject: 'rejected',
    conclude: 'approved',
    publish: null,
    withdraw: 'withdrawn',
  }),
  approved: Object.freeze({
    submit: null,
    approve: null,
    reject: null,
    conclude: null,
    publish: 'published',
    withdraw: 'withdrawn',
  }),
  published: Object.freeze({
    submit: null,
    approve: null,
    reject: null,
    conclude: null,
    publish: null,
    withdraw: 'withdrawn',
  }),
  rejected: Object.freeze({
    submit: null,
    approve: null,
    reject: null,
    conclude: null,
    publish: null,
    withdraw: null,
  }),
  withdrawn: Object.freeze({
    submit: null,
    approve: null,
    reject: null,
    conclude: null,
    publish: null,
    withdraw: null,
  }),
});

/** Every state, in the order the lifecycle visits them. */
export const PROPOSAL_STATES: readonly ProposalState[] = Object.freeze([
  'draft',
  'in-review',
  'approved',
  'published',
  'rejected',
  'withdrawn',
]);

/** Every action. Exported so a test can iterate the table exhaustively instead of listing pairs. */
export const PROPOSAL_ACTIONS: readonly ProposalAction[] = Object.freeze([
  'submit',
  'approve',
  'reject',
  'conclude',
  'publish',
  'withdraw',
]);

/** A proposal starts in `draft`, with no approvals and an empty log. */
export function createProposal(input: {
  readonly id: string;
  readonly document: OntologyDocument;
  readonly fingerprint: string;
}): Proposal {
  if (input.id.trim() === '')
    throw new Error('a proposal needs an id: it is the key of its own log');
  if (input.fingerprint.trim() === '') {
    throw new Error(
      'a proposal needs a fingerprint: a decision about an unnamed content is a decision about nothing',
    );
  }
  return Object.freeze({
    id: input.id,
    document: input.document,
    fingerprint: input.fingerprint,
    state: 'draft' as const,
    approvals: Object.freeze([]),
    history: Object.freeze([]),
    active: null,
    shadow: null,
  });
}

/**
 * Whether a lease is live at `at`.
 *
 * Returns `'incomparable'` when either stamp carries no offset, because `Date.parse` reads such a
 * string in the host's zone and the answer would then depend on where the gate ran.
 */
function leaseState(
  lease: { readonly holder: string; readonly expiresAt: string },
  at: string,
): 'live' | 'expired' | 'incomparable' {
  const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/;
  if (!ZONED.test(lease.expiresAt) || !ZONED.test(at)) return 'incomparable';
  const expiry = Date.parse(lease.expiresAt);
  const now = Date.parse(at);
  if (Number.isNaN(expiry) || Number.isNaN(now)) return 'incomparable';
  return now < expiry ? 'live' : 'expired';
}

/**
 * Insert a vote, ordered, keeping the value frozen.
 *
 * No duplicate check here: `decide` refuses a repeated approval with `duplicate-approval` before it
 * reaches this function, so a guard would be a branch no test can reach. A behavioural guard that
 * cannot be reached is a comment that looks like code, and it hides the contract it claims to
 * enforce -- which is that the caller is responsible for the refusal and the refusal is logged.
 */
function insertActor(approvals: readonly string[], actor: string): readonly string[] {
  return Object.freeze([...approvals, actor].sort(codePointCompare));
}

/**
 * Apply one event.
 *
 * The order of checks is the order of the questions an operator asks, and each refusal is the
 * answer to one of them: is this transition allowed at all (and is the state terminal), does this
 * person count, is there a quorum, may this caller publish under this lease.
 */
export function decide(
  proposal: Proposal,
  event: ProposalEvent,
  policy: ApprovalPolicy = {},
): ProposalDecision {
  const target = TRANSITIONS[proposal.state][event.action];
  const record = (to: ProposalState | null, reason: RefusalReason | null): Decision =>
    Object.freeze({
      sequence: proposal.history.length + 1,
      proposalId: proposal.id,
      from: proposal.state,
      action: event.action,
      to,
      at: event.at,
      actor: event.actor,
      reason,
    });

  const refuse = (reason: RefusalReason): ProposalDecision => {
    const decision = record(null, reason);
    return Object.freeze({
      accepted: false as const,
      proposal: Object.freeze({
        ...proposal,
        history: Object.freeze([...proposal.history, decision]),
      }),
      decision,
    });
  };

  if (target === null) {
    // Two different "no"s, and the difference is the point of `O-47`: from a terminal state the
    // refusal is permanent and is named as such; elsewhere it means the action was out of order.
    return refuse(proposal.state === 'rejected' ? 'terminal-rejection' : 'undefined-transition');
  }

  if (event.action === 'approve') {
    if (proposal.approvals.includes(event.actor)) return refuse('duplicate-approval');
  }

  // `conclude` and `publish` are held to the same threshold, and both check it rather than relying
  // on the other: a state that can be reached by two paths must be guarded on both.
  if (event.action === 'conclude' || event.action === 'publish') {
    const quorum = policy.quorum ?? 0;
    if (proposal.approvals.length < quorum) return refuse('quorum-not-met');
  }

  if (event.action === 'publish') {
    const lease = policy.lease ?? null;
    if (lease !== null) {
      const status = leaseState(lease, event.at);
      if (status === 'incomparable') return refuse('lease-incomparable');
      if (status === 'live' && lease.holder !== event.actor) return refuse('lease-held-elsewhere');
    }
  }

  const decision = record(target, null);
  const approvals =
    event.action === 'approve' ? insertActor(proposal.approvals, event.actor) : proposal.approvals;

  let active = proposal.active;
  let shadow = proposal.shadow;
  if (event.action === 'publish') {
    // `O-48` and `O-49`: the artefact being replaced is retained, not discarded, and withdrawal
    // moves `active` back to it. The document itself is never mutated or deleted anywhere here.
    active = Object.freeze({
      proposalId: proposal.id,
      fingerprint: proposal.fingerprint,
      document: proposal.document,
      publishedAt: event.at,
    });
    shadow = proposal.active ?? proposal.shadow;
  } else if (event.action === 'withdraw' && proposal.state === 'published') {
    active = proposal.shadow;
    shadow = null;
  }

  return Object.freeze({
    accepted: true as const,
    proposal: Object.freeze({
      ...proposal,
      state: target,
      approvals,
      history: Object.freeze([...proposal.history, decision]),
      active,
      shadow,
    }),
    decision,
  });
}

/**
 * The document the gate should compile right now: the live artefact, or nothing.
 *
 * A withdrawn proposal yields `null` rather than its own document, because a withdrawn TBox is not
 * a weaker truth -- it is no longer a truth. Returning the document here and letting a caller
 * decide would put that judgement in every caller.
 */
export function activeDocument(proposal: Proposal): OntologyDocument | null {
  return proposal.active?.document ?? null;
}

/**
 * The decision log as the two assertions a reader can check: the sequence is dense from one, and
 * the prefix is append-only (`O-44`'s property, applied to this log).
 */
export function auditLog(proposal: Proposal): {
  readonly dense: boolean;
  readonly appendOnly: boolean;
  readonly refusals: readonly RefusalReason[];
} {
  const log = proposal.history;
  const dense = log.every(
    (entry, index) => entry.sequence === index + 1 && entry.proposalId === proposal.id,
  );
  // Append-only means each entry's `from` is the previous entry's `to`, wherever the previous entry
  // succeeded. A refusal has `to: null` and therefore does not move the state.
  let expected: ProposalState = 'draft';
  let appendOnly = true;
  for (const entry of log) {
    if (entry.from !== expected) {
      appendOnly = false;
      break;
    }
    if (entry.to !== null) expected = entry.to;
  }
  const refusals = log
    .filter((entry) => entry.reason !== null)
    .map((entry) => entry.reason as RefusalReason);
  return Object.freeze({ dense, appendOnly, refusals: Object.freeze(refusals) });
}
