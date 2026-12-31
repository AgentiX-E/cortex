/**
 * The consolidation outcome as a server-rendered SVG: one row per memory, drawing its
 * retrievability before the access batch and after consolidation as two bars on the same scale.
 *
 * ## What the picture is
 *
 * The kernel decides each memory's FSRS state and whether retrievability has fallen below the
 * forgetting threshold. The page lists the numbers; the drawing puts the before and after
 * retrievability of the same memory side by side so a reader sees which entries were refreshed,
 * which stayed, and which were dropped. A forgotten entry keeps its row with an empty after bar
 * and a `forgotten` cell: being dropped is the outcome, not an absence.
 *
 * ## Caps and honesty
 *
 * At most {@link MAX_CONSOLIDATION_ROWS} memory rows are drawn. The caption states the full
 * counts (memories, accesses, strengthened, forgotten, decayed edges) and says how many rows the
 * diagram shows when it omits any. A bar is clamped to the unit interval for its width while the
 * printed value is the computed retrievability unchanged, so a clock that puts an access after
 * `now` is visible as a value above 1 rather than silently redrawn.
 */

import { escapeHtml } from './components.js';
import type { ConsolidationMemoryRow, ConsolidationReading } from './consolidation.js';
import { fitText, numberText, svgDocument } from './svg.js';

/** The most memory rows one consolidation diagram draws. */
export const MAX_CONSOLIDATION_ROWS = 16;

const WIDTH = 680;
const PAD = 12;
const VERDICT_Y = 16;
const COLUMN_LABEL_Y = 34;
const TOP = 44;
const ROW = 34;
const BAR_HEIGHT = 14;
const BAR_TOP = 10;
const ID_X = 12;
const ID_WIDTH = 140;
const BEFORE_X = 160;
const BAR_WIDTH = 120;
const BEFORE_VALUE_X = 284;
const AFTER_X = 328;
const AFTER_VALUE_X = 452;
const STATUS_X = 504;
const STATUS_WIDTH = 164;

/** The projection of one accepted consolidation reading into the outcome drawing. */
export type ConsolidationDiagramView = {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
  readonly drawn: number;
  readonly total: number;
  readonly truncated: number;
  readonly caption: string;
};

/**
 * Clamp a retrievability to the unit interval for bar width. Retrievability is an exponential, so
 * it is never negative; a clock that places an access after `now` makes the exponent positive and
 * the value exceed 1, and the bar stops at full width while the printed number keeps the value.
 */
function clampUnit(value: number): number {
  return value > 1 ? 1 : value;
}

function valueText(value: number | null): string {
  return value === null ? '—' : value.toFixed(2);
}

function rowSvg(memory: ConsolidationMemoryRow, index: number): string {
  const y = TOP + index * ROW;
  const barY = y + BAR_TOP;
  const beforeWidth = BAR_WIDTH * clampUnit(memory.retrievabilityBefore);
  const afterFill = memory.forgotten ? 'pg-svg-violation' : 'pg-svg-shape';
  const afterRetrievability = memory.retrievabilityAfter;
  const afterWidth = afterRetrievability === null ? 0 : BAR_WIDTH * clampUnit(afterRetrievability);
  const status = memory.forgotten ? 'forgotten' : 'retained';
  const title = [
    memory.id,
    `before ${valueText(memory.retrievabilityBefore)}`,
    `after ${valueText(memory.retrievabilityAfter)}`,
    status,
  ].join(' | ');
  return (
    '<g class="pg-svg-row">' +
    `<title>${escapeHtml(title)}</title>` +
    `<text x="${numberText(ID_X)}" y="${numberText(y + 20)}">` +
    `${escapeHtml(fitText(memory.id, ID_WIDTH - 8))}</text>` +
    `<rect class="pg-svg-box pg-svg-other" x="${numberText(BEFORE_X)}" y="${numberText(barY)}" ` +
    `width="${numberText(BAR_WIDTH)}" height="${numberText(BAR_HEIGHT)}" rx="3"/>` +
    `<rect class="pg-svg-box pg-svg-info" x="${numberText(BEFORE_X)}" y="${numberText(barY)}" ` +
    `width="${numberText(beforeWidth)}" height="${numberText(BAR_HEIGHT)}" rx="3"/>` +
    `<text x="${numberText(BEFORE_VALUE_X)}" y="${numberText(y + 20)}">` +
    `${escapeHtml(valueText(memory.retrievabilityBefore))}</text>` +
    `<rect class="pg-svg-box pg-svg-other" x="${numberText(AFTER_X)}" y="${numberText(barY)}" ` +
    `width="${numberText(BAR_WIDTH)}" height="${numberText(BAR_HEIGHT)}" rx="3"/>` +
    (memory.forgotten
      ? ''
      : `<rect class="pg-svg-box ${afterFill}" x="${numberText(AFTER_X)}" y="${numberText(barY)}" ` +
        `width="${numberText(afterWidth)}" height="${numberText(BAR_HEIGHT)}" rx="3"/>`) +
    `<text x="${numberText(AFTER_VALUE_X)}" y="${numberText(y + 20)}">` +
    `${escapeHtml(valueText(memory.retrievabilityAfter))}</text>` +
    `<text x="${numberText(STATUS_X)}" y="${numberText(y + 20)}">` +
    `${escapeHtml(fitText(status, STATUS_WIDTH - 8))}</text>` +
    '</g>'
  );
}

