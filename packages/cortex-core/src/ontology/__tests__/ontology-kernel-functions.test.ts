/**
 * The F side: DSL refusal paths, composition and type flow, the nine operators, execution, the
 * two-graph trial and the closed function catalog.
 */

import { describe, expect, it } from 'vitest';

import {
  buildGraphSnapshot,
  checkDsl,
  composeFunction,
  createFunctionCatalog,
  executeFunction,
  freezeFunctionCatalog,
  matchesKind,
  registerFunction,
  trialFunction,
  verifyFunctionCatalog,
  type DslStep,
  type FunctionCatalog,
  type FunctionSpec,
  type FunctionSpecInput,
  type GraphSnapshot,
  type OperatorName,
  type Row,
} from '../index.js';

function build(records: unknown, options = {}): GraphSnapshot {
  const reading = buildGraphSnapshot(records, options);
  if (!reading.ok) throw new Error(reading.code);
  return reading.snapshot;
}

const SNAPSHOT = build([
  {
    type: 'person',
    pk: 'p1',
    fields: { name: 'Ada', city: 'Suzhou', age: 36, tags: ['math', 'logic'], team: 'a' },
    links: [
      { relation: 'knows', target: 'person/p2' },
      { relation: 'worksAt', target: 'org/acme' },
    ],
  },
  {
    type: 'person',
    pk: 'p2',
    fields: { name: 'Bob', city: 'Suzhou', age: 41, tags: ['art'] },
    links: [{ relation: 'knows', target: 'person/p3' }],
  },
  {
    type: 'person',
    pk: 'p3',
    fields: { name: 'Cy', city: 'Wuxi', age: 29, tags: ['math'], team: 'a' },
    links: [
      { relation: 'knows', target: 'person/p1' },
      { relation: 'worksAt', target: 'org/acme' },
    ],
  },
  { type: 'org', pk: 'acme', fields: { name: 'Acme' } },
]);

const SAMPLE = build([
  { type: 'person', pk: 'p1', fields: { name: 'Ada', city: 'Suzhou' } },
  { type: 'person', pk: 'p2', fields: { name: 'Bob', city: 'Suzhou' } },
]);

function specOf(overrides: Partial<FunctionSpecInput> = {}): FunctionSpecInput {
  return {
    name: 'names',
    accepts: ['rows'],
    returns: 'rows',
    params: [],
    steps: [{ op: 'extract_runtime_slots', ref: 'in', args: { names: ['name', 'city'] } }],
    ...overrides,
  };
}

function compose(input: FunctionSpecInput): FunctionSpec {
  const reading = composeFunction(input);
  if (!reading.ok) throw new Error(reading.code);
  return reading.spec;
}

function runOne(
  op: OperatorName,
  args: Record<string, unknown>,
  input: readonly Row[],
  snapshot: GraphSnapshot = SNAPSHOT,
) {
  const spec = compose({
    name: `one-${op}`,
    accepts: ['rows'],
    returns: 'rows',
    params: [],
    steps: [{ op, ref: 'in', args }],
  });
  const result = executeFunction(spec, { snapshot, input });
  if (!result.ok) throw new Error(result.code);
  return result;
}

function registerFirst(): { catalog: FunctionCatalog; spec: FunctionSpec } {
  const spec = compose(specOf());
  const catalog = createFunctionCatalog();
  const trial = trialFunction(spec, { sample: SAMPLE, full: SNAPSHOT });
  if (!trial.ok) throw new Error(trial.code);
  const registered = registerFunction(catalog, spec, trial);
  if (!registered.ok) throw new Error(registered.code);
  return { catalog: registered.catalog, spec };
}

