/**
 * XTM reader: reads a Topic Maps XML (XTM) 2.0 or 2.1 document into its topics, names,
 * occurrences, variants and associations, each with the code-point span that stated it.
 *
 * ## What an XTM document carries as knowledge
 *
 * A topic map is a graph of topics, each identified by an item identifier (`id` attribute or
 * `itemIdentity`), a subject identifier or a subject locator, and described by names, occurrences
 * and variants; associations connect topics through typed roles. XTM (ISO/IEC 13250-3) is the
 * XML serialisation of the Topic Maps data model (ISO/IEC 13250-2), and its two published
 * versions differ in a handful of ways the reader enforces: XTM 2.0 requires an `id` on every
 * topic, prefix-only `topicRef` references and a fragment in every `topicRef` href, and has no
 * `<reifier>` element and no `subjectIdentifierRef` / `subjectLocatorRef`; XTM 2.1 accepts any
 * of `id`, `itemIdentity`, `subjectIdentifier` or `subjectLocator` as a topic's identity and adds
 * those three constructs.
 *
 * ## What the reader checks
 *
 * The reader is the syntax layer of the topic map data model, not a merge engine: it returns the
 * constructs as written (in document order, with hrefs resolved against the document IRI when
 * one is given) and refuses a document by name when it breaks one of the constraints the data
 * model puts on the syntax. The constraints checked are: an `id` is an XML ID (`NCName`), item
 * identifiers are not shared by constructs of different kinds (two topics or two equal statements
 * may share one, and the data model merges them), a topic has an identity, a variant's scope adds
 * a topic beyond its name's scope, a `topicRef` names a fragment in XTM 2.0, `resourceData` with a
 * literal datatype carries text only and `xsd:anyType` (embedded XML) is not supported, and a
 * reifying topic reifies at most one construct — after statements are compared by their data
 * model signature (topic identity closed over shared locators, duplicate names, occurrences,
 * variants, associations and roles collapsed), so two duplicate equal statements carrying the
 * same reifier are one construct, while the same reifier on two different constructs is refused.
 *
 * ## Limits
 *
 * `mergeMap` hrefs are recorded but external documents are not loaded (the reader sees one
 * document's bytes); `resourceData` with datatype `xsd:anyType` (canonical embedded XML) is
 * refused by name. The XML syntax of XTM 1.0 (a different namespace and element set) is a
 * different format and is not read here.
 */

import type { Span } from '../spi/contracts.js';
import { isAbsoluteIri, resolveIriReference } from '../text/iri.js';
import { codePointIndex } from '../text/markup.js';
import { dtdEntities, isXmlText, parseXml, type XmlElement } from '../text/xml.js';

const XTM_NS = 'http://www.topicmaps.org/xtm/';
const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const XSD_ANY_URI = 'http://www.w3.org/2001/XMLSchema#anyURI';
const XSD_ANY_TYPE = 'http://www.w3.org/2001/XMLSchema#anyType';

/** The XTM version a document declares. */
export type XtmVersion = '2.0' | '2.1';

/** How a topic is referenced: by its `id`/subject identifier or by its subject locator. */
export type XtmRefKind = 'topic' | 'si' | 'sl';

/** One topic reference, with the resolved (or, without a document IRI, written) IRI. */
export type XtmRef = { readonly k: XtmRefKind; readonly v: string };

/** A variant name of a topic name: its value, datatype and explicit scope. */
export type XtmVariant = {
  readonly value: string;
  readonly datatype: string;
  readonly scope: readonly XtmRef[];
};

/** A topic name: its value, optional type, scope and variants. */
export type XtmName = {
  readonly value: string;
  readonly types: readonly XtmRef[];
  readonly scope: readonly XtmRef[];
  readonly variants: readonly XtmVariant[];
};

/** An occurrence: its value, datatype, type and scope. */
export type XtmOccurrence = {
  readonly value: string;
  readonly datatype: string;
  readonly types: readonly XtmRef[];
  readonly scope: readonly XtmRef[];
};

