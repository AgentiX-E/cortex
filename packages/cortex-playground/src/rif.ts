/**
 * RIF rule readings: the prefix/base/import directives, rules and facts projected from the `rif`
 * decoder's chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s RIF adapter writes one `symbol` chunk for the directive block (`rifElement=directives`
 * with `rifSyntax`, `rifPrefixes`, `rifBase` and `rifImports` as compact JSON or plain text) and one
 * `symbol` chunk per accepted sentence (`rifElement=rule` or `fact`, `rifIndex`, `rifQuantifier`,
 * `rifVariables`, `rifSyntax`, and `rifHead`/`rifBody` for a rule or `rifFormula` for a fact, each a
 * canonical formula tree as compact JSON). `rifOf` parses those labels into a typed, deterministic
 * view and validates every tree shape: a term is one of `v`, `c`, `l` or `call`, a formula one of
 * `atom`, `ext`, `frame`, `eq`, `member`, `and`, `or`, `implies`, `forall` or `exists`, with no
 * unknown or missing key. A chunk without `rifElement` belongs to another format sharing the
 * upload and is counted in `otherChunks`. A malformed label, an unknown element or quantifier, a
 * duplicate directive or index, mixed syntaxes or a rule/fact carrying the other element's formula
 * labels throws a named `rifOf` error rather than being dropped silently.
 *
 * ## Refusals
 *
 * The decoder refuses a syntactically malformed document with one `decode-failed` refusal and no
 * chunk, a negative syntax input (unsafe rule or free variable) with its sentence refusals, and an
 * import-only document with a directives chunk and no sentence. `readRif` keeps both outcomes: an
 * accepted reading carries its directives, sentences and any remaining refusals, a refused one
 * carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The quantifier written on one sentence. */
export type RifQuantifier = 'none' | 'forall' | 'exists';

/** The concrete syntax a RIF document arrived in. */
export type RifSyntax = 'presentation' | 'xml';

/** A term of the canonical formula tree. */
export type RifTermView =
  | { readonly t: 'v'; readonly n: string }
  | { readonly t: 'c'; readonly v: string; readonly d: string }
  | { readonly t: 'l'; readonly i: readonly RifTermView[] }
  | { readonly t: 'call'; readonly op: RifTermView; readonly a: readonly RifTermView[] };

/** One key/value pair of a frame formula. */
export type RifPairView = readonly [RifTermView, RifTermView];

/** A formula of the canonical tree. */
export type RifFormulaView =
  | {
      readonly k: 'atom';
      readonly op: RifTermView;
      readonly a: readonly RifTermView[];
    }
  | {
      readonly k: 'ext';
      readonly op: RifTermView;
      readonly a: readonly RifTermView[];
    }
  | {
      readonly k: 'frame';
      readonly o: RifTermView;
      readonly s: readonly RifPairView[];
    }
  | { readonly k: 'eq'; readonly l: RifTermView; readonly r: RifTermView }
  | { readonly k: 'member'; readonly o: RifTermView; readonly c: RifTermView }
  | { readonly k: 'and'; readonly p: readonly RifFormulaView[] }
  | { readonly k: 'or'; readonly p: readonly RifFormulaView[] }
  | { readonly k: 'implies'; readonly h: RifFormulaView; readonly b: RifFormulaView }
  | {
      readonly k: 'forall';
      readonly v: readonly string[];
      readonly f: RifFormulaView;
    }
  | {
      readonly k: 'exists';
      readonly v: readonly string[];
      readonly f: RifFormulaView;
    };

/** One prefix directive of a Presentation Syntax document. */
export type RifPrefixView = {
  readonly name: string;
  readonly iri: string;
};

/** One import directive. */
export type RifImportView = {
  readonly location: string;
  readonly profile?: string;
};

/** One accepted rule sentence: a quantified head and body. */
export type RifRuleView = {
  readonly index: string;
  readonly element: 'rule';
  readonly quantifier: RifQuantifier;
  readonly variables: readonly string[];
  readonly head: RifFormulaView;
  readonly body: RifFormulaView;
};

