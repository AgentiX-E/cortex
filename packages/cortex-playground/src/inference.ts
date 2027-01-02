/**
 * SHACL 1.2 inference-rules readings: the rules one shapes graph declares executed against one data
 * graph, with the per-application derivation trace the portal's rules page prints.
 *
 * ## What the reading carries
 *
 * The page answers the three questions a rule author asks when a derivation does not do what they
 * expected: which rules the shapes graph declares (`rules`, with layer, order, run-once, conditions,
 * expected predicates and a named problem when the rule is unusable), what the execution derived
 * (`inferred`, plus the `sh:expectedPredicate` triples `derived` and the `sh:tempTriple` triples
 * `temporary`, which leave the graph again), and how it got there (`applications`: one record per
 * rule and focus node per pass, naming only the triples that application was the first to add).
 * The kernel decides everything; the reading renders terms as text and keeps the order the kernel
 * produced.
 *
 * ## Refusals are named, not guessed
 *
 * Both uploads are decoded through the RDF syntax table only, the same table the validation page
 * uses: a shapes upload is read as a shapes graph, not through the `shacl` semantic adapter, so an
 * upload that folds to a table or to no graph is refused as `shapes-not-a-graph` /
 * `data-not-a-graph` naming the file rather than run against an empty graph.
 */

import { codePointCompare, executeRules, readShapesGraph } from '@agentix-e/cortex-core/ontology';
import type {
  JsPort,
  Quad,
  QueryPort,
  ShaclRule,
  ShapesGraph,
  Shape,
} from '@agentix-e/cortex-core/ontology';

import { portalTenant } from './tenant.js';
import type { UploadRefusal } from './upload.js';
import { decodeValidationPair, foldValidationGraph, termText } from './validation.js';
import type { ValidationInput, ValidationUpload } from './validation.js';

/** One rule as the reading carries it: its declared schedule and the parts that gate it. */
export type InferenceRuleView = {
  /** Display text of the rule node: an IRI unwrapped, a blank node as `_:label`. */
  readonly id: string;
  readonly kind: 'sparql' | 'triple' | 'js';
  readonly layer: number;
  readonly order: number;
  readonly once: boolean;
  readonly conditions: readonly string[];
  readonly expectedPredicates: readonly string[];
  /** Present when the reader could not use the rule; the execution reports it as a failure. */
  readonly problem?: string;
};

/** One rule application of a traced execution, in execution order. */
export type InferenceApplicationView = {
  /** Display text of the rule node. */
  readonly rule: string;
  readonly layer: number;
  readonly order: number;
  /** The fixpoint iteration index (0-based), or `null` for a `sh:runOnce` rule. */
  readonly pass: number | null;
  readonly once: boolean;
  /** The focus node, absent for a global rule. */
  readonly focus?: string;
  /** The triples this application was the first to add, in display form. */
  readonly added: readonly string[];
};

