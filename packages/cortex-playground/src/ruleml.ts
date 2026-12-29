/**
 * RuleML readings: the block and formula projections built from the `ruleml` decoder's chunk
 * labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s RuleML adapter writes one `block` chunk per `act` edge (`rulemlElement=act`,
 * optional `rulemlActIndex`) and per performative wrapper (`rulemlElement=performative`,
 * `rulemlPerformative`, optional `rulemlMapClosure` and `rulemlActIndex`), and one `symbol` chunk
 * per top-level formula (`rulemlElement=formula`, `rulemlIndex`, `rulemlKind`, `rulemlPerformative`,
 * the canonical formula tree as `rulemlFormula` JSON, optional `rulemlVariables`, `rulemlMapClosure`,
 * `rulemlActIndex` and `rulemlName`). `rulemlOf` parses those labels into typed, frozen values and
 * validates every shape: each formula constructor carries exactly its own keys, each term variant
 * carries its own payload, a rest variable wraps a variable, slots carry two terms, and the
 * ordinal is a positive integer. A chunk without a `rulemlElement` label belongs to another
 * format sharing the upload and is counted in `otherChunks`. A malformed label, formula or index,
 * an unknown element, performative or kind, a disagreeing `rulemlKind` and a duplicate ordinal or
 * variable name throw a named `rulemlOf` error rather than being dropped silently.
 *
 * ## Refusals
 *
 * A document the reader refuses arrives as `decode-failed` refusals with no chunk. `readRuleml`
 * keeps both outcomes: an accepted reading carries its blocks and formulas plus any remaining
 * refusals, a refused one carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The performative that introduced a formula. */
export type RulemlPerformativeView = 'assert' | 'retract' | 'query' | 'rulebase';

/** One formula kind carried by a RuleML formula tree. */
export type RulemlFormulaKindView =
  'atom' | 'and' | 'or' | 'implies' | 'equivalent' | 'forall' | 'exists' | 'neg' | 'naf' | 'equal';

/** A variable term with its optional `type` attribute. */
export type RulemlVarView = { readonly t: 'v'; readonly n: string; readonly ty?: string };
/** An individual constant with its optional `iri` attribute. */
export type RulemlIndView = { readonly t: 'i'; readonly v: string; readonly iri?: string };
/** A data literal with its optional datatype. */
export type RulemlDataView = { readonly t: 'd'; readonly v: string; readonly d?: string };
/** A Skolem constant. */
export type RulemlSkolemView = { readonly t: 'k'; readonly v: string };
/** A rest variable wrapping its variable term. */
export type RulemlRestView = {
  readonly t: 'r';
  readonly k: 'repo' | 'resl';
  readonly x: RulemlVarView;
};
/** A functional expression with positional arguments and optional slots. */
export type RulemlExprView = {
  readonly t: 'e';
  readonly f: string;
  readonly a: readonly RulemlTermView[];
  readonly s?: readonly RulemlSlotView[];
};
/** One term of a RuleML formula. */
export type RulemlTermView =
  | RulemlVarView
  | RulemlIndView
  | RulemlDataView
  | RulemlSkolemView
  | RulemlRestView
  | RulemlExprView;
/** One slotted argument: its role term and its value term. */
export type RulemlSlotView = { readonly r: RulemlTermView; readonly v: RulemlTermView };
/** One quantifier binding. */
export type RulemlBindingView = { readonly n: string; readonly ty?: string };
/** The canonical formula tree of one top-level RuleML formula. */
export type RulemlFormulaView =
  | {
      readonly k: 'atom';
      readonly rel: string;
      readonly iri?: string;
      readonly a: readonly RulemlTermView[];
      readonly s?: readonly RulemlSlotView[];
    }
  | { readonly k: 'and' | 'or'; readonly a: readonly RulemlFormulaView[] }
  | { readonly k: 'implies'; readonly if: RulemlFormulaView; readonly then: RulemlFormulaView }
  | { readonly k: 'equivalent'; readonly a: readonly RulemlFormulaView[] }
  | {
      readonly k: 'forall' | 'exists';
      readonly v: readonly RulemlBindingView[];
      readonly f: RulemlFormulaView;
    }
  | { readonly k: 'neg' | 'naf'; readonly f: RulemlFormulaView }
  | { readonly k: 'equal'; readonly l: RulemlTermView; readonly r: RulemlTermView };

