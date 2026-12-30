/**
 * Reading a W3C data-shapes test suite, so that a conformance reading is a test rather than a
 * transcript of one.
 *
 * ## Why this is in the library and not in the tool that prints it
 *
 * The 98 cases were first read by `tools/shacl-conformance.mjs`, and the number it printed was
 * correct and unguarded in the way that matters: `pnpm check` ran it, but no unit test did, so the
 * 1,000 lines of reader it exercised — `readShapesGraph`, `readPath`, `parseNTriples` — sat at 45%
 * coverage while the repository claimed a conformance result. Coverage was the symptom. The cause
 * was that the only code able to read the suite lived outside the package whose code it measured.
 *
 * Moving the reader here makes the suite drivable by a test, which is what turns the reading into
 * something a change can break.
 *
 * ## What it reads
 *
 * A suite is a set of N-Triples files, each containing zero or more `sht:Validate` entries. An
 * entry names an action (`sht:dataGraph`, `sht:shapesGraph`), a result report (`sh:conforms`,
 * `sh:result`) and a label. The action's graphs default to the entry's own file, per the suite's
 * specification, which is why `data`/`shapes` are resolved rather than required.
 *
 * Two rules are shared with the validator on purpose:
 *
 * - `readPath` / `renderPath` define what a `sh:resultPath` means. A second reader could disagree
 *   with the validator about a composite path, and the comparison would then be between two
 *   interpretations rather than between a report and the suite's report.
 * - `readSeverity` / `readComponent` define how an IRI is spelled in a report. Reading an expected
 *   report by a different rule makes a custom severity fail for a reason about the reader.
 */

import { indexQuads, type QuadIndex } from './quad-index.js';
import { iri, termKey, type Quad, type Term } from './terms.js';
import { parseNTriples, type NTriplesOptions } from './ntriples.js';
import { readList, readPath, renderPath } from './paths.js';
import type { QueryPort } from './query-port.js';
import {
  compareReports,
  evaluateStandaloneNodeExpression,
  executeRules,
  readComponent,
  readSeverity,
  readShapesGraph,
  validateShapes,
  type ComplianceVerdict,
  type ShapesGraph,
  type ValidationReport,
  type ValidationResult,
} from './shapes.js';

const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const SH = 'http://www.w3.org/ns/shacl#';
const MF = 'http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#';
const SHT = 'http://www.w3.org/ns/shacl-test#';

/** One converted suite file. The name is fixture-relative and without its extension. */
export type ConformanceFile = { readonly name: string; readonly text: string };

/** One `sht:Validate` entry, with its graphs resolved to fixture-relative names. */
export type ConformanceCase = {
  /** Fixture-relative file name of the entry, which the suite uses as the case's identity. */
  readonly id: string;
  /** The entry's `rdfs:label`, or its file name when it declares none. */
  readonly label: string;
  /** The data graph's fixture-relative name. Defaults to the entry's own file. */
  readonly data: string;
  /** The shapes graph's fixture-relative name. Defaults to the data graph. */
  readonly shapes: string;
  /** The suite's expected report, or `null` when the report could not be read or the case expects a failure. */
  readonly expected: ValidationReport | null;
  /**
   * Whether `mf:result` is `sht:Failure`: the validator must report a failure (a non-empty
   * `ValidationReport.failures`), not a report that happens to disagree.
   */
  readonly expectsFailure: boolean;
  /** Present when the entry is `sht:EvalNodeExpr`: the expression and its expected outcome. */
  readonly nodeExpr?: NodeExprCase;
  /** Present when the entry is `sht:Infer`: the expected inferred triples or failure. */
  readonly infer?: InferCase;
};

/** One `sht:EvalNodeExpr` entry: what to evaluate and the node list the suite expects. */
export type NodeExprCase = {
  readonly expression: Term;
  readonly focusNode?: Term;
  readonly scope: Readonly<Record<string, Term>>;
  readonly ignoreOrder: boolean;
  /** True when `mf:result` is `sht:Failure`: evaluation must fail instead of producing nodes. */
  readonly expectsFailure: boolean;
  /** The expected output nodes, or `null` when the list could not be read. */
  readonly expected: readonly Term[] | null;
};

/** One inferred triple an `sht:Infer` case expects: subject, predicate and object in list order. */
export type InferredTriple = readonly [Term, Term, Term];

