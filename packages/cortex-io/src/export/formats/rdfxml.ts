/**
 * RDF/XML.
 *
 * One `rdf:Description` per subject, one property element per predicate, each object written as a
 * text node (literal), `rdf:resource` (IRI) or `rdf:nodeID` (blank). That is the striped form RDF/XML
 * parsers expect; blank nodes are referenced by label and described in their own element rather
 * than nested, so a cycle cannot produce unbounded output.
 *
 * Two RDF/XML constraints get a named refusal instead of a malformed document:
 *
 * - A predicate (or datatype) IRI must split into a namespace and an XML NCName local part. The
 *   split uses the caller prefixes first, then the last '#', '/' or ':' whose suffix is an NCName
 *   (so `urn:ex:p` becomes namespace `urn:ex:` and local `p`). An IRI with no such split (a space,
 *   a leading digit, a trailing separator) cannot be a property element, so `qname` refuses it by
 *   name. The element's prefix is allocated on demand (`ns1`, `ns2`, …).
 * - XML 1.0 has no character reference for C0 controls, so text carrying one is refused rather
 *   than written as a document that no parser will accept.
 */

import { RDF, canonicalQuads, codePointCompare, type Quad } from '@agentix-e/cortex-core/ontology';
import { ExportError, type Exporter, type PrefixMap } from '../model.js';
import { mergePrefixes } from '../prefixes.js';
import { asGraph } from '../guards.js';
import { flatTerm, groupQuads, qnameLocal, type SubjectGroup } from '../terms.js';
import { xmlEscape } from '../xml.js';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

type QName = { readonly text: string; readonly prefix: string };

/** Prefix allocation for one RDF/XML document: caller prefixes first, generated ones after. */
function createQNameTable(prefixes: PrefixMap): {
  qname: (value: string) => QName;
  declarations: () => string;
} {
  const usedBase = new Map<string, string>();
  const generated = new Map<string, string>();
  let counter = 0;

  const qname = (value: string): QName => {
    let best: { text: string; prefix: string; namespace: string } | undefined;
    let bestNamespaceLength = -1;
    for (const [name, namespace] of Object.entries(prefixes)) {
      if (!value.startsWith(namespace) || namespace.length <= bestNamespaceLength) continue;
      const local = value.slice(namespace.length);
      if (!qnameLocal(local)) continue;
      best = { text: `${name}:${local}`, prefix: name, namespace };
      bestNamespaceLength = namespace.length;
    }
    if (best !== undefined) {
      usedBase.set(best.prefix, best.namespace);
      return { text: best.text, prefix: best.prefix };
    }
    // The QName boundary is the last '#', '/' or ':' whose suffix is an XML NCName. The colon
    // case is what makes URNs writable (`urn:ex:p` splits into namespace `urn:ex:` and local `p`),
    // the same fallback Jena's SplitIRI applies for XML names; walking backwards keeps the longest
    // namespace when the last separator leaves a local part that is not an NCName (a trailing
    // separator, a leading digit).
    let boundary = -1;
    let local = '';
    for (let index = value.length - 1; index >= 0; index -= 1) {
      const char = value[index];
      if (char !== '#' && char !== '/' && char !== ':') continue;
      const candidate = value.slice(index + 1);
      if (!qnameLocal(candidate)) continue;
      boundary = index;
      local = candidate;
      break;
    }
    if (boundary === -1) {
      throw new ExportError(
        'invalid-input',
        `IRI "${value}" cannot be written as an XML qualified name`,
      );
    }
    const namespace = value.slice(0, boundary + 1);
    let prefix = generated.get(namespace);
    if (prefix === undefined) {
      do {
        counter += 1;
        prefix = `ns${counter}`;
      } while (prefixes[prefix] !== undefined);
      generated.set(namespace, prefix);
    }
    return { text: `${prefix}:${local}`, prefix };
  };

  const declarations = (): string => {
    const parts = [`xmlns:rdf="${RDF}"`];
    const baseRows = [...usedBase.entries()].sort(([a], [b]) => codePointCompare(a, b));
    for (const [name, namespace] of baseRows) {
      if (name === 'rdf') continue;
      parts.push(`xmlns:${name}="${xmlEscape(namespace)}"`);
    }
    const generatedRows = [...generated.entries()].sort(([a], [b]) => codePointCompare(a, b));
    for (const [namespace, prefix] of generatedRows) {
      parts.push(`xmlns:${prefix}="${xmlEscape(namespace)}"`);
    }
    return parts.join(' ');
  };

  return { qname, declarations };
}

