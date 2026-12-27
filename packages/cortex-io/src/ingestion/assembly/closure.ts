/**
 * Gate 3, closure: the OWL 2 RL fixpoint over declared quads, and the document diff that a change
 * plan is read from.
 *
 * ## Why the closure is one call with a named refusal
 *
 * `materializeRl` is a fixpoint over a canonical set: each iteration derives from the current
 * closure, unions, canonicalises, and stops when `fingerprintQuads` stops moving. Two properties
 * follow and both are the product's, not an optimisation's. The closure is a function of the input
 * set, so two arms that start from the same quads get the same quads and the same 64-hex
 * fingerprint; and reaching the iteration cap is *reported* (`reachedFixpoint: false`) rather than
 * thrown, so a comparison carries the number instead of an outage.
 *
 * The one place the closure can be partial without being wrong is the quadratic datatype rule:
 * `dt-diff` compares pairs of distinct same-datatype literals up to `datatypePairLimit`, and a run
 * that hits the bound compared a prefix of the pairs. The kernel guards that with
 * `materializeRlGuarded`, whose `onTruncated: 'refuse'` turns the bound into a named refusal
 * instead of a complete-looking closure. This seam requires the caller to choose `'report'` or
 * `'refuse'`: a host that treats the closure as a complete entailment must say so by name, and a
 * host that reads it as a measurement keeps the boolean in `datatypePairs.truncated`. There is no
 * default here for the same reason `foldDeclaredQuads` has none — the default that hides the
 * truncation is the one a reviewer cannot recover from the report.
 *
 * ## Why the seed fingerprint travels with the closure
 *
 * `fingerprintQuads` over the input is the content address of what was asserted; `closure.fingerprint`
 * is the address of what was entailed. Keeping both in one assembly is what lets a later diff say
 * "these two runs asserted different quads" separately from "these two runs entailed different
 * quads", and it gives the second caller of `fingerprintQuads` a purpose that is not a second
 * implementation of the kernel's own hash.
 *
 * ## Why the document diff carries fingerprints
 *
 * `diffDocuments` returns the ordered change list between two declared ontology documents — removed
 * classes, added classes, relabels, superclass sets, the same four groups for properties — and no
 * version identity. A change plan needs both: what changed and between which two versions, because
 * a patch names its base fingerprint and a rollback names the version it returns to. The two
 * fingerprints come from `compileDeclaredOntology`, the gate 1 seam, so the address a diff reports
 * is the same address a compiled model reports; computing it a second way here would be a second
 * authority on what a model hashes to.
 *
 * ## What this module does not decide
 *
 * It does not order the change list, filter it, or decide which changes are risky: `diffDocuments`
 * owns the order and the change vocabulary, and a risk class is an approval question. It does not
 * deduplicate or canonicalise the input quads before fingerprinting either: `fingerprintQuads`
 * canonicalises, duplicates collapse, and order does not matter.
 */

import {
  diffDocuments,
  fingerprintQuads,
  materializeRlGuarded,
  type OntologyChange,
  type OntologyDocument,
  type Quad,
  type RlClosure,
  type RlGuardOptions,
} from '@agentix-e/cortex-core/ontology';

import { compileDeclaredOntology } from './ontology.js';

/**
 * The guarded closure's options, with the truncation reading required.
 *
 * `report` keeps the closure and sets `datatypePairs.truncated`; `refuse` returns the kernel's
 * named refusal instead of a closure that compared only a prefix of the pairs.
 */
export type ClosureOptions = Omit<RlGuardOptions, 'onTruncated'> & {
  readonly onTruncated: 'report' | 'refuse';
};

/** A completed closure with the content address of the quads it started from. */
export type ClosureAssembly = {
  readonly seedFingerprint: string;
  readonly closure: RlClosure;
};

/** Either the closure, or the named refusal a truncated guarded run returns. */
export type ClosureOutcome =
  | { readonly ok: true; readonly assembly: ClosureAssembly }
  | { readonly ok: false; readonly reason: string };

/** Materialise the OWL 2 RL closure of declared quads, refusing a truncated run under `refuse`. */
export function materializeDeclaredClosure(
  quads: readonly Quad[],
  options: ClosureOptions,
): ClosureOutcome {
  const reading = materializeRlGuarded(quads, options);
  if ('refused' in reading) {
    return { ok: false, reason: reading.reason };
  }
  return {
    ok: true,
    assembly: { seedFingerprint: fingerprintQuads(quads), closure: reading },
  };
}

/** Two declared models and what changed between them, each with its compiled fingerprint. */
export type DocumentDiff = {
  readonly from: string;
  readonly to: string;
  readonly changes: readonly OntologyChange[];
};

/** Diff two declared ontology documents in the kernel's order, naming both compiled versions. */
export function diffDeclaredDocuments(from: OntologyDocument, to: OntologyDocument): DocumentDiff {
  return {
    from: compileDeclaredOntology(from).fingerprint,
    to: compileDeclaredOntology(to).fingerprint,
    changes: diffDocuments(from, to),
  };
}
