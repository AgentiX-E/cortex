/**
 * Publication as a state machine with a log that can be checked.
 *
 * ## The question this module answers
 *
 * "May this ontology version be published?" Three states and three actions is not a diagram; it is a
 * claim about which version a reader is reasoning with. `DRAFT → IN-REVIEW → PUBLISHED` is the only
 * path forward, and each step exists because the previous one is not a guarantee: a draft is not
 * reviewed, a review is not a decision, and a decision is not the same thing as a publication whose
 * source has moved since it was read.
 *
 * ## Why the log is verified rather than trusted
 *
 * A log that is *written* and never *checked* is a narrative. The state can be edited, a decision can
 * be dropped, and every field still looks plausible — which is the worst kind of record, because it
 * reads as evidence. `verifyPublishLog` therefore re-derives the state from the decisions: the first
 * decision must start at `draft`, each one must start where the previous ended, each action must be the
 * one that performs its recorded transition, and the last one must end at the state the record claims.
 * A spliced or relabelled log fails on the seam, not on a signature.
 *
 * ## Why approval re-checks the source
 *
 * `O-77` marks a draft stale when its source fingerprint moves. That check alone catches nobody: a
 * draft can be marked stale and approved in the same pass. So approval carries the source the reviewer
 * read, and a mismatch is `stale-draft` — the publication of a version nobody actually read is refused
 * even when every other field agrees.
 */

/** The three states. Declared order is the order a version moves through them. */
export type PublishState = 'draft' | 'in-review' | 'published';

/** The three states as a list, derived from nothing, because the machine is this small. */
export const PUBLISH_STATES: readonly PublishState[] = Object.freeze([
  'draft',
  'in-review',
  'published',
]);

/** The three actions. `return` is the only one that moves backwards, and only one step. */
export type PublishAction = 'submit' | 'return' | 'approve';

/** Why a decision was not applied, or a log did not verify. Closed, one sentence each. */
export type PublishRefusal =
  | 'unknown-state'
  | 'unknown-action'
  | 'illegal-transition'
  | 'no-reviewer'
  | 'empty-note'
  | 'stale-draft'
  | 'log-out-of-order';

/** One sentence per refusal, which is the definition of the enum. */
export const PUBLISH_REFUSAL_MEANING: Readonly<Record<PublishRefusal, string>> = Object.freeze({
  'unknown-state':
    'the record is in a state this machine does not have, so no transition can be checked against it',
  'unknown-action': 'the action is not one of submit, return or approve, so it moves nothing',
  'illegal-transition':
    'the action does not apply in the current state, and the only path forward is draft to in-review to published',
  'no-reviewer': 'the decision names no actor, so there is nobody accountable for the transition',
  'empty-note': 'the decision carries no note, so the log records a transition with no reason',
  'stale-draft':
    'the source the reviewer approved is not the source this draft was read from, so the approval is about a different version',
  'log-out-of-order':
    'the decisions do not compose into the state the record claims, so the log is not evidence',
});

/** What each action requires, and where it lands. One row per action, and no row for anything else. */
const TRANSITIONS: Readonly<
  Record<PublishAction, { readonly from: PublishState; readonly to: PublishState }>
> = Object.freeze({
  submit: { from: 'draft', to: 'in-review' },
  return: { from: 'in-review', to: 'draft' },
  approve: { from: 'in-review', to: 'published' },
});

/** One decision: who moved the version, from where to where, and why. */
export type PublishDecision = {
  readonly from: PublishState;
  readonly to: PublishState;
  readonly action: PublishAction;
  readonly actor: string;
  readonly note: string;
};

/**
 * One version under publication.
 *
 * `source` is the fingerprint of the corpus or document the draft was learned from. It is not the
 * document id: an id says which model, and the question approval asks is which *version* of it.
 */
export type PublishRecord = {
  readonly id: string;
  readonly source: string;
  readonly state: PublishState;
  readonly decisions: readonly PublishDecision[];
};

/** What a reviewer submits with a decision. */
export type PublishRequest = {
  readonly action: PublishAction;
  readonly actor: string;
  readonly note: string;
  /** The source the reviewer read. Required by `approve`, ignored by the other two. */
  readonly source: string;
};

/** Either the record after the decision, or the reason nothing moved. */
export type PublishOutcome =
  | { readonly ok: true; readonly record: PublishRecord }
  | { readonly ok: false; readonly reason: PublishRefusal; readonly detail: string };

/** Either the record, or the reason it is not one. */
export type PublishReading =
  | { readonly ok: true; readonly record: PublishRecord }
  | { readonly ok: false; readonly reason: PublishRefusal; readonly detail: string };

