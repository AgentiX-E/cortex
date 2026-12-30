/**
 * SHACL property paths, evaluated as a value.
 *
 * ## Why the path family was excluded before, and why it is not any more
 *
 * The first version of `shapes.ts` supported one path shape — a predicate IRI — and said so in
 * `IMPLEMENTED_COMPONENTS`. The reason was honest: the path family looked like it needed the same
 * machinery as SPARQL property paths, and the module was not going to grow a query engine. It does
 * not. A path is a *value* — six constructors and one recursive evaluator — and the closure
 * operators need a visited set rather than an optimiser. What it does need is a depth budget,
 * because a path can be recursive through blank nodes, and an evaluator without a cap is a stack
 * overflow waiting for the first hostile shapes graph.
 *
 * ## Evaluation order is part of the answer
 *
 * Every evaluator here returns a canonical value: deduplicated by term key and sorted by it. That is
 * not cosmetic. `sh:minCount` depends only on the count, but `sh:lessThan` and `sh:equals` compare
 * sets, `sh:qualifiedValueShape` counts the values that conform, and the suite's expected report is
 * compared as a set of rows. If a path returned values in traversal order, two evaluation
 * strategies would agree on the set and disagree on the sequence, and every fingerprint downstream
 * would differ for no reason a reader could see.
 *
 * ## Cycles, and the one line that separates `zeroOrMore` from `oneOrMore`
 *
 * Both are transitive closures, so a cycle in the data graph makes a naive recursive walk
 * non-terminating. The walk therefore keeps a set of nodes it has *expanded*. `zeroOrMore` seeds
 * the result with the start node; `oneOrMore` does not, and adds the start node only if a non-empty
 * walk returns to it. Seeding `reached` with the start node in both cases — the first version of
 * this file — makes `oneOrMore` return an empty set for a self-loop, which is the case
 * `core/path/oneOrMore-001` is written to catch.
 */

import { RDF, codePointCompare, iri, type Term, termKey } from './terms.js';
import type { QuadIndex } from './quad-index.js';

/** The SHACL namespace. Duplicated here rather than imported to keep the module a leaf. */
const SHACL = 'http://www.w3.org/ns/shacl#';

const RDF_FIRST = `${RDF}first`;
const RDF_REST = `${RDF}rest`;
const RDF_NIL = `${RDF}nil`;

/** The six constructors. A path is never a string: two renderings of one path must compare equal. */
export type PropertyPath =
  | { readonly kind: 'predicate'; readonly iri: string }
  | { readonly kind: 'inverse'; readonly path: PropertyPath }
  | { readonly kind: 'sequence'; readonly paths: readonly PropertyPath[] }
  | { readonly kind: 'alternative'; readonly paths: readonly PropertyPath[] }
  | { readonly kind: 'zeroOrMore'; readonly path: PropertyPath }
  | { readonly kind: 'oneOrMore'; readonly path: PropertyPath }
  | { readonly kind: 'zeroOrOne'; readonly path: PropertyPath };

export function predicatePath(iri: string): PropertyPath {
  return { kind: 'predicate', iri };
}

/**
 * The canonical spelling of a path.
 *
 * A predicate renders as its bare IRI, which is what every caller of this layer already reads as
 * `resultPath`; the composite forms render as parenthesised prefix expressions. The asymmetry is
 * deliberate and safe: an IRI that begins with `(` would be ambiguous, and no real namespace does.
 * This is the *only* renderer — the normaliser and the suite comparator both call it, so a reported
 * path and an expected path can never be rendered by two different rules.
 */
export function renderPath(path: PropertyPath): string {
  switch (path.kind) {
    case 'predicate':
      return path.iri;
    case 'inverse':
      return `(inverse ${renderPath(path.path)})`;
    case 'sequence':
      return `(sequence ${path.paths.map(renderPath).join(' ')})`;
    case 'alternative':
      return `(alternative ${path.paths.map(renderPath).join(' ')})`;
    case 'zeroOrMore':
      return `(zeroOrMore ${renderPath(path.path)})`;
    case 'oneOrMore':
      return `(oneOrMore ${renderPath(path.path)})`;
    case 'zeroOrOne':
      return `(zeroOrOne ${renderPath(path.path)})`;
  }
}