/** A topic with its identities, types, names and occurrences. */
export type XtmTopic = {
  readonly ordinal: number;
  readonly id?: string;
  readonly itemIdentities: readonly string[];
  readonly subjectIdentifiers: readonly string[];
  readonly subjectLocators: readonly string[];
  readonly types: readonly XtmRef[];
  readonly names: readonly XtmName[];
  readonly occurrences: readonly XtmOccurrence[];
  readonly span: Span;
};

/** A role of an association: its type and the topic playing it. */
export type XtmRole = {
  readonly types: readonly XtmRef[];
  readonly player: XtmRef;
};

/** An association: its type, scope and roles. */
export type XtmAssociation = {
  readonly ordinal: number;
  readonly types: readonly XtmRef[];
  readonly scope: readonly XtmRef[];
  readonly roles: readonly XtmRole[];
  readonly span: Span;
};

/** What one read of an XTM document produced. */
export type XtmDocument =
  | {
      readonly status: 'document';
      readonly version: XtmVersion;
      readonly span: Span;
      readonly itemIdentities: readonly string[];
      readonly mergeMaps: readonly string[];
      readonly topics: readonly XtmTopic[];
      readonly associations: readonly XtmAssociation[];
    }
  | { readonly status: 'empty' }
  | { readonly status: 'failure'; readonly failure: string };

class XtmFailure extends Error {}

function fail(message: string): never {
  throw new XtmFailure(message);
}

/* ------------------------------------------------------------------ probe */

/** The XTM namespace as a complete quoted attribute value (the XTM 1.0 namespace has a suffix). */
const XTM_DECLARATION = /["']http:\/\/www\.topicmaps\.org\/xtm\/["']/;

/**
 * True when the text declares the XTM namespace (`http://www.topicmaps.org/xtm/`, matched as a
 * whole quoted value so the XTM 1.0 namespace `.../xtm/1.0/` does not match) and names a
 * `topicMap` element.
 */
export function looksLikeXtm(text: string): boolean {
  return XTM_DECLARATION.test(text) && (text.includes('<topicMap') || text.includes(':topicMap'));
}

/* ------------------------------------------------------------------ XML helpers */

type NsMap = Readonly<Record<string, string>>;

/** The namespace scope an element adds over its parent's: `xmlns` and `xmlns:*` attributes. */
function scopeOf(element: XmlElement, inherited: NsMap): NsMap {
  let next: Record<string, string> | undefined;
  for (const attr of element.attrs) {
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) {
      if (next === undefined) next = { ...inherited };
      next[attr.name === 'xmlns' ? '' : attr.name.slice(6)] = attr.value;
    }
  }
  return next ?? inherited;
}

/** The local name and namespace URI of a written element name under a namespace scope. */
function qualify(element: XmlElement, ns: NsMap): { local: string; uri: string } {
  const colon = element.name.indexOf(':');
  if (colon === -1) return { local: element.name, uri: ns[''] ?? '' };
  return { local: element.name.slice(colon + 1), uri: ns[element.name.slice(0, colon)] ?? '' };
}

/** Resolve a reference against a base when the base is an absolute IRI; otherwise leave it as written. */
function resolveRef(base: string | undefined, reference: string): string {
  return base !== undefined && isAbsoluteIri(base)
    ? resolveIriReference(base, reference)
    : reference;
}

/** A wrapped element: its local name, its in-scope base IRI, its text and its wrapped children. */
type Node = {
  readonly el: XmlElement;
  readonly local: string;
  readonly base: string | undefined;
  readonly text: string;
  readonly children: readonly Node[];
};

function wrapElement(element: XmlElement, inheritedNs: NsMap, base: string | undefined): Node {
  const ns = scopeOf(element, inheritedNs);
  const { local, uri } = qualify(element, ns);
  if (uri !== XTM_NS) fail(`element <${element.name}> is not in the XTM namespace`);
  let nextBase = base;
  for (const attr of element.attrs) {
    if (attr.name === 'xml:base') nextBase = resolveRef(base, attr.value);
  }
  const children: Node[] = [];
  let text = '';
  for (const child of element.children) {
    if (isXmlText(child)) text += child.value;
    else children.push(wrapElement(child, ns, nextBase));
  }
  return { el: element, local, base: nextBase, text, children };
}

function attrOf(node: Node, name: string): string | undefined {
  for (const attr of node.el.attrs) {
    if (attr.name === name) return attr.value;
  }
  return undefined;
}

