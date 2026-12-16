/**
 * Controlled patch evolution: sigma shape, approval signature, base identity, unit-specific checks,
 * DL and trial rechecks, anchor regression, generation lineage and deterministic round sampling.
 */

import { describe, expect, it } from 'vitest';

import {
  XSD,
  applySigmaPatch,
  buildGraphSnapshot,
  compileKernel,
  composeFunction,
  createFunctionCatalog,
  freezeFunctionCatalog,
  parseSigma,
  registerFunction,
  roundSample,
  signApproval,
  trialFunction,
  verifyKernelDigest,
  type AnchorCase,
  type FunctionCatalog,
  type FunctionSpecInput,
  type GraphSnapshot,
  type Kernel,
  type KernelPartsInput,
  type OntologyDocument,
  type Row,
} from '../index.js';

const DOC: OntologyDocument = {
  id: 'urn:cortex:sigma',
  classes: [
    { id: 'urn:A' },
    { id: 'urn:B', subClassOf: ['urn:A'] },
    { id: 'urn:C', subClassOf: ['urn:A'] },
  ],
  properties: [{ id: 'urn:p', kind: 'object', domain: 'urn:A', range: 'urn:B' }],
};

const SAMPLE = snapshotOf([{ type: 'person', pk: 'p1', fields: { name: 'Ada' } }]);
const SNAPSHOT = snapshotOf([
  { type: 'person', pk: 'p1', fields: { name: 'Ada' } },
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

function lookupSpec(name: string, input: unknown = { name: 'x' }): FunctionSpecInput {
  void input;
  return {
    name,
    accepts: ['rows'],
    returns: 'rows',
    params: [],
    steps: [{ op: 'lookup_entities', ref: 'in', args: { field: 'id' } }],
  };
}

function register(spec: FunctionSpecInput, catalog: FunctionCatalog): FunctionCatalog {
  const composed = composeSpec(spec);
  const trial = trialFunction(composed, {
    sample: SAMPLE,
    full: SNAPSHOT,
    input: [{ id: 'person/p1' }],
  });
  if (!trial.ok) throw new Error(trial.code);
  const registered = registerFunction(catalog, composed, trial);
  if (!registered.ok) throw new Error(registered.code);
  return registered.catalog;
}

function frozenCatalog(): FunctionCatalog {
  let catalog = createFunctionCatalog();
  catalog = register(lookupSpec('lookup'), catalog);
  catalog = register(lookupSpec('other'), catalog);
  const frozen = freezeFunctionCatalog(catalog);
  if (!frozen.ok) throw new Error(frozen.code);
  return frozen.catalog;
}

const CATALOG = frozenCatalog();

function kernelOf(overrides: Partial<KernelPartsInput> = {}): Kernel {
  const reading = compileKernel({
    S: DOC,
    F: CATALOG,
    O: { operators: ['lookup_entities'] },
    G: SNAPSHOT,
    OWS: { questions: ['q1', 'q2'] },
    policy: { rounds: 5 },
    evaluator: { id: 'ev:exact', digest: 'sha256:ev' },
    toolchain: { node: '22' },
    ...overrides,
  });
  if (!reading.ok) throw new Error(reading.code);
  return reading.kernel;
}

const KERNEL = kernelOf();

function baseSigma(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    u: 'S',
    a: 'add',
    delta: { op: 'add', unit: 'S', target: 'urn:A', value: { id: 'urn:D' } },
    rho: 0.5,
    baseKernelId: KERNEL.kernelId,
    ...overrides,
  };
}

function signed(sigma: Record<string, unknown>, signer = 'reviewer'): Record<string, unknown> {
  const result = signApproval(sigma, signer);
  if (!result.ok) throw new Error(result.code);
  return result.sigma as unknown as Record<string, unknown>;
}

const ANCHOR_OUTPUT: readonly Row[] = [{ name: 'Ada', id: 'person/p1', type: 'person', pk: 'p1' }];

function apply(
  sigma: unknown,
  overrides: Partial<{ round: number; anchors: readonly AnchorCase[]; kernel: Kernel }> = {},
) {
  return applySigmaPatch(overrides.kernel ?? KERNEL, sigma, {
    round: overrides.round ?? 1,
    sample: SAMPLE,
    full: SNAPSHOT,
    anchors: overrides.anchors ?? [],
  });
}

describe('parseSigma and signApproval', () => {
  it('parses a minimal and a signed sigma, keeping the optional value', () => {
    const minimal = parseSigma({
      u: 'Q',
      a: 'add',
      delta: { op: 'add', unit: 'Q', target: 'q1', value: 'q9' },
      rho: 0,
      baseKernelId: 'k',
    });
    expect(minimal.ok).toBe(true);
    if (!minimal.ok) return;
    expect(minimal.sigma.delta.value).toBe('q9');
    const withoutValue = parseSigma({
      u: 'Q',
      a: 'add',
      delta: { op: 'add', unit: 'Q', target: 'q1' },
      rho: 1,
      baseKernelId: 'k',
    });
    expect(withoutValue.ok).toBe(true);
    if (withoutValue.ok) expect(withoutValue.sigma.delta.value).toBeUndefined();
  });

  it('refuses every malformed tuple field by code', () => {
    expect(parseSigma(null)).toMatchObject({ ok: false, code: 'not-a-sigma' });
    expect(parseSigma(baseSigma({ u: 'X' }))).toMatchObject({ ok: false, code: 'unknown-unit' });
    expect(parseSigma(baseSigma({ a: 'drop' }))).toMatchObject({
      ok: false,
      code: 'unknown-action',
    });
    expect(parseSigma(baseSigma({ delta: null }))).toMatchObject({
      ok: false,
      code: 'missing-delta',
    });
    expect(
      parseSigma(baseSigma({ delta: { op: 'rename', unit: 'S', target: 'x' } })),
    ).toMatchObject({ ok: false, code: 'delta-op-mismatch' });
    expect(parseSigma(baseSigma({ delta: { op: 'add', unit: 'F', target: 'x' } }))).toMatchObject({
      ok: false,
      code: 'delta-unit-mismatch',
    });
    expect(parseSigma(baseSigma({ delta: { op: 'add', unit: 'S', target: '' } }))).toMatchObject({
      ok: false,
      code: 'bad-target',
    });
    expect(parseSigma(baseSigma({ rho: 'x' }))).toMatchObject({
      ok: false,
      code: 'rho-out-of-range',
    });
    expect(parseSigma(baseSigma({ rho: -0.1 }))).toMatchObject({
      ok: false,
      code: 'rho-out-of-range',
    });
    expect(parseSigma(baseSigma({ rho: 1.1 }))).toMatchObject({
      ok: false,
      code: 'rho-out-of-range',
    });
    expect(parseSigma(baseSigma({ baseKernelId: '' }))).toMatchObject({
      ok: false,
      code: 'missing-base',
    });
    expect(parseSigma(baseSigma({ approval: null }))).toMatchObject({
      ok: false,
      code: 'bad-approval',
    });
    expect(parseSigma(baseSigma({ approval: { signer: '', signature: 'x' } }))).toMatchObject({
      ok: false,
      code: 'bad-approval',
    });
    expect(parseSigma(baseSigma({ approval: { signer: 'a', signature: '' } }))).toMatchObject({
      ok: false,
      code: 'bad-approval',
    });
  });

  it('signs deterministically, refuses a bad signer and re-signs a parsed sigma', () => {
    expect(signApproval(baseSigma(), '')).toMatchObject({ ok: false, code: 'bad-signer' });
    expect(signApproval(baseSigma(), 5)).toMatchObject({ ok: false, code: 'bad-signer' });
    expect(signApproval(null, 'a')).toMatchObject({ ok: false, code: 'not-a-sigma' });
    const one = signApproval(baseSigma(), 'reviewer');
    const two = signApproval(baseSigma(), 'reviewer');
    expect(one.ok && two.ok && one.sigma.approval?.signature).toBe(
      one.ok && two.ok ? two.sigma.approval?.signature : 'x',
    );
    const already = signed(baseSigma());
    const parsed = parseSigma(already);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.sigma.approval?.signer).toBe('reviewer');
  });
});