/**
 * The same path in SPARQL 1.1 property-path surface syntax, for `$PATH` substitution in
 * SHACL-SPARQL queries.
 *
 * `<iri>` brackets the predicate IRI so it can never be confused with a prefixed name, and every
 * compound inner path is parenthesised before a postfix or infix operator so precedence is carried
 * by the string rather than by a caller's memory of SPARQL's precedence table. A predicate renders
 * without parentheses, matching every worked example in the SHACL specification (`$this $PATH
 * ?value` with `sh:path ex:germanLabel`).
 */
export function renderSparqlPath(path: PropertyPath): string {
  const atom = (inner: PropertyPath): string =>
    inner.kind === 'predicate' ? `<${inner.iri}>` : `(${renderSparqlPath(inner)})`;
  switch (path.kind) {
    case 'predicate':
      return `<${path.iri}>`;
    case 'inverse':
      return `^${atom(path.path)}`;
    case 'sequence':
      return path.paths.map(atom).join('/');
    case 'alternative':
      return path.paths.map(atom).join('|');
    case 'zeroOrMore':
      return `${atom(path.path)}*`;
    case 'oneOrMore':
      return `${atom(path.path)}+`;
    case 'zeroOrOne':
      return `${atom(path.path)}?`;
  }
}

function canonical(terms: readonly Term[]): readonly Term[] {
  const seen = new Map<string, Term>();
  for (const term of terms) seen.set(termKey(term), term);
  return [...seen.entries()].sort((a, b) => codePointCompare(a[0], b[0])).map(([, term]) => term);
}

function evaluate(
  index: QuadIndex,
  node: Term,
  path: PropertyPath,
  depth: number,
): readonly Term[] {
  if (depth > 64) return [];
  switch (path.kind) {
    case 'predicate':
      return index.objectsOf(node, iri(path.iri));
    case 'inverse': {
      // The subjects `s` for which `s --inner--> node`. Every subject is a candidate, because when
      // the inner path is a sequence or a closure `s` need not have an edge to `node` at all -- the
      // first version tested only the subjects of edges into `node` and returned the empty set for
      // `(inverse (sequence p q))`, which is `core/path/path-complex-002`.
      const target = termKey(node);
      const out: Term[] = [];
      const tried = new Set<string>();
      for (const quad of index.quads) {
        const key = termKey(quad.s);
        if (tried.has(key)) continue;
        tried.add(key);
        const reached = evaluate(index, quad.s, path.path, depth + 1);
        if (reached.some((value) => termKey(value) === target)) out.push(quad.s);
      }
      return canonical(out);
    }
    case 'sequence': {
      let frontier: readonly Term[] = [node];
      for (const step of path.paths) {
        const next: Term[] = [];
        for (const at of frontier) next.push(...evaluate(index, at, step, depth + 1));
        frontier = canonical(next);
        if (frontier.length === 0) break;
      }
      return canonical(frontier);
    }
    case 'alternative': {
      const out: Term[] = [];
      for (const branch of path.paths) out.push(...evaluate(index, node, branch, depth + 1));
      return canonical(out);
    }
    case 'zeroOrOne':
      return canonical([node, ...evaluate(index, node, path.path, depth + 1)]);
    case 'zeroOrMore':
      return closure(index, node, path.path, depth, true);
    case 'oneOrMore':
      return closure(index, node, path.path, depth, false);
  }
}

function closure(
  index: QuadIndex,
  start: Term,
  step: PropertyPath,
  depth: number,
  includeStart: boolean,
): readonly Term[] {
  const produced = new Set<string>();
  const out: Term[] = [];
  if (includeStart) {
    produced.add(termKey(start));
    out.push(start);
  }
  const expanded = new Set<string>();
  let frontier: readonly Term[] = [start];
  while (frontier.length > 0) {
    const next: Term[] = [];
    for (const at of frontier) {
      const atKey = termKey(at);
      if (expanded.has(atKey)) continue;
      expanded.add(atKey);
      for (const value of evaluate(index, at, step, depth + 1)) {
        const key = termKey(value);
        if (!produced.has(key)) {
          produced.add(key);
          out.push(value);
        }
        if (!expanded.has(key)) next.push(value);
      }
    }
    frontier = next;
  }
  return canonical(out);
}

export type PathIssue =
  { readonly kind: 'recursive' } | { readonly kind: 'unsupported'; readonly detail: string };

export type PathRead = { readonly path: PropertyPath } | { readonly issue: PathIssue };

/**
 * The members of a well-formed RDF list, or `null` when the structure is not one.
 *
 * Strict about arity on purpose. `eq-rep-o` in the OWL 2 RL closure can put a second `rdf:first` on
 * a list node, and a reader that took the first of two would silently read a shorter list — the
 * defect `rl.ts` records. Reading `null` here and letting the caller decline the case is the same
 * decision, one layer up.
 */
