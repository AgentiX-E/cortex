/**
 * The graph projection: one graph from many logs, and a rebuild that proves it.
 *
 * The capability is "discard and rebuild produces an equal signature", and the sentence is only worth
 * asserting if the *other* half holds too: two logs that describe the same graph must also produce the
 * same signature, and two logs that describe different graphs must not. A signature that were a hash
 * of the log would pass the rebuild test and fail both of those, which is why the page-boundary and
 * order tests below exist rather than the rebuild test alone.
 */

import { describe, expect, it } from 'vitest';

import {
  GRAPH_OP_MEANING,
  extendProjection,
  projectGraph,
  sameProjection,
  type GraphOp,
} from '../graph.js';
import { canonicalQuads, fingerprintQuads, iri, literal, quadKey, type Quad } from '../terms.js';

const A: Quad = { s: iri('http://ex/a'), p: iri('http://ex/p'), o: iri('http://ex/b') };
const B: Quad = { s: iri('http://ex/b'), p: iri('http://ex/p'), o: iri('http://ex/c') };
const C: Quad = { s: iri('http://ex/a'), p: iri('http://ex/q'), o: literal('seven') };

function assert_(quad: Quad): GraphOp {
  return { op: 'assert', quad };
}

function retract(quad: Quad): GraphOp {
  return { op: 'retract', quad };
}

type GraphProjection = ReturnType<typeof projectGraph>;

function rebuild(projection: GraphProjection): GraphProjection {
  return projectGraph(projection.quads.map(assert_));
}

describe('the graph a log describes', () => {
  it('projects an empty log to the empty graph', () => {
    const empty = projectGraph([]);
    expect(empty.size).toBe(0);
    expect(empty.applied).toBe(0);
    expect(empty.quads).toEqual([]);
    expect(empty.signature).toBe(fingerprintQuads([]));
    expect(empty.census).toEqual({ asserted: 0, retracted: 0, redundant: 0 });
  });

  it('names both operations, so a reader of a log knows what each one claims', () => {
    expect(Object.keys(GRAPH_OP_MEANING).sort()).toEqual(['assert', 'retract']);
    expect(GRAPH_OP_MEANING.assert).toContain('in the graph');
    expect(GRAPH_OP_MEANING.retract).toContain('not in the graph');
  });

  it('asserts a quad once, however many times the log says so', () => {
    const once = projectGraph([assert_(A)]);
    const twice = projectGraph([assert_(A), assert_(A)]);
    expect(once.size).toBe(1);
    expect(twice.size).toBe(1);
    expect(twice.signature).toBe(once.signature);
    expect(twice.census).toEqual({ asserted: 1, retracted: 0, redundant: 1 });
    expect(twice.applied).toBe(2);
  });

  it('retracts a quad, and counts a retract of an absent quad as redundant', () => {
    const gone = projectGraph([assert_(A), retract(A)]);
    expect(gone.size).toBe(0);
    expect(gone.signature).toBe(fingerprintQuads([]));
    expect(gone.census).toEqual({ asserted: 1, retracted: 1, redundant: 0 });

    const never = projectGraph([retract(A)]);
    expect(never.size).toBe(0);
    expect(never.census).toEqual({ asserted: 0, retracted: 0, redundant: 1 });
  });

  it('lets the last operation on a quad win, in either direction', () => {
    const back = projectGraph([assert_(A), retract(A), assert_(A)]);
    expect(back.size).toBe(1);
    expect(back.census).toEqual({ asserted: 2, retracted: 1, redundant: 0 });
    expect(back.signature).toBe(projectGraph([assert_(A)]).signature);

    const removed = projectGraph([assert_(A), assert_(A), retract(A)]);
    expect(removed.size).toBe(0);
  });

  it('gives one signature to two logs that describe the same graph in different orders', () => {
    const forward = projectGraph([assert_(A), assert_(B), assert_(C)]);
    const backward = projectGraph([assert_(C), assert_(B), assert_(A)]);
    const shuffled = projectGraph([assert_(B), assert_(A), assert_(C)]);
    expect(forward.signature).toBe(backward.signature);
    expect(forward.signature).toBe(shuffled.signature);
    expect(forward.size).toBe(3);
  });

  it('gives different signatures to graphs that differ by one term', () => {
    const asIri = projectGraph([assert_(A)]);
    const asLiteral: Quad = { s: A.s, p: A.p, o: literal('http://ex/b') };
    expect(projectGraph([assert_(asLiteral)]).signature).not.toBe(asIri.signature);
  });

  it('orders the quads canonically and refuses to hand out a mutable array', () => {
    const projection = projectGraph([assert_(C), assert_(A), assert_(B)]);
    const keys = projection.quads.map(quadKey);
    expect(keys).toEqual([...keys].sort());
    expect(Object.isFrozen(projection.quads)).toBe(true);
    expect(Object.isFrozen(projection.census)).toBe(true);
    expect(projection.quads).toEqual(canonicalQuads([A, B, C]));
  });

  it('projects the same log twice to the same value', () => {
    const log = [assert_(A), assert_(B), retract(A), assert_(C)];
    const first = projectGraph(log);
    const second = projectGraph(log);
    expect(sameProjection(first, second)).toBe(true);
    expect(first.census).toEqual(second.census);
  });

  it('does not mutate its input', () => {
    const log = [assert_(A), retract(B)];
    const before = JSON.stringify(log);
    projectGraph(log);
    expect(JSON.stringify(log)).toBe(before);
  });
});