/**
 * One `sht:Infer` entry: execute the shapes graph's inference rules against the data graph and
 * compare the inferred triples. `expected` is `null` when the expectation could not be read (the
 * runner reports the case blocked rather than failing it).
 */
export type InferCase = {
  readonly expectsFailure: boolean;
  readonly expected: readonly InferredTriple[] | null;
};

export type ConformanceOutcome =
  | { readonly id: string; readonly kind: 'ran'; readonly verdict: ComplianceVerdict }
  | { readonly id: string; readonly kind: 'blocked'; readonly reason: string };

export type ConformanceReading = {
  readonly cases: number;
  readonly runnable: number;
  readonly partial: number;
  readonly full: number;
  readonly blocked: number;
  readonly outcomes: readonly ConformanceOutcome[];
};

/** Parsed fixture plus the cases it declares, for a caller that wants to inspect before running. */
export type ConformanceSuite = {
  readonly cases: readonly ConformanceCase[];
  readonly graphs: ReadonlyMap<string, readonly Quad[]>;
};

export type ConformanceOptions = {
  /**
   * The absolute IRI the suite's files were converted against.
   *
   * Required because the conversion resolved `<>` and `sht:dataGraph <other-file.ttl>` into absolute
   * IRIs, so the way back to a file name is a prefix strip. A caller that re-parses the original
   * Turtle with its own base passes that base instead.
   */
  readonly base: string;
  readonly ntriples?: NTriplesOptions;
  /**
   * The query port `sh:sparql` and `sh:rule` checks execute through. A suite whose cases use the
   * SPARQL-based constraint component passes one; without it those checks report a failure.
   */
  readonly queryPort?: QueryPort;
};

/** Maps a graph IRI back to the fixture-relative name, or `null` when it points outside the suite. */
function relativeOf(base: string, value: string): string | null {
  if (!value.startsWith(base)) return null;
  return value.slice(base.length).replace(/\.ttl$/, '');
}

function single(index: QuadIndex, node: Term, predicate: string): Term | undefined {
  return index.objectsOf(node, iri(predicate))[0];
}

/**
 * Reads an expected report out of RDF.
 *
 * Returns `null` for anything it cannot read completely, and the reason is then stated by the
 * caller: a half-read expectation compared against a full report fails every case it touches, which
 * looks like a validator defect and is a reader gap.
 */
function readExpected(index: QuadIndex, node: Term): ValidationReport | null {
  const conforms = single(index, node, `${SH}conforms`);
  if (conforms === undefined || conforms.kind !== 'literal') return null;
  if (conforms.value !== 'true' && conforms.value !== 'false') return null;
  const disallows: string[] = [];
  for (const term of index.objectsOf(node, iri(`${SH}conformanceDisallows`))) {
    const severity = readSeverity(term);
    if (severity === undefined) return null;
    disallows.push(severity);
  }
  const results: ValidationResult[] = [];
  for (const resultNode of index.objectsOf(node, iri(`${SH}result`))) {
    const focusNode = single(index, resultNode, `${SH}focusNode`);
    const component = readComponent(single(index, resultNode, `${SH}sourceConstraintComponent`));
    const sourceShape = single(index, resultNode, `${SH}sourceShape`);
    const severity = readSeverity(single(index, resultNode, `${SH}resultSeverity`));
    if (focusNode === undefined || component === undefined) return null;
    if (sourceShape === undefined || severity === undefined) return null;
    const pathTerm = single(index, resultNode, `${SH}resultPath`);
    let resultPath: string | undefined;
    if (pathTerm !== undefined) {
      const read = readPath(index, pathTerm);
      if ('issue' in read) return null;
      resultPath = renderPath(read.path);
    }
    const value = single(index, resultNode, `${SH}value`);
    const message = single(index, resultNode, `${SH}resultMessage`);
    results.push({
      focusNode,
      ...(resultPath === undefined ? {} : { resultPath }),
      sourceConstraintComponent: component,
      sourceShape: termKey(sourceShape),
      severity,
      ...(value === undefined ? {} : { value }),
      ...(message === undefined || message.kind !== 'literal' ? {} : { message: message.value }),
    });
  }
  return {
    conforms: conforms.value === 'true',
    results,
    ...(disallows.length === 0 ? {} : { conformanceDisallows: disallows }),
    focusCensus: {},
  };
}

