/**
 * JSON-LD 1.1, expanded form.
 *
 * The expanded form is the one a producer can write without inventing a context: every property is
 * an absolute IRI, every value is an object carrying `@value` with `@language` or `@type` where
 * the term needs one, and `rdf:type` becomes `@type`. A named graph is a node object with `@id`
 * and `@graph`; the default graph's nodes sit at the top level.
 *
 * Distinct terms stay distinct: `"1"^^xsd:integer` keeps its `@type` instead of a bare JSON number,
 * and a blank node's `_:` identifier keeps its label. The alternative (compacting numbers and
 * dropping the datatype) would make a JSON-LD reader unable to recover the exact RDF term.
 */

import {
  canonicalQuads,
  codePointCompare,
  type Iri,
  type Quad,
  type Term,
} from '@agentix-e/cortex-core/ontology';
import { ExportError, type Exporter } from '../model.js';
import { asGraph } from '../guards.js';
import { RDF_TYPE, blankTerm, flatTerm, groupQuads } from '../terms.js';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

type JsonObject = Record<string, unknown>;

function nodeId(term: Term, role: string): string {
  const flat = flatTerm(term, 'jsonld');
  if (flat.kind === 'iri') return flat.value;
  if (flat.kind === 'blank') return blankTerm(flat);
  throw new ExportError('invalid-input', `a JSON-LD ${role} cannot be a literal`);
}

function objectValue(term: Term): JsonObject {
  const flat = flatTerm(term, 'jsonld');
  switch (flat.kind) {
    case 'iri':
      return { '@id': flat.value };
    case 'blank':
      return { '@id': blankTerm(flat) };
    case 'literal': {
      if (flat.language !== undefined) return { '@value': flat.value, '@language': flat.language };
      if (flat.datatype === XSD_STRING) return { '@value': flat.value };
      return { '@value': flat.value, '@type': flat.datatype };
    }
  }
}

function nodeObjects(quads: readonly Quad[]): JsonObject[] {
  const nodes: JsonObject[] = [];
  for (const group of groupQuads(quads)) {
    const node: JsonObject = { '@id': nodeId(group.subject, 'subject') };
    const types: string[] = [];
    const properties: [string, JsonObject[]][] = [];
    for (const predicateGroup of group.predicates) {
      const predicate = flatTerm(predicateGroup.predicate, 'jsonld');
      if (predicate.kind !== 'iri') {
        throw new ExportError('invalid-input', 'a JSON-LD property key must be an IRI');
      }
      if (
        predicate.value === RDF_TYPE &&
        predicateGroup.objects.every((object): object is Iri => object.kind === 'iri')
      ) {
        for (const object of predicateGroup.objects) types.push(object.value);
        continue;
      }
      properties.push([
        predicate.value,
        predicateGroup.objects.map((object) => objectValue(object)),
      ]);
    }
    if (types.length > 0) node['@type'] = types;
    for (const [key, values] of properties) node[key] = values;
    nodes.push(node);
  }
  return nodes;
}

/** The expanded JSON-LD document for a graph plus its named graphs. */
export function jsonldDocument(
  quads: readonly Quad[],
  graphs: readonly { name: string; quads: readonly Quad[] }[],
): string {
  const ordered = canonicalQuads(quads);
  const top: JsonObject[] = nodeObjects(ordered);
  const named = [...graphs].sort((a, b) => codePointCompare(a.name, b.name));
  for (const graph of named) {
    top.push({ '@id': graph.name, '@graph': nodeObjects(canonicalQuads(graph.quads)) });
  }
  return `${JSON.stringify(top, null, 2)}\n`;
}

export const jsonldExporter: Exporter = {
  format: 'jsonld',
  render(input) {
    const graph = asGraph(input, 'jsonld');
    const text = jsonldDocument(graph.quads, graph.graphs ?? []);
    return { files: { 'output.jsonld': text }, entry: 'output.jsonld', text };
  },
};
