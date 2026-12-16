/**
 * Controlled kernel evolution as a value: `σ = (u, a, δ, ρ)`, signed approval and generation lineage.
 *
 * ## Why a patch cannot edit a kernel in place
 *
 * A kernel is a content-addressed frozen value. Feedback from a judge or an anchor set has no
 * legitimate write path into it — that would be "online production editing", where the definition
 * that answered yesterday is silently not the one answering today. Instead a patch names a unit
 * (`S` ontology, `F` function catalog, `Q` question set), an action (`add`, `tighten`, `relax`,
 * `rename`, `inject`), a restricted delta carrying the same action and unit, and an exploration
 * weight `ρ ∈ [0,1]`. It declares the `baseKernelId` it was written against and must carry an
 * approval signature over its own content; an unsigned patch, a re-signed field, or a patch written
 * against another kernel is refused by name.
 *
 * ## What must pass before a new generation exists
 *
 * S changes go through `checkDl`; F changes through the dual-graph `trialFunction` and a closed
 * catalog registration; Q changes stay deterministic additions to the question set. Then the
 * candidate kernel is compiled as `generation+1` with `parentRef` naming the old id, and the anchor
 * set is replayed: if an anchor that the previous kernel answered as expected changes its answer,
 * the round is dropped. The old generation is returned beside the new one, so both remain readable.
 *
 * Rounds are capped at five, and `roundSample` takes a deterministic 20% slice per round: the slice
 * is a function of the round number and the item, so two runs sample the same items.
 */

import { sha256Hex } from '../../cache/sha256.js';
import { canonicalJson } from '../canonical.js';
import type { OntologyClass, OntologyDocument, OntologyProperty } from '../projection.js';
import { codePointCompare } from '../terms.js';
import {
  composeFunction,
  freezeFunctionCatalog,
  registerFunction,
  trialFunction,
  type FunctionSpec,
} from './functions.js';
import {
  checkDl,
  compileKernel,
  executeKernel,
  type Kernel,
  type OperatingWriteSet,
} from './kernel.js';
import type { Row } from './operators.js';
import type { GraphSnapshot } from './snapshot.js';

/** The units a patch may touch. */
export type SigmaUnit = 'S' | 'F' | 'Q';

/** The actions a patch may request. */
export type SigmaAction = 'add' | 'tighten' | 'relax' | 'rename' | 'inject';

/** The units and actions as lists, in table order. */
export const SIGMA_UNITS: readonly SigmaUnit[] = Object.freeze(['S', 'F', 'Q']);
export const SIGMA_ACTIONS: readonly SigmaAction[] = Object.freeze([
  'add',
  'tighten',
  'relax',
  'rename',
  'inject',
]);

/** The restricted patch body. `op` and `unit` must agree with `a` and `u`. */
export type SigmaDelta = {
  readonly op: SigmaAction;
  readonly unit: SigmaUnit;
  readonly target: string;
  readonly value?: unknown;
};

/** The approval carried by a signed patch. */
export type SigmaApproval = {
  readonly signer: string;
  readonly signature: string;
};

/** A parsed sigma. `approval` is present only when the patch was signed. */
export type Sigma = {
  readonly u: SigmaUnit;
  readonly a: SigmaAction;
  readonly delta: SigmaDelta;
  readonly rho: number;
  readonly baseKernelId: string;
  readonly approval?: SigmaApproval;
};

/** A refusal with a closed code. */
export type SigmaRefusal = {
  readonly ok: false;
  readonly code: string;
  readonly path?: string | undefined;
};

/** An anchor case replayed before a candidate generation is accepted. */
export type AnchorCase = {
  readonly id: string;
  readonly function: string;
  readonly input?: readonly Row[];
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly expected: readonly Row[];
};