const SCOPE_PREFIX = `${SHT}scope-`;

/**
 * Reads one `sht:EvalNodeExpr` entry.
 *
 * The action holds the expression, an optional focus node, an optional `sht:ignoreOrder` flag and
 * any number of `sht:scope-*` scope bindings (the variable name is the predicate's local name after
 * `scope-`). The result is either `sht:Failure` or an RDF list of the expected output nodes.
 */
function readNodeExprCase(
  index: QuadIndex,
  entry: Term,
  name: string,
  base: string,
): ConformanceCase | null {
  const action = single(index, entry, `${MF}action`);
  const result = single(index, entry, `${MF}result`);
  if (action === undefined || result === undefined) return null;
  const expression = single(index, action, `${SHT}nodeExpr`);
  if (expression === undefined) return null;
  const focusNode = single(index, action, `${SHT}focusNode`);
  const ignoreOrderTerm = single(index, action, `${SHT}ignoreOrder`);
  const ignoreOrder =
    ignoreOrderTerm !== undefined &&
    ignoreOrderTerm.kind === 'literal' &&
    ignoreOrderTerm.datatype === 'http://www.w3.org/2001/XMLSchema#boolean' &&
    ignoreOrderTerm.value === 'true';
  const scope: Record<string, Term> = {};
  for (const binding of index.match({ s: action })) {
    // NTriples predicates are always IRIs, so the cast is literal rather than a claim about data.
    const predicate = (binding.p as Extract<Term, { kind: 'iri' }>).value;
    if (!predicate.startsWith(SCOPE_PREFIX)) continue;
    scope[predicate.slice(SCOPE_PREFIX.length)] = binding.o;
  }
  const dataTerm = single(index, action, `${SHT}dataGraph`);
  const shapesTerm = single(index, action, `${SHT}shapesGraph`);
  const data =
    dataTerm !== undefined && dataTerm.kind === 'iri'
      ? (relativeOf(base, dataTerm.value) ?? '')
      : name;
  const shapes =
    shapesTerm !== undefined && shapesTerm.kind === 'iri'
      ? (relativeOf(base, shapesTerm.value) ?? '')
      : data;
  const label = single(index, entry, `${RDFS}label`);
  const expectsFailure = result.kind === 'iri' && result.value === `${SHT}Failure`;
  const expected = expectsFailure ? null : readList(index, result);
  return {
    id: name,
    label: label !== undefined && label.kind === 'literal' ? label.value : name,
    data,
    shapes,
    expected: null,
    expectsFailure: false,
    nodeExpr: {
      expression,
      ...(focusNode === undefined ? {} : { focusNode }),
      scope,
      ignoreOrder,
      expectsFailure,
      expected,
    },
  };
}

/**
 * Reads one `sht:Infer` entry (SHACL 1.2 inference rules test suite).
 *
 * `mf:result` is either `sht:Failure`, an RDF list of three-element lists (each an inferred
 * `( s p o )` triple) or an IRI naming another fixture file whose quads are the expected triples.
 * The last form is how a case points at a result graph supplied in a file of its own.
 */
function readInferCase(
  index: QuadIndex,
  entry: Term,
  name: string,
  base: string,
  graphs: ReadonlyMap<string, readonly Quad[]>,
): ConformanceCase | null {
  const action = single(index, entry, `${MF}action`);
  const result = single(index, entry, `${MF}result`);
  if (action === undefined || result === undefined) return null;
  const dataTerm = single(index, action, `${SHT}dataGraph`);
  const shapesTerm = single(index, action, `${SHT}shapesGraph`);
  const data =
    dataTerm !== undefined && dataTerm.kind === 'iri'
      ? (relativeOf(base, dataTerm.value) ?? '')
      : name;
  const shapes =
    shapesTerm !== undefined && shapesTerm.kind === 'iri'
      ? (relativeOf(base, shapesTerm.value) ?? '')
      : data;
  const label = single(index, entry, `${RDFS}label`);
  const expectsFailure = result.kind === 'iri' && result.value === `${SHT}Failure`;
  let expected: InferredTriple[] | null = null;
  if (!expectsFailure) {
    if (result.kind === 'iri' && result.value === `${RDF}nil`) {
      // An empty expected-triple list is written as the empty RDF list.
      expected = [];
    } else if (result.kind === 'iri') {
      const file = relativeOf(base, result.value);
      const graph = file === null ? undefined : graphs.get(file);
      expected =
        graph === undefined ? null : graph.map((quad) => [quad.s, quad.p, quad.o] as const);
    } else if (result.kind !== 'literal') {
      const outer = readList(index, result);
      if (outer !== null) {
        const triples: InferredTriple[] = [];
        let readable = true;
        for (const member of outer) {
          const inner = readList(index, member);
          if (inner === null || inner.length !== 3) {
            readable = false;
            break;
          }
          triples.push([inner[0] as Term, inner[1] as Term, inner[2] as Term]);
        }
        expected = readable ? triples : null;
      }
    }
  }
  return {
    id: name,
    label: label !== undefined && label.kind === 'literal' ? label.value : name,
    data,
    shapes,
    expected: null,
    expectsFailure: false,
    infer: { expectsFailure, expected },
  };
}

