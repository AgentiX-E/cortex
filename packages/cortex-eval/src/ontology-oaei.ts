/**
 * The OAEI Conference instrument: score an alignment zone against a crisp reference alignment.
 *
 * ## What this module is and is not
 *
 * It is the scoring and logical-criteria half of the OAEI Conference harness. It takes an
 * `OntologyDocument` pair and reference pairs already converted from RDF/XML (the conversion is
 * `tools/oaei-prepare.py`, because the kernel deliberately has no XML parser), proposes the lexical
 * alignment the kernel already publishes, and reports two kinds of evidence:
 *
 * - **Correspondence quality** — micro precision, recall and F1/F2/F0.5 over the reference variant
 *   the caller names (`M1` classes, `M2` properties, `M3` both), with the OAEI filter applied:
 *   `owl:Thing`-to-any and instance-to-any correspondences are excluded before scoring because the
 *   reference alignment does not contain them.
 * - **Logical criteria** — the consistency and conservativity findings of `checkAlignment`, with
 *   each pair's asserted `owl:disjointWith` axioms passed in as the asserted bridge graph so an
 *   alignment that merges two disjoint classes is counted as a violation rather than missed.
 *
 * It is *not* an official OAEI score unless the reference alignment passed in is the version the
 * official table uses. The 2025 results page publishes `rar2-M3` as its main blind reference and
 * distributes `ra1` (the original) from the conference data page. A report always carries the
 * variant it was computed against, and the workflow input records which archive it fetched; a
 * number is never printed without that label.
 *
 * ## Why the metric arithmetic lives here
 *
 * The official micro average is over absolute TP/FP/FN counts across all 21 pairs, not over per-pair
 * percentages: macro and micro differ exactly where pair sizes differ, and the Conference pairs do.
 * Putting the arithmetic in a tested module rather than in the CLI is what makes the two agree: the
 * report the runner prints is the report these tests pin.
 */

import {
  OWL,
  checkAlignment,
  codePointCompare,
  iri,
  proposeAlignments,
  type AlignmentZone,
  type OntologyDocument,
  type Quad,
} from '@agentix-e/cortex-core/ontology';

/** The reference-alignment variant being scored. `M1` classes, `M2` properties, `M3` both. */
export type OaeiReferenceVariant = 'M1' | 'M2' | 'M3';

/** One correspondence, oriented from the source ontology to the target ontology. */
export type OaeiAlignmentPair = {
  readonly source: string;
  readonly target: string;
};

/** The classes and properties declared by one ontology, used by the variant filter. */
export type OaeiEntityKinds = {
  readonly classes: ReadonlySet<string>;
  readonly properties: ReadonlySet<string>;
};

/** One Conference pair, in the shape the scorer consumes. */
export type OaeiCaseInput = {
  readonly id: string;
  readonly source: OntologyDocument;
  readonly target: OntologyDocument;
  readonly sourceEntities: OaeiEntityKinds;
  readonly targetEntities: OaeiEntityKinds;
  readonly disjointness: readonly (readonly [string, string])[];
  readonly reference: readonly (readonly [string, string])[];
};

/** The per-pair correspondence counts and the five measures OAEI prints. */
export type OaeiScore = {
  readonly predicted: number;
  readonly reference: number;
  readonly tp: number;
  readonly fp: number;
  readonly fn: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly f2: number;
  readonly f05: number;
};

/** The logical-criteria reading for one pair. */
export type OaeiLogicalReading = {
  readonly violations: number;
  readonly conservative: boolean;
  readonly leakedCount: number;
  readonly added: number;
};

/** One scored pair: correspondence score or a named refusal when the two documents are identical. */
export type OaeiCaseResult =
  | {
      readonly ok: false;
      readonly id: string;
      readonly reason: string;
    }
  | ({
      readonly ok: true;
      readonly id: string;
      readonly variant: OaeiReferenceVariant;
      readonly source: string;
      readonly target: string;
      readonly logical: OaeiLogicalReading;
    } & OaeiScore);

/** The converted ontology payload `tools/oaei-prepare.py` writes for one ontology. */
export type OaeiOntologyInput = {
  readonly document: OntologyDocument;
  readonly classes: readonly string[];
  readonly properties: readonly string[];
  readonly disjointness: readonly (readonly [string, string])[];
};

/** One pair in the converted fixture. */
export type OaeiCasePayload = {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly reference: readonly (readonly [string, string])[];
};

/** The converter's output: seven ontologies and their 21 reference pairs. */
export type OaeiDataset = {
  readonly ontologies: Readonly<Record<string, OaeiOntologyInput>>;
  readonly cases: readonly OaeiCasePayload[];
};

