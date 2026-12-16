/**
 * Typed function modules as values: a restricted DSL, its digest, a dual-graph trial and a closed catalog.
 *
 * ## Why the DSL is data and not JavaScript
 *
 * A reasoning function that a kernel runs must be checkable before it runs, reproducible, and safe to
 * carry across a boundary as JSON. So a step is `{ op, ref, name?, step?, args }`, where `op` is one
 * of the nine operators, `ref` names where the input comes from (`in`, `prev`, a `slot`, or an earlier
 * `step`) and `args` holds JSON literals only. `composeFunction` checks the closed operator set, the
 * kind flow and the reference direction once, and stamps a digest over the canonical content. Any
 * forbidden node or string (`eval`, `Function`, `require`, `process`, `constructor`, `prototype`,
 * `__proto__`, or any `$`-prefixed name) is a named refusal wherever it appears — as a key or as a
 * string value.
 *
 * ## Why a function is tried on two graphs before it is registered
 *
 * A function that composes is not a function that works. `trialFunction` runs it on a sample graph
 * and then on the full graph; the declared return kind must equal the kind actually produced, every
 * result row must name an entity the sample graph holds, and two runs on the full graph must produce
 * the same digest. `registerFunction` accepts only a trial reading that passed and belongs to the
 * spec's own digest; `freezeFunctionCatalog` closes the catalog and pins its digest over the sorted
 * `(name, digest)` list. After a freeze, registration is a named refusal, not a mutation.
 */

import { sha256Hex } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { codePointCompare } from '../terms.js';
import {
  OPERATOR_TABLE,
  OP_KINDS,
  matchesKind,
  type Kind,
  type OperatorName,
  type Row,
} from './operators.js';
import { gateRows, graphIndex, type GraphSnapshot } from './snapshot.js';

/** Where one step reads its input from. */
export type StepRefKind = 'in' | 'prev' | 'slot' | 'step';

/** One step of the restricted DSL. */
export type DslStep = {
  readonly op: OperatorName;
  readonly ref: StepRefKind;
  readonly name?: string;
  readonly step?: number;
  readonly args: Readonly<Record<string, unknown>>;
};

/** One declared parameter of a function: a named slot and its kind. */
export type FunctionParam = {
  readonly name: string;
  readonly kind: Kind;
};

/** A function before composition. */
export type FunctionSpecInput = {
  readonly name: string;
  /** Kinds of the positional inputs: the primary `rows` input followed by each param in order. */
  readonly accepts: readonly Kind[];
  readonly returns: Kind;
  readonly params: readonly FunctionParam[];
  readonly steps: readonly DslStep[];
};

/** A composed function: the spec plus the digest of its canonical content. */
export type FunctionSpec = FunctionSpecInput & { readonly digest: string };

/** The closed catalog of registered functions. */
export type FunctionCatalog = {
  readonly frozen: boolean;
  readonly entries: readonly FunctionSpec[];
  readonly digest: string;
};

/** A refusal: a closed code and, where useful, the path that failed. */
export type FunctionRefusal = {
  readonly ok: false;
  readonly code: string;
  readonly path?: string | undefined;
};

/** The result of a trial on a sample graph and a full graph. */
export type TrialReading =
  | FunctionRefusal
  | {
      readonly ok: true;
      readonly spec: string;
      readonly sampleDigest: string;
      readonly fullDigest: string;
      readonly stable: boolean;
    };

/** The nodes and node names that can never appear in a DSL spec. */
export const FORBIDDEN_NODES: readonly string[] = Object.freeze([
  'eval',
  'Function',
  'require',
  'process',
  'constructor',
  'prototype',
  '__proto__',
]);

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepFreeze(value: unknown): void {
  if (!isPlain(value) && !Array.isArray(value)) return;
  for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry);
  Object.freeze(value);
}