/** Refuse an attribute the element's schema does not declare (`xmlns*` and `xml:*` are always allowed). */
function checkAttrs(node: Node, allowed: readonly string[]): void {
  for (const attr of node.el.attrs) {
    if (attr.name === 'xmlns' || attr.name.startsWith('xmlns:') || attr.name.startsWith('xml:')) {
      continue;
    }
    if (!allowed.includes(attr.name)) {
      fail(`unsupported attribute "${attr.name}" on <${node.local}>`);
    }
  }
}

/** Group the element children of a node by local name. */
function groupChildren(node: Node): Map<string, Node[]> {
  const groups = new Map<string, Node[]>();
  for (const child of node.children) {
    const list = groups.get(child.local);
    if (list === undefined) groups.set(child.local, [child]);
    else list.push(child);
  }
  return groups;
}

/** Refuse the first child element whose local name is not in the parent's schema. */
function onlyChildren(
  groups: ReadonlyMap<string, readonly Node[]>,
  allowed: readonly string[],
  owner: string,
): void {
  for (const local of groups.keys()) {
    if (!allowed.includes(local)) fail(`unsupported element <${local}> in <${owner}>`);
  }
}

/** The `href` attribute of a referencing element. */
function hrefOf(node: Node): string {
  const value = attrOf(node, 'href');
  if (value === undefined) fail(`<${node.local}> needs an href attribute`);
  return value;
}

/* ------------------------------------------------------------------ validation bookkeeping */

type ItemIdKind =
  'topic map' | 'topic' | 'name' | 'variant' | 'occurrence' | 'association' | 'role';

type ItemIdUse = { readonly kind: ItemIdKind; readonly value: string };

type ReifierRef = { readonly k: 'attr' | XtmRefKind; readonly v: string };

type ReifierOwner =
  | { readonly kind: 'topicMap' }
  | { readonly kind: 'name'; readonly topic: number; readonly name: number }
  | {
      readonly kind: 'variant';
      readonly topic: number;
      readonly name: number;
      readonly variant: number;
    }
  | { readonly kind: 'occurrence'; readonly topic: number; readonly occurrence: number }
  | { readonly kind: 'association'; readonly association: number }
  | { readonly kind: 'role'; readonly association: number; readonly role: number };

type ReifierUse = { readonly owner: ReifierOwner; readonly ref: ReifierRef };

/* ------------------------------------------------------------------ read */

const XML_ID = /^[A-Za-z_][A-Za-z0-9._-]*$/;

/**
 * Read an XTM 2.0 or 2.1 document. `base` is the document IRI; when it is an absolute IRI every
 * `href`, `id`-derived item identifier and `xml:base` is resolved against it through RFC 3986.
 */
export function readXtm(text: string, base?: string): XtmDocument {
  if (text.trim() === '') return { status: 'empty' };
  try {
    return readDocument(text, base);
  } catch (error) {
    return { status: 'failure', failure: (error as XtmFailure).message };
  }
}

