/**
 * Gate 4, shapes: SHACL validation of declared data against a declared shapes graph.
 *
 * ## Why the reader's unread list is part of the gate
 *
 * `validateShapes` never drops a constraint it does not understand: `readShapesGraph` keeps the
 * predicates it skipped in `ignored`, so a caller can tell a report over the whole shapes graph from
 * a report over the part this build reads. That distinction is the gate's hardest question. A shapes
 * graph with a `DASH`-generated `sh:name` beside a real constraint is still a complete
 * validation; a shapes graph whose only constraint is `sh:sparql` is an empty one, and a gate that
 * returned `conforms: true` over it would be louder than it was honest.
 *
 * So the caller names its reading, exactly as it does for truncation in gate 3: `onUnreadShapes`
 * is required, `'report'` returns the report with `unread` beside it and `'refuse'` turns a non-empty
 * list into a named refusal. There is no default here because the two readings answer different
 * questions — "what did this validator find" and "did this shapes graph get checked in full" — and a
 * default would decide the second one without the caller saying so.
 *
 * ## Why the focus census travels with the report
 *
 * A report with `conforms: true` over zero focus nodes and one over a hundred focus nodes are the
 * same boolean and different facts. The kernel already records the focus count per shape; keeping
 * the report verbatim means the gate does not summarise it away. A reviewer reading a pass can see
 * whether any shape was actually entered.
 *
 * ## What this module does not decide
 *
 * It does not read the shapes graph a second way, normalise the report for the W3C comparison, or
 * decide whether a `Warning` is a failure. `validateShapes` owns the conformance rule (any result,
 * not only `Violation`, makes `conforms` false unless the caller narrows it with
 * `conformanceDisallows`), and `normalizeReportForFullCompliance` / `compareReports` own the
 * comparison against the W3C suite's expected reports. Passing `conformanceDisallows` through
 * untouched keeps that authority in the kernel.
 */

import {
  readShapesGraph,
  validateShapes,
  type Quad,
  type ShapeSeverity,
  type ValidationReport,
} from '@agentix-e/cortex-core/ontology';

/**
 * How the gate reads a shapes graph that carries predicates this build does not interpret.
 *
 * `report` validates over the readable part and returns the skipped predicates in `unread`;
 * `refuse` returns a named refusal instead of a report that covers less than the graph declared.
 */
export type UnreadShapeReading = 'report' | 'refuse';

/** The gate's inputs: the two graphs and the caller's reading of unread shape predicates. */
export type ShapeCheckOptions = {
  readonly onUnreadShapes: UnreadShapeReading;
  /** `sh:conformanceDisallows`, passed through to `validateShapes` when the caller narrows it. */
  readonly conformanceDisallows?: readonly ShapeSeverity[];
};

/** A completed shape check: the kernel report, with the skipped predicates beside it. */
export type ShapeCheckAssembly = {
  readonly report: ValidationReport;
  readonly unread: readonly string[];
};

/** Either the report or the named refusal an unread shapes graph produces under `refuse`. */
export type ShapeCheckOutcome =
  | { readonly ok: true; readonly assembly: ShapeCheckAssembly }
  | { readonly ok: false; readonly reason: string };

/** Check declared data against declared shapes, refusing an unread shapes graph under `refuse`. */
export function assembleShapeCheck(
  data: readonly Quad[],
  shapes: readonly Quad[],
  options: ShapeCheckOptions,
): ShapeCheckOutcome {
  const graph = readShapesGraph(shapes);
  if (options.onUnreadShapes === 'refuse' && graph.ignored.length > 0) {
    return {
      ok: false,
      reason: `the shapes graph carries predicates this build does not read: ${graph.ignored.join('; ')}`,
    };
  }
  const narrowed =
    options.conformanceDisallows === undefined
      ? {}
      : { conformanceDisallows: options.conformanceDisallows };
  const report = validateShapes(data, graph, narrowed);
  return { ok: true, assembly: { report, unread: graph.ignored } };
}