describe('the DSL check', () => {
  it('accepts a valid step list and each optional parameter omission', () => {
    expect(
      checkDsl([{ op: 'extract_runtime_slots', ref: 'in', args: { names: ['name'] } }]),
    ).toEqual({
      ok: true,
    });
    expect(
      checkDsl([
        { op: 'aggregate_values', ref: 'in', args: { field: 'age', op: 'mean' } },
        { op: 'lookup_entities', ref: 'prev', args: { field: 'id' } },
        { op: 'project_properties', ref: 'step', step: 1, args: { fields: ['name'] } },
        { op: 'project_properties', ref: 'slot', name: 'seed', args: { fields: ['name'] } },
      ]),
    ).toEqual({ ok: true });
  });

  it('refuses non-lists, forbidden nodes and malformed steps with their path', () => {
    expect(checkDsl('nope')).toEqual({ ok: false, code: 'not-a-step-list', path: 'steps' });
    expect(checkDsl([{ op: 'project_properties', ref: 'in', args: { fields: ['$x'] } }])).toEqual({
      ok: false,
      code: 'forbidden-node',
      path: 'steps[0].args.fields[0]',
    });
    expect(checkDsl([{ op: 'project_properties', ref: 'in', args: { eval: 1 } }])).toEqual({
      ok: false,
      code: 'forbidden-node',
      path: 'steps[0].args.eval',
    });
    expect(
      checkDsl([{ op: 'project_properties', ref: 'in', args: { fields: ['a'], $bad: 1 } }]),
    ).toEqual({ ok: false, code: 'forbidden-node', path: 'steps[0].args.$bad' });
    expect(
      checkDsl([{ op: 'project_properties', ref: 'in', args: { fields: ['require'] } }]),
    ).toEqual({ ok: false, code: 'forbidden-node', path: 'steps[0].args.fields[0]' });
    expect(checkDsl([null])).toEqual({ ok: false, code: 'bad-step', path: 'steps[0]' });
    expect(checkDsl([{ op: 'nope', ref: 'in', args: {} }])).toEqual({
      ok: false,
      code: 'unknown-operator',
      path: 'steps[0].op',
    });
    expect(checkDsl([{ op: 'lookup_entities', ref: 'weird', args: { field: 'id' } }])).toEqual({
      ok: false,
      code: 'bad-ref',
      path: 'steps[0].ref',
    });
    expect(checkDsl([{ op: 'lookup_entities', ref: 'slot', args: { field: 'id' } }])).toEqual({
      ok: false,
      code: 'bad-ref',
      path: 'steps[0].ref',
    });
    expect(
      checkDsl([{ op: 'project_properties', ref: 'step', step: -1, args: { fields: ['a'] } }]),
    ).toEqual({ ok: false, code: 'bad-ref', path: 'steps[0].ref' });
    expect(checkDsl([{ op: 'lookup_entities', ref: 'in', args: 'nope' }])).toEqual({
      ok: false,
      code: 'bad-args',
      path: 'steps[0].args',
    });
    expect(checkDsl([{ op: 'lookup_entities', ref: 'in', args: {} }])).toEqual({
      ok: false,
      code: 'missing-arg',
      path: 'steps[0].args.field',
    });
    expect(
      checkDsl([{ op: 'lookup_entities', ref: 'in', args: { field: 'id', extra: 1 } }]),
    ).toEqual({ ok: false, code: 'extra-arg', path: 'steps[0].args.extra' });
    expect(
      checkDsl([{ op: 'extract_runtime_slots', ref: 'in', args: { names: ['a'], required: [1] } }]),
    ).toEqual({ ok: false, code: 'bad-arg', path: 'steps[0].args.required' });
    expect(
      checkDsl([{ op: 'filter_numeric', ref: 'in', args: { field: 'age', op: 'nn', value: 1 } }]),
    ).toEqual({ ok: false, code: 'bad-arg', path: 'steps[0].args.op' });
    expect(
      checkDsl([{ op: 'filter_numeric', ref: 'in', args: { field: 'age', op: 'gt', value: 'x' } }]),
    ).toEqual({ ok: false, code: 'bad-arg', path: 'steps[0].args.value' });
  });
});

