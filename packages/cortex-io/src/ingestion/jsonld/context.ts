/**
 * JSON-LD 1.1 context processing and IRI expansion.
 *
 * A context is a JSON object that turns short terms into IRIs and selects how values are coerced:
 * `@base` / `@vocab` for resolution, term definitions for `@id`, `@type`, `@container`,
 * `@language`, `@direction`, `@index`, `@prefix`, `@nest`, `@protected` and scoped `@context`.
 * Processing is a pure function of the active context and the local context object.
 *
 * Remote contexts are resolved through the host-injected `documents` map on the decode context: the
 * reader never performs I/O, so a context URL is looked up by its resolved IRI and refused with
 * `loading remote context failed` when the host did not supply the document. Relative URLs inside a
 * fetched context resolve against that context's own URL, matching the specification.
 */

import { parseJsonDocument, type JsonNode } from '../text/json.js';
import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';
import {
  fail,
  deepEqualJson,
  hasOwn,
  isJsonArray,
  isJsonObject,
  type JsonObject,
  type JsonValue,
  type JsonLdMode,
} from './types.js';

const MAX_CONTEXT_URLS = 10;
const REGEX_KEYWORD = /^@[a-zA-Z]+$/;
const TERM_AS_IRI = /(?::[^:])|\//;
const ABSOLUTE_IRI = /^(?:[A-Za-z][A-Za-z0-9+.-]*|_):\S*$/;

const KEYWORDS: ReadonlySet<string> = new Set([
  '@base',
  '@container',
  '@context',
  '@default',
  '@direction',
  '@embed',
  '@explicit',
  '@graph',
  '@id',
  '@included',
  '@index',
  '@json',
  '@language',
  '@list',
  '@nest',
  '@none',
  '@omitDefault',
  '@prefix',
  '@preserve',
  '@protected',
  '@requireAll',
  '@reverse',
  '@set',
  '@type',
  '@value',
  '@version',
  '@vocab',
]);

/** True when `value` is one of the JSON-LD keywords (including the framing vocabulary). */
export function isKeyword(value: unknown): boolean {
  return typeof value === 'string' && KEYWORDS.has(value);
}

/**
 * The specification's absolute-IRI test: a scheme followed by a colon and no whitespace. A blank
 * node identifier (`_:label`) counts as absolute here because term mappings may point at one.
 */
export function isAbsoluteJsonLdIri(value: string): boolean {
  return ABSOLUTE_IRI.test(value);
}

/** Resolve `reference` against `base` when `base` is absolute; otherwise leave the reference as given. */
export function resolveAgainstBase(base: string | undefined, reference: string): string {
  if (isAbsoluteJsonLdIri(reference)) return reference;
  if (base === undefined || !isAbsoluteIri(base)) return reference;
  return resolveIriReference(base, reference);
}

/** One processed term definition: the resolved IRI and every coercion the term selects. */
export type TermDefinition = {
  /** `undefined` while the definition is being created; `null` for an explicit null mapping. */
  readonly id: string | null | undefined;
  readonly reverse: boolean;
  readonly type: string | undefined;
  readonly container: readonly string[];
  readonly language: string | null | undefined;
  readonly direction: string | null | undefined;
  readonly index: string | undefined;
  readonly context: JsonValue | undefined;
  readonly nest: string | undefined;
  readonly prefix: boolean;
  readonly protected: boolean;
  readonly termHasColon: boolean;
};

type MutableTerm = { -readonly [K in keyof TermDefinition]: TermDefinition[K] };

/** The active context after processing every context on the path from the root to the current node. */
export type ActiveContext = {
  processingMode: JsonLdMode;
  base: string | null | undefined;
  vocab: string | undefined;
  language: string | undefined;
  direction: string | undefined;
  mappings: Map<string, TermDefinition>;
  protectedTerms: Set<string>;
  previous: ActiveContext | undefined;
};