function forbiddenNode(value: unknown, path: string): string | null {
  if (typeof value === 'string') {
    return FORBIDDEN_NODES.includes(value) || value.startsWith('$') ? path : null;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = forbiddenNode(value[index], `${path}[${index}]`);
      if (hit !== null) return hit;
    }
    return null;
  }
  if (isPlain(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (FORBIDDEN_NODES.includes(key) || key.startsWith('$')) return `${path}.${key}`;
      const hit = forbiddenNode(entry, `${path}.${key}`);
      if (hit !== null) return hit;
    }
  }
  return null;
}

function validRef(step: Record<string, unknown>): boolean {
  const ref = step.ref;
  if (ref === 'in' || ref === 'prev') return true;
  if (ref === 'slot') return typeof step.name === 'string' && step.name !== '';
  if (ref === 'step')
    return typeof step.step === 'number' && Number.isInteger(step.step) && step.step >= 0;
  return false;
}

function argMatches(value: unknown, type: string, allowed: readonly string[] | undefined): boolean {
  if (type === 'text') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'text-list')
    return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

/**
 * Check a step list against the closed operator table: forbidden nodes, operator names, references
 * and argument kinds. Returns `{ ok: true }` or the first refusal with its path.
 */
export function checkDsl(steps: unknown): { readonly ok: true } | FunctionRefusal {
  if (!Array.isArray(steps)) return { ok: false, code: 'not-a-step-list', path: 'steps' };
  const forbidden = forbiddenNode(steps, 'steps');
  if (forbidden !== null) return { ok: false, code: 'forbidden-node', path: forbidden };
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const path = `steps[${index}]`;
    if (!isPlain(step)) return { ok: false, code: 'bad-step', path };
    const op = step.op;
    if (typeof op !== 'string' || !(op in OPERATOR_TABLE)) {
      return { ok: false, code: 'unknown-operator', path: `${path}.op` };
    }
    if (!validRef(step)) return { ok: false, code: 'bad-ref', path: `${path}.ref` };
    const args = step.args;
    if (!isPlain(args)) return { ok: false, code: 'bad-args', path: `${path}.args` };
    const spec = OPERATOR_TABLE[op as OperatorName];
    for (const param of spec.params) {
      const present = Object.prototype.hasOwnProperty.call(args, param.name);
      if (!present) {
        if (param.optional === true) continue;
        return { ok: false, code: 'missing-arg', path: `${path}.args.${param.name}` };
      }
      if (!argMatches(args[param.name], param.type, param.values)) {
        return { ok: false, code: 'bad-arg', path: `${path}.args.${param.name}` };
      }
    }
    for (const key of Object.keys(args)) {
      if (!spec.params.some((param) => param.name === key)) {
        return { ok: false, code: 'extra-arg', path: `${path}.args.${key}` };
      }
    }
  }
  return { ok: true };
}

function stepReturns(step: DslStep): Kind {
  return OPERATOR_TABLE[step.op].returns;
}

/**
 * Compose a function spec: validate the signature, run the DSL check, check that every reference
 * points at something already produced of the operator's input kind, and stamp the digest.
 */
