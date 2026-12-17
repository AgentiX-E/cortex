/**
 * Pre-registered fusion designs for the `BEIR` hybrid arm.
 *
 * The equal-vote reading answered whether the product's fusion clears each single channel on the same
 * candidate lists. It left the next question open: `FiQA`, `ArguAna` and `SciDocs` read below the dense
 * channel, which is the signature of a lexical vote displacing a dense hit when the two disagree. The
 * designs below are declared here, before any run, so the comparison is a statement about these fixed
 * weight pairs rather than a grid searched after seeing the scores.
 *
 * Every design is evaluated by the product's own `reciprocalRankFusion` with the weight vector as its
 * fourth argument. There is no second fusion implementation: a design that differed from the shipped
 * path by a rounding step would be measuring an algorithm the product does not offer. The zero-weight
 * rows (`rrf-1:0`, `rrf-0:1`) are sanity anchors — with one channel silenced they must reproduce the
 * single-channel arms exactly, which is what proves the candidate lists and scoring are shared.
 */
import { reciprocalRankFusion } from '@agentix-e/cortex-core';

/** One fixed fusion design: relative votes for the lexical and dense channels, in that order. */
export type BeirFusionDesign = {
  readonly name: string;
  readonly weights: readonly [number, number];
};

/**
 * The six designs: equal vote, three dense-prior weights, and the two single-channel anchors.
 *
 * The dense weights are `1.5`, `2` and `3` — declared once and not extended per dataset. A design that
 * won by a benchmark-specific weight would not be a product configuration; these are the three values a
 * deployment would reasonably choose between a tie and a majority for the dense channel.
 */
export const BEIR_FUSION_DESIGNS: readonly BeirFusionDesign[] = Object.freeze([
  Object.freeze({ name: 'rrf-1:1', weights: Object.freeze([1, 1] as const) }),
  Object.freeze({ name: 'rrf-1:1.5', weights: Object.freeze([1, 1.5] as const) }),
  Object.freeze({ name: 'rrf-1:2', weights: Object.freeze([1, 2] as const) }),
  Object.freeze({ name: 'rrf-1:3', weights: Object.freeze([1, 3] as const) }),
  Object.freeze({ name: 'rrf-1:0', weights: Object.freeze([1, 0] as const) }),
  Object.freeze({ name: 'rrf-0:1', weights: Object.freeze([0, 1] as const) }),
]);

/**
 * Check a caller-supplied design list before any provider call.
 *
 * Returns the problem as a sentence, or `null` when every entry is valid. Names must be non-empty and
 * unique because the report keys its rows by name: a duplicate would make two rows with different
 * weights indistinguishable. Weights are two finite non-negative numbers, not both zero — the same
 * rule the product fusion applies, stated here early so a bad design refuses before embedding.
 */
export function fusionDesignProblem(designs: readonly BeirFusionDesign[]): string | null {
  if (designs.length === 0) return 'fusionDesigns: expected at least one design.';
  const names = new Set<string>();
  for (const design of designs) {
    if (design.name.trim() === '') {
      return 'fusionDesigns: every design needs a non-empty name.';
    }
    if (names.has(design.name)) {
      return `fusionDesigns: duplicate design name ${JSON.stringify(design.name)}.`;
    }
    names.add(design.name);
    if (design.weights.length !== 2) {
      return `fusionDesigns: ${design.name} needs exactly two weights, found ${design.weights.length}.`;
    }
    const [lexical, dense] = design.weights;
    if (
      !Number.isFinite(lexical) ||
      lexical < 0 ||
      !Number.isFinite(dense) ||
      dense < 0 ||
      lexical + dense === 0
    ) {
      return `fusionDesigns: ${design.name} weights must be finite, non-negative and not both zero, found ${design.weights.map(String).join(':')}.`;
    }
  }
  return null;
}

/** Fuse the two candidate lists under one design with the product's RRF, keeping the top `depth`. */
export function fuseBeirDesign(
  lexical: readonly string[],
  dense: readonly string[],
  weights: readonly [number, number],
  depth: number,
  rrfK: number,
): string[] {
  return reciprocalRankFusion([lexical, dense], (id) => id, rrfK, weights).slice(0, depth);
}