/** A triple with one blank-node mapping applied to its three positions. */
function tripleText(triple: InferredTriple, map: ReadonlyMap<string, string>): string {
  const term = (value: Term): string => {
    if (value.kind === 'blank') return `_:${map.get(value.label) ?? value.label}`;
    if (value.kind === 'triple') {
      return `<<( ${term(value.subject)} ${term(value.predicate)} ${term(value.object)} )>>`;
    }
    return termKey(value);
  };
  return `${term(triple[0])} ${term(triple[1])} ${term(triple[2])}`;
}

function blankLabelsOf(triple: InferredTriple, into: Set<string>): void {
  const term = (value: Term): void => {
    if (value.kind === 'blank') into.add(value.label);
    else if (value.kind === 'triple') {
      term(value.subject);
      term(value.object);
    }
  };
  term(triple[0]);
  term(triple[1]);
  term(triple[2]);
}

/**
 * Whether two triple sets are equal up to a renaming of blank nodes.
 *
 * The inference-rules suite compares inferred graphs, and a rule that mints a fresh blank node (a
 * `runOnce` chain head, a chain link) produces a label no expected graph can name. Comparing term
 * keys directly would fail every such case; comparing term counts would pass wrong graphs. So a
 * bijection between the two blank-node sets is searched for by backtracking with the pruning that a
 * triple whose blanks are all mapped must exist in the expected set — exact, and fast on the small
 * graphs a rule test produces.
 */
function inferredMatches(actual: readonly Quad[], expected: readonly InferredTriple[]): boolean {
  const left: InferredTriple[] = actual.map((quad) => [quad.s, quad.p, quad.o] as const);
  const leftKeys = new Set(left.map((triple) => tripleText(triple, new Map())));
  const rightSet = new Set(expected.map((triple) => tripleText(triple, new Map())));
  if (leftKeys.size !== rightSet.size) return false;
  const leftBlanks = new Set<string>();
  const rightBlanks = new Set<string>();
  for (const triple of left) blankLabelsOf(triple, leftBlanks);
  for (const triple of expected) blankLabelsOf(triple, rightBlanks);
  if (leftBlanks.size === 0 && rightBlanks.size === 0) {
    return [...leftKeys].every((key) => rightSet.has(key));
  }
  if (leftBlanks.size !== rightBlanks.size) return false;
  const order = [...leftBlanks].sort();
  const candidates = [...rightBlanks].sort();
  const map = new Map<string, string>();
  const used = new Set<string>();
  const consistent = (): boolean => {
    // A triple is checkable as soon as every blank node it names is mapped.
    for (const triple of left) {
      const labels = new Set<string>();
      blankLabelsOf(triple, labels);
      let assigned = true;
      for (const label of labels) if (!map.has(label)) assigned = false;
      if (!assigned) continue;
      if (!rightSet.has(tripleText(triple, map))) return false;
    }
    return true;
  };
  const assign = (position: number): boolean => {
    if (position === order.length) {
      return [...left].every((triple) => rightSet.has(tripleText(triple, map)));
    }
    const label = order[position] as string;
    for (const candidate of candidates) {
      if (used.has(candidate)) continue;
      used.add(candidate);
      map.set(label, candidate);
      if (consistent() && assign(position + 1)) return true;
      map.delete(label);
      used.delete(candidate);
    }
    return false;
  };
  return assign(0);
}

