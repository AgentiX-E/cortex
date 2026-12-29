/**
 * SWRL rule readings: the rules with their head and body atoms projected from the `swrl`
 * decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s SWRL adapter writes one `symbol` chunk per accepted rule (`swrlElement=rule`,
 * `swrlIndex` as the rule ordinal, `swrlSyntax`, `swrlVariables`, `swrlName` when the rule states
 * one, and `swrlHead`/`swrlBody` as canonical atom arrays in compact JSON). `swrlOf` parses those
 * labels into a typed, deterministic view and validates every tree shape: a term is a variable
 * `v`, an individual `i` or a literal `d` (with an optional language tag), and an atom is one of
 * `class`, `range`, `object`, `data`, `same`, `different` or `builtin`, with no unknown or missing
 * key. A chunk without `swrlElement` belongs to another format sharing the upload and is counted
 * in `otherChunks`. A malformed label, an unknown element or syntax, a duplicate rule index, mixed
 * syntaxes, an empty head or an atom whose arguments have the wrong term kind throws a named
 * `swrlOf` error rather than being dropped silently.
 *
 * ## Refusals
 *
 * The decoder refuses a syntactically malformed document or an unsafe rule with `decode-failed`
 * refusals and no chunk, a source with no rule with an `empty` refusal, and an acceptable rule
 * alongside refused ones with one chunk per accepted rule plus the refusals. `readSwrl` keeps
 * both outcomes: an accepted reading carries its rules and any remaining refusals, a refused one
 * carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The concrete syntax a SWRL document arrived in. */
export type SwrlSyntax = 'xml' | 'rdf' | 'presentation';

/** A variable of a SWRL rule; its name is written without the leading `?`. */
export type SwrlVarView = { readonly t: 'v'; readonly n: string };

/** An individual named by an IRI. */
export type SwrlIndView = { readonly t: 'i'; readonly v: string };

/** A data literal: its lexical form, datatype IRI and optional language tag. */
export type SwrlLitView = {
  readonly t: 'd';
  readonly v: string;
  readonly d: string;
  readonly l?: string;
};

/** A term of a SWRL atom. */
export type SwrlObjectView = SwrlVarView | SwrlIndView | SwrlLitView;

/** One atom of a SWRL rule. */
export type SwrlAtomView =
  | {
      readonly a: 'class';
      readonly c: string;
      readonly x: SwrlVarView | SwrlIndView;
    }
  | {
      readonly a: 'range';
      readonly c: string;
      readonly x: SwrlVarView | SwrlLitView;
    }
  | {
      readonly a: 'object';
      readonly p: string;
      readonly x: SwrlVarView | SwrlIndView;
      readonly y: SwrlVarView | SwrlIndView;
    }
  | {
      readonly a: 'data';
      readonly p: string;
      readonly x: SwrlVarView | SwrlIndView;
      readonly y: SwrlVarView | SwrlLitView;
    }
  | { readonly a: 'same'; readonly args: readonly (SwrlVarView | SwrlIndView)[] }
  | { readonly a: 'different'; readonly args: readonly (SwrlVarView | SwrlIndView)[] }
  | {
      readonly a: 'builtin';
      readonly b: string;
      readonly args: readonly (SwrlVarView | SwrlLitView)[];
    };

/** One accepted SWRL rule: its index, syntax, variables, name, head and body atoms. */
export type SwrlRuleView = {
  readonly index: string;
  readonly element: 'rule';
  readonly syntax: SwrlSyntax;
  readonly variables: readonly string[];
  readonly name?: string;
  readonly head: readonly SwrlAtomView[];
  readonly body: readonly SwrlAtomView[];
};

/** The projection of one decoded upload: rules in document order and foreign chunks. */
export type SwrlProjection = {
  readonly syntax?: SwrlSyntax;
  readonly rules: readonly SwrlRuleView[];
  readonly otherChunks: number;
};

