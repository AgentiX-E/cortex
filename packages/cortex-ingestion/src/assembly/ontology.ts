/**
 * Gate 1's ontology compile and graph fold through the ingestion seam: the two kernel calls that
 * turn caller-declared models and host-held quads into the values later gates consume.
 *
 * ## Why these seams exist when the kernel functions already take plain values
 *
 * Gate 1 is three calls, not one: `declareDocuments` reads the corpus, `compileOntology` turns a
 * declared model into shapes and a fingerprint, and `foldNamedGraphs` folds whatever graph
 * components the host holds into one canonical triple set with its provenance. The ingestion layer
 * is where the gate is assembled for a host — the CLI reads the declaration files — so naming the
 * two remaining calls here keeps the gate's three steps visible in one package and leaves every
 * verdict with the kernel.
 *
 * ## No policy default
 *
 * `foldNamedGraphs` defaults to `default-graph`, and this seam deliberately does not repeat that
 * default: folding a named graph silently is the failure the kernel's `refuse` policy exists to
 * make visible, and a host that loses its policy argument should be stopped by the type system
 * rather than by reading a provenance block after the fact. The policy is a required argument.
 *
 * ## What is not checked here
 *
 * `compileOntology` is typed over an `OntologyDocument` and does not validate a runtime value, so
 * the declaration is passed through untouched: a host reading JSON owns the shape of what it
 * parsed, and the kernel owns the sorting, the shapes and the fingerprint. Adding a second reader
 * here would be a second authority on what a model is.
 */

import {
  compileOntology,
  foldNamedGraphs,
  type CompiledOntology,
  type FoldPolicy,
  type FoldReading,
  type GraphQuad,
  type OntologyDocument,
} from '@agentix-e/cortex-core/ontology';

/** Gate 1's model compile: one class shape per class, property constraints, and a fingerprint. */
export function compileDeclaredOntology(document: OntologyDocument): CompiledOntology {
  return compileOntology(document);
}

/** Gate 1's fold: canonical triples plus per-graph provenance, or a named refusal under `refuse`. */
export function foldDeclaredQuads(quads: readonly GraphQuad[], policy: FoldPolicy): FoldReading {
  return foldNamedGraphs(quads, policy);
}