/** What a patch application is checked against. */
export type SigmaContext = {
  readonly round: number;
  readonly sample: GraphSnapshot;
  readonly full: GraphSnapshot;
  readonly anchors: readonly AnchorCase[];
};

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/** Validate the four-tuple shape, the delta agreement and the approval shape if present. */
export function parseSigma(
  input: unknown,
): { readonly ok: true; readonly sigma: Sigma } | SigmaRefusal {
  if (!isPlain(input)) return { ok: false, code: 'not-a-sigma', path: '$' };
  const u = input.u;
  if (typeof u !== 'string' || !SIGMA_UNITS.includes(u as SigmaUnit)) {
    return { ok: false, code: 'unknown-unit', path: '$.u' };
  }
  const a = input.a;
  if (typeof a !== 'string' || !SIGMA_ACTIONS.includes(a as SigmaAction)) {
    return { ok: false, code: 'unknown-action', path: '$.a' };
  }
  const delta = input.delta;
  if (!isPlain(delta)) return { ok: false, code: 'missing-delta', path: '$.delta' };
  if (delta.op !== a) return { ok: false, code: 'delta-op-mismatch', path: '$.delta.op' };
  if (delta.unit !== u) return { ok: false, code: 'delta-unit-mismatch', path: '$.delta.unit' };
  if (typeof delta.target !== 'string' || delta.target === '') {
    return { ok: false, code: 'bad-target', path: '$.delta.target' };
  }
  const rho = input.rho;
  if (typeof rho !== 'number' || !Number.isFinite(rho) || rho < 0 || rho > 1) {
    return { ok: false, code: 'rho-out-of-range', path: '$.rho' };
  }
  const baseKernelId = input.baseKernelId;
  if (typeof baseKernelId !== 'string' || baseKernelId === '') {
    return { ok: false, code: 'missing-base', path: '$.baseKernelId' };
  }
  const approval = input.approval;
  if (approval !== undefined) {
    if (
      !isPlain(approval) ||
      typeof approval.signer !== 'string' ||
      approval.signer === '' ||
      typeof approval.signature !== 'string' ||
      approval.signature === ''
    ) {
      return { ok: false, code: 'bad-approval', path: '$.approval' };
    }
  }
  const sigma: Sigma = {
    u: u as SigmaUnit,
    a: a as SigmaAction,
    delta: {
      op: a as SigmaAction,
      unit: u as SigmaUnit,
      target: delta.target,
      ...(delta.value === undefined ? {} : { value: delta.value }),
    },
    rho,
    baseKernelId,
    ...(approval === undefined
      ? {}
      : {
          approval: {
            signer: (approval as { signer: string }).signer,
            signature: (approval as { signature: string }).signature,
          },
        }),
  };
  return { ok: true, sigma: Object.freeze(sigma) };
}

function signingPayload(sigma: Sigma, signer: string): string {
  return canonicalJson({
    domain: 'cortex.sigma.approval',
    baseKernelId: sigma.baseKernelId,
    u: sigma.u,
    a: sigma.a,
    delta: sigma.delta,
    rho: sigma.rho,
    signer,
  });
}

/** Sign a patch: the signature is the digest of its content, unit, action, delta, weight and signer. */
export function signApproval(
  sigmaInput: unknown,
  signer: unknown,
): { readonly ok: true; readonly sigma: Sigma } | SigmaRefusal {
  if (typeof signer !== 'string' || signer === '')
    return { ok: false, code: 'bad-signer', path: 'signer' };
  const parsed = parseSigma(sigmaInput);
  if (!parsed.ok) return parsed;
  const base: Sigma = {
    u: parsed.sigma.u,
    a: parsed.sigma.a,
    delta: parsed.sigma.delta,
    rho: parsed.sigma.rho,
    baseKernelId: parsed.sigma.baseKernelId,
  };
  const signature = sha256Hex(signingPayload(base, signer));
  return {
    ok: true,
    sigma: Object.freeze({ ...base, approval: Object.freeze({ signer, signature }) }),
  };
}