export function readList(index: QuadIndex, head: Term, limit = 4096): readonly Term[] | null {
  const out: Term[] = [];
  const seen = new Set<string>();
  let cursor: Term = head;
  for (;;) {
    if (cursor.kind === 'iri' && cursor.value === RDF_NIL) return out;
    const key = termKey(cursor);
    if (seen.has(key)) return null;
    seen.add(key);
    // `>=` and not `>`: the check runs before the push, so `>` let one entry past the budget and the
    // parameter meant "limit plus one". A budget that is off by one is worse than no budget, because
    // it is a number a caller would reason about.
    if (out.length >= limit) return null;
    const members = index.objectsOf(cursor, iri(RDF_FIRST));
    const rests = index.objectsOf(cursor, iri(RDF_REST));
    const member = members[0];
    const next = rests[0];
    if (members.length !== 1 || rests.length !== 1 || member === undefined || next === undefined) {
      return null;
    }
    out.push(member);
    cursor = next;
  }
}

/**
 * Reads a path from its RDF form.
 *
 * One reader for both directions: the `sh:path` a shape declares and the `sh:resultPath` an expected
 * report shows are the same structure with the same meaning, so a comparison that used two readers
 * could pass because the two readers agreed on two different interpretations.
 */
export function readPath(index: QuadIndex, node: Term, budget = 32): PathRead {
  if (budget <= 0) return { issue: { kind: 'recursive' } };
  if (node.kind === 'iri') return { path: predicatePath(node.value) };
  if (node.kind === 'literal') {
    return { issue: { kind: 'unsupported', detail: 'a literal cannot be a path' } };
  }
  const firsts = index.objectsOf(node, iri(RDF_FIRST));
  if (firsts.length > 0) {
    const members = readList(index, node);
    if (members === null) {
      return { issue: { kind: 'unsupported', detail: 'malformed rdf:List in a path' } };
    }
    const paths: PropertyPath[] = [];
    for (const member of members) {
      const read = readPath(index, member, budget - 1);
      if ('issue' in read) return read;
      paths.push(read.path);
    }
    return { path: { kind: 'sequence', paths } };
  }

  const forms = [
    ['inversePath', 'inverse'],
    ['alternativePath', 'alternative'],
    ['zeroOrMorePath', 'zeroOrMore'],
    ['oneOrMorePath', 'oneOrMore'],
    ['zeroOrOnePath', 'zeroOrOne'],
  ] as const;
  const present = forms.filter(
    ([property]) => index.objectsOf(node, iri(`${SHACL}${property}`)).length > 0,
  );
  if (present.length !== 1) {
    return {
      issue: {
        kind: 'unsupported',
        detail:
          present.length === 0
            ? 'a blank node that is not one of the six path forms'
            : `a path node with ${present.length} forms: ${present.map(([property]) => property).join(', ')}`,
      },
    };
  }
  const [property, kind] = present[0] as readonly [string, string];
  const values = index.objectsOf(node, iri(`${SHACL}${property}`));
  const value = values[0];
  if (values.length !== 1 || value === undefined) {
    return { issue: { kind: 'unsupported', detail: `sh:${property} needs exactly one value` } };
  }
  if (kind === 'alternative') {
    const branches = readList(index, value);
    if (branches === null) {
      return { issue: { kind: 'unsupported', detail: 'sh:alternativePath needs a list' } };
    }
    const paths: PropertyPath[] = [];
    for (const branch of branches) {
      const read = readPath(index, branch, budget - 1);
      if ('issue' in read) return read;
      paths.push(read.path);
    }
    return { path: { kind: 'alternative', paths } };
  }
  const inner = readPath(index, value, budget - 1);
  if ('issue' in inner) return inner;
  if (kind === 'inverse') return { path: { kind: 'inverse', path: inner.path } };
  if (kind === 'zeroOrMore') return { path: { kind: 'zeroOrMore', path: inner.path } };
  if (kind === 'oneOrMore') return { path: { kind: 'oneOrMore', path: inner.path } };
  return { path: { kind: 'zeroOrOne', path: inner.path } };
}

/** The value nodes of `node` under `path`, canonically ordered. */
export function evaluatePath(index: QuadIndex, node: Term, path: PropertyPath): readonly Term[] {
  return evaluate(index, node, path, 0);
}