/** The aggregate report printed by the harness. */
export type OaeiReport = {
  readonly referenceVariant: OaeiReferenceVariant;
  readonly cases: readonly OaeiCaseResult[];
  readonly refused: readonly { readonly id: string; readonly reason: string }[];
  readonly micro: OaeiScore;
  readonly totals: {
    readonly cases: number;
    readonly scored: number;
    readonly refused: number;
    readonly consistencyViolations: number;
    readonly nonConservativeCases: number;
    readonly leakedEntailments: number;
    readonly addedEntailments: number;
  };
};

function pairKey(pair: OaeiAlignmentPair): string {
  return `${pair.source}\u0000${pair.target}`;
}

/** Deduplicate and sort pairs by source then target, so callers never depend on input order. */
function canonicalPairs(pairs: readonly OaeiAlignmentPair[]): OaeiAlignmentPair[] {
  const unique = new Map<string, OaeiAlignmentPair>();
  for (const pair of pairs) unique.set(pairKey(pair), { source: pair.source, target: pair.target });
  return [...unique.values()].sort(
    (a, b) => codePointCompare(a.source, b.source) || codePointCompare(a.target, b.target),
  );
}

function inVariant(entity: 'class' | 'property', variant: OaeiReferenceVariant): boolean {
  if (variant === 'M1') return entity === 'class';
  if (variant === 'M2') return entity === 'property';
  return true;
}

function inKindPair(
  source: string,
  target: string,
  sourceEntities: OaeiEntityKinds,
  targetEntities: OaeiEntityKinds,
  variant: OaeiReferenceVariant,
): boolean {
  const classes = sourceEntities.classes.has(source) && targetEntities.classes.has(target);
  const properties = sourceEntities.properties.has(source) && targetEntities.properties.has(target);
  if (variant === 'M1') return classes;
  if (variant === 'M2') return properties;
  return classes || properties;
}

/**
 * Apply the OAEI filter and variant selection to reference pairs.
 *
 * `owl:Thing`-to-any pairs and pairs whose endpoints are not declared entities of the selected kinds
 * (instance-to-any, for a reference that contains individuals) are dropped before scoring. That is
 * the same filter the official results describe for generated alignments; applying it to the
 * reference as well keeps the denominator and numerator defined over the same entity space.
 */
export function filterReference(
  reference: readonly (readonly [string, string])[],
  variant: OaeiReferenceVariant,
  sourceEntities: OaeiEntityKinds,
  targetEntities: OaeiEntityKinds,
): readonly OaeiAlignmentPair[] {
  const thing = `${OWL}Thing`;
  const kept: OaeiAlignmentPair[] = [];
  for (const [source, target] of reference) {
    if (source === thing || target === thing) continue;
    if (!inKindPair(source, target, sourceEntities, targetEntities, variant)) continue;
    kept.push({ source, target });
  }
  return canonicalPairs(kept);
}

function betaMeasure(precision: number, recall: number, beta: number): number {
  const numerator = (1 + beta * beta) * precision * recall;
  const denominator = beta * beta * precision + recall;
  return denominator === 0 ? 0 : numerator / denominator;
}

function scoreFromCounts(tp: number, fp: number, fn: number): OaeiScore {
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  return Object.freeze({
    predicted: tp + fp,
    reference: tp + fn,
    tp,
    fp,
    fn,
    precision,
    recall,
    f1: betaMeasure(precision, recall, 1),
    f2: betaMeasure(precision, recall, 2),
    f05: betaMeasure(precision, recall, 0.5),
  });
}

/** Score a predicted pair set against a reference pair set. */
export function scorePrediction(
  predicted: readonly OaeiAlignmentPair[],
  reference: readonly OaeiAlignmentPair[],
): OaeiScore {
  const predictedKeys = new Set(canonicalPairs(predicted).map(pairKey));
  const referenceKeys = new Set(canonicalPairs(reference).map(pairKey));
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const key of predictedKeys) {
    if (referenceKeys.has(key)) tp += 1;
    else fp += 1;
  }
  for (const key of referenceKeys) if (!predictedKeys.has(key)) fn += 1;
  return scoreFromCounts(tp, fp, fn);
}

function disjointnessQuads(pairs: readonly (readonly [string, string])[]): readonly Quad[] {
  return pairs.map(([left, right]) => ({
    s: iri(left),
    p: iri(`${OWL}disjointWith`),
    o: iri(right),
  }));
}

