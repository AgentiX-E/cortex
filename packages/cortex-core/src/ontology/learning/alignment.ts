/**
 * Alignment candidates live in a zone, and the zone is not the graph.
 *
 * ## The one thing this file must not do
 *
 * Merge. A system that proposes "these two classes mean the same thing" and then writes the proposal
 * into the graph has no way to tell, afterwards, which triples it was told and which it guessed. Every
 * downstream count then inherits the guess: a conformance run measures the merged model, a query
 * expands through an equivalence nobody approved, and the provenance of the whole answer is
 * unrecoverable. `O-09` already forbids a candidate TBox from activating itself; this file is the
 * same rule for the *cross-ontology* case, where the temptation is strongest because the two documents
 * are already in memory and the equivalence is one quad away.
 *
 * So a proposal is a `AlignmentZone`: a value that names two documents and holds candidates, and that
 * contains no axioms. The only function that turns a candidate into a quad is `checkAlignment`, and it
 * does so **in a merged copy**, never in either input.
 *
 * ## Why `crossover` is the acceptance number
 *
 * "Candidates isolated from the asserted graph" is otherwise a sentence about intent. The measurable
 * form is a count of candidates that cross the boundary without a decision, and there are exactly
 * three ways to do that:
 *
 * 1. **Self-correspondence**: the candidate maps a class to itself (`source === target`). It states
 *    nothing, and a zone full of them inflates the match count of any evaluation that counts
 *    candidates rather than checking them.
 * 2. **Already stated**: the axiom the candidate proposes is already in one of the asserted graphs.
 *    This is the honest case for a bridge document, and it is still a cross-over: the candidate is
 *    the asserted graph's assertion wearing a proposal's clothes, and approving it would record a
 *    decision nobody made.
 * 3. **Dangling**: an endpoint is not a declared class of its own document, so the candidate refers to
 *    a reference that does not exist on the side it claims to come from.
 *
 * A fresh proposal from `proposeAlignments` has `crossover === 0` by construction, and a test asserts
 * it rather than trusting the construction.
 *
 * ## Why the proposer is lexical and says so
 *
 * A model-based proposer is a runner cost, and this layer has no runner. What it can do offline, and
 * what every OAEI baseline does, is match on labels: exactly, or after case folding. The *cue* is
 * carried on the candidate, so a downstream reader knows a folded match is not an exact one. Labels
 * are also where the classical baseline fails: two classes that share a label are ambiguous evidence,
 * so an ambiguous label proposes nothing at all rather than picking the first candidate — the
 * "confident guess" failure that turns a baseline into a false-positive generator.
 *
 * ## Why the logical criteria are three numbers and not one
 *
 * `O-08` asks for consistency and conservativity, and they are different questions:
 *
 * - **Consistency** is "does the alignment empty a class". It is checked against disjointness the
 *   caller's graph asserts, because OWL 2 RL cannot derive `false` from a TBox alone: `cax-dw` needs an
 *   instance. A class that becomes unsatisfiable is the TBox form of the same defect, and it is
 *   decidable with the machinery this layer already has.
 * - **Conservativity** is "does the merge say something new about one side in that side's own
 *   vocabulary". This is the criterion that catches a *useful-looking* alignment: merging `A ≡ B`
 *   where `B` has a superclass `D` silently adds `A ⊑ D`, which mentions only source vocabulary and is
 *   not derivable from the source. A merge that does that is not an extension of the source; it is a
 *   rewrite of it.
 *
 *   The baseline for "new" is the merge **without the alignment**, not the side alone. The difference
 *   is attribution, and it is measurable: a caller who asserts data makes a class an individual, and
 *   OWL 2 RL then derives `A rdf:type A` and `A rdf:type owl:Thing` — quads the source alone cannot
 *   derive and that have nothing to do with the alignment. Blaming the alignment for the caller's own
 *   graph would make conservativity a function of how much data the caller happened to pass.
 * - **Added** is what the merge buys: entailments that neither side derives alone. Reported, not
 *   judged, because an alignment that adds nothing is a legitimate outcome (the documents may already
 *   agree) and a threshold on it would be a number nobody measured.
 */

import { sha256Hex } from '../../cache/sha256.js';
import {
  OWL,
  RDF,
  RDFS,
  XSD,
  canonicalQuads,
  codePointCompare,
  iri,
  quadKey,
  type Quad,
} from '../terms.js';
import { exportOWL, type OntologyDocument } from '../projection.js';
import { materializeRl } from '../rl.js';