describe('applySigmaPatch refusals before the patch is reached', () => {
  it('checks parse, signature, base and round in order', () => {
    expect(apply(null)).toMatchObject({ ok: false, code: 'not-a-sigma' });
    expect(apply(baseSigma())).toMatchObject({ ok: false, code: 'unsigned' });
    const tampered = { ...signed(baseSigma()), rho: 0.9 };
    expect(apply(tampered)).toMatchObject({ ok: false, code: 'signature-mismatch' });
    const wrongBase = signed(baseSigma({ baseKernelId: 'other-kernel' }));
    expect(apply(wrongBase)).toMatchObject({ ok: false, code: 'base-mismatch' });
    const good = signed(baseSigma());
    expect(apply(good, { round: 1.5 })).toMatchObject({ ok: false, code: 'bad-round' });
    expect(apply(good, { round: 0 })).toMatchObject({ ok: false, code: 'round-cap' });
    expect(apply(good, { round: 6 })).toMatchObject({ ok: false, code: 'round-cap' });
  });
});

describe('S patches', () => {
  it('adds a class, producing generation+1 with a readable previous generation', () => {
    const result = apply(signed(baseSigma()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.previous.kernelId).toBe(KERNEL.kernelId);
    expect(result.kernel.generation).toBe(1);
    expect(result.kernel.parentRef).toBe(KERNEL.kernelId);
    expect(result.kernel.kernelId).not.toBe(KERNEL.kernelId);
    expect(result.kernel.S.classes.some((entry) => entry.id === 'urn:D')).toBe(true);
    const labelled = apply(
      signed(
        baseSigma({
          delta: {
            op: 'add',
            unit: 'S',
            target: 'urn:A',
            value: { id: 'urn:D', label: 'Dee', subClassOf: ['urn:A'] },
          },
        }),
      ),
    );
    expect(labelled.ok).toBe(true);
    if (labelled.ok) {
      expect(labelled.kernel.S.classes.find((entry) => entry.id === 'urn:D')).toEqual({
        id: 'urn:D',
        label: 'Dee',
        subClassOf: ['urn:A'],
      });
    }
    expect(verifyKernelDigest(result.kernel)).toEqual({ ok: true });
    expect(KERNEL.S.classes.some((entry) => entry.id === 'urn:D')).toBe(false);
  });

  it('refuses bad class values and duplicate targets', () => {
    const badValues: unknown[] = [
      null,
      { id: '' },
      { id: 'urn:X', label: 5 },
      { id: 'urn:X', subClassOf: [1] },
    ];
    for (const value of badValues) {
      expect(
        apply(signed(baseSigma({ delta: { op: 'add', unit: 'S', target: 'urn:A', value } }))),
      ).toMatchObject({ ok: false, code: 'bad-value' });
    }
    expect(
      apply(
        signed(
          baseSigma({ delta: { op: 'add', unit: 'S', target: 'urn:A', value: { id: 'urn:A' } } }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'duplicate-target' });
  });

  it('injects a property and validates its shape and uniqueness', () => {
    const value = {
      id: 'urn:q',
      kind: 'datatype',
      domain: 'urn:A',
      range: `${XSD}string`,
      required: true,
      maxCount: 2,
    };
    const result = apply(
      signed(
        baseSigma({ a: 'inject', delta: { op: 'inject', unit: 'S', target: 'urn:A', value } }),
      ),
    );
    expect(result.ok).toBe(true);
    if (result.ok)
      expect(result.kernel.S.properties.some((entry) => entry.id === 'urn:q')).toBe(true);
    const minimal = apply(
      signed(
        baseSigma({
          a: 'inject',
          delta: {
            op: 'inject',
            unit: 'S',
            target: 'urn:A',
            value: { id: 'urn:q2', kind: 'object', domain: 'urn:A', range: 'urn:B' },
          },
        }),
      ),
    );
    expect(minimal.ok).toBe(true);
    const badValues: unknown[] = [
      null,
      { id: 'urn:q', kind: 'other', domain: 'urn:A', range: 'urn:B' },
      { id: 'urn:q', kind: 'object', domain: '', range: 'urn:B' },
      { id: 'urn:q', kind: 'object', domain: 'urn:A', range: '' },
    ];
    for (const bad of badValues) {
      expect(
        apply(
          signed(
            baseSigma({
              a: 'inject',
              delta: { op: 'inject', unit: 'S', target: 'urn:A', value: bad },
            }),
          ),
        ),
      ).toMatchObject({ ok: false, code: 'bad-value' });
    }
    expect(
      apply(
        signed(
          baseSigma({
            a: 'inject',
            delta: { op: 'inject', unit: 'S', target: 'urn:A', value: { ...value, id: 'urn:p' } },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'duplicate-target' });
  });

  it('rejects a datatype property whose range is not a supported XSD datatype', () => {
    const bad = {
      id: 'urn:qbad',
      kind: 'datatype',
      domain: 'urn:A',
      range: 'urn:B',
    };
    expect(
      apply(
        signed(
          baseSigma({
            a: 'inject',
            delta: { op: 'inject', unit: 'S', target: 'urn:A', value: bad },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'dl-violation', path: 'unknown-datatype' });
  });

  it('renames, tightens and relaxes classes, naming missing targets and edges', () => {
    const renamed = apply(
      signed(
        baseSigma({
          a: 'rename',
          delta: { op: 'rename', unit: 'S', target: 'urn:B', value: 'Bee' },
        }),
      ),
    );
    expect(renamed.ok).toBe(true);
    if (renamed.ok) {
      expect(renamed.kernel.S.classes.find((entry) => entry.id === 'urn:B')?.label).toBe('Bee');
    }
    expect(
      apply(
        signed(
          baseSigma({
            a: 'rename',
            delta: { op: 'rename', unit: 'S', target: 'urn:Z', value: 'Z' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'unknown-target' });
    expect(
      apply(
        signed(
          baseSigma({
            a: 'rename',
            delta: { op: 'rename', unit: 'S', target: 'urn:B', value: '' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'bad-value' });
    expect(
      apply(
        signed(
          baseSigma({ a: 'rename', delta: { op: 'rename', unit: 'S', target: 'urn:B', value: 5 } }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'bad-value' });
    const tightened = apply(
      signed(
        baseSigma({
          a: 'tighten',
          delta: { op: 'tighten', unit: 'S', target: 'urn:C', value: 'urn:B' },
        }),
      ),
    );
    expect(tightened.ok).toBe(true);
    if (tightened.ok) {
      const cls = tightened.kernel.S.classes.find((entry) => entry.id === 'urn:C');
      expect(cls?.subClassOf).toEqual(['urn:A', 'urn:B']);
      const again = apply(
        signed(
          baseSigma({
            a: 'tighten',
            baseKernelId: tightened.kernel.kernelId,
            delta: { op: 'tighten', unit: 'S', target: 'urn:C', value: 'urn:B' },
          }),
        ),
        { kernel: tightened.kernel },
      );
      expect(again.ok).toBe(true);
      if (again.ok) {
        expect(again.kernel.S.classes.find((entry) => entry.id === 'urn:C')?.subClassOf).toEqual([
          'urn:A',
          'urn:B',
        ]);
      }
    }
    expect(
      apply(
        signed(
          baseSigma({
            a: 'tighten',
            delta: { op: 'tighten', unit: 'S', target: 'urn:C', value: '' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'bad-value' });
    expect(
      apply(
        signed(
          baseSigma({
            a: 'tighten',
            delta: { op: 'tighten', unit: 'S', target: 'urn:C', value: 'urn:Missing' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'dl-violation', path: 'unknown-class' });
    expect(
      apply(
        signed(
          baseSigma({
            a: 'tighten',
            delta: { op: 'tighten', unit: 'S', target: 'urn:A', value: 'urn:B' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'dl-violation', path: 'cycle' });
    const relaxed = apply(
      signed(
        baseSigma({
          a: 'relax',
          delta: { op: 'relax', unit: 'S', target: 'urn:B', value: 'urn:A' },
        }),
      ),
    );
    expect(relaxed.ok).toBe(true);
    if (relaxed.ok) {
      expect(relaxed.kernel.S.classes.find((entry) => entry.id === 'urn:B')?.subClassOf).toEqual(
        [],
      );
    }
    expect(
      apply(
        signed(
          baseSigma({
            a: 'relax',
            delta: { op: 'relax', unit: 'S', target: 'urn:B', value: 'urn:C' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'unknown-edge' });
    expect(
      apply(
        signed(
          baseSigma({ a: 'relax', delta: { op: 'relax', unit: 'S', target: 'urn:B', value: '' } }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'bad-value' });
    expect(
      apply(
        signed(
          baseSigma({
            a: 'relax',
            delta: { op: 'relax', unit: 'S', target: 'urn:Z', value: 'urn:A' },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'unknown-target' });
  });
});

describe('F patches', () => {
  it('adds a function after the dual-graph trial and refuses unsupported or failing adds', () => {
    const added = apply(
      signed(
        baseSigma({
          u: 'F',
          a: 'add',
          delta: { op: 'add', unit: 'F', target: 'newfn', value: lookupSpec('newfn') },
        }),
      ),
    );
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.kernel.F.entries.map((entry) => entry.name)).toContain('newfn');
      expect(added.kernel.generation).toBe(1);
    }
    expect(
      apply(
        signed(
          baseSigma({
            u: 'F',
            a: 'add',
            delta: { op: 'add', unit: 'F', target: 'lookup', value: lookupSpec('lookup') },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'duplicate-name' });
    expect(
      apply(
        signed(
          baseSigma({
            u: 'F',
            a: 'tighten',
            delta: { op: 'tighten', unit: 'F', target: 'lookup', value: 1 },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'unsupported-op' });
    expect(
      apply(
        signed(
          baseSigma({
            u: 'F',
            a: 'add',
            delta: {
              op: 'add',
              unit: 'F',
              target: 'bad',
              value: { name: 'bad', accepts: [], returns: 'rows', params: [], steps: [] },
            },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'invalid-function' });
    const needsSlot = {
      name: 'needs-slot',
      accepts: ['rows', 'rows'],
      returns: 'rows',
      params: [{ name: 'seed', kind: 'rows' }],
      steps: [{ op: 'lookup_entities', ref: 'slot', name: 'seed', args: { field: 'id' } }],
    };
    expect(
      apply(
        signed(
          baseSigma({
            u: 'F',
            a: 'add',
            delta: { op: 'add', unit: 'F', target: 'needs-slot', value: needsSlot },
          }),
        ),
      ),
    ).toMatchObject({ ok: false, code: 'trial-failed', path: 'missing-slot' });
  });

  it('renames a function, recomposing its digest, and refuses target problems', () => {
    const renamed = apply(
      signed(
        baseSigma({
          u: 'F',
          a: 'rename',
          delta: { op: 'rename', unit: 'F', target: 'lookup', value: 'lookup2' },
        }),
      ),
    );
    expect(renamed.ok).toBe(true);
    if (renamed.ok) {
      const names = renamed.kernel.F.entries.map((entry) => entry.name);
      expect(names).toContain('lookup2');
      expect(names).not.toContain('lookup');
    }
    const rename = (target: string, value: unknown, kernel: Kernel = KERNEL) =>
      apply(
        signed(
          baseSigma({
            u: 'F',
            a: 'rename',
            baseKernelId: kernel.kernelId,
            delta: { op: 'rename', unit: 'F', target, value },
          }),
        ),
        { kernel },
      );
    expect(rename('missing', 'x')).toMatchObject({ ok: false, code: 'unknown-target' });
    expect(rename('lookup', '')).toMatchObject({ ok: false, code: 'bad-value' });
    expect(rename('lookup', 'other')).toMatchObject({ ok: false, code: 'duplicate-target' });
    const malformed = freezeFunctionCatalog({
      frozen: false,
      entries: [
        {
          name: 'bad',
          accepts: [],
          returns: 'rows',
          params: [],
          steps: [],
          digest: 'x',
        },
      ],
      digest: '',
    });
    if (!malformed.ok) throw new Error(malformed.code);
    const brokenKernel = kernelOf({ F: malformed.catalog });
    expect(rename('bad', 'good', brokenKernel)).toMatchObject({
      ok: false,
      code: 'invalid-function',
    });
  });
});

describe('Q patches', () => {
  const delta = (op: string, target: string, value?: unknown) => ({
    u: 'Q',
    a: op,
    delta: { op, unit: 'Q', target, ...(value === undefined ? {} : { value }) },
  });

  it('adds, injects and renames questions with duplicate and value checks', () => {
    const added = apply(signed(baseSigma(delta('add', 'q3', 'q3'))));
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.kernel.OWS.questions).toEqual(['q1', 'q2', 'q3']);
    expect(apply(signed(baseSigma(delta('add', 'q1', 'q1'))))).toMatchObject({
      ok: false,
      code: 'duplicate-target',
    });
    expect(apply(signed(baseSigma(delta('add', 'q', ''))))).toMatchObject({
      ok: false,
      code: 'bad-value',
    });
    expect(apply(signed(baseSigma(delta('add', 'q', 5))))).toMatchObject({
      ok: false,
      code: 'bad-value',
    });
    const injected = apply(signed(baseSigma(delta('inject', 'q1', ['q2', 'q3']))));
    expect(injected.ok).toBe(true);
    if (injected.ok) expect(injected.kernel.OWS.questions).toEqual(['q1', 'q2', 'q3']);
    expect(apply(signed(baseSigma(delta('inject', 'q1', 'nope'))))).toMatchObject({
      ok: false,
      code: 'bad-value',
    });
    expect(apply(signed(baseSigma(delta('inject', 'q1', [1]))))).toMatchObject({
      ok: false,
      code: 'bad-value',
    });
    const renamed = apply(signed(baseSigma(delta('rename', 'q1', 'q9'))));
    expect(renamed.ok).toBe(true);
    if (renamed.ok) expect(renamed.kernel.OWS.questions).toEqual(['q9', 'q2']);
    expect(apply(signed(baseSigma(delta('rename', 'q9', 'q10'))))).toMatchObject({
      ok: false,
      code: 'unknown-target',
    });
    expect(apply(signed(baseSigma(delta('rename', 'q1', ''))))).toMatchObject({
      ok: false,
      code: 'bad-value',
    });
    expect(apply(signed(baseSigma(delta('rename', 'q1', 'q2'))))).toMatchObject({
      ok: false,
      code: 'duplicate-target',
    });
  });

  it('refuses tighten and relax on the question set', () => {
    expect(apply(signed(baseSigma(delta('tighten', 'q1', 1))))).toMatchObject({
      ok: false,
      code: 'unsupported-op',
    });
    expect(apply(signed(baseSigma(delta('relax', 'q1', 1))))).toMatchObject({
      ok: false,
      code: 'unsupported-op',
    });
  });
});

describe('anchors and round sampling', () => {
  const lookupAnchor: AnchorCase = {
    id: 'a1',
    function: 'lookup',
    input: [{ id: 'person/p1' }],
    expected: ANCHOR_OUTPUT,
  };

  it('passes an anchor whose answer is unchanged and drops a round that regresses one', () => {
    const unchanged = apply(signed(baseSigma()), { anchors: [lookupAnchor] });
    expect(unchanged.ok).toBe(true);
    const rename = signed(
      baseSigma({
        u: 'F',
        a: 'rename',
        delta: { op: 'rename', unit: 'F', target: 'lookup', value: 'lookup2' },
      }),
    );
    expect(apply(rename, { anchors: [lookupAnchor] })).toEqual({
      ok: false,
      code: 'anchor-regressed',
      path: 'a1',
    });
    expect(
      apply(signed(baseSigma()), {
        anchors: [
          { id: 'refused', function: 'missing', expected: [] },
          { id: 'mismatch', function: 'lookup', input: [{ id: 'person/p1' }], expected: [] },
          { id: 'no-input', function: 'lookup', expected: [] },
          { id: 'with-slots', function: 'lookup', slots: { unused: true }, expected: [] },
        ],
      }).ok,
    ).toBe(true);
  });

  it('samples a deterministic 20% slice and enforces the round cap', () => {
    expect(roundSample([], 1)).toEqual([]);
    expect(roundSample(['a'], 1)).toEqual(['a']);
    const items = Array.from({ length: 10 }, (_, index) => `q${index}`);
    const first = roundSample(items, 1);
    expect(first).toHaveLength(2);
    expect(roundSample(items, 1)).toEqual(first);
    expect(new Set(first).size).toBe(2);
    expect(roundSample(items, 2)).not.toEqual(first);
    expect(() => roundSample(items, 0)).toThrow(RangeError);
    expect(() => roundSample(items, 6)).toThrow(RangeError);
    expect(() => roundSample(items, 1.5)).toThrow(RangeError);
  });
});
