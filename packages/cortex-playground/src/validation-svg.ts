/**
 * The SHACL validation report as a server-rendered SVG: one row per `sh:result`, linking its
 * focus node, the constraint component and severity that fired, and the source shape.
 *
 * ## What the picture is
 *
 * The W3C validation report names, for every result, a focus node, a constraint component, a
 * severity, a source shape and (for a property shape) a path. A reader asking "what failed where"
 * reads three columns: which node, which constraint, which shape. The drawing lays those three
 * columns out per result with a connector between them, colouring the result cell by severity, so
 * the report is scannable before the list below it is read. A conforming report draws the
 * conforming verdict instead of an empty frame.
 *
 * ## Severity decides colour, not conformance
 *
 * The kernel's `conforms` is false for any non-debug result, and the drawing prints the kernel's
 * verdict unchanged — including the case where only `Debug` or `Trace` results exist and the
 * kernel still reports conforms. Colour is presentation: a custom severity IRI keeps the neutral
 * cell.
 *
 * ## Caps and honesty
 *
 * At most {@link MAX_REPORT_RESULTS} result rows are drawn. The caption and the description state
 * how many results the report holds and how many the diagram shows, and how many shape predicates
 * the shapes graph declared that this build did not read; a diagram is never presented as the
 * complete report when it is not.
 */

import type { ValidationReading, ValidationResultView } from './validation.js';
import { escapeHtml } from './components.js';
import { fitText, numberText, svgDocument } from './svg.js';

/** The most result rows one report diagram draws. */
export const MAX_REPORT_RESULTS = 20;

const WIDTH = 680;
const PAD = 12;
const VERDICT_Y = 16;
const COLUMN_LABEL_Y = 34;
const TOP = 44;
const ROW = 36;
const BOX_HEIGHT = 22;
const FOCUS_X = 12;
const FOCUS_WIDTH = 150;
const RESULT_X = 204;
const RESULT_WIDTH = 268;
const SHAPE_X = 514;
const SHAPE_WIDTH = 154;

const SEVERITY_CLASS: Readonly<Record<string, string>> = {
  Violation: 'pg-svg-violation',
  Warning: 'pg-svg-warning',
  Info: 'pg-svg-info',
};

/** The projection of one validation reading into the report drawing. */
export type ValidationReportView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly drawn: number;
  readonly total: number;
  readonly truncated: number;
  readonly caption: string;
};

function severityClass(severity: string): string {
  return SEVERITY_CLASS[severity] ?? 'pg-svg-other';
}

function rowSvg(result: ValidationResultView, index: number): string {
  const y = TOP + index * ROW;
  const middle = y + BOX_HEIGHT / 2;
  const focusLabel = escapeHtml(fitText(result.focus, FOCUS_WIDTH - 12));
  const resultLabel = escapeHtml(
    fitText(`${result.component} · ${result.severity}`, RESULT_WIDTH - 12),
  );
  const shapeLabel = escapeHtml(fitText(result.sourceShape, SHAPE_WIDTH - 12));
  return (
    `<g class="pg-svg-row">` +
    `<title>${escapeHtml(`${result.focus} | ${result.component} | ${result.severity} | ${result.sourceShape}`)}</title>` +
    `<line class="pg-svg-edge" x1="${numberText(FOCUS_X + FOCUS_WIDTH)}" y1="${numberText(middle)}" ` +
    `x2="${numberText(RESULT_X)}" y2="${numberText(middle)}"/>` +
    `<line class="pg-svg-edge" x1="${numberText(RESULT_X + RESULT_WIDTH)}" y1="${numberText(middle)}" ` +
    `x2="${numberText(SHAPE_X)}" y2="${numberText(middle)}"/>` +
    `<rect class="pg-svg-box pg-svg-focus" x="${numberText(FOCUS_X)}" y="${numberText(y)}" ` +
    `width="${numberText(FOCUS_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(FOCUS_X + 6)}" y="${numberText(y + 15)}">${focusLabel}</text>` +
    `<rect class="pg-svg-box ${severityClass(result.severity)}" x="${numberText(RESULT_X)}" ` +
    `y="${numberText(y)}" width="${numberText(RESULT_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(RESULT_X + 6)}" y="${numberText(y + 15)}">${resultLabel}</text>` +
    `<rect class="pg-svg-box pg-svg-shape" x="${numberText(SHAPE_X)}" y="${numberText(y)}" ` +
    `width="${numberText(SHAPE_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(SHAPE_X + 6)}" y="${numberText(y + 15)}">${shapeLabel}</text>` +
    '</g>'
  );
}