function readDocument(text: string, base: string | undefined): XtmDocument {
  let parsed: XmlElement;
  try {
    parsed = parseXml(text, dtdEntities(text));
  } catch (error) {
    fail(`xml: ${(error as Error).message}`);
  }
  const root = wrapElement(parsed, {}, base);
  if (root.local !== 'topicMap') fail(`root element is <${root.local}>, not <topicMap>`);
  const cpAt = codePointIndex(text);
  const spanOf = (element: XmlElement): Span => ({
    start: cpAt[element.start] as number,
    end: cpAt[element.end] as number,
  });

  const versionValue = attrOf(root, 'version');
  if (versionValue === undefined) fail('topicMap needs a version attribute');
  if (versionValue !== '2.0' && versionValue !== '2.1') {
    fail(`unsupported XTM version "${versionValue}"`);
  }
  const version: XtmVersion = versionValue;
  checkAttrs(root, ['version', 'reifier']);

  const reifiers: ReifierUse[] = [];
  const itemIds: ItemIdUse[] = [];
  const topics: XtmTopic[] = [];
  const associations: XtmAssociation[] = [];
  const itemIdentities: string[] = [];
  const mergeMaps: string[] = [];

  function attrRef(node: Node, name: string): ReifierRef {
    return { k: 'attr', v: resolveRef(node.base, name) };
  }

  function refOf(child: Node): XtmRef {
    const local = child.local;
    if (local !== 'topicRef' && local !== 'subjectIdentifierRef' && local !== 'subjectLocatorRef') {
      fail(`unsupported topic reference <${local}>`);
    }
    if (local !== 'topicRef' && version === '2.0') fail(`${local} is an XTM 2.1 feature`);
    checkAttrs(child, ['href']);
    const href = hrefOf(child);
    if (local === 'subjectIdentifierRef') return { k: 'si', v: resolveRef(child.base, href) };
    if (local === 'subjectLocatorRef') return { k: 'sl', v: resolveRef(child.base, href) };
    if (version === '2.0' && !href.includes('#')) {
      fail(`topicRef href "${href}" needs a fragment identifier in XTM 2.0`);
    }
    return { k: 'topic', v: resolveRef(child.base, href) };
  }

  function refsOf(container: Node): XtmRef[] {
    checkAttrs(container, []);
    return container.children.map((child) => refOf(child));
  }

  function singleRef(container: Node, owner: string): XtmRef {
    const refs = refsOf(container);
    if (refs.length !== 1) fail(`${owner} needs exactly one topic reference, found ${refs.length}`);
    return refs[0] as XtmRef;
  }

  function nonEmptyRefs(container: Node, owner: string): XtmRef[] {
    const refs = refsOf(container);
    if (refs.length === 0) fail(`${owner} needs at least one topic reference, found 0`);
    return refs;
  }

  function reifiersOf(node: Node): ReifierRef[] {
    const attr = attrOf(node, 'reifier');
    const elements = node.children.filter((child) => child.local === 'reifier');
    if (attr !== undefined && elements.length > 0) {
      fail('a construct carries both a reifier attribute and a reifier element');
    }
    if (elements.length > 1) fail('a construct carries more than one reifier element');
    if (attr !== undefined) return [attrRef(node, attr)];
    if (elements.length === 1) {
      const element = elements[0] as Node;
      if (version === '2.0') fail('reifier element is an XTM 2.1 feature');
      checkAttrs(element, []);
      return [{ ...singleRef(element, 'reifier') }];
    }
    return [];
  }

  function addReifiers(owner: ReifierOwner, refs: readonly ReifierRef[]): void {
    for (const ref of refs) reifiers.push({ owner, ref });
  }

  function statementIdentities(
    groups: ReadonlyMap<string, readonly Node[]>,
    kind: ItemIdKind,
  ): string[] {
    const values: string[] = [];
    for (const child of groups.get('itemIdentity') ?? []) {
      checkAttrs(child, ['href']);
      const value = resolveRef(child.base, hrefOf(child));
      values.push(value);
      itemIds.push({ kind, value });
    }
    return values;
  }

  function scopeOfStatement(groups: ReadonlyMap<string, readonly Node[]>, owner: string): XtmRef[] {
    const scopes = groups.get('scope') ?? [];
    if (scopes.length > 1) fail(`${owner} has more than one scope`);
    if (scopes.length === 0) return [];
    return nonEmptyRefs(scopes[0] as Node, 'scope');
  }

  function singleType(
    groups: ReadonlyMap<string, readonly Node[]>,
    owner: string,
    required: boolean,
  ): XtmRef[] {
    const types = groups.get('type') ?? [];
    if (required && types.length !== 1) {
      fail(`${owner} needs exactly one type element, found ${types.length}`);
    }
    if (!required && types.length > 1) fail(`${owner} has more than one type`);
    if (types.length === 0) return [];
    return [singleRef(types[0] as Node, 'type')];
  }

  function resourceOf(
    groups: ReadonlyMap<string, readonly Node[]>,
    owner: string,
  ): { value: string; datatype: string } {
    const data = groups.get('resourceData') ?? [];
    const refs = groups.get('resourceRef') ?? [];
    const total = data.length + refs.length;
    if (total !== 1) fail(`${owner} needs exactly one resourceData or resourceRef, found ${total}`);
    if (data.length === 1) {
      const element = data[0] as Node;
      checkAttrs(element, ['datatype']);
      const datatype = attrOf(element, 'datatype') ?? XSD_STRING;
      if (datatype === XSD_ANY_TYPE)
        fail('resourceData with datatype xsd:anyType is not supported');
      if (element.children.length > 0) fail('resourceData must contain text only');
      const value = element.text;
      return {
        value: datatype === XSD_ANY_URI ? resolveRef(element.base, value) : value,
        datatype,
      };
    }
    const element = refs[0] as Node;
    checkAttrs(element, ['href']);
    return {
      value: resolveRef(element.base, hrefOf(element)),
      datatype: XSD_ANY_URI,
    };
  }

  function parseVariant(topic: number, name: number, variant: number, node: Node): XtmVariant {
    const groups = groupChildren(node);
    onlyChildren(
      groups,
      ['reifier', 'itemIdentity', 'scope', 'resourceData', 'resourceRef'],
      'variant',
    );
    checkAttrs(node, ['reifier']);
    addReifiers({ kind: 'variant', topic, name, variant }, reifiersOf(node));
    statementIdentities(groups, 'variant');
    const scopes = groups.get('scope') ?? [];
    if (scopes.length !== 1) {
      fail(`variant needs exactly one scope element, found ${scopes.length}`);
    }
    const scope = nonEmptyRefs(scopes[0] as Node, 'scope');
    const { value, datatype } = resourceOf(groups, 'variant');
    return { value, datatype, scope };
  }

  function parseName(topic: number, name: number, node: Node): XtmName {
    const groups = groupChildren(node);
    onlyChildren(groups, ['reifier', 'itemIdentity', 'type', 'scope', 'value', 'variant'], 'name');
    checkAttrs(node, ['reifier']);
    addReifiers({ kind: 'name', topic, name }, reifiersOf(node));
    statementIdentities(groups, 'name');
    const types = singleType(groups, 'name', false);
    const scope = scopeOfStatement(groups, 'name');
    const values = groups.get('value') ?? [];
    if (values.length !== 1) fail(`name needs exactly one value element, found ${values.length}`);
    const valueElement = values[0] as Node;
    checkAttrs(valueElement, []);
    if (valueElement.children.length > 0) fail('value must contain text only');
    const variants: XtmVariant[] = [];
    for (const variant of groups.get('variant') ?? []) {
      variants.push(parseVariant(topic, name, variants.length, variant));
    }
    return {
      value: valueElement.text,
      types,
      scope,
      variants,
    };
  }

  function parseOccurrence(topic: number, occurrence: number, node: Node): XtmOccurrence {
    const groups = groupChildren(node);
    onlyChildren(
      groups,
      ['reifier', 'itemIdentity', 'type', 'scope', 'resourceData', 'resourceRef'],
      'occurrence',
    );
    checkAttrs(node, ['reifier']);
    addReifiers({ kind: 'occurrence', topic, occurrence }, reifiersOf(node));
    statementIdentities(groups, 'occurrence');
    const types = singleType(groups, 'occurrence', true);
    const scope = scopeOfStatement(groups, 'occurrence');
    const { value, datatype } = resourceOf(groups, 'occurrence');
    return { value, datatype, types, scope };
  }

  function parseRole(association: number, role: number, node: Node): XtmRole {
    const groups = groupChildren(node);
    onlyChildren(
      groups,
      ['reifier', 'itemIdentity', 'type', 'topicRef', 'subjectIdentifierRef', 'subjectLocatorRef'],
      'role',
    );
    checkAttrs(node, ['reifier']);
    addReifiers({ kind: 'role', association, role }, reifiersOf(node));
    statementIdentities(groups, 'role');
    const types = singleType(groups, 'role', true);
    const players = node.children.filter(
      (child) =>
        child.local === 'topicRef' ||
        child.local === 'subjectIdentifierRef' ||
        child.local === 'subjectLocatorRef',
    );
    if (players.length !== 1) {
      fail(`role needs exactly one topic reference, found ${players.length}`);
    }
    return { types, player: refOf(players[0] as Node) };
  }

  function parseAssociation(association: number, node: Node): XtmAssociation {
    const groups = groupChildren(node);
    onlyChildren(groups, ['reifier', 'itemIdentity', 'type', 'scope', 'role'], 'association');
    checkAttrs(node, ['reifier']);
    addReifiers({ kind: 'association', association }, reifiersOf(node));
    statementIdentities(groups, 'association');
    const types = singleType(groups, 'association', true);
    const scope = scopeOfStatement(groups, 'association');
    const roles: XtmRole[] = [];
    for (const role of groups.get('role') ?? []) {
      roles.push(parseRole(association, roles.length, role));
    }
    if (roles.length === 0) fail('association needs at least one role');
    return { ordinal: association + 1, types, scope, roles, span: spanOf(node.el) };
  }

  function parseTopic(node: Node): { topic: XtmTopic; idLocator: string | undefined } {
    const index = topics.length;
    checkAttrs(node, ['id']);
    const id = attrOf(node, 'id');
    if (id !== undefined && !XML_ID.test(id)) fail(`id "${id}" is not an XML ID`);
    const groups = groupChildren(node);
    onlyChildren(
      groups,
      ['itemIdentity', 'subjectIdentifier', 'subjectLocator', 'instanceOf', 'name', 'occurrence'],
      'topic',
    );
    const idLocator = id === undefined ? undefined : resolveRef(node.base, `#${id}`);
    if (idLocator !== undefined) itemIds.push({ kind: 'topic', value: idLocator });
    const identities = statementIdentities(groups, 'topic');
    const subjectIdentifiers: string[] = [];
    for (const child of groups.get('subjectIdentifier') ?? []) {
      checkAttrs(child, ['href']);
      subjectIdentifiers.push(resolveRef(child.base, hrefOf(child)));
    }
    const subjectLocators: string[] = [];
    for (const child of groups.get('subjectLocator') ?? []) {
      checkAttrs(child, ['href']);
      subjectLocators.push(resolveRef(child.base, hrefOf(child)));
    }
    const instanceOf = groups.get('instanceOf') ?? [];
    if (instanceOf.length > 1) fail('topic has more than one instanceOf');
    const types = instanceOf.length === 0 ? [] : nonEmptyRefs(instanceOf[0] as Node, 'instanceOf');
    const names = (groups.get('name') ?? []).map((child, at) => parseName(index, at, child));
    const occurrences = (groups.get('occurrence') ?? []).map((child, at) =>
      parseOccurrence(index, at, child),
    );
    if (version === '2.0') {
      if (id === undefined) fail('topic needs an id attribute in XTM 2.0');
    } else if (
      id === undefined &&
      identities.length === 0 &&
      subjectIdentifiers.length === 0 &&
      subjectLocators.length === 0
    ) {
      fail('topic has no identity');
    }
    const topic: XtmTopic = {
      ordinal: index + 1,
      ...(id === undefined ? {} : { id }),
      itemIdentities: identities,
      subjectIdentifiers,
      subjectLocators,
      types,
      names,
      occurrences,
      span: spanOf(node.el),
    };
    return { topic, idLocator };
  }

  addReifiers({ kind: 'topicMap' }, reifiersOf(root));
  const idLocators: (string | undefined)[] = [];
  let bodyStarted = false;
  for (const child of root.children) {
    const local = child.local;
    if (local === 'reifier') continue;
    if (local === 'itemIdentity') {
      checkAttrs(child, ['href']);
      const value = resolveRef(child.base, hrefOf(child));
      itemIdentities.push(value);
      itemIds.push({ kind: 'topic map', value });
      continue;
    }
    if (local === 'mergeMap') {
      if (bodyStarted) fail('mergeMap must come before topics and associations');
      checkAttrs(child, ['href']);
      mergeMaps.push(resolveRef(child.base, hrefOf(child)));
      continue;
    }
    bodyStarted = true;
    if (local === 'topic') {
      const parsedTopic = parseTopic(child);
      topics.push(parsedTopic.topic);
      idLocators.push(parsedTopic.idLocator);
    } else if (local === 'association') {
      associations.push(parseAssociation(associations.length, child));
    } else {
      fail(`unsupported element <${local}> in <topicMap>`);
    }
  }

  validate(topics, associations, idLocators, reifiers, itemIds);

  return {
    status: 'document',
    version,
    span: { start: cpAt[root.el.start] as number, end: cpAt[root.el.openEnd] as number },
    itemIdentities,
    mergeMaps,
    topics,
    associations,
  };
}

