/**
 * CURIE, term and IRI resolution for RDFa 1.1 (§6, §7.4).
 *
 * RDFa attributes carry three shapes of value: a SafeCURIEorCURIEorIRI (`@about`, `@resource`), a
 * TERMorCURIEorAbsIRI or a whitespace-separated list of them (`@property`, `@rel`, `@rev`,
 * `@typeof`, `@datatype`), and a plain IRI (`@href`, `@src`, `@vocab`). The syntax distinction
 * matters: a term is an NCName that may contain `/`, a CURIE needs a colon and an in-scope prefix
 * (or the fixed default prefix `:` = XHTML vocabulary), and anything that is not a valid CURIE in
 * a SafeCURIEorCURIEorIRI position falls back to being read as an IRI.
 */

import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';
import { XHV_NS } from './context.js';
import { blankTerm, iriTerm, type RdfaTerm } from './types.js';

/** What a value can resolve with: the in-scope prefixes, terms, vocabulary and base IRI. */
export type ResolutionContext = {
  readonly base: string | undefined;
  /** The document's own IRI before `<base>`/`xml:base`; relative prefix mappings resolve here. */
  readonly documentBase: string | undefined;
  readonly prefixes: ReadonlyMap<string, string>;
  readonly terms: ReadonlyMap<string, string>;
  readonly vocab: string | undefined;
};

const RDFA_WHITESPACE = new Set([' ', '\t', '\r', '\n']);
const NC_NAME = /^[\p{L}_][\p{L}\p{N}\p{M}._-]*$/u;
const TERM = /^[\p{L}_][\p{L}\p{N}\p{M}._/-]*$/u;
const REFERENCE_FORBIDDEN = /[\s<>"{}|\\^`[\]]/u;

/** Split an RDFa whitespace-separated attribute value into its tokens. */
export function splitTokens(value: string): string[] {
  const tokens: string[] = [];
  let current = '';
  for (const char of value) {
    if (RDFA_WHITESPACE.has(char)) {
      if (current !== '') {
        tokens.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current !== '') tokens.push(current);
  return tokens.map((token) => token.trim()).filter((token) => token !== '');
}

/** Whether `token` matches the RDFa production for a term (`term ::= NCNameStartChar termChar*`). */
function isTerm(token: string): boolean {
  return TERM.test(token);
}

/** Whether a CURIE reference part is syntactically an IRI reference path/query/fragment. */
function isValidReference(reference: string): boolean {
  if (reference.startsWith('//')) return false;
  return !REFERENCE_FORBIDDEN.test(reference);
}

type ParsedCurie =
  | { readonly kind: 'blank'; readonly value: string }
  | { readonly kind: 'iri'; readonly value: string };

/**
 * Parse a CURIE into an explicit blank node or an IRI string.
 *
 * `_:name` (and the special `_:`) is an explicit blank node; `:ref` uses the fixed XHTML
 * vocabulary default prefix; `prefix:ref` needs an in-scope mapping matched case-insensitively.
 * A prefix beginning with `_` is ignored (§6), and a mapping value is concatenated without
 * resolving it so a relative mapping still resolves against the base at use time.
 */
export function parseCurie(
  value: string,
  prefixes: ReadonlyMap<string, string>,
): ParsedCurie | undefined {
  if (value.startsWith('_:')) return { kind: 'blank', value: `_:${value.slice(2)}` };
  const colon = value.indexOf(':');
  if (colon === -1) return undefined;
  const prefix = value.slice(0, colon);
  const reference = value.slice(colon + 1);
  if (!isValidReference(reference)) return undefined;
  if (prefix === '') return { kind: 'iri', value: `${XHV_NS}${reference}` };
  if (!NC_NAME.test(prefix)) return undefined;
  const mapping = prefixes.get(prefix.toLowerCase());
  if (mapping === undefined) return undefined;
  return { kind: 'iri', value: `${mapping}${reference}` };
}

/** Resolve a CURIE into a term, resolving a relative mapping result against the base. */
function resolveCurieTerm(
  value: string,
  prefixes: ReadonlyMap<string, string>,
  base: string | undefined,
  documentBase?: string | undefined,
): RdfaTerm | undefined {
  const parsed = parseCurie(value, prefixes);
  if (parsed === undefined) return undefined;
  if (parsed.kind === 'blank') return blankTerm(parsed.value);
  return resolveIriTerm(parsed.value, documentBase ?? base);
}

/** Resolve an IRI value: absolute stays as written, relative resolves against the base. */
export function resolveIriTerm(value: string, base: string | undefined): RdfaTerm | undefined {
  if (isAbsoluteIri(value)) return iriTerm(resolveIriReference(value, value));
  if (base === undefined) return undefined;
  return iriTerm(resolveIriReference(base, value));
}

/**
 * SafeCURIEorCURIEorIRI as used by `@about` and `@resource` (§7.4).
 *
 * A bracketed value is a safe CURIE and is ignored unless its content is a valid CURIE; an
 * unbracketed value is tried as a CURIE first and then as an IRI (an empty value resolves to the
 * base IRI).
 */
export function resolveSafeCurieOrIri(
  raw: string,
  context: ResolutionContext,
): RdfaTerm | undefined {
  const value = raw.trim();
  if (value === '') return resolveIriTerm('', context.base);
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (inner === '') return undefined;
    return resolveCurieTerm(inner, context.prefixes, context.base, context.documentBase);
  }
  const curie = resolveCurieTerm(value, context.prefixes, context.base, context.documentBase);
  if (curie !== undefined) return curie;
  return resolveIriTerm(value, context.base);
}

/** TERMorCURIEorAbsIRI as used by one token of `@property`, `@rel`, `@rev`, `@typeof`. */
export function resolveTermOrCurieOrIri(
  token: string,
  context: ResolutionContext,
): RdfaTerm | undefined {
  if (isTerm(token)) {
    if (context.vocab !== undefined) return iriTerm(`${context.vocab}${token}`);
    const exact = context.terms.get(token);
    if (exact !== undefined) return iriTerm(exact);
    const lower = token.toLowerCase();
    for (const [name, iri] of context.terms) {
      if (name.toLowerCase() === lower) return iriTerm(iri);
    }
    return undefined;
  }
  const curie = resolveCurieTerm(token, context.prefixes, context.base, context.documentBase);
  if (curie !== undefined) return curie;
  if (isAbsoluteIri(token)) return iriTerm(token);
  return undefined;
}

/** Resolve every token of a TERMorCURIEorAbsIRI list to an IRI string. */
export function resolveTermList(raw: string, context: ResolutionContext): string[] {
  const iris: string[] = [];
  for (const token of splitTokens(raw)) {
    const term = resolveTermOrCurieOrIri(token, context);
    if (term !== undefined && term.kind === 'iri') iris.push(term.value);
  }
  return iris;
}

/** Resolve a role token: a CURIE or absolute IRI as-is, otherwise an XHTML vocabulary term. */
export function resolveRoleToken(token: string, context: ResolutionContext): RdfaTerm {
  const curie = resolveCurieTerm(token, context.prefixes, context.base, context.documentBase);
  if (curie !== undefined) return curie;
  if (isAbsoluteIri(token)) return iriTerm(token);
  return iriTerm(`${XHV_NS}${token}`);
}
