/**
 * The isolation contract: a write carries a scope, a read names the dimensions it is allowed to see,
 * and a row with no scope is legacy rather than "everybody's".
 *
 * ## Why this is a separate module from `Storage`
 *
 * The storage port is four backends (`SqlStorage`, `PgStorage`, `IdbStorage`, `MemoryStorage`) and a
 * host's own adapter. A rule enforced once in a shared pure function is a rule every backend applies
 * the same way; a rule copied into four query paths is four chances to differ on the one thing that
 * must not differ. So the validation, the verdict and the SQL predicate live here, in `cortex-core`,
 * with no I/O and no clock, and each backend only has to store the five fields and call these.
 *
 * ## The dimensions
 *
 * `teamId` and `taskId` are optional; `userId`, `agentId` and `sessionId` are required on a write.
 * The optional pair exists because personal use has no team and most work has no task, while a
 * write that cannot say whose it is has no boundary to enforce. A filter must name at least one
 * dimension: "match everything" is what an absent predicate already means, and spelling it as an
 * empty filter would make a mistyped scope look like an intentional full read.
 *
 * ## Legacy rows
 *
 * Rows written before scopes existed carry no scope. They are never silently admitted: the default
 * verdict for a scope-less row is `mismatch`, the SQL predicate excludes them with
 * `scope_user IS NOT NULL`, and a caller who has audited its store opts in explicitly with
 * `includeLegacy: true`. That is what keeps "upgrade the library" from being the same event as
 * "expose every row written yesterday".
 *
 * ## What is deliberately not here
 *
 * No policy engine and no notion of a tenant's roles. This contract answers "which rows belong to
 * this scope", not "may this caller see this dimension"; the answer to the second question stays
 * with the host, which is also why the fields are opaque strings.
 */

/** The scope a write is made under. `userId`, `agentId` and `sessionId` must be present and non-empty. */
export type IsolationContext = {
  readonly teamId?: string;
  readonly userId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly taskId?: string;
};

/** The dimensions a read filters on. At least one must be present and non-empty. */
export type IsolationFilter = {
  readonly teamId?: string;
  readonly userId?: string;
  readonly agentId?: string;
  readonly sessionId?: string;
  readonly taskId?: string;
};

/** Extra read options that change how scope-less rows are treated. */
type IsolationReadOptions = {
  /** Admit legacy rows (rows written without a scope). Default false, so they are hidden. */
  readonly includeLegacy?: boolean;
};

/** Raised when a scope or filter names an empty or non-string field, or a filter names none. */
export class IsolationError extends Error {
  readonly field: string;

  constructor(field: string, detail: string) {
    super(`isolation ${field}: ${detail}`);
    this.name = 'IsolationError';
    this.field = field;
  }
}

const FIELDS = ['teamId', 'userId', 'agentId', 'sessionId', 'taskId'] as const;
type IsolationField = (typeof FIELDS)[number];

const REQUIRED: ReadonlySet<IsolationField> = new Set(['userId', 'agentId', 'sessionId']);

/** The SQL column each dimension is stored in; the clause builder and the backends share one map. */
const ISOLATION_COLUMNS: Readonly<Record<IsolationField, string>> = Object.freeze({
  teamId: 'scope_team',
  userId: 'scope_user',
  agentId: 'scope_agent',
  sessionId: 'scope_session',
  taskId: 'scope_task',
});

/**
 * Read one dimension, refusing any present value that is not a non-empty string.
 *
 * Trimming rather than accepting `' '` as a scope: two scopes that differ only by whitespace are the
 * same scope typed twice, and a filter that trims and a write that did not would never meet.
 */
function readField(
  source: Readonly<Record<string, unknown>>,
  field: IsolationField,
): string | undefined {
  const raw = source[field];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new IsolationError(field, 'must be a non-empty string');
  }
  return raw.trim();
}

/** Validate and normalise a write scope, returning a frozen copy with trimmed fields. */
export function assertIsolation(context: IsolationContext): IsolationContext {
  const source = context as unknown as Readonly<Record<string, unknown>>;
  const out: Record<string, string> = {};
  for (const field of FIELDS) {
    const value = readField(source, field);
    if (value === undefined) {
      if (REQUIRED.has(field)) {
        throw new IsolationError(field, 'is required on a write scope');
      }
      continue;
    }
    out[field] = value;
  }
  return Object.freeze(out) as IsolationContext;
}

/** Validate and normalise a read filter, so every backend rejects an empty or malformed filter. */
export function assertIsolationFilter(filter: IsolationFilter): IsolationFilter {
  const source = filter as unknown as Readonly<Record<string, unknown>>;
  const out: Record<string, string> = {};
  let named = 0;
  for (const field of FIELDS) {
    const value = readField(source, field);
    if (value === undefined) continue;
    out[field] = value;
    named += 1;
  }
  if (named === 0) {
    throw new IsolationError('filter', 'must name at least one dimension');
  }
  return Object.freeze(out) as IsolationFilter;
}

/** Whether a present row's scope satisfies a validated filter. */
function verdictOf(scope: IsolationContext, filter: IsolationFilter): boolean {
  for (const field of FIELDS) {
    const wanted = filter[field];
    if (wanted !== undefined && scope[field] !== wanted) return false;
  }
  return true;
}

/**
 * Whether a row may be returned under a filter.
 *
 * `scope` is the row's own scope, or nothing for a row written before scopes existed. Legacy rows
 * are refused unless `includeLegacy` is explicitly true. The filter is validated here rather than
 * by the caller because every backend calls this function and a backend that forgot to validate
 * would silently turn an empty filter into "all rows".
 */
export function rowMatchesIsolation(
  scope: IsolationContext | null | undefined,
  filter: IsolationFilter,
  options: IsolationReadOptions = {},
): boolean {
  const wanted = assertIsolationFilter(filter);
  if (scope === null || scope === undefined) return options.includeLegacy === true;
  return verdictOf(scope, wanted);
}

/** A WHERE fragment and the bound values it needs, in placeholder order. */
type IsolationWhere = {
  readonly clause: string;
  readonly params: readonly string[];
};

/**
 * The SQL predicate for a filter, for a backend that pushes the filter into its query.
 *
 * Every value is a bound parameter and every column comes from {@link ISOLATION_COLUMNS}, so the
 * clause is a constant shape. Legacy rows are excluded by `scope_user IS NOT NULL` (the user id is
 * required on every scoped write, so its nullness is the scope marker) unless `includeLegacy` is
 * true, in which case the clause admits the legacy rows explicitly.
 */
export function buildIsolationWhere(
  filter: IsolationFilter,
  options: IsolationReadOptions = {},
): IsolationWhere {
  const wanted = assertIsolationFilter(filter);
  const conditions: string[] = [];
  const params: string[] = [];
  for (const field of FIELDS) {
    const value = wanted[field];
    if (value === undefined) continue;
    conditions.push(`${ISOLATION_COLUMNS[field]} = ?`);
    params.push(value);
  }
  const matched = conditions.join(' AND ');
  const clause =
    options.includeLegacy === true
      ? `(scope_user IS NULL OR (${matched}))`
      : `scope_user IS NOT NULL AND ${matched}`;
  return { clause, params };
}
