/**
 * The proactive memory profile's data model: open intentions, observations, the spoken ledger and
 * the decision a consult returns.
 *
 * ## Why this is a type module in `cortex-core`
 *
 * The proactive profile is an opt-in layer over the memory contract: `cortex-memory` stores and
 * judges open loops, but the shapes those judgements are about belong to the base contract every
 * package shares. `cortex-core` is zero-I/O and runs in Node and the browser alike, so the closed
 * enums and schema strings live here and are imported by both the store adapters and the panel.
 *
 * ## Schema strings are values, not documentation
 *
 * A decision that crosses the provider boundary (`operon.proactive.decision/1`) is verified by the
 * consumer against the literal schema it expects, so the string is exported as a constant and typed
 * as a literal type: a typo is a compile error at every construction site rather than a refusal at
 * runtime.
 */

/** The closed lifecycle states of an open intention. */
export type ProactiveIntentionStatus =
  'open' | 'armed' | 'spoken' | 'dismissed' | 'resolved' | 'expired' | 'superseded';

/** Every status, in lifecycle order. Exported so callers can enumerate the closed set. */
export const PROACTIVE_INTENTION_STATUSES: readonly ProactiveIntentionStatus[] = Object.freeze([
  'open',
  'armed',
  'spoken',
  'dismissed',
  'resolved',
  'expired',
  'superseded',
]);

/** Why a consult stayed silent. The order here is the order `decideProactive` evaluates them in. */
export type ProactiveSilenceReason =
  | 'switch-off'
  | 'no-open-loop'
  | 'expired'
  | 'not-due'
  | 'already-spoken'
  | 'low-overlap'
  | 'low-confidence';

/** Every silence reason, in evaluation order. */
export const PROACTIVE_SILENCE_REASONS: readonly ProactiveSilenceReason[] = Object.freeze([
  'switch-off',
  'no-open-loop',
  'expired',
  'not-due',
  'already-spoken',
  'low-overlap',
  'low-confidence',
]);

/** The schema tag a decision carries across the provider boundary. */
export const PROACTIVE_DECISION_SCHEMA = 'operon.proactive.decision/1' as const;
/** The schema tag of a stored open loop. */
export const PROACTIVE_OPEN_LOOP_SCHEMA = 'operon.proactive.open-loop/1' as const;
/** The schema tag of a stored observation. */
export const PROACTIVE_OBSERVATION_SCHEMA = 'operon.proactive.observation/1' as const;

/**
 * The table names the proactive and session profiles write to.
 *
 * All new tables carry a `proactive.` / `session.` / `skill.` prefix so a store shared with the
 * existing memory tables cannot collide with them, and so a deployment can tell which rows an
 * opt-in profile owns. `sessionTurn` is the one table the six-table contract did not name: the
 * session window stores turns under it because `(sessionId, ordinal)` is the baseline identity and
 * the summary is only recomputable from the turn set it was derived from.
 */
export const PROACTIVE_TABLES = Object.freeze({
  openLoop: 'proactive.open_loop',
  observation: 'proactive.observation',
  spoken: 'proactive.spoken',
  sessionRegistry: 'session.registry',
  sessionSummary: 'session.summary',
  sessionTurn: 'session.turn',
  skillProvenance: 'skill.provenance',
} as const);

/** One table name the profiles write to. */
export type ProactiveTableName = (typeof PROACTIVE_TABLES)[keyof typeof PROACTIVE_TABLES];

/** An open intention: a promise, a to-do, or a fact waiting to be confirmed. */
export interface OpenLoop {
  readonly id: string;
  readonly sessionId: string;
  readonly text: string;
  readonly targets: readonly string[];
  status: ProactiveIntentionStatus;
  readonly createdAt: number;
  readonly dueAt?: number;
  resolvedAt?: number;
  /** Content digest of `text`, computed by a pure function. */
  readonly digest: string;
  /** The owner this intention belongs to; the cross-session boundary keys on it. */
  readonly owner?: string;
}

/** One observation offered to the proactive profile. */
export interface ProactiveObservation {
  readonly id: string;
  readonly sessionId: string;
  readonly text: string;
  /** Content digest of `text`, used for deduplication and echo suppression. */
  readonly digest: string;
  readonly at: number;
  readonly source?: string;
  readonly kind?: 'ui' | 'speech' | 'event';
}

/** One entry of the spoken ledger: what was said, about which loop, on which observation. */
export interface SpokenEntry {
  readonly sessionId: string;
  readonly intentionId: string;
  readonly observationDigest: string;
  readonly at: number;
}

/** What a consult answers: whether to speak, which loop, and why (or why not). */
export interface ProactiveDecision {
  readonly schema: typeof PROACTIVE_DECISION_SCHEMA;
  readonly intentionId: string | null;
  readonly observationDigest: string;
  readonly status: 'speak' | 'silent';
  readonly reason: ProactiveSilenceReason | 'speak';
  readonly score: number;
}

/** The switch as a value. */
export interface ProactiveSwitch {
  readonly enabled: boolean;
}

/** The four-layer switch input: programmatic boolean, `{ enabled }` option, environment string. */
export type ProactiveSwitchInput = boolean | { readonly enabled: boolean };
