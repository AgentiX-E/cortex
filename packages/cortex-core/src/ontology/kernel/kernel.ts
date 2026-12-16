/**
 * The compiled kernel and its frozen identity: `K = (S, F, O, G, OWS, policy, evaluator, toolchain)`.
 *
 * ## What `kernelId` covers, and why each field is in it
 *
 * Two runs that disagree are only diagnosable if a reading names the exact kernel it ran under. The
 * ontology alone (`S`) is not enough: a policy edit, a new function in `F`, a different snapshot
 * fingerprint, a re-pinned evaluator or a moved toolchain all change what the same question means.
 * So `kernelId` is `sha256(canonical({ S, F, O, G, OWS, policy, evaluator, toolchain, generation,
 * parentRef }))`, where `G` enters as its snapshot fingerprint and `evaluator` enters by its id and
 * digest. `compileOntology.fingerprint` is untouched: it still names the document `S`, and the two
 * digests answer different questions.
 *
 * ## Freeze is a property of the value
 *
 * `compileKernel` deep-freezes the result. A write attempt is not a silent no-op: `mutateKernel`
 * answers with a named refusal, and `verifyKernelDigest` re-derives the id and checks the value is
 * still frozen and unchanged. `executeKernel` is a pure function of the kernel and a request; it
 * has no model dependency and emits one span whose tags come from closed sets, with logical ticks
 * (the request's tick and the number of operators run) rather than a wall clock.
 */

import { sha256Hex } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import { XSD_RANGES, type OntologyDocument } from '../projection.js';
import { codePointCompare } from '../terms.js';
import { executeFunction, verifyFunctionCatalog, type FunctionCatalog } from './functions.js';
import type { OperatorName, Row } from './operators.js';
import { gateGraph, gateRows, type GraphSnapshot } from './snapshot.js';

/** The operational write set `Q` patches: the questions a kernel may be asked. */
export type OperatingWriteSet = {
  readonly questions: readonly string[];
};

/** The evaluator part: a fixed id and the digest of its configuration. */
export type KernelEvaluator = {
  readonly id: string;
  readonly digest: string;
};

/** What a caller hands `compileKernel`. */
export type KernelPartsInput = {
  readonly S: OntologyDocument;
  readonly F: FunctionCatalog;
  readonly O: Readonly<Record<string, unknown>>;
  readonly G: GraphSnapshot;
  readonly OWS: OperatingWriteSet;
  readonly policy: Readonly<Record<string, unknown>>;
  readonly evaluator: KernelEvaluator;
  readonly toolchain: Readonly<Record<string, unknown>>;
  readonly generation?: number;
  readonly parentRef?: string | null;
};

/** The frozen kernel value. */
export type Kernel = {
  readonly S: OntologyDocument;
  readonly F: FunctionCatalog;
  readonly O: Readonly<Record<string, unknown>>;
  readonly G: GraphSnapshot;
  readonly OWS: OperatingWriteSet;
  readonly policy: Readonly<Record<string, unknown>>;
  readonly evaluator: KernelEvaluator;
  readonly toolchain: Readonly<Record<string, unknown>>;
  readonly generation: number;
  readonly parentRef: string | null;
  readonly kernelId: string;
};

/** The result of compiling or verifying. */
export type KernelReading =
  | { readonly ok: true; readonly kernel: Kernel }
  | { readonly ok: false; readonly code: string; readonly path?: string };

/** One execution span. Every tag is drawn from a closed set. */
export type KernelSpan = {
  readonly kernelId: string;
  readonly generation: number;
  readonly refused: boolean;
  readonly code: string | null;
  readonly rows: number;
  readonly operators: readonly OperatorName[];
  readonly repairs: readonly string[];
  readonly tick: number;
  readonly ticks: number;
};

/** The result of executing a kernel request. */
export type KernelExecution = {
  readonly ok: boolean;
  readonly code: string | null;
  readonly value: readonly Row[];
  readonly span: KernelSpan;
};

/** One request to a kernel. */
export type KernelRequest = {
  readonly function: string;
  readonly input?: readonly Row[] | undefined;
  readonly slots?: Readonly<Record<string, unknown>> | undefined;
  readonly tick: number;
};

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepFreeze(value: unknown): void {
  if (!isPlain(value) && !Array.isArray(value)) return;
  for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry);
  Object.freeze(value);
}

function deepFrozen(value: unknown): boolean {
  if (!isPlain(value) && !Array.isArray(value)) return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value as Record<string, unknown>).every(deepFrozen);
}

