/**
 * SHACL node shapes, as Turtle.
 *
 * One `sh:NodeShape` per shape, optionally targeting a class (`sh:targetClass`) or a node
 * (`sh:targetNode`), with its property constraints attached through `sh:property` blank nodes
 * derived from (shape, path) content. A `sh:minCount` of zero is never written, matching the
 * projection in `cortex-core`: a zero minimum is the absence of a constraint.
 *
 * A `sh:pattern` string is written as a Turtle literal through the shared escaping, and `sh:path`
 * is always a direct IRI property path; complex paths (sequence, alternative, inverse) are not part
 * of this writer and are not silently approximated.
 */

import { RDF, XSD, blankFrom, literal } from '@agentix-e/cortex-core/ontology';
import type { Quad, Term } from '@agentix-e/cortex-core/ontology';
import type { Exporter, ShaclInput } from '../model.js';
import { asShacl } from '../guards.js';
import { mergePrefixes } from '../prefixes.js';
import { turtleDocument } from './turtle.js';

const SH = 'http://www.w3.org/ns/shacl#';
const RDF_TYPE = `${RDF}type`;

function iri(value: string): Term {
  return { kind: 'iri', value };
}

function integer(value: number): Term {
  return literal(String(value), `${XSD}integer`);
}

/** The quads a SHACL input describes. */
export function shaclQuads(input: ShaclInput): Quad[] {
  const quads: Quad[] = [];
  for (const shape of input.shapes) {
    const s = iri(shape.iri);
    quads.push({ s, p: iri(RDF_TYPE), o: iri(`${SH}NodeShape`) });
    if (shape.targetClass !== undefined)
      quads.push({ s, p: iri(`${SH}targetClass`), o: iri(shape.targetClass) });
    if (shape.targetNode !== undefined)
      quads.push({ s, p: iri(`${SH}targetNode`), o: iri(shape.targetNode) });
    if (shape.nodeKind !== undefined)
      quads.push({ s, p: iri(`${SH}nodeKind`), o: iri(`${SH}${shape.nodeKind}`) });
    for (const property of shape.properties ?? []) {
      const node = blankFrom('sh-prop', shape.iri, property.path);
      quads.push({ s, p: iri(`${SH}property`), o: node });
      quads.push({ s: node, p: iri(`${SH}path`), o: iri(property.path) });
      if (property.name !== undefined)
        quads.push({ s: node, p: iri(`${SH}name`), o: literal(property.name) });
      if (property.datatype !== undefined)
        quads.push({ s: node, p: iri(`${SH}datatype`), o: iri(property.datatype) });
      if (property.classIri !== undefined)
        quads.push({ s: node, p: iri(`${SH}class`), o: iri(property.classIri) });
      if (property.nodeKind !== undefined) {
        quads.push({ s: node, p: iri(`${SH}nodeKind`), o: iri(`${SH}${property.nodeKind}`) });
      }
      if (property.minCount !== undefined && property.minCount > 0) {
        quads.push({ s: node, p: iri(`${SH}minCount`), o: integer(property.minCount) });
      }
      if (property.maxCount !== undefined) {
        quads.push({ s: node, p: iri(`${SH}maxCount`), o: integer(property.maxCount) });
      }
      if (property.pattern !== undefined) {
        quads.push({ s: node, p: iri(`${SH}pattern`), o: literal(property.pattern) });
      }
    }
  }
  return quads;
}

/** The Turtle document for a SHACL input. */
export function shaclDocument(input: ShaclInput): string {
  return turtleDocument(
    shaclQuads(input),
    { prefixes: mergePrefixes(undefined), compact: true },
    'shacl',
  );
}

export const shaclExporter: Exporter = {
  format: 'shacl',
  render(input) {
    const text = shaclDocument(asShacl(input, 'shacl'));
    return { files: { 'output.ttl': text }, entry: 'output.ttl', text };
  },
};
