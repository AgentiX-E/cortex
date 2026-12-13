import { describe, expect, it } from 'vitest';

import { declareCatalog, type CatalogSnapshot } from '../compilation/catalog.js';
import { compileModel, type CompiledModel } from '../compilation/model.js';
import {
  METRIC_REFUSALS,
  METRIC_REFUSAL_MEANING,
  METRIC_ROW_LIMIT,
  chooseTier,
  compileMetric,
  planAnswer,
  type CompilationCapability,
  type MetricDefinition,
  type MetricFilter,
} from '../compilation/tier.js';
import { POLICY, SHOP_INPUT, SHOP_VOCABULARY, shop } from './fixtures/compilation.js';

function model(): CompiledModel {
  const reading = compileModel(shop(), SHOP_VOCABULARY);
  if (!reading.ok)
    throw new Error(`the vocabulary does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.model;
}

const REVENUE: MetricDefinition = {
  id: 'revenue',
  iri: 'urn:metric:revenue',
  label: 'revenue',
  synonyms: ['sales'],
  aggregation: 'sum',
  relation: 'orders',
  column: 'total',
};

const PAID_ORDERS: MetricDefinition = {
  id: 'paid-orders',
  iri: 'urn:metric:paid-orders',
  label: 'paid orders',
  aggregation: 'count',
  relation: 'orders',
  filters: [{ column: 'status', operator: '=', value: 'paid' }],
};

const ORDERS_BY_STATUS: MetricDefinition = {
  id: 'orders-by-status',
  iri: 'urn:metric:orders-by-status',
  label: 'orders by status',
  aggregation: 'count',
  relation: 'orders',
  groupBy: ['status'],
};

const NO_COLUMN: MetricDefinition = {
  id: 'broken',
  iri: 'urn:metric:broken',
  label: 'broken',
  aggregation: 'avg',
  relation: 'orders',
};

function capability(
  metrics: readonly MetricDefinition[] = [REVENUE, PAID_ORDERS, NO_COLUMN],
): CompilationCapability {
  return { metrics, model: model() };
}

function littleCatalog(dialect: 'mysql' | 'postgres', table: string): CatalogSnapshot {
  const reading = declareCatalog({
    id: 'little',
    dialect,
    tables: [
      {
        name: table,
        columns: [
          { name: 'id', kind: 'integer' },
          { name: 'amount', kind: 'real' },
        ],
        primaryKey: ['id'],
      },
    ],
  });
  if (!reading.ok)
    throw new Error(`the little fixture does not compile: ${JSON.stringify(reading.problems)}`);
  return reading.snapshot;
}

describe('compileMetric', () => {
  it('compiles a sum to one statement with a bound, and no model call', () => {
    const compiled = compileMetric(REVENUE, shop(), model());
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.artefact.body.sql).toBe(
      'SELECT sum("total") AS "value" FROM "orders" LIMIT 1000',
    );
    expect(compiled.artefact.body.parameters).toEqual([]);
    expect(compiled.artefact.body.modelCalls).toBe(0);
    expect(compiled.artefact.body.rowLimit).toBe(METRIC_ROW_LIMIT);
    expect(compiled.artefact.provenance.rules).toEqual(['metric.sum']);
  });

  it('renders a filter as a parameter, never as a literal', () => {
    const compiled = compileMetric(PAID_ORDERS, shop(), model());
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.artefact.body.sql).toBe(
      'SELECT count(*) AS "value" FROM "orders" WHERE "status" = $1 LIMIT 1000',
    );
    expect(compiled.artefact.body.parameters).toEqual(['paid']);
    // A value that reached the statement text would be an injection with a metric's name on it.
    expect(compiled.artefact.body.sql).not.toContain('paid');
  });

  it('renders several filters in declaration order, numbered for postgres and bare for sqlite', () => {
    const definition: MetricDefinition = {
      ...REVENUE,
      filters: [
        { column: 'status', operator: '=', value: 'paid' },
        { column: 'total', operator: '>', value: 10 },
      ],
    };
    const postgres = compileMetric(definition, shop(), model());
    if (!postgres.ok) throw new Error('expected a statement');
    expect(postgres.artefact.body.sql).toBe(
      'SELECT sum("total") AS "value" FROM "orders" WHERE "status" = $1 AND "total" > $2 LIMIT 1000',
    );
    const sqliteSnapshot = declareCatalog({ ...SHOP_INPUT, dialect: 'sqlite' });
    if (!sqliteSnapshot.ok) throw new Error('expected a snapshot');
    const sqlite = compileMetric(definition, sqliteSnapshot.snapshot, model());
    if (!sqlite.ok) throw new Error('expected a statement');
    expect(sqlite.artefact.body.sql).toContain('WHERE "status" = ? AND "total" > ?');
  });

  it('groups by the declared columns and still bounds the result', () => {
    const compiled = compileMetric(ORDERS_BY_STATUS, shop(), model());
    if (!compiled.ok) throw new Error('expected a statement');
    expect(compiled.artefact.body.sql).toBe(
      'SELECT "status" AS "group_0", count(*) AS "value" FROM "orders" GROUP BY "status" LIMIT 1000',
    );
  });

  it('quotes an identifier for the dialect and doubles the quote character it finds', () => {
    const postgres = compileMetric(
      { ...REVENUE, relation: 'we"ird', column: 'amount' },
      littleCatalog('postgres', 'we"ird'),
      model(),
    );
    if (!postgres.ok) throw new Error('expected a statement');
    expect(postgres.artefact.body.sql).toContain('FROM "we""ird"');

    const mysql = compileMetric(
      { ...REVENUE, relation: 'we`ird', column: 'amount' },
      littleCatalog('mysql', 'we`ird'),
      model(),
    );
    if (!mysql.ok) throw new Error('expected a statement');
    expect(mysql.artefact.body.sql).toContain('FROM `we``ird`');
    expect(mysql.artefact.body.sql).toContain('sum(`amount`)');
  });

  it('refuses an empty identifier or label', () => {
    expect(compileMetric({ ...REVENUE, id: ' ' }, shop(), model())).toMatchObject({
      refusal: 'empty-id',
    });
    expect(compileMetric({ ...REVENUE, label: '' }, shop(), model())).toMatchObject({
      refusal: 'empty-label',
    });
  });

  it('refuses a relation or column the catalogue does not hold', () => {
    expect(compileMetric({ ...REVENUE, relation: 'invoices' }, shop(), model())).toMatchObject({
      refusal: 'unknown-relation',
    });
    expect(compileMetric({ ...REVENUE, column: 'discount' }, shop(), model())).toMatchObject({
      refusal: 'unknown-column',
    });
  });

  it('refuses an aggregation with no column, and count(*) declared with one', () => {
    expect(compileMetric(NO_COLUMN, shop(), model())).toMatchObject({ refusal: 'column-required' });
    expect(compileMetric({ ...PAID_ORDERS, column: 'total' }, shop(), model())).toMatchObject({
      refusal: 'column-forbidden',
    });
  });

  it('refuses a filter or a group by on a column the table does not have', () => {
    expect(
      compileMetric(
        { ...PAID_ORDERS, filters: [{ column: 'discount', operator: '=', value: 1 }] },
        shop(),
        model(),
      ),
    ).toMatchObject({ refusal: 'unknown-column' });
    expect(
      compileMetric({ ...ORDERS_BY_STATUS, groupBy: ['discount'] }, shop(), model()),
    ).toMatchObject({
      refusal: 'unknown-group-column',
    });
  });

  it('refuses a comparison it does not render', () => {
    const filter = { column: 'status', operator: 'LIKE', value: 'p%' } as unknown as MetricFilter;
    expect(compileMetric({ ...PAID_ORDERS, filters: [filter] }, shop(), model())).toMatchObject({
      refusal: 'unknown-operator',
    });
  });

  it('names one sentence per refusal, and no refusal without one', () => {
    expect(METRIC_REFUSALS).toHaveLength(Object.keys(METRIC_REFUSAL_MEANING).length);
    for (const refusal of METRIC_REFUSALS) expect(METRIC_REFUSAL_MEANING[refusal]).toMatch(/\S/);
  });
});

