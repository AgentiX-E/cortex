/**
 * Common Logic readings: the text, module and sentence projections built from the `clif` decoder's
 * chunk labels.
 *
 * ## What the reading keeps
 *
 * `cortex-io`'s Common Logic adapter writes one `block` chunk per `cl-text` header and per
 * `cl-module` header (`clifElement=text|module`, `clifSyntax`, optional `clifName` and
 * `clifImports`) and one `symbol` chunk per accepted sentence (`clifElement=sentence`, `clifIndex`,
 * `clifSyntax`, the canonical formula tree as `clifFormula` JSON, optional `clifVariables` and
 * `clifModule`). `clifOf` parses those labels into a typed, deterministic view and validates every
 * shape: each formula constructor carries exactly its own keys, each term variant carries its own
 * payload, and the ordinal is a positive integer. A chunk without `clifElement` belongs to another
 * format sharing the upload and is counted in `otherChunks`. A malformed label, formula or index,
 * an unknown element or dialect, a duplicate text header and a duplicate module or sentence index
 * throw a named `clifOf` error rather than being dropped silently.
 *
 * ## Refusals
 *
 * A document the reader refuses arrives as `decode-failed` refusals with no chunk. `readClif`
 * keeps both outcomes: an accepted reading carries its headers and sentences plus any remaining
 * refusals, a refused one carries the decoder's refusals alone.
 */

import type { NormalisedChunk } from '@agentix-e/cortex-io';
import { readStructured } from './structured.js';
import type { UploadRefusal } from './upload.js';

/** The Common Logic dialect a document declared. */
export type ClifSyntaxView = 'clif' | 'kif';

/** One term of a formula: variable, name, string, integer literal or function application. */
export type ClifTermView =
  | { readonly t: 'v'; readonly n: string }
  | { readonly t: 'n'; readonly v: string }
  | { readonly t: 's'; readonly v: string }
  | { readonly t: 'l'; readonly v: string }
  | { readonly t: 'a'; readonly f: ClifTermView; readonly a: readonly ClifTermView[] };

/** One quantifier binding: a variable name and its optional class term. */
export type ClifBindingView = {
  readonly n: string;
  readonly c?: ClifTermView;
};

/** The canonical formula tree of one sentence. */
export type ClifFormulaView =
  | { readonly k: 'atom'; readonly p: ClifTermView; readonly a: readonly ClifTermView[] }
  | { readonly k: 'eq'; readonly l: ClifTermView; readonly r: ClifTermView }
  | { readonly k: 'not'; readonly f: ClifFormulaView }
  | { readonly k: 'and'; readonly f: readonly ClifFormulaView[] }
  | { readonly k: 'or'; readonly f: readonly ClifFormulaView[] }
  | { readonly k: 'implies'; readonly a: ClifFormulaView; readonly b: ClifFormulaView }
  | { readonly k: 'iff'; readonly a: ClifFormulaView; readonly b: ClifFormulaView }
  | {
      readonly k: 'forall';
      readonly v: readonly ClifBindingView[];
      readonly f: ClifFormulaView;
    }
  | {
      readonly k: 'exists';
      readonly v: readonly ClifBindingView[];
      readonly f: ClifFormulaView;
    };

/** One accepted sentence with its ordinal, module, variables and formula tree. */
export type ClifSentenceView = {
  readonly ordinal: number;
  readonly element: 'sentence';
  readonly module?: string;
  readonly variables: readonly string[];
  readonly formula: ClifFormulaView;
};

/** One `cl-module` header with its imports. */
export type ClifModuleView = {
  readonly element: 'module';
  readonly name: string;
  readonly imports: readonly string[];
};

/** The projection of one decoded upload: dialect, text name and imports, modules, sentences. */
export type ClifProjection = {
  readonly syntax?: ClifSyntaxView;
  readonly name?: string;
  readonly imports: readonly string[];
  readonly modules: readonly ClifModuleView[];
  readonly sentences: readonly ClifSentenceView[];
  readonly otherChunks: number;
};

/** One Common Logic upload: the decoder's chunk view, or the refusals that stopped it. */
export type ClifReading =
  | ({
      readonly ok: true;
      readonly fileName: string;
      readonly formatId: string;
      readonly refusals: readonly UploadRefusal[];
    } & ClifProjection)
  | {
      readonly ok: false;
      readonly fileName: string;
      readonly refusals: readonly UploadRefusal[];
    };

const SYNTAXES: ReadonlySet<string> = new Set(['clif', 'kif']);
const ORDINAL = /^[1-9]\d*$/;

function fail(message: string): never {
  throw new Error(message);
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`clifOf received a malformed ${field}`);
  }
  return value as Record<string, unknown>;
}

function arrayOf(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) fail(`clifOf received a malformed ${field}`);
  return value;
}

