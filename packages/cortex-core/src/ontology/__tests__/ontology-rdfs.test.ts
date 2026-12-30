import { describe, expect, it } from 'vitest';

import { parseNTriples, readShapesGraph, validateShapes } from '../index.js';
import type { Term } from '../terms.js';
import { RDFS_ENTAILMENT, materializeRdfs } from '../rdfs.js';

const EX = 'https://example.test/';
const SH = 'http://www.w3.org/ns/shacl#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function quads(text: string) {
  return parseNTriples(text);
}

function has(
  quads: readonly { s: unknown; p: unknown; o: unknown }[],
  s: string,
  p: string,
  o: string,
): boolean {
  return quads.some((q) => {
    const sub = q.s as { value?: string };
    const pred = q.p as { value?: string };
    const obj = q.o as { value?: string };
    return sub.value === s && pred.value === p && obj.value === o;
  });
}

describe('materializeRdfs', () => {
  it('derives types through subclass, domain and range', () => {
    const closure = materializeRdfs(
      quads(`
        <${EX}Student> <${RDFS}subClassOf> <${EX}Person> .
        <${EX}hasFriend> <${RDFS}domain> <${EX}Person> .
        <${EX}hasFriend> <${RDFS}range> <${EX}Person> .
        <${EX}alice> <${EX}hasFriend> <${EX}bob> .
        <${EX}bob> <${RDF}type> <${EX}Student> .
      `),
    );
    expect(closure.reachedFixpoint).toBe(true);
    expect(has(closure.quads, `${EX}alice`, `${RDF}type`, `${EX}Person`)).toBe(true);
    expect(has(closure.quads, `${EX}bob`, `${RDF}type`, `${EX}Person`)).toBe(true);
    expect(has(closure.quads, `${EX}hasFriend`, `${RDF}type`, `${RDF}Property`)).toBe(true);
  });

  it('propagates subproperty triples and closes transitivity/reflexivity', () => {
    const closure = materializeRdfs(
      quads(`
        <${EX}p> <${RDFS}subPropertyOf> <${EX}q> .
        <${EX}q> <${RDFS}subPropertyOf> <${EX}r> .
        <${EX}A> <${RDFS}subClassOf> <${EX}B> .
        <${EX}B> <${RDFS}subClassOf> <${EX}C> .
        <${EX}A> <${RDF}type> <${RDFS}Class> .
        <${EX}x> <${EX}p> "v" .
      `),
    );
    expect(has(closure.quads, `${EX}x`, `${EX}r`, 'v')).toBe(true);
    expect(has(closure.quads, `${EX}p`, `${RDFS}subPropertyOf`, `${EX}r`)).toBe(true);
    expect(has(closure.quads, `${EX}A`, `${RDFS}subClassOf`, `${EX}C`)).toBe(true);
    expect(has(closure.quads, `${EX}A`, `${RDFS}subClassOf`, `${EX}A`)).toBe(true);
    expect(has(closure.quads, `${EX}p`, `${RDFS}subPropertyOf`, `${EX}p`)).toBe(true);
  });

  it('applies container-membership and datatype rules', () => {
    const closure = materializeRdfs(
      quads(`
        <${EX}memberOf> <${RDF}type> <${RDFS}ContainerMembershipProperty> .
        <${EX}date> <${RDF}type> <${RDFS}Datatype> .
        <${EX}list> <${EX}memberOf> <${EX}a> .
      `),
    );
    expect(has(closure.quads, `${EX}memberOf`, `${RDFS}subPropertyOf`, `${RDFS}member`)).toBe(true);
    expect(has(closure.quads, `${EX}date`, `${RDFS}subClassOf`, `${RDFS}Literal`)).toBe(true);
    expect(has(closure.quads, `${EX}list`, `${RDFS}member`, `${EX}a`)).toBe(true);
  });

  it('never types a literal object and ignores non-IRI predicates', () => {
    const closure = materializeRdfs([
      {
        s: { kind: 'iri', value: `${EX}a` },
        p: { kind: 'iri', value: `${EX}p` },
        o: { kind: 'literal', value: 'x', datatype: `${XSD}string` },
      },
    ]);
    // A literal cannot be a subject of rdf:type, so rdfs4b/rdfs3 contribute nothing for it.
    expect(closure.quads.some((q) => q.s.kind === 'literal')).toBe(false);
    // A literal result is still present as the object of the original triple and typing both ends.
    expect(has(closure.quads, `${EX}a`, `${RDF}type`, `${RDFS}Resource`)).toBe(true);
  });

  it('skips malformed rules whose subject, predicate or class term cannot carry a head', () => {
    const I = (value: string) => ({ kind: 'iri' as const, value });
    const L = (value: string) => ({ kind: 'literal' as const, value, datatype: `${XSD}string` });
    const B = (label: string) => ({ kind: 'blank' as const, label });
    const closure = materializeRdfs([
      // A literal subject: `add` refuses it before it can enter the closure.
      { s: L('lit'), p: I(`${EX}subClassOf`), o: I(`${EX}B`) },
      // A non-IRI predicate: the rule scan stops at the predicate kind.
      { s: I(`${EX}a`), p: B('pred'), o: I(`${EX}o`) },
      // Non-IRI and literal domain/range declarations.
      { s: B('p'), p: I(`${RDFS}domain`), o: I(`${EX}C`) },
      { s: I(`${EX}p2`), p: I(`${RDFS}domain`), o: L('C') },
      { s: I(`${EX}p3`), p: I(`${RDFS}range`), o: L('C') },
      // Literal terms on either side of the subproperty and subclass rules.
      { s: L('p'), p: I(`${RDFS}subPropertyOf`), o: I(`${EX}q`) },
      { s: I(`${EX}p4`), p: I(`${RDFS}subPropertyOf`), o: L('q') },
      { s: I(`${EX}A2`), p: I(`${RDFS}subClassOf`), o: L('B') },
    ]);
    expect(closure.quads.every((quad) => quad.s.kind !== 'literal')).toBe(true);
    expect(closure.reachedFixpoint).toBe(true);
    // None of the malformed axioms may invent an edge: only the copied input lines remain.
    const predicateIs =
      (predicate: string) =>
      (quad: { p: Term }): boolean =>
        quad.p.kind === 'iri' && quad.p.value === predicate;
    const literalSubclass = closure.quads.filter(
      (quad) => predicateIs(`${RDFS}subClassOf`)(quad) && quad.o.kind === 'literal',
    );
    expect(literalSubclass).toHaveLength(1);
    const literalSubproperty = closure.quads.filter(
      (quad) =>
        predicateIs(`${RDFS}subPropertyOf`)(quad) &&
        (quad.s.kind === 'literal' || quad.o.kind === 'literal'),
    );
    // The literal-subject input line never enters the closure; the literal-object line does.
    expect(literalSubproperty).toHaveLength(1);
  });

  it('is deterministic and idempotent on its own output', () => {
    const input = quads(`
      <${EX}A> <${RDFS}subClassOf> <${EX}B> .
      <${EX}a> <${RDF}type> <${EX}A> .
    `);
    const first = materializeRdfs(input);
    const second = materializeRdfs(input);
    expect(second.quads).toEqual(first.quads);
    const again = materializeRdfs(first.quads);
    expect(again.inferred).toBe(0);
  });

  it('reports a truncated closure when the iteration cap is reached', () => {
    // One round builds the chain one step at a time: a cap of 1 cannot finish a chain of 3.
    const closure = materializeRdfs(
      quads(`
        <${EX}A> <${RDFS}subClassOf> <${EX}B> .
        <${EX}B> <${RDFS}subClassOf> <${EX}C> .
        <${EX}C> <${RDFS}subClassOf> <${EX}D> .
      `),
      { maxIterations: 1 },
    );
    expect(closure.reachedFixpoint).toBe(false);
  });
});

