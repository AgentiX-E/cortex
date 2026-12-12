/**
 * SHACL Core, minus the parts that need a SPARQL engine.
 *
 * ## What is implemented, and what is deliberately not
 *
 * Six constraint components: `sh:minCount`, `sh:maxCount`, `sh:datatype`, `sh:nodeKind`,
 * `sh:class` and `sh:in`. Target selection is `sh:targetClass` and `sh:targetSubjectsOf`. That is a
 * *subset*, and the subset is declared in `IMPLEMENTED_COMPONENTS` rather than described in prose,
 * because a conformance claim has to be computable from the artifact.
 *
 * The excluded components — `sh:sparql`, `sh:js`, the property-path family (`sh:inversePath`,
 * `sh:alternativePath`, `sh:zeroOrMorePath`), `sh:node`, `sh:qualifiedValueShape` and the
 * arithmetic range pair — are excluded because each of them needs either a query engine, a script
 * runtime, or a second validation pass with its own recursion budget. Adding them is a change to
 * one table; pretending they are supported is a claim that fails the first W3C case that uses one.
 *
 * ## Why the report is a value and not a rendered string
 *
 * The W3C suite compares reports as graphs, with a normalisation procedure that is easy to get
 * wrong in exactly the way that makes a validator look compliant: `sh:details` nesting must be
 * removed, `sh:resultMessage` must be dropped unless the expected graph contains it, `sh:resultPath`
 * blank-node structures must be cloned per result, and instances must be blank nodes. Those rules
 * exist because the *expected* graph is compared structurally, so any extra predicate fails the
 * comparison.
 *
 * `normalizeReportForFullCompliance` performs that projection on the value: identity becomes the
 * canonical term key, ordering becomes the layer's one comparator, and every field outside the
 * W3C whitelist is dropped by construction (the type has nowhere to put it). The result is a list of
 * canonical rows, comparable per row — no graph-isomorphism engine, and no way for the comparator
 * to agree for the wrong reason.
 *
 * ## The defect a report-shaped validator hides
 *
 * A validator that returns `conforms: true` with no results cannot be distinguished from one that
 * returned `conforms: true` because it selected no focus nodes at all. `focusCensus` records the
 * focus count per shape, so a suite case with a non-empty expected report and a zero census is
 * visible as `noFocus` rather than passing quietly. This is the same defect class as a benchmark
 * row reporting 100% over zero questions.
 */

import { RDF, codePointCompare, type Quad, type Term, termKey } from './terms.js';
import { indexQuads, type QuadIndex } from './quad-index.js';

/** The six components this validator implements. Declared so a claim can be counted. */
export const IMPLEMENTED_COMPONENTS = [
  'sh:MinCountConstraintComponent',
  'sh:MaxCountConstraintComponent',
  'sh:DatatypeConstraintComponent',
  'sh:NodeKindConstraintComponent',
  'sh:ClassConstraintComponent',
  'sh:InConstraintComponent',
] as const;

export type ConstraintComponent = (typeof IMPLEMENTED_COMPONENTS)[number];

export type ShapeSeverity = 'Violation' | 'Warning' | 'Info';

/** One constraint on one predicate. `path` is an IRI value, not a property path expression. */
export type PropertyShape = {
  readonly path: string;
  readonly minCount?: number;
  readonly maxCount?: number;
  readonly datatype?: string;
  readonly nodeKind?: 'iri' | 'literal' | 'blank';
  /** The object must carry `rdf:type classIri` in the same data graph. */
  readonly classIri?: string;
  /** Allowed lexical values: a literal's form, or an IRI's value. */
  readonly in?: readonly string[];
  readonly severity?: ShapeSeverity;
};

/** One node shape: a target selector plus the property constraints applied to each focus node. */
export type NodeShape = {
  readonly id: string;
  readonly targetClass?: string;
  readonly targetSubjectsOf?: string;
  readonly properties: readonly PropertyShape[];
  readonly severity?: ShapeSeverity;
};