function stringOf(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(`clifOf received a malformed ${field}`);
  return value;
}

function textOf(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`clifOf received a malformed ${field}`);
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
    if (!(key in record)) fail(`clifOf received a malformed ${field}`);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail(`clifOf received a malformed ${field}`);
  }
}

function parseJson(text: string | undefined, field: string): unknown {
  if (text === undefined || text.trim() === '') {
    fail(`clifOf needs every construct to carry a non-blank ${field}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fail(`clifOf received a malformed ${field}`);
  }
}

function termOf(value: unknown): ClifTermView {
  const record = recordOf(value, 'term');
  const kind = record['t'];
  if (typeof kind !== 'string') fail('clifOf received a malformed term');
  if (kind === 'v') {
    exactKeys(record, ['t', 'n'], [], 'term');
    return Object.freeze({ t: 'v', n: textOf(record['n'], 'term') });
  }
  if (kind === 'n' || kind === 'l') {
    exactKeys(record, ['t', 'v'], [], 'term');
    return Object.freeze({ t: kind, v: textOf(record['v'], 'term') });
  }
  if (kind === 's') {
    exactKeys(record, ['t', 'v'], [], 'term');
    return Object.freeze({ t: 's', v: stringOf(record['v'], 'term') });
  }
  if (kind === 'a') {
    exactKeys(record, ['t', 'f', 'a'], [], 'term');
    return Object.freeze({
      t: 'a',
      f: termOf(record['f']),
      a: Object.freeze(arrayOf(record['a'], 'term').map((item) => termOf(item))),
    });
  }
  return fail(`clifOf received an unknown term kind "${kind}"`);
}

function termsOf(value: unknown): readonly ClifTermView[] {
  return Object.freeze(arrayOf(value, 'terms').map((item) => termOf(item)));
}

function bindingOf(value: unknown): ClifBindingView {
  const record = recordOf(value, 'binding');
  exactKeys(record, ['n'], ['c'], 'binding');
  const name = textOf(record['n'], 'binding');
  if (record['c'] === undefined) return Object.freeze({ n: name });
  return Object.freeze({ n: name, c: termOf(record['c']) });
}

function bindingsOf(value: unknown): readonly ClifBindingView[] {
  const items = arrayOf(value, 'bindings');
  if (items.length === 0) fail('clifOf received a quantifier with no bindings');
  return Object.freeze(items.map((item) => bindingOf(item)));
}

function formulaOf(value: unknown): ClifFormulaView {
  const record = recordOf(value, 'formula');
  const kind = record['k'];
  if (typeof kind !== 'string') fail('clifOf received a malformed formula');
  if (kind === 'atom') {
    exactKeys(record, ['k', 'p', 'a'], [], 'formula');
    return Object.freeze({
      k: 'atom',
      p: termOf(record['p']),
      a: termsOf(record['a']),
    });
  }
  if (kind === 'eq') {
    exactKeys(record, ['k', 'l', 'r'], [], 'formula');
    return Object.freeze({ k: 'eq', l: termOf(record['l']), r: termOf(record['r']) });
  }
  if (kind === 'not') {
    exactKeys(record, ['k', 'f'], [], 'formula');
    return Object.freeze({ k: 'not', f: formulaOf(record['f']) });
  }
  if (kind === 'and' || kind === 'or') {
    exactKeys(record, ['k', 'f'], [], 'formula');
    const parts = Object.freeze(arrayOf(record['f'], 'formula').map((item) => formulaOf(item)));
    return kind === 'and'
      ? Object.freeze({ k: 'and', f: parts })
      : Object.freeze({ k: 'or', f: parts });
  }
  if (kind === 'implies' || kind === 'iff') {
    exactKeys(record, ['k', 'a', 'b'], [], 'formula');
    const left = formulaOf(record['a']);
    const right = formulaOf(record['b']);
    return kind === 'implies'
      ? Object.freeze({ k: 'implies', a: left, b: right })
      : Object.freeze({ k: 'iff', a: left, b: right });
  }
  if (kind === 'forall' || kind === 'exists') {
    exactKeys(record, ['k', 'v', 'f'], [], 'formula');
    const bindings = bindingsOf(record['v']);
    const body = formulaOf(record['f']);
    return kind === 'forall'
      ? Object.freeze({ k: 'forall', v: bindings, f: body })
      : Object.freeze({ k: 'exists', v: bindings, f: body });
  }
  return fail(`clifOf received an unknown formula constructor "${kind}"`);
}

function syntaxOf(labels: Readonly<Record<string, string>>): ClifSyntaxView {
  const syntax = labels['clifSyntax'];
  if (syntax === undefined || !SYNTAXES.has(syntax)) {
    fail('clifOf received a construct with an unknown clifSyntax');
  }
  return syntax as ClifSyntaxView;
}

function importsOf(labels: Readonly<Record<string, string>>): readonly string[] {
  const text = labels['clifImports'];
  if (text === undefined) return Object.freeze([]);
  const items = arrayOf(parseJson(text, 'clifImports'), 'clifImports');
  return Object.freeze(items.map((item) => textOf(item, 'clifImports')));
}

function variablesOf(labels: Readonly<Record<string, string>>): readonly string[] {
  const text = labels['clifVariables'];
  if (text === undefined) return Object.freeze([]);
  const names = text.trim().split(/\s+/);
  if (names.length === 1 && names[0] === '') fail('clifOf received a blank clifVariables label');
  return Object.freeze(names.map((name) => textOf(name, 'clifVariables')));
}

function ordinalOf(labels: Readonly<Record<string, string>>): number {
  const index = labels['clifIndex'];
  if (index === undefined || !ORDINAL.test(index)) {
    fail('clifOf received a sentence with an invalid clifIndex');
  }
  return Number(index);
}

function sentenceOf(labels: Readonly<Record<string, string>>): ClifSentenceView {
  const ordinal = ordinalOf(labels);
  const module = optionalTextOf(labels['clifModule'], 'clifModule');
  const formula = formulaOf(parseJson(labels['clifFormula'], 'clifFormula'));
  return Object.freeze({
    ordinal,
    element: 'sentence',
    ...(module === undefined ? {} : { module }),
    variables: variablesOf(labels),
    formula,
  });
}

/**
 * Project one chunk list into a Common Logic reading.
 *
 * Headers and sentences keep chunk order; `otherChunks` counts chunks without a `clifElement`
 * label. Throws on a malformed label or formula shape, an unknown element or dialect, a duplicate
 * text header, a duplicate module name, a duplicate sentence index or constructs that disagree on
 * the dialect.
 */
export function clifOf(chunks: readonly NormalisedChunk[]): ClifProjection {
  let syntax: ClifSyntaxView | undefined;
  let textSeen = false;
  let name: string | undefined;
  let imports: readonly string[] = Object.freeze([]);
  const modules: ClifModuleView[] = [];
  const sentences: ClifSentenceView[] = [];
  const seenModules = new Set<string>();
  const seenSentences = new Set<number>();
  let otherChunks = 0;
  const dialectOf = (labels: Readonly<Record<string, string>>): ClifSyntaxView => {
    const next = syntaxOf(labels);
    if (syntax === undefined) {
      syntax = next;
      return next;
    }
    if (next !== syntax) fail('clifOf received constructs that disagree on clifSyntax');
    return next;
  };
  for (const chunk of chunks) {
    const labels = chunk.labels ?? {};
    const element = labels['clifElement'];
    if (element === undefined) {
      otherChunks += 1;
      continue;
    }
    if (element === 'text') {
      if (textSeen) fail('clifOf received a duplicate text header');
      textSeen = true;
      dialectOf(labels);
      name = optionalTextOf(labels['clifName'], 'clifName');
      imports = importsOf(labels);
    } else if (element === 'module') {
      dialectOf(labels);
      const moduleName = textOf(labels['clifName'], 'clifName');
      if (seenModules.has(moduleName)) {
        fail(`clifOf received duplicate module "${moduleName}"`);
      }
      seenModules.add(moduleName);
      modules.push(
        Object.freeze({
          element: 'module',
          name: moduleName,
          imports: importsOf(labels),
        }),
      );
    } else if (element === 'sentence') {
      dialectOf(labels);
      const sentence = sentenceOf(labels);
      if (seenSentences.has(sentence.ordinal)) {
        fail(`clifOf received duplicate sentence index "${String(sentence.ordinal)}"`);
      }
      seenSentences.add(sentence.ordinal);
      sentences.push(sentence);
    } else {
      fail(`clifOf received unknown clifElement "${element}"`);
    }
  }
  return Object.freeze({
    ...(syntax === undefined ? {} : { syntax }),
    ...(name === undefined ? {} : { name }),
    imports,
    modules: Object.freeze(modules),
    sentences: Object.freeze(sentences),
    otherChunks,
  });
}

/**
 * Read one uploaded file and project its Common Logic headers and sentences. A file that decodes
 * to no Common Logic construct is still an accepted reading with empty lists and `otherChunks`
 * naming what was there.
 */
export async function readClif(
  fileName: string,
  bytes: Uint8Array,
  tenant?: string,
): Promise<ClifReading> {
  const read = await readStructured('readClif', fileName, bytes, 'clif', tenant);
  if (!read.ok) return Object.freeze({ ok: false, fileName, refusals: read.refusals });
  const projection = clifOf(read.chunks);
  return Object.freeze({
    ok: true,
    fileName,
    formatId: read.formatId,
    ...projection,
    refusals: read.refusals,
  });
}