/** How a candidate relates two classes. Three members, which are the three a merge can act on. */
type AlignmentRelation = 'same-as' | 'source-under-target' | 'target-under-source';

/** One sentence per relation, which is the definition of the enum. */
export const ALIGNMENT_RELATION_MEANING: Readonly<Record<AlignmentRelation, string>> =
  Object.freeze({
    'same-as': 'every instance of either class is an instance of the other',
    'source-under-target': 'every instance of the source class is an instance of the target class',
    'target-under-source': 'every instance of the target class is an instance of the source class',
  });

/** What made the proposer pair two classes. Carried, because a folded match is weaker evidence. */
type AlignmentCue = 'label-exact' | 'label-folded';

/** One correspondence, with the evidence that produced it. */
type AlignmentCandidate = {
  /** Content-addressed: the same relation between the same two classes is the same candidate. */
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly relation: AlignmentRelation;
  readonly cue: AlignmentCue;
};

/** The proposal: two documents named, candidates held, no axioms anywhere. */
export type AlignmentZone = {
  readonly sourceId: string;
  readonly targetId: string;
  readonly candidates: readonly AlignmentCandidate[];
};

/** Either the zone, or why it could not be built. */
type ProposalRefusal = 'same-document';

/** One sentence per refusal, which is the definition of the enum. */
export const PROPOSAL_REFUSAL_MEANING: Readonly<Record<ProposalRefusal, string>> = Object.freeze({
  'same-document':
    'the two documents declare the same identifier, so every candidate would be a self-correspondence',
});

type ProposalReading =
  | { readonly ok: true; readonly zone: AlignmentZone }
  | { readonly ok: false; readonly reason: ProposalRefusal; readonly detail: string };

/** Why a candidate crossed the boundary. Three members, one per way; see the module comment. */
type CrossOverKind = 'self-correspondence' | 'already-stated' | 'dangling';

/** One sentence per kind, which is the definition of the enum. */
export const CROSSOVER_MEANING: Readonly<Record<CrossOverKind, string>> = Object.freeze({
  'self-correspondence': 'the candidate relates a class to itself, so it proposes nothing',
  'already-stated':
    'the axiom the candidate proposes is already asserted, so approving it decides nothing',
  dangling: 'an endpoint is not a declared class of the document the candidate claims it from',
});

type CrossOverWitness = {
  readonly candidate: string;
  readonly kind: CrossOverKind;
  readonly detail: string;
};

/** How many candidates crossed, and why, per candidate rather than per condition. */
type AlignmentCrossOver = {
  readonly redundant: number;
  readonly dangling: number;
  /** `redundant + dangling`. Zero is the capability's acceptance. */
  readonly crossover: number;
  readonly witnesses: readonly CrossOverWitness[];
};

/** A defect the alignment would introduce, with the evidence that shows it. */
type AlignmentViolation = {
  /** The candidate that caused it, or `null` when a false-headed rule fired over the merge itself. */
  readonly candidate: string | null;
  readonly kind: 'emptied-class' | 'inconsistent';
  readonly detail: string;
};

export type AlignmentCheckOptions = {
  /**
   * Quads the caller's graph asserts beyond the two documents: bridge axioms, disjointness,
   * individuals. They take part in the merged graph only, never in either side's own closure, because
   * they are not either document's content.
   */
  readonly asserted?: readonly Quad[];
  /** How many leaked entailments to list. The count is never truncated. */
  readonly examples?: number;
};

export type AlignmentCheck = {
  readonly candidates: number;
  readonly violations: readonly AlignmentViolation[];
  /** Quads the merge derives that neither side derives alone. Reported, not judged. */
  readonly added: number;
  /** Entailments in the merge that mention only one side's vocabulary and that side cannot derive. */
  readonly leaked: readonly string[];
  readonly leakedCount: number;
  /** True when `leaked` was capped by `examples` and the count is larger than the list. */
  readonly truncated: boolean;
  /** `leakedCount === 0`. */
  readonly conservative: boolean;
};

/** The label a cue is decided on: trimmed, whitespace-collapsed, case-folded. */
function foldLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The label a class is matched on: its own, or the last segment of its identifier.
 *
 * Both separators are considered because an IRI uses either. Taking only `#` made a class in
 * `http://ex/onto/Person` fall back to its whole IRI as a label, which never matched anything and
 * looked like a document with no labels at all.
 */