describe('chooseTier', () => {
  it('chooses the metric tier by identifier, IRI, label or synonym', () => {
    for (const mention of ['revenue', 'urn:metric:revenue', 'Revenue', 'sales']) {
      const choice = chooseTier({ metrics: [mention], terms: [] }, capability());
      expect(choice.ok).toBe(true);
      if (choice.ok) {
        expect(choice.tier).toBe('metric');
        expect(choice.basis).toBe('metric:urn:metric:revenue');
      }
    }
  });

  it('chooses the structured tier when every word is in the vocabulary', () => {
    const choice = chooseTier({ metrics: [], terms: ['customer', 'region'] }, capability());
    expect(choice).toMatchObject({ ok: true, tier: 'structured' });
  });

  it('chooses the agentic tier on the first word the vocabulary does not hold', () => {
    const choice = chooseTier({ metrics: [], terms: ['customer', 'invoice'] }, capability());
    expect(choice.ok).toBe(true);
    if (choice.ok && choice.tier === 'agentic') {
      expect(choice.basis).toBe('unresolved:invoice');
      expect(choice.unresolved).toEqual(['invoice']);
    } else {
      throw new Error('expected the agentic tier');
    }
  });

  it('ignores a metric mention that matches nothing and still reads the terms', () => {
    const choice = chooseTier({ metrics: ['margin'], terms: ['customer'] }, capability());
    expect(choice.ok).toBe(true);
    if (choice.ok) expect(choice.tier).toBe('structured');
  });

  it('refuses to choose a tier for a question that names nothing', () => {
    const choice = chooseTier({ metrics: [], terms: [] }, capability());
    expect(choice.ok).toBe(false);
    if (!choice.ok) expect(choice.refusal).toBe('no-tier');
  });

  it('prefers a metric over a fully resolvable vocabulary, because a metric costs no model call', () => {
    const choice = chooseTier({ metrics: ['sales'], terms: ['customer'] }, capability());
    if (!choice.ok) throw new Error('expected a choice');
    expect(choice.tier).toBe('metric');
  });
});

