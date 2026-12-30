/**
 * Gate 4 through the ingestion seam: SHACL validation with the reader's unread predicates kept as a
 * first-class reading, the focus census preserved, and the kernel's severity narrowing passed through.
 *
 * The cases pin the two things a gate can get wrong by being helpful: silently returning `conforms`
 * for a shapes graph it could only partly read, and dropping a focus census so a pass over zero
 * focus nodes looks like a pass over one. Both are properties of the kernel's values; the seam keeps
 * them visible instead of summarising them.
 */

import { describe, expect, it } from 'vitest';

import { termKey, iri, literal } from '@agentix-e/cortex-core/ontology';
import type { Quad } from '@agentix-e/cortex-core/ontology';

import { assembleShapeCheck } from '../assembly/shapes.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const SH = 'http://www.w3.org/ns/shacl#';
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const EX = 'urn:ex:';

const TYPE = iri(`${RDF}type`);
const NODE_SHAPE = iri(`${SH}NodeShape`);
const PERSON = iri(`${EX}Person`);
const ALICE = iri(`${EX}alice`);
const NAME = iri(`${EX}name`);

const SHAPE = iri('urn:shape:Person');
const PROPERTY = iri('urn:shape:PersonName');
const UNUSED = iri('urn:shape:Unused');

const SHAPES: readonly Quad[] = [
  { s: SHAPE, p: TYPE, o: NODE_SHAPE },
  { s: SHAPE, p: iri(`${SH}targetClass`), o: PERSON },
  { s: SHAPE, p: iri(`${SH}property`), o: PROPERTY },
  { s: PROPERTY, p: iri(`${SH}path`), o: NAME },
  { s: PROPERTY, p: iri(`${SH}minCount`), o: literal('1', `${XSD}integer`) },
];

const VIOLATING: readonly Quad[] = [{ s: ALICE, p: TYPE, o: PERSON }];

const CONFORMING: readonly Quad[] = [
  { s: ALICE, p: TYPE, o: PERSON },
  { s: ALICE, p: NAME, o: literal('Alice') },
];

describe('assembleShapeCheck', () => {
  it('reports a conforming instance set with the focus census beside it', () => {
    const outcome = assembleShapeCheck(CONFORMING, SHAPES, { onUnreadShapes: 'report' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { report, unread } = outcome.assembly;
    expect(report.conforms).toBe(true);
    expect(report.results).toEqual([]);
    expect(unread).toEqual([]);
    expect(report.focusCensus).toEqual({ [termKey(SHAPE)]: 1 });
  });

  it('returns the kernel violation with its focus, path, component and source shape', () => {
    const outcome = assembleShapeCheck(VIOLATING, SHAPES, { onUnreadShapes: 'report' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const { report } = outcome.assembly;
    expect(report.conforms).toBe(false);
    expect(report.results).toHaveLength(1);
    const result = report.results[0]!;
    expect(result.focusNode).toEqual(ALICE);
    expect(result.resultPath).toBe(`${EX}name`);
    expect(result.sourceConstraintComponent).toBe('sh:MinCountConstraintComponent');
    expect(result.sourceShape).toBe(termKey(PROPERTY));
    expect(result.severity).toBe('Violation');
  });

  it('keeps unread shape predicates visible under report and refuses them under refuse', () => {
    // A literal is not a valid value of `sh:sparql` (it must be a node holding `sh:select`), so the
    // reader counts that value as unread rather than silently dropping it.
    const withMalformedSparql: readonly Quad[] = [
      ...SHAPES,
      { s: SHAPE, p: iri(`${SH}sparql`), o: literal('SELECT ?this WHERE {}') },
    ];
    const reported = assembleShapeCheck(VIOLATING, withMalformedSparql, {
      onUnreadShapes: 'report',
    });
    expect(reported.ok).toBe(true);
    if (!reported.ok) return;
    // The readable constraint still runs; what changed is that the graph says it was read in part.
    expect(reported.assembly.report.conforms).toBe(false);
    expect(reported.assembly.unread).toHaveLength(1);
    expect(reported.assembly.unread[0]).toContain('sh:sparql');
    expect(reported.assembly.unread[0]).toContain('value is not a node');

    const refused = assembleShapeCheck(VIOLATING, withMalformedSparql, {
      onUnreadShapes: 'refuse',
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.reason).toContain(
      'the shapes graph carries predicates this build does not read',
    );
    expect(refused.reason).toContain('sh:sparql');
  });

  it('fails a well-formed sh:sparql instead of passing when no query engine is bound', () => {
    // The seam's `validateShapes` call has no query port. A constraint that needs one must come
    // back as a named failure over even a conforming graph, because the alternative is reporting
    // conformance over a constraint that never ran.
    const constraint = iri('urn:constraint:sparql');
    const withSparql: readonly Quad[] = [
      ...SHAPES,
      { s: SHAPE, p: iri(`${SH}sparql`), o: constraint },
      {
        s: constraint,
        p: iri(`${SH}select`),
        o: literal('SELECT ?this WHERE { ?this ?p ?o }'),
      },
    ];
    const outcome = assembleShapeCheck(CONFORMING, withSparql, { onUnreadShapes: 'report' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.assembly.unread).toEqual([]);
    expect(outcome.assembly.report.conforms).toBe(false);
    expect(outcome.assembly.report.failures?.[0]).toContain('sh:sparql');
  });

  it('passes the severity narrowing through to conformance without rewriting the report', () => {
    const warned: readonly Quad[] = [
      ...SHAPES,
      { s: PROPERTY, p: iri(`${SH}severity`), o: iri(`${SH}Warning`) },
    ];
    const plain = assembleShapeCheck(VIOLATING, warned, { onUnreadShapes: 'report' });
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.assembly.report.conforms).toBe(false);
    expect(plain.assembly.report.results[0]?.severity).toBe('Warning');
    expect(plain.assembly.report.conformanceDisallows).toBeUndefined();

    const narrowed = assembleShapeCheck(VIOLATING, warned, {
      onUnreadShapes: 'report',
      conformanceDisallows: ['Violation'],
    });
    expect(narrowed.ok).toBe(true);
    if (!narrowed.ok) return;
    expect(narrowed.assembly.report.conforms).toBe(true);
    expect(narrowed.assembly.report.conformanceDisallows).toEqual(['Violation']);
    // The result is still reported: narrowing changed the boolean, not the finding.
    expect(narrowed.assembly.report.results).toHaveLength(1);
  });

  it('counts only shapes that actually ran: an untargeted shape is absent from the census', () => {
    const withUnused: readonly Quad[] = [
      ...SHAPES,
      { s: UNUSED, p: TYPE, o: NODE_SHAPE },
      { s: UNUSED, p: iri(`${SH}property`), o: iri('urn:shape:UnusedProperty') },
      { s: iri('urn:shape:UnusedProperty'), p: iri(`${SH}path`), o: NAME },
      {
        s: iri('urn:shape:UnusedProperty'),
        p: iri(`${SH}minCount`),
        o: literal('1', `${XSD}integer`),
      },
    ];
    const outcome = assembleShapeCheck(VIOLATING, withUnused, { onUnreadShapes: 'report' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(Object.keys(outcome.assembly.report.focusCensus)).toEqual([termKey(SHAPE)]);
  });
});