/** One `act` block. */
export type RulemlActBlockView = { readonly element: 'act'; readonly index?: string };
/** One performative block. */
export type RulemlPerformativeBlockView = {
  readonly element: 'performative';
  readonly performative: RulemlPerformativeView;
  readonly mapClosure?: string;
  readonly actIndex?: string;
};
/** One block chunk of a RuleML upload. */
export type RulemlBlockView = RulemlActBlockView | RulemlPerformativeBlockView;

/** One top-level formula with its performative context and variables. */
export type RulemlFormulaRecordView = {
  readonly ordinal: number;
  readonly performative: RulemlPerformativeView;
  readonly formula: RulemlFormulaView;
  readonly variables: readonly string[];
  readonly mapClosure?: string;
  readonly actIndex?: string;
  readonly name?: string;
};

/** The projection of one decoded upload: blocks, formulas and foreign chunks. */
export type RulemlProjection = {
  readonly blocks: readonly RulemlBlockView[];
  readonly formulas: readonly RulemlFormulaRecordView[];
  readonly otherChunks: number;
};

/** One RuleML upload: the decoder's chunk view, or the refusals that stopped it. */
export type RulemlReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & RulemlProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const PERFORMATIVES: ReadonlySet<string> = new Set(['assert', 'retract', 'query', 'rulebase']);
const KINDS: ReadonlySet<string> = new Set([
  'atom',
  'and',
  'or',
  'implies',
  'equivalent',
  'forall',
  'exists',
  'neg',
  'naf',
  'equal',
]);
const ORDINAL = /^[1-9]\d*$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`rulemlOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function arrayOf(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(`rulemlOf received a malformed ${field}`);
  return value;
}

function stringOf(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`rulemlOf received a malformed ${field}`);
  return value;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`rulemlOf received a malformed ${field}`);
  }
  return value;
}

function optionalTextOf(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return textOf(value, field);
}

function exactKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  field: string,
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!(key in record)) fail(`rulemlOf received a malformed ${field}`);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail(`rulemlOf received a malformed ${field}`);
  }
}

function parseJson(text: string | undefined, field: string): unknown {
  if (text === undefined || text.trim() === '') {
    fail(`rulemlOf needs every construct to carry a non-blank ${field}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`rulemlOf received a malformed ${field}`);
  }
}

function varTermOf(value: unknown): RulemlVarView {
  const record = recordOf(value, 'term');
  exactKeys(record, ['t', 'n'], ['ty'], 'term');
  const n = textOf(record['n'], 'term');
  const ty = optionalTextOf(record['ty'], 'term');
  return Object.freeze(ty === undefined ? { t: 'v' as const, n } : { t: 'v' as const, n, ty });
}

function termOf(value: unknown): RulemlTermView {
  const record = recordOf(value, 'term');
  const kind = record['t'];
  if (typeof kind !== 'string') fail('rulemlOf received a malformed term');
  if (kind === 'v') return varTermOf(record);
  if (kind === 'i') {
    exactKeys(record, ['t', 'v'], ['iri'], 'term');
    const v = textOf(record['v'], 'term');
    const iri = optionalTextOf(record['iri'], 'term');
    return Object.freeze(iri === undefined ? { t: 'i' as const, v } : { t: 'i' as const, v, iri });
  }
  if (kind === 'd') {
    exactKeys(record, ['t', 'v'], ['d'], 'term');
    const v = stringOf(record['v'], 'term');
    const d = optionalTextOf(record['d'], 'term');
    return Object.freeze(d === undefined ? { t: 'd' as const, v } : { t: 'd' as const, v, d });
  }
  if (kind === 'k') {
    exactKeys(record, ['t', 'v'], [], 'term');
    return Object.freeze({ t: 'k' as const, v: textOf(record['v'], 'term') });
  }
  if (kind === 'r') {
    exactKeys(record, ['t', 'k', 'x'], [], 'term');
    const k = record['k'];
    if (k !== 'repo' && k !== 'resl') fail('rulemlOf received an unknown rest variable kind');
    const inner = recordOf(record['x'], 'term');
    if (inner['t'] !== 'v') fail('rulemlOf received a rest variable without a variable term');
    return Object.freeze({ t: 'r' as const, k, x: varTermOf(inner) });
  }
  if (kind === 'e') {
    exactKeys(record, ['t', 'f', 'a'], ['s'], 'term');
    const f = textOf(record['f'], 'term');
    const args = Object.freeze(arrayOf(record['a'], 'term').map((item) => termOf(item)));
    if (record['s'] === undefined) {
      return Object.freeze({ t: 'e' as const, f, a: args });
    }
    return Object.freeze({ t: 'e' as const, f, a: args, s: slotsOf(record['s']) });
  }
  return fail(`rulemlOf received an unknown term kind "${kind}"`);
}

