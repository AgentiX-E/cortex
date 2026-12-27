/**
 * Turtle and TriG.
 *
 * Both print the same predicate-object lists; TriG adds a block per named graph. The `compact`
 * variant uses the prefix header and literal shorthand, `full` spells every IRI and datatype out —
 * the two variants differ in bytes but not in graph, which is what makes the pair a usable check on
 * the compactor.
 *
 * What is written is a predicate-object list per subject with the canonical order preserved:
 * `subject predicate object, object ;` and a trailing `.`. Only terms that fit RDF 1.1 are written;
 * a triple term or directional language tag is refused by `flatTerm` before anything is emitted.
 */

import { codePointCompare, type Quad } from '@agentix-e/cortex-core/ontology';
import { mergePrefixes } from '../prefixes.js';
import {
  RDF_TYPE,
  graphLabelTerm,
  groupQuads,
  iriRef,
  shorthand,
  turtlePrefixed,
  turtleTerm,
  type PredicateGroup,
  type SubjectGroup,
} from '../terms.js';
import type { Exporter, ExportInput, PrefixMap, ResolvedOptions } from '../model.js';
import { asGraph } from '../guards.js';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';

/** The predicate-object rendering options shared by Turtle, TriG, SKOS and SHACL. */
export type TurtleRenderOptions = {
  readonly prefixes: PrefixMap;
  readonly compact: boolean;
};

type TripleOptions = TurtleRenderOptions & {
  readonly exporter: string;
};

function termOptions(options: TurtleRenderOptions): {
  iri: (value: string) => string;
  compactLiterals: boolean;
} {
  return {
    iri: options.compact ? (value) => turtlePrefixed(value, options.prefixes) : iriRef,
    compactLiterals: options.compact,
  };
}

/** The predicate-object block for one subject, as lines without a trailing newline. */
function subjectLines(group: SubjectGroup, options: TripleOptions): string[] {
  const terms = termOptions(options);
  const subjectText = turtleTerm(group.subject, terms, options.exporter);
  const lines: string[] = [];
  for (let index = 0; index < group.predicates.length; index += 1) {
    const predicateGroup = group.predicates[index] as PredicateGroup;
    const predicateText =
      predicateGroup.predicate.kind === 'iri' && predicateGroup.predicate.value === RDF_TYPE
        ? 'a'
        : turtleTerm(predicateGroup.predicate, terms, options.exporter);
    const objects = predicateGroup.objects
      .map((object) => turtleTerm(object, terms, options.exporter))
      .join(', ');
    const last = index === group.predicates.length - 1;
    const head = index === 0 ? `${subjectText} ${predicateText}` : `    ; ${predicateText}`;
    lines.push(`${head} ${objects}${last ? ' .' : ''}`);
  }
  return lines;
}

/** The triple lines for a graph, without the prefix header, separated by a final newline each. */
export function turtleTriples(quads: readonly Quad[], options: TripleOptions): string {
  return groupQuads(quads)
    .flatMap((group) => subjectLines(group, options))
    .map((line) => `${line}\n`)
    .join('');
}

function usedPrefixes(
  quads: readonly Quad[],
  options: TurtleRenderOptions,
): { name: string; namespace: string }[] {
  const used = new Set<string>();
  const visit = (value: string): void => {
    const text = turtlePrefixed(value, options.prefixes);
    if (text.startsWith('<')) return;
    used.add(text.slice(0, text.indexOf(':')));
  };
  for (const quad of quads) {
    if (quad.s.kind === 'iri') visit(quad.s.value);
    if (quad.p.kind === 'iri' && quad.p.value !== RDF_TYPE) visit(quad.p.value);
    if (quad.o.kind === 'iri') visit(quad.o.value);
    if (
      quad.o.kind === 'literal' &&
      quad.o.language === undefined &&
      quad.o.datatype !== XSD_STRING
    ) {
      if (!(options.compact && shorthand(quad.o) !== undefined)) visit(quad.o.datatype);
    }
  }
  return Object.entries(options.prefixes)
    .filter(([name]) => used.has(name))
    .map(([name, namespace]) => ({ name, namespace }));
}

function prefixHeader(quads: readonly Quad[], options: TurtleRenderOptions): string {
  if (!options.compact) return '';
  const lines = usedPrefixes(quads, options).map(
    ({ name, namespace }) => `@prefix ${name}: ${iriRef(namespace)} .\n`,
  );
  return lines.length === 0 ? '' : `${lines.join('')}\n`;
}

/** A complete Turtle document. */
export function turtleDocument(
  quads: readonly Quad[],
  options: TurtleRenderOptions,
  exporter: string,
): string {
  return `${prefixHeader(quads, options)}${turtleTriples(quads, { ...options, exporter })}`;
}

function graphOptions(
  input: ExportInput,
  options: ResolvedOptions,
  exporter: string,
): {
  quads: readonly Quad[];
  graphs: readonly { name: string; quads: readonly Quad[] }[];
  render: TurtleRenderOptions;
} {
  const graph = asGraph(input, exporter);
  const prefixes = mergePrefixes(options.prefixes ?? graph.prefixes);
  return {
    quads: graph.quads,
    graphs: graph.graphs ?? [],
    render: { prefixes, compact: options.variant === 'compact' },
  };
}

export const turtleExporter: Exporter = {
  format: 'turtle',
  render(input, options) {
    const graph = graphOptions(input, options, 'turtle');
    const text = turtleDocument(graph.quads, graph.render, 'turtle');
    return { files: { 'output.ttl': text }, entry: 'output.ttl', text };
  },
};

export const trigExporter: Exporter = {
  format: 'trig',
  render(input, options) {
    const graph = graphOptions(input, options, 'trig');
    const all = [...graph.quads, ...graph.graphs.flatMap((named) => named.quads)];
    const sortedGraphs = [...graph.graphs].sort((a, b) => codePointCompare(a.name, b.name));
    let text = prefixHeader(all, graph.render);
    const blocks: string[] = [];
    const defaultTriples = turtleTriples(graph.quads, { ...graph.render, exporter: 'trig' });
    if (defaultTriples.length > 0) blocks.push(defaultTriples);
    for (const named of sortedGraphs) {
      const body = turtleTriples(named.quads, { ...graph.render, exporter: 'trig' });
      const indented = body
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => `  ${line}`)
        .join('\n');
      const name = turtleTerm(graphLabelTerm(named.name), termOptions(graph.render), 'trig');
      blocks.push(`${name} {\n${indented}\n}\n`);
    }
    text += blocks.join('\n');
    return { files: { 'output.trig': text }, entry: 'output.trig', text };
  },
};
