/**
 * The compiled kernel: DL recheck, kernelId coverage, deep freeze, mutation refusal and execution spans.
 */

import { describe, expect, it } from 'vitest';

import {
  XSD,
  checkDl,
  compileKernel,
  compileOntology,
  composeFunction,
  createFunctionCatalog,
  executeKernel,
  freezeFunctionCatalog,
  mutateKernel,
  registerFunction,
  trialFunction,
  verifyKernelDigest,
  buildGraphSnapshot,
  type FunctionCatalog,
  type FunctionSpecInput,
  type GraphSnapshot,
  type Kernel,
  type KernelPartsInput,
  type OntologyDocument,
  type Row,
} from '../index.js';

const DOC: OntologyDocument = {
  id: 'urn:cortex:test',
  classes: [
    { id: 'urn:A', label: 'A' },
    { id: 'urn:B', subClassOf: ['urn:A'] },
    { id: 'urn:C', subClassOf: ['urn:A'] },
  ],
  properties: [{ id: 'urn:p', kind: 'object', domain: 'urn:A', range: 'urn:B' }],
};

const SAMPLE = snapshotOf([{ type: 'person', pk: 'p1', fields: { name: 'Ada', city: 'Suzhou' } }]);
const SNAPSHOT = snapshotOf([
  { type: 'person', pk: 'p1', fields: { name: 'Ada', city: 'Suzhou' } },
  { type: 'org', pk: 'acme', fields: { name: 'Acme' } },
]);

function snapshotOf(records: unknown): GraphSnapshot {
  const reading = buildGraphSnapshot(records, {});
  if (!reading.ok) throw new Error(reading.code);
  return reading.snapshot;
}

function composeSpec(input: FunctionSpecInput) {
  const reading = composeFunction(input);
  if (!reading.ok) throw new Error(reading.code);
  return reading.spec;
}

function catalogWith(): FunctionCatalog {
  const entries: {
    input: FunctionSpecInput;
    rows?: readonly Row[];
    slots?: Record<string, unknown>;
  }[] = [
    {
      input: {
        name: 'lookup',
        accepts: ['rows'],
        returns: 'rows',
        params: [],
        steps: [{ op: 'lookup_entities', ref: 'in', args: { field: 'id' } }],
      },
      rows: [{ id: 'person/p1' }],
    },
    {
      input: {
        name: 'extract-slots',
        accepts: ['rows'],
        returns: 'rows',
        params: [],
        steps: [
          {
            op: 'extract_runtime_slots',
            ref: 'in',
            args: { names: ['id', 'name', 'city'], required: ['city'] },
          },
        ],
      },
      rows: [{ id: 'person/p1', name: 'Ada', city: 'Suzhou' }],
    },
    {
      input: {
        name: 'from-slot',
        accepts: ['rows', 'rows'],
        returns: 'rows',
        params: [{ name: 'seed', kind: 'rows' }],
        steps: [{ op: 'lookup_entities', ref: 'slot', name: 'seed', args: { field: 'id' } }],
      },
      rows: [],
      slots: { seed: [{ id: 'org/acme' }] },
    },
    {
      input: {
        name: 'project-names',
        accepts: ['rows'],
        returns: 'rows',
        params: [],
        steps: [{ op: 'project_properties', ref: 'in', args: { fields: ['name'] } }],
      },
    },
  ];
  let catalog = createFunctionCatalog();
  for (const entry of entries) {
    const spec = composeSpec(entry.input);
    const trial = trialFunction(spec, {
      sample: SAMPLE,
      full: SNAPSHOT,
      ...(entry.rows === undefined ? {} : { input: entry.rows }),
      ...(entry.slots === undefined ? {} : { slots: entry.slots }),
    });
    if (!trial.ok) throw new Error(`${entry.input.name}: ${trial.code}`);
    const registered = registerFunction(catalog, spec, trial);
    if (!registered.ok) throw new Error(registered.code);
    catalog = registered.catalog;
  }
  const frozen = freezeFunctionCatalog(catalog);
  if (!frozen.ok) throw new Error(frozen.code);
  return frozen.catalog;
}

