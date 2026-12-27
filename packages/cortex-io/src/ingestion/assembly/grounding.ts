/**
 * The grounding chain over a learning report: a declaration of closed identifiers, the mention
 * surfaces the corpus produced, and a report that holds everything which did not resolve.
 *
 * ## Why this is a chain and not a lookup
 *
 * Grounding has two steps that fail differently, and the difference is the product value. The
 * declaration step (`declareIds`) answers whether the vocabulary is one the layer can hold at all —
 * a duplicate identifier or an empty label means the set is ambiguous before any text is read, and
 * a set that silently drops the broken entry would ground its mentions as `unknown-label`, which is
 * a reason a caller repairs by extending the vocabulary: they would extend it wrongly. The mention
 * step (`groundMentions`) answers whether a surface names exactly one declared identifier. Running
 * them in one call, with a refusal naming the step that refused, is what lets a host surface a
 * broken vocabulary differently from a missing term.
 *
 * ## Why the surfaces come from the admitted report and not from the decoder
 *
 * A surface that was never admitted as a term is not evidence the corpus claimed anything about;
 * grounding it would mint an identifier for noise. `termMentions` reads the admitted terms'
 * `form` — the spelling the corpus actually carried, not the folded key — so the grounding report's
 * `surface` field can be handed back to a reviewer byte for byte, and the index in the report is the
 * index in `report.terms`.
 *
 * ## What this module does not do
 *
 * It does not decide which identifier a surface names, whether a label is ambiguous, or what the
 * fabricated count is: `declareIds` and `groundMentions` own every verdict, and the report carries
 * the kernel's literal `0`. It also declares no vocabulary: the identifiers are the caller's list,
 * and an empty list is a set that grounds nothing rather than an error to fill with defaults.
 */

import {
  declareIds,
  groundMentions,
  type GroundingReport,
  type GroundingSet,
  type IdProblem,
  type LearningReport,
  type Mention,
} from '@agentix-e/cortex-core/ontology';

/** Which step of the chain refused: the vocabulary declaration or the mention batch. */
export type GroundingStage = 'ids' | 'mentions';

/** The kernel's own problems or reason, attributed to the step that produced it. */
export type GroundingRefusal =
  | { readonly stage: 'ids'; readonly problems: readonly IdProblem[] }
  | { readonly stage: 'mentions'; readonly reason: 'not-a-list'; readonly detail: string };

/** What a completed chain carries: the set the mentions were read against and the report. */
export type GroundingAssembly = {
  readonly set: GroundingSet;
  readonly report: GroundingReport;
};

/** Either the completed grounding, or the step that refused it. */
export type GroundingOutcome =
  | { readonly ok: true; readonly grounding: GroundingAssembly }
  | { readonly ok: false; readonly refusal: GroundingRefusal };

/** Declare a closed identifier set and ground a batch of mentions against it, in that order. */
export function assembleGrounding(declaration: unknown, mentions: unknown): GroundingOutcome {
  const declared = declareIds(declaration);
  if (!declared.ok) {
    return { ok: false, refusal: { stage: 'ids', problems: declared.problems } };
  }
  const grounded = groundMentions(declared.set, mentions);
  if (!grounded.ok) {
    return {
      ok: false,
      refusal: { stage: 'mentions', reason: grounded.reason, detail: grounded.detail },
    };
  }
  return { ok: true, grounding: { set: declared.set, report: grounded.report } };
}

/**
 * The admitted terms of a learning report as mention surfaces, in report order.
 *
 * `form` is the spelling the corpus carried most often, which is what a reviewer recognises and
 * what the kernel preserves; `key` is the folded comparison form and would lose the evidence a
 * grounding report is supposed to hand back. No `proposed` identifier is attached: the learning
 * chain grounds terms to a type, not to an ontology identifier, so each mention resolves by its
 * declared label or alias or is held with the reason it did not.
 */
export function termMentions(report: LearningReport): readonly Mention[] {
  return report.terms.map((term) => ({ surface: term.form }));
}
