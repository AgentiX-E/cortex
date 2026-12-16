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
import { exportOWL, type OntologyDocument, type OntologyProperty } from '../projection.js';
import { materializeRl } from '../rl.js';

/** How a candidate relates two classes. Three members, which are the three a merge can act on. */
type AlignmentRelation = 'same-as' | 'source-under-target' | 'target-under-source';

/** Which kind of entity a candidate relates; classes and properties live in separate alphabets. */
type AlignmentEntity = 'class' | 'property';

/** One sentence per relation, which is the definition of the enum. */
export const ALIGNMENT_RELATION_MEANING: Readonly<Record<AlignmentRelation, string>> =
  Object.freeze({
    'same-as': 'every instance of either class is an instance of the other',
    'source-under-target': 'every instance of the source class is an instance of the target class',
    'target-under-source': 'every instance of the target class is an instance of the source class',
  });

/** What made the proposer pair two classes. Carried, because a weaker cue is weaker evidence. */
type AlignmentCue = 'label-exact' | 'label-folded' | 'label-token' | 'caller-supplied';

/** One correspondence, with the evidence that produced it. */
type AlignmentCandidate = {
  /** Content-addressed: the same relation between the same two entities is the same candidate. */
  readonly id: string;
  readonly entity: AlignmentEntity;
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
type ProposalRefusal = 'same-document' | 'zone-mismatch';

/** One sentence per refusal, which is the definition of the enum. */
export const PROPOSAL_REFUSAL_MEANING: Readonly<Record<ProposalRefusal, string>> = Object.freeze({
  'same-document':
    'the two documents declare the same identifier, so every candidate would be a self-correspondence',
  'zone-mismatch': 'the class alignment names documents other than the two passed in',
});

type ProposalReading =
  | { readonly ok: true; readonly zone: AlignmentZone }
  | { readonly ok: false; readonly reason: ProposalRefusal; readonly detail: string };

/** Why a candidate crossed the boundary. Three members, one per way; see the module comment. */
type CrossOverKind = 'self-correspondence' | 'already-stated' | 'dangling';

/** One sentence per kind, which is the definition of the enum. */
export const CROSSOVER_MEANING: Readonly<Record<CrossOverKind, string>> = Object.freeze({
  'self-correspondence': 'the candidate relates an entity to itself, so it proposes nothing',
  'already-stated':
    'the axiom the candidate proposes is already asserted, so approving it decides nothing',
  dangling:
    'an endpoint is not a declared entity of the kind the candidate claims it from in its document',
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

/** The folded label, or `null` when a label has no text at all. */
function foldKey(text: string): string | null {
  const key = foldLabel(text);
  return key === '' ? null : key;
}

/**
 * The token key of a label: words split at camelCase, digit and separator boundaries, lower-cased.
 *
 * The Conference ontologies name the same concept with different joiners and casing
 * (`ProgramCommitteeMember` against `Program_Committee_member`, `SocialEvent` against
 * `Social_Event`). Word order is kept: `PaperAuthor` and `AuthorPaper` share a token set but not a
 * reading, and a set comparison would pair them on no evidence.
 */
function tokenKey(text: string): string | null {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .replace(/[^A-Za-z0-9]+/gu, ' ');
  const words = spaced
    .split(' ')
    .filter((word) => word !== '')
    .map((word) => word.toLowerCase());
  return words.length === 0 ? null : words.join(' ');
}

type LabelledEntity = { readonly id: string; readonly label?: string };

/** Label index, keeping only the labels whose key names exactly one entity on that side. */
function unambiguous(
  entries: readonly LabelledEntity[],
  keyOf: (text: string) => string | null,
): Map<string, { id: string; exact: string }> {
  const seen = new Map<string, { id: string; exact: string } | null>();
  for (const entry of entries) {
    const exact = labelOf(entry);
    const key = keyOf(exact);
    if (key === null) continue;
    seen.set(key, seen.has(key) ? null : { id: entry.id, exact });
  }
  const out = new Map<string, { id: string; exact: string }>();
  for (const [key, value] of seen) if (value !== null) out.set(key, value);
  return out;
}

function candidateOf(
  entity: AlignmentEntity,
  source: string,
  target: string,
  relation: AlignmentRelation,
  cue: AlignmentCue,
): AlignmentCandidate {
  const id = `ALIGN:${sha256Hex(`${entity}|${relation}|${source}|${target}`).slice(0, 12)}`;
  return Object.freeze({ id, entity, source, target, relation, cue });
}

/** The axiom a candidate proposes. The only place a candidate becomes a quad. */
export function alignmentAxiom(candidate: AlignmentCandidate): Quad {
  if (candidate.entity === 'property') {
    if (candidate.relation === 'same-as') {
      return {
        s: iri(candidate.source),
        p: iri(`${OWL}equivalentProperty`),
        o: iri(candidate.target),
      };
    }
    if (candidate.relation === 'source-under-target') {
      return {
        s: iri(candidate.source),
        p: iri(`${RDFS}subPropertyOf`),
        o: iri(candidate.target),
      };
    }
    return {
      s: iri(candidate.target),
      p: iri(`${RDFS}subPropertyOf`),
      o: iri(candidate.source),
    };
  }
  if (candidate.relation === 'same-as') {
    return { s: iri(candidate.source), p: iri(`${OWL}equivalentClass`), o: iri(candidate.target) };
  }
  if (candidate.relation === 'source-under-target') {
    return { s: iri(candidate.source), p: iri(`${RDFS}subClassOf`), o: iri(candidate.target) };
  }
  return { s: iri(candidate.target), p: iri(`${RDFS}subClassOf`), o: iri(candidate.source) };
}

/**
 * Propose alignments between two documents on label evidence alone: exact, folded, then token-normal.
 *
 * A label that names more than one class on either side proposes nothing: with two classes called
 * `Person` in the target, a match on `Person` is a coin flip, and a baseline that flips coins is a
 * false-positive generator whose precision is invisible in a candidate count. The token-normal
 * layer is tried only when the folded key matched nothing, so an exact or folded reading keeps the
 * stronger cue; an ambiguous token key on either side proposes nothing for the same reason.
 */
function lexicalCandidates(
  sourceEntries: readonly LabelledEntity[],
  targetEntries: readonly LabelledEntity[],
  entity: AlignmentEntity,
): AlignmentCandidate[] {
  const sourceFolded = unambiguous(sourceEntries, foldKey);
  const targetFolded = unambiguous(targetEntries, foldKey);
  const sourceTokens = unambiguous(sourceEntries, tokenKey);
  const targetTokens = unambiguous(targetEntries, tokenKey);
  const candidates: AlignmentCandidate[] = [];
  for (const entry of sourceEntries) {
    const exact = labelOf(entry);
    const folded = foldKey(exact);
    if (folded === null) continue;
    const left = sourceFolded.get(folded);
    if (left?.id !== entry.id) continue;
    const right = targetFolded.get(folded);
    if (right !== undefined) {
      // A shared IRI is not a correspondence: the two documents already name one node, and proposing
      // it would be the self-correspondence `alignmentCrossOver` counts.
      if (right.id === entry.id) continue;
      const cue: AlignmentCue = left.exact === right.exact ? 'label-exact' : 'label-folded';
      candidates.push(candidateOf(entity, left.id, right.id, 'same-as', cue));
      continue;
    }
    const tokens = tokenKey(exact);
    if (tokens === null) continue;
    const leftTokens = sourceTokens.get(tokens);
    if (leftTokens?.id !== entry.id) continue;
    const rightTokens = targetTokens.get(tokens);
    if (rightTokens !== undefined && rightTokens.id !== entry.id) {
      candidates.push(candidateOf(entity, left.id, rightTokens.id, 'same-as', 'label-token'));
    }
  }
  // Sorted by the source identifier alone, which is total here: the proposer yields at most one
  // candidate per source (an ambiguous label proposes none), so two candidates cannot share a source.
  // A second tie-break would be a branch no input can reach, and the census refuses that as an orphan.
  candidates.sort((a, b) => codePointCompare(a.source, b.source));
  return candidates;
}

function proposalOf(
  source: OntologyDocument,
  target: OntologyDocument,
  candidates: AlignmentCandidate[],
): ProposalReading {
  if (source.id === target.id) {
    return {
      ok: false,
      reason: 'same-document',
      detail: `${JSON.stringify(source.id)} is both documents' identifier. ${PROPOSAL_REFUSAL_MEANING['same-document']}`,
    };
  }
  return {
    ok: true,
    zone: Object.freeze({
      sourceId: source.id,
      targetId: target.id,
      candidates: Object.freeze(candidates),
    }),
  };
}

export function proposeAlignments(
  source: OntologyDocument,
  target: OntologyDocument,
): ProposalReading {
  return proposalOf(source, target, lexicalCandidates(source.classes, target.classes, 'class'));
}

function classCorrespondence(classes: AlignmentZone): Map<string, string> {
  const seen = new Map<string, string | null>();
  for (const candidate of classes.candidates) {
    if (candidate.entity !== 'class') continue;
    seen.set(candidate.source, seen.has(candidate.source) ? null : candidate.target);
  }
  const out = new Map<string, string>();
  for (const [source, target] of seen) if (target !== null) out.set(source, target);
  return out;
}

function compatibleProperty(
  left: OntologyProperty,
  right: OntologyProperty,
  classes: ReadonlyMap<string, string>,
): boolean {
  if (left.kind !== right.kind) return false;
  if (classes.get(left.domain) !== right.domain) return false;
  if (left.kind === 'datatype') return left.range === right.range;
  return classes.get(left.range) === right.range;
}

/**
 * Propose property alignments corroborated by a class alignment.
 *
 * Properties are matched within their own alphabet and only when the class alignment already
 * relates both structural endpoints: the domain classes must correspond, and the range must be the
 * same XSD datatype for datatype properties or a corresponding class for object properties. A
 * shared property name alone is not enough — the OAEI vocabularies contain identical local names
 * whose domains and ranges disagree outright — so a property proposal is made only where the
 * class correspondence and the name agree. The returned zone holds property candidates only;
 * `alignmentAxiom` turns a same-as property candidate into `owl:equivalentProperty` and a
 * directed one into `rdfs:subPropertyOf`.
 */
export function proposePropertyAlignments(
  source: OntologyDocument,
  target: OntologyDocument,
  classes: AlignmentZone,
): ProposalReading {
  if (source.id === target.id) return proposalOf(source, target, []);
  if (classes.sourceId !== source.id || classes.targetId !== target.id) {
    return {
      ok: false,
      reason: 'zone-mismatch',
      detail: `class alignment names ${JSON.stringify(classes.sourceId)} / ${JSON.stringify(classes.targetId)}, not the ${JSON.stringify(source.id)} / ${JSON.stringify(target.id)} passed in. ${PROPOSAL_REFUSAL_MEANING['zone-mismatch']}`,
    };
  }
  const correspondence = classCorrespondence(classes);
  const sourceById = new Map(source.properties.map((entry) => [entry.id, entry]));
  const targetById = new Map(target.properties.map((entry) => [entry.id, entry]));
  const candidates = lexicalCandidates(source.properties, target.properties, 'property').filter(
    (candidate) =>
      compatibleProperty(
        sourceById.get(candidate.source) as OntologyProperty,
        targetById.get(candidate.target) as OntologyProperty,
        correspondence,
      ),
  );
  return proposalOf(source, target, candidates);
}

/** One correspondence a caller supplies to extend a zone. */
export type AlignmentAssignment = {
  readonly source: string;
  readonly target: string;
};

/** Why an assignment list could not extend a zone. */
export type ZoneExtensionRefusal =
  | 'zone-mismatch'
  | 'dangling-endpoint'
  | 'kind-mismatch'
  | 'self-correspondence'
  | 'conflicting-assignment';

/** One sentence per refusal, which is the definition of the enum. */
export const ZONE_EXTENSION_REFUSAL_MEANING: Readonly<Record<ZoneExtensionRefusal, string>> =
  Object.freeze({
    'zone-mismatch': 'the zone names documents other than the two passed in',
    'dangling-endpoint':
      'an assigned endpoint is not a class or property declared by the document it claims to come from',
    'kind-mismatch':
      'an assignment pairs a class with a property, so the two endpoints do not speak about one alphabet',
    'self-correspondence': 'an assignment relates an entity to itself, so it proposes nothing',
    'conflicting-assignment': 'an assignment gives one source entity a second target entity',
  });

export type ZoneExtensionReading =
  | { readonly ok: true; readonly zone: AlignmentZone }
  | { readonly ok: false; readonly reason: ZoneExtensionRefusal; readonly detail: string };

/**
 * Extend an existing zone with correspondences a caller supplies (a model oracle, a curator).
 *
 * The proposer can only speak about labels; a selective oracle reads the unmatched classes of both
 * vocabularies and answers in the same terms. This function is where that answer enters the zone
 * without becoming an axiom: endpoints must be declared classes of their own documents, a class is
 * never paired with itself, a source class keeps at most one target, and a pair the zone already
 * holds is not repeated. Every refused assignment names its reason and its endpoint, and an accepted
 * one carries the `caller-supplied` cue so a report can tell it from a label reading.
 */
export function extendAlignmentZone(
  source: OntologyDocument,
  target: OntologyDocument,
  zone: AlignmentZone,
  assignments: readonly AlignmentAssignment[],
): ZoneExtensionReading {
  if (zone.sourceId !== source.id || zone.targetId !== target.id) {
    return {
      ok: false,
      reason: 'zone-mismatch',
      detail: `zone names ${JSON.stringify(zone.sourceId)} / ${JSON.stringify(zone.targetId)}, not the ${JSON.stringify(source.id)} / ${JSON.stringify(target.id)} passed in. ${ZONE_EXTENSION_REFUSAL_MEANING['zone-mismatch']}`,
    };
  }
  const sourceClasses = declaredClasses(source);
  const targetClasses = declaredClasses(target);
  const sourceProperties = declaredProperties(source);
  const targetProperties = declaredProperties(target);
  const held = new Map<string, AlignmentCandidate>();
  const targetsBySource = new Map<string, string>();
  for (const candidate of zone.candidates) {
    held.set(`${candidate.entity}\u0000${candidate.source}\u0000${candidate.target}`, candidate);
    targetsBySource.set(`${candidate.entity}\u0000${candidate.source}`, candidate.target);
  }
  const added: AlignmentCandidate[] = [];
  for (const assignment of assignments) {
    const sourceIsClass = sourceClasses.has(assignment.source);
    const targetIsClass = targetClasses.has(assignment.target);
    const sourceIsProperty = sourceProperties.has(assignment.source);
    const targetIsProperty = targetProperties.has(assignment.target);
    if (!sourceIsClass && !sourceIsProperty) {
      return {
        ok: false,
        reason: 'dangling-endpoint',
        detail: `${JSON.stringify(assignment.source)} is not a class or property of ${JSON.stringify(source.id)}. ${ZONE_EXTENSION_REFUSAL_MEANING['dangling-endpoint']}`,
      };
    }
    if (!targetIsClass && !targetIsProperty) {
      return {
        ok: false,
        reason: 'dangling-endpoint',
        detail: `${JSON.stringify(assignment.target)} is not a class or property of ${JSON.stringify(target.id)}. ${ZONE_EXTENSION_REFUSAL_MEANING['dangling-endpoint']}`,
      };
    }
    if (assignment.source === assignment.target) {
      return {
        ok: false,
        reason: 'self-correspondence',
        detail: `${JSON.stringify(assignment.source)} is related to itself. ${ZONE_EXTENSION_REFUSAL_MEANING['self-correspondence']}`,
      };
    }
    let entity: AlignmentEntity;
    if (sourceIsClass && targetIsClass) entity = 'class';
    else if (sourceIsProperty && targetIsProperty) entity = 'property';
    else {
      return {
        ok: false,
        reason: 'kind-mismatch',
        detail: `${JSON.stringify(assignment.source)} and ${JSON.stringify(assignment.target)} have different entity kinds. ${ZONE_EXTENSION_REFUSAL_MEANING['kind-mismatch']}`,
      };
    }
    const key = `${entity}\u0000${assignment.source}\u0000${assignment.target}`;
    if (held.has(key)) continue;
    const prior = targetsBySource.get(`${entity}\u0000${assignment.source}`);
    if (prior !== undefined && prior !== assignment.target) {
      return {
        ok: false,
        reason: 'conflicting-assignment',
        detail: `${JSON.stringify(assignment.source)} already maps to ${JSON.stringify(prior)}, and ${JSON.stringify(assignment.target)} is a second target. ${ZONE_EXTENSION_REFUSAL_MEANING['conflicting-assignment']}`,
      };
    }
    const candidate = candidateOf(
      entity,
      assignment.source,
      assignment.target,
      'same-as',
      'caller-supplied',
    );
    held.set(key, candidate);
    targetsBySource.set(`${entity}\u0000${assignment.source}`, assignment.target);
    added.push(candidate);
  }
  if (added.length === 0) return { ok: true, zone };
  const candidates = [...zone.candidates, ...added].sort(
    (a, b) => codePointCompare(a.source, b.source) || codePointCompare(a.target, b.target),
  );
  return {
    ok: true,
    zone: Object.freeze({
      sourceId: zone.sourceId,
      targetId: zone.targetId,
      candidates: Object.freeze(candidates),
    }),
  };
}

function declaredClasses(document: OntologyDocument): ReadonlySet<string> {
  return new Set(document.classes.map((entry) => entry.id));
}

function declaredProperties(document: OntologyDocument): ReadonlySet<string> {
  return new Set(document.properties.map((entry) => entry.id));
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
  const sourceProperties = declaredProperties(source);
  const targetProperties = declaredProperties(target);
  const asserted = stated(source, target);
  const witnesses: CrossOverWitness[] = [];
  let redundant = 0;
  let dangling = 0;
  for (const candidate of zone.candidates) {
    const sourceDeclared = candidate.entity === 'property' ? sourceProperties : sourceClasses;
    const targetDeclared = candidate.entity === 'property' ? targetProperties : targetClasses;
    if (!sourceDeclared.has(candidate.source)) {
      dangling += 1;
      witnesses.push({
        candidate: candidate.id,
        kind: 'dangling',
        detail: `${JSON.stringify(candidate.source)} is not a declared ${candidate.entity} of ${JSON.stringify(source.id)}. ${CROSSOVER_MEANING.dangling}`,
      });
      continue;
    }
    if (!targetDeclared.has(candidate.target)) {
      dangling += 1;
      witnesses.push({
        candidate: candidate.id,
        kind: 'dangling',
        detail: `${JSON.stringify(candidate.target)} is not a declared ${candidate.entity} of ${JSON.stringify(target.id)}. ${CROSSOVER_MEANING.dangling}`,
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
  if (candidate.entity !== 'class') return null;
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
