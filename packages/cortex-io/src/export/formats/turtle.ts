/**
 * Turtle and TriG.
 *
 * Both print the same predicate-object lists; TriG adds a block per named graph. The `compact`
 * variant uses the prefix header and literal shorthand, `full` spells every IRI and datatype out —
 * the two variants differ in bytes but not in graph, which is what makes the pair a usable check on
 * the compactor.
 *
 * What is written is a predicate-object list per subject with the canonical order preserved:
 * `subject predicate object, object ;` and a trailing `.`. A graph of RDF 1.1 terms is written
 * byte for byte as RDF 1.1; when a graph carries RDF 1.2 terms (a triple term or a directional
 * language-tagged string) the document announces the version it needs (`@version "1.2" .` or
 * `@version "1.2-basic" .`) and spells those terms out: `<<( s p o )>>` and `"text"@lang--dir`.
 * Writers that keep the RDF 1.1 surface only (SKOS, SHACL, RDF/XML, JSON-LD, OWL) still refuse
 * RDF 1.2 terms through `flatTerm` before anything is emitted.
 */

import { codePointCompare, type Quad, type Term } from '@agentix-e/cortex-core/ontology';
import { mergePrefixes } from '../prefixes.js';
import {
  RDF_TYPE,
  checkSubjectTerm,
  graphLabelTerm,
  groupQuads,
  iriRef,
  rdf12VersionOf,
  shorthand,
  turtlePrefixed,
  turtleTerm,
  type Rdf12Version,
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
  readonly rdf12: boolean;
};

function termOptions(options: TurtleRenderOptions, rdf12: boolean) {
  return {
    iri: options.compact ? (value: string) => turtlePrefixed(value, options.prefixes) : iriRef,
    compactLiterals: options.compact,
    rdf12,
  };
}

/** The predicate-object block for one subject, as lines without a trailing newline. */
function subjectLines(group: SubjectGroup, options: TripleOptions): string[] {
  checkSubjectTerm(group.subject, options.exporter);
  const terms = termOptions(options, options.rdf12);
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
  const visitTerm = (term: Term, skipType: boolean): void => {
    switch (term.kind) {
      case 'iri':
        if (!skipType) visit(term.value);
        return;
      case 'triple':
        visitTerm(term.subject, false);
        visitTerm(term.predicate, false);
        visitTerm(term.object, false);
        return;
      case 'literal':
        if (term.language === undefined && term.datatype !== XSD_STRING) {
          if (!(options.compact && shorthand(term) !== undefined)) visit(term.datatype);
        }
        return;
      default:
        return;
    }
  };
  for (const quad of quads) {
    visitTerm(quad.s, false);
    visitTerm(quad.p, quad.p.kind === 'iri' && quad.p.value === RDF_TYPE);
    visitTerm(quad.o, false);
  }
  return Object.entries(options.prefixes)
    .filter(([name]) => used.has(name))
    .map(([name, namespace]) => ({ name, namespace }));
}

/**
 * The version directive and prefix header: the version first so the announcement precedes every
 * RDF 1.2 term, then the `@prefix` lines the compact variant uses. Empty when neither is needed,
 * which is what keeps an RDF 1.1 document's bytes unchanged.
 */
function documentHeader(quads: readonly Quad[], options: TurtleRenderOptions): string {
  const lines: string[] = [];
  const version: Rdf12Version | undefined = rdf12VersionOf(quads);
  if (version !== undefined) lines.push(`@version "${version}" .`);
  if (options.compact) {
    for (const { name, namespace } of usedPrefixes(quads, options)) {
      lines.push(`@prefix ${name}: ${iriRef(namespace)} .`);
    }
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n\n`;
}

/** A complete Turtle document. */
export function turtleDocument(
  quads: readonly Quad[],
  options: TurtleRenderOptions,
  exporter: string,
): string {
  const rdf12 = rdf12VersionOf(quads) !== undefined;
  return `${documentHeader(quads, options)}${turtleTriples(quads, { ...options, exporter, rdf12 })}`;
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
    const rdf12 = rdf12VersionOf(all) !== undefined;
    for (const quad of [...graph.quads, ...graph.graphs.flatMap((named) => named.quads)]) {
      checkSubjectTerm(quad.s, 'trig');
    }
    let text = documentHeader(all, graph.render);
    const blocks: string[] = [];
    const defaultTriples = turtleTriples(graph.quads, { ...graph.render, exporter: 'trig', rdf12 });
    if (defaultTriples.length > 0) blocks.push(defaultTriples);
    for (const named of sortedGraphs) {
      const body = turtleTriples(named.quads, { ...graph.render, exporter: 'trig', rdf12 });
      const indented = body
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => `  ${line}`)
        .join('\n');
      const name = turtleTerm(graphLabelTerm(named.name), termOptions(graph.render, rdf12), 'trig');
      blocks.push(`${name} {\n${indented}\n}\n`);
    }
    text += blocks.join('\n');
    return { files: { 'output.trig': text }, entry: 'output.trig', text };
  },
};
