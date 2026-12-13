/**
 * Two gates a compiled query passes before anything executes it: who may run it, and what shape it may be.
 *
 * ## Why authorisation runs first, and why that is a schema-leak decision
 *
 * The obvious order is shape first: refuse a malformed plan before asking who sent it. That order
 * answers a question the caller has no right to ask. An actor with no grant on `payroll` who sends
 * `SELECT x FROM payroll` and receives `unknown-column x` has just learned that `payroll` exists and
 * that `x` does not. Ten such probes map a schema the actor was never granted.
 *
 * So `admitGuardedQuery` reads the one field it needs to decide authority — the `from` table — checks
 * the grant, and only then reads the rest. A refused actor gets one answer for every table, whether it
 * exists or not: `no-grant`. This is the same judgement `compliance.ts` makes when `governedRead`
 * refuses rather than probing, applied one layer down.
 *
 * ## Why the AST is a closed shape rather than SQL text
 *
 * `O-68` promises "no DDL/DML/SERVICE; LIMIT required; declared tables only". Those three properties
 * are checkable in a string only by parsing it, and a parser is a second implementation of SQL whose
 * disagreements with the server are exactly the surface an injection needs. The compiler emits this
 * structure; the firewall checks the structure; the executor renders it. There is no point at which a
 * caller-supplied string is interpreted, so `; DROP TABLE` is not refused — it cannot be expressed.
 *
 * `operation` is a one-member union (`'select'`) at the type level and checked at runtime, which is the
 * pair that makes "an INSERT plan is refused" a fact about the data rather than about the compiler.
 */

import { tableIndex, type CatalogSnapshot } from './catalog.js';

/** What an actor is trying to do with a table. */
export type Operation = 'aggregate' | 'export' | 'read';

/** The operations as a list, in code-point order so a policy's rendering is stable. */
export const OPERATIONS: readonly Operation[] = Object.freeze(['aggregate', 'export', 'read']);

/** One permission: a role may perform these operations on this table. */
export type Grant = {
  readonly role: string;
  readonly table: string;
  readonly operations: readonly Operation[];
};

/** Who is asking. `roles` is a list because a person holds several. */
export type Actor = {
  readonly id: string;
  readonly roles: readonly string[];
};

/** Why an operation is not admitted. */
export type OperationRefusal = 'no-grant' | 'operation-not-granted';

/** One sentence per refusal. */
export const OPERATION_REFUSAL_MEANING: Readonly<Record<OperationRefusal, string>> = Object.freeze({
  'no-grant': 'the actor holds no role this table is granted to, and there is no default',
  'operation-not-granted':
    'the actor reaches this table through a role that was not granted this operation on it',
});

/** The refusals as a list. */
export const OPERATION_REFUSALS: readonly OperationRefusal[] = Object.freeze(
  Object.keys(OPERATION_REFUSAL_MEANING) as OperationRefusal[],
);

/** The verdict. `grant` is the index of the permission that allowed it, for the audit trail. */
export type OperationDecision =
  | { readonly allowed: true; readonly grant: number; readonly role: string }
  | { readonly allowed: false; readonly refusal: OperationRefusal };

/**
 * The authorisation truth table.
 *
 * Every input is decided by a matching grant; there is no wildcard role, no wildcard table, and no
 * branch that returns `allowed` when nothing matched. That last absence is the whole contract, and it is
 * asserted exhaustively in the tests rather than described here: over a policy of *n* grants and an
 * actor holding *r* roles, the decision is `allowed` for exactly the (role, table, operation) triples
 * the policy names.
 *
 * When two grants match, the lowest index is reported. The decision cannot depend on that choice —
 * either grant admits the operation — but the audit record should not depend on iteration order either.
 */