/**
 * Score one Conference pair and read its logical criteria.
 *
 * The proposal is the kernel's lexical `proposeAlignments` unless the caller passes a zone: a
 * selective oracle pass builds its zone by extending that proposal, and the scorer must read the
 * zone that was actually produced rather than recompute the lexical half. A zone may hold class and
 * property candidates together; the variant selects which alphabet is scored, on the prediction
 * side exactly as on the reference side. A zone naming other documents, or a same-document refusal,
 * is returned as a named refusal rather than thrown, so a malformed case in a batch cannot turn a
 * report into a stack trace.
 */
export function scoreOaeiCase(
  input: OaeiCaseInput,
  variant: OaeiReferenceVariant,
  extended?: AlignmentZone,
): OaeiCaseResult {
  let zone: AlignmentZone;
  if (extended === undefined) {
    const proposal = proposeAlignments(input.source, input.target);
    if (!proposal.ok) {
      return Object.freeze({ ok: false as const, id: input.id, reason: proposal.reason });
    }
    zone = proposal.zone;
  } else {
    if (extended.sourceId !== input.source.id || extended.targetId !== input.target.id) {
      return Object.freeze({ ok: false as const, id: input.id, reason: 'zone-mismatch' });
    }
    zone = extended;
  }
  const activeZone: AlignmentZone = {
    sourceId: zone.sourceId,
    targetId: zone.targetId,
    candidates: zone.candidates.filter((candidate) => inVariant(candidate.entity, variant)),
  };
  const predicted = canonicalPairs(
    activeZone.candidates.map((candidate) => ({
      source: candidate.source,
      target: candidate.target,
    })),
  );
  const reference = filterReference(
    input.reference,
    variant,
    input.sourceEntities,
    input.targetEntities,
  );
  const score = scorePrediction(predicted, reference);
  const check = checkAlignment(input.source, input.target, activeZone, {
    asserted: disjointnessQuads(input.disjointness),
  });
  return Object.freeze({
    ok: true as const,
    id: input.id,
    variant,
    source: input.source.id,
    target: input.target.id,
    ...score,
    logical: Object.freeze({
      violations: check.violations.length,
      conservative: check.conservative,
      leakedCount: check.leakedCount,
      added: check.added,
    }),
  });
}

function kindsOf(entry: OaeiOntologyInput): OaeiEntityKinds {
  return {
    classes: new Set(entry.classes),
    properties: new Set(entry.properties),
  };
}

/** One case of a submitted alignment, scored against the reference or refused when absent. */
export type OaeiSubmissionCaseResult =
  | { readonly ok: false; readonly id: string; readonly reason: string }
  | ({
      readonly ok: true;
      readonly id: string;
      readonly variant: OaeiReferenceVariant;
      readonly source: string;
      readonly target: string;
    } & OaeiScore);

/** The aggregate reading of one system's submitted alignments on one dataset. */
export type OaeiSubmissionReport = {
  readonly system: string;
  readonly referenceVariant: OaeiReferenceVariant;
  readonly cases: readonly OaeiSubmissionCaseResult[];
  readonly refused: readonly { readonly id: string; readonly reason: string }[];
  readonly micro: OaeiScore;
  readonly totals: {
    readonly cases: number;
    readonly scored: number;
    readonly refused: number;
  };
};

/**
 * Filter a submitted alignment to the variant's declared entities.
 *
 * The official evaluation removes `owl:Thing`-to-any and instance-to-any correspondences and scores
 * only the selected alphabet, so a prediction whose endpoint is not a declared entity of the variant
 * is not a candidate at all. Applying the same filter here keeps one denominator rule for generated
 * zones and submitted files.
 */
export function selectSubmittedPairs(
  pairs: readonly (readonly [string, string])[],
  variant: OaeiReferenceVariant,
  sourceEntities: OaeiEntityKinds,
  targetEntities: OaeiEntityKinds,
): readonly OaeiAlignmentPair[] {
  const thing = `${OWL}Thing`;
  const kept: OaeiAlignmentPair[] = [];
  for (const [source, target] of pairs) {
    if (source === thing || target === thing) continue;
    if (!inKindPair(source, target, sourceEntities, targetEntities, variant)) continue;
    kept.push({ source, target });
  }
  return canonicalPairs(kept);
}

/** Score one submitted alignment pair list against one reference list under the variant filter. */
export function scoreSubmittedAlignment(
  pairs: readonly (readonly [string, string])[],
  reference: readonly (readonly [string, string])[],
  variant: OaeiReferenceVariant,
  sourceEntities: OaeiEntityKinds,
  targetEntities: OaeiEntityKinds,
): OaeiScore {
  const predicted = selectSubmittedPairs(pairs, variant, sourceEntities, targetEntities);
  const keptReference = filterReference(reference, variant, sourceEntities, targetEntities);
  return scorePrediction(predicted, keptReference);
}