function termsOf(value: unknown): readonly RulemlTermView[] {
  return Object.freeze(arrayOf(value, 'terms').map((item) => termOf(item)));
}

function slotOf(value: unknown): RulemlSlotView {
  const record = recordOf(value, 'slot');
  exactKeys(record, ['r', 'v'], [], 'slot');
  return Object.freeze({ r: termOf(record['r']), v: termOf(record['v']) });
}

function slotsOf(value: unknown): readonly RulemlSlotView[] {
  const items = arrayOf(value, 'slots');
  if (items.length === 0) fail('rulemlOf received an empty slot list');
  return Object.freeze(items.map((item) => slotOf(item)));
}

function bindingOf(value: unknown): RulemlBindingView {
  const record = recordOf(value, 'binding');
  exactKeys(record, ['n'], ['ty'], 'binding');
  const n = textOf(record['n'], 'binding');
  const ty = optionalTextOf(record['ty'], 'binding');
  return Object.freeze(ty === undefined ? { n } : { n, ty });
}

function bindingsOf(value: unknown): readonly RulemlBindingView[] {
  const items = arrayOf(value, 'bindings');
  if (items.length === 0) fail('rulemlOf received a quantifier with no bindings');
  return Object.freeze(items.map((item) => bindingOf(item)));
}

function formulaOf(value: unknown): RulemlFormulaView {
  const record = recordOf(value, 'formula');
  const kind = record['k'];
  if (typeof kind !== 'string') fail('rulemlOf received a malformed formula');
  if (kind === 'atom') {
    exactKeys(record, ['k', 'rel', 'a'], ['iri', 's'], 'formula');
    const rel = stringOf(record['rel'], 'formula');
    const iri = optionalTextOf(record['iri'], 'formula');
    const args = termsOf(record['a']);
    const base = iri === undefined ? { k: 'atom' as const, rel } : { k: 'atom' as const, rel, iri };
    if (record['s'] === undefined) return Object.freeze({ ...base, a: args });
    return Object.freeze({ ...base, a: args, s: slotsOf(record['s']) });
  }
  if (kind === 'and' || kind === 'or') {
    exactKeys(record, ['k', 'a'], [], 'formula');
    const parts = Object.freeze(arrayOf(record['a'], 'formula').map((item) => formulaOf(item)));
    return kind === 'and'
      ? Object.freeze({ k: 'and' as const, a: parts })
      : Object.freeze({ k: 'or' as const, a: parts });
  }
  if (kind === 'implies') {
    exactKeys(record, ['k', 'if', 'then'], [], 'formula');
    return Object.freeze({
      k: 'implies' as const,
      if: formulaOf(record['if']),
      then: formulaOf(record['then']),
    });
  }
  if (kind === 'equivalent') {
    exactKeys(record, ['k', 'a'], [], 'formula');
    const parts = Object.freeze(arrayOf(record['a'], 'formula').map((item) => formulaOf(item)));
    if (parts.length < 2) fail('rulemlOf received an equivalence with fewer than two formulas');
    return Object.freeze({ k: 'equivalent' as const, a: parts });
  }
  if (kind === 'forall' || kind === 'exists') {
    exactKeys(record, ['k', 'v', 'f'], [], 'formula');
    const bindings = bindingsOf(record['v']);
    const body = formulaOf(record['f']);
    return kind === 'forall'
      ? Object.freeze({ k: 'forall' as const, v: bindings, f: body })
      : Object.freeze({ k: 'exists' as const, v: bindings, f: body });
  }
  if (kind === 'neg' || kind === 'naf') {
    exactKeys(record, ['k', 'f'], [], 'formula');
    const body = formulaOf(record['f']);
    return kind === 'neg'
      ? Object.freeze({ k: 'neg' as const, f: body })
      : Object.freeze({ k: 'naf' as const, f: body });
  }
  if (kind === 'equal') {
    exactKeys(record, ['k', 'l', 'r'], [], 'formula');
    return Object.freeze({
      k: 'equal' as const,
      l: termOf(record['l']),
      r: termOf(record['r']),
    });
  }
  return fail(`rulemlOf received an unknown formula constructor "${kind}"`);
}