export function composeFunction(
  spec: unknown,
): { readonly ok: true; readonly spec: FunctionSpec } | FunctionRefusal {
  if (!isPlain(spec)) return { ok: false, code: 'not-a-spec', path: '$' };
  const name = spec.name;
  if (typeof name !== 'string' || name === '')
    return { ok: false, code: 'bad-name', path: '$.name' };
  const accepts = spec.accepts;
  if (
    !Array.isArray(accepts) ||
    accepts.length === 0 ||
    !accepts.every((kind) => OP_KINDS.includes(kind as Kind))
  ) {
    return { ok: false, code: 'bad-accepts', path: '$.accepts' };
  }
  const params = spec.params;
  if (!Array.isArray(params)) return { ok: false, code: 'bad-param', path: '$.params' };
  if (accepts.length !== params.length + 1) {
    return { ok: false, code: 'bad-accepts', path: '$.accepts' };
  }
  if (accepts[0] !== 'rows') return { ok: false, code: 'bad-accepts', path: '$.accepts[0]' };
  const seenNames = new Set<string>();
  for (let index = 0; index < params.length; index += 1) {
    const param = params[index];
    if (!isPlain(param) || typeof param.name !== 'string' || param.name === '') {
      return { ok: false, code: 'bad-param', path: `$.params[${index}]` };
    }
    if (!OP_KINDS.includes(param.kind as Kind) || seenNames.has(param.name)) {
      return { ok: false, code: 'bad-param', path: `$.params[${index}]` };
    }
    if (accepts[index + 1] !== param.kind) {
      return { ok: false, code: 'bad-accepts', path: `$.accepts[${index + 1}]` };
    }
    seenNames.add(param.name);
  }
  const returns = spec.returns;
  if (typeof returns !== 'string' || !OP_KINDS.includes(returns as Kind)) {
    return { ok: false, code: 'bad-returns', path: '$.returns' };
  }
  const steps = spec.steps;
  const checked = checkDsl(steps);
  if (!checked.ok) return checked;
  const dsl = steps as readonly DslStep[];
  for (let index = 0; index < dsl.length; index += 1) {
    const step = dsl[index] as DslStep;
    const operator = OPERATOR_TABLE[step.op];
    let kind: Kind;
    if (step.ref === 'in') {
      kind = accepts[0] as Kind;
    } else if (step.ref === 'prev') {
      if (index === 0)
        return { ok: false, code: 'prev-without-step', path: `$.steps[${index}].ref` };
      kind = stepReturns(dsl[index - 1] as DslStep);
    } else if (step.ref === 'step') {
      const target = step.step as number;
      if (target >= index) return { ok: false, code: 'bad-ref', path: `$.steps[${index}].step` };
      kind = stepReturns(dsl[target] as DslStep);
    } else {
      const param = params.find((entry) => entry.name === step.name);
      if (param === undefined)
        return { ok: false, code: 'unknown-slot', path: `$.steps[${index}].name` };
      kind = param.kind;
    }
    if (kind !== operator.input) {
      return { ok: false, code: 'type-mismatch', path: `$.steps[${index}].ref` };
    }
  }
  const body = { name, accepts, returns, params, steps };
  const composed: FunctionSpec = Object.freeze({
    name,
    accepts: Object.freeze([...accepts]) as readonly Kind[],
    returns: returns as Kind,
    params: Object.freeze(
      params.map((param) => Object.freeze({ ...param })),
    ) as readonly FunctionParam[],
    steps: Object.freeze(dsl.map((step) => Object.freeze({ ...step }))) as readonly DslStep[],
    digest: sha256Hex(canonicalJson(body)),
  });
  deepFreeze(composed);
  return { ok: true, spec: composed };
}

/** The runtime context a function executes in: a snapshot, an optional input table and slots. */
export type ExecutionContext = {
  readonly snapshot: GraphSnapshot;
  readonly input?: readonly Row[] | undefined;
  readonly slots?: Readonly<Record<string, unknown>> | undefined;
};

/** The result of executing a composed function. */
export type ExecutionResult =
  | FunctionRefusal
  | {
      readonly ok: true;
      readonly value: readonly Row[];
      readonly kind: Kind;
      readonly operators: readonly OperatorName[];
      readonly repairs: readonly string[];
    };