function xmlLabel(label: string): string {
  if (!qnameLocal(label)) {
    throw new ExportError('invalid-input', `blank node label "${label}" is not an XML NCName`);
  }
  return label;
}

function subjectAttribute(group: SubjectGroup): string {
  const subject = flatTerm(group.subject, 'rdfxml');
  if (subject.kind === 'iri') return `rdf:about="${xmlEscape(subject.value)}"`;
  if (subject.kind === 'blank') return `rdf:nodeID="${xmlEscape(xmlLabel(subject.label))}"`;
  throw new ExportError('invalid-input', 'an RDF/XML subject cannot be a literal');
}

/** The RDF/XML document for a quad list. */
export function rdfxmlDocument(quads: readonly Quad[], prefixes: PrefixMap | undefined): string {
  const ordered = canonicalQuads(quads);
  for (const quad of ordered) {
    flatTerm(quad.s, 'rdfxml');
    flatTerm(quad.p, 'rdfxml');
    flatTerm(quad.o, 'rdfxml');
  }
  const table = createQNameTable(mergePrefixes(prefixes));
  const lines: string[] = [];
  for (const group of groupQuads(ordered)) {
    const attribute = subjectAttribute(group);
    lines.push(`  <rdf:Description ${attribute}>`);
    for (const predicateGroup of group.predicates) {
      const predicateTerm = flatTerm(predicateGroup.predicate, 'rdfxml');
      if (predicateTerm.kind !== 'iri') {
        throw new ExportError('invalid-input', 'an RDF/XML predicate must be an IRI');
      }
      const predicate = table.qname(predicateTerm.value);
      for (const object of predicateGroup.objects) {
        const flat = flatTerm(object, 'rdfxml');
        if (flat.kind === 'iri') {
          lines.push(`    <${predicate.text} rdf:resource="${xmlEscape(flat.value)}"/>`);
        } else if (flat.kind === 'blank') {
          lines.push(`    <${predicate.text} rdf:nodeID="${xmlEscape(xmlLabel(flat.label))}"/>`);
        } else if (flat.language !== undefined) {
          lines.push(
            `    <${predicate.text} xml:lang="${xmlEscape(flat.language)}">${xmlEscape(flat.value)}</${predicate.text}>`,
          );
        } else if (flat.datatype !== XSD_STRING) {
          lines.push(
            `    <${predicate.text} rdf:datatype="${xmlEscape(flat.datatype)}">${xmlEscape(flat.value)}</${predicate.text}>`,
          );
        } else {
          lines.push(`    <${predicate.text}>${xmlEscape(flat.value)}</${predicate.text}>`);
        }
      }
    }
    lines.push('  </rdf:Description>');
  }
  const root =
    lines.length === 0 ? `<rdf:RDF xmlns:rdf="${RDF}"/>` : `<rdf:RDF ${table.declarations()}>`;
  const body = lines.length === 0 ? root : `${root}\n${lines.join('\n')}\n</rdf:RDF>`;
  return `<?xml version="1.0" encoding="utf-8"?>\n${body}\n`;
}

export const rdfxmlExporter: Exporter = {
  format: 'rdfxml',
  render(input, options) {
    const graph = asGraph(input, 'rdfxml');
    const text = rdfxmlDocument(graph.quads, options.prefixes ?? graph.prefixes);
    return { files: { 'output.rdf': text }, entry: 'output.rdf', text };
  },
};
