/**
 * Literal construction for RDFa 1.1: text content, XML and HTML literals, and the datatype
 * inference HTML+RDFa applies to an `@datetime` value.
 *
 * The XML literal rules (§8.3.1.3 and HTML+RDFa §3.4) need more than concatenated text: every
 * top-level element of the fragment must carry the namespace declarations active on the RDFa
 * element, so the fragment stays namespace well-formed when lifted out of the document. The
 * active declarations include both XML namespaces in scope and the RDFa prefix mappings declared
 * in the document (initial-context prefixes are not serialised, matching the suite's expected
 * graphs).
 */

import { isXmlText, type XmlElement, type XmlText } from '../text/xml.js';
import { XSD_NS } from './context.js';

/** Escape text for an XML or HTML serialisation. */
function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Escape an attribute value for a double-quoted XML or HTML attribute. */
function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
}

/** The concatenated value of all descendant text nodes, in document order. */
export function textContent(node: XmlElement): string {
  let out = '';
  for (const child of node.children) {
    if (isXmlText(child)) out += child.value;
    else out += textContent(child);
  }
  return out;
}

/** A namespace declaration pair ready to serialise on a start tag. */
type NamespaceDeclaration = { readonly name: string; readonly value: string };

/**
 * Serialise the descendants of `node` as the inner XML of an exclusive-canonicalised fragment.
 *
 * `active` holds the namespace declarations in scope: the default XML namespace under the key
 * `''` and RDFa prefix mappings under their lower-cased prefix. Each top-level element gets any
 * declaration it does not already carry, and all attributes are emitted sorted by qualified name.
 */
export function xmlLiteral(node: XmlElement, active: ReadonlyMap<string, string>): string {
  const declarations: NamespaceDeclaration[] = [...active.entries()]
    .filter(([prefix, uri]) => prefix === '' || uri !== '')
    .map(([prefix, uri]) => ({ name: prefix === '' ? 'xmlns' : `xmlns:${prefix}`, value: uri }));
  return node.children.map((child) => serializeXmlChild(child, true, declarations)).join('');
}

function serializeXmlChild(
  child: XmlElement | XmlText,
  topLevel: boolean,
  declarations: readonly NamespaceDeclaration[],
): string {
  if (isXmlText(child)) return escapeText(child.value);
  const attrs: { name: string; value: string }[] = [];
  const present = new Set<string>();
  for (const attr of child.attrs) {
    attrs.push({ name: attr.name, value: attr.value });
    present.add(attr.name);
  }
  if (topLevel) {
    for (const declaration of declarations) {
      if (!present.has(declaration.name)) attrs.push(declaration);
    }
  }
  attrs.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const rendered = attrs.map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`).join('');
  const inner = child.children
    .map((nested) => serializeXmlChild(nested, false, declarations))
    .join('');
  return `<${child.name}${rendered}>${inner}</${child.name}>`;
}

/**
 * Serialise the descendants of `node` as an HTML fragment (the `rdf:HTML` literal lexical form):
 * tags without namespace injection, attributes in source order, text escaped.
 */
export function htmlLiteral(node: XmlElement): string {
  return node.children.map(serializeHtmlChild).join('');
}

function serializeHtmlChild(child: XmlElement | XmlText): string {
  if (isXmlText(child)) return escapeText(child.value);
  const attrs = child.attrs
    .map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`)
    .join('');
  const inner = child.children.map(serializeHtmlChild).join('');
  return `<${child.name}${attrs}>${inner}</${child.name}>`;
}

const XSD_DURATION =
  /^-?P(?:(?:\d+Y)?(?:\d+M)?(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?)$/;
const XSD_DATETIME = /^-?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/;
const XSD_DATE = /^-?\d{4,}-\d{2}-\d{2}(?:Z|[+-]\d{2}:\d{2})?$/;
const XSD_TIME = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/;
const XSD_GYEARMONTH = /^-?\d{4,}-\d{2}(?:Z|[+-]\d{2}:\d{2})?$/;
const XSD_GYEAR = /^-?\d{4,}(?:Z|[+-]\d{2}:\d{2})?$/;

/**
 * The XSD datatype an HTML `@datetime` lexical form implies, tested in the order HTML+RDFa
 * recommends: duration, dateTime, date, time, gYearMonth, gYear. An empty duration (`P` and `T`
 * alone) is rejected.
 */
export function inferDatetimeDatatype(value: string): string | undefined {
  if (value.length > 1 && XSD_DURATION.test(value)) {
    const body = value.slice(value.startsWith('-') ? 1 : 0);
    if (body !== 'P' && body !== 'PT') return `${XSD_NS}duration`;
  }
  if (XSD_DATETIME.test(value)) return `${XSD_NS}dateTime`;
  if (XSD_DATE.test(value)) return `${XSD_NS}date`;
  if (XSD_TIME.test(value)) return `${XSD_NS}time`;
  if (XSD_GYEARMONTH.test(value)) return `${XSD_NS}gYearMonth`;
  if (XSD_GYEAR.test(value)) return `${XSD_NS}gYear`;
  return undefined;
}