describe('composition and type flow', () => {
  it('composes a multi-step function with in, prev, step and slot references', () => {
    const spec = compose({
      name: 'chain',
      accepts: ['rows', 'rows'],
      returns: 'rows',
      params: [{ name: 'seed', kind: 'rows' }],
      steps: [
        { op: 'lookup_entities', ref: 'in', args: { field: 'id' } },
        {
          op: 'filter_property_categorical',
          ref: 'prev',
          args: { field: 'city', values: ['Suzhou'] },
        },
        { op: 'project_properties', ref: 'step', step: 0, args: { fields: ['name'] } },
        { op: 'lookup_entities', ref: 'slot', name: 'seed', args: { field: 'id' } },
      ],
    });
    expect(spec.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(spec)).toBe(true);
    const result = executeFunction(spec, {
      snapshot: SNAPSHOT,
      input: [{ id: 'person/p1' }, { id: 'person/p2' }],
      slots: { seed: [{ id: 'org/acme' }] },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([{ name: 'Acme', type: 'org', pk: 'acme', id: 'org/acme' }]);
    expect(result.operators).toEqual([
      'lookup_entities',
      'filter_property_categorical',
      'project_properties',
      'lookup_entities',
    ]);
  });

  it('composes an empty step list as the identity over rows', () => {
    const spec = compose({ name: 'id', accepts: ['rows'], returns: 'rows', params: [], steps: [] });
    const result = executeFunction(spec, { snapshot: SAMPLE, input: [{ id: 'person/p1' }] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.kind).toBe('rows');
      expect(result.operators).toEqual([]);
      expect(result.value).toEqual([{ id: 'person/p1' }]);
    }
  });

  it('refuses malformed specs and every composition defect by code', () => {
    expect(composeFunction(null)).toEqual({ ok: false, code: 'not-a-spec', path: '$' });
    expect(composeFunction({ ...specOf(), name: '' })).toEqual({
      ok: false,
      code: 'bad-name',
      path: '$.name',
    });
    expect(composeFunction({ ...specOf(), accepts: [] })).toEqual({
      ok: false,
      code: 'bad-accepts',
      path: '$.accepts',
    });
    expect(composeFunction({ ...specOf(), accepts: ['bogus'] })).toEqual({
      ok: false,
      code: 'bad-accepts',
      path: '$.accepts',
    });
    expect(composeFunction({ ...specOf(), accepts: ['rows', 'rows'] })).toEqual({
      ok: false,
      code: 'bad-accepts',
      path: '$.accepts',
    });
    expect(composeFunction({ ...specOf(), params: 'nope' })).toEqual({
      ok: false,
      code: 'bad-param',
      path: '$.params',
    });
    expect(composeFunction({ ...specOf(), accepts: ['text'] })).toEqual({
      ok: false,
      code: 'bad-accepts',
      path: '$.accepts[0]',
    });
    expect(composeFunction({ ...specOf(), accepts: ['rows', 'text'], params: [null] })).toEqual({
      ok: false,
      code: 'bad-param',
      path: '$.params[0]',
    });
    expect(
      composeFunction({
        ...specOf(),
        accepts: ['rows', 'text'],
        params: [{ name: 'x', kind: 'bogus' }],
      }),
    ).toEqual({ ok: false, code: 'bad-param', path: '$.params[0]' });
    expect(
      composeFunction({
        ...specOf(),
        accepts: ['rows', 'rows', 'rows'],
        params: [
          { name: 'x', kind: 'rows' },
          { name: 'x', kind: 'rows' },
        ],
      }),
    ).toEqual({ ok: false, code: 'bad-param', path: '$.params[1]' });
    expect(
      composeFunction({
        ...specOf(),
        accepts: ['rows', 'number'],
        params: [{ name: 'x', kind: 'rows' }],
      }),
    ).toEqual({ ok: false, code: 'bad-accepts', path: '$.accepts[1]' });
    expect(composeFunction({ ...specOf(), returns: 'bogus' })).toEqual({
      ok: false,
      code: 'bad-returns',
      path: '$.returns',
    });
    expect(composeFunction({ ...specOf(), steps: 'nope' })).toEqual({
      ok: false,
      code: 'not-a-step-list',
      path: 'steps',
    });
    const prevFirst = {
      ...specOf(),
      steps: [{ op: 'lookup_entities', ref: 'prev', args: { field: 'id' } }],
    };
    expect(composeFunction(prevFirst)).toEqual({
      ok: false,
      code: 'prev-without-step',
      path: '$.steps[0].ref',
    });
    const forward = {
      ...specOf(),
      steps: [
        { op: 'lookup_entities', ref: 'in', args: { field: 'id' } },
        { op: 'lookup_entities', ref: 'step', step: 1, args: { field: 'id' } },
      ],
    };
    expect(composeFunction(forward)).toEqual({
      ok: false,
      code: 'bad-ref',
      path: '$.steps[1].step',
    });
    const unknownSlot = {
      ...specOf(),
      accepts: ['rows'],
      steps: [{ op: 'lookup_entities', ref: 'slot', name: 'missing', args: { field: 'id' } }],
    };
    expect(composeFunction(unknownSlot)).toEqual({
      ok: false,
      code: 'unknown-slot',
      path: '$.steps[0].name',
    });
    const typeMismatch = {
      name: 'wrong-kind',
      accepts: ['rows', 'text'],
      returns: 'rows',
      params: [{ name: 'label', kind: 'text' }],
      steps: [{ op: 'lookup_entities', ref: 'slot', name: 'label', args: { field: 'id' } }],
    };
    expect(composeFunction(typeMismatch)).toEqual({
      ok: false,
      code: 'type-mismatch',
      path: '$.steps[0].ref',
    });
  });
});

describe('the nine operators', () => {
  it('extracts slots, repairs a missing required slot and leaves an optional one unreported', () => {
    const input = [{ name: 'Ada', city: 'Suzhou' }, { city: 'Suzhou' }];
    const required = runOne(
      'extract_runtime_slots',
      { names: ['name', 'city'], required: ['name'] },
      input,
    );
    expect(required.value).toEqual([
      { name: 'Ada', city: 'Suzhou' },
      { name: null, city: 'Suzhou' },
    ]);
    expect(required.repairs).toEqual(['missing-slot']);
    const optional = runOne('extract_runtime_slots', { names: ['name'] }, input);
    expect(optional.repairs).toEqual([]);
    expect(optional.value[1]).toEqual({ name: null });
    const twice = runOne('extract_runtime_slots', { names: ['name'], required: ['name'] }, [
      { city: 'A' },
      { city: 'B' },
    ]);
    expect(twice.repairs).toEqual(['missing-slot']);
  });

  it('looks entities up from the snapshot and repairs unknown identities', () => {
    const result = runOne('lookup_entities', { field: 'id' }, [
      { id: 'org/acme' },
      { id: 'missing/1' },
      { noId: true },
    ]);
    expect(result.value).toHaveLength(1);
    expect(result.value[0]).toMatchObject({ id: 'org/acme', name: 'Acme' });
    expect(result.repairs).toEqual(['unknown-entity']);
  });

  it('traverses typed relations with a cycle cut and reports unknown starts', () => {
    const walked = runOne('traverse_relations', { relation: 'knows', depth: 3 }, [
      { id: 'person/p1' },
    ]);
    expect(walked.value.map((row) => row.id)).toEqual(['person/p2', 'person/p3']);
    const shallow = runOne('traverse_relations', { relation: 'knows', depth: 0 }, [
      { id: 'person/p1' },
    ]);
    expect(shallow.value).toEqual([]);
    const unknown = runOne('traverse_relations', { relation: 'knows', depth: 1 }, [
      { id: 'person/p1' },
      { id: 'missing/1' },
      { noId: true },
      { id: 'person/p2' },
    ]);
    expect(unknown.repairs).toEqual(['unknown-entity']);
    expect(unknown.value.map((row) => row.id)).toEqual(['person/p2']);
    const other = runOne('traverse_relations', { relation: 'worksAt', depth: 1 }, [
      { id: 'person/p1' },
    ]);
    expect(other.value.map((row) => row.id)).toEqual(['org/acme']);
  });

  it('projects present fields and filters categorically, numerically and by set overlap', () => {
    const projected = runOne('project_properties', { fields: ['name', 'missing'] }, [
      { id: 'person/p1', name: 'Ada' },
    ]);
    expect(projected.value).toEqual([{ name: 'Ada' }]);
    const categorical = runOne(
      'filter_property_categorical',
      { field: 'city', values: ['Suzhou'] },
      [{ id: 'a', city: 'Suzhou' }, { id: 'b', city: 'Wuxi' }, { id: 'c', city: 3 }, { id: 'd' }],
    );
    expect(categorical.value.map((row) => row.id)).toEqual(['a']);
    const numericInput = [
      { id: 'a', age: 36 },
      { id: 'b', age: 41 },
      { id: 'c', age: 29 },
      { id: 'd', age: 'x' },
      { id: 'e' },
    ];
    const tests: [string, string[]][] = [
      ['gt', ['b']],
      ['gte', ['a', 'b']],
      ['lt', ['c']],
      ['lte', ['a', 'c']],
      ['eq', ['a']],
    ];
    for (const [op, ids] of tests) {
      const result = runOne('filter_numeric', { field: 'age', op, value: 36 }, numericInput);
      expect(
        result.value.map((row) => row.id),
        op,
      ).toEqual(ids);
    }
    const overlap = runOne('filter_set_overlap', { field: 'tags', values: ['math'] }, [
      { id: 'a', tags: ['math', 'logic'] },
      { id: 'b', tags: ['art'] },
      { id: 'c', tags: 'math' },
      { id: 'd' },
      { id: 'e', tags: [3, 'math'] },
    ]);
    expect(overlap.value.map((row) => row.id)).toEqual(['a', 'e']);
  });

  it('follows relation connectivity in both directions', () => {
    const input = [{ id: 'person/p1' }, { id: 'person/p2' }, { id: 'org/acme' }];
    const outbound = runOne(
      'filter_relation_connected',
      { relation: 'worksAt', anchor: 'org/acme' },
      input,
    );
    expect(outbound.value.map((row) => row.id)).toEqual(['person/p1']);
    const incoming = runOne(
      'filter_relation_connected',
      { relation: 'worksAt', anchor: 'other/x' },
      input,
    );
    expect(incoming.value).toEqual([]);
    const wrongRelation = runOne(
      'filter_relation_connected',
      { relation: 'knows', anchor: 'org/acme' },
      input,
    );
    expect(wrongRelation.value).toEqual([]);
    const mixedOut = runOne(
      'filter_relation_connected',
      { relation: 'worksAt', anchor: 'person/p1' },
      input,
    );
    expect(mixedOut.value.map((row) => row.id)).toEqual(['org/acme']);
    const unknown = runOne(
      'filter_relation_connected',
      { relation: 'worksAt', anchor: 'missing/1' },
      input,
    );
    expect(unknown.value).toEqual([]);
  });

  it('aggregates with every operation, with and without grouping', () => {
    const input = [
      { id: 'a', age: 36, team: 'a' },
      { id: 'b', age: 41, team: 'b' },
      { id: 'c', age: 29, team: 'a' },
      { id: 'd', age: 'x' },
    ];
    const sums = runOne('aggregate_values', { field: 'age', op: 'sum' }, input);
    expect(sums.value).toEqual([{ sum_age: 106 }]);
    const mean = runOne('aggregate_values', { field: 'age', op: 'mean' }, input);
    expect(mean.value).toEqual([{ mean_age: 106 / 3 }]);
    const count = runOne('aggregate_values', { field: 'age', op: 'count' }, input);
    expect(count.value).toEqual([{ count_age: 4 }]);
    const min = runOne('aggregate_values', { field: 'age', op: 'min' }, input);
    expect(min.value).toEqual([{ min_age: 29 }]);
    const max = runOne('aggregate_values', { field: 'age', op: 'max' }, input);
    expect(max.value).toEqual([{ max_age: 41 }]);
    const emptySum = runOne('aggregate_values', { field: 'age', op: 'sum' }, []);
    expect(emptySum.value).toEqual([{ sum_age: 0 }]);
    const emptyMean = runOne('aggregate_values', { field: 'age', op: 'mean' }, []);
    expect(emptyMean.value).toEqual([{ mean_age: null }]);
    const grouped = runOne('aggregate_values', { field: 'age', op: 'sum', groupBy: 'team' }, [
      { team: 'b', age: 1 },
      { team: 'a', age: 2 },
      { team: 'a', age: 5 },
      { age: 3 },
    ]);
    expect(grouped.value).toEqual([
      { team: '', sum_age: 3 },
      { team: 'a', sum_age: 7 },
      { team: 'b', sum_age: 1 },
    ]);
  });

  it('matches runtime kinds for slots', () => {
    expect(matchesKind([], 'rows')).toBe(true);
    expect(matchesKind([], 'list')).toBe(true);
    expect(matchesKind({}, 'row')).toBe(true);
    expect(matchesKind([], 'row')).toBe(false);
    expect(matchesKind('x', 'text')).toBe(true);
    expect(matchesKind(1, 'text')).toBe(false);
    expect(matchesKind(1, 'number')).toBe(true);
    expect(matchesKind(Number.NaN, 'number')).toBe(false);
    expect(matchesKind(true, 'boolean')).toBe(true);
    expect(matchesKind(1, 'boolean')).toBe(false);
    expect(matchesKind(null, 'any')).toBe(true);
  });
});

describe('execution refusals', () => {
  it('refuses a mismatched digest, a bad input, a missing slot and a bad slot', () => {
    const spec = compose(specOf());
    expect(executeFunction({ ...spec, digest: 'other' }, { snapshot: SNAPSHOT })).toEqual({
      ok: false,
      code: 'digest-mismatch',
      path: '$.digest',
    });
    expect(
      executeFunction(spec, { snapshot: SNAPSHOT, input: 'nope' as unknown as readonly Row[] }),
    ).toEqual({
      ok: false,
      code: 'bad-input',
      path: 'input',
    });
    const slotted = compose({
      name: 'slotted',
      accepts: ['rows', 'number'],
      returns: 'rows',
      params: [{ name: 'limit', kind: 'number' }],
      steps: [{ op: 'project_properties', ref: 'in', args: { fields: ['name'] } }],
    });
    expect(executeFunction(slotted, { snapshot: SNAPSHOT, input: [] })).toEqual({
      ok: false,
      code: 'missing-slot',
      path: 'limit',
    });
    expect(
      executeFunction(slotted, { snapshot: SNAPSHOT, input: [], slots: { limit: 'x' } }),
    ).toEqual({
      ok: false,
      code: 'bad-slot',
      path: 'limit',
    });
    expect(
      executeFunction(slotted, { snapshot: SNAPSHOT, input: [], slots: { limit: 3 } }).ok,
    ).toBe(true);
    expect(executeFunction(null as unknown as FunctionSpec, { snapshot: SNAPSHOT })).toEqual({
      ok: false,
      code: 'not-a-spec',
      path: '$',
    });
    expect(
      executeFunction({ bogus: true } as unknown as FunctionSpec, { snapshot: SNAPSHOT }),
    ).toEqual({
      ok: false,
      code: 'bad-name',
      path: '$.name',
    });
  });
});

describe('the dual-graph trial and catalog', () => {
  it('trials on the sample then the full graph, twice, and reports a stable digest', () => {
    const spec = compose(specOf());
    const trial = trialFunction(spec, { sample: SAMPLE, full: SNAPSHOT });
    expect(trial.ok).toBe(true);
    if (!trial.ok) return;
    expect(trial.spec).toBe(spec.digest);
    expect(trial.stable).toBe(true);
    expect(trial.sampleDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(trial.fullDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a declared return kind that differs from the produced kind', () => {
    const spec = compose({ ...specOf(), returns: 'text' });
    expect(trialFunction(spec, { sample: SAMPLE, full: SNAPSHOT })).toEqual({
      ok: false,
      code: 'return-kind-mismatch',
      path: '$.returns',
    });
  });

  it('refuses sample rows outside the sample graph and propagates execution refusals', () => {
    const outside = compose({
      name: 'names-only',
      accepts: ['rows'],
      returns: 'rows',
      params: [],
      steps: [{ op: 'project_properties', ref: 'in', args: { fields: ['name'] } }],
    });
    expect(
      trialFunction(outside, {
        sample: SAMPLE,
        full: SNAPSHOT,
        input: [{ id: 'person/p1', name: 'Ada' }],
      }),
    ).toEqual({
      ok: false,
      code: 'row-outside-snapshot',
      path: '$.steps',
    });
    const sampleRows = compose({
      name: 'from-slot',
      accepts: ['rows', 'rows'],
      returns: 'rows',
      params: [{ name: 'seed', kind: 'rows' }],
      steps: [{ op: 'lookup_entities', ref: 'slot', name: 'seed', args: { field: 'id' } }],
    });
    expect(trialFunction(sampleRows, { sample: SAMPLE, full: SNAPSHOT })).toEqual({
      ok: false,
      code: 'missing-slot',
      path: 'seed',
    });
    expect(
      trialFunction(null as unknown as FunctionSpec, { sample: SAMPLE, full: SNAPSHOT }),
    ).toEqual({
      ok: false,
      code: 'not-a-spec',
      path: '$',
    });
    expect(
      trialFunction({ nope: true } as unknown as FunctionSpec, { sample: SAMPLE, full: SNAPSHOT }),
    ).toEqual({
      ok: false,
      code: 'bad-name',
      path: '$.name',
    });
    expect(
      trialFunction({ ...sampleRows, digest: 'other' }, { sample: SAMPLE, full: SNAPSHOT }),
    ).toEqual({
      ok: false,
      code: 'digest-mismatch',
      path: '$.digest',
    });
  });

  it('registers into an open catalog, sorts by name and computes the freeze digest', () => {
    const first = compose(specOf({ name: 'zeta' }));
    const second = compose(specOf({ name: 'alpha' }));
    const trial = trialFunction(first, { sample: SAMPLE, full: SNAPSHOT });
    const trialTwo = trialFunction(second, { sample: SAMPLE, full: SNAPSHOT });
    if (!trial.ok || !trialTwo.ok) throw new Error('trial failed');
    const open = createFunctionCatalog();
    const one = registerFunction(open, first, trial);
    if (!one.ok) throw new Error(one.code);
    const two = registerFunction(one.catalog, second, trialTwo);
    if (!two.ok) throw new Error(two.code);
    expect(two.catalog.entries.map((entry) => entry.name)).toEqual(['alpha', 'zeta']);
    expect(two.catalog.frozen).toBe(false);
    expect(verifyFunctionCatalog(two.catalog)).toEqual({
      ok: false,
      code: 'not-frozen',
      path: 'catalog.frozen',
    });
    const frozen = freezeFunctionCatalog(two.catalog);
    if (!frozen.ok) throw new Error(frozen.code);
    expect(frozen.catalog.frozen).toBe(true);
    expect(frozen.catalog.digest).toBe(two.catalog.digest);
    expect(verifyFunctionCatalog(frozen.catalog)).toEqual({ ok: true });
    expect(frozen.catalog.digest).toBe(
      (() => {
        // The digest is over the sorted (name, digest) list; two freezes agree and keep the entries.
        const again = freezeFunctionCatalog(two.catalog);
        return again.ok ? again.catalog.digest : '';
      })(),
    );
  });

  it('refuses duplicate names, frozen catalogs, malformed catalogs and bad trials', () => {
    const { catalog, spec } = registerFirst();
    const trial = trialFunction(spec, { sample: SAMPLE, full: SNAPSHOT });
    if (!trial.ok) throw new Error(trial.code);
    expect(registerFunction(catalog, spec, trial)).toEqual({
      ok: false,
      code: 'duplicate-name',
      path: '$.name',
    });
    const frozen = freezeFunctionCatalog(catalog);
    if (!frozen.ok) throw new Error(frozen.code);
    expect(registerFunction(frozen.catalog, spec, trial)).toEqual({
      ok: false,
      code: 'catalog-frozen',
      path: 'catalog.frozen',
    });
    expect(registerFunction(null as unknown as FunctionCatalog, spec, trial)).toEqual({
      ok: false,
      code: 'not-a-catalog',
      path: 'catalog',
    });
    expect(
      registerFunction(
        { frozen: false, entries: [], digest: 3 } as unknown as FunctionCatalog,
        spec,
        trial,
      ),
    ).toEqual({ ok: false, code: 'not-a-catalog', path: 'catalog' });
    expect(
      registerFunction(
        { frozen: false, entries: 'x', digest: 'd' } as unknown as FunctionCatalog,
        spec,
        trial,
      ),
    ).toEqual({ ok: false, code: 'not-a-catalog', path: 'catalog' });
    expect(
      registerFunction(
        {
          frozen: false,
          entries: [{ name: 1, digest: 'd' }],
          digest: 'd',
        } as unknown as FunctionCatalog,
        spec,
        trial,
      ),
    ).toEqual({ ok: false, code: 'not-a-catalog', path: 'catalog' });
    expect(
      registerFunction(
        { frozen: 'no', entries: [], digest: 'd' } as unknown as FunctionCatalog,
        spec,
        trial,
      ),
    ).toEqual({ ok: false, code: 'not-a-catalog', path: 'catalog' });
    const open = createFunctionCatalog();
    expect(registerFunction(open, null as unknown as FunctionSpec, trial)).toEqual({
      ok: false,
      code: 'not-composed',
      path: 'spec',
    });
    expect(
      registerFunction(open, { ...spec, digest: 3 } as unknown as FunctionSpec, trial),
    ).toEqual({
      ok: false,
      code: 'not-composed',
      path: 'spec',
    });
    expect(
      registerFunction(open, { ...spec, steps: 'nope' } as unknown as FunctionSpec, trial),
    ).toEqual({ ok: false, code: 'not-a-step-list', path: 'steps' });
    expect(registerFunction(open, { ...spec, digest: 'other' }, trial)).toEqual({
      ok: false,
      code: 'digest-mismatch',
      path: '$.digest',
    });
    expect(
      composeFunction({ ...specOf({ name: 'bad' }), steps: 'x' as unknown as DslStep[] }),
    ).toEqual({
      ok: false,
      code: 'not-a-step-list',
      path: 'steps',
    });
    const fresh = compose(specOf({ name: 'fresh' }));
    const freshTrial = trialFunction(fresh, { sample: SAMPLE, full: SNAPSHOT });
    if (!freshTrial.ok) throw new Error(freshTrial.code);
    expect(registerFunction(open, fresh, null as never)).toEqual({
      ok: false,
      code: 'trial-mismatch',
      path: 'trial',
    });
    expect(registerFunction(open, fresh, { ok: false, code: 'x' })).toEqual({
      ok: false,
      code: 'trial-mismatch',
      path: 'trial',
    });
    expect(registerFunction(open, fresh, { ...freshTrial, spec: 'other' })).toEqual({
      ok: false,
      code: 'trial-mismatch',
      path: 'trial',
    });
    expect(registerFunction(open, fresh, { ...freshTrial, sampleDigest: 1 as never })).toEqual({
      ok: false,
      code: 'trial-mismatch',
      path: 'trial',
    });
    expect(registerFunction(open, fresh, { ...freshTrial, fullDigest: 1 as never })).toEqual({
      ok: false,
      code: 'trial-mismatch',
      path: 'trial',
    });
    expect(registerFunction(open, fresh, { ...freshTrial, stable: 'yes' as never })).toEqual({
      ok: false,
      code: 'trial-mismatch',
      path: 'trial',
    });
    expect(registerFunction(open, fresh, { ...freshTrial, stable: false })).toEqual({
      ok: false,
      code: 'unstable-trial',
      path: 'trial',
    });
  });

  it('freezes and verifies catalogs, naming malformed, unfrozen and tampered digests', () => {
    const { catalog } = registerFirst();
    expect(freezeFunctionCatalog(null as unknown as FunctionCatalog)).toEqual({
      ok: false,
      code: 'not-a-catalog',
      path: 'catalog',
    });
    expect(verifyFunctionCatalog(null as unknown as FunctionCatalog)).toEqual({
      ok: false,
      code: 'not-a-catalog',
      path: 'catalog',
    });
    const frozen = freezeFunctionCatalog(catalog);
    if (!frozen.ok) throw new Error(frozen.code);
    expect(verifyFunctionCatalog({ ...frozen.catalog, digest: 'tampered' })).toEqual({
      ok: false,
      code: 'catalog-digest-mismatch',
      path: 'catalog.digest',
    });
  });
});