describe('planAnswer', () => {
  it('plans a metric answer, bounded and with provenance', () => {
    const plan = planAnswer({ metrics: ['revenue'], terms: [] }, capability(), shop(), POLICY, {
      id: 'ada',
      roles: ['analyst'],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.tier).toBe('metric');
    if (plan.tier !== 'metric') return;
    expect(plan.artefact.body.sql).toContain('FROM "orders"');
    expect(plan.artefact.provenance.snapshotId).toBe('shop');
  });

  it('refuses a metric the actor may not aggregate, and does not fall through to the agent', () => {
    const plan = planAnswer({ metrics: ['revenue'], terms: [] }, capability(), shop(), POLICY, {
      id: 'eve',
      roles: [],
    });
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      // The escalation rule: a denied metric must not become an agentic question, because the agent
      // would reach the same rows through a path with no grant on it.
      expect(plan.refusal).toBe('denied');
      expect(plan.detail).toContain('eve');
    }
  });

  it('refuses a metric that does not compile rather than guessing at a lower tier', () => {
    const plan = planAnswer({ metrics: ['broken'], terms: [] }, capability(), shop(), POLICY, {
      id: 'ada',
      roles: ['analyst'],
    });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.refusal).toBe('metric-uncompilable');
  });

  it('plans a structured answer with the relations it needs, sorted and deduplicated', () => {
    const plan = planAnswer(
      { metrics: [], terms: ['customer', 'region', 'buyer'] },
      capability(),
      shop(),
      POLICY,
      { id: 'ada', roles: ['analyst'] },
    );
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.tier === 'structured') expect(plan.relations).toEqual(['customers']);
  });

  it('refuses a structured read the actor may not perform', () => {
    const plan = planAnswer(
      { metrics: [], terms: ['region'] },
      capability(),
      shop(),
      [{ role: 'analyst', table: 'orders', operations: ['read'] }],
      { id: 'ada', roles: ['analyst'] },
    );
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.refusal).toBe('denied');
      expect(plan.detail).toContain('customers');
    }
  });

  it('hands an out-of-vocabulary question to the agent with the words it could not resolve', () => {
    const plan = planAnswer(
      { metrics: [], terms: ['customer', 'invoice', 'refund'] },
      capability(),
      shop(),
      POLICY,
      { id: 'ada', roles: ['analyst'] },
    );
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.tier === 'agentic') expect(plan.unresolved).toEqual(['invoice', 'refund']);
  });

  it('refuses a question that names nothing, at the plan level too', () => {
    const plan = planAnswer({ metrics: [], terms: [] }, capability(), shop(), POLICY, {
      id: 'ada',
      roles: ['analyst'],
    });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.refusal).toBe('no-tier');
  });
});