/**
 * Project one accepted validation reading into the report SVG. A refused reading has no report to
 * draw, which is why the parameter is the accepted half of {@link ValidationReading}.
 */
export function validationReportSvg(
  reading: Extract<ValidationReading, { ok: true }>,
): ValidationReportView {
  const total = reading.results.length;
  const focusNodes = new Set(reading.results.map((result) => result.focus)).size;
  const focusEntered = reading.focusCensus.reduce((sum, row) => sum + row.focus, 0);
  const verdict = reading.conforms
    ? total === 0
      ? 'conforms — no result'
      : `conforms — ${String(total)} non-violating result(s)`
    : `${String(total)} result(s) across ${String(focusNodes)} focus node(s)`;

  const parts: string[] = [
    `<text class="pg-svg-verdict ${reading.conforms ? 'pg-svg-verdict-good' : 'pg-svg-verdict-bad'}" ` +
      `x="${numberText(PAD)}" y="${numberText(VERDICT_Y)}">${escapeHtml(verdict)}</text>`,
  ];
  let height: number;
  let drawn: number;
  let truncated: number;
  if (total === 0) {
    drawn = 0;
    truncated = 0;
    height = 92;
    parts.push(
      `<rect class="pg-svg-box pg-svg-shape" x="${numberText(PAD)}" y="${numberText(TOP)}" ` +
        `width="240" height="24" rx="4"/>`,
      `<text x="${numberText(PAD + 6)}" y="${numberText(TOP + 16)}">conforms — no result</text>`,
      `<text x="${numberText(PAD)}" y="${numberText(TOP + 44)}">` +
        `${escapeHtml(`${String(reading.shapeCount)} shape(s) checked, ${String(focusEntered)} focus node(s) entered`)}` +
        '</text>',
    );
  } else {
    drawn = Math.min(total, MAX_REPORT_RESULTS);
    truncated = total - drawn;
    height = TOP + drawn * ROW + PAD + (truncated > 0 ? 18 : 0);
    parts.push(
      `<text class="pg-svg-header" x="${numberText(FOCUS_X)}" y="${numberText(COLUMN_LABEL_Y)}">focus node</text>`,
      `<text class="pg-svg-header" x="${numberText(RESULT_X)}" y="${numberText(COLUMN_LABEL_Y)}">result</text>`,
      `<text class="pg-svg-header" x="${numberText(SHAPE_X)}" y="${numberText(COLUMN_LABEL_Y)}">source shape</text>`,
    );
    for (let index = 0; index < drawn; index += 1) {
      parts.push(rowSvg(reading.results[index] as ValidationResultView, index));
    }
    if (truncated > 0) {
      parts.push(
        `<text class="pg-svg-header" x="${numberText(PAD)}" y="${numberText(TOP + drawn * ROW + 12)}">` +
          `${escapeHtml(`showing the first ${String(drawn)} of ${String(total)} result(s)`)}</text>`,
      );
    }
  }

  const captionParts = [
    reading.conforms
      ? `Validation report: conforms; ${String(reading.shapeCount)} shape(s) checked.`
      : `Validation report: ${String(total)} result(s) across ${String(focusNodes)} focus node(s); ` +
        `${String(reading.shapeCount)} shape(s) checked.`,
  ];
  if (truncated > 0) {
    captionParts.push(
      `The diagram shows the first ${String(drawn)} of ${String(total)} result(s).`,
    );
  }
  if (reading.ignored.length > 0) {
    captionParts.push(
      `${String(reading.ignored.length)} shape predicate(s) declared by the shapes graph were not read.`,
    );
  }
  if (reading.failures !== undefined && reading.failures.length > 0) {
    captionParts.push(`${String(reading.failures.length)} check(s) could not be executed.`);
  }
  const caption = captionParts.join(' ');

  const svg = svgDocument({
    id: 'shacl-report',
    title: 'SHACL validation report',
    description: caption,
    width: WIDTH,
    height,
    body: parts.join(''),
  });
  return { svg, width: WIDTH, height, drawn, total, truncated, caption };
}
