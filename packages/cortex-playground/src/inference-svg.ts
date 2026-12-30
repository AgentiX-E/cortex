/**
 * The SHACL 1.2 rule derivation as a server-rendered SVG: one row per rule application, linking
 * the rule that fired, its layer·order·pass schedule, the focus node (or global) and the triples
 * the application was the first to add.
 *
 * ## What the picture is
 *
 * The portal's `/infer` page prints the trace as lists: applications, inferred, derived and
 * temporary triples. A reader asking "which rule fired on which focus, and did it add anything"
 * has to cross-reference the rule list with the application list. The drawing puts the four
 * facts of an application on one row with connectors between them, so the derivation reads as a
 * flow instead of a lookup. An application that added nothing keeps its row with a neutral
 * "none" cell: a no-op pass is part of the fixed-point story, not an absence.
 *
 * ## Caps and honesty
 *
 * At most {@link MAX_DERIVATION_ROWS} application rows are drawn. The caption states the full
 * counts (applications, layers, inferred, derived, temporary, failures, unread predicates) and
 * says how many rows the diagram shows when it omits any. A diagram is never presented as the
 * complete trace when it is not.
 */

import { escapeHtml } from './components.js';
import type { InferenceApplicationView, InferenceReading } from './inference.js';
import { fitText, localName, numberText, svgDocument } from './svg.js';

/** The most rule-application rows one derivation diagram draws. */
export const MAX_DERIVATION_ROWS = 16;

const WIDTH = 680;
const PAD = 12;
const VERDICT_Y = 16;
const COLUMN_LABEL_Y = 34;
const TOP = 44;
const ROW = 36;
const BOX_HEIGHT = 22;
const RULE_X = 12;
const RULE_WIDTH = 190;
const SCHEDULE_X = 214;
const SCHEDULE_WIDTH = 120;
const FOCUS_X = 346;
const FOCUS_WIDTH = 150;
const ADDED_X = 508;
const ADDED_WIDTH = 160;

/** The projection of one accepted inference reading into the derivation drawing. */
export type InferenceDiagramView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly drawn: number;
  readonly total: number;
  readonly truncated: number;
  readonly caption: string;
};

function scheduleText(application: InferenceApplicationView): string {
  return `${String(application.layer)}·${String(application.order)}·${
    application.pass === null ? 'once' : String(application.pass)
  }`;
}

function addedText(application: InferenceApplicationView): string {
  const first = application.added[0];
  if (first === undefined) return 'none';
  const extra = application.added.length - 1;
  return extra === 0 ? first : `${first} +${String(extra)}`;
}

function rowSvg(application: InferenceApplicationView, index: number): string {
  const y = TOP + index * ROW;
  const middle = y + BOX_HEIGHT / 2;
  const focus = application.focus ?? 'global';
  const added = application.added;
  const addedClass = added.length === 0 ? 'pg-svg-other' : 'pg-svg-shape';
  const addedLabel = escapeHtml(fitText(addedText(application), ADDED_WIDTH - 12));
  const title = [
    application.rule,
    scheduleText(application),
    focus,
    added.length === 0 ? 'no new triple' : added.join(' ; '),
  ].join(' | ');
  return (
    '<g class="pg-svg-row">' +
    `<title>${escapeHtml(title)}</title>` +
    `<line class="pg-svg-edge" x1="${numberText(RULE_X + RULE_WIDTH)}" y1="${numberText(middle)}" ` +
    `x2="${numberText(SCHEDULE_X)}" y2="${numberText(middle)}"/>` +
    `<line class="pg-svg-edge" x1="${numberText(SCHEDULE_X + SCHEDULE_WIDTH)}" y1="${numberText(middle)}" ` +
    `x2="${numberText(FOCUS_X)}" y2="${numberText(middle)}"/>` +
    `<line class="pg-svg-edge" x1="${numberText(FOCUS_X + FOCUS_WIDTH)}" y1="${numberText(middle)}" ` +
    `x2="${numberText(ADDED_X)}" y2="${numberText(middle)}"/>` +
    `<rect class="pg-svg-box pg-svg-info" x="${numberText(RULE_X)}" y="${numberText(y)}" ` +
    `width="${numberText(RULE_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(RULE_X + 6)}" y="${numberText(y + 15)}">${escapeHtml(fitText(localName(application.rule), RULE_WIDTH - 12))}</text>` +
    `<rect class="pg-svg-box pg-svg-other" x="${numberText(SCHEDULE_X)}" y="${numberText(y)}" ` +
    `width="${numberText(SCHEDULE_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(SCHEDULE_X + 6)}" y="${numberText(y + 15)}">${escapeHtml(fitText(scheduleText(application), SCHEDULE_WIDTH - 12))}</text>` +
    `<rect class="pg-svg-box pg-svg-focus" x="${numberText(FOCUS_X)}" y="${numberText(y)}" ` +
    `width="${numberText(FOCUS_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(FOCUS_X + 6)}" y="${numberText(y + 15)}">${escapeHtml(fitText(focus, FOCUS_WIDTH - 12))}</text>` +
    `<rect class="pg-svg-box ${addedClass}" x="${numberText(ADDED_X)}" y="${numberText(y)}" ` +
    `width="${numberText(ADDED_WIDTH)}" height="${numberText(BOX_HEIGHT)}" rx="4"/>` +
    `<text x="${numberText(ADDED_X + 6)}" y="${numberText(y + 15)}">${addedLabel}</text>` +
    '</g>'
  );
}

