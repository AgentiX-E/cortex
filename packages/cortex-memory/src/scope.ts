/**
 * Scope and policy inputs for the question-answering surface.
 *
 * ## What Cortex owns and what the host owns
 *
 * Cortex is policy-engine-agnostic. It accepts a neutral scope descriptor and, when the host has one, a
 * decision port: a predicate evaluated per candidate row before anything is ranked or rendered. It does
 * not embed a policy engine, does not know what a tenant or a purpose means, and does not default an
 * absent scope to permissive. The product owns the *enforcement* of the two rules it can state without
 * knowing the host's policy: a shared reader never receives a private row, and a request without a valid
 * scope receives no evidence and no model call.
 *
 * ## Fail-closed, in four statements
 *
 * 1. A missing or malformed scope is `out-of-scope`. The check runs before any row is read, so the
 *    refusal costs no model call and surfaces no evidence.
 * 2. Under `visibility: 'shared'`, a row the host marks `private` is never admitted. With no policy port
 *    it is skipped (the default is `private`, so a host that never marked a row shared reads nothing --
 *    the safe default rather than an accidental leak).
 * 3. A policy port that returns `'allow'` for a private row under a shared scope is contradicting the
 *    row's own visibility. That contradiction is a hard error ({@link ScopeError}), not a filter: the
 *    one thing a fail-closed boundary must not do is resolve a conflict in the permissive direction.
 * 4. If every candidate is denied, the result is a typed refusal (`policy-denied`, or `out-of-scope`
 *    when any row was declared outside the scope), which is how the answer surface reaches zero model
 *    calls with a machine-readable reason.
 *
 * ## Pre-ranking, not post-ranking
 *
 * The predicate is evaluated on candidate rows **before** scoring and before a prompt is built. A
 * post-filter would let a denied row influence the ranking of the rows that survive (a turn's score is a
 * function of the query, and selection is relative to the pool), and it would put restricted text inside
 * the ranking pass for no gain. Pre-filtering keeps the ranking a function of exactly the admissible
 * set, which is also what makes {@link applyScope} a pure function of its inputs.
 */

/** Where a row lives: the owner's store or the shared one. */
export type RowVisibility = 'private' | 'shared';

/**
 * A neutral scope descriptor, supplied by the host on each read.
 *
 * Every field beyond `visibility` is optional and opaque to Cortex: the host's decision port reads them
 * and Cortex passes them through unchanged. `visibility` is required because it is the one axis Cortex
 * enforces itself.
 */
export type QaScope = {
  /** The reader's visibility. `shared` restricts reads to rows the host marks `shared`. */
  readonly visibility: RowVisibility;
  /** Tenant or organization identifier, opaque to Cortex. */
  readonly tenant?: string | undefined;
  /** The task scope of the read, when the host distinguishes a task from the reader's visibility. */
  readonly task?: RowVisibility | undefined;
  /** Subject claims or attributes the host may evaluate, opaque to Cortex. */
  readonly subject?: Readonly<Record<string, readonly string[]>> | undefined;
  /** Why the read happens, opaque to Cortex. */
  readonly purpose?: string | undefined;
  /** Caller context the host's policy may inspect, opaque to Cortex. */
  readonly context?: string | undefined;
};

/** One candidate row as retrieval sees it, before visibility is attached. */
export type ScopeCandidate = {
  readonly id: string;
  readonly sessionId: string;
  readonly ordinal: number;
  readonly text: string;
  readonly at: number;
};

/** One candidate row with its resolved visibility, as the host predicate sees it. */
export type ScopeRow = ScopeCandidate & {
  readonly visibility: RowVisibility;
};

/** What the host's predicate decides for one row. */
export type ScopeDecision = 'allow' | 'deny' | 'out-of-scope';

/**
 * The host's decision port. Implementations are pure reads of `(row, scope)`.
 *
 * The port is the whole of the host's policy engine as far as Cortex is concerned; Cortex neither
 * caches its answers across calls nor interprets the scope fields it is given.
 */
