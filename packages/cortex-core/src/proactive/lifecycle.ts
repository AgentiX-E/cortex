/**
 * The open-loop lifecycle: one pure transition function over a closed event set.
 *
 * ## Why illegal transitions do not throw
 *
 * A transition is driven by evidence (an observation, a due time, a person's dismissal), and
 * evidence arrives out of order in real sessions: an expiry can race a resolution, a dismissal can
 * arrive after the loop was resolved. A throw would turn "this event does not apply any more" into
 * a failed turn. The outcome therefore keeps the state unchanged and names the refusal
 * (`terminal` when the state is final, `illegal` when the event is not defined from that state),
 * and `transition` returns the state alone for callers that do not need the reason.
 *
 * The one event that is always accepted is `observe`: recording an observation never changes a
 * loop's state, and reporting it as refused would make the caller treat "we saw something" as an
 * error on every terminal loop.
 */

import type { OpenLoop, ProactiveIntentionStatus } from './types.js';

/** The closed set of lifecycle events. */
export type LifecycleEvent =
  'observe' | 'arm' | 'speak' | 'dismiss' | 'resolve' | 'expire' | 'supersede';

/** Every event, in documentation order. */
export const LIFECYCLE_EVENTS: readonly LifecycleEvent[] = Object.freeze([
  'observe',
  'arm',
  'speak',
  'dismiss',
  'resolve',
  'expire',
  'supersede',
]);

/** Why an event left the state unchanged. */
export type LifecycleRefusal = 'terminal' | 'illegal';

/** The result of applying one event: the next state and whether the event was accepted. */
export type TransitionOutcome = {
  readonly state: OpenLoop;
  readonly applied: boolean;
  readonly refusal?: LifecycleRefusal;
};

/** The fields a new open loop is made of; `status` always starts at `open`. */
export type OpenLoopSeed = Omit<OpenLoop, 'status' | 'resolvedAt'>;

/** Start a loop in the `open` state. Pure: the seed is copied into a fresh object. */
export function initialState(seed: OpenLoopSeed): OpenLoop {
  return { ...seed, status: 'open' };
}

/** Terminal states: nothing moves out of them. */
const TERMINAL: ReadonlySet<ProactiveIntentionStatus> = new Set<ProactiveIntentionStatus>([
  'dismissed',
  'resolved',
  'expired',
  'superseded',
]);

/** Which states each event is defined from. `observe` is handled separately (always accepted). */
const ALLOWED: Readonly<
  Record<Exclude<LifecycleEvent, 'observe'>, readonly ProactiveIntentionStatus[]>
> = Object.freeze({
  arm: ['open'],
  speak: ['open', 'armed'],
  dismiss: ['open', 'armed'],
  resolve: ['open', 'armed', 'spoken'],
  expire: ['open', 'armed', 'spoken'],
  supersede: ['open', 'armed'],
});

/** The state each event moves to when it is accepted. */
const NEXT_STATUS: Readonly<Record<Exclude<LifecycleEvent, 'observe'>, ProactiveIntentionStatus>> =
  {
    arm: 'armed',
    speak: 'spoken',
    dismiss: 'dismissed',
    resolve: 'resolved',
    expire: 'expired',
    supersede: 'superseded',
  };

/** Whether a state is terminal (no event but `observe` is accepted from it). */
export function isTerminal(status: ProactiveIntentionStatus): boolean {
  return TERMINAL.has(status);
}

/**
 * Apply one event and report whether it was accepted.
 *
 * `now` is the injected clock the caller passes; it is used only by `resolve` to stamp
 * `resolvedAt` (the one timestamp the model carries besides creation and due time).
 */
export function transitionOutcome(
  state: OpenLoop,
  event: LifecycleEvent,
  now: number,
): TransitionOutcome {
  if (event === 'observe') return { state, applied: true };

  const allowed = ALLOWED[event];
  if (!allowed.includes(state.status)) {
    return { state, applied: false, refusal: isTerminal(state.status) ? 'terminal' : 'illegal' };
  }

  const status = NEXT_STATUS[event];
  if (event === 'resolve') return { state: { ...state, status, resolvedAt: now }, applied: true };
  return { state: { ...state, status }, applied: true };
}

/** Apply one event and return the next state; refusals keep the state unchanged. */
export function transition(state: OpenLoop, event: LifecycleEvent, now: number): OpenLoop {
  return transitionOutcome(state, event, now).state;
}
