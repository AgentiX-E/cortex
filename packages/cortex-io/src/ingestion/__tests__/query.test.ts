/**
 * Gate 5 through the ingestion seam: the four kernel calls returned verbatim, and the answer plan
 * that composes them without a fall-through past a refusal.
 *
 * The assertions are the policy: a denied or uncompilable metric is an answer of its own and never
 * an invitation to try a cheaper tier for the same actor, and a question that names nothing gets no
 * tier rather than an agentic one.
 */

import { describe, expect, it } from 'vitest';

import {
  compileModel,
  declareCatalog,
  type CatalogSnapshot,
  type CompiledModel,
} from '@agentix-e/cortex-core/ontology';

import {
  admitDeclaredOperation,
  assembleAnswerPlan,
  chooseDeclaredTier,
  compileDeclaredMetric,
} from '../assembly/query.js';

const CATALOG = {
  id: 'shop',
  dialect: 'postgres',
  tables: [
    {
      name: 'orders',
      columns: [
        { name: 'id', kind: 'integer' },
        { name: 'status', kind: 'text' },
        { name: 'total', kind: 'real' },
      ],
      primaryKey: ['id'],
    },
  ],
};

const VOCABULARY = {
  id: 'shop-vocabulary',
  terms: [
    { iri: 'urn:vocab:order', label: 'order', kind: 'entity', relation: 'orders' },
    {
      iri: 'urn:vocab:total',
      label: 'total',
      synonyms: ['amount'],
      kind: 'attribute',
      relation: 'orders',
      attribute: 'total',
    },
  ],
};

const REVENUE = {
  id: 'revenue',
  iri: 'urn:metric:revenue',
  label: 'revenue',
  synonyms: ['sales'],
  aggregation: 'sum',
  relation: 'orders',
  column: 'total',
} as const;

const BROKEN = {
  id: 'broken',
  iri: 'urn:metric:broken',
  label: 'broken',
  aggregation: 'avg',
  relation: 'orders',
} as const;

const POLICY = [{ role: 'analyst', table: 'orders', operations: ['aggregate', 'read'] as const }];

const ANALYST = { id: 'ada', roles: ['analyst'] };
const OUTSIDER = { id: 'eve', roles: [] };

function fixtures(): {
  snapshot: CatalogSnapshot;
  model: CompiledModel;
  capability: { metrics: (typeof REVENUE | typeof BROKEN)[]; model: CompiledModel };
} {
  const declared = declareCatalog(CATALOG);
  if (!declared.ok) throw new Error('the fixture catalogue does not compile');
  const compiled = compileModel(declared.snapshot, VOCABULARY);
  if (!compiled.ok) throw new Error('the fixture vocabulary does not compile');
  return {
    snapshot: declared.snapshot,
    model: compiled.model,
    capability: { metrics: [REVENUE, BROKEN], model: compiled.model },
  };
}

describe('compileDeclaredMetric', () => {
  it('compiles a sum with parameters bound, no model call and a row bound', () => {
    const { snapshot, model } = fixtures();
    const compiled = compileDeclaredMetric(REVENUE, snapshot, model);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.artefact.body.sql).toContain('sum("total")');
    expect(compiled.artefact.body.sql).toContain('LIMIT 1000');
    expect(compiled.artefact.body.parameters).toEqual([]);
    expect(compiled.artefact.body.modelCalls).toBe(0);
    expect(compiled.artefact.body.rowLimit).toBe(1000);
  });

  it("returns the kernel's named refusal for a metric that cannot compile", () => {
    const { snapshot, model } = fixtures();
    const compiled = compileDeclaredMetric(BROKEN, snapshot, model);
    expect(compiled.ok).toBe(false);
    if (compiled.ok) return;
    expect(compiled.refusal).toBe('column-required');
    expect(compiled.detail).toContain('avg needs a column');
  });
});