export type PolicyPort = {
  readonly read: (row: ScopeRow, scope: QaScope) => ScopeDecision;
};

/** How the host marks a candidate row's visibility. Absent means every row is `private`. */
export type VisibilityOf = (row: ScopeCandidate) => RowVisibility;

/**
 * Raised when the host's predicate admits a private row into a shared scope.
 *
 * A named error rather than a filtered row because the two events are different facts: filtering is the
 * system doing its job, and this is two layers disagreeing about what the boundary is.
 */
export class ScopeError extends Error {
  readonly code = 'scope-violation' as const;

  constructor(detail: string) {
    super(`scope violation: ${detail}`);
    this.name = 'ScopeError';
  }
}

/** Whether the value is a usable scope. Anything else is refused rather than defaulted. */
export function validScope(value: unknown): value is QaScope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const scope = value as Record<string, unknown>;
  if (scope['visibility'] !== 'private' && scope['visibility'] !== 'shared') return false;
  const tenant = scope['tenant'];
  if (tenant !== undefined && (typeof tenant !== 'string' || tenant.trim() === '')) return false;
  return true;
}

/** Why a scope call stopped short of a set of rows. */
export type ScopeRefusal = 'out-of-scope' | 'policy-denied';

/** The outcome of applying a scope to a candidate set. */
export type ScopeResult =
  | { readonly ok: true; readonly admitted: readonly ScopeRow[]; readonly denied: number }
  | { readonly ok: false; readonly refusal: ScopeRefusal; readonly detail: string };

/**
 * Apply the scope and the host predicate to candidate rows, before ranking.
 *
 * Rows keep their input order, so the result is deterministic for a given input. The `denied` count is
 * the number of visible rows the host's predicate refused or the shared boundary filtered; it is what
 * makes a scope that admitted nothing distinguishable from an empty corpus at the caller.
 */
export function applyScope(
  candidates: readonly ScopeCandidate[],
  scope: unknown,
  options: {
    readonly policy?: PolicyPort | undefined;
    readonly visibilityOf?: VisibilityOf | undefined;
  } = {},
): ScopeResult {
  if (!validScope(scope)) {
    return {
      ok: false,
      refusal: 'out-of-scope',
      detail:
        'a read needs a scope with visibility "private" or "shared" and, if named, a non-empty tenant',
    };
  }
  if (candidates.length === 0) return { ok: true, admitted: [], denied: 0 };
  const { policy, visibilityOf } = options;
  const admitted: ScopeRow[] = [];
  let denied = 0;
  let outside = 0;
  for (const candidate of candidates) {
    const visibility = visibilityOf === undefined ? 'private' : visibilityOf(candidate);
    const row: ScopeRow = { ...candidate, visibility };
    const decision: ScopeDecision = policy === undefined ? 'allow' : policy.read(row, scope);
    if (decision === 'out-of-scope') {
      outside += 1;
      continue;
    }
    if (decision === 'deny') {
      denied += 1;
      continue;
    }
    if (scope.visibility === 'shared' && visibility === 'private') {
      if (policy !== undefined) {
        throw new ScopeError(
          `row ${JSON.stringify(candidate.id)} is private and the shared scope's policy admitted it: ` +
            'a private row must never enter a shared prompt, so the contradiction fails closed',
        );
      }
      denied += 1;
      continue;
    }
    admitted.push(row);
  }
  if (admitted.length === 0) {
    if (outside > 0) {
      return {
        ok: false,
        refusal: 'out-of-scope',
        detail: `the policy port placed ${String(outside)} row(s) outside this scope and admitted none`,
      };
    }
    return {
      ok: false,
      refusal: 'policy-denied',
      detail: `the policy port denied all ${String(denied)} row(s) for this scope`,
    };
  }
  return { ok: true, admitted, denied: denied + outside };
}
