/**
 * The ontology learning chain over one ingestion bundle: gate 1's document declaration, lexical
 * candidates, term typing, cue-found edges and admission — each step a `cortex-core` kernel call,
 * each refusal surfaced at the stage that produced it.
 *
 * ## What this module owns and what it does not
 *
 * It owns only the order of the calls and the plumbing between them. Every judgement — which
 * documents exist, which runs are terms, which type a cue supports, which edge a phrase justifies,
 * whether a span reproduces its key — belongs to `@agentix-e/cortex-core/ontology`. No default
 * stopword list, type space, edge rule or score lives here: a caller that wants to learn something
 * declares the vocabulary it expects, and an omitted declaration is a refusal, not a guess. That is
 * the same split the ingestion SPI keeps at the format boundary, moved up one layer.
 *
 * ## Why the chain is sequential and stops at the first refusal
 *
 * Later stages read the output of earlier ones: candidates need declared documents, typing needs
 * candidates, edges need typed terms, admission needs the graph. A stage asked to run without its
 * input would be measuring a corpus that is not there. Stages that do not depend on each other in
 * data — the type space and the edge rules — are still declared in reading order so a caller sees
 * one refusal path rather than an unordered set whose first element depends on evaluation luck.
 *
 * ## Why a proposal is an input
 *
 * The zero-token arm — `cueProposal` over the lexical candidates — is the default because it is
 * the baseline a model has to beat, and its spans travel the same road to `admitLearning` that a
 * model's would. A caller that does have an external draft passes it as `proposal` and gets exactly
 * the same gate: a claim with no reproducing span is held with its reason, never admitted.
 */

import {
  admitLearning,
  cueProposal,
  declareTypeSpace,
  discoverEdges,
  extractCandidates,
  typeClaims,
  type CandidateRefusal,
  type CandidateOptions,
  type DocumentProblem,
  type DocumentSet,
  type EdgeProblem,
  type EdgeRule,
  type LearningReport,
  type TermCandidate,
  type TermGraph,
  type TypingReport,
  type TypeProblem,
} from '@agentix-e/cortex-core/ontology';

import type { IngestionBundle } from '../ingest.js';
import { declareChunkDocuments } from './documents.js';

/**
 * The declarations a caller hands to the learning chain.
 *
 * All four are data on purpose. `types` and `proposal` are typed `unknown` because they arrive as
 * declarations (a form, a file, a model response) and the kernel validates them: widening the
 * TypeScript type to a record would only move the validation to the call site and lose the
 * kernel's named problems.
 */
export type LearningConfig = {
  /** Candidate options; `stopwords` is required by the kernel and is never defaulted here. */
  readonly candidates: CandidateOptions;
  /** Type-space declaration, passed to `declareTypeSpace` as data. */
  readonly types: unknown;
  /** Reading rules, validated by `discoverEdges` before any text is read. */
  readonly rules: readonly EdgeRule[];
  /** Optional external draft proposal; omitted runs the zero-token `cueProposal` arm. */
  readonly proposal?: unknown;
};

/** The stage that refused, named after the step a caller can inspect. */
export type LearningStage = 'documents' | 'candidates' | 'types' | 'rules' | 'admission';

/** One stage's refusal with the kernel's own problems or reason, unchanged. */
export type LearningRefusal =
  | { readonly stage: 'documents'; readonly problems: readonly DocumentProblem[] }
  | { readonly stage: 'candidates'; readonly reason: CandidateRefusal; readonly detail: string }
  | { readonly stage: 'types'; readonly problems: readonly TypeProblem[] }
  | { readonly stage: 'rules'; readonly problems: readonly EdgeProblem[] }
  | { readonly stage: 'admission'; readonly reason: 'not-a-proposal'; readonly detail: string };

/** What a completed chain carries: every intermediate reading and the admitted report. */
export type LearningAssembly = {
  readonly documents: DocumentSet;
  readonly candidates: readonly TermCandidate[];
  readonly typing: TypingReport;
  readonly graph: TermGraph;
  readonly report: LearningReport;
};

/** Either the whole chain's readings, or the first stage that refused. */
export type LearningOutcome =
  | { readonly ok: true; readonly learning: LearningAssembly }
  | { readonly ok: false; readonly refusal: LearningRefusal };

/** Run the ontology learning chain over an ingestion bundle with caller-declared vocabulary. */
export function assembleLearning(bundle: IngestionBundle, config: LearningConfig): LearningOutcome {
  const declared = declareChunkDocuments(bundle.chunks);
  if (!declared.ok) {
    return { ok: false, refusal: { stage: 'documents', problems: declared.problems } };
  }
  const documents = declared.documents;

  const extracted = extractCandidates(documents, config.candidates);
  if (!extracted.ok) {
    return {
      ok: false,
      refusal: { stage: 'candidates', reason: extracted.reason, detail: extracted.detail },
    };
  }
  const candidates = extracted.candidates;

  const space = declareTypeSpace(config.types);
  if (!space.ok) {
    return { ok: false, refusal: { stage: 'types', problems: space.problems } };
  }

  // The zero-token arm proposes a type by the declared cues alone, so the claim carries the key
  // and nothing else; a proposed type would have to come from an external proposal.
  const typing = typeClaims(
    space.space,
    candidates.map((candidate) => ({ key: candidate.key })),
  );

  const edges = discoverEdges(
    documents,
    typing.typed.map((one) => ({ key: one.key, type: one.type })),
    config.rules,
  );
  if (!edges.ok) {
    return { ok: false, refusal: { stage: 'rules', problems: edges.problems } };
  }

  const proposal = config.proposal ?? cueProposal(candidates, typing);
  const admitted = admitLearning(proposal, {
    documents,
    typeSpace: space.space,
    graph: edges.graph,
    rules: config.rules,
  });
  if (!admitted.ok) {
    return {
      ok: false,
      refusal: { stage: 'admission', reason: admitted.reason, detail: admitted.detail },
    };
  }

  return {
    ok: true,
    learning: {
      documents,
      candidates,
      typing,
      graph: edges.graph,
      report: admitted.report,
    },
  };
}
