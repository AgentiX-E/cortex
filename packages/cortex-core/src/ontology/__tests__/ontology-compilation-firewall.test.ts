import { describe, expect, it } from 'vitest';

import {
  AGGREGATES,
  DEFAULT_MAX_LIMIT,
  OPERATIONS,
  OPERATION_REFUSALS,
  OPERATION_REFUSAL_MEANING,
  SHAPE_REFUSALS,
  SHAPE_REFUSAL_MEANING,
  admitGuardedQuery,
  admitOperation,
  admitQuery,
  type Actor,
  type Operation,
  type ShapeRefusal,
} from '../compilation/firewall.js';
import { POLICY, shop } from './fixtures/compilation.js';

const ANALYST: Actor = { id: 'ada', roles: ['analyst'] };
const STRANGER: Actor = { id: 'eve', roles: [] };

function refusalOf(plan: unknown): readonly string[] {
  const admission = admitQuery(plan, shop());
  if (admission.ok) throw new Error('expected a refusal');
  return admission.problems.map((problem) => problem.refusal);
}

describe('admitOperation', () => {
  it('admits exactly the triples the policy names, over every role, table and operation', () => {
    const roles = ['analyst', 'viewer', ''];
    const tables = ['customers', 'orders', 'products'];
    for (const role of roles) {
      for (const table of tables) {
        for (const operation of OPERATIONS) {
          const decision = admitOperation(POLICY, { id: 'x', roles: [role] }, table, operation);
          const expected = POLICY.some(
            (grant) =>
              grant.role === role &&
              grant.table === table &&
              (grant.operations as readonly Operation[]).includes(operation),
          );
          expect(decision.allowed).toBe(expected);
        }
      }
    }
  });

  it('denies by default: no grant, no allow, whichever role the actor holds', () => {
    for (const operation of OPERATIONS) {
      const decision = admitOperation([], ANALYST, 'orders', operation);
      expect(decision.allowed).toBe(false);
      if (!decision.allowed) expect(decision.refusal).toBe('no-grant');
    }
    const stranger = admitOperation(POLICY, STRANGER, 'orders', 'read');
    expect(stranger.allowed).toBe(false);
    if (!stranger.allowed) expect(stranger.refusal).toBe('no-grant');
  });

  it('separates "no grant for this table" from "no grant for this operation"', () => {
    const wrongOperation = admitOperation(POLICY, ANALYST, 'customers', 'aggregate');
    expect(wrongOperation.allowed).toBe(false);
    if (!wrongOperation.allowed) expect(wrongOperation.refusal).toBe('operation-not-granted');
    const wrongTable = admitOperation(POLICY, ANALYST, 'products', 'read');
    expect(wrongTable.allowed).toBe(false);
    if (!wrongTable.allowed) expect(wrongTable.refusal).toBe('no-grant');
  });

  it('reports the lowest matching grant, so an audit row does not depend on iteration order', () => {
    const policy = [
      { role: 'analyst', table: 'orders', operations: ['read'] as const },
      { role: 'auditor', table: 'orders', operations: ['read'] as const },
    ];
    const decision = admitOperation(
      policy,
      { id: 'x', roles: ['auditor', 'analyst'] },
      'orders',
      'read',
    );
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.grant).toBe(0);
      expect(decision.role).toBe('analyst');
    }
  });

  it('names one sentence per refusal, and no refusal without one', () => {
    expect(OPERATION_REFUSALS).toHaveLength(Object.keys(OPERATION_REFUSAL_MEANING).length);
    for (const refusal of OPERATION_REFUSALS)
      expect(OPERATION_REFUSAL_MEANING[refusal]).toMatch(/\S/);
  });
});