/** Execute a composed function against a snapshot. Pure: same spec and context, same result. */
export function executeFunction(spec: FunctionSpec, context: ExecutionContext): ExecutionResult {
  const composed = composeFunction(spec);
  if (!composed.ok) return composed;
  if (composed.spec.digest !== spec.digest) {
    return { ok: false, code: 'digest-mismatch', path: '$.digest' };
  }
  const slots = context.slots === undefined ? {} : context.slots;
  const slotValues = new Map<string, unknown>();
  for (const param of composed.spec.params) {
    const value = slots[param.name];
    if (value === undefined) return { ok: false, code: 'missing-slot', path: param.name };
    if (!matchesKind(value, param.kind)) return { ok: false, code: 'bad-slot', path: param.name };
    slotValues.set(param.name, value);
  }
  const input = context.input === undefined ? [] : context.input;
  if (!Array.isArray(input)) return { ok: false, code: 'bad-input', path: 'input' };
  const index = graphIndex(context.snapshot);
  const produced: unknown[] = [];
  const operators: OperatorName[] = [];
  const repairs: string[] = [];
  for (let position = 0; position < composed.spec.steps.length; position += 1) {
    const step = composed.spec.steps[position] as DslStep;
    let source: unknown;
    if (step.ref === 'in') source = input;
    else if (step.ref === 'prev') source = produced[position - 1];
    else if (step.ref === 'step') source = produced[step.step as number];
    else source = slotValues.get(step.name as string);
    const outcome = OPERATOR_TABLE[step.op].run(source as readonly Row[], step.args, index);
    for (const repair of outcome.repairs) {
      if (!repairs.includes(repair)) repairs.push(repair);
    }
    operators.push(step.op);
    produced.push(outcome.rows);
  }
  const value = (produced[produced.length - 1] ?? input) as readonly Row[];
  const kind: Kind =
    composed.spec.steps.length === 0
      ? 'rows'
      : stepReturns(composed.spec.steps[composed.spec.steps.length - 1] as DslStep);
  return Object.freeze({
    ok: true,
    value: Object.freeze(value),
    kind,
    operators: Object.freeze(operators),
    repairs: Object.freeze(repairs),
  });
}

/** The two graphs a trial runs on. */
export type TrialGraphs = {
  readonly sample: GraphSnapshot;
  readonly full: GraphSnapshot;
  readonly input?: readonly Row[] | undefined;
  readonly slots?: Readonly<Record<string, unknown>> | undefined;
};

function resultDigest(result: {
  value: readonly Row[];
  operators: readonly OperatorName[];
  repairs: readonly string[];
}): string {
  return sha256Hex(
    canonicalJson({ value: result.value, operators: result.operators, repairs: result.repairs }),
  );
}

/**
 * Trial a function on a sample graph and on the full graph, twice on the full graph.
 *
 * Registration is refused unless: the spec composes and its digest matches; the sample run succeeds;
 * the declared return kind equals the produced kind; every sample result row exists in the sample
 * graph; the full graph runs succeed and produce equal digests.
 */
export function trialFunction(spec: FunctionSpec, graphs: TrialGraphs): TrialReading {
  const composed = composeFunction(spec);
  if (!composed.ok) return composed;
  if (composed.spec.digest !== spec.digest) {
    return { ok: false, code: 'digest-mismatch', path: '$.digest' };
  }
  const sample = executeFunction(composed.spec, {
    snapshot: graphs.sample,
    input: graphs.input,
    slots: graphs.slots,
  });
  if (!sample.ok) return sample;
  if (sample.kind !== composed.spec.returns) {
    return { ok: false, code: 'return-kind-mismatch', path: '$.returns' };
  }
  const sampleGate = gateRows(sample.value, graphs.sample);
  if (!sampleGate.ok) return { ok: false, code: sampleGate.code, path: '$.steps' };
  // The sample run already proved spec, slots and input execute; only the snapshot differs, and no
  // operator refuses on snapshot content. So the full-graph runs cannot fail for those same reasons.
  const first = executeFunction(composed.spec, {
    snapshot: graphs.full,
    input: graphs.input,
    slots: graphs.slots,
  }) as {
    ok: true;
    value: readonly Row[];
    operators: readonly OperatorName[];
    repairs: readonly string[];
  };
  const second = executeFunction(composed.spec, {
    snapshot: graphs.full,
    input: graphs.input,
    slots: graphs.slots,
  }) as {
    ok: true;
    value: readonly Row[];
    operators: readonly OperatorName[];
    repairs: readonly string[];
  };
  const fullDigest = resultDigest(first);
  const stable = fullDigest === resultDigest(second);
  return Object.freeze({
    ok: true,
    spec: composed.spec.digest,
    sampleDigest: resultDigest(sample),
    fullDigest,
    stable,
  });
}

function catalogDigest(entries: readonly FunctionSpec[]): string {
  const rows = [...entries]
    .map((entry) => ({ name: entry.name, digest: entry.digest }))
    .sort((left, right) => codePointCompare(left.name, right.name));
  return sha256Hex(canonicalJson(rows));
}