export type ShapesGraph = { readonly shapes: readonly NodeShape[] };

export type ValidationResult = {
  readonly focusNode: Term;
  readonly resultPath: string;
  readonly sourceConstraintComponent: ConstraintComponent;
  readonly severity: ShapeSeverity;
  readonly value?: Term;
};

export type ValidationReport = {
  readonly conforms: boolean;
  readonly results: readonly ValidationResult[];
  /** Focus nodes selected per shape id. A report over zero focus nodes is not a pass. */
  readonly focusCensus: Readonly<Record<string, number>>;
};

const DEFAULT_SEVERITY: ShapeSeverity = 'Violation';
const RDF_TYPE = { kind: 'iri', value: `${RDF}type` } as const;

function targetNodes(index: QuadIndex, shape: NodeShape): readonly Term[] {
  const selected = new Map<string, Term>();
  if (shape.targetClass !== undefined) {
    for (const quad of index.match({ p: RDF_TYPE })) {
      if (quad.o.kind === 'iri' && quad.o.value === shape.targetClass)
        selected.set(termKey(quad.s), quad.s);
    }
  }
  if (shape.targetSubjectsOf !== undefined) {
    for (const quad of index.match({ p: { kind: 'iri', value: shape.targetSubjectsOf } })) {
      selected.set(termKey(quad.s), quad.s);
    }
  }
  return [...selected.entries()]
    .sort((a, b) => codePointCompare(a[0], b[0]))
    .map(([, term]) => term);
}

/**
 * The canonical spelling of a result's value, or the empty string when it has none.
 *
 * One helper rather than a ternary in two places: the comparator and the normaliser must agree on
 * what "no value" sorts as, and a second copy of that rule is a second chance to disagree. It also
 * puts the `undefined` arm where a test reaches it -- a minCount result has no value, while a
 * datatype result does -- instead of inside a comparator that only ever sees two results of the same
 * component.
 */
function valueKey(result: ValidationResult): string {
  return result.value === undefined ? '' : termKey(result.value);
}

function compareResults(a: ValidationResult, b: ValidationResult): number {
  const order =
    codePointCompare(termKey(a.focusNode), termKey(b.focusNode)) ||
    codePointCompare(a.resultPath, b.resultPath) ||
    codePointCompare(a.sourceConstraintComponent, b.sourceConstraintComponent) ||
    codePointCompare(a.severity, b.severity);
  if (order !== 0) return order;
  return codePointCompare(valueKey(a), valueKey(b));
}

/**
 * Validates `data` against `shapes`.
 *
 * Pure: the same two values produce the same report, byte for byte, in Node and in a browser. No
 * clock, no environment, no I/O — which is what makes the no-database acceptance path possible at
 * all: a suite of `(data, shapes, expected)` triples is enough to certify the validator.
 */