const CATALOG = catalogWith();

function partsOf(overrides: Partial<KernelPartsInput> = {}): KernelPartsInput {
  return {
    S: DOC,
    F: CATALOG,
    O: { operators: ['lookup_entities'] },
    G: SNAPSHOT,
    OWS: { questions: ['q1', 'q2'] },
    policy: { rounds: 5 },
    evaluator: { id: 'ev:exact', digest: 'sha256:evaluator' },
    toolchain: { node: '22' },
    ...overrides,
  };
}

function kernelOf(overrides: Partial<KernelPartsInput> = {}): Kernel {
  const reading = compileKernel(partsOf(overrides));
  if (!reading.ok) throw new Error(reading.code);
  return reading.kernel;
}

function freezeAll(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  for (const entry of Object.values(value as Record<string, unknown>)) freezeAll(entry);
  return Object.freeze(value);
}

describe('the deterministic DL recheck', () => {
  it('accepts a well-formed document and a shared DAG parent', () => {
    expect(checkDl(DOC)).toEqual({ ok: true });
  });

  it('accepts datatype properties with a supported XSD range beside object properties', () => {
    const document: OntologyDocument = {
      id: 'urn:cortex:data',
      classes: [{ id: 'urn:A' }, { id: 'urn:B', subClassOf: ['urn:A'] }],
      properties: [
        { id: 'urn:name', kind: 'datatype', domain: 'urn:A', range: `${XSD}string` },
        { id: 'urn:count', kind: 'datatype', domain: 'urn:A', range: `${XSD}integer` },
        { id: 'urn:when', kind: 'datatype', domain: 'urn:A', range: `${XSD}dateTime` },
        { id: 'urn:rel', kind: 'object', domain: 'urn:A', range: 'urn:B' },
      ],
    };
    expect(checkDl(document)).toEqual({ ok: true });
    const compiled = compileOntology(document);
    expect(typeof compiled.fingerprint).toBe('string');
    expect(checkDl(compiled.document)).toEqual({ ok: true });
    const first = kernelOf({ S: document });
    const second = kernelOf({ S: document });
    expect(first.kernelId).toBe(second.kernelId);
    expect(verifyKernelDigest(first)).toEqual({ ok: true });
  });

  it('names each defect', () => {
    expect(checkDl(null)).toEqual({ ok: false, code: 'bad-document' });
    expect(checkDl({ classes: [], properties: [] })).toEqual({ ok: true });
    expect(checkDl({ classes: [null], properties: [] })).toEqual({ ok: false, code: 'bad-class' });
    expect(checkDl({ classes: [{ id: '' }], properties: [] })).toEqual({
      ok: false,
      code: 'bad-class',
    });
    expect(checkDl({ classes: [{ id: 'A' }, { id: 'A' }], properties: [] })).toEqual({
      ok: false,
      code: 'duplicate-class',
    });
    expect(checkDl({ classes: [{ id: 'A', subClassOf: ['Z'] }], properties: [] })).toEqual({
      ok: false,
      code: 'unknown-class',
    });
    expect(
      checkDl({
        classes: [{ id: 'A' }],
        properties: [{ id: 'p', kind: 'object', domain: 'Z', range: 'A' }],
      }),
    ).toEqual({ ok: false, code: 'unknown-class' });
    expect(
      checkDl({
        classes: [{ id: 'A' }],
        properties: [{ id: 'p', kind: 'object', domain: 'A', range: 'Z' }],
      }),
    ).toEqual({ ok: false, code: 'unknown-class' });
    expect(checkDl({ classes: [], properties: [null] })).toEqual({
      ok: false,
      code: 'bad-property',
    });
    expect(
      checkDl({
        classes: [
          { id: 'A', subClassOf: ['B'] },
          { id: 'B', subClassOf: ['A'] },
        ],
        properties: [],
      }),
    ).toEqual({ ok: false, code: 'cycle' });
  });

  it('refuses an invalid datatype range with its own code', () => {
    const withRange = (range: unknown) =>
      checkDl({
        classes: [{ id: 'A' }],
        properties: [{ id: 'p', kind: 'datatype', domain: 'A', range }],
      });
    expect(withRange(`${XSD}notAType`)).toEqual({ ok: false, code: 'unknown-datatype' });
    expect(withRange('urn:B')).toEqual({ ok: false, code: 'unknown-datatype' });
    expect(withRange('')).toEqual({ ok: false, code: 'unknown-datatype' });
    expect(withRange('XMLSchema#string')).toEqual({ ok: false, code: 'unknown-datatype' });
    expect(withRange(7)).toEqual({ ok: false, code: 'unknown-datatype' });
    expect(
      checkDl({
        classes: [{ id: 'A' }],
        properties: [{ id: 'p', kind: 'link', domain: 'A', range: 'A' }],
      }),
    ).toEqual({ ok: false, code: 'bad-property' });
  });
});