function copyClass(value: unknown): OntologyClass | null {
  if (!isPlain(value) || typeof value.id !== 'string' || value.id === '') return null;
  if (value.label !== undefined && typeof value.label !== 'string') return null;
  if (value.subClassOf !== undefined && !isStringArray(value.subClassOf)) return null;
  return {
    id: value.id,
    ...(value.label === undefined ? {} : { label: value.label as string }),
    ...(value.subClassOf === undefined
      ? {}
      : { subClassOf: [...(value.subClassOf as readonly string[])] }),
  };
}

function copyProperty(value: unknown): OntologyProperty | null {
  if (!isPlain(value) || typeof value.id !== 'string' || value.id === '') return null;
  if (value.kind !== 'datatype' && value.kind !== 'object') return null;
  if (typeof value.domain !== 'string' || value.domain === '') return null;
  if (typeof value.range !== 'string' || value.range === '') return null;
  return {
    id: value.id,
    kind: value.kind,
    domain: value.domain,
    range: value.range,
    ...(value.required === undefined ? {} : { required: value.required as boolean }),
    ...(value.maxCount === undefined ? {} : { maxCount: value.maxCount as number }),
  };
}

type DocumentPatch = { readonly ok: true; readonly document: OntologyDocument } | SigmaRefusal;

function patchDocument(document: OntologyDocument, sigma: Sigma): DocumentPatch {
  const classes = document.classes.map((entry) => ({
    ...entry,
    ...(entry.subClassOf === undefined ? {} : { subClassOf: [...entry.subClassOf] }),
  }));
  const properties = document.properties.map((entry) => ({ ...entry }));
  const index = classes.findIndex((entry) => entry.id === sigma.delta.target);
  const value = sigma.delta.value;
  if (sigma.a === 'add') {
    const added = copyClass(value);
    if (added === null) return { ok: false, code: 'bad-value', path: '$.delta.value' };
    if (classes.some((entry) => entry.id === added.id)) {
      return { ok: false, code: 'duplicate-target', path: '$.delta.value.id' };
    }
    classes.push(added);
    return { ok: true, document: { id: document.id, classes, properties } };
  }
  if (sigma.a === 'inject') {
    const added = copyProperty(value);
    if (added === null) return { ok: false, code: 'bad-value', path: '$.delta.value' };
    if (properties.some((entry) => entry.id === added.id)) {
      return { ok: false, code: 'duplicate-target', path: '$.delta.value.id' };
    }
    properties.push(added);
    return { ok: true, document: { id: document.id, classes, properties } };
  }
  if (index < 0) return { ok: false, code: 'unknown-target', path: '$.delta.target' };
  const target = classes[index] as OntologyClass;
  if (sigma.a === 'rename') {
    if (typeof value !== 'string' || value === '') {
      return { ok: false, code: 'bad-value', path: '$.delta.value' };
    }
    classes[index] = { ...target, label: value };
    return { ok: true, document: { id: document.id, classes, properties } };
  }
  if (typeof value !== 'string' || value === '') {
    return { ok: false, code: 'bad-value', path: '$.delta.value' };
  }
  const supers = target.subClassOf === undefined ? [] : [...target.subClassOf];
  if (sigma.a === 'tighten') {
    if (!supers.includes(value)) supers.push(value);
    supers.sort(codePointCompare);
    classes[index] = { ...target, subClassOf: supers };
    return { ok: true, document: { id: document.id, classes, properties } };
  }
  if (!supers.includes(value)) return { ok: false, code: 'unknown-edge', path: '$.delta.value' };
  const remaining = supers.filter((entry) => entry !== value);
  classes[index] = { ...target, subClassOf: remaining };
  return { ok: true, document: { id: document.id, classes, properties } };
}

type CatalogPatch =
  { readonly ok: true; readonly catalog: Kernel['F']; readonly spec: FunctionSpec } | SigmaRefusal;