/** The dependency set one decode runs with: document base, mode, and injected context documents. */
export type Runtime = {
  readonly documentBase: string | undefined;
  readonly initialMode: JsonLdMode;
  readonly documents: Readonly<Record<string, string>>;
  readonly parsedDocuments: Map<string, JsonValue>;
  readonly resolvedContexts: Map<string, (JsonObject | null)[]>;
};

/** Options for one `processContext` call. */
export type ProcessOptions = {
  readonly propagate?: boolean;
  readonly overrideProtected?: boolean;
  readonly cycles?: Set<string>;
};

/** Options for expanding one string to an IRI: against `@vocab`, the base, both or neither. */
export type ExpandOptions = {
  readonly vocab?: boolean;
  readonly base?: boolean;
};

/** Whether the context operates in JSON-LD 1.1 mode. */
function mode11(context: ActiveContext): boolean {
  return context.processingMode !== 'json-ld-1.0';
}

function cloneContext(context: ActiveContext): ActiveContext {
  return {
    processingMode: context.processingMode,
    base: context.base,
    vocab: context.vocab,
    language: context.language,
    direction: context.direction,
    mappings: new Map(context.mappings),
    protectedTerms: new Set(context.protectedTerms),
    previous: context.previous,
  };
}

/** The initial context: no mappings, no default vocabulary, and the document base when one exists. */
export function initialContext(runtime: Runtime): ActiveContext {
  return {
    processingMode: runtime.initialMode,
    base: undefined,
    vocab: undefined,
    language: undefined,
    direction: undefined,
    mappings: new Map(),
    protectedTerms: new Set(),
    previous: undefined,
  };
}

export function getContainer(context: ActiveContext, term: string | null): readonly string[] {
  if (term === null) return [];
  return context.mappings.get(term)?.container ?? [];
}

export function getTypeMapping(context: ActiveContext, term: string | null): string | null {
  if (term === null) return null;
  return context.mappings.get(term)?.type ?? null;
}

export function getLanguage(context: ActiveContext, term: string | null): string | null {
  const entry = term === null ? undefined : context.mappings.get(term);
  if (entry !== undefined && entry.language !== undefined) return entry.language;
  return context.language ?? null;
}

export function getDirection(context: ActiveContext, term: string | null): string | null {
  const entry = term === null ? undefined : context.mappings.get(term);
  if (entry !== undefined && entry.direction !== undefined) return entry.direction;
  return context.direction ?? null;
}

export function getScopedContext(
  context: ActiveContext,
  term: string | null,
): JsonValue | undefined {
  if (term === null) return undefined;
  return context.mappings.get(term)?.context;
}

export function getIndexName(context: ActiveContext, term: string | null): string | null {
  if (term === null) return null;
  return context.mappings.get(term)?.index ?? null;
}

/** Structural comparison of two term definitions, ignoring `@container` order. */
function sameMapping(left: TermDefinition, right: TermDefinition): boolean {
  const fields = (term: TermDefinition): unknown[] => [
    term.id,
    term.reverse,
    term.type,
    term.prefix,
    term.protected,
    term.termHasColon,
    term.language,
    term.direction,
    term.index,
    term.nest,
    [...term.container].sort(),
    term.context,
  ];
  const leftFields = fields(left);
  return leftFields.every((field, index) => sameField(field, fields(right)[index]));
}

function sameField(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return deepEqualJson(left as JsonValue, right as JsonValue);
}

function nodeValue(node: JsonNode): JsonValue {
  switch (node.kind) {
    case 'object': {
      const out: JsonObject = {};
      for (const member of node.members) out[member.key] = nodeValue(member.value);
      return out;
    }
    case 'array':
      return node.items.map(nodeValue);
    case 'null':
      return null;
    case 'string':
    case 'number':
    case 'boolean':
      return node.value;
  }
}