/** The digest of a kernel's content, excluding `kernelId` itself. */
function kernelIdOf(parts: {
  S: unknown;
  F: unknown;
  O: unknown;
  G: { fingerprint: string };
  OWS: unknown;
  policy: unknown;
  evaluator: KernelEvaluator;
  toolchain: unknown;
  generation: number;
  parentRef: string | null;
}): string {
  return sha256Hex(
    canonicalJson({
      S: parts.S,
      F: parts.F,
      O: parts.O,
      G: parts.G.fingerprint,
      OWS: parts.OWS,
      policy: parts.policy,
      evaluator: parts.evaluator,
      toolchain: parts.toolchain,
      generation: parts.generation,
      parentRef: parts.parentRef,
    }),
  );
}

/** Why an ontology document fails the deterministic DL recheck. */
export type DlReading = { readonly ok: true } | { readonly ok: false; readonly code: string };

/**
 * Deterministic DL recheck for `S`: unique classes, known superclasses and property endpoints, and
 * no subclass cycle. A property's domain must be a declared class; an `object` property's range
 * must be a declared class (`unknown-class`), while a `datatype` property's range must be a member
 * of the shared `XSD_RANGES` set (`unknown-datatype`), so a data range is never mistaken for an
 * unknown class. It is deliberately small: the RL closure is the authority for entailment, and
 * this check answers only the satisfiability questions a patch can break.
 */
export function checkDl(document: unknown): DlReading {
  if (
    !isPlain(document) ||
    !Array.isArray(document.classes) ||
    !Array.isArray(document.properties)
  ) {
    return { ok: false, code: 'bad-document' };
  }
  const ids = new Set<string>();
  for (const entry of document.classes) {
    if (!isPlain(entry) || typeof entry.id !== 'string' || entry.id === '') {
      return { ok: false, code: 'bad-class' };
    }
    if (ids.has(entry.id)) return { ok: false, code: 'duplicate-class' };
    ids.add(entry.id);
  }
  const parents = new Map<string, readonly string[]>();
  for (const entry of document.classes as readonly {
    id: string;
    subClassOf?: readonly string[];
  }[]) {
    const supers = entry.subClassOf === undefined ? [] : entry.subClassOf;
    for (const parent of supers) {
      if (!ids.has(parent)) return { ok: false, code: 'unknown-class' };
    }
    parents.set(entry.id, supers);
  }
  for (const entry of document.properties) {
    if (!isPlain(entry)) return { ok: false, code: 'bad-property' };
    if (entry.kind !== 'datatype' && entry.kind !== 'object') {
      return { ok: false, code: 'bad-property' };
    }
    if (typeof entry.domain !== 'string' || !ids.has(entry.domain)) {
      return { ok: false, code: 'unknown-class' };
    }
    if (entry.kind === 'datatype') {
      if (typeof entry.range !== 'string' || !XSD_RANGES.has(entry.range)) {
        return { ok: false, code: 'unknown-datatype' };
      }
      continue;
    }
    if (typeof entry.range !== 'string' || !ids.has(entry.range)) {
      return { ok: false, code: 'unknown-class' };
    }
  }
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): boolean => {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    visiting.add(id);
    for (const parent of parents.get(id) as readonly string[]) {
      if (visit(parent)) return true;
    }
    visiting.delete(id);
    done.add(id);
    return false;
  };
  for (const id of [...ids].sort(codePointCompare)) {
    if (visit(id)) return { ok: false, code: 'cycle' };
  }
  return { ok: true };
}

/**
 * Compile the eight parts and two lineage fields into a frozen kernel with its content address.
 *
 * Refusals: `bad-parts`, `dl-violation` (with the DL code in `detail`? kept as `dl-violation`),
 * `function-catalog-invalid`, `bad-graph`, `bad-evaluator`, `bad-generation`, `bad-parent`.
 */