/** One accepted fact sentence: a quantified formula. */
export type RifFactView = {
  readonly index: string;
  readonly element: 'fact';
  readonly quantifier: RifQuantifier;
  readonly variables: readonly string[];
  readonly formula: RifFormulaView;
};

/** One accepted sentence: a rule or a fact. */
export type RifSentenceView = RifRuleView | RifFactView;

/** The projection of one decoded upload: directives, sentences in document order and foreign chunks. */
export type RifProjection = {
  readonly syntax?: RifSyntax;
  readonly prefixes: readonly RifPrefixView[];
  readonly base?: string;
  readonly imports: readonly RifImportView[];
  readonly sentences: readonly RifSentenceView[];
  readonly otherChunks: number;
};

/** One RIF upload: the decoder's chunk view, or the refusals that stopped it. */
export type RifReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & RifProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const QUANTIFIERS: ReadonlySet<string> = new Set(['none', 'forall', 'exists']);
const SYNTAXES: ReadonlySet<string> = new Set(['presentation', 'xml']);
const SENTENCE_INDEX = /^[1-9]\d*$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`rifOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function arrayOf(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(`rifOf received a malformed ${field}`);
  return value;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`rifOf received a malformed ${field}`);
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
    if (!(key in record)) fail(`rifOf received a malformed ${field}`);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail(`rifOf received a malformed ${field}`);
  }
}

function termOf(value: unknown, field: string): RifTermView {
  const record = recordOf(value, field);
  const kind = record['t'];
  if (kind === 'v') {
    exactKeys(record, ['t', 'n'], [], field);
    return Object.freeze({ t: 'v', n: textOf(record['n'], field) });
  }
  if (kind === 'c') {
    exactKeys(record, ['t', 'v', 'd'], [], field);
    return Object.freeze({
      t: 'c',
      v:
        typeof record['v'] === 'string' ? record['v'] : fail(`rifOf received a malformed ${field}`),
      d: textOf(record['d'], field),
    });
  }
  if (kind === 'l') {
    exactKeys(record, ['t', 'i'], [], field);
    return Object.freeze({
      t: 'l',
      i: Object.freeze(arrayOf(record['i'], field).map((item) => termOf(item, field))),
    });
  }
  if (kind === 'call') {
    exactKeys(record, ['t', 'op', 'a'], [], field);
    return Object.freeze({
      t: 'call',
      op: termOf(record['op'], field),
      a: Object.freeze(arrayOf(record['a'], field).map((item) => termOf(item, field))),
    });
  }
  return fail(`rifOf received an unknown term kind "${String(kind)}"`);
}

function variablesOf(value: unknown, field: string): readonly string[] {
  const names = arrayOf(value, field).map((name) => textOf(name, field));
  if (new Set(names).size !== names.length) {
    fail(`rifOf received duplicate quantified variables in ${field}`);
  }
  return Object.freeze(names);
}

function formulaOf(value: unknown, field: string): RifFormulaView {
  const record = recordOf(value, field);
  const kind = record['k'];
  if (kind === 'atom' || kind === 'ext') {
    exactKeys(record, ['k', 'op', 'a'], [], field);
    return Object.freeze({
      k: kind,
      op: termOf(record['op'], field),
      a: Object.freeze(arrayOf(record['a'], field).map((item) => termOf(item, field))),
    });
  }
  if (kind === 'frame') {
    exactKeys(record, ['k', 'o', 's'], [], field);
    const pairs = arrayOf(record['s'], field).map((pair) => {
      const list = arrayOf(pair, field);
      if (list.length !== 2) fail(`rifOf received a malformed ${field}`);
      return Object.freeze([termOf(list[0], field), termOf(list[1], field)] as const);
    });
    return Object.freeze({
      k: 'frame',
      o: termOf(record['o'], field),
      s: Object.freeze(pairs),
    });
  }
  if (kind === 'eq') {
    exactKeys(record, ['k', 'l', 'r'], [], field);
    return Object.freeze({
      k: 'eq',
      l: termOf(record['l'], field),
      r: termOf(record['r'], field),
    });
  }
  if (kind === 'member') {
    exactKeys(record, ['k', 'o', 'c'], [], field);
    return Object.freeze({
      k: 'member',
      o: termOf(record['o'], field),
      c: termOf(record['c'], field),
    });
  }
  if (kind === 'and' || kind === 'or') {
    exactKeys(record, ['k', 'p'], [], field);
    return Object.freeze({
      k: kind,
      p: Object.freeze(arrayOf(record['p'], field).map((item) => formulaOf(item, field))),
    });
  }
  if (kind === 'implies') {
    exactKeys(record, ['k', 'h', 'b'], [], field);
    return Object.freeze({
      k: 'implies',
      h: formulaOf(record['h'], field),
      b: formulaOf(record['b'], field),
    });
  }
  if (kind === 'forall' || kind === 'exists') {
    exactKeys(record, ['k', 'v', 'f'], [], field);
    return Object.freeze({
      k: kind,
      v: variablesOf(record['v'], field),
      f: formulaOf(record['f'], field),
    });
  }
  return fail(`rifOf received an unknown formula kind "${String(kind)}"`);
}

function parseJson(text: string | undefined, owner: string, field: string): unknown {
  if (text === undefined || text.trim() === '') {
    fail(`rifOf needs every ${owner} to carry a non-blank ${field}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`rifOf received a malformed ${field}`);
  }
}