describe('chooseDeclaredTier', () => {
  it('reaches the metric tier by a declared synonym and carries the matched definition', () => {
    const { capability } = fixtures();
    const choice = chooseDeclaredTier({ metrics: ['sales'], terms: [] }, capability);
    expect(choice.ok).toBe(true);
    if (!choice.ok || choice.tier !== 'metric') throw new Error('expected the metric tier');
    expect(choice.metric).toBe(REVENUE);
    expect(choice.basis).toBe('metric:urn:metric:revenue');
  });

  it('reaches structured when every term resolves and agentic when one does not', () => {
    const { capability } = fixtures();
    const structured = chooseDeclaredTier({ metrics: [], terms: ['order', 'amount'] }, capability);
    expect(structured).toMatchObject({
      ok: true,
      tier: 'structured',
      basis: 'model:all-terms-resolved',
    });
    const agentic = chooseDeclaredTier({ metrics: [], terms: ['order', 'profit'] }, capability);
    expect(agentic).toMatchObject({ ok: true, tier: 'agentic', unresolved: ['profit'] });
  });

  it('refuses to choose a tier for a question that names nothing', () => {
    const { capability } = fixtures();
    const choice = chooseDeclaredTier({ metrics: [], terms: [] }, capability);
    expect(choice.ok).toBe(false);
    if (choice.ok) return;
    expect(choice.refusal).toBe('no-tier');
  });
});

describe('admitDeclaredOperation', () => {
  it('admits a granted operation and names the grant that admitted it', () => {
    const decision = admitDeclaredOperation(POLICY, ANALYST, 'orders', 'aggregate');
    expect(decision).toEqual({ allowed: true, grant: 0, role: 'analyst' });
  });

  it('separates a missing role from a missing operation', () => {
    const notGranted = admitDeclaredOperation(POLICY, ANALYST, 'orders', 'export');
    expect(notGranted).toEqual({ allowed: false, refusal: 'operation-not-granted' });
    const noGrant = admitDeclaredOperation(POLICY, OUTSIDER, 'orders', 'read');
    expect(noGrant).toEqual({ allowed: false, refusal: 'no-grant' });
  });
});

describe('assembleAnswerPlan', () => {
  it('plans a metric answer with the sealed artefact and its provenance', () => {
    const { snapshot, capability } = fixtures();
    const plan = assembleAnswerPlan({
      question: { metrics: ['revenue'], terms: [] },
      capability,
      snapshot,
      policy: POLICY,
      actor: ANALYST,
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok || plan.tier !== 'metric') throw new Error('expected a metric plan');
    expect(plan.artefact.body.metric).toBe('urn:metric:revenue');
    expect(plan.artefact.body.sql).toContain('sum("total")');
    expect(plan.artefact.provenance.rules).toEqual(['metric.sum']);
  });

  it('stops at a denied metric instead of falling through to a cheaper tier', () => {
    const { snapshot, capability } = fixtures();
    const plan = assembleAnswerPlan({
      question: { metrics: ['revenue'], terms: ['order'] },
      capability,
      snapshot,
      policy: POLICY,
      actor: OUTSIDER,
    });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.refusal).toBe('denied');
    expect(plan.detail).toBe('eve may not aggregate orders through urn:metric:revenue');
  });

  it('refuses an uncompilable metric rather than answering through structured or agentic', () => {
    const { snapshot, capability } = fixtures();
    const plan = assembleAnswerPlan({
      question: { metrics: ['broken'], terms: [] },
      capability,
      snapshot,
      policy: POLICY,
      actor: ANALYST,
    });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.refusal).toBe('metric-uncompilable');
    expect(plan.detail).toContain('avg needs a column');
  });

  it('plans a structured read with the relations it will read, and an agentic answer with the unresolved words', () => {
    const { snapshot, capability } = fixtures();
    const structured = assembleAnswerPlan({
      question: { metrics: [], terms: ['order', 'amount'] },
      capability,
      snapshot,
      policy: POLICY,
      actor: ANALYST,
    });
    expect(structured).toEqual({ ok: true, tier: 'structured', relations: ['orders'] });

    const agentic = assembleAnswerPlan({
      question: { metrics: [], terms: ['order', 'profit'] },
      capability,
      snapshot,
      policy: POLICY,
      actor: ANALYST,
    });
    expect(agentic).toEqual({ ok: true, tier: 'agentic', unresolved: ['profit'] });
  });
});
