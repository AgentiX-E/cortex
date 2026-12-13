/**
 * The candidate zone: where a learned change lives while it is still one author's opinion.
 *
 * ## Why a location and not a flag
 *
 * A fact can be marked "proposed" instead of being placed in a separate zone, and that is how the
 * defect this module prevents gets built: every read path must remember to filter on the flag, and the
 * one that forgets -- a new export, a debug endpoint, a graph dump -- serves a candidate as if a human
 * had approved it. Making the candidate a *different document* means a read path cannot forget: it is
 * handed the asserted document, and the candidate is not in it.
 *
 * ## Why activation needs the proposal and not a boolean
 *
 * `activate(zone, id, true)` would be one line shorter and would move the decision about what
 * "approved" means into every caller. Here the argument is the `Proposal` that `approval.ts` decided,
 * so the states that can activate are the states that module defines, and the check is exhaustive over
 * them rather than a rule this file re-invents. `ontology-candidate.test.ts` drives each of the six
 * states through `decide` and asserts exactly one activates -- a test that only tried `published`
 * would pass for an implementation that accepted anything but `rejected`.
 *
 * ## The third check, which is the one that is easy to miss
 *
 * A published proposal is about a **fingerprint**. If the candidate is edited after the review closed,
 * the approval is for bytes that no longer exist, and activating would publish a document no reviewer
 * saw. So the candidate's fingerprint, the proposal's fingerprint and the published artefact's
 * fingerprint must all agree, and the refusal names the one that did not.
 */

import type { Proposal, ProposalState } from './approval.js';
import { compileOntology, type OntologyDocument } from './projection.js';
import { codePointCompare } from './terms.js';

/** A proposed change, content-addressed so a later edit is a different candidate. */
export type Candidate = {
  readonly id: string;
  readonly document: OntologyDocument;
  readonly fingerprint: string;
};

/** The asserted document, and the candidates that are not part of it. */
export type CandidateZone = {
  readonly asserted: OntologyDocument;
  readonly candidates: readonly Candidate[];
};

/** A zone over an asserted document. Copies the document, so a caller cannot mutate the zone's view. */
export function openZone(asserted: OntologyDocument): CandidateZone {
  return {
    asserted: { ...asserted, classes: [...asserted.classes], properties: [...asserted.properties] },
    candidates: [],
  };
}

/**
 * Propose a document under an id, replacing any candidate that already holds it.
 *
 * Replacement rather than refusal: a candidate is a draft, and a draft that could not be revised would
 * force every iteration to invent an id. The fingerprint is recomputed, which is what makes an edit
 * after a review started detectable at activation.
 */
export function propose(
  zone: CandidateZone,
  id: string,
  document: OntologyDocument,
): CandidateZone {
  if (id.trim() === '') throw new Error('a candidate needs an id: it is how activation names it');
  const candidate: Candidate = { id, document, fingerprint: compileOntology(document).fingerprint };
  const others = zone.candidates.filter((entry) => entry.id !== id);
  return {
    asserted: zone.asserted,
    candidates: [...others, candidate].sort((a, b) => codePointCompare(a.id, b.id)),
  };
}

/** What an ordinary read sees. Never the candidates. */
export function assertedView(zone: CandidateZone): OntologyDocument {
  return {
    ...zone.asserted,
    classes: [...zone.asserted.classes],
    properties: [...zone.asserted.properties],
  };
}

export type ActivationRefusal = 'unknown-candidate' | 'not-published' | 'fingerprint-moved';

export type Activation =
  | { readonly ok: true; readonly document: OntologyDocument }
  | {
      readonly ok: false;
      readonly reason: ActivationRefusal;
      /** The proposal's state, or `null` when there was no candidate to activate. */
      readonly state: ProposalState | null;
    };

/**
 * Activate a candidate with the proposal that reviewed it.
 *
 * Three checks, in the order that makes each refusal actionable: the candidate exists (else the id is
 * wrong), the proposal published it (else the review is not finished or not favourable), and the bytes
 * agree (else someone edited the candidate after the review).
 */
export function activate(zone: CandidateZone, candidateId: string, proposal: Proposal): Activation {
  const candidate = zone.candidates.find((entry) => entry.id === candidateId);
  if (candidate === undefined) return { ok: false, reason: 'unknown-candidate', state: null };
  if (proposal.state !== 'published') {
    return { ok: false, reason: 'not-published', state: proposal.state };
  }
  // Three fingerprints, and all three have to agree: the one the candidate has now, the one the
  // proposal reviewed, and the one the published artefact claims for the bytes it carries. The third
  // is not redundant -- an artefact whose recorded fingerprint disagrees with its own document is a
  // corruption that a state check cannot see, and it would otherwise be published as approved.
  const published = proposal.active;
  if (
    published === null ||
    proposal.fingerprint !== candidate.fingerprint ||
    published.fingerprint !== candidate.fingerprint ||
    compileOntology(published.document).fingerprint !== candidate.fingerprint
  ) {
    return { ok: false, reason: 'fingerprint-moved', state: proposal.state };
  }
  return { ok: true, document: published.document };
}