export function admitOperation(
  policy: readonly Grant[],
  actor: Actor,
  table: string,
  operation: Operation,
): OperationDecision {
  let reached = false;
  for (const [index, grant] of policy.entries()) {
    if (grant.table !== table) continue;
    if (!actor.roles.includes(grant.role)) continue;
    reached = true;
    if (grant.operations.includes(operation)) {
      return { allowed: true, grant: index, role: grant.role };
    }
  }
  // `reached` separates "your role does not cover this table" from "your role covers this table but not
  // this operation". The two need different fixes — a new grant versus a widened one — and a single
  // refusal would send the operator to the wrong one.
  return { allowed: false, refusal: reached ? 'operation-not-granted' : 'no-grant' };
}

/** What a column of a compiled plan is. */
export type Aggregate = 'avg' | 'count' | 'max' | 'min' | 'sum';

/** The aggregates as a list. */
export const AGGREGATES: readonly Aggregate[] = Object.freeze([
  'avg',
  'count',
  'max',
  'min',
  'sum',
]);

/** One selected column. `table: ''` means unqualified, which is admitted only when unambiguous. */
export type QueryColumn = {
  readonly table: string;
  readonly column: string;
  readonly aggregate: Aggregate | null;
};

/** A read-only plan. The compiler produces this; nothing else should. */
export type QueryPlan = {
  readonly operation: 'select';
  readonly from: string;
  readonly columns: readonly QueryColumn[];
  readonly joins: readonly string[];
  readonly limit: number;
};

/** Why a plan's shape is not admissible. */
export type ShapeRefusal =
  | 'not-a-plan'
  | 'not-a-select'
  | 'no-columns'
  | 'unknown-table'
  | 'repeated-join'
  | 'unknown-column'
  | 'ambiguous-column'
  | 'unknown-aggregate'
  | 'missing-limit'
  | 'limit-not-an-integer'
  | 'limit-out-of-range';

/** One sentence per refusal. */
export const SHAPE_REFUSAL_MEANING: Readonly<Record<ShapeRefusal, string>> = Object.freeze({
  'not-a-plan': 'the value is not a record, so it describes no query',
  'not-a-select': 'the plan is not a read, and this layer executes reads only',
  'no-columns': 'a query selecting nothing cannot be executed or scored',
  'unknown-table': 'the plan names a table the catalogue does not hold',
  'repeated-join': 'the plan joins one table twice, which needs an alias this shape does not carry',
  'unknown-column': 'the plan selects or filters a column its table does not have',
  'ambiguous-column': 'an unqualified column exists in more than one table in scope',
  'unknown-aggregate': 'the plan asks for an aggregation that is not in the closed set',
  'missing-limit': 'a read with no limit can return the table, which is not a query but a copy',
  'limit-not-an-integer': 'a limit that is not a whole number cannot bound anything',
  'limit-out-of-range':
    'a limit of zero returns nothing and a limit above the ceiling is not a bound',
});

/** The refusals as a list. */
export const SHAPE_REFUSALS: readonly ShapeRefusal[] = Object.freeze(
  Object.keys(SHAPE_REFUSAL_MEANING) as ShapeRefusal[],
);

/** The ceiling a plan may ask for. One constant, so the bound is a number a reader can find. */
export const DEFAULT_MAX_LIMIT = 1000;

/** One shape problem, at the path of the value that caused it. */
export type ShapeProblem = {
  readonly path: string;
  readonly refusal: ShapeRefusal;
  readonly detail: string;
};

/** Either the normalised plan, or every reason it is not one. */
export type ShapeAdmission =
  | { readonly ok: true; readonly plan: QueryPlan }
  | { readonly ok: false; readonly problems: readonly ShapeProblem[] };

/** Either the plan, or which gate refused it. */
export type GuardedAdmission =
  | { readonly ok: true; readonly plan: QueryPlan }
  | {
      readonly ok: false;
      readonly layer: 'authorisation' | 'shape';
      readonly refusal: OperationRefusal | ShapeRefusal;
      readonly detail: string;
    };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function problem(path: string, refusal: ShapeRefusal, detail: string): ShapeProblem {
  return { path, refusal, detail: `${path}: ${detail}. ${SHAPE_REFUSAL_MEANING[refusal]}` };
}

/**
 * Read the tables a plan joins, with the two properties the rest of the check depends on: every name is
 * declared, and no name appears twice.
 */