/**
 * The unsupported inference-rules features a suite case uses, named for the blocked reason.
 *
 * Each entry is a construct of the SHACL 1.2 inference-rules specification this build does not
 * implement. Reporting the case blocked is honest: counting it passed would claim a check that did
 * not happen, and counting it failed would blame the engine for a feature gap rather than a defect.
 */
function inferenceBlockedReason(shapesQuads: readonly Quad[]): string | undefined {
  for (const quad of shapesQuads) {
    if (quad.p.kind !== 'iri') continue;
    if (quad.p.value === `${SH}expectedPredicate`) {
      return 'sh:expectedPredicate derived triples are not implemented';
    }
    if (quad.p.value === `${SH}tempTriple`) {
      return 'sh:tempTriple temporary triples are not implemented';
    }
    if (quad.o.kind === 'iri' && quad.o.value === `${SH}SPARQLRuleTemplate`) {
      return 'sh:SPARQLRuleTemplate rule templates are not implemented';
    }
    if (
      quad.p.value === `${RDFS}subClassOf` &&
      quad.o.kind === 'iri' &&
      quad.o.value === `${SH}Rule`
    ) {
      return 'sh:SPARQLRuleTemplate rule templates are not implemented';
    }
  }
  for (const quad of shapesQuads) {
    if (quad.o.kind !== 'literal') continue;
    if (quad.o.value.includes('tempTriple')) {
      return 'sh:tempTriple temporary triples are not implemented';
    }
    if (quad.o.value.includes('urn:graph:base')) {
      return 'the urn:graph:base named graph is not implemented';
    }
  }
  return undefined;
}

function runInferCase(
  testCase: ConformanceCase,
  infer: InferCase,
  dataQuads: readonly Quad[],
  shapesQuads: readonly Quad[],
  options: ConformanceOptions,
): ConformanceOutcome {
  const blocked = inferenceBlockedReason(shapesQuads);
  if (blocked !== undefined) return { id: testCase.id, kind: 'blocked', reason: blocked };
  const shapesGraph = readShapesGraph(shapesQuads);
  if (shapesGraph.ignored.length > 0) {
    return { id: testCase.id, kind: 'blocked', reason: shapesGraph.ignored.join('; ') };
  }
  if (infer.expected === null && !infer.expectsFailure) {
    return {
      id: testCase.id,
      kind: 'blocked',
      reason: 'the expected inference result could not be read',
    };
  }
  const execution = executeRules(dataQuads, shapesGraph, {
    ...(options.queryPort === undefined ? {} : { queryPort: options.queryPort }),
  });
  if (infer.expectsFailure) {
    const failed = execution.failures.length > 0;
    return {
      id: testCase.id,
      kind: 'ran',
      verdict: {
        partial: failed,
        full: failed,
        missing: failed ? [] : ['the rules engine did not signal a failure'],
        unexpected: [],
      },
    };
  }
  if (execution.failures.length > 0) {
    return {
      id: testCase.id,
      kind: 'ran',
      verdict: {
        partial: false,
        full: false,
        missing: execution.failures.map((failure) => `failure: ${failure}`),
        unexpected: [],
      },
    };
  }
  const expected = infer.expected as readonly InferredTriple[];
  const same = inferredMatches(execution.inferred, expected);
  return {
    id: testCase.id,
    kind: 'ran',
    verdict: {
      partial: same,
      full: same,
      missing: same ? [] : ['the inferred triples differ from the expected set'],
      unexpected: same
        ? []
        : [`inferred ${execution.inferred.length}, expected ${expected.length}`],
    },
  };
}

/**
 * Parses the files and collects every `sht:Validate` entry, in fixture-name order.
 *
 * The order is the sorted file name, not the order the caller passed the files: a suite whose
 * reading depended on directory traversal order would print a different list on a different
 * filesystem, and the first difference between two runs would be the listing.
 */