function syntaxOf(labels: Readonly<Record<string, string>>): RifSyntax {
  const syntax = labels['rifSyntax'];
  if (syntax === undefined || !SYNTAXES.has(syntax)) {
    fail('rifOf received a RIF chunk with an unknown rifSyntax');
  }
  return syntax as RifSyntax;
}

function prefixesOf(labels: Readonly<Record<string, string>>): readonly RifPrefixView[] {
  const raw = labels['rifPrefixes'];
  if (raw === undefined) return Object.freeze([]);
  const list = arrayOf(parseJson(raw, 'directives', 'rifPrefixes'), 'rifPrefixes');
  return Object.freeze(
    list.map((entry) => {
      const record = recordOf(entry, 'rifPrefixes');
      exactKeys(record, ['name', 'iri'], [], 'rifPrefixes');
      return Object.freeze({
        name: textOf(record['name'], 'rifPrefixes'),
        iri: textOf(record['iri'], 'rifPrefixes'),
      });
    }),
  );
}

function importsOf(labels: Readonly<Record<string, string>>): readonly RifImportView[] {
  const raw = labels['rifImports'];
  if (raw === undefined) return Object.freeze([]);
  const list = arrayOf(parseJson(raw, 'directives', 'rifImports'), 'rifImports');
  return Object.freeze(
    list.map((entry) => {
      const record = recordOf(entry, 'rifImports');
      exactKeys(record, ['location'], ['profile'], 'rifImports');
      const profile = optionalTextOf(record['profile'], 'rifImports');
      return Object.freeze({
        location: textOf(record['location'], 'rifImports'),
        ...(profile === undefined ? {} : { profile }),
      });
    }),
  );
}

function baseOf(labels: Readonly<Record<string, string>>): string | undefined {
  const base = labels['rifBase'];
  if (base === undefined) return undefined;
  if (base.trim() === '') fail('rifOf received a malformed rifBase');
  return base;
}

