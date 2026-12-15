/**
 * Named-graph folding: provenance is returned, and the refuse policy refuses by name.
 *
 * The dangerous failure in a fold is not a wrong triple; it is a graph component that disappears
 * without a field saying so. Every test here asserts either the exact provenance of a fold or the
 * named refusal that prevented one, plus the two determinism properties the layer inherits from
 * `fingerprintQuads`: reversed input is the same reading, and identical triples from different
 * graphs collapse in the output while their source counts survive in provenance.
 */

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_GRAPH_KEY,
  NAMED_GRAPH_REFUSAL_REASON,
  foldNamedGraphs,
  type GraphQuad,
} from '../index.js';
import { canonicalQuads, fingerprintQuads, iri, literal, termKey, type Quad } from '../terms.js';

const EX = 'https://example.test/';
const A = iri(`${EX}a`);
const B = iri(`${EX}b`);
const P = iri(`${EX}p`);
const TYPE = iri(`${EX}type`);
const DEFAULT_IRI = iri(`${EX}default`);
const INFERRED = iri(`${EX}inferred`);

const BASE: readonly GraphQuad[] = [
  { s: A, p: P, o: B },
  { s: A, p: TYPE, o: B, g: null },
  { s: A, p: P, o: B, g: DEFAULT_IRI },
  { s: B, p: P, o: A, g: INFERRED },
];

describe('foldNamedGraphs', () => {
  it('folds every graph onto one canonical triple set and reports provenance', () => {
    const reading = foldNamedGraphs(BASE);
    expect(reading.refused).toBe(false);
    if (reading.refused) return;
    const triples: readonly Quad[] = [
      { s: A, p: P, o: B },
      { s: A, p: TYPE, o: B },
      { s: B, p: P, o: A },
    ];
    expect(reading.triples).toEqual(canonicalQuads(triples));
    expect(reading.triples).toHaveLength(3);
    const provenance = reading.provenance;
    expect(provenance.policy).toBe('default-graph');
    expect(provenance.graphs).toEqual(
      [DEFAULT_GRAPH_KEY, termKey(DEFAULT_IRI), termKey(INFERRED)].sort(),
    );
    expect(provenance.counts).toEqual({
      '@default': 2,
      [termKey(DEFAULT_IRI)]: 1,
      [termKey(INFERRED)]: 1,
    });
    expect(provenance.fingerprint).toBe(fingerprintQuads(triples));
  });

  it('is identical for reversed input and returns frozen values', () => {
    const forward = foldNamedGraphs(BASE);
    const backward = foldNamedGraphs([...BASE].reverse());
    expect(backward).toEqual(forward);
    if (forward.refused) return;
    expect(Object.isFrozen(forward)).toBe(true);
    expect(Object.isFrozen(forward.triples)).toBe(true);
    expect(Object.isFrozen(forward.provenance)).toBe(true);
    expect(Object.isFrozen(forward.provenance.graphs)).toBe(true);
    expect(Object.isFrozen(forward.provenance.counts)).toBe(true);
  });

  it('refuses any non-default graph by name when policy is refuse', () => {
    const reading = foldNamedGraphs(BASE, 'refuse');
    expect(reading.refused).toBe(true);
    if (!reading.refused) return;
    expect(reading.reason).toBe(NAMED_GRAPH_REFUSAL_REASON);
    expect(reading.graphs).toEqual(
      [DEFAULT_GRAPH_KEY, termKey(DEFAULT_IRI), termKey(INFERRED)].sort(),
    );
    expect(Object.isFrozen(reading)).toBe(true);
  });

  it('accepts default-only input under refuse and echoes the policy', () => {
    const defOnly: readonly GraphQuad[] = [
      { s: A, p: P, o: B },
      { s: A, p: TYPE, o: literal('x') },
    ];
    const reading = foldNamedGraphs(defOnly, 'refuse');
    expect(reading.refused).toBe(false);
    if (reading.refused) return;
    expect(reading.provenance.policy).toBe('refuse');
    expect(reading.provenance.graphs).toEqual([DEFAULT_GRAPH_KEY]);
    expect(reading.provenance.counts).toEqual({ [DEFAULT_GRAPH_KEY]: 2 });
    expect(reading.triples).toHaveLength(2);
  });

  it('keys a blank graph component distinctly and handles an empty input', () => {
    const blankGraph = foldNamedGraphs([{ s: A, p: P, o: B, g: { kind: 'blank', label: 'g1' } }]);
    expect(blankGraph.refused).toBe(false);
    if (blankGraph.refused) return;
    expect(blankGraph.provenance.graphs).toEqual(['B_:g1']);

    const empty = foldNamedGraphs([]);
    expect(empty.refused).toBe(false);
    if (empty.refused) return;
    expect(empty.triples).toEqual([]);
    expect(empty.provenance.graphs).toEqual([]);
    expect(empty.provenance.counts).toEqual({});
    expect(empty.provenance.fingerprint).toHaveLength(64);
  });

  it('deduplicates folded triples while keeping both source graphs in counts', () => {
    const reading = foldNamedGraphs([
      { s: A, p: P, o: B },
      { s: A, p: P, o: B, g: INFERRED },
    ]);
    expect(reading.refused).toBe(false);
    if (reading.refused) return;
    expect(reading.triples).toHaveLength(1);
    expect(reading.provenance.counts).toEqual({
      '@default': 1,
      [termKey(INFERRED)]: 1,
    });
  });
});