describe('folding a log in pages', () => {
  const log: readonly GraphOp[] = [
    assert_(A),
    assert_(B),
    assert_(A),
    retract(A),
    assert_(C),
    retract(C),
    assert_(A),
  ];

  it('agrees with one pass at every split point', () => {
    const whole = projectGraph(log);
    for (let cut = 0; cut <= log.length; cut += 1) {
      const folded = extendProjection(projectGraph(log.slice(0, cut)), log.slice(cut));
      expect(sameProjection(folded, whole)).toBe(true);
      expect(folded.applied).toBe(whole.applied);
      expect(folded.census).toEqual(whole.census);
      expect(folded.quads).toEqual(whole.quads);
    }
  });

  it('treats the empty page as the identity', () => {
    const whole = projectGraph(log);
    expect(sameProjection(extendProjection(whole, []), whole)).toBe(true);
    expect(extendProjection(projectGraph([]), log).signature).toBe(whole.signature);
  });

  it('carries a retraction across a page boundary', () => {
    const first = projectGraph([assert_(A)]);
    const second = extendProjection(first, [retract(A)]);
    expect(second.size).toBe(0);
    expect(second.census).toEqual({ asserted: 1, retracted: 1, redundant: 0 });
    expect(second.applied).toBe(2);
  });

  it('does not let a page observe the base after the base was folded further', () => {
    const base = projectGraph([assert_(A)]);
    const page = extendProjection(base, [assert_(B)]);
    const other = extendProjection(base, [retract(A)]);
    expect(base.size).toBe(1);
    expect(page.size).toBe(2);
    expect(other.size).toBe(0);
  });
});

describe('discarding and rebuilding', () => {
  it('reproduces the signature when the projection is thrown away and rebuilt from the log', () => {
    const log = [assert_(A), assert_(B), assert_(C), retract(B)];
    const first = projectGraph(log);
    const second = projectGraph(log);
    expect(sameProjection(first, second)).toBe(true);
    expect(second.signature).toBe(first.signature);
  });

  it('reproduces the signature when the rebuild starts from the projection itself', () => {
    const projection = projectGraph([assert_(A), assert_(B), retract(A), assert_(C)]);
    const rebuilt = rebuild(projection);
    expect(sameProjection(rebuilt, projection)).toBe(true);
    expect(rebuilt.size).toBe(2);
    expect(rebuilt.census).toEqual({ asserted: 2, retracted: 0, redundant: 0 });
  });

  it('reproduces the signature when the projection is rebuilt in pages', () => {
    const projection = projectGraph([assert_(A), assert_(B), assert_(C)]);
    const paged = projection.quads.reduce<GraphProjection>(
      (base, quad) => extendProjection(base, [assert_(quad)]),
      projectGraph([]),
    );
    expect(sameProjection(paged, projection)).toBe(true);
  });

  it('distinguishes projections of different sizes', () => {
    const one = projectGraph([assert_(A)]);
    const two = projectGraph([assert_(A), assert_(B)]);
    expect(sameProjection(one, two)).toBe(false);
    expect(sameProjection(two, one)).toBe(false);
  });
});