/** One SWRL upload: the decoder's chunk view, or the refusals that stopped it. */
export type SwrlReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & SwrlProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const SYNTAXES: ReadonlySet<string> = new Set(['xml', 'rdf', 'presentation']);
const RULE_INDEX = /^[1-9]\d*$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`swrlOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function arrayOf(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(`swrlOf received a malformed ${field}`);
  return value;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`swrlOf received a malformed ${field}`);
  }
  return value;
}

function literalTextOf(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`swrlOf received a malformed ${field}`);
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
    if (!(key in record)) fail(`swrlOf received a malformed ${field}`);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail(`swrlOf received a malformed ${field}`);
  }
}

function varOf(record: Record<string, unknown>, field: string): SwrlVarView {
  exactKeys(record, ['t', 'n'], [], field);
  return Object.freeze({ t: 'v', n: textOf(record['n'], field) });
}

function indOf(record: Record<string, unknown>, field: string): SwrlIndView {
  exactKeys(record, ['t', 'v'], [], field);
  return Object.freeze({ t: 'i', v: textOf(record['v'], field) });
}

function litOf(record: Record<string, unknown>, field: string): SwrlLitView {
  exactKeys(record, ['t', 'v', 'd'], ['l'], field);
  const language = optionalTextOf(record['l'], field);
  return Object.freeze({
    t: 'd',
    v: literalTextOf(record['v'], field),
    d: textOf(record['d'], field),
    ...(language === undefined ? {} : { l: language }),
  });
}

function iObjectOf(value: unknown, field: string): SwrlVarView | SwrlIndView {
  const record = recordOf(value, field);
  const kind = record['t'];
  if (kind === 'v') return varOf(record, field);
  if (kind === 'i') return indOf(record, field);
  return fail(`swrlOf received an object that is neither a variable nor an individual in ${field}`);
}

function dObjectOf(value: unknown, field: string): SwrlVarView | SwrlLitView {
  const record = recordOf(value, field);
  const kind = record['t'];
  if (kind === 'v') return varOf(record, field);
  if (kind === 'd') return litOf(record, field);
  return fail(`swrlOf received an object that is neither a variable nor a literal in ${field}`);
}

function atomOf(value: unknown): SwrlAtomView {
  const record = recordOf(value, 'atom');
  const kind = record['a'];
  if (kind === 'class') {
    exactKeys(record, ['a', 'c', 'x'], [], 'class atom');
    return Object.freeze({
      a: 'class',
      c: textOf(record['c'], 'class atom'),
      x: iObjectOf(record['x'], 'class atom'),
    });
  }
  if (kind === 'range') {
    exactKeys(record, ['a', 'c', 'x'], [], 'range atom');
    return Object.freeze({
      a: 'range',
      c: textOf(record['c'], 'range atom'),
      x: dObjectOf(record['x'], 'range atom'),
    });
  }
  if (kind === 'object') {
    exactKeys(record, ['a', 'p', 'x', 'y'], [], 'object atom');
    return Object.freeze({
      a: 'object',
      p: textOf(record['p'], 'object atom'),
      x: iObjectOf(record['x'], 'object atom'),
      y: iObjectOf(record['y'], 'object atom'),
    });
  }
  if (kind === 'data') {
    exactKeys(record, ['a', 'p', 'x', 'y'], [], 'data atom');
    return Object.freeze({
      a: 'data',
      p: textOf(record['p'], 'data atom'),
      x: iObjectOf(record['x'], 'data atom'),
      y: dObjectOf(record['y'], 'data atom'),
    });
  }
  if (kind === 'same' || kind === 'different') {
    exactKeys(record, ['a', 'args'], [], `${kind} atom`);
    const args = arrayOf(record['args'], `${kind} atom`).map((item) =>
      iObjectOf(item, `${kind} atom`),
    );
    if (args.length < 2) {
      fail(`swrlOf received a ${kind} atom with fewer than two arguments`);
    }
    return Object.freeze({ a: kind, args: Object.freeze(args) });
  }
  if (kind === 'builtin') {
    exactKeys(record, ['a', 'b', 'args'], [], 'builtin atom');
    const args = arrayOf(record['args'], 'builtin atom').map((item) =>
      dObjectOf(item, 'builtin atom'),
    );
    if (args.length === 0) fail('swrlOf received a builtin atom without arguments');
    return Object.freeze({
      a: 'builtin',
      b: textOf(record['b'], 'builtin atom'),
      args: Object.freeze(args),
    });
  }
  return fail(`swrlOf received an unknown atom kind "${String(kind)}"`);
}

function atomsOf(value: unknown, field: string): readonly SwrlAtomView[] {
  return Object.freeze(arrayOf(value, field).map((item) => atomOf(item)));
}

function variablesOf(value: unknown): readonly string[] {
  if (value === undefined) return Object.freeze([]);
  if (typeof value !== 'string' || value.trim() === '') {
    fail('swrlOf received a malformed swrlVariables');
  }
  if (/\s{2,}|^\s|\s$/.test(value)) fail('swrlOf received a malformed swrlVariables');
  const names = value.split(' ');
  if (names.some((name) => name === '' || /\s/.test(name))) {
    fail('swrlOf received a malformed swrlVariables');
  }
  if (new Set(names).size !== names.length) {
    fail('swrlOf received duplicate variables in swrlVariables');
  }
  return Object.freeze(names);
}

function parseJson(text: string | undefined, field: string): unknown {
  if (text === undefined || text.trim() === '') {
    fail(`swrlOf needs every rule to carry a non-blank ${field}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`swrlOf received a malformed ${field}`);
  }
}

