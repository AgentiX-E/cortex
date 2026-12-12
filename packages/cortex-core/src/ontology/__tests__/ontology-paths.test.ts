/**
 * Property paths, evaluated as a value.
 *
 * The cases that matter are the ones where a plausible implementation disagrees: `zeroOrMore`
 * against `oneOrMore` on a self-loop, a sequence that revisits a node, and an inverse whose inner
 * path is composite. Those are not corner cases in the suite — `core/path` is eighteen files, and
 * every one of them tests a different one of these distinctions.
 */

import { describe, expect, it } from 'vitest';

import { indexQuads } from '../quad-index.js';
import {
  evaluatePath,
  predicatePath,
  readPath,
  readList,
  renderPath,
  type PropertyPath,
} from '../paths.js';
import { RDF, SH, blankNode, iri, literal, type Quad, type Term } from '../terms.js';

const EX = 'https://example.test/';
const P = iri(`${EX}p`);
const Q = iri(`${EX}q`);
const R = iri(`${EX}r`);
const a = iri(`${EX}a`);
const b = iri(`${EX}b`);
const c = iri(`${EX}c`);
const d = iri(`${EX}d`);

function indexOf(quads: readonly Quad[]) {
  return indexQuads(quads);
}

const values = (result: readonly Term[]): readonly string[] =>
  result.map((term) => (term.kind === 'iri' ? term.value.slice(EX.length) : term.kind));

describe('the six constructors', () => {
  const data: readonly Quad[] = [
    { s: a, p: P, o: b },
    { s: b, p: Q, o: c },
    { s: c, p: P, o: d },
    { s: d, p: P, o: a },
    { s: b, p: R, o: d },
  ];

  it('evaluates a predicate', () => {
    expect(values(evaluatePath(indexOf(data), a, predicatePath(`${EX}p`)))).toEqual(['b']);
  });

  it('evaluates a sequence through each hop', () => {
    const path: PropertyPath = {
      kind: 'sequence',
      paths: [predicatePath(`${EX}p`), predicatePath(`${EX}q`)],
    };
    expect(values(evaluatePath(indexOf(data), a, path))).toEqual(['c']);
  });

  it('evaluates an alternative as the union', () => {
    const path: PropertyPath = {
      kind: 'alternative',
      paths: [predicatePath(`${EX}q`), predicatePath(`${EX}r`)],
    };
    expect(values(evaluatePath(indexOf(data), b, path))).toEqual(['c', 'd']);
  });

  it('evaluates an inverse as the nodes that point here', () => {
    const path: PropertyPath = { kind: 'inverse', path: predicatePath(`${EX}p`) };
    expect(values(evaluatePath(indexOf(data), b, path))).toEqual(['a']);
  });

  it('evaluates an inverse over a composite inner path', () => {
    // The subjects `s` with `s --p--> q` landing on `c`. Testing membership of the target in the
    // inner result is the only definition that stays correct here.
    const path: PropertyPath = {
      kind: 'inverse',
      path: { kind: 'sequence', paths: [predicatePath(`${EX}p`), predicatePath(`${EX}q`)] },
    };
    expect(values(evaluatePath(indexOf(data), c, path))).toEqual(['a']);
  });

  it('includes the start node for zeroOrMore and not for oneOrMore', () => {
    // A chain with no return edge is the case that separates the two: the answers differ by exactly
    // the start node, which is the only thing the two operators differ by.
    const chain: readonly Quad[] = [
      { s: a, p: P, o: b },
      { s: b, p: P, o: c },
      { s: c, p: P, o: d },
    ];
    const zero: PropertyPath = { kind: 'zeroOrMore', path: predicatePath(`${EX}p`) };
    const one: PropertyPath = { kind: 'oneOrMore', path: predicatePath(`${EX}p`) };
    expect(values(evaluatePath(indexOf(chain), a, zero))).toEqual(['a', 'b', 'c', 'd']);
    expect(values(evaluatePath(indexOf(chain), a, one))).toEqual(['b', 'c', 'd']);
  });

  it('returns the start node for oneOrMore exactly when a walk comes back to it', () => {
    const selfLoop: readonly Quad[] = [
      { s: a, p: P, o: a },
      { s: a, p: P, o: b },
    ];
    const one: PropertyPath = { kind: 'oneOrMore', path: predicatePath(`${EX}p`) };
    expect(values(evaluatePath(indexOf(selfLoop), a, one))).toEqual(['a', 'b']);
    // Without the loop the start node is not in the result; seeding the visited set with it — the
    // first version of the evaluator — would return `[]` here and `['b']` above.
    const chain: readonly Quad[] = [{ s: a, p: P, o: b }];
    expect(values(evaluatePath(indexOf(chain), a, one))).toEqual(['b']);
  });

  it('evaluates zeroOrOne as the node plus one hop', () => {
    const path: PropertyPath = { kind: 'zeroOrOne', path: predicatePath(`${EX}p`) };
    expect(values(evaluatePath(indexOf(data), a, path))).toEqual(['a', 'b']);
  });

  it('deduplicates a node reached twice and returns a canonical order', () => {
    const diamond: readonly Quad[] = [
      { s: a, p: P, o: b },
      { s: a, p: P, o: c },
      { s: b, p: Q, o: d },
      { s: c, p: Q, o: d },
    ];
    const path: PropertyPath = {
      kind: 'sequence',
      paths: [predicatePath(`${EX}p`), predicatePath(`${EX}q`)],
    };
    expect(values(evaluatePath(indexOf(diamond), a, path))).toEqual(['d']);
  });

  it('terminates on a cycle', () => {
    const cycle: readonly Quad[] = [
      { s: a, p: P, o: b },
      { s: b, p: P, o: a },
    ];
    const path: PropertyPath = { kind: 'zeroOrMore', path: predicatePath(`${EX}p`) };
    expect(values(evaluatePath(indexOf(cycle), a, path))).toEqual(['a', 'b']);
  });
});

