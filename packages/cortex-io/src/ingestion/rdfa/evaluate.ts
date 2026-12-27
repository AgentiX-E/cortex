/**
 * RDFa 1.1 evaluation: the depth-first processing sequence of RDFa Core 1.1 §7.5 with the
 * extensions HTML+RDFa 1.1 adds for HTML4/HTML5/XHTML5, the XHTML1 initial context, XML `xml:base`
 * inheritance, and the WAI-ARIA `role` attribute mapping (`xhv:role`).
 *
 * The reader never throws on markup it cannot resolve: an unresolvable prefix, term or relative
 * reference without a base is skipped the way the specification's error handling says, because a
 * conforming RDFa processor must extract as much as it can and keep going. Only a document that
 * cannot be parsed as XML at all is refused by the adapter.
 *
 * Triples are emitted with the UTF-16 range of the element that stated them; the adapter converts
 * that range to a code-point span over the source slice.
 */

import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';
import { isXmlText, type XmlAttr, type XmlElement, type XmlText } from '../text/xml.js';
import {
  RDF_FIRST,
  RDF_HTML,
  RDF_NIL,
  RDF_REST,
  RDF_TYPE,
  RDF_XMLLITERAL,
  RDFA_NS,
  RDFA_USES_VOCABULARY,
  XSD_NS,
  initialPrefixes,
  initialTerms,
} from './context.js';
import {
  parseCurie,
  resolveIriTerm,
  resolveRoleToken,
  resolveSafeCurieOrIri,
  resolveTermList,
  resolveTermOrCurieOrIri,
  splitTokens,
  type ResolutionContext,
} from './curie.js';
import { htmlLiteral, inferDatetimeDatatype, textContent, xmlLiteral } from './literal.js';
import {
  blankTerm,
  iriTerm,
  literalTerm,
  sameTerm,
  type EvaluationContext,
  type HostLanguage,
  type IncompleteTriple,
  type RdfaTerm,
  type RdfaTriple,
} from './types.js';

type Env = {
  readonly triples: RdfaTriple[];
  counter: number;
  readonly usedBlanks: Set<string>;
  readonly documentBase: string | undefined;
};

/** Collect explicit `_:label` blank-node references so generated labels never reuse one. */
function collectExplicitBlanks(node: XmlElement, out: Set<string>): void {
  for (const attr of node.attrs) {
    for (const match of attr.value.matchAll(/_:[\p{L}\p{N}_.-]+/gu)) out.add(match[0]);
  }
  for (const child of node.children) {
    if (!isXmlText(child)) collectExplicitBlanks(child, out);
  }
}

/** A generated blank node whose label cannot collide with an explicitly named one. */
function freshBlank(env: Env): RdfaTerm {
  let label: string;
  do {
    env.counter += 1;
    label = `_:rdfa${env.counter}`;
  } while (env.usedBlanks.has(label));
  env.usedBlanks.add(label);
  return blankTerm(label);
}

function attrOf(node: XmlElement, name: string): XmlAttr | undefined {
  for (const attr of node.attrs) {
    if (attr.name === name) return attr;
  }
  return undefined;
}

function emit(
  env: Env,
  node: XmlElement,
  subject: RdfaTerm,
  predicate: string,
  object: RdfaTerm,
): void {
  // Without a usable document base the fallback subject is the empty IRI, which is not an RDF
  // term; the specification's error handling skips the triple rather than emitting it.
  if (subject.kind === 'iri' && subject.value === '') return;
  env.triples.push({ start: node.start, end: node.end, subject, predicate, object });
}

function baseTerm(base: string | undefined): RdfaTerm | undefined {
  return base === undefined ? undefined : iriTerm(base);
}