function labelOf(entry: { readonly id: string; readonly label?: string }): string {
  if (entry.label !== undefined) return entry.label;
  return entry.id.slice(Math.max(entry.id.lastIndexOf('#'), entry.id.lastIndexOf('/')) + 1);
}

/** Label index, keeping only the labels that name exactly one class on that side. */
function unambiguous(doc: OntologyDocument): Map<string, { id: string; exact: string }> {
  const seen = new Map<string, { id: string; exact: string } | null>();
  for (const entry of doc.classes) {
    const exact = labelOf(entry);
    const key = foldLabel(exact);
    if (key === '') continue;
    seen.set(key, seen.has(key) ? null : { id: entry.id, exact });
  }
  const out = new Map<string, { id: string; exact: string }>();
  for (const [key, value] of seen) if (value !== null) out.set(key, value);
  return out;
}

function candidateOf(
  source: string,
  target: string,
  relation: AlignmentRelation,
  cue: AlignmentCue,
): AlignmentCandidate {
  const id = `ALIGN:${sha256Hex(`${relation}|${source}|${target}`).slice(0, 12)}`;
  return Object.freeze({ id, source, target, relation, cue });
}

/** The axiom a candidate proposes. The only place a candidate becomes a quad. */
export function alignmentAxiom(candidate: AlignmentCandidate): Quad {
  if (candidate.relation === 'same-as') {
    return { s: iri(candidate.source), p: iri(`${OWL}equivalentClass`), o: iri(candidate.target) };
  }
  if (candidate.relation === 'source-under-target') {
    return { s: iri(candidate.source), p: iri(`${RDFS}subClassOf`), o: iri(candidate.target) };
  }
  return { s: iri(candidate.target), p: iri(`${RDFS}subClassOf`), o: iri(candidate.source) };
}

/**
 * Propose alignments between two documents on label evidence alone.
 *
 * A label that names more than one class on either side proposes nothing: with two classes called
 * `Person` in the target, a match on `Person` is a coin flip, and a baseline that flips coins is a
 * false-positive generator whose precision is invisible in a candidate count.
 */
export function proposeAlignments(
  source: OntologyDocument,
  target: OntologyDocument,
): ProposalReading {
  if (source.id === target.id) {
    return {
      ok: false,
      reason: 'same-document',
      detail: `${JSON.stringify(source.id)} is both documents' identifier. ${PROPOSAL_REFUSAL_MEANING['same-document']}`,
    };
  }
  const sourceLabels = unambiguous(source);
  const targetLabels = unambiguous(target);
  const candidates: AlignmentCandidate[] = [];
  for (const [key, left] of sourceLabels) {
    const right = targetLabels.get(key);
    if (right === undefined) continue;
    // A shared IRI is not a correspondence: the two documents already name one node, and proposing it
    // would be the self-correspondence `alignmentCrossOver` counts.
    if (left.id === right.id) continue;
    const cue: AlignmentCue = left.exact === right.exact ? 'label-exact' : 'label-folded';
    candidates.push(candidateOf(left.id, right.id, 'same-as', cue));
  }
  // Sorted by the source identifier alone, which is total here: a folded label proposes at most one
  // candidate (an ambiguous label proposes none), so two candidates cannot share a source. A second
  // tie-break would be a branch no input can reach, and the census refuses that as an orphan.
  candidates.sort((a, b) => codePointCompare(a.source, b.source));
  return {
    ok: true,
    zone: Object.freeze({
      sourceId: source.id,
      targetId: target.id,
      candidates: Object.freeze(candidates),
    }),
  };
}

function declaredClasses(document: OntologyDocument): ReadonlySet<string> {
  return new Set(document.classes.map((entry) => entry.id));
}

function stated(source: OntologyDocument, target: OntologyDocument): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const quad of exportOWL(source)) keys.add(quadKey(quad));
  for (const quad of exportOWL(target)) keys.add(quadKey(quad));
  return keys;
}

/**
 * Count the candidates that cross the boundary between the zone and the asserted graphs.
 *
 * One classification per candidate, in that order: dangling first, because an endpoint that does not
 * exist is the defect that makes the other two unanswerable; then self-correspondence; then
 * already-stated.
 */