export function readConformanceSuite(
  files: readonly ConformanceFile[],
  options: ConformanceOptions,
): ConformanceSuite {
  const graphs = new Map<string, readonly Quad[]>();
  for (const file of files) {
    const name = file.name.replace(/\.ttl$/, '');
    graphs.set(name, parseNTriples(file.text, { ...options.ntriples, scope: name }));
  }

  const cases: ConformanceCase[] = [];
  for (const name of [...graphs.keys()].sort((left, right) => (left < right ? -1 : 1))) {
    const quads = graphs.get(name) as readonly Quad[];
    const index = indexQuads(quads);
    for (const quadruple of index.match({ p: iri(`${RDF}type`) })) {
      if (quadruple.o.kind !== 'iri') continue;
      if (quadruple.o.value === `${SHT}EvalNodeExpr`) {
        const read = readNodeExprCase(index, quadruple.s, name, options.base);
        if (read !== null) cases.push(read);
        continue;
      }
      if (quadruple.o.value === `${SHT}Infer`) {
        const read = readInferCase(index, quadruple.s, name, options.base, graphs);
        if (read !== null) cases.push(read);
        continue;
      }
      if (quadruple.o.value !== `${SHT}Validate`) continue;
      const entry = quadruple.s;
      const action = single(index, entry, `${MF}action`);
      const result = single(index, entry, `${MF}result`);
      if (action === undefined || result === undefined) continue;
      const dataTerm = single(index, action, `${SHT}dataGraph`);
      const shapesTerm = single(index, action, `${SHT}shapesGraph`);
      // The suite's defaults: the data graph is the entry's own file, and shapes default to data.
      const data =
        dataTerm !== undefined && dataTerm.kind === 'iri'
          ? (relativeOf(options.base, dataTerm.value) ?? '')
          : name;
      const shapes =
        shapesTerm !== undefined && shapesTerm.kind === 'iri'
          ? (relativeOf(options.base, shapesTerm.value) ?? '')
          : data;
      const label = single(index, entry, `${RDFS}label`);
      const expectsFailure = result.kind === 'iri' && result.value === `${SHT}Failure`;
      cases.push({
        id: name,
        label: label !== undefined && label.kind === 'literal' ? label.value : name,
        data,
        shapes,
        expected: expectsFailure ? null : readExpected(index, result),
        expectsFailure,
      });
    }
  }
  return { cases, graphs };
}

function nodeKeys(nodes: readonly Term[]): readonly string[] {
  return nodes.map(termKey);
}

/** Multiset equality: every term key occurs the same number of times in both lists. */
function sameMultiset(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const counts = new Map<string, number>();
  for (const key of left) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const key of right) {
    const count = counts.get(key);
    if (count === undefined || count === 0) return false;
    counts.set(key, count - 1);
  }
  return true;
}

function runNodeExprCase(
  testCase: ConformanceCase,
  nodeExpr: NodeExprCase,
  dataQuads: readonly Quad[],
  shapesQuads: readonly Quad[],
  options: ConformanceOptions,
): ConformanceOutcome {
  if (nodeExpr.expected === null && !nodeExpr.expectsFailure) {
    return { id: testCase.id, kind: 'blocked', reason: 'the expected node list could not be read' };
  }
  const outcome = evaluateStandaloneNodeExpression({
    expression: nodeExpr.expression,
    data: dataQuads,
    shapes: shapesQuads,
    ...(nodeExpr.focusNode === undefined ? {} : { focusNode: nodeExpr.focusNode }),
    scope: nodeExpr.scope,
    ...(options.queryPort === undefined ? {} : { queryPort: options.queryPort }),
  });
  if (!outcome.ok) {
    if ('blocked' in outcome) {
      return { id: testCase.id, kind: 'blocked', reason: outcome.blocked };
    }
    if (nodeExpr.expectsFailure) {
      return {
        id: testCase.id,
        kind: 'ran',
        verdict: { partial: true, full: true, missing: [], unexpected: [] },
      };
    }
    return {
      id: testCase.id,
      kind: 'ran',
      verdict: {
        partial: false,
        full: false,
        missing: [`the expression failed: ${outcome.failure}`],
        unexpected: [],
      },
    };
  }
  if (nodeExpr.expectsFailure) {
    return {
      id: testCase.id,
      kind: 'ran',
      verdict: {
        partial: false,
        full: false,
        missing: ['the expression produced nodes instead of failing'],
        unexpected: [],
      },
    };
  }
  const expected = nodeExpr.expected as readonly Term[];
  const actual = outcome.nodes;
  if (nodeExpr.ignoreOrder) {
    const same = sameMultiset(nodeKeys(expected), nodeKeys(actual));
    return {
      id: testCase.id,
      kind: 'ran',
      verdict: {
        partial: same,
        full: same,
        missing: same ? [] : [`expected { ${nodeKeys(expected).join(', ')} }`],
        unexpected: same ? [] : [`actual { ${nodeKeys(actual).join(', ')} }`],
      },
    };
  }
  const expectedKeys = nodeKeys(expected);
  const actualKeys = nodeKeys(actual);
  const inOrder =
    expectedKeys.length === actualKeys.length &&
    expectedKeys.every((key, index) => key === actualKeys[index]);
  const sameBag = sameMultiset(expectedKeys, actualKeys);
  return {
    id: testCase.id,
    kind: 'ran',
    verdict: {
      partial: sameBag,
      full: inOrder,
      missing: inOrder ? [] : [`expected order ${expectedKeys.join(', ')}`],
      unexpected: inOrder ? [] : [`actual order ${actualKeys.join(', ')}`],
    },
  };
}