/** The document-level `<base href>` (HTML/XHTML hosts only), applied before traversal. */
function resolveDocumentBase(
  root: XmlElement,
  host: HostLanguage,
  documentUri: string | undefined,
): string | undefined {
  const initial = documentUri !== undefined && isAbsoluteIri(documentUri) ? documentUri : undefined;
  if (host === 'xml' || host === 'svg') return initial;
  const found = findBaseHref(root);
  if (found === undefined) return initial;
  const href = found.trim();
  const resolved = isAbsoluteIri(href)
    ? href
    : initial === undefined
      ? undefined
      : resolveIriReference(initial, href);
  return resolved === undefined ? undefined : (resolved.split('#', 1)[0] as string);
}

function findBaseHref(node: XmlElement): string | undefined {
  if (node.name.toLowerCase() === 'base') {
    const href = attrOf(node, 'href');
    if (href !== undefined) return href.value;
  }
  for (const child of node.children) {
    if (isXmlText(child)) continue;
    const nested = findBaseHref(child);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** Parse an `@prefix` attribute into prefix/IRI pairs, ignoring empty, `_` and invalid names. */
function prefixPairs(raw: string): { prefix: string; iri: string }[] {
  const tokens = splitTokens(raw);
  const pairs: { prefix: string; iri: string }[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index] as string;
    if (token.endsWith(':')) {
      const prefix = token.slice(0, -1);
      const iri = tokens[index + 1];
      index += iri === undefined ? 1 : 2;
      if (iri === undefined) continue;
      if (prefix === '' || prefix.startsWith('_')) continue;
      if (!/^[\p{L}_][\p{L}\p{N}\p{M}._-]*$/u.test(prefix)) continue;
      pairs.push({ prefix: prefix.toLowerCase(), iri });
      continue;
    }
    const colon = token.indexOf(':');
    if (colon > 0 && colon < token.length - 1) {
      const prefix = token.slice(0, colon);
      const iri = token.slice(colon + 1);
      index += 1;
      if (prefix.startsWith('_')) continue;
      if (!/^[\p{L}_][\p{L}\p{N}\p{M}._-]*$/u.test(prefix)) continue;
      pairs.push({ prefix: prefix.toLowerCase(), iri });
      continue;
    }
    index += 1;
  }
  return pairs;
}

/** Whether a token can name a predicate when `@property` is also present (HTML+RDFa §3.1). */
function isCurieOrIri(token: string, prefixes: ReadonlyMap<string, string>): boolean {
  const curie = parseCurie(token, prefixes);
  if (curie !== undefined) return curie.kind === 'iri';
  return isAbsoluteIri(token);
}

function isHtmlElementName(node: XmlElement, name: string): boolean {
  return node.name.toLowerCase() === name;
}

/** HTML+RDFa §3.1 steps 5/6: `head` and `body` inherit the parent object as new subject. */
function isHtmlHeadOrBody(node: XmlElement, host: HostLanguage): boolean {
  if (host === 'xml' || host === 'svg') return false;
  return isHtmlElementName(node, 'head') || isHtmlElementName(node, 'body');
}

type PropertyState = {
  readonly element: XmlElement;
  readonly host: HostLanguage;
  readonly resolution: ResolutionContext;
  readonly language: string | undefined;
  readonly declared: ReadonlyMap<string, string>;
  readonly xmlns: ReadonlyMap<string, string>;
  readonly relOrRev: boolean;
  readonly aboutAttrPresent: boolean;
  readonly typedResource: RdfaTerm | undefined;
};

/** The lexical form of a datetime-valued property: `@datetime`, or `time` element text. */
function datetimeValue(node: XmlElement): string | undefined {
  const attr = attrOf(node, 'datetime');
  if (attr !== undefined) return attr.value.trim();
  if (isHtmlElementName(node, 'time')) return textContent(node);
  return undefined;
}

/**
 * Current property value (§8.3.1) for `@property`.
 *
 * Order: a resolved non-empty `@datatype` yields a typed literal (XMLLiteral serialised with
 * namespace preservation, `rdf:HTML` serialised as markup); an explicitly empty `@datatype` yields
 * a plain literal; otherwise `@content`, then a resource from `@resource`/`@href`/`@src` when no
 * `@rel`/`@rev` is present, then a `@typeof`-created typed resource, then a plain literal. In HTML
 * hosts, `@datetime` (or a `time` element's text) supplies the lexical form and, absent `@datatype`,
 * picks one of six XSD datatypes when the value matches.
 */
function propertyContent(
  node: XmlElement,
  host: HostLanguage,
  contentAttr: XmlAttr | undefined,
): string | undefined {
  if (host === 'html5' || host === 'xhtml5') {
    const name = node.name.toLowerCase();
    if (name === 'data' || name === 'meter') {
      const valueAttr = attrOf(node, 'value');
      if (valueAttr !== undefined) return valueAttr.value;
    }
  }
  return contentAttr?.value;
}

function propertyValue(state: PropertyState): RdfaTerm {
  const { element, host, resolution, language } = state;
  const datatypeAttr = attrOf(element, 'datatype');
  const contentAttr = attrOf(element, 'content');
  const content = propertyContent(element, host, contentAttr);
  const datetime = datetimeValue(element);
  let datatype: string | undefined;
  if (datatypeAttr !== undefined) {
    const raw = datatypeAttr.value.trim();
    if (raw !== '') {
      const term = resolveTermOrCurieOrIri(raw, resolution);
      if (term !== undefined && term.kind === 'iri') datatype = term.value;
    }
  }
  const lexical = (): string => {
    if (content !== undefined) return content;
    if (datetime !== undefined) return datetime;
    return textContent(element);
  };
  if (datatypeAttr !== undefined) {
    if (datatype === RDF_XMLLITERAL) {
      const active = new Map<string, string>(state.xmlns);
      for (const [prefix, uri] of state.declared) {
        if (uri !== '') active.set(prefix, uri);
      }
      return literalTerm(xmlLiteral(element, active), RDF_XMLLITERAL);
    }
    if (datatype === RDF_HTML) {
      return literalTerm(htmlLiteral(element), RDF_HTML);
    }
    if (datatype === `${XSD_NS}string`) return literalTerm(lexical());
    if (datatype !== undefined) return literalTerm(lexical(), datatype);
    // An explicitly empty (or unresolvable) @datatype yields a plain literal, never a resource.
    if (content !== undefined) return literalTerm(content, undefined, language);
    if (datetime !== undefined) return literalTerm(datetime, undefined, language);
    return literalTerm(textContent(element), undefined, language);
  }
  if (content !== undefined) return literalTerm(content, undefined, language);
  if (!state.relOrRev) {
    const resource = firstResource(element, resolution);
    if (resource !== undefined) return resource;
    if (attrOf(element, 'typeof') !== undefined && !state.aboutAttrPresent) {
      // `processElement` always assigns a typed resource when `@typeof` is present without `@about`.
      return state.typedResource as RdfaTerm;
    }
  }
  if (datetime !== undefined) {
    const inferred = inferDatetimeDatatype(datetime);
    if (inferred !== undefined) return literalTerm(datetime, inferred);
    return literalTerm(datetime, undefined, language);
  }
  return literalTerm(textContent(element), undefined, language);
}

/** First successfully resolved resource among `@resource`, `@href` and `@src`. */
function firstResource(node: XmlElement, resolution: ResolutionContext): RdfaTerm | undefined {
  const resource = attrOf(node, 'resource');
  if (resource !== undefined) {
    const term = resolveSafeCurieOrIri(resource.value, resolution);
    if (term !== undefined) return term;
  }
  const href = attrOf(node, 'href');
  if (href !== undefined) {
    const term = resolveIriTerm(href.value.trim(), resolution.base);
    if (term !== undefined) return term;
  }
  const src = attrOf(node, 'src');
  if (src !== undefined) return resolveIriTerm(src.value.trim(), resolution.base);
  return undefined;
}

function addToList(map: Map<string, RdfaTerm[]>, predicate: string, term: RdfaTerm): void {
  let list = map.get(predicate);
  if (list === undefined) {
    list = [];
    map.set(predicate, list);
  }
  list.push(term);
}

function ensureList(map: Map<string, RdfaTerm[]>, predicate: string): RdfaTerm[] {
  let list = map.get(predicate);
  if (list === undefined) {
    list = [];
    map.set(predicate, list);
  }
  return list;
}

type Scope = {
  readonly base: string | undefined;
  readonly xmlns: ReadonlyMap<string, string>;
  readonly declared: ReadonlyMap<string, string>;
  readonly prefixes: ReadonlyMap<string, string>;
};

function applyNamespaces(
  node: XmlElement,
  host: HostLanguage,
  base: string | undefined,
  ctx: EvaluationContext,
): Scope {
  let outBase = base;
  const xmlBase = attrOf(node, 'xml:base');
  const defaultNamespace = attrOf(node, 'xmlns')?.value ?? ctx.xmlns.get('');
  if (
    xmlBase !== undefined &&
    (host === 'svg' || host === 'xml') &&
    defaultNamespace === 'http://www.w3.org/2000/svg'
  ) {
    const raw = xmlBase.value.trim();
    if (isAbsoluteIri(raw)) {
      outBase = raw;
    } else if (base !== undefined) {
      outBase = resolveIriReference(base, raw);
    }
  }
  let xmlns: ReadonlyMap<string, string> = ctx.xmlns;
  let declared: ReadonlyMap<string, string> = ctx.declared;
  let prefixes: ReadonlyMap<string, string> = ctx.prefixes;
  let xmlnsCopy: Map<string, string> | undefined;
  let declaredCopy: Map<string, string> | undefined;
  let prefixesCopy: Map<string, string> | undefined;
  const writeXmlns = (prefix: string, uri: string): void => {
    xmlnsCopy ??= new Map(xmlns);
    xmlnsCopy.set(prefix, uri);
    xmlns = xmlnsCopy;
  };
  const writeDeclared = (prefix: string, uri: string): void => {
    declaredCopy ??= new Map(declared);
    declaredCopy.set(prefix, uri);
    declared = declaredCopy;
  };
  const writePrefix = (prefix: string, uri: string): void => {
    prefixesCopy ??= new Map(prefixes);
    prefixesCopy.set(prefix, uri);
    prefixes = prefixesCopy;
  };
  const defaultXmlns = attrOf(node, 'xmlns');
  if (defaultXmlns !== undefined) writeXmlns('', defaultXmlns.value);
  // `@xmlns:` mappings are processed before `@prefix`, which may overwrite them, and the `_`
  // prefix is ignored in both.
  for (const attr of node.attrs) {
    if (!attr.name.startsWith('xmlns:')) continue;
    const prefix = attr.name.slice(6).toLowerCase();
    if (prefix === '' || prefix.startsWith('_')) continue;
    writeXmlns(prefix, attr.value);
    writeDeclared(prefix, attr.value);
    writePrefix(prefix, attr.value);
  }
  const prefixAttr = attrOf(node, 'prefix');
  if (prefixAttr !== undefined) {
    for (const pair of prefixPairs(prefixAttr.value)) {
      writeDeclared(pair.prefix, pair.iri);
      writePrefix(pair.prefix, pair.iri);
    }
  }
  return { base: outBase, xmlns, declared, prefixes };
}

const HTML_VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/**
 * HTML parsing ignores the self-closing flag on non-void elements, so `<span ... />` opens a
 * span that absorbs everything up to the end of its parent. XML parsing keeps it a leaf; this
 * pass rebuilds the children of HTML documents to match the HTML tree when such a tag appears.
 */
function repairHtmlSelfClosing(node: XmlElement, host: HostLanguage): XmlElement {
  if (host !== 'html5' && host !== 'xhtml5') return node;
  const source = node.children.slice();
  const children: (XmlElement | XmlText)[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const child = source[index] as XmlElement | XmlText;
    if (isXmlText(child)) {
      children.push(child);
      continue;
    }
    if (child.selfClosing && !HTML_VOID_ELEMENTS.has(child.name.toLowerCase())) {
      const absorbed = source.slice(index + 1);
      const merged: XmlElement = {
        ...child,
        selfClosing: false,
        children: [...child.children, ...absorbed],
      };
      children.push(repairHtmlSelfClosing(merged, host));
      break;
    }
    children.push(repairHtmlSelfClosing(child, host));
  }
  if (
    children.length === node.children.length &&
    children.every((entry, i) => entry === node.children[i])
  ) {
    return node;
  }
  return { ...node, children };
}

/**
 * Evaluate the document rooted at `root` and return the triples it states.
 *
 * `documentUri` supplies the base IRI; a relative or absent URI leaves relative references
 * unresolved (and therefore skipped).
 */
export function evaluateRdfa(
  root: XmlElement,
  host: HostLanguage,
  documentUri: string | undefined,
): RdfaTriple[] {
  const docBase = documentUri !== undefined && isAbsoluteIri(documentUri) ? documentUri : undefined;
  const usedBlanks = new Set<string>();
  collectExplicitBlanks(root, usedBlanks);
  const env: Env = { triples: [], counter: 0, usedBlanks, documentBase: docBase };
  const base = resolveDocumentBase(root, host, documentUri);
  const context: EvaluationContext = {
    base,
    parentSubject: iriTerm(base ?? ''),
    parentObject: undefined,
    prefixes: initialPrefixes(),
    incomplete: [],
    listMapping: new Map(),
    language: undefined,
    terms: initialTerms(host),
    vocab: undefined,
    declared: new Map(),
    xmlns: new Map(),
  };
  processElement(env, repairHtmlSelfClosing(root, host), context, host, true);
  return applyPropertyCopying(env.triples);
}

function processElement(
  env: Env,
  node: XmlElement,
  ctx: EvaluationContext,
  host: HostLanguage,
  isRoot: boolean,
): void {
  let skip = false;
  let newSubject: RdfaTerm | undefined;
  let currentObject: RdfaTerm | undefined;
  let typedResource: RdfaTerm | undefined;
  const localIncomplete: IncompleteTriple[] = [];
  let localList = ctx.listMapping;
  let currentLanguage = ctx.language;
  let localVocab = ctx.vocab;

  const applied = applyNamespaces(node, host, ctx.base, ctx);
  const base = applied.base;
  const localPrefixes = applied.prefixes;
  const localDeclared = applied.declared;
  const localXmlns = applied.xmlns;

  const vocabAttr = attrOf(node, 'vocab');
  if (vocabAttr !== undefined) {
    const raw = vocabAttr.value.trim();
    if (raw === '') {
      localVocab = undefined;
    } else {
      const resolved = resolveIriTerm(raw, base);
      if (resolved !== undefined && resolved.kind === 'iri') {
        localVocab = resolved.value;
        if (base !== undefined) {
          emit(env, node, iriTerm(base), RDFA_USES_VOCABULARY, resolved);
        }
      }
    }
  }

  const xmlLang = attrOf(node, 'xml:lang');
  const lang = attrOf(node, 'lang');
  if (xmlLang !== undefined) {
    const raw = xmlLang.value.trim();
    currentLanguage = raw === '' ? undefined : raw;
  } else if (lang !== undefined) {
    const raw = lang.value.trim();
    currentLanguage = raw === '' ? undefined : raw;
  }

  const resolution: ResolutionContext = {
    base,
    documentBase: env.documentBase,
    prefixes: localPrefixes,
    terms: ctx.terms,
    vocab: localVocab,
  };

  // The `role` attribute maps to `xhv:role` with the element's `@id` or a fresh blank node as
  // subject; its tokens are CURIEs, absolute IRIs, or XHTML vocabulary terms.
  const roleAttr = attrOf(node, 'role');
  if (roleAttr !== undefined) {
    const idAttr = attrOf(node, 'id');
    const roleSubject =
      idAttr === undefined ? freshBlank(env) : resolveIriTerm(`#${idAttr.value}`, base);
    if (roleSubject !== undefined) {
      for (const token of splitTokens(roleAttr.value)) {
        emit(env, node, roleSubject, 'http://www.w3.org/1999/xhtml/vocab#role', {
          ...resolveRoleToken(token, resolution),
        });
      }
    }
  }

  const aboutAttr = attrOf(node, 'about');
  const typeofAttr = attrOf(node, 'typeof');
  const propertyAttr = attrOf(node, 'property');
  const contentAttr = attrOf(node, 'content');
  const datatypeAttr = attrOf(node, 'datatype');
  const inlistAttr = attrOf(node, 'inlist');
  const relAttrRaw = attrOf(node, 'rel');
  const revAttrRaw = attrOf(node, 'rev');

  let relAttr = relAttrRaw;
  let revAttr = revAttrRaw;
  if (propertyAttr !== undefined) {
    if (relAttr !== undefined) {
      const kept = splitTokens(relAttr.value).filter((token) => isCurieOrIri(token, localPrefixes));
      if (kept.length === 0) relAttr = undefined;
      else relAttr = { ...relAttr, value: kept.join(' ') };
    }
    if (revAttr !== undefined) {
      const kept = splitTokens(revAttr.value).filter((token) => isCurieOrIri(token, localPrefixes));
      if (kept.length === 0) revAttr = undefined;
      else revAttr = { ...revAttr, value: kept.join(' ') };
    }
  }
  const relPredicates = relAttr === undefined ? [] : resolveTermList(relAttr.value, resolution);
  const revPredicates = revAttr === undefined ? [] : resolveTermList(revAttr.value, resolution);
  const hasRelOrRev = relAttr !== undefined || revAttr !== undefined;

  const aboutTerm =
    aboutAttr === undefined ? undefined : resolveSafeCurieOrIri(aboutAttr.value, resolution);

  if (!hasRelOrRev) {
    if (propertyAttr !== undefined && contentAttr === undefined && datatypeAttr === undefined) {
      if (aboutTerm !== undefined) {
        newSubject = aboutTerm;
      } else if (isRoot) {
        newSubject = baseTerm(base);
      } else {
        newSubject = ctx.parentObject;
      }
      if (typeofAttr !== undefined) {
        let typed = aboutTerm;
        if (typed === undefined && isRoot) typed = baseTerm(base);
        if (typed === undefined) typed = firstResource(node, resolution);
        if (typed === undefined) typed = freshBlank(env);
        typedResource = typed;
        currentObject = typed;
      }
    } else {
      const resolvedResource = aboutTerm ?? firstResource(node, resolution);
      if (resolvedResource !== undefined) {
        newSubject = resolvedResource;
      } else if (isRoot) {
        newSubject = baseTerm(base);
      } else if (isHtmlHeadOrBody(node, host) && ctx.parentObject !== undefined) {
        newSubject = ctx.parentObject;
      } else if (typeofAttr !== undefined) {
        newSubject = freshBlank(env);
      } else {
        newSubject = ctx.parentObject;
        if (propertyAttr === undefined) skip = true;
      }
      if (typeofAttr !== undefined) typedResource = newSubject;
    }
  } else {
    if (aboutTerm !== undefined) newSubject = aboutTerm;
    if (newSubject === undefined) {
      if (isHtmlHeadOrBody(node, host) && ctx.parentObject !== undefined) {
        newSubject = ctx.parentObject;
      } else if (isRoot) {
        newSubject = baseTerm(base);
      } else {
        newSubject = ctx.parentObject;
      }
    }
    if (typeofAttr !== undefined && aboutTerm !== undefined) typedResource = newSubject;
    currentObject = firstResource(node, resolution);
    if (currentObject === undefined && typeofAttr !== undefined && aboutTerm === undefined) {
      currentObject = freshBlank(env);
    }
    if (typeofAttr !== undefined && aboutTerm === undefined) typedResource = currentObject;
  }

  if (typedResource !== undefined && typeofAttr !== undefined) {
    for (const typeIri of resolveTermList(typeofAttr.value, resolution)) {
      emit(env, node, typedResource, RDF_TYPE, iriTerm(typeIri));
    }
  }

  if (
    newSubject !== undefined &&
    (aboutTerm !== undefined ||
      ctx.parentObject === undefined ||
      !sameTerm(newSubject, ctx.parentObject) ||
      !sameTerm(newSubject, ctx.parentSubject))
  ) {
    localList = new Map();
  }

  const inlistPresent = inlistAttr !== undefined;
  if (currentObject !== undefined) {
    if (inlistPresent && relAttr !== undefined) {
      for (const predicate of relPredicates) addToList(localList, predicate, currentObject);
    }
    if (!inlistPresent) {
      if (newSubject !== undefined) {
        for (const predicate of relPredicates) {
          emit(env, node, newSubject, predicate, currentObject);
        }
      }
    }
    if (newSubject !== undefined) {
      for (const predicate of revPredicates) {
        emit(env, node, currentObject, predicate, newSubject);
      }
    }
  } else if (relPredicates.length > 0 || revPredicates.length > 0) {
    if (relAttr !== undefined) {
      for (const predicate of relPredicates) {
        if (inlistPresent) {
          localIncomplete.push({ direction: 'none', list: ensureList(localList, predicate) });
        } else {
          localIncomplete.push({ direction: 'forward', predicate });
        }
      }
    }
    for (const predicate of revPredicates) {
      localIncomplete.push({ direction: 'reverse', predicate });
    }
    currentObject = freshBlank(env);
  }

  if (propertyAttr !== undefined) {
    const predicates = resolveTermList(propertyAttr.value, resolution);
    if (predicates.length > 0) {
      const value = propertyValue({
        element: node,
        host,
        resolution,
        language: currentLanguage,
        declared: localDeclared,
        xmlns: localXmlns,
        relOrRev: relAttr !== undefined || revAttr !== undefined,
        aboutAttrPresent: aboutAttr !== undefined,
        typedResource,
      });
      for (const predicate of predicates) {
        if (inlistPresent) addToList(localList, predicate, value);
        else if (newSubject !== undefined) emit(env, node, newSubject, predicate, value);
      }
    }
  }

  if (!skip && newSubject !== undefined) {
    for (const pending of ctx.incomplete) {
      if (pending.direction === 'none') {
        pending.list.push(newSubject);
      } else if (pending.direction === 'forward') {
        emit(env, node, ctx.parentSubject, pending.predicate, newSubject);
      } else {
        emit(env, node, newSubject, pending.predicate, ctx.parentSubject);
      }
    }
  }

  const childCtx: EvaluationContext = skip
    ? {
        base,
        parentSubject: ctx.parentSubject,
        parentObject: ctx.parentObject,
        prefixes: localPrefixes,
        incomplete: ctx.incomplete,
        listMapping: localList,
        language: currentLanguage,
        terms: ctx.terms,
        vocab: localVocab,
        declared: localDeclared,
        xmlns: localXmlns,
      }
    : {
        base,
        parentSubject: newSubject ?? ctx.parentSubject,
        parentObject: currentObject ?? newSubject ?? ctx.parentSubject,
        prefixes: localPrefixes,
        incomplete: localIncomplete,
        listMapping: localList,
        language: currentLanguage,
        terms: ctx.terms,
        vocab: localVocab,
        declared: localDeclared,
        xmlns: localXmlns,
      };

  for (const child of node.children) {
    if (isXmlText(child)) continue;
    processElement(env, child, childCtx, host, false);
  }

  const currentSubject = newSubject ?? ctx.parentSubject;
  for (const [predicate, items] of localList) {
    if (ctx.listMapping.get(predicate) === items) continue;
    if (items.length === 0) {
      emit(env, node, currentSubject, predicate, iriTerm(RDF_NIL));
      continue;
    }
    const nodes = items.map(() => freshBlank(env));
    const first = nodes[0] as RdfaTerm;
    emit(env, node, currentSubject, predicate, first);
    for (let index = 0; index < items.length; index += 1) {
      const bnode = nodes[index] as RdfaTerm;
      emit(env, node, bnode, RDF_FIRST, items[index] as RdfaTerm);
      const next = index + 1 < nodes.length ? (nodes[index + 1] as RdfaTerm) : iriTerm(RDF_NIL);
      emit(env, node, bnode, RDF_REST, next);
    }
  }
}

function termKey(term: RdfaTerm): string {
  return `${term.kind}|${term.value}|${term.datatype ?? ''}|${term.language ?? ''}`;
}

function tripleKey(triple: RdfaTriple): string {
  return `${termKey(triple.subject)}|${triple.predicate}|${termKey(triple.object)}`;
}

const RDFA_COPY = `${RDFA_NS}copy`;
const RDFA_PATTERN = `${RDFA_NS}Pattern`;

/**
 * HTML+RDFa 1.1 §3.5 property copying, run on the completed graph.
 *
 * A `?subject rdfa:copy ?target` statement whose target is typed `rdfa:Pattern` copies every
 * triple about the target onto the subject, iterating to a fixed point so patterns can copy other
 * patterns (guarded by a "new triple was added" condition so a cycle terminates). Afterwards the
 * copy statements and the triples of every referenced pattern are removed from the graph.
 */
function applyPropertyCopying(input: readonly RdfaTriple[]): RdfaTriple[] {
  const triples = [...input];
  const keys = new Set(triples.map(tripleKey));
  const isPattern = (target: RdfaTerm): boolean =>
    keys.has(
      tripleKey({
        start: 0,
        end: 0,
        subject: target,
        predicate: RDF_TYPE,
        object: iriTerm(RDFA_PATTERN),
      }),
    );
  let changed = true;
  while (changed) {
    changed = false;
    for (const copy of [...triples]) {
      if (copy.predicate !== RDFA_COPY) continue;
      if (!isPattern(copy.object)) continue;
      const targetKey = termKey(copy.object);
      for (const property of [...triples]) {
        if (termKey(property.subject) !== targetKey) continue;
        // The pattern's own membership typing is bookkeeping, not a property to copy.
        if (
          property.predicate === RDF_TYPE &&
          property.object.kind === 'iri' &&
          property.object.value === RDFA_PATTERN
        ) {
          continue;
        }
        const added: RdfaTriple = {
          start: property.start,
          end: property.end,
          subject: copy.subject,
          predicate: property.predicate,
          object: property.object,
        };
        const key = tripleKey(added);
        if (keys.has(key)) continue;
        keys.add(key);
        triples.push(added);
        changed = true;
      }
    }
  }
  const patterns = new Set<string>();
  for (const triple of triples) {
    if (triple.predicate === RDFA_COPY && isPattern(triple.object))
      patterns.add(termKey(triple.object));
  }
  return triples.filter((triple) => {
    if (triple.predicate === RDFA_COPY && patterns.has(termKey(triple.object))) return false;
    if (
      triple.predicate === RDF_TYPE &&
      patterns.has(termKey(triple.subject)) &&
      triple.object.kind === 'iri' &&
      triple.object.value === RDFA_PATTERN
    ) {
      return false;
    }
    return !patterns.has(termKey(triple.subject));
  });
}