/** Load an injected remote context document by its resolved IRI, or refuse by name. */
function loadDocument(runtime: Runtime, url: string): JsonValue {
  const text = runtime.documents[url];
  if (typeof text !== 'string') {
    fail('loading remote context failed', `no document was supplied for remote context <${url}>`);
  }
  let parsed = runtime.parsedDocuments.get(url);
  if (parsed === undefined) {
    try {
      parsed = nodeValue(parseJsonDocument(text));
    } catch (error) {
      fail(
        'loading remote context failed',
        `remote context <${url}> is not valid JSON: ${(error as Error).message}`,
      );
    }
    runtime.parsedDocuments.set(url, parsed);
  }
  return parsed;
}

/** Resolve relative context URLs inside a fetched context against that context document's URL. */
function resolveContextValue(value: JsonValue, base: string): JsonValue {
  if (typeof value === 'string') return resolveAgainstBase(base, value);
  if (isJsonArray(value)) {
    return value.map((element) => {
      if (typeof element === 'string') return resolveAgainstBase(base, element);
      if (isJsonObject(element)) return resolveTermContexts(element, base);
      return element;
    });
  }
  if (isJsonObject(value)) return resolveTermContexts(value, base);
  return value;
}

function resolveTermContexts(context: JsonObject, base: string): JsonObject {
  for (const term of Object.keys(context)) {
    const definition = context[term];
    if (isJsonObject(definition) && hasOwn(definition, '@context')) {
      definition['@context'] = resolveContextValue(definition['@context'] ?? null, base);
    }
  }
  return context;
}

type ResolveState = {
  readonly runtime: Runtime;
  readonly context: ActiveContext;
  readonly cycles: Set<string>;
};

type ResolvedEntry = JsonObject | null;

function resolveRemote(state: ResolveState, rawUrl: string): ResolvedEntry[] {
  const { runtime, context, cycles } = state;
  const url = resolveAgainstBase(runtime.documentBase, rawUrl);
  const cached = runtime.resolvedContexts.get(url);
  if (cached !== undefined) return cached;
  if (cycles.size > MAX_CONTEXT_URLS) {
    fail(
      mode11(context) ? 'context overflow' : 'loading remote context failed',
      `more than ${MAX_CONTEXT_URLS} remote contexts were loaded for one context`,
    );
  }
  if (cycles.has(url)) {
    fail(
      mode11(context) ? 'context overflow' : 'recursive context inclusion',
      `context <${url}> includes itself`,
    );
  }
  cycles.add(url);
  const document = loadDocument(runtime, url);
  if (!isJsonObject(document)) {
    fail('invalid remote context', `remote context <${url}> is not a JSON object`);
  }
  if (!hasOwn(document, '@context')) {
    fail('invalid remote context', `remote context <${url}> has no @context entry`);
  }
  const raw = document['@context'] ?? null;
  const resolved = resolveList(state, [resolveContextValue(raw, url)]);
  runtime.resolvedContexts.set(url, resolved);
  return resolved;
}

/** Resolve every entry of a context list into concrete context objects, `null`s or refusals. */
function resolveList(state: ResolveState, entries: readonly JsonValue[]): ResolvedEntry[] {
  const resolved: ResolvedEntry[] = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      resolved.push(...resolveRemote(state, entry));
    } else if (entry === null) {
      resolved.push(null);
    } else if (isJsonObject(entry)) {
      resolved.push(entry);
    } else if (isJsonArray(entry)) {
      resolved.push(...resolveList(state, entry));
    } else {
      fail('invalid local context', '@context entries must be strings, objects or null');
    }
  }
  return resolved;
}

