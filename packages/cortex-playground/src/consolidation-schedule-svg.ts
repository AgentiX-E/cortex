/**
 * A consolidation schedule as a server-rendered SVG: one column per step, drawing how many of the
 * snapshot's memories are still retained after that step, how many the step forgot, and how much
 * room the store started with.
 *
 * ## What the picture is
 *
 * The kernel runs one `consolidate()` call per step on the same store and graph, so the store only
 * ever shrinks: a memory forgotten at one step is gone for every later one. Each column therefore
 * has three parts on a shared scale of the initial memory count: a track for the whole store, a
 * filled bar for the memories still retained after the step, and a red cap stacked on the bar for
 * the memories that step dropped. The gap between the bar's top and the track's top is what
 * earlier steps had already forgotten, which is what makes the survivor curve readable at a
 * glance.
 *
 * ## Caps and honesty
 *
 * At most {@link MAX_SCHEDULE_STEPS} columns are drawn; the caption states the full counts and how
 * many steps the drawing omits. A step with no forgotten memory gets no cap and no red label, and
 * a snapshot with zero memories draws empty tracks rather than dividing by zero.
 */

import { escapeHtml } from './components.js';
import type {
  ConsolidationScheduleReading,
  ConsolidationScheduleStepRow,
} from './consolidation.js';
import { fitText, numberText, svgDocument } from './svg.js';

/** The most schedule steps one diagram draws. */
export const MAX_SCHEDULE_STEPS = 24;

const MS_PER_DAY = 86_400_000;
const WIDTH = 680;
const PAD = 12;
const VERDICT_Y = 16;
const CHART_TOP = 40;
const CHART_HEIGHT = 140;
const BASE_Y = CHART_TOP + CHART_HEIGHT;
const AXIS_WIDTH = 30;
const PLOT_LEFT = PAD + AXIS_WIDTH;
const PLOT_RIGHT = WIDTH - PAD;
const DAY_LABEL_Y = BASE_Y + 14;
const LOST_LABEL_Y = BASE_Y + 27;
const FOOTNOTE_Y = BASE_Y + 44;

/** The projection of one accepted schedule reading into the survivor-curve drawing. */
export type ConsolidationScheduleDiagramView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly drawn: number;
  readonly total: number;
  readonly truncated: number;
  readonly caption: string;
};

/** Days since the first step, one decimal, as the column label prints them. */
function dayText(now: number, firstNow: number): string {
  return `+${((now - firstNow) / MS_PER_DAY).toFixed(1)}d`;
}

function columnSvg(
  step: ConsolidationScheduleStepRow,
  index: number,
  firstNow: number,
  memoryCount: number,
  scale: number,
  columnWidth: number,
): string {
  const center = PLOT_LEFT + (index + 0.5) * columnWidth;
  const barWidth = Math.min(28, columnWidth - 6);
  const x = center - barWidth / 2;
  const retainedHeight = step.retained * scale;
  const forgottenHeight = step.forgotten * scale;
  const retainedY = BASE_Y - retainedHeight;
  const forgottenY = retainedY - forgottenHeight;
  const days = dayText(step.now, firstNow);
  const title = [
    `step ${String(index + 1)}: ${days}`,
    `retained ${String(step.retained)} of ${String(memoryCount)}`,
    `forgotten ${String(step.forgotten)}`,
    `${String(step.applied)} applied / ${String(step.skipped)} skipped`,
  ].join(', ');
  const cap =
    step.forgotten === 0
      ? ''
      : `<rect class="pg-svg-box pg-svg-violation" x="${numberText(x)}" ` +
        `y="${numberText(forgottenY)}" width="${numberText(barWidth)}" ` +
        `height="${numberText(forgottenHeight)}" rx="2"/>`;
  const lost =
    step.forgotten === 0
      ? ''
      : `<text class="pg-svg-header" x="${numberText(center)}" y="${numberText(LOST_LABEL_Y)}" ` +
        `text-anchor="middle">${escapeHtml(`-${String(step.forgotten)}`)}</text>`;
  return (
    '<g class="pg-svg-column">' +
    `<title>${escapeHtml(title)}</title>` +
    `<rect class="pg-svg-box pg-svg-other" x="${numberText(x)}" y="${numberText(CHART_TOP)}" ` +
    `width="${numberText(barWidth)}" height="${numberText(CHART_HEIGHT)}" rx="2"/>` +
    `<rect class="pg-svg-box pg-svg-shape" x="${numberText(x)}" y="${numberText(retainedY)}" ` +
    `width="${numberText(barWidth)}" height="${numberText(retainedHeight)}" rx="2"/>` +
    cap +
    `<text class="pg-svg-header" x="${numberText(center)}" y="${numberText(DAY_LABEL_Y)}" ` +
    `text-anchor="middle">${escapeHtml(days)}</text>` +
    lost +
    '</g>'
  );
}