/**
 * Project one accepted consolidation reading into the outcome SVG. A refused reading has no
 * outcome to draw, which is why the parameter is the accepted half of {@link ConsolidationReading}.
 */
export function consolidationDiagramOf(
  reading: Extract<ConsolidationReading, { readonly ok: true }>,
): ConsolidationDiagramView {
  const memories = reading.memories;
  const total = memories.length;
  const verdict =
    `${String(total)} memory(ies) · ${String(reading.accessCount)} access(es) · ` +
    `${String(reading.strengthened)} strengthened · ${String(reading.forgotten)} forgotten`;

  const parts: string[] = [
    `<text class="pg-svg-verdict ${reading.forgotten === 0 ? 'pg-svg-verdict-good' : 'pg-svg-verdict-bad'}" ` +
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
      `<text x="${numberText(PAD + 6)}" y="${numberText(TOP + 16)}">no memory in the snapshot</text>`,
      `<text x="${numberText(PAD)}" y="${numberText(TOP + 44)}">` +
        `${escapeHtml(`${String(reading.accessCount)} access(es), ${String(reading.edges.length)} edge(s)`)}` +
        '</text>',
    );
  } else {
    drawn = Math.min(total, MAX_CONSOLIDATION_ROWS);
    truncated = total - drawn;
    height = TOP + drawn * ROW + PAD + (truncated > 0 ? 18 : 0);
    parts.push(
      `<text class="pg-svg-header" x="${numberText(ID_X)}" y="${numberText(COLUMN_LABEL_Y)}">memory</text>`,
      `<text class="pg-svg-header" x="${numberText(BEFORE_X)}" y="${numberText(COLUMN_LABEL_Y)}">retrievability before</text>`,
      `<text class="pg-svg-header" x="${numberText(AFTER_X)}" y="${numberText(COLUMN_LABEL_Y)}">after</text>`,
      `<text class="pg-svg-header" x="${numberText(STATUS_X)}" y="${numberText(COLUMN_LABEL_Y)}">outcome</text>`,
    );
    for (let index = 0; index < drawn; index += 1) {
      parts.push(rowSvg(memories[index] as ConsolidationMemoryRow, index));
    }
    if (truncated > 0) {
      parts.push(
        `<text class="pg-svg-header" x="${numberText(PAD)}" y="${numberText(TOP + drawn * ROW + 12)}">` +
          `${escapeHtml(`showing the first ${String(drawn)} of ${String(total)} memory(ies)`)}</text>`,
      );
    }
  }

  const captionParts = [
    `Memory consolidation: ${String(total)} memory(ies) in, ${String(reading.retained)} retained, ` +
      `${String(reading.forgotten)} forgotten; ${String(reading.accessCount)} access(es), ` +
      `${String(reading.strengthened)} strengthened, ${String(reading.edges.length)} edge(s), ` +
      `${String(reading.decayedEdges)} removed by decay.`,
  ];
  if (truncated > 0) {
    captionParts.push(
      `The diagram shows the first ${String(drawn)} of ${String(total)} memory(ies).`,
    );
  }
  const caption = captionParts.join(' ');

  const svg = svgDocument({
    id: 'memory-consolidation',
    title: 'Memory consolidation outcome',
    description: caption,
    width: WIDTH,
    height,
    body: parts.join(''),
  });
  return { svg, width: WIDTH, height, drawn, total, truncated, caption };
}