export function alignmentCrossOver(
  source: OntologyDocument,
  target: OntologyDocument,
  zone: AlignmentZone,
): AlignmentCrossOver {
  const sourceClasses = declaredClasses(source);
  const targetClasses = declaredClasses(target);
  const asserted = stated(source, target);
  const witnesses: CrossOverWitness[] = [];
  let redundant = 0;
  let dangling = 0;
  for (const candidate of zone.candidates) {
    if (!sourceClasses.has(candidate.source)) {
      dangling += 1;
      witnesses.push({
        candidate: candidate.id,
        kind: 'dangling',
        detail: `${JSON.stringify(candidate.source)} is not a class of ${JSON.stringify(source.id)}. ${CROSSOVER_MEANING.dangling}`,
      });
      continue;
    }
    if (!targetClasses.has(candidate.target)) {
      dangling += 1;
      witnesses.push({
        candidate: candidate.id,
        kind: 'dangling',
        detail: `${JSON.stringify(candidate.target)} is not a class of ${JSON.stringify(target.id)}. ${CROSSOVER_MEANING.dangling}`,
      });
      continue;
    }
    if (candidate.source === candidate.target) {
      redundant += 1;
      witnesses.push({
        candidate: candidate.id,
        kind: 'self-correspondence',
        detail: `${JSON.stringify(candidate.source)} is related to itself. ${CROSSOVER_MEANING['self-correspondence']}`,
      });
      continue;
    }
    if (asserted.has(quadKey(alignmentAxiom(candidate)))) {
      redundant += 1;
      witnesses.push({
        candidate: candidate.id,
        kind: 'already-stated',
        detail: `${quadKey(alignmentAxiom(candidate))} is already asserted. ${CROSSOVER_MEANING['already-stated']}`,
      });
    }
  }
  return {
    redundant,
    dangling,
    crossover: redundant + dangling,
    witnesses: Object.freeze(witnesses),
  };
}

/** The class IRIs an alignment acts on, which is what a vocabulary test needs. */
function vocabularyOf(document: OntologyDocument): ReadonlySet<string> {
  const out = new Set<string>();
  for (const entry of document.classes) out.add(entry.id);
  for (const property of document.properties) out.add(property.id);
  return out;
}

const LANGUAGE_PREFIXES = [RDF, RDFS, OWL, XSD] as const;

function isLanguage(iriValue: string): boolean {
  return LANGUAGE_PREFIXES.some((prefix) => iriValue.startsWith(prefix));
}

/**
 * Whether a quad speaks only about one side's model.
 *
 * Four conditions, and every one of them was added because without it the criterion admitted a quad
 * that is not about the model at all:
 *
 * - The subject must be an IRI the side declares. A quad with a **literal subject** is a statement
 *   about a datatype value — OWL 2 RL's `dt-diff` derives `"Customer" owl:differentFrom "customer"`
 *   the moment two documents put both spellings in one graph — and counting those made every merge
 *   look non-conservative at a rate proportional to how many labels it carried.
 * - The predicate must be language or the side's own. `rdfs:subClassOf` and `owl:equivalentClass` are
 *   the language; a property from the *other* document is not, and a quad that uses one is about that
 *   document however its subject is spelled.
 * - A literal object counts only when the predicate is a property the side declares. A literal is a
 *   value of a data property, and a literal sitting where an IRI belongs (`owl:disjointWith "x"`) is a
 *   malformed quad rather than a statement about the model — counting it would make a caller's typo
 *   look like a non-conservative merge.
 * - A blank object is refused: it names a class expression whose vocabulary is somewhere else.
 *   A triple term object is refused for the same reason: its vocabulary is nested inside it.
 */
function mentionsOnly(quad: Quad, vocabulary: ReadonlySet<string>): boolean {
  if (quad.s.kind !== 'iri' || !vocabulary.has(quad.s.value)) return false;
  if (quad.p.kind !== 'iri') return false;
  if (!isLanguage(quad.p.value) && !vocabulary.has(quad.p.value)) return false;
  if (quad.o.kind === 'literal') return vocabulary.has(quad.p.value);
  if (quad.o.kind === 'blank' || quad.o.kind === 'triple') return false;
  return vocabulary.has(quad.o.value) || isLanguage(quad.o.value);
}

function pairKey(left: string, right: string): string {
  return codePointCompare(left, right) <= 0 ? `${left}|${right}` : `${right}|${left}`;
}