export function compileKernel(input: KernelPartsInput): KernelReading {
  if (!isPlain(input)) return { ok: false, code: 'bad-parts', path: '$' };
  const dl = checkDl(input.S);
  if (!dl.ok) return { ok: false, code: 'dl-violation', path: dl.code };
  const catalog = verifyFunctionCatalog(input.F);
  if (!catalog.ok) return { ok: false, code: 'function-catalog-invalid', path: catalog.code };
  const graph = gateGraph(input.G);
  if (!graph.ok) return { ok: false, code: 'bad-graph', path: graph.code };
  const evaluator = input.evaluator;
  if (
    !isPlain(evaluator) ||
    typeof evaluator.id !== 'string' ||
    evaluator.id === '' ||
    typeof evaluator.digest !== 'string' ||
    evaluator.digest === ''
  ) {
    return { ok: false, code: 'bad-evaluator', path: 'evaluator' };
  }
  const generation = input.generation === undefined ? 0 : input.generation;
  if (!Number.isInteger(generation) || generation < 0) {
    return { ok: false, code: 'bad-generation', path: 'generation' };
  }
  const parentRef = input.parentRef === undefined ? null : input.parentRef;
  if (parentRef !== null && (typeof parentRef !== 'string' || parentRef === '')) {
    return { ok: false, code: 'bad-parent', path: 'parentRef' };
  }
  const body = {
    S: input.S,
    F: input.F,
    O: input.O,
    G: input.G,
    OWS: input.OWS,
    policy: input.policy,
    evaluator: { id: evaluator.id, digest: evaluator.digest },
    toolchain: input.toolchain,
    generation,
    parentRef,
  };
  const kernel = {
    ...body,
    kernelId: kernelIdOf(body),
  } as Kernel;
  deepFreeze(kernel);
  return { ok: true, kernel };
}

/** Re-derive a kernel's id and check it is still a deep-frozen value. */
export function verifyKernelDigest(
  kernel: Kernel,
): { readonly ok: true } | { readonly ok: false; readonly code: string } {
  if (!isPlain(kernel) || typeof kernel.kernelId !== 'string') {
    return { ok: false, code: 'not-a-kernel' };
  }
  if (!deepFrozen(kernel)) return { ok: false, code: 'not-frozen' };
  if (typeof kernel.parentRef !== 'string' && kernel.parentRef !== null) {
    return { ok: false, code: 'not-a-kernel' };
  }
  const recomputed = kernelIdOf(kernel);
  if (recomputed !== kernel.kernelId) return { ok: false, code: 'kernelId-mismatch' };
  return { ok: true };
}

/** Any attempt to write a frozen kernel answers with a named refusal. */
export function mutateKernel(
  kernel: Kernel,
  attempt: unknown,
): {
  readonly refused: true;
  readonly code: 'frozen-kernel';
  readonly kernelId: string;
  readonly attempt: string;
} {
  return Object.freeze({
    refused: true,
    code: 'frozen-kernel',
    kernelId: kernel.kernelId,
    attempt: typeof attempt,
  });
}

function refusalSpan(kernelId: string, generation: number, code: string, tick: number): KernelSpan {
  return Object.freeze({
    kernelId,
    generation,
    refused: true,
    code,
    rows: 0,
    operators: Object.freeze([]),
    repairs: Object.freeze([]),
    tick,
    ticks: 0,
  });
}

/**
 * Execute one function from the kernel's catalog against its snapshot, under its frozen identity.
 *
 * The span records the kernel id, generation, refusal code, row count, operator sequence, repair
 * reasons, the request's logical tick and the logical duration (number of operators run).
 */
export function executeKernel(kernel: Kernel, request: KernelRequest): KernelExecution {
  const tick = request.tick;
  if (!Number.isInteger(tick) || tick < 0) {
    return {
      ok: false,
      code: 'bad-tick',
      value: Object.freeze([]),
      span: refusalSpan('', 0, 'bad-tick', 0),
    };
  }
  const verified = verifyKernelDigest(kernel);
  if (!verified.ok) {
    return {
      ok: false,
      code: verified.code,
      value: Object.freeze([]),
      span: refusalSpan(kernel.kernelId, kernel.generation, verified.code, tick),
    };
  }
  const spec = kernel.F.entries.find((entry) => entry.name === request.function);
  if (spec === undefined) {
    return {
      ok: false,
      code: 'unknown-function',
      value: Object.freeze([]),
      span: refusalSpan(kernel.kernelId, kernel.generation, 'unknown-function', tick),
    };
  }
  const result = executeFunction(spec, {
    snapshot: kernel.G,
    input: request.input,
    slots: request.slots,
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      value: Object.freeze([]),
      span: refusalSpan(kernel.kernelId, kernel.generation, result.code, tick),
    };
  }
  const gate = gateRows(result.value, kernel.G);
  if (!gate.ok) {
    return {
      ok: false,
      code: gate.code,
      value: Object.freeze([]),
      span: refusalSpan(kernel.kernelId, kernel.generation, gate.code, tick),
    };
  }
  const span: KernelSpan = Object.freeze({
    kernelId: kernel.kernelId,
    generation: kernel.generation,
    refused: false,
    code: null,
    rows: result.value.length,
    operators: result.operators,
    repairs: result.repairs,
    tick,
    ticks: result.operators.length,
  });
  return Object.freeze({ ok: true, code: null, value: result.value, span });
}