export function validateShapes(data: readonly Quad[], shapes: ShapesGraph): ValidationReport {
  const index = indexQuads(data);
  const results: ValidationResult[] = [];
  const focusCensus: Record<string, number> = {};
  for (const shape of shapes.shapes) {
    const focus = targetNodes(index, shape);
    focusCensus[shape.id] = focus.length;
    const severity = shape.severity ?? DEFAULT_SEVERITY;
    for (const node of focus) {
      for (const property of shape.properties) {
        const values = index.objectsOf(node, { kind: 'iri', value: property.path });
        const propertySeverity = property.severity ?? severity;
        if (property.minCount !== undefined && values.length < property.minCount) {
          results.push({
            focusNode: node,
            resultPath: property.path,
            sourceConstraintComponent: 'sh:MinCountConstraintComponent',
            severity: propertySeverity,
          });
        }
        if (property.maxCount !== undefined && values.length > property.maxCount) {
          results.push({
            focusNode: node,
            resultPath: property.path,
            sourceConstraintComponent: 'sh:MaxCountConstraintComponent',
            severity: propertySeverity,
          });
        }
        for (const value of values) {
          if (property.datatype !== undefined) {
            const wrong = value.kind !== 'literal' || value.datatype !== property.datatype;
            if (wrong) {
              results.push({
                focusNode: node,
                resultPath: property.path,
                sourceConstraintComponent: 'sh:DatatypeConstraintComponent',
                severity: propertySeverity,
                value,
              });
            }
          }
          if (property.nodeKind !== undefined && value.kind !== property.nodeKind) {
            results.push({
              focusNode: node,
              resultPath: property.path,
              sourceConstraintComponent: 'sh:NodeKindConstraintComponent',
              severity: propertySeverity,
              value,
            });
          }
          if (property.classIri !== undefined) {
            const typed =
              value.kind === 'iri' &&
              index.has({ s: value, p: RDF_TYPE, o: { kind: 'iri', value: property.classIri } });
            if (!typed) {
              results.push({
                focusNode: node,
                resultPath: property.path,
                sourceConstraintComponent: 'sh:ClassConstraintComponent',
                severity: propertySeverity,
                value,
              });
            }
          }
          if (property.in !== undefined) {
            // A blank node has no lexical form: `sh:in` compares RDF terms, and a blank node is
            // equal to nothing but itself. Comparing its label instead would let `_:red` satisfy a
            // list containing `"red"` -- the kind of leniency that turns a constraint into a hint.
            const lexical = value.kind === 'blank' ? null : value.value;
            if (lexical === null || !property.in.includes(lexical)) {
              results.push({
                focusNode: node,
                resultPath: property.path,
                sourceConstraintComponent: 'sh:InConstraintComponent',
                severity: propertySeverity,
                value,
              });
            }
          }
        }
      }
    }
  }
  const ordered = [...results].sort(compareResults);
  return { conforms: ordered.length === 0, results: ordered, focusCensus };
}

/**
 * The W3C comparison projection.
 *
 * A row is `focus|path|component|severity|value`, with `value` empty when the result carries none.
 * The W3C whitelist keeps `sh:resultSeverity`, so severity stays in the row: dropping it would make
 * a warning and a violation compare equal, which is a false pass.
 */
export type NormalizedReport = {
  readonly conforms: boolean;
  readonly rows: readonly string[];
};

export function normalizeReportForFullCompliance(report: ValidationReport): NormalizedReport {
  const rows = report.results
    .map((result) => {
      return `${termKey(result.focusNode)}|${result.resultPath}|${result.sourceConstraintComponent}|${result.severity}|${valueKey(result)}`;
    })
    .sort(codePointCompare);
  return { conforms: report.conforms, rows };
}

/**
 * Partial and full compliance, computed the way the W3C test suite defines them.
 *
 * `partial` compares the boolean. `full` compares the normalised rows as sets: an extra row in the
 * actual report is a failure and so is a missing one, which is the difference between "this
 * validator agrees" and "this validator found the same things".
 */
export type ComplianceVerdict = {
  readonly partial: boolean;
  readonly full: boolean;
  readonly missing: readonly string[];
  readonly unexpected: readonly string[];
};

export function compareReports(
  actual: ValidationReport,
  expected: ValidationReport,
): ComplianceVerdict {
  const left = normalizeReportForFullCompliance(actual);
  const right = normalizeReportForFullCompliance(expected);
  const actualRows = new Set(left.rows);
  const expectedRows = new Set(right.rows);
  const missing = [...expectedRows].filter((row) => !actualRows.has(row)).sort(codePointCompare);
  const unexpected = [...actualRows].filter((row) => !expectedRows.has(row)).sort(codePointCompare);
  return {
    partial: left.conforms === right.conforms,
    full: missing.length === 0 && unexpected.length === 0,
    missing,
    unexpected,
  };
}