describe('compileKernel', () => {
  it('compiles a frozen kernel with default lineage and an explicit lineage', () => {
    const kernel = kernelOf();
    expect(kernel.kernelId).toMatch(/^[0-9a-f]{64}$/);
    expect(kernel.generation).toBe(0);
    expect(kernel.parentRef).toBeNull();
    expect(Object.isFrozen(kernel)).toBe(true);
    expect(Object.isFrozen(kernel.F.entries[0])).toBe(true);
    const next = kernelOf({ generation: 2, parentRef: kernel.kernelId });
    expect(next.generation).toBe(2);
    expect(next.parentRef).toBe(kernel.kernelId);
    expect(next.kernelId).not.toBe(kernel.kernelId);
  });

  it('refuses every malformed part by code', () => {
    expect(compileKernel(null as unknown as KernelPartsInput)).toEqual({
      ok: false,
      code: 'bad-parts',
      path: '$',
    });
    const cycle: OntologyDocument = {
      id: 'urn:cycle',
      classes: [
        { id: 'urn:A', subClassOf: ['urn:B'] },
        { id: 'urn:B', subClassOf: ['urn:A'] },
      ],
      properties: [],
    };
    expect(compileKernel(partsOf({ S: cycle }))).toEqual({
      ok: false,
      code: 'dl-violation',
      path: 'cycle',
    });
    const open = createFunctionCatalog();
    expect(compileKernel(partsOf({ F: open }))).toEqual({
      ok: false,
      code: 'function-catalog-invalid',
      path: 'not-frozen',
    });
    expect(compileKernel(partsOf({ G: { ...SNAPSHOT, records: [] } }))).toEqual({
      ok: false,
      code: 'bad-graph',
      path: 'snapshot-digest-mismatch',
    });
    expect(compileKernel(partsOf({ evaluator: null as never }))).toEqual({
      ok: false,
      code: 'bad-evaluator',
      path: 'evaluator',
    });
    expect(compileKernel(partsOf({ evaluator: { id: '', digest: 'd' } }))).toEqual({
      ok: false,
      code: 'bad-evaluator',
      path: 'evaluator',
    });
    expect(compileKernel(partsOf({ evaluator: { id: 'e', digest: '' } }))).toEqual({
      ok: false,
      code: 'bad-evaluator',
      path: 'evaluator',
    });
    expect(compileKernel(partsOf({ generation: -1 }))).toEqual({
      ok: false,
      code: 'bad-generation',
      path: 'generation',
    });
    expect(compileKernel(partsOf({ generation: 1.5 }))).toEqual({
      ok: false,
      code: 'bad-generation',
      path: 'generation',
    });
    expect(compileKernel(partsOf({ parentRef: '' }))).toEqual({
      ok: false,
      code: 'bad-parent',
      path: 'parentRef',
    });
    expect(compileKernel(partsOf({ parentRef: 5 as unknown as string }))).toEqual({
      ok: false,
      code: 'bad-parent',
      path: 'parentRef',
    });
  });
});