function caseInputOf(dataset: OaeiDataset, entry: OaeiCasePayload): OaeiCaseInput {
  const source = dataset.ontologies[entry.source];
  const target = dataset.ontologies[entry.target];
  if (source === undefined || target === undefined) {
    throw new Error(
      `OAEI case ${entry.id} names an ontology missing from the dataset: ${entry.source} / ${entry.target}`,
    );
  }
  return {
    id: entry.id,
    source: source.document,
    target: target.document,
    sourceEntities: kindsOf(source),
    targetEntities: kindsOf(target),
    disjointness: [...source.disjointness, ...target.disjointness],
    reference: entry.reference,
  };
}

/**
 * Score one system's submitted alignment files on the converted dataset.
 *
 * The map is keyed by case id and holds already-normalised entity ids (the converter maps each
 * submitted IRI to the declared entity it names). A case missing from the map becomes a named
 * refusal rather than a silent zero, and the micro aggregate sums the raw counts so the reported
 * precision and recall come from one denominator across all 21 pairs.
 */
export function scoreSubmission(
  dataset: OaeiDataset,
  variant: OaeiReferenceVariant,
  system: string,
  submissions: Readonly<Record<string, readonly (readonly [string, string])[]>>,
): OaeiSubmissionReport {
  const cases = [...dataset.cases].sort((a, b) => codePointCompare(a.id, b.id));
  const results: OaeiSubmissionCaseResult[] = [];
  const refused: { id: string; reason: string }[] = [];
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const entry of cases) {
    const input = caseInputOf(dataset, entry);
    const pairs = submissions[entry.id];
    if (pairs === undefined) {
      refused.push({ id: entry.id, reason: 'missing-submission' });
      results.push(
        Object.freeze({ ok: false as const, id: entry.id, reason: 'missing-submission' }),
      );
      continue;
    }
    const score = scoreSubmittedAlignment(
      pairs,
      input.reference,
      variant,
      input.sourceEntities,
      input.targetEntities,
    );
    tp += score.tp;
    fp += score.fp;
    fn += score.fn;
    results.push(
      Object.freeze({
        ok: true as const,
        id: entry.id,
        variant,
        source: input.source.id,
        target: input.target.id,
        ...score,
      }),
    );
  }
  return Object.freeze({
    system,
    referenceVariant: variant,
    cases: Object.freeze(results),
    refused: Object.freeze(refused),
    micro: Object.freeze(scoreFromCounts(tp, fp, fn)),
    totals: Object.freeze({
      cases: cases.length,
      scored: results.length - refused.length,
      refused: refused.length,
    }),
  });
}

/**
 * Run all cases of a converted OAEI Conference dataset.
 *
 * The aggregate is micro: TP/FP/FN are summed over the scored cases and the measures are computed
 * from those sums once. Refused cases are listed separately and excluded from the sums, and the
 * totals keep both `cases` and `scored` so a denominator can never silently shrink.
 */
export function scoreOaeiDataset(
  dataset: OaeiDataset,
  variant: OaeiReferenceVariant,
  zones?: ReadonlyMap<string, AlignmentZone>,
): OaeiReport {
  const cases = [...dataset.cases].sort((a, b) => codePointCompare(a.id, b.id));
  const results: OaeiCaseResult[] = [];
  const refused: { id: string; reason: string }[] = [];
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let consistencyViolations = 0;
  let nonConservativeCases = 0;
  let leakedEntailments = 0;
  let addedEntailments = 0;

  for (const entry of cases) {
    const input = caseInputOf(dataset, entry);
    const result = scoreOaeiCase(input, variant, zones?.get(entry.id));
    results.push(result);
    if (!result.ok) {
      refused.push({ id: result.id, reason: result.reason });
      continue;
    }
    tp += result.tp;
    fp += result.fp;
    fn += result.fn;
    consistencyViolations += result.logical.violations;
    if (!result.logical.conservative) nonConservativeCases += 1;
    leakedEntailments += result.logical.leakedCount;
    addedEntailments += result.logical.added;
  }

  return Object.freeze({
    referenceVariant: variant,
    cases: Object.freeze(results),
    refused: Object.freeze(refused),
    micro: Object.freeze(scoreFromCounts(tp, fp, fn)),
    totals: Object.freeze({
      cases: cases.length,
      scored: results.length - refused.length,
      refused: refused.length,
      consistencyViolations,
      nonConservativeCases,
      leakedEntailments,
      addedEntailments,
    }),
  });
}