/**
 * Project one accepted schedule reading into the survivor-curve SVG. A refused reading has no
 * schedule to draw, which is why the parameter is the accepted half of the reading.
 */
export function consolidationScheduleDiagramOf(
  reading: Extract<ConsolidationScheduleReading, { readonly ok: true }>,
): ConsolidationScheduleDiagramView {
  const steps = reading.steps;
  const total = steps.length;
  const firstNow = (steps[0] as ConsolidationScheduleStepRow).now;
  const scale = reading.memoryCount === 0 ? 0 : CHART_HEIGHT / reading.memoryCount;
  const drawn = Math.min(total, MAX_SCHEDULE_STEPS);
  const truncated = total - drawn;
  const columnWidth = (PLOT_RIGHT - PLOT_LEFT) / drawn;
  const verdict =
    `${String(reading.memoryCount)} memory(ies) · ${String(total)} step(s) · ` +
    `${String(reading.survived)} survived · ${String(reading.everForgotten)} forgotten · ` +
    `${String(reading.totalAccesses)} access(es), ${String(reading.skippedAccesses)} skipped`;
  const parts: string[] = [
    `<text class="pg-svg-verdict ${reading.everForgotten === 0 ? 'pg-svg-verdict-good' : 'pg-svg-verdict-bad'}" ` +
      `x="${numberText(PAD)}" y="${numberText(VERDICT_Y)}">${escapeHtml(verdict)}</text>`,
    `<text class="pg-svg-header" x="${numberText(PAD)}" y="${numberText(CHART_TOP + 10)}">` +
      `${escapeHtml(fitText(String(reading.memoryCount), AXIS_WIDTH - 4))}</text>`,
    `<text class="pg-svg-header" x="${numberText(PAD)}" y="${numberText(BASE_Y)}">0</text>`,
    `<line class="pg-svg-edge" x1="${numberText(PLOT_LEFT)}" y1="${numberText(BASE_Y)}" ` +
      `x2="${numberText(PLOT_RIGHT)}" y2="${numberText(BASE_Y)}"/>`,
  ];
  for (let index = 0; index < drawn; index += 1) {
    parts.push(
      columnSvg(
        steps[index] as ConsolidationScheduleStepRow,
        index,
        firstNow,
        reading.memoryCount,
        scale,
        columnWidth,
      ),
    );
  }
  let height = BASE_Y + 34;
  if (truncated > 0) {
    height = BASE_Y + 58;
    parts.push(
      `<text class="pg-svg-header" x="${numberText(PAD)}" y="${numberText(FOOTNOTE_Y)}">` +
        `${escapeHtml(`showing the first ${String(drawn)} of ${String(total)} step(s)`)}</text>`,
    );
  }
  const captionParts = [
    `Memory consolidation schedule: ${String(reading.memoryCount)} memory(ies), ` +
      `${String(total)} step(s), ${String(reading.survived)} survived, ` +
      `${String(reading.everForgotten)} forgotten; ${String(reading.totalAccesses)} access(es), ` +
      `${String(reading.skippedAccesses)} skipped.`,
  ];
  if (truncated > 0) {
    captionParts.push(`The diagram shows the first ${String(drawn)} of ${String(total)} step(s).`);
  }
  const caption = captionParts.join(' ');
  const svg = svgDocument({
    id: 'consolidation-schedule',
    title: 'Memory consolidation schedule',
    description: caption,
    width: WIDTH,
    height,
    body: parts.join(''),
  });
  return { svg, width: WIDTH, height, drawn, total, truncated, caption };
}