describe('admitQuery', () => {
  it('admits a plan and normalises an unqualified column to the table that holds it', () => {
    const admission = admitQuery(
      {
        operation: 'select',
        from: 'orders',
        joins: ['customers'],
        columns: [{ column: 'region' }, { table: 'orders', column: 'total', aggregate: 'sum' }],
        limit: 100,
      },
      shop(),
    );
    expect(admission.ok).toBe(true);
    if (admission.ok) {
      expect(admission.plan.columns).toEqual([
        { table: 'customers', column: 'region', aggregate: null },
        { table: 'orders', column: 'total', aggregate: 'sum' },
      ]);
      expect(admission.plan.joins).toEqual(['customers']);
      expect(admission.plan.limit).toBe(100);
    }
  });

  it('admits a plan without joins', () => {
    const admission = admitQuery(
      {
        operation: 'select',
        from: 'orders',
        columns: [{ table: 'orders', column: 'id' }],
        limit: 1,
      },
      shop(),
    );
    expect(admission.ok).toBe(true);
    if (admission.ok) expect(admission.plan.joins).toEqual([]);
  });

  it('refuses a value that is not a plan', () => {
    expect(refusalOf(null)).toEqual(['not-a-plan']);
  });

  it('refuses anything that is not a read, before reading anything else', () => {
    expect(refusalOf({ operation: 'insert', from: 'orders' })).toEqual(['not-a-select']);
    expect(refusalOf({ from: 'orders' })).toEqual(['not-a-select']);
  });

  it('refuses a table the catalogue does not hold', () => {
    expect(refusalOf({ operation: 'select', from: 'invoices' })).toEqual(['unknown-table']);
    expect(refusalOf({ operation: 'select', from: 7 })).toEqual(['unknown-table']);
  });

  it('refuses a join that is not a list, unknown, or repeated', () => {
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        joins: 'customers',
        columns: [{ column: 'total' }],
        limit: 5,
      }),
    ).toEqual(['unknown-table']);
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        joins: ['invoices'],
        columns: [{ column: 'total' }],
        limit: 5,
      }),
    ).toEqual(['unknown-table']);
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        joins: ['orders'],
        columns: [{ column: 'total' }],
        limit: 5,
      }),
    ).toEqual(['repeated-join']);
  });

  it('refuses a plan that selects nothing', () => {
    expect(refusalOf({ operation: 'select', from: 'orders', columns: [], limit: 5 })).toEqual([
      'no-columns',
    ]);
    expect(refusalOf({ operation: 'select', from: 'orders', columns: 'total', limit: 5 })).toEqual([
      'no-columns',
    ]);
    expect(
      refusalOf({ operation: 'select', from: 'orders', columns: ['total'], limit: 5 }),
    ).toEqual(['no-columns']);
  });

  it('refuses a column with no name, an unknown aggregate, and a table that is not a string', () => {
    expect(
      refusalOf({ operation: 'select', from: 'orders', columns: [{ column: '  ' }], limit: 5 }),
    ).toEqual(['unknown-column']);
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        columns: [{ column: 'total', aggregate: 'median' }],
        limit: 5,
      }),
    ).toEqual(['unknown-aggregate']);
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        columns: [{ table: 7, column: 'total' }],
        limit: 5,
      }),
    ).toEqual(['unknown-table']);
  });

  it('refuses a column on a table that is declared but not in scope', () => {
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        columns: [{ table: 'products', column: 'name' }],
        limit: 5,
      }),
    ).toEqual(['unknown-table']);
  });

  it('refuses a named column its table does not have', () => {
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        columns: [{ table: 'orders', column: 'discount' }],
        limit: 5,
      }),
    ).toEqual(['unknown-column']);
  });

  it('refuses an unqualified column no table in scope holds', () => {
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        columns: [{ column: 'discount' }],
        limit: 5,
      }),
    ).toEqual(['unknown-column']);
  });

  it('refuses an unqualified column two tables in scope both hold', () => {
    expect(
      refusalOf({
        operation: 'select',
        from: 'orders',
        joins: ['customers'],
        columns: [{ column: 'id' }],
        limit: 5,
      }),
    ).toEqual(['ambiguous-column']);
  });

  it('refuses a plan with no limit, a fractional limit, a string limit, and a limit out of range', () => {
    const base = { operation: 'select', from: 'orders', columns: [{ column: 'total' }] };
    expect(refusalOf(base)).toEqual(['missing-limit']);
    expect(refusalOf({ ...base, limit: null })).toEqual(['missing-limit']);
    expect(refusalOf({ ...base, limit: 1.5 })).toEqual(['limit-not-an-integer']);
    expect(refusalOf({ ...base, limit: '10' })).toEqual(['limit-not-an-integer']);
    expect(refusalOf({ ...base, limit: 0 })).toEqual(['limit-out-of-range']);
    expect(refusalOf({ ...base, limit: DEFAULT_MAX_LIMIT + 1 })).toEqual(['limit-out-of-range']);
  });

  it('honours a lower ceiling when one is given', () => {
    const admission = admitQuery(
      { operation: 'select', from: 'orders', columns: [{ column: 'total' }], limit: 51 },
      shop(),
      { maxLimit: 50 },
    );
    expect(admission.ok).toBe(false);
    if (!admission.ok) expect(admission.problems[0]?.refusal).toBe('limit-out-of-range');
  });

  it('reports every independent problem rather than the first', () => {
    const problems = refusalOf({
      operation: 'select',
      from: 'orders',
      columns: [{ column: 'discount' }],
      limit: 0,
    });
    expect(problems).toEqual(['unknown-column', 'limit-out-of-range']);
  });

  it('covers the aggregate set the compiler renders, and nothing else', () => {
    for (const aggregate of AGGREGATES) {
      const admission = admitQuery(
        {
          operation: 'select',
          from: 'orders',
          columns: [{ column: 'total', aggregate }],
          limit: 5,
        },
        shop(),
      );
      expect(admission.ok).toBe(true);
    }
  });

  it('names one sentence per refused shape, and no shape without one', () => {
    expect(SHAPE_REFUSALS).toHaveLength(Object.keys(SHAPE_REFUSAL_MEANING).length);
    for (const refusal of SHAPE_REFUSALS) expect(SHAPE_REFUSAL_MEANING[refusal]).toMatch(/\S/);
  });
});