function syntaxOf(labels: Readonly<Record<string, string>>): SwrlSyntax {
  const syntax = labels['swrlSyntax'];
  if (syntax === undefined || !SYNTAXES.has(syntax)) {
    fail('swrlOf received a SWRL chunk with an unknown swrlSyntax');
  }
  return syntax as SwrlSyntax;
}

function ruleOf(labels: Readonly<Record<string, string>>): SwrlRuleView {
  const index = labels['swrlIndex'];
  if (index === undefined || !RULE_INDEX.test(index)) {
    fail('swrlOf received a rule with an invalid swrlIndex');
  }
  const syntax = syntaxOf(labels);
  const head = atomsOf(parseJson(labels['swrlHead'], 'swrlHead'), 'swrlHead');
  if (head.length === 0) fail('swrlOf received a rule with an empty swrlHead');
  const body = atomsOf(parseJson(labels['swrlBody'], 'swrlBody'), 'swrlBody');
  const name = optionalTextOf(labels['swrlName'], 'swrlName');
  return Object.freeze({
    index,
    element: 'rule',
    syntax,
    variables: variablesOf(labels['swrlVariables']),
    ...(name === undefined ? {} : { name }),
    head,
    body,
  });
}

/**
 * Project one chunk list into a SWRL reading.
 *
 * Rules keep chunk order; `otherChunks` counts chunks that carry no `swrlElement` label. Throws
 * on a malformed label or atom tree, an unknown element or syntax, a duplicate rule index, mixed
 * syntaxes, an empty head, or an atom argument of the wrong term kind.
 */
export function swrlOf(chunks: readonly NormalisedChunk[]): SwrlProjection {
  let syntax: SwrlSyntax | undefined;
  const rules: SwrlRuleView[] = [];
  const seenIndexes = new Set<string>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['swrlElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element !== 'rule') fail(`swrlOf received unknown swrlElement "${element}"`);
    const rule = ruleOf(labels);
    if (syntax === undefined) {
      syntax = rule.syntax;
    } else if (syntax !== rule.syntax) {
      fail('swrlOf received mixed swrlSyntax values');
    }
    if (seenIndexes.has(rule.index)) {
      fail(`swrlOf received duplicate rule index "${rule.index}"`);
    }
    seenIndexes.add(rule.index);
    rules.push(rule);
  }
  return Object.freeze({
    ...(syntax === undefined ? {} : { syntax }),
    rules: Object.freeze(rules),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its SWRL rules. A file that decodes to no rule is still an
 * accepted reading with `rules` empty and `otherChunks` naming what was there.
 */
export async function readSwrl(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<SwrlReading> {
  const read = await readStructured('readSwrl', fileName, bytes, 'swrl', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = swrlOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