function readScope(
  value: unknown,
  snapshot: CatalogSnapshot,
  from: string,
  problems: ShapeProblem[],
): readonly string[] {
  // The `from` table is in scope whether or not anything is joined to it. Returning `[]` here would
  // make every column of a single-table plan unresolvable, which is the plan most queries are.
  if (value === undefined) return Object.freeze([from]);
  if (!Array.isArray(value)) {
    problems.push(problem('$.joins', 'unknown-table', `expected a list, found ${describe(value)}`));
    return Object.freeze([from]);
  }
  const declared = tableIndex(snapshot);
  const scope: string[] = [from];
  for (const [index, entry] of value.entries()) {
    const at = `$.joins[${index}]`;
    if (typeof entry !== 'string' || !declared.has(entry)) {
      problems.push(
        problem(at, 'unknown-table', `${describe(entry)} is not a table in this catalogue`),
      );
      continue;
    }
    // A second join of the same table is a different query, and expressing it needs an alias this shape
    // does not have. Refusing is the only answer that is not silently wrong.
    if (scope.includes(entry)) {
      problems.push(problem(at, 'repeated-join', `${entry} is already in scope`));
      continue;
    }
    scope.push(entry);
  }
  return Object.freeze(scope);
}

/** Read the selected columns against the scope. */
function readColumns(
  value: unknown,
  snapshot: CatalogSnapshot,
  scope: readonly string[],
  problems: ShapeProblem[],
): readonly QueryColumn[] {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(
      problem('$.columns', 'no-columns', `expected a non-empty list, found ${describe(value)}`),
    );
    return Object.freeze([]);
  }
  const declared = tableIndex(snapshot);
  const columns: QueryColumn[] = [];
  for (const [index, entry] of value.entries()) {
    const at = `$.columns[${index}]`;
    if (!isRecord(entry)) {
      problems.push(problem(at, 'no-columns', `expected a record, found ${describe(entry)}`));
      continue;
    }
    const table = entry['table'];
    const column = entry['column'];
    if (typeof column !== 'string' || column.trim() === '') {
      problems.push(
        problem(
          `${at}.column`,
          'unknown-column',
          `expected a column name, found ${describe(column)}`,
        ),
      );
      continue;
    }
    const aggregate = entry['aggregate'];
    if (
      aggregate !== undefined &&
      aggregate !== null &&
      (typeof aggregate !== 'string' || !AGGREGATES.includes(aggregate as Aggregate))
    ) {
      problems.push(
        problem(
          `${at}.aggregate`,
          'unknown-aggregate',
          `${describe(aggregate)} is not one of ${AGGREGATES.join(', ')}`,
        ),
      );
      continue;
    }
    const name = column.trim();
    let resolved = '';
    if (table !== undefined && table !== null && typeof table !== 'string') {
      problems.push(
        problem(`${at}.table`, 'unknown-table', `expected a table name, found ${describe(table)}`),
      );
      continue;
    }
    if (typeof table === 'string' && table.trim() !== '') {
      const target = declared.get(table.trim());
      if (target === undefined || !scope.includes(table.trim())) {
        problems.push(problem(`${at}.table`, 'unknown-table', `${table.trim()} is not in scope`));
        continue;
      }
      if (!target.columns.some((entry2) => entry2.name === name)) {
        problems.push(
          problem(`${at}.column`, 'unknown-column', `${table.trim()} has no column ${name}`),
        );
        continue;
      }
      resolved = table.trim();
    } else {
      // Unqualified: admitted only when exactly one table in scope has the column, because the other
      // two answers are a guess and a server error.
      const holders = scope.filter((candidate) => {
        const target = declared.get(candidate);
        return target !== undefined && target.columns.some((entry2) => entry2.name === name);
      });
      if (holders.length === 0) {
        problems.push(
          problem(`${at}.column`, 'unknown-column', `no table in scope has a column ${name}`),
        );
        continue;
      }
      if (holders.length > 1) {
        problems.push(
          problem(`${at}.column`, 'ambiguous-column', `${name} exists in ${holders.join(', ')}`),
        );
        continue;
      }
      resolved = holders[0] as string;
    }
    columns.push(
      Object.freeze({
        table: resolved,
        column: name,
        aggregate: (aggregate ?? null) as Aggregate | null,
      }),
    );
  }
  return Object.freeze(columns);
}