describe('verifyKernelDigest and mutateKernel', () => {
  it('accepts the compiled kernel and names every mutation of the value', () => {
    const kernel = kernelOf();
    expect(verifyKernelDigest(kernel)).toEqual({ ok: true });
    expect(verifyKernelDigest(null as unknown as Kernel)).toEqual({
      ok: false,
      code: 'not-a-kernel',
    });
    expect(verifyKernelDigest({} as unknown as Kernel)).toEqual({
      ok: false,
      code: 'not-a-kernel',
    });
    const unfrozen = JSON.parse(JSON.stringify(kernel)) as Kernel;
    expect(verifyKernelDigest(unfrozen)).toEqual({ ok: false, code: 'not-frozen' });
    const badParent = freezeAll({ ...kernel, parentRef: 5 }) as Kernel;
    expect(verifyKernelDigest(badParent)).toEqual({ ok: false, code: 'not-a-kernel' });
    const tampered = freezeAll({ ...kernel, O: { operators: ['changed'] } }) as Kernel;
    expect(verifyKernelDigest(tampered)).toEqual({ ok: false, code: 'kernelId-mismatch' });
  });

  it('answers a write attempt with a named refusal', () => {
    const kernel = kernelOf();
    expect(mutateKernel(kernel, { field: 'S' })).toEqual({
      refused: true,
      code: 'frozen-kernel',
      kernelId: kernel.kernelId,
      attempt: 'object',
    });
    expect(mutateKernel(kernel, 'replace').attempt).toBe('string');
  });
});

describe('executeKernel', () => {
  it('runs a kernel function and emits one span with logical ticks and tags', () => {
    const kernel = kernelOf();
    const result = executeKernel(kernel, {
      function: 'lookup',
      input: [{ id: 'person/p1' }, { id: 'org/acme' }],
      tick: 7,
    });
    expect(result.ok).toBe(true);
    expect(result.code).toBeNull();
    expect(result.value.map((row) => row.id)).toEqual(['person/p1', 'org/acme']);
    expect(result.span).toEqual({
      kernelId: kernel.kernelId,
      generation: 0,
      refused: false,
      code: null,
      rows: 2,
      operators: ['lookup_entities'],
      repairs: [],
      tick: 7,
      ticks: 1,
    });
    const repaired = executeKernel(kernel, {
      function: 'extract-slots',
      input: [{ id: 'person/p1', name: 'Ada' }],
      tick: 1,
    });
    expect(repaired.ok).toBe(true);
    expect(repaired.span.repairs).toEqual(['missing-slot']);
    const slotted = executeKernel(kernel, {
      function: 'from-slot',
      slots: { seed: [{ id: 'org/acme' }] },
      tick: 2,
    });
    expect(slotted.ok).toBe(true);
    expect(slotted.value.map((row) => row.id)).toEqual(['org/acme']);
  });

  it('refuses a bad tick, a moved digest, an unknown function, a failed call and a row gate', () => {
    const kernel = kernelOf();
    expect(executeKernel(kernel, { function: 'lookup', tick: -1 })).toMatchObject({
      ok: false,
      code: 'bad-tick',
      value: [],
      span: { refused: true, code: 'bad-tick', tick: 0, kernelId: '' },
    });
    expect(executeKernel(kernel, { function: 'lookup', tick: 1.5 }).code).toBe('bad-tick');
    const tampered = freezeAll({ ...kernel, O: { operators: ['changed'] } }) as Kernel;
    expect(executeKernel(tampered, { function: 'lookup', tick: 0 })).toMatchObject({
      ok: false,
      code: 'kernelId-mismatch',
      span: { kernelId: kernel.kernelId, refused: true, code: 'kernelId-mismatch' },
    });
    expect(executeKernel(kernel, { function: 'missing', tick: 0 })).toMatchObject({
      ok: false,
      code: 'unknown-function',
      span: { refused: true, code: 'unknown-function' },
    });
    expect(executeKernel(kernel, { function: 'from-slot', tick: 0 })).toMatchObject({
      ok: false,
      code: 'missing-slot',
      span: { refused: true, code: 'missing-slot' },
    });
    expect(
      executeKernel(kernel, {
        function: 'project-names',
        input: [{ id: 'person/p1', name: 'Ada' }],
        tick: 0,
      }),
    ).toMatchObject({
      ok: false,
      code: 'row-outside-snapshot',
      span: { refused: true, code: 'row-outside-snapshot' },
    });
  });
});
