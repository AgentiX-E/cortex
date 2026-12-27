/**
 * N-Triples and N-Quads.
 *
 * Both are line-oriented and canonical: one statement per line, terms in full IRI form, a literal
 * always quoted with its language tag or datatype spelled out. N-Quads adds the graph name as a
 * fourth term; the default graph's statements keep three terms, so a default-graph quad and its
 * N-Triples line are byte-identical.
 *
 * Order is `canonicalQuads` for the default graph and graph name order for the named graphs, which
 * keeps the bytes deterministic across runs without relying on insertion order.
 */

import { canonicalQuads, codePointCompare, type Quad } from '@agentix-e/cortex-core/ontology';
import { graphLabelTerm, ntTerm } from '../terms.js';
import type { Exporter } from '../model.js';
import { asGraph } from '../guards.js';

function lines(quads: readonly Quad[], graphName?: string): string[] {
  const name = graphName === undefined ? '' : ` ${ntTerm(graphLabelTerm(graphName), 'nquads')}`;
  return canonicalQuads(quads).map(
    (quad) =>
      `${ntTerm(quad.s, 'ntriples')} ${ntTerm(quad.p, 'ntriples')} ${ntTerm(quad.o, 'ntriples')}${name} .`,
  );
}

/** The N-Triples document for a quad list; an empty graph is the empty document. */
export function ntriplesDocument(quads: readonly Quad[]): string {
  const rows = lines(quads);
  return rows.length === 0 ? '' : `${rows.join('\n')}\n`;
}

/** The N-Quads document: default-graph statements, then named graphs sorted by name. */
export function nquadsDocument(
  quads: readonly Quad[],
  graphs: readonly { name: string; quads: readonly Quad[] }[],
): string {
  const rows = lines(quads);
  for (const graph of [...graphs].sort((a, b) => codePointCompare(a.name, b.name))) {
    rows.push(...lines(graph.quads, graph.name));
  }
  return rows.length === 0 ? '' : `${rows.join('\n')}\n`;
}

export const ntriplesExporter: Exporter = {
  format: 'ntriples',
  render(input) {
    const text = ntriplesDocument(asGraph(input, 'ntriples').quads);
    return { files: { 'output.nt': text }, entry: 'output.nt', text };
  },
};

export const nquadsExporter: Exporter = {
  format: 'nquads',
  render(input) {
    const graph = asGraph(input, 'nquads');
    const text = nquadsDocument(graph.quads, graph.graphs ?? []);
    return { files: { 'output.nq': text }, entry: 'output.nq', text };
  },
};
