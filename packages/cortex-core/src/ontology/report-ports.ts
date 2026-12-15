/**
 * The two directions between the kernel's validation report and a host's violation list.
 *
 * The kernel's `ValidationReport` answers "what did validation find", with three separate accounts
 * that a host report routinely collapses into one number: `results` is the finding list,
 * `focusCensus` is how many focus nodes each shape selected (a shape over zero focus nodes did not
 * pass — it did not run), and `conforms` is `results.length === 0`. A host report typically carries
 * `conforms`, a `violations` list, a `focusCount` (checks executed) and a `scannedCount` (symbols
 * scanned — a number from a different domain entirely).
 *
 * The projection therefore states both accounts instead of equating them. It keeps every field,
 * exposes the shared key space as the exact rows `normalizeReportForFullCompliance` compares
 * (focus, path, component, shape, severity, value joined by `|`), and carries
 * `accountsNotEquated: true` as a literal: a reader cannot mistake `scannedCount` for a shape count,
 * and code that wants to compare a host's symbol count with the kernel's shape count has to say so.
 *
 * `liftReport` is the inverse on the violation list: it recovers the distinct focus keys and the
 * distinct shape keys named by the host's violations, resolved against a `ShapesGraph` so a shape
 * key the graph does not declare is reported as unknown rather than passed off as a check that ran.
 */

import { codePointCompare, termKey } from './terms.js';
import { shapeKeyForRow, type Shape, type ShapesGraph, type ValidationReport } from './shapes.js';

/** One finding in the host's vocabulary, with the kernel's six comparison fields retained. */
export type HostViolation = {
  readonly focusNode: string;
  readonly path: string;
  readonly component: string;
  readonly shape: string;
  readonly severity: string;
  readonly value: string;
  readonly message: string;
};

/**
 * The host-facing report shape.
 *
 * `focusCount` is the number of checks executed (sum of `focusCensus`); `scannedCount` in the
 * projection is the number of shapes the validation scanned (keys of `focusCensus`), which is *not*
 * the host's selected-symbol count. `accountsNotEquated` is a literal `true` so the distinction
 * travels with the value.
 */
export type HostReport = {
  readonly conforms: boolean;
  readonly violations: readonly HostViolation[];
  readonly focusCount: number;
  readonly scannedCount: number;
  readonly accountsNotEquated: true;
};

/** The row key for one projected violation, identical to the kernel's normalised comparison row. */
export function violationRowKey(violation: HostViolation): string {
  return [
    violation.focusNode,
    violation.path,
    violation.component,
    violation.shape,
    violation.severity,
    violation.value,
  ].join('|');
}

/**
 * Project a kernel validation report onto the host's report shape.
 *
 * Violations are ordered by their comparison row, so a report assembled in any order projects to
 * the same value. `scannedCount` is the count of shapes that ran (the keys of `focusCensus`), not
 * the count of data symbols the host scanned; see the module comment.
 */
export function projectReport(report: ValidationReport): HostReport {
  const violations: HostViolation[] = report.results.map((result) =>
    Object.freeze({
      focusNode: termKey(result.focusNode),
      path: result.resultPath ?? '',
      component: result.sourceConstraintComponent,
      shape: shapeKeyForRow(result.sourceShape),
      severity: result.severity,
      value: result.value === undefined ? '' : termKey(result.value),
      message: result.message ?? '',
    }),
  );
  violations.sort((a, b) => codePointCompare(violationRowKey(a), violationRowKey(b)));

  let focusCount = 0;
  const censusKeys = Object.keys(report.focusCensus);
  for (const key of censusKeys) focusCount += report.focusCensus[key] as number;

  return Object.freeze({
    conforms: report.conforms,
    violations: Object.freeze(violations),
    focusCount,
    scannedCount: censusKeys.length,
    accountsNotEquated: true as const,
  });
}

/** What lifting a host report recovers, with shapes the graph did not declare named separately. */
export type LiftedReport = {
  readonly conforms: boolean;
  readonly resultCount: number;
  readonly focusKeys: readonly string[];
  readonly shapeKeys: readonly string[];
  readonly unknownShapes: readonly string[];
};

function collectShapeKeys(shapes: readonly Shape[], out: Set<string>): void {
  for (const shape of shapes) {
    out.add(shapeKeyForRow(shape.id));
    collectShapeKeys(shape.properties, out);
  }
}

/**
 * Lift the violation list back into the kernel's key space.
 *
 * `focusKeys` are the distinct focus keys named by the host's violations; `shapeKeys` are the
 * distinct shape keys that the supplied `ShapesGraph` also declares (including property shapes
 * nested under a node shape); `unknownShapes` are the remainder, which a caller should treat as a
 * refused or stale host report rather than a check the kernel could have run.
 */
export function liftReport(report: HostReport, shapesGraph: ShapesGraph): LiftedReport {
  const declared = new Set<string>();
  collectShapeKeys(shapesGraph.shapes, declared);

  const focus = new Set<string>();
  const shapes = new Set<string>();
  const unknown = new Set<string>();
  for (const violation of report.violations) {
    focus.add(violation.focusNode);
    if (declared.has(violation.shape)) shapes.add(violation.shape);
    else unknown.add(violation.shape);
  }

  return Object.freeze({
    conforms: report.conforms,
    resultCount: report.violations.length,
    focusKeys: Object.freeze([...focus].sort(codePointCompare)),
    shapeKeys: Object.freeze([...shapes].sort(codePointCompare)),
    unknownShapes: Object.freeze([...unknown].sort(codePointCompare)),
  });
}