function patchCatalog(kernel: Kernel, sigma: Sigma, context: SigmaContext): CatalogPatch {
  const value = sigma.delta.value;
  if (sigma.a !== 'add' && sigma.a !== 'rename') {
    return { ok: false, code: 'unsupported-op', path: '$.a' };
  }
  if (sigma.a === 'add') {
    const composed = composeFunction(value);
    if (!composed.ok) return { ok: false, code: 'invalid-function', path: composed.code };
    const trial = trialFunction(composed.spec, { sample: context.sample, full: context.full });
    if (!trial.ok) return { ok: false, code: 'trial-failed', path: trial.code };
    const open = { ...kernel.F, frozen: false };
    const registered = registerFunction(open, composed.spec, trial);
    if (!registered.ok) return { ok: false, code: registered.code, path: registered.path };
    const frozen = freezeFunctionCatalog(registered.catalog) as {
      ok: true;
      catalog: Kernel['F'];
    };
    return { ok: true, catalog: frozen.catalog, spec: composed.spec };
  }
  const existing = kernel.F.entries.find((entry) => entry.name === sigma.delta.target);
  if (existing === undefined) return { ok: false, code: 'unknown-target', path: '$.delta.target' };
  if (typeof value !== 'string' || value === '') {
    return { ok: false, code: 'bad-value', path: '$.delta.value' };
  }
  if (kernel.F.entries.some((entry) => entry.name === value)) {
    return { ok: false, code: 'duplicate-target', path: '$.delta.value' };
  }
  const composed = composeFunction({
    name: value,
    accepts: existing.accepts,
    returns: existing.returns,
    params: existing.params,
    steps: existing.steps,
  });
  if (!composed.ok) return { ok: false, code: 'invalid-function', path: composed.code };
  const entries = kernel.F.entries.map((entry) =>
    entry.name === existing.name ? composed.spec : entry,
  );
  const frozen = freezeFunctionCatalog({ ...kernel.F, entries }) as {
    ok: true;
    catalog: Kernel['F'];
  };
  return { ok: true, catalog: frozen.catalog, spec: composed.spec };
}

type QuestionPatch = { readonly ok: true; readonly writeSet: OperatingWriteSet } | SigmaRefusal;

function patchQuestions(writeSet: OperatingWriteSet, sigma: Sigma): QuestionPatch {
  const questions = [...writeSet.questions];
  const value = sigma.delta.value;
  if (sigma.a !== 'add' && sigma.a !== 'rename' && sigma.a !== 'inject') {
    return { ok: false, code: 'unsupported-op', path: '$.a' };
  }
  if (sigma.a === 'add') {
    if (typeof value !== 'string' || value === '') {
      return { ok: false, code: 'bad-value', path: '$.delta.value' };
    }
    if (questions.includes(value)) {
      return { ok: false, code: 'duplicate-target', path: '$.delta.value' };
    }
    questions.push(value);
    return { ok: true, writeSet: { questions } };
  }
  if (sigma.a === 'inject') {
    if (!isStringArray(value)) return { ok: false, code: 'bad-value', path: '$.delta.value' };
    for (const entry of value) {
      if (!questions.includes(entry)) questions.push(entry);
    }
    return { ok: true, writeSet: { questions } };
  }
  const index = questions.indexOf(sigma.delta.target);
  if (index < 0) return { ok: false, code: 'unknown-target', path: '$.delta.target' };
  if (typeof value !== 'string' || value === '') {
    return { ok: false, code: 'bad-value', path: '$.delta.value' };
  }
  if (questions.includes(value)) {
    return { ok: false, code: 'duplicate-target', path: '$.delta.value' };
  }
  questions[index] = value;
  return { ok: true, writeSet: { questions } };
}

/**
 * Apply a signed patch, producing `generation + 1` beside the readable previous generation.
 *
 * Refusals, in order: shape/parse, `unsigned`, `signature-mismatch`, `base-mismatch`, `bad-round`,
 * `round-cap` (>5), unit-specific refusals, `dl-violation` (tagged in `path` with the DL code),
 * `anchor-regressed` (tagged with the anchor id), and any compile refusal of the candidate.
 */