/** One inference reading: the derivation, or the refusals that stopped it. */
export type InferenceReading =
  | {
      readonly ok: true;
      readonly tenant: string;
      readonly shapesFileName: string;
      readonly dataFileName: string;
      readonly shapesFormat: string;
      readonly dataFormat: string;
      readonly ruleCount: number;
      readonly ruleSetCount: number;
      readonly rules: readonly InferenceRuleView[];
      readonly ignored: readonly string[];
      readonly layers: readonly number[];
      readonly inferred: readonly string[];
      readonly derived: readonly string[];
      readonly temporary: readonly string[];
      readonly applications: readonly InferenceApplicationView[];
      readonly failures: readonly string[];
    }
  | {
      readonly ok: false;
      readonly shapesFileName: string;
      readonly dataFileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

/**
 * Display text of a term key: the IRI a key wraps is unwrapped, a blank node is written `_:label`,
 * and a literal or triple-term key is printed verbatim.
 */
export function keyText(key: string): string {
  if (key.startsWith('I<') && key.endsWith('>')) return key.slice(2, -1);
  if (key.startsWith('B_:')) return `_:${key.slice(3)}`;
  return key;
}

function tripleText(quad: Quad): string {
  return `${termText(quad.s)} ${termText(quad.p)} ${termText(quad.o)} .`;
}

function ruleViewOf(rule: ShaclRule): InferenceRuleView {
  return {
    id: keyText(rule.id),
    kind: rule.kind,
    layer: rule.layer,
    order: rule.order,
    once: rule.runOnce === true,
    conditions: [...(rule.conditions ?? [])],
    expectedPredicates: [...(rule.expectedPredicates ?? [])],
    ...(rule.problem === undefined ? {} : { problem: rule.problem }),
  };
}

/**
 * Every rule the shapes graph declares, sorted by layer, then order, then id. A shape's nested
 * property shapes are walked so a rule linked from one is listed too; a rule node reachable through
 * two shapes is listed once.
 */
function rulesOf(graph: ShapesGraph): readonly ShaclRule[] {
  const byId = new Map<string, ShaclRule>();
  const add = (rule: ShaclRule): void => {
    if (!byId.has(rule.id)) byId.set(rule.id, rule);
  };
  const walk = (shape: Shape): void => {
    for (const rule of shape.rules ?? []) add(rule);
    for (const property of shape.properties) walk(property);
  };
  for (const shape of graph.shapes) walk(shape);
  for (const rule of graph.rules ?? []) add(rule);
  return [...byId.values()].sort(
    (left, right) =>
      left.layer - right.layer || left.order - right.order || codePointCompare(left.id, right.id),
  );
}

function refusedReading(
  shapesFileName: string,
  dataFileName: string,
  refusals: readonly UploadRefusal[],
): Extract<InferenceReading, { readonly ok: false }> {
  return { ok: false, shapesFileName, dataFileName, refusals };
}

type InferenceRun =
  | { readonly ok: true; readonly reading: Extract<InferenceReading, { readonly ok: true }> }
  | {
      readonly ok: false;
      readonly reading: Extract<InferenceReading, { readonly ok: false }>;
      readonly refusals: readonly UploadRefusal[];
    };

function inferenceRun(
  shapes: ValidationInput,
  data: ValidationInput,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): InferenceRun {
  const shapesFolded = foldValidationGraph(shapes, 'shapes');
  if (!shapesFolded.ok) {
    return {
      ok: false,
      reading: refusedReading(shapes.fileName, data.fileName, shapesFolded.refusals),
      refusals: shapesFolded.refusals,
    };
  }
  const dataFolded = foldValidationGraph(data, 'data');
  if (!dataFolded.ok) {
    return {
      ok: false,
      reading: refusedReading(shapes.fileName, data.fileName, dataFolded.refusals),
      refusals: dataFolded.refusals,
    };
  }
  const graph = readShapesGraph(shapesFolded.quads);
  const rules = rulesOf(graph);
  const execution = executeRules(dataFolded.quads, graph, {
    trace: true,
    ...(queryPort === undefined ? {} : { queryPort }),
    ...(jsPort === undefined ? {} : { jsPort }),
    shapesQuads: shapesFolded.quads,
  });
  const trace = execution.trace ?? { layers: [], applications: [], derived: [], temporary: [] };
  const reading: Extract<InferenceReading, { readonly ok: true }> = {
    ok: true,
    tenant: portalTenant(tenant),
    shapesFileName: shapes.fileName,
    dataFileName: data.fileName,
    shapesFormat: shapes.formatId,
    dataFormat: data.formatId,
    ruleCount: rules.length,
    ruleSetCount: graph.ruleSets?.length ?? 0,
    rules: rules.map(ruleViewOf),
    ignored: graph.ignored,
    layers: trace.layers,
    inferred: execution.inferred.map(tripleText),
    derived: trace.derived.map(tripleText),
    temporary: trace.temporary.map(tripleText),
    applications: trace.applications.map((entry) => ({
      rule: keyText(entry.rule),
      layer: entry.layer,
      order: entry.order,
      pass: entry.pass,
      once: entry.once,
      ...(entry.focus === null ? {} : { focus: termText(entry.focus) }),
      added: entry.added.map(tripleText),
    })),
    failures: execution.failures,
  };
  return { ok: true, reading };
}

/**
 * Run the inference rules of two decoded inputs and project the derivation for the portal page.
 *
 * Both inputs are decoded chunk lists folded back to graphs with the validation page's mapping; an
 * input that folds to a table or to nothing is refused by name.
 */
export function inferenceOf(
  shapes: ValidationInput,
  data: ValidationInput,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): InferenceReading {
  return inferenceRun(shapes, data, tenant, queryPort, jsPort).reading;
}

function checkUpload(upload: ValidationUpload): void {
  if (upload.fileName.trim() === '') {
    throw new Error('readInference needs a non-blank file name');
  }
  if (!(upload.bytes instanceof Uint8Array)) {
    throw new Error('readInference needs the file bytes as a Uint8Array');
  }
}

/**
 * Decode two inference uploads through the RDF syntax table and run the shapes graph's rules
 * against the data graph. A blank name or a non-`Uint8Array` body is a caller mistake and throws.
 */
export async function readInference(
  shapes: ValidationUpload,
  data: ValidationUpload,
  tenant?: string,
  queryPort?: QueryPort,
  jsPort?: JsPort,
): Promise<InferenceReading> {
  checkUpload(shapes);
  checkUpload(data);
  const resolvedTenant = portalTenant(tenant);
  const pair = await decodeValidationPair(shapes, data, resolvedTenant);
  if (!pair.ok) return refusedReading(shapes.fileName, data.fileName, pair.refusals);
  return inferenceRun(pair.shapes, pair.data, resolvedTenant, queryPort, jsPort).reading;
}