describe('admitGuardedQuery', () => {
  const plan = { operation: 'select', from: 'orders', columns: [{ column: 'total' }], limit: 10 };

  it('admits a plan from an actor whose grant covers it', () => {
    const admission = admitGuardedQuery(plan, shop(), POLICY, ANALYST, 'read');
    expect(admission.ok).toBe(true);
  });

  it('answers "no grant" for a table that does not exist, which is the point of checking authority first', () => {
    const admission = admitGuardedQuery(
      { ...plan, from: 'payroll' },
      shop(),
      POLICY,
      STRANGER,
      'read',
    );
    expect(admission.ok).toBe(false);
    if (!admission.ok) {
      // Shape-first would have said `unknown-table` and confirmed that `payroll` is not there. The
      // answer has to be the same for every table an actor may not address.
      expect(admission.layer).toBe('authorisation');
      expect(admission.refusal).toBe('no-grant');
    }
  });

  it('refuses a shape problem only after authority was established', () => {
    const admission = admitGuardedQuery(
      { ...plan, columns: [{ column: 'discount' }] },
      shop(),
      POLICY,
      ANALYST,
      'read',
    );
    expect(admission.ok).toBe(false);
    if (!admission.ok) {
      expect(admission.layer).toBe('shape');
      expect(admission.refusal).toBe('unknown-column');
    }
  });

  it('refuses a value with no readable table before asking who sent it', () => {
    for (const value of [null, { operation: 'select' }]) {
      const admission = admitGuardedQuery(value, shop(), POLICY, STRANGER, 'read');
      expect(admission.ok).toBe(false);
      if (!admission.ok) {
        expect(admission.layer).toBe('shape');
        expect(admission.refusal).toBe('not-a-plan');
      }
    }
  });

  it('refuses an operation the grant does not carry, even on a table it does', () => {
    const admission = admitGuardedQuery(plan, shop(), POLICY, ANALYST, 'export');
    expect(admission.ok).toBe(false);
    if (!admission.ok) {
      expect(admission.layer).toBe('authorisation');
      expect(admission.refusal).toBe('operation-not-granted');
    }
  });

  it('keeps every shape refusal reachable through the guarded entry point', () => {
    const admission = admitGuardedQuery(
      { operation: 'delete', from: 'orders' },
      shop(),
      POLICY,
      ANALYST,
      'read',
    );
    expect(admission.ok).toBe(false);
    if (!admission.ok) expect(admission.refusal as ShapeRefusal).toBe('not-a-select');
  });
});