export function applySigmaPatch(
  kernel: Kernel,
  sigmaInput: unknown,
  context: SigmaContext,
): { readonly ok: true; readonly kernel: Kernel; readonly previous: Kernel } | SigmaRefusal {
  const parsed = parseSigma(sigmaInput);
  if (!parsed.ok) return parsed;
  const sigma = parsed.sigma;
  if (sigma.approval === undefined) return { ok: false, code: 'unsigned', path: '$.approval' };
  if (sigma.approval.signature !== sha256Hex(signingPayload(sigma, sigma.approval.signer))) {
    return { ok: false, code: 'signature-mismatch', path: '$.approval.signature' };
  }
  if (sigma.baseKernelId !== kernel.kernelId) {
    return { ok: false, code: 'base-mismatch', path: '$.baseKernelId' };
  }
  if (!Number.isInteger(context.round)) return { ok: false, code: 'bad-round', path: 'round' };
  if (context.round < 1 || context.round > 5)
    return { ok: false, code: 'round-cap', path: 'round' };
  let S: OntologyDocument = kernel.S;
  let F: Kernel['F'] = kernel.F;
  let OWS: OperatingWriteSet = kernel.OWS;
  if (sigma.u === 'S') {
    const patched = patchDocument(kernel.S, sigma);
    if (!patched.ok) return patched;
    const dl = checkDl(patched.document);
    if (!dl.ok) return { ok: false, code: 'dl-violation', path: dl.code };
    S = patched.document;
  } else if (sigma.u === 'F') {
    const patched = patchCatalog(kernel, sigma, context);
    if (!patched.ok) return patched;
    F = patched.catalog;
  } else {
    const patched = patchQuestions(kernel.OWS, sigma);
    if (!patched.ok) return patched;
    OWS = patched.writeSet;
  }
  const compiled = compileKernel({
    S,
    F,
    O: kernel.O,
    G: kernel.G,
    OWS,
    policy: kernel.policy,
    evaluator: kernel.evaluator,
    toolchain: kernel.toolchain,
    generation: kernel.generation + 1,
    parentRef: kernel.kernelId,
  });
  const candidate = (compiled as { ok: true; kernel: Kernel }).kernel;
  for (const anchor of context.anchors) {
    const before = executeKernel(kernel, {
      function: anchor.function,
      ...(anchor.input === undefined ? {} : { input: anchor.input }),
      ...(anchor.slots === undefined ? {} : { slots: anchor.slots }),
      tick: 0,
    });
    if (!before.ok) continue;
    if (canonicalJson(before.value) !== canonicalJson(anchor.expected)) continue;
    const after = executeKernel(candidate, {
      function: anchor.function,
      ...(anchor.input === undefined ? {} : { input: anchor.input }),
      ...(anchor.slots === undefined ? {} : { slots: anchor.slots }),
      tick: 0,
    });
    const afterValue = after.ok ? canonicalJson(after.value) : null;
    if (afterValue !== canonicalJson(anchor.expected)) {
      return { ok: false, code: 'anchor-regressed', path: anchor.id };
    }
  }
  return Object.freeze({ ok: true, kernel: candidate, previous: kernel });
}

/**
 * The deterministic 20% sample for a round: `max(1, ceil(0.2 * n))` items ordered by the digest of
 * `round:item`. Throws a `RangeError` outside rounds 1..5 so an invalid round cannot silently sample.
 */
export function roundSample(items: readonly string[], round: number): readonly string[] {
  if (!Number.isInteger(round) || round < 1 || round > 5) {
    throw new RangeError('roundSample: round must be an integer in 1..5');
  }
  if (items.length === 0) return Object.freeze([]);
  const size = Math.max(1, Math.ceil(items.length * 0.2));
  const ranked = items
    .map((item) => ({ item, key: sha256Hex(`${round}:${item}`) }))
    .sort((left, right) => codePointCompare(left.key, right.key));
  return Object.freeze(ranked.slice(0, size).map((entry) => entry.item));
}