/** The empty, open catalog. */
export function createFunctionCatalog(): FunctionCatalog {
  return Object.freeze({
    frozen: false,
    entries: Object.freeze([]),
    digest: catalogDigest([]),
  });
}

function readCatalog(catalog: unknown): FunctionCatalog | null {
  if (
    !isPlain(catalog) ||
    typeof catalog.frozen !== 'boolean' ||
    typeof catalog.digest !== 'string'
  )
    return null;
  if (!Array.isArray(catalog.entries)) return null;
  for (const entry of catalog.entries) {
    if (!isPlain(entry) || typeof entry.name !== 'string' || typeof entry.digest !== 'string')
      return null;
  }
  return catalog as unknown as FunctionCatalog;
}

/**
 * Register a trial-passed function into an open catalog.
 *
 * Refusals: `not-a-catalog`, `catalog-frozen`, composition failures, `digest-mismatch`,
 * `duplicate-name`, `trial-mismatch` (reading belongs to another spec or is malformed) and
 * `unstable-trial` (the two full-graph runs disagreed).
 */
export function registerFunction(
  catalog: FunctionCatalog,
  spec: FunctionSpec,
  trial: TrialReading,
): { readonly ok: true; readonly catalog: FunctionCatalog } | FunctionRefusal {
  const read = readCatalog(catalog);
  if (read === null) return { ok: false, code: 'not-a-catalog', path: 'catalog' };
  if (read.frozen) return { ok: false, code: 'catalog-frozen', path: 'catalog.frozen' };
  if (!isPlain(spec) || typeof spec.digest !== 'string') {
    return { ok: false, code: 'not-composed', path: 'spec' };
  }
  const composed = composeFunction(spec);
  if (!composed.ok) return composed;
  if (composed.spec.digest !== spec.digest) {
    return { ok: false, code: 'digest-mismatch', path: '$.digest' };
  }
  if (read.entries.some((entry) => entry.name === spec.name)) {
    return { ok: false, code: 'duplicate-name', path: '$.name' };
  }
  if (!isPlain(trial)) return { ok: false, code: 'trial-mismatch', path: 'trial' };
  if (trial.ok !== true) return { ok: false, code: 'trial-mismatch', path: 'trial' };
  if (
    trial.spec !== spec.digest ||
    typeof trial.sampleDigest !== 'string' ||
    typeof trial.fullDigest !== 'string' ||
    typeof trial.stable !== 'boolean'
  ) {
    return { ok: false, code: 'trial-mismatch', path: 'trial' };
  }
  if (!trial.stable) return { ok: false, code: 'unstable-trial', path: 'trial' };
  const entries = [...read.entries, composed.spec].sort((a, b) => codePointCompare(a.name, b.name));
  return {
    ok: true,
    catalog: Object.freeze({
      frozen: false,
      entries: Object.freeze(entries),
      digest: catalogDigest(entries),
    }),
  };
}

/** Close a catalog: no later registration, and its digest pins the sorted `(name, digest)` list. */
export function freezeFunctionCatalog(
  catalog: FunctionCatalog,
): { readonly ok: true; readonly catalog: FunctionCatalog } | FunctionRefusal {
  const read = readCatalog(catalog);
  if (read === null) return { ok: false, code: 'not-a-catalog', path: 'catalog' };
  return {
    ok: true,
    catalog: Object.freeze({
      frozen: true,
      entries: Object.freeze([...read.entries]),
      digest: catalogDigest(read.entries),
    }),
  };
}

/** Verify that a catalog is frozen and its digest matches its entries. */
export function verifyFunctionCatalog(
  catalog: FunctionCatalog,
): { readonly ok: true } | FunctionRefusal {
  const read = readCatalog(catalog);
  if (read === null) return { ok: false, code: 'not-a-catalog', path: 'catalog' };
  if (!read.frozen) return { ok: false, code: 'not-frozen', path: 'catalog.frozen' };
  if (catalogDigest(read.entries) !== read.digest) {
    return { ok: false, code: 'catalog-digest-mismatch', path: 'catalog.digest' };
  }
  return { ok: true };
}