describe('rendering', () => {
  it('renders a predicate as its bare IRI and everything else with a prefix', () => {
    // The asymmetry keeps `resultPath` readable for the ordinary case, which is what every existing
    // consumer reads; a composite path is unambiguous because no namespace starts with `(`.
    expect(renderPath(predicatePath(`${EX}p`))).toBe(`${EX}p`);
    expect(renderPath({ kind: 'inverse', path: predicatePath(`${EX}p`) })).toBe(`(inverse ${EX}p)`);
    expect(
      renderPath({ kind: 'sequence', paths: [predicatePath(`${EX}p`), predicatePath(`${EX}q`)] }),
    ).toBe(`(sequence ${EX}p ${EX}q)`);
    expect(renderPath({ kind: 'zeroOrMore', path: predicatePath(`${EX}p`) })).toBe(
      `(zeroOrMore ${EX}p)`,
    );
  });
});

describe('reading a path from RDF', () => {
  const nil = iri(`${RDF}nil`);

  function list(members: readonly Term[], tag: string): { head: Term; quads: Quad[] } {
    if (members.length === 0) return { head: nil, quads: [] };
    const quads: Quad[] = [];
    let rest: Term = nil;
    for (let at = members.length - 1; at >= 0; at -= 1) {
      const node = blankNode(`${tag}${at}`);
      quads.push({ s: node, p: iri(`${RDF}first`), o: members[at] as Term });
      quads.push({ s: node, p: iri(`${RDF}rest`), o: rest });
      rest = node;
    }
    return { head: rest, quads };
  }

  it('reads a predicate', () => {
    // An IRI in the `sh:path` position is a predicate path, and nothing else: the six composite
    // forms are blank nodes by construction.
    expect(renderPath((readPath(indexOf([]), P) as { path: PropertyPath }).path)).toBe(`${EX}p`);
  });

  it('reads a sequence and an alternative', () => {
    const sequence = list([P, Q], 'seq');
    const read = readPath(indexOf(sequence.quads), sequence.head);
    expect('path' in read && renderPath(read.path)).toBe(`(sequence ${EX}p ${EX}q)`);

    const alternative = list([P, R], 'alt');
    const branch = blankNode('alternative');
    const branchRead = readPath(
      indexOf([
        ...alternative.quads,
        { s: branch, p: iri(`${SH}alternativePath`), o: alternative.head },
      ]),
      branch,
    );
    expect('path' in branchRead && renderPath(branchRead.path)).toBe(`(alternative ${EX}p ${EX}r)`);
  });

  it('reads the four unary forms', () => {
    for (const [property, prefix] of [
      ['inversePath', '(inverse'],
      ['zeroOrMorePath', '(zeroOrMore'],
      ['oneOrMorePath', '(oneOrMore'],
      ['zeroOrOnePath', '(zeroOrOne'],
    ] as const) {
      const node = blankNode(property);
      const read = readPath(indexOf([{ s: node, p: iri(`${SH}${property}`), o: P }]), node);
      expect('path' in read && renderPath(read.path).startsWith(prefix)).toBe(true);
    }
  });

  it('declines a blank node that is none of the six forms', () => {
    const node = blankNode('opaque');
    const read = readPath(indexOf([{ s: node, p: iri(`${EX}something`), o: P }]), node);
    expect('issue' in read && read.issue.kind).toBe('unsupported');
  });

  it('declines a node that carries two path forms', () => {
    const node = blankNode('both');
    const read = readPath(
      indexOf([
        { s: node, p: iri(`${SH}inversePath`), o: P },
        { s: node, p: iri(`${SH}zeroOrMorePath`), o: Q },
      ]),
      node,
    );
    expect('issue' in read && read.issue.kind).toBe('unsupported');
  });

  it('declines a list node with two rdf:first values', () => {
    // The defect `rl.ts` records one layer down: `eq-rep-o` can add a second `rdf:first`, and a
    // reader that takes the first of two silently reads a shorter list.
    const head = blankNode('head');
    const quads: readonly Quad[] = [
      { s: head, p: iri(`${RDF}first`), o: P },
      { s: head, p: iri(`${RDF}first`), o: Q },
      { s: head, p: iri(`${RDF}rest`), o: nil },
    ];
    expect(readList(indexOf(quads), head)).toBeNull();
  });

  it('declines a cyclic list rather than looping', () => {
    const head = blankNode('cycle');
    const quads: readonly Quad[] = [
      { s: head, p: iri(`${RDF}first`), o: P },
      { s: head, p: iri(`${RDF}rest`), o: head },
    ];
    expect(readList(indexOf(quads), head)).toBeNull();
  });

  it('reads an empty list as no members', () => {
    expect(readList(indexOf([]), nil)).toEqual([]);
  });

  it('declines a form that carries more than one value', () => {
    const node = blankNode('twice');
    const read = readPath(
      indexOf([
        { s: node, p: iri(`${SH}inversePath`), o: P },
        { s: node, p: iri(`${SH}inversePath`), o: Q },
      ]),
      node,
    );
    expect(read).toEqual({
      issue: { kind: 'unsupported', detail: 'sh:inversePath needs exactly one value' },
    });
  });

  it('declines an alternative whose value is not a list', () => {
    const node = blankNode('alternative');
    const read = readPath(indexOf([{ s: node, p: iri(`${SH}alternativePath`), o: P }]), node);
    expect(read).toEqual({
      issue: { kind: 'unsupported', detail: 'sh:alternativePath needs a list' },
    });
  });

  it('declines a list node that is malformed where a path member should be', () => {
    const head = blankNode('broken');
    const read = readPath(
      indexOf([
        { s: head, p: iri(`${RDF}first`), o: literal('not a path') },
        { s: head, p: iri(`${RDF}rest`), o: nil },
      ]),
      head,
    );
    // The member's own defect, not a generic "malformed list": a caller fixing the file needs to know
    // which member is wrong.
    expect(read).toEqual({ issue: { kind: 'unsupported', detail: 'a literal cannot be a path' } });
  });

  it('passes a defect in an alternative branch up', () => {
    const head = blankNode('branch');
    const node = blankNode('alternative');
    const read = readPath(
      indexOf([
        { s: node, p: iri(`${SH}alternativePath`), o: head },
        { s: head, p: iri(`${RDF}first`), o: literal('bad') },
        { s: head, p: iri(`${RDF}rest`), o: nil },
      ]),
      node,
    );
    expect(read).toEqual({ issue: { kind: 'unsupported', detail: 'a literal cannot be a path' } });
  });

  it('passes a defect in an inner path up through the inverse', () => {
    const inner = blankNode('inner');
    const node = blankNode('inverse');
    const read = readPath(
      indexOf([
        { s: node, p: iri(`${SH}inversePath`), o: inner },
        { s: inner, p: iri(`${SH}alternativePath`), o: P },
      ]),
      node,
    );
    expect(read).toEqual({
      issue: { kind: 'unsupported', detail: 'sh:alternativePath needs a list' },
    });
  });

  it('declines a list node whose list structure is malformed', () => {
    // Two `rdf:first` values on one node: `readList` refuses it rather than reading the shorter of
    // the two possible lists, and the path reader reports that refusal as a malformed list.
    const head = blankNode('twice');
    const read = readPath(
      indexOf([
        { s: head, p: iri(`${RDF}first`), o: P },
        { s: head, p: iri(`${RDF}first`), o: Q },
        { s: head, p: iri(`${RDF}rest`), o: nil },
      ]),
      head,
    );
    expect(read).toEqual({
      issue: { kind: 'unsupported', detail: 'malformed rdf:List in a path' },
    });
  });

  it('refuses to recurse past its budget, so a cyclic path terminates', () => {
    // A budget of zero is what the reader sees after 32 nested forms; asking for it directly is the
    // same question without building a deep file.
    expect(readPath(indexOf([]), blankNode('p'), 0)).toEqual({ issue: { kind: 'recursive' } });
    const cyclic: readonly Quad[] = [
      { s: blankNode('p'), p: iri(`${SH}zeroOrMorePath`), o: blankNode('p') },
    ];
    expect(readPath(indexOf(cyclic), blankNode('p'), 4)).toEqual({ issue: { kind: 'recursive' } });
  });

  it('refuses a list longer than the budget rather than returning a prefix', () => {
    const two = list([P, Q], 'pair');
    expect(readList(indexOf(two.quads), two.head, 1)).toBeNull();
    expect(readList(indexOf(two.quads), two.head, 2)).toHaveLength(2);
  });

  it('stops evaluating a path whose recursion never narrows', () => {
    // Depth, not size: a path object that references itself would recurse until the stack gave out,
    // so the evaluator caps depth and returns the empty set.
    // Built mutable and then frozen by the cast: a self-referential `readonly` value cannot be written
    // without one, and the point of the test is that the evaluator survives it.
    const cyclic = { kind: 'sequence' as const, paths: [] as PropertyPath[] };
    cyclic.paths.push(cyclic as unknown as PropertyPath);
    expect(evaluatePath(indexOf([]), a, cyclic as unknown as PropertyPath)).toEqual([]);
    let deep: PropertyPath = predicatePath(`${EX}p`);
    for (let step = 0; step < 70; step += 1) deep = { kind: 'sequence', paths: [deep] };
    expect(evaluatePath(indexOf([]), a, deep)).toEqual([]);
  });
});

describe('a shape path decides the value nodes', () => {
  it('reaches through a sequence to a literal', () => {
    const path: PropertyPath = {
      kind: 'sequence',
      paths: [predicatePath(`${EX}p`), predicatePath(`${EX}q`)],
    };
    const data: readonly Quad[] = [
      { s: a, p: P, o: b },
      { s: b, p: Q, o: literal('deep') },
    ];
    expect(evaluatePath(indexOf(data), a, path)).toEqual([literal('deep')]);
  });
});