function createTermDefinition(
  runtime: Runtime,
  context: ActiveContext,
  localCtx: JsonObject,
  term: string,
  defined: Map<string, boolean>,
  overrideProtected: boolean,
  allProtected: boolean,
): void {
  const already = defined.get(term);
  if (already === true) return;
  if (already === false) fail('cyclic IRI mapping', `term "${term}" is defined in terms of itself`);
  defined.set(term, false);

  let value: JsonValue | undefined = hasOwn(localCtx, term) ? localCtx[term] : undefined;

  if (
    term === '@type' &&
    isJsonObject(value) &&
    (value['@container'] === undefined || value['@container'] === '@set') &&
    mode11(context)
  ) {
    const keys = Object.keys(value);
    if (
      keys.length === 0 ||
      keys.some((key) => !['@container', '@id', '@protected'].includes(key))
    ) {
      fail('keyword redefinition', 'the @type keyword may only carry @container: @set');
    }
  } else if (isKeyword(term)) {
    fail('keyword redefinition', `keyword ${term} cannot be redefined`);
  } else if (REGEX_KEYWORD.test(term)) {
    return;
  } else if (term === '') {
    fail('invalid term definition', 'a term cannot be the empty string');
  }

  const previous = context.mappings.get(term);
  context.mappings.delete(term);

  let simpleTerm = false;
  if (typeof value === 'string' || value === null) {
    simpleTerm = true;
    value = { '@id': value };
  }
  if (!isJsonObject(value)) {
    fail('invalid term definition', `the definition of "${term}" must be a string or an object`);
  }
  const definition = value;
  const colon = term.indexOf(':');
  const mapping: MutableTerm = {
    id: undefined,
    reverse: false,
    type: undefined,
    container: [],
    language: undefined,
    direction: undefined,
    index: undefined,
    context: undefined,
    nest: undefined,
    prefix: false,
    protected: false,
    termHasColon: colon > 0,
  };
  context.mappings.set(term, mapping);

  const validKeys = mode11(context)
    ? [
        '@container',
        '@id',
        '@language',
        '@reverse',
        '@type',
        '@context',
        '@direction',
        '@index',
        '@nest',
        '@prefix',
        '@protected',
      ]
    : ['@container', '@id', '@language', '@reverse', '@type'];
  for (const key of Object.keys(definition)) {
    if (!validKeys.includes(key)) {
      fail('invalid term definition', `the definition of "${term}" carries unknown member ${key}`);
    }
  }

  const restorePrevious = (): void => {
    if (previous === undefined) context.mappings.delete(term);
    else context.mappings.set(term, previous);
  };

  if (hasOwn(definition, '@reverse')) {
    if (hasOwn(definition, '@id')) {
      fail('invalid reverse property', `the @reverse definition of "${term}" must not carry @id`);
    }
    if (hasOwn(definition, '@nest')) {
      fail('invalid reverse property', `the @reverse definition of "${term}" must not carry @nest`);
    }
    const reverse = definition['@reverse'];
    if (typeof reverse !== 'string') {
      fail('invalid IRI mapping', `the @reverse value of "${term}" must be a string`);
    }
    if (REGEX_KEYWORD.test(reverse)) {
      restorePrevious();
      return;
    }
    const id = expandIri(runtime, context, reverse, { vocab: true }, localCtx, defined);
    if (id === null || !isAbsoluteJsonLdIri(id)) {
      fail(
        'invalid IRI mapping',
        `the @reverse value "${reverse}" of "${term}" is not an absolute IRI`,
      );
    }
    mapping.id = id;
    mapping.reverse = true;
  } else if (hasOwn(definition, '@id')) {
    const rawId = definition['@id'];
    if (rawId !== null && typeof rawId !== 'string') {
      fail('invalid IRI mapping', `the @id value of "${term}" must be a string or null`);
    }
    if (rawId === null) {
      mapping.id = null;
    } else if (!isKeyword(rawId) && REGEX_KEYWORD.test(rawId)) {
      restorePrevious();
      return;
    } else if (rawId !== term) {
      const expanded = expandIri(runtime, context, rawId, { vocab: true }, localCtx, defined);
      if (expanded === null || (!isAbsoluteJsonLdIri(expanded) && !isKeyword(expanded))) {
        fail('invalid IRI mapping', `the @id value "${rawId}" of "${term}" is not an absolute IRI`);
      }
      if (mode11(context) && TERM_AS_IRI.test(term)) {
        const termDefined = new Map(defined);
        termDefined.set(term, true);
        const termIri = expandIri(runtime, context, term, { vocab: true }, localCtx, termDefined);
        if (termIri !== expanded) {
          fail('invalid IRI mapping', `the term "${term}" must expand to "${rawId}"`);
        }
      }
      mapping.id = expanded;
      mapping.prefix =
        simpleTerm &&
        !mapping.termHasColon &&
        (expanded.startsWith('_:') || /[:/?#[\]@]$/.test(expanded));
    }
  }

  const mapsItself = hasOwn(definition, '@id') && definition['@id'] === term;
  if (!hasOwn(definition, '@reverse') && (!hasOwn(definition, '@id') || mapsItself)) {
    if (mapping.termHasColon) {
      const prefix = term.slice(0, colon);
      if (hasOwn(localCtx, prefix)) {
        createTermDefinition(runtime, context, localCtx, prefix, defined, false, allProtected);
      }
      const prefixMapping = context.mappings.get(prefix);
      const suffix = term.slice(colon + 1);
      mapping.id =
        prefixMapping === undefined
          ? term
          : `${typeof prefixMapping.id === 'string' ? prefixMapping.id : ''}${suffix}`;
    } else if (term === '@type') {
      mapping.id = term;
    } else if (context.vocab === undefined) {
      fail('invalid IRI mapping', `the term "${term}" has no @id and there is no @vocab`);
    } else {
      mapping.id = context.vocab + term;
    }
  }

  if (definition['@protected'] === true || (allProtected && definition['@protected'] !== false)) {
    context.protectedTerms.add(term);
    mapping.protected = true;
  }
  defined.set(term, true);

  if (hasOwn(definition, '@type')) {
    let type = definition['@type'];
    if (typeof type !== 'string') {
      fail('invalid type mapping', `the @type value of "${term}" must be a string`);
    }
    if (type === '@json' || type === '@none') {
      if (!mode11(context)) {
        fail('invalid type mapping', `${type} is not available in JSON-LD 1.0 mode`);
      }
    } else if (type !== '@id' && type !== '@vocab') {
      const expanded = expandIri(runtime, context, type, { vocab: true }, localCtx, defined);
      if (expanded === null || !isAbsoluteJsonLdIri(expanded) || expanded.startsWith('_:')) {
        fail(
          'invalid type mapping',
          `the @type value "${type}" of "${term}" is not an absolute IRI`,
        );
      }
      type = expanded;
    }
    mapping.type = type;
  }

  if (hasOwn(definition, '@container')) {
    const raw = definition['@container'];
    const container: JsonValue[] | undefined =
      typeof raw === 'string' ? [raw] : isJsonArray(raw) ? raw : undefined;
    const hasSet = container !== undefined && container.includes('@set');
    let valid = container !== undefined && container.every((item) => typeof item === 'string');
    const validContainers = ['@list', '@set', '@index', '@language'];
    if (mode11(context)) {
      validContainers.push('@graph', '@id', '@type');
      if (valid) {
        const list = container as string[];
        if (list.includes('@list')) {
          if (list.length !== 1) {
            fail(
              'invalid container mapping',
              `@container @list on "${term}" cannot combine with others`,
            );
          }
        } else if (list.includes('@graph')) {
          if (list.some((key) => !['@graph', '@id', '@index', '@set'].includes(key))) {
            fail(
              'invalid container mapping',
              `@container @graph on "${term}" allows only @id, @index and @set`,
            );
          }
        } else {
          valid = list.length <= (hasSet ? 2 : 1);
        }
      }
    } else {
      valid = valid && !isJsonArray(raw) && (container as JsonValue[]).length <= 1;
    }
    valid =
      valid &&
      (container as string[]).every(
        (item) => typeof item === 'string' && validContainers.includes(item),
      );
    if (valid && hasSet && (container as string[]).includes('@list')) valid = false;
    if (!valid) {
      fail(
        'invalid container mapping',
        `the @container value of "${term}" is not a valid combination`,
      );
    }
    const list = container as string[];
    if (mode11(context) && list.includes('@type')) {
      mapping.type = mapping.type ?? '@id';
      if (mapping.type !== '@id' && mapping.type !== '@vocab') {
        fail('invalid type mapping', `@container @type on "${term}" requires @type @id or @vocab`);
      }
    }
    if (mapping.reverse && !list.every((item) => item === '@index' || item === '@set')) {
      fail(
        'invalid reverse property',
        `a reverse term "${term}" may only use @container @index or @set`,
      );
    }
    mapping.container = list;
  }

  if (hasOwn(definition, '@index')) {
    const index = definition['@index'];
    if (!mapping.container.includes('@index')) {
      fail('invalid term definition', `@index on "${term}" requires @container to include @index`);
    }
    if (typeof index !== 'string' || index.startsWith('@')) {
      fail(
        'invalid term definition',
        `the @index value of "${term}" must be a term, not a keyword`,
      );
    }
    mapping.index = index;
  }

  if (hasOwn(definition, '@context')) {
    mapping.context = definition['@context'];
  }

  if (hasOwn(definition, '@language') && !hasOwn(definition, '@type')) {
    const language = definition['@language'];
    if (language !== null && typeof language !== 'string') {
      fail('invalid language mapping', `the @language value of "${term}" must be a string or null`);
    }
    mapping.language = language === null ? null : language.toLowerCase();
  }

  if (hasOwn(definition, '@prefix')) {
    if (TERM_AS_IRI.test(term)) {
      fail('invalid term definition', `@prefix on "${term}" must name a simple term`);
    }
    if (isKeyword(mapping.id)) {
      fail('invalid term definition', `the @prefix term "${term}" cannot map to a keyword`);
    }
    if (typeof definition['@prefix'] !== 'boolean') {
      fail('invalid @prefix value', `the @prefix value of "${term}" must be a boolean`);
    }
    mapping.prefix = definition['@prefix'];
  }

  if (hasOwn(definition, '@direction')) {
    const direction = definition['@direction'];
    if (direction !== null && direction !== 'ltr' && direction !== 'rtl') {
      fail('invalid base direction', `the @direction value of "${term}" must be ltr, rtl or null`);
    }
    mapping.direction = direction;
  }

  if (hasOwn(definition, '@nest')) {
    const nest = definition['@nest'];
    if (typeof nest !== 'string' || (nest !== '@nest' && nest.startsWith('@'))) {
      fail('invalid @nest value', `the @nest value of "${term}" must be a term or @nest`);
    }
    mapping.nest = nest;
  }

  if (mapping.id === '@context' || mapping.id === '@preserve') {
    fail('invalid keyword alias', `"${term}" cannot alias ${mapping.id}`);
  }

  if (previous !== undefined && previous.protected && !overrideProtected) {
    context.protectedTerms.add(term);
    mapping.protected = true;
    if (!sameMapping(previous, mapping)) {
      fail('protected term redefinition', `the protected term "${term}" cannot be redefined`);
    }
  }
}

/**
 * Expand a term, compact IRI, keyword or relative reference to an IRI.
 *
 * Returns `null` when the value is explicitly ignored: either mapped to `null` by a term
 * definition or a reserved `@`-form that is not a keyword.
 */
export function expandIri(
  runtime: Runtime,
  context: ActiveContext,
  value: string,
  relativeTo: ExpandOptions,
  localCtx?: JsonObject,
  defined?: Map<string, boolean>,
): string | null {
  if (isKeyword(value)) return value;
  if (REGEX_KEYWORD.test(value)) return null;
  if (
    localCtx !== undefined &&
    defined !== undefined &&
    hasOwn(localCtx, value) &&
    defined.get(value) !== true
  ) {
    createTermDefinition(runtime, context, localCtx, value, defined, false, false);
  }
  if (relativeTo.vocab === true) {
    const mapping = context.mappings.get(value);
    if (mapping !== undefined && mapping.id !== undefined) return mapping.id;
  }
  const colon = value.indexOf(':');
  if (colon > 0) {
    const prefix = value.slice(0, colon);
    const suffix = value.slice(colon + 1);
    if (prefix === '_' || suffix.startsWith('//')) return value;
    if (localCtx !== undefined && defined !== undefined && hasOwn(localCtx, prefix)) {
      createTermDefinition(runtime, context, localCtx, prefix, defined, false, false);
    }
    const prefixMapping = context.mappings.get(prefix);
    const usablePrefix =
      prefixMapping !== undefined &&
      typeof prefixMapping.id === 'string' &&
      (prefixMapping.prefix || context.processingMode === 'json-ld-1.0');
    if (usablePrefix) return prefixMapping.id + suffix;
    if (isAbsoluteJsonLdIri(value)) return value;
  }
  if (relativeTo.vocab === true && context.vocab !== undefined) {
    return context.vocab + value;
  }
  if (relativeTo.base === true) {
    if (context.base === null) return value;
    const contextBase =
      context.base === undefined
        ? runtime.documentBase
        : resolveAgainstBase(runtime.documentBase, context.base);
    return resolveAgainstBase(contextBase, value);
  }
  return value;
}

function processResolvedContext(
  runtime: Runtime,
  working: ActiveContext,
  sourceInput: JsonObject,
  overrideProtected: boolean,
  cycles: Set<string>,
): ActiveContext {
  const modeBefore = working.processingMode;
  const defined = new Map<string, boolean>();
  let source = sourceInput;

  if (hasOwn(source, '@version')) {
    if (source['@version'] !== 1.1) {
      fail(
        'invalid @version value',
        `unsupported JSON-LD version ${JSON.stringify(source['@version'])}`,
      );
    }
    if (modeBefore === 'json-ld-1.0') {
      fail('processing mode conflict', '@version 1.1 conflicts with JSON-LD 1.0 processing mode');
    }
    working.processingMode = 'json-ld-1.1';
    defined.set('@version', true);
  }

  if (hasOwn(source, '@base')) {
    const raw = source['@base'];
    if (raw === null) {
      working.base = null;
    } else if (typeof raw === 'string') {
      if (isAbsoluteJsonLdIri(raw)) {
        working.base = raw;
      } else if (working.base === undefined || working.base === null) {
        working.base = raw;
      } else {
        working.base = isAbsoluteIri(working.base) ? resolveIriReference(working.base, raw) : raw;
      }
    } else {
      fail('invalid base IRI', 'the @base value must be an absolute IRI, a relative IRI or null');
    }
    defined.set('@base', true);
  }

  if (hasOwn(source, '@vocab')) {
    const raw = source['@vocab'];
    if (raw === null) {
      working.vocab = undefined;
    } else if (typeof raw !== 'string') {
      fail('invalid vocab mapping', 'the @vocab value must be a string or null');
    } else {
      if (working.processingMode === 'json-ld-1.0' && !isAbsoluteJsonLdIri(raw)) {
        fail('invalid vocab mapping', 'the @vocab value must be an absolute IRI in 1.0 mode');
      }
      const vocab = expandIri(runtime, working, raw, { vocab: true, base: true });
      if (vocab === null) fail('invalid vocab mapping', 'the @vocab value expanded to null');
      working.vocab = vocab;
    }
    defined.set('@vocab', true);
  }

  if (hasOwn(source, '@language')) {
    const raw = source['@language'];
    if (raw === null) {
      working.language = undefined;
    } else if (typeof raw !== 'string') {
      fail('invalid default language', 'the @language value must be a string or null');
    } else {
      working.language = raw.toLowerCase();
    }
    defined.set('@language', true);
  }

  if (hasOwn(source, '@direction')) {
    if (modeBefore === 'json-ld-1.0') {
      fail('invalid context entry', '@direction is not available in JSON-LD 1.0 mode');
    }
    const raw = source['@direction'];
    if (raw === null) {
      working.direction = undefined;
    } else if (raw === 'ltr' || raw === 'rtl') {
      working.direction = raw;
    } else {
      fail('invalid base direction', 'the @direction value must be ltr, rtl or null');
    }
    defined.set('@direction', true);
  }

  if (hasOwn(source, '@propagate')) {
    if (modeBefore === 'json-ld-1.0') {
      fail('invalid context entry', '@propagate is not available in JSON-LD 1.0 mode');
    }
    if (typeof source['@propagate'] !== 'boolean') {
      fail('invalid @propagate value', 'the @propagate value must be a boolean');
    }
    defined.set('@propagate', true);
  }

  if (hasOwn(source, '@import')) {
    if (modeBefore === 'json-ld-1.0') {
      fail('invalid context entry', '@import is not available in JSON-LD 1.0 mode');
    }
    const raw = source['@import'];
    if (typeof raw !== 'string') {
      fail('invalid @import value', 'the @import value must be a string');
    }
    const state: ResolveState = { runtime, context: working, cycles: new Set<string>() };
    const imported = resolveRemote(state, raw);
    if (imported.length !== 1) {
      fail('invalid remote context', `@import "${raw}" must reference a single context object`);
    }
    const first = imported[0]!;
    if (first === null) {
      fail('invalid remote context', `@import "${raw}" must reference a single context object`);
    }
    const importedContext = first;
    if (hasOwn(importedContext, '@import')) {
      fail('invalid context entry', 'an imported context must not itself carry @import');
    }
    const merged: JsonObject = { ...source };
    for (const key of Object.keys(importedContext)) {
      if (!hasOwn(merged, key)) merged[key] = importedContext[key]!;
    }
    source = merged;
    defined.set('@import', true);
  }

  const allProtected = source['@protected'] === true;
  defined.set('@protected', true);

  for (const key of Object.keys(source)) {
    createTermDefinition(runtime, working, source, key, defined, overrideProtected, allProtected);
    const rawDefinition = source[key];
    if (isJsonObject(rawDefinition) && hasOwn(rawDefinition, '@context')) {
      const scoped = rawDefinition['@context'] ?? null;
      let process = true;
      if (typeof scoped === 'string') {
        const url = resolveAgainstBase(runtime.documentBase, scoped);
        if (cycles.has(url)) {
          process = false;
        } else {
          cycles.add(url);
        }
      }
      if (process) {
        try {
          processContext(runtime, cloneContext(working), scoped, {
            overrideProtected: true,
            cycles,
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          fail('invalid scoped context', `the scoped context of "${key}" is invalid: ${detail}`);
        }
      }
    }
  }
  return working;
}

/**
 * Process one local context against an active context, returning the new active context.
 *
 * `null` resets to the initial context unless a protected term would be lost; a string loads the
 * context from the injected documents; an array processes each element in order.
 */
export function processContext(
  runtime: Runtime,
  activeCtx: ActiveContext,
  localCtx: JsonValue,
  options?: ProcessOptions,
): ActiveContext {
  const overrideProtected = options?.overrideProtected ?? false;
  const cycles = options?.cycles ?? new Set<string>();
  let propagate = options?.propagate ?? true;

  const rawList: JsonValue[] = isJsonArray(localCtx) ? localCtx : [localCtx];
  if (rawList.length === 0) return activeCtx;

  const state: ResolveState = { runtime, context: activeCtx, cycles: new Set<string>() };
  const resolved = resolveList(state, rawList);
  if (resolved.length === 0) return activeCtx;

  const first = resolved[0];
  if (isJsonObject(first) && typeof first['@propagate'] === 'boolean') {
    propagate = first['@propagate'];
  }

  let current = activeCtx;
  if (!propagate && current.previous === undefined) {
    current = cloneContext(current);
    current.previous = activeCtx;
  }

  for (const entry of resolved) {
    if (entry === null) {
      if (!overrideProtected && current.protectedTerms.size > 0) {
        fail('invalid context nullification', 'a context with protected terms cannot be nullified');
      }
      current = initialContext(runtime);
      continue;
    }
    current = processResolvedContext(
      runtime,
      cloneContext(current),
      entry,
      overrideProtected,
      cycles,
    );
  }
  return current;
}