function sentenceOf(
  labels: Readonly<Record<string, string>>,
  element: 'rule' | 'fact',
): RifSentenceView {
  const index = labels['rifIndex'];
  if (index === undefined || !SENTENCE_INDEX.test(index)) {
    fail('rifOf received a sentence with an invalid rifIndex');
  }
  const quantifier = labels['rifQuantifier'];
  if (quantifier === undefined || !QUANTIFIERS.has(quantifier)) {
    fail(`rifOf received an unknown rifQuantifier "${String(quantifier)}"`);
  }
  const variablesText = labels['rifVariables'];
  if (variablesText !== undefined && /\s{2,}|^\s|\s$/.test(variablesText)) {
    fail('rifOf received a malformed rifVariables');
  }
  const variables =
    variablesText === undefined ? [] : variablesText.split(' ').filter((name) => name !== '');
  if (variables.some((name) => name.trim() === '' || /\s/.test(name))) {
    fail('rifOf received a malformed rifVariables');
  }
  if (new Set(variables).size !== variables.length) {
    fail('rifOf received duplicate variables in rifVariables');
  }
  if (element === 'rule') {
    if ('rifFormula' in labels) fail('rifOf received a rule chunk carrying a rifFormula label');
    const head = formulaOf(parseJson(labels['rifHead'], 'rule', 'rifHead'), 'rifHead');
    const body = formulaOf(parseJson(labels['rifBody'], 'rule', 'rifBody'), 'rifBody');
    return Object.freeze({
      index,
      element: 'rule',
      quantifier: quantifier as RifQuantifier,
      variables: Object.freeze(variables),
      head,
      body,
    });
  }
  if ('rifHead' in labels || 'rifBody' in labels) {
    fail('rifOf received a fact chunk carrying a rule formula label');
  }
  const formula = formulaOf(parseJson(labels['rifFormula'], 'fact', 'rifFormula'), 'rifFormula');
  return Object.freeze({
    index,
    element: 'fact',
    quantifier: quantifier as RifQuantifier,
    variables: Object.freeze(variables),
    formula,
  });
}

/**
 * Project one chunk list into a RIF reading.
 *
 * Sentences keep chunk order; `otherChunks` counts chunks that carry no `rifElement` label.
 * Throws on a malformed label or formula tree, an unknown element, quantifier or syntax, a
 * duplicate directive chunk or sentence index, mixed syntaxes, or a rule/fact carrying the other
 * element's formula labels.
 */
export function rifOf(chunks: readonly NormalisedChunk[]): RifProjection {
  let syntax: RifSyntax | undefined;
  let directives = false;
  let prefixes: readonly RifPrefixView[] = Object.freeze([]);
  let base: string | undefined;
  let imports: readonly RifImportView[] = Object.freeze([]);
  const sentences: RifSentenceView[] = [];
  const seenIndexes = new Set<string>();
  let otherChunks = 0;
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['rifElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element !== 'directives' && element !== 'rule' && element !== 'fact') {
      fail(`rifOf received unknown rifElement "${element}"`);
    }
    const chunkSyntax = syntaxOf(labels);
    if (syntax === undefined) {
      syntax = chunkSyntax;
    } else if (syntax !== chunkSyntax) {
      fail('rifOf received mixed rifSyntax values');
    }
    if (element === 'directives') {
      if (directives) fail('rifOf received a duplicate directives chunk');
      directives = true;
      prefixes = prefixesOf(labels);
      base = baseOf(labels);
      imports = importsOf(labels);
      continue;
    }
    const sentence = sentenceOf(labels, element);
    if (seenIndexes.has(sentence.index)) {
      fail(`rifOf received duplicate sentence index "${sentence.index}"`);
    }
    seenIndexes.add(sentence.index);
    sentences.push(sentence);
  }
  return Object.freeze({
    ...(syntax === undefined ? {} : { syntax }),
    prefixes,
    ...(base === undefined ? {} : { base }),
    imports,
    sentences: Object.freeze(sentences),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its RIF directives and sentences. A file that decodes to no
 * sentence is still an accepted reading with `sentences` empty and `otherChunks` naming what was
 * there.
 */
export async function readRif(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<RifReading> {
  const read = await readStructured('readRif', fileName, bytes, 'rif', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = rifOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
