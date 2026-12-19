/**
 * The interval each knowledge edge held, and the lines a prompt may carry for it.
 *
 * ## What this adds that the fact timeline does not
 *
 * `timeline.ts` dates **values**: it says when one slot held `20 dozen` and when `30 dozen` replaced it.
 * It does not date the **relation** between the two records -- that `30 dozen` supersedes `20 dozen` from
 * the March record onward, and from which recording instant this store held that relation. That is the
 * pair of axes a bitemporal edge carries (`docs/PRODUCT-CAPABILITY-LEDGER.md` rows 19 and 40; the gap the
 * competitor table names against Zep/Graphiti's `valid_from`/`valid_to`). The edge has carried both axes
 * since `deriveSupersedes` began stamping `validFrom`/`validUntil` from the facts' instants and
 * `recordedFrom` from the caller's recording instant; this module is the product's reading of them.
 *
 * ## What it renders, and what it refuses
 *
 * One line per edge whose subject fact the exit served:
 *
 * ```text
 * edge: supersedes [2023/03/12 -> now] (recorded 2023/03/12)
 * ```
 *
 * An edge whose subject fact the ledger withheld is not rendered, for the reason `timeline.ts` gives one
 * field over: printing the interval of something the exit refused would re-publish it as a date range. An
 * edge that does not hold at the instant it was learned (`edgeHoldsAt` over both axes) is dropped as well,
 * because an interval that excludes its own recording instant describes an edge this store does not hold.
 *
 * ## Why the render takes the served ids, and why the switch is separate
 *
 * The filter is `assembleSemanticUpdate`'s `servedIds` rather than the store, which makes "the edge render
 * cannot publish what the ledger withheld" a property of the call graph. `edgeTimeline` is a second switch
 * beside `semanticCarry` and `factTimeline`: folding it into either would make every movement of their
 * readings attributable to neither, and absent renders nothing at all so archived prompt bytes are
 * unchanged.
 */
import { edgeHoldsAt } from '@agentix-e/cortex-core';
import type { SemanticUpdate } from './semantic-facts.js';

/**
 * One edge with the fields its line needs.
 *
 * Not exported: a type export with no importing caller is an orphan under the export census, and a caller
 * that genuinely wants to name the shape has `ReturnType<typeof edgeValidityOf>[number]`.
 */
type EdgeSpan = {
  readonly edgeId: string;
  readonly type: string;
  /** The subject fact the edge starts at; the render keeps an edge only when this fact was served. */
  readonly from: string;
  /** World-time lower bound, absent when the edge is unbounded below. */
  readonly validFrom?: number;
  /** World-time upper bound, absent or `Infinity` when the edge is still true. */
  readonly validUntil?: number;
  /** System-time lower bound, absent when the recording instant was not stated. */
  readonly recordedFrom?: number;
};

/**
 * The edges of a unit that hold at the instant the update was learned, with their two intervals.
 *
 * The filter is `edgeHoldsAt` rather than a second copy of the interval arithmetic: `edge.ts` owns the one
 * reading of `[validFrom, validUntil)` and `[recordedFrom, recordedUntil)`, so a change to the boundary rule
 * moves both the validator and this render together.
 */
export function edgeValidityOf(update: SemanticUpdate): readonly EdgeSpan[] {
  const spans: EdgeSpan[] = [];
  for (const edge of update.unit.edges) {
    if (!edgeHoldsAt(edge, update.learnedAt, update.learnedAt)) continue;
    spans.push({
      edgeId: edge.id,
      type: edge.type,
      from: edge.from,
      ...(edge.validFrom === undefined ? {} : { validFrom: edge.validFrom }),
      ...(edge.validUntil === undefined ? {} : { validUntil: edge.validUntil }),
      ...(edge.recordedFrom === undefined ? {} : { recordedFrom: edge.recordedFrom }),
    });
  }
  return spans;
}

/**
 * The lines a prompt may carry, for the edges whose subject fact the exit served.
 *
 * `served` is `assembleSemanticUpdate`'s `servedIds`, matched rather than re-ordered, so an empty list
 * renders nothing at all. Each line is prefixed `edge:` for the reason `timeline:` is: the prompt budget
 * truncates by line, and a continuation line without the prefix is one a reader cannot tell from evidence.
 */
export function renderEdgeValidity(
  spans: readonly EdgeSpan[],
  served: readonly string[],
): readonly string[] {
  const keep = new Set(served);
  const lines: string[] = [];
  for (const span of spans) {
    if (!keep.has(span.from)) continue;
    const from = span.validFrom === undefined ? 'unknown' : stamp(span.validFrom);
    const until =
      span.validUntil === undefined || span.validUntil === Number.POSITIVE_INFINITY
        ? 'now'
        : stamp(span.validUntil);
    const recorded =
      span.recordedFrom === undefined ? '' : ` (recorded ${stamp(span.recordedFrom)})`;
    lines.push(`edge: ${span.type} [${from} -> ${until}]${recorded}`);
  }
  return lines;
}

/** The record's own digits, `YYYY/MM/DD`, read and written as UTC so a round trip cannot move the day. */
function stamp(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10).replace(/-/g, '/');
}