/* ------------------------------------------------------------------ data model constraints */

/**
 * Check the constraints the topic map data model (ISO/IEC 13250-2) puts on the constructs of one
 * document: item identifiers of different kinds do not collide, variants scope beyond their name,
 * and one reifying topic reifies at most one construct after equal statements are collapsed.
 */
function validate(
  topics: readonly XtmTopic[],
  associations: readonly XtmAssociation[],
  idLocators: readonly (string | undefined)[],
  reifiers: readonly ReifierUse[],
  itemIds: readonly ItemIdUse[],
): void {
  const kinds = new Map<string, string>();
  const article = (kind: string): string => (/^[aeiou]/.test(kind) ? 'an' : 'a');
  for (const use of itemIds) {
    const previous = kinds.get(use.value);
    if (previous !== undefined && previous !== use.kind) {
      fail(
        `item identifier "${use.value}" is shared by ${article(previous)} ${previous} and ${article(use.kind)} ${use.kind}`,
      );
    }
    kinds.set(use.value, use.kind);
  }

  const parent = new Map<string, string>();
  const find = (node: string): string => {
    let current = node;
    let up = parent.get(current);
    while (up !== undefined && up !== current) {
      current = up;
      up = parent.get(current);
    }
    return current;
  };
  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(b, a);
  };

  const owned = new Map<string, string>();
  for (let index = 0; index < topics.length; index += 1) {
    const topic = topics[index] as XtmTopic;
    const node = `t${index}`;
    parent.set(node, node);
    for (const locator of topic.itemIdentities) {
      const previous = owned.get(locator);
      if (previous === undefined) owned.set(locator, node);
      else union(previous, node);
    }
    const idLocator = idLocators[index];
    if (idLocator !== undefined) {
      const previous = owned.get(idLocator);
      if (previous === undefined) owned.set(idLocator, node);
      else union(previous, node);
    }
    for (const locator of [...topic.subjectIdentifiers, ...topic.subjectLocators]) {
      const previous = owned.get(locator);
      if (previous === undefined) owned.set(locator, node);
      else union(previous, node);
    }
  }

  type TopicSet = { readonly si: Set<string>; readonly sl: Set<string>; readonly iid: Set<string> };
  const merged = new Map<string, TopicSet>();
  for (let index = 0; index < topics.length; index += 1) {
    const topic = topics[index] as XtmTopic;
    const root = find(`t${index}`);
    let bucket = merged.get(root);
    if (bucket === undefined) {
      bucket = { si: new Set(), sl: new Set(), iid: new Set() };
      merged.set(root, bucket);
    }
    for (const locator of topic.itemIdentities) bucket.iid.add(locator);
    const idLocator = idLocators[index];
    if (idLocator !== undefined) bucket.iid.add(idLocator);
    for (const locator of topic.subjectIdentifiers) bucket.si.add(locator);
    for (const locator of topic.subjectLocators) bucket.sl.add(locator);
  }

  const identity = new Map<string, string>();
  const identityOnly = new Map<string, string>();
  const locatorOnly = new Map<string, string>();
  for (const [root, bucket] of merged) {
    for (const locator of bucket.si) identity.set(locator, root);
    for (const locator of bucket.iid) {
      identity.set(locator, root);
      identityOnly.set(locator, root);
    }
    for (const locator of bucket.sl) locatorOnly.set(locator, root);
  }

  let fresh = 0;
  const nodeOf = (ref: ReifierRef): string => {
    const value = ref.v;
    if (ref.k === 'sl') {
      const found = locatorOnly.get(value);
      if (found !== undefined) return found;
      fresh += 1;
      const node = `s${fresh}`;
      locatorOnly.set(value, node);
      return node;
    }
    if (ref.k === 'attr') {
      const found = identityOnly.get(value);
      if (found !== undefined) return found;
      fresh += 1;
      const node = `i${fresh}`;
      identityOnly.set(value, node);
      identity.set(value, node);
      return node;
    }
    const found = identity.get(value);
    if (found !== undefined) return found;
    fresh += 1;
    const node = `i${fresh}`;
    identity.set(value, node);
    if (ref.k === 'topic') identityOnly.set(value, node);
    return node;
  };
  const sorted = (nodes: Iterable<string>): string => [...new Set(nodes)].sort().join(',');
  const nodesOf = (refs: readonly XtmRef[]): string => sorted(refs.map((ref) => nodeOf(ref)));

  const nameSignatures: string[][] = [];
  const variantSignatures: string[][][] = [];
  const occurrenceSignatures: string[][] = [];
  for (let ti = 0; ti < topics.length; ti += 1) {
    const topic = topics[ti] as XtmTopic;
    const topicNode = find(`t${ti}`);
    const nameSigs: string[] = [];
    const variantSigs: string[][] = [];
    for (const name of topic.names) {
      const typeNode = name.types.length === 0 ? 'name-type' : nodeOf(name.types[0] as XtmRef);
      const scopeNodes = new Set<string>();
      for (const ref of name.scope) scopeNodes.add(nodeOf(ref));
      const nameSig = JSON.stringify(['name', topicNode, name.value, typeNode, sorted(scopeNodes)]);
      const variants: string[] = [];
      for (const variant of name.variants) {
        const explicit = new Set<string>();
        for (const ref of variant.scope) explicit.add(nodeOf(ref));
        let adds = false;
        for (const node of explicit) {
          if (!scopeNodes.has(node)) adds = true;
        }
        if (!adds) fail('variant scope must be a strict superset of its name scope');
        const effective = sorted([...scopeNodes, ...explicit]);
        variants.push(
          JSON.stringify(['variant', nameSig, variant.value, variant.datatype, effective]),
        );
      }
      nameSigs.push(nameSig);
      variantSigs.push(variants);
    }
    nameSignatures.push(nameSigs);
    variantSignatures.push(variantSigs);
    const occSigs: string[] = [];
    for (const occurrence of topic.occurrences) {
      occSigs.push(
        JSON.stringify([
          'occurrence',
          topicNode,
          occurrence.value,
          occurrence.datatype,
          nodeOf(occurrence.types[0] as XtmRef),
          nodesOf(occurrence.scope),
        ]),
      );
    }
    occurrenceSignatures.push(occSigs);
  }

  const associationSignatures: string[] = [];
  const roleSignatures: string[][] = [];
  for (const association of associations) {
    const roleSigs: string[] = [];
    for (const role of association.roles) {
      roleSigs.push(JSON.stringify(['role', nodeOf(role.types[0] as XtmRef), nodeOf(role.player)]));
    }
    const assocSig = JSON.stringify([
      'association',
      nodeOf(association.types[0] as XtmRef),
      nodesOf(association.scope),
      [...new Set(roleSigs)].sort(),
    ]);
    associationSignatures.push(assocSig);
    roleSignatures.push(roleSigs.map((roleSig) => JSON.stringify(['role-in', assocSig, roleSig])));
  }

  const signatureOf = (owner: ReifierOwner): string => {
    switch (owner.kind) {
      case 'topicMap':
        return 'topicMap';
      case 'name':
        return (nameSignatures[owner.topic] as string[])[owner.name] as string;
      case 'variant':
        return ((variantSignatures[owner.topic] as string[][])[owner.name] as string[])[
          owner.variant
        ] as string;
      case 'occurrence':
        return (occurrenceSignatures[owner.topic] as string[])[owner.occurrence] as string;
      case 'association':
        return associationSignatures[owner.association] as string;
      case 'role':
        return (roleSignatures[owner.association] as string[])[owner.role] as string;
    }
  };

  const reified = new Map<string, Set<string>>();
  for (const use of reifiers) {
    const node = nodeOf(use.ref);
    let signatures = reified.get(node);
    if (signatures === undefined) {
      signatures = new Set();
      reified.set(node, signatures);
    }
    const signature = signatureOf(use.owner);
    if (signatures.size > 0 && !signatures.has(signature)) {
      fail(`reifier "${use.ref.v}" reifies more than one construct`);
    }
    signatures.add(signature);
  }
}