/** Whether a log verifies, and over how many decisions. */
export type LogVerdict =
  | { readonly ok: true; readonly decisions: number }
  | { readonly ok: false; readonly reason: PublishRefusal; readonly detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isState(value: unknown): value is PublishState {
  return value === 'draft' || value === 'in-review' || value === 'published';
}

/** Open a version at `draft`, which is the only state a version can be opened in. */
export function startPublish(input: {
  readonly id: string;
  readonly source: string;
}): PublishRecord {
  return Object.freeze({
    id: input.id,
    source: input.source,
    state: 'draft' as PublishState,
    decisions: Object.freeze([] as PublishDecision[]),
  });
}

/**
 * Read a record from a value, refusing a state the machine does not have.
 *
 * This exists because a record can arrive from a store, a fixture or a transcript, and a state the
 * machine cannot name is not a transition to be checked but a value to be refused.
 */
export function readPublishRecord(input: unknown): PublishReading {
  if (!isRecord(input)) {
    return {
      ok: false,
      reason: 'unknown-state',
      detail: `$: expected a record, found ${typeof input}. ${PUBLISH_REFUSAL_MEANING['unknown-state']}`,
    };
  }
  const state = input['state'];
  if (!isState(state)) {
    return {
      ok: false,
      reason: 'unknown-state',
      detail: `$.state: expected one of ${PUBLISH_STATES.join(', ')}, found ${JSON.stringify(state)}. ${PUBLISH_REFUSAL_MEANING['unknown-state']}`,
    };
  }
  return {
    ok: true,
    record: input as unknown as PublishRecord,
  };
}

/**
 * Apply one decision.
 *
 * The check order is asserted rather than incidental: who → why → what → whether the source agrees.
 * Telling a reviewer that their approval is about a stale source when they never gave a note would
 * send them to the wrong file.
 *
 * The state is read as given and not re-parsed: `readPublishRecord` is the boundary a record from a
 * store crosses, and a second parse here could not fail for any caller that came through it. That is
 * the same split as `searchEdges` and `typeClaims` -- the checked function takes unparsed input, the
 * one that does the work takes the parsed value.
 */
export function applyPublishDecision(
  record: PublishRecord,
  request: PublishRequest,
): PublishOutcome {
  if (request.actor.trim() === '') {
    return {
      ok: false,
      reason: 'no-reviewer',
      detail: `actor: expected a name, found ${JSON.stringify(request.actor)}. ${PUBLISH_REFUSAL_MEANING['no-reviewer']}`,
    };
  }
  if (request.note.trim() === '') {
    return {
      ok: false,
      reason: 'empty-note',
      detail: `note: expected a reason for the transition. ${PUBLISH_REFUSAL_MEANING['empty-note']}`,
    };
  }
  const transition = TRANSITIONS[request.action];
  if (transition === undefined) {
    return {
      ok: false,
      reason: 'unknown-action',
      detail: `action: expected submit, return or approve, found ${JSON.stringify(request.action)}. ${PUBLISH_REFUSAL_MEANING['unknown-action']}`,
    };
  }
  if (record.state !== transition.from) {
    return {
      ok: false,
      reason: 'illegal-transition',
      detail: `${request.action} moves ${transition.from} to ${transition.to}, and this record is ${record.state}. ${PUBLISH_REFUSAL_MEANING['illegal-transition']}`,
    };
  }
  if (request.action === 'approve' && request.source !== record.source) {
    return {
      ok: false,
      reason: 'stale-draft',
      detail: `approved source ${JSON.stringify(request.source)} is not the draft's ${JSON.stringify(record.source)}. ${PUBLISH_REFUSAL_MEANING['stale-draft']}`,
    };
  }
  const decision: PublishDecision = Object.freeze({
    from: transition.from,
    to: transition.to,
    action: request.action,
    actor: request.actor,
    note: request.note,
  });
  return {
    ok: true,
    record: Object.freeze({
      id: record.id,
      source: record.source,
      state: transition.to,
      decisions: Object.freeze([...record.decisions, decision]),
    }),
  };
}

/**
 * Re-derive the state from the log.
 *
 * Four questions, in this order: does it start at `draft`; does each decision start where the previous
 * ended; does each action perform the transition it records; does the last one end at the claimed
 * state. A log that passes all four cannot have been spliced without leaving a seam, and a state
 * cannot have been relabelled without disagreeing with its own last line.
 */
export function verifyPublishLog(record: PublishRecord): LogVerdict {
  const decisions = record.decisions;
  let at: PublishState = 'draft';
  for (const [index, decision] of decisions.entries()) {
    if (decision.from !== at) {
      return {
        ok: false,
        reason: 'log-out-of-order',
        detail: `decision ${index + 1}: starts at ${JSON.stringify(decision.from)}, and the log is at ${JSON.stringify(at)}. ${PUBLISH_REFUSAL_MEANING['log-out-of-order']}`,
      };
    }
    const transition = TRANSITIONS[decision.action];
    if (
      transition === undefined ||
      transition.from !== decision.from ||
      transition.to !== decision.to
    ) {
      return {
        ok: false,
        reason: 'log-out-of-order',
        detail: `decision ${index + 1}: ${JSON.stringify(decision.action)} does not move ${JSON.stringify(decision.from)} to ${JSON.stringify(decision.to)}. ${PUBLISH_REFUSAL_MEANING['log-out-of-order']}`,
      };
    }
    at = decision.to;
  }
  if (at !== record.state) {
    return {
      ok: false,
      reason: 'log-out-of-order',
      detail: `the log ends at ${JSON.stringify(at)} and the record claims ${JSON.stringify(record.state)}. ${PUBLISH_REFUSAL_MEANING['log-out-of-order']}`,
    };
  }
  return { ok: true, decisions: decisions.length };
}