describe('sh:entailment in validateShapes', () => {
  const RDF_TYPE = `<${RDF}type>`;

  function shapeGraph(regime: string | undefined): string {
    return [
      ...(regime === undefined ? [] : [`<${EX}shapes> <${SH}entailment> <${regime}> .`]),
      `<${EX}PersonShape> <${RDF}type> <${SH}NodeShape> .`,
      `<${EX}PersonShape> <${SH}targetClass> <${EX}Person> .`,
      `<${EX}PersonShape> <${SH}property> _:p .`,
      `_:p <${SH}path> <${EX}name> .`,
      `_:p <${SH}minCount> "1"^^<${XSD}integer> .`,
    ].join('\n');
  }

  // RDFS entailment closes the data graph over the schema triples it carries; the shapes graph is
  // not part of the data graph, so the subproperty axiom belongs here. SHACL Core already follows
  // `rdfs:subClassOf` for `sh:class` and class targets, so subproperty propagation is the inference
  // that actually changes a report.
  const DATA = parseNTriples(
    [
      `<${EX}bob> ${RDF_TYPE} <${EX}Person> .`,
      `<${EX}bob> <${EX}fullName> "Bob" .`,
      `<${EX}fullName> <${RDFS}subPropertyOf> <${EX}name> .`,
    ].join('\n'),
  );
  const SHAPE_KEY = `I<${EX}PersonShape>`;

  it('applies RDFS entailment before validation, so subproperty values are checked', () => {
    const graph = readShapesGraph(parseNTriples(shapeGraph(RDFS_ENTAILMENT)));
    expect(graph.entailments).toEqual([RDFS_ENTAILMENT]);
    const report = validateShapes(DATA, graph);
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    expect(report.focusCensus[SHAPE_KEY]).toBe(1);
  });

  it('does not infer when no entailment regime is declared', () => {
    const graph = readShapesGraph(parseNTriples(shapeGraph(undefined)));
    const report = validateShapes(DATA, graph);
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0]?.sourceConstraintComponent).toBe('sh:MinCountConstraintComponent');
  });

  it('reports an unsupported entailment regime as a failure, never conforms', () => {
    const graph = readShapesGraph(
      parseNTriples(shapeGraph('http://www.w3.org/ns/entailment/OWL-Direct')),
    );
    const report = validateShapes([], graph);
    expect(report.conforms).toBe(false);
    expect(report.failures).toEqual([
      'sh:entailment regime http://www.w3.org/ns/entailment/OWL-Direct is not supported',
    ]);
  });

  it('accepts Simple as no inference', () => {
    const graph = readShapesGraph(
      parseNTriples(shapeGraph('http://www.w3.org/ns/entailment/Simple')),
    );
    const report = validateShapes([], graph);
    expect(report.conforms).toBe(true);
    expect(report.failures).toBeUndefined();
  });
});