/** The class a candidate empties, or `null` when the asserted disjointness does not apply. */
function empties(candidate: AlignmentCandidate, disjoint: ReadonlySet<string>): string | null {
  if (!disjoint.has(pairKey(candidate.source, candidate.target))) return null;
  // All three relations imply at least one direction of subsumption, and disjointness turns either
  // direction into an empty class. `same-as` empties both; naming the source is enough to locate it.
  return candidate.relation === 'target-under-source' ? candidate.target : candidate.source;
}

/**
 * The logical criteria: does the merge empty a class, contradict the graph, or rewrite one side.
 *
 * The two consistency criteria are deliberately different in kind. Disjointness is a TBox statement
 * this layer can decide exactly, so an emptied class is a violation with a named witness. The RL
 * closure then re-checks the merged graph for the seventeen false-headed rules, which is what catches
 * an alignment that makes an *individual* a member of two disjoint classes — a case no TBox check can
 * see. Reporting only the first would miss every defect that needs data; reporting only the second
 * would miss every defect the data has not arrived for yet.
 */
export function checkAlignment(
  source: OntologyDocument,
  target: OntologyDocument,
  zone: AlignmentZone,
  options: AlignmentCheckOptions = {},
): AlignmentCheck {
  const asserted = options.asserted ?? [];
  const examples = options.examples ?? 10;
  const sourceQuads = exportOWL(source);
  const targetQuads = exportOWL(target);
  const merged = canonicalQuads([
    ...sourceQuads,
    ...targetQuads,
    ...asserted,
    ...zone.candidates.map(alignmentAxiom),
  ]);
  const mergedClosure = materializeRl(merged);
  const sourceClosure = materializeRl(sourceQuads);
  const targetClosure = materializeRl(targetQuads);
  const baseline = materializeRl(canonicalQuads([...sourceQuads, ...targetQuads, ...asserted]));

  const sourceKeys = new Set(sourceClosure.quads.map(quadKey));
  const targetKeys = new Set(targetClosure.quads.map(quadKey));
  const baselineKeys = new Set(baseline.quads.map(quadKey));
  const statedKeys = new Set(merged.map(quadKey));
  const sourceVocabulary = vocabularyOf(source);
  const targetVocabulary = vocabularyOf(target);

  let added = 0;
  let leakedCount = 0;
  const leaked: string[] = [];
  const counted = new Set<string>();
  for (const quad of mergedClosure.quads) {
    const key = quadKey(quad);
    // A subject that is not an IRI is a datatype-value comparison (`dt-diff` between two labels), not
    // an entailment about either model. Counting those would make an empty zone report that the merge
    // bought two entailments, which is how a number stops meaning what its name says.
    if (
      quad.s.kind === 'iri' &&
      !statedKeys.has(key) &&
      !sourceKeys.has(key) &&
      !targetKeys.has(key)
    ) {
      added += 1;
    }
    // Only what the alignment changed counts: a quad the merge already derived without the zone is
    // the caller's graph talking, not the proposal's.
    if (baselineKeys.has(key) || counted.has(key)) continue;
    const side = mentionsOnly(quad, sourceVocabulary)
      ? 'source'
      : mentionsOnly(quad, targetVocabulary)
        ? 'target'
        : null;
    if (side === null) continue;
    counted.add(key);
    leakedCount += 1;
    if (leaked.length < examples) leaked.push(`${side}: ${key}`);
  }

  const disjoint = new Set<string>();
  for (const quad of merged) {
    if (quad.p.kind !== 'iri' || quad.p.value !== `${OWL}disjointWith`) continue;
    if (quad.s.kind !== 'iri' || quad.o.kind !== 'iri') continue;
    disjoint.add(pairKey(quad.s.value, quad.o.value));
  }

  const violations: AlignmentViolation[] = [];
  for (const candidate of zone.candidates) {
    const empty = empties(candidate, disjoint);
    if (empty === null) continue;
    violations.push({
      candidate: candidate.id,
      kind: 'emptied-class',
      detail: `${JSON.stringify(empty)} is disjoint with the class the candidate relates it to, so the candidate makes it unsatisfiable`,
    });
  }
  for (const witness of mergedClosure.inconsistencies) {
    violations.push({
      candidate: null,
      kind: 'inconsistent',
      detail: `OWL 2 RL rule ${witness.ruleId} concludes false over ${witness.quads.map(quadKey).join(', ')}`,
    });
  }

  return {
    candidates: zone.candidates.length,
    violations: Object.freeze(violations),
    added,
    leaked: Object.freeze(leaked),
    leakedCount,
    truncated: leakedCount > leaked.length,
    conservative: leakedCount === 0,
  };
}