function performativeOf(labels: Readonly<Record<string, string>>): RulemlPerformativeView {
  const performative = labels['rulemlPerformative'];
  if (performative === undefined || !PERFORMATIVES.has(performative)) {
    fail('rulemlOf received a construct with an unknown rulemlPerformative');
  }
  return performative as RulemlPerformativeView;
}

function variablesOf(labels: Readonly<Record<string, string>>): readonly string[] {
  const text = labels['rulemlVariables'];
  if (text === undefined) return Object.freeze([]);
  const names = text.trim().split(/\s+/);
  if (names.length === 1 && names[0] === '')
    fail('rulemlOf received a blank rulemlVariables label');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    const value = textOf(name, 'rulemlVariables');
    if (seen.has(value)) fail(`rulemlOf received a duplicate variable name "${value}"`);
    seen.add(value);
    out.push(value);
  }
  return Object.freeze(out);
}

function ordinalOf(labels: Readonly<Record<string, string>>): number {
  const index = labels['rulemlIndex'];
  if (index === undefined || !ORDINAL.test(index)) {
    fail('rulemlOf received a formula with an invalid rulemlIndex');
  }
  return Number(index);
}

function blockOf(labels: Readonly<Record<string, string>>, element: string): RulemlBlockView {
  if (element === 'act') {
    const index = optionalTextOf(labels['rulemlActIndex'], 'rulemlActIndex');
    return Object.freeze(
      index === undefined ? { element: 'act' as const } : { element: 'act' as const, index },
    );
  }
  const performative = performativeOf(labels);
  const mapClosure = optionalTextOf(labels['rulemlMapClosure'], 'rulemlMapClosure');
  const actIndex = optionalTextOf(labels['rulemlActIndex'], 'rulemlActIndex');
  return Object.freeze({
    element: 'performative' as const,
    performative,
    ...(mapClosure === undefined ? {} : { mapClosure }),
    ...(actIndex === undefined ? {} : { actIndex }),
  });
}

function formulaRecordOf(labels: Readonly<Record<string, string>>): RulemlFormulaRecordView {
  const ordinal = ordinalOf(labels);
  const performative = performativeOf(labels);
  const kind = labels['rulemlKind'];
  if (kind === undefined || !KINDS.has(kind)) {
    fail('rulemlOf received a formula with an unknown rulemlKind');
  }
  const formula = formulaOf(parseJson(labels['rulemlFormula'], 'rulemlFormula'));
  if (formula.k !== kind) {
    fail('rulemlOf received a rulemlKind that disagrees with rulemlFormula');
  }
  const mapClosure = optionalTextOf(labels['rulemlMapClosure'], 'rulemlMapClosure');
  const actIndex = optionalTextOf(labels['rulemlActIndex'], 'rulemlActIndex');
  const name = optionalTextOf(labels['rulemlName'], 'rulemlName');
  return Object.freeze({
    ordinal,
    performative,
    formula,
    variables: variablesOf(labels),
    ...(mapClosure === undefined ? {} : { mapClosure }),
    ...(actIndex === undefined ? {} : { actIndex }),
    ...(name === undefined ? {} : { name }),
  });
}

/**
 * Project one chunk list into a RuleML reading.
 *
 * Blocks and formulas keep chunk order; `otherChunks` counts chunks without a `rulemlElement`
 * label. Throws on a malformed label or formula shape, an unknown element, performative or kind,
 * a duplicate formula index or variable name and a `rulemlKind` that disagrees with its formula.
 */
export function rulemlOf(chunks: readonly NormalisedChunk[]): RulemlProjection {
  const blocks: RulemlBlockView[] = [];
  const formulas: RulemlFormulaRecordView[] = [];
  const seenFormulas = new Set<number>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['rulemlElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element === 'act' || element === 'performative') {
      blocks.push(blockOf(labels, element));
    } else if (element === 'formula') {
      const record = formulaRecordOf(labels);
      if (seenFormulas.has(record.ordinal)) {
        fail(`rulemlOf received duplicate formula index "${String(record.ordinal)}"`);
      }
      seenFormulas.add(record.ordinal);
      formulas.push(record);
    } else {
      fail(`rulemlOf received unknown rulemlElement "${element}"`);
    }
  }
  return Object.freeze({
    blocks: Object.freeze(blocks),
    formulas: Object.freeze(formulas),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its RuleML blocks and formulas. A file that decodes to no
 * RuleML construct is still an accepted reading with empty lists and `otherChunks` naming what
 * was there.
 */
export async function readRuleml(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<RulemlReading> {
  const read = await readStructured('readRuleml', fileName, bytes, 'ruleml', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = rulemlOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