/**
 * Project one accepted inference reading into the derivation SVG. A refused reading has no
 * derivation to draw, which is why the parameter is the accepted half of {@link InferenceReading}.
 */
export function inferenceDiagramOf(
  reading: Extract<InferenceReading, { readonly ok: true }>,
): InferenceDiagramView {
  const applications = reading.applications;
  const total = applications.length;
  const verdict =
    reading.failures.length === 0
      ? `${String(total)} application(s) across ${String(reading.layers.length)} layer(s) · ` +
        `${String(reading.inferred.length)} inferred triple(s)`
      : `${String(total)} application(s) · ${String(reading.failures.length)} failed check(s)`;

  const parts: string[] = [
    `<text class="pg-svg-verdict ${reading.failures.length === 0 ? 'pg-svg-verdict-good' : 'pg-svg-verdict-bad'}" ` +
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
      `<rect class="pg-svg-box pg-svg-other" x="${numberText(PAD)}" y="${numberText(TOP)}" ` +
        'width="220" height="24" rx="4"/>',
      `<text x="${numberText(PAD + 6)}" y="${numberText(TOP + 16)}">no rule application ran</text>`,
      `<text x="${numberText(PAD)}" y="${numberText(TOP + 44)}">` +
        `${escapeHtml(`${String(reading.ruleCount)} rule(s) declared, ${String(reading.derived.length)} derived triple(s)`)}` +
        '</text>',
    );
  } else {
    drawn = Math.min(total, MAX_DERIVATION_ROWS);
    truncated = total - drawn;
    height = TOP + drawn * ROW + PAD + (truncated > 0 ? 18 : 0);
    parts.push(
      `<text class="pg-svg-header" x="${numberText(RULE_X)}" y="${numberText(COLUMN_LABEL_Y)}">rule</text>`,
      `<text class="pg-svg-header" x="${numberText(SCHEDULE_X)}" y="${numberText(COLUMN_LABEL_Y)}">layer·order·pass</text>`,
      `<text class="pg-svg-header" x="${numberText(FOCUS_X)}" y="${numberText(COLUMN_LABEL_Y)}">focus node</text>`,
      `<text class="pg-svg-header" x="${numberText(ADDED_X)}" y="${numberText(COLUMN_LABEL_Y)}">added triple</text>`,
    );
    for (let index = 0; index < drawn; index += 1) {
      parts.push(rowSvg(applications[index] as InferenceApplicationView, index));
    }
    if (truncated > 0) {
      parts.push(
        `<text class="pg-svg-header" x="${numberText(PAD)}" y="${numberText(TOP + drawn * ROW + 12)}">` +
          `${escapeHtml(`showing the first ${String(drawn)} of ${String(total)} application(s)`)}</text>`,
      );
    }
  }

  const captionParts = [
    `Rule derivation: ${String(total)} application(s) across ${String(reading.layers.length)} layer(s); ` +
      `${String(reading.inferred.length)} inferred, ${String(reading.derived.length)} derived, ` +
      `${String(reading.temporary.length)} temporary triple(s).`,
  ];
  if (truncated > 0) {
    captionParts.push(
      `The diagram shows the first ${String(drawn)} of ${String(total)} application(s).`,
    );
  }
  if (reading.failures.length > 0) {
    captionParts.push(`${String(reading.failures.length)} check(s) could not be executed.`);
  }
  if (reading.ignored.length > 0) {
    captionParts.push(
      `${String(reading.ignored.length)} shape predicate(s) declared by the shapes graph were not read.`,
    );
  }
  const caption = captionParts.join(' ');

  const svg = svgDocument({
    id: 'inference-derivation',
    title: 'SHACL 1.2 rule derivation',
    description: caption,
    width: WIDTH,
    height,
    body: parts.join(''),
  });
  return { svg, width: WIDTH, height, drawn, total, truncated, caption };
}