/**
 * Runs every case the suite declares and counts what happened.
 *
 * Three outcomes, and the third is why this exists: a case whose shapes graph names a predicate
 * this build does not interpret is **blocked**, not passed and not failed. Counting it either way
 * would be a lie in one direction or the other — passed claims a check that did not happen, failed
 * blames the validator for a smaller problem than the suite asked.
 */
export function runConformanceSuite(
  files: readonly ConformanceFile[],
  options: ConformanceOptions,
): ConformanceReading {
  const { cases, graphs } = readConformanceSuite(files, options);
  const outcomes: ConformanceOutcome[] = [];
  for (const testCase of cases) {
    const shapesQuads = graphs.get(testCase.shapes);
    const dataQuads = graphs.get(testCase.data);
    if (shapesQuads === undefined || dataQuads === undefined) {
      outcomes.push({
        id: testCase.id,
        kind: 'blocked',
        reason: `graph ${testCase.shapes} or ${testCase.data} is not in the suite`,
      });
      continue;
    }
    if (testCase.nodeExpr !== undefined) {
      outcomes.push(runNodeExprCase(testCase, testCase.nodeExpr, dataQuads, shapesQuads, options));
      continue;
    }
    if (testCase.infer !== undefined) {
      outcomes.push(runInferCase(testCase, testCase.infer, dataQuads, shapesQuads, options));
      continue;
    }
    const shapesGraph: ShapesGraph = readShapesGraph(shapesQuads);
    if (shapesGraph.ignored.length > 0) {
      // One outcome per case, with every reason joined: a case is blocked or it is not, and
      // counting it once per unread predicate would make `cases = runnable + blocked` fail to add
      // up on any shapes graph that names more than one unsupported feature.
      outcomes.push({ id: testCase.id, kind: 'blocked', reason: shapesGraph.ignored.join('; ') });
      continue;
    }
    if (testCase.expected === null && !testCase.expectsFailure) {
      outcomes.push({
        id: testCase.id,
        kind: 'blocked',
        reason: 'the expected report could not be read',
      });
      continue;
    }
    const expected = testCase.expected;
    const actual = validateShapes(dataQuads, shapesGraph, {
      ...(expected?.conformanceDisallows === undefined
        ? {}
        : { conformanceDisallows: expected.conformanceDisallows }),
      ...(options.queryPort === undefined ? {} : { queryPort: options.queryPort }),
    });
    if (expected === null) {
      // A `sht:Failure` case: the validator has met its expectation exactly when it signalled a
      // failure. There is no report to diff, so the verdict is the failure channel's own answer.
      const failed = actual.failures !== undefined && actual.failures.length > 0;
      outcomes.push({
        id: testCase.id,
        kind: 'ran',
        verdict: {
          partial: failed,
          full: failed,
          missing: failed ? [] : ['the validator did not signal a failure'],
          unexpected: [],
        },
      });
      continue;
    }
    outcomes.push({
      id: testCase.id,
      kind: 'ran',
      verdict: compareReports(actual, expected),
    });
  }

  const ran = outcomes.filter((outcome) => outcome.kind === 'ran');
  return {
    cases: cases.length,
    runnable: ran.length,
    partial: ran.filter((outcome) => outcome.verdict.partial).length,
    full: ran.filter((outcome) => outcome.verdict.full).length,
    blocked: outcomes.length - ran.length,
    outcomes,
  };
}