/** Read the limit. A bound is what separates a query from a copy of the table. */
function readLimit(value: unknown, maxLimit: number, problems: ShapeProblem[]): number {
  if (value === undefined || value === null) {
    problems.push(problem('$.limit', 'missing-limit', 'no limit was declared'));
    return 0;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    problems.push(
      problem('$.limit', 'limit-not-an-integer', `${describe(value)} is not a whole number`),
    );
    return 0;
  }
  if (value < 1 || value > maxLimit) {
    problems.push(problem('$.limit', 'limit-out-of-range', `${value} is outside 1..${maxLimit}`));
    return 0;
  }
  return value;
}

/** The limits a plan may be admitted under. */
export type AdmissionOptions = {
  readonly maxLimit?: number;
};

/**
 * Check a plan's shape against a catalogue.
 *
 * Takes `unknown`: the plan may have been parsed from JSON, replayed from a queue, or hand-written by
 * a caller who believed the type. Every check here is one of those cases.
 */
export function admitQuery(
  value: unknown,
  snapshot: CatalogSnapshot,
  options: AdmissionOptions = {},
): ShapeAdmission {
  const maxLimit = options.maxLimit ?? DEFAULT_MAX_LIMIT;
  if (!isRecord(value)) {
    return {
      ok: false,
      problems: Object.freeze([
        problem('$', 'not-a-plan', `expected a record, found ${describe(value)}`),
      ]),
    };
  }
  const problems: ShapeProblem[] = [];
  if (value['operation'] !== 'select') {
    problems.push(
      problem('$.operation', 'not-a-select', `${describe(value['operation'])} is not a read`),
    );
    return { ok: false, problems: Object.freeze(problems) };
  }
  const from = value['from'];
  if (typeof from !== 'string' || !tableIndex(snapshot).has(from)) {
    problems.push(
      problem('$.from', 'unknown-table', `${describe(from)} is not a table in this catalogue`),
    );
    return { ok: false, problems: Object.freeze(problems) };
  }
  const scope = readScope(value['joins'], snapshot, from, problems);
  const columns = readColumns(value['columns'], snapshot, scope, problems);
  const limit = readLimit(value['limit'], maxLimit, problems);
  if (problems.length > 0) return { ok: false, problems: Object.freeze(problems) };
  return {
    ok: true,
    plan: Object.freeze({
      operation: 'select',
      from,
      columns,
      joins: scope.slice(1),
      limit,
    }),
  };
}

/**
 * Authorise, then admit.
 *
 * The order is the security property: see the module comment. A plan whose `from` cannot even be read
 * is a shape refusal without an authorisation check, because there is no table to have an opinion about.
 */
export function admitGuardedQuery(
  value: unknown,
  snapshot: CatalogSnapshot,
  policy: readonly Grant[],
  actor: Actor,
  operation: Operation,
  options: AdmissionOptions = {},
): GuardedAdmission {
  if (!isRecord(value) || typeof value['from'] !== 'string') {
    return {
      ok: false,
      layer: 'shape',
      refusal: 'not-a-plan',
      detail: `the value has no readable table to authorise. ${SHAPE_REFUSAL_MEANING['not-a-plan']}`,
    };
  }
  const decision = admitOperation(policy, actor, value['from'], operation);
  if (!decision.allowed) {
    return {
      ok: false,
      layer: 'authorisation',
      refusal: decision.refusal,
      detail: `${actor.id} may not ${operation} ${value['from']}. ${OPERATION_REFUSAL_MEANING[decision.refusal]}`,
    };
  }
  const admission = admitQuery(value, snapshot, options);
  if (!admission.ok) {
    const first = admission.problems[0] as ShapeProblem;
    return { ok: false, layer: 'shape', refusal: first.refusal, detail: first.detail };
  }
  return { ok: true, plan: admission.plan };
}
